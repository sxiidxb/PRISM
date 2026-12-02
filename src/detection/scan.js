import { PermissionFlagsBits } from 'discord.js';
import { buildContext, normalize, squash, tokenSet } from './normalize.js';
import { RULES, SEVERITY_RANK } from './patterns.js';
import { accountAgeDays } from '../util/format.js';

const SUSPICIOUS_FILENAME_TOKENS = new Set([
  'cp',
  'csam',
  'childporn',
  'nude',
  'nudes',
  'porn',
  'nsfw',
  'leak',
  'leaks',
  'sex',
  'hentai',
]);

export function isNsfwChannel(channel) {
  if (!channel) return false;
  return Boolean(channel.nsfw || channel.parent?.nsfw);
}

/**
 * Run text rules against a message body.
 * `options.channelNsfw` + `options.allowNsfwChannels` decide whether NSFW-only
 * rules are ignored (e.g. an age-gated channel in a server that permits it).
 */
export function scanText(text, options = {}) {
  const ctx = buildContext(text);
  const findings = [];

  for (const rule of RULES) {
    if (options.channelNsfw && options.allowNsfwChannels && rule.nsfwAllowed) continue;
    let hit = false;
    try {
      hit = Boolean(rule.match(ctx));
    } catch {
      hit = false;
    }
    if (hit) {
      findings.push({
        id: rule.id,
        label: rule.label,
        category: rule.category,
        severity: rule.severity,
      });
    }
  }

  for (const entry of options.customWords ?? []) {
    const word = normalize(entry?.word ?? '').trim();
    if (!word) continue;
    const needle = ` ${word} `;
    if (
      ctx.spaced.includes(needle) ||
      ctx.squashedSpaced.includes(` ${squash(word)} `) ||
      ctx.compact.includes(word.replace(/\s+/g, ''))
    ) {
      findings.push({
        id: `custom.${word.replace(/\s+/g, '_')}`,
        label: `Blocked word: ${entry.word}`,
        category: 'custom',
        severity: entry.severity ?? 'medium',
      });
    }
  }

  return findings;
}

/**
 * Full message scan: text rules plus behaviour signals that only make sense
 * with message metadata (mentions, attachments, account age, raid velocity).
 */
export function scanMessage(message, { config, raid }) {
  const channelNsfw = isNsfwChannel(message.channel);
  const findings = scanText(message.content, {
    channelNsfw,
    allowNsfwChannels: config.allowNsfwChannels,
    customWords: config.customWords,
  });

  const member = message.member;
  const author = message.author;

  // --- account age, used for "new account" escalation and behaviour rules
  const ageDays = accountAgeDays(author.createdTimestamp);
  const isNewAccount = ageDays < (config.escalation?.newAccountDays ?? 90);

  // --- mass mentions
  const mentionCount = message.mentions?.users?.size ?? 0;
  if (mentionCount >= 6) {
    findings.push({
      id: 'behavior.mass_mention',
      label: `Mass mention (${mentionCount} users)`,
      category: 'spam',
      severity: mentionCount >= 12 ? 'high' : 'medium',
    });
  }
  if (message.mentions?.everyone && !member?.permissions?.has(PermissionFlagsBits.MentionEveryone)) {
    findings.push({
      id: 'behavior.everyone_ping',
      label: 'Unauthorised @everyone / @here ping',
      category: 'spam',
      severity: 'medium',
    });
  }

  // --- attachments: never downloaded, only names and counts are inspected
  const attachments = [...(message.attachments?.values?.() ?? [])];
  if (attachments.length) {
    const flagged = attachments.filter((file) => {
      const tokens = tokenSet(file.name);
      return [...tokens].some((token) => SUSPICIOUS_FILENAME_TOKENS.has(token));
    });
    if (flagged.length) {
      findings.push({
        id: 'behavior.suspicious_attachment_name',
        label: `Suspicious attachment name (${flagged[0].name})`,
        category: 'nsfw',
        severity: 'medium',
      });
    }
    if (attachments.length >= 6) {
      findings.push({
        id: 'behavior.attachment_flood',
        label: `Attachment flood (${attachments.length} files)`,
        category: 'spam',
        severity: 'low',
      });
    }
    if (isNewAccount && attachments.length >= 3) {
      findings.push({
        id: 'behavior.new_account_attachments',
        label: 'New account posting multiple attachments',
        category: 'spam',
        severity: 'low',
      });
    }
  }

  // --- raid signals
  if (raid) {
    if (raid.duplicateUsers >= 3) {
      findings.push({
        id: 'behavior.raid_duplicate',
        label: `Raid: identical message posted by ${raid.duplicateUsers} accounts`,
        category: 'raid',
        severity: 'high',
      });
    }
    if (raid.userCount >= 8) {
      findings.push({
        id: 'behavior.flood',
        label: `Message flood (${raid.userCount} messages in 10s)`,
        category: 'raid',
        severity: 'medium',
      });
    }
  }

  // --- invite spam from a fresh account is the classic raid opener
  if (isNewAccount && findings.some((finding) => finding.id === 'spam.invite')) {
    findings.push({
      id: 'behavior.new_account_invite',
      label: `Invite posted by an account younger than ${config.escalation?.newAccountDays ?? 90} days`,
      category: 'spam',
      severity: 'medium',
    });
  }

  // Deduplicate by rule id, strongest first.
  const byId = new Map();
  for (const finding of findings) {
    const existing = byId.get(finding.id);
    if (!existing || SEVERITY_RANK[finding.severity] > SEVERITY_RANK[existing.severity]) {
      byId.set(finding.id, finding);
    }
  }

  return [...byId.values()].sort(
    (a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity],
  );
}
