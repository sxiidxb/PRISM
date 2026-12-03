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
process.env.CLIENT_ID = '1577699284395229266';

const GUILD_ID = '123456789012345678';
const OTHER_GUILD = '223456789012345678';

// --- stub the Discord API so the real OAuth callback can run offline --------
const realFetch = globalThis.fetch;
// Flip this to sign the next session in as a plain server manager instead.
let currentUser = { id: '42', username: 'owner', global_name: 'Owner' };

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
      JSON.stringify([
        { id: GUILD_ID, name: 'Locked server', owner: true, permissions: '0' },
        { id: OTHER_GUILD, name: 'Other server', owner: true, permissions: '0' },
      ]),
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
const { licenseState, pendingRequestFor } = await import('../src/licensing.js');

const store = new Store(path.join(dir, 'prism.json')).load();
const permissions = { has: () => true };

// A small stand-in for a text channel: enough for resolveChannel, canEmbed and
// send() to run without a live gateway connection.
let sentCount = 0;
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
    return { id: `message-${sentCount}`, channelId: id, payload };
  },
  messages: { fetch: async () => new Map(), edit: async () => ({}) },
});

const guildChannels = (id) =>
  new Map([
    ['311111111111111111', makeTextChannel('311111111111111111', 'general', 1)],
    ['322222222222222222', makeTextChannel('322222222222222222', 'staff', 2)],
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
  members: { me: { permissions } },
});

const guilds = new Map([
  [GUILD_ID, makeGuild(GUILD_ID, 'Locked server')],
  [OTHER_GUILD, makeGuild(OTHER_GUILD, 'Other server')],
]);

const client = { guilds: { cache: guilds, fetch: async (id) => guilds.get(id) ?? null }, store };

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

  const stillLocked = await get(`/g/${GUILD_ID}`);
  assert.equal(stillLocked.status, 403, 'still locked after requesting');
  assert.ok(stillLocked.text.includes('Request sent'), 'shows the request is pending');

  // 5. The owner can see the request and activate from the panel.
  await signInAs({ id: '42', username: 'owner', global_name: 'Owner' });
  const admin = await get('/admin');
  assert.equal(admin.status, 200, 'owner reaches /admin');
  assert.ok(admin.text.includes('Activation requests'), 'admin shows requests');

  const adminToken = csrfFrom(admin.text);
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

  // 8. New pages open for the activated server.
  for (const page of ['automations', 'modmail', 'website', 'send']) {
    const res = await get(`/g/${GUILD_ID}/${page}`);
    assert.equal(res.status, 200, `/${page} opens when active`);
    assert.match(res.text, /name="_csrf"/, `/${page} has a form token`);
  }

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

  console.log('ok: real OAuth sign-in issues a session');
  console.log('ok: inactive server shows the locked page on every feature route');
  console.log('ok: requesting activation does not unlock, and says it is pending');
  console.log('ok: owner approval unlocks that server only');
  console.log('ok: case history stays reachable while locked');
  console.log('ok: the self-activation route no longer exists');
  console.log('ok: new pages open for an active server and save real values');
  console.log('ok: config API requires a session and hides licence internals');
  console.log('ok: send-message API explains invalid input');
  console.log('ok: website webhook needs the guild token, not a cookie');
} finally {
  server.close();
  globalThis.fetch = realFetch;
  rmSync(dir, { recursive: true, force: true });
}
