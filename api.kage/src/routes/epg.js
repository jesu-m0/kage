// Guía (EPG) routes. Reads for everyone (/epg/now — the memoized snapshot behind the
// watch page's AHORA/LUEGO strip — and /epg/schedule, the parrilla payload behind /guia),
// the per-user hero marks ("señalar para el hero", favorites-shaped), and two admin
// endpoints: the feed-channel list that feeds the mapping picker in the channel editor,
// and a manual refresh. The mapping itself (epg_id per channel) travels through the
// existing channel create/update endpoints, like adminThumbUrl does.

const express = require('express');
const config = require('../config');

const MAX_MARKS = 20; // per user, like recent — the hero only ever shows two

// «Destacar hoy» lasts the rest of the TV DAY, which ends at 04:00 local time, not at midnight —
// a channel marked at 23:30 for a late film must not vanish half an hour later. The container
// usually runs in UTC, so the wall clock comes from Intl (config.timeZone).
const DAY_ROLLOVER_HOUR = 4;
const wallFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: config.timeZone, hourCycle: 'h23',
  year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
});
function wallParts(ms) {
  const p = Object.fromEntries(wallFmt.formatToParts(ms).map((x) => [x.type, Number(x.value)]));
  return { y: p.year, mo: p.month - 1, d: p.day, h: p.hour, mi: p.minute, s: p.second };
}
// Epoch ms of a local wall-clock time (y, mo, d, h:00), DST-correct.
function wallToMs(y, mo, d, h) {
  const guess = Date.UTC(y, mo, d, h);
  const offsetAt = (ms) => { const w = wallParts(ms); return Date.UTC(w.y, w.mo, w.d, w.h, w.mi, w.s) - Math.floor(ms / 1000) * 1000; };
  const first = guess - offsetAt(guess);
  return guess - offsetAt(first);
}
// [start, stop) of the TV day `now` falls in. `start` is also the mark's key, so pressing
// «Destacar hoy» twice the same day is the same row.
function tvDayBounds(now) {
  const w = wallParts(now);
  const day = new Date(Date.UTC(w.y, w.mo, w.d - (w.h < DAY_ROLLOVER_HOUR ? 1 : 0)));
  const next = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() + 1));
  return {
    start: wallToMs(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), DAY_ROLLOVER_HOUR),
    stop: wallToMs(next.getUTCFullYear(), next.getUTCMonth(), next.getUTCDate(), DAY_ROLLOVER_HOUR),
  };
}

