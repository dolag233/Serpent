import path from 'node:path';

import { columnsFor, hasTable } from './lenient-columns';
import { normalizeSearchText } from './search-query';
import { sqliteAllInChunks, sqliteRunInChunks } from './sqlite-in';

export interface MutationSqliteStatement {
  all(...parameters: unknown[]): unknown[];
  get(...parameters: unknown[]): unknown;
  run(...parameters: unknown[]): { changes: number };
}

export interface MutationSqliteConnection {
  inTransaction?: boolean;
  primaryConnection?: { inTransaction?: boolean };
  pragma(source: string, options?: { simple?: boolean }): unknown;
  prepare(sql: string): MutationSqliteStatement;
  transaction<T>(fn: () => T): () => T;
}

export interface SearchIndexPathUpdater {
  updatePathOnly(assetId: string, newRelativeFilePath: string): void;
}

/**
 * Lightweight FTS5 content-table path updater for pure move / folder-move /
 * trash / intact-restore mutations where tags, descriptions, author, source URL,
 * file extension, byte size, availability, and revision ID are unchanged.
 *
 * Avoids 3 SELECT queries per asset (`assets JOIN revisions`, `ai_content`,
 * `human_asset_tags UNION ai_asset_tags`) and skips FTS5 trigram re-tokenization
 * altogether when neither `filename` nor `folder_path` changed. Falls back to
 * full `fallbackSync` whenever `asset_search_index` has no existing row for the
 * asset or lacks the expected schema columns.
 */
export function createSearchIndexPathUpdater(
  connection: MutationSqliteConnection,
  fallbackSync: (assetId: string) => void,
): SearchIndexPathUpdater {
  const tablePresent = hasTable(connection as never, 'asset_search_index');
  const columns = tablePresent
    ? columnsFor(connection as never, 'asset_search_index')
    : new Set<string>();
  if (!tablePresent || !columns.has('filename') || !columns.has('folder_path')) {
    return {
      updatePathOnly(assetId: string): void {
        fallbackSync(assetId);
      },
    };
  }

  const updateStmt = connection.prepare(
    `UPDATE asset_search_index
        SET filename = ?, folder_path = ?
      WHERE asset_id = ?
        AND (filename != ? OR folder_path != ?)`,
  );
  const existsStmt = connection.prepare(
    'SELECT 1 AS present FROM asset_search_index WHERE asset_id = ? LIMIT 1',
  );

  return {
    updatePathOnly(assetId: string, newRelativeFilePath: string): void {
      const filename = normalizeSearchText(path.posix.basename(newRelativeFilePath));
      const dir = path.posix.dirname(newRelativeFilePath);
      const folderPath = normalizeSearchText(dir === '.' ? '' : dir);
      const updated = updateStmt.run(filename, folderPath, assetId, filename, folderPath);
      if (updated.changes === 0 && existsStmt.get(assetId) === undefined) {
        fallbackSync(assetId);
      }
    },
  };
}

const VERIFIED_REVISION_FK_COLUMNS = new Map<string, ReadonlySet<string>>([
  ['revisions', new Set(['parent_revision_id'])],
  ['revision_artifacts', new Set(['revision_id'])],
  ['ai_asset_tags', new Set(['revision_id'])],
  ['ai_content', new Set(['revision_id'])],
  ['jobs', new Set(['revision_id'])],
]);

const VERIFIED_ASSET_SEQUENCE_FK_COLUMNS = new Map<string, ReadonlySet<string>>([
  ['asset_sequence_frames', new Set(['sequence_id'])],
]);

