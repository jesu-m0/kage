// Guía (EPG). Ingests external XMLTV feeds (config.epgFeeds, from the env or an
// admin's Ajustes) and answers "¿qué dan ahora y
// luego?" per channel.
//
// Programmes are keyed by the XMLTV channel id, not the kage channel id, so several kage
// channels can share one feed channel. Only programmes of currently-mapped epg ids are
// stored, within a rolling window, so the table stays tiny — but every <channel> of every
// feed is recorded in epg_channels (the admin's mapping picker). Feeds are processed in
// config order; on duplicate ids the later feed wins (per-channel delete+insert).
//
// The feeds are a few MB gzipped (tens of MB of XML), so parsing is streaming: fetch →
// gunzip (magic-byte sniff) → utf8 decode → a chunk-buffer scanner that extracts complete
// <channel>/<programme> elements. XMLTV is flat and regular (neither element self-nests),
// which is what makes the ~100-line scanner safe; memory stays O(chunk) with hard caps
// against corrupt feeds. No XML parser dependency — Node 22 natives only, like the rest.
//
// Feeds are fetched with a plain fetch, not ssrf.safeFetch, on purpose: only the admin of this
// server sets them, a guide generated on the same LAN is a normal setup, and nothing of the
// response is shown except what parses as XMLTV.
//
// Scheduling follows the in-process reaper pattern (streamSessions/remoteDevices): an
// unref'd boot timer + interval, plus an admin-triggered refresh and a coalesced
// requestRefresh() fired when a mapping changes. No external cron.

const zlib = require('zlib');
const { Readable } = require('stream');
const { StringDecoder } = require('string_decoder');

const WINDOW_BACK_MS = 12 * 60 * 60 * 1000; // keep a little past: "qué acaba de terminar"
const WINDOW_FWD_MS = 48 * 60 * 60 * 1000; // now/next only needs hours, 48h leaves margin
const SCHEDULE_BACK_MS = 6 * 60 * 60 * 1000; // parrilla: enough past for context, not the full window
const SNAPSHOT_TTL_MS = 30 * 1000; // /epg/now memo — identical for every user
const BOOT_DELAY_MS = 5 * 1000; // first ingest shortly after boot, never blocking it
const MAX_TITLE = 200;
const MAX_DESC = 300;
const MAX_FEED_BYTES = 512 * 1024 * 1024; // decompressed cap (gzip-bomb guard)
const MAX_ELEMENT = 512 * 1024; // an element bigger than this is a malformed feed

// ── XMLTV micro-parsing ──────────────────────────────────────────────────────

function parseAttrs(tag) {
  const attrs = {};
  const re = /([\w:-]+)\s*=\s*"([^"]*)"/g;
  let m;
  while ((m = re.exec(tag))) attrs[m[1]] = m[2];
  return attrs;
}

