/**
 * Ban appeals.
 *
 * The gap this fills: a ban was silent. The message was deleted, the member was
 * removed, and `dmUser` deliberately skipped bans, so a person who had been
 * punished had no idea why and no way to say "that was a mistake". Staff then
 * had to find the case by hand and guess whether it was the right call.
 *
 * The design has three rules:
 *
 *   1. A ban always tries to explain itself in a DM first, because after the ban
 *      the DM is the only channel that still exists.
 *   2. The appeal is a *link with a token*, not a button. A button lives on a
 *      message, and a DM message can be deleted; a link survives, and staff can
 *      paste it to the person if the DM never arrived.
 *   3. Approving an appeal lifts the ban. Denying it does nothing to Discord -
 *      the person stays banned - it only records the decision and tells them.
 *
 * Nothing here stores the content of the offending message in the appeal: the
 * case already has it, and an appeal is not the place to repeat it back.
 */
import crypto from 'node:crypto';
import { EmbedBuilder, MessageFlags } from 'discord.js';
import { log, warn } from '../util/log.js';
import { truncate } from '../util/format.js';

export const APPEAL_BUTTON = 'prism:appeal:start';

/** How long an appeal token is worth trying. Long, because people read email slowly. */
const APPEAL_TTL_DAYS = 30;

/**
 * The DM a banned member receives.
 *
 * Written to be readable by someone who is annoyed: what happened, the exact
 * reason, the case number, and one obvious next step. No jargon, no "automated
 * system", and no pretending it might not have been a bot decision - people
 * trust a clear account more than a hedge.
 */
export function banNoticeText({ guildName, caseId, reason, appealUrl = null, expiresAt = null }) {
  const lines = [
    `**You were banned from ${guildName}.**`,
    '',
    `**Reason:** ${truncate(reason ?? 'Server rules', 400)}`,
    `**Case:** #${caseId}`,
  ];

  if (appealUrl) {
    lines.push(
      '',
      'If this was a mistake, you can ask the staff to look again:',
      appealUrl,
    );
    if (expiresAt) {
      const days = Math.max(1, Math.round((expiresAt - Date.now()) / 86_400_000));
      lines.push('', `That link stays open for ${days} day${days === 1 ? '' : 's'}.`);
    }
  } else {
    lines.push('', 'If this was a mistake, contact the server staff and quote the case number.');
  }

  return lines.join('\n');
}

/**
 * Write the appeal row, then return the URL the person should open.
 *
 * The token is random, single-account and single-case, so an old link cannot be
 * edited into a different ban. It is stored, not derived, because a derived
 * token could be recomputed by anyone who knows the case id.
 */
export function createAppeal(client, { guildId, caseId, userId, userTag, source = 'dm' }) {
  const token = crypto.randomBytes(24).toString('hex');
  const result = client.store.addAppeal({ guildId, caseId, userId, userTag, token, source });
  if (!result.ok) return { appeal: result.appeal, token: result.appeal.token, created: false };

  client.store.addAudit({
    guildId,
    actorId: userId,
    actorTag: userTag,
    action: 'appeal-open',
    detail: `Appeal opened for case #${caseId}`,
  });

  return { appeal: result.appeal, token, created: true };
}

/** The link a banned person opens. Kept in one place so the shape cannot drift. */
export function appealUrl(token, baseUrl) {
  if (!token || !baseUrl) return null;
  return `${baseUrl.replace(/\/$/, '')}/appeal/${token}`;
}

/**
 * DM a banned member the reason and a way to appeal.
 *
 * Returns what actually happened, because the caller logs it and the staff
 * channel should know when the person could not be reached - otherwise an
 * appeal that never arrives looks like someone chose not to appeal.
 *
 * The appeal row is created *before* the DM: if the DM fails the token is still
 * valid, and staff can paste the link to the person by any other route.
 */
