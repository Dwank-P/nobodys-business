'use strict';
// Nobody's Business Discord bot: posts raid signup messages with buttons, keeps them updated,
// and offers slash commands for linking accounts, adding characters and signing up.
const {
  Client, GatewayIntentBits, Events, REST, Routes, SlashCommandBuilder, EmbedBuilder, Partials,
  ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, MessageFlags, ChannelType, PermissionFlagsBits,
  ModalBuilder, TextInputBuilder, TextInputStyle, PermissionsBitField,
} = require('discord.js');

// Config is set by createBot() (the website starts the bot in-process), or from env when run standalone.
let TOKEN = null;
let GUILD_ID = null; // optional: limit to one server; otherwise every server the bot is in
let API = 'http://127.0.0.1:3000';
let BOT_API_TOKEN = null;
let SITE_URL = '';
let POLL_MS = 15000;


async function api(method, path, body) {
  const res = await fetch(`${API}/api/bot${path}`, {
    method,
    headers: { Authorization: `Bearer ${BOT_API_TOKEN}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `API ${res.status}`);
  return data;
}

const ROLE_EMOJI = { tank: '🛡️', healer: '💚', melee: '⚔️', ranged: '🏹' };
const ROLE_NAME = { tank: 'Tanks', healer: 'Healers', melee: 'Melee', ranged: 'Ranged' };
const STATUS_EMOJI = { signed: '✅', tentative: '❔', late: '⏰', absent: '❌' };
const CLASS_EMOJI = {
  Warrior: '🟫', Paladin: '🩷', Hunter: '🟩', Rogue: '🟨', Priest: '⬜', Shaman: '🟦', Mage: '🩵', Warlock: '🟪', Druid: '🟧',
};

// ---------- Slash commands ----------
const commands = [
  new SlashCommandBuilder().setName('link').setDescription('Link your Discord to your guild website account')
    .addStringOption((o) => o.setName('code').setDescription('The code shown on your profile page').setRequired(true)),
  new SlashCommandBuilder().setName('character').setDescription('Manage your characters')
    .addSubcommand((s) => s.setName('add').setDescription('Add a Forever character (looked up on the armory)')
      .addStringOption((o) => o.setName('name').setDescription('First name').setRequired(true))
      .addStringOption((o) => o.setName('surname').setDescription('Surname').setRequired(true))
      .addStringOption((o) => o.setName('spec').setDescription('Main spec').setAutocomplete(true))
      .addStringOption((o) => o.setName('region').setDescription('Region').addChoices({ name: 'US', value: 'us' }, { name: 'EU', value: 'eu' })))
    .addSubcommand((s) => s.setName('list').setDescription('Show your characters')),
  new SlashCommandBuilder().setName('raids').setDescription('List upcoming raids'),
  new SlashCommandBuilder().setName('signup').setDescription('Sign up for a raid')
    .addIntegerOption((o) => o.setName('raid').setDescription('Raid').setRequired(true).setAutocomplete(true))
    .addStringOption((o) => o.setName('status').setDescription('Status').addChoices(
      { name: 'Signed up', value: 'signed' }, { name: 'Tentative', value: 'tentative' }, { name: 'Late', value: 'late' }, { name: 'Absent', value: 'absent' })),
  new SlashCommandBuilder().setName('dkp').setDescription('Your DKP points'),
  new SlashCommandBuilder().setName('help').setDescription('What this bot can do'),
  new SlashCommandBuilder().setName('search').setDescription('Find who in the guild can craft a recipe, and ask them')
    .addStringOption((o) => o.setName('recipe').setDescription('Recipe or item name, e.g. Flask of the Titans').setRequired(true).setAutocomplete(true)),
  new SlashCommandBuilder().setName('armory').setDescription('Get the armory link for a Forever character')
    .addStringOption((o) => o.setName('character').setDescription('First name and surname').setRequired(true)),
].map((c) => c.toJSON());

// Commands are registered per server so they appear instantly
async function registerCommands(client, guildIds) {
  const rest = new REST({ version: '10' }).setToken(TOKEN);
  for (const gid of guildIds) {
    try {
      await rest.put(Routes.applicationGuildCommands(client.application.id, gid), { body: commands });
      console.log(`[bot] Registered ${commands.length} slash commands in server ${gid}`);
    } catch (e) { console.error(`[bot] Command registration failed in ${gid}:`, e.message); }
  }
}
const guildIds = (client) => (GUILD_ID ? [GUILD_ID] : [...client.guilds.cache.keys()]);

// ---------- Raid embed ----------
const ts = (iso, style) => `<t:${Math.floor(new Date(iso).getTime() / 1000)}:${style}>`;
const trimList = (arr, max = 1000) => {
  let out = '';
  for (let i = 0; i < arr.length; i++) {
    const line = `${arr[i]}\n`;
    if ((out + line).length > max - 20) return `${out}…and ${arr.length - i} more`;
    out += line;
  }
  return out || '—';
};

function raidMessage(r) {
  const active = r.signups.filter((s) => s.status !== 'absent');
  const color = r.status === 'cancelled' ? 0xe5636a : r.status === 'locked' ? 0xf0ad4e : 0xe2b866;
  const rostered = r.summary.counts.roster > 0;
  const G = Math.ceil(r.size / 5); const T = r.team_count || 1;
  const embed = new EmbedBuilder()
    .setColor(color)
    .setTitle(`${r.status === 'cancelled' ? '~~' : ''}${r.title}${r.status === 'cancelled' ? '~~ (cancelled)' : ''}`)
    .setDescription([
      `${ic('ui_calendar', '📅')} ${ts(r.starts_at, 'F')} (${ts(r.starts_at, 'R')})`,
      `${ic('ui_clock', '⏱️')} ${Math.round(r.duration_min / 6) / 10}h  ${ic('ui_users', '👥')} ${r.size}-man${r.instance_name && r.instance_name !== r.title ? ` · ${r.instance_name}` : ''}`,
      r.description ? `\n${r.description.slice(0, 600)}` : '',
      r.status === 'locked' ? '\n🔒 **Signups are locked.**' : !r.signups_open && r.status === 'open' ? '\n🔒 **Signups are closed.**' : '',
    ].filter(Boolean).join('\n'))
    .setFooter({ text: `Led by ${r.creator_name || 'unknown'} · ${active.length} signed up for ${r.size * (r.team_count || 1)} spots${(r.team_count || 1) > 1 ? ` (${r.team_count} teams)` : ''}${active.length > r.size * (r.team_count || 1) ? ' (extras go on the bench)' : ''}` })
    .setTimestamp(new Date(r.starts_at));
  if (SITE_URL) embed.setURL(`${SITE_URL}/raids/${r.id}`);

  const targets = { tank: r.target_tanks, healer: r.target_healers };
  // the spec icon already says the spec, so the name is only spelled out when there's no icon for it
  // soft reserve raids: a shirt after each name, green when all reserves are picked, yellow part way, red none yet
  const sr = r.loot?.mode === 'softres' ? r.loot : null;
  const srIc = (s) => {
    if (!sr) return '';
    const n = sr.sr_done?.[s.character_id] || 0;
    return n >= sr.sr_count ? ` ${ic('sr_full', '🟢')}` : n ? ` ${ic('sr_part', '🟡')}` : ` ${ic('sr_none', '🔴')}`;
  };
  const line = (s) => `${statusIc(s.status)} ${specIcon(s)} **${s.full_name}**${s.lead_role === 'leader' ? ` ${ic('lead_leader', '👑')}` : s.lead_role === 'assist' ? ` ${ic('lead_assist', '⭐')}` : ''}${hasSpecIcon(s) ? '' : ` · ${s.spec_name || '?'}`}${s.flex_spec_name ? ` ↔ ${roleIc(s.playing_flex ? s.main_role : s.flex_role)}` : ''}${srIc(s)}`;
  // one inline field per role; custom emojis don't show in field titles, so the role heading sits at the top of the field
  // titled: the role name is the field's title (plain text, as Discord can't show custom emojis there), so the
  // columns sit right under a team header instead of below an empty title line
  const roleFields = (list, { withGroup = false, showTargets = false, skipEmpty = false, titled = false } = {}) => {
    for (const role of ['tank', 'healer', 'melee', 'ranged']) {
      const l = list.filter((x) => x.role === role).sort((a, b) => (a.group_no || 99) - (b.group_no || 99) || (a.position ?? 0) - (b.position ?? 0));
      if (skipEmpty && !l.length) continue;
      const count = showTargets && targets[role] != null ? `${l.length}/${targets[role]}` : `${l.length}`;
      const lines = l.length ? l.map((x) => line(x)) : ['—'];
      embed.addFields(titled
        ? { name: `${ROLE_NAME[role]} (${count})`, value: trimList(lines), inline: true }
        : { name: '\u200b', value: trimList([`${roleIc(role)} **${ROLE_NAME[role]}** (${count})`, ...lines]), inline: true });
    }
  };
  if (!rostered) {
    roleFields(active, { showTargets: true });
  } else {
    // each team as its own block, then whoever isn't assigned yet, then the bench
    const inTeam = (x, t) => x.roster_state === 'roster' && Math.ceil(x.group_no / G) === t;
    for (let t = 1; t <= T; t++) {
      const team = active.filter((x) => inTeam(x, t));
      if (!team.length && T > 1) continue;
      embed.addFields({ name: '\u200b', value: `**${T > 1 ? (r.team_labels?.[t - 1] || `Team ${t}`) : 'Roster'} · ${team.length}/${r.size}**`, inline: false });
      roleFields(team, { withGroup: true, skipEmpty: true, titled: true });
    }
    const pool = active.filter((x) => !x.roster_state || x.roster_state === 'pending');
    if (pool.length) {
      embed.addFields({ name: '\u200b', value: `**Not assigned yet · ${pool.length}**`, inline: false });
      roleFields(pool, { skipEmpty: true, titled: true });
    }
    const bench = active.filter((x) => x.roster_state === 'bench');
    if (bench.length) embed.addFields({ name: `Bench (${bench.length})`, value: trimList(bench.map((x) => `${specIcon(x)} ${x.full_name}`), 900), inline: false });
  }
  const absent = r.signups.filter((s) => s.status === 'absent');
  if (absent.length) embed.addFields({ name: `Absent (${absent.length})`, value: trimList(absent.map((s) => s.full_name), 500), inline: false });
  // loot rules, and for soft reserve raids what's been reserved
  if (r.loot) {
    const lines = r.loot.rules.map((x) => `• ${x}`);
    if (sr) {
      // just who's done; the reserved items themselves are on the site
      const going = r.signups.filter((s) => s.status !== 'absent');
      const full = going.filter((s) => (sr.sr_done?.[s.character_id] || 0) >= sr.sr_count).length;
      const part = going.filter((s) => { const n = sr.sr_done?.[s.character_id] || 0; return n && n < sr.sr_count; }).length;
      lines.push(`${ic('sr_full', '🟢')} ${full} done${part ? ` · ${ic('sr_part', '🟡')} ${part} part way` : ''} · ${ic('sr_none', '🔴')} ${going.length - full - part} not yet`);
    }
    embed.addFields({ name: `Loot: ${r.loot.label}`, value: lines.join('\n').slice(0, 1020), inline: false });
  }
  if (embed.data.fields.length > 24) embed.spliceFields(23, embed.data.fields.length - 23, { name: '\u200b', value: 'More on the site.', inline: false });
  embed.addFields({ name: '\u200b', value: `DPS ${r.summary.roles.melee + r.summary.roles.ranged}/${r.target_dps} · Rostered ${r.summary.counts.roster}/${r.size * T}${T > 1 ? ` across ${T} teams` : ''}`, inline: false });

  const disabled = r.status !== 'open' || !r.signups_open;
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`su:${r.id}:signed`).setLabel('Sign up').setEmoji(btnIc('st_signed', '✅')).setStyle(ButtonStyle.Success).setDisabled(disabled),
    new ButtonBuilder().setCustomId(`su:${r.id}:tentative`).setLabel('Tentative').setEmoji(btnIc('st_tentative', '❔')).setStyle(ButtonStyle.Secondary).setDisabled(disabled),
    new ButtonBuilder().setCustomId(`su:${r.id}:late`).setLabel('Late').setEmoji(btnIc('st_late', '⏰')).setStyle(ButtonStyle.Secondary).setDisabled(disabled),
    new ButtonBuilder().setCustomId(`su:${r.id}:absent`).setLabel('Absent').setEmoji(btnIc('st_absent', '❌')).setStyle(ButtonStyle.Danger).setDisabled(disabled),
  );
  const rows = [row];
  if (r.loot?.mode === 'softres') {
    rows.push(new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`sr:${r.id}`).setLabel(r.loot.sr_open ? 'Soft reserve' : r.loot.sr_locked ? 'Soft reserves locked' : 'Soft reserves closed').setEmoji(r.loot.sr_locked ? '🔒' : '📌').setStyle(ButtonStyle.Primary).setDisabled(!r.loot.sr_open)));
  }
  if (SITE_URL) {
    rows.push(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setLabel('Open roster').setStyle(ButtonStyle.Link).setURL(`${SITE_URL}/raids/${r.id}`),
      // straight to the site's add-character window (signs in with Discord first if needed)
      new ButtonBuilder().setLabel('Add a character').setEmoji('➕').setStyle(ButtonStyle.Link).setURL(`${SITE_URL}/characters?add=1`),
    ));
  }
  return { embeds: [embed], components: rows };
}

// ---------- Class and spec icons ----------
// The bot uploads WoW's spec icons as its own application emojis once, then uses them in raid posts.
// Application emojis belong to the bot, so they work in any server it's in without using server emoji slots.
const SPEC_ICONS = {
  'Warrior|Protection': 'ability_warrior_defensivestance', 'Warrior|Arms': 'ability_warrior_savageblow', 'Warrior|Fury': 'ability_warrior_innerrage',
  'Paladin|Holy': 'spell_holy_holybolt', 'Paladin|Protection': 'spell_holy_devotionaura', 'Paladin|Retribution': 'spell_holy_auraoflight',
  'Hunter|Beast Mastery': 'ability_hunter_beasttaming', 'Hunter|Marksmanship': 'ability_marksmanship', 'Hunter|Survival': 'ability_hunter_swiftstrike',
  'Rogue|Assassination': 'ability_rogue_eviscerate', 'Rogue|Combat': 'ability_backstab', 'Rogue|Subtlety': 'ability_stealth',
  'Priest|Discipline': 'spell_holy_wordfortitude', 'Priest|Holy': 'spell_holy_guardianspirit', 'Priest|Shadow': 'spell_shadow_shadowwordpain',
  'Shaman|Elemental': 'spell_nature_lightning', 'Shaman|Enhancement': 'spell_nature_lightningshield', 'Shaman|Restoration': 'spell_nature_magicimmunity',
  'Mage|Arcane': 'spell_holy_magicalsentry', 'Mage|Fire': 'spell_fire_firebolt02', 'Mage|Frost': 'spell_frost_frostbolt02',
  'Warlock|Affliction': 'spell_shadow_deathcoil', 'Warlock|Demonology': 'spell_shadow_metamorphosis', 'Warlock|Destruction': 'spell_shadow_rainoffire',
  'Druid|Balance': 'spell_nature_starfall', 'Druid|Feral (Bear)': 'ability_racial_bearform', 'Druid|Feral (Cat)': 'ability_druid_catform', 'Druid|Restoration': 'spell_nature_healingtouch',
  // class icons, for characters with no spec set
  Warrior: 'classicon_warrior', Paladin: 'classicon_paladin', Hunter: 'classicon_hunter', Rogue: 'classicon_rogue', Priest: 'classicon_priest',
  Shaman: 'classicon_shaman', Mage: 'classicon_mage', Warlock: 'classicon_warlock', Druid: 'classicon_druid',
};
const iconEmoji = new Map(); // 'Class|Spec' or 'Class' -> '<:name:id>'
// The bot's own role/status icons (bot/icons/*.png, drawn to match the website). Bump ICON_VER when they change.
const ICON_VER = 1;
const ICON_DIR = require('node:path').join(__dirname, 'icons');
const uiEmoji = new Map(); // 'role_tank' -> { str: '<:nb_role_tank_v1:id>', id, name }
const ic = (key, fallback = '') => uiEmoji.get(key)?.str || fallback;
const roleIc = (role) => ic(`role_${role}`, ROLE_EMOJI[role] || '');
const statusIc = (st) => ic(`st_${st}`, STATUS_EMOJI[st] || '');
const btnIc = (key, fallback) => (uiEmoji.get(key) ? { id: uiEmoji.get(key).id, name: uiEmoji.get(key).name } : fallback);
const emojiName = (key) => `nb_${key.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')}`.slice(0, 32);
async function ensureEmojis(client) {
  const mgr = client.application?.emojis;
  if (!mgr) return false;
  const existing = await mgr.fetch().catch((e) => { console.warn('[bot] Could not list the bot\'s emojis:', e.message); return null; });
  if (!existing) return false;
  let made = 0;
  // our own icons, from files shipped with the bot
  const fs = require('node:fs');
  const wanted = new Set();
  for (const file of fs.readdirSync(ICON_DIR).filter((f) => f.endsWith('.png'))) {
    const key = file.replace(/\.png$/, '');
    const name = `nb_${key}_v${ICON_VER}`.slice(0, 32);
    wanted.add(name);
    let e = existing.find((x) => x.name === name);
    if (!e) {
      try { e = await mgr.create({ attachment: fs.readFileSync(require('node:path').join(ICON_DIR, file)), name }); made++; }
      catch (err) { console.warn(`[bot] Icon ${key}: ${err.message}`); continue; }
    }
    uiEmoji.set(key, { str: `<:${e.name}:${e.id}>`, id: e.id, name: e.name });
  }
  // tidy away older versions of our own icons
  for (const e of existing.values ? existing.values() : []) {
    if (/^nb_(role|st|lead|ui|sr)_[a-z]+_v\d+$/.test(e.name) && !wanted.has(e.name)) await e.delete().catch(() => {});
  }
  for (const [key, icon] of Object.entries(SPEC_ICONS)) {
    const name = emojiName(key);
    let e = existing.find((x) => x.name === name);
    if (!e) {
      try {
        const res = await fetch(`https://wow.zamimg.com/images/wow/icons/large/${icon}.jpg`, { signal: AbortSignal.timeout(15e3) });
        if (!res.ok) throw new Error(`icon download ${res.status}`);
        e = await mgr.create({ attachment: Buffer.from(await res.arrayBuffer()), name });
        made++;
      } catch (err) { console.warn(`[bot] Spec icon ${key}: ${err.message}`); continue; }
    }
    iconEmoji.set(key, `<:${e.name}:${e.id}>`);
  }
  if (made) console.log(`[bot] Uploaded ${made} class and spec icons as bot emojis`);
  return iconEmoji.size > 0;
}
// spec icon, then class icon, then a coloured square
const specIcon = (s) => iconEmoji.get(`${s.class_name}|${s.spec_name}`) || iconEmoji.get(s.class_name) || CLASS_EMOJI[s.class_name] || '▫️';
const hasSpecIcon = (s) => iconEmoji.has(`${s.class_name}|${s.spec_name}`);

// ---------- Final team message ----------
function rosterMessage(r) {
  const rostered = r.signups.filter((s) => s.roster_state === 'roster');
  const bench = r.signups.filter((s) => s.roster_state === 'bench');
  const G = Math.ceil(r.size / 5); const T = r.team_count || 1;
  const line = (s) => `${roleIc(s.role)} ${specIcon(s)} **${s.full_name}**${hasSpecIcon(s) || !s.spec_name ? '' : ` · ${s.spec_name}`}${s.playing_flex ? ' (flex)' : ''}${s.lead_role === 'leader' ? ` ${ic('lead_leader', '👑')} Raid leader` : s.lead_role === 'assist' ? ` ${ic('lead_assist', '⭐')} Assist` : ''}`;
  // one embed per team (a single team keeps the plain "Final team" title)
  const embeds = [];
  for (let t = 1; t <= T; t++) {
    const inTeam = rostered.filter((s) => Math.ceil((s.group_no || 1) / G) === t);
    if (T > 1 && !inTeam.length) continue;
    const embed = new EmbedBuilder()
      .setColor([0x4fd46b, 0x5aa7ff, 0xc77dff, 0xffa040, 0xe5636a, 0x46d9c9, 0xe2b866, 0x9d9d9d][(t - 1) % 8])
      .setTitle(T > 1 ? `${r.team_labels?.[t - 1] || `Team ${t}`}: ${r.title}` : `Final team: ${r.title}`)
      .setDescription(`${ic('ui_calendar', '📅')} ${ts(r.starts_at, 'F')} (${ts(r.starts_at, 'R')})  ${ic('ui_users', '👥')} ${inTeam.length}/${r.size} players`);
    if (SITE_URL) embed.setURL(`${SITE_URL}/raids/${r.id}${T > 1 ? `#team-${t}` : ''}`);
    for (let g = 1; g <= G; g++) {
      const list = inTeam.filter((s) => (s.group_no || 1) === (t - 1) * G + g);
      if (list.length) embed.addFields({ name: `Group ${g}`, value: trimList(list.map(line)), inline: true });
    }
    embeds.push(embed);
  }
  if (bench.length) {
    const last = embeds[embeds.length - 1] || new EmbedBuilder().setTitle(`Final team: ${r.title}`);
    last.addFields({ name: `Bench (${bench.length})`, value: trimList(bench.map((s) => s.full_name), 700), inline: false });
    if (!embeds.length) embeds.push(last);
  }
  embeds[embeds.length - 1]?.setTimestamp(new Date(r.starts_at));
  // mention the players who are in, so they get a ping when it's first posted
  const ids = [...new Set(rostered.map((s) => s.discord_id).filter(Boolean))];
  const content = ids.length ? `${T > 1 ? `Teams are up` : `You're in`} for **${r.title}**: ${ids.map((id) => `<@${id}>`).join(' ')}`.slice(0, 1900) : null;
  const rows = SITE_URL ? [new ActionRowBuilder().addComponents(new ButtonBuilder().setLabel('Open roster').setStyle(ButtonStyle.Link).setURL(`${SITE_URL}/raids/${r.id}`))] : [];
  return { content, embeds: embeds.slice(0, 10), components: rows, allowedMentions: { users: ids } };
}
const seenRoster = new Map();
async function syncRoster(client, channel, r) {
  if (!r.roster_post && !r.roster_message_id) return;
  if (r.roster_post) {
    // (re)post: remove the old one so the new post pings and sits at the bottom of the channel
    if (r.roster_message_id) {
      const oldCh = await client.channels.fetch(r.roster_channel_id || channel.id).catch(() => null);
      const old = oldCh && (await oldCh.messages.fetch(r.roster_message_id).catch(() => null));
      if (old) await old.delete().catch(() => {});
    }
    const msg = await channel.send(rosterMessage(r));
    await api('POST', `/raids/${r.id}/roster-message`, { message_id: msg.id, channel_id: channel.id });
    seenRoster.set(r.id, r.version);
    console.log(`[bot] Posted final team for raid ${r.id}`);
  } else if (seenRoster.get(r.id) !== r.version) {
    // keep the posted team in step with roster changes (edits don't ping again)
    const ch = await client.channels.fetch(r.roster_channel_id || channel.id).catch(() => null);
    const msg = ch && (await ch.messages.fetch(r.roster_message_id).catch(() => null));
    if (msg) { const m = rosterMessage(r); await msg.edit({ content: m.content, embeds: m.embeds, components: m.components, allowedMentions: { users: [] } }); }
    seenRoster.set(r.id, r.version);
  }
}

// ---------- Sync loop ----------
const seen = new Map(); // raidId -> version posted
// ---------- Crafting requests ----------
const CRAFT_STATE = {
  open: null, completed: '✅ Completed: crafted and received.', declined: '❌ The crafter declined this request.', cancelled: '↩️ Cancelled by the person who asked.',
};
// The request message: summary, where it stands, and buttons for each side
function craftMessage(q) {
  const d = q.details;
  const lines = [
    `<@${q.requester_discord}> is asking **${q.crafter_name}** (<@${q.crafter_discord}>) to make this.`,
    q.profession ? `${q.profession}${q.skill ? ` ${q.skill}` : ''}` : null,
    d?.makes ? `Makes **${d.makes.name}**${d.makes.quantity > 1 ? ` ×${d.makes.quantity}` : ''}` : null,
    q.note ? `> ${q.note.replace(/\n/g, '\n> ')}` : null,
  ];
  const embed = new EmbedBuilder().setColor(q.state === 'completed' ? 0x4fd46b : ['declined', 'cancelled'].includes(q.state) ? 0x6b7280 : 0xe2b866)
    .setTitle(q.recipe_name).setDescription(lines.filter(Boolean).join('\n'));
  if (d?.reagents?.length) embed.addFields({ name: 'Reagents', value: d.reagents.map((r) => `${r.quantity}× ${r.name}`).join('\n').slice(0, 1000) });
  const status = CRAFT_STATE[q.state] || [
    q.crafter_done_at ? `✅ ${q.crafter_player} marked it crafted` : `⏳ Waiting for ${q.crafter_player} to craft it`,
    q.requester_done_at ? `✅ ${q.requester_name} marked it received` : `⏳ Waiting for ${q.requester_name} to confirm they received it`,
  ].join('\n');
  embed.addFields({ name: 'Status', value: status });
  if (SITE_URL) embed.setURL(`${SITE_URL}/crafting?q=${encodeURIComponent(q.recipe_name)}`);
  const open = ['open', 'pending', 'posting'].includes(q.state);
  const components = open ? [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`cr:${q.id}:crafted`).setLabel('Crafted').setEmoji('🔨').setStyle(ButtonStyle.Success).setDisabled(!!q.crafter_done_at),
    new ButtonBuilder().setCustomId(`cr:${q.id}:received`).setLabel('Received').setEmoji('📦').setStyle(ButtonStyle.Success).setDisabled(!!q.requester_done_at),
    new ButtonBuilder().setCustomId(`cr:${q.id}:decline`).setLabel('Decline').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`cr:${q.id}:cancel`).setLabel('Cancel request').setStyle(ButtonStyle.Secondary),
  )] : [];
  return { embeds: [embed], components };
}
async function onCraftButton(i) {
  const [, id, action] = i.customId.split(':');
  let res;
  try { res = await api('POST', `/craft-requests/${id}/action`, { discord_id: i.user.id, action }); }
  catch (e) { return i.reply(eph(`⚠️ ${e.message}`)); }
  const q = res.request;
  // redraw the original request message (the button may be on a reminder)
  if (i.message.id === q.message_id) await i.update(craftMessage(q));
  else {
    await i.update({ components: [] }).catch(() => {});
    const orig = await i.channel.messages.fetch(q.message_id).catch(() => null);
    if (orig) await orig.edit(craftMessage(q)).catch(() => {});
  }
  if (q.state === 'completed') await i.channel.send(`✅ **${q.recipe_name}** is done. Thanks, <@${q.crafter_discord}>!`).catch(() => {});
  await closeIfDone(i.channel, q);
}
// every request between the two is finished: close (archive) the thread; a new request reopens it
async function closeIfDone(thread, q) {
  if (!thread || q.pair_open > 0 || ['open', 'pending', 'posting'].includes(q.state)) return;
  if (thread.archived) return;
  await thread.send('📦 All requests between you two are finished, so this thread is closing. A new request opens it again.').catch(() => {});
  await thread.setArchived(true, 'Crafting requests finished').catch(() => {});
}
// Follow-ups when one side has marked it done and the other hasn't (declined/cancelled requests are closed, so never)
async function craftReminders(client) {
  let due; try { due = await api('GET', '/craft-requests/reminders'); } catch { return; }
  for (const q of due) {
    const thread = await client.channels.fetch(q.thread_id).catch(() => null);
    if (thread) {
      if (thread.archived) await thread.setArchived(false).catch(() => {});
      const crafterDone = !!q.crafter_done_at;
      const who = crafterDone ? q.requester_discord : q.crafter_discord;
      const text = crafterDone
        ? `<@${who}>, ${q.crafter_player} marked **${q.recipe_name}** as crafted. Did you get it?`
        : `<@${who}>, ${q.requester_name} marked **${q.recipe_name}** as received. Can you confirm you crafted it?`;
      const btn = crafterDone
        ? new ButtonBuilder().setCustomId(`cr:${q.id}:received`).setLabel('Yes, received').setEmoji('📦').setStyle(ButtonStyle.Success)
        : new ButtonBuilder().setCustomId(`cr:${q.id}:crafted`).setLabel('Yes, crafted').setEmoji('🔨').setStyle(ButtonStyle.Success);
      await thread.send({ content: text, components: [new ActionRowBuilder().addComponents(btn)], allowedMentions: { users: [who] } }).catch(() => {});
    }
    await api('POST', `/craft-requests/${q.id}/reminded`, {}).catch(() => {});
  }
  // requests changed on the website: redraw their messages
  let changed; try { changed = await api('GET', '/craft-requests/changed'); } catch { return; }
  for (const q of changed) {
    const thread = await client.channels.fetch(q.thread_id).catch(() => null);
    if (thread?.archived && ['open', 'pending', 'posting'].includes(q.state)) await thread.setArchived(false).catch(() => {});
    const msg = thread && (await thread.messages.fetch(q.message_id).catch(() => null));
    if (msg) await msg.edit(craftMessage(q)).catch(() => {});
    await closeIfDone(thread, q);
    await api('POST', `/craft-requests/${q.id}/cleaned`, {}).catch(() => {});
  }
}
// Discord doesn't let bots make group DMs, so a request opens a private thread in the crafting channel with just
// the requester and the crafter (and the bot). The same two people reuse their thread for later requests.
let craftRun = null; let craftAgain = false;
function syncCraftRequests(client) {
  if (craftRun) { craftAgain = true; return craftRun; }
  craftRun = (async () => {
    try { do { craftAgain = false; await postCraftRequests(client); } while (craftAgain); }
    finally { craftRun = null; }
  })();
  return craftRun;
}
async function postCraftRequests(client) {
  let list;
  try { list = await api('GET', '/craft-requests'); } catch { return; }
  for (const q of list) {
    const pair = [q.requester_discord, q.crafter_discord].sort().join('|');
    try {
      const channel = await client.channels.fetch(q.channel_id).catch(() => null);
      if (!channel || channel.type !== ChannelType.GuildText) throw new Error('The crafting requests channel is missing or isn\'t a text channel.');
      let thread = null;
      if (q.existing_thread) {
        thread = await client.channels.fetch(q.existing_thread).catch(() => null);
        if (thread?.archived) await thread.setArchived(false).catch(() => { thread = null; });
      }
      if (!thread) {
        thread = await channel.threads.create({
          name: `Crafting: ${q.requester_name} & ${q.crafter_player}`.slice(0, 95), type: ChannelType.PrivateThread, invitable: false,
          autoArchiveDuration: 10080, reason: 'Crafting request from the raid site',
        });
      }
      for (const id of [q.requester_discord, q.crafter_discord]) await thread.members.add(id).catch(() => {});
      const msg = await thread.send({ content: `<@${q.crafter_discord}> <@${q.requester_discord}>`, ...craftMessage(q), allowedMentions: { users: [q.requester_discord, q.crafter_discord] } });
      await api('POST', `/craft-requests/${q.id}`, { thread_id: thread.id, channel_id: channel.id, pair, message_id: msg.id });
    } catch (e) {
      console.warn(`[bot] Crafting request ${q.id}: ${e.message}`);
      await api('POST', `/craft-requests/${q.id}`, { error: /Missing Permissions|Missing Access/i.test(e.message) ? 'The bot needs "Create Private Threads" and "Send Messages in Threads" in the crafting channel.' : e.message }).catch(() => {});
    }
  }
}

// ---------- Recipe search channel ----------
// One channel for /search: the bot keeps a pinned how-to at the top and clears everything else people type there.
const recipeChan = { channel_id: null, message_id: null, checked: 0 };
function howtoMessage() {
  const e = new EmbedBuilder().setColor(0xe2b866).setTitle('🔎 Find a crafter')
    .setDescription([
      'Type **`/search`** and a recipe or item name, e.g. `/search Flask of the Titans`, and pick from the suggestions.',
      '',
      'You\'ll see what it makes, the reagents, and everyone in the guild who knows it. Pick a crafter to send them a request: the bot opens a private thread with the two of you.',
      '',
      'Only you see the results. Other messages in this channel are removed to keep it tidy.',
    ].join('\n'));
  if (SITE_URL) e.addFields({ name: 'On the website', value: `[Crafting](${SITE_URL}/crafting): search, your requests and guild stats.` });
  return { embeds: [e] };
}
async function syncRecipeChannel(client) {
  let cfg; try { cfg = await api('GET', '/recipe-channel'); } catch { return; }
  const same = cfg.channel_id === recipeChan.channel_id && cfg.message_id === recipeChan.message_id;
  Object.assign(recipeChan, { channel_id: cfg.channel_id || null, message_id: cfg.message_id || null });
  if (!cfg.channel_id || (same && Date.now() - recipeChan.checked < 10 * 60e3)) return;
  recipeChan.checked = Date.now();
  const ch = await client.channels.fetch(cfg.channel_id).catch(() => null);
  if (!ch?.isTextBased?.()) return;
  const msg = cfg.message_id && (await ch.messages.fetch(cfg.message_id).catch(() => null));
  if (msg) { if (msg.editable) await msg.edit(howtoMessage()).catch(() => {}); return; }
  const sent = await ch.send(howtoMessage()).catch((e) => { console.warn('[bot] recipe how-to post failed:', e.message); return null; });
  if (!sent) return;
  await sent.pin().catch(() => {});
  recipeChan.message_id = sent.id;
  await api('POST', '/recipe-channel', { message_id: sent.id }).catch(() => {});
}
async function onRecipeChannelMessage(client, m) {
  if (!recipeChan.channel_id || m.channelId !== recipeChan.channel_id || m.id === recipeChan.message_id) return;
  if (m.author?.id === client.user.id && !m.system) return; // the bot's own nudges clean themselves up
  await m.delete().catch(() => {});
  if (m.system || m.author?.bot) return;
  const nudge = await m.channel.send({ content: `<@${m.author.id}> this channel is for **/search**, e.g. \`/search Flask of the Titans\`.`, allowedMentions: { users: [m.author.id] } }).catch(() => null);
  if (nudge) setTimeout(() => nudge.delete().catch(() => {}), 8000);
}

// /search: the recipe card, with a crafter picker that opens a request
function recipeCard(card) {
  const r = card.recipe; const d = card.details;
  const e = new EmbedBuilder().setColor(0xe2b866).setTitle(r.name.slice(0, 250)).setDescription([r.profession, d?.makes ? `Makes **${d.makes.name}**${d.makes.quantity > 1 ? ` ×${d.makes.quantity}` : ''}` : null].filter(Boolean).join(' · ') || null);
  if (SITE_URL) e.setURL(`${SITE_URL}/crafting?q=${encodeURIComponent(r.name)}`);
  if (d?.reagents?.length) e.addFields({ name: 'Reagents', value: d.reagents.map((x) => `${x.quantity}× ${x.name}`).join('\n').slice(0, 1000) });
  const lines = card.crafters.slice(0, 15).map((c) => `${c.reachable ? '✉️' : '▫️'} **${c.name}**${c.skill ? ` · ${c.skill}` : ''}${c.player ? ` · ${c.player}` : ''}${c.self ? ' (you)' : ''}`);
  if (card.crafters.length > 15) lines.push(`…and ${card.crafters.length - 15} more`);
  e.addFields({ name: `Who can craft it (${card.crafters.length})`, value: lines.join('\n').slice(0, 1020) || 'Nobody in the guild knows this one yet.' });
  const pick = card.crafters.filter((c) => c.reachable && !c.self).slice(0, 25);
  const foot = card.problem || (pick.length ? '✉️ = can be asked here. Pick one below to send a request.' : 'Nobody who knows it has linked Discord on the site yet, so ask them in game.');
  e.setFooter({ text: foot.slice(0, 2000) });
  const components = !card.problem && pick.length ? [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`rq:${r.recipe_id}`).setPlaceholder('Ask a crafter…')
    .addOptions(pick.map((c) => ({ label: c.name.slice(0, 100), value: c.name.slice(0, 100), description: [c.player, c.skill ? `skill ${c.skill}` : null].filter(Boolean).join(' · ').slice(0, 100) || undefined }))))] : [];
  return { embeds: [e], components };
}
async function onSearch(i) {
  // Discord sometimes sends a suggestion's label ("Name · Profession · 2 crafters") instead of its value: keep just the name
  const q = i.options.getString('recipe').trim().replace(/\s+·\s+[^·]*·\s+\d+\s+crafters?$/i, '').trim();
  await i.deferReply({ flags: MessageFlags.Ephemeral });
  try {
    if (/^\d+$/.test(q)) return i.editReply(recipeCard(await api('GET', `/recipes/${q}?discord_id=${i.user.id}`)));
    const found = await api('GET', `/recipes?q=${encodeURIComponent(q)}`);
    if (!found.length) return i.editReply(`Nobody in the guild knows a recipe matching **${q}**. Try a shorter name.`);
    const exact = found.filter((r) => r.name.toLowerCase() === q.toLowerCase());
    if (exact.length === 1) found.splice(0, found.length, exact[0]);
    if (found.length === 1) return i.editReply(recipeCard(await api('GET', `/recipes/${found[0].recipe_id}?discord_id=${i.user.id}`)));
    return i.editReply({ content: `${found.length > 25 ? 'Lots of' : found.length} recipes match **${q}**. Pick one:`, components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId('rs:pick').setPlaceholder('Pick a recipe')
      .addOptions(found.slice(0, 25).map((r) => ({ label: r.name.slice(0, 100), value: String(r.recipe_id), description: `${r.profession || ''} · ${r.crafters} crafter${r.crafters === 1 ? '' : 's'}`.slice(0, 100) }))))] });
  } catch (e) { return i.editReply(`⚠️ ${e.message}`); }
}
async function onRecipeSelect(i) {
  if (i.customId === 'rs:pick') {
    await i.deferUpdate();
    try { return i.editReply({ content: '', ...recipeCard(await api('GET', `/recipes/${i.values[0]}?discord_id=${i.user.id}`)) }); }
    catch (e) { return i.editReply({ content: `⚠️ ${e.message}`, components: [], embeds: [] }); }
  }
  // rq:<recipe id> → a crafter was picked: ask for an optional note
  const recipeId = i.customId.split(':')[1];
  const crafter = i.values[0];
  const modal = new ModalBuilder().setCustomId(`rm:${recipeId}:${crafter}`.slice(0, 100)).setTitle(`Ask ${crafter}`.slice(0, 45))
    .addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('note').setLabel('Note (optional)').setStyle(TextInputStyle.Paragraph)
      .setPlaceholder('e.g. I have the mats, free after 8pm').setRequired(false).setMaxLength(300)));
  return i.showModal(modal);
}
async function onRequestModal(i) {
  const [, recipeId, ...rest] = i.customId.split(':');
  const crafter = rest.join(':');
  try {
    const r = await api('POST', '/craft-request', { discord_id: i.user.id, discord_name: i.user.username, recipe_id: Number(recipeId), crafter, note: i.fields.getTextInputValue('note') || '' });
    await i.reply(eph(`📨 Request sent to **${crafter}** (${r.crafter_player}). A private thread with the two of you opens in <#${r.channel_id}> in a moment.`));
    syncCraftRequests(i.client).catch(() => {});
  } catch (e) { return i.reply(eph(`⚠️ ${e.message}`)); }
}

