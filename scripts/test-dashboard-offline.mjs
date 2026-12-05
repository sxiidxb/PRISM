// Proves the dashboard is reachable when the bot is not connected.
//
// This is the case that made `/start-prism` useless: the dashboard used to start
// only after a successful Discord login, and the process exited when the token was
// missing, so the one page that explains the problem was the one page you could not
// open. Each scenario here runs in its own process because `.env` is read once at
// import time - a single process cannot be "configured" and "unconfigured" at once.
//
// Usage: node scripts/test-dashboard-offline.mjs
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const self = fileURLToPath(import.meta.url);
const mode = process.env.PRISM_OFFLINE_MODE;

// ---------------------------------------------------------------- child modes

/** Boot the dashboard directly with an empty cache, as startup does offline. */
async function bootDashboard({ port, client }) {
  const { startDashboard } = await import('../src/dashboard/server.js');
  const server = startDashboard(client);
  assert.ok(server, 'the dashboard started');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  return { server, base: `http://127.0.0.1:${port}` };
}

async function childSetup() {
  const { Store } = await import('../src/store.js');
  const dir = mkdtempSync(path.join(tmpdir(), 'prism-offline-setup-'));
  const port = Number(process.env.DASHBOARD_PORT);
  const store = new Store(path.join(dir, 'data.json')).load();
  const client = { guilds: { cache: new Map(), fetch: async () => null }, store, isReady: () => false };
  const { server, base } = await bootDashboard({ port, client });

  try {
    const health = await fetch(`${base}/healthz`);
    assert.equal(health.status, 200, 'healthz answers while offline');

    // With neither the secret nor the client id, sign-in is impossible, so the
    // dashboard entry must explain that rather than offering a button that cannot
    // work. `/` is the marketing site when `site/` is present, so the entry point
    // is `/dashboard`, which is what `/dashboard.html` redirects to.
    const root = await fetch(`${base}/dashboard`, { redirect: 'manual' });
    assert.equal(root.status, 200, 'the dashboard entry renders instead of failing');
    const body = await root.text();
    assert.ok(body.includes('DISCORD_CLIENT_SECRET'), 'the setup page names the missing secret');
    assert.ok(body.includes('CLIENT_ID'), 'and the missing client id');
    assert.ok(body.includes('/callback'), 'and the exact redirect URL to register');
    assert.ok(!body.includes('Continue with Discord'), 'no dead sign-in button is offered');

    // The address printed everywhere must land on something readable.
    const entry = await fetch(`${base}/dashboard.html`, { redirect: 'manual' });
    assert.equal(entry.status, 302, '/dashboard.html redirects');
    assert.equal(entry.headers.get('location'), '/dashboard', 'and points at the dashboard entry');

    const dashboard = await fetch(`${base}/dashboard`, { redirect: 'manual' });
    assert.equal(dashboard.status, 200, '/dashboard renders the setup page');
    assert.ok((await dashboard.text()).includes('setup'), 'it is the setup page');

    const invite = await fetch(`${base}/setup-error`, { redirect: 'manual' });
    assert.equal(invite.status, 503, '/setup-error explains the missing invite values');

    // Sign-in cannot be offered, and must not pretend otherwise.
    const login = await fetch(`${base}/login`, { redirect: 'manual' });
    assert.equal(login.status, 302, '/login redirects rather than crashing');
    assert.equal(login.headers.get('location'), '/setup-error', 'and explains what is missing');

    console.log('ok: with no token or secret the dashboard still serves a setup page');
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

async function childOwner() {
  const { Store } = await import('../src/store.js');
  const { licenseState } = await import('../src/licensing.js');
  const dir = mkdtempSync(path.join(tmpdir(), 'prism-offline-owner-'));
  // Run inside the temp dir so the tunnel state file is real but disposable: the
  // dashboard reads it relative to the working directory, and a test must not leave
  // `tunnel.json` behind in the repository for a developer's own dashboard to show.
  process.chdir(dir);
  const port = Number(process.env.DASHBOARD_PORT);
  const store = new Store(path.join(dir, 'data.json')).load();

  // A published address, as `npm run tunnel` would leave behind. It is written
  // here rather than started, because this test is about what the dashboard shows,
  // not about cloudflared. The real script is exercised by hand and by
  // test-cloudflare.mjs; what is easy to break is the banner disappearing.
  const published = 'https://pen-wise-look.trycloudflare.com';
  const { writeFileSync } = await import('node:fs');
  writeFileSync(path.join(dir, 'tunnel.json'), JSON.stringify({ url: published, mode: 'quick', at: Date.now() }));

  // OAuth is stubbed the same way scripts/test-dashboard.mjs does it, so the real
  // callback runs and a real session is issued. Only Discord's answers are faked.
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const target = String(url);
    if (target.includes('/oauth2/token')) {
      return new Response(JSON.stringify({ access_token: 'stub', token_type: 'Bearer' }), { status: 200 });
    }
    if (target.includes('/users/@me/guilds')) {
      return new Response(JSON.stringify([{ id: '123456789012345678', name: 'My server', owner: true, permissions: '0' }]), {
        status: 200,
      });
    }
    if (target.includes('/users/@me')) {
      return new Response(JSON.stringify({ id: process.env.OWNER_DISCORD_ID, username: 'owner' }), { status: 200 });
    }
    return realFetch(url, init);
  };

  const client = { guilds: { cache: new Map(), fetch: async () => null }, store, isReady: () => false };
  const { server, base } = await bootDashboard({ port, client });

  const cookies = new Map();
  async function get(urlPath, { method = 'GET', body } = {}) {
    const res = await realFetch(`${base}${urlPath}`, {
      method,
      redirect: 'manual',
      headers: {
        cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join('; '),
        ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
      },
      body,
    });
    for (const raw of res.headers.getSetCookie?.() ?? []) {
      const [pair] = raw.split(';');
      const index = pair.indexOf('=');
      if (index > 0) cookies.set(pair.slice(0, index).trim(), pair.slice(index + 1).trim());
    }
    return { status: res.status, text: await res.text(), location: res.headers.get('location') };
  }

  try {
    const login = await get('/login');
    assert.equal(login.status, 302, 'sign-in is offered when the secret is present');
    const state = new URL(login.location).searchParams.get('state');
    const callback = await get(`/callback?code=stub&state=${state}`);
    assert.equal(callback.location, '/guilds', 'the owner is signed in');

    // The picker must say the bot is offline instead of claiming every server
    // lacks the bot, and must offer the owner panel.
    const picker = await get('/guilds');
    assert.equal(picker.status, 200, 'the picker renders while offline');
    assert.match(picker.text, /not connected to Discord/i, 'it says the bot is offline');
    assert.ok(picker.text.includes('Open the owner panel'), 'the owner gets a link to activation');
    assert.ok(picker.text.includes('href="/admin"'), 'that link points at the owner panel');
    assert.ok(!picker.text.includes('data-missing="1"'), 'no server is marked as missing the bot');
    assert.ok(!picker.text.includes('/api/joined'), 'nothing polls for a join that cannot happen');
    assert.ok(!picker.text.includes('Waiting for owner'), 'no server is guessed as present');

    // The owner panel is the point: activation has to work with no gateway.
    const admin = await get('/admin');
    assert.equal(admin.status, 200, 'the owner panel opens offline');
    assert.ok(admin.text.includes('Activate a server'), 'activation by id or name is offered');
    assert.match(admin.text, /not connected to Discord/i, 'and the panel says the bot is offline');

    const token = admin.text.match(/name="_csrf" value="([^"]+)"/)?.[1];
    assert.ok(token, 'the panel carries a CSRF token');

    const guildId = '987654321098765432';
    const lookup = await get(`/admin?q=${guildId}`);
    assert.equal(lookup.status, 200);
    assert.ok(lookup.text.includes('Found:'), 'an id is resolved without the gateway');
    assert.ok(lookup.text.includes(guildId), 'and echoed back for confirmation');

    const activated = await get('/admin/activate', {
      method: 'POST',
      body: `_csrf=${encodeURIComponent(token)}&query=${guildId}&days=0`,
    });
    assert.equal(activated.status, 302, 'activation is accepted offline');
    assert.ok(activated.location.startsWith('/admin?ok='), 'and confirms on the panel');
    assert.equal(licenseState(store.getGuild(guildId)).active, true, 'the server is really switched on');

    // A name cannot be resolved from an empty cache, so the panel must say so
    // rather than silently activating nothing.
    const byName = await get('/admin/activate', {
      method: 'POST',
      body: `_csrf=${encodeURIComponent(token)}&query=My%20server&days=0`,
    });
    assert.match(byName.location, /err=/, 'an unresolvable name is reported as an error');

    // The owner must be able to find the published address without guessing. It is
    // shown with the redirect to register and an honest note that a quick tunnel's
    // hostname cannot keep sign-in working across a restart.
    assert.ok(admin.text.includes(published), 'the owner panel shows the published address');
    assert.ok(admin.text.includes(`${published}/dashboard.html`), 'as a link to the dashboard');
    assert.ok(admin.text.includes(`${published}/callback`), 'with the redirect to register');
    assert.match(admin.text, /quick tunnel/i, 'and says why sign-in is not stable');
    assert.match(picker.text, /Published address/, 'the server picker shows it too');
    assert.ok(picker.text.includes(published), 'with the same address');

    console.log('ok: the owner panel activates a server while the bot is offline');

    // A record older than the TTL must not be shown: the tunnel that wrote it is
    // gone, so its hostname is a dead link.
    writeFileSync(path.join(dir, 'tunnel.json'), JSON.stringify({ url: published, at: Date.now() - 11 * 60_000 }));
    // The dashboard caches a found tunnel for three seconds, so wait it out rather
    // than testing a cache.
    await new Promise((resolve) => setTimeout(resolve, 3200));
    const stale = await get('/admin');
    assert.ok(!stale.text.includes(published), 'a stale published address is dropped');
    console.log('ok: a stale tunnel address is not offered');
  } finally {
    server.close();
    globalThis.fetch = realFetch;
    // Everything, including the tunnel state file, is inside `dir`. Step out of it
    // first: Windows refuses to remove a directory that is the working directory.
    process.chdir(path.resolve(path.dirname(self), '..'));
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The real thing: start `src/index.js` with no token and no secret, and check it
 * neither exits nor skips the dashboard. This is the state the owner's machine is
 * in, so it is worth proving with the actual entry point.
 */
async function childProcess() {
  const dir = mkdtempSync(path.join(tmpdir(), 'prism-offline-main-'));
  const port = String(40_000 + Math.floor(Math.random() * 2000));
  const child = spawn(process.execPath, ['src/index.js'], {
    cwd: path.resolve(path.dirname(self), '..'),
    env: {
      ...process.env,
      DATA_DIR: dir,
      DASHBOARD_PORT: port,
      DASHBOARD_HOST: '127.0.0.1',
      DASHBOARD_BASE_URL: `http://127.0.0.1:${port}`,
      DISCORD_TOKEN: '',
      CLIENT_ID: '',
      DISCORD_CLIENT_SECRET: '',
      OWNER_DISCORD_ID: '1052909930073567232',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let output = '';
  const stop = () => {
    try {
      child.kill();
    } catch {
      // already gone
    }
  };

  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`dashboard never listened. Output:\n${output}`)), 60_000);
      const onData = (chunk) => {
        output += chunk.toString();
        if (/Dashboard listening/.test(output)) {
          clearTimeout(timer);
          resolve();
        }
      };
      child.stdout.on('data', onData);
      child.stderr.on('data', onData);
      child.once('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`the process exited early with code ${code}. Output:\n${output}`));
      });
    });

    assert.match(output, /Missing .*DISCORD_TOKEN/, 'the missing token is named on the console');

    const health = await fetch(`http://127.0.0.1:${port}/healthz`);
    assert.equal(health.status, 200, 'the dashboard answers with no token');
    const payload = await health.json();
    assert.equal(payload.ok, true, 'healthz reports ok');
    assert.equal(payload.guilds, 0, 'and knows it is in no servers');

    // The real entry point must serve a page, not crash. `/` is the marketing site
    // when `site/` ships alongside, so the check is on the dashboard entry, which
    // is what `/start-prism` hands out.
    const root = await fetch(`http://127.0.0.1:${port}/dashboard`, { redirect: 'manual' });
    assert.equal(root.status, 200, 'the dashboard entry renders from the real process');
    assert.ok((await root.text()).includes('DISCORD_CLIENT_SECRET'), 'naming the value that unlocks it');

    assert.equal(child.exitCode, null, 'the process is still running instead of exiting');

    console.log('ok: `node src/index.js` with no token keeps the dashboard up');
  } finally {
    stop();
    // Give the child a moment to release the port before deleting its data dir.
    await new Promise((resolve) => setTimeout(resolve, 400));
    rmSync(dir, { recursive: true, force: true });
  }
}