export async function dmBanNotice({ client = null, user, guild, caseEntry, baseUrl = null }) {
  if (!user) return { sent: false, reason: 'no user object' };
  if (!caseEntry) return { sent: false, reason: 'no case' };

  let link = null;
  let appeal = null;
  if (client && baseUrl) {
    const made = createAppeal(client, {
      guildId: caseEntry.guildId,
      caseId: caseEntry.id,
      userId: caseEntry.userId,
      userTag: caseEntry.userTag,
      source: 'dm',
    });
    appeal = made.appeal;
    link = appealUrl(made.token, baseUrl);
  }

  const text = banNoticeText({
    guildName: guild?.name ?? 'a server',
    caseId: caseEntry.id,
    reason: caseEntry.label,
    appealUrl: link,
  });

  try {
    await user.send({ content: text, allowedMentions: { parse: [] } });
    return { sent: true, text, appeal, link };
  } catch (err) {
    const reason = /cannot send messages to this user|closed dm/i.test(err?.message ?? '')
      ? 'their DMs are closed'
      : err?.message ?? String(err);
    warn(`Could not DM the banned member about case #${caseEntry.id}: ${reason}`);
    return { sent: false, reason, appeal, link };
  }
}

/**
 * Announce a new appeal in the ModMail staff thread, so it is answered where
 * staff already work rather than in a separate queue nobody watches.
 */
export async function postAppealToModmail({ channel, appeal, caseEntry, user = null }) {
  if (!channel?.send) return false;

  const embed = new EmbedBuilder()
    .setColor(0xf1c40f)
    .setTitle(`Ban appeal #${appeal.id}`)
    .setDescription(
      user
        ? `${user} is asking for another look at case #${appeal.caseId}.`
        : `A banned member is asking for another look at case #${appeal.caseId}.`,
    )
    .addFields(
      { name: 'Original reason', value: truncate(caseEntry?.label ?? 'Unknown', 400) },
      { name: 'Account', value: `\`${appeal.userId}\`${appeal.userTag ? ` · ${appeal.userTag}` : ''}` },
    )
    .setFooter({ text: 'Approving this lifts the ban. Use the buttons below.' })
    .setTimestamp(appeal.createdAt);

  if (appeal.message) {
    embed.addFields({ name: 'What they said', value: truncate(appeal.message, 1000) });
  }

  const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = await import('discord.js');
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`prism:appeal:approve:${appeal.id}`)
      .setLabel('Lift the ban')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`prism:appeal:deny:${appeal.id}`)
      .setLabel('Keep the ban')
      .setStyle(ButtonStyle.Secondary),
  );

  try {
    await channel.send({ embeds: [embed], components: [row], allowedMentions: { parse: [] } });
    return true;
  } catch (err) {
    warn(`Could not post appeal #${appeal.id} to the staff channel: ${err?.message ?? err}`);
    return false;
  }
}

/** Tell the appealing person what was decided. */
export async function notifyAppealDecision({ client, appeal, decision, note = null }) {
  let user = null;
  try {
    user = await client.users.fetch(appeal.userId);
  } catch {
    user = null;
  }
  if (!user) return { sent: false, reason: 'account not found' };

  const approved = decision === 'approve';
  const lines = approved
    ? [
        '**Your appeal was accepted.**',
        '',
        'The ban has been lifted, so you can join the server again with this link:',
        appeal.inviteUrl ?? 'Ask the staff for an invite.',
      ]
    : [
        '**Your appeal was reviewed and the ban stays.**',
        '',
        note ? `Staff note: ${truncate(note, 400)}` : 'The staff think the original decision was correct.',
      ];

  try {
    await user.send({ content: lines.join('\n'), allowedMentions: { parse: [] } });
    return { sent: true };
  } catch (err) {
    return { sent: false, reason: err?.message ?? String(err) };
  }
}

/** Whether a token is still inside its window. */
export function appealIsOpen(appeal, now = Date.now()) {
  if (!appeal) return false;
  return now - appeal.createdAt < APPEAL_TTL_DAYS * 86_400_000;
}

/**
 * Lift a ban for an approved appeal.
 *
 * The unban is attempted before the appeal is marked resolved, so a failure is
 * reported to the staff member pressing the button instead of being recorded as
 * a success. Discord's "unknown ban" is not an error here: it means the person
 * was already unbanned by hand, which is the outcome the button wanted.
 */
export async function unbanForAppeal({ guild, appeal }) {
  if (!guild) return { ok: false, error: 'I am no longer in that server.' };

  try {
    await guild.members.unban(appeal.userId, `Appeal #${appeal.id} accepted`);
    return { ok: true };
  } catch (err) {
    if (/unknown ban/i.test(err?.message ?? '')) return { ok: true, alreadyLifted: true };
    return { ok: false, error: err?.message ?? String(err) };
  }
}

export { APPEAL_TTL_DAYS, MessageFlags };
