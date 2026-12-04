// Dev-only: render the landing page's order section in Chrome and verify the
// whole flow: the draft address, the encoding of a hostile server name, the
// copyable fallback and the two layouts. Catches a broken selector or a quoting
// bug in the mailto construction without opening a mail client.
//
// Usage: node scripts/verify-order.mjs
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const ROOT = path.resolve('site');
const OUT = path.join(os.tmpdir(), 'opencode', 'prism-shots');
fs.mkdirSync(OUT, { recursive: true });

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon',
  '.xml': 'application/xml', '.txt': 'text/plain',
};

const server = http.createServer((req, res) => {
  const clean = decodeURIComponent(req.url.split('?')[0].split('#')[0]);
  const file = path.join(ROOT, clean === '/' ? 'index.html' : clean);
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404).end('not found');
    return;
  }
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(4399, '127.0.0.1', r));

const chrome = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe', [
  '--headless=new', '--disable-gpu', '--hide-scrollbars',
  '--remote-debugging-port=9346',
  `--user-data-dir=${path.join(OUT, 'profile-order')}`,
  'about:blank',
], { stdio: 'ignore' });

async function json(pathname) {
  for (let i = 0; i < 80; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:9346${pathname}`);
      if (res.ok) return await res.json();
    } catch { /* starting */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('Chrome DevTools did not start');
}

const version = await json('/json/version');
const ws = new WebSocket(version.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });

let id = 0;
const pending = new Map();
const events = [];
ws.onmessage = (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
  } else if (msg.method) {
    events.push(msg);
  }
};
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  const msgId = ++id;
  pending.set(msgId, { resolve, reject });
  ws.send(JSON.stringify({ id: msgId, method, params, sessionId }));
});

const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
const call = (method, params) => send(method, params, sessionId);

await call('Page.enable');
await call('Runtime.enable');
await call('Log.enable');
await call('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false });
await call('Page.navigate', { url: 'http://127.0.0.1:4399/' });
await new Promise((r) => setTimeout(r, 1200));

const evaluate = async (expression) => {
  const { result, exceptionDetails } = await call('Runtime.evaluate', {
    expression, returnByValue: true, awaitPromise: true,
  });
  if (exceptionDetails) throw new Error(exceptionDetails.text + ' ' + (exceptionDetails.exception?.description ?? ''));
  return result.value;
};

// Fill the form the way a person would, with a name full of characters that
// break a hand-built mailto link.
await evaluate(`(() => {
  const b = document.getElementById('order-builder');
  b.querySelector('[name="server"]').value = "Bob's #1 Spot & Grill";
  b.querySelectorAll('input[name="build"]').forEach((i) => { i.checked = false; });
  const pick = (v) => { const i = b.querySelector('input[value="' + v + '"]'); if (i) i.checked = true; };
  pick('Custom commands and workflows');
  pick("Move an existing bot's setup over");
  pick('Your own branding');
  b.querySelector('[name="branding"]').value = 'Blue, called Sentry';
  b.querySelector('[name="notes"]').value = 'Keep our MEE6 levels & our ticket panel.';
  b.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
})()`);

// Click, then read the navigation the browser was actually given. A mailto: fails
// in headless Chrome, but the requested URL is still reported.
const before = events.length;
await evaluate(`document.getElementById('order-send').click(); true`);
await new Promise((r) => setTimeout(r, 900));

const mailto =
  events
    .slice(before)
    .map((event) => event.params?.url ?? event.params?.request?.url ?? '')
    .find((url) => String(url).startsWith('mailto:')) ?? null;

const fallbackText = await evaluate(`document.getElementById('order-copy').value`);
const picked = await evaluate(`(() => {
  const b = document.getElementById('order-builder');
  return [...b.querySelectorAll('input[name="build"]:checked')].map((i) => i.value);
})()`);
const questions = await evaluate(`(() => {
  const a = [...document.querySelectorAll('a')].find((x) => /questions/i.test(x.getAttribute('href') || ''));
  return a ? a.getAttribute('href') : null;
})()`);

const rect = await evaluate(`(() => {
  const r = document.getElementById('order').getBoundingClientRect();
  return { top: Math.round(r.top + window.scrollY), height: Math.round(r.height) };
})()`);

await call('Emulation.setDeviceMetricsOverride', {
  width: 1280, height: Math.min(2400, rect.height + 40), deviceScaleFactor: 1, mobile: false,
});
await new Promise((r) => setTimeout(r, 400));
const shot = await call('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true });
fs.writeFileSync(path.join(OUT, 'order-desktop.png'), Buffer.from(shot.data, 'base64'));

await call('Emulation.setDeviceMetricsOverride', { width: 390, height: 1400, deviceScaleFactor: 1, mobile: true });
await new Promise((r) => setTimeout(r, 500));
const mobileRect = await evaluate(`(() => {
  const r = document.getElementById('order').getBoundingClientRect();
  return { top: Math.round(r.top + window.scrollY), height: Math.round(r.height) };
})()`);
const mobileShot = await call('Page.captureScreenshot', {
  format: 'png', captureBeyondViewport: true,
  clip: { x: 0, y: mobileRect.top, width: 390, height: Math.min(2600, mobileRect.height), scale: 1 },
});
fs.writeFileSync(path.join(OUT, 'order-mobile.png'), Buffer.from(mobileShot.data, 'base64'));

const errors = events.filter((e) => e.method === 'Runtime.exceptionThrown').map((e) => e.params.exceptionDetails.text);
const logErrors = events
  .filter((e) => e.method === 'Log.entryAdded' && e.params.entry.level === 'error')
  .map((e) => e.params.entry.text);

// Decode once and compare against the readable body, because the browser
// re-encodes the link as it hands it to the mail handler: an apostrophe becomes
// %27 even though encodeURIComponent left it alone.
const decodedBody = mailto ? decodeURIComponent(mailto.split('&body=')[1] ?? '') : '';

const checks = {
  'page has no errors': errors.length === 0 && logErrors.length === 0,
  'draft goes to the owner': Boolean(mailto?.startsWith('mailto:sxxiii.editz@gmail.com?')),
  'server name survives the link': decodedBody.includes("Bob's #1 Spot & Grill"),
  'every picked item is listed': picked.length === 3 && picked.every((item) => decodedBody.includes(item)),
  'notes are included': decodedBody.includes('MEE6 levels & our ticket panel'),
  'branding is included': decodedBody.includes('Blue, called Sentry'),
  'fallback box matches': fallbackText.includes("Bob's #1 Spot & Grill") && fallbackText.includes('Sentry'),
  'questions page is linked': questions === 'questions.html',
};

for (const [label, passed] of Object.entries(checks)) {
  console.log(`  ${passed ? 'ok  ' : 'FAIL'} ${label}`);
}
console.log(`shots: ${path.join(OUT, 'order-desktop.png')} and order-mobile.png`);
if (!Object.values(checks).every(Boolean)) process.exitCode = 1;

ws.close();
chrome.kill();
server.close();
setTimeout(() => process.exit(0), 150);
