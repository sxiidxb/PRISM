import { EmbedBuilder } from 'discord.js';
import { sendGuildLog } from '../services/guildLog.js';
import { applyTemplate } from '../services/templates.js';
import { licenseState } from '../licensing.js';

export async function onGuildMemberRemove(client, member) {
  const guild = member.guild;
  const config = client.store.getGuild(guild.id);
  if (!licenseState(config).active) return;

  if (config.modules.onboarding !== false && config.welcome.goodbyeEnabled && config.welcome.channelId) {
    const channel =
      guild.channels.cache.get(config.welcome.channelId) ??
      (await guild.channels.fetch(config.welcome.channelId).catch(() => null));
    if (channel?.isTextBased?.()) {
      await channel
        .send({ content: applyTemplate(config.welcome.goodbyeMessage, { guild, member }) })
        .catch(() => {});
    }
  }

  if (config.modules.shield !== false && config.logs.memberLeave) {
    const embed = new EmbedBuilder()
      .setColor(0x95a5a6)
      .setTitle('Member left')
      .setDescription(`\`${member.user.tag}\` (${member.id})`)
      .setFooter({ text: `Members: ${guild.memberCount}` })
      .setTimestamp();
    await sendGuildLog(guild, config, embed);
  }
}
