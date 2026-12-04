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
import { handleActivationRequest } from './activationRequest.js';
import { error as logError } from '../util/log.js';
import { SAY_MODAL_PREFIX, handleSayModal } from '../commands/say.js';
import { handleCoreComponent } from '../commands/core.js';
import { handleModmailComponent } from './modmailComponents.js';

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
        'Press **Request activation** below and the owner will be told. Once they approve it, every command works here.',
    );

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('prism:request-activation')
      .setStyle(ButtonStyle.Primary)
      .setLabel('Request activation'),
  );

  // A dashboard link is kept as a second button, but it is no longer the only
  // way through: a custom domain that is not pointed at the bot yet must not
  // leave a manager with no way to ask.
  const links = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setStyle(ButtonStyle.Link)
      .setURL(`${env.dashboardBaseUrl}/g/${guildId}/activation`)
      .setLabel('Open dashboard'),
  );

  return { embeds: [embed], components: [row, links], flags: MessageFlags.Ephemeral };
}

export async function onInteractionCreate(client, interaction) {
  const owner = isOwner(interaction.user?.id, env.ownerId);

  // Modals are acknowledged by their own submission, so they are routed before
  // any gating that would need a reply.
  if (interaction.isModalSubmit()) {
    if (interaction.customId.startsWith(SAY_MODAL_PREFIX)) {
      await handleSayModal(interaction, client);
      return;
    }
    if (interaction.customId.startsWith('prism:embed:modal:')) {
      const { handleEmbedModal } = await import('../commands/utilities.js');
      await handleEmbedModal(interaction, client);
      return;
    }
    if (interaction.customId.startsWith('prism:build:modal')) {
      const { handleBuildModal } = await import('../commands/build.js');
      await handleBuildModal(interaction, client);
      return;
    }
    const handled = await handleModmailComponent(interaction, client);
    if (handled) return;
    return;
  }

  if (interaction.isAutocomplete()) {
    const command = commandMap.get(interaction.commandName);
    if (command?.autocomplete) await command.autocomplete(interaction, client);
    return;
  }

  if (interaction.isButton() || interaction.isStringSelectMenu() || interaction.isChannelSelectMenu()) {
    // The activation request must be handled before the gate below, because the
    // gate is what shows the button in the first place. Handling it afterwards
    // would just re-show the same message and never record the request.
    if (interaction.isButton() && interaction.customId === 'prism:request-activation') {
      await handleActivationRequest(interaction, client);
      return;
    }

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

    if (interaction.customId.startsWith('prism:build:intro')) {
      const { handleBuildIntro } = await import('../commands/build.js');
      await handleBuildIntro(interaction, client);
      return;
    }

    if (interaction.customId.startsWith('prism:build:go')) {
      const [, , , decision] = interaction.customId.split(':');
      const { handleBuildButton } = await import('../commands/build.js');
      await handleBuildButton(interaction, client, decision);
      return;
    }

    if (await handleCoreComponent(interaction, client)) return;

    // Themes and the shop are their own controllers so their custom-id namespaces
    // stay together.
    if (interaction.customId.startsWith('prism:theme:') || interaction.customId.startsWith('prism:shop:')) {
      const { handleCardComponent } = await import('../commands/cards.js');
      if (await handleCardComponent(interaction, client)) return;
    }

    if (await handleModmailComponent(interaction, client)) return;

    const { handleComponent } = await import('./components.js');
    await handleComponent(interaction, client);
    return;
  }

  if (!interaction.isChatInputCommand()) return;

  const command = commandMap.get(interaction.commandName);
  if (!command) return;

  // Owner commands act on the bot itself, so they keep working everywhere.
  // The list is explicit: a prefix test would also catch `/prism-scan` and
  // `/prism-help`, which are ordinary server commands that still need an
  // activated server.
  const OWNER_COMMANDS = new Set(['prism-activate', 'prism-deactivate', 'prism-stats', 'prism-leave']);
  const isOwnerCommand = OWNER_COMMANDS.has(interaction.commandName);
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
