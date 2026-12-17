'use strict';
// Built-in WoWSims Forever (https://github.com/wowsims/forever, MIT licence).
// Downloads the latest Linux release into the data volume, runs it on a private port, keeps it updated,
// and proxies its pages (/forever/...) and calculation routes to signed-in members.
// The release build runs sims on this server (not in the browser), so this uses server CPU.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawn, execFile } = require('node:child_process');
const { DATA_DIR, getSettings } = require('./db');

const REPO = 'wowsims/forever';
const DIR = path.join(DATA_DIR, 'wowsims');
const PORT = Number(process.env.SIMS_PORT) || 3334;
const CHECK_HOURS = Number(process.env.SIMS_UPDATE_HOURS) || 6;
const ARCH = process.arch === 'arm64' ? 'arm64' : 'amd64';
const ASSET = `wowsimforever_linux_${ARCH}.zip`;

// Routes the sim's own page calls on its server. /update is deliberately NOT forwarded.
const API_ROUTES = new Set(['/abortById', '/bulkCandidates', '/bulkCombinationCount', '/bulkSimAsync', '/computeStats', '/raidSim', '/raidSimAsync',
  '/reforgeOptimizeAsync', '/simlParse', '/simlPrint', '/statSweepAsync', '/statWeightCompute', '/statWeightRequests', '/statWeights', '/statWeightsAsync',
  '/asyncProgress', '/version']);

let status = { state: 'off', version: null, error: null, checked_at: null };
let child = null;
let wantRunning = false;
let restartTimer = null;
let busy = false;

fs.mkdirSync(DIR, { recursive: true });
const currentFile = path.join(DIR, 'current.json');
const readCurrent = () => { try { return JSON.parse(fs.readFileSync(currentFile, 'utf8')); } catch { return null; } };

// 'builtin' (run it here), 'link' (send people to wowsims.com) or 'off'
function mode() {
  if (process.env.SIMS === 'off') return 'off';
  const m = getSettings().sims_mode;
  return ['builtin', 'link', 'off'].includes(m) ? m : 'builtin';
}

