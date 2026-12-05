/**
 * Doctor: answers "why is nothing happening?" without reading your secrets.
 *
 * It checks the things that actually stop a Discord bot from working, in the
 * order they break: is the process configured, does the token belong to this
 * application, are the slash commands really registered, are the privileged
 * intents on, is the bot in any server, and can anyone reach the dashboard.
 *
 * Run: npm run doctor
 *
 * Nothing here prints a token or a client secret. Only the first few characters
 * of an id are shown, and only to tell two applications apart.
 */
import { REST } from 'discord.js';
import { env } from '../src/config.js';
import { resolveApplicationId } from '../src/commands/register.js';

const results = [];
const add = (level, title, detail) => results.push({ level, title, detail });

const FAIL = 'fail';
const WARN = 'warn';
const OK = 'ok';

const short = (id) => (id ? `${String(id).slice(0, 6)}…${String(id).slice(-4)}` : '(empty)');

/** Thrown to stop the run early; the reason is already in `results`. */
class Stop extends Error {}

function report() {
  const mark = { [OK]: 'ok  ', [WARN]: 'warn', [FAIL]: 'FAIL' };
  console.log('');
  for (const entry of results) {
    console.log(`${mark[entry.level] || '    '} ${entry.title}`);
    if (entry.detail) {
      for (const line of String(entry.detail).split('\n')) console.log(`       ${line}`);
    }
  }

  const failures = results.filter((entry) => entry.level === FAIL).length;
  console.log('');
  console.log(failures ? `${failures} problem(s) found. Fix the FAIL lines first, top to bottom.` : 'No blocking problems found.');
  console.log('');

  // Set the exit code rather than calling process.exit(): discord.js keeps an
  // HTTP agent open, and forcing an exit on Windows trips a libuv assertion.
  process.exitCode = failures ? 1 : 0;
}

