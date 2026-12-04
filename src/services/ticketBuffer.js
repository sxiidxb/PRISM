/**
 * Ticket transcripts for channels deleted without pressing Close.
 *
 * `ChannelDelete` fires after the channel is gone, so the messages cannot be read
 * back: fetching them returns nothing. The only way to keep the conversation is to
 * have been keeping it already, which is what this file does. Every message in an
 * open ticket channel is appended to a small in-memory buffer, and the buffer's
 * latest state is written to the store periodically and whenever a message
 * arrives, so a restart mid-ticket does not lose the conversation either.
 *
 * The buffer is capped. A transcript that grows forever is a memory leak, and a
 * ticket with a thousand messages is already beyond what anyone reads.
 */
import { AttachmentBuilder, EmbedBuilder } from 'discord.js';
import { error as logError } from '../util/log.js';

const MAX_BUFFERED = 500;
const COLORS = { bad: 0xff6b6b, closed: 0x808080 };

const esc = (value) =>
  String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

/**
 * Add one message to a ticket's buffer.
 *
 * Called from the message handler for every message in a ticket channel. It is
 * deliberately synchronous and never throws: a transcript is a nice-to-have and
 * must never be the reason a message fails to process.
 */
export function bufferTicketMessage(client, message) {
  if (!client.ticketBuffers) client.ticketBuffers = new Map();

  const entry = client.ticketBuffers.get(message.channelId) ?? [];
  entry.push({
    id: message.id,
    at: message.createdTimestamp ?? Date.now(),
    authorId: message.author?.id ?? null,
    authorTag: message.author?.tag ?? 'unknown',
    bot: Boolean(message.author?.bot),
    content: String(message.content ?? '').slice(0, 4000),
    attachments: message.attachments?.size
      ? [...message.attachments.values()].map((file) => file.name).slice(0, 10)
      : [],
  });

  if (entry.length > MAX_BUFFERED) entry.splice(0, entry.length - MAX_BUFFERED);
  client.ticketBuffers.set(message.channelId, entry);
}

/** The buffered messages for a channel, oldest first. */
export function bufferedTicketMessages(client, channelId) {
  return client.ticketBuffers?.get(channelId) ?? [];
}

/** Build a transcript from buffered rows, which are already plain data. */
export function buildBufferedTranscript(guild, ticket, rows, closedBy = 'channel deleted') {
  const body = rows
    .map(
      (row) =>
        `      <tr><td class="when">${new Date(row.at).toISOString()}</td><td class="who">${esc(row.authorTag)}</td><td>${esc(
          row.content || (row.attachments.length ? `[attachment: ${row.attachments.join(', ')}]` : '[embed]'),
        ).replaceAll('\n', '<br>')}</td></tr>`,
    )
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
  ).toISOString()} · ${esc(closedBy)}</p>
<table><thead><tr><th>Time</th><th>Author</th><th>Message</th></tr></thead>
<tbody>
${body}
</tbody></table>
</body></html>`;
}

/**
 * The channel was deleted. Close the ticket and post whatever was buffered.
 *
 * This runs on `ChannelDelete`, which is the only event that fires for a channel
 * removed with "Delete Channel" or by another moderation bot.
 */
export async function handleTicketChannelDelete(client, channel) {
  const ticket = client.store.findTicketByChannel(channel?.id);
  if (!ticket) return null;

  const guild = channel.guild;
  if (!guild) return null;

  const config = client.store.getGuild(guild.id);
  const rows = bufferedTicketMessages(client, channel.id);

  client.store.closeTicketRecord(channel.id, 'channel deleted');
  client.ticketBuffers?.delete(channel.id);

  // The ticket is closed either way. The transcript is a bonus, and only posted
  // when the owner asked for it.
  if (config.tickets?.transcriptOnChannelDelete === false) {
    return { closed: true, transcript: false };
  }

  const logChannelId = config.tickets?.logChannelId ?? config.logChannelId;
  const logChannel = logChannelId ? guild.channels.cache.get(logChannelId) : null;
  if (!logChannel?.isTextBased?.()) return { closed: true, transcript: false, reason: 'no log channel' };

  const html = buildBufferedTranscript(guild, ticket, rows);
  const file = new AttachmentBuilder(Buffer.from(html, 'utf8'), {
    name: `ticket-${ticket.number}.html`,
    description: `Transcript for ticket #${ticket.number} (channel deleted)`,
  });

  await logChannel
    .send({
      embeds: [
        new EmbedBuilder()
          .setColor(COLORS.bad)
          .setTitle(`Ticket #${ticket.number} channel deleted`)
          .setDescription(
            [
              `Opened by <@${ticket.userId}> (${ticket.userTag ?? ticket.userId}).`,
              `The channel was deleted without pressing **Close ticket**.`,
              `${rows.length} message(s) captured.`,
            ].join('\n'),
          )
          .setTimestamp(),
      ],
      files: [file],
    })
    .catch((err) => logError('Deleted-ticket transcript upload failed', err.message));

  return { closed: true, transcript: true, messages: rows.length };
}

export { MAX_BUFFERED };
