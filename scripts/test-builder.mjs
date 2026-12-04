// The auto server builder: the plan, the icon, and applying the plan to a guild.
//
// The applier is exercised against a fake guild rather than awaited, because the
// things worth testing are the decisions around Discord, not Discord itself:
//   - is the plan shaped by size and purpose, not just the name?
//   - does a second run reuse instead of duplicating?
//   - is anything wired to a channel that failed to create?
//   - is the rules text one PRISM can actually read back?
//
// Run: node scripts/test-builder.mjs
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Store } from '../src/store.js';
import {
  buildBlueprint,
  guessPurpose,
  sizeTier,
  planAgainstGuild,
  planSize,
  blueprintRules,
} from '../src/services/builder.js';
import { applyBlueprint } from '../src/services/builderApply.js';
import { monogramLetters, hueForName, renderMonogramPng } from '../src/services/icon.js';
import { extractRules } from '../src/services/rules.js';

let passed = 0;
const ok = (label) => {
  passed += 1;
  console.log(`  ok  ${label}`);
};

async function freshStore() {
  const dir = mkdtempSync(path.join(tmpdir(), 'prism-build-'));
  const store = new Store(path.join(dir, 'prism.json'));
  await store.loadAsync();
  return store;
}

// ------------------------------------------------------------------ the plan
{
  const plan = buildBlueprint({
    name: 'Quiet Corner',
    description: 'A coding server for Lua scripts, with resources and paid help',
    members: 400,
  });

  assert.equal(plan.name, 'Quiet Corner');
  assert.equal(plan.purpose.key, 'coding', 'the description picks the purpose');

  const names = plan.categories.flatMap((category) => category.channels.map((channel) => channel.name));
  assert.ok(names.includes('dev-help'), 'a coding server gets a dev-help channel');
  assert.ok(names.includes('rules'), 'and every server gets rules');
  assert.ok(names.includes('general'), 'and a general channel');
  assert.ok(plan.voiceChannels.length > 0, 'and voice rooms');

  assert.ok(
    plan.roles.some((role) => role.key === 'moderator'),
    'moderator role exists',
  );
  assert.ok(
    plan.roles.some((role) => role.key === 'resources'),
    'a coding server gets a resources role, because its rules mention leaving for them',
  );
  assert.equal(plan.size.key, 'medium');
  ok('a described server becomes a plan with purpose-specific channels and the right roles');
}

{
  // Size is a real input: the same server, different populations.
  const small = buildBlueprint({ name: 'Tiny', description: 'a gaming server', members: 40 });
  const large = buildBlueprint({ name: 'Big', description: 'a gaming server', members: 20_000 });

  const smallNames = small.categories.flatMap((category) => category.channels.map((channel) => channel.name));
  const largeNames = large.categories.flatMap((category) => category.channels.map((channel) => channel.name));

  assert.ok(!smallNames.includes('suggestions'), 'a small server does not get the optional channels');
  assert.ok(largeNames.includes('suggestions'), 'a large one does');
  assert.ok(largeNames.includes('introductions'), 'and extra rooms at the top size');
  assert.ok(small.voiceChannels.length < large.voiceChannels.length, 'and fewer voice rooms');
  ok('scale changes the plan: small servers stay lean, large ones get more rooms');
}

{
  const plan = buildBlueprint({ name: 'Studio', description: 'beats and collabs', members: 900 });
  assert.equal(plan.purpose.key, 'music');
  assert.equal(
    plan.roles.some((role) => role.key === 'resources'),
    false,
    'a music server does not get a resources role it has no use for',
  );
  ok('a purpose without resources does not get a resources role');
}

{
  // A name alone must still produce a usable server rather than an error.
  const plan = buildBlueprint({ name: 'Bare' });
  assert.ok(plan.categories.length >= 3, 'the skeleton is still there');
  assert.ok(plan.roles.length >= 4);
  assert.equal(plan.purpose.key, 'community', 'and it falls back to a general community');
  ok('a name with no description still produces a complete server');
}

{
  assert.equal(sizeTier(0).key, 'small');
  assert.equal(sizeTier(249).key, 'small');
  assert.equal(sizeTier(250).key, 'medium');
  assert.equal(sizeTier(5000).key, 'large');
  assert.equal(sizeTier(NaN).key, 'small', 'junk input does not throw');
  ok('size tiers have sensible boundaries and survive junk input');
}

