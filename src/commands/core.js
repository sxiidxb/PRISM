import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
} from 'discord.js';
import { env } from '../config.js';
import { commands } from './index.js';
import { groupCommands } from './meta.js';

const COLORS = { prism: 0x2fe06b, info: 0x5865f2 };

// Both of these come from .env so a partner running their own copy is not
// sending members to somebody else's site or support server. Empty means the
// button is left out rather than pointing nowhere.
const SUPPORT_SERVER = env.supportServerUrl;
const SITE = env.publicSiteUrl;

const row = (...buttons) => new ActionRowBuilder().addComponents(...buttons);

const linkButton = (label, url) => new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(label).setURL(url);

/** Buttons that exist, so a missing URL never produces an empty ActionRow. */
const linkRow = (...buttons) => {
  const present = buttons.filter((button) => button?.data?.url);
  return present.length ? row(...present) : null;
};

const dashboardUrl = (guildId) =>
  guildId ? `${env.dashboardBaseUrl}/dashboard/${guildId}` : `${env.dashboardBaseUrl}/dashboard`;

// ------------------------------------------------------------------- /prism

const prism = {
  data: new SlashCommandBuilder()
    .setName('prism')
    .setDescription('Open the PRISM dashboard for this server')
    .setContexts(InteractionContextType.Guild, InteractionContextType.BotDM),
  async execute(interaction) {
    const guildId = interaction.guildId;
    const url = dashboardUrl(guildId);

    const embed = new EmbedBuilder()
      .setColor(COLORS.prism)
      .setTitle('PRISM dashboard')
      .setDescription(
        guildId
          ? 'Everything for this server lives in one place: modules, automations, ModMail, website posts and the message sender.\n\nPress **Open dashboard** to sign in with Discord.'
          : 'Open the dashboard and pick a server. You can also run `/prism` inside a server to jump straight to that server.',
      );

    if (guildId) embed.setFooter({ text: `Server ${guildId}` });

    await interaction.reply({
      embeds: [embed],
      components: [
        linkRow(
          linkButton('Open dashboard', url),
          SITE ? linkButton('What PRISM does', `${SITE}/#features`) : null,
        ),
      ].filter(Boolean),
      flags: MessageFlags.Ephemeral,
    });
  },
};

// --------------------------------------------------------------- /prism-cmds

/** Render one category page: an embed plus the category picker. */
function categoryView(selectedId) {
  const groups = groupCommands(commands);
  const group = groups.find((entry) => entry.id === selectedId) ?? groups[0];

  const list = group.commands
    .map((command) => {
      const note = command.note ? ` - ${command.note}` : '';
      return `\`/${command.name}\` ${note || command.description}`;
    })
    .join('\n');

  const embed = new EmbedBuilder()
    .setColor(COLORS.prism)
    .setTitle(group.label)
    .setDescription(
      `${group.hint}\n\n${list}\n\n-# ${group.commands.length} command${
        group.commands.length === 1 ? '' : 's'
      } in this group.`,
    )
    .setFooter({ text: `${commands.length} commands loaded` });

  const menu = new StringSelectMenuBuilder()
    .setCustomId('prism:cmds:pick')
    .setPlaceholder('Choose a category')
    .addOptions(
      groups.slice(0, 25).map((entry) =>
        new StringSelectMenuOptionBuilder()
          .setLabel(entry.label.slice(0, 100))
          .setValue(entry.id)
          .setDescription(`${entry.commands.length} commands`.slice(0, 100))
          .setDefault(entry.id === group.id),
      ),
    );

  return { embed, components: [new ActionRowBuilder().addComponents(menu)] };
}

const prismCmds = {
  data: new SlashCommandBuilder()
    .setName('prism-cmds')
    .setDescription('List every PRISM command, grouped by category')
    .setContexts(InteractionContextType.Guild),
  async execute(interaction) {
    const { embed, components } = categoryView(null);
    await interaction.reply({ embeds: [embed], components, flags: MessageFlags.Ephemeral });
  },
};

// --------------------------------------------------------------- /prism-help

