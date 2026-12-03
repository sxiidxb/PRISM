import {
  ChannelType,
  EmbedBuilder,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { closeThread, modmailEnabled, notifyClosed, openThread } from '../services/modmail.js';

const COLORS = { prism: 0x2fe06b, bad: 0xff6b6b, info: 0x5865f2 };

const staffOnly = PermissionFlagsBits.ManageMessages;

// ------------------------------------------------------ /modmail-setup

const modmailSetup = {
  data: new SlashCommandBuilder()
    .setName('modmail-setup')
    .setDescription('Turn ModMail on for this server')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild)
    .addChannelOption((option) =>
      option
        .setName('inbox')
        .setDescription('Where staff see and answer conversations')
        .setRequired(true)
        .addChannelTypes(ChannelType.GuildText),
    )
    .addChannelOption((option) =>
      option.setName('logs').setDescription('Where closed transcripts are posted').addChannelTypes(ChannelType.GuildText),
    )
    .addRoleOption((option) => option.setName('staff_role').setDescription('Role that can read every conversation'))
    .addBooleanOption((option) =>
      option.setName('anonymous').setDescription('Hide staff names from the person (default: off)'),
    ),
  async execute(interaction, client) {
    const inbox = interaction.options.getChannel('inbox', true);
    const logs = interaction.options.getChannel('logs');
    const staffRole = interaction.options.getRole('staff_role');
    const anonymous = interaction.options.getBoolean('anonymous') ?? false;

    const config = client.store.getGuild(interaction.guildId);
    config.modmail.enabled = true;
    config.modmail.inboxChannelId = inbox.id;
    config.modmail.logChannelId = logs?.id ?? inbox.id;
    config.modmail.staffRoleId = staffRole?.id ?? null;
    config.modmail.anonymous = anonymous;
    config.modules.modmail = true;
    client.store.touchGuild(interaction.guildId);

    const embed = new EmbedBuilder()
      .setColor(COLORS.prism)
      .setTitle('ModMail is on')
      .setDescription(
        'People can now DM PRISM, run `/modmail`, or use the dashboard to reach staff privately.\n\n' +
          '**For staff** - reply by typing in a conversation channel, or use `/mm-reply`, `/mm-areply`, `/mm-snippet` and `/mm-close`.',
      )
      .addFields(
        { name: 'Inbox', value: `<#${inbox.id}>`, inline: true },
        { name: 'Transcripts', value: `<#${config.modmail.logChannelId}>`, inline: true },
        {
          name: 'Staff role',
          value: staffRole ? `<@&${staffRole.id}>` : 'Manage Messages only',
          inline: true,
        },
        { name: 'Anonymous replies', value: anonymous ? 'On' : 'Off', inline: true },
      );

    await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });

    // A short note in the inbox so staff know where they are.
    await inbox
      .send({
        embeds: [
          new EmbedBuilder()
            .setColor(COLORS.info)
            .setDescription(
              'This is the ModMail inbox. New conversations appear here as private channels. Everything is also configurable in the dashboard.',
            ),
        ],
      })
      .catch(() => {});
  },
};

// ------------------------------------------------------------- /modmail

