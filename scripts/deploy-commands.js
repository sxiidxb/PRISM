import { assertEnv, env } from '../src/config.js';
import { registerCommands } from '../src/commands/register.js';

assertEnv();

const result = await registerCommands({
  token: env.token,
  clientId: env.clientId,
  guildId: env.guildId,
});

console.log(
  result.scope === 'guild'
    ? `Registered ${result.count} commands in guild ${result.guildId}.`
    : `Registered ${result.count} commands globally (up to an hour to appear).`,
);
