/**
 * First-run setup: turn one pasted token into a working `.env`.
 *
 * The reason this exists as code rather than as instructions: the token is the one
 * value a person cannot look up, and the surrounding steps are where people get
 * stuck. `CLIENT_ID` has to match the token's application or commands register
 * against the wrong app and silently never appear. The two privileged intents have
 * to be on or the scanner reads nothing. Doing that by hand means copying ids
 * between two browser tabs and hoping they match.
 *
 * Discord answers all of it if you ask with the token, so this does the asking:
 * `GET /applications/@me` returns the application id, its name, its intent flags and
 * how many servers it is in. One paste, everything else derived.
 *
 * Everything here is pure apart from `fetchApplication`, which takes its `fetch` as
 * an argument so it can be tested without a network.
 */

const API = 'https://discord.com/api/v10';

/**
 * Privileged-intent bits on the application object.
 *
 * Each intent has a normal and a `_LIMITED` bit. "Limited" is what you get under
 * 100 servers: the intent is on, but unverified. Checking only the normal bit would
 * report a perfectly working small bot as broken.
 */
export const INTENT_BITS = {
  members: (1 << 14) | (1 << 15),
  messageContent: (1 << 18) | (1 << 19),
};

/** Which privileged intents the flags say are on. */
export function intentState(flags) {
  const value = Number(flags) || 0;
  return {
    members: (value & INTENT_BITS.members) !== 0,
    messageContent: (value & INTENT_BITS.messageContent) !== 0,
  };
}

/**
 * Why a pasted value cannot be a bot token, or null when it could be.
 *
 * This is a shape check, not proof. Only Discord can say whether a token is valid,
 * which is what `fetchApplication` does. The point of checking here is to catch the
 * two mistakes that are otherwise baffling: pasting the client secret (no dots) and
 * pasting something with a trailing space or a newline.
 */
export function tokenProblem(token) {
  const value = String(token ?? '').trim();
  if (!value) return 'Nothing was pasted.';
  if (/\s/.test(value)) return 'The token contains a space or a line break. Paste it as a single value.';
  if (value.split('.').length < 3) {
    return 'That does not look like a bot token. A token has three dot-separated parts; an OAuth client secret has none.';
  }
  if (value.length < 50) return 'That is too short to be a bot token. It was probably cut off when copying.';
  return null;
}

/**
 * A short, safe description of a token for a log line.
 *
 * Never the value. Length plus the first and last character is enough to tell two
 * pastes apart, which is the only reason to print anything at all.
 */
export function maskToken(token) {
  const value = String(token ?? '');
  if (!value) return '(empty)';
  if (value.length <= 8) return '*'.repeat(value.length);
  return `${value.slice(0, 2)}${'*'.repeat(Math.min(12, value.length - 4))}${value.slice(-2)} (${value.length} chars)`;
}

/**
 * Why a pasted value cannot be a client secret, or null when it could be.
 *
 * The reverse of `tokenProblem`: a bot token has dots, a client secret is a single
 * opaque run of characters. Catching the swap locally matters because both are
 * long strings from the same settings page, and pasting one where the other belongs
 * produces a failure that looks like a broken dashboard rather than a wrong value.
 */
export function secretProblem(secret) {
  const value = String(secret ?? '').trim();
  if (!value) return 'Nothing was pasted.';
  if (/\s/.test(value)) return 'The client secret contains a space or a line break. Paste it as a single value.';
  if (value.includes('.')) {
    return 'That looks like a bot token, which has dots. The client secret has none.';
  }
  if (value.length < 24) {
    return 'That is too short to be a client secret. It was probably cut off when copying.';
  }
  return null;
}

/**
 * Prove a client secret belongs to an application.
 *
 * The only honest test is to make Discord use it. A client-credentials grant needs
 * nothing but the id and secret, so it exercises the pair without a browser, a
 * redirect, or a signed-in person. The error is also informative: `invalid_client`
 * means the pair is wrong, while a different failure means the pair may be fine and
 * something else is broken — worth telling apart, because the fixes are opposite.
 *
 * @returns {Promise<{ok: true} | {ok: false, reason: 'secret'|'network'|'discord', detail: string}>}
 */
export async function verifyClientSecret({
  clientId,
  clientSecret,
  fetchImpl = fetch,
  timeoutMs = 12_000,
} = {}) {
  let response;
  try {
    response = await fetchImpl('https://discord.com/api/v10/oauth2/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: String(clientId ?? '').trim(),
        client_secret: String(clientSecret ?? '').trim(),
        grant_type: 'client_credentials',
        scope: 'identify',
      }).toString(),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    return {
      ok: false,
      reason: 'network',
      detail:
        `Could not reach Discord (${err?.message ?? 'network error'}). ` +
        'The secret was not checked. Check the internet connection and try again.',
    };
  }

  let body = null;
  try {
    body = await response.json();
  } catch {
    // A body is useful but not required to judge the status.
  }

  if (response.ok && body?.access_token) return { ok: true };

  if (response.status === 401 || body?.error === 'invalid_client') {
    return {
      ok: false,
      reason: 'secret',
      detail:
        `Discord rejected this client id and secret pair. Check that the secret belongs to ` +
        `application ${String(clientId ?? '').trim() || '(no id)'} — a secret from a different app looks identical.`,
    };
  }

  return {
    ok: false,
    reason: 'discord',
    detail: `Discord answered ${response.status}${body?.error ? ` (${body.error})` : ''}. Try again in a moment.`,
  };
}

