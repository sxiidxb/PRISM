import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
} from 'discord.js';
import { commandMap } from '../commands/index.js';
import { handleVerifyButton } from './verifyButton.js';
import { env } from '../config.js';
import { isOwner, licenseState } from '../licensing.js';
import { error as logError } from '../util/log.js';

const LICENSE_EXEMPT = new Set(['setup', 'help']);

function activationPayload() {
  const embed = new EmbedBuilder()
    .setColor(0xffb86b)
    .setTitle('PRISM is not activated on this server')
    .setDescription(
      'Activate this server on the PRISM dashboard to unlock moderation tools, tickets, XP and the rest of the modules.\n\n' +
        'Sign in with Discord, pick this server and activate it.',
    );

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setStyle(ButtonStyle.Link)
      .setURL(`${env.dashboardBaseUrl}/guilds`)
      .setLabel('Activate on the dashboard'),
  );

  return { embeds: [embed], components: [row], flags: MessageFlags.Ephemeral };
}

export async function onInteractionCreate(client, interaction) {
  const owner = isOwner(interaction.user?.id, env.ownerId);

  if (interaction.isButton()) {
    if (interaction.customId === 'prism:verify') {
      await handleVerifyButton(interaction, client);
      return;
    }

    if (!owner && interaction.guildId) {
      const config = client.store.getGuild(interaction.guildId);
      if (!licenseState(config).active) {
        await interaction.reply(activationPayload()).catch(() => {});
        return;
      }
    }

    const { handleComponent } = await import('./components.js');
    await handleComponent(interaction, client);
    return;
  }

  if (!interaction.isChatInputCommand()) return;

  const command = commandMap.get(interaction.commandName);
  if (!command) return;

  if (!owner && !LICENSE_EXEMPT.has(interaction.commandName) && interaction.guildId) {
    const config = client.store.getGuild(interaction.guildId);
    if (!licenseState(config).active) {
      await interaction.reply(activationPayload()).catch(() => {});
      return;
    }
  }

  try {
    await command.execute(interaction, client);
  } catch (err) {
    logError(`Command /${interaction.commandName} failed`, err);
    const payload = {
      content: 'That command failed. Check the bot console for details.',
      flags: MessageFlags.Ephemeral,
    };
    if (interaction.deferred || interaction.replied) {
      await interaction.followUp(payload).catch(() => {});
    } else {
      await interaction.reply(payload).catch(() => {});
    }
  }
}
