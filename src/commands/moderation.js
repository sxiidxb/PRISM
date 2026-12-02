import {
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';

const ban = {
  data: new SlashCommandBuilder()
    .setName('ban')
    .setDescription('Ban a member')
    .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers)
    .setContexts(InteractionContextType.Guild)
    .addUserOption((option) => option.setName('user').setDescription('Member to ban').setRequired(true))
    .addStringOption((option) => option.setName('reason').setDescription('Reason').setMaxLength(400)),
  async execute(interaction, client) {
    const { requireModule } = await import('./guards.js');
    if (!(await requireModule(interaction, client, 'shield'))) return;
    const user = interaction.options.getUser('user', true);
    const reason = interaction.options.getString('reason') ?? `Banned by ${interaction.user.tag}`;

    try {
      await interaction.guild.members.ban(user.id, { reason, deleteMessageSeconds: 86_400 });
    } catch {
      await interaction.reply({
        content: 'I could not ban that member. Check my role position and Ban Members permission.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    client.store.addCase({
      guildId: interaction.guildId,
      userId: user.id,
      userTag: user.tag,
      type: 'manual',
      severity: 'high',
      action: 'ban',
      label: `Banned by ${interaction.user.tag}: ${reason}`,
      moderatorId: interaction.user.id,
    });

    await interaction.reply({ content: `Banned **${user.tag}** — ${reason}`, flags: MessageFlags.Ephemeral });
  },
};

const kick = {
  data: new SlashCommandBuilder()
    .setName('kick')
    .setDescription('Kick a member')
    .setDefaultMemberPermissions(PermissionFlagsBits.KickMembers)
    .setContexts(InteractionContextType.Guild)
    .addUserOption((option) => option.setName('user').setDescription('Member to kick').setRequired(true))
    .addStringOption((option) => option.setName('reason').setDescription('Reason').setMaxLength(400)),
  async execute(interaction, client) {
    const { requireModule } = await import('./guards.js');
    if (!(await requireModule(interaction, client, 'shield'))) return;
    const user = interaction.options.getUser('user', true);
    const reason = interaction.options.getString('reason') ?? `Kicked by ${interaction.user.tag}`;
    const member = await interaction.guild.members.fetch(user.id).catch(() => null);

    if (!member?.kickable) {
      await interaction.reply({ content: 'I cannot kick that member.', flags: MessageFlags.Ephemeral });
      return;
    }

    try {
      await member.kick(reason);
    } catch {
      await interaction.reply({ content: 'Kick failed.', flags: MessageFlags.Ephemeral });
      return;
    }

    client.store.addCase({
      guildId: interaction.guildId,
      userId: user.id,
      userTag: user.tag,
      type: 'manual',
      severity: 'medium',
      action: 'kick',
      label: `Kicked by ${interaction.user.tag}: ${reason}`,
      moderatorId: interaction.user.id,
    });

    await interaction.reply({ content: `Kicked **${user.tag}** — ${reason}`, flags: MessageFlags.Ephemeral });
  },
};

const timeout = {
  data: new SlashCommandBuilder()
    .setName('timeout')
    .setDescription('Timeout a member')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .setContexts(InteractionContextType.Guild)
    .addUserOption((option) => option.setName('user').setDescription('Member').setRequired(true))
    .addIntegerOption((option) =>
      option.setName('minutes').setDescription('Duration').setRequired(true).setMinValue(1).setMaxValue(40_320),
    )
    .addStringOption((option) => option.setName('reason').setDescription('Reason').setMaxLength(400)),
  async execute(interaction, client) {
    const { requireModule } = await import('./guards.js');
    if (!(await requireModule(interaction, client, 'shield'))) return;
    const user = interaction.options.getUser('user', true);
    const minutes = interaction.options.getInteger('minutes', true);
    const reason = interaction.options.getString('reason') ?? `Timed out by ${interaction.user.tag}`;
    const member = await interaction.guild.members.fetch(user.id).catch(() => null);

    if (!member?.moderatable) {
      await interaction.reply({ content: 'I cannot time out that member.', flags: MessageFlags.Ephemeral });
      return;
    }

    try {
      await member.timeout(minutes * 60_000, reason);
    } catch {
      await interaction.reply({ content: 'Timeout failed.', flags: MessageFlags.Ephemeral });
      return;
    }

    client.store.addCase({
      guildId: interaction.guildId,
      userId: user.id,
      userTag: user.tag,
      type: 'manual',
      severity: 'medium',
      action: 'timeout',
      minutes,
      label: `Timed out by ${interaction.user.tag}: ${reason}`,
      moderatorId: interaction.user.id,
    });

    await interaction.reply({
      content: `Timed out **${user.tag}** for ${minutes} minutes.`,
      flags: MessageFlags.Ephemeral,
    });
  },
};

const clear = {
  data: new SlashCommandBuilder()
    .setName('clear')
    .setDescription('Delete recent messages')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .setContexts(InteractionContextType.Guild)
    .addIntegerOption((option) =>
      option.setName('amount').setDescription('1-100').setRequired(true).setMinValue(1).setMaxValue(100),
    ),
  async execute(interaction, client) {
    const { requireModule } = await import('./guards.js');
    if (!(await requireModule(interaction, client, 'shield'))) return;
    const amount = interaction.options.getInteger('amount', true);
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const messages = await interaction.channel.messages.fetch({ limit: 100 });
    const deleted = await interaction.channel
      .bulkDelete([...messages.values()].slice(0, amount), true)
      .catch(() => null);

    await interaction.editReply(
      deleted ? `Deleted ${deleted.size} message(s).` : 'Could not delete those messages (older than 14 days?).',
    );
  },
};

export const moderationCommands = [ban, kick, timeout, clear];
