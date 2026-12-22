// Per-user channel favorites (Phase 4). Stored in SQLite keyed by the user's
// `sub` (middleware/session.js). A favorite is
// just a catalog channel id; the list is hydrated against the live catalog on
// read, so channels removed from the catalog quietly drop out. All routes are
// auth-gated and only ever touch the current user's own rows.

const express = require('express');

module.exports = function favoritesRoutes({ guards, db, channels }) {
  const router = express.Router();

  const listStmt = db.prepare(
    'SELECT channel_id FROM favorites WHERE user_sub = ? ORDER BY created_at DESC'
  );
  const addStmt = db.prepare(
    'INSERT OR IGNORE INTO favorites (user_sub, channel_id, created_at) VALUES (?, ?, ?)'
  );
  const delStmt = db.prepare('DELETE FROM favorites WHERE user_sub = ? AND channel_id = ?');

  // Every favorites route requires a session; req.user.sub identifies the owner.
  router.use('/favorites', guards.requireSession);

  // GET /favorites — the user's favorite channels, newest-first, hydrated from the
  // catalog. Rows whose channel no longer exists are skipped (the catalog is the
  // source of truth; we never serve stale channel data).
  router.get('/favorites', (req, res) => {
    const items = listStmt
      .all(req.user.sub)
      .map((row) => channels.item(row.channel_id))
      .filter(Boolean)
      .map((it) => channels.publicOf(it));
    res.json({ items });
  });

  // POST /favorites/:id — mark a catalog channel as a favorite. 404 for an unknown
  // id (you can only favorite real channels). Idempotent: re-posting is a no-op.
  router.post('/favorites/:id', (req, res) => {
    const id = req.params.id;
    if (!channels.has(id)) return res.status(404).json({ error: 'canal no encontrado' });
    addStmt.run(req.user.sub, id, Date.now());
    res.status(201).json({ ok: true });
  });

  // DELETE /favorites/:id — remove a favorite. Idempotent: deleting one you don't
  // have still returns ok.
  router.delete('/favorites/:id', (req, res) => {
    delStmt.run(req.user.sub, req.params.id);
    res.json({ ok: true });
  });

  return router;
};
