import { randomUUID } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
} from 'node:fs';
import path from 'node:path';

import { isSqliteEngineUnavailableError } from '../../../shared/protocol/errors';
import { isCorruptIndexError, repairDamagedExplicitIndexes } from './sqlite-index-repair';
import { classifyLibraryStorage, type LibraryStorageKind } from '../../network-storage';
import {
  backfillContextualSearchContent,
  closeIgnoringFailure,
  hasCanonicalMigrationHistoryThrough,
  hasSchemaObject,
  migrateDatabase,
  openConfiguredDatabase,
  readLibraryIdentity,
  schemaVersion,
  SUPPORTED_SCHEMA_VERSION,
  verifyDatabase,
  verifyMigrationHistory,
  verifyOpenableSchema,
} from './database-migrations';
import {
  type DatabaseConnection,
  type LibraryServiceOptions,
} from './domain-models-and-errors';
import {
  databaseBackupPath,
  databasePath,
  realFileExists,
} from './process-and-fs-runtime';
import {
  CONTEXTUAL_SUBSTRING_SEARCH_SCHEMA_SQL,
  MEDIA_JOB_STATUS_COUNT_KINDS_SQL,
  MEDIA_JOB_STATUS_COUNT_STATUSES_SQL,
} from './sql-schemas';

export interface CatalogFreshness {
  libraryId: string;
  schemaVersion: number;
  browseSequence: number;
  librarySequence: number;
  assetCount: number;
  metadataCount: number;
  aiContentCount: number;
  tagLinkCount: number;
}

const CORE_REQUIRED_SALVAGE_TABLES = [
  'managed_folders',
  'linked_folders',
  'assets',
  'revisions',
  'tags',
  'human_asset_tags',
  'ai_asset_tags',
  'asset_metadata',
  'ai_content',
  'collections',
  'collection_assets',
  'smart_collections',
] as const;

const OPTIONAL_SALVAGE_TABLES = [
  'linked_folder_rules',
  'trashed_managed_folders',
  'linked_ignored_assets',
  'explicit_ignored_paths',
  'extension_ignored_formats',
  'asset_color_space_overrides',
  'asset_sequences',
  'asset_sequence_frames',
  'entity_appearances',
  'folder_custom_covers',
  'plugin_derived_fields',
  'plugin_asset_data',
  'media_queue_control',
  'asset_auto_analysis_suppression',
] as const;

export function isFtsVirtualTableCorruptionError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const code = 'code' in error && typeof error.code === 'string' ? error.code : '';
  if (code === 'SQLITE_CORRUPT_VTAB') return true;
  if (
    (code === 'SQLITE_CORRUPT' || code.startsWith('SQLITE_CORRUPT_')) &&
    /vtable|fts5|asset_search|malformed/iu.test(error.message)
  ) {
    return true;
  }
  return false;
}

function tableColumnNames(connection: DatabaseConnection, tableName: string): string[] {
  if (!/^[A-Za-z0-9_]+$/u.test(tableName)) return [];
  if (!hasSchemaObject(connection, tableName)) return [];
  const rows = connection
    .prepare(`PRAGMA table_info("${tableName}")`)
    .all() as Array<{ name?: unknown }>;
  return rows
    .map((row) => (typeof row.name === 'string' ? row.name : ''))
    .filter((name) => /^[A-Za-z0-9_]+$/u.test(name));
}

function checkFtsAssetSearchIntegrity(connection: DatabaseConnection): boolean {
  if (!hasSchemaObject(connection, 'asset_search')) return true;
  try {
    connection.exec("INSERT INTO asset_search(asset_search, rank) VALUES('integrity-check', 1)");
    return true;
  } catch {
    return false;
  }
}

