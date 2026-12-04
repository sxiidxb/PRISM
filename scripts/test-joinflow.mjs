// The join flow: what actually happens the moment PRISM is added to a server.
//
// These are the cases that decide whether "I added the bot and nothing works" is
// a bug or working as designed:
//
//   - a customer adds it: scanned and arranged, but still inactive until approved
//   - the operator adds it to their own server: active immediately
//   - a restart (GuildCreate re-emitted): scan refreshed, nothing re-applied
//   - a server with another bot: its setup comes across
//   - a server with nobody else: left alone
//
// Run: node scripts/test-joinflow.mjs
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { ChannelType } from 'discord.js';
import { Store, DEFAULT_GUILD_CONFIG } from '../src/store.js';
import { licenseState } from '../src/licensing.js';
import { runJoinFlow, describeJoin, shouldAnnounce } from '../src/services/joinFlow.js';

let passed = 0;
const ok = (label) => {
  passed += 1;
  console.log(`  ok  ${label}`);
};

const OWNER = '123456789012345678';
const STRANGER = '987654321098765432';

function makeGuild({ id = '111111111111111111', ownerId = STRANGER, withCarl = true } = {}) {
  const everyone = { id: '900', name: '@everyone', position: 0, managed: false };
  const roles = new Map([
    ['900', everyone],
    ['901', { id: '901', name: 'Admin', position: 9, managed: false }],
    ['902', { id: '902', name: 'Staff', position: 6, managed: false }],
  ]);

  const channel = (chanId, name, type, parentId = null) => ({ id: chanId, name, type, parentId, topic: null, position: 0 });
  const channels = new Map([
    ['800', channel('800', 'mod-logs', ChannelType.GuildText)],
    ['801', channel('801', 'welcome', ChannelType.GuildText)],
    ['810', channel('810', 'Staff', ChannelType.GuildCategory)],
  ]);

  const members = new Map([['777', { id: '777', user: { id: '777', bot: true, username: 'PRISM' } }]]);
  if (withCarl) members.set('601', { id: '601', user: { id: '601', bot: true, username: 'Carl-bot' } });

  return {
    id,
    name: 'Test',
    ownerId,
    channels: { cache: channels },
    roles: { cache: roles, everyone },
    members: { me: { id: '777', roles: { highest: { id: '901', name: 'Admin', position: 9 }, cache: roles } }, cache: members },
    autoModerationRules: { fetch: async () => new Map() },
  };
}

async function freshStore() {
  const dir = mkdtempSync(path.join(tmpdir(), 'prism-join-'));
  const store = new Store(path.join(dir, 'prism.json'));
  await store.loadAsync();
  return store;
}

// ------------------------------------------- the operator adds it to their server
{
  const store = await freshStore();
  const guild = makeGuild({ ownerId: OWNER });

  const report = await runJoinFlow({ store, guild, clientUserId: '777', ownerId: OWNER, isFreshJoin: true });
  const config = store.getGuild(guild.id);

  assert.equal(report.activated, true, 'the owner install is switched on');
  assert.equal(licenseState(config).active, true, 'and it is actually active');
  assert.equal(config.license.source, 'owner-install', 'the reason is recorded');
  assert.ok(report.sync, 'the sync still ran');
  ok('adding PRISM to your own server makes it work immediately');
}

// --------------------------------------------- a customer adds it: still gated
{
  const store = await freshStore();
  const guild = makeGuild({ ownerId: STRANGER });

  const report = await runJoinFlow({ store, guild, clientUserId: '777', ownerId: OWNER, isFreshJoin: true });
  const config = store.getGuild(guild.id);

  assert.equal(report.activated, false, "a customer's server is not self-activated");
  assert.equal(licenseState(config).active, false, 'it waits for approval');
  assert.ok(report.summary, 'but it is still scanned, so the dashboard is not empty');
  ok("a customer's server is set up but stays off until approved");
}

