'use strict';
// Best gear and gear scores.
//
// Every armory check that reads a character's gear records each item they wear (gear_seen). Their "best gear" for a
// spec is, per slot, the item seen on them that sits highest on that spec's wowtbc.gg list, so a PvP or other spec's
// set they happen to be wearing doesn't hide what they own. Different specs get different best sets from the same
// history (a druid's healing set and feral set). The sims use the best set.
//
// The score (0-100, for raid leaders) compares that best set with the list: per slot, an item equal to the slot's best
// (ties included; some alternatives are rated above wowtbc's own top pick, and then they're the best) scores 100, and each
// 1% behind the best costs points (25 by default, adjustable in Admin → Game data), so -1% scores 75 and -4% or worse,
// or an item not on the list, scores 0. Enchants score 100 when they're the list's enchant for the slot. Overall: 80% gear,
// 20% enchants.
const { all, get, run, tx } = require('./db');

const SOURCE = 'wowtbc';
const PENALTY_DEFAULT = 25; // score lost per 1% behind the slot's best
const penalty = () => { const raw = require('./db').getSettings().gear_score_penalty; const v = Number(raw); return raw && Number.isFinite(v) && v > 0 ? v : PENALTY_DEFAULT; };
const GEAR_WEIGHT = 0.8;
// armory slot types -> wowtbc.gg slot names (rings and trinkets are pairs, weapons are handled together)
const SLOT = {
  HEAD: 'head', NECK: 'neck', SHOULDER: 'shoulder', BACK: 'back', CHEST: 'chest', WRIST: 'wrist', HANDS: 'hands',
  WAIST: 'waist', LEGS: 'legs', FEET: 'feet', RANGED: 'ranged',
};
const LABEL = {
  HEAD: 'Head', NECK: 'Neck', SHOULDER: 'Shoulders', BACK: 'Back', CHEST: 'Chest', WRIST: 'Wrists', HANDS: 'Hands', WAIST: 'Waist',
  LEGS: 'Legs', FEET: 'Feet', FINGER_1: 'Ring', FINGER_2: 'Ring', TRINKET_1: 'Trinket', TRINKET_2: 'Trinket',
  MAIN_HAND: 'Main hand', OFF_HAND: 'Off hand', RANGED: 'Ranged',
};
const ORDER = ['HEAD', 'NECK', 'SHOULDER', 'BACK', 'CHEST', 'WRIST', 'HANDS', 'WAIST', 'LEGS', 'FEET', 'FINGER_1', 'FINGER_2', 'TRINKET_1', 'TRINKET_2', 'MAIN_HAND', 'OFF_HAND', 'RANGED'];
const TRACKED = new Set(ORDER);
const ENCHANT_SLOT = { HEAD: 'head', NECK: 'neck', SHOULDER: 'shoulder', BACK: 'back', CHEST: 'chest', WRIST: 'wrist', HANDS: 'hands', LEGS: 'legs', FEET: 'feet', MAIN_HAND: 'weapon', OFF_HAND: 'off hand', RANGED: 'ranged' };
const TWO_HAND = 4; // the sim data's hand type for two-handers
const PERMANENT = 0; // armory enchantment slot id of the permanent enchant

// behind: % behind the slot's best (0 = equal best); null = not on the list
const slotScore = (behind) => (behind == null ? 0 : Math.max(0, Math.min(100, Math.round(100 - behind * penalty()))));
const permanentEnchant = (it) => (it.enchantments || []).find((e) => (e.enchantment_slot?.id ?? PERMANENT) === PERMANENT)?.enchantment_id || null;

// ---------- recording ----------
// equipped: the armory's equipped_items. Keeps one row per slot and item, with the latest copy (enchant included).
function record(characterId, equipped) {
  if (!Array.isArray(equipped) || !equipped.length) return;
  const now = new Date().toISOString();
  tx(() => {
    for (const it of equipped) {
      const slot = it.slot?.type; const id = it.item?.id;
      if (!TRACKED.has(slot) || !id) continue;
      run(`INSERT INTO gear_seen (character_id, slot, item_id, enchant_id, payload, first_seen, last_seen) VALUES (?,?,?,?,?,?,?)
        ON CONFLICT(character_id, slot, item_id) DO UPDATE SET enchant_id = excluded.enchant_id, payload = excluded.payload, last_seen = excluded.last_seen`,
      characterId, slot, id, permanentEnchant(it), JSON.stringify(it), now, now);
    }
    run('UPDATE characters SET gear_checked_at = ? WHERE id = ?', now, characterId);
  });
  listCache.clear();
}
// the armory's equipment, recorded on the way past (every gear read goes through here)
async function fetchEquipment(c) {
  const equipped = await require('./armory').equipment(c.name, c.surname, c.region);
  try { record(c.id, equipped); } catch (e) { console.warn('[gear] record:', e.message); }
  return equipped;
}

