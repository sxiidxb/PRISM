// Every class used by a dashboard renderer must have a rule in STYLE.
//
// The stylesheet was rewritten from a dark theme to the site's light one. A rule
// dropped by accident does not throw: the element simply renders unstyled, which
// looks like a layout bug rather than a CSS bug. This catches that.
//
// Class attributes are frequently templates (`class="pill ${on ? 'on' : ''}"`),
// so each attribute is reduced to its literal tokens before splitting, and the
// string literals inside its expression are checked separately.
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STYLE } from '../src/dashboard/render.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.join(here, '..', 'src', 'dashboard');

const css = STYLE.replace(/\/\*[\s\S]*?\*\//g, '');
const defined = new Set([...css.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map((m) => m[1]));

const missing = [];

// A class attribute built from a prefix, e.g. `class="sev-${severity}"`. The
// family is real (`sev-critical` etc.) but the tail is data, so it is skipped.
const PREFIXES = ['sev-'];

for (const file of readdirSync(dir).filter((n) => n.endsWith('.js'))) {
  const source = readFileSync(path.join(dir, file), 'utf8');

  for (const [, value] of source.matchAll(/class="([^"]*)"/g)) {
    // Literal tokens outside any `${...}` expression.
    const literal = value.replace(/\$\{[^}]*\}/g, ' ');
    for (const token of literal.split(/\s+/)) {
      if (!token) continue;
      // Drop a prefix that is completed by an expression.
      if (PREFIXES.some((prefix) => token === prefix)) continue;
      if (!defined.has(token)) missing.push(`${file}: .${token}`);
    }

    // Class names chosen inside a conditional, e.g. `? ' active' : ''`. A quoted
    // word is only a class if the expression compares against it *and* the
    // attribute is a list of names — comparisons like `status === 'open'` are
    // values, not classes.
    for (const [, expression] of value.matchAll(/\$\{([^}]*)\}/g)) {
      const tested = new Set(
        [...expression.matchAll(/===\s*['"]([a-z][\w-]*)['"]/g)].map((m) => m[1]),
      );
      for (const [, name] of expression.matchAll(/['"]\s*([a-z][\w-]*)['"]/g)) {
        if (tested.has(name)) continue;
        if (!defined.has(name)) missing.push(`${file}: .${name} (conditional)`);
      }
    }
  }
}

const unique = [...new Set(missing)];
if (unique.length) {
  console.error(`${unique.length} class(es) used in markup with no rule in STYLE:`);
  for (const entry of unique) console.error(`  ${entry}`);
  process.exitCode = 1;
} else {
  console.log(`every class in markup has a rule (${defined.size} selectors defined)`);
}
