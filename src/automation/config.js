/**
 * Automation switches: the single source of truth for both sides.
 *
 * `FIELDS` describes every setting so the dashboard can render a form without a
 * hand-written file per feature, and `applyForm` reads that same description
 * back. Adding a setting means adding one entry here, nothing else.
 *
 * type: toggle | number | text | channel | category | role | roleList | channelList | emojiList
 */
import { PermissionFlagsBits } from 'discord.js';

export const GROUPS = [
  {
    id: 'security',
    title: 'Security and auto-mod',
    blurb: 'Stops spam, raids and scam links. These are the only ones that act without being asked.',
    fields: [
      { key: 'antiRaid', type: 'toggle', label: 'Anti-raid join guard', hint: 'Watches for a burst of joins and pauses invites.' },      { key: 'antiRaid.joins', type: 'number', label: 'Joins before a raid is declared', min: 3, max: 100, fallback: 10 },
      { key: 'antiRaid.seconds', type: 'number', label: 'Within this many seconds', min: 10, max: 600, fallback: 60 },

      { key: 'newAccountFilter', type: 'toggle', label: 'New account filter', hint: 'Acts on accounts younger than the age below.' },
      { key: 'newAccountFilter.days', type: 'number', label: 'Minimum account age in days', min: 0, max: 365, fallback: 7 },
      { key: 'newAccountFilter.action', type: 'select', label: 'What to do with them', options: [['kick', 'Kick'], ['ban', 'Ban'], ['timeout', 'Timeout 24h']], fallback: 'kick' },

      { key: 'antiNuke', type: 'toggle', label: 'Anti-nuke guard', hint: 'Warns when one account mass-deletes channels or roles.' },
      { key: 'antiNuke.threshold', type: 'number', label: 'Actions before a warning', min: 2, max: 20, fallback: 3 },
      { key: 'antiNuke.windowSeconds', type: 'number', label: 'Within this many seconds', min: 10, max: 300, fallback: 30 },

      { key: 'spam', type: 'toggle', label: 'Spam and flood filter' },
      { key: 'spam.messages', type: 'number', label: 'Messages allowed', min: 3, max: 30, fallback: 6 },
      { key: 'spam.seconds', type: 'number', label: 'In this many seconds', min: 2, max: 60, fallback: 6 },
      { key: 'spam.minutes', type: 'number', label: 'Timeout length in minutes', min: 1, max: 1440, fallback: 10 },

      { key: 'duplicate', type: 'toggle', label: 'Repeated message filter' },
      { key: 'duplicate.count', type: 'number', label: 'Repeats before removal', min: 2, max: 10, fallback: 3 },

      { key: 'massMention', type: 'toggle', label: 'Mass mention filter' },
      { key: 'massMention.limit', type: 'number', label: 'Mentions allowed', min: 2, max: 30, fallback: 6 },

      { key: 'caps', type: 'toggle', label: 'All-caps filter' },
      { key: 'caps.percent', type: 'number', label: 'Percent uppercase', min: 50, max: 100, fallback: 70 },
      { key: 'caps.minLength', type: 'number', label: 'Only messages longer than', min: 4, max: 60, fallback: 12 },

      { key: 'invites', type: 'toggle', label: 'Block other server invites' },
      { key: 'phishing', type: 'toggle', label: 'Block known scam link shapes' },
    ],
  },
  {
    id: 'bypass',
    title: 'Bypasses and channel rules',
    blurb: 'With these settings, your staff and trusted members are never punished by automations.',
    fields: [
      { key: 'automod.bypassRoleIds', type: 'roleList', label: 'Roles automations ignore', hint: 'Your staff ranks belong here.', scope: 'config' },
      { key: 'automod.bypassChannelIds', type: 'channelList', label: 'Channels automations ignore', scope: 'config' },
      { key: 'automod.mediaOnlyChannelIds', type: 'channelList', label: 'Media-only channels', hint: 'Messages without an image or link are removed.', scope: 'config' },
    ],
  },
  {
    id: 'onboarding',
    title: 'Onboarding and roles',
    blurb: 'First impressions. Welcome text and auto-roles already live under Community.',
    fields: [
      { key: 'boostThanks', type: 'toggle', label: 'Thank people for boosting' },
      { key: 'boostThanks.channelId', type: 'channel', label: 'Boost thank-you channel' },
    ],
  },
  {
    id: 'channels',
    title: 'Channels and messages',
    blurb: 'Keeps a channel tidy: a pinned-style sticky note, threads, mirroring and clean-up.',
    fields: [
      { key: 'sticky', type: 'toggle', label: 'Sticky message' },
      { key: 'sticky.channelId', type: 'channel', label: 'Sticky channel' },
      { key: 'sticky.message', type: 'text', label: 'Sticky text', max: 1500 },
      { key: 'sticky.every', type: 'number', label: 'Repost after this many messages', min: 3, max: 100, fallback: 8 },

      { key: 'autoThread', type: 'toggle', label: 'Create a thread on every message' },
      { key: 'autoThread.channelIds', type: 'channelList', label: 'Channels to thread' },

      { key: 'autoPublish', type: 'toggle', label: 'Auto-publish announcement posts' },

      { key: 'autoReact', type: 'toggle', label: 'Auto-react to new messages' },
      { key: 'autoReact.emojis', type: 'emojiList', label: 'Reactions (up to 3)', hint: 'One emoji or name per line.' },

      { key: 'starboard', type: 'toggle', label: 'Starboard' },
      { key: 'starboard.channelId', type: 'channel', label: 'Starboard channel' },
      { key: 'starboard.threshold', type: 'number', label: 'Reactions needed', min: 1, max: 25, fallback: 3 },
      { key: 'starboard.emoji', type: 'text', label: 'Reaction to count', max: 32, fallback: '⭐' },

      { key: 'autoPurge', type: 'toggle', label: 'Auto-purge old messages' },
      { key: 'autoPurge.channelIds', type: 'channelList', label: 'Channels to clean' },
      { key: 'autoPurge.afterHours', type: 'number', label: 'Delete messages older than (hours)', min: 1, max: 720, fallback: 24 },
    ],
  },
  {
    id: 'voice',
    title: 'Voice',
    blurb: 'Join-to-create channels and passive voice XP.',
    fields: [
      { key: 'voiceCreate', type: 'toggle', label: 'Join-to-create voice channels', hint: 'One private room per member, removed when it empties. Survives a restart.' },
      { key: 'voiceCreate.channelId', type: 'channel', label: 'Hub channel people join' },
      { key: 'voiceCreate.categoryId', type: 'category', label: 'Where new rooms appear' },
      { key: 'voiceCreate.nameTemplate', type: 'text', label: 'Room name', hint: "{user} becomes the member's name.", fallback: "{user}'s channel", max: 90 },
      { key: 'voiceXp', type: 'toggle', label: 'Voice XP' },
      { key: 'voiceXp.perMinute', type: 'number', label: 'XP per minute', min: 1, max: 50, fallback: 2 },
    ],
  },
  {
    id: 'schedule',
    title: 'Scheduled and feeds',
    blurb: 'Bump reminders, the website feed (also on its own page) and channel backups.',
    fields: [
      { key: 'bumpReminder', type: 'toggle', label: 'Bump reminder' },
      { key: 'bumpReminder.channelId', type: 'channel', label: 'Reminder channel' },
      { key: 'bumpReminder.everyHours', type: 'number', label: 'Remind every (hours)', min: 1, max: 168, fallback: 2 },
      { key: 'backups', type: 'toggle', label: 'Nightly settings backup', hint: 'Copies the server config into the log channel.' },
      {
        key: 'scheduled',
        type: 'toggle',
        label: 'Scheduled posts and giveaways',
        hint: 'Lets /schedule and /giveaway queue posts that survive a restart.',
      },
    ],
  },
];

