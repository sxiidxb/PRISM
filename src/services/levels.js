const COOLDOWN_MS = 60_000;

export function xpForLevel(level) {
  return 50 * level * level;
}

export function levelFor(xp) {
  return Math.max(0, Math.floor(Math.sqrt(Math.max(0, xp) / 50)));
}

/** Award XP for a message, with a per-user cooldown. Returns level-up info if any. */
export function grantXp(store, guildId, userId) {
  const levels = store.getLevels(guildId);
  const now = Date.now();
  const current = levels[userId] ?? { xp: 0, level: 0, at: 0 };

  if (now - (current.at ?? 0) < COOLDOWN_MS) {
    return { awarded: 0, level: current.level, xp: current.xp, leveledUp: false };
  }

  const previousLevel = current.level ?? 0;
  current.xp = (current.xp ?? 0) + 15 + Math.floor(Math.random() * 11);
  current.level = levelFor(current.xp);
  current.at = now;
  levels[userId] = current;
  store.save();

  return {
    awarded: current.xp,
    level: current.level,
    xp: current.xp,
    leveledUp: current.level > previousLevel,
  };
}
