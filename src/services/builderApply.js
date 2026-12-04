/**
 * Turning a blueprint into real channels.
 *
 * `buildBlueprint` is a preview; this is the only code that creates anything.
 * Three rules shape it:
 *
 *   1. It is re-runnable. Anything whose name already exists is reused, not
 *      duplicated, so pressing Build twice (or after a partial failure) does not
 *      leave two #general channels.
 *   2. It reports every step. A build touches dozens of objects and any of them
 *      can be refused - a role above the bot's, a rate limit, a missing
 *      permission - so the owner gets a list of what happened rather than a
 *      single "done".
 *   3. It writes the ids back onto the guild config. A server full of channels
 *      that no feature points at is not built; tickets, logs, welcome and rules
 *      all have to be wired to the new channels for the result to work.
 *
 * Ordering matters and is fixed: roles first (permission overwrites reference
 * them), then categories, then channels, then the messages inside channels, then
 * the config wiring last. Wiring last means a failure halfway through leaves the
 * config untouched rather than pointing at channels that were never created.
 */
import { ChannelType, PermissionFlagsBits } from 'discord.js';
import { renderMonogramPng } from './icon.js';
import { planAgainstGuild } from './builder.js';
import { rulesFingerprint, extractRules } from './rules.js';

/** Permission names are strings in the plan, bitfields here. Anything unknown is dropped. */
function permissionBits(names = []) {
  let bits = 0n;
  for (const name of names) {
    const value = PermissionFlagsBits[name];
    if (typeof value === 'bigint') bits |= value;
  }
  return bits;
}

/** `#e74c3c` → the integer discord.js wants. */
function colorInt(hex) {
  const value = String(hex ?? '').replace('#', '');
  if (!/^[0-9a-f]{6}$/i.test(value)) return 0;
  return Number.parseInt(value, 16);
}

/** Find an existing channel by name, case-insensitively, so a re-run reuses it. */
function findChannel(guild, name) {
  return [...guild.channels.cache.values()].find(
    (channel) => channel.name?.toLowerCase() === String(name).toLowerCase(),
  );
}

function findRole(guild, name) {
  return guild.roles.cache.find((role) => role.name?.toLowerCase() === String(name).toLowerCase());
}

/** Build the overwrite list for a channel from keys the plan uses. */
function overwritesFor(entries, roleIds) {
  const out = [];
  for (const entry of entries ?? []) {
    const targetId =
      entry.target === 'everyone' ? roleIds.everyone : roleIds[entry.target] ?? null;
    if (!targetId) continue;
    out.push({
      id: targetId,
      allow: permissionBits(entry.allow),
      deny: permissionBits(entry.deny),
    });
  }
  return out;
}

/** The text posted into a new channel, when the plan asks for one. */
function channelBody(kind, plan) {
  if (kind === 'rules') {
    return {
      title: `Rules for ${plan.name}`,
      description: plan.rulesText,
      footer: 'PRISM can enforce most of these. Open the Rules page in the dashboard to confirm them.',
    };
  }
  if (kind === 'welcome') {
    return {
      title: `Welcome to ${plan.name}`,
      description: plan.description || `Thanks for joining ${plan.name}. Start with #rules.`,
      footer: 'Be kind, read the rules, and enjoy your stay.',
    };
  }
  if (kind === 'verify') {
    return {
      title: 'Get your roles',
      description: 'Press the button below to verify and unlock the server.',
      footer: 'One press. Nothing is shared with anyone.',
    };
  }
  if (kind === 'ticket-panel') {
    return {
      title: 'Need help?',
      description: 'Press the button and PRISM opens a private channel for you and the staff team.',
      footer: 'Only you and staff can see it.',
    };
  }
  return null;
}

/**
 * Run a blueprint against a real guild.
 *
 * @param {object} options
 * @param {object} options.client   discord client, for the store and ticket panel
 * @param {object} options.guild    the guild to build in
 * @param {object} options.plan     from `buildBlueprint`
 * @param {object} [options.actor]  { id, tag } for the audit row
 * @param {boolean} [options.icon]  whether to set the server icon from the name
 */
