// Reading a server's rules, and the one rule the owner named: leaving for the
// resources means a ban and no way back.
//
// The hard part is not detection. It is not overclaiming: a prose rules channel
// contains far more than a bot can enforce, and a tool that says "I follow all
// your rules" is lying. These checks are mostly about what the extractor refuses
// to claim, and about the gate doing nothing until a human names the roles.
//
// Run: node scripts/test-rules.mjs
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Store } from '../src/store.js';
import {
  extractRules,
  splitRulesText,
  findResourceRoles,
  guessRulesChannel,
  rulesFingerprint,
  rulesChanged,
  applyRules,
} from '../src/services/rules.js';
import { resourceRoleHeld, rejoinRuleReady, applyLeaveForResources, shouldRefuseRejoin } from '../src/services/rejoin.js';

let passed = 0;
const ok = (label) => {
  passed += 1;
  console.log(`  ok  ${label}`);
};

async function freshStore() {
  const dir = mkdtempSync(path.join(tmpdir(), 'prism-rules-'));
  const store = new Store(path.join(dir, 'prism.json'));
  await store.loadAsync();
  return store;
}

// --------------------------------------------------------- sentence splitting
{
  const text = `1. Be respectful to everyone.
2. No advertising or DM soliciting.
- If you leave the server for the resources you will be banned and cannot rejoin.

> No NSFW content.`;

  const lines = splitRulesText(text);
  assert.equal(lines.length, 4, `four rule lines, got ${JSON.stringify(lines)}`);
  assert.equal(lines[0], 'Be respectful to everyone.', 'bullets and numbers are stripped');
  assert.ok(lines[2].startsWith('If you leave'), 'the long sentence is kept intact');
  ok('numbered rules, bullets and quotes are split into single rules');
}

// ------------------------------------------------- the rule the owner asked for
{
  const text =
    'Rule 4: If you leave the server for the resources you will be banned and cannot rejoin.';
  const { detected } = extractRules(text);

  const rule = detected.find((entry) => entry.id === 'no_rejoin_for_resources');
  assert.ok(rule, 'the leave-for-resources rule is detected');
  assert.ok(rule.confident, 'and it is confident, because the consequence is in the same sentence');
  assert.ok(rule.quote.includes('leave the server for the resources'), 'the quote is the rule itself');
  assert.equal(rule.confirmed, false, 'nothing is confirmed just by reading');
  ok('"leave for the resources -> ban, no rejoin" is recognised with its exact wording');
}

{
  // The two halves must be in the same rule. A channel that says "no advertising"
  // in one rule and "you may be banned" in another is not this rule.
  const text = `1. Taking resources is fine.
2. You may be banned for breaking any rule.`;
  const { detected } = extractRules(text);
  assert.equal(
    detected.some((entry) => entry.id === 'no_rejoin_for_resources'),
    false,
    'a rule about resources with no leaving clause is not this rule',
  );
  ok('loose mentions are not combined into a rule that was never written');
}

// ------------------------------------------------------------- other intents
{
  const text = `1. No NSFW or explicit content.
2. No advertising, selling or DM soliciting.
3. No spam or mass mentions.
4. Be respectful, no harassment or hate speech.`;

  const { detected } = extractRules(text);
  const ids = detected.map((entry) => entry.id);

  assert.ok(ids.includes('no_nsfw'), 'NSFW rule found');
  assert.ok(ids.includes('no_advertising'), 'advertising rule found');
  assert.ok(ids.includes('no_spam'), 'spam rule found');
  assert.ok(ids.includes('no_drama_or_harassment'), 'harassment rule found');

  const harassment = detected.find((entry) => entry.id === 'no_drama_or_harassment');
  assert.equal(harassment.manualOnly, true, 'tone rules are marked as staff-only, not automatic');
  ok('common rules map to intents, and tone rules are honestly marked manual');
}

