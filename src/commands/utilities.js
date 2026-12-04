import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  InteractionContextType,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import { ACHIEVEMENTS } from '../services/utilities.js';

const COLORS = { prism: 0x2fe06b, info: 0x5865f2 };

export const EMBED_MODAL_PREFIX = 'prism:embed:modal:';

/** /embed: build a one-off embed in a channel, with the same limits as /say. */
const embed = {
  data: new SlashCommandBuilder()
    .setName('embed')
    .setDescription('Post a formatted embed message')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .setContexts(InteractionContextType.Guild)
    .addChannelOption((option) => option.setName('channel').setDescription('Where to post it')),
  async execute(interaction) {
    const channel = interaction.options.getChannel('channel') ?? interaction.channel;
    if (!channel?.isTextBased?.()) {
      await interaction.reply({ content: 'Pick a text channel.', flags: MessageFlags.Ephemeral });
      return;
    }

    const modal = new ModalBuilder()
      .setCustomId(`${EMBED_MODAL_PREFIX}${channel.id}`)
      .setTitle('New embed')
      .addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('title')
            .setLabel('Title')
            .setStyle(TextInputStyle.Short)
            .setMaxLength(256)
            .setRequired(true),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('body')
            .setLabel('Description')
            .setStyle(TextInputStyle.Paragraph)
            .setMaxLength(4000)
            .setRequired(false),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('color')
            .setLabel('Colour as #2fe06b (optional)')
            .setStyle(TextInputStyle.Short)
            .setMaxLength(7)
            .setRequired(false),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('footer')
            .setLabel('Footer (optional)')
            .setStyle(TextInputStyle.Short)
            .setMaxLength(200)
            .setRequired(false),
        ),
      );

    await interaction.showModal(modal);
  },
};

