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
import { drawWheel, newSeed } from './wheel.js';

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
    if (task.kind === 'timedMessage' && !config.timedMessages?.enabled) continue;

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

  // A repeating timed message carries its own text, and may have a title.
  if (task.kind === 'timedMessage') {
    const embed = new EmbedBuilder()
      .setColor(COLORS.prism)
      .setDescription(String(payload.text ?? '').slice(0, 4000));
    if (payload.title) embed.setTitle(String(payload.title).slice(0, 256));
    return safeSend(channel, { embeds: [embed], allowedMentions: { parse: [] } });
  }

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
function giveawayMessage(giveaway, { ended = false, winnerIds = [], wheel = null } = {}) {
  const endsUnix = Math.floor(giveaway.endsAt / 1000);
  const entryCount = giveaway.entries.length;

  // Three states, and the wording differs in each because the person reading it
  // is entitled to know whether the result exists yet.
  const drawnHidden = wheel && wheel.state === 'drawn';
  const revealed = wheel && wheel.state === 'revealed';

  const revealedWinners = revealed
    ? Array.isArray(wheel.winnerIds) && wheel.winnerIds.length
      ? wheel.winnerIds
      : wheel.winnerId
        ? [wheel.winnerId]
        : []
    : [];

  const description = ended
    ? drawnHidden
      ? `The wheel was drawn over ${entryCount} ${entryCount === 1 ? 'entry' : 'entries'}.\n` +
        'The host has not announced the result yet.'
      : revealed && revealedWinners.length
        ? `${revealedWinners.length === 1 ? 'Winner' : 'Winners'}: ` +
          revealedWinners.map((id) => `<@${id}>`).join(', ')
        : winnerIds.length
          ? `Winner(s): ${winnerIds.map((id) => `<@${id}>`).join(', ')}`
          : 'No valid entries, so there is no winner.'
    : [
        `Press **Enter** for a chance to win **${giveaway.prize}**.`,
        '',
        `Ends <t:${endsUnix}:R> · ${entryCount} ${entryCount === 1 ? 'entry' : 'entries'}`,
        giveaway.requiredRoleId ? `Requires <@&${giveaway.requiredRoleId}>.` : null,
      ]
        .filter(Boolean)
        .join('\n');

  const embed = new EmbedBuilder()
    .setColor(revealed ? COLORS.prism : ended ? COLORS.bad : COLORS.gold)
    .setTitle(
      revealed
        ? `Winner drawn: ${giveaway.prize}`
        : ended
          ? `Giveaway ended: ${giveaway.prize}`
          : `Giveaway: ${giveaway.prize}`,
    )
    .setDescription(description)
    .setFooter({ text: `Hosted by ${giveaway.hostId}` });

  const components = [
    new ButtonBuilder()
      .setCustomId(`prism:giveaway:enter:${giveaway.id}`)
      .setLabel(ended ? 'Closed' : 'Enter')
      .setEmoji('🎉')
      .setStyle(ended ? ButtonStyle.Secondary : ButtonStyle.Primary)
      .setDisabled(ended),
  ];

  // The host decides. Two buttons rather than one, because "spin" and "announce"
  // are separate decisions and only the host should be able to make either.
  if (ended && drawnHidden) {
    components.push(
      new ButtonBuilder()
        .setCustomId(`prism:giveaway:reveal:${giveaway.id}`)
        .setLabel('Reveal winner')
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId(`prism:giveaway:keep-hidden:${giveaway.id}`)
        .setLabel('Keep it hidden')
        .setStyle(ButtonStyle.Secondary),
    );
  }

  return { embeds: [embed], components: [new ActionRowBuilder().addComponents(...components)] };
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

  /**
 * Announce or hide a wheel from anywhere that is not a button.
 *
 * The Discord buttons and the dashboard route both land here, so the message the
 * server sees cannot differ depending on which one was used.
 */
export async function publishWheelDecision(client, giveaway) {
  if (!giveaway?.wheel) return false;
  const guild = client.guilds.cache.get(giveaway.guildId);
  const channel = guild?.channels?.cache?.get(giveaway.channelId) ?? null;
  if (!channel) return false;

  const message = giveaway.messageId
    ? await channel.messages.fetch(giveaway.messageId).catch(() => null)
    : null;

  const payload = giveawayMessage(giveaway, {
    ended: true,
    winnerIds: giveaway.winnerIds ?? [],
    wheel: giveaway.wheel,
  });

  if (message) await message.edit(payload).catch(() => {});
  else await safeSend(channel, payload);

  if (giveaway.wheel.state === 'revealed') {
    const winners =
      Array.isArray(giveaway.wheel.winnerIds) && giveaway.wheel.winnerIds.length
        ? giveaway.wheel.winnerIds
        : giveaway.wheel.winnerId
          ? [giveaway.wheel.winnerId]
          : [];
    if (winners.length) {
      await safeSend(channel, {
        content: `Congratulations ${winners.map((id) => `<@${id}>`).join(', ')}! You won **${giveaway.prize}**.`,
        allowedMentions: { users: winners },
      });
    }
  }

  return true;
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

/**
 * The host decides whether the server is told who won.
 *
 * Both outcomes are final. A revealed draw cannot be un-revealed into a secret
 * one, and a hidden one cannot be revealed later by someone else, because the
 * whole promise to the host is "you control this, once".
 *
 * Returns an error string rather than replying itself, so the caller owns the
 * interaction lifecycle.
 */
export async function decideWheel(client, interaction, decision) {
  const id = Number(interaction.customId.split(':').at(-1));
  const giveaway = client.store.findGiveaway(id);
  if (!giveaway) return { error: 'That giveaway no longer exists.' };

  if (interaction.user.id !== giveaway.hostId) {
    return { error: 'Only the person who started this giveaway can do that.' };
  }
  if (!giveaway.wheel || giveaway.wheel.state !== 'drawn') {
    return { error: 'This draw has already been decided.' };
  }

  const now = Date.now();
  const revealed = decision === 'reveal';

  const wheel = {
    ...giveaway.wheel,
    state: revealed ? 'revealed' : 'hidden',
    drawnBy: interaction.user.id,
    decidedAt: now,
    revealedAt: revealed ? now : null,
  };

  client.store.updateGiveaway(id, { wheel });

  const saved = client.store.findGiveaway(id);
  await publishWheelDecision(client, saved);

  if (!revealed) {
    const guild = client.guilds.cache.get(giveaway.guildId);
    const channel = guild?.channels?.cache?.get(giveaway.channelId) ?? null;
    if (channel) {
      await safeSend(channel, {
        content: 'The host chose not to announce the result of this wheel. The draw is still on record.',
        allowedMentions: { parse: [] },
      });
    }
  }

  client.store.addAudit({
    guildId: giveaway.guildId,
    actorId: interaction.user.id,
    actorTag: interaction.user.tag ?? null,
    action: revealed ? 'giveaway-reveal' : 'giveaway-hide',
    detail: `Wheel for giveaway #${id} (${giveaway.prize}) — ${revealed ? 'announced' : 'kept hidden'}`,
  });

  return { revealed, giveaway: saved };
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

    // One spin, one seed, stored before anything is posted. The result is kept
    // hidden: the host decides whether the server is told, and the draw must
    // survive a restart between "spun" and "announced" so a second winner is
    // never drawn.
    const seed = newSeed();
    const draw = drawWheel(pool, seed, giveaway.winners ?? 1);
    const winnerIds = draw.winnerIds;

    const wheel = pool.length
      ? {
          state: 'drawn',
          seed,
          winnerId: draw.winnerId,
          winnerIds: draw.winnerIds,
          winnerIndex: draw.winnerIndex,
          winnerIndices: draw.winnerIndices,
          pooled: draw.pooled,
          drawnAt: now,
          drawnBy: null, // filled in when the host presses Spin / Reveal
          revealedAt: null,
        }
      : null;

    client.store.updateGiveaway(giveaway.id, {
      status: 'ended',
      endedAt: now,
      winnerIds,
      wheel,
    });

    // Re-read so the message is rendered from what was actually saved.
    const saved = client.store.findGiveaway(giveaway.id) ?? giveaway;
    const channel = guild.channels.cache.get(saved.channelId);
    if (channel) {
      const message = saved.messageId
        ? await channel.messages.fetch(saved.messageId).catch(() => null)
        : null;
      const payload = giveawayMessage(saved, { ended: true, winnerIds, wheel });

      if (message) await message.edit(payload).catch(() => {});
      else await safeSend(channel, payload);

      // The host is pinged once, privately in the channel, because the decision
      // is theirs and nobody else can press the button.
      if (wheel) {
        await safeSend(channel, {
          content:
            `<@${saved.hostId}> the wheel is drawn. Nobody can see the result yet — ` +
            'press **Reveal winner** to announce it, or **Keep it hidden** to leave it unannounced.',
          allowedMentions: { users: [saved.hostId] },
        });
      } else {
        await safeSend(channel, {
          content: `**${saved.prize}** ended with no entries, so there is no winner.`,
          allowedMentions: { parse: [] },
        });
      }
    }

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
  let lastBirthdayCheck = 0;
  let lastCounterRefresh = 0;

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

      // Temporary text channels have their own expiry, stored as a task.
      const { sweepTempChannels, runBirthdays, refreshCounters } = await import('./utilities.js');
      await sweepTempChannels(client);

      // The weekly XP reset. Cheap to call every tick: it only does work when a
      // stored `nextResetAt` has passed, and that timestamp is the schedule.
      const { runWeeklyResets } = await import('./levels.js');
      await runWeeklyResets(client);

      // Birthdays are a once-a-day job, so it runs at most every ten minutes and
      // the store records the date it last posted for.
      if (Date.now() - lastBirthdayCheck > 10 * 60_000) {
        lastBirthdayCheck = Date.now();
        await runBirthdays(client);
      }

      // Counters are rate-limited by Discord, so a slow cadence is deliberate.
      if (Date.now() - lastCounterRefresh > 10 * 60_000) {
        lastCounterRefresh = Date.now();
        for (const guild of client.guilds.cache.values()) {
          const config = client.store.getGuild(guild.id);
          if (!licenseState(config).active) continue;
          await refreshCounters(client, guild, config).catch(() => {});
        }
      }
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
