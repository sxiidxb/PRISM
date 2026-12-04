/**
 * Website post sync.
 *
 * Two ways a post reaches Discord:
 *   1. The site pushes it: POST /api/integrations/website-post (token auth).
 *      `action: "Published"` posts, `action: "Updated"` edits the message we
 *      recorded for that post id, so nothing is duplicated.
 *   2. PRISM polls an RSS or Atom feed and posts anything new.
 *
 * Deduplication is by item id, stored in store.websitePosts. The poller also
 * sends ETag / If-Modified-Since so a quiet feed costs almost nothing.
 */
import { EmbedBuilder } from 'discord.js';
import { env } from '../config.js';
import { MessageError, canEmbed, resolveChannel } from './messages.js';

const COLORS = { prism: 0x2fe06b, updated: 0x5865f2, bad: 0xff6b6b };
const MAX_ITEMS_PER_POLL = 5;
const FEED_TIMEOUT_MS = 10_000;

/** Decode the handful of entities feeds actually use, without a dependency. */
function decodeEntities(text = '') {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&([a-z]+);/gi, (match, name) => named[name.toLowerCase()] ?? match);
}

const stripTags = (text = '') =>
  decodeEntities(text)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/[ \t]+/g, ' ')
    .trim();

function firstTag(xml, tag) {
  const match = xml.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'i'));
  return match ? decodeEntities(match[1]).trim() : '';
}

function attr(xml, tag, name) {
  const match = xml.match(new RegExp(`<${tag}[^>]*\\s${name}=["']([^"']+)["']`, 'i'));
  return match ? decodeEntities(match[1]).trim() : '';
}

/**
 * Minimal RSS 2.0 / Atom parser. Good enough for a blog feed, and it never
 * throws on odd markup: a malformed item is simply skipped.
 */
export function parseFeed(xml) {
  if (typeof xml !== 'string' || !xml.trim()) return { title: null, items: [] };

  const isAtom = /<feed[\s>]/i.test(xml);
  const feedTitle = isAtom ? firstTag(xml, 'title') : firstTag(xml.slice(0, 4000), 'title');
  const blocks = isAtom
    ? [...xml.matchAll(/<entry[\s>][\s\S]*?<\/entry>/gi)].map((match) => match[0])
    : [...xml.matchAll(/<item[\s>][\s\S]*?<\/item>/gi)].map((match) => match[0]);

  const items = [];

  for (const block of blocks) {
    const title = stripTags(firstTag(block, 'title')).slice(0, 256);
    let link = firstTag(block, 'link');

    if (!link && isAtom) {
      const href = block.match(/<link[^>]*\shref=["']([^"']+)["']/i);
      link = href ? decodeEntities(href[1]) : '';
    }
    if (!link) link = firstTag(block, 'guid');

    const id =
      firstTag(block, 'guid') ||
      firstTag(block, 'id') ||
      link ||
      `${title}:${firstTag(block, 'pubDate') || firstTag(block, 'updated')}`;

    const summary =
      stripTags(firstTag(block, 'content:encoded')) ||
      stripTags(firstTag(block, 'description')) ||
      stripTags(firstTag(block, 'summary')) ||
      stripTags(firstTag(block, 'content'));

    const published =
      firstTag(block, 'pubDate') || firstTag(block, 'published') || firstTag(block, 'updated') || null;

    const image =
      attr(block, 'enclosure', 'url') ||
      (block.match(/<media:content[^>]*\surl=["']([^"']+)["']/i)?.[1] ?? '') ||
      (block.match(/<media:thumbnail[^>]*\surl=["']([^"']+)["']/i)?.[1] ?? '');

    if (!title && !link) continue;

    items.push({
      id: String(id).slice(0, 200),
      title: title || 'New post',
      url: /^https?:\/\//i.test(link) ? link : null,
      summary: summary.slice(0, 1000),
      published,
      image: /^https?:\/\//i.test(image) ? image : null,
    });
  }

  return { title: feedTitle || null, items };
}

