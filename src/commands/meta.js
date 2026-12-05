/**
 * Command catalogue metadata.
 *
 * Discord only knows the name and description of a command. The category and
 * the "what this actually does" line live here so /prism-cmds can group things
 * without the command files having to know about each other.
 *
 * Add a command, add a line here. Anything missing falls into "Other".
 */

export const CATEGORIES = [
  { id: 'core', label: 'Getting started', hint: 'Dashboard links and help' },
  { id: 'moderation', label: 'Moderation', hint: 'Punish, clean up, slow down' },
  { id: 'protection', label: 'Protection', hint: 'Scanning and cases' },
  { id: 'community', label: 'Community', hint: 'Polls, announcements, roles' },
  { id: 'growth', label: 'Building and growing', hint: 'Set a server up, and keep it active' },
  { id: 'support', label: 'Support', hint: 'Tickets and ModMail' },
  { id: 'utility', label: 'Utility', hint: 'Information commands' },
  { id: 'owner', label: 'Owner', hint: 'Bot-level controls' },
];

/** command name -> { category, note } */
export const COMMAND_META = {
  prism: { category: 'core', note: 'Open the dashboard for this server' },
  'start-prism': { category: 'core', note: 'Owner only: open the local dashboard' },
  'prism-cmds': { category: 'core', note: 'Browse every command by category' },
  'prism-help': { category: 'core', note: 'A short guided tour' },
  setup: { category: 'core', note: 'First-run setup' },
  config: { category: 'protection', note: 'Change protection settings' },

  ban: { category: 'moderation', note: 'Ban a member' },
  kick: { category: 'moderation', note: 'Kick a member' },
  timeout: { category: 'moderation', note: 'Mute a member for a while' },
  clear: { category: 'moderation', note: 'Delete recent messages' },
  purge: { category: 'moderation', note: 'Bulk delete, optionally by member' },
  slowmode: { category: 'moderation', note: 'Set channel slowmode' },
  case: { category: 'protection', note: 'Look up a moderation case' },
  report: { category: 'protection', note: 'Report a message to staff' },
  scan: { category: 'protection', note: 'Test text against the filters' },
  'prism-scan': { category: 'protection', note: 'Read the server and suggest settings' },
  stats: { category: 'protection', note: 'Server protection summary' },
  summary: { category: 'protection', note: 'Recent activity digest' },

  poll: { category: 'community', note: 'Start a poll' },
  announce: { category: 'community', note: 'Post an announcement embed' },
  remind: { category: 'community', note: 'Set a reminder' },
  'ticket-setup': { category: 'support', note: 'Post the ticket panel' },
  rolepanel: { category: 'community', note: 'Post a self-assign role panel' },
  rank: { category: 'community', note: 'Your XP, level, points and weekly reset' },
  leaderboard: { category: 'community', note: 'Top members by total or weekly XP' },

  // Personalisation: the stamped cards and the palette behind them.
  theme: { category: 'community', note: 'See or restyle the card colours' },
  'welcome-card': { category: 'community', note: 'Post the styled welcome card' },
  'rules-card': { category: 'community', note: 'Post the formatted rules card' },
  'schedule-card': { category: 'community', note: 'Post the weekly schedule card' },
  'announce-card': { category: 'community', note: 'Post a themed announcement' },

  // Economy: what members spend the points on.
  shop: { category: 'community', note: 'Spend your points in the server shop' },
  achievements: { category: 'community', note: 'Which achievements you have unlocked' },
  invites: { category: 'community', note: 'How many members someone has invited' },
  birthday: { category: 'community', note: 'Set your birthday' },

  // Scheduled posts keep their own group: `/schedule` without `/schedule-list`
  // and `/schedule-cancel` is a one-way door, and those are the commands people
  // go looking for after they have already scheduled something, not before.
  schedule: { category: 'community', note: 'Post something later' },
  'schedule-list': { category: 'community', note: 'List scheduled posts' },
  'schedule-cancel': { category: 'community', note: 'Cancel a scheduled post' },

  // Growth: the two features that set a server up rather than police it.
  'prism-build': { category: 'growth', note: 'Ask for the details, explain the plan, then build the channels, roles and permissions' },
  giveaway: { category: 'growth', note: 'Run a timed giveaway with a spinner wheel' },
  suggestion: { category: 'growth', note: 'Approve or decline a suggestion' },

  say: { category: 'utility', note: 'Send a message as PRISM' },
  help: { category: 'utility', note: 'What PRISM can do' },
  ping: { category: 'utility', note: 'Check PRISM is awake' },
  userinfo: { category: 'utility', note: 'Member details' },
  serverinfo: { category: 'utility', note: 'Server details' },
  avatar: { category: 'utility', note: 'Show a member avatar' },

  modmail: { category: 'support', note: 'Open a private line to staff' },
  'modmail-setup': { category: 'support', note: 'Turn ModMail on' },
  'mm-reply': { category: 'support', note: 'Reply to a ModMail thread' },
  'mm-areply': { category: 'support', note: 'Reply anonymously' },
  'mm-snippet': { category: 'support', note: 'Reply with a saved snippet' },
  'mm-snippet-add': { category: 'support', note: 'Save a ModMail snippet' },
  'mm-close': { category: 'support', note: 'Close a ModMail thread' },

  // Utilities: lookups and things that create or change a channel.
  embed: { category: 'utility', note: 'Post a formatted embed from a form' },
  search: { category: 'utility', note: 'Find a member, channel, role or emoji' },
  'temp-channel': { category: 'utility', note: 'Create a channel that deletes itself' },
  'timed-message': { category: 'utility', note: 'Post the same message on a timer' },
  'leaderboard-link': { category: 'utility', note: 'Get a shareable leaderboard link' },
};

export function metaFor(name) {
  if (COMMAND_META[name]) return COMMAND_META[name];
  if (name.startsWith('prism-')) return { category: 'owner', note: 'Owner only' };
  return { category: 'utility', note: '' };
}

/**
 * Group the loaded commands for display. Discord caps a select menu at 25
 * options, so categories are merged if a bot somehow has more than that.
 */
export function groupCommands(commands) {
  const groups = new Map();
  for (const category of CATEGORIES) groups.set(category.id, { ...category, commands: [] });

  for (const command of commands) {
    const name = command.data.name;
    const { category, note } = metaFor(name);
    const group = groups.get(category) ?? groups.get('utility');
    group.commands.push({ name, description: command.data.description ?? '', note });
  }

  return [...groups.values()]
    .map((group) => ({
      ...group,
      commands: group.commands.sort((a, b) => a.name.localeCompare(b.name)),
    }))
    .filter((group) => group.commands.length > 0);
}
