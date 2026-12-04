/**
 * Dashboard pages for the newer feature set: automations, ModMail, website post
 * sync and the message sender.
 *
 * Kept apart from render.js so that file stays about the original moderation
 * pages; the shared shell/nav helpers are imported from it.
 */
import { GROUPS } from '../automation/config.js';
import { esc, shell, nav, flashHtml, field, check, optionList } from './render.js';

const bool = (value) => Boolean(value);

/**
 * Discord's <t:...:R> markup only renders inside Discord, so a dashboard page
 * must format its own dates. Local time, unambiguous, with a countdown for
 * future events and "x ago" for past ones (a scan time is in the past).
 */
function when(timestamp) {
  if (!timestamp) return '—';
  const date = new Date(timestamp);
  const stamp = date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  const diff = Math.round((timestamp - Date.now()) / 60_000);
  const span = (minutes) =>
    minutes < 60
      ? `${minutes} min`
      : minutes < 1440
        ? `${Math.round(minutes / 60)} h`
        : `${Math.round(minutes / 1440)} d`;

  if (diff <= 0) {
    const past = Math.abs(diff);
    return `${stamp} <span class="muted">(${past < 1 ? 'just now' : `${span(past)} ago`})</span>`;
  }
  return `${stamp} <span class="muted">(in ${span(diff)})</span>`;
}

function toggleValue(config, key) {
  const parts = key.split('.');
  let cursor = config.automations;
  for (const part of parts) cursor = cursor?.[part];
  return typeof cursor === 'object' && cursor !== null ? bool(cursor.enabled) : bool(cursor);
}

function rawValue(config, f) {
  // A field with scope 'config' lives on the guild config; everything else sits
  // under config.automations.
  const root = f.scope === 'config' ? config : config.automations;
  return f.key.split('.').reduce((value, part) => value?.[part], root);
}

/** Render one field from the automation description. */
function automationField(config, f, channels, voiceChannels, roles, categories) {
  const name = `auto_${f.key.replaceAll('.', '_')}`;
  const value = rawValue(config, f);

  switch (f.type) {
    case 'toggle':
      return `<div class="checkline">${check(name, f.label, toggleValue(config, f.key))}${
        f.hint ? `<span class="muted" style="display:block;margin:-4px 0 12px 24px;font-size:12px">${esc(f.hint)}</span>` : ''
      }</div>`;
    case 'number':
      return field(
        f.label,
        `<input type="number" name="${name}" min="${f.min ?? 0}" max="${f.max ?? 999999}" value="${esc(
          value ?? f.fallback ?? '',
        )}">`,
      );
    case 'text':
      return field(
        f.label,
        f.max && f.max > 200
          ? `<textarea name="${name}" maxlength="${f.max}">${esc(value ?? '')}</textarea>`
          : `<input type="text" name="${name}" maxlength="${f.max ?? 200}" value="${esc(value ?? '')}">`,
        f.hint,
      );
    case 'select':
      return field(
        f.label,
        `<select name="${name}">${f.options
          .map(
            ([id, label]) =>
              `<option value="${esc(id)}"${value === id ? ' selected' : ''}>${esc(label)}</option>`,
          )
          .join('')}</select>`,
      );
    case 'channel': {
      const items = f.key.startsWith('voiceCreate') ? voiceChannels : channels;
      return field(
        f.label,
        `<select name="${name}"><option value="">— none —</option>${optionList(items, value)}</select>`,
      );
    }
    case 'category':
      return field(
        f.label,
        `<select name="${name}"><option value="">— server root —</option>${optionList(categories, value)}</select>`,
      );
    case 'channelList':
      return field(
        f.label,
        `<select name="${name}" multiple>${optionList(
          f.key.includes('voice') ? voiceChannels : channels,
          Array.isArray(value) ? value : [],
        )}</select>`,
        'Hold Ctrl (or Cmd) to pick more than one.',
      );
    case 'roleList':
      return field(
        f.label,
        `<select name="${name}" multiple>${optionList(roles, Array.isArray(value) ? value : [])}</select>`,
        f.hint ?? 'Hold Ctrl (or Cmd) to pick more than one.',
      );
    case 'emojiList':
      return field(
        f.label,
        `<input type="text" name="${name}" value="${esc(Array.isArray(value) ? value.join(', ') : '')}">`,
        f.hint ?? 'Comma separated.',
      );
    default:
      return '';
  }
}

