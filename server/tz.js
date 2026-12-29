'use strict';
// The guild's time zone (Admin → Settings), for showing times to people and AI agents in local time
const { getSettings } = require('./db');

const valid = (z) => { try { new Intl.DateTimeFormat('en', { timeZone: z }); return true; } catch { return false; } };
const zone = () => { const z = getSettings().timezone; return z && valid(z) ? z : 'UTC'; };

// "Sun 27 Dec 2026, 7:30 pm AEDT"
function local(iso, z = zone()) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-AU', { timeZone: z, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true, timeZoneName: 'short' })
    .formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.weekday} ${p.day} ${p.month} ${p.year}, ${p.hour}:${p.minute} ${String(p.dayPeriod || '').toLowerCase()} ${p.timeZoneName}`.replace(/\s+/g, ' ').trim();
}

// wall-clock parts of a moment in a zone
function parts(iso, z = zone()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: z, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', weekday: 'short' })
    .formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour % 24, mi: +p.minute, wd: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday) };
}
// a local wall-clock time in a zone → the UTC moment (handles daylight saving)
function toUtc(y, m, d, h, mi, z = zone()) {
  let t = Date.UTC(y, m - 1, d, h, mi);
  for (let i = 0; i < 3; i++) {
    const p = parts(new Date(t).toISOString(), z);
    const diff = Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi) - Date.UTC(y, m - 1, d, h, mi);
    if (!diff) break;
    t -= diff;
  }
  return new Date(t).toISOString();
}

module.exports = { zone, valid, local, parts, toUtc };
