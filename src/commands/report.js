import {
  EmbedBuilder,
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import { codeBlock, relativeTimestamp, truncate } from '../util/format.js';
import { resolveLogChannel } from '../moderation/enforce.js';

const RATE_LIMIT = 5;
const RATE_WINDOW_MS = 10 * 60_000;
const recentReports = new Map();

function rateLimited(userId) {
  const now = Date.now();
  const times = (recentReports.get(userId) ?? []).filter((time) => now - time < RATE_WINDOW_MS);
  if (times.length >= RATE_LIMIT) return true;
  times.push(now);
  recentReports.set(userId, times);
  return false;
}

export default {
  data: new SlashCommandBuilder()
    .setName('report')
    .setDescription('Report a message to the server staff')
    .setContexts(InteractionContextType.Guild)
    .addStringOption((option) =>
      option
        .setName('message')
        .setDescription('Message link, or the message ID from this channel')
        .setRequired(true),
    )
    .addStringOption((option) =>
      option
        .setName('reason')
        .setDescription('Why are you reporting it?')
        .setMaxLength(400),
    ),

  async execute(interaction, client) {
    const guild = interaction.guild;
    const config = client.store.getGuild(guild.id);

    if (rateLimited(interaction.user.id)) {
      await interaction.reply({
        content: 'You have sent too many reports. Try again later.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const input = interaction.options.getString('message', true).trim();
    const reason = interaction.options.getString('reason') ?? 'No reason given';

    let channelId = interaction.channelId;
    let messageId = input;

    const link = input.match(/\/channels\/(\d+)\/(\d+)\/(\d+)/);
    if (link) {
      if (link[1] !== guild.id) {
        await interaction.reply({
          content: 'That message is from another server.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }
      channelId = link[2];
      messageId = link[3];
    } else if (!/^\d{10,25}$/.test(input)) {
      await interaction.reply({
        content: 'Send a message link or a message ID.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const channel =
      guild.channels.cache.get(channelId) ??
      (await guild.channels.fetch(channelId).catch(() => null));
    const message = channel?.messages
      ? await channel.messages.fetch(messageId).catch(() => null)
      : null;

    if (!message) {
      await interaction.reply({
        content: 'I could not find that message. Check the link or use the ID from this channel.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const logChannel = await resolveLogChannel(guild, config);
    if (!logChannel) {
      await interaction.reply({
        content: 'No log channel is configured, so staff cannot receive reports. Ask an admin to run `/setup`.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const caseEntry = client.store.addCase({
      guildId: guild.id,
      userId: message.author.id,
      userTag: message.author.tag,
      channelId: message.channelId,
      messageId: message.id,
      type: 'report',
      severity: 'report',
      category: 'report',
      label: `Member report: ${truncate(reason, 120)}`,
      action: 'none',
    });

    const embed = new EmbedBuilder()
      .setColor(0x9b59b6)
      .setTitle(`Report #${caseEntry.id}`)
      .setURL(message.url)
      .setDescription(`**Reported by:** <@${interaction.user.id}>\n**Reason:** ${truncate(reason, 400)}`)
      .addFields(
        {
          name: 'Author',
          value: `<@${message.author.id}> \`${message.author.tag}\``,
          inline: true,
        },
        { name: 'Channel', value: `<#${message.channelId}>`, inline: true },
        { name: 'Sent', value: relativeTimestamp(message.createdTimestamp), inline: true },
      )
      .setTimestamp();

    if (message.content) {
      embed.addFields({ name: 'Content', value: codeBlock(message.content, 900) });
    }
    if (message.attachments.size) {
      embed.addFields({
        name: 'Attachments',
        value: truncate([...message.attachments.values()].map((file) => file.name).join(', '), 500),
      });
    }
    embed.addFields({
      name: 'Next step',
      value:
        'Review the message above, then act with Discord’s own tools. ' +
        'If it involves a minor, report it to Discord Trust & Safety.',
    });

    await logChannel.send({ embeds: [embed], allowedMentions: { parse: [] } });

    await interaction.reply({
      content: `Thanks — your report was sent to the staff (report #${caseEntry.id}).`,
      flags: MessageFlags.Ephemeral,
    });
  },
};
