import {
  ActivityType,
  Client,
  Events,
  GatewayIntentBits,
  Partials,
} from 'discord.js';
import { describeMissing, env } from './config.js';
import { Store } from './store.js';
import { RaidTracker } from './raid.js';
import { onMessageCreate } from './handlers/messageCreate.js';
import { onMessageDelete } from './handlers/messageDelete.js';
import { onMessageUpdate } from './handlers/messageUpdate.js';
import { onGuildMemberAdd } from './handlers/guildMemberAdd.js';
import { onGuildMemberRemove } from './handlers/guildMemberRemove.js';
import { onGuildMemberUpdate } from './handlers/guildMemberUpdate.js';
import { onInteractionCreate } from './handlers/interactionCreate.js';
import { registerCommands, listRegisteredCommands, resolveApplicationId } from './commands/register.js';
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
import { keepaliveTarget, loginWithRetry, startKeepalive } from './services/keepalive.js';
import { runJoinFlow, describeJoin, shouldAnnounce, neverActivated } from './services/joinFlow.js';
import { handleTicketChannelDelete } from './services/ticketBuffer.js';
import { licenseState } from './licensing.js';
import { acquireLock, describeConflict, lockPathFor } from './services/singleInstance.js';
import { EmbedBuilder } from 'discord.js';

/**
 * A missing token no longer stops the process.
 *
 * The dashboard is most useful exactly when the bot is not connected: it is how
 * the owner activates a server, and how anyone diagnoses a bad token. Refusing to
 * start until Discord accepts the token made that page the one thing you could
 * not reach while the bot was broken. So the dashboard starts first and the
 * gateway login is attempted after it. Only the parts that truly need Discord (the
 * connection itself) are skipped when the token is absent.
 */
if (describeMissing()) {
  console.error(describeMissing());
  console.error('Add the values to .env, then restart. The dashboard starts anyway, on the address below.');
}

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
 * One instance per data directory.
 *
 * Taken before the dashboard starts, so a second copy says so on the console and
 * still serves its pages, but never opens a gateway connection. Two connections
 * would both receive every event: the same message actioned twice, one first
 * offence recorded twice, and the escalation ladder skipping a step.
 */
const instanceLock = acquireLock(lockPathFor(env.dataFile));
if (!instanceLock.ok) {
  console.error(describeConflict(instanceLock));
}
client.instanceLock = instanceLock;

// The dashboard starts before the gateway login is attempted. It only needs the
// store and the client object, not a live connection: `client.guilds` is simply
// empty until Discord answers, and every page that needs a guild already handles
// an uncached one. Starting it first is what makes `/start-prism` and the owner's
// activation panel reachable on a machine whose token is wrong or missing.
client.dashboard = startDashboard(client);

/**
 * Scan a guild shortly after PRISM joins it, and carry over what another bot was
 * already doing.
 *
 * Discord sends GuildCreate before the channel and role caches have necessarily
 * settled, so this waits briefly and re-fetches the guild. A failure is logged
 * and leaves no scan behind, which is harmless: the owner can run the scan from
 * the dashboard.
 *
 * The sync only arranges settings. A new server is inactive until the owner
 * approves it, so none of this can act on a member before then.
 */
async function runInitialScan(client, guild, { fresh: isFreshJoin = true } = {}) {
  await new Promise((resolve) => setTimeout(resolve, 2_000));

  // The guild may have been left again in the meantime.
  if (!client.guilds.cache.has(guild.id)) return;

  const fresh = await client.guilds.fetch(guild.id).catch(() => guild);

  const report = await runJoinFlow({
    store: client.store,
    guild: fresh,
    clientUserId: client.user?.id ?? null,
    ownerId: env.ownerId,
    isFreshJoin,
  });

  if (report.activated) {
    log(`Guild ${guild.id} belongs to the bot owner, so it is active immediately.`);
  }

  log(`Guild ${guild.id}: ${describeJoin(report)}`);
  if (report.error) error(`Automatic sync failed for guild ${guild.id}`, report.error);

  // "Prism bot is installed", but only on a real join. A restart is not an
  // install, and a bot that announces itself on every deploy is a bot people
  // mute. Sent after the scan so the server is already set up when it appears.
  if (isFreshJoin) {
    const { postInstalledNotice } = await import('./services/installedNotice.js');
    const notice = await postInstalledNotice({
      guild: fresh,
      me: fresh.members?.me ?? null,
      dashboardUrl: env.dashboardBaseUrl || null,
    });
    log(
      notice.posted
        ? `Posted the install notice in #${notice.channelName} of guild ${guild.id}.`
        : `Install notice not posted for guild ${guild.id}: ${notice.reason}`,
    );
  }

  if (shouldAnnounce(report, { ownerId: env.ownerId, guildOwnerId: fresh.ownerId })) {
    await announceSync(client, fresh, report.sync).catch((err) => error('Sync notice failed', err));
  }
}

