'use strict';
// Trade skills from the armory: every guild member's professions and known recipes (from the guild's armory roster,
// plus any site characters outside the guild), read once a day, so anyone can search "who can make X?".
const { db, all, get, run, tx, getSettings, setSetting } = require('./db');
const armory = require('./armory');

db.exec(`
CREATE TABLE IF NOT EXISTS crafters (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL, surname TEXT NOT NULL DEFAULT '', region TEXT NOT NULL DEFAULT 'us',
  class_name TEXT, level INTEGER, in_guild INTEGER NOT NULL DEFAULT 0,
  synced_at TEXT, error TEXT,
  UNIQUE (name, surname, region)
);
CREATE TABLE IF NOT EXISTS crafter_skills (
  crafter_id INTEGER NOT NULL REFERENCES crafters(id) ON DELETE CASCADE,
  profession TEXT NOT NULL, skill INTEGER, max_skill INTEGER, secondary INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (crafter_id, profession)
);
CREATE TABLE IF NOT EXISTS crafter_recipes (
  crafter_id INTEGER NOT NULL REFERENCES crafters(id) ON DELETE CASCADE,
  recipe_id INTEGER NOT NULL, name TEXT NOT NULL, profession TEXT NOT NULL,
  PRIMARY KEY (crafter_id, recipe_id)
);
CREATE INDEX IF NOT EXISTS idx_crafter_recipes_name ON crafter_recipes(name);
CREATE TABLE IF NOT EXISTS craft_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  requester_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  crafter_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  crafter_name TEXT NOT NULL, recipe_id INTEGER NOT NULL, recipe_name TEXT NOT NULL, profession TEXT, note TEXT,
  state TEXT NOT NULL DEFAULT 'pending', thread_id TEXT, error TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS craft_threads (pair TEXT PRIMARY KEY, channel_id TEXT NOT NULL, thread_id TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS recipe_details (
  recipe_id INTEGER PRIMARY KEY, data TEXT, error TEXT, fetched_at TEXT NOT NULL
);
`);
try { db.exec('ALTER TABLE crafter_recipes ADD COLUMN href TEXT'); } catch { /* already there */ }
// request tracking: each side marks it done; both = completed. Or the crafter declines / the requester cancels.
for (const col of ['claimed_at TEXT', 'dirty INTEGER NOT NULL DEFAULT 0', 'message_id TEXT', 'crafter_done_at TEXT', 'requester_done_at TEXT', 'completed_at TEXT', 'closed_at TEXT', 'reminded_at TEXT', 'reminders INTEGER NOT NULL DEFAULT 0']) {
  try { db.exec(`ALTER TABLE craft_requests ADD COLUMN ${col}`); } catch { /* already there */ }
}
db.exec("UPDATE craft_requests SET state = 'open' WHERE state = 'sent'");

let status = { state: 'idle', error: null, checked_at: null, characters: 0, with_professions: 0, failed: 0 };
try { status = { ...status, ...JSON.parse(getSettings().tradeskills_state || '{}') }; } catch { /* */ }
const save = () => setSetting('tradeskills_state', JSON.stringify(status));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Everyone to read: the guild's armory roster, and site characters (who may be outside the guild)
function targets() {
  const st = getSettings();
  const region = st.guild_region || st.region || 'us';
  const out = new Map();
  for (const m of all('SELECT name, surname, level, class_name FROM guild_roster')) {
    out.set(`${m.name}|${m.surname || ''}|${region}`.toLowerCase(), { name: m.name, surname: m.surname || '', region, level: m.level, class_name: m.class_name, in_guild: 1 });
  }
  for (const c of all('SELECT c.name, c.surname, c.region, c.level, cl.name AS class_name FROM characters c LEFT JOIN classes cl ON cl.id = c.class_id')) {
    const key = `${c.name}|${c.surname || ''}|${c.region || region}`.toLowerCase();
    if (!out.has(key)) out.set(key, { name: c.name, surname: c.surname || '', region: c.region || region, level: c.level, class_name: c.class_name, in_guild: 0 });
  }
  return [...out.values()];
}