export function automationsPage({ user, guild, config, channels, voiceChannels, roles = [], categories = [], flash }) {
  const sections = GROUPS.map((group) => {
    // Each toggle owns the settings beneath it, so the grid never leaves a hole
    // when one block is taller than its neighbour. A group with no toggles at
    // all (the bypass list) becomes one tall block instead.
    const blocks = [];
    let current = null;

    for (const f of group.fields) {
      const isToggle = f.type === 'toggle';
      // A number/text/channel on the same base key belongs to the toggle above.
      const base = f.key.split('.')[0];
      const continuesCurrent = current && current.base === base && !isToggle;

      if (isToggle || !continuesCurrent) {
        current = { base, toggle: null, fields: [] };
        blocks.push(current);
      }

      if (isToggle) current.toggle = f;
      else current.fields.push(f);
    }

    const body = blocks
      .map((block) => {
        const toggleHtml = block.toggle
          ? automationField(config, block.toggle, channels, voiceChannels, roles, categories)
          : '';
        const settingHtml = block.fields
          .map((f) => automationField(config, f, channels, voiceChannels, roles, categories))
          .join('');
        return `<div class="auto-block">${toggleHtml}${
          settingHtml
            ? `<div class="auto-settings"${block.toggle ? '' : ' style="margin-top:0"'}>${settingHtml}</div>`
            : ''
        }</div>`;
      })
      .join('');

    // A group that produced a single block (no toggles, just settings) fills the
    // row and lays its fields out side by side, instead of being one narrow column.
    const single = blocks.length === 1;

    return `
  <section class="form">
    <h2>${esc(group.title)}</h2>
    <p class="hint">${esc(group.blurb)}</p>
    <div class="auto-grid${single ? ' auto-grid-single' : ''}">${body}</div>
  </section>`;
  }).join('');

  return shell({
    title: 'Automations',
    user,
    body: `
<style>
/* Columns pack the blocks tightly: a tall multi-select does not force a hole
   under its shorter neighbour the way a uniform grid row would. */
.auto-grid{columns:3 260px;column-gap:16px}
.auto-block{
  break-inside:avoid;-webkit-column-break-inside:avoid;
  display:inline-block;width:100%;margin:0 0 16px;
  border:1px solid var(--line);border-radius:12px;padding:14px 16px;background:var(--card2);
}
.auto-block .checkline{margin:0}
.auto-settings{margin-top:12px;display:grid;gap:10px}
.auto-settings label.field{margin:0}
.auto-settings .muted{font-size:12px}
/* A single-block group spans the section and shows its fields in one row. */
.auto-grid-single{columns:1}
.auto-grid-single .auto-settings{grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:14px 18px}
.auto-grid-single .auto-block{display:block}
@media (max-width:640px){.auto-grid{columns:1}}
</style>
${nav(guild.id, 'automations')}
<h1>Automations</h1>
<p class="sub">Each switch is separate. Nothing here runs until you turn it on, except the basic spam and invite filters.</p>
${flashHtml(flash)}
<form method="post" action="/g/${guild.id}/automations">
  <input type="hidden" name="_csrf" value="{{CSRF}}">
  ${sections}
  <div class="actions"><button class="btn" type="submit">Save automations</button></div>
</form>`,
  });
}

