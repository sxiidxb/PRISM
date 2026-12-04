/**
 * Building a server from a description.
 *
 * The shape of this file is deliberate: `buildBlueprint` is pure. Given a name, a
 * short description and a rough member count, it returns a complete plan - every
 * role, category, channel, permission overwrite, the rules text, where the ticket
 * panel goes - with no Discord client anywhere near it. That means the dashboard
 * can show the exact plan, and a test can assert on it, before a single channel is
 * created.
 *
 * `applyBlueprint` is the only part that talks to Discord, and it is written to be
 * safe to run twice: anything whose name already exists is skipped, and the
 * Discord-side ids it collects are written back onto the guild config so tickets,
 * logs, welcome and rules all point at the right places afterwards.
 *
 * What this deliberately does not do: it does not pretend to design a brand. The
 * description steers which *channels* exist (a coding server gets #dev-help, a
 * gaming server gets #clips), and anything the owner names is added verbatim. A
 * logo or a server icon is not part of the job.
 */

/**
 * The purposes the builder understands, and what each one adds on top of the
 * shared skeleton.
 *
 * `keywords` is matched against the owner's description, first hit wins. Every
 * purpose still gets the full information/community/staff skeleton, so the
 * result is a real server rather than a themed fragment.
 */
export const PURPOSES = [
  {
    key: 'coding',
    label: 'Coding or scripting',
    keywords: ['code', 'coding', 'script', 'scripts', 'dev', 'developer', 'programming', 'python', 'javascript', 'lua', 'plugins', 'assets', 'leaks', 'resources'],
    channels: [
      { name: 'dev-help', topic: 'Ask for help with your code. Paste the error, not just the question.' },
      { name: 'showcase', topic: 'Finished projects, plugins and scripts.' },
      { name: 'snippets', topic: 'Useful snippets, kept short and explained.' },
    ],
    voice: ['Dev Room'],
    // This is the one that unlocks the leave-for-resources rule out of the box.
    resourceRole: 'Resources',
  },
  {
    key: 'gaming',
    label: 'Gaming',
    keywords: ['game', 'gaming', 'clan', 'esports', 'minecraft', 'roblox', 'valorant', 'fortnite', 'fivem', 'rust', 'server'],
    channels: [
      { name: 'clips', topic: 'Your best clips. Keep it to one per day.' },
      { name: 'lfg', topic: 'Looking for a group? Post the game, the platform and your timezone.' },
      { name: 'game-news', topic: 'Patches, updates and news.' },
    ],
    voice: ['Game Night', 'Squad Two'],
    resourceRole: null,
  },
  {
    key: 'education',
    label: 'Education or tutoring',
    keywords: ['school', 'study', 'tutor', 'course', 'courses', 'learn', 'learning', 'homework', 'exam', 'university', 'students'],
    channels: [
      { name: 'study-help', topic: 'One question per message, and say what you have already tried.' },
      { name: 'notes', topic: 'Share notes and summaries. Credit the author.' },
      { name: 'resources', topic: 'Books, links and tooling worth keeping.' },
    ],
    voice: ['Study Hall'],
    resourceRole: 'Resources',
  },
  {
    key: 'business',
    label: 'Business or clients',
    keywords: ['business', 'client', 'clients', 'shop', 'store', 'sell', 'selling', 'agency', 'freelance', 'commission', 'commissions', 'service', 'services'],
    channels: [
      { name: 'services', topic: 'What the team offers, with prices and turnaround times.' },
      { name: 'portfolio', topic: 'Past work and testimonials.' },
      { name: 'order-here', topic: 'Read #services first, then open a ticket to order.' },
    ],
    voice: ['Client Call'],
    resourceRole: null,
  },
  {
    key: 'art',
    label: 'Art or design',
    keywords: ['art', 'artist', 'design', 'drawing', 'illustration', 'graphics', 'photoshop', 'render', '3d'],
    channels: [
      { name: 'art', topic: 'Your work. Constructive feedback only.' },
      { name: 'feedback', topic: 'Ask before giving a full critique.' },
      { name: 'requests', topic: 'Open requests, with references and deadlines.' },
    ],
    voice: ['Studio'],
    resourceRole: null,
  },
  {
    key: 'music',
    label: 'Music',
    keywords: ['music', 'beats', 'producer', 'producing', 'song', 'songs', 'rap', 'singing', 'audio'],
    channels: [
      { name: 'beats', topic: 'Uploads and collabs.' },
      { name: 'feedback', topic: 'Say what you want feedback on.' },
      { name: 'collab', topic: 'Find a vocalist, a producer or a mix engineer.' },
    ],
    voice: ['Listening Room', 'Studio'],
    resourceRole: null,
  },
  {
    key: 'community',
    label: 'General community',
    keywords: ['community', 'friends', 'hangout', 'chill', 'social', 'chat', 'fun', 'memes'],
    channels: [
      { name: 'media', topic: 'Photos, videos and anything worth sharing.' },
      { name: 'suggestions', topic: 'Ideas for the server. Upvote what you like.' },
    ],
    voice: ['Lounge'],
    resourceRole: null,
  },
];

