// DKP: an append-only ledger of point changes, balances worked out from it, and the rules (set on the site, sent to the addon).
//
// Every row gives or takes points from one character. Balances belong to an "account": the player (all their
// characters share one balance, when share_alts is on) or the character itself (pugs and unclaimed characters).
// Nothing is ever edited or deleted: mistakes are undone with a reversal row, so history always adds up.
const crypto = require('node:crypto');
const { db, all, get, run, tx, getSettings, setSetting, audit } = require('./db');

db.exec(`CREATE TABLE IF NOT EXISTS dkp_ledger (
  id INTEGER PRIMARY KEY,
  uid TEXT NOT NULL,                -- one award/spend event; the same uid is shared by every recipient's row
  character_id INTEGER REFERENCES characters(id) ON DELETE SET NULL,
  name TEXT NOT NULL,               -- character name as recorded (kept if the character is removed)
  kind TEXT NOT NULL,               -- award | spend | decay | adjust | reversal
  reason TEXT NOT NULL,             -- on_time | boss | raid_end | interval | standby | zero_sum | item | manual | decay | start | reversal
  amount REAL NOT NULL,
  item_id INTEGER,
  raid_id INTEGER REFERENCES raids(id) ON DELETE SET NULL,
  boss TEXT,
  note TEXT,
  source TEXT NOT NULL DEFAULT 'site', -- site | addon
  by_user INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reverts TEXT,                     -- for reversals: the uid undone
  reverted INTEGER NOT NULL DEFAULT 0,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (uid, name)
);
CREATE INDEX IF NOT EXISTS dkp_ledger_char ON dkp_ledger(character_id);
CREATE INDEX IF NOT EXISTS dkp_ledger_at ON dkp_ledger(at);
CREATE TABLE IF NOT EXISTS dkp_prices (
  item_id INTEGER PRIMARY KEY,
  price REAL,          -- static price (static mode) / suggested
  min_bid REAL,        -- minimum bid for this item (overrides the default)
  note TEXT
);`);

// ---------- settings ----------
const SLOTS = ['head', 'neck', 'shoulder', 'back', 'chest', 'wrist', 'hands', 'waist', 'legs', 'feet', 'finger', 'trinket', 'weapon_2h', 'weapon_1h', 'offhand', 'ranged', 'other'];
const DEFAULTS = {
  enabled: true,
  share_alts: true,          // one balance per player across their characters
  manage_role: 'raid_leader', // lowest site role that can award, adjust and import
  view_role: 'member',       // lowest site role that sees everyone's points; below it, members see only their own
  start_balance: 0,          // given to new accounts the first time they earn anything
  awards: {
    on_time: 10,             // in the raid (or online and invited) by start time
    on_time_early_min: 15,   // ...and counted from this many minutes before start
    raid_end: 5,
    boss_default: 10,
    boss: {},                // boss name -> points (overrides boss_default)
    interval_points: 0,      // every interval_minutes while the raid runs (0 = off)
    interval_minutes: 60,
    standby_percent: 100,    // standby players get this % of each raid award
  },
  bidding: {
    mode: 'second_price',    // open | second_price | static
    zero_sum: false,         // spent points are shared out to the raid
    min_bid: 10,
    increment: 5,
    timer: 30,               // seconds
    anti_snipe: 10,          // a bid in the last N seconds resets the timer to N (0 = off)
    os_percent: 50,          // off-spec bids cost this % and lose to any main-spec bid
    max_negative: 0,         // how far below zero a winner may go (0 = never)
    tie: 'roll',             // roll | balance | first
    show_bids: true,         // announce the leading bid in raid chat (open mode)
  },
  prices: {                  // static mode: price by slot for epics; rares cost rare_percent of it
    rare_percent: 50,
    slots: { head: 40, neck: 25, shoulder: 35, back: 25, chest: 40, wrist: 25, hands: 30, waist: 30, legs: 40, feet: 30, finger: 25, trinket: 40, weapon_2h: 80, weapon_1h: 50, offhand: 25, ranged: 30, other: 20 },
  },
  decay: {
    percent: 10,
    schedule: 'off',         // off | weekly | monthly
    day: 2,                  // weekday (0 Sun .. 6 Sat) for weekly; day of month for monthly
    hour: 9,                 // server-local hour
    floor: 0,                // never decay a balance below this
    negatives: false,        // decay negative balances toward zero too
  },
  caps: { max_balance: 0, weekly_earn: 0 }, // 0 = no cap
};