export function modmailPage({ user, guild, config, channels, roles, threads, flash }) {
  const mm = config.modmail;

  const threadRows = threads.length
    ? threads
        .map(
          (thread) => `<tr>
  <td>#${thread.id}</td>
  <td>${esc(thread.userTag ?? thread.userId)}</td>
  <td>${thread.channelId ? `<code>${esc(thread.channelId)}</code>` : '—'}</td>
  <td><span class="pill ${thread.status === 'open' ? 'on' : 'off'}">${esc(thread.status)}</span></td>
  <td class="muted">${new Date(thread.lastMessageAt ?? thread.createdAt).toISOString().slice(0, 16).replace('T', ' ')}</td>
</tr>`,
        )
        .join('')
    : '<tr><td colspan="5" class="muted">No conversations yet.</td></tr>';

  const snippetRows = (mm.snippets ?? []).length
    ? mm.snippets
        .map(
          (snippet) => `<tr>
  <td><code>${esc(snippet.name)}</code></td>
  <td>${esc(snippet.body.slice(0, 120))}${snippet.body.length > 120 ? '…' : ''}</td>
  <td>
    <form method="post" action="/g/${guild.id}/modmail/snippets/delete" style="display:inline">
      <input type="hidden" name="_csrf" value="{{CSRF}}">
      <input type="hidden" name="name" value="${esc(snippet.name)}">
      <button class="btn danger small" type="submit">Remove</button>
    </form>
  </td>
</tr>`,
        )
        .join('')
    : '<tr><td colspan="3" class="muted">No snippets yet. Staff can add them here or with /mm-snippet-add.</td></tr>';

  return shell({
    title: 'ModMail',
    user,
    body: `
${nav(guild.id, 'modmail')}
<h1>ModMail</h1>
<p class="sub">A private inbox between your staff and anyone in the server. People write in DMs; staff answer from a private channel.</p>
${flashHtml(flash)}

<form method="post" action="/g/${guild.id}/modmail">
  <input type="hidden" name="_csrf" value="{{CSRF}}">
  <section class="form">
    <h2>Settings</h2>
    <p class="hint">Turn this on only when the inbox channel is private to staff.</p>
    <div class="checks">
      ${check('modmailEnabled', 'Enable ModMail', mm.enabled)}
      ${check('modmailAnonymous', 'Hide staff names from the person', mm.anonymous)}
    </div>
    <div class="row">
      ${field('Inbox channel', `<select name="inboxChannelId"><option value="">— none —</option>${optionList(channels, mm.inboxChannelId)}</select>`, 'New conversations become private channels next to this one.')}
      ${field('Transcript log channel', `<select name="logChannelId"><option value="">— same as inbox —</option>${optionList(channels, mm.logChannelId)}</select>`, 'Closed conversations are saved here as an HTML file.')}
      ${field('Staff role', `<select name="staffRoleId"><option value="">— Manage Messages only —</option>${optionList(roles, mm.staffRoleId)}</select>`, 'Everyone with this role can read every conversation.')}
    </div>
    ${field('Greeting', `<textarea name="greeting" maxlength="1500">${esc(mm.greeting ?? '')}</textarea>`, 'Sent once when a conversation opens. {server} and {user} are replaced.')}
    ${field('Close message', `<textarea name="closeMessage" maxlength="1500">${esc(mm.closeMessage ?? '')}</textarea>`)}
    <div class="actions"><button class="btn" type="submit">Save ModMail settings</button></div>
  </section>
</form>

<section class="form">
  <h2>Snippets</h2>
  <p class="hint">Saved replies staff can send with /mm-snippet. Up to 50.</p>
  <form method="post" action="/g/${guild.id}/modmail/snippets" class="row">
    <input type="hidden" name="_csrf" value="{{CSRF}}">
    ${field('Name', '<input type="text" name="name" maxlength="32" placeholder="refund" required>')}
    ${field('Reply', '<textarea name="body" maxlength="1500" required></textarea>')}
    <div class="actions"><button class="btn secondary" type="submit">Add snippet</button></div>
  </form>
  <div class="scroll"><table>
    <thead><tr><th>Name</th><th>Reply</th><th></th></tr></thead>
    <tbody>${snippetRows}</tbody>
  </table></div>
</section>

<section class="form">
  <h2>Conversations</h2>
  <p class="hint">${threads.filter((entry) => entry.status === 'open').length} open. Closed conversations keep only their transcript.</p>
  <div class="scroll"><table>
    <thead><tr><th>#</th><th>Person</th><th>Channel</th><th>Status</th><th>Last message</th></tr></thead>
    <tbody>${threadRows}</tbody>
  </table></div>
</section>`,
  });
}

