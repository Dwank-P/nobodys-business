// Fills a running Nobody's Business site with demo characters and signups so you can try the roster builder.
// Usage: SITE=http://localhost:3000 BOT_API_TOKEN=... node scripts/demo-seed.js
'use strict';
const SITE = process.env.SITE || 'http://localhost:3000';
const TOKEN = process.env.BOT_API_TOKEN;
if (!TOKEN) { console.error('Set BOT_API_TOKEN (same value as the server).'); process.exit(1); }

const H = { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' };
const call = async (method, path, body) => {
  const r = await fetch(`${SITE}/api/bot${path}`, { method, headers: H, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  if (!r.ok) throw new Error(`${path}: ${j.error}`);
  return j;
};

const FIRST = ['Thrall', 'Varok', 'Jaina', 'Anduin', 'Sylvas', 'Rexxar', 'Garona', 'Tirion', 'Magni', 'Valeera', 'Kael', 'Malorne', 'Rokhan', 'Brann', 'Moira', 'Liadrin', 'Talan', 'Aerith', 'Drakk', 'Zalra', 'Orla', 'Fenwick', 'Isolde', 'Bram', 'Kaelen', 'Mira', 'Torvald', 'Yrel', 'Nessa', 'Grimm', 'Sable', 'Hollis', 'Eira', 'Corwin', 'Lysa', 'Dorn', 'Vex', 'Ashka'];
const LAST = ['Ironhide', 'Stormbrew', 'Duskwhisper', 'Emberfall', 'Frostmane', 'Blackthorn', 'Sunstrider', 'Grimtotem', 'Lightbringer', 'Shadowmoon', 'Wildmane', 'Steelfist'];

(async () => {
  const specs = await call('GET', '/specs');
  const pick = (cls, role) => specs.filter((s) => s.class_name === cls && (!role || s.role === role));
  const plan = [
    ['Warrior', 'tank'], ['Warrior', 'tank'], ['Druid', 'tank'], ['Paladin', 'tank'],
    ['Priest', 'healer'], ['Priest', 'healer'], ['Priest', 'healer'], ['Paladin', 'healer'], ['Paladin', 'healer'], ['Druid', 'healer'], ['Shaman', 'healer'], ['Shaman', 'healer'], ['Priest', 'healer'], ['Druid', 'healer'],
    ['Warrior', 'melee'], ['Warrior', 'melee'], ['Warrior', 'melee'], ['Rogue', 'melee'], ['Rogue', 'melee'], ['Rogue', 'melee'], ['Rogue', 'melee'], ['Paladin', 'melee'], ['Shaman', 'melee'], ['Druid', 'melee'],
    ['Mage', 'ranged'], ['Mage', 'ranged'], ['Mage', 'ranged'], ['Mage', 'ranged'], ['Warlock', 'ranged'], ['Warlock', 'ranged'], ['Warlock', 'ranged'], ['Hunter', 'ranged'], ['Hunter', 'ranged'], ['Hunter', 'ranged'], ['Priest', 'ranged'], ['Druid', 'ranged'], ['Shaman', 'ranged'], ['Hunter', 'ranged'],
  ];
  const raids = await call('GET', '/raids/upcoming');
  const statuses = ['signed', 'signed', 'signed', 'signed', 'signed', 'tentative', 'late', 'signed', 'absent'];
  for (let i = 0; i < plan.length; i++) {
    const [cls, role] = plan[i];
    const spec = pick(cls, role)[i % pick(cls, role).length];
    const discordId = String(900000000000000000n + BigInt(i));
    const name = FIRST[i % FIRST.length];
    const surname = LAST[(i * 7) % LAST.length];
    try {
      const c = await call('POST', '/characters', { discord_id: discordId, discord_name: name.toLowerCase(), name, surname, spec: spec.id });
      for (const r of raids.slice(0, 2)) {
        await call('POST', '/signup', { discord_id: discordId, raid_id: r.id, character_id: c.id, status: statuses[(i + r.id) % statuses.length] });
      }
      process.stdout.write('.');
    } catch (e) { console.log(`\n${e.message}`); }
  }
  console.log(`\nSeeded ${plan.length} characters${raids.length ? ` and signed them up to ${Math.min(2, raids.length)} raid(s)` : ' (create a raid first to get signups)'}.`);
})();
