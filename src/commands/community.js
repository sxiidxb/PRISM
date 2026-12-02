import {
  EmbedBuilder,
  InteractionContextType,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';

const POLL_EMOJI = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣'];

const poll = {
  data: new SlashCommandBuilder()
    .setName('poll')
    .setDescription('Start a quick reaction poll')
    .setContexts(InteractionContextType.Guild)
    .addStringOption((option) =>
      option.setName('question').setDescription('What are you asking?').setRequired(true).setMaxLength(250),
    )
    .addStringOption((option) =>
      option.setName('option1').setDescription('First choice').setRequired(true).setMaxLength(80),
    )
    .addStringOption((option) => option.setName('option2').setDescription('Second choice').setRequired(true).setMaxLength(80))
    .addStringOption((option) => option.setName('option3').setDescription('Third choice').setMaxLength(80))
    .addStringOption((option) => option.setName('option4').setDescription('Fourth choice').setMaxLength(80))
    .addStringOption((option) => option.setName('option5').setDescription('Fifth choice').setMaxLength(80)),
  async execute(interaction) {
    const question = interaction.options.getString('question', true);
    const options = [1, 2, 3, 4, 5]
      .map((index) => interaction.options.getString(`option${index}`))
      .filter(Boolean);

    const embed = new EmbedBuilder()
      .setColor(0x22c55e)
      .setTitle(question)
      .setDescription(options.map((option, index) => `${POLL_EMOJI[index]} ${option}`).join('\n'))
      .setFooter({ text: `Poll by ${interaction.user.tag}` });

    const message = await interaction.reply({ embeds: [embed], fetchReply: true });
    for (const emoji of POLL_EMOJI.slice(0, options.length)) {
      await message.react(emoji).catch(() => {});
    }
  },
};

const announce = {
  data: new SlashCommandBuilder()
    .setName('announce')
    .setDescription('Post a clean announcement embed')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild)
    .addChannelOption((option) =>
      option.setName('channel').setDescription('Where to post it').setRequired(true),
    )
    .addStringOption((option) =>
      option.setName('message').setDescription('Announcement body').setRequired(true).setMaxLength(4000),
    )
    .addStringOption((option) => option.setName('title').setDescription('Announcement title').setMaxLength(200)),
  async execute(interaction) {
    const channel = interaction.options.getChannel('channel', true);
    const message = interaction.options.getString('message', true);
    const title = interaction.options.getString('title');

    if (!channel.isTextBased?.()) {
      await interaction.reply({ content: 'Pick a text channel.', flags: MessageFlags.Ephemeral });
      return;
    }

    const embed = new EmbedBuilder()
      .setColor(0x22c55e)
      .setDescription(message)
      .setFooter({ text: interaction.guild.name, iconURL: interaction.guild.iconURL() ?? undefined })
      .setTimestamp();
    if (title) embed.setTitle(title);

    try {
      await channel.send({ embeds: [embed] });
    } catch {
      await interaction.reply({
        content: `I cannot post in <#${channel.id}>. Check my permissions there.`,
        flags: MessageFlags.Ephemeral,
      });
      return;
    }

    await interaction.reply({ content: `Announcement posted in <#${channel.id}>.`, flags: MessageFlags.Ephemeral });
  },
};

export const communityCommands = [poll, announce];
