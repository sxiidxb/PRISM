// Publish site/ to the gh-pages branch, which is what GitHub Pages serves.
//
// Usage: node scripts/publish-site.mjs
//
// Pages is configured as "Deploy from a branch -> gh-pages / (root)". That means
// whatever sits at the root of gh-pages is the live site, so this script rebuilds
// that branch from site/ alone. Uploading `main` instead would publish the whole
// repository, including source and docs, which is how the README once became the
// homepage.
//
// The branch is generated output, so it is replaced rather than merged. It is
// pushed with --force and a message that says so.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, cpSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const ROOT = process.cwd();
const SITE = path.join(ROOT, 'site');
const BRANCH = 'gh-pages';

if (!existsSync(path.join(SITE, 'index.html'))) {
  console.error(`No site/index.html found. Run this from the repository root.`);
  process.exit(1);
}

const git = (args, cwd = ROOT) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

// Refuse to run with uncommitted site changes: publishing something that only
// exists on this machine would make the live site unreproducible from main.
const dirty = git(['status', '--porcelain', '--', 'site']);
if (dirty) {
  console.error('site/ has uncommitted changes. Commit and push them first:\n');
  console.error(dirty);
  process.exit(1);
}

const worktree = mkdtempSync(path.join(tmpdir(), 'prism-publish-'));
console.log(`Publishing site/ to ${BRANCH}...`);

try {
  git(['worktree', 'add', '--detach', worktree, 'HEAD']);

  // Orphan branch: no history is carried over, so the tree is exactly site/.
  // Name it uniquely so a leftover branch from an interrupted run cannot clash.
  const tmpBranch = `publish-${Date.now().toString(36)}`;
  git(['checkout', '-q', '--orphan', tmpBranch], worktree);
  git(['rm', '-rq', '--cached', '.'], worktree);

  // Clear the checkout without touching .git.
  for (const entry of readdirSync(worktree, { withFileTypes: true })) {
    if (entry.name === '.git') continue;
    rmSync(path.join(worktree, entry.name), { recursive: true, force: true });
  }

  cpSync(SITE, worktree, { recursive: true });

  git(['add', '-A'], worktree);
  git(['-c', 'user.name=sxiidxb', '-c', 'user.email=sxiidxb@users.noreply.github.com',
       'commit', '-q', '-m', 'Publish the PRISM site'], worktree);

  const head = git(['rev-parse', 'HEAD'], worktree);
  git(['push', '--force', 'origin', `${tmpBranch}:${BRANCH}`]);

  console.log(`Done. ${BRANCH} is now ${head.slice(0, 7)}.`);
  console.log('Pages rebuilds automatically; check https://prismbot.cc.cd/ in about a minute.');
} finally {
  try {
    git(['worktree', 'remove', '--force', worktree]);
  } catch {
    rmSync(worktree, { recursive: true, force: true });
  }
  try {
    git(['worktree', 'prune']);
  } catch {
    /* nothing to prune */
  }
}
