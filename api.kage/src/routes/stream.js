// Stream routes (Phase 1 — IPTV). For an item with stream_type:"hls" the backend
// does a rewriting pass-through of the .m3u8: it fetches the playlist server-side,
// rewrites every variant/segment/key reference to point back at /stream/proxy, and
// serves that. The browser (hls.js, or native HLS on Safari) then only ever talks to
// Kage's own origin — origin hidden, no CORS, and auth in front of every byte.
//
// Every playlist/segment request touches an in-memory session (streamSessions); a
// reaper drops the quiet ones after a timeout. That bookkeeping is the foundation for
// the Phase 2 concurrency limit. No ffmpeg: these sources are already .m3u8, so the
// pass-through is pure.

const express = require('express');
const { Readable } = require('stream');
const { signUrl, verifyUrl, rewritePlaylist, isPlaylist } = require('../core/hls');
const { parseAceContentId, pidFor, manifestUrl, normalizeEngineOrigin, manifestJsonUrl, statUrlFrom, parseAceStats } = require('../core/acestream');
const { assertPublicUrl, safeFetch } = require('../core/ssrf');
const { readPlaylist } = require('../core/readBody');
const { rateLimit } = require('../middleware/rateLimit');

// Some sources (CDNs, RTVE) reject or vary on non-browser clients; present as one.
const UPSTREAM_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

