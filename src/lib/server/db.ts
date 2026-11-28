// SPDX-License-Identifier: LicenseRef-Tweakable
// Copyright (c) Tweakable - https://tweakable.app/license
//==============================================================================
// db.ts - the app's own SQLite database (data.db), on node:sqlite.
//
// The app's database, owned by the app and reshaped with the assistant -
// distinct from the core's own core.db. node:sqlite is built into the bundled
// node, so there is no native module to rebuild.
//
// data.db lives in the app folder, so the whole app - code + data - stays one
// movable folder. The app's main process (electron/main.cjs) starts this server
// with TWEAKABLE_APP_DIR, which the core sets to the app folder. Without it
// (`vite preview`, a bare `node build`, a run without the core), the working
// directory is used.
//
// getDbClient(context) is the single choke point every query goes through: the
// transaction's connection inside runInTransaction, the shared one otherwise
// (dbUtils.ts takes care of the turns).
//==============================================================================

import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import type { ContextServer } from './context';

let db: DatabaseSync | null = null;

/**
 * Numbered, forward-only migrations, each run once in order and recorded in
 * _migrations. A new migration takes the next id.
 */
const MIGRATIONS = [
  {
    id: 2,
    name: 'initial_schema',
    sql: `
      -- Small app state as key -> text value: the UI layout (JSON), the language, the time zone, the
      -- welcome flag. Kept here rather than in localStorage, which is keyed by origin and the app gets a
      -- fresh loopback port at each launch.
      CREATE TABLE settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      -- One row per alarm. trigger_at = the absolute instant it fires, in unix SECONDS (UTC), so a DST /
      -- clock / time zone change never moves a stored alarm. acknowledged_at = unix seconds the user
      -- acknowledged it, NULL = not acknowledged. An alarm is PENDING (must ring / be shown) iff
      -- trigger_at <= now AND acknowledged_at IS NULL - that query is the whole never-miss guarantee
      -- (see alarmsService.ts). description = optional free text ('' = none). recurrence = the rule JSON
      -- ('' = one-shot; see lib/common/recurrence.ts): a recurring alarm is ONE row whose trigger_at
      -- always holds its NEXT (or current past-due) occurrence.
      CREATE TABLE alarms (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        trigger_at INTEGER NOT NULL,
        acknowledged_at INTEGER,
        recurrence TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX idx_alarms_trigger_at ON alarms(trigger_at);
    `,
  },
];

/**
 * The app folder that holds data.db: TWEAKABLE_APP_DIR (set by the core), else
 * the working directory (a run without the core starts the server from the app
 * folder).
 */
function appDataDir(): string {
  return process.env.TWEAKABLE_APP_DIR || process.cwd();
}

/**
 * Open the database and run pending migrations. Lazily called on first query.
 */
function open(): DatabaseSync {
  const file = path.join(appDataDir(), 'data.db');
  const database = new DatabaseSync(file);
  // busy_timeout: another process may hold the file's write lock for a moment
  // (a second copy of the app, a backup tool): wait up to 5 s for it instead of
  // failing at once with "database is locked" (node:sqlite's default timeout is
  // 0). It is what lets BEGIN IMMEDIATE wait its turn (dbUtils.ts).
  database.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  runMigrations(database);
  return database;
}

/**
 * The db connection to use for a query: the transaction's inside
 * runInTransaction(), otherwise the shared one (opened, and migrated, on first
 * use).
 */
export function getDbClient(context: ContextServer): DatabaseSync {
  const tx = context.getTransactionalDbClient();
  if (tx) return tx;
  if (!db) db = open();
  return db;
}

/**
 * Close the shared connection (the next query opens it again). For tests that
 * delete their throwaway database folder afterwards: Windows refuses to delete
 * a file that is still open.
 */
export function closeDb(): void {
  db?.close();
  db = null;
}

/**
 * Apply any migrations whose id is newer than the last one recorded.
 */
function runMigrations(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS _migrations (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at INTEGER NOT NULL
    );
  `);
  const row = database.prepare('SELECT MAX(id) AS max FROM _migrations').get() as {
    max: number | null;
  } | null;
  const current = row?.max ?? 0;
  for (const migration of MIGRATIONS) {
    if (migration.id <= current) continue;
    database.exec('BEGIN');
    try {
      database.exec(migration.sql);
      database
        .prepare('INSERT INTO _migrations (id, name, applied_at) VALUES (?, ?, ?)')
        .run(migration.id, migration.name, Date.now());
      database.exec('COMMIT');
    } catch (err) {
      try {
        database.exec('ROLLBACK');
      } catch {
        // Nothing to roll back - surface the original error.
      }
      throw err;
    }
  }
}
