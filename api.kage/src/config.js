// Centralized configuration: parse and validate the environment once, at boot.
// Fail loud and early on misconfiguration rather than at request time.

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function parsePort(name, value, fallback) {
  if (value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    throw new Error(`Invalid ${name}: expected a port (1-65535), got "${value}"`);
  }
  return n;
}

function parseMs(name, value, fallback) {
  if (value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) {
    throw new Error(`Invalid ${name}: expected milliseconds (>= 0), got "${value}"`);
  }
  return n;
}

function parseCount(name, value, fallback) {
  if (value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) {
    throw new Error(`Invalid ${name}: expected a positive integer (>= 1), got "${value}"`);
  }
  return n;
}

function requireIfThere(file, what) {
  try {
    return require(file);
  } catch (e) {
    if (e.code === 'MODULE_NOT_FOUND') throw new Error(`${what} is not available in this build`);
    throw e;
  }
}

// The clock of the house, for "tonight" and "the small hours": TZ, else the container's (UTC).
function systemTimeZone() {
  const tz = process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone;
  try {
    return new Intl.DateTimeFormat('en-GB', { timeZone: tz }).resolvedOptions().timeZone;
  } catch {
    throw new Error(`Invalid TZ "${tz}": expected a time zone like Europe/London`);
  }
}

const authMode = (process.env.AUTH_MODE || 'local').trim().toLowerCase();
// Defaults of the one install that signs in through its own hub.
const own = authMode === 'hub' ? requireIfThere('./hubDefaults', 'AUTH_MODE=hub') : {};

