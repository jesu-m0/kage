// Comprobador de fuentes. A background loop inside kage-api that opens every source of every
// channel (factory + user) on its own and stores whether it played in source_probe — so when
// someone opens Kage the app already knows which links work, instead of learning it only when a
// viewer taps a dead one (that's source_health, the passive half).
//
// Why a loop in here and not a host cron: this process already has the channel stores, the live
// sessions (to stay out of a viewer's way), the VPN supervisor and the engines. Rolling + most
// overdue first instead of fixed passes, because home servers sleep and reboot: after a wake it
// simply catches up on whatever went stale, no "the 04:00 run was missed".
//
// Since 2026-12-17:
//   - ONE WORKER PER WAY OUT ('direct' and 'vpn'), each on its own engine, each one check at a
//     time. With a single worker a pass over ~180 sources took ~106 min against a 90 min period,
//     so the route not in use starved (direct rows 4 days old with the VPN on).
//   - BOTH ways out, always. With Kage in Direct the VPN worker asks core/vpn.js to keep the
//     tunnel up while it has work (vpn.holdTunnel, a lease it renews); the supervisor starts and
//     stops it, so there is still one actor driving gluetun, and the route stays Direct.
//   - The channels people use first: sources of anyone's favourites or of channels watched in the
//     last 30 days are re-checked every PROBE_HOT_EVERY_MS (45 min), the rest every PROBE_EVERY_MS
//     (90 min), archived ones every PROBE_ARCHIVED_HOT_EVERY_MS / PROBE_ARCHIVED_EVERY_MS (3 h for
//     those, 12 h the rest), and all of it PROBE_NIGHT_FACTOR times slower from 02:00 to
//     08:00. The next check is the MOST OVERDUE one relative to its own period, so when there's
//     more work than time every tier stretches in proportion instead of the cold ones starving.
//   - "Comprobar ahora": requestCheck() puts a channel (or everything) at the front of both
//     queues; the app shows it as pending until each check lands.
//   - It ARCHIVES a source that hasn't worked for PROBE_ARCHIVE_AFTER_MS (10 days) on any way out
//     nor for any viewer, and un-archives one the first time it sees it work. 10 days and both
//     routes because a channel that only broadcasts once a week must not be archived on the
//     week in between; archived sources keep being checked so they come back on their own. Never
//     a channel's LAST active source: no channel is emptied (nor badged "Caído") by a robot — an
//     event channel between two events keeps one link in play and shows ❌ on it, that's all.
//
// Rules it keeps, each one learned the hard way:
//   - One engine session at a time PER ENGINE, a pause between two, and every session STOPPED
//     when done: a burst of test sessions once hung the VPN engine.
//   - Its own pid per source (`probe:<url>`), never a viewer's — the stop command must not cut
//     someone who is watching that same source.
//   - No background Acestream check on an engine someone is watching on. A check someone ASKED
//     for ("Comprobar ahora") may use it — one at a time, like any other — but never opens the
//     exact broadcast being watched there (that one's state is the viewer's player).
//   - An engine that doesn't answer at all is NOT a dead source: nothing is recorded, and after
//     a few in a row Acestream checks on it pause for a while (hung engine, or an ISP dropping
//     its traffic) — the watchdogs own the engine, not this.
//   - A VPN result only counts if the tunnel it went through is still the same one afterwards: a
//     check that ran while the tunnel died says nothing about the source.

const { parseAceContentId, pidFor, normalizeEngineOrigin, parseAceStats } = require('./acestream');
const { safeFetch } = require('./ssrf');
const { readPlaylist } = require('./readBody');

// Present as a browser, like playback does (routes/stream.js): some CDNs vary on the UA.
const UPSTREAM_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

