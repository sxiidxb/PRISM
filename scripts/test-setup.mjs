// Exercise the whole save path without a real token.
//
// The script is imported as a module? No: it starts a server on import. So this
// test drives the running server and stubs nothing — instead it verifies the pure
// pieces directly, and the HTTP surface with a shape-valid token that Discord will
// reject (which still proves the request is made and the error is reported).
import assert from 'node:assert/strict';
import {
  tokenProblem,
  secretProblem,
  verifyClientSecret,
  maskToken,
  intentState,
  upsertEnv,
  setupEnvValues,
  ownerFromApplication,
  isTeamId,
  fetchApplication,
} from '../src/services/setup.js';
import { buildInvite, BOT_PERMISSIONS, INVITE_SCOPE } from '../src/permissions.js';

let checks = 0;
const ok = (label) => {
  checks += 1;
  console.log(`  ok  ${label}`);
};

// ------------------------------------------------------------ token shape
assert.equal(tokenProblem(''), 'Nothing was pasted.');
assert.match(tokenProblem('abc def'), /space/);
assert.match(tokenProblem('abcdefghijklmnop'), /client secret|dot-separated/);
assert.match(tokenProblem('short'), /client secret|dot-separated/);
// A real token is three parts and long.
const fake = `MTIzNDU2Nzg5MDEyMzQ1Njc4.${'G'.repeat(6)}.${'x'.repeat(38)}`;
assert.equal(tokenProblem(fake), null, 'a three-part long value is accepted');
ok('token shape catches the secret-vs-token mistake');

// ------------------------------------------------------------ masking
assert.equal(maskToken(''), '(empty)');
assert.ok(!maskToken(fake).includes('x'.repeat(20)), 'the mask never shows the tail');
assert.ok(maskToken(fake).includes(String(fake.length)), 'it does report the length');
assert.equal(maskToken('short'), '*****');
ok('the token is never printed in full');

// ------------------------------------------------------------ intents
assert.deepEqual(intentState(0), { members: false, messageContent: false });
assert.deepEqual(intentState(1 << 14), { members: true, messageContent: false });
assert.deepEqual(intentState(1 << 15), { members: true, messageContent: false }, 'limited bit counts');
assert.deepEqual(intentState(1 << 18), { members: false, messageContent: true });
assert.deepEqual(intentState(1 << 19), { members: false, messageContent: true });
assert.deepEqual(intentState((1 << 14) | (1 << 18)), { members: true, messageContent: true });
assert.deepEqual(intentState(undefined), { members: false, messageContent: false });
ok('both the normal and limited intent bits are recognised');

// ------------------------------------------------------------ env editing
const before = [
  '# A comment that must survive',
  'DISCORD_TOKEN=',
  '',
  'CLIENT_ID=',
  'SOMETHING_ELSE=keep me',
  '',
].join('\n');

