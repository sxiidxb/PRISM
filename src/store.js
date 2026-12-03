import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { error } from './util/log.js';

export const SEVERITY_KEYS = ['critical', 'high', 'medium', 'low'];
export const ACTIONS = ['none', 'delete', 'warn', 'timeout', 'kick', 'ban'];

export const DEFAULT_GUILD_CONFIG = Object.freeze({
  enabled: false,
  logChannelId: null,
  dmUser: true,
  deleteMessages: true,
  actions: { critical: 'ban', high: 'ban', medium: 'timeout', low: 'delete' },
  timeoutMinutes: { critical: 0, high: 1440, medium: 60, low: 10 },
  escalation: {
    enabled: true,
    threshold: 3,
    windowDays: 7,
    newAccountDays: 90,
    newAccountAction: 'kick',
    veteranAction: 'timeout',
    veteranTimeoutMinutes: 10080,
  },
  allowNsfwChannels: false,
  trustedRoleIds: [],
  exemptChannelIds: [],
  customWords: [],

  // Which spectra are switched on for this server.
  modules: { shield: true, onboarding: true, pulse: false, desk: false, stream: false, spark: true },

  // License & activation. Inactive servers keep safety modules, nothing else.
  license: {
    status: 'inactive', // inactive | active
    expiresAt: null, // null = lifetime
    activatedAt: null,
    activatedBy: null,
    source: null,
    note: null,
  },

  usernameFilter: {
    enabled: true,
    action: 'ban',
    nicknameAction: 'reset',
    threshold: 3,
    ignoreBots: false,
    customWords: [],
  },

  welcome: {
    enabled: false,
    channelId: null,
    message: 'Welcome {user} to **{server}**! You are member #{count}.',
    goodbyeEnabled: false,
    goodbyeMessage: '**{name}** left the server.',
  },

  autorole: { enabled: false, roleIds: [] },

  verification: {
    enabled: false,
    roleId: null,
    channelId: null,
    messageId: null,
    message: 'Press the button below to get access to the server.',
  },

  tickets: { staffRoleId: null, categoryId: null, counter: 0 },

  logs: {
    channelId: null,
    messageDelete: true,
    messageEdit: true,
    memberJoin: true,
    memberLeave: true,
  },

  autoresponders: [],

  createdAt: null,
  updatedAt: null,
});

const CASE_RETENTION = 25_000;
const AUDIT_RETENTION = 5_000;

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Fill in missing default keys in place, so callers keep one stable reference. */
function applyDefaults(target, defaults) {
  for (const [key, value] of Object.entries(defaults)) {
    if (!(key in target)) {
      target[key] = clone(value);
    } else if (isPlainObject(value) && isPlainObject(target[key])) {
      applyDefaults(target[key], value);
    }
  }
  return target;
}

export class Store {
  constructor(file) {
    this.file = file;
    this.data = {
      guilds: {},
      cases: [],
      audit: [],
      licenseKeys: [],
      requests: [],
      levels: {},
      meta: { caseCounter: 0, auditCounter: 0, requestCounter: 0 },
    };
    this.saveTimer = null;
  }

  load() {
    try {
      const raw = fs.readFileSync(this.file, 'utf8');
      const parsed = JSON.parse(raw);
      this.data.guilds = parsed.guilds ?? {};
      this.data.cases = Array.isArray(parsed.cases) ? parsed.cases : [];
      this.data.audit = Array.isArray(parsed.audit) ? parsed.audit : [];
      this.data.licenseKeys = Array.isArray(parsed.licenseKeys) ? parsed.licenseKeys : [];
      this.data.requests = Array.isArray(parsed.requests) ? parsed.requests : [];
      this.data.levels = parsed.levels ?? {};
      this.data.meta = { caseCounter: 0, auditCounter: 0, requestCounter: 0, ...(parsed.meta ?? {}) };
    } catch (err) {
      if (err.code !== 'ENOENT') {
        error(`Could not read ${this.file}; starting with empty data.`, err.message);
      }
    }
    return this;
  }

