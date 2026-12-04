/**
 * Telling the owner that somebody asked for activation.
 *
 * The request already lands in `/admin`, and that was the whole design: the owner
 * checks the panel, approves, done. In practice nobody checks a panel on the
 * off-chance, so a request could sit there indefinitely while the person who sent
 * it concluded the bot was broken.
 *
 * A DM fixes that, and it is the one place a DM is appropriate: the owner is a
 * single known account who asked to run this bot, not an arbitrary user.
 *
 * Failure is not fatal. DMs can be closed, the owner may share no server with the
 * bot, and none of that should make the manager's request fail - the request is
 * already saved by the time this runs.
 */
import { env } from '../config.js';
import { log, warn } from '../util/log.js';

/**
 * The message text.
 *
 * Kept as a plain function so it can be checked without a Discord client. It
 * names the server, the person, and the exact id - the id is what the owner
 * pastes into the panel, so making them look it up is the slow path.
 */
export function activationNoticeText({ request, guildName = null, guildId, adminUrl = null }) {
  const server = guildName ? `**${guildName}**` : 'a server';
  const who = request.userTag || request.userId || 'someone';
  const lines = [
    `**Activation request #${request.id}**`,
    '',
    `${who} asked to switch on ${server}.`,
    `Server id: \`${guildId}\``,
  ];

  if (request.note) lines.push('', `> ${request.note}`);

  lines.push('');
  if (adminUrl) {
    lines.push(`Open the owner panel: ${adminUrl}`);
    lines.push('You can paste the id above, or press Approve on the request row.');
  } else {
    lines.push('Open the dashboard and go to the owner panel to approve it.');
  }

  return lines.join('\n');
}

/**
 * DM the owner about one request. Returns what happened, so a caller can log it.
 *
 * @param {import('discord.js').Client} client
 * @param {object} args
 * @param {object} args.request      the stored request
 * @param {string} args.guildId
 * @param {string} [args.guildName]
 * @returns {Promise<{ sent: boolean, reason?: string }>}
 */
export async function notifyOwnerOfRequest(
  client,
  { request, guildId, guildName = null, ownerId = env.ownerId, dashboardBaseUrl = env.dashboardBaseUrl },
) {
  if (!ownerId) return { sent: false, reason: 'OWNER_DISCORD_ID is not set' };

  const adminUrl = dashboardBaseUrl ? `${dashboardBaseUrl}/admin` : null;
  const text = activationNoticeText({ request, guildName, guildId, adminUrl });

  try {
    const user = await client.users.fetch(ownerId);
    if (!user) return { sent: false, reason: 'owner account not found' };

    await user.send(text);
    log(`Told the owner about activation request #${request.id} for guild ${guildId}.`);
    return { sent: true };
  } catch (err) {
    // Closed DMs is the common case, and it is not an error the manager caused.
    const reason = /cannot send messages to this user|closed dm/i.test(err?.message ?? '')
      ? 'the owner has DMs closed'
      : err?.message ?? String(err);
    warn(`Could not DM the owner about request #${request.id}: ${reason}`);
    return { sent: false, reason };
  }
}
