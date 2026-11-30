import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const backendRoot = fileURLToPath(new URL('../', import.meta.url));
const sql = file => readFileSync(new URL(file, import.meta.url), 'utf8');

// Each entry upgrades the database from the previous version to `version`.
const migrations = [
  { version: 1, sql: sql('./schema.sql') },
  { version: 2, sql: sql('./migrations/002-staff-and-client-email.sql') }
];
export const SCHEMA_VERSION = migrations.at(-1).version;

export function initializeDatabase(db) {
  // Apply pending migrations atomically and preserve existing records.
  db.exec('BEGIN IMMEDIATE');
  try {
    const version = db.prepare('PRAGMA user_version').get().user_version;
    if (!Number.isInteger(version) || version < 0 || version > SCHEMA_VERSION) {
      throw new Error(`Unsupported database schema version: ${version}`);
    }
    for (const migration of migrations.filter(m => m.version > version)) {
      db.exec(migration.sql);
      db.exec(`PRAGMA user_version = ${migration.version}`);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function openDatabase(filename = process.env.DATABASE_PATH ?? './data/invoices.db') {
  if (typeof filename !== 'string' || filename.trim() === '') {
    throw new Error('DATABASE_PATH must not be empty.');
  }
  const target = filename === ':memory:' ? filename : resolve(backendRoot, filename);
  if (target !== ':memory:') mkdirSync(dirname(target), { recursive: true });
  const db = new DatabaseSync(target);
  try {
    db.exec('PRAGMA foreign_keys = ON');
    db.exec('PRAGMA busy_timeout = 5000');
    db.exec('PRAGMA journal_mode = WAL');
    initializeDatabase(db);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
