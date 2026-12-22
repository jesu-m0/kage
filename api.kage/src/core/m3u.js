// M3U channel lists → Kage channels. Pure: text in, data out (core/playlists.js does the fetching
// and the storing).
//
// What a list is in the wild: `#EXTINF:-1 tvg-id="…" tvg-logo="…" group-title="…",Name` followed by
// a url, thousands of times, with live channels, films and series all mixed. Three things happen
// here beyond reading it:
//   · What Kage cannot play is left out and counted: films/series, raw MPEG-TS, DASH, DRM, rtmp…
//     (a browser only plays HLS). Xtream servers give MPEG-TS links by default but serve the same
//     channel as HLS, so those are rewritten to their .m3u8 form.
//   · "La 1 HD", "La 1 FHD" and a second "La 1" of the same group become ONE channel with three
//     sources, which is what lets the player jump to another one when the first fails.
//   · The url of the guide, if the list says it.

const { parseAceContentId } = require('./acestream');

const MAX_NAME = 80;     // same caps as the channel editor (routes/adminCatalog.js)
const MAX_GROUP = 60;
const MAX_URL = 2000;
const MAX_LOGO = 500;
const MAX_SOURCES = 10;  // per channel

const VOD_EXT = /\.(mp4|mkv|avi|mov|wmv|flv|m4v|webm)$/i;
const NOT_HLS_EXT = /\.(ts|mts|m2ts|mpd|mp3|aac|ogg|flac|pls|asx)$/i;

const fold = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const clean = (s, max) => String(s || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max).trim();

function attrsOf(line) {
  const attrs = {};
  for (const m of line.matchAll(/([\w-]+)="([^"]*)"/g)) attrs[m[1].toLowerCase()] = m[2].trim();
  return attrs;
}

// The quality marks lists put in the name. Returns the name without them, the quality in the
// editor's vocabulary, and whether it is HEVC (which many browsers cannot play).
const MARK = /[\s\-_|·]*(?:\(\s*(\d{3,4})[pi]\s*\)|\[\s*(?:not 24\/7|geo-blocked)\s*\]|[([]?\b(4k|uhd|fhd|full hd|hd|sd|hevc|h\.?265|2160p|1080[pi]|720p|576[pi]|480p|360p)\b[)\]]?)\s*$/i;
const QUALITY = {
  '4k': '4K', uhd: '4K', 2160: '4K', fhd: '1080p', 'full hd': '1080p', 1080: '1080p',
  hd: '720p', 720: '720p', 480: '480p', sd: 'SD', 576: 'SD', 360: 'SD',
};
function splitName(raw) {
  let name = raw;
  let quality = null;
  let hevc = false;
  for (let m = MARK.exec(name); m; m = MARK.exec(name)) {
    const rest = name.slice(0, m.index).trim();
    if (!rest) break; // a channel really called "4K"
    const mark = (m[1] || m[2] || '').toLowerCase();
    if (/hevc|265/.test(mark)) hevc = true;
    else if (mark) quality = quality || QUALITY[mark] || QUALITY[mark.replace(/[pi]$/, '')] || null;
    name = rest;
  }
  return { name, quality, hevc };
}

