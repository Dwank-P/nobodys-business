'use strict';
// Raid reminders: the bot DMs everyone signed up a set time before the raid (per raid, or the site default),
// with buttons to say they're running late or can't make it.
const { all, get, run, getSettings } = require('./db');

const defaultMinutes = () => {
  const v = getSettings().remind_default_min;
  return v === undefined || v === null || v === '' ? 60 : Math.max(0, Number(v) || 0);
};
const minutesFor = (raid) => (raid.remind_min == null ? defaultMinutes() : raid.remind_min);
// soft reserve nudges: off unless the site default or the raid sets a time
const srDefaultMinutes = () => Math.max(0, Number(getSettings().sr_remind_default_min) || 0);
const srMinutesFor = (raid) => (raid.sr_remind_min == null ? srDefaultMinutes() : raid.sr_remind_min);

// DMs everyone signed up who hasn't used all their soft reserves; returns how many went out
async function sendSr(raid) {
  const loot = require('./loot');
  if (loot.modeFor(raid) !== 'softres' || !loot.srOpen(raid)) return 0;
  const discord = require('./discord');
  const site = (process.env.SITE_URL || '').replace(/\/$/, '');
  const n = loot.srCountFor(raid);
  const people = all(`SELECT u.discord_id, c.name || COALESCE(' ' || c.surname, '') AS name, (SELECT COUNT(*) FROM soft_reserves r WHERE r.raid_id = s.raid_id AND r.character_id = s.character_id) AS done
    FROM signups s JOIN characters c ON c.id = s.character_id JOIN users u ON u.id = s.user_id
    WHERE s.raid_id = ? AND s.status IN ('signed','late','tentative') AND u.discord_id IS NOT NULL`, raid.id).filter((p) => p.done < n);
  const t = Math.floor(Date.parse(raid.starts_at) / 1000);
  // one DM per person, however many of their characters are signed up
  const byUser = new Map();
  for (const p of people) byUser.set(p.discord_id, [...(byUser.get(p.discord_id) || []), p]);
  const what = (p) => `**${p.name}** has ${p.done ? `reserved ${p.done} of ${n}` : `no soft reserve${n === 1 ? '' : 's'} yet`}`;
  let sent = 0;
  for (const [discordId, list] of byUser) {
    const ok = await discord.dm(discordId, {
      content: `👕 **${raid.title}** starts <t:${t}:R> and ${list.map(what).join(', and ')}. Pick ${n === 1 ? 'your reserve' : `up to ${n}`} before the raid starts.`,
      buttons: [{ id: `sr:${raid.id}`, label: 'Soft reserve' }],
      links: site ? [{ label: 'Open the raid', url: `${site}/raids/${raid.id}` }] : [],
    });
    if (ok) sent++;
    await new Promise((r) => setTimeout(r, 300));
  }
  return sent;
}

function text(raid, chars) {
  const t = Math.floor(Date.parse(raid.starts_at) / 1000);
  return `⏰ **${raid.title}** starts <t:${t}:R> (<t:${t}:t>). You're signed up${chars.length ? ` as **${chars.join(', ')}**` : ''}.`;
}

// sends one raid's reminders now; returns how many went out
async function send(raid) {
  const discord = require('./discord');
  const site = (process.env.SITE_URL || '').replace(/\/$/, '');
  const people = all(`SELECT u.discord_id, GROUP_CONCAT(c.name, ', ') AS chars FROM signups s JOIN characters c ON c.id = s.character_id JOIN users u ON u.id = s.user_id
    WHERE s.raid_id = ? AND s.status IN ('signed','late','tentative') AND u.discord_id IS NOT NULL GROUP BY u.discord_id`, raid.id);
  const gid = raid.discord_posted_channel_id && raid.discord_message_id ? discord.guildId() : null;
  const links = [];
  if (gid) links.push({ label: 'Signup post', url: `https://discord.com/channels/${gid}/${raid.discord_posted_channel_id}/${raid.discord_message_id}` });
  if (site) links.push({ label: 'Open the raid', url: `${site}/raids/${raid.id}` });
  let n = 0;
  for (const p of people) {
    const ok = await discord.dm(p.discord_id, {
      content: text(raid, p.chars ? p.chars.split(', ') : []),
      buttons: [{ id: `rm:late:${raid.id}`, label: 'Running late' }, { id: `rm:absent:${raid.id}`, label: "Can't make it", style: 'danger' }],
      links,
    });
    if (ok) n++;
    await new Promise((r) => setTimeout(r, 300));
  }
  return n;
}

let timer = null; let busy = false;
async function tick() {
  if (busy) return; busy = true;
  try {
    if (!require('./discord').status?.() || require('./discord').status().state !== 'online') return;
    const now = Date.now();
    const raids = all("SELECT * FROM raids WHERE status IN ('open','locked') AND remind_sent = 0 AND starts_at > ? AND starts_at <= ?",
      new Date(now).toISOString(), new Date(now + 7 * 864e5).toISOString());
    for (const raid of raids) {
      const m = minutesFor(raid);
      if (!m) continue;
      if (now < Date.parse(raid.starts_at) - m * 60e3) continue;
      run('UPDATE raids SET remind_sent = 1 WHERE id = ?', raid.id);
      const n = await send(raid).catch(() => 0);
      if (n) console.log(`[reminders] ${raid.title}: reminded ${n}`);
    }
    const srRaids = all("SELECT * FROM raids WHERE status = 'open' AND sr_remind_sent = 0 AND starts_at > ? AND starts_at <= ?",
      new Date(now).toISOString(), new Date(now + 7 * 864e5).toISOString());
    for (const raid of srRaids) {
      const m = srMinutesFor(raid);
      if (!m || now < Date.parse(raid.starts_at) - m * 60e3) continue;
      run('UPDATE raids SET sr_remind_sent = 1 WHERE id = ?', raid.id);
      const n = await sendSr(raid).catch(() => 0);
      if (n) console.log(`[reminders] ${raid.title}: nudged ${n} about soft reserves`);
    }
  } finally { busy = false; }
}
function start() {
  if (timer) return;
  timer = setInterval(() => tick().catch((e) => console.warn('[reminders]', e.message)), 60e3);
  timer.unref?.();
}

module.exports = { defaultMinutes, minutesFor, srDefaultMinutes, srMinutesFor, send, sendSr, tick, start };
