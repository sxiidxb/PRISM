/**
 * The page a banned person opens from their DM.
 *
 * This is the only dashboard page that is deliberately reachable without a
 * session, because the person is banned: they cannot be in the server, and
 * asking them to sign in with Discord first would be a wall in front of the one
 * action the page exists for.
 *
 * The token in the URL is the credential. It names one case on one server, so it
 * reveals nothing about the rest of the server and cannot be edited into another
 * case. Everything shown here is what that person was already told in the DM.
 */
import { esc, shell } from './render.js';

/** The form: the reason, and a box to say why it was wrong. */
export function appealPage({ appeal, caseEntry, guildName, alreadyResolved = null, error = null, flash = null }) {
  const decisionCopy =
    alreadyResolved === 'approved'
      ? ['Your appeal was accepted.', 'The ban has been lifted. Ask the staff for an invite if you need one.']
      : alreadyResolved === 'denied'
        ? ['Your appeal was reviewed.', 'The staff decided the ban should stay.']
        : null;

  const body = decisionCopy
    ? `<div class="hero">
  <div class="brand"><span class="ring">P</span> PRISM</div>
  <h1>${esc(decisionCopy[0])}</h1>
  <p class="tag">${esc(decisionCopy[1])}</p>
</div>`
    : `<div class="hero">
  <div class="brand"><span class="ring">P</span> PRISM</div>
  <h1>Appeal a ban from ${esc(guildName)}</h1>
  <p class="tag">Case #${esc(caseEntry.id)} · ${esc(caseEntry.label ?? 'Server rules')}</p>
  ${error ? `<div class="banner bad">${esc(error)}</div>` : ''}
  ${flash ? `<div class="banner ok">${esc(flash)}</div>` : ''}
  <form method="post" action="/appeal/${esc(appeal.token)}">
    <label class="field">
      <span>Why should the staff look again?</span>
      <textarea name="message" rows="6" maxlength="1500" required
        placeholder="Explain what happened. Be specific and polite; this is read by the people who banned you."></textarea>
    </label>
    <button class="btn" type="submit">Send the appeal</button>
  </form>
  <p class="muted" style="margin-top:18px;font-size:13px">
    One appeal per case. A person reads every one.
  </p>
</div>`;

  return shell({
    title: decisionCopy ? 'Appeal' : `Appeal a ban from ${guildName}`,
    user: null,
    body,
  });
}

/** Shown when the token is unknown, expired, or for a server that has gone. */
export function appealGonePage(reason) {
  return shell({
    title: 'Appeal',
    user: null,
    body: `<div class="hero">
  <div class="brand"><span class="ring">P</span> PRISM</div>
  <h1>This appeal link is not usable</h1>
  <p class="tag">${esc(reason)}</p>
</div>`,
  });
}