{
  assert.equal(guessPurpose('we sell commissions and client work').key, 'business');
  assert.equal(guessPurpose('python and javascript help').key, 'coding');
  assert.equal(guessPurpose('').key, 'community');
  ok('free text is matched to the closest purpose');
}

// ------------------------------------------------------------------ the rules
{
  const plan = buildBlueprint({
    name: 'Quiet Corner',
    description: 'a coding server with leaks and scripts',
    members: 400,
  });

  assert.ok(plan.resourceRoleName, 'a resources role was planned');
  assert.match(plan.rulesText, /leave the server for them/i, 'the rules state the leave rule');

  // The important check: the text written into #rules has to be readable by the
  // rules engine afterwards, or a freshly built server opens with nothing.
  const extracted = extractRules(plan.rulesText);
  const ids = extracted.detected.map((entry) => entry.id);
  assert.ok(ids.includes('no_rejoin_for_resources'), 'the leave rule is read back');
  assert.ok(ids.includes('no_nsfw'), 'the NSFW rule is read back');
  assert.ok(ids.includes('no_advertising'), 'the advertising rule is read back');
  assert.ok(ids.includes('no_spam'), 'the spam rule is read back');
  ok('the generated rules text is text PRISM can actually read back and enforce');
}

{
  const rules = blueprintRules({ name: 'No Resources', purpose: { key: 'gaming' }, hasResourceRole: false });
  assert.doesNotMatch(rules, /leave the server for them/i, 'no leave rule without a resources role');
  ok('the leave rule is only written when a resources role exists');
}

// ------------------------------------------------------------ existing objects
{
  const plan = buildBlueprint({ name: 'Quiet Corner', description: 'coding', members: 400 });
  const guild = {
    channels: {
      cache: new Map([
        ['1', { name: 'general' }],
        ['2', { name: 'COMMUNITY' }],
      ]),
    },
    roles: { cache: new Map([['3', { name: 'Moderator' }]]) },
  };

  const against = planAgainstGuild(plan, guild);
  assert.equal(against.existingRoles, 1, 'the existing Moderator is noticed, case-insensitively');
  assert.ok(against.newChannels > 0);
  assert.ok(
    against.channels.some((entry) => entry.name === 'general' && entry.exists),
    'the existing #general is marked as already there',
  );
  ok('the plan knows what already exists, so Build does not silently duplicate it');
}

{
  const plan = buildBlueprint({ name: 'Quiet Corner', description: 'coding', members: 400 });
  const size = planSize(plan);
  assert.ok(size.roles >= 4);
  assert.ok(size.channels >= 10);
  assert.ok(size.messages >= 2, 'rules and the ticket panel are posted messages');
  ok('the plan reports how much it will create');
}

// ---------------------------------------------------------------- the applier
/**
 * A fake guild that records what was created. Deliberately strict: creating a
 * duplicate name throws, the same way people notice a duplicate #general.
 */
function fakeGuild({ failRoles = [], failChannels = [] } = {}) {
  const channels = new Map();
  const roles = new Map([['everyone', { id: 'everyone', name: '@everyone', managed: false, position: 0 }]]);
  roles.find = (predicate) => [...roles.values()].find(predicate);
  let nextId = 100;
  const created = { roles: [], channels: [], messages: [], icons: [] };

  const guild = {
    id: '900',
    name: 'Fake',
    channels: {
      cache: channels,
      create: async (options) => {
        if (failChannels.includes(options.name)) throw new Error('Missing Permissions');
        if ([...channels.values()].some((channel) => channel.name === options.name)) {
          throw new Error(`duplicate channel ${options.name}`);
        }
        const channel = {
          id: String((nextId += 1)),
          name: options.name,
          type: options.type,
          isTextBased: () => options.type !== 4 && options.type !== 2,
          isVoiceBased: () => options.type === 2,
          send: async (payload) => {
            created.messages.push({ channel: options.name, payload });
            return { id: String((nextId += 1)) };
          },
        };
        channels.set(channel.id, channel);
        created.channels.push(options.name);
        return channel;
      },
    },
    roles: {
      cache: roles,
      create: async (options) => {
        if (failRoles.includes(options.name)) throw new Error('Missing Permissions');
        if ([...roles.values()].some((role) => role.name === options.name)) {
          throw new Error(`duplicate role ${options.name}`);
        }
        const role = { id: String((nextId += 1)), name: options.name };
        roles.set(role.id, role);
        created.roles.push(options.name);
        return role;
      },
    },
    members: {
      me: { permissions: { has: () => true } },
      fetchMe: async () => ({ permissions: { has: () => true } }),
    },
    setIcon: async (buffer) => {
      created.icons.push(buffer);
    },
  };
  return { guild, created };
}

