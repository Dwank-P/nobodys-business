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
const { all, get, run, db, getSettings } = require('./db');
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
      if (!(s.play_spec_id ?? s.spec_id) || seenChar.has(s.character_id)) continue;
      const rank = ranks.get(`${it.item_id}:${(s.play_spec_id ?? s.spec_id)}`);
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
        const setup = await gearsim.playerSetup(c, (s.play_spec_id ?? s.spec_id));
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

function buildPayload(raidId, user = null) {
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
  // items with results, ids ascending as differences from the previous id. The results themselves are in the sims
  // part, which holds only what the person exporting may see.
  const ids = [...byItem.keys()].sort((a, b) => a - b);
  body.uint(ids.length);
  let prev = 0;
  for (const id of ids) {
    body.uint(id - prev); prev = id;
    body.uint(bossIndex.has(itemBoss.get(id)) ? bossIndex.get(itemBoss.get(id)) + 1 : 0);
  }
  // DKP: rules, balances, and the addon events the site already has
  const dkp = require('./dkp');
  const cfg = dkp.config();
  body.byte(cfg.enabled ? 1 : 0);
  if (cfg.enabled) {
    const t = (n) => body.int(Math.round((Number(n) || 0) * 10)); // points in tenths
    const a = cfg.awards; const b = cfg.bidding; const d = cfg.decay;
    body.byte(cfg.share_alts ? 1 : 0);
    t(a.on_time); body.uint(a.on_time_early_min); t(a.raid_end); t(a.boss_default); t(a.interval_points); body.uint(a.interval_minutes); body.uint(a.standby_percent);
    const bossPts = Object.entries(a.boss);
    body.uint(bossPts.length); for (const [name, pts] of bossPts) { body.uint(w.ref(name)); t(pts); }
    body.byte(['open', 'second_price', 'static'].indexOf(b.mode)); body.byte(b.zero_sum ? 1 : 0);
    t(b.min_bid); t(b.increment); body.uint(b.timer); body.uint(b.anti_snipe); body.uint(b.os_percent); t(b.max_negative);
    body.byte(['roll', 'balance', 'first'].indexOf(b.tie)); body.byte(b.show_bids ? 1 : 0);
    body.uint(cfg.prices.rare_percent); for (const slot of dkp.SLOTS) t(cfg.prices.slots[slot]);
    t(cfg.caps.max_balance);
    // custom prices for this raid's loot
    const own = all(`SELECT p.* FROM dkp_prices p WHERE p.item_id IN (SELECT d.item_id FROM bosses b JOIN item_drops d ON d.npc_id = b.npc_id WHERE b.instance_id = ?) ORDER BY p.item_id`, raid.instance_id);
    body.uint(own.length); let last = 0;
    for (const p of own) { body.uint(p.item_id - last); last = p.item_id; t(p.price ?? -1); t(p.min_bid ?? -1); }
    // who the addon trusts for synced data and point changes (managers), and who may see everyone's points
    const managers = dkp.namesAtRole(cfg.manage_role);
    const viewers = [...new Set([...managers, ...dkp.namesAtRole(cfg.view_role)])];
    body.byte(cfg.view_role === 'member' ? 1 : 0); // everyone sees everything
    body.uint(managers.length); for (const n of managers) body.uint(w.ref(n));
    body.uint(viewers.length); for (const n of viewers) body.uint(w.ref(n));
  }
  // who the addon trusts to share raid data (raid leaders and up, this raid's managers, DKP managers),
  // and who may see everyone's upgrades
  const trusted = trustedNames(raid);
  body.uint(trusted.length); for (const n of trusted) body.uint(w.ref(n));
  const sv = simViewerNames();
  body.byte(sv.open ? 1 : 0);
  body.uint(sv.names.length); for (const n of sv.names) body.uint(w.ref(n));
  // gear problems from the readiness check (the addon shows them to raid leaders): player, then each problem's text
  const rd = require('./readiness');
  const issues = rd.config().officers ? all('SELECT character_id, issues FROM raid_readiness WHERE raid_id = ?', raid.id).map((r) => ({ i: pIndex.get(r.character_id), list: JSON.parse(r.issues) })).filter((r) => r.i != null && r.list.length) : [];
  body.uint(issues.length);
  for (const r of issues) { body.uint(r.i); body.uint(r.list.length); for (const x of r.list) body.uint(w.ref(x.text)); }
  // upcoming raids (the next four weeks), for the in-game calendar: id, title, instance, start, length in minutes
  const upcoming = all(`SELECT r.id, r.title, r.starts_at, r.duration_min, i.name AS instance_name FROM raids r LEFT JOIN instances i ON i.id = r.instance_id
    WHERE r.status IN ('open','locked') AND r.starts_at > strftime('%Y-%m-%dT%H:%M:%fZ','now') AND r.starts_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now','+28 days')
    ORDER BY r.starts_at LIMIT 20`);
  body.uint(upcoming.length);
  for (const u of upcoming) { body.uint(u.id); body.uint(w.ref(u.title)); body.uint(w.ref(u.instance_name || '')); body.uint(Math.floor(Date.parse(u.starts_at) / 1000)); body.uint(u.duration_min || 180); }
  // loot rules: mode (0 DKP, 1 rolls, 2 soft reserve, 3 council), reserves each, who reserved what, the council
  const L = require('./loot');
  const mode = L.modeFor(raid);
  body.byte(L.MODES.indexOf(mode));
  body.uint(L.srCountFor(raid));
  const res = mode === 'softres' ? all('SELECT character_id, item_id FROM soft_reserves WHERE raid_id = ? ORDER BY item_id', raid.id).filter((x) => pIndex.has(x.character_id)) : [];
  // a tier piece reserve also counts for the token it comes from, so the addon names them when the token drops
  if (res.length) {
    const pm = L.piecesFor(raid);
    for (const x of [...res]) { const t = pm.get(x.item_id); if (t) res.push({ character_id: x.character_id, item_id: t.id }); }
  }
  body.uint(res.length); for (const x of res) { body.uint(pIndex.get(x.character_id)); body.uint(x.item_id); }
  const council = L.councilNames();
  body.uint(council.length); for (const n of council) body.uint(w.ref(n));
  // version 5: tier tokens in this raid and the pieces each turns into, so the addon can show the pieces' upgrades and
  // reserves on a token when it drops
  const tokens = new Map();
  for (const [piece, t] of L.piecesFor(raid)) { if (!tokens.has(t.id)) tokens.set(t.id, []); tokens.get(t.id).push(piece); }
  body.uint(tokens.size);
  for (const [id, pieces] of tokens) { body.uint(id); body.uint(pieces.length); for (const p of pieces) body.uint(p); }
  // string table first, then the body
  w.byte(5); // payload version (5: tier tokens)
  w.uint(w.table.length); for (const s of w.table) w.str(s);
  w.parts.push(body.buffer());
  const payload = w.buffer();
  const sum = Buffer.alloc(4); sum.writeUInt32BE(adler32(payload));
  const sims = simsPayload(people, ups, user);
  return { payload: Buffer.concat([payload, sum]), private: privatePayload(user), sims: sims.buf, counts: { players: people.length, items: ids.length, results: sims.rows } };
}