/**
 * One short DM to the server owner after a real migration.
 *
 * A DM is used rather than a channel message because a brand-new server has no
 * obvious place to post, and posting into #general uninvited is the sort of thing
 * that gets a bot kicked. The caller decides whether to send this at all; see
 * `shouldAnnounce`.
 */
async function announceSync(client, guild, sync) {
  if (!sync) return;

  const lines = [];
  if (sync.bots.length) lines.push(`Moving over from: ${sync.bots.join(', ')}.`);
  if (sync.applied.length) lines.push(`Filled in ${sync.applied.length} setting(s), such as the log channel and staff role.`);
  const switched = sync.toggles.filter((entry) => entry.changed);
  if (switched.length) lines.push(`Switched on: ${switched.map((entry) => entry.key).join(', ')}.`);
  if (sync.skipped.length) lines.push(`${sync.skipped.length} guess(es) need your decision; they are on the scan page.`);

  lines.push('');
  lines.push('Nothing acts on your members yet. Open the dashboard and approve the server to switch it on.');
  lines.push(`${env.dashboardBaseUrl}/dashboard/${guild.id}`);

  const embed = new EmbedBuilder()
    .setColor(0x2fe06b)
    .setTitle('PRISM is set up, waiting for you')
    .setDescription(lines.join('\n'));

  // Who added the bot is not recorded, so the server owner is the reliable
  // recipient. Ask the guild so we do not depend on the cache being warm.
  const owner = await guild.fetchOwner().catch(() => null);
  if (owner) await owner.send({ embeds: [embed] }).catch(() => {});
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

  // The owner id now has a default, so this only fires on a deliberately emptied
  // value. Say it plainly, once, because an ownerless bot replies but never acts.
  if (!env.ownerId) {
    warn(
      'OWNER_DISCORD_ID is empty. Nobody can activate a server, so PRISM will reply to commands but ' +
        'never act on messages. Set it to your own Discord user id in .env.',
    );
  }

  ready.user.setActivity('for CSAM & NSFW spam', { type: ActivityType.Watching });

  // Register against the application the token belongs to, not the id typed into
  // .env. A stale CLIENT_ID registers commands on a different app: Discord
  // answers 200 and the commands never appear here.
  const resolved = resolveApplicationId({
    clientId: env.clientId,
    applicationId: ready.application?.id,
    userId: ready.user.id,
  });

  if (resolved.mismatch) {
    warn(
      `CLIENT_ID in .env is ${resolved.configured} but this token belongs to application ${resolved.id}. ` +
        'Registering against the token application, which is the one Discord shows commands for.',
    );
  }

  try {
    const result = await registerCommands({
      token: env.token,
      clientId: resolved.id,
      guildId: env.guildId,
    });
    log(
      result.scope === 'guild'
        ? `Registered ${result.count} commands in guild ${result.guildId}.`
        : `Registered ${result.count} commands globally (Discord may take up to an hour to show them).`,
    );

    // Read back what Discord now holds. If the list is empty or short, saying so
    // here is far cheaper than the owner opening Discord and guessing.
    const live = await listRegisteredCommands({ token: env.token, applicationId: resolved.id }).catch(() => null);
    if (live) {
      const names = new Set(live.map((entry) => entry.name));
      const missing = ['prism', 'prism-cmds', 'prism-help'].filter((name) => !names.has(name));
      if (!live.length) {
        warn('Discord reports zero global commands for this application after registering. Check that the bot was invited with the applications.commands scope.');
      } else if (missing.length) {
        warn(`These core commands are not live yet: ${missing.join(', ')}. Discord can take up to an hour for global commands.`);
      } else {
        log(`Discord confirms ${live.length} global command(s), including /prism.`);
      }
    }
  } catch (err) {
    error(
      'Could not register slash commands. Check CLIENT_ID and that the bot was invited with applications.commands.',
      err.message,
    );
  }

  // A host that sleeps the process when idle makes the bot look offline. Pinging
  // our own public health endpoint is enough traffic to stop that. It is skipped
  // when only a local address is known, because nothing outside could reach it.
  const keepalive = keepaliveTarget({
    dashboardBaseUrl: env.dashboardBaseUrl,
    publicSiteUrl: env.publicSiteUrl,
  });
  if (keepalive.url) {
    client.stopKeepalive = startKeepalive({ url: keepalive.url });
    log(`Keepalive: pinging ${keepalive.url} every 4 minutes so the host does not idle-stop.`);
  } else {
    warn(`Keepalive is off: ${keepalive.reason}. If your host sleeps idle services, the bot will go offline.`);
  }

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

  // A server added before OWNER_DISCORD_ID was set, or before owner installs were
  // handled at all, is sitting inactive and will never see another join event.
  // Sweep once at startup so those become usable. Each pass is cheap: it only
  // touches servers that have no licence record and whose owner is the operator.
  // Deliberately not awaited, so a slow scan cannot delay the bot coming online.
  for (const guild of ready.guilds.cache.values()) {
    const config = client.store.getGuild(guild.id);
    if (licenseState(config).active) continue;
    if (!neverActivated(config)) continue;
    if (guild.ownerId !== env.ownerId) continue;

    runInitialScan(client, guild, { fresh: false }).catch((err) =>
      error(`Startup activation failed for guild ${guild.id}`, err),
    );
  }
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
client.on(Events.ChannelDelete, (channel) => {
  // A ticket channel deleted without pressing Close still gets a transcript, from
  // the buffer kept as the conversation happened.
  handleTicketChannelDelete(client, channel).catch((err) => error('Deleted-ticket transcript failed', err));
});

client.on(Events.GuildCreate, (guild) => {
  // GuildCreate fires on every restart for every server the bot is already in,
  // not only when it is newly added. Running the full join scan each time would
  // re-scan (and potentially re-arrange) servers on every deploy. A real join is
  // recognised by a recent joinedAt.
  const joinedRecently = guild.joinedAt ? Date.now() - guild.joinedAt.getTime() < 10 * 60_000 : false;

  runInitialScan(client, guild, { fresh: joinedRecently }).catch((err) =>
    error(`Initial scan failed for guild ${guild.id}`, err),
  );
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

// A crash skips `shutdown`, so the lock is released here too. Without this the
// next start would wait for the heartbeat to go stale before it could connect.
process.on('exit', () => {
  try {
    client.instanceLock?.release?.();
  } catch {
    // Nothing useful can be done while exiting.
  }
});

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  log(`${signal} received, saving data and shutting down.`);
  client.stopKeepalive?.();
  client.raid?.stop();
  client.dashboard?.close?.();
  client.instanceLock?.release?.();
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

/**
 * Login failures split in two. A rejected token or a disabled intent will be
 * rejected identically on every attempt, and retrying only hides the message the
 * owner needs to see; a network or DNS failure during boot is worth waiting out.
 * The retry exists so a host that does not restart the process is not left with a
 * bot that never came online.
 */
const fatalLogin = (message) =>
  /invalid token|tokeninvalid|disallowed intents|unauthorized|401/i.test(String(message ?? ''));

/**
 * Connect to Discord, or explain why not without exiting.
 *
 * The process must survive a failed login now: the dashboard is running and is the
 * place the owner reads the error and fixes the token. Exiting here would take the
 * dashboard down with the connection, leaving nothing to click.
 */
async function connect() {
  // A second instance keeps its dashboard up but does not log in. Connecting twice
  // is the one thing that would make moderation act twice on a single message.
  if (client.instanceLock && !client.instanceLock.ok) {
    warn('Not connecting to Discord: another PRISM is already running in this folder.');
    return;
  }

  if (!env.token) {
    warn('PRISM is not connected to Discord. Add DISCORD_TOKEN to .env and restart to bring it online.');
    return;
  }

  try {
    await loginWithRetry(() => client.login(env.token), {
      shouldRetry: (err) => !fatalLogin(err?.message),
      onRetry: (waitMs, err) =>
        warn(`Login attempt failed (${err.message}); retrying in ${Math.round(waitMs / 1000)}s.`),
    });
  } catch (err) {
    error('Login failed:', err.message);
    if (/disallowed intents/i.test(err.message)) {
      error(
        'Enable "Message Content" and "Server Members" under Bot -> Privileged Gateway Intents in the Developer Portal.',
      );
    } else if (fatalLogin(err.message)) {
      error(
        'The token was rejected. Fix DISCORD_TOKEN in .env and restart. The dashboard stays up so you can still reach the owner panel.',
      );
    } else {
      error('The dashboard is still running. Fix the connection problem and restart to bring the bot online.');
    }
  }
}

connect();