async function syncOne(t) {
  run(`INSERT INTO crafters (name, surname, region, class_name, level, in_guild) VALUES (?,?,?,?,?,?)
    ON CONFLICT(name, surname, region) DO UPDATE SET class_name = COALESCE(excluded.class_name, crafters.class_name), level = COALESCE(excluded.level, crafters.level), in_guild = excluded.in_guild`,
  t.name, t.surname, t.region, t.class_name, t.level, t.in_guild);
  const c = get('SELECT id FROM crafters WHERE name = ? AND surname = ? AND region = ?', t.name, t.surname, t.region);
  try {
    const p = await armory.raw(t.region, `/profile/wow/character/${encodeURIComponent(armory.slug(t.name, t.surname))}/professions`);
    tx(() => {
      run('DELETE FROM crafter_skills WHERE crafter_id = ?', c.id);
      run('DELETE FROM crafter_recipes WHERE crafter_id = ?', c.id);
      for (const [list, secondary] of [[p.primaries || [], 0], [p.secondaries || [], 1]]) {
        for (const pr of list) {
          const prof = pr.profession?.name;
          if (!prof) continue;
          const tier = (pr.tiers || [])[0] || {};
          run('INSERT OR REPLACE INTO crafter_skills (crafter_id, profession, skill, max_skill, secondary) VALUES (?,?,?,?,?)', c.id, prof, tier.skill_points ?? null, tier.max_skill_points ?? null, secondary);
          for (const tr of pr.tiers || []) {
            for (const r of tr.known_recipes || []) {
              if (!r.id || !r.name) continue;
              armory.rememberNamespace(r.key?.href);
              run('INSERT OR REPLACE INTO crafter_recipes (crafter_id, recipe_id, name, profession, href) VALUES (?,?,?,?,?)', c.id, r.id, r.name, prof, r.key?.href || null);
            }
          }
        }
      }
      run("UPDATE crafters SET synced_at = ?, error = NULL WHERE id = ?", new Date().toISOString(), c.id);
    });
    return true;
  } catch (e) {
    // 404: no professions or the armory hasn't seen them since they logged out; keep the last good data
    run('UPDATE crafters SET error = ? WHERE id = ?', e.status === 404 ? 'The armory has no professions for this character yet.' : e.message, c.id);
    return false;
  }
}

async function sync() {
  if (!armory.enabled() || status.state === 'running') return status;
  const list = targets();
  status = { ...status, state: 'running', error: null, characters: list.length }; save();
  let failed = 0;
  for (const t of list) { if (!(await syncOne(t))) failed++; await sleep(700); }
  // characters that left the guild and aren't on the site any more
  const keep = new Set(list.map((t) => `${t.name}|${t.surname}|${t.region}`.toLowerCase()));
  for (const c of all('SELECT id, name, surname, region FROM crafters')) if (!keep.has(`${c.name}|${c.surname}|${c.region}`.toLowerCase())) run('DELETE FROM crafters WHERE id = ?', c.id);
  status = { state: 'ok', error: null, checked_at: new Date().toISOString(), characters: list.length, failed,
    with_professions: get('SELECT COUNT(DISTINCT crafter_id) n FROM crafter_skills WHERE secondary = 0').n };
  save();
  console.log(`[tradeskills] Read ${list.length} characters, ${status.with_professions} with professions, ${failed} without data`);
  return status;
}

// Search: recipes whose name contains the text, with everyone who knows them
function search(q, profession = null) {
  const text = String(q || '').trim();
  const where = []; const args = [];
  if (text) { where.push('r.name LIKE ?'); args.push(`%${text.replace(/[%_]/g, '')}%`); }
  if (profession) { where.push('r.profession = ?'); args.push(profession); }
  if (!where.length) return [];
  const rows = all(`SELECT r.recipe_id, r.name, r.profession, c.id AS crafter_id, c.name AS cname, c.surname, c.class_name, c.in_guild, s.skill, s.max_skill
    FROM crafter_recipes r JOIN crafters c ON c.id = r.crafter_id LEFT JOIN crafter_skills s ON s.crafter_id = c.id AND s.profession = r.profession
    WHERE ${where.join(' AND ')} ORDER BY r.name, s.skill DESC LIMIT 1500`, ...args);
  // who on the site plays each character (for a Discord name to message)
  const owners = new Map(all(`SELECT c.name, c.surname, u.display_name, u.discord_name FROM characters c JOIN users u ON u.id = c.user_id`)
    .map((o) => [`${o.name}|${o.surname || ''}`.toLowerCase(), o]));
  const byRecipe = new Map();
  for (const r of rows) {
    if (!byRecipe.has(r.recipe_id)) byRecipe.set(r.recipe_id, { recipe_id: r.recipe_id, name: r.name, profession: r.profession, crafters: [] });
    const o = owners.get(`${r.cname}|${r.surname || ''}`.toLowerCase());
    byRecipe.get(r.recipe_id).crafters.push({ name: `${r.cname}${r.surname ? ` ${r.surname}` : ''}`, class_name: r.class_name, skill: r.skill, max_skill: r.max_skill, in_guild: !!r.in_guild, player: o?.display_name || null, discord: o?.discord_name || null });
  }
  return [...byRecipe.values()].slice(0, 80);
}

