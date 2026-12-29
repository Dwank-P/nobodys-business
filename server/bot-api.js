'use strict';
// Internal API used by the Discord bot container. Authenticated with BOT_API_TOKEN.
const crypto = require('node:crypto');
const express = require('express');
const { all, get, run, tx, getSettings, setSetting, audit, raidChannel, bumpRaid } = require('./db');
const svc = require('./service');
const DEFAULT_WELCOME = 'Welcome to the {server} server, {name}!';
const armory = require('./armory');

const router = express.Router();
const { HttpError } = svc;
const int = (v) => (v === undefined || v === null || v === '' ? null : Number.parseInt(v, 10));

router.use((req, res, next) => {
  const expected = process.env.BOT_API_TOKEN;
  const got = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!expected || !got || got.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(got), Buffer.from(expected))) {
    return res.status(401).json({ error: 'Bad bot token.' });
  }
  next();
});

const charLabel = (c) => [c.name, c.surname].filter(Boolean).join(' ');

router.get('/settings', (req, res) => {
  const s = getSettings();
  res.json({ guild_name: s.guild_name, region: s.region, discord_channel_id: s.discord_channel_id, site_url: process.env.SITE_URL || '' });
});

// Raids the bot should post or keep updated
router.get('/raids/active', (req, res) => {
  const since = new Date(Date.now() - 12 * 3600e3).toISOString();
  const now = Date.now();
  // A repeating raid only has a signup post up for its current date (the next one that hasn't finished);
  // the following date gets its post once that raid is over.
  const currentOf = new Map();
  const isCurrent = (seriesId, raidId) => {
    if (!currentOf.has(seriesId)) {
      const cur = all(`SELECT id, starts_at, duration_min FROM raids WHERE series_id = ? AND status != 'cancelled' ORDER BY starts_at`, seriesId)
        .find((x) => new Date(x.starts_at).getTime() + (x.duration_min || 0) * 60e3 > now);
      currentOf.set(seriesId, cur?.id ?? null);
    }
    return currentOf.get(seriesId) === raidId;
  };
  const raids = all(`SELECT id, starts_at, post_before_hours, discord_message_id, roster_post, roster_message_id, series_id, post_forced, discord_posted_channel_id FROM raids
    WHERE (discord_post = 1 OR discord_message_id IS NOT NULL OR roster_post = 1 OR roster_message_id IS NOT NULL) AND (starts_at >= ? OR updated_at >= datetime('now','-1 hour'))`, since);
  res.json(raids.map((row) => {
    const r = svc.getRaid(row.id);
    // a scheduled signup post waits until its time comes (posts already up keep updating)
    r.signup_post_due = !!(r.discord_post && (row.discord_message_id || row.post_before_hours == null || now >= new Date(row.starts_at).getTime() - row.post_before_hours * 3600e3));
    if (row.series_id && !row.post_forced && !isCurrent(row.series_id, row.id)) {
      r.signup_post_due = false;
      // a later date that was already posted comes down again; it goes back up when it's that date's turn
      if (row.discord_message_id) {
        const ch = row.discord_posted_channel_id || raidChannel(r);
        if (ch) run('INSERT INTO discord_deletions (channel_id, message_id) VALUES (?,?)', ch, row.discord_message_id);
        run('UPDATE raids SET discord_message_id = NULL, discord_posted_channel_id = NULL WHERE id = ?', row.id);
        r.discord_message_id = null;
      }
    }
    r.channel_id = raidChannel(r);
    r.signups_open = svc.signupsOpen(r);
    return r;
  }));
});

router.get('/raids/upcoming', (req, res) => {
  res.json(svc.listRaids({ when: 'upcoming', limit: 15 }));
});

