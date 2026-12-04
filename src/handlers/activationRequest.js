/**
 * The "Request activation" button, straight from Discord.
 *
 * The dashboard used to be the only way to ask, which is a single point of
 * failure: if the dashboard domain is not pointed at the bot yet, a manager has
 * no way through and the bot looks broken. Asking from Discord needs no web
 * server at all.
 *
 * This records the same request the dashboard form does, so the owner's queue and
 * the audit trail are identical whichever way it arrived.
 */
import { EmbedBuilder, MessageFlags } from 'discord.js';
import { pendingRequestFor, requestActivation } from '../licensing.js';

// Asking twice adds nothing, so the person is pointed at the existing request
// rather than a second one being filed.
export async function handleActivationRequest(interaction, client) {
  const guildId = interaction.guildId;
  if (!guildId) {
    await interaction.reply({
      content: 'Open this from inside a server to ask for it to be activated.',
      flags: MessageFlags.Ephemeral,
    }).catch(() => {});
    return;
  }

  // A manager is expected to ask, but the request is an ask, not an action, so
  // the check is about courtesy and accuracy rather than permission.
  const isManager = interaction.memberPermissions?.has('ManageGuild') ?? false;

  const existing = pendingRequestFor(client.store, guildId);
  if (existing) {
    await interaction.reply({
      content:
        `This server already has a request waiting (sent by ${existing.userTag || 'a manager'}).\n` +
        'The owner has to approve it. You do not need to send another one.',
      flags: MessageFlags.Ephemeral,
    }).catch(() => {});
    return;
  }

  const entry = requestActivation(client.store, guildId, {
    userId: interaction.user.id,
    userTag: interaction.user.tag,
    note: `asked from Discord in #${interaction.channel?.name ?? 'unknown'}`,
  });

  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle('Request sent')
    .setDescription(
      `Request #${entry.id} is waiting for the PRISM owner.\n\n` +
        'Once they approve it, every command here starts working. You do not need to send another one.',
    );

  if (!isManager) {
    embed.addFields({
      name: 'Before the owner sees it',
      value: 'A server manager may need to confirm this request, since it asks for a service on their server.',
    });
  }

  await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral }).catch(() => {});
}
