/**
 * The points shop.
 *
 * A purchase is three steps that must not half-happen: take the points, grant the
 * role, write the log. The deduction is synchronous and happens first, so two
 * clicks cannot both spend the same balance. If the role grant then fails, the
 * points are refunded and the member is told why: taking someone's points for
 * nothing is worse than refusing the purchase.
 */
import { PermissionFlagsBits } from 'discord.js';
import { moduleTheme } from './presets.js';
import { error as logError } from '../util/log.js';

const MAX_ITEMS = 25;

/** Normalise the dashboard form's item rows into storable items. */
export function normalizeItems(rows, guild) {
  const seen = new Set();
  const items = [];

  for (const row of Array.isArray(rows) ? rows : []) {
    const name = String(row?.name ?? '').trim().slice(0, 80);
    if (!name) continue;

    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const cost = Math.max(0, Math.min(1_000_000, Number.parseInt(row?.cost, 10) || 0));
    const roleId = String(row?.roleId ?? '').trim();
    const stock = row?.stock === '' || row?.stock == null ? null : Math.max(0, Number.parseInt(row.stock, 10) || 0);
    const cooldownSeconds =
      row?.cooldownSeconds === '' || row?.cooldownSeconds == null
        ? 0
        : Math.max(0, Math.min(31_536_000, Number.parseInt(row.cooldownSeconds, 10) || 0));

    items.push({
      ...(typeof row?.id === 'string' && row.id ? { id: row.id } : {}),
      name,
      description: String(row?.description ?? '').trim().slice(0, 200),
      cost,
      roleId: roleId && guild?.roles?.cache?.has?.(roleId) ? roleId : null,
      stock,
      cooldownSeconds,
      enabled: row?.enabled !== false && row?.enabled !== 'off',
    });

    if (items.length >= MAX_ITEMS) break;
  }

  return items;
}

/** Items a member may actually buy: enabled and in stock. */
export function purchasable(items) {
  return (Array.isArray(items) ? items : []).filter(
    (item) => item.enabled !== false && (item.stock == null || item.stock > 0),
  );
}

/**
 * Check whether a member can be given a role.
 *
 * Three separate refusals, each with a different fix, because "could not add the
 * role" sends an owner looking in the wrong place:
 *   - the role is gone
 *   - the role is above the bot
 *   - the role is above the person buying it (Discord's own hierarchy rule)
 */
export function roleGrantProblem(guild, member, roleId) {
  if (!roleId) return null;

  const role = guild?.roles?.cache?.get(roleId);
  if (!role) return { code: 'missing', message: 'That role no longer exists, so the item cannot be bought.' };

  const me = guild?.members?.me;
  if (!me?.permissions?.has?.(PermissionFlagsBits.ManageRoles)) {
    return { code: 'bot-permission', message: 'I do not have Manage Roles, so I cannot give shop roles.' };
  }
  if (role.position >= (me.roles?.highest?.position ?? 0)) {
    return {
      code: 'bot-hierarchy',
      message: `My role is below **${role.name}**, so I cannot give it. Move my role above it.`,
    };
  }

  const memberTop = member?.roles?.highest?.position ?? 0;
  if (role.position >= memberTop) {
    return {
      code: 'member-hierarchy',
      message: `**${role.name}** is above your highest role, so Discord will not let me give it to you.`,
    };
  }

  return null;
}

/**
 * Buy one item.
 *
 * Returns `{ ok, ... }` and never throws for an expected refusal. The caller owns
 * the interaction, so this only decides what should happen.
 */
export async function purchaseItem({ client, guild, member, itemId }) {
  const config = client.store.getGuild(guild.id);
  const item = client.store.findShopItem(guild.id, itemId);

  if (!config.shop?.enabled) return { ok: false, error: 'The shop is switched off for this server.' };
  if (!item) return { ok: false, error: 'That item is no longer in the shop.' };
  if (item.enabled === false) return { ok: false, error: 'That item is not available right now.' };
  if (item.stock != null && item.stock <= 0) return { ok: false, error: 'That item is out of stock.' };

  const last = client.store.lastPurchase(guild.id, member.id, item.id);
  if (item.cooldownSeconds && last && Date.now() - last.at < item.cooldownSeconds * 1000) {
    const left = Math.ceil((item.cooldownSeconds * 1000 - (Date.now() - last.at)) / 60_000);
    return {
      ok: false,
      error: `You bought that recently. Try again in about ${Math.max(1, left)} minute(s).`,
    };
  }

  const problem = roleGrantProblem(guild, member, item.roleId);
  if (problem) return { ok: false, error: problem.message, code: problem.code };

  const spend = client.store.spendPoints(guild.id, member.id, item.cost);
  if (!spend.ok) {
    return {
      ok: false,
      error: `You need **${item.cost}** points for that, and you have **${spend.balance}**.`,
      balance: spend.balance,
    };
  }

  // Grant before logging: a log line for a role that was never given is a lie.
  let roleGranted = false;
  if (item.roleId) {
    try {
      // Fetch the member so a stale cache cannot hide an existing role.
      const live = (await guild.members.fetch(member.id).catch(() => null)) ?? member;
      await live.roles.add(item.roleId, `PRISM shop purchase: ${item.name}`);
      roleGranted = true;
    } catch (err) {
      logError('Shop role grant failed', err.message);
      client.store.addPoints(guild.id, member.id, item.cost);
      return {
        ok: false,
        error: 'Discord refused the role, so your points were returned. Ask staff to check my role position.',
        refunded: true,
      };
    }
  }

  if (item.stock != null) {
    const current = client.store.findShopItem(guild.id, item.id);
    if (current) {
      current.stock = Math.max(0, current.stock - 1);
      client.store.touchGuild(guild.id);
    }
  }

  const purchase = client.store.addPurchase({
    guildId: guild.id,
    userId: member.id,
    itemId: item.id,
    itemName: item.name,
    cost: item.cost,
    roleId: item.roleId,
  });

  // The log is best-effort: a missing log channel must not undo a purchase that
  // already worked.
  const logChannelId = config.shop?.logChannelId;
  const logChannel = logChannelId ? guild.channels.cache.get(logChannelId) : null;
  if (logChannel?.isTextBased?.()) {
    const theme = moduleTheme(config, 'leveling');
    const { EmbedBuilder } = await import('discord.js');
    await logChannel
      .send({
        embeds: [
          new EmbedBuilder()
            .setColor(Number.parseInt(theme.accent.replace('#', ''), 16) || 0x2fe06b)
            .setTitle('Shop purchase')
            .setDescription(
              [
                `<@${member.id}> bought **${item.name}** for **${item.cost}** points.`,
                `Balance after: **${spend.balance}** points.`,
                item.roleId && roleGranted ? `Role given: <@&${item.roleId}>` : null,
              ]
                .filter(Boolean)
                .join('\n'),
            )
            .setTimestamp(),
        ],
        allowedMentions: { parse: [] },
      })
      .catch(() => {});
  }

  return { ok: true, item, purchase, balance: spend.balance, roleGranted };
}
