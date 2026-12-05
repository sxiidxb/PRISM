import { env } from '../config.js';

const ACTION_LABELS = {
  none: 'Log only',
  delete: 'Delete message',
  warn: 'Warn',
  timeout: 'Timeout',
  kick: 'Kick',
  ban: 'Ban',
};

export function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => {
    const map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    return map[char];
  });
}

// Every page is built from templates that carry the session's CSRF token.
// Without this swap the token would stay as the literal "{{CSRF}}" and every
// save would be rejected as forged.
/**
 * Fill in per-request placeholders.
 *
 * `CSRF` is the only stateful one. `OWNER_NAV` is a small markup fragment rather
 * than a boolean because the header is assembled before this runs; keeping it here
 * means every page gets the owner link without each renderer passing it through.
 */
function withCsrf(html, token, { isOwner = false } = {}) {
  return html
    .split('{{CSRF}}')
    .join(esc(token ?? ''))
    .split('<!--OWNER_LINK-->')
    .join(isOwner ? '<a href="/admin">Owner panel</a>' : '');
}

// Exported so a test can assert the dashboard palette stays in step with the
// public site's stylesheet. Nothing else should import it.
export const STYLE = `
/* PRISM dashboard.
   Deliberately the same design language as the public site: white page, quiet
   grey tiles, one blue action, Apple-style type. The dashboard used to be a dark
   charcoal panel with green accents, which made the product look like two
   different things depending on whether you were reading the site or using it.

   --green is kept as an alias for --accent rather than renamed everywhere:
   hundreds of rules below already say var(--green), and a mass rename is a risk
   with no visible benefit. New rules should use --accent. */
:root{
  --bg:#ffffff; --card:#ffffff; --card2:#f5f5f7; --soft:#f5f5f7;
  --line:#e6e6eb; --line-2:#dcdce2;
  --text:#1d1d1f; --muted:#6b6b71; --muted-2:#5f5f66;
  --accent:#0066cc; --accent-2:#0071e3; --green:var(--accent); --green-dim:#0a4d99;
  --good:#1a7f37; --good-bg:#eefaf1; --good-line:#bfe6cb;
  --warn:#8a6100; --warn-bg:#fff8e6; --warn-line:#f2dda2;
  --danger:#b42318; --danger-bg:#fdf0f0; --danger-line:#f5c2c2;
  --info:#0b4a9e; --info-bg:#eef4ff; --info-line:#c7dbff;
  --r:18px; --ease:cubic-bezier(.28,.11,.32,1);
}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;background:var(--bg);color:var(--text);
  font:15px/1.55 -apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;
  letter-spacing:-.01em;-webkit-font-smoothing:antialiased}
a{color:var(--accent);text-decoration:none}
a:hover{text-decoration:underline;text-underline-offset:2px}
.top{position:sticky;top:0;z-index:20;display:flex;align-items:center;justify-content:space-between;gap:16px;
  padding:0 28px;height:52px;background:rgba(255,255,255,.82);
  backdrop-filter:saturate(180%) blur(20px);-webkit-backdrop-filter:saturate(180%) blur(20px);
  border-bottom:1px solid var(--line)}
.brand{display:flex;align-items:center;gap:9px;color:var(--text);font-weight:600;letter-spacing:.06em;font-size:15px}
.brand:hover{text-decoration:none}
/* The same prism mark the public site uses, so the header reads as one product
   rather than two. The .ring is the fallback if that file is ever unavailable. */
.brand img{width:22px;height:22px;flex:none}
.ring{width:26px;height:26px;border-radius:50%;border:2.5px solid var(--accent);display:grid;place-items:center;
  font-size:10px;font-weight:800;color:var(--accent);letter-spacing:0}
.who{display:flex;align-items:center;gap:12px;color:var(--muted);font-size:13px}
.who img{width:28px;height:28px;border-radius:50%}
main{max-width:1080px;margin:0 auto;padding:40px 22px 72px}
.hero{background:var(--card);border:1px solid var(--line);border-radius:24px;padding:36px;margin:6vh auto 0;max-width:620px;
  box-shadow:0 1px 2px rgba(0,0,0,.04),0 12px 40px rgba(0,0,0,.05)}
.hero .brand{font-size:26px;letter-spacing:.2em;font-weight:700}
.hero .brand img{width:38px;height:38px}
.hero .ring{width:38px;height:38px;font-size:13px}
.hero .phonetic{color:var(--muted);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;margin:12px 0 18px;font-size:13px}
.hero p.tag{color:var(--muted-2);font-size:16px;margin:0 0 22px}
/* The four steps, on the sign-in page. Numbered by the counter rather than by
   markup so the list stays a plain <ol> for a screen reader. */
.signin-steps{list-style:none;counter-reset:step;margin:26px 0 0;padding:0;text-align:left}
.signin-steps li{counter-increment:step;position:relative;padding:0 0 16px 38px;border-left:1px solid var(--line);margin-left:11px}
.signin-steps li:last-child{border-left-color:transparent;padding-bottom:0}
.signin-steps li::before{content:counter(step);position:absolute;left:-11px;top:-2px;width:22px;height:22px;border-radius:50%;
  background:var(--card);border:1px solid var(--line-2);color:var(--accent);font-size:11px;font-weight:700;display:grid;place-items:center}
.signin-steps h3{margin:0 0 2px;font-size:14px;font-weight:600;color:var(--text)}
.signin-steps p{margin:0;font-size:13px;color:var(--muted)}
.btn{display:inline-flex;align-items:center;justify-content:center;border:0;border-radius:980px;padding:0 22px;min-height:38px;
  font-weight:500;font-size:14px;cursor:pointer;background:var(--accent);color:#fff;transition:background .2s var(--ease)}
.btn:hover{background:var(--accent-2);text-decoration:none}
.btn:active{transform:scale(.99)}
.btn.secondary{background:var(--card);color:var(--accent);border:1px solid var(--line-2)}
.btn.secondary:hover{background:var(--soft)}
.btn.danger{background:var(--danger-bg);color:var(--danger);border:1px solid var(--danger-line)}
.btn.danger:hover{background:#fbe4e4}
.btn.small{padding:0 14px;min-height:30px;font-size:12.5px;font-weight:500}
h1{font-size:clamp(28px,3.6vw,40px);line-height:1.08;font-weight:600;letter-spacing:-.03em;margin:0 0 10px}
h2{font-size:20px;line-height:1.25;font-weight:600;letter-spacing:-.02em;margin:0 0 6px}
p.sub{color:var(--muted);margin:0 0 24px;font-size:17px}
.grid{display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(210px,1fr))}
.card{background:var(--card);border:1px solid var(--line);border-radius:var(--r);padding:20px;
  box-shadow:0 1px 2px rgba(0,0,0,.03)}
.card h3{margin:0 0 6px;font-size:11.5px;color:var(--muted);font-weight:600;text-transform:uppercase;letter-spacing:.08em}
.big{font-size:30px;font-weight:600;line-height:1.1;letter-spacing:-.02em}
.pill{display:inline-block;border-radius:999px;padding:3px 10px;font-size:12px;font-weight:600;border:1px solid var(--line-2);color:var(--muted);background:var(--soft)}
.pill.on{color:#fff;background:var(--accent);border-color:var(--accent)}
.pill.off{background:var(--soft);color:var(--muted)}
.pill.warn{color:var(--warn);background:var(--warn-bg);border-color:var(--warn-line)}
.pill.ok{color:var(--good);background:var(--good-bg);border-color:var(--good-line)}
.two-col{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:18px}
.swatch{display:inline-block;width:14px;height:14px;border-radius:4px;vertical-align:-2px;box-shadow:inset 0 0 0 1px rgba(0,0,0,.12)}
/* A preview of message text as Discord renders it, so it stays dark on purpose:
   it is a simulation of someone else's UI, not part of this page. */
.rules-preview{white-space:pre-wrap;font:13px/1.65 ui-monospace,SFMono-Regular,Menlo,monospace;background:#313338;border:1px solid #26272b;border-radius:12px;padding:16px;margin:0 0 10px;color:#dbdee1}
.step-list{margin:0;padding-left:20px;font-size:14px;line-height:1.7}
.step-list li{margin-bottom:2px}
.ladder{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px}.ladder-row{margin:0}
.cmd-row{border:1px solid var(--line);border-radius:12px;padding:14px;margin-bottom:12px;background:var(--card2)}
.cmd-row .row{display:grid;grid-template-columns:1fr 150px;gap:12px}
.tabs{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 24px}
.tabs a{padding:7px 14px;border-radius:980px;color:var(--muted-2);border:1px solid transparent;font-size:14px}
.tabs a:hover{background:var(--soft);text-decoration:none}
.tabs a.active{color:var(--text);background:var(--soft);border-color:var(--line)}
section.form{background:var(--card);border:1px solid var(--line);border-radius:var(--r);padding:22px;margin-bottom:18px;
  box-shadow:0 1px 2px rgba(0,0,0,.03)}
section.form h2{margin-bottom:2px}
section.form .hint{color:var(--muted);font-size:13px;margin:0 0 16px}
label.field{display:block;margin:0 0 14px}
label.field span{display:block;font-size:13px;color:var(--muted);margin-bottom:5px}
input[type=text],input[type=number],input[type=password],select,textarea{width:100%;background:var(--card);border:1px solid var(--line-2);
  color:var(--text);border-radius:10px;padding:9px 12px;font:inherit;transition:border-color .15s var(--ease),box-shadow .15s var(--ease)}
input[type=text]:focus,input[type=number]:focus,input[type=password]:focus,select:focus,textarea:focus{
  outline:0;border-color:var(--accent);box-shadow:0 0 0 3px rgba(0,102,204,.15)}
textarea{min-height:90px;resize:vertical}
select[multiple]{min-height:104px;max-height:180px}
input[type=checkbox]{accent-color:var(--accent);width:16px;height:16px;margin-right:8px;vertical-align:-2px}
.row{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:0 16px;align-items:start}
/* An "inline" label keeps its caption and its control on one line, which is how
   the owner panel asks for an activation length next to the button. */
label.inline{display:inline-flex;align-items:center;gap:8px;margin:0 10px 0 0;font-size:13px;color:var(--muted)}
label.inline input[type=number]{width:84px;padding:6px 8px}
/* Automations: one block per feature. The toggle sits above its settings, and a
   group that has only settings (one block) spans the row instead of one column. */
.auto-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:18px}
.auto-grid-single{grid-template-columns:1fr}
.auto-block{min-width:0}
.auto-settings{border-top:1px solid var(--line);padding-top:12px;margin-top:2px}
/* A toggle sits at the top of its cell so it lines up with the field beside it. */
.row .checkline{margin:0 0 14px;align-self:start}
.checks{display:flex;flex-wrap:wrap;gap:14px 22px;margin:4px 0 14px}
.checks label{font-size:14px;color:var(--text)}
.actions{display:flex;gap:10px;align-items:center;margin-top:6px;flex-wrap:wrap}
.muted{color:var(--muted)}
.hint{color:var(--muted);font-size:13px}
.banner{border-radius:12px;padding:12px 16px;margin:0 0 18px;font-size:14px;border:1px solid}
.banner.ok{background:var(--good-bg);border-color:var(--good-line);color:var(--good)}
.banner.bad{background:var(--danger-bg);border-color:var(--danger-line);color:var(--danger)}
.banner.info{background:var(--info-bg);border-color:var(--info-line);color:var(--info)}
.banner.warn{background:var(--warn-bg);border-color:var(--warn-line);color:var(--warn)}
table{width:100%;border-collapse:collapse;font-size:14px}
.scroll{overflow-x:auto;-webkit-overflow-scrolling:touch}
th,td{text-align:left;padding:11px 8px;border-bottom:1px solid var(--line);vertical-align:top}
th{color:var(--muted);font-weight:600;font-size:11.5px;text-transform:uppercase;letter-spacing:.06em}
code{background:var(--soft);border:1px solid var(--line);border-radius:6px;padding:1px 6px;font-size:12.5px;
  font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
/* A date or an id in a table is read as one thing, so it must not break across
   lines. Wrapping there looked like two rows on the owner panel. */
td.nowrap,td code,th.nowrap{white-space:nowrap}
.sev-critical{color:#b42318;font-weight:600}
.sev-high{color:#c2410c;font-weight:600}
.sev-medium{color:#8a6100;font-weight:600}
.sev-low{color:var(--accent);font-weight:600}
.guildcard{display:flex;align-items:center;justify-content:space-between;gap:14px}
.guildcard .name{display:flex;align-items:center;gap:12px;font-weight:600}
.guildcard img,.avatar-fallback{width:42px;height:42px;border-radius:12px}
.avatar-fallback{display:grid;place-items:center;background:var(--soft);color:var(--muted);font-weight:700}
.admin-actions{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.admin-actions form{display:flex;gap:6px;align-items:center;margin:0}
.admin-actions input[type=number]{width:74px;padding:6px 8px;border-radius:8px}
.admin-actions .btn{padding:0 12px;min-height:30px;font-size:13px}
/* Two decisions side by side. The cell is often narrow, so the row is told not
   to wrap; the buttons keep their own text and stay one click each. */
.row-actions{display:flex;flex-wrap:nowrap;gap:6px;align-items:center}
.row-actions form{display:flex;margin:0}
.row-actions .btn{white-space:nowrap}
@media (max-width:720px){.admin-actions{flex-direction:column;align-items:stretch}}
footer{color:var(--muted);font-size:12px;text-align:center;padding:0 0 34px}
/* A card preview. Deliberately shaped like Discord's own embed (dark panel,
   coloured bar on the left, small grey footer) so an owner can judge the accent
   colour and the amount of text rather than a dashboard approximation of it.
   Dark on purpose: it simulates Discord, it is not this page's own styling. */
.dc-msg{background:#313338;border-radius:12px;padding:14px;margin:0 0 12px}
.dc-embed{background:#2b2d31;border-left:4px solid #4f545c;border-radius:6px;padding:14px 16px;display:flex;gap:14px}
.dc-body{flex:1;min-width:0}
.dc-thumb{width:64px;height:64px;border-radius:8px;order:2;object-fit:cover;flex:none}
.dc-title{font-weight:700;font-size:16px;margin-bottom:6px;word-wrap:break-word;color:#f2f3f5}
.dc-desc{font-size:14px;line-height:1.5;color:#dbdee1;word-wrap:break-word}
.dc-fields{margin-top:10px;display:grid;gap:8px}
.dc-field-name{font-size:13px;font-weight:700;color:#f2f3f5}
.dc-field-value{font-size:13px;color:#dbdee1}
.dc-footer{font-size:11px;color:#a3a6aa;margin-top:10px}
.dc-content{font-size:13px;color:#f2f3f5;margin-top:8px}
.theme-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:10px}
.theme-card{border:1px solid var(--line);border-radius:12px;padding:12px;background:var(--card2)}
.theme-card.on{border-color:var(--accent);box-shadow:0 0 0 1px var(--accent) inset}
.theme-card .tname{font-weight:600;font-size:14px;display:flex;align-items:center;gap:8px}
.theme-card .tnote{font-size:12px;color:var(--muted);margin-top:4px}
.theme-card .tbar{height:6px;border-radius:999px;margin:8px 0}
.theme-card form{margin:8px 0 0}
.theme-card .btn{width:100%;padding:0 10px;min-height:30px;font-size:12px}
@media (max-width:600px){main{padding:24px 14px 48px}.hero{padding:24px}}
`;

