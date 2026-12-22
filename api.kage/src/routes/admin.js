// Admin panel routes (Phase 4 — admin-only). Read-mostly operational visibility plus one
// control action. There is no separate admin plane: it is gated to role `admin`
// (guards.requireAdmin). It surfaces the same in-memory state
// the streaming layer already keeps — the active stream-session registry and the recent-
// events ring buffer — so an admin can see who is watching what, whether the Acestream
// engine is up and how full it is, and cut a stuck session to free its engine slot now
// instead of waiting out the inactivity reaper.

const express = require('express');

module.exports = function adminRoutes({ config, identity, guards, catalog, userChannels, channels, sessions, events, health, metrics, prober }) {
  const router = express.Router();

  // Human label for the acting admin in the event log.
  const userLabel = (u) => (u && (u.name || u.username || u.email)) || 'alguien';

  // Same channel-label logic the stream routes use: any known channel (factory or user),
  // synthetic ad-hoc acestream id (`ace:<contentId>`), or the literal `adhoc` HLS marker.
  const channelLabel = (id) => {
    const it = channels.item(id);
    if (it) return it.title;
    if (typeof id === 'string' && id.startsWith('ace:')) return 'Enlace Acestream';
    if (id === 'adhoc') return 'Enlace ad-hoc';
    return String(id);
  };

  // Best-effort liveness check of the Acestream engine container: any HTTP response on its
  // origin (even a 404) means it is up. Bounded by a short timeout so a down/slow engine
  // can't stall the status response. The engine is a trusted internal host (allow-listed by
  // the SSRF guard elsewhere), so a plain fetch is fine here.
  async function engineReachable() {
    if (!config.aceEngineUrl) return false;
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 2000);
    try {
      await fetch(`${config.aceEngineUrl}/`, { signal: ctrl.signal });
      return true;
    } catch {
      return false;
    } finally {
      clearTimeout(t);
    }
  }

  // GET /admin/status — the whole panel payload in one shot (polled live by the UI).
  router.get('/admin/status', guards.requireAdmin, async (req, res) => {
    const now = Date.now();

    const names = identity.names(); // once per request, not per session
    const nameFor = (sub) => names.get(sub) || 'desconocido';

    const list = sessions
      .list()
      .sort((a, b) => b.lastSeen - a.lastSeen)
      .map((s) => ({
        userSub: s.userSub,
        user: nameFor(s.userSub),
        channelId: s.channelId,
        channel: channelLabel(s.channelId),
        kind: s.kind,
        ageMs: now - s.lastSeen, // idle: time since the last playlist/segment fetch
        durationMs: now - s.startedAt, // active: how long the session has been running
      }));

    res.json({
      now,
      engine: {
        configured: !!config.aceEngineUrl,
        host: config.engineHost || null,
        reachable: await engineReachable(),
      },
      acestream: { active: sessions.acestreamChannelIds().size, max: config.maxAcestreamStreams },
      sessions: list,
      limits: {
        streamTimeoutMs: config.streamTimeoutMs,
        maxAcestreamStreams: config.maxAcestreamStreams,
      },
      events: events.list(60),
    });
  });

  // POST /admin/sessions/kill { userSub, channelId } — forget a session now. For acestream
  // this frees the engine slot immediately. Idempotent: `killed:false` if it was already
  // gone. The pass-through is stateless, so this is bookkeeping, not a process kill — pair
  // it with the viewer closing the stream (otherwise their player's next fetch re-creates it).
  router.post('/admin/sessions/kill', guards.requireAdmin, (req, res) => {
    const userSub = String((req.body && req.body.userSub) || '');
    const channelId = String((req.body && req.body.channelId) || '');
    if (!userSub || !channelId) return res.status(400).json({ error: 'faltan datos de la sesión' });

    const killed = sessions.kill(userSub, channelId);
    if (killed) {
      const targetName = identity.names().get(userSub) || 'desconocido';
      events.record({
        level: 'warn', type: 'kill',
        text: `✂ Cortada ${channelLabel(channelId)}`,
        user: targetName, channel: channelLabel(channelId),
      });
    }
    res.json({ ok: true, killed });
  });

  // GET /admin/metrics — friendly usage numbers for today (Phase 8). Derived from the persisted
  // daily counters; channel ids resolved to titles. The flakiest sources come from the health view.
  router.get('/admin/metrics', guards.requireAdmin, (req, res) => {
    const s = metrics.summary(5);
    res.json({
      day: s.day,
      plays: s.plays,
      users: s.users,
      peak: s.peak,
      errors: s.errors,
      limit: s.limit,
      top: s.top.map((t) => ({ id: t.channel_id, title: channelLabel(t.channel_id), count: t.count })),
    });
  });

  // GET /admin/health — the "Salud" view (Phase 6). Read-mostly: a derived list of every
  // channel that isn't healthy or has user reports, worst-first. Nothing here needs acting on
  // — the system auto-degrades and auto-heals — but it lets the admin spot what's flaky and,
  // if useful, tag the two states a machine can't infer (caído temporal / solo-VPN).
  const SEVERITY = { down: 0, temp_down: 1, vpn: 2, flaky: 3, ok: 4 };
  router.get('/admin/health', guards.requireAdmin, (req, res) => {
    // Every channel — factory categories plus user channels — annotated with its category.
    const entries = [];
    for (const cat of catalog.get().categories) for (const it of cat.items) entries.push({ it, category: cat.name });
    for (const it of userChannels.all()) entries.push({ it, category: 'Canal de usuario' });

    const items = [];
    for (const { it, category } of entries) {
      const d = health.detail(it.id, it.sources.length);
      if (d.status === 'ok' && d.reports === 0) continue;
      items.push({
        id: it.id,
        title: it.title,
        category,
        status: d.status,
        reports: d.reports,
        label: d.label ? { label: d.label.label, note: d.label.note, expires_at: d.label.expires_at } : null,
        sources: d.sources,
      });
    }
    items.sort((a, b) =>
      (SEVERITY[a.status] - SEVERITY[b.status]) || (b.reports - a.reports) || a.title.localeCompare(b.title));
    res.json({ items, probe: prober.status() });
  });

  // GET /admin/probe — the prober's state on its own (cheaper than /admin/health) for the panel's
  // "Comprobador" card while a "Comprobar todo" runs.
  router.get('/admin/probe', guards.requireAdmin, (req, res) => res.json(prober.status()));

  // POST /admin/probe/run — "Comprobar todo ahora": every active source goes to the front of both
  // queues (with and without VPN). A full run takes a while — one Acestream check at a time per
  // engine — so it answers right away with how much was queued; the card shows the progress.
  router.post('/admin/probe/run', guards.requireAdmin, (req, res) => {
    const r = prober.requestCheck({ all: true });
    if (!r.enabled) return res.status(503).json({ error: 'el comprobador está apagado' });
    events.record({ level: 'info', type: 'probe', text: `🔎 Comprobar todo · ${r.queued} comprobaciones en cola`, user: (req.user && (req.user.name || req.user.username)) || null });
    return res.json({ ...r, status: prober.status() });
  });

  // POST /admin/channels/:id/label { label, note?, ttlMs? } — set or clear an admin label.
  // label 'temp_down' (caído temporal, auto-expires after ttlMs, default 6h) or 'vpn'
  // (solo-VPN, sticky). Empty/null label clears it. The label overrides the auto status.
  const LABELS = new Set(['temp_down', 'vpn']);
  const DEFAULT_TEMP_TTL_MS = 6 * 60 * 60 * 1000;
  router.post('/admin/channels/:id/label', guards.requireAdmin, (req, res) => {
    const id = req.params.id;
    if (!channels.has(id)) return res.status(404).json({ error: 'canal no encontrado' });

    const label = req.body && req.body.label;
    if (!label) {
      health.clearLabel(id);
      events.record({ level: 'info', type: 'event', text: `Etiqueta quitada · ${channelLabel(id)}`, user: userLabel(req.user), channel: channelLabel(id) });
      return res.json({ ok: true, label: null });
    }
    if (!LABELS.has(label)) return res.status(400).json({ error: 'etiqueta no válida' });

    const note = req.body.note ? String(req.body.note).slice(0, 200) : null;
    let expiresAt = null;
    if (label === 'temp_down') {
      const ttl = Number(req.body.ttlMs);
      expiresAt = Date.now() + (Number.isInteger(ttl) && ttl > 0 ? ttl : DEFAULT_TEMP_TTL_MS);
    }
    health.setLabel(id, label, note, req.user.sub, expiresAt);
    events.record({ level: 'warn', type: 'event', text: `Etiqueta ${label} · ${channelLabel(id)}`, user: userLabel(req.user), channel: channelLabel(id) });
    res.json({ ok: true, label, expires_at: expiresAt });
  });

  return router;
};