const modmail = {
  data: new SlashCommandBuilder()
    .setName('modmail')
    .setDescription('Open a private conversation with the staff of this server')
    .setContexts(InteractionContextType.Guild)
    .addStringOption((option) =>
      option.setName('message').setDescription('Your first message (optional)').setMaxLength(1500),
    ),
  async execute(interaction, client) {
    const config = client.store.getGuild(interaction.guildId);

    if (!modmailEnabled(config)) {
      await interaction.reply({
        content: 'ModMail is not set up on this server yet.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    if (config.modmail.blockedUserIds?.includes(interaction.user.id)) {
      await interaction.reply({ content: 'You cannot use ModMail here.', flags: MessageFlags.Ephemeral });
      return;
    }

    const first = interaction.options.getString('message') ?? '';
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const opened = await openThread(client, interaction.guild, interaction.user, config, { reason: '/modmail' });
    if (!opened.thread) {
      await interaction.editReply({ content: opened.error ?? 'Could not open a conversation.' });
      return;
    }

    const dm = await interaction.user
      .send({
        content:
          (config.modmail.greeting ?? 'Thanks for reaching out. A member of staff will reply here soon.')
            .replaceAll('{server}', interaction.guild.name)
            .replaceAll('{user}', interaction.user.username) +
          (first ? `\n\n**You wrote:** ${first}` : ''),
        allowedMentions: { parse: [] },
      })
      .catch(() => null);

    if (first && opened.created) {
      const channel = interaction.guild.channels.cache.get(opened.thread.channelId);
      if (channel?.isTextBased()) {
        await channel
          .send({
            embeds: [
              new EmbedBuilder()
                .setColor(COLORS.info)
                .setAuthor({ name: interaction.user.tag })
                .setDescription(first.slice(0, 1900)),
            ],
            allowedMentions: { parse: [] },
          })
          .catch(() => {});
      }
    }

    await interaction.editReply({
      content: dm
        ? 'Opened a private conversation. Continue in your DMs with PRISM.'
        : 'I opened a conversation but could not DM you. Turn on direct messages from server members and try again.',
    });
  },
};

// --------------------------------------------------------- staff replies

async function requireThread(interaction, client) {
  const thread = client.store.findModmailByChannel(interaction.channelId);
  if (!thread) {
    await interaction.reply({
      content: 'This channel is not an open ModMail conversation.',
      flags: MessageFlags.Ephemeral,
    });
    return null;
  }
  return thread;
}

async function requireStaff(interaction, client) {
  const config = client.store.getGuild(interaction.guildId);
  const isStaff =
    interaction.member.permissions.has(staffOnly) ||
    (config.modmail.staffRoleId && interaction.member.roles.cache.has(config.modmail.staffRoleId));

  if (!isStaff) {
    await interaction.reply({
      content: 'Only staff can answer ModMail.',
      flags: MessageFlags.Ephemeral,
    });
    return null;
  }
  return config;
}

/** Shared reply path: DM the person, echo into the thread, confirm quietly. */
async function deliverReply(interaction, client, config, body, { anonymous }) {
  const thread = await requireThread(interaction, client);
  if (!thread) return;

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const user = await client.users.fetch(thread.userId).catch(() => null);
  if (!user) {
    await interaction.editReply({ content: 'That person is no longer reachable on Discord.' });
    return;
  }

  const author = anonymous ? 'Staff' : interaction.member.displayName;
  const dm = await user
    .send({
      embeds: [
        new EmbedBuilder()
          .setColor(COLORS.prism)
          .setAuthor({ name: `${author} · ${interaction.guild.name}` })
          .setDescription(body.slice(0, 4000)),
      ],
      allowedMentions: { parse: [] },
    })
    .catch(() => null);

  if (!dm) {
    await interaction.editReply({ content: 'I could not DM that person. They may have DMs closed.' });
    return;
  }

  await interaction.channel
    .send({
      embeds: [
        new EmbedBuilder()
          .setColor(COLORS.info)
          .setDescription(`**${author}** (sent to DM)\n${body.slice(0, 1800)}`),
      ],
      allowedMentions: { parse: [] },
    })
    .catch(() => {});

  client.store.touchModmail(thread.id);
  await interaction.editReply({ content: 'Reply sent.' });
}

const mmReply = {
  data: new SlashCommandBuilder()
    .setName('mm-reply')
    .setDescription('Reply to the ModMail conversation in this channel')
    .setDefaultMemberPermissions(staffOnly)
    .setContexts(InteractionContextType.Guild)
    .addStringOption((option) => option.setName('message').setDescription('What to send').setRequired(true).setMaxLength(1800)),
  async execute(interaction, client) {
    const config = await requireStaff(interaction, client);
    if (!config) return;
    await deliverReply(interaction, client, config, interaction.options.getString('message', true), {
      anonymous: Boolean(config.modmail.anonymous),
    });
  },
};

const mmAreply = {
  data: new SlashCommandBuilder()
    .setName('mm-areply')
    .setDescription('Reply to ModMail without showing your name')
    .setDefaultMemberPermissions(staffOnly)
    .setContexts(InteractionContextType.Guild)
    .addStringOption((option) => option.setName('message').setDescription('What to send').setRequired(true).setMaxLength(1800)),
  async execute(interaction, client) {
    const config = await requireStaff(interaction, client);
    if (!config) return;
    await deliverReply(interaction, client, config, interaction.options.getString('message', true), {
      anonymous: true,
    });
  },
};

const mmSnippet = {
  data: new SlashCommandBuilder()
    .setName('mm-snippet')
    .setDescription('Reply with a saved snippet')
    .setDefaultMemberPermissions(staffOnly)
    .setContexts(InteractionContextType.Guild)
    .addStringOption((option) =>
      option.setName('name').setDescription('Snippet name').setRequired(true).setMaxLength(32).setAutocomplete(true),
    ),
  async execute(interaction, client) {
    const config = await requireStaff(interaction, client);
    if (!config) return;

    const name = interaction.options.getString('name', true).toLowerCase();
    const snippet = (config.modmail.snippets ?? []).find((entry) => entry.name.toLowerCase() === name);

    if (!snippet) {
      await interaction.reply({
        content: `No snippet called \`${name}\`. Add one in the dashboard, or run \`/mm-snippet-add\` in the dashboard settings.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await deliverReply(interaction, client, config, snippet.body, {
      anonymous: Boolean(config.modmail.anonymous),
    });
  },
  async autocomplete(interaction, client) {
    const focused = interaction.options.getFocused().toLowerCase();
    const config = client.store.getGuild(interaction.guildId);
    const choices = (config.modmail.snippets ?? [])
      .filter((entry) => entry.name.toLowerCase().includes(focused))
      .slice(0, 25)
      .map((entry) => ({ name: entry.name, value: entry.name }));
    await interaction.respond(choices).catch(() => {});
  },
};

const mmAddSnippet = {
  data: new SlashCommandBuilder()
    .setName('mm-snippet-add')
    .setDescription('Save a reusable ModMail reply')
    .setDefaultMemberPermissions(staffOnly)
    .setContexts(InteractionContextType.Guild)
    .addStringOption((option) => option.setName('name').setDescription('Short name').setRequired(true).setMaxLength(32))
    .addStringOption((option) =>
      option.setName('body').setDescription('The reply text').setRequired(true).setMaxLength(1500),
    ),
  async execute(interaction, client) {
    const config = await requireStaff(interaction, client);
    if (!config) return;

    const name = interaction.options.getString('name', true).trim().slice(0, 32);
    const body = interaction.options.getString('body', true).trim().slice(0, 1500);

    config.modmail.snippets = (config.modmail.snippets ?? []).filter(
      (entry) => entry.name.toLowerCase() !== name.toLowerCase(),
    );
    if (config.modmail.snippets.length >= 50) {
      await interaction.reply({ content: '50 snippets is the limit. Remove one in the dashboard.', flags: MessageFlags.Ephemeral });
      return;
    }
    config.modmail.snippets.push({ name, body });
    client.store.touchGuild(interaction.guildId);

    await interaction.reply({ content: `Saved snippet \`${name}\`.`, flags: MessageFlags.Ephemeral });
  },
};

const mmClose = {
  data: new SlashCommandBuilder()
    .setName('mm-close')
    .setDescription('Close the ModMail conversation in this channel')
    .setDefaultMemberPermissions(staffOnly)
    .setContexts(InteractionContextType.Guild)
    .addStringOption((option) => option.setName('reason').setDescription('Shown in the transcript').setMaxLength(200)),
  async execute(interaction, client) {
    const config = await requireStaff(interaction, client);
    if (!config) return;

    const thread = await requireThread(interaction, client);
    if (!thread) return;

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    await notifyClosed(client, thread, interaction.guild);
    await closeThread(client, thread, { by: interaction.user.tag, reason: interaction.options.getString('reason') });

    // closeThread deletes the channel, so the confirmation has to go out first.
    await interaction.editReply({ content: 'Thread closed and transcript saved.' }).catch(() => {});
  },
};

export const modmailCommands = [modmail, modmailSetup, mmReply, mmAreply, mmSnippet, mmAddSnippet, mmClose];

export { COLORS as MODMAIL_COLORS };
