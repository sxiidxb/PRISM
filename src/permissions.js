/**
 * What PRISM needs permission to do, in one place.
 *
 * Split out from `invite.js` on purpose. `invite.js` reads `env`, which is
 * resolved from `.env` at import time — and the setup page has to build an invite
 * link *before* `.env` exists. Keeping the numbers here means the setup page can
 * import them without dragging in a half-configured environment.
 *
 * Every entry needs a reason to be requested, because Discord shows this list to a
 * server owner before they add the bot:
 *
 *   read/send messages + history, embeds, files, reactions, external emojis,
 *   mentions  - replying, logging, announcements, starboard, polls
 *   manage messages/channels/roles/threads/nicknames/webhooks
 *                                - moderation, tickets, ModMail, auto-roles
 *   kick, ban, timeout           - enforcement
 *   audit log, manage server     - anti-nuke and setup checks
 *   connect, move, mute, deafen  - temporary voice rooms
 *
 * `ManageGuild` is present so the dashboard can confirm the bot's own role is high
 * enough to act; it is not used to change any server settings.
 */
export const BOT_PERMISSION_NAMES = [
  'ViewChannel',
  'SendMessages',
  'SendMessagesInThreads',
  'CreatePublicThreads',
  'ManageThreads',
  'EmbedLinks',
  'AttachFiles',
  'ReadMessageHistory',
  'AddReactions',
  'UseExternalEmojis',
  'MentionEveryone',
  'ManageMessages',
  'ManageChannels',
  'ManageRoles',
  'ManageNicknames',
  'ManageWebhooks',
  'KickMembers',
  'BanMembers',
  'ModerateMembers',
  'ManageGuild',
  'ViewAuditLog',
  'Connect',
  'MoveMembers',
  'MuteMembers',
  'DeafenMembers',
];

// 1426899594486 - the sum of the bits above. Written out so a deployment with no
// discord.js loaded (the static site, the setup page) can use the same number.
export const BOT_PERMISSIONS = '1426899594486';

export const INVITE_SCOPE = 'bot applications.commands';

/**
 * Build an invite URL from an explicit client id.
 *
 * No default from the environment: the caller passes the id it actually has, which
 * during setup is the application id read back from Discord.
 *
 * @returns {string|null} null when the id cannot be a Discord application id
 */
export function buildInvite({ clientId, permissions = BOT_PERMISSIONS, scope = INVITE_SCOPE } = {}) {
  const id = String(clientId ?? '').trim();
  // A link with an empty client_id sends the user to a Discord error page, which
  // reads as "the site is broken". Refuse here instead.
  if (!/^\d{17,20}$/.test(id)) return null;

  const params = new URLSearchParams({ client_id: id, permissions: String(permissions), scope });
  return `https://discord.com/oauth2/authorize?${params.toString()}`;
}