function deepMerge(base, over) {
  const out = Array.isArray(base) ? [...base] : { ...base };
  for (const [k, v] of Object.entries(over || {})) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' ? deepMerge(base[k], v) : v;
  }
  return out;
}
function config() {
  let saved = {};
  try { saved = JSON.parse(getSettings().dkp_config || '{}'); } catch { /* defaults */ }
  return deepMerge(DEFAULTS, saved);
}
const num = (v, min, max, d) => { const n = Number(v); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d; };
// keeps only known keys, in range
function clean(input) {
  const c = deepMerge(DEFAULTS, input || {});
  const a = c.awards; const b = c.bidding; const d = c.decay;
  const out = {
    enabled: !!c.enabled, share_alts: !!c.share_alts,
    manage_role: ['owner', 'admin', 'raid_leader'].includes(c.manage_role) ? c.manage_role : 'raid_leader',
    view_role: ['owner', 'admin', 'raid_leader', 'member'].includes(c.view_role) ? c.view_role : 'member',
    start_balance: num(c.start_balance, -100000, 100000, 0),
    awards: {
      on_time: num(a.on_time, 0, 10000, 0), on_time_early_min: num(a.on_time_early_min, 0, 240, 15), raid_end: num(a.raid_end, 0, 10000, 0),
      boss_default: num(a.boss_default, 0, 10000, 0), interval_points: num(a.interval_points, 0, 10000, 0), interval_minutes: num(a.interval_minutes, 5, 600, 60),
      standby_percent: num(a.standby_percent, 0, 100, 100),
      boss: Object.fromEntries(Object.entries(a.boss || {}).filter(([k, v]) => k && v !== '' && v != null).slice(0, 300).map(([k, v]) => [String(k).slice(0, 80), num(v, 0, 10000, 0)])),
    },
    bidding: {
      mode: ['open', 'second_price', 'static'].includes(b.mode) ? b.mode : 'second_price', zero_sum: !!b.zero_sum,
      min_bid: num(b.min_bid, 0, 100000, 0), increment: num(b.increment, 1, 10000, 1), timer: num(b.timer, 5, 600, 30), anti_snipe: num(b.anti_snipe, 0, 120, 0),
      os_percent: num(b.os_percent, 0, 100, 50), max_negative: num(b.max_negative, 0, 100000, 0),
      tie: ['roll', 'balance', 'first'].includes(b.tie) ? b.tie : 'roll', show_bids: !!b.show_bids,
    },
    prices: { rare_percent: num(c.prices.rare_percent, 0, 100, 50), slots: Object.fromEntries(SLOTS.map((s) => [s, num(c.prices.slots?.[s], 0, 100000, DEFAULTS.prices.slots[s])])) },
    decay: {
      percent: num(d.percent, 0, 100, 0), schedule: ['off', 'weekly', 'monthly'].includes(d.schedule) ? d.schedule : 'off',
      day: num(d.day, 0, 31, 2), hour: num(d.hour, 0, 23, 9), floor: num(d.floor, -100000, 100000, 0), negatives: !!d.negatives,
    },
    caps: { max_balance: num(c.caps.max_balance, 0, 10000000, 0), weekly_earn: num(c.caps.weekly_earn, 0, 10000000, 0) },
  };
  return out;
}
function saveConfig(input) { const c = clean(input); setSetting('dkp_config', JSON.stringify(c)); return c; }

// ---------- accounts and balances ----------
// account key for a character: the player, or the character itself
const accountSql = (cfg) => (cfg.share_alts ? "CASE WHEN c.user_id IS NOT NULL THEN 'u' || c.user_id ELSE 'c' || c.id END" : "'c' || c.id");
const round1 = (n) => Math.round(n * 10) / 10;

// points recorded by name for someone not on the site yet attach to the character once it's added
function relink() {
  run(`UPDATE dkp_ledger SET character_id = (SELECT c.id FROM characters c
      WHERE lower(c.name || CASE WHEN COALESCE(c.surname,'') != '' THEN ' ' || c.surname ELSE '' END) = lower(dkp_ledger.name) LIMIT 1)
    WHERE character_id IS NULL`);
}

