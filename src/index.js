import {
  ActivityType,
  Client,
  Events,
  GatewayIntentBits,
  Partials,
} from 'discord.js';
import { assertEnv, env } from './config.js';
import { Store } from './store.js';
import { RaidTracker } from './raid.js';
import { onMessageCreate } from './handlers/messageCreate.js';
import { onMessageDelete } from './handlers/messageDelete.js';
import { onMessageUpdate } from './handlers/messageUpdate.js';
import { onGuildMemberAdd } from './handlers/guildMemberAdd.js';
import { onGuildMemberRemove } from './handlers/guildMemberRemove.js';
import { onGuildMemberUpdate } from './handlers/guildMemberUpdate.js';
import { onInteractionCreate } from './handlers/interactionCreate.js';
import { registerCommands } from './commands/register.js';
import { startDashboard } from './dashboard/server.js';
import { error, log, warn } from './util/log.js';
import {
  handleStarboard,
  handleVoiceJoin,
  startBumpReminder,
  tickVoiceXp,
} from './automation/message.js';
import { startFeedPoller, startPurgeWorker } from './services/feedPoller.js';
import { startScheduler } from './services/scheduler.js';
import { scanGuild } from './services/scanner.js';

assertEnv();

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
  partials: [Partials.Channel, Partials.Message, Partials.GuildMember],
});

try {
  client.store = await new Store(env.dataFile, { databaseUrl: env.databaseUrl }).loadAsync();
} catch (err) {
  // The store refuses to start when a configured database is unreachable,
  // because starting empty would let the first save overwrite real data.
  error('Could not open saved state, so PRISM cannot start.', err.message);
  process.exit(1);
}
client.raid = new RaidTracker();

/**
 * Scan a guild shortly after PRISM joins it.
 *
 * Discord sends GuildCreate before the channel and role caches have necessarily
 * settled, so this waits briefly and re-fetches the guild. A failure is logged
 * and leaves no scan behind, which is harmless: the owner can run the scan from
 * the dashboard.
 */
async function runInitialScan(client, guild) {
  await new Promise((resolve) => setTimeout(resolve, 2_000));

  // The guild may have been left again in the meantime.
  if (!client.guilds.cache.has(guild.id)) return;

  const fresh = await client.guilds.fetch(guild.id).catch(() => guild);
  const summary = await scanGuild(fresh, {
    config: client.store.getGuild(guild.id),
    clientUserId: client.user?.id ?? null,
  });

  client.store.saveScan(guild.id, summary, { by: 'system' });
  log(
    `Scanned new guild ${guild.id}: ${summary.counts.textChannels} text, ` +
      `${summary.counts.roles} roles, ${summary.suggestions.length} suggestion(s).`,
  );
}

client.once(Events.ClientReady, async (ready) => {
  log(`Logged in as ${ready.user.tag} — serving ${ready.guilds.cache.size} guild(s).`);
  log(`State: ${client.store.backend.describe()}`);

  if (!client.options.intents.has(GatewayIntentBits.MessageContent)) {
    warn(
      'The Message Content intent is not enabled. PRISM cannot read messages or detect anything. ' +
        'Enable it at https://discord.com/developers/applications -> Bot -> Privileged Gateway Intents.',
    );
  }
  if (!client.options.intents.has(GatewayIntentBits.GuildMembers)) {
    warn('The Server Members intent is not enabled; the join gate and account-age checks will not work.');
  }

  ready.user.setActivity('for CSAM & NSFW spam', { type: ActivityType.Watching });

  try {
    const result = await registerCommands({
      token: env.token,
      clientId: env.clientId || ready.user.id,
      guildId: env.guildId,
    });
    log(
      result.scope === 'guild'
        ? `Registered ${result.count} commands in guild ${result.guildId}.`
        : `Registered ${result.count} commands globally (Discord may take up to an hour to show them).`,
    );
  } catch (err) {
    error(
      'Could not register slash commands. Check CLIENT_ID and that the bot was invited with applications.commands.',
      err.message,
    );
  }

  client.dashboard = startDashboard(client);

  // Print the two addresses that must match Discord's developer portal. A
  // mismatch here is the cause of almost every "sign-in is broken" report, and
  // an exact string is far easier to compare than a guess.
  if (env.clientSecret) {
    const { redirectUri } = await import('./dashboard/auth.js');
    const { safeInviteUrl } = await import('./invite.js');
    log(`Dashboard base URL: ${env.dashboardBaseUrl}`);
    log(`OAuth redirect URL must be exactly: ${redirectUri()}`);
    log(`Bot invite: ${safeInviteUrl() ?? '(CLIENT_ID missing)'}`);
  }

  // Background jobs. Each returns a stop function.
  client.jobs = [
    startFeedPoller(client),
    startPurgeWorker(client),
    startBumpReminder(client)?.stop,
    startScheduler(client),
  ].filter(Boolean);
  client.voiceXp = tickVoiceXp(client);
});

