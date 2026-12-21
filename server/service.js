'use strict';
// Shared business logic used by the web API and the Discord bot API.
const { all, get, run, tx, audit, bumpRaid } = require('./db');
const armory = require('./armory');

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

const ROLE_ORDER = { tank: 0, healer: 1, melee: 2, ranged: 3 };

// ---------- Characters ----------
const CHAR_SELECT = `
  SELECT c.*, cl.name AS class_name, cl.color AS class_color,
         ms.name AS main_spec_name, ms.role AS main_role,
         os.name AS off_spec_name, os.role AS off_role,
         u.display_name AS owner_name, u.discord_name AS owner_discord
  FROM characters c
  LEFT JOIN classes cl ON cl.id = c.class_id
  LEFT JOIN specs ms ON ms.id = c.main_spec_id
  LEFT JOIN specs os ON os.id = c.off_spec_id
  LEFT JOIN users u ON u.id = c.user_id`;

function decorateChar(c) {
  if (!c) return c;
  c.armory_url = armory.armoryUrl(c.name, c.surname, c.region);
  c.full_name = [c.name, c.surname].filter(Boolean).join(' ');
  c.is_main = !!c.is_main;
  c.is_pug = !!c.is_pug;
  return c;
}
const getCharacter = (id) => decorateChar(get(`${CHAR_SELECT} WHERE c.id = ?`, id));
function listCharacters({ userId } = {}) {
  const rows = userId
    ? all(`${CHAR_SELECT} WHERE c.user_id = ? ORDER BY c.is_main DESC, c.name`, userId)
    : all(`${CHAR_SELECT} ORDER BY cl.sort, c.name`);
  return rows.map(decorateChar);
}

function validSpec(specId, classId) {
  if (!specId) return null;
  const s = get('SELECT * FROM specs WHERE id = ?', specId);
  if (!s) throw new HttpError(400, 'Unknown spec.');
  if (classId && s.class_id !== Number(classId)) throw new HttpError(400, 'That spec does not belong to the selected class.');
  return s.id;
}

