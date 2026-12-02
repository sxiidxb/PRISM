import {
  EmbedBuilder,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { scanText } from '../detection/scan.js';
import { SEVERITY_RANK } from '../detection/patterns.js';

export default {
  data: new SlashCommandBuilder()
    .setName('scan')
    .setDescription('Test how PRISM classifies a piece of text')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild)
    .addStringOption((option) =>
      option.setName('text').setDescription('Text to test').setRequired(true).setMaxLength(1500),
    ),

  async execute(interaction, client) {
    const config = client.store.getGuild(interaction.guild.id);
    const text = interaction.options.getString('text', true);
    const findings = scanText(text, { customWords: config.customWords });

    if (!findings.length) {
      await interaction.reply({
        content: '✅ Clean — no rules matched. Nothing would happen to this message.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const top = [...findings].sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity])[0];
    const action = config.actions[top.severity] ?? 'delete';

    const embed = new EmbedBuilder()
      .setColor(top.severity === 'critical' ? 0xe01e1e : top.severity === 'high' ? 0xe67e22 : 0xf1c40f)
      .setTitle(`Detection result: ${top.severity.toUpperCase()}`)
      .setDescription(`This server would apply **${action}** for the top finding.`)
      .addFields({
        name: 'Matches',
        value: findings
          .map((finding) => `• \`${finding.id}\` — ${finding.label} (${finding.severity})`)
          .join('\n'),
      })
      .setFooter({ text: 'Dry run only — no message was deleted and no one was punished.' });

    await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
  },
};