/**
 * The brand mark, shared by every page including the standalone ones.
 *
 * The public site shows a glass prism next to the wordmark. Using the same file
 * here means the site, the sign-in page and the dashboard read as one product;
 * the lettered ring was a stand-in from when the dashboard had its own look.
 */
export function brandMark({ href = null } = {}) {
  const inner = '<img src="/assets/logo/prism-mark.svg" alt="" width="22" height="22"> PRISM';
  return href ? `<a class="brand" href="${esc(href)}">${inner}</a>` : `<div class="brand">${inner}</div>`;
}

/**
 * The page frame.
 *
 * `script` is opt-in and only ever a string this codebase wrote; nothing from a
 * request reaches it. A page without one renders exactly as before, which keeps
 * the strict CSP in server.js meaningful: only pages that ship a small inline
 * script need the hash for it.
 */
function shell({ title, body, user, script = null }) {
  // Signed out, `/guilds` needs a session and would bounce the visitor through
  // OAuth. The brand should go somewhere that always renders, so it points at
  // the entry page instead of at a page that redirects.
  const home = user ? '/guilds' : '/';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · PRISM</title><style>${STYLE}</style></head>
<body>
<header class="top">
  ${brandMark({ href: home })}
  <div class="who">${
    user
      ? `<span>${esc(user.username)}</span><!--OWNER_LINK--><a href="/logout">Sign out</a>`
      : '<a href="/login">Sign in with Discord</a>'
  }</div>
</header>
<main>${body}</main>
<footer>PRISM · /ˈprɪzəm/ · scans for violations with quiet, focused precision</footer>
${script ? `<script>${script}</script>` : ''}
</body></html>`;
}

const flashHtml = (flash) =>
  flash ? `<div class="banner ${flash.type}">${esc(flash.message)}</div>` : '';

const optionList = (items, selected = []) => {
  const chosen = new Set(Array.isArray(selected) ? selected : [selected].filter(Boolean));
  return items
    .map(
      (item) =>
        `<option value="${esc(item.id)}"${chosen.has(item.id) ? ' selected' : ''}>${esc(item.name)}</option>`,
    )
    .join('');
};

const actionSelect = (name, current) =>
  `<select name="${name}">${Object.entries(ACTION_LABELS)
    .map(([value, label]) => `<option value="${value}"${current === value ? ' selected' : ''}>${label}</option>`)
    .join('')}</select>`;

const cap = (value) => value.charAt(0).toUpperCase() + value.slice(1);

const check = (name, label, checked) =>
  `<label><input type="checkbox" name="${name}"${checked ? ' checked' : ''}>${esc(label)}</label>`;

const field = (label, control, hint) =>
  `<label class="field"><span>${esc(label)}</span>${control}${hint ? `<span class="muted">${esc(hint)}</span>` : ''}</label>`;

/**
 * One custom command row.
 *
 * Four fixed rows, for the same reason as the level ladder: this changes rarely,
 * and a page that needs JavaScript to add a row is a page that breaks. The
 * response is a textarea because most of these are a paragraph of rules or a
 * price list.
 */
function customCommandEditor(index, command = null) {
  return `<div class="cmd-row">
    <div class="row">
      <label class="field" style="margin:0">
        <span>Trigger</span>
        <input type="text" name="cmdName${index}" maxlength="32" placeholder="rules" value="${esc(command?.name ?? '')}">
      </label>
      <label class="field" style="margin:0">
        <span>Cooldown (seconds)</span>
        <input type="number" name="cmdCooldown${index}" min="0" max="3600" value="${esc(command?.cooldownSeconds ?? 5)}">
      </label>
    </div>
    <label class="field">
      <span>Reply</span>
      <textarea name="cmdReply${index}" rows="3" maxlength="1800" placeholder="Read #rules before posting.">${esc(command?.response ?? '')}</textarea>
    </label>
  </div>`;
}

/**
 * A small editor for the level ladder.
 *
 * Eight fixed rows rather than a dynamic add button: a dashboard page should not
 * need JavaScript for something that changes twice a year, and eight is more rungs
 * than anyone actually uses. Empty rows are ignored on save, so clearing a row is
 * how you delete a rung.
 */
function levelRoleEditor(roles, ladder = []) {
  const byLevel = new Map(ladder.map((entry) => [Number(entry.level), entry.roleId]));
  const rows = [5, 10, 15, 20, 30, 40, 50, 75]
    .map(
      (level) => `<div class="ladder-row">
      <label class="field" style="margin:0">
        <span>Level ${level}</span>
        <select name="levelRole_${level}">
          <option value="">- nothing -</option>
          ${optionList(roles, byLevel.get(level) ?? '')}
        </select>
      </label>
    </div>`,
    )
    .join('');

  return `<div class="ladder">${rows}</div>`;
}

function nav(guildId, active, { locked = false } = {}) {
  // While a server is switched off there is nothing to navigate to, so the tab
  // bar collapses to the one page that still works.
  const tabs = locked
    ? [['activation', 'Activation']]
    : [
        ['overview', 'Overview'],
        ['modules', 'Modules'],
        ['activation', 'Activation'],
        ['moderation', 'Moderation'],
        ['username', 'Username shield'],
        ['community', 'Community'],
        ['automations', 'Automations'],
        ['modmail', 'ModMail'],
        ['website', 'Website posts'],
        ['scheduled', 'Scheduled'],
        ['cards', 'Cards &amp; themes'],
        ['levels', 'Levels &amp; shop'],
        ['utilities', 'Utilities'],
        ['engagement', 'Engagement'],
        ['scan', 'Server scan'],
        ['rules', 'Rules'],
        ['builder', 'Build server'],
        ['send', 'Send message'],
        ['logs', 'Logs'],
        ['cases', 'Cases'],
        ['appeals', 'Appeals'],
      ];
  return `<nav class="tabs">${tabs
    .map(
      ([slug, label]) =>
        `<a class="${active === slug ? 'active' : ''}" href="/g/${guildId}${slug === 'overview' ? '' : `/${slug}`}">${label}</a>`,
    )
    .join('')}</nav>`;
}

/**
 * The dashboard's front door.
 *
 * Signing in is the first step of the whole flow, not a formality at the end:
 * Discord tells us which servers the person can manage, and every later step -
 * which server to add PRISM to, which server to request activation for - is
 * driven by that list. So this page states the order plainly instead of just
 * offering a button.
 */
export function landingPage({ error, configured, offline = null }) {
  return shell({
    title: 'Sign in',
    user: null,
    body: `
<div class="hero">
  ${brandMark()}
  <div class="phonetic">/ˈprɪzəm/</div>
  <p class="tag">A moderation bot that scans for violations with quiet, focused precision.</p>
  ${error ? `<div class="banner bad">${esc(error)}</div>` : ''}
  ${
    offline
      ? `<div class="banner bad"><strong>PRISM is not connected to Discord.</strong> ${esc(offline)}<br>
         Signing in still works, and the owner panel still activates servers.</div>`
      : ''
  }
  ${
    configured
      ? '<a class="btn" href="/login">Continue with Discord</a>'
      : '<div class="banner bad">Set DISCORD_CLIENT_SECRET to enable sign-in.</div>'
  }
  <ol class="signin-steps">
    <li><h3>Sign in</h3><p>Choose the Discord account that manages your server.</p></li>
    <li><h3>Add PRISM</h3><p>Pick the server and approve the permissions. It joins immediately.</p></li>
    <li><h3>Request activation</h3><p>One button. The owner sees it and switches the server on.</p></li>
    <li><h3>Use it</h3><p>Every command and module is unlocked. Turn on what you need.</p></li>
  </ol>
  <p class="muted" style="margin-top:18px;font-size:13px">Only server owners and members with <strong>Manage Server</strong> can sign in.</p>
</div>`,
  });
}

/**
 * Shown when the dashboard process is up but cannot offer sign-in.
 *
 * This is a setup problem, not a user problem, and the previous behaviour was to
 * disable the dashboard entirely and leave a console warning. That made the page
 * a dead end at the exact moment the person was trying to configure it. The page
 * now names the missing value and what it unlocks, and says what still works.
 */
export function setupPage({ missing = [], offlineReason = null } = {}) {
  const secure = env.dashboardBaseUrl.startsWith('https://');
  return shell({
    title: 'Finish setup',
    user: null,
    body: `
<div class="hero">
  ${brandMark()}
  <div class="phonetic">setup</div>
  <p class="tag">The dashboard is running on <strong>${esc(env.dashboardBaseUrl)}</strong>. A few values in <code>.env</code> are still empty, so sign-in and the owner panel cannot work yet.</p>
  ${offlineReason ? `<div class="banner bad">${esc(offlineReason)}</div>` : ''}
  ${
    missing.length
      ? `<div class="banner bad">Missing: <strong>${esc(missing.join(', '))}</strong></div>`
      : '<div class="banner bad">Something is still wrong with the sign-in settings. Check the redirect URL below.</div>'
  }
  ${
    env.dashboardLocal
      ? `<div class="banner info"><strong>The quickest fix:</strong> run <code>npm run setup</code> in the project folder.
         It opens a local page where you paste your bot token; it checks the token, fills in the matching
         <code>CLIENT_ID</code> and the owner, and starts the bot. Nothing is sent anywhere except Discord,
         and the token is never printed.</div>`
      : ''
  }
  <ol class="signin-steps">
    <li><h3><code>DISCORD_CLIENT_SECRET</code></h3><p>Developer Portal &rarr; your app &rarr; OAuth2 &rarr; Client Secret. Sign-in cannot work without it, and the owner panel is only reachable through sign-in.</p></li>
    <li><h3><code>CLIENT_ID</code></h3><p>Developer Portal &rarr; General Information &rarr; Application ID. The Add PRISM button and the sign-in redirect both need it.</p></li>
    <li><h3>Redirect URL</h3><p>Under OAuth2 &rarr; Redirects, add this exactly, including the path and no trailing slash: <code>${esc(env.dashboardBaseUrl)}/callback</code></p></li>
    <li><h3>Restart</h3><p>Save <code>.env</code>, stop the process and start it again. This page becomes the sign-in page, and signing in as the owner reaches <code>/admin</code>, where servers are activated.</p></li>
  </ol>
  <p class="muted" style="margin-top:22px;font-size:13px">
    ${
      secure
        ? 'This address is HTTPS, so the sign-in cookie is sent securely.'
        : `The sign-in cookie is not marked secure because this address is not HTTPS. That is expected on localhost, and fine for a browser on this machine.`
    }
  </p>
</div>`,
  });
}

export function guildPickerPage({
  user,
  guilds,
  botGuildIds,
  licenses = {},
  flash,
  inviteBase,
  isOwnerView = false,
  offline = null,
  tunnel = null,
}) {
  // The add button goes through /invite so the target opens in a new tab and this
  // page stays put. It then polls, so the card flips from "Not added" to "Manage"
  // on its own instead of needing a manual refresh the person will not know to do.
  const inviteFor = (guildId) =>
    inviteBase
      ? `<a class="btn secondary" href="/invite?guild=${esc(guildId)}" target="_blank" rel="noopener noreferrer">Add PRISM</a>`
      : '<a class="btn secondary" href="/setup-error">Add PRISM</a>';

  const cards = guilds.length
    ? guilds
        .map(
          (guild) => `
      <div class="card guildcard" data-guild="${esc(guild.id)}"${
        !offline && !botGuildIds.has(guild.id) ? ' data-missing="1"' : ''
      }>
        <div class="name">${
          guild.icon
            ? `<img src="https://cdn.discordapp.com/icons/${guild.id}/${guild.icon}.png?size=64" alt="">`
            : '<span class="avatar-fallback">#</span>'
        }<span>${esc(guild.name)}</span></div>
        ${
          botGuildIds.has(guild.id)
            ? licenses[guild.id]?.active
              ? `<span class="pill on">Active</span>
              <a class="btn secondary" href="/g/${guild.id}">Manage</a>`
              : `<span class="pill warn">Waiting for owner</span>
              <a class="btn secondary" href="/g/${guild.id}/activation">Request activation</a>`
            : offline
              ? // The cache is empty because the bot is not connected, so "not
                // added" would be a guess. Say what is actually known.
                `<span class="pill off">Unknown while offline</span>
              <a class="btn secondary" href="/invite?guild=${esc(guild.id)}" target="_blank" rel="noopener noreferrer">Add PRISM</a>`
              : `<span class="pill warn">Not added</span>
              ${inviteFor(guild.id)}`
        }
      </div>`,
        )
        .join('')
    : '<div class="card"><p class="muted" style="margin:0">No servers where you have Manage Server.</p></div>';

  // Only poll when something is missing, so a fully set-up account is not making
  // requests in the background for no reason. Not while offline: every card would
  // look "missing", and polling cannot make the bot appear.
  const missing = !offline && guilds.some((guild) => !botGuildIds.has(guild.id));

  return shell({
    title: 'Your servers',
    user,
    body: `
<h1>Choose a server</h1>
<p class="sub">Sign in, add PRISM, then request activation. The owner switches the server on and every command and setting unlocks.</p>
${flashHtml(flash)}
${
  offline
    ? `<div class="banner bad"><strong>PRISM is not connected to Discord.</strong> ${esc(offline)}<br>
       The dashboard still works. Activation is done from the owner panel, and changes save now and apply when the bot reconnects.</div>`
    : ''
}
${
  tunnel && isOwnerView
    ? `<div class="card" style="margin-bottom:18px">
         <h3>Published address</h3>
         <p style="margin:0 0 10px">
           <a href="${esc(tunnel.url)}/dashboard.html" target="_blank" rel="noopener noreferrer">${esc(tunnel.url)}</a>
           <span class="pill ${tunnel.oauth?.stable ? 'on' : 'warn'}" style="margin-left:8px">${tunnel.oauth?.stable ? 'Stable' : 'Changes on restart'}</span>
         </p>
         <p class="muted" style="margin:0 0 8px;font-size:13px">${esc(tunnel.oauth?.note ?? '')}</p>
         ${tunnel.oauth?.redirect ? `<p class="muted" style="margin:0;font-size:13px">OAuth redirect: <code>${esc(tunnel.oauth.redirect)}</code></p>` : ''}
       </div>`
    : ''
}
${
  isOwnerView
    ? `<div class="card" style="margin-bottom:18px;border-color:var(--green-dim)">
         <h3>Owner</h3>
         <p style="margin:0 0 12px">You sign in as the bot owner. This is where you switch other servers on — by id or by name, whether or not PRISM has been invited there yet.</p>
         <a class="btn" href="/admin">Open the owner panel</a>
       </div>`
    : ''
}
${inviteBase ? '' : '<div class="banner bad">CLIENT_ID is not set, so PRISM cannot build an invite link. Add it to .env and restart.</div>'}
<div class="grid">${cards}</div>
${
  missing
    ? '<p class="muted" id="picker-hint">Added PRISM in the other tab? This page checks again by itself.</p>'
    : ''
}`,
    script: missing ? GUILD_PICKER_SCRIPT : null,
  });
}

/**
 * A script for the server picker.
 *
 * The add button opens Discord in a new tab, so this page cannot see the invite
 * finish. It asks /api/joined instead, and as soon as one of the servers it was
 * waiting on has the bot, it goes straight to that server's dashboard. That is the
 * "add it, and the dashboard opens" path the owner asked for.
 */
export const GUILD_PICKER_SCRIPT = `
(function () {
  var hint = document.getElementById('picker-hint');
  if (!hint) return;

  // Only the cards on this page that still lack the bot. A server that is already
  // set up must never cause a jump, so the marker is explicit rather than a
  // colour class that "Waiting for owner" also uses.
  var waiting = Array.prototype.map
    .call(document.querySelectorAll('[data-missing]'), function (node) {
      return node.getAttribute('data-guild');
    })
    .filter(Boolean);

  if (!waiting.length) return;

  var tries = 0;
  var timer = setInterval(function () {
    tries += 1;
    if (tries > 100) return clearInterval(timer);
    fetch('/api/joined', { credentials: 'same-origin' })
      .then(function (res) { return res.ok ? res.json() : null; })
      .then(function (data) {
        if (!data || !Array.isArray(data.joined)) return;
        for (var i = 0; i < waiting.length; i += 1) {
          if (data.joined.indexOf(waiting[i]) !== -1) {
            clearInterval(timer);
            location.href = '/g/' + waiting[i];
            return;
          }
        }
      })
      .catch(function () {});
  }, 3000);
})();
`;

export function overviewPage({ user, guild, config, stats, flash, license }) {
  const severityRows = Object.entries(stats.bySeverity)
    .map(([severity, count]) => `<tr><td class="sev-${severity}">${esc(severity)}</td><td>${count}</td></tr>`)
    .join('');

  const modules = [
    ['Automod', config.enabled],
    ['Username shield', config.usernameFilter.enabled],
    ['Welcome', config.welcome.enabled],
    ['Auto-role', config.autorole.enabled],
    ['Verification', config.verification.enabled],
    ['Event logs', Boolean(config.logs.channelId)],
  ]
    .map(
      ([label, on]) =>
        `<div class="card"><h3>${esc(label)}</h3><span class="pill ${on ? 'on' : 'off'}">${on ? 'Active' : 'Off'}</span></div>`,
    )
    .join('');

  const warnings = [];
  if (!config.logChannelId) warnings.push('No moderation log channel set — cases are not being reported anywhere.');
  if (config.enabled && !config.logs.channelId) warnings.push('No event log channel set — deletes and joins are not logged.');
  if (!guild.members.me?.permissions.has('BanMembers')) warnings.push('PRISM is missing Ban Members.');
  if (!guild.members.me?.permissions.has('ManageMessages')) warnings.push('PRISM is missing Manage Messages.');

  // A scan that was never applied is the most useful next step after joining.
  const pendingScan = (config.scanned?.suggestions ?? []).filter((entry) => !entry.applied).length;

  return shell({
    title: guild.name,
    user,
    body: `
${nav(guild.id, 'overview')}
<h1>${esc(guild.name)}</h1>
<p class="sub">${guild.memberCount} members · ${stats.total} cases in the last 7 days</p>
${flashHtml(flash)}
<div class="banner ${license?.active ? 'ok' : 'info'}">
  <strong>Activation:</strong> ${license?.active ? 'active' : license?.status === 'expired' ? 'expired' : 'inactive'}
  ${license?.expiresAt ? `· expires ${new Date(license.expiresAt).toISOString().slice(0, 10)}` : license?.active ? '· no end date' : ''}
  · <a href="/g/${guild.id}/activation">${license?.active ? 'Manage activation' : 'Activation'}</a>
</div>
${warnings.length ? `<div class="banner bad"><strong>Needs attention</strong><br>${warnings.map(esc).join('<br>')}</div>` : ''}
<div class="grid">
  <div class="card"><h3>Protection</h3><div class="big">${config.enabled ? 'On' : 'Off'}</div><p class="muted" style="margin:6px 0 0">${stats.total} cases this week</p></div>
  <div class="card"><h3>Username blocks</h3><div class="big">${stats.byType.username ?? 0}</div><p class="muted" style="margin:6px 0 0">join gate + nickname checks</p></div>
  <div class="card"><h3>Punishments</h3><div class="big">${stats.actions}</div><p class="muted" style="margin:6px 0 0">actions applied this week</p></div>
  <div class="card"><h3>Reports</h3><div class="big">${stats.byType.report ?? 0}</div><p class="muted" style="margin:6px 0 0">from members this week</p></div>
</div>
<h2 style="margin-top:26px">Modules</h2>
<div class="grid" style="margin-top:10px">${modules}</div>
${
  pendingScan
    ? `<div class="banner info" style="margin-top:26px">
        <strong>${pendingScan} setting${pendingScan === 1 ? '' : 's'} found in your server.</strong>
        PRISM read your channels and roles and has suggestions ready.
        <a href="/g/${guild.id}/scan">Review them</a>.
      </div>`
    : ''
}
<h2 style="margin-top:26px">Cases by severity</h2>
<div class="card" style="margin-top:10px"><table><thead><tr><th>Severity</th><th>Count</th></tr></thead><tbody>${severityRows}</tbody></table></div>`,
  });
}

export function moderationPage({ user, guild, config, channels, roles, flash }) {
  const timeoutRow = ['critical', 'high', 'medium', 'low']
    .map(
      (severity) =>
        `<div>${field(
          `${cap(severity)} timeout (minutes)`,
          `<input type="number" name="minutes${cap(severity)}" min="0" max="40320" value="${config.timeoutMinutes[severity] ?? 0}">`,
        )}</div>`,
    )
    .join('');

  const actionsRow = ['critical', 'high', 'medium', 'low']
    .map(
      (severity) =>
        `<div>${field(
          `${cap(severity)}`,
          actionSelect(`action${cap(severity)}`, config.actions[severity]),
        )}</div>`,
    )
    .join('');

  const e = config.escalation;

  return shell({
    title: 'Moderation',
    user,
    body: `
${nav(guild.id, 'moderation')}
<h1>Moderation</h1>
<p class="sub">Detection, punishment ladder and repeat-offender escalation.</p>
${flashHtml(flash)}
<form method="post" action="/g/${guild.id}/moderation">
  <input type="hidden" name="_csrf" value="{{CSRF}}">
  <section class="form">
    <h2>Protection</h2>
    <p class="hint">Scans message text, behaviour and attachments for CSAM codewords, NSFW spam and raids.</p>
    <div class="checks">
      ${check('enabled', 'Enable message protection', config.enabled)}
      ${check('deleteMessages', 'Delete offending messages', config.deleteMessages)}
      ${check('dmUser', 'DM punished members', config.dmUser)}
      ${check('allowNsfwChannels', 'Allow NSFW wording in channels marked NSFW', config.allowNsfwChannels)}
    </div>
    ${field('Moderation log channel', `<select name="logChannelId"><option value="">— none —</option>${optionList(channels, config.logChannelId)}</select>`, 'Every case is posted here with its evidence.')}
  </section>

  <section class="form">
    <h2>Punishment ladder</h2>
    <p class="hint">
      CSAM is always a ban and cannot be lowered. NSFW spam bans by default.
      Everything else uses the action you pick below.
    </p>
    <div class="row">${actionsRow}</div>
    <div class="row">${timeoutRow}</div>
  </section>

  <section class="form">
    <h2>Escalation</h2>
    <p class="hint">
      The rule in plain words: two offences in a week is a warning. The
      <strong>third</strong> one escalates. A new account is kicked; a new account
      with no picture and no banner is treated as a throwaway and banned; an older
      account is timed out.
    </p>
    <div class="checks">${check('escalationEnabled', 'Enable escalation', e.enabled)}</div>
    <div class="row">
      ${field('Strike threshold', `<input type="number" name="escalationThreshold" min="2" max="10" value="${e.threshold}">`, '3 means "more than 2".')}
      ${field('Window (days)', `<input type="number" name="escalationWindowDays" min="1" max="90" value="${e.windowDays}">`, 'Strikes older than this are forgotten.')}
      ${field('New account age (days)', `<input type="number" name="escalationNewAccountDays" min="0" max="365" value="${e.newAccountDays}">`, '60-90 is about 2-3 months.')}
      ${field(
        'New account action',
        `<select name="escalationNewAccountAction">${optionList(
          [
            { id: 'kick', name: 'Kick' },
            { id: 'ban', name: 'Ban' },
            { id: 'timeout', name: 'Timeout' },
          ],
          e.newAccountAction,
        )}</select>`,
        'Used when a young account repeats an offence.',
      )}
      ${field(
        'New account with no picture',
        `<select name="escalationBareProfileAction">${optionList(
          [
            { id: 'ban', name: 'Ban' },
            { id: 'kick', name: 'Kick' },
          ],
          e.bareProfileAction ?? 'ban',
        )}</select>`,
        'No avatar and no banner. This is what a throwaway looks like.',
      )}
      ${field(
        'Older account action',
        `<select name="escalationVeteranAction">${optionList(
          [
            { id: 'timeout', name: 'Timeout' },
            { id: 'kick', name: 'Kick' },
            { id: 'ban', name: 'Ban' },
          ],
          e.veteranAction,
        )}</select>`,
      )}
      ${field('Older account timeout (minutes)', `<input type="number" name="escalationVeteranMinutes" min="1" max="40320" value="${e.veteranTimeoutMinutes}">`, '10080 is one week.')}
    </div>
  </section>

  <section class="form">
    <h2>Exceptions and custom words</h2>
    <p class="hint">Ctrl/Cmd-click to select several.</p>
    <div class="row">
      <div>${field('Trusted roles (never punished)', `<select name="trustedRoleIds" multiple>${optionList(roles, config.trustedRoleIds)}</select>`)}</div>
      <div>${field('Exempt channels', `<select name="exemptChannelIds" multiple>${optionList(channels, config.exemptChannelIds)}</select>`)}</div>
    </div>
    ${field(
      'Custom blocked words',
      `<textarea name="customWords" placeholder="one per line&#10;slur:high&#10;another phrase">${esc(
        config.customWords.map((entry) => `${entry.word}:${entry.severity}`).join('\n'),
      )}</textarea>`,
      'Format: word or word:severity (low, medium, high).',
    )}
  </section>

  <div class="actions"><button class="btn" type="submit">Save moderation settings</button></div>
</form>`,
  });
}

export function usernamePage({ user, guild, config, flash, testResult }) {
  const filter = config.usernameFilter;
  const test = testResult
    ? `<section class="form"><h2>Test result</h2>
        <p class="hint">Name: <code>${esc(testResult.name)}</code></p>
        <div class="banner ${testResult.blocked ? 'bad' : 'ok'}">
          Score <strong>${testResult.score}</strong> against threshold <strong>${filter.threshold}</strong> —
          ${testResult.blocked ? 'this account would be blocked at join.' : 'this account would be allowed.'}
        </div>
        ${
          testResult.findings.length
            ? `<table><thead><tr><th>Signal</th><th>Points</th></tr></thead><tbody>${testResult.findings
                .map((finding) => `<tr><td>${esc(finding.label)}</td><td>+${finding.score}</td></tr>`)
                .join('')}</tbody></table>`
            : '<p class="muted">No signals matched.</p>'
        }
      </section>`
    : '';

  return shell({
    title: 'Username shield',
    user,
    body: `
${nav(guild.id, 'username')}
<h1>Username shield</h1>
<p class="sub">Blocks advertising accounts like <code>ASK HOW MUCH</code> and <code>dmopen 🔞</code> before they can post.</p>
${flashHtml(flash)}
<form method="post" action="/g/${guild.id}/username">
  <input type="hidden" name="_csrf" value="{{CSRF}}">
  <section class="form">
    <h2>Account names</h2>
    <p class="hint">Every account name, global display name and nickname is scored on join. Discord does not offer a true "deny join", so PRISM punishes the moment the member arrives.</p>
    <div class="checks">
      ${check('usernameEnabled', 'Screen account names at join', filter.enabled)}
      ${check('usernameIgnoreBots', 'Ignore bot accounts', filter.ignoreBots)}
    </div>
    <div class="row">
      ${field(
        'Action on blocked name',
        `<select name="usernameAction">${optionList(
          [
            { id: 'ban', name: 'Ban (cannot rejoin)' },
            { id: 'kick', name: 'Kick (can rejoin)' },
          ],
          filter.action,
        )}</select>`,
      )}
      ${field(
        'Action on blocked nickname',
        `<select name="nicknameAction">${optionList(
          [
            { id: 'reset', name: 'Reset the nickname' },
            { id: 'kick', name: 'Kick' },
            { id: 'ban', name: 'Ban' },
          ],
          filter.nicknameAction,
        )}</select>`,
      )}
      ${field(
        'Block threshold',
        `<input type="number" name="usernameThreshold" min="1" max="12" value="${filter.threshold}">`,
        'Lower = stricter. Default 3.',
      )}
    </div>
  </section>

  <section class="form">
    <h2>Custom blocked name words</h2>
    <p class="hint">Each hit adds 3 points, so a single custom word blocks the account.</p>
    ${field(
      'Words or fragments',
      `<textarea name="usernameWords" placeholder="one per line">${esc(
        filter.customWords.map((entry) => entry.word).join('\n'),
      )}</textarea>`,
    )}
  </section>

  <div class="actions"><button class="btn" type="submit">Save username shield</button></div>
</form>

${test}
<section class="form">
  <h2>Try a name</h2>
  <p class="hint">Dry run — nothing is banned.</p>
  <form method="get" action="/g/${guild.id}/username">
    <label class="field"><span>Account name</span><input type="text" name="test" value="${esc(
      testResult?.name ?? '',
    )}" placeholder="ASK HOW MUCH"></label>
    <button class="btn secondary" type="submit">Score this name</button>
  </form>
