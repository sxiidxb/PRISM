import fs from 'node:fs';
import { error } from './util/log.js';
import { JsonBackend, createBackend } from './data/backend.js';

// Top-level keys that hold mutable state. A save only writes the ones that
// actually changed, which keeps a PostgreSQL write small on a busy server.
const COLLECTIONS = [
  'guilds',
  'cases',
  'audit',
  'requests',
  'levels',
  'websitePosts',
  'modmailThreads',
  'tickets',
  'tasks',
  'giveaways',
  'appeals',
  'avatars',
  'meta',
];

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
    // A new account that also has no picture and no banner is a throwaway, and
    // a repeat offence from one is a ban rather than a kick.
    bareProfileAction: 'ban',
    veteranAction: 'timeout',
    veteranTimeoutMinutes: 10080,
  },
  allowNsfwChannels: false,
  trustedRoleIds: [],
  exemptChannelIds: [],
  customWords: [],

  // Who is never punished by automations, and where automations stay quiet.
  // Separate from trustedRoleIds, which is about the scanner's severity rules.
  automod: {
    bypassRoleIds: [],
    bypassChannelIds: [],
    // Channels that only accept messages with an attachment or a link.
    mediaOnlyChannelIds: [],
  },

  // Which spectra are switched on for this server.
  modules: {
    shield: true,
    onboarding: true,
    pulse: false,
    desk: false,
    stream: false,
    spark: true,
    modmail: false,
  },

  // Automation switches. Every one is off unless a manager turns it on, so a
  // newly invited server is quiet by default apart from the safety core.
  automations: {
    antiRaid: { enabled: false, joins: 10, seconds: 60, action: 'lockdown' },
    newAccountFilter: { enabled: false, days: 7, action: 'kick' },
    antiNuke: { enabled: false, windowSeconds: 30, threshold: 3 },
    spam: { enabled: true, messages: 6, seconds: 6, action: 'timeout', minutes: 10 },
    duplicate: { enabled: true, count: 3, seconds: 20 },
    massMention: { enabled: true, limit: 6 },
    caps: { enabled: false, percent: 70, minLength: 12 },
    invites: { enabled: true },
    phishing: { enabled: true },
    sticky: { enabled: false, channelId: null, message: '', seconds: 0, every: 8 },
    autoThread: { enabled: false, channelIds: [] },
    autoPublish: { enabled: false },
    autoReact: { enabled: false, emojis: [] },
    starboard: { enabled: false, channelId: null, threshold: 3, emoji: '⭐' },
    autoPurge: { enabled: false, channelIds: [], afterHours: 24 },
    voiceCreate: { enabled: false, channelId: null, categoryId: null, nameTemplate: "{user}'s channel" },
    voiceXp: { enabled: true, perMinute: 2 },
    boostThanks: { enabled: false, channelId: null },
    bumpReminder: { enabled: false, channelId: null, everyHours: 2 },
    feeds: { enabled: false, items: [] },
    backups: { enabled: false, everyHours: 24 },
    // A one-off announcement queued for later. The worker resumes it after a
    // restart because the row lives in the store, not in a timer.
    scheduled: { enabled: true },
  },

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

  // The XP ladder's rewards. Separate from `autorole`, which is granted on join:
  // these are earned, and reaching a higher one replaces the lower one rather
  // than stacking.
  levels: {
    enabled: true,
    announce: true,
    // `{ level, roleId }`. Empty means levels are cosmetic, which is fine.
    roles: [],
  },

  verification: {
    enabled: false,
    roleId: null,
    channelId: null,
    messageId: null,
    message: 'Press the button below to get access to the server.',
  },

  // Rules read from the server's own rules channel, and the parts of them PRISM
  // can enforce. `detected` is what was extracted; `confirmed` is what the owner
  // agreed to. Only `confirmed` entries and the toggles below ever act.
  rules: {
    // Where the rules were read from, and a fingerprint of the text at the time,
    // so an edit can be noticed instead of silently enforcing stale text.
    channelId: null,
    fingerprint: null,
    readAt: null,
    detected: [],
    unread: [],
    confirmed: [],
    // Reconciled against the guild's own categories: only these can raise a case.
    enforce: {
      spam: true,
      invites: true,
      nsfw: true,
      usernameShield: true,
    },
    // The rule the owner asked for: leave for the resources, lose access.
    leaveForResources: {
      enabled: false,
      roleIds: [],
      // Also refuse a rejoin if the ban was somehow not applied.
      enforceRejoin: true,
      notice: '',
    },
  },

  tickets: { staffRoleId: null, categoryId: null, logChannelId: null, counter: 0 },

  // Which message is the current sticky, per channel. Persisted so a restart
  // replaces the old sticky instead of leaving a duplicate behind.
  stickyMessages: {},

  // The most recent server scan. Suggestions are held here until an owner
  // applies them, so a re-run never silently changes settings.
  scanned: {
    autoModPresent: false,
    at: null,
    by: null,
    version: null,
    summary: null,
    suggestions: [],
    warnings: [],
    applied: [],
  },

  // ModMail. Off until a manager turns it on, because it reads DMs.
  modmail: {
    enabled: false,
    inboxChannelId: null,
    logChannelId: null,
    staffRoleId: null,
    anonymous: false,
    greeting: 'Thank you for contacting {server}. A member of staff will reply here soon.',
    closeMessage: 'This conversation has been closed. Send another message if you need help again.',
    snippets: [],
    blockedUserIds: [],
    openThreads: 0,
  },

  // Website post sync: one feed per server, plus the last items seen so a post
  // is not repeated when the feed is polled again.
  websiteFeed: {
    enabled: false,
    url: '',
    channelId: null,
    // Bearer token a site sends with a post. Null means the webhook is off.
    token: null,
    lastItemId: null,
    lastCheckedAt: null,
    lastError: null,
    lastPosted: 0,
  },

  logs: {
    channelId: null,
    messageDelete: true,
    messageEdit: true,
    memberJoin: true,
    memberLeave: true,
  },

  autoresponders: [],

  // Text-trigger commands like `!rules`. Opt-in separately from `spark` so
  // turning on autoresponders does not silently turn on a prefix parser.
  customCommandsEnabled: false,
  customCommandPrefix: '!',
  customCommands: [],

  // The counting game. `channelId` is a real switch: an empty channel id means
  // the game is not running, so a server that never asked for it is not policed.
  counting: {
    channelId: null,
    current: 0,
    record: 0,
    lastUserId: null,
    // When someone breaks the count, start again from 1 or from the record.
    onBreak: 'reset',
  },

  // Suggestions: a channel members post ideas in, voted with reactions, and
  // decided by staff. Reuses the starboard mechanism's shape (one message, a
  // vote, a threshold) but the decision is a human one.
  suggestions: {
    channelId: null,
    // Where approved suggestions are announced. Empty means "same channel".
    approvedChannelId: null,
    // Reactions used for the vote. Two emoji, in order: up, down.
    upvote: '👍',
    downvote: '👎',
  },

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
    if (!(key in target) || (target[key] === null && isPlainObject(value))) {
      // A stored null for a whole block (or a key an older build never wrote)
      // means "use the defaults", not "this config has no settings".
      target[key] = clone(value);
    } else if (isPlainObject(value) && isPlainObject(target[key])) {
      applyDefaults(target[key], value);
    }
  }
  return target;
}

