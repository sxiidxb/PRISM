// The owner panel: activating a server by id or by name.
//
// The owner asked for "enter the server id or server name and it gets activated".
// The risk in that is a typo switching on the wrong community, so resolution is
// exact-match only and a lookup is shown for confirmation before anything changes.
//
// Run: node scripts/test-admin-panel.mjs
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Store } from '../src/store.js';
import { licenseState } from '../src/licensing.js';
import { resolveGuildTarget, adminGuildRows, adminPage } from '../src/dashboard/admin.js';

let passed = 0;
const ok = (label) => {
  passed += 1;
  console.log(`  ok  ${label}`);
};

/** A client-shaped object with just what the admin panel reads. */
function fakeClient(guilds = [], { token = 'stub' } = {}) {
  const cache = new Map(guilds.map((guild) => [guild.id, guild]));
  return {
    token,
    guilds: { cache, fetch: async (id) => cache.get(id) ?? null },
  };
}

const QUIET = { id: '1420000000000000001', name: 'Quiet Corner', memberCount: 42 };
const OTHER = { id: '1420000000000000002', name: 'Quiet Corner Lounge', memberCount: 8 };
const THIRD = { id: '1420000000000000003', name: 'Loud Room', memberCount: 5 };

// ------------------------------------------------------------ an id is accepted
{
  const client = fakeClient([QUIET]);
  const target = await resolveGuildTarget({ query: QUIET.id, client });

  assert.equal(target.id, QUIET.id, 'the id is used as typed');
  assert.equal(target.name, 'Quiet Corner', 'and the real name comes along for the confirmation');
  assert.equal(target.error, undefined);
  ok('a server id is resolved and its name filled in');
}

// ------------------------------------------- an id the bot is not in is still valid
{
  const client = fakeClient([QUIET]);
  const target = await resolveGuildTarget({ query: '1420000000000000999', client });

  assert.equal(target.id, '1420000000000000999', 'a valid id is accepted without the bot being there');
  // Discord is stubbed to fail here, so the name is unknown rather than invented.
  assert.equal(target.name, null, 'the name is not guessed');
  assert.match(target.note ?? '', /activated in advance/i, 'and the owner is told it is a pre-approval');
  ok('an id for a server the bot is not in is accepted, and says so');
}

// --------------------------------------------------- an exact name is unambiguous
{
  const client = fakeClient([QUIET, OTHER, THIRD]);
  const target = await resolveGuildTarget({ query: 'quiet corner', client });

  // "quiet corner" is an exact match for QUIET even though OTHER contains it, so
  // the exact hit wins rather than reporting ambiguity.
  assert.equal(target.id, QUIET.id, 'the exact name wins over the longer one that contains it');
  ok('an exact name beats a longer name that merely contains it');
}

// --------------------------------------------- an ambiguous partial asks for the id
{
  const client = fakeClient([QUIET, OTHER, THIRD]);
  const target = await resolveGuildTarget({ query: 'quiet', client });

  assert.equal(target.id, null, 'nothing is chosen');
  assert.match(target.error, /2 servers match/i, 'the count is stated');
  assert.equal(target.candidates.length, 2, 'both are listed');
  assert.ok(target.candidates.some((entry) => entry.id === QUIET.id));
  ok('a partial name matching several servers refuses and lists them');
}

// ---------------------------------------------------- a name nobody has is refused
{
  const client = fakeClient([QUIET]);
  const target = await resolveGuildTarget({ query: 'Some Other Server', client });

  assert.equal(target.id, null, 'nothing is activated');
  assert.match(target.error, /no server/i);
  assert.match(target.error, /id/i, 'the owner is told to use the id instead');
  ok('an unknown name is refused with the way forward');
}

// -------------------------------------------------------------- empty input
{
  const client = fakeClient([QUIET]);
  const target = await resolveGuildTarget({ query: '   ', client });
  assert.equal(target.id, null);
  assert.match(target.error, /type a server/i);
  ok('an empty query is refused rather than matching everything');
}