// Crafting requests: the bot opens a private thread with the crafter and the requester
router.get('/craft-requests', (req, res) => res.json(require('./tradeskills').pendingRequests()));
router.post('/craft-requests/:id', (req, res) => {
  require('./tradeskills').requestDone(int(req.params.id), { thread_id: req.body.thread_id, channel_id: req.body.channel_id, error: req.body.error, pair: req.body.pair, message_id: req.body.message_id });
  res.json({ ok: true });
});
// a button on the request message (crafted / received / decline / cancel), pressed by a Discord user
router.post('/craft-requests/:id/action', (req, res) => {
  try { res.json({ ok: true, request: require('./tradeskills').act(int(req.params.id), { discordId: String(req.body.discord_id) }, String(req.body.action)) }); }
  catch (e) { res.status(e.status || 400).json({ error: e.message }); }
});
// ---- recipe search channel and /search ----
router.get('/recipe-channel', (req, res) => { const st = getSettings(); res.json({ channel_id: st.recipe_channel_id || null, message_id: st.recipe_howto_message_id || null }); });
router.post('/recipe-channel', (req, res) => { setSetting('recipe_howto_message_id', /^\d{5,25}$/.test(String(req.body.message_id)) ? String(req.body.message_id) : ''); res.json({ ok: true }); });
router.get('/recipes', (req, res) => res.json(require('./tradeskills').search(String(req.query.q || '').slice(0, 80))
  .map((r) => ({ recipe_id: r.recipe_id, name: r.name, profession: r.profession, crafters: r.crafters.length }))));
