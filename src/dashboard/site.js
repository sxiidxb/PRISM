/**
 * Serve the marketing site from the bot itself.
 *
 * Why this exists rather than leaving the site on GitHub Pages:
 *
 * The dashboard lived on its own subdomain, `dashboard.example.com`, which pointed
 * at a different host from the marketing site. That made two DNS records and two
 * TLS certificates to keep right, and when the subdomain was pointed at Pages
 * instead of the bot, every dashboard link 404'd. Serving the site from the same
 * process as the dashboard removes the class of problem: one address, one record,
 * one certificate, and `/dashboard.html` is a route on the same origin as the
 * pages that link to it.
 *
 * It is deliberately optional. `site/` is not shipped in the source-code handoff,
 * so when the folder is missing every route here reports unavailable and the
 * dashboard falls back to its own sign-in page. A copy of the bot still runs.
 */
import { createReadStream, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { log } from '../util/log.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** The repository's `site/` folder, next to `src/`. */
export const SITE_DIR = path.resolve(HERE, '..', '..', 'site');

/**
 * Files that are served. An allow-list, not a directory walk: these are the only
 * paths the site actually links to, and a fixed list cannot be tricked into
 * reading `../../.env` with an encoded traversal.
 */
const CONTENT_TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.ico', 'image/x-icon'],
  ['.txt', 'text/plain; charset=utf-8'],
  ['.xml', 'application/xml; charset=utf-8'],
  ['.webmanifest', 'application/manifest+json'],
]);

/**
 * Pages that are always reachable without a session. Everything else under
 * `/assets/` is a file the pages load.
 */
const PAGES = new Set([
  'index.html',
  'features.html',
  'questions.html',
  'terms.html',
  'privacy.html',
  'install.html',
  'robots.txt',
  'sitemap.xml',
  'favicon.ico',
  'styles.css',
  'main.js',
  'legal.css',
]);

/** GitHub Pages plumbing that must never be served as content. */
const NEVER = new Set(['CNAME', '.nojekyll']);

/**
 * Paths the dashboard owns, even if a file of the same name is dropped into
 * site/. `/dashboard.html` is a route that checks the session and sends a
 * signed-in person to their servers; a static file with that name would shadow
 * it and always look signed out.
 */
const ROUTE_OWNED = new Set(['dashboard.html']);

/** True when the site folder is present and looks complete enough to serve. */
export function siteAvailable(dir = SITE_DIR) {
  return existsSync(path.join(dir, 'index.html'));
}

/**
 * Work out the file behind a request path, or why there is none.
 *
 * Returns a reason rather than null so the caller can tell "this is not a site
 * path, let the dashboard handle it" from "this looks like a site path but the
 * file is gone".
 *
 * @returns {{ file: string|null, reason?: string, cache?: 'page'|'asset' }}
 */
export function resolveSiteFile(urlPath, dir = SITE_DIR) {
  if (!siteAvailable(dir)) return { file: null, reason: 'no site folder' };

  // Strip the query and any trailing slash, then normalise backslashes so a
  // crafted path cannot become a Windows separator.
  const clean = String(urlPath ?? '')
    .split('?')[0]
    .split('#')[0]
    .replaceAll('\\', '/')
    .replace(/^\/+/, '');

  const relative = clean === '' ? 'index.html' : clean;

  // Reject anything that walks upward or is absolute after normalising. This is
  // checked before touching the filesystem.
  const parts = relative.split('/');
  if (parts.some((part) => part === '..' || part === '.' || part === '')) {
    return { file: null, reason: 'unsafe path' };
  }

  const base = parts[parts.length - 1];
  if (NEVER.has(base) || parts.some((part) => NEVER.has(part))) {
    return { file: null, reason: 'not content' };
  }

  // Two shapes are allowed: a known top-level page, or a file under assets/.
  // A name the dashboard owns is always left for the dashboard.
  if (ROUTE_OWNED.has(relative)) return { file: null, reason: 'owned by the dashboard' };

  const isPage = parts.length === 1 && PAGES.has(relative);
  const isAsset = parts[0] === 'assets' && parts.length > 1;
  if (!isPage && !isAsset) return { file: null, reason: 'not a site path' };

  const extension = path.extname(relative).toLowerCase();
  if (!CONTENT_TYPES.has(extension)) return { file: null, reason: 'unsupported type' };

  const file = path.join(dir, ...parts);

  // Belt and braces: the joined path must still sit inside the site folder.
  const normalised = path.resolve(file);
  const rootWithSep = path.resolve(dir) + path.sep;
  if (!normalised.startsWith(rootWithSep)) return { file: null, reason: 'outside the site folder' };

  if (!existsSync(normalised) || !statSync(normalised).isFile()) {
    return { file: null, reason: 'missing file' };
  }

  return { file: normalised, cache: isAsset ? 'asset' : 'page' };
}

/** The Content-Type for a resolved file, or a safe default. */
export function contentTypeFor(file) {
  return CONTENT_TYPES.get(path.extname(String(file ?? '')).toLowerCase()) ?? 'application/octet-stream';
}

/**
 * The security policy for a marketing page.
 *
 * It is not the dashboard's policy. A marketing page is static and needs a
 * stylesheet, a script, images and inline style attributes; a dashboard page has
 * no business loading anything but its own form posts. Keeping them separate
 * means relaxing one never relaxes the other, which is the mistake that turns a
 * strict header into decoration.
 */
export const SITE_CSP = [
  "default-src 'none'",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "form-action 'self'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "object-src 'none'",
].join('; ');

/**
 * Stream one site file.
 *
 * Assets get a modest cache because their names are not content-hashed: a
 * long max-age would pin a stale stylesheet after an edit. Pages are not cached
 * at all, so a deploy is visible on the next load.
 */
export function sendSiteFile(res, { file, cache }) {
  res.setHeader('Content-Type', contentTypeFor(file));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader(
    'Cache-Control',
    cache === 'asset' ? 'public, max-age=300' : 'no-cache',
  );
  // Pages are not framed, and a marketing page never needs to be a popup.
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');

  createReadStream(file)
    .on('error', () => {
      if (!res.headersSent) res.statusCode = 500;
      res.end();
    })
    .pipe(res);
}

/**
 * Log once at startup whether the site will be served, because "the homepage is
 * missing" is otherwise only discovered by visiting it.
 */
export function describeSite(dir = SITE_DIR) {
  return siteAvailable(dir)
    ? `Site: serving ${dir} at /`
    : `Site: ${dir} is not present, so / falls back to the dashboard sign-in page.`;
}

export function logSiteStatus(dir = SITE_DIR) {
  log(describeSite(dir));
}
