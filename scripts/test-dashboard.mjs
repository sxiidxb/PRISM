// Boots a real dashboard, signs in through the actual OAuth callback (with the
// Discord API stubbed), and clicks through the activation gate. This proves the
// page a server manager actually lands on, not just the template output.
//
// Usage: node scripts/test-dashboard.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Store } from '../src/store.js';

const dir = mkdtempSync(path.join(tmpdir(), 'prism-dash-'));
process.env.DATA_DIR = dir;
process.env.DISCORD_CLIENT_SECRET = 'test-secret';
process.env.DASHBOARD_PORT = '3199';
process.env.DASHBOARD_HOST = '127.0.0.1';
process.env.DASHBOARD_BASE_URL = 'http://127.0.0.1:3199';
process.env.OWNER_DISCORD_ID = '42';
process.env.CLIENT_ID = '123456789012345678';

const GUILD_ID = '123456789012345678';
const OTHER_GUILD = '223456789012345678';
const INVITE_GUILD = '323456789012345678';
const NO_ACCESS_GUILD = '423456789012345678';

// --- stub the Discord API so the real OAuth callback can run offline --------
const realFetch = globalThis.fetch;
// Flip this to sign the next session in as a plain server manager instead.
let currentUser = { id: '42', username: 'owner', global_name: 'Owner' };
// When set, /users/@me/guilds returns exactly this list instead.
let manageableOverride = null;

