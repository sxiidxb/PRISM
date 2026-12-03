/**
 * Sending messages as PRISM.
 *
 * Both /say and the dashboard endpoint go through here so the limits are
 * enforced in exactly one place:
 *   - 2,000 characters of plain content
 *   - at most 10 embeds
 *   - a poll can never be combined with embeds or attachments
 *   - poll duration is 1 to 720 hours and layout_type must be 1
 */

export const MAX_CONTENT = 2000;
export const MAX_EMBEDS = 10;
export const MAX_TITLE = 256;
export const MAX_DESCRIPTION = 4096;
export const MIN_POLL_HOURS = 1;
export const MAX_POLL_HOURS = 720;

export class MessageError extends Error {}

const clean = (value) => (typeof value === 'string' ? value.trim() : '');

/**
 * Turn loose input into a Discord message payload.
 *
 * `input` accepts: content, title, description, color, url, footer, imageUrl,
 * thumbnailUrl, poll { question, answers[], hours, multiple }.
 * Everything is optional; an empty payload is rejected by the caller.
 */
export function buildPayload(input = {}) {
  const content = clean(input.content).slice(0, MAX_CONTENT);
  const title = clean(input.title).slice(0, MAX_TITLE);
  const description = clean(input.description).slice(0, MAX_DESCRIPTION);
  const footer = clean(input.footer).slice(0, MAX_CONTENT);
  const url = clean(input.url);
  const imageUrl = clean(input.imageUrl);
  const thumbnailUrl = clean(input.thumbnailUrl);

  const embedRequested = Boolean(title || description || imageUrl || thumbnailUrl || footer || url);
  const poll = input.poll ? buildPoll(input.poll) : null;

  if (poll && embedRequested) {
    throw new MessageError('A poll cannot be sent together with an embed. Send one or the other.');
  }

  const payload = {};

  if (content) payload.content = content;

  if (embedRequested) {
    const embed = {};

    if (title) embed.title = title;
    if (description) embed.description = description;
    if (url && /^https?:\/\//i.test(url)) embed.url = url;

    const color = normalizeColor(input.color);
    if (color !== null) embed.color = color;

    if (imageUrl && /^https?:\/\//i.test(imageUrl)) embed.image = { url: imageUrl };
    if (thumbnailUrl && /^https?:\/\//i.test(thumbnailUrl)) embed.thumbnail = { url: thumbnailUrl };
    if (footer) embed.footer = { text: footer };

    payload.embeds = [embed];
  }

  if (poll) payload.poll = poll;

  if (!payload.content && !payload.embeds && !payload.poll) {
    throw new MessageError('There is nothing to send. Add a message or an embed.');
  }

  return payload;
}

function normalizeColor(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number' && Number.isInteger(value)) {
    return Math.min(0xffffff, Math.max(0, value));
  }
  const text = String(value).trim().replace(/^#/, '');
  if (!/^[0-9a-f]{6}$/i.test(text)) return null;
  return Number.parseInt(text, 16);
}

function buildPoll(input) {
  const question = clean(typeof input === 'string' ? input : input.question).slice(0, 300);
  const answers = (Array.isArray(input.answers) ? input.answers : [])
    .map((answer) => (typeof answer === 'string' ? answer : answer?.text))
    .map((answer) => clean(answer).slice(0, 55))
    .filter(Boolean)
    .slice(0, 10);

  if (!question) throw new MessageError('A poll needs a question.');
  if (answers.length < 2) throw new MessageError('A poll needs at least two answers.');

  const hours = Number(input.hours ?? 24);
  const duration = Math.min(MAX_POLL_HOURS, Math.max(MIN_POLL_HOURS, Number.isFinite(hours) ? Math.round(hours) : 24));

  return {
    question: { text: question },
    answers: answers.map((text) => ({ poll_media: { text } })),
    duration,
    allow_multiselect: Boolean(input.multiple),
    // Discord only supports layout type 1 (default) today.
    layout_type: 1,
  };
}

/**
 * Resolve a channel the bot may actually post in, or explain why not.
 * Missing VIEW_CHANNEL is a normal situation, not a crash.
 */
export async function resolveChannel(guild, channelId) {
  const channel = guild.channels.cache.get(channelId) ?? (await guild.channels.fetch(channelId).catch(() => null));

  if (!channel) throw new MessageError('That channel no longer exists.');
  if (!channel.isTextBased() || channel.isVoiceBased?.()) {
    throw new MessageError('Pick a text or announcement channel.');
  }

  const me = guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
  const permissions = me ? channel.permissionsFor(me) : null;

  if (permissions && !permissions.has('ViewChannel')) {
    throw new MessageError(`I cannot see #${channel.name}. Give me View Channel there.`);
  }
  if (permissions && !permissions.has('SendMessages')) {
    throw new MessageError(`I cannot post in #${channel.name}. Give me Send Messages there.`);
  }
  return channel;
}

export function canEmbed(guild, channel) {
  const me = guild.members.me;
  const permissions = me ? channel.permissionsFor(me) : null;
  return permissions ? permissions.has('EmbedLinks') : true;
}

/**
 * Send a message and return where it landed. Works for both plain messages and
 * embeds; the caller decides whether to include a link back.
 */
export async function sendToChannel(guild, channelId, input) {
  const payload = buildPayload(input);
  const channel = await resolveChannel(guild, channelId);

  if (payload.embeds && !canEmbed(guild, channel)) {
    throw new MessageError(`I need Embed Links in #${channel.name} to post that.`);
  }

  const message = await channel.send(payload);
  return { message, channel };
}
