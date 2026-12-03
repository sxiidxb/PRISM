# Database

PRISM keeps all state behind one small interface (`src/data/backend.js`), so the
storage engine is a deployment choice rather than a code change.

| `DATABASE_URL` | Backend | Use it when |
| --- | --- | --- |
| empty | JSON file at `DATA_DIR/prism.json` | one bot process, small to medium servers |
| set | PostgreSQL | several instances, or you want point-in-time backups |

## Using PostgreSQL

1. Install the driver, which is optional so JSON-only deployments stay small:
   ```
   npm install pg
   ```
2. Set the connection string:
   ```
   DATABASE_URL=postgres://user:password@host:5432/prism?sslmode=require
   ```
3. Start the bot. It creates the table on first run:
   ```sql
   create table if not exists prism_state (
     key text primary key,
     value jsonb not null,
     updated_at timestamptz not null default now()
   );
   ```

Nothing else changes: the dashboard, commands and handlers all read and write
through the same `Store`.

If the database cannot be reached at startup, the bot stops with a clear message
instead of starting empty. That is deliberate: an empty start would make the
first save write defaults over real data.

## What is stored, and how much is written

One row per collection, not one row per entity:

`guilds`, `cases`, `audit`, `requests`, `levels`, `websitePosts`,
`modmailThreads`, `tickets`, `tasks`, `giveaways`, `meta`

A save writes only the collections that changed, inside one transaction. So a
moderation action rewrites the `cases` row and nothing else, even if the server
also holds fifty thousand audit rows.

This is the reason the store tracks a dirty set instead of saving everything:
with the JSON backend the whole file is rewritten anyway, but with PostgreSQL a
partial write is the difference between a few kilobytes and tens of megabytes
per action.

## Migrating from the JSON file

There is no automatic copy yet, because the shapes are identical and a wrong
migration is worse than a manual one. To move an existing install:

1. Stop the bot so the JSON file is complete.
2. Start once with `DATABASE_URL` set, to create the table.
3. Insert the file's top-level keys as rows:

   ```js
   // node --input-type=module -e "..."
   import { readFileSync } from 'node:fs';
   import pg from 'pg';
   const data = JSON.parse(readFileSync('./data/prism.json', 'utf8'));
   const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
   for (const [key, value] of Object.entries(data)) {
     await pool.query(
       `insert into prism_state (key, value) values ($1, $2::jsonb)
        on conflict (key) do update set value = excluded.value`,
       [key, JSON.stringify(value)],
     );
   }
   await pool.end();
   ```

4. Keep the JSON file until you are satisfied the new data looks right.

## Backups

- JSON: copy `DATA_DIR/prism.json`. Write is atomic (temp file then rename), so
  a copy taken at any moment is a complete file.
- PostgreSQL: `pg_dump` works normally. The table is plain JSONB.

## Testing

`node scripts/test-backend.mjs` checks the PostgreSQL backend against a stub
driver: one row per collection, partial writes, upserts, transactions and load.
When `pg` is installed it also opens a real pool against a closed port, to prove
an unreachable database fails with a readable message and never prints the
password; without `pg` that one check is skipped, because a JSON-only install is
a valid deployment. Run it after changing SQL in `backend.js`.
