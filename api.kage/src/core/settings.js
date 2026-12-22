// Settings an admin changes from the web (Ajustes) instead of editing files. Each one has three
// possible sources, in this order:
//   1. its environment variable — whoever deploys Kage from files keeps the last word, and the web
//      shows the setting as locked;
//   2. what was saved from the web (SQLite, table `settings`);
//   3. the default in config.js.
// The result is written into `config`, which the rest of Kage reads live: nothing here needs a
// restart (what has to react is told by routes/settings.js). To add one: an entry in SETTINGS (and
// its field in the UI's Ajustes page).

const MAX_FEEDS = 10;

const fail = (message) => Object.assign(new Error(message), { status: 400 });

function httpUrl(raw, what) {
  let url;
  try {
    url = new URL(String(raw).trim());
  } catch {
    throw fail(`${what}: «${String(raw).slice(0, 80)}» no es una dirección válida`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw fail(`${what}: tiene que empezar por http:// o https://`);
  return url;
}

const SETTINGS = {
  // XMLTV guides. Later ones win when two describe the same channel.
  epgFeeds: {
    env: 'EPG_FEEDS',
    clean(value) {
      if (!Array.isArray(value)) throw fail('guía: formato no válido');
      const urls = value.map((v) => String(v || '').trim()).filter(Boolean).map((v) => httpUrl(v, 'guía').href);
      if (urls.length > MAX_FEEDS) throw fail(`guía: como mucho ${MAX_FEEDS} direcciones`);
      return [...new Set(urls)];
    },
    apply(config, value) { config.epgFeeds = value; },
  },
  // Acestream engine. Empty = Acestream off.
  aceEngineUrl: {
    env: 'ACE_ENGINE_URL',
    clean(value) {
      const raw = String(value || '').trim();
      return raw ? httpUrl(raw, 'motor de Acestream').origin : '';
    },
    apply(config, value) { config.setAceEngine(value); },
  },
  maxAcestreamStreams: {
    env: 'MAX_ACESTREAM_STREAMS',
    clean(value) {
      const n = Number(value);
      if (!Number.isInteger(n) || n < 1 || n > 50) throw fail('canales Acestream a la vez: un número del 1 al 50');
      return n;
    },
    apply(config, value) { config.maxAcestreamStreams = value; },
  },
  // The VPN (core/vpn.js). The provider's own keys are never here: they live in the VPN container.
  vpnProxyUrl: {
    env: 'VPN_PROXY_URL',
    clean(value) {
      const raw = String(value || '').trim();
      if (!raw) return '';
      if (/^socks/i.test(raw)) throw fail('proxy de la VPN: tiene que ser un proxy HTTP, no SOCKS');
      const url = httpUrl(raw, 'proxy de la VPN');
      if (url.username || url.password) throw fail('proxy de la VPN: de momento, sin usuario ni contraseña');
      return url.origin;
    },
    apply(config, value) { config.vpnProxyUrl = value; },
  },
  vpnControlUrl: {
    env: 'VPN_CONTROL_URL',
    clean(value) {
      const raw = String(value || '').trim();
      return raw ? httpUrl(raw, 'mando de gluetun').origin : '';
    },
    apply(config, value) { config.vpnControlUrl = value; },
  },
  vpnControlApiKey: {
    env: 'VPN_CONTROL_API_KEY',
    secret: true,
    clean(value) {
      const key = String(value || '').trim();
      if (key.length > 200 || /[^\x21-\x7e]/.test(key)) throw fail('clave del mando de gluetun: no parece una clave');
      return key;
    },
    apply(config, value) { config.vpnControlApiKey = value; },
  },
  aceEngineVpnUrl: {
    env: 'ACE_ENGINE_VPN_URL',
    clean(value) {
      const raw = String(value || '').trim();
      return raw ? httpUrl(raw, 'motor de Acestream dentro de la VPN').origin : '';
    },
    apply(config, value) { config.setAceEngineVpn(value); },
  },
  // Without the VPN, no channels (instead of carrying on directly).
  vpnStrict: {
    env: 'VPN_STRICT',
    clean: (value) => value === true,
    apply(config, value) { config.vpnStrict = value; },
  },
};

function createSettings({ db, config }) {
  const readStmt = db.prepare('SELECT key, value FROM settings');
  const writeStmt = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  const locked = (key) => process.env[SETTINGS[key].env] !== undefined;

  for (const { key, value } of readStmt.all()) {
    if (!SETTINGS[key] || locked(key)) continue;
    try {
      SETTINGS[key].apply(config, SETTINGS[key].clean(JSON.parse(value)));
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error(`[kage] ajuste «${key}» ignorado:`, e.message);
    }
  }

  return {
    // A `secret` one never comes back: only whether there is one (`set`).
    get: () => Object.fromEntries(Object.entries(SETTINGS).map(([key, { env, secret }]) => [
      key, { ...(secret ? { value: '', set: !!config[key] } : { value: config[key] }), locked: locked(key), env },
    ])),
    // All or nothing: every value is checked before the first one is saved. Returns the keys
    // that really changed.
    update(patch) {
      const next = [];
      for (const [key, raw] of Object.entries(patch || {})) {
        if (!Object.hasOwn(SETTINGS, key)) throw fail(`ajuste desconocido: ${key.slice(0, 40)}`);
        const value = SETTINGS[key].clean(raw);
        if (JSON.stringify(value) === JSON.stringify(config[key])) continue;
        if (locked(key)) throw fail(`${SETTINGS[key].env} está fijado en el servidor: cámbialo allí`);
        next.push([key, value]);
      }
      db.transaction(() => { for (const [key, value] of next) writeStmt.run(key, JSON.stringify(value)); })();
      for (const [key, value] of next) SETTINGS[key].apply(config, value);
      return next.map(([key]) => key);
    },
  };
}

module.exports = { createSettings };
