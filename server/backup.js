'use strict';
// Database backups: a .tar.gz holding a consistent copy of the database (VACUUM INTO) and the uploads folder.
// Written to BACKUP_DIR (set in the Docker stack), on a schedule set on the site, and kept for a number of days.
// Restoring is staged: the file is unpacked next to the data, the app exits, and on the next start (Docker restarts it)
// db.js swaps it in before opening the database.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { db, getSettings, setSetting, audit, DATA_DIR } = require('./db');

const BACKUP_DIR = process.env.BACKUP_DIR || path.join(DATA_DIR, 'backups');
const RESTORE_DIR = path.join(DATA_DIR, '.restore');

// ---- a tiny tar (ustar) writer and reader: regular files only ----
function header(name, size, mtime) {
  const h = Buffer.alloc(512);
  h.write(name.slice(0, 99), 0, 'utf8');
  h.write('0000644\0', 100); h.write('0000000\0', 108); h.write('0000000\0', 116);
  h.write(size.toString(8).padStart(11, '0') + '\0', 124);
  h.write(Math.floor(mtime / 1000).toString(8).padStart(11, '0') + '\0', 136);
  h.write('        ', 148); h.write('0', 156); h.write('ustar\0', 257); h.write('00', 263);
  let sum = 0; for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  return h;
}
function tar(files) { // [{ name, data: Buffer, mtime }]
  const parts = [];
  for (const f of files) {
    parts.push(header(f.name, f.data.length, f.mtime || Date.now()), f.data);
    const pad = (512 - (f.data.length % 512)) % 512;
    if (pad) parts.push(Buffer.alloc(pad));
  }
  parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}
function untar(buf) {
  const out = [];
  for (let o = 0; o + 512 <= buf.length;) {
    const h = buf.subarray(o, o + 512);
    if (h.every((b) => b === 0)) break;
    const name = h.subarray(0, 100).toString('utf8').replace(/\0.*$/s, '');
    const size = parseInt(h.subarray(124, 136).toString('ascii').replace(/\0.*$/s, '').trim() || '0', 8);
    const type = String.fromCharCode(h[156] || 48);
    o += 512;
    if (type === '0') out.push({ name, data: buf.subarray(o, o + size) });
    o += Math.ceil(size / 512) * 512;
  }
  return out;
}

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
}
function walk(dir, base = dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return walk(p, base);
    return e.isFile() ? [path.relative(base, p)] : [];
  });
}

function settings() {
  const s = getSettings();
  return {
    enabled: s.backup_enabled !== '0',
    hour: Math.min(23, Math.max(0, Number(s.backup_hour ?? 4) || 0)),
    keep: Math.min(365, Math.max(1, Number(s.backup_keep ?? 14) || 14)),
    dir: BACKUP_DIR,
    dir_set: !!process.env.BACKUP_DIR,
    writable: (() => { try { fs.mkdirSync(BACKUP_DIR, { recursive: true }); fs.accessSync(BACKUP_DIR, fs.constants.W_OK); return true; } catch { return false; } })(),
    last: s.backup_last || null,
    last_error: s.backup_error || null,
  };
}

// writes one backup; returns its file name
function create(kind = '') {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const tmp = path.join(BACKUP_DIR, `.snapshot-${process.pid}-${Date.now()}.db`);
  try {
    db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
    const files = [{ name: 'nobodys-business.db', data: fs.readFileSync(tmp), mtime: Date.now() }];
    const up = path.join(DATA_DIR, 'uploads');
    for (const rel of walk(up)) {
      const st = fs.statSync(path.join(up, rel));
      files.push({ name: `uploads/${rel.split(path.sep).join('/')}`, data: fs.readFileSync(path.join(up, rel)), mtime: st.mtimeMs });
    }
    let name = `nobodys-business-${stamp()}${kind ? `-${kind}` : ''}.tar.gz`;
    for (let n = 2; fs.existsSync(path.join(BACKUP_DIR, name)); n++) name = name.replace(/(-[a-z]+)?(-\d+)?\.tar\.gz$/, `${kind ? `-${kind}` : ''}-${n}.tar.gz`);
    const final = path.join(BACKUP_DIR, name);
    fs.writeFileSync(final + '.part', zlib.gzipSync(tar(files), { level: 6 }));
    fs.renameSync(final + '.part', final);
    if (!kind) setSetting('backup_last', new Date().toISOString()); // the daily one; manual backups don't move the schedule
    setSetting('backup_error', '');
    return path.basename(final);
  } catch (e) {
    setSetting('backup_error', e.message);
    throw e;
  } finally { fs.rmSync(tmp, { force: true }); }
}

function list() {
  if (!fs.existsSync(BACKUP_DIR)) return [];
  return fs.readdirSync(BACKUP_DIR).filter((n) => /^nobodys-business-[\w-]+\.tar\.gz$/.test(n)).map((n) => {
    const st = fs.statSync(path.join(BACKUP_DIR, n));
    return { name: n, size: st.size, created_at: st.mtime.toISOString() };
  }).sort((a, b) => b.created_at.localeCompare(a.created_at));
}
const fileOf = (name) => {
  if (!/^nobodys-business-[\w-]+\.tar\.gz$/.test(String(name || ''))) return null;
  const p = path.join(BACKUP_DIR, name);
  return fs.existsSync(p) ? p : null;
};

// keeps backups made in the last `keep` days, and always the newest 3
function prune() {
  const { keep } = settings();
  const cutoff = Date.now() - keep * 86400e3;
  list().slice(3).forEach((b) => { if (Date.parse(b.created_at) < cutoff) fs.rmSync(path.join(BACKUP_DIR, b.name), { force: true }); });
}

// checks a backup and stages it to replace the data on the next start
function stageRestore(buf) {
  let files;
  try { files = untar(zlib.gunzipSync(buf)); } catch { throw Object.assign(new Error("That file isn't a backup from this site."), { status: 400 }); }
  const dbf = files.find((f) => f.name === 'nobodys-business.db');
  if (!dbf || dbf.data.subarray(0, 15).toString() !== 'SQLite format 3') throw Object.assign(new Error("That backup doesn't contain a database."), { status: 400 });
  fs.rmSync(RESTORE_DIR, { recursive: true, force: true });
  for (const f of files) {
    if (f.name !== 'nobodys-business.db' && !/^uploads\/[\w./ -]+$/.test(f.name)) continue;
    if (f.name.split('/').includes('..')) continue;
    const p = path.join(RESTORE_DIR, f.name);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, f.data);
  }
  return { files: files.length };
}

let timer = null;
function tick() {
  const s = settings();
  if (!s.enabled) return;
  const now = new Date();
  const last = s.last ? new Date(s.last) : null;
  // once a day, at or after the chosen hour (the server's time zone: TZ in the Docker stack)
  if (now.getHours() < s.hour || (last && last.toDateString() === now.toDateString())) return;
  try { create(); prune(); } catch (e) { console.error('[backup] Failed:', e.message); }
}
function start() {
  if (timer) return;
  timer = setInterval(tick, 10 * 60e3);
  timer.unref?.();
  setTimeout(tick, 60e3).unref?.();
}

module.exports = { settings, create, list, fileOf, prune, stageRestore, start, BACKUP_DIR, _tar: tar, _untar: untar };