if (mode === 'setup') {
  await childSetup();
  process.exit(0);
}
if (mode === 'owner') {
  await childOwner();
  process.exit(0);
}
if (mode === 'process') {
  await childProcess();
  process.exit(0);
}

// ------------------------------------------------------------------ the suite

const scenarios = [
  {
    name: 'no token, no secret',
    mode: 'setup',
    env: {
      DISCORD_TOKEN: '',
      CLIENT_ID: '',
      DISCORD_CLIENT_SECRET: '',
      DASHBOARD_PORT: '3311',
    },
  },
  {
    name: 'secret set, no token',
    mode: 'owner',
    env: {
      DISCORD_TOKEN: '',
      CLIENT_ID: '123456789012345678',
      DISCORD_CLIENT_SECRET: 'test-secret',
      OWNER_DISCORD_ID: '1052909930073567232',
      DASHBOARD_PORT: '3312',
    },
  },
  {
    name: 'real entry point',
    mode: 'process',
    env: {},
  },
];

let failed = 0;
for (const scenario of scenarios) {
  const run = spawnSync(process.execPath, [self], {
    env: {
      ...process.env,
      ...scenario.env,
      PRISM_OFFLINE_MODE: scenario.mode,
      DASHBOARD_HOST: '127.0.0.1',
      DASHBOARD_BASE_URL: `http://127.0.0.1:${scenario.env.DASHBOARD_PORT ?? 3313}`,
    },
    encoding: 'utf8',
    timeout: 180_000,
  });

  if (run.status === 0) {
    console.log(`  ok  ${scenario.name}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${scenario.name}`);
    console.log(`${run.stdout ?? ''}${run.stderr ?? ''}`.trim().split('\n').slice(-25).join('\n'));
  }
}

const total = scenarios.length;
console.log('');
console.log(`${total - failed}/${total} checks passed.`);
process.exitCode = failed ? 1 : 0;