// every account with its balance and its characters (main first)
function accounts({ includeEmpty = true } = {}) {
  const cfg = config();
  relink();
  const chars = all(`SELECT c.id, c.name, c.surname, c.user_id, c.is_main, c.is_pug, c.class_id, cl.name AS class_name, cl.color AS class_color,
      u.display_name AS player, ${accountSql(cfg)} AS acct
    FROM characters c LEFT JOIN classes cl ON cl.id = c.class_id LEFT JOIN users u ON u.id = c.user_id
    ORDER BY c.is_main DESC, c.id`);
  const sums = new Map(all(`SELECT ${accountSql(cfg)} AS acct, SUM(l.amount) AS bal, MAX(l.at) AS last,
      SUM(CASE WHEN l.amount > 0 AND l.kind IN ('award','adjust') AND l.at >= strftime('%Y-%m-%dT%H:%M:%fZ','now','-30 days') THEN l.amount ELSE 0 END) AS earned30,
      SUM(CASE WHEN l.kind = 'spend' AND l.at >= strftime('%Y-%m-%dT%H:%M:%fZ','now','-30 days') THEN -l.amount ELSE 0 END) AS spent30,
      COUNT(DISTINCT CASE WHEN l.reason = 'on_time' AND l.at >= strftime('%Y-%m-%dT%H:%M:%fZ','now','-30 days') THEN l.raid_id || '' || l.uid END) AS raids30
    FROM dkp_ledger l JOIN characters c ON c.id = l.character_id GROUP BY acct`).map((r) => [r.acct, r]));
  const raids30 = get(`SELECT COUNT(DISTINCT uid) AS n FROM dkp_ledger WHERE reason = 'on_time' AND at >= strftime('%Y-%m-%dT%H:%M:%fZ','now','-30 days')`)?.n || 0;
  const map = new Map();
  for (const c of chars) {
    if (!map.has(c.acct)) map.set(c.acct, { key: c.acct, user_id: c.user_id, player: c.player, characters: [] });
    map.get(c.acct).characters.push({ ...c, full_name: `${c.name}${c.surname ? ` ${c.surname}` : ''}` });
  }
  const out = [];
  for (const a of map.values()) {
    const s = sums.get(a.key);
    if (!s && !includeEmpty) continue;
    const main = a.characters[0];
    out.push({ ...a, main, name: a.player || main.full_name, balance: round1(s?.bal || 0), last: s?.last || null,
      earned30: round1(s?.earned30 || 0), spent30: round1(s?.spent30 || 0), attendance30: raids30 ? Math.round(((s?.raids30 || 0) / raids30) * 100) : null });
  }
  return out.sort((x, y) => y.balance - x.balance || x.name.localeCompare(y.name));
}
function balanceOf(characterId) {
  const cfg = config();
  const c = get(`SELECT ${accountSql(cfg)} AS acct FROM characters c WHERE c.id = ?`, characterId);
  if (!c) return 0;
  return round1(get(`SELECT COALESCE(SUM(l.amount), 0) AS b FROM dkp_ledger l JOIN characters c ON c.id = l.character_id WHERE ${accountSql(cfg)} = ?`, c.acct).b);
}

// ---------- writing ----------
const newUid = () => crypto.randomBytes(6).toString('base64url');
// a character by "First Surname" (or first name if unique)
function findCharacter(name) {
  const n = String(name || '').trim().replace(/-/g, ' ').toLowerCase();
  const exact = get("SELECT id FROM characters WHERE lower(name || CASE WHEN COALESCE(surname,'') != '' THEN ' ' || surname ELSE '' END) = ?", n);
  if (exact) return exact.id;
  const first = all('SELECT id FROM characters WHERE lower(name) = ?', n.split(' ')[0]);
  return first.length === 1 && !n.includes(' ') ? first[0].id : null;
}

