// Server scanner: does it read a real server shape, refuse to crash on missing
// permissions, and keep suggestions separate from settings?
//
// Run: node scripts/test-scanner.mjs
import assert from 'node:assert/strict';
import { scanGuild, isScannable, writePath, readField } from '../src/services/scanner.js';
import { DEFAULT_GUILD_CONFIG } from '../src/store.js';

let passed = 0;
const ok = (label) => {
  passed += 1;
  console.log(`  ok  ${label}`);
};

// A guild shaped like a real server someone has been running for a while, with
// a Carl-bot / Sapphire style layout.
function makeGuild({ withAutoMod = true, narrow = false } = {}) {
  const everyone = { id: '900', name: '@everyone', position: 0, managed: false };
  const roles = new Map([
    ['900', everyone],
    ['901', { id: '901', name: 'Admin', position: 9, managed: false }],
    ['902', { id: '902', name: 'Staff', position: 6, managed: false }],
    ['903', { id: '903', name: 'Muted', position: 1, managed: false }],
    ['904', { id: '904', name: 'Member', position: 2, managed: false }],
    ['905', { id: '905', name: 'Bots', position: 3, managed: true }],
  ]);

  const channels = new Map([
    ['800', { id: '800', name: '📋-mod-logs', type: 0, topic: null, rawPosition: 1, permissionsFor: () => ({ has: () => true }) }],
    ['801', { id: '801', name: 'welcome', type: 0, topic: 'Say hello here', rawPosition: 2, permissionsFor: () => ({ has: () => true }) }],
    ['802', { id: '802', name: 'announcements', type: 5, topic: null, rawPosition: 3, permissionsFor: () => ({ has: () => true }) }],
    ['803', { id: '803', name: 'rules', type: 0, topic: null, rawPosition: 4, permissionsFor: () => ({ has: () => true }) }],
    ['804', { id: '804', name: 'ticket-logs', type: 0, topic: null, rawPosition: 5, permissionsFor: () => ({ has: () => true }) }],
    ['805', { id: '805', name: 'starboard', type: 0, topic: null, rawPosition: 6, permissionsFor: () => ({ has: () => true }) }],
    ['810', { id: '810', name: 'Tickets', type: 4, rawPosition: 7, permissionsFor: () => ({ has: () => true }) }],
    ['911', { id: '911', name: 'Join to Create', type: 2, members: new Map(), rawPosition: 8, permissionsFor: () => ({ has: () => true }) }],
  ]);

  if (narrow) {
    // A channel the bot cannot see must not break the scan.
    channels.set('820', {
      id: '820',
      name: 'private-staff',
      type: 0,
      topic: null,
      rawPosition: 9,
      permissionsFor: () => ({ has: () => false }),
    });
  }

  const botRole = roles.get('901');
  const me = {
    id: '777',
    roles: { highest: botRole, cache: roles },
  };

  return {
    id: '123456789012345678',
    name: 'Quiet Corner',
    channels: { cache: channels },
    roles: {
      cache: roles,
      everyone,
    },
    members: { me },
    autoModerationRules: {
      fetch: async () => {
        if (!withAutoMod) throw new Error('Missing Permissions');
        return new Map([
          [
            'r1',
            {
              id: 'r1',
              name: 'Block scams',
              triggerType: 1,
              enabled: true,
              triggerMetadata: { keywordFilter: ['free nitro'] },
              actions: [
                { type: 1, metadata: {} },
                { type: 2, metadata: { channelId: '800' } },
              ],
            },
          ],
          [
            'r2',
            {
              id: 'r2',
              name: 'Mention spam',
              triggerType: 5,
              enabled: true,
              triggerMetadata: {},
              actions: [{ type: 3, metadata: { durationSeconds: 600 } }],
            },
          ],
        ]);
      },
    },
  };
}

console.log('scanner');

// --------------------------------------------------------------- channel map
{
  const config = structuredClone(DEFAULT_GUILD_CONFIG);
  const summary = await scanGuild(makeGuild(), { config, clientUserId: '777' });

  assert.equal(summary.counts.textChannels, 6, 'text and announcement channels counted');
  assert.equal(summary.counts.voiceChannels, 1, 'voice channel counted');
  assert.equal(summary.counts.categories, 1, 'category counted');
  ok('counts the visible server');

  const byField = Object.fromEntries(summary.suggestions.map((s) => [s.field, s]));

  assert.equal(byField['logs.channelId']?.value, '800', 'mod-logs mapped to event logs');
  assert.equal(byField['welcome.channelId']?.value, '801', 'welcome channel found');
  assert.equal(byField['websiteFeed.channelId']?.value, '802', 'announcements mapped to website posts');
  assert.equal(byField['automations.sticky.channelId']?.value, '803', 'rules mapped to sticky');
  assert.equal(byField['tickets.logChannelId']?.value, '804', 'ticket transcript channel found');
  assert.equal(byField['automations.starboard.channelId']?.value, '805', 'starboard found');
  assert.equal(byField['tickets.categoryId']?.value, '810', 'ticket category found');
  assert.equal(byField['automations.voiceCreate.channelId']?.value, '911', 'join-to-create hub found');
  ok('maps channels by name, topic and category');

  assert.equal(byField['tickets.staffRoleId']?.value, '902', 'Staff role chosen');
  assert.equal(byField['modmail.staffRoleId']?.value, '902', 'ModMail staff chosen');
  assert.equal(byField['autorole.roleIds']?.value?.[0], '904', 'Member role chosen for auto-role');
  ok('maps staff, join and mute roles');

  assert.equal(summary.roles.muted?.id, '903', 'muted role detected for hierarchy checks');
  ok('detects the muted role');
}

