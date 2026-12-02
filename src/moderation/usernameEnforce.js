import { accountAgeDays, truncate } from '../util/format.js';
import { applyAction, dmUser, logCase } from './enforce.js';

/**
 * Punish a member whose account name (or nickname) is an advertising /
 * NSFW / CSAM account name.
 *
 * `mode: 'identity'`  — join-time or username change: ban (default) or kick.
 * `mode: 'nickname'`  — nickname-only violation: reset, kick or ban.
 */
export async function enforceUsername({ client, guild, member, scan, config, mode = 'identity' }) {
  const store = client.store;
  const filter = config.usernameFilter;
  const caseId = store.reserveCaseId();

  let action;
  if (mode === 'nickname' && filter.nicknameAction === 'reset') {
    await member.setNickname(null, `PRISM case #${caseId}: inappropriate nickname`).catch(() => {});
    action = 'nickname_reset';
  } else if (mode === 'nickname') {
    action = filter.nicknameAction === 'kick' ? 'kick' : 'ban';
  } else {
    action = filter.action === 'kick' ? 'kick' : 'ban';
  }

  const label = `Display name blocked: ${truncate(
    scan.findings.map((finding) => finding.label).join(', '),
    200,
  )}`;

  const entry = {
    id: caseId,
    guildId: guild.id,
    userId: member.id,
    userTag: member.user.tag,
    channelId: null,
    messageId: null,
    type: 'username',
    severity: scan.score >= 6 ? 'critical' : 'high',
    category: 'username',
    label,
    matched: scan.findings.map((finding) => finding.id).slice(0, 10),
    content: `${mode === 'nickname' ? 'Nickname' : 'Name'}: ${scan.name} (score ${scan.score})`,
    action,
    minutes: 0,
    strikes: 1,
    escalated: false,
    accountAgeDays: accountAgeDays(member.user.createdTimestamp),
    deleted: false,
    actionError: null,
  };

  if (action === 'ban' || action === 'kick') {
    await dmUser({ user: member.user, guild, entry, config }).catch(() => false);
    const result = await applyAction({
      guild,
      member,
      userId: member.id,
      action,
      minutes: 0,
      reason: `PRISM case #${caseId}: ${label}`,
    });
    entry.action = result.action;
    entry.actionError = result.error;
  }

  store.addCase(entry);
  await logCase({ guild, config, entry }).catch(() => false);

  return entry;
}
