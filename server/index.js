'use strict';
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
  if (req.headers['content-type'] && !req.is('application/json')) return res.status(415).json({ error: 'Expected JSON.' });
  next();
});

app.get('/healthz', (req, res) => res.json({ ok: true }));
app.use('/api/bot', require('./bot-api'));
const live = require('./live');
app.use('/api', auth.sessionMiddleware);
app.use('/api', live.router);
app.use('/api', require('./api'));
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));

const pub = path.join(__dirname, '..', 'public');
// Code and styles must always be checked for a newer copy (cheap: unchanged files answer 304),
// otherwise browsers and Cloudflare keep serving the old site for a while after an update.
app.use(express.static(pub, {
  index: false,
  setHeaders: (res, file) => {
    res.setHeader('Cache-Control', /\.(js|css|html|json)$/.test(file) ? 'no-cache' : 'public, max-age=86400');
  },
}));
app.use('/uploads', express.static(live.UPLOAD_DIR, { maxAge: '7d', index: false, dotfiles: 'deny',
  // uploaded images (incl. SVG logos) can never run scripts
  setHeaders: (res) => { res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox"); res.setHeader('X-Content-Type-Options', 'nosniff'); } }));
app.get(/^\/(?!api\/).*/, (req, res) => { res.setHeader('Cache-Control', 'no-cache'); res.sendFile(path.join(pub, 'index.html')); });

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
});
