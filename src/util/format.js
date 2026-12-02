export function truncate(text, max = 400) {
  const value = String(text ?? '');
  if (value.length <= max) return value;
  return `${value.slice(0, max - 1)}…`;
}

/** Strip anything that would break a Discord code block. */
export function codeBlock(text, max = 500) {
  const safe = String(text ?? '')
    .replace(/```/g, '``\u200b`')
    .replace(/\u200b/g, '');
  return `\`\`\`\n${truncate(safe, max)}\n\`\`\``;
}

export function duration(minutes) {
  if (!minutes || minutes <= 0) return 'none';
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return `${Math.round(minutes / 60)}h`;
  return `${Math.round(minutes / 1440)}d`;
}

export function discordTimestamp(ms) {
  return `<t:${Math.floor(ms / 1000)}:f>`;
}

export function relativeTimestamp(ms) {
  return `<t:${Math.floor(ms / 1000)}:R>`;
}

export function accountAgeDays(createdTimestamp) {
  return (Date.now() - createdTimestamp) / 86_400_000;
}

export function jumpLink(guildId, channelId, messageId) {
  return `https://discord.com/channels/${guildId}/${channelId}/${messageId}`;
}
