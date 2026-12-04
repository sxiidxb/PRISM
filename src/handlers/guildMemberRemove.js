import { EmbedBuilder } from 'discord.js';
import { sendGuildLog } from '../services/guildLog.js';
import { applyTemplate } from '../services/templates.js';
import { licenseState } from '../licensing.js';
import { applyLeaveForResources, rejoinRuleReady } from '../services/rejoin.js';
import { error as logError } from '../util/log.js';

export async function onGuildMemberRemove(client, member) {
  const guild = member.guild;
  const config = client.store.getGuild(guild.id);
  if (!licenseState(config).active) return;

  // The "left for the resources" rule runs first and returns, because it is the
  // only path here that changes what the person can do next. A goodbye message
  // for someone who is about to be banned for leaving would be a strange thing to
  // post, and the ban needs to happen while the member object still has roles.
  if (rejoinRuleReady(config)) {
    try {
      const result = await applyLeaveForResources({ client, guild, member, config });
      if (result.acted) {
        // The case itself is the log; a second "member left" line for the same
        // departure would just be noise.
        return;
      }
    } catch (err) {
      logError(`Leave-for-resources check failed in ${guild.id}`, err);
    }
  }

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
