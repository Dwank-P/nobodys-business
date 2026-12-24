'use strict';
// Live strategy boards: real-time shared maps (Server-Sent Events), saved strategies and backdrop images.
//
// Anyone (signed in or not) can list and watch live boards. Viewers can ask to draw; the board owner
// approves or denies. Each browser tab identifies itself with a random "client key" it keeps for the tab.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { all, get, run, DATA_DIR, getSettings, setSetting, audit } = require('./db');
const { hasRole } = require('./auth');

const router = express.Router();
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

class HttpError extends Error { constructor(s, m) { super(m); this.status = s; } }
const int = (v) => (v === undefined || v === null || v === '' ? null : Number.parseInt(v, 10));
const str = (v, max = 200) => (v == null ? '' : String(v).slice(0, max).trim());
const rid = () => crypto.randomBytes(6).toString('hex');
const hashKey = (k) => crypto.createHash('sha256').update(String(k)).digest('hex').slice(0, 12);

const BUILTIN = [
  { key: 'builtin:onyxia', name: "Onyxia's Lair (stylised)", match: 'ony' },
  { key: 'builtin:barrow', name: 'Barrow Deeps (stylised)', match: 'barrow' },
  { key: 'builtin:hyjal', name: 'Hyjal Summit (stylised)', match: 'hyjal' },
  { key: 'builtin:arena', name: 'Open arena', match: '' },
  { key: 'builtin:grid', name: 'Blank grid', match: '' },
];
const TOKEN_TYPES = new Set(['boss', 'add', 'tank', 'healer', 'melee', 'ranged', 'skull', 'cross', 'square', 'moon', 'triangle', 'diamond', 'circle', 'star', 'text']);
const COLORS = /^#[0-9a-f]{6}$/i;
const LIMITS = { tokens: 300, strokes: 1500, points: 3000 };

function backdropUrl(key) {
  if (!key) return '/img/maps/arena.svg';
  if (key.startsWith('builtin:')) return `/img/maps/${key.slice(8).replace(/[^a-z]/g, '')}.svg`;
  if (key.startsWith('upload:')) {
    const b = get('SELECT filename FROM backdrops WHERE id = ?', int(key.slice(7)));
    return b ? `/uploads/${b.filename}` : '/img/maps/arena.svg';
  }
  return '/img/maps/arena.svg';
}

// ---------- Sanitising board data ----------
const clamp = (n) => Math.min(1.2, Math.max(-0.2, Math.round(Number(n) * 10000) / 10000 || 0));
function cleanToken(t) {
  if (!t || !TOKEN_TYPES.has(t.type)) throw new HttpError(400, 'Bad token.');
  return { id: str(t.id, 24) || rid(), type: t.type, x: clamp(t.x), y: clamp(t.y), label: str(t.label, 40), size: Math.min(3, Math.max(0.5, Number(t.size) || 1)) };
}
function cleanStroke(s) {
  if (!s || !Array.isArray(s.points) || s.points.length < 1) throw new HttpError(400, 'Bad stroke.');
  return {
    id: str(s.id, 24) || rid(),
    color: COLORS.test(s.color) ? s.color : '#ff4d4d',
    width: Math.min(24, Math.max(1, Number(s.width) || 4)),
    arrow: !!s.arrow,
    points: s.points.slice(0, LIMITS.points).map((p) => [clamp(p[0]), clamp(p[1])]),
  };
}
function cleanData(d) {
  const tokens = (Array.isArray(d?.tokens) ? d.tokens : []).slice(0, LIMITS.tokens).map(cleanToken);
  const strokes = (Array.isArray(d?.strokes) ? d.strokes : []).slice(0, LIMITS.strokes).map(cleanStroke);
  return { tokens, strokes };
}

// ---------- Live sessions (in memory) ----------
const boards = new Map(); // id -> board
let nextId = 1;

function newBoard({ owner, title, instanceId, backdrop, data, strategyId, bossId }) {
  const id = String(nextId++) + rid().slice(0, 4);
  const boss = bossId ? get('SELECT * FROM bosses WHERE id = ?', bossId) : null;
  const inst = (boss?.instance_id || instanceId) ? get('SELECT * FROM instances WHERE id = ?', boss?.instance_id || instanceId) : null;
  const b = {
    id, title: title || (boss ? `${boss.name} plan` : inst ? `${inst.name} plan` : 'Strategy plan'), instance_id: inst?.id || null, instance_name: inst?.name || null,
    boss_id: boss?.id || null, boss_name: boss?.name || null,
    owner_id: owner.id, owner_name: owner.display_name, backdrop: backdrop || 'builtin:arena', strategy_id: strategyId || null,
    tokens: new Map(), strokes: [], editors: new Map(), // keyHash -> name
    requests: new Map(), // keyHash -> {name, at}
    clients: new Set(), history: [], version: 0,
    created_at: Date.now(), last_activity: Date.now(), owner_seen: Date.now(),
  };
  for (const t of data?.tokens || []) b.tokens.set(t.id, t);
  b.strokes = data?.strokes || [];
  boards.set(id, b);
  return b;
}

