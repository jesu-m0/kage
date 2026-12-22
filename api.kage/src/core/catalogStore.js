// The factory channel catalog, persisted in SQLite (catalog-editable). It replaces the old
// in-memory loadCatalog(): the DB is now the source of truth and an admin edits it through
// routes/adminCatalog.js. catalog.json is a ONE-TIME SEED — on first boot, if catalog_channels is
// empty, its channels are imported (titles, descriptions, categories, ordering and sources) but
// NOT their external thumbnail urls (factory channels start thumbnail-less; an admin assigns a
// photo from the bundled set, or an emoji). Ids are preserved (tdp, la1, 24h…) so favorites,
// recent, health and reports keep pointing at the same channel.
//
// It exposes the SAME read interface loadCatalog() did (get / item / has / sourcesOf /
// findSourceOwners / findByTitle / publicChannel / SYSTEM_CREATOR), so the unified resolver in
// server.js and every route keep working unchanged — plus management ops (create/update/remove/
// categories) for the admin routes.

const fs = require('fs');
const crypto = require('crypto');
const { normalizeItem, publicChannel, SYSTEM_CREATOR } = require('./catalog');

// Admin-created catalog channels get a random, dot-free id prefixed `c_` (the stream route splits
// ":id.m3u8" on the dot; `u_` is taken by user channels; seeded ids are the human catalog ones).
function newId() {
  return 'c_' + crypto.randomBytes(7).toString('hex');
}

