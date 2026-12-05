/**
 * Cloudflare Tunnel support.
 *
 * The dashboard is served by the bot process, so publishing it means exposing
 * *this machine* over HTTPS. Cloudflare Tunnel does that without opening a port or
 * paying for a host: `cloudflared` makes an outbound connection to Cloudflare, and
 * Cloudflare forwards requests back down it.
 *
 * Cloudflare Pages is a different product and cannot help here. Pages serves
 * static files; a bot has to stay running and answer a gateway, so a static host
 * can carry `site/` but never the dashboard or the bot itself.
 *
 * There are two tunnel modes, and they differ in one way that decides whether
 * sign-in works at all:
 *
 *   - **Quick tunnel** (`cloudflared tunnel --url ...`): no account, no setup, and
 *     a fresh `*.trycloudflare.com` hostname every time it starts. Fine for a look,
 *     useless for OAuth, because Discord requires the redirect URL to be registered
 *     character for character and this one changes on every restart.
 *
 *   - **Named tunnel**: one hostname that never changes, pointed at Cloudflare by a
 *     DNS record. That stable name can be registered in the Developer Portal, so
 *     sign-in works. This is the mode worth using.
 *
 * Everything here is pure so it can be tested without spawning anything.
 */
import { readFileSync } from 'node:fs';

/** Matches the hostname cloudflared prints for a quick tunnel. */
const QUICK_TUNNEL = /https:\/\/([a-z0-9][a-z0-9-]*\.trycloudflare\.com)\b/i;

/**
 * Pull the public URL out of cloudflared's log output.
 *
 * cloudflared writes the quick-tunnel address inside an ASCII box:
 *
 *   |  Your quick Tunnel has been created! Visit it at ...  |
 *   |  https://pens-phillips-wise-built.trycloudflare.com   |
 *
 * There is no machine-readable output for it, so the box is parsed. A named
 * tunnel prints nothing to parse, because its hostname comes from configuration.
 *
 * @returns {string|null} the https URL, or null when this is not a quick tunnel
 */
export function parseTunnelUrl(output) {
  const match = QUICK_TUNNEL.exec(String(output ?? ''));
  return match ? `https://${match[1].toLowerCase()}` : null;
}

/** True when a URL is a Cloudflare quick tunnel, which rotates on every start. */
export function isQuickTunnel(url) {
  try {
    return new URL(String(url)).hostname.toLowerCase().endsWith('.trycloudflare.com');
  } catch {
    return false;
  }
}

/**
 * The exact OAuth redirect for a public address, and whether it can work.
 *
 * Discord compares the redirect sent at sign-in against the registered list. A
 * quick tunnel can still be used for *viewing* the dashboard, but signing in needs
 * that day's hostname registered first, and it is gone the next restart. Saying so
 * here is better than a person granting access and then landing on an error page.
 */
export function oauthPlan(publicUrl) {
  const base = String(publicUrl ?? '').replace(/\/$/, '');
  if (!base) return { redirect: null, stable: false, note: 'No public address yet.' };

  let parsed;
  try {
    parsed = new URL(base);
  } catch {
    return { redirect: null, stable: false, note: `"${base}" is not a URL.` };
  }

  const redirect = `${parsed.origin}/callback`;
  if (isQuickTunnel(base)) {
    return {
      redirect,
      stable: false,
      note:
        'Quick-tunnel hostnames change on every restart, so Discord sign-in only works if this exact ' +
        'URL is registered and the tunnel is not restarted. Use a named tunnel for a stable address.',
    };
  }

  return {
    redirect,
    stable: true,
    note: `Register ${redirect} in the Developer Portal once; it will keep working.`,
  };
}

/**
 * What to say about a CNAME parked at a non-Cloudflare DNS host.
 *
 * A named tunnel needs `dashboard.example.com` to resolve to
 * `<tunnel-id>.cfargotunnel.com`. Cloudflare's `tunnel route dns` only edits zones
 * Cloudflare hosts. This owner's zone is on DNSHE, so the record is made by hand;
 * that works, because Cloudflare only cares that the CNAME points at the tunnel.
 */
export function namedTunnelDnsRecord({ hostname, tunnelId }) {
  if (!hostname || !tunnelId) return null;
  return {
    type: 'CNAME',
    name: hostname,
    target: `${tunnelId}.cfargotunnel.com`,
    proxied: true,
  };
}

/** Where the running tunnel's state is written, so the dashboard can read it. */
export const TUNNEL_STATE_FILE = 'tunnel.json';

/**
 * A tunnel URL is only trustworthy for a short while.
 *
 * Quick tunnels are torn down when cloudflared exits, so a stale file would hand
 * out a dead link. Ten minutes is generous for a dashboard reload and short enough
 * that a dead link is not shown for long.
 */
export const TUNNEL_STATE_TTL_MS = 10 * 60_000;

/** Turn a written state record into the URL to show, or null when it is stale. */
export function liveTunnelUrl(state, now = Date.now()) {
  if (!state || typeof state.url !== 'string') return null;
  if (!Number.isFinite(state.at)) return null;
  if (now - state.at > TUNNEL_STATE_TTL_MS) return null;
  return state.url;
}

/**
 * Read the tunnel state file, if there is a fresh one.
 *
 * Kept here rather than in the dashboard so the file name and the staleness rule
 * live in one place: a page that showed a stale quick-tunnel hostname would send
 * people to a dead address, which is worse than showing nothing.
 *
 * @param {object} [options]
 * @param {string} [options.file]
 * @param {() => number} [options.now]
 * @param {(file: string) => string} [options.read]
 */
export function readTunnelState({ file = TUNNEL_STATE_FILE, now = Date.now, read } = {}) {
  try {
    const text = read ? read(file) : readFileSync(file, 'utf8');
    const state = JSON.parse(text);
    const url = liveTunnelUrl(state, now());
    if (!url) return null;
    return { ...state, url };
  } catch {
    // No tunnel is the normal case, so a missing file is not an error.
    return null;
  }
}
