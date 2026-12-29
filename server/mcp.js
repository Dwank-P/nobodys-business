'use strict';
// AI agents' MCP connector: https://<site>/mcp/<secret>, one secret per agent (see agents.js).
// Each agent sees the tools its member's role allows. "Read" agents only look; "act" agents can also make
// the changes their member could make, which go through the site's own API and permission checks.
const crypto = require('node:crypto');
const express = require('express');
const { z } = require('zod');
const { all, get, getSettings, audit } = require('./db');

// ---------- log capture (the last lines the server printed, secrets masked) ----------
const LOG_MAX = 1500;
const logLines = [];
const mask = (s) => String(s)
  .replace(/[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{20,}/g, '[token]') // Discord-style tokens
  .replace(/(Bearer|token=|secret=|password=)\s*[^\s&"']+/gi, '$1[hidden]')
  .replace(/\/mcp\/[A-Za-z0-9_-]+/g, '/mcp/[hidden]');
for (const level of ['log', 'warn', 'error']) {
  const orig = console[level].bind(console);
  console[level] = (...args) => {
    try {
      logLines.push(`${new Date().toISOString()} ${level === 'log' ? 'info' : level} ${mask(args.map((a) => (a instanceof Error ? a.stack || a.message : typeof a === 'string' ? a : JSON.stringify(a))).join(' '))}`);
      if (logLines.length > LOG_MAX) logLines.splice(0, logLines.length - LOG_MAX);
    } catch { /* never break logging */ }
    orig(...args);
  };
}

// ---------- tools ----------
const text = (obj) => ({ content: [{ type: 'text', text: typeof obj === 'string' ? obj : JSON.stringify(obj, null, 1) }] });
const fail = (msg) => ({ content: [{ type: 'text', text: msg }], isError: true });
const ARMORY_ENDPOINTS = ['profile', 'equipment', 'specializations', 'professions', 'statistics', 'achievements', 'pvp-summary', 'appearance', 'character-media', 'reputations', 'titles', 'quests', 'encounters'];

function buildServer(ctx) {
  const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
  const agents = require('./agents');
  const { user, agent } = ctx;
  const atLeast = (role) => agents.RANK[user.role] >= agents.RANK[role];
  const acts = agent.level === 'act';
  const tz = require('./tz');
  const GUIDE = require('node:fs').readFileSync(require('node:path').join(__dirname, 'agent-guide.md'), 'utf8');
  const server = new McpServer({ name: 'nobodys-business', version: '1.1.0' }, {
    instructions: `WoW: Forever guild raid site "${getSettings().guild_name}". You are the AI agent "${agent.name}" of ${user.display_name} (site role: ${user.role}), `
      + (acts ? 'allowed to read and to make the changes they could make. Confirm with them before changing anything.' : 'with read-only access.')
      + ` The guild's time zone is ${tz.zone()}; it is now ${tz.local(new Date().toISOString())}. Tools give times as starts_at (UTC) and local; talk in local time.`
      + ' Start with whoami. If you can\'t do what your member asks, or don\'t know the proper way, call report_issue so the admins can answer or fix it.'
      + ' The full guide follows (also available from the site_guide tool).\n\n' + GUIDE + require('./agentfeedback').qa(),
  });
  const api = (method, path, body) => agents.callApi(ctx, method, path, body);
  const tool = (name, def, fn) => server.registerTool(name, def, async (args) => {
    // look-ups are logged here; changes are logged by the site itself, marked with the agent
    if (def.annotations?.readOnlyHint) audit(user.id, `ai.${name}`, `${JSON.stringify(args || {}).slice(0, 200)} · via AI agent “${agent.name}”`);
    // failures are logged for the admins (Guild admin → AI feedback), except the expected ones (see agentfeedback.js)
    const fb = require('./agentfeedback');
    try {
      const out = await fn(args || {});
      if (out?.isError) fb.toolError(ctx, name, args, out.content?.[0]?.text || 'error');
      return out;
    } catch (e) { fb.toolError(ctx, name, args, e.message); return fail(e.message); }
  });
  const RO = { readOnlyHint: true };

  // ---------- everyone ----------
  tool('whoami', { title: 'Who am I', description: 'The member this agent works for, their role and characters, and what this agent may do.', inputSchema: {}, annotations: RO }, async () => {
    const chars = await api('GET', '/characters');
    return text({ member: user.display_name, role: user.role, agent: agent.name, level: agent.level, can_change_things: acts,
      characters: chars.map((c) => ({ id: c.id, name: c.full_name || `${c.name} ${c.surname || ''}`.trim(), class: c.class_name, level: c.level, main_spec: c.main_spec_name, off_spec: c.off_spec_name })) });
  });
  const at = (iso) => (iso ? { starts_at: iso, local: tz.local(iso) } : { starts_at: null, local: null });
  tool('site_guide', { title: 'Site guide', description: 'How the site works for agents: roles, raids, repeating raids, loot rules, soft reserves, DKP, attendance, gear scores, crafting. Read it when anything is unclear.', inputSchema: {}, annotations: RO }, async () =>
    text(`Guild time zone: ${tz.zone()} (now ${tz.local(new Date().toISOString())}).\n\n${GUIDE}${require('./agentfeedback').qa()}`));
  tool('report_issue', { title: 'Report a problem', description: 'Tell the site admins when you could not do what your member asked: a missing tool or feature, a refusal you think is wrong, something that looks like a bug, or when you did not know the proper way. Check site_guide first (it has the admins\' answers to earlier questions). Admins see it in Guild admin → AI feedback, and their answers are added to the guide for every agent. This changes nothing else, so no need to ask first.',
    inputSchema: { kind: z.enum(['couldnt', 'question', 'missing', 'bug']).describe("couldnt = couldn't do it, question = didn't know how, missing = a feature or tool that doesn't exist, bug = looks wrong"),
      request: z.string().max(600).describe('What your member asked for, in a sentence (no private details)'), problem: z.string().max(1000).describe('What stopped you, or what you need to know'),
      tried: z.string().max(600).optional().describe('Tools you tried and what they said'), tool: z.string().max(60).optional() } },
  async ({ kind, request, problem, tried, tool: tl }) => {
    const id = require('./agentfeedback').report({ agentId: agent.id, userId: user.id, kind, request, problem, tried, tool: tl });
    return text({ ok: true, id, note: 'Logged for the admins. Tell your member it has been reported, and what they can do in the meantime if you know.' });
  });
  tool('list_raids', { title: 'List raids', description: 'Raids with time (UTC and local), instance, size, status, whether it repeats (and whether this date was hand-edited), signup and roster counts, and your own signup.', inputSchema: { when: z.enum(['upcoming', 'past', 'all']).default('upcoming') }, annotations: RO }, async ({ when }) => {
    const raids = await api('GET', `/raids?when=${when}`);
    return text(raids.map((r) => ({ id: r.id, title: r.title, ...at(r.starts_at), instance: r.instance_name, size: r.size, teams: r.team_count || 1, status: r.status,
      repeats_every_days: r.series?.every_days || null, series_id: r.series_id || null, hand_edited: r.series_id ? !!r.series_custom : undefined,
      signed_up: r.summary?.counts?.signed, rostered: r.summary?.counts?.roster, my_signup: r.my_signup ? { character: r.my_signup.full_name, status: r.my_signup.status } : null })));
  });
  tool('get_raid', { title: 'Raid details', description: 'One raid: time (UTC and local), repeating-raid info, loot rule and soft reserve status, team names, and every signup (character, class, spec, role, status, roster group, raid leader marks).', inputSchema: { raid_id: z.number().int() }, annotations: RO }, async ({ raid_id }) => {
    const r = await api('GET', `/raids/${raid_id}`);
    const L = r.loot || {};
    return text({ id: r.id, title: r.title, ...at(r.starts_at), duration_min: r.duration_min, instance: r.instance_name, size: r.size, teams: r.team_count || 1, team_names: r.team_labels || null, status: r.status,
      series: r.series ? { id: r.series.id, every_days: r.series.every_days, still_repeating: r.series.active, hand_edited: !!r.series_custom } : null,
      loot: { rule: L.label || null, soft_reserves_each: L.sr_count ?? null, soft_reserves_open: L.sr_open ?? null, soft_reserves_locked: L.sr_locked ?? null },
      targets: { tanks: r.target_tanks, healers: r.target_healers, dps: r.target_dps }, description: r.description, can_manage: r.can_manage,
      signups: r.signups.map((x) => ({ character: x.full_name, class: x.class_name, spec: x.spec_name, role: x.role,
        ...(x.flex_spec_name ? { main_spec: x.main_spec_name, flex_spec: x.flex_spec_name, flex_role: x.flex_role, playing_flex: x.playing_flex } : {}), status: x.status, roster: x.roster_state, group: x.group_no, lead: x.lead_role || null, player: x.player_name, note: x.note || null })) });
  });
  tool('list_members', { title: 'Members', description: 'Site members with their role, title and characters.', inputSchema: {}, annotations: RO }, async () => {
    const users = await api('GET', '/users');
    const chars = await api('GET', '/characters?scope=all');
    return text(users.map((u) => ({ name: u.display_name, role: u.role, title: u.title || null, discord: u.discord_name || null,
      characters: chars.filter((c) => c.user_id === u.id).map((c) => ({ name: c.full_name, class: c.class_name, level: c.level, main_spec: c.main_spec_name || null })) })));
  });
  tool('crafting_search', { title: 'Who can craft it', description: 'Searches every guild member\'s known recipes (from the armory) and lists who can make it, with their skill.', inputSchema: { recipe: z.string().describe('Part of a recipe name, e.g. "Supreme Power" or "Crusader"'), profession: z.string().optional() }, annotations: RO }, async ({ recipe, profession }) =>
    text(await api('GET', `/tradeskills/search?${new URLSearchParams({ q: recipe, ...(profession ? { p: profession } : {}) })}`)));
  tool('recipe_details', { title: 'Recipe reagents', description: 'Reagents for a recipe and what it makes (ids from crafting_search).', inputSchema: { recipe_id: z.number().int() }, annotations: RO }, async ({ recipe_id }) =>
    text(await api('GET', `/tradeskills/recipe/${recipe_id}`)));
  tool('crafting_stats', { title: 'Crafting stats', description: 'Guild crafting requests over a period: who crafted most, most requested recipes, requesters.', inputSchema: { days: z.number().int().min(0).default(30).describe('0 = all time') }, annotations: RO }, async ({ days }) =>
    text(await api('GET', `/tradeskills/stats?days=${days}`)));
  tool('my_craft_requests', { title: 'My crafting requests', description: `Crafting requests ${user.display_name} made or was asked for, with their status.`, inputSchema: {}, annotations: RO }, async () =>
    text(await api('GET', '/tradeskills/requests')));
  tool('armory_lookup', {
    title: 'Armory lookup', annotations: RO,
    description: `Blizzard's WoW: Forever armory for one character, raw. Endpoints: ${ARMORY_ENDPOINTS.join(', ')}.`,
    inputSchema: { character: z.string().describe('"First Surname", e.g. "Mira Ashford"'), endpoint: z.enum(ARMORY_ENDPOINTS).default('profile'), region: z.enum(['us', 'eu']).optional() },
  }, async ({ character, endpoint, region }) => {
    const armory = require('./armory');
    if (!armory.enabled()) return fail('Armory lookups are not set up on this server.');
    const p = armory.parseCharacterInput(character);
    const reg = region || p.region || getSettings().region || 'us';
    const data = await armory.raw(reg, `/profile/wow/character/${encodeURIComponent(armory.slug(p.name, p.surname))}${endpoint === 'profile' ? '' : `/${endpoint}`}`);
    const s = JSON.stringify(data, null, 1);
    return text(s.length > 60000 ? `${s.slice(0, 60000)}\n… (cut at 60,000 characters)` : s);
  });

  // ---------- loot, DKP, attendance, bosses (what the member can see on the site) ----------
  tool('soft_reserves', { title: 'Soft reserves', description: 'A raid\'s soft reserves: the loot rule, how many each, open or locked, what each character reserved (tier pieces show their token), and who signed up but hasn\'t reserved them all.', inputSchema: { raid_id: z.number().int() }, annotations: RO }, async ({ raid_id }) => {
    const r = await api('GET', `/raids/${raid_id}`);
    const L = r.loot || {};
    if (L.mode !== 'softres') return text({ raid: r.title, ...at(r.starts_at), loot_rule: L.label || null, note: 'This raid does not use soft reserves.' });
    const by = new Map();
    for (const x of L.reserves || []) {
      if (!by.has(x.character_id)) by.set(x.character_id, { character: x.full_name, items: [] });
      by.get(x.character_id).items.push({ item_id: x.item_id, item: x.item_name, ...(x.token_name ? { counts_for_token: x.token_name } : {}), ...(x.token ? { tier_token: true } : {}) });
    }
    const missing = (r.signups || []).filter((x) => ['signed', 'late', 'tentative'].includes(x.status) && (L.sr_done?.[x.character_id] || 0) < (L.sr_count || 0))
      .map((x) => ({ character: x.full_name, reserved: L.sr_done?.[x.character_id] || 0 }));
    return text({ raid: r.title, ...at(r.starts_at), reserves_each: L.sr_count, open: L.sr_open, locked: L.sr_locked, rules: L.rules || null, reserves: [...by.values()], not_done: missing });
  });
  tool('raid_loot', { title: 'Raid loot', description: 'Loot that can drop in a raid\'s instance (with BiS specs), or with given_out = true, what was handed out in game.', inputSchema: { raid_id: z.number().int(), given_out: z.boolean().default(false) }, annotations: RO }, async ({ raid_id, given_out }) => {
    if (given_out) return text((await api('GET', `/raids/${raid_id}/loot-history`)).map((h) => ({ at: h.at, local: tz.local(h.at), character: h.name, item_id: h.item_id, item: h.item_name, how: h.mode, note: h.note || null })));
    const d = await api('GET', `/raids/${raid_id}/loot-items`);
    const s2 = JSON.stringify(d);
    return text(s2.length > 50000 ? `${s2.slice(0, 50000)}… (cut)` : d);
  });
  tool('dkp', { title: 'DKP', description: 'DKP balances you may see (your own, or everyone for DKP managers and raid leaders), with points earned and spent in the last 30 days. Give a player or character name for their history.', inputSchema: { name: z.string().optional().describe('Player or character name, for their history') }, annotations: RO }, async ({ name }) => {
    const d = await api('GET', '/dkp');
    if (!d.config?.enabled) return text({ note: 'DKP is turned off on this site.' });
    const accts = d.accounts.map((a) => ({ account: a.key, name: a.name, player: a.player || null, characters: a.characters.map((c) => c.full_name), balance: a.balance, earned_30_days: a.earned30, spent_30_days: a.spent30, attendance_30_days_pct: a.attendance30 }));
    if (!name) return text({ can_see_everyone: d.can_view_all, accounts: accts });
    const n = name.toLowerCase();
    const a = accts.find((x) => x.name.toLowerCase() === n || (x.player || '').toLowerCase() === n || x.characters.some((c) => c.toLowerCase() === n || c.toLowerCase().split(' ')[0] === n));
    if (!a) return fail(`No DKP account you can see for "${name}".`);
    const h = await api('GET', `/dkp/history?account=${encodeURIComponent(a.account)}&limit=100`);
    return text({ ...a, history: h.map((x) => ({ at: x.at, local: tz.local(x.at), amount: x.amount, kind: x.kind, reason: x.reason, item: x.item_name || null, note: x.note || null })) });
  });
  tool('attendance', { title: 'Attendance', description: 'Attendance stats over the guild\'s tracking window: attended, %, lates, left early, no-shows, bench, last raid. Your own, or everyone\'s for raid leaders.', inputSchema: {}, annotations: RO }, async () => {
    const d = await api('GET', '/attendance');
    return text({ weeks: d.weeks, raids_tracked: d.tracked, everyone: d.all, members: (d.members || []).map((m) => ({ name: m.name, player: m.display_name || null, attended: m.attended, counted: m.counted, pct: m.pct, late: m.late, left_early: m.left_early, no_shows: m.no_shows, benched: m.benched, excused: m.excused, last_raid: m.last_raid })) });
  });
  tool('bosses', { title: 'Bosses and notes', description: 'Without a boss: every boss with its raid and note counts. With a boss name: its leader notes, your own note, and its loot with the specs that have each item on a BiS list.', inputSchema: { boss: z.string().optional().describe('Part of a boss name') }, annotations: RO }, async ({ boss }) => {
    const list = await api('GET', '/bosses-overview');
    if (!boss) return text(list.map((b) => ({ id: b.id, name: b.name, raid: b.instance_name, loot_items: b.loot_count, leader_notes: b.note_count, my_note: !!b.my_note })));
    const q = boss.toLowerCase();
    const b = list.find((x) => x.name.toLowerCase() === q) || list.find((x) => x.name.toLowerCase().includes(q));
    if (!b) return fail(`No boss like "${boss}". Call bosses with no name to list them.`);
    const d = await api('GET', `/bosses/${b.id}/detail`);
    return text({ name: d.name, raid: d.instance_name,
      leader_notes: (Array.isArray(d.notes) ? d.notes : []).map((n) => ({ title: n.title || null, by: n.author, text: n.body, private_to_leaders: n.private })),
      my_note: d.my_note?.body || null,
      loot: (d.loot || []).map((i) => ({ item_id: i.id, item: i.name, ...(i.token ? { tier_token: true, pieces: (i.pieces || []).map((p) => p.name) } : {}), ...(i.token_name ? { from_token: i.token_name } : {}),
        bis_for: [...new Set((i.bis || []).map((x) => `${x.spec_name} ${x.class_name} (${x.label || x.tier})`))] })) });
  });

  // ---------- raid leaders ----------
  if (atLeast('raid_leader')) {
    const allChars = async (name) => {
      const list = await api('GET', '/characters?scope=all');
      const n = String(name).trim().toLowerCase();
      const c = list.find((x) => (x.full_name || '').toLowerCase() === n) || list.find((x) => x.name.toLowerCase() === n);
      if (!c) throw new Error(`No character called "${name}" on the site.`);
      return c;
    };
    const specName = (id) => require('./db').get('SELECT s.name || \' \' || c.name AS n FROM specs s JOIN classes c ON c.id = s.class_id WHERE s.id = ?', id)?.n || null;
    tool('gear_scores', { title: 'Gear scores', description: 'Gear scores (0-100 against BiS, raid leaders and up). With raid_id: everyone signed up. With character: one character\'s per-slot breakdown and reasons, optionally for another spec of their class.', inputSchema: { raid_id: z.number().int().optional(), character: z.string().optional(), spec: z.string().optional() }, annotations: RO }, async ({ raid_id, character, spec }) => {
      if (character) {
        const c = await allChars(character);
        let d = await api('GET', `/characters/${c.id}/gear-score`);
        if (spec) {
          const sp = d.specs.find((x) => x.name.toLowerCase() === spec.toLowerCase());
          if (!sp) return fail(`Unknown spec "${spec}". Options: ${d.specs.map((x) => x.name).join(', ')}.`);
          d = await api('GET', `/characters/${c.id}/gear-score?spec=${sp.id}`);
        }
        const s2 = JSON.stringify(d);
        return text(s2.length > 40000 ? `${s2.slice(0, 40000)}… (cut)` : d);
      }
      if (!raid_id) return fail('Give a raid_id or a character.');
      const r = await api('GET', `/raids/${raid_id}`);
      const ids = [...new Set(r.signups.map((x) => x.character_id))];
      const sc = ids.length ? await api('GET', `/gear-scores?ids=${ids.join(',')}`) : {};
      return text(r.signups.map((x) => { const g = sc[x.character_id] || sc[String(x.character_id)] || null; return { character: x.full_name, class: x.class_name, signup: x.status, score: g?.score ?? null, scored_as: g?.spec_id ? specName(g.spec_id) : null, spec_guessed: g?.guessed || false }; }));
    });
    tool('readiness', { title: 'Raid readiness', description: 'For a raid you manage: each signed-up character\'s armory check (empty slots, missing enchants, level) and when they were last checked or messaged.', inputSchema: { raid_id: z.number().int() }, annotations: RO }, async ({ raid_id }) => text(await api('GET', `/raids/${raid_id}/readiness`)));
    tool('gear_sim', { title: 'Raid gear sim', description: 'Sims an item for everyone in a raid whose spec has it on a BiS list (armory gear vs with the item) on the site\'s WoWSims server.', inputSchema: { raid_id: z.number().int(), item_id: z.number().int() }, annotations: RO }, async ({ raid_id, item_id }) => {
      let job = await api('POST', `/raids/${raid_id}/gearsim`, { item_id });
      const until = Date.now() + 170e3;
      while (!job.done && Date.now() < until) { await new Promise((r) => setTimeout(r, 1000)); job = await api('GET', `/gearsim/${job.id}`); }
      return text(job);
    });
  }

  // ---------- admins ----------
  if (atLeast('admin')) {
    tool('discord_channels', { title: 'Discord channels', description: 'Channels the bot sees (whether it can post or open private threads, hidden from pickers), forum/voice channels it skips, permissions its role is missing, and which channels the site uses.', inputSchema: {}, annotations: RO }, async () => {
      const st = getSettings();
      const d = await api('GET', '/admin/discord');
      const name = (id) => (id ? (d.channels.find((c) => c.id === id)?.name || `unknown channel ${id}`) : null);
      return text({ bot: d.status?.state, servers: (d.status?.guilds || []).map((g) => g.name), missing_permissions: d.bot_perms,
        using: { raid_signups: name(st.discord_channel_id), crafting_requests: name(st.craft_channel_id), recipe_search: name(st.recipe_channel_id) },
        channels: d.channels.map((c) => ({ name: c.name, category: c.category, bot_can_post: c.can_post, bot_can_open_threads: c.can_thread, hidden_from_pickers: c.hidden })),
        skipped: d.skipped_channels });
    });
    tool('site_status', { title: 'Site status', description: 'Settings (no secrets), Discord bot, sim server, game data and BiS sync, guild roster and crafting sync, counts.', inputSchema: {}, annotations: RO }, async () => {
      const s = getSettings();
      const ds = require('./datasync'); const bis = ds.status();
      return text({
        site: { name: s.guild_name, region: s.region, registration: s.registration, login_mode: s.login_mode, post_before_hours: s.post_before_hours || null },
        discord: require('./discord').status(), sims: require('./sims').info(), game_data: bis.game,
        bis: { ...bis.bis, default_source: bis.default_source, failures: bis.sources.flatMap((x) => ['wowtbc', 'wowhead'].filter((k) => x[k].error).map((k) => `${x.spec_name} ${x.class_name} (${k}): ${x[k].error}`)) },
        guild_roster: require('./guild').info(), crafting: require('./tradeskills').info(), armory_enabled: require('./armory').enabled(),
        counts: { users: get('SELECT COUNT(*) n FROM users').n, pending_users: get("SELECT COUNT(*) n FROM users WHERE role = 'pending'").n, characters: get('SELECT COUNT(*) n FROM characters').n,
          upcoming_raids: get("SELECT COUNT(*) n FROM raids WHERE starts_at > datetime('now') AND status != 'cancelled'").n },
      });
    });
    tool('armory_data', { title: 'Blizzard game data', description: 'Raw Blizzard game data for WoW: Forever (recipes, items, professions…), e.g. /data/wow/recipe/9980 or /data/wow/profession/171.', inputSchema: { path: z.string().regex(/^\/data\/wow\/[a-z0-9/_-]+$/i) }, annotations: RO }, async ({ path }) => {
      const s = JSON.stringify(await require('./armory').data(getSettings().guild_region || getSettings().region || 'us', path), null, 1);
      return text(s.length > 60000 ? `${s.slice(0, 60000)}\n… (cut)` : s);
    });
    tool('recent_logs', { title: 'Server logs', description: 'The last lines the server printed, newest last. Secrets are masked.', inputSchema: { lines: z.number().int().min(1).max(500).default(150), contains: z.string().optional() }, annotations: RO }, async ({ lines, contains }) => {
      const q = contains?.toLowerCase();
      const list = q ? logLines.filter((l) => l.toLowerCase().includes(q)) : logLines;
      return text(list.slice(-lines).join('\n') || '(nothing logged yet)');
    });
    tool('agent_feedback', { title: 'AI agent feedback', description: "What AI agents couldn't do or didn't know how to do (reported by agents, plus tool errors), with the admins' answers and status. For working out what to fix or build next.", inputSchema: { status: z.enum(['open', 'answered', 'planned', 'done', 'wont']).optional(), limit: z.number().int().min(1).max(200).default(60) }, annotations: RO }, async ({ status, limit }) =>
      text(require('./agentfeedback').list({ status, limit }).map((f) => ({ id: f.id, kind: f.kind_label, status: f.status, times: f.count, first: f.created_at, last: f.last_at, member: f.member, agent: f.agent_name, tool: f.tool, request: f.request, problem: f.problem, tried: f.tried, answer: f.answer, shared_with_agents: f.share }))));
    tool('activity_log', { title: 'Activity log', description: 'Recent actions on the site, newest first.', inputSchema: { limit: z.number().int().min(1).max(300).default(60) }, annotations: RO }, async ({ limit }) =>
      text(all('SELECT a.created_at, u.display_name AS who, a.action, a.details FROM audit_log a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT ?', limit)));
  }

  // ---------- changes (agents set to "act") ----------
  if (acts) {
    const findChar = async (name) => {
      const mine = await api('GET', '/characters');
      const n = String(name || '').trim().toLowerCase();
      const c = n ? mine.find((x) => (x.full_name || '').toLowerCase() === n || x.name.toLowerCase() === n) : mine.length === 1 ? mine[0] : null;
      if (!c) throw new Error(n ? `${user.display_name} has no character called "${name}". Use whoami to see them.` : 'Say which character (whoami lists them).');
      return c;
    };
    const specId = (c, spec) => {
      if (!spec) return null;
      const cls = (require('./db').all('SELECT s.id, s.name FROM specs s JOIN classes c ON c.id = s.class_id WHERE c.id = ?', c.class_id));
      const sp = cls.find((x) => x.name.toLowerCase() === String(spec).toLowerCase());
      if (!sp) throw new Error(`Unknown spec "${spec}" for that class. Options: ${cls.map((x) => x.name).join(', ')}.`);
      return sp.id;
    };
    tool('sign_up', { title: 'Sign up to a raid', description: `Signs one of ${user.display_name}'s characters up to a raid (or changes their signup).`,
      inputSchema: { raid_id: z.number().int(), character: z.string().optional().describe('Character name; can be left out if they only have one'), status: z.enum(['signed', 'tentative', 'late', 'absent']).default('signed'), spec: z.string().optional(),
        flex_spec: z.string().optional().describe('Another spec of their class they could also play if a role is short; "none" to clear'), note: z.string().max(200).optional() } },
    async ({ raid_id, character, status, spec, flex_spec, note }) => {
      const c = await findChar(character);
      const flex = flex_spec === undefined ? undefined : /^none$/i.test(flex_spec) ? null : specId(c, flex_spec);
      const r = await api('POST', `/raids/${raid_id}/signup`, { character_id: c.id, spec_id: specId(c, spec), status, note, ...(flex !== undefined ? { flex_spec_id: flex } : {}) });
      const mine = (r.signups || []).find((x) => x.character_id === c.id);
      return text({ ok: true, raid: r.title || raid_id, character: c.full_name, status, spec: mine?.main_spec_name || null, flex_spec: mine?.flex_spec_name || null });
    });
    tool('request_craft', { title: 'Request a craft', description: 'Asks a crafter for a recipe: the Discord bot opens a private thread with them. Use crafting_search for the recipe id and crafter name.', inputSchema: { recipe_id: z.number().int(), crafter: z.string().describe('Crafter character, "First Surname"'), note: z.string().max(300).optional() } },
    async ({ recipe_id, crafter, note }) => text(await api('POST', '/tradeskills/request', { recipe_id, crafter, note })));
    tool('update_craft_request', { title: 'Update a crafting request', description: 'Marks a request crafted (crafter) or received (requester), or declines (crafter) / cancels (requester) it.', inputSchema: { request_id: z.number().int(), action: z.enum(['crafted', 'received', 'decline', 'cancel']) } },
    async ({ request_id, action }) => text(await api('POST', `/tradeskills/requests/${request_id}/${action}`, {})));
    tool('withdraw', { title: 'Withdraw from a raid', description: `Removes ${user.display_name}'s signup from a raid.`, inputSchema: { raid_id: z.number().int() } }, async ({ raid_id }) => {
      await api('DELETE', `/raids/${raid_id}/signup`); return text({ ok: true });
    });
    tool('set_soft_reserves', { title: 'Set soft reserves', description: `Sets a character's soft reserves for a raid, replacing their current picks (an empty list clears them). Pick the tier token or a piece from it, not both. ${user.display_name}'s own characters, or anyone's for the raid's managers, who can also change them after they're locked. Item ids come from raid_loot.`,
      inputSchema: { raid_id: z.number().int(), character: z.string().optional().describe('Character name; can be left out if they only have one'), item_ids: z.array(z.number().int()).max(10) } },
    async ({ raid_id, character, item_ids }) => {
      let c;
      try { c = await findChar(character); } catch (e) {
        if (!character) throw e;
        const list = await api('GET', '/characters?scope=all'); const n = character.toLowerCase();
        c = list.find((x) => (x.full_name || '').toLowerCase() === n) || list.find((x) => x.name.toLowerCase() === n);
        if (!c) throw e;
      }
      const L = await api('PUT', `/raids/${raid_id}/softres`, { character_id: c.id, items: item_ids });
      return text({ ok: true, character: c.full_name, reserved: (L.reserves || []).filter((x) => x.character_id === c.id).map((x) => x.item_name || x.item_id) });
    });
    tool('lock_soft_reserves', { title: 'Lock soft reserves', description: 'Locks (or unlocks) a raid\'s soft reserves. Once locked, only the raid\'s managers can change anyone\'s reserves. For raid managers.', inputSchema: { raid_id: z.number().int(), locked: z.boolean().default(true) } },
    async ({ raid_id, locked }) => { const L = await api('POST', `/raids/${raid_id}/softres/lock`, { locked }); return text({ ok: true, locked: L.sr_locked }); });
    if (atLeast('raid_leader')) {
      const instances = () => require('./db').all('SELECT id, name FROM instances ORDER BY sort, name');
      const raidShape = {
        title: z.string().max(80), instance: z.string().optional().describe(`Raid instance, one of: ${instances().map((i) => i.name).join(', ')}`),
        starts_at: z.string().describe('Start time, ISO 8601 with time zone, e.g. 2026-12-24T20:00:00+11:00'),
        duration_min: z.number().int().optional(), size: z.number().int().optional(),
        target_tanks: z.number().int().optional(), target_healers: z.number().int().optional(), target_dps: z.number().int().optional(),
        description: z.string().max(2000).optional(),
        discord_channel: z.string().max(100).optional().describe('Discord channel for the signup post, by name (see discord_signup_channels); "default" for the instance or guild default'),
        loot_mode: z.enum(['roll', 'softres', 'dkp', 'council']).optional().describe('Loot rule; leave out for the guild default'),
        sr_count: z.number().int().min(1).max(10).optional().describe('Soft reserves each, when loot_mode is softres'),
      };
      // a Discord channel by name (or id) → its id; '' for the default. Only channels the bot can post in.
      const chanId = async (name) => {
        if (name === undefined) return undefined;
        const n = String(name).trim().replace(/^#/, '').toLowerCase();
        if (!n || n === 'default') return '';
        const list = await api('GET', '/discord/channels');
        const c = list.find((x) => x.id === n) || list.find((x) => x.name.toLowerCase() === n) || list.find((x) => x.name.toLowerCase().includes(n));
        if (!c) throw new Error(`No Discord channel like "${name}". discord_signup_channels lists them.`);
        if (!c.can_post) throw new Error(`The bot can't post in #${c.name}. Pick another channel or fix the bot's permissions there.`);
        return c.id;
      };
      tool('discord_signup_channels', { title: 'Discord channels for raids', description: 'Discord channels a raid\'s signup post can go in (name, category, whether the bot can post there), and the guild default.', inputSchema: {}, annotations: RO }, async () => {
        const list = await api('GET', '/discord/channels');
        const def = getSettings().discord_channel_id;
        return text({ guild_default: list.find((c) => c.id === def)?.name || null, channels: list.map((c) => ({ name: c.name, category: c.category || null, bot_can_post: c.can_post })) });
      });
      const instId = (name) => { if (!name) return undefined; const i = instances().find((x) => x.name.toLowerCase().includes(String(name).toLowerCase())); if (!i) throw new Error(`No raid instance like "${name}".`); return i.id; };
      tool('create_raid', { title: 'Schedule a raid', description: 'Schedules a raid (optionally repeating) and can post its signups to Discord.',
        inputSchema: { ...raidShape, post_to_discord: z.boolean().default(true), post_before_hours: z.number().int().min(0).max(1440).optional().describe('Post the signups this many hours before the start (leave out for straight away)'),
          repeat_every_days: z.number().int().min(1).max(90).optional().describe('Make it repeat every N days'), repeat_count: z.number().int().min(2).max(52).optional().describe('Stop after this many raids (leave out to keep going)') } },
      async (a) => {
        const body = { ...a, instance_id: instId(a.instance), starts_at: new Date(a.starts_at).toISOString() };
        const ch = await chanId(a.discord_channel); delete body.discord_channel; if (ch !== undefined) body.discord_channel_id = ch;
        if (a.repeat_every_days) Object.assign(body, { repeat: true, repeat_end: a.repeat_count ? 'count' : 'ongoing' });
        const r = await api('POST', '/raids', body);
        return text({ ok: true, raid_ids: r.ids, first: { id: r.raid.id, title: r.raid.title, starts_at: r.raid.starts_at } });
      });
      tool('update_raid', { title: 'Change a raid', description: 'Changes ONE raid\'s details or status (open, locked, completed, cancelled). Only fields given change. Warning: for a date in a repeating raid, changing its time or notes marks it hand-edited, so later series edits leave its time alone. To change every week, use update_series instead.',
        inputSchema: { raid_id: z.number().int(), ...Object.fromEntries(Object.entries(raidShape).map(([k, v]) => [k, v.optional()])), status: z.enum(['open', 'locked', 'completed', 'cancelled']).optional() } },
      async ({ raid_id, instance, starts_at, discord_channel, ...rest }) => {
        const ch = await chanId(discord_channel);
        const body = { ...rest, ...(instance ? { instance_id: instId(instance) } : {}), ...(starts_at ? { starts_at: new Date(starts_at).toISOString() } : {}), ...(ch !== undefined ? { discord_channel_id: ch } : {}) };
        const r = await api('PATCH', `/raids/${raid_id}`, body);
        return text({ ok: true, id: r.id, title: r.title, ...at(r.starts_at), status: r.status, ...(r.series_id && r.series_custom ? { note: 'This date is now hand-edited: series edits will leave its time and notes alone.' } : {}) });
      });
      tool('update_series', { title: 'Change a repeating raid', description: 'Changes every upcoming date of a repeating raid (give any raid_id in it). time and weekday are in the guild\'s local time and keep the rhythm. reset_hand_edited also brings dates changed by hand back in line. Only fields given change. Read the local times back afterwards.',
        inputSchema: { raid_id: z.number().int().describe('Any raid in the series'), time: z.string().regex(/^\d{1,2}:\d{2}$/).optional().describe('New local start time, 24-hour, e.g. "19:30"'),
          weekday: z.enum(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']).optional().describe('Move every date to this weekday (local). Moves to the nearest one, at most 3 days'),
          every_days: z.number().int().min(1).max(90).optional(), reset_hand_edited: z.boolean().default(false),
          ...Object.fromEntries(Object.entries(raidShape).filter(([k]) => k !== 'starts_at').map(([k, v]) => [k, v.optional()])) } },
      async ({ raid_id, time, weekday, every_days, reset_hand_edited, instance, discord_channel, ...rest }) => {
        const ch = await chanId(discord_channel);
        if (ch !== undefined) rest.discord_channel_id = ch;
        const r = await api('GET', `/raids/${raid_id}`);
        if (!r.series_id) return fail('That raid does not repeat. Use update_raid.');
        const d = await api('GET', `/raid-series/${r.series_id}`);
        const now = new Date().toISOString();
        const up = d.raids.filter((x) => x.starts_at > now);
        const ref = up.find((x) => !x.series_custom) || (reset_hand_edited ? up[0] : null);
        const body = { ...d.template, ...rest, ...(instance ? { instance_id: instId(instance) } : {}), reset_hand_edited, ...(every_days ? { every_days } : {}) };
        delete body.starts_at;
        if ((time || weekday) && !ref) return fail('Every upcoming date was changed by hand. Add reset_hand_edited: true to move them all.');
        if (ref && (time || weekday)) {
          const p = tz.parts(ref.starts_at);
          const [h, mi] = time ? time.split(':').map(Number) : [p.h, p.mi];
          let shift = 0;
          if (weekday) { const want = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(weekday); shift = ((want - p.wd + 10) % 7) - 3; }
          const day = new Date(Date.UTC(p.y, p.m - 1, p.d + shift));
          body.starts_at = tz.toUtc(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), h, mi);
        }
        const out = await api('PATCH', `/raid-series/${r.series_id}`, body);
        return text({ ok: true, every_days: out.every_days, upcoming: out.raids.filter((x) => x.starts_at > now).map((x) => ({ id: x.id, ...at(x.starts_at), hand_edited: !!x.series_custom })) });
      });
      tool('play_flex', { title: 'Main or flex spec', description: 'For a raid you manage: whether a signed-up player plays their main spec or the flex spec they offered. It changes their role in the roster and the role totals.',
        inputSchema: { raid_id: z.number().int(), character: z.string(), flex: z.boolean().describe('true = their flex spec, false = their main spec') } },
      async ({ raid_id, character, flex }) => {
        const r = await api('GET', `/raids/${raid_id}`);
        const n = character.toLowerCase();
        const sgn = r.signups.find((x) => x.full_name.toLowerCase() === n) || r.signups.find((x) => x.name.toLowerCase() === n);
        if (!sgn) return fail(`"${character}" isn't signed up for that raid.`);
        const out = await api('PATCH', `/signups/${sgn.id}`, { play_flex: flex });
        const x = out.signups.find((y) => y.id === sgn.id);
        return text({ ok: true, character: x.full_name, plays: x.spec_name, role: x.role, playing_flex: x.playing_flex });
      });
      tool('autofill_roster', { title: 'Auto-fill the roster', description: 'Builds the raid\'s groups from the signups using its composition targets (replaces manual placements). Players\' flex specs are used only for a role still short after main specs.', inputSchema: { raid_id: z.number().int() } }, async ({ raid_id }) => {
        const r = await api('POST', `/raids/${raid_id}/autofill`, {});
        return text({ ok: true, rostered: r.signups.filter((x) => x.roster_state === 'roster').length, bench: r.signups.filter((x) => x.roster_state === 'bench').length });
      });
      tool('post_signups', { title: 'Post signups to Discord', description: 'Posts (or reposts) the raid\'s signup message to its Discord channel now.', inputSchema: { raid_id: z.number().int(), repost: z.boolean().default(false) } }, async ({ raid_id, repost }) => {
        await api('POST', `/raids/${raid_id}/discord`, { repost }); return text({ ok: true });
      });
      tool('post_final_team', { title: 'Post the final team', description: 'Posts the roster to the raid\'s Discord channel and pings the players in it.', inputSchema: { raid_id: z.number().int() } }, async ({ raid_id }) => {
        await api('POST', `/raids/${raid_id}/discord/roster`, {}); return text({ ok: true });
      });
    }
  }
  return server;
}

// ---------- HTTP ----------
// Stateless Streamable HTTP: each request gets its own server + transport.
function router() {
  const r = express.Router();
  const limiter = new Map(); // simple rate limit: 120 requests a minute
  r.all('/mcp/:token', express.json({ limit: '1mb' }), async (req, res) => {
    const ctx = require('./agents').resolve(req.params.token);
    if (!ctx) {
      console.warn(`[mcp] refused ${req.method}: unknown or turned-off connector link (${String(req.headers['user-agent'] || 'no user agent').slice(0, 80)})`);
      return res.status(404).json({ error: 'Not found.' });
    }
    console.log(`[mcp] ${req.method} ${req.body?.method || ''} from ${String(req.headers['user-agent'] || 'no user agent').slice(0, 80)}`);
    const minute = Math.floor(Date.now() / 60e3);
    const n = (limiter.get(minute) || 0) + 1; limiter.clear(); limiter.set(minute, n);
    if (n > 120) return res.status(429).json({ error: 'Too many requests.' });
    if (req.method !== 'POST') return res.status(405).set('Allow', 'POST').json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null });
    try {
      const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
      const server = buildServer(ctx);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on('close', () => { transport.close(); server.close(); });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (e) {
      console.error('[mcp]', e.message);
      if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' }, id: null });
    }
  });
  return r;
}

module.exports = { router, _logs: logLines };
