// Usage metrics (Phase 8). Friendly, derived numbers for the admin panel — how much Kage gets
// used — persisted in SQLite so they survive restarts (the events ring buffer doesn't). Cheap:
// a handful of upserts on the events the streaming layer already emits (a play started, an
// error, the acestream limit), plus a running daily peak of concurrent sessions. No PII beyond
// the hub `sub` already used everywhere; counts are per UTC day.

// UTC day key, YYYY-MM-DD. Day boundaries are UTC — fine for a small family panel.
function today() {
  return new Date().toISOString().slice(0, 10);
}

function createMetrics({ db }) {
  const bump = db.prepare(`
    INSERT INTO daily_counters (day, metric, channel_id, count) VALUES (?, ?, ?, 1)
    ON CONFLICT(day, metric, channel_id) DO UPDATE SET count = count + 1
  `);
  const setPeak = db.prepare(`
    INSERT INTO daily_counters (day, metric, channel_id, count) VALUES (?, 'peak', '', ?)
    ON CONFLICT(day, metric, channel_id) DO UPDATE SET count = MAX(count, excluded.count)
  `);
  const markUser = db.prepare('INSERT OR IGNORE INTO daily_active_users (day, user_sub) VALUES (?, ?)');
  const getCounter = db.prepare("SELECT count FROM daily_counters WHERE day = ? AND metric = ? AND channel_id = ''");
  const countUsers = db.prepare('SELECT COUNT(*) AS c FROM daily_active_users WHERE day = ?');
  const topPlays = db.prepare(`
    SELECT channel_id, count FROM daily_counters
    WHERE day = ? AND metric = 'plays' AND channel_id != ''
    ORDER BY count DESC LIMIT ?
  `);

  function safe(fn) {
    try { fn(); } catch (e) {
      // Metrics must never break a request — log and move on.
      // eslint-disable-next-line no-console
      console.error('[kage] metrics failed -', e.message);
    }
  }

  // A play started (first sight of a session). Counts global + per channel, marks the user active.
  function recordPlay(channelId, userSub) {
    safe(() => {
      const day = today();
      bump.run(day, 'plays', '');
      bump.run(day, 'plays', String(channelId));
      if (userSub) markUser.run(day, userSub);
    });
  }
  function recordError() { safe(() => bump.run(today(), 'errors', '')); }
  function recordLimit() { safe(() => bump.run(today(), 'limit', '')); }
  // Update the day's peak concurrency with the current live session count.
  function observeConcurrency(n) { safe(() => setPeak.run(today(), n)); }

  const counter = (day, metric) => (getCounter.get(day, metric) || { count: 0 }).count;

  // Today's headline numbers + the top channels. The admin route resolves channel ids to titles.
  function summary(topN = 5) {
    const day = today();
    return {
      day,
      plays: counter(day, 'plays'),
      users: countUsers.get(day).c,
      peak: counter(day, 'peak'),
      errors: counter(day, 'errors'),
      limit: counter(day, 'limit'),
      top: topPlays.all(day, topN), // [{ channel_id, count }]
    };
  }

  return { recordPlay, recordError, recordLimit, observeConcurrency, summary };
}

module.exports = { createMetrics };
