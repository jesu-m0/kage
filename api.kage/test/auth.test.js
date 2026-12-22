// The four ways of signing in and the settings page, against the real server on a throwaway
// database. `npm test` (needs the dependencies installed).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { boot, wait } = require('./boot');

const OWNER = { username: 'Ana', name: 'Ana', password: 'correct horse' };

test('local: first run, login, users, roles and logout', async (t) => {
  const { browser } = await boot(t, { AUTH_MODE: 'local' });
  const ana = browser();
  assert.deepEqual((await ana('GET', '/auth/info')).body, { mode: 'local', setup: true, logoutUrl: null, privateChannels: false });
  assert.equal((await ana('GET', '/catalog')).status, 401);
  assert.equal((await ana('POST', '/auth/setup', { ...OWNER, password: 'short' })).status, 400);
  const setup = await ana('POST', '/auth/setup', OWNER);
  assert.equal(setup.status, 200);
  assert.match(setup.set, /HttpOnly/);
  assert.match(setup.set, /SameSite=Lax/);
  assert.doesNotMatch(setup.set, /Secure/); // plain http at home
  const me = await ana('GET', '/me');
  assert.equal(me.body.user.role, 'admin');
  assert.equal(me.body.user.username, 'ana');
  assert.equal(me.body.auth.mode, 'local');
  assert.equal((await ana('GET', '/catalog')).status, 200);
  assert.equal((await ana('GET', '/admin/status')).status, 200);

  // The door closes behind the first one.
  assert.equal((await browser()('POST', '/auth/setup', { ...OWNER, username: 'eve' })).status, 409);

  assert.equal((await ana('POST', '/admin/users', { username: 'leo', password: 'leo-password' })).status, 201);
  assert.equal((await ana('POST', '/admin/users', { username: 'LEO', password: 'leo-password' })).status, 409);
  assert.equal((await ana('POST', '/admin/users', { username: 'x y', password: 'leo-password' })).status, 400);
  assert.equal((await ana('POST', '/admin/users', { username: 'max', password: 'max-password', role: 'root' })).status, 400);

  const leo = browser();
  assert.equal((await leo('POST', '/auth/login', { username: 'leo', password: 'nope' })).status, 401);
  assert.equal((await leo('POST', '/auth/login', { username: 'nobody', password: 'nope' })).status, 401);
  assert.equal((await leo('POST', '/auth/login', { username: ' Leo ', password: 'leo-password' })).status, 200);
  assert.equal((await leo('GET', '/catalog')).status, 200);
  // Whatever anyone adds is for everyone, even if the request says otherwise.
  const added = await ana('POST', '/channels', { title: 'Mine', visibility: 'private', sources: [{ url: `acestream://${'a'.repeat(40)}` }] });
  assert.equal(added.status, 201);
  assert.equal((await leo('GET', `/channels/${added.body.id}`)).body.channel.visibility, 'public');
  for (const p of ['/admin/users', '/admin/settings', '/admin/status']) assert.equal((await leo('GET', p)).status, 403, p);
  assert.equal((await leo('PATCH', '/admin/settings', { epgFeeds: [] })).status, 403);

  const list = (await ana('GET', '/admin/users')).body.users;
  assert.deepEqual(list.map((u) => [u.username, u.me]), [['ana', true], ['leo', false]]);
  assert.ok(!JSON.stringify(list).includes('scrypt'));
  const [anaId, leoId] = list.map((u) => u.id);

  // There is always an admin, and nobody deletes themselves.
  assert.equal((await ana('PATCH', `/admin/users/${anaId}`, { role: 'user' })).status, 409);
  assert.equal((await ana('DELETE', `/admin/users/${anaId}`)).status, 409);

  // A password reset logs the user out; a deletion too.
  assert.equal((await ana('PATCH', `/admin/users/${leoId}`, { password: 'another-password' })).status, 200);
  assert.equal((await leo('GET', '/me')).status, 401);
  assert.equal((await leo('POST', '/auth/login', { username: 'leo', password: 'another-password' })).status, 200);
  assert.equal((await ana('DELETE', `/admin/users/${leoId}`)).status, 200);
  assert.equal((await leo('GET', '/me')).status, 401);

  assert.equal((await ana('POST', '/auth/logout')).status, 200);
  assert.equal((await ana('GET', '/me')).status, 401);
});

test('local: changing my password keeps this browser and logs out the others', async (t) => {
  const { browser } = await boot(t, { AUTH_MODE: 'local' });
  const here = browser();
  const there = browser();
  await here('POST', '/auth/setup', OWNER);
  await there('POST', '/auth/login', OWNER);
  assert.equal((await here('POST', '/auth/password', { current: 'wrong', password: 'new password' })).status, 403);
  assert.equal((await here('POST', '/auth/password', { current: OWNER.password, password: 'new password' })).status, 200);
  assert.equal((await here('GET', '/me')).status, 200);
  assert.equal((await there('GET', '/me')).status, 401);
});

test('local: two first runs at once make one owner', async (t) => {
  const { browser } = await boot(t, { AUTH_MODE: 'local' });
  const r = await Promise.all(['a1', 'b2', 'c3'].map((username) => browser()('POST', '/auth/setup', { ...OWNER, username })));
  assert.deepEqual(r.map((x) => x.status).sort(), [200, 409, 409]);
});

test('local: guessing a password gets blocked, the cookie is Secure behind https', async (t) => {
  const { browser } = await boot(t, { AUTH_MODE: 'local' });
  const ana = browser();
  assert.match((await ana('POST', '/auth/setup', OWNER, { 'x-forwarded-proto': 'https,http' })).set, /Secure/);
  const eve = browser();
  for (let i = 0; i < 10; i += 1) {
    assert.equal((await eve('POST', '/auth/login', { username: 'ana', password: `guess ${i}` })).status, 401);
  }
  assert.equal((await eve('POST', '/auth/login', OWNER)).status, 429);
  assert.equal((await ana('GET', '/me')).status, 200); // whoever was in stays in
});

