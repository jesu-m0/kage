// Ajustes — what an admin configures from the web (core/settings.js decides what and how).

const express = require('express');

const VPN_KEYS = ['vpnProxyUrl', 'vpnControlUrl', 'vpnControlApiKey'];

module.exports = function settingsRoutes({ guards, settings, epg, events, vpn }) {
  const router = express.Router();

  router.get('/admin/settings', guards.requireAdmin, (req, res) => res.json({ settings: settings.get() }));

  router.patch('/admin/settings', guards.requireAdmin, (req, res, next) => {
    let changed;
    try {
      changed = settings.update(req.body);
    } catch (e) {
      if (!e.status) return next(e);
      return res.status(e.status).json({ error: e.message });
    }
    if (changed.includes('epgFeeds')) epg.feedsChanged();
    if (changed.some((key) => VPN_KEYS.includes(key))) vpn.reconfigure();
    if (changed.length) {
      events.record({ level: 'info', type: 'event', text: `⚙️ Ajustes: ${changed.join(', ')}`, user: req.user.name || req.user.username || null });
    }
    res.json({ settings: settings.get(), changed });
  });

  // Does the VPN work as it is set up now? Tries it for real (a few seconds).
  router.post('/admin/vpn/test', guards.requireAdmin, async (req, res, next) => {
    try {
      res.json(await vpn.test());
    } catch (e) {
      next(e);
    }
  });

  return router;
};
