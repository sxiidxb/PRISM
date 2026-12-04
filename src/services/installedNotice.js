/**
 * The "Prism bot is installed" message.
 *
 * Posted once, when PRISM is genuinely added to a server, so the owner can see at
 * a glance that the bot arrived and is working. It is deliberately not posted on
 * a restart: Discord re-emits GuildCreate for every server the bot is already in,
 * and a bot that announces itself on every deploy is a bot people mute.
 *
 * Where it goes matters more than it sounds. `systemChannel` is the one Discord
 * itself uses for "X joined the server", but it is often switched off or the bot
 * has no permission there. The fallback is the first channel the bot can actually
 * post in, not the first channel that exists - posting into an archived staff
 * channel would be worse than saying nothing.
 */
import { PermissionFlagsBits } from 'discord.js';
import { error as logError } from '../util/log.js';

/** Channels worth trying first, in order, before falling back to any text channel. */
const PREFERRED = ['general', 'welcome', 'chat', 'main', 'lobby', 'start-here'];

function canPost(channel, me) {
  if (!channel?.isTextBased?.() || channel.isThread?.()) return false;
  const permissions = channel.permissionsFor?.(me);
  if (!permissions) return false;
  return (
    permissions.has(PermissionFlagsBits.ViewChannel) &&
    permissions.has(PermissionFlagsBits.SendMessages)
  );
}

/**
 * Pick the channel the notice goes in.
 *
 * Returns null rather than guessing when nothing is writable, so the caller can
 * report "no channel" instead of the message silently vanishing.
 */
export function pickNoticeChannel(guild, me = null) {
  const bot = me ?? guild?.members?.me ?? null;

  const systemChannel = guild?.systemChannel ?? null;
  if (systemChannel && canPost(systemChannel, bot)) return systemChannel;

  const channels = [...(guild?.channels?.cache?.values?.() ?? [])].filter((channel) => canPost(channel, bot));
  if (!channels.length) return null;

  for (const name of PREFERRED) {
    const hit = channels.find((channel) => channel.name?.toLowerCase() === name);
    if (hit) return hit;
  }

  // Nothing familiar. The first writable text channel is still the least bad
  // choice: it is where the owner will look first.
  return channels[0];
}

/**
 * The payload itself, kept separate so a test can assert the wording without a
 * Discord client.
 */
export function installedPayload({ guildName = 'this server', dashboardUrl = null, memberCount = null } = {}) {
  const lines = [
    `**Prism bot is installed** in **${guildName}**.`,
    '',
    'I am running. Nothing is changed until you tell me to, and every action is logged on the dashboard.',
  ];

  if (Number.isFinite(memberCount) && memberCount > 0) {
    lines.push(`I can see ${memberCount.toLocaleString('en-US')} member${memberCount === 1 ? '' : 's'} already.`);
  }

  lines.push(
    '',
    '**Start here**',
    '· `/prism-help` explains every command in plain English.',
    '· `/prism-build` sets up roles, channels and permissions, and asks before it touches anything.',
    '· `/prism-scan` reads the server and shows you what I can already do.',
  );

  if (dashboardUrl) lines.push('', `Dashboard: ${dashboardUrl}`);

  return { content: lines.join('\n'), allowedMentions: { parse: [] } };
}

/**
 * Send the notice, if this is a real install and there is somewhere to send it.
 *
 * Returns a report either way. The caller logs it; nothing here throws, because a
 * failed welcome message must not stop the server from being set up.
 */
export async function postInstalledNotice({ guild, me = null, dashboardUrl = null }) {
  try {
    // Right after a join the member cache is not necessarily populated, and
    // `permissionsFor(null)` would make every channel look unwritable. Ask Discord
    // once rather than giving up.
    let bot = me ?? guild?.members?.me ?? null;
    if (!bot && typeof guild?.members?.fetchMe === 'function') {
      bot = await guild.members.fetchMe().catch(() => null);
    }

    const build = () =>
      installedPayload({
        guildName: guild?.name ?? 'this server',
        dashboardUrl,
        memberCount: guild?.memberCount ?? null,
      });

    const sendIn = async (channel) => {
      const message = await channel.send(build());
      return { posted: true, channelId: channel.id, channelName: channel.name, messageId: message?.id ?? null };
    };

    const channel = pickNoticeChannel(guild, bot);
    if (channel) return await sendIn(channel);

    // The channel cache can still be empty a moment after a join. One fetch is
    // cheap and turns "nowhere to post" into a real answer.
    if (typeof guild?.channels?.fetch === 'function') {
      await guild.channels.fetch().catch(() => null);
    }
    const retry = pickNoticeChannel(guild, bot);
    if (retry) return await sendIn(retry);

    return { posted: false, reason: 'No channel I can post in. The bot itself is still added.' };
  } catch (err) {
    logError('Could not post the install notice', err);
    return { posted: false, reason: err?.message ?? String(err) };
  }
}