// ---------- One-click server setup ----------
// Creates (or fixes up) a category with the site's channels and their permissions. Needs Manage Channels and Manage Roles.
const SETUP_PERMS = [['ViewChannel', 'View Channels'], ['SendMessages', 'Send Messages'], ['EmbedLinks', 'Embed Links'], ['ReadMessageHistory', 'Read Message History'],
  ['ManageChannels', 'Manage Channels'], ['ManageRoles', 'Manage Roles'], ['ManageMessages', 'Manage Messages'], ['CreatePrivateThreads', 'Create Private Threads'],
  ['SendMessagesInThreads', 'Send Messages in Threads'], ['ManageThreads', 'Manage Threads']];
async function setupGuild(client, guildId, opts = {}) {
  const P = PermissionFlagsBits;
  const guild = (guildId && client.guilds.cache.get(guildId)) || client.guilds.cache.first();
  if (!guild) throw Object.assign(new Error('The bot isn\'t in a Discord server yet. Invite it first.'), { status: 400 });
  const me = guild.members.me || (await guild.members.fetchMe());
  const missing = SETUP_PERMS.filter(([k]) => !me.permissions.has(P[k])).map(([, l]) => l);
  if (missing.length) throw Object.assign(new Error(`The bot's role is missing: ${missing.join(', ')}. Re-invite it with the invite link (it asks for these), or add them to its role in Server Settings → Roles.`), { status: 400, missing });
  const reason = 'Nobody\'s Business setup';
  const chans = await guild.channels.fetch();
  const slugify = (n) => String(n || '').trim().toLowerCase().replace(/['’]/g, '').replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 100);
  const done = { guild: guild.name, created: [], updated: [], channels: {} };
  const viewer = /^\d{5,25}$/.test(String(opts.role_id || '')) && guild.roles.cache.get(String(opts.role_id)) ? String(opts.role_id) : null;
  const everyone = guild.roles.everyone.id;
  const base = [P.ViewChannel, P.SendMessages, P.EmbedLinks, P.ReadMessageHistory, P.ManageMessages, P.AttachFiles];
  // what each kind of channel lets people (and the bot) do
  const KINDS = {
    signups: { topic: 'Raid signups: press the buttons on a raid to sign up.',
      people: { allow: [P.ViewChannel, P.ReadMessageHistory, P.UseApplicationCommands], deny: [P.SendMessages, P.CreatePublicThreads, P.CreatePrivateThreads] }, bot: base },
    crafting: { topic: 'Crafting requests open as private threads here, just for the crafter and the person asking.',
      people: { allow: [P.ViewChannel, P.ReadMessageHistory, P.SendMessagesInThreads], deny: [P.SendMessages, P.CreatePublicThreads, P.CreatePrivateThreads] }, bot: [...base, P.CreatePrivateThreads, P.SendMessagesInThreads, P.ManageThreads] },
    recipes: { topic: 'Type /search and a recipe or item to find who can craft it.',
      people: { allow: [P.ViewChannel, P.ReadMessageHistory, P.SendMessages, P.UseApplicationCommands], deny: [P.CreatePublicThreads, P.CreatePrivateThreads, P.AddReactions] }, bot: base },
  };
  const named = (bits) => Object.fromEntries(new PermissionsBitField(bits).toArray().map((k) => [k, true]));
  // opts.groups: [{ category, channels: [{ key, name, kind }] }]
  for (const g of opts.groups || []) {
    const catName = String(g.category || '').trim().slice(0, 100);
    let cat = null;
    if (catName) {
      cat = chans.find((c) => c?.type === ChannelType.GuildCategory && c.name.toLowerCase() === catName.toLowerCase());
      if (!cat) {
        cat = await guild.channels.create({ name: catName, type: ChannelType.GuildCategory, reason,
          permissionOverwrites: viewer ? [{ id: everyone, deny: [P.ViewChannel] }, { id: viewer, allow: [P.ViewChannel] }, { id: me.id, allow: [P.ViewChannel] }] : [{ id: me.id, allow: [P.ViewChannel] }] });
        chans.set(cat.id, cat); done.created.push(catName);
      } else {
        await cat.permissionOverwrites.edit(me.id, { ViewChannel: true }, { reason }).catch(() => {});
      }
    }
    for (const c of g.channels || []) {
      const kind = KINDS[c.kind]; const name = slugify(c.name);
      if (!kind || !name) continue;
      const overwrites = viewer
        ? [{ id: everyone, deny: [P.ViewChannel] }, { id: viewer, allow: kind.people.allow, deny: kind.people.deny }]
        : [{ id: everyone, allow: kind.people.allow, deny: kind.people.deny }];
      overwrites.push({ id: me.id, allow: kind.bot });
      let ch = chans.find((x) => x?.type === ChannelType.GuildText && (x.parentId || null) === (cat?.id || null) && x.name === name);
      if (!ch) {
        ch = await guild.channels.create({ name, type: ChannelType.GuildText, parent: cat?.id, topic: kind.topic, permissionOverwrites: overwrites, reason });
        chans.set(ch.id, ch); done.created.push(`#${name}`);
      } else {
        for (const o of overwrites) {
          const opt = { ...Object.fromEntries(new PermissionsBitField(o.deny || []).toArray().map((k) => [k, false])), ...named(o.allow || []) };
          await ch.permissionOverwrites.edit(o.id, opt, { reason });
        }
        done.updated.push(`#${name}`);
      }
      done.channels[c.key] = ch.id;
    }
  }
  await reportChannels(client);
  return done;
}

let syncRun = null; let syncAgain = false;
function sync(client) {
  if (syncRun) { syncAgain = true; return syncRun; }
  syncRun = (async () => {
    try { do { syncAgain = false; await syncOnce(client); } while (syncAgain); }
    finally { syncRun = null; }
  })();
  return syncRun;
}
async function syncOnce(client) {
  await sendRaidNotifications(client).catch(() => {});
  await syncRecipeChannel(client);
  await syncCraftRequests(client);
  await craftReminders(client);
  // Remove posts for raids that were deleted on the website
  try {
    const dels = await api('GET', '/deletions');
    for (const d of dels) {
      const ch = await client.channels.fetch(d.channel_id).catch(() => null);
      const msg = ch && (await ch.messages.fetch(d.message_id).catch(() => null));
      if (msg) await msg.delete().catch(() => {});
      await api('DELETE', `/deletions/${d.id}`);
    }
  } catch (e) { console.warn('[bot] deletion sync failed:', e.message); }
  let raids;
  try { raids = await api('GET', '/raids/active'); } catch (e) { console.warn('[bot] sync failed:', e.message); return; }
  for (const r of raids) {
    try {
      if (!r.channel_id) continue;
      // Raid moved to another channel: remove the old post so it gets reposted in the new one
      if (r.discord_message_id && r.discord_posted_channel_id && r.discord_posted_channel_id !== r.channel_id) {
        const old = await client.channels.fetch(r.discord_posted_channel_id).catch(() => null);
        const oldMsg = old && (await old.messages.fetch(r.discord_message_id).catch(() => null));
        if (oldMsg) await oldMsg.delete().catch(() => {});
        await api('POST', `/raids/${r.id}/message`, { message_id: null });
        r.discord_message_id = null;
        console.log(`[bot] Moving raid ${r.id} to channel ${r.channel_id}`);
      }
      const channel = await client.channels.fetch(r.channel_id).catch(() => null);
      if (!channel || !channel.isTextBased()) { console.warn(`[bot] Cannot access channel ${r.channel_id} for raid ${r.id}`); continue; }
      await syncRoster(client, channel, r);
      if (!r.signup_post_due && !r.discord_message_id) continue; // scheduled for later
      if (!r.discord_message_id) {
        const msg = await channel.send(raidMessage(r));
        await api('POST', `/raids/${r.id}/message`, { message_id: msg.id, channel_id: channel.id });
        seen.set(r.id, r.version);
        console.log(`[bot] Posted raid ${r.id} to #${channel.name || channel.id}`);
      } else if (seen.get(r.id) !== r.version) {
        const msg = await channel.messages.fetch(r.discord_message_id).catch(() => null);
        if (msg) await msg.edit(raidMessage(r));
        else await api('POST', `/raids/${r.id}/message`, { message_id: null }); // message deleted: repost next cycle
        seen.set(r.id, r.version);
      }
    } catch (e) { console.warn(`[bot] raid ${r.id}:`, e.message); }
  }
}

// ---------- Channel list for the website's channel picker ----------
let channelTimer = null;
async function reportChannels(client) {
  try {
    const guilds = GUILD_ID ? [await client.guilds.fetch(GUILD_ID).catch(() => null)].filter(Boolean) : [...client.guilds.cache.values()];
    if (!guilds.length) { await api('POST', '/channels', { channels: [] }); return; }
    const out = [];
    const roles = [];
    const skipped = []; // forum and voice channels: can't hold the bot's posts or private threads
    const perms = [];
    for (const g of guilds) {
      const guild = await g.fetch?.() || g;
      const me = guild.members.me || (await guild.members.fetchMe().catch(() => null));
      const chans = await guild.channels.fetch();
      const KIND = { [ChannelType.GuildForum]: 'forum', [ChannelType.GuildVoice]: 'voice', [ChannelType.GuildStageVoice]: 'stage', [ChannelType.GuildMedia]: 'media' };
      for (const c of chans.values()) {
        if (c && KIND[c.type]) { skipped.push({ id: c.id, name: c.name, kind: KIND[c.type], category: c.parent?.name || null }); continue; }
        if (!c || (c.type !== ChannelType.GuildText && c.type !== ChannelType.GuildAnnouncement)) continue;
        const perms = me ? c.permissionsFor(me) : null;
        const canPost = !!perms && perms.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.ReadMessageHistory]);
        // crafting requests only need private threads, so a read-only channel works
        const canThread = c.type === ChannelType.GuildText && !!perms && perms.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.CreatePrivateThreads, PermissionFlagsBits.SendMessagesInThreads]);
        out.push({ id: c.id, name: guilds.length > 1 ? `${c.name} (${guild.name})` : c.name, category: c.parent?.name || null, position: (c.parent?.rawPosition ?? -1) * 1000 + c.rawPosition, can_post: canPost, can_thread: canThread });
      }
      if (me) perms.push({ guild: guild.name, missing: SETUP_PERMS.filter(([k]) => !me.permissions.has(PermissionFlagsBits[k])).map(([, l]) => l) });
      const rs = await guild.roles.fetch();
      for (const r of rs.values()) {
        if (r.id === guild.id || r.managed) continue; // skip @everyone and bot/integration roles
        roles.push({ id: r.id, guild_id: guild.id, name: guilds.length > 1 ? `${r.name} (${guild.name})` : r.name, color: r.hexColor, position: r.position });
      }
    }
    await api('POST', '/channels', { channels: out, roles, skipped, perms });
  } catch (e) { console.warn('[bot] channel report failed:', e.message); }
}
const reportSoon = (client) => { clearTimeout(channelTimer); channelTimer = setTimeout(() => reportChannels(client), 3000); };

