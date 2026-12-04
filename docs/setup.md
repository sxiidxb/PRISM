# Dashboard setup

Everything the dashboard needs, in the order that gets it working fastest.

## The two addresses that matter

There are two, and they must not be confused:

| Address | What it is | Who serves it |
| --- | --- | --- |
| `https://prismbot.cc.cd` | The public website: landing page, terms, privacy | GitHub Pages, from `site/` |
| `https://dashboard.prismbot.cc.cd` | The signed-in dashboard and the OAuth callback | **The bot process itself** |

The bot runs the dashboard on `DASHBOARD_PORT` (default `3000`). The website is
static and cannot run OAuth, so `dashboard.prismbot.cc.cd` has to point at the
machine running the bot, not at GitHub Pages.

Check it with:

```bash
node --input-type=module -e "console.log(await (await fetch('https://dashboard.prismbot.cc.cd/healthz')).json())"
```

A healthy answer is `{"ok":true,"guilds":N}`. If that fails, the DNS record is
pointing somewhere else and no amount of application code will fix it.

## 1. Environment

```bash
DISCORD_TOKEN=...          # Developer Portal -> Bot -> Reset Token
CLIENT_ID=1577699284395229266          # General Information -> Application ID
DISCORD_CLIENT_SECRET=...  # OAuth2 -> Client Secret
DASHBOARD_BASE_URL=https://dashboard.prismbot.cc.cd
DASHBOARD_HOST=0.0.0.0     # behind a proxy; use 127.0.0.1 when running locally
DASHBOARD_PORT=3000
REDIRECT_URI=              # optional, see below
SESSION_SECRET=            # optional, see below
DATABASE_URL=              # optional, PostgreSQL; otherwise data/prism.json
```

`DASHBOARD_BASE_URL` must be the address people actually type. The session
cookie is marked `secure` whenever it starts with `https://`, and a browser
will not send a secure cookie back over plain HTTP, so signing in "works" and
then bounces straight to the login page on a mismatched scheme.

`REDIRECT_URI` defaults to `DASHBOARD_BASE_URL` + `/callback`. Set it only when
the callback address differs from the dashboard address (a reverse proxy that
rewrites paths, a tunnel, a different host for the callback).

`SESSION_SECRET` is not required. Sessions live in memory and are keyed by a
random 32-byte id, so the cookie is not forgeable without it. Set it only when
running more than one instance behind a load balancer.

## 2. Discord Developer Portal

In <https://discord.com/developers/applications>, open the application:

- **General Information**
  - `CLIENT_ID` and `CLIENT_SECRET` are on this page and under OAuth2.
- **OAuth2 -> Redirects**
  - Add exactly: `https://dashboard.prismbot.cc.cd/callback`
  - Add `http://127.0.0.1:3000/callback` too if you test locally.
  - No trailing slash. Discord compares the string exactly.
- **Bot -> Privileged Gateway Intents**
  - **Message Content** — required; without it the bot cannot read messages.
  - **Server Members** — required for the join gate and account-age checks.
- **Bot -> Bot Permissions**
  - The invite link asks for these itself; you do not need to tick them here.
  - The list is in `src/invite.js` and is shown to the owner before they add it.
- **Interactions Endpoint URL** — leave **empty**. PRISM uses the gateway, not
  HTTP interactions. Filling this in and clicking Save makes Discord send a
  signed POST to your server, and PRISM will answer 404, so Discord shows an
  error and refuses the URL. This is the setting in the screenshot that reads
  `https://nice-example.local/api/interactions`.
- **Linked Roles Verification URL** — leave **empty** for the same reason.

## 3. Invite link

One builder produces every invite: `src/invite.js`.

```
https://discord.com/oauth2/authorize
  ?client_id=<CLIENT_ID>
  &permissions=1426899594486
  &scope=bot%20applications.commands
```

Optional parameters the builder supports: `guild_id` (pre-select a server),
`disable_guild_select=true` (lock the choice), `redirect_uri`, `state`.

The permission integer is `1426899594486`. It is the sum of the named list in
`src/invite.js`; change the list and the number together, or the two drift.

## 4. Routes

| Route | Purpose |
| --- | --- |
| `GET /` | Landing page, or `/guilds` when signed in |
| `GET /login` | Starts OAuth with `identify guilds`, sets a state cookie |
| `GET /callback` | Exchanges the code, reads `/users/@me` and `/users/@me/guilds`, keeps servers with Manage Server or Administrator |
| `GET /guilds` | The server picker: Manage, or Add PRISM |
| `GET /dashboard` | Redirects to `/guilds` |
| `GET /dashboard/:guildId` | Redirects to `/g/<guildId>` |
| `GET /dashboard/:guildId/:page` | Redirects to `/g/<guildId>/<page>` (whitelisted pages) |
| `GET /setup-error` | Explains a missing `CLIENT_ID` instead of showing a dead button |
| `POST /logout` | Ends the session |
| `GET /questions` | Site page: the questions people ask before adding PRISM (static) |

