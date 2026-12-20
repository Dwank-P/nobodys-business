// Companion addon support:
//  1. prepare(raidId): sims every boss drop of the raid's instance for each player whose spec has it on a BiS list,
//     and stores the results (a background job with progress).
//  2. exportString(raidId): the raid, its roster and those results packed into a short string the addon imports.
//
// String format "!NB1!<data>":
//  - payload: bytes of unsigned LEB128 varints and length-prefixed UTF-8 strings (layout in buildPayload)
//    followed by its Adler-32 (4 bytes, big-endian)
//  - compressed with raw DEFLATE (level 9), which the addon inflates with LibDeflate
//  - written with 91 printable characters (no "|", which WoW treats as an escape, and no " or \):
//    every 13 bits become 2 characters (91² = 8281 ≥ 8192), so 6.5 bits per character against base64's 6
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { all, get, run, db } = require('./db');
const gearsim = require('./gearsim');

db.exec(`CREATE TABLE IF NOT EXISTS addon_upgrades (
  raid_id INTEGER NOT NULL REFERENCES raids(id) ON DELETE CASCADE,
  item_id INTEGER NOT NULL,
  character_id INTEGER NOT NULL,
  bis_rank INTEGER,
  metric TEXT,          -- 'dps' or 'tps' (tanks); null when not simmed (healers, no simulator, errors)
  pct REAL,             -- % change of the metric
  gain REAL,            -- change in dps (or tps)
  already INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  computed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (raid_id, item_id, character_id)
)`);

const ALPHABET = (() => {
  let s = '';
  for (let c = 33; c <= 126; c++) if (c !== 124 && c !== 34 && c !== 92) s += String.fromCharCode(c);
  return s; // 91 characters
})();
const PREFIX = '!NB1!';
// WoW class ids (GetClassInfo), so the addon gets class colours and icons from the game
const CLASS_ID = { warrior: 1, paladin: 2, hunter: 3, rogue: 4, priest: 5, shaman: 7, mage: 8, warlock: 9, druid: 11 };
const ROLE = { tank: 0, healer: 1, melee: 2, ranged: 3 };
const STATUS = { signed: 0, tentative: 1, late: 2 };

// ---------- the drops of a raid ----------
function raidItems(raid) {
  return all(`SELECT DISTINCT d.item_id, b.id AS boss_id, b.name AS boss, b.sort
    FROM bosses b JOIN item_drops d ON d.npc_id = b.npc_id JOIN wow_items i ON i.id = d.item_id
    WHERE b.instance_id = ? AND b.npc_id IS NOT NULL AND COALESCE(i.quality, 0) >= 3
    ORDER BY b.sort, b.id, d.item_id`, raid.instance_id);
}
// Everyone coming (roster if there is one, otherwise everyone signed up), never the absent
function pool(raid) {
  const active = raid.signups.filter((s) => s.status !== 'absent');
  return active.some((s) => s.roster_state === 'roster') ? active.filter((s) => s.roster_state === 'roster') : active;
}

// ---------- 1. prepare: sim the raid's loot for its players ----------
const jobs = new Map(); // raid id -> job
const CONCURRENCY = 2;

function status(raidId) {
  const j = jobs.get(raidId);
  const last = get('SELECT MAX(computed_at) AS at, COUNT(*) AS n FROM addon_upgrades WHERE raid_id = ?', raidId);
  return {
    running: !!(j && !j.done), total: j?.total || 0, done: j?.finished || 0, errors: j?.errors || 0,
    started_at: j?.started_at || null, prepared_at: last?.at || null, results: last?.n || 0, error: j?.error || null,
  };
}

