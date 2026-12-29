// Repeating raids. A series stores the raid's settings and keeps the next few raids scheduled,
// one every N days, so an ongoing weekly (or 3-day, 5-day…) raid never runs out.
const { all, get, run, tx, audit, bumpRaid } = require('./db');

const AHEAD = 4;          // how many upcoming raids an ongoing series keeps on the calendar
const MAX_COUNT = 52;     // cap for "after N raids"

// per-raid settings stored outside the main columns list: reminder and loot rules
const EXTRAS = ['remind_min', 'loot_mode', 'sr_count', 'sr_remind_min'];
function setExtras(id, t) {
  run('UPDATE raids SET remind_min = ?, loot_mode = ?, sr_count = ?, sr_remind_min = ? WHERE id = ?', t.remind_min ?? null, t.loot_mode ?? null, t.sr_count ?? null, t.sr_remind_min ?? null, id);
}
function insertRaid(t, startIso, seriesId, userId) {
  const r = run(`INSERT INTO raids (title, instance_id, starts_at, duration_min, size, target_tanks, target_healers, target_dps, description, signups_close_min, discord_channel_id, discord_post, created_by, series_id, post_before_hours)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, t.title, t.instance_id, startIso, t.duration_min, t.size, t.target_tanks, t.target_healers, t.target_dps,
  t.description, t.signups_close_min, t.discord_channel_id, t.discord_post ? 1 : 0, userId, seriesId, t.post_before_hours ?? null);
  setExtras(Number(r.lastInsertRowid), t);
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
  template = { ...template }; delete template.starts_at; // each date has its own start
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
  for (const k of ['title', 'instance_id', 'duration_min', 'size', 'target_tanks', 'target_healers', 'target_dps', 'description', 'signups_close_min', 'discord_channel_id', 'post_before_hours', ...EXTRAS]) if (k in fields) t[k] = fields[k];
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

const FIELDS = ['title', 'instance_id', 'duration_min', 'size', 'target_tanks', 'target_healers', 'target_dps', 'description', 'signups_close_min', 'discord_channel_id', 'post_before_hours', ...EXTRAS];

// The parent: its settings plus every raid it owns
function detail(id) {
  const s = get('SELECT * FROM raid_series WHERE id = ?', id);
  if (!s) return null;
  const t = JSON.parse(s.template); delete t.starts_at;
  const raids = all(`SELECT r.id, r.title, r.starts_at, r.status, r.description, r.series_custom,
      (SELECT COUNT(*) FROM signups x WHERE x.raid_id = r.id AND x.status != 'absent') AS signup_count, r.size
    FROM raids r WHERE r.series_id = ? ORDER BY r.starts_at`, id);
  return { id: s.id, every_days: s.every_days, active: !!s.active, remaining: s.remaining, next_start: s.next_start, template: t, raids };
}

// Editing the parent: settings go to every upcoming raid in the series (and future ones).
// Dates whose time or notes were changed by hand keep their own time and notes.
// shift_ms moves the time of day; every_days re-spaces the upcoming dates from the first one.
function update(id, fields, { shiftMs = 0, everyDays = null, resetCustom = false } = {}, userId = null) {
  const s = get('SELECT * FROM raid_series WHERE id = ?', id);
  if (!s) return null;
  const t = { ...JSON.parse(s.template) };
  for (const k of FIELDS) if (k in fields) t[k] = fields[k];
  const every = everyDays ? Math.min(Math.max(Math.round(everyDays), 1), 90) : s.every_days;
  const now = new Date().toISOString();
  const { local } = require('./tz');
  const before = all('SELECT id, starts_at FROM raids WHERE series_id = ? AND starts_at > ? ORDER BY starts_at', id, now);
  let reset = 0;
  tx(() => {
    // hand-edited dates back in line: same time of day as the first date, on the nearest date in the series' rhythm
    if (resetCustom) {
      const up = all('SELECT * FROM raids WHERE series_id = ? AND starts_at > ? ORDER BY starts_at', id, now);
      const anchor = up.find((r) => !r.series_custom) || up[0];
      for (const r of up) {
        if (!r.series_custom) continue;
        const a = new Date(anchor.starts_at).getTime();
        const k = Math.round((new Date(r.starts_at).getTime() - a) / (s.every_days * 864e5));
        run('UPDATE raids SET series_custom = 0, starts_at = ?, description = ? WHERE id = ?', new Date(a + k * s.every_days * 864e5).toISOString(), t.description ?? null, r.id);
        reset++;
      }
    }
    const upcoming = all('SELECT * FROM raids WHERE series_id = ? AND starts_at > ? ORDER BY starts_at', id, now);
    let base = null; let last = null; let n = 0;
    upcoming.forEach((r) => {
      let start = new Date(r.starts_at).getTime();
      if (!r.series_custom) {
        if (shiftMs) start += shiftMs;
        // re-space the plain dates from the first one; hand-moved dates stay where they are
        if (every !== s.every_days) { if (base == null) base = start; else start = base + n * every * 864e5; }
        n++;
        run(`UPDATE raids SET title=?, instance_id=?, starts_at=?, duration_min=?, size=?, target_tanks=?, target_healers=?, target_dps=?, description=?, signups_close_min=?, discord_channel_id=?, post_before_hours=? WHERE id = ?`,
          t.title, t.instance_id, new Date(start).toISOString(), t.duration_min, t.size, t.target_tanks, t.target_healers, t.target_dps, t.description, t.signups_close_min, t.discord_channel_id, t.post_before_hours ?? null, r.id);
      } else {
        run(`UPDATE raids SET title=?, instance_id=?, duration_min=?, size=?, target_tanks=?, target_healers=?, target_dps=?, signups_close_min=?, discord_channel_id=?, post_before_hours=? WHERE id = ?`,
          t.title, t.instance_id, t.duration_min, t.size, t.target_tanks, t.target_healers, t.target_dps, t.signups_close_min, t.discord_channel_id, t.post_before_hours ?? null, r.id);
      }
      setExtras(r.id, t);
      bumpRaid(r.id); // the Discord post updates too
      if (last == null || start > last) last = start;
    });
    let next = new Date(s.next_start).getTime() + shiftMs;
    if (every !== s.every_days || last != null) next = last != null ? last + every * 864e5 : next;
    run('UPDATE raid_series SET template = ?, every_days = ?, next_start = ? WHERE id = ?', JSON.stringify(t), every, new Date(next).toISOString(), id);
  });
  // the activity log says what moved: "first date Wed 23 Dec, 8:00 pm AEDT → Wed 23 Dec, 7:30 pm AEDT"
  const after = all('SELECT id, starts_at, series_custom FROM raids WHERE series_id = ? AND starts_at > ? ORDER BY starts_at', id, now);
  const notes = [];
  const b0 = before[0]; const a0 = b0 && after.find((r) => r.id === b0.id);
  if (b0 && a0 && a0.starts_at !== b0.starts_at) notes.push(`first date ${local(b0.starts_at)} → ${local(a0.starts_at)}`);
  if (every !== s.every_days) notes.push(`every ${s.every_days} → ${every} days`);
  if (reset) notes.push(`${reset} hand-edited date${reset === 1 ? '' : 's'} brought back in line`);
  const kept = after.filter((r) => r.series_custom).map((r) => local(r.starts_at));
  if (kept.length) notes.push(`kept their own time: ${kept.join(', ')}`);
  audit(userId, 'raid.series_update', `${t.title}${notes.length ? `: ${notes.join('; ')}` : ''}`);
  return detail(id);
}

module.exports = { setExtras, create, stop, updateTemplate, info, detail, update, start, tick };