const config = {
  port: parsePort('PORT', process.env.PORT, 8080),

  // Origins permitted to call the API from another address. Not needed when the web proxies /api
  // (same origin), which is how the Docker images do it.
  corsOrigins: (process.env.CORS_ORIGINS || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean),
  corsPattern: own.corsPattern || null,

  // Who is using Kage: local (Kage's own accounts, managed from the web) | proxy (an
  // authenticating reverse proxy says it in a header) | none (no login) | hub (SSO).
  // The four are explained in middleware/session.js.
  authMode,
  proxyUserHeader: (process.env.AUTH_PROXY_USER_HEADER || 'remote-user').toLowerCase(),
  proxyEmailHeader: (process.env.AUTH_PROXY_EMAIL_HEADER || 'remote-email').toLowerCase(),
  proxyNameHeader: (process.env.AUTH_PROXY_NAME_HEADER || 'remote-name').toLowerCase(),
  // Usernames (comma-separated) that are Kage admins in proxy mode. Everyone else just watches.
  proxyAdmins: (process.env.AUTH_PROXY_ADMINS || '')
    .split(',')
    .map((u) => u.trim().toLowerCase())
    .filter(Boolean),
  // Where "Cerrar sesión" goes in proxy mode (the proxy's own logout page). Empty = no button.
  logoutUrl: process.env.AUTH_LOGOUT_URL || '',

  // Signs the stream URLs Kage hands out. In hub mode it is also what verifies the hub's
  // `session` cookie, so there it MUST equal the hub's SESSION_SECRET. In the other modes nobody
  // has to set it: one is generated and kept in DATA_DIR (end of this file).
  sessionSecret: process.env.SESSION_SECRET || '',

  // Only with AUTH_MODE=hub: where its users are and which of them may come in.
  hubStorePath: own.hubStorePath || '',
  appId: own.appId || 'kage',
  allowedRoles: own.allowedRoles || [],

  // May someone add a channel only they (and the admins) can see? Off: whatever anyone adds is
  // for everyone, and the web doesn't offer the choice.
  privateChannels: process.env.PRIVATE_CHANNELS
    ? /^(1|on|true|yes)$/i.test(process.env.PRIVATE_CHANNELS)
    : !!own.privateChannels,

  // Whose clock "tonight" (Destacar hoy) and "the small hours" (the source checker) go by.
  timeZone: (!process.env.TZ && own.timeZone) || systemTimeZone(),

  // Optional path prefix the API is served under, e.g. "/kage". Empty = root.
  basePath: (process.env.BASE_PATH || '').replace(/\/+$/, ''),

  // The channels a brand new database starts with (core/catalogStore.js). After that the database
  // is the catalog and this file isn't read again.
  catalogPath: process.env.CATALOG_PATH || own.catalogPath || path.join(__dirname, 'catalog.json'),

  // Everything Kage remembers: a single SQLite file on a Docker volume. DATA_DIR is the mount
  // point; the db lives inside it. In dev (no DATA_DIR) it falls back to ./data.
  dataDir: process.env.DATA_DIR || path.join(__dirname, '..', 'data'),

  // Streaming (Phase 1 — IPTV). An active stream session is reaped after this much
  // inactivity (a live player re-fetches the playlist every few seconds, so silence
  // means nobody's watching). This in-memory bookkeeping is the base for the Phase 2
  // concurrency limit. upstreamTimeoutMs caps how long we wait for an upstream response.
  streamTimeoutMs: parseMs('STREAM_TIMEOUT_MS', process.env.STREAM_TIMEOUT_MS, 60000),
  upstreamTimeoutMs: parseMs('UPSTREAM_TIMEOUT_MS', process.env.UPSTREAM_TIMEOUT_MS, 10000),

  // When an admin cuts a session, block that user+channel for this long so the viewer's
  // player can't silently re-create it on its next fetch (the pass-through is stateless).
  // Long enough for the player to give up; then it lapses so the viewer can start again.
  sessionBlockMs: parseMs('SESSION_KILL_BLOCK_MS', process.env.SESSION_KILL_BLOCK_MS, 30000),

  // Acestream (Phase 2). The backend resolves acestream://<contentId> to the engine's
  // HLS manifest (ghcr.io/martinbjeldbak/acestream-http-proxy on :6878, reached over the
  // compose network) and then reuses the Phase 1 HLS rewriting/proxy. Empty ACE_ENGINE_URL
  // disables acestream (a friendly 503). The P2P bootstrap is slow, so the manifest fetch
  // gets its own, longer timeout. The concurrency limit (active distinct acestream channels)
  // is enforced in routes/stream.js on top of streamSessions; starts at 5.
  aceEngineUrl: (process.env.ACE_ENGINE_URL || '').replace(/\/$/, ''),
  maxAcestreamStreams: parseCount('MAX_ACESTREAM_STREAMS', process.env.MAX_ACESTREAM_STREAMS, 5),
  aceUpstreamTimeoutMs: parseMs('ACE_UPSTREAM_TIMEOUT_MS', process.env.ACE_UPSTREAM_TIMEOUT_MS, 30000),
  // Every later playlist/segment the player pulls FROM AN ENGINE (through /stream/proxy). The
  // engine holds the request while the P2P catches up, and dips of 20-60 s are normal;
  // at the generic 10 s (UPSTREAM_TIMEOUT_MS) each dip became a 502 and the player walked off a
  // link that was still alive (2026-10-25). IPTV keeps the 10 s. The player waits 35 s per request.
  aceSegmentTimeoutMs: parseMs('ACE_SEGMENT_TIMEOUT_MS', process.env.ACE_SEGMENT_TIMEOUT_MS, 30000),

  // VPN (the global "Directo / VPN · país" switch in the navbar). Kage never holds the provider's
  // keys, touches the host's network or needs the Docker socket: a container next to it owns the
  // tunnel (normally gluetun, any provider) and Kage goes out through its HTTP proxy. With
  // gluetun's control server too (url + API key), Kage also picks the country and starts, stops
  // and restarts the tunnel. Acestream has no proxy support, so it needs a SECOND engine living
  // inside the VPN container's network (aceEngineVpnUrl); without it Acestream doesn't open while
  // the VPN is on. All of it can be set from Ajustes. No proxy, or a control server without its
  // key = no VPN configured: the switch is hidden and everything goes direct. See core/vpn.js.
  vpnControlUrl: (process.env.VPN_CONTROL_URL || '').replace(/\/$/, ''),
  vpnControlApiKey: process.env.VPN_CONTROL_API_KEY || '',
  vpnProxyUrl: (process.env.VPN_PROXY_URL || '').replace(/\/$/, ''),
  aceEngineVpnUrl: (process.env.ACE_ENGINE_VPN_URL || '').replace(/\/$/, ''),
  // gluetun's server list (its /gluetun/servers.json, shared read-only): the country picker
  // offers exactly what the provider has, nothing hand-maintained. Which provider: gluetun says.
  vpnServersFile: process.env.VPN_SERVERS_FILE || '/vpn-data/servers.json',
  // Asked through the VPN to know whether it works and where it comes out. Any address that
  // answers in Cloudflare's trace format ("ip=…" and "loc=XX" lines).
  vpnCheckUrl: process.env.VPN_CHECK_URL || 'https://cloudflare.com/cdn-cgi/trace',
  // What to do when the chosen VPN is down. true: open nothing until it's back — what someone who
  // uses a VPN for privacy expects, so it's how a new install starts. false: carry on directly.
  vpnStrict: process.env.VPN_STRICT
    ? /^(1|on|true|yes)$/i.test(process.env.VPN_STRICT)
    : own.vpnStrict !== false,
  // Countries shown first in the picker (gluetun's English names), the rest under "Todos los
  // países". The first one is what "Activar VPN" uses when nobody has picked a country yet.
  vpnFeatured: (process.env.VPN_FEATURED || 'Spain,Portugal,France,United Kingdom,Germany,Italy,Netherlands,Switzerland')
    .split(',')
    .map((c) => c.trim())
    .filter(Boolean),
  // How long a chosen VPN may stay down before Kage falls back to direct (and says so). A
  // tunnel restart takes ~5s; this gap keeps a blip from reloading every player twice.
  vpnFallbackMs: parseMs('VPN_FALLBACK_MS', process.env.VPN_FALLBACK_MS, 30000),

  // Health/archiving (Phase 10). After this many consecutive playback failures a source is
  // auto-archived (out of the active failover order, into the channel's "Archivadas"); a single
  // success heals it. Must be > the internal DOWN_STREAK (3) to leave a buffer before giving up.
  archiveStreak: parseCount('ARCHIVE_STREAK', process.env.ARCHIVE_STREAK, 5),

  // Comprobador de fuentes (core/prober.js): a background loop that opens every source on its
  // own and stores whether it played — so the app shows which links work before anyone taps them.
  // ONE worker per way out (direct engine / VPN engine), each ONE check at a time with
  // PROBE_GAP_MS between two Acestream checks: the engine never sees a burst of sessions (36 in a
  // row once hung the VPN engine). Two workers because one couldn't keep up: a pass over ~180
  // sources took ~106 min against a 90 min period, and the route not in use starved for days.
  // How often a source is re-checked, per route, most overdue first (a laptop that slept catches
  // up). Chosen 2026-12-17 from what one worker really does (~110 checks/h: a dead Acestream link
  // costs 25 s + the 10 s gap) for a catalogue of ~185 sources, ~100 of them archived.
  //   PROBE_HOT_EVERY_MS (45 min) — sources of the channels people use (anyone's favourites, or
  //                        watched in the last 30 days): "Funciona" (fresh 2 h) never blinks;
  //   PROBE_EVERY_MS (90 min)     — every other active source;
  //   PROBE_ARCHIVED_HOT_EVERY_MS (3 h) — archived sources of the channels people use: one that
  //                        only broadcasts now and then is caught while it's on;
  //   PROBE_ARCHIVED_EVERY_MS (12 h) — the rest of the archive, only to notice one that comes back.
  // PROBE_NIGHT_FACTOR: from 02:00 to 08:00 (timeZone) nobody watches — every period is multiplied
  // by it (3 → the channels people use every 2 h 15 min). 1 = no night mode. A check someone asks
  // for ("Comprobar ahora") never waits.
  // An Acestream source counts as working when the engine reaches 'dl' within
  // PROBE_ACE_TIMEOUT_MS (a live one does it in ~2 s; a dead one sits in 'prebuf' with 0 peers)
  // AND then keeps downloading at PROBE_ACE_MIN_KBPS for a few seconds — 'dl' alone also matched
  // links that started and then trickled, which showed "Funciona" and didn't play (2026-10-25).
  // "Funciona" is shown for PROBE_FRESH_MS after the check.
  // PROBE_ARCHIVE_AFTER_MS: a source that hasn't worked for this long — not by the prober on ANY
  // way out, nor for a viewer — is archived by the prober (and comes back on its own the first
  // time it works). Long enough to span a week plus margin: a channel that only broadcasts once a
  // week must not be archived the day before. It never archives a channel's
  // LAST active source, so no channel ends up empty (or "Caído") because of it. 0 = never archives.
  // PROBE_VPN_IN_DIRECT: with Kage in Direct, ask core/vpn.js to keep the tunnel up while there are
  // VPN checks to do (the route stays Direct; nobody's player notices). off = VPN results only
  // while the VPN is on, like before 2026-12-17.
  // PROBE_EVERY_MS=0 switches the prober off.
  probeEveryMs: parseMs('PROBE_EVERY_MS', process.env.PROBE_EVERY_MS, 90 * 60 * 1000),
  probeHotEveryMs: parseMs('PROBE_HOT_EVERY_MS', process.env.PROBE_HOT_EVERY_MS, 45 * 60 * 1000),
  probeArchivedHotEveryMs: parseMs('PROBE_ARCHIVED_HOT_EVERY_MS', process.env.PROBE_ARCHIVED_HOT_EVERY_MS, 3 * 60 * 60 * 1000),
  probeArchivedEveryMs: parseMs('PROBE_ARCHIVED_EVERY_MS', process.env.PROBE_ARCHIVED_EVERY_MS, 12 * 60 * 60 * 1000),
  probeNightFactor: parseCount('PROBE_NIGHT_FACTOR', process.env.PROBE_NIGHT_FACTOR, 3),
  probeArchiveAfterMs: parseMs('PROBE_ARCHIVE_AFTER_MS', process.env.PROBE_ARCHIVE_AFTER_MS, 10 * 24 * 60 * 60 * 1000),
  probeVpnInDirect: !['0', 'off', 'false', 'no'].includes(String(process.env.PROBE_VPN_IN_DIRECT || '').toLowerCase()),
  probeFreshMs: parseMs('PROBE_FRESH_MS', process.env.PROBE_FRESH_MS, 2 * 60 * 60 * 1000),
  probeAceMinKbps: parseCount('PROBE_ACE_MIN_KBPS', process.env.PROBE_ACE_MIN_KBPS, 800),
  probeGapMs: parseMs('PROBE_GAP_MS', process.env.PROBE_GAP_MS, 10000),
  probeAceTimeoutMs: parseMs('PROBE_ACE_TIMEOUT_MS', process.env.PROBE_ACE_TIMEOUT_MS, 25000),

  // Ad-hoc paste + robustness (Phase 3). Pasting an arbitrary link is the abusable
  // surface, so POST /stream/resolve is rate-limited (fixed window per client IP).
  // maxRedirects caps how many hops the SSRF guard will follow (each re-validated).
  adhocRateWindowMs: parseMs('ADHOC_RATE_WINDOW_MS', process.env.ADHOC_RATE_WINDOW_MS, 60000),
  adhocRateMax: parseCount('ADHOC_RATE_MAX', process.env.ADHOC_RATE_MAX, 20),
  maxRedirects: parseMs('MAX_REDIRECTS', process.env.MAX_REDIRECTS, 3),

  // Guía (EPG). Comma-separated XMLTV feed urls (.xml or .xml.gz), fetched on boot and
  // every EPG_REFRESH_MS. Also settable by an admin from Ajustes (core/settings.js) as long
  // as EPG_FEEDS is not in the environment. Order matters: when two feeds define the same
  // channel id, the LATER feed wins. None = no Guía, which is how a new install starts.
  epgFeeds: (process.env.EPG_FEEDS ?? own.epgFeeds ?? '')
    .split(',')
    .map((u) => u.trim())
    .filter(Boolean),
  epgRefreshMs: parseMs('EPG_REFRESH_MS', process.env.EPG_REFRESH_MS, 6 * 60 * 60 * 1000),
  epgFetchTimeoutMs: parseMs('EPG_FETCH_TIMEOUT_MS', process.env.EPG_FETCH_TIMEOUT_MS, 60000),
};