// --------------------------------------------------- rows list the bot's servers
{
  const dir = mkdtempSync(path.join(tmpdir(), 'prism-admin-'));
  const store = new Store(path.join(dir, 'prism.json'));
  await store.loadAsync();

  store.getGuild(QUIET.id);
  const { activateGuild } = await import('../src/licensing.js');
  activateGuild(store, QUIET.id, { actorId: '1', days: 0 });

  const rows = adminGuildRows(fakeClient([QUIET, OTHER]), store);
  assert.equal(rows.length, 2, 'both servers are listed');
  assert.equal(rows[0].memberCount, 42, 'the largest is first');
  assert.equal(rows[0].license.active, true, 'the activated one shows as active');
  assert.equal(rows[1].license.active, false, 'the other shows as inactive');
  ok('the panel lists every server with its real licence state, largest first');
}

// ------------------------------------- a server switched on before it is invited
{
  const dir = mkdtempSync(path.join(tmpdir(), 'prism-admin4-'));
  const store = new Store(path.join(dir, 'prism.json'));
  await store.loadAsync();

  // Activated by id while the bot was not in it yet: the row must still appear so
  // the owner can see the pre-approval they just made, not have it vanish.
  const { activateGuild } = await import('../src/licensing.js');
  activateGuild(store, '1420000000000000077', { actorId: '1', days: 30 });

  const rows = adminGuildRows(fakeClient([QUIET]), store);
  const pre = rows.find((entry) => entry.id === '1420000000000000077');

  assert.ok(pre, 'the pre-approved server is listed');
  assert.equal(pre.inServer, false, 'and marked as not joined');
  assert.equal(pre.name, null, 'with no name, because Discord has not given one');
  assert.equal(pre.license.active, true, 'but the activation is real');
  assert.equal(rows[0].id, QUIET.id, 'servers the bot is actually in sort first');
  ok('a pre-approved server stays visible before the bot is invited');
}

// ------------------------------------------------------- the page renders safely
{
  const dir = mkdtempSync(path.join(tmpdir(), 'prism-admin2-'));
  const store = new Store(path.join(dir, 'prism.json'));
  await store.loadAsync();

  // A hostile server name must be escaped, since it is echoed into a table.
  const hostile = { id: '1420000000000000004', name: '<img src=x onerror=alert(1)>', memberCount: 1 };
  const html = adminPage({
    user: { username: 'owner' },
    guilds: adminGuildRows(fakeClient([hostile]), store),
    requests: [
      { id: 7, guildId: hostile.id, guildName: 'X', userTag: 'someone', note: 'hi', createdAt: Date.now() },
    ],
    audit: [],
    flash: null,
    target: null,
    stats: { uptime: '2h 5m' },
  });

  assert.ok(!html.includes('<img src=x onerror=alert(1)>'), 'a hostile name is escaped');
  assert.ok(html.includes('&lt;img'), 'it appears escaped instead');
  assert.ok(html.includes('Activate a server'), 'the activate-by-id form is on the page');
  assert.ok(html.includes('name="q"'), 'the form posts a query field');
  assert.ok(html.includes('2h 5m'), 'uptime is shown');
  ok('the panel renders the activation form and escapes hostile input');
}

// ---------------------------------------- the confirmation shows the found server
{
  const dir = mkdtempSync(path.join(tmpdir(), 'prism-admin3-'));
  const store = new Store(path.join(dir, 'prism.json'));
  await store.loadAsync();

  const html = adminPage({
    user: { username: 'owner' },
    guilds: [],
    requests: [],
    audit: [],
    flash: null,
    target: { id: QUIET.id, name: 'Quiet Corner', source: 'name', activated: false },
  });

  assert.ok(html.includes('Quiet Corner'), 'the found name is shown');
  assert.ok(html.includes(`/admin/guild/${QUIET.id}/activate`), 'and a button to confirm it');
  ok('a successful lookup asks for confirmation before switching anything on');
}

console.log(`\n${passed} checks passed.`);
