// Turns the captures from capture-sim-requests.py into server/sim-defaults/*.json (readable protojson-style objects)
// and an index of which capture each class/spec uses. Item data is dropped: the site adds it per player.
//   node scripts/decode-sim-requests.js /tmp/simcaps
const fs = require('fs'); const path = require('path');
const { loadRoot } = require('../server/gearsim-proto');
const dir = process.argv[2] || '/tmp/simcaps';
const out = path.join(__dirname, '..', 'server', 'sim-defaults');
const root = loadRoot(path.join(out, 'proto'));
const Req = root.lookupType('proto.RaidSimRequest');
const index = JSON.parse(fs.readFileSync(path.join(dir, 'index.json')));
// which page and preset build each of our specs sims with
const SPECS = {
  'Warrior|Arms': ['warrior/dps'], 'Warrior|Fury': ['warrior/dps'], 'Warrior|Protection': ['warrior/protection'],
  'Paladin|Protection': ['paladin/protection'], 'Paladin|Retribution': ['paladin/retribution'],
  'Hunter|Beast Mastery': ['hunter/dps', 'BM'], 'Hunter|Marksmanship': ['hunter/dps', 'MM'], 'Hunter|Survival': ['hunter/dps', 'SV'],
  'Rogue|Assassination': ['rogue/dps'], 'Rogue|Combat': ['rogue/dps'], 'Rogue|Subtlety': ['rogue/dps'],
  'Priest|Shadow': ['priest/dps', 'Shadow'],
  'Shaman|Elemental': ['shaman/elemental'], 'Shaman|Enhancement': ['shaman/enhancement'],
  'Mage|Arcane': ['mage/dps', 'Arcane'], 'Mage|Fire': ['mage/dps', 'Fire'], 'Mage|Frost': ['mage/dps', 'Frost Incin'],
  'Warlock|Affliction': ['warlock/dps', 'Aff (Wrack)'], 'Warlock|Demonology': ['warlock/dps', 'Demo (Shadow Brand)'], 'Warlock|Destruction': ['warlock/dps', 'Destro'],
  'Druid|Balance': ['druid/balance'], 'Druid|Feral (Bear)': ['druid/feralbear'], 'Druid|Feral (Cat)': ['druid/feralcat'],
};
const result = {};
for (const [key, [page, preset]] of Object.entries(SPECS)) {
  const entry = index[page];
  const file = (preset && entry?.presets?.[preset]) || entry?.default;
  if (!file) { console.log('no capture for', key); continue; }
  const obj = Req.toObject(Req.decode(fs.readFileSync(path.join(dir, file))), { enums: String, longs: String, defaults: false });
  delete obj.requestId;
  const p = obj.raid.parties[0].players[0];
  delete p.name;
  if (p.database) { delete p.database.items; delete p.database.enchants; delete p.database.itemEffectRandPropPoints; delete p.database.randomSuffixes; }
  const name = file.replace(/\.bin$/, '.json');
  fs.writeFileSync(path.join(out, name), JSON.stringify(obj));
  result[key] = { file: name, page, preset: preset && entry?.presets?.[preset] ? preset : 'default' };
}
fs.writeFileSync(path.join(out, 'index.json'), JSON.stringify({ captured_at: new Date().toISOString(), sim_version: process.argv[3] || null, specs: result }, null, 1));
console.log(Object.keys(result).length, 'specs');
