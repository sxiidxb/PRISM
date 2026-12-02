# PRISM

**An acronym-style mod bot that scans for violations with quiet, focused precision.**

PRISM is one bot with modules ("spectra") you switch on per server: moderation, onboarding, engagement, tickets and utilities. It ships with a marketing site for **prismbot.cc.cd** (GitHub Pages), a Discord-OAuth dashboard, and a licence/activation system with an owner-only admin panel.

---

## The pieces

| Piece | Where it runs | What it does |
| --- | --- | --- |
| Marketing site | **GitHub Pages** → `https://prismbot.cc.cd` | Public landing page, module list, "I want PRISM", Add-to-Discord |
| Bot + dashboard + licence API | A persistent host (VPS / Railway / Render / Fly) → `https://dashboard.prismbot.cc.cd` | Gateway connection, Discord OAuth, activation, module settings, cases |
| Data | `data/prism.json` next to the bot | Guild settings, licences, keys, audit log, cases, XP |

> **Why the split:** GitHub Pages is static. It cannot run OAuth token exchange, a database or Stripe webhooks. The site is static by design; every login, activation and setting change happens on the bot's dashboard host. Point `dashboard.prismbot.cc.cd` at that host.

---

## Modules (per-server toggles)

| Module | Features | Default |
| --- | --- | --- |
| **Shield** | CSAM/NSFW automod, username shield, join gate, `/ban` `/kick` `/timeout` `/clear`, audit logging | On |
| **Onboarding** | Welcome/goodbye, auto-roles, button verification, `/rolepanel` | On |
| **Pulse** | Message XP, levels, `/rank`, `/leaderboard` | Off |
| **Desk** | `/ticket-setup` panel, private ticket channels, close button | Off |
| **Spark** | `/poll` `/remind` `/announce` `/userinfo` `/serverinfo` `/avatar`, auto-responders | On |
| **Stream** | Twitch/YouTube/RSS feeds | Not built yet |

Inactive servers keep **Shield's automod and join gate** running (safety does not depend on billing); every command and everything else is locked behind activation.

---

## Activation flow

1. Anyone can invite PRISM. `guildCreate` creates a guild config with `license.status = "inactive"`.
2. The owner presses **I want PRISM** on the site → Discord login → picks the server.
3. On the server's **Activation** tab they either:
   - redeem a licence key, or
   - send an activation request.
4. Keys and requests are handled in `/admin` (owner-only) or with `/prism-key`, `/prism-activate`, `/prism-deactivate`, `/prism-stats`, `/prism-leave`.
5. Every command checks the licence on the server side and replies with an **Activate on the dashboard** button when inactive.

Every activation, deactivation, extension, key creation and forced leave is written to an append-only audit log, visible in `/admin` and on each server's Activation tab.

### Licence keys

`/prism-key days:30` (or **Generate key** in `/admin`) → `PRISM-XXXX-XXXX-XXXX`, single use, activates the redeeming server for that many days. Lifetime = 0 days from `/admin` or `/prism-activate`.

### Owner lock

`OWNER_DISCORD_ID` (default `1052909930073567232`) is the only account allowed into `/admin`, `/api`-style admin routes and the `prism-*` bot commands. The check is server-side against the verified OAuth session — never a value from the browser.

---

## Deploy the site to GitHub Pages

The site lives in `site/` and `site/CNAME` already says `prismbot.cc.cd`. It is published from the **`gh-pages`** branch, which holds a copy of `site/` at its root — no workflow token scopes needed.

1. Push this repository to <https://github.com/sxiidxb/PRISM> (`main`), then republish the site whenever `site/` changes:
   ```bash
   git subtree push --prefix site origin gh-pages
   ```
2. Repo → **Settings → Pages → Build and deployment → Source: Deploy from a branch → `gh-pages` / (root) → Save**.
3. `.github/workflows/pages.yml` is an optional Actions-based alternative that uploads `site/` as an artifact; it needs a token with the `workflow` scope and **Source: GitHub Actions**. Branch deploys above work without it.
4. DNS at DNSSHE (your screenshot shows 0 records):
   - Apex `prismbot.cc.cd` → four **A** records: `185.199.108.153`, `185.199.109.153`, `185.199.110.153`, `185.199.111.153`
   - `www` → **CNAME** `sxiidxb.github.io`
   - Optional `dashboard` → **CNAME** the host that runs the bot.
5. In **Settings → Pages → Custom domain** enter `prismbot.cc.cd`, save, then enable **Enforce HTTPS** once the certificate is issued.