</section>`,
  });
}

export function communityPage({ user, guild, config, channels, categories = [], roles, flash }) {
  const responders = config.autoresponders ?? [];
  const tickets = config.tickets ?? {};
  return shell({
    title: 'Community',
    user,
    body: `
${nav(guild.id, 'community')}
<h1>Community</h1>
<p class="sub">Welcome messages, auto-roles, verification and auto-responders.</p>
${flashHtml(flash)}
<form method="post" action="/g/${guild.id}/community">
  <input type="hidden" name="_csrf" value="{{CSRF}}">
  <section class="form">
    <h2>Welcome &amp; goodbye</h2>
    <p class="hint">Placeholders: {user} {name} {tag} {server} {count}</p>
    <div class="checks">${check('welcomeEnabled', 'Send welcome messages', config.welcome.enabled)}</div>
    ${field('Channel', `<select name="welcomeChannelId"><option value="">— none —</option>${optionList(channels, config.welcome.channelId)}</select>`)}
    ${field('Welcome message', `<textarea name="welcomeMessage">${esc(config.welcome.message)}</textarea>`)}
    <div class="checks">${check('goodbyeEnabled', 'Send goodbye messages', config.welcome.goodbyeEnabled)}</div>
    ${field('Goodbye message', `<textarea name="goodbyeMessage">${esc(config.welcome.goodbyeMessage)}</textarea>`)}
  </section>

  <section class="form">
    <h2>Auto-role</h2>
    <p class="hint">Give new members roles the moment they join.</p>
    <div class="checks">${check('autoroleEnabled', 'Enable auto-role', config.autorole.enabled)}</div>
    ${field('Roles', `<select name="autoroleRoleIds" multiple>${optionList(roles, config.autorole.roleIds)}</select>`, 'Ctrl/Cmd-click for several.')}
  </section>

  <section class="form">
    <h2>Verification</h2>
    <p class="hint">Members click a button to receive a role. Post the panel to any channel.</p>
    <div class="checks">${check('verificationEnabled', 'Enable verification', config.verification.enabled)}</div>
    <div class="row">
      ${field('Role to grant', `<select name="verificationRoleId"><option value="">— none —</option>${optionList(roles, config.verification.roleId)}</select>`)}
      ${field('Panel channel', `<select name="verificationChannelId"><option value="">— none —</option>${optionList(channels, config.verification.channelId)}</select>`)}
    </div>
    ${field('Panel message', `<textarea name="verificationMessage">${esc(config.verification.message)}</textarea>`)}
  </section>

  <section class="form">
    <h2>Support tickets</h2>
    <p class="hint">Members press a button and get a private channel with your staff. Each ticket is saved, so a restart never loses one.</p>
    ${
      config.modules?.desk
        ? ''
        : '<p class="hint" style="color:var(--warn)">Tickets are switched off. Turn on Desk under Modules, or the button will do nothing.</p>'
    }
    <div class="row">
      ${field('Staff role', `<select name="ticketStaffRoleId"><option value="">— none —</option>${optionList(roles, tickets.staffRoleId)}</select>`, 'Who can see every ticket.')}
      ${field('Category', `<select name="ticketCategoryId"><option value="">— server root —</option>${optionList(categories, tickets.categoryId)}</select>`, 'Where ticket channels appear.')}
    </div>
    ${field('Transcript channel', `<select name="ticketLogChannelId"><option value="">- none -</option>${optionList(channels, tickets.logChannelId)}</select>`, 'Closed tickets send an HTML transcript here, then the channel is removed.')}
  </section>

  <section class="form">
    <h2>Counting</h2>
    <p class="hint">Members count up, one number per message. A wrong number is deleted and the count restarts, so the channel keeps working.</p>
    ${field('Counting channel', `<select name="countingChannelId"><option value="">- off -</option>${optionList(channels, config.counting?.channelId)}</select>`, 'Leave empty to switch the game off.')}
    <p class="muted" style="font-size:13px;margin:0">Now at <strong>${config.counting?.current ?? 0}</strong>, record <strong>${config.counting?.record ?? 0}</strong>.</p>
  </section>

  <section class="form">
    <h2>Suggestions</h2>
    <p class="hint">Post an idea in the channel and the bot turns it into an embed people vote on. Staff decide; the vote is a signal, not an automatic yes.</p>
    ${field('Suggestion channel', `<select name="suggestionChannelId"><option value="">- off -</option>${optionList(channels, config.suggestions?.channelId)}</select>`)}
    ${field('Upvote emoji', `<input type="text" name="suggestionUpvote" maxlength="8" value="${esc(config.suggestions?.upvote ?? '👍')}">`, 'A standard emoji. Custom server emoji also work.')}
    ${field('Downvote emoji', `<input type="text" name="suggestionDownvote" maxlength="8" value="${esc(config.suggestions?.downvote ?? '👎')}">`)}
  </section>

  <section class="form">
    <h2>Level roles</h2>
    <p class="hint">Earn a role by chatting. Only the highest role earned is kept, so a long-standing member does not wear the whole ladder. Turn on Pulse under Modules for XP to be counted.</p>
    <div class="checks">${check('levelsEnabled', 'Give level roles', config.levels?.enabled !== false)}</div>
    ${levelRoleEditor(roles, config.levels?.roles ?? [])}
  </section>

  <section class="form">
    <h2>Custom commands</h2>
    <p class="hint">Type a prefix and get a saved reply. This is a text shortcut, not a script: it cannot run commands or change anything. Placeholders: {user} {name} {server} {count} {channel} {args}</p>
    <div class="checks">${check('customCommandsEnabled', 'Enable custom commands', config.customCommandsEnabled === true)}</div>
    ${field(
      'Prefix',
      `<input type="text" name="customCommandPrefix" maxlength="4" value="${esc(config.customCommandPrefix ?? '!')}">`,
      'One or two characters. The default is !',
    )}
    <div class="row">
      <div>${customCommandEditor('1', config.customCommands?.[0])}</div>
      <div>${customCommandEditor('2', config.customCommands?.[1])}</div>
    </div>
    <div class="row">
      <div>${customCommandEditor('3', config.customCommands?.[2])}</div>
      <div>${customCommandEditor('4', config.customCommands?.[3])}</div>
    </div>
    <p class="hint">Empty rows are removed. To change a trigger, edit it here and save; the command is matched by name.</p>
  </section>

  <div class="actions"><button class="btn" type="submit">Save community settings</button></div>
