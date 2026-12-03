/**
 * Scheduled tasks and giveaways.
 *
 * Both are the same shape of problem: something must happen at a future time,
 * and a bot restart must not lose it. So both live in the store, and the worker
 * below re-reads the store on every tick. No timers hold state that matters.
 *
 * Tasks   - one-off or repeating announcements ("post this at 9am").
 * Giveaways - a message with a button; entries are stored so a restart keeps
 *             everyone who entered, and the draw happens once endsAt passes.
 */
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, PermissionFlagsBits } from 'discord.js';
import { licenseState } from '../licensing.js';
import { error as logError } from '../util/log.js';

const COLORS = { prism: 0x2fe06b, gold: 0xf5c542, bad: 0xff6b6b };
const TICK_MS = 15_000;

/** Longest a single task may be pushed out, so a bad row cannot hang forever. */
const MAX_TASK_AGE_MS = 400 * 24 * 3_600_000;

const safeSend = async (channel, payload) => {
  if (!channel?.isTextBased?.()) return null;
  return channel.send(payload).catch((err) => {
    logError('Scheduled send failed', err.message);
    return null;
  });
};

// ------------------------------------------------------------------- tasks

/**
 * Run every task whose time has come. Repeating tasks are rescheduled by
 * advancing runAt rather than by starting a new timer, so the row stays the one
 * source of truth.
 */
export async function runDueTasks(client, now = Date.now()) {
  const due = client.store.dueTasks(now);
  let ran = 0;

  for (const task of due) {
    const guild = client.guilds.cache.get(task.guildId);
    if (!guild) {
      // The bot is no longer in that server: drop the task rather than retry.
      client.store.updateTask(task.id, { status: 'cancelled', lastError: 'Bot is not in the server' });
      continue;
    }

    const config = client.store.getGuild(task.guildId);
    if (!licenseState(config).active) {
      client.store.updateTask(task.id, { status: 'cancelled', lastError: 'Server is inactive' });
      continue;
    }

    // The dashboard switch is the owner's "off", so a queued post waits rather
    // than disappearing: it runs as soon as the switch is back on.
    if (task.kind === 'announcement' && !config.automations?.scheduled?.enabled) continue;

    const channel = guild.channels.cache.get(task.channelId);

    let failure = null;
    if (!channel) failure = 'Channel no longer exists';
    else if (!channel.permissionsFor?.(guild.members.me)?.has(PermissionFlagsBits.SendMessages)) {
      failure = 'No permission to post in that channel';
    } else {
      const sent = await deliverTask(client, task, channel);
      if (!sent) failure = 'Discord rejected the message';
    }

    if (failure) {
      client.store.updateTask(task.id, {
        status: task.repeats ? 'pending' : 'failed',
        lastRunAt: Date.now(),
        lastError: failure,
        // A repeating task that failed is retried next cycle, not immediately.
        ...(task.repeats ? { runAt: now + task.repeats } : {}),
      });
      if (task.repeats) continue;
      logError(`Scheduled task ${task.id} failed`, failure);
      continue;
    }

    ran += 1;
    if (task.repeats && task.repeats > 0) {
      let next = task.runAt + task.repeats;
      // Catch up if the bot was off past several intervals, without looping.
      while (next <= now) next += task.repeats;
      client.store.updateTask(task.id, { runAt: next, lastRunAt: Date.now(), lastError: null });
    } else {
      client.store.updateTask(task.id, { status: 'done', lastRunAt: Date.now(), lastError: null });
    }
  }

  return ran;
}

/** Send whatever a task describes. Returns the message, or null on failure. */
async function deliverTask(client, task, channel) {
  const payload = task.payload ?? {};

  const embed = new EmbedBuilder()
    .setColor(COLORS.prism)
    .setDescription(String(payload.text ?? '').slice(0, 4000))
    .setTimestamp();

  if (payload.title) embed.setTitle(String(payload.title).slice(0, 256));

  return safeSend(channel, {
    ...(payload.text ? { content: null } : {}),
    embeds: [embed],
    allowedMentions: { parse: [] },
  });
}

// --------------------------------------------------------------- giveaways

/** Build the embed and button for a giveaway message. */
function giveawayMessage(giveaway, { ended = false, winnerIds = [] } = {}) {
  const endsUnix = Math.floor(giveaway.endsAt / 1000);
  const entryCount = giveaway.entries.length;

  const embed = new EmbedBuilder()
    .setColor(ended ? COLORS.bad : COLORS.gold)
    .setTitle(ended ? `Giveaway ended: ${giveaway.prize}` : `Giveaway: ${giveaway.prize}`)
    .setDescription(
      ended
        ? winnerIds.length
          ? `Winner(s): ${winnerIds.map((id) => `<@${id}>`).join(', ')}`
          : 'No valid entries, so there is no winner.'
        : [
            `Press **Enter** for a chance to win **${giveaway.prize}**.`,
            '',
            `Ends <t:${endsUnix}:R> · ${entryCount} ${entryCount === 1 ? 'entry' : 'entries'}`,
            giveaway.requiredRoleId ? `Requires <@&${giveaway.requiredRoleId}>.` : null,
          ]
            .filter(Boolean)
            .join('\n'),
    )
    .setFooter({ text: `Hosted by ${giveaway.hostId}` });

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`prism:giveaway:enter:${giveaway.id}`)
      .setLabel(ended ? 'Closed' : 'Enter')
      .setEmoji('🎉')
      .setStyle(ended ? ButtonStyle.Secondary : ButtonStyle.Primary)
      .setDisabled(ended),
  );

  return { embeds: [embed], components: [row] };
}