// ---------- Interactions ----------
const eph = (content, extra = {}) => ({ content, flags: MessageFlags.Ephemeral, ...extra });
const who = (i) => ({ discord_id: i.user.id, discord_name: i.user.username });

async function characterPicker(i, raidId, status) {
  const { characters } = await api('GET', `/users/${i.user.id}/characters?name=${encodeURIComponent(i.user.username)}`);
  if (!characters.length) {
    return i.reply(eph('You have no characters yet. Add one with **/character add**, or on the website.', SITE_URL ? {
      components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setLabel('Add a character').setEmoji('➕').setStyle(ButtonStyle.Link).setURL(`${SITE_URL}/characters?add=1`))],
    } : {}));
  }
  const options = [];
  for (const c of characters) {
    const specs = c.available_specs.length ? c.available_specs : [{ id: 0, name: 'No spec', role: 'ranged' }];
    // main spec first, then off spec, then the rest
    specs.sort((a, b) => (b.id === c.main_spec_id) - (a.id === c.main_spec_id) || (b.id === c.off_spec_id) - (a.id === c.off_spec_id));
    for (const s of specs) {
      if (options.length >= 25) break;
      options.push({
        label: `${c.full_name} · ${s.name}`.slice(0, 100),
        description: `${c.class_name || 'Unknown class'} ${s.id === c.main_spec_id ? '(main spec)' : s.id === c.off_spec_id ? '(off spec)' : ''}`.trim().slice(0, 100),
        value: `${c.id}:${s.id}`,
        emoji: uiEmoji.get(`role_${s.role}`) ? { id: uiEmoji.get(`role_${s.role}`).id, name: uiEmoji.get(`role_${s.role}`).name } : ROLE_EMOJI[s.role],
      });
    }
  }
  if (options.length === 1) return doSignup(i, raidId, status, ...options[0].value.split(':'));
  const menu = new StringSelectMenuBuilder().setCustomId(`pick:${raidId}:${status}`).setPlaceholder('Choose character and spec').addOptions(options);
  return i.reply(eph(`Which character for this raid? (${status})`, { components: [new ActionRowBuilder().addComponents(menu)] }));
}

