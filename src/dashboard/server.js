import crypto from 'node:crypto';
import path from 'node:path';
import express from 'express';
import { ChannelType, PermissionFlagsBits } from 'discord.js';
import { env } from '../config.js';
import { ACTIONS } from '../store.js';
import { canManage, exchangeCode, fetchGuilds, fetchUser, authorizeUrl } from './auth.js';
import { safeInviteUrl } from '../invite.js';
import * as view from './render.js';
import * as builderView from './renderBuilder.js';
import * as licenseView from './renderLicense.js';
import * as admin from './admin.js';
import * as siteModule from './site.js';
import { oauthPlan, readTunnelState, TUNNEL_STATE_FILE } from '../services/cloudflare.js';
import {
  activateGuild,
  deactivateGuild,
  extendGuild,
  isOwner,
  licenseState,
  pendingRequestFor,
  requestActivation,
} from '../licensing.js';
import { sendVerifyPanel } from '../services/verification.js';
import { notifyOwnerOfRequest } from '../services/ownerNotify.js';
import { scanName } from '../detection/username.js';
import { error, log, warn } from '../util/log.js';
import { truncate } from '../util/format.js';
import { applyForm as applyAutomationForm } from '../automation/config.js';
import { pollGuildFeed, publishPost } from '../services/websiteFeed.js';
import { MessageError, sendToChannel } from '../services/messages.js';
import { buildBlueprint, splitChannelList } from '../services/builder.js';
import { applyBlueprint } from '../services/builderApply.js';
import * as renderAppeal from './renderAppeal.js';
import { appealIsOpen, postAppealToModmail } from '../services/appeals.js';
import { modmailStaffChannel } from '../services/modmail.js';
import { resolveLogChannel } from '../moderation/enforce.js';
import * as featureView from './renderFeatures.js';
import * as communityView from './renderCommunity.js';
import * as scannerModule from '../services/scanner.js';
import { THEME_SECTIONS, THEMES, sanitizeThemeMap, themeByKey } from '../services/presets.js';
import { COUNTER_TYPES, COUNTER_TYPE_IDS, counterName, counterValue, snapshotInvites } from '../services/utilities.js';
import { nextWeeklyReset } from '../services/levels.js';

const SESSION_MS = 7 * 86_400_000;
const SESSION_REFRESH_MS = 86_400_000;
const sessions = new Map();

// ------------------------------------------------------------------ helpers

function parseCookies(header = '') {
  const jar = {};
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    const key = part.slice(0, index).trim();
    if (!key) continue;
    jar[key] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return jar;
}

