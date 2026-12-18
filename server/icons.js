'use strict';
// Item icons. WoWSims' database names most items' icons (served by Wowhead's image host), but not Forever's newer
// items; for those (and any item it doesn't know, like crafting reagents) the site asks Blizzard's item media.
// /api/item-icon/<id> redirects to the picture; answers are cached.
const { db, get, run, getSettings } = require('./db');
const armory = require('./armory');

db.exec(`CREATE TABLE IF NOT EXISTS item_icons (item_id INTEGER PRIMARY KEY, url TEXT, fetched_at TEXT NOT NULL)`);
const ZAM = (name) => `https://wow.zamimg.com/images/wow/icons/large/${name}.jpg`;
const FALLBACK = ZAM('inv_misc_questionmark');
const pending = new Map();

async function iconUrl(itemId) {
  const id = Number(itemId);
  if (!id) return FALLBACK;
  const named = get('SELECT icon FROM wow_items WHERE id = ?', id)?.icon;
  if (named) return ZAM(named);
  const c = get('SELECT url, fetched_at FROM item_icons WHERE item_id = ?', id);
  // keep found icons; retry "not found" after a day
  if (c && (c.url || Date.now() - new Date(c.fetched_at).getTime() < 864e5)) return c.url || FALLBACK;
  if (!armory.enabled()) return FALLBACK;
  if (pending.has(id)) return pending.get(id);
  const p = (async () => {
    let url = null;
    try {
      const m = await armory.data(getSettings().guild_region || getSettings().region || 'us', `/data/wow/media/item/${id}`);
      url = (m.assets || []).find((a) => a.key === 'icon')?.value || null;
    } catch { /* not on the armory either */ }
    run('INSERT OR REPLACE INTO item_icons (item_id, url, fetched_at) VALUES (?,?,?)', id, url, new Date().toISOString());
    pending.delete(id);
    return url || FALLBACK;
  })();
  pending.set(id, p);
  return p;
}
module.exports = { iconUrl };
