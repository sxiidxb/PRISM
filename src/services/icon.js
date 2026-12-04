/**
 * A server icon, drawn from the server's name.
 *
 * What this is not: image generation. There is no model here and no font engine,
 * so it cannot draw a mascot from a prompt. Pretending otherwise would produce
 * either a broken image or an icon that has nothing to do with the request.
 *
 * What it is: a real, deterministic PNG built from the first letters of the
 * name, on a gradient picked from a hash of that name. It looks deliberate,
 * it is crisp at every size Discord needs, and the same name always produces
 * the same icon, which matters because Discord caches icons by hash.
 *
 * Everything here is plain arithmetic plus `node:zlib`. No dependencies, no
 * network call, no binary asset in the repo.
 *
 * Glyph edges are antialiased by drawing the letter mask at 4x and averaging it
 * down, which costs one buffer and removes the jaggies a scaled bitmap would
 * otherwise show at 512px.
 */
import { deflateSync } from 'node:zlib';

/** 5x7 bitmap glyphs. Enough for A-Z and 0-9, which covers any server name. */
const GLYPHS = {
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01110', '10001', '10000', '10111', '10001', '10001', '01110'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['11111', '00100', '00100', '00100', '00100', '00100', '11111'],
  J: ['00111', '00010', '00010', '00010', '00010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
  0: ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  1: ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  2: ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
  3: ['11111', '00010', '00100', '00010', '00001', '10001', '01110'],
  4: ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  5: ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  6: ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  7: ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  8: ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  9: ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
};

/**
 * Pick the letters to draw.
 *
 * One word gives its first letter. Two or more words give one letter each, so
 * "Quiet Corner" becomes QC rather than Q. Words that begin with non-letters
 * (emoji, brackets, punctuation) are skipped instead of producing a blank icon.
 */
export function monogramLetters(name) {
  const words = String(name ?? '')
    .replace(/[^\p{L}\p{N} ]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);

  if (!words.length) return 'P';

  if (words.length === 1) {
    const word = words[0].toUpperCase();
    // A name starting with a digit is drawn as that digit, which is better than
    // falling back to a letter the server never used.
    return word.slice(0, 2).length > 1 && /\d/.test(word[0]) ? word[0] : word[0];
  }

  return (words[0][0] + words[1][0]).toUpperCase();
}

/**
 * A stable 0-359 hue from the name.
 *
 * FNV-1a rather than a sequential hash: names that differ by one character
 * should look different, and shifted-but-similar names should not collide onto
 * the same colour.
 */
export function hueForName(name) {
  let hash = 2166136261;
  const text = String(name ?? '').toLowerCase().trim();
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % 360;
}

/** HSL → RGB, 0-255 each. */
function hslToRgb(h, s, l) {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hp = (((h % 360) + 360) % 360) / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  const [r1, g1, b1] =
    hp < 1 ? [c, x, 0] : hp < 2 ? [x, c, 0] : hp < 3 ? [0, c, x] : hp < 4 ? [0, x, c] : hp < 5 ? [x, 0, c] : [c, 0, x];
  const m = l - c / 2;
  return [Math.round((r1 + m) * 255), Math.round((g1 + m) * 255), Math.round((b1 + m) * 255)];
}

/** CRC32, needed for every PNG chunk. */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typed = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typed), 0);
  return Buffer.concat([length, typed, crc]);
}

/**
 * Encode RGBA pixels as a PNG.
 *
 * Filter type 0 on every scanline: the image is a smooth gradient, so a smarter
 * filter would save a few bytes and cost more code than it is worth.
 */
export function encodePng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Draw the icon.
 *
 * Layout, in fractions of the canvas so it scales with `size`:
 *   - a rounded square filling most of the canvas, so it reads as an app icon
 *     rather than a floating letter;
 *   - a vertical gradient inside it, light at the top so the white glyph sits on
 *     the darker half;
 *   - the monogram, centred, at about half the canvas width.
 */