module.exports = function streamRoutes({ config, guards, channels, sessions, events, health, metrics, recent, vpn }) {
  const router = express.Router();
  const secret = config.sessionSecret;

  // Passively record a playback outcome for a known channel source so health derives itself
  // (Phase 6). Only real channels (factory or user) with a source index count; ad-hoc
  // (ace:<id>/adhoc) has neither.
  function recordHealth(channelId, srcIdx, ok, opts) {
    if (srcIdx === null || srcIdx === undefined) return;
    if (!channels.has(channelId)) return;
    health.recordOutcome(channelId, srcIdx, ok, opts);
  }
  // The Acestream engines and the home-network servers of the imported M3U lists are internal
  // hosts; everything else must resolve to a public IP.
  const allowHosts = config.trustedHosts; // live: see config.js

  // Human labels for the admin event log (Phase 4). A channel id may be a catalog item, a
  // synthetic ad-hoc acestream id (`ace:<contentId>`), or the literal `adhoc` HLS marker.
  const userLabel = (u) => (u && (u.name || u.username || u.email)) || 'alguien';
  const channelLabel = (id) => {
    const it = channels.item(id);
    if (it) return it.title;
    if (typeof id === 'string' && id.startsWith('ace:')) return 'Enlace Acestream';
    if (id === 'adhoc') return 'Enlace ad-hoc';
    return String(id);
  };
  // Record a "stream started" event only the first time we see this user+channel — the
  // live player re-touches the same session every few seconds, which must not spam the log.
  function touchAndLog(req, channelId, kind, extra = null) {
    const fresh = !sessions.has(req.user.sub, channelId);
    sessions.touch(req.user.sub, channelId, kind, extra);
    if (fresh) {
      metrics.recordPlay(channelId, req.user.sub);
      if (channels.has(channelId)) recent.record(req.user.sub, channelId); // not ad-hoc
      events.record({
        level: 'info', type: 'play', text: `▶ ${channelLabel(channelId)}`,
        user: userLabel(req.user), channel: channelLabel(channelId),
      });
    }
    metrics.observeConcurrency(sessions.count());
  }

  // A session an admin just cut (POST /admin/sessions/kill) is blocked for a short cooldown.
  // The pass-through is stateless, so without refusing here the viewer's player would simply
  // re-create the session on its next playlist/segment fetch and "Cortar" would do nothing.
  // Returns true (and sends a 403) when the request must be refused. Check it before touching
  // or fetching anything; the block lapses on its own so the viewer can start the channel again.
  function refuseIfCut(req, res, channelId) {
    if (sessions.isBlocked(req.user.sub, channelId)) {
      res.status(403).json({ error: 'sesión cortada por un administrador' });
      return true;
    }
    return false;
  }

  // Stream kind for session bookkeeping (the acestream concurrency limit counts these).
  // Ad-hoc acestream uses a synthetic `ace:<contentId>` id that isn't in the catalog, so
  // recognise that prefix too — otherwise its per-segment touches would flip the session
  // to 'hls' and free the engine slot while it's still playing. A v2 channel can carry
  // several sources; count it as acestream if ANY source is (in practice all sources of a
  // channel share a type). Erring toward 'acestream' is the safe side of a concurrency cap.
  const kindOf = (channelId) => {
    if (typeof channelId === 'string' && channelId.startsWith('ace:')) return 'acestream';
    return channels.sourcesOf(channelId).some((s) => s.type === 'acestream') ? 'acestream' : 'hls';
  };

  // Resolve the ?src=N source index against a channel's source list. Missing/empty → 0
  // (the first, best-ranked source). Out of range or non-integer → -1 (404). The order
  // here matches the order publicChannel exposed, so the player's ?src=N is unambiguous.
  function sourceIndex(raw, len) {
    if (raw === undefined || raw === '') return 0;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 0 || n >= len) return -1;
    return n;
  }

  // Fetch an upstream URL with a browser UA and a hard timeout on the response head.
  // Acestream's manifest needs a longer timeout (P2P bootstrap), passed explicitly.
  // safeFetch applies the anti-SSRF guard to the URL and to every redirect hop, so ALL
  // upstream fetches — catalog entry, ad-hoc, and the per-segment proxy — are protected
  // by one uniform check. The engine host is allow-listed; public CDNs pass untouched.
  // With the VPN switch on, public hops go out through gluetun (core/vpn.js decides, per fetch,
  // so an IPTV stream follows the switch from its next segment on).
  async function fetchUpstream(url, timeoutMs = config.upstreamTimeoutMs) {
    return safeFetch(url, {
      allowHosts,
      maxRedirects: config.maxRedirects,
      timeoutMs,
      userAgent: UPSTREAM_UA,
      via: vpn.current().via,
    });
  }

  // The VPN is down and Kage may not go out without it (config.vpnStrict): refuse before anything
  // is fetched or counted against the source. A server at home doesn't go through the VPN, so it
  // still plays; an engine does go out on its own, so it doesn't.
  function refuseIfVpnDown(res, url = null) {
    if (!vpn.current().blocked) return false;
    if (url) {
      const { host } = new URL(url);
      if (allowHosts.includes(host) && !config.engineHosts.includes(host)) return false;
    }
    res.status(503).json({ error: 'la VPN no está conectada' });
    return true;
  }

  // Relative proxy URL for an absolute upstream URL. Relative (not absolute-path) so it
  // resolves against whatever prefix the browser used — `/api/...` in prod, the dev
  // origin locally — and it's identical at every nesting depth because every entry
  // playlist (/stream/:id.m3u8, /stream/ace-:contentId.m3u8) and the proxy (/stream/proxy)
  // sit DIRECTLY under /stream/. Any new entry route must keep that depth, or the browser
  // resolves `proxy?u=…` against the wrong directory and the stream 404s (see the ace route).
  function makeProxyUrl(absUrl, channelId) {
    const u = Buffer.from(absUrl).toString('base64url');
    const s = signUrl(absUrl, secret);
    return `proxy?u=${u}&s=${s}&id=${encodeURIComponent(channelId)}`;
  }

  function servePlaylist(res, text, baseUrl, channelId) {
    const body = rewritePlaylist(text, baseUrl, (abs) => makeProxyUrl(abs, channelId));
    res.set('Content-Type', 'application/vnd.apple.mpegurl');
    res.set('Cache-Control', 'no-store');
    res.send(body);
  }

  // Resolve an Acestream content id to the engine's HLS manifest and serve it through the
  // same rewriting/proxy as HLS. Shared by the catalog entry (channelId = the catalog id)
  // and the ad-hoc route (a synthetic, stable id) so both count against the SAME engine
  // concurrency limit (keyed by channelId). `pidKey` is the engine session id: it defaults
  // to channelId but a multi-source channel passes `<channelId>:<srcIndex>` so each source
  // gets its own engine session (different contentId), while the slot count stays per channel.
  async function serveAcestream(req, res, contentId, channelId, pidKey = channelId, srcIdx = null) {
    if (refuseIfCut(req, res, channelId)) return;
    if (refuseIfVpnDown(res)) return;
    // The engine in use: the direct one, or the one living inside the VPN when the switch is on.
    // The playlist's segment urls point at THAT engine, so a session stays on it until the player
    // reloads (which it does when the switch flips — see core/vpn.js).
    const route = vpn.current();
    const engineUrl = route.engineUrl;
    if (!engineUrl) {
      return res.status(503).json({ error: route.vpn ? 'acestream no pasa por esta VPN' : 'acestream no está disponible ahora mismo' });
    }
    if (!contentId) return res.status(400).json({ error: 'id de acestream inválido' });

    const active = sessions.acestreamChannelIds();
    if (!active.has(channelId) && active.size >= config.maxAcestreamStreams) {
      metrics.recordLimit();
      events.record({
        level: 'warn', type: 'limit',
        text: `Límite Acestream alcanzado (${config.maxAcestreamStreams})`,
        user: userLabel(req.user), channel: channelLabel(channelId),
      });
      return res.status(503).json({ error: 'límite de canales acestream alcanzado, prueba en un momento' });
    }

    const url = manifestUrl(engineUrl, contentId, pidFor(pidKey));
    try {
      const upstream = await fetchUpstream(url, config.aceUpstreamTimeoutMs);
      if (!upstream.ok) {
        recordHealth(channelId, srcIdx, false, { autoArchive: false });
        metrics.recordError();
        events.record({ level: 'error', type: 'error', text: `${channelLabel(channelId)} no responde`, user: userLabel(req.user), channel: channelLabel(channelId) });
        return res.status(502).json({ error: 'el canal no responde' });
      }
      const text = normalizeEngineOrigin(await upstream.text(), engineUrl);
      // The engine answers 200 with a plain-text body (e.g. "start timeout") when it can't
      // bootstrap the P2P stream — no peers / channel not live. Forwarding that to hls.js as a
      // .m3u8 makes the player hang on un-parseable garbage ("cargando para siempre"); detect a
      // non-playlist body and surface a clean failure so the player errors/fails over instead.
      if (!text.trimStart().startsWith('#EXTM3U')) {
        recordHealth(channelId, srcIdx, false, { autoArchive: false });
        metrics.recordError();
        events.record({ level: 'error', type: 'error', text: `${channelLabel(channelId)} sin señal (sin peers)`, user: userLabel(req.user), channel: channelLabel(channelId) });
        return res.status(502).json({ error: 'el canal no tiene señal ahora mismo (sin peers)' });
      }
      recordHealth(channelId, srcIdx, true);
      touchAndLog(req, channelId, 'acestream', { contentId, route: route.vpn ? 'vpn' : 'direct' });
      return servePlaylist(res, text, upstream.url || url, channelId);
    } catch (e) {
      // P2P bootstrap timeout/error is usually transient (peer availability), not a dead link →
      // record the fail (derives 'down'/deranks) but don't auto-archive it out of the failover order.
      recordHealth(channelId, srcIdx, false, { autoArchive: false });
      metrics.recordError();
      // eslint-disable-next-line no-console
      console.error('[kage] acestream entry failed for', channelId, '-', e.message);
      events.record({ level: 'error', type: 'error', text: `${channelLabel(channelId)} no se pudo cargar`, user: userLabel(req.user), channel: channelLabel(channelId) });
      return res.status(502).json({ error: 'no se pudo cargar el canal' });
    }
  }

  // GET /stream/ace-:contentId.m3u8 — entry point for an ad-hoc Acestream id (Phase 3).
  // No catalog item exists, so the session/pid key is synthetic (ace:<id>) but stable, and
  // it shares the catalog's engine concurrency limit. It MUST sit directly under /stream/
  // (one path segment, like the catalog entry) because the rewritten playlist points at the
  // proxy with a RELATIVE `proxy?u=…` — see makeProxyUrl. This route used to live at
  // /stream/ace/<id>.m3u8, one level deeper, so the browser resolved every segment to
  // /stream/ace/proxy (404) and a pasted Acestream link never played. Declared before the
  // catalog route so `ace-<40hex>` is never looked up as a channel id; the regex keeps any
  // other `ace-…` id falling through to the catalog as before.
  router.get('/stream/ace-:contentId([0-9a-f]{40}).m3u8', guards.requireSession, async (req, res) => {
    const contentId = parseAceContentId(req.params.contentId);
    if (!contentId) return res.status(400).json({ error: 'id de acestream inválido' });
    return serveAcestream(req, res, contentId, `ace:${contentId}`);
  });

  // GET /stream/:id.m3u8?src=N — entry point for a channel. (ids in the catalog have no dots.)
  // A v2 channel has one or more sources; ?src=N picks one (default 0). The player walks the
  // sources (?src=0,1,2…) on its own when one fails — see components/Player.js.
  router.get('/stream/:id.m3u8', guards.requireSession, async (req, res) => {
    const channel = channels.item(req.params.id);
    if (!channel) return res.status(404).json({ error: 'canal no encontrado' });
    if (refuseIfCut(req, res, channel.id)) return;

    const sources = channels.sourcesOf(channel.id);
    const n = sourceIndex(req.query.src, sources.length);
    if (n < 0) return res.status(404).json({ error: 'fuente no encontrada' });
    const source = sources[n];

    // IPTV/HLS: pure rewriting pass-through of the upstream .m3u8 (Phase 1).
    if (source.type === 'hls') {
      if (refuseIfVpnDown(res, source.url)) return;
      try {
        const upstream = await fetchUpstream(source.url);
        if (!upstream.ok) {
          recordHealth(channel.id, n, false);
          metrics.recordError();
          events.record({ level: 'error', type: 'error', text: `${channel.title} no responde`, user: userLabel(req.user), channel: channel.title });
          return res.status(502).json({ error: 'la fuente no responde' });
        }
        const text = await readPlaylist(upstream, config.upstreamTimeoutMs); // throws if it isn't one
        recordHealth(channel.id, n, true);
        touchAndLog(req, channel.id, 'hls');
        servePlaylist(res, text, upstream.url || source.url, channel.id);
      } catch (e) {
        recordHealth(channel.id, n, false);
        metrics.recordError();
        // eslint-disable-next-line no-console
        console.error('[kage] stream entry failed for', req.params.id, 'src', n, '-', e.message);
        events.record({ level: 'error', type: 'error', text: `${channel.title} no se pudo cargar`, user: userLabel(req.user), channel: channel.title });
        res.status(502).json({ error: 'no se pudo cargar el stream' });
      }
      return;
    }

    // Acestream (Phase 2): resolve the content id to the engine's HLS manifest, then run
    // it through the very same rewriting/proxy as HLS. The engine bootstrap is slow, so
    // it gets its own timeout, and a concurrency limit caps active engine slots. The pid
    // is per-source so different sources of the same channel don't share an engine session.
    if (source.type === 'acestream') {
      return serveAcestream(req, res, parseAceContentId(source.url), channel.id, `${channel.id}:${n}`, n);
    }

    return res.status(400).json({ error: 'tipo de stream no soportado' });
  });

  // Cache of the engine's stat_url keyed by pid. It is derived from the player's OWN HLS session
  // (manifestJsonUrl, same pid) — never from getstream, which opens a second consumption and stalled
  // playback (stats were off from 2026-06-19 to 2026-10-24 for that). Derived once, then only the
  // lightweight stat_url is polled.
  // Invalidated on a failed stat fetch (session changed) and after a short TTL (belt-and-suspenders).
  const STAT_URL_TTL_MS = 5 * 60_000;
  const statUrlCache = new Map();
  const statUrlCacheGet = (pid) => {
    const e = statUrlCache.get(pid);
    if (!e) return null;
    if (e.exp <= Date.now()) { statUrlCache.delete(pid); return null; }
    return e.url;
  };

  // GET /stream/:id/stats?src=N — live P2P telemetry for the source in use (Phase 10), polled by
  // the channel page while playing. Acestream only: asks the engine (same pid as the manifest, so
  // it reuses the session) for peers/speed/status. HLS sources, no engine, or any engine hiccup →
  // { available:false } so the UI just hides those metrics — never a 500. Read-only: it doesn't
  // touch sessions, the concurrency cap or health. Two path segments, so it never collides with
  // the single-segment /stream/:id.m3u8 entry route.
  router.get('/stream/:id/stats', guards.requireSession, async (req, res) => {
    const channel = channels.item(req.params.id);
    if (!channel) return res.status(404).json({ error: 'canal no encontrado' });
    const sources = channels.sourcesOf(channel.id);
    const n = sourceIndex(req.query.src, sources.length);
    if (n < 0) return res.status(404).json({ error: 'fuente no encontrada' });
    const source = sources[n];
    const engineUrl = vpn.current().engineUrl;
    if (source.type !== 'acestream' || !engineUrl) return res.json({ available: false });
    const contentId = parseAceContentId(source.url);
    if (!contentId) return res.json({ available: false });

    try {
      const pid = pidFor(`${channel.id}:${n}`);
      // Reuse the cached stat_url; only ask the manifest (json) when we don't have one (first poll / expiry).
      let statUrl = statUrlCacheGet(pid);
      if (!statUrl) {
        const gs = await fetchUpstream(manifestJsonUrl(engineUrl, contentId, pid), config.upstreamTimeoutMs);
        if (!gs.ok) return res.json({ available: false });
        statUrl = statUrlFrom(await gs.json(), engineUrl);
        if (!statUrl) return res.json({ available: false });
        statUrlCache.set(pid, { url: statUrl, exp: Date.now() + STAT_URL_TTL_MS });
      }
      const st = await fetchUpstream(statUrl, config.upstreamTimeoutMs);
      if (!st.ok) { statUrlCache.delete(pid); return res.json({ available: false }); } // session changed → re-derive
      return res.json({ available: true, ...parseAceStats(await st.json()) });
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error('[kage] acestream stats failed for', channel.id, 'src', n, '-', e.message);
      return res.json({ available: false });
    }
  });

  // POST /stream/resolve — ad-hoc paste entry point (Phase 3). The frontend posts the raw
  // pasted text; the backend (never the client) classifies and validates it, then returns
  // a same-origin URL the player can load. Rate-limited: pasting a link is the one abusable
  // surface (it triggers a DNS resolve + upstream fetch).
  const adhocLimiter = rateLimit({ windowMs: config.adhocRateWindowMs, max: config.adhocRateMax });
  router.post('/stream/resolve', guards.requireSession, adhocLimiter, async (req, res) => {
    const input = String((req.body && req.body.input) || '').trim();
    const badInput = 'pega una URL http(s), acestream:// o un ID de 40 caracteres';
    if (!input) return res.status(400).json({ error: badInput });

    // Acestream id (acestream://<40hex> or a bare 40-hex). Plays via the ace entry route.
    const contentId = parseAceContentId(input);
    if (contentId) {
      if (!config.aceEngineUrl) {
        return res.status(503).json({ error: 'acestream no está disponible ahora mismo' });
      }
      return res.json({ type: 'acestream', src: `/stream/ace-${contentId}.m3u8`, title: 'Enlace Acestream' });
    }

    // HLS URL. Validate against SSRF up front (clear error), confirm it looks like a
    // playlist, then hand back a signed /stream/proxy URL — the proxy already detects and
    // rewrites playlists recursively, and each fetched child is guarded by safeFetch.
    if (/^https?:\/\//i.test(input)) {
      if (refuseIfVpnDown(res)) return;
      let safeUrl;
      try {
        const via = vpn.current().via;
        safeUrl = await assertPublicUrl(input, { allowHosts, resolveHost: via ? via.resolveHost : undefined });
      } catch (e) {
        const msg = e.code === 'ssrf_blocked' ? 'ese enlace apunta a una dirección no permitida'
          : e.code === 'dns_fail' ? 'no se pudo resolver ese enlace'
          : e.code === 'bad_scheme' ? 'esquema no permitido'
          : 'enlace no válido';
        return res.status(400).json({ error: msg });
      }

      try {
        const probe = await fetchUpstream(safeUrl);
        const ok = probe.ok;
        const looksPlaylist = isPlaylist(probe.url || safeUrl, probe.headers.get('content-type'));
        try { await probe.body?.cancel(); } catch { /* ignore */ }
        if (!ok) return res.status(502).json({ error: 'la fuente no responde' });
        if (!looksPlaylist) return res.status(400).json({ error: 'el enlace no parece una lista HLS (.m3u8)' });
      } catch (e) {
        // eslint-disable-next-line no-console
        console.error('[kage] resolve probe failed -', e.message);
        return res.status(502).json({ error: 'no se pudo abrir el enlace' });
      }

      const u = Buffer.from(safeUrl).toString('base64url');
      const s = signUrl(safeUrl, secret);
      return res.json({ type: 'hls', src: `/stream/proxy?u=${u}&s=${s}&id=adhoc`, title: 'Enlace IPTV' });
    }

    return res.status(400).json({ error: badInput });
  });

  // GET /stream/proxy?u=&s=&id= — generic proxy for nested playlists, segments and keys.
  // Only fetches URLs Kage itself signed (anti-SSRF for Phase 1).
  router.get('/stream/proxy', guards.requireSession, async (req, res) => {
    const sig = req.query.s;
    const channelId = req.query.id ? String(req.query.id) : '';
    let absUrl;
    try {
      absUrl = Buffer.from(String(req.query.u || ''), 'base64url').toString();
    } catch {
      return res.status(400).json({ error: 'url inválida' });
    }
    if (!/^https?:\/\//i.test(absUrl)) return res.status(400).json({ error: 'esquema no permitido' });
    if (!verifyUrl(absUrl, sig, secret)) return res.status(403).json({ error: 'firma inválida' });
    // The live player pulls every segment/playlist through here, so this is where a cut
    // session must be stopped — refuse before re-touching or fetching anything upstream.
    if (channelId && refuseIfCut(req, res, channelId)) return;
    if (refuseIfVpnDown(res, absUrl)) return;

    try {
      // An engine gets the patient Acestream timeout; anything else, IPTV's.
      const fromEngine = config.engineHosts.includes(new URL(absUrl).host);
      const upstream = await fetchUpstream(absUrl, fromEngine ? config.aceSegmentTimeoutMs : config.upstreamTimeoutMs);
      if (!upstream.ok) return res.status(502).json({ error: 'la fuente no responde' });
      // Keep the session's kind in sync so the acestream concurrency count stays accurate
      // (the live player re-pulls segments/playlists through here, not just the entry route).
      // touchAndLog also logs the first "play" for ad-hoc HLS, which has no entry route.
      if (channelId) touchAndLog(req, channelId, kindOf(channelId));

      const ct = upstream.headers.get('content-type');
      if (isPlaylist(upstream.url || absUrl, ct)) {
        const text = await upstream.text();
        return servePlaylist(res, text, upstream.url || absUrl, channelId);
      }

      // Binary segment / encryption key: stream the bytes through verbatim.
      if (ct) res.set('Content-Type', ct);
      const len = upstream.headers.get('content-length');
      if (len) res.set('Content-Length', len);
      res.set('Cache-Control', 'no-store');
      if (!upstream.body) return res.end();

      const nodeStream = Readable.fromWeb(upstream.body);
      res.on('close', () => nodeStream.destroy());
      nodeStream.on('error', () => res.destroy());
      nodeStream.pipe(res);
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error('[kage] stream proxy failed -', e.message);
      if (!res.headersSent) res.status(502).json({ error: 'no se pudo cargar el segmento' });
    }
  });

  return router;
};
