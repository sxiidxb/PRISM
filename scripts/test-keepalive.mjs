// Keeping the bot online: deciding where to self-ping, doing it quietly, and
// retrying a login that failed for a reason worth waiting out.
//
// Run: node scripts/test-keepalive.mjs
import assert from 'node:assert/strict';
import { keepaliveTarget, startKeepalive, loginWithRetry } from '../src/services/keepalive.js';

let passed = 0;
const ok = (label) => {
  passed += 1;
  console.log(`  ok  ${label}`);
};

const tick = () => new Promise((resolve) => setImmediate(resolve));

// ------------------------------------------------------------- where to ping
{
  const https = keepaliveTarget({ dashboardBaseUrl: 'https://dashboard.prismbot.cc.cd' });
  assert.equal(https.url, 'https://dashboard.prismbot.cc.cd/healthz', 'a public https base becomes /healthz');

  const withPath = keepaliveTarget({ dashboardBaseUrl: 'https://prism.example.com/some/path' });
  assert.equal(withPath.url, 'https://prism.example.com/healthz', 'a path on the base is dropped');

  const local = keepaliveTarget({ dashboardBaseUrl: 'http://127.0.0.1:3199' });
  assert.equal(local.url, null, 'localhost is refused');
  assert.match(local.reason, /local/i, 'and the reason says why');

  const named = keepaliveTarget({ dashboardBaseUrl: 'http://localhost:8080' });
  assert.equal(named.url, null, 'the hostname localhost is refused too');

  const empty = keepaliveTarget({});
  assert.equal(empty.url, null);
  assert.match(empty.reason, /no dashboard/i);

  const bad = keepaliveTarget({ dashboardBaseUrl: 'not a url' });
  assert.equal(bad.url, null, 'garbage is refused, not crashed on');

  const ftp = keepaliveTarget({ dashboardBaseUrl: 'ftp://example.com' });
  assert.equal(ftp.url, null, 'only http and https are pinged');

  const publicFirst = keepaliveTarget({
    dashboardBaseUrl: 'http://127.0.0.1:3199',
    publicSiteUrl: 'https://prismbot.cc.cd',
  });
  assert.equal(publicFirst.url, 'https://prismbot.cc.cd/healthz', 'the public site wins over a local dashboard');
  ok('keepalive only targets a public http(s) address');
}

// ------------------------------------------------------------- the ping itself
{
  const calls = [];
  const stop = startKeepalive({
    url: 'https://example.com/healthz',
    intervalMs: 20,
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return { ok: true, status: 200 };
    },
  });

  await new Promise((resolve) => setTimeout(resolve, 75));
  stop();

  assert.ok(calls.length >= 1, 'it pings while running');
  assert.equal(calls[0].url, 'https://example.com/healthz');
  assert.equal(calls[0].init.method, 'GET');
  ok('the timer pings the health endpoint');

  const after = calls.length;
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(calls.length, after, 'stopping really stops it');
  ok('stop() clears the timer');
}

// ----------------------------------------------- a dead target is not noisy
{
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(' '));

  const stop = startKeepalive({
    url: 'https://example.com/healthz',
    intervalMs: 10,
    fetchImpl: async () => {
      throw new Error('getaddrinfo ENOTFOUND');
    },
  });

  await new Promise((resolve) => setTimeout(resolve, 55));
  stop();
  console.warn = originalWarn;

  // One line for the outage, not one per tick.
  assert.equal(warnings.length, 1, 'a repeated failure is reported once');
  assert.match(warnings[0], /could not reach/i);
  assert.match(warnings[0], /ENOTFOUND/, 'the real reason is kept');
  ok('a failing keepalive warns once instead of spamming the log');
}

// ------------------------------------------------------------- login retries
{
  let attempts = 0;
  const slept = [];
  const result = await loginWithRetry(
    async () => {
      attempts += 1;
      if (attempts < 3) throw new Error('ECONNRESET');
      return 'ready';
    },
    { backoffMs: [1, 2, 3], sleep: async (ms) => slept.push(ms) },
  );

  assert.equal(result, 'ready', 'a transient failure is retried until it works');
  assert.equal(attempts, 3, 'it took the expected number of tries');
  assert.deepEqual(slept, [1, 2], 'it waited between attempts');
  ok('a transient login failure is retried');
}

{
  let attempts = 0;
  await assert.rejects(
    () =>
      loginWithRetry(
        async () => {
          attempts += 1;
          throw new Error('An invalid token was provided.');
        },
        { backoffMs: [1, 2], shouldRetry: (err) => !/invalid token/i.test(err.message), sleep: async () => {} },
      ),
    /invalid token/i,
  );
  assert.equal(attempts, 1, 'a bad token is not retried');
  ok('a rejected token fails immediately instead of looping');
}

{
  // Every attempt fails, so the last error is the one surfaced and the backoff is
  // exhausted exactly once.
  let attempts = 0;
  const slept = [];
  await assert.rejects(
    () =>
      loginWithRetry(
        async () => {
          attempts += 1;
          throw new Error(`fail ${attempts}`);
        },
        { backoffMs: [1, 2], sleep: async (ms) => slept.push(ms) },
      ),
    /fail 3/,
  );
  assert.equal(attempts, 3, 'one initial attempt plus one per backoff step');
  assert.deepEqual(slept, [1, 2]);
  ok('the retry budget is finite and surfaces the last error');
}

console.log(`\n${passed} checks passed.`);
