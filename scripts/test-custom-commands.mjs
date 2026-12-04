// Custom commands: a prefix, a saved reply, and the restrictions around it.
//
// The interesting cases are the refusals. A command that fires where it should
// not is noise; one that fires for someone it should not is a permission bug. And
// a cooldown keyed per user instead of per channel lets ten people produce ten
// copies of the same fifty-line reply.
//
// Run: node scripts/test-custom-commands.mjs
import assert from 'node:assert/strict';
import {
  matchCustomCommand,
  customCommandAllowed,
  renderCustomCommand,
  runCustomCommand,
  DEFAULT_PREFIX,
} from '../src/services/customCommands.js';

let passed = 0;
const ok = (label) => {
  passed += 1;
  console.log(`  ok  ${label}`);
};

const commands = [
  { name: 'rules', response: 'Read #rules.', cooldownSeconds: 5 },
  { name: 'price', response: 'Starts at {args}.', cooldownSeconds: 30 },
  { name: 'staff-only', response: 'internal', roleIds: ['staff'], cooldownSeconds: 0 },
  { name: 'here', response: 'only in one channel', channelIds: ['chan-a'], cooldownSeconds: 0 },
];

// ---------------------------------------------------------------- matching
{
  assert.equal(DEFAULT_PREFIX, '!', 'the default prefix is the one people expect');

  const hit = matchCustomCommand('!rules', commands);
  assert.ok(hit, 'a bare trigger matches');
  assert.equal(hit.command.name, 'rules');
  assert.equal(hit.args, '');

  const withArgs = matchCustomCommand('!price 50 usd', commands);
  assert.equal(withArgs.command.name, 'price');
  assert.equal(withArgs.args, '50 usd', 'everything after the trigger is the args');

  assert.ok(matchCustomCommand('!RULES', commands), 'matching is case-insensitive');

  assert.equal(matchCustomCommand('!rule', commands), null, 'a prefix of a trigger does not fire');
  assert.equal(matchCustomCommand('!rulesx', commands), null, 'a longer word does not fire');
  assert.equal(matchCustomCommand('hello !rules', commands), null, 'the prefix has to start the message');
  assert.equal(matchCustomCommand('!nope', commands), null, 'an unknown trigger does nothing');
  assert.equal(matchCustomCommand('!', commands), null, 'a bare prefix is not a command');
  assert.equal(matchCustomCommand('', commands), null);
  assert.equal(matchCustomCommand('!rules', []), null, 'no commands configured is inert');
  ok('triggers match exactly, with args, and never by accident');
}

{
  const hit = matchCustomCommand('?rules', commands, '?');
  assert.ok(hit, 'a custom prefix works');
  assert.equal(matchCustomCommand('!rules', commands, '?'), null, 'and the default stops working');
  ok('the prefix is per server');
}

// ------------------------------------------------------------ restrictions
{
  assert.deepEqual(
    customCommandAllowed({ command: commands[0], memberRoles: [] }),
    { allowed: true, reason: null },
    'an unrestricted command is open to everyone',
  );

  const asNobody = customCommandAllowed({ command: commands[2], memberRoles: ['member'] });
  assert.equal(asNobody.allowed, false);
  assert.equal(asNobody.reason, 'role');

  const asStaff = customCommandAllowed({ command: commands[2], memberRoles: ['staff'] });
  assert.equal(asStaff.allowed, true, 'a staff member can run it');

  const wrongChannel = customCommandAllowed({ command: commands[3], channelId: 'chan-b', memberRoles: [] });
  assert.equal(wrongChannel.allowed, false);
  assert.equal(wrongChannel.reason, 'channel');

  const rightChannel = customCommandAllowed({ command: commands[3], channelId: 'chan-a', memberRoles: [] });
  assert.equal(rightChannel.allowed, true);
  ok('role and channel restrictions are enforced, and empty lists stay open');
}

