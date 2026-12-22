// Admin CRUD for the factory catalog (catalog-editable). The catalog now lives in SQLite
// (core/catalogStore.js) and an admin manages it here — gated to hub role `admin`, like the rest of
// the admin panel. It deliberately mirrors the user-channel routes (same source validation, same
// soft duplicate check, same health realignment on a source edit) but for factory channels: there
// is no per-user owner (admin-only), channels are inherently public, and they carry a `category`
// (the section name) + an optional `description`. The front reuses the very same ChannelEditor.

const express = require('express');
const { createSourceValidator } = require('../core/sourceValidation');
const { validThumb, normalizeThumbUrl } = require('../core/thumb');

const MAX_TITLE = 80;
const MAX_CATEGORY = 60;
const MAX_DESC = 500;

module.exports = function adminCatalogRoutes({ config, guards, catalog, userChannels, health, events, epg, playlists }) {
  const router = express.Router();
  // Same anti-SSRF source validation the user-channel routes use.
  const { buildSources } = createSourceValidator({ config });

  const userLabel = (u) => (u && (u.name || u.username || u.email)) || 'admin';
  // XMLTV channel id (Guía). Free text — validated against nothing (the feed list changes);
  // an id the feed doesn't carry simply yields "Sin programación". Empty clears the mapping.
  const cleanEpgId = (raw) => String(raw == null ? '' : raw).trim().slice(0, 120);

  function validTitle(raw, res) {
    const t = String(raw || '').trim();
    if (!t) { res.status(400).json({ error: 'ponle un nombre al canal' }); return null; }
    if (t.length > MAX_TITLE) { res.status(400).json({ error: 'el nombre es demasiado largo' }); return null; }
    return t;
  }
  // The catalog category is the SECTION name (free text — admins may reuse an existing section or
  // start a new one), unlike user channels' fixed tag set. Required and length-capped.
  function validCategory(raw, res) {
    const c = String(raw || '').trim();
    if (!c) { res.status(400).json({ error: 'elige una categoría' }); return null; }
    if (c.length > MAX_CATEGORY) { res.status(400).json({ error: 'la categoría es demasiado larga' }); return null; }
    return c;
  }
  const cleanDesc = (raw) => { const d = String(raw || '').trim().slice(0, MAX_DESC); return d || null; };

  // Soft duplicate detection (Phase 10), spanning the factory catalog AND user channels — names the
  // channel that already carries a same title / identical source url (never the url itself).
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

  // GET /admin/catalog/categories — the section names in display order, for the editor's picker.
  router.get('/admin/catalog/categories', guards.requireAdmin, (req, res) => {
    res.json({ categories: catalog.categories() });
  });

  // POST /admin/catalog — create a factory channel. { title, category, description?, thumbnail?,
  // adminThumbUrl?, adminThumbActive?, sources: [{url, language?, quality?}], force? }
  router.post('/admin/catalog', guards.requireAdmin, async (req, res) => {
    const body = req.body || {};
    const title = validTitle(body.title, res); if (title === null) return undefined;
    const category = validCategory(body.category, res); if (category === null) return undefined;
    const thumbnail = validThumb(body.thumbnail, res);
    if (thumbnail === undefined && body.thumbnail) return undefined;
    // Miniatura por URL — the whole route is admin-gated, so just validate.
    let adminThumbUrl = '';
    if (body.adminThumbUrl !== undefined) {
      const { value, error } = normalizeThumbUrl(body.adminThumbUrl);
      if (error) return res.status(400).json({ error });
      adminThumbUrl = value;
    }
    const adminThumbActive = !!adminThumbUrl && (body.adminThumbActive === undefined ? true : !!body.adminThumbActive);
    const epgId = cleanEpgId(body.epgId);
    const description = cleanDesc(body.description);

    const built = await buildSources(body.sources, res);
    if (!built) return undefined;
    const { sources } = built;

    if (!body.force) {
      const warning = findDuplicates(title, sources, null);
      if (warning) return res.status(409).json({ error: 'duplicado', warning });
    }

    const id = catalog.create({ title, description, thumbnail: thumbnail || null, adminThumbUrl, adminThumbActive, epgId, category, sources });
    if (epgId) epg.requestRefresh(); // ingest only stores mapped ids — pull this one in
    events.record({ level: 'info', type: 'event', text: `➕ Catálogo: "${title}" (${category})`, user: userLabel(req.user), channel: title });
    return res.status(201).json({ ok: true, id });
  });

  // PATCH /admin/catalog/:id — edit any subset of { title, category, description, thumbnail,
  // adminThumbUrl, adminThumbActive, sources }.
  router.patch('/admin/catalog/:id', guards.requireAdmin, async (req, res) => {
    const id = req.params.id;
    const current = catalog.item(id);
    if (!current) return res.status(404).json({ error: 'canal no encontrado' });

    const body = req.body || {};
    const patch = {};
    let keptFrom = null; // set when sources change → drives the health realignment after the write
    if (body.title !== undefined) { const t = validTitle(body.title, res); if (t === null) return undefined; patch.title = t; }
    if (body.category !== undefined) { const c = validCategory(body.category, res); if (c === null) return undefined; patch.category = c; }
    if (body.description !== undefined) patch.description = cleanDesc(body.description);
    if (body.thumbnail !== undefined) {
      const th = String(body.thumbnail == null ? '' : body.thumbnail).trim();
      // Same escape hatch as the user routes: an unchanged value skips re-validation, so legacy
      // http(s) thumbnails survive edits that don't touch the miniatura.
      if (th !== (current.thumbnail || '')) {
        const v = validThumb(th, res);
        if (v === undefined) return undefined;
        patch.thumbnail = v;
        if (body.adminThumbActive === undefined && current.admin_thumb.active) patch.adminThumbActive = false;
      }
    }
    if (body.adminThumbUrl !== undefined) {
      const { value, error } = normalizeThumbUrl(body.adminThumbUrl);
      if (error) return res.status(400).json({ error });
      patch.adminThumbUrl = value;
    }
    if (body.adminThumbUrl !== undefined || body.adminThumbActive !== undefined) {
      const url = patch.adminThumbUrl !== undefined ? patch.adminThumbUrl : current.admin_thumb.url;
      if (body.adminThumbActive !== undefined) patch.adminThumbActive = !!url && !!body.adminThumbActive;
      else if (!url) patch.adminThumbActive = false; // clearing the url leaves nothing to show
    }
    if (body.epgId !== undefined) {
      const v = cleanEpgId(body.epgId);
      // Only a real change counts (the editor sends the field on every save) — a changed
      // mapping triggers a coalesced re-ingest below.
      if (v !== (current.epg_id || '')) patch.epgId = v;
    }
    if (body.sources !== undefined) {
      // Pass current sources so { keep: oldIdx } items resolve to a url the client never saw.
      const built = await buildSources(body.sources, res, catalog.sourcesOf(id));
      if (!built) return undefined;
      patch.sources = built.sources;
      keptFrom = built.keptFrom;
    }

    if (!body.force && (patch.title || patch.sources)) {
      const warning = findDuplicates(patch.title || null, patch.sources || [], id);
      if (warning) return res.status(409).json({ error: 'duplicado', warning });
    }

    catalog.update(id, patch);
    // Follow each kept source's health to its new index; drop the history of replaced/removed ones.
    if (keptFrom) health.remapSourcesHealth(id, keptFrom);
    if (patch.epgId !== undefined) epg.requestRefresh();
    return res.json({ ok: true });
  });

  // DELETE /admin/catalog/:id — remove (sources cascade). Favorites/recent of it drop out on read.
  router.delete('/admin/catalog/:id', guards.requireAdmin, (req, res) => {
    const id = req.params.id;
    const it = catalog.item(id);
    if (!it) return res.status(404).json({ error: 'canal no encontrado' });
    catalog.remove(id);
    if (it.playlist) playlists.hide(it.playlist); // or its list would bring it back tomorrow
    events.record({ level: 'warn', type: 'event', text: `🗑️ Catálogo: borrado "${it.title}"`, user: userLabel(req.user), channel: it.title });
    return res.json({ ok: true });
  });

  return router;
};