module.exports = function epgRoutes({ guards, epg, db, channels }) {
  const router = express.Router();

  // Now/next per MAPPED kage channel id; unmapped channels are absent (frontend absence
  // ⇒ "Sin programación"). `now` is the server clock for optional skew correction.
  router.get('/epg/now', guards.requireSession, (req, res) => {
    res.json(epg.snapshot());
  });

  // Full stored programmes per mapped kage channel id (the /guia parrilla + hero).
  router.get('/epg/schedule', guards.requireSession, (req, res) => {
    res.json(epg.schedule());
  });

  // ── hero marks ("señalados") ─────────────────────────────────────────────────
  // Per-user, like favorites; a mark is (channel, programme start) with title/stop
  // denormalized at mark time. Expired marks are pruned on every read/write — a mark
  // never outlives its programme, so the table self-cleans (no triage, as always).
  // Two kinds: 'prog' (a programme starred in the Guía) and 'day' («Destacar hoy» on a
  // channel's page: the whole channel until the TV day ends — no guide needed, so it works
  // on unmapped channels too; title is the channel's, only for reading the table by hand).
  const listMarksStmt = db.prepare(
    'SELECT channel_id, start_ms, stop_ms, title, kind FROM hero_marks WHERE user_sub = ? ORDER BY start_ms'
  );
  const addMarkStmt = db.prepare(`
    INSERT OR REPLACE INTO hero_marks (user_sub, channel_id, start_ms, stop_ms, title, created_at, kind)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const delMarkStmt = db.prepare(
    'DELETE FROM hero_marks WHERE user_sub = ? AND channel_id = ? AND start_ms = ?'
  );
  const pruneMarksStmt = db.prepare('DELETE FROM hero_marks WHERE stop_ms < ?');
  const capMarksStmt = db.prepare(`
    DELETE FROM hero_marks WHERE user_sub = ? AND (channel_id, start_ms) NOT IN (
      SELECT channel_id, start_ms FROM hero_marks WHERE user_sub = ?
      ORDER BY created_at DESC LIMIT ?)`);

  router.use('/epg/hero', guards.requireSession);

  // GET /epg/hero — the user's marks, soonest-first, hydrated against the live channel
  // set (a removed channel quietly drops its marks from the response, like favorites).
  router.get('/epg/hero', (req, res) => {
    pruneMarksStmt.run(Date.now());
    const items = listMarksStmt
      .all(req.user.sub)
      .map((row) => {
        const it = channels.item(row.channel_id);
        if (!it) return null;
        return {
          channelId: row.channel_id,
          start: row.start_ms,
          stop: row.stop_ms,
          title: row.kind === 'day' ? null : row.title,
          kind: row.kind,
          channel: channels.publicOf(it),
        };
      })
      .filter(Boolean);
    res.json({ items });
  });

  // POST /epg/hero { channelId, start } — señalar a programme for the hero. The
  // programme must exist in the guide for that channel's epg id (you can only mark
  // what the parrilla shows) and must not have ended. Idempotent via REPLACE.
  // POST /epg/hero { channelId, day: true } — «Destacar hoy»: the channel itself until the
  // TV day ends (tvDayBounds). Keyed on the day's start, so it's idempotent too, and
  // DELETE /epg/hero/:channelId/:start with that start removes it like any other mark.
  router.post('/epg/hero', (req, res) => {
    const { channelId, start, day } = req.body || {};
    if (day) {
      if (!channelId) return res.status(400).json({ error: 'channelId es obligatorio' });
      const it = channels.item(channelId);
      if (!it) return res.status(404).json({ error: 'canal no encontrado' });
      const b = tvDayBounds(Date.now());
      addMarkStmt.run(req.user.sub, channelId, b.start, b.stop, it.title, Date.now(), 'day');
      capMarksStmt.run(req.user.sub, req.user.sub, MAX_MARKS);
      return res.status(201).json({ ok: true, start: b.start, stop: b.stop });
    }
    const startMs = Number(start);
    if (!channelId || !Number.isFinite(startMs)) {
      return res.status(400).json({ error: 'channelId y start son obligatorios' });
    }
    const it = channels.item(channelId);
    if (!it) return res.status(404).json({ error: 'canal no encontrado' });
    if (!it.epg_id) return res.status(404).json({ error: 'el canal no tiene guía asociada' });
    const prog = epg.findProgram(it.epg_id, startMs);
    if (!prog) return res.status(404).json({ error: 'programa no encontrado en la guía' });
    if (prog.stop <= Date.now()) return res.status(409).json({ error: 'el programa ya ha terminado' });
    addMarkStmt.run(req.user.sub, channelId, prog.start, prog.stop, prog.title, Date.now(), 'prog');
    capMarksStmt.run(req.user.sub, req.user.sub, MAX_MARKS);
    res.status(201).json({ ok: true });
  });

  // DELETE /epg/hero/:channelId/:start — quitar del hero. Idempotent.
  router.delete('/epg/hero/:channelId/:start', (req, res) => {
    const startMs = Number(req.params.start);
    if (!Number.isFinite(startMs)) return res.status(400).json({ error: 'start inválido' });
    delMarkStmt.run(req.user.sub, req.params.channelId, startMs);
    res.json({ ok: true });
  });

  // Every channel seen in the XMLTV feeds (mapping picker) + ingest status for the
  // admin panel's Guía card.
  router.get('/admin/epg/channels', guards.requireAdmin, (req, res) => {
    const status = epg.lastStatus();
    res.json({
      channels: epg.feedChannels().map((c) => ({
        id: c.epg_id,
        name: c.display_name || c.epg_id,
        icon: c.icon || null,
        last_seen_at: c.last_seen_at,
      })),
      status: { ...(status || { at: null, reason: null, feeds: [] }), ...epg.counts() },
    });
  });

  // Manual re-ingest. Awaited (a few seconds) — fine for an admin action.
  router.post('/admin/epg/refresh', guards.requireAdmin, async (req, res) => {
    const status = await epg.refresh('admin');
    res.json({ ok: true, status: { ...status, ...epg.counts() } });
  });

  return router;
};
