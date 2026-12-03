import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
} from 'discord.js';
import { commandMap } from '../commands/index.js';
import { env } from '../config.js';
import { isOwner, licenseState } from '../licensing.js';
import { error as logError } from '../util/log.js';

/**
 * Nothing is exempt from activation. A server that the owner has not switched
 * on gets one short reply and no feature list, so the bot cannot be used to
 * explore what it does before it is approved.
 */
function activationPayload(guildId) {
  const embed = new EmbedBuilder()
    .setColor(0xffb86b)
    .setTitle('This server is not active')
    .setDescription(
      'The PRISM owner has not switched this server on yet.\n\n' +
        'Server managers can ask for activation in the dashboard. Once the owner approves it, commands work here.',
    );

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setStyle(ButtonStyle.Link)
      .setURL(`${env.dashboardBaseUrl}/g/${guildId}/activation`)
      .setLabel('Request activation'),
  );

  return { embeds: [embed], components: [row], flags: MessageFlags.Ephemeral };
}

export async function onInteractionCreate(client, interaction) {
  const owner = isOwner(interaction.user?.id, env.ownerId);

  if (interaction.isButton()) {
    if (!owner && interaction.guildId) {
      const config = client.store.getGuild(interaction.guildId);
      if (!licenseState(config).active) {
        await interaction.reply(activationPayload(interaction.guildId)).catch(() => {});
        return;
      }
    }

    if (interaction.customId === 'prism:verify') {
      const { handleVerifyButton } = await import('./verifyButton.js');
      await handleVerifyButton(interaction, client);
      return;
    }

    const { handleComponent } = await import('./components.js');
    await handleComponent(interaction, client);
    return;
  }

  if (!interaction.isChatInputCommand()) return;

  const command = commandMap.get(interaction.commandName);
  if (!command) return;

  // Owner commands act on the bot itself, so they keep working everywhere.
  const isOwnerCommand = interaction.commandName.startsWith('prism-');
  if (!owner && !isOwnerCommand && interaction.guildId) {
    const config = client.store.getGuild(interaction.guildId);
    if (!licenseState(config).active) {
      await interaction.reply(activationPayload(interaction.guildId)).catch(() => {});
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
