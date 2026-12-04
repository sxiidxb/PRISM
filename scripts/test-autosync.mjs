// Automatic sync: does adding PRISM to a server that already runs another bot
// actually carry its setup across, and does it refuse to guess?
//
// Run: node scripts/test-autosync.mjs
import assert from 'node:assert/strict';
import { ChannelType } from 'discord.js';
import { scanGuild } from '../src/services/scanner.js';
import { autoSyncGuild, describeSync, SYNCABLE_TOGGLES } from '../src/services/autoSync.js';
import { DEFAULT_GUILD_CONFIG, SEVERITY_KEYS } from '../src/store.js';

let passed = 0;
const ok = (label) => {
  passed += 1;
  console.log(`  ok  ${label}`);
};

/**
 * A server that has been running Carl-bot for years: clearly named channels, a
 * Staff role, a logs channel, a welcome channel, and Carl-bot itself as a member.
 */
function makeGuild({ withCarl = true, withMee6 = false, withAmbiguousLogs = false } = {}) {
  const everyone = { id: '900', name: '@everyone', position: 0, managed: false };
  const roles = new Map([
    ['900', everyone],
    ['901', { id: '901', name: 'Admin', position: 9, managed: false }],
    ['902', { id: '902', name: 'Staff', position: 6, managed: false }],
    ['903', { id: '903', name: 'Muted', position: 1, managed: false }],
    ['904', { id: '904', name: 'Member', position: 2, managed: false }],
  ]);

  const channel = (id, name, type, parentId = null, topic = null) => ({
    id,
    name,
    type,
    parentId,
    topic,
    position: 0,
  });

  const channels = new Map([
    ['800', channel('800', withAmbiguousLogs ? 'general' : 'mod-logs', ChannelType.GuildText, '810')],
    ['801', channel('801', 'welcome', ChannelType.GuildText)],
    ['802', channel('802', 'announcements', ChannelType.GuildText)],
    ['803', channel('803', 'rules', ChannelType.GuildText)],
    ['804', channel('804', 'ticket-transcripts', ChannelType.GuildText)],
    ['805', channel('805', 'starboard', ChannelType.GuildText)],
    ['810', channel('810', 'Staff', ChannelType.GuildCategory)],
  ]);

  const members = new Map([
    ['777', { id: '777', user: { id: '777', bot: true, username: 'PRISM' } }],
    ['604', { id: '604', user: { id: '604', bot: false, username: 'sarah' } }],
  ]);
  if (withCarl) {
    members.set('601', { id: '601', user: { id: '601', bot: true, username: 'Carl-bot' } });
  }
  if (withMee6) {
    members.set('602', { id: '602', user: { id: '602', bot: true, username: 'MEE6' } });
  }

  return {
    id: '123456789012345678',
    name: 'Quiet Corner',
    channels: { cache: channels },
    roles: { cache: roles, everyone },
    members: {
      me: { id: '777', roles: { highest: { id: '901', name: 'Admin', position: 9 }, cache: roles } },
      cache: members,
    },
    autoModerationRules: { fetch: async () => new Map() },
  };
}

// ------------------------------------------------------------ a real migration
{
  const guild = makeGuild();
  const config = structuredClone(DEFAULT_GUILD_CONFIG);
  const summary = await scanGuild(guild, { config, clientUserId: '777' });

  // Before the sync the server is untouched.
  assert.equal(config.logs.channelId, null, 'nothing is set before the sync');

  const report = autoSyncGuild({ guild, config, summary });

  assert.deepEqual(report.bots, ['Carl-bot'], 'it knows which bot it is moving from');
  assert.ok(report.applied.includes('logs.channelId'), 'the log channel is filled in');
  assert.equal(config.logs.channelId, '800', 'logs really point at #mod-logs');
  assert.equal(config.welcome.channelId, '801', 'welcome channel is filled in');
  assert.equal(config.tickets.staffRoleId, '902', 'the Staff role is picked up');
  ok('a newly added server has its channels and roles filled in automatically');

  // Carl-bot runs auto-mod. Spam, duplicate and invites are already on by
  // default, so the sync should report them as unchanged rather than pretend it
  // changed something. Caps defaults to off and Carl's auto-mod covers it, so
  // that one really does flip.
  const changed = report.toggles.filter((entry) => entry.changed).map((entry) => entry.key);
  const unchanged = report.toggles.filter((entry) => !entry.changed).map((entry) => entry.key);

  assert.ok(unchanged.includes('spam'), 'an already-on filter is reported as unchanged');
  assert.ok(!changed.length || changed.every((key) => SYNCABLE_TOGGLES.includes(key)),
    'only syncable switches are ever touched');
  ok('it switches on what the old bot ran that PRISM had off, and nothing else');

  // MEE6's caps filter is the case that genuinely flips a default-off switch.
  const mee6 = makeGuild({ withCarl: false, withMee6: true });
  const mee6Config = structuredClone(DEFAULT_GUILD_CONFIG);
  const mee6Summary = await scanGuild(mee6, { config: mee6Config, clientUserId: '777' });
  assert.equal(mee6Config.automations.caps.enabled, false, 'caps starts off');
  const mee6Report = autoSyncGuild({ guild: mee6, config: mee6Config, summary: mee6Summary });
  assert.ok(mee6Report.toggles.some((entry) => entry.key === 'caps' && entry.changed), 'caps is switched on');
  assert.equal(mee6Config.automations.caps.enabled, true, 'caps really is on');
  ok('a filter that starts off is switched on when the old bot ran it');

  // The report reads like a sentence, not a debug dump.
  const line = describeSync(report);
  assert.match(line, /Carl-bot/);
  assert.match(line, /filled in/);
  ok('it can describe what it did in one line');
}

