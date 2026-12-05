import 'dotenv/config';
import path from 'node:path';

const dataDir = process.env.DATA_DIR?.trim() || './data';
const dashboardPort = Number(process.env.DASHBOARD_PORT ?? 3000);
const dashboardHost = process.env.DASHBOARD_HOST?.trim() || '127.0.0.1';

/**
 * The address a browser can actually open.
 *
 * Binding to 0.0.0.0 is correct on a host: it listens on every interface. It is
 * not an address you can type into a browser, and Discord will not accept it as an
 * OAuth redirect, so it is never used to build one. Local work therefore gets
 * http://127.0.0.1:PORT even when the socket is bound wide.
 */
const browserHost = !dashboardHost || dashboardHost === '0.0.0.0' || dashboardHost === '::' ? '127.0.0.1' : dashboardHost;

/**
 * The account that owns this deployment.
 *
 * It defaults to the operator's ID rather than to empty, because "nobody is an
 * owner" is a silent failure: the bot runs, commands work, and activation is
 * impossible with no explanation. OWNER_DISCORD_ID still overrides it, so a copy
 * of this repository given to a buyer is owned by the buyer.
 */
const DEFAULT_OWNER_ID = '1052909930073567232';

/**
 * Run the dashboard without a public address.
 *
 * `local` is true when DASHBOARD_BASE_URL points at this machine. It changes two
 * things: the OAuth redirect is the local address, and the bot does not try to
 * keep a public host awake. Everything else - sign-in, activation, every page -
 * works the same, because the site is served by this process.
 */
const configuredBase = process.env.DASHBOARD_BASE_URL?.trim().replace(/\/$/, '') || '';
const localBase = browserHost === '127.0.0.1' ? `http://127.0.0.1:${dashboardPort}` : `http://${browserHost}:${dashboardPort}`;
const dashboardBaseUrl = configuredBase || localBase;

const isLocalUrl = (value) => {
  try {
    const host = new URL(value).hostname;
    return ['localhost', '127.0.0.1', '::1', '0.0.0.0'].includes(host);
  } catch {
    return false;
  }
};

export const env = {
  token: process.env.DISCORD_TOKEN?.trim() || '',
  clientId: process.env.CLIENT_ID?.trim() || '',
  clientSecret: process.env.DISCORD_CLIENT_SECRET?.trim() || '',
  guildId: process.env.GUILD_ID?.trim() || '',
  ownerId: process.env.OWNER_DISCORD_ID?.trim() || DEFAULT_OWNER_ID,
  dataDir,
  dataFile: path.resolve(dataDir, 'prism.json'),
  // When set, all state lives in PostgreSQL instead of the JSON file. Empty
  // means the file backend stays in charge, which is the current deployment.
  databaseUrl: process.env.DATABASE_URL?.trim() || '',
  dashboardPort,
  dashboardHost,
  // True when this dashboard is meant to be opened on this machine, not published.
  // The pages behave the same; the difference is honesty in the logs and the
  // OAuth redirect, which must be an address a browser can reach.
  dashboardLocal: isLocalUrl(dashboardBaseUrl),
  dashboardBaseUrl,
  // The exact address Discord sends the browser back to. Defaults to
  // DASHBOARD_BASE_URL/callback but can be set on its own when a proxy, a
  // custom domain or a path prefix makes the two differ.
  redirectUri: process.env.REDIRECT_URI?.trim() || '',
  // Secret used to sign the session cookie. Optional: the in-memory session
  // store is already keyed by a random id, so this only matters when sessions
  // need to survive a restart on a platform without sticky memory.
  sessionSecret: process.env.SESSION_SECRET?.trim() || '',

  // The public website the bot links to. Empty by default: a copy of the code
  // should not point at somebody else's marketing site or support server.
  publicSiteUrl: (process.env.PUBLIC_SITE_URL?.trim() || '').replace(/\/$/, ''),
  supportServerUrl: process.env.SUPPORT_SERVER_URL?.trim() || '',
};

/**
 * Which settings the bot needs before it can connect at all.
 *
 * Separated from `assertEnv` so the process can start the dashboard first and
 * report what is missing on that page, instead of dying with a bare console
 * message and nothing to click.
 */
export function missingEnv() {
  const missing = [];
  if (!env.token) missing.push('DISCORD_TOKEN');
  if (!env.clientId) missing.push('CLIENT_ID');
  return missing;
}

/** A one-line sentence naming what is missing, or null when nothing is. */
export function describeMissing() {
  const missing = missingEnv();
  if (!missing.length) return null;
  return `Missing ${missing.join(' and ')} in .env.`;
}

export function assertEnv() {
  const missing = missingEnv();
  if (missing.length) {
    console.error(
      `Missing required environment values: ${missing.join(', ')}.\n` +
        'Copy .env.example to .env and fill them in.',
    );
    process.exit(1);
  }
  if (!/^[\w-]{20,}$/.test(env.token)) {
    console.warn('DISCORD_TOKEN does not look like a bot token. Double-check .env.');
  }
}
