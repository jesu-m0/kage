// Imported M3U lists: the parser on its own, and the whole thing against the real server with a
// small IPTV server on this machine (so also the "list on the home network" case).
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const zlib = require('node:zlib');
const { boot } = require('./boot');
const { parseM3u } = require('../src/core/m3u');

const ACE = 'a'.repeat(40);

test('parser: names, quality, groups, versions of one channel, what is left out', () => {
  const { channels, guides, skipped } = parseM3u(`﻿#EXTM3U url-tvg="https://guide.test/a.xml.gz,https://guide.test/b.xml"\r
#EXTINF:-1 tvg-id="La1.es" tvg-logo="https://logo.test/1.png" group-title="España;Noticias",La 1 HD\r
https://a.test/la1.m3u8\r
#EXTINF:-1 group-title="España",LA 1 (1080p) [Not 24/7]\r
https://b.test/la1/index.m3u8|User-Agent=foo\r
#EXTINF:-1 group-title="España",La 1 HEVC\r
https://c.test/la1.m3u8\r
#EXTINF:-1 group-title="España",La 1\r
https://a.test/la1.m3u8\r
#EXTINF:-1,Coma, y punto\r
#EXTVLCOPT:network-caching=1000\r
#EXTGRP:Otros\r
https://a.test/coma\r
#EXTINF:-1 group-title="P2P",Uno\r
acestream://${ACE}\r
#EXTINF:-1 group-title="P2P",Dos\r
http://127.0.0.1:6878/ace/getstream?id=${ACE}\r
#EXTINF:-1,4K\r
https://a.test/4k.m3u8\r
#EXTINF:-1,Peli\r
https://a.test/peli.mp4\r
#EXTINF:-1,Radio\r
https://a.test/radio.mp3\r
#EXTINF:-1,Multicast\r
udp://@239.0.0.1:1234\r
`);
  const la1 = channels[0];
  assert.deepEqual([la1.name, la1.group, la1.epgId, la1.logo], ['La 1', 'España', 'La1.es', 'https://logo.test/1.png']);
  assert.deepEqual(la1.sources, [
    { type: 'hls', url: 'https://a.test/la1.m3u8', quality: '720p' },
    { type: 'hls', url: 'https://b.test/la1/index.m3u8', quality: '1080p' },
    { type: 'hls', url: 'https://c.test/la1.m3u8', quality: null },
  ]);
  assert.deepEqual(channels.slice(1).map((c) => [c.name, c.group, c.sources[0].url]), [
    ['Coma, y punto', 'Otros', 'https://a.test/coma'],
    ['Uno', 'P2P', `acestream://${ACE}`],
    ['Dos', 'P2P', `acestream://${ACE}`],
    ['4K', '', 'https://a.test/4k.m3u8'],
  ]);
  assert.deepEqual(guides, ['https://guide.test/a.xml.gz', 'https://guide.test/b.xml']);
  assert.deepEqual(skipped, { vod: 1, format: 2 });
});

test('parser: Xtream links become HLS, films and series stay out', () => {
  const { channels, skipped } = parseM3u(`#EXTM3U
#EXTINF:-1,Uno
http://tv.test:8080/ana/s3cret/101
#EXTINF:-1,Dos
http://tv.test:8080/ana/s3cret/102.ts
#EXTINF:-1,Peli
http://tv.test:8080/movie/ana/s3cret/9.mkv
#EXTINF:-1,Serie
http://tv.test:8080/series/ana/s3cret/10.mp4
`);
  assert.deepEqual(channels.map((c) => c.sources[0].url), [
    'http://tv.test:8080/live/ana/s3cret/101.m3u8', 'http://tv.test:8080/live/ana/s3cret/102.m3u8',
  ]);
  assert.deepEqual(skipped, { vod: 2, format: 0 });
  // Raw MPEG-TS from anyone else can't be played.
  assert.equal(parseM3u('#EXTM3U\n#EXTINF:-1,A\nhttp://x.test/a.ts\n').channels.length, 0);
});

test('parser: refuses what is not a list', () => {
  assert.throws(() => parseM3u('<html>'), /no es una lista/);
  assert.throws(() => parseM3u('#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\nseg1.ts\n'), /un solo canal/);
});

