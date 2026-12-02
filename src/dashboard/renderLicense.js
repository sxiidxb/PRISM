import { check, esc, field, flashHtml, nav, shell } from './render.js';

const day = (ms) => (ms ? new Date(ms).toISOString().slice(0, 10) : 'lifetime');

export function licensePill(license) {
  if (!license) return '<span class="pill">Unknown</span>';
  if (license.active) return '<span class="pill on">Active</span>';
  if (license.status === 'expired') return '<span class="pill warn">Expired</span>';
  return '<span class="pill">Inactive</span>';
}

export function activationPage({ user, guild, config, license, flash, audit = [], pendingRequest = null }) {
  const statusText = license.active
    ? `Active${license.expiresAt ? ` until ${day(license.expiresAt)}` : ' (lifetime)'}`
    : license.status === 'expired'
      ? `Expired on ${day(license.expiresAt)}`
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
    : '<tr><td colspan="4" class="muted">No activation activity yet.</td></tr>';

  return shell({
    title: 'Activation',
    user,
    body: `
${nav(guild.id, 'activation')}
<h1>Activation</h1>
<p class="sub">${esc(guild.name)} · licence status: <strong>${esc(statusText)}</strong></p>
${flashHtml(flash)}
<div class="banner ${license.active ? 'ok' : 'info'}">
  ${
    license.active
      ? 'This server is activated. Modules and commands are unlocked.'
      : 'This server is not activated. Safety automod keeps running, but commands and feature modules are locked until you activate it.'
  }
</div>
<div class="grid">
  <section class="form">
    <h2>Redeem a licence key</h2>
    <p class="hint">Keys are issued by the PRISM owner. One key activates one server.</p>
    <form method="post" action="/g/${guild.id}/activate">
      <input type="hidden" name="_csrf" value="{{CSRF}}">
      ${field('Licence key', '<input type="text" name="key" placeholder="PRISM-XXXX-XXXX" autocomplete="off" required>')}
      <button class="btn" type="submit">Activate with key</button>
    </form>
  </section>

  <section class="form">
    <h2>Request activation</h2>
    <p class="hint">No key? Send a request and the owner can approve it from the admin panel.</p>
    ${
      pendingRequest
        ? `<div class="banner info">Request #${pendingRequest.id} is pending since ${new Date(
            pendingRequest.createdAt,
          ).toISOString().slice(0, 10)}.</div>`
        : `<form method="post" action="/g/${guild.id}/request">
            <input type="hidden" name="_csrf" value="{{CSRF}}">
            ${field('Note (optional)', '<textarea name="note" maxlength="400" placeholder="Who are you, what is the server for?"></textarea>')}
            <button class="btn secondary" type="submit">Send activation request</button>
          </form>`
    }
  </section>
</div>

<section class="form" style="margin-top:18px">
  <h2>Licence history</h2>
  <p class="hint">Every activation, redemption and admin action for this server.</p>
  <table><thead><tr><th>When (UTC)</th><th>Action</th><th>Actor</th><th>Detail</th></tr></thead><tbody>${rows}</tbody></table>
</section>

<p class="muted" style="margin-top:8px">Need a key? Ask in the support server, or press “I want PRISM” on <a href="https://prismbot.cc.cd">prismbot.cc.cd</a>.</p>`,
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
<p class="sub">Turn whole spectra on or off. Disabled modules ignore their commands and events.</p>
${flashHtml(flash)}
${license.active ? '' : '<div class="banner info">This server is inactive — settings save, but modules stay locked until activation.</div>'}
<form method="post" action="/g/${guild.id}/modules">
  <input type="hidden" name="_csrf" value="{{CSRF}}">
  <section class="form">
    <h2>Spectrums</h2>
    <div class="checks">
      ${check('moduleShield', 'Shield — automod, username shield, join gate, audit logs', on('shield'))}
      ${check('moduleOnboarding', 'Onboarding — welcome, auto-role, verification, role panels', on('onboarding'))}
      ${check('modulePulse', 'Pulse — XP, levels, /rank, /leaderboard', on('pulse'))}
      ${check('moduleDesk', 'Desk — ticket panel and private ticket channels', on('desk'))}
      ${check('moduleSpark', 'Spark — polls, reminders, auto-responders', on('spark'))}
    </div>
    <p class="hint">Stream (Twitch/YouTube alerts) is not available yet.</p>
  </section>
  <div class="actions"><button class="btn" type="submit">Save modules</button></div>
</form>`,
  });
}

export function adminPage({ user, guilds, requests, keys, audit, flash }) {
  const requestRows = requests.length
    ? requests
        .map(
          (request) => `<tr>
        <td>#${request.id}</td>
        <td><code>${esc(request.guildId)}</code></td>
        <td>${esc(request.userTag || request.userId)}</td>
        <td>${esc(request.note || '—')}</td>
        <td>${new Date(request.createdAt).toISOString().slice(0, 10)}</td>
        <td>
          <form method="post" action="/admin/request/${request.id}/approve" style="display:inline">
            <input type="hidden" name="_csrf" value="{{CSRF}}">
            <input type="hidden" name="days" value="30">
            <button class="btn secondary" type="submit">Approve 30d</button>
          </form>
          <form method="post" action="/admin/request/${request.id}/deny" style="display:inline">
            <input type="hidden" name="_csrf" value="{{CSRF}}">
            <button class="btn danger" type="submit">Deny</button>
          </form>
        </td>
      </tr>`,
        )
        .join('')
    : '<tr><td colspan="6" class="muted">No pending requests.</td></tr>';

  const guildRows = guilds
    .map(
      (entry) => `<tr>
      <td><strong>${esc(entry.name)}</strong><br><code>${esc(entry.id)}</code></td>
      <td>${entry.memberCount ?? '—'}</td>
      <td>${licensePill(entry.license)}</td>
      <td>${entry.license?.expiresAt ? day(entry.license.expiresAt) : entry.license?.active ? 'lifetime' : '—'}</td>
      <td class="admin-actions">
        <form method="post" action="/admin/guild/${entry.id}/activate">
          <input type="hidden" name="_csrf" value="{{CSRF}}">
          <input type="number" name="days" value="30" min="0" max="3650" style="width:90px">
          <button class="btn secondary" type="submit">Activate</button>
        </form>
        <form method="post" action="/admin/guild/${entry.id}/extend">
          <input type="hidden" name="_csrf" value="{{CSRF}}">
          <input type="number" name="days" value="30" min="1" max="3650" style="width:90px">
          <button class="btn secondary" type="submit">Extend</button>
        </form>
        <form method="post" action="/admin/guild/${entry.id}/deactivate">
          <input type="hidden" name="_csrf" value="{{CSRF}}">
          <button class="btn danger" type="submit">Deactivate</button>
        </form>
        <form method="post" action="/admin/guild/${entry.id}/leave">
          <input type="hidden" name="_csrf" value="{{CSRF}}">
          <button class="btn danger" type="submit">Force leave</button>
        </form>
      </td>
    </tr>`,
    )
    .join('');

  const keyRows = keys.length
    ? keys
        .map(
          (entry) => `<tr>
        <td><code>${esc(entry.key)}</code></td>
        <td>${entry.days}d</td>
        <td>${new Date(entry.createdAt).toISOString().slice(0, 10)}</td>
        <td>${entry.redeemedAt ? `${esc(entry.redeemedGuildId)} · ${day(entry.redeemedAt)}` : 'unused'}</td>
      </tr>`,
        )
        .join('')
    : '<tr><td colspan="4" class="muted">No keys yet.</td></tr>';

  const auditRows = audit.length
    ? audit
        .map(
          (entry) => `<tr>
        <td>${new Date(entry.at).toISOString().replace('T', ' ').slice(0, 16)}</td>
        <td>${esc(entry.action)}</td>
        <td>${esc(entry.actorTag || entry.actorId || 'system')}</td>
        <td>${esc(entry.guildId || '—')}</td>
        <td>${esc(entry.detail ?? '')}</td>
      </tr>`,
        )
        .join('')
    : '<tr><td colspan="5" class="muted">No audit entries.</td></tr>';

  return shell({
    title: 'Owner admin',
    user,
    body: `
<h1>Owner admin</h1>
<p class="sub">Every server PRISM is in, licence state and activation requests.</p>
${flashHtml(flash)}
<div class="grid" style="margin-bottom:18px">
  <div class="card"><h3>Servers</h3><div class="big">${guilds.length}</div></div>
  <div class="card"><h3>Active</h3><div class="big">${guilds.filter((entry) => entry.license?.active).length}</div></div>
  <div class="card"><h3>Pending requests</h3><div class="big">${requests.length}</div></div>
  <div class="card"><h3>Unused keys</h3><div class="big">${keys.filter((entry) => !entry.redeemedAt).length}</div></div>
</div>

<section class="form">
  <h2>Activation requests</h2>
  <table><thead><tr><th>#</th><th>Server</th><th>Requested by</th><th>Note</th><th>Date</th><th></th></tr></thead><tbody>${requestRows}</tbody></table>
</section>

<section class="form">
  <h2>Servers</h2>
  <table><thead><tr><th>Server</th><th>Members</th><th>Licence</th><th>Expires</th><th>Actions</th></tr></thead><tbody>${guildRows}</tbody></table>
</section>

<section class="form">
  <h2>Licence keys</h2>
  <form method="post" action="/admin/key" class="actions" style="margin-bottom:14px">
    <input type="hidden" name="_csrf" value="{{CSRF}}">
    <input type="number" name="days" value="30" min="1" max="3650" style="width:110px">
    <button class="btn secondary" type="submit">Generate key</button>
  </form>
  <table><thead><tr><th>Key</th><th>Days</th><th>Created</th><th>Redeemed</th></tr></thead><tbody>${keyRows}</tbody></table>
</section>

<section class="form">
  <h2>Audit log</h2>
  <table><thead><tr><th>When (UTC)</th><th>Action</th><th>Actor</th><th>Server</th><th>Detail</th></tr></thead><tbody>${auditRows}</tbody></table>
</section>`,
  });
}
