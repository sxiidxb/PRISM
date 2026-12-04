// Build the Social Alerts plan PDF.
//
// There is no PDF library in this project and adding one (puppeteer, jspdf) for a
// single planning document would be a large dependency for a small job. So this
// writes the PDF directly: PDF 1.4, one Helvetica font, one text block per line.
// It is not a general PDF library, and it does not pretend to be: it wraps text at
// an approximate width and moves to a new page when the margin is reached.
//
// Run: node scripts/build-social-plan.mjs
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.join(here, '..', 'dist');
const OUT_FILE = path.join(OUT_DIR, 'social-alerts-plan.pdf');

// The site is published as a static copy of `site/` alone (see publish-site.mjs),
// so a PDF that only exists in `dist/` would be a dead link on the live page. The
// same bytes are written to both: `dist/` for the download pack, `site/` so the
// "Everything in one bot" section can actually link to it.
const SITE_FILE = path.join(here, '..', 'site', 'social-alerts-plan.pdf');

// A4 in points.
const PAGE_W = 595.28;
const PAGE_H = 841.89;
const MARGIN = 56;
const BODY_SIZE = 10.5;
const LEADING = 15.5;

/**
 * The document, as blocks.
 *
 * `h1` starts a page except the first, which is the cover. Keeping the structure
 * as data rather than hand-placed lines means the pagination is computed, so a
 * sentence added here cannot push the last line off a page.
 */