// --------------------------------------------------- a restart is not a join
{
  const store = await freshStore();
  const guild = makeGuild({ ownerId: STRANGER });

  const first = await runJoinFlow({ store, guild, clientUserId: '777', ownerId: OWNER, isFreshJoin: true });
  const appliedAfterJoin = (store.getGuild(guild.id).scanned?.applied ?? []).length;
  assert.ok(appliedAfterJoin > 0, 'the join applied something');

  // The owner deliberately changes one of the synced settings.
  const config = store.getGuild(guild.id);
  config.logs.channelId = null;
  store.touchGuild(guild.id);

  // Now a restart re-emits GuildCreate for this existing server.
  const second = await runJoinFlow({ store, guild, clientUserId: '777', ownerId: OWNER, isFreshJoin: false });

  assert.equal(second.restarted, true, 'it is recognised as a restart');
  assert.equal(second.sync, null, 'no sync runs on a restart');
  assert.equal(store.getGuild(guild.id).logs.channelId, null, 'the owner’s deliberate change is not undone');
  assert.equal((store.getGuild(guild.id).scanned?.applied ?? []).length, appliedAfterJoin, 'nothing is re-applied');
  ok('a restart refreshes the scan without undoing the owner’s changes');
}

// --------------------------------------- a deactivated owner server stays off
{
  const store = await freshStore();
  const guild = makeGuild({ ownerId: OWNER });

  await runJoinFlow({ store, guild, clientUserId: '777', ownerId: OWNER, isFreshJoin: true });
  assert.equal(licenseState(store.getGuild(guild.id)).active, true);

  // The operator switches it off on purpose, then the process restarts.
  const { deactivateGuild } = await import('../src/licensing.js');
  deactivateGuild(store, guild.id, { actorId: OWNER, reason: 'testing' });

  await runJoinFlow({ store, guild, clientUserId: '777', ownerId: OWNER, isFreshJoin: false });
  assert.equal(licenseState(store.getGuild(guild.id)).active, false, 'a restart does not resurrect it');
  ok('deliberately switching a server off survives a restart');
}

// ---------------------------------------------- no other bot, nothing changes
{
  const store = await freshStore();
  const guild = makeGuild({ ownerId: OWNER, withCarl: false });

  const report = await runJoinFlow({ store, guild, clientUserId: '777', ownerId: OWNER, isFreshJoin: true });
  const config = store.getGuild(guild.id);

  assert.equal(report.sync.applied.length, 0, 'nothing is carried over');
  assert.equal(config.logs.channelId, null, 'the log channel is not guessed at');
  ok('a server with no other bot is not filled with guesses');
}

// ---------------------------------------------- the DM only goes when useful
{
  const customerJoin = {
    sync: { applied: ['logs.channelId'], toggles: [{ key: 'caps', changed: true }] },
  };
  assert.equal(
    shouldAnnounce(customerJoin, { ownerId: OWNER, guildOwnerId: STRANGER }),
    true,
    'a customer gets told when something moved',
  );

  assert.equal(
    shouldAnnounce(customerJoin, { ownerId: OWNER, guildOwnerId: OWNER }),
    false,
    'the operator is not DMed about their own server',
  );

  assert.equal(
    shouldAnnounce({ sync: { applied: [], toggles: [{ key: 'caps', changed: false }] } }, {
      ownerId: OWNER,
      guildOwnerId: STRANGER,
    }),
    false,
    'nothing changed, so nobody is DMed',
  );

  assert.equal(shouldAnnounce({ sync: null }, { ownerId: OWNER, guildOwnerId: STRANGER }), false, 'no sync, no DM');
  ok('the owner is DMed once, only when something actually changed');
}

// ------------------------------------------------------- the console line reads
{
  const store = await freshStore();
  const guild = makeGuild({ ownerId: OWNER });
  const report = await runJoinFlow({ store, guild, clientUserId: '777', ownerId: OWNER, isFreshJoin: true });

  const line = describeJoin(report);
  assert.match(line, /switched this server on/);
  assert.match(line, /Carl-bot/);
  ok('the startup log says what happened in one readable line');
}

console.log(`\n${passed} checks passed.`);
