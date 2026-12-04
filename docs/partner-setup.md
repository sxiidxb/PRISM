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
| `DASHBOARD_BASE_URL` | The address people reach the dashboard at. `http://127.0.0.1:3000` runs it on this computer; a public HTTPS address lets other people in. |
| `PUBLIC_SITE_URL` | Optional. Your website, if you have one. The bot links to it; empty means the link is left out. |
| `SUPPORT_SERVER_URL` | Optional. Your support server invite. Empty means the link is left out. |

`OWNER_DISCORD_ID` defaults to the operator's id when it is empty, so a fresh copy
can activate servers without extra setup. Set it to your own id whenever the copy is
yours: it is the only account that can reach `/admin` and approve a server.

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

Before going further, run the install check:

```sh
npm run doctor
```

It reads the token's own application id, so it catches the classic case where
`CLIENT_ID` belongs to a different app: Discord accepts the registration, returns
success, and the commands never appear on this bot. It also reports whether the two
privileged intents are on, whether any commands are registered, and whether the
dashboard answers.

## 5. Activate a server

Adding the bot does nothing. A server stays inert until it is activated, which is
what keeps the bot out of servers nobody asked for.

1. Sign in at `/dashboard.html` with the account in `OWNER_DISCORD_ID`. Signing in comes
   first: it is how PRISM learns which servers you manage.
2. Pick the server from the list and press **Add PRISM**. The page notices the join and
   moves on to that server's dashboard.
3. Open the server. Every feature page is replaced by one locked page.
4. Press **Request activation**, then approve it from `/admin`. The owner is also DM'd the
   server name and id. If those DMs are closed, the request is still queued and the
   manager is told the DM did not land.

Approving activates that server only. There is no self-service key.

### Or activate it yourself, by id or name

`/admin` has a **Find server** box. Type the server id and press **Find server**, or
type its name if the bot is already in it. The page shows the server it found and asks
for confirmation before switching anything on, so a typo cannot activate the wrong
community.

An id works even for a server the bot has not been invited to. That pre-approves it, so
the invite a manager sends afterwards lands on an already-active server. Those rows stay
in the table, labelled *Not invited yet*, until the bot actually joins.

A name matches only servers the bot is in, and only when it is unambiguous: a full name
(ignoring case) wins, and a partial name is accepted only if exactly one server matches.
If two do, nothing changes and both are listed with their ids.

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

When PRISM joins a server that already runs another bot, the join scan goes
further than suggesting: it **carries the safe half of that bot's setup across
automatically** (`src/services/autoSync.js`). The owner opens a dashboard that is
already arranged instead of an empty one.

When it runs, it is safe by construction: a newly added server is *inactive*, so
none of this can act on a member until the owner approves the server.

What it fills in on its own:

- a channel or role the scan found with **high** confidence, and only if it still
  exists when the sync runs
- the automation filters the bot being replaced actually ran, and only from an
  explicit list of switches

What it leaves for the owner, with a visible reason on the scan page:

- anything the scan only guessed at (medium confidence)
- anything that is not a channel, role or filter
- turning on a whole module, because enabling levels would start awarding points
  from zero
- the punishment settings: the sync changes which jobs run, never what happens to
  a member

When it changes something, the owner gets one short DM and the scan page shows a
banner naming the old bot. A server with no other bot is left completely alone.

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
| Commands missing | `npm run doctor`. It reports whether commands are registered at all and whether `CLIENT_ID` matches the token |