GitHub Pages does not support apex CNAME records; the A records above are the supported way.

### Host the dashboard

```bash
# on the bot host
npm install
cp .env.example .env
# DISCORD_TOKEN, CLIENT_ID, DISCORD_CLIENT_SECRET,
# OWNER_DISCORD_ID, DASHBOARD_BASE_URL=https://dashboard.prismbot.cc.cd
npm start
```

Add `https://dashboard.prismbot.cc.cd/callback` to **Developer Portal → OAuth2 → Redirects**. Put the process behind Caddy/Nginx with HTTPS and proxy to `127.0.0.1:3000` (`DASHBOARD_HOST=127.0.0.1` is safest). The dashboard starts automatically when `DISCORD_CLIENT_SECRET` is set.

---

## Bot setup

1. Developer Portal → **Bot** → enable **Server Members** and **Message Content** intents.
2. Invite:
   ```
   https://discord.com/api/oauth2/authorize?client_id=1577699284395229266&permissions=1099511720982&scope=bot%20applications.commands
   ```
3. `/setup` — creates `#prism-logs`, applies the balanced preset, shows activation status and the dashboard link.
4. Dashboard → server → **Modules** to switch spectra, **Activation** to redeem a key.

---

## Commands

| Command | Who | What |
| --- | --- | --- |
| `/setup` `/config` `/scan` `/case` `/stats` | Manage Server | Moderation configuration and history |
| `/ban` `/kick` `/timeout` `/clear` | staff | Manual moderation, also written to cases |
| `/rank` `/leaderboard` | everyone | Pulse XP |
| `/ticket-setup` | Manage Server | Post the ticket panel |
| `/rolepanel` | Manage Roles | Button role panel |
| `/poll` `/remind` `/announce` | everyone / Manage Server | Spark |
| `/report` `/help` `/ping` `/userinfo` `/serverinfo` `/avatar` | everyone | Utilities |
| `/prism-key` `/prism-activate` `/prism-deactivate` `/prism-stats` `/prism-leave` | **owner only** | Licensing |

---

## Dashboard

`https://dashboard.prismbot.cc.cd` — Discord OAuth (`identify guilds`), restricted to owners and **Manage Server**.

- **Overview** — licence banner, modules, 7-day stats, permission warnings
- **Modules** — Shield / Onboarding / Pulse / Desk / Spark toggles
- **Activation** — status, redeem key, request activation, licence history
- **Moderation / Username shield / Community / Logs / Cases** — full configuration (locked until activated)
- **`/admin`** — owner only: every server, licence state, approve/deny requests, activate/deactivate/extend, generate keys, force leave, audit log

Security: sessions are in-memory with HttpOnly/SameSite cookies, every mutation is CSRF-checked, all pages are server-rendered with a strict CSP, and admin routes re-check the session's Discord ID — no role, licence or guild ID is ever trusted from the browser.

---

## What is deliberately not built

Being explicit so nobody sells something it isn't:

- **Payments (Stripe).** The activation *mechanism* is real (keys, requests, admin approval, audit), but there is no Stripe Checkout or webhook. That needs `STRIPE_SECRET_KEY` + `STRIPE_WEBHOOK_SECRET` and a public HTTPS backend; GitHub Pages cannot do it. The admin approval + key flow is the working substitute today.
- **Stream module**, giveaways and AI chat.
- **Sharding / Postgres / Redis.** Settings are in one atomic JSON file, fine for a modest bot but not 2,000+ guilds. Before that scale: move to PostgreSQL, add Redis for licence cache and rate limits, and run `ShardingManager`. The licence check is already a single function (`licenseState`) so it can be swapped to a cached DB lookup without touching commands.

---

## Files

```
site/                      GitHub Pages landing page (index.html, styles.css, logo, CNAME)
.github/workflows/pages.yml  Pages deploy workflow
src/licensing.js           activation, expiry, keys, requests, owner lock
src/store.js               guild configs, licences, keys, audit, cases, XP
src/dashboard/             OAuth, server routes, pages, activation/admin pages
src/handlers/              messages, joins, nickname, buttons (verify/roles/tickets)
src/commands/              moderation, engagement, owner, utility, community
src/detection/             message rules, normalisation, username scoring
```

---

## Safety and legal notes

- PRISM stores **text and names only** — never images or files.
- Suspected CSAM: report to **Discord Trust & Safety** (<https://discord.com/safety>) and, in the US, **NCMEC CyberTipline** (<https://report.cybertip.org>). Do not download or forward material.
- Never commit `.env` or `data/`; keep buyer tokens on the buyer's own host.
