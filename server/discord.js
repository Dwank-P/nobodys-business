'use strict';
// Runs the Discord bot inside the website process and keeps its settings in the database,
// so the only thing an admin has to provide is the bot token (plus the client secret for "Sign in with Discord").
// Environment variables still work and take priority: DISCORD_TOKEN, DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET, DISCORD_GUILD_ID.
const crypto = require('node:crypto');
const { getSettings, setSetting } = require('./db');

// Shared secret for the bot's internal API. Generated per run unless set (only needed for a standalone bot container).
if (!process.env.BOT_API_TOKEN) process.env.BOT_API_TOKEN = crypto.randomBytes(24).toString('hex');

const BOT_PERMISSIONS = '84992'; // View Channels, Send Messages, Embed Links, Read Message History
let bot = null;
let port = 3000;
let status = { state: 'off' };

const s = () => getSettings();
const tokenFromSite = () => s().discord_bot_token || '';
const token = () => process.env.DISCORD_TOKEN || tokenFromSite();
const secret = () => process.env.DISCORD_CLIENT_SECRET || s().discord_client_secret || '';

// A bot token's first part is the base64-encoded bot user ID, which is also the application (client) ID.
function idFromToken(t) {
  try {
    const id = Buffer.from(String(t).split('.')[0].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString();
    return /^\d{15,25}$/.test(id) ? id : null;
  } catch { return null; }
}
const clientId = () => process.env.DISCORD_CLIENT_ID || status.app_id || idFromToken(token());
const siteUrl = () => (process.env.SITE_URL || s().site_url || '').replace(/\/$/, '');
const configured = () => !!token();
const loginEnabled = () => !!(clientId() && secret());
const inviteUrl = () => (clientId() ? `https://discord.com/oauth2/authorize?client_id=${clientId()}&scope=bot%20applications.commands&permissions=${BOT_PERMISSIONS}` : null);
const hiddenChannels = () => { try { return new Set(JSON.parse(s().discord_hidden_channels || '[]')); } catch { return new Set(); } };

async function restart() {
  if (bot) { const b = bot; bot = null; await b.stop().catch(() => {}); }
  status = { state: 'off' };
  if (process.env.RUN_BOT === 'false' || !token()) return;
  const { createBot } = require('../bot');
  bot = createBot({
    token: token(),
    apiToken: process.env.BOT_API_TOKEN,
    apiUrl: `http://127.0.0.1:${port}`,
    siteUrl: siteUrl(),
    guildId: process.env.DISCORD_GUILD_ID || null,
    onStatus: (st) => { status = { ...status, ...st }; if (st.state !== 'error') delete status.error; if (st.error) status.error = st.error; },
  });
}

function start(p) { port = p; restart(); }

// Admin view: never returns the secrets themselves
function adminInfo(origin) {
  const t = token();
  return {
    token_set: !!t,
    token_source: process.env.DISCORD_TOKEN ? 'env' : t ? 'site' : null,
    token_hint: t ? `…${t.slice(-4)}` : null,
    secret_set: !!secret(),
    secret_source: process.env.DISCORD_CLIENT_SECRET ? 'env' : secret() ? 'site' : null,
    client_id: clientId(),
    invite_url: inviteUrl(),
    redirect_url: `${siteUrl() || origin}/api/auth/discord/callback`,
    login_enabled: loginEnabled(),
    status,
  };
}

function saveSettings({ token: newToken, clientSecret, removeToken, removeSecret, origin }) {
  let restartNeeded = false;
  if (removeToken) { setSetting('discord_bot_token', ''); restartNeeded = true; }
  if (newToken) {
    const t = String(newToken).trim();
    if (!/^[\w-]{20,}\.[\w-]{4,}\.[\w-]{20,}$/.test(t) || !idFromToken(t)) {
      const e = new Error("That doesn't look like a bot token. On the Discord Developer Portal, open your app → Bot → Reset Token, then copy it.");
      e.status = 400; throw e;
    }
    setSetting('discord_bot_token', t); restartNeeded = true;
  }
  if (removeSecret) setSetting('discord_client_secret', '');
  if (clientSecret) setSetting('discord_client_secret', String(clientSecret).trim());
  if (origin && /^https?:\/\/[^/\s]+$/.test(origin) && !process.env.SITE_URL) setSetting('site_url', origin);
  if (restartNeeded) restart();
}

function setHiddenChannels(ids) {
  setSetting('discord_hidden_channels', JSON.stringify((ids || []).filter((x) => /^\d{5,25}$/.test(String(x))).map(String)));
}

module.exports = { start, restart, configured, loginEnabled, clientId, secret, siteUrl, inviteUrl, adminInfo, saveSettings, hiddenChannels, setHiddenChannels, status: () => status };
