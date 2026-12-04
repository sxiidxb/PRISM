/**
 * Dashboard pages for the personalisation and engagement wave: cards and themes,
 * levels and the points shop, utilities, and the engagement extras.
 *
 * Kept out of render.js and renderFeatures.js so those stay about the original
 * pages. Everything shared (shell, nav, field helpers) is imported, so the pages
 * look identical without a second copy of the markup conventions.
 *
 * One rule throughout: a preview never writes. The preview is built by calling the
 * same pure card builder the live post uses, so what an owner sees here is exactly
 * what a member will see, and pressing Preview leaves the config untouched.
 */
import { THEME_SECTIONS, THEMES, themesForSection, themeByKey } from '../services/presets.js';
import { cardPreviewHtml, buildWelcomeCard, buildRulesCard, buildScheduleCard, buildAnnouncementCard } from '../services/cards.js';
import { COUNTER_TYPES, ACHIEVEMENTS } from '../services/utilities.js';
import { esc, shell, nav, flashHtml, field, check, optionList } from './render.js';

const num = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

const sectionLabel = (id) => THEME_SECTIONS.find((entry) => entry.id === id)?.label ?? id;

/** A colour chip plus a hex value, used in the theme list. */
const swatch = (accent) =>
  `<span class="swatch" style="background:${esc(accent)}"></span> <code>${esc(accent)}</code>`;

/**
 * The theme picker for one module.
 *
 * Every palette is shown, with the recommended ones first under a heading. The
 * form is a real POST rather than a script: saving a theme is one field, and a
 * page that needs JavaScript to save one field is a page that fails offline.
 */
function themePicker(guild, section, currentKey, { preview = null, others = false } = {}) {
  const { recommended, others: rest } = themesForSection(section);
  const list = others ? rest : recommended;
  if (!list.length) return '';

  const cards = list
    .map(
      (theme) => `<div class="theme-card${theme.key === currentKey ? ' on' : ''}">
      <div class="tname">${esc(theme.badge)} ${esc(theme.name)}${
        theme.key === currentKey ? ' <span class="pill on">in use</span>' : ''
      }</div>
      <div class="tbar" style="background:${esc(theme.accent)}"></div>
      <div class="tnote">${esc(theme.note ?? '')}</div>
      <form method="post" action="/g/${guild.id}/cards/theme" style="display:flex;gap:6px">
        <input type="hidden" name="_csrf" value="{{CSRF}}">
        <input type="hidden" name="section" value="${esc(section)}">
        <input type="hidden" name="theme" value="${esc(theme.key)}">
        <button class="btn small" type="submit">Use for ${esc(sectionLabel(section))}</button>
        <button class="btn secondary small" type="submit" name="preview" value="1">Preview</button>
      </form>
    </div>`,
    )
    .join('');

  return `<div class="theme-grid">${cards}</div>
  ${
    !others && rest.length
      ? `<p class="muted" style="font-size:12px;margin:10px 0 0">${rest.length} more palettes are available on the full list.</p>`
      : ''
  }
  ${preview ?? ''}`;
}

// --------------------------------------------------------------------- cards

/**
 * Cards and themes.
 *
 * Four editors on one page, each a separate form, because the fields do not
 * overlap and one giant form makes a single failed save lose every edit. The
 * preview for each sits directly under its editor so there is no guessing which
 * panel a preview belongs to.
 */
