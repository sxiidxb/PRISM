/**
 * `/prism-build` - describe a server and PRISM builds it.
 *
 * The order is the point. Running the command does not immediately ask for a
 * modal: it explains what it is about to ask for, what each channel it will make
 * is for, and what it will not do. Only then does it offer a button that opens the
 * details form. That is slower than a modal-first command, and on purpose - a
 * server build is destructive to look at if it is wrong, so the owner should know
 * what "COMMUNITY" and "#rules" mean before typing anything.
 *
 * The four things that actually change the outcome are the name, what the server
 * is for, roughly how many people will join, and any channels the owner already
 * knows they want. Size is not decoration: a 60-person server with forty channels
 * is unusable, so the plan thins out for small servers and adds rooms for large
 * ones.
 *
 * The builder does not design a logo or set a server icon. Channels, roles,
 * permissions and the messages that wire them together are the job; brand artwork
 * is the owner's.
 *
 * Nothing is created until the owner presses **Build**. The preview and the
 * confirm button are the consent gate, the same way activation is.
 */
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  InteractionContextType,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import { buildBlueprint, planAgainstGuild, planSize, splitChannelList } from '../services/builder.js';

export const BUILD_MODAL_PREFIX = 'prism:build:modal';
export const BUILD_INTRO_PREFIX = 'prism:build:intro';
export const BUILD_CONFIRM_PREFIX = 'prism:build:go';

/** The pending plan, held in memory between the modal and the confirm press. */
const pending = new Map();

function draftKey(guildId, userId) {
  return `${guildId}:${userId}`;
}

export function takeDraft(guildId, userId) {
  const key = draftKey(guildId, userId);
  const draft = pending.get(key) ?? null;
  pending.delete(key);
  return draft;
}

export function peekDraft(guildId, userId) {
  return pending.get(draftKey(guildId, userId)) ?? null;
}

/** Only for tests: seed a draft the way the preview does. */
export function rememberDraft(guildId, userId, draft) {
  pending.set(draftKey(guildId, userId), draft);
  return draft;
}

/** "clips, LFG  #art" -> ['clips', 'lfg', 'art']; anything unusable is dropped. */
export { splitChannelList };

function trim(text, max) {
  const value = String(text ?? '');
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

/**
 * One line per channel, grouped by category.
 *
 * The same helper feeds the "this is what these are for" explanation and the
 * build preview, so the two cannot drift apart.
 */
function channelLines(category, { withTopics = true } = {}) {
  return category.channels
    .map((channel) => {
      const head = `\`#${channel.name}\``;
      return withTopics && channel.topic ? `${head} ${trim(channel.topic, 90)}` : head;
    })
    .join('\n');
}

export function channelPreview(plan) {
  const lines = [];
  for (const category of plan.categories) {
    lines.push(`**${category.name}** ${category.channels.map((channel) => `#${channel.name}`).join(' ')}`);
  }
  if (plan.voiceChannels.length) {
    lines.push(`**VOICE** ${plan.voiceChannels.map((voice) => voice.name).join(' · ')}`);
  }
  return lines.join('\n').slice(0, 1000);
}

/**
 * What the command says before it asks for anything.
 *
 * Built from a full-size plan so the glossary lists every channel the builder can
 * make, and says plainly that a smaller server gets fewer of them. Overclaiming
 * here would make the later preview look like a downgrade.
 */
export function detailsPayload(guild, { purpose = 'auto' } = {}) {
  const full = buildBlueprint({ name: guild?.name ?? 'this server', members: 5000, purpose: purpose === 'auto' ? undefined : purpose });
  const sizes = [
    'Under 250 members: the core channels only, no extras.',
    '250 to 2,000: adds #suggestions and #counting, plus an AFK voice room.',
    'Over 2,000: also adds #clips and #introductions, and verification in #roles.',
  ].join('\n');

  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle(`Set up ${guild?.name ?? 'your server'}`)
    .setDescription(
      [
        'I will ask for four details, show you the full plan, and only build it when you press **Build**.',
        '',
        '**1. The server name**, so the titles, welcome and rules read properly.',
        '**2. What the server is for** in a sentence, in your own words. A coding server gets #dev-help; a gaming server gets #lfg.',
        '**3. Roughly how many members** you expect. This decides how much the server gets.',
        '**4. Any channels you already know you want**, separated by commas. Leave it blank and I will choose.',
        '',
        '**The roles it makes:** Admin, Moderator, Staff, Member, Muted, and a Resources role when the description calls for one.',
        '',
        '**It also sets:** who can see the staff category, which channels are read-only, the ticket panel, the welcome message, the moderation log, and the rules text.',
      ].join('\n'),
    )
    .addFields(
      ...full.categories.map((category) => ({
        name: category.name,
        value: channelLines(category),
      })),
      ...(full.voiceChannels.length
        ? [{ name: 'VOICE', value: full.voiceChannels.map((voice) => voice.name).map((name) => `\`${name}\``).join(' ') }]
        : []),
      { name: 'How size changes it', value: sizes },
      {
        name: 'What it does not do',
        value:
          'It does not make a logo or set a server icon, and it does not post messages as you. Branding stays yours.',
      },
    )
    .setFooter({ text: 'Nothing is created until you confirm the preview.' });

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`${BUILD_INTRO_PREFIX}:${purpose || 'auto'}`)
      .setLabel('Enter the details')
      .setStyle(ButtonStyle.Primary),
  );

  return { embeds: [embed], components: [row], flags: MessageFlags.Ephemeral };
}

