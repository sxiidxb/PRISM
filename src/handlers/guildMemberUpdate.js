import { PermissionFlagsBits } from 'discord.js';
import { scanName } from '../detection/username.js';
import { enforceUsername } from '../moderation/usernameEnforce.js';
import { licenseState } from '../licensing.js';
import { runBoostAutomation } from '../automation/message.js';
import { log } from '../util/log.js';

/** Nickname screening plus the boost thank-you, which Discord reports here. */
export async function onGuildMemberUpdate(client, oldMember, newMember) {
  const guild = newMember.guild;
  const config = client.store.getGuild(guild.id);
  if (!licenseState(config).active) return;

  // A new boost shows up as premiumSince going from null to a date.
  if (!oldMember.premiumSince && newMember.premiumSince) {
    await runBoostAutomation(client, newMember, config).catch(() => {});
  }

  if (oldMember.nickname === newMember.nickname) return;
  if (!newMember.nickname) return;

  const filter = config.usernameFilter;
  if (!filter.enabled) return;

  const scan = scanName(newMember.nickname, filter);
  if (scan.score < (filter.threshold ?? 3)) return;

  await enforceUsername({ client, guild, member: newMember, scan, config, mode: 'nickname' });
}

/** Recent destructive actions per guild/actor/action, for the anti-nuke guard. */
const nukeWindow = new Map();

/**
 * Anti-nuke guard. Discord does not stream audit entries, so a caller tells us
 * when a destructive action happened; we count them and warn once a threshold is
 * crossed.
 */
export async function onAntiNuke(client, guild, action, actorId) {
  const config = client.store.getGuild(guild.id);
  if (!licenseState(config).active) return;
  const nuke = config.automations?.antiNuke;
  if (!nuke?.enabled) return;

  const windowMs = (nuke.windowSeconds ?? 30) * 1000;
  const key = `${guild.id}:${actorId}:${action}`;
  const times = (nukeWindow.get(key) ?? []).filter((time) => Date.now() - time < windowMs);
  times.push(Date.now());
  nukeWindow.set(key, times);

  if (times.length < (nuke.threshold ?? 3)) return;
  nukeWindow.delete(key);

  const channel = config.logs?.channelId ? guild.channels.cache.get(config.logs.channelId) : guild.systemChannel;
  if (!channel?.isTextBased()) return;

  await channel
    .send({
      content:
        `Possible nuke attempt: <@${actorId}> did \`${action}\` ${times.length} times in ` +
        `${nuke.windowSeconds ?? 30}s. Check the audit log and review their permissions.`,
      allowedMentions: { users: [actorId] },
    })
    .catch(() => {});

  log(`Anti-nuke warning in ${guild.id}: ${actorId} · ${action} x${times.length}`);
}

/** True when PRISM holds the permission it needs for moderation actions. */
export function canModerate(guild) {
  const me = guild.members?.me;
  return Boolean(me?.permissions?.has(PermissionFlagsBits.ManageGuild));
}

