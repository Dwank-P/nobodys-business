'use strict';
const crypto = require('node:crypto');
const express = require('express');
const { all, get, run, tx, getSettings, setSetting, audit, bumpRaid, raidChannel, channelName } = require('./db');
const auth = require('./auth');
const svc = require('./service');
const armory = require('./armory');

const { HttpError } = svc;
const { requireRole, hasRole, isRaidManager, publicUser } = auth;
const router = express.Router();

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const int = (v) => (v === undefined || v === null || v === '' ? null : Number.parseInt(v, 10));
const str = (v, max = 2000) => (v === undefined || v === null ? null : String(v).slice(0, max).trim());

function loadRaid(req) {
  const raid = get('SELECT * FROM raids WHERE id = ?', int(req.params.id));
  if (!raid) throw new HttpError(404, 'Raid not found.');
  return raid;
}
function mustManage(req, raid) {
  if (!isRaidManager(req.user, raid)) throw new HttpError(403, 'Only raid managers can do that.');
}

// Simple in-memory rate limiter for auth endpoints
const attempts = new Map();
function limit(key, max = 10, windowMs = 10 * 60e3) {
  const now = Date.now();
  const a = (attempts.get(key) || []).filter((t) => now - t < windowMs);
  a.push(now);
  attempts.set(key, a);
  if (a.length > max) throw new HttpError(429, 'Too many attempts. Try again in a few minutes.');
}

// ================= Invites =================
const INVITE_ROLES = ['member', 'raid_leader'];
function inviteStatus(inv) {
  if (!inv) return 'That invite link is not valid.';
  if (inv.revoked) return 'That invite link has been turned off.';
  if (inv.expires_at && new Date(inv.expires_at) <= new Date()) return 'That invite link has expired.';
  if (inv.max_uses != null && inv.uses >= inv.max_uses) return 'That invite link has been used up.';
  return null;
}
const findInvite = (code) => (code ? get('SELECT * FROM invites WHERE code = ?', String(code).trim()) : null);
// Claims one use atomically; returns the invite or throws
function claimInvite(code) {
  const inv = findInvite(code);
  const bad = inviteStatus(inv);
  if (bad) throw new HttpError(400, bad);
  const r = run(`UPDATE invites SET uses = uses + 1 WHERE id = ? AND revoked = 0
    AND (max_uses IS NULL OR uses < max_uses) AND (expires_at IS NULL OR expires_at > ?)`, inv.id, new Date().toISOString());
  if (!r.changes) throw new HttpError(400, 'That invite link has just run out.');
  return inv;
}

router.get('/invites/check/:code', (req, res) => {
  const inv = findInvite(req.params.code);
  const reason = inviteStatus(inv);
  res.json({ valid: !reason, reason, role: inv && !reason ? inv.role : null, expires_at: inv && !reason ? inv.expires_at : null, guild_name: getSettings().guild_name });
});

// ================= Auth =================
router.post('/auth/register', wrap(async (req, res) => {
  limit(`reg:${req.ip}`, 8);
  const username = str(req.body.username, 32);
  const password = String(req.body.password || '');
  const display = str(req.body.display_name, 48) || username;
  if (!username || !/^[\p{L}\p{N}_.-]{3,32}$/u.test(username)) throw new HttpError(400, 'Username must be 3–32 letters, numbers, dots, dashes or underscores.');
  if (password.length < 8) throw new HttpError(400, 'Password must be at least 8 characters.');
  if (get('SELECT 1 FROM users WHERE username = ?', username)) throw new HttpError(409, 'That username is taken.');
  const hasOwner = !!get("SELECT 1 FROM users WHERE role = 'owner'");
  const mode = getSettings().registration;
  let role;
  if (hasOwner && require('./discord').accessSettings().login_mode === 'discord') throw new HttpError(403, 'This guild signs in with Discord. Use "Continue with Discord".');
  if (!hasOwner) role = 'owner';
  else if (req.body.invite) role = claimInvite(req.body.invite).role; // invites skip closed/approval modes
  else if (mode === 'closed') throw new HttpError(403, 'Registration is invite-only. Ask an officer for an invite link.');
  else role = mode === 'approval' ? 'pending' : 'member';
  const r = run('INSERT INTO users (username, display_name, password_hash, role) VALUES (?,?,?,?)', username, display, auth.hashPassword(password), role);
  const { token, exp } = auth.createSession(r.lastInsertRowid);
  auth.setSessionCookie(res, token, exp);
  audit(r.lastInsertRowid, 'user.register', req.body.invite ? `${role} via invite` : role);
  res.json({ user: publicUser(get('SELECT * FROM users WHERE id = ?', r.lastInsertRowid)) });
}));

router.post('/auth/login', wrap(async (req, res) => {
  limit(`login:${req.ip}`, 15);
  const u = get('SELECT * FROM users WHERE username = ?', str(req.body.username, 64) || '');
  if (!u || !auth.verifyPassword(String(req.body.password || ''), u.password_hash)) throw new HttpError(401, 'Wrong username or password.');
  const { token, exp } = auth.createSession(u.id);
  auth.setSessionCookie(res, token, exp);
  res.json({ user: publicUser(u) });
}));

router.post('/auth/logout', (req, res) => {
  if (req.sessionToken) auth.destroySession(req.sessionToken);
  auth.clearSessionCookie(res);
  res.json({ ok: true });
});

// ================= Discord OAuth login =================
const discord = require('./discord');
const discordLoginEnabled = () => discord.loginEnabled();
const reqOrigin = (req) => `${req.protocol}://${req.get('host')}`;
const discordRedirect = (req) => process.env.DISCORD_REDIRECT_URI || `${discord.siteUrl() || reqOrigin(req)}/api/auth/discord/callback`;
const OAUTH_COOKIE = 'rf_oauth';

router.get('/auth/discord', (req, res) => {
  if (!discordLoginEnabled()) return res.redirect('/login?error=' + encodeURIComponent('Discord login is not configured.'));
  const st = crypto.randomBytes(16).toString('hex');
  const mode = req.query.link === '1' && req.user ? 'link' : 'login';
  const inv = /^[A-Za-z0-9]{6,40}$/.test(String(req.query.invite || '')) ? req.query.invite : '';
  const secure = auth.secureFlag(req);
  res.setHeader('Set-Cookie', `${OAUTH_COOKIE}=${st}.${mode}.${inv}; Path=/api/auth/discord; HttpOnly; SameSite=Lax; Max-Age=600${secure}`);
  const acc = discord.accessSettings();
  const scope = acc.guild_id && (acc.require_member || acc.role_sync) ? 'identify guilds.members.read' : 'identify';
  const q = new URLSearchParams({ client_id: discord.clientId(), response_type: 'code', scope, redirect_uri: discordRedirect(req), state: st, prompt: 'none' });
  res.redirect(`https://discord.com/oauth2/authorize?${q}`);
});

router.get('/auth/discord/callback', async (req, res) => {
  const fail = (msg) => res.redirect('/login?error=' + encodeURIComponent(msg));
  try {
    const cookie = (req.headers.cookie || '').split(';').map((c) => c.trim()).find((c) => c.startsWith(`${OAUTH_COOKIE}=`));
    const [st, mode, inviteCode] = cookie ? cookie.slice(OAUTH_COOKIE.length + 1).split('.') : [];
    res.append('Set-Cookie', `${OAUTH_COOKIE}=; Path=/api/auth/discord; Max-Age=0`);
    if (req.query.error) return fail('Discord sign-in was cancelled.');
    if (!st || st !== req.query.state || !req.query.code) return fail('Discord sign-in expired. Please try again.');

    const tok = await fetch('https://discord.com/api/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: discord.clientId(), client_secret: discord.secret(), grant_type: 'authorization_code', code: String(req.query.code), redirect_uri: discordRedirect(req) }),
    });
    if (!tok.ok) return fail('Discord did not accept the sign-in. Check the redirect URL in the Discord developer portal.');
    const { access_token } = await tok.json();
    const meRes = await fetch('https://discord.com/api/users/@me', { headers: { Authorization: `Bearer ${access_token}` } });
    if (!meRes.ok) return fail('Could not read your Discord profile.');
    const d = await meRes.json();
    const dName = d.username;
    let display = d.global_name || d.username;

    // Check membership of the guild's Discord server and its roles
    let member = null;
    const acc = discord.accessSettings();
    if (acc.guild_id && (acc.require_member || acc.role_sync)) {
      const mr = await fetch(`https://discord.com/api/users/@me/guilds/${acc.guild_id}/member`, { headers: { Authorization: `Bearer ${access_token}` } });
      if (mr.ok) { const m = await mr.json(); member = { inGuild: true, roles: m.roles || [], nick: m.nick || null, avatar: m.avatar ? `https://cdn.discordapp.com/guilds/${acc.guild_id}/users/${d.id}/avatars/${m.avatar}.${m.avatar.startsWith('a_') ? 'gif' : 'png'}?size=128` : null }; }
      else if (mr.status === 404) member = { inGuild: false, roles: [] };
      else member = await discord.memberFromBot(d.id); // e.g. rate limited: ask the bot instead
    }
    const access = discord.resolveAccess(member);
    if (member?.nick) display = member.nick;
    const dAvatar = member?.avatar || discord.avatarUrl(d.id, d.avatar);

    // Linking from the profile page while signed in
    if (mode === 'link' && req.user) {
      const other = get('SELECT * FROM users WHERE discord_id = ?', d.id);
      if (other && other.id !== req.user.id) {
        if (!other.is_shadow) return res.redirect('/profile?error=' + encodeURIComponent('That Discord account is already linked to another member.'));
        tx(() => {
          run('UPDATE characters SET user_id = ? WHERE user_id = ?', req.user.id, other.id);
          run('UPDATE signups SET user_id = ? WHERE user_id = ?', req.user.id, other.id);
          run('DELETE FROM users WHERE id = ?', other.id);
        });
      }
      run('UPDATE users SET discord_id = ?, discord_name = ?, discord_avatar = ? WHERE id = ?', d.id, dName, dAvatar, req.user.id);
      audit(req.user.id, 'discord.link', dName);
      discord.applyRole(get('SELECT * FROM users WHERE id = ?', req.user.id), access);
      return res.redirect('/profile?linked=1');
    }

    let u = get('SELECT * FROM users WHERE discord_id = ?', d.id);
    if (u) {
      // Owners and hand-set roles are never locked out; everyone else must pass the Discord check
      if (!access.allowed && u.role !== 'owner' && !u.role_locked) { discord.applyRole(u, access); return fail(access.reason); }
      discord.applyRole(u, access);
      // Accounts first created by the bot become full accounts on first web login
      run('UPDATE users SET discord_name = ?, is_shadow = 0, display_name = CASE WHEN is_shadow = 1 THEN ? ELSE display_name END WHERE id = ?', dName, display, u.id);
      // A pending member who follows an invite link is let in
      if (inviteCode && u.role === 'pending') {
        try { run('UPDATE users SET role = ? WHERE id = ?', claimInvite(inviteCode).role, u.id); } catch { /* invalid invite: stay pending */ }
      }
    } else {
      const hasOwner = !!get("SELECT 1 FROM users WHERE role = 'owner'");
      const regMode = getSettings().registration;
      let role;
      let locked = 0;
      if (hasOwner && !access.allowed) return fail(access.reason);
      if (!hasOwner) role = 'owner';
      else if (access.role && access.role !== 'pending') role = access.role; // Discord roles decide
      else if (inviteCode) {
        try { role = claimInvite(inviteCode).role; locked = acc.role_sync ? 1 : 0; } catch (e) { return fail(e.message); }
      } else if (access.role === 'pending') role = 'pending';
      else if (regMode === 'closed') return fail('Registration is invite-only. Ask an officer for an invite link.');
      else role = regMode === 'approval' ? 'pending' : 'member';
      const r = run('INSERT INTO users (display_name, discord_id, discord_name, role, role_locked) VALUES (?,?,?,?,?)', display, d.id, dName, role, locked);
      audit(r.lastInsertRowid, 'user.register', `${role} via Discord`);
    }
    run('UPDATE users SET discord_avatar = ? WHERE discord_id = ?', dAvatar, d.id);
    u = get('SELECT * FROM users WHERE discord_id = ?', d.id);
    const { token, exp } = auth.createSession(u.id);
    const secure = auth.secureFlag(req);
    res.append('Set-Cookie', `${auth.COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Expires=${new Date(exp).toUTCString()}${secure}`);
    res.redirect('/');
  } catch (e) {
    console.error('[discord-oauth]', e);
    fail('Discord sign-in failed. Please try again.');
  }
});

// ================= Meta =================
router.get('/meta', (req, res) => {
  const classes = all('SELECT * FROM classes ORDER BY sort, name');
  const specs = all('SELECT * FROM specs ORDER BY name');
  for (const c of classes) c.specs = specs.filter((s) => s.class_id === c.id);
  const s = getSettings();
  res.json({
    me: publicUser(req.user),
    classes,
    instances: all('SELECT * FROM instances ORDER BY sort, name'),
    settings: { craft_channel_id: s.craft_channel_id || null, recipe_channel_id: s.recipe_channel_id || null, setup_open: req.user?.role === 'owner' && s.setup_dismissed !== '1' && !setupSteps(req).complete, post_before_hours: s.post_before_hours === '' || s.post_before_hours == null ? null : Number(s.post_before_hours), guild_name: s.guild_name, site_tagline: s.site_tagline ?? 'WoW Forever raids', ...require('./live').logoUrls(), region: s.region, timezone: require('./tz').zone(), agent_feedback_open: hasRole(req.user, 'admin') ? require('./agentfeedback').openCount() : undefined, registration: s.registration, discord_channel_id: hasRole(req.user, 'admin') ? s.discord_channel_id : undefined,
      ...(hasRole(req.user, 'admin') ? { welcome_enabled: s.welcome_enabled, welcome_message: s.welcome_message, welcome_ask_main: s.welcome_ask_main, welcome_rename: s.welcome_rename, welcome_channel_id: s.welcome_channel_id, welcome_only_new: s.welcome_only_new } : {}),
      raid_notify_enabled: s.raid_notify_enabled, attendance_late_min: s.attendance_late_min, attendance_left_min: s.attendance_left_min, attendance_weeks: s.attendance_weeks, readiness: require('./readiness').config(), remind_default_min: require('./reminders').defaultMinutes(), sr_remind_default_min: require('./reminders').srDefaultMinutes(), loot_default: require('./loot').defaults().mode, sr_default: require('./loot').defaults().sr_count,
      ...(hasRole(req.user, 'admin') ? { sims_view_role: s.sims_view_role || 'raid_leader', sims_approved: JSON.parse(s.sims_approved || '[]'), loot_council: JSON.parse(s.loot_council || '[]') } : {}) },
    armory_enabled: armory.enabled(),
    bot_enabled: discord.configured(),
    discord_login: discordLoginEnabled(),
    login_mode: discord.accessSettings().login_mode,
    sims_mode: require('./sims').mode(),
    role_sync: discord.accessSettings().role_sync && !!discord.guildId(),
    needs_setup: !get("SELECT 1 FROM users WHERE role = 'owner'"),
    pending_count: hasRole(req.user, 'admin') ? get("SELECT COUNT(*) c FROM users WHERE role = 'pending'").c : 0,
  });
});

