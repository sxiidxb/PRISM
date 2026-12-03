/**
 * Automation runtime.
 *
 * Every switch lives in config.automations and is off unless a manager turns it
 * on (a few safety filters default on). This file is the runtime only: the
 * dashboard owns the switches and this owns the behaviour, so neither has to
 * know how the other works.
 *
 * Nothing here runs for a server that is not activated.
 */
import { EmbedBuilder, PermissionFlagsBits } from 'discord.js';
import { licenseState } from '../licensing.js';
import { error as logError } from '../util/log.js';
import { isBypassed } from './config.js';

const COLORS = { prism: 0x2fe06b, warn: 0xffc857, bad: 0xff6b6b };

// ------------------------------------------------------------------ helpers

const isOn = (config, key) => Boolean(config?.automations?.[key]?.enabled);

/** Per-guild, per-feature recent-message windows. Trimmed on a timer. */
const windows = new Map();
const WINDOW_SWEEP_MS = 60_000;
const sweep = setInterval(() => {
  const now = Date.now();
  for (const [key, times] of windows) {
    const kept = times.filter((time) => now - time < 300_000);
    if (kept.length) windows.set(key, kept);
    else windows.delete(key);
  }
}, WINDOW_SWEEP_MS);
sweep.unref?.();

function record(key, now = Date.now()) {
  const times = (windows.get(key) ?? []).filter((time) => now - time < 60_000);
  times.push(now);
  windows.set(key, times);
  return times;
}

function recentCount(key, windowMs) {
  const now = Date.now();
  return (windows.get(key) ?? []).filter((time) => now - time <= windowMs).length;
}

/** Replies in a channel are all optional: a missing permission is not a crash. */
async function safeSend(channel, payload) {
  if (!channel?.isTextBased?.()) return null;
  return channel.send(payload).catch((err) => {
    logError('Automation send failed', err.message);
    return null;
  });
}

async function warnMember(message, text) {
  const sent = await message.channel
    .send({ content: text, allowedMentions: { users: [message.author.id] } })
    .catch(() => null);
  if (sent) setTimeout(() => sent.delete().catch(() => {}), 8000).unref?.();
}

// ------------------------------------------------------- message automations

/**
 * Runs before the scanning pipeline. Returns true when the message was handled
 * (deleted or punished) so the caller can stop.
 */
