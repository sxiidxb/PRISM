import { resolveLogChannel } from '../moderation/enforce.js';

/** Send an event embed to the guild's logging channel, if one is configured. */
export async function sendGuildLog(guild, config, embed) {
  const channelId = config.logs?.channelId;
  if (!channelId) return false;
  const channel = await resolveLogChannel(guild, { logChannelId: channelId });
  if (!channel) return false;
  try {
    await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
    return true;
  } catch {
    return false;
  }
}
