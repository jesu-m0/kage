// User-created channels CRUD (Phase 7). A user adds their own channel — private or public
// (published on trust, no approval). Owners manage their own; admins manage any. Sources are
// validated with the SAME guards as the ad-hoc paste flow (anti-SSRF + a playlist probe), and
// stored in the canonical {type,url} shape so playback reuses /stream/:id.m3u8?src=N untouched.

const express = require('express');
const { createSourceValidator } = require('../core/sourceValidation');
const { validThumb, normalizeThumbUrl } = require('../core/thumb');

const MAX_TITLE = 80;

module.exports = function userChannelRoutes({ config, guards, catalog, userChannels, channels, health, events, epg }) {
  const router = express.Router();
  // Source classification + anti-SSRF validation, shared with the admin catalog routes.
  const { buildSources } = createSourceValidator({ config });

  // XMLTV channel id (Guía) — admin territory, like the miniatura por URL: the admin can map
  // any channel (including someone else's) to the external guide. Empty clears the mapping.
  const cleanEpgId = (raw) => String(raw == null ? '' : raw).trim().slice(0, 120);

  // Optional descriptive category for the channel (shown on the card/preview). Forgiving: an
  // unknown/empty value just stores null. Mirrors the picker the crear-canal form offers.
  const CATEGORIES = new Set([
    'Deportes', 'Películas', 'Series', 'Noticias', 'Infantil', 'Música',
    'Documentales', 'Cultura', 'Generalista', 'Entretenimiento', 'Estilo de vida', 'Otros',
  ]);
  const cleanCategory = (raw) => {
    const c = String(raw || '').trim();
    return CATEGORIES.has(c) ? c : null;
  };

  // Soft duplicate detection (Phase 10). Returns a `warning` payload (or null) naming the CHANNEL
  // that already carries a same-titled name or an identical (normalized) source url — never the
  // url itself (origins stay server-side). Spans the factory catalog AND user channels. The caller
  // shows the warning and lets the user add anyway with { force: true }.
  function findDuplicates(title, sources, excludeId) {
    const warning = {};
    if (title) {
      const dup = catalog.findByTitle(title, excludeId) || userChannels.findByTitle(title, excludeId);
      if (dup) warning.duplicateTitle = { title: dup.title };
    }
    const dupSources = [];
    sources.forEach((s, i) => {
      const owner = catalog.findSourceOwners(s.url, excludeId)[0] || userChannels.findSourceOwners(s.url, excludeId)[0];
      if (owner) dupSources.push({ index: i, channel: owner.title });
    });
    if (dupSources.length) warning.duplicateSources = dupSources;
    return warning.duplicateTitle || warning.duplicateSources ? warning : null;
  }

  function validTitle(raw, res) {
    const t = String(raw || '').trim();
    if (!t) { res.status(400).json({ error: 'ponle un nombre al canal' }); return null; }
    if (t.length > MAX_TITLE) { res.status(400).json({ error: 'el nombre es demasiado largo' }); return null; }
    return t;
  }

  const visibilityOf = (v) => (v === 'public' || !config.privateChannels ? 'public' : 'private');

  const userLabel = (u) => (u && (u.name || u.username || u.email)) || 'alguien';

  // POST /channels — create. { title, thumbnail?, category?, visibility, sources: [{url, language?,
  // quality?}] } plus, admin-only, { adminThumbUrl?, adminThumbActive? } (miniatura por URL).
  router.post('/channels', guards.requireSession, async (req, res) => {
    const body = req.body || {};
    const title = validTitle(body.title, res);
    if (title === null) return undefined;
    const thumbnail = validThumb(body.thumbnail, res);
    if (thumbnail === undefined && body.thumbnail) return undefined;
    // Miniatura por URL / mapping de la Guía — admin territory. A normal user's save never
    // carries these fields; if one does (hand-crafted request), refuse instead of silently
    // dropping it.
    if ((body.adminThumbUrl !== undefined || body.adminThumbActive !== undefined) && req.user.role !== 'admin') {
      return res.status(403).json({ error: 'solo un admin puede poner una miniatura por URL' });
    }
    if (body.epgId !== undefined && req.user.role !== 'admin') {
      return res.status(403).json({ error: 'solo un admin puede mapear la guía (EPG)' });
    }
    const epgId = cleanEpgId(body.epgId);
    let adminThumbUrl = '';
    if (body.adminThumbUrl !== undefined) {
      const { value, error } = normalizeThumbUrl(body.adminThumbUrl);
      if (error) return res.status(400).json({ error });
      adminThumbUrl = value;
    }
    const adminThumbActive = !!adminThumbUrl && (body.adminThumbActive === undefined ? true : !!body.adminThumbActive);
    const category = cleanCategory(body.category);
    const visibility = visibilityOf(body.visibility);

    const built = await buildSources(body.sources, res);
    if (!built) return undefined;
    const { sources } = built;

    if (!body.force) {
      const warning = findDuplicates(title, sources, null);
      if (warning) return res.status(409).json({ error: 'duplicado', warning });
    }

    const id = userChannels.create({
      creatorSub: req.user.sub,
      creatorName: req.user.name || req.user.username || null,
      creatorUsername: req.user.username || null,
      title, thumbnail: thumbnail || null, adminThumbUrl, adminThumbActive, epgId, category, visibility, sources,
    });
    if (epgId) epg.requestRefresh(); // ingest only stores mapped ids — pull this one in
    events.record({
      level: 'info', type: 'event',
      text: `➕ Canal "${title}" (${visibility === 'public' ? 'público' : 'privado'})`,
      user: userLabel(req.user), channel: title,
    });
    return res.status(201).json({ ok: true, id });
  });

  // GET /channels — the caller's own + the others they can see (admins see all). Public shape.
  router.get('/channels', guards.requireSession, (req, res) => {
    const { own, others } = userChannels.visibleTo(req.user.sub, req.user.role === 'admin');
    res.json({ own: own.map(channels.publicOf), others: others.map(channels.publicOf) });
  });

  // GET /channels/:id — one channel in the public (url-free) shape, for a cold load of the channel
  // page (/watch/[id]) when the catalog isn't cached. Factory channels are public; a private user
  // channel 404s for anyone but its owner or an admin (don't leak its existence). 404 if unknown.
  router.get('/channels/:id', guards.requireSession, (req, res) => {
    const id = req.params.id;
    // Expose raw source urls here (and only here) for the per-source "copy link" button: acestream
    // ids to everyone (public content ids), IPTV/CDN urls to admins only (those leak the origin).
    const urlVisibility = req.user.role === 'admin' ? 'all' : 'ace';
    const factory = catalog.item(id);
    if (factory) return res.json({ channel: channels.publicOf(factory, { urlVisibility }) });
    const uc = userChannels.get(id);
    if (!uc) return res.status(404).json({ error: 'canal no encontrado' });
    if (uc.visibility !== 'public' && uc.creator_sub !== req.user.sub && req.user.role !== 'admin') {
      return res.status(404).json({ error: 'canal no encontrado' });
    }
    return res.json({ channel: channels.publicOf(uc, { urlVisibility }) });
  });

  // Owner-or-admin gate. Returns an http status to send, or null when allowed.
  function denyManage(req) {
    const owner = userChannels.ownerOf(req.params.id);
    if (owner === null) return 404;
    if (owner !== req.user.sub && req.user.role !== 'admin') return 403;
    return null;
  }
  const MANAGE_ERR = { 404: 'canal no encontrado', 403: 'no puedes gestionar este canal' };

  // PATCH /channels/:id — edit. Any subset of { title, thumbnail, category, visibility, sources }
  // plus, admin-only, { adminThumbUrl, adminThumbActive } (miniatura por URL). A non-admin who
  // actually CHANGES the thumbnail deactivates an active admin url — the url stays stored, so an
  // admin can re-activate it later.
  router.patch('/channels/:id', guards.requireSession, async (req, res) => {
    const deny = denyManage(req);
    if (deny) return res.status(deny).json({ error: MANAGE_ERR[deny] });
    const current = userChannels.get(req.params.id);

    const body = req.body || {};
    const patch = {};
    let keptFrom = null; // set when sources change → drives the health realignment after the write
    if (body.title !== undefined) {
      const t = validTitle(body.title, res);
      if (t === null) return undefined;
      patch.title = t;
    }
    if (body.thumbnail !== undefined) {
      const th = String(body.thumbnail == null ? '' : body.thumbnail).trim();
      // An unchanged value is not a thumbnail edit: skip re-validation (legacy http(s) values stay
      // put) and leave an active admin url alone — saving other fields never flips it.
      if (th !== (current.thumbnail || '')) {
        const v = validThumb(th, res);
        if (v === undefined) return undefined;
        patch.thumbnail = v;
        // Re-picking the foto/emoji hides an active admin url (kept in its column, not deleted) —
        // unless this same request states the admin field explicitly (the admin editor always does).
        if (body.adminThumbActive === undefined && current.admin_thumb.active) patch.adminThumbActive = false;
      }
    }
    if (body.adminThumbUrl !== undefined || body.adminThumbActive !== undefined) {
      if (req.user.role !== 'admin') return res.status(403).json({ error: 'solo un admin puede gestionar la miniatura por URL' });
      if (body.adminThumbUrl !== undefined) {
        const { value, error } = normalizeThumbUrl(body.adminThumbUrl);
        if (error) return res.status(400).json({ error });
        patch.adminThumbUrl = value;
      }
      const url = patch.adminThumbUrl !== undefined ? patch.adminThumbUrl : current.admin_thumb.url;
      if (body.adminThumbActive !== undefined) patch.adminThumbActive = !!url && !!body.adminThumbActive;
      else if (!url) patch.adminThumbActive = false; // clearing the url leaves nothing to show
    }
    if (body.epgId !== undefined) {
      if (req.user.role !== 'admin') return res.status(403).json({ error: 'solo un admin puede mapear la guía (EPG)' });
      const v = cleanEpgId(body.epgId);
      // Only a real change counts (the admin editor sends the field on every save) — a
      // changed mapping triggers a coalesced re-ingest below.
      if (v !== (current.epg_id || '')) patch.epgId = v;
    }
    if (body.category !== undefined) patch.category = cleanCategory(body.category);
    if (body.visibility !== undefined) patch.visibility = visibilityOf(body.visibility);
    if (body.sources !== undefined) {
      // Pass the channel's current sources so { keep: oldIdx } items resolve to a url the client never saw.
      const built = await buildSources(body.sources, res, userChannels.sourcesOf(req.params.id));
      if (!built) return undefined;
      patch.sources = built.sources;
      keptFrom = built.keptFrom;
    }

    // Same soft duplicate check on the fields being changed, excluding this channel from the search.
    if (!body.force && (patch.title || patch.sources)) {
      const warning = findDuplicates(patch.title || null, patch.sources || [], req.params.id);
      if (warning) return res.status(409).json({ error: 'duplicado', warning });
    }

    userChannels.update(req.params.id, patch);
    // After the source list is rewritten, follow each kept source's health to its new index and drop
    // the history of replaced/removed ones (keptFrom marks which is which). Order matters: the new
    // sources are already persisted, so the realignment lands on the current layout.
    if (keptFrom) health.remapSourcesHealth(req.params.id, keptFrom);
    if (patch.epgId !== undefined) epg.requestRefresh();
    return res.json({ ok: true });
  });

  // DELETE /channels/:id — remove (sources cascade).
  router.delete('/channels/:id', guards.requireSession, (req, res) => {
    const deny = denyManage(req);
    if (deny) return res.status(deny).json({ error: MANAGE_ERR[deny] });
    userChannels.remove(req.params.id);
    return res.json({ ok: true });
  });

  return router;
};