// ---------- lists ----------
const listCache = new Map(); // spec id -> lists
function lists(specId) {
  if (listCache.has(specId)) return listCache.get(specId);
  const rows = all('SELECT kind, slot, item_id, delta, position FROM bis_slots WHERE spec_id = ? AND source = ?', specId, SOURCE);
  const gear = new Map(); const enchants = new Map();
  for (const r of rows) {
    const m = r.kind === 'enchant' ? enchants : gear;
    if (!m.has(r.slot)) m.set(r.slot, []);
    m.get(r.slot).push({ id: r.item_id, delta: r.delta, position: r.position });
  }
  const out = rows.length ? { gear, enchants } : null;
  listCache.set(specId, out);
  return out;
}
const clearLists = () => listCache.clear();
// how far an item is behind the best on one or more of the slot's lists, in % (0 = equal best), or null when it isn't
// listed. Measured against each list's best entry, which isn't always wowtbc's top pick (some alternatives are rated +1%).
function deltaIn(id, ...slotLists) {
  let best = null;
  for (const l of slotLists) {
    if (!l || !l.length) continue;
    const top = Math.max(...l.map((x) => x.delta));
    for (const x of l) if (x.id === id) { const behind = Math.round((top - x.delta) * 100) / 100; if (best === null || behind < best) best = behind; }
  }
  return best;
}
// wowtbc enchant ids are an item or spell id; the armory gives effect ids
function enchantEffects(wowtbcIds) {
  const out = new Set();
  for (const id of wowtbcIds) {
    for (const e of all(`SELECT effect_id FROM wow_enchants WHERE item_id = ? OR spell_id = ? OR effect_id = ? OR ',' || apply_spells || ',' LIKE ?`, id, id, id, `%,${id},%`)) out.add(e.effect_id);
  }
  return out;
}

// ---------- best gear and score ----------
function itemName(id) { return get('SELECT name, quality FROM wow_items WHERE id = ?', id) || {}; }

