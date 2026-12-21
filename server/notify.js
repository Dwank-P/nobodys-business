// Raid notifications: members can ask for a Discord DM when the next raid of a repeating series opens for signups.
// The first time someone signs up for a repeating raid they're offered it (yes / not now / don't ask again).
const { all, get, run, getSettings } = require('./db');

const enabled = () => getSettings().raid_notify_enabled === '1';

// what to offer after a signup: { series_id, title } or null
function offerFor(user, raid) {
  if (!enabled() || !user || !raid?.series_id || user.notify_prompt_off) return null;
  if (get('SELECT 1 FROM raid_subscriptions WHERE user_id = ? AND series_id = ?', user.id, raid.series_id)) return null;
  if (user.is_shadow === undefined) user = get('SELECT * FROM users WHERE id = ?', user.id);
  if (!user || user.notify_prompt_off) return null;
  const s = get(`SELECT s.id, COALESCE(json_extract(s.template, '$.title'), (SELECT r.title FROM raids r WHERE r.series_id = s.id ORDER BY r.starts_at DESC LIMIT 1), 'Raid') AS title FROM raid_series s WHERE s.id = ?`, raid.series_id);
  return s ? { series_id: s.id, title: s.title || raid.title } : null;
}
// choice: yes | later | never
function answer(userId, seriesId, choice) {
  if (choice === 'yes') run('INSERT OR IGNORE INTO raid_subscriptions (user_id, series_id) VALUES (?,?)', userId, seriesId);
  if (choice === 'never') run('UPDATE users SET notify_prompt_off = 1 WHERE id = ?', userId);
}
const list = (userId) => all(`SELECT rs.series_id, COALESCE(json_extract(s.template, '$.title'), (SELECT r.title FROM raids r WHERE r.series_id = s.id ORDER BY r.starts_at DESC LIMIT 1), 'Raid') AS title, rs.created_at FROM raid_subscriptions rs JOIN raid_series s ON s.id = rs.series_id
  WHERE rs.user_id = ? ORDER BY title`, userId);
const unsubscribe = (userId, seriesId) => run('DELETE FROM raid_subscriptions WHERE user_id = ? AND series_id = ?', userId, seriesId);

// For the bot: raids whose signup post is up and whose subscribers haven't been told yet
function pending() {
  if (!enabled()) return [];
  const raids = all(`SELECT r.id, r.title, r.starts_at, r.series_id, r.discord_message_id, r.discord_posted_channel_id
    FROM raids r WHERE r.notify_sent = 0 AND r.series_id IS NOT NULL AND r.discord_message_id IS NOT NULL
      AND r.status = 'open' AND r.starts_at > strftime('%Y-%m-%dT%H:%M:%fZ','now') ORDER BY r.starts_at LIMIT 10`);
  return raids.map((r) => ({
    ...r,
    // subscribers with Discord, minus anyone already signed up for it
    discord_ids: all(`SELECT u.discord_id FROM raid_subscriptions rs JOIN users u ON u.id = rs.user_id
      WHERE rs.series_id = ? AND u.discord_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM signups s WHERE s.raid_id = ? AND s.user_id = u.id)`, r.series_id, r.id).map((x) => x.discord_id),
  }));
}
const sent = (raidId) => run('UPDATE raids SET notify_sent = 1 WHERE id = ?', raidId);

module.exports = { enabled, offerFor, answer, list, unsubscribe, pending, sent };
