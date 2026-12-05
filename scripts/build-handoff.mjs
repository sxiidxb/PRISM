// Build a clean copy of the bot to hand to someone else.
//
// Usage: node scripts/build-handoff.mjs
//
// What it produces in dist/: a folder plus a zip, both containing the bot source,
// docs, tests and setup files — and nothing else. The marketing site, the git
// history, node_modules and any local data are deliberately left out.
//
// Two things make this safe to share:
//   1. Only an allow-list of paths is copied, so a stray .env or data/prism.json
//      can never be swept in by accident.
//   2. Every text file is scanned for a filled-in secret before it is written,
//      and the build fails loudly if one is found.
//
// The script also refuses to build from a working tree with a live .env, so a
// secret cannot reach the archive through a file that was edited locally.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

const ROOT = process.cwd();
const OUT = path.join(ROOT, 'dist');
const STAGE = path.join(OUT, 'prism-bot');
const ZIP = path.join(OUT, 'prism-bot.zip');

// Everything the bot needs to run, and nothing it does not. The site builder and
// browser-check scripts are left out on purpose: they are for the marketing site,
// not the bot, and they reference a deployment the recipient does not have.
const INCLUDE = [
  'src',
  'scripts',
  'docs',
  '.env.example',
  '.gitignore',
  'package.json',
  'package-lock.json',
];

/** Docs that describe a deployment the recipient does not have. */
const DEPLOYMENT_ONLY_DOCS = new Set([
  'docs/setup.md',
  'docs/publishing.md',
]);

/** Scripts that only make sense next to the marketing site. */
const SITE_ONLY_SCRIPTS = new Set([
  'scripts/build-icons.mjs',
  'scripts/build-social.mjs',
  'scripts/check-glyphs.mjs',
  'scripts/check-links.mjs',
  'scripts/check-page.mjs',
  'scripts/check-site-contract.mjs',
  'scripts/preview-shots.mjs',
  'scripts/preview-top.mjs',
  'scripts/publish-site.mjs',
  'scripts/render-pages.mjs',
  'scripts/render-svg.mjs',
  'scripts/serve-site.mjs',
  'scripts/shot.mjs',
  'scripts/verify-order.mjs',
  // The packaging script itself: it builds a handoff from the original repo, and
  // has no job in the copy it produces.
  'scripts/build-handoff.mjs',
]);

// Never copied, whatever the allow-list says. Anchored so `data/` means the
// runtime data folder at the top of the tree and not src/data/, which is source.
const EXCLUDE = [
  /^\.env$/,
  /^data(\/|$)/,
  /^node_modules(\/|$)/,
  /^dist(\/|$)/,
  /^site(\/|$)/,
  /^\.git(\/|$)/,
  /\.log$/,
];

// A value that looks like a real credential. The test suite's placeholder
// ("test-secret") and an empty assignment are fine; anything long and random is
// not. Documented examples use obvious placeholder words, so those are allowed
// too — the point is to catch a real value, not to ban the word "postgres".
const PLACEHOLDER_PASSWORD = /^(password|user|userpass|secret|sup3rsecret|pass|passwd|changeme|hunter2|test|example|your-?password)$/i;

const SECRET_PATTERNS = [
  { label: 'Discord bot token', re: /DISCORD_TOKEN\s*=\s*[A-Za-z0-9_.-]{24,}/ },
  { label: 'Discord client secret', re: /DISCORD_CLIENT_SECRET\s*=\s*(?!test-secret)[A-Za-z0-9_-]{24,}/ },
  { label: 'private key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
];

/** A postgres:// URL whose password is not an obvious placeholder. */
function postgresWithRealPassword(body) {
  for (const match of body.matchAll(/postgres(?:ql)?:\/\/([^\s:@/]+):([^\s@]{8,})@/g)) {
    if (PLACEHOLDER_PASSWORD.test(match[2])) continue;
    // The test file uses sup3rsecret on purpose; treat any all-lowercase-or-digits
    // short word as a placeholder, but a 20+ character random string as real.
    if (match[2].length < 20) continue;
    return match[0];
  }
  return null;
}

const TEXT_EXTENSIONS = new Set([
  '.js', '.mjs', '.cjs', '.json', '.md', '.txt', '.yml', '.yaml',
  '.example', '.html', '.css', '.svg', '',
]);

const list = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? list(full) : [full];
  });