async function doSignup(i, raidId, status, characterId, specId) {
  try {
    const r = await api('POST', '/signup', { ...who(i), raid_id: Number(raidId), status, character_id: characterId ? Number(characterId) : null, spec_id: Number(specId) || null });
    const msg = `${statusIc(r.status)} **${r.character}**${r.spec ? ` (${r.spec})` : ''} is **${r.status}** for ${r.raid_title}.`;
    if (i.isStringSelectMenu()) await i.update({ content: msg, components: [] });
    else await i.reply(eph(msg));
    if (r.flex_options?.length) await i.followUp(flexPrompt(raidId, r)).catch(() => {});
    if (r.notify_offer) await i.followUp(notifyOffer(r.notify_offer)).catch(() => {});
    sync(i.client); // refresh embed promptly
  } catch (e) {
    const content = `⚠️ ${e.message}`;
    if (i.isStringSelectMenu()) await i.update({ content, components: [] });
    else await i.reply(eph(content));
  }
}

// "Can you also play…?": an optional flex spec (another role) the raid leader can roster them as
function flexPrompt(raidId, r) {
  const opts = [{ label: 'No flex: only my main spec', value: '0', default: !r.flex_spec }, ...r.flex_options.slice(0, 24).map((s) => ({
    label: `Can also play ${s.name}`.slice(0, 100), value: String(s.id), default: r.flex_spec === s.name,
    emoji: uiEmoji.get(`role_${s.role}`) ? { id: uiEmoji.get(`role_${s.role}`).id, name: uiEmoji.get(`role_${s.role}`).name } : ROLE_EMOJI[s.role] }))];
  return eph(`Flexible? If you can also play another role, pick it. Raid leaders may put you in as it when a role is short.${r.flex_spec ? ` Now: **${r.flex_spec}**.` : ''}`,
    { components: [new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`flex:${raidId}`).setPlaceholder('Flex spec (optional)').addOptions(opts))] });
}
async function onFlexPick(i) {
  const raidId = Number(i.customId.split(':')[1]);
  try {
    const r = await api('POST', '/signup/flex', { ...who(i), raid_id: raidId, flex_spec_id: Number(i.values[0]) || null });
    await i.update({ content: r.flex_spec ? `👍 **${r.character}** can also play **${r.flex_spec}** for ${r.raid_title}.` : `👍 **${r.character}** plays only ${r.spec || 'their main spec'} for ${r.raid_title}.`, components: [] });
    sync(i.client);
  } catch (e) { await i.update({ content: `⚠️ ${e.message}`, components: [] }); }
}