export function cardsPage({ user, guild, config, previews = {}, flash }) {
  const cards = config.cards ?? {};
  const welcome = cards.welcome ?? {};
  const rules = cards.rules ?? {};
  const schedule = cards.schedule ?? {};
  const announcements = cards.announcements ?? {};

  const welcomePreview = previews.welcome
    ? `<h3 style="margin:18px 0 8px">Preview</h3>${cardPreviewHtml(previews.welcome)}`
    : '';

  const linkRows = (Array.isArray(welcome.links) ? welcome.links : [])
    .slice(0, 5)
    .map(
      (link, index) => `<div class="row">
      ${field('Label', `<input type="text" name="linkLabel${index}" maxlength="60" value="${esc(link?.label ?? '')}">`)}
      ${field('URL', `<input type="text" name="linkUrl${index}" maxlength="300" placeholder="https://" value="${esc(link?.url ?? '')}">`)}
    </div>`,
    )
    .join('');

  const scheduleRows = (Array.isArray(schedule.entries) ? schedule.entries : [])
    .slice(0, 12)
    .map(
      (entry, index) => `<div class="row">
      ${field('Day', `<input type="text" name="day${index}" maxlength="24" placeholder="Monday" value="${esc(entry?.day ?? '')}">`)}
      ${field('Time', `<input type="text" name="time${index}" maxlength="24" placeholder="20:00" value="${esc(entry?.time ?? '')}">`)}
      ${field('Activity', `<input type="text" name="activity${index}" maxlength="120" value="${esc(entry?.activity ?? '')}">`)}
      ${field('Tag', `<input type="text" name="tag${index}" maxlength="24" placeholder="optional" value="${esc(entry?.tag ?? '')}">`)}
    </div>`,
    )
    .join('');

  const dayOptions = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
    .map((name, index) => ({ id: String(index), name }));

  return shell({
    title: 'Cards and themes',
    user,
    body: `
${nav(guild.id, 'cards')}
<h1>Cards &amp; themes</h1>
<p class="sub">The four styled messages PRISM posts, and the colours they use. A theme changes the accent colour and the badge; Discord owns the rest of an embed's layout, so nothing here promises a picture it cannot draw.</p>
${flashHtml(flash)}

<section class="form">
  <h2>Welcome card</h2>
  <p class="hint">Posted when a member joins, if the welcome message is switched on under Community. Placeholders: {user} {name} {server} {count}</p>
  <form method="post" action="/g/${guild.id}/cards/welcome">
    <input type="hidden" name="_csrf" value="{{CSRF}}">
    <div class="checks">
      ${check('welcomeCardEnabled', 'Use the styled card instead of plain text', welcome.enabled !== false)}
      ${check('showAvatar', 'Show the member avatar', welcome.showAvatar !== false)}
      ${check('showMemberCount', 'Show the member count', welcome.showMemberCount !== false)}
    </div>
    ${field('Title', `<input type="text" name="title" maxlength="200" value="${esc(welcome.title ?? '')}">`)}
    ${field('Body', `<textarea name="body" rows="3" maxlength="1500">${esc(welcome.body ?? '')}</textarea>`)}
    ${field(
      'Theme',
      `<select name="theme">${THEMES.map(
        (theme) =>
          `<option value="${esc(theme.key)}"${(config.theme?.welcome ?? 'prism') === theme.key ? ' selected' : ''}>${esc(theme.name)}</option>`,
      ).join('')}</select>`,
      'The full catalogue, with previews, is further down this page.',
    )}
    <p class="hint" style="margin-bottom:6px">Buttons (up to five)</p>
    ${linkRows}
    <div class="actions">
      <button class="btn" type="submit">Save welcome card</button>
      <button class="btn secondary" type="submit" name="preview" value="1">Preview</button>
    </div>
  </form>
  ${welcomePreview}
</section>

<section class="form">
  <h2>Rules card</h2>
  <p class="hint">Formatted from the rules you confirmed on the Rules page. The lines below are only used when no rules have been confirmed yet.</p>
  <form method="post" action="/g/${guild.id}/cards/rules">
    <input type="hidden" name="_csrf" value="{{CSRF}}">
    <div class="checks">${check('numbered', 'Number the rules', rules.numbered !== false)}</div>
    ${field('Title', `<input type="text" name="title" maxlength="200" value="${esc(rules.title ?? '')}">`)}
    ${field('Intro line', `<input type="text" name="intro" maxlength="300" value="${esc(rules.intro ?? '')}">`)}
    ${field('Footer', `<input type="text" name="footer" maxlength="300" value="${esc(rules.footer ?? '')}">`)}
    ${field(
      'Fallback rules (one per line)',
      `<textarea name="lines" rows="5" maxlength="3000">${esc((rules.lines ?? []).join('\n'))}</textarea>`,
      'Ignored once rules have been confirmed on the Rules page.',
    )}
    ${field(
      'Theme',
      `<select name="theme">${THEMES.map(
        (theme) =>
          `<option value="${esc(theme.key)}"${(config.theme?.rules ?? 'prism') === theme.key ? ' selected' : ''}>${esc(theme.name)}</option>`,
      ).join('')}</select>`,
    )}
    <div class="actions">
      <button class="btn" type="submit">Save rules card</button>
      <button class="btn secondary" type="submit" name="preview" value="1">Preview</button>
    </div>
  </form>
  ${previews.rules ? `<h3 style="margin:18px 0 8px">Preview</h3>${cardPreviewHtml(previews.rules)}` : ''}
</section>

<section class="form">
  <h2>Weekly schedule</h2>
  <p class="hint">One row per activity. Rows with no activity are dropped on save, so clearing a row is how you delete it.</p>
  <form method="post" action="/g/${guild.id}/cards/schedule">
    <input type="hidden" name="_csrf" value="{{CSRF}}">
    <div class="row">
      ${field('Title', `<input type="text" name="title" maxlength="200" value="${esc(schedule.title ?? '')}">`)}
      ${field('Timezone label', `<input type="text" name="timezone" maxlength="24" value="${esc(schedule.timezone ?? 'UTC')}">`, 'Shown as text. PRISM does not convert times.')}
    </div>
    ${scheduleRows}
    ${field(
      'Theme',
      `<select name="theme">${THEMES.map(
        (theme) =>
          `<option value="${esc(theme.key)}"${(config.theme?.schedule ?? 'prism') === theme.key ? ' selected' : ''}>${esc(theme.name)}</option>`,
      ).join('')}</select>`,
    )}
    <div class="actions">
      <button class="btn" type="submit">Save schedule</button>
      <button class="btn secondary" type="submit" name="preview" value="1">Preview</button>
    </div>
  </form>
  ${previews.schedule ? `<h3 style="margin:18px 0 8px">Preview</h3>${cardPreviewHtml(previews.schedule)}` : ''}
</section>

<section class="form">
  <h2>Announcements</h2>
  <p class="hint">The default role an announcement pings. A role mention inside an embed does not notify anyone, so PRISM sends it as message text.</p>
  <form method="post" action="/g/${guild.id}/cards/announce">
    <input type="hidden" name="_csrf" value="{{CSRF}}">
    <div class="row">
      ${field('Default title', `<input type="text" name="title" maxlength="200" value="${esc(announcements.title ?? '')}">`)}
      ${field(
        'Default ping role',
        `<select name="pingRoleId"><option value="">- none -</option>${optionList(
          [...guild.roles.cache.values()]
            .filter((role) => role.id !== guild.id && !role.managed)
            .sort((a, b) => b.position - a.position)
            .map((role) => ({ id: role.id, name: role.name })),
          announcements.pingRoleId,
        )}</select>`,
      )}
    </div>
    ${field(
      'Theme',
      `<select name="theme">${THEMES.map(
        (theme) =>
          `<option value="${esc(theme.key)}"${(config.theme?.announcements ?? 'prism') === theme.key ? ' selected' : ''}>${esc(theme.name)}</option>`,
      ).join('')}</select>`,
    )}
    <div class="actions">
      <button class="btn" type="submit">Save announcement settings</button>
      <button class="btn secondary" type="submit" name="preview" value="1">Preview</button>
    </div>
  </form>
  ${previews.announcements ? `<h3 style="margin:18px 0 8px">Preview</h3>${cardPreviewHtml(previews.announcements)}` : ''}
</section>

<section class="form">
  <h2>Theme catalogue</h2>
  <p class="hint">${THEMES.length} palettes. Each one is an accent colour and a badge; there is no image pipeline, so a theme does not change a picture.</p>
  ${THEME_SECTIONS.map(
    (section) => `<h3 style="margin:20px 0 10px;text-transform:none;font-size:15px;color:var(--text)">${esc(
      section.label,
    )} <span class="muted" style="font-weight:400;font-size:13px">— ${esc(section.hint)}</span></h3>
    ${themePicker(guild, section.id, config.theme?.[section.id] ?? 'prism', { preview: previews[`theme:${section.id}`] ?? null })}
    ${themePicker(guild, section.id, config.theme?.[section.id] ?? 'prism', { others: true })}`,
  ).join('')}
</section>

<section class="form">
  <h2>Schedule reset day</h2>
  <p class="hint">Weekly XP and the weekly leaderboard reset on this day, in UTC. Total XP and points are never wiped.</p>
  <form method="post" action="/g/${guild.id}/cards/reset">
    <input type="hidden" name="_csrf" value="{{CSRF}}">
    <div class="checks">${check('weeklyEnabled', 'Run a weekly leaderboard', config.levels?.weekly?.enabled !== false)}</div>
    <div class="row">
      ${field('Reset day', `<select name="resetWeekday">${optionList(dayOptions, String(config.levels?.weekly?.resetWeekday ?? 1))}</select>`)}
      ${field('Reset hour (UTC)', `<input type="number" name="resetHour" min="0" max="23" value="${esc(num(config.levels?.weekly?.resetHour, 0))}">`)}
    </div>
    <button class="btn" type="submit">Save reset schedule</button>
  </form>
</section>`,
  });
}

