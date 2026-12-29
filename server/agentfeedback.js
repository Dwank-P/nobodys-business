'use strict';
// AI agent feedback: what agents couldn't do or didn't know how to do. Agents report it themselves (report_issue),
// and tool errors are logged automatically. Admins answer them in Guild admin → AI feedback; answered questions
// marked "share with agents" are added to the guide every agent gets, so the next agent knows the proper way.
// The list is also where the site's developer looks for what to build next.
const { db, all, get, run } = require('./db');

db.exec(`CREATE TABLE IF NOT EXISTS agent_feedback (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id INTEGER,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  kind TEXT NOT NULL DEFAULT 'couldnt',
  tool TEXT,
  request TEXT,
  problem TEXT NOT NULL,
  tried TEXT,
  status TEXT NOT NULL DEFAULT 'open',
  answer TEXT,
  share INTEGER NOT NULL DEFAULT 1,
  answered_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  answered_at TEXT,
  count INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
)`);

const KINDS = { couldnt: "Couldn't do it", question: "Didn't know how", missing: 'Missing feature', bug: 'Looks like a bug', error: 'Tool error' };
const STATUSES = ['open', 'answered', 'planned', 'done', 'wont'];
const clip = (s, n) => (s == null ? null : String(s).replace(/\s+/g, ' ').trim().slice(0, n) || null);

function report({ agentId = null, userId = null, kind = 'couldnt', tool = null, request = null, problem, tried = null }) {
  if (!KINDS[kind]) kind = 'couldnt';
  problem = clip(problem, 1000);
  if (!problem) throw Object.assign(new Error('Say what the problem was.'), { status: 400 });
  // the same open problem again (same tool error, or the same words) just counts up
  const same = get("SELECT id FROM agent_feedback WHERE status = 'open' AND kind = ? AND COALESCE(tool,'') = COALESCE(?,'') AND problem = ?", kind, tool, problem);
  if (same) {
    run("UPDATE agent_feedback SET count = count + 1, last_at = strftime('%Y-%m-%dT%H:%M:%fZ','now'), request = COALESCE(?, request) WHERE id = ?", clip(request, 600), same.id);
    return same.id;
  }
  return Number(run('INSERT INTO agent_feedback (agent_id, user_id, kind, tool, request, problem, tried) VALUES (?,?,?,?,?,?,?)',
    agentId, userId, kind, clip(tool, 60), clip(request, 600), problem, clip(tried, 600)).lastInsertRowid);
}

// tool errors that are the member's own doing (closed signups, no permission) are expected; log the rest
const EXPECTED = /closed|not allowed|only .* can|isn't yours|not yours|no character called|not signed up|awaiting approval|unknown spec|say which character|not found|does not repeat|no .* like/i;
function toolError(ctx, tool, args, message) {
  if (EXPECTED.test(message)) return;
  try { report({ agentId: ctx.agent.id, userId: ctx.user.id, kind: 'error', tool, request: JSON.stringify(args || {}).slice(0, 400), problem: message }); } catch { /* never break a tool */ }
}

function list({ status = null, limit = 200 } = {}) {
  return all(`SELECT f.*, u.display_name AS member, a.name AS agent_name, b.display_name AS answered_by_name FROM agent_feedback f
    LEFT JOIN users u ON u.id = f.user_id LEFT JOIN ai_agents a ON a.id = f.agent_id LEFT JOIN users b ON b.id = f.answered_by
    ${status ? 'WHERE f.status = ?' : ''} ORDER BY (f.status = 'open') DESC, f.last_at DESC LIMIT ?`, ...(status ? [status] : []), limit)
    .map((f) => ({ ...f, share: !!f.share, kind_label: KINDS[f.kind] || f.kind }));
}

function update(id, { status, answer, share }, userId) {
  const f = get('SELECT * FROM agent_feedback WHERE id = ?', id);
  if (!f) throw Object.assign(new Error('Not found.'), { status: 404 });
  const st = status !== undefined ? (STATUSES.includes(status) ? status : f.status) : f.status;
  const ans = answer !== undefined ? clip(answer, 2000) : f.answer;
  run(`UPDATE agent_feedback SET status = ?, answer = ?, share = ?, answered_by = CASE WHEN ? THEN ? ELSE answered_by END,
    answered_at = CASE WHEN ? THEN strftime('%Y-%m-%dT%H:%M:%fZ','now') ELSE answered_at END WHERE id = ?`,
  ans && st === 'open' ? 'answered' : st, ans, share === undefined ? f.share : (share ? 1 : 0),
  answer !== undefined ? 1 : 0, userId, answer !== undefined ? 1 : 0, id);
  return get('SELECT * FROM agent_feedback WHERE id = ?', id);
}
function remove(id) { run('DELETE FROM agent_feedback WHERE id = ?', id); }
const openCount = () => get("SELECT COUNT(*) AS n FROM agent_feedback WHERE status = 'open'").n;

// answers shared with agents, added to the guide
function qa() {
  const rows = all("SELECT kind, request, problem, answer FROM agent_feedback WHERE answer IS NOT NULL AND share = 1 ORDER BY answered_at DESC LIMIT 40");
  if (!rows.length) return '';
  return `\n## Answers from the site's admins\n\nEarlier agents asked these; the admins answered. Follow the answer when the same thing comes up.\n\n${
    rows.map((r) => `- **${(r.request || r.problem).replace(/\n/g, ' ')}**${r.request ? ` (${r.problem})` : ''}\n  ${r.answer.replace(/\n/g, ' ')}`).join('\n')}\n`;
}

module.exports = { KINDS, STATUSES, report, toolError, list, update, remove, openCount, qa };
