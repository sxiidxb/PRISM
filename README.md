# PRISM

A Discord bot that replaces the pile of single-purpose ones: message scanning for CSAM
codewords and explicit NSFW, a username shield, a join gate, audit logging,
welcome/auto-role/verification, tickets, ModMail, giveaways with a host-controlled spinner
wheel, ban appeals, a rules reader that turns your own rules into real checks, an automatic
server builder, XP with level roles, counting, suggestions, custom commands and a web
dashboard.

**The owner controls every server.** Adding PRISM to a server does not start it. A
server manager sends an activation request from the dashboard; the PRISM owner
approves it from `/admin`. Until then the bot is completely inert in that server — it
does not scan, log, greet, award points, store cases, or answer commands beyond one
short "waiting for the owner" reply. Dashboard pages other than the activation request
form are locked.

---

## Modules

| Module | What it does | Default |
| --- | --- | --- |
| **Shield** | CSAM/NSFW automod, username shield, join gate, `/ban` `/kick` `/timeout` `/clear`, audit logging | On |
| **Onboarding** | Welcome/goodbye, auto-roles, button verification, `/rolepanel` | On |
| **Pulse** | Message XP, levels, `/rank`, `/leaderboard`, level roles | Off |
| **Desk** | `/ticket-setup` panel, private ticket channels, close button | Off |
| **Spark** | `/poll` `/remind` `/announce` `/userinfo` `/serverinfo` `/avatar`, auto-responders, custom commands | On |
| **Stream** | Twitch/YouTube/RSS feeds | Not built yet |

Module defaults are per server and only matter once the server is active.

---

## Activation flow

The order is fixed: sign in, add the bot, request activation, owner approves, everything
unlocks.

1. **Sign in first.** `/dashboard.html` sends a signed-out visitor to `/dashboard`,
   which offers sign-in - or, on a machine that is not configured yet, a setup page
   naming the exact value to add. Signing in is step one because it is how PRISM
   learns which servers the person manages; there is nothing to add and nothing to
   request until it knows that.
2. **Add the bot.** The server list shows each managed server. Servers without PRISM get
   **Add PRISM**, which opens the invite in a new tab. The page polls `/api/joined` and
   moves on to the server's dashboard by itself once the bot has joined.
3. **Request activation.** A joined server that is not yet active shows **Request
   activation** rather than **Manage**, and links to the locked page. The same request can
   be sent from Discord with the button on any command's reply, which needs no web server
   at all.
4. **The owner approves.** The request lands in `/admin` (owner-only) and the owner is
   DM'd the server name, exact id and a panel link. Approving it activates the server for a
   set number of days (0 = no end date).
5. **Everything unlocks.** Every command, module and setting is live on the manager's next
   page load. The owner can also activate directly with
   `/prism-activate guild_id:… days:…`, extend, deactivate, or make PRISM leave.

If the owner has DMs closed or `OWNER_DISCORD_ID` is unset, the request is still saved and
the manager is told the DM did not land, so a stuck request never looks handled.

### Activating from the owner panel

Open `/admin` while signed in as `OWNER_DISCORD_ID`. There is a **Find server** box that
takes an id or a name:

- **An id** always works, even for a server PRISM is not in yet. That pre-approves the
  server, so the invite a manager sends later lands on an already-active server.
- **A name** matches only servers PRISM is already in. A full name (ignoring case) wins
  outright; a partial name is accepted only if exactly one server matches. If several
  match, or none do, nothing is switched on and the page lists what it found.

A lookup shows the server it found and asks for confirmation before changing anything, so
a typo cannot switch on the wrong community. After one successful activation the audit log
records who did it and for how long.

The same page lists every server with its status, end date, member count and uptime, plus
the pending activation requests.

There are no self-service keys. Only the owner can make a server active.

Every activation, deactivation, extension, request and forced leave is written to an
audit log, visible in `/admin` and on each server's Activation page.

### Owner lock

`OWNER_DISCORD_ID` is the only account allowed into `/admin` and the `prism-*` bot
commands. The check runs on the server against the verified OAuth session — never on a
value the browser sends.

---

## Run it

The short version: one token, and everything else is worked out for you.

```sh
npm install
npm run setup      # paste your bot token into a local page; it writes .env for you
```

