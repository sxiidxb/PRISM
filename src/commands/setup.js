import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { configEmbed } from './summary.js';
import { env } from '../config.js';
import { licenseState } from '../licensing.js';

const PRESETS = {
  strict: {
    actions: { critical: 'ban', high: 'ban', medium: 'kick', low: 'timeout' },
    timeoutMinutes: { critical: 0, high: 1440, medium: 0, low: 60 },
  },
  balanced: {},
  lenient: {
    actions: { critical: 'ban', high: 'timeout', medium: 'delete', low: 'delete' },
    timeoutMinutes: { critical: 0, high: 1440, medium: 60, low: 10 },
  },
};

function applyPreset(config, presetName) {
  const preset = PRESETS[presetName] ?? {};
  if (preset.actions) config.actions = { ...config.actions, ...preset.actions };
  if (preset.timeoutMinutes) {
    config.timeoutMinutes = { ...config.timeoutMinutes, ...preset.timeoutMinutes };
  }
}

export default {
  data: new SlashCommandBuilder()
    .setName('setup')
    .setDescription('Turn on PRISM protection and pick an enforcement preset')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild)
    .addChannelOption((option) =>
      option
        .setName('log_channel')
        .setDescription('Where case logs go (a private #prism-logs is created if left empty)')
        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
    )
    .addStringOption((option) =>
      option
        .setName('preset')
        .setDescription('How hard should PRISM hit?')
        .addChoices(
          { name: 'Balanced — ban CSAM/NSFW, timeout lesser spam (recommended)', value: 'balanced' },
          { name: 'Strict — ban CSAM/NSFW, kick medium spam', value: 'strict' },
          { name: 'Lenient — ban CSAM, timeout NSFW, delete the rest', value: 'lenient' },
        ),
    )
    .addBooleanOption((option) =>
      option.setName('enable').setDescription('Enable protection now (default: yes)'),
    ),

  async execute(interaction, client) {
    const guild = interaction.guild;
    const config = client.store.getGuild(guild.id);
    const license = licenseState(config);

    // Until the owner switches the server on, /setup only explains how to ask.
    // It deliberately does not list features or change any setting.
    if (!license.active) {
      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setStyle(ButtonStyle.Link)
          .setURL(`${env.dashboardBaseUrl}/g/${guild.id}/activation`)
          .setLabel('Request activation'),
      );
      await interaction.reply({
        embeds: [
          new EmbedBuilder()
            .setColor(0xffb86b)
            .setTitle('PRISM is waiting for the owner')
            .setDescription(
              'This server has not been switched on yet, so nothing has been changed.\n\n' +
                'Press the button to open the dashboard and send an activation request. Once the owner approves it, run `/setup` again.',
            ),
        ],
        components: [row],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    let logChannel = interaction.options.getChannel('log_channel');
    let createdLog = false;

    if (!logChannel) {
      const me = guild.members.me;
      if (me?.permissions.has(PermissionFlagsBits.ManageChannels)) {
        logChannel = await guild.channels
          .create({
            name: 'prism-logs',
            type: ChannelType.GuildText,
            reason: 'PRISM setup: moderation log channel',
            permissionOverwrites: [
              {
                id: guild.roles.everyone.id,
                deny: [PermissionFlagsBits.ViewChannel],
              },
              {
                id: me.id,
                allow: [
                  PermissionFlagsBits.ViewChannel,
                  PermissionFlagsBits.SendMessages,
                  PermissionFlagsBits.EmbedLinks,
                ],
              },
            ],
          })
          .catch(() => null);
        createdLog = Boolean(logChannel);
      }
    }

    if (logChannel) config.logChannelId = logChannel.id;

    const preset = interaction.options.getString('preset') ?? 'balanced';
    applyPreset(config, preset);

    config.enabled = interaction.options.getBoolean('enable') ?? true;
    client.store.touchGuild(guild.id);

    const permissions = guild.members.me?.permissions;
    const missing = [];
    if (!permissions?.has(PermissionFlagsBits.BanMembers)) missing.push('Ban Members');
    if (!permissions?.has(PermissionFlagsBits.KickMembers)) missing.push('Kick Members');
    if (!permissions?.has(PermissionFlagsBits.ModerateMembers)) missing.push('Timeout Members');
    if (!permissions?.has(PermissionFlagsBits.ManageMessages)) missing.push('Manage Messages');

    const embed = new EmbedBuilder()
      .setColor(0x2ecc71)
      .setTitle('PRISM is set up')
      .setDescription(
        [
          createdLog ? `Created ${logChannel} for case logs.` : null,
          `Preset: **${preset}** · protection **${config.enabled ? 'on' : 'off'}**.`,
          '',
          '**What happens now**',
          '• Messages are scanned for CSAM codewords, explicit NSFW and spam.',
          '• Hits are deleted and punished using the ladder below.',
          '• Every case is posted to your log channel with the evidence text.',
          '• New accounts are screened by the username shield before they can post.',
          '',
          '**Finish these two steps**',
          '1. In the Developer Portal, enable **Message Content** and **Server Members** intents.',
          '2. Run `/scan text:"cheese pizza"` to confirm detection is live.',
          '',
          'Set up welcome messages, verification and event logs in the dashboard — run `/help` for the link.',
        ]
          .filter(Boolean)
          .join('\n'),
      )
      .setFooter({ text: 'Run /config view any time to review or change these settings.' });

    const activation = licenseState(client.store.getGuild(guild.id));
    embed.addFields({
      name: 'Activation',
      value: activation.active
        ? `✅ Active${activation.expiresAt ? ` until <t:${Math.floor(activation.expiresAt / 1000)}:d>` : ' (no end date)'}`
        : '⚠️ Not active — ask the owner to switch this server on.',
    });
    embed.addFields({
      name: 'Dashboard',
      value: `${env.dashboardBaseUrl}/g/${guild.id}`,
    });

    if (missing.length) {
      embed.addFields({
        name: '⚠️ Missing bot permissions',
        value: `Grant these in Server Settings → Roles: ${missing.join(', ')}`,
      });
    }

    await interaction.reply({ embeds: [embed, configEmbed(guild, config)], flags: MessageFlags.Ephemeral });
  },
};
