'use strict';
// Nobody's Business Discord bot: posts raid signup messages with buttons, keeps them updated,
// and offers slash commands for linking accounts, adding characters and signing up.
const {
  Client, GatewayIntentBits, Events, REST, Routes, SlashCommandBuilder, EmbedBuilder,
  ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, MessageFlags, ChannelType, PermissionFlagsBits,
} = require('discord.js');

const TOKEN = process.env.DISCORD_TOKEN;
const CLIENT_ID = process.env.DISCORD_CLIENT_ID;
const GUILD_ID = process.env.DISCORD_GUILD_ID;
const API = (process.env.API_URL || 'http://web:3000').replace(/\/$/, '');
const BOT_API_TOKEN = process.env.BOT_API_TOKEN;
const SITE_URL = (process.env.SITE_URL || '').replace(/\/$/, '');
const POLL_MS = Number(process.env.BOT_POLL_SECONDS || 15) * 1000;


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
  new SlashCommandBuilder().setName('armory').setDescription('Get the armory link for a Forever character')
    .addStringOption((o) => o.setName('character').setDescription('First name and surname').setRequired(true)),
].map((c) => c.toJSON());

async function registerCommands() {
  const rest = new REST({ version: '10' }).setToken(TOKEN);
  const route = GUILD_ID ? Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID) : Routes.applicationCommands(CLIENT_ID);
  await rest.put(route, { body: commands });
  console.log(`[bot] Registered ${commands.length} slash commands ${GUILD_ID ? `in guild ${GUILD_ID}` : 'globally (can take up to an hour to appear)'}`);
}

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
  const embed = new EmbedBuilder()
    .setColor(color)
    .setTitle(`${r.status === 'cancelled' ? '~~' : ''}${r.title}${r.status === 'cancelled' ? '~~ (cancelled)' : ''}`)
    .setDescription([
      `📅 ${ts(r.starts_at, 'F')} (${ts(r.starts_at, 'R')})`,
      `⏱️ ${Math.round(r.duration_min / 6) / 10}h · 👥 ${r.size}-man${r.instance_name && r.instance_name !== r.title ? ` · ${r.instance_name}` : ''}`,
      r.description ? `\n${r.description.slice(0, 600)}` : '',
      r.status === 'locked' ? '\n🔒 **Signups are locked.**' : !r.signups_open && r.status === 'open' ? '\n🔒 **Signups are closed.**' : '',
    ].filter(Boolean).join('\n'))
    .setFooter({ text: `Raid #${r.id} · Led by ${r.creator_name || 'unknown'} · ${active.length} signed up` })
    .setTimestamp(new Date(r.starts_at));
  if (SITE_URL) embed.setURL(`${SITE_URL}/raids/${r.id}`);

  const targets = { tank: r.target_tanks, healer: r.target_healers };
  for (const role of ['tank', 'healer', 'melee', 'ranged']) {
    const list = active.filter((s) => s.role === role);
    const lines = list.map((s) => `${STATUS_EMOJI[s.status]} ${CLASS_EMOJI[s.class_name] || '▫️'} **${s.full_name}** · ${s.spec_name || '?'}${rostered && s.roster_state === 'roster' ? ` · G${s.group_no}` : rostered && s.roster_state === 'bench' ? ' · bench' : ''}`);
    const count = targets[role] != null ? `${list.length}/${targets[role]}` : `${list.length}`;
    embed.addFields({ name: `${ROLE_EMOJI[role]} ${ROLE_NAME[role]} (${count})`, value: trimList(lines), inline: true });
  }
  const absent = r.signups.filter((s) => s.status === 'absent');
  if (absent.length) embed.addFields({ name: `❌ Absent (${absent.length})`, value: trimList(absent.map((s) => s.full_name), 500), inline: false });
  embed.addFields({ name: '\u200b', value: `DPS ${r.summary.roles.melee + r.summary.roles.ranged}/${r.target_dps} · Rostered ${r.summary.counts.roster}/${r.size}`, inline: false });

  const disabled = r.status !== 'open' || !r.signups_open;
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`su:${r.id}:signed`).setLabel('Sign up').setEmoji('✅').setStyle(ButtonStyle.Success).setDisabled(disabled),
    new ButtonBuilder().setCustomId(`su:${r.id}:tentative`).setLabel('Tentative').setEmoji('❔').setStyle(ButtonStyle.Secondary).setDisabled(disabled),
    new ButtonBuilder().setCustomId(`su:${r.id}:late`).setLabel('Late').setEmoji('⏰').setStyle(ButtonStyle.Secondary).setDisabled(disabled),
    new ButtonBuilder().setCustomId(`su:${r.id}:absent`).setLabel('Absent').setEmoji('❌').setStyle(ButtonStyle.Danger).setDisabled(disabled),
  );
  const rows = [row];
  if (SITE_URL) rows.push(new ActionRowBuilder().addComponents(new ButtonBuilder().setLabel('Open roster').setStyle(ButtonStyle.Link).setURL(`${SITE_URL}/raids/${r.id}`)));
  return { embeds: [embed], components: rows };
}