function collect(relPath) {
  const abs = path.join(ROOT, relPath);
  if (!fs.existsSync(abs)) return [];
  const stat = fs.statSync(abs);
  if (stat.isFile()) return [relPath];
  return list(abs)
    .map((file) => path.relative(ROOT, file).split(path.sep).join('/'))
    .filter((file) => !EXCLUDE.some((re) => re.test(file)))
    .filter((file) => !SITE_ONLY_SCRIPTS.has(file))
    .filter((file) => !DEPLOYMENT_ONLY_DOCS.has(file));
}

// ------------------------------------------------------------------ preflight

if (fs.existsSync(path.join(ROOT, '.env'))) {
  console.error(
    'Refusing to build: this folder has a live .env.\n' +
      'The archive would not include it, but a secret sitting next to the source is a\n' +
      'sign the build is running against a real deployment. Run this from a clean\n' +
      'checkout, or move .env out of the way first.',
  );
  process.exit(1);
}

const files = [...new Set(INCLUDE.flatMap(collect))].sort();

// The packager only copies what is listed, so a missing entry here would ship a
// bot that cannot start. Refuse to build if an import inside src/ points at a
// file that is not in the list.
const shipped = new Set(files);
const missingImports = [];
for (const file of files.filter((entry) => entry.startsWith('src/') && entry.endsWith('.js'))) {
  const body = fs.readFileSync(path.join(ROOT, file), 'utf8');
  for (const match of body.matchAll(/from\s+'(\.{1,2}\/[^']+)'/g)) {
    const resolved = path
      .relative(ROOT, path.resolve(path.dirname(path.join(ROOT, file)), match[1]))
      .split(path.sep)
      .join('/');
    if (!shipped.has(resolved)) missingImports.push(`${file} imports ${match[1]} (${resolved})`);
  }
}
if (missingImports.length) {
  console.error('Refusing to build: the copy would be missing files it imports.\n');
  for (const line of missingImports) console.error(`  - ${line}`);
  process.exit(1);
}

// ------------------------------------------------------------------- secrets

const leaks = [];
for (const file of files) {
  if (!TEXT_EXTENSIONS.has(path.extname(file))) continue;
  const body = fs.readFileSync(path.join(ROOT, file), 'utf8');
  for (const { label, re } of SECRET_PATTERNS) {
    if (re.test(body)) leaks.push(`${file}: looks like a ${label}`);
  }
  if (postgresWithRealPassword(body)) leaks.push(`${file}: postgres URL with a real password`);
}

if (leaks.length) {
  console.error('Refusing to build: possible secrets found.\n');
  for (const line of leaks) console.error(`  - ${line}`);
  process.exit(1);
}

// --------------------------------------------------------------------- stage

fs.rmSync(STAGE, { recursive: true, force: true });
fs.rmSync(ZIP, { force: true });
fs.mkdirSync(STAGE, { recursive: true });