// ---------------------------------------------------- the honest "unread" list
{
  const text = `1. No NSFW.
2. Have fun and make friends.
3. Our events happen every Friday at 8pm.`;
  const { unread, detected } = extractRules(text);

  assert.ok(detected.some((entry) => entry.id === 'no_nsfw'));
  const quoted = unread.map((entry) => entry.quote).join(' ');
  assert.ok(quoted.includes('events happen every Friday'), 'a rule PRISM cannot enforce is reported, not dropped');
  ok('rules that cannot be enforced are listed for the owner instead of being pretended');
}

// ---------------------------------------------------------- empty and nonsense
{
  assert.deepEqual(extractRules('').detected, []);
  assert.deepEqual(extractRules('   \n\n  ').detected, []);
  assert.equal(rulesFingerprint(''), null);
  ok('an empty rules channel detects nothing and does not throw');
}

// ------------------------------------------------------------ the fingerprint
{
  const a = rulesFingerprint('No spam. No ads.');
  const b = rulesFingerprint('no spam.   no ads.');
  const c = rulesFingerprint('No spam. No ads. Be nice.');

  assert.equal(a, b, 'whitespace and case do not count as an edit');
  assert.notEqual(a, c, 'added text does');
  assert.equal(rulesChanged({ rules: { fingerprint: a } }, 'No spam. No ads.'), false);
  assert.equal(rulesChanged({ rules: { fingerprint: a } }, 'No spam. No ads. Be nice.'), true);
  ok('an edited rules channel is noticed, but reformatting it is not');
}

// ------------------------------------------------------- finding the roles
{
  const guild = {
    id: '1',
    roles: {
      cache: new Map(
        [
          { id: '10', name: 'Resources', managed: false },
          { id: '11', name: 'Leaked Scripts', managed: false },
          { id: '12', name: 'Moderator', managed: false },
          { id: '13', name: 'Bot Role', managed: true },
          { id: '14', name: 'Premium Access', managed: false },
          { id: '15', name: 'Member', managed: false },
        ].map((role) => [role.id, role]),
      ),
    },
  };

  const found = findResourceRoles(guild).map((role) => role.name);
  assert.deepEqual(found.sort(), ['Leaked Scripts', 'Premium Access', 'Resources'], 'only the resources-shaped roles');
  assert.equal(found.includes('Moderator'), false, 'a staff role is not a resources role');
  assert.equal(found.includes('Bot Role'), false, 'a managed role is never one');
  ok('resources roles are found by name, and staff or bot roles are not swept in');
}

// ------------------------------------------------------ guessing the channel
{
  const make = (names) => ({
    channels: {
      cache: new Map(
        names.map((name, index) => [
          String(index),
          { id: String(index), name, isTextBased: () => true, isVoiceBased: () => false },
        ]),
      ),
    },
  });

  assert.equal(guessRulesChannel(make(['general', 'rules', 'memes'])).channel?.name, 'rules');
  assert.equal(guessRulesChannel(make(['general', 'announcements'])).channel, null);
  assert.equal(
    guessRulesChannel(make(['general', 'server-rules'])).confidence,
    'medium',
    'a variant name is a medium guess, not a certainty',
  );
  ok('the rules channel is found by name, and guessed only weakly when it has to guess');
}