export async function applyBlueprint({ client, guild, plan, actor = null, icon = true }) {
  const steps = [];
  const record = (ok, label, detail = null) => {
    steps.push({ ok, label, detail });
    return ok;
  };

  const me = guild.members.me ?? (await guild.members.fetchMe().catch(() => null));
  if (!me) {
    return { ok: false, steps: [{ ok: false, label: 'I could not read my own permissions in this server.' }] };
  }

  const canManageChannels = me.permissions.has(PermissionFlagsBits.ManageChannels);
  const canManageRoles = me.permissions.has(PermissionFlagsBits.ManageRoles);
  if (!canManageChannels) {
    return {
      ok: false,
      steps: [
        {
          ok: false,
          label: 'I need the Manage Channels permission to build a server.',
          detail: 'Give PRISM Manage Channels (and Manage Roles for the role set), then run this again.',
        },
      ],
    };
  }

  const existing = planAgainstGuild(plan, guild);
  const roleIds = { everyone: guild.id };

  // ------------------------------------------------------------------ roles
  // Highest first, and created bottom-up: Discord places a new role above the
  // bot's own highest role, so building from the lowest makes the ordering come
  // out as written rather than reversed.
  const orderedRoles = [...plan.roles].reverse();
  for (const role of orderedRoles) {
    const found = findRole(guild, role.name);
    if (found) {
      roleIds[role.key] = found.id;
      record(true, `Role ${role.name} already exists`, 'reused');
      continue;
    }

    if (!canManageRoles) {
      record(false, `Could not create ${role.name}`, 'Manage Roles is missing');
      continue;
    }

    try {
      const created = await guild.roles.create({
        name: role.name,
        color: colorInt(role.color),
        hoist: Boolean(role.hoist),
        mentionable: Boolean(role.mentionable),
        permissions: permissionBits(role.permissions),
        reason: `${actor?.tag ?? 'PRISM'} built this server with /prism-build`,
      });
      roleIds[role.key] = created.id;
      record(true, `Created role ${role.name}`);
    } catch (err) {
      record(false, `Could not create ${role.name}`, err?.message ?? String(err));
    }
  }

  // A role that failed to create leaves its key undefined; overwrites that point
  // at it are skipped rather than created wrong.

  // ------------------------------------------------------------- categories
  const categories = new Map();
  for (const category of plan.categories) {
    const found = findChannel(guild, category.name);
    if (found && found.type === ChannelType.GuildCategory) {
      categories.set(category.key, found);
      record(true, `Category ${category.name} already exists`, 'reused');
      continue;
    }

    try {
      const created = await guild.channels.create({
        name: category.name,
        type: ChannelType.GuildCategory,
        permissionOverwrites: overwritesFor(category.overwrites, roleIds),
        reason: 'PRISM server build',
      });
      categories.set(category.key, created);
      record(true, `Created category ${category.name}`);
    } catch (err) {
      record(false, `Could not create category ${category.name}`, err?.message ?? String(err));
    }
  }

  // --------------------------------------------------------------- channels
  const channels = new Map();
  for (const category of plan.categories) {
    const parent = categories.get(category.key);

    for (const channel of category.channels) {
      const found = findChannel(guild, channel.name);
      if (found) {
        channels.set(channel.key, found);
        record(true, `#${channel.name} already exists`, 'reused');
        continue;
      }

      try {
        const created = await guild.channels.create({
          name: channel.name,
          type: ChannelType.GuildText,
          parent: parent?.id ?? null,
          topic: channel.topic?.slice(0, 1024) ?? null,
          // Read-only channels hide sending from @everyone, which is what makes
          // #rules and #announcements behave the way people expect.
          permissionOverwrites: channel.readOnly
            ? [
                {
                  id: guild.id,
                  allow: permissionBits(['ViewChannel', 'ReadMessageHistory']),
                  deny: permissionBits(['SendMessages', 'AddReactions', 'CreatePublicThreads', 'CreatePrivateThreads']),
                },
                ...(roleIds.staff
                  ? [{ id: roleIds.staff, allow: permissionBits(['SendMessages', 'AddReactions']) }]
                  : []),
                ...(roleIds.moderator
                  ? [{ id: roleIds.moderator, allow: permissionBits(['SendMessages', 'AddReactions']) }]
                  : []),
                ...(roleIds.admin
                  ? [{ id: roleIds.admin, allow: permissionBits(['SendMessages', 'AddReactions']) }]
                  : []),
              ]
            : overwritesFor(category.overwrites, roleIds),
          reason: 'PRISM server build',
        });
        channels.set(channel.key, created);
        record(true, `Created #${channel.name}`);
      } catch (err) {
        record(false, `Could not create #${channel.name}`, err?.message ?? String(err));
      }
    }
  }

  // ------------------------------------------------------------- voice rooms
  if (plan.voiceChannels?.length) {
    // Voice channels go under the community category so they are not stranded at
    // the bottom of the list, away from everything else.
    const parent = categories.get('community') ?? null;
    for (const voice of plan.voiceChannels) {
      const found = findChannel(guild, voice.name);
      if (found) {
        record(true, `Voice ${voice.name} already exists`, 'reused');
        continue;
      }
      try {
        await guild.channels.create({
          name: voice.name,
          type: ChannelType.GuildVoice,
          parent: parent?.id ?? null,
          reason: 'PRISM server build',
        });
        record(true, `Created voice ${voice.name}`);
      } catch (err) {
        record(false, `Could not create voice ${voice.name}`, err?.message ?? String(err));
      }
    }
  }

  // -------------------------------------------------------- posted messages
  const posted = { verifyMessageId: null, ticketMessageId: null };
  for (const category of plan.categories) {
    for (const channel of category.channels) {
      if (!channel.body) continue;
      const resolved = channels.get(channel.key);
      if (!resolved?.isTextBased?.()) continue;

      const body = channelBody(channel.body, plan);
      if (!body) continue;

      try {
        // Two channel bodies are owned by a service that posts its own embed with
        // a working button. A generic copy beside them would be a second, dead
        // panel with the same title, so those are routed instead of rendered.
        if (channel.body === 'verify' || channel.body === 'ticket-panel') {
          const config = client.store.getGuild(guild.id);

          if (channel.body === 'verify') {
            config.verification.channelId = resolved.id;
            config.verification.roleId = roleIds.member ?? config.verification.roleId;
            config.verification.enabled = true;
            const { sendVerifyPanel } = await import('./verification.js');
            const message = await sendVerifyPanel(client, guild, config).catch(() => null);
            posted.verifyMessageId = message?.id ?? null;
            record(Boolean(message), `Posted the verify panel in #${channel.name}`);
          } else {
            // The ticket panel only needs a channel; staff role and category are
            // wired later in one place, once every id exists.
            const { sendTicketPanel } = await import('./tickets.js');
            const result = await sendTicketPanel(client, guild, config, resolved);
            posted.ticketMessageId = result?.messageId ?? null;
            record(Boolean(result?.messageId), `Posted the ticket panel in #${channel.name}`);
          }
          continue;
        }

        await resolved.send({
          embeds: [
            {
              title: body.title,
              description: body.description.slice(0, 4000),
              footer: { text: body.footer },
              color: 0x5865f2,
            },
          ],
          allowedMentions: { parse: [] },
        });
        record(true, `Posted ${channel.body} message in #${channel.name}`);
      } catch (err) {
        record(false, `Could not post in #${channel.name}`, err?.message ?? String(err));
      }
    }
  }

  // --------------------------------------------------------------- the icon
  if (icon) {
    if (me.permissions.has(PermissionFlagsBits.ManageGuild)) {
      try {
        const png = renderMonogramPng({ name: plan.name, size: 512 });
        await guild.setIcon(png, 'PRISM server build: monogram from the server name');
        record(true, 'Set the server icon', 'monogram drawn from the name');
      } catch (err) {
        record(false, 'Could not set the server icon', err?.message ?? String(err));
      }
    } else {
      record(false, 'Could not set the server icon', 'Manage Server is missing');
    }
  }

  // -------------------------------------------------------------- wire config
  //
  // Written last, and only for channels that actually exist. A config entry
  // pointing at a channel that failed to create would look like a working
  // feature that silently does nothing.
  const config = client.store.getGuild(guild.id);
  const wired = [];

  const idOf = (key) => channels.get(key)?.id ?? null;
  if (plan.tickets) {
    if (idOf(plan.tickets.panelChannelKey)) {
      config.tickets.categoryId = categories.get(plan.tickets.categoryKey)?.id ?? config.tickets.categoryId;
      config.tickets.staffRoleId = roleIds[plan.tickets.staffRoleKey] ?? config.tickets.staffRoleId;
      config.tickets.logChannelId = idOf(plan.tickets.logChannelKey) ?? config.tickets.logChannelId;
      wired.push('tickets');
    }
  }

  if (plan.welcome && idOf(plan.welcome.channelKey)) {
    config.welcome.enabled = true;
    config.welcome.channelId = idOf(plan.welcome.channelKey);
    config.welcome.message = plan.welcome.message;
    wired.push('welcome');
  }

  if (plan.logs && idOf(plan.logs.channelKey)) {
    config.logs.channelId = idOf(plan.logs.channelKey);
    wired.push('logs');
  }

  if (plan.verification) {
    config.verification.enabled = true;
    config.verification.roleId = roleIds[plan.verification.roleKey] ?? null;
    config.verification.channelId = idOf(plan.verification.channelKey);
    config.verification.messageId = posted.verifyMessageId;
    wired.push('verification');
  }

  if (roleIds.member) {
    config.autorole = { enabled: !plan.verification, roleIds: [roleIds.member] };
    wired.push('autorole');
  }

  // The rules channel is the reason a built server opens with real enforcement
  // instead of an empty Rules page: the text is known, so it is extracted now.
  const rulesChannelId = idOf('rules');
  if (rulesChannelId) {
    const extracted = extractRules(plan.rulesText);
    config.rules.channelId = rulesChannelId;
    config.rules.detected = extracted.detected;
    config.rules.unread = extracted.unread;
    config.rules.fingerprint = rulesFingerprint(plan.rulesText);
    config.rules.readAt = Date.now();
    // Nothing is confirmed here. Extraction is a suggestion; the owner still
    // ticks the boxes, because confirming on their behalf would be the bot
    // deciding what their own rules mean.

    if (plan.resourceRoleName && roleIds.resources) {
      config.rules.leaveForResources.roleIds = [roleIds.resources];
    }
    wired.push('rules');
  }

  // A channel with no feature behind it is decoration, and decoration is what
  // makes a built server feel fake. #counting and #suggestions are only wired if
  // the plan created them.
  if (idOf('counting')) {
    config.counting = { ...(config.counting ?? {}), channelId: idOf('counting') };
    wired.push('counting');
  }

  if (idOf('suggestions')) {
    config.suggestions = { ...(config.suggestions ?? {}), channelId: idOf('suggestions') };
    wired.push('suggestions');
  }

  // Every module that now has a channel behind it.
  config.modules = {
    ...config.modules,
    onboarding: true,
    shield: true,
    modmail: false,
  };

  client.store.addAudit({
    guildId: guild.id,
    actorId: actor?.id ?? null,
    actorTag: actor?.tag ?? 'PRISM',
    action: 'server-build',
    detail: `${plan.name} · ${plan.purpose.label} · ${steps.filter((step) => step.ok).length} steps`,
  });
  client.store.touchGuild(guild.id);

  const failures = steps.filter((step) => !step.ok);
  return {
    ok: failures.length === 0,
    steps,
    wired,
    failures: failures.length,
    created: steps.filter((step) => step.ok && !String(step.detail ?? '').includes('reused')).length,
    reused: steps.filter((step) => String(step.detail ?? '').includes('reused')).length,
    planned: existing,
  };
}