// -------------------------------------------------------- respect a set value
{
  const config = structuredClone(DEFAULT_GUILD_CONFIG);
  config.logs.channelId = '999';
  const summary = await scanGuild(makeGuild(), { config, clientUserId: '777' });
  const logs = summary.suggestions.find((s) => s.field === 'logs.channelId');

  // Discord AutoMod alerts are a stronger signal than a channel name, but the
  // owner already picked a log channel, so neither should overwrite it.
  assert.equal(logs, undefined, 'an already-configured field is not suggested again');
  ok('does not suggest a field the owner already set');
}

// ------------------------------------------------------------- AutoMod import
{
  const config = structuredClone(DEFAULT_GUILD_CONFIG);
  const summary = await scanGuild(makeGuild(), { config, clientUserId: '777' });

  assert.equal(summary.autoMod.supported, true, 'AutoMod readable');
  assert.equal(summary.autoMod.rules.length, 2, 'both rules read');
  assert.equal(summary.autoMod.rules[0].name, 'Block scams');
  assert.equal(summary.autoMod.rules[0].kind, 'keyword');
  assert.deepEqual(summary.autoMod.rules[0].keywords, ['free nitro']);
  assert.deepEqual(summary.autoMod.rules[0].actions[0], { type: 'block', reason: null });
  assert.equal(summary.autoMod.rules[1].actions[0].minutes, 10, 'timeout action in minutes');
  ok('imports existing Discord AutoMod rules');

  const presence = summary.suggestions.find((s) => s.field === 'logs.channelId' && s.source === 'discord-automod');
  assert.ok(presence, 'an AutoMod alert channel is treated as a strong logging signal');
  assert.equal(presence.confidence, 'high');
  ok('uses the AutoMod alert channel as a strong signal');
}

// ------------------------------------------------------- missing permission
{
  const config = structuredClone(DEFAULT_GUILD_CONFIG);

  // No AutoMod permission at all.
  const noAutoMod = await scanGuild(makeGuild({ withAutoMod: false }), { config, clientUserId: '777' });
  assert.equal(noAutoMod.autoMod.supported, false, 'unreadable AutoMod is reported, not thrown');
  assert.equal(noAutoMod.autoMod.rules.length, 0);
  ok('survives a server where AutoMod cannot be read');

  // A channel the bot cannot see is skipped, not counted.
  const narrow = await scanGuild(makeGuild({ narrow: true }), { config, clientUserId: '777' });
  assert.ok(!narrow.suggestions.some((s) => s.value === '820'), 'unreadable channel is skipped');
  ok('skips a channel the bot cannot see');
}

// --------------------------------------------------------------- hierarchy
{
  const guild = makeGuild();
  // Put the bot below Staff: it then cannot act on Staff or Admin members.
  guild.members.me.roles.highest = { id: '906', name: 'PRISM', position: 4 };

  const summary = await scanGuild(guild, {
    config: structuredClone(DEFAULT_GUILD_CONFIG),
    clientUserId: '777',
  });

  assert.ok(summary.hierarchy.rolesAtOrAboveBot.length >= 2, 'roles above the bot are listed');
  assert.ok(
    summary.hierarchy.assignable.every((role) => role.position < 4),
    'only roles below the bot are assignable',
  );
  // Muted sits at position 1, so it is assignable and no warning is needed.
  assert.ok(!summary.warnings.some((line) => line.includes('Muted')));
  ok('calculates role hierarchy against the bot role');

  // Now put Muted above the bot: the bot cannot apply it, which must be said.
  const stuck = makeGuild();
  stuck.members.me.roles.highest = { id: '906', name: 'PRISM', position: 0 };
  const warned = await scanGuild(stuck, {
    config: structuredClone(DEFAULT_GUILD_CONFIG),
    clientUserId: '777',
  });
  assert.ok(
    warned.warnings.some((line) => line.includes('Muted')),
    'warns when the bot cannot apply the mute role',
  );
  ok('warns when a role is out of reach');
}

// -------------------------------------------------------------- application
{
  assert.equal(isScannable('logs.channelId'), true);
  assert.equal(isScannable('__proto__.polluted'), false, 'arbitrary keys are refused');
  assert.equal(isScannable('trustedRoleIds'), false, 'fields outside the whitelist are refused');
  ok('only whitelisted fields can be applied');

  const config = structuredClone(DEFAULT_GUILD_CONFIG);
  assert.equal(writePath(config, 'logs.channelId', '800'), true);
  assert.equal(config.logs.channelId, '800');
  assert.equal(writePath(config, 'automations.starboard.channelId', '805'), true);
  assert.equal(config.automations.starboard.channelId, '805');
  assert.equal(writePath(config, '__proto__.x', 'bad'), false, 'prototype path refused');
  assert.equal({}.x, undefined, 'the prototype was not touched');
  ok('writes a setting without touching the prototype');

  assert.equal(readField(config, 'automations.starboard.channelId'), '805');
  ok('reads a nested field');
}

// --------------------------------------------------------------- empty server
{
  const empty = {
    id: '123456789012345678',
    name: 'New Server',
    channels: { cache: new Map([['1', { id: '1', name: 'general', type: 0, permissionsFor: () => ({ has: () => true }) }]]) },
    roles: { cache: new Map([['900', { id: '900', name: '@everyone', position: 0 }]]), everyone: { id: '900', position: 0 } },
    members: { me: null },
    autoModerationRules: { fetch: async () => new Map() },
  };

  const summary = await scanGuild(empty, { config: structuredClone(DEFAULT_GUILD_CONFIG) });
  assert.equal(summary.suggestions.length, 0, 'a bare server gets no wild guesses');
  assert.ok(summary.warnings.some((line) => line.includes('role')), 'says the bot role could not be read');
  ok('a brand-new server produces no guesses and is honest about it');
}

console.log(`\n${passed} checks passed.`);
