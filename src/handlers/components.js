import { MessageFlags, PermissionFlagsBits } from 'discord.js';
import { error } from '../util/log.js';
import { closeTicket, openTicket } from '../services/tickets.js';

export async function handleComponent(interaction, client) {
  if (!interaction.customId.startsWith('prism:')) return;

  const [, kind, ...rest] = interaction.customId.split(':');
  if (kind === 'role') return toggleRole(interaction, rest.join(':'));
  if (kind === 'giveaway') return giveawayButton(interaction, client);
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
