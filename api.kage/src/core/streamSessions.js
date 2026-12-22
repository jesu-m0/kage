// In-memory registry of active stream sessions. Every playlist/segment request
// `touch()`es its session; a periodic reaper drops the ones that have gone quiet
// for longer than the timeout. A live HLS player re-fetches the playlist every few
// seconds, so silence reliably means "nobody's watching anymore".
//
// In Phase 1 the pass-through is stateless (no ffmpeg process to kill), so reaping
// just forgets the entry. The point is the bookkeeping: Phase 2 enforces the acestream
// concurrency limit here, via acestreamChannelIds() (active distinct engine slots).

function createStreamSessions({ timeoutMs, blockMs = 30000, sweepMs = 15000 }) {
  const sessions = new Map(); // key `${userSub}:${channelId}` -> { userSub, channelId, kind, startedAt, lastSeen }
  const blocks = new Map(); // key `${userSub}:${channelId}` -> expiry ms (a recently-cut session)

  const keyOf = (userSub, channelId) => `${userSub}:${channelId}`;

  // Mark a session alive (creating it on first sight). `kind` ('hls'|'acestream') is the
  // stream type, used to count active acestream sessions for the concurrency limit.
  // `startedAt` is the first-sight time, preserved across re-touches so the admin panel can
  // show how long a session has been active (not reset on every playlist/segment fetch).
  // `extra` = { contentId, route } from the Acestream entry (which engine, which broadcast); the
  // segment fetches touch without it and keep what the entry said. The prober reads it to stay
  // off the exact broadcast someone is watching (see acestreamViews).
  function touch(userSub, channelId, kind = 'hls', extra = null) {
    const key = keyOf(userSub, channelId);
    const prev = sessions.get(key);
    sessions.set(key, {
      userSub, channelId, kind,
      contentId: (extra && extra.contentId) || (prev ? prev.contentId : null) || null,
      route: (extra && extra.route) || (prev ? prev.route : null) || null,
      startedAt: prev ? prev.startedAt : Date.now(),
      lastSeen: Date.now(),
    });
  }

  // Is there a live session for this user+channel? Lets a caller record a "play" event
  // only on the first sight (the live player re-touches the same session every few seconds).
  function has(userSub, channelId) {
    return sessions.has(keyOf(userSub, channelId));
  }

  // Is this user+channel currently blocked (an admin just cut it)? Lazily drops the entry
  // once its cooldown has lapsed, so a blocked session simply stops being blocked over time.
  function isBlocked(userSub, channelId) {
    const key = keyOf(userSub, channelId);
    const until = blocks.get(key);
    if (until === undefined) return false;
    if (until <= Date.now()) {
      blocks.delete(key);
      return false;
    }
    return true;
  }

  // Cut a session now (admin panel): forget it AND block it for a short cooldown. For
  // acestream this frees the engine slot immediately instead of waiting out STREAM_TIMEOUT_MS.
  // The pass-through is stateless, so without the block the viewer's player would re-create
  // the session on its very next fetch — the block makes the stream routes refuse it, so the
  // player actually stops. The block lapses after blockMs, letting the viewer start again.
  // Returns whether a session existed (for the event log).
  function kill(userSub, channelId) {
    const key = keyOf(userSub, channelId);
    const existed = sessions.delete(key);
    blocks.set(key, Date.now() + blockMs);
    return existed;
  }

  function reap() {
    const now = Date.now();
    const cutoff = now - timeoutMs;
    for (const [key, s] of sessions) {
      if (s.lastSeen < cutoff) sessions.delete(key);
    }
    for (const [key, until] of blocks) {
      if (until <= now) blocks.delete(key);
    }
  }

  const timer = setInterval(reap, sweepMs);
  if (timer.unref) timer.unref(); // don't keep the process alive just for the reaper

  // Distinct channel ids with an active acestream session — one per busy engine slot.
  function acestreamChannelIds() {
    const ids = new Set();
    for (const s of sessions.values()) {
      if (s.kind === 'acestream') ids.add(s.channelId);
    }
    return ids;
  }

  // What is being watched on Acestream right now: { channelId, contentId, route } per session
  // (route = 'direct' | 'vpn', the engine its entry went to; null if unknown).
  function acestreamViews() {
    const out = [];
    for (const s of sessions.values()) {
      if (s.kind === 'acestream') out.push({ channelId: s.channelId, contentId: s.contentId, route: s.route });
    }
    return out;
  }

  return {
    touch,
    acestreamViews,
    has,
    isBlocked,
    kill,
    count: () => sessions.size,
    list: () => Array.from(sessions.values()),
    acestreamChannelIds,
    stop: () => clearInterval(timer), // for tests
  };
}

module.exports = { createStreamSessions };
