// Dev-only: render the social/invite artwork from real HTML so the type and
// spacing match the site instead of being hand-placed.
// Usage: node scripts/build-social.mjs
import { spawn } from 'node:child_process';
import { writeFile, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const SVG = path.resolve('site/assets/logo/prism-mark.svg');
const DEST = path.resolve('site/assets/social');
const OUT = path.join(os.tmpdir(), 'opencode', 'prism-shots');
const PORT = 9343;

await mkdir(DEST, { recursive: true });
await mkdir(OUT, { recursive: true });

const svg = await readFile(SVG, 'utf8');
const mark = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;

const FONT = `-apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", Roboto,
  "Helvetica Neue", Arial, sans-serif`;

/** Shared shell: white plate, soft colour bloom, generous margins. */
function page({ w, h, body, bg = '#ffffff' }) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    *{margin:0;padding:0;box-sizing:border-box}
    html,body{width:${w}px;height:${h}px;overflow:hidden;background:${bg};
      font-family:${FONT};-webkit-font-smoothing:antialiased;color:#1d1d1f}
    .stage{position:relative;width:${w}px;height:${h}px;display:flex;align-items:center;
      gap:${Math.round(w * 0.07)}px;padding:0 ${Math.round(w * 0.085)}px;
      background:
        radial-gradient(52% 62% at 18% 12%, rgba(134,216,255,.30), transparent 68%),
        radial-gradient(48% 58% at 78% 88%, rgba(255,169,196,.26), transparent 68%),
        linear-gradient(160deg,#ffffff 0%,#fafafd 52%,#f2f2f7 100%);}
    /* a faint diagonal rule keeps the empty space from feeling empty */
    .stage::after{content:"";position:absolute;inset:0;pointer-events:none;
      background:linear-gradient(115deg,transparent 62%,rgba(29,29,31,.03) 62.15%,transparent 62.4%)}
    img.mark{width:${Math.round(h * 0.46)}px;height:${Math.round(h * 0.46)}px;flex:none;
      filter:drop-shadow(0 ${Math.round(h * 0.045)}px ${Math.round(h * 0.07)}px rgba(80,70,150,.26))}
    .copy{min-width:0}
    .word{font-size:${Math.round(h * 0.052)}px;font-weight:600;letter-spacing:.22em;
      text-transform:uppercase;color:#6b6b71;margin-bottom:${Math.round(h * 0.035)}px}
    h1{font-size:${Math.round(h * 0.105)}px;line-height:1.06;letter-spacing:-.032em;
      font-weight:600;max-width:16ch;text-wrap:balance}
    p{margin-top:${Math.round(h * 0.038)}px;font-size:${Math.round(h * 0.042)}px;
      line-height:1.45;color:#5f5f66;max-width:32ch}
    .grad{background:linear-gradient(97deg,#2f8cff 4%,#8e6bf0 46%,#e0559a 76%,#f0a24b 100%);
      -webkit-background-clip:text;background-clip:text;color:transparent}
  </style></head><body><div class="stage">${body}</div></body></html>`;
}

const chrome = spawn(CHROME, [
  '--headless=new', '--disable-gpu', '--hide-scrollbars',
  '--force-device-scale-factor=1',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${path.join(OUT, 'profile-social')}`,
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

async function shoot({ w, h, body, file }) {
  await call('Emulation.setDeviceMetricsOverride', {
    width: w, height: h, deviceScaleFactor: 1, mobile: false,
  });
  await call('Page.navigate', { url: 'about:blank' });
  const { frameTree } = await call('Page.getFrameTree');
  await call('Page.setDocumentContent', { frameId: frameTree.frame.id, html: page({ w, h, body }) });
  await new Promise((r) => setTimeout(r, 500));

  const { data } = await call('Page.captureScreenshot', {
    format: 'png',
    clip: { x: 0, y: 0, width: w, height: h, scale: 1 },
  });
  const target = path.join(DEST, file);
  await writeFile(target, Buffer.from(data, 'base64'));
  console.log('wrote', path.relative(process.cwd(), target), `${w}x${h}`);
}

// Discord Rich Presence invite cover: 1024x576, exactly 16:9.
await shoot({
  w: 1024, h: 576,
  body: `
    <img class="mark" src="${mark}" alt="">
    <div class="copy">
      <p class="word">PRISM</p>
      <h1>A bot that keeps <span class="grad">your server safe.</span></h1>
    </div>`,
  file: 'prism-cover-1024x576.png',
});

// Open Graph card: 1200x630, what Discord and X show for the site link.
await shoot({
  w: 1200, h: 630,
  body: `
    <img class="mark" src="${mark}" alt="">
    <div class="copy">
      <p class="word">PRISM</p>
      <h1>A bot that keeps <span class="grad">your server safe.</span></h1>
      <p>Removes bad messages, checks new members, runs tickets. One dashboard.</p>
    </div>`,
  file: 'prism-og-1200x630.png',
});

ws.close();
chrome.kill();
process.exit(0);