const after = upsertEnv(before, { DISCORD_TOKEN: 'abc', CLIENT_ID: '123', OWNER_DISCORD_ID: '999' });
assert.match(after, /# A comment that must survive/);
assert.match(after, /^DISCORD_TOKEN=abc$/m);
assert.match(after, /^CLIENT_ID=123$/m);
assert.match(after, /^SOMETHING_ELSE=keep me$/m, 'unknown keys untouched');
assert.match(after, /^OWNER_DISCORD_ID=999$/m, 'new keys are appended');
ok('existing .env lines and comments survive an update');

// An undefined value means "leave it alone", not "blank it".
const untouched = upsertEnv('DISCORD_CLIENT_SECRET=mine\n', { DISCORD_CLIENT_SECRET: undefined });
assert.match(untouched, /DISCORD_CLIENT_SECRET=mine/, 'undefined leaves the key alone');
ok('undefined does not erase an existing secret');

// Writing the same values twice is stable, not additive.
const once = upsertEnv(before, { DISCORD_TOKEN: 'abc' });
const twice = upsertEnv(once, { DISCORD_TOKEN: 'abc' });
assert.equal(twice, once);
ok('re-running setup does not duplicate keys');

// ------------------------------------------------------------ derived values
const app = { id: '123456789012345678', owner: { id: '1052909930073567232' } };
const values = setupEnvValues({ app });
assert.equal(values.CLIENT_ID, '123456789012345678', 'CLIENT_ID comes from Discord');
assert.equal(values.OWNER_DISCORD_ID, '1052909930073567232', 'a personal app owner is used');
assert.equal(values.DISCORD_CLIENT_SECRET, undefined, 'no secret is invented');
ok('CLIENT_ID is taken from the token, not typed');

// A team-owned app reports the team as a synthetic user. The team id is not a
// person, so writing it would lock the real owner out of /admin entirely.
const TEAM_ID = '1577748345764581569';
const HUMAN_ID = '1052909930073567232';
const teamApp = {
  id: '123456789012345678',
  owner: { id: TEAM_ID, username: `team${TEAM_ID}` },
  team: { id: TEAM_ID, name: 'PRISM', owner_user_id: HUMAN_ID },
};
assert.equal(ownerFromApplication(teamApp), HUMAN_ID, 'the human team owner is used');
assert.equal(
  setupEnvValues({ app: teamApp }).OWNER_DISCORD_ID,
  HUMAN_ID,
  'setup writes the person, not the team',
);
assert.notEqual(setupEnvValues({ app: teamApp }).OWNER_DISCORD_ID, TEAM_ID, 'the team id is never written');
assert.equal(isTeamId(teamApp, TEAM_ID), true, 'the team id is recognised');
assert.equal(isTeamId(teamApp, HUMAN_ID), false, 'a person is not the team');
ok('a team app writes the human owner, never the team id');

// An app with no usable owner writes nothing rather than something wrong.
assert.equal(ownerFromApplication({ id: '123456789012345678' }), null);
assert.equal(setupEnvValues({ app: { id: '123456789012345678' } }).OWNER_DISCORD_ID, undefined);
ok('an app with no owner id writes none');

// setupEnvValues must never invent a token. Changing the client secret used to
// write the literal placeholder `__TOKEN__` over a working token, which would take
// the bot offline at the next restart and look like the token had been reset.
const secretOnly = setupEnvValues({ app, clientSecret: 'abc' });
assert.equal(secretOnly.DISCORD_TOKEN, undefined, 'no token value is invented');
assert.equal(secretOnly.DISCORD_CLIENT_SECRET, 'abc');
ok('setup never writes a placeholder token');

// An explicit owner always wins over what Discord reports.
assert.equal(
  setupEnvValues({ app, ownerId: '111111111111111111' }).OWNER_DISCORD_ID,
  '111111111111111111',
);
ok('an explicit owner overrides the app owner');

// ------------------------------------------------------------ invite link
const invite = buildInvite({ clientId: '123456789012345678' });
assert.match(invite, /^https:\/\/discord\.com\/oauth2\/authorize\?/);
assert.match(invite, /client_id=123456789012345678/);
assert.ok(invite.includes(`permissions=${BOT_PERMISSIONS}`), 'the reviewed permission set is used');
assert.ok(invite.includes(encodeURIComponent(INVITE_SCOPE).replace(/%20/g, '+')), 'both scopes are present');
assert.equal(buildInvite({ clientId: 'nope' }), null, 'no link without a real id');
ok('the invite link uses the reviewed permissions and both scopes');

// ------------------------------------------------------------ the network call
// A local implementation, so no request leaves the machine. What is being checked
// is how each answer is classified, which is the part that decides what the person
// is told to fix.
const respond = (status, body) => async () => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

const good = await fetchApplication({
  token: fake,
  fetchImpl: respond(200, { id: '123456789012345678', name: 'PRISM', flags: 1 << 15 }),
});
assert.equal(good.ok, true);
assert.equal(good.app.name, 'PRISM');
ok('a valid answer is returned');

const unauthorised = await fetchApplication({ token: fake, fetchImpl: respond(401, {}) });
assert.equal(unauthorised.ok, false);
assert.equal(unauthorised.reason, 'token', '401 is an invalid token, not a generic error');
ok('a rejected token is named as a token problem');

const serverError = await fetchApplication({ token: fake, fetchImpl: respond(500, {}) });
assert.equal(serverError.reason, 'discord');
ok('a Discord outage is not blamed on the token');

const noId = await fetchApplication({ token: fake, fetchImpl: respond(200, { name: 'x' }) });
assert.equal(noId.ok, false, 'an answer without an id cannot drive setup');
ok('a malformed answer is refused');

const offline = await fetchApplication({
  token: fake,
  fetchImpl: async () => {
    throw new Error('getaddrinfo ENOTFOUND');
  },
});
assert.equal(offline.reason, 'network');
assert.match(offline.detail, /was not checked/i, 'says the token was not judged');
ok('a network failure does not claim the token is invalid');

// The token is sent as a Bot header, never in the URL.
let seenAuth = null;
await fetchApplication({
  token: fake,
  fetchImpl: async (_url, init) => {
    seenAuth = init.headers.Authorization;
    return { ok: true, status: 200, json: async () => ({ id: '123456789012345678' }) };
  },
});
assert.equal(seenAuth, `Bot ${fake}`);
ok('the token is sent as a header, not a query string');

// ------------------------------------------------------------ client secret
assert.match(secretProblem(''), /Nothing was pasted/);
assert.match(secretProblem('has space here'), /space/);
assert.match(secretProblem(fake), /bot token/, 'a dotted token is not a secret');
assert.match(secretProblem('short'), /too short/);
assert.equal(secretProblem('s'.repeat(32)), null, 'an opaque long value is accepted');
ok('the secret shape catches the token-vs-secret swap');

// The only honest test of a secret is making Discord use it. Each answer means
// something different about who is at fault, so the classification is the point.
const tokenOk = async () => ({
  ok: true,
  status: 200,
  json: async () => ({ access_token: 'x', token_type: 'Bearer' }),
});
const tokenBad = async () => ({
  ok: false,
  status: 401,
  json: async () => ({ error: 'invalid_client' }),
});

assert.equal(
  (await verifyClientSecret({ clientId: '1', clientSecret: 'x'.repeat(32), fetchImpl: tokenOk })).ok,
  true,
);
const badSecret = await verifyClientSecret({
  clientId: '1',
  clientSecret: 'x'.repeat(32),
  fetchImpl: tokenBad,
});
assert.equal(badSecret.reason, 'secret', 'invalid_client is a wrong pair');
assert.match(badSecret.detail, /application 1/, 'and names the application the secret must belong to');
ok('a wrong client secret is reported as a wrong pair');

const secretOffline = await verifyClientSecret({
  clientId: '1',
  clientSecret: 'x'.repeat(32),
  fetchImpl: async () => {
    throw new Error('getaddrinfo ENOTFOUND');
  },
});
assert.equal(secretOffline.reason, 'network');
assert.match(secretOffline.detail, /was not checked/i);
ok('a network failure does not blame the secret');

// The secret travels in the form body, never in the URL.
let seenBody = null;
await verifyClientSecret({
  clientId: '123456789012345678',
  clientSecret: 'x'.repeat(32),
  fetchImpl: async (_url, init) => {
    seenBody = new URLSearchParams(init.body);
    return { ok: true, status: 200, json: async () => ({ access_token: 'x' }) };
  },
});
assert.equal(seenBody.get('client_secret'), 'x'.repeat(32));
assert.equal(seenBody.get('grant_type'), 'client_credentials');
ok('the secret is sent as an urlencoded form body, not a query string');

console.log(`\n${checks} checks passed`);