// -------------------------------------------------------------- levels/shop

/** One shop item row, with its id preserved so an edit is an edit. */
function shopItemRow(item, index, roles) {
  return `<div class="cmd-row">
    <input type="hidden" name="itemId${index}" value="${esc(item?.id ?? '')}">
    <div class="row">
      ${field('Name', `<input type="text" name="itemName${index}" maxlength="80" value="${esc(item?.name ?? '')}">`)}
      ${field('Cost in points', `<input type="number" name="itemCost${index}" min="0" max="1000000" value="${esc(item?.cost ?? 0)}">`)}
    </div>
    <div class="row">
      ${field(
        'Role granted',
        `<select name="itemRole${index}"><option value="">- nothing -</option>${optionList(roles, item?.roleId ?? '')}</select>`,
      )}
      ${field(
        'Stock',
        `<input type="number" name="itemStock${index}" min="0" max="100000" placeholder="unlimited" value="${item?.stock == null ? '' : esc(item.stock)}">`,
        'Empty means unlimited.',
      )}
      ${field(
        'Cooldown (seconds)',
        `<input type="number" name="itemCooldown${index}" min="0" max="31536000" value="${esc(item?.cooldownSeconds ?? 0)}">`,
      )}
    </div>
    ${field('Description', `<input type="text" name="itemDescription${index}" maxlength="200" value="${esc(item?.description ?? '')}">`)}
    <div class="checks">${check(`itemEnabled${index}`, 'Available for sale', item?.enabled !== false)}</div>
  </div>`;
}

