import { buildContext } from './detection/normalize.js';

/**
 * Lightweight in-memory raid tracker.
 *
 * Two signals:
 *  - per-user burst rate (flooding)
 *  - the same normalised content appearing from several distinct accounts
 *    (copy-paste raid)
 */
export class RaidTracker {
  constructor(options = {}) {
    this.windowMs = options.windowMs ?? 10_000;
    this.floodCount = options.floodCount ?? 8;
    this.duplicateWindowMs = options.duplicateWindowMs ?? 60_000;
    this.duplicateUsers = options.duplicateUsers ?? 3;
    this.users = new Map();
    this.content = new Map();
    this.timer = setInterval(() => this.prune(), 30_000);
    this.timer.unref?.();
  }

  keyFor(message) {
    const normalized = buildContext(message.content).compact;
    if (normalized.length >= 12) return `t:${normalized}`;
    const attachments = [...(message.attachments?.values?.() ?? [])];
    if (attachments.length) {
      const urls = attachments.map((file) => file.url ?? file.name).sort().join('|');
      return `a:${urls}`;
    }
    return null;
  }

  record(message) {
    const now = Date.now();
    const userKey = `${message.guildId}:${message.author.id}`;

    const recent = (this.users.get(userKey) ?? []).filter((time) => now - time < this.windowMs);
    recent.push(now);
    this.users.set(userKey, recent);

    let duplicateUsers = 0;
    const key = this.keyFor(message);
    if (key) {
      const seen = this.content.get(key) ?? new Map();
      seen.set(message.author.id, now);
      this.content.set(key, seen);
      duplicateUsers = [...seen.values()].filter((time) => now - time < this.duplicateWindowMs).length;
    }

    return { userCount: recent.length, duplicateUsers, key };
  }

  prune() {
    const now = Date.now();
    for (const [key, times] of this.users) {
      const kept = times.filter((time) => now - time < this.windowMs);
      if (kept.length) this.users.set(key, kept);
      else this.users.delete(key);
    }
    for (const [key, seen] of this.content) {
      for (const [userId, time] of seen) {
        if (now - time >= this.duplicateWindowMs) seen.delete(userId);
      }
      if (!seen.size) this.content.delete(key);
    }
  }

  stop() {
    clearInterval(this.timer);
  }
}