const ROUTES = ['direct', 'vpn'];
const BOOT_DELAY_MS = 60_000;    // let the VPN re-apply its boot state before the first check
const IDLE_MS = 30_000;          // nothing due (or everything due is Acestream and the engine is busy)
const HLS_GAP_MS = 1_000;        // an IPTV check is one GET, no engine session to space out
const STAT_EVERY_MS = 2_000;     // engine stat poll while an Acestream check is running
const FLOW_WINDOW_MS = 10_000;   // after 'dl': how long the download has to keep flowing (bytes move in 1 MB steps)
const ENGINE_ERRORS_TO_PAUSE = 3;
const ENGINE_PAUSE_MS = 30 * 60_000;
const HOT_WINDOW_MS = 30 * 24 * 60 * 60_000; // "channels people use" = watched in the last 30 days (or a favourite)
const HOT_REFRESH_MS = 5 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
// The VPN worker's lease on the tunnel (Direct only; with the VPN on it's up anyway).
const VPN_LEASE_MS = 3 * 60_000;     // renewed on every check; lapses ~3 min after the last one
const VPN_WAIT_MS = 3 * 60_000;      // asked for the tunnel and it isn't up after this long →
const VPN_BACKOFF_MS = 30 * 60_000;  // … leave the VPN alone for a while (provider down, no country)
// A tunnel that just came up gets a new forwarded port and the VPN engine restarts on it
// (vpn-engine-entry.sh, ~5 s to notice + a few to start): Acestream checks there wait this long.
const VPN_ENGINE_SETTLE_MS = 45_000;
const ASAP_TTL_MS = 20 * 60_000;     // a "Comprobar ahora" not served by then is dropped (the UI stops waiting)
const ACE_CHECK_EST_MS = 30_000;     // average Acestream check + gap, for the "~3 min" the UI shows
const NIGHT_FROM_H = 2;              // 02:00–08:00 local time: nobody watches, every period × probeNightFactor
const NIGHT_TO_H = 8;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function createProber({ db, config, catalog, userChannels, sessions, vpn, health }) {
  const hourFmt = new Intl.DateTimeFormat('en-GB', { timeZone: config.timeZone, hour: 'numeric', hourCycle: 'h23' });
  const localHour = (now) => Number(hourFmt.format(now));
  const allowHosts = config.trustedHosts; // live: see config.js
  const vpnOn = () => !!(vpn && vpn.enabled); // live: an admin can set a VPN up while Kage runs
  const routeKeys = () => (vpnOn() ? ROUTES : ['direct']);

  const rowsStmt = db.prepare('SELECT url, route, checked_at, ok, country FROM source_probe');
  const rowsByUrlStmt = db.prepare('SELECT route, checked_at, ok, last_ok_at, first_at, country FROM source_probe WHERE url = ?');
  const okStmt = db.prepare('SELECT ok FROM source_probe WHERE url = ? AND route = ?');
  const delStmt = db.prepare('DELETE FROM source_probe WHERE url = ?');
  const hotStmt = db.prepare('SELECT channel_id FROM favorites UNION SELECT channel_id FROM recent WHERE watched_at > ?');
  // A VPN row taken with another exit country starts its history over (last_ok_at, first_at):
  // "funcionó hace 3 días" and "10 días sin funcionar" must be about the country Kage goes out
  // through now.
  const upsertStmt = db.prepare(`
    INSERT INTO source_probe (url, route, checked_at, ok, last_ok_at, peers, ms, country, first_at)
    VALUES (@url, @route, @checked_at, @ok, @last_ok_at, @peers, @ms, @country, @checked_at)
    ON CONFLICT(url, route) DO UPDATE SET
      checked_at = excluded.checked_at, ok = excluded.ok,
      last_ok_at = COALESCE(excluded.last_ok_at,
        CASE WHEN source_probe.country IS excluded.country THEN source_probe.last_ok_at END),
      first_at = CASE WHEN source_probe.country IS excluded.country
        THEN COALESCE(source_probe.first_at, excluded.first_at) ELSE excluded.first_at END,
      peers = excluded.peers, ms = excluded.ms, country = excluded.country
  `);

  let stopped = false;
  // Per way out: its timer, what it's checking, the "Comprobar ahora" queue (url → asked at, in
  // the order asked), and the engine's consecutive no-answers + the pause that follows.
  const workers = {};
  for (const key of ROUTES) {
    workers[key] = { timer: null, checking: null, idle: false, asap: new Map(), errors: 0, pausedUntil: 0, checks: 0 };
  }
  let vpnWaitSince = 0;
  let vpnBackoffUntil = 0;
  let archivedCount = 0;    // since boot, for status()
  let unarchivedCount = 0;

  // ---- what there is to check ---------------------------------------------------------------------
  let hotCache = { at: 0, ids: new Set() };
  function hotChannels(now) {
    if (now - hotCache.at > HOT_REFRESH_MS) {
      hotCache = { at: now, ids: new Set(hotStmt.all(now - HOT_WINDOW_MS).map((r) => r.channel_id)) };
    }
    return hotCache.ids;
  }

  // Every distinct source url in use, with every (channel, index) that carries it. `archived` =
  // archived in ALL of them (one channel still using it actively keeps it active); `hot` = one of
  // them is a channel people use; `onlyAsked` = it only comes from imported M3U lists. Those
  // are never checked in the background, only with "Comprobar ahora": they can be a thousand links
  // on one server, and many IPTV accounts allow a single connection — the robot would throw out
  // whoever is watching.
  function allSources(now = Date.now()) {
    const hot = hotChannels(now);
    const out = new Map();
    const items = [...catalog.get().categories.flatMap((c) => c.items), ...userChannels.all()];
    for (const it of items) {
      const archived = health.archivedMap(it.id);
      (it.sources || []).forEach((s, idx) => {
        if (!s || !s.url) return;
        let e = out.get(s.url);
        if (!e) {
          e = { url: s.url, type: s.type, title: it.title, idx, uses: [], archived: true, hot: false, onlyAsked: true };
          out.set(s.url, e);
        }
        if (!it.playlist) e.onlyAsked = false;
        e.uses.push({ channelId: it.id, idx, title: it.title });
        if (!archived.has(idx)) e.archived = false;
        if (hot.has(it.id)) e.hot = true;
      });
    }
    return out;
  }

  const nightFactor = (now) => {
    const h = localHour(now);
    return h >= NIGHT_FROM_H && h < NIGHT_TO_H ? (config.probeNightFactor || 1) : 1;
  };
  const everyFor = (s, now = Date.now()) => nightFactor(now) * (s.archived
    ? (s.hot ? config.probeArchivedHotEveryMs : config.probeArchivedEveryMs)
    : (s.hot ? config.probeHotEveryMs : config.probeEveryMs));

  // When each (route, url) was last checked; 0 = never, or a VPN row from another exit country.
  // Also prunes the results of urls no channel uses any more.
  function checkedMap(sources, vpnCountry) {
    const at = new Map();
    for (const r of rowsStmt.all()) {
      if (!sources.has(r.url)) { delStmt.run(r.url); continue; }
      const stale = r.route === 'vpn' && vpnCountry && r.country !== vpnCountry;
      at.set(`${r.route} ${r.url}`, stale ? 0 : r.checked_at);
    }
    return at;
  }

  // ---- the ways out ------------------------------------------------------------------------------
  // How to reach sources on a route right now, or null (the tunnel isn't passing traffic, or the
  // VPN is on and Kage may not go out without it — config.vpnStrict).
  function routeInfo(key) {
    if (key === 'direct') {
      if (config.vpnStrict && currentRoute() === 'vpn') return null;
      return { key, engineUrl: config.aceEngineUrl, via: null, country: null, upSince: 0 };
    }
    const r = vpnOn() ? vpn.probeRoute() : null;
    return r ? { key, ...r } : null;
  }
  const currentRoute = () => (vpnOn() && vpn.current().vpn ? 'vpn' : 'direct');

  // Who watches Acestream on which engine, and which broadcast (sessions record the engine their
  // entry went to; an old session without it is on the route in use).
  function viewsOn(key) {
    const cur = currentRoute();
    return sessions.acestreamViews().filter((v) => (v.route || cur) === key);
  }

  // The next source to check on this route, or null. A "Comprobar ahora" first (in the order
  // asked); then the most overdue relative to its own period (never-checked before anything).
  function pickNext(key, route, now) {
    const w = workers[key];
    const sources = allSources(now);
    const views = viewsOn(key);
    const watched = new Set(views.map((v) => v.contentId).filter(Boolean));
    const aceReady = !!route.engineUrl && now >= w.pausedUntil
      && (key !== 'vpn' || now - route.upSince >= VPN_ENGINE_SETTLE_MS);

    for (const [url, askedAt] of w.asap) {
      const s = sources.get(url);
      if (!s || now - askedAt > ASAP_TTL_MS || (s.type !== 'hls' && s.type !== 'acestream')) { w.asap.delete(url); continue; }
      if (s.type === 'acestream') {
        if (!route.engineUrl) { w.asap.delete(url); continue; } // no engine this way: nothing to wait for
        if (!aceReady) continue; // keep it queued: the engine/tunnel may be ready in a moment
        if (watched.has(parseAceContentId(s.url))) { w.asap.delete(url); continue; } // someone's on it: their player knows
      }
      return { ...s, route, asked: true };
    }

    const busy = views.length > 0;
    const at = checkedMap(sources, route.country);
    let best = null;
    for (const s of sources.values()) {
      if (s.onlyAsked) continue;
      if (s.type === 'acestream' ? (!aceReady || busy) : s.type !== 'hls') continue;
      const t = at.get(`${key} ${s.url}`) || 0;
      const every = everyFor(s, now);
      if (now - t < every) continue;
      const overdue = t ? (now - t) / every : Infinity;
      if (!best || overdue > best.overdue || (overdue === best.overdue && t < best.at)) best = { ...s, at: t, overdue };
    }
    return best ? { ...best, route } : null;
  }

  // Is there VPN work at all (to decide whether to ask for the tunnel)? Same picking, as if the
  // tunnel were up and its engine settled; the country check is skipped (unknown until it's up).
  function vpnHasWork(now) {
    if (workers.vpn.asap.size) return true;
    const fake = { key: 'vpn', engineUrl: config.aceEngineVpnUrl, via: null, country: null, upSince: 0 };
    return !!pickNext('vpn', fake, now);
  }

  // ---- the checks ----------------------------------------------------------------------------------
  // HLS: the playlist answers and is a playlist. Same request playback's entry route makes.
  async function probeHls(src, route) {
    const t0 = Date.now();
    try {
      const res = await safeFetch(src.url, {
        allowHosts, maxRedirects: config.maxRedirects, timeoutMs: config.upstreamTimeoutMs,
        userAgent: UPSTREAM_UA, via: route.via,
      });
      await readPlaylist(res, config.upstreamTimeoutMs); // throws if it isn't one
      const { ok } = res;
      return { ok, peers: null, ms: ok ? Date.now() - t0 : null };
    } catch {
      return { ok: false, peers: null, ms: null };
    }
  }

  // Acestream: open a session on the engine (JSON, so we get its stat/command urls), watch it
  // until it starts downloading ('dl') or the budget runs out, and always stop it. Returns null
  // when the ENGINE didn't answer — that says nothing about the source, so nothing is recorded.
  async function probeAce(src, route) {
    const id = parseAceContentId(src.url);
    if (!id) return { ok: false, peers: null, ms: null };
    const engineUrl = route.engineUrl;
    const engineFetch = (url, timeoutMs) => safeFetch(url, {
      allowHosts, maxRedirects: 0, timeoutMs, userAgent: UPSTREAM_UA, via: route.via,
    });
    const t0 = Date.now();
    const deadline = t0 + config.probeAceTimeoutMs;

    let open;
    try {
      const pid = pidFor(`probe:${src.url}`);
      const res = await engineFetch(`${engineUrl}/ace/manifest.m3u8?format=json&id=${id}&pid=${pid}`, config.probeAceTimeoutMs);
      open = await res.json();
    } catch {
      return null;
    }
    const r = (open && open.response) || {};
    // The engine answered but refused the id (e.g. "failed to load content"): the source failed.
    if (open.error || !r.stat_url) return { ok: false, peers: null, ms: null };

    const statUrl = normalizeEngineOrigin(r.stat_url, engineUrl);
    const cmdUrl = r.command_url ? normalizeEngineOrigin(r.command_url, engineUrl) : null;
    let peers = 0;
    const stat = async () => {
      const st = parseAceStats(await (await engineFetch(statUrl, 5000)).json());
      if (st.peers != null && st.peers > peers) peers = st.peers;
      return st;
    };
    try {
      let first = null;
      while (Date.now() < deadline) {
        await sleep(STAT_EVERY_MS);
        const st = await stat();
        if (st.status === 'dl') { first = { at: Date.now(), st }; break; }
      }
      if (!first) return { ok: false, peers, ms: null };
      const ms = first.at - t0;
      // 'dl' only says the prebuffer filled. Watch it a few more seconds: a link that plays keeps
      // pulling at least its bitrate; one that fills the prebuffer and then STOPS (the "Funciona"
      // that didn't play) falls under PROBE_ACE_MIN_KBPS. Judged on `downloaded` (bytes, moves in
      // 1 MB steps), never on speed_down: that's a slow-decaying average — measured 2026-10-26, it
      // still read 700-1300 KB/s for 8 s after the download had stopped dead. No counter → unknown,
      // and unknown keeps the old 'dl' verdict.
      let last = first;
      while (Date.now() - first.at < FLOW_WINDOW_MS) {
        await sleep(STAT_EVERY_MS);
        last = { at: Date.now(), st: await stat() };
      }
      const d0 = first.st.downloaded;
      const d1 = last.st.downloaded;
      const kbps = d0 != null && d1 != null && last.at > first.at ? ((d1 - d0) * 8) / (last.at - first.at) : null; // bytes/ms*8 = kbit/s
      const ok = kbps === null || kbps >= config.probeAceMinKbps;
      return { ok, peers, ms: ok ? ms : null };
    } catch {
      return null; // the engine stopped answering mid-check
    } finally {
      if (cmdUrl) {
        engineFetch(`${cmdUrl}?method=stop`, 5000)
          .then((res) => res.body?.cancel())
          .catch(() => {});
      }
    }
  }

  async function checkOne(src) {
    const { route } = src;
    if (src.type === 'hls') return probeHls(src, route);
    const w = workers[route.key];
    const res = await probeAce(src, route);
    if (!res) {
      w.errors += 1;
      if (w.errors >= ENGINE_ERRORS_TO_PAUSE) {
        w.pausedUntil = Date.now() + ENGINE_PAUSE_MS;
        w.errors = 0;
        console.warn(`[kage] prober: el engine (${route.key}) no contesta (${ENGINE_ERRORS_TO_PAUSE} seguidas) — pauso Acestream por ahí ${ENGINE_PAUSE_MS / 60_000} min`);
      }
      return null;
    }
    w.errors = 0;
    return res;
  }

  function store(src, res, prevOk) {
    const now = Date.now();
    upsertStmt.run({
      url: src.url, route: src.route.key, checked_at: now, ok: res.ok ? 1 : 0, last_ok_at: res.ok ? now : null,
      peers: res.peers, ms: res.ms, country: src.route.country,
    });
    // Log only the changes, not every check: thousands of checks a day would drown the log.
    if (prevOk !== undefined && prevOk !== res.ok) {
      console.log(`[kage] prober: ${src.title} · fuente ${src.idx + 1} ${res.ok ? 'vuelve a funcionar' : 'deja de funcionar'} (${src.route.key})`);
    }
  }

  // ---- archive ---------------------------------------------------------------------------------------
  // After a result: one that worked takes the source out of a machine's archive; one that failed
  // may put it in, if NOTHING has seen it work for probeArchiveAfterMs:
  //   · every way out the prober uses has a row, failed now, checked in the last day, and no
  //     success since the cutoff (last_ok_at, or since it was first checked if it never worked);
  //   · no viewer has played it since the cutoff, in any channel that carries it.
  function afterResult(src, res) {
    if (res.ok) {
      for (const u of src.uses) {
        if (health.proberUnarchive(u.channelId, u.idx)) {
          unarchivedCount += 1;
          console.log(`[kage] prober: ${u.title} · fuente ${u.idx + 1} vuelve a funcionar (${src.route.key}) → fuera del archivo`);
        }
      }
      return;
    }
    if (!config.probeArchiveAfterMs || src.archived) return;
    const now = Date.now();
    const cutoff = now - config.probeArchiveAfterMs;
    const rows = rowsByUrlStmt.all(src.url);
    if (rows.some((r) => r.ok || (r.last_ok_at || 0) > cutoff)) return;
    const ways = archiveRoutes(src);
    for (const key of ways) {
      const r = rows.find((x) => x.route === key);
      if (!r || r.checked_at < now - DAY_MS) return;
      if ((r.last_ok_at || r.first_at || now) > cutoff) return;
    }
    if (src.uses.some((u) => (health.playbackOkAt(u.channelId, u.idx) || 0) > cutoff)) return;
    const days = Math.round(config.probeArchiveAfterMs / DAY_MS);
    for (const u of src.uses) {
      if (!othersActive(u.channelId, u.idx)) continue; // the channel's last active source stays
      if (health.proberArchive(u.channelId, u.idx)) {
        archivedCount += 1;
        console.log(`[kage] prober: ${u.title} · fuente ${u.idx + 1} archivada — ${days} días sin funcionar${ways.length > 1 ? ', ni con VPN ni sin ella' : ''}`);
      }
    }
  }
  // Does the channel keep another active source if this one goes to the archive?
  function othersActive(channelId, idx) {
    const it = catalog.item(channelId) || userChannels.get(channelId);
    const n = it && it.sources ? it.sources.length : 0;
    const archived = health.archivedMap(channelId);
    for (let i = 0; i < n; i++) if (i !== idx && !archived.has(i)) return true;
    return false;
  }
  // The ways out a source must have failed on before archiving: direct, plus the VPN whenever the
  // prober can check it (in Direct only with PROBE_VPN_IN_DIRECT; otherwise it would never have a
  // fresh VPN row and nothing would be archived — which is the safe side). Acestream through a VPN
  // with no engine of its own is never tried, so there only direct counts.
  const archiveRoutes = (src) => routeKeys().filter((key) => key === 'direct' || src.type !== 'acestream' || config.aceEngineVpnUrl);

  // ---- the workers -------------------------------------------------------------------------------
  function schedule(key, ms) {
    const w = workers[key];
    if (stopped) return;
    clearTimeout(w.timer);
    w.timer = setTimeout(() => tick(key), ms);
    w.timer.unref?.();
  }

  async function tick(key) {
    const w = workers[key];
    let wait = IDLE_MS;
    w.idle = false;
    try {
      const now = Date.now();
      const route = routeInfo(key);
      if (!route) {
        // The VPN is missing: Direct with no lease yet, or a chosen VPN reconnecting. Ask the
        // supervisor for the tunnel if there is work; give up for a while if it won't come. (No
        // VPN set up, or direct not allowed while it's on: just look again later.)
        w.idle = true;
        if (key === 'vpn' && vpnOn() && config.probeVpnInDirect && now >= vpnBackoffUntil && vpnHasWork(now)) {
          vpn.holdTunnel(VPN_LEASE_MS);
          if (!vpnWaitSince) vpnWaitSince = now;
          if (now - vpnWaitSince > VPN_WAIT_MS) {
            console.warn(`[kage] prober: la VPN no se levanta para comprobar — lo dejo ${VPN_BACKOFF_MS / 60_000} min`);
            vpnBackoffUntil = now + VPN_BACKOFF_MS;
            vpnWaitSince = 0;
            w.asap.clear(); // nobody should wait for a tunnel that isn't coming
          } else {
            wait = 5_000;
          }
        }
        return;
      }
      if (key === 'vpn') vpnWaitSince = 0;

      const src = pickNext(key, route, now);
      if (!src) { w.idle = true; return; }
      if (key === 'vpn') vpn.holdTunnel(VPN_LEASE_MS); // keep it up while there's work
      w.checking = src;
      const prev = okStmt.get(src.url, key);
      let res = await checkOne(src);
      // Through the VPN, a result only counts if the tunnel is still the one it went through.
      if (res && key === 'vpn') {
        const after = routeInfo('vpn');
        if (!after || after.upSince !== route.upSince) res = null;
      }
      w.asap.delete(src.url);
      if (res) {
        w.checks += 1;
        store(src, res, prev ? !!prev.ok : undefined);
        afterResult(src, res);
      }
      wait = src.type === 'acestream' ? config.probeGapMs : HLS_GAP_MS;
    } catch (e) {
      console.error(`[kage] prober (${key}): tick failed -`, e.message);
    } finally {
      w.checking = null;
      schedule(key, wait);
    }
  }

  // ---- "Comprobar ahora" ---------------------------------------------------------------------------
  // Put sources at the front of every way out's queue: one channel (its active sources, then its
  // archived ones — a channel whose links all got archived during a break can come back with one
  // press on match night) or `all` (every active source). Returns how many checks were queued and
  // a rough wait for the UI. Asking again for what's already queued keeps its place.
  function requestCheck({ channelId = null, all = false } = {}) {
    if (config.probeEveryMs <= 0) return { queued: 0, eta_s: 0, enabled: false };
    const now = Date.now();
    const sources = allSources(now);
    let urls = [];
    if (all) {
      urls = [...sources.values()].filter((s) => !s.archived && !s.onlyAsked).map((s) => s.url);
    } else {
      const it = catalog.item(channelId) || userChannels.get(channelId);
      if (!it) return null;
      const archived = health.archivedMap(it.id);
      const list = (it.sources || []).map((s, idx) => ({ s, idx })).filter(({ s }) => s && s.url && sources.has(s.url));
      urls = [
        ...list.filter(({ idx }) => !archived.has(idx)),
        ...list.filter(({ idx }) => archived.has(idx)),
      ].map(({ s }) => s.url);
    }
    let queued = 0;
    let eta = 0;
    for (const key of routeKeys()) {
      const w = workers[key];
      for (const url of urls) {
        if (!w.asap.has(url)) w.asap.set(url, now);
        queued += 1;
      }
      const aceAhead = [...w.asap.keys()].filter((u) => (sources.get(u) || {}).type === 'acestream').length;
      eta = Math.max(eta, aceAhead * ACE_CHECK_EST_MS);
      if (key === 'vpn' && now < vpnBackoffUntil) vpnBackoffUntil = 0; // a person asked: try the tunnel again
      // Wake a worker that is idling; one in the pause after a check keeps its pause (the gap is
      // what keeps the engine from seeing a burst of sessions).
      if (!w.checking && w.idle) schedule(key, 0);
    }
    return { queued, eta_s: Math.round(eta / 1000), enabled: true };
  }

  // What the app shows as "comprobando…": per url, is it queued or being checked, per way out.
  function pendingOf(url) {
    let any = false;
    const out = {};
    for (const key of ROUTES) {
      const w = workers[key];
      const p = !!w && (w.asap.has(url) || (w.checking && w.checking.url === url));
      out[key] = p;
      if (p) any = true;
    }
    return any ? out : null;
  }
  health.setPendingLookup(pendingOf);

  if (config.probeEveryMs > 0) {
    const bootDelay = config.probeBootDelayMs ?? BOOT_DELAY_MS; // tests start it right away
    for (const key of ROUTES) schedule(key, bootDelay);
  }

  // ---- status (admin panel / debugging) --------------------------------------------------------------
  function status() {
    const now = Date.now();
    const sources = allSources(now);
    const all = [...sources.values()].filter((s) => !s.onlyAsked);
    const okByKey = new Map(rowsStmt.all().map((r) => [`${r.route} ${r.url}`, !!r.ok]));
    const perRoute = {};
    for (const key of routeKeys()) {
      const w = workers[key];
      const route = routeInfo(key);
      const at = checkedMap(sources, route ? route.country : null);
      let checked = 0;
      let ok = 0;
      let due = 0;
      for (const s of all) {
        const k = `${key} ${s.url}`;
        const t = at.get(k) || 0;
        if (t) { checked += 1; if (okByKey.get(k)) ok += 1; }
        if (now - t >= everyFor(s, now)) due += 1;
      }
      perRoute[key] = {
        checked, ok, due, queued: w.asap.size, checks_since_boot: w.checks,
        up: !!route, country: route ? route.country : null,
        busy: viewsOn(key).length > 0,
        ace_paused_until: w.pausedUntil > now ? w.pausedUntil : null,
        checking: w.checking ? { title: w.checking.title, source: w.checking.idx + 1, type: w.checking.type } : null,
      };
    }
    return {
      enabled: config.probeEveryMs > 0,
      every_ms: { hot: config.probeHotEveryMs, normal: config.probeEveryMs, archived_hot: config.probeArchivedHotEveryMs, archived: config.probeArchivedEveryMs },
      night: { from_h: NIGHT_FROM_H, to_h: NIGHT_TO_H, factor: config.probeNightFactor || 1, now: nightFactor(now) > 1 },
      archive_after_ms: config.probeArchiveAfterMs,
      vpn_in_direct: vpnOn() && !!config.probeVpnInDirect,
      vpn_backoff_until: vpnBackoffUntil > now ? vpnBackoffUntil : null,
      sources: all.length,
      hot: all.filter((s) => s.hot && !s.archived).length,
      archived: all.filter((s) => s.archived).length,
      archived_since_boot: archivedCount,
      unarchived_since_boot: unarchivedCount,
      routes: perRoute,
    };
  }

  function stop() {
    stopped = true;
    for (const key of ROUTES) clearTimeout(workers[key].timer);
  }

  return { status, stop, requestCheck, pendingOf };
}

module.exports = { createProber };