// Applies the caps to positive awards (max balance, weekly earnings), per account. Returns the amount allowed.
function capped(characterId, amount, cfg) {
  if (amount <= 0) return amount;
  let allowed = amount;
  if (cfg.caps.max_balance > 0) allowed = Math.min(allowed, Math.max(0, cfg.caps.max_balance - balanceOf(characterId)));
  if (cfg.caps.weekly_earn > 0) {
    const c = get(`SELECT ${accountSql(cfg)} AS acct FROM characters c WHERE c.id = ?`, characterId);
    const week = get(`SELECT COALESCE(SUM(l.amount), 0) AS n FROM dkp_ledger l JOIN characters c ON c.id = l.character_id
      WHERE ${accountSql(cfg)} = ? AND l.kind = 'award' AND l.amount > 0 AND l.at >= strftime('%Y-%m-%dT%H:%M:%fZ','now','-7 days')`, c.acct).n;
    allowed = Math.min(allowed, Math.max(0, cfg.caps.weekly_earn - week));
  }
  return round1(allowed);
}

// One event for several characters. recipients: [{ character_id?, name }]. Returns { uid, rows, skipped, unknown }.
function record({ uid = newUid(), kind, reason, amount, recipients, item_id = null, raid_id = null, boss = null, note = null, source = 'site', by_user = null, at = null, capsApply = true }) {
  const cfg = config();
  const res = { uid, rows: 0, skipped: 0, unknown: [] };
  const seenAcct = new Set();
  tx(() => {
    for (const r of recipients) {
      const cid = r.character_id || findCharacter(r.name);
      // one award per player: two of their characters in the same award only count once
      if (cid && kind === 'award') {
        const acct = get(`SELECT ${accountSql(cfg)} AS a FROM characters c WHERE c.id = ?`, cid).a;
        if (seenAcct.has(acct)) continue;
        seenAcct.add(acct);
      }
      const ch = cid ? get('SELECT name, surname FROM characters WHERE id = ?', cid) : null;
      const name = ch ? `${ch.name}${ch.surname ? ` ${ch.surname}` : ''}` : String(r.name || '').trim();
      if (!name) continue;
      if (!cid) res.unknown.push(name);
      // start balance for an account's first ever row
      if (cid && cfg.start_balance) {
        const acct = get(`SELECT ${accountSql(cfg)} AS a FROM characters c WHERE c.id = ?`, cid).a;
        const has = get(`SELECT 1 FROM dkp_ledger l JOIN characters c ON c.id = l.character_id WHERE ${accountSql(cfg)} = ? LIMIT 1`, acct);
        if (!has) run(`INSERT OR IGNORE INTO dkp_ledger (uid, character_id, name, kind, reason, amount, source) VALUES (?,?,?,?,?,?,?)`, `start-${acct}`, cid, name, 'adjust', 'start', cfg.start_balance, 'site');
      }
      const amt = cid && capsApply && kind === 'award' ? capped(cid, amount, cfg) : round1(amount);
      const ok = run(`INSERT OR IGNORE INTO dkp_ledger (uid, character_id, name, kind, reason, amount, item_id, raid_id, boss, note, source, by_user, at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?, COALESCE(?, strftime('%Y-%m-%dT%H:%M:%fZ','now')))`,
        uid, cid, name, kind, reason, amt, item_id, raid_id, boss, note, source, by_user, at).changes;
      if (ok) res.rows++; else res.skipped++;
    }
  });
  const waiting = pendingReverts();
  if (res.rows && waiting.includes(uid)) {
    revert(uid, by_user);
    setSetting('dkp_pending_reverts', JSON.stringify(waiting.filter((u) => u !== uid)));
  }
  return res;
}

// Undo an event: a reversal row per recipient. Returns the number of rows reversed.
// undos that arrived before the change they undo (another manager's log uploaded later): applied on arrival
const pendingReverts = () => { try { return JSON.parse(getSettings().dkp_pending_reverts || '[]'); } catch { return []; } };
function revert(uid, byUser, { remember = false } = {}) {
  const rows = all('SELECT * FROM dkp_ledger WHERE uid = ? AND reverted = 0 AND kind != ?', uid, 'reversal');
  if (!rows.length) {
    if (remember && !get('SELECT 1 FROM dkp_ledger WHERE uid = ?', uid)) setSetting('dkp_pending_reverts', JSON.stringify([...new Set([uid, ...pendingReverts()])].slice(0, 500)));
    return 0;
  }
  const rid = `rev-${uid}`;
  tx(() => {
    for (const r of rows) {
      run(`INSERT OR IGNORE INTO dkp_ledger (uid, character_id, name, kind, reason, amount, item_id, raid_id, boss, note, source, by_user, reverts)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`, rid, r.character_id, r.name, 'reversal', 'reversal', -r.amount, r.item_id, r.raid_id, r.boss, `Undid: ${r.reason}${r.note ? ` (${r.note})` : ''}`, 'site', byUser, uid);
    }
    run('UPDATE dkp_ledger SET reverted = 1 WHERE uid = ?', uid);
  });
  return rows.length;
}

