// Telling the owner about an activation request.
//
// The request already went into a panel. This is about whether anyone finds out
// without opening that panel, and about the manager being told the truth: if the
// owner was not reached, saying "the owner has been told" is worse than saying
// nothing at all.
//
// Run: node scripts/test-owner-notify.mjs
import assert from 'node:assert/strict';
import { activationNoticeText, notifyOwnerOfRequest } from '../src/services/ownerNotify.js';

let passed = 0;
const ok = (label) => {
  passed += 1;
  console.log(`  ok  ${label}`);
};

const REQUEST = {
  id: 7,
  guildId: '1420000000000000001',
  userId: '99',
  userTag: 'mira',
  note: 'We get raided on Fridays.',
  createdAt: Date.now(),
};

/** A client whose users.fetch resolves to a user with a recording send(). */
function fakeClient({ sendImpl } = {}) {
  const sent = [];
  return {
    sent,
    users: {
      fetch: async (id) => ({
        id,
        send: async (text) => {
          sent.push({ id, text });
          if (sendImpl) await sendImpl(text);
        },
      }),
    },
  };
}

// --------------------------------------------------------- the message text
{
  const text = activationNoticeText({
    request: REQUEST,
    guildName: 'Quiet Corner',
    guildId: '1420000000000000001',
    adminUrl: 'https://prismbot.cc.cd/admin',
  });

  assert.match(text, /Activation request #7/, 'it names the request');
  assert.match(text, /Quiet Corner/, 'and the server');
  assert.match(text, /mira/, 'and who asked');
  assert.match(text, /1420000000000000001/, 'and the exact id, which is what the owner pastes');
  assert.match(text, /We get raided on Fridays/, 'the note is carried across');
  assert.match(text, /https:\/\/prismbot\.cc\.cd\/admin/, 'and a link to the panel');
  ok('the notice carries the id, the person, the note and a way in');
}

{
  // No name (a server the bot has since left) and no note: still readable.
  const text = activationNoticeText({ request: { ...REQUEST, note: '' }, guildId: '1420000000000000002' });
  assert.match(text, /a server/, 'an unnamed server still reads as a sentence');
  assert.match(text, /1420000000000000002/);
  assert.ok(!text.includes('>'), 'an empty note does not leave a stray quote block');
  ok('a notice without a name or note stays clean');
}

// -------------------------------------------------------- the DM is actually sent
{
  const client = fakeClient();
  const result = await notifyOwnerOfRequest(client, {
    request: REQUEST,
    guildId: '1420000000000000001',
    guildName: 'Quiet Corner',
    ownerId: '42',
  });

  assert.equal(result.sent, true, 'it reports success');
  assert.equal(client.sent.length, 1, 'exactly one message');
  assert.equal(client.sent[0].id, '42', 'sent to the configured owner');
  assert.match(client.sent[0].text, /Quiet Corner/);
  ok('the owner receives one DM naming the server');
}

// ------------------------------------------------- closed DMs are not an error
{
  const client = fakeClient({
    sendImpl: async () => {
      throw new Error('Cannot send messages to this user');
    },
  });

  const result = await notifyOwnerOfRequest(client, { request: REQUEST, guildId: '1420000000000000001', ownerId: '42' });
  assert.equal(result.sent, false, 'a closed DM is reported as not sent');
  assert.match(result.reason, /DMs closed/, 'and explained in terms a person understands');
  ok('closed DMs are handled, not thrown');
}

// ------------------------------------------------------ an unexpected failure
{
  const client = {
    users: {
      fetch: async () => {
        throw new Error('Unknown User');
      },
    },
  };

  const result = await notifyOwnerOfRequest(client, { request: REQUEST, guildId: '1420000000000000001', ownerId: '42' });
  assert.equal(result.sent, false);
  assert.ok(result.reason, 'a reason is always returned');
  ok('a failed lookup is contained rather than thrown');
}

// --------------------------------------------------- no owner configured at all
{
  const client = fakeClient();
  const result = await notifyOwnerOfRequest(client, { request: REQUEST, guildId: '1420000000000000001', ownerId: '' });

  assert.equal(result.sent, false, 'nothing is attempted');
  assert.match(result.reason, /OWNER_DISCORD_ID/);
  assert.equal(client.sent.length, 0, 'and no message is sent');
  ok('with no owner set, it says so instead of failing silently');
}

console.log(`\n${passed} checks passed.`);
