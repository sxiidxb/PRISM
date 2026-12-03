/**
 * Smoke test for the new feature pages and API routes.
 *
 * Renders every new dashboard page against a fake guild/config, then exercises
 * the pure helpers (payload limits, feed parsing, automation form reading).
 * No network and no Discord connection, so it can run anywhere.
 *
 * Run: node scripts/test-features.mjs
 */
import assert from 'node:assert/strict';
import { ChannelType } from 'discord.js';
import {
  automationsPage,
  modmailPage,
  sendPage,
  websitePage,
} from '../src/dashboard/renderFeatures.js';
import { buildPayload, MessageError } from '../src/services/messages.js';
import { parseFeed } from '../src/services/websiteFeed.js';
import { applyForm } from '../src/automation/config.js';
import { withCsrf } from '../src/dashboard/render.js';
import { Store } from '../src/store.js';
import { licenseState } from '../src/licensing.js';

let checks = 0;
const ok = (label) => {
  checks += 1;
  console.log(`  ok  ${label}`);
};

// ------------------------------------------------------------ fake guild
const guild = {
  id: '123456789012345678',
  name: 'Test Server',
  memberCount: 42,
  channels: {
    cache: new Map([
      ['111111111111111111', { id: '111111111111111111', name: 'general', type: ChannelType.GuildText }],
      ['222222222222222222', { id: '222222222222222222', name: 'staff', type: ChannelType.GuildText }],
      ['333333333333333333', { id: '333333333333333333', name: 'Lounge', type: ChannelType.GuildVoice }],
    ]),
  },
  roles: {
    cache: new Map([
      ['999999999999999999', { id: '999999999999999999', name: 'Staff', position: 5, managed: false }],
    ]),
  },
  members: { me: { permissions: { has: () => true } } },
};

const channels = [{ id: '111111111111111111', name: '#general' }, { id: '222222222222222222', name: '#staff' }];
const voiceChannels = [{ id: '333333333333333333', name: 'Lounge' }];
const roles = [{ id: '999999999999999999', name: 'Staff' }];

const store = new Store('./data/__features.json');
store.load();
const config = store.getGuild(guild.id);

const user = { userId: '1052909930073567232', username: 'owner', guilds: [] };

console.log('\nDashboard pages');

for (const [name, page, extra] of [
  ['automations', automationsPage, { channels, voiceChannels }],
  ['modmail', modmailPage, { channels, roles, threads: [] }],
  ['website', websitePage, { channels, posts: [], siteBase: 'https://dashboard.prismbot.cc.cd' }],
  ['send', sendPage, { channels }],
]) {
  const html = withCsrf(page({ user, guild, config, flash: null, ...extra }), 'csrf-token');
  assert.match(html, /<!doctype html>/i, `${name}: shell`);
  assert.match(html, /name="_csrf" value="csrf-token"/, `${name}: csrf`);
  // Every page must escape interpolation and never leak raw config objects.
  assert.doesNotMatch(html, /\[object Object\]/, `${name}: no object leak`);
  assert.match(html, new RegExp(`href="/g/${guild.id}`), `${name}: nav links`);
  ok(`${name} page renders with CSRF and nav`);
}

// Locked servers must not show the new tabs at all.
const { nav } = await import('../src/dashboard/render.js');
assert.doesNotMatch(nav(guild.id, 'overview', { locked: true }), /automations/, 'locked nav hides tabs');
ok('locked nav hides new tabs');

console.log('\nMessage payload limits');

const plain = buildPayload({ content: 'hello' });
assert.deepEqual(plain, { content: 'hello' });
ok('plain content');

const embed = buildPayload({ title: 'Title', description: 'Body', color: '#2fe06b' });
assert.equal(embed.embeds[0].color, 0x2fe06b);
ok('embed colour parsed');

assert.throws(() => buildPayload({ content: 'x'.repeat(2500) }) && buildPayload({ content: '' }), MessageError);
ok('empty payload rejected');

assert.throws(
  () => buildPayload({ poll: { question: 'Q', answers: ['a', 'b'] }, title: 'T' }),
  /cannot be sent together/,
);
ok('poll plus embed rejected');

