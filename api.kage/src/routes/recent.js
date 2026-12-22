// "Seguir viendo / recientes" route (Phase 9). Like favorites, but ordered by when it was last
// watched and carrying that timestamp so the UI can show "hace 2h". Hydrated against the live
// channel set (factory + user channels), so removed channels quietly drop out.

const express = require('express');

module.exports = function recentRoutes({ guards, recent, channels }) {
  const router = express.Router();

  router.get('/recent', guards.requireSession, (req, res) => {
    const items = recent
      .list(req.user.sub)
      .map((row) => {
        const it = channels.item(row.channel_id);
        return it ? { ...channels.publicOf(it), watched_at: row.watched_at } : null;
      })
      .filter(Boolean);
    res.json({ items });
  });

  return router;
};