export function rebuildFtsAssetSearchInPlace(connection: DatabaseConnection): void {
  const version = schemaVersion(connection);
  if (version < 6 || !hasSchemaObject(connection, 'asset_search_index')) return;
  try {
    if (hasSchemaObject(connection, 'asset_search')) {
      connection.exec("INSERT INTO asset_search(asset_search) VALUES('rebuild')");
      if (checkFtsAssetSearchIntegrity(connection)) return;
    }
  } catch {
    // Fall through to full FTS5 virtual-table drop & recreate when shadow pages
    // or trigger definitions are too damaged for an in-place FTS5 'rebuild'.
  }

  if (version < 18) return;

  try {
    connection.exec(CONTEXTUAL_SUBSTRING_SEARCH_SCHEMA_SQL);
  } catch {
    // When FTS5 shadow B-tree pages are damaged, `DROP TABLE asset_search` can
    // fail inside xDestroy. Purge the corrupted FTS5 catalog entries directly
    // and reopen/reset schema cache before recreating the derived FTS5 table.
    connection.pragma('writable_schema = ON');
    try {
      connection
        .prepare(
          `DELETE FROM sqlite_master
            WHERE name IN ('asset_search_index_ai', 'asset_search_index_ad', 'asset_search_index_au')
               OR name LIKE 'asset_search%'`,
        )
        .run();
    } finally {
      connection.pragma('writable_schema = RESET');
    }
    connection.exec(`
      CREATE TABLE IF NOT EXISTS asset_search_index (
        asset_id TEXT PRIMARY KEY REFERENCES assets(asset_id) ON DELETE CASCADE,
        filename TEXT NOT NULL DEFAULT '',
        tags TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        source_url TEXT NOT NULL DEFAULT '',
        author TEXT NOT NULL DEFAULT '',
        folder_path TEXT NOT NULL DEFAULT '',
        metadata_text TEXT NOT NULL DEFAULT ''
      );
    `);
    connection.exec(CONTEXTUAL_SUBSTRING_SEARCH_SCHEMA_SQL);
  }

  backfillContextualSearchContent(connection);
  connection.exec("INSERT INTO asset_search(asset_search) VALUES('rebuild')");
}

function cleanupStaleBackupTemps(libraryPath: string): void {
  const backupsDir = path.join(libraryPath, '.serpent', 'backups');
  try {
    for (const entry of readdirSync(backupsDir)) {
      if (entry.startsWith('.library.db.tmp')) {
        rmSync(path.join(backupsDir, entry), { force: true });
      }
    }
  } catch {
    // Best-effort cleanup when backups directory does not exist yet.
  }
}

function preserveSafetySnapshot(libraryPath: string, tag: string): string | undefined {
  const primaryPath = databasePath(libraryPath);
  if (!realFileExists(primaryPath)) return undefined;
  const quarantineDir = path.join(libraryPath, '.serpent', 'corrupt-backup');
  mkdirSync(quarantineDir, { recursive: true });
  const snapshotBase = path.join(
    quarantineDir,
    `library.db.${tag}-${Date.now()}-${randomUUID()}.db`,
  );
  try {
    copyFileSync(primaryPath, snapshotBase);
    for (const suffix of ['-wal', '-shm', '-journal'] as const) {
      const sidecar = `${primaryPath}${suffix}`;
      if (realFileExists(sidecar)) {
        try {
          copyFileSync(sidecar, `${snapshotBase}${suffix}`);
        } catch {
          // Best-effort sidecar snapshot.
        }
      }
    }
    return snapshotBase;
  } catch {
    return undefined;
  }
}

function safeScalarCount(connection: DatabaseConnection, sql: string, ...params: unknown[]): number {
  try {
    const row = connection.prepare(sql).get(...params) as { value?: unknown } | undefined;
    const num = Number(row?.value ?? 0);
    return Number.isFinite(num) && num >= 0 ? num : 0;
  } catch {
    return 0;
  }
}