// ---------- /help ----------
function helpEmbed() {
  const e = new EmbedBuilder().setColor(0xe2b866).setTitle('What I can do')
    .setDescription([
      '**/raids**: upcoming raids',
      '**/signup**: sign up for a raid (or use the buttons on a raid post)',
      '**/character add**, **/character list**: your characters',
      '**/dkp**: your DKP points',
      '**/search**: who in the guild can craft something, and ask them',
      '**/armory**: a Forever character\'s armory link',
      '**/link**: link Discord to your website account',
      '',
      'In a DM with me: send your main character\'s name (first name and surname) to set it, or **help** for this list.',
    ].join('\n'));
  if (SITE_URL) e.addFields({ name: 'Website', value: SITE_URL });
  return e;
}

// ---------- new members ----------
let welcomeCfg = null; let welcomeAt = 0;
async function welcome() {
  if (!welcomeCfg || Date.now() - welcomeAt > 60e3) { welcomeCfg = await api('GET', '/welcome'); welcomeAt = Date.now(); }
  return welcomeCfg;
}
const fill = (text, vars) => String(text || '').replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? vars[k] : m));
function welcomeMessage(cfg, member, guild) {
  const vars = { name: member.displayName || member.user?.username || 'there', server: guild?.name || cfg.guild_name || 'our', site: cfg.site_url || '', guild: cfg.guild_name || guild?.name || '' };
  const parts = [fill(cfg.message, vars)];
  if (cfg.ask_main) parts.push('', '**What\'s your main character\'s name?** Reply here with the first name and surname (for example `Mira Ashford`) and I\'ll look it up.');
  parts.push('', 'For a list of commands, type **/help** anywhere on the server, or **help** here.');
  const rows = [];
  if (cfg.site_url) rows.push(new ActionRowBuilder().addComponents(new ButtonBuilder().setLabel('Open the website').setStyle(ButtonStyle.Link).setURL(cfg.site_url)));
  return { content: parts.join('\n').slice(0, 1900), components: rows };
}
// sets a member's nickname, with a plain reason when Discord won't allow it
async function setNick(member, nick) {
  if (!nick) return { ok: false, reason: 'no main character' };
  if (member.nickname === nick) return { ok: true, changed: false };
  if (member.id === member.guild.ownerId) return { ok: false, reason: "Discord doesn't let bots rename the server owner" };
  const me = member.guild.members.me;
  if (me && !me.permissions.has(PermissionFlagsBits.ManageNicknames)) return { ok: false, reason: 'the bot needs the Manage Nicknames permission (re-open the invite link on the Discord admin page)' };
  if (me && member.roles.highest.position >= me.roles.highest.position) return { ok: false, reason: `their highest role (${member.roles.highest.name}) is at or above the bot's role; drag the bot's role higher in Server Settings → Roles` };
  try { await member.setNickname(nick.slice(0, 32), 'Main character'); return { ok: true, changed: true }; }
  catch (e) { return { ok: false, reason: e.message }; }
}