client.on(Events.MessageCreate, (message) => {
  onMessageCreate(client, message).catch((err) => error('Message handler failed', err));
});
client.on(Events.MessageDelete, (message) => {
  onMessageDelete(client, message).catch((err) => error('Delete logger failed', err));
});
client.on(Events.MessageUpdate, (oldMessage, newMessage) => {
  onMessageUpdate(client, oldMessage, newMessage).catch((err) => error('Edit logger failed', err));
});
client.on(Events.GuildMemberAdd, (member) => {
  onGuildMemberAdd(client, member).catch((err) => error('Join handler failed', err));
});
client.on(Events.GuildMemberRemove, (member) => {
  onGuildMemberRemove(client, member).catch((err) => error('Leave handler failed', err));
});
client.on(Events.GuildMemberUpdate, (oldMember, newMember) => {
  onGuildMemberUpdate(client, oldMember, newMember).catch((err) => error('Nickname check failed', err));
});
client.on(Events.InteractionCreate, (interaction) => {
  onInteractionCreate(client, interaction).catch((err) => error('Interaction handler failed', err));
});
client.on(Events.VoiceStateUpdate, (oldState, newState) => {
  handleVoiceJoin(client, oldState, newState).catch((err) => error('Voice automation failed', err));
});
client.on(Events.MessageReactionAdd, (reaction, user) => {
  // A partial reaction has no message body yet, so wait for the fetch before
  // reading its content. Without this, a starboard reaction on an uncached
  // message silently throws.
  const run = async () => {
    if (reaction.partial) {
      const fetched = await reaction.fetch().catch(() => null);
      if (!fetched) return;
    }
    if (user.bot) return;
    const guild = reaction.message.guild;
    if (!guild) return;
    const config = client.store.getGuild(guild.id);
    await handleStarboard(client, reaction, user, config);
  };

  run().catch((err) => error('Starboard failed', err));
});
client.on(Events.GuildCreate, (guild) => {
  // A new server is scanned once, so its dashboard already has suggestions the
  // first time an owner opens it. It runs in the background: joining must never
  // be blocked or fail because a scan hit a permission wall.
  runInitialScan(client, guild).catch((err) => error(`Initial scan failed for guild ${guild.id}`, err));
});

client.on(Events.GuildDelete, (guild) => {
  // Discord only emits this when the bot is actually removed or the server is
  // deleted; a temporary outage fires GuildUnavailable instead. So we delete
  // everything held for that server, which is what the privacy policy promises.
  try {
    const result = client.store.purgeGuild(guild.id);
    log(
      `Removed from guild ${guild.id}: purged ${result.cases} case(s) and ${result.requests} request(s).`,
    );
  } catch (err) {
    error(`Could not purge data for guild ${guild.id}`, err);
  }
});

client.on(Events.Error, (err) => error('Discord client error', err));
client.on(Events.Warn, (message) => warn(message));

process.on('unhandledRejection', (reason) => error('Unhandled rejection', reason));
process.on('uncaughtException', (err) => error('Uncaught exception', err));

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  log(`${signal} received, saving data and shutting down.`);
  client.raid?.stop();
  client.dashboard?.close?.();
  for (const stop of client.jobs ?? []) {
    try {
      stop?.();
    } catch {
      // A timer that already fired is fine to skip.
    }
  }
  clearInterval(client.voiceXp);
  try {
    await client.store.close();
  } catch (err) {
    error('Failed to save data during shutdown', err.message);
  }
  await client.destroy().catch(() => {});
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

client.login(env.token).catch((err) => {
  error('Login failed:', err.message);
  if (/disallowed intents/i.test(err.message)) {
    error(
      'Enable "Message Content" and "Server Members" under Bot -> Privileged Gateway Intents in the Developer Portal.',
    );
  }
  process.exit(1);
});