// Everything below requires a signed-in user
router.use((req, res, next) => (req.user ? next() : res.status(401).json({ error: 'Please sign in.' })));

// ================= Me =================
router.patch('/me', wrap(async (req, res) => {
  const u = req.user;
  if (req.body.display_name) run('UPDATE users SET display_name = ? WHERE id = ?', str(req.body.display_name, 48), u.id);
  if (req.body.new_password) {
    if (u.password_hash && !auth.verifyPassword(String(req.body.current_password || ''), u.password_hash)) throw new HttpError(400, 'Current password is wrong.');
    if (String(req.body.new_password).length < 8) throw new HttpError(400, 'New password must be at least 8 characters.');
    run('UPDATE users SET password_hash = ? WHERE id = ?', auth.hashPassword(String(req.body.new_password)), u.id);
  }
  res.json({ user: publicUser(get('SELECT * FROM users WHERE id = ?', u.id)) });
}));

// Site tour: remember the newest tour version this member has seen (finished or skipped)
router.post('/me/tour', (req, res) => {
  const v = Math.max(0, Math.min(1000, int(req.body.version) || 0));
  run('UPDATE users SET tour_seen = ? WHERE id = ?', v, req.user.id);
  res.json({ tour_seen: v });
});

router.post('/me/link-code', (req, res) => {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const code = Array.from(crypto.randomBytes(6), (b) => alphabet[b % alphabet.length]).join('');
  run('DELETE FROM link_codes WHERE user_id = ?', req.user.id);
  run('INSERT INTO link_codes (code, user_id, expires_at) VALUES (?,?,?)', code, req.user.id, new Date(Date.now() + 15 * 60e3).toISOString());
  res.json({ code, expires_in: 900 });
});
router.delete('/me/discord', (req, res) => {
  run('UPDATE users SET discord_id = NULL, discord_name = NULL WHERE id = ?', req.user.id);
  res.json({ ok: true });
});

// ================= Dashboard / activity =================
router.get('/dashboard', (req, res) => {
  const upcoming = svc.listRaids({ when: 'upcoming', limit: 12 });
  const mine = all(`SELECT s.raid_id, s.status, s.roster_state, s.group_no, c.name, c.surname FROM signups s JOIN characters c ON c.id = s.character_id WHERE s.user_id = ?`, req.user.id);
  const myMap = Object.fromEntries(mine.map((m) => [m.raid_id, m]));
  for (const r of upcoming) r.my_signup = myMap[r.id] || null;
  const seriesInfo = {};
  for (const r of upcoming) if (r.series_id) r.series = seriesInfo[r.series_id] ??= require('./series').info(r.series_id);
  const stats = {
    members: get("SELECT COUNT(*) c FROM users WHERE role NOT IN ('pending', 'pug')").c,
    characters: get('SELECT COUNT(*) c FROM characters').c,
    upcoming: upcoming.length,
    raids_total: get('SELECT COUNT(*) c FROM raids').c,
  };
  const classMix = all(`SELECT cl.name, cl.color, COUNT(c.id) n FROM classes cl LEFT JOIN characters c ON c.class_id = cl.id GROUP BY cl.id ORDER BY cl.sort`);
  res.json({ upcoming, stats, class_mix: classMix, my_characters: svc.listCharacters({ userId: req.user.id }) });
});

// ---- AI agent feedback (admins): what agents couldn't do, with answers that go into the agents' guide ----
router.get('/admin/agent-feedback', requireRole('admin'), (req, res) => {
  const fb = require('./agentfeedback');
  res.json({ items: fb.list({ status: req.query.status ? String(req.query.status) : null }), kinds: fb.KINDS, statuses: fb.STATUSES });
});
router.patch('/admin/agent-feedback/:id', requireRole('admin'), (req, res) => {
  const f = require('./agentfeedback').update(int(req.params.id), { status: req.body.status, answer: req.body.answer, share: req.body.share }, req.user.id);
  audit(req.user.id, 'ai.feedback_update', `#${f.id}: ${f.status}${req.body.answer !== undefined ? ' (answered)' : ''}`);
  res.json(f);
});
router.delete('/admin/agent-feedback/:id', requireRole('admin'), (req, res) => { require('./agentfeedback').remove(int(req.params.id)); res.json({ ok: true }); });

router.get('/activity', (req, res) => {
  const rows = all(`SELECT a.*, u.display_name, r.title AS raid_title FROM audit_log a
    LEFT JOIN users u ON u.id = a.user_id LEFT JOIN raids r ON r.id = a.raid_id
    ORDER BY a.id DESC LIMIT ?`, Math.min(int(req.query.limit) || 30, 200));
  res.json(rows);
});

// ================= Discord channels (reported by the bot) =================
router.get('/discord/channels', requireRole('member'), (req, res) => {
  const hidden = discord.hiddenChannels();
  res.json(all('SELECT * FROM discord_channels ORDER BY category IS NOT NULL, category, position, name')
    .filter((c) => !hidden.has(c.id)).map((c) => ({ ...c, can_post: !!c.can_post })));
});

// Ask the bot to re-read channels now (raid leaders use this from the channel dropdowns)
let lastChanRefresh = 0;
router.post('/discord/channels/refresh', requireRole('raid_leader'), wrap(async (req, res) => {
  if (Date.now() - lastChanRefresh > 5e3) { lastChanRefresh = Date.now(); await discord.refreshChannels().catch(() => false); }
  const hidden = discord.hiddenChannels();
  res.json(all('SELECT * FROM discord_channels ORDER BY category IS NOT NULL, category, position, name')
    .filter((c) => !hidden.has(c.id)).map((c) => ({ ...c, can_post: !!c.can_post })));
}));

// Admin → Discord
router.get('/admin/discord', requireRole('admin'), (req, res) => {
  const hidden = discord.hiddenChannels();
  res.json({
    ...discord.adminInfo(reqOrigin(req)),
    default_channel_id: getSettings().discord_channel_id || null,
    skipped_channels: (() => { try { return JSON.parse(getSettings().discord_skipped_channels || '[]'); } catch { return []; } })(),
    bot_perms: (() => { try { return JSON.parse(getSettings().discord_bot_perms || '[]'); } catch { return []; } })(),
    channels: all('SELECT * FROM discord_channels ORDER BY category IS NOT NULL, category, position, name').map((c) => ({ ...c, can_post: !!c.can_post, can_thread: !!c.can_thread, hidden: hidden.has(c.id) })),
  });
});
router.put('/admin/discord', requireRole('admin'), (req, res) => {
  discord.saveSettings({
    token: req.body.token, clientSecret: req.body.client_secret, removeToken: !!req.body.remove_token, removeSecret: !!req.body.remove_secret,
    origin: reqOrigin(req),
  });
  audit(req.user.id, 'settings.update', 'Discord');
  res.json(discord.adminInfo(reqOrigin(req)));
});
router.put('/admin/discord/access', requireRole('admin'), (req, res) => {
  const b = req.body;
  if (b.login_mode === 'discord' && !discord.loginEnabled()) throw new HttpError(400, 'Turn on "Sign in with Discord" (client secret) before making it the only way to join.');
  discord.saveAccess(b);
  audit(req.user.id, 'settings.update', 'Discord access');
  res.json(discord.adminInfo(reqOrigin(req)));
});
router.post('/admin/discord/sync', requireRole('admin'), async (req, res) => {
  const r = await discord.syncAllMembers();
  if (r.skipped) throw new HttpError(400, 'Nothing to sync: connect the bot, pick the server, and turn on a membership or role rule.');
  res.json(r);
});
// Game data (WoWSims database + BiS lists)
const schedule = () => {
  const ds = require('./datasync');
  return { game_hours: ds.refreshHours('game'), bis_hours: ds.refreshHours('bis'), gear_score_penalty: Number(getSettings().gear_score_penalty) || 25 };
};
router.get('/admin/gamedata', requireRole('admin'), (req, res) => res.json({ ...require('./datasync').status(), gear_recheck: require('./gearscore').recheckStatus(), schedule: schedule() }));
// how often the item/loot data and BiS lists refresh (hours, 0 = off), and how many score points 1% behind the best costs
router.put('/admin/gamedata/schedule', requireRole('admin'), (req, res) => {
  const b = req.body || {};
  for (const [k, key, max] of [['game_hours', 'game_refresh_hours', 48], ['bis_hours', 'bis_refresh_hours', 168]]) {
    if (b[k] === undefined) continue;
    const h = Number(b[k]);
    if (!Number.isFinite(h) || h < 0 || h > max) throw new HttpError(400, `Choose between 0 (off) and ${max} hours.`);
    setSetting(key, String(h));
  }
  if (b.gear_score_penalty !== undefined) {
    const p = Number(b.gear_score_penalty);
    if (!Number.isFinite(p) || p < 1 || p > 100) throw new HttpError(400, 'Points per 1% must be between 1 and 100.');
    setSetting('gear_score_penalty', String(p));
  }
  res.json(schedule());
});
// how often characters' gear is re-checked on the armory (hours; 0 = off)
router.put('/admin/gamedata/gear-recheck', requireRole('admin'), (req, res) => {
  const h = Number(req.body.hours);
  if (!Number.isFinite(h) || h < 0 || h > 48) throw new HttpError(400, 'Choose between 0 (off) and 48 hours.');
  setSetting('gear_recheck_hours', String(h));
  res.json(require('./gearscore').recheckStatus());
});
router.post('/admin/gamedata/refresh', requireRole('admin'), (req, res) => {
  const ds = require('./datasync');
  const what = req.body.what || 'all';
  (async () => {
    if (what === 'all' || what === 'game') await ds.syncGameData({ force: true });
    if (what === 'gear') { await require('./gearscore').recheckAll({ force: true }); return; }
    if (what === 'all' || what === 'bis') await ds.syncBis({ onlySpecId: int(req.body.spec_id) || null, onlySource: ds.SOURCES.includes(req.body.source) ? req.body.source : null });
  })().catch((e) => console.warn('[data]', e.message));
  res.json({ ok: true, started: true });
});
router.put('/admin/gamedata/bis-url', requireRole('admin'), (req, res) => {
  require('./datasync').setSpecUrl(int(req.body.spec_id), req.body.source, req.body.url);
  res.json({ ok: true });
});
router.put('/admin/gamedata/default-source', requireRole('admin'), (req, res) => {
  if (!['wowtbc', 'wowhead'].includes(req.body.source)) throw new HttpError(400, 'Unknown source.');
  setSetting('bis_default_source', req.body.source);
  res.json({ ok: true });
});

// Built-in WoWSims
router.get('/admin/sims', requireRole('admin'), (req, res) => res.json(require('./sims').info()));
router.put('/admin/sims', requireRole('admin'), (req, res) => {
  if (!['builtin', 'link', 'off'].includes(req.body.mode)) throw new HttpError(400, 'Mode must be builtin, link or off.');
  setSetting('sims_mode', req.body.mode);
  require('./sims').apply();
  audit(req.user.id, 'settings.update', `Sims: ${req.body.mode}`);
  res.json(require('./sims').info());
});
router.post('/admin/sims/update', requireRole('admin'), async (req, res) => {
  res.json(await require('./sims').update({ force: !!req.body.force }));
});
router.get('/sims/status', (req, res) => { const i = require('./sims').info(); res.json({ mode: i.mode, state: i.state, version: i.version }); });

// One click: the bot makes a category with signup, crafting and recipe search channels, sets their permissions, and the site uses them
// One click: the bot makes categories and channels from a layout, sets their permissions, and the site uses them.
// body: { role_id, crafting: { category, search, requests } | null, signups: { category, channels: [{ name, instance_id, default }] } | null }
router.post('/admin/discord/setup-server', requireRole('admin'), async (req, res) => {
  const b = req.body || {};
  const groups = [];
  const nm = (v, d) => (String(v ?? '').trim() || d).slice(0, 100);
  if (b.crafting) {
    const ch = [];
    if (b.crafting.search !== false) ch.push({ key: 'recipes', name: nm(b.crafting.search, 'search'), kind: 'recipes' });
    if (b.crafting.requests !== false) ch.push({ key: 'crafting', name: nm(b.crafting.requests, 'requests'), kind: 'crafting' });
    groups.push({ category: nm(b.crafting.category, 'Crafting'), channels: ch });
  }
  const signupRows = Array.isArray(b.signups?.channels) ? b.signups.channels.filter((c) => String(c.name || '').trim()).slice(0, 20) : [];
  if (b.signups && signupRows.length) {
    groups.push({ category: nm(b.signups.category, 'Sign ups'), channels: signupRows.map((c, i) => ({ key: `signup-${i}`, name: c.name, kind: 'signups' })) });
  }
  if (!groups.length) throw new HttpError(400, 'Pick at least one thing to set up.');
  const r = await discord.setupGuild({ role_id: b.role_id || null, groups });
  if (r.channels.crafting) setSetting('craft_channel_id', r.channels.crafting);
  if (r.channels.recipes) { setSetting('recipe_channel_id', r.channels.recipes); setSetting('recipe_howto_message_id', ''); }
  signupRows.forEach((c, i) => {
    const id = r.channels[`signup-${i}`]; if (!id) return;
    if (c.default) setSetting('discord_channel_id', id);
    if (int(c.instance_id)) run('UPDATE instances SET discord_channel_id = ? WHERE id = ?', id, int(c.instance_id));
  });
  if (signupRows.length && !signupRows.some((c) => c.default) && r.channels['signup-0'] && !getSettings().discord_channel_id) setSetting('discord_channel_id', r.channels['signup-0']);
  // channels the site uses are never hidden from pickers
  const hidden = discord.hiddenChannels(); Object.values(r.channels).forEach((id) => hidden.delete(id)); discord.setHiddenChannels([...hidden]);
  audit(req.user.id, 'discord.setup', `${[...r.created, ...r.updated].join(', ') || 'nothing to change'} in ${r.guild}`);
  res.json(r);
});

