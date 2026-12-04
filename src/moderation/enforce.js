import { EmbedBuilder, PermissionFlagsBits } from 'discord.js';
import { codeBlock, discordTimestamp, duration, truncate, jumpLink } from '../util/format.js';

export const COLORS = {
  critical: 0xe01e1e,
  high: 0xe67e22,
  medium: 0xf1c40f,
  low: 0x3498db,
};

const FALLBACKS = {
  ban: ['kick', 'timeout'],
  kick: ['timeout'],
  timeout: [],
  warn: [],
  delete: [],
  none: [],
};

const ACTION_LABEL = {
  ban: 'Banned',
  kick: 'Kicked',
  timeout: 'Timed out',
  warn: 'Warned',
  delete: 'Message deleted',
  none: 'Logged only',
  nickname_reset: 'Nickname reset',
};

export async function resolveLogChannel(guild, config) {
  if (!config.logChannelId) return null;
  const channel =
    guild.channels.cache.get(config.logChannelId) ??
    (await guild.channels.fetch(config.logChannelId).catch(() => null));
  if (!channel?.isTextBased?.()) return null;
  const me = guild.members.me;
  const allowed = me
    ?.permissionsIn(channel)
    .has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks]);
  return allowed ? channel : null;
}

async function performAction({ guild, member, userId, action, minutes, reason }) {
  switch (action) {
    case 'timeout': {
      if (!member) throw new Error('Member is no longer in the server');
      await member.timeout(Math.max(1, minutes) * 60_000, reason);
      return;
    }
    case 'kick': {
      if (!member) throw new Error('Member is no longer in the server');
      await member.kick(reason);
      return;
    }
    case 'ban': {
      await guild.members.ban(userId, { reason, deleteMessageSeconds: 86_400 });
      return;
    }
    default:
      return;
  }
}

/** Apply a punishment, walking down a safe fallback chain if Discord refuses. */
export async function applyAction({ guild, member, userId, action, minutes, reason }) {
  if (!action || action === 'none' || action === 'delete' || action === 'warn') {
    return { action: action ?? 'delete', minutes: 0, error: null };
  }

  let lastError = null;
  for (const attempt of [action, ...(FALLBACKS[action] ?? [])]) {
    try {
      await performAction({ guild, member, userId, action: attempt, minutes, reason });
      return {
        action: attempt,
        minutes: attempt === 'timeout' ? minutes : 0,
        error: lastError ? truncate(lastError.message, 180) : null,
      };
    } catch (err) {
      lastError = err;
    }
  }
  return { action: 'delete', minutes: 0, error: truncate(lastError?.message ?? 'Action failed', 180) };
}

export function buildCaseEmbed(entry, { guildName } = {}) {
  const embed = new EmbedBuilder()
    .setColor(COLORS[entry.severity] ?? COLORS.medium)
    .setTitle(
      `Case #${entry.id} · ${entry.severity.toUpperCase()} · ${ACTION_LABEL[entry.action] ?? entry.action}`,
    )
    .setDescription(truncate(entry.label ?? 'Rule triggered', 300))
    .setFooter({ text: `PRISM${guildName ? ` · ${truncate(guildName, 80)}` : ''}` })
    .setTimestamp(entry.createdAt);

  if (entry.userId) {
    embed.addFields({
      name: 'User',
      value: `<@${entry.userId}> \`${entry.userTag ?? entry.userId}\`\nID: \`${entry.userId}\`${
        entry.accountAgeDays !== undefined ? `\nAccount age: ${Math.floor(entry.accountAgeDays)}d` : ''
      }`,
      inline: true,
    });
  }
  if (entry.channelId) {
    embed.addFields({ name: 'Channel', value: `<#${entry.channelId}>`, inline: true });
  }
  embed.addFields({
    name: 'Action',
    value:
      `${ACTION_LABEL[entry.action] ?? entry.action}` +
      (entry.action === 'timeout' ? ` (${duration(entry.minutes)})` : '') +
      (entry.escalated ? `\nEscalated · strike ${entry.strikes}` : `\nStrike ${entry.strikes ?? 1}`),
    inline: true,
  });

  // Say which rung of the ladder was used, so a kick is never a mystery.
  const ESCALATION_NOTE = {
    'csam-floor': 'Suspected child-safety material. Always a ban, and a report to Discord Trust & Safety.',
    'young-account': 'Repeat offence on a new account, so it was kicked instead of timed out.',
    'young-and-bare': 'Repeat offence on a new account with no picture or banner, so it was banned as a throwaway.',
    'older-account': 'Repeat offence on an established account, so it was timed out for a week.',
  };
  if (entry.escalationReason && ESCALATION_NOTE[entry.escalationReason]) {
    embed.addFields({ name: 'Why this action', value: ESCALATION_NOTE[entry.escalationReason] });
  }
  if (entry.profileNote) {
    embed.addFields({ name: 'Account signals', value: truncate(entry.profileNote, 200) });
  }

  if (entry.matched?.length) {
    embed.addFields({
      name: 'Rules matched',
      value: truncate(entry.matched.map((rule) => `\`${rule}\``).join(', '), 1000),
    });
  }

  if (entry.content) {
    embed.addFields({ name: 'Message content', value: codeBlock(entry.content, 480) });
  }

  if (entry.actionError) {
    embed.addFields({ name: 'Enforcement error', value: truncate(entry.actionError, 300) });
  }

  if (entry.category === 'csam' || entry.severity === 'critical') {
    embed.addFields({
      name: '⚠️ Preserve and report',
      value:
        'Keep this case record. Report the account to Discord Trust & Safety (<https://discord.com/safety>) ' +
        'and, in the US, the NCMEC CyberTipline (<https://report.cybertip.org>). ' +
        'Do not download, store or forward any suspected material.',
    });
  }

  if (entry.messageId) {
    embed.setURL(jumpLink(entry.guildId, entry.channelId, entry.messageId));
  }

  return embed;
}

export async function logCase({ guild, config, entry }) {
  const channel = await resolveLogChannel(guild, config);
  if (!channel) return false;
  try {
    await channel.send({
      embeds: [buildCaseEmbed(entry, { guildName: guild.name })],
      allowedMentions: { parse: [] },
    });
    return true;
  } catch {
    return false;
  }
}

export async function dmUser({ user, guild, entry, config }) {
  if (!config.dmUser || !user) return false;
  const lines = [
    `You were moderated in **${truncate(guild.name, 100)}**.`,
    '',
    `**Action:** ${ACTION_LABEL[entry.action] ?? entry.action}${
      entry.action === 'timeout' ? ` (${duration(entry.minutes)})` : ''
    }`,
    `**Reason:** ${truncate(entry.label ?? 'Server rules', 200)}`,
    '',
    'If you believe this was a mistake, contact the server staff.',
  ];
  if (entry.severity === 'critical') return false; // nobody needs a lecture in DMs here
  try {
    await user.send({ content: lines.join('\n'), allowedMentions: { parse: [] } });
    return true;
  } catch {
    return false;
  }
}

export { ACTION_LABEL };
