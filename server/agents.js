'use strict';
// AI agents: members can connect an AI assistant (e.g. Claude, through an MCP connector) to the site.
// - Each agent belongs to one member and never gets more access than that member has.
// - Level "read": it can look but not change anything. Level "act": it can also do what its member could do
//   on the site (sign up, schedule raids for raid leaders…), through the site's normal permission checks.
// - The owner decides which site roles may add agents (off by default) and can stop any agent.
// - Everything an agent does is logged as its member, marked "via AI agent <name>".
const crypto = require('node:crypto');
const { AsyncLocalStorage } = require('node:async_hooks');
const { db, all, get, run, getSettings, setSetting } = require('./db');

db.exec(`CREATE TABLE IF NOT EXISTS ai_agents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  level TEXT NOT NULL DEFAULT 'read',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_used TEXT,
  revoked_at TEXT
)`);

const ROLES = ['pending', 'pug', 'member', 'raid_leader', 'admin', 'owner']; // pug: outside the guild, sees only their raids (server/pugs.js)
const RANK = Object.fromEntries(ROLES.map((r, i) => [r, i]));
const hash = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const context = new AsyncLocalStorage(); // { agent } while handling a request made by an agent

// The earlier single "AI access" link (owner only) becomes the owner's first agent
(function migrate() {
  const s = getSettings();
  if (s.ai_token_hash && s.ai_enabled === '1') {
    const owner = get("SELECT id FROM users WHERE role = 'owner' ORDER BY id LIMIT 1");
    if (owner && !get('SELECT 1 FROM ai_agents WHERE token_hash = ?', s.ai_token_hash)) {
      run('INSERT INTO ai_agents (user_id, name, token_hash, level, created_at, last_used) VALUES (?,?,?,?,?,?)', owner.id, 'Claude', s.ai_token_hash, 'read', s.ai_token_created || new Date().toISOString(), s.ai_last_used || null);
    }
    if (!s.ai_min_role) setSetting('ai_min_role', 'owner');
  }
  if (s.ai_token_hash) { setSetting('ai_token_hash', ''); setSetting('ai_enabled', ''); }
})();

// Which site roles may add agents: 'off' (default), or the lowest role allowed
const minRole = () => { const r = getSettings().ai_min_role; return RANK[r] !== undefined ? r : 'off'; };
const mayUse = (user) => !!user && minRole() !== 'off' && user.role !== 'pending' && user.role !== 'pug' && RANK[user.role] >= RANK[minRole()];

function create(user, name, level) {
  if (!mayUse(user)) { const e = new Error('AI agents are not turned on for your role.'); e.status = 403; throw e; }
  const clean = String(name || '').trim().slice(0, 40) || 'AI agent';
  if (get('SELECT COUNT(*) n FROM ai_agents WHERE user_id = ? AND revoked_at IS NULL', user.id).n >= 5) { const e = new Error('You can have up to 5 agents. Remove one first.'); e.status = 400; throw e; }
  const token = crypto.randomBytes(24).toString('base64url');
  const r = run('INSERT INTO ai_agents (user_id, name, token_hash, level) VALUES (?,?,?,?)', user.id, clean, hash(token), level === 'act' ? 'act' : 'read');
  return { id: Number(r.lastInsertRowid), token };
}
function setLevel(user, id, level) {
  run('UPDATE ai_agents SET level = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL', level === 'act' ? 'act' : 'read', id, user.id);
}
function revoke(id, byUser) {
  const a = get('SELECT * FROM ai_agents WHERE id = ?', id);
  if (!a) return false;
  if (a.user_id !== byUser.id && byUser.role !== 'owner') { const e = new Error('You can only remove your own agents.'); e.status = 403; throw e; }
  run("UPDATE ai_agents SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?", id);
  return true;
}
const listMine = (user) => all('SELECT id, name, level, created_at, last_used FROM ai_agents WHERE user_id = ? AND revoked_at IS NULL ORDER BY id', user.id);
const listAll = () => all(`SELECT a.id, a.name, a.level, a.created_at, a.last_used, u.display_name AS owner_name, u.role AS owner_role
  FROM ai_agents a JOIN users u ON u.id = a.user_id WHERE a.revoked_at IS NULL ORDER BY a.id`);

// From a connector link's secret to { agent, user }, or null. The member's current role decides the access.
function resolve(token) {
  const a = get('SELECT * FROM ai_agents WHERE token_hash = ? AND revoked_at IS NULL', hash(token));
  if (!a) return null;
  const user = get('SELECT * FROM users WHERE id = ?', a.user_id);
  if (!mayUse(user)) return null;
  run("UPDATE ai_agents SET last_used = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?", a.id);
  return { agent: a, user };
}

// Agents act through the site's own API, signed in as their member. The connector adds this header to its own
// calls to the site; the key is random each time the server starts and never leaves the server.
const INTERNAL_KEY = crypto.randomBytes(32).toString('hex');
function agentFromHeaders(req) {
  const key = req.headers['x-agent-key']; const id = Number(req.headers['x-agent-id']);
  if (!key || !id) return null;
  const a = Buffer.from(String(key)); const b = Buffer.from(INTERNAL_KEY);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  const agent = get('SELECT * FROM ai_agents WHERE id = ? AND revoked_at IS NULL', id);
  const user = agent && get('SELECT * FROM users WHERE id = ?', agent.user_id);
  return agent && mayUse(user) ? { agent, user } : null;
}
async function callApi(ctx, method, path, body) {
  const port = Number(process.env.PORT) || 3000;
  const res = await fetch(`http://127.0.0.1:${port}/api${path}`, {
    method,
    headers: { 'x-agent-key': INTERNAL_KEY, 'x-agent-id': String(ctx.agent.id), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(data.error || `Request failed (${res.status})`); e.status = res.status; throw e; }
  return data;
}

const current = () => context.getStore()?.agent || null;

module.exports = { ROLES, RANK, minRole, mayUse, create, setLevel, revoke, listMine, listAll, resolve, agentFromHeaders, callApi, context, current };