export function readCatalogFreshness(
  sqliteFilePath: string,
  busyTimeoutMs?: number,
): CatalogFreshness | undefined {
  if (!realFileExists(sqliteFilePath)) return undefined;
  let connection: DatabaseConnection | undefined;
  try {
    connection = openConfiguredDatabase(sqliteFilePath, busyTimeoutMs, { readonly: true });
    const version = schemaVersion(connection);
    if (version <= 0) return undefined;
    if (version > SUPPORTED_SCHEMA_VERSION) {
      if (!hasCanonicalMigrationHistoryThrough(connection, SUPPORTED_SCHEMA_VERSION)) {
        return undefined;
      }
    } else {
      verifyMigrationHistory(connection, version);
    }
    const library = readLibraryIdentity(connection, { skipQuickCheck: true });
    const browseSequence = hasSchemaObject(connection, 'browse_change_sequence')
      ? safeScalarCount(
          connection,
          'SELECT sequence AS value FROM browse_change_sequence WHERE library_id = ?',
          library.library_id,
        )
      : 0;
    const librarySequence = hasSchemaObject(connection, 'library_change_sequence')
      ? safeScalarCount(
          connection,
          'SELECT sequence AS value FROM library_change_sequence WHERE library_id = ?',
          library.library_id,
        )
      : 0;
    const assetCount = hasSchemaObject(connection, 'assets')
      ? safeScalarCount(connection, 'SELECT COUNT(*) AS value FROM assets')
      : 0;
    const metadataCount = hasSchemaObject(connection, 'asset_metadata')
      ? safeScalarCount(connection, 'SELECT COUNT(*) AS value FROM asset_metadata')
      : 0;
    const aiContentCount = hasSchemaObject(connection, 'ai_content')
      ? safeScalarCount(connection, 'SELECT COUNT(*) AS value FROM ai_content')
      : 0;
    const tagLinkCount =
      (hasSchemaObject(connection, 'human_asset_tags')
        ? safeScalarCount(connection, 'SELECT COUNT(*) AS value FROM human_asset_tags')
        : 0) +
      (hasSchemaObject(connection, 'ai_asset_tags')
        ? safeScalarCount(connection, 'SELECT COUNT(*) AS value FROM ai_asset_tags')
        : 0);
    return {
      libraryId: library.library_id,
      schemaVersion: version,
      browseSequence,
      librarySequence,
      assetCount,
      metadataCount,
      aiContentCount,
      tagLinkCount,
    };
  } catch {
    return undefined;
  } finally {
    closeIgnoringFailure(connection);
  }
}

/**
 * Positive when `left` carries strictly newer user catalog work than `right`;
 * 0 when equivalent; negative when `right` is newer.
 */
export function compareCatalogFreshness(left: CatalogFreshness, right: CatalogFreshness): number {
  if (left.libraryId === right.libraryId) {
    if (left.browseSequence !== right.browseSequence) {
      return left.browseSequence - right.browseSequence;
    }
    const leftRichness =
      left.assetCount + left.metadataCount + left.aiContentCount + left.tagLinkCount;
    const rightRichness =
      right.assetCount + right.metadataCount + right.aiContentCount + right.tagLinkCount;
    if (leftRichness !== rightRichness) {
      return leftRichness - rightRichness;
    }
    if (left.librarySequence !== right.librarySequence) {
      return left.librarySequence - right.librarySequence;
    }
  }
  return left.schemaVersion - right.schemaVersion;
}

function bestValidBackupFreshness(
  libraryPath: string,
  busyTimeoutMs?: number,
): CatalogFreshness | undefined {
  let best: CatalogFreshness | undefined;
  for (const slot of [1, 2] as const) {
    const candidate = readCatalogFreshness(databaseBackupPath(libraryPath, slot), busyTimeoutMs);
    if (!candidate) continue;
    if (!best || compareCatalogFreshness(candidate, best) > 0) {
      best = candidate;
    }
  }
  return best;
}

/**
 * Full health probe used after `openLibraryPrimary` fails. Unlike the old
 * readonly `quick_check(1)` probe, this verifies secondary B-tree indexes
 * (`integrity_check(1)`), writable journal/WAL pragma activation, and FTS5
 * external-content consistency so a broken index, FTS5 desync, or truncated
 * WAL sidecar never traps the user in a permanent `LIBRARY_CORRUPT` lockout.
 */
export function primaryDatabaseNeedsRecovery(input: {
  libraryPath: string;
  busyTimeoutMs?: number;
  storageKindOverride?: LibraryStorageKind;
}): boolean {
  const filename = databasePath(input.libraryPath);
  if (!realFileExists(filename)) return true;

  let roConnection: DatabaseConnection | undefined;
  try {
    roConnection = openConfiguredDatabase(filename, input.busyTimeoutMs, {
      readonly: true,
    });
    if (roConnection.pragma('integrity_check(1)', { simple: true }) !== 'ok') {
      return true;
    }
    verifyOpenableSchema(roConnection);
  } catch (error) {
    if (isSqliteEngineUnavailableError(error)) return false;
    return true;
  } finally {
    closeIgnoringFailure(roConnection);
  }

  let rwConnection: DatabaseConnection | undefined;
  try {
    const storageKind =
      input.storageKindOverride ?? classifyLibraryStorage(input.libraryPath);
    rwConnection = openConfiguredDatabase(filename, input.busyTimeoutMs, {
      storageKind,
    });
    if (!checkFtsAssetSearchIntegrity(rwConnection)) {
      return true;
    }
    return false;
  } catch (error) {
    if (isSqliteEngineUnavailableError(error)) return false;
    return true;
  } finally {
    closeIgnoringFailure(rwConnection);
  }
}

