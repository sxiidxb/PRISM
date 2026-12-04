// Temporary: screenshot the lower half of the generated feature list.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { cpSync } from 'node:fs';

const dir = mkdtempSync(path.join(tmpdir(), 'prism-fx2-shot-'));
cpSync('site', dir, { recursive: true });
console.log('wrote', dir);
