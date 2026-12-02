import { EmbedBuilder } from 'discord.js';
import { duration } from '../util/format.js';
import { ACTION_LABEL } from '../moderation/enforce.js';

export function configEmbed(guild, config) {
  const actions = Object.entries(config.actions)
    .map(([severity, action]) => {
      const extra = action === 'timeout' ? ` (${duration(config.timeoutMinutes[severity])})` : '';
      return `\`${severity}\`: ${ACTION_LABEL[action] ?? action}${extra}`;
    })
    .join('\n');

  const escalation = config.escalation;

  return new EmbedBuilder()
    .setColor(config.enabled ? 0x2ecc71 : 0x95a5a6)
    .setTitle(`PRISM configuration · ${guild.name}`)
    .addFields(
      {
        name: 'Protection',
        value: config.enabled ? '🟢 Enabled' : '⚪ Disabled',
        inline: true,
      },
      {
        name: 'Log channel',
        value: config.logChannelId ? `<#${config.logChannelId}>` : 'Not set',
        inline: true,
      },
      {
        name: 'DM the user',
        value: config.dmUser ? 'Yes' : 'No',
        inline: true,
      },
      { name: 'Actions by severity', value: actions },
      {
        name: 'Escalation',
        value: escalation.enabled
          ? `Enabled · strike ${escalation.threshold} within ${escalation.windowDays}d\n` +
            `New accounts (<${escalation.newAccountDays}d): **${escalation.newAccountAction}**\n` +
            `Older accounts: **${escalation.veteranAction}**${
              escalation.veteranAction === 'timeout'
                ? ` (${duration(escalation.veteranTimeoutMinutes)})`
                : ''
            }`
          : 'Disabled',
      },
      {
        name: 'Trusted roles',
        value: config.trustedRoleIds.length
          ? config.trustedRoleIds.map((id) => `<@&${id}>`).join(', ')
          : 'None',
      },
      {
        name: 'Exempt channels',
        value: config.exemptChannelIds.length
          ? config.exemptChannelIds.map((id) => `<#${id}>`).join(', ')
          : 'None',
      },
      {
        name: 'Blocked words',
        value: config.customWords.length
          ? config.customWords.map((entry) => `\`${entry.word}\` (${entry.severity})`).join(', ')
          : 'None',
      },
      {
        name: 'NSFW channels allowed',
        value: config.allowNsfwChannels
          ? 'Yes — NSFW rules skipped in channels marked NSFW'
          : 'No — NSFW rules apply everywhere',
      },
      {
        name: 'Username shield',
        value: config.usernameFilter.enabled
          ? `On · ${config.usernameFilter.action} on blocked names · threshold ${config.usernameFilter.threshold} · nickname: ${config.usernameFilter.nicknameAction}`
          : 'Off',
      },
      {
        name: 'Other modules',
        value: [
          `Welcome: ${config.welcome.enabled ? 'on' : 'off'}`,
          `Auto-role: ${config.autorole.enabled ? 'on' : 'off'}`,
          `Verification: ${config.verification.enabled ? 'on' : 'off'}`,
          `Event logs: ${config.logs.channelId ? 'on' : 'off'}`,
          `Auto-responders: ${config.autoresponders.length}`,
        ].join(' · ') + '\nConfigure these in the dashboard: `/help`',
      },
    )
    .setFooter({ text: `Guild ${guild.id} · updated ${new Date(config.updatedAt ?? Date.now()).toUTCString()}` });
}
