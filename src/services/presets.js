/**
 * Theme palettes for the styled cards.
 *
 * A theme is deliberately small: an accent colour, a badge/emoji style and a
 * short description. Anything richer (backgrounds, gradients, images) would need
 * an image renderer, and this bot has none: a card is a Discord embed, so the
 * accent colour and the badge are the honest knobs that exist.
 *
 * `sections` says where a palette is *recommended*, not where it is allowed. An
 * owner browsing "Rules" sees the palettes that suit rules first, and can still
 * pick any of them.
 */

export const THEME_SECTIONS = [
  { id: 'welcome', label: 'Welcome', hint: 'The first thing a new member sees.' },
  { id: 'rules', label: 'Rules', hint: 'Calm, legible, and easy to scroll.' },
  { id: 'schedule', label: 'Schedule', hint: 'Weekly plans and events.' },
  { id: 'announcements', label: 'Announcements', hint: 'News that needs to be read.' },
  { id: 'leveling', label: 'Leveling', hint: 'Ranks, leaderboards and level-ups.' },
  { id: 'roles', label: 'Roles', hint: 'Self-assign panels and pickers.' },
];

export const THEME_SECTION_IDS = THEME_SECTIONS.map((section) => section.id);

export const BADGE_STYLES = {
  prism: { label: 'Prism', badge: '◆', glyph: 'diamond' },
  spark: { label: 'Spark', badge: '✦', glyph: 'spark' },
  leaf: { label: 'Leaf', badge: '❧', glyph: 'leaf' },
  wave: { label: 'Wave', badge: '≈', glyph: 'wave' },
  star: { label: 'Star', badge: '★', glyph: 'star' },
  bolt: { label: 'Bolt', badge: '⚡', glyph: 'bolt' },
  moon: { label: 'Moon', badge: '☾', glyph: 'moon' },
  dot: { label: 'Dot', badge: '●', glyph: 'dot' },
  ring: { label: 'Ring', badge: '◎', glyph: 'ring' },
  flame: { label: 'Flame', badge: '✹', glyph: 'flame' },
};

const ALL = THEME_SECTION_IDS;

/**
 * The catalogue. Every `accent` is a real hex colour used by the embed, and the
 * key is what the store keeps, so renaming a display name never breaks a saved
 * setting.
 */
