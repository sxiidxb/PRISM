/**
 * Server activation.
 *
 * Activation is deliberately one-sided: a server manager can only *ask*, and
 * the PRISM owner grants it. Nothing here trusts a browser value: the dashboard
 * and the bot call these helpers with a guild config they resolved themselves.
 */

export function licenseState(config, now = Date.now()) {
  const license = config?.license ?? {};
  if (license.status !== 'active') {
    return { active: false, status: 'inactive', expiresAt: license.expiresAt ?? null, expired: false };
  }
  if (license.expiresAt && license.expiresAt <= now) {
    return { active: false, status: 'expired', expiresAt: license.expiresAt, expired: true };
  }
  return { active: true, status: 'active', expiresAt: license.expiresAt ?? null, expired: false };
}

export function isLicensed(config) {
  return licenseState(config).active;
}

/**
 * Single check used by every event handler. A server the owner has not switched
 * on is completely inert: no scanning, no XP, no welcome, no logs, no storage.
 */
export function isGuildActive(store, guildId) {
  if (!guildId) return false;
  return licenseState(store.getGuild(guildId)).active;
}

export function activateGuild(store, guildId, { actorId, actorTag = null, source = 'manual', days = 30, note = null }) {
  const config = store.getGuild(guildId);
  const expiresAt = days ? Date.now() + days * 86_400_000 : null;

  config.license = {
    status: 'active',
    expiresAt,
    activatedAt: Date.now(),
    activatedBy: actorId,
    source,
    note,
  };
  store.touchGuild(guildId);
  store.addAudit({
    guildId,
    actorId,
    actorTag,
    action: 'activate',
    detail: `${days ? `${days} days` : 'lifetime'} · ${source}${note ? ` · ${note}` : ''}`,
  });

  return { license: config.license, expiresAt };
}

export function deactivateGuild(store, guildId, { actorId, actorTag = null, reason = 'manual' }) {
  const config = store.getGuild(guildId);
  const previous = config.license;
  config.license = { ...previous, status: 'inactive' };
  store.touchGuild(guildId);
  store.addAudit({ guildId, actorId, actorTag, action: 'deactivate', detail: reason });
  return config.license;
}

export function extendGuild(store, guildId, days, { actorId, actorTag = null }) {
  const config = store.getGuild(guildId);
  const now = Date.now();
  const base = config.license?.expiresAt && config.license.expiresAt > now ? config.license.expiresAt : now;
  const expiresAt = base + days * 86_400_000;

  config.license = {
    ...config.license,
    status: 'active',
    expiresAt,
    activatedAt: config.license?.activatedAt ?? now,
    activatedBy: config.license?.activatedBy ?? actorId,
    source: config.license?.source ?? 'extension',
  };
  store.touchGuild(guildId);
  store.addAudit({ guildId, actorId, actorTag, action: 'extend', detail: `+${days} days` });
  return config.license;
}

/**
 * A manager asks for the server to be switched on. Only the owner can resolve
 * this; there is no path from here to an active licence.
 */
export function requestActivation(store, guildId, { userId, userTag, note = '' }) {
  const entry = store.addRequest({ guildId, userId, userTag, note });
  store.addAudit({
    guildId,
    actorId: userId,
    actorTag: userTag,
    action: 'request-activation',
    detail: note || 'no note',
  });
  return entry;
}

export function pendingRequestFor(store, guildId) {
  return store.listRequests({ status: 'pending', limit: 500 }).find((entry) => entry.guildId === guildId) ?? null;
}

/** Owner lock: the only Discord ID allowed into /admin and owner commands. */
export function isOwner(userId, ownerId) {
  return Boolean(userId && ownerId && String(userId) === String(ownerId));
}

/**
 * True when the person who added the bot also runs it.
 *
 * Adding your own bot to your own server should not land you on an activation
 * form asking you to approve yourself. This is deliberately narrow: it needs the
 * *guild owner* to be the configured bot owner, so a customer's server is still
 * gated. On a self-hosted copy the buyer sets their own id and their own server
 * switches on; on the hosted bot only the operator's servers do.
 */
export function ownerInstalledGuild(guildOwnerId, ownerId) {
  return isOwner(guildOwnerId, ownerId);
}
