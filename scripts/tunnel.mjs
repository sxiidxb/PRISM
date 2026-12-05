#!/usr/bin/env node
/**
 * Publish this machine's dashboard through Cloudflare Tunnel.
 *
 * Why a separate script rather than something `npm start` does: a tunnel is a
 * publishing decision, not a startup step. Most runs are local and need no tunnel,
 * and starting one unasked would put a private dashboard on the public internet.
 * So the tunnel is opt-in, and the bot keeps running exactly as before when it is
 * not used.
 *
 * Two modes:
 *
 *   node scripts/tunnel.mjs                    quick tunnel, no account needed
 *   node scripts/tunnel.mjs --hostname dash.example.com
 *                                              named tunnel, stable address
 *
 * A quick tunnel prints a `*.trycloudflare.com` URL that works right away but
 * changes every run. That is fine for opening the dashboard yourself. It is not
 * fine for Discord sign-in, which needs a redirect URL registered exactly; the
 * script says so rather than letting someone discover it after granting access.
 *
 * A named tunnel needs `cloudflared tunnel login` and `tunnel create` first, which
 * need your Cloudflare account. The script checks for that and prints the exact
 * commands instead of failing with cloudflared's own error.
 */
import { spawn } from 'node:child_process';
import http from 'node:http';
import { existsSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  parseTunnelUrl,
  oauthPlan,
  namedTunnelDnsRecord,
  TUNNEL_STATE_FILE,
  TUNNEL_STATE_TTL_MS,
} from '../src/services/cloudflare.js';

const args = process.argv.slice(2);
const flag = (name) => {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? null : args[index + 1] ?? '';
};

const hostname = flag('hostname') || process.env.TUNNEL_HOSTNAME || '';
const tunnelName = flag('name') || process.env.TUNNEL_NAME || 'prism';
const port = Number(process.env.DASHBOARD_PORT || 3000);
const host = process.env.DASHBOARD_HOST || '127.0.0.1';
// The target is loopback on purpose: cloudflared runs on this machine, so there is
// no reason to bind the dashboard to a public interface. `0.0.0.0` would also work
// but exposes the port to the local network for nothing.
const originHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
const target = `http://${originHost}:${port}`;

const log = (...parts) => console.log('[tunnel]', ...parts);
const cloudflaredHome = path.join(process.env.USERPROFILE || process.env.HOME || '', '.cloudflared');

/**
 * Where cloudflared is installed on Windows. `winget` puts it somewhere that is
 * often not on the PATH of the shell that starts the bot, and "command not found"
 * is a bad first experience for a tool this script exists to drive.
 */
function findCloudflared() {
  const fromPath = process.env.PATH?.split(path.delimiter).some((dir) => existsSync(path.join(dir, 'cloudflared.exe')));
  if (fromPath) return 'cloudflared';
  const candidates = [
    'C:/Program Files (x86)/cloudflared/cloudflared.exe',
    'C:/Program Files/cloudflared/cloudflared.exe',
    '/usr/local/bin/cloudflared',
    '/usr/bin/cloudflared',
    '/opt/homebrew/bin/cloudflared',
  ];
  return candidates.find((file) => existsSync(file)) ?? null;
}

/**
 * The id of a tunnel created with `cloudflared tunnel create`.
 *
 * `create` writes `<tunnel-id>.json` next to cert.pem, and that file name is the
 * only id available without parsing YAML. Using the real id means the CNAME a
 * person has to add is copyable instead of a placeholder. When nothing matches,
 * the caller prints the command instead of inventing one.
 */
function findTunnelId() {
  try {
    const uuids = readdirSync(cloudflaredHome).filter((name) =>
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json$/i.test(name),
    );
    // More than one tunnel means we cannot tell which this is, so do not guess.
    return uuids.length === 1 ? uuids[0].replace(/\.json$/i, '') : null;
  } catch {
    return null;
  }
}

/**
 * Refuse to publish a dashboard that is not answering, or the tunnel is useless.
 *
 * A plain `http` request rather than `fetch`. Node's `fetch` keeps a pooled
 * keep-alive socket open, and calling `process.exit()` with that socket still alive
 * trips a libuv assertion on Windows (`!(handle->flags & UV_HANDLE_CLOSING)`),
 * which turns a clear "the dashboard is not running" message into a crash. A
 * request with `agent: false` has no socket left behind, so exiting right after it
 * is safe.
 */
function probeHealth(timeoutMs = 4000) {
  return new Promise((resolve) => {
    const url = new URL(`${target}/healthz`);
    const req = http.get(
      { hostname: url.hostname, port: url.port, path: url.pathname, timeout: timeoutMs, agent: false },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode === 200 ? true : new Error(`healthz returned ${res.statusCode}`)));
      },
    );
    req.on('timeout', () => req.destroy(new Error('the request timed out')));
    req.on('error', (err) => resolve(err));
  });
}

async function checkLocal() {
  const result = await probeHealth();
  if (result === true) return true;
  console.error(
    `PRISM is not answering on ${target} (${result.message}).\n` +
      'Start the bot first with `npm start`. The tunnel publishes a running dashboard; it cannot start one.',
  );
  return false;
}

/**
 * Publish a running tunnel to the dashboard.
 *
 * The record carries a timestamp, and the dashboard ignores anything older than
 * TUNNEL_STATE_TTL_MS, because a tunnel that dies leaves its last known address
 * behind and a dead link is worse than no link. A running tunnel therefore
 * refreshes its own timestamp; a crashed one stops, and the address expires.
 */
