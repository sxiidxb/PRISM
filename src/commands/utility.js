import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import { accountAgeDays, discordTimestamp, truncate } from '../util/format.js';
import { env } from '../config.js';
import { licenseState } from '../licensing.js';

const COLORS = { prism: 0x22c55e, info: 0x5865f2 };

const ping = {
  data: new SlashCommandBuilder()
    .setName('ping')
    .setDescription('Check that PRISM is awake')
    .setContexts(InteractionContextType.Guild),
  async execute(interaction) {
    const start = Date.now();
    await interaction.reply({ content: 'Pinging…', flags: MessageFlags.Ephemeral });
    await interaction.editReply({
      content: `🏓 Pong — roundtrip ${Date.now() - start}ms · gateway ${Math.round(
        interaction.client.ws.ping,
      )}ms`,
    });
  },
};

const userinfo = {
  data: new SlashCommandBuilder()
    .setName('userinfo')
    .setDescription('Show information about a member')
    .setContexts(InteractionContextType.Guild)
    .addUserOption((option) => option.setName('user').setDescription('Member to inspect')),
  async execute(interaction) {
    const user = interaction.options.getUser('user') ?? interaction.user;
    const member =
      interaction.options.getMember('user') ??
      (await interaction.guild.members.fetch(user.id).catch(() => null));

    const embed = new EmbedBuilder()
      .setColor(COLORS.info)
      .setTitle(user.tag)
      .setThumbnail(user.displayAvatarURL({ size: 256 }))
      .addFields(
        { name: 'ID', value: `\`${user.id}\``, inline: true },
        { name: 'Bot', value: user.bot ? 'Yes' : 'No', inline: true },
        { name: 'Account created', value: discordTimestamp(user.createdTimestamp), inline: true },
      );

    if (member) {
      embed.addFields(
        { name: 'Joined', value: discordTimestamp(member.joinedTimestamp), inline: true },
        {
          name: 'Account age',
          value: `${Math.floor(accountAgeDays(user.createdTimestamp))} days`,
          inline: true,
        },
        {
          name: `Roles (${member.roles.cache.size - 1})`,
          value: truncate(
            member.roles.cache
              .filter((role) => role.id !== interaction.guild.id)
              .map((role) => `<@&${role.id}>`)
              .join(' '),
            900,
          ) || 'None',
        },
      );
    }

    await interaction.reply({ embeds: [embed] });
  },
};

const serverinfo = {
  data: new SlashCommandBuilder()
    .setName('serverinfo')
    .setDescription('Show information about this server')
    .setContexts(InteractionContextType.Guild),
  async execute(interaction) {
    const guild = interaction.guild;
    await guild.fetch().catch(() => {});
    const owner = await guild.fetchOwner().catch(() => null);

    const embed = new EmbedBuilder()
      .setColor(COLORS.prism)
      .setTitle(guild.name)
      .setThumbnail(guild.iconURL({ size: 256 }))
      .addFields(
        { name: 'ID', value: `\`${guild.id}\``, inline: true },
        { name: 'Owner', value: owner ? `<@${owner.id}>` : 'Unknown', inline: true },
        { name: 'Created', value: discordTimestamp(guild.createdTimestamp), inline: true },
        { name: 'Members', value: String(guild.memberCount), inline: true },
        { name: 'Channels', value: String(guild.channels.cache.size), inline: true },
        { name: 'Roles', value: String(guild.roles.cache.size), inline: true },
        { name: 'Boosts', value: `${guild.premiumSubscriptionCount ?? 0} (level ${guild.premiumTier})`, inline: true },
        { name: 'Verification level', value: String(guild.verificationLevel), inline: true },
      )
      .setTimestamp();

    await interaction.reply({ embeds: [embed] });
  },
};

const avatar = {
  data: new SlashCommandBuilder()
    .setName('avatar')
    .setDescription('Show a member’s avatar')
    .setContexts(InteractionContextType.Guild)
    .addUserOption((option) => option.setName('user').setDescription('Member')),
  async execute(interaction) {
    const user = interaction.options.getUser('user') ?? interaction.user;
    const embed = new EmbedBuilder()
      .setColor(COLORS.info)
      .setTitle(`${user.username}’s avatar`)
      .setImage(user.displayAvatarURL({ size: 1024 }));
    await interaction.reply({ embeds: [embed] });
  },
};

const help = {
  data: new SlashCommandBuilder()
    .setName('help')
    .setDescription('What PRISM can do and how to open the dashboard')
    .setContexts(InteractionContextType.Guild),
  async execute(interaction, client) {
    const guildId = interaction.guildId;
    const dashboard = env.clientSecret
      ? `${env.dashboardBaseUrl}/g/${guildId}/activation`
      : 'Dashboard is disabled. Ask the owner in the support server.';

    // An inactive server gets directions, not a feature list. This keeps the
    // bot from being used to browse what it does before the owner approves it.
    const config = guildId ? client?.store?.getGuild(guildId) : null;
    if (config && !licenseState(config).active) {
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setStyle(ButtonStyle.Link)
          .setURL(`${env.dashboardBaseUrl}/g/${guildId}/activation`)
          .setLabel('Request activation'),
      );
      await interaction.reply({
        embeds: [
          new EmbedBuilder()
            .setColor(0xffb86b)
            .setTitle('PRISM is waiting for the owner')
            .setDescription(
              'This server has not been switched on yet. Send an activation request from the dashboard and the owner will review it.',
            ),
        ],
        components: [row],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const embed = new EmbedBuilder()
      .setColor(COLORS.prism)
      .setTitle('PRISM')
      .setDescription('An all-in-one moderation bot that scans for violations with quiet, focused precision.')
      .addFields(
        {
          name: '🛡 Protection',
          value:
            '`/setup` · `/config` · `/scan` · `/case` · `/stats`\nCSAM codewords, NSFW spam, raid behaviour, custom words.',
        },
        {
          name: '🔒 Username shield',
          value: 'Blocks advertising/NSFW account names at join, and screens nickname changes.',
        },
        {
          name: '👋 Community',
          value: 'Welcome/goodbye, auto-roles, button verification, auto-responders — all set in the dashboard.',
        },
        {
          name: '🔧 Tools',
          value: '`/purge` · `/slowmode` · `/poll` · `/announce` · `/userinfo` · `/serverinfo` · `/avatar` · `/ping`',
        },
        { name: '🖥 Dashboard', value: dashboard },
      )
      .setFooter({ text: 'Slash commands and dashboard settings are per server.' });

    await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
  },
};

export const utilityCommands = [ping, userinfo, serverinfo, avatar, help];
