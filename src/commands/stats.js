import {
  EmbedBuilder,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';

export default {
  data: new SlashCommandBuilder()
    .setName('stats')
    .setDescription('Moderation activity for the last 7 days')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild),

  async execute(interaction, client) {
    const guild = interaction.guild;
    const since = Date.now() - 7 * 86_400_000;
    const stats = client.store.stats(guild.id, since);
    const config = client.store.getGuild(guild.id);

    const embed = new EmbedBuilder()
      .setColor(0x5865f2)
      .setTitle(`PRISM stats · ${guild.name}`)
      .addFields(
        { name: 'Cases (7d)', value: String(stats.total), inline: true },
        { name: 'Punishments', value: String(stats.actions), inline: true },
        { name: 'Protection', value: config.enabled ? 'Enabled' : 'Disabled', inline: true },
        {
          name: 'By severity',
          value: `Critical: ${stats.bySeverity.critical}\nHigh: ${stats.bySeverity.high}\nMedium: ${stats.bySeverity.medium}\nLow: ${stats.bySeverity.low}`,
        },
        {
          name: 'Most flagged',
          value: stats.topUsers.length
            ? stats.topUsers
                .map((entry) => `<@${entry.userId}> — ${entry.count} case(s)`)
                .join('\n')
            : 'Nobody',
        },
      )
      .setTimestamp();

    await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
  },
};
