// "Seguir viendo / recientes" (Phase 9). The last channels a user watched, newest-first. Written
// passively when a play starts (the first touch of a session) and capped to the most recent few
// per user, so it stays a short, useful "jump back in" list rather than full history.

function createRecent({ db, max = 20 }) {
  const upsert = db.prepare(`
    INSERT INTO recent (user_sub, channel_id, watched_at) VALUES (?, ?, ?)
    ON CONFLICT(user_sub, channel_id) DO UPDATE SET watched_at = excluded.watched_at
  `);
  // Keep only the newest `max` rows for this user.
  const prune = db.prepare(`
    DELETE FROM recent WHERE user_sub = ? AND channel_id NOT IN (
      SELECT channel_id FROM recent WHERE user_sub = ? ORDER BY watched_at DESC LIMIT ?
    )
  `);
  const listStmt = db.prepare('SELECT channel_id, watched_at FROM recent WHERE user_sub = ? ORDER BY watched_at DESC LIMIT ?');

  function record(userSub, channelId) {
    try {
      upsert.run(userSub, channelId, Date.now());
      prune.run(userSub, userSub, max);
    } catch (e) {
      // Recents are a nicety — never let them break playback.
      // eslint-disable-next-line no-console
      console.error('[kage] recent record failed -', e.message);
    }
  }

  function list(userSub) {
    return listStmt.all(userSub, max); // [{ channel_id, watched_at }]
  }

  return { record, list };
}

module.exports = { createRecent };