globalThis.fetch = async (url, init) => {
  const target = String(url);
  if (target.includes('/oauth2/token')) {
    return new Response(JSON.stringify({ access_token: 'stub-token', token_type: 'Bearer' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  if (target.includes('/users/@me/guilds')) {
    return new Response(
      JSON.stringify(
        manageableOverride ?? [
          { id: GUILD_ID, name: 'Locked server', owner: true, permissions: '0' },
          { id: OTHER_GUILD, name: 'Other server', owner: true, permissions: '0' },
          // Manage Server (0x20) without Administrator or ownership, and PRISM is
          // not in it: this is the card that must show an invite link.
          { id: INVITE_GUILD, name: 'Invite target', owner: false, permissions: '32' },
          // Has neither: must not appear at all.
          { id: NO_ACCESS_GUILD, name: 'Someone else', owner: false, permissions: '1024' },
        ],
      ),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }
  if (target.includes('/users/@me')) {
    return new Response(JSON.stringify(currentUser), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  return realFetch(url, init);
};

const { startDashboard } = await import('../src/dashboard/server.js');
const { createGiveaway } = await import('../src/services/scheduler.js');
const { licenseState, pendingRequestFor } = await import('../src/licensing.js');

const store = new Store(path.join(dir, 'prism.json')).load();
const permissions = { has: () => true };

// A small stand-in for a text channel: enough for resolveChannel, canEmbed and
// send() to run without a live gateway connection.
let sentCount = 0;
const sentMessages = [];
const ownerDms = [];
const makeTextChannel = (id, name, position) => ({
  id,
  name,
  type: 0,
  rawPosition: position,
  isTextBased: () => true,
  isVoiceBased: () => false,
  permissionsFor: () => permissions,
  send: async (payload) => {
    sentCount += 1;
    const message = { id: `message-${sentCount}`, channelId: id, payload };
    message.edit = async (next) => {
      message.payload = next;
      return message;
    };
    sentMessages.push(message);
    return message;
  },
  messages: {
    // A single-id fetch returns a message (or null); the page-style call returns
    // a map. Both shapes are what discord.js actually returns.
    fetch: async (id) => {
      if (typeof id === 'string') {
        const found = sentMessages.find((entry) => entry.id === id);
        return found ?? null;
      }
      return new Map(sentMessages.map((entry) => [entry.id, entry]));
    },
    edit: async () => ({}),
  },
});

const guildChannels = (id) =>
  new Map([
    ['311111111111111111', makeTextChannel('311111111111111111', 'general', 1)],
    ['322222222222222222', makeTextChannel('322222222222222222', 'staff', 2)],
    // Names the server scanner recognises, so the scan page has real rows.
    ['344444444444444444', makeTextChannel('344444444444444444', 'mod-logs', 3)],
    ['355555555555555555', makeTextChannel('355555555555555555', 'welcome', 4)],
    // A category, so the ticket form has somewhere to choose from.
    [
      '333333333333333333',
      {
        id: '333333333333333333',
        name: 'Tickets',
        type: 4,
        rawPosition: 3,
        isTextBased: () => false,
        isVoiceBased: () => false,
        permissionsFor: () => permissions,
      },
    ],
  ]);

const makeGuild = (id, name) => ({
  id,
  name,
  memberCount: 10,
  icon: null,
  channels: {
    cache: guildChannels(id),
    fetch: async (channelId) => null,
  },
  roles: {
    cache: new Map([
      ['399999999999999999', { id: '399999999999999999', name: 'Staff', position: 3, managed: false }],
    ]),
  },
  members: {
    me: { permissions, roles: { highest: { id: '388888888888888888', name: 'PRISM', position: 8 } } },
    // A server that has been running Carl-bot for years, which is exactly the
    // case the import plan exists for.
    cache: new Map([
      [
        '366666666666666661',
        { id: '366666666666666661', user: { id: '366666666666666661', bot: true, username: 'Carl-bot' } },
      ],
    ]),
  },
  autoModerationRules: { fetch: async () => new Map() },
});

const guilds = new Map([
  [GUILD_ID, makeGuild(GUILD_ID, 'Locked server')],
  [OTHER_GUILD, makeGuild(OTHER_GUILD, 'Other server')],
]);

const client = {
  guilds: { cache: guilds, fetch: async (id) => guilds.get(id) ?? null },
  // This stand-in represents a connected bot. Without it the dashboard treats
  // the empty cache as "offline" and stops polling for a join, which is correct
  // behaviour but not what this test is about - scripts/test-dashboard-offline.mjs
  // covers that case.
  isReady: () => true,
  // The owner-notification path DMs OWNER_DISCORD_ID. Present here so the route
  // exercises the real success path instead of a caught TypeError.
  users: {
    fetch: async (id) => ({ id, send: async (text) => { ownerDms.push({ id, text }); return {}; } }),
  },
  store,
};

const server = startDashboard(client);
assert.ok(server, 'dashboard started');
await new Promise((resolve) => server.once('listening', resolve));

const base = 'http://127.0.0.1:3199';
const cookies = new Map();

function storeCookies(res) {
  for (const raw of res.headers.getSetCookie?.() ?? []) {
    const [pair] = raw.split(';');
    const index = pair.indexOf('=');
    if (index > 0) cookies.set(pair.slice(0, index).trim(), pair.slice(index + 1).trim());
  }
}

const cookieHeader = () => [...cookies].map(([k, v]) => `${k}=${v}`).join('; ');

async function get(urlPath, { method = 'GET', body } = {}) {
  const res = await realFetch(`${base}${urlPath}`, {
    method,
    redirect: 'manual',
    headers: {
      cookie: cookieHeader(),
      ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
    },
    body,
  });
  storeCookies(res);
  const text = await res.text();
  return { status: res.status, text, location: res.headers.get('location') };
}

function csrfFrom(html) {
  const match = html.match(/name="_csrf" value="([^"]+)"/);
  return match ? match[1] : null;
}

try {
  // 1. Sign in the way a user does: /login sets state, /callback verifies it.
  async function signInAs(user) {
    currentUser = user;
    cookies.clear();
    const login = await get('/login');
    assert.equal(login.status, 302, 'login redirects to Discord');
    const state = new URL(login.location).searchParams.get('state');
    assert.ok(state, 'login generated a state');
    const callback = await get(`/callback?code=stub&state=${state}`);
    assert.equal(callback.status, 302, 'callback redirects after sign-in');
    assert.equal(callback.location, '/guilds');
    assert.ok(cookies.get('prism_sid'), 'session cookie issued');
  }

  await signInAs({ id: '99', username: 'manager', global_name: 'Manager' });

  // 2. The server list marks the inactive server as waiting, not active.
  const picker = await get('/guilds');
  assert.equal(picker.status, 200);
  assert.ok(picker.text.includes('Waiting for owner'), 'picker shows waiting state');
  assert.ok(!picker.text.includes('Not activated'), 'old wording is gone');

  // 2a. A server where the user can manage but PRISM is absent offers an add
  // button. It goes through /invite, which redirects to a real invite built from
  // CLIENT_ID with the full permission list, so the target opens in a new tab and
  // the picker stays put to notice the join.
  assert.ok(picker.text.includes('Invite target'), 'manageable server without the bot is listed');
  assert.ok(picker.text.includes(`/invite?guild=${INVITE_GUILD}`), 'the add button goes through /invite for that server');

  const inviteRedirect = await get(`/invite?guild=${INVITE_GUILD}`);
  assert.equal(inviteRedirect.status, 302, '/invite redirects to Discord');
  const inviteUrl = new URL(inviteRedirect.location);
  assert.equal(inviteUrl.host, 'discord.com', 'the invite is on discord.com');
  assert.equal(inviteUrl.searchParams.get('guild_id'), INVITE_GUILD, 'invite pre-selects that server');
  assert.equal(inviteUrl.searchParams.get('disable_guild_select'), 'true', 'invite locks the server choice');
  assert.equal(inviteUrl.searchParams.get('permissions'), '1426899594486', 'invite asks for the full permission set');
  assert.match(inviteUrl.searchParams.get('scope'), /bot/, 'invite includes the bot scope');
  assert.match(inviteUrl.searchParams.get('scope'), /applications\.commands/, 'invite includes the command scope');
  assert.ok(!picker.text.includes('install.html'), 'no invite points at a static page');
  assert.ok(!picker.text.includes('Someone else'), 'a server without Manage Server is hidden');
  assert.ok(!picker.text.includes(NO_ACCESS_GUILD), 'no-add server id is not rendered');

  // 2a-ii. The picker knows which cards are still missing the bot, and carries a
  // polling script so adding it in the other tab lands on the dashboard by itself.
  assert.ok(picker.text.includes(`data-guild="${INVITE_GUILD}" data-missing="1"`), 'the missing server is marked for polling');
  assert.ok(!picker.text.includes(`data-guild="${OTHER_GUILD}" data-missing`), 'a server with the bot is not marked');
  assert.ok(picker.text.includes('/api/joined'), 'the picker polls for the join');
  assert.ok(picker.text.includes('<script>'), 'the picker ships its polling script');

  // 2a-iii. /api/joined reports only the caller's own servers the bot has joined.
  const joined = await get('/api/joined');
  assert.equal(joined.status, 200, 'joined endpoint answers');
  const joinedBody = JSON.parse(joined.text);
  assert.ok(joinedBody.joined.includes(GUILD_ID), 'a joined server is reported');
  assert.ok(!joinedBody.joined.includes(INVITE_GUILD), 'a server without the bot is not reported');
  assert.ok(!joinedBody.joined.includes(NO_ACCESS_GUILD), 'someone else\'s server is not reported');

  // 2b. /setup-error only has a page to show when something is actually missing.
  // With every value configured it is a plain redirect, not a dead end.
  const setupError = await get('/setup-error');
  assert.equal(setupError.status, 302, '/setup-error redirects when nothing is missing');
  assert.equal(setupError.location, '/dashboard', 'and points at the real entry point');

  // 2c. The published site is served from the same process, so the marketing
  // pages and the dashboard share one origin. This is what replaced the separate
  // dashboard subdomain that was pointing at GitHub Pages.
  const home = await get('/');
  assert.equal(home.status, 200, 'the site homepage is served');
  assert.ok(home.text.includes('<!doctype html'), 'and is a real page');
  assert.ok(home.text.toLowerCase().includes('prism'), 'it is the PRISM site');

  const css = await get('/styles.css');
  assert.equal(css.status, 200, 'the site stylesheet is served');
  assert.match(css.text, /:root|body/, 'and has real CSS in it');

  const dashboardHtml = await get('/dashboard.html');
  assert.equal(dashboardHtml.status, 302, '/dashboard.html redirects rather than rendering');
  assert.ok(
    dashboardHtml.location === '/guilds' || dashboardHtml.location === '/dashboard',
    '/dashboard.html goes to the dashboard entry point',
  );

  // A traversal attempt against the live server must not read a file outside the
  // site folder. The 404 page is HTML, so checking the body is enough.
  const traversal = await get('/%2e%2e%2f%2e%2e%2f.env');
  assert.notEqual(traversal.status, 200, 'an encoded traversal is refused');

  // A missing asset is a plain 404, not the HTML error page.
  const missingAsset = await get('/assets/does-not-exist.png');
  assert.equal(missingAsset.status, 404, 'a missing asset is a 404');

  // 3. Opening an inactive server shows the locked page, not the dashboard.
  const overview = await get(`/g/${GUILD_ID}`);
  assert.equal(overview.status, 403, 'inactive overview is locked');
  assert.ok(overview.text.includes('is switched off'), 'locked page explains the state');
  assert.ok(overview.text.includes('Request activation'), 'locked page offers the request');
  assert.ok(!overview.text.includes('/g/' + GUILD_ID + '/modules'), 'no feature tabs leaked');

  // Every feature page is locked the same way.
  for (const page of ['modules', 'moderation', 'username', 'community', 'automations', 'modmail', 'website', 'send', 'logs']) {
    const res = await get(`/g/${GUILD_ID}/${page}`);
    assert.equal(res.status, 403, `/${page} is locked`);
    assert.ok(!res.text.includes('Save modules'), `/${page} renders no form`);
  }

  // Case history stays reachable, because the privacy policy promises it.
  const cases = await get(`/g/${GUILD_ID}/cases`);
  assert.equal(cases.status, 200, 'case history remains reachable');

  // 4. A manager can request activation; it does not unlock anything.
  const token = csrfFrom(overview.text);
  assert.ok(token, 'locked page has a CSRF token');
  const requested = await get(`/g/${GUILD_ID}/request`, {
    method: 'POST',
    body: `_csrf=${encodeURIComponent(token)}&note=please`,
  });
  assert.equal(requested.status, 302, 'request accepted');
  assert.ok(pendingRequestFor(store, GUILD_ID), 'request stored');
  assert.equal(licenseState(store.getGuild(GUILD_ID)).active, false, 'request did not activate');

  // The owner is DM'd as well as having the request queued, and the manager is
  // told which of the two happened. A request nobody is told about can sit in a
  // panel indefinitely and look like a broken bot.
  assert.equal(ownerDms.length, 1, 'the owner was messaged once');
  assert.equal(ownerDms[0].id, '42', 'and it went to OWNER_DISCORD_ID');
  assert.match(ownerDms[0].text, /Locked server/, 'the DM names the server');
  assert.ok(ownerDms[0].text.includes(GUILD_ID), 'and carries the id the owner pastes');
  assert.match(
    decodeURIComponent(requested.location),
    /owner has been notified/,
    'the manager is told the owner was actually reached',
  );

  const stillLocked = await get(`/g/${GUILD_ID}`);
  assert.equal(stillLocked.status, 403, 'still locked after requesting');
  assert.ok(stillLocked.text.includes('Request sent'), 'shows the request is pending');

  // 5. The owner can see the request and activate from the panel.
  await signInAs({ id: '42', username: 'owner', global_name: 'Owner' });
  const admin = await get('/admin');
  assert.equal(admin.status, 200, 'owner reaches /admin');
  assert.ok(admin.text.includes('Activation requests'), 'admin shows requests');
  assert.ok(admin.text.includes('Activate a server'), 'admin offers activation by id or name');
  assert.ok(admin.text.includes('name="q"'), 'the activate form takes a query');

  const adminToken = csrfFrom(admin.text);

  // 5a. A name that matches nothing must not activate anything by accident.
  const beforeNoMatch = licenseState(store.getGuild(INVITE_GUILD)).active;
  const noMatch = await get('/admin/activate', {
    method: 'POST',
    body: `_csrf=${encodeURIComponent(adminToken)}&query=${encodeURIComponent('No Such Server Here')}&days=0`,
  });
  assert.equal(noMatch.status, 302);
  assert.ok(noMatch.location.includes('/admin?err='), 'an unknown name is reported as an error');
  assert.equal(licenseState(store.getGuild(INVITE_GUILD)).active, beforeNoMatch, 'nothing was switched on');

  // 5b. Without a CSRF token the route must refuse, owner or not.
  const forgedActivate = await get('/admin/activate', {
    method: 'POST',
    body: `query=${encodeURIComponent('Other server')}&days=0`,
  });
  assert.equal(forgedActivate.status, 403, 'activation without a CSRF token is refused');

  // 5c. Approving the pending request.
  const requestId = pendingRequestFor(store, GUILD_ID).id;
  const approved = await get(`/admin/request/${requestId}/approve`, {
    method: 'POST',
    body: `_csrf=${encodeURIComponent(adminToken)}&days=30`,
  });
  assert.equal(approved.status, 302, 'approval accepted');
  assert.equal(licenseState(store.getGuild(GUILD_ID)).active, true, 'approval activated the server');

  // 6. Now the dashboard opens normally, and only for that server.
  const unlocked = await get(`/g/${GUILD_ID}`);
  assert.equal(unlocked.status, 200, 'activated server opens');
  assert.ok(unlocked.text.includes('Manage activation'), 'shows the active tab bar');
  assert.equal((await get(`/g/${OTHER_GUILD}`)).status, 403, 'other server still locked');

  // 7. The old self-activation route is gone: even with a valid token it 404s.
  const other = await get(`/g/${OTHER_GUILD}/activation`);
  const otherToken = csrfFrom(other.text);
  assert.ok(otherToken, 'activation page has a token');
  const activateAttempt = await get(`/g/${OTHER_GUILD}/activate`, {
    method: 'POST',
    body: `_csrf=${encodeURIComponent(otherToken)}&key=PRISM-AAAA-BBBB`,
  });
  assert.equal(activateAttempt.status, 404, 'self-activation route does not exist');
  assert.equal(licenseState(store.getGuild(OTHER_GUILD)).active, false, 'key did nothing');

  // 7a. Activating purely by typing the server name. This is the owner's stated
  // workflow, so it is exercised for real rather than only in the renderer test.
  // It comes after the lock assertions above because it changes that state.
  const byName = await get('/admin/activate', {
    method: 'POST',
    body: `_csrf=${encodeURIComponent(adminToken)}&query=${encodeURIComponent('Other server')}&days=0`,
  });
  assert.equal(byName.status, 302, 'activation by name is accepted');
  assert.ok(byName.location.startsWith('/admin?ok='), 'and confirms on the panel');
  assert.equal(licenseState(store.getGuild(OTHER_GUILD)).active, true, 'the named server is now active');
  // 8. New pages open for the activated server.
  for (const page of ['automations', 'modmail', 'website', 'send']) {
    const res = await get(`/g/${GUILD_ID}/${page}`);
    assert.equal(res.status, 200, `/${page} opens when active`);
    assert.match(res.text, /name="_csrf"/, `/${page} has a form token`);
  }

  // 7a. The moderation page explains the escalation rule in plain words and
  // saves the bare-profile action, so the owner's "no picture means throwaway"
  // rule is real and not hard-coded.
  const modPage = await get(`/g/${GUILD_ID}/moderation`);
  assert.equal(modPage.status, 200, '/moderation opens when active');
  assert.ok(modPage.text.includes('New account with no picture'), 'the bare-profile rule is editable');
  assert.ok(modPage.text.includes('throwaway'), 'it is explained as a throwaway account');
  assert.ok(modPage.text.includes('CSAM is always a ban'), 'the ban floor is stated');

  const modToken = csrfFrom(modPage.text);
  const savedMod = await get(`/g/${GUILD_ID}/moderation`, {
    method: 'POST',
    body: new URLSearchParams({
      _csrf: modToken,
      enabled: 'on',
      deleteMessages: 'on',
      dmUser: 'on',
      actionCritical: 'delete', // try to lower the floor
      actionHigh: 'ban',
      actionMedium: 'timeout',
      actionLow: 'delete',
      escalationEnabled: 'on',
      escalationThreshold: '3',
      escalationWindowDays: '7',
      escalationNewAccountDays: '60',
      escalationNewAccountAction: 'kick',
      escalationBareProfileAction: 'ban',
      escalationVeteranAction: 'timeout',
      escalationVeteranMinutes: '10080',
    }).toString(),
  });
  assert.equal(savedMod.status, 302, 'moderation form saves');

  const modConfig = store.getGuild(GUILD_ID);
  assert.equal(modConfig.escalation.bareProfileAction, 'ban', 'bare-profile action saved');
  assert.equal(modConfig.escalation.newAccountDays, 60, 'young-account age saved');
  assert.equal(modConfig.escalation.threshold, 3, 'threshold saved');

  // Lowering CSAM to "delete" must still ban: the floor lives in code, not in
  // the form, so a mistaken save can never weaken it.
  const { resolvePenalty } = await import('../src/moderation/penalty.js');
  const floor = resolvePenalty({
    severity: 'critical',
    category: 'csam',
    strikes: 0,
    accountAgeDays: 900,
    config: modConfig,
  });
  assert.equal(floor.action, 'ban', 'CSAM still bans even after the form tried to lower it');
  console.log('ok: moderation explains and stores the escalation rule');

  // The scheduled page has no form until something is queued, so it is checked
  // for opening here and for its token once rows exist, below.
  const emptySched = await get(`/g/${GUILD_ID}/scheduled`);
  assert.equal(emptySched.status, 200, '/scheduled opens when active');
  assert.ok(emptySched.text.includes('Nothing is scheduled'), 'empty state is explained, not blank');

  // 8a. The scan page runs a real scan and applies one suggestion.
  const emptyScan = await get(`/g/${GUILD_ID}/scan`);
  assert.equal(emptyScan.status, 200, '/scan opens when active');
  assert.ok(emptyScan.text.includes('has not been scanned yet'), 'says nothing has been scanned');

  const scanToken = csrfFrom(emptyScan.text);
  const ran = await get(`/g/${GUILD_ID}/scan`, {
    method: 'POST',
    body: `_csrf=${encodeURIComponent(scanToken)}`,
  });
  assert.equal(ran.status, 302, 'scan run');
  assert.match(ran.location, /ok=/, 'scan reports what it found');

  const scanned = store.getGuild(GUILD_ID).scanned;
  assert.ok(scanned?.at, 'scan result stored on the config');
  assert.ok(scanned.suggestions.length > 0, 'suggestions stored');

  const logsEntry = scanned.suggestions.find((entry) => entry.field === 'logs.channelId');
  assert.equal(logsEntry?.value, '344444444444444444', 'mod-logs suggested as the log channel');

  const scanPage = await get(`/g/${GUILD_ID}/scan`);
  assert.ok(scanPage.text.includes('Event logs'), 'suggestion listed on the page');
  const applyToken = csrfFrom(scanPage.text);

  // A field that is not on the whitelist is refused, even if it is posted.
  const hostile = await get(`/g/${GUILD_ID}/scan/apply`, {
    method: 'POST',
    body: new URLSearchParams({ _csrf: applyToken, field: 'modules.desk' }).toString(),
  });
  assert.equal(hostile.status, 302);
  assert.equal(store.getGuild(GUILD_ID).modules.desk, false, 'a non-scannable field was not written');

  const applied = await get(`/g/${GUILD_ID}/scan/apply`, {
    method: 'POST',
    body: new URLSearchParams({ _csrf: applyToken, field: 'logs.channelId' }).toString(),
  });
  assert.equal(applied.status, 302);
  assert.match(applied.location, /ok=/, 'apply reports success');
  assert.equal(store.getGuild(GUILD_ID).logs.channelId, '344444444444444444', 'log channel written');
  assert.equal(
    store.getGuild(GUILD_ID).scanned.suggestions.find((entry) => entry.field === 'logs.channelId').applied,
    true,
    'the suggestion is marked applied',
  );

  // Applying the same one twice is refused rather than silently repeated.
  const again = await get(`/g/${GUILD_ID}/scan/apply`, {
    method: 'POST',
    body: new URLSearchParams({ _csrf: applyToken, field: 'logs.channelId' }).toString(),
  });
  assert.match(again.location, /err=/, 'a second apply is refused');

  // The short path the bot hands out reaches the same page.
  const shortScan = await get(`/dashboard/${GUILD_ID}/scan`);
  assert.equal(shortScan.status, 302);
  assert.equal(shortScan.location, `/g/${GUILD_ID}/scan`);

  // 8b. The scheduled page lists real rows and its two actions work.
  const dueTask = store.addTask({
    guildId: GUILD_ID,
    kind: 'announcement',
    runAt: Date.now() + 3_600_000,
    channelId: '311111111111111111',
    payload: { text: 'Queued from the dashboard test' },
  });
  const queued = await createGiveaway(client, guilds.get(GUILD_ID), guildChannels().get('322222222222222222'), {
    prize: 'Test prize',
    minutes: 30,
    hostId: '42',
  });
  assert.ok(queued.giveaway, 'giveaway created for the page');

  const schedPage = await get(`/g/${GUILD_ID}/scheduled`);
  assert.equal(schedPage.status, 200);
  assert.ok(schedPage.text.includes('Queued from the dashboard test'), 'pending post listed');
  assert.ok(schedPage.text.includes('Test prize'), 'giveaway listed');
  const schedToken = csrfFrom(schedPage.text);

  const cancelled = await get(`/g/${GUILD_ID}/scheduled/${dueTask.id}/cancel`, {
    method: 'POST',
    body: `_csrf=${encodeURIComponent(schedToken)}`,
  });
  assert.equal(cancelled.status, 302);
  assert.equal(store.listTasks(GUILD_ID).find((entry) => entry.id === dueTask.id).status, 'cancelled');

  // A task id from another guild must not be cancellable from this one.
  const foreign = store.addTask({
    guildId: OTHER_GUILD,
    kind: 'announcement',
    runAt: Date.now() + 1000,
    channelId: '311111111111111111',
    payload: { text: 'Not yours' },
  });
  const crossCancel = await get(`/g/${GUILD_ID}/scheduled/${foreign.id}/cancel`, {
    method: 'POST',
    body: `_csrf=${encodeURIComponent(schedToken)}`,
  });
  assert.equal(crossCancel.status, 302);
  assert.equal(store.listTasks(OTHER_GUILD).find((entry) => entry.id === foreign.id).status, 'pending', 'other guild untouched');

  // Drawing early ends the giveaway exactly once.
  const drawn = await get(`/g/${GUILD_ID}/giveaways/${queued.giveaway.id}/end`, {
    method: 'POST',
    body: `_csrf=${encodeURIComponent(schedToken)}`,
  });
  assert.equal(drawn.status, 302);
  assert.equal(store.findGiveaway(queued.giveaway.id).status, 'ended', 'drawn by the dashboard');

  const drawnAgain = await get(`/g/${GUILD_ID}/giveaways/${queued.giveaway.id}/end`, {
    method: 'POST',
    body: `_csrf=${encodeURIComponent(schedToken)}`,
  });
  assert.match(drawnAgain.location, /err=/, 'a second draw is refused, not repeated');

  // 8c. The wheel: entering, drawing, then the host's reveal choice.
  //
  // The thing that matters is what the page says *before* the decision. A
  // dashboard that prints the winner next to a hidden wheel undoes the whole
  // feature for anyone who can read the page.
  const wheelGiveaway = store.addGiveaway({
    guildId: GUILD_ID,
    channelId: '322222222222222222',
    messageId: 'message-wheel',
    prize: 'Nitro month',
    endsAt: Date.now() + 60_000,
    winners: 1,
    hostId: '42',
  });
  for (const userId of ['500000000000000001', '500000000000000002', '500000000000000003']) {
    store.enterGiveaway(wheelGiveaway.id, userId);
  }

  const wheelEnded = await get(`/g/${GUILD_ID}/giveaways/${wheelGiveaway.id}/end`, {
    method: 'POST',
    body: `_csrf=${encodeURIComponent(schedToken)}`,
  });
  assert.equal(wheelEnded.status, 302);

  const drawnWheel = store.findGiveaway(wheelGiveaway.id);
  assert.equal(drawnWheel.wheel.state, 'drawn', 'the draw is stored, not announced');
  assert.ok(drawnWheel.wheel.winnerId, 'the winner exists as soon as the wheel is spun');
  assert.ok(drawnWheel.wheel.seed, 'the seed is kept so the draw can be re-shown');

  const hiddenPage = await get(`/g/${GUILD_ID}/scheduled`);
  assert.ok(hiddenPage.text.includes('Drawn, not announced'), 'the page says the result is waiting');
  assert.ok(
    !hiddenPage.text.includes(drawnWheel.wheel.winnerId),
    'and the page does not print the name it is supposed to be hiding',
  );

  // A second press of the same decision is refused rather than flipping it.
  const reveal = await get(`/g/${GUILD_ID}/giveaways/${wheelGiveaway.id}/reveal`, {
    method: 'POST',
    body: `_csrf=${encodeURIComponent(schedToken)}`,
  });
  assert.equal(reveal.status, 302);
  assert.equal(store.findGiveaway(wheelGiveaway.id).wheel.state, 'revealed', 'the dashboard can announce it');

  const revealedPage = await get(`/g/${GUILD_ID}/scheduled`);
  assert.ok(revealedPage.text.includes('Announced'), 'the row shows the announced state');
  assert.ok(revealedPage.text.includes(drawnWheel.wheel.winnerId), 'and now names the winner');

  const revealAgain = await get(`/g/${GUILD_ID}/giveaways/${wheelGiveaway.id}/hide`, {
    method: 'POST',
    body: `_csrf=${encodeURIComponent(schedToken)}`,
  });
  assert.match(revealAgain.location, /err=/, 'a decided draw cannot be flipped afterwards');
  assert.equal(store.findGiveaway(wheelGiveaway.id).wheel.state, 'revealed', 'the state stayed put');

  // The other outcome: keep it hidden for good.
  const hideGiveaway = store.addGiveaway({
    guildId: GUILD_ID,
    channelId: '322222222222222222',
    messageId: 'message-hide',
    prize: 'Steam key',
    endsAt: Date.now() + 60_000,
    winners: 1,
    hostId: '42',
  });
  store.enterGiveaway(hideGiveaway.id, '500000000000000004');
  await get(`/g/${GUILD_ID}/giveaways/${hideGiveaway.id}/end`, {
    method: 'POST',
    body: `_csrf=${encodeURIComponent(schedToken)}`,
  });
  await get(`/g/${GUILD_ID}/giveaways/${hideGiveaway.id}/hide`, {
    method: 'POST',
    body: `_csrf=${encodeURIComponent(schedToken)}`,
  });
  assert.equal(store.findGiveaway(hideGiveaway.id).wheel.state, 'hidden', 'the host can keep it hidden');

  // 8d. Appeals: the staff page, and both decisions doing the right thing.
  const pendingAppeal = store.addAppeal({
    guildId: GUILD_ID,
    caseId: 91,
    userId: '600000000000000001',
    userTag: 'appealing-user',
    token: 'e'.repeat(48),
  }).appeal;
  store.setAppealMessage(pendingAppeal.id, 'I think the message was read wrong. I was not advertising anything.');
  store.addCase({
    id: 91,
    guildId: GUILD_ID,
    userId: '600000000000000001',
    userTag: 'appealing-user',
    type: 'automod',
    severity: 'high',
    label: 'Spam advertising',
    action: 'ban',
    createdAt: Date.now(),
  });

  const appealsPage = await get(`/g/${GUILD_ID}/appeals`);
  assert.equal(appealsPage.status, 200, '/appeals opens when active');
  assert.ok(appealsPage.text.includes('600000000000000001'), 'the appeal is listed');
  assert.ok(appealsPage.text.includes('Lift the ban'), 'staff are offered the unban');

  const appealsToken = csrfFrom(appealsPage.text);
  const unbanned = [];
  guilds.get(GUILD_ID).members.unban = async (userId, reason) => {
    unbanned.push({ userId, reason });
    return {};
  };

  const appealApproved = await get(`/g/${GUILD_ID}/appeals/${pendingAppeal.id}/approve`, {
    method: 'POST',
    body: `_csrf=${encodeURIComponent(appealsToken)}`,
  });
  assert.equal(appealApproved.status, 302);
  assert.equal(unbanned.length, 1, 'approving asks Discord to unban exactly once');
  assert.equal(unbanned[0].userId, '600000000000000001');
  assert.equal(store.findAppeal(pendingAppeal.id).status, 'approved', 'the appeal is marked approved');
  assert.equal(store.findAppeal(pendingAppeal.id).reviewedBy, '42', 'and records who decided');

  const approveAgain = await get(`/g/${GUILD_ID}/appeals/${pendingAppeal.id}/deny`, {
    method: 'POST',
    body: `_csrf=${encodeURIComponent(appealsToken)}`,
  });
  assert.match(approveAgain.location, /err=/, 'a decided appeal cannot be re-decided');
  assert.equal(unbanned.length, 1, 'and no second unban was attempted');

  // Denying must not call unban at all.
  const deniedAppeal = store.addAppeal({
    guildId: GUILD_ID,
    caseId: 92,
    userId: '600000000000000002',
    userTag: 'other-user',
    token: 'f'.repeat(48),
  }).appeal;
  const before = unbanned.length;
  const denied = await get(`/g/${GUILD_ID}/appeals/${deniedAppeal.id}/deny`, {
    method: 'POST',
    body: `_csrf=${encodeURIComponent(appealsToken)}`,
  });
  assert.equal(denied.status, 302);
  assert.equal(unbanned.length, before, 'denying does not unban');
  assert.equal(store.findAppeal(deniedAppeal.id).status, 'denied');

  // An appeal from another guild must not be decidable from this one.
  const foreignAppeal = store.addAppeal({
    guildId: OTHER_GUILD,
    caseId: 93,
    userId: '600000000000000003',
    userTag: 'elsewhere',
    token: 'a'.repeat(47) + 'b',
  }).appeal;
  const crossAppeal = await get(`/g/${GUILD_ID}/appeals/${foreignAppeal.id}/approve`, {
    method: 'POST',
    body: `_csrf=${encodeURIComponent(appealsToken)}`,
  });
  assert.match(crossAppeal.location, /err=/, 'another server\'s appeal is refused');
  assert.equal(store.findAppeal(foreignAppeal.id).status, 'pending', 'and stays pending');

  // 8e. The appeal page itself, opened the way a banned person opens it: no
  // session, no cookie, just the link from the DM.
  const { createAppeal, appealUrl } = await import('../src/services/appeals.js');
  const publicAppeal = createAppeal(
    { store },
    {
      guildId: GUILD_ID,
      caseId: 94,
      userId: '600000000000000005',
      userTag: 'banned-person',
      source: 'dm',
    },
  );
  store.addCase({
    id: 94,
    guildId: GUILD_ID,
    userId: '600000000000000005',
    userTag: 'banned-person',
    type: 'automod',
    severity: 'high',
    label: 'CSAM codeword in message',
    action: 'ban',
    createdAt: Date.now(),
  });

  const link = appealUrl(publicAppeal.token, base);
  const anonymous = await realFetch(link, { redirect: 'manual' });
  const anonymousBody = await anonymous.text();
  assert.equal(anonymous.status, 200, 'the appeal page opens without signing in');
  assert.ok(anonymousBody.includes('CSAM codeword in message'), 'it shows the reason they were banned');
  assert.ok(anonymousBody.includes('Why should the staff look again?'), 'and asks the question');
  assert.ok(anonymousBody.includes(publicAppeal.token), 'the form posts back to this token');

  // A made-up token is not a page.
  const bogus = await realFetch(`${base}/appeal/${'9'.repeat(48)}`, { redirect: 'manual' });
  assert.equal(bogus.status, 404, 'an unknown token is refused');

  // Sending the appeal stores the person's words and does not need a CSRF token,
  // because there is no session to tie one to.
  const sent = await realFetch(link, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      message: 'That code was a joke between friends, not a request for anything illegal.',
    }).toString(),
  });
  assert.equal(sent.status, 200, 'the appeal is accepted');
  assert.ok(store.findAppeal(publicAppeal.appeal.id).message.length > 10, 'what they wrote is stored');

  // A second submit must not overwrite the first with a different story.
  const secondTry = await realFetch(link, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `message=${encodeURIComponent('Actually forget all of that.')}`,
  });
  const secondBody = await secondTry.text();
  assert.ok(
    store.findAppeal(publicAppeal.appeal.id).message.startsWith('That code was a joke'),
    'a resubmit does not replace the appeal text',
  );
  assert.match(secondBody, /already sent/i, 'and the page says it is already in');

  console.log('ok: a banned person can appeal from the DM link without an account');

  console.log('ok: the wheel hides the winner until the host decides, and appeals unban on approval');

  // 9. Saving the automation form writes real values.
  const automations = await get(`/g/${GUILD_ID}/automations`);
  const autoToken = csrfFrom(automations.text);
  const saved = await get(`/g/${GUILD_ID}/automations`, {
    method: 'POST',
    body: new URLSearchParams({
      _csrf: autoToken,
      auto_sticky: 'on',
      auto_sticky_message: 'Read #rules',
      auto_sticky_every: '6',
      auto_antiRaid: 'on',
      auto_antiRaid_joins: '12',
      auto_starboard_channelId: '322222222222222222',
    }).toString(),
  });
  assert.equal(saved.status, 302, 'automations saved');
  const automationsAfter = store.getGuild(GUILD_ID).automations;
  assert.equal(automationsAfter.sticky.enabled, true);
  assert.equal(automationsAfter.sticky.every, 6);
  assert.equal(automationsAfter.starboard.channelId, '322222222222222222');
  assert.equal(automationsAfter.spam.enabled, false, 'an unchecked box turns off');

  // 10. ModMail refuses to switch on without an inbox.
  const modmail = await get(`/g/${GUILD_ID}/modmail`);
  const mmToken = csrfFrom(modmail.text);
  const mmFail = await get(`/g/${GUILD_ID}/modmail`, {
    method: 'POST',
    body: new URLSearchParams({ _csrf: mmToken, modmailEnabled: 'on' }).toString(),
  });
  assert.equal(mmFail.status, 302);
  assert.match(mmFail.location, /err=/, 'refused without an inbox');
  assert.equal(store.getGuild(GUILD_ID).modmail.enabled, false);

  const mmOk = await get(`/g/${GUILD_ID}/modmail`, {
    method: 'POST',
    body: new URLSearchParams({
      _csrf: mmToken,
      modmailEnabled: 'on',
      inboxChannelId: '322222222222222222',
      greeting: 'Hi {user}',
    }).toString(),
  });
  assert.equal(mmOk.status, 302);
  assert.doesNotMatch(mmOk.location, /err=/);
  const mm = store.getGuild(GUILD_ID).modmail;
  assert.equal(mm.enabled, true);
  assert.equal(mm.inboxChannelId, '322222222222222222');

  // 11. A snippet round-trips through the dashboard.
  const snip = await get(`/g/${GUILD_ID}/modmail/snippets`, {
    method: 'POST',
    body: new URLSearchParams({ _csrf: mmToken, name: 'refund', body: 'We will refund you.' }).toString(),
  });
  assert.equal(snip.status, 302);
  assert.equal(store.getGuild(GUILD_ID).modmail.snippets[0].name, 'refund');

  // 11b. Ticket settings save, and the panel button posts a real message.
  const community = await get(`/g/${GUILD_ID}/community`);
  assert.equal(community.status, 200, 'community page opens');
  assert.ok(community.text.includes('Support tickets'), 'ticket section rendered');
  assert.ok(community.text.includes('Post ticket panel'), 'panel button rendered');
  const communityToken = csrfFrom(community.text);

  const ticketSave = await get(`/g/${GUILD_ID}/community`, {
    method: 'POST',
    body: new URLSearchParams({
      _csrf: communityToken,
      ticketStaffRoleId: '399999999999999999',
      ticketCategoryId: '333333333333333333',
      ticketLogChannelId: '322222222222222222',
    }).toString(),
  });
  assert.equal(ticketSave.status, 302, 'community settings saved');

  const ticketConfig = store.getGuild(GUILD_ID).tickets;
  assert.equal(ticketConfig.staffRoleId, '399999999999999999', 'staff role stored');
  assert.equal(ticketConfig.categoryId, '333333333333333333', 'category stored');
  assert.equal(ticketConfig.logChannelId, '322222222222222222', 'log channel stored');

  // A category id posted where a text channel belongs is refused, not stored.
  const wrongChannel = await get(`/g/${GUILD_ID}/community`, {
    method: 'POST',
    body: new URLSearchParams({
      _csrf: communityToken,
      ticketCategoryId: '311111111111111111',
      ticketLogChannelId: 'not-a-channel',
    }).toString(),
  });
  assert.equal(wrongChannel.status, 302);
  assert.equal(store.getGuild(GUILD_ID).tickets.categoryId, null, 'a text channel is not a category');
  assert.equal(store.getGuild(GUILD_ID).tickets.logChannelId, null, 'a dead channel id is dropped');

  const beforeSend = sentCount;
  const panel = await get(`/g/${GUILD_ID}/tickets/panel`, {
    method: 'POST',
    body: new URLSearchParams({ _csrf: communityToken, panelChannelId: '311111111111111111' }).toString(),
  });
  assert.equal(panel.status, 302);
  assert.match(panel.location, /ok=/, 'panel post reports success');
  assert.equal(sentCount, beforeSend + 1, 'panel message actually sent');

  const badPanel = await get(`/g/${GUILD_ID}/tickets/panel`, {
    method: 'POST',
    body: new URLSearchParams({ _csrf: communityToken, panelChannelId: 'nope' }).toString(),
  });
  assert.match(badPanel.location, /err=/, 'a missing channel explains itself');
  assert.equal(sentCount, beforeSend + 1, 'nothing sent for a bad channel');

  // 12. The config API needs a session, then returns the safe subset.
  const anon = await realFetch(`${base}/api/guilds/${GUILD_ID}/config`);
  assert.equal(anon.status, 401, 'config API rejects anonymous callers');

  const configRes = await realFetch(`${base}/api/guilds/${GUILD_ID}/config`, { headers: { cookie: cookieHeader() } });
  assert.equal(configRes.status, 200);
  const configJson = await configRes.json();
  assert.equal(configJson.modules.shield, true);
  assert.ok(configJson.automations.sticky.enabled, 'saved automation is visible');
  const serialized = JSON.stringify(configJson);
  assert.ok(!serialized.includes('csrf'), 'session token stays out');
  assert.ok(!serialized.includes('"token"'), 'feed token is not exposed here');
  assert.ok(!serialized.includes('snippets":[{"'), 'snippet bodies stay out of the API');

  // 13. The send-message API validates and never leaks a stack.
  const sendHeaders = { cookie: cookieHeader(), 'content-type': 'application/json', 'x-csrf-token': autoToken };

  // A POST without the header is refused, so a cross-site form cannot call it.
  const noToken = await fetch(`${base}/api/guilds/${GUILD_ID}/send-message`, {
    method: 'POST',
    headers: { cookie: cookieHeader(), 'content-type': 'application/json' },
    body: JSON.stringify({ channelId: '311111111111111111', content: 'hi' }),
  });
  assert.equal(noToken.status, 403, 'JSON API needs the header token');

  const badSend = await fetch(`${base}/api/guilds/${GUILD_ID}/send-message`, {
    method: 'POST',
    headers: sendHeaders,
    body: JSON.stringify({ channelId: '311111111111111111', content: '' }),
  });
  assert.equal(badSend.status, 400);
  const badBody = await badSend.json();
  assert.ok(badBody.error, 'explains what was wrong');

  // 14. The website webhook rejects a wrong token and accepts the right one.
  store.getGuild(GUILD_ID).websiteFeed.token = 'secret-token';
  store.getGuild(GUILD_ID).websiteFeed.channelId = '311111111111111111';

  const post = (token, body) =>
    fetch(`${base}/api/integrations/website-post`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  const wrong = await post('nope', { guildId: GUILD_ID, id: 'p1', title: 'T' });
  assert.equal(wrong.status, 401, 'wrong token rejected');

  const right = await post('secret-token', { guildId: GUILD_ID, id: 'p1', title: 'T', summary: 'Body' });
  assert.equal(right.status, 200, 'right token posts');
  const firstPost = await right.json();
  assert.ok(firstPost.messageId, 'returns the message id');

  // An update must edit that same message instead of posting a second copy.
  const update = await post('secret-token', { guildId: GUILD_ID, id: 'p1', action: 'Updated', title: 'T2' });
  assert.equal(update.status, 200);
  const updated = await update.json();
  assert.equal(updated.messageId, firstPost.messageId, 'edit reuses the message');
  assert.equal(updated.edited, true);
  assert.equal(store.listWebsitePosts(GUILD_ID).length, 1, 'one record per post');

  const missing = await fetch(`${base}/api/integrations/website-post`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ guildId: GUILD_ID }),
  });
  assert.equal(missing.status, 401, 'missing token rejected');

  // The integration endpoint must not accept a forged session cookie as auth.
  const forged = await fetch(`${base}/api/integrations/website-post`, {
    method: 'POST',
    headers: { cookie: cookieHeader(), 'content-type': 'application/json' },
    body: JSON.stringify({ guildId: GUILD_ID, id: 'p2', title: 'T' }),
  });
  assert.equal(forged.status, 401, 'session cookie is not a webhook credential');

  // The public dashboard paths the bot hands out must resolve, not 404.
  const dashNoId = await get('/dashboard');
  assert.equal(dashNoId.status, 302, '/dashboard redirects');
  assert.equal(dashNoId.location, '/guilds', '/dashboard goes to the server list');

  const dashWithId = await get(`/dashboard/${GUILD_ID}`);
  assert.equal(dashWithId.status, 302, '/dashboard/<id> redirects');
  assert.equal(dashWithId.location, `/g/${GUILD_ID}`, 'redirects to the guild page');

  const dashBadId = await get('/dashboard/not-a-snowflake');
  assert.equal(dashBadId.location, '/guilds', 'a malformed id falls back to the list');

  // A person who manages exactly one server and has not added PRISM yet must not
  // be dropped straight onto that server's page: it would 404 with "PRISM is not
  // in that server", a dead end right before the Add button they need. They land
  // on the picker instead, which is where the invite lives.
  manageableOverride = [{ id: INVITE_GUILD, name: 'Invite target', owner: true, permissions: '0' }];
  const soloLogin = await get('/login');
  const soloState = new URL(soloLogin.location).searchParams.get('state');
  const soloCallback = await get(`/callback?code=stub&state=${soloState}`);
  assert.equal(soloCallback.location, '/guilds', 'one server without the bot still goes to the picker');

  // With the bot present, the same person is taken straight to their server.
  manageableOverride = [{ id: GUILD_ID, name: 'Locked server', owner: true, permissions: '0' }];
  const soloLogin2 = await get('/login');
  const soloState2 = new URL(soloLogin2.location).searchParams.get('state');
  const soloCallback2 = await get(`/callback?code=stub&state=${soloState2}`);
  assert.equal(soloCallback2.location, `/g/${GUILD_ID}`, 'one server with the bot lands on its page');
  manageableOverride = null;

  console.log('ok: real OAuth sign-in issues a session');
  console.log('ok: the server picker links to a real invite and hides unmanageable servers');
  console.log('ok: /dashboard and /dashboard/<guildId> resolve to the guild page');
  console.log('ok: inactive server shows the locked page on every feature route');
  console.log('ok: requesting activation does not unlock, and says it is pending');
  console.log('ok: owner approval unlocks that server only');
  console.log('ok: case history stays reachable while locked');
  console.log('ok: the self-activation route no longer exists');
  console.log('ok: new pages open for an active server and save real values');
  console.log('ok: ticket settings save and the panel posts for real');
  console.log('ok: scheduled page lists posts and giveaways, and both actions work');
  console.log('ok: server scan finds channels and applies a suggestion');

  // 8a2. The import plan names the bot that is already here, and its switches
  // can be turned on from the dashboard without a second scan.
  assert.ok(
    store.getGuild(GUILD_ID).scanned.summary.importPlan.some((entry) => entry.bot === 'Carl-bot'),
    'the scan records the import plan',
  );

  const planPage = await get(`/g/${GUILD_ID}/scan`);
  assert.ok(planPage.text.includes('Moving over from another bot'), 'the import section is on the page');
  assert.ok(planPage.text.includes('Carl-bot'), 'the bot already here is named');

  // A "choose below" link must land on a row that exists, otherwise the button
  // is a dead end. Every in-page link on this page is checked, not just the
  // ones the plan happens to produce today.
  const anchors = new Set([...planPage.text.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
  const inPageLinks = [...planPage.text.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]);
  for (const target of inPageLinks) {
    assert.ok(anchors.has(target), `in-page link #${target} resolves to a real element`);
  }
  const importToken = csrfFrom(planPage.text);
  const beforeSpam = store.getGuild(GUILD_ID).automations.caps.enabled;

  const turnedOn = await get(`/g/${GUILD_ID}/scan/import`, {
    method: 'POST',
    body: new URLSearchParams({ _csrf: importToken, action: 'toggle', key: 'caps' }).toString(),
  });
  assert.equal(turnedOn.status, 302, 'import applies');
  assert.match(turnedOn.location, /ok=/, 'it reports success');
  assert.equal(store.getGuild(GUILD_ID).automations.caps.enabled, true, 'the switch is really on');
  assert.notEqual(beforeSpam, true, 'it was off before the import');

  // A key outside the whitelist must be ignored, even with a valid token.
  const stickyBefore = store.getGuild(GUILD_ID).automations.sticky.enabled;
  const hostileImport = await get(`/g/${GUILD_ID}/scan/import`, {
    method: 'POST',
    body: new URLSearchParams({ _csrf: importToken, action: 'toggle', key: 'sticky' }).toString(),
  });
  assert.equal(hostileImport.status, 302);
  assert.match(hostileImport.location, /err=/, 'an unknown switch is refused, not silently accepted');
  assert.equal(
    store.getGuild(GUILD_ID).automations.sticky.enabled,
    stickyBefore,
    'an unknown switch was not touched',
  );

  // A module can be switched on the same way.
  const moduleOn = await get(`/g/${GUILD_ID}/scan/import`, {
    method: 'POST',
    body: new URLSearchParams({ _csrf: importToken, action: 'module', key: 'pulse' }).toString(),
  });
  assert.equal(moduleOn.status, 302);
  assert.equal(store.getGuild(GUILD_ID).modules.pulse, true, 'the levels module is on');

  console.log('ok: the import plan names the existing bot and switches its jobs on');
  console.log('ok: every in-page link on the scan page resolves');
  console.log('ok: config API requires a session and hides licence internals');
  console.log('ok: send-message API explains invalid input');
  console.log('ok: website webhook needs the guild token, not a cookie');
} finally {
  server.close();
  globalThis.fetch = realFetch;
  rmSync(dir, { recursive: true, force: true });
}
