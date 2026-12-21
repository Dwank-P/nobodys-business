'use strict';
// Raid readiness: before a raid, each signed-up character's armory gear is checked for empty slots, missing
// enchants and level. Officers see the list on the raid's Readiness tab (and in the addon), can message a player
// through the bot, and the bot can message everyone with problems a set time before the raid.
const { db, all, get, run, getSettings, setSetting, audit } = require('./db');

db.exec(`CREATE TABLE IF NOT EXISTS raid_readiness (
  raid_id INTEGER NOT NULL REFERENCES raids(id) ON DELETE CASCADE,
  character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  issues TEXT NOT NULL DEFAULT '[]',
  error TEXT,
  checked_at TEXT NOT NULL DEFAULT (datetime('now')),
  notified_at TEXT,
  PRIMARY KEY (raid_id, character_id)
)`);

const NEEDED = ['HEAD', 'NECK', 'SHOULDER', 'CHEST', 'WAIST', 'LEGS', 'FEET', 'WRIST', 'HANDS', 'FINGER_1', 'FINGER_2', 'TRINKET_1', 'TRINKET_2', 'BACK', 'MAIN_HAND'];
const ENCHANT = ['BACK', 'CHEST', 'WRIST', 'HANDS', 'FEET', 'MAIN_HAND'];
const ENCHANT_EXTRA = ['HEAD', 'LEGS', 'SHOULDER'];
const SLOT_NAME = {
  HEAD: 'head', NECK: 'neck', SHOULDER: 'shoulders', CHEST: 'chest', WAIST: 'waist', LEGS: 'legs', FEET: 'feet', WRIST: 'wrists', HANDS: 'hands',
  FINGER_1: 'ring 1', FINGER_2: 'ring 2', TRINKET_1: 'trinket 1', TRINKET_2: 'trinket 2', BACK: 'cloak', MAIN_HAND: 'main hand', OFF_HAND: 'off hand', RANGED: 'ranged',
};

function config() {
  const s = getSettings();
  const on = (k, d) => (s[k] == null || s[k] === '' ? d : s[k] === '1');
  return {
    empty: on('ready_empty', true), // empty gear slots
    enchants: on('ready_enchants', true), // cloak, chest, wrists, hands, feet, weapon (and shield)
    enchants_extra: on('ready_enchants_extra', false), // head, legs, shoulders (rep and raid enchants)
    level: on('ready_level', true), // below level 60
    dm: on('ready_dm', false), // the bot messages players with problems automatically
    dm_hours: Math.min(168, Math.max(1, Number(s.ready_dm_hours) || 24)), // this long before the raid
    officers: on('ready_officers', true), // and lists them for officers in the addon
  };
}

// problems with one character's gear: [{ kind, slot?, text }]
function auditGear(equipped, level, cfg = config()) {
  const issues = [];
  const bySlot = new Map((equipped || []).map((it) => [it.slot?.type, it]));
  if (cfg.level && level && level < 60) issues.push({ kind: 'level', text: `Level ${level}` });
  if (cfg.empty) {
    // an empty off hand only matters with a one-hander in the main hand (when the armory says which)
    const mainType = bySlot.get('MAIN_HAND')?.inventory_type?.type || '';
    const oneHander = /^(WEAPON|WEAPONMAINHAND)$/.test(mainType);
    for (const slot of NEEDED) if (!bySlot.get(slot)) issues.push({ kind: 'empty', slot, text: `Nothing in ${SLOT_NAME[slot]}` });
    if (oneHander && !bySlot.get('OFF_HAND')) issues.push({ kind: 'empty', slot: 'OFF_HAND', text: 'Nothing in off hand' });
  }
  if (cfg.enchants) {
    const slots = [...ENCHANT, ...(cfg.enchants_extra ? ENCHANT_EXTRA : [])];
    if (bySlot.get('OFF_HAND')?.inventory_type?.type === 'SHIELD') slots.push('OFF_HAND');
    for (const slot of slots) {
      const it = bySlot.get(slot);
      if (!it) continue;
      const ench = (it.enchantments || []).some((e) => (e.enchantment_slot?.id ?? 0) === 0);
      if (!ench) issues.push({ kind: 'enchant', slot, text: `No enchant on ${SLOT_NAME[slot]}${it.name ? ` (${it.name})` : ''}` });
    }
  }
  return issues;
}

// signed-up characters of a raid (not absent)
const raidChars = (raidId) => all(`SELECT s.character_id, s.roster_state, s.status, c.name, c.surname, c.region, c.level, c.class_id, c.user_id, u.discord_id, u.display_name
  FROM signups s JOIN characters c ON c.id = s.character_id LEFT JOIN users u ON u.id = c.user_id WHERE s.raid_id = ? AND s.status != 'absent'`, raidId);

