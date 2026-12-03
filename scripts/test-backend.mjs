/**
 * Dev-only: prove the PostgreSQL backend's contract without a real database.
 * Usage: node scripts/test-backend.mjs
 *
 * The `pg` driver is replaced with a small in-memory stub that understands the
 * exact SQL the backend issues. This cannot prove a live database accepts the
 * statements, but it does prove the backend's logic: one row per collection,
 * partial saves, transaction use, and a clean load.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Store } from '../src/store.js';
import { JsonBackend, PostgresBackend, createBackend } from '../src/data/backend.js';

let passed = 0;
const ok = (label) => {
  passed += 1;
  console.log(`  ok  ${label}`);
};

// ------------------------------------------------------------------ stub

/** A tiny stand-in for a pg Pool that records every query it is given. */
function makeStubPool() {
  const rows = new Map();
  const log = [];

  const client = {
    query: async (sql, params = []) => {
      log.push({ sql: sql.trim().replace(/\s+/g, ' '), params });
      const head = sql.trim().toLowerCase();

      if (head.startsWith('insert into')) {
        const [key, value] = params;
        rows.set(key, JSON.parse(value));
        return { rows: [] };
      }
      if (head.startsWith('select key, value')) {
        return { rows: [...rows].map(([key, value]) => ({ key, value })) };
      }
      return { rows: [] };
    },
    release: () => {},
  };

  return {
    log,
    rows,
    connect: async () => client,
    query: client.query,
    end: async () => {},
  };
}

// Attach the stub to a backend without touching its class API.
const backend = new PostgresBackend('postgres://user:secret@localhost/db');
backend.pool = makeStubPool();

// ---------------------------------------------------------------- tests

console.log('postgres backend');
{
  assert.match(backend.describe(), /PostgreSQL/);
  assert.ok(!backend.describe().includes('secret'), 'connection string is never logged');
  ok('describe() hides the connection string');
}

{
  const loaded = await backend.load();
  assert.equal(loaded, null, 'empty table loads as null');
  ok('an empty database loads as null');
}

{
  await backend.save({ guilds: { 1: { id: '1' } }, meta: { caseCounter: 3 } });

  const inserts = backend.pool.log.filter((entry) => entry.sql.startsWith('insert into'));
  assert.equal(inserts.length, 2, 'one insert per changed collection');
  const keys = [...backend.pool.rows.keys()].sort();
  assert.deepEqual(keys, ['guilds', 'meta'], 'each collection is its own row');
  ok('a save writes one row per collection');
}

{
  const loaded = await backend.load();
  assert.deepEqual(loaded.guilds, { 1: { id: '1' } }, 'guild config round-trips');
  assert.equal(loaded.meta.caseCounter, 3, 'meta round-trips');
  ok('load returns what was saved');
}

{
  // Saving only one collection must not touch the others.
  backend.pool.log.length = 0;
  await backend.save({ cases: [{ id: 1 }] });
  const inserts = backend.pool.log.filter((entry) => entry.sql.startsWith('insert into'));
  assert.equal(inserts.length, 1, 'only the dirty collection is written');
  assert.equal(inserts[0].params[0], 'cases');
  ok('a partial save writes only what changed');
}

{
  const upsert = backend.pool.log.find((entry) => entry.sql.startsWith('insert into'));
  assert.match(upsert.sql, /on conflict \(key\) do update/, 'uses an upsert, not insert-only');
  assert.match(upsert.sql, /\$2::jsonb/, 'casts the payload to jsonb');
  ok('writes are upserts so a second save updates the row');
}

{
  // A transaction wraps the whole save.
  const statements = backend.pool.log.map((entry) => entry.sql);
  assert.ok(statements.includes('begin'), 'save opens a transaction');
  assert.ok(statements.includes('commit'), 'save commits');
  ok('a save is transactional');
}

{
  const dir = mkdtempSync(path.join(tmpdir(), 'prism-backend-'));
  const file = path.join(dir, 'prism.json');
  const jsonStore = new Store(file, { backend: new JsonBackend(file) });
  await jsonStore.loadAsync();
  jsonStore.getGuild('77').modules.shield = false;
  jsonStore.touchGuild('77');
  await jsonStore.flush();

  const reread = new Store(file);
  await reread.loadAsync();
  assert.equal(reread.getGuild('77').modules.shield, false, 'JSON backend still persists');
  ok('the JSON backend keeps working unchanged');

  rmSync(dir, { recursive: true, force: true });
}

{
  const withDb = createBackend({ databaseUrl: 'postgres://x', dataFile: 'ignored.json' });
  const withoutDb = createBackend({ databaseUrl: '', dataFile: 'x.json' });
  assert.ok(withDb instanceof PostgresBackend, 'DATABASE_URL selects Postgres');
  assert.ok(withoutDb instanceof JsonBackend, 'no DATABASE_URL keeps JSON');
  ok('the environment picks the backend');
}

{
  // A database that cannot be reached must fail loudly and hide the password,
  // rather than starting empty and overwriting real data on the first save.
  // `pg` is an optional dependency, so skip when a JSON-only install lacks it.
  const hasPg = await import('pg').then(() => true).catch(() => false);

  if (!hasPg) {
    console.log('  --  skipped the live connection check: "pg" is not installed');
  } else {
    const unreachable = new PostgresBackend('postgres://user:sup3rsecret@127.0.0.1:59999/db');
    let message = '';
    try {
      await unreachable.load();
    } catch (err) {
      message = err.message;
    }
    assert.ok(message, 'an unreachable database throws');
    assert.match(message, /Could not reach PostgreSQL/);
    assert.ok(!message.includes('sup3rsecret'), 'password never appears in the error');
    assert.equal(unreachable.pool, null, 'the pool is reset so a retry is clean');
    await unreachable.close();
    ok('an unreachable database fails loudly and hides the password');
  }
}

{
  // The store refuses to start on a database failure, but tolerates a missing
  // JSON file, because that is a legitimate first run.
  const dbStore = new Store(path.join(tmpdir(), 'prism-never.json'), {
    databaseUrl: 'postgres://user:sup3rsecret@127.0.0.1:59999/db',
  });
  await assert.rejects(() => dbStore.loadAsync(), /pg.*not installed|Could not reach PostgreSQL/);
  ok('a database failure stops the bot from starting empty');

  const fresh = new Store(path.join(mkdtempSync(path.join(tmpdir(), 'prism-fresh-')), 'p.json'));
  await fresh.loadAsync();
  assert.deepEqual(Object.keys(fresh.data.guilds), [], 'a first run starts empty');
  ok('a missing JSON file still counts as a clean first run');
}

console.log(`\n${passed} checks passed.`);
