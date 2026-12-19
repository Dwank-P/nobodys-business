'use strict';
// WoW: Forever armory integration.
// Forever is realmless: characters are "Firstname Surname", addressed as {name}-{surname}.
// Profile API namespace: profile-forever-{region}.
const { get } = require('./db');

// Keys come from the environment, or from the site's settings (pasted on the setup page)
const setting = (k) => { try { return get('SELECT value FROM settings WHERE key = ?', k)?.value || ''; } catch { return ''; } };
const clientId = () => process.env.BLIZZARD_CLIENT_ID || setting('blizzard_client_id');
const clientSecret = () => process.env.BLIZZARD_CLIENT_SECRET || setting('blizzard_client_secret');
const keySource = () => (process.env.BLIZZARD_CLIENT_ID ? 'env' : setting('blizzard_client_id') ? 'site' : null);
const NAMESPACE_TMPL = process.env.BLIZZARD_NAMESPACE || 'profile-forever-{region}';

let tokenCache = { token: null, exp: 0 };

const enabled = () => !!(clientId() && clientSecret());
const resetToken = () => { tokenCache = { token: null, exp: 0 }; };
// Tries the keys by asking Battle.net for a token
async function testKeys(id, secret) {
  const res = await fetch('https://oauth.battle.net/token', {
    method: 'POST', headers: { Authorization: 'Basic ' + Buffer.from(`${id}:${secret}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'grant_type=client_credentials',
  });
  return res.ok;
}

function slug(name, surname) {
  const s = [name, surname].filter(Boolean).join('-');
  return s.normalize('NFC').toLowerCase().replace(/\s+/g, '-');
}

function armoryUrl(name, surname, region = 'us') {
  const r = region === 'eu' ? 'eu' : 'us';
  const locale = r === 'eu' ? 'en-gb' : 'en-us';
  return `https://worldofwarcraft.blizzard.com/${locale}/forever/${r}/armory/character/${encodeURIComponent(slug(name, surname))}`;
}

// Accepts "Name Surname", "Name-Surname", or an armory URL
function parseCharacterInput(input) {
  const raw = String(input || '').trim();
  const m = raw.match(/armory\/character\/([^/?#]+)/i);
  let parts;
  if (m) parts = decodeURIComponent(m[1]).split('-');
  else parts = raw.split(/[\s-]+/);
  parts = parts.filter(Boolean).map((p) => p.charAt(0).toUpperCase() + p.slice(1).toLowerCase());
  const regionMatch = raw.match(/\/forever\/(us|eu)\//i);
  return { name: parts[0] || '', surname: parts.slice(1).join(' '), region: regionMatch ? regionMatch[1].toLowerCase() : null };
}

async function getToken(region) {
  if (tokenCache.token && Date.now() < tokenCache.exp - 60e3) return tokenCache.token;
  const host = region === 'eu' ? 'https://eu.battle.net' : 'https://oauth.battle.net';
  const res = await fetch(`${host}/token`, {
    method: 'POST',
    headers: {
      Authorization: 'Basic ' + Buffer.from(`${clientId()}:${clientSecret()}`).toString('base64'),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
  });
  if (!res.ok) throw new Error(`Battle.net auth failed (${res.status})`);
  const j = await res.json();
  tokenCache = { token: j.access_token, exp: Date.now() + j.expires_in * 1000 };
  return tokenCache.token;
}

async function apiGet(region, pathPart) {
  const r = region === 'eu' ? 'eu' : 'us';
  const token = await getToken(r);
  const ns = NAMESPACE_TMPL.replace('{region}', r);
  const locale = r === 'eu' ? 'en_GB' : 'en_US';
  const url = `https://${r}.api.blizzard.com${pathPart}${pathPart.includes('?') ? '&' : '?'}namespace=${ns}&locale=${locale}`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (res.status === 404) { const e = new Error('Character not found on the armory. Forever characters appear from level 10, after logging out.'); e.status = 404; throw e; }
  if (!res.ok) throw new Error(`Armory request failed (${res.status})`);
  return res.json();
}

const pickName = (v) => (v && typeof v === 'object' ? (v.name ?? v.type ?? null) : v ?? null);

async function lookup(name, surname, region = 'us') {
  if (!enabled()) {
    const e = new Error('Armory lookup is not configured (set BLIZZARD_CLIENT_ID and BLIZZARD_CLIENT_SECRET).');
    e.status = 501; throw e;
  }
  const s = encodeURIComponent(slug(name, surname));
  const profile = await apiGet(region, `/profile/wow/character/${s}`);
  let avatar = null;
  try {
    const media = await apiGet(region, `/profile/wow/character/${s}/character-media`);
    const assets = media.assets || [];
    avatar = (assets.find((a) => a.key === 'avatar') || assets.find((a) => a.key === 'inset') || assets[0] || {}).value || media.avatar_url || null;
  } catch { /* media optional */ }

  const className = pickName(profile.character_class);
  const cls = className ? get('SELECT id FROM classes WHERE name = ? COLLATE NOCASE', className) : null;
  const specName = pickName(profile.active_spec);
  let specId = null;
  if (cls && specName) {
    const sp = get('SELECT id FROM specs WHERE class_id = ? AND name LIKE ?', cls.id, `${specName}%`);
    specId = sp ? sp.id : null;
  }
  return {
    name: profile.name || name,
    surname: profile.surname || surname,
    region,
    class_name: className,
    class_id: cls ? cls.id : null,
    spec_name: specName,
    spec_id: specId,
    level: profile.level ?? null,
    race: pickName(profile.race),
    faction: pickName(profile.faction),
    gender: pickName(profile.gender),
    guild: pickName(profile.guild),
    item_level: profile.equipped_item_level ?? profile.average_item_level ?? null,
    avatar_url: avatar,
    armory_url: armoryUrl(profile.name || name, profile.surname || surname, region),
  };
}

// Equipped items, for sending a character's gear to the sim
async function equipment(name, surname, region = 'us') {
  if (!enabled()) { const e = new Error('Armory lookups are not set up on this server (Blizzard API keys).'); e.status = 501; throw e; }
  const j = await apiGet(region, `/profile/wow/character/${encodeURIComponent(slug(name, surname))}/equipment`);
  return j.equipped_items || [];
}

// ---------- Guild roster ----------
// Forever has no realms, so rather than guessing the guild's address we follow the guild link that
// Blizzard puts in any member's character profile, and read that guild's /roster.
const BLIZZ_CLASS = { 1: 'Warrior', 2: 'Paladin', 3: 'Hunter', 4: 'Rogue', 5: 'Priest', 7: 'Shaman', 8: 'Mage', 9: 'Warlock', 11: 'Druid' };

async function getHref(region, href, notFound = 'The armory has no roster for that guild yet.') {
  const r = region === 'eu' ? 'eu' : 'us';
  const token = await getToken(r);
  const u = new URL(href);
  if (!/(^|\.)api\.blizzard\.com$/.test(u.hostname)) throw new Error('Unexpected guild address from the armory.');
  if (!u.searchParams.get('namespace')) u.searchParams.set('namespace', NAMESPACE_TMPL.replace('{region}', r));
  u.searchParams.set('locale', r === 'eu' ? 'en_GB' : 'en_US');
  const res = await fetch(u, { headers: { Authorization: `Bearer ${token}` } });
  if (res.status === 404) { const e = new Error(notFound); e.status = 404; throw e; }
  if (!res.ok) throw new Error(`Armory request failed (${res.status})`);
  return res.json();
}

// Game data (recipes, items…) for Forever: the namespace comes from the links the armory itself gives out
// (e.g. static-1.60.1_70399-forever-us), so it always matches the current game version.
let staticNs = null;
const rememberNamespace = (href) => { const m = String(href || '').match(/namespace=(static-[^&]*forever[^&]*)/); if (m) staticNs = m[1]; };
async function data(region, pathPart) {
  const r = region === 'eu' ? 'eu' : 'us';
  const ns = staticNs ? staticNs.replace(/-(us|eu)$/, `-${r}`) : `static-forever-${r}`;
  return getHref(r, `https://${r}.api.blizzard.com${pathPart}?namespace=${ns}`, 'Blizzard has no data for that.');
}

// Finds the guild of one of its members: returns { name, href }
async function findGuild(name, surname, region = 'us') {
  if (!enabled()) { const e = new Error('Armory lookups are not set up on this server (Blizzard API keys).'); e.status = 501; throw e; }
  const profile = await apiGet(region, `/profile/wow/character/${encodeURIComponent(slug(name, surname))}`);
  const g = profile.guild;
  if (!g) { const e = new Error(`${profile.name || name} isn't in a guild on the armory. The armory updates after the character logs out.`); e.status = 404; throw e; }
  const href = g.key?.href || null;
  if (!href) throw new Error('The armory did not give a link to the guild.');
  return { name: pickName(g), href: href.split('?')[0] };
}

// Reads the roster: [{ name, surname, level, class_name, race, rank }]
async function guildRoster(href, region = 'us') {
  const j = await getHref(region, `${href.replace(/\/$/, '')}/roster`);
  return (j.members || []).map((m) => {
    const c = m.character || {};
    // Forever names are "First Surname"; use the profile link's slug when no surname field is given
    let first = c.name || ''; let sur = c.surname || '';
    if (!sur) {
      const sl = String(c.key?.href || '').match(/\/character\/(?:[^/]+\/)?([^/?]+)/)?.[1];
      const parts = sl ? decodeURIComponent(sl).split('-') : [];
      if (parts.length > 1 && parts[0].toLowerCase() === first.toLowerCase()) sur = parts.slice(1).map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join(' ');
    }
    return {
      name: first, surname: sur || null, level: c.level ?? null,
      class_name: BLIZZ_CLASS[c.playable_class?.id] || pickName(c.playable_class) || null,
      race: pickName(c.playable_race), rank: m.rank ?? null,
    };
  }).filter((m) => m.name);
}

// Talents as the armory reports them (classic-style specializations)
async function talents(name, surname, region = 'us') {
  if (!enabled()) { const e = new Error('Armory lookups are not set up on this server (Blizzard API keys).'); e.status = 501; throw e; }
  return apiGet(region, `/profile/wow/character/${encodeURIComponent(slug(name, surname))}/specializations`);
}

// Any profile path, raw (the AI access connector uses this to see what the armory offers)
const raw = (region, p) => apiGet(region === 'eu' ? 'eu' : 'us', p);

module.exports = {
  keySource, testKeys, resetToken, enabled, lookup, equipment, talents, raw, data, rememberNamespace, getHref, armoryUrl, parseCharacterInput, slug, findGuild, guildRoster };
