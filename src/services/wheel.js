/**
 * The spinner wheel for giveaways.
 *
 * Why a wheel at all: a random pick and a wheel pick are the same odds, but a
 * wheel is *watchable*. The host presses Spin, the pointer lands on a name, and
 * the draw stops being "trust me" and becomes something the server saw happen.
 *
 * The order the owner asked for has one unusual property, and it is the reason
 * this file exists separately from the giveaway itself:
 *
 *   1. The giveaway ends and the wheel is drawn by the *host*, not the bot.
 *   2. The result is hidden. Nobody, including the host, is told the winner yet.
 *   3. The host chooses whether to reveal it.
 *
 * So a draw is stored in three states: `drawn` (known, hidden), `revealed`
 * (posted), and `cancelled` (the host decided not to announce it). Keeping the
 * drawn result in the store rather than only in a message means a restart
 * between "spun" and "revealed" does not lose the winner or draw a second one.
 *
 * The draw is deterministic from the stored seed and the entrant list, so the
 * same wheel can be re-rendered later (in the dashboard, for example) and still
 * point at the same name. That is what makes "the wheel was spun" verifiable
 * rather than a screenshot.
 */
import crypto from 'node:crypto';

/** How many times the pointer travels before it settles. Cosmetic only. */
const SPINS = 5;

/**
 * Pick a winner the same way for everybody who recomputes it.
 *
 * `crypto` is used rather than `Math.random` because the seed ends up stored and
 * shown; a seed that is predictable is fine for fairness between members, but
 * there is no reason to make it guessable as well.
 *
 * @param {string[]} entries  user ids, in entry order
 * @param {string} seed       hex string stored with the giveaway
 * @returns {{ index: number, winnerId: string|null }}
 */
export function spinWheel(entries, seed) {
  if (!Array.isArray(entries) || entries.length === 0) return { index: -1, winnerId: null };

  const digest = crypto.createHash('sha256').update(String(seed ?? '')).digest();
  // Read the first 6 bytes as an unsigned integer, then fold into the range.
  const value = digest.readUIntBE(0, 6);
  const index = value % entries.length;
  return { index, winnerId: entries[index] };
}

/**
 * Draw `count` distinct winners, all from the same seed.
 *
 * A server may run a giveaway with several prizes, and the command has always
 * offered that. Drawing one person and announcing twenty would be a lie, so each
 * winner is taken by hashing `seed + ":" + n` and skipping anyone already picked.
 * That is deterministic in the seed and the entrant order, which is what makes
 * the draw reproducible, and it avoids the bias of "shuffle and slice" over a
 * crypto-derived sequence.
 *
 * @param {string[]} entries
 * @param {string} seed
 * @param {number} count how many winners to draw (clamped to the entry count)
 * @returns {{ indices: number[], winnerIds: string[] }}
 */
export function spinWheelMulti(entries, seed, count = 1) {
  if (!Array.isArray(entries) || entries.length === 0) return { indices: [], winnerIds: [] };

  const wanted = Math.max(1, Math.min(Math.floor(count) || 1, entries.length));
  const indices = [];
  const winnerIds = [];
  const taken = new Set();

  // A cap on attempts, so a pathological seed cannot loop forever. Each pass has
  // at least a 1/entries chance of landing on a free slot, and entries is small.
  const limit = wanted * 32 + 64;
  for (let attempt = 0; indices.length < wanted && attempt < limit; attempt += 1) {
    const digest = crypto.createHash('sha256').update(`${seed}:${attempt}`).digest();
    const index = digest.readUIntBE(0, 6) % entries.length;
    if (taken.has(index)) continue;
    taken.add(index);
    indices.push(index);
    winnerIds.push(entries[index]);
  }

  return { indices, winnerIds };
}

/** A fresh seed for one draw. Stored, so the draw can be reproduced. */
export function newSeed() {
  return crypto.randomBytes(12).toString('hex');
}

/**
 * The segments drawn on the wheel.
 *
 * Every entrant gets a slice, but a server with 400 entries would be an unreadable
 * ring. Past `MAX_SEGMENTS` the wheel shows a sample and the draw still covers
 * everyone: the wheel is an illustration of a fair draw, not the source of it, and
 * pretending each slice is one person when slices are pooled would be a lie.
 */
const MAX_SEGMENTS = 12;

export function wheelSegments(entries, winnerIndex) {
  const total = entries.length;
  if (total === 0) return { segments: [], pooled: false };

  if (total <= MAX_SEGMENTS) {
    return {
      segments: entries.map((id, index) => ({
        label: `#${index + 1}`,
        userId: id,
        winner: index === winnerIndex,
      })),
      pooled: false,
    };
  }

  // Pooled: keep the winner's own slice, and fill the rest with ranges.
  const poolSize = Math.ceil((total - 1) / (MAX_SEGMENTS - 1));
  const segments = [];
  for (let start = 0; start < total; start += poolSize) {
    const end = Math.min(start + poolSize, total);
    const hasWinner = winnerIndex >= start && winnerIndex < end;
    segments.push({
      label: start + 1 === end ? `#${start + 1}` : `#${start + 1}–#${end}`,
      userId: hasWinner ? entries[winnerIndex] : null,
      winner: hasWinner,
    });
  }
  return { segments, pooled: true };
}

/**
 * Where the pointer ends up, in degrees clockwise from the top.
 *
 * The winning slice is centred under the pointer, then a few full turns are added
 * so the animation reads as a spin. The turns are part of the stored rotation, so
 * replaying the draw animates identically.
 */
export function pointerAngle(segmentCount, winnerIndex) {
  if (segmentCount <= 0 || winnerIndex < 0) return 0;
  const slice = 360 / segmentCount;
  const centre = winnerIndex * slice + slice / 2;
  return SPINS * 360 + (360 - centre);
}

/**
 * The draw, ready to render. Pure: same input, same output, no clock and no
 * randomness, so the dashboard and the bot cannot disagree about who won.
 */
export function drawWheel(entries, seed, winners = 1) {
  const { indices, winnerIds } = spinWheelMulti(entries, seed, winners);
  const index = indices[0] ?? -1;
  const { segments, pooled } = wheelSegments(entries, index);
  return {
    entries: entries.length,
    winnerIndex: index,
    winnerId: winnerIds[0] ?? null,
    winnerIndices: indices,
    winnerIds,
    segments,
    pooled,
    angle: pointerAngle(segments.length, segments.findIndex((segment) => segment.winner)),
    seed,
  };
}

/**
 * What the channel is allowed to know.
 *
 * This is the whole "hide it until the host says so" rule in one function. Before
 * the reveal it returns a payload with no name in it at all - not an emoji, not a
 * slice highlight, not a "the winner is ..." placeholder, because a placeholder
 * gets filled in by somebody.
 */
export function wheelPayload({ giveaway, draw, revealed }) {
  if (!draw || draw.entries === 0) return null;
  if (!revealed) {
    return {
      title: `Wheel spun: ${giveaway.prize}`,
      body:
        `The wheel has been drawn over **${draw.entries}** ${draw.entries === 1 ? 'entry' : 'entries'}. ` +
        'The host has not announced the result yet.',
    };
  }
  return {
    title: `Winner: ${giveaway.prize}`,
    body: `<@${draw.winnerId}> won.`,
  };
}
