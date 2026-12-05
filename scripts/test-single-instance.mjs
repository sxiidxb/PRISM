// The single-instance lock.
//
// The failure this prevents is silent and serious: two gateway connections both
// receive every message, so one offence becomes two actions and the escalation
// ladder skips a step. None of that shows up as an error anywhere.
//
// Usage: node scripts/test-single-instance.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  acquireLock,
  lockPathFor,
  lockStatus,
  readLock,
  describeConflict,
  STALE_AFTER_MS,
} from '../src/services/singleInstance.js';

let checks = 0;
const ok = (label) => {
  checks += 1;
  console.log(`  ok  ${label}`);
};

const dir = mkdtempSync(path.join(tmpdir(), 'prism-lock-'));
const file = lockPathFor(path.join(dir, 'prism.json'));

try {
  assert.equal(path.basename(file), 'prism.lock', 'the lock sits beside the data file');
  ok('the lock lives next to the data, so two data dirs can run at once');

  const first = acquireLock(file);
  assert.equal(first.ok, true, 'the first acquire succeeds');
  const state = readLock(file);
  assert.equal(state.pid, process.pid, 'it records this process');
  assert.ok(Number.isFinite(state.heartbeatAt), 'it records a heartbeat');
  ok('a fresh lock is written with the pid and a heartbeat');

  // The whole point: a second acquire in the same folder is refused.
  const second = acquireLock(file);
  assert.equal(second.ok, false, 'a second acquire is refused');
  assert.equal(second.pid, process.pid, 'and names the holder');
  ok('a second instance is refused while the first is running');

  // A lock from a process that no longer exists is not a reason to refuse.
  const deadFile = path.join(dir, 'dead.lock');
  // A pid that cannot be running: the maximum is far below this on every OS Node
  // supports, and signal 0 reports ESRCH rather than EPERM.
  writeFileSync(deadFile, JSON.stringify({ pid: 4_000_000_000, heartbeatAt: Date.now(), startedAt: Date.now() }));
  const dead = lockStatus(readLock(deadFile));
  assert.equal(dead.blocked, false, 'a dead pid does not block');
  assert.match(dead.reason, /gone/, 'and the reason says so');
  ok('a lock from a dead process is treated as free');

  // A pid that is alive but is not PRISM (pids get reused) must not block forever.
  // The parent process is guaranteed to exist and is not this one.
  const staleFile = path.join(dir, 'stale.lock');
  writeFileSync(
    staleFile,
    JSON.stringify({ pid: process.ppid, heartbeatAt: Date.now() - STALE_AFTER_MS - 1 }),
  );
  const stale = lockStatus(readLock(staleFile));
  assert.equal(stale.blocked, false, 'a stopped heartbeat does not block');
  assert.match(stale.reason, /stale/i);
  ok('an abandoned heartbeat does not block a restart');

  // And a live, beating one does.
  const liveFile = path.join(dir, 'live.lock');
  writeFileSync(liveFile, JSON.stringify({ pid: process.pid, heartbeatAt: Date.now() }));
  assert.equal(lockStatus(readLock(liveFile)).blocked, false, 'our own pid is not a conflict');
  writeFileSync(liveFile, JSON.stringify({ pid: process.ppid, heartbeatAt: Date.now() }));
  assert.equal(lockStatus(readLock(liveFile)).blocked, true, 'a live parent process does block');
  ok('a live holder blocks, our own pid does not');

  // A corrupt or half-written file must never stop a start.
  writeFileSync(liveFile, '{"pid":');
  assert.equal(readLock(liveFile), null, 'a partial file reads as nothing');
  assert.equal(lockStatus(null).blocked, false);
  ok('an unreadable lock is ignored rather than fatal');

  // Release removes it, and a second release is harmless.
  first.release();
  assert.equal(readLock(file), null, 'release removes the file');
  first.release();
  ok('release is idempotent');

  // After release, the folder is usable again.
  const again = acquireLock(file);
  assert.equal(again.ok, true, 'the folder can be locked again after release');
  again.release();
  ok('the lock can be taken again after a clean shutdown');

  // A release must not delete a lock that now belongs to someone else.
  const other = acquireLock(file);
  const foreign = acquireLock(file);
  assert.equal(foreign.ok, false);
  // Simulate: the second (refused) handle should not remove the first's file.
  foreign.release?.();
  assert.ok(readLock(file), 'a refused acquire never deletes the holder lock');
  other.release();
  ok('a refused instance cannot remove the real lock');

  const message = describeConflict({ pid: 1234, startedAt: Date.now() });
  assert.match(message, /process 1234/, 'the conflict names the pid');
  assert.match(message, /twice/, 'and says why it matters');
  ok('the conflict message explains the hazard');
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(`\n${checks} checks passed`);