const HELP_PAGES = {
  overview: {
    title: 'What PRISM does',
    body:
      'PRISM watches a server for spam, scam links and rule-breaking names, and gives staff a calm place to handle ' +
      'everything else: tickets, ModMail, announcements and website posts.\n\n' +
      '**The idea:** switch on only what you need. Nothing runs until you turn it on, and nothing is announced loudly.',
  },
  setup: {
    title: 'Turn it on (about 3 minutes)',
    body:
      '1. **Open the dashboard** and sign in with Discord. You need Manage Server.\n' +
      '2. **Ask the owner to activate** this server, then wait for approval. Every server runs on a real licence.\n' +
      '3. **Pick modules** on the Modules page. Protection is on by default; community features are off.\n' +
      '4. **Set a log channel** so staff can see what happened and why.\n\n' +
      'If a page is locked, the server is simply waiting for the owner.',
  },
  commands: {
    title: 'The commands you will actually use',
    body:
      '`/prism` - dashboard link for this server\n' +
      '`/prism-cmds` - every command, grouped, with a picker\n' +
      '`/prism-help` - this guide\n' +
      '`/say` - send a message as PRISM\n' +
      '`/modmail` - open a private line to staff\n' +
      '`/setup` - first-run checklist\n' +
      '`/stats` - what PRISM has caught this week\n\n' +
      'Staff also get `/mm-reply`, `/mm-areply`, `/mm-snippet` and `/mm-close` for ModMail.',
  },
  growing: {
    title: 'Setting up and growing a server',
    body:
      '`/prism-build` - set up a server. It explains what it will ask for and what each channel is for, ' +
      'then asks how many members, what the server is for and any channels you want. It builds the roles, ' +
      'channels and permissions, and you see the plan before anything is created. Running it twice reuses ' +
      'what already exists.\n\n' +
      '`/giveaway` - a timed giveaway with a spinner wheel. You spin first, then choose whether to announce ' +
      'the winner. Both choices are final, so a decided wheel cannot be flipped back.\n\n' +
      '`/suggestion` - approve or decline a suggestion in the suggestions channel, with the vote count ' +
      'attached. Votes are a signal; a person decides.\n\n' +
      'Level roles, counting and custom commands are set up on the **Community** page of the dashboard.',
  },
};

function helpView(page) {
  const keys = Object.keys(HELP_PAGES);
  const current = HELP_PAGES[page] ? page : 'overview';
  const content = HELP_PAGES[current];

  const embed = new EmbedBuilder()
    .setColor(COLORS.prism)
    .setTitle(content.title)
    .setDescription(content.body)
    .setFooter({ text: `${keys.indexOf(current) + 1} of ${keys.length}` });

  const pageButton = (id, label) =>
    new ButtonBuilder()
      .setCustomId(`prism:help:${id}`)
      .setLabel(label)
      .setStyle(current === id ? ButtonStyle.Primary : ButtonStyle.Secondary)
      .setDisabled(current === id);

  return {
    embed,
    components: [
      row(pageButton('overview', 'Overview'), pageButton('setup', 'Quick setup'), pageButton('commands', 'Commands')),
      row(pageButton('growing', 'Build and grow')),
      linkRow(
        linkButton('Open dashboard', `${env.dashboardBaseUrl}/dashboard`),
        SUPPORT_SERVER ? linkButton('Support server', SUPPORT_SERVER) : null,
      ),
    ].filter(Boolean),
  };
}

const prismHelp = {
  data: new SlashCommandBuilder()
    .setName('prism-help')
    .setDescription('A short guide to setting up and using PRISM')
    .setContexts(InteractionContextType.Guild),
  async execute(interaction) {
    const { embed, components } = helpView('overview');
    await interaction.reply({ embeds: [embed], components, flags: MessageFlags.Ephemeral });
  },
};

// ------------------------------------------------------------- components

/**
 * Category picker for /prism-cmds and the pages for /prism-help.
 * Returns true when the interaction was ours, so the caller can stop.
 */
export async function handleCoreComponent(interaction) {
  const id = interaction.customId;
  if (!id.startsWith('prism:cmds:') && !id.startsWith('prism:help:')) return false;

  if (id === 'prism:cmds:pick' && interaction.isStringSelectMenu()) {
    const { embed, components } = categoryView(interaction.values[0]);
    await interaction.update({ embeds: [embed], components });
    return true;
  }

  if (id.startsWith('prism:help:')) {
    const page = id.split(':')[2];
    const { embed, components } = helpView(page);
    await interaction.update({ embeds: [embed], components });
    return true;
  }

  return false;
}

export const coreCommands = [prism, prismCmds, prismHelp];