// The latest-download link redirects to /releases/download/<version>/<file>; no API token or rate limit needed
async function latestTag() {
  const res = await fetch(`https://github.com/${REPO}/releases/latest/download/${ASSET}`, { method: 'HEAD', redirect: 'manual', headers: { 'User-Agent': 'nobodys-business' } });
  const m = (res.headers.get('location') || '').match(/\/releases\/download\/([^/]+)\//);
  if (!m) throw new Error(`Could not find the latest WoWSims release (HTTP ${res.status}).`);
  return decodeURIComponent(m[1]);
}

const run = (cmd, args) => new Promise((resolve, reject) => execFile(cmd, args, { timeout: 120e3 }, (err, out) => (err ? reject(err) : resolve(out))));

async function download(tag) {
  status = { ...status, state: 'downloading', error: null };
  const url = `https://github.com/${REPO}/releases/download/${encodeURIComponent(tag)}/${ASSET}`;
  const res = await fetch(url, { headers: { 'User-Agent': 'nobodys-business' } });
  if (!res.ok) throw new Error(`Download failed (HTTP ${res.status}) for ${ASSET} ${tag}.`);
  const zip = path.join(DIR, `${tag}.zip`);
  fs.writeFileSync(zip, Buffer.from(await res.arrayBuffer()));
  const out = path.join(DIR, tag);
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  await run('unzip', ['-o', '-q', zip, '-d', out]);
  fs.rmSync(zip, { force: true });
  // The zip holds a single executable; take the largest file to be safe
  const files = fs.readdirSync(out).map((f) => ({ f, size: fs.statSync(path.join(out, f)).size })).sort((a, b) => b.size - a.size);
  if (!files.length) throw new Error('The release zip was empty.');
  const bin = path.join(out, files[0].f);
  fs.chmodSync(bin, 0o755);
  fs.writeFileSync(currentFile, JSON.stringify({ tag, bin }));
  // Keep only this version and the previous one
  const keep = new Set([tag, readCurrent()?.tag]);
  for (const d of fs.readdirSync(DIR)) {
    if (d === 'current.json' || keep.has(d)) continue;
    const p = path.join(DIR, d);
    if (fs.statSync(p).isDirectory() && /^v\d/.test(d) && d !== tag) fs.rmSync(p, { recursive: true, force: true });
  }
  console.log(`[sims] Installed WoWSims Forever ${tag}`);
}

function startChild() {
  const cur = readCurrent();
  if (!cur || !fs.existsSync(cur.bin)) return;
  stopChild();
  status = { ...status, state: 'starting', version: cur.tag, error: null };
  child = spawn(cur.bin, ['--usefs=false', '--launch=false', '--nvc', `--host=127.0.0.1:${PORT}`], { stdio: ['pipe', 'ignore', 'pipe'] });
  const me = child;
  let errTail = '';
  child.stderr.on('data', (d) => { errTail = (errTail + d).slice(-500); });
  child.on('exit', (code) => {
    if (child !== me) return;
    child = null;
    if (!wantRunning) { status = { ...status, state: 'off' }; return; }
    status = { ...status, state: 'error', error: `The sim stopped (exit ${code}). ${errTail.trim().split('\n').pop() || ''}`.trim() };
    clearTimeout(restartTimer);
    restartTimer = setTimeout(startChild, 15e3);
  });
  // Ready when it answers /version
  const t0 = Date.now();
  const probe = () => {
    if (child !== me) return;
    http.get({ host: '127.0.0.1', port: PORT, path: '/version', timeout: 2000 }, (r) => { r.resume(); status = { ...status, state: 'running' }; })
      .on('error', () => { if (Date.now() - t0 < 60e3) setTimeout(probe, 1000); });
  };
  setTimeout(probe, 800);
}

function stopChild() {
  if (!child) return;
  const c = child; child = null;
  try { c.kill('SIGINT'); } catch { /* */ }
  setTimeout(() => { try { c.kill('SIGKILL'); } catch { /* */ } }, 8000).unref();
}

// Check for a newer release, install it, and (re)start
async function update({ force = false } = {}) {
  if (busy) return status;
  busy = true;
  try {
    const cur = readCurrent();
    const tag = await latestTag();
    status = { ...status, checked_at: new Date().toISOString(), latest: tag };
    if (force || !cur || cur.tag !== tag || !fs.existsSync(cur.bin)) {
      await download(tag);
      if (wantRunning) startChild();
    } else if (wantRunning && !child) startChild();
  } catch (e) {
    console.warn('[sims] update failed:', e.message);
    // Keep running the installed version if there is one
    status = { ...status, state: child ? status.state : readCurrent() ? 'starting' : 'error', error: e.message };
    if (wantRunning && !child && readCurrent()) startChild();
  } finally { busy = false; }
  return status;
}

function apply() {
  const m = mode();
  wantRunning = m === 'builtin';
  if (!wantRunning) { stopChild(); status = { ...status, state: 'off' }; return; }
  if (readCurrent()) startChild(); // start the installed copy right away
  update();
}

function start() {
  apply();
  setInterval(() => { if (wantRunning) update(); }, CHECK_HOURS * 3600e3).unref();
  process.on('exit', stopChild);
  for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, () => { stopChild(); process.exit(0); });
}

// ---------- Proxy ----------
// auth: { sessionMiddleware, hasRole }
function proxy(auth) {
  return (req, res, next) => {
    const p = req.path;
    const isPage = p === '/forever' || p.startsWith('/forever/');
    if (!isPage && !API_ROUTES.has(p)) return next();
    if (mode() !== 'builtin') return isPage ? res.redirect(`https://wowsims.com${req.originalUrl}`) : next();
    auth.sessionMiddleware(req, res, () => {
      if (!req.user || !auth.hasRole(req.user, 'member')) {
        if (isPage && req.method === 'GET') return res.redirect('/login');
        return res.status(401).json({ error: 'Please sign in.' });
      }
      if (status.state !== 'running') {
        return res.status(503).type('html').send(`<!doctype html><meta charset="utf-8"><body style="font:15px system-ui;background:#0b0d12;color:#ccc;display:grid;place-items:center;height:100vh;margin:0"><div style="text-align:center"><h2 style="color:#e2b866">Sims are ${status.state === 'downloading' ? 'downloading' : 'starting'}…</h2><p>${status.error ? String(status.error).replace(/</g, '&lt;') : 'Try again in a minute.'}</p></div>`);
      }
      if (p === '/forever') return res.redirect('/forever/');
      const headers = { ...req.headers, host: `127.0.0.1:${PORT}` };
      delete headers.cookie; // the sim never needs the site's login cookie
      const up = http.request({ host: '127.0.0.1', port: PORT, method: req.method, path: req.originalUrl, headers }, (r) => {
        const h = { ...r.headers };
        delete h['access-control-allow-origin'];
        res.writeHead(r.statusCode || 502, h);
        r.pipe(res);
      });
      up.on('error', () => { if (!res.headersSent) res.status(502).send('Sim is not responding.'); else res.end(); });
      req.pipe(up);
    });
  };
}

const info = () => ({ mode: mode(), ...status, arch: ARCH, port: PORT });
module.exports = { start, apply, update, proxy, info, mode };
