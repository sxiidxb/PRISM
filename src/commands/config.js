import {
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { ACTIONS, SEVERITY_KEYS } from '../store.js';
import { configEmbed } from './summary.js';
import { ACTION_LABEL } from '../moderation/enforce.js';

const SEVERITY_CHOICES = SEVERITY_KEYS.map((severity) => ({ name: severity, value: severity }));
const ACTION_CHOICES = ACTIONS.map((action) => ({
  name: `${action}${ACTION_LABEL[action] ? ` (${ACTION_LABEL[action]})` : ''}`,
  value: action,
}));

async function reply(interaction, content) {
  await interaction.reply({ content, flags: MessageFlags.Ephemeral });
}

export default {
  data: new SlashCommandBuilder()
    .setName('config')
    .setDescription('Review or change PRISM settings for this server')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild)
    .addSubcommand((sub) => sub.setName('view').setDescription('Show the current configuration'))
    .addSubcommand((sub) =>
      sub
        .setName('enable')
        .setDescription('Turn protection on or off')
        .addBooleanOption((option) =>
          option.setName('state').setDescription('true = on, false = off').setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('log')
        .setDescription('Set the channel that receives case logs')
        .addChannelOption((option) =>
          option.setName('channel').setDescription('Log channel').setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('action')
        .setDescription('Choose the punishment for a severity level')
        .addStringOption((option) =>
          option
            .setName('severity')
            .setDescription('Which severity')
            .setRequired(true)
            .addChoices(...SEVERITY_CHOICES),
        )
        .addStringOption((option) =>
          option
            .setName('action')
            .setDescription('What PRISM should do')
            .setRequired(true)
            .addChoices(...ACTION_CHOICES),
        )
        .addIntegerOption((option) =>
          option
            .setName('minutes')
            .setDescription('Timeout length, when action is timeout')
            .setMinValue(1)
            .setMaxValue(40320),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('escalation')
        .setDescription('Configure repeat-offender escalation')
        .addBooleanOption((option) => option.setName('state').setDescription('Enable escalation'))
        .addIntegerOption((option) =>
          option
            .setName('threshold')
            .setDescription('Strike number that triggers escalation')
            .setMinValue(2)
            .setMaxValue(10),
        )
        .addIntegerOption((option) =>
          option
            .setName('window_days')
            .setDescription('How many days strikes stay active')
            .setMinValue(1)
            .setMaxValue(90),
        )
        .addIntegerOption((option) =>
          option
            .setName('new_account_days')
            .setDescription('Accounts younger than this count as "new"')
            .setMinValue(0)
            .setMaxValue(365),
        )
        .addStringOption((option) =>
          option
            .setName('new_account_action')
            .setDescription('Punishment for escalated new accounts')
            .addChoices(
              { name: 'kick', value: 'kick' },
              { name: 'ban', value: 'ban' },
              { name: 'timeout', value: 'timeout' },
            ),
        )
        .addStringOption((option) =>
          option
            .setName('veteran_action')
            .setDescription('Punishment for escalated older accounts')
            .addChoices(
              { name: 'timeout', value: 'timeout' },
              { name: 'kick', value: 'kick' },
              { name: 'ban', value: 'ban' },
            ),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('trust')
        .setDescription('Exempt a role from all checks')
        .addRoleOption((option) =>
          option.setName('role').setDescription('Role to trust').setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('untrust')
        .setDescription('Remove a trusted role')
        .addRoleOption((option) =>
          option.setName('role').setDescription('Role to remove').setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('exempt')
        .setDescription('Skip scanning in a channel')
        .addChannelOption((option) =>
          option.setName('channel').setDescription('Channel to exempt').setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('unexempt')
        .setDescription('Stop skipping a channel')
        .addChannelOption((option) =>
          option.setName('channel').setDescription('Channel to re-enable').setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('word')
        .setDescription('Add a custom blocked word')
        .addStringOption((option) =>
          option.setName('word').setDescription('Word or phrase').setRequired(true).setMaxLength(64),
        )
        .addStringOption((option) =>
          option
            .setName('severity')
            .setDescription('Severity for this word (default: medium)')
            .addChoices(...SEVERITY_CHOICES),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('unword')
        .setDescription('Remove a custom blocked word')
        .addStringOption((option) =>
          option.setName('word').setDescription('Word or phrase').setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('dm')
        .setDescription('DM users when they are punished')
        .addBooleanOption((option) =>
          option.setName('state').setDescription('true = on, false = off').setRequired(true),
        ),
    )
    .addSubcommand((sub) =>
      sub
        .setName('nsfwchannels')
        .setDescription('Ignore NSFW word rules in channels marked NSFW')
        .addBooleanOption((option) =>
          option.setName('state').setDescription('true = allow, false = scan').setRequired(true),
        ),
    ),

  async execute(interaction, client) {
    const guild = interaction.guild;
    const config = client.store.getGuild(guild.id);
    const sub = interaction.options.getSubcommand();

    switch (sub) {
      case 'view':
        await interaction.reply({ embeds: [configEmbed(guild, config)], flags: MessageFlags.Ephemeral });
        return;

      case 'enable': {
        config.enabled = interaction.options.getBoolean('state', true);
        client.store.touchGuild(guild.id);
        await reply(interaction, `Protection is now **${config.enabled ? 'enabled' : 'disabled'}**.`);
        return;
      }

      case 'log': {
        const channel = interaction.options.getChannel('channel', true);
        if (!channel.isTextBased?.()) {
          await reply(interaction, 'Pick a text channel.');
          return;
        }
        config.logChannelId = channel.id;
        client.store.touchGuild(guild.id);
        await reply(interaction, `Case logs will be posted in <#${channel.id}>.`);
        return;
      }

      case 'action': {
        const severity = interaction.options.getString('severity', true);
        const action = interaction.options.getString('action', true);
        const minutes = interaction.options.getInteger('minutes');
        config.actions[severity] = action;
        if (minutes) config.timeoutMinutes[severity] = minutes;
        client.store.touchGuild(guild.id);
        await reply(
          interaction,
          `**${severity}** offences now use **${ACTION_LABEL[action] ?? action}**${
            action === 'timeout' ? ` for ${config.timeoutMinutes[severity]} minutes` : ''
          }.`,
        );
        return;
      }

      case 'escalation': {
        const state = interaction.options.getBoolean('state');
        const threshold = interaction.options.getInteger('threshold');
        const windowDays = interaction.options.getInteger('window_days');
        const newAccountDays = interaction.options.getInteger('new_account_days');
        const newAccountAction = interaction.options.getString('new_account_action');
        const veteranAction = interaction.options.getString('veteran_action');

        if (state !== null) config.escalation.enabled = state;
        if (threshold !== null) config.escalation.threshold = threshold;
        if (windowDays !== null) config.escalation.windowDays = windowDays;
        if (newAccountDays !== null) config.escalation.newAccountDays = newAccountDays;
        if (newAccountAction) config.escalation.newAccountAction = newAccountAction;
        if (veteranAction) config.escalation.veteranAction = veteranAction;

        client.store.touchGuild(guild.id);
        await reply(interaction, 'Escalation settings updated. Run `/config view` to review them.');
        return;
      }

      case 'trust':
      case 'untrust': {
        const role = interaction.options.getRole('role', true);
        const set = new Set(config.trustedRoleIds);
        if (sub === 'trust') set.add(role.id);
        else set.delete(role.id);
        config.trustedRoleIds = [...set];
        client.store.touchGuild(guild.id);
        await reply(interaction, `${sub === 'trust' ? 'Trusted' : 'No longer trusting'} <@&${role.id}>.`);
        return;
      }

      case 'exempt':
      case 'unexempt': {
        const channel = interaction.options.getChannel('channel', true);
        const set = new Set(config.exemptChannelIds);
        if (sub === 'exempt') set.add(channel.id);
        else set.delete(channel.id);
        config.exemptChannelIds = [...set];
        client.store.touchGuild(guild.id);
        await reply(
          interaction,
          `${sub === 'exempt' ? 'No longer scanning' : 'Scanning resumed in'} <#${channel.id}>.`,
        );
        return;
      }

      case 'word': {
        const word = interaction.options.getString('word', true).trim();
        const severity = interaction.options.getString('severity') ?? 'medium';
        if (!word) {
          await reply(interaction, 'That word is empty.');
          return;
        }
        config.customWords = config.customWords.filter(
          (entry) => entry.word.toLowerCase() !== word.toLowerCase(),
        );
        config.customWords.push({ word, severity });
        client.store.touchGuild(guild.id);
        await reply(interaction, `Added blocked word \`${word}\` (${severity}).`);
        return;
      }

      case 'unword': {
        const word = interaction.options.getString('word', true).trim().toLowerCase();
        const before = config.customWords.length;
        config.customWords = config.customWords.filter(
          (entry) => entry.word.toLowerCase() !== word,
        );
        client.store.touchGuild(guild.id);
        await reply(
          interaction,
          before === config.customWords.length
            ? `\`${word}\` was not in the blocked list.`
            : `Removed \`${word}\`.`,
        );
        return;
      }

      case 'dm': {
        config.dmUser = interaction.options.getBoolean('state', true);
        client.store.touchGuild(guild.id);
        await reply(interaction, `Punishment DMs are now **${config.dmUser ? 'on' : 'off'}**.`);
        return;
      }

      case 'nsfwchannels': {
        config.allowNsfwChannels = interaction.options.getBoolean('state', true);
        client.store.touchGuild(guild.id);
        await reply(
          interaction,
          config.allowNsfwChannels
            ? 'NSFW rules will be skipped in channels marked NSFW. CSAM rules always apply.'
            : 'NSFW rules now apply in every channel.',
        );
        return;
      }

      default:
        await reply(interaction, 'Unknown subcommand.');
    }
  },
};
