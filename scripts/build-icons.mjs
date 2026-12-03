// Dev-only: build the whole icon set from the SVG master.
// Usage: node scripts/build-icons.mjs
//
// Outputs (all from site/assets/logo/prism-mark.svg):
//   site/assets/logo/prism-mark.png      512px transparent, og:image + Discord app icon
//   site/assets/logo/icon-512.png        flat white plate, for app icons that need a background
//   site/assets/logo/favicon-32.png      32px, sharpened for browser tabs
//   site/assets/logo/apple-touch-icon.png 180px on white, iOS home screen
//   site/favicon.ico                      16/32/48 multi-size ICO
import { spawn } from 'node:child_process';
import { writeFile, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const SVG = path.resolve('site/assets/logo/prism-mark.svg');
const LOGO_DIR = path.resolve('site/assets/logo');
const OUT = path.join(os.tmpdir(), 'opencode', 'prism-shots');
const PORT = 9342;

await mkdir(OUT, { recursive: true });
await mkdir(LOGO_DIR, { recursive: true });

const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--hide-scrollbars',
  '--force-device-scale-factor=1',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${path.join(OUT, 'profile-icons')}`,
  'about:blank',
], { stdio: 'ignore' });

async function json(pathname) {
  for (let i = 0; i < 80; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}${pathname}`);
      if (res.ok) return await res.json();
    } catch { /* still starting */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('Chrome DevTools did not start');
}

const version = await json('/json/version');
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

const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
const call = (method, params) => send(method, params, sessionId);

await call('Page.enable');
await call('Runtime.enable');

const svg = await readFile(SVG, 'utf8');

/**
 * Render the mark at `size` px. `bg` fills the plate behind it; `pad` is the
 * share of the tile left empty around the artwork, which is what makes an icon
 * look deliberate in a browser tab or on a phone home screen.
 */
async function render(size, bg, pad, file, { square = true } = {}) {
  await call('Emulation.setDeviceMetricsOverride', {
    width: size, height: size, deviceScaleFactor: 1, mobile: false,
  });

  // Chrome composites a transparent page onto black unless told otherwise, which
  // is how a "transparent" PNG ends up with a black plate behind the mark.
  await call('Emulation.setDefaultBackgroundColorOverride', {
    color: bg === 'transparent' ? { r: 0, g: 0, b: 0, a: 0 } : { r: 0, g: 0, b: 0, a: 255 },
  });

  const inner = Math.round(size * (1 - pad * 2));
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;padding:0;background:${bg};width:${size}px;height:${size}px;
      display:grid;place-items:center;overflow:hidden}
    img{width:${inner}px;height:${inner}px;display:block}
  </style></head><body><img src="data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}"
    alt=""></body></html>`;

  await call('Page.navigate', { url: 'about:blank' });
  await call('Page.setDocumentContent', {
    frameId: (await call('Page.getFrameTree')).frameTree.frame.id,
    html,
  });
  await new Promise((r) => setTimeout(r, 400));

  const shot = await call('Page.captureScreenshot', {
    format: 'png',
    clip: { x: 0, y: 0, width: size, height: square ? size : size, scale: 1 },
  });
  await writeFile(file, Buffer.from(shot.data, 'base64'));
  console.log('wrote', path.relative(process.cwd(), file), `${size}px`, bg);
}

// Master artwork: transparent, no padding, for Discord's app icon and og:image.
await render(512, 'transparent', 0, path.join(LOGO_DIR, 'prism-mark.png'));

// Flat white plate, safe padding, for stores and link previews that crop.
await render(512, '#ffffff', 0.11, path.join(LOGO_DIR, 'icon-512.png'));

// Browser tab and iOS home screen.
await render(180, '#ffffff', 0.10, path.join(LOGO_DIR, 'apple-touch-icon.png'));
await render(32, 'transparent', 0.02, path.join(LOGO_DIR, 'favicon-32.png'));

// Multi-size ICO. Chrome can write ICO directly, but sizes are fixed, so build
// PNGs and wrap them into one ICO container ourselves.
const icoSizes = [16, 32, 48];
const pngs = [];
for (const size of icoSizes) {
  const file = path.join(OUT, `ico-${size}.png`);
  await render(size, 'transparent', 0.02, file);
  pngs.push({ size, data: await readFile(file) });
}

function buildIco(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // 1 = icon
  header.writeUInt16LE(entries.length, 4);

  const dir = Buffer.alloc(16 * entries.length);
  let offset = 6 + dir.length;

  entries.forEach((entry, i) => {
    const base = i * 16;
    dir.writeUInt8(entry.size >= 256 ? 0 : entry.size, base + 0); // width
    dir.writeUInt8(entry.size >= 256 ? 0 : entry.size, base + 1); // height
    dir.writeUInt8(0, base + 2); // palette
    dir.writeUInt8(0, base + 3); // reserved
    dir.writeUInt16LE(1, base + 4); // colour planes
    dir.writeUInt16LE(32, base + 6); // bits per pixel
    dir.writeUInt32LE(entry.data.length, base + 8);
    dir.writeUInt32LE(offset, base + 12);
    offset += entry.data.length;
  });

  return Buffer.concat([header, dir, ...entries.map((entry) => entry.data)]);
}

const ico = buildIco(pngs);
await writeFile(path.resolve('site/favicon.ico'), ico);
console.log('wrote site/favicon.ico', `${icoSizes.join('/')} (${ico.length} bytes)`);

ws.close();
chrome.kill();
process.exit(0);