/**
 * The plan, with enough explanation to be judged.
 *
 * Every channel carries its topic, because a list of names is not enough to say
 * yes to. Failures are the owner's to see before pressing anything.
 */
export function previewPayload(plan, guild = null) {
  const size = planSize(plan);
  const against = guild ? planAgainstGuild(plan, guild) : null;

  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle(`Build preview - ${plan.name}`)
    .setDescription(plan.summary)
    .addFields(
      { name: 'Purpose', value: plan.purpose.label, inline: true },
      { name: 'Size', value: plan.size.label, inline: true },
      {
        name: 'What gets made',
        value: `${size.roles} roles · ${size.channels} channels · ${size.messages} posted messages`,
        inline: true,
      },
      ...plan.categories.map((category) => ({
        name: category.name,
        value: channelLines(category),
      })),
    );

  if (plan.voiceChannels.length) {
    embed.addFields({
      name: 'VOICE',
      value: plan.voiceChannels.map((voice) => voice.name).map((name) => `\`${name}\``).join(' '),
    });
  }

  embed.addFields(
    {
      name: 'Roles',
      value: plan.roles.map((role) => `**${role.name}** ${trim(role.note, 90)}`).join('\n').slice(0, 1000),
    },
    {
      name: 'Permissions',
      value: [
        'Staff category is hidden from everyone else.',
        'Information channels are read-only for members.',
        'The Muted role denies sending messages, reacting and speaking.',
        plan.features.verification
          ? 'New members get the Member role from the verification panel in #roles.'
          : 'New members get the Member role on join.',
      ].join('\n'),
    },
  );

  const extras = [];
  if (plan.features.tickets) extras.push('Ticket panel and staff category');
  if (plan.features.welcome) extras.push('Welcome message');
  if (plan.features.logs) extras.push('Moderation log channel');
  if (plan.features.verification) extras.push('Verification panel');
  if (plan.resourceRoleName) extras.push(`\`${plan.resourceRoleName}\` role for the leave rule`);
  extras.push('Rules text PRISM can enforce');
  if (extras.length) embed.addFields({ name: 'Also wired up', value: extras.join(' · ') });

  embed.setFooter({
    text: against
      ? `${against.newRoles} new roles, ${against.newChannels} new channels. Existing names are reused, not duplicated.`
      : 'Existing names are reused, not duplicated.',
  });

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`${BUILD_CONFIRM_PREFIX}:yes:${Date.now().toString(36)}`)
      .setLabel('Build this server')
      .setStyle(ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId(`${BUILD_CONFIRM_PREFIX}:no:${Date.now().toString(36)}`)
      .setLabel('Cancel')
      .setStyle(ButtonStyle.Secondary),
  );

  return { embeds: [embed], components: [row], flags: MessageFlags.Ephemeral };
}

