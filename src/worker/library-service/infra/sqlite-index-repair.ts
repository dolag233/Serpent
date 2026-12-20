import { statfsSync, statSync } from 'node:fs';
import path from 'node:path';

import type { DatabaseConnection } from './domain-models-and-errors';

function isCorruptIndexError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error &&
    typeof error.code === 'string' && error.code.startsWith('SQLITE_CORRUPT');
}

function quoteIdentifier(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

/** Repair explicit indexes whose root pages cannot be read even by REINDEX. */
export function repairDamagedExplicitIndexes(connection: DatabaseConnection, databasePath: string): void {
  if (!connection.unsafeMode) throw new Error('SQLite defensive mode cannot be managed.');
  const space = statfsSync(path.dirname(databasePath));
  const required = statSync(databasePath).size * 2 + 32 * 1024 * 1024;
  if (space.bavail * space.bsize < required) throw new Error('Insufficient space for index repair.');

  const indexes = connection.prepare(`
    SELECT name, sql FROM sqlite_schema
     WHERE type = 'index' AND sql IS NOT NULL AND rootpage > 0
     ORDER BY name
  `).all() as Array<{ name: string; sql: string }>;
  const damaged: typeof indexes = [];
  for (const index of indexes) {
    try {
      connection.exec(`REINDEX ${quoteIdentifier(index.name)}`);
    } catch (error) {
      if (!isCorruptIndexError(error) || !/^CREATE\s+(?:UNIQUE\s+)?INDEX\s/iu.test(index.sql)) throw error;
      damaged.push(index);
    }
  }
  if (damaged.length === 0) throw new Error('No repairable explicit indexes were found.');

  // Detach only unreadable index roots. Recreating the indexes and the schema
  // edits share one transaction, so a failed table scan rolls back the change.
  connection.unsafeMode(true);
  try {
    connection.transaction(() => {
      connection.pragma('writable_schema = ON');
      const removeIndex = connection.prepare("DELETE FROM sqlite_schema WHERE type = 'index' AND name = ? AND sql IS NOT NULL");
      for (const index of damaged) removeIndex.run(index.name);
      connection.pragma('writable_schema = RESET');
      for (const index of damaged) connection.prepare(index.sql).run();
    }).immediate();
  } finally {
    connection.pragma('writable_schema = OFF');
    connection.unsafeMode(false);
  }
  // Reclaim detached index pages and validate the complete database afterward.
  connection.exec('VACUUM');
}

export { isCorruptIndexError };
