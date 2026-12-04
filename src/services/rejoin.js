/**
 * The "left for the resources" gate.
 *
 * A rule written on thousands of servers: if you take the leaks/scripts/assets
 * and then leave, you are banned and you do not come back. Staff enforce it by
 * hand today, which means it is enforced unevenly and only when someone notices.
 *
 * Why this can be automatic:
 *
 *   - the trigger is an event, not a judgement: a member left, and they held a
 *     role the owner named as a resources role;
 *   - the evidence is Discord's own, not a guess;
 *   - it is reversible by one click, because it produces a case like any other
 *     and an appeal like any other.
 *
 * Why it is off until configured:
 *
 *   Banning someone for leaving is a big call. Which roles count as "resources"
 *   differs per server, and getting it wrong bans a normal member who was in a
 *   cosmetic VIP role. So `roleIds` must be chosen by the owner, and the feature
 *   does nothing while that list is empty. Reading a rules channel never turns
 *   it on - it only suggests which roles look right.
 *
 * What it does not do: it does not infer motive. Someone who simply drifted away
 * while holding a resources role is caught too. That is stated in the dashboard
 * copy next to the toggle rather than hidden, because an owner who does not know
 * that will be surprised by it.
 */
import { EmbedBuilder } from 'discord.js';
import { sendGuildLog } from './guildLog.js';
import { env } from '../config.js';
import { error as logError } from '../util/log.js';

/** The default notice a member gets. Editable in the dashboard. */
export const DEFAULT_REJOIN_NOTICE =
  'You were banned from **{server}** because you left the server while holding **{role}**.\n\n' +
  'Taking the resources and leaving counts as the same thing here. If this is a mistake, use the appeal link in this message.';

/**
 * Did this member hold one of the configured resources roles at the moment they
 * left?
 *
 * The roles are read from the member object Discord gives the leave event. That
 * is the only moment the information is guaranteed to be complete: once the
 * member is gone, the cached roles are cleared.
 */
export function resourceRoleHeld(member, roleIds) {
  if (!member || !Array.isArray(roleIds) || !roleIds.length) return null;
  const held = member.roles?.cache;
  if (!held) return null;

  for (const roleId of roleIds) {
    const role = held.get(roleId);
    if (role) return role;
  }
  return null;
}

/**
 * Whether this server's rejoin rule is ready to act.
 *
 * All four parts matter:
 *   - the owner switched it on;
 *   - the server's own rules text was read, and it really contains a
 *     leave-for-resources line. A toggle on its own is not a rule: if the owner
 *     names a role and ticks the box but their rules never mention resources, the
 *     bot would be banning people for a rule the server does not have;
 *   - at least one role is named, because an empty list would either ban everyone
 *     or nobody, and both are wrong;
 *   - the guild is licensed, which the caller checks separately.
 */
export function rejoinRuleReady(config) {
  const rule = config?.rules?.leaveForResources;
  if (!rule?.enabled) return false;

  // The rule has to come from the server's own rules channel, not from a switch.
  // `detected` is what the reader found and `confirmed` is what the owner kept;
  // either is proof the text says it, and requiring it here is what makes the
  // feature honest.
  const states = [config?.rules?.detected, config?.rules?.confirmed];
  const foundInRules = states.some(
    (list) => Array.isArray(list) && list.some((entry) => entry?.id === 'no_rejoin_for_resources'),
  );
  if (!foundInRules) return false;

  return Array.isArray(rule.roleIds) && rule.roleIds.length > 0;
}

function noticeText(template, { guild, role }) {
  return String(template ?? DEFAULT_REJOIN_NOTICE)
    .replaceAll('{server}', guild?.name ?? 'the server')
    .replaceAll('{role}', role?.name ?? 'a resources role');
}

/**
 * Ban a member who left holding a resources role.
 *
 * Returns a report either way. The caller logs it, and the same report is what
 * tells staff whether this was a real action or a no-op because Discord refused.
 *
 * The case is written before the ban is attempted, so a failed ban still leaves a
 * record explaining why PRISM tried. That matters more here than elsewhere: the
 * person is already gone, so a silent failure would look like the rule simply
 * did not work.
 */
