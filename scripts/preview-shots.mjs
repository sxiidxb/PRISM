// Dev-only: render the PRISM site at fixed widths and report layout overflows.
// Usage: node scripts/preview-shots.mjs
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const URL_ = process.argv[2] || process.env.PREVIEW_URL || 'http://localhost:4321/';
const PREFIX = process.env.PREFIX || '';
const OUT = path.join(os.tmpdir(), 'opencode', 'prism-shots');
const PORT = 9333;

const sizes = [
  { name: 'desktop', width: 1440, height: 1000, dpr: 1 },
  { name: 'laptop', width: 1024, height: 900, dpr: 1 },
  { name: 'tablet', width: 834, height: 1000, dpr: 1 },
  { name: 'phone', width: 390, height: 844, dpr: 2 },
];

await mkdir(OUT, { recursive: true });

const chrome = spawn(CHROME, [
  '--headless=new',
  '--disable-gpu',
  '--hide-scrollbars',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${path.join(OUT, 'profile')}`,
  'about:blank',
], { stdio: 'ignore' });

async function json(pathname) {
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}${pathname}`);
      if (res.ok) return await res.json();
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('Chrome DevTools did not start');
}

const version = await json('/json/version');

async function session() {
  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
    }
  };
  const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const msgId = ++id;
    pending.set(msgId, { resolve, reject });
    ws.send(JSON.stringify({ id: msgId, method, params, sessionId }));
  });
  return { ws, send };
}

const { ws, send } = await session();
const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
const call = (method, params) => send(method, params, sessionId);

await call('Page.enable');
await call('Runtime.enable');
await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });

const report = [];

for (const size of sizes) {
  await call('Emulation.setDeviceMetricsOverride', {
    width: size.width, height: size.height, deviceScaleFactor: size.dpr, mobile: size.dpr > 1,
  });
  await call('Page.navigate', { url: URL_ });
  await new Promise((r) => setTimeout(r, 1200));

  const { result } = await call('Runtime.evaluate', {
    returnByValue: true,
    expression: `(() => {
      const docW = document.documentElement.clientWidth;
      const offenders = [];
      document.querySelectorAll('*').forEach((el) => {
        const r = el.getBoundingClientRect();
        if (r.width === 0) return;
        const style = getComputedStyle(el);
        if (style.position === 'fixed' && style.pointerEvents === 'none') return;
        if (r.right > docW + 1 || r.left < -1) {
          offenders.push({
            tag: el.tagName.toLowerCase(),
            cls: (el.className || '').toString().slice(0, 60),
            left: Math.round(r.left),
            right: Math.round(r.right),
          });
        }
      });
      return {
        docW,
        scrollW: document.documentElement.scrollWidth,
        pageH: document.documentElement.scrollHeight,
        offenders: offenders.slice(0, 12),
      };
    })()`,
  });

  const info = result.value;
  report.push({ size: size.name, ...info });

  const { data } = await call('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: true,
    clip: { x: 0, y: 0, width: size.width, height: Math.min(info.pageH, 7000), scale: 1 },
  });
  await writeFile(path.join(OUT, `${PREFIX}${size.name}.png`), Buffer.from(data, 'base64'));
}

await writeFile(path.join(OUT, `${PREFIX}report.json`), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));

ws.close();
chrome.kill();
process.exit(0);
