// The VPN, against the real server and a pretend VPN container: an HTTP proxy with an "internet"
// of its own behind it and, for the managed kind, gluetun's control server.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { boot, wait } = require('./boot');

const KEY = 'control-key';
const PRIVATE = 'the-wireguard-private-key';
const LIVE = 'http://93.184.216.34/live.m3u8'; // only ever asked to the pretend proxy

const listen = (t, handler) => new Promise((resolve) => {
  const server = http.createServer(handler).listen(0, '127.0.0.1', () => {
    t.after(() => { server.closeAllConnections(); server.close(); });
    resolve({ server, url: `http://127.0.0.1:${server.address().port}` });
  });
});

async function fakeVpn(t, { provider = 'mullvad', type = 'wireguard' } = {}) {
  const seen = []; // what went out through the proxy
  const puts = [];
  const vpn = { seen, puts, down: false, ip: '9.9.9.9', status: 'stopped', selection: { countries: null, regions: null } };

  // Behind the proxy.
  const internet = await listen(t, (req, res) => {
    const url = req.url.startsWith('http') ? req.url : `http://${req.headers.host}${req.url}`;
    seen.push(url);
    if (url.endsWith('/trace')) return res.end(`ip=${vpn.ip}\nloc=CH\n`);
    res.setHeader('content-type', 'application/vnd.apple.mpegurl');
    return res.end('#EXTM3U\n#EXTINF:4,\nseg.ts\n');
  });
  const works = () => !vpn.down && (!vpn.control || vpn.status === 'running');
  const proxy = await listen(t, (req, res) => {
    if (!works()) return req.socket.destroy();
    return internet.server.emit('request', req, res);
  });
  proxy.server.on('connect', (req, socket) => {
    if (!works()) return socket.destroy();
    socket.write('HTTP/1.1 200 OK\r\n\r\n');
    return internet.server.emit('connection', socket);
  });
  vpn.proxyUrl = proxy.url;

  // Kage's own way out, for the "is this really a VPN?" check.
  vpn.homeIp = '1.1.1.1';
  vpn.checkUrl = `${(await listen(t, (req, res) => res.end(`ip=${vpn.homeIp}\nloc=ES\n`))).url}/trace`;

  const control = await listen(t, async (req, res) => {
    if (req.headers['x-api-key'] !== KEY) { res.statusCode = 401; return res.end('Unauthorized'); }
    let body = '';
    for await (const chunk of req) body += chunk;
    if (req.method === 'PUT') {
      const sent = JSON.parse(body);
      puts.push([req.url, sent]);
      if (req.url === '/v1/vpn/status') vpn.status = sent.status;
      else Object.assign(vpn.selection, sent.provider.server_selection);
      return res.end('{"outcome":"ok"}');
    }
    if (req.url === '/v1/vpn/status') return res.end(JSON.stringify({ status: vpn.status }));
    if (req.url === '/v1/publicip/ip') return res.end(JSON.stringify({ public_ip: vpn.ip, city: 'Zurich' }));
    return res.end(JSON.stringify({ type, provider: { name: provider, server_selection: vpn.selection }, wireguard: { private_key: PRIVATE } }));
  });
  vpn.useControl = () => { vpn.control = true; return control.url; };

  vpn.serversFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'kage-vpn-')), 'servers.json');
  fs.writeFileSync(vpn.serversFile, JSON.stringify({
    version: 1,
    mullvad: { servers: [
      { vpn: 'wireguard', country: 'Switzerland', city: 'Zurich' }, { vpn: 'wireguard', country: 'Spain', city: 'Madrid' },
      { vpn: 'openvpn', country: 'Peru' },
    ] },
    'private internet access': { servers: [{ vpn: 'openvpn', region: 'DE Berlin' }, { vpn: 'openvpn', region: 'Spain' }] },
  }));
  return vpn;
}

async function until(read, ok, what) {
  let last;
  for (let i = 0; i < 160; i += 1) {
    last = await read();
    if (ok(last)) return last;
    await wait(50);
  }
  throw new Error(`never happened: ${what}: ${JSON.stringify(last)}`);
}
const stateOf = (user) => async () => (await user('GET', '/vpn')).body;