export function renderMonogramPng({ name, size = 512, letters = null } = {}) {
  const canvas = Math.max(64, Math.round(size));
  const hue = hueForName(name);
  const text = (letters ?? monogramLetters(name)).toUpperCase().slice(0, 2);

  const top = hslToRgb(hue, 0.72, 0.46);
  const bottom = hslToRgb((hue + 18) % 360, 0.78, 0.22);

  // Supersample the glyph mask; the gradient is smooth already.
  const SS = 4;
  const big = canvas * SS;
  const mask = new Uint8Array(big * big);

  const glyphs = [...text].map((char) => GLYPHS[char] ?? GLYPHS.A);
  const cellW = 5;
  const cellH = 7;
  const gap = 1; // in glyph cells, between two letters
  const totalCellsW = glyphs.length * cellW + (glyphs.length - 1) * gap;
  const totalCellsH = cellH;

  // Fit the letter block to ~44% of the canvas height for one letter, a little
  // less for two, so a two-letter mark does not feel cramped.
  const targetHeight = big * (glyphs.length === 1 ? 0.42 : 0.32);
  const cellSize = Math.max(1, Math.floor(targetHeight / totalCellsH));
  const blockW = totalCellsW * cellSize;
  const blockH = totalCellsH * cellSize;
  const startX = Math.floor((big - blockW) / 2);
  const startY = Math.floor((big - blockH) / 2);

  glyphs.forEach((glyph, glyphIndex) => {
    const offsetX = startX + glyphIndex * (cellW + gap) * cellSize;
    for (let row = 0; row < cellH; row += 1) {
      const bits = glyph[row] ?? '';
      for (let col = 0; col < cellW; col += 1) {
        if (bits[col] !== '1') continue;
        const x0 = offsetX + col * cellSize;
        const y0 = startY + row * cellSize;
        for (let y = 0; y < cellSize; y += 1) {
          const line = (y0 + y) * big;
          mask.fill(1, line + x0, line + x0 + cellSize);
        }
      }
    }
  });

  const rgba = Buffer.alloc(canvas * canvas * 4);
  const radius = canvas * 0.225; // Discord's own rounded-square proportion is close
  const inset = canvas * 0.04;

  for (let y = 0; y < canvas; y += 1) {
    // Gradient position, 0 at the top of the tile.
    const t = Math.min(1, Math.max(0, (y - inset) / (canvas - inset * 2)));
    const base = [
      Math.round(top[0] + (bottom[0] - top[0]) * t),
      Math.round(top[1] + (bottom[1] - top[1]) * t),
      Math.round(top[2] + (bottom[2] - top[2]) * t),
    ];

    for (let x = 0; x < canvas; x += 1) {
      const index = (y * canvas + x) * 4;

      // Rounded-square coverage, supersampled 2x2 so the corners are not stepped.
      let inside = 0;
      for (let sy = 0; sy < 2; sy += 1) {
        for (let sx = 0; sx < 2; sx += 1) {
          const px = x + (sx + 0.5) / 2;
          const py = y + (sy + 0.5) / 2;
          const left = inset;
          const right = canvas - inset;
          const topEdge = inset;
          const bottomEdge = canvas - inset;
          // Distance to the nearest corner circle centre.
          const cx = Math.min(Math.max(px, left + radius), right - radius);
          const cy = Math.min(Math.max(py, topEdge + radius), bottomEdge - radius);
          const dx = px - cx;
          const dy = py - cy;
          const withinBox = px >= left && px <= right && py >= topEdge && py <= bottomEdge;
          if (withinBox && dx * dx + dy * dy <= radius * radius) inside += 1;
        }
      }
      const tile = inside / 4;

      // Glyph coverage, averaged down from the 4x mask.
      let coverage = 0;
      for (let sy = 0; sy < SS; sy += 1) {
        const rowStart = (y * SS + sy) * big + x * SS;
        for (let sx = 0; sx < SS; sx += 1) coverage += mask[rowStart + sx];
      }
      coverage /= SS * SS;

      // Straight white-over-gradient blend. `coverage` is the antialiased glyph
      // mask, so the edge of a letter fades into the tile instead of snapping.
      rgba[index] = Math.round(base[0] + (255 - base[0]) * coverage);
      rgba[index + 1] = Math.round(base[1] + (255 - base[1]) * coverage);
      rgba[index + 2] = Math.round(base[2] + (255 - base[2]) * coverage);
      // Outside the tile is fully transparent, so Discord's own rounding and the
      // server's background are not fighting a hard square.
      rgba[index + 3] = Math.round(255 * tile);
    }
  }

  return encodePng(canvas, canvas, rgba);
}

/** The same icon as a data URI, for `<img src>` in the dashboard preview. */
export function monogramDataUri({ name, size = 128, letters = null } = {}) {
  const png = renderMonogramPng({ name, size, letters });
  return `data:image/png;base64,${png.toString('base64')}`;
}
