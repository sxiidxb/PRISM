const DEFAULT_COOLDOWN_MS = 60_000;
const DEFAULT_XP = { min: 15, max: 25 };

export function xpForLevel(level) {
  return 50 * level * level;
}

export function levelFor(xp) {
  return Math.max(0, Math.floor(Math.sqrt(Math.max(0, xp) / 50)));
}

/**
 * Work out which level roles a member should hold at their current level.
 *
 * A level role is a reward: reach level 10, get the role. The awkward part is
 * what happens above it. If level 10 gives Bronze and level 20 gives Silver, a
 * level 30 member should hold Silver and not Bronze, otherwise the roles pile up
 * and a long-standing member ends up wearing every badge at once.
 *
 * So the ladder is treated as one choice, not a set of independent rewards: at
 * any level the member holds exactly the highest role they have earned. That is
 * what people mean by a level role, and it makes "remove the old role" a rule
 * instead of a guess.
 *
 * @param {object[]} roles   `{ level, roleId }`, any order
 * @param {number} level
 * @param {string[]} held    role ids the member currently has
 * @returns {{ grant: string[], revoke: string[] }}
 */
export function levelRoleChanges(roles, level, held = []) {
  const ladder = (Array.isArray(roles) ? roles : [])
    .filter((entry) => entry && typeof entry.roleId === 'string' && Number.isFinite(Number(entry.level)))
    .sort((a, b) => Number(a.level) - Number(b.level));

  if (!ladder.length) return { grant: [], revoke: [] };

  const earned = ladder.filter((entry) => level >= Number(entry.level));
  const wanted = earned.length ? earned[earned.length - 1].roleId : null;

  // Every other ladder role the member still has should go, or they end up with
  // the whole ladder after a few months.
  const allLadderIds = new Set(ladder.map((entry) => entry.roleId));
  const revoke = held.filter((roleId) => allLadderIds.has(roleId) && roleId !== wanted);
  const grant = wanted && !held.includes(wanted) ? [wanted] : [];

  return { grant, revoke };
}

/**
 * Apply the level-role ladder for one member.
 *
 * Never throws for a role the bot cannot manage: a role above the bot's own is a
 * configuration mistake the owner has to fix, and failing the whole level-up
 * announcement because of it would hide the level-up as well. It reports what it
 * could not do so the caller can mention it once.
 */
export async function applyLevelRoles(member, config, level) {
  const ladder = config?.levels?.roles ?? [];
  if (!ladder.length || !member?.roles?.cache) return { grant: [], revoke: [], errors: [] };

  const held = [...member.roles.cache.keys()];
  const { grant, revoke } = levelRoleChanges(ladder, level, held);
  const errors = [];

  // Remove first: adding the higher role before removing the lower one avoids a
  // moment where the member holds nothing from the ladder.
  for (const roleId of revoke) {
    await member.roles.remove(roleId, 'PRISM level role: moved up the ladder').catch((err) => {
      errors.push({ roleId, action: 'remove', message: err?.message ?? String(err) });
    });
  }

  for (const roleId of grant) {
    await member.roles.add(roleId, `PRISM level role: reached level ${level}`).catch((err) => {
      errors.push({ roleId, action: 'add', message: err?.message ?? String(err) });
    });
  }

  return { grant, revoke, errors };
}

/**
 * Should this message earn XP at all?
 *
 * Two ways to be excluded, because they mean different things: a role exclusion
 * is "staff are not competing", a channel exclusion is "this is the bot-spam
 * channel". Both are read from the saved config on every message, so a dashboard
 * change takes effect without a restart.
 */
export function isXpExcluded(config, { member, channelId }) {
  const levels = config?.levels ?? {};
  const roles = levels.excludedRoleIds ?? [];
  if (roles.length && member?.roles?.cache) {
    for (const roleId of roles) {
      if (member.roles.cache.has(roleId)) return { excluded: true, reason: 'role' };
    }
  }
  if ((levels.excludedChannelIds ?? []).includes(channelId)) {
    return { excluded: true, reason: 'channel' };
  }
  return { excluded: false };
}

/**
 * Award XP and points for a message, with a per-user cooldown.
 *
 * The cooldown is stored on the member's own row, so it survives a restart: a
 * bot that awards XP again immediately after a deploy would let someone farm a
 * message per restart. `weeklyXp` is incremented alongside `xp` and is wiped by
 * the scheduled reset, which is what makes the weekly board a race.
 *
 * Returns a description of what happened, including whether a level-up needs an
 * announcement. Nothing is sent from here.
 */
