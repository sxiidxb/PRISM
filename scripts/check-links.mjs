// Dev-only: check that every local href/src on a page resolves, and that the
// page has sane structure (one h1, no duplicate ids, real alt text rules).
// Usage: node scripts/check-links.mjs <baseUrl> <path>
const base = (process.argv[2] || 'http://localhost:4321').replace(/\/$/, '');
const pagePath = process.argv[3] || '/install.html';

const html = await (await fetch(`${base}${pagePath}`)).text();

const h1s = (html.match(/<h1[\s>]/gi) || []).length;
const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
const dupIds = ids.filter((id, i) => ids.indexOf(id) !== i);
const imgs = [...html.matchAll(/<img\b[^>]*>/g)].map((m) => m[0]);
const missingAlt = imgs.filter((tag) => !/\salt=/.test(tag));

const refs = [...html.matchAll(/(?:href|src)="([^"]+)"/g)]
  .map((m) => m[1])
  .filter((r) => !/^(https?:|mailto:|#|data:)/.test(r));

const unique = [...new Set(refs)];
const results = [];
for (const ref of unique) {
  const url = `${base}/${ref.replace(/^\.?\//, '')}`;
  try {
    // Follow redirects: Pages and serve both rewrite /terms.html to /terms.
    const res = await fetch(url, { redirect: 'follow' });
    results.push({ ref, status: res.status });
  } catch (err) {
    results.push({ ref, status: `err ${err.message}` });
  }
}

const bad = results.filter((r) => r.status !== 200);
for (const r of results) console.log(`  ${String(r.status).padEnd(4)} ${r.ref}`);

console.log(`\nh1=${h1s} duplicateIds=${dupIds.length} imgs=${imgs.length} missingAlt=${missingAlt.length}`);
console.log(bad.length ? `BROKEN: ${bad.map((b) => b.ref).join(', ')}` : 'all local refs resolve');

if (h1s !== 1 || dupIds.length || missingAlt.length || bad.length) process.exitCode = 1;