// First <name ...>content</name> child of a block (title, desc, display-name).
function firstTag(block, name) {
  const re = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`);
  const m = re.exec(block);
  return m ? m[1].trim() : null;
}

function decodeEntities(s) {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

// XMLTV date "YYYYMMDDHHMMSS ±HHMM" → epoch ms. Anchored on the feed's explicit offset
// (both target feeds always carry one), so the server's TZ never matters; a missing
// offset is read as UTC. Returns null on garbage — the programme is skipped.
function xmltvToMs(s) {
  if (!s) return null;
  const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:\s*([+-])(\d{2})(\d{2}))?/.exec(String(s).trim());
  if (!m) return null;
  let ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  if (m[7]) {
    const off = (+m[8] * 60 + +m[9]) * 60 * 1000;
    ms += m[7] === '-' ? off : -off;
  }
  return ms;
}

function createEpg({ db, config, events }) {
  // ── prepared statements ────────────────────────────────────────────────────
  const upsertChannelStmt = db.prepare(`
    INSERT INTO epg_channels (epg_id, display_name, icon, feed, last_seen_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(epg_id) DO UPDATE SET
      display_name = excluded.display_name, icon = excluded.icon,
      feed = excluded.feed, last_seen_at = excluded.last_seen_at`);
  const delProgramsForStmt = db.prepare('DELETE FROM epg_programs WHERE epg_channel_id = ?');
  const insProgramStmt = db.prepare(`
    INSERT OR REPLACE INTO epg_programs (epg_channel_id, start_ms, stop_ms, title, description)
    VALUES (?, ?, ?, ?, ?)`);
  const pruneOldStmt = db.prepare('DELETE FROM epg_programs WHERE stop_ms < ?');
  const distinctIdsStmt = db.prepare('SELECT DISTINCT epg_channel_id AS id FROM epg_programs');
  const nowNextStmt = db.prepare(`
    SELECT title, start_ms, stop_ms FROM epg_programs
    WHERE epg_channel_id = ? AND stop_ms > ? ORDER BY start_ms LIMIT 2`);
  const scheduleStmt = db.prepare(`
    SELECT title, description, start_ms, stop_ms FROM epg_programs
    WHERE epg_channel_id = ? AND stop_ms > ? ORDER BY start_ms`);
  const programAtStmt = db.prepare(
    'SELECT title, start_ms, stop_ms FROM epg_programs WHERE epg_channel_id = ? AND start_ms = ?'
  );
  const mappedRowsStmt = db.prepare(`
    SELECT id, epg_id FROM catalog_channels WHERE epg_id IS NOT NULL AND epg_id <> ''
    UNION ALL
    SELECT id, epg_id FROM user_channels WHERE epg_id IS NOT NULL AND epg_id <> ''`);
  const feedChannelsStmt = db.prepare(
    'SELECT epg_id, display_name, icon, last_seen_at FROM epg_channels ORDER BY display_name'
  );
  const countProgramsStmt = db.prepare('SELECT COUNT(*) AS c FROM epg_programs');

  // ── streaming feed scan ────────────────────────────────────────────────────
  // Fetch one feed and return { channels, programs } — channels are ALL <channel>
  // elements (they feed the picker); programs only those of `mapped` ids in-window.
  async function scanFeed(url, mapped) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), config.epgFetchTimeoutMs);
    timer.unref?.();

    const now = Date.now();
    const minStop = now - WINDOW_BACK_MS;
    const maxStart = now + WINDOW_FWD_MS;
    const channels = new Map(); // epg_id -> { epg_id, display_name, icon }
    const programs = [];
    let buf = '';
    let bytes = 0;

    const onChannel = (block) => {
      const attrs = parseAttrs(block.slice(0, block.indexOf('>')));
      if (!attrs.id) return;
      const name = firstTag(block, 'display-name');
      const icon = /<icon[^>]*\ssrc="([^"]*)"/.exec(block);
      channels.set(attrs.id, {
        epg_id: attrs.id,
        display_name: name ? decodeEntities(name).slice(0, MAX_TITLE) : null,
        icon: icon ? decodeEntities(icon[1]) : null,
      });
    };

    const onProgramme = (block) => {
      const attrs = parseAttrs(block.slice(0, block.indexOf('>')));
      if (!attrs.channel || !mapped.has(attrs.channel)) return;
      const start = xmltvToMs(attrs.start);
      const stop = xmltvToMs(attrs.stop);
      if (start == null || stop == null || stop <= start) return;
      if (stop <= minStop || start >= maxStart) return;
      const title = firstTag(block, 'title');
      if (!title) return;
      const desc = firstTag(block, 'desc');
      programs.push({
        epg_channel_id: attrs.channel,
        start_ms: start,
        stop_ms: stop,
        title: decodeEntities(title).slice(0, MAX_TITLE),
        description: desc ? decodeEntities(desc).slice(0, MAX_DESC) : null,
      });
    };

    // Extract every COMPLETE <channel>/<programme> element currently in `buf`; keep the
    // incomplete tail for the next chunk. Neither element self-nests in XMLTV, so
    // indexOf open→close is exact.
    const drain = () => {
      for (;;) {
        const iCh = buf.indexOf('<channel');
        const iPr = buf.indexOf('<programme');
        let i, close, handler;
        if (iCh !== -1 && (iPr === -1 || iCh < iPr)) {
          i = iCh; close = '</channel>'; handler = onChannel;
        } else if (iPr !== -1) {
          i = iPr; close = '</programme>'; handler = onProgramme;
        } else {
          // no open tag: keep just enough tail to catch one split across chunks
          if (buf.length > 32) buf = buf.slice(-32);
          return;
        }
        const end = buf.indexOf(close, i);
        if (end === -1) {
          buf = buf.slice(i);
          if (buf.length > MAX_ELEMENT) buf = ''; // malformed/huge element — drop it
          return;
        }
        handler(buf.slice(i, end + close.length));
        buf = buf.slice(end + close.length);
      }
    };

    try {
      const res = await fetch(url, { signal: ac.signal, redirect: 'follow' });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);

      // gzip sniff on the first chunk's magic bytes (covers .gz urls and gzip bodies
      // behind urls that don't say so), then rebuild a byte stream for the scanner.
      const it = Readable.fromWeb(res.body)[Symbol.asyncIterator]();
      const first = await it.next();
      if (first.done) return { channels: [...channels.values()], programs };
      const head = Buffer.from(first.value);
      async function* rest() {
        yield head;
        for (;;) {
          const n = await it.next();
          if (n.done) return;
          yield Buffer.from(n.value);
        }
      }
      const gzip = head.length >= 2 && head[0] === 0x1f && head[1] === 0x8b;
      const byteStream = gzip ? Readable.from(rest()).pipe(zlib.createGunzip()) : Readable.from(rest());

      const decoder = new StringDecoder('utf8'); // never splits a multi-byte char
      for await (const chunk of byteStream) {
        bytes += chunk.length;
        if (bytes > MAX_FEED_BYTES) throw new Error('feed demasiado grande');
        buf += decoder.write(chunk);
        drain();
      }
      buf += decoder.end();
      drain();
      return { channels: [...channels.values()], programs };
    } finally {
      clearTimeout(timer);
    }
  }

  // ── storage ────────────────────────────────────────────────────────────────
  const storeFeed = db.transaction((url, feedChans, programs) => {
    const ts = Date.now();
    for (const c of feedChans) upsertChannelStmt.run(c.epg_id, c.display_name, c.icon, url, ts);
    // clean per-channel replace: shifted schedules never leave stale overlaps
    for (const id of new Set(programs.map((p) => p.epg_channel_id))) delProgramsForStmt.run(id);
    for (const p of programs) insProgramStmt.run(p.epg_channel_id, p.start_ms, p.stop_ms, p.title, p.description);
  });

  // Channels (and their programmes) of a feed that is no longer configured.
  const feedsInUseStmt = db.prepare('SELECT DISTINCT feed FROM epg_channels');
  const dropFeedStmt = db.prepare('DELETE FROM epg_channels WHERE feed = ?');
  const dropOrphansStmt = db.prepare('DELETE FROM epg_programs WHERE epg_channel_id NOT IN (SELECT epg_id FROM epg_channels)');
  const forgetOldFeeds = db.transaction(() => {
    const old = feedsInUseStmt.all().filter((r) => !config.epgFeeds.includes(r.feed));
    if (!old.length) return;
    for (const { feed } of old) dropFeedStmt.run(feed);
    dropOrphansStmt.run();
  });

  function prune(mapped) {
    pruneOldStmt.run(Date.now() - WINDOW_BACK_MS);
    for (const { id } of distinctIdsStmt.all()) {
      if (!mapped.has(id)) delProgramsForStmt.run(id); // unmapping cleans up
    }
  }

  // ── refresh (coalesced) ────────────────────────────────────────────────────
  let inFlight = null;
  let queued = false;
  let lastResult = null;

  async function doRefresh(reason) {
    const at = Date.now();
    const mapped = new Set(mappedRowsStmt.all().map((r) => r.epg_id));
    const feeds = [];
    let chTotal = 0;
    let prTotal = 0;
    for (const url of config.epgFeeds) {
      const t0 = Date.now();
      try {
        const { channels, programs } = await scanFeed(url, mapped);
        storeFeed(url, channels, programs);
        feeds.push({ url, ok: true, channels: channels.length, programs: programs.length, ms: Date.now() - t0 });
        chTotal += channels.length;
        prTotal += programs.length;
      } catch (err) {
        // per-feed isolation: previous rows stay in place and age out via prune —
        // honest degradation to "Sin programación"
        feeds.push({ url, ok: false, error: String((err && err.message) || err), ms: Date.now() - t0 });
      }
    }
    forgetOldFeeds();
    prune(mapped);
    invalidate();
    lastResult = { at, reason, feeds };
    if (events && config.epgFeeds.length) {
      const failed = feeds.filter((f) => !f.ok).length;
      events.record({
        level: failed ? 'warn' : 'info',
        type: 'event',
        text: failed
          ? `Guía: ${failed}/${feeds.length} feeds fallaron · ${prTotal} programas`
          : `Guía actualizada · ${chTotal} canales en feed · ${prTotal} programas`,
      });
    }
    return lastResult;
  }

  function refresh(reason = 'interval') {
    if (inFlight) return inFlight;
    inFlight = doRefresh(reason).finally(() => {
      inFlight = null;
      if (queued) {
        queued = false;
        refresh('mapping').catch(() => {});
      }
    });
    return inFlight;
  }

  // Fire-and-forget, coalesced — an admin mapping 10 channels in a row causes one
  // trailing re-ingest, not ten. Invalidate the snapshot right away so a mapping to an
  // ALREADY-ingested epg id (shared channel) shows up without waiting for the fetch.
  function requestRefresh() {
    invalidate();
    if (inFlight) {
      queued = true;
      return;
    }
    refresh('mapping').catch(() => {});
  }

  // The feeds were edited in Ajustes: what came from a removed one goes now, the rest is fetched.
  function feedsChanged() {
    forgetOldFeeds();
    requestRefresh();
  }

  // ── reads ──────────────────────────────────────────────────────────────────
  function nowNextFor(epgId, now) {
    const rows = nowNextStmt.all(epgId, now);
    const toP = (r) => ({ title: r.title, start: r.start_ms, stop: r.stop_ms });
    if (!rows.length) return { now: null, next: null };
    if (rows[0].start_ms <= now) return { now: toP(rows[0]), next: rows[1] ? toP(rows[1]) : null };
    return { now: null, next: toP(rows[0]) }; // schedule gap — honest "nada ahora"
  }

  let snapCache = { at: 0, data: null };
  let schedCache = { at: 0, data: null };
  function invalidate() {
    snapCache = { at: 0, data: null };
    schedCache = { at: 0, data: null };
  }

  // The whole GET /epg/now payload — identical for every user, so memoized in-process.
  // Unmapped channels are ABSENT from the dict (frontend absence ⇒ "Sin programación").
  function snapshot() {
    const now = Date.now();
    if (snapCache.data && now - snapCache.at < SNAPSHOT_TTL_MS) return snapCache.data;
    const channels = {};
    const perEpg = new Map(); // several kage channels may share one epg id
    for (const { id, epg_id } of mappedRowsStmt.all()) {
      if (!perEpg.has(epg_id)) perEpg.set(epg_id, nowNextFor(epg_id, now));
      channels[id] = perEpg.get(epg_id);
    }
    snapCache = { at: now, data: { now, channels } };
    return snapCache.data;
  }

  // The whole GET /epg/schedule payload (the Guía parrilla): every stored programme of
  // every mapped kage channel from a few hours back to the end of the ingest window.
  // Same memo pattern as snapshot() — identical for every user, a few hundred KB at most
  // (only mapped channels are ever stored). The parrilla ticks locally between fetches,
  // so a 60s memo is more than fresh enough.
  function schedule() {
    const now = Date.now();
    if (schedCache.data && now - schedCache.at < SNAPSHOT_TTL_MS) return schedCache.data;
    const channels = {};
    const perEpg = new Map(); // several kage channels may share one epg id
    const since = now - SCHEDULE_BACK_MS;
    for (const { id, epg_id } of mappedRowsStmt.all()) {
      if (!perEpg.has(epg_id)) {
        perEpg.set(
          epg_id,
          scheduleStmt.all(epg_id, since).map((r) => ({
            title: r.title,
            description: r.description || null,
            start: r.start_ms,
            stop: r.stop_ms,
          }))
        );
      }
      channels[id] = perEpg.get(epg_id);
    }
    schedCache = { at: now, data: { now, channels } };
    return schedCache.data;
  }

  // One programme by its exact (epg id, start) — how a hero mark is validated: you can
  // only señalar a programme the guide actually carries. Null when it isn't there.
  function findProgram(epgId, startMs) {
    const r = programAtStmt.get(epgId, startMs);
    return r ? { title: r.title, start: r.start_ms, stop: r.stop_ms } : null;
  }

  function feedChannels() {
    return feedChannelsStmt.all();
  }

  function counts() {
    return { mapped: mappedRowsStmt.all().length, programs: countProgramsStmt.get().c };
  }

  // ── scheduling ─────────────────────────────────────────────────────────────
  let bootTimer = null;
  let intervalTimer = null;
  // Always armed, but idle while there are no feeds: an admin can add the first one at any time.
  const scheduled = (reason) => { if (config.epgFeeds.length) refresh(reason).catch(() => {}); };
  bootTimer = setTimeout(() => scheduled('boot'), BOOT_DELAY_MS);
  bootTimer.unref?.();
  if (config.epgRefreshMs > 0) {
    intervalTimer = setInterval(() => scheduled('interval'), config.epgRefreshMs);
    intervalTimer.unref?.();
  }

  function stop() {
    if (bootTimer) clearTimeout(bootTimer);
    if (intervalTimer) clearInterval(intervalTimer);
  }

  return {
    refresh,
    requestRefresh,
    feedsChanged,
    snapshot,
    schedule,
    findProgram,
    invalidate,
    feedChannels,
    counts,
    lastStatus: () => lastResult,
    stop,
  };
}

module.exports = { createEpg };