// Xtream links look like http://host/<user>/<password>/<number>[.ts] (sometimes under /live/).
// A list is Xtream when most of it shares the same user/password pair.
const XTREAM_PATH = /^\/(?:live\/)?([^/]+)\/([^/]+)\/(\d+)(?:\.ts|\.m3u8)?$/;
function xtreamAccount(urls) {
  const seen = new Map();
  let live = 0;
  for (const u of urls) {
    if (/^\/(movie|series)\//.test(u.pathname)) continue;
    live += 1;
    const m = XTREAM_PATH.exec(u.pathname);
    if (m) seen.set(`${m[1]}/${m[2]}`, (seen.get(`${m[1]}/${m[2]}`) || 0) + 1);
  }
  const [top] = [...seen].sort((a, b) => b[1] - a[1]);
  return top && top[1] >= live / 2 ? top[0] : null;
}

// One link → { type, url } if Kage can play it, or { skip: 'vod' | 'format' }.
function classify(raw, url, account) {
  const ace = parseAceContentId(raw)
    || (url && /^\/ace\//.test(url.pathname) && parseAceContentId(url.searchParams.get('id')));
  if (ace) return { type: 'acestream', url: `acestream://${ace}` };
  if (!url || raw.length > MAX_URL) return { skip: 'format' };
  if (/^\/(movie|series)\//.test(url.pathname) || VOD_EXT.test(url.pathname)) return { skip: 'vod' };
  const x = XTREAM_PATH.exec(url.pathname);
  if (x && account === `${x[1]}/${x[2]}`) {
    const hls = new URL(url);
    hls.pathname = `/live/${account}/${x[3]}.m3u8`;
    return { type: 'hls', url: hls.toString() };
  }
  if (NOT_HLS_EXT.test(url.pathname)) return { skip: 'format' };
  return { type: 'hls', url: url.toString() };
}

function webUrl(raw) {
  try {
    const url = new URL(raw);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

// → { channels: [{ key, name, group, epgId, logo, sources: [{type,url,quality}] }], guides: [url],
//     skipped: { vod, format } }. `group` is '' when the list gives none; `key` identifies the
// channel inside its list (group + name), so a later version of the list updates it.
// Throws { status: 400, message } when the text is not a channel list.
function parseM3u(text) {
  const bad = (message) => Object.assign(new Error(message), { status: 400 });
  const lines = String(text).split(/\r\n|\n|\r/);
  if (!lines.some((l) => l.trim().startsWith('#EXTINF'))) throw bad('eso no es una lista de canales M3U');
  if (lines.some((l) => /^#EXT-X-(TARGETDURATION|STREAM-INF|MEDIA-SEQUENCE)/.test(l))) {
    throw bad('ese enlace es un solo canal, no una lista: añádelo con «Añadir canal»');
  }

  const guides = [];
  const entries = [];
  let info = null;
  let group = '';
  let drm = false;
  for (const raw of lines) {
    const line = raw.replace(/^﻿/, '').trim();
    if (!line) continue;
    if (line.startsWith('#EXTM3U')) {
      const a = attrsOf(line);
      for (const g of `${a['x-tvg-url'] || ''},${a['url-tvg'] || ''}`.split(',')) {
        const url = webUrl(g.trim());
        if (url && !guides.includes(url.href)) guides.push(url.href);
      }
    } else if (line.startsWith('#EXTINF')) {
      const a = attrsOf(line);
      const rest = line.replace(/([\w-]+)="([^"]*)"/g, '');
      const comma = rest.indexOf(',');
      info = { attrs: a, name: (comma >= 0 ? rest.slice(comma + 1).trim() : '') || a['tvg-name'] || '' };
      group = '';
      drm = false;
    } else if (/^#EXTGRP:/i.test(line)) {
      group = line.slice(8);
    } else if (/^#KODIPROP:inputstream\.adaptive\.license_key/i.test(line)) {
      drm = true;
    } else if (!line.startsWith('#') && info) {
      const link = line.split('|')[0].trim(); // "url|User-Agent=…" (Kodi)
      entries.push({ ...info, group: info.attrs['group-title'] || group, link, url: webUrl(link), drm });
      info = null;
    }
  }

  const account = xtreamAccount(entries.map((e) => e.url).filter(Boolean));
  const skipped = { vod: 0, format: 0 };
  const channels = new Map();
  for (const e of entries) {
    const source = e.drm ? { skip: 'format' } : classify(e.link, e.url, account);
    if (source.skip) { skipped[source.skip] += 1; continue; }
    const { name, quality, hevc } = splitName(clean(e.name, 200));
    const title = clean(name, MAX_NAME);
    if (!title) { skipped.format += 1; continue; }
    const groupName = clean(e.group.split(';')[0], MAX_GROUP); // "Kids;Animation" → its first group
    const key = `${fold(groupName)}|${fold(title)}`;
    let ch = channels.get(key);
    if (!ch) {
      ch = { key, name: title, group: groupName, epgId: '', logo: '', sources: [] };
      channels.set(key, ch);
    }
    ch.epgId ||= clean(e.attrs['tvg-id'], 120);
    const logo = e.attrs['tvg-logo'] || '';
    if (!ch.logo && logo.length <= MAX_LOGO && webUrl(logo)) ch.logo = logo;
    if (ch.sources.length < MAX_SOURCES && !ch.sources.some((s) => s.url === source.url)) {
      ch.sources.push({ type: source.type, url: source.url, quality, hevc });
    }
  }
  const list = [...channels.values()];
  for (const ch of list) {
    // HEVC last: the other versions of the channel play everywhere.
    ch.sources = ch.sources.sort((a, b) => a.hevc - b.hevc).map(({ hevc, ...s }) => s);
  }
  return { channels: list, guides, skipped };
}

module.exports = { parseM3u };
