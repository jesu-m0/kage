// Kage's own accounts (AUTH_MODE=local): users and login sessions, in Kage's SQLite.
//
//   · Passwords: scrypt with a per-user salt; the parameters travel inside the stored string, so
//     they can be raised later without breaking anyone's login.
//   · Sessions: a random token in the browser's cookie, only its SHA-256 in the database. Unlike a
//     signed token it can be revoked: changing a password or deleting a user logs its devices out.
//     A session lives SESSION_TTL_MS from its last use, so a TV that is used never logs out.
//   · Everything a user owns elsewhere (favorites, recent…) is keyed by `sub` = "local:<id>",
//     random and never reused.

const crypto = require('crypto');
const { promisify } = require('util');

const scrypt = promisify(crypto.scrypt);

const SESSION_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const TOUCH_EVERY_MS = 24 * 60 * 60 * 1000; // extend a session at most once a day (one write)
const SCRYPT = { N: 32768, r: 8, p: 3, keylen: 32, maxmem: 64 * 1024 * 1024 };
const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{1,31}$/;
const MIN_PASSWORD = 8;
const MAX_PASSWORD = 200;
const ROLES = ['admin', 'user'];

const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const fail = (status, message) => Object.assign(new Error(message), { status });

async function hashPassword(password) {
  const { N, r, p, keylen, maxmem } = SCRYPT;
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, keylen, { N, r, p, maxmem });
  return ['scrypt', N, r, p, salt.toString('base64'), key.toString('base64')].join('$');
}

async function checkPassword(password, stored) {
  const [kind, N, r, p, salt, key] = String(stored).split('$');
  if (kind !== 'scrypt') return false;
  const want = Buffer.from(key, 'base64');
  const got = await scrypt(password, Buffer.from(salt, 'base64'), want.length, {
    N: Number(N), r: Number(r), p: Number(p), maxmem: SCRYPT.maxmem,
  });
  return crypto.timingSafeEqual(want, got);
}

function cleanUsername(raw) {
  const username = String(raw || '').trim().toLowerCase();
  if (!USERNAME_RE.test(username)) {
    throw fail(400, 'usuario: de 2 a 32 caracteres, solo letras, números, punto y guiones');
  }
  return username;
}
function cleanPassword(raw) {
  const password = typeof raw === 'string' ? raw : '';
  if (password.length < MIN_PASSWORD) throw fail(400, `la contraseña necesita al menos ${MIN_PASSWORD} caracteres`);
  if (password.length > MAX_PASSWORD) throw fail(400, 'la contraseña es demasiado larga');
  return password;
}
const cleanName = (raw) => String(raw || '').trim().slice(0, 60) || null;
function cleanRole(raw) {
  if (!ROLES.includes(raw)) throw fail(400, 'rol no válido');
  return raw;
}