</form>

<section class="form">
  <h2>Verification panel</h2>
  <p class="hint">Save the settings above first, then post the button panel.</p>
  <form method="post" action="/g/${guild.id}/verify/send">
    <input type="hidden" name="_csrf" value="{{CSRF}}">
    <button class="btn secondary" type="submit">Post verification panel</button>
  </form>
</section>

<section class="form">
  <h2>Ticket panel</h2>
  <p class="hint">Save the ticket settings above first, then post the button members press to open a ticket.</p>
  <form method="post" action="/g/${guild.id}/tickets/panel">
    <input type="hidden" name="_csrf" value="{{CSRF}}">
    <div class="row">
      ${field('Channel', `<select name="panelChannelId"><option value="">— pick a channel —</option>${optionList(channels, '')}</select>`)}
    </div>
    <button class="btn secondary" type="submit">Post ticket panel</button>
  </form>
</section>

<section class="form">
  <h2>Auto-responders</h2>
  <p class="hint">A reply when a message contains a trigger, at most once every 8 seconds per channel.</p>
  ${
    responders.length
      ? `<table><thead><tr><th>Trigger</th><th>Response</th><th></th></tr></thead><tbody>${responders
          .map(
            (entry) => `<tr><td><code>${esc(entry.trigger)}</code></td><td>${esc(entry.response)}</td>
        <td><form method="post" action="/g/${guild.id}/autoresponders/delete">
          <input type="hidden" name="_csrf" value="{{CSRF}}"><input type="hidden" name="trigger" value="${esc(entry.trigger)}">
          <button class="btn danger" type="submit">Remove</button></form></td></tr>`,
          )
          .join('')}</tbody></table>`
      : '<p class="muted">No auto-responders yet.</p>'
  }
  <form method="post" action="/g/${guild.id}/autoresponders" style="margin-top:16px">
    <input type="hidden" name="_csrf" value="{{CSRF}}">
    <div class="row">
      ${field('Trigger', '<input type="text" name="trigger" maxlength="80" placeholder="how do i verify">')}
      ${field('Response', '<input type="text" name="response" maxlength="500" placeholder="Press the ✅ button in #verify">')}
    </div>
    <button class="btn secondary" type="submit">Add auto-responder</button>
  </form>