export function websitePage({ user, guild, config, channels, posts, flash, siteBase }) {
  const feed = config.websiteFeed;
  const rows = posts.length
    ? posts
        .map(
          (post) => `<tr>
  <td>${esc(post.title ?? post.externalId)}</td>
  <td><code>${esc(post.messageId ?? '—')}</code></td>
  <td><code>${esc(post.channelId ?? '—')}</code></td>
  <td class="muted">${new Date(post.updatedAt ?? post.createdAt).toISOString().slice(0, 16).replace('T', ' ')}</td>
</tr>`,
        )
        .join('')
    : '<tr><td colspan="4" class="muted">Nothing sent yet.</td></tr>';

  const endpoint = `${siteBase}/api/integrations/website-post`;

  return shell({
    title: 'Website posts',
    user,
    body: `
${nav(guild.id, 'website')}
<h1>Website posts</h1>
<p class="sub">Send a blog post or update to Discord, once. Editing the post on your site edits the same message.</p>
${flashHtml(flash)}

<form method="post" action="/g/${guild.id}/website">
  <input type="hidden" name="_csrf" value="{{CSRF}}">
  <section class="form">
    <h2>Feed poller</h2>
    <p class="hint">PRISM checks the feed every five minutes and posts anything new. Items are remembered, so nothing repeats.</p>
    <div class="checks">${check('websiteEnabled', 'Poll the feed', feed.enabled)}</div>
    <div class="row">
      ${field('Feed address', `<input type="text" name="url" value="${esc(feed.url ?? '')}" placeholder="https://your-site.com/rss.xml">`, 'RSS 2.0 or Atom.')}
      ${field('Post to channel', `<select name="channelId"><option value="">— none —</option>${optionList(channels, feed.channelId)}</select>`)}
    </div>
    ${field('Webhook token', `<input type="text" name="token" value="${esc(feed.token ?? '')}" placeholder="a long random string">`, 'The same value goes in the Authorization header of your site request. Leave blank to disable the webhook.')}
    <p class="muted" style="font-size:13px">
      Status: ${feed.lastCheckedAt ? `checked ${new Date(feed.lastCheckedAt).toISOString().slice(0, 16).replace('T', ' ')}` : 'not checked yet'}
      ${feed.lastError ? ` · <span class="sev-high">${esc(feed.lastError)}</span>` : ''}
    </p>
    <div class="actions"><button class="btn" type="submit">Save and post newest item</button></div>
  </section>
</form>

<section class="form">
  <h2>Send from your site</h2>
  <p class="hint">POST JSON to this address with the token in the Authorization header.</p>
  <p><code>${esc(endpoint)}</code></p>
  <pre style="overflow-x:auto;background:#171210;border:1px solid var(--line);border-radius:10px;padding:12px;font-size:12px;white-space:pre-wrap;word-break:break-all">curl -X POST ${esc(endpoint)} \\
  -H "Authorization: Bearer YOUR_TOKEN" \\
  -H "Content-Type: application/json" \\
  -d '{"guildId":"${guild.id}","id":"post-42","action":"Published","title":"Hello","summary":"First post","url":"https://example.com/hello"}'</pre>
  <p class="muted" style="font-size:13px">
    Send <code>"action":"Updated"</code> with the same <code>id</code> to edit the message instead of posting again.
    ${feed.lastPosted ? `Last poll posted ${feed.lastPosted} item(s).` : ''}
  </p>
</section>

<section class="form">
  <h2>Recent posts</h2>
  <div class="scroll"><table>
    <thead><tr><th>Title</th><th>Message</th><th>Channel</th><th>Sent</th></tr></thead>
    <tbody>${rows}</tbody>
  </table></div>
</section>`,
  });
}