router.get('/recipes/:id', async (req, res) => {
  const ts = require('./tradeskills');
  const id = int(req.params.id);
  const u = req.query.discord_id ? svc.userForDiscord(String(req.query.discord_id)) : null;
  const rows = all(`SELECT r.recipe_id, r.name, r.profession, c.name AS cname, c.surname, c.class_name, s.skill, s.max_skill
    FROM crafter_recipes r JOIN crafters c ON c.id = r.crafter_id LEFT JOIN crafter_skills s ON s.crafter_id = c.id AND s.profession = r.profession
    WHERE r.recipe_id = ? ORDER BY s.skill DESC, c.name`, id);
  if (!rows.length) return res.status(404).json({ error: 'Nobody in the guild knows that recipe.' });
  const owners = new Map(all('SELECT ch.name, COALESCE(ch.surname, \'\') AS surname, u.id, u.display_name, u.discord_id FROM characters ch JOIN users u ON u.id = ch.user_id')
    .map((o) => [`${o.name}|${o.surname}`.toLowerCase(), o]));
  const crafters = rows.map((r) => {
    const o = owners.get(`${r.cname}|${r.surname || ''}`.toLowerCase());
    return { name: `${r.cname}${r.surname ? ` ${r.surname}` : ''}`, class_name: r.class_name, skill: r.skill, max_skill: r.max_skill, player: o?.display_name || null, reachable: !!o?.discord_id, self: !!(u && o && o.id === u.id) };
  });
  let details = null;
  try { details = await ts.recipe(id); } catch { /* reagents are a bonus */ }
  const st = getSettings();
  const problem = !st.craft_channel_id ? 'Requests from Discord aren\'t switched on yet: an admin picks a crafting requests channel on the site.'
    : !u || u.is_shadow ? `To send requests, sign in to the website with Discord first${process.env.SITE_URL || st.site_url ? `: ${process.env.SITE_URL || st.site_url}` : ''}.` : null;
  res.json({ recipe: { recipe_id: id, name: rows[0].name, profession: rows[0].profession }, details: details?.details || details || null, crafters, problem });
});
router.post('/craft-request', (req, res) => {
  const u = svc.userForDiscord(String(req.body.discord_id));
  if (!u || u.is_shadow) return res.status(400).json({ error: 'Sign in to the website with Discord first, so the bot knows who you are.' });
  if (u.role === 'pending') return res.status(403).json({ error: 'Your website account is still waiting for approval.' });
  const r = require('./tradeskills').request(u, int(req.body.recipe_id), String(req.body.crafter || ''), String(req.body.note || ''));
  audit(u.id, 'craft.request', `${req.body.crafter} · recipe ${req.body.recipe_id} (from Discord)`);
  res.json({ ...r, channel_id: getSettings().craft_channel_id });
});
// /dkp in Discord: the caller's own balance and latest changes (never anyone else's)
router.get('/dkp/:discordId', (req, res) => {
  const dkp = require('./dkp');
  if (!dkp.config().enabled) return res.status(400).json({ error: 'DKP is switched off on the site.' });
  const u = svc.userForDiscord(String(req.params.discordId));
  if (!u || u.is_shadow) return res.status(400).json({ error: 'Sign in to the website with Discord first, so the bot knows who you are.' });
  const keys = dkp.accountsOf(u.id);
  const accts = dkp.accounts().filter((a) => keys.includes(a.key));
  const balance = Math.round(accts.reduce((s, a) => s + a.balance, 0) * 10) / 10;
  const REASON = { on_time: 'On time', boss: 'Boss', raid_end: 'Raid end', interval: 'Time in raid', standby: 'Standby', zero_sum: 'Zero-sum share', item: 'Item', manual: 'Manual', decay: 'Decay', start: 'Starting points', reversal: 'Undo' };
  const recent = keys.length ? dkp.history({ account: keys[0], limit: 8 }).map((r) => ({ amount: r.amount, at: r.at, what: r.kind === 'reversal' ? `Undo: ${r.boss || r.item_name || (r.note || '').replace(/^Undid: /, '')}` : r.reason === 'item' ? (r.item_name || 'Item') : r.boss || r.note || REASON[r.reason] || r.reason })) : [];
  res.json({ name: u.display_name, balance, recent });
});
// ---- new members: welcome DM, main character, nickname ----
router.get('/welcome', (req, res) => {
  const st = getSettings();
  res.json({
    enabled: st.welcome_enabled === '1', message: st.welcome_message || DEFAULT_WELCOME, ask_main: st.welcome_ask_main !== '0',
    rename: st.welcome_rename === '1', channel_id: st.welcome_channel_id || null, only_new: st.welcome_only_new !== '0',
    guild_name: st.guild_name || '', site_url: process.env.SITE_URL || st.site_url || '',
  });
});
// already known: a site account, or characters linked to this Discord user
router.get('/welcome/known/:discordId', (req, res) => {
  const u = get('SELECT * FROM users WHERE discord_id = ?', String(req.params.discordId));
  const main = u ? get('SELECT name, surname FROM characters WHERE user_id = ? ORDER BY is_main DESC, id LIMIT 1', u.id) : null;
  res.json({ known: !!(u && (!u.is_shadow || main)), has_main: !!main, main: main ? `${main.name}${main.surname ? ` ${main.surname}` : ''}`.slice(0, 32) : null, rename: getSettings().welcome_rename === '1' });
});
// "that's me": add (or claim) the character and make it their main; works before they ever sign in to the site
router.post('/welcome/main', async (req, res) => {
  const known = svc.userForDiscord(String(req.body.discord_id));
  const existing = get("SELECT * FROM characters WHERE lower(name) = lower(?) AND lower(COALESCE(surname,'')) = lower(?)", String(req.body.name || ''), String(req.body.surname || ''));
  // check ownership before creating anyone, so a refused link leaves nothing behind
  if (existing && existing.user_id && existing.user_id !== known?.id) throw new HttpError(409, `${existing.name} ${existing.surname || ''} already belongs to someone on the site. Ask an officer if it's yours.`.replace(' .', '.'));
  const u = known || svc.userForDiscord(String(req.body.discord_id), req.body.discord_name, { create: true });
  const c = await svc.createCharacter({ ownerId: u.id, name: String(req.body.name || ''), surname: String(req.body.surname || ''), region: req.body.region || getSettings().region, lookup: true, actorId: u.id });
  tx(() => { run('UPDATE characters SET is_main = 0 WHERE user_id = ?', u.id); run('UPDATE characters SET is_main = 1 WHERE id = ?', c.id); });
  if (u.is_shadow && c.name) run('UPDATE users SET display_name = ? WHERE id = ? AND is_shadow = 1', c.name, u.id);
  audit(u.id, 'character.main', `${c.full_name} (set from Discord)`);
  const nick = await require('./nicknames').sync(u.id).catch(() => ({ ok: false }));
  res.json({ ...svc.getCharacter(c.id), nickname: nick.ok ? require('./nicknames').mainName(u.id) : null, nickname_error: !nick.ok && nick.reason !== 'off' ? nick.reason : null });
});
// ---- raid notifications ----
router.get('/raid-notify', (req, res) => res.json(require('./notify').pending()));
router.post('/raid-notify/:id', (req, res) => { require('./notify').sent(int(req.params.id)); res.json({ ok: true }); });
router.post('/raid-notify-answer', (req, res) => {
  const u = svc.userForDiscord(String(req.body.discord_id));
  if (!u) throw new HttpError(400, 'Unknown user.');
  const choice = ['yes', 'later', 'never'].includes(req.body.choice) ? req.body.choice : 'later';
  require('./notify').answer(u.id, int(req.body.series_id), choice);
  res.json({ ok: true, choice });
});
router.get('/craft-requests/reminders', (req, res) => res.json(require('./tradeskills').remindersDue()));
router.get('/craft-requests/changed', (req, res) => res.json(require('./tradeskills').dirtyRequests()));
router.post('/craft-requests/:id/cleaned', (req, res) => { require('./tradeskills').cleaned(int(req.params.id)); res.json({ ok: true }); });
router.post('/craft-requests/:id/reminded', (req, res) => { require('./tradeskills').reminded(int(req.params.id)); res.json({ ok: true }); });
router.get('/craft-requests/:id', (req, res) => res.json(require('./tradeskills').requestRow(int(req.params.id)) || {}));
router.post('/raids/:id/roster-message', (req, res) => {
  run('UPDATE raids SET roster_message_id = ?, roster_channel_id = ?, roster_post = 0 WHERE id = ?', req.body.message_id || null, req.body.channel_id || null, int(req.params.id));
  res.json({ ok: true });
});
router.post('/raids/:id/message', (req, res) => {
  run('UPDATE raids SET discord_message_id = ?, discord_posted_channel_id = ?, discord_post = 1 WHERE id = ?',
    req.body.message_id || null, req.body.message_id ? (req.body.channel_id || null) : null, int(req.params.id));
  res.json({ ok: true });
});

