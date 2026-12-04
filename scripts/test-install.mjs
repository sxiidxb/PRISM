// The install notice and the two defaults that make a self-hosted copy usable:
//
//   - "Prism bot is installed" is posted once, on a real join, in a channel the
//     bot can actually write to - and never on a restart
//   - the owner id has a working default, so activation does not silently need
//     configuration that nobody provided
//   - a local dashboard builds a browser-reachable OAuth redirect even when the
//     socket is bound to 0.0.0.0
//
// Run: node scripts/test-install.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pickNoticeChannel, installedPayload, postInstalledNotice } from '../src/services/installedNotice.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

let passed = 0;
const ok = (label) => {
  passed += 1;
  console.log(`  ok  ${label}`);
};

function channel(name, { writable = true, id = null, system = false } = {}) {
  return {
    id: id ?? `id-${name}`,
    name,
    system,
    isTextBased: () => true,
    isThread: () => false,
    permissionsFor: () => ({
      has: (flag) => writable || flag === undefined,
    }),
    sent: [],
  };
}

function fakeGuild({ channels, systemChannel = null, name = 'Quiet Corner', memberCount = 12 } = {}) {
  const list = channels ?? [];
  return {
    id: '900',
    name,
    memberCount,
    systemChannel,
    channels: {
      cache: new Map(list.map((entry) => [entry.id, entry])),
    },
    members: { me: {} },
  };
}

// ------------------------------------------------------- the wording is honest
{
  const payload = installedPayload({ guildName: 'Quiet Corner', dashboardUrl: 'http://127.0.0.1:3000', memberCount: 12 });
  assert.match(payload.content, /Prism bot is installed/, 'the message says exactly what the owner was told it would');
  assert.match(payload.content, /Quiet Corner/, 'and names the server');
  assert.match(payload.content, /12 members/, 'and the member count it can already see');
  assert.match(payload.content, /\/prism-help/, 'and points at the help command');
  assert.match(payload.content, /\/prism-build/, 'and the builder');
  assert.match(payload.content, /http:\/\/127\.0\.0\.1:3000/, 'and the dashboard when there is one');
  assert.deepEqual(payload.allowedMentions, { parse: [] }, 'nothing in it can ping a role or @everyone');

  const bare = installedPayload({ guildName: 'No Dashboard' });
  assert.equal(/Dashboard:/.test(bare.content), false, 'without a dashboard URL, the line is left out rather than left broken');
  assert.equal(/members already/.test(bare.content), false, 'and an unknown member count is not invented');
  ok('the install message is plain, accurate, and cannot ping anyone');
}

// --------------------------------------------------------- where it gets posted
{
  const system = channel('system');
  const general = channel('general');
  const chosen = pickNoticeChannel(fakeGuild({ channels: [general, system], systemChannel: system }));
  assert.equal(chosen.name, 'system', 'Discord\'s own system channel wins when the bot can write there');

  const noSystem = pickNoticeChannel(fakeGuild({ channels: [channel('random', { id: 'a' }), general] }));
  assert.equal(noSystem.name, 'general', 'otherwise a familiar channel is preferred over whatever is first');

  const unwritable = pickNoticeChannel(
    fakeGuild({ channels: [channel('general', { writable: false }), channel('staff', { id: 'b' })] }),
  );
  assert.equal(unwritable.name, 'staff', 'a channel the bot cannot write to is skipped, not chosen and failed');

  const nowhere = pickNoticeChannel(fakeGuild({ channels: [channel('general', { writable: false })] }));
  assert.equal(nowhere, null, 'with nothing writable the answer is null, not a bad guess');
  ok('the notice goes to a channel it can actually post in, and says so when there is none');
}

// ------------------------------------------------------------ posting it for real
{
  const general = channel('general');
  general.send = async (payload) => {
    general.sent.push(payload);
    return { id: 'msg-1' };
  };

  const report = await postInstalledNotice({ guild: fakeGuild({ channels: [general] }), dashboardUrl: null });
  assert.equal(report.posted, true);
  assert.equal(report.channelName, 'general');
  assert.equal(report.messageId, 'msg-1', 'the message id comes back, so a caller could edit it later');
  assert.equal(general.sent.length, 1, 'exactly one message');
  assert.match(general.sent[0].content, /Prism bot is installed/);
  ok('a real join posts one message and reports where it went');
}

{
  // A refused send is reported, not thrown: a welcome message must never stop the
  // server from being set up.
  const general = channel('general');
  general.send = async () => {
    throw new Error('Missing Access');
  };
  const report = await postInstalledNotice({ guild: fakeGuild({ channels: [general] }) });
  assert.equal(report.posted, false);
  assert.match(report.reason, /Missing Access/, 'the reason is kept for the log');
  ok('a refused notice is reported as a failure instead of crashing the join');
}

{
  const report = await postInstalledNotice({ guild: fakeGuild({ channels: [] }) });
  assert.equal(report.posted, false);
  assert.match(report.reason, /No channel/);
  ok('with nowhere to post, the reason says so instead of failing silently');
}

// ------------------------------------------------- owner default and local base
{
  // Config is read at import time, so a clean child process is the only honest
  // way to test the defaults.
  const script = `
    const { env } = await import('./src/config.js');
    console.log(JSON.stringify({
      ownerId: env.ownerId,
      base: env.dashboardBaseUrl,
      local: env.dashboardLocal,
    }));
  `;

  const withEmptyEnv = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      OWNER_DISCORD_ID: '',
      DASHBOARD_BASE_URL: '',
      DASHBOARD_HOST: '0.0.0.0',
      DASHBOARD_PORT: '3123',
    },
  });
  assert.equal(withEmptyEnv.status, 0, withEmptyEnv.stderr);
  const parsed = JSON.parse(withEmptyEnv.stdout.trim());
  assert.equal(parsed.ownerId, '1052909930073567232', 'the owner defaults to the operator, so activation is never impossible');
  assert.equal(parsed.base, 'http://127.0.0.1:3123', 'binding 0.0.0.0 still yields an address a browser can open');
  assert.equal(parsed.local, true, 'and the dashboard knows it is local');
  ok('an unset owner and a wide bind still produce a usable, local dashboard');

  const withOverride = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      OWNER_DISCORD_ID: '424242424242424242',
      DASHBOARD_BASE_URL: 'https://prism.example',
      DASHBOARD_HOST: '0.0.0.0',
      DASHBOARD_PORT: '3123',
    },
  });
  const overridden = JSON.parse(withOverride.stdout.trim());
  assert.equal(overridden.ownerId, '424242424242424242', 'a buyer\'s own id takes over, so the copy is theirs');
  assert.equal(overridden.base, 'https://prism.example', 'and a configured public address is used as given');
  assert.equal(overridden.local, false, 'which is not treated as local');
  ok('OWNER_DISCORD_ID and DASHBOARD_BASE_URL still override every default');
}

{
  // On a real join the member cache is often empty, so the bot's own member object
  // has to be fetched once or every channel looks unwritable.
  const general = channel('general');
  general.send = async (payload) => {
    general.sent.push(payload);
    return { id: 'msg-2' };
  };
  const guild = fakeGuild({ channels: [general], memberCount: 5 });
  guild.members = {
    me: null,
    fetchMe: async () => ({ id: '999', permissions: { has: () => true } }),
  };

  const report = await postInstalledNotice({ guild });
  assert.equal(report.posted, true, 'the notice still goes out when the cache is cold');
  assert.equal(general.sent.length, 1);
  ok('a cold member cache is fetched instead of silently skipping the notice');
}

console.log(`\n${passed} checks passed.`);
