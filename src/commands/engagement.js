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

const rank = {
  data: new SlashCommandBuilder()
    .setName('rank')
    .setDescription('Show your XP, level and points')
    .setContexts(InteractionContextType.Guild)
    .addUserOption((option) => option.setName('user').setDescription('Member')),
  async execute(interaction, client) {
    const { requireModule } = await import('./guards.js');
    if (!(await requireModule(interaction, client, 'pulse'))) return;

    const user = interaction.options.getUser('user') ?? interaction.user;
    const config = client.store.getGuild(interaction.guildId);
    const data = client.store.levelForUser(interaction.guildId, user.id);
    const { xpForLevel, formatCountdown, nextWeeklyReset } = await import('../services/levels.js');
    const { moduleTheme } = await import('../services/presets.js');

    const level = data.level ?? 0;
    const xp = data.xp ?? 0;
    const next = xpForLevel(level + 1);
    const currentFloor = xpForLevel(level);
    const theme = moduleTheme(config, 'leveling');

    const resetAt = config.levels.weekly?.nextResetAt ?? nextWeeklyReset(config.levels.weekly ?? {});
    const into = Math.min(1, Math.max(0, (xp - currentFloor) / Math.max(1, next - currentFloor)));
    const barLength = 12;
    const filled = Math.round(into * barLength);

    const embed = new EmbedBuilder()
      .setColor(Number.parseInt(theme.accent.replace('#', ''), 16))
      .setTitle(`${theme.badge} ${user.username} — level ${level}`)
      .setDescription(
        [
          `\`${'█'.repeat(filled)}${'░'.repeat(barLength - filled)}\` ${Math.round(into * 100)}%`,
          '',
          `**${xp}** total XP · **${next - xp}** to level ${level + 1}`,
          `**${data.weeklyXp ?? 0}** XP this week`,
          `**${data.points ?? 0}** points`,
        ].join('\n'),
      )
      .setThumbnail(user.displayAvatarURL({ size: 128 }))
      .setFooter({ text: `Weekly reset in ${formatCountdown(resetAt - Date.now())}` });

    await interaction.reply({ embeds: [embed] });
  },
};

const leaderboard = {
  data: new SlashCommandBuilder()
    .setName('leaderboard')
    .setDescription('Top members by XP, with the weekly board and reset timer')
    .setContexts(InteractionContextType.Guild)
    .addStringOption((option) =>
      option
        .setName('period')
        .setDescription('All-time or this week')
        .addChoices({ name: 'This week', value: 'weekly' }, { name: 'All time', value: 'all' }),
    ),
  async execute(interaction, client) {
    const { requireModule } = await import('./guards.js');
    if (!(await requireModule(interaction, client, 'pulse'))) return;

    const period = interaction.options.getString('period') ?? 'weekly';
    const config = client.store.getGuild(interaction.guildId);
    const { formatCountdown, nextWeeklyReset } = await import('../services/levels.js');
    const { moduleTheme } = await import('../services/presets.js');
    const { env } = await import('../config.js');

    const top =
      period === 'all'
        ? client.store.topLevels(interaction.guildId, 10)
        : client.store.topWeeklyLevels(interaction.guildId, 10);

    const medals = ['🥇', '🥈', '🥉'];
    const valueOf = (entry) => (period === 'all' ? entry.xp : entry.weeklyXp);

    const resetAt = config.levels.weekly?.nextResetAt ?? nextWeeklyReset(config.levels.weekly ?? {});
    const theme = moduleTheme(config, 'leveling');

    const embed = new EmbedBuilder()
      .setColor(Number.parseInt(theme.accent.replace('#', ''), 16))
      .setTitle(`Leaderboard · ${interaction.guild.name}`)
      .setDescription(
        top.length
          ? top
              .map(
                (entry, index) =>
                  `${medals[index] ?? `**${index + 1}.**`} <@${entry.userId}> — level ${entry.level ?? 0} · ${valueOf(entry)} XP · ${entry.points ?? 0} points`,
              )
              .join('\n')
          : period === 'weekly'
            ? 'Nobody has earned weekly XP yet. Chat to get on the board.'
            : 'Nobody has earned XP yet. Start chatting!',
      )
      .setFooter({
        text: `${period === 'weekly' ? `Weekly reset in ${formatCountdown(resetAt - Date.now())}` : 'All-time totals'} · Total XP is never wiped`,
      });

    const components = [];
    const slug = config.levels.leaderboard?.vanitySlug;
    const url = slug ? `${env.dashboardBaseUrl}/lb/${slug}` : `${env.dashboardBaseUrl}/g/${interaction.guildId}/levels`;
    const buttons = [];
    if (config.levels.leaderboard?.joinButtonLabel && config.levels.leaderboard?.joinButtonUrl) {
      buttons.push(
        new ButtonBuilder()
          .setStyle(ButtonStyle.Link)
          .setLabel(config.levels.leaderboard.joinButtonLabel.slice(0, 80))
          .setURL(config.levels.leaderboard.joinButtonUrl),
      );
    }
    buttons.push(new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Full leaderboard').setURL(url));
    components.push(new ActionRowBuilder().addComponents(...buttons));

    await interaction.reply({ embeds: [embed], components });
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

    const { sendTicketPanel } = await import('../services/tickets.js');
    const result = await sendTicketPanel(client, interaction.guild, config, interaction.channel);
    if (result.error) {
      await interaction.reply({ content: result.error, flags: MessageFlags.Ephemeral });
      return;
    }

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
