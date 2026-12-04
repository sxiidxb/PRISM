/**
 * Text normalisation for moderation matching.
 *
 * Raiders and spammers rarely type the exact word, so we build several forms:
 *  - `spaced`:   lowercase, leetspeak decoded, punctuation stripped, single spaces
 *  - `compact`:  the same with every space removed ("cheese pizza" => "cheesepizza")
 *  - `squashed`: every repeated letter collapsed to one ("piiizza" => "pizza")
 *
 * This catches "CH33SE P1ZZA", "cheese.pizza", "cheese  piiizza",
 * "ch e e s e  p i z z a" and zero-width-character tricks.
 */

const LEET = {
  0: 'o',
  1: 'i',
  3: 'e',
  4: 'a',
  5: 's',
  7: 't',
  8: 'b',
  9: 'g',
  '@': 'a',
  $: 's',
  '!': 'i',
  '|': 'i',
  '+': 't',
};

const INVISIBLE = /[\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff\u00ad]/g;

/**
 * Decode leetspeak inside one token.
 *
 * Only tokens that already contain a letter are decoded. Without that guard a
 * number such as "18" becomes "ib" and "mp3" becomes "mpe", which silently
 * breaks every rule written with a number in it. A token like "ch33se" has a
 * letter, so it is decoded.
 */
function decodeToken(token) {
  if (!/[a-z]/.test(token)) return token;
  return token.replace(/[0-9@$!|+]/g, (char) => LEET[char] ?? char);
}

export function normalize(text) {
  let value = String(text ?? '')
    .normalize('NFKC')
    .toLowerCase();

  value = value.replace(INVISIBLE, '');
  // "piiiiiizza" -> "pizza", but keep genuine double letters ("pizza", "cheese")
  value = value.replace(/(.)\1{2,}/g, '$1$1');
  value = value
    .split(/\s+/)
    .map(decodeToken)
    .join(' ');
  value = value.replace(/[^a-z0-9\s]/g, ' ');
  value = value.replace(/\s+/g, ' ').trim();

  return value;
}

/** Collapse every run of a letter, so "piizza"/"piiizza" become "pizza". */
export function squash(text) {
  return String(text ?? '').replace(/(.)\1+/g, '$1');
}

export function compact(normalized) {
  return normalized.replace(/\s+/g, '');
}

export function buildContext(text) {
  const raw = String(text ?? '');
  const normalized = normalize(raw);
  const squashed = squash(normalized);
  return {
    raw,
    lower: raw.toLowerCase(),
    normalized,
    spaced: ` ${normalized} `,
    compact: compact(normalized),
    squashedSpaced: ` ${squashed} `,
    squashedCompact: compact(squashed),
  };
}

/** Word-boundary-ish phrase test on the padded normalised string. */
export function hasAny(spaced, phrases) {
  return phrases.some((phrase) => spaced.includes(` ${phrase} `));
}

/**
 * Phrase test that ignores stutter/elongation ("piiizza" matches "pizza").
 *
 * The phrase is normalised first, because the text already is. A rule written
 * as "18+" has to become "18" to match, and "onlyfans.com" becomes
 * "onlyfans com". Without this a rule can be written naturally and still be
 * compared correctly.
 */
export function hasPhrase(ctx, phrases) {
  return phrases.some((phrase) => {
    const needle = normalize(phrase);
    if (!needle) return false;
    return (
      ctx.spaced.includes(` ${needle} `) ||
      ctx.squashedSpaced.includes(` ${squash(needle)} `)
    );
  });
}

export function tokenSet(text) {
  return new Set(
    String(text ?? '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean),
  );
}

/**
 * True when a word has been written with its letters pulled apart, e.g.
 * "p o r n", "p-o-r-n", "p.o.r.n" or "n u d e s".
 *
 * The normaliser already strips punctuation, so a fully separated spelling
 * collapses back into the word and the ordinary phrase test catches it. This
 * exists for the half-measures, like "p orn" or "po rn", where only some of the
 * letters are split. Every letter must be followed by a separator for a match,
 * which is why it never fires inside a real word such as "pornographise".
 */
export function hasSeparatedLetters(raw, word) {
  const clean = String(raw ?? '').toLowerCase();
  const letters = String(word ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (letters.length < 4) return false;

  // Each letter, then one or more separators; the last letter is plain.
  const pattern = letters
    .split('')
    .map((char) => char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('[\\s._\\-*~|/\\\\]+');

  return new RegExp(`(?:^|[^a-z0-9])${pattern}(?:$|[^a-z0-9])`, 'i').test(clean);
}
