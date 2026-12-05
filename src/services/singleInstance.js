/**
 * One running PRISM per data directory.
 *
 * Why this is not paranoia: two gateway connections of the same bot both receive
 * every event, so a message that breaks the rules gets two actions, a first
 * offence is recorded twice, and the escalation ladder skips a step. Nothing in
 * the code prevents that, because from Discord's side they are two normal
 * connections.
 *
 * It also closes the specific way this happened during setup: pressing "Start"
 * while a bot was already running, or starting it twice from two terminals. The
 * second process now says what is running and where, instead of quietly joining.
 *
 * The lock is a file next to the data, holding the process id and a heartbeat.
 * A pid alone is not enough: pids are reused, so an unrelated process could
 * inherit a stale id and block startup forever. The heartbeat is rewritten every
 * few seconds by the owner of the lock; if it has stopped moving, the process
 * that wrote it is gone whatever its pid now means.
 */
import { closeSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import path from 'node:path';

/** How often the owner refreshes the heartbeat. */
export const HEARTBEAT_MS = 10_000;

/**
 * How old a heartbeat may be before the lock is treated as abandoned.
 *
 * Generous enough to cover a paused process and a slow disk, short enough that a
 * crashed bot does not block the next start for long.
 */
export const STALE_AFTER_MS = 90_000;

/** Where the lock lives for a given data file. */
export function lockPathFor(dataFile) {
  return path.join(path.dirname(dataFile), 'prism.lock');
}

/** True when a process with this pid exists. Signal 0 only tests for existence. */
function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM means it exists but belongs to someone else, which still counts.
    return err?.code === 'EPERM';
  }
}

/**
 * Read a lock file, tolerating a missing or half-written one.
 *
 * The file is written by rename, so it should never be partial, but a lock is not
 * worth crashing over: anything unreadable is simply not a reason to refuse.
 */
export function readLock(file, { read = readFileSync } = {}) {
  try {
    const state = JSON.parse(read(file, 'utf8'));
    if (!Number.isInteger(state?.pid)) return null;
    return state;
  } catch {
    return null;
  }
}

/**
 * Decide whether an existing lock should stop this start.
 *
 * @param {object|null} state   what the lock file contained
 * @param {number} now
 * @returns {{blocked: boolean, reason?: string, pid?: number, startedAt?: number}}
 */
export function lockStatus(state, now = Date.now()) {
  if (!state) return { blocked: false, reason: 'no lock' };
  if (state.pid === process.pid) return { blocked: false, reason: 'our own lock' };

  const beatAge = Number.isFinite(state.heartbeatAt) ? now - state.heartbeatAt : Infinity;
  const alive = pidAlive(state.pid);

  if (alive && beatAge <= STALE_AFTER_MS) {
    return { blocked: true, reason: 'another instance is running', pid: state.pid, startedAt: state.startedAt };
  }

  // Alive but not beating: the pid was reused by an unrelated process, or the
  // original died without cleaning up. Either way it is not a PRISM to defer to.
  return {
    blocked: false,
    reason: alive ? 'stale heartbeat' : 'the process is gone',
    pid: state.pid,
  };
}

/**
 * Take the lock, or report what is already holding it.
 *
 * `open('wx')` is the atomic part: two processes starting at once cannot both
 * create the file, so the reported winner is real.
 *
 * @returns {{ok: true, release: () => void} | {ok: false, pid?: number, startedAt?: number}}
 */
export function acquireLock(file, { now = Date.now } = {}) {
  const existing = readLock(file);
  const status = lockStatus(existing, now());
  if (status.blocked) {
    return { ok: false, pid: status.pid, startedAt: status.startedAt };
  }

  const payload = {
    pid: process.pid,
    startedAt: now(),
    heartbeatAt: now(),
    // Useful when reading the file by hand after something went wrong.
    cwd: process.cwd(),
  };

  const write = () => {
    const body = JSON.stringify({ ...payload, heartbeatAt: now() });
    // Write to a sibling then rename, so a reader never sees a partial file.
    const temporary = `${file}.${process.pid}.tmp`;
    writeFileSync(temporary, body, { mode: 0o600 });
    renameSync(temporary, file);
  };

  try {
    // The exclusive create is what makes two simultaneous starts deterministic.
    closeSync(openSync(file, 'wx', 0o600));
  } catch (err) {
    if (err?.code !== 'EEXIST') throw err;
    // Someone created it between the check and here.
    return { ok: false, pid: existing?.pid, startedAt: existing?.startedAt };
  }

  write();

  const beat = setInterval(() => {
    try {
      write();
    } catch {
      // A disk problem must not take the bot down; the lock simply stops being
      // refreshed and the next start treats it as abandoned, which is correct.
    }
  }, HEARTBEAT_MS);
  beat.unref?.();

  let released = false;
  return {
    ok: true,
    release() {
      if (released) return;
      released = true;
      clearInterval(beat);
      // Only remove a lock that is still ours, so a late shutdown cannot delete
      // the lock of the instance that replaced us.
      const current = readLock(file);
      if (current && current.pid !== process.pid) return;
      try {
        unlinkSync(file);
      } catch {
        /* already gone */
      }
    },
  };
}

/**
 * The message to print when another instance holds the lock.
 *
 * It names the process and the folder, because "already running" without either is
 * a puzzle when the other instance is in a different terminal window.
 */
export function describeConflict({ pid, startedAt } = {}) {
  const when = Number.isFinite(startedAt) ? ` (started ${new Date(startedAt).toLocaleString()})` : '';
  return (
    `PRISM is already running as process ${pid ?? '(unknown)'}${when} in this folder.\n` +
    'Two copies would both answer Discord, so a message could be actioned twice.\n' +
    'Stop the other one first. This process will keep the dashboard up but will not connect.'
  );
}
