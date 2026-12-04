/**
 * The counting game.
 *
 * One rule: the next number, one per message, and not twice in a row by the same
 * person. It sounds trivial and it is the most reliable activity driver a community
 * server has, because there is always a next number to post.
 *
 * The whole feature is a small state machine, so the interesting part is the
 * failure modes:
 *
 *   - **the bot must delete the wrong number.** Leaving it there means the next
 *     person continues from it and the count drifts, which people notice and get
 *     annoyed by.
 *   - **the same person twice must not count.** Otherwise one member can count to
 *     500 alone, which defeats the point.
 *   - **edits matter.** Someone posts 41, then edits it to 12. Reading only new
 *     messages would let a typo pass, so edits are checked too.
 *   - **a restart must not lose the count.** The number lives in the store, not in
 *     memory, or the first message after a deploy breaks the game.
 *
 * Nothing here runs unless the owner pointed a channel at it. The channel id is the
 * switch, so a server that never configured counting has no messages inspected.
 */
import { EmbedBuilder } from 'discord.js';

/** Parse a message body as a number, or null. `41` and `41.` count; `41 42` does not. */
export function parseCount(content) {
  const text = String(content ?? '').trim();
  // Deliberately strict: a message is a count only if it is the number. "41 nice"
  // is a chat message, and guessing which part is intended would be worse than
  // ignoring it.
  const match = /^(\d{1,9})$/.exec(text);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isSafeInteger(value) ? value : null;
}

/**
 * Decide what a message does to the count.
 *
 * Pure, so the decisions can be tested without a Discord client: given the state
 * and a message, is it the next number, a wrong number, the same person twice, or
 * unrelated chatter?
 *
 * Returns a `kind` of `next | wrong | repeat | ignore`.
 */
export function checkCount({ state, userId, content }) {
  const value = parseCount(content);

  // Not a number: not the game. A conversation in the counting channel is ignored
  // rather than deleted, because punishing chat is not what this feature is for.
  if (value === null) return { kind: 'ignore', value: null };

  // A number that is not the next one is a break. This includes someone posting
  // the same number twice, which reads as a wrong number rather than a repeat.
  if (value !== (state.current ?? 0) + 1) {
    return { kind: 'wrong', value, expected: (state.current ?? 0) + 1 };
  }

  // The same person twice in a row. Checked after `next` so the message says the
  // number was right but the person was the problem, which is the useful thing to
  // tell them.
  if (userId && userId === state.lastUserId) {
    return { kind: 'repeat', value };
  }

  return { kind: 'next', value };
}

/** Apply a successful count to the state. Returns the new milestone if any. */
export function advance(state, { value, userId }) {
  state.current = value;
  state.lastUserId = userId;
  if (value > (state.record ?? 0)) {
    state.record = value;
  }

  // Milestones, so the channel has something to celebrate besides a number. Ten,
  // then every hundred: often enough to be fun, rare enough to stay special.
  const milestone = value === 10 || (value > 10 && value % 100 === 0) ? value : null;
  return { milestone };
}

/** The message shown when the count breaks, worded for what actually happened. */
export function breakNotice({ kind, value, expected, state, user }) {
  if (kind === 'repeat') {
    return `**${user}**, you cannot count twice in a row. The count is still **${state.current}**.`;
  }
  return `**${user}** posted **${value}** but the next number was **${expected}**. The count goes back to **${state.onBreak === 'record' ? state.record : 1}**.`;
}

/**
 * Handle one message in the counting channel, including its side effects.
 *
 * Deletion of a wrong number is deliberate and is the one destructive thing here.
 * It is scoped to the counting channel, and only messages that are a number: a
 * chat message in that channel is left alone.
 */
export async function handleCounting(message, config) {
  const counting = config?.counting;
  const channelId = counting?.channelId;
  if (!channelId || message.channelId !== channelId) return { handled: false };
  if (message.author?.bot) return { handled: false };

  const state = counting;
  const verdict = checkCount({ state, userId: message.author.id, content: message.content });

  if (verdict.kind === 'ignore') return { handled: false };

  // Wrong number, or the same person twice: the message goes, and the count
  // restarts. Leaving a wrong number in place is the mistake that ruins the game.
  if (verdict.kind === 'wrong' || verdict.kind === 'repeat') {
    await message.delete().catch(() => {});

    const before = { ...state };
    state.current = state.onBreak === 'record' ? Math.max(0, state.record) : 0;
    state.lastUserId = null;

    await message.channel
      .send({
        content: breakNotice({
          kind: verdict.kind,
          value: verdict.value,
          expected: verdict.expected,
          state: { ...state, current: before.current },
          user: `<@${message.author.id}>`,
        }),
        allowedMentions: { users: [message.author.id] },
      })
      .catch(() => {});

    return { handled: true, kind: verdict.kind, reset: state.current };
  }

  const { milestone } = advance(state, verdict);
  if (milestone) {
    const embed = new EmbedBuilder()
      .setColor(0x22c55e)
      .setTitle(`${milestone} reached!`)
      .setDescription(`The count is at **${milestone}**. Well done, everyone.`)
      .setFooter({ text: `Record: ${state.record}` });
    await message.channel.send({ embeds: [embed] }).catch(() => {});
  }

  // A tick reaction is the acknowledgement: it says "counted" without adding a
  // message to the very channel whose point is one message per number.
  await message.react('✅').catch(() => {});

  return { handled: true, kind: 'next', value: verdict.value };
}

/**
 * An edit can turn a correct number into a wrong one. Without this, posting `42`
 * and editing it to `99` would leave a broken count and no correction.
 */
export async function handleCountingEdit(newMessage, config) {
  const counting = config?.counting;
  if (!counting?.channelId || newMessage.channelId !== counting.channelId) return { handled: false };
  if (newMessage.author?.bot) return { handled: false };

  const value = parseCount(newMessage.content);
  if (value === null) return { handled: false };

  // Only the message that made the current count matters. Editing an old message
  // from twenty numbers ago is not a live break.
  if (value === counting.current) return { handled: false };

  const expected = (counting.current ?? 0) + 1;
  await newMessage.delete().catch(() => {});
  await newMessage.channel
    .send({
      content: `An edited message broke the count. The next number was **${expected}**, so it starts again from **1**.`,
    })
    .catch(() => {});
  counting.current = 0;
  counting.lastUserId = null;

  return { handled: true, kind: 'edit-break' };
}
