// The counting game and the suggestion list.
//
// Counting is a tiny state machine with a destructive side effect (it deletes
// messages), so the cases that matter are the refusals: same person twice, a wrong
// number, an edit that rewrites history, and chat that is not the game at all.
//
// Run: node scripts/test-community-games.mjs
import assert from 'node:assert/strict';
import { parseCount, checkCount, advance, handleCounting, handleCountingEdit } from '../src/services/counting.js';
import { isSuggestionMessage, scoreSuggestion, collectSuggestion } from '../src/services/suggestions.js';

let passed = 0;
const ok = (label) => {
  passed += 1;
  console.log(`  ok  ${label}`);
};

// ------------------------------------------------------------------ parsing
{
  assert.equal(parseCount('41'), 41);
  assert.equal(parseCount('  7  '), 7, 'whitespace is trimmed');
  assert.equal(parseCount('41.'), null, 'a full stop is not a count');
  assert.equal(parseCount('41 42'), null, 'two numbers is a chat message');
  assert.equal(parseCount('forty'), null);
  assert.equal(parseCount(''), null);
  assert.equal(parseCount(undefined), null);
  assert.equal(parseCount('99999999999999999999'), null, 'an unsafe integer is refused');
  ok('only a message that is exactly a number counts');
}

// ------------------------------------------------------------- the state machine
{
  const state = { current: 4, lastUserId: 'a', record: 10 };

  assert.deepEqual(checkCount({ state, userId: 'b', content: '5' }), { kind: 'next', value: 5 });
  assert.equal(checkCount({ state, userId: 'b', content: '6' }).kind, 'wrong', 'skipping ahead breaks it');
  assert.equal(checkCount({ state, userId: 'b', content: '4' }).kind, 'wrong', 'going back breaks it');
  assert.equal(checkCount({ state, userId: 'b', content: 'hello' }).kind, 'ignore', 'chat is ignored, not punished');
  ok('the next number advances, anything else is a break or ignored');
}

{
  const state = { current: 4, lastUserId: 'a', record: 10 };

  const repeat = checkCount({ state, userId: 'a', content: '5' });
  assert.equal(repeat.kind, 'repeat', 'the same person cannot count twice in a row');
  assert.equal(repeat.value, 5, 'and the value is still reported, so the notice can be specific');

  assert.equal(checkCount({ state, userId: 'b', content: '5' }).kind, 'next', 'a different person can');
  ok('one member cannot count alone');
}

{
  const state = { current: 9, lastUserId: 'a', record: 40 };
  const result = advance(state, { value: 10, userId: 'b' });
  assert.equal(state.current, 10);
  assert.equal(state.lastUserId, 'b');
  assert.equal(result.milestone, 10, 'ten is a milestone');

  advance(state, { value: 11, userId: 'a' });
  assert.equal(advance({ ...state }, { value: 11, userId: 'a' }).milestone, null, 'eleven is not');

  const hundred = advance(state, { value: 100, userId: 'a' });
  assert.equal(hundred.milestone, 100, 'every hundred is');

  const record = { current: 4, record: 50 };
  advance(record, { value: 5, userId: 'a' });
  assert.equal(record.record, 50, 'the record only moves when beaten');
  ok('milestones fire at ten and every hundred, and the record is kept');
}

// ---------------------------------------------------------------- side effects
function fakeCountingMessage(content, { channelId = 'count', userId = '1' } = {}) {
  const sent = [];
  const deleted = [];
  const reacted = [];
  return {
    content,
    channelId,
    author: { id: userId, bot: false, username: `user${userId}` },
    channel: {
      send: async (payload) => {
        sent.push(payload.content ?? payload.embeds?.[0]?.title ?? '');
        return { id: 'm' };
      },
    },
    delete: async () => deleted.push(content),
    react: async (emoji) => reacted.push(emoji),
    _sent: sent,
    _deleted: deleted,
    _reacted: reacted,
  };
}

function countingConfig(overrides = {}) {
  return {
    counting: { channelId: 'count', current: 4, lastUserId: 'someone', record: 9, onBreak: 'reset', ...overrides },
  };
}

{
  const config = countingConfig();
  const message = fakeCountingMessage('5', { userId: 'me' });
  const result = await handleCounting(message, config);

  assert.equal(result.handled, true);
  assert.equal(config.counting.current, 5, 'the count moved');
  assert.equal(message._deleted.length, 0, 'a correct number is not deleted');
  assert.deepEqual(message._reacted, ['✅'], 'and is acknowledged with a tick');
  ok('a correct count advances, is ticked, and stays put');
}

{
  const config = countingConfig();
  const message = fakeCountingMessage('9', { userId: 'me' });
  const result = await handleCounting(message, config);

  assert.equal(result.handled, true);
  assert.equal(result.kind, 'wrong');
  assert.equal(message._deleted.length, 1, 'the wrong number is deleted');
  assert.equal(config.counting.current, 0, 'and the count restarts');
  assert.match(message._sent[0], /next number was \*\*5\*\*/, 'the notice says what was expected');
  assert.match(message._sent[0], /goes back to \*\*1\*\*/, 'and what happens now');
  ok('a wrong number is deleted and the count restarts, with a clear notice');
}

{
  const config = countingConfig({ lastUserId: 'me' });
  const message = fakeCountingMessage('5', { userId: 'me' });
  const result = await handleCounting(message, config);

  assert.equal(result.kind, 'repeat');
  assert.equal(message._deleted.length, 1);
  assert.match(message._sent[0], /cannot count twice in a row/);
  ok('counting twice in a row is refused and explained');
}

