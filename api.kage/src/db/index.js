// SQLite connection (Phase 4 — favorites). One file on a Docker volume —
// transparent and easy to inspect with `sqlite3 kage.db`. WAL mode +
// synchronous=NORMAL is the standard durable-but-fast setting for a
// single-process server.

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

function openDb(dbFile) {
  fs.mkdirSync(path.dirname(dbFile), { recursive: true });

  const db = new Database(dbFile);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');

  dropOutdatedCaches(db);

  // Apply the schema (idempotent — every statement is IF NOT EXISTS).
  const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  db.exec(schema);

  migrate(db);

  return db;
}

// Tables that are only a cache of something the server recomputes on its own can change shape by
// being dropped and recreated by the schema, instead of a careful migration. source_probe's first
// version (2026-10-14, one row per url) had no `country`; the prober refills it within the hour.
function dropOutdatedCaches(db) {
  const cols = db.prepare('PRAGMA table_info(source_probe)').all();
  if (cols.length && !cols.some((c) => c.name === 'country')) db.exec('DROP TABLE source_probe');
}

// Idempotent column additions for tables that already shipped (CREATE IF NOT EXISTS won't add
// a column to an existing table). Each ALTER is guarded by checking the live columns first, so
// it's safe to run on every boot. SQLite's ADD COLUMN is cheap (no table rewrite).
function migrate(db) {
  const hasColumn = (table, col) =>
    db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col);

  // Phase 10: optional per-source language (ISO code, e.g. 'es'). Null = unspecified.
  if (!hasColumn('user_channel_sources', 'language')) {
    db.exec('ALTER TABLE user_channel_sources ADD COLUMN language TEXT');
  }

  // Crear-canal redesign: an optional descriptive category for the channel ("Deportes"…) and an
  // optional declared quality per source ("1080p"…). Both null on existing rows; safe to add.
  if (!hasColumn('user_channels', 'category')) {
    db.exec('ALTER TABLE user_channels ADD COLUMN category TEXT');
  }
  if (!hasColumn('user_channel_sources', 'quality')) {
    db.exec('ALTER TABLE user_channel_sources ADD COLUMN quality TEXT');
  }

  // Miniatura por URL (admin): an admin can pin an external image url on any channel. It lives in
  // its own column pair (not `thumbnail`) so a user re-picking the foto/emoji DEACTIVATES the url
  // without losing it — an admin can re-activate it later. Applies to both channel tables.
  for (const table of ['user_channels', 'catalog_channels']) {
    if (!hasColumn(table, 'admin_thumb_url')) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN admin_thumb_url TEXT`);
    }
    if (!hasColumn(table, 'admin_thumb_active')) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN admin_thumb_active INTEGER NOT NULL DEFAULT 0`);
    }
  }

  // Guía (EPG): admin-assigned XMLTV channel id. Null = unmapped → "Sin programación".
  for (const table of ['user_channels', 'catalog_channels']) {
    if (!hasColumn(table, 'epg_id')) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN epg_id TEXT`);
    }
  }

  // Imported M3U lists: which list a factory channel came from.
  if (!hasColumn('catalog_channels', 'playlist_id')) {
    db.exec('ALTER TABLE catalog_channels ADD COLUMN playlist_id TEXT');
    db.exec('ALTER TABLE catalog_channels ADD COLUMN playlist_key TEXT');
  }

  // Comprobador (2026-12-17): `first_at` = when this url was first checked on this route (and, for
  // the VPN, this exit country), so "hasn't worked for 10 days" can be told for a link that never
  // worked at all. Added in place instead of dropping the cache: last_ok_at is the history the
  // auto-archive needs. Backfill, never earlier than the truth can be:
  //   · it worked once → since then (that's all the rule reads);
  //   · it never worked → since the prober exists (2026-10-14), but not before the channel's
  //     sources were last edited (updated_at), nor — for the VPN — before the VPN choice last
  //     changed (a new country starts a VPN row over).
  if (!hasColumn('source_probe', 'first_at')) {
    db.exec('ALTER TABLE source_probe ADD COLUMN first_at INTEGER');
    db.exec('UPDATE source_probe SET first_at = last_ok_at WHERE first_at IS NULL AND last_ok_at IS NOT NULL');
    db.prepare(`
      UPDATE source_probe SET first_at = MAX(
        ?,
        COALESCE((SELECT MAX(c.updated_at) FROM catalog_channel_sources s JOIN catalog_channels c ON c.id = s.channel_id WHERE s.url = source_probe.url), 0),
        COALESCE((SELECT MAX(c.updated_at) FROM user_channel_sources s JOIN user_channels c ON c.id = s.channel_id WHERE s.url = source_probe.url), 0),
        CASE WHEN route = 'vpn' THEN COALESCE((SELECT changed_at FROM vpn_state WHERE id = 1), 0) ELSE 0 END
      ) WHERE first_at IS NULL
    `).run(Date.UTC(2026, 9, 14));
  }

  // «Destacar hoy»: a hero mark can be a whole channel for the rest of the TV day, not only a
  // programme from the Guía. Existing rows are all programme marks.
  if (!hasColumn('hero_marks', 'kind')) {
    db.exec("ALTER TABLE hero_marks ADD COLUMN kind TEXT NOT NULL DEFAULT 'prog'");
  }
}

module.exports = { openDb };
