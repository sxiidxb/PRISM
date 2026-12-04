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

  // Other bots in the member list: a Carl-bot and a MEE6, which is what a
  // server that has been running a while actually looks like. Plus a fake
  // entry for PRISM itself, which must never be reported as "another bot".
  const members = new Map([
    ['777', { id: '777', user: { id: '777', bot: true, username: 'PRISM' }, roles: { highest: botRole } }],
    ['601', { id: '601', user: { id: '601', bot: true, username: 'Carl-bot' } }],
    ['602', { id: '602', user: { id: '602', bot: true, username: 'MEE6' } }],
    ['603', { id: '603', user: { id: '603', bot: true, username: 'Some Random Bot' } }],
    ['604', { id: '604', user: { id: '604', bot: false, username: 'sarah' } }],
  ]);

  return {
    id: '123456789012345678',
    name: 'Quiet Corner',
    channels: { cache: channels },
    roles: {
      cache: roles,
      everyone,
    },
    members: { me, cache: members },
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

// -------------------------------------------------------------- moving over
{
  const config = structuredClone(DEFAULT_GUILD_CONFIG);
  // Turn two of the automation switches on, as if the owner already has them.
  config.automations.spam.enabled = true;
  config.automations.invites.enabled = true;

  const summary = await scanGuild(makeGuild(), { config, clientUserId: '777' });

  // PRISM must not list itself, a human must not be listed, and an unknown bot
  // must still be reported so the owner knows it is there.
  const names = summary.bots.map((bot) => bot.name);
  assert.deepEqual(names, ['Carl-bot', 'MEE6', 'Some Random Bot'], 'only other bots are listed');
  assert.ok(!names.includes('PRISM'), 'PRISM does not list itself');
  assert.ok(!names.includes('sarah'), 'a human member is not a bot');
  ok('lists the other bots in the server and only those');

  // Carl-bot's logging job should say "pick a channel" until the channel is set,
  // because there is a #mod-logs but the owner has not chosen it yet.
  const carlLogs = summary.importPlan.find((entry) => entry.bot === 'Carl-bot' && entry.area === 'Logging');
  assert.ok(carlLogs, 'Carl-bot logging is in the plan');
  assert.equal(carlLogs.field, 'logs.channelId', 'the plan names the setting it needs');
  assert.equal(carlLogs.status, 'needs-value', 'logging waits for the channel to be chosen');

  // Applying the suggested channel makes that same row ready, because the plan
  // reads the saved settings rather than trusting its own suggestion list.
  const appliedConfig = structuredClone(config);
  const scanAgain = await scanGuild(makeGuild(), { config: appliedConfig, clientUserId: '777' });
  const proposed = scanAgain.suggestions.find((entry) => entry.field === 'logs.channelId');
  assert.ok(proposed, 'the scan proposes a log channel');
  writePath(appliedConfig, proposed.field, proposed.value);
  const readyScan = await scanGuild(makeGuild(), { config: appliedConfig, clientUserId: '777' });
  const readyLogs = readyScan.importPlan.find((entry) => entry.bot === 'Carl-bot' && entry.area === 'Logging');
  assert.equal(readyLogs.status, 'ready', 'applying the channel marks logging as ready');
  ok('the import plan follows the saved settings');

  // Spam is already on, so Carl-bot's auto-mod row is ready; invites are too.
  const carlAutoMod = summary.importPlan.find((entry) => entry.bot === 'Carl-bot' && entry.area === 'Auto-mod');
  assert.equal(carlAutoMod.status, 'ready', 'switches already on count as ready');

  // MEE6's levels need a module, which is off by default.
  const mee6Levels = summary.importPlan.find((entry) => entry.bot === 'MEE6' && entry.area === 'Levels and ranks');
  assert.equal(mee6Levels.status, 'toggle', 'the levels module is offered, not assumed');

  // Case history can never be carried across, and the plan must say so.
  const dyno = makeGuild();
  dyno.members.cache.set('605', { id: '605', user: { id: '605', bot: true, username: 'Dyno' } });
  const dynoScan = await scanGuild(dyno, { config: structuredClone(DEFAULT_GUILD_CONFIG), clientUserId: '777' });
  const cases = dynoScan.importPlan.find((entry) => entry.bot === 'Dyno' && entry.area === 'Moderation cases');
  assert.ok(cases, 'Dyno cases are listed');
  assert.equal(cases.status, 'manual', 'old case history is not pretend-imported');
  assert.match(cases.detail, /cannot be imported/i, 'it explains why');
  ok('an unmappable job is marked "by hand" and explains why');

  // An unknown bot is still reported, with no invented mapping.
  const stranger = summary.importPlan.find((entry) => entry.bot === 'Some Random Bot');
  assert.equal(stranger.known, false, 'unknown bots are not given a fake mapping');
  assert.equal(stranger.status, 'manual');
  ok('an unknown bot is reported honestly');

  // A server with no other bots says so rather than inventing one.
  const empty = await scanGuild(
    { ...makeGuild(), members: { me: { id: '777', roles: { highest: null, cache: new Map() } }, cache: new Map() } },
    { config: structuredClone(DEFAULT_GUILD_CONFIG), clientUserId: '777' },
  );
  assert.deepEqual(empty.bots, [], 'no bots means no bots');
  assert.deepEqual(empty.importPlan, [], 'and no plan');
  ok('a server with no other bots gets an empty plan');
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
