// Dev-only: render an asset SVG to PNG via headless Chrome.
// Usage: node scripts/render-svg.mjs <svgPath> <pngPath> <size> [background]
import { spawn } from 'node:child_process';
import { writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const SRC = path.resolve(process.argv[2] || 'site/assets/logo/prism-mark.svg');
const DEST = path.resolve(process.argv[3] || 'site/assets/logo/prism-mark.png');
const SIZE = Number(process.argv[4] || 512);
const BG = process.argv[5] || 'transparent';
const OUT = path.join(os.tmpdir(), 'opencode', 'prism-shots');
const PORT = 9341;

await mkdir(OUT, { recursive: true });

const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--hide-scrollbars',
  `--default-background-color=${BG === 'transparent' ? '00000000' : BG}`,
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${path.join(OUT, 'profile-svg')}`,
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
ws.onmessage = (event) => {
  const msg = JSON.parse(event.data);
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

await call('Page.enable');
await call('Emulation.setDeviceMetricsOverride', {
  width: SIZE, height: SIZE, deviceScaleFactor: 1, mobile: false,
});
await call('Page.navigate', { url: `file:///${SRC.replace(/\\/g, '/')}` });
await new Promise((r) => setTimeout(r, 900));

const { data } = await call('Page.captureScreenshot', { format: 'png' });
await writeFile(DEST, Buffer.from(data, 'base64'));
console.log('wrote', DEST, `${SIZE}px`, BG);

ws.close();
chrome.kill();
process.exit(0);
