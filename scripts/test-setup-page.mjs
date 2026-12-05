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
// A secret-shaped value: no dots, comfortably longer than the minimum.
const GOOD_SECRET = `s${'ecret'.repeat(8)}`;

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
      redirect_uris: [],
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (String(url).endsWith('/oauth2/token')) {
    // The client-credentials check. Only the known-good pair is accepted, so the
    // "wrong app" path is exercised the same way Discord would report it.
    const params = new URLSearchParams(typeof init?.body === 'string' ? init.body : '');
    const good =
      params.get('client_id') === '123456789012345678' &&
      params.get('client_secret') === process.env.STUB_VALID_SECRET;
    if (!good) {
      return new Response(JSON.stringify({ error: 'invalid_client' }), {
        status: 401, headers: { 'content-type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ access_token: 'stub', token_type: 'Bearer', expires_in: 604800 }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  }
  return realFetch(url, init);
};
`,
);

const port = String(40_000 + Math.floor(Math.random() * 2000));
const child = spawn(process.execPath, ['--import', pathToFileURL(preload).href, 'scripts/setup.mjs'], {
  cwd: path.resolve('.'),
  env: { ...process.env, SETUP_PORT: port, STUB_VALID_TOKEN: VALID, PRISM_ENV_FILE: envPath, PRISM_ROOT: dir, STUB_VALID_SECRET: GOOD_SECRET },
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

  // The redirect hint must point at the DASHBOARD, not at this page. Setup listens
  // on a different port; sending OAuth there would land on a 404 after sign-in.
  const hintPage = await (await fetch(base)).text();
  assert.ok(hintPage.includes('/callback'), 'the page shows the redirect');
  assert.ok(!hintPage.includes(`127.0.0.1:${port}/callback`), 'the redirect is not the setup port');
  console.log('  ok  the redirect hint is the dashboard, not the setup page');

  // And whether it is registered must be answered from the app object, because
  // Discord rejects the sign-in before the secret is used when it is missing.
  const redirect = await (await fetch(`${base}/redirect-state`)).json();
  assert.equal(redirect.ok, true);
  assert.equal(redirect.known, true, 'the registered redirects are readable');
  assert.equal(redirect.matches, false, 'this stub registers none');
  assert.match(redirect.wanted, /\/callback$/);
  console.log('  ok  an unregistered redirect is reported as missing');

  // The token never appears in the console or the page.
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

  // The client secret is the last thing standing between the owner and the
  // dashboard. It must be verified before it is written: an unchecked secret makes
  // the dashboard look configured while every sign-in fails with invalid_client.
  const wrongSecret = await fetch(`${base}/save`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ clientSecret: `wrong${'x'.repeat(30)}` }),
  });
  assert.equal(wrongSecret.status, 400, 'a secret Discord rejects is refused');
  assert.match((await wrongSecret.json()).error, /rejected this client id and secret/i);
  assert.ok(!readFileSync(envPath, 'utf8').includes('client_secret'), 'nothing is written for a bad secret');
  console.log('  ok  a rejected client secret is not written');

  const tokenAsSecret = await fetch(`${base}/save`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ clientSecret: VALID }),
  });
  assert.equal(tokenAsSecret.status, 400);
  assert.match((await tokenAsSecret.json()).error, /bot token/i, 'the token-vs-secret swap is named');
  console.log('  ok  a bot token pasted as the secret is caught locally');

  const goodSecret = await fetch(`${base}/save`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ clientSecret: GOOD_SECRET }),
  });
  const goodSecretBody = await goodSecret.json();
  assert.equal(goodSecret.status, 200, 'a verified secret is accepted');
  assert.equal(goodSecretBody.secretSaved, true);
  const withSecret = readFileSync(envPath, 'utf8');
  assert.ok(withSecret.includes(`DISCORD_CLIENT_SECRET=${GOOD_SECRET}`), 'the secret is written');
  assert.ok(withSecret.includes(`DISCORD_TOKEN=${VALID}`), 'the token is left alone when only the secret was sent');
  assert.ok(!output.includes(GOOD_SECRET), 'the secret never reaches the console');
  console.log('  ok  a verified secret is written without touching the token');

  // Re-running is stable: no duplicated keys, no lost values.
  await fetch(`${base}/save`, { method: 'POST', headers, body: JSON.stringify({ token: VALID }) });
  const again = readFileSync(envPath, 'utf8');
  assert.equal((again.match(/^DISCORD_TOKEN=/gm) ?? []).length, 1, 'the key is not duplicated');
  console.log('  ok  running setup twice is stable');

  // "Check again" must re-read the saved token and refresh the intents without a
  // second paste. This is the path taken after toggling intents in the portal.
  const recheck = await fetch(`${base}/recheck`, { method: 'POST' });
  const recheckBody = await recheck.json();
  assert.equal(recheck.status, 200, 'recheck answers');
  assert.deepEqual(recheckBody.intents, { members: true, messageContent: true }, 'and reports the live flags');
  console.log('  ok  recheck reads the saved token and reports the current intents');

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

// ---------------------------------------------------------------- resume state
// A fresh script pointed at an .env that already has a token must start verified,
// not ask for the token again. This is the reload path, and it used to look broken
// because state lived only in the running process.
{
  const resumeDir = mkdtempSync(path.join(tmpdir(), 'prism-setup-resume-'));
  const resumeEnv = path.join(resumeDir, '.env');
  writeFileSync(resumeEnv, `DISCORD_TOKEN=${VALID}\nCLIENT_ID=123456789012345678\n`);

  const resumePreload = path.join(resumeDir, 'stub.mjs');
  writeFileSync(
    resumePreload,
    `globalThis.fetch = async (url) => {
      if (String(url).endsWith('/applications/@me')) {
        return new Response(JSON.stringify({
          id: '123456789012345678', name: 'PRISM Test', flags: (1 << 15) | (1 << 19),
          owner: { id: '1052909930073567232' },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      throw new Error('unexpected request ' + url);
    };
`,
  );

  const resumePort = String(40_000 + Math.floor(Math.random() * 2000));
  const resumeChild = spawn(
    process.execPath,
    ['--import', pathToFileURL(resumePreload).href, 'scripts/setup.mjs'],
    {
      cwd: path.resolve('.'),
      env: { ...process.env, SETUP_PORT: resumePort, PRISM_ENV_FILE: resumeEnv },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );

  let resumeOutput = '';
  resumeChild.stdout.on('data', (c) => (resumeOutput += c.toString()));
  resumeChild.stderr.on('data', (c) => (resumeOutput += c.toString()));

  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`setup never listened:\n${resumeOutput}`)), 30_000);
      const check = () => {
        if (/Open http:\/\/127\.0\.0\.1/.test(resumeOutput)) {
          clearTimeout(timer);
          resolve();
        }
      };
      resumeChild.stdout.on('data', check);
      resumeChild.stderr.on('data', check);
    });

    const page = await (await fetch(`http://127.0.0.1:${resumePort}`)).text();
    assert.match(page, /Verified: PRISM Test/, 'the saved token is checked on load');
    assert.ok(!page.includes('id="done" class="card hidden"'), 'the verified card is shown');
    assert.ok(!page.includes(VALID), 'the token is not put back into the page');
    assert.match(resumeOutput, /Found a saved token for "PRISM Test"/, 'and the console says what it found');
    console.log('  ok  a saved token starts verified, without being shown again');
  } finally {
    resumeChild.kill();
    await new Promise((r) => setTimeout(r, 300));
    rmSync(resumeDir, { recursive: true, force: true });
  }
}

// ------------------------------------------------------------ --check on a team app
// The failure this catches was real: setup wrote a team's id as OWNER_DISCORD_ID,
// which is a synthetic user. Nothing errored — activation simply never worked.
{
  const checkDir = mkdtempSync(path.join(tmpdir(), 'prism-setup-check-'));
  const checkEnv = path.join(checkDir, '.env');
  writeFileSync(
    checkEnv,
    `DISCORD_TOKEN=${VALID}\nCLIENT_ID=123456789012345678\nOWNER_DISCORD_ID=1577748345764581569\n`,
  );

  const checkPreload = path.join(checkDir, 'stub.mjs');
  writeFileSync(
    checkPreload,
    `globalThis.fetch = async (url) => {
      if (String(url).endsWith('/applications/@me')) {
        return new Response(JSON.stringify({
          id: '123456789012345678', name: 'PRISM Test',
          owner: { id: '1577748345764581569' },
          team: { id: '1577748345764581569', owner_user_id: '1052909930073567232' },
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      throw new Error('unexpected request ' + url);
    };
`,
  );

  const run = (args) =>
    new Promise((resolve, reject) => {
      const proc = spawn(
        process.execPath,
        ['--import', pathToFileURL(checkPreload).href, 'scripts/setup.mjs', ...args],
        { cwd: path.resolve('.'), env: { ...process.env, PRISM_ENV_FILE: checkEnv }, stdio: ['ignore', 'pipe', 'pipe'] },
      );
      let out = '';
      proc.stdout.on('data', (c) => (out += c.toString()));
      proc.stderr.on('data', (c) => (out += c.toString()));
      proc.on('exit', () => resolve(out));
      proc.on('error', reject);
    });

  try {
    const wrong = await run(['--check']);
    assert.match(wrong, /OWNER_DISCORD_ID 1577748345764581569/, 'it prints the owner');
    assert.match(wrong, /TEAM id, which is not a person/, 'and names the mistake');
    assert.match(wrong, /1052909930073567232/, 'and gives the correct id');
    console.log('  ok  --check names a team id written as the owner');

    writeFileSync(
      checkEnv,
      `DISCORD_TOKEN=${VALID}\nCLIENT_ID=123456789012345678\nOWNER_DISCORD_ID=1052909930073567232\n`,
    );
    const right = await run(['--check']);
    assert.ok(!/TEAM id/.test(right), 'a correct owner id is not warned about');
    console.log('  ok  --check is quiet when the owner is right');
  } finally {
    rmSync(checkDir, { recursive: true, force: true });
  }
}

console.log('\n17 checks passed');