// When someone's DMs are closed: a private thread with just them (and the bot) in the channel chosen on the Discord
// admin page, so nothing meant for them shows in a public channel. Reuses their thread while it's still open.
async function privateThread(client, userId, payload, channelId) {
  if (!channelId) channelId = (await welcome().catch(() => ({}))).channel_id;
  if (!channelId) return false;
  const ch = await client.channels.fetch(channelId).catch(() => null);
  if (!ch || ch.type !== ChannelType.GuildText) return false;
  const member = await ch.guild.members.fetch(String(userId)).catch(() => null);
  if (!member) return false;
  const name = `Messages for ${member.displayName}`.slice(0, 95);
  const active = await ch.threads.fetchActive().catch(() => null);
  let thread = active?.threads.find((t) => t.type === ChannelType.PrivateThread && t.ownerId === client.user.id && t.name === name);
  if (!thread) {
    thread = await ch.threads.create({ name, type: ChannelType.PrivateThread, invitable: false, autoArchiveDuration: 1440, reason: 'Their DMs are closed' }).catch(() => null);
    if (!thread) return false;
    if (!(await thread.members.add(member.id).then(() => true).catch(() => false))) { await thread.delete().catch(() => {}); return false; }
  }
  return thread.send({ ...payload, content: `<@${member.id}> ${payload.content || ''}`.slice(0, 1990), allowedMentions: { users: [member.id] } }).then(() => true).catch(() => false);
}

// DM the newcomer; if their DMs are closed, a private thread with just them instead
async function greet(member, { test = false } = {}) {
  // someone already on the site with a main: give them their character's name straight away
  if (!test) {
    const k = await api('GET', `/welcome/known/${member.id}`).catch(() => null);
    if (k?.rename && k.has_main) {
      const r = await setNick(member, k.main);
      if (!r.ok) console.warn(`[bot] Couldn't rename ${member.user?.username}: ${r.reason}`);
    }
  }
  const cfg = await welcome();
  if (!cfg.enabled && !test) return { sent: false, reason: 'off' };
  if (!test && cfg.only_new) {
    const k = await api('GET', `/welcome/known/${member.id}`).catch(() => ({ known: false }));
    if (k.known) return { sent: false, reason: 'known' };
  }
  const msg = welcomeMessage(cfg, member, member.guild);
  try { await member.send(msg); return { sent: true, via: 'dm' }; }
  catch {
    if (cfg.channel_id && !test && await privateThread(member.client, member.id, msg, cfg.channel_id)) return { sent: true, via: 'thread' };
    return { sent: false, reason: 'dms closed' };
  }
}
// a DM to the bot: "help", or a character name to look up
async function onDirectMessage(client, m) {
  if (m.author.bot || m.guildId) return;
  const text = m.content.trim();
  if (!text) return;
  if (/^[!/]?help$/i.test(text)) return m.reply({ embeds: [helpEmbed()] });
  const cfg = await welcome().catch(() => null);
  if (!cfg?.enabled && !cfg?.ask_main) return;
  const words = text.replace(/[^\p{L}\s'-]/gu, ' ').trim().split(/\s+/).filter(Boolean);
  if (words.length < 1 || words.length > 3 || text.length > 40) {
    return m.reply('Send me your main character\'s first name and surname, like `Mira Ashford`, or **help** for what I can do.');
  }
  let d;
  try { d = await api('GET', `/armory?q=${encodeURIComponent(words.slice(0, 2).join(' '))}`); } catch (e) { return m.reply(`⚠️ ${e.message}`); }
  if (!d.surname) return m.reply('Forever characters have a first name and a surname. Send both, like `Mira Ashford`.');
  const id = `${d.name}:${d.surname}:${d.region || ''}`.slice(0, 80);
  const buttons = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`wm:yes:${id}`).setLabel("Yes, that's me").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('wm:no').setLabel('No').setStyle(ButtonStyle.Secondary),
  );
  if (!d.found) {
    return m.reply({ content: `I couldn't find **${d.name} ${d.surname}** on the armory${d.configured === false ? ' (lookups are off on the site)' : ''}. Check the spelling and send it again, or press Yes to use it anyway.`, components: [buttons] });
  }
  const e = new EmbedBuilder().setColor(0xe2b866).setTitle(`${d.name} ${d.surname}`)
    .setDescription([`Level ${d.level ?? '?'} ${d.race || ''} ${d.class_name || ''}`.replace(/\s+/g, ' ').trim(), d.guild ? `<${d.guild}>` : 'No guild'].join('\n'));
  if (d.armory_url) e.setURL(d.armory_url);
  if (d.avatar) e.setThumbnail(d.avatar);
  return m.reply({ content: 'Is this you?', embeds: [e], components: [buttons] });
}
async function onMainButton(i) {
  const [, choice, name, surname, region] = i.customId.split(':');
  if (choice === 'no') return i.update({ content: 'No problem. Send me the name again (first name and surname).', embeds: [], components: [] });
  await i.deferUpdate();
  try {
    const c = await api('POST', '/welcome/main', { ...who(i), name, surname, region: region || undefined });
    let note = '';
    // the site sets the nickname (it does so whenever a main changes); just say how it went
    if (c.nickname) note = `\nYour server nickname is now **${c.nickname}**.`;
    else if (c.nickname_error) note = `\nI couldn't change your server nickname: ${c.nickname_error}`;
    return i.editReply({ content: `✅ **${c.full_name}** is your main${c.class_name ? ` (${c.class_name})` : ''}. You can sign up for raids with the buttons on raid posts.${note}${SITE_URL ? `\nSign in at ${SITE_URL} with Discord any time to manage your characters.` : ''}`, embeds: [], components: [] });
  } catch (e) { return i.editReply({ content: `⚠️ ${e.message}`, embeds: [], components: [] }); }
}

