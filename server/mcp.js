'use strict';
// "AI access": an optional MCP (Model Context Protocol) connector, so the site owner can let an AI assistant such as
// Claude look at the site to help run and debug it. It's OFF unless the owner turns it on in Admin → Settings.
//
// - The address is https://<site>/mcp/<secret>. Only a hash of the secret is stored; making a new link revokes the old.
// - Tools only read: status, raids, members, logs, armory lookups and gear sims (which change nothing).
//   They never return passwords, tokens or other secrets, and every call is written to the activity log.
const crypto = require('node:crypto');
const express = require('express');
const { z } = require('zod');
const { all, get, getSettings, setSetting, audit } = require('./db');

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

// ---------- settings ----------
const hash = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
function info() {
  const s = getSettings();
  return { enabled: s.ai_enabled === '1' && !!s.ai_token_hash, created_at: s.ai_token_created || null, last_used: s.ai_last_used || null };
}
function newLink(userId) {
  const token = crypto.randomBytes(24).toString('base64url');
  setSetting('ai_token_hash', hash(token));
  setSetting('ai_enabled', '1');
  setSetting('ai_token_created', new Date().toISOString());
  setSetting('ai_last_used', '');
  audit(userId, 'settings.update', 'AI access link created (any older link stopped working)');
  return token;
}
function turnOff(userId) {
  setSetting('ai_enabled', '0'); setSetting('ai_token_hash', '');
  audit(userId, 'settings.update', 'AI access turned off');
}

// ---------- tools ----------
const text = (obj) => ({ content: [{ type: 'text', text: typeof obj === 'string' ? obj : JSON.stringify(obj, null, 1) }] });
const fail = (msg) => ({ content: [{ type: 'text', text: msg }], isError: true });
const ARMORY_ENDPOINTS = ['profile', 'equipment', 'specializations', 'professions', 'statistics', 'achievements', 'pvp-summary', 'appearance', 'character-media', 'reputations', 'titles', 'quests', 'encounters'];

