/**
 * The dashboard side of the server builder.
 *
 * Same plan as `/prism-build`, one difference in emphasis: the dashboard can show
 * a large plan properly. A Discord embed has to fit in 1,000 characters per field,
 * so the slash command shows a summary; this page lists every channel with a tick
 * or a plus beside it, the exact roles and their colours, and the rules text that
 * will be posted.
 *
 * Two steps, one page: describe it, then review it. The review is a separate
 * render of the same page rather than a second page, so the fields stay filled and
 * the owner can go back and change one thing without losing the rest.
 */
import { buildBlueprint, planAgainstGuild, planSize, PURPOSES, SIZE_TIERS, sizeTier } from '../services/builder.js';
import { esc, shell, nav, flashHtml, field } from './render.js';

function rowsFor(plan, against) {
  const channelRows = against.channels
    .map(
      (entry) => `<tr>
    <td>${entry.kind === 'category' ? '📁' : entry.kind === 'voice' ? '🔊' : '#'}</td>
    <td>${esc(entry.name)}</td>
    <td>${
      entry.exists
        ? '<span class="pill">Already exists</span>'
        : '<span class="pill ok">New</span>'
    }</td>
  </tr>`,
    )
    .join('');

  const roleRows = against.roles
    .map((entry) => {
      const role = plan.roles.find((candidate) => candidate.name === entry.name);
      return `<tr>
    <td><span class="swatch" style="background:${esc(role?.color ?? '#888888')}"></span></td>
    <td>${esc(entry.name)}</td>
    <td class="muted">${esc(role?.note ?? '')}</td>
    <td>${entry.exists ? '<span class="pill">Already exists</span>' : '<span class="pill ok">New</span>'}</td>
  </tr>`;
    })
    .join('');

  return { channelRows, roleRows };
}

export function builderPage({ user, guild, input = null, plan = null, error = null, flash = null }) {
  const values = input ?? {
    name: guild.name,
    description: '',
    members: '',
    purpose: '',
    channels: '',
    tickets: true,
    resources: true,
    voice: true,
  };
  const purposeOptions = PURPOSES.map(
    (purpose) =>
      `<option value="${esc(purpose.key)}"${values.purpose === purpose.key ? ' selected' : ''}>${esc(purpose.label)}</option>`,
  ).join('');

  const tierHint = values.members
    ? `That puts this server in the "${sizeTier(values.members).label}" bracket.`
    : SIZE_TIERS.map((tier) => tier.label).join(' · ');

  const form = `<section class="form">
  <h2 style="margin-top:0">Describe the server</h2>
  <form method="post" action="/g/${guild.id}/builder/preview">
    <input type="hidden" name="_csrf" value="{{CSRF}}">
    ${field(
      'Server name',
      `<input type="text" name="name" maxlength="100" required value="${esc(values.name ?? '')}">`,
      'Used in the welcome message, the rules and the page title.',
    )}
    ${field(
      'What is it for?',
      `<textarea name="description" rows="3" maxlength="300" placeholder="A coding server for Lua scripts, with resources and paid help">${esc(values.description ?? '')}</textarea>`,
      'One or two sentences. This chooses the channels: a coding server gets #dev-help, a gaming server gets #clips.',
    )}
    ${field(
      'Which purpose is closest?',
      `<select name="purpose"><option value="">Let PRISM decide from the description</option>${purposeOptions}</select>`,
      null,
    )}
    ${field(
      'Roughly how many people will join?',
      `<input type="number" name="members" min="1" max="10000000" required value="${esc(values.members ?? '')}" placeholder="400">`,
      tierHint,
    )}
    ${field(
      'Any channels you already want?',
      `<textarea name="channels" rows="2" maxlength="300" placeholder="clips, lfg, art-showcase">${esc(values.channels ?? '')}</textarea>`,
      'Optional, separated by commas. They are added to COMMUNITY as typed. Leave blank to let PRISM choose.',
    )}
    <div class="checkline" style="margin:14px 0">
      <label style="display:flex;gap:8px;align-items:center">
        <input type="checkbox" name="tickets"${values.tickets !== false ? ' checked' : ''}>
        <span>Add a ticket panel and staff category</span>
      </label>
    </div>
    <div class="checkline" style="margin:0 0 14px">
      <label style="display:flex;gap:8px;align-items:center">
        <input type="checkbox" name="resources"${values.resources !== false ? ' checked' : ''}>
        <span>Add a resources role, and write the leave-for-resources rule</span>
      </label>
    </div>
    <div class="checkline" style="margin:0 0 14px">
      <label style="display:flex;gap:8px;align-items:center">
        <input type="checkbox" name="voice"${values.voice !== false ? ' checked' : ''}>
        <span>Add voice channels</span>
      </label>
    </div>
    <div class="checkline" style="margin:0 0 18px">
      <label style="display:flex;gap:8px;align-items:center">
        <input type="checkbox" name="welcome"${values.welcome !== false ? ' checked' : ''}>
        <span>Post a welcome message in #welcome</span>
      </label>
    </div>
    <button class="btn" type="submit">Preview the plan</button>
    <span class="muted" style="margin-left:10px;font-size:13px">Nothing is created until you confirm.</span>
  </form>
</section>`;

  if (!plan) {
    return shell({
      title: 'Build server',
      user,
      body: `
${nav(guild.id, 'builder')}
<h1>Build a server</h1>
<p class="sub">Describe what you want and PRISM makes the roles, categories, channels, rules and ticket setup. Existing channel and role names are reused, so it is safe to run on a server that is already part-way built.</p>
${flashHtml(flash)}
${error ? `<div class="banner bad">${esc(error)}</div>` : ''}
${form}
<div class="card">
  <h2 style="margin-top:0">What this will not do</h2>
  <p class="muted" style="margin:0">PRISM sets up channels, roles, permissions, the ticket panel, the welcome message and the rules text - it does not make a logo or set a server icon, so brand artwork stays yours. The rules text is written to be one PRISM can read back, but it is a sensible default; it is not a lawyer and it is not a design agency.</p>
</div>`,
    });
  }

  const against = planAgainstGuild(plan, guild);
  const size = planSize(plan);
  const { channelRows, roleRows } = rowsFor(plan, against);

  return shell({
    title: 'Build server',
    user,
    body: `
${nav(guild.id, 'builder')}
<h1>Review before building</h1>
<p class="sub">${esc(plan.summary)}</p>
${flashHtml(flash)}
${error ? `<div class="banner bad">${esc(error)}</div>` : ''}

<div class="card">
  <div style="display:flex;gap:18px;align-items:center;flex-wrap:wrap">
    <div>
      <h2 style="margin:0">${esc(plan.name)}</h2>
      <p class="muted" style="margin:4px 0 0">${esc(plan.purpose.label)} · ${esc(plan.size.label)}</p>
      <p class="muted" style="margin:4px 0 0">${size.roles} roles · ${size.channels} channels · ${size.messages} posted messages</p>
    </div>
  </div>
</div>

<div class="two-col">
  <section class="form">
    <h2 style="margin-top:0">Channels</h2>
    <p class="muted" style="margin-top:0">${against.newChannels} new, ${against.existingChannels} already there.</p>
    <div class="scroll"><table><thead><tr><th></th><th>Name</th><th></th></tr></thead><tbody>${channelRows}</tbody></table></div>
  </section>

  <section class="form">
    <h2 style="margin-top:0">Roles</h2>
    <p class="muted" style="margin-top:0">${against.newRoles} new, ${against.existingRoles} already there.</p>
    <div class="scroll"><table><thead><tr><th></th><th>Name</th><th>Used for</th><th></th></tr></thead><tbody>${roleRows}</tbody></table></div>
  </section>
</div>

<section class="form">
  <h2 style="margin-top:0">Rules that will be posted in #rules</h2>
  <pre class="rules-preview">${esc(plan.rulesText.replace(/\*\*/g, ''))}</pre>
  <p class="muted">PRISM will read this back and offer the enforceable parts on the Rules page. It does not confirm them for you.</p>
</section>

<div class="card">
  <form method="post" action="/g/${guild.id}/builder/apply">
    <input type="hidden" name="_csrf" value="{{CSRF}}">
    <input type="hidden" name="name" value="${esc(values.name)}">
    <input type="hidden" name="description" value="${esc(values.description)}">
    <input type="hidden" name="members" value="${esc(values.members)}">
    <input type="hidden" name="purpose" value="${esc(values.purpose ?? '')}">
    <input type="hidden" name="channels" value="${esc(values.channels ?? '')}">
    <input type="hidden" name="tickets" value="${values.tickets !== false ? 'on' : 'off'}">
    <input type="hidden" name="resources" value="${values.resources !== false ? 'on' : 'off'}">
    <input type="hidden" name="voice" value="${values.voice !== false ? 'on' : 'off'}">
    <input type="hidden" name="welcome" value="${values.welcome !== false ? 'on' : 'off'}">
    <input type="hidden" name="icon" value="${values.icon !== false ? 'on' : 'off'}">
    <button class="btn" type="submit">Build this server</button>
    <a class="btn secondary" href="/g/${guild.id}/builder" style="margin-left:8px">Change the description</a>
  </form>
</div>`,
  });
}