// checks every signed-up character on the armory (skipping ones checked in the last half hour unless forced)
async function checkRaid(raidId, { force = false } = {}) {
  const armory = require('./armory');
  if (!armory.enabled()) throw Object.assign(new Error('Readiness checks need armory lookups (Blizzard API keys) set up.'), { status: 400 });
  const cfg = config();
  let checked = 0;
  for (const c of raidChars(raidId)) {
    const prev = get("SELECT checked_at FROM raid_readiness WHERE raid_id = ? AND character_id = ? AND checked_at > datetime('now', '-30 minutes')", raidId, c.character_id);
    if (prev && !force) continue;
    let issues = []; let error = null;
    try { issues = auditGear(await armory.equipment(c.name, c.surname, c.region), c.level, cfg); }
    catch (e) { error = e.status === 404 ? 'Not on the armory' : e.message; }
    run(`INSERT INTO raid_readiness (raid_id, character_id, issues, error, checked_at) VALUES (?,?,?,?,datetime('now'))
      ON CONFLICT(raid_id, character_id) DO UPDATE SET issues = excluded.issues, error = excluded.error, checked_at = excluded.checked_at,
        notified_at = CASE WHEN excluded.issues = raid_readiness.issues THEN notified_at ELSE NULL END`, raidId, c.character_id, JSON.stringify(issues), error);
    checked++;
  }
  return checked;
}

function forRaid(raidId) {
  const saved = new Map(all('SELECT * FROM raid_readiness WHERE raid_id = ?', raidId).map((r) => [r.character_id, r]));
  const list = raidChars(raidId).map((c) => {
    const r = saved.get(c.character_id);
    return {
      character_id: c.character_id, name: `${c.name}${c.surname ? ` ${c.surname}` : ''}`, class_id: c.class_id, roster_state: c.roster_state,
      user_id: c.user_id, player: c.display_name, can_dm: !!c.discord_id,
      issues: r ? JSON.parse(r.issues) : null, error: r?.error || null, checked_at: r?.checked_at || null, notified_at: r?.notified_at || null,
    };
  });
  list.sort((a, b) => (b.issues?.length || 0) - (a.issues?.length || 0) || a.name.localeCompare(b.name));
  return { config: config(), list };
}

function messageText(raid, name, issues) {
  const when = `<t:${Math.floor(Date.parse(raid.starts_at) / 1000)}:R>`;
  return `⚔️ **${raid.title}** starts ${when}. A quick gear check on **${name}**:\n${issues.map((i) => `• ${i.text}`).join('\n')}\n\nIf you've already sorted it, ignore this.`;
}

// the bot messages one character's player about their gear; returns true if sent
async function message(raidId, characterId, byUser = null) {
  const raid = get('SELECT * FROM raids WHERE id = ?', raidId);
  const r = get('SELECT * FROM raid_readiness WHERE raid_id = ? AND character_id = ?', raidId, characterId);
  const c = get(`SELECT c.name, c.surname, u.discord_id FROM characters c LEFT JOIN users u ON u.id = c.user_id WHERE c.id = ?`, characterId);
  if (!raid || !r || !c) throw Object.assign(new Error('Check the raid first.'), { status: 400 });
  const issues = JSON.parse(r.issues);
  if (!issues.length) throw Object.assign(new Error('Nothing to fix for that character.'), { status: 400 });
  if (!c.discord_id) throw Object.assign(new Error("That player hasn't linked Discord."), { status: 400 });
  const site = (process.env.SITE_URL || '').replace(/\/$/, '');
  const ok = await require('./discord').dm(c.discord_id, { content: messageText(raid, `${c.name}${c.surname ? ` ${c.surname}` : ''}`, issues), links: site ? [{ label: 'Open the raid', url: `${site}/raids/${raid.id}` }] : [] });
  if (ok) run("UPDATE raid_readiness SET notified_at = datetime('now') WHERE raid_id = ? AND character_id = ?", raidId, characterId);
  if (byUser) audit(byUser, 'readiness.message', `${c.name}: ${issues.length} gear issue${issues.length === 1 ? '' : 's'}${ok ? '' : ' (DMs closed)'}`, raidId);
  return ok;
}

// every 15 minutes: raids starting within the window get checked, and (if on) players with problems get a DM once
let timer = null; let busy = false;
async function tick() {
  if (busy) return; busy = true;
  try {
    const cfg = config();
    if (!require('./armory').enabled()) return;
    const raids = all(`SELECT * FROM raids WHERE status IN ('open','locked') AND starts_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')
      AND starts_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now', ?)`, `+${cfg.dm_hours} hours`);
    for (const raid of raids) {
      await checkRaid(raid.id).catch(() => {});
      if (!cfg.dm) continue;
      for (const r of all("SELECT * FROM raid_readiness WHERE raid_id = ? AND notified_at IS NULL AND issues != '[]'", raid.id)) {
        await message(raid.id, r.character_id).catch(() => {});
      }
    }
  } finally { busy = false; }
}
function start() {
  if (timer) return;
  timer = setInterval(() => tick().catch((e) => console.warn('[readiness]', e.message)), 15 * 60e3);
  timer.unref?.();
}

module.exports = { config, auditGear, checkRaid, forRaid, message, start, tick, SLOT_NAME };
