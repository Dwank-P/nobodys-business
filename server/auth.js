'use strict';
const crypto = require('node:crypto');
const { get, run, all } = require('./db');

const ROLES = ['pending', 'pug', 'member', 'raid_leader', 'admin', 'owner']; // pug: outside the guild, sees only their raids (server/pugs.js)
const RANK = Object.fromEntries(ROLES.map((r, i) => [r, i]));
const SESSION_DAYS = 30;
const COOKIE = 'rf_session';

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}
function verifyPassword(pw, stored) {
  if (!stored || !stored.startsWith('scrypt$')) return false;
  const [, saltHex, hashHex] = stored.split('$');
  const hash = crypto.scryptSync(pw, Buffer.from(saltHex, 'hex'), 64, { N: 16384, r: 8, p: 1 });
  const expected = Buffer.from(hashHex, 'hex');
  return expected.length === hash.length && crypto.timingSafeEqual(expected, hash);
}

function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const exp = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();
  run('INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?,?)', token, userId, exp);
  return { token, exp };
}
function destroySession(token) { run('DELETE FROM sessions WHERE token = ?', token); }

function parseCookies(header = '') {
  const out = {};
  header.split(';').forEach((p) => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}
// Mark cookies Secure only when this request really arrived over HTTPS (directly or via a trusted proxy),
// so signing in over plain http on the local network still works.
// COOKIE_SECURE=always forces it; COOKIE_SECURE=false turns it off.
function secureFlag(req) {
  const mode = process.env.COOKIE_SECURE;
  if (mode === 'always') return '; Secure';
  if (mode === 'false' || !req) return '';
  return req.secure ? '; Secure' : '';
}
function setSessionCookie(res, token, exp) {
  const secure = secureFlag(res.req);
  res.setHeader('Set-Cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Expires=${new Date(exp).toUTCString()}${secure}`);
}
function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id, username: u.username, display_name: u.display_name, role: u.role, title: u.title || null,
    discord_id: u.discord_id, discord_name: u.discord_name, is_shadow: !!u.is_shadow,
    created_at: u.created_at, last_seen: u.last_seen,
    tour_seen: u.tour_seen ?? 0,
    avatar_url: u.avatar_file ? `/uploads/${u.avatar_file}` : u.discord_avatar || null,
    avatar_source: u.avatar_file ? 'upload' : u.discord_avatar ? 'discord' : null,
  };
}

// Attaches req.user (or null)
function sessionMiddleware(req, _res, next) {
  // an AI agent acting for its member (internal calls from the site's own connector only; see agents.js)
  if (req.headers['x-agent-key']) {
    const agents = require('./agents');
    const ctx = agents.agentFromHeaders(req);
    req.user = ctx ? ctx.user : null;
    req.agent = ctx ? ctx.agent : null;
    return ctx ? agents.context.run({ agent: ctx.agent }, next) : next();
  }
  const token = parseCookies(req.headers.cookie)[COOKIE];
  req.user = null;
  if (token) {
    const row = get(`SELECT u.* , s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ?`, token);
    if (row && new Date(row.expires_at) > new Date()) {
      req.user = row;
      req.sessionToken = token;
      // touch last_seen at most every 5 minutes
      if (!row.last_seen || Date.now() - new Date(row.last_seen + 'Z').getTime() > 3e5) {
        run("UPDATE users SET last_seen = datetime('now') WHERE id = ?", row.id);
      }
    } else if (row) destroySession(token);
  }
  next();
}

const hasRole = (user, role) => !!user && RANK[user.role] >= RANK[role];

function requireRole(role) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Please sign in.' });
    if (!hasRole(req.user, role)) return res.status(403).json({ error: 'You do not have permission to do that.' });
    next();
  };
}

function isRaidManager(user, raid) {
  if (!user || !raid) return false;
  if (hasRole(user, 'raid_leader')) return true;
  if (raid.created_by === user.id) return true;
  return !!get('SELECT 1 FROM raid_managers WHERE raid_id = ? AND user_id = ?', raid.id, user.id);
}

function cleanupExpired() {
  run("DELETE FROM sessions WHERE expires_at < ?", new Date().toISOString());
  run("DELETE FROM link_codes WHERE expires_at < ?", new Date().toISOString());
}

function ensureOwner() {
  const owners = all("SELECT id FROM users WHERE role = 'owner'");
  const u = process.env.ADMIN_USERNAME;
  const p = process.env.ADMIN_PASSWORD;
  if (u && p) {
    const existing = get('SELECT * FROM users WHERE username = ?', u);
    if (!existing) {
      run("INSERT INTO users (username, display_name, password_hash, role) VALUES (?,?,?,'owner')", u, u, hashPassword(p));
      console.log(`[auth] Created owner account "${u}"`);
    } else if (!owners.length) {
      run("UPDATE users SET role = 'owner' WHERE id = ?", existing.id);
    }
  } else if (!owners.length) {
    console.log('[auth] No owner yet: the first account registered becomes the owner.');
  }
}

module.exports = {
  ROLES, RANK, COOKIE, hashPassword, verifyPassword, createSession, destroySession,
  setSessionCookie, clearSessionCookie, sessionMiddleware, requireRole, hasRole,
  isRaidManager, publicUser, cleanupExpired, ensureOwner, secureFlag,
};