const BLOCKS = [
  { type: 'cover' },
  { type: 'h1', text: 'What this document is' },
  {
    type: 'p',
    text:
      'Social Alerts would let a server follow an account or feed on another platform and have new posts announced in a Discord channel, styled with the same themes as the rest of PRISM. This is a plan, not a delivered feature. It is written down so the work, the cost and the parts that depend on other companies can be judged before anyone is promised a date.',
  },
  { type: 'note', text: 'Status: COMING SOON. Nothing in this document is switched on in the bot today.' },
  {
    type: 'p',
    text:
      'The honest summary is that the plumbing is the easy half. PRISM already has a poller, a scheduler that survives restarts, deduplication against stored ids, themed embeds and per-channel routing, all of which a feed needs. The hard half is that every platform has its own access rules, and three of the ten need approval from that company before a single request can be made.',
  },

  { type: 'h1', text: 'The ten platforms, honestly' },
  {
    type: 'p',
    text:
      'Each entry says what would be tracked, what the platform actually allows, and what stands between this and working. Difficulty is about access and maintenance, not about how hard the code is.',
  },
  {
    type: 'table',
    rows: [
      ['Platform', 'What is tracked', 'Access reality', 'Difficulty'],
      ['RSS / Atom', 'Any feed URL', 'No key. Just fetch and parse.', 'Easy'],
      ['YouTube', 'New uploads and, optionally, live', 'Data API v3 key. 10,000 units a day by default; a poll costs 1 unit per channel.', 'Easy'],
      ['Reddit', 'New posts in a subreddit, or hot', 'Public JSON endpoints work without a key at a low rate. A registered app is safer.', 'Easy'],
      ['Twitch', 'Going live, title and game', 'Client ID and secret, then an app token. EventSub webhooks need a public HTTPS endpoint; polling is simpler.', 'Moderate'],
      ['Bluesky', 'New posts from an account', 'Public AT Protocol endpoints need no key for reads. A login is needed for anything personal.', 'Moderate'],
      ['Kick', 'Live status and title', 'Public API is limited and has changed. App registration is required.', 'Moderate'],
      ['X (Twitter)', 'New posts from an account', 'Read access is a paid tier. The free tier is write-only.', 'Hard'],
      ['TikTok', 'New videos from an account', 'Developer app plus review. Unaudited apps only see their own account.', 'Hard'],
      ['Instagram', 'New posts from a business or creator', 'Requires a Facebook app, a linked professional account and review. Personal accounts are not supported.', 'Hard'],
      ['Podcasts', 'New episodes from a show', 'Read the show\'s own RSS feed. No platform account needed.', 'Easy'],
    ],
  },

  { type: 'h1', text: 'What already exists to build on' },
  {
    type: 'p',
    text:
      'This is why the feature is a plan rather than a wish. Each of these is in the bot now, and a feed is a new caller of them rather than a new subsystem.',
  },
  {
    type: 'bullets',
    items: [
      'A poller that already checks a website feed on a timer, compares against stored external ids and posts only what is new. See the website posts feature.',
      'A scheduler whose state lives in the store, so a restart resumes instead of losing a schedule.',
      'One themed embed builder per card type, shared by preview and live post, so an alert looks like every other PRISM message.',
      'Per-guild config with live switches and a dashboard page that reads the same fields the bot does.',
      'A token store shape already in use for the website integration, which keeps a secret out of a page.',
    ],
  },

  { type: 'h1', text: 'How it would be built' },
  {
    type: 'p',
    text:
      'One module per platform, each exposing the same two functions: fetch the latest items, and turn an item into an embed. A single registry lists them, and the poller walks whatever the guild has switched on. Adding an eleventh platform then means adding one file and one registry line, not touching the poller.',
  },
  {
    type: 'bullets',
    items: [
      'Each followed account is one row: platform, account or feed URL, target channel, optional ping role, and the last id seen.',
      'Deduplication is by the platform\'s own id where it has one, and by a hash of the title and link where it does not. The same post is never announced twice, including across a restart.',
      'Rate limits are respected per platform and per guild, with a floor on the poll interval so ten follows on a busy server do not turn into ten requests a minute.',
      'A failure is recorded against the row and shown on the dashboard, rather than retrying silently forever. A revoked token is the most common failure and the least obvious.',
      'Tokens and keys are entered on the dashboard, stored per guild or per bot, and never rendered back into a page.',
    ],
  },

  { type: 'h1', text: 'The parts that depend on other companies' },
  {
    type: 'p',
    text:
      'Three platforms cannot be delivered by writing code alone. Saying so now is better than discovering it after a date has been given.',
  },
  {
    type: 'bullets',
    items: [
      'X: reading an account\'s posts needs a paid API tier. There is no free read path left.',
      'TikTok: an app must pass review before it can read any account other than its own.',
      'Instagram: needs a Facebook app, a professional account linked to it, and review. A personal account cannot be followed this way at all.',
    ],
  },
  {
    type: 'p',
    text:
      'For those three, a self-hosted buyer must supply their own credentials and complete their own review. PRISM can hold the token and do the polling; it cannot obtain the permission.',
  },

  { type: 'h1', text: 'Delivery in phases' },
  {
    type: 'table',
    rows: [
      ['Phase', 'Scope', 'Why this order'],
      ['1', 'RSS, YouTube, Reddit, Podcasts', 'No approval, and four of the ten. Proves the poller, dedupe and routing against real feeds.'],
      ['2', 'Twitch, Bluesky, Kick', 'Needs app credentials but no review. Live status adds state rather than just a feed.'],
      ['3', 'X, TikTok, Instagram', 'Each blocked behind payment or review. Delivered only for a buyer who has their own access.'],
    ],
  },
  {
    type: 'p',
    text:
      'Each phase ends with the feature working end to end for its platforms, a dashboard page listing the follows and their last post, and a test that a duplicate is not announced. Nothing from a later phase is shown as available before it works.',
  },

  { type: 'h1', text: 'What a buyer would configure' },
  {
    type: 'bullets',
    items: [
      'A follow: platform, the account or feed, the channel, and an optional role to ping.',
      'A poll interval, within the floor that platform allows.',
      'An optional message template, using the same placeholders as the rest of the bot.',
      'Which theme the alert uses, so alerts match the server rather than looking bolted on.',
      'A switch per follow, and a switch for the whole feature, so turning social alerts off does not delete the follows.',
    ],
  },

  { type: 'h1', text: 'What is not promised' },
  {
    type: 'p',
    text:
      'Comments, replies, direct messages, follower counts as a live counter, and retroactive history are all out of scope. This feature announces new posts; it does not mirror an account. A platform that removes its free read access removes the feature for that platform, and no amount of code prevents that.',
  },
];

// ---------------------------------------------------------------- PDF writing

/** PDF strings are Latin-1; anything else is transliterated rather than lost. */
function ascii(value) {
  return String(value ?? '')
    .replaceAll('\u2014', '-')
    .replaceAll('\u2013', '-')
    .replaceAll('\u2018', "'")
    .replaceAll('\u2019', "'")
    .replaceAll('\u201c', '"')
    .replaceAll('\u201d', '"')
    .replaceAll('\u2026', '...')
    .replaceAll('\u00a0', ' ')
    .replace(/[^\x20-\x7e]/g, '?');
}