function prepare(raidId) {
  const svc = require('./service');
  if (jobs.get(raidId) && !jobs.get(raidId).done) return status(raidId);
  if (require('./sims').mode() !== 'builtin') { const e = new Error('Upgrade sims need the built-in sim server (Admin → Settings → Sims).'); e.status = 400; throw e; }
  const raid = svc.getRaid(raidId);
  const items = raidItems(raid);
  if (!items.length) { const e = new Error('No loot is linked to this raid\'s bosses yet.'); e.status = 400; throw e; }
  const people = pool(raid);
  const itemDb = gearsim.itemDb();
  // pairs to sim: item × player whose spec has it on a BiS list (either source)
  const ranks = new Map(all(`SELECT item_id || ':' || spec_id AS k, MIN(tier) AS t FROM bis_ranks GROUP BY item_id, spec_id`).map((r) => [r.k, r.t]));
  const pairs = [];
  const seenItem = new Set();
  for (const it of items) {
    if (seenItem.has(it.item_id)) continue; seenItem.add(it.item_id);
    const seenChar = new Set();
    for (const s of people) {
      if (!s.spec_id || seenChar.has(s.character_id)) continue;
      const rank = ranks.get(`${it.item_id}:${s.spec_id}`);
      if (rank == null) continue;
      seenChar.add(s.character_id);
      pairs.push({ item: itemDb.items.get(it.item_id), item_id: it.item_id, s, rank });
    }
  }
  const job = { total: pairs.length, finished: 0, errors: 0, done: false, started_at: new Date().toISOString() };
  jobs.set(raidId, job);
  run('DELETE FROM addon_upgrades WHERE raid_id = ?', raidId);
  const save = (p, r) => run(`INSERT OR REPLACE INTO addon_upgrades (raid_id, item_id, character_id, bis_rank, metric, pct, gain, already, note) VALUES (?,?,?,?,?,?,?,?,?)`,
    raidId, p.item_id, p.s.character_id, p.rank, r.metric || null, r.pct ?? null, r.gain ?? null, r.already ? 1 : 0, r.note || null);

  // each player's gear and baseline are simmed once and shared by all their items (same seed throughout)
  const seed = Math.floor(Math.random() * 2 ** 31);
  const setups = new Map();
  const setupFor = (s) => {
    if (!setups.has(s.character_id)) {
      setups.set(s.character_id, (async () => {
        const base = gearsim.baseFor(s.class_name, s.spec_name);
        if (!base) return { skip: `No simulator for ${s.spec_name} ${s.class_name} (BiS rank only).` };
        const c = get('SELECT ch.*, cl.name AS class_name FROM characters ch LEFT JOIN classes cl ON cl.id = ch.class_id WHERE ch.id = ?', s.character_id);
        const setup = await gearsim.playerSetup(c);
        const before = await gearsim.runSim(gearsim.buildRequest(base, setup, seed));
        return { base, setup, before };
      })());
    }
    return setups.get(s.character_id);
  };
  const one = async (p) => {
    const tank = p.s.role === 'tank';
    try {
      if (!p.item) return save(p, { note: 'Not in the sim\'s item data.' });
      const pl = await setupFor(p.s);
      if (pl.skip) return save(p, { note: pl.skip });
      if (pl.setup.equip.some((x) => x.id === p.item_id)) return save(p, { already: true, note: 'Already wearing it.' });
      const slots = gearsim.slotsFor(p.item, pl.setup.equip);
      if (!slots.length) return save(p, { note: 'No slot the sim can use.' });
      let best = null;
      for (const slot of slots) {
        const after = await gearsim.runSim(gearsim.buildRequest(pl.base, { ...pl.setup, equip: gearsim.swapped(pl.setup.equip, slot, p.item) }, seed));
        const v = tank ? after.tps : after.dps;
        if (!best || v > best.v) best = { v, after };
      }
      const b = tank ? pl.before.tps : pl.before.dps;
      save(p, { metric: tank ? 'tps' : 'dps', gain: best.v - b, pct: b ? ((best.v / b) - 1) * 100 : 0 });
    } catch (e) {
      job.errors++;
      save(p, { note: e.message.slice(0, 200) });
    } finally { job.finished++; }
  };
  (async () => {
    let i = 0;
    const worker = async () => { while (i < pairs.length) await one(pairs[i++]); };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, pairs.length || 1) }, worker));
  })().catch((e) => { job.error = e.message; }).finally(() => { job.done = true; job.finished_at = new Date().toISOString(); });
  return status(raidId);
}

