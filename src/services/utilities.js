/**
 * Small utilities and engagement helpers.
 *
 * Everything here is deliberately a function rather than a command: the slash
 * command, the dashboard route and the scheduler all call the same code, so the
 * message a member sees does not depend on which door they came through.
 */
import {
  ActionRowBuilder,
  ChannelType,
  EmbedBuilder,
  PermissionFlagsBits,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
} from 'discord.js';
import { moduleTheme } from './presets.js';
import { buildAnnouncementCard } from './cards.js';
import { error as logError } from '../util/log.js';

const accent = (config, module = 'announcements') =>
  Number.parseInt(moduleTheme(config, module).accent.replace('#', ''), 16) || 0x2fe06b;

// ------------------------------------------------------------------ embeds

/**
 * Register a saved embed template.
 *
 * The dashboard builds these and `/embed` posts them. A template is plain data:
 * title, description, colour, fields and a footer. Discord's own limits are
 * enforced here rather than at send time, so the owner sees the problem while
 * editing instead of when a member is waiting.
 */
export const EMBED_LIMITS = {
  title: 256,
  description: 4096,
  fieldName: 256,
  fieldValue: 1024,
  fields: 25,
  footer: 2048,
};

export function validateEmbedTemplate(input = {}) {
  const problems = [];
  const title = String(input.title ?? '');
  const description = String(input.description ?? '');
  const fields = Array.isArray(input.fields) ? input.fields : [];
  const footer = String(input.footer ?? '');

  if (!title.trim() && !description.trim() && !fields.length) {
    problems.push('An embed needs a title, a description or at least one field.');
  }
  if (title.length > EMBED_LIMITS.title) problems.push(`Title is over ${EMBED_LIMITS.title} characters.`);
  if (description.length > EMBED_LIMITS.description) {
    problems.push(`Description is over ${EMBED_LIMITS.description} characters.`);
  }
  if (fields.length > EMBED_LIMITS.fields) problems.push(`More than ${EMBED_LIMITS.fields} fields.`);
  if (footer.length > EMBED_LIMITS.footer) problems.push(`Footer is over ${EMBED_LIMITS.footer} characters.`);

  for (const [index, field] of fields.entries()) {
    if (!String(field?.name ?? '').trim()) problems.push(`Field ${index + 1} has no name.`);
    if (String(field?.value ?? '').length > EMBED_LIMITS.fieldValue) {
      problems.push(`Field ${index + 1} is over ${EMBED_LIMITS.fieldValue} characters.`);
    }
  }

  return problems;
}

export function buildEmbedFromTemplate(template = {}, config = null) {
  const embed = new EmbedBuilder();
  if (template.title) embed.setTitle(String(template.title).slice(0, EMBED_LIMITS.title));
  if (template.description) embed.setDescription(String(template.description).slice(0, EMBED_LIMITS.description));
  if (template.footer) embed.setFooter({ text: String(template.footer).slice(0, EMBED_LIMITS.footer) });

  // A theme accent wins over a stored colour, so a palette change restyles every
  // saved embed instead of leaving them on the old colour.
  if (config) embed.setColor(accent(config, template.section ?? 'announcements'));
  else if (/^#?[0-9a-f]{6}$/i.test(String(template.color ?? ''))) {
    embed.setColor(Number.parseInt(String(template.color).replace('#', ''), 16));
  }

  const fields = (Array.isArray(template.fields) ? template.fields : [])
    .filter((field) => String(field?.name ?? '').trim())
    .slice(0, EMBED_LIMITS.fields)
    .map((field) => ({
      name: String(field.name).slice(0, EMBED_LIMITS.fieldName),
      value: String(field.value ?? '').slice(0, EMBED_LIMITS.fieldValue) || '\u200b',
      inline: Boolean(field.inline),
    }));
  if (fields.length) embed.addFields(fields);

  return embed;
}

// ------------------------------------------------------------------ search

