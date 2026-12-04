/**
 * ModMail.
 *
 * A private line between a server and one person's DMs:
 *   - the person writes in DMs, PRISM posts it in a staff-only channel
 *   - staff write in that channel, PRISM DMs the person
 *   - closing writes an HTML transcript to the log channel, then removes the
 *     staff channel so nothing lingers
 *
 * Everything here is per server and only runs when the server is activated and
 * ModMail is switched on, so the bot never quietly reads DMs for an unlicensed
 * server.
 */
import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
} from 'discord.js';
import { licenseState } from '../licensing.js';
import { error as logError } from '../util/log.js';

const COLORS = { prism: 0x2fe06b, in: 0x5865f2, out: 0x2fe06b, closed: 0x808080 };

const MAX_CONTENT = 1900; // leave room for the header line inside an embed
const MAX_TRANSCRIPT = 500;

const clean = (text, max = MAX_CONTENT) => {
  const value = String(text ?? '').trim();
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
};

export const modmailEnabled = (config) =>
  Boolean(config?.modmail?.enabled && config?.modmail?.inboxChannelId);

/**
 * Where appeal notices should land.
 *
 * Appeals are not a ModMail thread - the person is banned, so they have no DM
 * conversation open. But they belong with the staff who answer ModMail, so the
 * inbox channel itself is the right place: staff already watch it, and it keeps
 * appeals out of the moderation log where they would be lost among case spam.
 */
export function modmailStaffChannel(client, guild, config) {
  if (!modmailEnabled(config)) return null;
  const channel =
    guild.channels.cache.get(config.modmail.inboxChannelId) ??
    null;
  if (!channel || !channel.isTextBased()) return null;
  return channel;
}

/** The staff channel for a thread, if it still exists and we can see it. */
function threadChannel(client, thread) {
  const guild = client.guilds.cache.get(thread.guildId);
  if (!guild) return null;
  const channel = guild.channels.cache.get(thread.channelId);
  if (!channel || !channel.isTextBased()) return null;
  return { guild, channel };
}

/**
 * Create the staff channel for a thread, or return the one that already exists.
 * The person is not in the server, so the channel is staff-only.
 */
export async function openThread(client, guild, user, config, { reason = null } = {}) {
  const existing = client.store.findOpenModmail(guild.id, user.id);
  if (existing) return { thread: existing, created: false };

  const inbox =
    guild.channels.cache.get(config.modmail.inboxChannelId) ??
    (await guild.channels.fetch(config.modmail.inboxChannelId).catch(() => null));

  if (!inbox || !inbox.isTextBased()) {
    return { thread: null, created: false, error: 'The ModMail inbox channel is missing. Pick a new one in the dashboard.' };
  }

  const staffRoleId = config.modmail.staffRoleId;
  const staffRole = staffRoleId ? guild.roles.cache.get(staffRoleId) : null;

  const safeName =
    String(user.username ?? 'user')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '')
      .slice(0, 18) || 'user';

  const overwrites = [
    { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
    {
      id: client.user.id,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.EmbedLinks,
        PermissionFlagsBits.AttachFiles,
        PermissionFlagsBits.ManageChannels,
      ],
    },
  ];

  if (staffRole) {
    overwrites.push({
      id: staffRole.id,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory,
      ],
    });
  }

  let channel;
  try {
    channel = await guild.channels.create({
      name: `modmail-${safeName}`,
      type: ChannelType.GuildText,
      parent: inbox.parentId ?? undefined,
      permissionOverwrites: overwrites,
      topic: `ModMail with ${user.tag ?? user.username} · ${user.id}`,
      reason: `ModMail opened by ${user.tag ?? user.username}`,
    });
  } catch (err) {
    logError('ModMail channel creation failed', err.message);
    return { thread: null, created: false, error: 'I could not create the ModMail channel. Check my Manage Channels permission.' };
  }

  const thread = client.store.addModmailThread({
    guildId: guild.id,
    userId: user.id,
    userTag: user.tag ?? user.username,
    channelId: channel.id,
  });
  config.modmail.openThreads = (config.modmail.openThreads ?? 0) + 1;
  client.store.touchGuild(guild.id);

  const embed = new EmbedBuilder()
    .setColor(COLORS.prism)
    .setTitle('New ModMail')
    .setDescription(
      `${user} started a conversation.\n\n**Reply** by typing in this channel, or use \`/mm-reply\`.\n**Close** with the button below or \`/mm-close\`.`,
    )
    .addFields({ name: 'Account', value: `\`${user.id}\``, inline: true })
    .setFooter({ text: `Thread #${thread.id}` })
    .setTimestamp();

  if (reason) embed.addFields({ name: 'Opened from', value: clean(reason, 200) });

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('prism:modmail:close').setLabel('Close thread').setStyle(ButtonStyle.Danger),
  );

  await channel
    .send({ embeds: [embed], components: [row], allowedMentions: { parse: [] } })
    .catch((err) => logError('ModMail welcome failed', err.message));

  return { thread, created: true };
}

