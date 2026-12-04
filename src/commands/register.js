import { REST, Routes } from 'discord.js';
import { commands } from './index.js';

export function commandPayloads() {
  return commands.map((command) => command.data.toJSON());
}

/**
 * Which application id the commands must be registered against.
 *
 * The token decides this, not `.env`. A `CLIENT_ID` that points at a different
 * application still accepts the registration call and returns 200, but the
 * commands then belong to that other app and never appear on this bot. That is
 * the most common reason a bot is in a server with no commands, so the token's
 * own application id wins and the mismatch is reported.
 */
export function resolveApplicationId({ clientId, applicationId, userId }) {
  const fromToken = String(applicationId ?? userId ?? '').trim();
  const configured = String(clientId ?? '').trim();
  const tokenLooksValid = /^\d{17,20}$/.test(fromToken);

  return {
    id: tokenLooksValid ? fromToken : configured,
    mismatch: Boolean(tokenLooksValid && configured && configured !== fromToken),
    configured,
  };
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
    return { scope: 'guild', guildId, count: body.length, applicationId: clientId };
  }

  await rest.put(Routes.applicationCommands(clientId), { body });
  return { scope: 'global', count: body.length, applicationId: clientId };
}

/**
 * Read back what Discord actually holds for this application.
 *
 * A successful PUT is not proof the commands are usable: the app id can be
 * wrong, or another deployment can overwrite the list moments later. Fetching
 * after registering turns "they are not showing" into a log line that says why.
 */
export async function listRegisteredCommands({ token, applicationId }) {
  const rest = new REST({ version: '10' }).setToken(token);
  const list = await rest.get(Routes.applicationCommands(applicationId));
  return Array.isArray(list) ? list : [];
}
