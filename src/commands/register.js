import { REST, Routes } from 'discord.js';
import { commands } from './index.js';

export function commandPayloads() {
  return commands.map((command) => command.data.toJSON());
}

/**
 * Registers slash commands. When GUILD_ID is set they appear instantly in that
 * server; otherwise they are published globally (Discord can take up to an hour).
 */
export async function registerCommands({ token, clientId, guildId }) {
  const rest = new REST({ version: '10' }).setToken(token);
  const body = commandPayloads();

  if (guildId) {
    await rest.put(Routes.applicationGuildCommands(clientId, guildId), { body });
    return { scope: 'guild', guildId, count: body.length };
  }

  await rest.put(Routes.applicationCommands(clientId), { body });
  return { scope: 'global', count: body.length };
}