// A home IPTV server. `lists` is what each path answers right now.
async function iptv(t) {
  const lists = {};
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url);
    const path = req.url.split('?')[0];
    if (path === '/endless') { // MPEG-TS without an end
      res.writeHead(200, { 'content-type': 'video/mp2t' });
      const timer = setInterval(() => res.write(Buffer.alloc(65536, 0x47)), 5);
      res.on('close', () => clearInterval(timer));
      return;
    }
    if (path.endsWith('.m3u8')) { res.end('#EXTM3U\n#EXTINF:6,\nseg1.ts\n'); return; }
    const body = lists[path];
    if (body === undefined) { res.writeHead(500); res.end(); return; }
    res.end(body);
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { lists, hits, host: `127.0.0.1:${server.address().port}`, url: (p) => `http://127.0.0.1:${server.address().port}${p}` };
}
const m3u = (entries, head = '') => `#EXTM3U ${head}\n${entries.map(([name, group, url, extra = '']) => `#EXTINF:-1 group-title="${group}" ${extra},${name}\n${url}\n`).join('')}`;

test('server: add, play, refresh, delete a channel, change groups, remove', async (t) => {
  const tv = await iptv(t);
  const { browser, dir, stop } = await boot(t, { AUTH_MODE: 'none' });
  const me = browser();
  const section = async (name) => ((await me('GET', '/catalog')).body.categories.find((c) => c.name === name) || { items: [] }).items;

  tv.lists['/get.php'] = m3u([
    ['Uno HD', 'Alfa', tv.url('/uno.m3u8'), 'tvg-id="uno" tvg-logo="https://logo.test/1.png"'],
    ['Uno', 'Alfa', tv.url('/uno-b.m3u8')],
    ['Dos', 'Alfa', tv.url('/dos.m3u8')],
    ['Tres', 'Beta', tv.url('/endless')],
    ['Peli', 'Cine', tv.url('/movie/a/b/1.mp4')],
    ['Router', 'Gamma', 'http://192.168.1.1/admin.m3u8'],
  ]);
  const url = tv.url('/get.php?username=ana&password=s3cret');

  assert.equal((await me('POST', '/admin/playlists/preview', { url: 'ftp://x' })).status, 400);
  assert.match((await me('POST', '/admin/playlists/preview', { url: tv.url('/nada') })).body.error, /error \(500\)/);
  assert.match((await me('POST', '/admin/playlists/preview', { url: tv.url('/endless') })).body.error, /no es una lista/);

  const seen = (await me('POST', '/admin/playlists/preview', { url })).body;
  assert.equal(seen.channels, 4);
  assert.deepEqual(seen.groups, [{ name: 'Alfa', count: 2 }, { name: 'Beta', count: 1 }, { name: 'Gamma', count: 1 }]);
  assert.deepEqual(seen.skipped, { vod: 1, format: 0 });
  assert.deepEqual(seen.guides, [tv.url('/xmltv.php?username=ana&password=s3cret')]);
  assert.deepEqual(seen.askHosts, ['192.168.1.1']);
  assert.equal((await section('Alfa')).length, 0); // nothing yet

  assert.equal((await me('POST', '/admin/playlists', { token: seen.token, name: 'Casa', groups: [] })).status, 400);
  const added = await me('POST', '/admin/playlists', { token: seen.token, name: 'Casa', groups: ['Alfa', 'Beta'], guides: true });
  assert.equal(added.status, 201);
  assert.equal(added.body.playlist.channels, 3);
  assert.equal(added.body.playlist.host, tv.host);
  assert.doesNotMatch(JSON.stringify((await me('GET', '/admin/playlists')).body), /s3cret/);
  assert.deepEqual((await me('GET', '/admin/settings')).body.settings.epgFeeds.value, seen.guides);

  // Its channels play although they are on a private address; one that isn't HLS fails cleanly.
  const [uno, dos] = await section('Alfa');
  assert.deepEqual([uno.title, uno.source_count, uno.epg_id, dos.title], ['Uno', 2, 'uno', 'Dos']);
  assert.equal(uno.playlist.name, 'Casa');
  assert.match((await me('GET', `/stream/${uno.id}.m3u8`)).raw, /proxy\?u=/);
  const [tres] = await section('Beta');
  assert.equal((await me('GET', `/stream/${tres.id}.m3u8`)).status, 502);
  // The rest of the private network stays closed, other ports of that server included.
  assert.equal((await me('POST', '/stream/resolve', { input: 'http://127.0.0.1:1/x.m3u8' })).status, 400);
  assert.equal((await me('POST', '/stream/resolve', { input: 'http://192.168.1.1/admin.m3u8' })).status, 400);

  // The admin renames one and deletes another; the list changes links, renames a group, adds one.
  await me('POST', `/favorites/${uno.id}`);
  assert.equal((await me('PATCH', `/admin/catalog/${uno.id}`, { title: 'Mi Uno' })).status, 200);
  assert.equal((await me('DELETE', `/admin/catalog/${dos.id}`)).status, 200);
  tv.lists['/get.php'] = m3u([
    ['Uno', 'Alfa', tv.url('/uno-nuevo.m3u8')], ['Dos', 'Alfa', tv.url('/dos.m3u8')],
    ['Cuatro', 'Alfa', tv.url('/cuatro.m3u8')], ['Cinco', 'Nuevo', tv.url('/cinco.m3u8')],
  ]);
  const id = added.body.playlist.id;
  assert.equal((await me('POST', `/admin/playlists/${id}/refresh`)).body.playlist.channels, 2);
  const alfa = await section('Alfa');
  assert.deepEqual(alfa.map((c) => [c.title, c.source_count]), [['Mi Uno', 1], ['Cuatro', 1]]);
  assert.equal(alfa[0].id, uno.id);
  assert.equal((await section('Beta')).length, 0);
  assert.equal((await section('Nuevo')).length, 0); // not one of the chosen groups

  // A broken download changes nothing and says why.
  tv.lists['/get.php'] = undefined;
  assert.equal((await me('POST', `/admin/playlists/${id}/refresh`)).status, 502);
  const broken = (await me('GET', '/admin/playlists')).body.playlists[0];
  assert.match(broken.error, /error \(500\)/);
  assert.equal(broken.channels, 2);

  // Choose the groups again: all of them. The renamed group keeps the channel (and its fan).
  tv.lists['/get.php'] = m3u([['Uno', 'Alfa Plus', tv.url('/uno.m3u8')], ['Cinco', 'Nuevo', tv.url('/cinco.m3u8')]]);
  const again = (await me('POST', '/admin/playlists/preview', { id })).body;
  assert.deepEqual(again.chosen, ['Alfa', 'Beta']);
  assert.equal((await me('POST', '/admin/playlists', { token: again.token, name: 'Casa 2', groups: null })).body.playlist.channels, 2);
  assert.equal((await section('Alfa Plus'))[0].id, uno.id);
  assert.equal((await me('GET', '/favorites')).body.items[0].title, 'Mi Uno');

  // After a restart the home server is still trusted.
  await stop();
  const second = (await boot(t, { AUTH_MODE: 'none' }, dir)).browser();
  assert.equal((await second('GET', `/stream/${uno.id}.m3u8`)).status, 200);
  assert.equal((await second('DELETE', `/admin/playlists/${id}`)).status, 200);
  assert.equal((await second('GET', `/stream/${uno.id}.m3u8`)).status, 404);
  assert.equal((await second('POST', '/stream/resolve', { input: tv.url('/uno.m3u8') })).status, 400);
});

