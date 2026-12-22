-- Kage schema (Phase 4). Idempotent: CREATE ... IF NOT EXISTS, safe to run on
-- every boot.

PRAGMA foreign_keys = ON;

-- A user's favorited catalog channel. user_sub is whoever AUTH_MODE says
-- (middleware/session.js): often nobody in a table of ours, so there is nothing to
-- foreign-key to. channel_id is a catalog.json item id; favorites of channels
-- later removed from the catalog are simply skipped when reading (the route
-- hydrates against the live catalog). The composite PK makes (un)favoriting
-- idempotent — POST twice is a no-op, DELETE of a non-favorite is a no-op.
CREATE TABLE IF NOT EXISTS favorites (
  user_sub    TEXT NOT NULL,
  channel_id  TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (user_sub, channel_id)
);

-- List a user's favorites newest-first.
CREATE INDEX IF NOT EXISTS idx_favorites_user ON favorites(user_sub, created_at);

-- Per-source health (Phase 6). Updated PASSIVELY from real playback: every entry-route
-- fetch records an ok/fail outcome here, so channel health is derived with zero admin
-- upkeep. `fail_streak` resets to 0 on any success — a source that works again heals
-- itself. Keyed by (channel_id, source_idx) so each source of a multi-source channel is
-- tracked independently.
CREATE TABLE IF NOT EXISTS source_health (
  channel_id   TEXT NOT NULL,
  source_idx   INTEGER NOT NULL,
  last_ok_at   INTEGER,
  last_fail_at INTEGER,
  fail_streak  INTEGER NOT NULL DEFAULT 0,
  ok_count     INTEGER NOT NULL DEFAULT 0,
  fail_count   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (channel_id, source_idx)
);

-- Archived sources (Phase 10). A source the server (or a user) has given up on: either it
-- failed enough consecutive times to cross ARCHIVE_STREAK (auto, archived_by NULL) or a user
-- hit "No funciona · archivar" (manual, archived_by = their sub). Archived sources are NEVER
-- deleted — they drop out of the active source_order/failover but stay addressable by index so
-- the user can "Probar de nuevo"; a successful play heals them (the row is removed, mirroring
-- how source_health.fail_streak resets). Keyed by (channel_id, source_idx) like source_health,
-- so it overlays factory and user channels alike.
CREATE TABLE IF NOT EXISTS source_archive (
  channel_id  TEXT NOT NULL,
  source_idx  INTEGER NOT NULL,
  archived_at INTEGER NOT NULL,
  archived_by TEXT,
  PRIMARY KEY (channel_id, source_idx)
);

-- Admin labels for the two states a machine can't infer (Phase 6). `label` is 'temp_down'
-- (caído temporal) or 'vpn' (solo-VPN). A label overrides the auto-derived status. A
-- non-null `expires_at` makes it auto-clear (used for temp_down) — read lazily, so an
-- expired label simply stops applying. One label per channel.
CREATE TABLE IF NOT EXISTS channel_labels (
  channel_id  TEXT PRIMARY KEY,
  label       TEXT NOT NULL,
  note        TEXT,
  set_by      TEXT,
  set_at      INTEGER NOT NULL,
  expires_at  INTEGER
);

-- Soft "no me funciona" reports from users (Phase 6). One per user+channel (idempotent),
-- a crowdsourced signal that nudges a channel to 'flaky'. A report is ignored once the
-- channel has played successfully after it (see core/health.js) — so reports self-heal too.
CREATE TABLE IF NOT EXISTS channel_reports (
  user_sub    TEXT NOT NULL,
  channel_id  TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (user_sub, channel_id)
);

CREATE INDEX IF NOT EXISTS idx_reports_channel ON channel_reports(channel_id);

