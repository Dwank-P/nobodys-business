// Repeating raids. A series stores the raid's settings and keeps the next few raids scheduled,
// one every N days, so an ongoing weekly (or 3-day, 5-day…) raid never runs out.
const { all, get, run, tx, audit } = require('./db');

const AHEAD = 4;          // how many upcoming raids an ongoing series keeps on the calendar
const MAX_COUNT = 52;     // cap for "after N raids"

function insertRaid(t, startIso, seriesId, userId) {
  const r = run(`INSERT INTO raids (title, instance_id, starts_at, duration_min, size, target_tanks, target_healers, target_dps, description, signups_close_min, discord_channel_id, discord_post, created_by, series_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, t.title, t.instance_id, startIso, t.duration_min, t.size, t.target_tanks, t.target_healers, t.target_dps,
  t.description, t.signups_close_min, t.discord_channel_id, t.discord_post ? 1 : 0, userId, seriesId);
  return Number(r.lastInsertRowid);
}

// Tops up one series: creates raids until AHEAD upcoming ones exist (or its count runs out)
function topUp(s) {
  const t = JSON.parse(s.template);
  const ids = [];
  let next = new Date(s.next_start).getTime(); let remaining = s.remaining;
  let upcoming = get("SELECT COUNT(*) AS n FROM raids WHERE series_id = ? AND starts_at > ? AND status != 'cancelled'", s.id, new Date().toISOString()).n;
  // skip dates already in the past (e.g. the site was offline for a while)
  while (next < Date.now() - 864e5) next += s.every_days * 864e5;
  while (upcoming < AHEAD && (remaining == null || remaining > 0)) {
    ids.push(insertRaid(t, new Date(next).toISOString(), s.id, s.created_by));
    next += s.every_days * 864e5; upcoming++;
    if (remaining != null) remaining--;
  }
  const active = remaining == null || remaining > 0 ? 1 : 0;
  run('UPDATE raid_series SET next_start = ?, remaining = ?, active = ? WHERE id = ?', new Date(next).toISOString(), remaining, active, s.id);
  return ids;
}

// Creates a series from the raid form. count = null means keep going until stopped.
function create(template, startIso, everyDays, count, userId) {
  const every = Math.min(Math.max(Math.round(everyDays) || 7, 1), 90);
  const n = count == null ? null : Math.min(Math.max(Math.round(count) || 1, 1), MAX_COUNT);
  return tx(() => {
    const sid = Number(run('INSERT INTO raid_series (template, every_days, next_start, remaining, created_by) VALUES (?,?,?,?,?)',
      JSON.stringify(template), every, startIso, n, userId).lastInsertRowid);
    // a fixed count is created in full straight away; an ongoing series keeps AHEAD scheduled
    let ids;
    if (n != null) {
      ids = [];
      for (let i = 0; i < n; i++) ids.push(insertRaid(template, new Date(new Date(startIso).getTime() + i * every * 864e5).toISOString(), sid, userId));
      run('UPDATE raid_series SET remaining = 0, active = 0, next_start = ? WHERE id = ?', new Date(new Date(startIso).getTime() + n * every * 864e5).toISOString(), sid);
    } else {
      ids = topUp(get('SELECT * FROM raid_series WHERE id = ?', sid));
    }
    return { series_id: sid, ids };
  });
}

function stop(id, userId) {
  const s = get('SELECT * FROM raid_series WHERE id = ?', id);
  if (!s) return false;
  run('UPDATE raid_series SET active = 0 WHERE id = ?', id);
  audit(userId, 'raid.series_stop', `Stopped repeating "${JSON.parse(s.template).title}"`);
  return true;
}

// Edits to a raid in a series carry forward to raids created later
function updateTemplate(seriesId, fields) {
  const s = get('SELECT * FROM raid_series WHERE id = ?', seriesId);
  if (!s) return;
  const t = { ...JSON.parse(s.template) };
  for (const k of ['title', 'instance_id', 'duration_min', 'size', 'target_tanks', 'target_healers', 'target_dps', 'description', 'signups_close_min', 'discord_channel_id']) if (k in fields) t[k] = fields[k];
  run('UPDATE raid_series SET template = ? WHERE id = ?', JSON.stringify(t), seriesId);
}

function info(seriesId) {
  const s = seriesId && get('SELECT id, every_days, remaining, active FROM raid_series WHERE id = ?', seriesId);
  return s ? { id: s.id, every_days: s.every_days, active: !!s.active, remaining: s.remaining } : null;
}

function tick() {
  for (const s of all('SELECT * FROM raid_series WHERE active = 1')) {
    try { const ids = tx(() => topUp(s)); if (ids.length) console.log(`[series] scheduled ${ids.length} raid(s) for series ${s.id}`); }
    catch (e) { console.warn('[series]', e.message); }
  }
}
function start() { tick(); setInterval(tick, 60 * 60e3); }

module.exports = { create, stop, updateTemplate, info, start, tick };
