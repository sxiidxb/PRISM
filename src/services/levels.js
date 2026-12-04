const COOLDOWN_MS = 60_000;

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
    previousLevel,
  };
}
