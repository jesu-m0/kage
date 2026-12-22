// Per-source archive actions (Phase 10). "No funciona · archivar" on the channel page takes a
// source out of the active failover order and into the channel's "Archivadas" list; it is NEVER
// deleted and stays addressable by index so the user can "Probar de nuevo" (which plays ?src=N and,
// on success, heals it back via core/health.recordOutcome). Archiving is a soft, shared signal —
// like channel reports — so any signed-in user can do it; a working play un-archives it for everyone.
//
// Works for factory and user channels alike (source_archive overlays both, keyed by channel id +
// declared source index), so this lives in its own route rather than under user-channel CRUD.

const express = require('express');

module.exports = function sourceRoutes({ guards, channels, health, prober }) {
  const router = express.Router();

  // Resolve and range-check the channel + declared source index, or send the right error.
  function resolve(req, res) {
    const id = req.params.id;
    if (!channels.has(id)) { res.status(404).json({ error: 'canal no encontrado' }); return null; }
    const n = Number(req.params.idx);
    const count = channels.sourcesOf(id).length;
    if (!Number.isInteger(n) || n < 0 || n >= count) { res.status(404).json({ error: 'fuente no encontrada' }); return null; }
    return { id, n };
  }

  // POST /channels/:id/sources/:idx/archive — manual archive ("No funciona · archivar").
  router.post('/channels/:id/sources/:idx/archive', guards.requireSession, (req, res) => {
    const hit = resolve(req, res);
    if (!hit) return undefined;
    health.archiveSource(hit.id, hit.n, req.user.sub);
    return res.json({ ok: true });
  });

  // DELETE /channels/:id/sources/:idx/archive — un-archive without waiting for a successful play.
  router.delete('/channels/:id/sources/:idx/archive', guards.requireSession, (req, res) => {
    const hit = resolve(req, res);
    if (!hit) return undefined;
    health.unarchiveSource(hit.id, hit.n);
    return res.json({ ok: true });
  });

  // POST /channels/:id/probe — "Comprobar ahora": the prober checks this channel's sources next,
  // with and without VPN (its active ones first, then the archived ones). Anyone who can watch can
  // ask: it only reorders the prober's queue — still one check at a time per engine — and asking
  // again while it's queued changes nothing. Answers with the channel (its sources now say
  // `probe_pending`) so the page shows "comprobando…" at once, and polls until it's gone.
  router.post('/channels/:id/probe', guards.requireSession, (req, res) => {
    const id = req.params.id;
    if (!channels.has(id)) return res.status(404).json({ error: 'canal no encontrado' });
    const r = prober.requestCheck({ channelId: id });
    if (!r) return res.status(404).json({ error: 'canal no encontrado' });
    if (!r.enabled) return res.status(503).json({ error: 'el comprobador está apagado' });
    return res.json({ ...r, channel: channels.publicOf(channels.item(id)) });
  });

  return router;
};
