import { EmbedBuilder } from 'discord.js';
import { codeBlock } from '../util/format.js';
import { sendGuildLog } from '../services/guildLog.js';
import { licenseState } from '../licensing.js';

export async function onMessageUpdate(client, oldMessage, newMessage) {
  if (!newMessage.guild || newMessage.author?.bot) return;
  if (oldMessage.content === newMessage.content) return;

  const config = client.store.getGuild(newMessage.guild.id);
  if (!licenseState(config).active) return;

  // The counting game has to see edits: posting the right number and then editing
  // it to the wrong one otherwise leaves a broken count with no correction. This
  // runs before the log check, which would otherwise skip a counting channel that
  // is also the log channel.
  if (config.counting?.channelId === newMessage.channelId) {
    const { handleCountingEdit } = await import('../services/counting.js');
    const edited = await handleCountingEdit(newMessage, config).catch(() => ({ handled: false }));
    if (edited.handled) {
      client.store.touchGuild(newMessage.guild.id);
      return;
    }
  }

  if (config.modules.shield === false) return;
  if (!config.logs.channelId || !config.logs.messageEdit) return;
  if (newMessage.channelId === config.logs.channelId) return;

  const embed = new EmbedBuilder()
    .setColor(0xfee75c)
    .setTitle('Message edited')
    .setURL(newMessage.url)
    .setDescription(`<@${newMessage.author.id}> in <#${newMessage.channelId}>`)
    .setTimestamp();

  if (oldMessage.content) {
    embed.addFields({ name: 'Before', value: codeBlock(oldMessage.content, 900) });
  }
  if (newMessage.content) {
    embed.addFields({ name: 'After', value: codeBlock(newMessage.content, 900) });
  }

  await sendGuildLog(newMessage.guild, config, embed);
}