// ================= DKP =================
const dkp = require('./dkp');
const dkpManager = (req) => dkp.canManage(req.user);
const mustDkp = (req) => { if (!dkpManager(req)) throw new HttpError(403, 'Only DKP managers can do that.'); };
router.get('/dkp', requireRole('member'), (req, res) => {
  const cfg = dkp.config();
  const all_ = dkp.canViewAll(req.user);
  const mine = new Set(dkp.accountsOf(req.user.id));
  res.json({
    config: cfg, can_manage: dkpManager(req), can_view_all: all_, mine: [...mine],
    accounts: all_ ? dkp.accounts() : dkp.accounts().filter((a) => mine.has(a.key)),
    events: all_ ? dkp.events({ limit: 40 }) : [], last_decay: getSettings().dkp_last_decay || null,
  });
});
router.get('/dkp/history', requireRole('member'), (req, res) => {
  const account = req.query.account ? String(req.query.account) : null;
  // members who can't see everyone only get their own history
  if (!dkp.canViewAll(req.user)) {
    const mine = dkp.accountsOf(req.user.id);
    if (!account || !mine.includes(account)) { if (!mine.length) return res.json([]); return res.json(dkp.history({ account: mine[0], limit: Math.min(int(req.query.limit) || 200, 1000), before: int(req.query.before) || null })); }
  }
  res.json(dkp.history({ account, limit: Math.min(int(req.query.limit) || 200, 1000), before: int(req.query.before) || null }));
});
router.put('/dkp/config', requireRole('member'), (req, res) => {
  if (!auth.hasRole(req.user, 'admin')) throw new HttpError(403, 'Only admins can change the DKP rules.');
  const c = dkp.saveConfig(req.body || {});
  audit(req.user.id, 'dkp.settings', 'Changed the DKP rules');
  res.json(c);
});
// add or take points: { characters: [ids] | accounts: [keys], amount, note, reason? }
router.post('/dkp/adjust', requireRole('member'), (req, res) => {
  mustDkp(req);
  const amount = Number(req.body.amount);
  if (!Number.isFinite(amount) || !amount) throw new HttpError(400, 'Enter how many points (negative to take some away).');
  const note = String(req.body.note || '').trim().slice(0, 200);
  if (!note) throw new HttpError(400, 'Add a reason, so the history makes sense later.');
  let ids = (Array.isArray(req.body.characters) ? req.body.characters : []).map(int).filter(Boolean);
  if (Array.isArray(req.body.accounts) && req.body.accounts.length) {
    const want = new Set(req.body.accounts.map(String));
    ids = ids.concat(dkp.accounts().filter((a) => want.has(a.key)).map((a) => a.main.id));
  }
  if (!ids.length) throw new HttpError(400, 'Pick who gets the points.');
  const r = dkp.record({ kind: 'adjust', reason: 'manual', amount, recipients: [...new Set(ids)].map((character_id) => ({ character_id })), note, by_user: req.user.id, capsApply: false });
  audit(req.user.id, 'dkp.adjust', `${amount > 0 ? '+' : ''}${amount} to ${r.rows} · ${note}`);
  res.json(r);
});
router.post('/dkp/revert/:uid', requireRole('member'), (req, res) => {
  mustDkp(req);
  const n = dkp.revert(String(req.params.uid), req.user.id);
  if (!n) throw new HttpError(404, 'Nothing to undo there (already undone?).');
  audit(req.user.id, 'dkp.revert', `Undid ${req.params.uid} (${n} rows)`);
  res.json({ ok: true, rows: n });
});
router.post('/dkp/decay', requireRole('member'), (req, res) => {
  mustDkp(req);
  const preview = !!req.body.preview;
  const r = dkp.decay({ percent: req.body.percent, byUser: req.user.id, preview, note: req.body.note ? String(req.body.note).slice(0, 120) : null });
  if (!preview) audit(req.user.id, 'dkp.decay', `${r.percent}% decay on ${r.changes.length} balances`);
  res.json({ ...r, changes: r.changes.map((c) => ({ key: c.account.key, name: c.account.name, before: c.before, after: c.after, delta: c.delta })) });
});
// the log string the addon makes (/nb → DKP → Upload)
// the addon's upload string: DKP changes (DKP managers) and attendance (raid leaders or DKP managers)
router.post('/dkp/import', requireRole('member'), (req, res) => {
  const ax = require('./addonexport');
  let parsed;
  try { parsed = ax.decodeLog(String(req.body.text || '')); } catch (e) { throw new HttpError(400, e.message); }
  const raidId = parsed.raid_id && get('SELECT 1 FROM raids WHERE id = ?', parsed.raid_id) ? parsed.raid_id : null;
  const hasAtt = !!(parsed.attendance && parsed.attendance.list.length && raidId);
  const canAtt = dkpManager(req) || (raidId && auth.isRaidManager(req.user, get('SELECT * FROM raids WHERE id = ?', raidId)));
  // loot handed out by rolls, soft reserve or council goes to the loot history; the rest are point changes
  const lootEvents = parsed.events.filter((e) => e.kind === 'loot');
  parsed.events = parsed.events.filter((e) => e.kind !== 'loot');
  if (parsed.events.length) mustDkp(req);
  else if ((hasAtt || lootEvents.length) && !canAtt) throw new HttpError(403, 'Only raid leaders and DKP managers can upload attendance and loot.');
  const loot = lootEvents.length && canAtt ? require('./loot').importLoot(lootEvents, { raid_id: raidId }) : 0;
  const r = parsed.events.length ? dkp.importEvents(parsed.events, { raid_id: raidId, byUser: req.user.id }) : { events: 0, rows: 0, duplicates: 0, unknown: [], reverted: 0 };
  r.loot = loot;
  if (loot) audit(req.user.id, 'loot.import', `${loot} item${loot === 1 ? '' : 's'} from the addon`, raidId);
  if (parsed.events.length) audit(req.user.id, 'dkp.import', `${r.events} events from the addon (${r.rows} points rows${r.duplicates ? `, ${r.duplicates} already here` : ''})`);
  let attendance = null;
  if (hasAtt && canAtt) {
    attendance = require('./attendance').importAddon(raidId, parsed.attendance);
    audit(req.user.id, 'attendance.import', `${parsed.attendance.list.length} players from the addon`, raidId);
  }
  res.json({ ...r, recorder: parsed.recorder, attendance, raid_id: raidId });
});
// ---- loot: soft reserves and history ----
router.get('/raids/:id/loot-items', requireRole('pug'), (req, res) => res.json(require('./loot').raidLoot(loadRaid(req))));
router.get('/raids/:id/loot-history', requireRole('member'), (req, res) => res.json(require('./loot').history(loadRaid(req).id)));
router.put('/raids/:id/softres', requireRole('pug'), (req, res) => {
  const raid = loadRaid(req);
  const c = get('SELECT * FROM characters WHERE id = ?', int(req.body.character_id));
  if (!c) throw new HttpError(404, 'Character not found.');
  const mgr = isRaidManager(req.user, raid);
  if (c.user_id !== req.user.id && !mgr) throw new HttpError(403, "That character isn't yours.");
  // raid managers can change anyone's reserves, their own included, even once they're locked or the raid has started
  const ids = require('./loot').setReserves(raid, c.id, req.body.items, { force: mgr });
  audit(req.user.id, 'softres.set', `${c.name}: ${ids.length} item${ids.length === 1 ? '' : 's'}${c.user_id !== req.user.id ? ' (for them)' : ''}`, raid.id);
  bumpRaid(raid.id);
  res.json(svc.getRaid(raid.id).loot);
});
// lock or unlock soft reserves: once locked, only raid managers can change them
router.post('/raids/:id/softres/lock', requireRole('member'), (req, res) => {
  const raid = loadRaid(req);
  if (!isRaidManager(req.user, raid)) throw new HttpError(403, 'Only raid managers can lock soft reserves.');
  const locked = req.body.locked ? 1 : 0;
  run('UPDATE raids SET sr_locked = ? WHERE id = ?', locked, raid.id);
  audit(req.user.id, locked ? 'softres.lock' : 'softres.unlock', raid.title, raid.id);
  bumpRaid(raid.id);
  res.json(svc.getRaid(raid.id).loot);
});
// ---- member history and officer notes (raid leaders and up; never the member themselves) ----
router.get('/members/:id/history', requireRole('raid_leader'), (req, res) => {
  const id = int(req.params.id);
  if (id === req.user.id && !auth.hasRole(req.user, 'admin')) throw new HttpError(403, "Officers' notes about you aren't shown to you.");
  const h = require('./members').history(id);
  if (!h) throw new HttpError(404, 'Member not found.');
  const a = require('./attendance').stats({ userId: id }).members[0] || null;
  const accts = dkp.accountsOf(id);
  const bal = dkp.config().enabled ? dkp.accounts().filter((x) => accts.includes(x.key)).reduce((n, x) => n + x.balance, 0) : null;
  res.json({ ...h, characters: svc.listCharacters({ userId: id }), attendance: a, dkp: bal });
});
router.post('/members/:id/notes', requireRole('raid_leader'), (req, res) => {
  const id = int(req.params.id);
  if (id === req.user.id) throw new HttpError(400, "You can't write notes about yourself.");
  if (!get('SELECT 1 FROM users WHERE id = ?', id)) throw new HttpError(404, 'Member not found.');
  require('./members').addNote(id, req.user.id, req.body.text);
  res.json(require('./members').notes(id));
});
router.delete('/member-notes/:id', requireRole('raid_leader'), (req, res) => {
  const n = get('SELECT * FROM member_notes WHERE id = ?', int(req.params.id));
  if (!n) throw new HttpError(404, 'Note not found.');
  if (n.author_id !== req.user.id && !auth.hasRole(req.user, 'admin')) throw new HttpError(403, 'Only the author or an admin can delete a note.');
  run('DELETE FROM member_notes WHERE id = ?', n.id);
  res.json(require('./members').notes(n.user_id));
});
// ---- readiness (raid managers) ----
router.get('/raids/:id/readiness', requireRole('member'), (req, res) => res.json(require('./readiness').forRaid(attendanceRaid(req).id)));
router.post('/raids/:id/readiness/check', requireRole('member'), async (req, res) => {
  const id = attendanceRaid(req).id;
  const n = await require('./readiness').checkRaid(id, { force: !!req.body.force });
  res.json({ checked: n, ...require('./readiness').forRaid(id) });
});
router.post('/raids/:id/readiness/message', requireRole('member'), async (req, res) => {
  const id = attendanceRaid(req).id;
  const rd = require('./readiness');
  const ids = req.body.character_id ? [int(req.body.character_id)]
    : rd.forRaid(id).list.filter((x) => x.issues?.length && x.can_dm && !x.notified_at).map((x) => x.character_id);
  let sent = 0, closed = 0;
  for (const cid of ids) { if (await rd.message(id, cid, req.user.id)) sent++; else closed++; }
  if (req.body.character_id && !sent) throw new HttpError(400, "Couldn't message them: their Discord DMs are closed, or the bot is offline.");
  res.json({ sent, closed, ...rd.forRaid(id) });
});
// ---- attendance ----
router.get('/attendance', requireRole('member'), (req, res) => {
  const att = require('./attendance');
  const everyone = auth.hasRole(req.user, 'raid_leader');
  res.json({ ...att.stats(everyone ? {} : { userId: req.user.id }), config: att.config(), all: everyone });
});
const attendanceRaid = (req) => {
  const raid = get('SELECT * FROM raids WHERE id = ?', int(req.params.id));
  if (!raid) throw new HttpError(404, 'Raid not found.');
  if (!auth.isRaidManager(req.user, raid)) throw new HttpError(403, "Only this raid's managers can see its attendance.");
  return raid;
};
router.get('/raids/:id/attendance', requireRole('member'), (req, res) => res.json(require('./attendance').forRaid(attendanceRaid(req).id)));
router.put('/raids/:id/attendance', requireRole('member'), (req, res) => {
  const id = attendanceRaid(req).id;
  const list = Array.isArray(req.body.list) ? req.body.list : [req.body];
  for (const x of list.slice(0, 200)) require('./attendance').setManual(id, { character_id: x.character_id ? int(x.character_id) : null, name: x.name, status: x.status || null });
  audit(req.user.id, 'attendance.set', `${list.length} player${list.length === 1 ? '' : 's'}`, id);
  res.json(require('./attendance').forRaid(id));
});
router.get('/dkp/prices', requireRole('member'), (req, res) => res.json(all(`SELECT p.*, i.name, i.quality FROM dkp_prices p LEFT JOIN wow_items i ON i.id = p.item_id ORDER BY i.name`)));
router.put('/dkp/prices/:item', requireRole('member'), (req, res) => {
  if (!auth.hasRole(req.user, 'admin')) throw new HttpError(403, 'Only admins can set item prices.');
  const id = int(req.params.item);
  if (!get('SELECT 1 FROM wow_items WHERE id = ?', id)) throw new HttpError(404, 'Unknown item.');
  if (req.body.remove) run('DELETE FROM dkp_prices WHERE item_id = ?', id);
  else run('INSERT OR REPLACE INTO dkp_prices (item_id, price, min_bid, note) VALUES (?,?,?,?)', id,
    req.body.price === '' || req.body.price == null ? null : Number(req.body.price), req.body.min_bid === '' || req.body.min_bid == null ? null : Number(req.body.min_bid), req.body.note ? String(req.body.note).slice(0, 120) : null);
  res.json({ ok: true, ...dkp.priceFor(id) });
});
router.get('/dkp/items', requireRole('member'), (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 2) return res.json([]);
  res.json(all("SELECT id, name, quality FROM wow_items WHERE name LIKE ? AND COALESCE(quality, 0) >= 3 ORDER BY quality DESC, name LIMIT 20", `%${q}%`).map((i) => ({ ...i, ...dkp.priceFor(i.id) })));
});
router.get('/dkp/price/:item', requireRole('member'), (req, res) => res.json(dkp.priceFor(int(req.params.item))));

