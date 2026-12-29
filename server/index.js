'use strict';
require('./mcp'); // first, so the AI access connector can show recent server logs
const path = require('node:path');
const express = require('express');
require('./db');
const auth = require('./auth');

auth.ensureOwner();

const app = express();
app.set('trust proxy', process.env.TRUST_PROXY === 'true' ? 1 : false);
app.disable('x-powered-by');
// Built-in WoWSims: /forever/* and the sim's calculation routes (signed-in members only)
const sims = require('./sims');
app.use(sims.proxy({ sessionMiddleware: auth.sessionMiddleware, hasRole: auth.hasRole }));
app.use((req, res, next) => (req.method === 'POST' && req.path === '/api/backdrops' ? next() : express.json({ limit: '256kb' })(req, res, next)));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  next();
});

// Basic CSRF defence: state-changing browser requests must be same-origin JSON
app.use('/api', (req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || req.path.startsWith('/bot/')) return next();
  // backup restore uploads are octet-stream, which a browser can't send cross-site without a preflight
  if (req.path === '/admin/backups-upload' && req.is('application/octet-stream')) return next();
  if (req.headers['content-type'] && !req.is('application/json')) return res.status(415).json({ error: 'Expected JSON.' });
  next();
});

app.get('/healthz', (req, res) => res.json({ ok: true }));
// a member's private calendar feed (no sign-in: the link itself is the key)
app.get('/cal/:token.ics', (req, res) => {
  const text = require('./calendar').feed(String(req.params.token || '').slice(0, 64));
  if (!text) return res.status(404).type('text/plain').send('This calendar link is turned off. Make a new one on your profile.');
  res.setHeader('Cache-Control', 'private, max-age=900');
  res.type('text/calendar; charset=utf-8').send(text);
});
// No OAuth here (the connector link itself is the key). Answer discovery with a real 404, not the web page,
// so AI apps (ChatGPT, Claude) fall back to "no authentication" instead of failing to read the HTML.
app.use('/.well-known', (req, res) => res.status(404).json({ error: 'Not found.' }));
// Optional AI access (MCP connector), off unless the owner turns it on in Admin → Settings
app.use(require('./mcp').router());
app.use('/api/bot', require('./bot-api'));
const live = require('./live');
app.use('/api', auth.sessionMiddleware);
app.use('/api', require('./pugs').gate); // pending and pug accounts: only what server/pugs.js lists
app.use('/api', live.router);
app.use('/api', require('./api'));
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));

const pub = path.join(__dirname, '..', 'public');
// Caching: code and styles are served under /v/<version>/..., where the version is a fingerprint of
// every file in public/. Those addresses never change content, so browsers and Cloudflare keep them
// for a year. An update changes the fingerprint, so the page asks for new addresses and fetches
// fresh copies exactly once. Only the small index page is re-checked on each visit.
const crypto = require('node:crypto');
const fs = require('node:fs');
function fingerprint(dir) {
  const h = crypto.createHash('sha1');
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).sort((x, y) => x.name.localeCompare(y.name)).forEach((e) => {
    const f = path.join(d, e.name);
    if (e.isDirectory()) walk(f); else if (/\.(js|css)$/.test(e.name)) { h.update(e.name); h.update(fs.readFileSync(f)); }
  });
  walk(dir);
  return h.digest('hex').slice(0, 10);
}
const VERSION = fingerprint(pub);
const indexHtml = fs.readFileSync(path.join(pub, 'index.html'), 'utf8')
  .replace('href="/css/app.css"', `href="/v/${VERSION}/css/app.css"`)
  .replace('src="/js/app.js"', `src="/v/${VERSION}/js/app.js"`);
const staticPub = express.static(pub, { index: false, setHeaders: (res) => res.setHeader('Cache-Control', 'public, max-age=31536000, immutable') });
app.use('/v/:ver', (req, res, next) => {
  // an old version's address (a tab left open over an update) gets today's file, but isn't cached
  if (req.params.ver !== VERSION) {
    return express.static(pub, { index: false, setHeaders: (r) => r.setHeader('Cache-Control', 'no-cache') })(req, res, next);
  }
  return staticPub(req, res, next);
});
// Unversioned addresses (images, maps, the old paths): images a day, code re-checked each time
app.use(express.static(pub, {
  index: false,
  setHeaders: (res, file) => res.setHeader('Cache-Control', /\.(js|css|html|json)$/.test(file) ? 'no-cache' : 'public, max-age=86400'),
}));
app.use('/uploads', express.static(live.UPLOAD_DIR, { maxAge: '7d', index: false, dotfiles: 'deny',
  // uploaded images (incl. SVG logos) can never run scripts
  setHeaders: (res) => { res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox"); res.setHeader('X-Content-Type-Options', 'nosniff'); } }));
app.get(/^\/(?!api\/|v\/).*/, (req, res) => { res.setHeader('Cache-Control', 'no-cache'); res.type('html').send(indexHtml); });

// Error handler
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  const status = err.status || err.statusCode || 500;
  if (status >= 500) console.error(err);
  let msg = err.message || 'Something went wrong.';
  if (/UNIQUE constraint/.test(msg)) msg = 'That already exists.';
  res.status(status >= 400 && status < 600 ? status : 500).json({ error: status >= 500 && !err.status ? 'Server error.' : msg });
});

setInterval(auth.cleanupExpired, 3600e3).unref();

const port = Number(process.env.PORT) || 3000;
app.listen(port, () => {
  console.log(`[nobodys-business] listening on :${port}`);
  require('./discord').start(port);
  sims.start();
  require('./datasync').start();
  require('./series').start();
  require('./guild').start();
  require('./tradeskills').start();
  require('./dkp').start();
  require('./backup').start();
  require('./readiness').start();
  require('./reminders').start();
  require('./gearscore').start(); // re-checks characters' gear on the armory every 6 hours
});