// ---------- raid notifications ----------
function notifyOffer(o) {
  return eph(`🔔 Want a message when the next **${o.title}** opens for signups?`, { components: [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`rn:${o.series_id}:yes`).setLabel('Yes, tell me').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`rn:${o.series_id}:later`).setLabel('Not now').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`rn:${o.series_id}:never`).setLabel("Don't ask again").setStyle(ButtonStyle.Secondary),
  )] });
}
async function onNotifyButton(i) {
  const [, seriesId, choice] = i.customId.split(':');
  try { await api('POST', '/raid-notify-answer', { ...who(i), series_id: Number(seriesId), choice }); }
  catch (e) { return i.update({ content: `⚠️ ${e.message}`, components: [] }); }
  const text = { yes: "🔔 Done. I'll DM you when the next one opens. Turn it off any time on your profile on the website.", later: 'OK, not now.', never: "OK, I won't ask again. You can still turn notifications on from your profile." }[choice];
  return i.update({ content: text, components: [] });
}
// ---------- soft reserves ----------
// "Soft reserve" on a raid post: pick a boss, then items from its loot, up to the limit. At the limit the boss picker
// goes away and a menu offers to remove a reserve instead; "Clear" removes them all.
async function onSoftRes(i) {
  const [kind, raidId, bossIdx] = i.customId.split(':');
  let d;
  try { d = await api('GET', `/softres/${raidId}?discord_id=${i.user.id}`); } catch (e) { return i.reply(eph(`⚠️ ${e.message}`)); }
  if (!d.signed_up) return i.reply(eph('Sign up for the raid first, then pick your soft reserves.'));
  if (!d.open) return i.reply(eph(d.locked ? 'Soft reserves are locked for this raid: ask a raid leader to change yours.' : 'Soft reserves are closed for this raid.'));
  const nameOf = new Map(d.bosses.flatMap((b) => b.items.map((it) => [it.id, it.name])));
  const view = (mine, note = '') => {
    const full = mine.length >= d.count;
    const rows = [];
    if (!full) {
      rows.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`srb:${raidId}`).setPlaceholder('Pick a boss to reserve from')
        .addOptions(d.bosses.slice(0, 25).map((b, k) => ({ label: b.name.slice(0, 100), value: String(k), description: `${b.items.length} items` })))));
    } else {
      // at the limit: offer to remove one instead of asking for more
      rows.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder().setCustomId(`srr:${raidId}`).setPlaceholder('Remove a reserve to pick something else')
        .setMinValues(1).setMaxValues(mine.length)
        .addOptions(mine.slice(0, 25).map((id) => ({ label: (nameOf.get(id) || `Item ${id}`).slice(0, 100), value: String(id) })))));
    }
    rows.push(new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`src:${raidId}`).setLabel('Clear my reserves').setStyle(ButtonStyle.Secondary).setDisabled(!mine.length)));
    const list = mine.length ? mine.map((id) => `• ${nameOf.get(id) || `Item ${id}`}`).join('\n') : '_None yet._';
    const status = full ? `✅ All ${d.count} reserve${d.count === 1 ? '' : 's'} used.` : '';
    return { content: `📌 **Soft reserves for ${d.raid_title}** as **${d.character}** (${mine.length}/${d.count})\n${list}${[note, status].filter(Boolean).map((x) => `\n\n${x}`).join('')}`, components: rows };
  };
  const save = async (items) => { const r = await api('PUT', '/softres', { discord_id: i.user.id, raid_id: Number(raidId), items }); sync(i.client); return r.items; };
  try {
    if (kind === 'sr') return i.reply(eph(undefined, view(d.mine)));
    if (kind === 'src') return i.update(view(await save([]), 'Cleared.'));
    if (kind === 'srb') {
      const b = d.bosses[Number(i.values[0])];
      if (!b) return i.update(view(d.mine));
      // only as many as are left: reserves from other bosses stay
      const here = new Set(b.items.map((x) => x.id));
      const others = d.mine.filter((id) => !here.has(id)).length;
      const room = d.count - others;
      if (room <= 0) return i.update(view(d.mine));
      const select = new StringSelectMenuBuilder().setCustomId(`sri:${raidId}:${i.values[0]}`).setPlaceholder(`Reserve from ${b.name}`.slice(0, 150))
        .setMinValues(0).setMaxValues(Math.min(room, b.items.length, 25))
        .addOptions(b.items.slice(0, 25).map((it) => ({ label: it.name.slice(0, 100), value: String(it.id), default: d.mine.includes(it.id), ...(it.note ? { description: it.note.slice(0, 100) } : {}), ...(it.token ? { emoji: '🪙' } : {}) })));
      return i.update({ content: `📌 Pick up to ${room} from **${b.name}**${others ? (others === 1 ? ' (your other reserve stays)' : ` (your other ${others} reserves stay)`) : ''}:`, components: [new ActionRowBuilder().addComponents(select)] });
    }
    if (kind === 'sri') {
      const b = d.bosses[Number(bossIdx)];
      const here = new Set(b ? b.items.map((x) => x.id) : []);
      const picked = i.values.map(Number);
      const others = d.mine.filter((id) => !here.has(id));
      const items = [...others, ...picked].slice(0, d.count);
      return i.update(view(await save(items), 'Saved.'));
    }
    if (kind === 'srr') {
      const drop = new Set(i.values.map(Number));
      return i.update(view(await save(d.mine.filter((id) => !drop.has(id))), `Removed ${drop.size}. Pick a boss to reserve something else.`));
    }
  } catch (e) { return (i.deferred || i.replied ? i.followUp(eph(`⚠️ ${e.message}`)) : i.reply(eph(`⚠️ ${e.message}`))).catch(() => {}); }
}