// The bot reports the server's text channels so the site can offer a channel picker
router.post('/channels', (req, res) => {
  const list = Array.isArray(req.body.channels) ? req.body.channels.slice(0, 500) : [];
  const roles = Array.isArray(req.body.roles) ? req.body.roles.slice(0, 500) : null;
  tx(() => {
    if (roles) {
      run('DELETE FROM discord_roles');
      for (const r of roles) {
        if (!/^\d{5,25}$/.test(String(r.id))) continue;
        run('INSERT INTO discord_roles (id, guild_id, name, color, position) VALUES (?,?,?,?,?)', String(r.id), String(r.guild_id || ''), String(r.name || '').slice(0, 100), /^#[0-9a-f]{6}$/i.test(r.color) ? r.color : null, Number(r.position) || 0);
      }
    }
    run('DELETE FROM discord_channels');
    for (const c of list) {
      if (!/^\d{5,25}$/.test(String(c.id))) continue;
      run('INSERT INTO discord_channels (id, name, category, position, can_post, can_thread) VALUES (?,?,?,?,?,?)',
        String(c.id), String(c.name || '').slice(0, 100), c.category ? String(c.category).slice(0, 100) : null, Number(c.position) || 0, c.can_post ? 1 : 0, c.can_thread ? 1 : 0);
    }
  });
  if (Array.isArray(req.body.skipped)) require('./db').setSetting('discord_skipped_channels', JSON.stringify(req.body.skipped.slice(0, 200).map((c) => ({ name: String(c.name || '').slice(0, 100), kind: String(c.kind || ''), category: c.category ? String(c.category).slice(0, 100) : null }))));
  if (Array.isArray(req.body.perms)) require('./db').setSetting('discord_bot_perms', JSON.stringify(req.body.perms.slice(0, 10)));
  res.json({ ok: true, count: list.length });
});

router.get('/deletions', (req, res) => res.json(all('SELECT * FROM discord_deletions LIMIT 50')));
router.delete('/deletions/:id', (req, res) => { run('DELETE FROM discord_deletions WHERE id = ?', int(req.params.id)); res.json({ ok: true }); });

router.post('/link', (req, res) => {
  const u = svc.linkDiscord({ code: req.body.code, discordId: String(req.body.discord_id), discordName: req.body.discord_name });
  res.json({ ok: true, display_name: u.display_name });
});

router.get('/users/:discordId/characters', (req, res) => {
  const u = svc.userForDiscord(req.params.discordId, req.query.name);
  if (!u) return res.json({ linked: false, characters: [] });
  const chars = svc.listCharacters({ userId: u.id });
  const specs = all('SELECT * FROM specs');
  for (const c of chars) c.available_specs = specs.filter((s) => s.class_id === c.class_id);
  res.json({ linked: !u.is_shadow, user: { id: u.id, display_name: u.display_name, role: u.role }, characters: chars });
});

router.post('/characters', async (req, res) => {
  const u = svc.userForDiscord(String(req.body.discord_id), req.body.discord_name, { create: true });
    const input = [req.body.name, req.body.surname].filter(Boolean).join(' ');
  const spec = req.body.spec ? get('SELECT s.*, c.name AS class_name FROM specs s JOIN classes c ON c.id = s.class_id WHERE s.id = ?', int(req.body.spec)) : null;
  const c = await svc.createCharacter({
    ownerId: u.id, input, region: req.body.region || getSettings().region,
    class_id: spec?.class_id || null, main_spec_id: spec?.id || null, lookup: true,
  });
  require('./nicknames').soon(u.id);
  res.json(c);
});

router.get('/specs', (req, res) => {
  res.json(all('SELECT s.id, s.name, s.role, c.name AS class_name FROM specs s JOIN classes c ON c.id = s.class_id ORDER BY c.sort, s.name'));
});

router.post('/signup', (req, res) => {
  const u = svc.userForDiscord(String(req.body.discord_id), req.body.discord_name);
  if (!u) throw new HttpError(400, 'Add a character first with /character add, or link your website account with /link.');
  if (u.role === 'pending') throw new HttpError(403, 'Your account is awaiting approval from an officer.');
  // pugs only change their status on raids a raid leader added them to
  if (u.role === 'pug' && !require('./pugs').inRaid(u.id, int(req.body.raid_id))) throw new HttpError(403, 'Pugs are added to raids by a raid leader. Ask one to add you.');
  const raid = svc.signUp({
    raidId: int(req.body.raid_id), user: u, characterId: int(req.body.character_id), specId: int(req.body.spec_id),
    flexSpecId: req.body.flex_spec_id === undefined ? undefined : int(req.body.flex_spec_id) || null,
    status: req.body.status || 'signed', note: req.body.note || null, source: 'discord',
  });
  const mine = raid.signups.find((s) => s.user_id === u.id);
  const offer = mine && mine.status !== 'absent' ? require('./notify').offerFor(u, raid) : null;
  res.json({ ok: true, character: mine ? mine.full_name : null, character_id: mine?.character_id, spec: mine?.main_spec_name, status: mine?.status, raid_title: raid.title, notify_offer: offer,
    flex_spec: mine?.flex_spec_name || null, flex_options: mine && mine.status !== 'absent' ? flexOptions(mine) : [] });
});
// a signup's other specs that play a different role, for "can you also play…?"
function flexOptions(s) {
  const c = get('SELECT class_id FROM characters WHERE id = ?', s.character_id);
  if (!c?.class_id) return [];
  const dps = (r) => (r === 'melee' || r === 'ranged' ? 'dps' : r);
  return all('SELECT id, name, role FROM specs WHERE class_id = ? ORDER BY name', c.class_id).filter((x) => x.id !== s.spec_id && dps(x.role) !== dps(s.main_role));
}
// set (or clear) the flex spec on my signup
router.post('/signup/flex', (req, res) => {
  const u = svc.userForDiscord(String(req.body.discord_id), req.body.discord_name);
  if (!u) throw new HttpError(400, 'Sign up first.');
  const s = get("SELECT * FROM signups WHERE raid_id = ? AND user_id = ? AND status != 'absent'", int(req.body.raid_id), u.id);
  if (!s) throw new HttpError(404, "You're not signed up for that raid.");
  const raid = svc.signUp({ raidId: s.raid_id, user: u, characterId: s.character_id, specId: s.spec_id, flexSpecId: int(req.body.flex_spec_id) || null, status: s.status, source: 'discord' });
  const mine = raid.signups.find((x) => x.id === s.id);
  res.json({ ok: true, character: mine?.full_name, spec: mine?.main_spec_name, flex_spec: mine?.flex_spec_name || null, raid_title: raid.title });
});

// soft reserves from Discord: what's on offer and what I've reserved; then saving my picks
router.get('/softres/:raidId', (req, res) => {
  const raid = get('SELECT * FROM raids WHERE id = ?', int(req.params.raidId));
  if (!raid) throw new HttpError(404, 'Raid not found.');
  const L = require('./loot');
  if (L.modeFor(raid) !== 'softres') throw new HttpError(400, "This raid doesn't use soft reserves.");
  const u = svc.userForDiscord(String(req.query.discord_id || ''));
  const s = u && get("SELECT s.character_id, c.name, c.surname, c.class_id FROM signups s JOIN characters c ON c.id = s.character_id WHERE s.raid_id = ? AND s.user_id = ? AND s.status != 'absent'", raid.id, u.id);
  const mine = s ? all('SELECT item_id FROM soft_reserves WHERE raid_id = ? AND character_id = ?', raid.id, s.character_id).map((r) => r.item_id) : [];
  const tt = require('./tiertokens');
  // tier tokens only for their token group and pieces only for their class (a mage has no use for a warrior's token or a druid's helm), tokens first
  const usable = (it) => !s || !s.class_id || mine.includes(it.id)
    || (it.token ? tt.token(it.id).classes.includes(s.class_id) : !it.token_id || it.piece_classes.includes(s.class_id));
  const bosses = [];
  for (const it of L.raidLoot(raid).filter(usable)) {
    let b = bosses.find((x) => x.name === (it.boss || 'Other'));
    if (!b) { b = { name: it.boss || 'Other', items: [] }; bosses.push(b); }
    const item = { id: it.id, name: it.name, ...(it.token ? { note: `Tier token: reserve this or your piece, not both` } : it.token_id ? { note: `Drops as ${it.token_name}` } : {}) };
    if (it.token) b.items.splice(b.items.filter((x) => x.token).length, 0, { ...item, token: true }); else b.items.push(item);
  }
  // Discord menus hold 25 options: bosses with more loot come in parts
  const parts = [];
  for (const b of bosses) {
    const n = Math.ceil(b.items.length / 25);
    for (let k = 0; k < n; k++) parts.push({ name: n > 1 ? `${b.name} (${k + 1}/${n})` : b.name, items: b.items.slice(k * 25, (k + 1) * 25) });
  }
  res.json({ raid_title: raid.title, open: L.srOpen(raid), locked: !!raid.sr_locked, count: L.srCountFor(raid), signed_up: !!s, character: s ? `${s.name}${s.surname ? ` ${s.surname}` : ''}` : null, mine, bosses: parts.slice(0, 25) });
});
router.put('/softres', (req, res) => {
  const raid = get('SELECT * FROM raids WHERE id = ?', int(req.body.raid_id));
  const u = svc.userForDiscord(String(req.body.discord_id));
  if (!raid || !u) throw new HttpError(400, 'Sign up for the raid first.');
  const s = get("SELECT character_id FROM signups WHERE raid_id = ? AND user_id = ? AND status != 'absent'", raid.id, u.id);
  if (!s) throw new HttpError(400, 'Sign up for the raid first.');
  const ids = require('./loot').setReserves(raid, s.character_id, req.body.items);
  bumpRaid(raid.id);
  res.json({ items: ids });
});
// a reminder's buttons: running late / can't make it
router.post('/reminder-answer', (req, res) => {
  const u = svc.userForDiscord(String(req.body.discord_id));
  if (!u) throw new HttpError(400, 'You are not signed up.');
  const status = req.body.status === 'absent' ? 'absent' : 'late';
  const s = get("SELECT * FROM signups WHERE raid_id = ? AND user_id = ? AND status != 'absent'", int(req.body.raid_id), u.id);
  if (!s) throw new HttpError(400, "You're not signed up for that raid any more.");
  const raid = svc.signUp({ raidId: s.raid_id, user: u, characterId: s.character_id, specId: s.spec_id, status, note: s.note, source: 'discord', asManager: true, actorId: u.id });
  res.json({ ok: true, status, raid_title: raid.title });
});
router.post('/withdraw', (req, res) => {
  const u = svc.userForDiscord(String(req.body.discord_id));
  if (!u) throw new HttpError(400, 'You are not signed up.');
  svc.withdraw({ raidId: int(req.body.raid_id), userId: u.id });
  res.json({ ok: true });
});

router.get('/armory', async (req, res) => {
  const p = armory.parseCharacterInput(req.query.q);
  const region = p.region || getSettings().region;
  const out = { name: p.name, surname: p.surname, region, armory_url: armory.armoryUrl(p.name, p.surname, region) };
  if (!armory.enabled()) return res.json(out);
  try { res.json({ ...out, ...(await armory.lookup(p.name, p.surname, region)), found: true }); }
  catch (e) { res.json({ ...out, found: false, error: e.message }); }
});

module.exports = router;
module.exports.charLabel = charLabel;
