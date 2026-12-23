'use strict';
// Pugs: people from outside the guild who join some raids. A pug account sees only what it needs for those raids:
// boss pages and notes, strategy boards (to watch, not edit), its own characters, and the raids one of its characters
// is in (where it can set its status and soft reserve). Everything else is refused here, before any route runs, so a
// new route is closed to pugs unless it's added below.
const { all, get } = require('./db');

// raids a pug is in: signed up themselves, or one of their characters was added
function raidIds(userId) {
  return new Set(all(`SELECT DISTINCT s.raid_id FROM signups s LEFT JOIN characters c ON c.id = s.character_id
    WHERE s.user_id = ? OR c.user_id = ?`, userId, userId).map((r) => r.raid_id));
}
const inRaid = (userId, raidId) => !!get(`SELECT 1 FROM signups s LEFT JOIN characters c ON c.id = s.character_id
  WHERE s.raid_id = ? AND (s.user_id = ? OR c.user_id = ?) LIMIT 1`, raidId, userId, userId);

// [method, path pattern, check?] — check(req, match) must also pass when given
const ALLOW = [
  ['GET', /^\/meta$/], ['GET', /^\/item-icon\/\d+$/],
  ['PATCH', /^\/me$/], ['POST', /^\/me\/tour$/], ['POST', /^\/me\/link-code$/], ['DELETE', /^\/me\/discord$/], ['PUT', /^\/me\/avatar$/],
  // their characters (the routes themselves check ownership)
  ['GET', /^\/characters$/], ['POST', /^\/characters$/], ['PATCH', /^\/characters\/\d+$/], ['DELETE', /^\/characters\/\d+$/],
  ['POST', /^\/characters\/\d+\/(claim|sync)$/],
  // bosses, notes and strategy boards, to read (plus their own private notes)
  ['GET', /^\/bosses$/], ['GET', /^\/bosses-overview$/], ['GET', /^\/bosses\/\d+\/detail$/], ['PUT', /^\/bosses\/\d+\/my-note$/],
  ['GET', /^\/backdrops$/], ['GET', /^\/live$/], ['GET', /^\/live\/[\w-]+$/], ['GET', /^\/live\/[\w-]+\/stream$/],
  ['GET', /^\/strategies$/], ['GET', /^\/strategies\/\d+$/],
  // raids: the list is filtered to theirs in the route; a raid only when they're in it
  ['GET', /^\/raids$/],
  ['GET', /^\/raids\/(\d+)$/, (req, m) => inRaid(req.user.id, Number(m[1]))],
  ['GET', /^\/raids\/(\d+)\/loot-items$/, (req, m) => inRaid(req.user.id, Number(m[1]))],
  ['PUT', /^\/raids\/(\d+)\/softres$/, (req, m) => inRaid(req.user.id, Number(m[1]))],
  ['POST', /^\/raids\/(\d+)\/signup$/, (req, m) => inRaid(req.user.id, Number(m[1]))],
  ['DELETE', /^\/raids\/(\d+)\/signup$/, (req, m) => inRaid(req.user.id, Number(m[1]))],
];

function gate(req, res, next) {
  if (!req.user || req.user.role !== 'pug') return next();
  const path = req.path.replace(/\/+$/, '') || '/';
  if (path.startsWith('/auth/')) return next();
  for (const [method, re, check] of ALLOW) {
    if (req.method !== method && !(method === 'GET' && req.method === 'HEAD')) continue;
    const m = path.match(re);
    if (m && (!check || check(req, m))) return next();
  }
  res.status(403).json({ error: "Pug accounts can only see the raids they're in, boss pages and strategy boards." });
}

module.exports = { gate, raidIds, inRaid };
