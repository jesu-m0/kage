// Anti-SSRF guard (Phase 3). The catalog (Phases 1-2) is curated, so signing every
// proxied URL with HMAC was enough: the proxy only ever fetched URLs Kage itself emitted.
// Ad-hoc paste breaks that assumption — a user-controlled .m3u8 can reference internal
// targets (http://169.254.169.254/…, http://10.0.0.x/…) as "segments", which the proxy
// would then sign and fetch. The real defense is to block internal destinations at the
// moment of the fetch. This module is pure (no Express); safeFetch wraps native fetch.
//
// Built on Node 22 natives (dns/promises, net). The one dependency is undici, and only for the
// VPN: with the switch on, public upstreams are fetched through gluetun's HTTP proxy (a
// ProxyAgent dispatcher), and names are resolved by gluetun's DNS — inside the tunnel, where
// the ISP's DNS blocks can't lie to the guard — instead of the host's. See core/vpn.js.

const net = require('net');
const dns = require('dns').promises;
const { fetch: undiciFetch } = require('undici');

function ssrfError(message, code) {
  const e = new Error(message);
  e.code = code;
  e.ssrf = true;
  return e;
}

// --- IPv4 ---------------------------------------------------------------

function ipv4ToInt(ip) {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const o = Number(p);
    if (o > 255) return null;
    n = (n * 256) + o;
  }
  return n >>> 0;
}

// True for any address we must never let the server reach: loopback, link-local,
// the RFC1918 private blocks, CGNAT, multicast, broadcast and the reserved ranges.
function isPrivateIPv4(ip) {
  const n = ipv4ToInt(ip);
  if (n === null) return true; // unparseable → treat as unsafe
  const inRange = (base, bits) => {
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return (n & mask) === (ipv4ToInt(base) & mask);
  };
  return (
    inRange('0.0.0.0', 8) ||      // "this" network
    inRange('10.0.0.0', 8) ||     // private
    inRange('100.64.0.0', 10) ||  // CGNAT
    inRange('127.0.0.0', 8) ||    // loopback
    inRange('169.254.0.0', 16) || // link-local (incl. cloud metadata)
    inRange('172.16.0.0', 12) ||  // private
    inRange('192.0.0.0', 24) ||   // IETF protocol assignments
    inRange('192.168.0.0', 16) || // private
    inRange('198.18.0.0', 15) ||  // benchmarking
    inRange('224.0.0.0', 4) ||    // multicast
    inRange('240.0.0.0', 4)       // reserved + 255.255.255.255 broadcast
  );
}

// --- IPv6 ---------------------------------------------------------------

// Expand a (valid) IPv6 literal to its 16 bytes. Handles :: compression and an
// embedded IPv4 tail (::ffff:1.2.3.4 / 64:ff9b::1.2.3.4). Returns null if malformed.
function ipv6ToBytes(input) {
  let ip = String(input).split('%')[0]; // drop any zone id

  // Embedded IPv4 tail → fold into two hextets so the rest parses uniformly.
  if (ip.includes('.')) {
    const cut = ip.lastIndexOf(':');
    const v4 = ipv4ToInt(ip.slice(cut + 1));
    if (v4 === null) return null;
    ip = `${ip.slice(0, cut + 1)}${((v4 >>> 16) & 0xffff).toString(16)}:${(v4 & 0xffff).toString(16)}`;
  }

  const halves = ip.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 ? (halves[1] ? halves[1].split(':') : []) : [];
  let groups;
  if (halves.length === 1) {
    if (head.length !== 8) return null;
    groups = head;
  } else {
    const missing = 8 - (head.length + tail.length);
    if (missing < 1) return null; // :: must stand for at least one zero group
    groups = [...head, ...Array(missing).fill('0'), ...tail];
  }
  if (groups.length !== 8) return null;

  const bytes = new Uint8Array(16);
  for (let i = 0; i < 8; i += 1) {
    if (!/^[0-9a-f]{1,4}$/i.test(groups[i])) return null;
    const val = parseInt(groups[i], 16);
    bytes[i * 2] = (val >> 8) & 0xff;
    bytes[i * 2 + 1] = val & 0xff;
  }
  return bytes;
}

function isPrivateIPv6(ip) {
  const b = ipv6ToBytes(ip);
  if (!b) return true; // unparseable → unsafe

  const allZero = (from, to) => {
    for (let i = from; i < to; i += 1) if (b[i] !== 0) return false;
    return true;
  };

  // IPv4-mapped (::ffff:0:0/96) or NAT64 (64:ff9b::/96): judge by the embedded IPv4.
  const mapped = allZero(0, 10) && b[10] === 0xff && b[11] === 0xff;
  const nat64 = b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && allZero(4, 12);
  if (mapped || nat64) return isPrivateIPv4(`${b[12]}.${b[13]}.${b[14]}.${b[15]}`);

  if (allZero(0, 16)) return true;                          // :: unspecified
  if (allZero(0, 15) && b[15] === 1) return true;           // ::1 loopback
  if (b[0] === 0xff) return true;                           // ff00::/8 multicast
  if (b[0] === 0xfe && (b[1] & 0xc0) === 0x80) return true; // fe80::/10 link-local
  if ((b[0] & 0xfe) === 0xfc) return true;                  // fc00::/7 unique local
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8) return true; // 2001:db8::/32 docs
  return false;
}

