import {
  ActionRowBuilder,
  ChannelType,
  EmbedBuilder,
  InteractionContextType,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import { MessageError, sendToChannel } from '../services/messages.js';

const COLORS = { prism: 0x2fe06b, bad: 0xff6b6b };

// The target channel rides in the modal id so it cannot be edited in the form.
const MODAL_PREFIX = 'say:modal:';
export const SAY_MODAL_PREFIX = MODAL_PREFIX;

const say = {
  data: new SlashCommandBuilder()
    .setName('say')
    .setDescription('Send a message as PRISM')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .setContexts(InteractionContextType.Guild)
    .addChannelOption((option) =>
      option
        .setName('channel')
        .setDescription('Where to post. Leave empty to use this channel.')
        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
    ),
  async execute(interaction) {
    const channel = interaction.options.getChannel('channel') ?? interaction.channel;

    const modal = new ModalBuilder()
      .setCustomId(`${MODAL_PREFIX}${channel.id}`)
      .setTitle(`Send as PRISM to #${String(channel.name ?? 'channel').slice(0, 40)}`)
      .addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('content')
            .setLabel('Message')
            .setStyle(TextInputStyle.Paragraph)
            .setMaxLength(2000)
            .setRequired(false)
            .setPlaceholder('Plain text. Leave empty if you only want an embed.'),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('title')
            .setLabel('Embed title (optional)')
            .setStyle(TextInputStyle.Short)
            .setMaxLength(256)
            .setRequired(false),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('description')
            .setLabel('Embed description (optional)')
            .setStyle(TextInputStyle.Paragraph)
            .setMaxLength(4000)
            .setRequired(false),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('color')
            .setLabel('Embed colour, e.g. #2fe06b (optional)')
            .setStyle(TextInputStyle.Short)
            .setMaxLength(7)
            .setRequired(false),
        ),
      );

    // showModal is the acknowledgement; it must happen before any await.
    await interaction.showModal(modal);
  },
};

/** Modal submit for /say. */
export async function handleSayModal(interaction, client) {
  const channelId = interaction.customId.slice(MODAL_PREFIX.length);
  const content = interaction.fields.getTextInputValue('content').trim();
  const title = interaction.fields.getTextInputValue('title').trim();
  const description = interaction.fields.getTextInputValue('description').trim();
  const color = interaction.fields.getTextInputValue('color').trim();

  // Deferring straight away keeps us inside Discord's three second window even
  // if the channel is slow to resolve.
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  try {
    const { channel } = await sendToChannel(interaction.guild, channelId, {
      content,
      title,
      description,
      color,
    });
    await interaction.editReply({
      embeds: [new EmbedBuilder().setColor(COLORS.prism).setDescription(`Sent to <#${channel.id}>.`)],
    });
  } catch (err) {
    if (err instanceof MessageError) {
      await interaction.editReply({ content: err.message });
      return;
    }
    throw err;
  }
}

export const messageCommands = [say];
