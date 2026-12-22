// Soft "no me funciona" reports (Phase 6). The mirror of favorites: one idempotent row per
// user+channel, auth-gated, only ever touching the caller's own rows. A report is a gentle
// crowdsourced signal — core/health.js folds it into the channel's status (nudges it to
// 'flaky') and ignores it once the channel has played successfully since (self-healing), so
// it needs no admin triage. The player offers this only when every source has failed.

const express = require('express');

module.exports = function reportsRoutes({ guards, db, channels }) {
  const router = express.Router();

  const addStmt = db.prepare(
    'INSERT OR IGNORE INTO channel_reports (user_sub, channel_id, created_at) VALUES (?, ?, ?)'
  );
  const delStmt = db.prepare('DELETE FROM channel_reports WHERE user_sub = ? AND channel_id = ?');

  router.use('/reports', guards.requireSession);

  // POST /reports/:id — flag a channel as not working. 404 for an unknown id; idempotent.
  router.post('/reports/:id', (req, res) => {
    if (!channels.has(req.params.id)) return res.status(404).json({ error: 'canal no encontrado' });
    addStmt.run(req.user.sub, req.params.id, Date.now());
    res.status(201).json({ ok: true });
  });

  // DELETE /reports/:id — withdraw a report. Idempotent.
  router.delete('/reports/:id', (req, res) => {
    delStmt.run(req.user.sub, req.params.id);
    res.json({ ok: true });
  });

  return router;
};
