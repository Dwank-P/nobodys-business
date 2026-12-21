'use strict';
// A member's history for officers: private notes, and a timeline of raids attended (or missed), loot, points,
// bench time and rank changes.
const { all, get, run } = require('./db');

const charName = (c) => `${c.name}${c.surname ? ` ${c.surname}` : ''}`;
const iso = (sqlTime) => (sqlTime && !sqlTime.includes('T') ? `${sqlTime.replace(' ', 'T')}Z` : sqlTime);

function notes(userId) {
  return all(`SELECT n.id, n.text, n.created_at, n.author_id, u.display_name AS author FROM member_notes n LEFT JOIN users u ON u.id = n.author_id
    WHERE n.user_id = ? ORDER BY n.created_at DESC, n.id DESC`, userId).map((n) => ({ ...n, created_at: iso(n.created_at) }));
}
function addNote(userId, authorId, text) {
  const t = String(text || '').trim().slice(0, 2000);
  if (!t) throw Object.assign(new Error('Write a note first.'), { status: 400 });
  return run('INSERT INTO member_notes (user_id, author_id, text) VALUES (?,?,?)', userId, authorId, t).lastInsertRowid;
}

function history(userId) {
  const user = get('SELECT id, display_name, role, title, discord_name, created_at, last_seen FROM users WHERE id = ?', userId);
  if (!user) return null;
  const chars = all('SELECT id, name, surname, class_id, level, is_main FROM characters WHERE user_id = ? ORDER BY is_main DESC, name', userId);
  const ids = chars.map((c) => c.id);
  const ph = ids.map(() => '?').join(',') || 'NULL';
  const events = [];
  const push = (at, kind, text, extra = {}) => { if (at) events.push({ at: iso(at), kind, text, ...extra }); };

  // raids: attendance where it was taken, otherwise the signup
  const att = all(`SELECT a.raid_id, a.status, a.minutes, a.standby_minutes, a.name, r.title, r.starts_at FROM raid_attendance a JOIN raids r ON r.id = a.raid_id
    WHERE a.character_id IN (${ph}) ORDER BY r.starts_at DESC LIMIT 200`, ...ids);
  const seen = new Set(att.filter((a) => ['present', 'late', 'left_early', 'standby'].includes(a.status)).map((a) => a.raid_id));
  const LABEL = { present: 'Attended', late: 'Late to', left_early: 'Left early from', standby: 'On standby for', absent: 'Absent from', excused: 'Excused from' };
  for (const a of att) push(a.starts_at, 'attendance', `${LABEL[a.status] || a.status} ${a.title}`, { raid_id: a.raid_id, status: a.status, detail: a.minutes ? `${a.minutes} min as ${a.name}` : a.standby_minutes ? `${a.standby_minutes} min standby` : null });
  const signups = all(`SELECT s.raid_id, s.status, s.roster_state, c.name, c.surname, r.title, r.starts_at,
      EXISTS (SELECT 1 FROM raid_attendance x WHERE x.raid_id = r.id) AS tracked
    FROM signups s JOIN raids r ON r.id = s.raid_id JOIN characters c ON c.id = s.character_id
    WHERE s.user_id = ? AND r.starts_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now') AND r.status != 'cancelled' ORDER BY r.starts_at DESC LIMIT 200`, userId);
  const noted = new Set(att.map((a) => a.raid_id));
  for (const s of signups) {
    if (s.tracked && !seen.has(s.raid_id) && ['signed', 'late'].includes(s.status) && !noted.has(s.raid_id)) push(s.starts_at, 'noshow', `No-show for ${s.title}`, { raid_id: s.raid_id, detail: `signed up as ${charName(s)}` });
    else if (s.roster_state === 'bench' && !noted.has(s.raid_id)) push(s.starts_at, 'bench', `Benched for ${s.title}`, { raid_id: s.raid_id, detail: charName(s) });
    else if (s.status === 'absent' && !noted.has(s.raid_id)) push(s.starts_at, 'absent', `Said they couldn't make ${s.title}`, { raid_id: s.raid_id });
  }

  // points and loot
  const ledger = all(`SELECT l.at, l.kind, l.reason, l.amount, l.item_id, l.boss, l.note, l.uid, c.name, c.surname, i.name AS item_name, r.title AS raid_title
    FROM dkp_ledger l LEFT JOIN characters c ON c.id = l.character_id LEFT JOIN wow_items i ON i.id = l.item_id LEFT JOIN raids r ON r.id = l.raid_id
    WHERE l.character_id IN (${ph}) ORDER BY l.at DESC LIMIT 300`, ...ids);
  for (const l of ledger) {
    if (l.item_id && l.kind === 'spend') push(l.at, 'loot', `Won ${l.item_name || `item ${l.item_id}`}`, { item_id: l.item_id, detail: `${Math.abs(l.amount)} DKP${l.raid_title ? ` · ${l.raid_title}` : ''}` });
    else {
      const why = l.boss || l.note || { on_time: 'on time', raid_end: 'raid end', interval: 'time in raid', standby: 'standby', decay: 'decay', zero_sum: 'zero-sum share', manual: 'adjustment' }[l.reason] || l.reason;
      push(l.at, 'points', `${l.kind === 'reversal' ? 'Undone: ' : ''}${l.amount > 0 ? '+' : ''}${l.amount} DKP · ${why}`, { amount: l.amount });
    }
  }
  // loot from rolls, soft reserves and council (when those raids hand it out)
  try {
    for (const x of all(`SELECT h.at, h.item_id, h.mode, h.note, i.name AS item_name, r.title FROM loot_history h LEFT JOIN wow_items i ON i.id = h.item_id LEFT JOIN raids r ON r.id = h.raid_id
      WHERE h.character_id IN (${ph}) ORDER BY h.at DESC LIMIT 200`, ...ids)) {
      push(x.at, 'loot', `Won ${x.item_name || `item ${x.item_id}`}`, { item_id: x.item_id, detail: [{ roll: 'roll', softres: 'soft reserve', council: 'loot council', dkp: 'DKP' }[x.mode] || x.mode, x.note, x.title].filter(Boolean).join(' · ') });
    }
  } catch { /* no loot history yet */ }
  // rank and title changes
  for (const a of all("SELECT created_at, action, details FROM audit_log WHERE subject_user_id = ? AND action IN ('user.role','user.title') ORDER BY id DESC LIMIT 50", userId)) {
    push(a.created_at, 'rank', a.action === 'user.role' ? `Site role: ${String(a.details).split(': ').pop().replace(/_/g, ' ')}` : `Title: ${String(a.details).split(': ').pop()}`);
  }
  push(user.created_at, 'joined', 'Joined the site');
  for (const n of notes(userId)) push(n.created_at, 'note', n.text, { author: n.author, note_id: n.id, author_id: n.author_id });

  events.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return { user: { ...user, created_at: iso(user.created_at) }, characters: chars.map((c) => ({ ...c, full_name: charName(c) })), notes: notes(userId), timeline: events.slice(0, 300) };
}

module.exports = { history, notes, addNote };
