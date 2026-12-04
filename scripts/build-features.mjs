// Generate site/features.html from the bot's own source.
//
// Run after adding a command or an automation, and before publishing the site:
//   node scripts/build-features.mjs
//
// The point of generating rather than hand-writing: a feature page that lists
// things the bot does not do is the one page on a site that loses trust completely.
import { writeFileSync } from 'node:fs';
import { commands } from '../src/commands/index.js';
import { renderFeatureList } from '../src/site/featureList.js';
import { RULE_INTENTS } from '../src/services/rules.js';
import { PURPOSES } from '../src/services/builder.js';

// Services that run on their own, counted by the page header. Kept as an explicit
// list rather than a directory scan: a new file in `services/` is not automatically
// a feature, and counting it would inflate the number.
const SERVICES = [
  'appeals',
  'autorespond',
  'autoSync',
  'counting',
  'customCommands',
  'feedPoller',
  'guildLog',
  'icon',
  'joinFlow',
  'keepalive',
  'levels',
  'messages',
  'modmail',
  'presets',
  'rejoin',
  'rules',
  'scanner',
  'scheduler',
  'shop',
  'suggestions',
  'templates',
  'ticketBuffer',
  'tickets',
  'utilities',
  'verification',
  'websiteFeed',
  'wheel',
];

const html = renderFeatureList({
  commands,
  services: SERVICES.length,
  rules: RULE_INTENTS.length,
  builder: PURPOSES.length,
});

writeFileSync(new URL('../site/features.html', import.meta.url), html);
console.log(`site/features.html written (${commands.length} commands, ${html.length} bytes)`);