const ALL_FIELDS = GROUPS.flatMap((group) => group.fields);

/**
 * Which object a field lives in. Most automation settings are under
 * config.automations; bypasses and media rules sit on config itself because they
 * describe the scanner, not one switch.
 */
export function fieldRoot(config, field) {
  return field.scope === 'config' ? config : config.automations;
}

/** The field key without its scope marker, for reading and writing. */
export const fieldKey = (field) => field.key;

const getPath = (object, path) => path.split('.').reduce((value, key) => value?.[key], object);
const setPath = (object, path, value) => {
  const parts = path.split('.');
  let cursor = object;
  for (const part of parts.slice(0, -1)) {
    if (typeof cursor[part] !== 'object' || cursor[part] === null) cursor[part] = {};
    cursor = cursor[part];
  }
  cursor[parts.at(-1)] = value;
};

const str = (body, key) => (typeof body?.[key] === 'string' ? body[key].trim() : '');
const list = (body, key) => (Array.isArray(body?.[key]) ? body[key] : str(body, key) ? [str(body, key)] : []);
const clamp = (value, min, max, fallback) => {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
};

/**
 * Read a submitted form into config.automations.
 * `guild` is used to drop channel and role ids that do not exist, so a deleted
 * channel never becomes a silent failure.
 */
