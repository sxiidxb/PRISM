import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } from 'discord.js';

/** Post (or repost) the verification panel and remember its message id. */
export async function sendVerifyPanel(client, guild, config) {
  const channelId = config.verification.channelId;
  if (!channelId) throw new Error('Choose a verification channel first');

  const channel =
    guild.channels.cache.get(channelId) ?? (await guild.channels.fetch(channelId).catch(() => null));
  if (!channel?.isTextBased?.()) throw new Error('The verification channel is not a text channel');

  const embed = new EmbedBuilder()
    .setColor(0x22c55e)
    .setTitle('Verification')
    .setDescription(config.verification.message || 'Press the button below to get access.');

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('prism:verify')
      .setLabel('Verify')
      .setStyle(ButtonStyle.Success)
      .setEmoji('✅'),
  );

  const message = await channel.send({ embeds: [embed], components: [row] });
  config.verification.messageId = message.id;
  client.store.touchGuild(guild.id);
  return message;
}
