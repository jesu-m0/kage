// Signing in. GET /auth/info is always there (the web asks it where to send an anonymous visitor);
// the rest exists only with AUTH_MODE=local, where Kage keeps its own accounts:
//   · first run: POST /auth/setup creates the admin, once — while there are no users;
//   · login / logout / change my password;
//   · TV pairing: the TV shows a code, a signed-in phone approves it at /link (the hub, when
//     there is one, answers the same calls: the TV screen doesn't know which one it is talking to);
//   · /admin/users: the admin's list of accounts (Ajustes → Usuarios).

const express = require('express');
const { createDeviceCodes } = require('../core/deviceCodes');
const { readCookie } = require('../middleware/cookies');
const { rateLimit } = require('../middleware/rateLimit');
const { setSessionCookie, clearSessionCookie, COOKIE } = require('../middleware/session');

const MAX_FAILS = 10; // wrong passwords for one username…
const FAIL_WINDOW_MS = 5 * 60 * 1000; // …in this long, and that username waits

// Wrong passwords counted per username, not per IP: behind the web's proxy every visitor arrives
// from the same address, and the forwarded one can be made up.
function createFailCounter() {
  const fails = new Map();
  const live = (key) => {
    const f = fails.get(key);
    if (f && f.until <= Date.now()) fails.delete(key);
    return fails.get(key);
  };
  const timer = setInterval(() => { for (const key of fails.keys()) live(key); }, FAIL_WINDOW_MS);
  timer.unref();
  return {
    blocked: (key) => (live(key)?.n || 0) >= MAX_FAILS,
    add(key) {
      const f = live(key) || { n: 0, until: Date.now() + FAIL_WINDOW_MS };
      f.n += 1;
      fails.set(key, f);
    },
    clear: (key) => fails.delete(key),
  };
}

module.exports = function authRoutes({ config, guards, users, events }) {
  const router = express.Router();
  const local = config.authMode === 'local';

  router.use('/auth', (req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });

  router.get('/auth/info', (req, res) => res.json({
    mode: config.authMode,
    setup: local && users.needsSetup(),
    logoutUrl: config.logoutUrl || null,
    privateChannels: config.privateChannels,
  }));

  if (!local) return router;

  const codes = createDeviceCodes();
  const fails = createFailCounter();
  // Each password check costs real CPU by design; this caps the total, whoever asks.
  const passwordLimit = rateLimit({ windowMs: 60 * 1000, max: 60 });
  const deviceLimit = rateLimit({ windowMs: 60 * 1000, max: 30 });

  const run = (fn) => async (req, res, next) => {
    try {
      await fn(req, res);
    } catch (e) {
      if (!e.status) return next(e);
      res.status(e.status).json({ error: e.message });
    }
  };
  const publicUser = (u) => ({ name: u.name, username: u.username, role: u.role, email: null });
  const enter = (req, res, user, label) => {
    // A login on a browser that already had a session replaces it: no orphan left behind.
    users.closeSession(readCookie(req, COOKIE));
    setSessionCookie(req, res, users.openSession(user.id, label));
  };

  router.post('/auth/setup', passwordLimit, run(async (req, res) => {
    if (!users.needsSetup()) return res.status(409).json({ error: 'Kage ya está configurado: entra con tu usuario' });
    const user = await users.setup(req.body || {});
    enter(req, res, user);
    events.record({ level: 'info', type: 'event', text: '🔑 Kage configurado: primer administrador', user: user.name || user.username });
    res.json({ user: publicUser(user) });
  }));

  router.post('/auth/login', passwordLimit, run(async (req, res) => {
    const { username, password } = req.body || {};
    const key = String(username || '').trim().toLowerCase().slice(0, 64);
    if (fails.blocked(key)) return res.status(429).json({ error: 'demasiados intentos: prueba dentro de unos minutos' });
    const user = await users.login(key, password);
    if (!user) {
      fails.add(key);
      return res.status(401).json({ error: 'usuario o contraseña incorrectos' });
    }
    fails.clear(key);
    enter(req, res, user);
    res.json({ user: publicUser(user) });
  }));

  router.post('/auth/logout', (req, res) => {
    users.closeSession(readCookie(req, COOKIE));
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  router.post('/auth/password', guards.requireSession, passwordLimit, run(async (req, res) => {
    const { current, password } = req.body || {};
    await users.changePassword(req.user.id, { current, next: password }, readCookie(req, COOKIE));
    res.json({ ok: true });
  }));

  // ── TV pairing ─────────────────────────────────────────────────────────────
  router.post('/auth/device/start', deviceLimit, (req, res) => {
    const r = codes.start({ deviceLabel: (req.body && req.body.device_label) || 'TV' });
    res.json({ device_code: r.deviceCode, user_code: r.userCode, expires_in: r.expiresIn, interval: r.interval });
  });

  router.post('/auth/device/poll', (req, res) => {
    const deviceCode = String((req.body && req.body.device_code) || '');
    if (!deviceCode) return res.status(400).json({ error: 'falta device_code' });
    const r = codes.poll(deviceCode);
    const user = r.status === 'approved' ? users.userById(r.sub) : null; // may be gone by now
    if (r.status === 'expired' || (r.status === 'approved' && !user)) {
      return res.status(410).json({ status: 'expired', error: 'el código ha caducado' });
    }
    if (user) {
      enter(req, res, user, 'TV');
      return res.json({ status: 'approved', user: publicUser(user) });
    }
    res.json({ status: r.status }); // pending | denied | slow_down
  });

  router.get('/auth/device', guards.requireSession, deviceLimit, (req, res) => {
    const info = codes.lookupByUserCode(String(req.query.user_code || ''));
    if (!info) return res.status(404).json({ error: 'ese código no existe o ha caducado' });
    res.json({ device_label: info.deviceLabel, expires_in: info.expiresIn });
  });

  router.post('/auth/device/approve', guards.requireSession, deviceLimit, (req, res) => {
    const { user_code: userCode, decision } = req.body || {};
    // Bound to whoever approves: a TV can only ever become the person holding the phone.
    const r = codes.approve(String(userCode || ''), req.user.id, decision === 'deny' ? 'deny' : 'approve');
    if (!r.ok) {
      return r.reason === 'used'
        ? res.status(409).json({ error: 'ese código ya se ha usado' })
        : res.status(404).json({ error: 'ese código no existe o ha caducado' });
    }
    res.json({ ok: true, device_label: r.deviceLabel });
  });

  // ── accounts (admin) ───────────────────────────────────────────────────────
  router.get('/admin/users', guards.requireAdmin, (req, res) => {
    res.json({ users: users.list().map((u) => ({ ...u, me: u.id === req.user.id })) });
  });
  router.post('/admin/users', guards.requireAdmin, run(async (req, res) => {
    res.status(201).json({ user: await users.create(req.body || {}) });
  }));
  router.patch('/admin/users/:id', guards.requireAdmin, run(async (req, res) => {
    const { name, role, password } = req.body || {};
    const keepToken = req.params.id === req.user.id ? readCookie(req, COOKIE) : '';
    const user = await users.update(req.params.id, { name, role, password }, { keepToken });
    if (password !== undefined) fails.clear(user.username);
    res.json({ user });
  }));
  router.delete('/admin/users/:id', guards.requireAdmin, run(async (req, res) => {
    if (req.params.id === req.user.id) return res.status(409).json({ error: 'no puedes borrarte a ti mismo' });
    users.remove(req.params.id);
    res.json({ ok: true });
  }));

  return router;
};
