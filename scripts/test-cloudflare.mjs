// Cloudflare Tunnel helpers.
//
// Publishing the dashboard means exposing this machine over HTTPS, and the two
// tunnel modes differ in exactly one way that decides whether sign-in works:
// a quick tunnel's hostname changes on every start, so Discord's registered
// redirect can never match it for long.
//
// These checks pin that distinction, the parser for cloudflared's boxed output,
// and the staleness rule that stops a dead hostname being shown on the dashboard.
//
// Usage: node scripts/test-cloudflare.mjs
import assert from 'node:assert/strict';
import {
  parseTunnelUrl,
  isQuickTunnel,
  oauthPlan,
  namedTunnelDnsRecord,
  liveTunnelUrl,
  readTunnelState,
  TUNNEL_STATE_TTL_MS,
} from '../src/services/cloudflare.js';

let checks = 0;
const ok = (label) => {
  checks += 1;
  console.log(`  ok  ${label}`);
};

// The real shape of the output. cloudflared writes it to stderr inside a box with
// a relative timestamp on each line, so the parser must not depend on line starts.
const REAL_OUTPUT = `2026-12-05T13:32:09Z INF Thank you for trying Cloudflare Tunnel.
2026-12-05T13:32:13Z INF +--------------------------------------------------------------------------------------------+
2026-12-05T13:32:13Z INF |  Your quick Tunnel has been created! Visit it at (it may take some time to be reachable):  |
2026-12-05T13:32:13Z INF |  https://pens-phillips-wise-built.trycloudflare.com                                        |
2026-12-05T13:32:13Z INF +--------------------------------------------------------------------------------------------+
2026-12-05T13:32:13Z INF Cannot determine default configuration path.`;

// ---------------------------------------------------------------- URL parsing
assert.equal(
  parseTunnelUrl(REAL_OUTPUT),
  'https://pens-phillips-wise-built.trycloudflare.com',
  'the boxed quick-tunnel URL is found',
);
ok('parses the URL out of cloudflared\'s ASCII box');

assert.equal(parseTunnelUrl('starting tunnel...'), null, 'no URL yet');
assert.equal(parseTunnelUrl(''), null);
assert.equal(parseTunnelUrl(null), null);
assert.equal(parseTunnelUrl(undefined), null);
ok('returns null while there is nothing to read');

// A named tunnel prints nothing to parse; it must not be mistaken for one.
assert.equal(
  parseTunnelUrl('2026-12-05T13:32:13Z INF Registered tunnel connection connIndex=0'),
  null,
);
ok('named-tunnel output yields no URL');

// cloudflared prints upper-case occasionally; the address is case-insensitive.
assert.equal(
  parseTunnelUrl('| https://PENS-Phillips-Wise-Built.trycloudflare.com |'),
  'https://pens-phillips-wise-built.trycloudflare.com',
);
ok('hostname is normalised to lower case');

// A hostname is not a URL prefix; a path after it must not leak into the match.
assert.equal(
  parseTunnelUrl('https://abc-def.trycloudflare.com/dashboard.html'),
  'https://abc-def.trycloudflare.com',
);
ok('a trailing path is not captured');

// ------------------------------------------------------------- quick detection
assert.equal(isQuickTunnel('https://abc.trycloudflare.com'), true);
assert.equal(isQuickTunnel('https://ABC.trycloudflare.com/'), true);
assert.equal(isQuickTunnel('https://prismbot.cc.cd'), false);
assert.equal(isQuickTunnel('not a url'), false);
assert.equal(isQuickTunnel(null), false);
// A lookalike must not pass: the check is on the whole hostname suffix, not text.
assert.equal(isQuickTunnel('https://not-trycloudflare.com'), false);
ok('quick tunnels are recognised, lookalikes are not');