async function main() {
  // -------------------------------------------------------------- 1. settings

  add(
    env.token && env.clientId ? OK : FAIL,
    'Required settings',
    env.token && env.clientId
      ? `Token present, CLIENT_ID ${short(env.clientId)}.`
      : `Missing: ${[!env.token && 'DISCORD_TOKEN', !env.clientId && 'CLIENT_ID'].filter(Boolean).join(', ')}. ` +
        'Copy .env.example to .env and fill them in.',
  );

  add(
    env.ownerId ? OK : FAIL,
    'Owner id',
    env.ownerId
      ? `OWNER_DISCORD_ID ${short(env.ownerId)}. This is the only account that can activate a server.`
      : 'OWNER_DISCORD_ID is empty. No server can ever be activated, so the bot will look alive but do nothing.',
  );

  add(
    env.clientSecret ? OK : WARN,
    'Dashboard secret',
    env.clientSecret
      ? 'DISCORD_CLIENT_SECRET is set, so the dashboard can sign people in.'
      : 'DISCORD_CLIENT_SECRET is empty. The dashboard still starts and shows a setup page at ' +
        `${env.dashboardBaseUrl}/dashboard, but nobody can sign in until it is set.`,
  );

  if (!env.token || !env.clientId) throw new Stop();

  // ---------------------------------------------------------- 2. token identity

  const rest = new REST({ version: '10' }).setToken(env.token);

  let me = null;
  try {
    me = await rest.get('/users/@me');
    add(OK, 'Token', `Valid. The bot is ${me.username}#${me.discriminator ?? '0'} (${short(me.id)}).`);
  } catch (err) {
    add(FAIL, 'Token', `Discord rejected the token: ${err.message}. Reset it in the Developer Portal.`);
    throw new Stop();
  }

  const resolved = resolveApplicationId({ clientId: env.clientId, applicationId: me.id });

  if (resolved.mismatch) {
    add(
      FAIL,
      'CLIENT_ID does not match the token',
      `CLIENT_ID is ${short(resolved.configured)} but this token belongs to ${short(resolved.id)}. ` +
        'Commands registered with the wrong id never appear on this bot. Fix CLIENT_ID in .env, then run npm run deploy-commands.',
    );
  } else {
    add(OK, 'CLIENT_ID matches the token', `Application ${short(resolved.id)}.`);
  }

  // ------------------------------------------------------ 3. privileged intents

  let app = null;
  try {
    app = await rest.get('/applications/@me');
  } catch {
    // Not fatal: the remaining checks still work.
  }

  if (app) {
    const flags = Number(app.flags ?? 0);
    const messageContent = (flags & (1 << 18)) !== 0;
    const guildMembers = (flags & (1 << 15)) !== 0;

    add(
      messageContent ? OK : FAIL,
      'Message Content intent',
      messageContent
        ? 'Enabled.'
        : 'Off. PRISM cannot read message text, so CSAM/NSFW scanning, automod and XP do nothing. ' +
          'Turn it on at Developer Portal -> Bot -> Privileged Gateway Intents.',
    );
    add(
      guildMembers ? OK : FAIL,
      'Server Members intent',
      guildMembers
        ? 'Enabled.'
        : 'Off. The join gate, account-age checks and welcome messages cannot work. ' +
          'Turn it on at Developer Portal -> Bot -> Privileged Gateway Intents.',
    );

    if (app.approximate_guild_count !== null && app.approximate_guild_count !== undefined) {
      add(OK, 'Install count', `Discord says the bot is in ${app.approximate_guild_count} server(s).`);
    }
  }

  // ------------------------------------------------------- 4. slash commands

  let globalCommands = null;
  try {
    globalCommands = await rest.get('/applications/@me/commands');
  } catch (err) {
    add(FAIL, 'Global commands', `Could not read them: ${err.message}`);
  }

  if (Array.isArray(globalCommands)) {
    const names = new Set(globalCommands.map((entry) => entry.name));
    const core = ['prism', 'prism-cmds', 'prism-help', 'prism-scan'];
    const missing = core.filter((name) => !names.has(name));

    add(
      globalCommands.length ? (missing.length ? WARN : OK) : FAIL,
      'Global commands',
      globalCommands.length
        ? `${globalCommands.length} registered. ${
            missing.length ? `Missing core commands: ${missing.join(', ')}.` : 'Core commands are present.'
          }`
        : 'Zero commands are registered for this application. That is why typing /prism shows nothing. Run npm run deploy-commands.',
    );

    add(
      OK,
      'GUILD_ID',
      env.guildId
        ? `${env.guildId} — commands are being registered per-server, which appears instantly.`
        : 'Empty — commands are global, which Discord can take up to an hour to show. Set GUILD_ID to see them instantly.',
    );
  }

  // ------------------------------------------------------------- 5. servers

  try {
    const guilds = await rest.get('/users/@me/guilds');
    if (Array.isArray(guilds) && guilds.length) {
      const names = guilds.map((entry) => entry.name);
      add(
        OK,
        'Servers',
        `In ${guilds.length} server(s): ${names.slice(0, 6).join(', ')}${names.length > 6 ? ', …' : ''}.`,
      );
    } else if (Array.isArray(guilds)) {
      add(FAIL, 'Servers', 'The bot is not in any server. Use the invite link from the site or the dashboard.');
    }
  } catch {
    // This endpoint is not guaranteed for bot tokens; skip quietly.
  }

  // ----------------------------------------------------------- 6. dashboard

  if (!env.clientSecret) throw new Stop();

  const base = env.dashboardBaseUrl;

  if (!/^https:\/\//.test(base) && !/^http:\/\/(127\.0\.0\.1|localhost)/.test(base)) {
    add(
      WARN,
      'DASHBOARD_BASE_URL',
      `${base} is not HTTPS. Discord will not send the session cookie back over plain HTTP, so sign-in loops.`,
    );
  } else {
    add(OK, 'DASHBOARD_BASE_URL', base);
  }

  add(
    OK,
    'OAuth redirect to register',
    `${env.redirectUri || `${base}/callback`}\n      This exact string must be in Developer Portal -> OAuth2 -> Redirects, character for character.`,
  );

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const response = await fetch(base, { signal: controller.signal, redirect: 'manual' });
    clearTimeout(timer);
    add(response.status < 500 ? OK : FAIL, 'Dashboard reachable', `${base} answered HTTP ${response.status}.`);
  } catch (err) {
    add(
      FAIL,
      'Dashboard unreachable',
      `${base} did not answer (${err.name === 'AbortError' ? 'timed out' : err.message}). ` +
        'If this is a custom domain, check its DNS points at the host running the bot, not at a static site.',
    );
  }
}

try {
  await main();
} catch (err) {
  // Stop is expected: the useful message is already in `results`.
  if (!(err instanceof Stop)) {
    add(FAIL, 'Doctor crashed', err.message);
  }
}

report();
