// One check before a deploy: will this actually stay online, and will the
// address people are given reach it?
//
// This exists because "the bot is offline" has four separate causes that look
// identical from Discord, and three of them are configuration rather than code:
//
//   1. The host sleeps an idle process.
//   2. DASHBOARD_BASE_URL is local, so the keepalive has nothing public to ping
//      and every link the bot hands out is unreachable.
//   3. The redirect URI does not match the address exactly, so sign-in fails
//      after the person has already granted access.
//   4. DNS still points somewhere else.
//
// Usage:
//   node scripts/check-deploy.mjs                     check .env as configured
//   node scripts/check-deploy.mjs --host render       add host-specific advice
//
// It prints no secrets. Exit code is 1 when something will definitely break,
// and 0 with warnings when something is only risky.
import { existsSync, readFileSync } from 'node:fs';
import { keepaliveTarget } from '../src/services/keepalive.js';

// A tiny .env reader. Importing src/config.js would run assertEnv and exit, and
// this script needs to report the problem rather than die on it.
function readEnvFile() {
  const values = { ...process.env };
  if (!existsSync('.env')) return values;
  for (const line of readFileSync('.env', 'utf8').split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (!match) continue;
    if (values[match[1]] !== undefined) continue; // a real env var wins
    values[match[1]] = match[2].replace(/^["']|["']$/g, '').trim();
  }
  return values;
}

const env = readEnvFile();
const failures = [];
const warnings = [];
const notes = [];

const hostFlag = (() => {
  const index = process.argv.indexOf('--host');
  return index === -1 ? null : String(process.argv[index + 1] ?? '').toLowerCase();
})();

// ---------------------------------------------------------------- required
for (const key of ['DISCORD_TOKEN', 'CLIENT_ID', 'OWNER_DISCORD_ID']) {
  if (!env[key]) failures.push(`${key} is empty.`);
}

if (!env.DISCORD_CLIENT_SECRET) {
  warnings.push(
    'DISCORD_CLIENT_SECRET is empty, so nobody can sign in. The process still starts and serves a setup ' +
      'page; the bot itself is unaffected.',
  );
}

// A local address is fine for one machine but wrong for a hosted deploy: the
// keepalive has nothing public to ping and every link the bot hands out is
// unreachable from outside. Saying that here is more useful than discovering it
// from a broken link in Discord.
if (env.DASHBOARD_BASE_URL && !String(env.DASHBOARD_BASE_URL).startsWith('http')) {
  failures.push('DASHBOARD_BASE_URL must start with http:// or https://.');
}

if (env.OWNER_DISCORD_ID && !/^\d{17,20}$/.test(env.OWNER_DISCORD_ID)) {
  failures.push('OWNER_DISCORD_ID is not a Discord user id (17-20 digits). Nobody could activate a server.');
}

// ------------------------------------------------------------ public address
const base = String(env.DASHBOARD_BASE_URL ?? '').replace(/\/$/, '');
const isHttps = base.startsWith('https://');

if (!base) {
  failures.push('DASHBOARD_BASE_URL is empty. Sign-in and every link the bot hands out need it.');
} else {
  const keepalive = keepaliveTarget({
    dashboardBaseUrl: base,
    publicSiteUrl: env.PUBLIC_SITE_URL,
  });

  if (!keepalive.url) {
    warnings.push(
      `The bot cannot keep itself awake: ${keepalive.reason}. ` +
        'On a host that sleeps idle services, set DASHBOARD_BASE_URL to the public https address.',
    );
  } else {
    notes.push(`Keepalive will ping ${keepalive.url} every four minutes.`);
  }

  if (base.startsWith('http://') && !/^http:\/\/(127\.0\.0\.1|localhost)/.test(base)) {
    warnings.push(
      'DASHBOARD_BASE_URL is http. Discord sign-in needs https in production, or the session cookie is ' +
        'not sent back and sign-in loops.',
    );
  }

  const redirect = String(env.REDIRECT_URI ?? '').trim() || `${base}/callback`;
  try {
    const parsed = new URL(redirect);
    if (parsed.pathname !== '/callback') {
      warnings.push(`REDIRECT_URI should end in /callback. It is ${redirect}.`);
    }
    if (parsed.origin !== new URL(base).origin && env.REDIRECT_URI) {
      notes.push(`REDIRECT_URI uses a different origin (${parsed.origin}) than DASHBOARD_BASE_URL.`);
    }
  } catch {
    failures.push(`REDIRECT_URI is not a URL: ${redirect}`);
  }

  notes.push(`Add this exact redirect in the Developer Portal: ${redirect}`);
}

// ------------------------------------------------------------------ hosting
if (!env.DATABASE_URL) {
  warnings.push(
    'DATABASE_URL is empty, so state is the JSON file under DATA_DIR. On a host with an ephemeral disk, ' +
      'that is lost on every deploy. Mount a volume or use PostgreSQL.',
  );
} else {
  notes.push('DATABASE_URL is set, so state survives a redeploy.');
}

if (hostFlag === 'render' || hostFlag === 'railway' || hostFlag === 'fly') {
  notes.push(
    `${hostFlag} gives a single instance here. Do not scale it to more than one: two processes would answer ` +
      'the same Discord events twice, which double-posts and double-punishes.',
  );
}

// ------------------------------------------------------------------- report
const line = (label, items, symbol) => {
  if (!items.length) return;
  console.log(`\n${label}`);
  for (const item of items) console.log(`  ${symbol} ${item}`);
};

line('Will not work:', failures, 'x');
line('Risky:', warnings, '!');
line('Checks:', notes, '-');

if (!failures.length && !warnings.length) console.log('\nNo problems found.');
console.log();

process.exitCode = failures.length ? 1 : 0;
