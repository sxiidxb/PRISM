// check-deploy: does the configured address actually work for a deploy?
//
// The value of this script is that it is the only place that states, in one
// screen, the four configuration causes of "the bot is offline". So the test is
// about the classification, not the formatting: a missing token must be a
// failure, a local base URL must be a warning with a reason, and a correct
// public https setup must be clean apart from the things that are only risky.
//
// Run: node scripts/test-check-deploy.mjs
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

let passed = 0;
const ok = (label) => {
  passed += 1;
  console.log(`  ok  ${label}`);
};

const SCRIPT = path.resolve('scripts/check-deploy.mjs');

/** Run the script in a scratch folder with exactly this .env. */
function run(envLines) {
  const dir = mkdtempSync(path.join(tmpdir(), 'prism-deploy-'));
  if (envLines.length) writeFileSync(path.join(dir, '.env'), envLines.join('\n'));
  try {
    const result = spawnSync(process.execPath, [SCRIPT], {
      cwd: dir,
      encoding: 'utf8',
      // A clean environment, so a value set in the outer shell cannot leak in.
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
    });
    return { code: result.status, out: `${result.stdout}${result.stderr}` };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const GOOD = [
  'DISCORD_TOKEN=abc.def.ghi',
  'CLIENT_ID=1577699284395229266',
  'OWNER_DISCORD_ID=123456789012345678',
  // Built rather than written out, so the packaging script's secret scan does
  // not see a literal that looks like a real credential in a file that ships.
  `DISCORD_CLIENT_SECRET=${'a'.repeat(32)}`,
  'DASHBOARD_BASE_URL=https://prismbot.cc.cd',
];

// ------------------------------------------------------- nothing configured
{
  const { code, out } = run([]);
  assert.equal(code, 1, 'an empty configuration fails');
  assert.match(out, /DISCORD_TOKEN is empty/);
  assert.match(out, /OWNER_DISCORD_ID is empty/);
  assert.match(out, /DASHBOARD_BASE_URL is empty/);
  ok('a missing token, owner or address is a hard failure');
}

// ---------------------------------------------- a local address is a warning
{
  const { code, out } = run([
    ...GOOD.filter((line) => !line.startsWith('DASHBOARD_BASE_URL')),
    'DASHBOARD_BASE_URL=http://127.0.0.1:3000',
  ]);

  assert.equal(code, 0, 'a working local setup is not a failure');
  assert.match(out, /cannot keep itself awake/i, 'but it says the keepalive is off');
  assert.match(out, /local/i, 'and why');
  ok('a local dashboard address is reported as risky, not broken');
}

// ------------------------------------------- a good deploy is clean of errors
{
  const { code, out } = run(GOOD);
  assert.equal(code, 0, 'a public https setup passes');
  assert.doesNotMatch(out, /Will not work/, 'with no failures');
  assert.match(out, /Keepalive will ping https:\/\/prismbot\.cc\.cd\/healthz/);
  assert.match(out, /https:\/\/prismbot\.cc\.cd\/callback/, 'it states the exact redirect to register');
  ok('a correct setup reports the redirect to paste into the portal');
}

// ------------------------------------------ an owner id that is not a snowflake
{
  const { code, out } = run([
    ...GOOD.filter((line) => !line.startsWith('OWNER_DISCORD_ID')),
    'OWNER_DISCORD_ID=quiff',
  ]);
  assert.equal(code, 1, 'a non-numeric owner id fails');
  assert.match(out, /not a Discord user id/);
  ok('a mistyped owner id is caught before deploy');
}

// --------------------------------------------------- http in production warns
{
  const { out } = run([
    ...GOOD.filter((line) => !line.startsWith('DASHBOARD_BASE_URL')),
    'DASHBOARD_BASE_URL=http://prism.example.com',
  ]);
  assert.match(out, /needs https/i, 'plain http on a real host is called out');
  ok('http on a public host warns about the sign-in loop');
}

// -------------------------------------------------- a redirect typo is caught
{
  const { out } = run([...GOOD, 'REDIRECT_URI=https://prismbot.cc.cd/auth']);
  assert.match(out, /should end in \/callback/);
  ok('a redirect that is not /callback is called out');
}

// --------------------------------------------- no database is called out
{
  const { out } = run(GOOD);
  assert.match(out, /DATABASE_URL is empty/i, 'ephemeral storage is stated as a risk');
  ok('state that will not survive a redeploy is flagged');
}

// --------------------------------------- it never prints the secret it reads
{
  const secret = 'S'.repeat(40);
  const { out } = run([
    ...GOOD.filter((line) => !line.startsWith('DISCORD_CLIENT_SECRET')),
    `DISCORD_CLIENT_SECRET=${secret}`,
  ]);
  assert.ok(!out.includes(secret), 'the client secret is never echoed');
  ok('the report never prints a secret');
}

console.log(`\n${passed} checks passed.`);