/** The result page, listing every step so a partial build is legible. */
export function builderResultPage({ user, guild, plan, result }) {
  const okRows = result.steps.filter((step) => step.ok);
  const badRows = result.steps.filter((step) => !step.ok);

  const list = (steps, emptyLabel) =>
    steps.length
      ? `<ul class="step-list">${steps
          .map(
            (step) =>
              `<li>${esc(step.label)}${step.detail ? ` <span class="muted">— ${esc(step.detail)}</span>` : ''}</li>`,
          )
          .join('')}</ul>`
      : `<p class="muted">${emptyLabel}</p>`;

  return shell({
    title: 'Build result',
    user,
    body: `
${nav(guild.id, 'builder')}
<h1>${badRows.length ? `Built ${esc(plan.name)}, with problems` : `${esc(plan.name)} is ready`}</h1>
<p class="sub">${okRows.length} step${okRows.length === 1 ? '' : 's'} completed${result.wired.length ? `, and ${esc(result.wired.join(', '))} wired up` : ''}.</p>
<div class="card">
  <h2 style="margin-top:0">Wired up</h2>
  <p class="muted" style="margin:0">${result.wired.length ? esc(result.wired.join(' · ')) : 'Nothing needed wiring.'}</p>
</div>
${
  badRows.length
    ? `<section class="form"><h2 style="margin-top:0">Not done</h2>${list(badRows, '')}<p class="muted">Fix the permission or name above and press Build again. It reuses what already exists.</p></section>`
    : ''
}
<section class="form">
  <h2 style="margin-top:0">Everything that happened</h2>
  ${list(okRows, 'No steps ran.')}
</section>
<div class="card">
  <p style="margin:0">Next: <a href="/g/${guild.id}/rules">confirm the rules PRISM read from #rules</a>, and check the <a href="/g/${guild.id}">overview</a>.</p>
</div>`,
  });
}
