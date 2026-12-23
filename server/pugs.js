'use strict';
// Limited accounts. Pending accounts (waiting for an officer) can only set up their account and add or claim their
// characters, so officers can see who they are. Pugs: people from outside the guild who join some raids. A pug account sees only what it needs for those raids:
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
const ACCOUNT = [
  ['GET', /^\/meta$/], ['GET', /^\/item-icon\/\d+$/],
  ['PATCH', /^\/me$/], ['POST', /^\/me\/tour$/], ['POST', /^\/me\/link-code$/], ['DELETE', /^\/me\/discord$/], ['PUT', /^\/me\/avatar$/],
  // their characters (the routes themselves check ownership), and looking them up on the armory to add them
  ['GET', /^\/characters$/], ['POST', /^\/characters$/], ['PATCH', /^\/characters\/\d+$/], ['DELETE', /^\/characters\/\d+$/],
  ['POST', /^\/characters\/\d+\/(claim|sync)$/], ['GET', /^\/armory\/lookup$/],
];
// waiting for approval: their account and characters, and the guild roster to find characters to claim
const PENDING = [...ACCOUNT, ['GET', /^\/guild-roster$/]];
const ALLOW = [
  ...ACCOUNT,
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
  if (!req.user || (req.user.role !== 'pug' && req.user.role !== 'pending')) return next();
  const path = req.path.replace(/\/+$/, '') || '/';
  if (path.startsWith('/auth/')) return next();
  const list = req.user.role === 'pending' ? PENDING : ALLOW;
  for (const [method, re, check] of list) {
    if (req.method !== method && !(method === 'GET' && req.method === 'HEAD')) continue;
    const m = path.match(re);
    if (m && (!check || check(req, m))) return next();
  }
  res.status(403).json({ error: req.user.role === 'pending'
    ? 'Your account is waiting for approval. Until an officer approves it you can add your characters and set up your account.'
    : "Pug accounts can only see the raids they're in, boss pages and strategy boards." });
}

module.exports = { gate, raidIds, inRaid };