/** Send the user the greeting exactly once, on their first message. */
async function greet(client, guild, user, config) {
  const text = clean(
    String(config.modmail.greeting ?? '').replaceAll('{server}', guild.name).replaceAll('{user}', user.username),
    1500,
  );
  if (!text) return;
  await user
    .send({ content: text, allowedMentions: { parse: [] } })
    .catch(() => {});
}

/** Relay one DM from the user into the staff channel. */
export async function relayUserMessage(client, message) {
  const user = message.author;

  // Already talking to a server? Route straight there.
  const open = client.store.findOpenModmailForUser(user.id).filter((thread) => {
    const guild = client.guilds.cache.get(thread.guildId);
    return guild && licenseState(client.store.getGuild(guild.id)).active;
  });

  if (open.length === 0) {
    await offerServerPicker(client, message);
    return;
  }

  if (open.length === 1) {
    const thread = open[0];
    await deliverUserMessage(client, message, client.guilds.cache.get(thread.guildId), thread);
    return;
  }

  // Several open threads: ask which server they mean. Kept to five buttons.
  const rows = [];
  const row = new ActionRowBuilder();
  for (const thread of open.slice(0, 5)) {
    const guild = client.guilds.cache.get(thread.guildId);
    if (!guild) continue;
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`prism:modmail:pick:${guild.id}`)
        .setLabel(guild.name.slice(0, 80))
        .setStyle(ButtonStyle.Secondary),
    );
  }
  rows.push(row);

  await user
    .send({
      content: 'You have open conversations in more than one server. Which one is this about?',
      components: rows,
    })
    .catch(() => {});
}

async function deliverUserMessage(client, message, guild, thread) {
  const config = client.store.getGuild(guild.id);
  if (!modmailEnabled(config)) return;

  let target = thread;
  if (!target) {
    const opened = await openThread(client, guild, message.author, config);
    if (!opened.thread) return;
    target = opened.thread;
  }

  const found = threadChannel(client, target);
  if (!found) {
    // Channel was deleted by hand; reopen so the person is not left waiting.
    client.store.closeModmail(target.id);
    const reopened = await openThread(client, guild, message.author, config, { reason: 'previous channel removed' });
    if (!reopened.thread) return;
    target = reopened.thread;
  }

  const channel = threadChannel(client, target)?.channel;
  if (!channel) return;

  const embed = new EmbedBuilder()
    .setColor(COLORS.in)
    .setAuthor({ name: message.author.tag ?? message.author.username, iconURL: message.author.displayAvatarURL({ size: 64 }) })
    .setDescription(clean(message.content || '*No text*'))
    .setFooter({ text: `Thread #${target.id}` })
    .setTimestamp(message.createdTimestamp);

  const files = [...message.attachments.values()]
    .filter((attachment) => attachment.size < 8 * 1024 * 1024)
    .slice(0, 5)
    .map((attachment) => attachment.url);

  if (files.length) embed.addFields({ name: 'Attachments', value: files.join('\n').slice(0, 1000) });

  await channel
    .send({ embeds: [embed], allowedMentions: { parse: [] } })
    .catch((err) => logError('ModMail relay to staff failed', err.message));

  client.store.touchModmail(target.id);
}

/** Relay a staff channel message back to the person's DMs. */
export async function relayStaffMessage(client, message) {
  if (message.author.bot || message.system) return;

  const thread = client.store.findModmailByChannel(message.channelId);
  if (!thread) return;

  const guild = client.guilds.cache.get(thread.guildId);
  if (!guild) return;

  const config = client.store.getGuild(guild.id);
  if (!modmailEnabled(config)) return;

  const user = await client.users.fetch(thread.userId).catch(() => null);
  if (!user) {
    await message.reply({ content: 'That person is no longer reachable on Discord.', allowedMentions: { parse: [] } }).catch(() => {});
    return;
  }

  const anonymous = Boolean(config.modmail.anonymous);
  const author = anonymous ? 'Staff' : message.member?.displayName ?? message.author.username;

  const embed = new EmbedBuilder()
    .setColor(COLORS.out)
    .setAuthor({ name: `${author} · ${guild.name}` })
    .setDescription(clean(message.content || '*No text*'))
    .setTimestamp();

  const files = [...message.attachments.values()]
    .filter((attachment) => attachment.size < 8 * 1024 * 1024)
    .slice(0, 5)
    .map((attachment) => attachment.url);
  if (files.length) embed.addFields({ name: 'Attachments', value: files.join('\n').slice(0, 1000) });

  const sent = await user
    .send({
      embeds: [embed],
      allowedMentions: { parse: [] },
      // A reply target so the person can answer without retyping anything.
      content: undefined,
    })
    .catch(() => null);

  if (!sent) {
    await message
      .reply({ content: 'I could not DM that person. They may have DMs closed.', allowedMentions: { parse: [] } })
      .catch(() => {});
    return;
  }

  // A quiet tick so staff can see the DM left the building, unless anonymous.
  if (!anonymous) {
    await message.react('✅').catch(() => {});
  }
  client.store.touchModmail(thread.id);
}

