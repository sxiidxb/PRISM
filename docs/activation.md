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

The order is fixed, and the dashboard states it on the sign-in page so nobody has to guess
what comes next.

1. **Sign in.** `/dashboard.html` sends a signed-out visitor straight into Discord OAuth.
   Signing in is how PRISM learns which servers the person can manage, so it is step one,
   not a formality at the end.
2. **Add the bot.** The server list shows each managed server. Servers without PRISM get an
   **Add PRISM** button that opens the invite in a new tab; the page polls `/api/joined` and
   moves on to the server's dashboard once the bot arrives.
3. **Request activation.** A joined server that is not yet active shows **Request
   activation** instead of **Manage**, which links to the locked page. The request can also
   be sent from Discord with the **Request activation** button on any command's reply.
4. **The owner approves.** The request is saved first, then the owner is DM'd with the
   server name, the exact server id and a link to `/admin`. The manager is told whether
   that DM actually landed, so a closed-DM owner does not make a stuck request look
   handled.
5. **Everything unlocks.** The server is active on the manager's next page load: every
   command, module and setting.

The owner can skip the request entirely with `/prism-activate` or the Activate button in
`/admin`, which accepts a server id or a server name.

## Owner notification

A request that only lands in `/admin` can sit there indefinitely, because nobody opens a
panel on the off-chance. `src/services/ownerNotify.js` DMs the owner as well.

- It runs *after* the request is stored, so a failed DM can never lose a request.
- Closed DMs, a missing owner account and a missing `OWNER_DISCORD_ID` are contained and
  reported, never thrown.
- The manager's confirmation says which of the two happened. Claiming the owner was told
  when they were not is worse than saying nothing.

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
