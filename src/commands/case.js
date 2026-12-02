import {
  EmbedBuilder,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { relativeTimestamp, truncate } from '../util/format.js';
import { buildCaseEmbed, COLORS } from '../moderation/enforce.js';

export default {
  data: new SlashCommandBuilder()
    .setName('case')
    .setDescription('Browse PRISM moderation cases')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((sub) =>
      sub
        .setName('list')
        .setDescription('Show recent cases')
        .addUserOption((option) => option.setName('user').setDescription('Filter by user'))
        .addIntegerOption((option) =>
          option
            .setName('limit')
            .setDescription('How many cases to show (default 10)')
            .setMinValue(1)
            .setMaxValue(25),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('view')
        .setDescription('Show one case in detail')
        .addIntegerOption((option) =>
          option.setName('id').setDescription('Case number').setRequired(true).setMinValue(1),
        ),
    ),

  async execute(interaction, client) {
    const guild = interaction.guild;
    const sub = interaction.options.getSubcommand();

    if (sub === 'view') {
      const id = interaction.options.getInteger('id', true);
      const entry = client.store.getCase(guild.id, id);
      if (!entry) {
        await interaction.reply({ content: `Case #${id} not found.`, flags: MessageFlags.Ephemeral });
        return;
      }
      await interaction.reply({
        embeds: [buildCaseEmbed(entry, { guildName: guild.name })],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const user = interaction.options.getUser('user');
    const limit = interaction.options.getInteger('limit') ?? 10;
    const cases = client.store.listCases(guild.id, { userId: user?.id, limit });

    if (!cases.length) {
      await interaction.reply({
        content: 'No cases found. PRISM starts recording as soon as it acts on a message.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const lines = cases.map((entry) => {
      const who = entry.userId ? `<@${entry.userId}>` : 'unknown';
      const action = entry.action ?? 'none';
      return `**#${entry.id}** · ${entry.severity} · ${action} · ${who} · ${relativeTimestamp(
        entry.createdAt,
      )}\n${truncate(entry.label ?? '', 90)}`;
    });

    const embed = new EmbedBuilder()
      .setColor(COLORS.medium)
      .setTitle(`Recent cases · ${guild.name}`)
      .setDescription(lines.join('\n\n'))
      .setFooter({ text: `Showing ${cases.length} case(s) · /case view id:<number> for details` });

    await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
  },
};