function createCatalogStore({ db, seedPath }) {
  const CHANNEL = 'SELECT c.*, p.name AS playlist_name FROM catalog_channels c LEFT JOIN playlists p ON p.id = c.playlist_id';
  const getChannelStmt = db.prepare(`${CHANNEL} WHERE c.id = ?`);
  const ofPlaylistStmt = db.prepare(`${CHANNEL} WHERE c.playlist_id = ?`);
  const setKeyStmt = db.prepare('UPDATE catalog_channels SET playlist_key = ? WHERE id = ?');
  const getSourcesStmt = db.prepare('SELECT type, url, label, language, quality FROM catalog_channel_sources WHERE channel_id = ? ORDER BY idx');
  const allChannelsStmt = db.prepare(`${CHANNEL} ORDER BY c.cat_order, c.item_order, c.rowid`);
  const countStmt = db.prepare('SELECT COUNT(*) AS c FROM catalog_channels');
  const ownersByUrlStmt = db.prepare('SELECT DISTINCT channel_id FROM catalog_channel_sources WHERE url = ?');
  const byTitleStmt = db.prepare('SELECT id, title FROM catalog_channels WHERE lower(trim(title)) = lower(trim(?))');
  const catOrderStmt = db.prepare('SELECT cat_order FROM catalog_channels WHERE category = ? ORDER BY cat_order LIMIT 1');
  const maxCatOrderStmt = db.prepare('SELECT MAX(cat_order) AS m FROM catalog_channels');
  const maxItemOrderStmt = db.prepare('SELECT MAX(item_order) AS m FROM catalog_channels WHERE category = ?');
  const distinctCatsStmt = db.prepare('SELECT category, MIN(cat_order) AS o FROM catalog_channels GROUP BY category ORDER BY o, category');

  const insChannelStmt = db.prepare(`
    INSERT INTO catalog_channels (id, title, description, thumbnail, admin_thumb_url, admin_thumb_active, epg_id, category, cat_order, item_order, playlist_id, playlist_key, created_at, updated_at)
    VALUES (@id, @title, @description, @thumbnail, @admin_thumb_url, @admin_thumb_active, @epg_id, @category, @cat_order, @item_order, @playlist_id, @playlist_key, @now, @now)
  `);
  const insSourceStmt = db.prepare('INSERT INTO catalog_channel_sources (channel_id, idx, type, url, label, language, quality) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const delSourcesStmt = db.prepare('DELETE FROM catalog_channel_sources WHERE channel_id = ?');
  const delChannelStmt = db.prepare('DELETE FROM catalog_channels WHERE id = ?');
  const updMetaStmt = db.prepare('UPDATE catalog_channels SET title = ?, description = ?, thumbnail = ?, admin_thumb_url = ?, admin_thumb_active = ?, epg_id = ?, category = ?, cat_order = ?, item_order = ?, updated_at = ? WHERE id = ?');

  // Row + its sources → the internal v2 item shape (same as the catalog used to hand out), with
  // origin 'system' so the resolver/publicOf attributes it to @system.
  function hydrate(row) {
    if (!row) return null;
    return {
      id: row.id,
      title: row.title,
      description: row.description || '',
      thumbnail: row.thumbnail || '',
      // Admin-pinned external image url; kept even while inactive (see routes/adminCatalog).
      admin_thumb: { url: row.admin_thumb_url || '', active: !!row.admin_thumb_active },
      epg_id: row.epg_id || null, // XMLTV channel id (Guía); null = sin programación
      category: row.category || null,
      playlist: row.playlist_id ? { id: row.playlist_id, key: row.playlist_key, name: row.playlist_name } : null,
      sources: getSourcesStmt.all(row.id).map((s) => ({ type: s.type, url: s.url, label: s.label || null, language: s.language || null, quality: s.quality || null })),
      origin: 'system',
    };
  }

  // The category's existing display order (so a channel moved into it lands in the right section),
  // or a fresh order at the end for a brand-new category name. item_order appends to the category.
  function catOrderFor(category) {
    const hit = catOrderStmt.get(category);
    if (hit) return hit.cat_order;
    const m = maxCatOrderStmt.get().m;
    return m == null ? 0 : m + 1;
  }
  function nextItemOrder(category) {
    const m = maxItemOrderStmt.get(category).m;
    return m == null ? 0 : m + 1;
  }

  const writeSources = db.transaction((channelId, sources) => {
    delSourcesStmt.run(channelId);
    sources.forEach((s, i) => insSourceStmt.run(channelId, i, s.type, s.url, s.label || null, s.language || null, s.quality || null));
  });

  // ---- one-time seed from catalog.json (only when the table is empty) ----
  const seed = db.transaction((raw) => {
    const now = Date.now();
    (raw.categories || []).forEach((cat, ci) => {
      (cat.items || []).forEach((rawItem, ii) => {
        const it = normalizeItem({ ...rawItem, category: cat.name });
        insChannelStmt.run({
          id: it.id, title: it.title, description: it.description || null,
          thumbnail: null, // external photo urls are intentionally NOT imported
          admin_thumb_url: null, admin_thumb_active: 0, epg_id: null,
          category: cat.name, cat_order: ci, item_order: ii, playlist_id: null, playlist_key: null, now,
        });
        it.sources.forEach((s, i) => insSourceStmt.run(it.id, i, s.type, s.url, s.label || null, s.language || null, s.quality || null));
      });
    });
  });
  function seedIfEmpty() {
    if (countStmt.get().c > 0) return;
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(seedPath, 'utf8'));
    } catch (e) {
      console.error('[kage] catalog seed: could not read', seedPath, '-', e.message);
      return;
    }
    seed(raw);
    const n = countStmt.get().c;
    console.log(`[kage] catalog seeded from ${seedPath} — ${n} channels (thumbnails dropped; assign from the app set)`);
  }
  seedIfEmpty();

  // ---- read interface (drop-in for the old loadCatalog return) ----
  function get() {
    const cats = [];
    const byName = new Map();
    for (const row of allChannelsStmt.all()) {
      const name = row.category || 'Otros';
      let bucket = byName.get(name);
      if (!bucket) { bucket = { name, items: [] }; byName.set(name, bucket); cats.push(bucket); }
      bucket.items.push(hydrate(row));
    }
    return { version: 2, updated_at: null, categories: cats };
  }
  const item = (id) => hydrate(getChannelStmt.get(id));
  const has = (id) => !!getChannelStmt.get(id);
  const sourcesOf = (id) => getSourcesStmt.all(id).map((s) => ({ type: s.type, url: s.url, label: s.label || null, language: s.language || null, quality: s.quality || null }));

  // Duplicate detection (Phase 10): factory channels (id + title) carrying a source url / a title.
  function findSourceOwners(url, excludeId) {
    return ownersByUrlStmt.all(url)
      .map((r) => r.channel_id)
      .filter((cid) => cid !== excludeId)
      .map((cid) => { const row = getChannelStmt.get(cid); return row ? { id: row.id, title: row.title } : null; })
      .filter(Boolean);
  }
  function findByTitle(title, excludeId) {
    return byTitleStmt.all(title).map((r) => ({ id: r.id, title: r.title })).find((c) => c.id !== excludeId) || null;
  }

  // ---- management ops (admin) ----
  // `id` and `playlist` ({ id, key }) are only given for the channels of an M3U list.
  const create = db.transaction(({ id = newId(), title, description, thumbnail, adminThumbUrl, adminThumbActive, epgId, category, sources, playlist = null }) => {
    insChannelStmt.run({
      id, title, description: description || null, thumbnail: thumbnail || null,
      admin_thumb_url: adminThumbUrl || null, admin_thumb_active: adminThumbActive ? 1 : 0,
      epg_id: epgId || null,
      category, cat_order: catOrderFor(category), item_order: nextItemOrder(category),
      playlist_id: playlist ? playlist.id : null, playlist_key: playlist ? playlist.key : null, now: Date.now(),
    });
    sources.forEach((s, i) => insSourceStmt.run(id, i, s.type, s.url, s.label || null, s.language || null, s.quality || null));
    return id;
  });

  // Update any subset of { title, description, thumbnail, adminThumbUrl, adminThumbActive,
  // category, sources }. Changing category
  // re-homes the channel (its cat_order/item_order follow the new section, appended). Returns false
  // if the id is unknown.
  const update = db.transaction((id, patch) => {
    const row = getChannelStmt.get(id);
    if (!row) return false;
    const nextCategory = patch.category !== undefined ? patch.category : row.category;
    const categoryChanged = patch.category !== undefined && patch.category !== row.category;
    updMetaStmt.run(
      patch.title !== undefined ? patch.title : row.title,
      patch.description !== undefined ? (patch.description || null) : row.description,
      patch.thumbnail !== undefined ? (patch.thumbnail || null) : row.thumbnail,
      patch.adminThumbUrl !== undefined ? (patch.adminThumbUrl || null) : row.admin_thumb_url,
      patch.adminThumbActive !== undefined ? (patch.adminThumbActive ? 1 : 0) : row.admin_thumb_active,
      patch.epgId !== undefined ? (patch.epgId || null) : row.epg_id,
      nextCategory,
      categoryChanged ? catOrderFor(nextCategory) : row.cat_order,
      categoryChanged ? nextItemOrder(nextCategory) : row.item_order,
      Date.now(),
      id
    );
    if (Array.isArray(patch.sources)) writeSources(id, patch.sources);
    return true;
  });

  function remove(id) {
    return delChannelStmt.run(id).changes > 0; // sources cascade
  }

  // The channels of an M3U list (core/playlists.js), and giving one another key (group renamed).
  const ofPlaylist = (playlistId) => ofPlaylistStmt.all(playlistId).map(hydrate);
  const setPlaylistKey = (id, key) => { setKeyStmt.run(key, id); };

  // The distinct category (section) names in display order — for the editor's category picker.
  function categories() {
    return distinctCatsStmt.all().map((r) => r.category);
  }

  return {
    get, item, has, sourcesOf, findSourceOwners, findByTitle,
    create, update, remove, categories, ofPlaylist, setPlaylistKey,
    publicChannel, SYSTEM_CREATOR,
  };
}

module.exports = { createCatalogStore };