test('server: a file, a gzipped list, the limit, and only for admins', async (t) => {
  const tv = await iptv(t);
  const { browser } = await boot(t, { AUTH_MODE: 'proxy', AUTH_PROXY_ADMINS: 'ana' });
  const ana = browser({ 'Remote-User': 'ana' });
  const leo = browser({ 'Remote-User': 'leo' });
  assert.equal((await leo('GET', '/admin/playlists')).status, 403);
  assert.equal((await leo('POST', '/admin/playlists/preview', { url: tv.url('/x') })).status, 403);

  const file = m3u([['Uno', 'A', tv.url('/uno.m3u8')]]);
  const seen = (await ana('POST', '/admin/playlists/preview?name=mis%20canales.m3u', file)).body;
  assert.equal(seen.name, 'mis canales');
  assert.deepEqual(seen.askHosts, [tv.host]); // a file could come from anywhere: it asks
  const list = (await ana('POST', '/admin/playlists', { token: seen.token, name: seen.name, allowHome: true })).body.playlist;
  assert.equal(list.host, null);
  assert.equal((await ana('POST', `/admin/playlists/${list.id}/refresh`)).status, 400);
  const [uno] = (await ana('GET', '/catalog')).body.categories.find((c) => c.name === 'A').items;
  assert.equal((await leo('GET', `/stream/${uno.id}.m3u8`)).status, 200);

  tv.lists['/big.m3u.gz'] = zlib.gzipSync(m3u(Array.from({ length: 1200 }, (_, i) => [`Canal ${i}`, i < 900 ? 'Uno' : 'Dos', `https://x.test/${i}.m3u8`])));
  const big = (await ana('POST', '/admin/playlists/preview', { url: tv.url('/big.m3u.gz') })).body;
  assert.equal(big.channels, 1200);
  assert.match((await ana('POST', '/admin/playlists', { token: big.token, name: 'Grande' })).body.error, /caben 1000/);
  assert.equal((await ana('POST', '/admin/playlists', { token: big.token, name: 'Grande', groups: ['Uno'] })).body.playlist.channels, 900);
  const t0 = Date.now();
  await ana('GET', '/catalog');
  t.diagnostic(`/catalog with 900 more channels: ${Date.now() - t0} ms`);
});