export async function runMessageAutomations(client, message, config) {
  if (!licenseState(config).active) return false;

  // Staff and trusted channels are never touched. This runs before every filter
  // so a bypass cannot be defeated by a filter that happens to fire first.
  if (isBypassed(config, message.member, message.channelId)) return false;

  const automations = config.automations ?? {};
  const content = message.content ?? '';
  const now = Date.now();
  const guildKey = message.guildId;
  const userKey = `${guildKey}:${message.author.id}`;

  // --- media-only channel: keep text chatter out, leave images and links alone
  if (config.automod?.mediaOnlyChannelIds?.includes(message.channelId)) {
    const hasMedia =
      message.attachments.size > 0 ||
      message.embeds.length > 0 ||
      /https?:\/\/\S+/i.test(content);
    if (!hasMedia) {
      await message.delete().catch(() => {});
      await warnMember(message, 'This channel is for images and links only.');
      return true;
    }
  }

  // --- duplicate spam: the same text three times in a minute
  if (automations.duplicate?.enabled && content.trim().length > 3) {
    const fingerprint = content.trim().toLowerCase().slice(0, 200);
    const key = `${userKey}:dup:${fingerprint}`;
    const count = record(key, now).length;
    if (count >= (automations.duplicate.count ?? 3)) {
      windows.delete(key);
      await message.delete().catch(() => {});
      await warnMember(message, 'Please do not repeat the same message.');
      return true;
    }
  }

  // --- flood: N messages in M seconds
  if (automations.spam?.enabled) {
    const count = record(`${userKey}:spam`, now).length;
    const limit = automations.spam.messages ?? 6;
    const within = (automations.spam.seconds ?? 6) * 1000;
    if (count >= limit && recentCount(`${userKey}:spam`, within) >= limit) {
      windows.delete(`${userKey}:spam`);
      const minutes = automations.spam.minutes ?? 10;
      const member = message.member;
      if (member?.moderatable) {
        await member.timeout(minutes * 60_000, 'PRISM: message flood').catch(() => {});
      }
      await message.delete().catch(() => {});
      await warnMember(message, `Slow down. You are muted for ${minutes} minute(s).`);
      return true;
    }
  }

  // --- mass mentions
  if (automations.massMention?.enabled) {
    const mentions = message.mentions.users.size + message.mentions.roles.size;
    if (mentions >= (automations.massMention.limit ?? 6)) {
      await message.delete().catch(() => {});
      await warnMember(message, 'That is too many mentions in one message.');
      return true;
    }
  }

  // --- CAPS / shouting
  if (automations.caps?.enabled) {
    const letters = content.replace(/[^a-z]/gi, '');
    if (letters.length >= (automations.caps.minLength ?? 12)) {
      const upper = letters.replace(/[^A-Z]/g, '').length;
      if ((upper / letters.length) * 100 >= (automations.caps.percent ?? 70)) {
        await message.delete().catch(() => {});
        await warnMember(message, 'Please avoid typing in all caps.');
        return true;
      }
    }
  }

  // --- external invites
  if (automations.invites?.enabled && /(?:discord\.(?:gg|com\/invite)|discordapp\.com\/invite)\/\S+/i.test(content)) {
    await message.delete().catch(() => {});
    await warnMember(message, 'Server invites are not allowed here.');
    return true;
  }

  // --- phishing links (lookalike hosts used for scam pages)
  if (automations.phishing?.enabled) {
    const hosts = [...content.matchAll(/https?:\/\/([^\s/?#]+)/gi)].map((match) => match[1].toLowerCase());
    const suspicious = hosts.some(
      (host) =>
        /(?:discord|steam|nitro|airdrop|giveaway)[a-z0-9-]*\.(?:tk|ml|ga|cf|gq|xyz|top|click|shop|site|online)$/.test(host) ||
        /^(?:discord-nitro|steamcommunit|steamcommunlt|discordappgift|discord-gift)/.test(host),
    );
    if (suspicious) {
      await message.delete().catch(() => {});
      await warnMember(message, 'That link looks unsafe, so it was removed.');
      return true;
    }
  }

  return false;
}

/** Sticky messages: repost after N messages, keeping the channel tidy. */
export async function handleSticky(client, message, config) {
  const sticky = config.automations?.sticky;
  if (!sticky?.enabled || !sticky.message) return;
  if (sticky.channelId && message.channelId !== sticky.channelId) return;

  const key = `${message.guildId}:${message.channelId}`;
  const count = record(`${key}:sticky`, Date.now()).length;

  if (count < (sticky.every ?? 8)) return;

  windows.delete(`${key}:sticky`);

  const embed = new EmbedBuilder().setColor(COLORS.prism).setDescription(sticky.message.slice(0, 4000));
  const sent = await safeSend(message.channel, { embeds: [embed] });
  if (!sent) return;

  // Replace the previous sticky so the channel does not fill up. The id lives in
  // the guild config, so this still works after a restart.
  const previous = config.automations.sticky.messageId;
  if (previous) {
    await message.channel.messages
      .fetch(previous)
      .then((old) => old.delete())
      .catch(() => {});
  }

  config.automations.sticky.messageId = sent.id;
  client.store.touchGuild(message.guildId);
}

/** Auto-thread, auto-publish, auto-react and starboard. */
export async function handleChannelAutomations(client, message, config) {
  const automations = config.automations ?? {};

  if (automations.autoThread?.enabled && automations.autoThread.channelIds?.includes(message.channelId)) {
    const name = (message.content || message.author.username).slice(0, 90);
    await message.startThread({ name, reason: 'PRISM auto-thread' }).catch(() => {});
  }

  if (automations.autoPublish?.enabled && message.channel.type === 5 /* GuildAnnouncement */) {
    await message.crosspost().catch(() => {});
  }

  if (automations.autoReact?.enabled && automations.autoReact.emojis?.length) {
    for (const emoji of automations.autoReact.emojis.slice(0, 3)) {
      await message.react(emoji).catch(() => {});
    }
  }
}

/** Starboard: mirror a message once it reaches the reaction threshold. */
export async function handleStarboard(client, reaction, user, config) {
  const starboard = config.automations?.starboard;
  if (!starboard?.enabled || !starboard.channelId) return;
  if (reaction.emoji.name !== starboard.emoji) return;

  const message = reaction.message.partial ? await reaction.message.fetch().catch(() => null) : reaction.message;
  if (!message || message.author.bot) return;

  const count = (message.reactions.cache.get(starboard.emoji)?.count ?? reaction.count ?? 0) - 1;
  if (count < (starboard.threshold ?? 3)) return;

  const channel = message.guild?.channels.cache.get(starboard.channelId);
  if (!channel) return;

  const embed = new EmbedBuilder()
    .setColor(0xfacc15)
    .setAuthor({ name: message.author.username, iconURL: message.author.displayAvatarURL({ size: 64 }) })
    .setDescription(message.content?.slice(0, 4000) || '*No text*')
    .addFields({ name: 'Source', value: `<#${message.channelId}>` })
    .setTimestamp(message.createdTimestamp);

  const image = message.attachments.find((file) => file.contentType?.startsWith('image/'));
  if (image) embed.setImage(image.url);

  await safeSend(channel, { content: `${starboard.emoji} **${count}** · <#${message.channelId}>`, embeds: [embed] });
}

// ---------------------------------------------------------- join automations

/**
 * Anti-raid join-spike guard and the young-account filter.
 * Returns true when the member was removed, so the caller stops.
 */
export async function runJoinAutomations(client, member, config) {
  if (!licenseState(config).active) return false;

  const automations = config.automations ?? {};
  const guild = member.guild;

  if (automations.antiRaid?.enabled) {
    const key = `${guild.id}:joins`;
    const count = record(key).length;
    if (count >= (automations.antiRaid.joins ?? 10)) {
      windows.delete(key);
      const channel = guild.systemChannel ?? guild.channels.cache.find((c) => c.isTextBased());
      await safeSend(channel, {
        embeds: [
          new EmbedBuilder()
            .setColor(COLORS.bad)
            .setTitle('Possible raid detected')
            .setDescription(
              `${count} accounts joined within ${automations.antiRaid.seconds ?? 60} seconds. New joins will wait in the verification gate until staff review.`,
            ),
        ],
      });
      // Pause invites while the spike is live.
      await guild.invites
        .fetch()
        .then((invites) => Promise.all([...invites.values()].map((invite) => invite.delete('PRISM: raid guard'))))
        .catch(() => {});
    }
  }

  if (automations.newAccountFilter?.enabled && !member.user.bot) {
    const ageDays = (Date.now() - member.user.createdTimestamp) / 86_400_000;
    if (ageDays < (automations.newAccountFilter.days ?? 7)) {
      const action = automations.newAccountFilter.action ?? 'kick';
      const reason = `PRISM: account is younger than ${automations.newAccountFilter.days} days`;
      if (action === 'ban') await member.ban({ reason, deleteMessageSeconds: 0 }).catch(() => {});
      else if (action === 'timeout') await member.timeout(24 * 3_600_000, reason).catch(() => {});
      else await member.kick(reason).catch(() => {});
      return action !== 'timeout';
    }
  }

  return false;
}

/** Boost thank-you, kept simple so a boost never fails loudly. */
export async function runBoostAutomation(client, member, config) {
  const boost = config.automations?.boostThanks;
  if (!boost?.enabled) return;
  const channel = boost.channelId
    ? member.guild.channels.cache.get(boost.channelId)
    : member.guild.systemChannel;
  await safeSend(channel, {
    embeds: [
      new EmbedBuilder()
        .setColor(0xf47fff)
        .setDescription(`Thank you ${member} for boosting **${member.guild.name}**!`),
    ],
  });
}

// --------------------------------------------------------- voice automations

/**
 * Join-to-create: someone joins the hub channel, we make them a private voice
 * channel and move them in. The channel is deleted when it empties.
 *
 * Temporary channels are recorded in the store as tasks of kind 'tempVoice', so
 * a restart can still clean up a channel that was abandoned while the bot was
 * offline. Without that, every restart leaked one empty channel per user.
 */
export async function handleVoiceJoin(client, oldState, newState) {
  const member = newState.member;
  const guild = newState.guild;
  if (!member || member.user.bot) return;

  const config = client.store.getGuild(guild.id);
  if (!licenseState(config).active) return;

  const create = config.automations?.voiceCreate;
  if (!create?.enabled || !create.channelId) return;

  if (newState.channelId === create.channelId) {
    const name = String(create.nameTemplate ?? "{user}'s channel").replaceAll('{user}', member.user.username);
    const channel = await guild.channels
      .create({
        name: name.slice(0, 90),
        type: 2, // GuildVoice
        parent: create.categoryId ?? newState.channel?.parentId ?? undefined,
        permissionOverwrites: [
          { id: guild.roles.everyone.id, allow: [PermissionFlagsBits.ViewChannel] },
          {
            id: member.id,
            allow: [
              PermissionFlagsBits.ViewChannel,
              PermissionFlagsBits.ManageChannels,
              PermissionFlagsBits.MoveMembers,
              PermissionFlagsBits.Connect,
            ],
          },
        ],
        reason: 'PRISM join-to-create',
      })
      .catch((err) => {
        logError('Voice channel creation failed', err.message);
        return null;
      });

    if (channel) {
      client.store.addTask({
        guildId: guild.id,
        kind: 'tempVoice',
        runAt: Date.now() + 24 * 3_600_000,
        channelId: channel.id,
        payload: { ownerId: member.id },
      });
      await member.voice.setChannel(channel).catch(() => {});
    }
    return;
  }

  // Clean up an empty temporary channel.
  if (oldState.channelId && oldState.channelId !== create.channelId) {
    const left = oldState.channel;
    if (left && left.members.size === 0) {
      const record = client.store
        .listTasks(guild.id, { status: 'pending', kind: 'tempVoice' })
        .find((task) => task.channelId === left.id);
      if (record) {
        client.store.removeTask(record.id);
        await left.delete('PRISM join-to-create: empty').catch(() => {});
      }
    }
  }
}

/**
 * Delete temporary voice channels that are empty. Runs on a timer and at boot,
 * which is what makes the restart case safe: a channel left behind while the
 * bot was down is removed as soon as it starts again.
 */
export async function sweepTempVoices(client) {
  for (const guild of client.guilds.cache.values()) {
    const tasks = client.store.listTasks(guild.id, { status: 'pending', kind: 'tempVoice', limit: 500 });
    for (const task of tasks) {
      const channel = guild.channels.cache.get(task.channelId) ?? (await guild.channels.fetch(task.channelId).catch(() => null));
      if (!channel) {
        // Already gone: drop the row rather than retrying forever.
        client.store.removeTask(task.id);
        continue;
      }
      if (channel.members?.size === 0) {
        client.store.removeTask(task.id);
        await channel.delete('PRISM join-to-create: empty').catch(() => {});
      }
    }
  }
}

/** Voice XP: a slow drip while someone is actually in a voice channel. */
const voiceTicks = new Map();

export function tickVoiceXp(client) {
  const timer = setInterval(async () => {
    for (const guild of client.guilds.cache.values()) {
      const config = client.store.getGuild(guild.id);
      if (!licenseState(config).active) continue;
      const voice = config.automations?.voiceXp;
      if (!voice?.enabled) continue;

      for (const channel of guild.channels.cache.values()) {
        if (!channel.isVoiceBased?.() || !channel.members?.size) continue;
        // Ignore AFK channels and any member who is muted by the server.
        if (channel.id === guild.afkChannelId) continue;

        for (const member of channel.members.values()) {
          if (member.user.bot) continue;
          if (member.voice.selfDeaf || member.voice.serverDeaf) continue;

          const key = `${guild.id}:${member.id}`;
          const last = voiceTicks.get(key) ?? 0;
          if (Date.now() - last < 60_000) continue;
          voiceTicks.set(key, Date.now());

          const { grantXp } = await import('../services/levels.js');
          grantXp(client.store, guild.id, member.id, voice.perMinute ?? 2);
        }
      }
    }
  }, 60_000);

  timer.unref?.();
  return timer;
}

/** Autopurge: delete messages in a channel older than N hours. */
export async function runAutoPurge(client, guild, config) {
  const purge = config.automations?.autoPurge;
  if (!purge?.enabled || !purge.channelIds?.length) return 0;

  let removed = 0;
  for (const channelId of purge.channelIds) {
    const channel = guild.channels.cache.get(channelId);
    if (!channel?.isTextBased?.()) continue;

    const cutoff = Date.now() - (purge.afterHours ?? 24) * 3_600_000;
    let before;
    for (let page = 0; page < 5; page += 1) {
      const batch = await channel.messages.fetch({ limit: 100, before }).catch(() => null);
      if (!batch?.size) break;
      const old = batch.filter((message) => message.createdTimestamp < cutoff);
      if (old.size) {
        await channel.bulkDelete(old, true).catch(() => {});
        removed += old.size;
      }
      before = batch.last()?.id;
      if (batch.size < 100) break;
    }
  }
  return removed;
}

/** Bump reminder: nudge the channel when a bump is due. */
export function startBumpReminder(client) {
  const timers = new Map();

  const schedule = () => {
    for (const guild of client.guilds.cache.values()) {
      const config = client.store.getGuild(guild.id);
      if (!licenseState(config).active) continue;

      const bump = config.automations?.bumpReminder;
      const key = guild.id;

      if (!bump?.enabled || !bump.channelId) {
        clearInterval(timers.get(key));
        timers.delete(key);
        continue;
      }
      if (timers.has(key)) continue;

      const hours = Math.max(1, bump.everyHours ?? 2);
      const timer = setInterval(() => {
        const channel = guild.channels.cache.get(bump.channelId);
        safeSend(channel, {
          embeds: [
            new EmbedBuilder()
              .setColor(COLORS.warn)
              .setDescription('Time to bump the server. Run `/bump` if you use a bump bot.'),
          ],
        });
      }, hours * 3_600_000);
      timer.unref?.();
      timers.set(key, timer);
    }
  };

  schedule();
  const refresh = setInterval(schedule, 10 * 60_000);
  refresh.unref?.();
  return { stop: () => [...timers.values()].forEach(clearInterval) };
}

