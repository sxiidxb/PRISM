/**
 * Persistence backends.
 *
 * The bot keeps one in-memory model (`Store`) with a synchronous API, so every
 * caller can read config without awaiting a query. Persistence sits behind this
 * small interface instead:
 *
 *   load()          -> snapshot object, or null when nothing is stored yet
 *   save(changes)   -> persist only the changed top-level collections
 *   describe()      -> a short label for logs
 *
 * Two implementations exist. JsonBackend is the default and writes one atomic
 * file. PostgresBackend stores one row per collection and is chosen whenever
 * DATABASE_URL is set. Nothing above this layer knows which one is in use.
 */

export class JsonBackend {
  #fs;
  #fsp;
  #path;

  constructor(file) {
    this.file = file;
    this.#path = null;
  }

  async #modules() {
    if (!this.#fs) {
      this.#fs = await import('node:fs');
      this.#fsp = await import('node:fs/promises');
      this.#path = (await import('node:path')).default;
    }
    return { fs: this.#fs, fsp: this.#fsp, path: this.#path };
  }

  describe() {
    return `JSON file ${this.file}`;
  }

  async load() {
    const { fs } = await this.#modules();
    try {
      return JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch (err) {
      if (err.code !== 'ENOENT') {
        // A corrupt file must not take the bot down; the caller logs and starts
        // from defaults. The bad file stays on disk for recovery.
        throw err;
      }
      return null;
    }
  }

  async save(changes) {
    const { fsp, path } = await this.#modules();
    // JSON has no cheap partial write, so the caller passes the whole snapshot
    // as `changes` when this backend is active.
    const snapshot = changes.__full ?? changes;
    await fsp.mkdir(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify(snapshot, null, 2), 'utf8');
    await fsp.rename(tmp, this.file);
  }
}

/**
 * PostgreSQL backend.
 *
 * One row per top-level collection in `prism_state`, each holding JSONB. This
 * keeps saves small and partial: a busy server with 20,000 cases does not
 * rewrite the guild config on every moderation action. Row-per-collection can
 * be split into row-per-entity later without touching callers, because they
 * only ever see `load` and `save`.
 *
 * The `pg` driver is imported lazily and listed under optionalDependencies, so
 * a JSON-only deployment never needs it installed.
 */
export class PostgresBackend {
  constructor(connectionString, { table = 'prism_state' } = {}) {
    this.connectionString = connectionString;
    this.table = table;
    this.pool = null;
  }

  describe() {
    // Never log the connection string; it contains the password.
    return `PostgreSQL (${this.table})`;
  }

  async #connect() {
    if (this.pool) return this.pool;

    let pg;
    try {
      pg = await import('pg');
    } catch {
      throw new Error(
        'DATABASE_URL is set but the "pg" package is not installed. Run: npm install pg',
      );
    }

    const Pool = pg.default?.Pool ?? pg.Pool;
    this.pool = new Pool({
      connectionString: this.connectionString,
      // Hosted databases usually need TLS. Local sockets reject it, so the URL
      // decides: sslmode=require turns it on.
      ssl: /sslmode=require/.test(this.connectionString) ? { rejectUnauthorized: false } : undefined,
      max: 5,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
    });

    // A pool error after a drop must not crash the process. The next query
    // reconnects, and the store's dirty set retries the failed write.
    this.pool.on?.('error', () => {});

    try {
      await this.pool.query(`
        create table if not exists ${this.table} (
          key text primary key,
          value jsonb not null,
          updated_at timestamptz not null default now()
        )
      `);
    } catch (err) {
      // Never leak the connection string, which holds the password.
      const reason = String(err?.message ?? err).replace(this.connectionString, '[redacted]');
      await this.pool.end().catch(() => {});
      this.pool = null;
      throw new Error(`Could not reach PostgreSQL: ${reason}`);
    }

    return this.pool;
  }

  async load() {
    const pool = await this.#connect();
    const { rows } = await pool.query(`select key, value from ${this.table}`);
    if (!rows.length) return null;

    const snapshot = {};
    for (const row of rows) snapshot[row.key] = row.value;
    return snapshot;
  }

  async save(changes) {
    const pool = await this.#connect();
    const entries = Object.entries(changes).filter(([key]) => key !== '__full');
    if (!entries.length) return;

    // One statement per collection, sent in a single transaction so a crash
    // mid-save cannot leave half the state updated.
    const client = await pool.connect();
    try {
      await client.query('begin');
      for (const [key, value] of entries) {
        await client.query(
          `insert into ${this.table} (key, value, updated_at)
           values ($1, $2::jsonb, now())
           on conflict (key) do update
             set value = excluded.value, updated_at = now()`,
          [key, JSON.stringify(value)],
        );
      }
      await client.query('commit');
    } catch (err) {
      await client.query('rollback').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  async close() {
    await this.pool?.end().catch(() => {});
    this.pool = null;
  }
}

/**
 * Pick a backend from the environment. DATABASE_URL wins; otherwise the JSON
 * file stays in charge, which is what the current deployment uses.
 */
export function createBackend({ databaseUrl, dataFile }) {
  if (databaseUrl) return new PostgresBackend(databaseUrl);
  return new JsonBackend(dataFile);
}
