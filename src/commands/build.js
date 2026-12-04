/**
 * `/prism-build` - describe a server and PRISM builds it.
 *
 * The flow is short on purpose. A slash command opens one modal asking the three
 * things that actually change the outcome - the name, what the server is for, and
 * roughly how many people it will hold - and then shows the plan before touching
 * anything. Size is not decoration: a 60-person server with forty channels is
 * unusable, so the plan thins out for small servers and adds rooms for large ones.
 *
 * The icon is drawn from the name (see `services/icon.js`). There is no image
 * model in this project, so the choice is a deliberate monogram or a stock image
 * unrelated to the server. If the owner already has a logo, the `logo` option
 * takes a link to it and that is used instead.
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
import { buildBlueprint, planAgainstGuild, planSize } from '../services/builder.js';

export const BUILD_MODAL_PREFIX = 'prism:build:modal';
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

/** A short, readable list of the channels, grouped by category. */
function channelPreview(plan) {
  const lines = [];
  for (const category of plan.categories) {
    const names = category.channels.map((channel) => `#${channel.name}`);
    lines.push(`**${category.name}** ${names.join(' ')}`);
  }
  if (plan.voiceChannels.length) {
    lines.push(`**VOICE** ${plan.voiceChannels.map((voice) => voice.name).join(' · ')}`);
  }
  return lines.join('\n').slice(0, 1000);
}

export function previewPayload(plan, guild = null) {
  const size = planSize(plan);
  const against = guild ? planAgainstGuild(plan, guild) : null;

  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle(`Build preview — ${plan.name}`)
    .setDescription(plan.summary)
    .addFields(
      { name: 'Purpose', value: plan.purpose.label, inline: true },
      { name: 'Size', value: plan.size.label, inline: true },
      {
        name: 'What gets made',
        value: `${size.roles} roles · ${size.channels} channels · ${size.messages} posted messages`,
        inline: true,
      },
      { name: 'Structure', value: channelPreview(plan) },
      {
        name: 'Roles',
        value: plan.roles.map((role) => role.name).join(' · ').slice(0, 500),
      },
    )
    .setFooter({
      text: against
        ? `${against.newRoles} new roles, ${against.newChannels} new channels. Existing names are reused, not duplicated.`
        : 'Existing names are reused, not duplicated.',
    });

  if (plan.features.tickets) {
    embed.addFields({
      name: 'Also wired up',
      value: [
        'Ticket panel and staff category',
        plan.features.welcome ? 'Welcome message' : null,
        plan.features.logs ? 'Moderation log channel' : null,
        plan.features.verification ? 'Verification panel' : null,
        plan.resourceRoleName ? `\`${plan.resourceRoleName}\` role for the leave rule` : null,
        'Rules text PRISM can enforce',
      ]
        .filter(Boolean)
        .join(' · '),
    });
  }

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

const build = {
  data: new SlashCommandBuilder()
    .setName('prism-build')
    .setDescription('Describe a server and PRISM builds the roles, channels and tickets')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .setContexts(InteractionContextType.Guild)
    .addStringOption((option) =>
      option
        .setName('name')
        .setDescription('Server name. The icon is drawn from this.')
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
    )
    .addStringOption((option) =>
      option
        .setName('logo')
        .setDescription('Optional: a link to a logo you already have (PNG or JPG)')
        .setMaxLength(400),
    ),

  async execute(interaction) {
    const guild = interaction.guild;

    // Asked for straight away, before any thinking: the build can take longer
    // than three seconds and an unacknowledged command looks broken.
    const name = interaction.options.getString('name')?.trim();
    const about = interaction.options.getString('about')?.trim();
    const members = interaction.options.getInteger('members');
    const purpose = interaction.options.getString('purpose') ?? undefined;

    // Missing the basics: ask. A modal is better than forcing everything onto
    // one slash line, which is unreadable on mobile.
    if (!name || !about || !members) {
      const modal = new ModalBuilder()
        .setCustomId(`${BUILD_MODAL_PREFIX}:${purpose ?? 'auto'}`)
        .setTitle('Build a server');

      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('name')
            .setLabel('Server name')
            .setStyle(TextInputStyle.Short)
            .setMaxLength(100)
            .setRequired(true)
            .setValue(name ?? ''),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('about')
            .setLabel('What is the server for?')
            .setStyle(TextInputStyle.Paragraph)
            .setMaxLength(300)
            .setRequired(true)
            .setPlaceholder('A coding server for Lua scripts, with resources and paid help')
            .setValue(about ?? ''),
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('members')
            .setLabel('Roughly how many people will join?')
            .setStyle(TextInputStyle.Short)
            .setMaxLength(12)
            .setRequired(true)
            .setPlaceholder('400')
            .setValue(members ? String(members) : ''),
        ),
      );

      await interaction.showModal(modal);
      return;
    }

    const plan = buildBlueprint({ name, description: about, members, purpose });
    pending.set(draftKey(guild.id, interaction.user.id), { plan, purpose, logo: interaction.options.getString('logo') });

    await interaction.reply(previewPayload(plan, guild));
  },
};

/** The modal submit handler, called from the interaction router. */
export async function handleBuildModal(interaction, client) {
  const guild = interaction.guild;
  const [, , , purposeTag] = interaction.customId.split(':');
  const purpose = purposeTag && purposeTag !== 'auto' ? purposeTag : undefined;

  const name = interaction.fields.getTextInputValue('name').trim();
  const about = interaction.fields.getTextInputValue('about').trim();
  const membersRaw = interaction.fields.getTextInputValue('members').trim();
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

  const plan = buildBlueprint({ name, description: about, members, purpose });
  pending.set(draftKey(guild.id, interaction.user.id), { plan, purpose, logo: null });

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
          .setDescription('Previews are kept in memory only. Run `/prism-build` again — nothing was created.'),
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
    icon: !draft.logo,
  });

  // A logo the owner supplied beats the monogram: it is the actual brand.
  if (draft.logo) {
    const me = guild.members.me;
    if (me?.permissions.has(PermissionFlagsBits.ManageGuild)) {
      try {
        const response = await fetch(draft.logo, { signal: AbortSignal.timeout(10_000) });
        if (!response.ok) throw new Error(`Logo link answered ${response.status}`);
        const type = response.headers.get('content-type') ?? '';
        if (!/image\/(png|jpe?g)/i.test(type)) throw new Error('That link is not a PNG or JPG image');
        const buffer = Buffer.from(await response.arrayBuffer());
        if (buffer.length > 8 * 1024 * 1024) throw new Error('That image is larger than 8 MB');
        await guild.setIcon(buffer, 'PRISM server build: logo supplied by the owner');
        result.steps.push({ ok: true, label: 'Set your logo as the server icon' });
      } catch (err) {
        result.steps.push({ ok: false, label: 'Could not use that logo', detail: err.message });
        // Fall back to the monogram rather than leaving the default icon, which
        // would look like the build gave up.
        try {
          await guild.setIcon(
            (await import('../services/icon.js')).renderMonogramPng({ name: draft.plan.name, size: 512 }),
            'PRISM server build: monogram fallback',
          );
          result.steps.push({ ok: true, label: 'Used the monogram instead' });
        } catch {
          /* the failure above already explains itself */
        }
      }
    }
  }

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
        .map((step) => `• ${step.label}${step.detail ? ` — ${step.detail}` : ''}`)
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