function snapshot(b) {
  return { tokens: [...b.tokens.values()], strokes: b.strokes };
}
function publicInfo(b) {
  const viewers = new Set([...b.clients].map((c) => c.keyHash)).size;
  return {
    id: b.id, title: b.title, instance_id: b.instance_id, instance_name: b.instance_name, boss_id: b.boss_id, boss_name: b.boss_name, owner_id: b.owner_id, owner_name: b.owner_name,
    backdrop: b.backdrop, backdrop_url: backdropUrl(b.backdrop), strategy_id: b.strategy_id, viewers,
    editors: [...b.editors.entries()].map(([k, name]) => ({ id: k, name })),
    requests: [...b.requests.entries()].map(([k, r]) => ({ id: k, name: r.name })),
    owner_online: [...b.clients].some((c) => c.isOwner), created_at: new Date(b.created_at).toISOString(),
    token_count: b.tokens.size, stroke_count: b.strokes.length,
  };
}

function send(client, event, data) {
  try { client.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); } catch { /* closed */ }
}
function broadcast(b, event, data) { for (const c of b.clients) send(c, event, data); }
function broadcastMeta(b) {
  const info = publicInfo(b);
  for (const c of b.clients) send(c, 'meta', { ...info, you: roleFor(b, c.keyHash, c.isOwner) });
}
function roleFor(b, keyHash, isOwner) {
  if (isOwner) return 'owner';
  if (b.editors.has(keyHash)) return 'editor';
  if (b.requests.has(keyHash)) return 'requested';
  return 'viewer';
}

function getBoard(id) {
  const b = boards.get(String(id));
  if (!b) throw new HttpError(404, 'That live board has ended.');
  return b;
}
const isOwner = (req, b) => !!req.user && (req.user.id === b.owner_id || hasRole(req.user, 'admin'));

// Apply one op; returns list of events to broadcast and pushes undo info into history.
function applyOp(b, op, authorHash, authorName) {
  const out = [];
  const record = (undo) => { b.history.push({ author: authorHash, undo }); if (b.history.length > 400) b.history.shift(); };
  switch (op.t) {
    case 'token.upsert': {
      const t = cleanToken(op.token);
      const prev = b.tokens.get(t.id);
      if (!prev && b.tokens.size >= LIMITS.tokens) throw new HttpError(400, 'Too many tokens on this board.');
      b.tokens.set(t.id, t);
      out.push({ t: 'token.upsert', token: t });
      if (!prev) record([{ t: 'token.remove', id: t.id }]);
      else if (op.final && op.from) record([{ t: 'token.upsert', token: { ...prev, x: clamp(op.from.x), y: clamp(op.from.y) } }]);
      else if (op.final && (prev.label !== t.label || prev.size !== t.size)) record([{ t: 'token.upsert', token: prev }]);
      break;
    }
    case 'token.remove': {
      const prev = b.tokens.get(String(op.id));
      if (!prev) break;
      b.tokens.delete(prev.id);
      out.push({ t: 'token.remove', id: prev.id });
      record([{ t: 'token.upsert', token: prev }]);
      break;
    }
    case 'stroke.add': {
      if (b.strokes.length >= LIMITS.strokes) throw new HttpError(400, 'Too many drawings. Clear some first.');
      const s = cleanStroke(op.stroke);
      b.strokes = b.strokes.filter((x) => x.id !== s.id).concat(s);
      out.push({ t: 'stroke.add', stroke: s });
      record([{ t: 'stroke.remove', id: s.id }]);
      break;
    }
    case 'stroke.remove': {
      const prev = b.strokes.find((x) => x.id === String(op.id));
      if (!prev) break;
      b.strokes = b.strokes.filter((x) => x.id !== prev.id);
      out.push({ t: 'stroke.remove', id: prev.id });
      record([{ t: 'stroke.add', stroke: prev }]);
      break;
    }
    case 'clear': {
      const prev = snapshot(b);
      b.strokes = [];
      if (op.what === 'all') b.tokens.clear();
      out.push({ t: 'reset', state: snapshot(b) });
      record([{ t: 'reset', state: prev }]);
      break;
    }
    case 'background': {
      const key = str(op.backdrop, 40);
      if (!/^(builtin:[a-z]+|upload:\d+)$/.test(key)) throw new HttpError(400, 'Bad backdrop.');
      const prev = b.backdrop;
      b.backdrop = key;
      out.push({ t: 'background', backdrop: key, url: backdropUrl(key) });
      record([{ t: 'background', backdrop: prev }]);
      break;
    }
    case 'reset': {
      const d = cleanData(op.state);
      b.tokens = new Map(d.tokens.map((t) => [t.id, t]));
      b.strokes = d.strokes;
      out.push({ t: 'reset', state: snapshot(b) });
      break;
    }
    case 'undo': {
      let idx = -1;
      for (let i = b.history.length - 1; i >= 0; i--) if (b.history[i].author === authorHash) { idx = i; break; }
      if (idx < 0) break;
      const [h] = b.history.splice(idx, 1);
      for (const u of h.undo) {
        // apply the inverse without recording it in history
        const len = b.history.length;
        out.push(...applyOp(b, u, authorHash, authorName));
        b.history.length = len;
      }
      break;
    }
    default: throw new HttpError(400, 'Unknown action.');
  }
  return out;
}

