#!/usr/bin/env node
/**
 * Bring PRISM online from one pasted token.
 *
 * Why a local page rather than a terminal prompt: a bot token is a password. Typing
 * it into a chat, a screenshot or a shell history is how tokens leak, and this
 * project has already had one secret handled carelessly. A token pasted into a page
 * that is served only on 127.0.0.1, never logged, and never written anywhere except
 * `.env` is the smallest exposure available.
 *
 * What it does, in order:
 *
 *   1. Checks the token's shape locally, before sending it anywhere.
 *   2. Asks Discord who the token belongs to. That proves it works and returns the
 *      application id, which is the value that otherwise causes "commands never
 *      appear" when it disagrees with the token.
 *   3. Reports whether the two privileged intents are on, because without them the
 *      scanner reads nothing and the failure is silent.
 *   4. Writes `.env`, keeping every existing line and comment.
 *   5. Offers to start the bot, using the same `node src/index.js` as `npm start`.
 *
 * Usage:
 *   node scripts/setup.mjs            open the page and wait
 *   node scripts/setup.mjs --check    report the current .env and exit
 *
 * Nothing here prints a token. The page is bound to loopback only.
 */
import { createServer } from 'node:http';
import crypto from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  fetchApplication,
  intentState,
  maskToken,
  tokenProblem,
  secretProblem,
  verifyClientSecret,
  upsertEnv,
  setupEnvValues,
  ownerFromApplication,
} from '../src/services/setup.js';
import { buildInvite } from '../src/permissions.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// `PRISM_ENV_FILE` exists so a test can point this at a temporary file. Writing a
// real `.env` during a test would replace the operator's own token, which is a
// destructive surprise from running `npm test`.
const ENV_PATH = process.env.PRISM_ENV_FILE
  ? path.resolve(process.env.PRISM_ENV_FILE)
  : path.join(ROOT, '.env');
const PORT = Number(process.env.SETUP_PORT || 3456);

const log = (...parts) => console.log('[setup]', ...parts);

/** The `.env` as it is now, or '' when there is none yet. */
function readEnv() {
  try {
    return readFileSync(ENV_PATH, 'utf8');
  } catch {
    return '';
  }
}