function createLocalUsers({ db }) {
  const byId = db.prepare('SELECT * FROM local_users WHERE id = ?');
  const byUsername = db.prepare('SELECT * FROM local_users WHERE username = ?');
  const allStmt = db.prepare('SELECT * FROM local_users ORDER BY created_at');
  const countStmt = db.prepare('SELECT COUNT(*) AS n FROM local_users');
  const adminsStmt = db.prepare("SELECT COUNT(*) AS n FROM local_users WHERE role = 'admin'");
  const insertStmt = db.prepare(`INSERT INTO local_users (id, username, name, role, password_hash, created_at)
    VALUES (@id, @username, @name, @role, @hash, @now)`);
  const updateStmt = db.prepare('UPDATE local_users SET name = ?, role = ? WHERE id = ?');
  const passwordStmt = db.prepare('UPDATE local_users SET password_hash = ? WHERE id = ?');
  const deleteStmt = db.prepare('DELETE FROM local_users WHERE id = ?');

  const sessionStmt = db.prepare(`SELECT s.token_hash, s.last_seen_at, u.* FROM local_sessions s
    JOIN local_users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.last_seen_at > ?`);
  const openStmt = db.prepare('INSERT INTO local_sessions (token_hash, user_id, label, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)');
  const touchStmt = db.prepare('UPDATE local_sessions SET last_seen_at = ? WHERE token_hash = ?');
  const closeStmt = db.prepare('DELETE FROM local_sessions WHERE token_hash = ?');
  const closeOthersStmt = db.prepare('DELETE FROM local_sessions WHERE user_id = ? AND token_hash != ?');
  const pruneStmt = db.prepare('DELETE FROM local_sessions WHERE last_seen_at <= ?');

  // What the rest of Kage sees as req.user. The hash never leaves this file.
  const toUser = (row) => ({
    sub: `local:${row.id}`, id: row.id, username: row.username, name: row.name, role: row.role, email: null,
  });
  const toPublic = (row) => ({ id: row.id, username: row.username, name: row.name, role: row.role, created_at: row.created_at });

  function insert({ username, name, role, hash }) {
    if (byUsername.get(username)) throw fail(409, 'ese usuario ya existe');
    const id = crypto.randomBytes(9).toString('base64url');
    insertStmt.run({ id, username, name, role, hash, now: Date.now() });
    return byId.get(id);
  }
  // Hashing is async, so "is there still nobody / still an admin?" is asked again inside the
  // transaction, right before writing: two setups at once must not make two owners.
  const insertFirst = db.transaction((data) => {
    if (countStmt.get().n > 0) throw fail(409, 'Kage ya está configurado: entra con tu usuario');
    return insert(data);
  });
  const mustKeepAnAdmin = (row) => {
    if (row.role === 'admin' && adminsStmt.get().n <= 1) throw fail(409, 'tiene que quedar al menos un administrador');
  };
  const find = (id) => {
    const row = byId.get(String(id));
    if (!row) throw fail(404, 'usuario no encontrado');
    return row;
  };

  // A wrong username costs the same time as a wrong password, so the answer doesn't tell which.
  let decoy = null;

  return {
    needsSetup: () => countStmt.get().n === 0,
    list: () => allStmt.all().map(toPublic),
    // sub → label, for the admin panel's sessions list.
    names: () => new Map(allStmt.all().map((r) => [`local:${r.id}`, r.name || r.username])),

    async setup({ username, name, password }) {
      const data = { username: cleanUsername(username), name: cleanName(name), role: 'admin', hash: await hashPassword(cleanPassword(password)) };
      return toUser(insertFirst(data));
    },

    async create({ username, name, password, role = 'user' }) {
      const data = { username: cleanUsername(username), name: cleanName(name), role: cleanRole(role) };
      return toPublic(insert({ ...data, hash: await hashPassword(cleanPassword(password)) }));
    },

    // Admin edit. A new password logs that user out everywhere, except the session asking (an
    // admin editing themselves).
    async update(id, patch, { keepToken = '' } = {}) {
      find(id);
      const hash = patch.password !== undefined ? await hashPassword(cleanPassword(patch.password)) : null;
      db.transaction(() => {
        const row = find(id);
        const role = patch.role !== undefined ? cleanRole(patch.role) : row.role;
        if (role !== row.role) mustKeepAnAdmin(row);
        updateStmt.run(patch.name !== undefined ? cleanName(patch.name) : row.name, role, row.id);
        if (hash) {
          passwordStmt.run(hash, row.id);
          closeOthersStmt.run(row.id, sha256(keepToken));
        }
      })();
      return toPublic(find(id));
    },

    // Their sessions go with them (ON DELETE CASCADE) and so does what only they could see.
    // Channels they added stay: the others may be watching them.
    remove(id) {
      db.transaction(() => {
        const row = find(id);
        mustKeepAnAdmin(row);
        const sub = `local:${row.id}`;
        for (const table of ['favorites', 'recent', 'hero_marks', 'channel_reports']) {
          db.prepare(`DELETE FROM ${table} WHERE user_sub = ?`).run(sub);
        }
        deleteStmt.run(row.id);
      })();
    },

    async changePassword(id, { current, next }, keepToken) {
      if (!(await checkPassword(String(current || ''), find(id).password_hash))) throw fail(403, 'la contraseña actual no es esa');
      const hash = await hashPassword(cleanPassword(next));
      db.transaction(() => {
        passwordStmt.run(hash, find(id).id);
        closeOthersStmt.run(String(id), sha256(keepToken));
      })();
    },

    // → user, or null when the username or the password is wrong (never which one).
    async login(username, password) {
      const row = byUsername.get(String(username || '').trim().toLowerCase());
      if (!row && !decoy) decoy = await hashPassword(crypto.randomBytes(12).toString('hex'));
      const ok = await checkPassword(String(password || '').slice(0, MAX_PASSWORD), row ? row.password_hash : decoy);
      return row && ok ? toUser(row) : null;
    },

    openSession(userId, label = null) {
      const now = Date.now();
      pruneStmt.run(now - SESSION_TTL_MS);
      const token = crypto.randomBytes(32).toString('base64url');
      openStmt.run(sha256(token), userId, label, now, now);
      return token;
    },
    // The user behind a cookie, read fresh every time: a role change or a deletion is immediate.
    // `renewed` = the session has just been extended, so the cookie should be too.
    readSession(token) {
      if (!token) return null;
      const now = Date.now();
      const row = sessionStmt.get(sha256(token), now - SESSION_TTL_MS);
      if (!row) return null;
      const renewed = now - row.last_seen_at > TOUCH_EVERY_MS;
      if (renewed) touchStmt.run(now, row.token_hash);
      return { user: toUser(row), renewed };
    },
    closeSession: (token) => { if (token) closeStmt.run(sha256(token)); },
    userById: (id) => { const row = byId.get(String(id)); return row ? toUser(row) : null; },
  };
}

module.exports = { createLocalUsers, SESSION_TTL_MS };
