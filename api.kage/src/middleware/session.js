// Who is using Kage — AUTH_MODE (config.js). Every route but /health, /status and the login itself
// goes through these guards, which attach req.user = { sub, role, name, username, email }.
// Everything a user owns is keyed by `sub`; `role: 'admin'` opens the panel and the settings.
//
//   local — Kage's own accounts (core/localUsers.js): the first visit creates the admin, who adds
//           the rest from Ajustes. What a new install gets.
//   proxy — whoever an authenticating reverse proxy (Authelia, Authentik, oauth2-proxy…) names in
//           a header. Only safe if nothing but that proxy can reach Kage: the header is trusted
//           blindly. AUTH_PROXY_ADMINS says who is an admin.
//   none  — no login: everyone is the same admin. For a network where you trust everybody.
//   hub   — the single sign-on of a separate hub service (middleware/hubSession.js).
//
// An identity = { resolve(req, res) → { user } | { status, error }, names() → Map(sub → label) }.

const { readCookie } = require('./cookies');

const COOKIE = 'kage_session';
const COOKIE_MAX_AGE = 90 * 24 * 60 * 60 * 1000;

// Secure only when the visitor came over https: at home Kage is usually plain http on the LAN,
// where a Secure cookie would never be sent back and nobody could log in.
function setSessionCookie(req, res, token) {
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: req.secure, path: '/', maxAge: COOKIE_MAX_AGE });
}
function clearSessionCookie(req, res) {
  res.clearCookie(COOKIE, { httpOnly: true, sameSite: 'lax', secure: req.secure, path: '/' });
}

function localIdentity(users) {
  return {
    resolve(req, res) {
      const token = readCookie(req, COOKIE);
      const session = users.readSession(token);
      if (!session) return { status: 401, error: 'no hay sesión' };
      if (session.renewed && !res.headersSent) setSessionCookie(req, res, token);
      return { user: session.user };
    },
    names: () => users.names(),
  };
}

function proxyIdentity(config) {
  const header = (req, name) => String(req.headers[name] || '').trim() || null;
  const seen = new Map(); // the proxy never lists its users: names come from who has shown up
  return {
    resolve(req) {
      const id = header(req, config.proxyUserHeader);
      if (!id) return { status: 401, error: 'el proxy no ha dicho quién eres' };
      const name = header(req, config.proxyNameHeader);
      seen.set(`proxy:${id}`, name || id);
      return {
        user: {
          sub: `proxy:${id}`,
          username: id,
          name,
          email: header(req, config.proxyEmailHeader),
          role: config.proxyAdmins.includes(id.toLowerCase()) ? 'admin' : 'user',
        },
      };
    },
    names: () => seen,
  };
}

function noIdentity() {
  const user = { sub: 'local', role: 'admin', name: null, username: 'kage', email: null };
  return { resolve: () => ({ user }), names: () => new Map([[user.sub, 'Kage']]) };
}

function createIdentity({ config, users }) {
  if (config.authMode === 'local') return localIdentity(users);
  if (config.authMode === 'proxy') return proxyIdentity(config);
  if (config.authMode === 'none') return noIdentity();
  return require('./hubSession').createHubIdentity(config); // config.js has checked it is there
}

function createGuards({ identity }) {
  // Requires a known user; attaches req.user.
  function requireSession(req, res, next) {
    const r = identity.resolve(req, res);
    if (r.error) return res.status(r.status).json({ error: r.error });
    req.user = r.user;
    next();
  }

  // Requires the above AND role `admin`.
  function requireAdmin(req, res, next) {
    requireSession(req, res, () => {
      if (req.user.role !== 'admin') return res.status(403).json({ error: 'solo para administradores' });
      next();
    });
  }

  return { requireSession, requireAdmin };
}

module.exports = { createIdentity, createGuards, setSessionCookie, clearSessionCookie, COOKIE };
