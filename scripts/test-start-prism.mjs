// `/start-prism` is the owner's one-button path to the local dashboard.
//
// Three things are easy to get wrong and are therefore pinned here:
//
//   1. it must be owner-only, because it hands out the address of a machine
//   2. it must point at a browser-openable address, never `0.0.0.0`
//   3. it must still answer when the bot is offline, which is the state the owner
//      is in when the commands were not appearing
//
// The site's `/dashboard.html` layout is checked in the same place: it broke once
// because its own `.steps` class collided with the marketing page's four-column
// grid, so the local classes are asserted to stay prefixed.
//
// Usage: node scripts/test-start-prism.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

process.env.OWNER_DISCORD_ID = '1052909930073567232';
process.env.DISCORD_TOKEN = 'x'.repeat(30);
process.env.CLIENT_ID = '123456789012345678';
process.env.DASHBOARD_BASE_URL = 'http://127.0.0.1:3000';

const { startCommands } = await import('../src/commands/start.js');
const { commands } = await import('../src/commands/index.js');
const { COMMAND_META } = await import('../src/commands/meta.js');

let checks = 0;
const ok = (label) => {
  checks += 1;
  console.log(`  ok  ${label}`);
};

const OWNER = '1052909930073567232';
const STRANGER = '111111111111111111';

// A stand-in interaction: enough for the command to reply and be inspected.
function interactionFor(userId, { ready = true } = {}) {
  const captured = { replies: [] };
  return {
    captured,
    user: { id: userId, tag: 'owner#0001' },
    client: { isReady: () => ready },
    async reply(payload) {
      captured.replies.push(payload);
      return payload;
    },
  };
}

const startPrism = startCommands.find((entry) => entry.data.name === 'start-prism');
assert.ok(startPrism, 'the command is exported');
assert.match(startPrism.data.description, /owner/i, 'its description says it is owner-only');
assert.ok(startPrism.data.description.length <= 100, 'the description fits Discord\'s limit');

// It is registered at all, and listed once.
const registered = commands.filter((entry) => entry.data.name === 'start-prism');
assert.equal(registered.length, 1, 'registered exactly once');
assert.ok(COMMAND_META['start-prism'], 'it has a command-list entry');
assert.ok(
  commandNames().includes('start-prism'),
  'the payload sent to Discord includes it',
);
function commandNames() {
  return commands.map((entry) => entry.data.toJSON().name);
}

// ---------------------------------------------------------------- owner only
{
  const interaction = interactionFor(STRANGER);
  await startPrism.execute(interaction);
  const reply = interaction.captured.replies[0];
  assert.ok(reply, 'a stranger is answered');
  assert.equal(reply.flags, 64, 'the refusal is ephemeral');
  assert.match(reply.content, /Only the bot owner/, 'and says so plainly');
  assert.match(reply.content, /\/prism/, 'and points managers at the right command');
  assert.equal(reply.embeds, undefined, 'no address is leaked');
  ok('a non-owner is refused and gets no address');
}

// ------------------------------------------------- the owner gets a real link
{
  const interaction = interactionFor(OWNER);
  await startPrism.execute(interaction);
  const reply = interaction.captured.replies[0];
  assert.ok(reply, 'the owner is answered');
  assert.equal(reply.flags, 64, 'the address is private to the owner');
  assert.equal(reply.embeds.length, 1, 'one embed');

  const buttons = reply.components[0].components.map((button) => button.data);
  const url = buttons[0].url;
  assert.equal(url, 'http://127.0.0.1:3000/dashboard.html', 'the link is the local dashboard entry');
  assert.equal(buttons.length, 1, 'no duplicate published button when the two addresses agree');
  assert.match(reply.embeds[0].data.description, /127\.0\.0\.1:3000/, 'the address is repeated in the text');
  assert.doesNotMatch(JSON.stringify(reply), /0\.0\.0\.0/, '0.0.0.0 is never handed to a browser');
  ok('the owner gets the local dashboard link, never a wildcard address');
}