// Housekeeping: end boards that nobody has used for a while
setInterval(() => {
  const now = Date.now();
  for (const b of boards.values()) {
    const ownerOnline = [...b.clients].some((c) => c.isOwner);
    if (ownerOnline) b.owner_seen = now;
    if (now - b.owner_seen > 20 * 60e3 || now - b.last_activity > 6 * 3600e3) endBoard(b, 'The owner left, so this board has ended.');
  }
}, 60e3).unref();
// Keep SSE connections alive through proxies
setInterval(() => { for (const b of boards.values()) for (const c of b.clients) { try { c.res.write(': ping\n\n'); } catch { /* */ } } }, 25e3).unref();

function endBoard(b, reason = 'The owner ended this board.') {
  broadcast(b, 'end', { reason });
  for (const c of b.clients) { try { c.res.end(); } catch { /* */ } }
  boards.delete(b.id);
}

// ================= Routes: live boards =================
router.get('/live', (req, res) => {
  res.json([...boards.values()].sort((a, b) => b.created_at - a.created_at).map(publicInfo));
});

router.post('/live', (req, res) => {
  if (!req.user || !hasRole(req.user, 'member')) throw new HttpError(401, 'Sign in to start a board.');
  const mine = [...boards.values()].filter((b) => b.owner_id === req.user.id);
  if (mine.length >= 3) throw new HttpError(409, 'You already have 3 live boards open. End one first.');
  let data = { tokens: [], strokes: [] };
  let backdrop = str(req.body.backdrop, 40) || null;
  let instanceId = int(req.body.instance_id);
  let bossId = int(req.body.boss_id);
  let title = str(req.body.title, 80);
  let strategyId = null;
  if (req.body.strategy_id) {
    const s = get('SELECT * FROM strategies WHERE id = ?', int(req.body.strategy_id));
    if (!s) throw new HttpError(404, 'Strategy not found.');
    data = cleanData(JSON.parse(s.data));
    backdrop = s.backdrop; instanceId = s.instance_id; bossId = s.boss_id; title = title || s.name; strategyId = s.id;
  }
  if (!backdrop && bossId) backdrop = get('SELECT backdrop FROM bosses WHERE id = ?', bossId)?.backdrop || null;
  if (!backdrop) {
    const inst = instanceId ? get('SELECT * FROM instances WHERE id = ?', instanceId) : null;
    const n = `${inst?.short || ''} ${inst?.name || ''}`.toLowerCase();
    backdrop = (BUILTIN.find((x) => x.match && n.includes(x.match)) || BUILTIN[3]).key;
  }
  const b = newBoard({ owner: req.user, title, instanceId, backdrop, data, strategyId, bossId });
  if (req.body.key) b.ownerKeyHash = hashKey(req.body.key);
  res.status(201).json(publicInfo(b));
});

router.get('/live/:id', (req, res) => {
  const b = getBoard(req.params.id);
  res.json({ ...publicInfo(b), state: snapshot(b) });
});

router.get('/live/:id/stream', (req, res) => {
  const b = getBoard(req.params.id);
  const key = str(req.query.k, 80);
  if (key.length < 16) throw new HttpError(400, 'Missing client key.');
  const client = { res, keyHash: hashKey(key), isOwner: isOwner(req, b), name: req.user?.display_name || str(req.query.n, 24) || 'Guest' };
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write('retry: 3000\n\n');
  b.clients.add(client);
  send(client, 'state', { ...publicInfo(b), you: roleFor(b, client.keyHash, client.isOwner), state: snapshot(b) });
  broadcastMeta(b);
  req.on('close', () => { b.clients.delete(client); if (boards.has(b.id)) broadcastMeta(b); });
});

router.post('/live/:id/request', (req, res) => {
  const b = getBoard(req.params.id);
  const key = str(req.body.key, 80);
  if (key.length < 16) throw new HttpError(400, 'Missing client key.');
  const name = req.user?.display_name || str(req.body.name, 24);
  if (!name) throw new HttpError(400, 'Enter a name so the owner knows who is asking.');
  const kh = hashKey(key);
  if (!b.editors.has(kh)) b.requests.set(kh, { name: req.user ? name : `${name} (guest)`, at: Date.now() });
  broadcastMeta(b);
  res.json({ ok: true });
});