/** Create a giveaway: post the message, then store the row with its message id. */
export async function createGiveaway(client, guild, channel, { prize, minutes, winners = 1, hostId, requiredRoleId = null }) {
  const endsAt = Date.now() + minutes * 60_000;

  const placeholder = {
    id: 0,
    prize,
    endsAt,
    entries: [],
    hostId,
    requiredRoleId,
  };

  const message = await channel.send(giveawayMessage(placeholder)).catch((err) => {
    logError('Giveaway post failed', err.message);
    return null;
  });
  if (!message) return { error: 'I could not post the giveaway in that channel.' };

  const giveaway = client.store.addGiveaway({
    guildId: guild.id,
    channelId: channel.id,
    messageId: message.id,
    prize,
    endsAt,
    winners,
    hostId,
    requiredRoleId,
  });

  // Re-render with the real id so the button carries the right customId.
  await message.edit(giveawayMessage(giveaway)).catch(() => {});

  return { giveaway, message };
}

/** Add one entrant, with the checks a paid bot needs to not annoy people. */
export async function enterGiveaway(client, interaction) {
  const giveawayId = Number(interaction.customId.split(':').at(-1));
  const giveaway = client.store.findGiveaway(giveawayId);

  if (!giveaway) return { error: 'That giveaway no longer exists.' };
  if (giveaway.status !== 'running') return { error: 'That giveaway has already ended.' };
  if (giveaway.endsAt <= Date.now()) return { error: 'That giveaway has just ended.' };

  if (giveaway.requiredRoleId && !interaction.member?.roles?.cache?.has(giveaway.requiredRoleId)) {
    return { error: `You need <@&${giveaway.requiredRoleId}> to enter.` };
  }

  const result = client.store.enterGiveaway(giveawayId, interaction.user.id);
  if (!result.ok && result.reason === 'already') {
    return { error: 'You are already entered. Good luck!', already: true };
  }
  if (!result.ok) return { error: 'That giveaway has closed.' };

  return { giveaway: result.entry, count: result.entry.entries.length };
}

/** Draw winners for every giveaway whose time is up, exactly once. */
export async function runDueGiveaways(client, now = Date.now()) {
  const due = client.store.dueGiveaways(now);
  let ended = 0;

  for (const giveaway of due) {
    const guild = client.guilds.cache.get(giveaway.guildId);
    if (!guild) {
      client.store.updateGiveaway(giveaway.id, { status: 'cancelled', endedAt: now });
      continue;
    }

    // Claim it before any await, so a slow draw cannot run twice.
    client.store.updateGiveaway(giveaway.id, { status: 'drawing' });

    const pool = [...giveaway.entries];
    const winnerIds = [];
    const wanted = Math.max(1, Math.min(giveaway.winners ?? 1, pool.length));

    for (let i = 0; i < wanted; i += 1) {
      const index = Math.floor(Math.random() * pool.length);
      const [picked] = pool.splice(index, 1);
      if (picked) winnerIds.push(picked);
    }

    const channel = guild.channels.cache.get(giveaway.channelId);
    if (channel) {
      const message = giveaway.messageId
        ? await channel.messages.fetch(giveaway.messageId).catch(() => null)
        : null;

      if (message) {
        await message.edit(giveawayMessage(giveaway, { ended: true, winnerIds })).catch(() => {});
      } else {
        await safeSend(channel, giveawayMessage(giveaway, { ended: true, winnerIds }));
      }

      if (winnerIds.length) {
        await safeSend(channel, {
          content: `Congratulations ${winnerIds.map((id) => `<@${id}>`).join(', ')}! You won **${giveaway.prize}**.`,
          allowedMentions: { users: winnerIds },
        });
      }
    }

    client.store.updateGiveaway(giveaway.id, {
      status: 'ended',
      endedAt: now,
      winnerIds,
    });

    ended += 1;
  }

  return ended;
}

// ------------------------------------------------------------------ worker

/**
 * One timer for both families. Re-reads the store each tick, so a dashboard
 * change or a restart needs no re-registration.
 */
export function startScheduler(client) {
  let running = false;

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await runDueTasks(client);
      await runDueGiveaways(client);
      // Clean up temporary voice channels left behind, including any orphaned
      // while the bot was offline.
      const { sweepTempVoices } = await import('../automation/message.js');
      await sweepTempVoices(client);
    } catch (err) {
      logError('Scheduler tick failed', err.message);
    } finally {
      running = false;
    }
  };

  // A first pass shortly after boot picks up anything that came due while the
  // bot was offline.
  setTimeout(tick, 5_000).unref?.();
  const timer = setInterval(tick, TICK_MS);
  timer.unref?.();

  return () => clearInterval(timer);
}