function escapePdf(value) {
  return ascii(value).replaceAll('\\', '\\\\').replaceAll('(', '\\(').replaceAll(')', '\\)');
}

/**
 * Approximate width of Helvetica text.
 *
 * A real font metric table would be exact and is unnecessary here: the wrap only
 * has to leave a comfortable margin, and being a few points wide on a long line
 * costs nothing because the margin is generous.
 */
const widthOf = (text, size) => ascii(text).length * size * 0.5;

function wrap(text, size, maxWidth) {
  const words = ascii(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let line = '';
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (widthOf(candidate, size) > maxWidth && line) {
      lines.push(line);
      line = word;
    } else {
      line = candidate;
    }
  }
  if (line) lines.push(line);
  return lines.length ? lines : [''];
}

/** One text run, drawn with its own text object. */
const textOp = (x, y, size, font, text) =>
  `BT /${font} ${size} Tf ${x.toFixed(2)} ${y.toFixed(2)} Td (${escapePdf(text)}) Tj ET`;

/**
 * Lay the blocks out into pages.
 *
 * Returns an array of pages, each an array of content-stream operators. This is
 * where pagination lives, so the blocks above stay declarative.
 */
function layout() {
  const pages = [];
  let ops = [];
  let y = PAGE_H - MARGIN;
  const maxWidth = PAGE_W - MARGIN * 2;

  const newPage = () => {
    pages.push(ops);
    ops = [];
    y = PAGE_H - MARGIN;
  };

  const ensure = (height) => {
    if (y - height < MARGIN) newPage();
  };

  const para = (text, { size = BODY_SIZE, leading = LEADING, indent = 0, font = 'F1', color = null } = {}) => {
    for (const line of wrap(text, size, maxWidth - indent)) {
      ensure(leading);
      if (color) ops.push(color);
      ops.push(textOp(MARGIN + indent, y, size, font, line));
      if (color) ops.push('0 g');
      y -= leading;
    }
    y -= leading * 0.45;
  };

  for (const block of BLOCKS) {
    if (block.type === 'cover') {
      y = PAGE_H - 200;
      ops.push(textOp(MARGIN, y, 30, 'F2', 'Social Alerts'));
      y -= 34;
      ops.push(textOp(MARGIN, y, 14, 'F1', 'A plan for following accounts on ten platforms'));
      y -= 22;
      ops.push('0.35 g');
      ops.push(textOp(MARGIN, y, 11, 'F1', 'PRISM - status: COMING SOON'));
      ops.push('0 g');
      y -= 40;
      ops.push(textOp(MARGIN, y, 10, 'F1', 'This document describes work that has not been built.'));
      y -= 14;
      ops.push(textOp(MARGIN, y, 10, 'F1', 'It is written to be judged, not to sell.'));
      y -= 46;
    } else if (block.type === 'h1') {
      if (pages.length || ops.length) newPage();
      y -= 6;
      ops.push(textOp(MARGIN, y, 17, 'F2', block.text));
      y -= 10;
      ops.push('0.75 g');
      ops.push(`0.75 w ${MARGIN} ${y.toFixed(2)} m ${(PAGE_W - MARGIN).toFixed(2)} ${y.toFixed(2)} l S`);
      ops.push('0 g');
      y -= 24;
    } else if (block.type === 'p') {
      para(block.text);
    } else if (block.type === 'note') {
      ensure(38);
      y -= 4;
      // A filled light box behind the line: fill colour, then a rectangle, then
      // back to black for the text.
      ops.push('0.94 g');
      ops.push(`${MARGIN} ${(y - 4).toFixed(2)} ${maxWidth} 24 re f`);
      ops.push('0 g');
      ops.push(textOp(MARGIN + 10, y + 5, 10, 'F2', block.text));
      y -= 30;
    } else if (block.type === 'bullets') {
      for (const item of block.items) {
        const lines = wrap(item, BODY_SIZE, maxWidth - 16);
        ensure(lines.length * LEADING);
        ops.push(textOp(MARGIN + 2, y, BODY_SIZE, 'F1', '-'));
        for (const line of lines) {
          ops.push(textOp(MARGIN + 16, y, BODY_SIZE, 'F1', line));
          y -= LEADING;
        }
        y -= 2;
      }
      y -= 6;
    } else if (block.type === 'table') {
      const rows = block.rows;
      const columns = rows[0].length;
      // Last column is short ("Difficulty"), the middle ones carry prose.
      const widths = columns === 4 ? [0.16, 0.28, 0.45, 0.11] : [0.08, 0.52, 0.40];
      const colWidth = widths.map((share) => maxWidth * share);

      for (const [rowIndex, row] of rows.entries()) {
        // Wrap every cell, then draw the row at the height of its tallest cell.
        const cellLines = row.map((cell, column) => wrap(cell, 9, colWidth[column] - 8));
        const height = Math.max(...cellLines.map((lines) => lines.length)) * 11 + 8;

        ensure(height + 6);
        if (rowIndex === 0) {
          ops.push('0.9 g');
          ops.push(`0.5 w ${MARGIN} ${(y - height + 8).toFixed(2)} ${maxWidth} ${height.toFixed(2)} re f`);
          ops.push('0 g');
        }
        let x = MARGIN + 4;
        for (const [column, lines] of cellLines.entries()) {
          let cellY = y;
          for (const line of lines) {
            ops.push(textOp(x, cellY, 9, rowIndex === 0 ? 'F2' : 'F1', line));
            cellY -= 11;
          }
          x += colWidth[column];
        }
        y -= height;
        ops.push('0.8 g');
        ops.push(`0.4 w ${MARGIN} ${y.toFixed(2)} m ${(PAGE_W - MARGIN).toFixed(2)} ${y.toFixed(2)} l S`);
        ops.push('0 g');
        y -= 6;
      }
      y -= 6;
    }
  }

  pages.push(ops);
  return pages;
}

