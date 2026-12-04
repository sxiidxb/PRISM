/**
 * Suggestions.
 *
 * A channel where members post an idea and the server votes with reactions. The
 * part that makes this worth having rather than just using a normal channel is
 * that the vote is *recorded*: a staff member can sort by score, and the decision
 * is announced back into the channel with the numbers attached. A suggestion that
 * vanishes without a verdict is why people stop making suggestions.
 *
 * Deliberately not automatic approval. A reaction count is a popularity signal,
 * not a decision, and a bot that auto-approves whatever gets ten thumbs up is a
 * bot that lets whoever shouts loudest run the server.
 */
import { EmbedBuilder } from 'discord.js';

/**
 * Whether this message should become a suggestion.
 *
 * A suggestion is posted in the configured channel and is not a vote, a command or
 * a one-word reply. A message that is just "+1" is not an idea, and converting it
 * into a permanent embed would be noise.
 */
export function isSuggestionMessage(message, config) {
  const channelId = config?.suggestions?.channelId;
  if (!channelId || message.channelId !== channelId) return false;
  if (message.author?.bot) return false;
  if (message.system) return false;

  const content = String(message.content ?? '').trim();
  if (content.length < 8) return false;
  // A bare link is not a suggestion either; it is either spam or a reference, and
  // staff should see it as a normal message.
  if (/^https?:\/\/\S+$/i.test(content)) return false;

  return true;
}

/** The embed a suggestion becomes once it is registered. */
export function suggestionEmbed({ message, votes = { up: 0, down: 0 }, status = 'open', by = null }) {
  const embed = new EmbedBuilder()
    .setColor(status === 'approved' ? 0x22c55e : status === 'denied' ? 0xef4444 : 0x5865f2)
    .setAuthor({
      name: message.author?.username ?? 'Member',
      iconURL: message.author?.displayAvatarURL?.() ?? undefined,
    })
    .setDescription(String(message.content ?? '').slice(0, 3500))
    .addFields(
      { name: '👍', value: String(votes.up ?? 0), inline: true },
      { name: '👎', value: String(votes.down ?? 0), inline: true },
    )
    .setFooter({
      text:
        status === 'approved'
          ? `Approved${by ? ` by ${by}` : ''}`
          : status === 'denied'
            ? `Not taken forward${by ? ` (${by})` : ''}`
            : 'Vote with the reactions below',
    })
    .setTimestamp(message.createdTimestamp ?? Date.now());

  // Keep the original text, so a length limit on the embed does not lose it all.
  if (message.attachments?.size) {
    embed.addFields({ name: 'Attachments', value: `${message.attachments.size} file(s)` });
  }

  return embed;
}

/**
 * Turn a member's message into a suggestion.
 *
 * The original message is deleted and replaced by the embed so the channel reads as
 * a list of ideas with their scores, rather than a chat with votes scattered
 * through it. Reposting under the bot's name also means the embed survives the
 * member editing their message later to say something else - the stored text is
 * what was voted on.
 */
export async function collectSuggestion(message, config) {
  if (!isSuggestionMessage(message, config)) return { collected: false };

  const settings = config.suggestions ?? {};
  const up = settings.upvote || '👍';
  const down = settings.downvote || '👎';

  const embed = suggestionEmbed({ message, votes: { up: 0, down: 0 } });

  let posted;
  try {
    posted = await message.channel.send({ embeds: [embed] });
  } catch {
    return { collected: false };
  }

  await message.delete().catch(() => {});

  // Reactions are the vote. Added in order so the upvote is always the left one.
  await posted.react(up).catch(() => {});
  await posted.react(down).catch(() => {});

  return {
    collected: true,
    messageId: posted.id,
    authorId: message.author.id,
    body: String(message.content ?? '').slice(0, 3500),
    up,
    down,
  };
}

/**
 * Score a suggestion from its reactions.
 *
 * Discord's reaction count includes the bot's own reaction added when the message
 * was posted, so both counts start at 1 and are subtracted. Otherwise a suggestion
 * with no votes reads as one upvote.
 */
export function scoreSuggestion(message, { up = '👍', down = '👎' } = {}) {
  // discord.js exposes reactions as a Collection (a Map subclass), which has no
  // `find` on a plain Map. Iterating values works for both.
  const reactions = [...(message.reactions?.cache?.values?.() ?? [])];
  const find = (emoji) => reactions.find((reaction) => reaction.emoji?.name === emoji) ?? null;

  const upReaction = find(up);
  const downReaction = find(down);

  const upCount = Math.max(0, (upReaction?.count ?? 0) - (upReaction ? 1 : 0));
  const downCount = Math.max(0, (downReaction?.count ?? 0) - (downReaction ? 1 : 0));

  return { up: upCount, down: downCount, score: upCount - downCount };
}

/** The announcement posted when staff make a decision. */
export async function announceDecision(channel, { body, status, score, by }) {
  const embed = new EmbedBuilder()
    .setColor(status === 'approved' ? 0x22c55e : 0xef4444)
    .setTitle(status === 'approved' ? 'Suggestion approved' : 'Suggestion not taken forward')
    .setDescription(body.slice(0, 3000))
    .addFields({ name: 'Votes', value: `${score.up} 👍 · ${score.down} 👎`, inline: true })
    .setFooter({ text: by ? `Decided by ${by}` : 'Decided by staff' });

  return channel.send({ embeds: [embed] }).catch(() => null);
}
