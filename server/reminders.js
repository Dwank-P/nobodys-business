'use strict';
// Raid reminders: the bot DMs everyone signed up a set time before the raid (per raid, or the site default),
// with buttons to say they're running late or can't make it.
const { all, get, run, getSettings } = require('./db');

const defaultMinutes = () => {
  const v = getSettings().remind_default_min;
  return v === undefined || v === null || v === '' ? 60 : Math.max(0, Number(v) || 0);
};
const minutesFor = (raid) => (raid.remind_min == null ? defaultMinutes() : raid.remind_min);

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
  } finally { busy = false; }
}
function start() {
  if (timer) return;
  timer = setInterval(() => tick().catch((e) => console.warn('[reminders]', e.message)), 60e3);
  timer.unref?.();
}

module.exports = { defaultMinutes, minutesFor, send, tick, start };