-- Factory catalog channels (catalog-editable). The catalog used to be a static catalog.json baked
-- into the image; now the DB is the source of truth and an admin edits it like a user edits theirs.
-- catalog.json is a one-time SEED: on first boot, if this table is EMPTY, core/catalogStore.js
-- imports its channels (titles, descriptions, categories, ordering and sources) — but NOT the
-- external thumbnail urls (factory channels start thumbnail-less; an admin assigns a photo from the
-- bundled set or an emoji). Ids are the human catalog ids (tdp, la1, 24h…), preserved so favorites,
-- recent, health and reports keep referencing the same channel. `category` is the section name
-- ("Spanish Channels"…); cat_order orders the sections and item_order the channels within one, so
-- GET /catalog can rebuild the grouped, ordered shape with a single query.
CREATE TABLE IF NOT EXISTS catalog_channels (
  id          TEXT PRIMARY KEY,
  title       TEXT NOT NULL,
  description TEXT,
  thumbnail   TEXT,                  -- /path | emoji://… | null  (see core/thumb.js)
  admin_thumb_url    TEXT,           -- admin-pinned external image url (kept even while inactive)
  admin_thumb_active INTEGER NOT NULL DEFAULT 0,  -- 1 → shown instead of `thumbnail`
  epg_id      TEXT,                  -- XMLTV channel id (Guía); null = sin programación
  category    TEXT NOT NULL,
  cat_order   INTEGER NOT NULL DEFAULT 0,
  item_order  INTEGER NOT NULL DEFAULT 0,
  playlist_id  TEXT,                 -- the M3U list it came from (playlists.id); null = added by hand
  playlist_key TEXT,                 -- which channel of that list it is (core/m3u.js)
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

-- Imported M3U lists (core/playlists.js). Their channels are ordinary catalog_channels with a
-- playlist_id: the list keeps their sources up to date, the rest belongs to the admin.
CREATE TABLE IF NOT EXISTS playlists (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  url        TEXT,                       -- null = an uploaded file, which nothing refreshes
  groups     TEXT,                       -- JSON array of the chosen groups; null = all, future ones too
  hidden     TEXT NOT NULL DEFAULT '[]', -- JSON array of the playlist_key an admin deleted: never re-added
  hosts      TEXT NOT NULL DEFAULT '[]', -- JSON array of home-network host:port it may point to
  created_at INTEGER NOT NULL,
  checked_at INTEGER,                    -- last attempt
  ok_at      INTEGER,                    -- last time it was read
  error      TEXT                        -- why the last attempt failed; null = fine
);

CREATE INDEX IF NOT EXISTS idx_catalog_order ON catalog_channels(cat_order, item_order);

-- The sources of a factory channel — same shape as user_channel_sources (type/url/label/lang/
-- quality), so streaming, health and the editor reuse the exact same machinery. Cascade-deleted.
CREATE TABLE IF NOT EXISTS catalog_channel_sources (
  channel_id TEXT NOT NULL,
  idx        INTEGER NOT NULL,
  type       TEXT NOT NULL,
  url        TEXT NOT NULL,
  label      TEXT,
  language   TEXT,
  quality    TEXT,
  PRIMARY KEY (channel_id, idx),
  FOREIGN KEY (channel_id) REFERENCES catalog_channels(id) ON DELETE CASCADE
);

-- User-created channels (Phase 7). A user can add their own channel, private (only they see
-- it) or public (everyone with access sees it — published on trust, no approval). The
-- creator's name/@username are denormalized here so the public shape needs no user lookup at
-- read time (attribution shows "@user"; factory channels show "@system" — see core/catalog.js).
-- creator_sub is the user's `sub`; admins can edit/delete any channel. Ids are random and
-- dot-free (the stream route splits ":id.m3u8" on the dot), so they never collide with the
-- factory catalog.
CREATE TABLE IF NOT EXISTS user_channels (
  id               TEXT PRIMARY KEY,
  creator_sub      TEXT NOT NULL,
  creator_name     TEXT,
  creator_username TEXT,
  title            TEXT NOT NULL,
  thumbnail        TEXT,
  admin_thumb_url    TEXT,           -- admin-pinned external image url (kept even while inactive)
  admin_thumb_active INTEGER NOT NULL DEFAULT 0,  -- 1 → shown instead of `thumbnail`
  epg_id           TEXT,             -- XMLTV channel id (Guía); null = sin programación
  category         TEXT,
  visibility       TEXT NOT NULL DEFAULT 'private',
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_user_channels_creator ON user_channels(creator_sub);
CREATE INDEX IF NOT EXISTS idx_user_channels_visibility ON user_channels(visibility);

-- The sources of a user channel — same shape as a factory channel's sources (type/url/label),
-- so playback reuses the exact same /stream/:id.m3u8?src=N machinery. Deleted with the channel.
CREATE TABLE IF NOT EXISTS user_channel_sources (
  channel_id TEXT NOT NULL,
  idx        INTEGER NOT NULL,
  type       TEXT NOT NULL,
  url        TEXT NOT NULL,
  label      TEXT,
  quality    TEXT,
  PRIMARY KEY (channel_id, idx),
  FOREIGN KEY (channel_id) REFERENCES user_channels(id) ON DELETE CASCADE
);

-- Daily usage counters (Phase 8). Aggregated, persisted so they survive restarts (unlike the
-- in-memory event ring). metric is 'plays' | 'errors' | 'limit' | 'peak'; channel_id is '' for
-- the global tally and a channel id for per-channel play counts (→ "top canales"). 'peak' keeps
-- the day's max concurrent sessions. Keyed by day (UTC YYYY-MM-DD) so old days stay queryable.
CREATE TABLE IF NOT EXISTS daily_counters (
  day        TEXT NOT NULL,
  metric     TEXT NOT NULL,
  channel_id TEXT NOT NULL DEFAULT '',
  count      INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, metric, channel_id)
);

-- Distinct users active each day (Phase 8), for the "usuarios hoy" metric. Idempotent per day.
CREATE TABLE IF NOT EXISTS daily_active_users (
  day      TEXT NOT NULL,
  user_sub TEXT NOT NULL,
  PRIMARY KEY (day, user_sub)
);

-- "Seguir viendo / recientes" (Phase 9): the last channels a user watched, newest-first, with
-- when. One row per user+channel (re-watching updates watched_at); pruned to the most recent few
-- per user. Hydrated against the live channel set on read, so removed channels drop out.
CREATE TABLE IF NOT EXISTS recent (
  user_sub   TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  watched_at INTEGER NOT NULL,
  PRIMARY KEY (user_sub, channel_id)
);

CREATE INDEX IF NOT EXISTS idx_recent_user ON recent(user_sub, watched_at);

-- Guía (EPG). Programmes ingested from external XMLTV feeds (core/epg.js). Keyed by the
-- XMLTV channel id — NOT the kage channel id — so several kage channels can share one feed
-- channel. Only programmes of currently-mapped epg ids are stored, within a rolling window
-- (past ~12h → next ~48h), so the table stays tiny; each ingest replaces a channel's rows
-- wholesale (shifted schedules never leave stale overlaps). The (epg_channel_id, start_ms)
-- PK is the index the now/next query walks.
CREATE TABLE IF NOT EXISTS epg_programs (
  epg_channel_id TEXT NOT NULL,
  start_ms       INTEGER NOT NULL,
  stop_ms        INTEGER NOT NULL,
  title          TEXT NOT NULL,
  description    TEXT,
  PRIMARY KEY (epg_channel_id, start_ms)
);

-- Prune support: DELETE ... WHERE stop_ms < cutoff on every ingest.
CREATE INDEX IF NOT EXISTS idx_epg_programs_stop ON epg_programs(stop_ms);

-- Every channel seen in the feeds' <channel> elements on the last ingest — the admin's
-- mapping picker. Persisted (not in-memory) so the picker works right after a restart,
-- before the next ingest; last_seen_at lets the admin spot ids that dropped out of the feed.
CREATE TABLE IF NOT EXISTS epg_channels (
  epg_id       TEXT PRIMARY KEY,
  display_name TEXT,
  icon         TEXT,
  feed         TEXT,
  last_seen_at INTEGER NOT NULL
);

-- Programas señalados para el hero de la Guía. Per-user like favorites (anyone pins
-- tonight's film without stepping on the rest of the house) and keyed by the KAGE
-- channel id — the hero must open a playable channel, and several kage channels can share
-- one epg feed id. title/stop_ms are denormalized from epg_programs at mark time so the
-- mark stays renderable even if a re-ingest shifts the schedule; rows are pruned once
-- stop_ms passes (a mark never outlives its programme) and capped per user like recent.
CREATE TABLE IF NOT EXISTS hero_marks (
  user_sub   TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  start_ms   INTEGER NOT NULL,
  stop_ms    INTEGER NOT NULL,
  title      TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  kind       TEXT NOT NULL DEFAULT 'prog', -- 'prog' (programme from the Guía) | 'day' (channel, rest of the TV day)
  PRIMARY KEY (user_sub, channel_id, start_ms)
);

-- Kage's VPN (the global switch in the navbar). A single row: what SOMEONE chose — `mode`
-- 'direct' or 'vpn' + the country (gluetun's name, e.g. 'France') — and who/when. What is
-- actually happening (tunnel connecting/up, exit IP, fallen back to direct) is live state in
-- core/vpn.js and is NOT stored: on boot kage-api re-applies this row to gluetun. `country`
-- is kept when going back to direct, so "Activar VPN" reuses the last country.
CREATE TABLE IF NOT EXISTS vpn_state (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  mode        TEXT NOT NULL DEFAULT 'direct',
  country     TEXT,
  changed_by  TEXT,
  changed_at  INTEGER
);

-- Comprobador de fuentes (core/prober.js). A background loop inside kage-api opens every source
-- on its own and keeps the LAST result here, so the app can tell "this link worked 20 min ago"
-- from "nobody has tried it". Deliberately separate from source_health (what real playback saw):
-- a robot that fails a once-a-week channel all week must not badge it down. Keyed by the source
-- URL (not by channel+index), so a source keeps its result when it's reordered or shared by two
-- channels; rows of urls no channel uses any more are pruned by the prober itself.
-- One row PER ROUTE ('direct' | 'vpn'): the same link can work only one way — the ISP blocks
-- it, or the broadcaster refuses the VPN's foreign exit — and the app shows both ("Sin VPN" /
-- "Con VPN"). `country` is the VPN exit country the 'vpn' row was taken with (null for
-- 'direct'); a new country makes it due again and starts its history over.
-- `last_ok_at` survives later failures ("funcionó hace 3 días"); `first_at` is the first check
-- on this route/country, so "no ha funcionado en 10 días" holds for a link that never worked.
-- Since 2026-12-17 the prober DOES archive (source_archive, archived_by 'kage:comprobador') a
-- source that hasn't worked for PROBE_ARCHIVE_AFTER_MS on any route nor for a viewer, and
-- un-archives it the first time it works — see core/prober.js.
CREATE TABLE IF NOT EXISTS source_probe (
  url        TEXT NOT NULL,
  route      TEXT NOT NULL,
  checked_at INTEGER NOT NULL,
  ok         INTEGER NOT NULL,
  last_ok_at INTEGER,
  peers      INTEGER,
  ms         INTEGER,
  country    TEXT,
  first_at   INTEGER,
  PRIMARY KEY (url, route)
);

-- Kage's own accounts (AUTH_MODE=local, core/localUsers.js). Empty in the other modes, where the
-- identity comes from outside. `username` is stored in lowercase. Everything else a user owns is
-- keyed by user_sub = 'local:<id>'.
CREATE TABLE IF NOT EXISTS local_users (
  id            TEXT PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE,
  name          TEXT,
  role          TEXT NOT NULL,            -- 'admin' | 'user'
  password_hash TEXT NOT NULL,            -- scrypt$N$r$p$salt$key
  created_at    INTEGER NOT NULL
);

-- One row per signed-in browser or TV. Only the hash of the cookie's token is stored.
CREATE TABLE IF NOT EXISTS local_sessions (
  token_hash   TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES local_users(id) ON DELETE CASCADE,
  label        TEXT,
  created_at   INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_local_sessions_user ON local_sessions(user_id);

-- What an admin set from Ajustes (core/settings.js). `value` is JSON.
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
