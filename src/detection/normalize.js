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

export function normalize(text) {
  let value = String(text ?? '')
    .normalize('NFKC')
    .toLowerCase();

  value = value.replace(INVISIBLE, '');
  // "piiiiiizza" -> "pizza", but keep genuine double letters ("pizza", "cheese")
  value = value.replace(/(.)\1{2,}/g, '$1$1');
  value = value.replace(/[0-9@$!|+]/g, (char) => LEET[char] ?? char);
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

/** Phrase test that ignores stutter/elongation ("piiizza" matches "pizza"). */
export function hasPhrase(ctx, phrases) {
  return phrases.some(
    (phrase) =>
      ctx.spaced.includes(` ${phrase} `) ||
      ctx.squashedSpaced.includes(` ${squash(phrase)} `),
  );
}

export function tokenSet(text) {
  return new Set(
    String(text ?? '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean),
  );
}
