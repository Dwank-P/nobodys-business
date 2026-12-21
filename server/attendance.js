'use strict';
// Raid attendance: recorded by the addon during the raid (uploaded with the DKP log), or set by an officer.
// Stats per member over a window of weeks: raids attended, late, left early, no-shows (signed up but not there), benched.
const { all, get, run, tx, getSettings } = require('./db');
const { findCharacter } = require('./dkp');

const ATTENDED = ['present', 'late', 'left_early', 'standby'];
const STATUSES = ['present', 'late', 'left_early', 'standby', 'absent', 'excused'];

function config() {
  const s = getSettings();
  const num = (v, d, lo, hi) => { const n = Number(v); return Number.isFinite(n) && v !== '' && v != null ? Math.min(hi, Math.max(lo, Math.round(n))) : d; };
  return {
    late_min: num(s.attendance_late_min, 10, 0, 120), // joined this long after the start = late
    left_min: num(s.attendance_left_min, 20, 0, 240), // left this long before the end = left early
    weeks: num(s.attendance_weeks, 8, 1, 52), // stats look back this far
  };
}

const iso = (t) => (t ? new Date(t * 1000).toISOString() : null);

// from the addon log (version 2): { started, list: [{ name, first, last, mins, standby }] }
function importAddon(raidId, att) {
  const raid = get('SELECT * FROM raids WHERE id = ?', raidId);
  if (!raid || !att?.list?.length) return { rows: 0 };
  const cfg = config();
  const start = Date.parse(raid.starts_at) / 1000;
  const end = Math.max(...att.list.map((a) => a.last || 0));
  let rows = 0;
  tx(() => {
    for (const a of att.list) {
      if (!a.name) continue;
      let status = 'present';
      if (!a.mins && a.standby) status = 'standby';
      else if (a.first && a.first > start + cfg.late_min * 60) status = 'late';
      else if (a.last && a.last < end - cfg.left_min * 60) status = 'left_early';
      const cid = findCharacter(a.name);
      const prev = get('SELECT manual FROM raid_attendance WHERE raid_id = ? AND name = ?', raidId, a.name);
      run(`INSERT INTO raid_attendance (raid_id, name, character_id, first_at, last_at, minutes, standby_minutes, status) VALUES (?,?,?,?,?,?,?,?)
        ON CONFLICT(raid_id, name) DO UPDATE SET character_id = COALESCE(excluded.character_id, character_id),
          first_at = CASE WHEN first_at IS NULL OR excluded.first_at < first_at THEN excluded.first_at ELSE first_at END,
          last_at = CASE WHEN last_at IS NULL OR excluded.last_at > last_at THEN excluded.last_at ELSE last_at END,
          minutes = MAX(minutes, excluded.minutes), standby_minutes = MAX(standby_minutes, excluded.standby_minutes),
          status = CASE WHEN manual = 1 THEN status ELSE excluded.status END, updated_at = datetime('now')`,
      raidId, a.name, cid, iso(a.first), iso(a.last), a.mins || 0, a.standby || 0, status);
      rows += prev ? 0 : 1;
    }
  });
  return { rows, total: att.list.length };
}

// an officer sets someone's attendance by hand (or clears it with status null)
function setManual(raidId, { character_id, name, status }) {
  const c = character_id ? get("SELECT id, name, COALESCE(surname, '') AS surname FROM characters WHERE id = ?", character_id) : null;
  const key = c ? `${c.name}${c.surname ? ` ${c.surname}` : ''}` : String(name || '').trim();
  if (!key) throw Object.assign(new Error('Who?'), { status: 400 });
  // an addon row for the same character may use a shorter name; update that one if so
  const existing = c && get('SELECT name FROM raid_attendance WHERE raid_id = ? AND character_id = ?', raidId, c.id);
  const rowName = existing ? existing.name : key;
  if (!status) { run('DELETE FROM raid_attendance WHERE raid_id = ? AND name = ?', raidId, rowName); return; }
  if (!STATUSES.includes(status)) throw Object.assign(new Error('Unknown status.'), { status: 400 });
  run(`INSERT INTO raid_attendance (raid_id, name, character_id, status, manual) VALUES (?,?,?,?,1)
    ON CONFLICT(raid_id, name) DO UPDATE SET status = excluded.status, manual = 1, character_id = COALESCE(excluded.character_id, character_id), updated_at = datetime('now')`,
  raidId, rowName, c ? c.id : findCharacter(key), status);
}

// one raid: who was there, plus who signed up and didn't show
function forRaid(raidId) {
  const rows = all(`SELECT a.*, c.user_id, c.class_id, c.name AS char_name, c.surname FROM raid_attendance a LEFT JOIN characters c ON c.id = a.character_id
    WHERE a.raid_id = ? ORDER BY a.name`, raidId);
  const tracked = rows.length > 0;
  const seenChars = new Set(rows.map((r) => r.character_id).filter(Boolean));
  const seenUsers = new Set(rows.filter((r) => ATTENDED.includes(r.status)).map((r) => r.user_id).filter(Boolean));
  const signups = all(`SELECT s.character_id, s.user_id, s.status, s.roster_state, c.name, c.surname, c.class_id FROM signups s JOIN characters c ON c.id = s.character_id
    WHERE s.raid_id = ?`, raidId);
  const noShows = tracked ? signups.filter((s) => ['signed', 'late'].includes(s.status) && !seenChars.has(s.character_id) && !(s.user_id && seenUsers.has(s.user_id))) : [];
  return { tracked, rows, no_shows: noShows.map((s) => ({ character_id: s.character_id, name: `${s.name}${s.surname ? ` ${s.surname}` : ''}`, class_id: s.class_id, roster_state: s.roster_state })) };
}