**`npm run setup`** opens a page on `http://127.0.0.1:3456` that asks for one thing: your
bot token. It checks the shape locally, asks Discord what the token belongs to, and then
writes `.env` with the token, the `CLIENT_ID` that provably matches it, and you as the
owner. It also tells you whether the two privileged intents are on, because without them
the scanner reads nothing and the failure is silent. Then it starts the bot for you.

Once the bot is online, the same page takes the **client secret** — it is checked with
Discord before being written, and only then does dashboard sign-in work. That secret is
the thing that makes the dashboard reachable; without it the bot runs perfectly and the
web sign-in is the only broken part.

Two things that page deliberately does not do: it never sends either value anywhere except
Discord's own API, and it never prints them. The page is bound to `127.0.0.1`, so it is not
reachable from your network. If you prefer to do it by hand:

```sh
cp .env.example .env      # fill in DISCORD_TOKEN, CLIENT_ID, DISCORD_CLIENT_SECRET
npm run doctor            # checks the whole install and says what is wrong, in order
npm start
```

The dashboard starts on `DASHBOARD_HOST:DASHBOARD_PORT` **before** the Discord login
is attempted, so it is already up when a token is wrong or missing. Sign-in needs
`DISCORD_CLIENT_SECRET`; without it the entry page becomes a setup page naming the
missing values instead of a closed port. Add `DASHBOARD_BASE_URL/callback` as the OAuth
redirect in the Developer Portal.

**Running it on your own computer.** The defaults are already a local setup: with
`DASHBOARD_HOST=127.0.0.1` and `DASHBOARD_BASE_URL=http://127.0.0.1:3000` the bot serves
the site and the dashboard from one local address, so there is nothing to host and nothing
to pay for. Add `http://127.0.0.1:3000/callback` to the Developer Portal redirects, start
the bot, and open `http://127.0.0.1:3000/dashboard.html`. Discord still handles the sign-in,
but the browser is sent straight back to your machine. The only limitation is reach: only
this computer can open that address. To let other people manage their own servers, set
`DASHBOARD_BASE_URL` (and the redirect) to a public HTTPS address instead; every page is the
same. Binding `DASHBOARD_HOST=0.0.0.0` is fine on a host, and the bot still builds a
browser-reachable address from it rather than handing Discord `0.0.0.0`.

`OWNER_DISCORD_ID` defaults to the operator's id, so activation works on a fresh copy
without extra configuration. Set it to your own id when you hand the bot to someone else.

`npm run doctor` is the fastest way through a broken install. It reports, without
printing any secret: whether the token is valid, whether `CLIENT_ID` belongs to the same
application as the token, whether the two privileged intents are on, whether any slash
commands are actually registered, how many servers the bot is in, and whether the
dashboard address answers.

### Commands do not appear in Discord

This is almost always one of two things:

1. **Commands were never registered.** They are registered at startup and by
   `npm run deploy-commands`. Without either, `/prism` shows only other bots' commands.
2. **`CLIENT_ID` points at a different application than the token.** Discord accepts the
   registration and returns success, but the commands belong to that other app. The bot
   now registers against the application the *token* belongs to and warns when the two
   disagree, so this cannot fail silently.

Global commands can take up to an hour to appear. Set `GUILD_ID` to one server while
testing and they appear there instantly.

### Adding PRISM to your own test server

If the server's owner is the account in `OWNER_DISCORD_ID`, PRISM switches that server
on as soon as it joins, with no approval step. A customer's server is unaffected: it
still waits for the owner to approve it, which is the consent gate.

### Bot settings worth knowing

- Enable **Message Content** and **Server Members** intents, or detection and the join
  gate stay silent.
- Invite with `bot` and `applications.commands` scopes.
- Set `PUBLIC_SITE_URL` or `DASHBOARD_BASE_URL` to the bot's public address. PRISM pings
  its own `/healthz` every four minutes, which is enough traffic to stop free hosts from
  sleeping an idle process. On a local-only address the keepalive is skipped, because
  nothing outside could reach it.
- The bot retries a login that failed on a network error (up to six tries over about
  four minutes) instead of exiting. A rejected token is not retried, so a wrong token
  still reports itself immediately. If the login keeps failing the process stays up
  regardless, because the dashboard is where the error is readable.

