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
  const server = new McpServer({ name: 'nobodys-business', version: '1.0.0' }, {
    instructions: `WoW: Forever guild raid site "${getSettings().guild_name}". You are the AI agent "${agent.name}" of ${user.display_name} (site role: ${user.role}), `
      + (acts ? 'allowed to read and to make the changes they could make. Confirm with them before changing anything.' : 'with read-only access.')
      + ' Start with whoami. Times are ISO 8601 (UTC).',
  });
  const api = (method, path, body) => agents.callApi(ctx, method, path, body);
  const tool = (name, def, fn) => server.registerTool(name, def, async (args) => {
    // look-ups are logged here; changes are logged by the site itself, marked with the agent
    if (def.annotations?.readOnlyHint) audit(user.id, `ai.${name}`, `${JSON.stringify(args || {}).slice(0, 200)} · via AI agent “${agent.name}”`);
    try { return await fn(args || {}); } catch (e) { return fail(e.message); }
  });
  const RO = { readOnlyHint: true };

  // ---------- everyone ----------
  tool('whoami', { title: 'Who am I', description: 'The member this agent works for, their role and characters, and what this agent may do.', inputSchema: {}, annotations: RO }, async () => {
    const chars = await api('GET', '/characters');
    return text({ member: user.display_name, role: user.role, agent: agent.name, level: agent.level, can_change_things: acts,
      characters: chars.map((c) => ({ id: c.id, name: c.full_name || `${c.name} ${c.surname || ''}`.trim(), class: c.class_name, level: c.level, main_spec: c.main_spec_name, off_spec: c.off_spec_name })) });
  });
  tool('list_raids', { title: 'List raids', description: 'Raids with time, instance, size, status, signup and roster counts, and your own signup.', inputSchema: { when: z.enum(['upcoming', 'past', 'all']).default('upcoming') }, annotations: RO }, async ({ when }) => {
    const raids = await api('GET', `/raids?when=${when}`);
    return text(raids.map((r) => ({ id: r.id, title: r.title, starts_at: r.starts_at, instance: r.instance_name, size: r.size, teams: r.team_count || 1, status: r.status,
      repeats_every_days: r.series?.every_days || null, signed_up: r.summary?.counts?.signed, rostered: r.summary?.counts?.roster, my_signup: r.my_signup ? { character: r.my_signup.full_name, status: r.my_signup.status } : null })));
  });
  tool('get_raid', { title: 'Raid details', description: 'One raid with every signup (character, class, spec, role, status, roster group, raid leader marks).', inputSchema: { raid_id: z.number().int() }, annotations: RO }, async ({ raid_id }) => {
    const r = await api('GET', `/raids/${raid_id}`);
    return text({ id: r.id, title: r.title, starts_at: r.starts_at, duration_min: r.duration_min, instance: r.instance_name, size: r.size, teams: r.team_count || 1, status: r.status,
      targets: { tanks: r.target_tanks, healers: r.target_healers, dps: r.target_dps }, description: r.description, can_manage: r.can_manage,
      signups: r.signups.map((x) => ({ character: x.full_name, class: x.class_name, spec: x.spec_name, role: x.role, status: x.status, roster: x.roster_state, group: x.group_no, lead: x.lead_role || null, player: x.player_name, note: x.note || null })) });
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

  // ---------- raid leaders ----------
  if (atLeast('raid_leader')) {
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
      inputSchema: { raid_id: z.number().int(), character: z.string().optional().describe('Character name; can be left out if they only have one'), status: z.enum(['signed', 'tentative', 'late', 'absent']).default('signed'), spec: z.string().optional(), note: z.string().max(200).optional() } },
    async ({ raid_id, character, status, spec, note }) => {
      const c = await findChar(character);
      const r = await api('POST', `/raids/${raid_id}/signup`, { character_id: c.id, spec_id: specId(c, spec), status, note });
      return text({ ok: true, raid: r.title || raid_id, character: c.full_name, status });
    });
    tool('request_craft', { title: 'Request a craft', description: 'Asks a crafter for a recipe: the Discord bot opens a private thread with them. Use crafting_search for the recipe id and crafter name.', inputSchema: { recipe_id: z.number().int(), crafter: z.string().describe('Crafter character, "First Surname"'), note: z.string().max(300).optional() } },
    async ({ recipe_id, crafter, note }) => text(await api('POST', '/tradeskills/request', { recipe_id, crafter, note })));
    tool('update_craft_request', { title: 'Update a crafting request', description: 'Marks a request crafted (crafter) or received (requester), or declines (crafter) / cancels (requester) it.', inputSchema: { request_id: z.number().int(), action: z.enum(['crafted', 'received', 'decline', 'cancel']) } },
    async ({ request_id, action }) => text(await api('POST', `/tradeskills/requests/${request_id}/${action}`, {})));
    tool('withdraw', { title: 'Withdraw from a raid', description: `Removes ${user.display_name}'s signup from a raid.`, inputSchema: { raid_id: z.number().int() } }, async ({ raid_id }) => {
      await api('DELETE', `/raids/${raid_id}/signup`); return text({ ok: true });
    });
    if (atLeast('raid_leader')) {
      const instances = () => require('./db').all('SELECT id, name FROM instances ORDER BY sort, name');
      const raidShape = {
        title: z.string().max(80), instance: z.string().optional().describe(`Raid instance, one of: ${instances().map((i) => i.name).join(', ')}`),
        starts_at: z.string().describe('Start time, ISO 8601 with time zone, e.g. 2026-12-24T20:00:00+11:00'),
        duration_min: z.number().int().optional(), size: z.number().int().optional(),
        target_tanks: z.number().int().optional(), target_healers: z.number().int().optional(), target_dps: z.number().int().optional(),
        description: z.string().max(2000).optional(),
      };
      const instId = (name) => { if (!name) return undefined; const i = instances().find((x) => x.name.toLowerCase().includes(String(name).toLowerCase())); if (!i) throw new Error(`No raid instance like "${name}".`); return i.id; };
      tool('create_raid', { title: 'Schedule a raid', description: 'Schedules a raid (optionally repeating) and can post its signups to Discord.',
        inputSchema: { ...raidShape, post_to_discord: z.boolean().default(true), post_before_hours: z.number().int().min(0).max(1440).optional().describe('Post the signups this many hours before the start (leave out for straight away)'),
          repeat_every_days: z.number().int().min(1).max(90).optional().describe('Make it repeat every N days'), repeat_count: z.number().int().min(2).max(52).optional().describe('Stop after this many raids (leave out to keep going)') } },
      async (a) => {
        const body = { ...a, instance_id: instId(a.instance), starts_at: new Date(a.starts_at).toISOString() };
        if (a.repeat_every_days) Object.assign(body, { repeat: true, repeat_end: a.repeat_count ? 'count' : 'ongoing' });
        const r = await api('POST', '/raids', body);
        return text({ ok: true, raid_ids: r.ids, first: { id: r.raid.id, title: r.raid.title, starts_at: r.raid.starts_at } });
      });
      tool('update_raid', { title: 'Change a raid', description: 'Changes a raid\'s details or status (open, locked, completed, cancelled). Only fields given change.',
        inputSchema: { raid_id: z.number().int(), ...Object.fromEntries(Object.entries(raidShape).map(([k, v]) => [k, v.optional()])), status: z.enum(['open', 'locked', 'completed', 'cancelled']).optional() } },
      async ({ raid_id, instance, starts_at, ...rest }) => {
        const body = { ...rest, ...(instance ? { instance_id: instId(instance) } : {}), ...(starts_at ? { starts_at: new Date(starts_at).toISOString() } : {}) };
        const r = await api('PATCH', `/raids/${raid_id}`, body);
        return text({ ok: true, id: r.id, title: r.title, starts_at: r.starts_at, status: r.status });
      });
      tool('autofill_roster', { title: 'Auto-fill the roster', description: 'Builds the raid\'s groups from the signups using its composition targets (replaces manual placements).', inputSchema: { raid_id: z.number().int() } }, async ({ raid_id }) => {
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