router.post('/live/:id/approve', (req, res) => {
  const b = getBoard(req.params.id);
  if (!isOwner(req, b)) throw new HttpError(403, 'Only the board owner can approve.');
  const r = b.requests.get(String(req.body.id));
  if (r) { b.editors.set(String(req.body.id), r.name); b.requests.delete(String(req.body.id)); }
  broadcastMeta(b);
  res.json({ ok: true });
});
router.post('/live/:id/deny', (req, res) => {
  const b = getBoard(req.params.id);
  if (!isOwner(req, b)) throw new HttpError(403, 'Only the board owner can do that.');
  b.requests.delete(String(req.body.id));
  b.editors.delete(String(req.body.id));
  broadcastMeta(b);
  res.json({ ok: true });
});

router.post('/live/:id/ops', (req, res) => {
  const b = getBoard(req.params.id);
  const key = str(req.body.key, 80);
  const kh = hashKey(key);
  const owner = isOwner(req, b);
  if (!owner && !b.editors.has(kh)) throw new HttpError(403, 'Ask the owner for permission to draw.');
  const name = owner ? (req.user.display_name) : b.editors.get(kh);
  const ops = Array.isArray(req.body.ops) ? req.body.ops.slice(0, 50) : [];
  const events = [];
  for (const op of ops) events.push(...applyOp(b, op, kh, name));
  if (events.length) {
    b.version++;
    b.last_activity = Date.now();
    broadcast(b, 'ops', { by: kh, name, ops: events, v: b.version });
  }
  res.json({ ok: true, v: b.version });
});

router.patch('/live/:id', (req, res) => {
  const b = getBoard(req.params.id);
  if (!isOwner(req, b)) throw new HttpError(403, 'Only the board owner can do that.');
  if (req.body.title) b.title = str(req.body.title, 80);
  if (req.body.boss_id !== undefined) {
    const boss = int(req.body.boss_id) ? get('SELECT * FROM bosses WHERE id = ?', int(req.body.boss_id)) : null;
    b.boss_id = boss?.id || null; b.boss_name = boss?.name || null;
    if (boss) {
      const inst = get('SELECT * FROM instances WHERE id = ?', boss.instance_id);
      b.instance_id = inst?.id || null; b.instance_name = inst?.name || null;
      if (boss.backdrop) {
        b.backdrop = boss.backdrop;
        b.version++;
        broadcast(b, 'ops', { by: 'owner', name: req.user.display_name, ops: [{ t: 'background', backdrop: b.backdrop, url: backdropUrl(b.backdrop) }], v: b.version });
      }
    }
  }
  broadcastMeta(b);
  res.json(publicInfo(b));
});

router.delete('/live/:id', (req, res) => {
  const b = getBoard(req.params.id);
  if (!isOwner(req, b)) throw new HttpError(403, 'Only the board owner can end it.');
  endBoard(b);
  res.json({ ok: true });
});

// Save the live board as a strategy (new, or overwrite the one it was loaded from)
router.post('/live/:id/save', (req, res) => {
  const b = getBoard(req.params.id);
  if (!req.user || !hasRole(req.user, 'member')) throw new HttpError(401, 'Sign in to save strategies.');
  if (!isOwner(req, b) && !b.editors.has(hashKey(req.body.key))) throw new HttpError(403, 'Only the owner or approved drawers can save.');
  const name = str(req.body.name, 80) || b.title;
  const data = JSON.stringify(snapshot(b));
  let id = int(req.body.overwrite) ? b.strategy_id : null;
  if (id) {
    const s = get('SELECT * FROM strategies WHERE id = ?', id);
    if (!s || (s.created_by !== req.user.id && !hasRole(req.user, 'raid_leader'))) id = null;
  }
  if (id) run("UPDATE strategies SET name = ?, instance_id = ?, boss_id = ?, backdrop = ?, data = ?, updated_at = datetime('now') WHERE id = ?", name, b.instance_id, b.boss_id, b.backdrop, data, id);
  else id = Number(run('INSERT INTO strategies (name, instance_id, boss_id, backdrop, data, created_by) VALUES (?,?,?,?,?,?)', name, b.instance_id, b.boss_id, b.backdrop, data, req.user.id).lastInsertRowid);
  b.strategy_id = id; b.title = name;
  broadcastMeta(b);
  res.json({ id, name });
});

