import { hasPhrase } from './normalize.js';

export const SEVERITY_RANK = { low: 1, medium: 2, high: 3, critical: 4 };
export const SEVERITY_ORDER = ['critical', 'high', 'medium', 'low'];

/**
 * Detection rules.
 *
 * `nsfwAllowed: true` means the rule is skipped in channels marked NSFW when the
 * guild has `allowNsfwChannels` enabled. CSAM rules are never skipped.
 *
 * Matching is deliberately generous with spelling variants: `/scan` exists so a
 * server owner can dry-run a phrase before trusting the rules.
 */

const MINOR_TERMS = [
  'underage',
  'minor',
  'minors',
  'child',
  'children',
  'preteen',
  'loli',
  'lolicon',
  'shota',
  'jailbait',
];
const SEXUAL_TERMS = ['nude', 'nudes', 'naked', 'nsfw', 'porn', 'sex', 'sexual', 'sexting', 'cp', 'lewd'];
const TRADE_TERMS = [
  'trade',
  'trades',
  'trading',
  'dm',
  'dms',
  'mega',
  'dropbox',
  'telegram',
  'link',
  'links',
  'leaks',
  'sell',
  'selling',
  'buy',
  'buying',
  'sauce',
];

const NSFW_DOMAIN =
  /(pornhub\.com|xvideos\.com|xnxx\.com|xhamster\.com|redtube\.com|youporn\.com|brazzers\.com|chaturbate\.com|stripchat\.com|onlyfans\.com|fansly\.com|spankbang\.com|motherless\.com)/i;

const INVITE_LINK = /(discord\.gg\/|discord\.com\/invite\/|discordapp\.com\/invite\/)/i;

const hasWord = (ctx, words) => hasPhrase(ctx, words);

export const RULES = [
  // ---------------------------------------------------------------- CSAM
  {
    id: 'csam.cheese_pizza',
    label: 'CSAM codeword ("cheese pizza")',
    category: 'csam',
    severity: 'critical',
    match: (ctx) =>
      hasWord(ctx, ['cheese pizza']) ||
      ctx.compact.includes('cheesepizza') ||
      ctx.squashedCompact.includes('cheesepizza'),
  },
  {
    id: 'csam.explicit_language',
    label: 'Explicit CSAM language',
    category: 'csam',
    severity: 'critical',
    match: (ctx) =>
      hasWord(ctx, [
        'child porn',
        'child pornography',
        'childporn',
        'kiddie porn',
        'child sex',
        'minor sex',
        'preteen porn',
        'underage porn',
        'underage nudes',
        'underage nude',
        'underage nsfw',
        'child nude',
        'child nudes',
        'child nsfw',
        'minor nude',
        'minor nudes',
        'cp porn',
      ]) ||
      ctx.compact.includes('childporn') ||
      ctx.compact.includes('kiddieporn') ||
      ctx.squashedCompact.includes('childporn') ||
      ctx.squashedCompact.includes('kiddieporn'),
  },
  {
    id: 'csam.minor_sexual_combo',
    label: 'Sexualised minor language',
    category: 'csam',
    severity: 'critical',
    match: (ctx) => hasWord(ctx, MINOR_TERMS) && hasWord(ctx, SEXUAL_TERMS),
  },
  {
    id: 'csam.trade_combo',
    label: 'Possible CSAM trading or solicitation',
    category: 'csam',
    severity: 'critical',
    match: (ctx) =>
      hasWord(ctx, ['cp', 'csam', 'child porn', 'loli', 'lolicon', 'shota', 'cheese pizza']) &&
      hasWord(ctx, TRADE_TERMS),
  },

  // ---------------------------------------------------------------- NSFW
  {
    id: 'nsfw.explicit_terms',
    label: 'Explicit NSFW content',
    category: 'nsfw',
    severity: 'high',
    nsfwAllowed: true,
    match: (ctx) =>
      hasWord(ctx, [
        'porn',
        'porno',
        'pornography',
        'hentai',
        'xxx',
        'nsfw',
        'nudes',
        'onlyfans',
        'fansly',
        'sexting',
        'horny',
        'blowjob',
        'handjob',
        'cum',
        'milf',
        'dildo',
        'sex tape',
        'sex chat',
        'jerk off',
        'masturbate',
        'masturbating',
      ]),
  },
  {
    id: 'nsfw.solicitation',
    label: 'NSFW solicitation or leak spam',
    category: 'nsfw',
    severity: 'high',
    nsfwAllowed: true,
    match: (ctx) =>
      hasWord(ctx, ['nude leaks', 'nudes leak', 'leaked nudes', 'nude leak', 'sex tape']) ||
      (hasWord(ctx, ['send', 'sending', 'trade', 'trading', 'dm', 'dms', 'drop', 'leak', 'leaks']) &&
        hasWord(ctx, ['nudes', 'nude', 'porn', 'cp'])),
  },
  {
    id: 'nsfw.domain',
    label: 'NSFW website link',
    category: 'nsfw',
    severity: 'high',
    nsfwAllowed: true,
    match: (ctx) => NSFW_DOMAIN.test(ctx.lower),
  },

  // ---------------------------------------------------------------- Spam
  {
    id: 'spam.invite',
    label: 'Discord invite link',
    category: 'spam',
    severity: 'low',
    match: (ctx) => INVITE_LINK.test(ctx.lower),
  },
  {
    id: 'spam.nitro_scam',
    label: 'Nitro / gift-card scam bait',
    category: 'spam',
    severity: 'medium',
    match: (ctx) =>
      hasWord(ctx, [
        'free nitro',
        'nitro gift',
        'free steam',
        'steam gift',
        'free robux',
        'free vbucks',
        'free v bucks',
        'claim your gift',
        'claim your reward',
        'gift card giveaway',
      ]) ||
      /(steamcommunlty|steamcommunnity|nitro-?gift|free-?nitro|discord-?gift\.)/i.test(ctx.lower),
  },
];

export function getRule(id) {
  return RULES.find((rule) => rule.id === id);
}