const VERIFIED_ASSET_FK_COLUMNS = new Map<string, ReadonlySet<string>>([
  ['revisions', new Set(['asset_id'])],
  ['human_asset_tags', new Set(['asset_id'])],
  ['ai_asset_tags', new Set(['asset_id'])],
  ['asset_metadata', new Set(['asset_id'])],
  ['collections', new Set(['cover_asset_id'])],
  ['collection_assets', new Set(['asset_id'])],
  ['asset_search_index', new Set(['asset_id'])],
  ['ai_content', new Set(['asset_id'])],
  ['jobs', new Set(['asset_id'])],
  ['linked_ignored_assets', new Set(['asset_id'])],
  ['asset_color_space_overrides', new Set(['asset_id'])],
  ['asset_sequences', new Set(['primary_asset_id'])],
  ['asset_sequence_frames', new Set(['asset_id'])],
  ['plugin_derived_fields', new Set(['asset_id'])],
  ['asset_auto_analysis_suppression', new Set(['asset_id'])],
  ['plugin_asset_data', new Set(['asset_id'])],
]);

const cascadeEligibilityCache = new WeakMap<
  object,
  { tableCount: number; schemaVersion: number; eligible: boolean }
>();

function underlyingPrimaryObject(connection: MutationSqliteConnection): object {
  return (connection.primaryConnection as object | undefined) ?? connection;
}

function isConnectionInTransaction(connection: MutationSqliteConnection): boolean {
  if (connection.primaryConnection && typeof connection.primaryConnection.inTransaction === 'boolean') {
    return connection.primaryConnection.inTransaction;
  }
  return Boolean(connection.inTransaction);
}

function canUseFastAssetDeleteCascade(connection: MutationSqliteConnection): boolean {
  const key = underlyingPrimaryObject(connection);
  const schemaVer = Number(connection.pragma('schema_version', { simple: true }) ?? -1);
  const tables = connection
    .prepare(
      `SELECT name FROM sqlite_master
        WHERE type = 'table'
          AND name NOT LIKE 'sqlite_%'
          AND name NOT LIKE 'asset_search%'`,
    )
    .all() as Array<{ name: string }>;

  const cached = cascadeEligibilityCache.get(key);
  if (cached && cached.tableCount === tables.length && cached.schemaVersion === schemaVer) {
    return cached.eligible;
  }

  let eligible = true;
  for (const { name } of tables) {
    if (!/^[A-Za-z0-9_]+$/u.test(name)) {
      eligible = false;
      break;
    }
    const fks = connection.pragma(`foreign_key_list("${name}")`) as Array<{
      table: string;
      from: string;
    }>;
    for (const fk of fks) {
      const targetTable = fk.table.toLowerCase();
      const fromColumn = fk.from.toLowerCase();
      if (targetTable === 'assets') {
        const allowed = VERIFIED_ASSET_FK_COLUMNS.get(name.toLowerCase());
        if (!allowed?.has(fromColumn)) {
          eligible = false;
          break;
        }
      } else if (targetTable === 'revisions') {
        const allowed = VERIFIED_REVISION_FK_COLUMNS.get(name.toLowerCase());
        if (!allowed?.has(fromColumn)) {
          eligible = false;
          break;
        }
      } else if (targetTable === 'asset_sequences') {
        const allowed = VERIFIED_ASSET_SEQUENCE_FK_COLUMNS.get(name.toLowerCase());
        if (!allowed?.has(fromColumn)) {
          eligible = false;
          break;
        }
      }
    }
    if (!eligible) break;
  }

  cascadeEligibilityCache.set(key, {
    tableCount: tables.length,
    schemaVersion: schemaVer,
    eligible,
  });
  return eligible;
}

function tableHasAnyRow(
  connection: MutationSqliteConnection,
  table: string,
  whereClause = '',
  params: readonly unknown[] = [],
): boolean {
  if (!hasTable(connection as never, table)) return false;
  return (
    connection
      .prepare(`SELECT 1 AS present FROM ${table} ${whereClause} LIMIT 1`)
      .get(...params) !== undefined
  );
}

