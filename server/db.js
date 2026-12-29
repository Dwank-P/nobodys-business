'use strict';
const path = require('node:path');
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

// a backup staged for restore (Admin → Backups) replaces the data before the database opens
(function applyPendingRestore() {
  const dir = path.join(DATA_DIR, '.restore');
  const staged = path.join(dir, 'nobodys-business.db');
  if (!fs.existsSync(staged)) return;
  const live = path.join(DATA_DIR, 'nobodys-business.db');
  if (fs.existsSync(live)) fs.copyFileSync(live, path.join(DATA_DIR, 'nobodys-business.before-restore.db')); // just in case
  for (const ext of ['-wal', '-shm']) fs.rmSync(live + ext, { force: true });
  fs.renameSync(staged, live);
  if (fs.existsSync(path.join(dir, 'uploads'))) {
    fs.rmSync(path.join(DATA_DIR, 'uploads'), { recursive: true, force: true });
    fs.renameSync(path.join(dir, 'uploads'), path.join(DATA_DIR, 'uploads'));
  }
  fs.rmSync(dir, { recursive: true, force: true });
  console.log('[backup] Restored the staged backup.');
})();
const db = new DatabaseSync(path.join(DATA_DIR, 'nobodys-business.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  password_hash TEXT,
  role TEXT NOT NULL DEFAULT 'member',
  discord_id TEXT UNIQUE,
  discord_name TEXT,
  is_shadow INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_seen TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS link_codes (
  code TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS classes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  color TEXT NOT NULL DEFAULT '#cccccc',
  sort INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS specs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('tank','healer','melee','ranged')),
  UNIQUE(class_id, name)
);
CREATE TABLE IF NOT EXISTS characters (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  surname TEXT NOT NULL DEFAULT '',
  region TEXT NOT NULL DEFAULT 'us',
  class_id INTEGER REFERENCES classes(id) ON DELETE SET NULL,
  main_spec_id INTEGER REFERENCES specs(id) ON DELETE SET NULL,
  off_spec_id INTEGER REFERENCES specs(id) ON DELETE SET NULL,
  level INTEGER,
  race TEXT,
  faction TEXT,
  gender TEXT,
  guild TEXT,
  item_level INTEGER,
  avatar_url TEXT,
  armory_spec TEXT,
  is_main INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  last_synced TEXT,
  sync_error TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(name, surname, region)
);
CREATE TABLE IF NOT EXISTS instances (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  short TEXT,
  size INTEGER NOT NULL DEFAULT 40,
  sort INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS raids (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  instance_id INTEGER REFERENCES instances(id) ON DELETE SET NULL,
  starts_at TEXT NOT NULL,
  duration_min INTEGER NOT NULL DEFAULT 180,
  size INTEGER NOT NULL DEFAULT 40,
  target_tanks INTEGER NOT NULL DEFAULT 4,
  target_healers INTEGER NOT NULL DEFAULT 10,
  target_dps INTEGER NOT NULL DEFAULT 26,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','locked','completed','cancelled')),
  signups_close_min INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  discord_channel_id TEXT,
  discord_message_id TEXT,
  discord_post INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS raid_managers (
  raid_id INTEGER NOT NULL REFERENCES raids(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (raid_id, user_id)
);
CREATE TABLE IF NOT EXISTS signups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  raid_id INTEGER NOT NULL REFERENCES raids(id) ON DELETE CASCADE,
  character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  spec_id INTEGER REFERENCES specs(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'signed' CHECK (status IN ('signed','tentative','late','absent')),
  roster_state TEXT NOT NULL DEFAULT 'pending' CHECK (roster_state IN ('pending','roster','bench')),
  group_no INTEGER,
  position INTEGER,
  note TEXT,
  source TEXT NOT NULL DEFAULT 'web',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(raid_id, character_id)
);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  raid_id INTEGER REFERENCES raids(id) ON DELETE CASCADE,
  action TEXT NOT NULL,
  details TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS discord_deletions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id TEXT NOT NULL,
  message_id TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS backdrops (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  instance_id INTEGER REFERENCES instances(id) ON DELETE SET NULL,
  filename TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS strategies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  instance_id INTEGER REFERENCES instances(id) ON DELETE SET NULL,
  backdrop TEXT NOT NULL DEFAULT 'builtin:arena',
  data TEXT NOT NULL DEFAULT '{"tokens":[],"strokes":[]}',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS invites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL DEFAULT 'member',
  max_uses INTEGER,
  uses INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT,
  note TEXT,
  revoked INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS discord_channels (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT,
  position INTEGER NOT NULL DEFAULT 0,
  can_post INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS discord_roles (
  id TEXT PRIMARY KEY,
  guild_id TEXT,
  name TEXT NOT NULL,
  color TEXT,
  position INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS bosses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  instance_id INTEGER NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0,
  backdrop TEXT,
  notes TEXT
);
CREATE TABLE IF NOT EXISTS wow_items (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  quality INTEGER,
  icon TEXT,
  type INTEGER,
  hand_type INTEGER,
  weapon_type INTEGER,
  armor_type INTEGER,
  phase INTEGER
);
CREATE TABLE IF NOT EXISTS wow_npcs (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  zone_id INTEGER
);
CREATE TABLE IF NOT EXISTS item_drops (
  item_id INTEGER NOT NULL,
  npc_id INTEGER NOT NULL DEFAULT 0,
  zone_id INTEGER NOT NULL,
  PRIMARY KEY (item_id, npc_id, zone_id)
);
CREATE INDEX IF NOT EXISTS idx_drops_npc ON item_drops(npc_id);
CREATE INDEX IF NOT EXISTS idx_drops_zone ON item_drops(zone_id);
CREATE TABLE IF NOT EXISTS bis (
  spec_id INTEGER NOT NULL REFERENCES specs(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL,
  tier INTEGER NOT NULL,
  label TEXT,
  PRIMARY KEY (spec_id, item_id)
);
CREATE INDEX IF NOT EXISTS idx_bis_item ON bis(item_id);
CREATE TABLE IF NOT EXISTS bis_sources (
  spec_id INTEGER PRIMARY KEY REFERENCES specs(id) ON DELETE CASCADE,
  url TEXT,
  url_locked INTEGER NOT NULL DEFAULT 0,
  source TEXT,
  item_count INTEGER NOT NULL DEFAULT 0,
  fetched_at TEXT,
  error TEXT
);
-- BiS ranks from each source kept side by side (source: 'wowtbc' or 'wowhead'); players choose which to view
CREATE TABLE IF NOT EXISTS bis_ranks (
  spec_id INTEGER NOT NULL REFERENCES specs(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL,
  source TEXT NOT NULL,
  tier INTEGER NOT NULL,
  label TEXT,
  PRIMARY KEY (spec_id, item_id, source)
);
CREATE INDEX IF NOT EXISTS idx_bis_ranks_item ON bis_ranks(item_id, source);
-- wowtbc.gg's lists per slot: every listed item with its % behind the best (0 = equal best), and the enchant for each slot
CREATE TABLE IF NOT EXISTS bis_slots (
  spec_id INTEGER NOT NULL REFERENCES specs(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  kind TEXT NOT NULL, -- gear | enchant
  slot TEXT NOT NULL, -- wowtbc's slot name: head, finger 1, weapon, off hand, ...
  item_id INTEGER NOT NULL, -- an item, or for enchants wowtbc's enchant id (an item or spell id)
  delta REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (spec_id, source, kind, slot, item_id)
);
-- enchants from the sim data: the armory reports enchantment (effect) ids, BiS lists name the enchant's item or spell
CREATE TABLE IF NOT EXISTS wow_enchants (
  effect_id INTEGER PRIMARY KEY,
  item_id INTEGER,
  spell_id INTEGER,
  apply_spells TEXT,
  name TEXT
);
-- every item seen on a character at an armory check (per armory slot), so their best gear isn't lost when they swap
-- to another set; payload is the armory's item record, which the sims read
CREATE TABLE IF NOT EXISTS gear_seen (
  character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  slot TEXT NOT NULL,
  item_id INTEGER NOT NULL,
  enchant_id INTEGER,
  payload TEXT,
  first_seen TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  PRIMARY KEY (character_id, slot, item_id)
);
CREATE TABLE IF NOT EXISTS bis_status (
  spec_id INTEGER NOT NULL REFERENCES specs(id) ON DELETE CASCADE,
  source TEXT NOT NULL,
  url TEXT,
  url_locked INTEGER NOT NULL DEFAULT 0,
  item_count INTEGER NOT NULL DEFAULT 0,
  fetched_at TEXT,
  error TEXT,
  PRIMARY KEY (spec_id, source)
);
CREATE TABLE IF NOT EXISTS boss_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  boss_id INTEGER NOT NULL REFERENCES bosses(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('leader','personal')),
  private INTEGER NOT NULL DEFAULT 0,
  title TEXT,
  body TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_boss_notes ON boss_notes(boss_id);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);
CREATE INDEX IF NOT EXISTS idx_signups_raid ON signups(raid_id);
CREATE INDEX IF NOT EXISTS idx_chars_user ON characters(user_id);
CREATE INDEX IF NOT EXISTS idx_raids_start ON raids(starts_at);
`);

// ---------- Column migrations ----------
function addColumn(table, col, def) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (cols.includes(col)) return false;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
  return true;
}
addColumn('instances', 'discord_channel_id', 'TEXT');
addColumn('discord_channels', 'can_thread', 'INTEGER NOT NULL DEFAULT 0'); // bot can open private threads there (crafting requests)
// raid notifications: who wants a DM when the next raid of a repeating series opens for signups
db.exec(`CREATE TABLE IF NOT EXISTS raid_subscriptions (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  series_id INTEGER NOT NULL REFERENCES raid_series(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (user_id, series_id)
)`);
addColumn('users', 'notify_prompt_off', 'INTEGER NOT NULL DEFAULT 0'); // "don't ask again" about raid notifications
// attendance: who was in the raid, from the addon (or set by an officer)
db.exec(`CREATE TABLE IF NOT EXISTS raid_attendance (
  raid_id INTEGER NOT NULL REFERENCES raids(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  character_id INTEGER REFERENCES characters(id) ON DELETE SET NULL,
  first_at TEXT, last_at TEXT,
  minutes INTEGER NOT NULL DEFAULT 0,
  standby_minutes INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'present' CHECK (status IN ('present','late','left_early','standby','absent','excused')),
  manual INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (raid_id, name)
)`);
db.exec('CREATE INDEX IF NOT EXISTS raid_attendance_char ON raid_attendance(character_id)');
if (addColumn('raids', 'notify_sent', 'INTEGER NOT NULL DEFAULT 0')) db.exec('UPDATE raids SET notify_sent = 1 WHERE discord_message_id IS NOT NULL'); // only raids posted from now on
addColumn('users', 'title', 'TEXT');
addColumn('users', 'avatar_file', 'TEXT'); // uploaded profile picture (in the uploads folder)
addColumn('users', 'discord_avatar', 'TEXT'); // their Discord picture (server picture if set), used when they haven't uploaded one
addColumn('bosses', 'npc_id', 'INTEGER'); // WoWSims/Blizzard NPC id, links the boss to its loot
addColumn('bosses', 'extra_npcs', 'TEXT'); // JSON ids of other NPCs in the same encounter (e.g. Ravus and Darlissa): their loot is the boss's too
addColumn('wow_items', 'classes', 'TEXT'); // class ids that can use it, comma separated (tier pieces have one)
addColumn('wow_items', 'set_name', 'TEXT');
addColumn('bis_slots', 'position', 'INTEGER'); // place on the list (1 = first); lists that aren't simmed (healers) rank by this
addColumn('characters', 'gear_checked_at', 'TEXT'); // last armory check that read their gear (what they wear now = gear_seen at this time)
addColumn('instances', 'zone_id', 'INTEGER'); // WoWSims/Blizzard zone id
addColumn('strategies', 'boss_id', 'INTEGER REFERENCES bosses(id) ON DELETE SET NULL'); // display-only guild title, e.g. Guild Master, Officer
addColumn('users', 'role_locked', 'INTEGER NOT NULL DEFAULT 0'); // 1 = role set by hand, not synced from Discord
addColumn('raids', 'discord_posted_channel_id', 'TEXT'); // where the current post actually lives
// Repeating raids: a series keeps the next few raids scheduled, every N days, until stopped or its count runs out
db.exec(`CREATE TABLE IF NOT EXISTS raid_series (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  template TEXT NOT NULL,
  every_days INTEGER NOT NULL,
  next_start TEXT NOT NULL,
  remaining INTEGER,
  active INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
)`);
addColumn('raids', 'series_id', 'INTEGER REFERENCES raid_series(id) ON DELETE SET NULL');
addColumn('signups', 'lead_role', 'TEXT'); // 'leader' (one per team) or 'assist'
addColumn('signups', 'flex_spec_id', 'INTEGER REFERENCES specs(id) ON DELETE SET NULL'); // another spec (role) they can play
addColumn('signups', 'play_flex', 'INTEGER NOT NULL DEFAULT 0'); // 1 = rostered as their flex spec
addColumn('raids', 'team_count', 'INTEGER NOT NULL DEFAULT 1'); // split the signups into this many teams; groups are numbered across teams
addColumn('raids', 'team_names', 'TEXT'); // JSON list of team names (blank = "Team n")
addColumn('raids', 'post_forced', 'INTEGER NOT NULL DEFAULT 0'); // a leader pressed "Post now": post even if it's not the series' current date
addColumn('raids', 'post_before_hours', 'INTEGER'); // signup post goes up this many hours before the start (NULL = straight away)
addColumn('raids', 'roster_post', 'INTEGER NOT NULL DEFAULT 0'); // 1 = post/refresh the final team message
addColumn('raids', 'roster_message_id', 'TEXT');
addColumn('raids', 'roster_channel_id', 'TEXT');
addColumn('raids', 'series_custom', 'INTEGER NOT NULL DEFAULT 0'); // 1 = this date's time or notes were changed by hand; series edits leave those alone
addColumn('audit_log', 'subject_user_id', 'INTEGER'); // the member a change was about (role, title), for their history
db.exec(`CREATE TABLE IF NOT EXISTS member_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  author_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`);
addColumn('raids', 'remind_min', 'INTEGER'); // reminder this many minutes before the start (NULL = the site default, 0 = none)
addColumn('raids', 'remind_sent', 'INTEGER NOT NULL DEFAULT 0');
addColumn('raids', 'sr_remind_min', 'INTEGER'); // soft reserve nudge this many minutes before the start (NULL = the site default, 0 = none)
addColumn('raids', 'sr_remind_sent', 'INTEGER NOT NULL DEFAULT 0');
addColumn('raids', 'sr_locked', 'INTEGER NOT NULL DEFAULT 0'); // soft reserves locked: only raid managers can change them
addColumn('raids', 'loot_mode', 'TEXT'); // 'dkp' | 'roll' | 'softres' | 'council' (NULL = the site default)
addColumn('raids', 'sr_count', 'INTEGER'); // soft reserves per player (NULL = the site default)
addColumn('characters', 'is_pug', 'INTEGER NOT NULL DEFAULT 0'); // added to a raid from the armory by a leader, not in the guild / on the site
// Site tour: the highest tour version each member has seen (public/js/tour.js). New accounts start at 0 and get the
// full tour; accounts that existed before the tour start at 1, so they only see "what's new" from version 2 on.
if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'tour_seen')) {
  db.exec('ALTER TABLE users ADD COLUMN tour_seen INTEGER NOT NULL DEFAULT 0');
  db.exec('UPDATE users SET tour_seen = 1');
}
db.exec('UPDATE raids SET discord_posted_channel_id = discord_channel_id WHERE discord_message_id IS NOT NULL AND discord_posted_channel_id IS NULL');

// ---------- Seed data ----------
const SEED_CLASSES = [
  ['Warrior', '#C69B6D', [['Protection', 'tank'], ['Arms', 'melee'], ['Fury', 'melee']]],
  ['Paladin', '#F48CBA', [['Holy', 'healer'], ['Protection', 'tank'], ['Retribution', 'melee']]],
  ['Hunter', '#AAD372', [['Beast Mastery', 'ranged'], ['Marksmanship', 'ranged'], ['Survival', 'ranged']]],
  ['Rogue', '#FFF468', [['Assassination', 'melee'], ['Combat', 'melee'], ['Subtlety', 'melee']]],
  ['Priest', '#FFFFFF', [['Discipline', 'healer'], ['Holy', 'healer'], ['Shadow', 'ranged']]],
  ['Shaman', '#0070DD', [['Elemental', 'ranged'], ['Enhancement', 'melee'], ['Restoration', 'healer']]],
  ['Mage', '#3FC7EB', [['Arcane', 'ranged'], ['Fire', 'ranged'], ['Frost', 'ranged']]],
  ['Warlock', '#8788EE', [['Affliction', 'ranged'], ['Demonology', 'ranged'], ['Destruction', 'ranged']]],
  ['Druid', '#FF7C0A', [['Balance', 'ranged'], ['Feral (Bear)', 'tank'], ['Feral (Cat)', 'melee'], ['Restoration', 'healer']]],
];
// Current WoW: Forever raids
const SEED_INSTANCES = [
  ['Onyxia\'s Lair', 'Ony', 40], ['Barrow Deeps', 'Barrow', 10], ['Hyjal Summit', 'Hyjal', 20],
];
const OLD_VANILLA = ['Molten Core', 'Blackwing Lair', 'Zul\'Gurub', 'Ruins of Ahn\'Qiraj', 'Temple of Ahn\'Qiraj', 'Naxxramas'];

function seed() {
  const hasClasses = db.prepare('SELECT COUNT(*) c FROM classes').get().c > 0;
  if (!hasClasses) {
    const ic = db.prepare('INSERT INTO classes (name, color, sort) VALUES (?,?,?)');
    const is = db.prepare('INSERT INTO specs (class_id, name, role) VALUES (?,?,?)');
    SEED_CLASSES.forEach(([name, color, specs], i) => {
      const { lastInsertRowid } = ic.run(name, color, i);
      specs.forEach(([s, r]) => is.run(lastInsertRowid, s, r));
    });
  }
  // Make sure the Forever raids exist, and (once) drop the old vanilla placeholders that no raid uses.
  const ii = db.prepare('INSERT OR IGNORE INTO instances (name, short, size, sort) VALUES (?,?,?,?)');
  SEED_INSTANCES.forEach(([n, s, z], i) => ii.run(n, s, z, i));
  // Bosses for the Forever raids (from the WoWSims Forever database's loot sources). Fully editable.
  if (!db.prepare("SELECT 1 FROM settings WHERE key = 'bosses_seeded_v1'").get()) {
    const SEED_BOSSES = {
      "Onyxia's Lair": ['Onyxia'],
      'Barrow Deeps': ['Well of Sorrow', 'Chillhowl', 'Khalith the Dreadspinner', 'Elder Tangleclaw', 'Darlissa', 'Amethrax'],
      'Hyjal Summit': ['Anara Chillwind', 'Bandalar, Summit Guardian', 'Old Gloomlurker', 'Tracker Stillwind', 'Gharalis the Abyssal', 'Ancient of Decay',
        'Kathris', 'Nythus the Dreambound', 'Valdrus Blackthorne', 'Vaelorian', 'Elder Minderel', 'Sylvestris Dusksong'],
    };
    const ib = db.prepare('INSERT INTO bosses (instance_id, name, sort) VALUES (?,?,?)');
    for (const [inst, list] of Object.entries(SEED_BOSSES)) {
      const row = db.prepare('SELECT id FROM instances WHERE name = ?').get(inst);
      if (row && !db.prepare('SELECT 1 FROM bosses WHERE instance_id = ?').get(row.id)) list.forEach((n, i) => ib.run(row.id, n, i));
    }
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('bosses_seeded_v1', '1')").run();
  }
  const migrated = db.prepare("SELECT value FROM settings WHERE key = 'instances_forever_v1'").get();
  if (!migrated) {
    const del = db.prepare('DELETE FROM instances WHERE name = ? AND id NOT IN (SELECT instance_id FROM raids WHERE instance_id IS NOT NULL)');
    OLD_VANILLA.forEach((n) => del.run(n));
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('instances_forever_v1', '1')").run();
  }
  const defaults = {
    guild_name: process.env.GUILD_NAME || "Nobody's Business",
    region: (process.env.DEFAULT_REGION || 'us').toLowerCase(),
    registration: 'approval', // open | approval | closed (closed = invite links only)
    discord_channel_id: process.env.DISCORD_DEFAULT_CHANNEL_ID || '',
    timezone: process.env.TZ || 'UTC',
  };
  const ins = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  for (const [k, v] of Object.entries(defaults)) ins.run(k, v);
  // One-time switch: sites created with the old "open" default now require approval for self sign-ups
  if (!db.prepare("SELECT 1 FROM settings WHERE key = 'registration_default_v2'").get()) {
    db.prepare("UPDATE settings SET value = 'approval' WHERE key = 'registration' AND value = 'open'").run();
    db.prepare("INSERT INTO settings (key, value) VALUES ('registration_default_v2', '1')").run();
  }
}
seed();

// ---------- helpers ----------
function tx(fn) {
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}
const all = (sql, ...p) => db.prepare(sql).all(...p);
const get = (sql, ...p) => db.prepare(sql).get(...p);
const run = (sql, ...p) => db.prepare(sql).run(...p);

function getSettings() {
  const o = {};
  for (const r of all('SELECT key, value FROM settings')) o[r.key] = r.value;
  return o;
}
function setSetting(k, v) {
  run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', k, String(v ?? ''));
}
function audit(userId, action, details, raidId = null, subjectUserId = null) {
  // changes an AI agent makes are logged as its member, marked with the agent
  let agent = null; try { agent = require('./agents').current(); } catch { /* */ }
  const d = agent && !String(details || '').includes('via AI agent') ? `${details ?? ''} · via AI agent “${agent.name}”` : details;
  run('INSERT INTO audit_log (user_id, raid_id, action, details, subject_user_id) VALUES (?,?,?,?,?)', userId ?? null, raidId, action, d ?? null, subjectUserId);
}
// Which channel a raid posts to: its own choice, else its instance's channel, else the site default.
function raidChannel(raid) {
  if (!raid) return null;
  if (raid.discord_channel_id) return raid.discord_channel_id;
  const inst = raid.instance_id ? db.prepare('SELECT discord_channel_id FROM instances WHERE id = ?').get(raid.instance_id) : null;
  if (inst?.discord_channel_id) return inst.discord_channel_id;
  return getSettings().discord_channel_id || null;
}
function channelName(id) {
  if (!id) return null;
  const c = db.prepare('SELECT name FROM discord_channels WHERE id = ?').get(id);
  return c ? c.name : null;
}
function bumpRaid(raidId) {
  run("UPDATE raids SET version = version + 1, updated_at = datetime('now') WHERE id = ?", raidId);
}

module.exports = { db, tx, all, get, run, getSettings, setSetting, audit, bumpRaid, raidChannel, channelName, DATA_DIR };