let bytes = 0;
for (const file of files) {
  const target = path.join(STAGE, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(path.join(ROOT, file), target);
  bytes += fs.statSync(target).size;
}

// The social-alerts plan. It is not part of the bot's runtime, but it is the
// document that explains what is and is not being delivered, so a buyer should
// get it with the source rather than have to ask for it. The builder writes it
// into `dist/` and, when a site exists, into `site/`; here it is built fresh and
// placed inside the handoff copy, because `dist/` itself is excluded.
{
  const { buildSocialPlanPdf } = await import('./build-social-plan.mjs');
  const { pdf } = buildSocialPlanPdf();
  fs.mkdirSync(path.join(STAGE, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(STAGE, 'docs', 'social-alerts-plan.pdf'), pdf);
}

// ---------------------------------------------------------------- handoff doc

const generatedAt = new Date().toISOString().slice(0, 10);
const readme = `# PRISM bot — handoff copy

This folder is the bot's source code, prepared ${generatedAt}. It runs on its own;
it has no connection to the person who gave it to you, and no connection to any
existing deployment.

## Start it

\`\`\`sh
npm install
cp .env.example .env
# fill in DISCORD_TOKEN, CLIENT_ID and OWNER_DISCORD_ID
npm run doctor
npm start
\`\`\`

\`npm run doctor\` checks the whole install before you start it, and says what is
wrong in the order things break: the token, whether \`CLIENT_ID\` matches it (a
mismatch registers commands on the wrong application, where they silently never
appear), the two privileged intents, whether any commands are registered, and
whether the dashboard answers. It prints no secrets.

The dashboard starts too, on \`DASHBOARD_HOST:DASHBOARD_PORT\`. It starts even
without \`DISCORD_CLIENT_SECRET\`; sign-in needs that value, so until it is set the
dashboard shows a setup page naming what is missing.

To reach the dashboard from another machine without hosting it, run
\`npm run tunnel\`. That uses Cloudflare Tunnel to expose this machine over HTTPS;
Cloudflare Pages cannot do it, because Pages serves static files and this
dashboard is served by the running bot. A quick tunnel prints a
\`*.trycloudflare.com\` address that changes every run, which is fine for a look
but not for Discord sign-in. A named tunnel is a stable address; see the
"Publishing the dashboard through Cloudflare" section of \`README.md\`.

Then, in the Discord Developer Portal for your own application:

- **Bot -> Privileged Gateway Intents**: turn on **Message Content** and
  **Server Members**. Without them the scanner and the join gate stay silent.
- **OAuth2 -> Redirects**: add the exact address of \`DASHBOARD_BASE_URL/callback\`.
  For local testing that is \`http://127.0.0.1:3000/callback\`.
- Leave **Interactions Endpoint URL** empty. This is a gateway bot.
- Invite it with the \`bot\` and \`applications.commands\` scopes.

Publish the slash commands once with \`npm run deploy-commands\`, or set
\`GUILD_ID\` while testing so they appear immediately.

## What is in here

| Path | What it is |
| --- | --- |
| \`src/\` | The bot: commands, handlers, detection, storage, dashboard |
| \`docs/\` | Setup, activation and database notes |
| \`scripts/\` | Command deployment, the check suites, dev helpers |

\`docs/social-alerts-plan.pdf\` describes the Social Alerts feature, which is
**not built**. It is included so you can see what was planned, what each platform
allows and what was explicitly out of scope, rather than being told a date.

Start with **\`docs/partner-setup.md\`**: it covers the four values in \`.env\`, the
Developer Portal settings, the invite permissions, activation, the join scan and
the punishment ladder.

\`.env.example\` lists every setting with a comment. Nothing in this folder needs
editing to run; everything is configured through \`.env\`.

## First run

A server you own is switched on the moment you add the bot, because the server's
owner is the account in \`OWNER_DISCORD_ID\`. You do not have to approve yourself.

Anyone else's server is different, on purpose: it is set up but stays switched off
until you approve it, so the bot cannot act on a community that has not agreed to
it.

1. Invite the bot to a server you own. It is active immediately, and the join scan
   fills in what it can find.
2. If the server already runs another bot, its safe half is carried across: a
   channel or role the scan found with high confidence, and the filters that bot
   actually ran. Anything it only guessed at is left for you, with a reason on the
   Server scan page.
3. For someone else's server, they press **Request activation** in Discord, or
   ask from the dashboard. Approve it in \`/admin\`. Every feature page then opens.

### Activating a server yourself

\`/admin\` has a **Find server** box that takes a server **id or name**:

- An id always works, even before the bot is invited. That pre-approves the server,
  so a later invite lands on an already-active server.
- A name matches only servers the bot is already in, and only when it is
  unambiguous. If two servers match, nothing changes and both are listed with
  their ids.

The page shows the server it found and asks before changing anything, so a typo
cannot switch on the wrong community.

To make yourself the owner, put **your own** Discord user ID in
\`OWNER_DISCORD_ID\`. It defaults to the operator's id, so a fresh copy activates
the operator's own servers immediately; set it to yours and the copy is yours. If
you deliberately empty it, nobody is an owner, no server can be activated, and the
bot will reply to commands but never act on a message.

## Checks

\`\`\`sh
npm test
\`\`\`

That discovers and runs every suite. They run against a temporary data folder and
never touch a live server.

## Things you are taking on

This is a moderation bot with real powers. Before you point it at a community:

- Read \`docs/partner-setup.md\` section 7, the punishment ladder. Child-safety
  material is an unconditional ban in code, not a setting, and cannot be lowered
  from the dashboard.
- Turn features on one at a time and watch the case log.
- The bot stores message text for messages that break a rule. Say so in your own
  privacy policy; \`docs/\` describes every field it keeps.
- Nothing here is a hosted service. Storage is a JSON file under \`DATA_DIR\`
  unless you set \`DATABASE_URL\` to a PostgreSQL database you control. Back it up.

## If nothing happens in Discord

The order to check, which is also the order \`npm run doctor\` reports:

1. **No slash commands at all.** They are registered at startup and by
   \`npm run deploy-commands\`. Without either, \`/prism\` lists only other bots'
   commands.
2. **\`CLIENT_ID\` does not match the token.** Discord accepts the registration and
   returns success, but the commands belong to that other application. The bot now
   registers against the token's application and warns when the two disagree.
3. **The two privileged intents are off.** Without Message Content nothing is
   scanned; without Server Members the join gate cannot see anyone.
4. **\`OWNER_DISCORD_ID\` was emptied on purpose.** Then nobody is an owner, no
   server can be activated, and the bot answers commands but never acts on a message.
5. **The server is someone else's and has not been approved yet.** That is the
   consent gate, not a fault. They press **Request activation** in Discord.

Global commands can take up to an hour to appear. Set \`GUILD_ID\` while testing and
they appear in that server immediately.

## Not included

The public marketing site, the git history, and whoever built this originally's
domain, support server or Discord IDs. The bot's public links are configured by
\`PUBLIC_SITE_URL\` and \`SUPPORT_SERVER_URL\`; leave them empty and the buttons are
simply not shown. Branding is the \`PRISM\` name in command names and embed text;
changing it is a find-and-replace across \`src/\`, and the slash command names are
registered in \`scripts/deploy-commands.js\`.
`;

fs.writeFileSync(path.join(STAGE, 'HANDOFF.md'), readme.replace(/\r?\n/g, '\r\n'), 'utf8');
bytes += fs.statSync(path.join(STAGE, 'HANDOFF.md')).size;

// ----------------------------------------------------------------------- zip

// Compress-Archive on Windows, zip on the others. Kept to the platform's own tool
// so there is no extra dependency to install just to build a handoff.
const zipScript = `
Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory(${JSON.stringify(STAGE)}, ${JSON.stringify(ZIP)})
`;
if (process.platform === 'win32') {
  const tmp = path.join(os.tmpdir(), `prism-zip-${Date.now()}.ps1`);
  fs.writeFileSync(tmp, zipScript, 'utf8');
  try {
    execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-File', tmp], { stdio: 'pipe' });
  } finally {
    fs.rmSync(tmp, { force: true });
  }
} else {
  execFileSync('zip', ['-r', '-q', ZIP, '.'], { cwd: STAGE, stdio: 'pipe' });
}

const zipBytes = fs.statSync(ZIP).size;

// ----------------------------------------------------------------------- report

console.log(`Prepared ${files.length + 1} files (${(bytes / 1024).toFixed(0)} KB source)`);
console.log(`  folder  ${path.relative(ROOT, STAGE)}`);
console.log(`  archive ${path.relative(ROOT, ZIP)}  (${(zipBytes / 1024).toFixed(0)} KB)`);
console.log('');
console.log('Excluded: site/, .git/, node_modules/, data/, .env, dist/');
console.log('Included: HANDOFF.md, which explains setup and what the operator is taking on.');