Feature pages under `/g/<guildId>/`: overview, activation, modules, moderation,
username, community, automations, modmail, website, scheduled, **scan**, send,
logs, cases. Admin: `/admin`. The other bot's jobs are switched on by
`POST /g/:id/scan/import`.

## 5. Automatic scan on join
`Events.GuildCreate` triggers a scan two seconds after the join (Discord has not
always settled its caches at `GuildCreate`). The result is stored on the guild
config under `scanned` and appears on the **Server scan** page and as a banner on
the overview.

Staff can re-run it with `/prism-scan`, or from the button on the scan page.

The scan is read-only. It proposes settings; the owner presses **Use this** or
**Apply all**. Applying is refused for anything outside the whitelist in
`src/services/scanner.js`, and re-checks that each channel or role still exists.

What it reads: channel names, topics, categories, role names and positions, the
bot's own role hierarchy, and Discord's native AutoMod rules via
`guild.autoModerationRules.fetch()`.

### Moving over from another bot

The scan also looks at the other bots in the member cache and builds an import
plan: which of their jobs PRISM has an equivalent for, and whether this server is
already set up for it. This is what stops an owner re-picking every channel and
role they chose years ago.

The plan has four states:

| State | Meaning | What the owner does |
| --- | --- | --- |
| `ready` | PRISM already has this set up | Nothing |
| `toggle` | A switch or module exists but is off | **Turn on** (one click) |
| `needs-value` | The setting exists but has no channel or role | **Choose below**, or a link to the page that owns it |
| `manual` | Nothing can be copied | Rebuild it by hand |

`POST /g/:id/scan/import` handles the two one-click cases. It accepts only the
automation keys and module names in its own whitelists, so a forged form cannot
write an arbitrary setting.

Detection is by bot username, not id: the username is visible in every server,
where an id recalled from memory silently stops matching. Bots with no known
mapping are still listed by name, marked `manual`, with a line saying why.

What it cannot read: another bot's database. Carl-bot, Sapphire and similar keep
settings on their own servers. Moving from one of them means the *structure* is
mapped (which channel is for logs, which role is staff), while their internal
word lists, command code and case history must be entered once.

## 6. The punishment ladder

This is the rule the owner asked for, and it lives in one place:
`src/moderation/penalty.js`. Nothing in the dashboard can lower the first rung.

1. **Child-safety material is an immediate ban.** A match on any rule whose
   `category` is `csam` bans, whatever `config.actions.critical` says. The check
   is on the category, not the severity, because other `critical` rules are not
   CSAM and may reasonably be set to `delete`. Tested in
   `scripts/test-enforcement.mjs` and again in `scripts/test-dashboard.mjs` after
   a form save tries to set it to `delete`.
2. **NSFW spam is a ban on the first message.** It arrives as severity `high`
   with `actions.high = 'ban'`, so no ladder is involved.
3. **Everything else uses the per-severity action.** Two cases in the window stay
   on that rung.
4. **The third case in the window escalates** ("more than 2 times in a week"):
   - account younger than `escalation.newAccountDays` (default 90) → **kick**
   - the same, and the profile looks unused → **ban**
   - older account → a week-long timeout (`veteranTimeoutMinutes`, default 10080)

"Profile looks unused" is `checkProfile()` in `src/util/profile.js`. It needs a
missing avatar **and** a second signal (no banner, or an auto-generated-looking
handle). A single missing avatar is common enough that it is not a signal on its
own, because banning a real member costs more than missing a bot.

The escalation is skipped when the base action is already `ban`, `none`, `warn` or
`delete`: there is nothing to escalate to, and delete/warn are deliberate choices.

The case embed explains which rung was used, under **Why this action**, and lists
the profile signals under **Account signals**, so a kick is never a mystery to the
staff reading it.

## 7. Troubleshooting

| Symptom | Cause |
| --- | --- |
| `/guilds` 404s, or the host does not resolve | `dashboard.prismbot.cc.cd` points at GitHub Pages, not the bot |
| "Invalid OAuth2 redirect_uri" from Discord | The portal redirect and `REDIRECT_URI` differ by a slash or scheme |
| Sign-in succeeds, then bounces to `/login` | `DASHBOARD_BASE_URL` is `http://` but you are on HTTPS (or the reverse), so the cookie is not stored |
| "Add PRISM" does nothing | `CLIENT_ID` is missing; `/setup-error` says so |
| Dashboard 404s for a server | The bot is not in that server yet; the picker shows Add |
| Scan finds nothing | Channel names do not follow a common pattern, or every field is already set |
| Scan warns about role hierarchy | The PRISM role is below a role it needs to act on; move it up |