/** Size is a real input: a 60-person server with 40 channels is unusable. */
export const SIZE_TIERS = [
  { key: 'small', label: 'Under 250 people', min: 0, max: 250, extras: 0 },
  { key: 'medium', label: '250 to 2,000 people', min: 250, max: 2000, extras: 1 },
  { key: 'large', label: 'Over 2,000 people', min: 2000, max: Infinity, extras: 2 },
];

export function sizeTier(count) {
  const n = Number(count);
  if (!Number.isFinite(n) || n <= 0) return SIZE_TIERS[0];
  return SIZE_TIERS.find((tier) => n >= tier.min && n < tier.max) ?? SIZE_TIERS[SIZE_TIERS.length - 1];
}

/**
 * "clips, LFG  #art" -> ['clips', 'lfg', 'art'].
 *
 * Lives here, not in the command, because both the slash command and the
 * dashboard collect the same free text and the two must clean it identically.
 */
export function splitChannelList(raw) {
  return (Array.isArray(raw) ? raw : String(raw ?? '').split(/[\n,]+/))
    .map((entry) =>
      String(entry ?? '')
        .trim()
        .replace(/^#+/, '')
        .toLowerCase()
        .replace(/\s+/g, '-')
        .replace(/[^a-z0-9-_]/g, '')
        .replace(/^-+|-+$/g, '')
        .slice(0, 90),
    )
    .filter(Boolean);
}

/** Pick a purpose from free text. Falls through to a general community. */
export function guessPurpose(text) {
  const haystack = String(text ?? '').toLowerCase();
  if (!haystack.trim()) return PURPOSES.find((purpose) => purpose.key === 'community');

  let best = null;
  let bestScore = 0;
  for (const purpose of PURPOSES) {
    let score = 0;
    for (const keyword of purpose.keywords) {
      if (haystack.includes(keyword)) score += keyword.length >= 6 ? 2 : 1;
    }
    if (score > bestScore) {
      best = purpose;
      bestScore = score;
    }
  }
  return best ?? PURPOSES.find((purpose) => purpose.key === 'community');
}

/**
 * The rules the builder writes into the new server.
 *
 * These are not decoration: every line that maps to something PRISM can enforce
 * is worded so the rules reader recognises it, which means a freshly built server
 * can be confirmed on the Rules page in one click instead of reading nothing.
 *
 * The resources line is included whenever a resources role exists, because that
 * pairing is the whole point of the role.
 */
export function blueprintRules({ name, purpose, hasResourceRole }) {
  const lines = [
    '**1.** Be respectful. No harassment, hate speech, slurs or starting drama.',
    '**2.** No NSFW or explicit content anywhere in the server, including profile pictures and file names.',
    '**3.** No advertising, selling or DM soliciting without permission from staff.',
    '**4.** No spam, flooding or mass mentions. Keep it to one message.',
    '**5.** No links or invites unless a staff member has approved them.',
    '**6.** Follow staff instructions. If you disagree with a decision, open a ticket instead of arguing in chat.',
  ];

  if (hasResourceRole) {
    lines.push(
      '**7.** If you take the resources and then leave the server for them, you will be banned and cannot rejoin.',
    );
  }

  if (purpose?.key === 'business') {
    lines.push('**8.** Orders go through a ticket. A quote in chat is not an order.');
  }

  lines.push(
    `\nBy staying in **${name}** you agree to these rules. Breaking them can mean a warning, a timeout, a kick or a ban.`,
  );

  return lines.join('\n');
}

/**
 * Build the plan.
 *
 * @param {object} input
 * @param {string} input.name          server name
 * @param {string} [input.description] one or two sentences about the server
 * @param {number} [input.members]     rough member count, used to judge scale
 * @param {string} [input.purpose]     a PURPOSES key, or free text to guess from
 * @param {string[]} [input.extraChannels] channel names the owner asked for by hand
 * @param {object} [input.features]    { tickets, resources, welcome, logs, voice, verification }
 */
export function buildBlueprint(input = {}) {
  const name = String(input.name ?? '').trim().slice(0, 100) || 'New Server';
  const description = String(input.description ?? '').trim().slice(0, 300);
  const members = Number(input.members) || 0;
  const tier = sizeTier(members);

  // Names the owner typed. Cleaned here as well as in the command, because this
  // function is the only way a plan is made and the dashboard calls it directly.
  // A name that collides with a channel the plan already has is dropped rather
  // than created twice - the dedupe below does that.
  const requested = splitChannelList(Array.isArray(input.extraChannels) ? input.extraChannels : []);

  const purpose =
    PURPOSES.find((entry) => entry.key === input.purpose) ?? guessPurpose(`${input.purpose ?? ''} ${description}`);

  const features = {
    tickets: true,
    welcome: true,
    logs: true,
    voice: true,
    verification: input.members > 500,
    resources: Boolean(purpose.resourceRole),
    ...(input.features ?? {}),
  };

  const resourceRoleName = features.resources ? purpose.resourceRole ?? 'Resources' : null;

  // ---------------------------------------------------------------- roles
  const roles = [
    {
      key: 'admin',
      name: 'Admin',
      color: '#e74c3c',
      hoist: true,
      mentionable: false,
      permissions: ['Administrator'],
      note: 'Full control. Give this to people you trust completely.',
    },
    {
      key: 'moderator',
      name: 'Moderator',
      color: '#3498db',
      hoist: true,
      mentionable: true,
      permissions: [
        'ViewAuditLog',
        'KickMembers',
        'BanMembers',
        'ManageMessages',
        'ModerateMembers',
        'ManageNicknames',
        'ReadMessageHistory',
      ],
      note: 'Day-to-day moderation, without the ability to change the server.',
    },
    {
      key: 'staff',
      name: 'Staff',
      color: '#9b59b6',
      hoist: true,
      mentionable: true,
      permissions: ['ManageMessages', 'ReadMessageHistory', 'AddReactions'],
      note: 'Sees tickets and the staff channels.',
    },
    {
      key: 'member',
      name: 'Member',
      color: '#2ecc71',
      hoist: false,
      mentionable: false,
      permissions: [],
      note: 'Given on join, or after verification if that is on.',
    },
  ];

  if (resourceRoleName) {
    roles.push({
      key: 'resources',
      name: resourceRoleName,
      color: '#f1c40f',
      hoist: false,
      mentionable: false,
      permissions: [],
      note: 'Marks who has taken the resources. Leaving while holding it is the ban rule.',
    });
  }

  roles.push({
    key: 'muted',
    name: 'Muted',
    color: '#95a5a6',
    hoist: false,
    mentionable: false,
    permissions: [],
    denyInText: ['SendMessages', 'AddReactions', 'Speak'],
    note: 'Used by timeouts and by staff who prefer a role over a timeout.',
  });

  // ------------------------------------------------------------ categories
  //
  // Names the owner typed go into COMMUNITY, but a plan cannot contain the same
  // channel twice. The dedupe below the array keeps the first occurrence, so a
  // typed "rules" is dropped in favour of the real #rules at the top.
  const ownerChannels = requested;

  const everyoneReadOnly = [
    { target: 'everyone', allow: ['ViewChannel', 'ReadMessageHistory'], deny: ['SendMessages', 'AddReactions'] },
    { target: 'staff', allow: ['SendMessages', 'AddReactions'] },
    { target: 'moderator', allow: ['SendMessages', 'AddReactions'] },
  ];

  const categories = [
    {
      key: 'info',
      name: 'INFORMATION',
      channels: [
        {
          key: 'welcome',
          name: 'welcome',
          topic: `Welcome to ${name}. Start here.`,
          readOnly: true,
          body: features.welcome ? 'welcome' : null,
        },
        {
          key: 'rules',
          name: 'rules',
          topic: 'Read before posting. These are enforced.',
          readOnly: true,
          body: 'rules',
        },
        {
          key: 'announcements',
          name: 'announcements',
          topic: 'Server news and updates.',
          readOnly: true,
        },
        {
          key: 'roles',
          name: 'roles',
          topic: 'Pick the roles you want.',
          readOnly: true,
          body: features.verification ? 'verify' : null,
        },
      ],
      overwrites: everyoneReadOnly,
    },
    {
      key: 'community',
      name: 'COMMUNITY',
      channels: [
        { key: 'general', name: 'general', topic: description || 'Say hello.' },
        { key: 'off-topic', name: 'off-topic', topic: 'Anything that does not fit elsewhere.' },
        ...purpose.channels.map((channel, index) => ({ key: `purpose-${index}`, ...channel })),
        // Channels the owner asked for by name sit after the purpose ones, with a
        // generic topic: inventing a description for a channel we do not understand
        // would be worse than leaving it for the owner to write.
        ...ownerChannels.map((channelName, index) => ({
          key: `owner-${index}`,
          name: channelName,
          topic: null,
        })),
        { key: 'suggestions', name: 'suggestions', topic: 'Ideas for the server.', extra: true },
        { key: 'counting', name: 'counting', topic: 'Count up, one number per message.', extra: true },
      ],
      overwrites: [],
    },
    {
      key: 'support',
      name: 'SUPPORT',
      channels: [
        {
          key: 'ticket-panel',
          name: 'open-a-ticket',
          topic: 'Press the button to talk to staff privately.',
          readOnly: true,
          body: features.tickets ? 'ticket-panel' : null,
        },
        { key: 'faq', name: 'faq', topic: 'Answers to the questions staff get most.', readOnly: true },
      ],
      overwrites: [],
    },
    {
      key: 'staff',
      name: 'STAFF',
      channels: [
        { key: 'staff-chat', name: 'staff-chat', topic: 'Internal. Assume everything here is private.' },
        { key: 'mod-log', name: 'mod-log', topic: 'PRISM posts moderation cases here.', readOnly: true },
        { key: 'tickets', name: 'tickets', topic: 'Ticket transcripts and notes.', readOnly: true },
      ],
      overwrites: [
        { target: 'everyone', deny: ['ViewChannel'] },
        { target: 'staff', allow: ['ViewChannel', 'SendMessages', 'ReadMessageHistory'] },
        { target: 'moderator', allow: ['ViewChannel', 'SendMessages', 'ReadMessageHistory'] },
        { target: 'admin', allow: ['ViewChannel', 'SendMessages', 'ReadMessageHistory'] },
      ],
    },
  ];

  // One channel name, once. The typed list can collide with a purpose channel or
  // with the skeleton, and Discord rejects duplicate names inside the same
  // category - but a duplicate across categories is only confusing, so the whole
  // plan is deduped in order of appearance.
  {
    const seen = new Set();
    for (const category of categories) {
      category.channels = category.channels.filter((channel) => {
        const key = channel.name.toLowerCase();
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    }
  }

  // Scale the noise down for a small server, up for a big one. Extra channels
  // are the ones marked `extra`, so the core set never disappears.
  if (tier.extras === 0) {
    for (const category of categories) {
      category.channels = category.channels.filter((channel) => !channel.extra);
    }
  }
  if (tier.extras > 1) {
    categories
      .find((category) => category.key === 'community')
      ?.channels.push(
        { key: 'clips', name: 'clips', topic: 'Short clips worth watching.' },
        { key: 'introductions', name: 'introductions', topic: 'Tell us who you are.' },
      );
  }

  const voiceChannels = features.voice
    ? [
        { name: 'General', key: 'vc-general' },
        ...purpose.voice.map((voiceName, index) => ({ name: voiceName, key: `vc-purpose-${index}` })),
        ...(tier.extras > 0 ? [{ name: 'AFK', key: 'vc-afk' }] : []),
      ]
    : [];

  return {
    version: 1,
    name,
    description,
    purpose: { key: purpose.key, label: purpose.label },
    size: { key: tier.key, label: tier.label, members },
    features,
    roles,
    categories,
    voiceChannels,
    rulesText: blueprintRules({ name, purpose, hasResourceRole: Boolean(resourceRoleName) }),
    resourceRoleName,
    tickets: features.tickets
      ? {
          categoryKey: 'support',
          staffRoleKey: 'staff',
          panelChannelKey: 'ticket-panel',
          logChannelKey: 'tickets',
        }
      : null,
    welcome: features.welcome
      ? {
          channelKey: 'welcome',
          message: `Welcome {user} to **${name}**! You are member #{count}. Start with #rules.`,
        }
      : null,
    logs: features.logs ? { channelKey: 'mod-log' } : null,
    verification: features.verification
      ? { roleKey: 'member', channelKey: 'roles' }
      : null,
    // A single sentence the dashboard shows above the plan. Honest about what
    // was inferred, because a plan built from two words is a guess.
    summary: describePlan({ name, purpose, tier, description }),
  };
}

function describePlan({ name, purpose, tier, description }) {
  const parts = [`A ${tier.label.toLowerCase()} server called ${name}`];
  parts.push(`built around ${purpose.label.toLowerCase()}`);
  if (description) parts.push(`using your description`);
  return `${parts.join(', ')}. Everything below is a preview until you press Build.`;
}

/**
 * How much of the plan already exists.
 *
 * Used by the dashboard to say "3 of these channels already exist" instead of
 * letting someone press Build and wonder why some names were skipped.
 */
export function planAgainstGuild(plan, guild) {
  const channelNames = new Set(
    [...(guild?.channels?.cache?.values?.() ?? [])].map((channel) => channel.name.toLowerCase()),
  );
  const roleNames = new Set(
    [...(guild?.roles?.cache?.values?.() ?? [])].map((role) => role.name.toLowerCase()),
  );

  const channels = [];
  for (const category of plan.categories ?? []) {
    channels.push({ name: category.name, exists: channelNames.has(category.name.toLowerCase()), kind: 'category' });
    for (const channel of category.channels) {
      channels.push({ name: channel.name, exists: channelNames.has(channel.name.toLowerCase()), kind: 'text' });
    }
  }
  for (const voice of plan.voiceChannels ?? []) {
    channels.push({ name: voice.name, exists: channelNames.has(voice.name.toLowerCase()), kind: 'voice' });
  }

  const roles = (plan.roles ?? []).map((role) => ({
    name: role.name,
    exists: roleNames.has(role.name.toLowerCase()),
  }));

  return {
    channels,
    roles,
    existingChannels: channels.filter((entry) => entry.exists).length,
    newChannels: channels.filter((entry) => !entry.exists).length,
    existingRoles: roles.filter((entry) => entry.exists).length,
    newRoles: roles.filter((entry) => !entry.exists).length,
  };
}

/** Total objects the plan will create, for the confirmation button. */
export function planSize(plan) {
  const channels = (plan.categories ?? []).reduce((sum, category) => sum + 1 + category.channels.length, 0);
  return {
    roles: (plan.roles ?? []).length,
    channels: channels + (plan.voiceChannels?.length ?? 0),
    messages: (plan.categories ?? []).reduce(
      (sum, category) => sum + category.channels.filter((channel) => channel.body).length,
      0,
    ),
  };
}