function hasCanonicalOpenableHeader(
  sqliteFilePath: string,
  busyTimeoutMs?: number,
): boolean {
  if (!realFileExists(sqliteFilePath)) return false;
  let connection: DatabaseConnection | undefined;
  try {
    connection = openConfiguredDatabase(sqliteFilePath, busyTimeoutMs, {
      readonly: true,
    });
    if (!hasSchemaObject(connection, 'schema_migrations') || !hasSchemaObject(connection, 'library')) {
      return false;
    }
    const version = schemaVersion(connection);
    if (version <= 0) return false;
    if (version <= SUPPORTED_SCHEMA_VERSION) {
      verifyMigrationHistory(connection, version);
    }
    const rows = connection
      .prepare('SELECT library_id, display_name FROM library ORDER BY library_id LIMIT 2')
      .all() as Array<{ library_id?: unknown; display_name?: unknown }>;
    return (
      rows.length === 1 &&
      typeof rows[0]?.library_id === 'string' &&
      rows[0].library_id.length > 0 &&
      typeof rows[0]?.display_name === 'string' &&
      rows[0].display_name.length > 0
    );
  } catch {
    return false;
  } finally {
    closeIgnoringFailure(connection);
  }
}

function rebuildVolatileQueueTablesInPlace(connection: DatabaseConnection): void {
  if (hasSchemaObject(connection, 'library_write_leases')) {
    connection.prepare('DELETE FROM library_write_leases').run();
  }
  if (hasSchemaObject(connection, 'library_job_leases')) {
    connection.prepare('DELETE FROM library_job_leases').run();
  }
  if (
    hasSchemaObject(connection, 'media_job_status_counts') &&
    hasSchemaObject(connection, 'jobs')
  ) {
    connection.transaction(() => {
      connection.prepare('DELETE FROM media_job_status_counts').run();
      connection.exec(`
        INSERT INTO media_job_status_counts (library_id, status, count)
        SELECT library_id, status, COUNT(*)
          FROM jobs
         WHERE kind IN (${MEDIA_JOB_STATUS_COUNT_KINDS_SQL})
           AND status IN (${MEDIA_JOB_STATUS_COUNT_STATUSES_SQL})
           AND (error_code IS NULL OR error_code <> 'ASSET_IGNORED')
         GROUP BY library_id, status;
      `);
    })();
  }
}

/**
 * Tier 1: Non-destructive in-place SQLite repair for libraries damaged by an
 * interrupted AI analysis exit or abrupt process kill (FTS5 `asset_search`
 * desync/corruption, secondary B-tree index corruption, stale leases/counters,
 * or corrupt WAL/journal sidecars). Preserves 100% of user assets, folders,
 * collections, tags, ratings, descriptions, and completed AI results.
 */