export function grantXp(store, guildId, userId, options = {}) {
  const config = store.getGuild(guildId);
  const levels = store.getLevels(guildId);
  const now = Date.now();

  const xpSettings = {
    ...DEFAULT_XP,
    ...(config?.levels?.xp ?? {}),
  };
  const cooldownMs = Math.max(
    0,
    Number(options.cooldownSeconds ?? config?.levels?.xp?.cooldownSeconds ?? DEFAULT_COOLDOWN_MS / 1000) * 1000,
  );

  const current = levels[userId] ?? { xp: 0, level: 0, weeklyXp: 0, points: 0, at: 0 };

  // A missing cooldown entry must read as "long ago", not as "in 1970". `at ?? 0`
  // would compare against epoch zero, which is correct here, but `?? -Infinity`
  // is used to make the intent explicit for a row that has never earned.
  const last = Number.isFinite(current.at) ? current.at : -Infinity;
  if (now - last < cooldownMs) {
    return {
      awarded: 0,
      level: current.level ?? 0,
      xp: current.xp ?? 0,
      points: current.points ?? 0,
      weeklyXp: current.weeklyXp ?? 0,
      leveledUp: false,
      cooldownRemainingMs: Math.max(0, cooldownMs - (now - last)),
    };
  }

  // Voice XP passes an explicit amount; a message uses the configured range.
  const amount =
    options.amount != null
      ? Math.max(0, Math.floor(Number(options.amount) || 0))
      : Math.floor(xpSettings.min) + Math.floor(Math.random() * Math.max(1, xpSettings.max - xpSettings.min + 1));

  const pointsPer = Math.max(0, Math.floor(Number(config?.levels?.points?.perMessage ?? 0)));
  const pointCooldown = Math.max(0, Number(config?.levels?.points?.cooldownSeconds ?? 60) * 1000);
  const canEarnPoints = options.amount == null && now - (current.pointsAt ?? -Infinity) >= pointCooldown;

  const previousLevel = current.level ?? 0;
  current.xp = (current.xp ?? 0) + amount;
  current.weeklyXp = (current.weeklyXp ?? 0) + amount;
  current.level = levelFor(current.xp);
  current.at = now;
  current.messages = (current.messages ?? 0) + 1;
  if (canEarnPoints) {
    current.points = Math.max(0, Math.floor((current.points ?? 0) + pointsPer));
    current.pointsAt = now;
  }

  levels[userId] = current;
  store.save();

  return {
    awarded: amount,
    level: current.level,
    xp: current.xp,
    points: current.points ?? 0,
    weeklyXp: current.weeklyXp,
    messages: current.messages,
    pointsEarned: canEarnPoints ? pointsPer : 0,
    leveledUp: current.level > previousLevel,
    previousLevel,
  };
}

/**
 * When the next weekly reset is due.
 *
 * Computed from the stored weekday/hour rather than kept as an interval, so the
 * answer is the same before and after a restart. Everything is UTC: the bot has
 * no per-guild timezone, and pretending otherwise would reset at a different
 * moment than the countdown said.
 *
 * @returns {number} epoch ms of the next reset
 */
export function nextWeeklyReset(weekly = {}, now = Date.now()) {
  const weekday = Math.min(6, Math.max(0, Number(weekly.resetWeekday ?? 1))); // 0 = Sunday
  const hour = Math.min(23, Math.max(0, Number(weekly.resetHour ?? 0)));

  const date = new Date(now);
  date.setUTCHours(hour, 0, 0, 0);

  const currentDay = date.getUTCDay();
  let delta = (weekday - currentDay + 7) % 7;
  // "Today at the reset hour" only counts when that hour has not passed.
  if (delta === 0 && date.getTime() <= now) delta = 7;

  date.setUTCDate(date.getUTCDate() + delta);
  return date.getTime();
}

/** A short human countdown, for a leaderboard footer. */
export function formatCountdown(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const days = Math.floor(total / 86_400);
  const hours = Math.floor((total % 86_400) / 3_600);
  const minutes = Math.floor((total % 3_600) / 60);

  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m`;
  return `${total}s`;
}

/**
 * Ran by the scheduler. Resets every guild whose window has passed, posts the
 * recap, and stores the next window. Returns how many guilds were reset.
 *
 * The store is the schedule: `levels.weekly.nextResetAt` is written by the reset
 * itself, so a bot that was off for three weeks resets once (not three times) and
 * then schedules the next boundary correctly.
 */
export async function runWeeklyResets(client, now = Date.now()) {
  let reset = 0;

  for (const guildId of client.store.allGuildIds()) {
    const config = client.store.getGuild(guildId);
    const weekly = config.levels?.weekly;
    if (!weekly?.enabled) continue;

    // A guild that has never had a window gets one, without resetting anything:
    // there is nothing to clear yet, and clearing nothing would still announce
    // an empty week.
    if (!weekly.nextResetAt) {
      const next = nextWeeklyReset(weekly, now);
      config.levels.weekly.nextResetAt = next;
      client.store.touchGuild(guildId);
      continue;
    }

    if (weekly.nextResetAt > now) continue;

    // Reset before any await, so a slow recap cannot let a second tick reset the
    // same week and lose the winners.
    const previousWinners = client.store.getGuild(guildId).levels.weekly.lastWinners ?? [];
    void previousWinners;

    const next = nextWeeklyReset(weekly, now);
    const { winners } = client.store.resetWeekly(guildId, next);
    reset += 1;

    const guild = client.guilds.cache.get(guildId);
    if (!guild) continue;

    const channelId = config.levels.weekly.announceChannelId;
    const channel = channelId ? guild.channels.cache.get(channelId) : null;
    if (!channel?.isTextBased?.()) continue;

    const { EmbedBuilder } = await import('discord.js');
    const { moduleTheme } = await import('./presets.js');
    const theme = moduleTheme(config, 'leveling');

    const lines = winners.length
      ? winners
          .map((entry, index) => `**${['🥇', '🥈', '🥉'][index] ?? `${index + 1}.`}** <@${entry.userId}> — ${entry.weeklyXp} XP`)
          .join('\n')
      : 'Nobody earned XP this week, so there is no winner.';

    const embed = new EmbedBuilder()
      .setColor(Number.parseInt(theme.accent.replace('#', ''), 16))
      .setTitle(`${theme.badge} Weekly leaderboard reset`)
      .setDescription(`${lines}\n\nA new week has started. The board is empty again.`)
      .setFooter({ text: 'Weekly XP resets automatically. Total XP is kept.' });

    await channel.send({ embeds: [embed], allowedMentions: { parse: [] } }).catch(() => {});
  }

  return reset;
}
