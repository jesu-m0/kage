// Channel-model helpers shared by the DB-backed catalog store (core/catalogStore.js), the user
// channels store (core/userChannels.js) and the health layer (core/health.js). The catalog itself
// is no longer a static file loaded here — it lives in SQLite now (catalog.json is just a one-time
// seed; see core/catalogStore.js). This module keeps only the PURE shape helpers:
//   - normalizeItem: a raw entry → the internal v2 item shape (always a `sources[]` array)
//   - publicChannel: the internal item → the url-free "public" shape sent to the frontend
//
// Channel model v2 (Phase 5): a channel has MANY `sources` (each { type, url, label }) instead of
// a single stream_type/stream_url. Older single-source entries are normalized to a one-element
// `sources` array, so a hand-written seed in the old shape keeps working.

// Factory channels have no human author; they're attributed to @system in the UI.
const SYSTEM_CREATOR = { name: 'Kage', username: 'system' };

// Normalize one raw catalog entry to the internal v2 shape (always `sources[]`).
function normalizeItem(it) {
  const base = {
    id: it.id,
    title: it.title,
    description: it.description || '',
    thumbnail: it.thumbnail || '',
    category: it.category || null,
  };
  if (Array.isArray(it.sources) && it.sources.length) {
    base.sources = it.sources.map((s) => ({
      type: s.type,
      url: s.url,
      label: s.label || null,
      language: s.language || null,
      // Declared quality hint ("1080p" | "720p" | "SD" …) for same-channel sources that differ in
      // resolution. Orientative only — the player reports the REAL playing height in live metrics;
      // null means unknown/adaptive.
      quality: s.quality || null,
    }));
  } else {
    // Retro-compat: old single-source shape.
    base.sources = [{ type: it.stream_type, url: it.stream_url, label: null, language: null, quality: null }];
  }
  return base;
}

// The "public" shape sent to the frontend: NO raw urls (origins stay server-side),
// plus source count, creator attribution and health. `opts` lets callers override
// the defaults — user channels pass their own creator/origin (Phase 7) and the
// health layer passes a real status (Phase 6). `sources` may be pre-ordered by the
// caller (health-ranked); its order matches the index the player requests as ?src=N.
function publicChannel(item, opts = {}) {
  const sources = item.sources;
  // Per-source health (Phase 10), index-aligned with the declared sources, merged in by the health
  // layer so the channel page can show each source's state, fail streak, archive flag and last try.
  const sh = opts.sources_health || [];
  // Origins are normally hidden (the proxy exists to keep them server-side). `urlVisibility` opts
  // a single endpoint (GET /channels/:id) into exposing the raw source url for the "copy link"
  // button: 'ace' = acestream ids only (public content ids, low risk; everyone), 'all' = also IPTV
  // urls (leaks the CDN origin → admin only). Default 'none' keeps every other caller url-free.
  const urlVis = opts.urlVisibility || 'none';
  const showUrl = (type) => urlVis === 'all' || (urlVis === 'ace' && type === 'acestream');
  // Admin-pinned thumbnail url (admin_thumb): when set AND active, it is what everyone sees, so
  // `thumbnail` — the only field display surfaces read — carries it. The user-picked foto/emoji
  // survives as `thumbnail_base` and the { url, active } pair rides as `admin_thumb`, both for the
  // editor. Channels without an admin url keep the lean shape (no extra fields).
  const adminThumb = item.admin_thumb && item.admin_thumb.url ? item.admin_thumb : null;
  return {
    id: item.id,
    title: item.title,
    description: item.description || '',
    thumbnail: adminThumb && adminThumb.active ? adminThumb.url : (item.thumbnail || ''),
    ...(adminThumb ? { thumbnail_base: item.thumbnail || '', admin_thumb: { url: adminThumb.url, active: !!adminThumb.active } } : {}),
    // XMLTV mapping (Guía). Harmless to expose (it's a public guide id, not a url); the
    // editor prefills from it and the UI can tell "mapped but feed empty" from "unmapped".
    epg_id: item.epg_id || null,
    category: item.category || null,
    sources: sources.map((s, i) => ({
      type: s.type,
      label: s.label || null,
      language: s.language || null,
      quality: s.quality || null,
      ...(showUrl(s.type) ? { url: s.url } : {}),
      state: sh[i] ? sh[i].state : 'ok',
      fail_streak: sh[i] ? sh[i].fail_streak : 0,
      archived: sh[i] ? sh[i].archived : false,
      archived_auto: sh[i] ? sh[i].archived_auto : false,
      ...(sh[i] && sh[i].archived ? { archived_at: sh[i].archived_at, archived_by_prober: !!sh[i].archived_by_prober } : {}),
      last_attempt_at: sh[i] ? sh[i].last_attempt_at : null,
      probe: sh[i] ? sh[i].probe : null,
      probe_alt: sh[i] ? sh[i].probe_alt : null,
      ...(sh[i] && sh[i].probe_pending ? { probe_pending: sh[i].probe_pending } : {}),
    })),
    source_count: sources.length,
    // Declared-index play order, health-ranked by the caller (the player walks this,
    // requesting ?src=<order[step]>). Defaults to declared order.
    source_order: opts.source_order || sources.map((_, i) => i),
    creator: opts.creator || SYSTEM_CREATOR,
    health: opts.health || { status: 'ok' },
    // The prober's summary for the cards ({ alive, checked, total, checked_at, route, alt_alive,
    // alt_route } or null) — see core/health.js probeSummary.
    probe: opts.probe || null,
    origin: opts.origin || 'system',
    visibility: item.visibility || 'public', // factory channels are inherently public
    // The M3U list that keeps its sources up to date (core/playlists.js), for the editor.
    ...(item.playlist ? { playlist: { id: item.playlist.id, name: item.playlist.name } } : {}),
  };
}

module.exports = { normalizeItem, publicChannel, SYSTEM_CREATOR };