// ================= Saved strategies =================
router.get('/strategies', (req, res) => {
  const rows = all(`SELECT s.id, s.name, s.instance_id, s.boss_id, s.backdrop, s.created_by, s.updated_at, s.data, i.name AS instance_name, bo.name AS boss_name, bo.sort AS boss_sort, u.display_name AS author
    FROM strategies s LEFT JOIN instances i ON i.id = s.instance_id LEFT JOIN bosses bo ON bo.id = s.boss_id LEFT JOIN users u ON u.id = s.created_by
    ORDER BY i.sort, bo.sort, s.updated_at DESC`);
  res.json(rows.map((r) => {
    const d = JSON.parse(r.data);
    delete r.data;
    return { ...r, backdrop_url: backdropUrl(r.backdrop), token_count: d.tokens.length, stroke_count: d.strokes.length };
  }));
});
router.get('/strategies/:id', (req, res) => {
  const s = get('SELECT * FROM strategies WHERE id = ?', int(req.params.id));
  if (!s) throw new HttpError(404, 'Strategy not found.');
  res.json({ ...s, data: JSON.parse(s.data), backdrop_url: backdropUrl(s.backdrop) });
});
router.patch('/strategies/:id', (req, res) => {
  if (!req.user) throw new HttpError(401, 'Please sign in.');
  const s = get('SELECT * FROM strategies WHERE id = ?', int(req.params.id));
  if (!s) throw new HttpError(404, 'Strategy not found.');
  if (s.created_by !== req.user.id && !hasRole(req.user, 'raid_leader')) throw new HttpError(403, 'Not your strategy.');
  run("UPDATE strategies SET name = ?, instance_id = ?, updated_at = datetime('now') WHERE id = ?", str(req.body.name, 80) || s.name, req.body.instance_id !== undefined ? int(req.body.instance_id) : s.instance_id, s.id);
  res.json({ ok: true });
});
router.delete('/strategies/:id', (req, res) => {
  if (!req.user) throw new HttpError(401, 'Please sign in.');
  const s = get('SELECT * FROM strategies WHERE id = ?', int(req.params.id));
  if (!s) throw new HttpError(404, 'Strategy not found.');
  if (s.created_by !== req.user.id && !hasRole(req.user, 'raid_leader')) throw new HttpError(403, 'Not your strategy.');
  run('DELETE FROM strategies WHERE id = ?', s.id);
  res.json({ ok: true });
});

// ================= Bosses =================
const canManageBosses = (req) => !!req.user && hasRole(req.user, 'raid_leader');
const bossOut = (b) => ({ ...b, backdrop_url: b.backdrop ? backdropUrl(b.backdrop) : null });

router.get('/bosses', (req, res) => {
  if (!req.user) throw new HttpError(401, 'Please sign in.');
  res.json(all(`SELECT b.*, i.name AS instance_name FROM bosses b JOIN instances i ON i.id = b.instance_id ORDER BY i.sort, i.name, b.sort, b.id`).map(bossOut));
});
router.post('/bosses', (req, res) => {
  if (!canManageBosses(req)) throw new HttpError(403, 'Raid leaders can manage bosses.');
  const inst = get('SELECT * FROM instances WHERE id = ?', int(req.body.instance_id));
  if (!inst) throw new HttpError(400, 'Pick a raid.');
  const name = str(req.body.name, 60);
  if (!name) throw new HttpError(400, 'Give the boss a name.');
  const sort = (get('SELECT MAX(sort) m FROM bosses WHERE instance_id = ?', inst.id)?.m ?? -1) + 1;
  const r = run('INSERT INTO bosses (instance_id, name, sort) VALUES (?,?,?)', inst.id, name, sort);
  res.status(201).json(bossOut(get('SELECT * FROM bosses WHERE id = ?', r.lastInsertRowid)));
});
router.patch('/bosses/:id', (req, res) => {
  if (!canManageBosses(req)) throw new HttpError(403, 'Raid leaders can manage bosses.');
  const b = get('SELECT * FROM bosses WHERE id = ?', int(req.params.id));
  if (!b) throw new HttpError(404, 'Boss not found.');
  let backdrop = b.backdrop;
  if (req.body.backdrop !== undefined) {
    backdrop = str(req.body.backdrop, 40) || null;
    if (backdrop && !/^(builtin:[a-z]+|upload:\d+)$/.test(backdrop)) throw new HttpError(400, 'Bad map image.');
  }
  run('UPDATE bosses SET name = ?, notes = ?, backdrop = ? WHERE id = ?',
    str(req.body.name, 60) || b.name, req.body.notes !== undefined ? str(req.body.notes, 500) || null : b.notes, backdrop, b.id);
  res.json(bossOut(get('SELECT * FROM bosses WHERE id = ?', b.id)));
});
router.post('/bosses/reorder', (req, res) => {
  if (!canManageBosses(req)) throw new HttpError(403, 'Raid leaders can manage bosses.');
  (Array.isArray(req.body.ids) ? req.body.ids : []).forEach((id, i) => run('UPDATE bosses SET sort = ? WHERE id = ?', i, int(id)));
  res.json({ ok: true });
});
router.delete('/bosses/:id', (req, res) => {
  if (!canManageBosses(req)) throw new HttpError(403, 'Raid leaders can manage bosses.');
  const b = get('SELECT * FROM bosses WHERE id = ?', int(req.params.id));
  if (b?.npc_id) {
    const ign = new Set(JSON.parse(getSettings().boss_ignored_npcs || '[]'));
    ign.add(b.npc_id);
    setSetting('boss_ignored_npcs', JSON.stringify([...ign]));
  }
  if (b) { // so the built-in list of known bosses doesn't add it back either
    const ign = new Set(JSON.parse(getSettings().boss_ignored_names || '[]'));
    ign.add(`${b.instance_id}:${b.name.toLowerCase()}`);
    setSetting('boss_ignored_names', JSON.stringify([...ign]));
  }
  run('DELETE FROM bosses WHERE id = ?', int(req.params.id));
  res.json({ ok: true });
});

