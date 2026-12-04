/**
 * Support tickets.
 *
 * A ticket is a private channel plus one row in the store, so the link between
 * channel and owner survives a restart. Opening is idempotent: pressing the
 * button twice returns the ticket that already exists instead of creating a
 * second channel.
 *
 * Closing writes an HTML transcript to the log channel before deleting the
 * channel, because the point of a transcript is that it outlives the channel.
 */
import {
  AttachmentBuilder,
  ChannelType,
  EmbedBuilder,
  PermissionFlagsBits,
} from 'discord.js';
import { error as logError } from '../util/log.js';

const COLORS = { prism: 0x2fe06b, closed: 0x808080, bad: 0xff6b6b };
const MAX_TRANSCRIPT_MESSAGES = 1_000;

/** Discord's own limit; the reason string is shown in the audit log. */
const safeName = (user) =>
  String(user.username ?? 'user')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, 16) || 'user';

/** Permission set every ticket channel starts from. */
function baseOverwrites(guild, client, userIfAny, staffRoleId) {
  const overwrites = [
    // Everyone is denied first; the opener and staff are added back below.
    { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
    {
      id: client.user.id,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.ManageChannels,
        PermissionFlagsBits.EmbedLinks,
        PermissionFlagsBits.AttachFiles,
      ],
    },
  ];

  if (userIfAny) {
    overwrites.push({
      id: userIfAny.id,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.AttachFiles,
        PermissionFlagsBits.EmbedLinks,
      ],
    });
  }

  const staffRole = staffRoleId ? guild.roles.cache.get(staffRoleId) : null;
  if (staffRole) {
    overwrites.push({
      id: staffRole.id,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.ManageMessages,
        PermissionFlagsBits.AttachFiles,
      ],
    });
  }

  return overwrites;
}

/**
 * Open a ticket for a member, or return the one they already have.
 * Returns { ticket, channel, created } or { error }.
 */
export async function openTicket(client, guild, member, config) {
  if (!config.modules?.desk) {
    return { error: 'Tickets are switched off for this server.' };
  }

  const existing = client.store.findOpenTicket(guild.id, member.id);
  if (existing) {
    const channel = guild.channels.cache.get(existing.channelId);
    if (channel) return { ticket: existing, channel, created: false };
    // The channel is gone but the row says open; treat it as closed so the
    // member can open a fresh one instead of being stuck forever.
    client.store.closeTicketRecord(existing.channelId, 'system');
  }

  const ticketConfig = config.tickets ?? {};
  const number = (ticketConfig.counter ?? 0) + 1;

  let category = ticketConfig.categoryId ? guild.channels.cache.get(ticketConfig.categoryId) : null;
  if (category && category.type !== ChannelType.GuildCategory) category = null;

  let channel;
  try {
    channel = await guild.channels.create({
      name: `ticket-${String(number).padStart(4, '0')}-${safeName(member.user)}`.slice(0, 90),
      type: ChannelType.GuildText,
      parent: category?.id ?? undefined,
      topic: `Support ticket for ${member.user.tag} (#${number})`,
      permissionOverwrites: baseOverwrites(guild, client, member.user, ticketConfig.staffRoleId),
      reason: `Ticket #${number} opened by ${member.user.tag}`,
    });
  } catch (err) {
    logError('Ticket channel creation failed', err.message);
    return {
      error:
        'I could not create the ticket channel. Check that I have Manage Channels, and that my role sits above the category permissions.',
    };
  }

  // Persist before sending the welcome message, so a crash mid-send still leaves
  // a ticket row that points at a real channel.
  const ticket = client.store.addTicket({
    guildId: guild.id,
    channelId: channel.id,
    userId: member.id,
    userTag: member.user.tag,
    number,
  });

  config.tickets.counter = number;
  client.store.touchGuild(guild.id);

  const introEmbeds = ticketIntroEmbeds(guild, { number }, config, member.user);

  const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = await import('discord.js');
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('prism:ticket:close')
      .setLabel('Close ticket')
      .setStyle(ButtonStyle.Danger)
      .setEmoji('🔒'),
    new ButtonBuilder()
      .setCustomId('prism:ticket:claim')
      .setLabel('Claim')
      .setStyle(ButtonStyle.Secondary),
  );

  await channel
    .send({ embeds: introEmbeds, components: [row] })
    .catch((err) => logError('Ticket welcome message failed', err.message));

  return { ticket, channel, created: true };
}

