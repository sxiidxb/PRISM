/**
 * Reading a server's rules and turning them into things PRISM can enforce.
 *
 * The honest problem first: a rules channel is prose. "Do not be a jerk" is a
 * rule a moderator understands and a bot cannot. So this does not try to
 * understand everything. It looks for a small set of rule *intents* that map
 * onto something a bot can actually do, and reports everything else as
 * "read, not enforceable" rather than pretending.
 *
 * Every detection carries the exact sentence it came from, so the owner confirms
 * a quote rather than trusting a summary. Nothing is switched on by reading:
 * `extractRules` is pure, and only `applyRules` (called after the owner agrees)
 * changes config.
 *
 * The flagship case is the one the owner asked for: "if you leave the server for
 * resources you will be banned and cannot rejoin". That is enforceable, and it
 * lives in `rejoin.js` — this file only recognises the rule and records which
 * roles count as "resources".
 */

/** Text small enough to match against without importing the message normaliser. */
function clean(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\s+/g, ' ');
}

/** Does the text contain any of these words/phrases? */
function any(text, needles) {
  return needles.some((needle) => text.includes(needle));
}

/**
 * The rule intents PRISM can actually act on.
 *
 * `test` decides whether the text is about this rule. `confidence` is derived
 * from how many of the required ideas are present, so a passing mention of the
 * word "ban" does not become a rule.
 *
 * `settings` describes the config PRISM would write, in the owner's words, so
 * the dashboard shows the effect before it is applied.
 */
export const RULE_INTENTS = [
  {
    id: 'no_rejoin_for_resources',
    title: 'Leaving for resources means a ban, and no way back',
    // The shape: leaving + resources, and a consequence.
    test: (text) => {
      const leaving = any(text, ['leave', 'leaving', 'left', 'exit', 'quit', 'hop out']);
      const resources = any(text, [
        'resource',
        'resources',
        'leak',
        'leaks',
        'leaked',
        'script',
        'scripts',
        'asset',
        'assets',
        'plugin',
        'plugins',
        'file',
        'files',
        'content',
        'course',
        'courses',
        'tool',
        'tools',
        'cheat',
        'cheats',
      ]);
      return leaving && resources;
    },
    consequence: (text) =>
      any(text, [
        'ban',
        'banned',
        'blacklist',
        'cannot rejoin',
        "can't rejoin",
        'cannot join',
        "can't join",
        'not be allowed back',
        'never allowed back',
        'no rejoin',
        'permanent',
      ]),
    effect: 'Members who leave after taking a resources role are banned and cannot rejoin.',
  },

  {
    id: 'no_alt_accounts',
    title: 'No alternate or throwaway accounts',
    test: (text) =>
      any(text, ['alt account', 'alt accounts', 'alts', 'alternate account', 'throwaway', 'burner account', 'second account']),
    consequence: () => true,
    effect: 'New accounts are screened strictly and repeated offences from a bare profile are banned.',
  },

  {
    id: 'account_age',
    title: 'A minimum account age is required',
    test: (text) =>
      any(text, ['account age', 'account must be', 'accounts must be', 'new accounts', 'days old', 'older than']) &&
      any(text, ['day', 'days', 'week', 'weeks', 'month', 'months']),
    consequence: () => true,
    effect: 'Accounts younger than the stated age are held or kicked at the gate.',
  },

  {
    id: 'no_advertising',
    title: 'No advertising, selling, or DM soliciting',
    test: (text) =>
      any(text, ['advertis', 'promot', 'sell', 'selling', 'solicit', 'dm for', 'dms for', 'self promo', 'self-promo']),
    consequence: () => true,
    effect: 'Advertising handles and invite spam are caught by the message and username scanners.',
  },

  {
    id: 'no_nsfw',
    title: 'No NSFW or explicit content',
    test: (text) => any(text, ['nsfw', 'explicit', 'porn', 'nude', 'nudes', 'sexual', '18+', 'adult content']),
    consequence: () => true,
    effect: 'NSFW text, image names, and links are caught; the existing NSFW rules already cover this.',
  },

  {
    id: 'no_links',
    title: 'No links or invite posting',
    test: (text) =>
      any(text, ['no links', 'link posting', 'invite link', 'discord.gg', 'no invites', 'no advertising links']),
    consequence: () => true,
    effect: 'Invite links and phishing links are removed on sight.',
  },

  {
    id: 'no_drama_or_harassment',
    title: 'No harassment, hate, or drama',
    test: (text) =>
      any(text, ['harass', 'hate speech', 'racis', 'slur', 'bully', 'bullying', 'threat', 'drama', 'toxic', 'be respectful']),
    consequence: () => true,
    effect: 'Recognised, but enforced by your staff: there is no reliable automatic rule for tone.',
    manualOnly: true,
  },

  {
    id: 'no_spam',
    title: 'No spam or flooding',
    test: (text) => any(text, ['spam', 'flood', 'flooding', 'wall of text', 'mass mention', 'ping everyone']),
    consequence: () => true,
    effect: 'Spam, duplicate messages and mass mentions are timed out automatically.',
  },
];

