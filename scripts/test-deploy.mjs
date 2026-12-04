// Deployment correctness: the two things that make a bot look installed but dead.
//
//   1. Slash commands registered against the wrong application id still return
//      200 and still never appear. resolveApplicationId must follow the token.
//   2. A server the bot owner added themselves must not sit inactive waiting for
//      the owner to approve the owner.
//
// Run: node scripts/test-deploy.mjs
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { resolveApplicationId, commandPayloads } from '../src/commands/register.js';
import { ownerInstalledGuild, isOwner, activateGuild, licenseState } from '../src/licensing.js';
import { Store } from '../src/store.js';

let passed = 0;
const ok = (label) => {
  passed += 1;
  console.log(`  ok  ${label}`);
};

// ------------------------------------------------------ the token wins over .env
{
  const resolved = resolveApplicationId({
    clientId: '111111111111111111',
    applicationId: '999999999999999999',
  });

  assert.equal(resolved.id, '999999999999999999', 'the token application is used');
  assert.equal(resolved.mismatch, true, 'the disagreement is reported');
  assert.equal(resolved.configured, '111111111111111111', 'the stale value is kept for the message');
  ok('a stale CLIENT_ID is overridden by the token, and reported');
}

// ---------------------------------------------- a correct config is not a mismatch
{
  const resolved = resolveApplicationId({
    clientId: '999999999999999999',
    applicationId: '999999999999999999',
  });

  assert.equal(resolved.id, '999999999999999999');
  assert.equal(resolved.mismatch, false, 'no warning when they agree');
  ok('a matching CLIENT_ID produces no warning');
}

// -------------------------------------------- no token id yet: fall back to config
{
  const resolved = resolveApplicationId({ clientId: '555555555555555555', applicationId: undefined });
  assert.equal(resolved.id, '555555555555555555', 'the configured id is used while the token is unresolved');
  assert.equal(resolved.mismatch, false, 'an unknown token id cannot mismatch');
  ok('before login the configured id is used rather than an empty one');
}

// ---------------------------------------- a garbage token id never becomes the app
{
  const resolved = resolveApplicationId({ clientId: '555555555555555555', applicationId: 'not-an-id' });
  assert.equal(resolved.id, '555555555555555555', 'a malformed token id is ignored');
  ok('a malformed application id cannot be registered against');
}

// --------------------------------------------------- the payload really has /prism
{
  const names = commandPayloads().map((entry) => entry.name);
  for (const required of ['prism', 'prism-cmds', 'prism-help', 'prism-scan', 'say', 'modmail']) {
    assert.ok(names.includes(required), `/${required} is in the registered payload`);
  }
  ok('the payload being registered contains the core commands');
}

// --------------------------------------------- owner install self-activates
{
  const OWNER = '123456789012345678';
  const STRANGER = '987654321098765432';

  assert.equal(ownerInstalledGuild(OWNER, OWNER), true, "the owner's own server is recognised");
  assert.equal(ownerInstalledGuild(STRANGER, OWNER), false, "a customer's server is not");
  assert.equal(ownerInstalledGuild(undefined, OWNER), false, 'a missing owner id is not a match');
  assert.equal(ownerInstalledGuild(OWNER, ''), false, 'an unset bot owner matches nobody');
  ok('only the operator owns the servers that activate themselves');
}

// --------------------------------------- and that activation actually persists
{
  const dir = mkdtempSync(path.join(tmpdir(), 'prism-deploy-'));
  const file = path.join(dir, 'prism.json');
  const store = new Store(file);
  await store.loadAsync();

  const GUILD = '111111111111111111';
  const OWNER = '123456789012345678';

  assert.equal(licenseState(store.getGuild(GUILD)).active, false, 'a new server starts inactive');

  activateGuild(store, GUILD, { actorId: OWNER, source: 'owner-install', days: 0 });

  const config = store.getGuild(GUILD);
  assert.equal(licenseState(config).active, true, 'the owner install is active');
  assert.equal(config.license.expiresAt, null, 'a lifetime licence has no expiry, so it cannot lapse');
  assert.equal(config.license.source, 'owner-install', 'the reason is recorded');

  // Writes are debounced, so wait for the flush before re-reading. Shutdown does
  // this itself; here it is explicit because the process would otherwise exit
  // during the debounce window.
  await store.flush();

  // And it survives a restart, which is the part that matters after a redeploy.
  const reread = new Store(file);
  await reread.loadAsync();
  assert.equal(licenseState(reread.getGuild(GUILD)).active, true, 'activation survives a restart');
  ok('the owner install stays active across a restart');
}

// ------------------------------------ isOwner is still exact, not a prefix test
{
  assert.equal(isOwner('123456789012345678', '123456789012345678'), true);
  assert.equal(isOwner('123456789012345679', '123456789012345678'), false);
  assert.equal(isOwner('12345678901234567', '123456789012345678'), false, 'a prefix is not a match');
  assert.equal(isOwner('', ''), false, 'two empty ids are not the owner');
  ok('owner matching is exact and empty ids never match');
}

console.log(`\n${passed} checks passed.`);