### The dashboard while the bot is offline

The dashboard does not wait for Discord. It starts first, and every page that does
not need a live gateway works without one: signing in, the owner panel, activation,
and saving settings. A page that does need a guild you are not in says so rather
than failing.

There are two dashboard addresses and they are not interchangeable:

- **`/prism`** gives a server manager the public address, for a hosted deployment.
- **`/start-prism`** is owner-only and gives the address on the machine running the
  bot. That is the one to use locally, and it answers even when the bot is not
  connected.

If a page shows "PRISM is not connected to Discord", the cache is empty rather than
your server being unknown. Fix `DISCORD_TOKEN`, restart, and the same page fills in.

### Publishing the dashboard through Cloudflare

Cloudflare Pages cannot host this. Pages serves static files, and the dashboard is
served by the running bot process, so a static host can carry `site/` at most. The
product that works is **Cloudflare Tunnel**, which exposes this machine over HTTPS
without opening a port or paying for a host:

```bash
npm run tunnel
```

That starts a quick tunnel and prints a `*.trycloudflare.com` address. It needs no
Cloudflare account and works immediately. The catch is that the hostname changes on
every run, so Discord sign-in only works while that exact URL is registered and the
tunnel stays up. It is the right choice for opening your own dashboard from a phone
or another computer; the running address also appears on the owner panel and the
server picker, with a note when it cannot do sign-in.

For a stable address, use a named tunnel. This needs a one-time login that only you
can do, because it opens a browser:

```bash
cloudflared tunnel login
cloudflared tunnel create prism
cloudflared tunnel route dns prism dashboard.example.com
npm run tunnel -- --hostname dashboard.example.com
```

