/**
 * The owner panel: where a server gets switched on.
 *
 * Two ways in are offered because both are needed in practice:
 *
 *   - pick from the list of servers the bot is already in
 *   - type an id or a name, for a server the bot has not cached, or when the list
 *     is long and finding one row is slower than typing four characters
 *
 * The id path is resolved against Discord when it is not cached, so activating a
 * server the bot is not in still works. That is not useless: it pre-approves a
 * server before it is invited, so the invite lands on an active server.
 */
import { REST, Routes } from 'discord.js';
import { env } from '../config.js';
import { activateGuild, deactivateGuild, extendGuild, licenseState } from '../licensing.js';
import { check, esc, field, flashHtml, nav, shell } from './render.js';

const day = (ms) => (ms ? new Date(ms).toISOString().slice(0, 10) : 'lifetime');

export function licensePill(license) {
  if (!license) return '<span class="pill">Unknown</span>';
  if (license.active) return '<span class="pill on">Active</span>';
  if (license.status === 'expired') return '<span class="pill warn">Expired</span>';
  return '<span class="pill">Inactive</span>';
}

/**
 * Work out which server the owner meant.
 *
 * A snowflake is unambiguous and is looked up first. A name is matched against the
 * servers the bot is in, and only an exact (case-insensitive) match is accepted:
 * guessing between two similar names is how the wrong community gets switched on.
 *
 * @returns {Promise<{id: string|null, name: string|null, source: string, error?: string, candidates?: Array}>}
 */
export async function resolveGuildTarget({ query, client }) {
  const text = String(query ?? '').trim();
  if (!text) return { id: null, name: null, source: 'empty', error: 'Type a server id or name.' };

  // ---- an id: trust it, but confirm what it is when the bot knows
  if (/^\d{17,20}$/.test(text)) {
    const cached = client?.guilds?.cache?.get(text) ?? null;
    if (cached) return { id: text, name: cached.name, source: 'id' };

    // Not in the cache. Ask Discord, so the owner is not told to "invite first",
    // and so a pre-approval can name the server it is for.
    const fromDiscord = await fetchGuildSummary(client, text);
    if (fromDiscord) return { id: text, name: fromDiscord.name, source: 'id' };
    return {
      id: text,
      name: null,
      source: 'id',
      note: 'The bot is not in this server yet, so it was activated in advance.',
    };
  }

  // ---- a name: exact match only
  const needle = text.toLowerCase();
  const guilds = [...(client?.guilds?.cache?.values() ?? [])];

  const exact = guilds.filter((guild) => guild.name.toLowerCase() === needle);
  if (exact.length === 1) return { id: exact[0].id, name: exact[0].name, source: 'name' };

  const partial = guilds.filter((guild) => guild.name.toLowerCase().includes(needle));
  if (partial.length === 1) return { id: partial[0].id, name: partial[0].name, source: 'name' };

  if (partial.length > 1) {
    return {
      id: null,
      name: null,
      source: 'name',
      error: `${partial.length} servers match "${text}". Use the server id, or the full name.`,
      candidates: partial.slice(0, 8).map((guild) => ({ id: guild.id, name: guild.name })),
    };
  }

  return {
    id: null,
    name: null,
    source: 'name',
    error: `No server the bot is in is called "${text}". Paste the server id instead, or invite PRISM first.`,
  };
}

/**
 * Ask Discord for one guild's name and member count.
 *
 * Used when the bot is not in the server, so `client.guilds.cache` cannot answer.
 * A failure is not fatal: the id is still valid.
 */
async function fetchGuildSummary(client, guildId) {
  const token = client?.token;
  if (!token) return null;
  try {
    const rest = new REST({ version: '10' }).setToken(token);
    const data = await rest.get(Routes.guild(guildId));
    return { id: data.id, name: data.name, memberCount: data.approximate_member_count ?? null };
  } catch {
    return null;
  }
}