{
  const store = await freshStore();
  const client = { store };
  const { guild, created } = fakeGuild();
  const plan = buildBlueprint({ name: 'Quiet Corner', description: 'coding server with scripts', members: 400 });

  const result = await applyBlueprint({ client, guild, plan, actor: { id: '42', tag: 'owner' } });

  assert.equal(result.ok, true, `every step succeeded: ${JSON.stringify(result.steps.filter((s) => !s.ok))}`);
  assert.ok(created.channels.includes('rules'), '#rules was created');
  assert.ok(created.channels.includes('general'), '#general was created');
  assert.ok(created.roles.includes('Moderator'), 'roles were created');
  assert.equal(new Set(created.channels).size, created.channels.length, 'nothing was created twice');

  const config = store.getGuild('900');
  assert.ok(config.rules.channelId, 'the rules channel was wired to the config');
  assert.ok(
    config.rules.detected.some((entry) => entry.id === 'no_rejoin_for_resources'),
    'and the leave rule was extracted from the text the builder wrote',
  );
  assert.equal(
    config.rules.confirmed.length,
    0,
    'but nothing is confirmed on the owner\'s behalf',
  );
  assert.ok(config.rules.leaveForResources.roleIds.length === 1, 'the resources role is named, so the rule can act once confirmed');
  assert.equal(config.rules.leaveForResources.enabled, false, 'and it is still off until the owner says so');

  assert.ok(config.welcome.channelId, 'welcome was wired');
  assert.ok(config.logs.channelId, 'logs were wired');
  assert.ok(config.tickets.categoryId, 'the ticket category was wired');
  assert.ok(config.tickets.staffRoleId, 'and the staff role');
  assert.ok(config.counting.channelId, 'the counting channel is wired, so the game actually runs');
  assert.ok(config.suggestions.channelId, 'and the suggestions channel');
  assert.equal(config.verification.enabled, false, 'verification stays off at 400 members');
  assert.equal(config.autorole.enabled, true, 'so the member role is granted on join instead of after verifying');
  assert.ok(config.autorole.roleIds.length, 'and it points at the member role');

  assert.equal(created.icons.length, 1, 'an icon was set');
  assert.ok(created.icons[0].length > 500, 'and it is a real PNG');
  ok('a full build creates channels and roles, posts the messages, and wires every feature to them');
}

{
  // The message people read has to be the rules text the engine will read back.
  const store = await freshStore();
  const client = { store };
  const { guild, created } = fakeGuild();
  const plan = buildBlueprint({ name: 'Rule Test', description: 'coding', members: 400 });

  await applyBlueprint({ client, guild, plan, actor: { id: '42', tag: 'owner' } });

  const rulesMessage = created.messages.find((message) => message.channel === 'rules');
  assert.ok(rulesMessage, 'a rules message was posted');
  const posted = rulesMessage.payload.embeds[0].description;
  assert.match(posted, /will be banned and cannot rejoin/i, 'and it contains the real rule text');

  const config = store.getGuild('900');
  assert.ok(config.rules.fingerprint, 'the fingerprint was stored, so an edit can be detected');
  ok('the text posted in #rules is the text stored for enforcement');
}

{
  // Running it again must not duplicate anything. People press Build twice.
  const store = await freshStore();
  const client = { store };
  const { guild, created } = fakeGuild();
  const plan = buildBlueprint({ name: 'Twice', description: 'gaming', members: 100 });

  await applyBlueprint({ client, guild, plan, actor: null });
  const firstCount = created.channels.length;

  const second = await applyBlueprint({ client, guild, plan, actor: null });
  assert.equal(second.ok, true, 'a second run does not fail, because nothing is duplicated');
  assert.equal(created.channels.length, firstCount, 'and no new channels appeared');
  assert.ok(second.reused > 0, 'the second run reports what it reused');
  ok('running Build twice reuses the existing server instead of making a second one');
}

