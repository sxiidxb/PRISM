import { PermissionFlagsBits } from 'discord.js';
import { accountAgeDays, truncate } from '../util/format.js';
import { applyAction, dmUser, logCase } from '../moderation/enforce.js';
import { resolvePenalty } from '../moderation/penalty.js';
import { checkProfile, describeProfile } from '../util/profile.js';
import { dmBanNotice } from '../services/appeals.js';
import { env } from '../config.js';
import { error as logError } from '../util/log.js';

function isExempt(message, member, config) {
  if (member.id === message.guild.ownerId) return true;
  if (member.id === message.client.user.id) return true;
  if (member.permissions.has(PermissionFlagsBits.Administrator)) return true;
  if (config.trustedRoleIds.some((roleId) => member.roles.cache.has(roleId))) return true;
  if (config.exemptChannelIds.includes(message.channelId)) return true;
  if (message.channel.parentId && config.exemptChannelIds.includes(message.channel.parentId)) return true;
  return false;
}

async function deleteMessage(message) {
  try {
    await message.delete();
    return true;
  } catch {
    return false;
  }
}

/**
 * Main per-message pipeline: scan -> delete -> punish -> log.
 * Called for every guild message; exits immediately when the guild is disabled.
 */
export async function enforce({ client, message, member, findings, config }) {
  const guild = message.guild;
  const store = client.store;
  const top = findings[0];
  const severity = top.severity;

  const windowStart = Date.now() - (config.escalation?.windowDays ?? 7) * 86_400_000;
  const priorStrikes = store.countCases(guild.id, member.id, windowStart);

  const accountAge = accountAgeDays(member.user.createdTimestamp);

  const penalty = resolvePenalty({
    severity,
    category: top.category,
    strikes: priorStrikes,
    accountAgeDays: accountAge,
    profile: checkProfile(member.user),
    config,
  });

  const caseId = store.reserveCaseId();
  const reason = truncate(
    `PRISM case #${caseId}: ${top.label}${penalty.escalated ? ` (escalated, strike ${penalty.strikes})` : ''}`,
    480,
  );

  const deleted = config.deleteMessages ? await deleteMessage(message) : false;

  const caseEntry = {
    id: caseId,
    guildId: guild.id,
    userId: member.id,
    userTag: member.user.tag,
    channelId: message.channelId,
    messageId: message.id,
    type: 'automod',
    severity,
    category: top.category,
    label: top.label,
    matched: findings.map((finding) => finding.id).slice(0, 10),
    content: message.content ? truncate(message.content, 1000) : '',
    action: penalty.action,
    minutes: penalty.minutes,
    strikes: penalty.strikes,
    escalated: penalty.escalated,
    escalationReason: penalty.reason ?? null,
    accountAgeDays: accountAge,
    profileNote: describeProfile(member.user),
    deleted,
  };

  // Record the picture this account carries, and note how many other accounts in
  // this server have carried the same one. A hash is all that is stored. The
  // number is evidence for staff, not a trigger: a shared logo is also what a
  // family or a staff team looks like.
  if (member.user.avatar) {
    const { others } = store.noteAvatar(guild.id, member.id, String(member.user.avatar));
    if (others > 0) {
      caseEntry.sharedAvatarCount = others;
      caseEntry.profileNote = [caseEntry.profileNote, `same picture as ${others} other account(s)`]
        .filter(Boolean)
        .join('; ');
    }
  }

  // DM before punishing so the user can still receive it. A ban takes the person
  // out of the server, so this is the last chance to tell them why - and the only
  // chance to give them a way back. Skipping it (as this used to for bans) left a
  // banned member with no explanation and no appeal route.
  if (penalty.action === 'ban') {
    await dmBanNotice({
      client,
      user: member.user,
      guild,
      caseEntry,
      baseUrl: env.dashboardBaseUrl,
    })
      .then((res) => {
        caseEntry.dmSent = res.sent;
        if (res.appeal) caseEntry.appealId = res.appeal.id;
      })
      .catch(() => {
        caseEntry.dmSent = false;
      });
  } else {
    await dmUser({ user: member.user, guild, entry: caseEntry, config }).catch(() => false);
  }

  const result = await applyAction({
    guild,
    member,
    userId: member.id,
    action: penalty.action,
    minutes: penalty.minutes,
    reason,
  });

  caseEntry.action = result.action;
  caseEntry.minutes = result.minutes;
  caseEntry.actionError = result.error;

  // The notice went out before the ban so it could still be delivered. If Discord
  // then refused it, the person has been told they were banned when they were not.
  //
  // `applyAction` walks a fallback chain, so a failure is not "nothing happened":
  // a refused ban may have become a kick or a timeout. The correction therefore
  // describes what actually happened, and the appeal is only closed when the
  // person is genuinely still in the server and nothing was applied at all.
  if (penalty.action === 'ban' && result.error) {
    const stillHere = result.action === 'delete' || result.action === 'none';
    if (stillHere && caseEntry.appealId) {
      store.resolveAppeal(caseEntry.appealId, {
        decision: 'deny',
        by: 'system',
        byTag: 'PRISM',
        note: `The ban was not applied: ${result.error}`,
      });
    }

    const outcome = stillHere
      ? 'the ban could not be applied, so you are still in the server'
      : `the ban could not be applied and PRISM used **${result.action}** instead`;
    await member.user
      ?.send({
        content:
          `A correction to the message PRISM just sent you about **${guild.name}**: ${outcome}. ` +
          'Sorry for the mix-up.' +
          (stillHere && caseEntry.appealId ? ' You do not need to appeal; there is no ban on your account.' : ''),
        allowedMentions: { parse: [] },
      })
      .catch(() => {});
  }

  store.addCase(caseEntry);
  await logCase({ guild, config, entry: caseEntry }).catch((err) =>
    logError('Failed to write moderation log', err?.message ?? err),
  );

  if (!config.logChannelId) {
    logError(`Guild ${guild.id} has no log channel; case #${caseId} was not reported anywhere.`);
  }

  return caseEntry;
}

export { isExempt };