// Overview: each profession with its crafters and skill
function overview() {
  const rows = all(`SELECT s.profession, s.skill, s.max_skill, s.secondary, c.name, c.surname, c.class_name,
      (SELECT COUNT(*) FROM crafter_recipes r WHERE r.crafter_id = c.id AND r.profession = s.profession) AS recipes
    FROM crafter_skills s JOIN crafters c ON c.id = s.crafter_id ORDER BY s.secondary, s.profession, s.skill DESC`);
  const out = new Map();
  for (const r of rows) {
    if (!out.has(r.profession)) out.set(r.profession, { profession: r.profession, secondary: !!r.secondary, crafters: [] });
    out.get(r.profession).crafters.push({ name: `${r.name}${r.surname ? ` ${r.surname}` : ''}`, class_name: r.class_name, skill: r.skill, max_skill: r.max_skill, recipes: r.recipes });
  }
  return [...out.values()];
}

// Reagents and what a recipe makes, from Blizzard's recipe data (fetched when first asked for, kept a week)
async function recipe(recipeId) {
  const id = Number(recipeId);
  const cached = get('SELECT * FROM recipe_details WHERE recipe_id = ?', id);
  if (cached && Date.now() - new Date(cached.fetched_at).getTime() < 7 * 864e5 && (cached.data || Date.now() - new Date(cached.fetched_at).getTime() < 6 * 3600e3)) {
    return cached.data ? JSON.parse(cached.data) : { recipe_id: id, error: cached.error };
  }
  const row = get('SELECT name, profession, href FROM crafter_recipes WHERE recipe_id = ? AND href IS NOT NULL LIMIT 1', id) || get('SELECT name, profession FROM crafter_recipes WHERE recipe_id = ? LIMIT 1', id);
  const region = getSettings().guild_region || getSettings().region || 'us';
  try {
    const d = row?.href ? await armory.getHref(region, row.href, 'Blizzard has no data for this recipe.') : await armory.data(region, `/data/wow/recipe/${id}`);
    const item = (x) => (x ? { id: x.id, name: x.name } : null);
    const crafted = d.crafted_item || d.alliance_crafted_item || d.horde_crafted_item || null;
    const out = {
      recipe_id: id, name: d.name || row?.name, profession: row?.profession || null,
      makes: crafted ? { ...item(crafted), quantity: d.crafted_quantity?.value ?? d.crafted_quantity?.minimum ?? 1 } : null,
      reagents: (d.reagents || []).map((r) => ({ ...item(r.reagent), quantity: r.quantity ?? 1 })).filter((r) => r.id),
      rank: d.rank ?? null,
    };
    run('INSERT OR REPLACE INTO recipe_details (recipe_id, data, error, fetched_at) VALUES (?,?,NULL,?)', id, JSON.stringify(out), new Date().toISOString());
    return out;
  } catch (e) {
    run('INSERT OR REPLACE INTO recipe_details (recipe_id, data, error, fetched_at) VALUES (?,NULL,?,?)', id, e.message, new Date().toISOString());
    return { recipe_id: id, error: e.status === 404 ? 'Blizzard has no reagent data for this recipe.' : e.message };
  }
}

