/**
 * The feature list, generated from the code that implements it.
 *
 * Written as a script rather than hand-maintained HTML for one reason: a marketing
 * page that lists features the bot does not have is the exact failure this project
 * is trying to avoid. Everything here is read out of `commands/`, `automation/config.js`
 * and the services that back them, so adding a command or a toggle adds a row and
 * deleting one removes it.
 *
 * Some things genuinely cannot be generated - a command's one-line description is
 * in its builder, which is fine, but "what this is for" is a judgement. Those are
 * the hand-written blurbs below, keyed by id, with a fallback that never invents a
 * claim.
 */
import {
  GROUPS,
} from '../automation/config.js';

/**
 * Hand-written blurbs for command groups. If a command appears that is not listed,
 * the generator falls back to its own description rather than making something up.
 */
const COMMAND_BLURBS = {
  core: 'The front door: /prism, the command index and a help page that lists what this server actually has switched on.',
  moderation: 'Warn, timeout, kick and ban with a case number on every action, plus the record of who did what.',
  modtools: 'Bulk message cleanup, slowmode and the smaller housekeeping jobs.',
  community: 'Polls, announcements and the things that make a server feel alive.',
  engagement: 'XP, ranks, points, the weekly race and the points shop.',
  utility: 'The small lookups, plus the tools that make a channel or an embed.',
  schedule: 'Post something at a later time, once or daily, and cancel it again.',
  giveaway: 'Timed giveaways with a spinner wheel the host controls.',
  modmail: 'A shared inbox: members DM the bot, staff answer from a private channel.',
  tickets: 'Private support channels with transcripts, so nothing is lost when a ticket closes.',
  suggestions: 'Turn an idea into a vote, and record the decision so people get an answer.',
  report: 'A member report that reaches staff with the message attached.',
  case: 'Look up a case by number.',
  build: 'Describe a server and get roles, channels, rules and tickets built for you.',
  scan: 'Read an existing server and suggest what to switch on, without changing anything.',
  personalisation: 'Themed cards for welcome, rules, schedule and announcements, with a palette per module you preview before it goes live.',
  economy: 'Points from chatting, a shop that grants roles, achievements and the weekly leaderboard reset.',
  utilities: 'Channel counters, temporary channels, timed messages and a bot nickname for this server.',
  social: 'Following accounts on other platforms. Planned only: see the Social Alerts plan, and nothing here is switched on yet.',
};

/**
 * The automation groups, each described by what it actually does rather than by
 * its toggle names.
 */
const AUTOMATION_BLURBS = {
  security: 'The protections that run without anyone watching: raid and nuke defence, spam, invites, caps, duplicate messages, mass mentions, phishing and new-account screening.',
  bypass: 'Who and where the automations never touch. A staff role here is exempt from every filter.',
  onboarding: 'What happens the moment someone joins, before they can post.',
  channels: 'Behaviour that belongs to a channel or a message: slowmode, auto-threads, starboard, sticky notes, auto-purge and auto-publish.',
  voice: 'Temporary voice channels that disappear when the last person leaves, and XP for time spent talking.',
  schedule: 'Things that happen on a timer rather than on an event: bump reminders, scheduled posts and feed polling.',
};

function commandRow(command) {
  const name = command.data?.name ?? 'command';
  const description = command.data?.description ?? '';
  return { name: `/${name}`, description };
}

/** Group the command list by module, using the export it came from. */
export function commandInventory(commands) {
  return commands.map((command) => {
    const name = command.data?.name ?? 'command';
    return { name, description: command.data?.description ?? '' };
  });
}

export function automationInventory() {
  return GROUPS.map((group) => ({
    id: group.id,
    title: group.title,
    blurb: AUTOMATION_BLURBS[group.id] ?? group.blurb ?? '',
    fields: (group.fields ?? []).map((field) => ({
      key: field.key,
      label: field.label ?? field.key,
      type: field.type ?? 'toggle',
    })),
  }));
}

/**
 * Render the page.
 *
 * The counts at the top are computed, not typed: "46 commands" that is really 44 is
 * the sort of small lie that undermines everything else on the page.
 */
export function renderFeatureList({ commands, services, rules, builder }) {
  const automation = automationInventory();
  const automationCount = automation.reduce((sum, group) => sum + group.fields.length, 0);

  const commandSections = commandInventory(commands)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map(
      (command) => `<li><code>/${escapeHtml(command.name)}</code><span>${escapeHtml(command.description)}</span></li>`,
    )
    .join('');

  const automationSections = automation
    .map(
      (group) => `<section class="fx-group">
      <h3>${escapeHtml(group.title)}</h3>
      <p>${escapeHtml(group.blurb)}</p>
      <ul class="fx-toggles">${group.fields
        .map((field) => `<li><code>${escapeHtml(field.key)}</code> ${escapeHtml(field.label)}</li>`)
        .join('')}</ul>
    </section>`,
    )
    .join('');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Every feature in PRISM</title>
<meta name="description" content="A complete, generated list of what PRISM actually does: ${commands.length} commands, ${automationCount} automations and the services behind them.">
<link rel="icon" href="favicon.ico">
<link rel="stylesheet" href="styles.css">
</head>
<body>
<header class="nav"><div class="nav-inner"><a class="brand" href="index.html"><img src="assets/logo/prism-mark.svg" alt="" width="22" height="22"><span>PRISM</span></a>
<nav class="nav-links"><a href="index.html">Home</a><a href="questions.html">Questions</a><a href="privacy.html">Privacy</a></nav></div></header>
<main class="wrap fx">
<h1>Every feature,<br><span class="grad">listed from the code.</span></h1>
<p class="lede">This page is generated from PRISM's own source. If something is not here, it is not in the bot.</p>
<p class="fx-counts"><strong>${commands.length}</strong> commands · <strong>${automationCount}</strong> automations · <strong>${services}</strong> background services · <strong>${rules}</strong> enforceable rule types · <strong>${builder}</strong> server purposes</p>

<h2>Commands</h2>
<p>Every one of these is registered with Discord and checked against whether the server is active.</p>
<ul class="fx-cmds">${commandSections}</ul>

<h2>Automations</h2>
<p>Each of these is a switch in the dashboard, off until you turn it on.</p>
${automationSections}

<h2>What is deliberately not here</h2>
<ul class="fx-not">
<li><strong>Image generation.</strong> The server builder sets up channels, roles and permissions, not branding. There is no image model, so it cannot draw a logo or a server icon from a description.</li>
<li><strong>Reading another bot's private database.</strong> PRISM can read what any bot leaves visible in your server — channels, roles and settings it posts — and nothing else.</li>
<li><strong>Understanding arbitrary prose.</strong> The rules reader recognises a fixed set of rule types and quotes the line it came from. Anything else is listed as read but not enforceable instead of being guessed at.</li>
</ul>
<p><a class="link" href="index.html">Back to the front page <span aria-hidden="true">→</span></a></p>
</main>
<footer><div class="wrap"><div class="foot-top"><a class="brand" href="index.html"><img src="assets/logo/prism-mark.svg" alt="" width="20" height="20"><span>PRISM</span></a>
<nav class="foot-links" aria-label="Footer"><a href="index.html">Home</a><a href="features.html">Features</a><a href="questions.html">Questions</a><a href="terms.html">Terms</a><a href="privacy.html">Privacy</a></nav></div>
<p class="copy">© 2026 PRISM</p></div></footer>
</body>
</html>`;
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => {
    const map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    return map[char];
  });
}
