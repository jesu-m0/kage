// Acestream resolution (Phase 2). Pure helpers, no Express. A catalog item with
// stream_type:"acestream" carries `acestream://<contentId>`; the backend turns that into
// the engine's HLS manifest URL (ghcr.io/martinbjeldbak/acestream-http-proxy on :6878) and
// then feeds the playlist into the SAME Phase 1 rewriting/proxy machinery (core/hls.js).
// No ffmpeg: the engine already segments the stream into HLS.

const crypto = require('crypto');

// Acestream content ids are 40 hex chars (a SHA-1). Accept the canonical
// `acestream://<id>` form (what the catalog uses) and tolerate a bare id.
const ACE_RE = /^(?:acestream:\/\/)?([0-9a-f]{40})$/i;

// Parse a catalog stream_url into its content id, or null if it isn't a valid acestream ref.
function parseAceContentId(streamUrl) {
  const m = ACE_RE.exec(String(streamUrl || '').trim());
  return m ? m[1].toLowerCase() : null;
}

// A stable per-channel player id. The engine uses `pid` to tell player sessions apart;
// keeping it stable per channel means re-fetches (the live player re-pulls the manifest)
// reuse the same engine session instead of spinning up a new one each time.
function pidFor(channelId) {
  return crypto.createHash('sha256').update(String(channelId)).digest('hex').slice(0, 16);
}

// The engine's HLS entry point for a content id.
function manifestUrl(engineUrl, contentId, pid) {
  return `${engineUrl}/ace/manifest.m3u8?id=${contentId}&pid=${pid}`;
}

// Live P2P telemetry (Phase 10). The engine's `getstream` (json) returns, alongside the
// playback url, a `stat_url` that — polled — reports the live session: peers, down/up speed and
// a status code. Using the SAME pid as the manifest reuses the existing engine session instead of
// spawning a new one. NOTE: the engine's stat shape can vary by version; parseAceStats is lenient
// (any missing field → null) and the route degrades to { available:false } on any hiccup.
function getStreamUrl(engineUrl, contentId, pid) {
  return `${engineUrl}/ace/getstream?format=json&id=${contentId}&pid=${pid}`;
}

// The SAME HLS entry the player uses (manifestUrl), answered as json: { playback_url, stat_url,
// command_url }. With the player's pid it hands back the player's own session — same segments,
// same playback_url on every call (checked 2026-10-24) — so reading its stat_url costs nothing.
// getstream above does NOT: it opens a second (TS) consumption of the content that competes with
// the segments, which is why the live stats were switched off on 2026-06-19.
function manifestJsonUrl(engineUrl, contentId, pid) {
  return `${manifestUrl(engineUrl, contentId, pid)}&format=json`;
}

// Pull the stat polling url out of a getstream json response, normalized to the configured engine
// origin (the engine likes to answer with its own 127.0.0.1:6878 self-host). Null if absent.
function statUrlFrom(getstreamJson, engineUrl) {
  const u = getstreamJson && getstreamJson.response && getstreamJson.response.stat_url;
  return u ? normalizeEngineOrigin(u, engineUrl) : null;
}

// Normalize a stat json response to the metrics we surface. Speeds are kbps in the engine.
function parseAceStats(statJson) {
  const r = (statJson && statJson.response) || {};
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  return {
    status: typeof r.status === 'string' ? r.status : null, // 'prebuf' | 'dl' | 'check' | 'idle' …
    peers: num(r.peers),
    speed_down: num(r.speed_down),
    speed_up: num(r.speed_up),
    downloaded: num(r.downloaded),
  };
}

// The engine may emit absolute segment/playlist URLs using its own self-host
// (http://127.0.0.1:6878 or http://localhost:6878). Rewrite those origins to the
// configured engineUrl BEFORE handing the playlist to rewritePlaylist, so the proxy
// fetches the engine — not kage-api itself.
function normalizeEngineOrigin(text, engineUrl) {
  return String(text).replace(/https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?/gi, engineUrl);
}

module.exports = {
  parseAceContentId, pidFor, manifestUrl, normalizeEngineOrigin,
  getStreamUrl, manifestJsonUrl, statUrlFrom, parseAceStats,
};
