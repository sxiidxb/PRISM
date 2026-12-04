// The giveaway wheel, and the rule the owner asked for: the host spins first,
// then decides whether anyone is told.
//
// The thing worth testing is not "is the random number random". It is that the
// result is *hidden until the host says so*, that it survives a restart between
// the two, and that a bystander cannot reveal or re-decide it.
//
// Run: node scripts/test-wheel.mjs
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Store } from '../src/store.js';
import { drawWheel, spinWheel, newSeed, wheelSegments, pointerAngle } from '../src/services/wheel.js';

let passed = 0;
const ok = (label) => {
  passed += 1;
  console.log(`  ok  ${label}`);
};

const ENTRIES = Array.from({ length: 7 }, (_, i) => `${1000000000000000000n + BigInt(i)}`);

// --------------------------------------------------- the draw is reproducible
{
  const seed = 'abc123';
  const first = drawWheel(ENTRIES, seed);
  const second = drawWheel(ENTRIES, seed);

  assert.equal(first.winnerId, second.winnerId, 'the same seed picks the same person');
  assert.equal(first.winnerIndex, second.winnerIndex);
  assert.ok(ENTRIES.includes(first.winnerId), 'the winner is one of the entrants');
  ok('a stored seed reproduces the draw, so it can be shown again later');
}

// ------------------------------------------- different seeds do move the pick
{
  const winners = new Set();
  for (let i = 0; i < 40; i += 1) winners.add(spinWheel(ENTRIES, newSeed()).winnerId);
  assert.ok(winners.size > 1, '40 different seeds do not all pick the same person');
  ok('the draw actually varies with the seed');
}

// ------------------------------------------------ no entries is not a crash
{
  const result = drawWheel([], 'seed');
  assert.equal(result.winnerId, null, 'an empty wheel has no winner');
  assert.equal(result.segments.length, 0);
  assert.equal(pointerAngle(0, -1), 0, 'the pointer has a defined resting place');
  ok('an empty giveaway draws nothing instead of throwing');
}

// -------------------------------------------- one entrant always that entrant
{
  const single = drawWheel(['123'], 'anything');
  assert.equal(single.winnerId, '123');
  assert.equal(single.winnerIndex, 0);
  ok('a single entrant wins, whatever the seed');
}

// ------------------------------------------------- the winner is always in range
{
  for (let i = 0; i < 200; i += 1) {
    const draw = drawWheel(ENTRIES, newSeed());
    assert.ok(draw.winnerIndex >= 0 && draw.winnerIndex < ENTRIES.length, 'index stays in range');
    assert.equal(ENTRIES[draw.winnerIndex], draw.winnerId);
  }
  ok('the index never falls outside the entrant list');
}

// ----------------------------------------- the wheel does not lie about its size
{
  const small = wheelSegments(ENTRIES, 2);
  assert.equal(small.segments.length, ENTRIES.length, 'up to the cap, one slice per person');
  assert.equal(small.pooled, false);

  const many = Array.from({ length: 250 }, (_, i) => `u${i}`);
  const big = wheelSegments(many, 128);
  assert.ok(big.segments.length <= 12, 'a large wheel is drawn with at most 12 slices');
  assert.equal(big.pooled, true, 'and says it is pooled rather than pretending');
  assert.equal(big.segments.filter((segment) => segment.winner).length, 1, 'exactly one winning slice');
  assert.equal(
    big.segments.find((segment) => segment.winner).userId,
    many[128],
    'the winning slice carries the real winner',
  );
  ok('a large giveaway is drawn pooled, with the winner still exact');
}

// ------------------------------------------------ multi-winner giveaways
{
  const { spinWheelMulti } = await import('../src/services/wheel.js');

  // The command offers up to 20 winners. Drawing one and announcing twenty
  // would be a lie, so the draw has to return exactly that many distinct people
  // when there are enough entrants.
  const many = Array.from({ length: 30 }, (_, i) => `u${i}`);
  const five = spinWheelMulti(many, 'seed-multi', 5);
  assert.equal(five.winnerIds.length, 5, 'five winners were drawn');
  assert.equal(new Set(five.winnerIds).size, 5, 'and they are all different people');
  assert.equal(new Set(five.indices).size, 5, 'with five different slices');

  // Same seed, same winners - so a replay after a restart is the same draw.
  const again = spinWheelMulti(many, 'seed-multi', 5);
  assert.deepEqual(again.winnerIds, five.winnerIds, 'the multi-draw is reproducible');

  // Asking for more winners than entrants returns everyone, once.
  const two = spinWheelMulti(['a', 'b'], 'seed-small', 20);
  assert.equal(two.winnerIds.length, 2, 'it cannot invent extra winners');
  assert.deepEqual([...two.winnerIds].sort(), ['a', 'b']);

  // One winner still behaves exactly like the single draw.
  const single = spinWheelMulti(many, 'seed-one', 1);
  assert.equal(single.winnerIds.length, 1);
  ok('a giveaway with several prizes draws that many distinct winners');
}

// ------------------------------------------- "hidden" means the name is absent
{
  const draw = drawWheel(ENTRIES, 'seed-hidden');
  const { wheelPayload } = await import('../src/services/wheel.js');

  const hidden = wheelPayload({ giveaway: { prize: 'Nitro' }, draw, revealed: false });
  const text = JSON.stringify(hidden);
  assert.ok(!text.includes(draw.winnerId), 'the hidden payload does not contain the winner id');
  assert.match(hidden.body, /not announced/i, 'and says so plainly');

  const shown = wheelPayload({ giveaway: { prize: 'Nitro' }, draw, revealed: true });
  assert.ok(shown.body.includes(draw.winnerId), 'the revealed payload names the winner');
  ok('the hidden state leaks no name, not even as a placeholder');
}

// ---------------------------------- the two states survive a reload from disk
{
  const dir = mkdtempSync(path.join(tmpdir(), 'prism-wheel-'));
  const store = new Store(path.join(dir, 'prism.json'));
  await store.loadAsync();

  const giveaway = store.addGiveaway({
    guildId: '111',
    channelId: '222',
    messageId: '333',
    prize: 'Steam key',
    endsAt: Date.now() - 1,
    winners: 1,
    hostId: '444',
  });

  const seed = newSeed();
  const draw = drawWheel(ENTRIES, seed);
  store.updateGiveaway(giveaway.id, {
    status: 'ended',
    endedAt: Date.now(),
    winnerIds: [draw.winnerId],
    wheel: { state: 'drawn', seed, winnerId: draw.winnerId, winnerIndex: draw.winnerIndex },
  });
  await store.flush();

  // Reload from the file the way a restart would.
  const reloaded = await new Store(path.join(dir, 'prism.json')).loadAsync();
  const found = reloaded.findGiveaway(giveaway.id);

  assert.ok(found, 'the giveaway is still there after a reload');
  assert.equal(found.wheel.state, 'drawn', 'and still waiting for the host');
  assert.equal(found.wheel.winnerId, draw.winnerId, 'with the same winner');
  assert.equal(
    drawWheel(ENTRIES, found.wheel.seed).winnerId,
    draw.winnerId,
    'and the seed still reproduces it, so no second draw is needed',
  );
  ok('a restart between "drawn" and "announced" keeps the same winner');
}

console.log(`\n${passed} checks passed.`);
