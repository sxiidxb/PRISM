// Dev-only: prove every dashboard page renders with a real CSRF token.
// Usage: node scripts/test-csrf.mjs
import assert from 'node:assert/strict';
import * as view from '../src/dashboard/render.js';
import * as license from '../src/dashboard/renderLicense.js';
import * as admin from '../src/dashboard/admin.js';
import * as features from '../src/dashboard/renderFeatures.js';
import { DEFAULT_GUILD_CONFIG } from '../src/store.js';

const token = 'a'.repeat(48);
const guild = {
  id: '123456789012345678',
  name: 'Test <b>Server</b>',
  memberCount: 42,
  members: { me: { permissions: { has: () => true } } },
};
const user = { id: '1', username: 'tester', globalName: 'Tester', guilds: [guild] };
const config = structuredClone(DEFAULT_GUILD_CONFIG);
const licenseState = { active: true, plan: 'pro', expiresAt: Date.now() + 86400000 };

const pages = {
  landingPage: view.landingPage({ error: null, configured: true }),
  guildPickerPage: view.guildPickerPage({ user, guilds: [guild], botGuildIds: new Set([guild.id]) }),
  overviewPage: view.overviewPage({
    user, guild, config, license: licenseState,
    stats: {
      total: 3, actions: 12,
      byType: { username: 2, report: 1 },
      bySeverity: { low: 1, high: 2 },
    },
  }),
  moderationPage: view.moderationPage({ user, guild, config, channels: [], roles: [] }),
  usernamePage: view.usernamePage({ user, guild, config }),
  communityPage: view.communityPage({ user, guild, config, channels: [], categories: [], roles: [] }),
  logsPage: view.logsPage({ user, guild, config, channels: [] }),
  casesPage: view.casesPage({
    user,
    guild,
    cases: [
      {
        id: 7,
        createdAt: Date.now(),
        type: 'automod',
        userId: '123456789012345678',
        severity: 'high',
        action: 'timeout',
        label: '<script>alert(1)</script>',
      },
    ],
    filter: '',
  }),
  modulesPage: license.modulesPage({ user, guild, config, license: licenseState }),
  activationPage: license.activationPage({ user, guild, config, license: licenseState }),
  lockedPage: license.lockedPage({ user, guild, license: { active: false, status: 'inactive' }, pendingRequest: null }),
  adminPage: admin.adminPage({
    user,
    guilds: [guild],
    requests: [],
    audit: [],
  }),
  automationsPage: features.automationsPage({ user, guild, config, channels: [], voiceChannels: [] }),
  modmailPage: features.modmailPage({ user, guild, config, channels: [], roles: [], threads: [] }),
  websitePage: features.websitePage({ user, guild, config, channels: [], posts: [], siteBase: 'https://dashboard.example' }),
  sendPage: features.sendPage({ user, guild, config, channels: [] }),
  scheduledPage: features.scheduledPage({
    user,
    guild,
    config,
    channels: [{ id: '111111111111111111', name: '#general' }],
    tasks: [
      { id: 1, kind: 'announcement', status: 'pending', runAt: Date.now() + 3_600_000, channelId: '111111111111111111', payload: { text: 'Later' }, repeats: null },
    ],
    giveaways: [
      { id: 1, prize: 'Nitro', status: 'running', endsAt: Date.now() + 3_600_000, entries: ['a', 'b'], winnerIds: [] },
    ],
  }),
  scanPage: features.scanPage({
    user,
    guild,
    scan: {
      at: Date.now() - 60_000,
      by: 'system',
      summary: { counts: { textChannels: 4, voiceChannels: 1, roles: 6 }, autoMod: { supported: true, rules: [] } },
      warnings: ['Move the PRISM role above Muted.'],
      suggestions: [
        { field: 'logs.channelId', label: 'Event logs', kind: 'channel', value: '111111111111111111', valueName: '#mod-logs', confidence: 'high', reason: 'Looks like the log channel.', applied: false },
      ],
      applied: [],
    },
  }),
  errorPage: view.errorPage('Not found', 'That page does not exist.'),
};

let checked = 0;
let forms = 0;

for (const [name, html] of Object.entries(pages)) {
  if (!html) continue;
  const out = view.withCsrf(html, token);
  assert.ok(!out.includes('{{CSRF}}'), `${name}: placeholder survived`);
  assert.ok(!/name="_csrf"\s+value=""/.test(out), `${name}: empty token`);

  const count = (out.match(/name="_csrf"/g) || []).length;
  // Only POST forms mutate state, so only they must carry a token.
  const postForms = (out.match(/<form\b[^>]*method="post"/gi) || []).length;
  assert.equal(count, postForms, `${name}: ${postForms} POST forms but ${count} tokens`);

  forms += count;
  checked += 1;

  assert.ok(!/<script/i.test(out), `${name}: unexpected inline script`);
  console.log(`${name.padEnd(16)} forms=${count} len=${out.length}`);
}

assert.ok(checked >= 10, 'too few pages rendered');
assert.ok(forms >= 7, `only ${forms} forms carry a token`);
console.log(`\nok: ${checked} pages, ${forms} forms, zero {{CSRF}} placeholders`);

// Hostile guild name must never come out as raw markup.
const hostile = view.guildPickerPage({
  user: { ...user, guilds: [{ id: '1', name: '<img src=x onerror=alert(1)>' }] },
  guilds: [{ id: '1', name: '<img src=x onerror=alert(1)>' }],
  botGuildIds: new Set(),
});
assert.ok(!hostile.includes('<img src=x'), 'guild name was not escaped');
console.log('ok: hostile guild name is escaped');
