// In-memory ring buffer of recent backend events, for the admin panel (Phase 4).
// The operational moments worth seeing at a glance — a stream starting, the acestream
// concurrency limit being hit, an upstream failing, an ad-hoc link resolving, an admin
// cutting a session — are appended here so the panel can show "what just happened"
// without standing up a log pipeline. It's a tiny, bounded, process-local buffer (oldest
// dropped past `max`), exactly like the stream-session registry it sits beside: it is NOT
// durable (a restart clears it) and it is NOT the container logs — `console.error` still
// carries the gory upstream detail for `docker logs`. Each entry is pre-rendered into a
// short Spanish line (`text`) plus a `level` for tinting and the denormalised user/channel
// labels, so the route can serve it verbatim.

function createEventLog({ max = 200 } = {}) {
  const buf = [];
  let seq = 0;

  // level: 'info' | 'warn' | 'error'. user/channel are display labels (already resolved
  // by the caller), kept for context — `text` is the line the panel shows.
  function record({ level = 'info', type = 'event', text, user = null, channel = null }) {
    const e = { id: ++seq, ts: Date.now(), level, type, text: String(text || ''), user, channel };
    buf.push(e);
    if (buf.length > max) buf.shift();
    return e;
  }

  // Newest-first, capped at `limit` (default: everything held).
  function list(limit = max) {
    const n = Math.max(0, Math.min(limit, buf.length));
    return buf.slice(buf.length - n).reverse();
  }

  return { record, list };
}

module.exports = { createEventLog };
