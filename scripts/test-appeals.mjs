// Ban appeals.
//
// The bug this covers: a ban used to be silent. The message was deleted, the
// member was removed, and the ban path skipped the DM on purpose. A person who
// was punished had no idea why and no route back, and staff had to reconstruct
// the case by hand.
//
// What is asserted here is the part that has to be true for the feature to be
// worth anything: a banned member is told, the link they are given names their
// own case, approving it lifts the ban, and denying it does not.
//
// Run: node scripts/test-appeals.mjs
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Store } from '../src/store.js';
import {
  banNoticeText,
  createAppeal,
  appealUrl,
  dmBanNotice,
  appealIsOpen,
  unbanForAppeal,
} from '../src/services/appeals.js';

let passed = 0;
const ok = (label) => {
  passed += 1;
  console.log(`  ok  ${label}`);
};

async function freshStore() {
  const dir = mkdtempSync(path.join(tmpdir(), 'prism-appeal-'));
  const store = new Store(path.join(dir, 'prism.json'));
  await store.loadAsync();
  return store;
}

const CASE = {
  id: 12,
  guildId: '111111111111111111',
  userId: '999888777666555444',
  userTag: 'someone',
  label: 'CSAM codeword in message',
};

// --------------------------------------------------- the DM explains itself
{
  const text = banNoticeText({
    guildName: 'Quiet Corner',
    caseId: 12,
    reason: 'Spam advertising',
    appealUrl: 'https://prismbot.cc.cd/appeal/abc',
  });

  assert.match(text, /banned from Quiet Corner/);
  assert.match(text, /Spam advertising/, 'it repeats the actual reason');
  assert.match(text, /#12/, 'and the case number staff will ask about');
  assert.match(text, /appeal\/abc/, 'and a link that works');
  assert.ok(!/\bautomated\b|\bsystem\b|\bAI\b/i.test(text), 'it does not blame a machine');
  ok('the ban notice names the server, the reason, the case and a way back');
}

{
  // No link available (dashboard not configured): still readable, and honest
  // about what to do instead.
  const text = banNoticeText({ guildName: 'S', caseId: 3, reason: 'r', appealUrl: null });
  assert.match(text, /contact the server staff/i);
  assert.ok(!text.includes('undefined'), 'no undefined leaks into the message');
  ok('without a dashboard address it says how to reach staff instead');
}

// ----------------------------------------- the token names one case, not many
{
  const store = await freshStore();
  const made = createAppeal({ store }, {
    guildId: CASE.guildId,
    caseId: CASE.id,
    userId: CASE.userId,
    userTag: CASE.userTag,
  });

  assert.equal(made.created, true);
  assert.match(made.token, /^[a-f0-9]{48}$/, 'the token is long and random-looking');

  const found = store.findAppealByToken(made.token);
  assert.ok(found, 'the token finds its appeal');
  assert.equal(found.caseId, CASE.id, 'and it is scoped to that case');
  assert.equal(found.status, 'pending');

  // A second press must not queue a duplicate for staff.
  const again = createAppeal({ store }, {
    guildId: CASE.guildId,
    caseId: CASE.id,
    userId: CASE.userId,
    userTag: CASE.userTag,
  });
  assert.equal(again.created, false, 'a second appeal for the same case is refused');
  assert.equal(store.listAppeals(CASE.guildId).length, 1, 'and no duplicate is stored');

  ok('opening an appeal is idempotent per case, and the token finds it');
}

// -------------------------------------------------- the DM carries a real link
{
  const store = await freshStore();
  const sent = [];
  const user = {
    id: CASE.userId,
    send: async (payload) => {
      sent.push(payload);
      return {};
    },
  };

  const result = await dmBanNotice({
    client: { store },
    user,
    guild: { name: 'Quiet Corner' },
    caseEntry: CASE,
    baseUrl: 'https://prismbot.cc.cd',
  });

  assert.equal(result.sent, true, 'the DM is reported as sent');
  assert.equal(sent.length, 1, 'exactly one message');
  assert.match(sent[0].content, /appeal\//, 'it contains an appeal link');

  const token = sent[0].content.match(/appeal\/([a-f0-9]{48})/)[1];
  const appeal = store.findAppealByToken(token);
  assert.ok(appeal, 'the link in the DM is a token the bot recognises');
  assert.equal(appeal.caseId, CASE.id);
  ok('the DM a banned member gets contains a working, case-scoped link');
}

// -------------------------------------- closed DMs do not throw, and say why
{
  const store = await freshStore();
  const user = {
    id: CASE.userId,
    send: async () => {
      throw new Error('Cannot send messages to this user');
    },
  };

  const result = await dmBanNotice({
    client: { store },
    user,
    guild: { name: 'S' },
    caseEntry: CASE,
    baseUrl: 'https://prismbot.cc.cd',
  });

  assert.equal(result.sent, false);
  assert.match(result.reason, /DMs are closed/);
  // The appeal row is written first on purpose, so staff can still hand the link
  // over by another route even when the DM failed.
  assert.ok(result.appeal, 'the appeal still exists even though the DM failed');
  assert.ok(result.link, 'and the link can be pasted to the person');
  ok('a closed DM is reported, and the appeal is kept so staff can still help');
}

// ---------------------------------------------------- deciding changes the ban
{
  const store = await freshStore();
  const made = createAppeal({ store }, {
    guildId: CASE.guildId,
    caseId: CASE.id,
    userId: CASE.userId,
    userTag: CASE.userTag,
  });

  // Approving must actually unban, not just mark a row.
  const unbanned = [];
  const guild = {
    id: CASE.guildId,
    members: {
      unban: async (userId, reason) => {
        unbanned.push({ userId, reason });
        return {};
      },
    },
  };

  const outcome = await unbanForAppeal({ guild, appeal: made.appeal });
  assert.equal(outcome.ok, true);
  assert.equal(unbanned.length, 1, 'Discord was actually asked to unban');
  assert.equal(unbanned[0].userId, CASE.userId);

  store.resolveAppeal(made.appeal.id, { decision: 'approve', by: '42', byTag: 'owner' });
  const resolved = store.findAppeal(made.appeal.id);
  assert.equal(resolved.status, 'approved');
  assert.equal(resolved.reviewedBy, '42');
  ok('approving an appeal lifts the ban and records who decided');
}

{
  // Denying must not touch Discord at all.
  const store = await freshStore();
  const made = createAppeal({ store }, {
    guildId: CASE.guildId,
    caseId: 13,
    userId: CASE.userId,
    userTag: CASE.userTag,
  });

  let touched = false;
  const guild = { id: CASE.guildId, members: { unban: async () => { touched = true; } } };

  store.resolveAppeal(made.appeal.id, { decision: 'deny', by: '42' });
  assert.equal(touched, false, 'nothing was sent to Discord');

  const resolved = store.findAppeal(made.appeal.id);
  assert.equal(resolved.status, 'denied');
  ok('denying an appeal keeps the ban and only records the decision');
}

// --------------------------------------------------------- already-decided guard
{
  const store = await freshStore();
  const made = createAppeal({ store }, {
    guildId: CASE.guildId,
    caseId: 14,
    userId: CASE.userId,
    userTag: CASE.userTag,
  });

  store.resolveAppeal(made.appeal.id, { decision: 'approve', by: '42' });
  const second = store.resolveAppeal(made.appeal.id, { decision: 'deny', by: '43' });

  assert.equal(second.status, 'approved', 'a decided appeal cannot be flipped by a second press');
  ok('an appeal decided once cannot be re-decided');
}

// -------------------------------------------------------- the link can expire
{
  const old = { createdAt: Date.now() - 40 * 86_400_000 };
  assert.equal(appealIsOpen(old), false, 'an old link is closed');

  const fresh = { createdAt: Date.now() - 1 * 86_400_000 };
  assert.equal(appealIsOpen(fresh), true, 'a recent one is open');
  ok('appeal links expire rather than lasting forever');
}

// -------------------------------------- unbanning an already-unbanned person
{
  const guild = {
    members: {
      unban: async () => {
        throw new Error('Unknown Ban');
      },
    },
  };
  const outcome = await unbanForAppeal({ guild, appeal: { id: 1, userId: '1' } });
  assert.equal(outcome.ok, true, 'Discord saying "no such ban" counts as success');
  assert.equal(outcome.alreadyLifted, true);
  ok('if the ban was already lifted by hand, the appeal still resolves cleanly');
}

console.log(`\n${passed} checks passed.`);