export class Store {
  /**
   * @param {string} file              path of the JSON file when no database is set
   * @param {object} [options]
   * @param {string} [options.databaseUrl]  when set, state lives in PostgreSQL
   * @param {object} [options.backend]      a prebuilt backend, used by tests
   */
  constructor(file, { databaseUrl, backend } = {}) {
    this.file = file;
    this.backend = backend ?? createBackend({ databaseUrl, dataFile: file });
    // Keys changed since the last successful write. Always seeded with `meta`
    // so a fresh install persists its counters.
    this.dirty = new Set(['meta']);
    this.data = {
      guilds: {},
      cases: [],
      audit: [],
      requests: [],
      levels: {},
      // One row per synced website post, so an "updated" post edits the same
      // Discord message instead of posting again.
      websitePosts: [],
      // Open and closed ModMail conversations.
      modmailThreads: [],
      // Support tickets, keyed to the channel they created.
      tickets: [],
      // Scheduled announcements and giveaways, so a restart resumes them.
      tasks: [],
      giveaways: [],
      // Ban appeals, so a DM link still works after a restart. The token is what
      // the banned person holds; the case id is what staff act on.
      appeals: [],
      // Avatar hashes recently seen, so a batch of accounts sharing one picture
      // can be recognised. Pruned by age, never kept beyond `AVATAR_TTL_DAYS`.
      avatars: [],
      meta: { caseCounter: 0, auditCounter: 0, requestCounter: 0, threadCounter: 0, appealCounter: 0 },
    };
    this.saveTimer = null;
    this.saving = null;
  }