</section>`,
  });
}

export function logsPage({ user, guild, config, channels, flash }) {
  return shell({
    title: 'Logs',
    user,
    body: `
${nav(guild.id, 'logs')}
<h1>Event logs</h1>
<p class="sub">A second channel for server activity, separate from moderation cases.</p>
${flashHtml(flash)}
<form method="post" action="/g/${guild.id}/logs">
  <input type="hidden" name="_csrf" value="{{CSRF}}">
  <section class="form">
    <h2>Log channel</h2>
    ${field('Channel', `<select name="logsChannelId"><option value="">— none —</option>${optionList(channels, config.logs.channelId)}</select>`)}
    <div class="checks">
      ${check('logMessageDelete', 'Message deletions', config.logs.messageDelete)}
      ${check('logMessageEdit', 'Message edits', config.logs.messageEdit)}
      ${check('logMemberJoin', 'Members joining', config.logs.memberJoin)}
      ${check('logMemberLeave', 'Members leaving', config.logs.memberLeave)}
    </div>
  </section>
  <div class="actions"><button class="btn" type="submit">Save log settings</button></div>
</form>`,
  });
}

export function casesPage({ user, guild, cases, filter, flash }) {
  const rows = cases.length
    ? cases
        .map(
          (entry) => `<tr>
        <td>#${entry.id}</td>
        <td class="muted">${new Date(entry.createdAt).toISOString().replace('T', ' ').slice(0, 16)}</td>
        <td>${esc(entry.type ?? 'automod')}</td>
        <td>${entry.userId ? `<code>${esc(entry.userId)}</code>` : '—'}</td>
        <td class="sev-${esc(entry.severity)}">${esc(entry.severity)}</td>
        <td>${esc(entry.action)}</td>
        <td>${esc(entry.label ?? '')}</td>
        <td><form method="post" action="/g/${guild.id}/cases/${entry.id}/delete">
          <input type="hidden" name="_csrf" value="{{CSRF}}">
          <button class="btn danger small" type="submit" aria-label="Delete case #${entry.id}">Delete</button></form></td>
      </tr>`,
        )
        .join('')
    : '<tr><td colspan="8" class="muted">No cases yet.</td></tr>';

  const filters = [
    ['', 'All'],
    ['automod', 'Automod'],
    ['username', 'Username'],
    ['report', 'Reports'],
  ]
    .map(
      ([value, label]) =>
        `<a class="pill ${filter === value ? 'on' : ''}" href="/g/${guild.id}/cases${
          value ? `?type=${value}` : ''
        }">${label}</a>`,
    )
    .join(' ');

  return shell({
    title: 'Cases',
    user,
    body: `
${nav(guild.id, 'cases')}
<h1>Cases</h1>
<p class="sub">Last 50 recorded actions. Deleting a case removes it for good, as promised in the privacy policy.</p>
${flashHtml(flash)}
<div style="display:flex;gap:8px;margin-bottom:14px">${filters}</div>
<div class="card"><div class="scroll"><table><thead><tr><th>#</th><th>When (UTC)</th><th>Type</th><th>User</th><th>Severity</th><th>Action</th><th>Reason</th><th></th></tr></thead><tbody>${rows}</tbody></table></div></div>`,
  });
}

