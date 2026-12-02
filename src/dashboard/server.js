import crypto from 'node:crypto';
import express from 'express';
import { ChannelType } from 'discord.js';
import { env } from '../config.js';
import { ACTIONS } from '../store.js';
import { canManage, exchangeCode, fetchGuilds, fetchUser, authorizeUrl } from './auth.js';
import * as view from './render.js';
import * as licenseView from './renderLicense.js';
import {
  activateGuild,
  deactivateGuild,
  extendGuild,
  isOwner,
  licenseState,
  redeemKey,
  requestActivation,
} from '../licensing.js';
import { sendVerifyPanel } from '../services/verification.js';
import { scanName } from '../detection/username.js';
import { error, log, warn } from '../util/log.js';

const SESSION_MS = 7 * 86_400_000;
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
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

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

const weekAgo = () => Date.now() - 7 * 86_400_000;

// ------------------------------------------------------------------ server

export function startDashboard(client) {
  if (!env.clientSecret) {
    warn('Dashboard disabled: set DISCORD_CLIENT_SECRET to enable it.');
    return null;
  }

  const app = express();
  app.disable('x-powered-by');
  app.use(express.urlencoded({ extended: false, limit: '64kb' }));

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; style-src 'unsafe-inline'; img-src https://cdn.discordapp.com data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    );
    next();
  });

  // ---- session
  app.use((req, res, next) => {
    const cookies = parseCookies(req.headers.cookie);
    const sid = cookies.prism_sid;
    const session = sid ? sessions.get(sid) : null;

    if (session && session.expires > Date.now()) {
      req.session = session;
      req.sessionId = sid;
    } else if (sid) {
      sessions.delete(sid);
    }

    res.locals.csrf = req.session?.csrf ?? '';
    next();
  });

  // ---- CSRF for mutations
  app.use((req, res, next) => {
    if (req.method !== 'POST') return next();
    if (!req.session) return res.status(401).send(view.errorPage('Sign in required', 'Your session expired.'));
    if (!safeEqual(req.body?._csrf, req.session.csrf)) {
      return res.status(403).send(view.errorPage('Request blocked', 'Invalid CSRF token. Reload and try again.'));
    }
    next();
  });

  const secureCookies = env.dashboardBaseUrl.startsWith('https://');
  const cookieOptions = {
    httpOnly: true,
    sameSite: 'lax',
    secure: secureCookies,
    path: '/',
    maxAge: SESSION_MS,
  };

  const requireSession = (req, res, next) => {
    if (!req.session) return res.redirect('/login');
    next();
  };

  const requireGuild = async (req, res, next) => {
    const guildId = req.params.id;
    if (!/^\d{17,20}$/.test(guildId)) {
      return res.status(400).send(view.errorPage('Bad server id', 'That does not look like a server id.'));
    }
    if (!req.session.guilds.some((guild) => guild.id === guildId)) {
      return res
        .status(403)
        .send(view.errorPage('No access', 'Only the owner or members with Manage Server can change settings.'));
    }
    const guild = client.guilds.cache.get(guildId) ?? (await client.guilds.fetch(guildId).catch(() => null));
    if (!guild) {
      return res.status(404).send(view.errorPage('PRISM is not in that server', 'Invite the bot first, then reload.'));
    }
    req.guild = guild;
    req.config = client.store.getGuild(guildId);
    req.license = licenseState(req.config);
    next();
  };

  const requireLicense = (req, res, next) => {
    if (req.license.active) return next();
    return res.redirect(
      `/g/${req.guild.id}/activation?err=${encodeURIComponent('Activate this server to unlock its settings.')}`,
    );
  };

  const requireOwner = (req, res, next) => {
    if (isOwner(req.session.userId, env.ownerId)) return next();
    return res.status(403).send(view.errorPage('Owner only', 'This page is restricted to the bot owner.'));
  };

  // ---- routes
  app.get('/healthz', (_req, res) => res.json({ ok: true, guilds: client.guilds.cache.size }));

  app.get('/', (req, res) => {
    if (req.session) return res.redirect('/guilds');
    res.send(view.landingPage({ error: typeof req.query.err === 'string' ? req.query.err : null, configured: true }));
  });

  app.get('/login', (req, res) => {
    const state = crypto.randomBytes(24).toString('hex');
    res.cookie('prism_state', state, { ...cookieOptions, maxAge: 10 * 60_000 });
    res.redirect(authorizeUrl(state));
  });

  app.get('/callback', async (req, res) => {
    const cookies = parseCookies(req.headers.cookie);
    const { code, state, error: oauthError } = req.query;

    if (oauthError) {
      return res.redirect(`/?err=${encodeURIComponent('Discord denied the sign-in.')}`);
    }
    if (!code || !state || !cookies.prism_state || !safeEqual(String(state), cookies.prism_state)) {
      return res.redirect(`/?err=${encodeURIComponent('Sign-in state did not match. Try again.')}`);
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
      res.redirect('/guilds');
    } catch (err) {
      error('Dashboard OAuth failed', err.message);
      res.redirect(`/?err=${encodeURIComponent('Discord sign-in failed. Check the client secret and redirect URL.')}`);
    }
  });

  app.get('/logout', (req, res) => {
    if (req.sessionId) sessions.delete(req.sessionId);
    res.clearCookie('prism_sid', { path: '/' });
    res.redirect('/');
  });

  app.get('/guilds', requireSession, (req, res) => {
    res.send(
      view.guildPickerPage({
        user: req.session,
        guilds: req.session.guilds,
        botGuildIds: new Set(client.guilds.cache.keys()),
        licenses: Object.fromEntries(
          req.session.guilds.map((guild) => [guild.id, licenseState(client.store.getGuild(guild.id))]),
        ),
        flash: flashOf(req),
      }),
    );
  });

  app.get('/g/:id', requireSession, requireGuild, (req, res) => {
    const guild = req.guild;
    res.send(
      view.overviewPage({
        user: req.session,
        guild,
        config: req.config,
        stats: client.store.stats(guild.id, weekAgo()),
        license: req.license,
        flash: flashOf(req),
      }),
    );
  });

  app.get('/g/:id/activation', requireSession, requireGuild, (req, res) => {
    const pendingRequest =
      client.store.listRequests({ status: 'pending', limit: 500 }).find((entry) => entry.guildId === req.guild.id) ??
      null;

    res.send(
      licenseView.activationPage({
        user: req.session,
        guild: req.guild,
        config: req.config,
        license: req.license,
        audit: client.store.listAudit({ guildId: req.guild.id, limit: 25 }),
        pendingRequest,
        flash: flashOf(req),
      }),
    );
  });

  app.post('/g/:id/activate', requireSession, requireGuild, (req, res) => {
    const result = redeemKey(client.store, req.guild.id, str(req.body, 'key'), {
      actorId: req.session.userId,
      actorTag: req.session.username,
    });
    const flag = result.ok ? 'ok' : 'err';
    res.redirect(`/g/${req.guild.id}/activation?${flag}=${encodeURIComponent(result.message)}`);
  });

  app.post('/g/:id/request', requireSession, requireGuild, (req, res) => {
    requestActivation(client.store, req.guild.id, {
      userId: req.session.userId,
      userTag: req.session.username,
      note: str(req.body, 'note').slice(0, 400),
    });
    res.redirect(
      `/g/${req.guild.id}/activation?ok=${encodeURIComponent('Activation request sent.')}`,
    );
  });

  app.get('/g/:id/modules', requireSession, requireGuild, (req, res) => {
    res.send(
      licenseView.modulesPage({
        user: req.session,
        guild: req.guild,
        config: req.config,
        license: req.license,
        flash: flashOf(req),
      }),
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
    };
    client.store.touchGuild(req.guild.id);
    res.redirect(`/g/${req.guild.id}/modules?ok=${encodeURIComponent('Modules saved.')}`);
  });

  app.get('/g/:id/moderation', requireSession, requireGuild, requireLicense, (req, res) => {
    res.send(
      view.moderationPage({
        user: req.session,
        guild: req.guild,
        config: req.config,
        channels: channelItems(req.guild),
        roles: roleItems(req.guild),
        flash: flashOf(req),
      }),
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

    res.send(
      view.usernamePage({
        user: req.session,
        guild: req.guild,
        config: req.config,
        flash: flashOf(req),
        testResult,
      }),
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
    res.send(
      view.communityPage({
        user: req.session,
        guild: req.guild,
        config: req.config,
        channels: channelItems(req.guild),
        roles: roleItems(req.guild),
        flash: flashOf(req),
      }),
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

    client.store.touchGuild(req.guild.id);
    res.redirect(`/g/${req.guild.id}/community?ok=${encodeURIComponent('Community settings saved.')}`);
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
    res.send(
      view.logsPage({
        user: req.session,
        guild: req.guild,
        config: req.config,
        channels: channelItems(req.guild),
        flash: flashOf(req),
      }),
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

  app.get('/g/:id/cases', requireSession, requireGuild, (req, res) => {
    const filter = typeof req.query.type === 'string' ? req.query.type : '';
    const cases = client.store
      .listCases(req.guild.id, { limit: 300 })
      .filter((entry) => !filter || entry.type === filter)
      .slice(0, 50);

    res.send(
      view.casesPage({
        user: req.session,
        guild: req.guild,
        cases,
        filter,
        flash: flashOf(req),
      }),
    );
  });

  // ---------------------------------------------------------------- owner admin
  app.get('/admin', requireSession, requireOwner, (req, res) => {
    const guilds = [...client.guilds.cache.values()]
      .map((guild) => ({
        id: guild.id,
        name: guild.name,
        memberCount: guild.memberCount,
        license: licenseState(client.store.getGuild(guild.id)),
      }))
      .sort((a, b) => b.memberCount - a.memberCount);

    res.send(
      licenseView.adminPage({
        user: req.session,
        guilds,
        requests: client.store.listRequests({ status: 'pending' }),
        keys: client.store.listLicenseKeys(50),
        audit: client.store.listAudit({ limit: 40 }),
        flash: flashOf(req),
      }),
    );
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

  app.post('/admin/key', requireSession, requireOwner, (req, res) => {
    const days = num(req.body, 'days', 1, 3650, 30);
    const entry = client.store.createLicenseKey({
      days,
      createdBy: req.session.userId,
      createdByTag: req.session.username,
    });
    client.store.addAudit({
      actorId: req.session.userId,
      actorTag: req.session.username,
      action: 'create-key',
      detail: `${entry.key} · ${days} days`,
    });
    res.redirect(`/admin?ok=${encodeURIComponent(`Key ${entry.key} created for ${days} days.`)}`);
  });

  app.use((req, res) => res.status(404).send(view.errorPage('Not found', 'That page does not exist.')));

  const server = app.listen(env.dashboardPort, env.dashboardHost, () => {
    log(`Dashboard listening on ${env.dashboardBaseUrl} (bound ${env.dashboardHost}:${env.dashboardPort})`);
    log(`OAuth redirect URL must be exactly: ${env.dashboardBaseUrl}/callback`);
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