/**
 * Search the server for a member, a channel or a role.
 *
 * This is a lookup over what the bot can already see, not a web search and not an
 * AI answer. Results are grouped so "apple" can be the member Apple and the
 * channel #apple at the same time.
 */
export function searchServer(guild, query, { limit = 5 } = {}) {
  const term = String(query ?? '').trim().toLowerCase();
  if (!term) return { members: [], channels: [], roles: [], emojis: [] };

  const matches = (value) => String(value ?? '').toLowerCase().includes(term);

  const members = [...guild.members.cache.values()]
    .filter((member) => matches(member.user?.username) || matches(member.displayName) || member.id === term)
    .slice(0, limit)
    .map((member) => ({
      id: member.id,
      label: member.user?.tag ?? member.displayName ?? member.id,
      detail: member.displayName && member.displayName !== member.user?.username ? `(${member.displayName})` : '',
    }));

  const channels = [...guild.channels.cache.values()]
    .filter((channel) => matches(channel.name) || channel.id === term)
    .slice(0, limit)
    .map((channel) => ({ id: channel.id, label: `#${channel.name}`, detail: channel.isVoiceBased?.() ? 'voice' : 'text' }));

  const roles = [...guild.roles.cache.values()]
    .filter((role) => role.id !== guild.id && (matches(role.name) || role.id === term))
    .slice(0, limit)
    .map((role) => ({ id: role.id, label: role.name, detail: `${role.members?.size ?? 0} member(s)` }));

  const emojis = [...(guild.emojis?.cache?.values?.() ?? [])]
    .filter((emoji) => matches(emoji.name))
    .slice(0, limit)
    .map((emoji) => ({ id: emoji.id, label: `:${emoji.name}:`, detail: emoji.animated ? 'animated' : 'static' }));

  return { members, channels, roles, emojis };
}

// ---------------------------------------------------------------- counters

/**
 * Which number a counter shows.
 *
 * `type` is one of the values below. A "social" counter uses `value`, which is a
 * number the owner updates from the dashboard: without an API key for that
 * platform there is nothing real to read, and inventing one would be a lie on a
 * public channel name.
 */
export const COUNTER_TYPES = [
  { id: 'members', label: 'Members' },
  { id: 'humans', label: 'Humans (no bots)' },
  { id: 'online', label: 'Members online' },
  { id: 'bots', label: 'Bots' },
  { id: 'channels', label: 'Channels' },
  { id: 'roles', label: 'Roles' },
  { id: 'boosts', label: 'Boosts' },
  { id: 'social', label: 'Social (a number you set)' },
];

export const COUNTER_TYPE_IDS = COUNTER_TYPES.map((entry) => entry.id);

export function counterValue(guild, counter) {
  switch (counter?.type) {
    case 'humans':
      return Math.max(0, (guild.memberCount ?? 0) - (guild.members?.cache?.filter((m) => m.user?.bot).size ?? 0));
    case 'online':
      return guild.approximatePresenceCount ?? guild.members?.cache?.filter((m) => m.presence?.status !== 'offline').size ?? 0;
    case 'bots':
      return guild.members?.cache?.filter((m) => m.user?.bot).size ?? 0;
    case 'channels':
      return guild.channels?.cache?.size ?? 0;
    case 'roles':
      return Math.max(0, (guild.roles?.cache?.size ?? 1) - 1);
    case 'boosts':
      return guild.premiumSubscriptionCount ?? 0;
    case 'social':
      return Math.max(0, Number(counter.value ?? 0));
    case 'members':
    default:
      return guild.memberCount ?? 0;
  }
}

/** The channel name for a counter: `{n}` is the number, `{label}` the name. */
export function counterName(counter, value) {
  const template = String(counter?.template || '{label}: {n}');
  return template
    .replaceAll('{n}', String(value))
    .replaceAll('{label}', String(counter?.label ?? counter?.type ?? 'Counter'))
    .slice(0, 100);
}