export function appealsPage({ user, guild, appeals, flash }) {
  const rows = appeals.length
    ? appeals
        .map((appeal) => {
          const when = new Date(appeal.createdAt).toISOString().replace('T', ' ').slice(0, 16);
          const status =
            appeal.status === 'pending'
              ? '<span class="pill warn">Waiting</span>'
              : appeal.status === 'approved'
                ? '<span class="pill on">Accepted</span>'
                : '<span class="pill">Kept</span>';

          const controls =
            appeal.status === 'pending'
              ? `<div class="row-actions">
                  <form method="post" action="/g/${guild.id}/appeals/${appeal.id}/approve">
                    <input type="hidden" name="_csrf" value="{{CSRF}}">
                    <button class="btn small" type="submit">Lift the ban</button></form>
                  <form method="post" action="/g/${guild.id}/appeals/${appeal.id}/deny">
                    <input type="hidden" name="_csrf" value="{{CSRF}}">
                    <button class="btn secondary small" type="submit">Keep it</button></form>
                 </div>`
              : appeal.reviewedBy
                ? `<span class="muted">by ${esc(String(appeal.reviewedBy))}</span>`
                : '';

          return `<tr>
        <td>#${appeal.id}</td>
        <td class="muted">${when}</td>
        <td><code>${esc(appeal.userId)}</code><br><span class="muted">${esc(appeal.userTag ?? '')}</span></td>
        <td>#${appeal.caseId}</td>
        <td>${status}</td>
        <td>${esc(String(appeal.message ?? '').slice(0, 180)) || '<span class="muted">No text yet</span>'}</td>
        <td>${controls}</td>
      </tr>`;
        })
        .join('')
    : '<tr><td colspan="7" class="muted">No appeals yet. A banned member gets a link by DM.</td></tr>';

  return shell({
    title: 'Appeals',
    user,
    body: `
${nav(guild.id, 'appeals')}
<h1>Ban appeals</h1>
<p class="sub">A banned member can ask for the decision to be looked at again from a link in their DM. Approving one lifts the ban.</p>
${flashHtml(flash)}
<div class="card"><div class="scroll"><table><thead><tr><th>#</th><th>When (UTC)</th><th>Account</th><th>Case</th><th>Status</th><th>What they said</th><th></th></tr></thead><tbody>${rows}</tbody></table></div></div>`,
  });
}