/** Can this member act on a ticket: opener, staff role, or Manage Channels. */
export function canManageTicket(member, ticket, config) {
  if (!member) return false;
  if (member.id === ticket.userId) return true;
  if (member.permissions?.has(PermissionFlagsBits.ManageChannels)) return true;
  const staffRoleId = config.tickets?.staffRoleId;
  return Boolean(staffRoleId && member.roles?.cache?.has(staffRoleId));
}

/** Build the HTML transcript from a channel's messages, oldest first. */
export function buildTicketTranscript(guild, ticket, messages, closedBy = null) {
  const esc = (value) =>
    String(value ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;');

  const rows = messages
    .map((message) => {
      const author = esc(message.author?.tag ?? message.author?.username ?? 'unknown');
      const body = esc(message.content || '[embed or attachment]');
      const when = new Date(message.createdTimestamp).toISOString();
      return `      <tr><td class="when">${when}</td><td class="who">${author}</td><td>${body.replaceAll('\n', '<br>')}</td></tr>`;
    })
    .join('\n');

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<title>Ticket #${ticket.number} · ${esc(guild.name)}</title>
<style>
body{font:14px/1.5 ui-sans-serif,system-ui,sans-serif;background:#141010;color:#f2ece9;margin:32px}
h1{font-size:18px}
p.meta{color:#a89b96}
table{width:100%;border-collapse:collapse;margin-top:18px}
th,td{text-align:left;padding:8px;border-bottom:1px solid #3b302d;vertical-align:top}
th{color:#a89b96;font-size:12px;text-transform:uppercase}
td.when{white-space:nowrap;color:#a89b96;font-size:12px}
td.who{white-space:nowrap;font-weight:600}
</style></head>
<body>
<h1>Ticket #${ticket.number} - ${esc(guild.name)}</h1>
<p class="meta">Opened by ${esc(ticket.userTag ?? ticket.userId)} (${esc(ticket.userId)}) on ${new Date(
    ticket.createdAt,
  ).toISOString()}${closedBy ? ` · closed by ${esc(closedBy)}` : ''}</p>
<table><thead><tr><th>Time</th><th>Author</th><th>Message</th></tr></thead>
<tbody>
${rows}
</tbody></table>
</body></html>`;
}

/** Read up to the last 1,000 messages from a channel, oldest first. */
async function collectMessages(channel) {
  const collected = [];
  let before;

  for (let page = 0; page < 10; page += 1) {
    const batch = await channel.messages.fetch({ limit: 100, before }).catch(() => null);
    if (!batch?.size) break;
    collected.push(...batch.values());
    before = batch.last()?.id;
    if (batch.size < 100) break;
  }

  return collected
    .sort((a, b) => a.createdTimestamp - b.createdTimestamp)
    .slice(-MAX_TRANSCRIPT_MESSAGES);
}

/**
 * Close a ticket: transcript to the log channel, then delete the channel.
 * The store row is closed first so a failed delete cannot leave it "open".
 */
export async function closeTicket(client, guild, channel, { by = 'system', member = null } = {}) {
  const ticket = client.store.findTicketByChannel(channel.id);
  if (!ticket) return { error: 'This channel is not a PRISM ticket.' };

  const config = client.store.getGuild(guild.id);
  if (member && !canManageTicket(member, ticket, config)) {
    return { error: 'Only the ticket opener or staff can close this ticket.' };
  }

  client.store.closeTicketRecord(channel.id, by);

  const messages = await collectMessages(channel);
  const html = buildTicketTranscript(guild, ticket, messages, by);
  const file = new AttachmentBuilder(Buffer.from(html, 'utf8'), {
    name: `ticket-${ticket.number}.html`,
    description: `Transcript for ticket #${ticket.number}`,
  });

  const logChannelId = config.logChannelId ?? config.tickets?.logChannelId;
  const logChannel = logChannelId ? guild.channels.cache.get(logChannelId) : null;

  if (logChannel?.isTextBased?.()) {
    await logChannel
      .send({
        embeds: [
          new EmbedBuilder()
            .setColor(COLORS.closed)
            .setTitle(`Ticket #${ticket.number} closed`)
            .setDescription(
              `Opened by <@${ticket.userId}> (${ticket.userTag ?? ticket.userId}).\nClosed by ${by}. ${messages.length} message(s).`,
            )
            .setTimestamp(),
        ],
        files: [file],
      })
      .catch((err) => logError('Ticket transcript upload failed', err.message));
  }

  // Tell the opener before the channel disappears, so they know why.
  await client.users
    .fetch(ticket.userId)
    .then((user) =>
      user.send({
        embeds: [
          new EmbedBuilder()
            .setColor(COLORS.closed)
            .setDescription(
              `Your ticket #${ticket.number} in **${guild.name}** has been closed. Reply to this message if you need to reopen it.`,
            ),
        ],
      }),
    )
    .catch(() => {}); // Closed DMs must never block the close.

  await channel.delete(`Ticket #${ticket.number} closed by ${by}`).catch((err) => {
    logError('Ticket channel delete failed', err.message);
  });

  return { ticket, messages: messages.length, transcript: Boolean(logChannel) };
}

/** Post a persistent panel that members press to open a ticket. */
export async function sendTicketPanel(client, guild, config, channel) {
  if (!channel?.isTextBased?.()) return { error: 'That channel cannot hold the panel.' };

  const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = await import('discord.js');

  // `panelEmbeds` is an owner setting: Discord allows 10, but a panel with 10
  // embeds is a wall of text, so the dashboard caps it lower. The same setting is
  // used here so preview and send agree.
  const embeds = ticketPanelEmbeds(guild, config);

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('prism:ticket:open')
      .setLabel('Open a ticket')
      .setStyle(ButtonStyle.Primary)
      .setEmoji('🎫'),
  );

  const sent = await channel
    .send({ embeds, components: [row] })
    .catch((err) => {
      logError('Ticket panel send failed', err.message);
      return null;
    });

  return sent ? { messageId: sent.id, embeds: embeds.length } : { error: 'I could not post the panel in that channel.' };
}

/**
 * The embeds for the ticket panel, honouring the owner's embed count.
 *
 * The first embed is the explanation and is always present. Extra slots are
 * filled from `tickets.panelExtraEmbeds`, which the dashboard edits, so the
 * setting is not a number that changes nothing.
 */
export function ticketPanelEmbeds(guild, config) {
  const limit = Math.min(10, Math.max(1, Number(config.tickets?.panelEmbeds ?? 1)));
  const base = new EmbedBuilder()
    .setColor(COLORS.prism)
    .setTitle('Need help?')
    .setDescription(
      [
        'Press **Open a ticket** and PRISM will make a private channel for you and the staff team.',
        'Only you and staff can see it, so it is safe to share details there.',
      ].join('\n'),
    );

  const extras = (config.tickets?.panelExtraEmbeds ?? [])
    .filter((entry) => entry && (entry.title || entry.description))
    .slice(0, limit - 1)
    .map((entry) => {
      const embed = new EmbedBuilder();
      if (entry.title) embed.setTitle(String(entry.title).slice(0, 256));
      if (entry.description) embed.setDescription(String(entry.description).slice(0, 4096));
      return embed;
    });

  return [base, ...extras].slice(0, limit);
}

/**
 * The introduction posted inside a new ticket, honouring `introEmbeds`.
 *
 * This is separate from the panel because they are read at different moments:
 * the panel is a shop window, the introduction is the first thing the member
 * sees after asking for help.
 */
export function ticketIntroEmbeds(guild, ticket, config, member) {
  const limit = Math.min(10, Math.max(1, Number(config.tickets?.introEmbeds ?? 1)));
  const staffRoleId = config.tickets?.staffRoleId;

  const base = new EmbedBuilder()
    .setColor(COLORS.prism)
    .setTitle(`Ticket #${ticket.number}`)
    .setDescription(
      config.tickets?.introMessage ||
        [
          `Thanks for reaching out, <@${member.id}>.`,
          staffRoleId ? `<@&${staffRoleId}> has been notified.` : 'A staff member will reply soon.',
          '',
          'Describe your issue in this channel. Press **Close ticket** when it is solved.',
        ].join('\n'),
    )
    .setFooter({ text: 'One ticket per person at a time' })
    .setTimestamp();

  const extras = (config.tickets?.introExtraEmbeds ?? [])
    .filter((entry) => entry && (entry.title || entry.description))
    .slice(0, limit - 1)
    .map((entry) => {
      const embed = new EmbedBuilder();
      if (entry.title) embed.setTitle(String(entry.title).slice(0, 256));
      if (entry.description) embed.setDescription(String(entry.description).slice(0, 4096));
      return embed;
    });

  return [base, ...extras].slice(0, limit);
}