// A member asks a crafter for a recipe. The Discord bot opens (or reuses) a private thread with just the two of them.
function request(user, recipeId, crafterName, note) {
  const { HttpError } = require('./service');
  const ch = getSettings().craft_channel_id;
  if (!ch) throw new HttpError(400, 'Crafting requests aren\'t set up yet: an admin picks a channel for them in Admin → Discord.');
  if (!user.discord_id) throw new HttpError(400, 'Sign in with Discord (or link it in your profile) so the bot can bring you into the request.');
  const r = get('SELECT cr.recipe_id, cr.name, cr.profession, c.name AS cname, c.surname FROM crafter_recipes cr JOIN crafters c ON c.id = cr.crafter_id WHERE cr.recipe_id = ? AND (c.name || CASE WHEN c.surname != \'\' THEN \' \' || c.surname ELSE \'\' END) = ? LIMIT 1', Number(recipeId), String(crafterName || ''));
  if (!r) throw new HttpError(404, 'That character doesn\'t know this recipe (any more).');
  const owner = get(`SELECT u.* FROM characters ch JOIN users u ON u.id = ch.user_id WHERE ch.name = ? AND COALESCE(ch.surname, '') = ? LIMIT 1`, r.cname, r.surname || '');
  if (!owner) throw new HttpError(400, `${crafterName} isn't on the site yet, so the bot can't reach them. Ask them in game or ask them to join the site.`);
  if (!owner.discord_id) throw new HttpError(400, `${owner.display_name} hasn't linked Discord to the site, so the bot can't reach them.`);
  if (owner.id === user.id) throw new HttpError(400, 'That\'s your own character.');
  const recent = get("SELECT id FROM craft_requests WHERE requester_id = ? AND crafter_user_id = ? AND recipe_id = ? AND created_at > strftime('%Y-%m-%dT%H:%M:%fZ','now','-10 minutes')", user.id, owner.id, r.recipe_id);
  if (recent) throw new HttpError(429, 'You already asked them for this a moment ago.');
  const id = Number(run('INSERT INTO craft_requests (requester_id, crafter_user_id, crafter_name, recipe_id, recipe_name, profession, note) VALUES (?,?,?,?,?,?,?)',
    user.id, owner.id, crafterName, r.recipe_id, r.name, r.profession, String(note || '').slice(0, 300) || null).lastInsertRowid);
  return { id, crafter_player: owner.display_name };
}
// For the bot: requests waiting to be posted, with everything it needs
// For the bot: requests waiting to be posted, with everything it needs. Each is handed out once ("posting");
// if the bot never reports back (restart mid-post), it's handed out again after 5 minutes.
function pendingRequests() {
  const ids = tx(() => {
    const rows = all("SELECT id FROM craft_requests WHERE state = 'pending' OR (state = 'posting' AND claimed_at < strftime('%Y-%m-%dT%H:%M:%fZ','now','-5 minutes')) ORDER BY id LIMIT 20");
    for (const r of rows) run("UPDATE craft_requests SET state = 'posting', claimed_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?", r.id);
    return rows.map((r) => r.id);
  });
  if (!ids.length) return [];
  return all(`SELECT q.*, a.discord_id AS requester_discord, a.display_name AS requester_name, b.discord_id AS crafter_discord, b.display_name AS crafter_player,
      s.skill, s.max_skill, t.thread_id AS existing_thread, t.channel_id AS existing_channel
    FROM craft_requests q JOIN users a ON a.id = q.requester_id JOIN users b ON b.id = q.crafter_user_id
    LEFT JOIN crafters c ON (c.name || CASE WHEN c.surname != '' THEN ' ' || c.surname ELSE '' END) = q.crafter_name
    LEFT JOIN crafter_skills s ON s.crafter_id = c.id AND s.profession = q.profession
    LEFT JOIN craft_threads t ON t.pair = (CASE WHEN a.discord_id < b.discord_id THEN a.discord_id || '|' || b.discord_id ELSE b.discord_id || '|' || a.discord_id END)
    WHERE q.id IN (${ids.map(() => '?').join(',')}) GROUP BY q.id ORDER BY q.id`, ...ids).map((q) => {
    const det = get('SELECT data FROM recipe_details WHERE recipe_id = ?', q.recipe_id)?.data;
    return { ...q, channel_id: getSettings().craft_channel_id, details: det ? JSON.parse(det) : null };
  });
}
function requestDone(id, { thread_id, channel_id, error, pair, message_id }) {
  if (thread_id && pair) run('INSERT OR REPLACE INTO craft_threads (pair, channel_id, thread_id) VALUES (?,?,?)', pair, channel_id, thread_id);
  run('UPDATE craft_requests SET state = ?, thread_id = ?, error = ?, message_id = ? WHERE id = ?', error ? 'failed' : 'open', thread_id || null, error || null, message_id || null, id);
}
const requestState = (id, userId) => get('SELECT id, state, error, thread_id FROM craft_requests WHERE id = ? AND requester_id = ?', id, userId);

