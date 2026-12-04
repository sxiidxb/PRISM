import { REST, Routes } from 'discord.js';
import { assertEnv, env } from '../src/config.js';
import {
  listRegisteredCommands,
  registerCommands,
  resolveApplicationId,
} from '../src/commands/register.js';

assertEnv();

const CORE = ['prism', 'prism-cmds', 'prism-help'];

/** A problem the user can act on, as opposed to a bug in this script. */
class Explained extends Error {}

async function main() {
  // Ask Discord who this token belongs to. Registering against a stale CLIENT_ID
  // silently succeeds against the wrong application, which is why commands can be
  // "registered" and still never appear in the server.
  const rest = new REST({ version: '10' }).setToken(env.token);

  let me;
  try {
    me = await rest.get('/users/@me');
  } catch (err) {
    throw new Explained(
      `Discord rejected DISCORD_TOKEN (${err.message}).\n` +
        'Reset it in the Developer Portal and update .env. Nothing was changed.',
    );
  }

  const resolved = resolveApplicationId({ clientId: env.clientId, applicationId: me.id });

  if (resolved.mismatch) {
    console.warn(
      `CLIENT_ID in .env is ${resolved.configured}, but this token belongs to ${resolved.id}.\n` +
        'Registering against the token application, which is the one Discord shows commands for.\n' +
        'Update CLIENT_ID in .env to match, so the two do not disagree.',
    );
  }

  if (!env.guildId) {
    console.log(
      'GUILD_ID is empty, so commands are being published globally. Discord can take up to an hour\n' +
        'to show them. Set GUILD_ID while testing to have them appear instantly.',
    );
  }

  let result;
  try {
    result = await registerCommands({
      token: env.token,
      clientId: resolved.id,
      guildId: env.guildId,
    });
  } catch (err) {
    throw new Explained(
      `Registration failed: ${err.message}\n` +
        'Check that the bot was invited with the applications.commands scope.',
    );
  }

  console.log(
    result.scope === 'guild'
      ? `Registered ${result.count} commands in guild ${result.guildId}.`
      : `Registered ${result.count} commands globally (up to an hour to appear).`,
  );

  // Read back what Discord now holds. A 200 from the PUT is not proof the
  // commands are usable, so this is the line worth trusting.
  const live = await listRegisteredCommands({ token: env.token, applicationId: resolved.id }).catch(() => null);
  if (live) {
    const names = live.map((entry) => entry.name);
    const missing = CORE.filter((name) => !names.includes(name));
    console.log(`Discord now holds ${live.length} global command(s).`);
    if (missing.length) console.warn(`Not live yet: ${missing.join(', ')} — give Discord a minute.`);
  }

  if (env.guildId) {
    const inGuild = await rest
      .get(Routes.applicationGuildCommands(resolved.id, env.guildId))
      .catch(() => []);
    const names = new Set((inGuild ?? []).map((entry) => entry.name));
    const missing = CORE.filter((name) => !names.has(name));
    console.log(`Guild ${env.guildId} holds ${names.size} command(s).`);
    if (missing.length) {
      console.warn(
        `Not found in that guild: ${missing.join(', ')}.\n` +
          'Check GUILD_ID is the server the bot is actually in, then try again.',
      );
    }
  }
}

try {
  await main();
} catch (err) {
  console.error('');
  console.error(err instanceof Explained ? err.message : err);
  console.error('');
  console.error('Run npm run doctor for the full picture.');
  // Setting the code rather than calling process.exit keeps discord.js's open
  // HTTP agent from tripping a libuv assertion on Windows.
  process.exitCode = 1;
}
