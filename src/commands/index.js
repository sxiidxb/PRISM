import setup from './setup.js';
import config from './config.js';
import caseCommand from './case.js';
import report from './report.js';
import scan from './scan.js';
import stats from './stats.js';
import { utilityCommands } from './utility.js';
import { modCommands } from './modtools.js';
import { communityCommands } from './community.js';
import { ownerCommands } from './owner.js';
import { moderationCommands } from './moderation.js';
import { engagementCommands } from './engagement.js';

export const commands = [
  setup,
  config,
  caseCommand,
  report,
  scan,
  stats,
  ...utilityCommands,
  ...modCommands,
  ...communityCommands,
  ...moderationCommands,
  ...engagementCommands,
  ...ownerCommands,
];

export const commandMap = new Map(commands.map((command) => [command.data.name, command]));