// a reminder's buttons
async function onReminderButton(i) {
  const [, status, raidId] = i.customId.split(':');
  try {
    const r = await api('POST', '/reminder-answer', { ...who(i), raid_id: Number(raidId), status });
    await i.update({ components: [] }).catch(() => {});
    await i.followUp({ content: status === 'absent' ? `Got it: you're marked absent for **${r.raid_title}**. Thanks for letting us know.` : `Got it: you're marked as running late for **${r.raid_title}**.` });
    sync(i.client);
  } catch (e) { await i.reply({ content: `⚠️ ${e.message}` }).catch(() => {}); }
}
async function sendRaidNotifications(client) {
  let list; try { list = await api('GET', '/raid-notify'); } catch { return; }
  for (const r of list) {
    const ch = r.discord_posted_channel_id && (await client.channels.fetch(r.discord_posted_channel_id).catch(() => null));
    const link = ch ? `https://discord.com/channels/${ch.guildId}/${ch.id}/${r.discord_message_id}` : null;
    const rows = [];
    const btns = [];
    if (link) btns.push(new ButtonBuilder().setLabel('Go to the signup').setStyle(ButtonStyle.Link).setURL(link));
    if (SITE_URL) btns.push(new ButtonBuilder().setLabel('Open on the website').setStyle(ButtonStyle.Link).setURL(`${SITE_URL}/raids/${r.id}`));
    if (btns.length) rows.push(new ActionRowBuilder().addComponents(...btns));
    for (const id of r.discord_ids) {
      const u = await client.users.fetch(id).catch(() => null);
      if (u) await u.send({ content: `📅 Signups are open for **${r.title}**, ${ts(r.starts_at, 'F')}${ch ? ` in <#${ch.id}>` : ''}.`, components: rows }).catch(() => {});
      await new Promise((res) => setTimeout(res, 400)); // a gentle pace
    }
    await api('POST', `/raid-notify/${r.id}`, {}).catch(() => {});
  }
}

async function onCommand(i) {
  const name = i.commandName;
  if (name === 'link') {
    try {
      const r = await api('POST', '/link', { ...who(i), code: i.options.getString('code') });
      return i.reply(eph(`🔗 Linked to **${r.display_name}** on the website. You can now sign up with the raid buttons.`));
    } catch (e) { return i.reply(eph(`⚠️ ${e.message}`)); }
  }
  if (name === 'character') {
    if (i.options.getSubcommand() === 'list') {
      const { characters, linked } = await api('GET', `/users/${i.user.id}/characters`);
      if (!characters.length) return i.reply(eph('No characters yet. Use **/character add**.'));
      const lines = characters.map((c) => `${c.is_main ? '⭐' : '•'} **[${c.full_name}](${c.armory_url})** · ${c.main_spec_name || '?'} ${c.class_name || ''}${c.level ? ` · ${c.level}` : ''}`);
      return i.reply(eph(`${lines.join('\n')}${linked ? '' : '\n\n_Tip: link your website account with /link to manage these online._'}`));
    }
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const c = await api('POST', '/characters', { ...who(i), name: i.options.getString('name'), surname: i.options.getString('surname'), spec: i.options.getString('spec'), region: i.options.getString('region') });
      const details = [c.level ? `Level ${c.level}` : null, c.race, c.class_name, c.main_spec_name ? `(${c.main_spec_name})` : null].filter(Boolean).join(' ');
      return i.editReply(`✅ Added **[${c.full_name}](${c.armory_url})** ${details ? `· ${details}` : ''}${!c.class_name ? '\n⚠️ Class unknown. Add it with the `spec` option or on the website.' : ''}`);
    } catch (e) { return i.editReply(`⚠️ ${e.message}`); }
  }
  if (name === 'raids') {
    const raids = await api('GET', '/raids/upcoming');
    if (!raids.length) return i.reply(eph('No upcoming raids.'));
    const lines = raids.slice(0, 10).map((r) => `**${r.title}** · ${ts(r.starts_at, 'f')} · ${r.signup_count}/${r.size} signed${r.status !== 'open' ? ` · ${r.status}` : ''}${SITE_URL ? ` · [roster](${SITE_URL}/raids/${r.id})` : ''}`);
    return i.reply(eph(lines.join('\n')));
  }
  if (name === 'search') return onSearch(i);
  if (name === 'help') return i.reply(eph(undefined, { embeds: [helpEmbed()] }));
  if (name === 'dkp') {
    try {
      const r = await api('GET', `/dkp/${i.user.id}`);
      const lines = r.recent.map((e) => `${e.amount > 0 ? '+' : ''}${e.amount} · ${e.what} · <t:${Math.floor(new Date(e.at).getTime() / 1000)}:R>`);
      const embed = new EmbedBuilder().setColor(0xe2b866).setTitle(`${r.name}: ${r.balance} DKP`).setDescription(lines.length ? lines.join('\n') : 'No point changes yet.');
      if (SITE_URL) embed.setURL(`${SITE_URL}/dkp`);
      return i.reply(eph(undefined, { embeds: [embed] }));
    } catch (e) { return i.reply(eph(`⚠️ ${e.message}`)); }
  }
  if (name === 'signup') return characterPicker(i, i.options.getInteger('raid'), i.options.getString('status') || 'signed');
  if (name === 'armory') {
    const r = await api('GET', `/armory?q=${encodeURIComponent(i.options.getString('character'))}`);
    const extra = r.found ? ` · Level ${r.level} ${r.race || ''} ${r.class_name || ''}${r.spec_name ? ` (${r.spec_name})` : ''}${r.guild ? ` <${r.guild}>` : ''}` : r.error ? `\n_${r.error}_` : '';
    return i.reply(eph(`🔎 **[${r.name} ${r.surname}](${r.armory_url})**${extra}`));
  }
}

async function onAutocomplete(i) {
  const focused = i.options.getFocused(true);
  try {
    if (focused.name === 'raid') {
      const raids = await api('GET', '/raids/upcoming');
      const q = String(focused.value).toLowerCase();
      return i.respond(raids.filter((r) => r.title.toLowerCase().includes(q)).slice(0, 25).map((r) => ({
        name: `${r.title} · ${new Date(r.starts_at).toUTCString().slice(0, 22)} UTC`.slice(0, 100), value: r.id,
      })));
    }
    if (focused.name === 'recipe') {
      const q = String(focused.value).trim();
      if (q.length < 2) return i.respond([]);
      const found = await api('GET', `/recipes?q=${encodeURIComponent(q)}`);
      return i.respond(found.slice(0, 25).map((r) => ({ name: `${r.name} · ${r.profession || ''} · ${r.crafters} crafter${r.crafters === 1 ? '' : 's'}`.slice(0, 100), value: String(r.recipe_id) })));
    }
    if (focused.name === 'spec') {
      const specs = await api('GET', '/specs');
      const q = String(focused.value).toLowerCase();
      return i.respond(specs.filter((s) => `${s.name} ${s.class_name}`.toLowerCase().includes(q)).slice(0, 25).map((s) => ({ name: `${s.name} ${s.class_name}`, value: String(s.id) })));
    }
  } catch { return i.respond([]); }
}

// Starts the bot. Returns { stop }. onStatus receives { state, tag, app_id, guilds, error }.
function createBot(cfg = {}) {
  TOKEN = cfg.token; GUILD_ID = cfg.guildId || null; BOT_API_TOKEN = cfg.apiToken;
  API = (cfg.apiUrl || API).replace(/\/$/, ''); SITE_URL = (cfg.siteUrl || '').replace(/\/$/, '');
  POLL_MS = (cfg.pollSeconds || 15) * 1000;
  const onStatus = cfg.onStatus || (() => {});
  const timers = [];
  let stopped = false;
  // GuildMessages (not privileged, no message content) lets the bot tidy the recipe search channel; DirectMessages lets
  // members reply with their character name. GuildMembers (privileged: "Server Members Intent") only with welcome messages on.
  const intents = [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.DirectMessages];
  if (cfg.membersIntent) intents.push(GatewayIntentBits.GuildMembers);
  const client = new Client({ intents, partials: [Partials.Channel] });
  client.on(Events.MessageCreate, (m) => {
    if (!m.guildId) return onDirectMessage(client, m).catch((e) => console.warn('[bot] DM:', e.message));
    return onRecipeChannelMessage(client, m).catch(() => {});
  });
  client.on(Events.GuildMemberAdd, (member) => greet(member).catch((e) => console.warn('[bot] welcome:', e.message)));
  const statusNow = (state, extra = {}) => onStatus({
    state, tag: client.user?.tag || null, app_id: client.application?.id || null,
    guilds: [...client.guilds.cache.values()].map((g) => ({ id: g.id, name: g.name, icon: g.iconURL?.({ size: 64 }) || null })), ...extra,
  });

  client.once(Events.ClientReady, async (c) => {
    console.log(`[bot] Logged in as ${c.user.tag}`);
    await client.application.fetch().catch(() => {});
    statusNow('online');
    await registerCommands(client, guildIds(client));
    await reportChannels(client);
    timers.push(setInterval(() => reportChannels(client), 2 * 60e3)); // also refreshed on channel/role events and on demand
    sync(client);
    // icons upload in the background; once ready, redraw posts so they show them
    ensureEmojis(client).then((ok) => { if (ok) { seen.clear(); seenRoster.clear(); } }).catch(() => {});
    timers.push(setInterval(() => sync(client), POLL_MS));
  });
  client.on(Events.GuildCreate, async (g) => {
    console.log(`[bot] Added to server ${g.name}`);
    if (!GUILD_ID || GUILD_ID === g.id) await registerCommands(client, [g.id]);
    statusNow('online'); reportSoon(client);
  });
  client.on(Events.GuildDelete, () => { statusNow('online'); reportSoon(client); });
  for (const ev of [Events.ChannelCreate, Events.ChannelUpdate, Events.ChannelDelete, Events.GuildRoleCreate, Events.GuildRoleUpdate, Events.GuildRoleDelete, Events.GuildUpdate]) {
    client.on(ev, () => reportSoon(client));
  }
  client.on(Events.ShardDisconnect, () => { if (!stopped) statusNow('reconnecting'); });
  client.on(Events.ShardResume, () => statusNow('online'));

  client.on(Events.InteractionCreate, async (i) => {
    try {
      if (i.isAutocomplete()) return onAutocomplete(i);
      if (i.isChatInputCommand()) return onCommand(i);
      if (i.isButton() && i.customId.startsWith('cr:')) return onCraftButton(i);
      if (i.isButton() && i.customId.startsWith('wm:')) return onMainButton(i);
      if (i.isButton() && i.customId.startsWith('rn:')) return onNotifyButton(i);
      if (i.isButton() && i.customId.startsWith('rm:')) return onReminderButton(i);
      if (i.isButton() && (i.customId.startsWith('sr:') || i.customId.startsWith('src:'))) return onSoftRes(i);
      if (i.isStringSelectMenu() && (i.customId.startsWith('srb:') || i.customId.startsWith('sri:') || i.customId.startsWith('srr:'))) return onSoftRes(i);
      if (i.isStringSelectMenu() && (i.customId.startsWith('rq:') || i.customId === 'rs:pick')) return onRecipeSelect(i);
      if (i.isModalSubmit() && i.customId.startsWith('rm:')) return onRequestModal(i);
      if (i.isButton() && i.customId.startsWith('su:')) {
        const [, raidId, status] = i.customId.split(':');
        if (status === 'absent') return doSignup(i, raidId, 'absent');
        return characterPicker(i, raidId, status);
      }
      if (i.isStringSelectMenu() && i.customId.startsWith('flex:')) return onFlexPick(i);
      if (i.isStringSelectMenu() && i.customId.startsWith('pick:')) {
        const [, raidId, status] = i.customId.split(':');
        const [charId, specId] = i.values[0].split(':');
        return doSignup(i, raidId, status, charId, specId);
      }
    } catch (e) {
      console.error('[bot] interaction error', e);
      if (!i.replied && !i.deferred && i.isRepliable()) i.reply(eph(`⚠️ ${e.message}`)).catch(() => {});
    }
  });

  onStatus({ state: 'starting' });
  client.login(TOKEN).catch((e) => {
    const msg = /TOKEN_INVALID|invalid token/i.test(e.message) || e.code === 'TokenInvalid' ? 'Discord rejected the bot token. Copy a fresh one from the Bot page (Reset Token).'
      : /ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|fetch failed/i.test(e.message) ? "Can't reach Discord from this server. Check the server's internet connection and DNS, then retry."
      : /disallowed intents/i.test(e.message) && cfg.membersIntent ? 'Welcome messages need "Server Members Intent": Discord Developer Portal → your app → Bot → Privileged Gateway Intents. The bot is running without welcome messages until then.'
      : /disallowed intents/i.test(e.message) ? 'Discord refused the connection settings. Make sure the app is a bot application.'
      : e.message;
    console.error('[bot] Login failed:', msg);
    onStatus({ state: 'error', error: msg });
    if (/disallowed intents/i.test(e.message) && cfg.membersIntent && cfg.onIntentRefused) cfg.onIntentRefused();
  });

  return {
    // Looks up one member through Discord's REST API (no privileged intents needed).
    // Returns { inGuild, roles, nick } or null if Discord couldn't be asked.
    async getMember(guildId, userId) {
      if (!client.isReady()) return null;
      const guild = client.guilds.cache.get(guildId);
      if (!guild) return null;
      try {
        const m = await guild.members.fetch({ user: userId, force: true });
        return { inGuild: true, roles: [...m.roles.cache.keys()].filter((id) => id !== guild.id), nick: m.nickname || null, avatar: m.displayAvatarURL({ size: 128, extension: 'png' }) };
      } catch (e) {
        if (e.code === 10007 || e.code === 10013) return { inGuild: false, roles: [] }; // Unknown Member / Unknown User
        return null;
      }
    },
    // Re-reads the server's channels and roles right now (the site's "Refresh from Discord" buttons)
    // sets someone's nickname in the server(s) the bot is in: { ok, changed, reason }
    async rename(userId, nick) {
      if (!client.isReady()) return { ok: false, reason: 'the bot is offline' };
      let last = { ok: false, reason: 'not in server' };
      for (const g of client.guilds.cache.values()) {
        const m = await g.members.fetch(String(userId)).catch(() => null);
        if (!m) continue;
        last = await setNick(m, nick);
        if (!last.ok) console.warn(`[bot] Couldn't rename ${m.user?.username}: ${last.reason}`);
      }
      return last;
    },
    // a DM to one member: { content, links: [{ label, url }], buttons: [{ id, label, style }] }. If their DMs are closed it goes
    // to a private thread with just them (when a channel for that is set); returns false if neither worked.
    async dm(userId, msg) {
      if (!client.isReady()) throw Object.assign(new Error('The bot isn\'t online yet.'), { status: 400 });
      const u = await client.users.fetch(String(userId)).catch(() => null);
      if (!u) return false;
      const row = [];
      for (const l of (msg.links || []).slice(0, 5)) if (/^https:\/\//.test(l.url)) row.push(new ButtonBuilder().setLabel(l.label.slice(0, 80)).setStyle(ButtonStyle.Link).setURL(l.url));
      for (const b of (msg.buttons || []).slice(0, 5 - row.length)) row.push(new ButtonBuilder().setCustomId(b.id.slice(0, 100)).setLabel(b.label.slice(0, 80)).setStyle(b.style === 'danger' ? ButtonStyle.Danger : b.style === 'primary' ? ButtonStyle.Primary : ButtonStyle.Secondary));
      const payload = { content: String(msg.content || '').slice(0, 1900), embeds: msg.embeds || [], components: row.length ? [new ActionRowBuilder().addComponents(...row)] : [] };
      if (await u.send(payload).then(() => true).catch(() => false)) return true;
      return privateThread(client, u.id, payload);
    },
    // sends the welcome DM to one member (the admin testing it)
    async welcomeTest(userId) {
      if (!client.isReady()) throw Object.assign(new Error('The bot isn\'t online yet.'), { status: 400 });
      welcomeCfg = null;
      for (const g of client.guilds.cache.values()) {
        const m = await g.members.fetch(userId).catch(() => null);
        if (m) return greet(m, { test: true });
      }
      throw Object.assign(new Error("You're not in a server the bot is in."), { status: 400 });
    },
    async setupGuild(opts) {
      if (!client.isReady()) throw Object.assign(new Error('The bot isn\'t online yet.'), { status: 400 });
      return setupGuild(client, GUILD_ID, opts);
    },
    async refreshChannels() {
      if (!client.isReady()) return false;
      await reportChannels(client);
      return true;
    },
    async stop() {
      stopped = true;
      timers.forEach(clearInterval);
      clearTimeout(channelTimer);
      await client.destroy();
      onStatus({ state: 'off' });
    },
  };
}

// Standalone mode: node bot/index.js (needs DISCORD_TOKEN, BOT_API_TOKEN, API_URL)
function startFromEnv() {
  if (!process.env.DISCORD_TOKEN || !process.env.BOT_API_TOKEN) {
    console.error('[bot] Standalone mode needs DISCORD_TOKEN and BOT_API_TOKEN. The website runs the bot itself, so you normally do not need this container.');
    setInterval(() => {}, 1 << 30);
    return;
  }
  createBot({
    token: process.env.DISCORD_TOKEN, apiToken: process.env.BOT_API_TOKEN, apiUrl: process.env.API_URL || 'http://web:3000',
    siteUrl: process.env.SITE_URL, guildId: process.env.DISCORD_GUILD_ID, pollSeconds: Number(process.env.BOT_POLL_SECONDS) || 15,
  });
}

if (require.main === module) startFromEnv();
// for tests: point the sync loop at a site without logging in to Discord
function configure(cfg) { BOT_API_TOKEN = cfg.apiToken; API = (cfg.apiUrl || API).replace(/\/$/, ''); SITE_URL = (cfg.siteUrl || '').replace(/\/$/, ''); }
module.exports = { raidMessage, rosterMessage, commands, sync, createBot, configure, _ensureEmojis: ensureEmojis, _onCraftButton: onCraftButton, _setupGuild: setupGuild, _onSearch: onSearch, _onRecipeSelect: onRecipeSelect, _onRequestModal: onRequestModal, _onRecipeChannelMessage: onRecipeChannelMessage, _recipeCard: recipeCard, _raidMessage: raidMessage, _onSoftRes: onSoftRes, _onDirectMessage: onDirectMessage, _onMainButton: onMainButton, _greet: greet, _onNotifyButton: onNotifyButton, _sendRaidNotifications: sendRaidNotifications, _notifyOffer: notifyOffer };