/**
 * Rewrite every counter channel whose name is out of date.
 *
 * Discord rate-limits channel renames hard (twice per 10 minutes per channel), so
 * a value is only written when it actually changed. Returns how many were
 * renamed, which is what the scheduler logs.
 */
export async function refreshCounters(client, guild, config) {
  if (!config?.counters?.enabled) return 0;
  const counters = config.counters.channels ?? [];
  if (!counters.length) return 0;

  let renamed = 0;
  for (const counter of counters) {
    if (!counter?.channelId) continue;
    const channel = guild.channels.cache.get(counter.channelId);
    if (!channel) continue;

    const value = counterValue(guild, counter);
    const wanted = counterName({ ...counter, value }, value);
    if (channel.name === wanted) continue;

    const ok = await channel
      .setName(wanted, 'PRISM counter')
      .then(() => true)
      .catch((err) => {
        logError('Counter rename failed', err.message);
        return false;
      });
    if (ok) renamed += 1;
  }

  return renamed;
}

// ----------------------------------------------------------- temp channels

/**
 * Create a temporary text channel.
 *
 * Recorded as a task so a restart can still delete it. Returns the channel, or an
 * error string, so both the command and the dashboard can report the real reason.
 */
export async function createTempChannel({ client, guild, member, name, minutes, categoryId = null }) {
  const config = client.store.getGuild(guild.id);
  if (!config.tempChannels?.enabled) return { error: 'Temporary channels are switched off for this server.' };

  const me = guild.members.me;
  if (!me?.permissions?.has?.(PermissionFlagsBits.ManageChannels)) {
    return { error: 'I need Manage Channels to make a temporary channel.' };
  }

  const safe = String(name || `${member.user.username}-temp`)
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 80) || 'temp-channel';

  const category = categoryId ? guild.channels.cache.get(categoryId) : null;

  let channel;
  try {
    channel = await guild.channels.create({
      name: safe,
      type: ChannelType.GuildText,
      parent: category?.type === ChannelType.GuildCategory ? category.id : undefined,
      topic: `Temporary channel for ${member.user.tag}. Deletes itself.`,
      reason: `PRISM temporary channel for ${member.user.tag}`,
      permissionOverwrites: [
        {
          id: member.id,
          allow: [
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.SendMessages,
            PermissionFlagsBits.ReadMessageHistory,
            PermissionFlagsBits.ManageMessages,
          ],
        },
      ],
    });
  } catch (err) {
    logError('Temp channel creation failed', err.message);
    return { error: 'Discord refused to create the channel. Check my Manage Channels permission.' };
  }

  const lifespan = Math.max(1, Math.min(10_080, Number(minutes) || config.tempChannels.defaultMinutes || 60));

  client.store.addTask({
    guildId: guild.id,
    kind: 'tempChannel',
    runAt: Date.now() + lifespan * 60_000,
    channelId: channel.id,
    payload: { ownerId: member.id, minutes: lifespan },
    createdBy: member.id,
  });

  return { channel, minutes: lifespan };
}

/** Delete every temporary channel whose time is up. Called by the scheduler. */
export async function sweepTempChannels(client, now = Date.now()) {
  let removed = 0;
  // Temporary rows are excluded from the normal post queue, so they are read
  // directly rather than through `dueTasks`.
  const due = client.store.data.tasks.filter(
    (task) => task.kind === 'tempChannel' && task.status === 'pending' && task.runAt <= now,
  );

  for (const task of due) {
    const guild = client.guilds.cache.get(task.guildId);
    if (!guild) {
      client.store.removeTask(task.id);
      continue;
    }

    const channel = guild.channels.cache.get(task.channelId);
    if (!channel) {
      client.store.removeTask(task.id);
      continue;
    }

    await channel
      .send({ content: 'This temporary channel has expired. Deleting it now.' })
      .catch(() => {});
    await channel.delete('PRISM temporary channel expired').catch((err) => logError('Temp channel delete failed', err.message));
    client.store.removeTask(task.id);
    removed += 1;
  }
  return removed;
}