// The SQLite database file (favorites) lives inside the data dir.
config.dbFile = process.env.DB_FILE || path.join(config.dataDir, 'kage.db');

// The Acestream engine lives on an internal host (e.g. acestream:6878 on the compose
// network), so its address is private — the anti-SSRF guard would block it. Exempt that
// one trusted host by deriving it from ACE_ENGINE_URL (host[:port], empty if unset).
const hostOf = (u) => {
  if (!u) return '';
  try {
    return new URL(u).host;
  } catch {
    return '';
  }
};
// Same for the engine inside the VPN (host:port, e.g. kage-vpn:6878). The port matters: the
// exemption must not cover gluetun's control server (:8000) or proxy (:8888) on that host.
config.engineVpnHost = '';
// Both, as a list. The engines can change while Kage runs (Ajustes), so this one array is
// edited in place: whoever holds it always sees the current engines.
config.engineHosts = [];
// What the SSRF guard lets through: the engines, plus the home-network servers of the imported
// M3U lists (core/playlists.js). Edited in place too.
config.trustedHosts = [];
let listHosts = [];
const trust = () => config.trustedHosts.splice(0, Infinity, ...config.engineHosts, ...listHosts);
const engines = () => {
  config.engineHosts.splice(0, Infinity, ...[config.engineHost, config.engineVpnHost].filter(Boolean));
  trust();
};
config.setAceEngine = (url) => {
  config.aceEngineUrl = url;
  config.engineHost = hostOf(url);
  engines();
};
config.setAceEngineVpn = (url) => {
  config.aceEngineVpnUrl = url;
  config.engineVpnHost = hostOf(url);
  engines();
};
config.setListHosts = (hosts) => { listHosts = hosts; trust(); };
config.setAceEngine(config.aceEngineUrl);
config.setAceEngineVpn(config.aceEngineVpnUrl);