// ----------------------------------------------------------- placeholders
{
  const rendered = renderCustomCommand('Hi {user} ({name}) in {server} #{count} at {channel}: {args}', {
    user: { id: '5', username: 'sam' },
    guild: { name: 'Quiet Corner', memberCount: 412 },
    channel: { id: '9' },
    args: 'hello',
  });

  assert.match(rendered, /<@5>/);
  assert.match(rendered, /sam/);
  assert.match(rendered, /Quiet Corner/);
  assert.match(rendered, /412/);
  assert.match(rendered, /<#9>/);
  assert.match(rendered, /hello/);
  ok('every placeholder is filled in');
}

{
  const rendered = renderCustomCommand('plain text', {});
  assert.equal(rendered, 'plain text', 'missing context leaves the text alone, not "undefined"');
  assert.equal(renderCustomCommand(undefined, {}), '', 'no template is an empty reply, not "undefined"');
  ok('missing context never leaks "undefined" into a reply');
}

// ------------------------------------------------------------------ running
function fakeMessage(content, overrides = {}) {
  const replies = [];
  const reactions = [];
  return {
    content,
    guildId: '900',
    channelId: 'chan-a',
    author: { id: '5', username: 'sam', bot: false },
    member: { roles: { cache: new Map([['member', {}]]) } },
    guild: { name: 'Quiet Corner', memberCount: 412 },
    channel: { id: 'chan-a' },
    reply: async (payload) => {
      replies.push(payload.content);
      return {};
    },
    react: async (emoji) => reactions.push(emoji),
    _replies: replies,
    _reactions: reactions,
    ...overrides,
  };
}

function baseConfig(extra = {}) {
  return {
    modules: { spark: true },
    customCommandsEnabled: true,
    customCommandPrefix: '!',
    customCommands: commands,
    ...extra,
  };
}

{
  const message = fakeMessage('!rules');
  const result = await runCustomCommand(message, baseConfig());

  assert.equal(result.ran, true);
  assert.equal(message._replies.length, 1);
  assert.equal(message._replies[0], 'Read #rules.');
  ok('a matched command posts its reply');
}

{
  const message = fakeMessage('!price 50 usd');
  await runCustomCommand(message, baseConfig());
  assert.equal(message._replies[0], 'Starts at 50 usd.', 'args reach the reply');
  ok('args are passed into the reply');
}

{
  // The whole point of the cooldown: same channel, two different people.
  const cooldowns = new Map();
  const first = fakeMessage('!price 10');
  const second = fakeMessage('!price 20', { author: { id: '6', username: 'other', bot: false } });

  const a = await runCustomCommand(first, baseConfig(), { now: 1000, cooldowns });
  const b = await runCustomCommand(second, baseConfig(), { now: 2000, cooldowns });

  assert.equal(a.ran, true);
  assert.equal(b.ran, false);
  assert.equal(b.cooled, true, 'the second is refused by the channel cooldown');
  assert.equal(second._replies.length, 0, 'and nothing was posted');

  const later = fakeMessage('!price 30');
  const c = await runCustomCommand(later, baseConfig(), { now: 31_000, cooldowns });
  assert.equal(c.ran, true, 'and it works again after the window');
  ok('the cooldown is per command per channel, not per person');
}

{
  const message = fakeMessage('!staff-only');
  const result = await runCustomCommand(message, baseConfig());

  assert.equal(result.ran, false);
  assert.equal(result.blocked, 'role');
  assert.equal(message._replies.length, 0, 'a refusal is silent, not an argument in the channel');
  ok('a command the member cannot use is silently skipped');
}

{
  const off = fakeMessage('!rules');
  const a = await runCustomCommand(off, baseConfig({ customCommandsEnabled: false }));
  assert.equal(a.ran, false, 'the switch is respected');
  assert.equal(off._replies.length, 0);

  const noModule = fakeMessage('!rules');
  const b = await runCustomCommand(noModule, baseConfig({ modules: { spark: false } }));
  assert.equal(b.ran, false, 'and so is the module');

  const bot = fakeMessage('!rules', { author: { id: '9', username: 'bot', bot: true } });
  const c = await runCustomCommand(bot, baseConfig());
  assert.equal(c.ran, false, 'a bot never triggers one, or two bots could loop');

  const ordinary = fakeMessage('just chatting');
  const d = await runCustomCommand(ordinary, baseConfig());
  assert.equal(d.ran, false, 'normal chat is untouched');
  ok('the switch, the module, bots and ordinary chat are all respected');
}

{
  // A reply long enough to be rejected by Discord is truncated rather than thrown.
  const longCommands = [{ name: 'long', response: 'x'.repeat(4000), cooldownSeconds: 0 }];
  const message = fakeMessage('!long');
  const result = await runCustomCommand(message, baseConfig({ customCommands: longCommands }));

  assert.equal(result.ran, true);
  assert.equal(message._replies[0].length, 2000, 'the reply is capped at Discord\'s limit');
  ok('an over-long reply is truncated, not sent as a failed request');
}

console.log(`\n${passed} checks passed.`);
