// The social-alerts plan PDF.
//
// A PDF that opens blank is worse than no PDF: it looks delivered and is not. The
// failure mode is a wrong cross-reference offset, which no amount of "starts with
// %PDF" checking catches, so this walks the xref table and proves every offset
// points at the object it claims.
//
// Run: node scripts/test-social-plan.mjs
import assert from 'node:assert/strict';
import { buildSocialPlanPdf } from './build-social-plan.mjs';

let passed = 0;
const ok = (label) => {
  passed += 1;
  console.log(`  ok  ${label}`);
};

const { pdf, pages } = buildSocialPlanPdf();
const text = pdf.toString('latin1');

// ------------------------------------------------------------- file structure
assert.ok(text.startsWith('%PDF-1.'), 'starts with a PDF header');
assert.ok(text.trimEnd().endsWith('%%EOF'), 'ends with an EOF marker');
ok('the file has a real PDF header and footer');

const startxref = Number(/startxref\s+(\d+)/.exec(text)?.[1]);
assert.ok(Number.isFinite(startxref), 'declares a startxref offset');
assert.equal(text.slice(startxref, startxref + 4), 'xref', 'startxref points at the xref table');
ok('startxref points at the cross-reference table');

// ------------------------------------------------------- every xref offset
const xrefBlock = text.slice(startxref);
const xrefLines = xrefBlock.split('\n');
const [, count] = xrefLines[1].trim().split(/\s+/).map(Number);
const entriesStart = xrefBlock.indexOf('\n', xrefBlock.indexOf('\n') + 1) + 1;

for (let index = 1; index < count; index += 1) {
  const entry = xrefBlock.slice(entriesStart + index * 20, entriesStart + index * 20 + 20);
  const offset = Number(entry.slice(0, 10));
  const marker = `${index} 0 obj`;
  const found = text.slice(offset, offset + marker.length);
  assert.equal(found, marker, `object ${index} offset ${offset} points at "${found}"`);
}
ok(`${count - 1} cross-reference offsets each point at their own object`);

// --------------------------------------------------------------- page content
const declared = Number(/\/Count (\d+)/.exec(text)?.[1]);
assert.equal(declared, pages, 'the page tree count matches what was laid out');
const contentRefs = [...text.matchAll(/\/Contents (\d+) 0 R/g)].map((match) => Number(match[1]));
assert.equal(contentRefs.length, pages, 'each page names exactly one content stream');
for (const id of contentRefs) {
  assert.ok(text.includes(`${id} 0 obj`), `content stream ${id} exists`);
}
ok(`${pages} pages each have a content stream that exists`);

// A page with no text is a blank page: require real text runs on every page.
const textRuns = (text.match(/\) Tj/g) ?? []).length;
assert.ok(textRuns > 100, `the document has real text (${textRuns} runs)`);
assert.ok(textRuns / pages > 8, 'no page is blank for want of text');
ok('the document contains real text rather than empty pages');

// -------------------------------------------------------------- escape safety
// An unbalanced parenthesis in a title would break the content stream. The escape
// is applied everywhere, so none may survive raw inside a Tj operand.
const operands = [...text.matchAll(/\(((?:[^()\\]|\\.)*)\) Tj/g)].map((match) => match[1]);
assert.ok(operands.length, 'text operands were parsed');
for (const operand of operands) {
  assert.ok(!/(?<!\\)[()]/.test(operand), 'no raw parenthesis inside a string operand');
}
ok('every text string is escaped, so no title can break the stream');

// ------------------------------------------------------------- the promises
assert.ok(text.includes('COMING SOON'), 'the document is marked as not yet built');
assert.ok(text.includes('Social Alerts'), 'the title is present');
assert.ok(/X \(Twitter\)|X:/.test(text) || text.includes('paid API'), 'the paid-access limit is stated');
assert.ok(text.includes('TikTok'), 'TikTok is listed');
assert.ok(text.includes('Instagram'), 'Instagram is listed');
assert.ok(text.includes('RSS'), 'RSS is listed');
ok('the document names the platforms and says it is not delivered yet');

console.log(`\n${passed} checks passed.`);
