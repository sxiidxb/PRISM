import {
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';

const purge = {
  data: new SlashCommandBuilder()
    .setName('purge')
    .setDescription('Bulk delete recent messages')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .setContexts(InteractionContextType.Guild)
    .addIntegerOption((option) =>
      option
        .setName('amount')
        .setDescription('How many messages to delete (1-100)')
        .setRequired(true)
        .setMinValue(1)
        .setMaxValue(100),
    )
    .addUserOption((option) => option.setName('user').setDescription('Only delete this user’s messages')),
  async execute(interaction) {
    const amount = interaction.options.getInteger('amount', true);
    const user = interaction.options.getUser('user');

    await interaction.deferReply({ flags: MessageFlags.Ephemeral }).catch(() => {});

    const fetched = await interaction.channel.messages.fetch({ limit: 100 });
    const messages = [...fetched.values()]
      .filter((message) => !user || message.author.id === user.id)
      .slice(0, amount);

    const deleted = await interaction.channel.bulkDelete(messages, true).catch(() => null);

    await interaction.editReply(
      deleted
        ? `Deleted ${deleted.size} message${deleted.size === 1 ? '' : 's'}.`
        : 'Could not delete those messages. They may be older than 14 days.',
    );
  },
};

const slowmode = {
  data: new SlashCommandBuilder()
    .setName('slowmode')
    .setDescription('Set the channel slowmode')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
    .setContexts(InteractionContextType.Guild)
    .addIntegerOption((option) =>
      option
        .setName('seconds')
        .setDescription('0 turns slowmode off (max 21600)')
        .setRequired(true)
        .setMinValue(0)
        .setMaxValue(21_600),
    ),
  async execute(interaction) {
    const seconds = interaction.options.getInteger('seconds', true);
    if (!interaction.channel?.isTextBased?.()) {
      await interaction.reply({ content: 'This channel does not support slowmode.', flags: MessageFlags.Ephemeral });
      return;
    }
    await interaction.channel.setRateLimitPerUser(seconds, `Set by ${interaction.user.tag}`);
    await interaction.reply({
      content: seconds === 0 ? 'Slowmode disabled.' : `Slowmode set to ${seconds}s.`,
      flags: MessageFlags.Ephemeral,
    });
  },
};

export const modCommands = [purge, slowmode];