function detailsModal({ name = '', about = '', members = '', channels = '', purpose = 'auto' } = {}) {
  return new ModalBuilder()
    .setCustomId(`${BUILD_MODAL_PREFIX}:${purpose || 'auto'}`)
    .setTitle('Server details')
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('name')
          .setLabel('Server name')
          .setStyle(TextInputStyle.Short)
          .setMaxLength(100)
          .setRequired(true)
          .setValue(name)
          .setPlaceholder('Quiet Corner'),
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('about')
          .setLabel('What is the server for?')
          .setStyle(TextInputStyle.Paragraph)
          .setMaxLength(300)
          .setRequired(true)
          .setValue(about)
          .setPlaceholder('A coding server for Lua scripts, with resources and paid help'),
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('members')
          .setLabel('Roughly how many people will join?')
          .setStyle(TextInputStyle.Short)
          .setMaxLength(12)
          .setRequired(true)
          .setValue(members)
          .setPlaceholder('400'),
      ),
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId('channels')
          .setLabel('Any channels you want? (commas, optional)')
          .setStyle(TextInputStyle.Paragraph)
          .setMaxLength(300)
          .setRequired(false)
          .setValue(channels)
          .setPlaceholder('clips, lfg, art-showcase'),
      ),
    );
}

/** Build a plan from the four answers. Shared by the modal and the slash options. */
function planFrom({ name, about, members, purpose, channels }) {
  return buildBlueprint({
    name,
    description: about,
    members,
    purpose: purpose === 'auto' ? undefined : purpose,
    extraChannels: splitChannelList(channels),
  });
}

const build = {
  data: new SlashCommandBuilder()
    .setName('prism-build')
    .setDescription('Set up roles, channels and permissions. Shows the plan before building')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild)
    .addStringOption((option) =>
      option
        .setName('name')
        .setDescription('Server name, if you want to set it up in one go')
        .setMaxLength(100),
    )
    .addStringOption((option) =>
      option
        .setName('about')
        .setDescription('What the server is for')
        .setMaxLength(300),
    )
    .addIntegerOption((option) =>
      option
        .setName('members')
        .setDescription('Roughly how many people will be in it')
        .setMinValue(1)
        .setMaxValue(10_000_000),
    )
    .addStringOption((option) =>
      option
        .setName('channels')
        .setDescription('Channels you already know you want, separated by commas')
        .setMaxLength(300),
    )
    .addStringOption((option) =>
      option
        .setName('purpose')
        .setDescription('Pick the closest match instead of letting PRISM guess')
        .addChoices(
          { name: 'Coding or scripting', value: 'coding' },
          { name: 'Gaming', value: 'gaming' },
          { name: 'Education or tutoring', value: 'education' },
          { name: 'Business or clients', value: 'business' },
          { name: 'Art or design', value: 'art' },
          { name: 'Music', value: 'music' },
          { name: 'General community', value: 'community' },
        ),
    ),

  async execute(interaction) {
    const guild = interaction.guild;

    const name = interaction.options.getString('name')?.trim();
    const about = interaction.options.getString('about')?.trim();
    const members = interaction.options.getInteger('members');
    const channels = interaction.options.getString('channels')?.trim() ?? '';
    const purpose = interaction.options.getString('purpose') ?? 'auto';

    // Missing anything: explain the job, then let them open the form. Answering
    // immediately also keeps the three-second acknowledgement honest.
    if (!name || !about || !members) {
      await interaction.reply(detailsPayload(guild, { purpose }));
      return;
    }

    const plan = planFrom({ name, about, members, purpose, channels });
    pending.set(draftKey(guild.id, interaction.user.id), { plan });
    await interaction.reply(previewPayload(plan, guild));
  },
};

/** The "Enter the details" button: opens the form, prefilled where possible. */
export async function handleBuildIntro(interaction) {
  const [, , , purposeTag] = interaction.customId.split(':');
  await interaction.showModal(detailsModal({ purpose: purposeTag || 'auto' }));
}