{
  const config = countingConfig();
  const message = fakeCountingMessage('nice one', { userId: 'me' });
  const result = await handleCounting(message, config);

  assert.equal(result.handled, false, 'conversation in the counting channel is left alone');
  assert.equal(message._deleted.length, 0);
  ok('chat in the counting channel is not deleted');
}

{
  // Another channel must be completely untouched: the channel id is the switch.
  const config = countingConfig();
  const message = fakeCountingMessage('5', { channelId: 'general', userId: 'me' });
  const result = await handleCounting(message, config);
  assert.equal(result.handled, false);
  assert.equal(config.counting.current, 4, 'the count did not move from a different channel');
  ok('counting only runs in its own channel');
}

// ---------------------------------------------------------------------- edits
{
  const config = countingConfig({ current: 12, lastUserId: 'me' });
  const message = fakeCountingMessage('99', { userId: 'me' });
  const result = await handleCountingEdit(message, config);

  assert.equal(result.handled, true);
  assert.equal(message._deleted.length, 1, 'an edited wrong number is removed');
  assert.equal(config.counting.current, 0, 'and the count restarts');
  assert.match(message._sent[0], /edited/, 'the notice says it was an edit');
  ok('editing a counted message to a wrong number is caught');
}

{
  const config = countingConfig({ current: 12 });
  const message = fakeCountingMessage('12', { userId: 'me' });
  const result = await handleCountingEdit(message, config);
  assert.equal(result.handled, false, 'an edit that does not change the count is ignored');
  ok('an edit that leaves the count alone is not punished');
}

// --------------------------------------------------------------- suggestions
{
  const config = { suggestions: { channelId: 'ideas' } };
  assert.equal(isSuggestionMessage({ channelId: 'ideas', content: 'Add a movie night', author: { bot: false } }, config), true);
  assert.equal(isSuggestionMessage({ channelId: 'ideas', content: '+1', author: { bot: false } }, config), false, 'a vote is not an idea');
  assert.equal(isSuggestionMessage({ channelId: 'ideas', content: 'https://example.com', author: { bot: false } }, config), false, 'a bare link is not an idea');
  assert.equal(isSuggestionMessage({ channelId: 'general', content: 'Add a movie night', author: { bot: false } }, config), false, 'another channel is not the suggestion channel');
  assert.equal(isSuggestionMessage({ channelId: 'ideas', content: 'Add a movie night', author: { bot: true } }, config), false);
  ok('only a real idea in the configured channel becomes a suggestion');
}

{
  // The bot's own reactions are added when the suggestion is posted, so both
  // counts start at 1 and must not read as a vote.
  const message = {
    reactions: {
      cache: new Map([
        ['up', { emoji: { name: '👍' }, count: 1 }],
        ['down', { emoji: { name: '👎' }, count: 1 }],
      ]),
    },
  };

  const empty = scoreSuggestion(message);
  assert.deepEqual(empty, { up: 0, down: 0, score: 0 }, 'no votes reads as zero, not one');

  const voted = {
    reactions: {
      cache: new Map([
        ['up', { emoji: { name: '👍' }, count: 9 }],
        ['down', { emoji: { name: '👎' }, count: 3 }],
      ]),
    },
  };
  const score = scoreSuggestion(voted);
  assert.equal(score.up, 8);
  assert.equal(score.down, 2);
  assert.equal(score.score, 6, 'the score is up minus down');

  ok('the bot\'s own reactions are not counted as votes');
}

{
  const sent = [];
  const deleted = [];
  const reacted = [];
  const message = {
    channelId: 'ideas',
    content: 'Add a movie night on Fridays',
    author: { id: '5', username: 'sam', bot: false },
    createdTimestamp: Date.now(),
    attachments: { size: 0 },
    channel: {
      send: async (payload) => {
        sent.push(payload);
        return {
          id: 's1',
          react: async (emoji) => reacted.push(emoji),
        };
      },
    },
    delete: async () => deleted.push(true),
  };

  const result = await collectSuggestion(message, { suggestions: { channelId: 'ideas', upvote: '👍', downvote: '👎' } });

  assert.equal(result.collected, true);
  assert.equal(sent.length, 1, 'the idea was reposted as an embed');
  assert.equal(sent[0].embeds[0].data.description, 'Add a movie night on Fridays', 'with the original text');
  assert.equal(deleted.length, 1, 'and the original message is gone');
  assert.deepEqual(reacted, ['👍', '👎'], 'both vote buttons were added');
  assert.equal(result.messageId, 's1');
  ok('a suggestion is replaced by an embed with two reaction votes');
}

{
  // A failed repost must not delete the member's message, or their idea vanishes.
  const deleted = [];
  const message = {
    channelId: 'ideas',
    content: 'Something worth keeping',
    author: { id: '5', username: 'sam', bot: false },
    channel: { send: async () => { throw new Error('Missing Permissions'); } },
    delete: async () => deleted.push(true),
  };

  const result = await collectSuggestion(message, { suggestions: { channelId: 'ideas' } });
  assert.equal(result.collected, false);
  assert.equal(deleted.length, 0, 'the original is kept when reposting fails');
  ok('a failed repost never deletes the member\'s message');
}

console.log(`\n${passed} checks passed.`);
