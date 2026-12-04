import { env } from '../config.js';
import { check, esc, field, flashHtml, nav, shell } from './render.js';

// The support link is optional: a copy of the code has no support server of its
// own, and a dead link is worse than no link.
const supportLink = (text) =>
  env.supportServerUrl
    ? `<a href="${esc(env.supportServerUrl)}" rel="noopener noreferrer" target="_blank">${text}</a>`
    : text;

const day = (ms) => (ms ? new Date(ms).toISOString().slice(0, 10) : 'lifetime');

export function licensePill(license) {
  if (!license) return '<span class="pill">Unknown</span>';
  if (license.active) return '<span class="pill on">Active</span>';
  if (license.status === 'expired') return '<span class="pill warn">Expired</span>';
  return '<span class="pill">Inactive</span>';
}

/**
 * Shown instead of a feature page while a server is switched off. It explains
 * the state, says who can change it, and offers the one action a manager has:
 * ask the owner.
 */
export function lockedPage({ user, guild, license, pendingRequest, isOwnerView }) {
  const expired = license.status === 'expired';

  return shell({
    title: 'Not activated',
    user,
    body: `
${nav(guild.id, 'activation', { locked: !isOwnerView })}
<h1>${esc(guild.name)} is switched off</h1>
<p class="sub">${expired ? 'The activation for this server has run out.' : 'The PRISM owner has not activated this server yet.'}</p>
<div class="banner info">
  <strong>What this means.</strong> PRISM is in your server, but it is holding back every feature
  until the owner switches this server on. Nothing you change here would take effect.
</div>
${
  isOwnerView
    ? `<div class="banner ok"><strong>You are the owner.</strong> Open the <a href="/admin">owner panel</a> to activate this server.</div>`
    : pendingRequest
      ? `<div class="banner ok"><strong>Request sent.</strong> Request #${pendingRequest.id} is waiting for the owner. You do not need to send another one.</div>`
      : `<section class="form">
          <h2>Ask the owner to activate it</h2>
          <p class="hint">Send one request. The owner reviews it and switches the server on from their panel.</p>
          <form method="post" action="/g/${guild.id}/request">
            <input type="hidden" name="_csrf" value="{{CSRF}}">
            ${field('Note (optional)', '<textarea name="note" maxlength="400" placeholder="Who you are, and what the server is for."></textarea>')}
            <button class="btn" type="submit">Request activation</button>
          </form>
        </section>`
}
<p class="muted">${env.supportServerUrl ? `Support is in the ${supportLink('support server')}.` : 'Support is handled by whoever runs this copy of the bot.'}</p>`,
  });
}

export function activationPage({ user, guild, config, license, flash, audit = [], pendingRequest = null, isOwnerView = false }) {
  const statusText = license.active
    ? `Active${license.expiresAt ? ` until ${day(license.expiresAt)}` : ' (no end date)'}`
    : license.status === 'expired'
      ? `Ran out on ${day(license.expiresAt)}`
      : 'Not activated';

  const rows = audit.length
    ? audit
        .map(
          (entry) => `<tr>
        <td>${new Date(entry.at).toISOString().replace('T', ' ').slice(0, 16)}</td>
        <td>${esc(entry.action)}</td>
        <td>${esc(entry.actorTag || entry.actorId || 'system')}</td>
        <td>${esc(entry.detail ?? '')}</td>
      </tr>`,
        )
        .join('')
    : '<tr><td colspan="4" class="muted">No activity yet.</td></tr>';

  return shell({
    title: 'Activation',
    user,
    body: `
${nav(guild.id, 'activation', { locked: !license.active && !isOwnerView })}
<h1>Activation</h1>
<p class="sub">${esc(guild.name)} · status: <strong>${esc(statusText)}</strong></p>
${flashHtml(flash)}
<div class="banner ${license.active ? 'ok' : 'info'}">
  ${
    license.active
      ? 'This server is active. Commands and modules are unlocked.'
      : 'This server is waiting for the owner. PRISM will not run commands or modules here until it is switched on.'
  }
</div>
${
  license.active
    ? ''
    : pendingRequest
      ? `<div class="banner ok">Request #${pendingRequest.id} is waiting for the owner, sent ${new Date(
          pendingRequest.createdAt,
        ).toISOString().slice(0, 10)}. You do not need to send another one.</div>`
      : `<section class="form">
          <h2>Ask the owner to activate</h2>
          <p class="hint">Activation is controlled by the PRISM owner. Send a request and they will review it.</p>
          <form method="post" action="/g/${guild.id}/request">
            <input type="hidden" name="_csrf" value="{{CSRF}}">
            ${field('Note (optional)', '<textarea name="note" maxlength="400" placeholder="Who you are, and what the server is for."></textarea>')}
            <button class="btn" type="submit">Request activation</button>
          </form>
        </section>`
}

<section class="form" style="margin-top:18px">
  <h2>History</h2>
  <p class="hint">Every activation, deactivation and request for this server.</p>
  <div class="scroll"><table><thead><tr><th>When (UTC)</th><th>Action</th><th>By</th><th>Detail</th></tr></thead><tbody>${rows}</tbody></table></div>
</section>

<p class="muted" style="margin-top:8px">${env.supportServerUrl ? `Questions go to the ${supportLink('support server')}.` : 'Questions go to whoever runs this copy of the bot.'}</p>`,
  });
}

export function modulesPage({ user, guild, config, flash, license }) {
  const on = (name) => config.modules?.[name] !== false;
  return shell({
    title: 'Modules',
    user,
    body: `
${nav(guild.id, 'modules')}
<h1>Modules</h1>
<p class="sub">Turn whole areas on or off. A module that is off ignores its commands and events.</p>
${flashHtml(flash)}
<form method="post" action="/g/${guild.id}/modules">
  <input type="hidden" name="_csrf" value="{{CSRF}}">
  <section class="form">
    <h2>Modules</h2>
    <div class="checks">
      ${check('moduleShield', 'Shield — message scanning, username checks, join gate, audit logs', on('shield'))}
      ${check('moduleOnboarding', 'Onboarding — welcome, auto-role, verification, role panels', on('onboarding'))}
      ${check('modulePulse', 'Pulse — activity points, /rank and /leaderboard', on('pulse'))}
      ${check('moduleDesk', 'Desk — ticket panel and private ticket channels', on('desk'))}
      ${check('moduleSpark', 'Spark - polls, reminders and auto-responders', on('spark'))}
      ${check('moduleModmail', 'ModMail - private staff inbox in DMs', on('modmail'))}
    </div>
    <p class="hint">Stream alerts are not available yet.</p>
  </section>
  <div class="actions"><button class="btn" type="submit">Save modules</button></div>
</form>`,
  });
}
