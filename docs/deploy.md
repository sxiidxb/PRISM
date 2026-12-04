# Running PRISM on a host

The bot has to stay running. Everything else in this document assumes that; no
amount of code makes an alive process out of one that was never started.

## What "always online" actually needs

A Discord bot holds a websocket to Discord's gateway. When the process stops, the
bot shows as offline immediately and catches up on nothing. So the requirements
are short:

1. A host that runs the process continuously. Not a serverless function, not
   anything that scales to zero.
2. Exactly **one** instance. Two processes answer the same events twice, which
   double-posts and double-punishes.
3. A public HTTPS address, because Discord sends the browser back to it after
   sign-in.
4. Somewhere for state to live across deploys: a mounted volume, or PostgreSQL
   via `DATABASE_URL`.

That is all. The rest is configuration.

## The address, and why it is one address now

The site and the dashboard are the same process, so they are the same host:

```
https://prismbot.cc.cd/                 the marketing site
https://prismbot.cc.cd/dashboard.html   the dashboard
https://prismbot.cc.cd/admin            the owner panel
https://prismbot.cc.cd/callback         OAuth redirect (set this in the portal)
```

There is no `dashboard.` subdomain to maintain. That split was the original
problem: the subdomain pointed at GitHub Pages, which does not run a bot, so every
dashboard link returned a Pages 404.

## DNS

Point **one** name at the host that runs the bot, and remove the records that
point anywhere else.

| Record | Name | Value |
| --- | --- | --- |
| `A` (or `CNAME`) | `prismbot.cc.cd` | the IPv4 address / hostname your platform gives you |
| `CNAME` | `www` | `prismbot.cc.cd` |
| — | `dashboard` | **delete it.** It must not exist; it is what broke. |

If the apex is a `CNAME` at your provider (Cloudflare calls this CNAME flattening,
many others support it), use that instead of an `A` record so the platform can move
its address without you editing DNS again.

Delete the four GitHub Pages `A` records if they are still on the apex
(`185.199.108.153`, `185.199.109.153`, `185.199.110.153`, `185.199.111.153`) and the
`sxiidxb.github.io` CNAMEs on `dashboard` and `www`.

### Checking it

After the change, from this repository:

```sh
node --input-type=module -e "console.log(await (await fetch('https://prismbot.cc.cd/healthz')).json())"
```

`{ ok: true, guilds: N }` means DNS, TLS and the bot are all right. A
`certificate`/`altname` error means DNS has not propagated or still points
elsewhere. Redirect loops mean `DASHBOARD_BASE_URL` is not the address you opened.

## Discord Developer Portal

Three values have to agree with the deployment, or sign-in fails *after* the person
has granted access, which looks like the site's fault:

| Where | Value |
| --- | --- |
| OAuth2 → Redirects | `https://prismbot.cc.cd/callback` (exactly, no trailing slash) |
| Bot → Privileged Gateway Intents | **Message Content** and **Server Members** on |
| Installation → Install Link | the bot invite, scopes `bot` + `applications.commands` |

Leave **Interactions Endpoint URL** and **Linked Roles Verification URL** empty.
PRISM is a gateway bot; filling either in makes Discord try to POST interactions to
a URL that does not answer them.

## Deploying

### Docker (any host)

```sh
docker build -t prism .
docker run -d --name prism --restart unless-stopped \
  --env-file .env \
  -p 3000:3000 \
  -v prism-data:/app/data \
  prism
```

`--restart unless-stopped` is the part that matters: it brings the bot back after a
crash or a host reboot. The volume is the part that stops a redeploy from wiping
warnings, cases and giveaways.

### Render

`render.yaml` is a blueprint for one always-on web service.

1. Push this repository to GitHub.
2. Render → **New** → **Blueprint**, pick the repository.
3. Fill the values marked `sync: false`: `DISCORD_TOKEN`, `CLIENT_ID`,
   `DISCORD_CLIENT_SECRET`, `OWNER_DISCORD_ID`, `DASHBOARD_BASE_URL`,
   `PUBLIC_SITE_URL`, and `DATABASE_URL` if you have one.
4. Set `DASHBOARD_BASE_URL` and `PUBLIC_SITE_URL` to the address Render gives the
   service, e.g. `https://prism.onrender.com`, then add that address to the
   Developer Portal's redirect list.

The free tier sleeps an idle service. Use a paid instance, or the bot will drop
offline after quiet periods.

### Railway, Fly, a VPS

The same two requirements: a process that is kept running, and a persistent disk
for `data/` (or `DATABASE_URL`). There is no platform-specific code.

### Running it on your own computer instead

No host is required. Point the dashboard at this machine and open it in a browser:

```sh
DASHBOARD_HOST=127.0.0.1
DASHBOARD_BASE_URL=http://127.0.0.1:3000
```

Add `http://127.0.0.1:3000/callback` to the Developer Portal redirect list, run
`npm start`, and open `http://127.0.0.1:3000/dashboard.html`. Discord still handles
sign-in; it just sends the browser back here. The site, the dashboard, activation and
the builder all work, and nothing is exposed to the internet. The one limitation is
reach: only this computer can open that address, so other server owners cannot sign in
until `DASHBOARD_BASE_URL` is a public HTTPS address. Binding `0.0.0.0` is allowed and
still produces a `127.0.0.1` address for the browser.

## Before you deploy

```sh
npm run check-deploy
```

It reports, in one screen, the configuration causes of "the bot is offline": a
missing token or owner id, a dashboard address that is local or plain `http`, a
redirect that is not `/callback`, and state that will not survive a redeploy. It
prints no secrets.

`DASHBOARD_BASE_URL` is not only for sign-in. It is the address PRISM builds a
banned member's appeal link from, so a wrong or local value means the link in
that DM goes nowhere. Set it to the public `https://` address before the first
ban, not after.

Then, once it is up:

```sh
npm run doctor
```

That one checks the live side: token validity, whether `CLIENT_ID` belongs to the
same application as the token, both privileged intents, whether commands are
actually registered, the server count, and whether the dashboard answers.

### One permission trap

The invite already asks for Manage Channels and Manage Roles, but Discord also
applies **role position**: a bot cannot create or manage a role above its own
highest role. If PRISM's role sits at the bottom of the list, `/prism-build` will
create every channel and then report that it could not create Admin, Moderator
and the rest. The result page names each one, so it is not silent, but the fix is
to drag PRISM's role near the top before building. The same applies to banning:
a member whose highest role is above PRISM's cannot be banned.

## The keepalive, and what it is not

The bot pings its own `/healthz` every four minutes. On a host that sleeps an idle
process, that traffic is enough to stop it idling.

It is not a replacement for a running process. It cannot start a stopped container,
and it does nothing on a localhost address, because nothing outside can reach it.
`npm run check-deploy` says which of the two situations you are in.

## Keeping the bot online

| Symptom | Cause | Fix |
| --- | --- | --- |
| Offline after a few minutes of quiet | host sleeps idle services | paid instance, or a public address so the keepalive works |
| Offline after every deploy | no persistent disk, and the process exited | mount a volume at `/app/data`, or set `DATABASE_URL` |
| Offline, log says `invalid token` | token rotated in the portal | update `DISCORD_TOKEN` |
| Offline, log says `disallowed intents` | an intent is off in the portal | turn on Message Content and Server Members |
| Online, but silent in a server | the server is not activated | activate it from `/admin` |
| Commands missing, bot online | registered against the wrong application | `CLIENT_ID` must match the token's application; `npm run doctor` checks this |