function publish(state, extraFiles = []) {
  const write = () => writeFileSync(TUNNEL_STATE_FILE, JSON.stringify({ ...state, at: Date.now() }, null, 2));
  write();
  // Refresh well inside the TTL, so a slow write or a busy moment never lets the
  // address lapse while the tunnel is still up.
  const beat = setInterval(write, Math.max(30_000, Math.floor(TUNNEL_STATE_TTL_MS / 3)));
  beat.unref?.();
  return {
    stop() {
      clearInterval(beat);
      // Remove the record on a clean exit so the dashboard stops offering an
      // address that is about to be torn down.
      for (const file of [TUNNEL_STATE_FILE, ...extraFiles]) {
        try {
          rmSync(file, { force: true });
        } catch {
          /* the file was already gone */
        }
      }
    },
  };
}

/**
 * Exit cleanly when cloudflared stops.
 *
 * A child killed by a signal reports code 1 on POSIX and 0xFFFFFFFF (4294967295)
 * on Windows. Neither is a failure of this script: the tunnel operator pressed
 * Ctrl+C, or the process was stopped. Exiting non-zero there makes a normal stop
 * look like a crash in a terminal that shows the code.
 */
function exitWith(code, stopped = false) {
  if (stopped || code === null || code === 0 || code === 4294967295) {
    log('Tunnel stopped.');
    process.exit(0);
  }
  log(`cloudflared exited with code ${code}.`);
  process.exit(code);
}

const binary = findCloudflared();
if (!binary) {
  console.error(
    'cloudflared is not installed.\n' +
      '  Windows: winget install --id Cloudflare.cloudflared -e\n' +
      '  macOS:   brew install cloudflared\n' +
      '  Linux:   https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/\n',
  );
  process.exit(1);
}

if (!(await checkLocal())) process.exit(1);

// ---------------------------------------------------------------- named tunnel
if (hostname) {
  const certPath = path.join(cloudflaredHome, 'cert.pem');
  if (!existsSync(certPath)) {
    console.error(
      'A named tunnel needs a one-time Cloudflare login, which only you can do:\n\n' +
        '  cloudflared tunnel login\n' +
        `  cloudflared tunnel create ${tunnelName}\n` +
        `  cloudflared tunnel route dns ${tunnelName} ${hostname}\n\n` +
        'Then run this script again. The login opens a browser; nothing here can do it for you.',
    );
    process.exit(1);
  }

  const tunnelId = findTunnelId();
  if (!tunnelId) {
    console.error(
      `Could not find a single tunnel credentials file in ${cloudflaredHome}.\n` +
        `Create one first:\n\n  cloudflared tunnel create ${tunnelName}\n\n` +
        'If more than one exists, this cannot tell which to use; pass the id yourself with\n' +
        '  cloudflared tunnel run --url ' +
        target +
        ' <tunnel-id>',
    );
    process.exit(1);
  }

  log(`Starting named tunnel "${tunnelName}" (${tunnelId}) for ${hostname} -> ${target}`);

  /**
   * A config file rather than `--url` on the command line.
   *
   * For a named tunnel, the hostname-to-origin mapping lives in ingress rules. The
   * `--url` shortcut is meant for quick tunnels and is ambiguous when a tunnel name
   * is also given, so the explicit form is used: it says which hostname arrives and
   * where it goes. No secret is in this file, only the path to the credentials.
   */
  const configPath = path.resolve('tunnel-config.yml');
  writeFileSync(
    configPath,
    [
      `tunnel: ${tunnelId}`,
      `credentials-file: ${path.join(cloudflaredHome, `${tunnelId}.json`).replace(/\\/g, '/')}`,
      'ingress:',
      `  - hostname: ${hostname}`,
      `    service: ${target}`,
      '  - service: http_status:404',
      '',
    ].join('\n'),
  );

  const child = spawn(binary, ['tunnel', '--no-autoupdate', '--config', configPath, 'run', tunnelId], {
    stdio: ['ignore', 'inherit', 'inherit'],
  });

  const plan = oauthPlan(`https://${hostname}`);
  const dns = namedTunnelDnsRecord({ hostname, tunnelId });
  const record = publish(
    {
      url: `https://${hostname}`,
      hostname,
      mode: 'named',
      target,
      tunnelId,
      dns,
    },
    [configPath],
  );

  console.log('\n' + '-'.repeat(72));
  console.log(`Dashboard: https://${hostname}/dashboard.html`);
  console.log(`OAuth redirect: ${plan.redirect}`);
  console.log(plan.note);
  console.log(`\nDNS (if your zone is not hosted by Cloudflare):`);
  console.log(`  ${dns.type}  ${dns.name}  ->  ${dns.target}  (proxied)`);
  console.log('-'.repeat(72) + '\n');

  child.on('exit', (code) => {
    record.stop();
    exitWith(code);
  });

  const stop = () => {
    record.stop();
    child.kill();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
} else {
  // -------------------------------------------------------------- quick tunnel
  log(`Starting a quick tunnel to ${target}.`);
  log('No account needed. The hostname changes every run and is not suitable for Discord sign-in.');

  const child = spawn(binary, ['tunnel', '--no-autoupdate', '--url', target], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let record = null;
  const handle = (chunk) => {
    const text = chunk.toString();
    process.stdout.write(text);
    if (record) return;
    const url = parseTunnelUrl(text);
    if (!url) return;

    const plan = oauthPlan(url);
    record = publish({ url, mode: 'quick', target });

    console.log('\n' + '-'.repeat(72));
    console.log(`Dashboard: ${url}/dashboard.html`);
    console.log(`OAuth redirect: ${plan.redirect ?? '(none)'}`);
    console.log(plan.note);
    console.log('-'.repeat(72) + '\n');
  };

  child.stdout.on('data', handle);
  child.stderr.on('data', handle);
  child.on('exit', (code) => {
    record?.stop();
    exitWith(code);
  });

  const stop = () => {
    record?.stop();
    child.kill();
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
