'use strict';
// Keeps a copy of the guild's armory roster so members can pick their characters from a list.
// Admin sets it up once by naming any guild member; it refreshes every 6 hours.
const { db, all, run, tx, getSettings, setSetting, audit } = require('./db');
const armory = require('./armory');

db.exec(`CREATE TABLE IF NOT EXISTS guild_roster (
  name TEXT NOT NULL, surname TEXT, level INTEGER, class_name TEXT, race TEXT, rank INTEGER,
  PRIMARY KEY (name, surname)
)`);

let status = { state: 'idle', error: null, checked_at: null, count: 0 };
try { status = { ...status, ...JSON.parse(getSettings().guild_roster_state || '{}') }; } catch { /* */ }
const save = () => setSetting('guild_roster_state', JSON.stringify(status));

const configured = () => !!getSettings().guild_href;

async function sync() {
  const st = getSettings();
  if (!st.guild_href || !armory.enabled()) return status;
  status = { ...status, state: 'running' }; save();
  try {
    const list = await armory.guildRoster(st.guild_href, st.guild_region || st.region || 'us');
    tx(() => {
      run('DELETE FROM guild_roster');
      for (const m of list) run('INSERT OR REPLACE INTO guild_roster (name, surname, level, class_name, race, rank) VALUES (?,?,?,?,?,?)', m.name, m.surname || '', m.level, m.class_name, m.race, m.rank);
    });
    status = { state: 'ok', error: null, checked_at: new Date().toISOString(), count: list.length };
  } catch (e) {
    status = { ...status, state: 'error', error: e.message, checked_at: new Date().toISOString() };
  }
  save();
  return status;
}

// Admin names one guild member; we find the guild from their profile and read its roster
async function setup(input, region, userId) {
  const p = armory.parseCharacterInput(input);
  if (!p.name) { const e = new Error('Type a character in the guild, e.g. Bank Meoff.'); e.status = 400; throw e; }
  const reg = p.region || region || getSettings().region || 'us';
  const g = await armory.findGuild(p.name, p.surname, reg);
  setSetting('guild_href', g.href); setSetting('guild_armory_name', g.name || ''); setSetting('guild_region', reg);
  audit(userId, 'settings.update', `Guild roster: ${g.name}`);
  return sync();
}
function clear() { setSetting('guild_href', ''); setSetting('guild_armory_name', ''); run('DELETE FROM guild_roster'); status = { state: 'idle', error: null, checked_at: null, count: 0 }; save(); }

function info() {
  const st = getSettings();
  return { configured: configured(), armory_enabled: armory.enabled(), guild: st.guild_armory_name || null, region: st.guild_region || null, ...status };
}

// Roster for the add-character picker, marking who's already on the site
function list() {
  // only characters someone owns count as taken: unowned ones (released by a removed account, or pugs) can still be picked and claimed
  const claimed = new Set(all('SELECT name, surname FROM characters WHERE user_id IS NOT NULL').map((c) => `${c.name}|${c.surname || ''}`.toLowerCase()));
  return all('SELECT * FROM guild_roster ORDER BY rank, name').map((m) => ({ ...m, surname: m.surname || null, on_site: claimed.has(`${m.name}|${m.surname || ''}`.toLowerCase()) }));
}

function start() { if (configured()) sync(); setInterval(() => { if (configured()) sync(); }, 6 * 3600e3); }

module.exports = { setup, sync, clear, info, list, start, configured };