function safeEqual(a = '', b = '') {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

// Pages are rendered with the session's CSRF token inside every form.
// Wrapping res.send here means no page can forget it.
/**
 * Inject the CSRF token, and tell the shell whether to show the owner link.
 *
 * `isOwner` is decided here from the signed-in session against env.ownerId, never
 * from anything in the payload, so a page renderer cannot accidentally grant it.
 */
const render = (html, req) =>
  view.withCsrf(html, req?.session?.csrf ?? '', {
    isOwner: Boolean(req?.session && isOwner(req.session.userId, env.ownerId)),
  });

const bool = (body, key) => ['on', 'true', '1'].includes(body?.[key]);
const str = (body, key) => (typeof body?.[key] === 'string' ? body[key].trim() : '');
const num = (body, key, min, max, fallback) => {
  const parsed = Number.parseInt(body?.[key], 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
};
const arr = (value) =>
  Array.isArray(value) ? value.filter((item) => typeof item === 'string') : typeof value === 'string' ? [value] : [];
const validAction = (value, fallback) => (ACTIONS.includes(value) ? value : fallback);
const cap = (value) => value.charAt(0).toUpperCase() + value.slice(1);

function parseWords(text) {
  return String(text ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 200)
    .map((line) => {
      const [word, severity] = line.split(':').map((part) => part.trim());
      return {
        word: word.slice(0, 64),
        severity: ['low', 'medium', 'high'].includes(severity) ? severity : 'medium',
      };
    })
    .filter((entry) => entry.word);
}

const flashOf = (req) => {
  if (typeof req.query.err === 'string') return { type: 'bad', message: req.query.err };
  if (typeof req.query.ok === 'string') return { type: 'ok', message: req.query.ok };
  return null;
};

function channelItems(guild) {
  return [...guild.channels.cache.values()]
    .filter((channel) => channel.type === ChannelType.GuildText || channel.type === ChannelType.GuildAnnouncement)
    .sort((a, b) => a.rawPosition - b.rawPosition)
    .map((channel) => ({ id: channel.id, name: `#${channel.name}` }));
}

function roleItems(guild) {
  return [...guild.roles.cache.values()]
    .filter((role) => role.id !== guild.id && !role.managed)
    .sort((a, b) => b.position - a.position)
    .map((role) => ({ id: role.id, name: role.name }));
}

function voiceItems(guild) {
  return [...guild.channels.cache.values()]
    .filter((channel) => channel.type === ChannelType.GuildVoice)
    .sort((a, b) => a.rawPosition - b.rawPosition)
    .map((channel) => ({ id: channel.id, name: channel.name }));
}

/** Categories are listed separately: a ticket category is not a text channel. */
function categoryItems(guild) {
  return [...guild.channels.cache.values()]
    .filter((channel) => channel.type === ChannelType.GuildCategory)
    .sort((a, b) => a.rawPosition - b.rawPosition)
    .map((channel) => ({ id: channel.id, name: channel.name }));
}

/** The address a site should call. Prefers the configured public base URL. */
function publicBaseUrl(req) {
  const base = env.dashboardBaseUrl?.startsWith('http')
    ? env.dashboardBaseUrl.replace(/\/$/, '')
    : `${req.protocol}://${req.get('host')}`;
  return base;
}

const weekAgo = () => Date.now() - 7 * 86_400_000;

// ------------------------------------------------------------------ server

export function startDashboard(client) {
  // The dashboard no longer refuses to start without a client secret. Sign-in
  // needs one, but the process is still the best place to *say* that: a page
  // naming the missing value is far more useful than a console warning and a
  // closed port. Routes that need OAuth render the setup page instead.
  const canSignIn = Boolean(env.clientSecret && env.clientId);

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // The integration endpoint accepts JSON and sits before the form/CSRF layer,
  // because it is authenticated by a per-guild bearer token instead of a session.
  app.use('/api/integrations', express.json({ limit: '32kb' }));
  app.use(express.urlencoded({ extended: false, limit: '64kb' }));

  const secureCookies = env.dashboardBaseUrl.startsWith('https://');
  const cookieOptions = {
    httpOnly: true,
    sameSite: 'lax',
    secure: secureCookies,
    path: '/',
    maxAge: SESSION_MS,
  };

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=(), payment=()');
    res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
    // A script that survives the CSP must be hashed. The picker polls /healthz so
    // a page opened before the bot was added updates itself instead of sitting on
    // "Not added" until the person thinks to reload.
    const pickerScriptHash = `'sha256-${crypto
      .createHash('sha256')
      .update(view.GUILD_PICKER_SCRIPT)
      .digest('base64')}'`;

    res.setHeader(
      'Content-Security-Policy',
      `default-src 'none'; style-src 'unsafe-inline'; img-src https://cdn.discordapp.com data:; script-src ${pickerScriptHash}; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'`,
    );
    if (secureCookies) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });

  // ---- the marketing site, served from this same process
  //
  // It comes after the security headers and before the session routes, and only
  // takes paths that resolve to a real file in site/. Everything else falls
  // through untouched, so no dashboard route changes behaviour.
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();

    const resolved = siteModule.resolveSiteFile(req.path);
    if (!resolved.file) {
      // A missing asset is a real 404, not the dashboard's "page not found" page:
      // a broken image should not return HTML the browser then tries to render as
      // a picture.
      if (resolved.reason === 'missing file' && req.path.startsWith('/assets/')) {
        return res.status(404).type('text/plain').send('Not found');
      }
      return next();
    }

    // A marketing page needs a slightly wider policy than a dashboard page.
    // Setting it here rather than weakening the global one keeps dashboard
    // responses as strict as they were.
    res.setHeader('Content-Security-Policy', siteModule.SITE_CSP);
    siteModule.sendSiteFile(res, resolved);
  });

  // ---- throttle per address so one client cannot hammer sign-in or forms
  const attempts = new Map();
  const THROTTLE_MS = 60_000;
  const LIMITS = { login: 20, post: 60, general: 300 };

  app.use((req, res, next) => {
    const now = Date.now();
    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const bucket = req.path === '/login' || req.path === '/callback' ? 'login' : req.method === 'POST' ? 'post' : 'general';
    const key = `${ip}:${bucket}`;
    const entry = attempts.get(key);

    if (!entry || now - entry.start > THROTTLE_MS) {
      attempts.set(key, { start: now, count: 1 });
      return next();
    }
    entry.count += 1;
    if (entry.count > LIMITS[bucket]) {
      res.setHeader('Retry-After', String(Math.ceil((THROTTLE_MS - (now - entry.start)) / 1000)));
      return res.status(429).send(render(view.errorPage('Too many requests', 'Wait a minute and try again.'), req));
    }
    next();
  });

  const sweepAttempts = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of attempts) {
      if (now - entry.start > THROTTLE_MS) attempts.delete(key);
    }
  }, 60_000);
  sweepAttempts.unref?.();

  function readSession(req) {
    const sid = parseCookies(req.headers.cookie).prism_sid;
    if (!sid || sid.length !== 64) return { sid: null, session: null };
    const session = sessions.get(sid);
    if (!session) return { sid: null, session: null };
    if (session.expires <= Date.now()) {
      sessions.delete(sid);
      return { sid: null, session: null };
    }
    return { sid, session };
  }

  // Attach the session, and refresh it when it is close to expiring.
  app.use((req, res, next) => {
    const { sid, session } = readSession(req);
    if (!session) return next();

    if (session.expires - Date.now() < SESSION_REFRESH_MS) {
      session.expires = Date.now() + SESSION_MS;
      res.cookie('prism_sid', sid, cookieOptions);
    }

    req.session = session;
    req.sessionId = sid;
    next();
  });

  // ---- Ban appeals
  //
  // Registered before the CSRF middleware on purpose. The person opening these is
  // banned from the server, so they have no session and no CSRF token; the token
  // in the URL is the credential. Everything written here is scoped to the one
  // case that token names, and the form can only add a message to an existing
  // appeal, so there is nothing a cross-site post could usefully forge.
  app.get('/appeal/:token', async (req, res) => {
    const token = String(req.params.token ?? '');
    if (!/^[a-f0-9]{48}$/.test(token)) {
      return res.status(404).send(renderAppeal.appealGonePage('That link is not one PRISM made.'));
    }

    const appeal = client.store.findAppealByToken(token);
    if (!appeal) {
      return res.status(404).send(renderAppeal.appealGonePage('That link is not recognised. It may have been replaced by a newer one.'));
    }

    const caseEntry = client.store.getCase(appeal.guildId, appeal.caseId) ?? null;
    const guild = client.guilds.cache.get(appeal.guildId) ?? null;

    if (appeal.status !== 'pending') {
      return res.send(
        renderAppeal.appealPage({
          appeal,
          caseEntry: caseEntry ?? { id: appeal.caseId, label: 'Server rules' },
          guildName: guild?.name ?? 'the server',
          alreadyResolved: appeal.status === 'approved' ? 'approved' : 'denied',
        }),
      );
    }

    if (!appealIsOpen(appeal)) {
      return res
        .status(410)
        .send(renderAppeal.appealGonePage('That link has expired. Contact the server staff if you still want to appeal.'));
    }

    res.send(
      renderAppeal.appealPage({
        appeal,
        caseEntry: caseEntry ?? { id: appeal.caseId, label: 'Server rules' },
        guildName: guild?.name ?? 'the server',
      }),
    );
  });

  app.post('/appeal/:token', async (req, res) => {
    const token = String(req.params.token ?? '');
    const appeal = client.store.findAppealByToken(token);
    if (!appeal || !appealIsOpen(appeal)) {
      return res.status(404).send(renderAppeal.appealGonePage('That link is no longer usable.'));
    }
    if (appeal.status !== 'pending' || appeal.message) {
      return res.send(
        renderAppeal.appealPage({
          appeal,
          caseEntry: client.store.getCase(appeal.guildId, appeal.caseId) ?? { id: appeal.caseId, label: 'Server rules' },
          guildName: client.guilds.cache.get(appeal.guildId)?.name ?? 'the server',
          alreadyResolved: appeal.status === 'pending' ? null : appeal.status === 'approved' ? 'approved' : 'denied',
          error: appeal.status === 'pending' ? 'You have already sent this appeal. It is waiting for a person to read it.' : null,
          flash: appeal.status === 'pending' ? 'Your appeal has been sent.' : null,
        }),
      );
    }

    const message = truncate(String(req.body?.message ?? '').trim(), 1500);
    if (message.length < 10) {
      return res.send(
        renderAppeal.appealPage({
          appeal,
          caseEntry: client.store.getCase(appeal.guildId, appeal.caseId) ?? { id: appeal.caseId, label: 'Server rules' },
          guildName: client.guilds.cache.get(appeal.guildId)?.name ?? 'the server',
          error: 'Add a sentence or two about what happened, so a person has something to judge.',
        }),
      );
    }

    client.store.setAppealMessage(appeal.id, message);

    // The staff channel is where staff already work, so the appeal goes there
    // rather than to a queue nobody opens.
    const guild = client.guilds.cache.get(appeal.guildId);
    const config = client.store.getGuild(appeal.guildId);
    const staffChannel = guild ? modmailStaffChannel(client, guild, config) : null;
    const caseEntry = client.store.getCase(appeal.guildId, appeal.caseId) ?? null;
    let user = null;
    try {
      user = await client.users.fetch(appeal.userId);
    } catch {
      user = null;
    }

    if (staffChannel) {
      await postAppealToModmail({ channel: staffChannel, appeal, caseEntry, user });
    } else {
      // No ModMail inbox: fall back to the moderation log so the appeal is not
      // lost. A case that nobody can see is the thing this whole feature exists
      // to avoid.
      const logChannel = guild ? await resolveLogChannel(guild, config) : null;
      if (logChannel) await postAppealToModmail({ channel: logChannel, appeal, caseEntry, user });
      else warn(`Appeal #${appeal.id} has nowhere to go: no ModMail inbox and no log channel in ${appeal.guildId}.`);
    }

    res.send(
      renderAppeal.appealPage({
        appeal,
        caseEntry: caseEntry ?? { id: appeal.caseId, label: 'Server rules' },
        guildName: guild?.name ?? 'the server',
        flash: 'Your appeal has been sent. A person will read it; there is nothing else to do.',
      }),
    );
  });

  // ---- CSRF for mutations
  app.use((req, res, next) => {
    if (req.method !== 'POST') return next();
    // The integration endpoint authenticates with a bearer token, not a cookie,
    // so it cannot be forged from a browser and needs no CSRF value.
    if (req.path.startsWith('/api/integrations/')) return next();
    // JSON endpoints carry the token in a header, where a cross-site form cannot
    // put it. A missing or stale token is a JSON error, not an HTML page.
    if (req.path.startsWith('/api/')) {
      if (!req.session) return res.status(401).json({ error: 'sign in required' });
      if (!safeEqual(req.get('x-csrf-token') ?? '', req.session.csrf)) {
        return res.status(403).json({ error: 'missing or expired form token' });
      }
      return next();
    }
    if (!req.session) return res.status(401).send(render(view.errorPage('Sign in required', 'Your session expired.'), req));
    if (!safeEqual(req.body?._csrf, req.session.csrf)) {
      return res.status(403).send(render(view.errorPage('Request blocked', 'That form expired. Reload the page and try again.'), req));
    }
    next();
  });


  const requireSession = (req, res, next) => {
    if (!req.session) return res.redirect('/login');
    next();
  };

  const requireGuild = async (req, res, next) => {
    const guildId = req.params.id;
    if (!/^\d{17,20}$/.test(guildId)) {
      return res.status(400).send(render(view.errorPage('Bad server id', 'That does not look like a server id.'), req));
    }
    if (!req.session.guilds.some((guild) => guild.id === guildId)) {
      return res
        .status(403)
        .send(render(view.errorPage('No access', 'Only the owner or members with Manage Server can change settings.'), req));
    }
    const guild = client.guilds.cache.get(guildId) ?? (await client.guilds.fetch(guildId).catch(() => null));
    if (!guild) {
      return res.status(404).send(render(view.errorPage('PRISM is not in that server', 'Invite the bot first, then reload.'), req));
    }
    req.guild = guild;
    req.config = client.store.getGuild(guildId);
    req.license = licenseState(req.config);
    next();
  };

  const requireLicense = (req, res, next) => {
    if (req.license.active) return next();
    // Render a locked page rather than redirecting: a redirect loop is easy to
    // get wrong, and the manager needs a plain explanation of who to ask.
    const pendingRequest = pendingRequestFor(client.store, req.guild.id);
    return res.status(403).send(
      render(
        licenseView.lockedPage({
          user: req.session,
          guild: req.guild,
          license: req.license,
          pendingRequest,
          isOwnerView: isOwner(req.session.userId, env.ownerId),
        }),
        req,
      ),
    );
  };

  const requireOwner = (req, res, next) => {
    if (isOwner(req.session.userId, env.ownerId)) return next();
    return res.status(403).send(render(view.errorPage('Owner only', 'This page is restricted to the bot owner.'), req));
  };

  /**
   * How long this process has been up, in the shortest honest form.
   *
   * Shown on the owner panel because "is the bot online" is the first question
   * after a deploy, and a number that resets is easier to trust than a green dot.
   */
  const formatUptime = (bot) => {
    const ms = bot?.uptime ?? 0;
    if (!ms) return '—';
    const minutes = Math.floor(ms / 60_000);
    if (minutes < 60) return `${minutes}m`;
    const hours = Math.floor(minutes / 60);
    if (hours < 48) return `${hours}h ${minutes % 60}m`;
    return `${Math.floor(hours / 24)}d ${hours % 24}h`;
  };

  // ---- routes
  app.get('/healthz', (_req, res) => res.json({ ok: true, guilds: client.guilds.cache.size }));

  /**
   * The public leaderboard.
   *
   * Deliberately signed-out and unauthenticated: a vanity link is meant to be
   * pasted anywhere. It only ever exposes a display name, a level and an XP number
   * for servers that opted in, so there is nothing here that a member of that
   * server could not read in the channel the bot already posts in.
   */
  app.get('/lb/:slug', async (req, res) => {
    const slug = String(req.params.slug ?? '').toLowerCase();
    if (!/^[a-z0-9-]{3,40}$/.test(slug)) {
      return res.status(404).send(render(communityView.publicLeaderboardPage({ notFound: true }), req));
    }

    // A linear scan of the bot's own guild list: the number of servers is small for
    // a self-hosted bot, and indexing by slug in the store would be a second place
    // for the value to drift out of sync.
    let match = null;
    for (const guild of client.guilds.cache.values()) {
      const config = client.store.getGuild(guild.id);
      if (config.levels?.leaderboard?.vanitySlug === slug) {
        match = { guild, config };
        break;
      }
    }

    if (!match || !licenseState(match.config).active) {
      return res.status(404).send(render(communityView.publicLeaderboardPage({ notFound: true }), req));
    }

    const weekly = match.config.levels?.weekly?.enabled !== false;
    const top = weekly
      ? client.store.topWeeklyLevels(match.guild.id, 20)
      : client.store.topLevels(match.guild.id, 20);

    const rows = top.map((entry) => {
      const member = match.guild.members.cache.get(entry.userId);
      return {
        name: member?.displayName ?? `Member ${String(entry.userId).slice(-4)}`,
        level: entry.level ?? 0,
        xp: entry.xp ?? 0,
        weeklyXp: entry.weeklyXp ?? 0,
      };
    });

    const { formatCountdown } = await import('../services/levels.js');
    const resetAt = match.config.levels?.weekly?.nextResetAt;
    const resetIn = weekly && resetAt ? formatCountdown(resetAt - Date.now()) : null;

    res.send(render(
      communityView.publicLeaderboardPage({
        guildName: match.guild.name,
        guildIcon: match.guild.iconURL?.({ size: 128 }) ?? null,
        rows,
        weekly,
        resetIn,
      }), req),
    );
  });

  /**
   * Which of the signed-in person's servers the bot has just joined.
   *
   * The picker opens the invite in a new tab, so it cannot see that tab finish. It
   * asks here instead and, as soon as one of the servers it is waiting on appears,
   * sends the person straight to that server's dashboard. Only the caller's own
   * manageable servers are ever reported, so this reveals nothing about the bot.
   */
  app.get('/api/joined', requireSession, (req, res) => {
    const joined = req.session.guilds
      .map((guild) => guild.id)
      .filter((guildId) => client.guilds.cache.has(guildId));
    res.json({ joined });
  });

  // ================================================================ JSON API
  //
  // Small, explicit endpoints for the dashboard's own JavaScript and for a site
  // that wants to push posts. Every one is authenticated: either a signed-in
  // session with Manage Server, or the guild's bearer token.

  const requireApiSession = (req, res, next) => {
    if (!req.session) return res.status(401).json({ error: 'sign in required' });
    next();
  };

  const requireApiGuild = async (req, res, next) => {
    const guildId = req.params.guildId;
    if (!/^\d{17,20}$/.test(guildId)) return res.status(400).json({ error: 'invalid guild id' });

    if (!req.session.guilds.some((guild) => guild.id === guildId)) {
      return res.status(403).json({ error: 'you cannot manage that server' });
    }

    const guild = client.guilds.cache.get(guildId) ?? (await client.guilds.fetch(guildId).catch(() => null));
    if (!guild) return res.status(404).json({ error: 'PRISM is not in that server' });

    req.guild = guild;
    req.config = client.store.getGuild(guildId);
    req.license = licenseState(req.config);
    next();
  };

  const requireApiLicense = (req, res, next) => {
    if (!req.license.active) return res.status(403).json({ error: 'this server is not activated' });
    next();
  };

  // Config mirror. Read returns the safe subset; write accepts only switches and
  // simple values, never licence fields.
  app.get('/api/guilds/:guildId/config', requireApiSession, requireApiGuild, (req, res) => {
    res.json({
      guild: { id: req.guild.id, name: req.guild.name },
      license: req.license,
      modules: req.config.modules,
      automations: req.config.automations,
      modmail: {
        enabled: req.config.modmail.enabled,
        inboxChannelId: req.config.modmail.inboxChannelId,
        logChannelId: req.config.modmail.logChannelId,
        staffRoleId: req.config.modmail.staffRoleId,
        anonymous: req.config.modmail.anonymous,
        openThreads: req.config.modmail.openThreads ?? 0,
        snippets: (req.config.modmail.snippets ?? []).map((snippet) => snippet.name),
      },
      websiteFeed: {
        enabled: req.config.websiteFeed?.enabled ?? false,
        url: req.config.websiteFeed?.url ?? '',
        channelId: req.config.websiteFeed?.channelId ?? null,
        lastCheckedAt: req.config.websiteFeed?.lastCheckedAt ?? null,
        lastError: req.config.websiteFeed?.lastError ?? null,
      },
    });
  });

  app.put('/api/guilds/:guildId/config', requireApiSession, requireApiGuild, requireApiLicense, (req, res) => {
    const body = req.body ?? {};

    if (body.modules && typeof body.modules === 'object') {
      for (const key of ['shield', 'onboarding', 'pulse', 'desk', 'spark', 'modmail']) {
        if (key in body.modules) req.config.modules[key] = Boolean(body.modules[key]);
      }
    }

    if (body.automations && typeof body.automations === 'object') {
      for (const [group, value] of Object.entries(body.automations)) {
        if (!req.config.automations[group] || typeof value !== 'object' || value === null) continue;
        if ('enabled' in value) req.config.automations[group].enabled = Boolean(value.enabled);
      }
    }

    if (body.websiteFeed && typeof body.websiteFeed === 'object') {
      if ('enabled' in body.websiteFeed) req.config.websiteFeed.enabled = Boolean(body.websiteFeed.enabled);
      if (typeof body.websiteFeed.url === 'string') req.config.websiteFeed.url = body.websiteFeed.url.slice(0, 500);
      if (typeof body.websiteFeed.channelId === 'string' && req.guild.channels.cache.has(body.websiteFeed.channelId)) {
        req.config.websiteFeed.channelId = body.websiteFeed.channelId;
      }
    }

    client.store.touchGuild(req.guild.id);
    res.json({ ok: true, modules: req.config.modules, automations: req.config.automations });
  });

  // Send a message from the dashboard's own JavaScript.
  app.post('/api/guilds/:guildId/send-message', requireApiSession, requireApiGuild, requireApiLicense, async (req, res) => {
    const body = req.body ?? {};
    try {
      const { message, channel } = await sendToChannel(req.guild, body.channelId, {
        content: body.content,
        title: body.title,
        description: body.description,
        color: body.color,
      });
      client.store.addAudit({
        guildId: req.guild.id,
        actorId: req.session.userId,
        actorTag: req.session.username,
        action: 'send-message',
        detail: `#${channel.name} · ${message.id}`,
      });
      res.json({ ok: true, messageId: message.id, channelId: channel.id });
    } catch (err) {
      const status = err instanceof MessageError ? 400 : 500;
      if (status === 500) error('send-message failed', err);
      res.status(status).json({ error: err.message });
    }
  });

  // Website post webhook. Auth is the guild's own token, compared in constant
  // time, so one server's token cannot act on another server.
  app.post('/api/integrations/website-post', async (req, res) => {
    const body = req.body ?? {};
    const guildId = String(body.guildId ?? '').trim();
    const token = String(req.get('authorization') ?? '').replace(/^Bearer\s+/i, '').trim();
    if (!/^\d{17,20}$/.test(guildId)) return res.status(400).json({ error: 'guildId is required' });
    if (!token) return res.status(401).json({ error: 'missing token' });

    const guild = client.guilds.cache.get(guildId) ?? (await client.guilds.fetch(guildId).catch(() => null));
    if (!guild) return res.status(404).json({ error: 'PRISM is not in that server' });

    const config = client.store.getGuild(guildId);
    if (!licenseState(config).active) return res.status(403).json({ error: 'server is not activated' });
    if (!config.websiteFeed?.token) return res.status(403).json({ error: 'website sync is not set up' });
    if (!safeEqual(token, config.websiteFeed.token)) return res.status(401).json({ error: 'bad token' });

    const action = body.action === 'Updated' ? 'Updated' : 'Published';

    try {
      const result = await publishPost(client, guild, config, { ...body, channelId: body.channelId ?? config.websiteFeed.channelId }, { action });
      res.json({ ok: true, action, messageId: result.messageId, edited: result.updated });
    } catch (err) {
      const status = err instanceof MessageError ? 400 : 500;
      if (status === 500) error('website-post failed', err);
      res.status(status).json({ error: err.message });
    }
  });

  app.get('/', (req, res) => {
    if (req.session) return res.redirect('/guilds');
    if (!canSignIn) {
      return res.send(
        render(view.setupPage({ missing: dashboardMissing(), offlineReason: client.isReady?.() ? null : offlineReason() }), req),
      );
    }
    res.send(
      render(
        view.landingPage({
          error: typeof req.query.err === 'string' ? req.query.err : null,
          configured: true,
          offline: client.isReady?.() ? null : offlineReason(),
        }),
        req,
      ),
    );
  });

  /**
   * The dashboard's friendly address.
   *
   * A server manager should not have to remember whether the dashboard is a
   * subdomain, a path or a port. `/dashboard.html` is the address printed in the
   * site's header, its footer and its install page, so it must always land
   * somewhere usable.
   *
   * It redirects to `/dashboard` rather than straight into OAuth on purpose. A
   * jump into Discord fails with Discord's own error page when the redirect URL
   * is not registered yet, which is a dead end; `/dashboard` shows the sign-in
   * page or the setup page instead, and both say what to fix.
   */
  app.get('/dashboard.html', (req, res) => {
    if (req.session) return res.redirect('/guilds');
    return res.redirect('/dashboard');
  });

  // Without a session `/dashboard` is the sign-in page; `requireSession` sends
  // people to `/login` from the guild routes, so this needs to be reachable
  // signed out. Signed in, it goes to the server list.
  app.get('/dashboard', (req, res) => {
    if (!req.session) {
      if (!canSignIn) {
        return res.send(
          render(view.setupPage({ missing: dashboardMissing(), offlineReason: client.isReady?.() ? null : offlineReason() }), req),
        );
      }
      return res.send(
        render(
          view.landingPage({
            error: typeof req.query.err === 'string' ? req.query.err : null,
            configured: true,
            offline: client.isReady?.() ? null : offlineReason(),
          }),
          req,
        ),
      );
    }
    return res.redirect('/guilds');
  });

  app.get('/login', (req, res) => {
    if (!canSignIn) return res.redirect('/setup-error');
    const state = crypto.randomBytes(24).toString('hex');
    res.cookie('prism_state', state, { ...cookieOptions, maxAge: 10 * 60_000 });
    res.redirect(authorizeUrl(state));
  });

  app.get('/callback', async (req, res) => {
    const cookies = parseCookies(req.headers.cookie);
    const { code, state, error: oauthError } = req.query;

    if (oauthError) {
      return res.redirect(`/dashboard?err=${encodeURIComponent('Discord denied the sign-in.')}`);
    }
    if (!code || !state || !cookies.prism_state || !safeEqual(String(state), cookies.prism_state)) {
      return res.redirect(`/dashboard?err=${encodeURIComponent('Sign-in state did not match. Try again.')}`);
    }
    res.clearCookie('prism_state', { path: '/' });

    try {
      const token = await exchangeCode(String(code));
      const [user, guilds] = await Promise.all([fetchUser(token.access_token), fetchGuilds(token.access_token)]);

      const manageable = guilds
        .filter(canManage)
        .map((guild) => ({ id: guild.id, name: guild.name, icon: guild.icon ?? null }));

      const sid = crypto.randomBytes(32).toString('hex');
      sessions.set(sid, {
        userId: user.id,
        username: user.global_name || user.username,
        avatar: user.avatar,
        guilds: manageable,
        csrf: crypto.randomBytes(24).toString('hex'),
        expires: Date.now() + SESSION_MS,
      });

      res.cookie('prism_sid', sid, cookieOptions);
      log(`Dashboard sign-in: ${user.username} (${manageable.length} manageable guilds)`);

      // One server? There is nothing to choose, so land on its page rather than a
      // picker with a single card. That is the "log in and you are in" path.
      //
      // Only when PRISM is actually in it, though. Sending someone to their
      // server's page before the bot has joined would show "PRISM is not in that
      // server" - a dead end at the exact moment they need the Add button.
      if (manageable.length === 1 && client.guilds.cache.has(manageable[0].id)) {
        return res.redirect(`/g/${manageable[0].id}`);
      }
      res.redirect('/guilds');
    } catch (err) {
      error('Dashboard OAuth failed', err.message);
      res.redirect(`/dashboard?err=${encodeURIComponent('Discord sign-in failed. Check the client secret and redirect URL.')}`);
    }
  });

  // POST-only so another site cannot sign you out with a bare link.
  const logout = (req, res) => {
    if (req.sessionId) sessions.delete(req.sessionId);
    res.clearCookie('prism_sid', { path: '/' });
    res.redirect('/');
  };
  app.post('/logout', logout);
  // Old links still work, but no state changes on a GET from another origin.
  app.get('/logout', (req, res) => {
    const sameOrigin = !req.headers.referer || req.headers.referer.startsWith(env.dashboardBaseUrl);
    if (!sameOrigin) return res.redirect('/');
    logout(req, res);
  });

  app.get('/guilds', requireSession, (req, res) => {
    // `offline` is the single source of truth for "the cache is empty because the
    // bot is not connected" versus "you really have not added PRISM". Without it
    // every card would read "Not added" and the Add button would look broken.
    const offline = client.isReady?.() ? null : offlineReason();
    res.send(render(
      view.guildPickerPage({
        user: req.session,
        guilds: req.session.guilds,
        botGuildIds: new Set(client.guilds.cache.keys()),
        licenses: Object.fromEntries(
          req.session.guilds.map((guild) => [guild.id, licenseState(client.store.getGuild(guild.id))]),
        ),
        inviteBase: safeInviteUrl(),
        flash: flashOf(req),
        isOwnerView: isOwner(req.session.userId, env.ownerId),
        offline,
        tunnel: currentTunnel(),
      }), req),
    );
  });

  /**
   * The one invite link the dashboard hands out: this server's, if the person
   * manages one, or the plain invite otherwise.
   *
   * A separate route rather than embedding the URL in the page so the target can
   * open in a new tab, which is what makes "sign in, add the bot, come back and
   * the dashboard is already showing it" work: the dashboard tab stays put and
   * refreshes itself.
   */
  app.get('/invite', requireSession, (req, res) => {
    const guildId = typeof req.query.guild === 'string' ? req.query.guild : '';
    const managed = req.session.guilds.some((guild) => guild.id === guildId);
    const url = safeInviteUrl(managed ? { guildId, lockGuild: true } : {});

    if (!url) return res.redirect('/setup-error');
    return res.redirect(url);
  });

  // Short public paths. The links the bot and the site hand out use
  // /dashboard/<guildId>, so they keep working even though the real page lives
  // at /g/<id>. A redirect (not a second renderer) keeps one implementation.
  // `/dashboard` itself is defined earlier, where it can also serve a signed-out
  // visitor the sign-in page instead of bouncing them to /login.
  app.get('/dashboard/:id/:page', requireSession, (req, res) => {
    const guildId = req.params.id;
    const page = String(req.params.page ?? '');
    // Only the known feature pages, so this cannot be used to bounce a user
    // anywhere. A path is not a URL, but a whitelist costs nothing.
    const pages = new Set([
      'activation', 'moderation', 'username', 'community', 'automations',
      'modmail', 'website', 'scheduled', 'scan', 'send', 'logs', 'cases', 'appeals', 'rules', 'builder',
      'cards', 'levels', 'utilities', 'engagement',
    ]);
    if (!/^\d{17,20}$/.test(guildId) || !pages.has(page)) return res.redirect('/guilds');
    return res.redirect(`/g/${guildId}/${page}`);
  });

  app.get('/dashboard/:id', requireSession, (req, res) => {
    const guildId = req.params.id;
    if (!/^\d{17,20}$/.test(guildId)) return res.redirect('/guilds');
    return res.redirect(`/g/${guildId}`);
  });

  // A visible explanation instead of a dead invite button when CLIENT_ID is not
  // configured. This is a setup error, not a user error, so the page names the
  // value and offers the same fix list as the sign-in redirect.
  app.get('/setup-error', (req, res) => {
    const missing = dashboardMissing();
    if (!missing.length) return res.redirect('/dashboard');

    res.status(503).send(
      render(
        view.setupPage({
          missing,
          offlineReason: !env.token
            ? 'DISCORD_TOKEN is empty, so PRISM is not connected to Discord. The dashboard still runs.'
            : null,
        }),
        req,
      ),
    );
  });

  /** Values the dashboard needs that are empty. Used by the setup page. */
  function dashboardMissing() {
    const missing = [];
    if (!env.clientSecret) missing.push('DISCORD_CLIENT_SECRET');
    if (!env.clientId) missing.push('CLIENT_ID');
    return missing;
  }

  /**
   * Why the bot is not connected, in one sentence, or null when it is.
   *
   * `client.isReady()` is the honest check: the object exists before login, so
   * truthiness proves nothing. A missing token is named separately because it is
   * the fixable cause and the one the operator can act on.
   */
  function offlineReason() {
    if (!env.token) {
      return 'DISCORD_TOKEN is empty in .env, so the bot has no way to connect. Add it and restart.';
    }
    if (!client.isReady?.()) {
      return 'The bot is starting or the login failed. Check the console for the reason, fix .env, then restart.';
    }
    return null;
  }

  /**
   * The tunnel that is currently publishing this machine, if one is fresh.
   *
   * Read on every page render rather than cached at startup, because the whole
   * point is that a quick tunnel's URL is only known once cloudflared prints it.
   * The staleness rule lives in the helper, so a dead hostname is never shown.
   *
   * The read is synchronous by nature (a tiny JSON file), so it is cached for a
   * moment. Page renders should not each block the event loop on disk I/O, and a
   * tunnel that starts is still visible within seconds. Cache misses on an empty
   * result are not cached, so the first tunnel to start shows up immediately.
   */
  let tunnelCache = { at: 0, value: null };
  function currentTunnel() {
    const now = Date.now();
    if (now - tunnelCache.at < 3000) return tunnelCache.value;

    const state = readTunnelState({ file: path.resolve(TUNNEL_STATE_FILE) });
    const value = state ? { ...state, oauth: oauthPlan(state.url) } : null;
    tunnelCache = { at: value ? now : 0, value };
    return value;
  }

  app.get('/g/:id', requireSession, requireGuild, requireLicense, (req, res) => {
    const guild = req.guild;
    res.send(render(
      view.overviewPage({
        user: req.session,
        guild,
        config: req.config,
        stats: client.store.stats(guild.id, weekAgo()),
        license: req.license,
        flash: flashOf(req),
      }), req),
    );
  });

  // The activation page stays reachable while inactive: it is where a manager
  // asks the owner to switch the server on. It cannot grant anything itself.
  app.get('/g/:id/activation', requireSession, requireGuild, (req, res) => {
    const pendingRequest = pendingRequestFor(client.store, req.guild.id);

    res.send(render(
      licenseView.activationPage({
        user: req.session,
        guild: req.guild,
        config: req.config,
        license: req.license,
        audit: client.store.listAudit({ guildId: req.guild.id, limit: 25 }),
        pendingRequest,
        isOwnerView: isOwner(req.session.userId, env.ownerId),
        flash: flashOf(req),
      }), req),
    );
  });

  app.post('/g/:id/request', requireSession, requireGuild, async (req, res) => {
    const request = requestActivation(client.store, req.guild.id, {
      userId: req.session.userId,
      userTag: req.session.username,
      note: str(req.body, 'note').slice(0, 400),
    });

    // The request is saved before this runs, so a failed DM cannot lose it. The
    // owner is told anyway, because a panel nobody opens is not a notification.
    const notified = await notifyOwnerOfRequest(client, {
      request,
      guildId: req.guild.id,
      guildName: req.guild.name,
    }).catch(() => ({ sent: false, reason: 'unexpected error' }));

    // What the manager is told depends on whether the owner was actually reached.
    // Saying "the owner has been told" when they have not is worse than saying
    // nothing: it makes a stuck request look handled.
    const message = notified.sent
      ? 'Request sent. The owner has been notified and has to approve it before this server switches on.'
      : 'Request sent and it is waiting in the owner panel. The owner was not messaged directly, so it may take a little longer.';

    res.redirect(`/g/${req.guild.id}/activation?ok=${encodeURIComponent(message)}`);
  });

  app.get('/g/:id/modules', requireSession, requireGuild, requireLicense, (req, res) => {
    res.send(render(
      licenseView.modulesPage({
        user: req.session,
        guild: req.guild,
        config: req.config,
        license: req.license,
        flash: flashOf(req),
      }), req),
    );
  });

  app.post('/g/:id/modules', requireSession, requireGuild, requireLicense, (req, res) => {
    const body = req.body;
    req.config.modules = {
      shield: bool(body, 'moduleShield'),
      onboarding: bool(body, 'moduleOnboarding'),
      pulse: bool(body, 'modulePulse'),
      desk: bool(body, 'moduleDesk'),
      stream: false,
      spark: bool(body, 'moduleSpark'),
      modmail: bool(body, 'moduleModmail'),
    };
    client.store.touchGuild(req.guild.id);
    res.redirect(`/g/${req.guild.id}/modules?ok=${encodeURIComponent('Modules saved.')}`);
  });

  app.get('/g/:id/moderation', requireSession, requireGuild, requireLicense, (req, res) => {
    res.send(render(
      view.moderationPage({
        user: req.session,
        guild: req.guild,
        config: req.config,
        channels: channelItems(req.guild),
        roles: roleItems(req.guild),
        flash: flashOf(req),
      }), req),
    );
  });

  app.post('/g/:id/moderation', requireSession, requireGuild, requireLicense, (req, res) => {
    const config = req.config;
    const body = req.body;

    config.enabled = bool(body, 'enabled');
    config.deleteMessages = bool(body, 'deleteMessages');
    config.dmUser = bool(body, 'dmUser');
    config.allowNsfwChannels = bool(body, 'allowNsfwChannels');
    config.logChannelId = req.guild.channels.cache.has(str(body, 'logChannelId'))
      ? str(body, 'logChannelId')
      : null;

    for (const severity of ['critical', 'high', 'medium', 'low']) {
      config.actions[severity] = validAction(body[`action${cap(severity)}`], config.actions[severity]);
      config.timeoutMinutes[severity] = num(
        body,
        `minutes${cap(severity)}`,
        0,
        40_320,
        config.timeoutMinutes[severity],
      );
    }

    config.escalation.enabled = bool(body, 'escalationEnabled');
    config.escalation.threshold = num(body, 'escalationThreshold', 2, 10, config.escalation.threshold);
    config.escalation.windowDays = num(body, 'escalationWindowDays', 1, 90, config.escalation.windowDays);
    config.escalation.newAccountDays = num(body, 'escalationNewAccountDays', 0, 365, config.escalation.newAccountDays);
    config.escalation.newAccountAction = ['kick', 'ban', 'timeout'].includes(body.escalationNewAccountAction)
      ? body.escalationNewAccountAction
      : config.escalation.newAccountAction;
    config.escalation.bareProfileAction = ['kick', 'ban'].includes(body.escalationBareProfileAction)
      ? body.escalationBareProfileAction
      : (config.escalation.bareProfileAction ?? 'ban');
    config.escalation.veteranAction = ['kick', 'ban', 'timeout'].includes(body.escalationVeteranAction)
      ? body.escalationVeteranAction
      : config.escalation.veteranAction;
    config.escalation.veteranTimeoutMinutes = num(
      body,
      'escalationVeteranMinutes',
      1,
      40_320,
      config.escalation.veteranTimeoutMinutes,
    );

    config.trustedRoleIds = arr(body.trustedRoleIds).filter((id) => req.guild.roles.cache.has(id));
    config.exemptChannelIds = arr(body.exemptChannelIds).filter((id) => req.guild.channels.cache.has(id));
    config.customWords = parseWords(body.customWords);

    client.store.touchGuild(req.guild.id);
    res.redirect(`/g/${req.guild.id}/moderation?ok=${encodeURIComponent('Moderation settings saved.')}`);
  });

  app.get('/g/:id/username', requireSession, requireGuild, requireLicense, (req, res) => {
    const filter = req.config.usernameFilter;
    const testName = typeof req.query.test === 'string' ? req.query.test.trim().slice(0, 64) : '';
    let testResult = null;
    if (testName) {
      const scan = scanName(testName, filter);
      testResult = { ...scan, blocked: scan.score >= (filter.threshold ?? 3) };
    }

    res.send(render(
      view.usernamePage({
        user: req.session,
        guild: req.guild,
        config: req.config,
        flash: flashOf(req),
        testResult,
      }), req),
    );
  });

  app.post('/g/:id/username', requireSession, requireGuild, requireLicense, (req, res) => {
    const filter = req.config.usernameFilter;
    const body = req.body;

    filter.enabled = bool(body, 'usernameEnabled');
    filter.ignoreBots = bool(body, 'usernameIgnoreBots');
    filter.action = body.usernameAction === 'kick' ? 'kick' : 'ban';
    filter.nicknameAction = ['reset', 'kick', 'ban'].includes(body.nicknameAction)
      ? body.nicknameAction
      : filter.nicknameAction;
    filter.threshold = num(body, 'usernameThreshold', 1, 12, filter.threshold);
    filter.customWords = parseWords(body.usernameWords).map((entry) => ({ word: entry.word }));

    client.store.touchGuild(req.guild.id);
    res.redirect(`/g/${req.guild.id}/username?ok=${encodeURIComponent('Username shield saved.')}`);
  });

  app.get('/g/:id/community', requireSession, requireGuild, requireLicense, (req, res) => {
    res.send(render(
      view.communityPage({
        user: req.session,
        guild: req.guild,
        config: req.config,
        channels: channelItems(req.guild),
        categories: categoryItems(req.guild),
        roles: roleItems(req.guild),
        flash: flashOf(req),
      }), req),
    );
  });

  app.post('/g/:id/community', requireSession, requireGuild, requireLicense, (req, res) => {
    const config = req.config;
    const body = req.body;
    const text = (key, max) => str(body, key).slice(0, max);

    config.welcome.enabled = bool(body, 'welcomeEnabled');
    config.welcome.channelId = req.guild.channels.cache.has(str(body, 'welcomeChannelId'))
      ? str(body, 'welcomeChannelId')
      : null;
    config.welcome.message = text('welcomeMessage', 500) || config.welcome.message;
    config.welcome.goodbyeEnabled = bool(body, 'goodbyeEnabled');
    config.welcome.goodbyeMessage = text('goodbyeMessage', 500) || config.welcome.goodbyeMessage;

    config.autorole.enabled = bool(body, 'autoroleEnabled');
    config.autorole.roleIds = arr(body.autoroleRoleIds).filter((id) => req.guild.roles.cache.has(id));

    config.verification.enabled = bool(body, 'verificationEnabled');
    config.verification.roleId = req.guild.roles.cache.has(str(body, 'verificationRoleId'))
      ? str(body, 'verificationRoleId')
      : null;
    config.verification.channelId = req.guild.channels.cache.has(str(body, 'verificationChannelId'))
      ? str(body, 'verificationChannelId')
      : null;
    config.verification.message = text('verificationMessage', 1000) || config.verification.message;

    // Tickets: staff role, category and log channel. The panel is posted from
    // the same page, so setup is one screen.
    config.tickets = config.tickets ?? {};
    config.tickets.staffRoleId = req.guild.roles.cache.has(str(body, 'ticketStaffRoleId'))
      ? str(body, 'ticketStaffRoleId')
      : null;
    config.tickets.categoryId = req.guild.channels.cache.get(str(body, 'ticketCategoryId'))?.type === ChannelType.GuildCategory
      ? str(body, 'ticketCategoryId')
      : null;
    config.tickets.logChannelId = req.guild.channels.cache.has(str(body, 'ticketLogChannelId'))
      ? str(body, 'ticketLogChannelId')
      : null;

    // Level roles: read the fixed rows, keep only roles that still exist, and
    // store ascending so the ladder logic does not need to sort on every message.
    config.levels = config.levels ?? {};
    config.levels.enabled = bool(body, 'levelsEnabled');
    const ladder = [];
    for (const level of [5, 10, 15, 20, 30, 40, 50, 75]) {
      const roleId = str(body, `levelRole_${level}`);
      if (roleId && req.guild.roles.cache.has(roleId)) {
        ladder.push({ level, roleId });
      }
    }
    config.levels.roles = ladder.sort((a, b) => a.level - b.level);

    // Custom commands. Names are normalised to lowercase and de-duplicated: two
    // triggers that differ only by case would be one command to every member and
    // two to the matcher, which is the worst of both.
    config.customCommandsEnabled = bool(body, 'customCommandsEnabled');
    config.customCommandPrefix = (text('customCommandPrefix', 4) || '!').trim() || '!';
    const commands = [];
    const seen = new Set();
    for (const index of ['1', '2', '3', '4']) {
      const name = text(`cmdName${index}`, 32).toLowerCase().replace(/[^a-z0-9_-]/g, '');
      const response = text(`cmdReply${index}`, 1800);
      if (!name || !response || seen.has(name)) continue;
      seen.add(name);
      const cooldown = Number.parseInt(str(body, `cmdCooldown${index}`), 10);
      commands.push({
        name,
        response,
        cooldownSeconds: Number.isFinite(cooldown) ? Math.max(0, Math.min(3600, cooldown)) : 5,
        roleIds: [],
        channelIds: [],
      });
    }
    config.customCommands = commands;

    // Counting and suggestions. The channel id is the switch, so clearing the
    // select turns the feature off rather than leaving it pointing somewhere.
    config.counting = config.counting ?? {};
    config.counting.channelId = req.guild.channels.cache.has(str(body, 'countingChannelId'))
      ? str(body, 'countingChannelId')
      : null;
    if (!config.counting.channelId) {
      config.counting.lastUserId = null;
    }

    config.suggestions = config.suggestions ?? {};
    config.suggestions.channelId = req.guild.channels.cache.has(str(body, 'suggestionChannelId'))
      ? str(body, 'suggestionChannelId')
      : null;
    config.suggestions.upvote = text('suggestionUpvote', 8) || '👍';
    config.suggestions.downvote = text('suggestionDownvote', 8) || '👎';

    client.store.touchGuild(req.guild.id);
    res.redirect(`/g/${req.guild.id}/community?ok=${encodeURIComponent('Community settings saved.')}`);
  });

  // ------------------------------------------------------------------- scan
  //
  // A scan is a suggestion, never a change. The page shows what was found and
  // the owner applies the parts they want; applying writes through the same
  // config the settings pages use.

  app.get('/g/:id/scan', requireSession, requireGuild, requireLicense, (req, res) => {
    res.send(render(
      featureView.scanPage({
        user: req.session,
        guild: req.guild,
        scan: req.config.scanned,
        flash: flashOf(req),
      }), req),
    );
  });

  // Re-run the scan. Slow enough (AutoMod fetch) that the browser waits, which
  // is fine for a form post; the result lands on the same page.
  app.post('/g/:id/scan', requireSession, requireGuild, requireLicense, async (req, res) => {
    const { scanGuild } = await import('../services/scanner.js');

    try {
      const summary = await scanGuild(req.guild, {
        config: req.config,
        clientUserId: client.user?.id ?? null,
      });
      client.store.saveScan(req.guild.id, summary, { by: req.session.userId });
      res.redirect(
        `/g/${req.guild.id}/scan?ok=${encodeURIComponent(
          `Scan finished: ${summary.suggestions.length} suggestion(s), ${summary.warnings.length} warning(s).`,
        )}`,
      );
    } catch (err) {
      error('Dashboard scan failed', err);
      res.redirect(`/g/${req.guild.id}/scan?err=${encodeURIComponent('The scan could not finish. Try again in a moment.')}`);
    }
  });

  // Apply one suggestion, or every one. A field is only written when it is on
  // the scanner's whitelist and the target still exists in the guild, so a
  // stale scan cannot write a channel id that was deleted since.
  app.post('/g/:id/scan/apply', requireSession, requireGuild, requireLicense, (req, res) => {
    const { isScannable, writePath } = scannerModule;
    const applyAll = bool(req.body, 'applyAll');
    const field = str(req.body, 'field');

    const scanned = req.config.scanned;
    if (!scanned || !Array.isArray(scanned.suggestions) || !scanned.suggestions.length) {
      return res.redirect(`/g/${req.guild.id}/scan?err=${encodeURIComponent('There is nothing to apply. Run a scan first.')}`);
    }

    const pending = scanned.suggestions.filter((entry) => !entry.applied);
    const chosen = applyAll ? pending : pending.filter((entry) => entry.field === field);

    if (!chosen.length) {
      return res.redirect(`/g/${req.guild.id}/scan?err=${encodeURIComponent('That suggestion has already been applied.')}`);
    }

    let applied = 0;
    const skipped = [];

    for (const suggestion of chosen) {
      if (!isScannable(suggestion.field)) {
        skipped.push(suggestion.field);
        continue;
      }

      const value = suggestion.value;

      // Re-check against the live guild. A scan can be days old.
      if (suggestion.kind === 'channel' && !req.guild.channels.cache.has(String(value))) {
        skipped.push(suggestion.field);
        continue;
      }
      if (suggestion.kind === 'category') {
        const category = req.guild.channels.cache.get(String(value));
        if (!category || category.type !== ChannelType.GuildCategory) {
          skipped.push(suggestion.field);
          continue;
        }
      }
      if (suggestion.kind === 'role' && !req.guild.roles.cache.has(String(value))) {
        skipped.push(suggestion.field);
        continue;
      }
      if (suggestion.kind === 'roleList') {
        const ids = (Array.isArray(value) ? value : [value]).filter((id) => req.guild.roles.cache.has(String(id)));
        if (!ids.length) {
          skipped.push(suggestion.field);
          continue;
        }
        writePath(req.config, suggestion.field, ids);
        client.store.markSuggestionApplied(req.guild.id, suggestion.field);
        applied += 1;
        continue;
      }

      if (suggestion.kind === 'info') {
        // Informational entries carry no setting; mark them read.
        client.store.markSuggestionApplied(req.guild.id, suggestion.field);
        continue;
      }

      if (writePath(req.config, suggestion.field, value)) {
        client.store.markSuggestionApplied(req.guild.id, suggestion.field);
        applied += 1;
      } else {
        skipped.push(suggestion.field);
      }
    }

    client.store.touchGuild(req.guild.id);

    const message = applied
      ? `Applied ${applied} setting${applied === 1 ? '' : 's'}${skipped.length ? `, skipped ${skipped.length} that no longer exist` : ''}.`
      : 'Nothing could be applied: those channels or roles no longer exist. Run the scan again.';

    return res.redirect(
      `/g/${req.guild.id}/scan?${applied ? 'ok' : 'err'}=${encodeURIComponent(message)}`,
    );
  });

  // Switch on the PRISM equivalents of another bot's jobs, from the import plan.
  // Only a whitelist of automation keys and module names can be switched:
  // anything else in the form is ignored, so this cannot be used to write an
  // arbitrary setting.
  app.post('/g/:id/scan/import', requireSession, requireGuild, requireLicense, (req, res) => {
    const action = str(req.body, 'action');
    const key = str(req.body, 'key');

    const IMPORTABLE = new Set([
      'antiRaid',
      'antiNuke',
      'spam',
      'duplicate',
      'caps',
      'massMention',
      'invites',
      'phishing',
      'newAccountFilter',
    ]);
    const MODULES = new Set(['shield', 'onboarding', 'pulse', 'desk', 'spark', 'modmail']);

    let changed = 0;
    let problem = null;

    if (action === 'toggle') {
      const keys = Array.isArray(req.body.key) ? req.body.key : [key];
      for (const entry of keys.map(String)) {
        if (!IMPORTABLE.has(entry)) continue;
        if (!req.config.automations?.[entry]) continue;
        req.config.automations[entry].enabled = true;
        changed += 1;
      }
      if (!changed) problem = 'That switch is not one PRISM can carry over.';
    } else if (action === 'module') {
      if (!MODULES.has(key)) {
        problem = 'That module does not exist.';
      } else if (req.config.modules?.[key] === true) {
        problem = 'That module is already on.';
      } else {
        req.config.modules[key] = true;
        changed = 1;
      }
    } else {
      problem = 'Nothing to import.';
    }

    if (changed) client.store.touchGuild(req.guild.id);

    const message = problem ?? `Turned on ${changed} ${changed === 1 ? 'job' : 'jobs'} for this server.`;
    return res.redirect(
      `/g/${req.guild.id}/scan?${problem ? 'err' : 'ok'}=${encodeURIComponent(message)}`,
    );
  });

  // Post the ticket panel to a chosen channel from the dashboard.
  app.post('/g/:id/tickets/panel', requireSession, requireGuild, requireLicense, async (req, res) => {
    const channelId = str(req.body, 'panelChannelId');
    const channel = req.guild.channels.cache.get(channelId);

    if (!channel) {
      return res.redirect(`/g/${req.guild.id}/community?err=${encodeURIComponent('Pick a channel for the panel.')}`);
    }

    const { sendTicketPanel } = await import('../services/tickets.js');
    const result = await sendTicketPanel(client, req.guild, req.config, channel);

    const query = result.error
      ? `err=${encodeURIComponent(result.error)}`
      : `ok=${encodeURIComponent('Ticket panel posted.')}`;
    return res.redirect(`/g/${req.guild.id}/community?${query}`);
  });

  app.post('/g/:id/verify/send', requireSession, requireGuild, requireLicense, async (req, res) => {
    try {
      await sendVerifyPanel(client, req.guild, req.config);
      res.redirect(`/g/${req.guild.id}/community?ok=${encodeURIComponent('Verification panel posted.')}`);
    } catch (err) {
      res.redirect(`/g/${req.guild.id}/community?err=${encodeURIComponent(err.message)}`);
    }
  });

  app.post('/g/:id/autoresponders', requireSession, requireGuild, requireLicense, (req, res) => {
    const trigger = str(req.body, 'trigger').slice(0, 80);
    const response = str(req.body, 'response').slice(0, 500);
    const config = req.config;

    if (!trigger || !response) {
      return res.redirect(`/g/${req.guild.id}/community?err=${encodeURIComponent('Trigger and response are required.')}`);
    }
    if (config.autoresponders.length >= 50) {
      return res.redirect(`/g/${req.guild.id}/community?err=${encodeURIComponent('50 auto-responders is the limit.')}`);
    }

    config.autoresponders = config.autoresponders.filter(
      (entry) => entry.trigger.toLowerCase() !== trigger.toLowerCase(),
    );
    config.autoresponders.push({ trigger, response });
    client.store.touchGuild(req.guild.id);
    res.redirect(`/g/${req.guild.id}/community?ok=${encodeURIComponent('Auto-responder added.')}`);
  });

  app.post('/g/:id/autoresponders/delete', requireSession, requireGuild, requireLicense, (req, res) => {
    const trigger = str(req.body, 'trigger').toLowerCase();
    req.config.autoresponders = req.config.autoresponders.filter(
      (entry) => entry.trigger.toLowerCase() !== trigger,
    );
    client.store.touchGuild(req.guild.id);
    res.redirect(`/g/${req.guild.id}/community?ok=${encodeURIComponent('Auto-responder removed.')}`);
  });

  app.get('/g/:id/logs', requireSession, requireGuild, requireLicense, (req, res) => {
    res.send(render(
      view.logsPage({
        user: req.session,
        guild: req.guild,
        config: req.config,
        channels: channelItems(req.guild),
        flash: flashOf(req),
      }), req),
    );
  });

  app.post('/g/:id/logs', requireSession, requireGuild, requireLicense, (req, res) => {
    const config = req.config;
    config.logs.channelId = req.guild.channels.cache.has(str(req.body, 'logsChannelId'))
      ? str(req.body, 'logsChannelId')
      : null;
    config.logs.messageDelete = bool(req.body, 'logMessageDelete');
    config.logs.messageEdit = bool(req.body, 'logMessageEdit');
    config.logs.memberJoin = bool(req.body, 'logMemberJoin');
    config.logs.memberLeave = bool(req.body, 'logMemberLeave');
    client.store.touchGuild(req.guild.id);
    res.redirect(`/g/${req.guild.id}/logs?ok=${encodeURIComponent('Log settings saved.')}`);
  });

  // ------------------------------------------------------- automations
  app.get('/g/:id/automations', requireSession, requireGuild, requireLicense, (req, res) => {
    res.send(render(
      featureView.automationsPage({
        user: req.session,
        guild: req.guild,
        config: req.config,
        channels: channelItems(req.guild),
        voiceChannels: voiceItems(req.guild),
        roles: roleItems(req.guild),
        categories: categoryItems(req.guild),
        flash: flashOf(req),
      }), req),
    );
  });

  app.post('/g/:id/automations', requireSession, requireGuild, requireLicense, (req, res) => {
    applyAutomationForm(req.config, req.body, req.guild);
    client.store.touchGuild(req.guild.id);
    res.redirect(`/g/${req.guild.id}/automations?ok=${encodeURIComponent('Automations saved.')}`);
  });

  // ------------------------------------------------------------ modmail
  app.get('/g/:id/modmail', requireSession, requireGuild, requireLicense, (req, res) => {
    res.send(render(
      featureView.modmailPage({
        user: req.session,
        guild: req.guild,
        config: req.config,
        channels: channelItems(req.guild),
        roles: roleItems(req.guild),
        threads: client.store.listModmailThreads(req.guild.id, { limit: 25 }),
        flash: flashOf(req),
      }), req),
    );
  });

  app.post('/g/:id/modmail', requireSession, requireGuild, requireLicense, (req, res) => {
    const config = req.config;
    const body = req.body;

    config.modmail.enabled = bool(body, 'modmailEnabled');
    config.modmail.anonymous = bool(body, 'modmailAnonymous');
    config.modmail.inboxChannelId = req.guild.channels.cache.has(str(body, 'inboxChannelId'))
      ? str(body, 'inboxChannelId')
      : null;
    config.modmail.logChannelId = req.guild.channels.cache.has(str(body, 'logChannelId'))
      ? str(body, 'logChannelId')
      : null;
    config.modmail.staffRoleId = req.guild.roles.cache.has(str(body, 'staffRoleId'))
      ? str(body, 'staffRoleId')
      : null;
    config.modmail.greeting = str(body, 'greeting').slice(0, 1500) || config.modmail.greeting;
    config.modmail.closeMessage = str(body, 'closeMessage').slice(0, 1500) || config.modmail.closeMessage;

    // Enabling without an inbox would look on but do nothing; refuse instead.
    if (config.modmail.enabled && !config.modmail.inboxChannelId) {
      config.modmail.enabled = false;
      client.store.touchGuild(req.guild.id);
      return res.redirect(
        `/g/${req.guild.id}/modmail?err=${encodeURIComponent('Pick an inbox channel before turning ModMail on.')}`,
      );
    }

    if (config.modmail.enabled) config.modules.modmail = true;
    client.store.touchGuild(req.guild.id);
    res.redirect(`/g/${req.guild.id}/modmail?ok=${encodeURIComponent('ModMail settings saved.')}`);
  });

  app.post('/g/:id/modmail/snippets', requireSession, requireGuild, requireLicense, (req, res) => {
    const name = str(req.body, 'name').slice(0, 32);
    const body = str(req.body, 'body').slice(0, 1500);
    const snippets = req.config.modmail.snippets ?? (req.config.modmail.snippets = []);

    if (!name || !body) {
      return res.redirect(`/g/${req.guild.id}/modmail?err=${encodeURIComponent('A snippet needs a name and a reply.')}`);
    }
    if (snippets.length >= 50 && !snippets.some((entry) => entry.name.toLowerCase() === name.toLowerCase())) {
      return res.redirect(`/g/${req.guild.id}/modmail?err=${encodeURIComponent('50 snippets is the limit.')}`);
    }

    req.config.modmail.snippets = snippets.filter((entry) => entry.name.toLowerCase() !== name.toLowerCase());
    req.config.modmail.snippets.push({ name, body });
    client.store.touchGuild(req.guild.id);
    res.redirect(`/g/${req.guild.id}/modmail?ok=${encodeURIComponent(`Saved snippet ${name}.`)}`);
  });

  app.post('/g/:id/modmail/snippets/delete', requireSession, requireGuild, requireLicense, (req, res) => {
    const name = str(req.body, 'name').toLowerCase();
    req.config.modmail.snippets = (req.config.modmail.snippets ?? []).filter(
      (entry) => entry.name.toLowerCase() !== name,
    );
    client.store.touchGuild(req.guild.id);
    res.redirect(`/g/${req.guild.id}/modmail?ok=${encodeURIComponent('Snippet removed.')}`);
  });

  // ------------------------------------------------------- website posts
  app.get('/g/:id/website', requireSession, requireGuild, requireLicense, (req, res) => {
    res.send(render(
      featureView.websitePage({
        user: req.session,
        guild: req.guild,
        config: req.config,
        channels: channelItems(req.guild),
        posts: client.store.listWebsitePosts(req.guild.id, 25),
        flash: flashOf(req),
        siteBase: publicBaseUrl(req),
      }), req),
    );
  });

  app.post('/g/:id/website', requireSession, requireGuild, requireLicense, async (req, res) => {
    const feed = req.config.websiteFeed;
    const body = req.body;

    feed.enabled = bool(body, 'websiteEnabled');
    feed.url = str(body, 'url').slice(0, 500);
    feed.channelId = req.guild.channels.cache.has(str(body, 'channelId')) ? str(body, 'channelId') : null;
    const token = str(body, 'token');
    if (token) feed.token = token.slice(0, 200);

    if (feed.enabled && (!feed.url || !feed.channelId)) {
      feed.enabled = false;
      client.store.touchGuild(req.guild.id);
      return res.redirect(
        `/g/${req.guild.id}/website?err=${encodeURIComponent('A feed needs an address and a channel.')}`,
      );
    }

    client.store.touchGuild(req.guild.id);

    // A save is also a "check now", so a manager can see it working immediately.
    if (feed.enabled) {
      const result = await pollGuildFeed(client, req.guild, req.config).catch((err) => ({
        error: err.message,
      }));
      if (result?.error) {
        return res.redirect(`/g/${req.guild.id}/website?err=${encodeURIComponent(result.error)}`);
      }
      const posted = result?.posted ?? 0;
      return res.redirect(
        `/g/${req.guild.id}/website?ok=${encodeURIComponent(
          posted ? `Saved. Posted ${posted} new item(s).` : 'Saved. No new items in the feed.',
        )}`,
      );
    }

    res.redirect(`/g/${req.guild.id}/website?ok=${encodeURIComponent('Website sync saved.')}`);
  });

  // ------------------------------------------------------- send message
  app.get('/g/:id/scheduled', requireSession, requireGuild, requireLicense, (req, res) => {
    res.send(render(
      featureView.scheduledPage({
        user: req.session,
        guild: req.guild,
        config: req.config,
        channels: channelItems(req.guild),
        tasks: client.store.listTasks(req.guild.id),
        giveaways: client.store.listGiveaways(req.guild.id),
        flash: flashOf(req),
      }), req),
    );
  });

  // Cancel a queued post. Scoped to the guild so an id from another server is
  // ignored rather than cancelled.
  app.post('/g/:id/scheduled/:taskId/cancel', requireSession, requireGuild, requireLicense, (req, res) => {
    const task = client.store
      .listTasks(req.guild.id)
      .find((entry) => entry.id === Number(req.params.taskId) && entry.kind === 'announcement');

    if (!task) {
      return res.redirect(`/g/${req.guild.id}/scheduled?err=${encodeURIComponent('That post has already run.')}`);
    }

    client.store.updateTask(task.id, { status: 'cancelled' });
    return res.redirect(`/g/${req.guild.id}/scheduled?ok=${encodeURIComponent(`Cancelled #${task.id}.`)}`);
  });

  // Draw a giveaway early. The scheduler does the work so there is one draw path.
  app.post('/g/:id/giveaways/:giveawayId/end', requireSession, requireGuild, requireLicense, async (req, res) => {
    const giveaway = client.store.findGiveaway(Number(req.params.giveawayId));

    if (!giveaway || giveaway.guildId !== req.guild.id) {
      return res.redirect(`/g/${req.guild.id}/scheduled?err=${encodeURIComponent('That giveaway no longer exists.')}`);
    }
    if (giveaway.status !== 'running') {
      return res.redirect(`/g/${req.guild.id}/scheduled?err=${encodeURIComponent('That giveaway has already ended.')}`);
    }

    client.store.updateGiveaway(giveaway.id, { endsAt: Date.now() - 1 });
    const { runDueGiveaways } = await import('../services/scheduler.js');
    await runDueGiveaways(client);
    return res.redirect(`/g/${req.guild.id}/scheduled?ok=${encodeURIComponent('Wheel drawn. The result is hidden until you announce it.')}`);
  });

  /**
   * Announce or keep hidden a wheel that has already been drawn.
   *
   * The same two decisions the host has in Discord, for the case where the host
   * is the person reading this page - usually the owner, checking a giveaway that
   * ended overnight. Both routes are idempotent: deciding twice is refused with a
   * message rather than flipping the state back.
   */
  const decideWheelRoute = (decision) => async (req, res) => {
    const giveaway = client.store.findGiveaway(Number(req.params.giveawayId));
    const back = (query) => res.redirect(`/g/${req.guild.id}/scheduled?${query}`);

    if (!giveaway || giveaway.guildId !== req.guild.id) {
      return back(`err=${encodeURIComponent('That giveaway no longer exists.')}`);
    }
    if (!giveaway.wheel || giveaway.wheel.state !== 'drawn') {
      return back(`err=${encodeURIComponent('That draw has already been decided.')}`);
    }

    const revealed = decision === 'reveal';
    const now = Date.now();
    client.store.updateGiveaway(giveaway.id, {
      wheel: {
        ...giveaway.wheel,
        state: revealed ? 'revealed' : 'hidden',
        drawnBy: req.session.userId,
        decidedAt: now,
        revealedAt: revealed ? now : null,
      },
    });

    // Repost to Discord so the channel matches what this page now says.
    const { publishWheelDecision } = await import('../services/scheduler.js');
    await publishWheelDecision(client, client.store.findGiveaway(giveaway.id)).catch(() => {});

    client.store.addAudit({
      guildId: giveaway.guildId,
      actorId: req.session.userId,
      actorTag: req.session.username,
      action: revealed ? 'giveaway-reveal' : 'giveaway-hide',
      detail: `Wheel for giveaway #${giveaway.id} (${giveaway.prize}) — ${revealed ? 'announced' : 'kept hidden'}`,
    });

    return back(
      `ok=${encodeURIComponent(
        revealed ? 'The winner has been announced in the channel.' : 'The result stays hidden.',
      )}`,
    );
  };

  app.post('/g/:id/giveaways/:giveawayId/reveal', requireSession, requireGuild, requireLicense, decideWheelRoute('reveal'));
  app.post('/g/:id/giveaways/:giveawayId/hide', requireSession, requireGuild, requireLicense, decideWheelRoute('hide'));

  app.get('/g/:id/send', requireSession, requireGuild, requireLicense, (req, res) => {
    res.send(render(
      featureView.sendPage({
        user: req.session,
        guild: req.guild,
        config: req.config,
        channels: channelItems(req.guild),
        flash: flashOf(req),
      }), req),
    );
  });

  app.post('/g/:id/send', requireSession, requireGuild, requireLicense, async (req, res) => {
    const channelId = str(req.body, 'channelId');

    if (!req.guild.channels.cache.has(channelId)) {
      return res.redirect(`/g/${req.guild.id}/send?err=${encodeURIComponent('Pick a channel first.')}`);
    }

    try {
      const { channel } = await sendToChannel(req.guild, channelId, {
        content: str(req.body, 'content'),
        title: str(req.body, 'title'),
        description: str(req.body, 'description'),
        color: str(req.body, 'color'),
      });
      client.store.addAudit({
        guildId: req.guild.id,
        actorId: req.session.userId,
        actorTag: req.session.username,
        action: 'send-message',
        detail: `#${channel.name} · ${channel.id}`,
      });
      res.redirect(`/g/${req.guild.id}/send?ok=${encodeURIComponent(`Sent to #${channel.name}.`)}`);
    } catch (err) {
      res.redirect(`/g/${req.guild.id}/send?err=${encodeURIComponent(err.message)}`);
    }
  });

  // ---- Rules ---------------------------------------------------------------
  //
  // Reading is a preview: it stores what was extracted so the page can show it,
  // but `applyRules` is not called, so no behaviour changes. Saving is the point
  // where the owner has read the quotes and ticked the boxes.
  app.get('/g/:id/rules', requireSession, requireGuild, requireLicense, async (req, res) => {
    const { rulesChanged } = await import('../services/rules.js');
    const config = req.config;

    const textChannels = [...req.guild.channels.cache.values()]
      .filter((channel) => channel.isTextBased?.() && !channel.isVoiceBased?.())
      .sort((a, b) => (a.rawPosition ?? 0) - (b.rawPosition ?? 0))
      .map((channel) => ({ id: channel.id, name: channel.name }));

    const roles = [...req.guild.roles.cache.values()]
      .filter((role) => !role.managed && role.id !== req.guild.id)
      .sort((a, b) => (b.position ?? 0) - (a.position ?? 0))
      .map((role) => ({ id: role.id, name: role.name }));

    res.send(render(
      view.rulesPage({
        user: req.session,
        guild: req.guild,
        config,
        channels: textChannels,
        roles,
        rules: config.rules,
        // Only meaningful once something was confirmed; an unread channel is not
        // "changed", it is just unread.
        changed: Boolean(config.rules?.fingerprint) && req.query.stale === '1',
        readError: typeof req.query.err === 'string' ? req.query.err : null,
        flash: flashOf(req),
      }), req),
    );
  });

  app.post('/g/:id/rules/read', requireSession, requireGuild, requireLicense, async (req, res) => {
    const { guessRulesChannel, readRulesChannel, extractRules, rulesFingerprint } = await import('../services/rules.js');
    const back = (query) => res.redirect(`/g/${req.guild.id}/rules?${query}`);

    let channel = null;
    const chosen = str(req.body, 'channelId');
    if (chosen) {
      channel = req.guild.channels.cache.get(chosen) ?? null;
      if (!channel?.isTextBased?.()) {
        return back(`err=${encodeURIComponent('That channel cannot be read.')}`);
      }
    } else {
      const guessed = guessRulesChannel(req.guild);
      channel = guessed.channel;
      if (!channel) {
        return back(
          `err=${encodeURIComponent('No rules channel found by name. Pick one above and press Read again.')}`,
        );
      }
    }

    const read = await readRulesChannel(channel);
    if (read.error) return back(`err=${encodeURIComponent(read.error)}`);

    const extracted = extractRules(read.text);
    const config = req.config;
    const changed = Boolean(config.rules?.fingerprint) && config.rules.fingerprint !== rulesFingerprint(read.text);

    // Preview only: store what was read so the page has something to show, but
    // keep `confirmed` exactly as the owner left it. Reading must never change
    // what is enforced.
    config.rules.channelId = channel.id;
    config.rules.detected = extracted.detected;
    config.rules.unread = extracted.unread;
    config.rules.readAt = Date.now();
    client.store.touchGuild(req.guild.id);

    const found = extracted.detected.length;
    const note =
      `${found} enforceable rule${found === 1 ? '' : 's'} found in #${channel.name}` +
      (changed ? '. Your rules changed, so confirm them again.' : '.');
    return back(`${changed ? 'stale=1&' : ''}ok=${encodeURIComponent(note)}`);
  });

  app.post('/g/:id/rules/save', requireSession, requireGuild, requireLicense, async (req, res) => {
    const { applyRules, readRulesChannel, extractRules } = await import('../services/rules.js');
    const back = (query) => res.redirect(`/g/${req.guild.id}/rules?${query}`);

    const config = req.config;
    const channelId = config.rules?.channelId ?? null;
    const channel = channelId ? req.guild.channels.cache.get(channelId) : null;
    if (!channel?.isTextBased?.()) {
      return back(`err=${encodeURIComponent('Read the rules channel first, so there is something to confirm.')}`);
    }

    // Re-read rather than trusting a hidden field: the text that gets a
    // fingerprint must be the text that is stored, or "changed" would be wrong.
    const read = await readRulesChannel(channel);
    if (read.error) return back(`err=${encodeURIComponent(read.error)}`);

    const asArray = (value) => (Array.isArray(value) ? value : value ? [value] : []);
    const confirmedIds = asArray(req.body?.rule).map(String);
    const roleIds = asArray(req.body?.resourceRole).map(String).filter((id) => req.guild.roles.cache.has(id));

    // The leave rule is only real if the server's own rules say it. A toggle and a
    // role are not a rule, and enabling it without the line would ban people for
    // something the server never wrote down.
    const hasLeaveRule = extractRules(read.text).detected.some(
      (entry) => entry.id === 'no_rejoin_for_resources',
    );
    const wantsLeave = req.body?.leaveEnabled === 'on';
    const leaveEnabled = wantsLeave && hasLeaveRule;

    const rules = applyRules(client.store, req.guild.id, {
      text: read.text,
      channelId: channel.id,
      confirmedIds,
      leaveForResources: {
        enabled: leaveEnabled,
        roleIds,
        notice: str(req.body, 'leaveNotice') || '',
      },
    });

    client.store.addAudit({
      guildId: req.guild.id,
      actorId: req.session.userId,
      actorTag: req.session.username,
      action: 'rules-save',
      detail: `${rules.confirmed.length} rule(s) confirmed; leave-for-resources ${rules.leaveForResources.enabled ? 'on' : 'off'}`,
    });

    const warn =
      wantsLeave && !hasLeaveRule
        ? ' Your rules channel does not say that leaving for the resources means a ban, so the rule was left off. Add the line, read the rules again, then switch it on.'
        : rules.leaveForResources.enabled && !rules.leaveForResources.roleIds.length
          ? ' The leave rule is on but no roles are ticked, so it will not act yet.'
          : '';
    return back(`ok=${encodeURIComponent(`Saved.${warn}`)}`);
  });

  // ---- Build a server ------------------------------------------------------
  //
  // Three routes rather than one: preview is a pure plan and changes nothing,
  // apply is the only one that touches Discord, and the result page lists every
  // step so a partial build is readable instead of a bare "done".
  app.get('/g/:id/builder', requireSession, requireGuild, requireLicense, (req, res) => {
    res.send(
      render(
        builderView.builderPage({
          user: req.session,
          guild: req.guild,
          flash: flashOf(req),
          input: req.query.name
            ? {
                name: String(req.query.name),
                description: String(req.query.description ?? ''),
                members: String(req.query.members ?? ''),
                purpose: String(req.query.purpose ?? ''),
                channels: String(req.query.channels ?? ''),
              }
            : null,
        }),
        req,
      ),
    );
  });

  app.post('/g/:id/builder/preview', requireSession, requireGuild, requireLicense, async (req, res) => {
    const input = {
      name: str(req.body, 'name'),
      description: str(req.body, 'description'),
      members: str(req.body, 'members'),
      purpose: str(req.body, 'purpose'),
      channels: str(req.body, 'channels'),
      tickets: req.body?.tickets === 'on',
      resources: req.body?.resources === 'on',
      voice: req.body?.voice === 'on',
      welcome: req.body?.welcome === 'on',
    };

    if (!input.name) {
      return res.send(
        render(
          builderView.builderPage({
            user: req.session,
            guild: req.guild,
            input,
            error: 'Give the server a name first.',
          }),
          req,
        ),
      );
    }

    const plan = buildBlueprint({
      name: input.name,
      description: input.description,
      members: Number(input.members) || 100,
      purpose: input.purpose || undefined,
      extraChannels: splitChannelList(input.channels),
      features: {
        tickets: input.tickets,
        voice: input.voice,
        welcome: input.welcome,
        // A resources role is only meaningful if the server wants the leave rule.
        resources: input.resources,
      },
    });

    res.send(
      render(
        builderView.builderPage({
          user: req.session,
          guild: req.guild,
          input,
          plan,
        }),
        req,
      ),
    );
  });

  app.post('/g/:id/builder/apply', requireSession, requireGuild, requireLicense, async (req, res) => {
    const input = {
      name: str(req.body, 'name'),
      description: str(req.body, 'description'),
      members: str(req.body, 'members'),
      purpose: str(req.body, 'purpose'),
      channels: str(req.body, 'channels'),
      tickets: req.body?.tickets !== 'off',
      resources: req.body?.resources !== 'off',
      voice: req.body?.voice !== 'off',
      welcome: req.body?.welcome !== 'off',
    };

    if (!input.name) {
      return res.redirect(`/g/${req.guild.id}/builder?err=${encodeURIComponent('The server name went missing. Try again.')}`);
    }

    const plan = buildBlueprint({
      name: input.name,
      description: input.description,
      members: Number(input.members) || 100,
      purpose: input.purpose || undefined,
      extraChannels: splitChannelList(input.channels),
      features: {
        tickets: input.tickets,
        voice: input.voice,
        welcome: input.welcome,
        resources: input.resources,
      },
    });

    // Discord's rate limits apply to channels too, and a full build can take
    // longer than a browser will wait for a navigation. The response is sent only
    // once the work is finished, so the owner sees the real result rather than a
    // spinner that never resolves.
    const result = await applyBlueprint({
      client,
      guild: req.guild,
      plan,
      actor: { id: req.session.userId, tag: req.session.username },
    });

    res.send(
      render(
        builderView.builderResultPage({
          user: req.session,
          guild: req.guild,
          plan,
          result,
        }),
        req,
      ),
    );
  });

  // Cases are the server's own records, not a feature surface, and the privacy
  // policy promises managers can review and delete them. So this page and the
  // delete action stay reachable even while the server is switched off.
  app.get('/g/:id/cases', requireSession, requireGuild, (req, res) => {
    const filter = typeof req.query.type === 'string' ? req.query.type : '';
    const cases = client.store
      .listCases(req.guild.id, { limit: 300 })
      .filter((entry) => !filter || entry.type === filter)
      .slice(0, 50);

    res.send(render(
      view.casesPage({
        user: req.session,
        guild: req.guild,
        cases,
        filter,
        flash: flashOf(req),
      }), req),
    );
  });

  app.get('/g/:id/appeals', requireSession, requireGuild, requireLicense, (req, res) => {
    res.send(render(
      view.appealsPage({
        user: req.session,
        guild: req.guild,
        appeals: client.store.listAppeals(req.guild.id, { limit: 100 }),
        flash: flashOf(req),
      }), req),
    );
  });

  /**
   * Decide an appeal from the dashboard.
   *
   * Same work as the Discord buttons, and the same guard: only a manager. The
   * unban is attempted before the row is marked resolved, so a refusal from
   * Discord shows up as an error on this page instead of a silent "approved".
   */
  const decideAppealRoute = (decision) => async (req, res) => {
    const appeal = client.store.findAppeal(Number(req.params.appealId));
    const back = (query) => res.redirect(`/g/${req.guild.id}/appeals?${query}`);

    if (!appeal || appeal.guildId !== req.guild.id) {
      return back(`err=${encodeURIComponent('That appeal no longer exists.')}`);
    }
    if (appeal.status !== 'pending') {
      return back(`err=${encodeURIComponent('That appeal has already been decided.')}`);
    }

    let outcome = { ok: true };
    if (decision === 'approve') {
      const { unbanForAppeal } = await import('../services/appeals.js');
      outcome = await unbanForAppeal({ guild: req.guild, appeal });
      if (!outcome.ok) {
        return back(`err=${encodeURIComponent(`Discord refused the unban: ${outcome.error}`)}`);
      }
    }

    client.store.resolveAppeal(appeal.id, {
      decision,
      by: req.session.userId,
      byTag: req.session.username,
    });

    client.store.addAudit({
      guildId: req.guild.id,
      actorId: req.session.userId,
      actorTag: req.session.username,
      action: decision === 'approve' ? 'appeal-approve' : 'appeal-deny',
      detail: `Appeal #${appeal.id} for case #${appeal.caseId}`,
    });

    const { notifyAppealDecision } = await import('../services/appeals.js');
    await notifyAppealDecision({ client, appeal, decision }).catch(() => {});

    return back(
      `ok=${encodeURIComponent(
        decision === 'approve' ? 'The ban has been lifted and the person has been told.' : 'The ban stays and the person has been told.',
      )}`,
    );
  };

  app.post('/g/:id/appeals/:appealId/approve', requireSession, requireGuild, requireLicense, decideAppealRoute('approve'));
  app.post('/g/:id/appeals/:appealId/deny', requireSession, requireGuild, requireLicense, decideAppealRoute('deny'));

  app.post('/g/:id/cases/:caseId/delete', requireSession, requireGuild, (req, res) => {
    // Deleting a record is a privacy right, so it is not gated behind a licence.
    const removed = client.store.deleteCase(req.guild.id, req.params.caseId);
    if (removed) {
      client.store.addAudit({
        actorId: req.session.userId,
        actorTag: req.session.username,
        action: 'case-delete',
        guildId: req.guild.id,
        detail: `case #${Number(req.params.caseId)}`,
      });
    }
    const key = removed ? 'ok' : 'err';
    const message = removed ? 'Case deleted.' : 'That case no longer exists.';
    res.redirect(`/g/${req.guild.id}/cases?${key}=${encodeURIComponent(message)}`);
  });

  // ------------------------------------------------- cards, levels, utilities
  //
  // The same handler feeds the page and the preview. A preview POST re-renders the
  // page with one card built from the submitted form values and the saved config
  // untouched, so pressing Preview cannot change anything: nothing is written
  // until the Save button posts the same form without `preview`.

  const textChannelsFor = (guild) => channelItems(guild);
  const sectionLabel = (id) => THEME_SECTIONS.find((entry) => entry.id === id)?.label ?? id;

  app.get('/g/:id/cards', requireSession, requireGuild, requireLicense, (req, res) => {
    res.send(render(
      communityView.cardsPage({
        user: req.session,
        guild: req.guild,
        config: req.config,
        flash: flashOf(req),
      }), req),
    );
  });

  /**
   * A preview re-renders the page with one card built from merged values.
   *
   * `overlay` is a shallow copy of the config with the submitted fields on top.
   * It is never stored: `req.config` is the real object and this copy is dropped
   * when the response is sent.
   */
  const renderCardsWithPreview = (req, res, section, overlay) => {
    const previews = communityView.buildPreviews({
      guild: req.guild,
      config: overlay,
      member: req.guild.members.me ?? null,
      section,
    });

    return res.send(render(
      communityView.cardsPage({
        user: req.session,
        guild: req.guild,
        config: req.config,
        previews,
        flash: null,
      }), req),
    );
  };

  app.post('/g/:id/cards/welcome', requireSession, requireGuild, requireLicense, (req, res) => {
    const body = req.body;
    const config = req.config;
    const text = (key, max) => str(body, key).slice(0, max);

    const links = [];
    for (let index = 0; index < 5; index += 1) {
      const label = text(`linkLabel${index}`, 60);
      const url = text(`linkUrl${index}`, 300);
      if (label && /^https?:\/\//i.test(url)) links.push({ label, url });
    }

    const next = {
      enabled: bool(body, 'welcomeCardEnabled'),
      title: text('title', 200) || config.cards.welcome.title,
      body: text('body', 1500) || config.cards.welcome.body,
      links,
      showAvatar: bool(body, 'showAvatar'),
      showMemberCount: bool(body, 'showMemberCount'),
    };

    if (str(body, 'preview')) {
      return renderCardsWithPreview(req, res, 'welcome', {
        ...config,
        theme: { ...config.theme, welcome: str(body, 'theme') || config.theme.welcome },
        cards: { ...config.cards, welcome: next },
      });
    }

    config.theme.welcome = sanitizeThemeMap({ ...config.theme, welcome: str(body, 'theme') }, config.theme).welcome;
    config.cards.welcome = next;
    client.store.touchGuild(req.guild.id);
    res.redirect(`/g/${req.guild.id}/cards?ok=${encodeURIComponent('Welcome card saved.')}`);
  });

  app.post('/g/:id/cards/rules', requireSession, requireGuild, requireLicense, (req, res) => {
    const body = req.body;
    const config = req.config;

    const next = {
      title: str(body, 'title').slice(0, 200) || config.cards.rules.title,
      intro: str(body, 'intro').slice(0, 300),
      footer: str(body, 'footer').slice(0, 300),
      numbered: bool(body, 'numbered'),
      lines: str(body, 'lines')
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .slice(0, 40),
    };

    if (str(body, 'preview')) {
      return renderCardsWithPreview(req, res, 'rules', {
        ...config,
        theme: { ...config.theme, rules: str(body, 'theme') || config.theme.rules },
        cards: { ...config.cards, rules: next },
      });
    }

    config.theme.rules = sanitizeThemeMap({ ...config.theme, rules: str(body, 'theme') }, config.theme).rules;
    config.cards.rules = next;
    client.store.touchGuild(req.guild.id);
    res.redirect(`/g/${req.guild.id}/cards?ok=${encodeURIComponent('Rules card saved.')}`);
  });

  app.post('/g/:id/cards/schedule', requireSession, requireGuild, requireLicense, (req, res) => {
    const body = req.body;
    const config = req.config;

    const entries = [];
    for (let index = 0; index < 12; index += 1) {
      const day = str(body, `day${index}`).slice(0, 24);
      const activity = str(body, `activity${index}`).slice(0, 120);
      if (!day || !activity) continue;
      entries.push({
        day,
        time: str(body, `time${index}`).slice(0, 24),
        activity,
        tag: str(body, `tag${index}`).slice(0, 24),
      });
    }

    const next = {
      title: str(body, 'title').slice(0, 200) || config.cards.schedule.title,
      timezone: str(body, 'timezone').slice(0, 24) || 'UTC',
      entries,
    };

    if (str(body, 'preview')) {
      return renderCardsWithPreview(req, res, 'schedule', {
        ...config,
        theme: { ...config.theme, schedule: str(body, 'theme') || config.theme.schedule },
        cards: { ...config.cards, schedule: next },
      });
    }

    config.theme.schedule = sanitizeThemeMap({ ...config.theme, schedule: str(body, 'theme') }, config.theme).schedule;
    config.cards.schedule = next;
    client.store.touchGuild(req.guild.id);
    res.redirect(`/g/${req.guild.id}/cards?ok=${encodeURIComponent('Schedule card saved.')}`);
  });

  app.post('/g/:id/cards/announce', requireSession, requireGuild, requireLicense, (req, res) => {
    const body = req.body;
    const config = req.config;
    const pingRoleId = str(body, 'pingRoleId');

    const next = {
      title: str(body, 'title').slice(0, 200) || config.cards.announcements.title,
      pingRoleId: req.guild.roles.cache.has(pingRoleId) ? pingRoleId : null,
      channelId: config.cards.announcements.channelId,
    };

    if (str(body, 'preview')) {
      return renderCardsWithPreview(req, res, 'announcements', {
        ...config,
        theme: { ...config.theme, announcements: str(body, 'theme') || config.theme.announcements },
        cards: { ...config.cards, announcements: next },
      });
    }

    config.theme.announcements = sanitizeThemeMap(
      { ...config.theme, announcements: str(body, 'theme') },
      config.theme,
    ).announcements;
    config.cards.announcements = next;
    client.store.touchGuild(req.guild.id);
    res.redirect(`/g/${req.guild.id}/cards?ok=${encodeURIComponent('Announcement settings saved.')}`);
  });

  app.post('/g/:id/cards/theme', requireSession, requireGuild, requireLicense, (req, res) => {
    const section = str(req.body, 'section');
    const key = str(req.body, 'theme');

    if (!THEME_SECTIONS.some((entry) => entry.id === section)) {
      return res.redirect(`/g/${req.guild.id}/cards?err=${encodeURIComponent('Unknown card section.')}`);
    }
    if (!THEMES.some((entry) => entry.key === key)) {
      return res.redirect(`/g/${req.guild.id}/cards?err=${encodeURIComponent('Unknown theme.')}`);
    }

    if (str(req.body, 'preview')) {
      return renderCardsWithPreview(req, res, `theme:${section}`, {
        ...req.config,
        theme: sanitizeThemeMap({ ...req.config.theme, [section]: key }, req.config.theme),
      });
    }

    req.config.theme = sanitizeThemeMap({ ...req.config.theme, [section]: key }, req.config.theme);
    client.store.touchGuild(req.guild.id);
    res.redirect(
      `/g/${req.guild.id}/cards?ok=${encodeURIComponent(`${sectionLabel(section)} now uses ${themeByKey(key).name}.`)}`,
    );
  });

  app.post('/g/:id/cards/reset', requireSession, requireGuild, requireLicense, (req, res) => {
    const weekly = req.config.levels.weekly;
    weekly.enabled = bool(req.body, 'weeklyEnabled');
    weekly.resetWeekday = num(req.body, 'resetWeekday', 0, 6, weekly.resetWeekday ?? 1);
    weekly.resetHour = num(req.body, 'resetHour', 0, 23, weekly.resetHour ?? 0);
    // Recompute the stored boundary from the new rule, so the countdown the
    // leaderboard shows matches the setting immediately rather than after the
    // next tick.
    weekly.nextResetAt = nextWeeklyReset(weekly);
    client.store.touchGuild(req.guild.id);
    res.redirect(`/g/${req.guild.id}/cards?ok=${encodeURIComponent('Weekly reset schedule saved.')}`);
  });

  app.get('/g/:id/levels', requireSession, requireGuild, requireLicense, (req, res) => {
    const top = client.store.topLevels(req.guild.id, 15);
    res.send(render(
      communityView.levelsPage({
        user: req.session,
        guild: req.guild,
        config: req.config,
        roles: roleItems(req.guild),
        channels: textChannelsFor(req.guild),
        leaderboard: top.map((entry, index) => ({ ...entry, rank: index + 1 })),
        purchases: client.store.listPurchases(req.guild.id, { limit: 15 }),
        flash: flashOf(req),
      }), req),
    );
  });

  app.post('/g/:id/levels/save', requireSession, requireGuild, requireLicense, (req, res) => {
    const body = req.body;
    const config = req.config;
    const levels = config.levels;

    levels.enabled = bool(body, 'levelsEnabled');
    levels.announce = bool(body, 'announce');
    levels.announceChannelId = req.guild.channels.cache.has(str(body, 'announceChannelId'))
      ? str(body, 'announceChannelId')
      : null;

    const min = num(body, 'xpMin', 1, 500, levels.xp.min);
    const max = num(body, 'xpMax', 1, 500, levels.xp.max);
    // A range submitted upside-down is swapped rather than rejected: the intent is
    // obvious and refusing it hides the other eight fields behind an error.
    levels.xp = {
      min: Math.min(min, max),
      max: Math.max(min, max),
      cooldownSeconds: num(body, 'xpCooldown', 0, 86_400, levels.xp.cooldownSeconds),
    };
    levels.points = {
      perMessage: num(body, 'pointsPerMessage', 0, 100, levels.points.perMessage),
      cooldownSeconds: num(body, 'pointsCooldown', 0, 86_400, levels.points.cooldownSeconds),
    };

    levels.excludedRoleIds = arr(body.excludedRoleIds).filter((id) => req.guild.roles.cache.has(id));
    levels.excludedChannelIds = arr(body.excludedChannelIds).filter((id) => req.guild.channels.cache.has(id));

    levels.weekly.enabled = bool(body, 'weeklyEnabled');
    levels.weekly.announceChannelId = req.guild.channels.cache.has(str(body, 'weeklyChannelId'))
      ? str(body, 'weeklyChannelId')
      : null;

    const slug = str(body, 'vanitySlug')
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40);
    levels.leaderboard.vanitySlug = slug.length >= 3 ? slug : null;

    const label = str(body, 'joinButtonLabel').slice(0, 60);
    const url = str(body, 'joinButtonUrl');
    levels.leaderboard.joinButtonLabel = label || null;
    levels.leaderboard.joinButtonUrl = /^https?:\/\//i.test(url) ? url.slice(0, 300) : null;

    client.store.touchGuild(req.guild.id);
    res.redirect(`/g/${req.guild.id}/levels?ok=${encodeURIComponent('Levelling settings saved.')}`);
  });

  app.post('/g/:id/levels/ladder', requireSession, requireGuild, requireLicense, (req, res) => {
    const ladder = [];
    const seen = new Set();
    for (let index = 0; index < 12; index += 1) {
      const level = num(req.body, `ladderLevel${index}`, 0, 500, 0);
      const roleId = str(req.body, `ladderRole${index}`);
      if (!level || !roleId) continue;
      if (!req.guild.roles.cache.has(roleId)) continue;
      if (seen.has(level)) continue;
      seen.add(level);
      ladder.push({ level, roleId });
    }

    ladder.sort((a, b) => a.level - b.level);
    req.config.levels.roles = ladder;
    client.store.touchGuild(req.guild.id);
    res.redirect(`/g/${req.guild.id}/levels?ok=${encodeURIComponent('Level ladder saved.')}`);
  });

  app.post('/g/:id/shop/save', requireSession, requireGuild, requireLicense, (req, res) => {
    const body = req.body;
    const config = req.config;

    config.shop.enabled = bool(body, 'shopEnabled');
    config.shop.logChannelId = req.guild.channels.cache.has(str(body, 'shopLogChannelId'))
      ? str(body, 'shopLogChannelId')
      : null;

    const rows = [];
    for (let index = 0; index < 32; index += 1) {
      const name = str(body, `itemName${index}`).slice(0, 80);
      if (!name) continue;
      rows.push({
        id: str(body, `itemId${index}`) || undefined,
        name,
        description: str(body, `itemDescription${index}`).slice(0, 200),
        cost: num(body, `itemCost${index}`, 0, 1_000_000, 0),
        roleId: str(body, `itemRole${index}`),
        stock: str(body, `itemStock${index}`) === '' ? null : num(body, `itemStock${index}`, 0, 100_000, 0),
        cooldownSeconds: num(body, `itemCooldown${index}`, 0, 31_536_000, 0),
        enabled: bool(body, `itemEnabled${index}`),
      });
    }

    client.store.saveShopItems(req.guild.id, rows);
    res.redirect(`/g/${req.guild.id}/levels?ok=${encodeURIComponent('Shop saved.')}`);
  });

  app.get('/g/:id/utilities', requireSession, requireGuild, requireLicense, (req, res) => {
    const tasks = client.store.data.tasks.filter(
      (task) => task.guildId === req.guild.id && task.kind === 'timedMessage' && task.status === 'pending',
    );

    res.send(render(
      communityView.utilitiesPage({
        user: req.session,
        guild: req.guild,
        config: req.config,
        channels: textChannelsFor(req.guild),
        categories: categoryItems(req.guild),
        counters: req.config.counters?.channels ?? [],
        tasks,
        flash: flashOf(req),
      }), req),
    );
  });

  app.post('/g/:id/utilities/counters', requireSession, requireGuild, requireLicense, async (req, res) => {
    const config = req.config;
    const type = str(req.body, 'counterType');
    const template = str(req.body, 'counterTemplate').slice(0, 100) || '{label}: {n}';

    config.counters.enabled = true;
    config.counters.channels = config.counters.channels ?? [];

    if (!COUNTER_TYPE_IDS.includes(type)) {
      return res.redirect(`/g/${req.guild.id}/utilities?err=${encodeURIComponent('Pick what the counter should count.')}`);
    }

    if (!config.counters.channels.some((entry) => entry.type === type && entry.label === COUNTER_TYPES.find((t) => t.id === type)?.label)) {
      const me = req.guild.members.me;
      if (!me?.permissions?.has(PermissionFlagsBits.ManageChannels)) {
        return res.redirect(
          `/g/${req.guild.id}/utilities?err=${encodeURIComponent('I need Manage Channels to create a counter channel.')}`,
        );
      }

      const counter = {
        id: `counter-${(client.store.data.meta.counterId = (client.store.data.meta.counterId ?? 0) + 1)}`,
        type,
        label: COUNTER_TYPES.find((entry) => entry.id === type)?.label ?? type,
        template,
        value: num(req.body, 'counterValue', 0, 100_000_000, 0),
        channelId: null,
      };

      const wanted = counterName(counter, counterValue(req.guild, counter));
      const channel = await req.guild.channels
        .create({ name: wanted.slice(0, 100), type: ChannelType.GuildVoice, reason: 'PRISM channel counter' })
        .catch(() => null);

      if (!channel) {
        return res.redirect(
          `/g/${req.guild.id}/utilities?err=${encodeURIComponent('Discord refused to create the counter channel.')}`,
        );
      }

      counter.channelId = channel.id;
      config.counters.channels.push(counter);
    }

    client.store.touchGuild(req.guild.id);
    res.redirect(`/g/${req.guild.id}/utilities?ok=${encodeURIComponent('Counter added.')}`);
  });

  app.post('/g/:id/utilities/counter/:counterId/delete', requireSession, requireGuild, requireLicense, async (req, res) => {
    const config = req.config;
    const counterId = req.params.counterId;
    const counter = (config.counters?.channels ?? []).find((entry) => entry.id === counterId);

    if (!counter) {
      return res.redirect(`/g/${req.guild.id}/utilities?err=${encodeURIComponent('That counter no longer exists.')}`);
    }

    // Remove the setting first: a channel delete that fails must not leave a
    // counter the page still lists and the scheduler keeps renaming.
    config.counters.channels = config.counters.channels.filter((entry) => entry.id !== counterId);
    client.store.touchGuild(req.guild.id);

    if (counter.channelId) {
      const channel = req.guild.channels.cache.get(counter.channelId);
      await channel?.delete('PRISM counter removed').catch(() => {});
    }

    res.redirect(`/g/${req.guild.id}/utilities?ok=${encodeURIComponent('Counter removed.')}`);
  });

  app.post('/g/:id/utilities/temp', requireSession, requireGuild, requireLicense, (req, res) => {
    const config = req.config;
    config.tempChannels.enabled = bool(req.body, 'tempEnabled');
    config.tempChannels.defaultMinutes = num(req.body, 'tempMinutes', 1, 10_080, 60);
    config.tempChannels.categoryId =
      req.guild.channels.cache.get(str(req.body, 'tempCategoryId'))?.type === ChannelType.GuildCategory
        ? str(req.body, 'tempCategoryId')
        : null;
    client.store.touchGuild(req.guild.id);
    res.redirect(`/g/${req.guild.id}/utilities?ok=${encodeURIComponent('Temporary channel settings saved.')}`);
  });

  app.post('/g/:id/utilities/personalizer', requireSession, requireGuild, requireLicense, async (req, res) => {
    const config = req.config;
    const wanted = bool(req.body, 'personalizerEnabled');
    const nickname = str(req.body, 'nickname').slice(0, 32);

    config.personalizer.enabled = wanted;
    config.personalizer.nickname = nickname || null;
    client.store.touchGuild(req.guild.id);

    // Applying the nickname is the part that is visible. A failure is reported
    // rather than swallowed, because "saved" with no visible change is the
    // confusing outcome.
    const me = req.guild.members.me;
    if (me) {
      const applied = await me
        .setNickname(wanted && nickname ? nickname : null, 'PRISM personaliser')
        .then(() => true)
        .catch(() => false);
      if (!applied) {
        return res.redirect(
          `/g/${req.guild.id}/utilities?err=${encodeURIComponent('Saved, but Discord refused the nickname. Check that my role is above the members I am renaming.')}`,
        );
      }
    }

    res.redirect(`/g/${req.guild.id}/utilities?ok=${encodeURIComponent('Nickname saved.')}`);
  });

  app.get('/g/:id/engagement', requireSession, requireGuild, requireLicense, (req, res) => {
    res.send(render(
      communityView.engagementPage({
        user: req.session,
        guild: req.guild,
        config: req.config,
        channels: textChannelsFor(req.guild),
        roles: roleItems(req.guild),
        panels: client.store.listReactionPanels(req.guild.id),
        topInviters: client.store.topInviters(req.guild.id, 10),
        flash: flashOf(req),
      }), req),
    );
  });

  app.post('/g/:id/engagement/birthdays', requireSession, requireGuild, requireLicense, (req, res) => {
    const config = req.config;
    config.birthdays.enabled = bool(req.body, 'birthdaysEnabled');
    config.birthdays.channelId = req.guild.channels.cache.has(str(req.body, 'birthdayChannelId'))
      ? str(req.body, 'birthdayChannelId')
      : null;
    config.birthdays.message = str(req.body, 'birthdayMessage').slice(0, 300) || config.birthdays.message;
    client.store.touchGuild(req.guild.id);
    res.redirect(`/g/${req.guild.id}/engagement?ok=${encodeURIComponent('Birthday settings saved.')}`);
  });

  app.post('/g/:id/engagement/achievements', requireSession, requireGuild, requireLicense, (req, res) => {
    const config = req.config;
    config.achievements.enabled = bool(req.body, 'achievementsEnabled');
    config.achievements.announce = bool(req.body, 'achievementsAnnounce');
    config.achievements.channelId = req.guild.channels.cache.has(str(req.body, 'achievementChannelId'))
      ? str(req.body, 'achievementChannelId')
      : null;
    client.store.touchGuild(req.guild.id);
    res.redirect(`/g/${req.guild.id}/engagement?ok=${encodeURIComponent('Achievement settings saved.')}`);
  });

  app.post('/g/:id/engagement/invites', requireSession, requireGuild, requireLicense, async (req, res) => {
    const config = req.config;
    config.inviteTracker.enabled = bool(req.body, 'inviteTrackerEnabled');
    config.inviteTracker.logChannelId = req.guild.channels.cache.has(str(req.body, 'inviteLogChannelId'))
      ? str(req.body, 'inviteLogChannelId')
      : null;
    client.store.touchGuild(req.guild.id);

    // Turning tracking on needs a baseline, or the first join looks like every
    // invite was used at once.
    if (config.inviteTracker.enabled) {
      if (!client.inviteSnapshots) client.inviteSnapshots = new Map();
      const snapshot = await snapshotInvites(req.guild).catch(() => null);
      if (snapshot) client.inviteSnapshots.set(req.guild.id, snapshot);
    }

    res.redirect(`/g/${req.guild.id}/engagement?ok=${encodeURIComponent('Invite settings saved.')}`);
  });

  app.post('/g/:id/engagement/panel/:panelId/delete', requireSession, requireGuild, requireLicense, (req, res) => {
    const removed = client.store.removeReactionPanel(req.guild.id, req.params.panelId);
    const key = removed ? 'ok' : 'err';
    const message = removed
      ? 'Role panel removed. The posted message stays, but its menu no longer changes anything.'
      : 'That panel no longer exists.';
    res.redirect(`/g/${req.guild.id}/engagement?${key}=${encodeURIComponent(message)}`);
  });

  // ---------------------------------------------------------------- owner admin
  app.get('/admin', requireSession, requireOwner, async (req, res) => {
    const guilds = admin.adminGuildRows(client, client.store);

    // An id or name typed into the activate form. It is resolved but not applied
    // here: the page then shows the real name next to the id and offers a button.
    // That extra step is what stops the wrong server being switched on by a typo.
    let target = null;
    const query = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (query) {
      target = await admin.resolveGuildTarget({ query, client });
      target.activated = false;
    }

    res.send(render(
      admin.adminPage({
        user: req.session,
        guilds,
        requests: client.store.listRequests({ status: 'pending' }),
        audit: client.store.listAudit({ limit: 40 }),
        flash: flashOf(req),
        target,
        stats: { uptime: formatUptime(client) },
        offline: client.isReady?.() ? null : offlineReason(),
        tunnel: currentTunnel(),
      }), req),
    );
  });

  // Activating straight from a typed id or name, as one step. The confirmation
  // form on /admin posts here, and so does anything that already has the id.
  app.post('/admin/activate', requireSession, requireOwner, async (req, res) => {
    const query = String(req.body?.query ?? req.body?.guild ?? '').trim();
    const days = num(req.body, 'days', 0, 3650, 30);

    const target = await admin.resolveGuildTarget({ query, client });
    if (target.error) {
      return res.redirect(`/admin?err=${encodeURIComponent(target.error)}`);
    }

    activateGuild(client.store, target.id, {
      actorId: req.session.userId,
      actorTag: req.session.username,
      source: 'admin-panel',
      days,
      note: target.name ? `activated by name: ${target.name}` : 'activated by id',
    });

    // A server the bot is not in yet is renamed by id only; the confirmation says
    // so rather than pretending it is running somewhere it has not been invited.
    const label = target.name ?? target.id;
    res.redirect(`/admin?ok=${encodeURIComponent(`${label} is switched on.`)}`);
  });

  app.post('/admin/guild/:id/activate', requireSession, requireOwner, (req, res) => {
    const guildId = req.params.id;
    if (!/^\d{17,20}$/.test(guildId)) return res.redirect(`/admin?err=${encodeURIComponent('Bad server id.')}`);
    const days = num(req.body, 'days', 0, 3650, 30);
    activateGuild(client.store, guildId, {
      actorId: req.session.userId,
      actorTag: req.session.username,
      source: 'admin-panel',
      days,
    });
    res.redirect(`/admin?ok=${encodeURIComponent('Server activated.')}`);
  });

  app.post('/admin/guild/:id/deactivate', requireSession, requireOwner, (req, res) => {
    deactivateGuild(client.store, req.params.id, {
      actorId: req.session.userId,
      actorTag: req.session.username,
      reason: 'deactivated from admin panel',
    });
    res.redirect(`/admin?ok=${encodeURIComponent('Server deactivated.')}`);
  });

  app.post('/admin/guild/:id/extend', requireSession, requireOwner, (req, res) => {
    const days = num(req.body, 'days', 1, 3650, 30);
    extendGuild(client.store, req.params.id, days, {
      actorId: req.session.userId,
      actorTag: req.session.username,
    });
    res.redirect(`/admin?ok=${encodeURIComponent('Licence extended.')}`);
  });

  app.post('/admin/guild/:id/leave', requireSession, requireOwner, async (req, res) => {
    const guildId = req.params.id;
    const guild = client.guilds.cache.get(guildId) ?? (await client.guilds.fetch(guildId).catch(() => null));
    if (guild) {
      await guild.leave().catch(() => {});
      client.store.addAudit({
        guildId,
        actorId: req.session.userId,
        actorTag: req.session.username,
        action: 'leave',
        detail: 'forced leave from admin panel',
      });
    }
    res.redirect(`/admin?ok=${encodeURIComponent('PRISM left the server.')}`);
  });

  app.post('/admin/request/:id/approve', requireSession, requireOwner, (req, res) => {
    const request = client.store.data.requests.find(
      (entry) => entry.id === Number(req.params.id) && entry.status === 'pending',
    );
    if (!request) return res.redirect(`/admin?err=${encodeURIComponent('Request not found.')}`);

    const days = num(req.body, 'days', 1, 3650, 30);
    activateGuild(client.store, request.guildId, {
      actorId: req.session.userId,
      actorTag: req.session.username,
      source: 'activation-request',
      days,
      note: `request #${request.id}`,
    });
    client.store.resolveRequest(request.id, { status: 'approved', resolvedBy: req.session.userId });
    res.redirect(`/admin?ok=${encodeURIComponent('Request approved and server activated.')}`);
  });

  app.post('/admin/request/:id/deny', requireSession, requireOwner, (req, res) => {
    client.store.resolveRequest(req.params.id, { status: 'denied', resolvedBy: req.session.userId });
    res.redirect(`/admin?ok=${encodeURIComponent('Request denied.')}`);
  });

  // Old links to the removed key screen land on a clear message instead of a 404.
  app.all('/admin/key', requireSession, requireOwner, (req, res) => {
    res.redirect(`/admin?err=${encodeURIComponent('Licence keys are no longer used. Activate a server from the list.')}`);
  });

  app.use((req, res) => res.status(404).send(render(view.errorPage('Not found', 'That page does not exist.'), req)));

  const server = app.listen(env.dashboardPort, env.dashboardHost, () => {
    log(`Dashboard listening on ${env.dashboardBaseUrl} (bound ${env.dashboardHost}:${env.dashboardPort})`);
    if (env.dashboardLocal) {
      log(`Local dashboard: open ${env.dashboardBaseUrl}/dashboard.html in this machine's browser.`);
      log(`OAuth redirect URL must be exactly: ${env.dashboardBaseUrl}/callback`);
      warn(
        'This address is local, so it only opens on this machine. To let other people manage their servers, put DASHBOARD_BASE_URL on a public HTTPS address.',
      );
    } else {
      log(`OAuth redirect URL must be exactly: ${env.dashboardBaseUrl}/callback`);
    }
    siteModule.logSiteStatus();
  });

  server.on('error', (err) => {
    error(`Dashboard could not start on ${env.dashboardHost}:${env.dashboardPort}: ${err.message}`);
  });

  const cleanup = setInterval(() => {
    const now = Date.now();
    for (const [sid, session] of sessions) {
      if (session.expires <= now) sessions.delete(sid);
    }
  }, 3_600_000);
  cleanup.unref?.();

  server.on('close', () => clearInterval(cleanup));
  return server;
}
