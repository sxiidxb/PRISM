/**
 * Keeping the process awake and logged in.
 *
 * Two different problems look the same to a server owner: "the bot is offline".
 *
 *   1. The host put the process to sleep. Free tiers stop a service after a few
 *      minutes with no traffic, and waking it back up takes long enough that
 *      Discord shows the bot as offline. A request to our own /healthz every few
 *      minutes is traffic, so the process is never idle long enough to stop.
 *
 *   2. Discord was unreachable when the bot started, or the connection dropped.
 *      discord.js reconnects on its own once a session exists, but a failed first
 *      login used to exit the process. On a host that does not restart it, that
 *      means offline until someone notices. Retrying with a growing wait fixes
 *      the transient cases (DNS blip, host network still coming up).
 *
 * Neither is a substitute for a host that actually keeps a process running. They
 * only remove the two ways a working process still ends up offline.
 */
import { log, warn } from '../util/log.js';

/** How often to touch our own health endpoint. */
export const KEEPALIVE_INTERVAL_MS = 4 * 60_000;

/** Waits between login attempts. Six tries covers roughly four minutes. */
export const LOGIN_BACKOFF_MS = [5_000, 10_000, 20_000, 30_000, 45_000, 60_000];

/**
 * Decide whether a keepalive is possible, and where it should point.
 *
 * Only an http(s) URL makes sense. A localhost URL is useless because a sleeping
 * host is not listening on it from outside, so it is refused with a reason rather
 * than silently pinging into the void.
 *
 * @returns {{ url: string|null, reason?: string }}
 */
export function keepaliveTarget({ dashboardBaseUrl, publicSiteUrl = '' } = {}) {
  const candidate = String(publicSiteUrl || dashboardBaseUrl || '').trim();
  if (!candidate) return { url: null, reason: 'no dashboard URL is configured' };

  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    return { url: null, reason: `"${candidate}" is not a URL` };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { url: null, reason: 'the URL is not http or https' };
  }

  const local = ['localhost', '127.0.0.1', '::1', '0.0.0.0'].includes(parsed.hostname);
  if (local) {
    return { url: null, reason: 'the URL is local, so nothing outside can reach it to keep it awake' };
  }

  return { url: `${parsed.origin}/healthz` };
}

/**
 * Start the self-ping. Returns a stop function, so shutdown stays clean.
 *
 * A failed ping is not reported every time: a host that is down for a minute
 * would otherwise fill the log with the same line. It is mentioned once, then
 * again only when a ping succeeds after a failure.
 */
export function startKeepalive({ url, intervalMs = KEEPALIVE_INTERVAL_MS, fetchImpl = fetch, onError } = {}) {
  if (!url) return () => {};

  let stopped = false;
  let failing = false;

  const tick = async () => {
    if (stopped) return;
    try {
      const res = await fetchImpl(url, {
        method: 'GET',
        headers: { 'user-agent': 'PRISM-keepalive' },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok && !failing) {
        failing = true;
        warn(`Keepalive got ${res.status} from ${url}. The bot is up, but the dashboard may not be.`);
      } else if (res.ok && failing) {
        failing = false;
        log('Keepalive recovered.');
      }
    } catch (err) {
      if (!failing) {
        failing = true;
        const message = err?.message ?? String(err);
        warn(`Keepalive could not reach ${url}: ${message}`);
        onError?.(err);
      }
    }
  };

  // The first ping waits one interval: at startup the process is busy logging in
  // and registering commands, and a ping then would compete with that for nothing.
  const timer = setInterval(tick, intervalMs);
  timer.unref?.();

  return () => {
    stopped = true;
    clearInterval(timer);
  };
}

/**
 * Log in, retrying transient failures.
 *
 * `shouldRetry` decides which errors are worth another attempt. The caller passes
 * it because only it can tell a bad token (fatal, and retrying hides it) from a
 * network error (worth waiting out).
 *
 * @param {() => Promise<unknown>} login
 * @param {object} [options]
 * @param {number[]} [options.backoffMs]
 * @param {(err: Error) => boolean} [options.shouldRetry]
 * @param {(ms: number, err: Error, attempt: number) => void} [options.onRetry]
 */
export async function loginWithRetry(
  login,
  {
    backoffMs = LOGIN_BACKOFF_MS,
    shouldRetry = () => true,
    onRetry = () => {},
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  } = {},
) {
  let lastError;

  for (let attempt = 0; attempt <= backoffMs.length; attempt += 1) {
    try {
      return await login();
    } catch (err) {
      lastError = err;
      const canRetry = attempt < backoffMs.length && shouldRetry(err);
      if (!canRetry) break;
      const wait = backoffMs[attempt];
      onRetry(wait, err, attempt + 1);
      await sleep(wait);
    }
  }

  throw lastError;
}
