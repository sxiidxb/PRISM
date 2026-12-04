/**
 * Custom commands: `!rules`, `?price`, `/help`-style shortcuts a server writes
 * for itself.
 *
 * MEE6's version of this is a text trigger with a canned reply, and that is
 * exactly the right scope: it is a saved paste, not a script. PRISM keeps that
 * shape and adds the two things that make it safe to hand to a whole staff team:
 *
 *   - **cooldowns per command**, so a trigger in #general cannot flood a channel
 *     when ten people type it at once;
 *   - **role and channel scoping**, because "!panel" that only staff can run is a
 *     different feature from one anyone can spam.
 *
 * A custom command deliberately cannot run a slash command or touch a member. It
 * is text in, text out: that is the whole safety argument, because a user-writable
 * store that can execute things is a remote-control tool for whoever edits the
 * dashboard session.
 */

/** The prefix people expect for this kind of thing. Configurable per server. */
export const DEFAULT_PREFIX = '!';

/**
 * Does this message invoke a custom command?
 *
 * Returns the matched command and the text after it, or null. Matching is
 * case-insensitive and the command has to end at a word boundary, so `!rule`
 * does not fire on `!rules`.
 *
 * A plain `!` prefix rather than a slash command is the point: custom commands are
 * meant to be quick to type and to work without an interaction round-trip.
 */
export function matchCustomCommand(content, commands, prefix = DEFAULT_PREFIX) {
  const text = String(content ?? '');
  if (!prefix || !text.startsWith(prefix)) return null;

  const body = text.slice(prefix.length);
  const match = /^([a-zA-Z0-9_-]{1,32})(?:\s+([\s\S]*))?$/.exec(body);
  if (!match) return null;

  const name = match[1].toLowerCase();
  const args = (match[2] ?? '').trim();
  const entry = (Array.isArray(commands) ? commands : []).find(
    (command) => String(command?.name ?? '').toLowerCase() === name,
  );
  if (!entry) return null;

  return { command: entry, args };
}

/**
 * Whether this member may run the command, and whether the channel is allowed.
 *
 * Empty lists mean "anyone" and "anywhere": a command with no restriction is the
 * common case, and requiring people to tick every channel would make the feature
 * tedious enough that nobody uses it.
 */
export function customCommandAllowed({ command, member, channelId, memberRoles = [] }) {
  const roles = command?.roleIds ?? [];
  if (roles.length) {
    const has = roles.some((roleId) => memberRoles.includes(roleId));
    if (!has) return { allowed: false, reason: 'role' };
  }

  const channels = command?.channelIds ?? [];
  if (channels.length && !channels.includes(channelId)) {
    return { allowed: false, reason: 'channel' };
  }

  return { allowed: true, reason: null };
}

/** Fill in the placeholders a custom command can use. */
export function renderCustomCommand(template, { user, guild, channel, args }) {
  return String(template ?? '')
    .replaceAll('{user}', user ? `<@${user.id}>` : '')
    .replaceAll('{name}', user?.username ?? '')
    .replaceAll('{server}', guild?.name ?? '')
    .replaceAll('{count}', guild?.memberCount ? String(guild.memberCount) : '')
    .replaceAll('{channel}', channel ? `<#${channel.id}>` : '')
    .replaceAll('{args}', args ?? '');
}

/**
 * Runs one message against the server's custom commands.
 *
 * The cooldown is keyed by command **and** channel, not by user. A per-user
 * cooldown would let ten people fire a fifty-message reply ten times over; the
 * thing being protected is the channel, not the person.
 *
 * Returns a small report so the caller can log or ignore it.
 */
export async function runCustomCommand(message, config, { now = Date.now(), cooldowns = new Map() } = {}) {
  if (message.author?.bot) return { ran: false };
  if (!config?.modules?.spark) return { ran: false };
  if (!config?.customCommands?.length) return { ran: false };

  // A command is opt-in per server; the module switch alone is not consent.
  if (config.customCommandsEnabled === false) return { ran: false };

  const prefix = config.customCommandPrefix || DEFAULT_PREFIX;
  const matched = matchCustomCommand(message.content, config.customCommands, prefix);
  if (!matched) return { ran: false };

  const { command, args } = matched;
  const memberRoles = [...(message.member?.roles?.cache?.keys?.() ?? [])];
  const verdict = customCommandAllowed({ command, member: message.member, channelId: message.channelId, memberRoles });
  if (!verdict.allowed) {
    // A silent refusal is deliberate: replying "you cannot use that" turns a
    // forgotten permission into an argument in the channel. The command simply
    // did not run, which is also what a typo looks like.
    return { ran: false, blocked: verdict.reason, name: command.name };
  }

  const key = `${message.guildId}:${message.channelId}:${command.name}`;
  const cooldownMs = Math.max(0, Number(command.cooldownSeconds ?? 5)) * 1000;
  // `-Infinity` rather than 0 for "never fired": comparing against a real clock
  // it makes no difference, but a zero default means the first use is always
  // treated as freshly cooled, which is wrong and quietly hides the first reply.
  const last = cooldowns.has(key) ? cooldowns.get(key) : -Infinity;
  if (cooldownMs && now - last < cooldownMs) {
    return { ran: false, cooled: true, name: command.name };
  }
  cooldowns.set(key, now);

  const content = renderCustomCommand(command.response, {
    user: message.author,
    guild: message.guild,
    channel: message.channel,
    args,
  });

  if (command.react) {
    await message.react(command.react).catch(() => {});
  }

  if (content.trim()) {
    await message
      .reply({
        content: content.slice(0, 2000),
        allowedMentions: { repliedUser: false, parse: [] },
      })
      .catch(() => {});
  }

  return { ran: true, name: command.name };
}
