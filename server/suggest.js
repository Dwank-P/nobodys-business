'use strict';
// Roster suggestions: who goes in, which team and group, and why. Used by Auto-fill (preview, then apply).
//   priority: signed up > running late > tentative; then attendance, then a boost for people benched recently
//   (so the bench rotates), minus no-shows; earlier signups break ties.
//   each team gets its composition targets, then key class buffs are covered by swapping in a benched player
//   of the same role where one is available.
//   flex: a player's flex spec (another role they can play) is used only when a role is short after everyone's main spec.
//   groups: tanks and healers spread out, a shaman in each melee group where possible, melee at the front, ranged at the back.
const { all, get } = require('./db');

const BUFFS = [
  ['priest', 'Fortitude'], ['mage', 'Intellect'], ['druid', 'Mark of the Wild'], ['warrior', 'Battle Shout'],
  ['paladin', 'Blessings', 'shaman'], ['warlock', 'Healthstones and curses'], ['hunter', 'Trueshot Aura'],
];

function context(raid) {
  const att = require('./attendance').stats();
  const byUser = new Map(att.members.filter((m) => m.user_id).map((m) => [m.user_id, m]));
  // benched (or on standby) last time this series ran
  const prev = raid.series_id ? get("SELECT id FROM raids WHERE series_id = ? AND starts_at < ? AND status != 'cancelled' ORDER BY starts_at DESC LIMIT 1", raid.series_id, raid.starts_at) : null;
  const benchedLast = new Set(prev ? [
    ...all("SELECT user_id FROM signups WHERE raid_id = ? AND roster_state = 'bench' AND user_id IS NOT NULL", prev.id).map((r) => r.user_id),
    ...all("SELECT c.user_id FROM raid_attendance a JOIN characters c ON c.id = a.character_id WHERE a.raid_id = ? AND a.status = 'standby' AND c.user_id IS NOT NULL", prev.id).map((r) => r.user_id),
  ] : []);
  return { byUser, benchedLast, tracked: att.tracked };
}

function score(s, ctx) {
  const why = [];
  let n = { signed: 100, late: 85, tentative: 60 }[s.status] ?? 0;
  if (s.status === 'late') why.push('running late');
  if (s.status === 'tentative') why.push('tentative');
  const a = s.user_id ? ctx.byUser.get(s.user_id) : null;
  if (a && a.pct != null) { n += a.pct * 0.3; if (a.pct < 60) why.push(`${a.pct}% attendance`); } else n += 15;
  if (a) {
    if (a.benched) { n += Math.min(30, a.benched * 10); why.push(`benched ${a.benched}× recently`); }
    if (a.no_shows) { n -= Math.min(30, a.no_shows * 10); why.push(`${a.no_shows} no-show${a.no_shows === 1 ? '' : 's'}`); }
  }
  if (s.user_id && ctx.benchedLast.has(s.user_id)) { n += 20; why.push('benched last time'); }
  return { n, why };
}