test('external proxy: set up from the web, used, and nothing goes out without it', async (t) => {
  const vpn = await fakeVpn(t);
  const { browser, log } = await boot(t, { AUTH_MODE: 'none', VPN_CHECK_URL: vpn.checkUrl, VPN_FALLBACK_MS: '300' });
  const ana = browser();
  const state = stateOf(ana);
  assert.equal((await state()).available, false);
  assert.equal((await ana('POST', '/vpn', { mode: 'vpn' })).status, 503);

  for (const bad of ['socks5://vpn:1080', 'vpn', 'http://ana:secret@vpn:8888']) {
    assert.equal((await ana('PATCH', '/admin/settings', { vpnProxyUrl: bad })).status, 400, bad);
  }
  const saved = await ana('PATCH', '/admin/settings', { vpnProxyUrl: `${vpn.proxyUrl}/` });
  assert.equal(saved.body.settings.vpnProxyUrl.value, vpn.proxyUrl);
  assert.equal(saved.body.settings.vpnStrict.value, true); // how a new install starts

  const works = (await ana('POST', '/admin/vpn/test')).body;
  assert.deepEqual([works.exit, works.home, works.managed, works.error], [{ ip: '9.9.9.9', country: 'Suiza' }, false, false, null]);
  vpn.homeIp = vpn.ip; // a proxy that doesn't go through any VPN
  assert.equal((await ana('POST', '/admin/vpn/test')).body.home, true);

  const direct = await state();
  assert.deepEqual([direct.available, direct.managed, direct.mode, direct.country, direct.route], [true, false, 'direct', null, 'direct']);
  assert.deepEqual((await ana('GET', '/vpn/countries')).body.all, []);

  await ana('POST', '/vpn', { mode: 'vpn' });
  const on = await until(state, (s) => s.phase === 'on', 'VPN on');
  assert.deepEqual([on.route, on.routeKey, on.country.label, on.settled], ['vpn', 'vpn:9.9.9.9', 'Suiza', true]);
  vpn.seen.length = 0;
  assert.equal((await ana('POST', '/stream/resolve', { input: LIVE })).status, 200);
  assert.deepEqual(vpn.seen, [LIVE]);
  assert.equal((await ana('POST', '/vpn/rotate')).status, 409);
  // Acestream would go out directly: it doesn't open.
  assert.match((await ana('GET', `/stream/ace-${'a'.repeat(40)}.m3u8`)).body.error, /no pasa por esta VPN/);

  // Down: Kage stays shut instead of going out directly. Saving settings makes it look right away.
  vpn.down = true;
  assert.match((await ana('POST', '/admin/vpn/test')).body.error, /no responde/);
  await ana('PATCH', '/admin/settings', { vpnControlUrl: 'http://127.0.0.1:1' }); // half set up = no VPN
  assert.equal((await state()).available, false);
  await ana('PATCH', '/admin/settings', { vpnControlUrl: '' });
  const failed = await until(state, (s) => s.phase === 'error', 'VPN failed');
  assert.equal(failed.strict, true);
  const refused = await ana('POST', '/stream/resolve', { input: LIVE });
  assert.deepEqual([refused.status, refused.body.error], [503, 'la VPN no está conectada']);
  vpn.down = false;
  await until(state, (s) => s.phase === 'on', 'VPN back');
  assert.equal((await ana('POST', '/stream/resolve', { input: LIVE })).status, 200);
  assert.doesNotMatch(log(), /TypeError|ReferenceError/);
});

test('without strict, a dead VPN falls back to direct', async (t) => {
  const vpn = await fakeVpn(t);
  vpn.down = true;
  const { browser } = await boot(t, { AUTH_MODE: 'none', VPN_PROXY_URL: vpn.proxyUrl, VPN_CHECK_URL: vpn.checkUrl, VPN_FALLBACK_MS: '300', VPN_STRICT: 'off' });
  const ana = browser();
  await ana('POST', '/vpn', { mode: 'vpn' });
  const failed = await until(stateOf(ana), (s) => s.phase === 'error', 'VPN failed');
  assert.deepEqual([failed.route, failed.routeKey, failed.settled, failed.strict], ['direct', 'direct', true, false]);
  const { settings } = (await ana('GET', '/admin/settings')).body;
  assert.deepEqual([settings.vpnProxyUrl.locked, settings.vpnStrict.locked, settings.vpnControlUrl.locked], [true, true, false]);
});