// ---------- Sync loop ----------
const seen = new Map(); // raidId -> version posted
async function sync(client) {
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
    const out = [];
    for (const g of guilds) {
      const guild = await g.fetch?.() || g;
      const me = guild.members.me || (await guild.members.fetchMe().catch(() => null));
      const chans = await guild.channels.fetch();
      for (const c of chans.values()) {
        if (!c || (c.type !== ChannelType.GuildText && c.type !== ChannelType.GuildAnnouncement)) continue;
        const perms = me ? c.permissionsFor(me) : null;
        const canPost = !!perms && perms.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks, PermissionFlagsBits.ReadMessageHistory]);
        out.push({ id: c.id, name: guilds.length > 1 ? `${c.name} (${guild.name})` : c.name, category: c.parent?.name || null, position: (c.parent?.rawPosition ?? -1) * 1000 + c.rawPosition, can_post: canPost });
      }
    }
    await api('POST', '/channels', { channels: out });
  } catch (e) { console.warn('[bot] channel report failed:', e.message); }
}
const reportSoon = (client) => { clearTimeout(channelTimer); channelTimer = setTimeout(() => reportChannels(client), 3000); };

// ---------- Interactions ----------
const eph = (content, extra = {}) => ({ content, flags: MessageFlags.Ephemeral, ...extra });
const who = (i) => ({ discord_id: i.user.id, discord_name: i.user.username });

async function characterPicker(i, raidId, status) {
  const { characters } = await api('GET', `/users/${i.user.id}/characters?name=${encodeURIComponent(i.user.username)}`);
  if (!characters.length) {
    return i.reply(eph('You have no characters yet. Add one with **/character add**, or link your website account with **/link**.'));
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
        emoji: ROLE_EMOJI[s.role],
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
    const msg = `${STATUS_EMOJI[r.status]} **${r.character}**${r.spec ? ` (${r.spec})` : ''} is **${r.status}** for ${r.raid_title}.`;
    if (i.isStringSelectMenu()) await i.update({ content: msg, components: [] });
    else await i.reply(eph(msg));
    sync(i.client); // refresh embed promptly
  } catch (e) {
    const content = `⚠️ ${e.message}`;
    if (i.isStringSelectMenu()) await i.update({ content, components: [] });
    else await i.reply(eph(content));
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
    const lines = raids.slice(0, 10).map((r) => `**#${r.id} ${r.title}** · ${ts(r.starts_at, 'f')} · ${r.signup_count}/${r.size} signed${r.status !== 'open' ? ` · ${r.status}` : ''}${SITE_URL ? ` · [roster](${SITE_URL}/raids/${r.id})` : ''}`);
    return i.reply(eph(lines.join('\n')));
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
        name: `#${r.id} ${r.title} · ${new Date(r.starts_at).toUTCString().slice(0, 22)} UTC`.slice(0, 100), value: r.id,
      })));
    }
    if (focused.name === 'spec') {
      const specs = await api('GET', '/specs');
      const q = String(focused.value).toLowerCase();
      return i.respond(specs.filter((s) => `${s.name} ${s.class_name}`.toLowerCase().includes(q)).slice(0, 25).map((s) => ({ name: `${s.name} ${s.class_name}`, value: String(s.id) })));
    }
  } catch { return i.respond([]); }
}

function start() {
if (!TOKEN || !CLIENT_ID || !BOT_API_TOKEN) {
  console.error('[bot] DISCORD_TOKEN, DISCORD_CLIENT_ID and BOT_API_TOKEN are required. Bot not started.');
  // Stay alive quietly so `docker compose up` does not restart-loop when the bot is unconfigured.
  setInterval(() => {}, 1 << 30);
  return;
}
const client = new Client({ intents: [GatewayIntentBits.Guilds] });

client.once(Events.ClientReady, async (c) => {
  console.log(`[bot] Logged in as ${c.user.tag}`);
  try { await registerCommands(); } catch (e) { console.error('[bot] Command registration failed:', e.message); }
  await reportChannels(client);
  setInterval(() => reportChannels(client), 5 * 60e3);
  sync(client);
  setInterval(() => sync(client), POLL_MS);
});
for (const ev of [Events.ChannelCreate, Events.ChannelUpdate, Events.ChannelDelete, Events.GuildRoleUpdate]) {
  client.on(ev, () => reportSoon(client));
}

client.on(Events.InteractionCreate, async (i) => {
  try {
    if (i.isAutocomplete()) return onAutocomplete(i);
    if (i.isChatInputCommand()) return onCommand(i);
    if (i.isButton() && i.customId.startsWith('su:')) {
      const [, raidId, status] = i.customId.split(':');
      if (status === 'absent') return doSignup(i, raidId, 'absent');
      return characterPicker(i, raidId, status);
    }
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

client.login(TOKEN);
}

if (require.main === module) start();
module.exports = { raidMessage, commands, sync };
