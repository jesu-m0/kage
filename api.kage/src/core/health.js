// Channel health (Phase 6). Low-maintenance by design: the streaming routes feed real
// playback outcomes into source_health on every entry fetch, and channel status is DERIVED
// from those — no admin action required. A source that fails repeatedly sinks in the play
// order and flips the channel to 'down'; the moment it works again, fail_streak resets and
// the channel heals on its own. Admins only ever touch the two states a machine can't infer:
// 'temp_down' (caído temporal, auto-expires) and 'vpn' (solo-VPN, sticky) — see channel_labels.
//
// Users can also add a soft "no me funciona" report; it nudges a channel to 'flaky' but is
// ignored once the channel has played successfully after the report was filed (self-healing).

const { publicChannel } = require('./catalog');

// A source is 'down' after this many consecutive failures, 'flaky' after one.
const DOWN_STREAK = 3;
// And it auto-archives (drops out of the active failover order, into the channel's "Archivadas"
// list) after this many — a higher bar than 'down', so a source has to fail persistently before
// the server gives up on it. A single success heals it (fail_streak resets and the archive row is
// removed). Configurable; the default keeps a buffer above DOWN_STREAK.
const ARCHIVE_STREAK = 5;

// How long a robot "funciona" (core/prober.js) still counts as fresh for the channel's summary.
const PROBE_FRESH_MS = 6 * 60 * 60 * 1000;
// Same for the OTHER route's "funciona" ("Con VPN" / "Sin VPN" on a card). It was a day while the
// VPN could only be checked with the VPN on; since 2026-12-17 the prober checks both ways out in
// Direct too (core/vpn.js holdTunnel), so it can be nearly as fresh as the current route's.
const PROBE_ALT_FRESH_MS = 6 * 60 * 60 * 1000;

// `archived_by` of a source the prober archived (core/prober.js): it hadn't worked for
// PROBE_ARCHIVE_AFTER_MS on any way out. NULL = archived by playback failures, a user id = by hand.
const PROBER_ARCHIVER = 'kage:comprobador';
const isAutoArchive = (by) => by === null || by === undefined || by === PROBER_ARCHIVER;

