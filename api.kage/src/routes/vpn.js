// VPN routes — the global "Directo / VPN · país" switch (see core/vpn.js). Any Kage user may flip
// it, for everyone (it's logged with their name in the event log). POST, not PUT: the CORS
// middleware only lets GET/POST/PATCH/DELETE through.
//
//   GET  /vpn            state for the navbar button and the players (cheap, polled)
//   GET  /vpn/countries  { featured, all } for the picker (from gluetun's server list)
//   POST /vpn            { mode:'direct' } | { mode:'vpn', country? } — flip it
//   POST /vpn/rotate     same country, another server

const express = require('express');

module.exports = function vpnRoutes({ guards, vpn }) {
  const router = express.Router();

  const reply = (res, fn) => {
    try {
      res.set('Cache-Control', 'no-store');
      res.json(fn());
    } catch (e) {
      if (!e.status) {
        // eslint-disable-next-line no-console
        console.error('[kage] vpn route:', e);
        return res.status(500).json({ error: 'error interno' });
      }
      res.status(e.status).json({ error: e.message });
    }
  };

  router.get('/vpn', guards.requireSession, (req, res) => reply(res, () => vpn.publicState()));
  router.get('/vpn/countries', guards.requireSession, (req, res) => reply(res, () => vpn.countryList()));
  router.post('/vpn', guards.requireSession, (req, res) => reply(res, () => vpn.set(req.body, req.user)));
  router.post('/vpn/rotate', guards.requireSession, (req, res) => reply(res, () => vpn.rotate(req.user)));

  return router;
};
