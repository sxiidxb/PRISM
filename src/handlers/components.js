import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
} from 'discord.js';
import { error } from '../util/log.js';

export async function handleComponent(interaction, client) {
  if (!interaction.customId.startsWith('prism:')) return;

  const [, kind, ...rest] = interaction.customId.split(':');
  if (kind === 'role') return toggleRole(interaction, rest.join(':'));
  if (kind === 'ticket') return rest[0] === 'open' ? openTicket(interaction, client) : closeTicket(interaction, client);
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

async function openTicket(interaction, client) {
  const guild = interaction.guild;
  const config = client.store.getGuild(guild.id);

  if (config.modules?.desk === false) {
    await interaction.reply({ content: 'Tickets are disabled on this server.', flags: MessageFlags.Ephemeral });
    return;
  }

  const safeName = interaction.user.username.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 16) || 'user';
  const existing = guild.channels.cache.find((channel) => channel.name === `ticket-${safeName}`);
  if (existing) {
    await interaction.reply({
      content: `You already have a ticket open: <#${existing.id}>`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const overwrites = [
    { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
    {
      id: interaction.user.id,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.AttachFiles,
      ],
    },
    {
      id: client.user.id,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.ManageChannels,
        PermissionFlagsBits.EmbedLinks,
      ],
    },
  ];

  const staffRoleId = config.tickets?.staffRoleId;
  if (staffRoleId && guild.roles.cache.has(staffRoleId)) {
    overwrites.push({
      id: staffRoleId,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory,
      ],
    });
  }

  try {
    const channel = await guild.channels.create({
      name: `ticket-${safeName}`,
      type: ChannelType.GuildText,
      parent: config.tickets?.categoryId ?? undefined,
      permissionOverwrites: overwrites,
      reason: `Ticket opened by ${interaction.user.tag}`,
    });

    config.tickets.counter = (config.tickets.counter ?? 0) + 1;
    client.store.touchGuild(guild.id);

    const embed = new EmbedBuilder()
      .setColor(0x22c55e)
      .setTitle('Support ticket')
      .setDescription(
        `Thanks for reaching out, <@${interaction.user.id}>. ${
          staffRoleId ? `<@&${staffRoleId}> will be with you shortly.` : 'A staff member will be with you shortly.'
        }\n\nDescribe your issue and press **Close ticket** when you are done.`,
      )
      .setFooter({ text: `Ticket #${config.tickets.counter}` })
      .setTimestamp();

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId('prism:ticket:close')
        .setLabel('Close ticket')
        .setStyle(ButtonStyle.Danger)
        .setEmoji('🔒'),
    );

    await channel.send({ embeds: [embed], components: [row] });
    await interaction.reply({ content: `Ticket created: <#${channel.id}>`, flags: MessageFlags.Ephemeral });
  } catch (err) {
    error('Ticket creation failed', err.message);
    await interaction.reply({
      content: 'I could not create the ticket channel. Check my Manage Channels permission.',
      flags: MessageFlags.Ephemeral,
    });
  }
}

async function closeTicket(interaction, client) {
  const guild = interaction.guild;
  const config = client.store.getGuild(guild.id);
  const member = interaction.member;

  const isStaff =
    member.permissions.has(PermissionFlagsBits.ManageChannels) ||
    (config.tickets?.staffRoleId && member.roles.cache.has(config.tickets.staffRoleId));
  const overwrite = interaction.channel.permissionOverwrites?.cache.get(member.id);
  const isOwner = overwrite?.allow?.has(PermissionFlagsBits.ViewChannel);

  if (!isStaff && !isOwner) {
    await interaction.reply({
      content: 'Only the ticket opener or staff can close this ticket.',
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.reply({ content: 'Closing this ticket…', flags: MessageFlags.Ephemeral });
  await interaction.channel.delete(`Ticket closed by ${interaction.user.tag}`).catch(() => {});
}