// ---------------------------------------------- and it still answers offline
{
  const interaction = interactionFor(OWNER, { ready: false });
  await startPrism.execute(interaction);
  const reply = interaction.captured.replies[0];
  assert.ok(reply, 'the command answers while the bot is offline');
  assert.match(
    reply.embeds[0].data.description,
    /not connected to Discord/i,
    'it explains that the bot is offline',
  );
  assert.match(reply.embeds[0].data.description, /dashboard is still up/i, 'and that the dashboard is up anyway');
  assert.ok(reply.components[0].components[0].data.url, 'the link is still offered');
  ok('the command works with the bot offline');
}

// ------------------------------------------------- a published host adds a second link
{
  // `env` is read once at import, so a published deployment has to run in its own
  // process. It must offer the local address AND the public one, because an owner
  // running a hosted copy needs both: their own machine, and the address members use.
  const { spawnSync } = await import('node:child_process');
  const script = `
    process.env.DASHBOARD_BASE_URL = 'https://prism.example.com';
    process.env.DASHBOARD_PORT = '3000';
    process.env.DASHBOARD_HOST = '127.0.0.1';
    process.env.OWNER_DISCORD_ID = '1052909930073567232';
    const { startCommands } = await import('./src/commands/start.js');
    const cmd = startCommands[0];
    const replies = [];
    await cmd.execute({
      user: { id: '1052909930073567232' },
      client: { isReady: () => true },
      reply: async (payload) => replies.push(payload),
    });
    const buttons = replies[0].components[0].components.map((b) => b.data);
    console.log(JSON.stringify({
      urls: buttons.map((b) => b.url),
      labels: buttons.map((b) => b.label),
      description: replies[0].embeds[0].data.description,
    }));
  `;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: new URL('..', import.meta.url),
    encoding: 'utf8',
  });
  assert.equal(run.status, 0, `the published copy ran: ${run.stderr}`);
  const out = JSON.parse(run.stdout.trim().split('\n').pop());

  assert.deepEqual(out.labels, ['Open dashboard', 'Published dashboard'], 'both addresses are offered');
  assert.equal(out.urls[0], 'http://127.0.0.1:3000/dashboard.html', 'the local link stays local');
  assert.equal(out.urls[1], 'https://prism.example.com/dashboard.html', 'and the public link is the domain');
  assert.match(out.description, /https:\/\/prism\.example\.com/, 'the text names the published address');
  ok('a published copy offers the local and public dashboards separately');
}

// ------------------------------------------------------- the static site page
{
  const page = readFileSync(new URL('../site/dashboard.html', import.meta.url), 'utf8');
  assert.match(page, /class="dash-steps"/, 'the step list uses its own prefixed class');
  assert.match(page, /class="dash-note"/, 'the note uses its own prefixed class');
  assert.match(page, /class="dash-cta"/, 'the call to action uses its own prefixed class');
  assert.doesNotMatch(page, /class="steps"/, 'the marketing grid class is never reused');
  assert.doesNotMatch(page, /class="cta"/, 'nor the marketing cta class');
  assert.doesNotMatch(page, /class="note"/, 'nor the marketing note class');
  assert.doesNotMatch(page, /class="muted"/, 'nor the marketing muted class');
  assert.match(page, /\.dash-steps\{/, 'the page styles its own list');
  assert.match(page, /\.wrap\.close\{max-width:720px/, 'and keeps the narrow column it was designed for');
  // A bare `.dash-steps strong{display:block}` turned the inline "press **Request
  // activation**" into its own line, splitting the sentence. The block rule must
  // only reach the leading title.
  assert.match(page, /\.dash-steps li > strong:first-child\{/, 'only the leading title is a block');
  assert.doesNotMatch(page, /\.dash-steps strong\{/, 'a bare strong rule would break the sentence');
  ok('the site dashboard page cannot be squashed by the marketing stylesheet');
}

console.log(`\n${checks} checks passed.\n`);
