# Setup

Everything here is done once, on the machine that will run the bot.

## 1. Environment

Copy `.env.example` to `.env` and fill in these four:

| Value | Where it comes from |
| --- | --- |
| `DISCORD_TOKEN` | Developer Portal -> Bot -> Reset Token |
| `CLIENT_ID` | Developer Portal -> General Information -> Application ID |
| `DISCORD_CLIENT_SECRET` | Developer Portal -> OAuth2 -> Client Secret |
| `OWNER_DISCORD_ID` | Your own Discord user ID (right-click yourself -> Copy User ID) |

The rest have sensible defaults. Three worth knowing:

| Value | What it changes |
| --- | --- |
| `DASHBOARD_BASE_URL` | The address people reach the dashboard at. Must be HTTPS in production, or sign-in loops. |
| `PUBLIC_SITE_URL` | Optional. Your website, if you have one. The bot links to it; empty means the link is left out. |
| `SUPPORT_SERVER_URL` | Optional. Your support server invite. Empty means the link is left out. |

`OWNER_DISCORD_ID` is not optional in practice: with no owner set, nobody can
reach `/admin` and no server can be activated.

Never commit `.env`. It is already in `.gitignore`.

## 2. Discord Developer Portal

1. **Bot -> Privileged Gateway Intents**: enable **Message Content** and **Server
   Members**. Without them, detection and the join gate do nothing.
2. **OAuth2 -> Redirects**: add exactly `DASHBOARD_BASE_URL/callback`. For local
   testing that is `http://127.0.0.1:3000/callback`.
3. Leave **Interactions Endpoint URL** empty. This is a gateway bot; it connects
   out, so Discord does not need to reach it.

## 3. Invite it

Invite with the `bot` and `applications.commands` scopes. The permissions the bot
needs are: View Channels, Send Messages, Embed Links, Attach Files, Read Message
History, Manage Messages, Moderate Members, Kick Members, Ban Members, Manage
Channels, Manage Roles, Add Reactions, and Create Public Threads.

It does not need Administrator.

## 4. Run it

```sh
npm install
npm start
```

On first start the dashboard prints the two addresses that must match the
Developer Portal:

```
Dashboard base URL: https://your-dashboard.example.com
OAuth redirect URL must be exactly: https://your-dashboard.example.com/callback
```

If sign-in fails, those two strings are the first thing to compare.

Publish the slash commands once:

```sh
npm run deploy-commands
```

Global commands can take up to an hour to appear. Set `GUILD_ID` in `.env` to
publish into one server instantly while testing.

## 5. Activate a server

Adding the bot does nothing. A server stays inert until it is activated, which is
what keeps the bot out of servers nobody asked for.

1. Invite the bot to a server you manage.
2. Sign in to the dashboard with the account in `OWNER_DISCORD_ID`.
3. Open the server. Every feature page is replaced by one locked page.
4. Press **Request activation**, then approve it from `/admin`.

Approving activates that server only. There is no self-service key.

## 6. What the scanner does on join

`Events.GuildCreate` runs a scan two seconds after the join, because Discord's
channel and role caches are not always settled at `GuildCreate`. The result is
stored on the guild config under `scanned` and shown on the **Server scan** page.

Re-run it with `/prism-scan` or the button on that page. The scan is read-only:
it proposes settings and the owner presses **Use this** or **Apply all**. Applying
is refused for any field outside the whitelist in `src/services/scanner.js`, and
each channel or role is re-checked against the live server first.

What it reads: channel names, topics, categories, role names and positions, the
bot's own role hierarchy, and Discord's native AutoMod rules.

### Moving over from another bot

The scan also looks at the other bots in the member cache and builds an import
plan: which of their jobs have a PRISM equivalent, and whether this server is
already set up for it.

| State | Meaning | What to do |
| --- | --- | --- |
| `ready` | Already set up | Nothing |
| `toggle` | A switch exists but is off | Press **Turn on** |
| `needs-value` | The setting has no channel or role yet | Press **Choose below** |
| `manual` | Nothing can be copied | Rebuild by hand |

`POST /g/:id/scan/import` handles the one-click cases and accepts only the
automation keys and module names in its own whitelists.

What it cannot read: another bot's database. No bot can read another's private
settings. The server's own structure is mapped; word lists, command code and old
case history have to be entered once.

## 7. The punishment ladder

This lives in one place: `src/moderation/penalty.js`. The first rung cannot be
lowered from the dashboard.

1. **Child-safety material is an immediate ban.** Any rule whose `category` is
   `csam` bans, whatever `actions.critical` says. The check is on the category,
   not the severity, because other critical rules are not CSAM and may reasonably
   be set to `delete`.
2. **NSFW spam bans on the first message.** It is severity `high`, and
   `actions.high` is `ban` by default.
3. **Everything else uses the per-severity action.** Two cases in the window stay
   on that rung.
4. **The third case in the window escalates:**
   - younger than `escalation.newAccountDays` (default 90) -> **kick**
   - the same, and the profile looks unused -> **ban**
   - older account -> a week-long timeout

"Profile looks unused" is `checkProfile()` in `src/util/profile.js`. It needs a
missing avatar **and** a second signal, because plenty of real members never
upload one.

The case embed explains which rung was used under **Why this action**, and lists
the profile signals under **Account signals**.

## 8. Troubleshooting

| Problem | Cause |
| --- | --- |
| Bot is online but silent | Server not activated, or the feature switch is off |
| Nothing is detected | Message Content intent is off |
| Join gate does nothing | Server Members intent is off |
| Cannot time out or ban a member | The bot's role is below that member's highest role |
| Sign-in loops | `DASHBOARD_BASE_URL` is not the address in the browser, or is HTTP in production |
| `/guilds` 404s | `DASHBOARD_BASE_URL` points at a static host instead of this process |
| Commands missing | `npm run deploy-commands` was not run, or they are still propagating |