const poll = buildPayload({ poll: { question: 'Q', answers: ['a', 'b'], hours: 9999, multiple: true } });
assert.equal(poll.poll.duration, 720);
assert.equal(poll.poll.layout_type, 1);
assert.equal(poll.poll.allow_multiselect, true);
ok('poll clamped to 720h and layout 1');

assert.throws(() => buildPayload({ poll: { question: 'Q', answers: ['only'] } }), /at least two/);
ok('poll needs two answers');

const long = buildPayload({ content: 'x'.repeat(2500) });
assert.equal(long.content.length, 2000);
ok('content clamped to 2000');

console.log('\nFeed parsing');

const rss = `<?xml version="1.0"?><rss><channel><title>Blog</title>
<item><title>First &amp; best</title><link>https://example.com/1</link><guid>p1</guid>
<description><![CDATA[<p>Hello <b>world</b></p>]]></description></item>
<item><title>Second</title><link>https://example.com/2</link><guid>p2</guid><description>Plain</description></item>
</channel></rss>`;

const parsed = parseFeed(rss);
assert.equal(parsed.title, 'Blog');
assert.equal(parsed.items.length, 2);
assert.equal(parsed.items[0].id, 'p1');
assert.equal(parsed.items[0].title, 'First & best');
assert.equal(parsed.items[0].summary, 'Hello world');
ok('RSS items, entities and CDATA');

const atom = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Atom</title>
<entry><title>One</title><link href="https://example.com/a"/><id>tag:1</id><summary>Short</summary></entry>
</feed>`;

const atomParsed = parseFeed(atom);
assert.equal(atomParsed.items.length, 1);
assert.equal(atomParsed.items[0].url, 'https://example.com/a');
assert.equal(atomParsed.items[0].id, 'tag:1');
ok('Atom entry with href link');

assert.deepEqual(parseFeed('not xml'), { title: null, items: [] });
ok('garbage feed does not throw');

console.log('\nAutomation form');

config.automations.sticky.message = 'keep me';
applyForm(
  config,
  {
    auto_antiRaid: 'on',
    auto_antiRaid_joins: '999',
    auto_sticky: 'on',
    auto_sticky_message: 'Read the rules',
    auto_sticky_every: '12',
    auto_spam: 'off',
    auto_voiceCreate_channelId: '333333333333333333',
    auto_starboard_channelId: 'does-not-exist',
    auto_caps_percent: 'abc',
  },
  guild,
);

assert.equal(config.automations.antiRaid.enabled, true);
assert.equal(config.automations.antiRaid.joins, 100, 'number clamped to max');
assert.equal(config.automations.sticky.message, 'Read the rules');
assert.equal(config.automations.sticky.every, 12);
assert.equal(config.automations.spam.enabled, false, 'unchecked toggle turns off');
assert.equal(config.automations.voiceCreate.channelId, '333333333333333333');
assert.equal(config.automations.starboard.channelId, null, 'unknown channel dropped');
assert.equal(config.automations.caps.percent, 70, 'bad number falls back');
ok('form applies toggles, clamps numbers, drops bad channels');

console.log('\nStore and licence');

config.license.status = 'active';
assert.equal(licenseState(config).active, true);

const thread = store.addModmailThread({ guildId: guild.id, userId: '42', userTag: 'person' });
assert.equal(store.findModmailByChannel(thread.channelId), null, 'null channel is not matched');
thread.channelId = '222222222222222222';
assert.equal(store.findOpenModmailForUser('42').length, 1);
ok('modmail thread lookup');

store.saveWebsitePost({ guildId: guild.id, externalId: 'p1', messageId: 'm1' });
store.saveWebsitePost({ guildId: guild.id, externalId: 'p1', messageId: 'm2' });
assert.equal(store.listWebsitePosts(guild.id).length, 1, 'same post updates in place');
assert.equal(store.findWebsitePost(guild.id, 'p1').messageId, 'm2');
ok('website post deduplicates by external id');

console.log(`\n${checks} checks passed.\n`);
