import type { DatabaseSync as DatabaseSyncT } from 'node:sqlite';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

// Loaded via require so bundler-based test runners don't try to resolve the builtin.
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
export type DB = DatabaseSyncT;

export function openDb(file: string): DB {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS cards (
      id TEXT PRIMARY KEY,
      user TEXT NOT NULL,
      added INTEGER NOT NULL,
      data TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS cards_by_user ON cards(user, added);
    CREATE TABLE IF NOT EXISTS photos (
      id TEXT PRIMARY KEY,
      user TEXT NOT NULL,
      created INTEGER NOT NULL,
      jpeg BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS calls (
      month TEXT PRIMARY KEY,
      n INTEGER NOT NULL
    );
  `);
  return db;
}
