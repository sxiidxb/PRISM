# Activation

PRISM is off by default in every server. Adding the bot does not start it. Only the
owner can switch a server on, which is what keeps the bot's behaviour and its feature
set under the owner's control.

## What a server sees before activation

- No commands. Every slash command replies once with a short "waiting for the owner"
  message and a **Request activation** button. `/help` and `/setup` do the same, so the
  bot cannot be used to browse what it does.
- No events. Message scanning, the username shield, the join gate, welcome messages,
  auto-roles, logging, XP and tickets all return immediately. Nothing is written: no
  case, no level, no log entry.
- No dashboard. Opening any feature page returns the locked page, which shows one
  sentence about the state and one action. The tab bar collapses to Activation. The only
  page that stays open is case history, because the privacy policy promises managers can
  review and delete their own records.

## The flow

1. A manager signs in with Discord and opens their server.
2. The locked page offers **Request activation**, with an optional note.
3. The request appears in `/admin` for the owner.
4. The owner approves it (default 30 days, 0 = never expires) or denies it.
5. The server unlocks on the manager's next page load.

The owner can skip the request entirely with `/prism-activate` or the Activate button in
`/admin`.

## Rules that are enforced in code

| Rule | Where |
| --- | --- |
| A new guild starts inactive | `DEFAULT_GUILD_CONFIG.license.status` in `src/store.js` |
| A request never activates | `requestActivation` only writes to `requests` |
| Only the owner activates | `requireOwner` on every `/admin` route; `isOwner` checks the session |
| Every feature page is gated | `requireLicense` on each `GET /g/:id/...` feature route |
| The bot is inert until active | `licenseState(...).active` guard in every handler |
| The tab bar hides locked pages | `nav(guildId, active, { locked })` |
| No self-service keys | the key store and `/g/:id/activate` were removed |

`scripts/test-gate.mjs` asserts the logic, and `scripts/test-dashboard.mjs` drives a
real server through sign-in, the locked page, a request, owner approval and unlock.

## Audit

Every activation, deactivation, extension, request and forced leave writes an audit row
shown in `/admin` and on the server's Activation page.