test('local: a TV signs in with a code approved from a phone', async (t) => {
  const { browser } = await boot(t, { AUTH_MODE: 'local' });
  const phone = browser();
  const tv = browser();
  await phone('POST', '/auth/setup', OWNER);
  const pair = (await tv('POST', '/auth/device/start', { device_label: 'Salón' })).body;
  assert.equal((await tv('POST', '/auth/device/poll', { device_code: pair.device_code })).body.status, 'pending');
  assert.equal((await tv('GET', `/auth/device?user_code=${pair.user_code}`)).status, 401);
  assert.equal((await tv('POST', '/auth/device/approve', { user_code: pair.user_code })).status, 401);
  assert.equal((await phone('GET', `/auth/device?user_code=${pair.user_code}`)).body.device_label, 'Salón');
  assert.equal((await phone('POST', '/auth/device/approve', { user_code: pair.user_code })).status, 200);
  assert.equal((await tv('POST', '/auth/device/poll', { device_code: pair.device_code })).body.status, 'approved');
  assert.equal((await tv('GET', '/me')).body.user.username, 'ana');
  assert.equal((await browser()('POST', '/auth/device/poll', { device_code: pair.device_code })).status, 410);
});

test('settings: saved from the web, survive a restart, and the environment wins', async (t) => {
  const guide = http.createServer((req, res) => {
    res.end(`<tv><channel id="${req.url.slice(1)}"><display-name>Canal ${req.url}</display-name></channel></tv>`);
  });
  await new Promise((r) => { guide.listen(0, '127.0.0.1', r); });
  t.after(() => guide.close());
  const feed = (n) => `http://127.0.0.1:${guide.address().port}/${n}`;

  const first = await boot(t, { AUTH_MODE: 'local' });
  const ana = first.browser();
  await ana('POST', '/auth/setup', OWNER);
  const start = (await ana('GET', '/admin/settings')).body.settings;
  assert.deepEqual(start.epgFeeds, { value: [], locked: false, env: 'EPG_FEEDS' }); // a new install has no guide
  assert.equal(start.aceEngineUrl.value, '');

  const channels = async () => (await ana('GET', '/admin/epg/channels')).body.channels.map((c) => c.id);
  const until = async (want) => {
    for (let i = 0; i < 60 && JSON.stringify(await channels()) !== JSON.stringify(want); i += 1) await wait(50);
    assert.deepEqual(await channels(), want);
  };
  assert.equal((await ana('PATCH', '/admin/settings', { epgFeeds: [feed('uno'), feed('dos')] })).status, 200);
  await until(['dos', 'uno']);
  await ana('PATCH', '/admin/settings', { epgFeeds: [feed('dos')] });
  await until(['dos']);

  assert.equal((await ana('PATCH', '/admin/settings', { epgFeeds: ['file:///etc/passwd'] })).status, 400);
  assert.equal((await ana('PATCH', '/admin/settings', { sessionSecret: 'x' })).status, 400);
  // All or nothing.
  assert.equal((await ana('PATCH', '/admin/settings', { maxAcestreamStreams: 3, aceEngineUrl: 'nope' })).status, 400);
  assert.equal((await ana('GET', '/admin/settings')).body.settings.maxAcestreamStreams.value, 5);
  assert.equal((await ana('PATCH', '/admin/settings', { maxAcestreamStreams: 3, aceEngineUrl: 'http://acestream:6878/x' })).status, 200);
  assert.equal((await ana('GET', '/status')).body.engine_configured, true);

  await first.stop();
  const again = await boot(t, { AUTH_MODE: 'local', MAX_ACESTREAM_STREAMS: '7' }, first.dir);
  const back = again.browser();
  assert.equal((await back('POST', '/auth/login', OWNER)).status, 200); // the account survives too
  const s = (await back('GET', '/admin/settings')).body.settings;
  assert.deepEqual(s.epgFeeds.value, [feed('dos')]);
  assert.equal(s.aceEngineUrl.value, 'http://acestream:6878');
  assert.deepEqual(s.maxAcestreamStreams, { value: 7, locked: true, env: 'MAX_ACESTREAM_STREAMS' });
  assert.equal((await back('PATCH', '/admin/settings', { maxAcestreamStreams: 9 })).status, 400);
});

test('proxy: the header says who, the list says who is an admin', async (t) => {
  const { browser } = await boot(t, { AUTH_MODE: 'proxy', AUTH_PROXY_ADMINS: 'Ana', AUTH_LOGOUT_URL: 'https://auth.example/logout' });
  assert.equal((await browser()('GET', '/me')).status, 401);
  const ana = (await browser({ 'remote-user': 'ana', 'remote-name': 'Ana' })('GET', '/me')).body;
  assert.equal(ana.user.role, 'admin');
  assert.equal(ana.auth.logoutUrl, 'https://auth.example/logout');
  const leo = browser({ 'remote-user': 'leo' });
  assert.equal((await leo('GET', '/me')).body.user.role, 'user');
  assert.equal((await leo('GET', '/admin/status')).status, 403);
  assert.equal((await leo('POST', '/auth/setup', OWNER)).status, 404); // no local login here
});

test('none: everyone is the admin', async (t) => {
  const { browser } = await boot(t, { AUTH_MODE: 'none' });
  assert.equal((await browser()('GET', '/me')).body.user.role, 'admin');
  assert.equal((await browser()('GET', '/admin/status')).status, 200);
});
