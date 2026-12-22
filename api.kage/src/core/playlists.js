// Imported M3U lists. An admin gives a url (or a file), picks which groups to keep, and their
// channels join the factory catalog; url lists are read again once a day.
//
// Adding one takes two steps, so nothing lands in the catalog unseen: preview() reads the list and
// answers what is in it (kept in memory for half an hour under a token), save() stores the choice.
//
// Who owns what afterwards: the LIST owns which channels exist and their sources; the ADMIN owns
// title, section, photo and guide, which a refresh never overwrites (it only fills in an empty
// photo or guide). A channel the admin deletes is remembered and stays deleted. A list that can't
// be read keeps its channels exactly as they were.

const crypto = require('crypto');
const zlib = require('zlib');
const { promisify } = require('util');
const { parseM3u } = require('./m3u');
const { safeFetch, isLocalUrl, isPrivateAddr } = require('./ssrf');
const { readBody } = require('./readBody');

const gunzip = promisify(zlib.gunzip);

const MAX_CHANNELS = 1000;                  // per list: the app draws the whole catalog at once
const MAX_BYTES = 30 * 1024 * 1024;         // a big provider's full list is ~20 MB
const FETCH_TIMEOUT_MS = 60_000;            // those providers build it on every request
const PREVIEW_TTL_MS = 30 * 60_000;
const MAX_PREVIEWS = 5;
const REFRESH_MS = 24 * 60 * 60_000;
const RETRY_MS = 60 * 60_000;               // after a failure
const CHECK_EVERY_MS = 10 * 60_000;         // "is any list due?", so a sleeping laptop catches up
const BOOT_DELAY_MS = 60_000;
const MAX_FEEDS = 10;                       // same as core/settings.js
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const nameOfKey = (key) => key.slice(key.indexOf('|') + 1);

