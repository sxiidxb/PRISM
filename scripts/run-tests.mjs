/**
 * Run every suite and summarise.
 *
 * The suites were previously run one at a time from the shell, which is easy to
 * get wrong: a new test file that nobody remembered to run is worth nothing. This
 * discovers `scripts/test-*.mjs` so a new suite is included automatically.
 *
 * Run: npm test
 */
import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const files = readdirSync(here)
  .filter((name) => /^test-.*\.mjs$/.test(name))
  .sort();

const results = [];
for (const file of files) {
  const started = Date.now();
  const run = spawnSync(process.execPath, [path.join(here, file)], {
    encoding: 'utf8',
    timeout: 300_000,
  });

  const output = `${run.stdout ?? ''}${run.stderr ?? ''}`;
  const passLine = output
    .split('\n')
    .reverse()
    .find((line) => /checks passed|^ok: |^ok  /.test(line.trim()));

  results.push({
    file,
    code: run.status ?? 1,
    took: Date.now() - started,
    summary: (passLine ?? '').trim() || '(no summary)',
    output,
  });
}

for (const entry of results) {
  const status = entry.code === 0 ? 'PASS' : 'FAIL';
  console.log(`${status}  ${entry.file.padEnd(28)} ${String(entry.took).padStart(6)}ms  ${entry.summary}`);
  if (entry.code !== 0) {
    // Show the failure rather than only the label, or the run is useless.
    console.log('');
    console.log(entry.output.trim().split('\n').slice(-25).join('\n'));
    console.log('');
  }
}

const failed = results.filter((entry) => entry.code !== 0);
console.log('');
console.log(`${results.length - failed.length}/${results.length} suites passed.`);
process.exitCode = failed.length ? 1 : 0;
