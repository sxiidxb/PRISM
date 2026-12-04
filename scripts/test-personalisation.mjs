// The personalisation wave: cards, themes, levels, shop, utilities, engagement
// and the public leaderboard.
//
// The important promise this file exists to protect is that **Preview never
// saves**. A preview that quietly wrote the config would let an owner change a
// live card while thinking they were only looking at it, which is the exact
// failure the button was meant to prevent.
//
// Run: node scripts/test-personalisation.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Store } from '../src/store.js';

const dir = mkdtempSync(path.join(tmpdir(), 'prism-personal-'));
process.env.DATA_DIR = dir;
process.env.DISCORD_CLIENT_SECRET = 'test-secret';
process.env.DASHBOARD_PORT = '3198';
process.env.DASHBOARD_HOST = '127.0.0.1';
process.env.DASHBOARD_BASE_URL = 'http://127.0.0.1:3198';
process.env.OWNER_DISCORD_ID = '42';
process.env.CLIENT_ID = '123456789012345678';

const GUILD_ID = '123456789012345678';
const STAFF_ROLE = '399999999999999999';
const GENERAL = '311111111111111111';

let passed = 0;
const ok = (label) => {
  passed += 1;
  console.log(`  ok  ${label}`);
};

// --- Discord API stub, only what the OAuth callback touches ------------------
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const target = String(url);
  if (target.includes('/oauth2/token')) {
    return new Response(JSON.stringify({ access_token: 'stub-token', token_type: 'Bearer' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  if (target.includes('/users/@me/guilds')) {
    return new Response(JSON.stringify([{ id: GUILD_ID, name: 'Test server', owner: true, permissions: '0' }]), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  if (target.includes('/users/@me')) {
    return new Response(JSON.stringify({ id: '42', username: 'owner', global_name: 'Owner' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  return realFetch(url, init);
};

const { startDashboard } = await import('../src/dashboard/server.js');
const { activateGuild } = await import('../src/licensing.js');

const store = new Store(path.join(dir, 'prism.json')).load();
const permissions = { has: () => true };

const textChannel = (id, name, position) => ({
  id,
  name,
  type: 0,
  rawPosition: position,
  isTextBased: () => true,
  isVoiceBased: () => false,
  permissionsFor: () => permissions,
  send: async () => ({ id: `m-${id}` }),
});

const channels = new Map([
  [GENERAL, textChannel(GENERAL, 'general', 1)],
  ['355555555555555555', textChannel('355555555555555555', 'welcome', 2)],
  ['377777777777777777', textChannel('377777777777777777', 'announcements', 3)],
]);

const guild = {
  id: GUILD_ID,
  name: 'Test server',
  memberCount: 42,
  icon: null,
  iconURL: () => 'https://cdn.example/icon.png',
  channels: { cache: channels, fetch: async () => null },
  roles: {
    cache: new Map([
      [STAFF_ROLE, { id: STAFF_ROLE, name: 'Staff', position: 3, managed: false }],
      ['300000000000000002', { id: '300000000000000002', name: 'VIP', position: 2, managed: false }],
    ]),
  },
  members: {
    me: {
      id: '388888888888888888',
      permissions,
      roles: { highest: { id: '388888888888888888', name: 'PRISM', position: 8 } },
      setNickname: async () => {},
    },
    cache: new Map([
      ['500000000000000001', { id: '500000000000000001', displayName: 'Ada', user: { id: '500000000000000001', bot: false } }],
    ]),
    fetch: async () => null,
  },
  emojis: { cache: new Map() },
  premiumSubscriptionCount: 2,
  autoModerationRules: { fetch: async () => new Map() },
};

const guilds = new Map([[GUILD_ID, guild]]);
const client = {
  guilds: { cache: guilds, fetch: async (id) => guilds.get(id) ?? null },
  users: { fetch: async (id) => ({ id, send: async () => ({}) }) },
  store,
};

// Activated, so the licensed pages are reachable. This is the owner's id, which
// is the only account that can activate.
activateGuild(store, GUILD_ID, { actorId: '42', actorTag: 'owner', source: 'test' });

const server = startDashboard(client);
await new Promise((resolve) => server.once('listening', resolve));
const base = 'http://127.0.0.1:3198';
const cookies = new Map();

function storeCookies(res) {
  for (const raw of res.headers.getSetCookie?.() ?? []) {
    const [pair] = raw.split(';');
    const index = pair.indexOf('=');
    if (index > 0) cookies.set(pair.slice(0, index).trim(), pair.slice(index + 1).trim());
  }
}
const cookieHeader = () => [...cookies].map(([k, v]) => `${k}=${v}`).join('; ');

async function get(urlPath) {
  const res = await realFetch(`${base}${urlPath}`, {
    redirect: 'manual',
    headers: { cookie: cookieHeader() },
  });
  storeCookies(res);
  return { status: res.status, text: await res.text(), location: res.headers.get('location') };
}

async function post(urlPath, fields) {
  const res = await realFetch(`${base}${urlPath}`, {
    method: 'POST',
    redirect: 'manual',
    headers: { cookie: cookieHeader(), 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString(),
  });
  storeCookies(res);
  return { status: res.status, text: await res.text(), location: res.headers.get('location') };
}

const csrfFrom = (html) => html.match(/name="_csrf" value="([^"]+)"/)?.[1] ?? null;

try {
  // Sign in through the real callback.
  {
    const login = await get('/login');
    const state = new URL(login.location).searchParams.get('state');
    await get(`/callback?code=stub&state=${state}`);
    assert.ok(cookies.get('prism_sid'), 'signed in');
  }

  // ------------------------------------------------------------- cards page
  const cards = await get(`/g/${GUILD_ID}/cards`);
  assert.equal(cards.status, 200, 'cards page renders');
  assert.ok(cards.text.includes('Welcome card'), 'welcome editor is present');
  assert.ok(cards.text.includes('Rules card'), 'rules editor is present');
  assert.ok(cards.text.includes('Weekly schedule'), 'schedule editor is present');
  assert.ok(cards.text.includes('Theme catalogue'), 'catalogue is present');
  assert.ok(cards.text.includes('Solar Flare'), 'a named palette is listed');
  assert.ok(!cards.text.includes('{{CSRF}}'), 'the token is replaced, not left as a placeholder');
  ok('cards page renders every editor and the catalogue');

  const token = csrfFrom(cards.text);
  assert.ok(token, 'page carries a CSRF token');

  // ------------------------------------------------- preview must not save
  const before = JSON.stringify(store.getGuild(GUILD_ID).cards.welcome);
  const preview = await post(`/g/${GUILD_ID}/cards/welcome`, {
    _csrf: token,
    preview: '1',
    welcomeCardEnabled: 'on',
    showAvatar: 'on',
    showMemberCount: 'on',
    title: 'A previewed title',
    body: 'A previewed body',
    theme: 'solar-flare',
  });
  assert.equal(preview.status, 200, 'preview returns the page');
  assert.ok(preview.text.includes('A previewed title'), 'the previewed title is rendered');
  assert.ok(preview.text.includes('Preview only'), 'the preview says it is only a preview');
  assert.equal(JSON.stringify(store.getGuild(GUILD_ID).cards.welcome), before, 'preview wrote nothing');
  assert.notEqual(store.getGuild(GUILD_ID).theme.welcome, 'solar-flare', 'preview did not change the theme');
  ok('preview renders the card without saving it');

  // ----------------------------------------------------------- real save
  const saved = await post(`/g/${GUILD_ID}/cards/welcome`, {
    _csrf: token,
    welcomeCardEnabled: 'on',
    showAvatar: 'on',
    showMemberCount: 'on',
    title: 'Hello {user}',
    body: 'Welcome to {server}, member {count}',
    linkLabel0: 'Rules',
    linkUrl0: 'https://example.com/rules',
    linkLabel1: 'Broken',
    linkUrl1: 'javascript:alert(1)',
    theme: 'ocean-pop',
  });
  assert.equal(saved.status, 302, 'a real save redirects');
  const welcome = store.getGuild(GUILD_ID).cards.welcome;
  assert.equal(welcome.title, 'Hello {user}', 'title saved');
  assert.equal(welcome.links.length, 1, 'only the http link is kept');
  assert.equal(welcome.links[0].label, 'Rules', 'the good link survives');
  assert.equal(store.getGuild(GUILD_ID).theme.welcome, 'ocean-pop', 'the theme saved');
  ok('saving writes the card, drops a javascript: link and stores the theme');

  // ------------------------------------------------------------ theme route
  const themed = await post(`/g/${GUILD_ID}/cards/theme`, { _csrf: token, section: 'rules', theme: 'crimson-ink' });
  assert.equal(themed.status, 302, 'theme change redirects');
  assert.equal(store.getGuild(GUILD_ID).theme.rules, 'crimson-ink', 'rules palette saved');
  ok('a palette can be applied per section');

  const bogusTheme = await post(`/g/${GUILD_ID}/cards/theme`, { _csrf: token, section: 'rules', theme: 'not-a-theme' });
  assert.ok(bogusTheme.location.includes('err='), 'an unknown palette is refused');
  assert.equal(store.getGuild(GUILD_ID).theme.rules, 'crimson-ink', 'and does not overwrite the real one');
  ok('an unknown palette is refused instead of stored');

  // ------------------------------------------------------------ levels page
  store.getLevels(GUILD_ID)['600000000000000001'] = {
    xp: 5000,
    level: 10,
    weeklyXp: 200,
    points: 120,
    messages: 300,
    at: Date.now(),
  };

  const levels = await get(`/g/${GUILD_ID}/levels`);
  assert.equal(levels.status, 200, 'levels page renders');
  assert.ok(levels.text.includes('XP and points'), 'the rate editor is present');
  assert.ok(levels.text.includes('Points shop'), 'the shop editor is present');
  assert.ok(levels.text.includes('600000000000000001'), 'the standings list the member');
  ok('levels page renders the rates, the shop and the standings');

  const levelsToken = csrfFrom(levels.text);

  // A submitted range that is upside-down is swapped, not rejected.
  await post(`/g/${GUILD_ID}/levels/save`, {
    _csrf: levelsToken,
    levelsEnabled: 'on',
    announce: 'on',
    weeklyEnabled: 'on',
    xpMin: '40',
    xpMax: '10',
    xpCooldown: '30',
    pointsPerMessage: '2',
    pointsCooldown: '45',
    announceChannelId: '377777777777777777',
    excludedRoleIds: STAFF_ROLE,
    excludedChannelIds: GENERAL,
    weeklyChannelId: '',
    vanitySlug: 'My Server!!',
    joinButtonLabel: 'Join us',
    joinButtonUrl: 'https://discord.gg/example',
  });

  const savedLevels = store.getGuild(GUILD_ID).levels;
  assert.equal(savedLevels.xp.min, 10, 'the lower number becomes the minimum');
  assert.equal(savedLevels.xp.max, 40, 'the higher number becomes the maximum');
  assert.equal(savedLevels.points.perMessage, 2, 'points per message saved');
  assert.deepEqual(savedLevels.excludedRoleIds, [STAFF_ROLE], 'the role exclusion saved');
  assert.deepEqual(savedLevels.excludedChannelIds, [GENERAL], 'the channel exclusion saved');
  assert.equal(savedLevels.leaderboard.vanitySlug, 'my-server', 'the slug is cleaned for a URL');
  assert.equal(savedLevels.leaderboard.joinButtonUrl, 'https://discord.gg/example', 'the join URL saved');
  ok('saving levels swaps an inverted range, keeps live exclusions and cleans the slug');

  // ------------------------------------------------------------ ladder save
  await post(`/g/${GUILD_ID}/levels/ladder`, {
    _csrf: levelsToken,
    ladderLevel0: '10',
    ladderRole0: STAFF_ROLE,
    ladderLevel1: '20',
    ladderRole1: 'not-a-role',
    ladderLevel2: '10',
    ladderRole2: '300000000000000002',
  });
  const ladder = store.getGuild(GUILD_ID).levels.roles;
  assert.equal(ladder.length, 1, 'a missing role and a duplicate level are dropped');
  assert.deepEqual(ladder[0], { level: 10, roleId: STAFF_ROLE }, 'the surviving rung is the real role');
  ok('the ladder keeps only real roles at distinct levels');

  // ------------------------------------------------------------- shop save
  await post(`/g/${GUILD_ID}/shop/save`, {
    _csrf: levelsToken,
    shopEnabled: 'on',
    shopLogChannelId: '',
    itemId0: '',
    itemName0: 'Colour role',
    itemCost0: '250',
    itemRole0: '300000000000000002',
    itemStock0: '5',
    itemCooldown0: '3600',
    itemDescription0: 'A pretty colour',
    itemEnabled0: 'on',
    itemName1: '',
  });

  const shopItems = store.shopItems(GUILD_ID);
  assert.equal(shopItems.length, 1, 'the blank row is not stored');
  assert.equal(shopItems[0].name, 'Colour role', 'the item name saved');
  assert.equal(shopItems[0].cost, 250, 'the cost saved');
  assert.equal(shopItems[0].stock, 5, 'the stock saved');
  assert.equal(shopItems[0].cooldownSeconds, 3600, 'the cooldown saved');
  assert.equal(shopItems[0].roleId, '300000000000000002', 'the role saved');
  ok('saving the shop stores the real item and ignores the blank row');

  // -------------------------------------------------------- utilities page
  const utilities = await get(`/g/${GUILD_ID}/utilities`);
  assert.equal(utilities.status, 200, 'utilities page renders');
  assert.ok(utilities.text.includes('Channel counters'), 'counters section is present');
  assert.ok(utilities.text.includes('Temporary channels'), 'temp section is present');
  assert.ok(utilities.text.includes('Repeating messages'), 'timed section is present');
  assert.ok(utilities.text.includes('Personaliser'), 'personaliser section is present');
  ok('utilities page renders every section');

  const utilitiesToken = csrfFrom(utilities.text);
  await post(`/g/${GUILD_ID}/utilities/temp`, {
    _csrf: utilitiesToken,
    tempEnabled: 'on',
    tempMinutes: '90',
    tempCategoryId: '',
  });
  assert.equal(store.getGuild(GUILD_ID).tempChannels.defaultMinutes, 90, 'the temp lifetime saved');
  assert.equal(store.getGuild(GUILD_ID).tempChannels.enabled, true, 'temporary channels are on');
  ok('saving temporary channel settings persists');

  await post(`/g/${GUILD_ID}/utilities/personalizer`, {
    _csrf: utilitiesToken,
    personalizerEnabled: 'on',
    nickname: 'Doorbell',
  });
  assert.equal(store.getGuild(GUILD_ID).personalizer.nickname, 'Doorbell', 'the nickname saved');
  assert.equal(store.getGuild(GUILD_ID).personalizer.enabled, true, 'the nickname is applied');
  ok('saving the personaliser nickname persists');

  // ------------------------------------------------------- engagement page
  const engagement = await get(`/g/${GUILD_ID}/engagement`);
  assert.equal(engagement.status, 200, 'engagement page renders');
  assert.ok(engagement.text.includes('Birthdays'), 'birthdays section is present');
  assert.ok(engagement.text.includes('Achievements'), 'achievements section is present');
  assert.ok(engagement.text.includes('Invite tracker'), 'invites section is present');
  assert.ok(engagement.text.includes('Role panels'), 'role panels section is present');
  ok('engagement page renders every section');

  const engagementToken = csrfFrom(engagement.text);
  await post(`/g/${GUILD_ID}/engagement/birthdays`, {
    _csrf: engagementToken,
    birthdaysEnabled: 'on',
    birthdayChannelId: GENERAL,
    birthdayMessage: 'Happy birthday {user}!',
  });
  assert.equal(store.getGuild(GUILD_ID).birthdays.enabled, true, 'birthdays switched on');
  assert.equal(store.getGuild(GUILD_ID).birthdays.channelId, GENERAL, 'the birthday channel saved');
  ok('saving birthday settings persists');

  // ------------------------------------------------- public leaderboard page
  // Weekly is on from the levels save, and nextResetAt may be unset; the page must
  // still render rather than assume a boundary exists.
  const lb = await get('/lb/my-server');
  assert.equal(lb.status, 200, 'the vanity leaderboard is public and renders');
  assert.ok(lb.text.includes('Test server'), 'it names the server');
  assert.ok(lb.text.includes('Member 0001') || lb.text.includes('Ada'), 'it lists a member');
  assert.ok(!lb.text.includes('prism_sid'), 'it does not leak the session');
  assert.ok(!lb.text.includes(GUILD_ID), 'it does not expose the guild id');

  const missingLb = await get('/lb/no-such-slug');
  assert.equal(missingLb.status, 404, 'an unknown slug is a 404');
  assert.ok(missingLb.text.includes('No leaderboard here'), 'and explains itself');

  const badSlug = await get('/lb/a');
  assert.equal(badSlug.status, 404, 'a too-short slug is refused');
  ok('the public leaderboard works for a real slug and refuses a bad one');

  // A server whose licence lapses must not keep publishing.
  store.getGuild(GUILD_ID).license.status = 'inactive';
  const lapsed = await get('/lb/my-server');
  assert.equal(lapsed.status, 404, 'an inactive server is not published');
  ok('an inactive server stops serving its public leaderboard');
} finally {
  await new Promise((resolve) => server.close(resolve));
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    /* Windows may still hold the sqlite-less JSON file; harmless for a temp dir */
  }
}

console.log(`\n${passed} checks passed.`);