/** Read one key out of a `.env` text without importing the app's config. */
function envValue(text, key) {
  const match = new RegExp(`^${key}\\s*=\\s*(.*)$`, 'm').exec(text);
  return match ? match[1].trim().replace(/^["']|["']$/g, '') : '';
}

/**
 * The OAuth redirect the dashboard expects.
 *
 * Taken from `.env` rather than assumed, because a published dashboard and a local
 * one need different values and only the person running it knows which they have.
 * `DASHBOARD_BASE_URL` is the canonical setting; without it the default local
 * address is what the dashboard would send anyway.
 */
function dashboardRedirect() {
  const text = readEnv();
  const base = envValue(text, 'DASHBOARD_BASE_URL') || `http://127.0.0.1:${envValue(text, 'DASHBOARD_PORT') || 3000}`;
  return `${base.replace(/\/+$/, '')}/callback`;
}

// ------------------------------------------------------------------ --check

if (process.argv.includes('--check')) {
  const text = readEnv();
  const token = envValue(text, 'DISCORD_TOKEN');
  const clientId = envValue(text, 'CLIENT_ID');
  const owner = envValue(text, 'OWNER_DISCORD_ID');
  console.log('');
  console.log(`.env ${existsSync(ENV_PATH) ? 'found' : 'missing'} at ${ENV_PATH}`);
  console.log(`DISCORD_TOKEN   ${token ? maskToken(token) : '(empty)'}`);
  console.log(`CLIENT_ID       ${clientId || '(empty)'}`);
  console.log(`OWNER_DISCORD_ID ${owner || '(empty, nobody can activate a server)'}`);
  console.log(`DISCORD_CLIENT_SECRET ${envValue(text, 'DISCORD_CLIENT_SECRET') ? 'set' : '(empty, sign-in needs it)'}`);
  console.log('');
  if (!token) {
    console.log('Run `node scripts/setup.mjs` and paste a token to bring the bot online.');
    console.log('');
  } else if (owner) {
    // The owner id is the one value that can be syntactically fine and still wrong:
    // a team-owned app lists its team as a synthetic user, and writing that id
    // leaves the real owner locked out of /admin with no error anywhere. Ask Discord
    // which app this token is, and name the mistake if the file has the team id.
    const read = await fetchApplication({ token });
    if (read.ok) {
      const teamId = read.app?.team?.id ? String(read.app.team.id) : null;
      const human = ownerFromApplication(read.app);
      if (teamId && owner === teamId) {
        console.log(
          `PROBLEM: OWNER_DISCORD_ID is the application's TEAM id, which is not a person.\n` +
            `         It should be ${human || '(the human team owner)'}. Until it is fixed, nobody can\n` +
            '         activate a server through /admin. Re-run `node scripts/setup.mjs`.',
        );
        console.log('');
      } else if (human && owner !== human) {
        console.log(`note: Discord says this app's owner is ${human}, but .env says ${owner}.`);
        console.log('');
      }
    }
  }
  process.exitCode = token && clientId ? 0 : 1;
} else {
  await runPage();
}

// --------------------------------------------------------------------- page

async function runPage() {
  let state = {
    app: null,
    intents: null,
    invite: null,
    started: false,
    child: null,
    // Whether a secret is already on disk decides whether step 4 shows as done.
    // Without this a saved secret looks unsaved after a restart.
    secretSaved: Boolean(envValue(readEnv(), 'DISCORD_CLIENT_SECRET')),
  };

  // A page reload must not lose the fact that a token is already saved, or it
  // would ask for it again and look like nothing worked. The identity is re-checked
  // rather than stored in this process, so a restart of the setup script also shows
  // the real state.
  const savedToken = envValue(readEnv(), 'DISCORD_TOKEN');
  if (savedToken && !tokenProblem(savedToken)) {
    const result = await fetchApplication({ token: savedToken });
    if (result.ok) {
      const intents = intentState(result.app.flags);
      state = {
        ...state,
        app: { id: result.app.id, name: result.app.name, guildCount: result.app.approximate_guild_count ?? null },
        intents,
        invite: buildInvite({ clientId: result.app.id }),
      };
      log(`Found a saved token for "${result.app.name}".`);
    } else {
      log(`A token is saved but could not be checked (${result.reason}).`);
    }
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${PORT}`);

    if (req.method === 'GET' && url.pathname === '/') {
      return sendPage(res, { ...state, host: req.headers.host });
    }

    if (req.method === 'GET' && url.pathname === '/healthz') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ ok: true }));
    }

    // Whether Discord will accept the dashboard's redirect. This is checked against
    // the app object rather than assumed, because the failure it prevents is
    // invisible: Discord shows its own error page before the secret is ever used, so
    // a missing redirect reads as a broken secret.
    if (req.method === 'GET' && url.pathname === '/redirect-state') {
      const token = envValue(readEnv(), 'DISCORD_TOKEN');
      const wanted = dashboardRedirect();
      if (!token) return sendJson(res, 400, { ok: false, error: 'No token saved yet.' });

      const result = await fetchApplication({ token });
      if (!result.ok) return sendJson(res, 400, { ok: false, error: result.detail });

      const registered = Array.isArray(result.app.redirect_uris) ? result.app.redirect_uris : [];
      return sendJson(res, 200, {
        ok: true,
        wanted,
        registered,
        matches: registered.includes(wanted),
        // Discord only returns this on some endpoints, so "unknown" is honest when
        // the field is absent rather than claiming a failure.
        known: Array.isArray(result.app.redirect_uris),
      });
    }

    if (req.method === 'POST' && url.pathname === '/save') {
      const body = await readBody(req);
      const token = String(body.token ?? '').trim();
      const clientSecret = String(body.clientSecret ?? '').trim();
      const ownerId = String(body.ownerId ?? '').trim();

      // A token is not always the thing being fixed. Once the bot is online, the
      // remaining problem is dashboard sign-in, which needs only the secret. So the
      // token step is skipped when one is already saved and none was pasted.
      const savedToken = token || envValue(readEnv(), 'DISCORD_TOKEN');
      if (!savedToken) {
        return sendJson(res, 400, { ok: false, error: 'Paste your bot token first.' });
      }

      // Shape first. Sending an obviously wrong value to Discord wastes a round
      // trip and produces a vaguer message than the local check gives.
      if (token) {
        const problem = tokenProblem(token);
        if (problem) return sendJson(res, 400, { ok: false, error: problem });
      }

      const result = await fetchApplication({ token: savedToken });
      if (!result.ok) {
        log(`Token rejected (${result.reason}).`);
        return sendJson(res, 400, { ok: false, error: result.detail });
      }

      // A secret is checked with Discord before it is written. Writing an unchecked
      // secret produces the worst state: the dashboard looks configured and every
      // sign-in fails with "invalid_client" and no explanation.
      let secretSaved = false;
      if (clientSecret) {
        const shape = secretProblem(clientSecret);
        if (shape) return sendJson(res, 400, { ok: false, error: shape });

        const check = await verifyClientSecret({ clientId: result.app.id, clientSecret });
        if (!check.ok) {
          log(`Client secret rejected (${check.reason}).`);
          return sendJson(res, 400, { ok: false, error: check.detail });
        }
        secretSaved = true;
      }

      const values = setupEnvValues({ app: result.app, clientSecret: secretSaved ? clientSecret : '', ownerId });
      // The token is written from the pasted value; the placeholder keeps the
      // builder honest about which key it is filling. When no token was pasted the
      // saved one is already in the file and is left exactly as it is.
      if (token) values.DISCORD_TOKEN = token;

      const next = upsertEnv(readEnv(), values);
      writeFileSync(ENV_PATH, next, { mode: 0o600 });

      const intents = intentState(result.app.flags);
      state = {
        ...state,
        app: {
          id: result.app.id,
          name: result.app.name,
          guildCount: result.app.approximate_guild_count ?? null,
        },
        intents,
        invite: buildInvite({ clientId: result.app.id }),
        secretSaved: secretSaved || Boolean(envValue(readEnv(), 'DISCORD_CLIENT_SECRET')),
      };

      log(`Verified "${result.app.name}" (${result.app.id}).`);
      log(
        `Wrote ${path.basename(ENV_PATH)} with the token, CLIENT_ID and owner` +
          `${secretSaved ? ', and the client secret' : ''}.`,
      );
      if (secretSaved) log('Dashboard sign-in is now configured.');
      log(`Intents: members ${intents.members ? 'on' : 'OFF'}, message content ${intents.messageContent ? 'on' : 'OFF'}.`);

      return sendJson(res, 200, {
        ok: true,
        app: state.app,
        intents,
        invite: state.invite,
        secretSaved: state.secretSaved,
        redirect: `${url.protocol}//${req.headers.host}/callback`,
      });
    }

    if (req.method === 'POST' && url.pathname === '/recheck') {
      // Re-read the token already in `.env` and ask Discord again. The intents are
      // toggled in the Developer Portal, not by this page, so without this the only
      // way to refresh them would be to paste the token a second time — which
      // teaches people to paste tokens more often, the opposite of the goal.
      const token = envValue(readEnv(), 'DISCORD_TOKEN');
      if (!token) return sendJson(res, 400, { ok: false, error: 'No token is saved yet. Paste one above.' });

      const result = await fetchApplication({ token });
      if (!result.ok) return sendJson(res, 400, { ok: false, error: result.detail });

      const intents = intentState(result.app.flags);
      state = {
        ...state,
        app: { id: result.app.id, name: result.app.name, guildCount: result.app.approximate_guild_count ?? null },
        intents,
        invite: buildInvite({ clientId: result.app.id }),
      };
      log(`Re-checked "${result.app.name}": members ${intents.members ? 'on' : 'off'}, message content ${intents.messageContent ? 'on' : 'off'}.`);
      return sendJson(res, 200, {
        ok: true,
        app: state.app,
        intents,
        invite: state.invite,
        redirect: `${url.protocol}//${req.headers.host}/callback`,
      });
    }

    if (req.method === 'POST' && url.pathname === '/start') {
      if (state.child) return sendJson(res, 200, { ok: true, alreadyRunning: true });
      log('Starting the bot with `node src/index.js`.');
      const child = spawn(process.execPath, ['src/index.js'], {
        cwd: ROOT,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: process.env,
      });
      state.child = child;
      state.started = true;

      // Echo the bot's own output. A person watching this page needs to see "Logged
      // in as ..." or the reason it did not happen; hiding it would defeat the point
      // of a guided setup.
      child.stdout.on('data', (chunk) => process.stdout.write(chunk));
      child.stderr.on('data', (chunk) => process.stderr.write(chunk));
      child.on('exit', (code) => {
        log(`The bot process exited with code ${code}.`);
        state.started = false;
        state.child = null;
      });

      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'POST' && url.pathname === '/stop') {
      state.child?.kill();
      state.child = null;
      state.started = false;
      return sendJson(res, 200, { ok: true });
    }

    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not found');
  });

  // Loopback only. This page accepts a password, so it must not be reachable from
  // the network, and it must not be the thing a tunnel publishes.
  await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));

  const address = `http://127.0.0.1:${PORT}`;
  console.log('');
  console.log('  PRISM setup');
  console.log('  -----------');
  console.log(`  Open ${address} in a browser on this computer.`);
  console.log('');
  console.log('  The token you paste is sent only to Discord, to check it, and then to .env.');
  console.log('  It is never printed here and never leaves this machine otherwise.');
  console.log('  Press Ctrl+C when the bot is online.');
  console.log('');

  const stop = () => {
    state.child?.kill();
    server.close();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

// ------------------------------------------------------------------- helpers

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      // A token and a secret are small; anything larger is not this form.
      if (data.length > 64_000) req.destroy();
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(data || '{}'));
      } catch {
        resolve({});
      }
    });
  });
}

