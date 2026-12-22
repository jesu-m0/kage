// Channel thumbnail model. A thumbnail is a single string, one of:
//   ''  / null              → no thumbnail (the UI paints an empty-state tile)
//   'http(s)://…'           → an external photo — LEGACY stored values only. New writes reject it:
//                             external urls are admin territory now, stored apart in
//                             admin_thumb_url (validated by normalizeThumbUrl below) so a user
//                             re-picking the foto/emoji deactivates the url without losing it.
//   '/path'                 → an app-served photo from the bundled set (/channel-photos/…)
//   'emoji://<e>?c=<token>' → a curated emoji on a curated background color, rendered client-side
//
// The emoji form keeps both sets CLOSED: only these 20 emojis and 8 color tokens are accepted
// (the picker offers exactly these, and the backend re-validates — never trust the client). It is
// tiny on the wire (~12 bytes) so /catalog dedupes it for free, and it needs no image hosting.
// Shared by routes/userChannels (user channels) and routes/adminCatalog (factory channels) so both
// validate thumbnails identically. The matching front-end set lives in ui.kage/lib/thumb.js.

// 20 emojis spanning the catalog's themes (deporte, cine/entretenimiento, TV/señal, noticias/mundo,
// música, gaming, infantil, ciencia/naturaleza, cocina/viajes, cultura, destacado, radio).
const EMOJIS = ['⚽', '🏀', '🏎️', '🎬', '🍿', '📺', '📡', '📰', '🌍', '🎵', '🎸', '🎮', '🧸', '🔬', '🐾', '🍳', '✈️', '🎭', '⭐', '🎙️'];
// 8 background color tokens (the hex values live front-side, in lib/thumb.js).
const COLORS = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8'];

const EMOJI_SET = new Set(EMOJIS);
const COLOR_SET = new Set(COLORS);

// Parse the emoji form "emoji://<e>?c=<token>" → { emoji, color }, or null if it isn't that form.
// The emoji is stored raw (no %-encoding): it never contains '?', so [^?]+ captures it cleanly.
function parseEmojiThumb(s) {
  const m = /^emoji:\/\/([^?]+)\?c=([a-z0-9]+)$/i.exec(String(s || ''));
  return m ? { emoji: m[1], color: m[2] } : null;
}

const MAX_THUMB = 500;

// Validate + canonicalize a thumbnail value. Returns { value } (the stored string, '' for "none")
// or { error } with a human message. Closed sets gate the emoji form; single-slash app paths pass
// through (a leading "//" — protocol-relative, i.e. off-site — is NOT a valid app path). External
// http(s) urls are rejected here — those go through the admin-only field (normalizeThumbUrl);
// routes skip re-validation when the value is unchanged, so legacy stored urls keep working.
function normalizeThumb(raw) {
  const th = raw == null ? '' : String(raw).trim();
  if (!th) return { value: '' };

  const em = parseEmojiThumb(th);
  if (em) {
    if (!EMOJI_SET.has(em.emoji)) return { error: 'ese emoji no está en el set' };
    if (!COLOR_SET.has(em.color)) return { error: 'ese color no está en el set' };
    return { value: `emoji://${em.emoji}?c=${em.color}` };
  }
  if (/^https?:\/\//i.test(th)) return { error: 'las miniaturas por URL solo pueden ponerlas los admins' };
  if (/^\/[^/]/.test(th)) return { value: th.slice(0, MAX_THUMB) };
  return { error: 'la miniatura debe ser una foto del set o un emoji del set' };
}

// Validate an admin's thumbnail URL (admin_thumb_url): '' clears it; otherwise it must be an
// absolute http(s) url. No image probe here — the server never fetches it (the viewer's <img>
// does), and the UI falls back to the empty tile when it doesn't load, so a wrong-format link
// degrades gracefully instead of failing the save.
function normalizeThumbUrl(raw) {
  const u = raw == null ? '' : String(raw).trim();
  if (!u) return { value: '' };
  if (!/^https?:\/\//i.test(u)) return { error: 'la URL de la imagen debe empezar por http:// o https://' };
  return { value: u.slice(0, MAX_THUMB) };
}

// Route helper: validate `raw`, writing a 400 and returning undefined on a bad value; otherwise
// returns the canonical string ('' for none). Mirrors the old per-route validThumb so callers are
// unchanged: `const t = validThumb(body.thumbnail, res); if (t === undefined && body.thumbnail) return;`
function validThumb(raw, res) {
  const { value, error } = normalizeThumb(raw);
  if (error) { res.status(400).json({ error }); return undefined; }
  return value;
}

module.exports = { EMOJIS, COLORS, parseEmojiThumb, normalizeThumb, normalizeThumbUrl, validThumb };