// ---------------------------------------------------------- timed messages

/**
 * Create a repeating post.
 *
 * `minutes` is the interval. The row is a normal task with `repeats`, so the
 * existing worker reschedules it after every send and a restart resumes it.
 */
export function createTimedMessage({ client, guild, channelId, text, minutes, title = null, createdBy = null }) {
  const config = client.store.getGuild(guild.id);
  if (!config.timedMessages?.enabled) return { error: 'Timed messages are switched off for this server.' };

  const interval = Math.max(5, Math.min(43_200, Number(minutes) || 60));
  const channel = guild.channels.cache.get(channelId);
  if (!channel?.isTextBased?.()) return { error: 'Pick a text channel for the timed message.' };
  if (!String(text ?? '').trim()) return { error: 'A timed message needs some text.' };

  const task = client.store.addTask({
    guildId: guild.id,
    kind: 'timedMessage',
    runAt: Date.now() + interval * 60_000,
    channelId,
    payload: { text: String(text).slice(0, 1900), title: title ? String(title).slice(0, 200) : null },
    createdBy,
    repeats: interval * 60_000,
  });

  return { task, minutes: interval };
}

// --------------------------------------------------------------- birthdays

export function isValidMonthDay(month, day) {
  const m = Number(month);
  const d = Number(day);
  if (!Number.isInteger(m) || !Number.isInteger(d)) return false;
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  // Reject days that do not exist in that month, using a leap year so 29 Feb is
  // allowed and 31 April is not.
  const date = new Date(Date.UTC(2024, m - 1, d));
  return date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/**
 * Post birthday messages for today.
 *
 * Called by the scheduler once a day. It is idempotent per day: the store records
 * the last date posted, so a restart at 23:50 does not wish everyone again.
 */
export async function runBirthdays(client, now = Date.now()) {
  const date = new Date(now);
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  const stamp = `${date.getUTCFullYear()}-${month}-${day}`;

  let posted = 0;
  for (const guildId of client.store.allGuildIds()) {
    const config = client.store.getGuild(guildId);
    if (!config.birthdays?.enabled || !config.birthdays.channelId) continue;
    if (config.birthdays.lastPostedOn === stamp) continue;

    // Mark before sending so a slow send cannot double-post on the next tick.
    config.birthdays.lastPostedOn = stamp;
    client.store.touchGuild(guildId);

    const guild = client.guilds.cache.get(guildId);
    const channel = guild?.channels?.cache?.get(config.birthdays.channelId);
    if (!channel?.isTextBased?.()) continue;

    const people = client.store.birthdaysOn(guildId, month, day);
    if (!people.length) continue;

    const text = String(config.birthdays.message || 'Happy birthday {user}! 🎂').replaceAll(
      '{user}',
      people.map((id) => `<@${id}>`).join(', '),
    );

    await channel
      .send({ content: text, allowedMentions: { users: people } })
      .then(() => {
        posted += 1;
      })
      .catch(() => {});
  }

  return posted;
}

// ------------------------------------------------------------ achievements

/**
 * The achievement catalogue.
 *
 * Each entry has a `check` that takes what the bot already knows, so unlocking is
 * a pure decision rather than a pile of `if`s spread across handlers. Adding an
 * achievement is adding one object here.
 */
export const ACHIEVEMENTS = [
  { key: 'first-message', label: 'First word', description: 'Sent your first counted message.', check: ({ level }) => (level?.messages ?? 0) >= 1 },
  { key: 'chatty', label: 'Chatty', description: 'Sent 100 counted messages.', check: ({ level }) => (level?.messages ?? 0) >= 100 },
  { key: 'level-5', label: 'Settling in', description: 'Reached level 5.', check: ({ level }) => (level?.level ?? 0) >= 5 },
  { key: 'level-10', label: 'Regular', description: 'Reached level 10.', check: ({ level }) => (level?.level ?? 0) >= 10 },
  { key: 'level-25', label: 'Fixture', description: 'Reached level 25.', check: ({ level }) => (level?.level ?? 0) >= 25 },
  { key: 'level-50', label: 'Cornerstone', description: 'Reached level 50.', check: ({ level }) => (level?.level ?? 0) >= 50 },
  { key: 'rich', label: 'Points hoarder', description: 'Held 1,000 points at once.', check: ({ level }) => (level?.points ?? 0) >= 1_000 },
  { key: 'inviter', label: 'Recruiter', description: 'Invited 5 people.', check: ({ invites }) => (invites ?? 0) >= 5 },
  { key: 'super-inviter', label: 'Ambassador', description: 'Invited 25 people.', check: ({ invites }) => (invites ?? 0) >= 25 },
];

export const ACHIEVEMENT_KEYS = ACHIEVEMENTS.map((entry) => entry.key);

/**
 * Unlock whatever this member now qualifies for, and return the new ones.
 *
 * The caller announces them; this only records. That keeps the "did the state
 * change" decision out of the message path, where it is easy to double-announce
 * two achievements in a row.
 */
export function checkAchievements(client, guildId, userId) {
  const config = client.store.getGuild(guildId);
  if (!config.achievements?.enabled) return [];

  const level = client.store.levelForUser(guildId, userId);
  const invites = client.store.inviteCount(guildId, userId);
  const context = { level, invites, config };
  const unlocked = [];

  for (const achievement of ACHIEVEMENTS) {
    let earned = false;
    try {
      earned = Boolean(achievement.check(context));
    } catch {
      earned = false;
    }
    if (!earned) continue;
    if (client.store.unlockAchievement(guildId, userId, achievement.key)) unlocked.push(achievement);
  }

  return unlocked;
}

// ----------------------------------------------------------- invite tracker

/**
 * Work out who invited a new member by diffing the invite uses.
 *
 * Discord does not tell a bot who invited someone, so the standard trick is to
 * snapshot `uses` before a join and compare after. That needs a cached snapshot,
 * which is why the snapshot is refreshed on every join and on boot.
 */
export function diffInvites(before, after) {
  const counts = new Map();
  for (const invite of after) {
    const prior = before.get(invite.code) ?? 0;
    const used = (invite.uses ?? 0) - prior;
    if (used > 0) counts.set(invite.code, { invite, used });
  }
  return counts;
}

export async function snapshotInvites(guild) {
  const invites = await guild.invites.fetch().catch(() => null);
  const map = new Map();
  if (!invites) return map;
  for (const invite of invites.values()) {
    map.set(invite.code, invite.uses ?? 0);
  }
  return map;
}

/**
 * Attribute a join and return who invited them, if it can be worked out.
 *
 * `vanity` codes and single-use invites both appear here. When two invites were
 * used at once the busiest one is chosen, which is a best guess and is reported
 * as one rather than presented as certainty.
 */
export async function trackInvite({ client, guild, member, before }) {
  const config = client.store.getGuild(guild.id);
  if (!config.inviteTracker?.enabled) return null;

  const after = await guild.invites.fetch().catch(() => null);
  if (!after || !before) return null;

  const changes = diffInvites(before, [...after.values()]);
  if (!changes.size) return { inviterId: null, reason: 'no-invite-change' };

  // The invite with the largest jump is the one most likely used.
  const [code, { invite }] = [...changes.entries()].sort((a, b) => b[1].used - a[1].used)[0];
  const inviterId = invite.inviter?.id ?? null;
  if (!inviterId) return { inviterId: null, reason: 'unknown-inviter' };

  const result = client.store.recordInvite(guild.id, inviterId, member.id, code);

  const logChannelId = config.inviteTracker.logChannelId;
  const channel = logChannelId ? guild.channels.cache.get(logChannelId) : null;
  if (channel?.isTextBased?.()) {
    await channel
      .send({
        embeds: [
          new EmbedBuilder()
            .setColor(accent(config, 'welcome'))
            .setDescription(
              `<@${member.id}> joined. Invited by <@${inviterId}> (${result.count} total) via \`${code}\`.`,
            )
            .setTimestamp(),
        ],
        allowedMentions: { parse: [] },
      })
      .catch(() => {});
  }

  return { inviterId, code, count: result.count, counted: result.counted };
}

// --------------------------------------------------------- reaction roles

/**
 * Build the message for a reaction-role panel.
 *
 * A select menu is used rather than raw reactions: reactions need a cache entry
 * per message and break quietly when the message is old or the bot restarts
 * mid-reaction. A menu works from the custom id alone.
 */
export function buildRolePanel({ panel, guild, config }) {
  const roles = (panel.roles ?? [])
    .map((roleId) => guild.roles.cache.get(roleId))
    .filter((role) => role && !role.managed)
    .slice(0, 25);

  const embed = new EmbedBuilder()
    .setColor(accent(config, 'roles'))
    .setTitle(panel.title || 'Pick your roles')
    .setDescription(panel.description || 'Choose from the menu below. Pick again to remove a role.');

  if (!roles.length) {
    return { embeds: [embed.setDescription('No roles are configured for this panel yet.')], components: [] };
  }

  const menu = new StringSelectMenuBuilder()
    .setCustomId(`prism:roles:pick:${panel.id}`)
    .setPlaceholder('Choose a role')
    .setMinValues(0)
    .setMaxValues(roles.length)
    .addOptions(
      roles.map((role) =>
        new StringSelectMenuOptionBuilder()
          .setLabel(role.name.slice(0, 100))
          .setValue(role.id)
          .setDescription(`Toggle ${role.name}`.slice(0, 100)),
      ),
    );

  return { embeds: [embed], components: [new ActionRowBuilder().addComponents(menu)] };
}

/**
 * Apply a member's select-menu choice: the values are the roles they want, so
 * anything else on the panel is removed. That makes the menu a set of toggles
 * rather than a pile of additive grants.
 */
export async function applyRoleSelection({ guild, member, panel, selected }) {
  const wanted = new Set(selected ?? []);
  const panelRoles = (panel.roles ?? []).filter((roleId) => guild.roles.cache.has(roleId));

  const added = [];
  const removed = [];
  const errors = [];

  for (const roleId of panelRoles) {
    const role = guild.roles.cache.get(roleId);
    const has = member.roles.cache.has(roleId);
    const wants = wanted.has(roleId);

    if (wants && !has) {
      if (role.position >= (guild.members.me?.roles?.highest?.position ?? 0)) {
        errors.push({ roleId, message: `${role.name} is above my role.` });
        continue;
      }
      await member.roles.add(roleId, 'PRISM reaction role').then(() => added.push(roleId)).catch((err) => {
        errors.push({ roleId, message: err.message });
      });
    } else if (!wants && has) {
      await member.roles.remove(roleId, 'PRISM reaction role').then(() => removed.push(roleId)).catch((err) => {
        errors.push({ roleId, message: err.message });
      });
    }
  }

  return { added, removed, errors };
}

// --------------------------------------------------------- announcement card

/** Post an announcement through the card renderer, so the theme is respected. */
export async function postAnnouncement({ guild, channel, config, title, body, author }) {
  if (!channel?.isTextBased?.()) return { error: 'That channel cannot hold an announcement.' };
  const payload = buildAnnouncementCard({ guild, config, title, body, author });

  const message = await channel.send(payload).catch((err) => {
    logError('Announcement send failed', err.message);
    return null;
  });

  return message ? { message } : { error: 'I could not post in that channel.' };
}
