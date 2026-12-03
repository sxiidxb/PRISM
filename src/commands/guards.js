import { MessageFlags } from 'discord.js';
import { licenseState } from '../licensing.js';

/** Reply and return false when a module is switched off or the server is not active. */
export async function requireModule(interaction, client, moduleName) {
  const config = client.store.getGuild(interaction.guildId);
  if (!licenseState(config).active) {
    await interaction.reply({
      content: 'This server is not active yet. Ask the server manager to request activation in the PRISM dashboard.',
      flags: MessageFlags.Ephemeral,
    });
    return false;
  }
  if (config.modules?.[moduleName] === false) {
    await interaction.reply({
      content: `The **${moduleName}** module is turned off for this server. Enable it in the dashboard.`,
      flags: MessageFlags.Ephemeral,
    });
    return false;
  }
  return true;
}