const AUTH_MODES = ['local', 'proxy', 'none', 'hub'];
if (!AUTH_MODES.includes(config.authMode)) {
  throw new Error(`Invalid AUTH_MODE "${config.authMode}": expected ${AUTH_MODES.join(' | ')}`);
}
if (config.authMode === 'proxy' && !config.proxyAdmins.length) {
  // eslint-disable-next-line no-console
  console.warn('[config] AUTH_MODE=proxy without AUTH_PROXY_ADMINS: nobody can manage channels or settings');
}

// The secret nobody has to think about: created on the first boot, reused ever after.
function ownSecret() {
  const file = path.join(config.dataDir, 'session-secret');
  fs.mkdirSync(config.dataDir, { recursive: true });
  try {
    fs.writeFileSync(file, crypto.randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' });
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
  }
  const secret = fs.readFileSync(file, 'utf8').trim();
  if (!secret) throw new Error(`${file} is empty: delete it and start again`);
  return secret;
}

// In hub mode the secret MUST match the hub's, or Kage can't verify the SSO cookie: required in
// production; in dev a missing one is a hard warning.
if (!config.sessionSecret && config.authMode !== 'hub') config.sessionSecret = ownSecret();
if (!config.sessionSecret) {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('SESSION_SECRET is required in production with AUTH_MODE=hub (must match the hub)');
  }
  config.sessionSecret = crypto.randomBytes(32).toString('hex');
  // eslint-disable-next-line no-console
  console.warn('[config] SESSION_SECRET unset — using a random one; SSO will NOT verify hub cookies until it matches the hub');
}

module.exports = config;