export function scheduledPage({ user, guild, config, channels, tasks = [], giveaways = [], flash }) {
  const active = config.automations?.scheduled?.enabled;
  const pending = tasks.filter((task) => task.kind === 'announcement' && task.status === 'pending');

  const taskRows = pending.length
    ? pending
        .slice(0, 25)
        .map(
          (task) => `<tr>
        <td>#${task.id}</td>
        <td>${channels.find((channel) => channel.id === task.channelId)?.name ?? `<code>${esc(task.channelId)}</code>`}</td>
        <td>${when(task.runAt)}</td>
        <td>${task.repeats ? 'Daily' : 'Once'}</td>
        <td>${esc(String(task.payload?.text ?? '').slice(0, 60))}</td>
        <td><form method="post" action="/g/${guild.id}/scheduled/${task.id}/cancel">
          <input type="hidden" name="_csrf" value="{{CSRF}}">
          <button class="btn danger" type="submit">Cancel</button></form></td>
      </tr>`,
        )
        .join('')
    : '<tr><td colspan="6" class="muted">Nothing is scheduled.</td></tr>';

  const giveawayRows = giveaways.length
    ? giveaways
        .slice(0, 25)
        .map(
          (entry) => {
            const wheel = entry.wheel ?? null;
            const drawnHidden = wheel?.state === 'drawn';

            // Before the reveal the winner cell says nothing about who won, which
            // is the promise the host was given. The dashboard must not leak what
            // the channel is hiding.
            const winnerCell = drawnHidden
              ? '<span class="muted">Drawn, not announced</span>'
              : wheel?.state === 'revealed'
                ? esc(
                    (Array.isArray(wheel.winnerIds) && wheel.winnerIds.length
                      ? wheel.winnerIds
                      : wheel.winnerId
                        ? [wheel.winnerId]
                        : []
                    ).join(', ') || '—',
                  )
                : entry.winnerIds?.length
                  ? entry.winnerIds.map((id) => esc(String(id))).join(', ')
                  : '—';

            const controls = drawnHidden
              ? `<div class="row-actions">
                  <form method="post" action="/g/${guild.id}/giveaways/${entry.id}/reveal">
                    <input type="hidden" name="_csrf" value="{{CSRF}}">
                    <button class="btn small" type="submit">Reveal</button></form>
                  <form method="post" action="/g/${guild.id}/giveaways/${entry.id}/hide">
                    <input type="hidden" name="_csrf" value="{{CSRF}}">
                    <button class="btn secondary small" type="submit">Keep hidden</button></form>
                 </div>`
              : entry.status === 'running'
                ? `<form method="post" action="/g/${guild.id}/giveaways/${entry.id}/end">
                    <input type="hidden" name="_csrf" value="{{CSRF}}">
                    <button class="btn secondary small" type="submit">Draw now</button></form>`
                : '';

            const stateLabel =
              wheel?.state === 'drawn'
                ? 'Wheel drawn'
                : wheel?.state === 'revealed'
                  ? 'Announced'
                  : wheel?.state === 'hidden'
                    ? 'Kept hidden'
                    : entry.status === 'running'
                      ? when(entry.endsAt)
                      : esc(entry.status);

            return `<tr>
        <td>${esc(entry.prize)}</td>
        <td>${stateLabel}</td>
        <td>${entry.entries.length}</td>
        <td>${winnerCell}</td>
        <td>${controls}</td>
      </tr>`;
          },
        )
        .join('')
    : '<tr><td colspan="5" class="muted">No giveaways yet. Start one with <code>/giveaway</code>.</td></tr>';

  return shell({
    title: 'Scheduled',
    user,
    body: `
${nav(guild.id, 'scheduled')}
<h1>Scheduled posts &amp; giveaways</h1>
<p class="sub">Queued posts run on the bot, not on a timer in this page, so they survive a restart.</p>
${flashHtml(flash)}
${
  active
    ? ''
    : '<p class="hint" style="color:var(--warn,#ffc857)">Scheduled posts and giveaways are switched off under Automations. Queued posts will wait until you turn them back on.</p>'
}

<section class="form">
  <h2>Scheduled posts</h2>
  <p class="hint">Create one with <code>/schedule</code>. Times show in each member's own zone.</p>
  <table><thead><tr><th>#</th><th>Channel</th><th>Runs</th><th>Repeat</th><th>Text</th><th></th></tr></thead>
  <tbody>${taskRows}</tbody></table>
</section>

<section class="form">
  <h2>Giveaways</h2>
  <p class="hint">Start one with <code>/giveaway</code>. Entries and winners are stored, so a restart keeps them.</p>
  <table><thead><tr><th>Prize</th><th>State</th><th>Entries</th><th>Winner</th><th></th></tr></thead>
  <tbody>${giveawayRows}</tbody></table>
</section>`,
  });
}