// characterId, specId -> { score, gear_score, enchant_score, slots: [...], spec, checked_at, seen } or { score: null, reason }
function evaluate(characterId, specId) {
  const L = specId && lists(specId);
  const c = get('SELECT id, gear_checked_at FROM characters WHERE id = ?', characterId);
  if (!c) return null;
  const seen = all('SELECT slot, item_id, enchant_id, payload, last_seen FROM gear_seen WHERE character_id = ? ORDER BY last_seen DESC', characterId);
  if (!L) {
    const any = get("SELECT 1 FROM bis_slots WHERE source = ? LIMIT 1", SOURCE);
    return { score: null, seen: seen.length, reason: any ? 'No wowtbc.gg BiS list for this spec yet.'
      : "The BiS lists haven't been read with their % values yet. An admin can run Admin → Game data → Refresh BiS (it also happens by itself within a day)." };
  }
  if (!seen.length) return { score: null, reason: "Their gear hasn't been read from the armory yet. Check them on the armory (refresh on the Characters page).", seen: 0 };
  const current = new Set(seen.filter((s) => s.last_seen === c.gear_checked_at).map((s) => `${s.slot}:${s.item_id}`));
  const pool = (...slots) => {
    // each item once (the most recent copy), from any of these armory slots
    const m = new Map();
    for (const s of seen) if (slots.includes(s.slot) && !m.has(s.item_id)) m.set(s.item_id, s);
    return [...m.values()];
  };
  const pick = (cands, slotLists) => cands.map((s) => ({ s, delta: deltaIn(s.item_id, ...slotLists) }))
    .sort((a, b) => (a.delta ?? 1e9) - (b.delta ?? 1e9) || (b.s.last_seen > a.s.last_seen ? 1 : -1));
  const slots = [];
  const add = (armorySlot, choice, slotLists) => {
    const delta = choice ? choice.delta : null;
    // lists without sim %s (healers) rank by place: say which place rather than a made-up %
    const position = choice ? slotLists.filter(Boolean).flat().filter((x) => x.id === choice.s.item_id && x.position).map((x) => x.position).sort((a, b) => a - b)[0] || null : null;
    const bestIds = [...new Set(slotLists.filter(Boolean).flatMap((l) => { const top = Math.max(...l.map((x) => x.delta)); return l.filter((x) => x.delta === top).map((x) => x.id); }))];
    slots.push({
      slot: armorySlot, label: LABEL[armorySlot],
      item: choice ? { id: choice.s.item_id, ...itemName(choice.s.item_id), wearing: current.has(`${choice.s.slot}:${choice.s.item_id}`) } : null,
      entry: choice?.s || null, delta, position, score: choice ? slotScore(delta) : 0,
      status: !choice ? 'empty' : delta === null ? 'off-list' : delta === 0 ? 'bis' : 'alt',
      bis: bestIds.slice(0, 6).map((id) => ({ id, ...itemName(id) })),
      weight: 1,
    });
  };
  // single slots
  for (const [armory, list] of Object.entries(SLOT)) {
    const l = L.gear.get(list);
    if (!l) continue;
    add(armory, pick(pool(armory), [l])[0] || null, [l]);
  }
  // pairs: the best two different items seen in either slot, against both lists
  for (const [a, b, la, lb] of [['FINGER_1', 'FINGER_2', 'finger 1', 'finger 2'], ['TRINKET_1', 'TRINKET_2', 'trinket 1', 'trinket 2']]) {
    const lists2 = [L.gear.get(la), L.gear.get(lb)].filter(Boolean);
    if (!lists2.length) continue;
    const ranked = pick(pool(a, b), lists2);
    add(a, ranked[0] || null, lists2);
    add(b, ranked[1] || null, lists2);
  }
  // weapons: the best two-hander alone, or the best one-hander plus off hand, whichever scores higher
  const wl = L.gear.get('weapon');
  if (wl) {
    const ol = L.gear.get('off hand');
    const hand = (s) => get('SELECT hand_type FROM wow_items WHERE id = ?', s.s.item_id)?.hand_type;
    const offs = ol ? pick(pool('OFF_HAND'), [ol]) : [];
    // when the item data doesn't say how a weapon is held (often brand-new items), assume what fits them: a two-hander if
    // they've never been seen with an off hand, otherwise a one-hander
    const neverOff = !pool('OFF_HAND').length;
    const isTwo = (m) => { const h = hand(m); return h === TWO_HAND || (!h && neverOff); };
    const mains = pick(pool('MAIN_HAND'), [wl]);
    const twoH = mains.find(isTwo) || null;
    const oneH = mains.find((m) => !isTwo(m)) || null;
    const twoScore = twoH ? slotScore(twoH.delta) * 2 : -1;
    const oneScore = ol ? (oneH ? slotScore(oneH.delta) : 0) + (offs[0] ? slotScore(offs[0].delta) : 0) : -1;
    if (twoH && (twoScore >= oneScore || !ol)) {
      add('MAIN_HAND', twoH, [wl]);
      slots[slots.length - 1].weight = 2; // a two-hander fills both hands
      slots[slots.length - 1].two_hand = true;
    } else {
      add('MAIN_HAND', oneH || mains[0] || null, [wl]);
      if (ol) add('OFF_HAND', offs[0] || null, [ol]);
    }
  }
  // enchants on the chosen items
  for (const s of slots) {
    const want = L.enchants.get(ENCHANT_SLOT[s.slot]);
    if (!want || !want.length) continue;
    const effects = enchantEffects(want.map((x) => x.id));
    const have = s.entry?.enchant_id || null;
    const wantName = want.map((x) => get(`SELECT name FROM wow_enchants WHERE item_id = ? OR spell_id = ? OR effect_id = ? OR ',' || apply_spells || ',' LIKE ?`, x.id, x.id, x.id, `%,${x.id},%`)?.name).find(Boolean) || `Enchant ${want[0].id}`;
    const haveName = have ? (get('SELECT name FROM wow_enchants WHERE effect_id = ?', have)?.name
      || (s.entry?.payload ? (JSON.parse(s.entry.payload).enchantments || []).find((e) => e.enchantment_id === have)?.display_string : null) || `Enchant ${have}`) : null;
    s.enchant = { want: wantName, have: haveName, ok: !!have && effects.has(have), score: have && effects.has(have) ? 100 : 0 };
  }
  const wsum = slots.reduce((a, s) => a + s.weight, 0);
  const gearScore = wsum ? slots.reduce((a, s) => a + s.score * s.weight, 0) / wsum : 0;
  const ench = slots.filter((s) => s.enchant);
  const enchScore = ench.length ? ench.reduce((a, s) => a + s.enchant.score, 0) / ench.length : null;
  const score = Math.round(enchScore === null ? gearScore : gearScore * GEAR_WEIGHT + enchScore * (1 - GEAR_WEIGHT));
  return {
    score, gear_score: Math.round(gearScore), enchant_score: enchScore === null ? null : Math.round(enchScore),
    slots: slots.map(({ entry, ...s }) => s), checked_at: c.gear_checked_at, seen: seen.length,
    rules: { penalty_per_pct: penalty(), gear_weight: GEAR_WEIGHT },
  };
}

