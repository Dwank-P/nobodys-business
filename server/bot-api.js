'use strict';
// Internal API used by the Discord bot container. Authenticated with BOT_API_TOKEN.
const crypto = require('node:crypto');
const express = require('express');
const { all, get, run, tx, getSettings, raidChannel } = require('./db');
const svc = require('./service');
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
  if (u.role === 'pending') throw new HttpError(403, 'Your account is awaiting approval from an officer.');
  const input = [req.body.name, req.body.surname].filter(Boolean).join(' ');
  const spec = req.body.spec ? get('SELECT s.*, c.name AS class_name FROM specs s JOIN classes c ON c.id = s.class_id WHERE s.id = ?', int(req.body.spec)) : null;
  const c = await svc.createCharacter({
    ownerId: u.id, input, region: req.body.region || getSettings().region,
    class_id: spec?.class_id || null, main_spec_id: spec?.id || null, lookup: true,
  });
  res.json(c);
});

router.get('/specs', (req, res) => {
  res.json(all('SELECT s.id, s.name, s.role, c.name AS class_name FROM specs s JOIN classes c ON c.id = s.class_id ORDER BY c.sort, s.name'));
});

router.post('/signup', (req, res) => {
  const u = svc.userForDiscord(String(req.body.discord_id), req.body.discord_name);
  if (!u) throw new HttpError(400, 'Add a character first with /character add, or link your website account with /link.');
  if (u.role === 'pending') throw new HttpError(403, 'Your account is awaiting approval from an officer.');
  const raid = svc.signUp({
    raidId: int(req.body.raid_id), user: u, characterId: int(req.body.character_id), specId: int(req.body.spec_id),
    status: req.body.status || 'signed', note: req.body.note || null, source: 'discord',
  });
  const mine = raid.signups.find((s) => s.user_id === u.id);
  res.json({ ok: true, character: mine ? mine.full_name : null, spec: mine?.spec_name, status: mine?.status, raid_title: raid.title });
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