  save() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flush().catch((err) => error('Failed to save data', err));
    }, 400);
    this.saveTimer.unref?.();
  }

  async flush() {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    await fsp.mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    await fsp.rename(tmp, this.file);
  }

  // ------------------------------------------------------------- guild config
  getGuild(guildId) {
    const existing = this.data.guilds[guildId];
    if (!existing) {
      const fresh = applyDefaults({}, DEFAULT_GUILD_CONFIG);
      fresh.createdAt = Date.now();
      fresh.updatedAt = Date.now();
      this.data.guilds[guildId] = fresh;
      this.save();
      return fresh;
    }
    return applyDefaults(existing, DEFAULT_GUILD_CONFIG);
  }

  touchGuild(guildId) {
    const config = this.getGuild(guildId);
    config.updatedAt = Date.now();
    this.save();
    return config;
  }

  allGuildIds() {
    return Object.keys(this.data.guilds);
  }

  // ----------------------------------------------------------------- cases
  reserveCaseId() {
    this.data.meta.caseCounter = (this.data.meta.caseCounter ?? 0) + 1;
    this.save();
    return this.data.meta.caseCounter;
  }

  addCase(record) {
    const entry = {
      id: record.id ?? this.reserveCaseId(),
      createdAt: Date.now(),
      ...record,
    };
    this.data.cases.push(entry);
    if (this.data.cases.length > CASE_RETENTION) {
      this.data.cases.splice(0, this.data.cases.length - CASE_RETENTION);
    }
    this.save();
    return entry;
  }

  countCases(guildId, userId, sinceMs) {
    return this.data.cases.filter(
      (entry) =>
        entry.guildId === guildId &&
        entry.userId === userId &&
        entry.createdAt >= sinceMs &&
        entry.type !== 'report',
    ).length;
  }

  listCases(guildId, { userId, limit = 10, sinceMs = 0 } = {}) {
    return this.data.cases
      .filter(
        (entry) =>
          entry.guildId === guildId &&
          entry.createdAt >= sinceMs &&
          (!userId || entry.userId === userId),
      )
      .slice(-limit)
      .reverse();
  }

  getCase(guildId, id) {
    return this.data.cases.find((entry) => entry.guildId === guildId && entry.id === Number(id));
  }

  /** Remove one case. Scoped to the guild so an id from another server cannot be used. */
  deleteCase(guildId, id) {
    const index = this.data.cases.findIndex(
      (entry) => entry.guildId === guildId && entry.id === Number(id),
    );
    if (index === -1) return false;
    this.data.cases.splice(index, 1);
    this.save();
    return true;
  }

  /**
   * Delete everything we hold for a guild: settings, cases, levels and open
   * requests. Called when the bot is removed from a server, because that is what
   * the privacy policy promises. Purchased licence keys are kept as accounting
   * records, with no message or member data attached.
   */
  purgeGuild(guildId) {
    const hadGuild = Boolean(this.data.guilds[guildId]);
    const cases = this.data.cases.length;
    this.data.cases = this.data.cases.filter((entry) => entry.guildId !== guildId);
    const requests = this.data.requests.length;
    this.data.requests = this.data.requests.filter((entry) => entry.guildId !== guildId);
    const audit = this.data.audit.length;
    // Audit rows are keyed to the guild and name its staff, so they go too. One
    // new row records the purge itself, which keeps an operator trail without
    // keeping any of the server's content.
    this.data.audit = this.data.audit.filter((entry) => entry.guildId !== guildId);
    delete this.data.guilds[guildId];
    delete this.data.levels[guildId];
    const removed = {
      guild: hadGuild,
      cases: cases - this.data.cases.length,
      requests: requests - this.data.requests.length,
      audit: audit - this.data.audit.length,
    };
    this.addAudit({
      actorId: 'system',
      actorTag: 'PRISM',
      action: 'purge',
      guildId: null,
      detail: `Removed from a server: ${removed.cases} case(s), ${removed.requests} request(s) deleted.`,
    });
    this.save();
    return removed;
  }

  stats(guildId, sinceMs) {
    const cases = this.data.cases.filter((c) => c.guildId === guildId && c.createdAt >= sinceMs);
    const bySeverity = { critical: 0, high: 0, medium: 0, low: 0 };
    const byType = { automod: 0, username: 0, report: 0 };
    const byUser = new Map();
    let actions = 0;
    for (const entry of cases) {
      if (entry.severity in bySeverity) bySeverity[entry.severity] += 1;
      const type = entry.type ?? 'automod';
      if (type in byType) byType[type] += 1;
      if (entry.action && entry.action !== 'none' && entry.action !== 'delete') actions += 1;
      if (entry.userId) {
        const current = byUser.get(entry.userId) ?? { userId: entry.userId, tag: entry.userTag, count: 0 };
        current.count += 1;
        byUser.set(entry.userId, current);
      }
    }
    const topUsers = [...byUser.values()].sort((a, b) => b.count - a.count).slice(0, 5);
    return { total: cases.length, bySeverity, byType, topUsers, actions };
  }

  // ----------------------------------------------------------------- audit
  addAudit({ actorId, actorTag, action, guildId = null, detail = '' }) {
    this.data.meta.auditCounter = (this.data.meta.auditCounter ?? 0) + 1;
    const entry = {
      id: this.data.meta.auditCounter,
      at: Date.now(),
      actorId,
      actorTag,
      action,
      guildId,
      detail,
    };
    this.data.audit.push(entry);
    if (this.data.audit.length > AUDIT_RETENTION) {
      this.data.audit.splice(0, this.data.audit.length - AUDIT_RETENTION);
    }
    this.save();
    return entry;
  }

  listAudit({ limit = 100, guildId = null } = {}) {
    return this.data.audit
      .filter((entry) => !guildId || entry.guildId === guildId)
      .slice(-limit)
      .reverse();
  }

  // -------------------------------------------------------- licence keys
  createLicenseKey({ days, createdBy, createdByTag }) {
    const generate = () =>
      `PRISM-${crypto.randomBytes(3).toString('hex').toUpperCase()}-${crypto
        .randomBytes(3)
        .toString('hex')
        .toUpperCase()}`;

    let key = generate();
    while (this.data.licenseKeys.some((entry) => entry.key === key)) key = generate();

    const entry = {
      key,
      days: days ?? 30,
      createdAt: Date.now(),
      createdBy,
      createdByTag,
      redeemedAt: null,
      redeemedGuildId: null,
      redeemedBy: null,
    };
    this.data.licenseKeys.push(entry);
    this.save();
    return entry;
  }

  findLicenseKey(rawKey) {
    const key = String(rawKey ?? '').trim().toUpperCase();
    return this.data.licenseKeys.find((entry) => entry.key === key) ?? null;
  }

  markLicenseKeyRedeemed(key, { guildId, userId }) {
    const entry = this.findLicenseKey(key);
    if (!entry) return null;
    entry.redeemedAt = Date.now();
    entry.redeemedGuildId = guildId;
    entry.redeemedBy = userId;
    this.save();
    return entry;
  }

  listLicenseKeys(limit = 100) {
    return this.data.licenseKeys.slice(-limit).reverse();
  }

  // ---------------------------------------------------- activation requests
  addRequest({ guildId, userId, userTag, note }) {
    const existing = this.data.requests.find(
      (entry) => entry.guildId === guildId && entry.status === 'pending',
    );
    if (existing) return existing;

    this.data.meta.requestCounter = (this.data.meta.requestCounter ?? 0) + 1;
    const entry = {
      id: this.data.meta.requestCounter,
      guildId,
      userId,
      userTag,
      note,
      status: 'pending',
      createdAt: Date.now(),
      resolvedAt: null,
      resolvedBy: null,
    };
    this.data.requests.push(entry);
    this.save();
    return entry;
  }

  listRequests({ status = null, limit = 100 } = {}) {
    return this.data.requests
      .filter((entry) => !status || entry.status === status)
      .slice(-limit)
      .reverse();
  }

  resolveRequest(id, { status, resolvedBy }) {
    const entry = this.data.requests.find((request) => request.id === Number(id));
    if (!entry) return null;
    entry.status = status;
    entry.resolvedAt = Date.now();
    entry.resolvedBy = resolvedBy;
    this.save();
    return entry;
  }

  // ------------------------------------------------------------ levelling
  getLevels(guildId) {
    if (!this.data.levels[guildId]) this.data.levels[guildId] = {};
    return this.data.levels[guildId];
  }

  topLevels(guildId, limit = 10) {
    const levels = this.data.levels[guildId] ?? {};
    return Object.entries(levels)
      .map(([userId, data]) => ({ userId, ...data }))
      .sort((a, b) => b.xp - a.xp)
      .slice(0, limit);
  }
}