// ---------- who sees whose upgrades ----------
function simSettings() {
  const s = getSettings();
  let approved = [];
  try { approved = JSON.parse(s.sims_approved || '[]').map(Number).filter(Boolean); } catch { /* none */ }
  return { view_role: ['member', 'raid_leader', 'admin', 'owner'].includes(s.sims_view_role) ? s.sims_view_role : 'raid_leader', approved };
}
function canViewAllSims(user) {
  if (!user) return true;
  const { hasRole } = require('./auth');
  const st = simSettings();
  return hasRole(user, st.view_role) || st.approved.includes(user.id) || require('./loot').isCouncil(user.id);
}
function simViewerNames() {
  const st = simSettings();
  if (st.view_role === 'member') return { open: true, names: [] };
  const dkp = require('./dkp');
  const names = new Set(dkp.namesAtRole(st.view_role));
  const ids = [...st.approved, ...require('./loot').councilIds()];
  if (ids.length) {
    for (const c of all(`SELECT name, surname FROM characters WHERE user_id IN (${ids.map(() => '?').join(',')})`, ...ids)) names.add(`${c.name}${c.surname ? ` ${c.surname}` : ''}`);
  }
  return { open: false, names: [...names] };
}
function trustedNames(raid) {
  const dkp = require('./dkp');
  const names = new Set([...dkp.namesAtRole('raid_leader'), ...dkp.namesAtRole(dkp.config().manage_role)]);
  const mgrIds = all('SELECT user_id FROM raid_managers WHERE raid_id = ?', raid.id).map((r) => r.user_id);
  if (raid.created_by) mgrIds.push(raid.created_by);
  if (mgrIds.length) for (const c of all(`SELECT name, surname FROM characters WHERE user_id IN (${mgrIds.map(() => '?').join(',')})`, ...mgrIds)) names.add(`${c.name}${c.surname ? ` ${c.surname}` : ''}`);
  return [...names];
}

