// Asking for activation from inside Discord.
//
// This exists because the dashboard can be unreachable (a custom domain not yet
// pointed at the bot), and a manager with no way to ask reads as a dead bot. The
// button has to work with no web server at all, and has to file the same request
// the dashboard form does, so the owner's queue is the same either way.
//
// Run: node scripts/test-activation-request.mjs
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Store } from '../src/store.js';
import { pendingRequestFor } from '../src/licensing.js';
import { handleActivationRequest } from '../src/handlers/activationRequest.js';

let passed = 0;
const ok = (label) => {
  passed += 1;
  console.log(`  ok  ${label}`);
};

async function freshStore() {
  const dir = mkdtempSync(path.join(tmpdir(), 'prism-req-'));
  const store = new Store(path.join(dir, 'prism.json'));
  await store.loadAsync();
  return store;
}

/** A button interaction good enough for the handler, plus whatever it replied. */
function makeInteraction({ guildId = '111111111111111111', canManage = true, userTag = 'sarah#0001' } = {}) {
  const replies = [];
  return {
    guildId,
    channel: { name: 'general' },
    user: { id: '999888777666555444', tag: userTag },
    memberPermissions: { has: (name) => (name === 'ManageGuild' ? canManage : false) },
    replies,
    async reply(payload) {
      replies.push(payload);
      return payload;
    },
  };
}

// ------------------------------------------------- a manager asks and it is filed
{
  const store = await freshStore();
  const interaction = makeInteraction();

  await handleActivationRequest(interaction, { store });

  assert.equal(interaction.replies.length, 1, 'it replies exactly once');
  const reply = interaction.replies[0];
  assert.match(reply.embeds[0].data.description, /waiting for the PRISM owner/i, 'the person is told it was sent');

  // With no OWNER_DISCORD_ID in this test environment the owner cannot be DM'd,
  // and the reply must say so rather than claim a notification that never went
  // out. Claiming otherwise makes a stuck request look handled.
  assert.match(
    reply.embeds[0].data.description,
    /not messaged directly/i,
    'it admits the owner was not messaged when there is no owner to message',
  );

  const pending = pendingRequestFor(store, '111111111111111111');
  assert.ok(pending, 'the request is stored, not just acknowledged');
  assert.equal(pending.status, 'pending', 'and it is pending');
  assert.equal(pending.userId, '999888777666555444', 'it names who asked');
  assert.match(pending.note, /from Discord/, 'the note says where it came from');
  ok('a request from Discord is filed and acknowledged');
}

// ------------------------------------------------ asking twice does not duplicate
{
  const store = await freshStore();
  const first = makeInteraction();
  await handleActivationRequest(first, { store });

  const second = makeInteraction({ userTag: 'other#0002' });
  await handleActivationRequest(second, { store });

  const pending = store.data.requests.filter((entry) => entry.status === 'pending');
  assert.equal(pending.length, 1, 'only one pending request exists');
  assert.match(second.replies[0].content, /already has a request/i, 'the second person is told it already exists');
  assert.match(second.replies[0].content, /sarah#0001/, 'and who sent the first one');
  ok('a second ask points at the existing request instead of filing another');
}

// --------------------------------------------------- a non-manager is still heard
{
  const store = await freshStore();
  const interaction = makeInteraction({ canManage: false });

  await handleActivationRequest(interaction, { store });

  const pending = pendingRequestFor(store, '111111111111111111');
  assert.ok(pending, 'the request is still recorded');
  const fields = interaction.replies[0].embeds[0].data.fields ?? [];
  assert.ok(
    fields.some((field) => /manager/i.test(field.value)),
    'a non-manager is told a manager may need to confirm',
  );
  ok('a member who is not a manager can still ask, with a clear note');
}

// ------------------------------------------- the owner is actually told, when reachable
{
  const store = await freshStore();
  const interaction = makeInteraction();
  const dms = [];

  // notifyOwnerOfRequest takes ownerId as an injected value, so this exercises
  // the real send path without depending on environment set at import time.
  const client = {
    store,
    users: { fetch: async (id) => ({ id, send: async (text) => { dms.push({ id, text }); return {}; } }) },
  };

  await handleActivationRequest(interaction, client, { ownerId: '4242', dashboardBaseUrl: 'https://prism.example' });

  assert.equal(dms.length, 1, 'one DM went out');
  assert.equal(dms[0].id, '4242');
  assert.match(interaction.replies[0].embeds[0].data.description, /have been messaged/i, 'the manager is told it landed');
  ok('with an owner configured the DM is sent and the manager is told so');
}

// ------------------------------------------- no guild: it says where to press it
{
  const store = await freshStore();
  const interaction = makeInteraction({ guildId: null });

  await handleActivationRequest(interaction, { store });

  assert.equal(interaction.replies.length, 1);
  assert.match(interaction.replies[0].content, /inside a server/i);
  assert.equal(store.data.requests.length, 0, 'nothing is filed from a DM');
  ok('used outside a server it explains itself instead of misfiling');
}

// ------------------------------------------- the button is handled before the gate
{
  // Reading the handler order from source is brittle, but the ordering is the
  // whole bug: if the activation gate runs first it re-shows the same message
  // and the request is never recorded.
  const { readFileSync } = await import('node:fs');
  const source = readFileSync(new URL('../src/handlers/interactionCreate.js', import.meta.url), 'utf8');

  const requestAt = source.indexOf("customId === 'prism:request-activation'");
  const gateAt = source.indexOf('if (!owner && interaction.guildId)');

  assert.ok(requestAt > -1, 'the button is handled somewhere');
  assert.ok(gateAt > -1, 'the activation gate exists');
  assert.ok(requestAt < gateAt, 'the button is handled before the gate that shows it');
  ok('the request button is handled before the activation gate, so it cannot be swallowed');
}

console.log(`\n${passed} checks passed.`);
