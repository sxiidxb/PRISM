/**
 * Dev-only: prove the new runtime pieces work without a live gateway.
 * Usage: node scripts/test-runtime.mjs
 *
 * Uses small fake Discord objects, the same approach as test-dashboard.mjs. Every
 * check here covers a path that a paid deployment would hit: a task firing after
 * a restart, a giveaway drawing exactly once, ticket persistence, bypasses.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PermissionFlagsBits } from 'discord.js';
import { Store, DEFAULT_GUILD_CONFIG } from '../src/store.js';
import { runDueTasks, runDueGiveaways, createGiveaway, enterGiveaway } from '../src/services/scheduler.js';
import { applyForm, isBypassed } from '../src/automation/config.js';

const dir = mkdtempSync(path.join(tmpdir(), 'prism-runtime-'));
let passed = 0;
const ok = (label) => {
  passed += 1;
  console.log(`  ok  ${label}`);
};

// ---------------------------------------------------------------- fakes

const permissions = (granted = []) => ({
  has: (flag) => granted.some((entry) => String(entry) === String(flag)),
});
function makeChannel(id, name = 'general') {
  const sent = [];
  return {
    id,
    name,
    type: 0,
    sent,
    isTextBased: () => true,
    isVoiceBased: () => false,
    permissionsFor: () => permissions([PermissionFlagsBits.SendMessages]),
    send: async (payload) => {
      const message = { id: `msg-${sent.length + 1}`, channelId: id, payload, edited: [] };
      message.edit = async (next) => {
        message.edited.push(next);
        return message;
      };
      sent.push(message);
      return message;
    },
    messages: {
      fetch: async (id) => {
        // Return the posted message so edit-in-place paths work.
        if (typeof id === 'string') return sent.find((entry) => entry.id === id) ?? null;
        return new Map();
      },
    },
  };
}

function makeGuild(id) {
  const channels = new Map([
    ['100', makeChannel('100', 'announcements')],
    ['200', makeChannel('200', 'mod-chat')],
    ['300', makeChannel('300', 'media')],
  ]);
  return {
    id,
    name: 'Test Guild',
    channels: { cache: channels, fetch: async () => null },
    roles: { cache: new Map([['role-staff', { id: 'role-staff' }]]) },
    members: { me: { permissions: permissions([PermissionFlagsBits.SendMessages]) } },
  };
}

const GUILD_ID = '111111111111111111';

function makeClient(store) {
  const guild = makeGuild(GUILD_ID);
  return {
    store,
    guilds: { cache: new Map([[GUILD_ID, guild]]) },
    users: { fetch: async () => ({ send: async () => ({}) }) },
  };
}

// ------------------------------------------------------------ setup

const file = path.join(dir, 'prism.json');
const store = new Store(file);
await store.loadAsync();
const config = store.getGuild(GUILD_ID);
config.license = { status: 'active', expiresAt: null, activatedAt: Date.now() };
config.modules.desk = true;
config.modules.spark = true;
config.automations.scheduled = { enabled: true };
store.touchGuild(GUILD_ID);

const client = makeClient(store);

// ------------------------------------------------------------- tasks

console.log('scheduled tasks');
{
  const task = store.addTask({
    guildId: GUILD_ID,
    kind: 'announcement',
    runAt: Date.now() - 1000, // already due
    channelId: '100',
    payload: { text: 'Doors open', title: 'Heads up' },
  });

  const ran = await runDueTasks(client);
  assert.equal(ran, 1, 'one due task ran');
  const channel = client.guilds.cache.get(GUILD_ID).channels.cache.get('100');
  assert.equal(channel.sent.length, 1, 'task posted once');
  assert.match(channel.sent[0].payload.embeds[0].data.description, /Doors open/);

  const after = store.listTasks(GUILD_ID).find((entry) => entry.id === task.id);
  assert.equal(after.status, 'done', 'one-off task marked done');
  ok('a due announcement posts once and is marked done');

  // Running again must not repost.
  await runDueTasks(client);
  assert.equal(channel.sent.length, 1, 'no duplicate post');
  ok('a finished task is not run twice');
}

{
  // Repeating task advances its time instead of finishing.
  const repeating = store.addTask({
    guildId: GUILD_ID,
    kind: 'announcement',
    runAt: Date.now() - 1000,
    channelId: '100',
    payload: { text: 'Daily standup' },
    repeats: 24 * 3_600_000,
  });

  await runDueTasks(client);
  const after = store.listTasks(GUILD_ID).find((entry) => entry.id === repeating.id);
  assert.equal(after.status, 'pending', 'repeating task stays pending');
  assert.ok(after.runAt > Date.now(), 'repeating task moved into the future');
  ok('a daily task reschedules itself');
}

{
  // A task for a channel the bot cannot see fails cleanly, not loudly.
  const orphan = store.addTask({
    guildId: GUILD_ID,
    kind: 'announcement',
    runAt: Date.now() - 1000,
    channelId: '999', // not in the guild
    payload: { text: 'nowhere' },
  });
  await runDueTasks(client);
  const after = store.listTasks(GUILD_ID).find((entry) => entry.id === orphan.id);
  assert.equal(after.status, 'failed', 'missing channel marks the task failed');
  assert.match(after.lastError, /no longer exists/i);
  ok('a task aimed at a missing channel fails with a reason');
}

{
  // Restart safety: reload from disk and the pending row is still there.
  const later = store.addTask({
    guildId: GUILD_ID,
    kind: 'announcement',
    runAt: Date.now() + 3_600_000,
    channelId: '100',
    payload: { text: 'Tomorrow' },
  });
  await store.flush();

  const reloaded = new Store(file);
  await reloaded.loadAsync();
  const found = reloaded.listTasks(GUILD_ID).find((entry) => entry.id === later.id);
  assert.ok(found, 'pending task survives a reload');
  assert.equal(found.status, 'pending');
  ok('a pending task survives a restart');
}

{
  // The dashboard switch pauses posts instead of losing them.
  const channel = client.guilds.cache.get(GUILD_ID).channels.cache.get('100');
  const paused = store.addTask({
    guildId: GUILD_ID,
    kind: 'announcement',
    runAt: Date.now() - 1000,
    channelId: '100',
    payload: { text: 'While paused' },
  });

  const before = channel.sent.length;
  config.automations.scheduled.enabled = false;
  await runDueTasks(client);
  assert.equal(channel.sent.length, before, 'nothing posts while switched off');
  assert.equal(store.listTasks(GUILD_ID).find((e) => e.id === paused.id).status, 'pending', 'task waits');

  config.automations.scheduled.enabled = true;
  await runDueTasks(client);
  assert.equal(channel.sent.length, before + 1, 'it posts once switched back on');
  ok('the scheduled switch pauses posts instead of dropping them');
}

// ---------------------------------------------------------- giveaways

console.log('giveaways');
{
  const guild = client.guilds.cache.get(GUILD_ID);
  const channel = guild.channels.cache.get('200');

  const { giveaway, message } = await createGiveaway(client, guild, channel, {
    prize: 'Nitro',
    minutes: 10,
    winners: 1,
    hostId: 'host-1',
  });

  assert.ok(giveaway.id, 'giveaway has an id');
  assert.ok(message, 'giveaway message posted');
  assert.ok(giveaway.entries.length === 0, 'starts with no entries');

  // Two people enter; a duplicate is refused.
  const fakeInteraction = (userId) => ({
    customId: `prism:giveaway:enter:${giveaway.id}`,
    user: { id: userId },
    member: { roles: { cache: new Set() } },
  });

  const first = await enterGiveaway(client, fakeInteraction('user-a'));
  assert.ok(!first.error, 'first entry accepted');
  const again = await enterGiveaway(client, fakeInteraction('user-a'));
  assert.ok(again.already, 'duplicate entry refused');
  await enterGiveaway(client, fakeInteraction('user-b'));

  assert.equal(store.findGiveaway(giveaway.id).entries.length, 2, 'two entries stored');
  ok('entries are stored and duplicates are refused');

  // Force it due and draw.
  store.updateGiveaway(giveaway.id, { endsAt: Date.now() - 1000 });
  const ended = await runDueGiveaways(client);
  assert.equal(ended, 1, 'one giveaway drawn');

  const finished = store.findGiveaway(giveaway.id);
  assert.equal(finished.status, 'ended', 'giveaway ends');
  assert.equal(finished.winnerIds.length, 1, 'one winner chosen');
  assert.ok(['user-a', 'user-b'].includes(finished.winnerIds[0]), 'winner comes from the entry pool');

  // A second draw must change nothing.
  const before = JSON.stringify(finished.winnerIds);
  await runDueGiveaways(client);
  assert.equal(JSON.stringify(store.findGiveaway(giveaway.id).winnerIds), before, 'no second draw');
  ok('a giveaway draws exactly once');

  // Closed giveaways refuse new entries.
  const late = await enterGiveaway(client, fakeInteraction('user-c'));
  assert.ok(late.error, 'closed giveaway refuses entries');
  ok('a closed giveaway refuses late entries');
}

{
  // Giveaway with no entries ends without a winner instead of throwing.
  const guild = client.guilds.cache.get(GUILD_ID);
  const channel = guild.channels.cache.get('200');
  const { giveaway } = await createGiveaway(client, guild, channel, {
    prize: 'Nothing',
    minutes: 5,
    hostId: 'host-1',
  });
  store.updateGiveaway(giveaway.id, { endsAt: Date.now() - 1000 });
  await runDueGiveaways(client);
  const finished = store.findGiveaway(giveaway.id);
  assert.equal(finished.status, 'ended');
  assert.equal(finished.winnerIds.length, 0, 'no winner without entries');
  ok('an empty giveaway ends without a winner');
}

// ------------------------------------------------------------- tickets

console.log('tickets');
{
  const ticket = store.addTicket({
    guildId: GUILD_ID,
    channelId: '500',
    userId: 'user-a',
    userTag: 'user-a#0001',
    number: 1,
  });
  assert.ok(store.findTicketByChannel('500'), 'ticket found by channel');
  assert.equal(store.findOpenTicket(GUILD_ID, 'user-a').id, ticket.id);

  store.updateTicket('500', { claimedBy: 'staff-1' });
  assert.equal(store.findTicketByChannel('500').claimedBy, 'staff-1', 'claim stored');

  store.closeTicketRecord('500', 'staff-1');
  assert.equal(store.findTicketByChannel('500').status, 'closed', 'ticket closed');
  assert.equal(store.findOpenTicket(GUILD_ID, 'user-a'), null, 'closed ticket is not open');

  await store.flush();
  const reloaded = new Store(file);
  await reloaded.loadAsync();
  assert.equal(reloaded.findTicketByChannel('500').status, 'closed', 'ticket state survives reload');
  ok('ticket state survives a restart');
}

{
  // The full open/close flow against fake Discord objects.
  const { openTicket, closeTicket, canManageTicket } = await import('../src/services/tickets.js');

  const sent = [];
  const created = [];
  const deleted = [];
  const everyone = { id: '900' };
  const fakeGuild = {
    id: '900',
    name: 'Flow Guild',
    roles: { everyone, cache: new Map([['900', everyone], ['role-staff', { id: 'role-staff' }]]) },
    channels: {
      cache: new Map(),
      create: async (options) => {
        created.push(options);
        const channel = {
          id: `chan-${created.length}`,
          name: options.name,
          type: 0,
          isTextBased: () => true,
          send: async (payload) => {
            sent.push(payload);
            return { id: 'welcome-1' };
          },
          messages: { fetch: async () => new Map() },
          delete: async (reason) => {
            deleted.push(reason);
          },
        };
        fakeGuild.channels.cache.set(channel.id, channel);
        return channel;
      },
    },
    members: { me: { id: 'bot' } },
  };

  const flowClient = {
    user: { id: 'bot' },
    store,
    users: { fetch: async () => ({ send: async () => ({}) }) },
  };

  const flowConfig = store.getGuild('900');
  flowConfig.modules.desk = true;
  flowConfig.tickets.staffRoleId = 'role-staff';

  const member = {
    id: 'opener-1',
    user: { id: 'opener-1', username: 'Alice', tag: 'Alice#0001' },
    roles: { cache: new Set() },
    permissions: { has: () => false },
  };

  const opened = await openTicket(flowClient, fakeGuild, member, flowConfig);
  assert.equal(opened.created, true, 'ticket channel created');
  assert.match(created[0].name, /ticket-0001-alice/, 'channel name is predictable');
  assert.equal(sent.length, 1, 'welcome message posted');
  ok('opening a ticket creates a channel and a welcome message');

  const reopened = await openTicket(flowClient, fakeGuild, member, flowConfig);
  assert.equal(reopened.created, false, 'second open is not a new channel');
  assert.equal(reopened.channel.id, opened.channel.id, 'reuses the same channel');
  ok('opening twice returns the existing ticket');

  const opener = { id: 'opener-1', permissions: { has: () => false }, roles: { cache: new Set() } };
  const stranger = { id: 'other', permissions: { has: () => false }, roles: { cache: new Set() } };
  const staff = { id: 'staff-1', permissions: { has: () => false }, roles: { cache: new Set(['role-staff']) } };

  assert.equal(canManageTicket(opener, opened.ticket, flowConfig), true, 'opener can act');
  assert.equal(canManageTicket(staff, opened.ticket, flowConfig), true, 'staff can act');
  assert.equal(canManageTicket(stranger, opened.ticket, flowConfig), false, 'stranger cannot');
  ok('ticket permissions match opener, staff and stranger');

  const refused = await closeTicket(flowClient, fakeGuild, opened.channel, {
    by: 'other',
    member: stranger,
  });
  assert.match(refused.error, /only/i, 'stranger close is refused');
  assert.equal(deleted.length, 0, 'nothing deleted for a refused close');
  ok('a stranger cannot close someone else\'s ticket');

  const closed = await closeTicket(flowClient, fakeGuild, opened.channel, { by: 'staff#0001' });
  assert.ok(closed.ticket, 'ticket closed');
  assert.equal(deleted.length, 1, 'channel deleted once');
  assert.equal(store.findTicketByChannel(opened.channel.id).status, 'closed', 'row updated');
  ok('closing a ticket deletes the channel and updates the row');
}

// --------------------------------------------------------------- sticky

console.log('sticky messages');
{
  const { handleSticky } = await import('../src/automation/message.js');

  const stickyGuild = client.guilds.cache.get(GUILD_ID);
  const channel = stickyGuild.channels.cache.get('100');
  const live = store.getGuild(GUILD_ID);
  live.automations.sticky = { enabled: true, channelId: '100', message: 'Read #rules', every: 2, messageId: null };

  const posted = [];
  const removed = [];
  channel.send = async (payload) => {
    const message = { id: `sticky-${posted.length + 1}`, payload };
    message.delete = async () => {
      removed.push(message.id);
    };
    posted.push(message);
    return message;
  };
  channel.messages.fetch = async (id) => {
    const found = posted.find((entry) => entry.id === id);
    if (!found) throw new Error('Unknown message');
    return found;
  };

  const fakeMessage = { guildId: GUILD_ID, channelId: '100', channel };

  // The window counts messages, so reach the threshold of two first.
  await handleSticky(client, fakeMessage, live);
  assert.equal(posted.length, 0, 'nothing posts before the threshold');

  await handleSticky(client, fakeMessage, live);
  assert.equal(posted.length, 1, 'sticky posted at the threshold');
  assert.equal(live.automations.sticky.messageId, 'sticky-1', 'message id stored on the config');

  await store.flush();

  // Simulate a restart: a new store, the same config, a new post.
  const reloadedStore = new Store(file);
  await reloadedStore.loadAsync();
  const afterRestart = reloadedStore.getGuild(GUILD_ID);
  assert.equal(afterRestart.automations.sticky.messageId, 'sticky-1', 'id survives a restart');

  // Two more messages reach the threshold again after the restart.
  await handleSticky(client, fakeMessage, afterRestart);
  await handleSticky(client, fakeMessage, afterRestart);
  assert.equal(posted.length, 2, 'second sticky posted');
  assert.deepEqual(removed, ['sticky-1'], 'the old sticky is removed, not duplicated');
  ok('a sticky message replaces the previous one, even after a restart');

  live.automations.sticky.enabled = false;
}

// ------------------------------------------------------------ temp voice

console.log('temporary voice rooms');
{
  const { sweepTempVoices } = await import('../src/automation/message.js');

  const guild = client.guilds.cache.get(GUILD_ID);
  const voiceChannel = {
    id: 'voice-orphan',
    name: 'Alice room',
    members: new Map(),
    delete: async () => {
      guild.channels.cache.delete('voice-orphan');
    },
  };
  guild.channels.cache.set('voice-orphan', voiceChannel);

  const record = store.addTask({
    guildId: GUILD_ID,
    kind: 'tempVoice',
    runAt: Date.now() - 1000,
    channelId: 'voice-orphan',
    payload: { ownerId: 'u1' },
  });

  // A temp-voice row must never be treated as a post to deliver.
  const due = store.dueTasks(Date.now());
  assert.ok(!due.some((task) => task.kind === 'tempVoice'), 'temp voice rows are not post tasks');

  await runDueTasks(client);
  assert.ok(store.listTasks(GUILD_ID, { kind: 'tempVoice' }).some((task) => task.id === record.id), 'row left for the sweep');

  await sweepTempVoices(client);
  assert.equal(store.listTasks(GUILD_ID, { kind: 'tempVoice' }).length, 0, 'empty room swept');
  assert.equal(guild.channels.cache.has('voice-orphan'), false, 'orphan channel deleted');
  ok('an abandoned temporary voice room is cleaned up, not delivered as a post');

  // A channel that is already gone just drops its row.
  const gone = store.addTask({
    guildId: GUILD_ID,
    kind: 'tempVoice',
    runAt: Date.now(),
    channelId: 'never-existed',
    payload: {},
  });
  await sweepTempVoices(client);
  assert.ok(!store.listTasks(GUILD_ID, { kind: 'tempVoice' }).some((task) => task.id === gone.id), 'dead row dropped');
  ok('a temp voice row for a deleted channel is dropped');
}

// ------------------------------------------------------------- bypasses
console.log('bypasses');
{
  const bypassConfig = structuredClone(DEFAULT_GUILD_CONFIG);
  const guild = {
    id: '999',
    channels: { cache: new Map([['c1', {}], ['c2', {}]]) },
    roles: { cache: new Map([['r1', {}], ['999', {}]]) },
  };

  applyForm(
    bypassConfig,
    {
      auto_automod_bypassRoleIds: ['r1', '999', 'gone'],
      auto_automod_bypassChannelIds: ['c1', 'gone'],
      auto_automod_mediaOnlyChannelIds: ['c2'],
    },
    guild,
  );

  assert.deepEqual(bypassConfig.automod.bypassRoleIds, ['r1'], '@everyone and dead roles dropped');
  assert.deepEqual(bypassConfig.automod.bypassChannelIds, ['c1'], 'dead channels dropped');
  ok('bypass form keeps only real roles and channels');

  const member = (roles) => ({ roles: { cache: new Set(roles) }, permissions: { has: () => false } });

  assert.equal(isBypassed(bypassConfig, member(['r1']), 'x'), true, 'bypass role works');
  assert.equal(isBypassed(bypassConfig, null, 'c1'), true, 'bypass channel works');
  assert.equal(isBypassed(bypassConfig, member([]), 'c2'), false, 'normal member is not bypassed');
  assert.equal(
    isBypassed(bypassConfig, { roles: { cache: new Set() }, permissions: { has: (p) => p === PermissionFlagsBits.ManageMessages } }, 'x'),
    true,
    'moderators are bypassed by permission',
  );
  ok('bypasses cover roles, channels and moderators');
}

// --------------------------------------------------------------- cleanup

await store.close();
rmSync(dir, { recursive: true, force: true });

console.log(`\n${passed} checks passed.`);
