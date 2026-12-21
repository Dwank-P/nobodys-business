'use strict';
// Loot: the guild's loot council (members approved to decide loot, who also see everyone's upgrades).
// Per-raid loot rules and soft reserves are added here too.
const { getSettings } = require('./db');

function councilIds() {
  try { return JSON.parse(getSettings().loot_council || '[]').map(Number).filter(Boolean); } catch { return []; }
}
const isCouncil = (userId) => !!userId && councilIds().includes(Number(userId));

module.exports = { councilIds, isCouncil };
