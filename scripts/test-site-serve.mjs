// Serving the marketing site from the bot's own process.
//
// This is what removes the broken-subdomain class of bug: the site and the
// dashboard share one origin, so `/<face>/dashboard.html` is a route on the same
// host as the pages that link to it.
//
// The security-relevant half is resolveSiteFile: it must never return a file
// outside site/, however the path is spelled.
//
// Run: node scripts/test-site-serve.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  SITE_CSP,
  SITE_DIR,
  contentTypeFor,
  describeSite,
  resolveSiteFile,
  siteAvailable,
} from '../src/dashboard/site.js';

let passed = 0;
const ok = (label) => {
  passed += 1;
  console.log(`  ok  ${label}`);
};

// --------------------------------------------------- the real site resolves
{
  assert.ok(siteAvailable(), 'the repository site/ folder is found');
  assert.ok(siteAvailable() === true);

  const home = resolveSiteFile('/');
  assert.ok(home.file, 'the homepage resolves');
  assert.ok(home.file.endsWith('index.html'));
  assert.equal(home.cache, 'page', 'a page is not cached like an asset');

  const css = resolveSiteFile('/styles.css');
  assert.ok(css.file?.endsWith('styles.css'), 'a top-level stylesheet resolves');

  const logo = resolveSiteFile('/assets/logo/prism-mark.svg');
  assert.ok(logo.file?.endsWith('prism-mark.svg'), 'an asset resolves');
  assert.equal(logo.cache, 'asset', 'an asset is cached');

  // A query string is part of a URL, not a filename.
  const withQuery = resolveSiteFile('/styles.css?v=2');
  assert.ok(withQuery.file?.endsWith('styles.css'), 'a query string is ignored');
  ok('real site paths resolve to files');
}

// --------------------------------------------------------- not site paths
{
  for (const [urlPath, label] of [
    ['/guilds', 'a dashboard route'],
    ['/g/1420000000000000001', 'a guild page'],
    ['/admin', 'the owner panel'],
    ['/login', 'sign-in'],
    ['/healthz', 'the health endpoint'],
  ]) {
    const resolved = resolveSiteFile(urlPath);
    assert.equal(resolved.file, null, `${label} must not be served as a site file`);
  }
  ok('dashboard routes are left for the dashboard');
}

// --------------------------------------------------- traversal is refused
{
  const hostile = [
    '/../../.env',
    '/..%2f..%2f.env',
    '/assets/../../.env',
    '/assets/..%5c..%5c.env',
    '//etc/passwd',
    '/assets/logo/../../../../package.json',
    '/CNAME',
    '/.nojekyll',
    '/assets/../CNAME',
  ];

  for (const urlPath of hostile) {
    const resolved = resolveSiteFile(urlPath);
    assert.equal(resolved.file, null, `refused: ${urlPath}`);
  }

  // The literal backslash form matters on Windows, where it is a separator.
  assert.equal(resolveSiteFile('/assets\\..\\..\\.env').file, null, 'backslashes are refused');
  ok('every traversal form is refused before touching the filesystem');
}

// ------------------------------------------------ unknown types and files
{
  assert.equal(resolveSiteFile('/package.json').file, null, 'a non-site file at the root is refused');
  assert.equal(resolveSiteFile('/assets/logo/prism-mark.exe').file, null, 'an unknown extension is refused');
  assert.equal(resolveSiteFile('/nope.html').file, null, 'an unknown page is refused');
  assert.equal(resolveSiteFile('/nope.html').reason, 'not a site path');
  ok('only allow-listed pages and assets are served');
}

// ----------------------------------------------------------- content types
{
  assert.equal(contentTypeFor('/x/styles.css'), 'text/css; charset=utf-8');
  assert.equal(contentTypeFor('/x/app.js'), 'text/javascript; charset=utf-8');
  assert.equal(contentTypeFor('/x/a.svg'), 'image/svg+xml');
  assert.equal(contentTypeFor('/x/page.html'), 'text/html; charset=utf-8');
  assert.equal(contentTypeFor('/x/thing.bin'), 'application/octet-stream', 'unknown falls back safely');
  ok('content types are mapped explicitly, with a safe default');
}

