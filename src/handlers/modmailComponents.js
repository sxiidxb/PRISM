import { MessageFlags } from 'discord.js';
import { closeThread, notifyClosed, openThread } from '../services/modmail.js';

/**
 * Buttons and modals owned by ModMail:
 *   prism:modmail:close        - staff close button in a thread channel
 *   prism:modmail:pick:<id>    - person choosing which server a DM is for
 *
 * Returns true when the interaction was handled here.
 */
export async function handleModmailComponent(interaction, client) {
  const id = interaction.customId;
  if (!id.startsWith('prism:modmail:')) return false;

  const [, , action, ...rest] = id.split(':');

  if (action === 'close') {
    const thread = client.store.findModmailByChannel(interaction.channelId);
    if (!thread) {
      await interaction.reply({ content: 'This is no longer an open conversation.', flags: MessageFlags.Ephemeral });
      return true;
    }

    await interaction.reply({ content: 'Closing and saving a transcript…', flags: MessageFlags.Ephemeral });
    await notifyClosed(client, thread, interaction.guild);
    await closeThread(client, thread, { by: interaction.user.tag });
    return true;
  }

  if (action === 'pick') {
    const guildId = rest.join(':');
    const guild = client.guilds.cache.get(guildId);
    if (!guild) {
      await interaction.reply({ content: 'That server no longer has PRISM.', flags: MessageFlags.Ephemeral });
      return true;
    }

    const config = client.store.getGuild(guildId);
    const existing = client.store.findOpenModmail(guildId, interaction.user.id);
    const opened = existing
      ? { thread: existing, created: false }
      : await openThread(client, guild, interaction.user, config, { reason: 'DM' });

    if (!opened.thread) {
      await interaction.reply({ content: opened.error ?? 'Could not open a conversation.', flags: MessageFlags.Ephemeral });
      return true;
    }

    await interaction.reply({
      content: `You are now talking to **${guild.name}**. Send your message here.`,
      flags: MessageFlags.Ephemeral,
    });
    return true;
  }

  return false;
}