// ------------------------------------------------- the gate does nothing early
{
  const store = await freshStore();
  const config = store.getGuild('111');
  assert.equal(rejoinRuleReady(config), false, 'off by default');

  config.rules.leaveForResources.enabled = true;
  assert.equal(rejoinRuleReady(config), false, 'still off before the rules were ever read');

  // A toggle and a role are not a rule. The server has to actually say it.
  config.rules.leaveForResources.roleIds = ['10'];
  assert.equal(
    rejoinRuleReady(config),
    false,
    'naming a role is not enough: the server has to have a leave-for-resources rule',
  );

  config.rules.detected = [{ id: 'no_nsfw', title: 'x' }];
  assert.equal(rejoinRuleReady(config), false, 'an unrelated rule does not unlock it');

  config.rules.detected = [{ id: 'no_rejoin_for_resources', title: 'x' }];
  assert.equal(rejoinRuleReady(config), true, 'ready once the server rules contain the line and a role is named');

  config.rules.leaveForResources.roleIds = [];
  assert.equal(rejoinRuleReady(config), false, 'and still off with no roles, because it would ban nobody');

  // The confirmation list counts too: an owner who confirms the line is proof of
  // the same thing, even if `detected` was later cleared.
  config.rules.detected = [];
  config.rules.confirmed = [{ id: 'no_rejoin_for_resources', title: 'x', confirmed: true }];
  config.rules.leaveForResources.roleIds = ['10'];
  assert.equal(rejoinRuleReady(config), true, 'a confirmed rule counts as the rule being present');

  ok('the leave rule cannot act without the rule in the rules channel and a named role');
}

// ----------------------------------------------------- it only bans role holders
{
  const store = await freshStore();
  const config = store.getGuild('111');
  config.rules.leaveForResources.enabled = true;
  config.rules.leaveForResources.roleIds = ['10'];
  // The rule has to be in the server's own rules, not just switched on.
  config.rules.detected = [{ id: 'no_rejoin_for_resources', title: 'x' }];

  const memberWithRole = {
    roles: { cache: new Map([['10', { id: '10', name: 'Resources' }]]) },
    user: { id: '5', tag: 'them', send: async () => ({}) },
    id: '5',
  };
  const memberWithoutRole = {
    roles: { cache: new Map([['12', { id: '12', name: 'Member' }]]) },
    user: { id: '6', tag: 'other', send: async () => ({}) },
    id: '6',
  };

  assert.ok(resourceRoleHeld(memberWithRole, ['10']), 'a holder is caught');
  assert.equal(resourceRoleHeld(memberWithoutRole, ['10']), null, 'a normal member is not');
  assert.equal(resourceRoleHeld(memberWithRole, []), null, 'an empty rule catches nobody');
  ok('only members holding a named resources role are caught');
}