export function levelsPage({ user, guild, config, roles, channels, leaderboard = [], purchases = [], flash }) {
  const levels = config.levels ?? {};
  const shop = config.shop ?? {};
  const items = Array.isArray(shop.items) ? shop.items : [];
  const blankRows = Math.max(0, 8 - items.length);

  const ladder = (Array.isArray(levels.roles) ? levels.roles : [])
    .sort((a, b) => Number(a.level) - Number(b.level))
    .slice(0, 12)
    .map(
      (entry, index) => `<div class="row">
      ${field('Level', `<input type="number" name="ladderLevel${index}" min="1" max="500" value="${esc(entry.level)}">`)}
      ${field('Role', `<select name="ladderRole${index}"><option value="">- remove -</option>${optionList(roles, entry.roleId)}</select>`)}
    </div>`,
    )
    .join('');

  const ladderRows = ladder + (Array.from({ length: Math.max(0, 6 - (levels.roles?.length ?? 0)) }).map(
    (_, offset) => {
      const index = (levels.roles?.length ?? 0) + offset;
      return `<div class="row">
        ${field('Level', `<input type="number" name="ladderLevel${index}" min="1" max="500" placeholder="level">`)}
        ${field('Role', `<select name="ladderRole${index}"><option value="">- nothing -</option>${optionList(roles, '')}</select>`)}
      </div>`;
    },
  ).join(''));

  const leaderboardRows = leaderboard.length
    ? leaderboard
        .slice(0, 15)
        .map(
          (entry) =>
            `<tr><td class="nowrap">${esc(String(entry.rank))}</td><td class="nowrap"><code>${esc(entry.userId)}</code></td><td class="nowrap">${esc(num(entry.level))}</td><td class="nowrap">${esc(num(entry.xp))}</td><td class="nowrap">${esc(num(entry.weeklyXp))}</td><td class="nowrap">${esc(num(entry.points))}</td></tr>`,
        )
        .join('')
    : '<tr><td colspan="6" class="muted">Nobody has earned XP yet.</td></tr>';

  const purchaseRows = purchases.length
    ? purchases
        .slice(0, 15)
        .map(
          (entry) =>
            `<tr><td class="nowrap"><code>${esc(entry.userId)}</code></td><td>${esc(entry.itemName)}</td><td class="nowrap">${esc(num(entry.cost))}</td><td class="nowrap">${esc(new Date(entry.at).toLocaleString())}</td></tr>`,
        )
        .join('')
    : '<tr><td colspan="4" class="muted">No purchases yet.</td></tr>';

  return shell({
    title: 'Levels and shop',
    user,
    body: `
${nav(guild.id, 'levels')}
<h1>Levels &amp; shop</h1>
<p class="sub">XP rates, the level-role ladder, the weekly race and the points shop. Points are earned by chatting and spent here.</p>
${flashHtml(flash)}

<section class="form">
  <h2>XP and points</h2>
  <form method="post" action="/g/${guild.id}/levels/save">
    <input type="hidden" name="_csrf" value="{{CSRF}}">
    <div class="checks">
      ${check('levelsEnabled', 'Count XP', levels.enabled !== false)}
      ${check('announce', 'Announce level-ups', levels.announce !== false)}
      ${check('weeklyEnabled', 'Track a weekly leaderboard', levels.weekly?.enabled !== false)}
    </div>
    <div class="row">
      ${field('Minimum XP per message', `<input type="number" name="xpMin" min="1" max="500" value="${esc(num(levels.xp?.min, 15))}">`)}
      ${field('Maximum XP per message', `<input type="number" name="xpMax" min="1" max="500" value="${esc(num(levels.xp?.max, 25))}">`)}
      ${field('XP cooldown (seconds)', `<input type="number" name="xpCooldown" min="0" max="86400" value="${esc(num(levels.xp?.cooldownSeconds, 60))}">`)}
    </div>
    <div class="row">
      ${field('Points per message', `<input type="number" name="pointsPerMessage" min="0" max="100" value="${esc(num(levels.points?.perMessage, 1))}">`)}
      ${field('Points cooldown (seconds)', `<input type="number" name="pointsCooldown" min="0" max="86400" value="${esc(num(levels.points?.cooldownSeconds, 60))}">`)}
      ${field('Level-up channel', `<select name="announceChannelId"><option value="">- the channel they were in -</option>${optionList(channels, levels.announceChannelId)}</select>`)}
    </div>
    <div class="row">
      ${field('Roles that earn no XP', `<select name="excludedRoleIds" multiple>${optionList(roles, levels.excludedRoleIds ?? [])}</select>`, 'Staff and bot roles usually go here.')}
      ${field('Channels that earn no XP', `<select name="excludedChannelIds" multiple>${optionList(channels, levels.excludedChannelIds ?? [])}</select>`, 'Bot-spam and counting channels.')}
    </div>
    <div class="row">
      ${field('Weekly recap channel', `<select name="weeklyChannelId"><option value="">- none -</option>${optionList(channels, levels.weekly?.announceChannelId)}</select>`, 'Where the Monday winners are posted.')}
      ${field('Leaderboard slug', `<input type="text" name="vanitySlug" maxlength="40" placeholder="my-server" value="${esc(levels.leaderboard?.vanitySlug ?? '')}">`, 'A short public address: /lb/your-slug')}
    </div>
    <div class="row">
      ${field('Join button label', `<input type="text" name="joinButtonLabel" maxlength="60" placeholder="Join the server" value="${esc(levels.leaderboard?.joinButtonLabel ?? '')}">`)}
      ${field('Join button URL', `<input type="text" name="joinButtonUrl" maxlength="300" placeholder="https://discord.gg/..." value="${esc(levels.leaderboard?.joinButtonUrl ?? '')}">`)}
    </div>
    <button class="btn" type="submit">Save levelling settings</button>
  </form>
</section>

<section class="form">
  <h2>Level roles</h2>
  <p class="hint">Only the highest role earned is kept, so nobody wears the whole ladder. Clear a role to remove that rung.</p>
  <form method="post" action="/g/${guild.id}/levels/ladder">
    <input type="hidden" name="_csrf" value="{{CSRF}}">
    <div class="row" style="grid-template-columns:repeat(auto-fit,minmax(260px,1fr))">${ladderRows}</div>
    <button class="btn" type="submit">Save ladder</button>
  </form>
</section>

<section class="form">
  <h2>Points shop</h2>
  <p class="hint">Members run <code>/shop</code> and pick from a menu. A purchase takes the points first, grants the role, and refunds if Discord refuses the role.</p>
  <form method="post" action="/g/${guild.id}/shop/save">
    <input type="hidden" name="_csrf" value="{{CSRF}}">
    <div class="checks">${check('shopEnabled', 'Shop is open', shop.enabled !== false)}</div>
    ${field('Purchase log channel', `<select name="shopLogChannelId"><option value="">- none -</option>${optionList(channels, shop.logChannelId)}</select>`)}
    ${items.map((item, index) => shopItemRow(item, index, roles)).join('')}
    ${Array.from({ length: blankRows })
      .map((_, offset) => shopItemRow(null, items.length + offset, roles))
      .join('')}
    <button class="btn" type="submit">Save shop</button>
  </form>
</section>

<section class="form">
  <h2>Current standings</h2>
  <div class="scroll"><table>
    <thead><tr><th>#</th><th>Member</th><th>Level</th><th>Total XP</th><th>This week</th><th>Points</th></tr></thead>
    <tbody>${leaderboardRows}</tbody>
  </table></div>
</section>

<section class="form">
  <h2>Recent purchases</h2>
  <div class="scroll"><table>
    <thead><tr><th>Member</th><th>Item</th><th>Cost</th><th>When</th></tr></thead>
    <tbody>${purchaseRows}</tbody>
  </table></div>
</section>`,
  });
}

