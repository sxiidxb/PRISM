// Level roles: what a member should hold at a given level.
//
// The subtle part is not granting. It is deciding what to take away: a level 30
// member who holds Bronze (10) and Silver (20) should end up with Silver only,
// not all three, and not nothing. Getting that backwards silently strips
// someone's role, which is the kind of bug that loses a member.
//
// Run: node scripts/test-levels.mjs
import assert from 'node:assert/strict';
import { levelRoleChanges, applyLevelRoles, levelFor, xpForLevel } from '../src/services/levels.js';

let passed = 0;
const ok = (label) => {
  passed += 1;
  console.log(`  ok  ${label}`);
};

const ladder = [
  { level: 20, roleId: 'silver' },
  { level: 10, roleId: 'bronze' },
  { level: 30, roleId: 'gold' },
];

// --------------------------------------------------------------- the ladder
{
  const below = levelRoleChanges(ladder, 4, []);
  assert.deepEqual(below, { grant: [], revoke: [] }, 'below the first rung, nothing happens');

  const first = levelRoleChanges(ladder, 10, []);
  assert.deepEqual(first, { grant: ['bronze'], revoke: [] }, 'hitting level 10 grants bronze');

  const climbed = levelRoleChanges(ladder, 22, ['bronze']);
  assert.deepEqual(climbed, { grant: ['silver'], revoke: ['bronze'] }, 'level 22 moves to silver and drops bronze');

  const jumped = levelRoleChanges(ladder, 40, ['bronze', 'silver']);
  assert.deepEqual(jumped, { grant: ['gold'], revoke: ['bronze', 'silver'] }, 'a jump to 40 lands on gold with the rest removed');

  const settled = levelRoleChanges(ladder, 31, ['gold']);
  assert.deepEqual(settled, { grant: [], revoke: [] }, 'already correct means no API calls');

  ok('the highest earned role wins, and the lower rungs are removed');
}

{
  // A long-standing member can hold roles the ladder no longer mentions. Those
  // are not ours to touch.
  const changes = levelRoleChanges(ladder, 25, ['bronze', 'artists', 'staff']);
  assert.deepEqual(changes.grant, ['silver']);
  assert.deepEqual(changes.revoke, ['bronze'], 'only ladder roles are revoked');
  assert.equal(changes.revoke.includes('artists'), false, 'an unrelated role is never removed');
  assert.equal(changes.revoke.includes('staff'), false, 'and never a staff role');
  ok('roles outside the ladder are never revoked');
}

{
  assert.deepEqual(levelRoleChanges([], 100, ['bronze']), { grant: [], revoke: [] }, 'no ladder, no changes');
  assert.deepEqual(levelRoleChanges(null, 10, []), { grant: [], revoke: [] }, 'junk input does not throw');
  assert.deepEqual(
    levelRoleChanges([{ level: 'x', roleId: 'a' }, { level: 10 }], 20, []),
    { grant: [], revoke: [] },
    'malformed entries are ignored rather than added as NaN',
  );
  ok('a missing or malformed ladder is inert');
}

{
  // Two rungs at the same level: the list is sorted, so the last one written wins
  // rather than depending on object insertion order.
  const tied = levelRoleChanges(
    [
      { level: 10, roleId: 'a' },
      { level: 10, roleId: 'b' },
    ],
    10,
    [],
  );
  assert.equal(tied.grant.length, 1, 'only one role is granted at a given level');
  ok('a duplicated level grants one role, not both');
}

// ------------------------------------------------------------ xp arithmetic
{
  assert.equal(xpForLevel(0), 0);
  assert.equal(xpForLevel(10), 5000);
  assert.equal(levelFor(0), 0);
  assert.equal(levelFor(4999), 9, 'just under the level 10 threshold');
  assert.equal(levelFor(5000), 10, 'exactly on it');
  assert.equal(levelFor(-5), 0, 'negative xp is not a crash');
  ok('xp and level maths round-trip at the boundaries');
}

// ------------------------------------------------------------- applying them
{
  const added = [];
  const removed = [];
  const member = {
    roles: {
      cache: new Map([['bronze', { id: 'bronze' }]]),
      add: async (roleId) => added.push(roleId),
      remove: async (roleId) => removed.push(roleId),
    },
  };

  const result = await applyLevelRoles(member, { levels: { roles: ladder } }, 20);

  assert.deepEqual(result.grant, ['silver']);
  assert.deepEqual(result.revoke, ['bronze']);
  assert.deepEqual(added, ['silver']);
  assert.deepEqual(removed, ['bronze']);
  ok('applying the ladder adds the new role and removes the old one');
}

{
  // A role above the bot cannot be managed. The level-up must still be a
  // success; only the role is reported as failed.
  const member = {
    roles: {
      cache: new Map(),
      add: async () => {
        throw new Error('Missing Permissions');
      },
      remove: async () => {},
    },
  };

  const result = await applyLevelRoles(member, { levels: { roles: ladder } }, 30);
  assert.deepEqual(result.grant, ['gold'], 'the intent is still reported');
  assert.equal(result.errors.length, 1, 'and the failure is reported, not swallowed');
  assert.match(result.errors[0].message, /Missing Permissions/);
  ok('a role the bot cannot manage is reported without breaking the level-up');
}

{
  const member = { roles: { cache: new Map(), add: async () => {}, remove: async () => {} } };
  const result = await applyLevelRoles(member, { levels: { roles: [] } }, 50);
  assert.deepEqual(result, { grant: [], revoke: [], errors: [] }, 'no ladder configured is a no-op');
  ok('a server with no level roles does nothing on level-up');
}

console.log(`\n${passed} checks passed.`);
