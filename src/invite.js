/**
 * The one place that builds a bot invite link.
 *
 * Every invite PRISM hands out - the website, the dashboard, `/prism` and the
 * guild picker - comes from here, so a permission change is made once. The
 * client id is public information, which is why the static site can carry it,
 * but it is read from the environment on the server so a second deployment
 * does not invite the wrong bot.
 *
 * The numbers live in `permissions.js`, which has no dependency on `env`. That
 * lets the setup page build an invite before `.env` exists.
 */
import { env } from './config.js';
import { BOT_PERMISSIONS, BOT_PERMISSION_NAMES, INVITE_SCOPE, buildInvite } from './permissions.js';

export { BOT_PERMISSIONS, BOT_PERMISSION_NAMES, INVITE_SCOPE };

/**
 * Build an invite URL.
 *
 * @param {object} [options]
 * @param {string} [options.clientId]           defaults to CLIENT_ID
 * @param {string} [options.guildId]            pre-select a server in Discord
 * @param {boolean} [options.lockGuild]         stop the user picking a different server
 * @param {string} [options.redirectUri]       optional post-invite redirect
 * @param {string} [options.state]              opaque value returned with the redirect
 * @param {string} [options.permissions]        override the bit field
 */
export function inviteUrl({
  clientId = env.clientId,
  guildId = null,
  lockGuild = false,
  redirectUri = null,
  state = null,
  permissions = BOT_PERMISSIONS,
} = {}) {
  const id = String(clientId ?? '').trim();

  // A link with an empty client_id sends the user to a Discord error page, which
  // reads as "the site is broken". Fail loudly here instead.
  if (!/^\d{17,20}$/.test(id)) {
    throw new Error('Cannot build an invite link without a valid CLIENT_ID.');
  }

  const params = new URLSearchParams({
    client_id: id,
    permissions: String(permissions),
    scope: INVITE_SCOPE,
  });

  if (guildId) {
    params.set('guild_id', String(guildId));
    if (lockGuild) params.set('disable_guild_select', 'true');
  }
  if (redirectUri) params.set('redirect_uri', redirectUri);
  if (state) params.set('state', String(state).slice(0, 128));

  return `https://discord.com/oauth2/authorize?${params.toString()}`;
}

/** True when the server is configured well enough to hand out a link. */
export function invitesConfigured() {
  return /^\d{17,20}$/.test(String(env.clientId ?? '').trim());
}

/**
 * The invite URL as a string, or null when CLIENT_ID is missing. Callers render
 * a disabled state rather than a link that would 400 at Discord.
 */
export function safeInviteUrl(options) {
  try {
    return inviteUrl(options);
  } catch {
    return null;
  }
}

export { buildInvite };