  /**
   * Read the stored state. Async because a database read is async, but it runs
   * once at boot, before any handler needs the data.
   */
  async loadAsync() {
    let parsed = null;
    try {
      parsed = await this.backend.load();
    } catch (err) {
      // A corrupt JSON file can be ignored, because a fresh start loses only
      // settings that were already unreadable. A database that cannot be
      // reached is different: starting empty would let the bot write defaults
      // over real data on the next save, so refuse to start instead.
      if (!(this.backend instanceof JsonBackend)) throw err;
      error(`Could not read state from ${this.backend.describe()}; starting with empty data.`, err.message);
    }
    this.#hydrate(parsed);
    return this;
  }

  /** Synchronous loader, kept for the JSON backend and the test suites. */
  load() {
    if (this.backend instanceof JsonBackend) {
      try {
        this.#hydrate(JSON.parse(fs.readFileSync(this.file, 'utf8')));
      } catch (err) {
        if (err.code !== 'ENOENT') {
          error(`Could not read ${this.file}; starting with empty data.`, err.message);
        }
      }
      return this;
    }
    throw new Error(
      'This store uses a database backend; await store.loadAsync() instead of store.load().',
    );
  }

  /** Copy a stored snapshot into the live model, filling in anything missing. */
  #hydrate(parsed) {
    if (!parsed) return;
    this.data.guilds = parsed.guilds ?? {};
    this.data.cases = Array.isArray(parsed.cases) ? parsed.cases : [];
    this.data.audit = Array.isArray(parsed.audit) ? parsed.audit : [];
    this.data.requests = Array.isArray(parsed.requests) ? parsed.requests : [];
    this.data.levels = parsed.levels ?? {};
    this.data.websitePosts = Array.isArray(parsed.websitePosts) ? parsed.websitePosts : [];
    this.data.modmailThreads = Array.isArray(parsed.modmailThreads) ? parsed.modmailThreads : [];
    this.data.tickets = Array.isArray(parsed.tickets) ? parsed.tickets : [];
    this.data.tasks = Array.isArray(parsed.tasks) ? parsed.tasks : [];
    this.data.giveaways = Array.isArray(parsed.giveaways) ? parsed.giveaways : [];
    this.data.appeals = Array.isArray(parsed.appeals) ? parsed.appeals : [];
    this.data.avatars = Array.isArray(parsed.avatars) ? parsed.avatars : [];
    this.data.meta = {
      caseCounter: 0,
      auditCounter: 0,
      requestCounter: 0,
      threadCounter: 0,
      appealCounter: 0,
      ...(parsed.meta ?? {}),
    };
  }

  /**
   * Mark one collection as changed. Every mutating method calls this instead of
   * calling save() with no argument, so the backend knows what to write.
   */
  touch(collection) {
    if (!COLLECTIONS.includes(collection)) {
      throw new Error(`Unknown collection "${collection}"`);
    }
    this.dirty.add(collection);
    this.save();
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
    if (!this.dirty.size) return;

    // Snapshot the dirty set before writing: a change made during an await must
    // stay queued for the next flush rather than being silently dropped.
    const keys = [...this.dirty];
    const changes =
      this.backend instanceof JsonBackend
        ? { __full: this.data }
        : Object.fromEntries(keys.map((key) => [key, this.data[key]]));

    for (const key of keys) this.dirty.delete(key);

    try {
      this.saving = this.backend.save(changes);
      await this.saving;
    } catch (err) {
      // Put the keys back so the next flush retries them.
      for (const key of keys) this.dirty.add(key);
      throw err;
    } finally {
      this.saving = null;
    }
  }

  async close() {
    await this.flush().catch(() => {});
    await this.backend.close?.();
  }

  // ------------------------------------------------------------- guild config
  getGuild(guildId) {
    const existing = this.data.guilds[guildId];
    if (!existing) {
      const fresh = applyDefaults({}, DEFAULT_GUILD_CONFIG);
      fresh.createdAt = Date.now();
      fresh.updatedAt = Date.now();
      this.data.guilds[guildId] = fresh;
      this.touch('guilds');
      return fresh;
    }
    return applyDefaults(existing, DEFAULT_GUILD_CONFIG);
  }

  touchGuild(guildId) {
    const config = this.getGuild(guildId);
    config.updatedAt = Date.now();
    this.touch('guilds');
    return config;
  }

  allGuildIds() {
    return Object.keys(this.data.guilds);
  }

  // ------------------------------------------------------------------ scans
  /**
   * Record a scan result on the guild config. The raw channel and role summary
   * is kept because the dashboard shows it; suggestions are separate so an
   * owner can accept some and ignore the rest.
   *
   * A re-scan refreshes what was *found* but must not rewrite history: a
   * suggestion already applied stays applied, and the record of an automatic
   * sync survives. Discord re-emits GuildCreate for every server on restart, so
   * a scan refresh happens constantly; wiping the "already applied" marks here
   * would make the dashboard re-offer settings the owner had already accepted,
   * and would make the auto-sync banner vanish after a deploy.
   */
  saveScan(guildId, summary, { by = null } = {}) {
    const config = this.getGuild(guildId);
    const previous = config.scanned ?? {};
    const previouslyApplied = previous.applied ?? [];
    const appliedFields = new Set(previouslyApplied.map((entry) => entry.field));

    config.scanned = {
      ...previous,
      autoModPresent: Boolean(summary.autoMod?.rules?.length),
      at: summary.scannedAt ?? Date.now(),
      by,
      version: summary.version ?? null,
      summary: {
        guildName: summary.guildName ?? null,
        tookMs: summary.tookMs ?? null,
        counts: summary.counts ?? {},
        autoMod: summary.autoMod ?? { supported: false, rules: [] },
        hierarchy: summary.hierarchy ?? null,
        roles: summary.roles ?? null,
        // Which other bots were here and what PRISM would take over from each,
        // so the scan page can show the plan without re-scanning.
        bots: summary.bots ?? [],
        importPlan: summary.importPlan ?? [],
        warnings: summary.warnings ?? [],
      },
      suggestions: (summary.suggestions ?? []).map((entry) => ({
        ...entry,
        // Carry an earlier acceptance forward, so it is not offered a second time.
        applied: appliedFields.has(entry.field),
      })),
      warnings: summary.warnings ?? [],
      applied: previouslyApplied,
    };
    config.updatedAt = Date.now();
    this.touch('guilds');
    return config.scanned;
  }

  /** Mark one suggestion as applied, so a re-run does not offer it again. */
  markSuggestionApplied(guildId, field) {
    const config = this.getGuild(guildId);
    const scanned = config.scanned;
    if (!scanned) return null;

    const suggestion = (scanned.suggestions ?? []).find((entry) => entry.field === field && !entry.applied);
    if (!suggestion) return null;

    suggestion.applied = true;
    scanned.applied = [...(scanned.applied ?? []), { field, value: suggestion.value, at: Date.now() }];
    config.updatedAt = Date.now();
    this.touch('guilds');
    return suggestion;
  }

  // ----------------------------------------------------------------- cases
  reserveCaseId() {
    this.data.meta.caseCounter = (this.data.meta.caseCounter ?? 0) + 1;
    this.touch('meta');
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
    this.touch('cases');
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
    this.touch('cases');
    return true;
  }

  /**
   * Delete everything we hold for a guild: settings, cases, levels and open
   * requests. Called when the bot is removed from a server, because that is what
   * the privacy policy promises.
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
    // Ticketing, schedules and giveaways are the server's content as well: an
    // open ticket can hold a member's private message.
    this.data.tickets = this.data.tickets.filter((entry) => entry.guildId !== guildId);
    this.data.tasks = this.data.tasks.filter((entry) => entry.guildId !== guildId);
    this.data.giveaways = this.data.giveaways.filter((entry) => entry.guildId !== guildId);
    this.data.websitePosts = this.data.websitePosts.filter((entry) => entry.guildId !== guildId);
    this.data.modmailThreads = this.data.modmailThreads.filter((entry) => entry.guildId !== guildId);
    // Appeals hold a banned person's own words, which is their content.
    this.data.appeals = this.data.appeals.filter((entry) => entry.guildId !== guildId);
    this.data.avatars = this.data.avatars.filter((entry) => entry.guildId !== guildId);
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
    for (const key of [
      'guilds',
      'cases',
      'requests',
      'audit',
      'levels',
      'tickets',
      'tasks',
      'giveaways',
      'websitePosts',
      'modmailThreads',
      'appeals',
      'avatars',
    ]) {
      this.dirty.add(key);
    }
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
    this.touch('audit');
    return entry;
  }

  listAudit({ limit = 100, guildId = null } = {}) {
    return this.data.audit
      .filter((entry) => !guildId || entry.guildId === guildId)
      .slice(-limit)
      .reverse();
  }

  // ---------------------------------------------------- activation requests
  addRequest({ guildId, userId, userTag, note }) {
    // One pending request per server: asking twice just returns the first one.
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
    this.touch('requests');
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
    this.touch('requests');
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

  // ------------------------------------------------------ website post sync
  /**
   * The stored Discord message for a feed item, if we already posted it. This is
   * what lets an "updated" post edit its message instead of posting a duplicate.
   */
  findWebsitePost(guildId, externalId) {
    return (
      this.data.websitePosts.find(
        (entry) => entry.guildId === guildId && entry.externalId === String(externalId),
      ) ?? null
    );
  }

  saveWebsitePost({ guildId, externalId, messageId, channelId, title = null, hash = null }) {
    const existing = this.findWebsitePost(guildId, externalId);
    if (existing) {
      existing.messageId = messageId ?? existing.messageId;
      existing.channelId = channelId ?? existing.channelId;
      existing.title = title ?? existing.title;
      existing.hash = hash ?? existing.hash;
      existing.updatedAt = Date.now();
      this.touch('websitePosts');
      return existing;
    }

    const entry = {
      guildId,
      externalId: String(externalId),
      messageId: messageId ?? null,
      channelId: channelId ?? null,
      title,
      hash,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    this.data.websitePosts.push(entry);
    // Keep the file bounded; older sync records are only useful for dedupe.
    if (this.data.websitePosts.length > 2_000) {
      this.data.websitePosts.splice(0, this.data.websitePosts.length - 2_000);
    }
    this.touch('websitePosts');
    return entry;
  }

  listWebsitePosts(guildId, limit = 50) {
    return this.data.websitePosts
      .filter((entry) => entry.guildId === guildId)
      .slice(-limit)
      .reverse();
  }

  // -------------------------------------------------------------- modmail
  addModmailThread({ guildId, userId, userTag, channelId = null }) {
    this.data.meta.threadCounter = (this.data.meta.threadCounter ?? 0) + 1;
    const entry = {
      id: this.data.meta.threadCounter,
      guildId,
      userId,
      userTag,
      channelId,
      status: 'open',
      createdAt: Date.now(),
      closedAt: null,
      lastMessageAt: Date.now(),
    };
    this.data.modmailThreads.push(entry);
    this.touch('modmailThreads');
    return entry;
  }

  findOpenModmail(guildId, userId) {
    return (
      this.data.modmailThreads.find(
        (entry) => entry.guildId === guildId && entry.userId === userId && entry.status === 'open',
      ) ?? null
    );
  }

  /** Every open thread for one person, used to route a DM or show a picker. */
  findOpenModmailForUser(userId) {
    return this.data.modmailThreads.filter(
      (entry) => entry.userId === userId && entry.status === 'open',
    );
  }

  findModmailByChannel(channelId) {
    // A thread that never got a channel must not match an empty lookup, or a
    // stale record would swallow ordinary messages.
    if (!channelId) return null;
    return (
      this.data.modmailThreads.find(
        (entry) => entry.channelId === channelId && entry.status === 'open',
      ) ?? null
    );
  }

  touchModmail(id) {
    const entry = this.data.modmailThreads.find((item) => item.id === Number(id));
    if (entry) {
      entry.lastMessageAt = Date.now();
      this.touch('modmailThreads');
    }
    return entry ?? null;
  }

  closeModmail(id) {
    const entry = this.data.modmailThreads.find((item) => item.id === Number(id));
    if (!entry) return null;
    entry.status = 'closed';
    entry.closedAt = Date.now();
    this.touch('modmailThreads');
    return entry;
  }

  listModmailThreads(guildId, { status = null, limit = 50 } = {}) {
    return this.data.modmailThreads
      .filter((entry) => entry.guildId === guildId && (!status || entry.status === status))
      .slice(-limit)
      .reverse();
  }

  // ------------------------------------------------------------- tickets
  /**
   * Tickets are stored by channel id, so a restart reconnects an open ticket to
   * its owner instead of relying on the channel name or on memory.
   */
  addTicket({ guildId, channelId, userId, userTag, number, reason = null }) {
    const entry = {
      id: `${guildId}:${channelId}`,
      guildId,
      channelId,
      userId,
      userTag,
      number,
      reason,
      status: 'open',
      createdAt: Date.now(),
      closedAt: null,
      closedBy: null,
      claimedBy: null,
      messageCount: 0,
    };
    this.data.tickets.push(entry);
    this.touch('tickets');
    return entry;
  }

  findTicketByChannel(channelId) {
    if (!channelId) return null;
    return this.data.tickets.find((entry) => entry.channelId === channelId) ?? null;
  }

  findOpenTicket(guildId, userId) {
    return (
      this.data.tickets.find(
        (entry) => entry.guildId === guildId && entry.userId === userId && entry.status === 'open',
      ) ?? null
    );
  }

  listTickets(guildId, { status = null, limit = 50 } = {}) {
    return this.data.tickets
      .filter((entry) => entry.guildId === guildId && (!status || entry.status === status))
      .slice(-limit)
      .reverse();
  }

  updateTicket(channelId, patch) {
    const entry = this.findTicketByChannel(channelId);
    if (!entry) return null;
    Object.assign(entry, patch);
    this.touch('tickets');
    return entry;
  }

  closeTicketRecord(channelId, closedBy) {
    const entry = this.findTicketByChannel(channelId);
    if (!entry) return null;
    entry.status = 'closed';
    entry.closedAt = Date.now();
    entry.closedBy = closedBy;
    this.touch('tickets');
    return entry;
  }

  // ------------------------------------------------ scheduled tasks & giveaways
  /**
   * A scheduled task is one row: when it runs, what it posts, where. The worker
   * reads these back after a restart, so a reminder set for tomorrow still fires.
   */
  addTask({ guildId, kind, runAt, channelId, payload = {}, createdBy = null, repeats = null }) {
    const entry = {
      id: this.#nextTaskId(),
      guildId,
      kind,
      runAt,
      channelId,
      payload,
      createdBy,
      repeats,
      status: 'pending',
      createdAt: Date.now(),
      lastRunAt: null,
      lastError: null,
    };
    this.data.tasks.push(entry);
    this.touch('tasks');
    return entry;
  }

  #nextTaskId() {
    this.data.meta.taskCounter = (this.data.meta.taskCounter ?? 0) + 1;
    return this.data.meta.taskCounter;
  }

  listTasks(guildId, { status = null, kind = null, limit = 100 } = {}) {
    return this.data.tasks
      .filter(
        (entry) =>
          (!guildId || entry.guildId === guildId) &&
          (!status || entry.status === status) &&
          (!kind || entry.kind === kind),
      )
      .sort((a, b) => a.runAt - b.runAt)
      .slice(0, limit);
  }

  /**
   * Tasks that should run now. Temporary voice rows are excluded by default:
   * they are cleaned up by the voice sweep, not by the post scheduler, and
   * letting them into this list would keep them in the due set forever.
   */
  dueTasks(now = Date.now(), { excludeKinds = ['tempVoice'] } = {}) {
    return this.data.tasks.filter(
      (entry) =>
        entry.status === 'pending' &&
        entry.runAt <= now &&
        !excludeKinds.includes(entry.kind),
    );
  }

  updateTask(id, patch) {
    const entry = this.data.tasks.find((item) => item.id === Number(id));
    if (!entry) return null;
    Object.assign(entry, patch);
    this.touch('tasks');
    return entry;
  }

  removeTask(id) {
    const index = this.data.tasks.findIndex((item) => item.id === Number(id));
    if (index === -1) return false;
    this.data.tasks.splice(index, 1);
    this.touch('tasks');
    return true;
  }

  addGiveaway({ guildId, channelId, messageId, prize, endsAt, winners, hostId, requiredRoleId = null }) {
    const entry = {
      id: this.#nextTaskId(),
      guildId,
      channelId,
      messageId,
      prize,
      endsAt,
      winners,
      hostId,
      requiredRoleId,
      status: 'running',
      createdAt: Date.now(),
      endedAt: null,
      entries: [],
      winnerIds: [],
    };
    this.data.giveaways.push(entry);
    this.touch('giveaways');
    return entry;
  }

  listGiveaways(guildId, { status = null, limit = 50 } = {}) {
    return this.data.giveaways
      .filter((entry) => entry.guildId === guildId && (!status || entry.status === status))
      .slice(-limit)
      .reverse();
  }

  findGiveaway(id) {
    return this.data.giveaways.find((entry) => entry.id === Number(id)) ?? null;
  }

  findGiveawayByMessage(messageId) {
    return this.data.giveaways.find((entry) => entry.messageId === messageId) ?? null;
  }

  dueGiveaways(now = Date.now()) {
    return this.data.giveaways.filter((entry) => entry.status === 'running' && entry.endsAt <= now);
  }

  enterGiveaway(id, userId) {
    const entry = this.findGiveaway(id);
    if (!entry || entry.status !== 'running') return { ok: false, reason: 'closed' };
    if (entry.entries.includes(userId)) return { ok: false, reason: 'already' };
    entry.entries.push(userId);
    this.touch('giveaways');
    return { ok: true, entry };
  }

  updateGiveaway(id, patch) {
    const entry = this.findGiveaway(id);
    if (!entry) return null;
    Object.assign(entry, patch);
    this.touch('giveaways');
    return entry;
  }

  // ------------------------------------------------------------ ban appeals

  /**
   * File an appeal. One open appeal per case: a banned person pressing the button
   * twice should not create a queue of duplicates for staff to wade through.
   */
  addAppeal({ guildId, caseId, userId, userTag, token, message = '', source = 'dm' }) {
    if (!this.data.meta.appealCounter) this.data.meta.appealCounter = 0;
    const existing = this.data.appeals.find(
      (entry) => entry.caseId === Number(caseId) && entry.guildId === guildId,
    );
    if (existing) return { ok: false, reason: 'already', appeal: existing };

    this.data.meta.appealCounter += 1;
    const appeal = {
      id: this.data.meta.appealCounter,
      guildId,
      caseId: Number(caseId),
      userId,
      userTag,
      token,
      message,
      source,
      status: 'pending',
      createdAt: Date.now(),
      reviewedBy: null,
      reviewedAt: null,
      reviewNote: null,
    };
    this.data.appeals.push(appeal);
    this.touch('appeals');
    this.touch('meta');
    return { ok: true, appeal };
  }

  findAppeal(id) {
    return this.data.appeals.find((entry) => entry.id === Number(id)) ?? null;
  }

  findAppealByToken(token) {
    if (!token) return null;
    return this.data.appeals.find((entry) => entry.token === token) ?? null;
  }

  findAppealForCase(guildId, caseId) {
    return (
      this.data.appeals.find((entry) => entry.guildId === guildId && entry.caseId === Number(caseId)) ?? null
    );
  }

  /** Attach the person's own words to an appeal they opened from the DM link. */
  setAppealMessage(id, message) {
    const appeal = this.findAppeal(id);
    if (!appeal) return null;
    appeal.message = message;
    appeal.sentAt = Date.now();
    this.touch('appeals');
    return appeal;
  }

  pendingAppeals(guildId, { limit = 50 } = {}) {
    return this.data.appeals
      .filter((entry) => entry.guildId === guildId && entry.status === 'pending')
      .slice(-limit)
      .reverse();
  }

  listAppeals(guildId, { status = null, limit = 50 } = {}) {
    return this.data.appeals
      .filter((entry) => entry.guildId === guildId && (!status || entry.status === status))
      .slice(-limit)
      .reverse();
  }

  resolveAppeal(id, { decision, by, byTag = null, note = null }) {
    const appeal = this.findAppeal(id);
    if (!appeal) return null;
    if (appeal.status !== 'pending') return appeal;
    appeal.status = decision === 'approve' ? 'approved' : 'denied';
    appeal.reviewedBy = by;
    appeal.reviewedByTag = byTag;
    appeal.reviewedAt = Date.now();
    appeal.reviewNote = note;
    this.touch('appeals');
    return appeal;
  }

  // ---------------------------------------------------- shared avatar hashes

  /**
   * Record that an account carried this avatar, and report how many *other*
   * accounts in this guild have carried the same one.
   *
   * Only a hash is stored, never the image. The TTL keeps this small: an old
   * picture is not evidence of a current ring, and a long history would make
   * every passing avatar look "shared".
   */
  noteAvatar(guildId, userId, avatarHash, now = Date.now(), ttlDays = 30) {
    if (!avatarHash) return { others: 0 };
    const cutoff = now - ttlDays * 86_400_000;
    // Prune while we are here; this is the only writer.
    this.data.avatars = this.data.avatars.filter((entry) => entry.seenAt >= cutoff);

    const others = this.data.avatars.filter(
      (entry) => entry.guildId === guildId && entry.hash === avatarHash && entry.userId !== userId,
    ).length;

    const own = this.data.avatars.find(
      (entry) => entry.guildId === guildId && entry.userId === userId && entry.hash === avatarHash,
    );
    if (own) {
      own.seenAt = now;
    } else {
      this.data.avatars.push({ guildId, userId, hash: avatarHash, seenAt: now });
    }
    this.touch('avatars');
    return { others };
  }

  countSharedAvatar(guildId, avatarHash, exceptUserId = null, now = Date.now(), ttlDays = 30) {
    if (!avatarHash) return 0;
    const cutoff = now - ttlDays * 86_400_000;
    return this.data.avatars.filter(
      (entry) =>
        entry.guildId === guildId &&
        entry.hash === avatarHash &&
        entry.userId !== exceptUserId &&
        entry.seenAt >= cutoff,
    ).length;
  }
}