/**
 * Ask Discord what this token belongs to.
 *
 * A 401 is reported as an invalid token rather than as an error, because it is the
 * expected outcome of a wrong paste and the fix is different. A network failure is
 * separate again: the token may be fine and the computer simply cannot reach
 * Discord, and telling someone their token is invalid in that case sends them to
 * regenerate a working token.
 *
 * @returns {Promise<{ok: true, app: object} | {ok: false, reason: string, detail: string}>}
 */
export async function fetchApplication({ token, fetchImpl = fetch, timeoutMs = 12_000 } = {}) {
  let response;
  try {
    response = await fetchImpl(`${API}/applications/@me`, {
      headers: { Authorization: `Bot ${String(token).trim()}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    return {
      ok: false,
      reason: 'network',
      detail:
        `Could not reach Discord (${err?.message ?? 'network error'}). ` +
        'The token was not checked. Check the internet connection and try again.',
    };
  }

  if (response.status === 401) {
    return {
      ok: false,
      reason: 'token',
      detail: 'Discord rejected this token. It may have been reset, or copied from a different application.',
    };
  }

  if (!response.ok) {
    return {
      ok: false,
      reason: 'discord',
      detail: `Discord answered ${response.status}. Try again in a moment.`,
    };
  }

  let app;
  try {
    app = await response.json();
  } catch {
    return { ok: false, reason: 'discord', detail: 'Discord sent a reply that could not be read.' };
  }

  if (!/^\d{17,20}$/.test(String(app?.id ?? ''))) {
    return { ok: false, reason: 'discord', detail: 'Discord did not return an application id for this token.' };
  }

  return { ok: true, app };
}

/**
 * Merge values into a `.env` file without disturbing anything else.
 *
 * A `.env` is written by a person and full of comments explaining choices. Rewriting
 * it from scratch would throw those away and make the file worse every time this
 * runs. So existing `KEY=value` lines are replaced in place and new keys are
 * appended; comments, blank lines and unknown keys are left exactly as they were.
 *
 * A value of `undefined` means "leave this key alone", which is different from an
 * empty string meaning "set it to empty".
 *
 * @param {string} text  the current file, or ''
 * @param {Record<string, string|undefined>} updates
 * @returns {string}
 */
export function upsertEnv(text, updates) {
  const pending = new Map(
    Object.entries(updates).filter(([, value]) => value !== undefined && value !== null),
  );

  const lines = String(text ?? '').split('\n');
  const out = lines.map((line) => {
    const match = /^([A-Z][A-Z0-9_]*)\s*=/.exec(line);
    if (!match) return line;
    const key = match[1];
    if (!pending.has(key)) return line;
    const value = pending.get(key);
    pending.delete(key);
    return `${key}=${value}`;
  });

  // Drop a trailing run of blank lines before appending, so repeated runs do not
  // accumulate empty space.
  while (out.length && out[out.length - 1].trim() === '') out.pop();

  for (const [key, value] of pending) {
    out.push(`${key}=${value}`);
  }

  return `${out.join('\n')}\n`;
}

/**
 * The values setup writes.
 *
 * `CLIENT_ID` comes from Discord rather than from the person, which is the whole
 * point: it is guaranteed to match the token. `DISCORD_CLIENT_SECRET` is optional
 * and only affects dashboard sign-in; the bot runs without it.
 *
 * The owner id is the part that is easy to get wrong. A team-owned application
 * reports the **team** in `owner`, as a synthetic user named `team<id>`. Writing
 * that as `OWNER_DISCORD_ID` grants owner control to nobody: it is not a person,
 * so nobody can sign in as it, and the real owner is locked out of `/admin`. For a
 * team app the human is `team.owner_user_id`.
 */
export function setupEnvValues({ app, clientSecret, ownerId } = {}) {
  // Only keys that are genuinely derived from the application. The token is not
  // here on purpose: it is the caller's pasted value, and a placeholder standing in
  // for it would overwrite a working token whenever setup is used to change
  // something else, like the client secret.
  const values = {
    CLIENT_ID: app?.id,
  };

  const resolvedOwner = ownerId || ownerFromApplication(app);
  if (resolvedOwner) values.OWNER_DISCORD_ID = resolvedOwner;

  if (clientSecret) values.DISCORD_CLIENT_SECRET = clientSecret;
  return values;
}

/**
 * The Discord user who should own this bot, read from the application object.
 *
 * Order matters. A team app lists the team id in `owner` and the human in
 * `team.owner_user_id`; a personal app has no team and lists the human in `owner`.
 * A value equal to the team id is never returned, because that is the bug this
 * function exists to prevent.
 *
 * @returns {string|null}
 */
export function ownerFromApplication(app) {
  const teamId = app?.team?.id ? String(app.team.id) : null;
  const teamOwner = app?.team?.owner_user_id ? String(app.team.owner_user_id) : null;
  const personalOwner = app?.owner?.id ? String(app.owner.id) : null;

  for (const candidate of [teamOwner, personalOwner]) {
    if (!/^\d{17,20}$/.test(String(candidate ?? ''))) continue;
    if (teamId && candidate === teamId) continue;
    return candidate;
  }
  return null;
}

/** True when an id is the application's team rather than a person. */
export function isTeamId(app, id) {
  return Boolean(app?.team?.id && String(app.team.id) === String(id));
}

/** True when a value looks like a redirect-capable host rather than a local one. */
export function isLocalAddress(value) {
  try {
    return ['127.0.0.1', 'localhost', '::1'].includes(new URL(String(value)).hostname);
  } catch {
    return false;
  }
}