// ---------- 2. export string ----------
class Writer {
  constructor() { this.parts = []; this.strings = new Map(); this.table = []; }
  byte(n) { this.parts.push(Buffer.from([n & 255])); }
  uint(n) { // LEB128
    n = Math.max(0, Math.floor(Number(n) || 0));
    const out = [];
    do { let b = n % 128; n = Math.floor(n / 128); if (n > 0) b |= 128; out.push(b); } while (n > 0);
    this.parts.push(Buffer.from(out));
  }
  int(n) { n = Math.round(Number(n) || 0); this.uint(n >= 0 ? n * 2 : -n * 2 - 1); } // zigzag
  str(s) { const b = Buffer.from(String(s ?? ''), 'utf8'); this.uint(b.length); this.parts.push(b); }
  // strings used more than once are written once into a table and referenced by number
  ref(s) {
    s = String(s ?? '');
    if (!this.strings.has(s)) { this.strings.set(s, this.table.length); this.table.push(s); }
    return this.strings.get(s);
  }
  buffer() { return Buffer.concat(this.parts); }
}

function adler32(buf) {
  let a = 1, b = 0;
  for (let i = 0; i < buf.length; i++) { a = (a + buf[i]) % 65521; b = (b + a) % 65521; }
  return ((b * 65536) + a) >>> 0;
}

function encode91(buf) {
  let out = ''; let acc = 0; let bits = 0;
  for (let i = 0; i < buf.length; i++) {
    acc += buf[i] * 2 ** bits; bits += 8; // little-endian bit stream
    while (bits >= 13) {
      const v = acc % 8192; acc = Math.floor(acc / 8192); bits -= 13;
      out += ALPHABET[v % 91] + ALPHABET[Math.floor(v / 91)];
    }
  }
  if (bits > 0) out += bits <= 6 ? ALPHABET[acc] : ALPHABET[acc % 91] + ALPHABET[Math.floor(acc / 91)];
  return out;
}
function decode91(str) { // used by tests and to check our own output
  const idx = new Map([...ALPHABET].map((c, i) => [c, i]));
  const out = []; let acc = 0; let bits = 0;
  for (let i = 0; i < str.length; i += 2) {
    const a = idx.get(str[i]);
    if (a === undefined) throw new Error('bad character');
    if (i + 1 >= str.length) { acc += a * 2 ** bits; bits += 6; }
    else { acc += (a + idx.get(str[i + 1]) * 91) * 2 ** bits; bits += 13; }
    while (bits >= 8) { out.push(acc % 256); acc = Math.floor(acc / 256); bits -= 8; }
  }
  return Buffer.from(out);
}

