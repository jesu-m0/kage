// User-created channels (Phase 7), persisted in SQLite. A normal user can add a channel —
// private (only they see it) or public (everyone with access sees it, published on trust).
// Admins can edit/delete any. Channels are normalized to the SAME internal item shape the
// factory catalog uses ({ id, title, thumbnail, sources:[{type,url,label}] }) plus creator
// attribution and origin:'user', so the rest of the app (stream, favorites, health, reports)
// treats them identically — see the unified `channels` resolver in server.js.

const crypto = require('crypto');

// Random, dot-free id: the stream route splits ":id.m3u8" on the dot, and factory ids never
// start with "u_", so user channels can't collide with the catalog.
function newId() {
  return 'u_' + crypto.randomBytes(9).toString('hex');
}

function createUserChannels({ db }) {
  const getChannelStmt = db.prepare('SELECT * FROM user_channels WHERE id = ?');
  const getSourcesStmt = db.prepare('SELECT type, url, label, language, quality FROM user_channel_sources WHERE channel_id = ? ORDER BY idx');
  const ownStmt = db.prepare('SELECT * FROM user_channels WHERE creator_sub = ? ORDER BY created_at DESC');
  const publicOthersStmt = db.prepare("SELECT * FROM user_channels WHERE creator_sub != ? AND visibility = 'public' ORDER BY created_at DESC");
  const allOthersStmt = db.prepare('SELECT * FROM user_channels WHERE creator_sub != ? ORDER BY created_at DESC');
  const allStmt = db.prepare('SELECT * FROM user_channels ORDER BY created_at DESC');

  const insChannelStmt = db.prepare(`
    INSERT INTO user_channels (id, creator_sub, creator_name, creator_username, title, thumbnail, admin_thumb_url, admin_thumb_active, epg_id, category, visibility, created_at, updated_at)
    VALUES (@id, @creator_sub, @creator_name, @creator_username, @title, @thumbnail, @admin_thumb_url, @admin_thumb_active, @epg_id, @category, @visibility, @now, @now)
  `);
  const insSourceStmt = db.prepare('INSERT INTO user_channel_sources (channel_id, idx, type, url, label, language, quality) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const delSourcesStmt = db.prepare('DELETE FROM user_channel_sources WHERE channel_id = ?');
  const delChannelStmt = db.prepare('DELETE FROM user_channels WHERE id = ?');
  const updMetaStmt = db.prepare('UPDATE user_channels SET title = ?, thumbnail = ?, admin_thumb_url = ?, admin_thumb_active = ?, epg_id = ?, category = ?, visibility = ?, updated_at = ? WHERE id = ?');
  // Duplicate detection (Phase 10): which user channels carry a given source url / title.
  const ownersByUrlStmt = db.prepare('SELECT DISTINCT channel_id FROM user_channel_sources WHERE url = ?');
  const byTitleStmt = db.prepare('SELECT id, title FROM user_channels WHERE lower(trim(title)) = lower(trim(?))');

  // Row + its sources → the internal item shape shared with the factory catalog.
  function hydrate(row) {
    if (!row) return null;
    return {
      id: row.id,
      title: row.title,
      description: '',
      thumbnail: row.thumbnail || '',
      // Admin-pinned external image url; kept even while inactive (see routes/userChannels).
      admin_thumb: { url: row.admin_thumb_url || '', active: !!row.admin_thumb_active },
      epg_id: row.epg_id || null, // XMLTV channel id (Guía); null = sin programación
      category: row.category || null,
      sources: getSourcesStmt.all(row.id).map((s) => ({ type: s.type, url: s.url, label: s.label || null, language: s.language || null, quality: s.quality || null })),
      creator_sub: row.creator_sub,
      creator: { name: row.creator_name || null, username: row.creator_username || null },
      visibility: row.visibility,
      origin: 'user',
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }

  function get(id) {
    return hydrate(getChannelStmt.get(id));
  }
  function has(id) {
    return !!getChannelStmt.get(id);
  }
  function sourcesOf(id) {
    return getSourcesStmt.all(id).map((s) => ({ type: s.type, url: s.url, label: s.label || null, language: s.language || null, quality: s.quality || null }));
  }
  // The raw owner sub (for authz), without hydrating sources.
  function ownerOf(id) {
    const row = getChannelStmt.get(id);
    return row ? row.creator_sub : null;
  }

  const writeSources = db.transaction((channelId, sources) => {
    delSourcesStmt.run(channelId);
    sources.forEach((s, i) => insSourceStmt.run(channelId, i, s.type, s.url, s.label || null, s.language || null, s.quality || null));
  });

  const create = db.transaction(({ creatorSub, creatorName, creatorUsername, title, thumbnail, adminThumbUrl, adminThumbActive, epgId, category, visibility, sources }) => {
    const id = newId();
    insChannelStmt.run({
      id,
      creator_sub: creatorSub,
      creator_name: creatorName || null,
      creator_username: creatorUsername || null,
      title,
      thumbnail: thumbnail || null,
      admin_thumb_url: adminThumbUrl || null,
      admin_thumb_active: adminThumbActive ? 1 : 0,
      epg_id: epgId || null,
      category: category || null,
      visibility: visibility === 'public' ? 'public' : 'private',
      now: Date.now(),
    });
    sources.forEach((s, i) => insSourceStmt.run(id, i, s.type, s.url, s.label || null, s.language || null, s.quality || null));
    return id;
  });

  // Update metadata; if `sources` is provided, replace the whole source list.
  const update = db.transaction((id, { title, thumbnail, adminThumbUrl, adminThumbActive, epgId, category, visibility, sources }) => {
    const row = getChannelStmt.get(id);
    if (!row) return false;
    updMetaStmt.run(
      title !== undefined ? title : row.title,
      thumbnail !== undefined ? (thumbnail || null) : row.thumbnail,
      adminThumbUrl !== undefined ? (adminThumbUrl || null) : row.admin_thumb_url,
      adminThumbActive !== undefined ? (adminThumbActive ? 1 : 0) : row.admin_thumb_active,
      epgId !== undefined ? (epgId || null) : row.epg_id,
      category !== undefined ? (category || null) : row.category,
      visibility !== undefined ? (visibility === 'public' ? 'public' : 'private') : row.visibility,
      Date.now(),
      id
    );
    if (Array.isArray(sources)) writeSources(id, sources);
    return true;
  });

  function remove(id) {
    return delChannelStmt.run(id).changes > 0; // sources cascade
  }

  // Channels visible to a requester: their own (private + public) and others'. A normal user
  // sees others' PUBLIC channels; an admin sees ALL others' channels (incl. private).
  function visibleTo(userSub, isAdmin) {
    return {
      own: ownStmt.all(userSub).map(hydrate),
      others: (isAdmin ? allOthersStmt : publicOthersStmt).all(userSub).map(hydrate),
    };
  }

  function all() {
    return allStmt.all().map(hydrate);
  }

  // Duplicate detection (Phase 10). User channels (id + title) carrying this exact source url.
  function findSourceOwners(url, excludeId) {
    return ownersByUrlStmt.all(url)
      .map((r) => r.channel_id)
      .filter((cid) => cid !== excludeId)
      .map((cid) => { const row = getChannelStmt.get(cid); return row ? { id: row.id, title: row.title } : null; })
      .filter(Boolean);
  }
  // A user channel (id + title) with this title, case-insensitively, or null.
  function findByTitle(title, excludeId) {
    return byTitleStmt.all(title).map((r) => ({ id: r.id, title: r.title })).find((c) => c.id !== excludeId) || null;
  }

  return { get, has, sourcesOf, ownerOf, create, update, remove, visibleTo, all, findSourceOwners, findByTitle };
}

module.exports = { createUserChannels };