export const THEMES = [
  { key: 'prism', name: 'Prism', accent: '#2fe06b', badge: 'prism', sections: ALL, note: 'The default. Green, quiet, the same as the dashboard.' },
  { key: 'solar-flare', name: 'Solar Flare', accent: '#ff7a1a', badge: 'flame', sections: ['announcements', 'welcome', 'leveling'], note: 'Warm orange for launches and big news.' },
  { key: 'ocean-pop', name: 'Ocean Pop', accent: '#1fb6ff', badge: 'wave', sections: ['welcome', 'schedule', 'roles'], note: 'Bright water blue that reads well on dark.' },
  { key: 'strawberry', name: 'Strawberry', accent: '#ff5c8a', badge: 'dot', sections: ['welcome', 'roles'], note: 'Soft pink, good for friendly and creative servers.' },
  { key: 'emerald-grove', name: 'Emerald Grove', accent: '#1fa97a', badge: 'leaf', sections: ['rules', 'schedule', 'welcome'], note: 'Deep green, calm and serious.' },
  { key: 'midnight-dusk', name: 'Midnight Dusk', accent: '#6c63ff', badge: 'moon', sections: ['rules', 'announcements', 'leveling'], note: 'Indigo for a late-night community.' },
  { key: 'kiwi-mist', name: 'Kiwi Mist', accent: '#9acd32', badge: 'leaf', sections: ['welcome', 'schedule'], note: 'Light green with a fresh feel.' },
  { key: 'pastel-dream', name: 'Pastel Dream', accent: '#c9a7ff', badge: 'spark', sections: ['welcome', 'roles', 'leveling'], note: 'Lavender, gentle and readable.' },
  { key: 'cyber-slate', name: 'Cyber Slate', accent: '#00e5c0', badge: 'bolt', sections: ['announcements', 'leveling', 'rules'], note: 'Teal on slate, for tech and gaming.' },
  { key: 'amber-glow', name: 'Amber Glow', accent: '#f5b301', badge: 'star', sections: ['announcements', 'leveling'], note: 'Gold that stands out without shouting.' },
  { key: 'rose-quartz', name: 'Rose Quartz', accent: '#e88fa6', badge: 'ring', sections: ['welcome', 'roles'], note: 'Muted rose, softer than Strawberry.' },
  { key: 'arctic-frost', name: 'Arctic Frost', accent: '#8fd6ff', badge: 'spark', sections: ['rules', 'schedule'], note: 'Pale ice blue for a clean, formal server.' },
  { key: 'graphite', name: 'Graphite', accent: '#9aa4b2', badge: 'dot', sections: ['rules', 'announcements'], note: 'Neutral grey, for a minimal look.' },
  { key: 'crimson-ink', name: 'Crimson Ink', accent: '#e63946', badge: 'flame', sections: ['rules', 'announcements'], note: 'Strong red for enforcement-heavy servers.' },
  { key: 'moss-stone', name: 'Moss Stone', accent: '#7a8b5c', badge: 'leaf', sections: ['rules', 'schedule'], note: 'Earthy olive that never clashes.' },
  { key: 'dusk-violet', name: 'Dusk Violet', accent: '#a06cd5', badge: 'moon', sections: ['leveling', 'welcome'], note: 'Purple with a little depth.' },
  { key: 'sunrise-peach', name: 'Sunrise Peach', accent: '#ffb38a', badge: 'star', sections: ['welcome', 'schedule'], note: 'Peach for morning check-ins and events.' },
  { key: 'deep-sea', name: 'Deep Sea', accent: '#0b7a99', badge: 'wave', sections: ['rules', 'announcements'], note: 'Dark teal, quiet and professional.' },
  { key: 'copper-plate', name: 'Copper Plate', accent: '#c56b3e', badge: 'ring', sections: ['rules', 'welcome'], note: 'Warm copper, older and a little formal.' },
  { key: 'neon-lime', name: 'Neon Lime', accent: '#c6ff00', badge: 'bolt', sections: ['leveling', 'announcements'], note: 'High-visibility lime for leaderboards.' },
  { key: 'blueprint', name: 'Blueprint', accent: '#2d6cdf', badge: 'prism', sections: ['rules', 'schedule'], note: 'Cobalt, precise, good for schedules.' },
  { key: 'cotton-candy', name: 'Cotton Candy', accent: '#7fd1e8', badge: 'dot', sections: ['welcome', 'roles'], note: 'Light blue and pink territory, friendly.' },
  { key: 'forest-night', name: 'Forest Night', accent: '#2f6b4f', badge: 'moon', sections: ['rules', 'leveling'], note: 'Dark forest green, understated.' },
  { key: 'hot-cocoa', name: 'Hot Cocoa', accent: '#8d5a44', badge: 'ring', sections: ['welcome', 'schedule'], note: 'Brown and cream, cosy community feel.' },
  { key: 'glacier', name: 'Glacier', accent: '#5fc9c1', badge: 'wave', sections: ['rules', 'schedule', 'announcements'], note: 'Cool aqua, clean and modern.' },
  { key: 'sunset-ember', name: 'Sunset Ember', accent: '#ff6b4a', badge: 'flame', sections: ['announcements', 'welcome'], note: 'Coral for a lively server.' },
  { key: 'orchid', name: 'Orchid', accent: '#d56bd6', badge: 'spark', sections: ['roles', 'leveling'], note: 'Magenta with a little sparkle.' },
  { key: 'steel-blue', name: 'Steel Blue', accent: '#5b7f9e', badge: 'dot', sections: ['rules', 'announcements'], note: 'Industrial blue-grey, very legible.' },
  { key: 'honey', name: 'Honey', accent: '#e0a526', badge: 'star', sections: ['welcome', 'leveling'], note: 'Warm honey gold.' },
  { key: 'mint-frost', name: 'Mint Frost', accent: '#7fe0c3', badge: 'leaf', sections: ['welcome', 'roles'], note: 'Mint that stays readable at small sizes.' },
  { key: 'mulberry', name: 'Mulberry', accent: '#8e4585', badge: 'moon', sections: ['rules', 'leveling'], note: 'Deep berry, a little dramatic.' },
  { key: 'sandstone', name: 'Sandstone', accent: '#c9a227', badge: 'ring', sections: ['schedule', 'rules'], note: 'Desert gold, calm and neutral.' },
  { key: 'electric-indigo', name: 'Electric Indigo', accent: '#5e5ce6', badge: 'bolt', sections: ['announcements', 'leveling'], note: 'Bright indigo for a modern look.' },
  { key: 'seafoam', name: 'Seafoam', accent: '#9fe8d0', badge: 'wave', sections: ['welcome', 'schedule'], note: 'Pale seafoam, very soft.' },
  { key: 'charcoal-gold', name: 'Charcoal Gold', accent: '#d4af37', badge: 'star', sections: ['announcements', 'roles'], note: 'Gold on charcoal, a premium feel.' },
  { key: 'bluebell', name: 'Bluebell', accent: '#8ea2ff', badge: 'spark', sections: ['welcome', 'leveling'], note: 'Periwinkle blue, friendly and bright.' },
  { key: 'terracotta', name: 'Terracotta', accent: '#c96f4a', badge: 'flame', sections: ['welcome', 'rules'], note: 'Clay red, warm without being loud.' },
  { key: 'lagoon', name: 'Lagoon', accent: '#00a6a6', badge: 'wave', sections: ['schedule', 'announcements'], note: 'Tropical teal for event-heavy servers.' },
];