router.post('/admin/discord/welcome-test', requireRole('admin'), async (req, res) => {
  if (!req.user.discord_id) throw new HttpError(400, 'Link your Discord account on your profile first, so the bot knows where to send it.');
  res.json(await discord.welcomeTest(req.user.discord_id));
});

// ================= First-run setup =================
function setupSteps(req) {
  const st = getSettings();
  const d = discord.adminInfo(reqOrigin(req));
  const g = require('./guild').info();
  const steps = {
    site: { done: !!(process.env.SITE_URL || st.site_url), env: !!process.env.SITE_URL, url: process.env.SITE_URL || st.site_url || `${req.protocol}://${req.get('host')}` },
    discord_app: { done: !!(d.token_set && d.client_id), token_set: d.token_set, token_source: d.token_source, client_id: d.client_id, redirect_url: d.redirect_url },
    discord_login: { done: !!d.secret_set, secret_set: d.secret_set, secret_source: d.secret_source },
    bot_invited: { done: (d.status.guilds || []).length > 0, invite_url: d.invite_url, state: d.status.state, guilds: d.status.guilds || [] },
    channels: { done: !!(st.discord_channel_id && st.craft_channel_id && st.recipe_channel_id), signups: st.discord_channel_id || null, crafting: st.craft_channel_id || null, recipes: st.recipe_channel_id || null },
    blizzard: { done: armory.enabled(), source: armory.keySource() },
    guild: { done: !!g.configured, guild: g.guild || null },
  };
  return { steps, dismissed: st.setup_dismissed === '1', complete: Object.values(steps).every((x) => x.done) };
}
// ---- backups (owner) ----
router.get('/admin/backups', requireRole('owner'), (req, res) => { const b = require('./backup'); res.json({ ...b.settings(), backups: b.list() }); });
router.post('/admin/backups', requireRole('owner'), (req, res) => {
  const b = require('./backup');
  const name = b.create('manual'); b.prune();
  audit(req.user.id, 'backup.create', name);
  res.json({ name, backups: b.list() });
});
router.get('/admin/backups/:name', requireRole('owner'), (req, res) => {
  const f = require('./backup').fileOf(req.params.name);
  if (!f) throw new HttpError(404, 'Backup not found.');
  res.download(f, req.params.name);
});
router.delete('/admin/backups/:name', requireRole('owner'), (req, res) => {
  const b = require('./backup'); const f = b.fileOf(req.params.name);
  if (!f) throw new HttpError(404, 'Backup not found.');
  require('fs').rmSync(f, { force: true });
  audit(req.user.id, 'backup.delete', req.params.name);
  res.json({ backups: b.list() });
});
// restore: stages the backup (one saved here, or an uploaded file), backs up the current data, then restarts the app
function restoreAndRestart(req, res, buf, label) {
  const b = require('./backup');
  const info = b.stageRestore(buf);
  try { b.create('prerestore'); } catch { /* the data is also copied aside on start */ }
  audit(req.user.id, 'backup.restore', label);
  res.json({ ok: true, files: info.files, restarting: true });
  setTimeout(() => { console.log('[backup] Restarting to restore', label); process.exit(0); }, 800);
}
router.post('/admin/backups/:name/restore', requireRole('owner'), (req, res) => {
  const f = require('./backup').fileOf(req.params.name);
  if (!f) throw new HttpError(404, 'Backup not found.');
  restoreAndRestart(req, res, require('fs').readFileSync(f), req.params.name);
});
router.post('/admin/backups-upload', requireRole('owner'), require('express').raw({ type: 'application/octet-stream', limit: '300mb' }), (req, res) => {
  if (!Buffer.isBuffer(req.body) || !req.body.length) throw new HttpError(400, 'Choose a backup file.');
  restoreAndRestart(req, res, req.body, 'uploaded file');
});

router.get('/admin/setup', requireRole('owner'), (req, res) => res.json(setupSteps(req)));
router.put('/admin/setup', requireRole('owner'), (req, res) => {
  if (req.body.dismissed !== undefined) setSetting('setup_dismissed', req.body.dismissed ? '1' : '0');
  if (req.body.site_url !== undefined) {
    if (process.env.SITE_URL) throw new HttpError(400, 'SITE_URL is set on the server, so change it there.');
    const v = String(req.body.site_url).trim().replace(/\/+$/, '');
    if (!/^https?:\/\/[^/\s]+$/.test(v)) throw new HttpError(400, 'Enter just the address, like https://raid.example.com');
    setSetting('site_url', v); audit(req.user.id, 'settings.update', `Site address: ${v}`);
  }
  res.json({ ok: true });
});
router.put('/admin/blizzard', requireRole('owner'), async (req, res) => {
  if (process.env.BLIZZARD_CLIENT_ID) throw new HttpError(400, 'The Blizzard keys are set on the server (environment), so they can\'t be changed here.');
  if (req.body.remove) { setSetting('blizzard_client_id', ''); setSetting('blizzard_client_secret', ''); armory.resetToken(); audit(req.user.id, 'settings.update', 'Removed the Blizzard API keys'); return res.json({ ok: true }); }
  const id = String(req.body.client_id || '').trim(); const secret = String(req.body.client_secret || '').trim();
  if (!/^[a-f0-9]{20,64}$/i.test(id) || secret.length < 20) throw new HttpError(400, 'Paste the Client ID and Client Secret from your client on develop.battle.net.');
  let ok;
  try { ok = await armory.testKeys(id, secret); } catch { throw new HttpError(502, 'Couldn\'t reach Battle.net to check the keys. Check the server has internet access and try again.'); }
  if (!ok) throw new HttpError(400, 'Battle.net turned those keys down. Check you copied the full Client ID and Secret.');
  setSetting('blizzard_client_id', id); setSetting('blizzard_client_secret', secret); armory.resetToken();
  audit(req.user.id, 'settings.update', 'Set the Blizzard API keys');
  res.json({ ok: true });
});

router.put('/admin/discord/channels', requireRole('admin'), (req, res) => {
  discord.setHiddenChannels(Array.isArray(req.body.hidden) ? req.body.hidden : []);
  res.json({ ok: true });
});
// sets every linked member's Discord nickname to their main character now
router.post('/admin/discord/rename-all', requireRole('admin'), async (req, res) => {
  const nn = require('./nicknames');
  if (!nn.enabled()) throw new HttpError(400, 'Turn on "Change their server nickname" first.');
  const r = await nn.syncAll();
  audit(req.user.id, 'discord.rename_all', `${r.renamed} renamed, ${r.failed.length} couldn't be`);
  res.json(r);
});
router.post('/admin/discord/restart', requireRole('admin'), async (req, res) => {
  await discord.restart();
  res.json(discord.adminInfo(reqOrigin(req)));
});

// Item icon by id (redirect; Blizzard's item media for items WoWSims has no icon for)
router.get('/item-icon/:id', wrap(async (req, res) => {
  const url = await require('./icons').iconUrl(int(req.params.id));
  res.set('Cache-Control', 'public, max-age=86400').redirect(302, url);
}));