// the best set as armory items, for the sims (falls back to what they wear now for slots with nothing better)
function bestEquipped(characterId, specId) {
  const r = specId && evaluate(characterId, specId);
  const seen = all('SELECT slot, item_id, payload, last_seen FROM gear_seen WHERE character_id = ? ORDER BY last_seen DESC', characterId);
  const latest = get('SELECT gear_checked_at FROM characters WHERE id = ?', characterId)?.gear_checked_at;
  const out = new Map();
  for (const s of seen) if (s.last_seen === latest && s.payload) out.set(s.slot, JSON.parse(s.payload));
  if (r && r.slots) {
    for (const s of r.slots) {
      if (!s.item || s.status === 'off-list') continue; // nothing on the list: keep what they wear
      const row = seen.find((x) => x.item_id === s.item.id && x.payload);
      if (!row) continue;
      const it = JSON.parse(row.payload);
      out.set(s.slot, { ...it, slot: { ...(it.slot || {}), type: s.slot } });
      if (s.two_hand) out.delete('OFF_HAND');
    }
  }
  return [...out.values()];
}

// the spec to score a character as: their main spec; without one, the spec the armory reports; failing that, whichever
// of their class's specs their gear scores best for. guessed = true when it isn't their main spec.
function scoreSpec(c) {
  if (c.main_spec_id) return { spec_id: c.main_spec_id, guessed: false };
  if (c.armory_spec) {
    const s = get('SELECT id FROM specs WHERE class_id = ? AND lower(name) = lower(?)', c.class_id, String(c.armory_spec).trim());
    if (s) return { spec_id: s.id, guessed: true, why: 'the spec the armory shows' };
  }
  let best = null;
  for (const s of all('SELECT id FROM specs WHERE class_id = ?', c.class_id)) {
    const r = evaluate(c.id, s.id);
    if (r && r.score !== null && (!best || r.score > best.score)) best = { spec_id: s.id, score: r.score };
  }
  return best ? { spec_id: best.spec_id, guessed: true, why: 'the spec their gear suits best' } : { spec_id: null, guessed: true };
}
// scores for several characters at once: { id: { score, spec_id, guessed } }
function scores(characterIds) {
  const out = {};
  for (const id of characterIds) {
    const c = get('SELECT id, class_id, main_spec_id, armory_spec FROM characters WHERE id = ?', id);
    if (!c) continue;
    const sp = scoreSpec(c);
    const r = sp.spec_id ? evaluate(id, sp.spec_id) : null;
    out[id] = { score: r ? r.score : null, spec_id: sp.spec_id, guessed: sp.guessed };
  }
  return out;
}

module.exports = { record, fetchEquipment, evaluate, bestEquipped, scores, scoreSpec, clearLists, slotScore, ORDER };

// ---------- keeping it current ----------
// Re-check every character on the armory (profile and gear) on a schedule an admin sets (Admin → Game data; default
// hourly, 0 = off), one at a time and spaced out, so best gear and scores keep up without anyone pressing refresh.
// Characters checked within the last 3/4 of the interval (e.g. by a refresh) are skipped.
const DEFAULT_HOURS = 1;
const hours = () => { const v = Number(require('./db').getSettings().gear_recheck_hours); return Number.isFinite(v) && v >= 0 ? v : DEFAULT_HOURS; };
const status = { running: false, started_at: null, finished_at: null, checked: 0, failed: 0, total: 0 };
let timer = null;
async function recheckAll({ force = false } = {}) {
  if (status.running || !require('./armory').enabled()) return status;
  const h = hours() || 1;
  const cutoff = new Date(Date.now() - (force ? 0 : h * 0.75 * 3600e3)).toISOString();
  const due = all("SELECT id FROM characters WHERE level IS NOT NULL AND (gear_checked_at IS NULL OR gear_checked_at < ?) ORDER BY COALESCE(gear_checked_at, '') LIMIT 400", cutoff);
  Object.assign(status, { running: true, started_at: new Date().toISOString(), checked: 0, failed: 0, total: due.length });
  try {
    for (const c of due) {
      try { await require('./service').syncCharacter(c.id); status.checked++; } catch { status.failed++; } // not on the armory, or the API is down: next time
      await new Promise((r) => setTimeout(r, 2500));
    }
    if (due.length) console.log(`[gear] re-checked ${status.checked}/${due.length} characters on the armory`);
  } finally { Object.assign(status, { running: false, finished_at: new Date().toISOString() }); }
  return status;
}
// due when the interval has passed since the last run finished (checked every 5 minutes, so a new setting applies soon)
function tick() {
  const h = hours();
  if (!h || status.running) return;
  const last = status.finished_at ? Date.parse(status.finished_at) : 0;
  if (Date.now() - last >= h * 3600e3) recheckAll().catch(() => {});
}
function start() {
  if (timer) return;
  setTimeout(tick, 3 * 60e3);
  timer = setInterval(tick, 5 * 60e3);
}
module.exports.start = start;
module.exports.recheckAll = recheckAll;
module.exports.recheckStatus = () => ({ ...status, hours: hours(), next_at: hours() && status.finished_at ? new Date(Date.parse(status.finished_at) + hours() * 3600e3).toISOString() : null });
