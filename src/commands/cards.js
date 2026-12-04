import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
} from 'discord.js';
import { DEFAULT_THEME_KEY, THEME_SECTIONS, moduleTheme, sanitizeThemeMap, themeByKey, THEMES } from '../services/presets.js';
import { buildAnnouncementCard, buildRulesCard, buildScheduleCard, buildWelcomeCard } from '../services/cards.js';

const COLORS = { prism: 0x2fe06b, bad: 0xff6b6b };

const sectionName = (id) => THEME_SECTIONS.find((entry) => entry.id === id)?.label ?? id;

/** One line per module: what it currently uses. */
function themeSummary(config) {
  return THEME_SECTIONS.map(
    (section) => `**${section.label}** — ${moduleTheme(config, section.id).name}`,
  ).join('\n');
}

const theme = {
  data: new SlashCommandBuilder()
    .setName('theme')
    .setDescription('See or change the colour theme for each card')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild)
    .addStringOption((option) =>
      option
        .setName('section')
        .setDescription('Which card style to change')
        .addChoices(...THEME_SECTIONS.map((entry) => ({ name: entry.label, value: entry.id }))),
    )
    .addStringOption((option) =>
      option
        .setName('theme')
        .setDescription('The palette to use')
        .setAutocomplete(true),
    ),
  async autocomplete(interaction) {
    const term = interaction.options.getFocused().toLowerCase();
    const matches = THEMES.filter(
      (entry) => entry.name.toLowerCase().includes(term) || entry.key.includes(term),
    ).slice(0, 25);
    await interaction.respond(matches.map((entry) => ({ name: `${entry.name} (${entry.key})`, value: entry.key })));
  },
  async execute(interaction, client) {
    const { requireModule } = await import('./guards.js');
    if (!(await requireModule(interaction, client, 'onboarding'))) return;

    const config = client.store.getGuild(interaction.guildId);
    const section = interaction.options.getString('section');
    const key = interaction.options.getString('theme');

    // No arguments: show what every module uses, with a picker to change one.
    if (!section && !key) {
      const embed = new EmbedBuilder()
        .setColor(COLORS.prism)
        .setTitle('Card themes')
        .setDescription(
          `${themeSummary(config)}\n\nPick a section below, then choose a palette. Previewing a theme never changes anything.`,
        )
        .setFooter({ text: `${THEMES.length} palettes available` });

      const menu = new StringSelectMenuBuilder()
        .setCustomId('prism:theme:section')
        .setPlaceholder('Choose a section to restyle')
        .addOptions(
          THEME_SECTIONS.slice(0, 25).map((entry) =>
            new StringSelectMenuOptionBuilder()
              .setLabel(entry.label)
              .setValue(entry.id)
              .setDescription(`${moduleTheme(config, entry.id).name} — ${entry.hint}`.slice(0, 100)),
          ),
        );

      await interaction.reply({
        embeds: [embed],
        components: [new ActionRowBuilder().addComponents(menu)],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (!section || !key) {
      await interaction.reply({
        content: 'Give me both a section and a theme, or neither to see the current ones.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    if (!THEMES.some((entry) => entry.key === key)) {
      await interaction.reply({ content: `There is no theme called **${key}**.`, flags: MessageFlags.Ephemeral });
      return;
    }

    // The stored map only accepts real sections and real keys, so a malformed
    // option cannot write a palette that does not exist.
    config.theme = sanitizeThemeMap({ ...config.theme, [section]: key }, config.theme);
    client.store.touchGuild(interaction.guildId);

    const palette = themeByKey(key);
    await interaction.reply({
      embeds: [
        new EmbedBuilder()
          .setColor(Number.parseInt(palette.accent.replace('#', ''), 16))
          .setDescription(`${palette.badge} **${sectionName(section)}** now uses **${palette.name}**.`),
      ],
      flags: MessageFlags.Ephemeral,
    });
  },
};

/**
 * Shared helper: post a card to a channel, refusing with a clear reason when the
 * bot cannot post there. Every card command uses this so the error is identical.
 */
async function postCard(interaction, channel, payload) {
  const me = interaction.guild.members.me;
  const permissions = channel.permissionsFor?.(me);
  if (!permissions?.has(PermissionFlagsBits.SendMessages) || !permissions?.has(PermissionFlagsBits.EmbedLinks)) {
    return { error: `I need Send Messages and Embed Links in <#${channel.id}>.` };
  }
  const message = await channel.send(payload).catch((err) => ({ error: err.message }));
  if (message?.error) return { error: `Discord refused the message: ${message.error}` };
  return { message };
}

const welcomeCard = {
  data: new SlashCommandBuilder()
    .setName('welcome-card')
    .setDescription('Post the styled welcome card in a channel')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild)
    .addChannelOption((option) =>
      option.setName('channel').setDescription('Where to post it. Defaults to the welcome channel.'),
    ),
  async execute(interaction, client) {
    const { requireModule } = await import('./guards.js');
    if (!(await requireModule(interaction, client, 'onboarding'))) return;

    const config = client.store.getGuild(interaction.guildId);
    const chosen = interaction.options.getChannel('channel');
    const channelId = chosen?.id ?? config.welcome.channelId;
    const channel = channelId ? interaction.guild.channels.cache.get(channelId) : null;

    if (!channel?.isTextBased?.()) {
      await interaction.reply({
        content: 'Pick a text channel, or set a welcome channel in the dashboard first.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const payload = buildWelcomeCard({ guild: interaction.guild, member: interaction.member, config });
    const result = await postCard(interaction, channel, payload);

    await interaction.editReply({
      content: result.error ?? `Welcome card posted in <#${channel.id}>.`,
    });
  },
};

const rulesCard = {
  data: new SlashCommandBuilder()
    .setName('rules-card')
    .setDescription('Post the formatted rules card')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild)
    .addChannelOption((option) => option.setName('channel').setDescription('Where to post it')),
  async execute(interaction, client) {
    const { requireModule } = await import('./guards.js');
    if (!(await requireModule(interaction, client, 'onboarding'))) return;

    const config = client.store.getGuild(interaction.guildId);
    const channel = interaction.options.getChannel('channel') ?? interaction.channel;

    if (!channel?.isTextBased?.()) {
      await interaction.reply({ content: 'Pick a text channel.', flags: MessageFlags.Ephemeral });
      return;
    }

    const confirmed = config.rules?.confirmed ?? [];
    if (!confirmed.length) {
      await interaction.reply({
        content:
          'I have no confirmed rules to post yet. Open the **Rules** page in the dashboard, read the rules channel, and confirm them. Or add rules on the Cards page.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const result = await postCard(interaction, channel, buildRulesCard({ guild: interaction.guild, config }));
    await interaction.editReply({ content: result.error ?? `Rules card posted in <#${channel.id}>.` });
  },
};

const scheduleCard = {
  data: new SlashCommandBuilder()
    .setName('schedule-card')
    .setDescription('Post the weekly schedule card')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild)
    .addChannelOption((option) => option.setName('channel').setDescription('Where to post it')),
  async execute(interaction, client) {
    const { requireModule } = await import('./guards.js');
    if (!(await requireModule(interaction, client, 'onboarding'))) return;

    const config = client.store.getGuild(interaction.guildId);
    const channel = interaction.options.getChannel('channel') ?? interaction.channel;

    if (!channel?.isTextBased?.()) {
      await interaction.reply({ content: 'Pick a text channel.', flags: MessageFlags.Ephemeral });
      return;
    }

    if (!(config.cards?.schedule?.entries ?? []).length) {
      await interaction.reply({
        content: 'The schedule is empty. Add days and activities on the **Cards** page of the dashboard.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const result = await postCard(interaction, channel, buildScheduleCard({ guild: interaction.guild, config }));
    await interaction.editReply({ content: result.error ?? `Schedule card posted in <#${channel.id}>.` });
  },
};

const announceCard = {
  data: new SlashCommandBuilder()
    .setName('announce-card')
    .setDescription('Post a styled announcement')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild)
    .addStringOption((option) =>
      option.setName('title').setDescription('Headline').setRequired(true).setMaxLength(200),
    )
    .addStringOption((option) =>
      option.setName('body').setDescription('The announcement text').setRequired(true).setMaxLength(3500),
    )
    .addChannelOption((option) => option.setName('channel').setDescription('Where to post it'))
    .addRoleOption((option) => option.setName('ping').setDescription('Role to notify')),
  async execute(interaction, client) {
    const { requireModule } = await import('./guards.js');
    if (!(await requireModule(interaction, client, 'spark'))) return;

    const config = client.store.getGuild(interaction.guildId);
    const title = interaction.options.getString('title', true);
    const body = interaction.options.getString('body', true);
    const ping = interaction.options.getRole('ping');
    const channel = interaction.options.getChannel('channel') ?? interaction.channel;

    if (!channel?.isTextBased?.()) {
      await interaction.reply({ content: 'Pick a text channel.', flags: MessageFlags.Ephemeral });
      return;
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    // The ping is an option for this one announcement; the card's saved role is
    // the default, so an owner who always pings @here does not retype it.
    const effective = ping
      ? { ...config, cards: { ...config.cards, announcements: { ...config.cards.announcements, pingRoleId: ping.id } } }
      : config;

    const payload = buildAnnouncementCard({
      guild: interaction.guild,
      config: effective,
      title,
      body,
      author: interaction.user.tag,
    });

    const result = await postCard(interaction, channel, payload);
    await interaction.editReply({
      content: result.error ?? `Announcement posted in <#${channel.id}>.`,
    });
  },
};

const shop = {
  data: new SlashCommandBuilder()
    .setName('shop')
    .setDescription('Spend your points in the server shop')
    .setContexts(InteractionContextType.Guild),
  async execute(interaction, client) {
    const { requireModule } = await import('./guards.js');
    if (!(await requireModule(interaction, client, 'pulse'))) return;

    const config = client.store.getGuild(interaction.guildId);
    const { purchasable } = await import('../services/shop.js');
    const items = purchasable(config.shop?.items).slice(0, 25);
    const level = client.store.levelForUser(interaction.guildId, interaction.user.id);

    if (!config.shop?.enabled) {
      await interaction.reply({ content: 'The shop is switched off for this server.', flags: MessageFlags.Ephemeral });
      return;
    }
    if (!items.length) {
      await interaction.reply({
        content: 'The shop has nothing for sale right now.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const embed = new EmbedBuilder()
      .setColor(COLORS.prism)
      .setTitle('Shop')
      .setDescription(
        [
          `You have **${level.points ?? 0}** points.`,
          '',
          items
            .map((item) =>
              [
                `**${item.name}** — ${item.cost} points`,
                item.description ? `-# ${item.description}` : null,
                item.roleId ? `-# Gives <@&${item.roleId}>` : null,
                item.stock != null ? `-# ${item.stock} left` : null,
              ]
                .filter(Boolean)
                .join('\n'),
            )
            .join('\n'),
        ].join('\n'),
      )
      .setFooter({ text: 'Points are earned by chatting.' });

    const menu = new StringSelectMenuBuilder()
      .setCustomId('prism:shop:buy')
      .setPlaceholder('Choose something to buy')
      .addOptions(
        items.map((item) =>
          new StringSelectMenuOptionBuilder()
            .setLabel(item.name.slice(0, 100))
            .setValue(item.id)
            .setDescription(
              `${item.cost} points${item.stock != null ? ` · ${item.stock} left` : ''}`.slice(0, 100),
            ),
        ),
      );

    await interaction.reply({
      embeds: [embed],
      components: [new ActionRowBuilder().addComponents(menu)],
      flags: MessageFlags.Ephemeral,
    });
  },
};

export const cardCommands = [theme, welcomeCard, rulesCard, scheduleCard, announceCard, shop];
export { themeSummary };

/** Components for the theme picker and the shop. */
export async function handleCardComponent(interaction, client) {
  if (interaction.customId === 'prism:theme:section' && interaction.isStringSelectMenu()) {
    const section = interaction.values[0];
    const config = client.store.getGuild(interaction.guildId);
    const { recommended, others } = await import('../services/presets.js').then((m) => m.themesForSection(section));

    // Two menus, because Discord caps one at 25 options and 38 palettes do not
    // fit. Recommended first, then everything else.
    const toOptions = (list) =>
      list.slice(0, 25).map((entry) =>
        new StringSelectMenuOptionBuilder()
          .setLabel(entry.name.slice(0, 100))
          .setValue(entry.key)
          .setDescription(`${entry.accent} · ${entry.note ?? ''}`.slice(0, 100))
          .setDefault(moduleTheme(config, section).key === entry.key),
      );

    const row = new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`prism:theme:apply:${section}`)
        .setPlaceholder(`Pick a palette for ${sectionName(section)}`)
        .addOptions(...toOptions(recommended), ...toOptions(others)),
    );

    const embed = new EmbedBuilder()
      .setColor(COLORS.prism)
      .setTitle(`${sectionName(section)} themes`)
      .setDescription(
        `Currently using **${moduleTheme(config, section).name}**.\n\nChoosing a palette here saves it immediately. To preview first, open the **Cards** page in the dashboard.`,
      );

    await interaction.update({ embeds: [embed], components: [row] });
    return true;
  }

  if (interaction.customId.startsWith('prism:theme:apply:') && interaction.isStringSelectMenu()) {
    const section = interaction.customId.split(':').at(-1);
    const key = interaction.values[0];
    const config = client.store.getGuild(interaction.guildId);

    if (!THEME_SECTIONS.some((entry) => entry.id === section)) {
      await interaction.reply({ content: 'Unknown section.', flags: MessageFlags.Ephemeral });
      return true;
    }

    config.theme = sanitizeThemeMap({ ...config.theme, [section]: key }, config.theme);
    client.store.touchGuild(interaction.guildId);

    const palette = themeByKey(key ?? DEFAULT_THEME_KEY);
    await interaction.update({
      embeds: [
        new EmbedBuilder()
          .setColor(Number.parseInt(palette.accent.replace('#', ''), 16))
          .setDescription(`${palette.badge} **${sectionName(section)}** now uses **${palette.name}**.`),
      ],
      components: [],
    });
    return true;
  }

  if (interaction.customId === 'prism:shop:buy' && interaction.isStringSelectMenu()) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const { purchaseItem } = await import('../services/shop.js');
    const result = await purchaseItem({
      client,
      guild: interaction.guild,
      member: interaction.member,
      itemId: interaction.values[0],
    });

    if (!result.ok) {
      await interaction.editReply({
        content: result.error,
        components: [
          new ActionRowBuilder().addComponents(
            new ButtonBuilder()
              .setCustomId('prism:shop:refresh')
              .setLabel('Try another item')
              .setStyle(ButtonStyle.Secondary),
          ),
        ],
      });
      return true;
    }

    await interaction.editReply({
      content: `You bought **${result.item.name}** for **${result.item.cost}** points. Balance: **${result.balance}**.${
        result.roleGranted ? ' The role has been added.' : ''
      }`,
    });
    return true;
  }

  if (interaction.customId === 'prism:shop:refresh' && interaction.isButton()) {
    // Re-run /shop into the same ephemeral message by re-rendering there.
    const config = client.store.getGuild(interaction.guildId);
    const { purchasable } = await import('../services/shop.js');
    const items = purchasable(config.shop?.items).slice(0, 25);
    const level = client.store.levelForUser(interaction.guildId, interaction.user.id);

    if (!items.length) {
      await interaction.update({ content: 'The shop has nothing for sale right now.', embeds: [], components: [] });
      return true;
    }

    const embed = new EmbedBuilder()
      .setColor(COLORS.prism)
      .setTitle('Shop')
      .setDescription(
        `${`You have **${level.points ?? 0}** points.\n\n`}${items
          .map((item) => `**${item.name}** — ${item.cost} points`)
          .join('\n')}`,
      );

    const menu = new StringSelectMenuBuilder()
      .setCustomId('prism:shop:buy')
      .setPlaceholder('Choose something to buy')
      .addOptions(
        items.map((item) =>
          new StringSelectMenuOptionBuilder()
            .setLabel(item.name.slice(0, 100))
            .setValue(item.id)
            .setDescription(`${item.cost} points`.slice(0, 100)),
        ),
      );

    await interaction.update({ embeds: [embed], components: [new ActionRowBuilder().addComponents(menu)] });
    return true;
  }

  return false;
}

export { COLORS as CARD_COLORS };
