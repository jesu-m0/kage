// Imported M3U lists (core/playlists.js), all admin-only.

const express = require('express');

const MAX_FILE = '30mb';

module.exports = function playlistRoutes({ guards, playlists, events }) {
  const router = express.Router();
  const who = (req) => req.user.name || req.user.username || null;

  // Runs an action and turns its { status, message } errors into the answer.
  const handle = (fn) => async (req, res, next) => {
    try {
      await fn(req, res);
    } catch (e) {
      if (!e.status) return next(e);
      res.status(e.status).json({ error: e.message });
    }
  };

  router.get('/admin/playlists', guards.requireAdmin, (req, res) => res.json({ playlists: playlists.list() }));

  // What is in a list: { url } | { id } as JSON, or the file itself as text/plain (?name=, ?id=).
  const readFile = express.text({ type: 'text/plain', limit: MAX_FILE });
  router.post('/admin/playlists/preview', guards.requireAdmin, (req, res, next) => {
    readFile(req, res, (err) => {
      if (err) return res.status(err.status || 400).json({ error: err.status === 413 ? 'el archivo es demasiado grande' : 'no se ha podido leer el archivo' });
      return next();
    });
  }, handle(async (req, res) => {
    const body = req.body || {};
    const what = typeof body === 'string'
      ? { text: body, fileName: String(req.query.name || ''), id: req.query.id ? String(req.query.id) : null }
      : { url: body.url, id: body.id ? String(body.id) : null };
    res.json(await playlists.preview(what));
  }));

  router.post('/admin/playlists', guards.requireAdmin, handle((req, res) => {
    const { token, name, groups, guides, allowHome } = req.body || {};
    const list = playlists.save({ token: String(token || ''), name, groups, guides: !!guides, allowHome: !!allowHome });
    events.record({ level: 'info', type: 'event', text: `📄 Lista «${list.name}»: ${list.channels} canales`, user: who(req) });
    res.status(201).json({ playlist: list });
  }));

  router.post('/admin/playlists/:id/refresh', guards.requireAdmin, handle(async (req, res) => {
    res.json({ playlist: await playlists.refresh(req.params.id) });
  }));

  router.delete('/admin/playlists/:id', guards.requireAdmin, handle((req, res) => {
    playlists.remove(req.params.id);
    events.record({ level: 'warn', type: 'event', text: '🗑️ Lista de canales borrada', user: who(req) });
    res.json({ ok: true });
  }));

  return router;
};