// Decay: every account loses percent of its balance (respecting the floor). preview = no writes.
function decay({ percent, byUser = null, preview = false, note = null } = {}) {
  const cfg = config();
  const pct = num(percent ?? cfg.decay.percent, 0, 100, 0);
  const changes = [];
  for (const a of accounts({ includeEmpty: false })) {
    if (a.balance === 0) continue;
    if (a.balance < 0 && !cfg.decay.negatives) continue;
    let after = round1(a.balance * (1 - pct / 100));
    if (a.balance > 0) after = Math.max(after, Math.min(a.balance, cfg.decay.floor));
    const delta = round1(after - a.balance);
    if (delta !== 0) changes.push({ account: a, before: a.balance, after, delta });
  }
  if (preview || !changes.length) return { percent: pct, changes, uid: null };
  const uid = `decay-${new Date().toISOString().slice(0, 16)}`;
  tx(() => {
    for (const ch of changes) {
      const c = ch.account.main;
      run(`INSERT OR IGNORE INTO dkp_ledger (uid, character_id, name, kind, reason, amount, note, source, by_user) VALUES (?,?,?,?,?,?,?,?,?)`,
        uid, c.id, c.full_name, 'decay', 'decay', ch.delta, note || `${pct}% decay`, 'site', byUser);
    }
  });
  setSetting('dkp_last_decay', new Date().toISOString());
  return { percent: pct, changes, uid };
}

// Scheduled decay: checked hourly, runs once per period at the set day and hour
function decayDue(now = new Date()) {
  const d = config().decay;
  if (d.schedule === 'off' || !d.percent) return false;
  if (now.getHours() !== d.hour) return false;
  if (d.schedule === 'weekly' && now.getDay() !== d.day) return false;
  if (d.schedule === 'monthly' && now.getDate() !== Math.max(1, Math.min(28, d.day))) return false;
  const last = getSettings().dkp_last_decay;
  return !last || now - new Date(last) > 20 * 3600e3;
}
function start() {
  setInterval(() => {
    try { if (config().enabled && decayDue()) { const r = decay({ note: 'Scheduled decay' }); audit(null, 'dkp.decay', `Scheduled ${r.percent}% decay on ${r.changes.length} balances`); } }
    catch (e) { console.warn('[dkp] decay:', e.message); }
  }, 10 * 60e3).unref();
}

// ---------- prices ----------
function slotOf(item) {
  if (!item) return 'other';
  const t = item.type;
  const byType = { 1: 'head', 2: 'neck', 3: 'shoulder', 4: 'back', 5: 'chest', 6: 'wrist', 7: 'hands', 8: 'waist', 9: 'legs', 10: 'feet', 11: 'finger', 12: 'trinket', 14: 'ranged' };
  if (byType[t]) return byType[t];
  if (t === 13) return item.hand_type === 4 ? 'weapon_2h' : item.hand_type === 2 ? 'offhand' : 'weapon_1h';
  return 'other';
}
function priceFor(itemId, cfg = config()) {
  const own = get('SELECT * FROM dkp_prices WHERE item_id = ?', itemId);
  const item = get('SELECT * FROM wow_items WHERE id = ?', itemId);
  const base = cfg.prices.slots[slotOf(item)] ?? cfg.prices.slots.other;
  const auto = round1((item?.quality ?? 4) >= 4 ? base : base * cfg.prices.rare_percent / 100);
  return { price: own?.price ?? auto, min_bid: own?.min_bid ?? null, custom: !!own, slot: slotOf(item) };
}