function buildPayload(raidId) {
  const svc = require('./service');
  const raid = svc.getRaid(raidId);
  const G = Math.ceil(raid.size / 5);
  const people = raid.signups.filter((s) => s.status !== 'absent');
  const pIndex = new Map(people.map((s, i) => [s.character_id, i]));
  const items = raidItems(raid);
  const bosses = [...new Map(items.map((i) => [i.boss_id, i.boss])).entries()];
  const bossIndex = new Map(bosses.map(([id], i) => [id, i]));
  const ups = all('SELECT * FROM addon_upgrades WHERE raid_id = ? ORDER BY item_id', raidId).filter((u) => pIndex.has(u.character_id));
  const byItem = new Map();
  for (const u of ups) { if (!byItem.has(u.item_id)) byItem.set(u.item_id, []); byItem.get(u.item_id).push(u); }
  const itemBoss = new Map(); for (const i of items) if (!itemBoss.has(i.item_id)) itemBoss.set(i.item_id, i.boss_id);

  const w = new Writer();
  const body = new Writer(); body.strings = w.strings; body.table = w.table;
  // header
  body.uint(Math.floor(Date.now() / 1000));
  body.uint(raid.id);
  body.uint(w.ref(raid.title)); body.uint(w.ref(raid.instance_name || ''));
  body.uint(Math.floor(new Date(raid.starts_at).getTime() / 1000));
  body.uint(raid.size); body.uint(raid.team_count || 1); body.uint(G);
  // players: name, surname, class, role, spec, group (0 = none), flags
  body.uint(people.length);
  for (const s of people) {
    body.uint(w.ref(s.name)); body.uint(w.ref(s.surname || ''));
    body.byte(CLASS_ID[String(s.class_name || '').toLowerCase()] || 0);
    body.uint(w.ref(s.spec_name || ''));
    body.uint(s.group_no || 0);
    const flags = (ROLE[s.role] ?? 3) // bits 0-1
      | ((STATUS[s.status] ?? 0) << 2) // bits 2-3
      | (s.roster_state === 'roster' ? 16 : s.roster_state === 'bench' ? 32 : 0)
      | (s.lead_role === 'leader' ? 64 : s.lead_role === 'assist' ? 128 : 0);
    body.byte(flags);
  }
  // bosses
  body.uint(bosses.length); for (const [, name] of bosses) body.uint(w.ref(name));
  // items with results, ids ascending as differences from the previous id
  const ids = [...byItem.keys()].sort((a, b) => a - b);
  body.uint(ids.length);
  let prev = 0;
  for (const id of ids) {
    body.uint(id - prev); prev = id;
    body.uint(bossIndex.has(itemBoss.get(id)) ? bossIndex.get(itemBoss.get(id)) + 1 : 0);
    body.uint(byItem.get(id).length);
  }
  // results in item order, one column at a time (similar values sit together, so they compress far better):
  // player; flags (bit 0 simmed, bit 1 tank metric, bit 2 already wearing); BiS rank (0 none);
  // then for simmed ones only: % change in tenths, and the dps/tps change
  const rows = ids.flatMap((id) => byItem.get(id));
  for (const u of rows) body.uint(pIndex.get(u.character_id));
  for (const u of rows) body.byte((u.metric ? 1 : 0) | (u.metric === 'tps' ? 2 : 0) | (u.already ? 4 : 0));
  for (const u of rows) body.uint(u.bis_rank ?? 0);
  for (const u of rows) if (u.metric) body.int(Math.round((u.pct || 0) * 10));
  for (const u of rows) if (u.metric) body.int(Math.round(u.gain || 0));
  // string table first, then the body
  w.byte(1); // payload version
  w.uint(w.table.length); for (const s of w.table) w.str(s);
  w.parts.push(body.buffer());
  const payload = w.buffer();
  const sum = Buffer.alloc(4); sum.writeUInt32BE(adler32(payload));
  return { payload: Buffer.concat([payload, sum]), counts: { players: people.length, items: ids.length, results: ups.length } };
}

function exportString(raidId) {
  const { payload, counts } = buildPayload(raidId);
  const packed = zlib.deflateRawSync(payload, { level: 9, memLevel: 9, strategy: zlib.constants.Z_DEFAULT_STRATEGY });
  const text = PREFIX + encode91(packed);
  return { text, bytes: payload.length, compressed: packed.length, length: text.length, base64_length: Math.ceil(packed.length / 3) * 4, ...counts };
}

// For tests: the original payload back from a string
function decodeString(text) {
  if (!text.startsWith(PREFIX)) throw new Error('not an export');
  const raw = zlib.inflateRawSync(decode91(text.slice(PREFIX.length)));
  const sum = raw.readUInt32BE(raw.length - 4);
  if (adler32(raw.subarray(0, -4)) !== sum) throw new Error('checksum');
  return raw.subarray(0, -4);
}

module.exports = { prepare, status, exportString, decodeString, encode91, decode91, ALPHABET, PREFIX, adler32, raidItems };