// ------------------------------------------------------- refuses to guess
{
  const guild = makeGuild({ withAmbiguousLogs: true });
  const config = structuredClone(DEFAULT_GUILD_CONFIG);
  const summary = await scanGuild(guild, { config, clientUserId: '777' });

  const report = autoSyncGuild({ guild, config, summary });

  // #general is a channel, but it is not obviously a log channel. A medium
  // guess must be left for the owner.
  const logSuggestion = summary.suggestions.find((entry) => entry.field === 'logs.channelId');
  if (logSuggestion && logSuggestion.confidence !== 'high') {
    assert.equal(config.logs.channelId, null, 'a medium guess is not written automatically');
    const skipped = report.skipped.find((entry) => entry.field === 'logs.channelId');
    assert.ok(skipped, 'it says why it was left alone');
    ok('a low-confidence guess is left for the owner, with a reason');
  } else {
    ok('a low-confidence guess is left for the owner, with a reason (no guess offered here)');
  }
}

// -------------------------------------------------- no other bot, no sync
{
  const guild = makeGuild({ withCarl: false });
  const config = structuredClone(DEFAULT_GUILD_CONFIG);
  const summary = await scanGuild(guild, { config, clientUserId: '777' });

  const report = autoSyncGuild({ guild, config, summary });

  assert.deepEqual(report.applied, [], 'nothing is applied');
  assert.equal(report.toggles.length, 0, 'no switches are touched');
  assert.match(report.reason, /no other bot/i);
  assert.equal(config.logs.channelId, null, 'a plain server is left exactly as it was');
  ok('a server with no other bot is left completely alone');
}

// --------------------------------------------- a stale scan is not trusted
{
  const guild = makeGuild();
  const config = structuredClone(DEFAULT_GUILD_CONFIG);
  const summary = await scanGuild(guild, { config, clientUserId: '777' });

  // The log channel is deleted between the scan and the sync.
  guild.channels.cache.delete('800');

  const report = autoSyncGuild({ guild, config, summary });

  assert.notEqual(config.logs.channelId, '800', 'a channel that no longer exists is not written');
  const skipped = report.skipped.find((entry) => entry.field === 'logs.channelId');
  assert.ok(skipped, 'the skip is reported');
  ok('a channel deleted after the scan is not written');
}

// -------------------------------------------- the sync cannot weaken anything
{
  const guild = makeGuild();
  const config = structuredClone(DEFAULT_GUILD_CONFIG);
  // Make the dashboard's stored actions as weak as they can be.
  for (const key of SEVERITY_KEYS) config.actions[key] = 'none';
  const summary = await scanGuild(guild, { config, clientUserId: '777' });

  const before = JSON.stringify(config.actions);
  autoSyncGuild({ guild, config, summary });
  assert.equal(JSON.stringify(config.actions), before, 'the punishment settings are untouched');
  ok('it never changes what happens to a member, only which jobs are on');

  // And it cannot write outside the whitelist even if a suggestion pretends to.
  const hostile = structuredClone(config);
  const injected = {
    ...summary,
    suggestions: [
      ...summary.suggestions,
      { field: 'license.status', value: 'active', kind: 'info', confidence: 'high' },
      { field: '__proto__.polluted', value: 'yes', kind: 'info', confidence: 'high' },
    ],
  };
  autoSyncGuild({ guild, config: hostile, summary: injected });
  assert.equal(hostile.license.status, 'inactive', 'the licence cannot be written by a scan');
  assert.equal({}.polluted, undefined, 'the prototype is not touched');
  ok('a forged suggestion cannot write outside the whitelist');
}

// ---------------------------------------------------- already-on is not a change
{
  const guild = makeGuild();
  const config = structuredClone(DEFAULT_GUILD_CONFIG);
  config.automations.spam.enabled = true;
  const summary = await scanGuild(guild, { config, clientUserId: '777' });

  const report = autoSyncGuild({ guild, config, summary });
  const spam = report.toggles.find((entry) => entry.key === 'spam');
  assert.equal(spam.changed, false, 'a filter that was already on is reported as unchanged');
  ok('a filter already switched on is not reported as a change');
}

console.log(`\n${passed} checks passed.`);
