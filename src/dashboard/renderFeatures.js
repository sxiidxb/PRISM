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

function toggleValue(config, key) {
  const parts = key.split('.');
  let cursor = config.automations;
  for (const part of parts) cursor = cursor?.[part];
  return typeof cursor === 'object' && cursor !== null ? bool(cursor.enabled) : bool(cursor);
}

function rawValue(config, key) {
  return key.split('.').reduce((value, part) => value?.[part], config.automations);
}

/** Render one field from the automation description. */
function automationField(config, f, channels, voiceChannels) {
  const name = `auto_${f.key.replaceAll('.', '_')}`;
  const value = rawValue(config, f.key);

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
    case 'channelList':
      return field(
        f.label,
        `<select name="${name}" multiple>${optionList(
          f.key.includes('voice') ? voiceChannels : channels,
          Array.isArray(value) ? value : [],
        )}</select>`,
        'Hold Ctrl (or Cmd) to pick more than one.',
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

export function automationsPage({ user, guild, config, channels, voiceChannels, flash }) {
  const sections = GROUPS.map((group) => {
    // Each toggle owns the settings beneath it, so the grid never leaves a hole
    // when one block is taller than its neighbour.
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
          ? automationField(config, block.toggle, channels, voiceChannels)
          : '';
        const settingHtml = block.fields
          .map((f) => automationField(config, f, channels, voiceChannels))
          .join('');
        return `<div class="auto-block">${toggleHtml}${
          settingHtml ? `<div class="auto-settings">${settingHtml}</div>` : ''
        }</div>`;
      })
      .join('');

    return `
  <section class="form">
    <h2>${esc(group.title)}</h2>
    <p class="hint">${esc(group.blurb)}</p>
    <div class="auto-grid">${body}</div>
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
