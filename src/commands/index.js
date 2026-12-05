import setup from './setup.js';
import config from './config.js';
import caseCommand from './case.js';
import report from './report.js';
import scan from './scan.js';
import serverScan from './serverScan.js';
import stats from './stats.js';
import { utilityCommands } from './utility.js';
import { modCommands } from './modtools.js';
import { communityCommands } from './community.js';
import { ownerCommands } from './owner.js';
import { moderationCommands } from './moderation.js';
import { engagementCommands } from './engagement.js';
import { coreCommands } from './core.js';
import { cardCommands } from './cards.js';
import { utilityExtras } from './utilities.js';
import { messageCommands } from './say.js';
import { modmailCommands } from './modmail.js';
import { scheduleCommands } from './schedule.js';
import { suggestionCommands } from './suggestions.js';
import { startCommands } from './start.js';
import build from './build.js';

export const commands = [
  // Core first: /prism, /prism-cmds and /prism-help lead the list.
  ...coreCommands,
  // Owner-only, but listed here so the owner finds it with the other core commands.
  ...startCommands,
  setup,
  config,
  caseCommand,
  report,
  scan,
  serverScan,
  stats,
  ...messageCommands,
  ...modmailCommands,
  ...scheduleCommands,
  ...suggestionCommands,
  build,
  ...utilityCommands,
  ...utilityExtras,
  ...cardCommands,
  ...modCommands,
  ...communityCommands,
  ...moderationCommands,
  ...engagementCommands,
  ...ownerCommands,
];

export const commandMap = new Map(commands.map((command) => [command.data.name, command]));
