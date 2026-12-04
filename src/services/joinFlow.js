/**
 * What happens when PRISM is added to a server.
 *
 * Pulled out of `index.js` so it can be tested without a live Discord client.
 * The order matters and is the whole point:
 *
 *   1. the operator's own server is switched on immediately (nobody should have
 *      to approve themselves)
 *   2. the server is scanned, so the dashboard opens with real content
 *   3. if another bot is already here, its safe half is carried across
 *   4. the owner is told, once, in a DM
 *
 * Nothing in steps 2-3 can act on a member: a customer's server stays inactive
 * until they approve it, which is the consent gate.
 *
 * A GuildCreate that is not a real join (Discord re-emits it for every server on
 * restart) refreshes the scan only. It must never re-run the sync, because the
 * owner may have deliberately changed what the first sync wrote.
 */
import { autoSyncGuild, describeSync } from './autoSync.js';
import { scanGuild } from './scanner.js';
import { activateGuild, licenseState, ownerInstalledGuild } from '../licensing.js';

/**
 * @param {object} options
 * @param {object} options.store          the Store instance
 * @param {object} options.guild          a guild-like object (channels/roles/members)
 * @param {string} [options.guildId]      defaults to guild.id
 * @param {string} [options.clientUserId] this bot's user id, so the scan can tell itself apart
 * @param {string} [options.ownerId]      the configured bot owner
 * @param {boolean} [options.isFreshJoin] true only for a real join
 * @param {boolean} [options.activateOwnerGuild] allow the self-activation step
 * @returns {Promise<object>} a report; never throws for a stale suggestion
 */
export async function runJoinFlow({
  store,
  guild,
  clientUserId = null,
  ownerId = '',
  isFreshJoin = true,
  activateOwnerGuild: mayActivate = true,
} = {}) {
  const guildId = String(guild?.id ?? '');
  if (!guildId || !store) return { guildId, skipped: 'no guild or store' };

  const config = store.getGuild(guildId);

  // 1. The operator's own server is active on arrival.
  let activated = false;
  if (
    isFreshJoin &&
    mayActivate &&
    !licenseState(config).active &&
    ownerInstalledGuild(guild.ownerId, ownerId)
  ) {
    activateGuild(store, guildId, {
      actorId: clientUserId ?? 'system',
      source: 'owner-install',
      days: 0,
      note: 'added by the bot owner',
    });
    activated = true;
  }

  // 2. Scan, so the dashboard is populated from the first open.
  const summary = await scanGuild(guild, { config, clientUserId });
  store.saveScan(guildId, summary, { by: 'system' });

  // A restart is not a join. Refresh the scan and stop.
  if (!isFreshJoin) {
    return { guildId, activated, summary, sync: null, restarted: true };
  }

  // 3. Carry over the other bot's safe half.
  let sync = null;
  try {
    sync = autoSyncGuild({ guild, config, summary });

    for (const field of sync.applied) {
      store.markSuggestionApplied(guildId, field);
    }

    const switched = sync.toggles.filter((entry) => entry.changed);
    if (sync.applied.length || switched.length) {
      // Recorded on the scan so the dashboard can show a banner naming the old
      // bot, rather than the owner wondering who filled these in.
      config.scanned = {
        ...(config.scanned ?? {}),
        autoSyncedAt: Date.now(),
        autoSync: {
          bots: sync.bots,
          applied: sync.applied,
          toggles: switched.map((entry) => entry.key),
        },
      };
      store.touchGuild(guildId);
    }
  } catch (err) {
    return { guildId, activated, summary, sync: null, error: err };
  }

  return { guildId, activated, summary, sync, restarted: false };
}

/**
 * The one-line summary of what the join flow did, for the console.
 *
 * Kept next to the flow so the wording cannot drift from the behaviour.
 */
export function describeJoin(report) {
  if (!report?.summary) return 'Nothing to report.';
  if (report.restarted) return 'Existing server: scan refreshed, nothing changed.';

  const parts = [`scanned ${report.summary.counts?.textChannels ?? 0} text channels`];
  if (report.activated) parts.push('switched this server on (owner install)');

  // describeSync already ends in a full stop, so it is joined without adding one.
  if (report.sync) {
    return `${parts.join('; ')}; ${describeSync(report.sync)}`;
  }
  return `${parts.join('; ')}.`;
}

/**
 * Whether the owner should get a DM about a join.
 *
 * Only when something actually moved across. A DM that says "nothing changed" on
 * every install is noise, and a bot that DMs for no reason gets muted.
 */
export function shouldAnnounce(report, { ownerId = '', guildOwnerId = null } = {}) {
  if (!report?.sync) return false;
  const changed = report.sync.applied.length || report.sync.toggles.some((entry) => entry.changed);
  if (!changed) return false;

  // The operator already knows; the DM is for a customer.
  if (ownerInstalledGuild(guildOwnerId, ownerId)) return false;
  return true;
}