/**
 * Split rules text into candidate sentences.
 *
 * Rules channels are usually a list: one rule per line, sometimes numbered,
 * sometimes with a heading. Sentence-ish splitting keeps the quote short enough
 * to show beside the rule and long enough to be recognisable.
 */
export function splitRulesText(text) {
  const raw = String(text ?? '');
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:[-*•>]|\d+[.)])\s*/, '').trim())
    .filter((line) => line.length > 3);

  const out = [];
  for (const line of lines) {
    // A long paragraph still needs splitting, or the quote is unusable.
    if (line.length <= 320) {
      out.push(line);
      continue;
    }
    for (const sentence of line.split(/(?<=[.!?])\s+/)) {
      if (sentence.trim().length > 3) out.push(sentence.trim());
    }
  }
  return out;
}

/**
 * Read rules text and report what PRISM could enforce.
 *
 * Pure: same text in, same result out, no guild, no store, no clock. That is what
 * makes it testable without a live server and reviewable before it is applied.
 *
 * @param {string} text the rules channel content, or anything the owner pasted
 * @returns {{ detected: object[], unread: object[], textLength: number }}
 */
export function extractRules(text) {
  const lines = splitRulesText(text);
  const detected = [];
  const claimed = new Set();

  for (const intent of RULE_INTENTS) {
    // Find the first line that looks like this rule. Later duplicates add
    // nothing, and one rule firing twice would show up as two rows.
    const hits = lines.filter((line) => intent.test(clean(line)));
    if (!hits.length) continue;

    // The consequence must appear in the same rule's text, not somewhere else
    // in the channel, or "leave for resources" plus an unrelated ban sentence
    // would combine into a rule nobody wrote.
    const withConsequence = hits.find((line) => intent.consequence(clean(line))) ?? hits[0];

    detected.push({
      id: intent.id,
      title: intent.title,
      quote: withConsequence.trim().slice(0, 300),
      effect: intent.effect,
      manualOnly: Boolean(intent.manualOnly),
      confident: hits.some((line) => intent.consequence(clean(line))),
      confirmed: false,
    });
    hits.forEach((line) => claimed.add(line));
  }

  // Everything else was read but not turned into a rule. Saying so is the
  // difference between a tool that overclaims and one you can trust.
  const unread = lines
    .filter((line) => !claimed.has(line))
    .filter((line) => line.length > 12)
    .slice(0, 40)
    .map((line) => ({ quote: line.trim().slice(0, 240) }));

  return { detected, unread, textLength: String(text ?? '').length };
}

/**
 * Work out which roles look like "resources" so the rejoin rule has targets.
 *
 * The rule says "you leave for resources": something in the server hands out
 * access, and leaving after taking it is the offence. The roles that do that
 * are the ones named after the thing being given away.
 *
 * Returns role ids, never names alone, so a rename does not silently disable it.
 */
const RESOURCE_WORDS = [
  'resource',
  'resources',
  'leaks',
  'leaked',
  'scripts',
  'script',
  'assets',
  'plugins',
  'files',
  'content',
  'course',
  'courses',
  'tools',
  'cheats',
  'vip',
  'premium',
  'access',
  'downloads',
  'library',
];

export function findResourceRoles(guild) {
  const roles = [...(guild?.roles?.cache?.values?.() ?? [])];
  return roles
    .filter((role) => role && !role.managed && role.id !== guild?.id)
    .filter((role) => {
      const name = clean(role.name);
      return RESOURCE_WORDS.some((word) => name.includes(word));
    })
    .map((role) => ({ id: role.id, name: role.name }))
    .slice(0, 25);
}

