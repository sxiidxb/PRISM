import { buildContext } from '../detection/normalize.js';

const cooldowns = new Map();
const COOLDOWN_MS = 8_000;

/**
 * Simple trigger -> response auto-responder.
 * Matching is normalised, so "How Do I Verify" matches "how do i verify".
 * One reply per channel per trigger per cooldown window prevents loops.
 */
export async function maybeAutoRespond(message, config) {
  const responders = config.autoresponders ?? [];
  if (!responders.length || message.author.bot) return false;

  const content = buildContext(message.content).squashedCompact;
  if (content.length < 2) return false;

  for (const entry of responders) {
    const trigger = buildContext(entry.trigger).squashedCompact;
    if (!trigger || !content.includes(trigger)) continue;

    const key = `${message.channelId}:${trigger}`;
    const now = Date.now();
    if (now - (cooldowns.get(key) ?? 0) < COOLDOWN_MS) return false;
    cooldowns.set(key, now);

    await message
      .reply({ content: entry.response, allowedMentions: { repliedUser: false } })
      .catch(() => {});
    return true;
  }

  return false;
}