// ================= Trade skills (from the armory) =================
router.get('/tradeskills', requireRole('member'), (req, res) => res.json(require('./tradeskills').overview()));
router.get('/tradeskills/status', requireRole('member'), (req, res) => res.json(require('./tradeskills').info()));
router.get('/tradeskills/search', requireRole('member'), (req, res) => res.json(require('./tradeskills').search(str(req.query.q, 80), str(req.query.p, 40) || null)));
router.get('/tradeskills/recipe/:id', requireRole('member'), wrap(async (req, res) => res.json(await require('./tradeskills').recipe(int(req.params.id)))));
router.post('/tradeskills/request', requireRole('member'), (req, res) => {
  const ts = require('./tradeskills');
  const r = ts.request(req.user, int(req.body.recipe_id), str(req.body.crafter, 80), str(req.body.note, 300));
  // fetch the reagents now so the bot can include them
  ts.recipe(int(req.body.recipe_id)).catch(() => {});
  audit(req.user.id, 'craft.request', `${str(req.body.crafter, 80)}: recipe #${int(req.body.recipe_id)}`);
  res.json(r);
});
router.get('/tradeskills/request/:id', requireRole('member'), (req, res) => res.json(require('./tradeskills').requestState(int(req.params.id), req.user.id) || {}));
// What needs this member right now: requests to craft, and crafted items to confirm
router.get('/notifications', requireRole('member'), (req, res) => {
  const items = require('./tradeskills').myRequests(req.user.id).filter((r) => r.state === 'open'
    && (r.mine_as === 'crafter' ? !r.crafter_done : !r.requester_done && r.crafter_done));
  res.json({ count: items.length, items });
});
router.get('/tradeskills/requests', requireRole('member'), (req, res) => res.json(require('./tradeskills').myRequests(req.user.id)));
router.post('/tradeskills/requests/:id/:action', requireRole('member'), (req, res) => {
  const q = require('./tradeskills').act(int(req.params.id), { userId: req.user.id }, String(req.params.action));
  audit(req.user.id, `craft.${req.params.action}`, `${q.recipe_name} (${q.crafter_name} for ${q.requester_name})`);
  res.json(require('./tradeskills').myRequests(req.user.id));
});
router.get('/tradeskills/stats', requireRole('member'), (req, res) => res.json(require('./tradeskills').stats(Math.max(0, int(req.query.days) || 0))));
router.get('/tradeskills/stats.csv', requireRole('member'), (req, res) => {
  const s = require('./tradeskills').stats(Math.max(0, int(req.query.days) || 0));
  const esc = (v) => (v == null ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  const lines = [['player', 'crafts_completed', 'open', 'declined', 'asked', 'people_helped', 'avg_hours_to_complete'].join(','),
    ...s.crafters.map((c) => [c.player, c.completed, c.open, c.declined, c.asked, c.people_helped, c.avg_hours].map(esc).join(','))];
  res.set('Content-Type', 'text/csv').set('Content-Disposition', `attachment; filename="crafting-stats${s.days ? `-${s.days}d` : ''}.csv"`).send(lines.join('\n'));
});
router.post('/tradeskills/sync', requireRole('admin'), (req, res) => { require('./tradeskills').sync().catch(() => {}); res.json({ ok: true }); });

// ================= AI access (MCP connector) =================
// Each member's own agents (never more access than the member; "act" agents can make the changes the member could)
router.get('/me/agents', requireRole('member'), (req, res) => {
  const ag = require('./agents');
  res.json({ allowed: ag.mayUse(req.user), min_role: ag.minRole(), agents: ag.listMine(req.user) });
});
router.post('/me/agents', requireRole('member'), (req, res) => {
  if (req.agent) throw new HttpError(403, 'AI agents can\'t make other agents.');
  const ag = require('./agents');
  const { id, token } = ag.create(req.user, str(req.body.name, 40), req.body.level);
  audit(req.user.id, 'ai.agent_add', `${str(req.body.name, 40) || 'AI agent'} (${req.body.level === 'act' ? 'read and act' : 'read only'})`);
  res.json({ id, url: `${discord.siteUrl() || reqOrigin(req)}/mcp/${token}`, agents: ag.listMine(req.user) });
});
router.patch('/me/agents/:id', requireRole('member'), (req, res) => {
  if (req.agent) throw new HttpError(403, 'AI agents can\'t change agents.');
  require('./agents').setLevel(req.user, int(req.params.id), req.body.level);
  audit(req.user.id, 'ai.agent_level', `Agent #${int(req.params.id)}: ${req.body.level === 'act' ? 'read and act' : 'read only'}`);
  res.json({ agents: require('./agents').listMine(req.user) });
});
router.delete('/me/agents/:id', requireRole('member'), (req, res) => {
  if (req.agent) throw new HttpError(403, 'AI agents can\'t remove agents.');
  require('./agents').revoke(int(req.params.id), req.user);
  audit(req.user.id, 'ai.agent_remove', `Agent #${int(req.params.id)}`);
  res.json({ agents: require('./agents').listMine(req.user) });
});
// Owner: who may add agents, and every agent on the site (to stop any of them)
router.get('/admin/agents', requireRole('owner'), (req, res) => res.json({ min_role: require('./agents').minRole(), agents: require('./agents').listAll() }));
router.put('/admin/agents', requireRole('owner'), (req, res) => {
  if (req.agent) throw new HttpError(403, 'AI agents can\'t change this.');
  const v = String(req.body.min_role || 'off');
  if (!['off', 'owner', 'admin', 'raid_leader', 'member'].includes(v)) throw new HttpError(400, 'Invalid choice.');
  setSetting('ai_min_role', v);
  audit(req.user.id, 'settings.update', `AI agents allowed for: ${v}`);
  res.json({ min_role: v, agents: require('./agents').listAll() });
});
router.delete('/admin/agents/:id', requireRole('owner'), (req, res) => {
  if (req.agent) throw new HttpError(403, 'AI agents can\'t remove agents.');
  require('./agents').revoke(int(req.params.id), req.user);
  audit(req.user.id, 'ai.agent_remove', `Agent #${int(req.params.id)} (by the owner)`);
  res.json({ agents: require('./agents').listAll() });
});

// ================= Guild roster (from the armory) =================
router.get('/guild-roster', requireRole('pending'), (req, res) => res.json({ ...require('./guild').info(), members: require('./guild').list() }));
router.put('/admin/guild', requireRole('admin'), wrap(async (req, res) => {
  const g = require('./guild');
  if (req.body.clear) { g.clear(); return res.json(g.info()); }
  await g.setup(req.body.character, req.body.region, req.user.id);
  res.json(g.info());
}));
router.post('/admin/guild/refresh', requireRole('admin'), wrap(async (req, res) => { await require('./guild').sync(); res.json(require('./guild').info()); }));

// ================= Armory =================
router.get('/armory/lookup', wrap(async (req, res) => {
  const p = armory.parseCharacterInput(req.query.q);
  const region = p.region || (req.query.region === 'eu' ? 'eu' : req.query.region === 'us' ? 'us' : getSettings().region);
  if (!p.name) throw new HttpError(400, 'Type a character name.');
  const base = { name: p.name, surname: p.surname, region, armory_url: armory.armoryUrl(p.name, p.surname, region) };
  const existing = get('SELECT c.id, c.user_id, u.display_name AS owner FROM characters c LEFT JOIN users u ON u.id = c.user_id WHERE c.name = ? COLLATE NOCASE AND c.surname = ? COLLATE NOCASE AND c.region = ?', p.name, p.surname, region);
  if (!armory.enabled()) return res.json({ ...base, found: null, configured: false, existing });
  try {
    const d = await armory.lookup(p.name, p.surname, region);
    const gname = (getSettings().guild_armory_name || '').toLowerCase();
    const inGuild = !!(gname && d.guild && d.guild.toLowerCase() === gname);
    res.json({ ...d, found: true, configured: true, existing, in_guild: gname ? inGuild : null });
  } catch (e) {
    res.json({ ...base, found: false, configured: true, error: e.message, existing });
  }
}));

// ================= Characters =================
router.get('/characters', (req, res) => {
  const scope = req.query.scope === 'all' ? 'all' : 'mine';
  // pugs see their own characters and the unclaimed pug characters (to claim the one a raid leader added for them)
  if (req.user.role === 'pug' && scope === 'all') return res.json(svc.listCharacters().filter((c) => c.user_id === req.user.id || (!c.user_id && c.is_pug)));
  res.json(scope === 'all' ? svc.listCharacters() : svc.listCharacters({ userId: req.user.id }));
});

// pending members can add their characters too, so officers can see who they are before approving them
router.post('/characters', requireRole('pending'), wrap(async (req, res) => {
  const b = req.body;
  let ownerId = req.user.id;
  if (b.user_id !== undefined && int(b.user_id) !== req.user.id) {
    if (!hasRole(req.user, 'raid_leader')) throw new HttpError(403, 'Only raid leaders can add characters for others.');
    ownerId = int(b.user_id); // may be null => unclaimed
  }
  const c = await svc.createCharacter({
    ownerId, input: b.input, name: b.name, surname: b.surname, region: b.region || getSettings().region,
    class_id: int(b.class_id), main_spec_id: int(b.main_spec_id), off_spec_id: int(b.off_spec_id),
    notes: str(b.notes, 500), is_main: !!b.is_main, lookup: b.lookup !== false, actorId: req.user.id,
  });
  require('./nicknames').soon(ownerId); // their Discord nickname follows their main
  res.status(201).json(c);
}));

// Claim an unowned character (released by a removed account, or a pug who joined the site)
router.post('/characters/:id/claim', requireRole('pending'), (req, res) => {
  const c = get('SELECT * FROM characters WHERE id = ?', int(req.params.id));
  if (!c) throw new HttpError(404, 'Character not found.');
  if (c.user_id === req.user.id) return res.json(svc.getCharacter(c.id));
  if (c.user_id) throw new HttpError(409, `${c.name} ${c.surname || ''} already belongs to someone. Ask an admin if it's yours.`.replace(' .', '.'));
  const hasMain = get('SELECT 1 FROM characters WHERE user_id = ? AND is_main = 1', req.user.id);
  run('UPDATE characters SET user_id = ?, is_pug = ?, is_main = ? WHERE id = ? AND user_id IS NULL', req.user.id, req.user.role === 'pug' ? 1 : 0, hasMain ? 0 : 1, c.id);
  // raids the character was already added to become theirs too
  run('UPDATE signups SET user_id = ? WHERE character_id = ? AND user_id IS NULL', req.user.id, c.id);
  audit(req.user.id, 'character.claim', `${c.name}${c.surname ? ` ${c.surname}` : ''}`);
  require('./nicknames').soon(req.user.id);
  res.json(svc.getCharacter(c.id));
});

function loadOwnChar(req) {
  const c = get('SELECT * FROM characters WHERE id = ?', int(req.params.id));
  if (!c) throw new HttpError(404, 'Character not found.');
  if (c.user_id !== req.user.id && !hasRole(req.user, 'raid_leader')) throw new HttpError(403, 'That character is not yours.');
  return c;
}

router.patch('/characters/:id', wrap(async (req, res) => {
  const c = loadOwnChar(req);
  const b = req.body;
  const classId = b.class_id !== undefined ? int(b.class_id) : c.class_id;
  const classChanged = classId !== c.class_id;
  const main = b.main_spec_id !== undefined ? svc.validSpec(int(b.main_spec_id), classId) : classChanged ? null : c.main_spec_id;
  const off = b.off_spec_id !== undefined ? svc.validSpec(int(b.off_spec_id), classId) : classChanged ? null : c.off_spec_id;
  let ownerId = c.user_id;
  if (b.user_id !== undefined && hasRole(req.user, 'raid_leader')) ownerId = int(b.user_id);
  tx(() => {
    run('UPDATE characters SET class_id = ?, main_spec_id = ?, off_spec_id = ?, notes = ?, user_id = ? WHERE id = ?',
      classId, main, off, b.notes !== undefined ? str(b.notes, 500) : c.notes, ownerId, c.id);
    if (b.is_main && ownerId) {
      run('UPDATE characters SET is_main = 0 WHERE user_id = ?', ownerId);
      run('UPDATE characters SET is_main = 1 WHERE id = ?', c.id);
    }
    // Keep open signups' spec in sync if it is no longer valid for the class
    if (classChanged) run('UPDATE signups SET spec_id = ? WHERE character_id = ?', main, c.id);
  });
  if (c.user_id) require('./nicknames').soon(c.user_id);
  res.json(svc.getCharacter(c.id));
}));

// Gear scores (raid leaders and above): 0-100 against each character's main spec BiS list, from their best gear seen
router.get('/gear-scores', requireRole('raid_leader'), (req, res) => {
  const ids = String(req.query.ids || '').split(',').map(Number).filter((n) => n > 0).slice(0, 300);
  res.json(require('./gearscore').scores(ids));
});
// one character's score with the reasons, per slot; ?spec= another of their class's specs
router.get('/characters/:id/gear-score', requireRole('raid_leader'), (req, res) => {
  const c = get('SELECT ch.*, cl.name AS class_name FROM characters ch LEFT JOIN classes cl ON cl.id = ch.class_id WHERE ch.id = ?', int(req.params.id));
  if (!c) throw new HttpError(404, 'Character not found.');
  const specs = all('SELECT id, name FROM specs WHERE class_id = ? ORDER BY name', c.class_id);
  const gs = require('./gearscore');
  const auto = gs.scoreSpec(c);
  const picked = int(req.query.spec) && specs.some((s) => s.id === int(req.query.spec)) ? int(req.query.spec) : null;
  const specId = picked || auto.spec_id;
  const r = (specId && gs.evaluate(c.id, specId)) || { score: null, reason: c.main_spec_id ? 'No data.' : "They haven't set a main spec, and their gear doesn't match any of their class's lists yet." };
  if (!picked && auto.guessed && specId) r.spec_note = `No main spec set, so this uses ${auto.why}.`;
  res.json({ ...r, character: { id: c.id, full_name: `${c.name}${c.surname ? ` ${c.surname}` : ''}`, class_id: c.class_id, class_name: c.class_name },
    spec_id: specId, specs, main_spec_id: c.main_spec_id });
});

// One-click: the character's armory gear as a WoWSims link (gear only)
router.get('/characters/:id/sim-link', wrap(async (req, res) => {
  const c = get('SELECT * FROM characters WHERE id = ?', int(req.params.id));
  if (!c) throw new HttpError(404, 'Character not found.');
  const spec = String(req.query.spec || '');
  if (!/^[a-z]+\/[a-z]+$/.test(spec)) throw new HttpError(400, 'Unknown sim spec.');
  const { gearFromArmory, encodeGearLink, talentTrees, talentsString } = require('./simlink');
  // their best gear seen for their main spec (gearscore.js), so a PvP or other set doesn't end up in the sim
  const gs = require('./gearscore');
  const wearing = await gs.fetchEquipment(c);
  const best = c.main_spec_id ? gs.bestEquipped(c.id, c.main_spec_id) : [];
  const items = gearFromArmory(best.length ? best : wearing);
  const filled = items.filter((i) => i.id).length;
  if (!filled) throw new HttpError(404, `No gear found on the armory for ${c.name}. Log out in game so the armory updates, then try again.`);
  // talents too, when the armory and the sim's talent trees can both be read; gear still works without them
  let talents = ''; let talentPoints = 0; let talentError = null;
  const cls = c.class_id ? get('SELECT name FROM classes WHERE id = ?', c.class_id)?.name : null;
  try {
    if (!cls) throw new Error('Set the character\'s class to import talents.');
    const t = talentsString(await talentTrees(cls), await armory.talents(c.name, c.surname, c.region));
    talents = t.string; talentPoints = t.points;
    if (!talentPoints) talentError = 'The armory shows no talents for this character.';
  } catch (e) { talentError = e.message; }
  const builtin = require('./sims').mode() === 'builtin';
  const url = `${builtin ? '' : 'https://wowsims.com'}/forever/${spec}/?i=${talents ? 'gt' : 'g'}#${encodeGearLink(items, talents)}`;
  res.json({ url, items: filled, talents, talent_points: talentPoints, talent_error: talentError, builtin });
}));

router.post('/characters/:id/sync', wrap(async (req, res) => {
  loadOwnChar(req);
  res.json(await svc.syncCharacter(int(req.params.id)));
}));

router.delete('/characters/:id', (req, res) => {
  const c = loadOwnChar(req);
  run('DELETE FROM characters WHERE id = ?', c.id);
  audit(req.user.id, 'character.delete', `${c.name} ${c.surname}`.trim());
  res.json({ ok: true });
});

// ================= Users (admin) =================
router.get('/users', requireRole('member'), (req, res) => {
  const users = all(`SELECT u.*, (SELECT COUNT(*) FROM characters c WHERE c.user_id = u.id) AS char_count FROM users u ORDER BY
    CASE u.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'raid_leader' THEN 2 WHEN 'member' THEN 3 ELSE 4 END, u.display_name`);
  res.json(users.map((u) => ({ ...publicUser(u), char_count: u.char_count, role_locked: !!u.role_locked })));
});

router.patch('/users/:id', requireRole('admin'), wrap(async (req, res) => {
  const target = get('SELECT * FROM users WHERE id = ?', int(req.params.id));
  if (!target) throw new HttpError(404, 'User not found.');
  const me = req.user;
  const isOwner = me.role === 'owner';
  if (req.body.role !== undefined) {
    const role = String(req.body.role);
    if (!auth.ROLES.includes(role)) throw new HttpError(400, 'Unknown role.');
    if (target.id === me.id) throw new HttpError(400, 'You cannot change your own role.');
    // Admins can manage pending/member/raid_leader; only the owner can grant or revoke admin/owner.
    if (!isOwner && (auth.RANK[target.role] >= auth.RANK.admin || auth.RANK[role] >= auth.RANK.admin)) {
      throw new HttpError(403, 'Only the guild owner can grant or change admin roles.');
    }
    tx(() => {
      if (role === 'owner') run("UPDATE users SET role = 'admin' WHERE id = ?", me.id); // transfer ownership
      run('UPDATE users SET role = ?, role_locked = 1 WHERE id = ?', role, target.id); // hand-set: Discord sync leaves it alone
    });
    audit(me.id, 'user.role', `${target.display_name}: ${target.role} → ${role}`, null, target.id);
  }
  if (req.body.role_from_discord) {
    if (!isOwner && auth.RANK[target.role] >= auth.RANK.admin) throw new HttpError(403, 'Only the guild owner can change admin roles.');
    run('UPDATE users SET role_locked = 0 WHERE id = ?', target.id);
    if (target.discord_id) {
      const m = await discord.memberFromBot(target.discord_id);
      if (m) discord.applyRole(get('SELECT * FROM users WHERE id = ?', target.id), discord.resolveAccess(m), 'Discord roles');
    }
  }
  if (req.body.title !== undefined) {
    run('UPDATE users SET title = ? WHERE id = ?', str(req.body.title, 32) || null, target.id);
    audit(me.id, 'user.title', `${target.display_name}: ${str(req.body.title, 32) || '(none)'}`, null, target.id);
  }
  if (req.body.display_name) run('UPDATE users SET display_name = ? WHERE id = ?', str(req.body.display_name, 48), target.id);
  if (req.body.reset_password) {
    if (!isOwner && auth.RANK[target.role] >= auth.RANK.admin) throw new HttpError(403, 'Only the owner can reset an admin password.');
    if (String(req.body.reset_password).length < 8) throw new HttpError(400, 'Password must be at least 8 characters.');
    run('UPDATE users SET password_hash = ? WHERE id = ?', auth.hashPassword(String(req.body.reset_password)), target.id);
    run('DELETE FROM sessions WHERE user_id = ?', target.id);
  }
  res.json(publicUser(get('SELECT * FROM users WHERE id = ?', target.id)));
}));

router.delete('/users/:id', requireRole('admin'), (req, res) => {
  const target = get('SELECT * FROM users WHERE id = ?', int(req.params.id));
  if (!target) throw new HttpError(404, 'User not found.');
  if (target.id === req.user.id) throw new HttpError(400, 'You cannot remove yourself.');
  if (target.role === 'owner' || (target.role === 'admin' && req.user.role !== 'owner')) throw new HttpError(403, 'You cannot remove that account.');
  // their characters are released (unowned), so a new account can claim them; private bits are cleared
  const released = all('SELECT name, surname FROM characters WHERE user_id = ?', target.id);
  tx(() => {
    run('UPDATE characters SET user_id = NULL, is_main = 0, notes = NULL WHERE user_id = ?', target.id);
    run('DELETE FROM users WHERE id = ?', target.id);
  });
  audit(req.user.id, 'user.delete', `${target.display_name}${released.length ? ` · released ${released.map((c) => `${c.name}${c.surname ? ` ${c.surname}` : ''}`).join(', ')}` : ''}`);
  res.json({ ok: true, released: released.length });
});

// ================= Invites (admin) =================
router.get('/invites', requireRole('admin'), (req, res) => {
  const rows = all(`SELECT i.*, u.display_name AS creator FROM invites i LEFT JOIN users u ON u.id = i.created_by ORDER BY i.revoked, i.id DESC LIMIT 100`);
  res.json(rows.map((i) => ({ ...i, revoked: !!i.revoked, status: inviteStatus(i) ? 'inactive' : 'active', reason: inviteStatus(i) })));
});
router.post('/invites', requireRole('admin'), (req, res) => {
  const role = INVITE_ROLES.includes(req.body.role) ? req.body.role : 'member';
  const maxUses = int(req.body.max_uses);
  if (maxUses != null && (maxUses < 1 || maxUses > 1000)) throw new HttpError(400, 'Uses must be between 1 and 1000, or unlimited.');
  const hours = Number(req.body.expires_hours) || 0;
  if (hours < 0 || hours > 24 * 365) throw new HttpError(400, 'Expiry must be within a year, or never.');
  const expires = hours ? new Date(Date.now() + hours * 3600e3).toISOString() : null;
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const code = Array.from(crypto.randomBytes(10), (b) => alphabet[b % alphabet.length]).join('');
  run('INSERT INTO invites (code, role, max_uses, expires_at, note, created_by) VALUES (?,?,?,?,?,?)', code, role, maxUses, expires, str(req.body.note, 80), req.user.id);
  audit(req.user.id, 'invite.create', `${role}${maxUses ? `, ${maxUses} uses` : ''}${hours ? `, ${hours}h` : ''}`);
  res.status(201).json(get('SELECT * FROM invites WHERE code = ?', code));
});
router.delete('/invites/:id', requireRole('admin'), (req, res) => {
  run('UPDATE invites SET revoked = 1 WHERE id = ?', int(req.params.id));
  res.json({ ok: true });
});

// ================= Raids =================
router.get('/raids', (req, res) => {
  const when = ['upcoming', 'past', 'all'].includes(req.query.when) ? req.query.when : 'upcoming';
  let raids = svc.listRaids({ when, limit: 200 });
  if (req.user.role === 'pug') { const ids = require('./pugs').raidIds(req.user.id); raids = raids.filter((r) => ids.has(r.id)); }
  const mine = Object.fromEntries(all('SELECT raid_id, status, roster_state FROM signups WHERE user_id = ?', req.user.id).map((m) => [m.raid_id, m]));
  raids.forEach((r) => { r.my_signup = mine[r.id] || null; });
  const series = require('./series');
  const seen = {};
  for (const r of raids) if (r.series_id) r.series = seen[r.series_id] ??= series.info(r.series_id);
  res.json(raids);
});

function raidFields(b, raid = {}) {
  const inst = b.instance_id !== undefined ? get('SELECT * FROM instances WHERE id = ?', int(b.instance_id)) : null;
  const size = int(b.size) ?? raid.size ?? inst?.size ?? 40;
  const f = {
    title: str(b.title, 100) ?? raid.title ?? inst?.name,
    instance_id: b.instance_id !== undefined ? int(b.instance_id) : raid.instance_id ?? null,
    starts_at: b.starts_at ? new Date(b.starts_at).toISOString() : raid.starts_at,
    duration_min: int(b.duration_min) ?? raid.duration_min ?? 180,
    size: Math.min(Math.max(size, 5), 40),
    target_tanks: int(b.target_tanks) ?? raid.target_tanks ?? (size >= 40 ? 4 : size >= 20 ? 3 : 2),
    target_healers: int(b.target_healers) ?? raid.target_healers ?? (size >= 40 ? 10 : size >= 20 ? 5 : 3),
    target_dps: int(b.target_dps) ?? raid.target_dps ?? null,
    description: b.description !== undefined ? str(b.description, 4000) : raid.description ?? null,
    signups_close_min: int(b.signups_close_min) ?? raid.signups_close_min ?? 0,
    discord_channel_id: b.discord_channel_id !== undefined ? (str(b.discord_channel_id, 32) || null) : raid.discord_channel_id ?? null,
    // hours before the start to put the signup post up (empty = straight away)
    post_before_hours: b.post_before_hours !== undefined ? (b.post_before_hours === '' || b.post_before_hours === null ? null : Math.min(Math.max(int(b.post_before_hours) ?? 0, 0), 24 * 60)) : raid.post_before_hours ?? null,
    // reminder minutes before the start (empty = site default, 0 = none) and loot rules (empty = site default)
    remind_min: b.remind_min !== undefined ? (b.remind_min === '' || b.remind_min === null ? null : Math.min(Math.max(int(b.remind_min) ?? 0, 0), 7 * 1440)) : raid.remind_min ?? null,
    loot_mode: b.loot_mode !== undefined ? (['dkp', 'roll', 'softres', 'council'].includes(b.loot_mode) ? b.loot_mode : null) : raid.loot_mode ?? null,
    sr_count: b.sr_count !== undefined ? (b.sr_count === '' || b.sr_count === null ? null : Math.min(Math.max(int(b.sr_count) ?? 1, 1), 5)) : raid.sr_count ?? null,
    // soft reserve nudge minutes before the start (empty = site default, 0 = none)
    sr_remind_min: b.sr_remind_min !== undefined ? (b.sr_remind_min === '' || b.sr_remind_min === null ? null : Math.min(Math.max(int(b.sr_remind_min) ?? 0, 0), 7 * 1440)) : raid.sr_remind_min ?? null,
  };
  if (f.target_dps == null) f.target_dps = Math.max(0, f.size - f.target_tanks - f.target_healers);
  if (!f.title) throw new HttpError(400, 'Give the raid a title.');
  if (!f.starts_at || Number.isNaN(new Date(f.starts_at).getTime())) throw new HttpError(400, 'Pick a valid start time.');
  if (f.discord_channel_id && !/^\d{5,25}$/.test(f.discord_channel_id)) throw new HttpError(400, 'Discord channel ID should be a number (right-click the channel → Copy Channel ID).');
  return f;
}

router.post('/raids', requireRole('raid_leader'), (req, res) => {
  const f = raidFields(req.body);
  const post = req.body.post_to_discord ? 1 : 0;
  if (req.body.repeat) {
    const series = require('./series');
    const count = req.body.repeat_end === 'count' ? int(req.body.repeat_count) || 1 : null;
    const out = series.create({ ...f, discord_post: post }, new Date(f.starts_at).toISOString(), int(req.body.repeat_every_days) || 7, count, req.user.id);
    audit(req.user.id, 'raid.create', `${f.title}: first ${require('./tz').local(f.starts_at)}, repeats every ${int(req.body.repeat_every_days) || 7} days${count ? `, ${count} raids` : ''}`, out.ids[0]);
    return res.status(201).json({ ids: out.ids, series_id: out.series_id, raid: svc.getRaid(out.ids[0]) });
  }
  const repeat = 1;
  const ids = tx(() => {
    const out = [];
    for (let w = 0; w < repeat; w++) {
      const start = new Date(new Date(f.starts_at).getTime() + w * 7 * 864e5).toISOString();
      const r = run(`INSERT INTO raids (title, instance_id, starts_at, duration_min, size, target_tanks, target_healers, target_dps, description, signups_close_min, discord_channel_id, discord_post, created_by, post_before_hours)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, f.title, f.instance_id, start, f.duration_min, f.size, f.target_tanks, f.target_healers, f.target_dps,
        f.description, f.signups_close_min, f.discord_channel_id, post, req.user.id, f.post_before_hours);
      require('./series').setExtras(Number(r.lastInsertRowid), f);
      out.push(Number(r.lastInsertRowid));
      audit(req.user.id, 'raid.create', `${f.title}: ${require('./tz').local(start)}`, out[out.length - 1]);
    }
    return out;
  });
  res.status(201).json({ ids, raid: svc.getRaid(ids[0]) });
});

router.get('/raids/:id', (req, res) => {
  const raid = svc.getRaid(int(req.params.id));
  if (!raid) throw new HttpError(404, 'Raid not found.');
  raid.can_manage = isRaidManager(req.user, raid);
  raid.series = require('./series').info(raid.series_id);
  raid.signups_open = svc.signupsOpen(raid);
  raid.target_channel_id = raidChannel(raid);
  raid.target_channel_name = channelName(raid.target_channel_id);
  raid.posted_channel_name = channelName(raid.discord_posted_channel_id);
  res.json(raid);
});

// what changed in a raid, for the activity log: ": time Wed 23 Dec, 8:00 pm AEDT → Wed 23 Dec, 7:30 pm AEDT; size 10 → 20"
function raidChanges(before, after, nowHandEdited = false) {
  const { local } = require('./tz');
  const out = [];
  if (after.starts_at && after.starts_at !== before.starts_at) out.push(`time ${local(before.starts_at)} → ${local(after.starts_at)}`);
  for (const [k, label] of [['title', 'title'], ['size', 'size'], ['duration_min', 'length'], ['target_tanks', 'tanks'], ['target_healers', 'healers'], ['target_dps', 'DPS'], ['status', 'status']]) {
    if (after[k] !== undefined && String(after[k] ?? '') !== String(before[k] ?? '')) out.push(`${label} ${before[k] ?? '–'} → ${after[k] ?? '–'}`);
  }
  if (after.instance_id !== undefined && (after.instance_id || null) !== (before.instance_id || null)) out.push('instance changed');
  if (after.description !== undefined && (after.description || null) !== (before.description || null)) out.push('notes changed');
  if (after.discord_channel_id !== undefined && (after.discord_channel_id || null) !== (before.discord_channel_id || null)) {
    const nm = (id) => (id ? `#${get('SELECT name FROM discord_channels WHERE id = ?', id)?.name || id}` : 'default');
    out.push(`Discord channel ${nm(before.discord_channel_id)} → ${nm(after.discord_channel_id)}`);
  }
  if (nowHandEdited) out.push('this date now keeps its own time when the series is edited');
  return out.length ? `: ${out.join('; ')}` : '';
}

router.patch('/raids/:id', (req, res) => {
  const raid = loadRaid(req);
  mustManage(req, raid);
  const f = raidFields(req.body, raid);
  // a date in a series whose time or notes are changed by hand keeps them when the series is edited
  const custom = raid.series_id && (f.starts_at !== raid.starts_at || (f.description || null) !== (raid.description || null)) ? 1 : raid.series_custom || 0;
  const status = req.body.status && ['open', 'locked', 'completed', 'cancelled'].includes(req.body.status) ? req.body.status : raid.status;
  run(`UPDATE raids SET title=?, instance_id=?, starts_at=?, duration_min=?, size=?, target_tanks=?, target_healers=?, target_dps=?, description=?, signups_close_min=?, discord_channel_id=?, status=?, post_before_hours=? WHERE id = ?`,
    f.title, f.instance_id, f.starts_at, f.duration_min, f.size, f.target_tanks, f.target_healers, f.target_dps, f.description, f.signups_close_min, f.discord_channel_id, status, f.post_before_hours, raid.id);
  if (raid.series_id) run('UPDATE raids SET series_custom = ? WHERE id = ?', custom, raid.id);
  require('./series').setExtras(raid.id, f);
  if (f.starts_at !== raid.starts_at || f.remind_min !== raid.remind_min) run('UPDATE raids SET remind_sent = 0 WHERE id = ?', raid.id); // remind again for the new time
  if (f.starts_at !== raid.starts_at || f.sr_remind_min !== raid.sr_remind_min || f.loot_mode !== raid.loot_mode) run('UPDATE raids SET sr_remind_sent = 0 WHERE id = ?', raid.id);
  bumpRaid(raid.id);
  if (raid.series_id && req.body.apply_to_series) require('./series').updateTemplate(raid.series_id, f);
  audit(req.user.id, status !== raid.status ? `raid.${status}` : 'raid.update', `${f.title}${raidChanges(raid, { ...f, status }, custom && !raid.series_custom)}`, raid.id);
  res.json(svc.getRaid(raid.id));
});

// Stop a repeating raid: raids already on the calendar stay, no new ones are added
// Stop a repeating raid: raids already on the calendar stay, no new ones are added
router.post('/raid-series/:id/stop', requireRole('raid_leader'), (req, res) => {
  if (!require('./series').stop(int(req.params.id), req.user.id)) throw new HttpError(404, 'That repeating raid no longer exists.');
  res.json({ ok: true });
});
router.get('/raid-series/:id', (req, res) => {
  const d = require('./series').detail(int(req.params.id));
  if (!d) throw new HttpError(404, 'That repeating raid no longer exists.');
  res.json(d);
});
// Edit the parent: settings apply to every upcoming date (hand-edited dates keep their own time and notes)
router.patch('/raid-series/:id', requireRole('raid_leader'), (req, res) => {
  const series = require('./series');
  const cur = series.detail(int(req.params.id));
  if (!cur) throw new HttpError(404, 'That repeating raid no longer exists.');
  const f = raidFields({ ...req.body, starts_at: req.body.starts_at || new Date().toISOString() }, cur.template);
  // time-of-day change: compare the new start with the first upcoming plain date
  let shiftMs = 0;
  // the form shows the first date that follows the series; with reset_hand_edited and every date hand-edited, the first date
  const up = cur.raids.filter((r) => r.starts_at > new Date().toISOString());
  const firstPlain = up.find((r) => !r.series_custom) || (req.body.reset_hand_edited ? up[0] : null);
  if (req.body.starts_at && firstPlain) shiftMs = new Date(req.body.starts_at).getTime() - new Date(firstPlain.starts_at).getTime();
  delete f.starts_at;
  res.json(series.update(cur.id, f, { shiftMs, everyDays: int(req.body.every_days) || null, resetCustom: !!req.body.reset_hand_edited }, req.user.id));
});

function deleteRaidRow(raid) {
  run('DELETE FROM raids WHERE id = ?', raid.id);
  const channel = raid.discord_posted_channel_id || raidChannel(raid);
  if (raid.discord_message_id && channel) run('INSERT INTO discord_deletions (channel_id, message_id) VALUES (?,?)', channel, raid.discord_message_id);
  if (raid.roster_message_id && raid.roster_channel_id) run('INSERT INTO discord_deletions (channel_id, message_id) VALUES (?,?)', raid.roster_channel_id, raid.roster_message_id);
}
// Delete a series: every upcoming date goes and it stops repeating; past raids stay as history
router.delete('/raid-series/:id', requireRole('raid_leader'), (req, res) => {
  const series = require('./series');
  const d = series.detail(int(req.params.id));
  if (!d) throw new HttpError(404, 'That repeating raid no longer exists.');
  const now = new Date().toISOString();
  const gone = all('SELECT * FROM raids WHERE series_id = ? AND starts_at > ?', d.id, now);
  tx(() => {
    for (const r of gone) deleteRaidRow(r);
    run('UPDATE raid_series SET active = 0 WHERE id = ?', d.id);
    if (!get('SELECT 1 FROM raids WHERE series_id = ?', d.id)) run('DELETE FROM raid_series WHERE id = ?', d.id);
  });
  audit(req.user.id, 'raid.series_delete', `${d.template.title} (${gone.length} upcoming raids)`);
  res.json({ ok: true, deleted: gone.length });
});

router.delete('/raids/:id', (req, res) => {
  const raid = loadRaid(req);
  if (!(hasRole(req.user, 'raid_leader') || raid.created_by === req.user.id)) throw new HttpError(403, 'Only raid leaders can delete raids.');
  deleteRaidRow(raid);
  audit(req.user.id, 'raid.delete', `${raid.title}: ${require('./tz').local(raid.starts_at)}`);
  res.json({ ok: true, discord_message_id: raid.discord_message_id });
});

router.post('/raids/:id/duplicate', requireRole('raid_leader'), (req, res) => {
  const raid = loadRaid(req);
  const start = new Date(new Date(raid.starts_at).getTime() + 7 * 864e5).toISOString();
  const r = run(`INSERT INTO raids (title, instance_id, starts_at, duration_min, size, target_tanks, target_healers, target_dps, description, signups_close_min, discord_channel_id, created_by)
    SELECT title, instance_id, ?, duration_min, size, target_tanks, target_healers, target_dps, description, signups_close_min, discord_channel_id, ? FROM raids WHERE id = ?`, start, req.user.id, raid.id);
  audit(req.user.id, 'raid.duplicate', `${raid.title}: copied to ${require('./tz').local(start)} (a separate raid, not part of any series)`, Number(r.lastInsertRowid));
  res.status(201).json(svc.getRaid(Number(r.lastInsertRowid)));
});

// Raid co-managers: lets admins/raid leaders authorise any member to manage a single raid
router.post('/raids/:id/managers', (req, res) => {
  const raid = loadRaid(req);
  mustManage(req, raid);
  const u = get('SELECT * FROM users WHERE id = ?', int(req.body.user_id));
  if (!u) throw new HttpError(404, 'User not found.');
  run('INSERT OR IGNORE INTO raid_managers (raid_id, user_id) VALUES (?,?)', raid.id, u.id);
  audit(req.user.id, 'raid.manager.add', u.display_name, raid.id);
  res.json(svc.getRaid(raid.id).managers);
});
router.delete('/raids/:id/managers/:userId', (req, res) => {
  const raid = loadRaid(req);
  mustManage(req, raid);
  run('DELETE FROM raid_managers WHERE raid_id = ? AND user_id = ?', raid.id, int(req.params.userId));
  res.json(svc.getRaid(raid.id).managers);
});

// Signups
router.post('/raids/:id/signup', requireRole('pug'), (req, res) => {
  const raid = loadRaid(req);
  const out = svc.signUp({
    raidId: raid.id, user: req.user, characterId: int(req.body.character_id), specId: int(req.body.spec_id),
    flexSpecId: req.body.flex_spec_id === undefined ? undefined : int(req.body.flex_spec_id) || null,
    status: req.body.status || 'signed', note: str(req.body.note, 200), source: 'web',
  });
  const status = req.body.status || 'signed';
  res.json({ ...out, notify_offer: status !== 'absent' ? require('./notify').offerFor(req.user, out) : null });
});
// raid notifications (profile, and the prompt after a signup)
// ---- calendar feed (profile) ----
router.get('/me/calendar', requireRole('member'), (req, res) => res.json(require('./calendar').status(req.user.id)));
router.post('/me/calendar', requireRole('member'), (req, res) => {
  const cal = require('./calendar');
  const token = cal.create(req.user.id, req.body.scope);
  res.json({ ...cal.status(req.user.id), path: `/cal/${token}.ics` });
});
router.patch('/me/calendar', requireRole('member'), (req, res) => { require('./calendar').setScope(req.user.id, req.body.scope); res.json(require('./calendar').status(req.user.id)); });
router.delete('/me/calendar', requireRole('member'), (req, res) => { require('./calendar').remove(req.user.id); res.json({ enabled: false }); });
router.get('/me/raid-notify', requireRole('member'), (req, res) => res.json({ enabled: require('./notify').enabled(), list: require('./notify').list(req.user.id), prompt_off: !!get('SELECT notify_prompt_off FROM users WHERE id = ?', req.user.id)?.notify_prompt_off, discord: !!req.user.discord_id }));
router.post('/me/raid-notify', requireRole('member'), (req, res) => {
  const choice = ['yes', 'later', 'never'].includes(req.body.choice) ? req.body.choice : 'later';
  if (req.body.series_id) require('./notify').answer(req.user.id, int(req.body.series_id), choice);
  if (req.body.prompt_off !== undefined) run('UPDATE users SET notify_prompt_off = ? WHERE id = ?', req.body.prompt_off ? 1 : 0, req.user.id);
  res.json({ ok: true });
});
router.delete('/me/raid-notify/:series', requireRole('member'), (req, res) => { require('./notify').unsubscribe(req.user.id, int(req.params.series)); res.json({ ok: true }); });
router.delete('/raids/:id/signup', (req, res) => {
  const raid = loadRaid(req);
  res.json(svc.withdraw({ raidId: raid.id, userId: req.user.id }));
});
// Manager adds any character
router.post('/raids/:id/signups', (req, res) => {
  const raid = loadRaid(req);
  mustManage(req, raid);
  const c = get('SELECT * FROM characters WHERE id = ?', int(req.body.character_id));
  if (!c) throw new HttpError(404, 'Character not found.');
  const owner = c.user_id ? get('SELECT * FROM users WHERE id = ?', c.user_id) : null;
  res.json(svc.signUp({ raidId: raid.id, user: owner, characterId: c.id, specId: int(req.body.spec_id), status: req.body.status || 'signed', source: c.is_pug ? 'pug' : 'manager', asManager: true, actorId: req.user.id }));
});
// Manager adds anyone from the armory (pugs, friends from other guilds): finds or creates the character, unowned
router.post('/raids/:id/signups/pug', wrap(async (req, res) => {
  const raid = loadRaid(req);
  mustManage(req, raid);
  const b = req.body;
  const p = armory.parseCharacterInput(b.input || [b.name, b.surname].filter(Boolean).join(' '));
  if (!p.name) throw new HttpError(400, 'Type the character\'s first name and surname.');
  const region = p.region || (b.region === 'eu' ? 'eu' : b.region === 'us' ? 'us' : getSettings().region);
  let c = get('SELECT * FROM characters WHERE name = ? COLLATE NOCASE AND surname = ? COLLATE NOCASE AND region = ?', p.name, p.surname, region);
  if (!c) {
    const made = await svc.createCharacter({ ownerId: null, name: p.name, surname: p.surname, region, class_id: int(b.class_id), main_spec_id: int(b.spec_id), lookup: true, is_pug: true, actorId: req.user.id });
    c = get('SELECT * FROM characters WHERE id = ?', made.id);
    // a guildmate who just isn't on the site yet isn't a pug: check the armory guild and the synced guild roster
    const gname = (getSettings().guild_armory_name || '').toLowerCase();
    let inGuild = !!(gname && c.guild && c.guild.toLowerCase() === gname);
    try { inGuild = inGuild || !!get('SELECT 1 FROM guild_roster WHERE name = ? COLLATE NOCASE AND surname = ? COLLATE NOCASE', c.name, c.surname || ''); } catch { /* no roster table yet */ }
    if (inGuild) { run('UPDATE characters SET is_pug = 0 WHERE id = ?', c.id); c.is_pug = 0; }
  }
  if (!c.class_id) {
    // armory lookups off or not found: the leader picks the class
    if (!int(b.class_id)) {
      if (c.is_pug && !c.user_id && !get('SELECT 1 FROM signups WHERE character_id = ?', c.id)) run('DELETE FROM characters WHERE id = ?', c.id); // don't leave a half-made pug behind
      throw new HttpError(400, 'Couldn\'t read the class from the armory. Pick the class and spec, then add them.');
    }
    run('UPDATE characters SET class_id = ?, main_spec_id = ? WHERE id = ?', int(b.class_id), svc.validSpec(int(b.spec_id), int(b.class_id)), c.id);
    c = get('SELECT * FROM characters WHERE id = ?', c.id);
  }
  if (get('SELECT 1 FROM signups WHERE raid_id = ? AND character_id = ?', raid.id, c.id)) throw new HttpError(409, `${[c.name, c.surname].filter(Boolean).join(' ')} is already in this raid.`);
  const owner = c.user_id ? get('SELECT * FROM users WHERE id = ?', c.user_id) : null;
  const specId = int(b.spec_id) && get('SELECT 1 FROM specs WHERE id = ? AND class_id = ?', int(b.spec_id), c.class_id) ? int(b.spec_id) : null;
  res.json(svc.signUp({ raidId: raid.id, user: owner, characterId: c.id, specId, status: 'signed', source: c.is_pug ? 'pug' : 'manager', asManager: true, actorId: req.user.id }));
}));

router.patch('/signups/:id', (req, res) => {
  const s = get('SELECT * FROM signups WHERE id = ?', int(req.params.id));
  if (!s) throw new HttpError(404, 'Signup not found.');
  const raid = get('SELECT * FROM raids WHERE id = ?', s.raid_id);
  const manager = isRaidManager(req.user, raid);
  const own = s.user_id === req.user.id;
  if (!manager && !own) throw new HttpError(403, 'Not allowed.');
  const b = req.body;
  const upd = {};
  if (b.status !== undefined) {
    if (!svc.STATUSES.includes(b.status)) throw new HttpError(400, 'Invalid status.');
    upd.status = b.status;
  }
  if (b.spec_id !== undefined) {
    const char = get('SELECT * FROM characters WHERE id = ?', s.character_id);
    upd.spec_id = svc.validSpec(int(b.spec_id), char.class_id);
  }
  if (b.note !== undefined) upd.note = str(b.note, 200);
  if (b.flex_spec_id !== undefined) {
    const char = get('SELECT * FROM characters WHERE id = ?', s.character_id);
    const fx = int(b.flex_spec_id) ? svc.validSpec(int(b.flex_spec_id), char.class_id) : null;
    upd.flex_spec_id = fx && fx !== (upd.spec_id ?? s.spec_id) ? fx : null;
    if (!upd.flex_spec_id) upd.play_flex = 0;
  }
  if (manager) {
    // which spec they play in the roster: their main or their flex
    if (b.play_flex !== undefined) {
      if (b.play_flex && !(upd.flex_spec_id ?? s.flex_spec_id)) throw new HttpError(400, "They haven't given a flex spec.");
      upd.play_flex = b.play_flex ? 1 : 0;
    }
    if (b.roster_state !== undefined) {
      if (!['pending', 'roster', 'bench'].includes(b.roster_state)) throw new HttpError(400, 'Invalid roster state.');
      upd.roster_state = b.roster_state;
      if (b.roster_state !== 'roster') { upd.group_no = null; upd.position = null; }
    }
    if (b.group_no !== undefined && (upd.roster_state ?? s.roster_state) === 'roster') upd.group_no = int(b.group_no);
    if (b.position !== undefined && (upd.roster_state ?? s.roster_state) === 'roster') upd.position = int(b.position);
    if (b.lead_role !== undefined) {
      if (![null, '', 'leader', 'assist'].includes(b.lead_role)) throw new HttpError(400, 'Invalid lead role.');
      upd.lead_role = b.lead_role || null;
      // one raid leader per team: the previous leader of this character's team steps down
      if (upd.lead_role === 'leader') {
        const G = Math.ceil(raid.size / 5);
        const grp = upd.group_no ?? s.group_no;
        const team = (upd.roster_state ?? s.roster_state) === 'roster' && grp ? Math.ceil(grp / G) : null;
        for (const o of all("SELECT id, group_no, roster_state FROM signups WHERE raid_id = ? AND lead_role = 'leader' AND id != ?", raid.id, s.id)) {
          const oTeam = o.roster_state === 'roster' && o.group_no ? Math.ceil(o.group_no / G) : null;
          if ((raid.team_count || 1) === 1 || oTeam === team || oTeam === null || team === null) run('UPDATE signups SET lead_role = NULL WHERE id = ?', o.id);
        }
      }
    }
  } else if (!svc.signupsOpen(raid)) throw new HttpError(409, 'Signups are closed; ask a raid manager to change it.');
  const keys = Object.keys(upd);
  if (keys.length) {
    run(`UPDATE signups SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`, ...keys.map((k) => upd[k]), s.id);
    bumpRaid(s.raid_id);
  }
  res.json(svc.getRaid(s.raid_id));
});

// Bulk roster layout save: [{id, roster_state, group_no, position}]
router.put('/raids/:id/roster', (req, res) => {
  const raid = loadRaid(req);
  mustManage(req, raid);
  const items = Array.isArray(req.body.items) ? req.body.items : [];
  tx(() => {
    const st = 'UPDATE signups SET roster_state = ?, group_no = ?, position = ? WHERE id = ? AND raid_id = ?';
    for (const it of items) {
      const state = ['pending', 'roster', 'bench'].includes(it.roster_state) ? it.roster_state : 'pending';
      run(st, state, state === 'roster' ? int(it.group_no) : null, state === 'roster' ? int(it.position) : null, int(it.id), raid.id);
    }
    bumpRaid(raid.id);
  });
  res.json(svc.getRaid(raid.id));
});

router.delete('/signups/:id', (req, res) => {
  const s = get('SELECT * FROM signups WHERE id = ?', int(req.params.id));
  if (!s) throw new HttpError(404, 'Signup not found.');
  const raid = get('SELECT * FROM raids WHERE id = ?', s.raid_id);
  if (!isRaidManager(req.user, raid) && s.user_id !== req.user.id) throw new HttpError(403, 'Not allowed.');
  run('DELETE FROM signups WHERE id = ?', s.id);
  bumpRaid(s.raid_id);
  res.json(svc.getRaid(s.raid_id));
});

// ---------- Raid night: gear sims ----------
// Sim an item for everyone in the raid whose spec has it on a BiS list (before vs after, on the site's own sim server)
router.post('/raids/:id/gearsim', requireRole('member'), (req, res) => {
  const raid = loadRaid(req);
  mustManage(req, raid);
  if (require('./sims').mode() !== 'builtin') throw new HttpError(400, 'Gear sims need the built-in sim server. An admin can turn it on under Admin → Settings → Sims.');
  const job = require('./gearsim').start(raid.id, int(req.body.item_id));
  res.json(job);
});
// Companion addon: sim the raid's loot for its players, and the import string
router.post('/raids/:id/addon/prepare', requireRole('member'), (req, res) => {
  const raid = loadRaid(req);
  mustManage(req, raid);
  const st = require('./addonexport').prepare(raid.id);
  audit(req.user.id, 'raid.addon_sims', raid.title);
  res.json(st);
});
router.get('/raids/:id/addon', requireRole('member'), (req, res) => {
  const raid = loadRaid(req);
  const ax = require('./addonexport');
  res.json({ status: ax.status(raid.id), export: ax.exportString(raid.id, req.user) });
});
router.get('/gearsim/:job', requireRole('member'), (req, res) => {
  const job = require('./gearsim').getJob(String(req.params.job));
  if (!job) throw new HttpError(404, 'That sim has finished and expired. Run it again.');
  res.json(job);
});

// How many teams to split the signups into (each team is a full raid of `size`), and optionally their names
router.put('/raids/:id/teams', (req, res) => {
  const raid = loadRaid(req);
  mustManage(req, raid);
  if (Array.isArray(req.body.names)) {
    const names = req.body.names.slice(0, 8).map((x) => String(x ?? '').replace(/\s+/g, ' ').trim().slice(0, 40));
    run('UPDATE raids SET team_names = ? WHERE id = ?', names.some(Boolean) ? JSON.stringify(names) : null, raid.id);
    bumpRaid(raid.id);
    audit(req.user.id, 'raid.update', `${raid.title}: team names ${names.filter(Boolean).join(', ') || 'reset'}`, raid.id);
    if (req.body.count === undefined) return res.json(svc.getRaid(raid.id));
  }
  const n = Math.min(Math.max(int(req.body.count) || raid.team_count || 1, 1), 8);
  const G = Math.ceil(raid.size / 5);
  tx(() => {
    run('UPDATE raids SET team_count = ? WHERE id = ?', n, raid.id);
    // players in a team that no longer exists go back to the signups list
    run("UPDATE signups SET roster_state = 'pending', group_no = NULL, position = NULL WHERE raid_id = ? AND roster_state = 'roster' AND group_no > ?", raid.id, n * G);
    bumpRaid(raid.id);
  });
  audit(req.user.id, 'raid.update', `${raid.title}: ${n} team${n === 1 ? '' : 's'}`, raid.id);
  res.json(svc.getRaid(raid.id));
});
router.get('/raids/:id/suggest', (req, res) => {
  const raid = loadRaid(req);
  mustManage(req, raid);
  res.json(require('./suggest').plan(svc.getRaid(raid.id)));
});
router.post('/raids/:id/autofill', (req, res) => {
  const raid = loadRaid(req);
  mustManage(req, raid);
  audit(req.user.id, 'roster.autofill', null, raid.id);
  res.json(svc.autofill(raid.id));
});
router.post('/raids/:id/roster/clear', (req, res) => {
  const raid = loadRaid(req);
  mustManage(req, raid);
  run("UPDATE signups SET roster_state = 'pending', group_no = NULL, position = NULL WHERE raid_id = ?", raid.id);
  bumpRaid(raid.id);
  res.json(svc.getRaid(raid.id));
});
router.post('/raids/:id/discord', (req, res) => {
  const raid = loadRaid(req);
  mustManage(req, raid);
  if (!discord.configured()) throw new HttpError(400, 'The Discord bot is not set up yet. An admin can add it in Admin → Discord.');
  const channel = raidChannel(raid);
  if (!channel) throw new HttpError(400, 'Pick a Discord channel for this raid (Edit raid), for its instance, or a default in Admin → Settings.');
  // "Post now" overrides any schedule
  run('UPDATE raids SET discord_post = 1, post_before_hours = NULL, post_forced = 1 WHERE id = ?', raid.id);
  if (req.body.repost) {
    if (raid.discord_message_id) run('INSERT INTO discord_deletions (channel_id, message_id) VALUES (?,?)', raid.discord_posted_channel_id || channel, raid.discord_message_id);
    run('UPDATE raids SET discord_message_id = NULL WHERE id = ?', raid.id);
  }
  bumpRaid(raid.id);
  res.json({ ok: true });
});
// Post (or refresh) the final team to the raid's channel
router.post('/raids/:id/discord/roster', (req, res) => {
  const raid = loadRaid(req);
  mustManage(req, raid);
  if (!discord.configured()) throw new HttpError(400, 'The Discord bot is not set up yet. An admin can add it in Admin → Discord.');
  if (!raidChannel(raid)) throw new HttpError(400, 'Pick a Discord channel for this raid first (Edit raid).');
  if (!get("SELECT 1 FROM signups WHERE raid_id = ? AND roster_state = 'roster'", raid.id)) throw new HttpError(400, 'Nobody is in the roster yet. Place players in groups first.');
  run('UPDATE raids SET roster_post = 1 WHERE id = ?', raid.id);
  bumpRaid(raid.id);
  audit(req.user.id, 'raid.roster_post', raid.title, raid.id);
  res.json({ ok: true });
});

// ================= Admin: settings, classes, specs, instances =================
router.put('/settings', requireRole('admin'), (req, res) => {
  if (['backup_enabled', 'backup_hour', 'backup_keep'].some((k) => req.body[k] !== undefined) && req.user.role !== 'owner') throw new HttpError(403, 'Only the owner can change backups.');
  const allowed = ['guild_name', 'site_tagline', 'region', 'registration', 'discord_channel_id', 'post_before_hours', 'craft_channel_id', 'recipe_channel_id',
    'welcome_enabled', 'welcome_message', 'welcome_ask_main', 'welcome_rename', 'welcome_channel_id', 'welcome_only_new', 'raid_notify_enabled',
    'backup_enabled', 'backup_hour', 'backup_keep',
    'attendance_late_min', 'attendance_left_min', 'attendance_weeks', 'sims_view_role',
    'ready_empty', 'ready_enchants', 'ready_enchants_extra', 'ready_level', 'ready_dm', 'ready_dm_hours', 'ready_officers', 'remind_default_min', 'sr_remind_default_min', 'loot_default', 'sr_default', 'timezone'];
  if (req.body.loot_default !== undefined && !['dkp', 'roll', 'softres', 'council'].includes(req.body.loot_default)) throw new HttpError(400, 'Pick a loot rule.');
  // member lists (JSON arrays of user ids): approved to see everyone's upgrades, and the loot council
  for (const k of ['sims_approved', 'loot_council']) if (req.body[k] !== undefined) {
    const ids = (Array.isArray(req.body[k]) ? req.body[k] : []).map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 200);
    setSetting(k, JSON.stringify([...new Set(ids)]));
  }
  if (req.body.sims_view_role !== undefined && !['member', 'raid_leader', 'admin'].includes(req.body.sims_view_role)) throw new HttpError(400, 'Pick who can see everyone\'s upgrades.');
  if (req.body.recipe_channel_id !== undefined) setSetting('recipe_howto_message_id', ''); // the bot posts its how-to in the new channel
  // joining members are only reported with the Server Members intent, which the bot asks for when welcomes or renaming are on
  const restartBot = ['welcome_enabled', 'welcome_rename'].some((k) => req.body[k] !== undefined && String(req.body[k]) !== (getSettings()[k] || ''));
  const renameTurnedOn = req.body.welcome_rename === '1' && getSettings().welcome_rename !== '1';
  for (const k of allowed) if (req.body[k] !== undefined) {
    let v = str(req.body[k], k === 'welcome_message' ? 1500 : 100);
    if (k === 'region' && !['us', 'eu'].includes(v)) throw new HttpError(400, 'Region must be us or eu.');
    if (k === 'timezone' && !require('./tz').valid(v)) throw new HttpError(400, `"${v}" isn't a time zone. Use a name like Australia/Sydney.`);
    if (k === 'registration' && !['open', 'approval', 'closed'].includes(v)) throw new HttpError(400, 'Invalid registration mode.');
    if (k === 'post_before_hours') v = v === '' || v == null ? '' : String(Math.min(Math.max(int(v) || 0, 0), 1440));
    setSetting(k, v);
  }
  if (restartBot) discord.restart().catch(() => {});
  // just turned renaming on: bring everyone's nickname in line once the bot is back
  if (renameTurnedOn) setTimeout(() => require('./nicknames').syncAll().catch(() => {}), 20e3);
  audit(req.user.id, 'settings.update', null);
  const { discord_bot_token, discord_client_secret, ...safe } = getSettings(); // never send secrets to the browser
  res.json(safe);
});

router.post('/classes', requireRole('admin'), (req, res) => {
  const name = str(req.body.name, 40);
  if (!name) throw new HttpError(400, 'Name required.');
  const r = run('INSERT INTO classes (name, color, sort) VALUES (?,?,(SELECT COALESCE(MAX(sort),0)+1 FROM classes))', name, str(req.body.color, 9) || '#cccccc');
  res.status(201).json(get('SELECT * FROM classes WHERE id = ?', r.lastInsertRowid));
});
router.patch('/classes/:id', requireRole('admin'), (req, res) => {
  const c = get('SELECT * FROM classes WHERE id = ?', int(req.params.id));
  if (!c) throw new HttpError(404, 'Class not found.');
  run('UPDATE classes SET name = ?, color = ? WHERE id = ?', str(req.body.name, 40) || c.name, str(req.body.color, 9) || c.color, c.id);
  res.json(get('SELECT * FROM classes WHERE id = ?', c.id));
});
router.delete('/classes/:id', requireRole('admin'), (req, res) => {
  run('DELETE FROM classes WHERE id = ?', int(req.params.id));
  res.json({ ok: true });
});
const ROLES4 = ['tank', 'healer', 'melee', 'ranged'];
router.post('/specs', requireRole('admin'), (req, res) => {
  const name = str(req.body.name, 40);
  if (!name || !ROLES4.includes(req.body.role)) throw new HttpError(400, 'Spec needs a name and a role.');
  if (!get('SELECT 1 FROM classes WHERE id = ?', int(req.body.class_id))) throw new HttpError(400, 'Unknown class.');
  const r = run('INSERT INTO specs (class_id, name, role) VALUES (?,?,?)', int(req.body.class_id), name, req.body.role);
  res.status(201).json(get('SELECT * FROM specs WHERE id = ?', r.lastInsertRowid));
});
router.patch('/specs/:id', requireRole('admin'), (req, res) => {
  const s = get('SELECT * FROM specs WHERE id = ?', int(req.params.id));
  if (!s) throw new HttpError(404, 'Spec not found.');
  const role = req.body.role && ROLES4.includes(req.body.role) ? req.body.role : s.role;
  run('UPDATE specs SET name = ?, role = ? WHERE id = ?', str(req.body.name, 40) || s.name, role, s.id);
  res.json(get('SELECT * FROM specs WHERE id = ?', s.id));
});
router.delete('/specs/:id', requireRole('admin'), (req, res) => {
  run('DELETE FROM specs WHERE id = ?', int(req.params.id));
  res.json({ ok: true });
});
router.post('/instances', requireRole('admin'), (req, res) => {
  const name = str(req.body.name, 60);
  if (!name) throw new HttpError(400, 'Name required.');
  const r = run('INSERT INTO instances (name, short, size, sort) VALUES (?,?,?,(SELECT COALESCE(MAX(sort),0)+1 FROM instances))', name, str(req.body.short, 10), Math.min(Math.max(int(req.body.size) || 40, 5), 40));
  res.status(201).json(get('SELECT * FROM instances WHERE id = ?', r.lastInsertRowid));
});
router.patch('/instances/:id', requireRole('admin'), (req, res) => {
  const i = get('SELECT * FROM instances WHERE id = ?', int(req.params.id));
  if (!i) throw new HttpError(404, 'Instance not found.');
  let ch = i.discord_channel_id;
  if (req.body.discord_channel_id !== undefined) {
    ch = str(req.body.discord_channel_id, 32) || null;
    if (ch && !/^\d{5,25}$/.test(ch)) throw new HttpError(400, 'Invalid channel.');
  }
  run('UPDATE instances SET name = ?, short = ?, size = ?, discord_channel_id = ? WHERE id = ?', str(req.body.name, 60) || i.name, str(req.body.short, 10) ?? i.short, int(req.body.size) || i.size, ch, i.id);
  res.json(get('SELECT * FROM instances WHERE id = ?', i.id));
});
router.delete('/instances/:id', requireRole('admin'), (req, res) => {
  run('DELETE FROM instances WHERE id = ?', int(req.params.id));
  res.json({ ok: true });
});

module.exports = router;