export function tryRepairPrimaryDatabaseInPlace(input: {
  libraryPath: string;
  busyTimeoutMs?: number;
  storageKindOverride?: LibraryStorageKind;
  diagnose?: (scope: string, error: unknown, context?: Record<string, unknown>) => void;
}): boolean {
  const primaryPath = databasePath(input.libraryPath);
  if (!realFileExists(primaryPath)) return false;
  cleanupStaleBackupTemps(input.libraryPath);

  const storageKind =
    input.storageKindOverride ?? classifyLibraryStorage(input.libraryPath);
  const backupFreshness = bestValidBackupFreshness(input.libraryPath, input.busyTimeoutMs);

  let strippedSidecars = false;
  let safetySnapshot: string | undefined;
  if (!hasCanonicalOpenableHeader(primaryPath, input.busyTimeoutMs)) {
    const hasSidecars = (['-wal', '-shm', '-journal'] as const).some((suffix) =>
      realFileExists(`${primaryPath}${suffix}`),
    );
    if (!hasSidecars) return false;
    safetySnapshot = preserveSafetySnapshot(input.libraryPath, 'pre-sidecar-strip');
    for (const suffix of ['-wal', '-shm', '-journal'] as const) {
      try {
        rmSync(`${primaryPath}${suffix}`, { force: true });
      } catch {
        // Best-effort sidecar cleanup.
      }
    }
    strippedSidecars = true;
    if (!hasCanonicalOpenableHeader(primaryPath, input.busyTimeoutMs)) {
      return false;
    }
  } else {
    safetySnapshot = preserveSafetySnapshot(input.libraryPath, 'pre-inplace-repair');
  }

  let connection: DatabaseConnection | undefined;
  try {
    try {
      connection = openConfiguredDatabase(primaryPath, input.busyTimeoutMs, {
        storageKind,
      });
    } catch (openError) {
      closeIgnoringFailure(connection);
      connection = undefined;
      if (strippedSidecars) throw openError;
      const hasSidecars = (['-wal', '-shm', '-journal'] as const).some((suffix) =>
        realFileExists(`${primaryPath}${suffix}`),
      );
      if (!hasSidecars) throw openError;
      for (const suffix of ['-wal', '-shm', '-journal'] as const) {
        rmSync(`${primaryPath}${suffix}`, { force: true });
      }
      strippedSidecars = true;
      connection = openConfiguredDatabase(primaryPath, input.busyTimeoutMs, {
        storageKind,
      });
    }

    if (strippedSidecars && backupFreshness) {
      const postStripFreshness = readCatalogFreshness(primaryPath, input.busyTimeoutMs);
      if (
        postStripFreshness &&
        compareCatalogFreshness(backupFreshness, postStripFreshness) > 0
      ) {
        closeIgnoringFailure(connection);
        connection = undefined;
        return false;
      }
    }

    try {
      connection.exec('REINDEX;');
    } catch (error) {
      if (!safetySnapshot || !isCorruptIndexError(error)) throw error;
      repairDamagedExplicitIndexes(connection, primaryPath);
    }
    rebuildFtsAssetSearchInPlace(connection);
    rebuildVolatileQueueTablesInPlace(connection);

    if (connection.pragma('integrity_check(1)', { simple: true }) !== 'ok') {
      return false;
    }
    if (!checkFtsAssetSearchIntegrity(connection)) {
      return false;
    }
    verifyOpenableSchema(connection);
    if (storageKind === 'local') {
      try {
        connection.pragma('wal_checkpoint(TRUNCATE)');
      } catch {
        // Non-fatal if not in WAL mode.
      }
    }
    connection.close();
    connection = undefined;
    return true;
  } catch (error) {
    input.diagnose?.('library.recovery.inplace-repair-failed', error, {
      libraryPath: input.libraryPath,
    });
    return false;
  } finally {
    closeIgnoringFailure(connection);
  }
}

/**
 * Tier 2: Metadata-preserving catalog salvage when B-tree page corruption in
 * volatile tables (`jobs`, `asset_search_data`, `revision_artifacts`, etc.)
 * prevents in-place `integrity_check(1)` repair, and either no valid backup
 * exists or the primary holds strictly fresher user catalog work whose core
 * catalog tables are still completely readable.
 */
