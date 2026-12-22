'use strict';
// Discord nicknames from main characters (Admin → Discord → "Change their server nickname"). A member's nickname is
// set whenever their main changes (on the site, with /character add, or from the welcome DM), when someone already on
// the site joins the server, and for everyone at once from the admin page.
const { all, get, getSettings } = require('./db');

const enabled = () => getSettings().welcome_rename === '1';
function mainName(userId) {
  const c = get('SELECT name, surname FROM characters WHERE user_id = ? ORDER BY is_main DESC, id LIMIT 1', userId);
  return c ? `${c.name}${c.surname ? ` ${c.surname}` : ''}`.slice(0, 32) : null;
}
// one member; resolves { ok, reason }
async function sync(userId) {
  if (!enabled()) return { ok: false, reason: 'off' };
  const u = get('SELECT id, discord_id FROM users WHERE id = ?', userId);
  const nick = u && u.discord_id ? mainName(u.id) : null;
  if (!nick) return { ok: false, reason: 'no main' };
  return require('./discord').rename(u.discord_id, nick);
}
// fire and forget, after a change
function soon(userId) { if (enabled() && userId) sync(userId).catch(() => {}); }
// everyone linked to Discord with a main
async function syncAll() {
  const out = { renamed: 0, unchanged: 0, not_in_server: 0, failed: [] };
  for (const u of all("SELECT u.id, u.display_name FROM users u WHERE u.discord_id IS NOT NULL AND EXISTS (SELECT 1 FROM characters c WHERE c.user_id = u.id)")) {
    const r = await sync(u.id).catch((e) => ({ ok: false, reason: e.message }));
    if (r.ok && r.changed) out.renamed++;
    else if (r.ok) out.unchanged++;
    else if (r.reason === 'not in server') out.not_in_server++;
    else out.failed.push({ name: u.display_name, reason: r.reason });
    await new Promise((res) => setTimeout(res, 250)); // gently: Discord rate-limits member edits
  }
  return out;
}

module.exports = { enabled, mainName, sync, soon, syncAll };