test('gluetun: countries, starting, changing and stopping the tunnel; its private key stays inside', async (t) => {
  const vpn = await fakeVpn(t);
  const { browser, log } = await boot(t, { AUTH_MODE: 'none', VPN_CHECK_URL: vpn.checkUrl, VPN_SERVERS_FILE: vpn.serversFile });
  const ana = browser();
  const state = stateOf(ana);
  const setup = { vpnProxyUrl: vpn.proxyUrl, vpnControlUrl: vpn.useControl() };
  await ana('PATCH', '/admin/settings', setup);
  assert.equal((await state()).available, false);
  assert.match((await ana('POST', '/admin/vpn/test')).body.error, /falta la clave/);
  await ana('PATCH', '/admin/settings', { vpnControlApiKey: 'wrong' });
  assert.match((await ana('POST', '/admin/vpn/test')).body.error, /no acepta esa clave/);
  const { settings } = (await ana('PATCH', '/admin/settings', { vpnControlApiKey: KEY })).body;
  assert.deepEqual([settings.vpnControlApiKey.value, settings.vpnControlApiKey.set], ['', true]);

  const works = (await ana('POST', '/admin/vpn/test')).body;
  assert.deepEqual([works.error, works.provider, works.countries], [null, 'mullvad', 2]); // Peru is OpenVPN only
  const { all, axis } = (await ana('GET', '/vpn/countries')).body;
  assert.deepEqual([axis, all.map((c) => `${c.code} ${c.label}`)], ['countries', ['ES España', 'CH Suiza']]);

  assert.equal((await ana('POST', '/vpn', { mode: 'vpn', country: 'Peru' })).status, 400);
  await ana('POST', '/vpn', { mode: 'vpn', country: 'Switzerland' });
  const on = await until(state, (s) => s.phase === 'on', 'tunnel up');
  assert.deepEqual([on.managed, on.country.label, on.exit.city], [true, 'Suiza', 'Zurich']);
  assert.deepEqual(vpn.puts, [
    ['/v1/vpn/settings', { provider: { server_selection: { countries: ['Switzerland'] } } }],
    ['/v1/vpn/status', { status: 'running' }],
  ]);

  vpn.ip = '9.9.9.10';
  await ana('POST', '/vpn', { mode: 'vpn', country: 'Spain' });
  await until(state, (s) => s.phase === 'on' && s.routeKey === 'vpn:9.9.9.10', 'moved to Spain');
  assert.deepEqual(vpn.selection.countries, ['Spain']);

  await ana('POST', '/vpn', { mode: 'direct' });
  await until(async () => vpn.status, (s) => s === 'stopped', 'tunnel stopped');
  for (const p of ['/vpn', '/admin/settings', '/vpn/countries', '/admin/status']) {
    const { raw } = await ana('GET', p);
    assert.ok(!raw.includes(PRIVATE) && !raw.includes(KEY), p);
  }
  assert.ok(!log().includes(PRIVATE) && !log().includes(KEY));
});

test('gluetun with a provider that goes by regions, and with a server of one\'s own', async (t) => {
  for (const [provider, type, expected] of [
    ['private internet access', 'openvpn', { regions: ['DE Berlin'] }],
    ['custom', 'wireguard', null],
  ]) {
    const vpn = await fakeVpn(t, { provider, type });
    const { browser } = await boot(t, {
      AUTH_MODE: 'none', VPN_CHECK_URL: vpn.checkUrl, VPN_SERVERS_FILE: vpn.serversFile,
      VPN_PROXY_URL: vpn.proxyUrl, VPN_CONTROL_URL: vpn.useControl(), VPN_CONTROL_API_KEY: KEY,
    });
    const ana = browser();
    const list = await until(async () => (await ana('GET', '/vpn/countries')).body, (b) => !expected || b.all.length, 'the list');
    assert.deepEqual(list.all.map((c) => c.label), expected ? ['DE Berlin', 'España'] : []);
    await ana('POST', '/vpn', expected ? { mode: 'vpn', country: 'DE Berlin' } : { mode: 'vpn' });
    const on = await until(stateOf(ana), (s) => s.phase === 'on', `${provider} up`);
    assert.equal(on.country.label, expected ? 'DE Berlin' : 'Suiza');
    assert.deepEqual(vpn.puts.filter(([p]) => p.endsWith('settings')).map(([, b]) => b.provider.server_selection), expected ? [expected] : []);
  }
});