// stats per account: a member's characters together (or an unowned character on its own)
function stats({ userId = null } = {}) {
  const cfg = config();
  const raids = all(`SELECT r.id, r.starts_at FROM raids r WHERE r.status != 'cancelled' AND r.starts_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now')
    AND r.starts_at >= strftime('%Y-%m-%dT%H:%M:%fZ','now', ?) AND EXISTS (SELECT 1 FROM raid_attendance a WHERE a.raid_id = r.id) ORDER BY r.starts_at`, `-${cfg.weeks * 7} days`);
  if (!raids.length) return { tracked: 0, weeks: cfg.weeks, members: [] };
  const ids = raids.map((r) => r.id);
  const ph = ids.map(() => '?').join(',');
  const acct = "CASE WHEN c.user_id IS NOT NULL THEN 'u' || c.user_id ELSE 'c' || c.id END";
  const att = all(`SELECT a.raid_id, a.status, ${acct} AS acct FROM raid_attendance a JOIN characters c ON c.id = a.character_id WHERE a.raid_id IN (${ph})`, ...ids);
  const sig = all(`SELECT s.raid_id, s.status, s.roster_state, ${acct} AS acct FROM signups s JOIN characters c ON c.id = s.character_id WHERE s.raid_id IN (${ph})`, ...ids);
  const m = new Map();
  const of = (a) => { if (!m.has(a)) m.set(a, { acct: a, raids: new Map(), signed: new Set(), bench: new Set() }); return m.get(a); };
  const rank = { present: 6, late: 5, left_early: 4, standby: 3, excused: 2, absent: 1 };
  for (const a of att) { const x = of(a.acct); const cur = x.raids.get(a.raid_id); if (!cur || rank[a.status] > rank[cur]) x.raids.set(a.raid_id, a.status); }
  for (const s of sig) {
    const x = of(s.acct);
    if (['signed', 'late'].includes(s.status)) x.signed.add(s.raid_id);
    if (s.roster_state === 'bench') x.bench.add(s.raid_id);
  }
  const lastAt = Object.fromEntries(raids.map((r) => [r.id, r.starts_at]));
  let members = [...m.values()].map((x) => {
    const st = [...x.raids.values()];
    const attended = st.filter((s) => ATTENDED.includes(s)).length;
    const excused = st.filter((s) => s === 'excused').length;
    const noShows = [...x.signed].filter((r) => !x.raids.has(r) || x.raids.get(r) === 'absent').length;
    const benched = new Set([...x.bench, ...[...x.raids].filter(([, s]) => s === 'standby').map(([r]) => r)]).size;
    const counted = raids.length - excused;
    const last = [...x.raids].filter(([, s]) => ATTENDED.includes(s)).map(([r]) => lastAt[r]).sort().pop() || null;
    return {
      account: x.acct, user_id: x.acct[0] === 'u' ? Number(x.acct.slice(1)) : null, character_id: x.acct[0] === 'c' ? Number(x.acct.slice(1)) : null,
      attended, counted, pct: counted > 0 ? Math.round((attended / counted) * 100) : null,
      late: st.filter((s) => s === 'late').length, left_early: st.filter((s) => s === 'left_early').length,
      no_shows: noShows, benched, excused, last_raid: last,
    };
  });
  // names
  for (const x of members) {
    if (x.user_id) {
      const u = get('SELECT display_name FROM users WHERE id = ?', x.user_id);
      const main = get("SELECT name, COALESCE(surname,'') AS surname, class_id FROM characters WHERE user_id = ? ORDER BY is_main DESC, id LIMIT 1", x.user_id);
      x.name = main ? `${main.name}${main.surname ? ` ${main.surname}` : ''}` : u?.display_name || 'Member';
      x.class_id = main?.class_id ?? null; x.display_name = u?.display_name || null;
    } else {
      const c = get("SELECT name, COALESCE(surname,'') AS surname, class_id FROM characters WHERE id = ?", x.character_id);
      x.name = c ? `${c.name}${c.surname ? ` ${c.surname}` : ''}` : '?'; x.class_id = c?.class_id ?? null;
    }
  }
  if (userId) members = members.filter((x) => x.user_id === userId);
  members.sort((a, b) => (b.pct ?? -1) - (a.pct ?? -1) || a.name.localeCompare(b.name));
  return { tracked: raids.length, weeks: cfg.weeks, members };
}

// one account's attendance % (for roster suggestions and bench rotation); null if no tracked raids
function pctOf(userId) { return stats({ userId }).members[0]?.pct ?? null; }

module.exports = { config, importAddon, setManual, forRaid, stats, pctOf, STATUSES, ATTENDED };
