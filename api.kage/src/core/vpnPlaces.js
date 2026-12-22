// Where a VPN can take Kage: the picker's list, built from gluetun's own server list
// (/gluetun/servers.json) for whichever provider that gluetun is set up with. Nothing here is
// maintained by hand, and only places that gluetun can really connect to are offered.
//
// Most providers sort their servers by country; a few only by region (Private Internet Access,
// Windscribe, VyprVPN) or by city (Perfect Privacy). `axis` says which, and is also the name of
// the field to set in gluetun's server_selection.

const AXES = [['countries', 'country'], ['regions', 'region'], ['cities', 'city']];

// gluetun's *_ONLY filters (server_selection flag → the server's own mark). Secure Core and Tor
// are the other way round: gluetun never picks them unless asked, so neither do we offer them.
const ONLY = [
  ['port_forward_only', 'port_forward'], ['free_only', 'free'], ['premium_only', 'premium'],
  ['stream_only', 'stream'], ['multi_hop_only', 'multihop'], ['owned_only', 'owned'],
];
const SPECIAL = [['secure_core_only', 'secure_core'], ['tor_only', 'tor']];

const REGION_ES = new Intl.DisplayNames(['es'], { type: 'region' });
const REGION_EN = new Intl.DisplayNames(['en'], { type: 'region' });

// Providers write names their own way ("Republicof Singapore", "India (via UK)", "Taiwan, Republic
// of China"): compared by letters only, without the trimmings.
const nameKey = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/\(.*?\)/g, '').replace(/,.*$/, '').replace(/&/g, 'and').replace(/[^a-z]/g, '')
  .replace(/^(the|republicofthe|republicof)/, '').replace(/^saint/, 'st').replace(/sarchina$/, '');

// English country name → ISO code. Built from the runtime's own names, plus the few that differ.
const ISO_BY_NAME = new Map(Object.entries({
  uk: 'GB', usa: 'US', uae: 'AE', turkey: 'TR', czech: 'CZ', czechrepublic: 'CZ', macedonia: 'MK', macau: 'MO',
  myanmar: 'MM', ivorycoast: 'CI', korea: 'KR', congo: 'CG', palestine: 'PS', russianfederation: 'RU',
  capeverde: 'CV', swaziland: 'SZ', bosnia: 'BA', vatican: 'VA', bruneidarussalam: 'BN', marocco: 'MA',
  laopeoplesdemocraticrepublic: 'LA', syrianarabrepublic: 'SY', cocosislands: 'CC',
}));
for (let i = 0; i < 26 * 26; i += 1) {
  const code = String.fromCharCode(65 + Math.floor(i / 26), 65 + (i % 26));
  if (Intl.getCanonicalLocales(`und-${code}`)[0] !== `und-${code}`) continue; // retired codes
  const name = REGION_EN.of(code);
  if (name !== code && !ISO_BY_NAME.has(nameKey(name))) ISO_BY_NAME.set(nameKey(name), code);
}

// "Spain" → ES. Regions often start with the code: "DE Berlin" → DE, "UK London" → GB.
function isoFromName(name) {
  const whole = ISO_BY_NAME.get(nameKey(name));
  if (whole) return whole;
  const m = /^([A-Z]{2})[ -]/.exec(String(name || ''));
  return m ? (m[1] === 'UK' ? 'GB' : m[1]) : null;
}

function spanishName(code, fallback) {
  if (!code) return fallback;
  try {
    const n = REGION_ES.of(code);
    return n && n !== code ? n : fallback;
  } catch {
    return fallback;
  }
}

// What we keep of gluetun's settings: who the provider is and which of its servers are allowed.
// Those settings also carry the tunnel's private key — never keep, log or forward the rest.
function factsOf(settings) {
  const provider = (settings && settings.provider) || {};
  const sel = provider.server_selection || {};
  const flags = {};
  for (const [flag] of [...ONLY, ...SPECIAL]) flags[flag] = !!sel[flag];
  return { provider: String(provider.name || '').toLowerCase(), type: String((settings && settings.type) || 'openvpn').toLowerCase(), flags };
}

// { axis, list: [{ name, code, label, servers, cities }] } — label in Spanish when it's a country.
function buildPlaces(servers, { type, flags }) {
  const usable = (servers || []).filter((s) => (s.vpn || 'openvpn') === type
    && ONLY.every(([flag, mark]) => !flags[flag] || s[mark])
    && SPECIAL.every(([flag, mark]) => !!flags[flag] === !!s[mark]));
  const [axis, field] = AXES.find(([, f]) => usable.some((s) => s[f])) || AXES[0];
  const by = new Map();
  for (const s of usable) {
    const name = s[field];
    if (!name) continue;
    const e = by.get(name) || { name, servers: 0, cities: new Set() };
    e.servers += 1;
    if (s.city && field !== 'city') e.cities.add(s.city);
    by.set(name, e);
  }
  const list = Array.from(by.values()).map((e) => {
    const code = isoFromName(e.name);
    const isCountry = ISO_BY_NAME.has(nameKey(e.name));
    return { name: e.name, code, label: isCountry ? spanishName(code, e.name) : e.name, servers: e.servers, cities: Array.from(e.cities).sort() };
  });
  return { axis, list: list.sort((a, b) => a.label.localeCompare(b.label, 'es')) };
}

module.exports = { buildPlaces, factsOf, isoFromName, spanishName };