/**
 * The Rules page.
 *
 * The shape of this page is the whole argument for trusting it: every detected
 * rule is shown as a quote from the server's own rules channel, with what PRISM
 * would do and an unticked box. Nothing is on until someone ticks it. What could
 * not be turned into a rule is listed beside it rather than hidden, because a
 * page that only showed successes would read as "PRISM follows all your rules",
 * which is not true.
 */
export function rulesPage({
  user,
  guild,
  config,
  channels = [],
  roles = [],
  rules = null,
  changed = false,
  readError = null,
  flash = null,
}) {
  const stored = rules ?? config.rules ?? {};
  const detected = stored.detected ?? [];
  const confirmedIds = new Set((stored.confirmed ?? []).map((entry) => entry.id));
  const unread = stored.unread ?? [];
  const leave = stored.leaveForResources ?? {};
  const selectedRoles = new Set(leave.roleIds ?? []);

  const channelOptions = channels
    .map(
      (channel) =>
        `<option value="${esc(channel.id)}"${stored.channelId === channel.id ? ' selected' : ''}>#${esc(channel.name)}</option>`,
    )
    .join('');

  const ruleRows = detected.length
    ? detected
        .map((entry) => {
          const on = confirmedIds.has(entry.id) || entry.confirmed;
          return `<tr>
        <td><input type="checkbox" name="rule" value="${esc(entry.id)}"${on ? ' checked' : ''}${entry.manualOnly ? '' : ''}></td>
        <td>
          <strong>${esc(entry.title)}</strong>
          ${entry.manualOnly ? '<span class="pill warn">Staff only</span>' : ''}
          ${!entry.confident ? '<span class="pill">Low confidence</span>' : ''}
          <div class="muted" style="margin-top:4px">"${esc(entry.quote)}"</div>
        </td>
        <td>${esc(entry.effect)}</td>
      </tr>`;
        })
        .join('')
    : '<tr><td colspan="3" class="muted">Nothing read yet. Pick the rules channel and press Read.</td></tr>';

  const unreadList = unread.length
    ? `<div class="card" style="margin-top:16px">
        <h2 style="margin-top:0">Read, but not enforceable</h2>
        <p class="sub">These lines are in your rules. PRISM cannot act on them automatically, so they stay yours to enforce by hand.</p>
        <ul class="muted" style="margin:0;padding-left:20px">${unread
          .slice(0, 20)
          .map((entry) => `<li>"${esc(entry.quote)}"</li>`)
          .join('')}</ul>
      </div>`
    : '';

  const roleChecks = roles.length
    ? roles
        .map(
          (role) => `<label class="checkline" style="display:flex;gap:8px;align-items:center;margin:0 0 6px">
          <input type="checkbox" name="resourceRole" value="${esc(role.id)}"${selectedRoles.has(role.id) ? ' checked' : ''}>
          <span>${esc(role.name)}</span>
        </label>`,
        )
        .join('')
    : '<p class="muted">This server has no roles PRISM can name. Create the resources roles first.</p>';

  return shell({
    title: 'Rules',
    user,
    body: `
${nav(guild.id, 'rules')}
<h1>Server rules</h1>
<p class="sub">PRISM reads your rules channel and turns the parts it can enforce into real checks. You confirm every one; nothing acts until you do.</p>
${flashHtml(flash)}
${changed ? '<div class="banner warn">Your rules channel has changed since you confirmed these. Read it again and re-confirm before the old text keeps acting.</div>' : ''}
${readError ? `<div class="banner bad">${esc(readError)}</div>` : ''}

<section class="form">
  <h2 style="margin-top:0">1. Read the rules</h2>
  <form method="post" action="/g/${guild.id}/rules/read">
    <input type="hidden" name="_csrf" value="{{CSRF}}">
    <label class="field">
      <span>Which channel holds the rules?</span>
      <select name="channelId">
        <option value="">Pick automatically</option>
        ${channelOptions}
      </select>
      <span class="muted">PRISM looks for #rules first. Reading never changes anything on its own.</span>
    </label>
    <button class="btn" type="submit">Read the rules</button>
  </form>
  ${
    stored.readAt
      ? `<p class="muted" style="margin:14px 0 0;font-size:13px">Last read ${new Date(stored.readAt).toLocaleString()}${stored.channelId ? ` from <code>${esc(stored.channelId)}</code>` : ''}.</p>`
      : ''
  }
</section>

<section class="form">
  <h2 style="margin-top:0">2. Confirm what PRISM should enforce</h2>
  <form method="post" action="/g/${guild.id}/rules/save">
    <input type="hidden" name="_csrf" value="{{CSRF}}">
    <div class="card" style="padding:0">
      <div class="scroll"><table><thead><tr><th style="width:44px">On</th><th>Rule in your own words</th><th>What PRISM does</th></tr></thead>
      <tbody>${ruleRows}</tbody></table></div>
    </div>
    <p class="muted" style="font-size:13px">A rule changes only detection. What happens to someone is still set on the Moderation page.</p>

    <h2 style="margin-top:26px">3. Leaving for the resources</h2>
    <p class="sub" style="margin-top:0">If a member takes one of these roles and then leaves, they are banned and cannot rejoin. Pick only the roles that hand out the thing you do not want people grabbing and running with.</p>
    <div class="card">${roleChecks}</div>
    <label class="checkline" style="display:flex;gap:8px;align-items:center;margin:14px 0">
      <input type="checkbox" name="leaveEnabled"${leave.enabled ? ' checked' : ''}>
      <span>Ban members who leave while holding a role ticked above</span>
    </label>
    <label class="field">
      <span>What the banned member is told</span>
      <textarea name="leaveNotice" rows="4" maxlength="1500" placeholder="${esc(
        'You were banned from {server} because you left while holding {role}. If this is a mistake, use the appeal link in this message.',
      )}">${esc(leave.notice ?? '')}</textarea>
      <span class="muted">Leave empty to use the default. <code>{server}</code> and <code>{role}</code> are filled in. Every ban carries an appeal link automatically.</span>
    </label>

    <p class="muted" style="font-size:13px">This catches anyone who leaves while holding one of those roles, including someone who simply drifted away. It is reversible from Appeals, and every case records the role they held.</p>
    <button class="btn" type="submit">Save these rules</button>
  </form>
</section>

${unreadList}`,
  });
}

export function errorPage(title, detail) {
  return shell({
    title,
    user: null,
    body: `<div class="hero"><h1>${esc(title)}</h1><p class="tag muted">${esc(detail)}</p><a class="btn" href="/guilds">Back to servers</a></div>`,
  });
}

export { nav, shell, flashHtml, field, check, optionList, actionSelect, withCsrf };