`tunnel route dns` only edits zones Cloudflare hosts. If your DNS is elsewhere (this
project's domain is on DNSHE), add the CNAME by hand: the script prints the exact
`<tunnel-id>.cfargotunnel.com` target to use, proxied. Register
`https://dashboard.example.com/callback` in the Developer Portal once and set
`DASHBOARD_BASE_URL` to the same address, so the links the bot hands out point there.

The tunnel is never started by `npm start`. Publishing a private dashboard is a
decision, not a startup step, so it stays a separate command.

---

## Building a server

`/prism-build` and the dashboard **Build server** tab do the same thing, in the same order:
describe the server, see the plan, then confirm. Running the command does not open a form
straight away. It first explains what it is about to ask for — how many members you expect,
what the server is for, and any channels you already know you want — and what each channel
it can create is for. Only then does one button open the details form. A build is worth
reading before it happens, and a list of channel names is not enough to judge.

Three things make it worth using rather than a novelty:

- **Size is an input, not decoration.** Under 250 people gets the lean skeleton, 250–2,000
  adds the optional rooms, over 2,000 adds more still. A 60-person server with forty
  channels is unusable, so the plan thins out.
- **It is re-runnable.** Anything whose name already exists is reused, never duplicated, so
  pressing Build twice — or after a half-finished run — does not leave two `#general`s.
- **It wires what it builds.** Tickets, welcome, logs, verification, autorole, the rules
  channel, counting and suggestions are pointed at the channels that actually got created.
  Config is written last, so a channel that failed to create is never recorded as a target.

It sets up **channels, roles and the permissions between them**: the staff category is hidden
from everyone else, information channels are read-only, the Muted role denies sending and
speaking, and a typed channel list is added to COMMUNITY as given. Existing names always win
over a typed one, so `rules` cannot be created twice.

It does **not** make a logo or set a server icon. Channels, roles and permissions are the
job; brand artwork is yours to upload in Server Settings.

The rules text is written so the rules reader recognises it. After a build, open **Rules**,
read the quoted lines, and tick the ones you agree with — the builder deliberately does not
confirm them for you.

---

## Rules that are actually enforced

Point PRISM at your rules channel and it extracts the lines it can enforce, quoting each
one so you can see what it matched. Nothing is switched on by extraction; only ticking a
box and saving writes config.

| Rule it recognises | What it does once confirmed |
| --- | --- |
| No NSFW | the existing NSFW scan, plus the ban floor |
| No advertising or DM soliciting | the advertising filter |
| No spam or flooding | spam, caps, duplicate and mass-mention checks |
| No links or invites | invite and link filtering |
| No harassment or drama | tone checks, flagged to staff |
| Take resources, leave, cannot return | **the leave gate** |

The leave gate is the one worth explaining, and it only exists if your server actually has
the rule. PRISM reads your own `#rules` text; if it does not say that leaving for the
resources means a ban, the switch refuses to turn on and the dashboard tells you why. A
toggle on its own is not a rule. When the line is there, name the roles that count as "took
the resources", and leaving the server while holding one is a ban with the reason given.
Rejoining is refused. If a ban fails, it is recorded as a failed action rather than a
success, and the ban is retried on rejoin.

The gate stays **off** until the rule is in your rules channel and at least one role is
named, because an empty list would either ban everyone or ban nobody, and both are worse than
doing nothing.

Lines it reads but cannot enforce — tone, "be nice", jurisdiction — are listed as *read,
not enforceable* rather than quietly dropped.

---

## Giveaways with a spinner wheel

`/giveaway prize:<text> minutes:<n> [winners:<n>] [required_role:@role]` posts a message
with an **Enter** button. Entries and the end time live in the store, so a restart does
not lose them and the draw still happens.

When the time is up the wheel is drawn **for the host, not for the channel**:

| State | What the channel sees |
| --- | --- |
| `running` | the prize, who can enter, and how long is left |
| `drawn` | "the wheel was drawn… the host has not announced the result yet" — no name anywhere |
| `revealed` | the winner is named and pinged |
| `hidden` | "the host chose not to announce the result", and the draw stays on record |

The host gets two buttons (**Reveal winner**, **Keep it hidden**) and the same two
buttons on the **Scheduled** dashboard page. Both outcomes are final: a decided wheel
cannot be flipped back, so "you control this, once" is true.

The draw is a SHA-256 of a stored seed over the entrant list, so the same wheel can be
recomputed later and still point at the same person. Past 12 entrants the wheel is drawn
with pooled slices and says so; the winner is still exact.

---

## Ban appeals

A ban used to be silent: the message was deleted, the member was removed, and the ban
path skipped the DM on purpose. A punished person had no reason and no way back.

Now, before the ban is applied, PRISM DMs the reason, the case number, and a link:

1. The link opens `/appeal/<token>` **without signing in**. The token is the credential;
   it names one case on one server and cannot be edited into another.
2. The person writes why the decision was wrong. One appeal per case — pressing again
   says it is already in rather than queueing duplicates.
3. The appeal is posted to the **ModMail inbox channel** with **Lift the ban** and
   **Keep the ban** buttons, and appears on the dashboard **Appeals** tab.
4. Approving calls `guild.members.unban` *before* marking the row resolved, so a refusal
   from Discord shows as an error instead of a silent "approved". A fresh single-use
   invite is DMed back. Denying changes nothing on Discord.

Links last 30 days. If the person's DMs are closed the appeal row is still created, so
staff can paste the link to them by another route.

---

## Levels, counting, suggestions and custom commands

Four small features that together cover most of what people install a second bot for.

**Level roles.** Reach a level, get the role. Only the **highest** earned role is kept, so a
long-standing member ends up with Gold rather than Bronze, Silver and Gold at once. Roles
outside the ladder are never touched. If the bot cannot manage a role above its own, the
level-up still announces and the failure is logged instead of swallowed.

**Counting.** Number the channel. A wrong number is deleted and the count restarts — leaving
it in place is what breaks the game. The same person cannot count twice in a row. Edits are
checked too, so editing a correct number into a wrong one is caught. The configured channel
id is the on/off switch; a server that never set one has no messages inspected.

**Suggestions.** A message in the suggestion channel becomes an embed with up/down reaction
votes, and the bot's own reactions are not counted as votes. `/suggestion message:<link or
id> decision:approve|decline` records the outcome and posts it back to the channel, so the
person who made the idea gets an answer. It never auto-approves on a vote count: a rally of
friends is not a decision.

**Custom commands.** `!rules` with a saved reply, per-server prefix, a per-command cooldown
keyed by **channel** (not by user, or ten people fire the same fifty-line reply ten times),
and optional role/channel scoping. Text in, text out — a custom command cannot run a
command or change a member, because a user-writable store that can execute things is a
remote control for whoever gets into the dashboard.

---

## What the profile and username checks actually do

**Handles.** A name is normalised the same way as message text (leetspeak, dots,
underscores, spacing), then scored. "Ask for the price" adverts — `ASKFORPRICE`,
`ask_for_price`, `ask4price`, `priceindm`, `dm4price` — are a single finding worth 4, so
one handle cannot stack the same signal into a ban. Ordinary names containing "price"
are not matched.

**Pictures.** There is no image analysis, and there cannot be: an avatar URL is an opaque
Discord CDN hash, so nothing in it says what the picture is. What PRISM can know for
free:

- whether the account has **no picture at all** (`avatar: null`), which is one of the
  signals for an unused throwaway profile, and never enough on its own;
- whether an avatar **hash is identical** to one carried by other accounts in the same
  server in the last 30 days — the shape of a batch of spam accounts given the same
  advert picture. The count is written into the case as evidence; it does not trigger a
  ban by itself, because a shared logo is also what a family or a staff team looks like.

Only the hash is stored, never the image, and it is pruned after 30 days and deleted
with the server's other data.

---

## The website

`site/` is the marketing site plus the `/install`, `/terms` and `/privacy` pages.

**The bot serves it itself.** When `site/` is next to `src/`, the dashboard process
serves those files at `/`, so the site and the dashboard share one address:

| Address | What it is |
| --- | --- |
| `https://prismbot.cc.cd/` | the marketing site |
| `https://prismbot.cc.cd/dashboard.html` | the dashboard (redirects to sign-in, then your servers) |
| `https://prismbot.cc.cd/admin` | the owner panel |

That is deliberate: the dashboard used to be on its own subdomain, which meant two DNS
records and two certificates, and when the subdomain pointed at the wrong host every
dashboard link 404'd. One origin removes that whole class of problem.

The site is served from an allow-list of known pages and `site/assets/`, so it cannot be
used to read anything else in the repository. Marketing pages get their own CSP, slightly
wider than the dashboard's; the dashboard's is unchanged and just as strict.

`site/` is optional. A copy of the bot without it still runs, and `/` falls back to the
dashboard's sign-in page. The source-code handoff does not include `site/`.

If you also want to publish the site to GitHub Pages, `node scripts/publish-site.mjs`
still does that, and `site/` remains valid there — every link is relative or root-relative,
which is why it works from both places.

---

## Layout

```
src/index.js               client, event wiring, shutdown
src/store.js               JSON store: guild configs, cases, requests, audit
src/licensing.js           activation state, owner check, requests
src/dashboard/server.js    Express app, OAuth, routes, gating
src/dashboard/render.js    shared layout and page templates
src/dashboard/renderLicense.js  locked and activation pages
src/dashboard/renderBuilder.js  the server builder form, plan and result
src/dashboard/admin.js     owner panel: activate by id or name, requests, audit
src/dashboard/site.js      serves site/ from the same origin as the dashboard
src/services/builder.js    pure server plan: roles, channels, rules text
src/services/builderApply.js  the only writer: idempotent, wires config last
src/services/installedNotice.js  the "Prism bot is installed" message on a real join
src/services/rules.js      rule extraction and the enforceable set
src/services/rejoin.js     leave-for-resources ban and rejoin refusal
src/services/levels.js     XP, the level ladder, highest-earned-wins
src/services/counting.js   the counting state machine
src/services/suggestions.js  suggestion embeds, votes, decisions
src/services/customCommands.js  prefix matching, scoping, cooldowns
src/site/featureList.js    the generated feature page
src/services/keepalive.js  self-ping and login retry, for staying online
src/handlers/              message, member, interaction handling
src/commands/              slash commands, grouped by module
scripts/                   icon/site build, tests, publish
site/                      the public site, served by the bot at /
```

## Checks

```sh
node scripts/run-tests.mjs        # every suite; currently 27
node scripts/build-features.mjs   # regenerate site/features.html from source
node scripts/check-links.mjs http://localhost:4321 /
```

`site/features.html` is generated, not written by hand. Adding a command or an automation
and re-running the build is the whole process, which is what keeps the public feature list
from claiming something the bot does not do.