export async function applyLeaveForResources({ client, guild, member, config }) {
  const rule = config?.rules?.leaveForResources;
  if (!rejoinRuleReady(config)) return { acted: false, reason: 'rule is off or has no roles' };

  const role = resourceRoleHeld(member, rule.roleIds);
  if (!role) return { acted: false, reason: 'member did not hold a resources role' };

  const caseId = client.store.reserveCaseId();
  const reason = `PRISM case #${caseId}: left the server holding the "${role.name}" role`;

  const caseEntry = {
    id: caseId,
    guildId: guild.id,
    userId: member.id,
    userTag: member.user?.tag ?? String(member.id),
    channelId: null,
    messageId: null,
    type: 'rule',
    category: 'leave-for-resources',
    severity: 'high',
    label: `Left for resources (${role.name})`,
    matched: ['rule.leave_for_resources'],
    content: '',
    action: 'ban',
    minutes: 0,
    strikes: 0,
    escalated: false,
    escalationReason: null,
    accountAgeDays: null,
    profileNote: null,
    deleted: false,
    ruleId: 'leave_for_resources',
    roleId: role.id,
    roleName: role.name,
  };

  // The person is no longer in the guild, so this is the last possible contact
  // and it has to happen before the ban closes the DM.
  const text = noticeText(rule.notice, { guild, role });
  const appeal = client.store.addAppeal({
    guildId: guild.id,
    caseId,
    userId: member.id,
    userTag: caseEntry.userTag,
    token: (await import('node:crypto')).randomBytes(24).toString('hex'),
    source: 'leave-rule',
  });

  const { appealUrl, APPEAL_TTL_DAYS } = await import('./appeals.js');
  const baseUrl = rule.baseUrl ?? env.dashboardBaseUrl ?? null;
  const link = appeal.ok ? appealUrl(appeal.appeal.token, baseUrl) : null;

  let dmSent = false;
  try {
    await member.user?.send({
      content: link ? `${text}\n\n${link}` : text,
      allowedMentions: { parse: [] },
    });
    dmSent = true;
  } catch (err) {
    caseEntry.dmError = err?.message ?? 'DM failed';
  }

  caseEntry.dmSent = dmSent;
  caseEntry.appealId = appeal.ok ? appeal.appeal.id : null;

  if (link) {
    caseEntry.appealLink = link;
    caseEntry.appealExpiresAt = Date.now() + APPEAL_TTL_DAYS * 86_400_000;
  }

  let banError = null;
  try {
    // `bans.create` rather than `members.ban`: the member has left, so there is
    // no member object to act on, but the ban still blocks them on rejoin.
    await guild.bans.create(member.id, {
      reason: reason.slice(0, 480),
      deleteMessageSeconds: 86_400,
    });
  } catch (err) {
    banError = err?.message ?? String(err);
    logError(`Leave-for-resources ban failed in ${guild.id} for ${member.id}`, banError);
  }

  caseEntry.actionError = banError;

  // If the ban did not take, the person can rejoin. Say that in the case rather
  // than recording a ban that did not happen.
  if (banError) {
    caseEntry.action = 'none';
    caseEntry.label = `Left for resources (${role.name}) — ban failed`;
  }

  client.store.addCase(caseEntry);

  const logChannel = await sendCaseLog({ guild, config, caseEntry }).catch(() => false);

  return {
    acted: true,
    banned: !banError,
    error: banError,
    caseId,
    role: { id: role.id, name: role.name },
    dmSent,
    logged: Boolean(logChannel),
    appealId: caseEntry.appealId,
  };
}

/** Post the case to the moderation log, if there is one that accepts embeds. */
async function sendCaseLog({ guild, config, caseEntry }) {
  const embed = new EmbedBuilder()
    .setColor(0xe67e22)
    .setTitle(`Case #${caseEntry.id} · Left for resources`)
    .setDescription(
      `<@${caseEntry.userId}> left while holding **${caseEntry.roleName ?? 'a resources role'}**.`,
    )
    .addFields(
      { name: 'Account', value: `\`${caseEntry.userId}\``, inline: true },
      { name: 'Ban applied', value: caseEntry.actionError ? 'No' : 'Yes', inline: true },
      { name: 'Appeal sent', value: caseEntry.dmSent ? 'Yes' : 'No — DMs closed', inline: true },
    )
    .setFooter({ text: 'A manager can lift this under Appeals.' })
    .setTimestamp();

  if (caseEntry.actionError) {
    embed.addFields({ name: 'Discord said', value: String(caseEntry.actionError).slice(0, 300) });
  }

  return sendGuildLog(guild, config, embed);
}

/**
 * Whether an attempt to rejoin should be refused.
 *
 * A ban already blocks the join, so this only matters when the ban failed or was
 * lifted improperly. Kept as a separate check so the reason is explicit rather
 * than relying on Discord's generic "banned" path.
 */
export function shouldRefuseRejoin(config, userId, store, guildId) {
  if (!config?.rules?.leaveForResources?.enforceRejoin) return null;
  const cases = store.listCases(guildId, { limit: 200 });
  const hit = cases.find(
    (entry) => entry.userId === userId && entry.ruleId === 'leave_for_resources' && !entry.actionError,
  );
  return hit ?? null;
}