// ---------- addon log import ----------
// events: [{ uid, kind, reason, amount, names: [...], item_id, boss, note, at (unix) }]
function importEvents(events, { raid_id = null, byUser = null } = {}) {
  const sum = { events: 0, rows: 0, duplicates: 0, unknown: new Set(), reverted: 0 };
  for (const e of events) {
    if (e.kind === 'reversal') { sum.reverted += revert(e.reverts, byUser, { remember: true }) ? 1 : 0; continue; }
    const r = record({
      uid: `a-${e.uid}`, kind: e.kind, reason: e.reason, amount: e.amount, recipients: e.names.map((name) => ({ name })),
      item_id: e.item_id || null, raid_id, boss: e.boss || null, note: e.note || null, source: 'addon', by_user: byUser,
      at: e.at ? new Date(e.at * 1000).toISOString() : null, capsApply: e.kind === 'award',
    });
    sum.events++; sum.rows += r.rows; sum.duplicates += r.skipped;
    r.unknown.forEach((n) => sum.unknown.add(n));
  }
  if (sum.rows) run("INSERT OR REPLACE INTO settings (key, value) VALUES ('dkp_synced', ?)", JSON.stringify(
    [...new Set(events.map((e) => e.uid))].concat(JSON.parse(getSettings().dkp_synced || '[]')).slice(0, 400)));
  return { ...sum, unknown: [...sum.unknown] };
}
// uids from the addon already on the site (sent back so the addon can clear its log)
const syncedUids = () => { try { return JSON.parse(getSettings().dkp_synced || '[]'); } catch { return []; } };

function history({ account = null, limit = 200, before = null } = {}) {
  const cfg = config();
  const where = []; const params = [];
  if (account) { where.push(`${accountSql(cfg)} = ?`); params.push(account); }
  if (before) { where.push('l.id < ?'); params.push(before); }
  return all(`SELECT l.*, i.name AS item_name, i.quality AS item_quality, r.title AS raid_title, u.display_name AS by_name, cl.color AS class_color
    FROM dkp_ledger l LEFT JOIN characters c ON c.id = l.character_id LEFT JOIN classes cl ON cl.id = c.class_id LEFT JOIN wow_items i ON i.id = l.item_id
    LEFT JOIN raids r ON r.id = l.raid_id LEFT JOIN users u ON u.id = l.by_user
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY l.id DESC LIMIT ?`, ...params, limit);
}
// recent events grouped by uid (one line per award with its recipients)
function events({ limit = 60 } = {}) {
  const rows = all(`SELECT l.uid, l.kind, l.reason, l.amount, l.item_id, l.boss, l.note, l.source, l.reverted, l.at, l.raid_id, i.name AS item_name, i.quality AS item_quality,
      r.title AS raid_title, u.display_name AS by_name, COUNT(*) AS n, GROUP_CONCAT(l.name, ', ') AS names, SUM(l.amount) AS total
    FROM dkp_ledger l LEFT JOIN wow_items i ON i.id = l.item_id LEFT JOIN raids r ON r.id = l.raid_id LEFT JOIN users u ON u.id = l.by_user
    GROUP BY l.uid ORDER BY MAX(l.id) DESC LIMIT ?`, limit);
  return rows;
}

// who may see what: managers and viewers by site role
const { hasRole } = require('./auth');
const canManage = (user) => hasRole(user, config().manage_role);
const canViewAll = (user) => hasRole(user, config().view_role) || canManage(user);
// the account keys belonging to a user (one when alts share, else one per character)
function accountsOf(userId) {
  const cfg = config();
  return all(`SELECT DISTINCT ${accountSql(cfg)} AS acct FROM characters c WHERE c.user_id = ?`, userId).map((r) => r.acct);
}
// character names of users at or above a role (for the addon: who to trust and who may see everything)
function namesAtRole(role) {
  const { RANK } = require('./auth');
  return all(`SELECT c.name, c.surname, u.role FROM characters c JOIN users u ON u.id = c.user_id`).filter((r) => RANK[r.role] >= RANK[role])
    .map((r) => `${r.name}${r.surname ? ` ${r.surname}` : ''}`);
}

module.exports = { canManage, canViewAll, accountsOf, namesAtRole, DEFAULTS, SLOTS, config, clean, saveConfig, accounts, balanceOf, record, revert, decay, decayDue, start, priceFor, slotOf, importEvents, syncedUids, history, events, findCharacter, newUid };
