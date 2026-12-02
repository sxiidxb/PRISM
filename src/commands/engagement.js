import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { xpForLevel } from '../services/levels.js';

const rank = {
  data: new SlashCommandBuilder()
    .setName('rank')
    .setDescription('Show your XP and level')
    .setContexts(InteractionContextType.Guild)
    .addUserOption((option) => option.setName('user').setDescription('Member')),
  async execute(interaction, client) {
    const { requireModule } = await import('./guards.js');
    if (!(await requireModule(interaction, client, 'pulse'))) return;

    const user = interaction.options.getUser('user') ?? interaction.user;
    const levels = client.store.getLevels(interaction.guildId);
    const data = levels[user.id] ?? { xp: 0, level: 0 };
    const next = xpForLevel(data.level + 1);
    const currentFloor = xpForLevel(data.level);

    const embed = new EmbedBuilder()
      .setColor(0x22c55e)
      .setTitle(`${user.username} — level ${data.level}`)
      .setDescription(`**${data.xp} XP** total · ${Math.max(0, next - data.xp)} XP to level ${data.level + 1}`)
      .setFooter({
        text: `${data.xp - currentFloor}/${Math.max(1, next - currentFloor)} into this level`,
      });

    await interaction.reply({ embeds: [embed] });
  },
};

const leaderboard = {
  data: new SlashCommandBuilder()
    .setName('leaderboard')
    .setDescription('Top members by XP')
    .setContexts(InteractionContextType.Guild),
  async execute(interaction, client) {
    const { requireModule } = await import('./guards.js');
    if (!(await requireModule(interaction, client, 'pulse'))) return;

    const top = client.store.topLevels(interaction.guildId, 10);
    const embed = new EmbedBuilder()
      .setColor(0x22c55e)
      .setTitle(`Leaderboard · ${interaction.guild.name}`)
      .setDescription(
        top.length
          ? top
              .map(
                (entry, index) =>
                  `**${index + 1}.** <@${entry.userId}> — level ${entry.level} · ${entry.xp} XP`,
              )
              .join('\n')
          : 'Nobody has earned XP yet. Start chatting!',
      );

    await interaction.reply({ embeds: [embed] });
  },
};

const remind = {
  data: new SlashCommandBuilder()
    .setName('remind')
    .setDescription('Set a reminder')
    .setContexts(InteractionContextType.Guild)
    .addIntegerOption((option) =>
      option.setName('minutes').setDescription('In how many minutes').setRequired(true).setMinValue(1).setMaxValue(10_080),
    )
    .addStringOption((option) =>
      option.setName('text').setDescription('What should I remind you about?').setRequired(true).setMaxLength(400),
    ),
  async execute(interaction, client) {
    const { requireModule } = await import('./guards.js');
    if (!(await requireModule(interaction, client, 'spark'))) return;

    const minutes = interaction.options.getInteger('minutes', true);
    const text = interaction.options.getString('text', true);
    const channel = interaction.channel;

    setTimeout(() => {
      channel
        ?.send({
          content: `<@${interaction.user.id}> reminder: ${text}`,
          allowedMentions: { users: [interaction.user.id] },
        })
        .catch(() => {});
    }, minutes * 60_000).unref?.();

    await interaction.reply({
      content: `I will remind you in ${minutes} minute(s).`,
      flags: MessageFlags.Ephemeral,
    });
  },
};

const ticketSetup = {
  data: new SlashCommandBuilder()
    .setName('ticket-setup')
    .setDescription('Post the support ticket panel')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild)
    .addRoleOption((option) => option.setName('staff_role').setDescription('Who can see tickets'))
    .addChannelOption((option) => option.setName('category').setDescription('Category for ticket channels')),
  async execute(interaction, client) {
    const { requireModule } = await import('./guards.js');
    if (!(await requireModule(interaction, client, 'desk'))) return;

    const config = client.store.getGuild(interaction.guildId);
    const staffRole = interaction.options.getRole('staff_role');
    const category = interaction.options.getChannel('category');

    if (staffRole) config.tickets.staffRoleId = staffRole.id;
    if (category) config.tickets.categoryId = category.id;
    client.store.touchGuild(interaction.guildId);

    const embed = new EmbedBuilder()
      .setColor(0x22c55e)
      .setTitle('Need help?')
      .setDescription('Press the button below to open a private ticket with the staff team.');

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId('prism:ticket:open')
        .setLabel('Open a ticket')
        .setStyle(ButtonStyle.Success)
        .setEmoji('🎫'),
    );

    await interaction.channel.send({ embeds: [embed], components: [row] });
    await interaction.reply({ content: 'Ticket panel posted.', flags: MessageFlags.Ephemeral });
  },
};

const rolePanel = {
  data: new SlashCommandBuilder()
    .setName('rolepanel')
    .setDescription('Post a button role panel')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
    .setContexts(InteractionContextType.Guild)
    .addRoleOption((option) => option.setName('role1').setDescription('First role').setRequired(true))
    .addRoleOption((option) => option.setName('role2').setDescription('Second role'))
    .addRoleOption((option) => option.setName('role3').setDescription('Third role'))
    .addRoleOption((option) => option.setName('role4').setDescription('Fourth role'))
    .addRoleOption((option) => option.setName('role5').setDescription('Fifth role')),
  async execute(interaction, client) {
    const { requireModule } = await import('./guards.js');
    if (!(await requireModule(interaction, client, 'onboarding'))) return;

    const roles = [1, 2, 3, 4, 5]
      .map((index) => interaction.options.getRole(`role${index}`))
      .filter(Boolean);

    const row = new ActionRowBuilder().addComponents(
      ...roles.slice(0, 5).map((role) =>
        new ButtonBuilder()
          .setCustomId(`prism:role:${role.id}`)
          .setLabel(role.name.slice(0, 60))
          .setStyle(ButtonStyle.Secondary),
      ),
    );

    const embed = new EmbedBuilder()
      .setColor(0x22c55e)
      .setTitle('Pick your roles')
      .setDescription('Press a button to add or remove a role.');

    await interaction.channel.send({ embeds: [embed], components: [row] });
    await interaction.reply({ content: 'Role panel posted.', flags: MessageFlags.Ephemeral });
  },
};

export const engagementCommands = [rank, leaderboard, remind, ticketSetup, rolePanel];
