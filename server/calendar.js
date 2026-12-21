'use strict';
// Calendar feed: each member can turn on a private link (iCalendar) that calendar apps subscribe to.
// It lists the raids they're signed up for, or every upcoming raid if they choose. The link holds a random token;
// only its hash is stored, and turning it off or making a new one stops the old link working.
const crypto = require('node:crypto');
const { db, all, get, run, getSettings } = require('./db');

db.exec(`CREATE TABLE IF NOT EXISTS calendar_feeds (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  scope TEXT NOT NULL DEFAULT 'mine' CHECK (scope IN ('mine','all')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  used_at TEXT
)`);

const hash = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');

function status(userId) {
  const f = get('SELECT scope, created_at, used_at FROM calendar_feeds WHERE user_id = ?', userId);
  return f ? { enabled: true, scope: f.scope, created_at: f.created_at, used_at: f.used_at } : { enabled: false, scope: 'mine' };
}
// a new link (replacing any old one); the token is only ever shown now
function create(userId, scope = 'mine') {
  const token = crypto.randomBytes(24).toString('base64url');
  run(`INSERT INTO calendar_feeds (user_id, token_hash, scope) VALUES (?,?,?)
    ON CONFLICT(user_id) DO UPDATE SET token_hash = excluded.token_hash, scope = excluded.scope, created_at = datetime('now'), used_at = NULL`,
  userId, hash(token), scope === 'all' ? 'all' : 'mine');
  return token;
}
const setScope = (userId, scope) => run('UPDATE calendar_feeds SET scope = ? WHERE user_id = ?', scope === 'all' ? 'all' : 'mine', userId);
const remove = (userId) => run('DELETE FROM calendar_feeds WHERE user_id = ?', userId);

// iCalendar text helpers
const esc = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const stamp = (d) => new Date(d).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
function fold(line) { // lines over 75 octets continue on the next line after a space
  const out = []; let cur = '';
  for (const ch of line) { if (Buffer.byteLength(cur + ch) > 74) { out.push(cur); cur = ' ' + ch; } else cur += ch; }
  out.push(cur);
  return out.join('\r\n');
}

// the feed for a token, or null if the token isn't valid
function feed(token) {
  const f = get('SELECT * FROM calendar_feeds WHERE token_hash = ?', hash(token));
  if (!f) return null;
  const u = get("SELECT id, role FROM users WHERE id = ? AND role != 'pending'", f.user_id);
  if (!u) return null;
  run("UPDATE calendar_feeds SET used_at = datetime('now') WHERE user_id = ?", f.user_id);
  const s = getSettings();
  const site = (process.env.SITE_URL || '').replace(/\/$/, '');
  const raids = all(`SELECT r.*, i.name AS instance_name,
      (SELECT s.status FROM signups s WHERE s.raid_id = r.id AND s.user_id = ? ORDER BY s.status = 'absent' LIMIT 1) AS my_status,
      (SELECT c.name FROM signups s JOIN characters c ON c.id = s.character_id WHERE s.raid_id = r.id AND s.user_id = ? LIMIT 1) AS my_char
    FROM raids r LEFT JOIN instances i ON i.id = r.instance_id
    WHERE r.starts_at >= strftime('%Y-%m-%dT%H:%M:%fZ','now','-14 days') AND r.starts_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now','+90 days')
    ORDER BY r.starts_at`, u.id, u.id)
    .filter((r) => f.scope === 'all' || (r.my_status && r.my_status !== 'absent'));
  const name = s.guild_name || "Nobody's Business";
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', `PRODID:-//${esc(name)}//Raids//EN`, 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    `X-WR-CALNAME:${esc(`${name} raids`)}`, 'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H'];
  for (const r of raids) {
    const start = new Date(r.starts_at);
    const end = new Date(start.getTime() + (r.duration_min || 180) * 60e3);
    const desc = [r.instance_name, r.my_char ? `You: ${r.my_char}${r.my_status && r.my_status !== 'signed' ? ` (${r.my_status})` : ''}` : 'Not signed up', site ? `${site}/raids/${r.id}` : null].filter(Boolean).join('\n');
    lines.push('BEGIN:VEVENT', `UID:raid-${r.id}@${(site.replace(/^https?:\/\//, '') || 'nobodys-business')}`, `DTSTAMP:${stamp(r.updated_at ? r.updated_at.replace(' ', 'T') + 'Z' : Date.now())}`,
      `DTSTART:${stamp(start)}`, `DTEND:${stamp(end)}`, fold(`SUMMARY:${esc(r.title)}`), fold(`DESCRIPTION:${esc(desc)}`),
      ...(site ? [fold(`URL:${site}/raids/${r.id}`)] : []), `STATUS:${r.status === 'cancelled' ? 'CANCELLED' : 'CONFIRMED'}`, 'TRANSP:OPAQUE', 'END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.join('\r\n') + '\r\n';
}

module.exports = { status, create, setScope, remove, feed };
