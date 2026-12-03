import { EmbedBuilder } from 'discord.js';
import { codeBlock, truncate } from '../util/format.js';
import { sendGuildLog } from '../services/guildLog.js';
import { licenseState } from '../licensing.js';

export async function onMessageDelete(client, message) {
  if (!message.guild || message.author?.bot) return;

  const config = client.store.getGuild(message.guild.id);
  if (!licenseState(config).active) return;
  if (config.modules.shield === false) return;
  if (!config.logs.channelId || !config.logs.messageDelete) return;
  if (message.channelId === config.logs.channelId) return;

  const embed = new EmbedBuilder()
    .setColor(0xed4245)
    .setTitle('Message deleted')
    .setDescription(
      `${message.author ? `<@${message.author.id}> \`${message.author.tag}\`` : 'Unknown author'} in <#${
        message.channelId
      }>`,
    )
    .setTimestamp();

  if (message.content) {
    embed.addFields({ name: 'Content', value: codeBlock(message.content, 900) });
  }
  if (message.attachments?.size) {
    embed.addFields({
      name: 'Attachments',
      value: truncate([...message.attachments.values()].map((file) => file.name).join(', '), 500),
    });
  }

  await sendGuildLog(message.guild, config, embed);
}