function buildServer() {
  const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
  const server = new McpServer({ name: 'nobodys-business', version: '1.0.0' }, {
    instructions: 'Read-only access to a WoW: Forever guild raid site (Nobody\'s Business). Use site_status first. Tools never change anything on the site.',
  });
  const logged = (name, fn) => async (args) => {
    setSetting('ai_last_used', new Date().toISOString());
    audit(null, `ai.${name}`, JSON.stringify(args || {}).slice(0, 200));
    try { return await fn(args || {}); } catch (e) { return fail(e.message); }
  };

  server.registerTool('site_status', {
    title: 'Site status',
    description: 'Overview of the site: settings (no secrets), Discord bot, built-in sim server, game data and BiS sync, guild roster sync, and counts.',
    inputSchema: {},
  }, logged('site_status', async () => {
    const s = getSettings();
    const discord = require('./discord'); const sims = require('./sims'); const ds = require('./datasync'); const guild = require('./guild');
    const bis = ds.status();
    return text({
      site: { name: s.guild_name, region: s.region, registration: s.registration, login_mode: s.login_mode, post_before_hours: s.post_before_hours || null, version: require('../package.json').version },
      discord: discord.status(),
      sims: sims.info(),
      game_data: bis.game, bis: { ...bis.bis, default_source: bis.default_source, specs_with_wowtbc: bis.sources.filter((x) => x.wowtbc.item_count).length, specs_with_wowhead: bis.sources.filter((x) => x.wowhead.item_count).length, failures: bis.sources.flatMap((x) => ['wowtbc', 'wowhead'].filter((k) => x[k].error).map((k) => `${x.spec_name} ${x.class_name} (${k}): ${x[k].error}`)) },
      guild_roster: guild.info(),
      armory_enabled: require('./armory').enabled(),
      counts: {
        users: get('SELECT COUNT(*) n FROM users').n, pending_users: get("SELECT COUNT(*) n FROM users WHERE role = 'pending'").n,
        characters: get('SELECT COUNT(*) n FROM characters').n,
        upcoming_raids: get("SELECT COUNT(*) n FROM raids WHERE starts_at > datetime('now') AND status != 'cancelled'").n,
        bosses: get('SELECT COUNT(*) n FROM bosses').n,
      },
    });
  }));

  server.registerTool('list_raids', {
    title: 'List raids',
    description: 'Raids with time, instance, status, signup counts and repeating-series info.',
    inputSchema: { when: z.enum(['upcoming', 'past', 'all']).default('upcoming').describe('Which raids') },
  }, logged('list_raids', async ({ when }) => {
    const svc = require('./service');
    const raids = svc.listRaids({ when, limit: 60 });
    return text(raids.map((r) => ({ id: r.id, title: r.title, starts_at: r.starts_at, instance: r.instance_name, size: r.size, teams: r.team_count, status: r.status, series_id: r.series_id || null,
      signed: r.summary?.counts?.signed, rostered: r.summary?.counts?.roster, discord_posted: !!r.discord_message_id, post_before_hours: r.post_before_hours })));
  }));

  server.registerTool('get_raid', {
    title: 'Raid details',
    description: 'One raid with every signup (character, class, spec, role, status, roster group, raid-leader marks).',
    inputSchema: { raid_id: z.number().int().describe('Raid id from list_raids') },
  }, logged('get_raid', async ({ raid_id }) => {
    const r = require('./service').getRaid(raid_id);
    if (!r) return fail('No raid with that id.');
    return text({ ...r, signups: r.signups.map((s) => ({ id: s.id, character: s.full_name, character_id: s.character_id, class: s.class_name, spec: s.spec_name, role: s.role, status: s.status,
      roster: s.roster_state, group: s.group_no, lead: s.lead_role || null, player: s.player_name, note: s.note || null })) });
  }));

  server.registerTool('list_members', {
    title: 'Members and characters',
    description: 'Site members with their site role, title and characters (class, specs, level). No login details.',
    inputSchema: {},
  }, logged('list_members', async () => {
    const users = all('SELECT id, display_name, role, title, discord_name, last_seen FROM users ORDER BY display_name');
    const chars = all(`SELECT c.id, c.user_id, c.name, c.surname, c.level, c.region, cl.name AS class, ms.name AS main_spec, os.name AS off_spec FROM characters c
      LEFT JOIN classes cl ON cl.id = c.class_id LEFT JOIN specs ms ON ms.id = c.main_spec_id LEFT JOIN specs os ON os.id = c.off_spec_id`);
    return text(users.map((u) => ({ ...u, characters: chars.filter((c) => c.user_id === u.id).map(({ user_id, ...c }) => c) })));
  }));

  server.registerTool('recent_logs', {
    title: 'Server logs',
    description: 'The last lines the server printed (since it last started), newest last. Secrets are masked.',
    inputSchema: { lines: z.number().int().min(1).max(500).default(150), contains: z.string().optional().describe('Only lines containing this text (case-insensitive)') },
  }, logged('recent_logs', async ({ lines, contains }) => {
    const q = contains?.toLowerCase();
    const list = q ? logLines.filter((l) => l.toLowerCase().includes(q)) : logLines;
    return text(list.slice(-lines).join('\n') || '(nothing logged yet)');
  }));

  server.registerTool('activity_log', {
    title: 'Activity log',
    description: 'Recent actions on the site (who did what), newest first.',
    inputSchema: { limit: z.number().int().min(1).max(300).default(60) },
  }, logged('activity_log', async ({ limit }) => text(all(`SELECT a.created_at, u.display_name AS who, a.action, a.details FROM audit_log a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT ?`, limit))));

  server.registerTool('armory_lookup', {
    title: 'Armory lookup',
    description: `Calls Blizzard's WoW: Forever armory for one character and returns the raw answer, to see what data the armory has (e.g. professions). Endpoints: ${ARMORY_ENDPOINTS.join(', ')}.`,
    inputSchema: {
      character: z.string().describe('Character as "First Surname", e.g. "Howl Gz"'),
      endpoint: z.enum(ARMORY_ENDPOINTS).default('profile'),
      region: z.enum(['us', 'eu']).optional(),
    },
  }, logged('armory_lookup', async ({ character, endpoint, region }) => {
    const armory = require('./armory');
    if (!armory.enabled()) return fail('Armory lookups are not set up on this server (Blizzard API keys).');
    const p = armory.parseCharacterInput(character);
    const reg = region || p.region || getSettings().region || 'us';
    const sub = endpoint === 'profile' ? '' : `/${endpoint}`;
    try {
      const data = await armory.raw(reg, `/profile/wow/character/${encodeURIComponent(armory.slug(p.name, p.surname))}${sub}`);
      const s = JSON.stringify(data, null, 1);
      return text(s.length > 60000 ? `${s.slice(0, 60000)}\n… (cut at 60,000 characters)` : s);
    } catch (e) { return fail(`Armory said: ${e.message}`); }
  }));

  server.registerTool('gear_sim', {
    title: 'Raid gear sim',
    description: 'Sims an item for everyone in a raid whose spec has it on a BiS list (their armory gear vs with the item), on the site\'s built-in WoWSims server, and returns the results. Takes a few seconds per player.',
    inputSchema: { raid_id: z.number().int(), item_id: z.number().int() },
  }, logged('gear_sim', async ({ raid_id, item_id }) => {
    const gs = require('./gearsim');
    let job = gs.start(raid_id, item_id);
    const until = Date.now() + 170e3;
    while (!job.done && Date.now() < until) { await new Promise((r) => setTimeout(r, 1000)); job = gs.getJob(job.id); }
    return text(job);
  }));

  return server;
}

// ---------- HTTP ----------
// Stateless Streamable HTTP: each request gets its own server + transport.
function router() {
  const r = express.Router();
  const limiter = new Map(); // simple rate limit: 120 requests a minute
  r.all('/mcp/:token', express.json({ limit: '1mb' }), async (req, res) => {
    const s = getSettings();
    if (s.ai_enabled !== '1' || !s.ai_token_hash) return res.status(404).json({ error: 'Not found.' });
    const a = Buffer.from(hash(req.params.token)); const b = Buffer.from(s.ai_token_hash);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.status(404).json({ error: 'Not found.' });
    const minute = Math.floor(Date.now() / 60e3);
    const n = (limiter.get(minute) || 0) + 1; limiter.clear(); limiter.set(minute, n);
    if (n > 120) return res.status(429).json({ error: 'Too many requests.' });
    if (req.method !== 'POST') return res.status(405).set('Allow', 'POST').json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null });
    try {
      const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
      const server = buildServer();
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

module.exports = { router, info, newLink, turnOff, _logs: logLines };
