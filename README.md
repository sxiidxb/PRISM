# PRISM

A Discord moderation bot: message scanning for CSAM codewords and explicit NSFW, a
username shield, a join gate, audit logging, welcome/auto-role/verification, tickets,
activity points and a web dashboard.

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
| **Pulse** | Message XP, levels, `/rank`, `/leaderboard` | Off |
| **Desk** | `/ticket-setup` panel, private ticket channels, close button | Off |
| **Spark** | `/poll` `/remind` `/announce` `/userinfo` `/serverinfo` `/avatar`, auto-responders | On |
| **Stream** | Twitch/YouTube/RSS feeds | Not built yet |

Module defaults are per server and only matter once the server is active.

---

## Activation flow

The order is fixed: sign in, add the bot, request activation, owner approves, everything
unlocks.

1. **Sign in first.** `/dashboard.html` sends a signed-out visitor into Discord OAuth.
   Signing in is step one because it is how PRISM learns which servers the person manages;
   there is nothing to add and nothing to request until it knows that.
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

```sh
npm install
cp .env.example .env      # fill in DISCORD_TOKEN, CLIENT_ID, DISCORD_CLIENT_SECRET, OWNER_DISCORD_ID
npm run doctor            # checks the whole install and says what is wrong, in order
npm start
```

The dashboard starts on `DASHBOARD_HOST:DASHBOARD_PORT` and only when
`DISCORD_CLIENT_SECRET` is set. Add `DASHBOARD_BASE_URL/callback` as the OAuth redirect
in the Developer Portal.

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
  still reports itself immediately.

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
src/dashboard/admin.js     owner panel: activate by id or name, requests, audit
src/dashboard/site.js      serves site/ from the same origin as the dashboard
src/services/keepalive.js  self-ping and login retry, for staying online
src/handlers/              message, member, interaction handling
src/commands/              slash commands, grouped by module
scripts/                   icon/site build, tests, publish
site/                      the public site, served by the bot at /
```

## Checks

```sh
node scripts/test-csrf.mjs       # every dashboard form renders a real token
node scripts/test-deletion.mjs   # case deletion and guild purge
node scripts/check-links.mjs http://localhost:4321 /
```