{
  // A channel that cannot be created must not be wired to a feature.
  const store = await freshStore();
  const client = { store };
  const { guild } = fakeGuild({ failChannels: ['mod-log'] });
  const plan = buildBlueprint({ name: 'Broken', description: 'gaming', members: 100 });

  const result = await applyBlueprint({ client, guild, plan, actor: null });

  assert.equal(result.ok, false, 'the failure is reported');
  assert.ok(
    result.steps.some((step) => !step.ok && step.label.includes('mod-log')),
    'the step that failed is named',
  );

  const config = store.getGuild('900');
  assert.equal(config.logs.channelId, null, 'logs are not wired to a channel that does not exist');
  ok('a failed channel is reported and never wired into the config');
}

{
  // Losing Manage Roles cannot stop the channels, and it must be said plainly.
  const store = await freshStore();
  const client = { store };
  const { guild } = fakeGuild({ failRoles: ['Admin', 'Moderator', 'Staff', 'Member', 'Resources', 'Muted'] });
  const plan = buildBlueprint({ name: 'No Roles', description: 'coding', members: 100 });

  const result = await applyBlueprint({ client, guild, plan, actor: null });

  assert.equal(result.ok, false);
  assert.ok(
    result.steps.some((step) => !step.ok && /Admin/.test(step.label)),
    'the role failure is named',
  );

  const config = store.getGuild('900');
  assert.equal(config.tickets.staffRoleId, null, 'no staff role means no ticket staff role');
  assert.ok(config.rules.channelId, 'but the rules channel still exists and is wired');
  ok('a role failure does not silently fake the ids it would have used');
}

{
  // Members alone is not enough to build anything.
  const store = await freshStore();
  const plan = buildBlueprint({ name: 'No Permissions', description: 'gaming', members: 100 });
  const guild = {
    id: '901',
    channels: { cache: new Map(), create: async () => { throw new Error('should not be called'); } },
    roles: { cache: new Map(), create: async () => { throw new Error('should not be called'); } },
    members: { me: { permissions: { has: () => false } }, fetchMe: async () => ({ permissions: { has: () => false } }) },
  };

  const result = await applyBlueprint({ client: { store }, guild, plan, actor: null });
  assert.equal(result.ok, false);
  assert.match(result.steps[0].label, /Manage Channels/, 'the missing permission is named');
  ok('without Manage Channels the build stops with an explanation instead of half-doing it');
}

// ------------------------------------------------------------------- the icon
{
  assert.equal(monogramLetters('Quiet Corner'), 'QC', 'two words take one letter each');
  assert.equal(monogramLetters('Prism'), 'P', 'one word takes its first letter');
  assert.equal(monogramLetters('404'), '4', 'a numeric name is not blank');
  assert.equal(monogramLetters('   '), 'P', 'an empty name still produces something');
  ok('monogram letters are chosen sensibly for every shape of name');
}

{
  assert.equal(hueForName('Quiet Corner'), hueForName('quiet corner'), 'case does not change the colour');
  assert.notEqual(hueForName('Quiet Corner'), hueForName('Quiet Corners'), 'a different name gets a different colour');
  ok('the icon colour is stable per name so a rebuild does not change the brand');
}

{
  const png = renderMonogramPng({ name: 'Quiet Corner', size: 512 });
  assert.equal(png[0], 0x89, 'PNG signature');
  assert.equal(png.toString('ascii', 1, 4), 'PNG');
  assert.ok(png.length > 1000, 'and it is a complete image, not an empty file');

  const big = renderMonogramPng({ name: 'Quiet Corner', size: 1024 });
  const small = renderMonogramPng({ name: 'Quiet Corner', size: 64 });
  assert.ok(big.length > small.length, 'size changes the output');

  // Discord's limit is 10 MB for an icon; a malformed header would show up as a
  // rejected upload with a useless error.
  assert.ok(png.readUInt32BE(16) === 512, 'the IHDR records the width');
  assert.ok(png.readUInt32BE(20) === 512, 'and the height');
  ok('the icon is a valid PNG at every size, with the right header');
}

console.log(`\n${passed} checks passed.`);
