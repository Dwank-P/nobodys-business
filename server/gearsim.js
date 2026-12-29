'use strict';
// Raid gear sims: "who in this raid does this item help, and by how much?"
//
// For each player whose spec has the item on a BiS list, the site sims them twice on its own WoWSims server:
// their current armory gear and talents, then the same with the item swapped in. Both runs use the same random
// seed, so the difference is the item and not luck. Each spec starts from a request captured from WoWSims' own sim
// page (server/sim-defaults: rotation, buffs, consumables, encounter), with the player's gear and talents put in.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { all, get, DATA_DIR } = require('./db');
const { loadRoot } = require('./gearsim-proto');
const sims = require('./sims');
const armory = require('./armory');
const { gearFromArmory, talentTrees, talentsString } = require('./simlink');

const DEFAULTS_DIR = path.join(__dirname, 'sim-defaults');
const DB_FILE = path.join(DATA_DIR, 'wowsims-db.json');
const ITERATIONS = 3000;
const CONCURRENCY = 2;

// ---------- proto + base requests ----------
// The message definitions must match the sim server that's running, which updates itself. So the .proto files
// for its release are downloaded once per version (into the data volume); the copy shipped with the site is the
// fallback when GitHub can't be reached.
let protoRoot = null; let protoTag = null;
async function root() {
  const tag = sims.info().version || null;
  if (protoRoot && protoTag === tag) return protoRoot;
  let dir = path.join(DEFAULTS_DIR, 'proto');
  if (tag) {
    const cache = path.join(DATA_DIR, 'sim-proto', tag.replace(/[^\w.-]/g, '_'));
    const files = fs.readdirSync(path.join(DEFAULTS_DIR, 'proto')).filter((f) => f.endsWith('.proto'));
    try {
      if (!files.every((f) => fs.existsSync(path.join(cache, f)))) {
        fs.mkdirSync(cache, { recursive: true });
        for (const f of files) {
          const res = await fetch(`https://raw.githubusercontent.com/wowsims/forever/${encodeURIComponent(tag)}/proto/${f}`, { signal: AbortSignal.timeout(20e3) });
          if (!res.ok) throw new Error(`${f}: HTTP ${res.status}`);
          fs.writeFileSync(path.join(cache, f), await res.text());
        }
      }
      dir = cache;
    } catch (e) { console.warn(`[gearsim] Using the bundled sim definitions (${e.message})`); }
  }
  try { protoRoot = loadRoot(dir); } catch (e) { console.warn('[gearsim]', e.message); protoRoot = loadRoot(path.join(DEFAULTS_DIR, 'proto')); }
  protoTag = tag;
  return protoRoot;
}
const index = () => JSON.parse(fs.readFileSync(path.join(DEFAULTS_DIR, 'index.json'), 'utf8'));
const baseCache = new Map();
function baseFor(className, specName) {
  const hit = index().specs[`${className}|${specName}`];
  if (!hit) return null;
  if (!baseCache.has(hit.file)) baseCache.set(hit.file, JSON.parse(fs.readFileSync(path.join(DEFAULTS_DIR, hit.file), 'utf8')));
  const req = baseCache.get(hit.file);
  if (!req.rotationItems) {
    const rot = req.raid?.parties?.[0]?.players?.[0]?.rotation || {};
    Object.defineProperty(req, 'rotationItems', { value: [...new Set([...JSON.stringify(rot).matchAll(/"itemId":\s*"?(\d+)/g)].map((m) => Number(m[1])))], enumerable: false });
  }
  return { req, preset: hit.preset, page: hit.page, rotationItems: req.rotationItems };
}
const simmable = (className, specName) => !!index().specs[`${className}|${specName}`];

// ---------- item database (WoWSims db.json, saved by the game-data sync) ----------
let db = null; let dbMtime = 0;
function itemDb() {
  const st = fs.statSync(DB_FILE, { throwIfNoEntry: false });
  if (!st) { const e = new Error('The WoWSims item database has not downloaded yet. Try again in a minute.'); e.status = 503; throw e; }
  if (!db || st.mtimeMs !== dbMtime) {
    const d = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    db = {
      items: new Map(d.items.map((i) => [i.id, i])),
      enchants: new Map(d.enchants.map((e) => [e.effectId, e])),
      randProp: d.itemEffectRandPropPoints || [],
    };
    dbMtime = st.mtimeMs;
  }
  return db;
}

// ---------- slots ----------
// equipment index (ItemSlot) the item can go in; rings, trinkets and one-handers can go in two
function slotsFor(item, equip) {
  switch (item.type) {
    case 1: return [0]; case 2: return [1]; case 3: return [2]; case 4: return [3]; case 5: return [4];
    case 6: return [5]; case 7: return [6]; case 8: return [7]; case 9: return [8]; case 10: return [9];
    case 11: return [10, 11]; case 12: return [12, 13]; case 14: return [16];
    case 13: {
      if (item.handType === 4) return [14]; // two-hander replaces both hands
      if (item.handType === 3) return [15]; // off hand only
      if (item.handType === 1) return [14];
      // one-hander: main hand, or off hand too when they already wield something there that's a weapon
      const oh = equip[15]?.id && db.items.get(equip[15].id);
      return oh && oh.type === 13 && oh.handType !== 3 ? [14, 15] : [14];
    }
    default: return [];
  }
}
function swapped(equip, slot, item) {
  const out = equip.map((x) => ({ ...x }));
  // keep the enchant of what it replaces (as the player would move it over)
  out[slot] = { id: item.id, enchant: equip[slot]?.enchant || 0 };
  if (slot === 14 && item.handType === 4) out[15] = { id: 0 };
  if (slot === 15) {
    const mh = out[14]?.id && db.items.get(out[14].id);
    if (mh && mh.handType === 4) out[14] = { id: 0 }; // can't keep a two-hander with an off hand
  }
  return out;
}

// ---------- one sim ----------
function buildRequest(base, { equip, talents, race }, seed) {
  const r = JSON.parse(JSON.stringify(base.req));
  const p = r.raid.parties[0].players[0];
  p.equipment = { items: equip.map((i) => (i?.id ? { id: i.id, enchant: i.enchant || 0 } : {})) };
  if (talents) p.talentsString = talents;
  if (race) p.race = race;
  const used = equip.filter((i) => i?.id);
  // the rotation can name items the player isn't wearing (e.g. "use Manual Crowd Pummeler if equipped");
  // the sim needs their data too, or it refuses the whole request
  const itemIds = [...new Set([...used.map((i) => i.id), ...base.rotationItems])].filter((id) => db.items.has(id));
  const ilvls = new Set(itemIds.map((id) => db.items.get(id)?.scalingOptions?.['0']?.ilvl).filter(Boolean));
  p.database = {
    ...(p.database || {}),
    items: itemIds.map((id) => db.items.get(id)),
    enchants: [...new Set(used.map((i) => i.enchant).filter(Boolean))].map((e) => db.enchants.get(e)).filter(Boolean),
    itemEffectRandPropPoints: db.randProp.filter((x) => ilvls.has(x.ilvl)),
  };
  r.simOptions = { iterations: ITERATIONS, randomSeed: String(seed) };
  return r;
}
async function runSim(reqObj) {
  const R = await root();
  const Req = R.lookupType('proto.RaidSimRequest'); const Res = R.lookupType('proto.RaidSimResult');
  const info = sims.info();
  if (info.state !== 'running') { const e = new Error('The built-in sim server is not running. An admin can start it under Admin → Settings → Sims.'); e.status = 503; throw e; }
  const body = Req.encode(Req.fromObject(reqObj)).finish();
  const res = await fetch(`http://127.0.0.1:${info.port}/raidSim`, { method: 'POST', body, headers: { 'Content-Type': 'application/x-protobuf' }, signal: AbortSignal.timeout(120e3) });
  if (!res.ok) throw new Error(`Sim server answered ${res.status}`);
  const out = Res.toObject(Res.decode(new Uint8Array(await res.arrayBuffer())), { enums: String, longs: String });
  if (out.error) throw new Error(String(out.error.message || out.error).split('\n')[0]);
  const pl = out.raidMetrics?.parties?.[0]?.players?.[0];
  return { dps: pl?.dps?.avg || 0, tps: pl?.threat?.avg || 0, hps: pl?.hps?.avg || 0, dtps: pl?.dtps?.avg || 0 };
}

// ---------- players ----------
const RACES = { human: 'RaceHuman', dwarf: 'RaceDwarf', 'night elf': 'RaceNightElf', nightelf: 'RaceNightElf', gnome: 'RaceGnome', orc: 'RaceOrc', undead: 'RaceUndead', tauren: 'RaceTauren', troll: 'RaceTroll' };
const playerCache = new Map(); // character id -> { at, data }
// specId: the spec being simmed; the sim uses their best gear seen for it (see gearscore.js), not just what they wear now
async function playerSetup(c, specId = c.main_spec_id) {
  const key = `${c.id}:${specId || 0}`;
  const hit = playerCache.get(key);
  if (hit && Date.now() - hit.at < 15 * 60e3) return hit.data;
  const gs = require('./gearscore');
  const wearing = await gs.fetchEquipment(c);
  const best = specId ? gs.bestEquipped(c.id, specId) : [];
  const equip = gearFromArmory(best.length ? best : wearing);
  if (!equip.some((i) => i.id)) { const e = new Error('No gear on the armory (log out in game so it updates).'); e.status = 404; throw e; }
  let talents = '';
  try { talents = talentsString(await talentTrees(c.class_name), await armory.talents(c.name, c.surname, c.region)).string; } catch { /* sim with the build's talents */ }
  const data = { equip, talents, race: RACES[String(c.race || '').toLowerCase()] || null };
  playerCache.set(key, { at: Date.now(), data });
  return data;
}

// ---------- jobs ----------
const jobs = new Map(); // id -> job
const queue = []; let running = 0;
function pump() {
  while (running < CONCURRENCY && queue.length) {
    const task = queue.shift(); running++;
    task().finally(() => { running--; pump(); });
  }
}
const enqueue = (fn) => new Promise((resolve, reject) => { queue.push(() => fn().then(resolve, reject)); pump(); });

// Who to sim: rostered players (or everyone signed up if there's no roster yet) whose spec has the item on a BiS list
function candidates(raidId, itemId) {
  const svc = require('./service');
  const raid = svc.getRaid(raidId);
  const active = raid.signups.filter((s) => s.status !== 'absent');
  const pool = active.some((s) => s.roster_state === 'roster') ? active.filter((s) => s.roster_state === 'roster') : active;
  const onList = new Set(all('SELECT DISTINCT spec_id FROM bis_ranks WHERE item_id = ?', itemId).map((r) => r.spec_id));
  const seen = new Set();
  return pool.filter((s) => (s.play_spec_id ?? s.spec_id) && onList.has((s.play_spec_id ?? s.spec_id)) && !seen.has(s.character_id) && seen.add(s.character_id))
    .map((s) => ({ signup: s, rank: get('SELECT MIN(tier) AS t FROM bis_ranks WHERE item_id = ? AND spec_id = ?', itemId, (s.play_spec_id ?? s.spec_id))?.t ?? null }));
}

function start(raidId, itemId) {
  itemDb();
  const item = db.items.get(itemId);
  if (!item) { const e = new Error('That item is not in the WoWSims item database.'); e.status = 404; throw e; }
  const list = candidates(raidId, itemId);
  const id = crypto.randomBytes(8).toString('hex');
  const seed = Math.floor(Math.random() * 2 ** 31);
  const job = {
    id, raid_id: raidId, item: { id: item.id, name: item.name, quality: item.quality, icon: item.icon },
    started_at: new Date().toISOString(), done: false,
    results: list.map(({ signup: s, rank }) => ({
      character_id: s.character_id, name: s.full_name, class_name: s.class_name, class_color: s.class_color, spec_name: s.spec_name, role: s.role, bis_rank: rank,
      state: 'queued',
    })),
  };
  jobs.set(id, job);
  // forget old jobs after an hour
  for (const [k, j] of jobs) if (Date.now() - new Date(j.started_at).getTime() > 3600e3) jobs.delete(k);

  const tasks = list.map(({ signup: s }, i) => enqueue(async () => {
    const r = job.results[i];
    try {
      r.state = 'running';
      const base = baseFor(s.class_name, s.spec_name);
      if (!base) { r.state = 'skipped'; r.note = `WoWSims has no simulator for ${s.spec_name} ${s.class_name} yet (it's a gear planner only).`; return; }
      const c = get('SELECT ch.*, cl.name AS class_name FROM characters ch LEFT JOIN classes cl ON cl.id = ch.class_id WHERE ch.id = ?', s.character_id);
      const setup = await playerSetup(c, (s.play_spec_id ?? s.spec_id));
      if (setup.equip.some((x) => x.id === item.id)) { r.state = 'done'; r.note = 'Already wearing it.'; r.already = true; return; }
      const slots = slotsFor(item, setup.equip);
      if (!slots.length) { r.state = 'skipped'; r.note = 'This item has no gear slot the sim can use.'; return; }
      const before = await runSim(buildRequest(base, setup, seed));
      let best = null;
      for (const slot of slots) {
        const after = await runSim(buildRequest(base, { ...setup, equip: swapped(setup.equip, slot, item) }, seed));
        if (!best || after.dps + after.tps * (s.role === 'tank' ? 1 : 0) > best.after.dps + best.after.tps * (s.role === 'tank' ? 1 : 0)) best = { slot, after };
      }
      const replaced = setup.equip[best.slot]?.id ? db.items.get(setup.equip[best.slot].id) : null;
      Object.assign(r, {
        state: 'done', preset: base.preset, talents_from_armory: !!setup.talents,
        replaces: replaced ? { id: replaced.id, name: replaced.name, quality: replaced.quality } : null,
        before, after: best.after,
        dps_gain: best.after.dps - before.dps, dps_pct: before.dps ? ((best.after.dps / before.dps) - 1) * 100 : 0,
        tps_gain: best.after.tps - before.tps, tps_pct: before.tps ? ((best.after.tps / before.tps) - 1) * 100 : 0,
      });
    } catch (e) {
      r.state = 'error'; r.note = e.message;
    }
  }));
  Promise.allSettled(tasks).then(() => { job.done = true; job.finished_at = new Date().toISOString(); });
  return job;
}
const getJob = (id) => jobs.get(id) || null;

module.exports = { start, getJob, simmable, candidates, slotsFor, buildRequest, runSim, baseFor, itemDb, playerSetup, swapped };
