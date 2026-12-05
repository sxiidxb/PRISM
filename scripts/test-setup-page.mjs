// The setup page, end to end, with Discord stubbed at the fetch layer.
//
// This is the path that brings the bot online, and it has one job that must not go
// wrong: write the pasted token into `.env` and nothing else. So the checks here are
// about correctness and about exposure — the right keys are written, a rejected
// token writes nothing at all, and the token never reaches the console or the page.
//
// The script runs as a child with a preload that answers `/applications/@me`, so no
// request leaves the machine and no real token is needed. `PRISM_ENV_FILE` points it
// at a temporary file: a test must never overwrite the operator's own `.env`.
//
// Usage: node scripts/test-setup-page.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const dir = mkdtempSync(path.join(tmpdir(), 'prism-setup-page-'));
const envPath = path.join(dir, '.env');

// A token-shaped value. It is not a real token and is never sent anywhere.
const VALID = `MTIzNDU2Nzg5MDEyMzQ1Njc4.${'G'.repeat(6)}.${'x'.repeat(38)}`;

// The stub answers only when the Authorization header carries VALID. Anything else
// gets the same 401 Discord sends for a reset or mistyped token.
const preload = path.join(dir, 'stub.mjs');
writeFileSync(
  preload,
  `const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (String(url).endsWith('/applications/@me')) {
    if (init?.headers?.Authorization !== 'Bot ' + process.env.STUB_VALID_TOKEN) {
      return new Response('{"message":"401: Unauthorized","code":0}', { status: 401 });
    }
    return new Response(JSON.stringify({
      id: '123456789012345678',
      name: 'PRISM Test',
      flags: (1 << 15) | (1 << 19),
      approximate_guild_count: 2,
      owner: { id: '1052909930073567232' },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  return realFetch(url, init);
};
`,
);

const port = String(40_000 + Math.floor(Math.random() * 2000));
const child = spawn(process.execPath, ['--import', pathToFileURL(preload).href, 'scripts/setup.mjs'], {
  cwd: path.resolve('.'),
  env: { ...process.env, SETUP_PORT: port, STUB_VALID_TOKEN: VALID, PRISM_ENV_FILE: envPath, PRISM_ROOT: dir },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let output = '';
child.stdout.on('data', (c) => (output += c.toString()));
child.stderr.on('data', (c) => (output += c.toString()));

const base = `http://127.0.0.1:${port}`;
const stop = () => {
  try {
    child.kill();
  } catch {
    /* already gone */
  }
};

try {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`setup never listened:\n${output}`)), 30_000);
    const check = () => {
      if (/Open http:\/\/127\.0\.0\.1/.test(output)) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout.on('data', check);
    child.stderr.on('data', check);
  });

  const headers = { 'content-type': 'application/json' };

  // A rejected token must write nothing. Writing a wrong token over a working one
  // is the worst thing this page could do.
  const wrong = await fetch(`${base}/save`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ token: VALID.replace(/x{10}$/, 'y'.repeat(10)) }),
  });
  const wrongBody = await wrong.json();
  assert.equal(wrong.status, 400, 'a rejected token is refused');
  assert.match(wrongBody.error, /rejected this token/i, 'and named as a token problem');
  assert.ok(!existsSync(envPath), 'nothing is written for a rejected token');
  console.log('  ok  a rejected token writes nothing');

  // The client secret is refused by the shape check, before any request.
  const secretish = await fetch(`${base}/save`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ token: 'a'.repeat(32) }),
  });
  assert.equal(secretish.status, 400);
  assert.match((await secretish.json()).error, /client secret/i, 'the secret-vs-token mistake is named');
  console.log('  ok  a client secret is caught before any request is sent');

  // A valid token is verified and everything is derived from it.
  const good = await fetch(`${base}/save`, { method: 'POST', headers, body: JSON.stringify({ token: VALID }) });
  const body = await good.json();
  assert.equal(good.status, 200, 'a valid token is accepted');
  assert.equal(body.app.id, '123456789012345678');
  assert.deepEqual(body.intents, { members: true, messageContent: true }, 'the limited intent bits read as on');
  assert.match(body.invite, /client_id=123456789012345678/, 'the invite uses the verified id');
  console.log('  ok  a valid token is verified and returns an invite');

  const env = readFileSync(envPath, 'utf8');
  assert.ok(env.includes(`DISCORD_TOKEN=${VALID}`), 'the token is written');
  assert.match(env, /^CLIENT_ID=123456789012345678$/m, 'CLIENT_ID matches the token');
  assert.match(env, /^OWNER_DISCORD_ID=1052909930073567232$/m, 'the app owner becomes the bot owner');
  console.log('  ok  .env has the token, the matching CLIENT_ID and the owner');

  // Exposure checks. Each of these has been a real way tokens leak.
  assert.ok(!output.includes(VALID), 'the token never reaches the console');
  const page = await (await fetch(base)).text();
  assert.ok(!page.includes(VALID), 'the token is not echoed to the page');
  assert.ok(!page.includes('__INTENTS__') && !page.includes('__INVITE__'), 'no template placeholder leaks');
  console.log('  ok  the token never appears in the console or the page');

  // The one inline script must match the CSP hash, or the page is silently dead.
  const csp = (await fetch(base)).headers.get('content-security-policy');
  const { createHash } = await import('node:crypto');
  const served = (await (await fetch(base)).text()).match(/<script>([\s\S]*?)<\/script>/)[1];
  assert.equal(
    createHash('sha256').update(served).digest('base64'),
    /'sha256-([^']+)'/.exec(csp)?.[1],
    'the CSP hash matches the served script',
  );
  console.log('  ok  the page script is allowed by its own CSP');

  // Re-running is stable: no duplicated keys, no lost values.
  await fetch(`${base}/save`, { method: 'POST', headers, body: JSON.stringify({ token: VALID }) });
  const again = readFileSync(envPath, 'utf8');
  assert.equal((again.match(/^DISCORD_TOKEN=/gm) ?? []).length, 1, 'the key is not duplicated');
  console.log('  ok  running setup twice is stable');

  // The start button must launch the real entry point. "Dashboard listening" is
  // printed by src/index.js, so seeing it proves the spawn is wired to the bot and
  // not to a placeholder. A real login is not attempted here; no token is valid.
  await fetch(`${base}/start`, { method: 'POST' });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`the bot never started:\n${output}`)), 40_000);
    const check = () => {
      if (/Dashboard listening/.test(output)) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout.on('data', check);
    child.stderr.on('data', check);
    check();
  });
  assert.ok(!output.includes('Logged in as'), 'no login is claimed without a real token');
  console.log('  ok  the start button launches the real bot process');
} finally {
  stop();
  await new Promise((r) => setTimeout(r, 300));
  rmSync(dir, { recursive: true, force: true });
}

console.log('\n8 checks passed');