// --------------------------------------------------------- a missing folder
{
  const empty = mkdtempSync(path.join(tmpdir(), 'prism-nosite-'));
  assert.equal(siteAvailable(empty), false, 'a folder without index.html is not a site');

  const resolved = resolveSiteFile('/', empty);
  assert.equal(resolved.file, null);
  assert.equal(resolved.reason, 'no site folder', 'and says why');
  assert.match(describeSite(empty), /not present/i, 'the log line explains the fallback');
  ok('a copy without site/ still starts, and the dashboard says so');
}

// -------------------------------------- a minimal site works, page by page
{
  const dir = mkdtempSync(path.join(tmpdir(), 'prism-site-'));
  writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>hi</title>');
  writeFileSync(path.join(dir, 'questions.html'), '<!doctype html><title>q</title>');
  mkdirSync(path.join(dir, 'assets'));
  writeFileSync(path.join(dir, 'assets', 'x.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));

  assert.equal(siteAvailable(dir), true);
  assert.ok(resolveSiteFile('/', dir).file?.endsWith('index.html'));
  assert.ok(resolveSiteFile('/questions.html', dir).file);
  assert.ok(resolveSiteFile('/assets/x.png', dir).file);
  assert.match(describeSite(dir), /serving/i);
  ok('a minimal site folder serves its pages and assets');
}

// ------------------------------------ a file cannot shadow a dashboard route
{
  const dir = mkdtempSync(path.join(tmpdir(), 'prism-shadow-'));
  writeFileSync(path.join(dir, 'index.html'), '<!doctype html>');
  // If someone drops this into site/, the static file must still lose to the
  // route: the route checks the session, the file would always look signed out.
  writeFileSync(path.join(dir, 'dashboard.html'), '<!doctype html><title>wrong</title>');

  const resolved = resolveSiteFile('/dashboard.html', dir);
  assert.equal(resolved.file, null, 'the dashboard route keeps the name');
  assert.equal(resolved.reason, 'owned by the dashboard');
  ok('a dashboard.html in the site folder cannot shadow the real route');
}

// ------------------------------------------------------- the policy itself
{
  // The marketing policy must allow its own script and stylesheet, and nothing
  // remote. A remote origin here would be the first place data left the site.
  assert.match(SITE_CSP, /script-src 'self'/);
  assert.match(SITE_CSP, /style-src 'self'/);
  assert.match(SITE_CSP, /default-src 'none'/);
  assert.match(SITE_CSP, /frame-ancestors 'none'/);
  assert.ok(!/https?:/.test(SITE_CSP), 'no remote origin is allowed');
  ok('the site policy is same-origin only');
}

// ------------------------------------- every page in the folder is served
{
  // Derived, not hard-coded: a new page that is not added to the server's
  // allow-list is a 404 on the bot-served site while working perfectly on GitHub
  // Pages, which is the kind of split-brain that takes a while to notice. Walking
  // the folder means adding a page is enough.
  const htmlFiles = readdirSync(SITE_DIR).filter((name) => name.endsWith('.html'));
  assert.ok(htmlFiles.length >= 5, 'the shipped site has its pages');

  for (const page of htmlFiles) {
    // The dashboard stub deliberately loses to the real route on this origin; it
    // exists for the static host. Everything else must be servable here.
    if (page === 'dashboard.html') continue;
    const resolved = resolveSiteFile(`/${page}`, SITE_DIR);
    assert.ok(resolved.file, `${page} is present and served`);
  }
  assert.ok(resolveSiteFile('/features.html', SITE_DIR).file, 'the generated feature list is served');
  ok('every page in the shipped folder is on the server allow-list');

  // The static copy of the site is what GitHub Pages serves until DNS points at
  // the bot. On that host nothing answers /dashboard.html, so the file is a plain
  // explanation with an Add button and the in-Discord activation route. The bot's
  // own route must still win on this origin - resolveSiteFile above proves that,
  // and this proves the stub is really there for the other host.
  const stubPath = path.join(SITE_DIR, 'dashboard.html');
  assert.ok(existsSync(stubPath), 'the static host has a /dashboard.html to serve');
  const stub = readFileSync(stubPath, 'utf8');
  assert.match(stub, /Request activation/, 'it points at the in-Discord way to ask');
  assert.match(stub, /oauth2\/authorize/, 'and still offers the invite');
  assert.match(stub, /noindex/, 'it is not something to find in search results');
  ok('the static dashboard stub explains itself instead of 404ing');
}

console.log(`\n${passed} checks passed.`);
