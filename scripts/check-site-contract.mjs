// Dev-only: check that every element id site/main.js reaches for exists on the
// page it runs on, and that the order form still posts nothing anywhere.
// Usage: node scripts/check-site-contract.mjs
import fs from 'node:fs';

const html = fs.readFileSync('site/index.html', 'utf8');
const js = fs.readFileSync('site/main.js', 'utf8');

const ids = new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]));
const wanted = new Set([...js.matchAll(/getElementById\('([^']+)'\)/g)].map((match) => match[1]));
const queried = new Set([
  ...[...js.matchAll(/\[name="([a-z]+)"\]/gi)].map((match) => match[1]),
  // field('notes') reads [name="notes"], so those literals count too.
  ...[...js.matchAll(/\bfield\('([^']+)'\)/g)].map((match) => match[1]),
]);
const inputs = new Set([...html.matchAll(/\sname="([^"]+)"/g)].map((match) => match[1]));

const problems = [];
for (const id of wanted) if (!ids.has(id)) problems.push(`id #${id} is referenced but not on the page`);
for (const name of queried) if (!inputs.has(name)) problems.push(`field [name=${name}] is referenced but not on the page`);

// The builder must never submit a form; it only writes a mailto link.
const forms = [...html.matchAll(/<form\b[^>]*>/g)].map((match) => match[0]);
if (forms.length) problems.push(`the landing page should have no forms, found ${forms.length}`);
if (!js.includes('ORDER_EMAIL')) problems.push('main.js has no ORDER_EMAIL constant');
if (!/encodeURIComponent\(subject\(\)\)/.test(js)) problems.push('the subject is not encoded');
if (!/encodeURIComponent\(body\(order\)\)/.test(js)) problems.push('the body is not encoded');

const address = (js.match(/ORDER_EMAIL = '([^']+)'/) ?? [])[1];
if (address !== 'sxxiii.editz@gmail.com') problems.push(`wrong order address: ${address}`);
if (!html.includes(address)) problems.push('the page never shows the address as a fallback');

console.log(`ids referenced: ${wanted.size}, fields referenced: ${queried.size}`);
console.log(problems.length ? `PROBLEMS:\n  ${problems.join('\n  ')}` : 'order builder and page agree');
if (problems.length) process.exitCode = 1;