export function scanPage({ user, guild, scan, flash }) {
  const hasScan = Boolean(scan?.at);
  const suggestions = (scan?.suggestions ?? []).filter((entry) => !entry.applied);
  const applied = (scan?.suggestions ?? []).filter((entry) => entry.applied);
  const warnings = scan?.warnings ?? [];
  const counts = scan?.summary?.counts ?? {};

  const confidencePill = (value) =>
    value === 'high'
      ? '<span class="pill on">Strong</span>'
      : '<span class="pill warn">Likely</span>';

  const rows = suggestions.length
    ? suggestions
        .map(
          (entry) => `<tr id="pick-${esc(entry.field.replace(/\./g, '-'))}">
        <td>${esc(entry.label)}</td>
        <td>${esc(entry.valueName ?? String(entry.value))}</td>
        <td>${confidencePill(entry.confidence)}</td>
        <td><code>${esc(entry.field)}</code></td>
        <td><form method="post" action="/g/${guild.id}/scan/apply">
          <input type="hidden" name="_csrf" value="{{CSRF}}">
          <input type="hidden" name="field" value="${esc(entry.field)}">
          <button class="btn secondary" type="submit">Use this</button>
        </form></td>
      </tr>
      <tr><td colspan="5" class="muted">${esc(entry.reason ?? '')}</td></tr>`,
        )
        .join('')
    : `<tr><td colspan="5" class="muted">${
        hasScan ? 'Every suggestion has been applied.' : 'No scan yet. Run one below.'
      }</td></tr>`;

  const appliedRows = applied.length
    ? applied
        .map((entry) => `<tr><td>${esc(entry.label)}</td><td>${esc(entry.valueName ?? String(entry.value))}</td></tr>`)
        .join('')
    : '<tr><td colspan="2" class="muted">Nothing applied yet.</td></tr>';

  const autoMod = scan?.summary?.autoMod;
  const autoModText = !autoMod?.supported
    ? 'Discord AutoMod could not be read. The bot needs Manage Server to see it.'
    : autoMod.rules?.length
      ? `${autoMod.rules.length} native rule(s): ${autoMod.rules
          .slice(0, 6)
          .map((rule) => esc(rule.name))
          .join(', ')}`
      : 'No native Discord AutoMod rules in this server.';

  const otherBots = scan?.summary?.bots ?? [];
  const plan = scan?.summary?.importPlan ?? [];
  const suggestedFields = new Set(suggestions.map((entry) => entry.field));

  // Where a setting that needs a value is actually chosen. A "pick a channel"
  // row must never send anyone to an anchor that does not exist.
  const SETTING_PAGE = {
    'logs.channelId': 'logs',
    'welcome.channelId': 'community',
    'autorole.roleIds': 'community',
    'verification.roleId': 'community',
    'tickets.staffRoleId': 'community',
    'tickets.categoryId': 'community',
    'tickets.logChannelId': 'community',
    'modmail.inboxChannelId': 'modmail',
    'modmail.staffRoleId': 'modmail',
    'websiteFeed.channelId': 'website',
  };
  const settingPage = (field) =>
    SETTING_PAGE[field] ??
    (String(field).startsWith('automations.') ? 'automations' : null);

  const botChips = otherBots.length
    ? otherBots
        .map(
          (bot) =>
            `<span class="pill ${bot.key ? 'on' : ''}" title="${esc(bot.id)}">${esc(bot.label)}${
              bot.key ? '' : ' · no mapping'
            }</span>`,
        )
        .join(' ')
    : '<span class="muted">No other bots found in the member list.</span>';

  const STATUS_TEXT = {
    ready: ['Ready', 'on'],
    toggle: ['Switch it on', 'warn'],
    'needs-value': ['Pick a channel', 'warn'],
    manual: ['By hand', ''],
  };

  const planRows = plan.length
    ? plan
        .map((entry) => {
          const [label, tone] = STATUS_TEXT[entry.status] ?? ['By hand', ''];

          // A row that can be finished with one click gets a button. Everything
          // else is text, because pretending a click can copy another bot's
          // private database would be a lie.
          let action = '<span class="muted">—</span>';
          if (entry.status === 'toggle' && entry.toggles?.length) {
            action = `<form method="post" action="/g/${guild.id}/scan/import">
              <input type="hidden" name="_csrf" value="{{CSRF}}">
              <input type="hidden" name="action" value="toggle">
              ${entry.toggles
                .map((key) => `<input type="hidden" name="key" value="${esc(key)}">`)
                .join('')}
              <button class="btn secondary" type="submit">Turn on</button>
            </form>`;
          } else if (entry.status === 'toggle' && entry.module) {
            action = `<form method="post" action="/g/${guild.id}/scan/import">
              <input type="hidden" name="_csrf" value="{{CSRF}}">
              <input type="hidden" name="action" value="module">
              <input type="hidden" name="key" value="${esc(entry.module)}">
              <button class="btn secondary" type="submit">Turn on</button>
            </form>`;
          } else if (entry.status === 'needs-value' && entry.field) {
            // Point at the row below when the scan already has a channel for
            // this field, otherwise at the page where it is actually chosen.
            const page = settingPage(entry.field);
            const href = suggestedFields.has(entry.field)
              ? `#pick-${entry.field.replace(/\./g, '-')}`
              : page
                ? `/g/${guild.id}/${page}`
                : null;
            action = href
              ? `<a class="btn secondary" href="${esc(href)}">${suggestedFields.has(entry.field) ? 'Choose below' : 'Set this up'}</a>`
              : '<span class="muted">—</span>';
          }

          return `<tr>
        <td>${esc(entry.bot)}</td>
        <td>${esc(entry.area ?? 'Everything it does')}</td>
        <td>${esc(entry.prism ?? 'Nothing equivalent')}</td>
        <td><span class="pill ${tone}">${label}</span></td>
        <td>${action}</td>
      </tr>${
        entry.detail
          ? `<tr><td colspan="5" class="muted">${esc(entry.detail)}</td></tr>`
          : ''
      }`;
        })
        .join('')
    : '';

  const readyCount = plan.filter((entry) => entry.status === 'ready').length;
  const sync = scan?.autoSync;

  return shell({
    title: 'Server scan',
    user,
    body: `
${nav(guild.id, 'scan')}
<h1>Server scan</h1>
<p class="sub">PRISM read what already exists in this server. Nothing changes until you press Use this.</p>
${flashHtml(flash)}

<section class="form">
  <h2>What was found</h2>
  <p class="hint">
    ${hasScan ? `Last scanned ${when(scan.at)}${scan.by === 'system' ? ' automatically when PRISM joined' : ''}.` : 'This server has not been scanned yet.'}
  </p>
  <div class="row">
    ${field('Text channels', `<input type="text" value="${esc(String(counts.textChannels ?? '—'))}" readonly>`)}
    ${field('Voice channels', `<input type="text" value="${esc(String(counts.voiceChannels ?? '—'))}" readonly>`)}
    ${field('Roles', `<input type="text" value="${esc(String(counts.roles ?? '—'))}" readonly>`)}
  </div>
  <p class="hint"><strong>Discord AutoMod:</strong> ${autoModText}</p>
  ${
    warnings.length
      ? `<div class="banner bad">${warnings.map((line) => esc(line)).join('<br>')}</div>`
      : ''
  }
  <form method="post" action="/g/${guild.id}/scan">
    <input type="hidden" name="_csrf" value="{{CSRF}}">
    <button class="btn" type="submit">${hasScan ? 'Scan again' : 'Scan this server'}</button>
  </form>
</section>

<section class="form">
  <h2>Moving over from another bot</h2>
  <p class="hint">
    Bots already in this server: ${botChips}
  </p>
  ${
    sync && (sync.applied?.length || sync.toggles?.length)
      ? `<div class="banner ok">
          <strong>Set up automatically when PRISM joined.</strong>
          ${sync.bots?.length ? ` Carried over from ${sync.bots.map((bot) => esc(bot)).join(', ')}: ` : ' '}
          ${[
            sync.applied?.length
              ? `${sync.applied.length} setting${sync.applied.length === 1 ? '' : 's'} filled in`
              : '',
            sync.toggles?.length
              ? `${sync.toggles.length} filter${sync.toggles.length === 1 ? '' : 's'} switched on`
              : '',
          ]
            .filter(Boolean)
            .join(' and ')}.
          Anything below still marked <span class="pill warn">Switch it on</span> or
          <span class="pill warn">Pick a channel</span> was left alone on purpose: it was only a guess.
        </div>`
      : ''
  }
  ${
    plan.length
      ? `<p class="hint">
          ${readyCount} of ${plan.length} of their jobs already line up with PRISM.
          Read the right-hand column: anything marked <span class="pill warn">Switch it on</span>
          or <span class="pill warn">Pick a channel</span> takes one click below, and
          <span class="pill">By hand</span> means it genuinely cannot be copied.
        </p>
        <table><thead><tr><th>Bot</th><th>What it does now</th><th>What PRISM uses</th><th>State</th><th></th></tr></thead>
        <tbody>${planRows}</tbody></table>
        <p class="hint" style="margin-top:14px">
          Their word lists, command code and old case history live in their own private databases.
          Nothing can read those, including PRISM. This carries the server's structure across, so you
          do not pick the same channels and roles again.
        </p>`
      : `<p class="hint">
          No known bots were found, so there is nothing to map. If you are moving from one, add it and
          run the scan again.
        </p>`
  }
</section>

<section class="form">
  <h2>Suggested settings</h2>
  <p class="hint">Each one fills a field that is currently empty. Apply what fits; ignore the rest.</p>
  <table><thead><tr><th>Setting</th><th>Use</th><th>Confidence</th><th>Field</th><th></th></tr></thead>
  <tbody>${rows}</tbody></table>
  ${
    suggestions.length
      ? `<form method="post" action="/g/${guild.id}/scan/apply" style="margin-top:16px">
          <input type="hidden" name="_csrf" value="{{CSRF}}">
          <input type="hidden" name="applyAll" value="on">
          <button class="btn" type="submit">Apply all ${suggestions.length}</button>
        </form>`
      : ''
  }
</section>

<section class="form">
  <h2>Already applied</h2>
  <table><thead><tr><th>Setting</th><th>Value</th></tr></thead><tbody>${appliedRows}</tbody></table>
</section>

<section class="form">
  <h2>Where this stops</h2>
  <p class="hint">
    The scan reads channel names, topics, categories, roles and Discord's own AutoMod rules, because those live in your server.
    Another bot's settings, like Carl-bot's automod words or Sapphire's log mapping, are kept in that bot's private database and
    cannot be read by anyone else. If you are moving from one of them, this gets the structure right; their internal rules still
    have to be redone once in PRISM.
  </p>
</section>`,
  });
}

export function sendPage({ user, guild, config, channels, flash }) {
  return shell({
    title: 'Send a message',
    user,
    body: `
${nav(guild.id, 'send')}
<h1>Send a message</h1>
<p class="sub">Post as PRISM into any channel you can see. Plain text, an embed, or both.</p>
${flashHtml(flash)}
<form method="post" action="/g/${guild.id}/send">
  <input type="hidden" name="_csrf" value="{{CSRF}}">
  <section class="form">
    <h2>Message</h2>
    <div class="row">
      ${field('Channel', `<select name="channelId" required><option value="">— pick one —</option>${optionList(channels, '')}</select>`)}
      ${field('Colour (optional)', '<input type="text" name="color" maxlength="7" placeholder="#2fe06b">')}
    </div>
    ${field('Text', '<textarea name="content" maxlength="2000" placeholder="Up to 2,000 characters."></textarea>')}
    ${field('Embed title (optional)', '<input type="text" name="title" maxlength="256">')}
    ${field('Embed description (optional)', '<textarea name="description" maxlength="4000"></textarea>')}
    <div class="actions"><button class="btn" type="submit">Send message</button></div>
  </section>
</form>`,
  });
}