/** Close a thread: transcript to the log channel, then remove the channel. */
export async function closeThread(client, thread, { by = null, reason = null, deleteChannel = true } = {}) {
  const found = threadChannel(client, thread);
  const guild = found?.guild ?? client.guilds.cache.get(thread.guildId);
  if (!guild) {
    client.store.closeModmail(thread.id);
    return { closed: true };
  }

  const config = client.store.getGuild(guild.id);
  const channel = found?.channel ?? null;

  let transcript = null;
  if (channel) {
    try {
      const messages = await channel.messages.fetch({ limit: MAX_TRANSCRIPT });
      transcript = buildTranscript(guild, thread, [...messages.values()].reverse(), by);
    } catch (err) {
      logError('ModMail transcript fetch failed', err.message);
    }
  }

  client.store.closeModmail(thread.id);
  config.modmail.openThreads = Math.max(0, (config.modmail.openThreads ?? 1) - 1);
  client.store.touchGuild(guild.id);

  const logId = config.modmail.logChannelId;
  const logChannel =
    (logId && guild.channels.cache.get(logId)) ??
    (config.modmail.inboxChannelId && guild.channels.cache.get(config.modmail.inboxChannelId)) ??
    null;

  if (transcript && logChannel?.isTextBased()) {
    const file = new AttachmentBuilder(Buffer.from(transcript, 'utf8'), {
      name: `modmail-${thread.id}-${thread.userId}.html`,
    });
    const embed = new EmbedBuilder()
      .setColor(COLORS.closed)
      .setTitle(`ModMail #${thread.id} closed`)
      .setDescription(
        `${thread.userTag ?? `<@${thread.userId}>`}${by ? ` · closed by ${by}` : ''}${
          reason ? `\n${clean(reason, 300)}` : ''
        }`,
      )
      .setTimestamp();
    await logChannel.send({ embeds: [embed], files: [file], allowedMentions: { parse: [] } }).catch(() => {});
  }

  if (channel && deleteChannel) {
    await channel.delete(`ModMail closed${by ? ` by ${by}` : ''}`).catch(() => {});
  } else if (channel) {
    await channel
      .send({ content: `Thread closed${by ? ` by ${by}` : ''}.`, allowedMentions: { parse: [] } })
      .catch(() => {});
  }

  return { closed: true, transcript: Boolean(transcript) };
}

/** Tell the person their thread is closed, without leaking staff internals. */
export async function notifyClosed(client, thread, guild) {
  const config = guild ? client.store.getGuild(guild.id) : null;
  const user = await client.users.fetch(thread.userId).catch(() => null);
  if (!user) return;
  const text =
    config?.modmail?.closeMessage ||
    'This conversation has been closed. Send another message if you need help again.';
  await user.send({ content: clean(text, 1500), allowedMentions: { parse: [] } }).catch(() => {});
}

export function buildTranscript(guild, thread, messages, by = null) {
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
<title>ModMail #${thread.id} · ${esc(guild.name)}</title>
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
<h1>ModMail #${thread.id} - ${esc(guild.name)}</h1>
<p class="meta">User ${esc(thread.userTag ?? thread.userId)} (${esc(thread.userId)}) · opened ${new Date(
    thread.createdAt,
  ).toISOString()}${by ? ` · closed by ${esc(by)}` : ''}</p>
<table><thead><tr><th>Time</th><th>Author</th><th>Message</th></tr></thead>
<tbody>
${rows || '<tr><td colspan="3">No messages.</td></tr>'}
</tbody></table>
</body></html>`;
}

/**
 * A DM to a person with no open thread. Show every active server they could
 * write to, so a first message never silently goes nowhere.
 */
export async function offerServerPicker(client, message) {
  const user = message.author;
  const options = [];

  for (const guild of client.guilds.cache.values()) {
    const config = client.store.getGuild(guild.id);
    if (!modmailEnabled(config)) continue;
    if (!licenseState(config).active) continue;
    if (config.modmail.blockedUserIds?.includes(user.id)) continue;
    const member = guild.members.cache.get(user.id) ?? (await guild.members.fetch(user.id).catch(() => null));
    if (member) options.push(guild);
    if (options.length >= 5) break;
  }

  if (options.length === 0) {
    await user
      .send({
        content:
          'You do not have an open ModMail conversation, and I could not find a server where you are a member with ModMail switched on.',
        allowedMentions: { parse: [] },
      })
      .catch(() => {});
    return;
  }

  if (options.length === 1) {
    const guild = options[0];
    const config = client.store.getGuild(guild.id);
    const opened = await openThread(client, guild, user, config, { reason: 'first DM' });
    if (!opened.thread) {
      await user.send({ content: opened.error ?? 'Could not open a conversation.', allowedMentions: { parse: [] } }).catch(() => {});
      return;
    }
    await greet(client, guild, user, config);
    await deliverUserMessage(client, message, guild, opened.thread);
    return;
  }

  const row = new ActionRowBuilder();
  for (const guild of options) {
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`prism:modmail:pick:${guild.id}`)
        .setLabel(guild.name.slice(0, 80))
        .setStyle(ButtonStyle.Secondary),
    );
  }

  await user
    .send({
      content: 'Which server would you like to contact?',
      components: [row],
      allowedMentions: { parse: [] },
    })
    .catch(() => {});
}