// -------------------------------------------------------------- the OAuth plan
const quick = oauthPlan('https://pens-phillips-wise-built.trycloudflare.com');
assert.equal(
  quick.redirect,
  'https://pens-phillips-wise-built.trycloudflare.com/callback',
  'quick redirect is built from the origin',
);
assert.equal(quick.stable, false, 'a quick tunnel cannot keep sign-in working');
assert.match(quick.note, /change on every restart/i);
assert.match(quick.note, /named tunnel/i);
ok('a quick tunnel is reported as unstable, with the reason');

const named = oauthPlan('https://prism.example.com/');
assert.equal(named.redirect, 'https://prism.example.com/callback', 'trailing slash is trimmed');
assert.equal(named.stable, true);
assert.match(named.note, /Developer Portal/);
ok('a named tunnel yields a stable, registerable redirect');

// No address at all is a normal state before the tunnel starts, not an error.
assert.equal(oauthPlan('').redirect, null);
assert.equal(oauthPlan(null).stable, false);
ok('no address produces no redirect, not a crash');

// A malformed value must be reported rather than silently turned into a URL.
const broken = oauthPlan('prism.example.com');
assert.equal(broken.redirect, null, 'a bare host is not a URL');
assert.equal(broken.stable, false);
assert.match(broken.note, /not a URL/);
ok('a bare hostname is rejected with a readable note');

// ------------------------------------------------------------- the DNS record
const record = namedTunnelDnsRecord({ hostname: 'prism.example.com', tunnelId: 'abc-123' });
assert.deepEqual(record, {
  type: 'CNAME',
  name: 'prism.example.com',
  target: 'abc-123.cfargotunnel.com',
  proxied: true,
});
ok('named tunnels produce the CNAME to add by hand');

assert.equal(namedTunnelDnsRecord({ hostname: 'x', tunnelId: '' }), null);
assert.equal(namedTunnelDnsRecord({}), null);
ok('an incomplete tunnel yields no record');

// ---------------------------------------------------------- state-file freshness
const now = Date.UTC(2026, 11, 5, 12, 0, 0);
assert.equal(liveTunnelUrl({ url: 'https://a.trycloudflare.com', at: now }, now), 'https://a.trycloudflare.com');
ok('a fresh record is used');

assert.equal(
  liveTunnelUrl({ url: 'https://a.trycloudflare.com', at: now - TUNNEL_STATE_TTL_MS - 1 }, now),
  null,
);
ok('a record older than the TTL is ignored');

// A quick tunnel dies with its process, so a stale file must never be shown.
assert.equal(liveTunnelUrl({ at: now }, now), null, 'no url');
assert.equal(liveTunnelUrl({ url: 'https://a.trycloudflare.com' }, now), null, 'no timestamp');
assert.equal(liveTunnelUrl(null, now), null);
ok('malformed records are ignored');

// Reading the file is injectable, so this runs without touching the disk.
const fresh = readTunnelState({
  file: 'memory.json',
  now: () => now,
  read: () => JSON.stringify({ url: 'https://b.trycloudflare.com', mode: 'quick', at: now }),
});
assert.equal(fresh.url, 'https://b.trycloudflare.com');
assert.equal(fresh.mode, 'quick');
ok('a fresh file is read and returned');

assert.equal(
  readTunnelState({
    file: 'memory.json',
    now: () => now,
    read: () => JSON.stringify({ url: 'https://c.trycloudflare.com', at: now - TUNNEL_STATE_TTL_MS - 1 }),
  }),
  null,
);
ok('a stale file reads as no tunnel');

// No file is the normal case (no tunnel running) and must not throw.
assert.equal(readTunnelState({ file: 'missing.json', read: () => { throw new Error('ENOENT'); } }), null);
// A half-written file can happen if the process is killed during a write.
assert.equal(readTunnelState({ file: 'bad.json', read: () => '{"url":' }), null);
ok('a missing or truncated file reads as no tunnel');

console.log(`\n${checks} checks passed`);