/** Fetch a feed with conditional headers so a quiet feed is nearly free. */
export async function fetchFeed(url, { etag = null, lastModified = null } = {}) {
  if (!/^https?:\/\//i.test(url)) throw new MessageError('The feed address must start with http:// or https://');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FEED_TIMEOUT_MS);

  try {
    const headers = { 'user-agent': `PRISM/1.0${env.publicSiteUrl ? ` (+${env.publicSiteUrl})` : ''}` };
    if (etag) headers['if-none-match'] = etag;
    if (lastModified) headers['if-modified-since'] = lastModified;

    const response = await fetch(url, { headers, signal: controller.signal, redirect: 'follow' });
    if (response.status === 304) return { notModified: true, etag, lastModified };
    if (!response.ok) throw new MessageError(`The feed answered ${response.status}.`);

    const text = await response.text();
    return {
      notModified: false,
      text,
      etag: response.headers.get('etag'),
      lastModified: response.headers.get('last-modified'),
      feed: parseFeed(text),
    };
  } catch (err) {
    if (err.name === 'AbortError') throw new MessageError('The feed took too long to answer.');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export function buildPostEmbed(item, { updated = false, siteName = null } = {}) {
  const embed = new EmbedBuilder()
    .setColor(updated ? COLORS.updated : COLORS.prism)
    .setTitle((item.title || 'New post').slice(0, 256))
    .setTimestamp();

  if (item.summary) embed.setDescription(item.summary.slice(0, 4000));
  if (item.url) embed.setURL(item.url);
  if (siteName) embed.setFooter({ text: updated ? `${siteName} · updated` : siteName });
  if (item.image) embed.setImage(item.image);

  return embed;
}

/**
 * Publish or update one post.
 *
 * Returns { messageId, updated }. An "Updated" action with an existingMessageId
 * (or a stored one) edits in place; if the message is gone it posts fresh, which
 * is what a user expects rather than an error.
 */
export async function publishPost(client, guild, config, post, { action = 'Published' } = {}) {
  const channelId = post.channelId || config.websiteFeed?.channelId;
  if (!channelId) throw new MessageError('No channel is set for website posts.');

  const channel = await resolveChannel(guild, channelId);
  if (!canEmbed(guild, channel)) {
    throw new MessageError(`I need Embed Links in #${channel.name} to post the update.`);
  }

  const normalized = action === 'Updated' ? 'Updated' : 'Published';
  const externalId = String(post.id ?? post.url ?? post.title ?? '').trim();
  if (!externalId) throw new MessageError('Each post needs an id, url or title.');

  const record = client.store.findWebsitePost(guild.id, externalId);

  const item = {
    title: post.title ?? record?.title ?? 'New post',
    summary: post.summary ?? post.description ?? '',
    url: post.url ?? null,
    image: post.image ?? null,
  };

  const embed = buildPostEmbed(item, {
    updated: normalized === 'Updated',
    siteName: post.siteName ?? guild.name,
  });

  if (normalized === 'Updated') {
    const targetId = post.existingMessageId || record?.messageId;
    if (targetId) {
      const edited = await channel.messages
        .edit(targetId, { embeds: [embed] })
        .then(() => true)
        .catch(() => false);

      if (edited) {
        client.store.saveWebsitePost({
          guildId: guild.id,
          externalId,
          messageId: targetId,
          channelId: channel.id,
          title: item.title,
        });
        return { messageId: targetId, updated: true };
      }
    }
    // Nothing to edit: fall through and post it as new.
  }

  const message = await channel.send({ embeds: [embed] });
  client.store.saveWebsitePost({
    guildId: guild.id,
    externalId,
    messageId: message.id,
    channelId: channel.id,
    title: item.title,
  });

  return { messageId: message.id, updated: false };
}

/**
 * Poll the feed stored on a guild config and post new items oldest-first, so a
 * burst of posts reads in order. Returns a small summary for the dashboard.
 */
export async function pollGuildFeed(client, guild, config) {
  const feed = config.websiteFeed;
  if (!feed?.enabled || !feed.url || !feed.channelId) {
    return { skipped: true, reason: 'not configured' };
  }

  let result;
  try {
    result = await fetchFeed(feed.url, { etag: feed.etag, lastModified: feed.lastModified });
  } catch (err) {
    feed.lastError = err.message;
    feed.lastCheckedAt = Date.now();
    client.store.touchGuild(guild.id);
    return { error: err.message };
  }

  feed.lastCheckedAt = Date.now();

  if (result.notModified) {
    feed.lastError = null;
    client.store.touchGuild(guild.id);
    return { notModified: true, posted: 0 };
  }

  feed.etag = result.etag ?? feed.etag;
  feed.lastModified = result.lastModified ?? feed.lastModified;
  feed.lastError = null;

  const items = (result.feed?.items ?? []).slice(0, MAX_ITEMS_PER_POLL).reverse();
  let posted = 0;

  for (const item of items) {
    if (client.store.findWebsitePost(guild.id, item.id)) continue;
    try {
      await publishPost(client, guild, config, { ...item, siteName: result.feed?.title ?? guild.name });
      posted += 1;
    } catch (err) {
      feed.lastError = err.message;
      break;
    }
  }

  client.store.touchGuild(guild.id);
  return { posted, items: result.feed?.items?.length ?? 0 };
}
