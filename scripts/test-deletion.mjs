// Dev-only: check the two deletion paths the privacy policy promises.
// Usage: node scripts/test-deletion.mjs
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { Store } from '../src/store.js';

const dir = await mkdtemp(path.join(os.tmpdir(), 'prism-store-'));
const file = path.join(dir, 'data.json');

try {
  const store = new Store(file).load();

  // Two guilds, so a purge of one can be shown not to touch the other.
  store.getGuild('111');
  store.getGuild('222');
  store.getLevels('111')['900'] = { messages: 10, points: 100 };
  store.getLevels('222')['900'] = { messages: 3, points: 30 };
  const a = store.addCase({ guildId: '111', userId: '900', severity: 'high', action: 'warn', label: 'spam' });
  const b = store.addCase({ guildId: '111', userId: '900', severity: 'low', action: 'none' });
  const other = store.addCase({ guildId: '222', userId: '901', severity: 'low', action: 'none' });
  store.addRequest({ guildId: '111', userId: '900', userTag: 'user#1', note: 'please' });

  // --- single case deletion
  assert.equal(store.deleteCase('111', a.id), true, 'should delete own case');
  assert.equal(store.getCase('111', a.id), undefined, 'case should be gone');
  assert.equal(store.getCase('111', b.id).id, b.id, 'other case should stay');

  // Deleting another guild's case must fail even with a valid id.
  assert.equal(store.deleteCase('222', b.id), false, 'must not delete across guilds');
  assert.equal(store.getCase('111', b.id).id, b.id, 'cross-guild attempt left the case alone');

  // Deleting twice reports false rather than throwing.
  assert.equal(store.deleteCase('111', a.id), false, 'second delete is a no-op');

  // --- guild purge
  // Give the guild content in every collection, so the purge is proven to reach
  // the ones added for tickets, schedules and giveaways.
  store.addTicket({ guildId: '111', channelId: 'c-purge', userId: '1', userTag: 'a#1', number: 1 });
  store.addTask({ guildId: '111', kind: 'announcement', runAt: Date.now(), channelId: 'c1', payload: {} });
  store.addGiveaway({
    guildId: '111',
    channelId: 'c1',
    messageId: 'm1',
    prize: 'x',
    endsAt: Date.now(),
    winners: 1,
    hostId: '1',
  });
  store.saveWebsitePost({ guildId: '111', externalId: 'e1', messageId: 'm1', channelId: 'c1' });
  const purgeTicket = store.findTicketByChannel('c-purge');
  assert.ok(purgeTicket, 'purge fixture ticket exists');

  const result = store.purgeGuild('111');
  assert.equal(result.guild, true, 'guild config was removed');
  assert.equal(result.cases, 1, 'one remaining case purged');
  assert.equal(result.requests, 1, 'one request purged');
  assert.equal(result.audit, 0, 'no audit rows existed for that guild yet');

  assert.equal(store.data.guilds['111'], undefined, 'guild config gone');
  assert.equal(store.data.levels['111'], undefined, 'levels gone');
  assert.equal(store.listCases('111').length, 0, 'no cases left for purged guild');
  assert.equal(store.listRequests({ status: 'pending' }).length, 0, 'no requests left');
  assert.equal(store.listTickets('111').length, 0, 'no tickets left');
  assert.equal(store.listTasks('111').length, 0, 'no scheduled tasks left');
  assert.equal(store.listGiveaways('111').length, 0, 'no giveaways left');
  assert.equal(store.listWebsitePosts('111').length, 0, 'no synced posts left');

  // The other guild keeps everything.
  assert.ok(store.data.guilds['222'], 'other guild config untouched');
  assert.equal(store.getCase('222', other.id).id, other.id, 'other guild case untouched');
  assert.equal(store.getLevels('222')['900'].points, 30, 'other guild levels untouched');

  // Purging a guild we never saw is harmless.
  const ghost = store.purgeGuild('999');
  assert.deepEqual(
    ghost,
    { guild: false, cases: 0, requests: 0, audit: 0 },
    'unknown guild is a no-op',
  );

  // The purge itself is recorded once, on the operator trail, without the guild id.
  const trail = store.listAudit({ limit: 10 }).filter((row) => row.action === 'purge');
  assert.equal(trail.length, 2, 'each purge leaves exactly one audit row');
  assert.equal(trail[0].guildId, null, 'purge audit row is not tied to the deleted guild');
  assert.equal(store.listAudit({ guildId: '111' }).length, 0, 'no guild-scoped audit rows survive');

  // Purge must survive a write/read round trip.
  store.addCase({ guildId: '222', userId: '902', severity: 'low', action: 'none' });
  await store.flush();
  const reloaded = new Store(file).load();
  assert.equal(reloaded.listCases('111').length, 0, 'purge persisted');
  assert.ok(reloaded.data.guilds['222'], 'other guild persisted');

  console.log('ok: deleteCase removes one case and refuses cross-guild ids');
  console.log('ok: purgeGuild clears config, cases, levels and requests for one guild only');
  console.log('ok: deletes are persisted');
} finally {
  await rm(dir, { recursive: true, force: true });
}
