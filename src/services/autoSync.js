/**
 * Automatic sync when PRISM joins a server that already runs another bot.
 *
 * The owner's ask was blunt: add PRISM and it should pick up what Carl-bot (or
 * MEE6, Dyno, Wick) was already doing, without re-ticking everything by hand.
 *
 * That is safe because of when it runs. A newly added server is *inactive* until
 * the owner approves it, so nothing this sets up can act on a member before the
 * owner has said yes. The sync only arranges the settings; activation is still
 * the consent gate.
 *
 * What it will do on its own:
 *   - fill a setting when the scan found it with high confidence and the target
 *     still exists (a channel called #mod-logs, a role literally called Staff)
 *   - switch on the automation filters that the bot being replaced actually ran
 *
 * What it will never do:
 *   - write a field outside the scan whitelist
 *   - act on a medium-confidence guess, which is how a channel called #general
 *     ends up as the log channel
 *   - switch on a whole module (levels are the owner's call: switching Pulse on
 *     starts awarding points from zero)
 *   - run at all in a server with no other bot to move away from
 */
import { isScannable, writePath } from './scanner.js';
import { ChannelType } from 'discord.js';

/**
 * Automation switches that have a direct equivalent in the bots people migrate
 * from. Kept explicit so a form or a scan can never reach a switch that would
 * change how members are punished without the owner choosing it.
 */
export const SYNCABLE_TOGGLES = [
  'spam',
  'duplicate',
  'caps',
  'massMention',
  'invites',
  'phishing',
  'antiRaid',
  'antiNuke',
  'newAccountFilter',
];

/** Confidence a suggestion must have before this writes it without being asked. */
const AUTO_CONFIDENCE = 'high';

function channelStillValid(guild, id, wantCategory = false) {
  const channel = guild?.channels?.cache?.get(String(id));
  if (!channel) return false;
  if (wantCategory) return channel.type === ChannelType.GuildCategory;
  return channel.type !== ChannelType.GuildCategory;
}

function roleStillValid(guild, id) {
  return Boolean(guild?.roles?.cache?.has(String(id)));
}

/**
 * Apply the safe half of a scan to a guild config, in place.
 *
 * Returns a report rather than a boolean so the caller can tell the owner what
 * happened. Nothing here throws for a missing channel: a stale suggestion is
 * skipped, not fatal.
 */
export function autoSyncGuild({ guild, config, summary }) {
  const applied = [];
  const skipped = [];
  const toggles = [];

  if (!guild || !config || !summary) {
    return { applied, skipped, toggles, bots: [], reason: 'nothing to read' };
  }

  const otherBots = summary.bots ?? [];

  // A server with no other bot has nothing to move over. Filling in channels
  // from a cold scan would be guessing on the owner's behalf.
  if (!otherBots.length) {
    return { applied, skipped, toggles, bots: [], reason: 'no other bot to move away from' };
  }

  // ---------------------------------------------------------------- settings

  for (const suggestion of summary.suggestions ?? []) {
    if (!suggestion || suggestion.applied) continue;
    if (suggestion.kind === 'info') continue;
    if (!isScannable(suggestion.field)) {
      skipped.push({ field: suggestion.field, why: 'not on the scan whitelist' });
      continue;
    }
    if (suggestion.confidence !== AUTO_CONFIDENCE) {
      skipped.push({
        field: suggestion.field,
        why: `only a ${suggestion.confidence ?? 'weak'} guess, so it needs a human`,
      });
      continue;
    }

    const value = suggestion.value;

    if (suggestion.kind === 'channel' && !channelStillValid(guild, value)) {
      skipped.push({ field: suggestion.field, why: 'that channel no longer exists' });
      continue;
    }
    if (suggestion.kind === 'category' && !channelStillValid(guild, value, true)) {
      skipped.push({ field: suggestion.field, why: 'that category no longer exists' });
      continue;
    }
    if (suggestion.kind === 'role' && !roleStillValid(guild, value)) {
      skipped.push({ field: suggestion.field, why: 'that role no longer exists' });
      continue;
    }
    if (suggestion.kind === 'roleList') {
      const ids = (Array.isArray(value) ? value : [value]).filter((id) => roleStillValid(guild, id));
      if (!ids.length) {
        skipped.push({ field: suggestion.field, why: 'none of those roles still exist' });
        continue;
      }
      if (writePath(config, suggestion.field, ids)) applied.push(suggestion.field);
      continue;
    }

    if (writePath(config, suggestion.field, value)) applied.push(suggestion.field);
    else skipped.push({ field: suggestion.field, why: 'the setting could not be written' });
  }

  // ---------------------------------------------------------------- switches

  // Only the filters the bot being replaced actually ran. A server moving from
  // a tickets-only bot should not suddenly get anti-raid turned on.
  const wanted = new Set();
  for (const entry of summary.importPlan ?? []) {
    if (!entry || entry.known === false) continue;
    for (const key of entry.toggles ?? []) {
      if (SYNCABLE_TOGGLES.includes(key)) wanted.add(key);
    }
  }

  for (const key of wanted) {
    const target = config.automations?.[key];
    if (!target) continue;
    if (target.enabled) {
      toggles.push({ key, changed: false });
      continue;
    }
    target.enabled = true;
    toggles.push({ key, changed: true });
  }

  return {
    applied,
    skipped,
    toggles,
    bots: otherBots.map((bot) => bot.label),
    reason: null,
  };
}

/** One line for a log or an embed, in the same voice as the rest of the bot. */
export function describeSync(report) {
  if (!report) return 'Nothing to sync.';
  if (report.reason) return `No sync: ${report.reason}.`;

  const parts = [];
  if (report.applied.length) {
    parts.push(`filled in ${report.applied.length} setting${report.applied.length === 1 ? '' : 's'}`);
  }
  const switched = report.toggles.filter((entry) => entry.changed).length;
  if (switched) parts.push(`switched on ${switched} filter${switched === 1 ? '' : 's'}`);

  if (!parts.length) return `Checked ${report.bots.join(', ')} — nothing needed changing.`;
  return `From ${report.bots.join(', ')}: ${parts.join(' and ')}.`;
}
