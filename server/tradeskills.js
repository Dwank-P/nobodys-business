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
CREATE TABLE IF NOT EXISTS recipe_details (
  recipe_id INTEGER PRIMARY KEY, data TEXT, error TEXT, fetched_at TEXT NOT NULL
);
`);
try { db.exec('ALTER TABLE crafter_recipes ADD COLUMN href TEXT'); } catch { /* already there */ }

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

const info = () => ({ ...status, armory_enabled: armory.enabled() });

function start() {
  const due = () => !status.checked_at || Date.now() - new Date(status.checked_at).getTime() > 24 * 3600e3;
  // after the guild roster has had a chance to load
  setTimeout(() => { if (due()) sync().catch(() => {}); }, 90e3);
  setInterval(() => { if (due()) sync().catch(() => {}); }, 3600e3);
}

module.exports = { sync, search, overview, info, start, targets, recipe };