/**
 * Batch-deletes `assetIds` and all referencing child rows in a single atomic
 * transaction using indexed predicates instead of letting SQLite's generic FK
 * cascade perform O(N) full-table scans per deleted asset across unindexed
 * `revisions.parent_revision_id`, `ai_asset_tags.revision_id`, `ai_content.revision_id`,
 * and `jobs.revision_id` columns (1,105ms -> <25ms for 100 assets at 100k scale).
 *
 * Explicitly cascades 2-level `asset_sequences -> asset_sequence_frames` rows
 * so surviving frames of a dissolved sequence are never orphaned as hidden
 * members (`position > 0`) while `foreign_keys` is temporarily suspended.
 */
export function deleteAssetsCascadeBatch(input: {
  connection: MutationSqliteConnection;
  libraryId: string;
  assetIds: readonly string[];
  beforeDeleteInTx?: () => void;
}): void {
  const { connection, libraryId, assetIds, beforeDeleteInTx } = input;
  if (assetIds.length === 0) return;

  if (isConnectionInTransaction(connection) || !canUseFastAssetDeleteCascade(connection)) {
    connection.transaction(() => {
      beforeDeleteInTx?.();
      sqliteRunInChunks({
        connection,
        values: assetIds,
        buildSql: (placeholders) => `DELETE FROM assets WHERE asset_id IN (${placeholders})`,
      });
    })();
    return;
  }

  const fkWasEnabled = Boolean(connection.pragma('foreign_keys', { simple: true }));
  if (fkWasEnabled) {
    connection.pragma('foreign_keys = OFF');
  }
  try {
    connection.transaction(() => {
      // Capture and dissolve all affected image sequences (including 2-level
      // asset_sequences -> asset_sequence_frames cascade) BEFORE beforeDeleteInTx
      // can delete asset_sequences headers without cascading frames under FK=OFF.
      const hasSequenceFrames = tableHasAnyRow(connection, 'asset_sequence_frames');
      const hasSequences = tableHasAnyRow(connection, 'asset_sequences');
      if (hasSequenceFrames || hasSequences) {
        const affectedSequenceIds = new Set<string>();
        if (hasSequenceFrames) {
          for (const row of sqliteAllInChunks<string, { sequence_id: string }>({
            connection,
            values: assetIds,
            buildSql: (placeholders) =>
              `SELECT DISTINCT sequence_id FROM asset_sequence_frames WHERE asset_id IN (${placeholders})`,
          })) {
            affectedSequenceIds.add(row.sequence_id);
          }
        }
        if (hasSequences) {
          for (const row of sqliteAllInChunks<string, { sequence_id: string }>({
            connection,
            values: assetIds,
            buildSql: (placeholders) =>
              `SELECT sequence_id FROM asset_sequences WHERE primary_asset_id IN (${placeholders})`,
          })) {
            affectedSequenceIds.add(row.sequence_id);
          }
        }
        if (affectedSequenceIds.size > 0) {
          const seqIds = [...affectedSequenceIds];
          if (hasSequenceFrames) {
            sqliteRunInChunks({
              connection,
              values: seqIds,
              buildSql: (placeholders) =>
                `DELETE FROM asset_sequence_frames WHERE sequence_id IN (${placeholders})`,
            });
          }
          if (hasSequences) {
            sqliteRunInChunks({
              connection,
              values: seqIds,
              buildSql: (placeholders) =>
                `DELETE FROM asset_sequences WHERE sequence_id IN (${placeholders})`,
            });
          }
        }
        if (hasSequenceFrames) {
          sqliteRunInChunks({
            connection,
            values: assetIds,
            buildSql: (placeholders) =>
              `DELETE FROM asset_sequence_frames WHERE asset_id IN (${placeholders})`,
          });
        }
      }

      beforeDeleteInTx?.();

      const revisionIds = hasTable(connection as never, 'revisions')
        ? sqliteAllInChunks<string, { revision_id: string }>({
            connection,
            values: assetIds,
            buildSql: (placeholders) =>
              `SELECT revision_id FROM revisions WHERE asset_id IN (${placeholders})`,
          }).map((row) => row.revision_id)
        : [];

      if (revisionIds.length > 0) {
        if (hasTable(connection as never, 'revision_artifacts')) {
          sqliteRunInChunks({
            connection,
            values: revisionIds,
            buildSql: (placeholders) =>
              `DELETE FROM revision_artifacts WHERE revision_id IN (${placeholders})`,
          });
        }
        if (tableHasAnyRow(connection, 'revisions', 'WHERE parent_revision_id IS NOT NULL')) {
          sqliteRunInChunks({
            connection,
            values: revisionIds,
            buildSql: (placeholders) =>
              `UPDATE revisions SET parent_revision_id = NULL WHERE parent_revision_id IN (${placeholders})`,
          });
        }
        if (tableHasAnyRow(connection, 'jobs', 'WHERE asset_id IS NULL AND revision_id IS NOT NULL')) {
          sqliteRunInChunks({
            connection,
            values: revisionIds,
            buildSql: (placeholders) =>
              `UPDATE jobs SET revision_id = NULL WHERE asset_id IS NULL AND revision_id IN (${placeholders})`,
          });
        }
      }

      const coreIndexedAssetTables = [
        'human_asset_tags',
        'ai_asset_tags',
        'asset_metadata',
        'collection_assets',
        'asset_search_index',
        'ai_content',
        'jobs',
      ] as const;
      for (const table of coreIndexedAssetTables) {
        if (!hasTable(connection as never, table)) continue;
        sqliteRunInChunks({
          connection,
          values: assetIds,
          buildSql: (placeholders) =>
            `DELETE FROM ${table} WHERE asset_id IN (${placeholders})`,
        });
      }

      const sparseIndexedAssetTables = [
        'linked_ignored_assets',
        'asset_color_space_overrides',
        'asset_auto_analysis_suppression',
      ] as const;
      for (const table of sparseIndexedAssetTables) {
        if (!tableHasAnyRow(connection, table)) continue;
        sqliteRunInChunks({
          connection,
          values: assetIds,
          buildSql: (placeholders) =>
            `DELETE FROM ${table} WHERE asset_id IN (${placeholders})`,
        });
      }

      if (tableHasAnyRow(connection, 'collections', 'WHERE cover_asset_id IS NOT NULL')) {
        sqliteRunInChunks({
          connection,
          values: assetIds,
          buildSql: (placeholders) =>
            `UPDATE collections SET cover_asset_id = NULL WHERE cover_asset_id IN (${placeholders})`,
        });
      }

      for (const pluginTable of ['plugin_derived_fields', 'plugin_asset_data'] as const) {
        if (!tableHasAnyRow(connection, pluginTable)) continue;
        const hasCrossLibraryRows = tableHasAnyRow(
          connection,
          pluginTable,
          'WHERE library_id != ?',
          [libraryId],
        );
        if (hasCrossLibraryRows) {
          sqliteRunInChunks({
            connection,
            values: assetIds,
            buildSql: (placeholders) =>
              `DELETE FROM ${pluginTable} WHERE asset_id IN (${placeholders})`,
          });
        } else {
          sqliteRunInChunks({
            connection,
            values: assetIds,
            buildSql: (placeholders) =>
              `DELETE FROM ${pluginTable} WHERE library_id = ? AND asset_id IN (${placeholders})`,
            bind: (chunk) => [libraryId, ...chunk],
          });
        }
      }

      if (hasTable(connection as never, 'revisions')) {
        sqliteRunInChunks({
          connection,
          values: assetIds,
          buildSql: (placeholders) =>
            `DELETE FROM revisions WHERE asset_id IN (${placeholders})`,
        });
      }

      sqliteRunInChunks({
        connection,
        values: assetIds,
        buildSql: (placeholders) =>
          `DELETE FROM assets WHERE asset_id IN (${placeholders})`,
      });
    })();
  } finally {
    if (fkWasEnabled) {
      connection.pragma('foreign_keys = ON');
    }
  }
}