// The sims part: upgrade results by player. Someone who may only see their own gets only their own characters'.
// version, flag (1 = everyone's), then per player: full name; items; per item: id (difference), flags
// (bit 0 simmed, bit 1 tank metric, bit 2 already wearing), BiS rank, then if simmed: % change in tenths, dps/tps change
function simsPayload(people, ups, user) {
  const viewAll = canViewAllSims(user);
  const mineIds = user && !viewAll ? new Set(all('SELECT id FROM characters WHERE user_id = ?', user.id).map((c) => c.id)) : null;
  const rows = ups.filter((u) => !mineIds || mineIds.has(u.character_id));
  if (!rows.length) return { buf: null, rows: 0 };
  const byPlayer = new Map();
  for (const u of rows) { if (!byPlayer.has(u.character_id)) byPlayer.set(u.character_id, []); byPlayer.get(u.character_id).push(u); }
  const nameOf = new Map(people.map((p) => [p.character_id, `${p.name}${p.surname ? ` ${p.surname}` : ''}`]));
  const w = new Writer(); const body = new Writer(); body.strings = w.strings; body.table = w.table;
  body.byte(viewAll ? 1 : 0);
  body.uint(byPlayer.size);
  for (const [cid, list] of byPlayer) {
    body.uint(w.ref(nameOf.get(cid) || '?'));
    list.sort((a, b) => a.item_id - b.item_id);
    body.uint(list.length);
    let prev = 0;
    for (const u of list) {
      body.uint(u.item_id - prev); prev = u.item_id;
      body.byte((u.metric ? 1 : 0) | (u.metric === 'tps' ? 2 : 0) | (u.already ? 4 : 0));
      body.uint(u.bis_rank ?? 0);
      if (u.metric) { body.int(Math.round((u.pct || 0) * 10)); body.int(Math.round(u.gain || 0)); }
    }
  }
  w.byte(1);
  w.uint(w.table.length); for (const v of w.table) w.str(v);
  w.parts.push(body.buffer());
  const p = w.buffer();
  const sum = Buffer.alloc(4); sum.writeUInt32BE(adler32(p));
  return { buf: Buffer.concat([p, sum]), rows: rows.length };
}

// The private part: balances by account (every character on it, so standby and alts are found by name) and the addon
// events the site already has. Someone who may only see their own points gets only their own account.
function privatePayload(user) {
  const dkp = require('./dkp');
  const cfg = dkp.config();
  if (!cfg.enabled) return null;
  const w = new Writer(); const body = new Writer(); body.strings = w.strings; body.table = w.table;
  const t = (n) => body.int(Math.round((Number(n) || 0) * 10));
  const viewAll = !user || dkp.canViewAll(user);
  const mine = user ? new Set(dkp.accountsOf(user.id)) : null;
  const accts = viewAll ? dkp.accounts() : dkp.accounts().filter((a) => mine.has(a.key));
  body.uint(Math.floor(Date.now() / 1000));
  body.byte(viewAll ? 1 : 0);
  body.uint(accts.length);
  for (const ac of accts) { t(ac.balance); body.uint(ac.characters.length); for (const c of ac.characters) body.uint(w.ref(c.full_name)); }
  const synced = dkp.syncedUids().filter((u) => /^[0-9a-f]{12}$/.test(u)).slice(0, 60);
  body.uint(synced.length); for (const u of synced) body.parts.push(Buffer.from(u, 'hex'));
  w.byte(1);
  w.uint(w.table.length); for (const v of w.table) w.str(v);
  w.parts.push(body.buffer());
  const p = w.buffer();
  const sum = Buffer.alloc(4); sum.writeUInt32BE(adler32(p));
  return Buffer.concat([p, sum]);
}

