// Shared source validation for the channel editors. A channel "source" is a pasted link the user
// (or an admin) gives us: an Acestream id/url or an HLS .m3u8. Validating one is the abusable,
// security-sensitive part (anti-SSRF + a playlist probe), so it lives here once and is reused by
// BOTH routes/userChannels.js (user channels) and routes/adminCatalog.js (factory channels) — they
// build identical, canonical {type,url,label,language,quality} source lists.
//
// Extracted verbatim from routes/userChannels.js (Phase 7) so behaviour is unchanged; the route
// keeps the bits that differ (its own category set, title rules, duplicate search across stores).

const { assertPublicUrl, safeFetch } = require('./ssrf');
const { isPlaylist } = require('./hls');
const { parseAceContentId } = require('./acestream');

// Some sources (CDNs, RTVE) vary on non-browser clients; present as a browser (same as stream.js).
const UPSTREAM_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

// Short ISO-639-1 allow-list for the optional per-source language (shown as a flag in the UI).
// Optional and forgiving: an unknown/empty value just stores null.
const LANGS = new Set(['es', 'en', 'fr', 'pt', 'it', 'de', 'ar', 'ca', 'gl', 'eu']);
function cleanLang(raw) {
  const l = String(raw || '').trim().toLowerCase();
  return LANGS.has(l) ? l : null;
}

// Optional declared quality per source ("1080p"…). Orientative only — the player reports the real
// playing height live. Normalized against a short allow-list; anything else stores null.
const QUALITIES = new Set(['4K', '1080p', '720p', '480p', 'SD']);
function cleanQuality(raw) {
  const q = String(raw || '').trim();
  if (QUALITIES.has(q)) return q;
  const up = q.toUpperCase();
  return up === '4K' || up === 'SD' ? up : null;
}

const MESSAGES = {
  empty: 'una de las fuentes está vacía',
  not_playlist: 'un enlace no parece una lista HLS (.m3u8)',
  upstream: 'una de las fuentes no responde',
  ssrf_blocked: 'un enlace apunta a una dirección no permitida',
  dns_fail: 'no se pudo resolver uno de los enlaces',
  bad_scheme: 'esquema no permitido',
  bad_input: 'pega una URL http(s), acestream:// o un ID de 40 caracteres',
};

// Build a validator bound to the runtime config (engine host allow-list, timeouts). Returns the
// two functions the routes call plus the small cleaners they share.
function createSourceValidator({ config }) {
  const allowHosts = config.trustedHosts; // live: see config.js

  // Classify + validate one pasted source. Acestream id → canonical acestream:// url.
  // HLS url → anti-SSRF check + a probe that it looks like a playlist. Throws { code }.
  async function validateSource(rawInput) {
    const input = String(rawInput || '').trim();
    if (!input) throw { code: 'empty' };

    const id = parseAceContentId(input);
    if (id) return { type: 'acestream', url: `acestream://${id}` };

    if (/^https?:\/\//i.test(input)) {
      let safeUrl;
      try {
        safeUrl = await assertPublicUrl(input, { allowHosts });
      } catch (e) {
        throw { code: e.code || 'bad_url' };
      }
      let probe;
      try {
        probe = await safeFetch(safeUrl, {
          allowHosts, maxRedirects: config.maxRedirects, timeoutMs: config.upstreamTimeoutMs, userAgent: UPSTREAM_UA,
        });
      } catch {
        throw { code: 'upstream' };
      }
      const ok = probe.ok;
      const looks = isPlaylist(probe.url || safeUrl, probe.headers.get('content-type'));
      try { await probe.body?.cancel(); } catch { /* ignore */ }
      if (!ok) throw { code: 'upstream' };
      if (!looks) throw { code: 'not_playlist' };
      return { type: 'hls', url: safeUrl };
    }

    throw { code: 'bad_input' };
  }

  const msgFor = (code) => MESSAGES[code] || 'fuente no válida';

  // Validate the whole source list, labelling them Fuente 1/2/… when there's more than one. Each raw
  // source is a bare url string or an object { url, language?, quality? }. In edit mode (`existing`
  // provided — the channel's current sources) an item may instead be { keep: oldIdx, language?, quality? }
  // to KEEP a source whose url the client never received (origins stay server-side): its url/type are
  // preserved while its position/metadata can change. Returns { sources, keptFrom } where keptFrom[i]
  // is the OLD index a kept source came from (null for new/replaced), so the health layer can follow
  // each source to its new position. Returns null (after writing an error response) on bad input.
  async function buildSources(rawSources, res, existing = null) {
    if (!Array.isArray(rawSources) || rawSources.length === 0) {
      res.status(400).json({ error: 'añade al menos una fuente' });
      return null;
    }
    const sources = [];
    const keptFrom = [];
    const labelFor = (i) => (rawSources.length > 1 ? `Fuente ${i + 1}` : null);
    for (let i = 0; i < rawSources.length; i++) {
      const raw = rawSources[i];
      const obj = raw && typeof raw === 'object' ? raw : null;
      const language = obj ? cleanLang(obj.language) : null;
      const quality = obj ? cleanQuality(obj.quality) : null;
      // Keep an existing source untouched: referenced by its old index (the client never got its url).
      if (existing && obj && Number.isInteger(obj.keep)) {
        const prev = existing[obj.keep];
        if (!prev) { res.status(400).json({ error: 'una de las fuentes a conservar ya no existe' }); return null; }
        sources.push({ type: prev.type, url: prev.url, label: labelFor(i), language, quality });
        keptFrom.push(obj.keep);
        continue;
      }
      try {
        const s = await validateSource(obj ? obj.url : raw);
        sources.push({ ...s, label: labelFor(i), language, quality });
        keptFrom.push(null);
      } catch (e) {
        res.status(400).json({ error: msgFor(e.code) });
        return null;
      }
    }
    return { sources, keptFrom };
  }

  return { validateSource, buildSources, msgFor, cleanLang, cleanQuality };
}

module.exports = { createSourceValidator, cleanLang, cleanQuality };
