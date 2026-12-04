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
import { env } from '../config.js';
import { scanGuild } from '../services/scanner.js';

const COLORS = { prism: 0x2fe06b, warn: 0xffc857 };

/**
 * Read the server and propose PRISM settings from what is already there.
 *
 * Separate from `/scan`, which tests a piece of text against the detection
 * rules. This one looks at the server itself.
 */
export default {
  data: new SlashCommandBuilder()
    .setName('prism-scan')
    .setDescription('Read this server and suggest PRISM settings from what already exists')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild),

  async execute(interaction, client) {
    // Reading AutoMod rules is a network call, so acknowledge first. The scan
    // itself is bounded: every Discord call is wrapped and a failure just
    // records a warning rather than rejecting the interaction.
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const summary = await scanGuild(interaction.guild, {
      config: client.store.getGuild(interaction.guild.id),
      clientUserId: client.user?.id ?? null,
    });

    client.store.saveScan(interaction.guild.id, summary, { by: interaction.user.id });

    const embed = new EmbedBuilder()
      .setColor(summary.suggestions.length ? COLORS.prism : COLORS.warn)
      .setTitle('Server scan')
      .setDescription(
        summary.suggestions.length
          ? `Found **${summary.suggestions.length}** setting${summary.suggestions.length === 1 ? '' : 's'} PRISM can fill in. Review them on the dashboard and apply the ones you want.`
          : 'Nothing new to suggest. Either the settings are already filled in, or the channels and roles do not follow a naming pattern PRISM recognises.',
      )
      .addFields({
        name: 'What is here',
        value: [
          `${summary.counts.textChannels} text channel(s)`,
          `${summary.counts.voiceChannels} voice channel(s)`,
          `${summary.counts.categories} categor${summary.counts.categories === 1 ? 'y' : 'ies'}`,
          `${summary.counts.roles} role(s)`,
        ].join(' · '),
        inline: false,
      });

    if (summary.autoMod.supported) {
      embed.addFields({
        name: 'Discord AutoMod',
        value: summary.autoMod.rules.length
          ? `${summary.autoMod.rules.length} native rule(s) found. PRISM will not duplicate them.`
          : 'No native rules. PRISM can cover this with its own filters.',
        inline: false,
      });
    }

    const listed = summary.suggestions.slice(0, 8).map((entry) => `• ${entry.label} → ${entry.valueName}`);
    if (listed.length) {
      embed.addFields({ name: 'Suggested', value: listed.join('\n'), inline: false });
    }

    // If there is another bot here, say what PRISM can take over from it. This
    // is the moment an owner decides whether to move, so it belongs in the
    // reply rather than only on the dashboard.
    const otherBots = summary.bots ?? [];
    if (otherBots.length) {
      const plan = summary.importPlan ?? [];
      const ready = plan.filter((entry) => entry.status === 'ready').length;
      const actionable = plan.filter((entry) => entry.status === 'toggle' || entry.status === 'needs-value').length;

      embed.addFields({
        name: 'Already in this server',
        value: [
          otherBots.map((bot) => bot.label).join(', '),
          ready
            ? `${ready} of their jobs already match PRISM's settings.`
            : 'None of their jobs are set up in PRISM yet.',
          actionable ? `${actionable} can be switched on from the dashboard.` : null,
          'Their private word lists and command code cannot be read by any bot.',
        ]
          .filter(Boolean)
          .join('\n'),
        inline: false,
      });
    }

    if (summary.warnings.length) {
      embed.addFields({
        name: 'Worth checking',
        value: summary.warnings.slice(0, 3).map((line) => `• ${line}`).join('\n'),
        inline: false,
      });
    }

    // A plain explanation beats a vague one. The owner should know exactly why
    // another bot's settings cannot be copied.
    embed.setFooter({
      text: 'Scans channels, roles and Discord\'s own rules. Another bot\'s private settings stay with that bot.',
    });

    const dashboard = env.dashboardBaseUrl
      ? `${env.dashboardBaseUrl}/dashboard/${interaction.guild.id}/scan`
      : null;

    const components = dashboard
      ? [
          new ActionRowBuilder().addComponents(
            new ButtonBuilder()
              .setStyle(ButtonStyle.Link)
              .setLabel('Review on the dashboard')
              .setURL(dashboard),
          ),
        ]
      : [];

    await interaction.editReply({ embeds: [embed], components });
  },
};
