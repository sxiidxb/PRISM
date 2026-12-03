import { MessageFlags } from 'discord.js';
import { licenseState } from '../licensing.js';

export async function handleVerifyButton(interaction, client) {
  const guild = interaction.guild;
  if (!guild) return;

  const config = client.store.getGuild(guild.id);
  if (!licenseState(config).active) {
    await interaction.reply({
      content: 'This server is not active yet. Ask the server manager to request activation.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  const verification = config.verification;

  if (!verification.enabled || !verification.roleId) {
    await interaction.reply({
      content: 'Verification is not configured on this server.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const member = interaction.member;
  if (member.roles.cache.has(verification.roleId)) {
    await interaction.reply({ content: 'You are already verified.', flags: MessageFlags.Ephemeral });
    return;
  }

  const role = guild.roles.cache.get(verification.roleId);
  if (!role) {
    await interaction.reply({
      content: 'The verification role no longer exists. Ask an admin to update it.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  try {
    await member.roles.add(role, 'PRISM verification');
    await interaction.reply({
      content: `Verified — welcome to **${guild.name}**!`,
      flags: MessageFlags.Ephemeral,
    });
  } catch {
    await interaction.reply({
      content:
        'I could not give you the role. My role must be above the verification role in Server Settings → Roles.',
      flags: MessageFlags.Ephemeral,
    });
  }
}
