/**
 * Scheduled announcements and giveaways, as slash commands.
 *
 * Kept together because they share a mental model: "do this at a future time".
 * Both write a row to the store, which is what makes them survive a restart.
 */
import {
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { requireModule } from './guards.js';

// ------------------------------------------------------------------- /schedule

const schedule = {
  data: new SlashCommandBuilder()
    .setName('schedule')
    .setDescription('Post an announcement at a later time')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild)
    .addStringOption((option) =>
      option.setName('text').setDescription('What to post').setRequired(true).setMaxLength(1800),
    )
    .addIntegerOption((option) =>
      option
        .setName('minutes')
        .setDescription('How many minutes from now')
        .setRequired(true)
        .setMinValue(1)
        .setMaxValue(52_560),
    )
    .addChannelOption((option) =>
      option.setName('channel').setDescription('Where to post it (defaults to here)'),
    )
    .addStringOption((option) =>
      option.setName('title').setDescription('Optional bold title above the text').setMaxLength(200),
    )
    .addBooleanOption((option) =>
      option.setName('repeat_daily').setDescription('Repeat every 24 hours'),
    ),
  async execute(interaction, client) {
    if (!(await requireModule(interaction, client, 'desk'))) return;

    const config = client.store.getGuild(interaction.guildId);
    if (!config.automations?.scheduled?.enabled) {
      await interaction.reply({
        content: 'Scheduled posts are switched off. Turn them on under Automations, in the "Scheduled and feeds" section.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const text = interaction.options.getString('text', true);
    const minutes = interaction.options.getInteger('minutes', true);
    const channel = interaction.options.getChannel('channel') ?? interaction.channel;
    const title = interaction.options.getString('title');
    const repeatDaily = interaction.options.getBoolean('repeat_daily') ?? false;

    if (!channel?.isTextBased?.()) {
      await interaction.reply({
        content: 'I cannot post in that channel. Pick a normal text channel.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    // Check the permission now rather than at the scheduled time, so the person
    // finds out while they can still change the channel.
    const me = interaction.guild.members.me;
    if (!channel.permissionsFor(me)?.has(PermissionFlagsBits.SendMessages)) {
      await interaction.reply({
        content: `I cannot send messages in <#${channel.id}>. Give me Send Messages there and try again.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    const task = client.store.addTask({
      guildId: interaction.guildId,
      kind: 'announcement',
      runAt: Date.now() + minutes * 60_000,
      channelId: channel.id,
      payload: { text, title: title ?? null },
      createdBy: interaction.user.id,
      repeats: repeatDaily ? 24 * 3_600_000 : null,
    });

    const when = `<t:${Math.floor(task.runAt / 1000)}:f>`;
    await interaction.reply({
      content: repeatDaily
        ? `Scheduled in <#${channel.id}> for ${when}, and every 24 hours after that.`
        : `Scheduled in <#${channel.id}> for ${when}.`,
      flags: MessageFlags.Ephemeral,
    });
  },
};

// ----------------------------------------------------- /schedule-list & cancel

const scheduleList = {
  data: new SlashCommandBuilder()
    .setName('schedule-list')
    .setDescription('List scheduled posts for this server')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild),
  async execute(interaction, client) {
    const tasks = client.store.listTasks(interaction.guildId).filter((task) => task.kind === 'announcement');

    if (!tasks.length) {
      await interaction.reply({ content: 'Nothing is scheduled.', flags: MessageFlags.Ephemeral });
      return;
    }

    const lines = tasks.slice(0, 20).map((task) => {
      const when = `<t:${Math.floor(task.runAt / 1000)}:R>`;
      const state = task.status === 'pending' ? when : `*${task.status}*`;
      const repeat = task.repeats ? ' · daily' : '';
      const text = String(task.payload?.text ?? '').slice(0, 60);
      return `**#${task.id}** <#${task.channelId}> ${state}${repeat} — ${text}`;
    });

    await interaction.reply({
      content: `**Scheduled posts**\n${lines.join('\n')}\n\nCancel one with \`/schedule-cancel id:${tasks[0].id}\`.`,
      flags: MessageFlags.Ephemeral,
    });
  },
};

const scheduleCancel = {
  data: new SlashCommandBuilder()
    .setName('schedule-cancel')
    .setDescription('Cancel a scheduled post')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild)
    .addIntegerOption((option) =>
      option.setName('id').setDescription('The number shown by /schedule-list').setRequired(true),
    ),
  async execute(interaction, client) {
    const id = interaction.options.getInteger('id', true);
    const task = client.store.listTasks(interaction.guildId).find((entry) => entry.id === id);

    if (!task) {
      await interaction.reply({ content: 'No scheduled post has that number.', flags: MessageFlags.Ephemeral });
      return;
    }

    client.store.updateTask(id, { status: 'cancelled' });
    await interaction.reply({ content: `Cancelled #${id}.`, flags: MessageFlags.Ephemeral });
  },
};

// ------------------------------------------------------------------ /giveaway

const giveaway = {
  data: new SlashCommandBuilder()
    .setName('giveaway')
    .setDescription('Start a giveaway in this channel')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild)
    .addStringOption((option) =>
      option.setName('prize').setDescription('What is being given away').setRequired(true).setMaxLength(200),
    )
    .addIntegerOption((option) =>
      option
        .setName('minutes')
        .setDescription('How long it runs, in minutes')
        .setRequired(true)
        .setMinValue(1)
        .setMaxValue(20_160),
    )
    .addIntegerOption((option) =>
      option.setName('winners').setDescription('How many winners (default 1)').setMinValue(1).setMaxValue(20),
    )
    .addRoleOption((option) =>
      option.setName('required_role').setDescription('Only this role may enter'),
    ),
  async execute(interaction, client) {
    if (!(await requireModule(interaction, client, 'spark'))) return;

    const config = client.store.getGuild(interaction.guildId);
    if (!config.automations?.scheduled?.enabled) {
      await interaction.reply({
        content: 'Giveaways are switched off. Turn them on under Automations, in the "Scheduled and feeds" section.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    // Posting the giveaway message can take a moment; acknowledge first.
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const { createGiveaway } = await import('../services/scheduler.js');
    const result = await createGiveaway(client, interaction.guild, interaction.channel, {
      prize: interaction.options.getString('prize', true),
      minutes: interaction.options.getInteger('minutes', true),
      winners: interaction.options.getInteger('winners') ?? 1,
      hostId: interaction.user.id,
      requiredRoleId: interaction.options.getRole('required_role')?.id ?? null,
    });

    if (result.error) {
      await interaction.editReply({ content: result.error });
      return;
    }

    await interaction.editReply({ content: 'Giveaway started.' });
  },
};

export const scheduleCommands = [schedule, scheduleList, scheduleCancel, giveaway];
