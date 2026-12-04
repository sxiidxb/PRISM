/**
 * `/suggestion` - staff decide what happens to a suggestion.
 *
 * The vote in the suggestion channel is a signal; this is the decision. Kept as a
 * command rather than automatic at a threshold because "ten thumbs up" is not the
 * same as "a good idea", and a bot that approves on popularity hands the server to
 * whoever can rally the most friends.
 *
 * The command takes a message id, because that is what a staff member has when they
 * are looking at the message: Discord's own "Copy ID" works on the embed. It then
 * reports the score and posts the outcome back into the channel, so the person who
 * made the suggestion gets an answer instead of silence.
 */
import {
  EmbedBuilder,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { announceDecision, scoreSuggestion } from '../services/suggestions.js';

const suggestionAdmin = {
  data: new SlashCommandBuilder()
    .setName('suggestion')
    .setDescription('Approve or decline a suggestion in the suggestions channel')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .setContexts(InteractionContextType.Guild)
    .addStringOption((option) =>
      option.setName('message').setDescription('The suggestion embed: link or message ID').setRequired(true),
    )
    .addStringOption((option) =>
      option
        .setName('decision')
        .setDescription('What happens to it')
        .setRequired(true)
        .addChoices({ name: 'Approve', value: 'approved' }, { name: 'Decline', value: 'denied' }),
    )
    .addStringOption((option) =>
      option.setName('note').setDescription('Optional reason, shown to everyone').setMaxLength(400),
    ),

  async execute(interaction, client) {
    const config = client.store.getGuild(interaction.guild.id);
    const channelId = config.suggestions?.channelId;
    if (!channelId) {
      await interaction.reply({
        content: 'Suggestions are not set up. Pick a channel on the Community page first.',
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    // Accept a full message link as well as a bare id: people paste the link.
    const raw = interaction.options.getString('message', true).trim();
    const idMatch = /(\d{17,20})/.exec(raw);
    if (!idMatch) {
      await interaction.editReply({ content: 'That does not look like a message link or ID.' });
      return;
    }

    const channel = interaction.guild.channels.cache.get(channelId) ?? (await interaction.guild.channels.fetch(channelId).catch(() => null));
    if (!channel?.messages?.fetch) {
      await interaction.editReply({ content: 'I cannot read the suggestions channel any more.' });
      return;
    }

    const message = await channel.messages.fetch(idMatch[1]).catch(() => null);
    if (!message || message.author?.id !== client.user?.id) {
      await interaction.editReply({
        content: 'That message is not a suggestion. Copy the ID of the suggestion embed itself.',
      });
      return;
    }

    const decision = interaction.options.getString('decision', true);
    const note = interaction.options.getString('note') ?? '';
    const settings = config.suggestions ?? {};
    const score = scoreSuggestion(message, { up: settings.upvote, down: settings.downvote });

    const body = message.embeds?.[0]?.description ?? '';
    if (!body) {
      await interaction.editReply({ content: 'That embed has no suggestion text to carry over.' });
      return;
    }

    // The decision is posted in the suggestions channel, not a separate one, so the
    // conversation stays where the idea was made.
    const announced = await announceDecision(channel, {
      body: note ? `${body}\n\n**Note:** ${note}` : body,
      status: decision,
      score,
      by: interaction.user.username,
    });

    // Mark the original so a second staff member does not decide it again.
    const statusEmbed = EmbedBuilder.from(message.embeds[0])
      .setColor(decision === 'approved' ? 0x22c55e : 0xef4444)
      .setFooter({ text: `${decision === 'approved' ? 'Approved' : 'Declined'} by ${interaction.user.username}` });
    await message.edit({ embeds: [statusEmbed] }).catch(() => {});

    client.store.addAudit({
      guildId: interaction.guild.id,
      actorId: interaction.user.id,
      actorTag: interaction.user.tag,
      action: `suggestion-${decision}`,
      detail: `message ${message.id} · ${score.up} up / ${score.down} down`,
    });

    await interaction.editReply({
      content: announced
        ? `Marked as ${decision === 'approved' ? 'approved' : 'declined'}. It was announced in <#${channelId}>.`
        : 'Marked, but I could not post the announcement. Check my permissions in that channel.',
    });
  },
};

export const suggestionCommands = [suggestionAdmin];