/**
 * Serialise objects with a correct cross-reference table.
 *
 * The xref offsets must be byte offsets into the finished file, which is the one
 * part of a PDF that cannot be guessed: a wrong offset makes the document open
 * blank. So the whole file is assembled as a Buffer, tracking length as it grows.
 */
function buildPdf(pages) {
  const objects = [];

  const addObject = (body) => {
    objects.push(body);
    return objects.length; // 1-based object number
  };

  // 1 catalog, 2 page tree, 3 font regular, 4 font bold, then pages and contents.
  const catalogId = addObject(null);
  const pagesId = addObject(null);
  const fontRegularId = addObject('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const fontBoldId = addObject('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');

  const pageIds = [];
  for (const ops of pages) {
    const content = `${ops.join('\n')}\n`;
    const contentId = addObject(`<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}endstream`);
    const pageId = addObject(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] ` +
        `/Resources << /Font << /F1 ${fontRegularId} 0 R /F2 ${fontBoldId} 0 R >> >> ` +
        `/Contents ${contentId} 0 R >>`,
    );
    pageIds.push(pageId);
  }

  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

  let file = '%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n';
  const offsets = [];

  for (const [index, body] of objects.entries()) {
    offsets.push(Buffer.byteLength(file, 'latin1'));
    file += `${index + 1} 0 obj\n${body}\nendobj\n`;
  }

  const xrefAt = Buffer.byteLength(file, 'latin1');
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) {
    file += `${String(offset).padStart(10, '0')} 00000 n \n`;
  }
  file += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;

  return Buffer.from(file, 'latin1');
}

/**
 * Build the PDF in memory. Exported so a test can build and inspect it without
 * writing to `dist`, which keeps the check meaningful on a machine where `dist/`
 * does not exist yet.
 */
export function buildSocialPlanPdf() {
  const pages = layout();
  return { pdf: buildPdf(pages), pages: pages.length };
}

// Only write when run directly, so importing this file from a test is inert.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { pdf, pages } = buildSocialPlanPdf();
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(OUT_FILE, pdf);
  // Only when a `site/` directory exists. A handoff copy of the bot has no site,
  // and creating an empty one there would be a folder that does nothing.
  if (existsSync(path.dirname(SITE_FILE))) writeFileSync(SITE_FILE, pdf);
  console.log(`Wrote ${OUT_FILE} (${pages} pages, ${pdf.length} bytes)`);
}
