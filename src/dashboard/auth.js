import { env } from '../config.js';

const API = 'https://discord.com/api/v10';
const MANAGE_GUILD = 0x20n;
const ADMINISTRATOR = 0x8n;

/**
 * Send the user back to /guilds after Discord, which is where the server picker
 * lives. If the app is mounted on a different origin behind a proxy, set
 * DASHBOARD_BASE_URL and this still resolves.
 */
export function postLoginPath() {
  return '/guilds';
}

export function redirectUri() {
  // REDIRECT_URI wins when set, because a reverse proxy or a custom domain may
  // not match DASHBOARD_BASE_URL exactly. The value must be copied character for
  // character into the Discord developer portal.
  return env.redirectUri || `${env.dashboardBaseUrl}/callback`;
}

export function authorizeUrl(state) {
  const params = new URLSearchParams({
    client_id: env.clientId,
    redirect_uri: redirectUri(),
    response_type: 'code',
    scope: 'identify guilds',
    state,
  });
  return `https://discord.com/oauth2/authorize?${params.toString()}`;
}

export async function exchangeCode(code) {
  const body = new URLSearchParams({
    client_id: env.clientId,
    client_secret: env.clientSecret,
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri(),
  });

  const response = await fetch(`${API}/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });

  if (!response.ok) throw new Error(`Token exchange failed (${response.status})`);
  return response.json();
}

export async function fetchUser(accessToken) {
  const response = await fetch(`${API}/users/@me`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!response.ok) throw new Error(`User lookup failed (${response.status})`);
  return response.json();
}

export async function fetchGuilds(accessToken) {
  const response = await fetch(`${API}/users/@me/guilds`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!response.ok) throw new Error(`Guild lookup failed (${response.status})`);
  return response.json();
}

export function canManage(guild) {
  try {
    if (guild.owner) return true;
    const bits = BigInt(guild.permissions);
    return (bits & MANAGE_GUILD) === MANAGE_GUILD || (bits & ADMINISTRATOR) === ADMINISTRATOR;
  } catch {
    return false;
  }
}