export async function handleEmbedModal(interaction) {
  const channelId = interaction.customId.slice(EMBED_MODAL_PREFIX.length);
  const title = interaction.fields.getTextInputValue('title').trim();
  const body = interaction.fields.getTextInputValue('body').trim();
  const color = interaction.fields.getTextInputValue('color').trim();
  const footer = interaction.fields.getTextInputValue('footer').trim();

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const channel = interaction.guild.channels.cache.get(channelId);
  if (!channel?.isTextBased?.()) {
    await interaction.editReply({ content: 'That channel no longer exists.' });
    return;
  }

  const built = new EmbedBuilder().setTitle(title).setDescription(body || null);
  if (/^#?[0-9a-f]{6}$/i.test(color)) built.setColor(Number.parseInt(color.replace('#', ''), 16));
  if (footer) built.setFooter({ text: footer });

  const sent = await channel.send({ embeds: [built] }).catch(() => null);
  await interaction.editReply({
    content: sent ? `Posted in <#${channel.id}>.` : 'I could not post there. Check my permissions.',
  });
}

/** /search: find a member, channel, role or emoji in this server. */
const search = {
  data: new SlashCommandBuilder()
    .setName('search')
    .setDescription('Search this server for a member, channel, role or emoji')
    .setContexts(InteractionContextType.Guild)
    .addStringOption((option) =>
      option.setName('query').setDescription('What to look for').setRequired(true).setMaxLength(100),
    ),
  async execute(interaction) {
    const query = interaction.options.getString('query', true);
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    // A cold cache would report "nothing found" for a server the bot only just
    // joined, which is a wrong answer rather than an empty one.
    const guild = interaction.guild;
    if (guild.members.cache.size < guild.memberCount) {
      await guild.members.fetch().catch(() => {});
    }

    const { searchServer } = await import('../services/utilities.js');
    const results = searchServer(guild, query);
    const any = results.members.length + results.channels.length + results.roles.length + results.emojis.length;

    if (!any) {
      await interaction.editReply({
        content: `Nothing in this server matches **${query}**.`,
      });
      return;
    }

    const fields = [
      ['Members', results.members.map((entry) => `<@${entry.id}> \`${entry.label}\` ${entry.detail}`)],
      ['Channels', results.channels.map((entry) => `<#${entry.id}> ${entry.detail}`)],
      ['Roles', results.roles.map((entry) => `<@&${entry.id}> — ${entry.detail}`)],
      ['Emoji', results.emojis.map((entry) => `${entry.label} ${entry.detail}`)],
    ]
      .filter(([, list]) => list.length)
      .map(([name, list]) => ({ name, value: list.join('\n').slice(0, 1024), inline: false }));

    await interaction.editReply({
      embeds: [
        new EmbedBuilder()
          .setColor(COLORS.info)
          .setTitle(`Search: ${query}`)
          .addFields(fields)
          .setFooter({ text: 'Results come from what the bot can already see in this server.' }),
      ],
    });
  },
};

/** /birthday: store a month and day. */
const birthday = {
  data: new SlashCommandBuilder()
    .setName('birthday')
    .setDescription('Set your birthday so the server can celebrate it')
    .setContexts(InteractionContextType.Guild)
    .addIntegerOption((option) =>
      option.setName('month').setDescription('Month (1-12)').setRequired(true).setMinValue(1).setMaxValue(12),
    )
    .addIntegerOption((option) =>
      option.setName('day').setDescription('Day of the month').setRequired(true).setMinValue(1).setMaxValue(31),
    ),
  async execute(interaction, client) {
    const { requireModule } = await import('./guards.js');
    if (!(await requireModule(interaction, client, 'spark'))) return;

    const month = interaction.options.getInteger('month', true);
    const day = interaction.options.getInteger('day', true);
    const { isValidMonthDay } = await import('../services/utilities.js');

    if (!isValidMonthDay(month, day)) {
      await interaction.reply({
        content: `**${day}/${month}** is not a real date. Try again with a day that exists in that month.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const config = client.store.getGuild(interaction.guildId);
    if (!config.birthdays?.enabled) {
      await interaction.reply({
        content: 'Birthdays are switched off for this server, so I have not saved it yet.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    client.store.setBirthday(interaction.guildId, interaction.user.id, month, day);
    await interaction.reply({
      content: `Saved: your birthday is **${day}/${month}**. The year is never asked for.`,
      flags: MessageFlags.Ephemeral,
    });
  },
};

/** /achievements: your own unlocks, or another member's. */
const achievements = {
  data: new SlashCommandBuilder()
    .setName('achievements')
    .setDescription('See which achievements you have unlocked')
    .setContexts(InteractionContextType.Guild)
    .addUserOption((option) => option.setName('user').setDescription('Member')),
  async execute(interaction, client) {
    const { requireModule } = await import('./guards.js');
    if (!(await requireModule(interaction, client, 'pulse'))) return;

    const config = client.store.getGuild(interaction.guildId);
    if (!config.achievements?.enabled) {
      await interaction.reply({
        content: 'Achievements are switched off for this server.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const user = interaction.options.getUser('user') ?? interaction.user;
    const unlocked = client.store.achievementsFor(interaction.guildId, user.id);
    const list = ACHIEVEMENTS.map((entry) =>
      unlocked.includes(entry.key) ? `✅ **${entry.label}** — ${entry.description}` : `⬜ ~~${entry.label}~~`,
    );

    await interaction.reply({
      embeds: [
        new EmbedBuilder()
          .setColor(COLORS.prism)
          .setTitle(`${user.username}'s achievements`)
          .setDescription(`${unlocked.length} of ${ACHIEVEMENTS.length} unlocked\n\n${list.join('\n')}`),
      ],
      flags: MessageFlags.Ephemeral,
    });
  },
};

/** /invites: how many people a member has brought in. */
const invites = {
  data: new SlashCommandBuilder()
    .setName('invites')
    .setDescription('See how many members someone has invited')
    .setContexts(InteractionContextType.Guild)
    .addUserOption((option) => option.setName('user').setDescription('Member')),
  async execute(interaction, client) {
    const config = client.store.getGuild(interaction.guildId);
    if (!config.inviteTracker?.enabled) {
      await interaction.reply({
        content: 'Invite tracking is switched off for this server. Turn it on in the dashboard.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const user = interaction.options.getUser('user') ?? interaction.user;
    const count = client.store.inviteCount(interaction.guildId, user.id);
    const top = client.store.topInviters(interaction.guildId, 5);

    await interaction.reply({
      embeds: [
        new EmbedBuilder()
          .setColor(COLORS.info)
          .setTitle(`Invites · ${user.username}`)
          .setDescription(
            [
              `<@${user.id}> has **${count}** tracked ${count === 1 ? 'invite' : 'invites'}.`,
              '',
              top.length
                ? `**Top inviters**\n${top.map((entry, index) => `${index + 1}. <@${entry.userId}> — ${entry.count}`).join('\n')}`
                : '',
            ]
              .filter(Boolean)
              .join('\n'),
          ),
      ],
    });
  },
};

/** /temp-channel: make a channel that deletes itself. */
const tempChannel = {
  data: new SlashCommandBuilder()
    .setName('temp-channel')
    .setDescription('Create a temporary channel that deletes itself')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
    .setContexts(InteractionContextType.Guild)
    .addStringOption((option) => option.setName('name').setDescription('Channel name').setRequired(true).setMaxLength(80))
    .addIntegerOption((option) =>
      option.setName('minutes').setDescription('Lifetime in minutes').setMinValue(1).setMaxValue(10_080),
    ),
  async execute(interaction, client) {
    const { requireModule } = await import('./guards.js');
    if (!(await requireModule(interaction, client, 'onboarding'))) return;

    const name = interaction.options.getString('name', true);
    const minutes = interaction.options.getInteger('minutes') ?? undefined;

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const config = client.store.getGuild(interaction.guildId);
    const { createTempChannel } = await import('../services/utilities.js');
    const result = await createTempChannel({
      client,
      guild: interaction.guild,
      member: interaction.member,
      name,
      minutes,
      categoryId: config.tempChannels?.categoryId ?? null,
    });

    if (result.error) {
      await interaction.editReply({ content: result.error });
      return;
    }

    await interaction.editReply({
      content: `Created <#${result.channel.id}>. It deletes itself in ${result.minutes} minute(s).`,
    });
  },
};

/** /timed-message: a repeating post. */
const timedMessage = {
  data: new SlashCommandBuilder()
    .setName('timed-message')
    .setDescription('Post the same message in a channel on a timer')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
    .setContexts(InteractionContextType.Guild)
    .addChannelOption((option) =>
      option.setName('channel').setDescription('Where to post').setRequired(true),
    )
    .addStringOption((option) =>
      option.setName('text').setDescription('What to say').setRequired(true).setMaxLength(1800),
    )
    .addIntegerOption((option) =>
      option
        .setName('minutes')
        .setDescription('How often, in minutes')
        .setRequired(true)
        .setMinValue(5)
        .setMaxValue(43_200),
    ),
  async execute(interaction, client) {
    const { requireModule } = await import('./guards.js');
    if (!(await requireModule(interaction, client, 'spark'))) return;

    const channel = interaction.options.getChannel('channel', true);
    const text = interaction.options.getString('text', true);
    const minutes = interaction.options.getInteger('minutes', true);

    const { createTimedMessage } = await import('../services/utilities.js');
    const result = createTimedMessage({
      client,
      guild: interaction.guild,
      channelId: channel.id,
      text,
      minutes,
      createdBy: interaction.user.id,
    });

    if (result.error) {
      await interaction.reply({ content: result.error, flags: MessageFlags.Ephemeral });
      return;
    }

    await interaction.reply({
      content: `Scheduled in <#${channel.id}> every **${result.minutes}** minute(s). It survives a restart. Cancel it on the Scheduled page.`,
      flags: MessageFlags.Ephemeral,
    });
  },
};

/** /leaderboard-link: the public leaderboard button and vanity URL. */
const leaderboardLink = {
  data: new SlashCommandBuilder()
    .setName('leaderboard-link')
    .setDescription('Get a shareable leaderboard link and a join button')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild)
    .addStringOption((option) =>
      option.setName('slug').setDescription('A short name, e.g. my-server').setMaxLength(40),
    ),
  async execute(interaction, client) {
    const { env } = await import('../config.js');
    const config = client.store.getGuild(interaction.guildId);
    const slug = interaction.options.getString('slug');

    if (slug) {
      const clean = slug.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
      if (clean.length < 3) {
        await interaction.reply({ content: 'That slug is too short. Use at least three characters.', flags: MessageFlags.Ephemeral });
        return;
      }
      config.levels.leaderboard.vanitySlug = clean;
      client.store.touchGuild(interaction.guildId);
    }

    const current = client.store.getGuild(interaction.guildId).levels.leaderboard.vanitySlug;
    const url = current
      ? `${env.dashboardBaseUrl}/lb/${current}`
      : `${env.dashboardBaseUrl}/g/${interaction.guildId}/levels`;

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('Open leaderboard').setURL(url),
    );

    await interaction.reply({
      embeds: [
        new EmbedBuilder()
          .setColor(COLORS.prism)
          .setTitle('Leaderboard link')
          .setDescription(
            [
              current ? `Vanity URL: \`${url}\`` : `Dashboard link: ${url}`,
              '',
              'Run this command with a `slug` to set a short address. On the Levels page you can also add a **join button** to the leaderboard message.',
            ].join('\n'),
          ),
      ],
      components: [row],
      flags: MessageFlags.Ephemeral,
    });
  },
};

export const utilityExtras = [embed, search, birthday, achievements, invites, tempChannel, timedMessage, leaderboardLink];
