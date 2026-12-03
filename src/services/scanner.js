/**
 * Server scanner: read what is already in a server and suggest PRISM settings
 * from it.
 *
 * This runs when PRISM joins a server and can be re-run by staff. It is
 * deliberately read-only: every result is stored as a *suggestion* that an
 * owner reviews and applies with one click. Nothing is changed on Discord here.
 *
 * What it can see: channel names, topics and parent categories, role names and
 * positions, the bot's own role hierarchy, and Discord's native AutoMod rules
 * (which any bot with Manage Server can read).
 *
 * What it cannot see: another bot's private database. Carl-bot, Sapphire and
 * friends keep their settings on their own servers. So this maps the *visible
 * structure* - "there is a channel called #mod-logs, so logging probably
 * belongs there" - and never claims to import their internals.
 */

const SCAN_VERSION = 1;

// --------------------------------------------------------------------- names

/** Lower-case, strip emoji and punctuation, collapse separators to one space. */
function normalise(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * Channel keyword rules. First match wins, so the specific ones come first.
 * Each entry says which PRISM setting the channel would fill.
 */
const CHANNEL_RULES = [
  {
    field: 'logs.channelId',
    label: 'Event logs',
    match: ['mod log', 'mod logs', 'modlog', 'modlogs', 'audit log', 'audit logs', 'server log', 'server logs', 'logs', 'logging', 'prism logs'],
  },
  {
    field: 'modmail.inboxChannelId',
    label: 'ModMail inbox',
    match: ['modmail', 'mod mail', 'staff mail', 'contact staff', 'staff inbox', 'mailbox'],
  },
  {
    field: 'tickets.logChannelId',
    label: 'Ticket transcripts',
    match: ['ticket log', 'ticket logs', 'transcripts', 'ticket transcript', 'closed tickets'],
  },
  {
    field: 'automations.starboard.channelId',
    label: 'Starboard',
    match: ['starboard', 'star board', 'hall of fame', 'best of'],
  },
  {
    field: 'welcome.channelId',
    label: 'Welcome messages',
    match: ['welcome', 'welcomes', 'greetings', 'introductions', 'intro', 'hello'],
  },
  {
    field: 'automations.bumpReminder.channelId',
    label: 'Bump reminders',
    match: ['bump', 'bumps', 'bump reminder', 'disboard'],
  },
  {
    field: 'websiteFeed.channelId',
    label: 'Website posts',
    match: ['announcements', 'announcement', 'news', 'updates', 'changelog', 'blog'],
  },
  {
    field: 'automations.sticky.channelId',
    label: 'Sticky message',
    match: ['rules', 'guidelines', 'information', 'info', 'start here', 'read me', 'faq'],
  },
];

/** Category names that probably hold tickets or staff-only channels. */
const CATEGORY_RULES = [
  { field: 'tickets.categoryId', label: 'Ticket category', match: ['ticket', 'tickets', 'support', 'help desk', 'helpdesk'] },
  { field: 'automations.voiceCreate.categoryId', label: 'Temporary voice', match: ['voice', 'voice channels', 'temp voice', 'temporary voice', 'vc'] },
];

const ROLE_RULES = [
  { field: 'tickets.staffRoleId', label: 'Ticket staff', match: ['staff', 'moderator', 'moderators', 'mod team', 'support', 'support team', 'helpers', 'admin', 'admins'] },
  { field: 'modmail.staffRoleId', label: 'ModMail staff', match: ['staff', 'moderator', 'moderators', 'mod team', 'support', 'support team', 'admins'] },
  { field: 'autorole.roleIds', label: 'Auto-role on join', match: ['member', 'members', 'verified', 'citizen', 'everyone'] },
  { field: 'verification.roleId', label: 'Verification role', match: ['verified', 'member', 'members', 'access'] },
];

const MUTED_ROLE_HINTS = ['muted', 'mute', 'timeout', 'silenced', 'quiet', 'restricted'];
const JOIN_ROLE_HINTS = ['member', 'members', 'verified', 'citizen', 'guest', 'new', 'newbie'];

// ---------------------------------------------------------------- permission

/** True when the bot can read this channel, without throwing when it cannot. */
function canBotSee(guild, channel) {
  try {
    const me = guild.members?.me;
    if (!me) return true;
    if (typeof channel.permissionsFor === 'function') {
      const permissions = channel.permissionsFor(me);
      if (!permissions) return true;
      // `has` exists on PermissionOverwriteManager results and on bit fields.
      if (typeof permissions.has === 'function') {
        return permissions.has('ViewChannel');
      }
    }
    return true;
  } catch {
    // A missing permission must never abort a scan; treat it as visible.
    return true;
  }
}

function textChannels(guild) {
  return [...(guild.channels?.cache?.values?.() ?? [])].filter((channel) => {
    // 0 = text, 5 = announcement, 15 = forum. Numbers rather than the enum so a
    // fake guild in the tests does not need discord.js loaded.
    return (channel.type === 0 || channel.type === 5 || channel.type === 15) && canBotSee(guild, channel);
  });
}

function voiceChannels(guild) {
  return [...(guild.channels?.cache?.values?.() ?? [])].filter(
    (channel) => channel.type === 2 && canBotSee(guild, channel),
  );
}

function categoryChannels(guild) {
  return [...(guild.channels?.cache?.values?.() ?? [])].filter((channel) => channel.type === 4);
}

/** Strip the leading marker some servers put on channels: "📋-mod-logs". */
function cleanChannelName(channel) {
  return normalise(String(channel.name ?? '').replace(/^[^\p{L}\p{N}]+/u, ''));
}

function channelHaystack(channel) {
  return `${normalise(channel.name)} ${normalise(channel.topic ?? '')}`.trim();
}

/** Does `haystack` contain `needle` as whole words, or exactly equal it? */
function matchesName(haystack, needle) {
  if (!needle) return false;
  if (haystack === needle) return true;
  // Word-boundary match so "logs" does not match "catalogs".
  return new RegExp(`(^| )${needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( |$)`).test(haystack);
}

function bestChannelMatch(channels, rules) {
  for (const rule of rules) {
    for (const channel of channels) {
      const haystack = channelHaystack(channel);
      for (const needle of rule.match) {
        if (matchesName(haystack, needle)) {
          return { channel, rule, confidence: haystack === needle ? 'high' : 'medium' };
        }
      }
    }
  }
  return null;
}

// ------------------------------------------------------------------- roles

function roleList(guild) {
  return [...(guild.roles?.cache?.values?.() ?? [])].filter(
    (role) => role.id !== guild.id && !role.managed,
  );
}

function findRole(roles, pattern) {
  return roles.find((role) => normalise(role.name) === pattern)
    ?? roles.find((role) => matchesName(normalise(role.name), pattern));
}

/**
 * Where the bot's own role sits. Discord refuses an action on a role at or above
 * the bot's, which is the single most common reason a paid bot seems "broken".
 */
function roleHierarchy(guild, clientUserId) {
  const me = guild.members?.me;
  const botRole = me?.roles?.highest ?? null;
  const everyone = guild.roles?.everyone ?? guild.roles?.cache?.get?.(guild.id) ?? null;

  const botPosition = botRole?.position ?? everyone?.position ?? 0;
  const managed = roleList(guild).filter((role) => role.managed);
  const aboveBot = roleList(guild).filter((role) => (role.position ?? 0) >= botPosition);

  return {
    botRoleId: botRole?.id ?? null,
    botRoleName: botRole?.name ?? null,
    botPosition,
    highestManagedRole: managed.sort((a, b) => (b.position ?? 0) - (a.position ?? 0))[0]?.name ?? null,
    rolesAtOrAboveBot: aboveBot.map((role) => ({ id: role.id, name: role.name, position: role.position })),
    // The bot can grant a role only when the bot's own role is higher than it.
    assignable: roleList(guild)
      .filter((role) => (role.position ?? 0) < botPosition)
      .map((role) => ({ id: role.id, name: role.name, position: role.position ?? 0 })),
    clientUserId: clientUserId ?? null,
  };
}

// -------------------------------------------------------------- auto-mod

/**
 * Read Discord's own AutoMod rules. Existing servers often already have these
 * (set up by hand or by another bot), and they are the one thing that really is
 * portable, because they live in Discord rather than in a bot's database.
 */
async function readAutoMod(guild) {
  const rules = [];

  try {
    const fetched = await guild.autoModerationRules?.fetch?.();
    if (!fetched) return { rules, supported: false };

    // fetch() returns a Collection; some fakes return an array.
    const values = typeof fetched.values === 'function' ? [...fetched.values()] : [...(fetched ?? [])];

    for (const rule of values) {
      // 1 = keyword, 3 = spam, 4 = keyword preset, 5 = mention spam.
      const kinds = { 1: 'keyword', 3: 'spam', 4: 'preset', 5: 'mention-spam' };
      const presets = {
        1: 'profanity',
        2: 'sexual content',
        3: 'slurs',
      };
      rules.push({
        id: rule.id ?? null,
        name: rule.name ?? 'Unnamed rule',
        kind: kinds[rule.triggerType] ?? `type ${rule.triggerType}`,
        preset: Array.isArray(rule.triggerMetadata?.presets)
          ? rule.triggerMetadata.presets.map((value) => presets[value] ?? String(value))
          : [],
        keywords: Array.isArray(rule.triggerMetadata?.keywordFilter)
          ? rule.triggerMetadata.keywordFilter.slice(0, 50)
          : [],
        actions: (rule.actions ?? []).map((action) => describeAction(action)),
        enabled: rule.enabled !== false,
      });
    }
  } catch {
    // No permission, or the server has no AutoMod access. Not an error.
    return { rules, supported: false };
  }

  return { rules, supported: true };
}

function describeAction(action) {
  // 1 = block message, 2 = send alert, 3 = timeout, 4 = block member interaction.
  if (action.type === 1) return { type: 'block', reason: action.metadata?.customMessage ?? null };
  if (action.type === 2) return { type: 'alert', channelId: action.metadata?.channelId ?? null };
  if (action.type === 3) return { type: 'timeout', minutes: Math.round((action.metadata?.durationSeconds ?? 0) / 60) };
  if (action.type === 4) return { type: 'block-interaction' };
  return { type: `action ${action.type}` };
}

// ------------------------------------------------------------------- result

/**
 * Scan a guild and return suggestions plus a short human summary.
 *
 * Never throws: a scan that hits a permission wall records what it could not
 * read and keeps going, because a half-filled dashboard beats a crash on join.
 *
 * @param {object} guild        a discord.js Guild (or a stand-in in tests)
 * @param {object} [options]
 * @param {object} [options.config]    the guild config, so suggestions skip what is already set
 * @param {string} [options.clientUserId]  the bot's own user id, for hierarchy maths
 */
export async function scanGuild(guild, { config = null, clientUserId = null } = {}) {
  const startedAt = Date.now();
  const suggestions = [];
  const warnings = [];

  const text = textChannels(guild);
  const voice = voiceChannels(guild);
  const categories = categoryChannels(guild);
  const roles = roleList(guild);

  const addSuggestion = (entry) => {
    // A value that is already set is not a suggestion; re-running the scan on a
    // configured server should not nag about what the owner already chose.
    const current = readPath(config, entry.field);
    if (current !== null && current !== undefined && current !== '' && !(Array.isArray(current) && !current.length)) {
      return;
    }
    suggestions.push({ confidence: 'medium', source: 'channel-name', ...entry, applied: false });
  };

  // --- channels
  for (const rule of CHANNEL_RULES.slice(0, 1)) {
    const found = bestChannelMatch(text, [rule]);
    if (found) {
      addSuggestion({
        field: rule.field,
        label: rule.label,
        kind: 'channel',
        value: found.channel.id,
        valueName: `#${found.channel.name}`,
        confidence: found.confidence,
        reason: `Found ${found.channel.name.startsWith('#') ? '' : '#'}${found.channel.name}, which is where logging usually goes.`,
      });
    }
  }

  for (const rule of CHANNEL_RULES.slice(1)) {
    const found = bestChannelMatch(text, [rule]);
    if (found) {
      addSuggestion({
        field: rule.field,
        label: rule.label,
        kind: 'channel',
        value: found.channel.id,
        valueName: `#${found.channel.name}`,
        confidence: found.confidence,
        reason: `#${found.channel.name} looks like it belongs to ${rule.label.toLowerCase()}.`,
      });
    }
  }

  for (const rule of CATEGORY_RULES) {
    const found = bestChannelMatch(categories, [rule]);
    if (found) {
      addSuggestion({
        field: rule.field,
        label: rule.label,
        kind: 'category',
        value: found.channel.id,
        valueName: found.channel.name,
        confidence: found.confidence,
        reason: `The "${found.channel.name}" category matches ${rule.label.toLowerCase()}.`,
      });
    }
  }

  // --- a join-to-create hub: an empty voice channel, or one named for it
  const hub = voice.find((channel) => /join to create|create vc|create voice|\+ voice/i.test(channel.name))
    ?? voice.find((channel) => (channel.members?.size ?? 0) === 0 && /hub|lobby|start/i.test(channel.name));
  if (hub) {
    addSuggestion({
      field: 'automations.voiceCreate.channelId',
      label: 'Temporary voice hub',
      kind: 'channel',
      value: hub.id,
      valueName: hub.name,
      confidence: 'medium',
      reason: `${hub.name} looks like a join-to-create voice hub.`,
    });
  }

  // --- roles: staff, mute, join
  const staff = findRole(roles, 'staff') ?? findRole(roles, 'moderator') ?? findRole(roles, 'mod team')
    ?? findRole(roles, 'support team') ?? findRole(roles, 'admin');
  if (staff) {
    for (const rule of ROLE_RULES.filter((entry) => entry.field.endsWith('staffRoleId'))) {
      addSuggestion({
        field: rule.field,
        label: rule.label,
        kind: 'role',
        value: staff.id,
        valueName: staff.name,
        confidence: normalise(staff.name) === 'staff' ? 'high' : 'medium',
        reason: `"${staff.name}" is the closest thing to a staff role.`,
      });
    }
  }

  const muted = roles.find((role) => MUTED_ROLE_HINTS.some((hint) => matchesName(normalise(role.name), hint)));
  const joinRole = roles.find((role) => JOIN_ROLE_HINTS.some((hint) => matchesName(normalise(role.name), hint)));

  if (joinRole) {
    addSuggestion({
      field: 'autorole.roleIds',
      label: 'Auto-role on join',
      kind: 'roleList',
      value: [joinRole.id],
      valueName: joinRole.name,
      confidence: 'medium',
      reason: `New members usually get "${joinRole.name}".`,
    });
  }

  // --- native AutoMod rules
  const autoMod = await readAutoMod(guild);
  if (autoMod.supported && autoMod.rules.length) {
    const alerts = autoMod.rules
      .flatMap((rule) => rule.actions)
      .filter((action) => action.type === 'alert' && action.channelId);
    const alertChannel = alerts[0]?.channelId ? text.find((channel) => channel.id === alerts[0].channelId) : null;

    if (alertChannel) {
      addSuggestion({
        field: 'logs.channelId',
        label: 'Moderation alerts',
        kind: 'channel',
        value: alertChannel.id,
        valueName: `#${alertChannel.name}`,
        confidence: 'high',
        source: 'discord-automod',
        reason: `Discord already sends AutoMod alerts to #${alertChannel.name}.`,
      });
    }
  }

  // --- hierarchy
  const hierarchy = roleHierarchy(guild, clientUserId);
  if (hierarchy.rolesAtOrAboveBot.length >= 5) {
    warnings.push(
      `The bot's role sits below ${hierarchy.rolesAtOrAboveBot.length} roles. It cannot act on members with those roles until it is moved higher.`,
    );
  }
  if (muted && (muted.position ?? 0) >= hierarchy.botPosition) {
    warnings.push(
      `"${muted.name}" is at or above the bot's role, so the bot cannot apply it. Move the PRISM role above it.`,
    );
  }
  if (!hierarchy.botRoleId) {
    warnings.push('Could not read the bot\'s own role. Check that it has Manage Roles.');
  }

  if (!text.length) {
    warnings.push('No text channels were readable. Check the bot\'s View Channel permission.');
  }

  const summary = {
    guildId: guild.id,
    guildName: guild.name ?? null,
    scannedAt: startedAt,
    tookMs: Date.now() - startedAt,
    counts: {
      textChannels: text.length,
      voiceChannels: voice.length,
      categories: categories.length,
      roles: roles.length,
    },
    autoMod: {
      supported: autoMod.supported,
      rules: autoMod.rules,
    },
    hierarchy,
    roles: {
      staff: staff ? { id: staff.id, name: staff.name } : null,
      muted: muted ? { id: muted.id, name: muted.name } : null,
      join: joinRole ? { id: joinRole.id, name: joinRole.name } : null,
    },
    warnings,
    suggestions,
    version: SCAN_VERSION,
  };

  return summary;
}

// ------------------------------------------------------------------ helpers

export function readField(root, path) {
  return readPath(root, path);
}

function readPath(root, path) {
  let cursor = root;
  for (const part of String(path ?? '').split('.')) {
    if (cursor === null || cursor === undefined) return undefined;
    cursor = cursor[part];
  }
  return cursor;
}

/**
 * Whitelist of field paths a scan may fill. Keeping this list explicit means a
 * scan can never write an arbitrary key: it can only propose settings that the
 * dashboard already knows how to render.
 *
 * Paths are absolute from the guild config. Automations live under
 * `automations.*`; the rest are top-level blocks.
 */
export const SCANNABLE_FIELDS = [
  'logs.channelId',
  'modmail.inboxChannelId',
  'tickets.logChannelId',
  'tickets.categoryId',
  'tickets.staffRoleId',
  'modmail.staffRoleId',
  'automations.starboard.channelId',
  'automations.bumpReminder.channelId',
  'automations.sticky.channelId',
  'welcome.channelId',
  'websiteFeed.channelId',
  'automations.voiceCreate.channelId',
  'automations.voiceCreate.categoryId',
  'autorole.roleIds',
  'verification.roleId',
  'scanned.autoModPresent',
];

/** Is this field one a scan is allowed to write? */
export function isScannable(field) {
  return SCANNABLE_FIELDS.includes(field);
}

export function writePath(root, path, value) {
  const parts = String(path).split('.');
  let cursor = root;
  for (const part of parts.slice(0, -1)) {
    // Guard against prototype pollution: a field path comes from a stored scan,
    // which a caller could in principle hand back to the apply route.
    if (part === '__proto__' || part === 'constructor' || part === 'prototype') return false;
    if (cursor[part] === null || typeof cursor[part] !== 'object') cursor[part] = {};
    cursor = cursor[part];
  }
  const last = parts[parts.length - 1];
  if (last === '__proto__' || last === 'constructor' || last === 'prototype') return false;
  cursor[last] = value;
  return true;
}
