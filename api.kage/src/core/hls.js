// HLS pass-through helpers (pure, no Express). The backend never hands the
// browser an upstream URL directly: it rewrites every reference in the .m3u8 to
// point back at Kage's own /stream/:id/proxy route. That hides the origin, sidesteps
// CORS (most of these sources send no CORS headers), and keeps auth in front of
// every byte. Each proxied URL is HMAC-signed so the proxy only ever fetches URLs
// Kage itself emitted — a cheap anti-SSRF guard for Phase 1 (the full allow-list for
// user-pasted links is Phase 3).

const crypto = require('crypto');

// Sign an absolute upstream URL with the shared session secret. Short hex is plenty:
// the signature only needs to be unforgeable, not collision-proof against a hash db.
function signUrl(absUrl, secret) {
  return crypto.createHmac('sha256', secret).update(absUrl).digest('hex').slice(0, 24);
}

// Constant-time check that `sig` is the signature this server would produce for `absUrl`.
function verifyUrl(absUrl, sig, secret) {
  if (!absUrl || !sig) return false;
  const expected = signUrl(absUrl, secret);
  if (expected.length !== sig.length) return false;
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(sig));
}

// A reference is "rewritable" if it's an absolute http(s) URL or a relative path we can
// resolve against the playlist's base. Anything else (data:, blob:, acestream:, etc.)
// is left untouched.
function resolveRef(ref, baseUrl) {
  try {
    const abs = new URL(ref, baseUrl);
    if (abs.protocol !== 'http:' && abs.protocol !== 'https:') return null;
    return abs.toString();
  } catch {
    return null;
  }
}

// Rewrite a URI="..." attribute (used by #EXT-X-KEY, #EXT-X-MEDIA, #EXT-X-MAP).
function rewriteUriAttr(line, baseUrl, makeProxyUrl) {
  return line.replace(/URI="([^"]*)"/i, (whole, ref) => {
    const abs = resolveRef(ref, baseUrl);
    return abs ? `URI="${makeProxyUrl(abs)}"` : whole;
  });
}

// Parse an .m3u8 line by line and rewrite every reference through makeProxyUrl(absUrl):
//  - standalone URI lines (variant playlists and media segments)
//  - the URI="..." attribute of #EXT-X-KEY / #EXT-X-MEDIA / #EXT-X-MAP
// Comments/tags without URIs are passed through verbatim. Relative refs are resolved
// against baseUrl (the URL the playlist itself was fetched from), which also preserves
// tokenized query-strings (e.g. interactvty.pro).
function rewritePlaylist(text, baseUrl, makeProxyUrl) {
  const lines = text.split(/\r?\n/);
  const out = lines.map((line) => {
    if (line === '') return line;
    if (line.startsWith('#')) {
      if (/^#EXT-X-(KEY|MEDIA|MAP)/i.test(line)) {
        return rewriteUriAttr(line, baseUrl, makeProxyUrl);
      }
      return line;
    }
    // Non-comment line => a URI (variant playlist or segment).
    const abs = resolveRef(line.trim(), baseUrl);
    return abs ? makeProxyUrl(abs) : line;
  });
  return out.join('\n');
}

// Whether an upstream response is itself a playlist (so we must rewrite it again)
// rather than a segment/key (which we stream through as bytes).
function isPlaylist(url, contentType) {
  const ct = (contentType || '').toLowerCase();
  if (ct.includes('mpegurl')) return true; // application/vnd.apple.mpegurl, audio/mpegurl
  return /\.m3u8(\?|$)/i.test(url);
}

module.exports = { signUrl, verifyUrl, rewritePlaylist, isPlaylist };