export function trySalvageCatalogFromDamagedPrimary(input: {
  libraryPath: string;
  busyTimeoutMs?: number;
  storageKindOverride?: LibraryStorageKind;
  migrationOptions?: Pick<
    LibraryServiceOptions,
    'afterSchemaMigrationTransactionBegin' | 'beforeSchemaMigrationTransaction'
  >;
  diagnose?: (scope: string, error: unknown, context?: Record<string, unknown>) => void;
}): boolean {
  const primaryPath = databasePath(input.libraryPath);
  if (!realFileExists(primaryPath)) return false;
  if (!hasCanonicalOpenableHeader(primaryPath, input.busyTimeoutMs)) return false;

  const primaryFreshness = readCatalogFreshness(primaryPath, input.busyTimeoutMs);
  if (!primaryFreshness) return false;
  if (primaryFreshness.schemaVersion !== SUPPORTED_SCHEMA_VERSION) return false;

  const backupFreshness = bestValidBackupFreshness(input.libraryPath, input.busyTimeoutMs);
  if (backupFreshness && compareCatalogFreshness(backupFreshness, primaryFreshness) >= 0) {
    // A verified backup is already at least as fresh as the damaged primary;
    // prefer the standard verified backup restore slot.
    return false;
  }

  const serpentPath = path.join(input.libraryPath, '.serpent');
  const stagePath = path.join(serpentPath, `.library.db.salvage-${randomUUID()}.tmp`);
  const quarantineDir = path.join(serpentPath, 'corrupt-backup');
  const quarantinePath = path.join(
    quarantineDir,
    `library.db.primary-${Date.now()}-${randomUUID()}.db`,
  );
  const storageKind =
    input.storageKindOverride ?? classifyLibraryStorage(input.libraryPath);

  let source: DatabaseConnection | undefined;
  let target: DatabaseConnection | undefined;
  try {
    source = openConfiguredDatabase(primaryPath, input.busyTimeoutMs, {
      readonly: true,
    });
    const libraryRow = source
      .prepare('SELECT library_id, display_name, created_at FROM library LIMIT 1')
      .get() as { library_id: string; display_name: string; created_at: string } | undefined;
    if (!libraryRow?.library_id || !libraryRow.display_name) return false;

    const requiredTableRows = new Map<string, Array<Record<string, unknown>>>();
    for (const tableName of CORE_REQUIRED_SALVAGE_TABLES) {
      if (!hasSchemaObject(source, tableName)) return false;
      // Every core catalog table must read cleanly; if any core table throws
      // SQLITE_CORRUPT mid-scan, abort salvage rather than silently dropping
      // part of the user's assets/tags/collections.
      const rows = source.prepare(`SELECT * FROM "${tableName}"`).all() as Array<
        Record<string, unknown>
      >;
      requiredTableRows.set(tableName, rows);
    }

    const optionalTableRows = new Map<string, Array<Record<string, unknown>>>();
    for (const tableName of OPTIONAL_SALVAGE_TABLES) {
      if (!hasSchemaObject(source, tableName)) continue;
      try {
        const rows = source.prepare(`SELECT * FROM "${tableName}"`).all() as Array<
          Record<string, unknown>
        >;
        optionalTableRows.set(tableName, rows);
      } catch {
        // Optional auxiliary table unreadable; skip without blocking core catalog salvage.
      }
    }

    let readyArtifacts: Array<Record<string, unknown>> = [];
    if (hasSchemaObject(source, 'revision_artifacts')) {
      try {
        readyArtifacts = source
          .prepare("SELECT * FROM revision_artifacts WHERE status = 'ready'")
          .all() as Array<Record<string, unknown>>;
      } catch {
        readyArtifacts = [];
      }
    }

    let recoverableAiJobs: Array<Record<string, unknown>> = [];
    if (hasSchemaObject(source, 'jobs')) {
      try {
        recoverableAiJobs = source
          .prepare(
            `SELECT * FROM jobs
              WHERE kind IN ('ai.image.analysis', 'ai.video.analysis')
                AND status IN ('queued', 'running', 'paused')`,
          )
          .all() as Array<Record<string, unknown>>;
      } catch {
        recoverableAiJobs = [];
      }
    }

    target = openConfiguredDatabase(stagePath, input.busyTimeoutMs, {
      storageKind,
    });
    migrateDatabase(target, true, input.migrationOptions);

    const insertRows = (
      conn: DatabaseConnection,
      tableName: string,
      rows: ReadonlyArray<Record<string, unknown>>,
    ): void => {
      if (rows.length === 0) return;
      const targetCols = tableColumnNames(conn, tableName);
      if (targetCols.length === 0) return;
      const sample = rows[0]!;
      const sharedCols = targetCols.filter((col) => Object.prototype.hasOwnProperty.call(sample, col));
      if (sharedCols.length === 0) return;
      const quotedCols = sharedCols.map((col) => `"${col}"`).join(', ');
      const placeholders = sharedCols.map(() => '?').join(', ');
      const stmt = conn.prepare(
        `INSERT OR IGNORE INTO "${tableName}" (${quotedCols}) VALUES (${placeholders})`,
      );
      for (const row of rows) {
        stmt.run(...sharedCols.map((col) => row[col] ?? null));
      }
    };

    target.pragma('foreign_keys = OFF');
    try {
      target.transaction(() => {
        target!
          .prepare(
            'INSERT INTO library (library_id, display_name, created_at) VALUES (?, ?, ?)',
          )
          .run(
            libraryRow.library_id,
            libraryRow.display_name,
            libraryRow.created_at || new Date().toISOString(),
          );

        for (const tableName of CORE_REQUIRED_SALVAGE_TABLES) {
          insertRows(target!, tableName, requiredTableRows.get(tableName) ?? []);
        }
        for (const tableName of OPTIONAL_SALVAGE_TABLES) {
          insertRows(target!, tableName, optionalTableRows.get(tableName) ?? []);
        }
        insertRows(target!, 'revision_artifacts', readyArtifacts);
        insertRows(target!, 'jobs', recoverableAiJobs);

        // Remove any orphaned rows referencing a missing revision/asset/folder
        // before re-enabling foreign keys.
        const fkViolations = target!.pragma('foreign_key_check') as Array<{
          table?: string;
          rowid?: number;
        }>;
        for (const violation of fkViolations) {
          if (
            typeof violation.table === 'string' &&
            /^[A-Za-z0-9_]+$/u.test(violation.table) &&
            typeof violation.rowid === 'number'
          ) {
            target!
              .prepare(`DELETE FROM "${violation.table}" WHERE rowid = ?`)
              .run(violation.rowid);
          }
        }
        const remainingViolations = target!.pragma('foreign_key_check') as unknown[];
        if (Array.isArray(remainingViolations) && remainingViolations.length > 0) {
          throw new Error(
            `Catalog salvage retained ${remainingViolations.length} unresolved foreign-key violation(s).`,
          );
        }

        target!.prepare('DELETE FROM asset_search_index').run();
        backfillContextualSearchContent(target!);
        target!.exec("INSERT INTO asset_search(asset_search) VALUES('rebuild')");

        if (hasSchemaObject(target!, 'library_change_sequence')) {
          target!
            .prepare(
              'UPDATE library_change_sequence SET sequence = MAX(sequence, ?) WHERE library_id = ?',
            )
            .run(primaryFreshness.librarySequence + 1, libraryRow.library_id);
        }
        if (hasSchemaObject(target!, 'browse_change_sequence')) {
          target!
            .prepare(
              'UPDATE browse_change_sequence SET sequence = MAX(sequence, ?) WHERE library_id = ?',
            )
            .run(primaryFreshness.browseSequence + 1, libraryRow.library_id);
        }
      })();
    } finally {
      target.pragma('foreign_keys = ON');
    }

    rebuildVolatileQueueTablesInPlace(target);
    verifyDatabase(target);
    if (target.pragma('integrity_check(1)', { simple: true }) !== 'ok') {
      throw new Error('Salvaged database failed integrity_check.');
    }
    if (!checkFtsAssetSearchIntegrity(target)) {
      throw new Error('Salvaged database failed FTS5 integrity-check.');
    }
    if (storageKind === 'local') {
      try {
        target.pragma('wal_checkpoint(TRUNCATE)');
      } catch {
        // Non-fatal.
      }
    }
    target.close();
    target = undefined;
    source.close();
    source = undefined;

    mkdirSync(quarantineDir, { recursive: true });
    if (existsSync(primaryPath)) {
      renameSync(primaryPath, quarantinePath);
    }
    for (const suffix of ['-wal', '-shm', '-journal'] as const) {
      rmSync(`${primaryPath}${suffix}`, { force: true });
    }
    renameSync(stagePath, primaryPath);
    for (const suffix of ['-wal', '-shm', '-journal'] as const) {
      rmSync(`${stagePath}${suffix}`, { force: true });
    }
    return true;
  } catch (error) {
    closeIgnoringFailure(target);
    closeIgnoringFailure(source);
    for (const suffix of ['', '-wal', '-shm', '-journal'] as const) {
      try {
        rmSync(`${stagePath}${suffix}`, { force: true });
      } catch {
        // Best-effort stage cleanup.
      }
    }
    if (!existsSync(primaryPath) && existsSync(quarantinePath)) {
      try {
        renameSync(quarantinePath, primaryPath);
      } catch {
        // Best-effort rollback.
      }
    }
    input.diagnose?.('library.recovery.catalog-salvage-failed', error, {
      libraryPath: input.libraryPath,
    });
    return false;
  }
}