// "!NB1!<public>\"<private>\"<sims>" (trailing empty parts left off): the quote isn't one of the 91 characters, so it
// can't appear inside a part
function exportString(raidId, user = null) {
  const { payload, private: priv, sims, counts } = buildPayload(raidId, user);
  const pack = (b) => encode91(zlib.deflateRawSync(b, { level: 9, memLevel: 9 }));
  const packed = zlib.deflateRawSync(payload, { level: 9, memLevel: 9 });
  const text = PREFIX + encode91(packed) + (priv || sims ? `"${priv ? pack(priv) : ''}` : '') + (sims ? `"${pack(sims)}` : '');
  return { text, bytes: payload.length, compressed: packed.length, length: text.length, base64_length: Math.ceil(packed.length / 3) * 4, ...counts };
}

// ---------- the addon's DKP log ("!NBL1!") ----------
const LOG_PREFIX = '!NBL1!';
const KINDS = ['award', 'spend', 'adjust', 'reversal', 'loot'];
const REASONS = ['on_time', 'boss', 'raid_end', 'interval', 'standby', 'zero_sum', 'item', 'manual', 'roll', 'softres', 'council'];
function decodeLog(text) {
  text = String(text || '').replace(/\s+/g, '');
  const at = text.indexOf(LOG_PREFIX);
  if (at < 0) throw new Error('That isn\'t a DKP log from the addon. In game: /nb → DKP → Upload, then copy the text.');
  let raw;
  try { raw = zlib.inflateRawSync(decode91(text.slice(at + LOG_PREFIX.length))); } catch { throw new Error('The log is incomplete or damaged. Copy it again.'); }
  if (raw.length < 5 || adler32(raw.subarray(0, -4)) !== raw.readUInt32BE(raw.length - 4)) throw new Error('The log is incomplete or damaged. Copy it again.');
  const buf = raw.subarray(0, -4); let pos = 0;
  const byte = () => { if (pos >= buf.length) throw new Error('The log is cut short.'); return buf[pos++]; };
  const uint = () => { let v = 0, mul = 1, b; do { b = byte(); v += (b & 127) * mul; mul *= 128; } while (b & 128); return v; };
  const int = () => { const u = uint(); return u % 2 ? -(u + 1) / 2 : u / 2; };
  const str = () => { const n = uint(); const v = buf.subarray(pos, pos + n).toString('utf8'); pos += n; return v; };
  const hex6 = () => { const v = buf.subarray(pos, pos + 6).toString('hex'); pos += 6; return v; };
  const version = byte();
  if (version !== 1 && version !== 2) throw new Error('This log is from a newer addon. Update the site.');
  const table = []; for (let i = uint(); i > 0; i--) table.push(str());
  const ref = () => { const i = uint(); return i ? table[i - 1] : null; };
  const recorder = ref(); const raid_id = uint() || null;
  const events = [];
  for (let n = uint(); n > 0; n--) {
    const e = { uid: hex6(), kind: KINDS[byte()], reason: REASONS[byte()] };
    e.amount = int() / 10; e.at = uint(); e.item_id = uint() || null; e.boss = ref(); e.note = ref();
    if (e.kind === 'reversal') e.reverts = `a-${hex6()}`;
    e.names = []; for (let k = uint(); k > 0; k--) e.names.push(ref());
    if (!e.kind || !e.reason) throw new Error('The log has an event this site doesn\'t know. Update the site.');
    events.push(e);
  }
  // version 2: who was in the raid, and for how long
  let attendance = null;
  if (version === 2) {
    attendance = { started: uint(), list: [] };
    for (let n = uint(); n > 0; n--) attendance.list.push({ name: ref(), first: uint(), last: uint(), mins: uint(), standby: uint() });
  }
  return { recorder, raid_id, events, attendance };
}

// For tests: the original payload back from a string
function decodeString(text) {
  if (!text.startsWith(PREFIX)) throw new Error('not an export');
  const raw = zlib.inflateRawSync(decode91(text.slice(PREFIX.length).split('"')[0]));
  const sum = raw.readUInt32BE(raw.length - 4);
  if (adler32(raw.subarray(0, -4)) !== sum) throw new Error('checksum');
  return raw.subarray(0, -4);
}

module.exports = { canViewAllSims, simSettings, prepare, status, exportString, decodeString, decodeLog, encode91, decode91, ALPHABET, PREFIX, LOG_PREFIX, adler32, raidItems };
