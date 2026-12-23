#!/usr/bin/env node
// Builds the companion addon zip and uploads it to CurseForge.
//   node tools/addon-release.js build <version>     -> dist/NobodysBusiness-<version>.zip
//   node tools/addon-release.js curseforge <version> (needs CF_API_KEY; project id from the TOC or CF_PROJECT_ID)
// CF_GAME_VERSION picks the CurseForge game version by name (default 1.60.1, WoW Forever), or CF_GAME_VERSION_ID by id.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const ADDON = 'NobodysBusiness';
const SRC = path.join(ROOT, 'addon', ADDON);
const DIST = path.join(ROOT, 'dist');
const API = 'https://wow.curseforge.com/api';

const [, , cmd, rawVersion] = process.argv;
const version = String(rawVersion || '').replace(/^addon-v/, '').replace(/^v/, '');
if (!cmd || !/^\d+\.\d+\.\d+([-.][\w.]+)?$/.test(version)) {
  // say what was wrong with the version, since this usually comes from the Run workflow box
  if (cmd && version) console.error(`"${version}" isn't a full version number: use three numbers, like ${/^\d+\.\d+$/.test(version) ? `${version}.0 or ${version}.1` : '1.0.0'}.`);
  console.error('Usage: addon-release.js build|curseforge <version, e.g. 1.0.0 or addon-v1.0.0>');
  process.exit(1);
}
const zipPath = path.join(DIST, `${ADDON}-${version}.zip`);
const tocField = (name) => (fs.readFileSync(path.join(SRC, `${ADDON}.toc`), 'utf8').match(new RegExp(`^## ${name}:\\s*(.+)$`, 'm')) || [])[1]?.trim();

function build() {
  const stage = path.join(DIST, 'stage');
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(path.join(stage, ADDON), { recursive: true });
  fs.cpSync(SRC, path.join(stage, ADDON), { recursive: true });
  const toc = path.join(stage, ADDON, `${ADDON}.toc`);
  fs.writeFileSync(toc, fs.readFileSync(toc, 'utf8').replace('@project-version@', version));
  fs.rmSync(zipPath, { force: true });
  execFileSync('zip', ['-qr9X', zipPath, ADDON], { cwd: stage });
  console.log(`Built ${path.relative(ROOT, zipPath)} (${(fs.statSync(zipPath).size / 1024).toFixed(1)} KB)`);
}

async function api(url, token, init = {}) {
  const res = await fetch(url, { ...init, headers: { 'X-Api-Token': token, ...(init.headers || {}) } });
  const text = await res.text();
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status} ${text.slice(0, 500)}`);
  return text ? JSON.parse(text) : null;
}

async function curseforge() {
  const token = process.env.CF_API_KEY;
  const project = process.env.CF_PROJECT_ID || tocField('X-Curse-Project-ID');
  if (!token) { console.log('CurseForge: no CF_API_KEY secret, skipped.'); return; }
  if (!project) { console.log('CurseForge: no project id (add "## X-Curse-Project-ID: <id>" to the TOC or a CF_PROJECT_ID variable), skipped.'); return; }
  if (!fs.existsSync(zipPath)) build();
  let gameVersion = Number(process.env.CF_GAME_VERSION_ID) || null;
  if (!gameVersion) {
    const wanted = process.env.CF_GAME_VERSION || '1.60.1';
    const versions = await api(`${API}/game/versions`, token);
    const found = versions.filter((v) => v.name === wanted);
    if (!found.length) throw new Error(`CurseForge has no game version named ${wanted}. Set the CF_GAME_VERSION variable.`);
    gameVersion = found[found.length - 1].id;
  }
  const notes = changelog();
  const metadata = {
    displayName: `Nobody's Business ${version}`,
    changelog: notes || `Nobody's Business ${version}`,
    changelogType: 'markdown',
    releaseType: /alpha/i.test(version) ? 'alpha' : /beta|-/i.test(version) ? 'beta' : 'release',
    gameVersions: [gameVersion],
  };
  const form = new FormData();
  form.append('metadata', JSON.stringify(metadata));
  form.append('file', new Blob([fs.readFileSync(zipPath)], { type: 'application/zip' }), path.basename(zipPath));
  const r = await api(`${API}/projects/${project}/upload-file`, token, { method: 'POST', body: form });
  console.log(`Uploaded to CurseForge project ${project} as file ${r?.id}.`);
}

// commits that touched the addon since the previous addon tag
function changelog() {
  try {
    const tags = execFileSync('git', ['tag', '--list', 'addon-v*', '--sort=-creatordate'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean);
    const prev = tags.find((t) => t !== `addon-v${version}`);
    const range = prev ? [`${prev}..HEAD`] : [];
    const log = execFileSync('git', ['log', ...range, '--pretty=format:- %s', '--', 'addon/'], { cwd: ROOT, encoding: 'utf8' }).trim();
    return log ? `## ${version}\n\n${log}` : '';
  } catch { return ''; }
}

(async () => {
  if (cmd === 'build') build();
  else if (cmd === 'curseforge') await curseforge();
  else if (cmd === 'notes') console.log(changelog() || `Nobody's Business ${version}`);
  else throw new Error(`Unknown command ${cmd}`);
})().catch((e) => { console.error(e.message); process.exit(1); });
