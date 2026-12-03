// Dev-only: report non-ASCII characters in site files so a mangled glyph is
// caught before publishing, not after.
import fs from 'node:fs';

const files = process.argv.slice(2);
if (!files.length) {
  console.error('usage: node scripts/check-glyphs.mjs <file...>');
  process.exit(2);
}

let bad = 0;
for (const file of files) {
  const text = fs.readFileSync(file, 'utf8');
  const counts = new Map();
  for (const char of text) {
    const code = char.codePointAt(0);
    if (code < 128) continue;
    counts.set(char, (counts.get(char) ?? 0) + 1);
  }
  const parts = [...counts].map(([char, count]) => `${JSON.stringify(char)}=${count}`);
  console.log(`${file}: ${parts.length ? parts.join(' ') : '(ascii only)'}`);
  if (counts.has('\uFFFD')) {
    console.log(`  !! ${file} contains a replacement character`);
    bad += 1;
  }
}
process.exit(bad ? 1 : 0);
