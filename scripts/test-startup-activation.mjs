import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ChannelType } from 'discord.js';
import { Store } from '../src/store.js';
import { licenseState, deactivateGuild, activateGuild } from '../src/licensing.js';
import { runJoinFlow, neverActivated } from '../src/services/joinFlow.js';

const OWNER = '123456789012345678';
const STRANGER = '987654321098765432';
let passed = 0;
const ok = (l) => { passed += 1; console.log(`  ok  ${l}`); };

const everyone = { id: '900', name: '@everyone', position: 0, managed: false };
const roles = new Map([['900', everyone], ['902', { id: '902', name: 'Staff', position: 6, managed: false }]]);
const ch = (id, name, type) => ({ id, name, type, parentId: null, topic: null, position: 0 });
const channels = new Map([['800', ch('800', 'mod-logs', ChannelType.GuildText)]]);
const members = new Map([
  ['777', { id: '777', user: { id: '777', bot: true, username: 'PRISM' } }],
  ['601', { id: '601', user: { id: '601', bot: true, username: 'Carl-bot' } }],
]);
function guild(ownerId) {
  return {
    id: '111111111111111111', name: 'T', ownerId,
    channels: { cache: channels },
    roles: { cache: roles, everyone },
    members: { me: { id: '777', roles: { highest: null, cache: roles } }, cache: members },
    autoModerationRules: { fetch: async () => new Map() },
  };
}
async function freshStore() {
  const dir = mkdtempSync(path.join(tmpdir(), 'prism-startup-'));
  const store = new Store(path.join(dir, 'prism.json'));
  await store.loadAsync();
  return store;
}

// --------------------------------------------------- never-seen server at startup
{
  const store = await freshStore();
  const g = guild(OWNER);
  store.getGuild(g.id); // created by the startup sweep's getGuild call

  assert.equal(licenseState(store.getGuild(g.id)).active, false, 'starts off');
  assert.equal(store.getGuild(g.id).license?.activatedAt, null, 'and has never been approved');

  const report = await runJoinFlow({ store, guild: g, clientUserId: '777', ownerId: OWNER, isFreshJoin: false });

  assert.equal(report.activated, true, 'a startup pass switches on a never-approved owner server');
  assert.equal(licenseState(store.getGuild(g.id)).active, true);
  // And it must actually arrange the server, not only tick it active: this is the
  // one pass that will ever sync it, because no join event will come again.
  assert.ok(report.sync, 'the startup pass also syncs');
  assert.ok(report.sync.applied.includes('logs.channelId'), 'the log channel is filled in');
  assert.equal(store.getGuild(g.id).logs.channelId, '800');
  ok('a server added before owner IDs were set is switched on and arranged at startup');
}

// ------------------------------------------------- a deactivated server stays off
{
  const store = await freshStore();
  const g = guild(OWNER);

  await runJoinFlow({ store, guild: g, clientUserId: '777', ownerId: OWNER, isFreshJoin: true });
  deactivateGuild(store, g.id, { actorId: OWNER, reason: 'off for now' });

  const report = await runJoinFlow({ store, guild: g, clientUserId: '777', ownerId: OWNER, isFreshJoin: false });

  assert.equal(report.activated, false, 'a deliberate switch-off is respected');
  assert.equal(licenseState(store.getGuild(g.id)).active, false);
  ok('a server the owner switched off is not resurrected at startup');
}

// ---------------------------------------------------- an expired licence stays off
{
  const store = await freshStore();
  const g = guild(OWNER);

  // A licence that ran out: it has a record, so it was approved once and expired.
  activateGuild(store, g.id, { actorId: OWNER, days: 0 });
  const config = store.getGuild(g.id);
  config.license = { ...config.license, status: 'active', expiresAt: Date.now() - 1000 };
  store.touchGuild(g.id);

  const report = await runJoinFlow({ store, guild: g, clientUserId: '777', ownerId: OWNER, isFreshJoin: false });

  assert.equal(report.activated, false, 'an expired licence is not silently renewed');
  assert.equal(licenseState(store.getGuild(g.id)).expired, true);
  ok('an expired licence is not silently renewed at startup');
}

// ------------------------------------------------ a stranger's server is untouched
{
  const store = await freshStore();
  const g = guild(STRANGER);

  const report = await runJoinFlow({ store, guild: g, clientUserId: '777', ownerId: OWNER, isFreshJoin: false });

  assert.equal(report.activated, false, "a customer's server is not switched on at startup");
  assert.equal(licenseState(store.getGuild(g.id)).active, false);
  ok("a customer's server still waits for approval, even at startup");
}

// -------------------------------- the sweep predicate matches what the bot checks
{
  // index.js skips a guild when it is active or has any licence record. Prove the
  // two stay in agreement: a guild the sweep would pick must be one that activates.
  const store = await freshStore();
  const g = guild(OWNER);
  const config = store.getGuild(g.id);

  const sweepWouldPick = !licenseState(config).active && neverActivated(config);
  assert.equal(sweepWouldPick, true, 'the sweep would pick this one');

  const report = await runJoinFlow({ store, guild: g, clientUserId: '777', ownerId: OWNER, isFreshJoin: false });
  assert.equal(report.activated, true, 'and it does activate it');
  ok('the startup sweep and the flow agree on which servers to switch on');
}

console.log(`\n${passed} checks passed.`);