export function applyForm(config, body, guild) {
  for (const field of ALL_FIELDS) {
    const root = fieldRoot(config, field);
    const inputName = `auto_${field.key.replaceAll('.', '_')}`;

    switch (field.type) {
      case 'toggle': {
        const current = getPath(root, field.key);
        if (typeof current === 'object' && current !== null) {
          current.enabled = ['on', 'true', '1'].includes(body?.[inputName]);
        } else {
          setPath(root, field.key, ['on', 'true', '1'].includes(body?.[inputName]));
        }
        break;
      }
      case 'number': {
        const current = getPath(root, field.key);
        const value = clamp(body?.[inputName], field.min ?? 0, field.max ?? 1_000_000, field.fallback ?? current);
        setPath(root, field.key, value);
        break;
      }
      case 'text': {
        const value = str(body, inputName).slice(0, field.max ?? 500);
        setPath(root, field.key, value || field.fallback || null);
        break;
      }
      case 'select': {
        const value = str(body, inputName);
        setPath(
          root,
          field.key,
          field.options.some(([id]) => id === value) ? value : field.fallback,
        );
        break;
      }
      case 'channel': {
        const value = str(body, inputName);
        setPath(root, field.key, guild.channels.cache.has(value) ? value : null);
        break;
      }
      case 'category': {
        // A category is a channel, but not a text one, so check the type.
        const value = str(body, inputName);
        const channel = guild.channels.cache.get(value);
        setPath(root, field.key, channel?.type === 4 ? channel.id : null);
        break;
      }
      case 'channelList': {
        const ids = list(body, inputName).filter((id) => guild.channels.cache.has(id)).slice(0, 25);
        setPath(root, field.key, ids);
        break;
      }
      case 'roleList': {
        // Only roles that still exist, and never @everyone.
        const ids = list(body, inputName)
          .filter((id) => id !== guild.id && guild.roles.cache.has(id))
          .slice(0, 25);
        setPath(root, field.key, ids);
        break;
      }
      case 'emojiList': {
        const value = str(body, inputName)
          .split(/[\n,]/)
          .map((entry) => entry.trim())
          .filter(Boolean)
          .slice(0, 3);
        setPath(root, field.key, value);
        break;
      }
      default:
        break;
    }
  }

  return config.automations;
}

/**
 * True when a message should be ignored by every message automation: a bypass
 * role, a bypass channel, or a member who can manage messages anyway.
 */
export function isBypassed(config, member, channelId) {
  if (config?.automod?.bypassChannelIds?.includes(channelId)) return true;
  if (!member) return false;
  // A moderator with Manage Messages is never auto-punished by mistake. The
  // permission is a bigint, so compare bigints rather than a name string.
  if (member.permissions?.has?.(PermissionFlagsBits.ManageMessages)) return true;
  const bypass = config?.automod?.bypassRoleIds ?? [];
  return bypass.some((roleId) => member.roles?.cache?.has?.(roleId));
}

/** True when a toggle is on, understanding both object and boolean shapes. */
export function isEnabled(config, key) {
  const value = getPath(config?.automations, key);
  if (typeof value === 'object' && value !== null) return Boolean(value.enabled);
  return Boolean(value);
}

export { ALL_FIELDS };
