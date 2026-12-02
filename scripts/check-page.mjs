// Dev-only: generic checks for a candidate page (menu, links, console errors, overflow).
// Usage: node scripts/check-page.mjs <url> <menuButtonSel> <menuSel>
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const URL_ = process.argv[2] || 'http://localhost:4321/design-a/';
const BTN = process.argv[3] || '.menu-btn';
const MENU = process.argv[4] || '#nav-links';
const OUT = path.join(os.tmpdir(), 'opencode', 'prism-shots');
const PORT = 9340;

await mkdir(OUT, { recursive: true });

const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--hide-scrollbars',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${path.join(OUT, 'profile-check')}`,
  'about:blank',
], { stdio: 'ignore' });

async function json(pathname) {
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}${pathname}`);
      if (res.ok) return await res.json();
    } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('Chrome DevTools did not start');
}

const version = await json('/json/version');
const ws = new WebSocket(version.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let msgId = 0;
const pending = new Map();
const consoleErrors = [];
const failedRequests = [];
ws.onmessage = (event) => {
  const msg = JSON.parse(event.data);
  if (msg.method === 'Runtime.exceptionThrown') {
    consoleErrors.push(msg.params.exceptionDetails.text || 'exception');
  }
  if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
    consoleErrors.push(msg.params.args.map((a) => a.value ?? a.description).join(' '));
  }
  if (msg.method === 'Network.loadingFailed') {
    failedRequests.push(msg.params.errorText);
  }
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
  }
};
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  const id = ++msgId;
  pending.set(id, { resolve, reject });
  ws.send(JSON.stringify({ id, method, params, sessionId }));
});

const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
const call = (method, params) => send(method, params, sessionId);
const evaluate = async (expression) => {
  const { result, exceptionDetails } = await call('Runtime.evaluate', {
    expression, returnByValue: true, awaitPromise: true,
  });
  if (exceptionDetails) throw new Error(exceptionDetails.text);
  return result.value;
};

await call('Page.enable');
await call('Runtime.enable');
await call('Network.enable');

const results = {};

// phone: menu behaviour
await call('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await call('Page.navigate', { url: URL_ });
await new Promise((r) => setTimeout(r, 1300));

results.phoneClosed = await evaluate(`(() => {
  const m = document.querySelector('${MENU}');
  const s = getComputedStyle(m);
  const b = document.querySelector('${BTN}');
  return { visibility: s.visibility, opacity: s.opacity, expanded: b.getAttribute('aria-expanded'), btnVisible: getComputedStyle(b).display !== 'none' };
})()`);

await evaluate(`document.querySelector('${BTN}').click()`);
await new Promise((r) => setTimeout(r, 500));
results.phoneOpen = await evaluate(`(() => {
  const s = getComputedStyle(document.querySelector('${MENU}'));
  const b = document.querySelector('${BTN}');
  return { visibility: s.visibility, opacity: s.opacity, expanded: b.getAttribute('aria-expanded'), label: b.getAttribute('aria-label') };
})()`);

await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
await new Promise((r) => setTimeout(r, 450));
results.phoneAfterEsc = await evaluate(`(() => ({
  expanded: document.querySelector('${BTN}').getAttribute('aria-expanded'),
  visibility: getComputedStyle(document.querySelector('${MENU}')).visibility,
}))()`);

// click an in-page link closes menu
await evaluate(`document.querySelector('${BTN}').click()`);
await new Promise((r) => setTimeout(r, 350));
await evaluate(`document.querySelector('${MENU} a[href^="#"]').click()`);
await new Promise((r) => setTimeout(r, 700));
results.afterAnchor = await evaluate(`(() => ({
  expanded: document.querySelector('${BTN}').getAttribute('aria-expanded'),
  hash: location.hash,
  scrollY: Math.round(window.scrollY),
}))()`);

// assets loaded on phone
results.phoneImages = await evaluate(`(() => {
  const imgs = [...document.images];
  return { total: imgs.length, broken: imgs.filter((i) => !i.complete || i.naturalWidth === 0).map((i) => i.getAttribute('src')) };
})()`);

// tablet + laptop overflow
for (const [name, w, h] of [['tablet', 834, 1112], ['laptop', 1024, 768], ['desktop', 1440, 900]]) {
  await call('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  await call('Page.navigate', { url: URL_ });
  await new Promise((r) => setTimeout(r, 900));
  results[name] = await evaluate(`({
    docW: document.documentElement.clientWidth,
    scrollW: document.documentElement.scrollWidth,
    burgerHidden: getComputedStyle(document.querySelector('${BTN}')).display === 'none',
  })`);
}

results.links = await evaluate(`(() => {
  const a = [...document.querySelectorAll('a[href]')];
  const ext = a.filter((x) => x.target === '_blank');
  return {
    total: a.length,
    blankWithoutNoopener: ext.filter((x) => !(x.rel || '').includes('noopener')).map((x) => x.getAttribute('href')),
    empty: a.filter((x) => !x.getAttribute('href') || x.getAttribute('href') === '#').length,
    invite: a.filter((x) => x.href.includes('discord.com/api/oauth2/authorize')).length,
    support: a.filter((x) => x.href === 'https://discord.gg/wRyCRF75At').length,
    dashboard: a.filter((x) => x.href.startsWith('https://dashboard.prismbot.cc.cd')).length,
  };
})()`);

results.headings = await evaluate(`(() => {
  const hs = [...document.querySelectorAll('h1,h2,h3')];
  return { h1: hs.filter((h) => h.tagName === 'H1').length, levels: hs.map((h) => h.tagName).join(',') };
})()`);

results.noJs = await evaluate(`document.querySelectorAll('script').length`);
results.consoleErrors = consoleErrors;
results.failedRequests = [...new Set(failedRequests)];

console.log(JSON.stringify(results, null, 2));
ws.close();
chrome.kill();
process.exit(0);
