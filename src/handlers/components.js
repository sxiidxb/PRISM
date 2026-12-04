import { MessageFlags, PermissionFlagsBits } from 'discord.js';
import { error } from '../util/log.js';
import { closeTicket, openTicket } from '../services/tickets.js';

export async function handleComponent(interaction, client) {
  if (!interaction.customId.startsWith('prism:')) return;

  const [, kind, ...rest] = interaction.customId.split(':');
  if (kind === 'role') return toggleRole(interaction, rest.join(':'));
  if (kind === 'roles') return roleMenu(interaction, client, rest);
  if (kind === 'giveaway') return giveawayButton(interaction, client);
  if (kind === 'appeal') {
    if (rest[0] === 'approve' || rest[0] === 'deny') return appealDecision(interaction, client, rest[0], rest[1]);
  }
  if (kind === 'ticket') {
    if (rest[0] === 'open') return openTicketButton(interaction, client);
    if (rest[0] === 'close') return closeTicketButton(interaction, client);
    if (rest[0] === 'claim') return claimTicket(interaction, client);
  }
  return undefined;
}

async function toggleRole(interaction, roleId) {
  const guild = interaction.guild;
  const role = guild.roles.cache.get(roleId);
  if (!role || role.managed || role.id === guild.id) {
    await interaction.reply({ content: 'That role no longer exists.', flags: MessageFlags.Ephemeral });
    return;
  }
  if (role.position >= guild.members.me.roles.highest.position) {
    await interaction.reply({
      content: 'I cannot manage that role — move my role above it.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const has = interaction.member.roles.cache.has(role.id);
  try {
    if (has) await interaction.member.roles.remove(role, 'PRISM role panel');
    else await interaction.member.roles.add(role, 'PRISM role panel');
  } catch (err) {
    error('Role panel action failed', err.message);
    await interaction.reply({ content: 'I could not update your roles.', flags: MessageFlags.Ephemeral });
    return;
  }

  await interaction.reply({
    content: has ? `Removed <@&${role.id}>.` : `Gave you <@&${role.id}>.`,
    flags: MessageFlags.Ephemeral,
  });
}

/**
 * A self-assign role menu.
 *
 * The menu is a set of toggles: the selected values are the roles the member
 * should end up with, and anything on the panel they did not select is removed.
 * That is what people expect from a "pick your roles" menu, and it cannot leave
 * someone with a role they can never take off again.
 */
async function roleMenu(interaction, client, rest) {
  const [, panelId] = rest;
  const config = client.store.getGuild(interaction.guildId);
  const panel = (config.reactionRoles?.panels ?? []).find((entry) => entry.id === panelId);

  if (!panel) {
    await interaction.reply({ content: 'That role panel no longer exists.', flags: MessageFlags.Ephemeral });
    return;
  }

  if (!interaction.member?.roles?.cache) {
    await interaction.reply({
      content: 'I could not read your roles. Try again in a moment.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const { applyRoleSelection } = await import('../services/utilities.js');
  const result = await applyRoleSelection({
    guild: interaction.guild,
    member: interaction.member,
    panel,
    selected: interaction.values,
  });

  const lines = [];
  if (result.added.length) lines.push(`Added: ${result.added.map((id) => `<@&${id}>`).join(', ')}`);
  if (result.removed.length) lines.push(`Removed: ${result.removed.map((id) => `<@&${id}>`).join(', ')}`);
  if (!lines.length) lines.push('Nothing changed.');
  if (result.errors.length) {
    lines.push(`Could not change: ${result.errors.map((entry) => entry.message).join('; ')}`);
  }

  await interaction.editReply({ content: lines.join('\n') });
}

// --------------------------------------------------------------- tickets
async function openTicketButton(interaction, client) {
  // Acknowledge first: creating a channel can take longer than Discord's 3s.
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const guild = interaction.guild;
  const config = client.store.getGuild(guild.id);
  const member = interaction.member ?? (await guild.members.fetch(interaction.user.id).catch(() => null));

  if (!member) {
    await interaction.editReply({ content: 'I could not read your membership of this server.' });
    return;
  }

  const result = await openTicket(client, guild, member, config);
  if (result.error) {
    await interaction.editReply({ content: result.error });
    return;
  }

  await interaction.editReply({
    content: result.created
      ? `Ticket opened: <#${result.channel.id}>`
      : `You already have a ticket open: <#${result.channel.id}>`,
  });
}

async function closeTicketButton(interaction, client) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const ticket = client.store.findTicketByChannel(interaction.channelId);
  if (!ticket) {
    await interaction.editReply({ content: 'This channel is not a PRISM ticket.' });
    return;
  }

  // The channel is about to be deleted, so the acknowledgement must land first
  // and the reply is best-effort.
  const result = await closeTicket(client, interaction.guild, interaction.channel, {
    by: interaction.user.tag,
    member: interaction.member,
  });

  if (result.error) {
    await interaction.editReply({ content: result.error }).catch(() => {});
    return;
  }

  await interaction
    .editReply({
      content: result.transcript
        ? 'Ticket closed. A transcript was saved to the log channel.'
        : 'Ticket closed. Add a log channel in the dashboard to keep transcripts.',
    })
    .catch(() => {});
}

async function claimTicket(interaction, client) {
  const ticket = client.store.findTicketByChannel(interaction.channelId);
  if (!ticket) {
    await interaction.reply({ content: 'This channel is not a PRISM ticket.', flags: MessageFlags.Ephemeral });
    return;
  }

  const config = client.store.getGuild(interaction.guildId);
  const isStaff =
    interaction.member.permissions.has(PermissionFlagsBits.ManageChannels) ||
    (config.tickets?.staffRoleId && interaction.member.roles.cache.has(config.tickets.staffRoleId));

  if (!isStaff) {
    await interaction.reply({ content: 'Only staff can claim a ticket.', flags: MessageFlags.Ephemeral });
    return;
  }

  client.store.updateTicket(interaction.channelId, { claimedBy: interaction.user.id, claimedAt: Date.now() });

  await interaction.reply({
    content: `Claimed by <@${interaction.user.id}>.`,
    allowedMentions: { parse: [] },
  });
}

// ------------------------------------------------------------- giveaways

async function giveawayButton(interaction, client) {
  // Entries touch the store, so acknowledge first and edit afterwards.
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const action = interaction.customId.split(':')[2];

  // The host's two decisions are deliberately quiet for everyone else: press the
  // button as a bystander and you get an ephemeral refusal, not a public error.
  if (action === 'reveal' || action === 'keep-hidden') {
    const { decideWheel } = await import('../services/scheduler.js');
    const decision = action === 'reveal' ? 'reveal' : 'keep';
    const result = await decideWheel(client, interaction, decision);

    if (result.error) {
      await interaction.editReply({ content: result.error });
      return;
    }

    await interaction.editReply({
      content: result.revealed
        ? 'The winner has been announced.'
        : 'The result stays hidden. The draw is recorded if you change your mind with the owner.',
    });
    return;
  }

  const { enterGiveaway } = await import('../services/scheduler.js');
  const result = await enterGiveaway(client, interaction);

  if (result.error) {
    await interaction.editReply({ content: result.error });
    return;
  }

  await interaction.editReply({
    content: `You are in. ${result.count} ${result.count === 1 ? 'entry' : 'entries'} so far. Good luck!`,
  });
}

// ---------------------------------------------------------- ban appeals

/**
 * Staff pressing "Lift the ban" or "Keep the ban" on an appeal.
 *
 * Only a manager may decide: this is the one button in the bot that undoes a
 * punishment, and a member who was banned alongside the appellant should not be
 * able to approve their own friend's appeal.
 */
async function appealDecision(interaction, client, decision, appealId) {
  if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
    await interaction.reply({
      content: 'Only a server manager can decide an appeal.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const appeal = client.store.findAppeal(appealId);
  if (!appeal) {
    await interaction.reply({ content: 'That appeal no longer exists.', flags: MessageFlags.Ephemeral });
    return;
  }
  if (appeal.status !== 'pending') {
    await interaction.reply({
      content: `Appeal #${appeal.id} was already ${appeal.status}.`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply();

  const { unbanForAppeal, notifyAppealDecision } = await import('../services/appeals.js');
  const guild = interaction.guild;

  let outcome = { ok: true };
  if (decision === 'approve') {
    outcome = await unbanForAppeal({ guild, appeal });
  }

  client.store.resolveAppeal(appeal.id, {
    decision,
    by: interaction.user.id,
    byTag: interaction.user.tag,
    note: outcome.error ?? null,
  });

  client.store.addAudit({
    guildId: appeal.guildId,
    actorId: interaction.user.id,
    actorTag: interaction.user.tag,
    action: decision === 'approve' ? 'appeal-approve' : 'appeal-deny',
    detail: `Appeal #${appeal.id} for case #${appeal.caseId}`,
  });

  if (decision === 'approve' && outcome.ok) {
    // A fresh invite, because the old one has expired and they cannot see the
    // server to find one. Single use, short-lived, and only if the bot can make it.
    try {
      const invite = await guild.invites.create(
        guild.channels.cache.find((channel) => channel.isTextBased?.() && channel.permissionsFor?.(guild.members.me)?.has(PermissionFlagsBits.CreateInstantInvite))?.id,
        { maxAge: 86_400, maxUses: 1, unique: true, reason: `Appeal #${appeal.id} accepted` },
      );
      appeal.inviteUrl = invite?.url ?? null;
    } catch {
      appeal.inviteUrl = null;
    }
  }

  await notifyAppealDecision({ client, appeal, decision }).catch(() => {});

  const summary =
    decision === 'approve'
      ? outcome.ok
        ? `Appeal #${appeal.id} accepted. <@${appeal.userId}> has been unbanned and messaged an invite.`
        : `Appeal #${appeal.id} accepted, but Discord refused the unban: ${outcome.error}`
      : `Appeal #${appeal.id} denied. <@${appeal.userId}> has been told the ban stays.`;

  await interaction.editReply({ content: summary });

  // The buttons stay, but disabled, so the thread is a record of what happened
  // rather than a set of controls that look pressable twice.
  if (interaction.message) {
    const disabled = interaction.message.components.map((row) => {
      const clone = row.toJSON();
      clone.components = clone.components.map((component) => ({ ...component, disabled: true }));
      return clone;
    });
    await interaction.message.edit({ components: disabled }).catch(() => {});
  }
}