// ---- Boss page: map, notes, loot with BiS ranks ----
const isLeader = (req) => !!req.user && hasRole(req.user, 'raid_leader');
router.get('/bosses/:id/detail', (req, res) => {
  if (!req.user) throw new HttpError(401, 'Please sign in.');
  const b = get('SELECT b.*, i.name AS instance_name, i.size AS instance_size, i.zone_id FROM bosses b JOIN instances i ON i.id = b.instance_id WHERE b.id = ?', int(req.params.id));
  if (!b) throw new HttpError(404, 'Boss not found.');
  const leader = isLeader(req);
  const notes = all(`SELECT n.*, u.display_name AS author FROM boss_notes n LEFT JOIN users u ON u.id = n.user_id
    WHERE n.boss_id = ? AND n.kind = 'leader' ${leader ? '' : 'AND n.private = 0'} ORDER BY n.created_at`, b.id).map((n) => ({ ...n, private: !!n.private }));
  const mine = get("SELECT * FROM boss_notes WHERE boss_id = ? AND kind = 'personal' AND user_id = ?", b.id, req.user.id);
  const ds = require('./datasync');
  const bisSource = ds.SOURCES.includes(req.query.source) ? req.query.source : ds.defaultSource();
  let loot = [];
  if (b.npc_id) {
    loot = all(`SELECT i.* FROM item_drops d JOIN wow_items i ON i.id = d.item_id WHERE d.npc_id = ? GROUP BY i.id ORDER BY i.quality DESC, i.type, i.name`, b.npc_id);
    const bis = loot.length ? all(`SELECT bs.item_id, bs.tier, bs.label, s.id AS spec_id, s.name AS spec_name, s.role, c.name AS class_name, c.color AS class_color
      FROM bis_ranks bs JOIN specs s ON s.id = bs.spec_id JOIN classes c ON c.id = s.class_id WHERE bs.source = ? AND bs.item_id IN (${loot.map(() => '?').join(',')})
      ORDER BY bs.tier, c.sort, s.name`, bisSource, ...loot.map((i) => i.id)) : [];
    for (const it of loot) it.bis = bis.filter((x) => x.item_id === it.id);
    // tier: what actually drops is a token; mark the pieces, and list the tokens first with the pieces they turn into
    const tt = require('./tiertokens');
    tt.ensureItems();
    const pieces = tt.piecesIn(loot);
    for (const it of loot) { const t = pieces.get(it.id); if (t) Object.assign(it, { token_id: t.id, token_name: t.name }); }
    // a token a source listed as a drop: shown once, with the tokens worked out from the pieces
    const listedTokens = loot.filter((i) => tt.isToken(i.id)).map((i) => ({ ...tt.token(i.id), pieces: [] }));
    loot = loot.filter((i) => !tt.isToken(i.id));
    const tokens = [...tt.tokensFor(pieces), ...listedTokens.filter((t) => !tt.tokensFor(pieces).some((x) => x.id === t.id))].map((t) => ({ ...get('SELECT * FROM wow_items WHERE id = ?', t.id), token: true, classes: t.classes, slot_type: t.type,
      pieces: t.pieces.map((p) => ({ id: p, name: loot.find((i) => i.id === p)?.name })),
      // on a BiS list for a spec when any of its pieces is
      bis: loot.filter((i) => i.token_id === t.id).flatMap((i) => i.bis) }));
    loot = [...tokens, ...loot];
  }
  const bosses = all('SELECT id, name FROM bosses WHERE instance_id = ? ORDER BY sort, id', b.instance_id);
  res.json({ ...bossOut(b), notes, my_note: mine || null, loot, can_edit_notes: leader, siblings: bosses,
    data_ready: !!get('SELECT 1 FROM wow_items LIMIT 1'), bis_ready: !!get('SELECT 1 FROM bis_ranks WHERE source = ? LIMIT 1', bisSource), bis_source: bisSource });
});
router.get('/bosses-overview', (req, res) => {
  if (!req.user) throw new HttpError(401, 'Please sign in.');
  res.json(all(`SELECT b.*, i.name AS instance_name,
      (SELECT COUNT(DISTINCT item_id) FROM item_drops d WHERE d.npc_id = b.npc_id AND b.npc_id IS NOT NULL) AS loot_count,
      (SELECT COUNT(*) FROM boss_notes n WHERE n.boss_id = b.id AND n.kind = 'leader' ${isLeader(req) ? '' : 'AND n.private = 0'}) AS note_count,
      (SELECT COUNT(*) FROM boss_notes n WHERE n.boss_id = b.id AND n.kind = 'personal' AND n.user_id = ?) AS my_note
    FROM bosses b JOIN instances i ON i.id = b.instance_id ORDER BY i.sort, i.name, b.sort, b.id`, req.user.id).map(bossOut));
});

