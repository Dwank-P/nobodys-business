'use strict';
// Runs the Discord bot inside the website process and keeps its settings in the database,
// so the only thing an admin has to provide is the bot token (plus the client secret for "Sign in with Discord").
// Environment variables still work and take priority: DISCORD_TOKEN, DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET, DISCORD_GUILD_ID.
const crypto = require('node:crypto');
const { getSettings, setSetting, all, get, run, audit } = require('./db');

// Shared secret for the bot's internal API. Generated per run unless set (only needed for a standalone bot container).
if (!process.env.BOT_API_TOKEN) process.env.BOT_API_TOKEN = crypto.randomBytes(24).toString('hex');

// View Channels, Send Messages, Embed Links, Attach Files, Read Message History, Use Application Commands, Manage Messages (tidy #recipe-search),
// Create Private Threads, Send Messages in Threads, Manage Threads (crafting requests), Manage Channels and Manage Roles (one-click channel setup),
// Manage Nicknames (optional: set new members' nicknames to their main character)
const BOT_PERMISSIONS = '363327515664';
let bot = null;
let port = 3000;
let status = { state: 'off' };

const s = () => getSettings();
const tokenFromSite = () => s().discord_bot_token || '';
const token = () => process.env.DISCORD_TOKEN || tokenFromSite();
const secret = () => process.env.DISCORD_CLIENT_SECRET || s().discord_client_secret || '';