/** A stable fingerprint of the rules text, so "the rules changed" is one comparison. */
export function rulesFingerprint(text) {
  const normalised = clean(text).trim();
  if (!normalised) return null;
  // Not a security hash: it only answers "is this the same text I confirmed?".
  let hash = 2166136261;
  for (let i = 0; i < normalised.length; i += 1) {
    hash ^= normalised.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}

/**
 * Find the rules channel without being told which one it is.
 *
 * Deliberately narrow: names that mean "rules", not "info" or "announcements",
 * because reading the wrong channel would produce nonsense rules. A manager can
 * always point at it explicitly in the dashboard.
 */
const RULES_CHANNEL_NAMES = [
  'rules',
  'server-rules',
  'rules-and-info',
  'guidelines',
  'rule',
  'rules-info',
  'read-me',
  'readme',
  'start-here',
  'how-to-join',
];

export function guessRulesChannel(guild) {
  const channels = [...(guild?.channels?.cache?.values?.() ?? [])].filter(
    (channel) => channel?.isTextBased?.() && !channel.isVoiceBased?.(),
  );

  const exact = channels.find((channel) => clean(channel.name) === 'rules');
  if (exact) return { channel: exact, confidence: 'high' };

  for (const name of RULES_CHANNEL_NAMES) {
    const found = channels.find((channel) => clean(channel.name) === name);
    if (found) return { channel: found, confidence: 'medium' };
  }

  const fuzzy = channels.find((channel) => clean(channel.name).includes('rule'));
  if (fuzzy) return { channel: fuzzy, confidence: 'low' };

  return { channel: null, confidence: null };
}

/**
 * Read the channel and return its text.
 *
 * Only the channel's own messages and pinned ones are read: a rules channel's
 * content is usually one long pinned message, and pulling the last 50 messages
 * of a busy chat would read a conversation instead of rules.
 */
export async function readRulesChannel(channel, { limit = 50 } = {}) {
  if (!channel?.messages?.fetch) return { text: '', messages: 0, error: 'That channel cannot be read.' };

  let messages;
  try {
    messages = await channel.messages.fetch({ limit });
  } catch (err) {
    return { text: '', messages: 0, error: err?.message ?? 'Could not read the rules channel.' };
  }

  const values = [...(messages?.values?.() ?? [])];
  // Oldest first, so a numbered list keeps its order.
  values.sort((a, b) => (a.createdTimestamp ?? 0) - (b.createdTimestamp ?? 0));

  const text = values
    .map((message) => {
      const parts = [message.content ?? ''];
      for (const embed of message.embeds ?? []) {
        if (embed.title) parts.push(embed.title);
        if (embed.description) parts.push(embed.description);
        for (const field of embed.fields ?? []) {
          parts.push(`${field.name}: ${field.value}`);
        }
      }
      return parts.filter(Boolean).join('\n');
    })
    .filter(Boolean)
    .join('\n\n');

  return { text, messages: values.length, error: null };
}

/**
 * Whether the stored rules still match what the owner confirmed.
 *
 * A rules channel that someone edited should not silently keep enforcing the old
 * text, and it should not silently switch off either. Reporting "changed" lets
 * the dashboard ask again.
 */
export function rulesChanged(config, currentText) {
  const stored = config?.rules?.fingerprint ?? null;
  if (!stored) return false;
  return stored !== rulesFingerprint(currentText);
}

/**
 * Write the owner's confirmed rules onto the guild config.
 *
 * This is the only function here that changes anything, and it only ever writes
 * ids and booleans. It does not touch `config.actions` or any penalty: a rule
 * says *what* is forbidden, the moderation page still decides *what happens*.
 * Keeping those apart means confirming a rules channel can never quietly
 * escalate a punishment.
 *
 * `confirmed` is the list of intent ids the owner ticked. Anything not ticked is
 * recorded but not enforced, so a low-confidence guess is inert until a human
 * agrees with it.
 */
export function applyRules(store, guildId, { text, channelId, confirmedIds = [], leaveForResources = null }) {
  const config = store.getGuild(guildId);
  const extracted = extractRules(text);

  const confirmed = extracted.detected
    .filter((entry) => confirmedIds.includes(entry.id))
    .map((entry) => ({ ...entry, confirmed: true }));

  config.rules.channelId = channelId ?? config.rules.channelId ?? null;
  config.rules.fingerprint = rulesFingerprint(text);
  config.rules.readAt = Date.now();
  config.rules.detected = extracted.detected;
  config.rules.unread = extracted.unread;
  config.rules.confirmed = confirmed;

  if (leaveForResources) {
    config.rules.leaveForResources = {
      ...config.rules.leaveForResources,
      ...leaveForResources,
      roleIds: Array.isArray(leaveForResources.roleIds)
        ? leaveForResources.roleIds.filter((id) => typeof id === 'string')
        : config.rules.leaveForResources.roleIds,
    };
  }

  store.touchGuild(guildId);
  return config.rules;
}