function createHealth({ db, archiveStreak = ARCHIVE_STREAK, probeFreshMs = PROBE_FRESH_MS, vpn = null }) {
  // The way out Kage is using right now ('direct' | 'vpn'): the prober keeps one result per route,
  // and what a card or the play order trusts is the one for this route.
  const routeNow = () => (vpn && vpn.current().vpn ? 'vpn' : 'direct');
  const recordOkStmt = db.prepare(`
    INSERT INTO source_health (channel_id, source_idx, last_ok_at, fail_streak, ok_count, fail_count)
    VALUES (?, ?, ?, 0, 1, 0)
    ON CONFLICT(channel_id, source_idx) DO UPDATE SET
      last_ok_at = excluded.last_ok_at, fail_streak = 0, ok_count = ok_count + 1
  `);
  const recordFailStmt = db.prepare(`
    INSERT INTO source_health (channel_id, source_idx, last_fail_at, fail_streak, ok_count, fail_count)
    VALUES (?, ?, ?, 1, 0, 1)
    ON CONFLICT(channel_id, source_idx) DO UPDATE SET
      last_fail_at = excluded.last_fail_at, fail_streak = fail_streak + 1, fail_count = fail_count + 1
  `);
  const rowsStmt = db.prepare('SELECT * FROM source_health WHERE channel_id = ?');
  const streakStmt = db.prepare('SELECT fail_streak FROM source_health WHERE channel_id = ? AND source_idx = ?');
  const archiveStmt = db.prepare(`
    INSERT INTO source_archive (channel_id, source_idx, archived_at, archived_by)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(channel_id, source_idx) DO UPDATE SET archived_at = excluded.archived_at, archived_by = excluded.archived_by
  `);
  const unarchiveStmt = db.prepare('DELETE FROM source_archive WHERE channel_id = ? AND source_idx = ?');
  const archivedRowsStmt = db.prepare('SELECT source_idx, archived_at, archived_by FROM source_archive WHERE channel_id = ?');
  // Source-edit support: when a channel's source list is rewritten (editor), health/archive rows
  // (keyed by source_idx) must follow the sources to their new positions — otherwise a freshly pasted
  // link would inherit the previous occupant's history. These wipe + re-key per channel (see remapSourcesHealth).
  const delAllHealthStmt = db.prepare('DELETE FROM source_health WHERE channel_id = ?');
  const delAllArchiveStmt = db.prepare('DELETE FROM source_archive WHERE channel_id = ?');
  const insHealthRowStmt = db.prepare(`
    INSERT INTO source_health (channel_id, source_idx, last_ok_at, last_fail_at, fail_streak, ok_count, fail_count)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  // The prober's last results for a source url, one per route (core/prober.js writes them).
  const probeStmt = db.prepare('SELECT route, checked_at, ok, last_ok_at, peers, country FROM source_probe WHERE url = ?');
  const playbackOkStmt = db.prepare('SELECT last_ok_at FROM source_health WHERE channel_id = ? AND source_idx = ?');
  const archivedOneStmt = db.prepare('SELECT archived_by FROM source_archive WHERE channel_id = ? AND source_idx = ?');
  // "Is the prober checking this url right now / about to?" — set by the prober (it's created after
  // this module). Returns { direct, vpn } booleans, or null when nothing is pending.
  let pendingOf = () => null;
  const reportTimesStmt = db.prepare('SELECT created_at FROM channel_reports WHERE channel_id = ?');
  const reportCountStmt = db.prepare('SELECT COUNT(*) AS c FROM channel_reports WHERE channel_id = ?');
  const labelStmt = db.prepare('SELECT channel_id, label, note, set_by, set_at, expires_at FROM channel_labels WHERE channel_id = ?');
  const delLabelStmt = db.prepare('DELETE FROM channel_labels WHERE channel_id = ?');
  const setLabelStmt = db.prepare(`
    INSERT INTO channel_labels (channel_id, label, note, set_by, set_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(channel_id) DO UPDATE SET
      label = excluded.label, note = excluded.note, set_by = excluded.set_by,
      set_at = excluded.set_at, expires_at = excluded.expires_at
  `);

  // Record one playback outcome for a catalog source. Called from routes/stream.js where the
  // result is already known (upstream ok / 502 / thrown). Passive — never blocks the response.
  // A success heals the source (streak → 0) AND un-archives it; a failure that pushes the streak
  // to ARCHIVE_STREAK auto-archives it (archived_by NULL = the server gave up, not a user).
  //
  // `autoArchive:false` records the fail (so it still derives 'flaky'/'down' and deranks) but never
  // auto-archives — used for Acestream, where a failure is usually a slow/empty P2P swarm (transient,
  // peer-dependent), not a dead link. Auto-archiving those would hide a merely-slow channel from the
  // failover order and stop the player retrying it on reload; manual archiving still works.
  function recordOutcome(channelId, sourceIdx, ok, { autoArchive = true } = {}) {
    if (sourceIdx === undefined || sourceIdx === null) return; // ad-hoc has no catalog source
    try {
      if (ok) {
        recordOkStmt.run(channelId, sourceIdx, Date.now());
        unarchiveStmt.run(channelId, sourceIdx); // it works again → out of the archive
      } else {
        recordFailStmt.run(channelId, sourceIdx, Date.now());
        if (autoArchive) {
          const row = streakStmt.get(channelId, sourceIdx);
          if (row && row.fail_streak >= archiveStreak) archiveStmt.run(channelId, sourceIdx, Date.now(), null);
        }
      }
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error('[kage] health recordOutcome failed -', e.message);
    }
  }

  // Manual archive ("No funciona · archivar") and the set of archived source indices for a channel.
  function archiveSource(channelId, sourceIdx, by) {
    archiveStmt.run(channelId, sourceIdx, Date.now(), by || null);
  }
  function unarchiveSource(channelId, sourceIdx) {
    unarchiveStmt.run(channelId, sourceIdx);
  }
  function archivedMap(channelId) {
    return new Map(archivedRowsStmt.all(channelId).map((r) => [r.source_idx, r]));
  }

  // ---- for the prober (core/prober.js) ----------------------------------------------------------
  // Its archive: only a source nobody archived yet (a user's "No funciona" keeps its author).
  // Returns whether it archived it.
  function proberArchive(channelId, sourceIdx) {
    if (archivedOneStmt.get(channelId, sourceIdx)) return false;
    archiveStmt.run(channelId, sourceIdx, Date.now(), PROBER_ARCHIVER);
    return true;
  }
  // It saw the source work: out of the archive if a machine put it there (the prober, or playback
  // failures). One a person archived by hand stays — their "Probar de nuevo" brings it back.
  function proberUnarchive(channelId, sourceIdx) {
    const row = archivedOneStmt.get(channelId, sourceIdx);
    if (!row || !isAutoArchive(row.archived_by)) return false;
    unarchiveStmt.run(channelId, sourceIdx);
    return true;
  }
  // When a viewer last played it (null = never): a source someone watched last week isn't dead.
  function playbackOkAt(channelId, sourceIdx) {
    const row = playbackOkStmt.get(channelId, sourceIdx);
    return row ? row.last_ok_at || null : null;
  }
  function setPendingLookup(fn) {
    pendingOf = typeof fn === 'function' ? fn : () => null;
  }

  // Realign per-source health + archive after the source list was rewritten (edit). `keptFrom` is
  // index-aligned with the NEW source list: keptFrom[newIdx] = the OLD index that source came from,
  // or null for a brand-new/replaced source — which starts with a clean history ("cambias el enlace,
  // desaparece la info"). Atomic: snapshot the channel's rows, wipe them, re-insert the kept ones at
  // their new indices. channel_reports are channel-level (not per-source), so they're left untouched.
  const remapSourcesHealth = db.transaction((channelId, keptFrom) => {
    const health = new Map(rowsStmt.all(channelId).map((r) => [r.source_idx, r]));
    const archive = archivedMap(channelId);
    delAllHealthStmt.run(channelId);
    delAllArchiveStmt.run(channelId);
    keptFrom.forEach((oldIdx, newIdx) => {
      if (oldIdx == null) return; // replaced/new source → fresh, no carried-over history
      const h = health.get(oldIdx);
      if (h) insHealthRowStmt.run(channelId, newIdx, h.last_ok_at, h.last_fail_at, h.fail_streak, h.ok_count, h.fail_count);
      const a = archive.get(oldIdx);
      if (a) archiveStmt.run(channelId, newIdx, a.archived_at, a.archived_by);
    });
  });

  // The active admin label for a channel, or null. Expired labels are dropped lazily.
  function labelOf(channelId) {
    const row = labelStmt.get(channelId);
    if (!row) return null;
    if (row.expires_at && row.expires_at <= Date.now()) {
      delLabelStmt.run(channelId);
      return null;
    }
    return row;
  }

  // Per-source state from its streak: 'ok' | 'flaky' | 'down'. Untried (no row) is optimistic.
  function sourceState(row) {
    if (!row) return 'ok';
    if (row.fail_streak >= DOWN_STREAK) return 'down';
    if (row.fail_streak >= 1) return 'flaky';
    return 'ok';
  }

  // Did the prober check this source AFTER real playback last touched it? Then its result is the
  // freshest thing we know about the source.
  function probeIsNewer(row, probe) {
    if (!probe) return false;
    const seenAt = row ? Math.max(row.last_ok_at || 0, row.last_fail_at || 0) : 0;
    return probe.checked_at > seenAt;
  }

  // Derived channel status. Admin label wins; otherwise a channel is only badged when it's truly
  // unusable: ALL its sources are down (each past DOWN_STREAK, or archived). We deliberately no
  // longer surface a 'flaky'/"puede fallar" rollup — flagging the whole channel off a single
  // transient failure on one of several sources was too relative to be honest on a card, and the
  // system already self-heals and deranks bad sources on its own (orderFor). `reports` is still
  // returned (post-success count) for the admin "Salud" view; it no longer changes the status.
  // A fresher prober success lifts a source out of 'down' (it works again, nobody has played it
  // since); a prober FAILURE never pushes one in — a robot can't tell a dead link from a channel
  // that only broadcasts once a week, so a week of failed checks must not badge a channel
  // "Caído". Nor can its archive: the prober never archives a channel's last active source.
  function statusOf(channelId, sourceCount, probes = []) {
    const label = labelOf(channelId);
    if (label) return { status: label.label, note: label.note || null, reports: reportCountStmt.get(channelId).c };

    const byIdx = new Map(rowsStmt.all(channelId).map((r) => [r.source_idx, r]));
    const archived = archivedMap(channelId);
    let latestOk = 0;
    const states = [];
    for (let i = 0; i < sourceCount; i++) {
      const r = byIdx.get(i);
      if (r && r.last_ok_at && r.last_ok_at > latestOk) latestOk = r.last_ok_at;
      const p = probes[i];
      states.push(archived.has(i) ? 'down' : (p && p.ok && probeIsNewer(r, p)) ? 'ok' : sourceState(r));
    }
    const activeReports = reportTimesStmt.all(channelId).filter((r) => r.created_at > latestOk).length;
    const status = sourceCount > 0 && states.every((s) => s === 'down') ? 'down' : 'ok';
    return { status, note: null, reports: activeReports };
  }

  // The prober's results, index-aligned with the item's sources (null = never checked): `cur` on
  // the route Kage uses now — what the status, the play order and "Funciona" go by — and `alt` on
  // the other one, only ever shown as "Con VPN" / "Sin VPN".
  function probesOf(item) {
    const now = routeNow();
    const cur = [];
    const alt = [];
    for (const s of item.sources || []) {
      const rows = s && s.url ? probeStmt.all(s.url) : [];
      cur.push(rows.find((r) => r.route === now) || null);
      alt.push(rows.find((r) => r.route !== now) || null);
    }
    return { cur, alt };
  }

  const probeShape = (p) => (p ? {
    ok: !!p.ok, checked_at: p.checked_at, last_ok_at: p.last_ok_at || null,
    peers: p.peers ?? null, route: p.route, country: p.country || null,
  } : null);

  // The ACTIVE source indices ordered best-health first, so the player tries a known-good source
  // before a dead one. Archived sources are excluded entirely — they're out of the failover loop
  // (still reachable by explicit ?src=N for "Probar de nuevo"). Stable tiebreak by declared index.
  // The FRESHEST evidence ranks a source: what real playback saw, unless the prober checked it
  // later — so a link nobody has tried yet but the prober saw dead no longer plays first, and one
  // that failed a viewer yesterday but works again now climbs back up.
  function orderFor(channelId, sourceCount, probes = []) {
    const byIdx = new Map(rowsStmt.all(channelId).map((r) => [r.source_idx, r]));
    const archived = archivedMap(channelId);
    const rank = (i) => {
      const r = byIdx.get(i);
      const p = probes[i];
      if (probeIsNewer(r, p)) return p.ok ? 0 : 2;
      return { ok: 0, flaky: 1, down: 2 }[sourceState(r)];
    };
    return Array.from({ length: sourceCount }, (_, i) => i)
      .filter((i) => !archived.has(i))
      .sort((a, b) => rank(a) - rank(b) || a - b);
  }

  // Per-source health for the public shape (Phase 10): for each DECLARED index, its derived state,
  // fail streak, whether it's archived (+ who archived it) and when it was last attempted
  // (max of last_ok/last_fail). Kept index-aligned with the channel's declared sources so the
  // frontend can pair it up and the player's ?src=N stays unambiguous.
  function sourcesHealthOf(channelId, sourceCount, probes = [], alts = [], pending = []) {
    const byIdx = new Map(rowsStmt.all(channelId).map((r) => [r.source_idx, r]));
    const archived = archivedMap(channelId);
    const out = [];
    for (let i = 0; i < sourceCount; i++) {
      const r = byIdx.get(i);
      const a = archived.get(i);
      const lastAttempt = Math.max(r ? r.last_ok_at || 0 : 0, r ? r.last_fail_at || 0 : 0) || null;
      out.push({
        idx: i,
        state: a ? 'down' : sourceState(r),
        fail_streak: r ? r.fail_streak : 0,
        archived: !!a,
        archived_auto: a ? isAutoArchive(a.archived_by) : false,
        archived_by_prober: a ? a.archived_by === PROBER_ARCHIVER : false,
        archived_at: a ? a.archived_at : null,
        last_attempt_at: lastAttempt,
        // The prober's view (null = not checked yet): did it play when it last tried, when, when
        // it last worked, the peers it saw (Acestream) — on the current route, and on the other.
        probe: probeShape(probes[i]),
        probe_alt: probeShape(alts[i]),
        // Queued or being checked right now ("Comprobar ahora"), per way out: { direct, vpn }.
        probe_pending: pending[i] || null,
      });
    }
    return out;
  }

  // The url-free public shape, enriched with derived health and the health-ranked play order.
  // The single place public channels are produced — used by catalog, favorites, recent and
  // user channels. `opts` overrides creator/origin (user channels) or health (rare).
  function publicOf(item, opts = {}) {
    const sc = item.sources.length;
    const { cur: probes, alt: alts } = probesOf(item);
    const pending = (item.sources || []).map((s) => (s && s.url ? pendingOf(s.url) : null));
    return publicChannel(item, {
      ...opts,
      health: opts.health || statusOf(item.id, sc, probes),
      source_order: orderFor(item.id, sc, probes),
      sources_health: sourcesHealthOf(item.id, sc, probes, alts, pending),
      probe: probeSummary(item.id, probes, alts),
    });
  }

  // The channel's line for the cards: of its ACTIVE sources, how many the prober saw working on
  // the route Kage uses now in the last probeFreshMs (and no viewer has failed since), how many it
  // has checked at all, and its latest check; plus `alt_alive`: how many worked on the OTHER route
  // in the last day — the card says "Con VPN" / "Sin VPN" when that's the only way it works.
  // null until the prober has looked at one. A summary, never a status: it only ever adds a pill
  // to a card, it never badges one down (see statusOf).
  function probeSummary(channelId, probes, alts = []) {
    const archived = archivedMap(channelId);
    const byIdx = new Map(rowsStmt.all(channelId).map((r) => [r.source_idx, r]));
    const now = Date.now();
    let total = 0;
    let checked = 0;
    let alive = 0;
    let altAlive = 0;
    let at = 0;
    probes.forEach((p, i) => {
      if (archived.has(i)) return;
      total += 1;
      const a = alts[i];
      if (a && a.ok && now - a.checked_at <= PROBE_ALT_FRESH_MS) altAlive += 1;
      if (!p) return;
      checked += 1;
      const failedSince = (byIdx.get(i)?.last_fail_at || 0) > p.checked_at;
      if (p.ok && now - p.checked_at <= probeFreshMs && !failedSince) alive += 1;
      if (p.checked_at > at) at = p.checked_at;
    });
    if (!checked && !altAlive) return null;
    const route = routeNow();
    return {
      alive, checked, total, checked_at: at || null,
      route, alt_alive: altAlive, alt_route: route === 'vpn' ? 'direct' : 'vpn',
    };
  }


  function setLabel(channelId, label, note, by, expiresAt) {
    setLabelStmt.run(channelId, label, note || null, by || null, Date.now(), expiresAt || null);
  }
  function clearLabel(channelId) { delLabelStmt.run(channelId); }

  // Full per-channel health detail for the admin "Salud" view.
  function detail(channelId, sourceCount) {
    const byIdx = new Map(rowsStmt.all(channelId).map((r) => [r.source_idx, r]));
    const archived = archivedMap(channelId);
    const sources = [];
    for (let i = 0; i < sourceCount; i++) {
      const r = byIdx.get(i);
      const a = archived.get(i);
      sources.push({
        idx: i,
        state: a ? 'down' : sourceState(r),
        archived: !!a,
        fail_streak: r ? r.fail_streak : 0,
        ok_count: r ? r.ok_count : 0,
        fail_count: r ? r.fail_count : 0,
        last_ok_at: r ? r.last_ok_at : null,
        last_fail_at: r ? r.last_fail_at : null,
      });
    }
    return {
      status: statusOf(channelId, sourceCount).status,
      reports: reportCountStmt.get(channelId).c,
      label: labelOf(channelId),
      sources,
    };
  }

  return {
    recordOutcome, statusOf, orderFor, publicOf, labelOf, setLabel, clearLabel, detail,
    archiveSource, unarchiveSource, sourcesHealthOf, remapSourcesHealth,
    archivedMap, proberArchive, proberUnarchive, playbackOkAt, setPendingLookup,
  };
}

module.exports = { createHealth, PROBER_ARCHIVER };
