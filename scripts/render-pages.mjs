// Dev-only: render the new dashboard pages to HTML files so they can be opened
// or screenshotted without a live gateway connection.
// Usage: node scripts/render-pages.mjs
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { automationsPage, modmailPage, scheduledPage, sendPage, websitePage } from '../src/dashboard/renderFeatures.js';
import { communityPage } from '../src/dashboard/render.js';
import { modulesPage } from '../src/dashboard/renderLicense.js';
import { withCsrf } from '../src/dashboard/render.js';
import { DEFAULT_GUILD_CONFIG } from '../src/store.js';

const out = path.join(os.tmpdir(), 'opencode', 'prism-pages');
fs.mkdirSync(out, { recursive: true });

const guild = {
  id: '123456789012345678',
  name: 'Quiet Corner',
  memberCount: 128,
  icon: null,
  channels: { cache: new Map() },
  roles: { cache: new Map() },
  members: { me: { permissions: { has: () => true } } },
};

const user = { userId: '1052909930073567232', username: 'owner', globalName: 'Owner', guilds: [guild] };
const config = structuredClone(DEFAULT_GUILD_CONFIG);
config.license = { status: 'active', expiresAt: null, activatedAt: Date.now() };
config.automations.sticky = { enabled: true, channelId: '111111111111111111', message: 'Read #rules before posting.', every: 8 };
config.automations.antiRaid = { enabled: true, joins: 10, seconds: 60, action: 'lockdown' };
config.modmail.enabled = true;
config.modmail.inboxChannelId = '222222222222222222';
config.modmail.snippets = [{ name: 'refund', body: 'We have started your refund.' }];
config.websiteFeed = { ...config.websiteFeed, enabled: true, url: 'https://example.com/rss.xml', channelId: '111111111111111111' };

const channels = [
  { id: '111111111111111111', name: '#general' },
  { id: '222222222222222222', name: '#staff' },
];
const roles = [{ id: '399999999999999999', name: 'Staff' }];
const categories = [{ id: '444444444444444444', name: 'Tickets' }];

const thread = {
  id: 7,
  userTag: 'quiet#0001',
  userId: '42',
  channelId: '222222222222222222',
  status: 'open',
  createdAt: Date.now() - 3_600_000,
  lastMessageAt: Date.now() - 60_000,
};

const pages = {
  automations: automationsPage({ user, guild, config, channels, voiceChannels: [] }),
  modmail: modmailPage({ user, guild, config, channels, roles, threads: [thread] }),
  website: websitePage({ user, guild, config, channels, posts: [], siteBase: 'https://dashboard.prismbot.cc.cd' }),
  send: sendPage({ user, guild, config, channels }),
  modules: modulesPage({ user, guild, config, license: { active: true, status: 'active' } }),
  community: communityPage({ user, guild, config, channels, categories, roles }),
  scheduled: scheduledPage({
    user,
    guild,
    config,
    channels,
    tasks: [
      { id: 1, kind: 'announcement', status: 'pending', runAt: Date.now() + 7_200_000, channelId: '111111111111111111', payload: { text: 'Doors open in two hours.' }, repeats: null },
      { id: 2, kind: 'announcement', status: 'pending', runAt: Date.now() + 86_400_000, channelId: '222222222222222222', payload: { text: 'Weekly staff meeting.' }, repeats: 86_400_000 },
    ],
    giveaways: [
      { id: 1, prize: 'Nitro', status: 'running', endsAt: Date.now() + 3_600_000, entries: new Array(12), winnerIds: [] },
      { id: 2, prize: 'Steam key', status: 'ended', endsAt: Date.now() - 3_600_000, entries: new Array(5), winnerIds: ['42'] },
    ],
  }),
};

for (const [name, html] of Object.entries(pages)) {
  const file = path.join(out, `${name}.html`);
  fs.writeFileSync(file, withCsrf(html, 'dev-token'.repeat(6)), 'utf8');
  console.log('wrote', file);
}
