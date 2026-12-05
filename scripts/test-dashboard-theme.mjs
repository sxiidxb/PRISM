// Render every dashboard page and assert the UI matches the public site.
//
// The dashboard used to be dark charcoal with green accents. The site is white
// with one blue action. "Sync the UI" means the dashboard adopts the site's
// light design, so this test fails if the old palette creeps back in — either as
// a token in the stylesheet or as a hardcoded inline colour that only looked
// right on a dark background.
import assert from 'node:assert/strict';
import { STYLE, landingPage } from '../src/dashboard/render.js';

let passed = 0;
const failures = [];
function check(name, fn) {
  try {
    fn();
    passed += 1;
  } catch (err) {
    failures.push(`${name}: ${err.message}`);
  }
}

// --- The tokens themselves -------------------------------------------------

check('page is white, not charcoal', () => {
  assert.match(STYLE, /--bg:#ffffff/);
  assert.doesNotMatch(STYLE, /--bg:#141010/);
});

check('the action colour is the site blue', () => {
  assert.match(STYLE, /--accent:#0066cc/);
  assert.match(STYLE, /--accent-2:#0071e3/);
});

check('green is only an alias for the accent, never a colour of its own', () => {
  const decl = /--green:([^;]+);/.exec(STYLE)?.[1]?.trim();
  assert.equal(decl, 'var(--accent)');
  assert.doesNotMatch(STYLE, /#2fe06b/);
});

check('ink colours match the site stylesheet', () => {
  assert.match(STYLE, /--text:#1d1d1f/);
  assert.match(STYLE, /--muted:#6b6b71/);
  assert.match(STYLE, /--muted-2:#5f5f66/);
  assert.match(STYLE, /--line:#e6e6eb/);
});

check('the old radial charcoal wash is gone', () => {
  assert.doesNotMatch(STYLE, /radial-gradient\(1100px 520px/);
  assert.doesNotMatch(STYLE, /#33201a/);
});

check('body uses the site stack and does not stretch type', () => {
  assert.match(STYLE, /-apple-system,BlinkMacSystemFont/);
  assert.match(STYLE, /letter-spacing:-\.01em/);
});

check('buttons are filled blue with white text', () => {
  const btn = /\.btn\{[^}]*\}/.exec(STYLE)?.[0] ?? '';
  assert.match(btn, /background:var\(--accent\)/);
  assert.match(btn, /color:#fff/);
});

check('the dropdown-safe pill keeps contrast on white', () => {
  const on = /\.pill\.on\{[^}]*\}/.exec(STYLE)?.[0] ?? '';
  assert.match(on, /color:#fff/);
});

// --- Dark panels are allowed only where we simulate Discord ----------------

check('the only dark surfaces left are Discord previews', () => {
  // Strip comments first: a comment above a rule is not part of its selector.
  const css = STYLE.replace(/\/\*[\s\S]*?\*\//g, '');
  // Find every rule that paints a near-black background.
  const darkRules = [...css.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter(([, , body]) =>
    /background:\s*#(?:313338|2b2d31|0d1117|171210|232428|141010)/.test(body),
  );
  assert.ok(darkRules.length > 0, 'expected the Discord preview panels to stay dark');
  for (const [, selector] of darkRules) {
    assert.ok(
      /^\.(dc-|rules-preview)/.test(selector.trim()),
      `dark background in a non-preview rule: ${selector.trim()}`,
    );
  }
});

check('the embed preview says it is Discord, not this page', () => {
  assert.match(STYLE, /simulates Discord/);
});

// --- Rendered markup -------------------------------------------------------

check('landing page renders with the light shell', () => {
  const html = landingPage({ configured: true });
  assert.match(html, /<style>/);
  assert.doesNotMatch(html, /--bg:#141010/);
  assert.doesNotMatch(html, /color:#2fe06b/);
  assert.match(html, /--accent:#0066cc/);
});

check('no inline style still assumes a dark background', () => {
  const html = landingPage({ configured: true });
  // A bright accent on a white page is unreadable; these were chosen for dark.
  assert.doesNotMatch(html, /#ffc857|#8fc7ff|#ffb066|#ff8a8a|#cfcdf2|#f4e2b4|#bdf0cd|#ffc4c4/);
  assert.doesNotMatch(html, /var\(--warn,#/);
  assert.doesNotMatch(html, /var\(--red/);
});

check('the header carries the same prism mark as the public site', () => {
  assert.match(STYLE, /\.brand img\{width:22px;height:22px/);
  const html = landingPage({ configured: true });
  assert.match(html, /src="\/assets\/logo\/prism-mark\.svg"/);
  // The lettered ring was a dashboard-only stand-in; it must not be the mark.
  assert.doesNotMatch(html, /<span class="ring">P<\/span>/);
});

if (failures.length) {
  console.error(`\n${failures.length} failed, ${passed} passed\n`);
  for (const f of failures) console.error(`  ✗ ${f}`);
  process.exitCode = 1;
} else {
  console.log(`${passed} dashboard-theme checks passed`);
}