// Officer notes (shared with everyone, or private to raid leaders and above)
router.post('/bosses/:id/notes', (req, res) => {
  if (!isLeader(req)) throw new HttpError(403, 'Raid leaders and above can add boss notes.');
  const b = get('SELECT id FROM bosses WHERE id = ?', int(req.params.id));
  if (!b) throw new HttpError(404, 'Boss not found.');
  const body = str(req.body.body, 8000);
  if (!body) throw new HttpError(400, 'Write something first.');
  const r = run("INSERT INTO boss_notes (boss_id, user_id, kind, private, title, body) VALUES (?,?,'leader',?,?,?)", b.id, req.user.id, req.body.private ? 1 : 0, str(req.body.title, 80) || null, body);
  res.status(201).json(get('SELECT * FROM boss_notes WHERE id = ?', r.lastInsertRowid));
});
router.patch('/boss-notes/:id', (req, res) => {
  const n = get('SELECT * FROM boss_notes WHERE id = ?', int(req.params.id));
  if (!n) throw new HttpError(404, 'Note not found.');
  if (n.kind === 'personal' ? n.user_id !== req.user?.id : !isLeader(req)) throw new HttpError(403, 'Not allowed.');
  run("UPDATE boss_notes SET title = ?, body = ?, private = ?, updated_at = datetime('now') WHERE id = ?",
    req.body.title !== undefined ? str(req.body.title, 80) || null : n.title, req.body.body !== undefined ? str(req.body.body, 8000) : n.body,
    n.kind === 'leader' && req.body.private !== undefined ? (req.body.private ? 1 : 0) : n.private, n.id);
  res.json(get('SELECT * FROM boss_notes WHERE id = ?', n.id));
});
router.delete('/boss-notes/:id', (req, res) => {
  const n = get('SELECT * FROM boss_notes WHERE id = ?', int(req.params.id));
  if (!n) throw new HttpError(404, 'Note not found.');
  if (n.kind === 'personal' ? n.user_id !== req.user?.id : !isLeader(req)) throw new HttpError(403, 'Not allowed.');
  run('DELETE FROM boss_notes WHERE id = ?', n.id);
  res.json({ ok: true });
});
// Personal note: one per player per boss, only they can see it
router.put('/bosses/:id/my-note', (req, res) => {
  if (!req.user) throw new HttpError(401, 'Please sign in.');
  const b = get('SELECT id FROM bosses WHERE id = ?', int(req.params.id));
  if (!b) throw new HttpError(404, 'Boss not found.');
  const body = str(req.body.body, 8000);
  const ex = get("SELECT id FROM boss_notes WHERE boss_id = ? AND kind = 'personal' AND user_id = ?", b.id, req.user.id);
  if (!body) { if (ex) run('DELETE FROM boss_notes WHERE id = ?', ex.id); return res.json({ ok: true, deleted: true }); }
  if (ex) run("UPDATE boss_notes SET body = ?, updated_at = datetime('now') WHERE id = ?", body, ex.id);
  else run("INSERT INTO boss_notes (boss_id, user_id, kind, body) VALUES (?,?,'personal',?)", b.id, req.user.id, body);
  res.json({ ok: true, updated_at: new Date().toISOString() });
});

// ================= Backdrops =================
router.get('/backdrops', (req, res) => {
  const uploads = all('SELECT b.*, i.name AS instance_name FROM backdrops b LEFT JOIN instances i ON i.id = b.instance_id ORDER BY b.id DESC')
    .map((b) => ({ key: `upload:${b.id}`, id: b.id, name: b.name, instance_id: b.instance_id, instance_name: b.instance_name, url: `/uploads/${b.filename}`, uploaded: true }));
  res.json([...uploads, ...BUILTIN.map((b) => ({ key: b.key, name: b.name, url: backdropUrl(b.key), uploaded: false }))]);
});

