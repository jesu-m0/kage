// Kage API — a single Express app. Every route except /health, /status and the login itself
// (/auth/*) requires a known user; who that is depends on AUTH_MODE (middleware/session.js).

const express = require('express');
const config = require('./config');
const { createCatalogStore } = require('./core/catalogStore');
const { createStreamSessions } = require('./core/streamSessions');
const { createEventLog } = require('./core/events');
const { createRemoteDevices } = require('./core/remoteDevices');
const { createHealth } = require('./core/health');
const { createUserChannels } = require('./core/userChannels');
const { createMetrics } = require('./core/metrics');
const { createRecent } = require('./core/recent');
const { createEpg } = require('./core/epg');
const { createVpn } = require('./core/vpn');
const { createProber } = require('./core/prober');
const { createLocalUsers } = require('./core/localUsers');
const { createSettings } = require('./core/settings');
const { createPlaylists } = require('./core/playlists');
const { openDb } = require('./db');
const corsMiddleware = require('./middleware/cors');
const { createIdentity, createGuards } = require('./middleware/session');

const db = openDb(config.dbFile); // SQLite: favorites, health, user + factory channels…
const settings = createSettings({ db, config }); // what the admin saved in Ajustes, on top of config — before anything reads it
const users = config.authMode === 'local' ? createLocalUsers({ db }) : null; // Kage's own accounts
const identity = createIdentity({ config, users });
const guards = createGuards({ identity });
// The factory catalog now lives in SQLite (was a static file). Seeded once from catalog.json on the
// first boot of an empty DB; thereafter the DB is the source of truth, edited via the admin routes.
const catalog = createCatalogStore({ db, seedPath: config.catalogPath });
// Active stream sessions + recent-events log are process-wide in-memory state shared by
// the streaming routes (which write them) and the admin panel (which reads them), so they
// are created here once and passed down — not owned by routes/stream.js as before.
const sessions = createStreamSessions({ timeoutMs: config.streamTimeoutMs, blockMs: config.sessionBlockMs });
const events = createEventLog({ max: 200 });
const remote = createRemoteDevices({}); // TV↔phone remote control devices (Phase 11), same in-memory pattern
const vpn = createVpn({ db, config, events }); // the global VPN switch: which engine + how IPTV goes out
const health = createHealth({ db, archiveStreak: config.archiveStreak, probeFreshMs: config.probeFreshMs, vpn }); // derived channel health (Phase 6) + per-source archiving (Phase 10)
const userChannels = createUserChannels({ db }); // user-created channels (Phase 7)
const metrics = createMetrics({ db }); // daily usage counters (Phase 8), persisted in SQLite
const recent = createRecent({ db }); // "seguir viendo" per user (Phase 9)
const epg = createEpg({ db, config, events }); // Guía: XMLTV ingest + now/next snapshot
const playlists = createPlaylists({ db, config, catalog, health, epg, settings, events, vpn }); // imported M3U lists, refreshed daily
const prober = createProber({ db, config, catalog, userChannels, sessions, vpn, health }); // comprobador: checks every source in the background, both ways out; archives the long-dead ones

// Unified channel resolver: factory catalog first, then user channels. Everything that
// resolves a channel by id (streaming, favorites, reports, recent, health labels) goes
// through this so user channels are first-class. `publicOf` produces the url-free shape with
// the right creator/origin (factory → @system, user → its creator) and health.
const channels = {
  item: (id) => catalog.item(id) || userChannels.get(id),
  has: (id) => catalog.has(id) || userChannels.has(id),
  sourcesOf: (id) => (catalog.item(id) || userChannels.get(id) || {}).sources || [],
  // `opts` lets a caller pass extras (e.g. urlVisibility for the copy-link button); creator/origin
  // are always derived from the item so user channels stay first-class regardless of the caller.
  publicOf: (item, opts = {}) => health.publicOf(item, {
    ...(opts && typeof opts === 'object' ? opts : {}),
    ...(item && item.origin === 'user' ? { creator: item.creator, origin: 'user' } : {}),
  }),
};

const ctx = { config, identity, users, settings, guards, catalog, userChannels, channels, db, sessions, events, health, metrics, recent, remote, epg, vpn, prober, playlists };

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);
app.use(corsMiddleware(config.corsOrigins, config.corsPattern));
app.use(express.json({ limit: '100kb' }));

// All routes hang off one router, mounted under config.basePath (default "/"): with BASE_PATH=/kage
// several services can share one hostname.
const router = express.Router();

// Liveness/health. No auth — public.
router.get('/health', (req, res) => res.json({ ok: true, service: 'kage', auth: config.authMode !== 'none' }));

// Lightweight status for the UI's "server available" dot (Phase 8). Public like /health, but
// also reports whether the Acestream engine is reachable — the one in use right now (direct, or
// the one inside the VPN). The engine probe is cached briefly so frequent polling from many
// clients can't hammer it. (Reusing the admin probe shape.)
let statusCache = { at: 0, engine: false };
async function engineReachable() {
  const engineUrl = vpn.current().engineUrl;
  if (!engineUrl) return false;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 2000);
  try {
    await fetch(`${engineUrl}/`, { signal: ctrl.signal });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(t);
  }
}
router.get('/status', async (req, res) => {
  const now = Date.now();
  if (now - statusCache.at > 5000) {
    statusCache = { at: now, engine: config.aceEngineUrl ? await engineReachable() : false };
  }
  res.json({ ok: true, engine_configured: !!config.aceEngineUrl, engine_reachable: statusCache.engine });
});

// Who am I, and how I got in (the web shows or hides password, users and logout by it).
router.get('/me', guards.requireSession, (req, res) => {
  const u = req.user;
  res.json({
    user: {
      email: u.email,
      role: u.role,
      name: u.name || null,
      username: u.username || null,
    },
    auth: { mode: config.authMode, logoutUrl: config.logoutUrl || null, privateChannels: config.privateChannels },
  });
});

router.use(require('./routes/auth')(ctx)); // login, first run, TV pairing, accounts
router.use(require('./routes/settings')(ctx)); // Ajustes (admin)
router.use(require('./routes/playlists')(ctx)); // imported M3U lists (admin)
router.use(require('./routes/catalog')(ctx));
router.use(require('./routes/favorites')(ctx));
router.use(require('./routes/reports')(ctx)); // soft "no funciona" reports (Phase 6)
router.use(require('./routes/recent')(ctx)); // "seguir viendo" (Phase 9)
router.use(require('./routes/userChannels')(ctx)); // user-created channels (Phase 7)
router.use(require('./routes/adminCatalog')(ctx)); // admin CRUD for the factory catalog
router.use(require('./routes/sources')(ctx)); // per-source archive actions (Phase 10)
router.use(require('./routes/stream')(ctx));
router.use(require('./routes/admin')(ctx)); // admin-only operational panel (Phase 4)
router.use(require('./routes/remote')(ctx)); // TV↔phone remote control (Phase 11)
router.use(require('./routes/epg')(ctx)); // Guía: now/next + admin mapping picker/refresh
router.use(require('./routes/vpn')(ctx)); // the global VPN switch (navbar)

app.use(config.basePath || '/', router);

app.use((req, res) => res.status(404).json({ error: 'no encontrado' }));
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error('[kage] error:', err);
  res.status(500).json({ error: 'error interno' });
});

app.listen(config.port, () => {
  console.log(`[kage] api on :${config.port} (auth: ${config.authMode})`);
});