async function createCharacter({ ownerId, input, name, surname, region, class_id, main_spec_id, off_spec_id, notes, is_main, lookup = true, actorId, is_pug = false }) {
  if (input && !name) {
    const p = armory.parseCharacterInput(input);
    name = p.name; surname = p.surname; region = p.region || region;
  }
  name = String(name || '').trim();
  surname = String(surname || '').trim();
  region = (region || 'us').toLowerCase() === 'eu' ? 'eu' : 'us';
  if (!name) throw new HttpError(400, 'Enter a character name (first name and surname).');
  if (name.length > 24 || surname.length > 24) throw new HttpError(400, 'Name is too long.');

  const existing = get('SELECT * FROM characters WHERE name = ? COLLATE NOCASE AND surname = ? COLLATE NOCASE AND region = ?', name, surname, region);
  if (existing) {
    if (existing.user_id && existing.user_id !== ownerId) throw new HttpError(409, `${name} ${surname} is already claimed by another member.`);
    // claiming an unowned character (e.g. a pug who joined the site) makes it theirs and no longer a pug
    if (!existing.user_id && ownerId) {
      const hasMain = get('SELECT 1 FROM characters WHERE user_id = ? AND is_main = 1', ownerId);
      run('UPDATE characters SET user_id = ?, is_pug = 0, is_main = ? WHERE id = ?', ownerId, hasMain ? 0 : 1, existing.id);
    }
    return getCharacter(existing.id);
  }

  let data = {};
  let syncError = null;
  if (lookup && armory.enabled()) {
    try { data = await armory.lookup(name, surname, region); }
    catch (e) { syncError = e.message; }
  }
  const classId = class_id || data.class_id || null;
  const mainSpec = validSpec(main_spec_id || data.spec_id, classId);
  const offSpec = validSpec(off_spec_id, classId);
  const hasMain = ownerId && get('SELECT 1 FROM characters WHERE user_id = ? AND is_main = 1', ownerId);

  const r = run(`INSERT INTO characters (user_id, name, surname, region, class_id, main_spec_id, off_spec_id, level, race, faction, gender, guild, item_level, avatar_url, armory_spec, is_main, notes, last_synced, sync_error, is_pug)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ownerId || null, data.name || name, data.surname ?? surname, region, classId, mainSpec, offSpec,
    data.level ?? null, data.race ?? null, data.faction ?? null, data.gender ?? null, data.guild ?? null,
    data.item_level ?? null, data.avatar_url ?? null, data.spec_name ?? null,
    ownerId && (is_main || !hasMain) ? 1 : 0, notes || null, data.level != null ? new Date().toISOString() : null, syncError, is_pug && !ownerId ? 1 : 0);
  const id = Number(r.lastInsertRowid);
  if (is_main && ownerId) run('UPDATE characters SET is_main = 0 WHERE user_id = ? AND id != ?', ownerId, id);
  audit(actorId ?? ownerId, 'character.create', `${name} ${surname}`.trim());
  return getCharacter(id);
}

async function syncCharacter(id) {
  const c = get('SELECT * FROM characters WHERE id = ?', id);
  if (!c) throw new HttpError(404, 'Character not found.');
  try {
    const d = await armory.lookup(c.name, c.surname, c.region);
    run(`UPDATE characters SET class_id = COALESCE(?, class_id), main_spec_id = COALESCE(main_spec_id, ?), level = ?, race = ?, faction = ?, gender = ?, guild = ?, item_level = ?, avatar_url = COALESCE(?, avatar_url), armory_spec = ?, last_synced = ?, sync_error = NULL WHERE id = ?`,
      d.class_id, d.spec_id, d.level, d.race, d.faction, d.gender, d.guild, d.item_level, d.avatar_url, d.spec_name, new Date().toISOString(), id);
  } catch (e) {
    run('UPDATE characters SET sync_error = ? WHERE id = ?', e.message, id);
    throw new HttpError(e.status || 502, e.message);
  }
  return getCharacter(id);
}

// ---------- Raids ----------
const RAID_SELECT = `
  SELECT r.*, i.name AS instance_name, i.short AS instance_short, u.display_name AS creator_name
  FROM raids r LEFT JOIN instances i ON i.id = r.instance_id LEFT JOIN users u ON u.id = r.created_by`;

function raidSignups(raidId) {
  return all(`
    SELECT s.*, c.name, c.surname, c.region, c.level, c.item_level, c.avatar_url, c.class_id, c.user_id AS char_user_id, c.is_pug, c.guild,
           cl.name AS class_name, cl.color AS class_color,
           sp.name AS spec_name, sp.role AS role,
           u.display_name AS player_name, u.discord_name, u.discord_id
    FROM signups s
    JOIN characters c ON c.id = s.character_id
    LEFT JOIN classes cl ON cl.id = c.class_id
    LEFT JOIN specs sp ON sp.id = s.spec_id
    LEFT JOIN users u ON u.id = s.user_id
    WHERE s.raid_id = ?
    ORDER BY s.created_at`, raidId).map((s) => {
    s.full_name = [s.name, s.surname].filter(Boolean).join(' ');
    s.armory_url = armory.armoryUrl(s.name, s.surname, s.region);
    s.role = s.role || 'ranged';
    s.is_pug = !!s.is_pug;
    return s;
  });
}

function summarize(raid, signups) {
  const counts = { signed: 0, tentative: 0, late: 0, absent: 0, roster: 0, bench: 0 };
  const roles = { tank: 0, healer: 0, melee: 0, ranged: 0 };
  const rosterRoles = { tank: 0, healer: 0, melee: 0, ranged: 0 };
  for (const s of signups) {
    counts[s.status]++;
    if (s.roster_state === 'roster') { counts.roster++; rosterRoles[s.role]++; }
    if (s.roster_state === 'bench') counts.bench++;
    if (s.status !== 'absent') roles[s.role]++;
  }
  return { counts, roles, rosterRoles };
}

function getRaid(id, { withSignups = true } = {}) {
  const raid = get(`${RAID_SELECT} WHERE r.id = ?`, id);
  if (!raid) return null;
  raid.managers = all(`SELECT u.id, u.display_name, u.username FROM raid_managers m JOIN users u ON u.id = m.user_id WHERE m.raid_id = ?`, id);
  if (withSignups) {
    raid.signups = raidSignups(id);
    raid.summary = summarize(raid, raid.signups);
  }
  return raid;
}

function listRaids({ when = 'upcoming', limit = 100 } = {}) {
  const now = new Date(Date.now() - 6 * 3600e3).toISOString(); // keep raids "upcoming" until 6h after start
  let raids;
  if (when === 'upcoming') raids = all(`${RAID_SELECT} WHERE r.starts_at >= ? AND r.status != 'completed' ORDER BY r.starts_at ASC LIMIT ?`, now, limit);
  else if (when === 'past') raids = all(`${RAID_SELECT} WHERE r.starts_at < ? OR r.status = 'completed' ORDER BY r.starts_at DESC LIMIT ?`, now, limit);
  else raids = all(`${RAID_SELECT} ORDER BY r.starts_at DESC LIMIT ?`, limit);
  for (const r of raids) {
    const s = raidSignups(r.id);
    r.summary = summarize(r, s);
    r.signup_count = s.filter((x) => x.status !== 'absent').length;
  }
  return raids;
}

function signupsOpen(raid) {
  if (raid.status !== 'open') return false;
  if (raid.signups_close_min > 0) {
    const closeAt = new Date(raid.starts_at).getTime() - raid.signups_close_min * 60e3;
    if (Date.now() > closeAt) return false;
  }
  return true;
}

const STATUSES = ['signed', 'tentative', 'late', 'absent'];

function signUp({ raidId, user, characterId, specId, status = 'signed', note, source = 'web', asManager = false, actorId = null }) {
  const raid = get('SELECT * FROM raids WHERE id = ?', raidId);
  if (!raid) throw new HttpError(404, 'Raid not found.');
  if (!STATUSES.includes(status)) throw new HttpError(400, 'Invalid status.');
  if (!asManager && !signupsOpen(raid)) throw new HttpError(409, 'Signups for this raid are closed.');

  let char;
  if (characterId) char = get('SELECT * FROM characters WHERE id = ?', characterId);
  else if (user) {
    // Absent / quick signup with no character picked: reuse existing signup, else main character
    const existing = get('SELECT character_id FROM signups WHERE raid_id = ? AND user_id = ?', raidId, user.id);
    const cid = existing?.character_id || get('SELECT id FROM characters WHERE user_id = ? ORDER BY is_main DESC, id LIMIT 1', user.id)?.id;
    char = cid ? get('SELECT * FROM characters WHERE id = ?', cid) : null;
  }
  if (!char) throw new HttpError(400, 'Add a character before signing up.');
  if (!asManager && char.user_id !== user.id) throw new HttpError(403, 'That character is not yours.');

  let spec = specId ? get('SELECT * FROM specs WHERE id = ?', specId) : null;
  if (spec && char.class_id && spec.class_id !== char.class_id) throw new HttpError(400, 'Spec does not match the character class.');
  const finalSpec = spec ? spec.id : (char.main_spec_id || null);
  const ownerId = char.user_id || user?.id || null;

  tx(() => {
    // A player gets one signup per raid: switching character replaces the old one.
    if (!asManager && ownerId) run('DELETE FROM signups WHERE raid_id = ? AND user_id = ? AND character_id != ?', raidId, ownerId, char.id);
    const ex = get('SELECT * FROM signups WHERE raid_id = ? AND character_id = ?', raidId, char.id);
    if (ex) {
      const leavingRoster = status === 'absent' ? ", roster_state = 'pending', group_no = NULL, position = NULL" : '';
      run(`UPDATE signups SET spec_id = ?, status = ?, note = COALESCE(?, note), source = ?, updated_at = datetime('now')${leavingRoster} WHERE id = ?`,
        finalSpec, status, note ?? null, source, ex.id);
    } else {
      run('INSERT INTO signups (raid_id, character_id, user_id, spec_id, status, note, source) VALUES (?,?,?,?,?,?,?)',
        raidId, char.id, ownerId, finalSpec, status, note || null, source);
    }
    bumpRaid(raidId);
  });
  audit(actorId ?? user?.id, `signup.${status}`, `${char.name} ${char.surname}`.trim() + (char.is_pug ? ' (pug)' : ''), raidId);
  return getRaid(raidId);
}

function withdraw({ raidId, userId }) {
  const r = run('DELETE FROM signups WHERE raid_id = ? AND user_id = ?', raidId, userId);
  if (r.changes) { bumpRaid(raidId); audit(userId, 'signup.withdraw', null, raidId); }
  return getRaid(raidId);
}

// Builds the roster. With several teams, each team gets its own composition targets and players are
// dealt to the teams in turn, role by role, so the teams come out evenly matched.
// Groups are numbered across teams: team t owns groups (t-1)*G+1 … t*G, where G = groups per team.
function autofill(raidId) {
  const raid = getRaid(raidId);
  if (!raid) throw new HttpError(404, 'Raid not found.');
  const G = Math.ceil(raid.size / 5);
  const T = Math.max(1, raid.team_count || 1);
  const pool = raid.signups.filter((s) => s.status === 'signed' || s.status === 'late');
  const rank = (s) => (s.status === 'signed' ? 0 : 1);
  pool.sort((a, b) => rank(a) - rank(b) || a.created_at.localeCompare(b.created_at));

  const teams = Array.from({ length: T }, () => []);
  const used = new Set();
  // deal one role out across the teams in turn until each has its target (or the role runs out)
  const deal = (match, target) => {
    const list = pool.filter((s) => !used.has(s.id) && match(s));
    let i = 0;
    for (let round = 0; round < target; round++) {
      for (let t = 0; t < T; t++) {
        const s = list[i]; if (!s) return;
        teams[t].push(s); used.add(s.id); i++;
      }
    }
  };
  deal((s) => s.role === 'tank', raid.target_tanks);
  deal((s) => s.role === 'healer', raid.target_healers);
  deal((s) => s.role === 'melee' || s.role === 'ranged', raid.target_dps);
  // fill any spare spots with whoever is left, again in turn
  const rest = pool.filter((s) => !used.has(s.id));
  for (const s of rest) {
    const t = teams.map((x, k) => [x.length, k]).filter(([n]) => n < raid.size).sort((a, b) => a[0] - b[0])[0];
    if (!t) break;
    teams[t[1]].push(s); used.add(s.id);
  }

  const placed = [];
  teams.forEach((chosen, t) => {
    const groups = Array.from({ length: G }, () => []);
    const place = (s, startAt = 0) => {
      for (let k = 0; k < G; k++) { const g = (startAt + k) % G; if (groups[g].length < 5) { groups[g].push(s); return true; } }
      return false;
    };
    const byRole = (r) => chosen.filter((s) => s.role === r);
    byRole('tank').forEach((s) => place(s, 0));
    byRole('healer').forEach((s, i) => place(s, i % G));
    byRole('melee').forEach((s) => place(s, 0)); // melee fill from the front, ranged from the back
    const ranged = byRole('ranged');
    ranged.forEach((s, i) => place(s, G - 1 - (i % G)));
    groups.forEach((g, gi) => g.forEach((s, pi) => placed.push({ s, group: t * G + gi + 1, pos: pi })));
  });

  tx(() => {
    run("UPDATE signups SET roster_state = 'pending', group_no = NULL, position = NULL WHERE raid_id = ?", raidId);
    for (const p of placed) run("UPDATE signups SET roster_state = 'roster', group_no = ?, position = ? WHERE id = ?", p.group, p.pos, p.s.id);
    const ids = new Set(placed.map((p) => p.s.id));
    raid.signups.filter((s) => s.status !== 'absent' && !ids.has(s.id))
      .forEach((s) => run("UPDATE signups SET roster_state = 'bench' WHERE id = ?", s.id));
    bumpRaid(raidId);
  });
  return getRaid(raidId);
}

function linkDiscord({ code, discordId, discordName }) {
  const row = get('SELECT * FROM link_codes WHERE code = ? AND expires_at > ?', String(code).trim().toUpperCase(), new Date().toISOString());
  if (!row) throw new HttpError(400, 'That link code is invalid or has expired. Generate a new one on the website.');
  return tx(() => {
    const shadow = get('SELECT * FROM users WHERE discord_id = ?', discordId);
    if (shadow && shadow.id !== row.user_id) {
      if (!shadow.is_shadow) throw new HttpError(409, 'This Discord account is already linked to another website account.');
      // Merge the Discord-only account into the real one
      run('UPDATE characters SET user_id = ? WHERE user_id = ?', row.user_id, shadow.id);
      run('UPDATE OR IGNORE signups SET user_id = ? WHERE user_id = ?', row.user_id, shadow.id);
      run('DELETE FROM users WHERE id = ?', shadow.id);
    }
    run('UPDATE users SET discord_id = ?, discord_name = ? WHERE id = ?', discordId, discordName || null, row.user_id);
    run('DELETE FROM link_codes WHERE user_id = ?', row.user_id);
    audit(row.user_id, 'discord.link', discordName);
    return get('SELECT * FROM users WHERE id = ?', row.user_id);
  });
}

function userForDiscord(discordId, discordName, { create = false } = {}) {
  let u = get('SELECT * FROM users WHERE discord_id = ?', discordId);
  if (!u && create) {
    const r = run("INSERT INTO users (display_name, discord_id, discord_name, role, is_shadow) VALUES (?,?,?,'member',1)", discordName || 'Discord user', discordId, discordName || null);
    u = get('SELECT * FROM users WHERE id = ?', r.lastInsertRowid);
  } else if (u && discordName && u.discord_name !== discordName) {
    run('UPDATE users SET discord_name = ? WHERE id = ?', discordName, u.id);
  }
  return u;
}

module.exports = {
  HttpError, ROLE_ORDER, getCharacter, listCharacters, createCharacter, syncCharacter, validSpec,
  getRaid, listRaids, signUp, withdraw, autofill, signupsOpen, linkDiscord, userForDiscord, raidSignups, STATUSES,
};