/** The modal submit handler, called from the interaction router. */
export async function handleBuildModal(interaction) {
  const guild = interaction.guild;
  const [, , , purposeTag] = interaction.customId.split(':');
  const purpose = purposeTag && purposeTag !== 'auto' ? purposeTag : 'auto';

  const name = interaction.fields.getTextInputValue('name').trim();
  const about = interaction.fields.getTextInputValue('about').trim();
  const membersRaw = interaction.fields.getTextInputValue('members').trim();
  const channels = interaction.fields.getTextInputValue('channels')?.trim() ?? '';
  const members = Number(membersRaw.replace(/[^\d]/g, ''));

  // A number is required for the size decision, and a typo here would silently
  // build the wrong scale. Say so instead of guessing.
  if (!Number.isFinite(members) || members <= 0) {
    await interaction.reply({
      content: `"${membersRaw}" is not a number of people. Run /prism-build again and put something like \`400\`.`,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const plan = planFrom({ name, about, members, purpose, channels });
  pending.set(draftKey(guild.id, interaction.user.id), { plan });
  await interaction.reply(previewPayload(plan, guild));
}

/** The confirm/cancel button handler. */
export async function handleBuildButton(interaction, client, decision) {
  const guild = interaction.guild;

  if (decision === 'no') {
    pending.delete(draftKey(guild.id, interaction.user.id));
    await interaction.update({
      embeds: [
        new EmbedBuilder()
          .setColor(0x95a5a6)
          .setTitle('Cancelled')
          .setDescription('Nothing was created. Run `/prism-build` again whenever you want.'),
      ],
      components: [],
    });
    return;
  }

  const draft = takeDraft(guild.id, interaction.user.id);
  if (!draft) {
    await interaction.update({
      embeds: [
        new EmbedBuilder()
          .setColor(0xf59e0b)
          .setTitle('This preview has expired')
          .setDescription('Previews are kept in memory only. Run `/prism-build` again - nothing was created.'),
      ],
      components: [],
    });
    return;
  }

  // Building touches dozens of objects, so acknowledge with an editable message
  // and report progress into it. A deferral alone would leave a blank
  // "thinking..." for as long as Discord allows.
  await interaction.update({
    embeds: [
      new EmbedBuilder()
        .setColor(0x5865f2)
        .setTitle(`Building ${draft.plan.name}...`)
        .setDescription(
          [
            'Creating roles first, then categories, then channels, then the messages.',
            'This takes about a minute. The message below updates when it finishes.',
          ].join('\n'),
        ),
    ],
    components: [],
  });

  const { applyBlueprint } = await import('../services/builderApply.js');
  const result = await applyBlueprint({
    client,
    guild,
    plan: draft.plan,
    actor: { id: interaction.user.id, tag: interaction.user.tag },
  });

  const done = result.steps.filter((step) => step.ok).length;
  const failed = result.steps.filter((step) => !step.ok);

  const embed = new EmbedBuilder()
    .setColor(failed.length ? 0xf59e0b : 0x22c55e)
    .setTitle(failed.length ? `Built ${draft.plan.name}, with ${failed.length} problem(s)` : `${draft.plan.name} is ready`)
    .setDescription(
      [
        `${done} step${done === 1 ? '' : 's'} completed.`,
        result.wired.length ? `Wired up: ${result.wired.join(', ')}.` : null,
        '',
        '**Next:** open the dashboard, check the roles, then confirm the rules PRISM read from the new #rules channel.',
      ]
        .filter((line) => line !== null)
        .join('\n'),
    )
    .setFooter({ text: 'Every step is listed below. Anything reused already existed and was left alone.' });

  if (failed.length) {
    embed.addFields({
      name: 'Not done',
      value: failed
        .slice(0, 10)
        .map((step) => `- ${step.label}${step.detail ? ` - ${step.detail}` : ''}`)
        .join('\n')
        .slice(0, 1000),
    });
  }

  const io = await import('../config.js').catch(() => null);
  const link = io?.env?.dashboardBaseUrl ? `${io.env.dashboardBaseUrl.replace(/\/+$/, '')}/g/${guild.id}` : null;
  if (link) embed.addFields({ name: 'Dashboard', value: link });

  await interaction.editReply({ embeds: [embed], components: [] }).catch(() => {});
}

export default build;