export const THEME_KEYS = THEMES.map((theme) => theme.key);
export const DEFAULT_THEME_KEY = 'prism';

const BY_KEY = new Map(THEMES.map((theme) => [theme.key, theme]));

/** A theme by key, always a real object so a stale saved key cannot crash a card. */
export function themeByKey(key) {
  return BY_KEY.get(key) ?? BY_KEY.get(DEFAULT_THEME_KEY);
}

/** `#2fe06b` -> `0x2fe06b`, which is what discord.js wants. */
export function accentToInt(accent, fallback = 0x2fe06b) {
  const match = /^#?([0-9a-f]{6})$/i.exec(String(accent ?? '').trim());
  if (!match) return fallback;
  return Number.parseInt(match[1], 16);
}

export function isValidAccent(value) {
  return /^#?[0-9a-f]{6}$/i.test(String(value ?? '').trim());
}

/** Themes in a section, recommended first, then the rest. */
export function themesForSection(section) {
  const recommended = THEMES.filter((theme) => theme.sections.includes(section));
  const others = THEMES.filter((theme) => !theme.sections.includes(section));
  return { recommended, others };
}

/**
 * Which theme a module is using.
 *
 * Reads `config.theme[module]`, and falls back to the default rather than
 * throwing, so a config written before themes existed still renders.
 */
export function moduleTheme(config, module) {
  const key = config?.theme?.[module];
  return themeByKey(typeof key === 'string' ? key : DEFAULT_THEME_KEY);
}

/**
 * Validate a submitted theme map. Unknown modules and unknown keys are dropped
 * instead of stored, so the dashboard can never write a palette that does not
 * exist.
 */
export function sanitizeThemeMap(input, current = {}) {
  const next = { ...current };
  for (const module of THEME_SECTION_IDS) {
    const key = input?.[module];
    if (typeof key === 'string' && BY_KEY.has(key)) next[module] = key;
  }
  return next;
}
