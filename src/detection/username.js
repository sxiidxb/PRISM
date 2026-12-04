import { buildContext } from './normalize.js';

/**
 * Username / display-name screening.
 *
 * Advertising accounts ("ASK HOW MUCH", "dmopen", "🔞") rarely use a single
 * banned word, so this is a small scoring system instead of a blocklist:
 * every signal adds points and the guild sets the threshold.
 *
 * Handles camelCase, dots, underscores, spaces and leetspeak because the
 * context is normalised exactly like message text.
 */

const NSFW_SUBSTRINGS = [
  'porn',
  'porno',
  'nsfw',
  'nude',
  'nudes',
  'naked',
  'hentai',
  'escort',
  'onlyfans',
  'onlyfan',
  'fansly',
  'camgirl',
  'bdsm',
  'sexting',
  'lolicon',
  'csam',
  'childporn',
];

const NSFW_TOKENS = new Set(['xxx', 'nsfw', 'nude', 'nudes', 'cp', 'loli', 'shota']);

const SOFT_TOKENS = new Map([
  ['sex', 1],
  ['sexy', 1],
  ['horny', 2],
  ['cum', 1],
  ['lewd', 2],
]);

/** Compact (space/punctuation-free) phrases that signal selling or soliciting. */
const SOLICITATIONS = [
  ['dmopen', 3],
  ['dmopens', 3],
  ['dmsopen', 3],
  ['dmme', 2],
  ['dmfor', 2],
  ['vendor', 3],
  ['selling', 2],
  ['escortservice', 4],
  ['booknow', 2],
  ['notimewaster', 2],
  ['notimewasters', 2],
  ['seriousbuyers', 2],
  ['menu', 1],
  ['rates', 1],
];

/**
 * "Ask for the price" handles.
 *
 * This is the shape of a drug or account-selling advert: the name carries no
 * price, because the price is given in DMs. `ASKFORPRICE`, `ask for price`,
 * `ask4price`, `priceindm`, `dm4price`. They are scored as one finding so a
 * single handle cannot stack to a ban through repetition.
 */
const PRICE_SOLICITATIONS = [
  'askforprice',
  'askforprices',
  'ask4price',
  // The normaliser decodes "4" to "a", so the leetspeak form has to be stored
  // decoded as well; otherwise "ask4price" becomes "askaprice" and matches nothing.
  'askaprice',
  'askaprices',
  'askhowmuch',
  'askhowmuchis',
  'askprice',
  'priceindm',
  'priceindms',
  'priceinbio',
  'pricesindm',
  'dmforprice',
  'dm4price',
  'dmaprice',
  'dmprice',
  'cheapprice',
  'cheapprices',
  'bestprice',
  'lowprice',
  'priceonrequest',
  'pricelist',
  'pricelists',
];

const SCAM_PHRASES = [
  ['freenitro', 3],
  ['freerobux', 3],
  ['freevbucks', 3],
  ['steamgift', 3],
  ['cryptogiveaway', 3],
];

const SEXUAL_EMOJI = ['🔞', '🍑', '🍆', '💦', '🥵', '👅'];

/** Match a fragment against the plain and stutter-collapsed name. */
const inName = (ctx, fragment) =>
  ctx.compact.includes(fragment) || ctx.squashedCompact.includes(fragment);

/** Findings carry weights; the caller decides whether the total clears the bar. */
export function scanName(name, options = {}) {
  const raw = String(name ?? '');
  const ctx = buildContext(raw);
  const findings = [];
  const add = (id, label, score) => findings.push({ id, label, score });

  if (inName(ctx, 'cheesepizza')) {
    add('name.cheese_pizza', 'CSAM codeword in display name', 6);
  }

  let nsfwScore = 0;
  for (const fragment of NSFW_SUBSTRINGS) {
    if (inName(ctx, fragment)) nsfwScore += 3;
  }
  const tokens = new Set(ctx.normalized.split(' ').filter(Boolean));
  for (const token of tokens) {
    if (NSFW_TOKENS.has(token)) nsfwScore += 3;
    else if (SOFT_TOKENS.has(token)) nsfwScore += SOFT_TOKENS.get(token);
  }
  if (nsfwScore > 0) {
    add('name.nsfw', 'Sexual / NSFW wording in display name', Math.min(nsfwScore, 9));
  }

  for (const [phrase, score] of SOLICITATIONS) {
    if (inName(ctx, phrase)) {
      add(`name.solicit.${phrase}`, `Solicitation wording ("${phrase}")`, score);
      break;
    }
  }

  // "Ask for the price" handles. One finding only, so a name cannot stack the
  // same signal and reach a ban by repetition.
  const priceHit = PRICE_SOLICITATIONS.find((phrase) => inName(ctx, phrase));
  if (priceHit) {
    add('name.price_solicit', 'Price-in-DM solicitation in display name', 4);
  }

  for (const [phrase, score] of SCAM_PHRASES) {
    if (inName(ctx, phrase)) {
      add(`name.scam.${phrase}`, 'Scam advertising in display name', score);
      break;
    }
  }

  const emojiHits = SEXUAL_EMOJI.filter((emoji) => raw.includes(emoji));
  if (emojiHits.length) {
    add('name.emoji', `Sexual / adult emoji (${emojiHits.join(' ')})`, Math.min(2 * emojiHits.length, 4));
  }

  if (/18\s*\+|adult\s*only|\+\s*18/i.test(raw)) {
    add('name.age_gate', '"18+" advertising in display name', 2);
  }

  for (const entry of options.customWords ?? []) {
    const word = buildContext(entry?.word ?? '').compact;
    if (word && inName(ctx, word)) {
      add(`name.custom.${word}`, `Blocked name word: ${entry.word}`, 3);
    }
  }

  const score = findings.reduce((total, finding) => total + finding.score, 0);
  return { name: raw, score, findings };
}

/**
 * Score every name a member shows: account username, global display name and
 * server nickname. The worst one decides.
 */
export function scanMemberNames(member, filter) {
  const candidates = [member.user.username, member.user.globalName, member.nickname].filter(Boolean);

  let best = { name: null, score: 0, findings: [] };
  for (const name of candidates) {
    const result = scanName(name, filter);
    if (result.score > best.score) best = result;
  }

  const threshold = filter.threshold ?? 3;
  return { ...best, threshold, blocked: best.score >= threshold };
}