function plan(raid) {
  const G = Math.ceil(raid.size / 5);
  const T = Math.max(1, raid.team_count || 1);
  const ctx = context(raid);
  const pool = raid.signups.filter((s) => ['signed', 'late', 'tentative'].includes(s.status)).map((s) => {
    const sc = score(s, ctx);
    const main = s.main_role || s.role;
    return { s, score: sc.n, why: sc.why, cls: String(s.class_name || '').toLowerCase(), note: null, role: main, flexRole: s.flex_role && s.flex_role !== main ? s.flex_role : null, flex: false };
  });
  pool.sort((a, b) => b.score - a.score || a.s.created_at.localeCompare(b.s.created_at));
  // one person, one spot: alts of someone already chosen wait on the bench
  const teams = Array.from({ length: T }, () => []);
  const usedSignup = new Set(); const usedUser = new Set();
  const free = (p) => !usedSignup.has(p.s.id) && !(p.s.user_id && usedUser.has(p.s.user_id));
  const take = (t, p) => { teams[t].push(p); usedSignup.add(p.s.id); if (p.s.user_id) usedUser.add(p.s.user_id); };
  const deal = (match, target) => {
    for (let round = 0; round < target; round++) {
      for (let t = 0; t < T; t++) {
        const p = pool.find((x) => free(x) && match(x));
        if (!p) return;
        take(t, p);
      }
    }
  };
  const isDps = (r) => r === 'melee' || r === 'ranged';
  // main specs first; then flex players fill what a role is still short of (per team)
  const fill = (match, target) => {
    deal((p) => match(p.role), target);
    for (let t = 0; t < T; t++) {
      while (teams[t].filter((p) => match(p.role)).length < target && teams[t].length < raid.size) {
        const p = pool.find((x) => free(x) && x.flexRole && match(x.flexRole));
        if (!p) break;
        p.role = p.flexRole; p.flex = true; p.note = `flex: plays ${p.s.flex_spec_name || p.flexRole}`;
        take(t, p);
      }
    }
  };
  fill((r) => r === 'tank', raid.target_tanks);
  fill((r) => r === 'healer', raid.target_healers);
  fill(isDps, raid.target_dps);
  // spare spots: whoever is left, highest priority first, to the emptiest team
  for (const p of pool) {
    if (!free(p)) continue;
    const t = teams.map((x, k) => [x.length, k]).filter(([n]) => n < raid.size).sort((a, b) => a[0] - b[0])[0];
    if (!t) break;
    take(t[1], p);
  }

  // class buffs: if a team lacks a class someone on the bench could bring, swap them in for the lowest-priority
  // player of the same role whose class the team has twice or more
  const buffs = teams.map((team) => {
    const missing = [];
    for (const [cls, buff, alt] of BUFFS) {
      const has = (c) => team.some((p) => p.cls === c);
      if (has(cls) || (alt && has(alt))) continue;
      const cand = pool.find((x) => free(x) && (x.cls === cls || x.cls === alt));
      const counts = {}; team.forEach((p) => { counts[p.cls] = (counts[p.cls] || 0) + 1; });
      const out = cand && [...team].reverse().find((p) => p.role === cand.role && counts[p.cls] >= 2 && !BUFFS.some(([c, , a2]) => (p.cls === c || p.cls === a2) && counts[p.cls] === 1));
      if (cand && out) {
        team.splice(team.indexOf(out), 1, cand);
        usedSignup.delete(out.s.id); if (out.s.user_id) usedUser.delete(out.s.user_id);
        usedSignup.add(cand.s.id); if (cand.s.user_id) usedUser.add(cand.s.user_id);
        cand.note = `brings ${buff}`; out.benchNote = `swapped out so the team has ${buff}`;
      } else missing.push(buff);
    }
    return { missing };
  });

  // groups of five
  const placed = [];
  teams.forEach((chosen, t) => {
    const groups = Array.from({ length: G }, () => []);
    const place = (p, startAt = 0) => {
      for (let k = 0; k < G; k++) { const g = (startAt + k) % G; if (groups[g].length < 5) { groups[g].push(p); return true; } }
      return false;
    };
    const left = new Set(chosen);
    const takeRole = (f) => chosen.filter((p) => left.has(p) && f(p)).map((p) => { left.delete(p); return p; });
    takeRole((p) => p.role === 'tank').forEach((p, i) => place(p, i % G));
    const melee = chosen.filter((p) => p.role === 'melee').length;
    const meleeGroups = Math.max(1, Math.ceil(melee / 4));
    takeRole((p) => p.cls === 'shaman').forEach((p, i) => place(p, i % meleeGroups)); // windfury and friends with the melee
    takeRole((p) => p.role === 'healer').forEach((p, i) => place(p, (G - 1 - i % G + G) % G));
    takeRole((p) => p.role === 'melee').forEach((p) => place(p, 0));
    takeRole(() => true).forEach((p, i) => place(p, G - 1 - (i % G)));
    groups.forEach((g, gi) => g.forEach((p, pi) => placed.push({ p, group: t * G + gi + 1, pos: pi, team: t + 1 })));
  });

  const ids = new Set(placed.map((x) => x.p.s.id));
  const bench = raid.signups.filter((s) => s.status !== 'absent' && !ids.has(s.id)).map((s) => {
    const p = pool.find((x) => x.s.id === s.id);
    let reason = p?.benchNote || null;
    if (!reason && p && s.user_id && teams.some((tm) => tm.some((x) => x.s.user_id === s.user_id))) reason = 'their other character is in';
    if (!reason) reason = p ? (p.why.length ? p.why.join(', ') : `over the ${p.role} target`) : s.status;
    return { id: s.id, name: s.full_name, class_name: s.class_name, class_color: s.class_color, role: s.main_role || s.role, reason };
  });
  return {
    teams: teams.map((_, t) => ({
      team: t + 1, missing_buffs: buffs[t].missing,
      groups: Array.from({ length: G }, (_, g) => placed.filter((x) => x.team === t + 1 && x.group === t * G + g + 1).map((x) => ({
        id: x.p.s.id, name: x.p.s.full_name, class_name: x.p.s.class_name, class_color: x.p.s.class_color, role: x.p.role, flex: x.p.flex, note: x.p.note || (x.p.why.includes('benched last time') ? 'benched last time' : null),
      }))),
    })),
    bench, placed: placed.map((x) => ({ id: x.p.s.id, group: x.group, pos: x.pos, flex: x.p.flex })), attendance_tracked: ctx.tracked,
  };
}

module.exports = { plan, BUFFS };