// One request with both people, for showing it
function requestRow(id) {
  const q = get(`SELECT q.*, a.display_name AS requester_name, a.discord_id AS requester_discord, b.display_name AS crafter_player, b.discord_id AS crafter_discord
    FROM craft_requests q JOIN users a ON a.id = q.requester_id JOIN users b ON b.id = q.crafter_user_id WHERE q.id = ?`, id);
  if (!q) return null;
  const det = get('SELECT data FROM recipe_details WHERE recipe_id = ?', q.recipe_id)?.data;
  // requests between these two people (either way round) still open: when none are left the thread can close
  const pair_open = get(`SELECT COUNT(*) AS n FROM craft_requests WHERE state IN ('pending','posting','open')
    AND ((requester_id = ? AND crafter_user_id = ?) OR (requester_id = ? AND crafter_user_id = ?))`, q.requester_id, q.crafter_user_id, q.crafter_user_id, q.requester_id).n;
  return { ...q, details: det ? JSON.parse(det) : null, pair_open };
}
// requests changed on the website, whose Discord message the bot should redraw
const dirtyRequests = () => all("SELECT id FROM craft_requests WHERE dirty = 1 AND message_id IS NOT NULL AND thread_id IS NOT NULL").map((r) => requestRow(r.id));
const cleaned = (id) => run('UPDATE craft_requests SET dirty = 0 WHERE id = ?', id);

// The crafter marks it crafted or declines; the requester marks it received or cancels. Both done = completed.
// by: { userId } (website) or { discordId } (bot). Returns the updated request.
function act(id, by, action) {
  const { HttpError } = require('./service');
  const q = requestRow(id);
  if (!q) throw new HttpError(404, 'That request no longer exists.');
  const isCrafter = by.userId ? by.userId === q.crafter_user_id : by.discordId === q.crafter_discord;
  const isRequester = by.userId ? by.userId === q.requester_id : by.discordId === q.requester_discord;
  if (!isCrafter && !isRequester) throw new HttpError(403, 'Only the crafter or the person who asked can update this request.');
  if (!['open', 'pending', 'posting'].includes(q.state)) throw new HttpError(409, `This request is already ${q.state}.`);
  const now = new Date().toISOString();
  if (action === 'crafted') {
    if (!isCrafter) throw new HttpError(403, 'Only the crafter can mark it crafted.');
    run('UPDATE craft_requests SET crafter_done_at = COALESCE(crafter_done_at, ?) WHERE id = ?', now, id);
  } else if (action === 'received') {
    if (!isRequester) throw new HttpError(403, 'Only the person who asked can mark it received.');
    run('UPDATE craft_requests SET requester_done_at = COALESCE(requester_done_at, ?) WHERE id = ?', now, id);
  } else if (action === 'decline') {
    if (!isCrafter) throw new HttpError(403, 'Only the crafter can decline.');
    run("UPDATE craft_requests SET state = 'declined', closed_at = ? WHERE id = ?", now, id);
  } else if (action === 'cancel') {
    if (!isRequester) throw new HttpError(403, 'Only the person who asked can cancel.');
    run("UPDATE craft_requests SET state = 'cancelled', closed_at = ? WHERE id = ?", now, id);
  } else throw new HttpError(400, 'Unknown action.');
  const after = requestRow(id);
  if (after.state === 'open' && after.crafter_done_at && after.requester_done_at) run("UPDATE craft_requests SET state = 'completed', completed_at = ?, closed_at = ? WHERE id = ?", now, now, id);
  if (by.userId) run('UPDATE craft_requests SET dirty = 1 WHERE id = ?', id); // the bot redraws its message
  return requestRow(id);
}