// ------------------------------------------------- full action: ban + notice
{
  const store = await freshStore();
  const config = store.getGuild('111');
  config.rules.leaveForResources.enabled = true;
  config.rules.leaveForResources.roleIds = ['10'];
  config.rules.leaveForResources.notice =
    'You left {server} holding {role}. That is a ban here; use the link below if it is wrong.';
  config.rules.detected = [{ id: 'no_rejoin_for_resources', title: 'x' }];

  const dms = [];
  const bans = [];
  const guild = {
    id: '111',
    name: 'Quiet Corner',
    bans: {
      create: async (userId, options) => {
        bans.push({ userId, options });
        return {};
      },
    },
    channels: { cache: new Map() },
  };

  const member = {
    id: '5',
    user: {
      id: '5',
      tag: 'them',
      send: async (payload) => {
        dms.push(payload.content);
        return {};
      },
    },
    roles: { cache: new Map([['10', { id: '10', name: 'Resources' }]]) },
  };

  const client = { store, users: { fetch: async () => null } };
  const result = await applyLeaveForResources({ client, guild, member, config });

  assert.equal(result.acted, true, 'the rule acted');
  assert.equal(result.banned, true, 'the ban was applied');
  assert.equal(bans.length, 1, 'exactly one ban call');
  assert.equal(bans[0].userId, '5');
  assert.match(bans[0].options.reason, /case #\d+/, 'the ban reason carries the case number');

  assert.equal(dms.length, 1, 'the person was told');
  assert.match(dms[0], /Quiet Corner/, 'the notice names the server');
  assert.match(dms[0], /Resources/, 'and the role');
  assert.match(dms[0], /http/, 'and offers the appeal link');

  const stored = store.getCase('111', result.caseId);
  assert.ok(stored, 'a case was written');
  assert.equal(stored.type, 'rule', 'as a rule case, not an automod case');
  assert.equal(stored.ruleId, 'leave_for_resources');
  assert.equal(stored.dmSent, true);
  assert.ok(stored.appealId, 'an appeal was created');

  const appeal = store.findAppeal(stored.appealId);
  assert.equal(appeal.userId, '5', 'the appeal belongs to the person who left');
  assert.equal(appeal.caseId, result.caseId, 'and to this case');
  ok('a member who leaves holding resources is banned, told why, and given an appeal');
}

// -------------------------------------- a refused ban is reported, not hidden
{
  const store = await freshStore();
  const config = store.getGuild('111');
  config.rules.leaveForResources.enabled = true;
  config.rules.leaveForResources.roleIds = ['10'];
  config.rules.detected = [{ id: 'no_rejoin_for_resources', title: 'x' }];

  const guild = {
    id: '111',
    name: 'S',
    bans: {
      create: async () => {
        throw new Error('Missing Permissions');
      },
    },
    channels: { cache: new Map() },
  };
  const member = {
    id: '5',
    user: { id: '5', tag: 'them', send: async () => ({}) },
    roles: { cache: new Map([['10', { id: '10', name: 'Resources' }]]) },
  };

  const result = await applyLeaveForResources({ client: { store }, guild, member, config });

  assert.equal(result.acted, true, 'the attempt happened');
  assert.equal(result.banned, false, 'but the bot knows it did not take');
  assert.match(result.error, /Missing Permissions/);

  const stored = store.getCase('111', result.caseId);
  assert.equal(stored.action, 'none', 'the case does not claim a ban that did not happen');
  assert.match(stored.label, /ban failed/i, 'and the label says so');
  ok('a refused ban is recorded as a failure, never as a success');
}

// ------------------------------------------------------- rejoin is refused
{
  const store = await freshStore();
  const config = store.getGuild('111');
  config.rules.leaveForResources.enabled = true;

  store.addCase({
    id: 77,
    guildId: '111',
    userId: '5',
    type: 'rule',
    ruleId: 'leave_for_resources',
    action: 'ban',
    label: 'Left for resources',
    createdAt: Date.now(),
  });

  const hit = shouldRefuseRejoin(config, '5', store, '111');
  assert.ok(hit, 'a recorded leave-for-resources ban blocks a rejoin');
  assert.equal(hit.id, 77);

  assert.equal(shouldRefuseRejoin(config, '999', store, '111'), null, 'an unrelated account is not blocked');
  assert.equal(shouldRefuseRejoin({ ...config, rules: { ...config.rules, leaveForResources: { enabled: false } } }, '5', store, '111'), null, 'and nothing happens with the rule off');
  ok('a recorded leave-for-resources case blocks a rejoin, and only for that account');
}

// ------------------------------------------------ applying confirmed rules only
{
  const store = await freshStore();
  const config = store.getGuild('111');
  const beforeActions = JSON.stringify(config.actions);

  const text = `1. No NSFW or explicit content.
2. No spam or mass mentions.
3. If you leave the server for the resources you will be banned and cannot rejoin.`;

  const rules = applyRules(store, '111', {
    text,
    channelId: '222',
    confirmedIds: ['no_nsfw', 'no_rejoin_for_resources'],
    leaveForResources: { enabled: true, roleIds: ['10'] },
  });

  assert.equal(rules.confirmed.length, 2, 'only the ticked rules are confirmed');
  assert.ok(rules.detected.some((entry) => entry.id === 'no_spam'), 'the unticked one is still recorded');
  assert.equal(
    rules.confirmed.some((entry) => entry.id === 'no_spam'),
    false,
    'but it is not enforced',
  );
  assert.equal(rules.leaveForResources.enabled, true, 'the leave rule was switched on by the owner');
  assert.deepEqual(rules.leaveForResources.roleIds, ['10']);
  assert.equal(JSON.stringify(store.getGuild('111').actions), beforeActions, 'confirming rules never changes penalties');
  ok('only confirmed rules are stored as enforced, and penalties are untouched');
}

console.log(`\n${passed} checks passed.`);
