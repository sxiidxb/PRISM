import {
  EmbedBuilder,
  InteractionContextType,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import { env } from '../config.js';
import { isOwner, licenseState } from '../licensing.js';

const requireOwner = async (interaction) => {
  if (isOwner(interaction.user.id, env.ownerId)) return true;
  await interaction.reply({
    content: 'This command is restricted to the bot owner.',
    flags: MessageFlags.Ephemeral,
  });
  return false;
};

async function resolveGuild(client, guildId) {
  const cached = client.guilds.cache.get(guildId);
  if (cached) return cached;
  return client.guilds.fetch(guildId).catch(() => null);
}

const activate = {
  data: new SlashCommandBuilder()
    .setName('prism-activate')
    .setDescription('Owner only: activate a server licence')
    .setContexts(InteractionContextType.Guild)
    .addStringOption((option) =>
      option.setName('guild_id').setDescription('Server ID').setRequired(true),
    )
    .addIntegerOption((option) =>
      option
        .setName('days')
        .setDescription('Licence length in days (0 = lifetime)')
        .setMinValue(0)
        .setMaxValue(3650),
    ),
  async execute(interaction, client) {
    if (!(await requireOwner(interaction))) return;
    const guildId = interaction.options.getString('guild_id', true).trim();
    if (!/^\d{17,20}$/.test(guildId)) {
      await interaction.reply({ content: 'Invalid server ID.', flags: MessageFlags.Ephemeral });
      return;
    }
    const days = interaction.options.getInteger('days') ?? 30;

    // Late import keeps the command list light; licensing is pure logic.
    const { activateGuild } = await import('../licensing.js');
    const { license } = activateGuild(client.store, guildId, {
      actorId: interaction.user.id,
      actorTag: interaction.user.tag,
      source: 'owner-command',
      days,
      note: 'activated from Discord',
    });

    await interaction.reply({
      content: `Activated server \`${guildId}\` — ${
        license.expiresAt ? `<t:${Math.floor(license.expiresAt / 1000)}:R>` : 'lifetime'
      }.`,
      flags: MessageFlags.Ephemeral,
    });
  },
};

const deactivate = {
  data: new SlashCommandBuilder()
    .setName('prism-deactivate')
    .setDescription('Owner only: deactivate a server licence')
    .setContexts(InteractionContextType.Guild)
    .addStringOption((option) =>
      option.setName('guild_id').setDescription('Server ID').setRequired(true),
    ),
  async execute(interaction, client) {
    if (!(await requireOwner(interaction))) return;
    const guildId = interaction.options.getString('guild_id', true).trim();
    const { deactivateGuild } = await import('../licensing.js');
    deactivateGuild(client.store, guildId, {
      actorId: interaction.user.id,
      actorTag: interaction.user.tag,
      reason: 'deactivated from Discord',
    });
    await interaction.reply({
      content: `Deactivated server \`${guildId}\`.`,
      flags: MessageFlags.Ephemeral,
    });
  },
};

const stats = {
  data: new SlashCommandBuilder()
    .setName('prism-stats')
    .setDescription('Owner only: bot and licence overview')
    .setContexts(InteractionContextType.Guild),
  async execute(interaction, client) {
    if (!(await requireOwner(interaction))) return;

    const licensed = client.store
      .allGuildIds()
      .map((id) => client.store.getGuild(id))
      .filter((config) => licenseState(config).active).length;
    const pending = client.store.listRequests({ status: 'pending' }).length;
    const unusedKeys = client.store.listLicenseKeys(500).filter((entry) => !entry.redeemedAt).length;
    const week = Date.now() - 7 * 86_400_000;
    const cases = client.store.data.cases.filter((entry) => entry.createdAt >= week).length;

    const embed = new EmbedBuilder()
      .setColor(0x22c55e)
      .setTitle('PRISM overview')
      .addFields(
        { name: 'Servers', value: String(client.guilds.cache.size), inline: true },
        { name: 'Active licences', value: String(licensed), inline: true },
        { name: 'Pending requests', value: String(pending), inline: true },
        { name: 'Unused keys', value: String(unusedKeys), inline: true },
        { name: 'Cases (7d)', value: String(cases), inline: true },
      );

    await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
  },
};

const leave = {
  data: new SlashCommandBuilder()
    .setName('prism-leave')
    .setDescription('Owner only: make PRISM leave a server')
    .setContexts(InteractionContextType.Guild)
    .addStringOption((option) =>
      option.setName('guild_id').setDescription('Server ID').setRequired(true),
    ),
  async execute(interaction, client) {
    if (!(await requireOwner(interaction))) return;
    const guildId = interaction.options.getString('guild_id', true).trim();
    const guild = await resolveGuild(client, guildId);
    if (!guild) {
      await interaction.reply({
        content: 'PRISM is not in that server (or the ID is wrong).',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    await guild.leave();
    client.store.addAudit({
      guildId,
      actorId: interaction.user.id,
      actorTag: interaction.user.tag,
      action: 'leave',
      detail: 'forced leave',
    });
    await interaction.reply({
      content: `Left \`${guild.name}\` (${guildId}).`,
      flags: MessageFlags.Ephemeral,
    });
  },
};

const key = {
  data: new SlashCommandBuilder()
    .setName('prism-key')
    .setDescription('Owner only: generate a licence key')
    .setContexts(InteractionContextType.Guild)
    .addIntegerOption((option) =>
      option
        .setName('days')
        .setDescription('Days the key grants (default 30)')
        .setMinValue(1)
        .setMaxValue(3650),
    ),
  async execute(interaction, client) {
    if (!(await requireOwner(interaction))) return;
    const days = interaction.options.getInteger('days') ?? 30;
    const entry = client.store.createLicenseKey({
      days,
      createdBy: interaction.user.id,
      createdByTag: interaction.user.tag,
    });
    client.store.addAudit({
      actorId: interaction.user.id,
      actorTag: interaction.user.tag,
      action: 'create-key',
      detail: `${entry.key} · ${days} days`,
    });
    await interaction.reply({
      content: `Licence key for **${days} days**:\n\`${entry.key}\`\nRedeem it in the dashboard under the server's Activation tab.`,
      flags: MessageFlags.Ephemeral,
    });
  },
};

export const ownerCommands = [activate, deactivate, stats, leave, key];