// Open requests where one side has marked it done and the other hasn't after a day (then again two days later, 3 times at most)
function remindersDue() {
  return all(`SELECT id FROM craft_requests WHERE state = 'open' AND thread_id IS NOT NULL AND ((crafter_done_at IS NULL) != (requester_done_at IS NULL))
    AND reminders < 3 AND COALESCE(reminded_at, crafter_done_at, requester_done_at) < strftime('%Y-%m-%dT%H:%M:%fZ','now', CASE WHEN reminded_at IS NULL THEN '-1 day' ELSE '-2 days' END)`).map((r) => requestRow(r.id));
}
const reminded = (id) => run("UPDATE craft_requests SET reminded_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), reminders = reminders + 1 WHERE id = ?", id);

// The member's requests (asked by them, and asked of them)
function myRequests(userId) {
  const rows = all(`SELECT q.id FROM craft_requests q WHERE (q.requester_id = ? OR q.crafter_user_id = ?) AND q.state != 'failed' ORDER BY q.id DESC LIMIT 60`, userId, userId);
  return rows.map((r) => requestRow(r.id)).map((q) => ({
    id: q.id, recipe_id: q.recipe_id, recipe: q.recipe_name, profession: q.profession, crafter: q.crafter_name, crafter_player: q.crafter_player, requester: q.requester_name,
    note: q.note, state: q.state, created_at: q.created_at, crafter_done: !!q.crafter_done_at, requester_done: !!q.requester_done_at, completed_at: q.completed_at,
    mine_as: q.requester_id === userId ? 'requester' : 'crafter',
  }));
}

// Guild crafting stats over a period (days; 0 = all time), for reviewing contributions (e.g. for DKP)
function stats(days = 0) {
  const since = days ? new Date(Date.now() - days * 864e5).toISOString() : '0000';
  const crafters = all(`SELECT b.id AS user_id, b.display_name AS player,
      SUM(q.state = 'completed') AS completed, SUM(q.state = 'open') AS open, SUM(q.state = 'declined') AS declined, COUNT(*) AS asked,
      COUNT(DISTINCT q.requester_id) AS people_helped,
      ROUND(AVG(CASE WHEN q.state = 'completed' THEN (julianday(q.completed_at) - julianday(q.created_at)) * 24 END), 1) AS avg_hours
    FROM craft_requests q JOIN users b ON b.id = q.crafter_user_id WHERE q.created_at >= ? AND q.state != 'failed'
    GROUP BY b.id ORDER BY completed DESC, asked DESC`, since);
  const requesters = all(`SELECT a.display_name AS player, COUNT(*) AS requests, SUM(q.state = 'completed') AS completed, SUM(q.state = 'cancelled') AS cancelled
    FROM craft_requests q JOIN users a ON a.id = q.requester_id WHERE q.created_at >= ? AND q.state != 'failed' GROUP BY a.id ORDER BY requests DESC`, since);
  const recipes = all(`SELECT recipe_name AS recipe, profession, COUNT(*) AS requests, SUM(state = 'completed') AS completed
    FROM craft_requests WHERE created_at >= ? AND state != 'failed' GROUP BY recipe_id ORDER BY requests DESC LIMIT 25`, since);
  const professions = all(`SELECT COALESCE(profession, 'Other') AS profession, COUNT(*) AS requests, SUM(state = 'completed') AS completed
    FROM craft_requests WHERE created_at >= ? AND state != 'failed' GROUP BY profession ORDER BY requests DESC`, since);
  const totals = get(`SELECT COUNT(*) AS requests, SUM(state = 'completed') AS completed, SUM(state = 'open') AS open, SUM(state = 'declined') AS declined, SUM(state = 'cancelled') AS cancelled
    FROM craft_requests WHERE created_at >= ? AND state != 'failed'`, since);
  return { days, totals, crafters, requesters, recipes, professions };
}

const info = () => ({ ...status, armory_enabled: armory.enabled() });

function start() {
  const due = () => !status.checked_at || Date.now() - new Date(status.checked_at).getTime() > 24 * 3600e3;
  // after the guild roster has had a chance to load
  setTimeout(() => { if (due()) sync().catch(() => {}); }, 90e3);
  setInterval(() => { if (due()) sync().catch(() => {}); }, 3600e3);
}

module.exports = { sync, search, overview, info, start, targets, recipe, request, pendingRequests, requestDone, requestState, requestRow, act, remindersDue, reminded, myRequests, stats, dirtyRequests, cleaned };