// Upload: JSON { name, instance_id, data: "data:image/png;base64,..." }  (max ~6 MB)
router.post('/backdrops', express.json({ limit: '9mb' }), (req, res) => {
  if (!req.user || !hasRole(req.user, 'raid_leader')) throw new HttpError(403, 'Raid leaders can upload map images.');
  const m = String(req.body.data || '').match(/^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/);
  if (!m) throw new HttpError(400, 'Upload a PNG, JPG or WebP image.');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > 6 * 1024 * 1024) throw new HttpError(413, 'Image is too large (max 6 MB).');
  // Check magic bytes so only real images are stored
  const ok = (m[1] === 'png' && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
    || (m[1] === 'jpeg' && buf[0] === 0xff && buf[1] === 0xd8)
    || (m[1] === 'webp' && buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP');
  if (!ok) throw new HttpError(400, 'That file is not a valid image.');
  const filename = `${crypto.randomBytes(12).toString('hex')}.${m[1] === 'jpeg' ? 'jpg' : m[1]}`;
  fs.writeFileSync(path.join(UPLOAD_DIR, filename), buf);
  const r = run('INSERT INTO backdrops (name, instance_id, filename, created_by) VALUES (?,?,?,?)', str(req.body.name, 60) || 'Map image', int(req.body.instance_id), filename, req.user.id);
  res.status(201).json({ key: `upload:${r.lastInsertRowid}`, url: `/uploads/${filename}` });
});
// Site logo. The browser shrinks the picture first and sends two sizes:
// JSON { data: logo (up to 256px), icon: tab icon (64px) } as data URLs, or { remove: true }
function saveImage(dataUrl, prefix, maxBytes, { svg = true } = {}) {
  const m = String(dataUrl || '').match(/^data:image\/(png|jpeg|webp|svg\+xml);base64,([A-Za-z0-9+/=]+)$/);
  if (m && m[1] === 'svg+xml' && !svg) throw new HttpError(400, 'Use a PNG, JPG or WebP picture.');
  if (!m) throw new HttpError(400, 'Upload a PNG, JPG, WebP or SVG image.');
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length > maxBytes) throw new HttpError(413, `Image is too large (max ${Math.round(maxBytes / 1024)} KB after shrinking).`);
  const ext = m[1] === 'jpeg' ? 'jpg' : m[1] === 'svg+xml' ? 'svg' : m[1];
  const text = ext === 'svg' ? buf.toString('utf8') : '';
  const ok = (ext === 'png' && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
    || (ext === 'jpg' && buf[0] === 0xff && buf[1] === 0xd8)
    || (ext === 'webp' && buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP')
    || (ext === 'svg' && /<svg[\s>]/i.test(text) && !/<script|on[a-z]+\s*=|javascript:|<foreignObject/i.test(text));
  if (!ok) throw new HttpError(400, ext === 'svg' ? 'That SVG has scripts in it or isn\'t valid. Use a plain SVG or a PNG.' : 'That file is not a valid image.');
  const filename = `${prefix}-${crypto.randomBytes(8).toString('hex')}.${ext}`;
  fs.writeFileSync(path.join(UPLOAD_DIR, filename), buf);
  return filename;
}
const logoUrls = () => {
  const st = getSettings();
  return { logo_url: st.logo_file ? `/uploads/${st.logo_file}` : '/img/logo.svg', icon_url: st.icon_file ? `/uploads/${st.icon_file}` : st.logo_file ? `/uploads/${st.logo_file}` : '/img/logo.svg' };
};
router.put('/site-logo', express.json({ limit: '3mb' }), (req, res) => {
  if (!req.user || !hasRole(req.user, 'admin')) throw new HttpError(403, 'Admins can change the logo.');
  const st = getSettings();
  const old = [st.logo_file, st.icon_file].filter(Boolean);
  if (req.body.remove) {
    setSetting('logo_file', ''); setSetting('icon_file', '');
  } else {
    const logo = saveImage(req.body.data, 'logo', 1024 * 1024);
    const icon = req.body.icon ? saveImage(req.body.icon, 'icon', 200 * 1024) : '';
    setSetting('logo_file', logo); setSetting('icon_file', icon);
  }
  for (const f of old) if (/^(logo|icon)-[a-f0-9]+\.(png|jpg|webp|svg)$/.test(f)) fs.rm(path.join(UPLOAD_DIR, f), () => {});
  audit(req.user.id, 'settings.update', req.body.remove ? 'Logo reset' : 'Logo changed');
  res.json(logoUrls());
});
// Your own profile picture: JSON { data: "data:image/webp;base64,..." } (shrunk in the browser) or { remove: true }
router.put('/me/avatar', express.json({ limit: '1mb' }), (req, res) => {
  if (!req.user) throw new HttpError(401, 'Sign in first.');
  const old = req.user.avatar_file;
  const file = req.body.remove ? null : saveImage(req.body.data, `avatar-${req.user.id}`, 300 * 1024, { svg: false });
  run('UPDATE users SET avatar_file = ? WHERE id = ?', file, req.user.id);
  if (old && /^avatar-\d+-[a-f0-9]+\.(png|jpg|webp)$/.test(old)) fs.rm(path.join(UPLOAD_DIR, old), () => {});
  res.json({ avatar_url: file ? `/uploads/${file}` : null });
});
router.delete('/backdrops/:id', (req, res) => {
  if (!req.user || !hasRole(req.user, 'raid_leader')) throw new HttpError(403, 'Not allowed.');
  const b = get('SELECT * FROM backdrops WHERE id = ?', int(req.params.id));
  if (!b) throw new HttpError(404, 'Not found.');
  run('DELETE FROM backdrops WHERE id = ?', b.id);
  fs.rm(path.join(UPLOAD_DIR, b.filename), () => {});
  res.json({ ok: true });
});

module.exports = { router, UPLOAD_DIR, logoUrls };