// --------------------------------------------------------------- utilities

export function utilitiesPage({ user, guild, config, channels, categories = [], counters = [], tasks = [], flash }) {
  const temp = config.tempChannels ?? {};
  const counterRows = counters.length
    ? counters
        .map(
          (counter) => `<tr>
        <td>${esc(counter.label ?? counter.type)}</td>
        <td class="nowrap">${esc(counter.type)}</td>
        <td class="nowrap">${counter.channelId ? `<#${esc(counter.channelId)}>` : '<span class="muted">not created</span>'}</td>
        <td class="nowrap">${esc(counter.template ?? '{label}: {n}')}</td>
        <td><form method="post" action="/g/${guild.id}/utilities/counter/${encodeURIComponent(counter.id)}/delete">
          <input type="hidden" name="_csrf" value="{{CSRF}}">
          <button class="btn danger small" type="submit">Remove</button></form></td>
      </tr>`,
        )
        .join('')
    : '<tr><td colspan="5" class="muted">No counters yet.</td></tr>';

  const timedRows = tasks.length
    ? tasks
        .slice(0, 20)
        .map(
          (task) => `<tr>
        <td class="nowrap">#${esc(String(task.id))}</td>
        <td class="nowrap">${task.channelId ? `<#${esc(task.channelId)}>` : '-'}</td>
        <td>${esc(String(task.payload?.text ?? '').slice(0, 80))}</td>
        <td class="nowrap">${esc(new Date(task.runAt).toLocaleString())}</td>
        <td><form method="post" action="/g/${guild.id}/scheduled/${encodeURIComponent(task.id)}/cancel">
          <input type="hidden" name="_csrf" value="{{CSRF}}">
          <button class="btn danger small" type="submit">Cancel</button></form></td>
      </tr>`,
        )
        .join('')
    : '<tr><td colspan="5" class="muted">Nothing repeating.</td></tr>';

  return shell({
    title: 'Utilities',
    user,
    body: `
${nav(guild.id, 'utilities')}
<h1>Utilities</h1>
<p class="sub">Live channel counters, temporary channels and repeating messages. Each one is stored, so a restart does not lose it.</p>
${flashHtml(flash)}

<section class="form">
  <h2>Channel counters</h2>
  <p class="hint">A voice channel whose name is rewritten to a live number. Discord rate-limits renames, so a value is only written when it actually changed.</p>
  <form method="post" action="/g/${guild.id}/utilities/counters">
    <input type="hidden" name="_csrf" value="{{CSRF}}">
    <div class="checks">${check('countersEnabled', 'Keep counters updated', config.counters?.enabled === true)}</div>
    <div class="row">
      ${field(
        'What to count',
        `<select name="counterType">${COUNTER_TYPES.map(
          (type) => `<option value="${esc(type.id)}">${esc(type.label)}</option>`,
        ).join('')}</select>`,
      )}
      ${field('Channel name pattern', `<input type="text" name="counterTemplate" maxlength="100" value="{label}: {n}">`, '{label} and {n} are filled in.')}
      ${field('Fixed number (social only)', `<input type="number" name="counterValue" min="0" max="100000000" placeholder="e.g. 12500">`, 'Ignored for the other types.')}
    </div>
    <button class="btn" type="submit">Add a counter</button>
  </form>
  <div class="scroll" style="margin-top:14px"><table>
    <thead><tr><th>Label</th><th>Type</th><th>Channel</th><th>Pattern</th><th></th></tr></thead>
    <tbody>${counterRows}</tbody>
  </table></div>
</section>

<section class="form">
  <h2>Temporary channels</h2>
  <p class="hint">Members with Manage Channels run <code>/temp-channel</code> and get a channel that deletes itself. The expiry is stored as a task, so a restart still deletes it.</p>
  <form method="post" action="/g/${guild.id}/utilities/temp">
    <input type="hidden" name="_csrf" value="{{CSRF}}">
    <div class="checks">${check('tempEnabled', 'Allow temporary channels', temp.enabled !== false)}</div>
    <div class="row">
      ${field('Default lifetime (minutes)', `<input type="number" name="tempMinutes" min="1" max="10080" value="${esc(num(temp.defaultMinutes, 60))}">`)}
      ${field('Category', `<select name="tempCategoryId"><option value="">- server root -</option>${optionList(categories, temp.categoryId)}</select>`)}
    </div>
    <button class="btn" type="submit">Save temporary channel settings</button>
  </form>
</section>

<section class="form">
  <h2>Repeating messages</h2>
  <p class="hint">Post the same message on a timer. Create one with <code>/timed-message</code>; the list below is what is running.</p>
  <div class="scroll"><table>
    <thead><tr><th>ID</th><th>Channel</th><th>Message</th><th>Next</th><th></th></tr></thead>
    <tbody>${timedRows}</tbody>
  </table></div>
</section>

<section class="form">
  <h2>Personaliser</h2>
  <p class="hint">Discord's bot username is global, so a nickname is the one part of "personalise the bot" that is honestly per server.</p>
  <form method="post" action="/g/${guild.id}/utilities/personalizer">
    <input type="hidden" name="_csrf" value="{{CSRF}}">
    <div class="checks">${check('personalizerEnabled', 'Use a nickname in this server', config.personalizer?.enabled === true)}</div>
    ${field('Nickname', `<input type="text" name="nickname" maxlength="32" value="${esc(config.personalizer?.nickname ?? '')}">`, 'Leave empty to clear it.')}
    <button class="btn" type="submit">Save nickname</button>
  </form>
</section>`,
  });
}

// -------------------------------------------------------------- engagement

export function engagementPage({ user, guild, config, channels, roles, panels = [], topInviters = [], flash }) {
  const birthdays = config.birthdays ?? {};
  const achievements = config.achievements ?? {};
  const invites = config.inviteTracker ?? {};

  const panelRows = panels.length
    ? panels
        .map(
          (panel) => `<tr>
        <td>${esc(panel.title ?? 'Role panel')}</td>
        <td class="nowrap">${(panel.roles ?? []).length} role(s)</td>
        <td class="nowrap"><code>${esc(panel.id)}</code></td>
        <td><form method="post" action="/g/${guild.id}/engagement/panel/${encodeURIComponent(panel.id)}/delete">
          <input type="hidden" name="_csrf" value="{{CSRF}}">
          <button class="btn danger small" type="submit">Remove</button></form></td>
      </tr>`,
        )
        .join('')
    : '<tr><td colspan="4" class="muted">No role panels yet. Post one with <code>/rolepanel</code>.</td></tr>';

  const inviterRows = topInviters.length
    ? topInviters
        .map(
          (entry, index) =>
            `<tr><td class="nowrap">${index + 1}</td><td class="nowrap"><code>${esc(entry.userId)}</code></td><td class="nowrap">${esc(num(entry.count))}</td></tr>`,
        )
        .join('')
    : '<tr><td colspan="3" class="muted">No tracked invites yet.</td></tr>';

  return shell({
    title: 'Engagement',
    user,
    body: `
${nav(guild.id, 'engagement')}
<h1>Engagement</h1>
<p class="sub">Birthdays, achievements, invite tracking and self-assign role panels.</p>
${flashHtml(flash)}

<section class="form">
  <h2>Birthdays</h2>
  <p class="hint">Members run <code>/birthday</code>. The year is never asked for. Messages are posted once a day, and the store records the date so a restart does not repeat them.</p>
  <form method="post" action="/g/${guild.id}/engagement/birthdays">
    <input type="hidden" name="_csrf" value="{{CSRF}}">
    <div class="checks">${check('birthdaysEnabled', 'Celebrate birthdays', birthdays.enabled === true)}</div>
    ${field('Channel', `<select name="birthdayChannelId"><option value="">- none -</option>${optionList(channels, birthdays.channelId)}</select>`)}
    ${field('Message', `<input type="text" name="birthdayMessage" maxlength="300" value="${esc(birthdays.message ?? 'Happy birthday {user}! 🎂')}">`, 'Use {user} for the mention.')}
    <button class="btn" type="submit">Save birthday settings</button>
  </form>
</section>

<section class="form">
  <h2>Achievements</h2>
  <p class="hint">Unlocked automatically as members chat and invite. Each one is announced once.</p>
  <form method="post" action="/g/${guild.id}/engagement/achievements">
    <input type="hidden" name="_csrf" value="{{CSRF}}">
    <div class="checks">
      ${check('achievementsEnabled', 'Unlock achievements', achievements.enabled !== false)}
      ${check('achievementsAnnounce', 'Announce unlocks', achievements.announce !== false)}
    </div>
    ${field('Announcement channel', `<select name="achievementChannelId"><option value="">- the channel they were in -</option>${optionList(channels, achievements.channelId)}</select>`)}
    <button class="btn" type="submit">Save achievement settings</button>
  </form>
  <p class="muted" style="font-size:13px;margin:6px 0 0">${ACHIEVEMENTS.map((entry) => esc(entry.label)).join(' · ')}</p>
</section>

<section class="form">
  <h2>Invite tracker</h2>
  <p class="hint">Discord does not say who invited someone. PRISM compares invite uses against a snapshot, so an attribution is a best guess and is logged as one.</p>
  <form method="post" action="/g/${guild.id}/engagement/invites">
    <input type="hidden" name="_csrf" value="{{CSRF}}">
    <div class="checks">${check('inviteTrackerEnabled', 'Track invites', invites.enabled === true)}</div>
    ${field('Join log channel', `<select name="inviteLogChannelId"><option value="">- none -</option>${optionList(channels, invites.logChannelId)}</select>`)}
    <button class="btn" type="submit">Save invite settings</button>
  </form>
  <div class="scroll" style="margin-top:14px"><table>
    <thead><tr><th>#</th><th>Inviter</th><th>Invited</th></tr></thead>
    <tbody>${inviterRows}</tbody>
  </table></div>
</section>

<section class="form">
  <h2>Role panels</h2>
  <p class="hint">A select menu members use to pick their own roles. Post one with <code>/rolepanel</code>; choosing again removes a role.</p>
  <div class="scroll"><table>
    <thead><tr><th>Panel</th><th>Roles</th><th>ID</th><th></th></tr></thead>
    <tbody>${panelRows}</tbody>
  </table></div>
</section>`,
  });
}

/**
 * The public leaderboard.
 *
 * Signed-out, because the whole point of a vanity link is that a member can paste
 * it in a chat. It shows display names and counts and nothing else: no ids beyond
 * the name, no cases, no config. A server that has not opted into a weekly board
 * still gets the all-time one, which is what the link promised.
 */
export function publicLeaderboardPage({ guildName, guildIcon, rows, weekly, resetIn, notFound = false }) {
  if (notFound) {
    return shell({
      title: 'Leaderboard',
      user: null,
      body: `<div class="hero"><h1>No leaderboard here</h1>
      <p class="tag muted">This link does not belong to a server using PRISM, or the server turned its leaderboard off.</p>
      <a class="btn" href="/">Back to PRISM</a></div>`,
    });
  }

  const medals = ['🥇', '🥈', '🥉'];
  const body = rows.length
    ? rows
        .map(
          (entry, index) => `<tr>
        <td class="nowrap">${medals[index] ?? index + 1}</td>
        <td>${esc(entry.name)}</td>
        <td class="nowrap">${esc(num(entry.level))}</td>
        <td class="nowrap">${esc(num(weekly ? entry.weeklyXp : entry.xp))}</td>
      </tr>`,
        )
        .join('')
    : `<tr><td colspan="4" class="muted">Nobody has earned ${weekly ? 'weekly ' : ''}XP yet.</td></tr>`;

  return shell({
    title: `${guildName} leaderboard`,
    user: null,
    body: `
<div style="display:flex;align-items:center;gap:14px;margin:0 0 6px">
  ${guildIcon ? `<img src="${esc(guildIcon)}" alt="" style="width:52px;height:52px;border-radius:14px">` : '<span class="avatar-fallback">P</span>'}
  <div><h1 style="margin:0">${esc(guildName)}</h1>
  <p class="sub" style="margin:0">${weekly ? 'This week' : 'All time'}${resetIn ? ` · resets in ${esc(resetIn)}` : ''}</p></div>
</div>
<div class="scroll"><table>
  <thead><tr><th>#</th><th>Member</th><th>Level</th><th>${weekly ? 'XP this week' : 'Total XP'}</th></tr></thead>
  <tbody>${body}</tbody>
</table></div>
<p class="muted" style="font-size:12px;margin-top:14px">Total XP is never wiped. Weekly XP resets on a schedule.</p>`,
  });
}

/** Everything the cards page needs to build a preview without saving. */export function buildPreviews({ guild, config, member, section = null }) {
  const previews = {};

  const build = (name, factory) => {
    try {
      previews[name] = factory();
    } catch {
      previews[name] = null;
    }
  };

  // `section` null means "every card", which is what the page itself asks for:
  // four previews at once is a lot of markup, so the page only builds the one
  // whose Preview button was pressed.
  if (!section || section === 'welcome') {
    build('welcome', () => buildWelcomeCard({ guild, member, config }));
  }
  if (!section || section === 'rules') {
    build('rules', () => buildRulesCard({ guild, config }));
  }
  if (!section || section === 'schedule') {
    build('schedule', () => buildScheduleCard({ guild, config }));
  }
  if (!section || section === 'announcements') {
    build('announcements', () =>
      buildAnnouncementCard({
        guild,
        config,
        title: config.cards?.announcements?.title ?? 'Announcement',
        body: 'This is a preview. Nobody is pinged and nothing is posted.',
      }),
    );
  }

  for (const themeSection of THEME_SECTIONS) {
    if (!section || section === `theme:${themeSection.id}`) {
      // A "theme preview" is the card that section styles, with the palette the
      // owner just pressed. Showing the real card is the only honest preview.
      build(`theme:${themeSection.id}`, () => {
        const key = themeSection.id;
        if (key === 'welcome') return buildWelcomeCard({ guild, member, config });
        if (key === 'rules') return buildRulesCard({ guild, config });
        if (key === 'schedule') return buildScheduleCard({ guild, config });
        if (key === 'leveling') {
          return buildAnnouncementCard({
            guild,
            config,
            title: `${themeByKey(config.theme?.leveling).badge} Level 12 reached`,
            body: 'A level-up card uses the leveling palette.',
          });
        }
        if (key === 'roles') {
          return buildAnnouncementCard({
            guild,
            config,
            title: `${themeByKey(config.theme?.roles).badge} Pick your roles`,
            body: 'A role panel uses the roles palette.',
          });
        }
        return buildAnnouncementCard({
          guild,
          config,
          title: `${themeByKey(config.theme?.announcements).badge} Announcement`,
          body: 'An announcement uses this palette.',
        });
      });
    }
  }

  return previews;
}