function createPlaylists({ db, config, catalog, health, epg, settings, events, vpn }) {
  const allStmt = db.prepare('SELECT * FROM playlists ORDER BY created_at');
  const oneStmt = db.prepare('SELECT * FROM playlists WHERE id = ?');
  const countStmt = db.prepare('SELECT COUNT(*) AS c FROM catalog_channels WHERE playlist_id = ?');
  const saveStmt = db.prepare(`
    INSERT INTO playlists (id, name, url, groups, hosts, created_at, checked_at, ok_at, error)
    VALUES (@id, @name, @url, @groups, @hosts, @now, @now, @now, NULL)
    ON CONFLICT(id) DO UPDATE SET name = excluded.name, url = excluded.url, groups = excluded.groups,
      hosts = excluded.hosts, checked_at = excluded.checked_at, ok_at = excluded.ok_at, error = NULL`);
  const failedStmt = db.prepare('UPDATE playlists SET checked_at = ?, error = ? WHERE id = ?');
  const hiddenStmt = db.prepare('UPDATE playlists SET hidden = ? WHERE id = ?');
  const deleteStmt = db.prepare('DELETE FROM playlists WHERE id = ?');

  const trustHosts = () => config.setListHosts([...new Set(allStmt.all().flatMap((p) => JSON.parse(p.hosts)))]);
  trustHosts();

  /* ---------------------------------------------------------------- reading */

  async function download(url) {
    const local = await isLocalUrl(url);
    let res;
    try {
      res = await safeFetch(url.href, {
        // The admin typed this address, so it may be on the home network. Where it redirects to
        // still has to be public, unless it is the same server.
        allowHosts: local ? [url.host] : [],
        maxRedirects: config.maxRedirects, timeoutMs: FETCH_TIMEOUT_MS, userAgent: UA, via: vpn.current().via,
      });
    } catch (e) {
      throw fail(e.code === 'vpn_down' ? 'la VPN no está conectada' : e.code === 'dns_fail' ? 'esa dirección no existe' : e.ssrf ? 'esa dirección no está permitida' : 'el servidor de la lista no responde', 502);
    }
    if (!res.ok) {
      res.body?.cancel().catch(() => {});
      throw fail(`el servidor de la lista responde con un error (${res.status})`, 502);
    }
    // Refuse early what can't be a list (a video, a web page) instead of downloading 30 MB of it.
    const accept = (b) => (b[0] === 0x1f && b[1] === 0x8b) || /^﻿?\s*#/.test(b.toString('utf8'));
    try {
      const bytes = await readBody(res, { maxBytes: MAX_BYTES, timeoutMs: FETCH_TIMEOUT_MS, accept });
      const text = (bytes[0] === 0x1f && bytes[1] === 0x8b ? await gunzip(bytes, { maxOutputLength: MAX_BYTES }) : bytes).toString('utf8');
      return { text, local };
    } catch (e) {
      throw fail(e.code === 'not_expected' ? 'eso no es una lista de canales M3U'
        : e.code === 'too_big' || e.code === 'ERR_BUFFER_TOO_LARGE' ? 'la lista es demasiado grande'
          : 'la lista no se ha podido descargar entera', 502);
    }
  }

  // An Xtream account's guide is always next to its list.
  function guidesOf(parsed, url) {
    const found = [...parsed.guides];
    if (!found.length && url && url.pathname.endsWith('/get.php') && url.searchParams.get('username')) {
      const g = new URL(url.href.replace(/\/get\.php.*$/, '/xmltv.php'));
      for (const k of ['username', 'password']) g.searchParams.set(k, url.searchParams.get(k) || '');
      found.push(g.href);
    }
    return found;
  }

  // Home-network servers in the list. Its own server is trusted when the list itself came from
  // home; any other is only trusted if the admin says so (`ask`): a list from the internet
  // pointing at 192.168.1.1 is not something to open quietly.
  function homeHosts(parsed, url, local) {
    const own = new Set(local ? [url.host] : []);
    const ask = new Set();
    for (const ch of parsed.channels) {
      for (const s of ch.sources) {
        if (s.type !== 'hls') continue;
        const u = new URL(s.url);
        if (local && u.hostname === url.hostname) own.add(u.host);
        else if (/^[\d.]+$|^\[/.test(u.hostname) && isPrivateAddr(u.hostname.replace(/^\[|\]$/g, ''))) ask.add(u.host);
      }
    }
    return { own: [...own], ask: [...ask] };
  }

  /* --------------------------------------------------------------- catalog */

  // A stable id: a channel that leaves the list and comes back is still in everyone's favourites.
  const idFor = (playlistId, key) => `m_${crypto.createHash('sha256').update(`${playlistId}|${key}`).digest('hex').slice(0, 14)}`;

  const chosen = (channels, groups) => (groups ? channels.filter((c) => groups.includes(c.group)) : channels);

  // Make the catalog match the list. Runs inside a transaction.
  function sync(list, channels) {
    const hidden = new Set(JSON.parse(list.hidden));
    const wanted = new Map(channels.filter((c) => !hidden.has(c.key)).slice(0, MAX_CHANNELS).map((c) => [c.key, c]));
    const have = catalog.ofPlaylist(list.id);
    const gone = have.filter((it) => !wanted.has(it.playlist.key));
    const known = new Set(have.map((it) => it.playlist.key));

    // Same name, other group: the provider renamed the group. Keep the channel (and its place in
    // everyone's favourites) instead of deleting one and creating another.
    const byName = new Map([...wanted.values()].filter((c) => !known.has(c.key)).map((c) => [nameOfKey(c.key), c]));
    for (const it of gone) {
      const c = byName.get(nameOfKey(it.playlist.key));
      if (c) {
        byName.delete(nameOfKey(c.key));
        catalog.setPlaylistKey(it.id, c.key);
        catalog.update(it.id, { category: c.group || list.name });
        it.playlist.key = c.key;
        known.add(c.key);
      } else {
        catalog.remove(it.id);
      }
    }

    for (const it of have) {
      const c = wanted.get(it.playlist.key);
      if (!c) continue;
      const patch = {};
      const same = it.sources.length === c.sources.length && it.sources.every((s, i) => s.url === c.sources[i].url);
      if (!same) patch.sources = labelled(c.sources);
      if (!it.epg_id && c.epgId) patch.epgId = c.epgId;
      if (!it.thumbnail && !it.admin_thumb.url && c.logo) Object.assign(patch, { adminThumbUrl: c.logo, adminThumbActive: true });
      if (Object.keys(patch).length) catalog.update(it.id, patch);
      if (patch.sources) {
        const old = it.sources.map((s) => s.url);
        health.remapSourcesHealth(it.id, c.sources.map((s) => (old.includes(s.url) ? old.indexOf(s.url) : null)));
      }
    }

    for (const c of wanted.values()) {
      if (known.has(c.key)) continue;
      const id = idFor(list.id, c.key);
      const newId = catalog.create({
        ...(catalog.has(id) ? {} : { id }),
        title: c.name, category: c.group || list.name, epgId: c.epgId, sources: labelled(c.sources),
        adminThumbUrl: c.logo, adminThumbActive: !!c.logo, playlist: { id: list.id, key: c.key },
      });
      health.remapSourcesHealth(newId, c.sources.map(() => null)); // it may be a comeback: old history out
    }
  }
  const labelled = (sources) => sources.map((s, i) => ({ ...s, label: sources.length > 1 ? `Fuente ${i + 1}` : null }));

  const store = db.transaction((row, channels) => {
    saveStmt.run({ ...row, groups: row.groups ? JSON.stringify(row.groups) : null, hosts: JSON.stringify(row.hosts), now: Date.now() });
    sync(oneStmt.get(row.id), chosen(channels, row.groups));
  });

  /* --------------------------------------------------------------- actions */

  const previews = new Map(); // token → { at, id, url, fileName, parsed, hosts }

  // What is in this list? From { url }, an uploaded { text, fileName }, or — to choose its groups
  // again — the { id } of a list already added (with a text: a newer version of that file).
  async function preview({ id = null, url: rawUrl, text, fileName }) {
    const existing = id ? oneStmt.get(id) : null;
    if (id && !existing) throw fail('esa lista ya no existe', 404);
    let url = null;
    let local = false;
    let body = text;
    if (body === undefined) {
      try {
        url = new URL(String(existing ? existing.url || '' : rawUrl || '').trim());
        if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('scheme');
      } catch {
        throw fail(existing ? 'esa lista es un archivo: súbelo otra vez' : 'pega una dirección que empiece por http:// o https://');
      }
      ({ text: body, local } = await download(url));
    }
    const parsed = parseM3u(body);
    if (!parsed.channels.length) {
      throw fail(parsed.skipped.vod ? 'esa lista solo tiene películas y series, no canales' : 'esa lista no tiene canales que Kage pueda reproducir');
    }
    const groups = new Map();
    for (const c of parsed.channels) groups.set(c.group, (groups.get(c.group) || 0) + 1);
    const hosts = homeHosts(parsed, url, local);
    const known = existing ? JSON.parse(existing.hosts) : [];
    hosts.own = [...new Set([...hosts.own, ...hosts.ask.filter((h) => known.includes(h))])];
    hosts.ask = hosts.ask.filter((h) => !known.includes(h));

    const now = Date.now();
    for (const [t, p] of previews) if (now - p.at > PREVIEW_TTL_MS || previews.size >= MAX_PREVIEWS) previews.delete(t);
    const token = crypto.randomBytes(12).toString('hex');
    previews.set(token, { at: now, id, url: url ? url.href : null, parsed, hosts });

    const { epgFeeds } = settings.get();
    return {
      token,
      name: existing ? existing.name : (url ? url.hostname.replace(/^www\./, '') : String(fileName || '').replace(/\.[^.]*$/, '')).slice(0, 60) || 'Mi lista',
      channels: parsed.channels.length,
      max: MAX_CHANNELS,
      groups: [...groups].map(([name, count]) => ({ name, count })),
      chosen: existing && existing.groups ? JSON.parse(existing.groups) : null,
      skipped: parsed.skipped,
      guides: epgFeeds.locked ? [] : guidesOf(parsed, url).filter((g) => !epgFeeds.value.includes(g)).slice(0, MAX_FEEDS - epgFeeds.value.length),
      askHosts: hosts.ask,
    };
  }

  // Store what was previewed. groups: the chosen names, or null for all of them (and the ones the
  // list adds later). guides: also use the list's own guide. allowHome: yes to `askHosts`.
  function save({ token, name, groups = null, guides = false, allowHome = false }) {
    const p = previews.get(token);
    if (!p || Date.now() - p.at > PREVIEW_TTL_MS) throw fail('ha pasado mucho rato: abre la lista otra vez', 410);
    const title = String(name || '').trim().slice(0, 60);
    if (!title) throw fail('ponle un nombre a la lista');
    if (groups !== null && (!Array.isArray(groups) || !groups.every((g) => typeof g === 'string'))) throw fail('grupos: formato no válido');
    const count = chosen(p.parsed.channels, groups).length;
    if (!count) throw fail('elige al menos un grupo');
    if (count > MAX_CHANNELS) throw fail(`son ${count} canales y caben ${MAX_CHANNELS} por lista: elige menos grupos`);
    if (p.id && !oneStmt.get(p.id)) throw fail('esa lista ya no existe', 404);

    const id = p.id || crypto.randomBytes(7).toString('hex');
    store({ id, name: title, url: p.url, groups, hosts: [...p.hosts.own, ...(allowHome ? p.hosts.ask : [])] }, p.parsed.channels);
    previews.delete(token);
    trustHosts();

    const { epgFeeds } = settings.get();
    const extra = guides && !epgFeeds.locked
      ? guidesOf(p.parsed, p.url ? new URL(p.url) : null).filter((g) => !epgFeeds.value.includes(g)).slice(0, MAX_FEEDS - epgFeeds.value.length) : [];
    if (extra.length) settings.update({ epgFeeds: [...epgFeeds.value, ...extra] });
    epg.requestRefresh(); // the ingest only keeps mapped channels: pull the new ones in
    return get(id);
  }

  const running = new Map(); // id → promise: "Actualizar" twice is one download
  function refresh(id) {
    if (!running.has(id)) running.set(id, doRefresh(id).finally(() => running.delete(id)));
    return running.get(id);
  }
  async function doRefresh(id) {
    const before = oneStmt.get(id);
    if (!before) throw fail('esa lista no existe', 404);
    if (!before.url) throw fail('esa lista es un archivo: súbelo otra vez para actualizarla');
    try {
      const url = new URL(before.url);
      const { text, local } = await download(url);
      const parsed = parseM3u(text);
      if (!parsed.channels.length) throw fail('la lista ha llegado vacía');
      const list = oneStmt.get(id); // it may have been edited or deleted during the download
      if (!list) throw fail('esa lista no existe', 404);
      const { own } = homeHosts(parsed, url, local);
      const groups = list.groups ? JSON.parse(list.groups) : null;
      if (!chosen(parsed.channels, groups).length) throw fail('los grupos elegidos ya no están en la lista');
      store({ id, name: list.name, url: list.url, groups, hosts: [...new Set([...JSON.parse(list.hosts), ...own])] }, parsed.channels);
      trustHosts();
      epg.requestRefresh();
    } catch (e) {
      failedStmt.run(Date.now(), e.status ? e.message : 'error interno', id);
      if (!before.error) events.record({ level: 'warn', type: 'event', text: `📄 Lista «${before.name}»: ${e.status ? e.message : 'error interno'}` });
      throw e;
    }
    return get(id);
  }

  // The address is a secret for many providers (it carries the password): only its server is shown.
  const shape = (p) => ({
    id: p.id, name: p.name, host: p.url ? new URL(p.url).host : null, channels: countStmt.get(p.id).c,
    all_groups: !p.groups, checked_at: p.checked_at, ok_at: p.ok_at, error: p.error,
  });
  const get = (id) => shape(oneStmt.get(id));

  const remove = db.transaction((id) => {
    if (!oneStmt.get(id)) throw fail('esa lista no existe', 404);
    for (const it of catalog.ofPlaylist(id)) catalog.remove(it.id);
    deleteStmt.run(id);
  });

  // An admin deleted this channel by hand.
  function hide({ id, key }) {
    const list = oneStmt.get(id);
    if (list) hiddenStmt.run(JSON.stringify([...new Set([...JSON.parse(list.hidden), key])]), id);
  }

  async function refreshDue() {
    for (const p of allStmt.all()) {
      if (!p.url || Date.now() - p.checked_at < (p.error ? RETRY_MS : REFRESH_MS)) continue;
      await refresh(p.id).catch((e) => { if (!e.status) console.error('[kage] playlist refresh failed -', e.message); });
    }
  }
  let busy = false;
  const tick = () => {
    if (busy) return;
    busy = true;
    refreshDue().catch((e) => console.error('[kage] playlists -', e.message)).finally(() => { busy = false; });
  };
  setTimeout(tick, BOOT_DELAY_MS).unref();
  setInterval(tick, CHECK_EVERY_MS).unref();

  return {
    preview, save, refresh, hide,
    remove: (id) => { remove(id); trustHosts(); },
    list: () => allStmt.all().map(shape),
  };
}

module.exports = { createPlaylists };