function isPrivateAddr(ip) {
  const v = net.isIP(ip);
  if (v === 4) return isPrivateIPv4(ip);
  if (v === 6) return isPrivateIPv6(ip);
  return true; // not an IP we recognise → unsafe
}

// --- Public API ---------------------------------------------------------

// WHATWG URL keeps the brackets on an IPv6 hostname ("[::1]"); strip them so net.isIP
// recognises the literal and we classify it instead of failing the DNS lookup.
function bareHost(hostname) {
  return hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
}

// Resolve a hostname to every address it points at. An IP literal resolves to itself.
// `resolveHost` (host → [addresses]) swaps the system resolver for another one — the VPN's.
async function resolveAll(host, resolveHost) {
  if (net.isIP(host)) return [host];
  if (resolveHost) return resolveHost(host);
  const records = await dns.lookup(host, { all: true });
  return records.map((r) => r.address);
}

// Trusted internal hosts (the Acestream engines, the home IPTV servers of the admin's own lists)
// are exempt from the IP check — and are never fetched through the VPN proxy either: they live on
// the local network, not on the internet. Matched WITH the port: trusting a list served by the
// NAS must not open the rest of the NAS.
function isAllowedHost(url, allowHosts) {
  return allowHosts.includes(url.host);
}

// Does this URL point at the local network? A name that doesn't resolve is not local.
async function isLocalUrl(url) {
  try {
    return (await resolveAll(bareHost(url.hostname))).some(isPrivateAddr);
  } catch {
    return false;
  }
}

// Assert that `rawUrl` is safe to fetch: http(s) only, and every IP its host resolves
// to is publicly routable. `allowHosts` (as in URL.host: host:port, or the bare host on the
// default port) exempts trusted internal hosts from the IP check. `resolveHost` is passed through
// to resolveAll (the VPN's resolver when the switch is on). Returns the normalized URL
// string, or throws a typed error (code: bad_url | bad_scheme | dns_fail | ssrf_blocked).
async function assertPublicUrl(rawUrl, { allowHosts = [], resolveHost } = {}) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw ssrfError('url inválida', 'bad_url');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw ssrfError('esquema no permitido', 'bad_scheme');
  }
  if (isAllowedHost(url, allowHosts)) {
    return url.toString();
  }

  let addrs;
  try {
    addrs = await resolveAll(bareHost(url.hostname), resolveHost);
  } catch {
    throw ssrfError('no se pudo resolver el host', 'dns_fail');
  }
  if (!addrs.length) throw ssrfError('no se pudo resolver el host', 'dns_fail');
  for (const a of addrs) {
    if (isPrivateAddr(a)) throw ssrfError('destino no permitido', 'ssrf_blocked');
  }
  return url.toString();
}

// fetch() with the SSRF guard applied to the initial URL AND to every redirect hop.
// Native fetch follows redirects opaquely, so we drive them manually (redirect:'manual')
// and re-validate each Location before following it — closing the "public URL that 302s
// to an internal one" hole. The timeout caps time-to-headers (not body streaming), so
// segment piping is unaffected, mirroring the previous fetchUpstream behaviour.
//
// `via` is the VPN route ({ dispatcher, resolveHost }, from core/vpn.js) or null for direct.
// With it, every public hop goes out through gluetun's proxy and is checked against gluetun's
// DNS; an allow-listed hop (an engine) is still fetched directly, decided per hop. `via.blocked` =
// the VPN is down and nothing may go out without it: a public hop fails (code: vpn_down).
async function safeFetch(rawUrl, { allowHosts = [], maxRedirects = 3, timeoutMs, userAgent, via = null } = {}) {
  const resolveHost = via ? via.resolveHost : undefined;
  let current = await assertPublicUrl(rawUrl, { allowHosts, resolveHost });

  for (let hop = 0; ; hop += 1) {
    const proxied = !!via && !isAllowedHost(new URL(current), allowHosts);
    if (proxied && via.blocked) throw ssrfError('la VPN no está conectada', 'vpn_down');
    const ctrl = new AbortController();
    const timer = timeoutMs ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    let res;
    try {
      const init = {
        signal: ctrl.signal,
        redirect: 'manual',
        headers: { 'User-Agent': userAgent, Accept: '*/*' },
      };
      res = proxied ? await undiciFetch(current, { ...init, dispatcher: via.dispatcher }) : await fetch(current, init);
    } finally {
      if (timer) clearTimeout(timer);
    }

    const location = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
    if (!location) return res;

    if (hop >= maxRedirects) {
      try { await res.body?.cancel(); } catch { /* ignore */ }
      throw ssrfError('demasiadas redirecciones', 'too_many_redirects');
    }
    const next = new URL(location, current).toString();
    try { await res.body?.cancel(); } catch { /* ignore */ }
    current = await assertPublicUrl(next, { allowHosts, resolveHost }); // re-validate the hop
  }
}

module.exports = {
  assertPublicUrl,
  safeFetch,
  isLocalUrl,
  isPrivateAddr,
  isPrivateIPv4,
  isPrivateIPv6,
  ssrfError,
};
