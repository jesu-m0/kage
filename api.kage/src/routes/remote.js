// Remote control ("mando", Phase 11): pair a TV browser session with the phone.
// The TV registers itself as a device and polls `sync`; the phone lists the
// user's devices and pushes commands. All state lives in core/remoteDevices.js
// (in-memory, per-user). Every route requires the SSO session; devices are only
// ever visible to their owner, so a foreign deviceId is a plain 404.

const express = require('express');
const crypto = require('crypto');

// A device is "online" for the phone's UI if it synced within this window —
// a healthy TV syncs every ~1.2s, so a few missed beats still count.
const ONLINE_MS = 8000;

module.exports = function remoteRoutes({ guards, events, remote }) {
  const router = express.Router();

  router.use('/remote', guards.requireSession);

  // POST /remote/devices — the TV registers (or renews) itself as controllable.
  // Body { deviceId?, name? }; a missing deviceId gets a fresh UUID. Idempotent:
  // re-registering after a refresh or an API restart keeps the same identity.
  router.post('/remote/devices', (req, res) => {
    const body = req.body || {};
    const deviceId = typeof body.deviceId === 'string' && body.deviceId.length >= 8 && body.deviceId.length <= 64
      ? body.deviceId
      : crypto.randomUUID();
    const r = remote.register(req.user.sub, deviceId, typeof body.name === 'string' ? body.name.trim() : '');
    if (r.created) {
      events.record({
        type: 'remote',
        text: `Mando vinculado: ${r.name}`,
        user: req.user.name || req.user.username || req.user.email,
      });
    }
    res.status(201).json({ deviceId: r.deviceId, name: r.name });
  });

  // GET /remote/devices — the user's TVs, for the phone's picker. `state` is the
  // last snapshot the TV reported, so this one poll doubles as live feedback.
  router.get('/remote/devices', (req, res) => {
    const now = Date.now();
    const items = remote.listFor(req.user.sub).map((d) => ({
      ...d,
      online: now - d.lastSeen < ONLINE_MS,
    }));
    res.json({ items });
  });

  // POST /remote/devices/:id/sync — the TV's heartbeat: report state, receive the
  // queued commands. 404 means the API forgot the device (restart) — the TV
  // re-registers with the same deviceId and carries on.
  router.post('/remote/devices/:id/sync', (req, res) => {
    const commands = remote.sync(req.user.sub, req.params.id, (req.body || {}).state);
    if (!commands) return res.status(404).json({ error: 'dispositivo no encontrado' });
    res.json({ ok: true, commands });
  });

  // POST /remote/devices/:id/command — the phone pushes one command onto the TV's
  // queue. Unknown type is a 400 (the whitelist lives in core/remoteDevices.js).
  router.post('/remote/devices/:id/command', (req, res) => {
    const { type, payload } = req.body || {};
    const r = remote.push(req.user.sub, req.params.id, { type, payload });
    if (r === 'unknown_device') return res.status(404).json({ error: 'dispositivo no encontrado' });
    if (r === 'unknown_type') return res.status(400).json({ error: 'comando no soportado' });
    res.json({ ok: true, id: r.id });
  });

  // POST /remote/devices/:id/bye — the TV unlinks. POST (not DELETE) so the TV can
  // fire it with navigator.sendBeacon on pagehide.
  router.post('/remote/devices/:id/bye', (req, res) => {
    remote.remove(req.user.sub, req.params.id);
    res.json({ ok: true });
  });

  return router;
};