/** Every server the bot is in, newest member count first, ready for the table. */
export function adminGuildRows(client, store) {
  const inServer = [...client.guilds.cache.values()].map((guild) => ({
    id: guild.id,
    name: guild.name,
    memberCount: guild.memberCount,
    license: licenseState(store.getGuild(guild.id)),
    inServer: true,
  }));

  // A server can be switched on before it is invited, so an activation is not
  // lost when the invite has not happened yet. Those rows have no name from
  // Discord, so they are labelled by id and marked as waiting for the bot.
  const known = new Set(inServer.map((entry) => entry.id));
  const preApproved = (store.allGuildIds?.() ?? [])
    .filter((guildId) => !known.has(guildId) && /^\d{17,20}$/.test(guildId))
    .map((guildId) => ({
      id: guildId,
      name: null,
      memberCount: null,
      license: licenseState(store.getGuild(guildId)),
      inServer: false,
    }));

  return [...inServer, ...preApproved].sort((a, b) => (b.memberCount ?? -1) - (a.memberCount ?? -1));
}

/**
 * The page.
 *
 * `target` is the result of resolveGuildTarget when the owner submitted the form,
 * so a successful lookup can show a confirmation with the real name before any
 * change is made, rather than a bare id.
 */
export function adminPage({ user, guilds, requests, audit, flash, target, isOwnerView = true, stats = {}, offline = null, tunnel = null }) {
  const requestRows = requests.length
    ? requests
        .map(
          (request) => `<tr>
        <td>#${request.id}</td>
        <td><code>${esc(request.guildId)}</code>${request.guildName ? `<br><span class="muted">${esc(request.guildName)}</span>` : ''}</td>
        <td>${esc(request.userTag || request.userId)}</td>
        <td>${esc(request.note || '—')}</td>
        <td>${new Date(request.createdAt).toISOString().slice(0, 10)}</td>
        <td class="admin-actions">
          <form method="post" action="/admin/request/${request.id}/approve">
            <input type="hidden" name="_csrf" value="{{CSRF}}">
            <input type="number" name="days" value="30" min="0" max="3650" aria-label="Days to activate">
            <button class="btn secondary" type="submit">Approve</button>
          </form>
          <form method="post" action="/admin/request/${request.id}/deny">
            <input type="hidden" name="_csrf" value="{{CSRF}}">
            <button class="btn danger" type="submit">Deny</button>
          </form>
        </td>
      </tr>`,
        )
        .join('')
    : '<tr><td colspan="6" class="muted">No pending requests.</td></tr>';

  const guildRows = guilds.length
    ? guilds
        .map(
          (entry) => `<tr>
      <td>${
        entry.name
          ? `<strong>${esc(entry.name)}</strong><br><code>${esc(entry.id)}</code>`
          : `<strong class="muted">Not invited yet</strong><br><code>${esc(entry.id)}</code>`
      }</td>
      <td>${entry.memberCount ?? '—'}</td>
      <td>${licensePill(entry.license)}</td>
      <td class="nowrap">${entry.license?.expiresAt ? day(entry.license.expiresAt) : entry.license?.active ? 'no end date' : '—'}</td>
      <td class="admin-actions">
        <form method="post" action="/admin/guild/${entry.id}/activate">
          <input type="hidden" name="_csrf" value="{{CSRF}}">
          <input type="number" name="days" value="30" min="0" max="3650" aria-label="Days to activate">
          <button class="btn secondary" type="submit">Activate</button>
        </form>
        <form method="post" action="/admin/guild/${entry.id}/extend">
          <input type="hidden" name="_csrf" value="{{CSRF}}">
          <input type="number" name="days" value="30" min="1" max="3650" aria-label="Days to extend">
          <button class="btn secondary" type="submit">Extend</button>
        </form>
        <form method="post" action="/admin/guild/${entry.id}/deactivate">
          <input type="hidden" name="_csrf" value="{{CSRF}}">
          <button class="btn danger" type="submit">Deactivate</button>
        </form>
        ${
          entry.inServer
            ? `<form method="post" action="/admin/guild/${entry.id}/leave">
          <input type="hidden" name="_csrf" value="{{CSRF}}">
          <button class="btn danger" type="submit">Remove from server</button>
        </form>`
            : ''
        }
      </td>
    </tr>`,
        )
        .join('')
    : '<tr><td colspan="5" class="muted">PRISM is not in any server yet.</td></tr>';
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
    : '<tr><td colspan="5" class="muted">No entries.</td></tr>';

  // A lookup that found a server is shown before anything is changed, so the
  // owner can see the real name next to the id they typed.
  const targetBanner = !target
    ? ''
    : target.error
      ? `<div class="banner bad">
          ${esc(target.error)}
          ${
            target.candidates?.length
              ? `<ul>${target.candidates
                  .map(
                    (entry) =>
                      `<li><a href="/admin?q=${encodeURIComponent(entry.id)}">${esc(entry.name)}</a> <code>${esc(entry.id)}</code></li>`,
                  )
                  .join('')}</ul>`
              : ''
          }
        </div>`
      : `<div class="banner ${target.activated ? 'ok' : 'info'}">
          ${
            target.activated
              ? `<strong>Activated.</strong> ${esc(target.name ?? target.id)} is switched on${target.days ? ` for ${target.days} days` : ' with no end date'}.`
              : `<strong>Found:</strong> ${esc(target.name ?? '(name unknown)')} <code>${esc(target.id)}</code>
                ${target.note ? `<br><span class="muted">${esc(target.note)}</span>` : ''}`
          }
          <form method="post" action="/admin/guild/${esc(target.id)}/activate" style="margin-top:10px">
            <input type="hidden" name="_csrf" value="{{CSRF}}">
            <label class="inline">Days
              <input type="number" name="days" value="30" min="0" max="3650">
            </label>
            <button class="btn" type="submit">${target.activated ? 'Change length' : 'Activate this server'}</button>
            <a class="btn secondary" href="/admin">Cancel</a>
          </form>
        </div>`;

  return shell({
    title: 'Owner panel',
    user,
    body: `
<h1>Owner panel</h1>
<p class="sub">Switch a server on, look at what is running, and see who asked.</p>
${flashHtml(flash)}
${
  offline
    ? `<div class="banner bad"><strong>PRISM is not connected to Discord.</strong> ${esc(offline)}<br>
       Activation still works and is saved now. Name lookup only sees servers the bot has cached, so use the server id for anything else.</div>`
    : ''
}
${
  tunnel
    ? `<div class="banner ${tunnel.oauth?.stable ? 'ok' : 'warn'}">
         <strong>Published${tunnel.mode === 'named' ? '' : ' through a quick tunnel'}.</strong>
         <a href="${esc(tunnel.url)}/dashboard.html" target="_blank" rel="noopener noreferrer">${esc(tunnel.url)}</a>
         <br>${esc(tunnel.oauth?.note ?? '')}
         ${tunnel.oauth?.redirect ? `<br><span class="muted">OAuth redirect:</span> <code>${esc(tunnel.oauth.redirect)}</code>` : ''}
       </div>`
    : ''
}
<div class="grid" style="margin-bottom:18px">
  <div class="card"><h3>Servers</h3><div class="big">${guilds.length}</div></div>
  <div class="card"><h3>Active</h3><div class="big">${guilds.filter((entry) => entry.license?.active).length}</div></div>
  <div class="card"><h3>Requests</h3><div class="big">${requests.length}</div></div>
  <div class="card"><h3>Uptime</h3><div class="big" style="font-size:22px">${esc(stats.uptime ?? '—')}</div></div>
</div>

<section class="form">
  <h2>Activate a server</h2>
  <p class="hint">Type the server id, or its name exactly. An id always works, even before PRISM is invited there; a name only matches a server PRISM is already in.</p>
  <form method="get" action="/admin">
    ${field(
      'Server id or name',
      '<input type="text" name="q" required autofocus placeholder="1420000000000000001 or Quiet Corner">',
      'An id always works. A name only matches a server PRISM is already in.',
    )}
    <div class="actions"><button class="btn" type="submit">Find server</button></div>
  </form>
  ${targetBanner}
</section>

<section class="form">
  <h2>Activation requests</h2>
  <p class="hint">Approving a request switches the server on immediately.</p>
  <div class="scroll"><table><thead><tr><th>#</th><th>Server</th><th>Asked by</th><th>Note</th><th>Date</th><th></th></tr></thead><tbody>${requestRows}</tbody></table></div>
</section>

<section class="form">
  <h2>Servers</h2>
  <p class="hint">0 days means it never runs out. Extend adds to the current end date.</p>
  <div class="scroll"><table><thead><tr><th>Server</th><th>Members</th><th>Status</th><th>Ends</th><th>Actions</th></tr></thead><tbody>${guildRows}</tbody></table></div>
</section>

<section class="form">
  <h2>Audit log</h2>
  <div class="scroll"><table><thead><tr><th>When (UTC)</th><th>Action</th><th>By</th><th>Server</th><th>Detail</th></tr></thead><tbody>${auditRows}</tbody></table></div>
</section>`,
  });
}
