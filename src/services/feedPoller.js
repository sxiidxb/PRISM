/**
 * Background jobs.
 *
 * One timer per job family, not one per guild, so a bot in two hundred servers
 * still holds a handful of timers. Every job re-reads the config each tick, so a
 * dashboard change takes effect without a restart.
 */
import { isGuildActive } from '../licensing.js';
import { pollGuildFeed } from './websiteFeed.js';
import { error as logError } from '../util/log.js';

const FEED_INTERVAL_MS = 5 * 60_000;
const PURGE_INTERVAL_MS = 60 * 60_000;

/** Poll every server's website feed. Conditional requests keep quiet feeds cheap. */
export function startFeedPoller(client) {
  let running = false;

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      for (const guild of client.guilds.cache.values()) {
        if (!isGuildActive(client.store, guild.id)) continue;
        const config = client.store.getGuild(guild.id);
        if (!config.websiteFeed?.enabled || !config.websiteFeed.url) continue;

        const result = await pollGuildFeed(client, guild, config).catch((err) => ({ error: err.message }));
        if (result?.posted) {
          // Nothing noisy: the dashboard shows the count.
          config.websiteFeed.lastPosted = result.posted;
        }
      }
    } catch (err) {
      logError('Feed poll failed', err.message);
    } finally {
      running = false;
    }
  };

  const timer = setInterval(tick, FEED_INTERVAL_MS);
  timer.unref?.();
  setTimeout(tick, 20_000).unref?.();
  return () => clearInterval(timer);
}

/** Hourly auto-purge for channels a manager opted in. */
export function startPurgeWorker(client) {
  const tick = async () => {
    for (const guild of client.guilds.cache.values()) {
      if (!isGuildActive(client.store, guild.id)) continue;
      const config = client.store.getGuild(guild.id);
      if (!config.automations?.autoPurge?.enabled) continue;

      const { runAutoPurge } = await import('../automation/message.js');
      await runAutoPurge(client, guild, config).catch((err) =>
        logError('Auto-purge failed', err.message),
      );
    }
  };

  const timer = setInterval(tick, PURGE_INTERVAL_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}