// A bot token's first part is the base64-encoded bot user ID, which is also the application (client) ID.
function idFromToken(t) {
  try {
    const id = Buffer.from(String(t).split('.')[0].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString();
    return /^\d{15,25}$/.test(id) ? id : null;
  } catch { return null; }
}
const clientId = () => process.env.DISCORD_CLIENT_ID || status.app_id || idFromToken(token());
const siteUrl = () => (process.env.SITE_URL || s().site_url || '').replace(/\/$/, '');
const configured = () => !!token();
const loginEnabled = () => !!(clientId() && secret());
const inviteUrl = () => (clientId() ? `https://discord.com/oauth2/authorize?client_id=${clientId()}&scope=bot%20applications.commands&permissions=${BOT_PERMISSIONS}` : null);
const hiddenChannels = () => { try { return new Set(JSON.parse(s().discord_hidden_channels || '[]')); } catch { return new Set(); } };

// Welcome messages need Discord's privileged Server Members intent. If it's not switched on in the Developer
// Portal, Discord refuses the login: the bot then runs without it and the Discord page says what to switch on.
let membersRefused = false;
async function restart({ keepRefused = false } = {}) {
  if (!keepRefused) membersRefused = false;
  if (bot) { const b = bot; bot = null; await b.stop().catch(() => {}); }
  status = { state: 'off' };
  if (process.env.RUN_BOT === 'false' || !token()) return;
  const { createBot } = require('../bot');
  bot = createBot({
    token: token(),
    apiToken: process.env.BOT_API_TOKEN,
    apiUrl: `http://127.0.0.1:${port}`,
    siteUrl: siteUrl(),
    guildId: process.env.DISCORD_GUILD_ID || s().discord_guild_id || null,
    membersIntent: (s().welcome_enabled === '1' || s().welcome_rename === '1') && !membersRefused,
    onIntentRefused: () => { membersRefused = true; restart({ keepRefused: true }).catch(() => {}); },
    onStatus: (st) => {
      status = { ...status, ...st }; if (st.state !== 'error') delete status.error; if (st.error) status.error = st.error;
      if (membersRefused) status.members_intent_missing = true;
    },
  });
}
// sets a member's server nickname; resolves { ok, changed, reason }
async function rename(discordId, nick) {
  if (!bot || !bot.rename) return { ok: false, reason: 'the bot is offline' };
  try { return await bot.rename(discordId, nick); } catch (e) { return { ok: false, reason: e.message }; }
}
// a DM from the bot; resolves false if the bot is off or their DMs are closed
async function dm(discordId, msg) {
  if (!bot || !bot.dm || !discordId) return false;
  try { return await bot.dm(discordId, msg); } catch { return false; }
}
async function welcomeTest(discordId) {
  if (!bot || !bot.welcomeTest) throw Object.assign(new Error('The bot isn\'t running.'), { status: 400 });
  return bot.welcomeTest(discordId);
}

function start(p) {
  port = p; restart();
  setInterval(() => { syncAllMembers().catch((e) => console.warn('[discord] member sync failed:', e.message)); }, 15 * 60e3).unref();
}

// ---------------- Access: server membership and role mapping ----------------
const SITE_ROLES = ['admin', 'raid_leader', 'member', 'pug']; // highest first
function accessSettings() {
  const st = s();
  let map = {};
  try { map = JSON.parse(st.discord_role_map || '{}'); } catch { /* */ }
  for (const r of SITE_ROLES) map[r] = Array.isArray(map[r]) ? map[r] : [];
  return {
    guild_id: guildId(),
    require_member: st.discord_require_member === '1',
    role_sync: st.discord_role_sync === '1',
    role_map: map,
    no_role: ['pending', 'member', 'deny'].includes(st.discord_no_role) ? st.discord_no_role : 'pending',
    login_mode: st.login_mode === 'discord' ? 'discord' : 'both',
  };
}
// The guild's Discord server: chosen in admin, else from env, else the only server the bot is in
function guildId() {
  const st = s();
  if (process.env.DISCORD_GUILD_ID) return process.env.DISCORD_GUILD_ID;
  if (st.discord_guild_id) return st.discord_guild_id;
  return status.guilds?.length === 1 ? status.guilds[0].id : null;
}
const guildName = () => (status.guilds || []).find((g) => g.id === guildId())?.name || s().guild_name || 'guild';
const roleNames = (ids) => ids.map((id) => get('SELECT name FROM discord_roles WHERE id = ?', id)?.name).filter(Boolean);

// member: { inGuild, roles } from Discord. Returns { allowed, role (null = don't change), reason }
function resolveAccess(member) {
  const a = accessSettings();
  if (!a.guild_id || !member) return { allowed: true, role: null };
  if (a.require_member && !member.inGuild) {
    return { allowed: false, reason: `You need to be in the ${guildName()} Discord server to sign in. Join it, then try again.` };
  }
  if (!a.role_sync) return { allowed: true, role: null };
  const have = new Set(member.roles || []);
  for (const r of SITE_ROLES) if (a.role_map[r].some((id) => have.has(id))) return { allowed: true, role: r };
  if (a.no_role === 'deny') {
    const needed = roleNames([...a.role_map.member, ...a.role_map.raid_leader, ...a.role_map.admin]);
    return { allowed: false, reason: `You need ${needed.length ? `one of these Discord roles: ${needed.join(', ')}` : 'a guild role in Discord'} to sign in.` };
  }
  return { allowed: true, role: a.no_role }; // 'member' or 'pending'
}

// Apply a resolved role to a user unless they're the owner or an admin set their role by hand
function applyRole(user, access, why = 'Discord roles') {
  if (!user || user.role === 'owner' || user.role_locked) return user;
  let role = access.role;
  if (!access.allowed) role = 'pending';
  if (!role || role === user.role) return user;
  run('UPDATE users SET role = ? WHERE id = ?', role, user.id);
  audit(null, 'user.role', `${user.display_name}: ${user.role} → ${role} (${why})`, null, user.id);
  return { ...user, role };
}

// A Discord user's picture: their own avatar, or Discord's default one
function avatarUrl(userId, hash) {
  if (hash) return `https://cdn.discordapp.com/avatars/${userId}/${hash}.${String(hash).startsWith('a_') ? 'gif' : 'png'}?size=128`;
  try { return `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(userId) >> 22n) % 6n)}.png`; } catch { return null; }
}
async function memberFromBot(userId) {
  const gid = guildId();
  if (!bot || !gid || !bot.getMember) return null;
  return bot.getMember(gid, userId);
}

async function setupGuild(opts) {
  if (!bot || !bot.setupGuild) throw Object.assign(new Error('The bot isn\'t running. Add its token first.'), { status: 400 });
  return bot.setupGuild(opts);
}
async function refreshChannels() {
  if (!bot || !bot.refreshChannels) return false;
  return bot.refreshChannels();
}

let syncing = false;
async function syncAllMembers() {
  const a = accessSettings();
  if (syncing || !bot || !guildId()) return { synced: 0, skipped: true };
  const roles = !!(a.guild_id && (a.role_sync || a.require_member));
  syncing = true;
  let n = 0;
  try {
    const users = all('SELECT * FROM users WHERE discord_id IS NOT NULL');
    for (const u of users) {
      const m = await memberFromBot(u.discord_id);
      if (m?.avatar && m.avatar !== u.discord_avatar) run('UPDATE users SET discord_avatar = ? WHERE id = ?', m.avatar, u.id);
      if (m && roles && u.role !== 'owner' && !u.role_locked) { applyRole(u, resolveAccess(m), 'Discord sync'); n++; }
      await new Promise((r) => setTimeout(r, 250)); // stay well under Discord's rate limits
    }
  } finally { syncing = false; }
  return { synced: n };
}

// Admin view: never returns the secrets themselves
function adminInfo(origin) {
  const t = token();
  const a = accessSettings();
  return {
    access: a,
    guilds: status.guilds || [],
    roles: all('SELECT * FROM discord_roles WHERE guild_id = ? OR ? IS NULL ORDER BY position DESC', a.guild_id || '', a.guild_id),
    token_set: !!t,
    token_source: process.env.DISCORD_TOKEN ? 'env' : t ? 'site' : null,
    token_hint: t ? `…${t.slice(-4)}` : null,
    secret_set: !!secret(),
    secret_source: process.env.DISCORD_CLIENT_SECRET ? 'env' : secret() ? 'site' : null,
    client_id: clientId(),
    invite_url: inviteUrl(),
    redirect_url: `${siteUrl() || origin}/api/auth/discord/callback`,
    login_enabled: loginEnabled(),
    status,
  };
}

function saveSettings({ token: newToken, clientSecret, removeToken, removeSecret, origin }) {
  let restartNeeded = false;
  if (removeToken) { setSetting('discord_bot_token', ''); restartNeeded = true; }
  if (newToken) {
    const t = String(newToken).trim();
    if (!/^[\w-]{20,}\.[\w-]{4,}\.[\w-]{20,}$/.test(t) || !idFromToken(t)) {
      const e = new Error("That doesn't look like a bot token. On the Discord Developer Portal, open your app → Bot → Reset Token, then copy it.");
      e.status = 400; throw e;
    }
    setSetting('discord_bot_token', t); restartNeeded = true;
  }
  if (removeSecret) setSetting('discord_client_secret', '');
  if (clientSecret) setSetting('discord_client_secret', String(clientSecret).trim());
  if (origin && /^https?:\/\/[^/\s]+$/.test(origin) && !process.env.SITE_URL) setSetting('site_url', origin);
  if (restartNeeded) restart();
}

function saveAccess(b) {
  const valid = (ids) => (Array.isArray(ids) ? ids : []).map(String).filter((x) => /^\d{5,25}$/.test(x));
  if (b.guild_id !== undefined) { setSetting('discord_guild_id', /^\d{5,25}$/.test(String(b.guild_id)) ? String(b.guild_id) : ''); restart(); }
  if (b.require_member !== undefined) setSetting('discord_require_member', b.require_member ? '1' : '0');
  if (b.role_sync !== undefined) setSetting('discord_role_sync', b.role_sync ? '1' : '0');
  if (b.no_role !== undefined && ['pending', 'member', 'deny'].includes(b.no_role)) setSetting('discord_no_role', b.no_role);
  if (b.login_mode !== undefined) setSetting('login_mode', b.login_mode === 'discord' ? 'discord' : 'both');
  if (b.role_map) {
    const m = {};
    for (const r of SITE_ROLES) m[r] = valid(b.role_map[r]);
    setSetting('discord_role_map', JSON.stringify(m));
  }
}

function setHiddenChannels(ids) {
  setSetting('discord_hidden_channels', JSON.stringify((ids || []).filter((x) => /^\d{5,25}$/.test(String(x))).map(String)));
}

module.exports = {
  start, restart, configured, loginEnabled, clientId, secret, siteUrl, inviteUrl, adminInfo, saveSettings, hiddenChannels, setHiddenChannels,
  accessSettings, saveAccess, guildId, welcomeTest, dm, rename, resolveAccess, applyRole, memberFromBot, avatarUrl, syncAllMembers, refreshChannels, setupGuild, status: () => status,
};
