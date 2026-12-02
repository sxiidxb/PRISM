/**
 * Server activation.
 *
 * A guild is usable when `license.status === 'active'` and the licence has not
 * expired. Nothing here trusts a browser value: the dashboard and the bot call
 * these helpers with a guild config they resolved themselves.
 */

export const LICENSE_PRESETS = { trial: 7, month: 30, year: 365 };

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

export function redeemKey(store, guildId, rawKey, { actorId, actorTag = null }) {
  const entry = store.findLicenseKey(rawKey);
  if (!entry) return { ok: false, message: 'That licence key does not exist.' };
  if (entry.redeemedAt) return { ok: false, message: 'That licence key has already been used.' };

  store.markLicenseKeyRedeemed(entry.key, { guildId, userId: actorId });
  const result = activateGuild(store, guildId, {
    actorId,
    actorTag,
    source: 'license-key',
    days: entry.days,
    note: `key ${entry.key}`,
  });

  store.addAudit({
    guildId,
    actorId,
    actorTag,
    action: 'redeem-key',
    detail: `${entry.key} · ${entry.days} days`,
  });

  return { ok: true, message: `Activated for ${entry.days} days.`, license: result.license };
}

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

/** Owner lock: the only Discord ID allowed into /admin and owner commands. */
export function isOwner(userId, ownerId) {
  return Boolean(userId && ownerId && String(userId) === String(ownerId));
}