function sendJson(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(payload));
}

function sendPage(res, state) {
  const { html, script } = PAGE(state);
  // The page's one script is inline, so its hash has to be in the CSP or the
  // browser silently refuses to run it and the page looks dead. The hash is taken
  // from the exact string served, after the per-request substitutions, or it would
  // not match and the page would do nothing.
  const hash = crypto.createHash('sha256').update(script).digest('base64');
  res.writeHead(200, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    // The page carries no third-party script, and a token must not be readable by
    // anything injected into it.
    'content-security-policy':
      `default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${hash}'; connect-src 'self'; ` +
      "form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
    'referrer-policy': 'no-referrer',
    'x-frame-options': 'DENY',
  });
  res.end(html);
}

/**
 * The page's script, as a constant.
 *
 * The CSP hashes this exact string, so it cannot be built per request without
 * recomputing the hash as well. Placeholders are substituted into a copy for
 * rendering, and the copy is what `SHA` is computed from.
 */
const SCRIPT = `
(function(){
  var $ = function(id){ return document.getElementById(id); };
  var err = $('err');
  function showError(msg){ err.textContent = msg; err.style.display = 'block'; }
  function clearError(){ err.style.display = 'none'; }

  function renderIntents(intents){
    var box = $('intents');
    if (!intents) { box.innerHTML = ''; return; }
    var items = [
      ['Server Members', intents.members, 'needed for the join gate and account-age checks'],
      ['Message Content', intents.messageContent, 'needed to read messages and detect anything']
    ];
    var html = '<ul class="steps">';
    for (var i = 0; i < items.length; i++) {
      var ok = items[i][1];
      html += '<li>' + (ok ? 'on' : 'OFF') + ' — <strong>' + items[i][0] + '</strong> ' +
        (ok ? 'is on.' : '<span style="color:#ffb3b3">is off. ' + items[i][2] + '.</span>') + '</li>';
    }
    html += '</ul>';
    if (!intents.members || !intents.messageContent) {
      html += '<p class="hint">Turn it on: Developer Portal &rarr; Bot &rarr; Privileged Gateway Intents, then press <strong>Check again</strong>.</p>';
    }
    box.innerHTML = html;
  }

  function applyVerified(app, intents, invite){
    $('step1').classList.add('hidden');
    $('done').classList.remove('hidden');
    $('step3').classList.remove('hidden');
    $('step4').classList.remove('hidden');
    $('done').querySelector('h2').textContent = '2. Verified: ' + app.name;
    renderIntents(intents);
    if (invite) $('invite').href = invite;
  }

  $('recheck').addEventListener('click', function(){
    clearError();
    $('recheck').disabled = true;
    fetch('/recheck', { method: 'POST' })
      .then(function(res){ return res.json(); })
      .then(function(body){
        $('recheck').disabled = false;
        if (!body.ok) { showError(body.error || 'Could not re-check.'); return; }
        applyVerified(body.app, body.intents, body.invite);
      })
      .catch(function(e){ $('recheck').disabled = false; showError(String(e)); });
  });

  $('save').addEventListener('click', function(){
    clearError();
    var token = $('token').value.trim();
    if (!token) { showError('Paste a token first.'); return; }
    $('save').disabled = true;
    $('saving').classList.remove('hidden');
    fetch('/save', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: token })
    }).then(function(res){ return res.json().then(function(body){ return { ok: res.ok, body: body }; }); })
      .then(function(r){
        $('save').disabled = false;
        $('saving').classList.add('hidden');
        if (!r.ok || !r.body.ok) { showError(r.body.error || 'That did not work.'); return; }
        // The token is saved; clear it from the page so it is not left in a field.
        $('token').value = '';
        applyVerified(r.body.app, r.body.intents, r.body.invite);
      })
      .catch(function(e){ $('save').disabled = false; $('saving').classList.add('hidden'); showError(String(e)); });
  });

  $('start').addEventListener('click', function(){
    clearError();
    $('start').disabled = true;
    fetch('/start', { method: 'POST' }).then(function(){ $('start').disabled = false; }).catch(function(e){ showError(String(e)); });
    $('logwrap').classList.remove('hidden');
    $('stop').classList.remove('hidden');
    $('out').textContent = 'Starting... watch the terminal window for live output.\\n';
  });

  $('savesecret').addEventListener('click', function(){
    clearError();
    var secret = $('secret').value.trim();
    if (!secret) { showError('Paste the client secret first.'); return; }
    $('savesecret').disabled = true;
    $('savingsecret').classList.remove('hidden');
    fetch('/save', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ clientSecret: secret })
    }).then(function(res){ return res.json().then(function(body){ return { ok: res.ok, body: body }; }); })
      .then(function(r){
        $('savesecret').disabled = false;
        $('savingsecret').classList.add('hidden');
        if (!r.ok || !r.body.ok) { showError(r.body.error || 'That did not work.'); return; }
        // Clear the field: the value now lives in .env and nowhere else.
        $('secret').value = '';
        if (r.body.secretSaved) $('secretdone').classList.remove('hidden');
      })
      .catch(function(e){ $('savesecret').disabled = false; $('savingsecret').classList.add('hidden'); showError(String(e)); });
  });

  $('stop').addEventListener('click', function(){
    fetch('/stop', { method: 'POST' }).then(function(){
      $('stop').classList.add('hidden');
      $('out').textContent += '\\n(stopped)';
    });
  });

  renderIntents(__INTENTS__);
  if (__INVITE__) $('invite').href = __INVITE__;
  var showToken = $('showtoken');
  if (showToken) showToken.addEventListener('click', function(){ $('step1').classList.remove('hidden'); $('token').focus(); });

  // Tell the person whether Discord already accepts the dashboard's redirect. The
  // API cannot set it, so the only useful thing this can do is say clearly that it
  // is missing, and where to add it.
  function checkRedirect(){
    var box = $('redirectstate');
    if (!box || !__HAS_APP__) return;
    fetch('/redirect-state').then(function(res){ return res.json(); }).then(function(body){
      if (!body.ok) { box.textContent = ''; return; }
      if (!body.known) {
        box.innerHTML = 'Could not read the registered redirects. Check the OAuth2 page yourself.';
        return;
      }
      if (body.matches) {
        box.innerHTML = '<span style="color:#2fe06b">&#10003; This redirect is registered.</span>';
      } else {
        box.innerHTML =
          '<span style="color:#ffb3b3">&#10007; This redirect is NOT registered yet.</span> ' +
          'Sign-in will fail with "invalid redirect_uri" until you add it. ' +
          'Developer Portal &rarr; OAuth2 &rarr; Redirects &rarr; Add Redirect, paste the address above, Save. ' +
          'There is no API for this field, so it has to be done in the portal.';
      }
    }).catch(function(){ box.textContent = ''; });
  }
  checkRedirect();
})();
`;
function PAGE(state) {
  const appName = state.app ? state.app.name.replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' })[c]) : '';
  // The address Discord must send the browser back to. It is the DASHBOARD's
  // address, not this page's: setup listens on a different port, and using it here
  // would send every sign-in to a page that does not handle callbacks.
  const redirectHere = dashboardRedirect();
  const script = SCRIPT.replaceAll('__INTENTS__', JSON.stringify(state.intents))
    .replaceAll('__INVITE__', state.app && state.invite ? JSON.stringify(state.invite) : 'null')
    .replaceAll('__HAS_APP__', state.app ? 'true' : 'false');
  const html = `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>PRISM setup</title>
<style>
  :root{--bg:#141010;--card:#211a18;--line:#3b302d;--text:#f2ece9;--muted:#a89b96;--green:#2fe06b;--red:#ff6b6b;--amber:#ffc857}
  *{box-sizing:border-box}
  body{margin:0;min-height:100vh;background:radial-gradient(1100px 520px at 82% -12%,#33201a,transparent),var(--bg);color:var(--text);font:15px/1.55 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;padding:40px 20px}
  main{max-width:720px;margin:0 auto}
  h1{font-size:26px;margin:0 0 4px}
  .brand{display:flex;align-items:center;gap:12px;margin-bottom:6px}
  .ring{width:38px;height:38px;border-radius:50%;display:grid;place-items:center;background:linear-gradient(145deg,#2fe06b,#1c7a3f);color:#06130a;font-weight:900}
  .sub{color:var(--muted);margin:0 0 26px}
  .card{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:22px;margin-bottom:16px}
  .card h2{margin:0 0 4px;font-size:16px}
  .card p.hint{color:var(--muted);font-size:13px;margin:0 0 16px}
  label{display:block;margin:0 0 14px}
  label span{display:block;font-size:13px;color:var(--muted);margin-bottom:6px}
  input{width:100%;background:#171210;border:1px solid var(--line);color:var(--text);border-radius:10px;padding:11px 13px;font:inherit}
  input:focus{outline:2px solid var(--green);outline-offset:1px}
  .btn{display:inline-block;border:0;border-radius:999px;padding:12px 24px;font-weight:700;font-size:14px;cursor:pointer;background:var(--green);color:#06130a}
  .btn:disabled{opacity:.5;cursor:default}
  .btn.secondary{background:transparent;color:var(--text);border:1px solid var(--line)}
  .btn.danger{background:#3a1d1d;color:#ffb3b3;border:1px solid #5b2a2a}
  .banner{border-radius:12px;padding:12px 16px;margin:0 0 16px;font-size:14px;border:1px solid;display:none}
  .banner.err{background:#2b1616;border-color:#5b2a2a;color:#ffc4c4}
  .banner.ok{background:#12251a;border-color:#1c4a2c;color:#bdf0cd}
  .banner.warn{background:#2a2210;border-color:#5c4a1f;color:#f4e2b4}
  code{background:#171210;border:1px solid var(--line);border-radius:6px;padding:1px 6px;font-size:13px;word-break:break-all}
  .steps{margin:0;padding-left:20px;font-size:14px;line-height:1.8}
  .steps li{margin-bottom:4px}
  .row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}
  .muted{color:var(--muted)}
  .hidden{display:none}
  a{color:var(--green)}
</style>
</head><body><main>
  <div class="brand"><span class="ring">P</span><h1>PRISM setup</h1></div>
  <p class="sub">One token in, everything else worked out. This page only exists on this computer.</p>

  <div id="err" class="banner err"></div>

  <div id="step1" class="card ${state.app ? 'hidden' : ''}">
    <h2>1. Paste your bot token</h2>
    <p class="hint">
      In the Discord Developer Portal: your app &rarr; <strong>Bot</strong> &rarr; <strong>Reset Token</strong> &rarr; Copy.
      Paste it below. It goes only to Discord, to check it, and then into <code>.env</code>.
    </p>
    <label><span>Bot token</span>
      <input id="token" type="password" placeholder="MTA…" autocomplete="off" spellcheck="false">
    </label>
    <p class="hint" style="margin-top:-6px">
      Not the client secret. A token has three dot-separated parts; the secret has none.
    </p>
    <div class="row">
      <button id="save" class="btn">Check and save</button>
      <span id="saving" class="muted hidden">Talking to Discord…</span>
    </div>
  </div>

  <div id="done" class="card ${state.app ? '' : 'hidden'}">
    <h2>2. ${appName ? `Verified: ${appName}` : 'Verified'}</h2>
    <div id="intents"></div>
    <div class="row" style="margin-top:10px">
      <button id="recheck" class="btn secondary">Check again</button>
      <span class="muted" style="font-size:13px">After changing intents in the Developer Portal.</span>
    </div>
    <p class="hint" style="margin-top:14px">
      <code>.env</code> now has the token, the matching <code>CLIENT_ID</code>, and you as the owner.
    </p>
  </div>

  <div id="step3" class="card ${state.app ? '' : 'hidden'}">
    <h2>3. Start it</h2>
    <p class="hint">This runs <code>node src/index.js</code> and shows its output below.</p>
    <div class="row">
      <button id="start" class="btn">Start the bot</button>
      <button id="stop" class="btn danger hidden">Stop</button>
    </div>
  </div>

  <div id="step4" class="card ${state.app ? '' : 'hidden'}">
    <h2>4. Dashboard sign-in <span class="muted" style="font-weight:400">(optional)</span></h2>
    <p class="hint">
      The bot is online without this; only the web dashboard cannot be signed into. Find it in the Developer
      Portal under your app &rarr; <strong>OAuth2</strong> &rarr; <strong>Client Secret</strong>.
      It is checked with Discord before it is saved.
    </p>
    <label><span>Client secret</span>
      <input id="secret" type="password" placeholder="paste the client secret" autocomplete="off" spellcheck="false">
    </label>
    <div class="row">
      <button id="savesecret" class="btn secondary">Check and save</button>
      <span id="savingsecret" class="muted hidden">Talking to Discord…</span>
      <span id="secretdone" class="${state.secretSaved ? '' : 'hidden'}" style="color:#2fe06b;font-size:13px">Saved. Sign-in is configured.</span>
    </div>
    <p class="hint" style="margin-top:12px">
      The dashboard's OAuth redirect must be exactly
      <code>${redirectHere}</code> &mdash; copied character for character into the same OAuth2 page.
    </p>
    <div id="redirectstate" class="hint" style="margin-top:8px"></div>
    <p class="hint"><button id="showtoken" class="btn secondary" style="padding:6px 14px;font-size:13px">Change the token instead</button></p>
  </div>

  <div id="step5" class="card ${state.app ? '' : 'hidden'}">
    <h2>5. Add it to your server</h2>
    <p class="hint">
      Adding it to your own server activates it automatically. Other servers stay off until you approve them
      in the dashboard's owner panel.
    </p>
    <p><a id="invite" href="#" target="_blank" rel="noopener noreferrer">Add PRISM to a server</a></p>
  </div>

  <div id="logwrap" class="card hidden">
    <h2>Bot output</h2>
    <pre id="out" style="margin:0;white-space:pre-wrap;font:12px/1.5 ui-monospace,Menlo,monospace;color:#cfcdf2;max-height:320px;overflow:auto"></pre>
  </div>
</main>
<script>${script}</script>
</body></html>`;
  return { html, script };
}
