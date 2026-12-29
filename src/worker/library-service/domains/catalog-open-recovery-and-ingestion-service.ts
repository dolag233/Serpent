import { normalizeAbsolutePath, targetLibraryPath } from '../../library-rules';
import { Database, type DatabaseConnection, type ImportSourceEntry, type LibraryRow, LibraryServiceError, type OpenLibrary, type OpenReconciliationTask, REGENERABLE_DIRECTORIES, REQUIRED_DIRECTORIES, serviceError, type TransferCancelState } from '../infra/domain-models-and-errors';
import path from 'node:path';
import { assertNameWithinFsLimit, copyFileExclusive, createProgressThrottle, databaseBackupPath, databasePath, directoryExists, readGitignoreText, realDirectoryExists, realFileExists, sameSourceSnapshot, sha256AndContentFingerprintFileAtPath, sha256FileAtPath, sourceSnapshot, transferCheckpoint } from '../infra/process-and-fs-runtime';
import { accessSync, closeSync, constants, copyFileSync, createWriteStream, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmSync, statfsSync, type Stats, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { backfillDominantSaturation, backfillTrashedFromTombstoneIds, closeIgnoringFailure, createDirectoryLayout, migrateDatabase, openConfiguredDatabase, schemaVersion, schemaVersionProbe, SUPPORTED_SCHEMA_VERSION, verifyDatabase, verifyOpenableSchema } from '../infra/database-migrations';
import { primaryDatabaseNeedsRecovery, tryRepairPrimaryDatabaseInPlace, trySalvageCatalogFromDamagedPrimary } from '../infra/database-self-heal';
import { removePathWithSyncRetry, renamePathWithRetry } from '../../windows-fs-retry';
import { cleanFilename, countRecoverableAssetFiles, DOWNLOAD_TIMEOUT_MS, extensionForContentType, filenameFromUrl, isAlwaysIgnoredAssetPath, MAX_DOWNLOAD_BYTES, MAX_DOWNLOAD_REDIRECTS, parseContentDispositionFilename, prohibitedIpAddress, sanitizedUrlDiagnosticError, sanitizedUrlForDiagnostic } from '../infra/media-and-url-utils';
import { LibraryWriteCoordinator } from '../../library-write-coordinator';
import { parseGitignore } from '../../gitignore';
import { interruptUnfinishedPluginJobs } from '../../plugin-job-repository';
import { classifyLibraryStorage, type LibraryStorageKind } from '../../network-storage';
import { clearMigrationFailure, MAX_MIGRATION_ATTEMPTS, readMigrationFailure, recordMigrationFailure } from '../../schema-failure';
import { isIP } from 'node:net';
import { lookup as dnsLookup } from 'node:dns/promises';
import { tmpdir } from 'node:os';
import { defaultPinnedHttpTransport, type PinnedHttpTransport, type ResolvedAddress } from '../../secure-http-download';
import { filenameMatchesRemoteContentType, normalizeRemoteContentType, RemoteMediaMagicProbe, remoteMediaValidationFailure } from '../../remote-media-validation';
import { isImportConflictPlan } from '../../../shared/import-outcome';
import { LibraryServiceState } from '../service-core';
import { isOnlineAssetExtension, ONLINE_SHORTCUT_IMPORT_EXTENSIONS } from '../../../shared/media-formats';
import { convertShortcutBufferToOnlineDescriptor } from '../../online/online-worker-helpers';
import { hashInMemoryBuffer } from '../../import-pipeline-fastpath';
import { ImportSourceFailurePause, isSkippableImportSourceFailure, type SkippedImportSource, skippedImportSourceFromError } from '../../import-source-failure';
import type { DeleteProgressEvent, FileBatchProgressEvent, ExportProgressEvent, ImportProgressEvent, InternalLibrarySummary } from '../../../shared/protocol/responses';
import type { AssetSummary } from '../../../shared/asset-types';
import type { LibraryServiceHost } from '../service-host';

export interface CatalogOpenRecoveryPublic {
  createLibrary(input: {
    displayName: string;
    selectedParentPath: string;
    /** 内部用于「从同步远端恢复库身份」：默认随机生成。 */
    libraryId?: string;
  }): InternalLibrarySummary;
  openLibrary(selectedLibraryPath: string, options?: { replaceExisting?: boolean }): InternalLibrarySummary;
  getRecoveryReportPath(libraryId: string): string;
  openLibraryReadOnly(selectedLibraryPath: string): InternalLibrarySummary;
  renameLibrary(input: { libraryId: string; displayName: string }): InternalLibrarySummary;
  saveAssetFromUrl(input: {
    libraryId: string;
    targetFolderId?: string;
    sourcePageUrl?: string;
    mediaUrl: string;
    mediaType?: string;
  }): Promise<{ asset: AssetSummary; duplicate?: true }>;
  saveAssetFromFile(input: {
    libraryId: string;
    targetFolderId?: string;
    sourcePageUrl?: string;
    mediaUrl?: string;
    stagedFilePath: string;
    contentType: string;
    filename: string;
  }): Promise<{ asset: AssetSummary; duplicate?: true }>;
}

export interface CatalogOpenRecoveryInternal {
  reconcileDefaultIgnoredAssets(openLibrary: OpenLibrary, task: OpenReconciliationTask): Promise<void>;
  recoverOperationHistoryTransitions(openLibrary: OpenLibrary): void;
  isDatabaseRecoveryFailure(error: unknown): boolean;
  canAttemptDatabaseRecovery(libraryPath: string): boolean;
  primaryDatabaseIsDamaged(libraryPath: string): boolean;
  validateDatabaseBackup(backupPath: string, libraryPath: string, slot: 1 | 2): boolean;
  restoreDatabaseBackup(libraryPath: string, backupPath: string): void;
  rescueLibraryFromAssets(libraryPath: string, primaryFailure: unknown): { reportPath?: string; recoveredAssetCount: number };
  attachRecoveryNotice(summary: InternalLibrarySummary, recovery: NonNullable<InternalLibrarySummary['recovery']>): InternalLibrarySummary;
  reuseOrRejectDuplicateCatalog(input: {
    libraryId: string;
    canonicalPath: string;
    connection: DatabaseConnection;
    replaceExisting?: boolean;
  }): InternalLibrarySummary | undefined;
  adoptWritableOpenLibrary(input: {
    connection: DatabaseConnection;
    library: LibraryRow;
    canonicalPath: string;
    serpentPath: string;
    networkStorage?: boolean;
    storageKind?: LibraryStorageKind;
    libraryVersion?: number;
    supportedSchemaVersion?: number;
    migrationStuck?: boolean;
    startServices: boolean;
    replaceExisting?: boolean;
  }): InternalLibrarySummary;
  assertNetworkLinkedFoldersAvailable(connection: DatabaseConnection, networkStorage: boolean): void;
  openLibraryPrimary(selectedLibraryPath: string, options?: { replaceExisting?: boolean }): InternalLibrarySummary;
  resolvePublicDownloadTarget(url: URL): Promise<ResolvedAddress>;
  nextImportProgressSequence(importId: string, phase: ImportProgressEvent['phase']): number;
  emitProgress(event: ExportProgressEvent | ImportProgressEvent | DeleteProgressEvent | FileBatchProgressEvent): void;
  emitManagedImportProgress(importId: string, phase: ImportProgressEvent['phase'], filesProcessed: number, totalFiles: number, bytesProcessed: number, totalBytes: number): void;
  emitLinkedFolderImportProgress(importId: string, phase: ImportProgressEvent['phase'], filesProcessed: number, totalFiles: number, bytesProcessed: number, totalBytes: number): void;
  emitDeleteProgress(event: Omit<DeleteProgressEvent, 'type'>): void;
  stageOneImportSourceEntry(input: {
    openLibrary: OpenLibrary;
    entry: ImportSourceEntry;
    stagedPath: string;
    skipContentHash: boolean;
    batchSize?: number;
  }): ImportSourceEntry;
  finishClipboardMoveSource(entry: ImportSourceEntry, destinationPath: string): boolean;
  stageImportSourceEntries(input: {
    openLibrary: OpenLibrary;
    entries: ImportSourceEntry[];
    stagePath: string;
    skipContentHash: boolean;
    onStagedEntry?: (processedCount: number, bytesProcessed: number) => void;
    importId?: string;
    totalFiles: number;
    totalBytes: number;
    cancelState?: TransferCancelState;
    yieldCheckpoints?: boolean;
    skipRemainingSourceFailures?: boolean;
    stageNameOffset?: number;
    skipped?: SkippedImportSource[];
  }): ImportSourceEntry[] | Promise<ImportSourceEntry[]>;
}

export const catalogOpenRecoveryDomain: CatalogOpenRecoveryPublic & CatalogOpenRecoveryInternal & ThisType<LibraryServiceHost> = {
  createLibrary(this: LibraryServiceHost, input: {
    displayName: string;
    selectedParentPath: string;
    /** 内部用于「从同步远端恢复库身份」：默认随机生成。 */
    libraryId?: string;
  }): InternalLibrarySummary {
    let finalPath: string;
    try {
      finalPath = targetLibraryPath(input.selectedParentPath, input.displayName);
    } catch (error) {
      throw serviceError(error, 'INVALID_LIBRARY_PATH');
    }

    const displayName = path.basename(finalPath);
    const parentPath = path.dirname(finalPath);
    try {
      if (!directoryExists(parentPath)) throw new LibraryServiceError('INVALID_LIBRARY_PATH');
      accessSync(parentPath, constants.W_OK);
    } catch (error) {
      throw serviceError(error, 'LIBRARY_NOT_WRITABLE');
    }
    if (existsSync(finalPath)) throw new LibraryServiceError('LIBRARY_ALREADY_EXISTS');

    const partialPath = path.join(parentPath, `.serpent-create-${randomUUID()}.partial`);
    let connection: DatabaseConnection | undefined;
    let renamed = false;

    try {
      mkdirSync(partialPath);
      createDirectoryLayout(partialPath);
      connection = openConfiguredDatabase(
        databasePath(partialPath),
        this.options.sqliteBusyTimeoutMsForTests,
      );
      migrateDatabase(connection, true, this.options);
      connection
        .prepare('INSERT INTO library (library_id, display_name, created_at) VALUES (?, ?, ?)')
        .run(input.libraryId ?? randomUUID(), displayName, new Date().toISOString());
      verifyDatabase(connection);
      connection.close();
      connection = undefined;

      const verificationConnection = openConfiguredDatabase(
        databasePath(partialPath),
        this.options.sqliteBusyTimeoutMsForTests,
      );
      try {
        verifyDatabase(verificationConnection);
      } finally {
        verificationConnection.close();
      }

      renamePathWithRetry(partialPath, finalPath);
      renamed = true;
      return this.openLibrary(finalPath);
    } catch (error) {
      closeIgnoringFailure(connection);
      const cleanupPath = renamed ? finalPath : partialPath;
      try {
        if (existsSync(cleanupPath)) {
          if (renamed) renamePathWithRetry(finalPath, partialPath);
          removePathWithSyncRetry(partialPath);
        }
      } catch (cleanupError) {
        throw new LibraryServiceError('LIBRARY_CLEANUP_FAILED', { cause: cleanupError });
      }
      throw serviceError(error, 'LIBRARY_NOT_WRITABLE');
    }
  },

  async reconcileDefaultIgnoredAssets(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    task: OpenReconciliationTask,
  ): Promise<void> {
    // Keep this cleanup bounded twice: the SQL predicate narrows the scan to
    // the exact default-junk filename shapes, and the cursor limits each
    // result/transaction to a short page. The previous implementation loaded
    // every visible asset before filtering in JS, which made a harmless
    // `.DS_Store` cleanup compete with viewer requests on NAS libraries.
    const defaultIgnoredSql = `(
      LOWER(a.relative_file_path) LIKE '%.ds_store'
      OR LOWER(a.relative_file_path) IN ('desktop.ini', 'thumbs.db')
      OR LOWER(a.relative_file_path) LIKE '%/desktop.ini'
      OR LOWER(a.relative_file_path) LIKE '%/thumbs.db'
      OR LOWER(a.relative_file_path) LIKE '._%'
      OR LOWER(a.relative_file_path) LIKE '%/._%'
    )`;
    let lastAssetId = '';
    for (;;) {
      this.assertReconciliationActive(task);
      const rows = openLibrary.connection.prepare(
        `SELECT a.asset_id, a.relative_file_path
           FROM assets a
          WHERE a.deleted_at IS NULL
            AND a.asset_id > ?
            AND ${defaultIgnoredSql}
            AND ${this.explicitIgnoreSql(openLibrary.connection, 'a')}
          ORDER BY a.asset_id
          LIMIT 128`,
      ).all(lastAssetId) as Array<{ asset_id: string; relative_file_path: string }>;
      if (rows.length === 0) return;
      lastAssetId = rows.at(-1)!.asset_id;
      const ignoredIds = rows
        .filter((row) => isAlwaysIgnoredAssetPath(row.relative_file_path))
        .map((row) => row.asset_id);
      if (ignoredIds.length > 0) {
        let cancelledAiJobIds: string[] = [];
        openLibrary.connection.transaction(() => {
          cancelledAiJobIds = this.cancelAiJobsForAssetsInDb(
            openLibrary,
            ignoredIds,
            'ASSET_NOT_FOUND',
          );
          const remove = openLibrary.connection.prepare('DELETE FROM assets WHERE asset_id = ?');
          for (const assetId of ignoredIds) remove.run(assetId);
        })();
        if (cancelledAiJobIds.length > 0) {
          this.options.onAiJobsCancelled?.(openLibrary.summary.libraryId, cancelledAiJobIds);
        }
      }
      await this.yieldReconciliation(task);
    }
  },

  /**
   * A Worker can disappear after a recipe changed the filesystem but before
   * the history attempt was finalized. The file-operation recovery pass owns
   * those byte-level journals; this pass keeps the user-facing history honest
   * by making an unfinished transition explicitly stale until a future
   * conflict-resolution flow can inspect it.
   */
    recoverOperationHistoryTransitions(this: LibraryServiceHost, openLibrary: OpenLibrary): void {
    const unfinished = openLibrary.connection.prepare(
      `SELECT attempt_id, history_entry_id
         FROM operation_history_attempts
        WHERE status IN ('preparing', 'applying')`,
    ).all() as Array<{ attempt_id: string; history_entry_id: string }>;
    const unfinishedGroups = openLibrary.connection.prepare(
      `SELECT history_entry_id
         FROM operation_history
        WHERE state = 'open'`,
    ).all() as Array<{ history_entry_id: string }>;
    if (unfinished.length === 0 && unfinishedGroups.length === 0) return;
    const now = new Date().toISOString();
    openLibrary.connection.transaction(() => {
      const markEntry = openLibrary.connection.prepare(
        `UPDATE operation_history
            SET state = 'stale', stale_code = 'WORKER_RESTART_DURING_TRANSITION', updated_at = ?
          WHERE history_entry_id = ? AND state IN ('undoing', 'redoing')`,
      );
      const markAttempt = openLibrary.connection.prepare(
        `UPDATE operation_history_attempts
            SET status = 'failed', error_code = 'WORKER_RESTART_DURING_TRANSITION', updated_at = ?
          WHERE attempt_id = ?`,
      );
      for (const attempt of unfinished) {
        markEntry.run(now, attempt.history_entry_id);
        markAttempt.run(now, attempt.attempt_id);
      }
      const markGroup = openLibrary.connection.prepare(
        `UPDATE operation_history
            SET state = 'stale', stale_code = 'WORKER_RESTART_DURING_GROUP', updated_at = ?
          WHERE history_entry_id = ? AND state = 'open'`,
      );
      for (const group of unfinishedGroups) markGroup.run(now, group.history_entry_id);
    })();
    this.diagnose('operation-history.recovered-stale-transition', new Error(
      'An unfinished history transition was marked stale after Worker restart.',
    ), {
      libraryId: openLibrary.summary.libraryId,
      attemptCount: unfinished.length,
      groupCount: unfinishedGroups.length,
    });
  },

  /**
   * Open a library through the corruption recovery ladder. The normal path is
   * intentionally kept separate so a failed recovery attempt cannot recurse
   * through this method and accidentally consume another backup slot.
   */
    openLibrary(this: LibraryServiceHost, 
    selectedLibraryPath: string,
    options?: { replaceExisting?: boolean },
  ): InternalLibrarySummary {
    let canonicalPath: string | undefined;
    let normalizedPath: string | undefined;
    try {
      const selectedPath = normalizeAbsolutePath(selectedLibraryPath);
      normalizedPath = selectedPath;
      if (existsSync(selectedPath) && directoryExists(selectedPath)) {
        canonicalPath = realpathSync(selectedPath);
      }
    } catch {
      // The primary open path below owns the public validation error.
    }

    // A network mount can disappear between sessions. If the selected path or
    // its primary DB is unavailable, prefer the last verified local snapshot
    // over returning a misleading generic NOT_A_LIBRARY error. The helper only
    // reads this user-scoped derived cache and returns a read-only summary.
    if (
      normalizedPath !== undefined
      && (!existsSync(normalizedPath) || !realFileExists(databasePath(normalizedPath)))
    ) {
      const cached = this.openCachedNetworkMetadataSnapshot(normalizedPath);
      if (cached) return cached;
    }

    try {
      return this.openLibraryPrimary(selectedLibraryPath, options);
    } catch (error) {
      if (
        normalizedPath !== undefined
        && (!existsSync(normalizedPath) || !realFileExists(databasePath(normalizedPath)))
      ) {
        const cached = this.openCachedNetworkMetadataSnapshot(normalizedPath);
        if (cached) return cached;
      }
      if (!canonicalPath || !this.isDatabaseRecoveryFailure(error)) throw error;
      if (!this.canAttemptDatabaseRecovery(canonicalPath)) throw error;
      // Do not turn a valid database's journal/migration/operation error into
      // a destructive rescue. The ladder is only for a failed SQLite file
      // (including secondary index, FTS5 virtual-table, or WAL/journal damage,
      // or a missing primary with a usable backup).
      if (!this.primaryDatabaseIsDamaged(canonicalPath)) throw error;

      const primaryFailure = error;

      // Tier 1: Non-destructive in-place SQLite self-healing (REINDEX, FTS5
      // `asset_search` rebuild, stale lease/counter cleanup, and corrupt
      // WAL/journal sidecar recovery when at least as fresh as backups).
      if (
        tryRepairPrimaryDatabaseInPlace({
          libraryPath: canonicalPath,
          busyTimeoutMs: this.options.sqliteBusyTimeoutMsForTests,
          storageKindOverride: this.options.storageKindOverrideForTests,
          diagnose: (scope, repairError, context) =>
            this.diagnose(scope, repairError, context),
        })
      ) {
        try {
          return this.openLibraryPrimary(canonicalPath, options);
        } catch (reopenError) {
          this.diagnose('library.recovery.inplace-reopen', reopenError, {
            libraryPath: canonicalPath,
          });
        }
      }

      // Tier 2: Metadata-preserving catalog salvage when B-tree page damage in
      // volatile tables (`jobs`, `asset_search_data`, `revision_artifacts`)
      // could not be repaired in place, and either no valid backup exists or
      // the primary holds strictly newer user catalog work whose core tables
      // still read cleanly.
      if (
        trySalvageCatalogFromDamagedPrimary({
          libraryPath: canonicalPath,
          busyTimeoutMs: this.options.sqliteBusyTimeoutMsForTests,
          storageKindOverride: this.options.storageKindOverrideForTests,
          migrationOptions: this.options,
          diagnose: (scope, salvageError, context) =>
            this.diagnose(scope, salvageError, context),
        })
      ) {
        try {
          return this.openLibraryPrimary(canonicalPath, options);
        } catch (salvageOpenError) {
          this.diagnose('library.recovery.salvage-reopen', salvageOpenError, {
            libraryPath: canonicalPath,
          });
        }
      }

      for (const slot of [1, 2] as const) {
        const backupPath = databaseBackupPath(canonicalPath, slot);
        if (!this.validateDatabaseBackup(backupPath, canonicalPath, slot)) continue;
        try {
          this.restoreDatabaseBackup(canonicalPath, backupPath);
          const summary = this.openLibraryPrimary(canonicalPath);
          return this.attachRecoveryNotice(summary, {
            mode: slot === 1 ? 'backup-1' : 'backup-2',
          });
        } catch (recoveryError) {
          this.diagnose('library.recovery.backup-open', recoveryError, {
            libraryPath: canonicalPath,
            backupPath,
            slot,
          });
        }
      }

      try {
        const rescue = this.rescueLibraryFromAssets(canonicalPath, primaryFailure);
        const summary = this.openLibraryPrimary(canonicalPath);
        return this.attachRecoveryNotice(summary, {
          mode: 'rescue',
          ...(rescue.reportPath ? { reportPath: rescue.reportPath } : {}),
          recoveredAssetCount: rescue.recoveredAssetCount,
          metadataRecovered: false,
          metadataLosses: ['collections', 'tags', 'ratings', 'descriptions', 'source-links'],
        });
      } catch (rescueError) {
        this.diagnose('library.recovery.rescue', rescueError, {
          libraryPath: canonicalPath,
        });
        throw primaryFailure;
      }
    }
  },

  isDatabaseRecoveryFailure(this: LibraryServiceHost, error: unknown): boolean {
    return error instanceof LibraryServiceError &&
      (error.code === 'LIBRARY_CORRUPT' || error.code === 'NOT_A_LIBRARY');
  },

  canAttemptDatabaseRecovery(this: LibraryServiceHost, libraryPath: string): boolean {
    const serpentPath = path.join(libraryPath, '.serpent');
    const primaryPath = databasePath(libraryPath);
    // A symlink in the metadata boundary is a path-integrity violation, not
    // ordinary SQLite damage. Never rename or rescue through it; preserve the
    // existing NOT_A_LIBRARY rejection and avoid touching a victim target.
    try {
      if (lstatSync(serpentPath).isSymbolicLink() || lstatSync(primaryPath).isSymbolicLink()) {
        return false;
      }
    } catch {
      // Missing metadata is recoverable when Assets and .serpent are present;
      // the ladder will decide whether a backup or Assets rescue is possible.
    }
    return realDirectoryExists(path.join(libraryPath, 'Assets')) &&
      realDirectoryExists(serpentPath);
  },

  primaryDatabaseIsDamaged(this: LibraryServiceHost, libraryPath: string): boolean {
    return primaryDatabaseNeedsRecovery({
      libraryPath,
      busyTimeoutMs: this.options.sqliteBusyTimeoutMsForTests,
      storageKindOverride: this.options.storageKindOverrideForTests,
    });
  },

  validateDatabaseBackup(this: LibraryServiceHost, 
    backupPath: string,
    libraryPath: string,
    slot: 1 | 2,
  ): boolean {
    if (!realFileExists(backupPath)) return false;
    let connection: DatabaseConnection | undefined;
    try {
      connection = openConfiguredDatabase(
        backupPath,
        this.options.sqliteBusyTimeoutMsForTests,
        { readonly: true },
      );
      // Too-new backups are still usable Serpent databases. Rejecting them as
      // invalid used to skip both slots and fall through to empty Assets rescue.
      verifyOpenableSchema(connection);
      return true;
    } catch (error) {
      this.diagnose('library.recovery.backup-invalid', error, {
        libraryPath,
        backupPath,
        slot,
      });
      return false;
    } finally {
      closeIgnoringFailure(connection);
    }
  },

  restoreDatabaseBackup(this: LibraryServiceHost, libraryPath: string, backupPath: string): void {
    const serpentPath = path.join(libraryPath, '.serpent');
    const quarantinePath = path.join(
      serpentPath,
      'corrupt-backup',
      `library.db.primary-${Date.now()}-${randomUUID()}.db`,
    );
    const primaryPath = databasePath(libraryPath);
    const restoreStagePath = path.join(
      serpentPath,
      `.library.db.restore-${randomUUID()}.tmp`,
    );
    mkdirSync(path.dirname(quarantinePath), { recursive: true });
    try {
      if (existsSync(primaryPath)) {
        renameSync(primaryPath, quarantinePath);
      }
      rmSync(`${primaryPath}-wal`, { force: true });
      rmSync(`${primaryPath}-shm`, { force: true });
      rmSync(`${primaryPath}-journal`, { force: true });
      copyFileSync(backupPath, restoreStagePath);
      renameSync(restoreStagePath, primaryPath);
    } catch (error) {
      try { rmSync(restoreStagePath, { force: true }); } catch { /* best effort */ }
      if (!existsSync(primaryPath) && existsSync(quarantinePath)) {
        try { renameSync(quarantinePath, primaryPath); } catch { /* best effort */ }
      }
      throw new LibraryServiceError('LIBRARY_CORRUPT', { cause: error });
    }
  },

  rescueLibraryFromAssets(this: LibraryServiceHost, 
    libraryPath: string,
    primaryFailure: unknown,
  ): { reportPath?: string; recoveredAssetCount: number } {
    const serpentPath = path.join(libraryPath, '.serpent');
    const primaryPath = databasePath(libraryPath);
    const quarantineDirectory = path.join(serpentPath, 'corrupt-backup');
    const quarantinePath = path.join(
      quarantineDirectory,
      `library.db.primary-${Date.now()}-${randomUUID()}.db`,
    );
    mkdirSync(quarantineDirectory, { recursive: true });
    const primaryExisted = existsSync(primaryPath);
    if (primaryExisted) renameSync(primaryPath, quarantinePath);
    rmSync(`${primaryPath}-wal`, { force: true });
    rmSync(`${primaryPath}-shm`, { force: true });
    rmSync(`${primaryPath}-journal`, { force: true });

    let connection: DatabaseConnection | undefined;
    try {
      this.options.beforeLibraryRescueForTests?.();
      connection = openConfiguredDatabase(
        primaryPath,
        this.options.sqliteBusyTimeoutMsForTests,
      );
      migrateDatabase(connection, true, this.options);
      connection
        .prepare('INSERT INTO library (library_id, display_name, created_at) VALUES (?, ?, ?)')
        .run(
          randomUUID(),
          path.basename(libraryPath).slice(0, 255) || 'Recovered Library',
          new Date().toISOString(),
        );
      verifyDatabase(connection);
      connection.close();
      connection = undefined;
    } catch (error) {
      closeIgnoringFailure(connection);
      try { rmSync(primaryPath, { force: true }); } catch { /* best effort */ }
      try { rmSync(`${primaryPath}-wal`, { force: true }); } catch { /* best effort */ }
      try { rmSync(`${primaryPath}-shm`, { force: true }); } catch { /* best effort */ }
      if (primaryExisted && existsSync(quarantinePath) && !existsSync(primaryPath)) {
        try { renameSync(quarantinePath, primaryPath); } catch { /* best effort */ }
      }
      throw new LibraryServiceError('LIBRARY_CORRUPT', { cause: error });
    }

    const reportPath = path.join(
      quarantineDirectory,
      `recovery-report-${Date.now()}-${randomUUID()}.json`,
    );
    const recoveredAssetCount = countRecoverableAssetFiles(path.join(libraryPath, 'Assets'));
    try {
      writeFileSync(reportPath, JSON.stringify({
        version: 1,
        mode: 'rescue',
        libraryPath,
        recoveredFrom: 'Assets',
        recoveredAssetCount,
        metadataRecovered: false,
        metadataLosses: ['collections', 'tags', 'ratings', 'descriptions', 'source-links'],
        primaryFailure: primaryFailure instanceof Error ? primaryFailure.message : String(primaryFailure),
        createdAt: new Date().toISOString(),
      }, null, 2));
      return { reportPath, recoveredAssetCount };
    } catch (error) {
      this.diagnose('library.recovery.report', error, { libraryPath });
      return { recoveredAssetCount };
    }
  },

  attachRecoveryNotice(this: LibraryServiceHost, 
    summary: InternalLibrarySummary,
    recovery: NonNullable<InternalLibrarySummary['recovery']>,
  ): InternalLibrarySummary {
    const openLibrary = this.openById.get(summary.libraryId);
    if (!openLibrary) return { ...summary, recovery };
    openLibrary.summary = { ...openLibrary.summary, recovery };
    return openLibrary.summary;
  },

  /**
   * Resolve the most recent recovery report for Main's shell action. The
   * absolute path stays on the Worker→Main side; Renderer receives only the
   * acknowledgement after Main reveals the report in the file manager.
   */
    getRecoveryReportPath(this: LibraryServiceHost, libraryId: string): string {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const attachedPath = openLibrary.summary.recovery?.reportPath;
    if (attachedPath && realFileExists(attachedPath)) return attachedPath;

    const reportDirectory = path.join(
      openLibrary.summary.libraryPath,
      '.serpent',
      'corrupt-backup',
    );
    const candidates = (() => {
      try {
        return readdirSync(reportDirectory)
          .filter((name) => /^recovery-report-[^/]+\.json$/u.test(name))
          .map((name) => path.join(reportDirectory, name))
          .filter((candidate) => realFileExists(candidate));
      } catch {
        return [];
      }
    })();
    const latest = candidates
      .map((candidate) => {
        try {
          return { candidate, modifiedAt: lstatSync(candidate).mtimeMs };
        } catch {
          return undefined;
        }
      })
      .filter((entry): entry is { candidate: string; modifiedAt: number } => entry !== undefined)
      .sort((left, right) => right.modifiedAt - left.modifiedAt)[0];
    if (!latest) throw new LibraryServiceError('LIBRARY_NOT_FOUND');
    return latest.candidate;
  },

  /**
   * Same catalog identity can appear under more than one filesystem path.
   * That is not damage. Same canonical path stays a silent reuse; a different
   * path must prompt, unless the user confirmed replacing the current handle.
   */
    reuseOrRejectDuplicateCatalog(this: LibraryServiceHost, input: {
    libraryId: string;
    canonicalPath: string;
    connection: DatabaseConnection;
    replaceExisting?: boolean;
  }): InternalLibrarySummary | undefined {
    const existingOpen = this.openById.get(input.libraryId);
    if (!existingOpen) return undefined;
    if (existingOpen.summary.libraryPath === input.canonicalPath) {
      if (!this.sqliteConnectionIsRegisteredPrimary(input.connection)) {
        closeIgnoringFailure(input.connection);
      }
      this.openIdByPath.set(input.canonicalPath, existingOpen.summary.libraryId);
      return existingOpen.summary;
    }
    if (input.replaceExisting !== true) {
      if (!this.sqliteConnectionIsRegisteredPrimary(input.connection)) {
        closeIgnoringFailure(input.connection);
      }
      throw new LibraryServiceError('LIBRARY_ALREADY_OPEN');
    }
    // Keep the already-opened connection for the chosen path. Release the
    // current handle first so this catalog is not registered twice.
    this.closeLibrary(input.libraryId);
    return undefined;
  },

  /**
   * Register a writable open handle. Desktop never offers a read-only library:
   * too-new schemas stay writable, stuck migrations stay writable at the last
   * good version, and physical damage goes through backup/rescue instead.
   */
    adoptWritableOpenLibrary(this: LibraryServiceHost, input: {
    connection: DatabaseConnection;
    library: LibraryRow;
    canonicalPath: string;
    serpentPath: string;
    networkStorage?: boolean;
    storageKind?: LibraryStorageKind;
    libraryVersion?: number;
    supportedSchemaVersion?: number;
    migrationStuck?: boolean;
    startServices: boolean;
    replaceExisting?: boolean;
  }): InternalLibrarySummary {
    const existingSummary = this.reuseOrRejectDuplicateCatalog({
      libraryId: input.library.library_id,
      canonicalPath: input.canonicalPath,
      connection: input.connection,
      replaceExisting: input.replaceExisting,
    });
    if (existingSummary) return existingSummary;
    try {
      for (const directoryName of REGENERABLE_DIRECTORIES) {
        mkdirSync(path.join(input.serpentPath, directoryName), { recursive: true });
      }
    } catch (error) {
      throw new LibraryServiceError('LIBRARY_NOT_WRITABLE', { cause: error });
    }
    // A NAS library can be moved between computers, but an absolute linked
    // folder path cannot. Do not silently open a catalog whose linked source
    // points at computer A while this process is running on computer B; the
    // resulting empty/offline view looks like data loss and is hard to recover
    // from. Local libraries retain their existing offline/relink semantics.
    this.assertNetworkLinkedFoldersAvailable(
      input.connection,
      input.networkStorage === true,
    );
    backfillDominantSaturation(
      input.connection,
      path.join(input.canonicalPath, '.serpent', 'artifacts'),
    );

    const networkReadThrough = input.networkStorage
      ? this.createNetworkMetadataReadThrough({
          connection: input.connection,
          canonicalPath: input.canonicalPath,
          libraryId: input.library.library_id,
          startServices: input.startServices,
          primarySchemaVersion: input.libraryVersion ?? SUPPORTED_SCHEMA_VERSION,
        })
      : { connection: input.connection, writeConnection: input.connection };
    const exposedConnection = networkReadThrough.connection;
    const writeConnection = networkReadThrough.writeConnection;
    const activeNetworkMetadataCache = networkReadThrough.state;
    const registeredOpenLibrary: { value?: OpenLibrary } = {};
    const initialGitignoreText = input.startServices
      ? (() => {
          try {
            // Prime the in-memory value so the first requireOpenLibrary does
            // not rewrite identical ignore rows and advance browse cursor.
            return readGitignoreText(input.canonicalPath);
          } catch {
            // Preserve the old retry-on-first-use behavior for a transient
            // filesystem read failure without blocking the open response.
            return '\u0000';
          }
        })()
      : '';

    const summary: InternalLibrarySummary = {
      libraryId: input.library.library_id,
      displayName: input.library.display_name,
      libraryPath: input.canonicalPath,
      readOnly: false,
      ...(input.networkStorage ? { networkStorage: true } : {}),
      storageKind: input.storageKind ?? 'unknown',
      ...(input.libraryVersion === undefined ? {} : { libraryVersion: input.libraryVersion }),
      ...(input.supportedSchemaVersion === undefined
        ? {}
        : { supportedSchemaVersion: input.supportedSchemaVersion }),
      ...(input.migrationStuck ? { migrationStuck: true } : {}),
    };
    const changeSubscription = input.startServices
      ? new LibraryWriteCoordinator(input.connection, summary.libraryId)
        .subscribeToChangeSequence({
          onChange: (changeSequence) => {
            const currentOpenLibrary = registeredOpenLibrary.value;
            const networkCache = currentOpenLibrary?.networkMetadataCache;
            let browseSequenceChanged = false;
            if (networkCache) {
              try {
                const browseSequence = this.networkMetadataBrowseChangeSequence(
                  input.connection,
                  summary.libraryId,
                );
                browseSequenceChanged = browseSequence !== networkCache.observedSourceChangeSequence;
                if (browseSequenceChanged) {
                  networkCache.observedSourceChangeSequence = browseSequence;
                  networkCache.readThrough.invalidateReadConnection();
                }
              } catch (error) {
                // The broad subscription is still useful for ordinary library
                // change notifications. A temporary read failure must not
                // blank a verified catalog snapshot; the background validator
                // owns the offline/degraded decision.
                this.diagnose('network-metadata-cache.browse-sequence', error, {
                  libraryId: summary.libraryId,
                });
              }
            }
            if (browseSequenceChanged && networkCache?.manifest) {
              this.emitNetworkMetadataCacheEvent({
                type: 'invalidated',
                libraryId: summary.libraryId,
                sourceChangeSequence: changeSequence,
                reason: 'remote-change-sequence',
              });
            }
            this.invalidateArtifactPathCache(summary.libraryId);
            this.options.onLibraryChanged?.({
              type: 'library.changed',
              libraryId: summary.libraryId,
              changeSequence,
            });
          },
        })
      : { lastSequence: 0, stop: () => {} };
    const openLibrary: OpenLibrary = {
      connection: exposedConnection,
      writeConnection,
      summary,
      readOnly: false,
      changeSubscription,
      preservedRelinkPathIdentities: new Set(),
      gitignoreText: initialGitignoreText,
      gitignoreMatcher: parseGitignore(initialGitignoreText === '\u0000' ? '' : initialGitignoreText),
      gitignoreMaterialized: false,
      ...(activeNetworkMetadataCache ? { networkMetadataCache: activeNetworkMetadataCache } : {}),
    };
    registeredOpenLibrary.value = openLibrary;
    this.openById.set(summary.libraryId, openLibrary);
    this.openIdByPath.set(input.canonicalPath, summary.libraryId);
    if (!input.startServices) return summary;
    const adoptStageLog = process.env.SERPENT_OPEN_STAGE_LOG === '1';
    let adoptMark = adoptStageLog ? performance.now() : 0;
    const markAdoptStage = (label: string): void => {
      if (!adoptStageLog) return;
      const now = performance.now();
      console.error(JSON.stringify({
        scope: 'open.stage',
        stage: label,
        durationMs: Math.round((now - adoptMark) * 100) / 100,
      }));
      adoptMark = now;
    };

    this.armDatabaseBackupTimer(openLibrary);
    this.reconcileLinkedFolderStatuses(openLibrary);
    markAdoptStage('linked-statuses');
    this.recoverFileOperations(openLibrary);
    markAdoptStage('recover-file-ops');
    this.recoverOperationHistoryTransitions(openLibrary);
    markAdoptStage('recover-history');
    this.recoverInterruptedAiJobs(openLibrary);
    markAdoptStage('recover-ai');
    this.recoverInterruptedThumbnailJobs(openLibrary);
    // Serpent-4bdd26: retireLegacyGifProxyJobs moved to the background
    // reconciliation — its GIF LIKE subquery scans all assets (~180ms on SMB)
    // and only cancels doomed legacy transcodes, which can wait seconds.
    interruptUnfinishedPluginJobs(
      openLibrary.writeConnection,
      openLibrary.summary.libraryId,
      this.applicationSessionId,
    );
    markAdoptStage('recovery-jobs');
    // Serpent-4bdd26: reconcileDefaultIgnoredAssets moved to the background
    // reconciliation — its full active-asset scan costs ~2.8s on SMB even
    // through the covering index (one round trip per index page), and the
    // rows it removes are always-ignored junk files whose delayed cleanup is
    // invisible to the user.
    this.startAssetWatcher(openLibrary);
    markAdoptStage('asset-watcher');
    this.reconcileLinkedWatchers(openLibrary);
    markAdoptStage('watchers');
    // Startup recovery contains a few idempotent metadata transactions. They
    // intentionally run against the remote truth, so rebind the verified
    // snapshot after that synchronous phase if the semantic change sequence
    // is still unchanged. This preserves immediate second-open cache hits
    // without allowing a startup write to serve stale rows.
    if (activeNetworkMetadataCache && !activeNetworkMetadataCache.readThrough.readCacheActive) {
      let expectedSourceChangeSequence: number | undefined;
      try {
        expectedSourceChangeSequence = this.networkMetadataBrowseChangeSequence(
          input.connection,
          summary.libraryId,
        );
      } catch {
        // The background validator will keep the primary path authoritative if
        // the remote cursor cannot be read during this lifecycle boundary.
      }
      if (expectedSourceChangeSequence !== undefined) {
        const rebound = this.createNetworkMetadataReadThrough({
          connection: input.connection,
          canonicalPath: input.canonicalPath,
          libraryId: summary.libraryId,
          startServices: true,
          primarySchemaVersion: input.libraryVersion ?? SUPPORTED_SCHEMA_VERSION,
          expectedSourceChangeSequence,
        });
        if (rebound.state?.readThrough.readCacheActive) {
          activeNetworkMetadataCache.readThrough.release();
          activeNetworkMetadataCache.writeThrough.release();
          openLibrary.connection = rebound.connection;
          openLibrary.writeConnection = rebound.writeConnection;
          openLibrary.networkMetadataCache = rebound.state;
        }
      }
    }
    // Serpent-tumv (LIB-018, deferred open maintenance): the disk-heavy reconciliation
    // steps moved out of the synchronous open path and run in the background
    // (runOpenBackgroundReconciliation). Opening a large library used to
    // block on a full artifact-file lstat sweep + expired-trash purge + a
    // whole Assets-directory rescan before the first frame rendered.
    // Serpent-4bdd26：startup 缩略图入队（limit:50 + repairFailed + retryFailed，
    // 实测 ~230ms 全库扫描）已由 Worker 的 deferStartupThumbnailScene 在
    // 首个真实视口后以相同参数调度——同步路径重复执行只拖慢 library.open 响应，
    // 不改变最终队列状态。
    return summary;
  },

  assertNetworkLinkedFoldersAvailable(this: LibraryServiceHost, 
    connection: DatabaseConnection,
    networkStorage: boolean,
  ): void {
    if (!networkStorage) return;
    const linkedFolders = connection
      .prepare('SELECT absolute_root_path, source_device_hint FROM linked_folders')
      .all() as Array<{ absolute_root_path: string; source_device_hint: string | null }>;
    for (const folder of linkedFolders) {
      const availability = this.linkedRootAvailability(folder.absolute_root_path);
      if (!availability.available) {
        throw new LibraryServiceError('LINKED_FOLDER_UNAVAILABLE', {
          reason: availability.reason,
        });
      }
      // `source_device_hint` is not the catalog identity key. It is a safety
      // signal for the case where another computer has a different volume at
      // the same path used by the original computer.
      // A missing hint is deliberately fail-closed. Older libraries may not
      // have recorded the originating host/volume, and accepting the current
      // path in that case could silently scan another computer's local folder.
      const storedDeviceHint = folder.source_device_hint?.trim();
      if (!storedDeviceHint) {
        throw new LibraryServiceError('LINKED_FOLDER_UNAVAILABLE');
      }
      // v3 hints include directory birth time, so an inode reused by
      // rm+mkdir on ext4/tmpfs no longer matches. Older v2 / numeric hints
      // stay accepted for the same device and inode.
      const hintMatches = storedDeviceHint.startsWith('v3:')
        ? storedDeviceHint === availability.deviceHint
        : storedDeviceHint === availability.deviceHint
          || storedDeviceHint === availability.legacyInodeHint
          || storedDeviceHint === availability.legacyHostDeviceHint
          || storedDeviceHint === availability.legacyDeviceHint;
      if (!hintMatches) {
        throw new LibraryServiceError('LINKED_FOLDER_UNAVAILABLE', {
          reason: 'LINKED_FOLDER_FOREIGN_DEVICE',
        });
      }
    }
  },

  openLibraryPrimary(this: LibraryServiceHost, 
    selectedLibraryPath: string,
    options?: { replaceExisting?: boolean },
  ): InternalLibrarySummary {
    // Serpent-4bdd26：开库阶段计时（SERPENT_OPEN_STAGE_LOG=1），用于大库打开
    // 的归因。生产默认关闭。
    const openStageLog = process.env.SERPENT_OPEN_STAGE_LOG === '1';
    let stageMark = openStageLog ? performance.now() : 0;
    const markStage = (label: string): void => {
      if (!openStageLog) return;
      const now = performance.now();
      console.error(JSON.stringify({
        scope: 'open.stage',
        stage: label,
        durationMs: Math.round((now - stageMark) * 100) / 100,
      }));
      stageMark = now;
    };
    let selectedPath: string;
    try {
      selectedPath = normalizeAbsolutePath(selectedLibraryPath);
    } catch (error) {
      throw serviceError(error, 'INVALID_LIBRARY_PATH');
    }

    if (!existsSync(selectedPath)) throw new LibraryServiceError('LIBRARY_NOT_FOUND');
    if (!directoryExists(selectedPath)) throw new LibraryServiceError('NOT_A_LIBRARY');

    let canonicalPath: string;
    try {
      canonicalPath = realpathSync(selectedPath);
    } catch (error) {
      throw serviceError(error, 'LIBRARY_NOT_FOUND');
    }
    markStage('path-resolution');
    const alreadyOpenId = this.openIdByPath.get(canonicalPath);
    if (alreadyOpenId) {
      const existing = this.openById.get(alreadyOpenId);
      if (existing && this.sqlitePrimaryIsOpen(existing)) return existing.summary;
      if (existing) this.evictDeadOpenLibrary(alreadyOpenId, existing);
    }

    for (const directoryName of REQUIRED_DIRECTORIES) {
      if (!realDirectoryExists(path.join(canonicalPath, directoryName))) {
        throw new LibraryServiceError('NOT_A_LIBRARY');
      }
    }
    const serpentPath = path.join(canonicalPath, '.serpent');
    if (!realDirectoryExists(serpentPath) || !realFileExists(databasePath(canonicalPath))) {
      throw new LibraryServiceError('NOT_A_LIBRARY');
    }
    const storageKind = this.options.storageKindOverrideForTests
      ?? classifyLibraryStorage(canonicalPath);
    const networkStorage = storageKind === 'network';
    markStage('storage-classification');

    // Identity check before a second writable SQLite connection. Opening and
    // migrating a catalog that this Worker already holds is undefined on
    // rollback-journal NAS volumes and is how a live primary can be closed
    // while openById still points at the wrapper.
    if (this.openById.size > 0) {
      const probedCatalogId = this.probeCatalogIdentity(canonicalPath);
      if (probedCatalogId) {
        const existing = this.openById.get(probedCatalogId);
        if (existing && this.sqlitePrimaryIsOpen(existing)) {
          if (existing.summary.libraryPath === canonicalPath) return existing.summary;
          if (options?.replaceExisting !== true) {
            throw new LibraryServiceError('LIBRARY_ALREADY_OPEN');
          }
          this.closeLibrary(existing.summary.libraryId);
        } else if (existing) {
          this.evictDeadOpenLibrary(probedCatalogId, existing);
        }
      }
    }

    let connection: DatabaseConnection | undefined;
    let migrationAttempted = false;
    try {
      // Too-new schemas and stuck migrations stay writable. Schema bumps must
      // never lock a user out; a failed migration must not turn the library
      // into a read-only trap. Physical damage is repaired by the open ladder
      // (backup, then Assets rescue) instead of a read-only connection.
      const probedVersion = schemaVersionProbe(databasePath(canonicalPath));
      const migrationFailure = probedVersion === null
        ? null
        : readMigrationFailure(canonicalPath);
      // The stuck latch only holds while the failure was recorded by this
      // build's supported schema version. After an upgrade the migration is
      // retried, so a newer build can recover a library the old build could
      // not migrate (0031 §2.2 失败可恢复).
      const migrationStuck = probedVersion !== null &&
        migrationFailure !== null &&
        migrationFailure.fromVersion === probedVersion &&
        migrationFailure.attempts >= MAX_MIGRATION_ATTEMPTS &&
        (migrationFailure.supportedSchemaVersion ?? SUPPORTED_SCHEMA_VERSION) ===
          SUPPORTED_SCHEMA_VERSION;
      if (probedVersion !== null &&
        (probedVersion > SUPPORTED_SCHEMA_VERSION || migrationStuck)) {
        if (migrationStuck) {
          this.diagnose('library.migration-stuck', new Error(migrationFailure.error), {
            libraryPath: canonicalPath,
            fromVersion: migrationFailure.fromVersion,
            attempts: migrationFailure.attempts,
          });
        }
        connection = openConfiguredDatabase(
          databasePath(canonicalPath),
          this.options.sqliteBusyTimeoutMsForTests,
          {
            storageKind,
            ...(this.options.onDbStatement === undefined ? {} : { trace: this.options.onDbStatement }),
          },
        );
        const library = verifyOpenableSchema(connection);
        return this.adoptWritableOpenLibrary({
          connection,
          library,
          canonicalPath,
          serpentPath,
          networkStorage,
          libraryVersion: probedVersion,
          supportedSchemaVersion: SUPPORTED_SCHEMA_VERSION,
          migrationStuck,
          // A stuck library is still on an older schema; skip current-schema
          // watchers/jobs. A newer schema already contains today's tables.
          startServices: !migrationStuck,
          replaceExisting: options?.replaceExisting,
        });
      }
      connection = openConfiguredDatabase(
        databasePath(canonicalPath),
        this.options.sqliteBusyTimeoutMsForTests,
        {
          storageKind,
          ...(this.options.onDbStatement === undefined ? {} : { trace: this.options.onDbStatement }),
        },
      );
      migrationAttempted = true;
      migrateDatabase(connection, false, this.options);
      markStage('migrate');
      // A successful migration clears the failure record so the retry
      // counter never leaks into later sessions.
      clearMigrationFailure(canonicalPath);
      markStage('clear-failure');
      backfillTrashedFromTombstoneIds(connection);
      markStage('tombstone-backfill');
      // Serpent-4bdd26: the full quick_check moved to the background
      // reconciliation — it scans every B-tree and dominated this path.
      const library = verifyDatabase(connection, { skipQuickCheck: true });
      markStage('verify');
      const summary = this.adoptWritableOpenLibrary({
        connection,
        library,
        canonicalPath,
        serpentPath,
        networkStorage,
        storageKind,
        startServices: true,
        replaceExisting: options?.replaceExisting,
      });
      markStage('adopt-services');
      return summary;
    } catch (error) {
      // A rolled-back migration failure is recorded so the next open retries
      // (up to MAX_MIGRATION_ATTEMPTS) and then opens writable at the last
      // good version instead of failing forever. verifyMigrationHistory
      // failures stay LIBRARY_CORRUPT and are never recorded (damaged
      // history is not retryable; the recovery ladder repairs it).
      if (
        migrationAttempted &&
        !(error instanceof LibraryServiceError &&
          (error.code === 'LIBRARY_CORRUPT'
            || error.code === 'LINKED_FOLDER_UNAVAILABLE'
            || error.code === 'LIBRARY_ALREADY_OPEN'))
      ) {
        try {
          recordMigrationFailure(
            canonicalPath,
            schemaVersion(connection!),
            // The migration target is always the current build's supported
            // schema (0031 §2.2 records fromVersion/toVersion).
            SUPPORTED_SCHEMA_VERSION,
            error instanceof LibraryServiceError ? error.code : 'LIBRARY_MIGRATION_FAILED',
            undefined,
            SUPPORTED_SCHEMA_VERSION,
          );
        } catch {
          // The primary failure remains more useful than a record failure.
        }
      }
      const registeredId = this.findLibraryIdOwningSqliteConnection(connection);
      if (registeredId) {
        const registered = this.openById.get(registeredId);
        try {
          this.closeLibrary(registeredId);
        } catch {
          if (registered) this.evictDeadOpenLibrary(registeredId, registered);
        }
      } else {
        closeIgnoringFailure(connection);
      }
      throw serviceError(error, 'LIBRARY_CORRUPT');
    }
  },

  /**
   * Opens a current-schema library without migrations, recovery, filesystem
   * reconciliation, watchers, or background job scheduling. Inspection and
   * CLI clients may use this; Desktop never presents a read-only library.
   */
    openLibraryReadOnly(this: LibraryServiceHost, selectedLibraryPath: string): InternalLibrarySummary {
    let selectedPath: string;
    try {
      selectedPath = normalizeAbsolutePath(selectedLibraryPath);
    } catch (error) {
      throw serviceError(error, 'INVALID_LIBRARY_PATH');
    }

    if (!existsSync(selectedPath)) throw new LibraryServiceError('LIBRARY_NOT_FOUND');
    if (!directoryExists(selectedPath)) throw new LibraryServiceError('NOT_A_LIBRARY');

    let canonicalPath: string;
    try {
      canonicalPath = realpathSync(selectedPath);
    } catch (error) {
      throw serviceError(error, 'LIBRARY_NOT_FOUND');
    }
    const alreadyOpenId = this.openIdByPath.get(canonicalPath);
    if (alreadyOpenId) return this.openById.get(alreadyOpenId)!.summary;

    for (const directoryName of REQUIRED_DIRECTORIES) {
      if (!realDirectoryExists(path.join(canonicalPath, directoryName))) {
        throw new LibraryServiceError('NOT_A_LIBRARY');
      }
    }
    const serpentPath = path.join(canonicalPath, '.serpent');
    const filename = databasePath(canonicalPath);
    if (!realDirectoryExists(serpentPath) || !realFileExists(filename)) {
      throw new LibraryServiceError('NOT_A_LIBRARY');
    }
    const networkStorage = (
      this.options.storageKindOverrideForTests
      ?? classifyLibraryStorage(canonicalPath)
    ) === 'network';

    let connection: DatabaseConnection | undefined;
    try {
      connection = new Database(filename, { readonly: true, fileMustExist: true });
      connection.pragma('foreign_keys = ON');
      connection.pragma('trusted_schema = ON');
      connection.pragma('query_only = ON');
      const library = verifyDatabase(connection);
      const existingSummary = this.reuseOrRejectDuplicateCatalog({
        libraryId: library.library_id,
        canonicalPath,
        connection,
      });
      if (existingSummary) return existingSummary;

      const summary: InternalLibrarySummary = {
        libraryId: library.library_id,
        displayName: library.display_name,
        libraryPath: canonicalPath,
        ...(networkStorage ? { networkStorage: true } : {}),
      };
      this.openById.set(summary.libraryId, {
        connection,
        writeConnection: connection,
        summary,
        readOnly: true,
        changeSubscription: { lastSequence: 0, stop() {} },
        preservedRelinkPathIdentities: new Set(),
        gitignoreText: '',
        gitignoreMatcher: parseGitignore(''),
        gitignoreMaterialized: false,
      });
      this.openIdByPath.set(canonicalPath, summary.libraryId);
      return summary;
    } catch (error) {
      closeIgnoringFailure(connection);
      if (error instanceof LibraryServiceError) throw error;
      throw error;
    }
  },

  renameLibrary(this: LibraryServiceHost, input: { libraryId: string; displayName: string }): InternalLibrarySummary {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const displayName = input.displayName.trim().normalize('NFC');
    if (!displayName || displayName.length > 255 || displayName.includes('/') || displayName.includes('\\')) {
      throw new LibraryServiceError('INVALID_LIBRARY_PATH');
    }
    openLibrary.connection.prepare('UPDATE library SET display_name = ? WHERE library_id = ?')
      .run(displayName, input.libraryId);
    openLibrary.summary = { ...openLibrary.summary, displayName };
    return { ...openLibrary.summary };
  },

  async resolvePublicDownloadTarget(this: LibraryServiceHost, url: URL): Promise<ResolvedAddress> {
    const hostname = url.hostname.replace(/^\[|\]$/g, '');
    let addresses: Array<{ address: string; family: number }>;
    if (isIP(hostname) !== 0) {
      addresses = [{ address: hostname, family: isIP(hostname) }];
    } else {
      const resolver = this.options.dnsLookup ?? (async (name: string) =>
        dnsLookup(name, { all: true, verbatim: true }));
      try {
        addresses = await resolver(hostname);
      } catch (error) {
        throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { reason: 'IO_ERROR', cause: error });
      }
    }
    if (addresses.length === 0 || addresses.some(({ address, family }) =>
      prohibitedIpAddress(address) || isIP(address) !== family)) {
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { reason: 'PERMISSION_DENIED' });
    }
    return addresses[0]!;
  },

  async saveAssetFromUrl(this: LibraryServiceHost, input: {
    libraryId: string;
    targetFolderId?: string;
    sourcePageUrl?: string;
    mediaUrl: string;
    mediaType?: string;
  }): Promise<{ asset: AssetSummary; duplicate?: true }> {
    // Validate HTTP scheme on mediaUrl (already Zod-validated but defense in depth).
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(input.mediaUrl);
    } catch {
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { reason: 'IO_ERROR' });
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { reason: 'IO_ERROR' });
    }
    if (parsedUrl.username || parsedUrl.password) {
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { reason: 'PERMISSION_DENIED' });
    }

    const extensionStagingRoot = this.options.extensionStagingRoot ?? tmpdir();
    const downloadDirectory = path.join(
      extensionStagingRoot,
      `serpent-extension-download-${randomUUID()}`,
    );
    let createdDownloadDirectory = false;
    let downloadTimer: ReturnType<typeof setTimeout> | undefined;
    let response: Awaited<ReturnType<PinnedHttpTransport>> | undefined;
    let importDelegated = false;
    try {
      // Download the media URL. The deadline covers DNS, redirects, headers,
      // and the complete response body rather than only the initial fetch.
      const controller = new AbortController();
      downloadTimer = setTimeout(() => controller.abort(new Error('Download timed out.')), DOWNLOAD_TIMEOUT_MS);

      let finalUrl = parsedUrl;
      try {
        for (let redirectCount = 0; ; redirectCount += 1) {
          const resolvedAddress = await this.resolvePublicDownloadTarget(finalUrl);
          response = await (this.options.pinnedHttpTransport ?? defaultPinnedHttpTransport)({
            address: resolvedAddress.address,
            family: resolvedAddress.family,
            url: finalUrl,
            signal: controller.signal,
            headers: { 'User-Agent': 'Serpent/1.0' },
          });
          if (![301, 302, 303, 307, 308].includes(response.status)) break;
          response.cancel();
          if (redirectCount >= MAX_DOWNLOAD_REDIRECTS) {
            throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { reason: 'IO_ERROR' });
          }
          const location = response.headers.get('location');
          if (!location) {
            throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { reason: 'IO_ERROR' });
          }
          finalUrl = new URL(location, finalUrl);
          if ((finalUrl.protocol !== 'http:' && finalUrl.protocol !== 'https:') ||
              finalUrl.username || finalUrl.password) {
            throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { reason: 'PERMISSION_DENIED' });
          }
        }
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') {
          throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { reason: 'IO_ERROR' });
        }
        if (error instanceof LibraryServiceError) throw error;
        throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { reason: 'IO_ERROR', cause: error });
      }

      if (!response) {
        throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { reason: 'IO_ERROR' });
      }

      // Validate HTTP status.
      if (response.status < 200 || response.status >= 300) {
        throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
          reason: 'IO_ERROR',
          cause: new Error(`HTTP ${response.status}`),
        });
      }

      // Validate Content-Type.
      const contentType = normalizeRemoteContentType(response.headers.get('content-type'));
      const contentTypeFailure = remoteMediaValidationFailure(contentType);
      if (contentTypeFailure) {
        throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
          reason: contentTypeFailure,
          cause: new Error(contentTypeFailure === 'MIME_TYPE_MISSING'
            ? 'The response did not declare Content-Type.'
            : `Unsupported Content-Type: ${contentType}`),
        });
      }

      const declaredLengthText = response.headers.get('content-length');
      const declaredLength = declaredLengthText === null ? MAX_DOWNLOAD_BYTES : Number(declaredLengthText);
      if (!Number.isSafeInteger(declaredLength) || declaredLength < 0 || declaredLength > MAX_DOWNLOAD_BYTES) {
        throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
          reason: 'UNSUPPORTED_FILE_ENTRY',
          cause: new Error('Invalid or oversized Content-Length.'),
        });
      }

      // Determine filename.
      let filename: string;
      const contentDisposition = response.headers.get('content-disposition');
      if (contentDisposition) {
        const cdFilename = parseContentDispositionFilename(contentDisposition);
        if (cdFilename) {
          filename = cleanFilename(cdFilename);
        } else {
          filename = filenameFromUrl(finalUrl.href, contentType);
        }
      } else {
        filename = filenameFromUrl(finalUrl.href, contentType);
      }

      // Ensure filename has a reasonable extension that matches content-type.
      const fileExt = path.posix.extname(filename).toLowerCase();
      if (fileExt === '' || fileExt === '.') {
        const ctExt = extensionForContentType(contentType);
        if (ctExt) filename = `${filename}${ctExt}`;
      } else if (!filenameMatchesRemoteContentType(filename, contentType)) {
        throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
          reason: 'MIME_EXTENSION_MISMATCH',
          cause: new Error(`Filename extension ${fileExt} does not match ${contentType}.`),
        });
      }

      // Stream directly to the stage file with a running size limit.
      if (!response.body) {
        throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { reason: 'IO_ERROR' });
      }
      assertNameWithinFsLimit(filename);
      mkdirSync(extensionStagingRoot, { recursive: true, mode: 0o700 });
      const available = statfsSync(extensionStagingRoot);
      if (available.bavail * available.bsize < declaredLength) throw new LibraryServiceError('DISK_FULL');
      mkdirSync(downloadDirectory, { mode: 0o700 });
      createdDownloadDirectory = true;
      const stageFilePath = path.join(downloadDirectory, filename);
      const writer = createWriteStream(stageFilePath, { flags: 'wx', mode: 0o600 });
      let writerFailure: Error | undefined;
      writer.on('error', (error) => { writerFailure = error; });
      const waitForWriter = (event: 'drain' | 'finish'): Promise<void> =>
        new Promise((resolve, reject) => {
          const onReady = () => { cleanup(); resolve(); };
          const onError = (error: Error) => { cleanup(); reject(error); };
          const cleanup = () => {
            writer.removeListener(event, onReady);
            writer.removeListener('error', onError);
          };
          writer.once(event, onReady);
          writer.once('error', onError);
        });
      let totalBytes = 0;
      const magicProbe = new RemoteMediaMagicProbe();
      let magicValidated = false;
      try {
        for await (const value of response.body) {
          if (writerFailure) throw writerFailure;
          totalBytes += value.byteLength;
          if (totalBytes > MAX_DOWNLOAD_BYTES) {
            response.cancel();
            throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
              reason: 'UNSUPPORTED_FILE_ENTRY',
              cause: new Error('File exceeds 500 MB limit.'),
            });
          }
          magicProbe.add(value);
          if (!magicValidated && magicProbe.canValidate(contentType)) {
            if (!magicProbe.matches(contentType)) {
              response.cancel();
              throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
                reason: 'MAGIC_BYTES_MISMATCH',
                cause: new Error(`File signature does not match ${contentType}.`),
              });
            }
            magicValidated = true;
          }
          if (!writer.write(Buffer.from(value))) {
            await waitForWriter('drain');
          }
        }
        if (!magicValidated && !magicProbe.matches(contentType)) {
          throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
            reason: 'MAGIC_BYTES_MISMATCH',
            cause: new Error(`File signature does not match ${contentType}.`),
          });
        }
        writer.end();
        if (writerFailure) throw writerFailure;
        await waitForWriter('finish');
        if (writerFailure) throw writerFailure;
      } finally {
        try { response.cancel(); } catch { /* Already released. */ }
        if (!writer.closed) {
          await new Promise<void>((resolve) => {
            writer.once('close', resolve);
            writer.destroy();
          });
        }
        if (downloadTimer) clearTimeout(downloadTimer);
        downloadTimer = undefined;
      }
      // The network-specific trust boundary ends here. The downloaded bytes
      // now enter the exact same extension/import kernel as browser uploads and
      // ordinary file imports, including staging, conflict planning, journaling,
      // metadata, leases, rollback and recovery.
      importDelegated = true;
      return await this.saveAssetFromFile({
        libraryId: input.libraryId,
        ...(input.targetFolderId === undefined ? {} : { targetFolderId: input.targetFolderId }),
        ...(input.sourcePageUrl === undefined ? {} : { sourcePageUrl: input.sourcePageUrl }),
        mediaUrl: input.mediaUrl,
        stagedFilePath: stageFilePath,
        contentType,
        filename,
      });
    } catch (error) {
      if (downloadTimer) clearTimeout(downloadTimer);
      try { response?.cancel(); } catch { /* Best effort socket cleanup. */ }
      if (!importDelegated) {
        this.diagnose('extension-save.failed', sanitizedUrlDiagnosticError(error), {
          libraryId: input.libraryId,
          targetHost: parsedUrl.hostname,
          ...(input.sourcePageUrl
            ? { sourcePageUrl: sanitizedUrlForDiagnostic(input.sourcePageUrl) }
            : {}),
          mediaUrl: sanitizedUrlForDiagnostic(input.mediaUrl),
        });
      }
      throw serviceError(error, 'INVALID_IMPORT_SOURCE');
    } finally {
      if (createdDownloadDirectory) {
        try {
          removePathWithSyncRetry(downloadDirectory);
        } catch (error) {
          this.diagnose('extension-save.download-cleanup', error, { libraryId: input.libraryId });
        }
      }
    }
  },

  /**
   * Import media already fetched by the browser extension (Serpent-1jyi).
   * Main stages the bytes under a temp directory; Worker copies into the
   * library operation stage and reuses the URL-import commit path.
   */
    async saveAssetFromFile(this: LibraryServiceHost, input: {
    libraryId: string;
    targetFolderId?: string;
    sourcePageUrl?: string;
    mediaUrl?: string;
    stagedFilePath: string;
    contentType: string;
    filename: string;
  }): Promise<{ asset: AssetSummary; duplicate?: true }> {
    const openLibrary = this.requireOpenLibrary(input.libraryId);

    let stagedAbsolute: string;
    try {
      stagedAbsolute = realpathSync(input.stagedFilePath);
    } catch (error) {
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { reason: 'IO_ERROR', cause: error });
    }
    let stagedStat: Stats;
    try {
      stagedStat = lstatSync(stagedAbsolute);
    } catch (error) {
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { reason: 'IO_ERROR', cause: error });
    }
    if (!stagedStat.isFile() || stagedStat.isSymbolicLink()) {
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { reason: 'UNSUPPORTED_FILE_ENTRY' });
    }
    if (stagedStat.size <= 0 || stagedStat.size > MAX_DOWNLOAD_BYTES) {
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
        reason: 'UNSUPPORTED_FILE_ENTRY',
        cause: new Error('Invalid or oversized staged file.'),
      });
    }

    const contentType = normalizeRemoteContentType(input.contentType);
    const contentTypeFailure = remoteMediaValidationFailure(contentType);
    if (contentTypeFailure) {
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
        reason: contentTypeFailure,
        cause: new Error(
          contentTypeFailure === 'MIME_TYPE_MISSING'
            ? 'The upload did not declare Content-Type.'
            : `Unsupported Content-Type: ${contentType}`,
        ),
      });
    }

    let filename = cleanFilename(input.filename);
    const fileExt = path.posix.extname(filename).toLowerCase();
    if (fileExt === '' || fileExt === '.') {
      const ctExt = extensionForContentType(contentType);
      if (ctExt) filename = `${filename}${ctExt}`;
    } else if (!filenameMatchesRemoteContentType(filename, contentType)) {
      const ctExt = extensionForContentType(contentType);
      if (!ctExt) {
        throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
          reason: 'MIME_EXTENSION_MISMATCH',
          cause: new Error(`Filename extension ${fileExt} does not match ${contentType}.`),
        });
      }
      // Browser uploads often carry CDN URL extensions that disagree with the
      // declared Content-Type; magic-byte validation below is authoritative.
      filename = `${path.posix.basename(filename, fileExt)}${ctExt}`;
    }

    const magicProbe = new RemoteMediaMagicProbe();
    const probeFd = openSync(stagedAbsolute, 'r');
    try {
      const probeBuf = Buffer.alloc(32);
      const bytesRead = readSync(probeFd, probeBuf, 0, 32, 0);
      magicProbe.add(probeBuf.subarray(0, bytesRead));
    } finally {
      closeSync(probeFd);
    }
    if (!magicProbe.matches(contentType)) {
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
        reason: 'MAGIC_BYTES_MISMATCH',
        cause: new Error(`File signature does not match ${contentType}.`),
      });
    }

    // The browser upload has already passed the extension-specific trust
    // boundary above. From this point on, give it the same source shape as a
    // normal file import so destination naming, duplicate decisions, the
    // operation journal, leases, rollback and metadata all share one kernel.
    // Remote filenames are the only input that can exceed the filesystem
    // component limit (local sources are already bounded by the filesystem
    // itself); assert before copying so both platforms surface the same
    // PATH_LIMIT_EXCEEDED instead of an OS error misread as a missing source.
    assertNameWithinFsLimit(filename);
    const extensionStagingRoot = this.options.extensionStagingRoot ?? tmpdir();
    let sourceDirectory: string | undefined;
    try {
      let sourcePath = stagedAbsolute;
      if (path.basename(stagedAbsolute) !== filename) {
        mkdirSync(extensionStagingRoot, { recursive: true, mode: 0o700 });
        const available = statfsSync(extensionStagingRoot);
        if (available.bavail * available.bsize < stagedStat.size) throw new LibraryServiceError('DISK_FULL');
        sourceDirectory = mkdtempSync(path.join(extensionStagingRoot, 'serpent-extension-import-'));
        sourcePath = path.join(sourceDirectory, filename);
        copyFileExclusive(stagedAbsolute, sourcePath);
      }

      const prepared = this.prepareOrExecuteImport({
        libraryId: input.libraryId,
        ...(input.targetFolderId === undefined ? {} : { targetFolderId: input.targetFolderId }),
        sourceKind: 'files',
        sourcePaths: [sourcePath],
        dedupeSameNameByContent: true,
        suppressImportedEvent: true,
        ...(input.sourcePageUrl === undefined ? {} : { sourcePageUrl: input.sourcePageUrl }),
      });
      const duplicateAssetId = isImportConflictPlan(prepared)
        ? prepared.examples.find((example) => example.existingAssetId !== undefined)?.existingAssetId
        : undefined;
      const completion = this.finishImportWithoutUserDecision(prepared, {
        suspectedDuplicate: 'skip',
        nameConflict: 'keep-both',
      });
      const asset = completion.assets[0];
      if (asset !== undefined) return { asset };

      // The conflict plan already identified the matching content by its
      // indexed hash. Resolve only that row instead of rehashing the library
      // and materializing every AssetSummary to recover the skipped asset.
      if (duplicateAssetId !== undefined) {
        const existing = this.listAssetSummariesByIds(openLibrary, [duplicateAssetId])[0];
        if (existing !== undefined) return { asset: existing, duplicate: true };
      }
      throw new LibraryServiceError('IMPORT_APPLY_FAILED');
    } catch (error) {
      this.diagnose('extension-save-file.failed', sanitizedUrlDiagnosticError(error), {
        libraryId: input.libraryId,
        ...(input.sourcePageUrl
          ? { sourcePageUrl: sanitizedUrlForDiagnostic(input.sourcePageUrl) }
          : {}),
        ...(input.mediaUrl ? { mediaUrl: sanitizedUrlForDiagnostic(input.mediaUrl) } : {}),
        contentType,
      });
      throw serviceError(error, 'INVALID_IMPORT_SOURCE');
    } finally {
      if (sourceDirectory !== undefined) {
        try {
          removePathWithSyncRetry(sourceDirectory);
        } catch (error) {
          this.diagnose('extension-save.import-cleanup', error, { libraryId: input.libraryId });
        }
      }
    }
  },

  // ── Library Export / Import ────────────────────────────────────────

    nextImportProgressSequence(this: LibraryServiceHost, 
    importId: string,
    phase: ImportProgressEvent['phase'],
  ): number {
    const sequence = (this.importProgressSequences.get(importId) ?? 0) + 1;
    if (phase === 'complete' || phase === 'cancelled' || phase === 'failed') {
      this.importProgressSequences.delete(importId);
    } else {
      this.importProgressSequences.set(importId, sequence);
    }
    return sequence;
  },

  emitProgress(this: LibraryServiceHost, event: ExportProgressEvent | ImportProgressEvent | DeleteProgressEvent | FileBatchProgressEvent): void {
    const stamped =
      event.type === 'import.progress'
        ? {
            ...event,
            sequence: this.nextImportProgressSequence(event.importId, event.phase),
          }
        : event;
    try {
      this.options.onProgress?.(stamped);
    } catch {
      // Progress is best effort and must never throw back into an operation.
    }
  },

  emitManagedImportProgress(this: LibraryServiceHost, 
    importId: string,
    phase: ImportProgressEvent['phase'],
    filesProcessed: number,
    totalFiles: number,
    bytesProcessed: number,
    totalBytes: number,
  ): void {
    this.emitProgress({
      type: 'import.progress',
      importId,
      phase,
      cancelable: true,
      filesProcessed,
      totalFiles,
      bytesProcessed,
      totalBytes,
    });
  },

  emitLinkedFolderImportProgress(this: LibraryServiceHost, 
    importId: string,
    phase: ImportProgressEvent['phase'],
    filesProcessed: number,
    totalFiles: number,
    bytesProcessed: number,
    totalBytes: number,
  ): void {
    this.emitProgress({
      type: 'import.progress',
      importId,
      phase,
      cancelable: false,
      copiesFiles: false,
      filesProcessed,
      totalFiles,
      bytesProcessed,
      totalBytes,
    });
  },

  emitDeleteProgress(this: LibraryServiceHost, event: Omit<DeleteProgressEvent, 'type'>): void {
    this.emitProgress({ type: 'delete.progress', ...event });
  },

  stageOneImportSourceEntry(this: LibraryServiceHost, input: {
    openLibrary: OpenLibrary;
    entry: ImportSourceEntry;
    stagedPath: string;
    skipContentHash: boolean;
    batchSize?: number;
  }): ImportSourceEntry {
    const isImage = !input.skipContentHash
      && !input.entry.eagleMetadata?.width
      && LibraryServiceState.detectMediaType(input.entry.destinationRelativePath) === 'image';
    const fsyncStage = !input.skipContentHash;
    const copyResult = this.copySourceSnapshotDetailed(
      input.entry,
      input.stagedPath,
      input.skipContentHash
        ? { bulk: true }
        : {
            computeHashes: true,
            probeImageDimensions: isImage,
            fsyncStage,
          },
    );
    let byteSize = copyResult.byteSize;
    let sha256 = copyResult.sha256;
    let contentFingerprint = copyResult.contentFingerprint;
    let probedDimensions = copyResult.probedDimensions;
    let convertedSourcePageUrl: string | undefined;
    const sourceExt = path.extname(input.entry.sourcePath).toLowerCase();
    if (
      (ONLINE_SHORTCUT_IMPORT_EXTENSIONS as readonly string[]).includes(sourceExt)
      && isOnlineAssetExtension(input.entry.destinationRelativePath)
    ) {
      try {
        const converted = convertShortcutBufferToOnlineDescriptor(
          path.basename(input.entry.sourcePath),
          readFileSync(input.stagedPath),
        );
        if (converted) {
          writeFileSync(input.stagedPath, converted.serializedJson, 'utf-8');
          byteSize = Buffer.byteLength(converted.serializedJson, 'utf-8');
          convertedSourcePageUrl = converted.sourcePageUrl;
          if (!input.skipContentHash) {
            const updatedHashes = hashInMemoryBuffer(converted.serializedJson);
            sha256 = updatedHashes.sha256;
            contentFingerprint = updatedHashes.contentFingerprint;
          }
          probedDimensions = null;
        }
      } catch {
        // Leave copied bytes untouched if shortcut parsing fails unexpectedly.
      }
    }
    const sourcePageUrl = input.entry.sourcePageUrl ?? convertedSourcePageUrl;
    if (input.skipContentHash) {
      const staged: ImportSourceEntry = {
        ...input.entry,
        ...(sourcePageUrl === undefined ? {} : { sourcePageUrl }),
        byteSize,
        sourcePath: input.stagedPath,
      };
      if (input.entry.eagleMetadata?.thumbnailPath) {
        try {
          const copied = this.copyEagleThumbnailFile(
            input.openLibrary,
            input.entry.destinationRelativePath,
            input.entry.eagleMetadata,
          );
          if (copied) staged.copiedThumbnail = copied;
        } catch (error) {
          this.diagnose('eagle-import.thumbnail-skipped', error, {
            reason: 'EAGLE_THUMBNAIL_FAILED',
          });
        }
      }
      return staged;
    }
    if (!sha256 || !contentFingerprint) {
      const fallbackHashes = sha256AndContentFingerprintFileAtPath(input.stagedPath);
      sha256 = fallbackHashes.sha256;
      contentFingerprint = fallbackHashes.contentFingerprint;
    }
    return {
      ...input.entry,
      ...(sourcePageUrl === undefined ? {} : { sourcePageUrl }),
      ...(probedDimensions !== undefined ? { probedDimensions } : {}),
      byteSize,
      sha256,
      contentFingerprint,
      sourcePath: input.stagedPath,
    };
  },

  finishClipboardMoveSource(this: LibraryServiceHost, entry: ImportSourceEntry, destinationPath: string): boolean {
    const sourcePath = entry.clipboardMoveSource;
    if (!sourcePath) return true;
    try {
      if (this.transferPathKey(sourcePath) === this.transferPathKey(destinationPath)) return true;
      const current = lstatSync(sourcePath, { bigint: true });
      if (!current.isFile() || !sameSourceSnapshot(entry.sourceSnapshot, sourceSnapshot(current))) return false;
      const expectedHash = entry.sha256 ?? sha256FileAtPath(destinationPath);
      if (sha256FileAtPath(sourcePath) !== expectedHash || sha256FileAtPath(destinationPath) !== expectedHash) return false;
      if (!sameSourceSnapshot(entry.sourceSnapshot, sourceSnapshot(lstatSync(sourcePath, { bigint: true })))) return false;
      unlinkSync(sourcePath);
      return true;
    } catch (error) {
      this.diagnose('clipboard.move.source-retained', error);
      return false;
    }
  },

  stageImportSourceEntries(this: LibraryServiceHost, input: {
    openLibrary: OpenLibrary;
    entries: ImportSourceEntry[];
    stagePath: string;
    skipContentHash: boolean;
    onStagedEntry?: (processedCount: number, bytesProcessed: number) => void;
    importId?: string;
    totalFiles: number;
    totalBytes: number;
    cancelState?: TransferCancelState;
    yieldCheckpoints?: boolean;
    skipRemainingSourceFailures?: boolean;
    stageNameOffset?: number;
    skipped?: SkippedImportSource[];
  }): ImportSourceEntry[] | Promise<ImportSourceEntry[]> {
    const stagedEntries: ImportSourceEntry[] = [];
    const skipped = input.skipped ?? [];
    const throttle = createProgressThrottle();
    let bytesProcessed = 0;
    const stageNameOffset = input.stageNameOffset ?? 0;
    const stageIndex = (index: number): void => {
      if (input.cancelState?.cancelled) {
        if (input.cancelState.mode === 'stop') return;
        if (input.importId) {
          this.emitManagedImportProgress(
            input.importId,
            'cancelled',
            index,
            input.totalFiles,
            bytesProcessed,
            input.totalBytes,
          );
        }
        throw new LibraryServiceError('CANCELLED');
      }
      const entry = input.entries[index]!;
      const stagedPath = path.join(
        input.stagePath,
        String(stageNameOffset + stagedEntries.length),
      );
      try {
        const staged = this.stageOneImportSourceEntry({
          openLibrary: input.openLibrary,
          entry,
          stagedPath,
          skipContentHash: input.skipContentHash,
          batchSize: input.totalFiles,
        });
        stagedEntries.push(staged);
        bytesProcessed += staged.byteSize;
        input.onStagedEntry?.(index + 1, staged.byteSize);
      } catch (error) {
        if (!isSkippableImportSourceFailure(error)) throw error;
        const skippedEntry = skippedImportSourceFromError(error, entry.sourcePath);
        skipped.push(skippedEntry);
        if (!input.skipRemainingSourceFailures) {
          throw new ImportSourceFailurePause(
            [skippedEntry],
            stagedEntries,
            input.entries.slice(index + 1),
            skipped,
          );
        }
      }
      if (index === 0) this.failAt('crash-during-prepare-stage');
      if (
        input.importId
        && throttle.shouldEmit(index === input.entries.length - 1)
      ) {
        this.emitManagedImportProgress(
          input.importId,
          'copy',
          index + 1,
          input.totalFiles,
          bytesProcessed,
          input.totalBytes,
        );
      }
    };
    if (input.yieldCheckpoints) {
      return (async () => {
        if (input.importId) {
          this.emitManagedImportProgress(
            input.importId,
            'copy',
            0,
            input.totalFiles,
            0,
            input.totalBytes,
          );
        }
        for (let index = 0; index < input.entries.length; index += 1) {
          await transferCheckpoint();
          if (input.cancelState?.cancelled && input.cancelState.mode === 'stop') {
            break;
          }
          stageIndex(index);
        }
        if (
          input.cancelState?.cancelled
          && input.cancelState.mode === 'stop'
          && stagedEntries.length === 0
        ) {
          if (input.importId) {
            this.emitManagedImportProgress(
              input.importId,
              'cancelled',
              0,
              input.totalFiles,
              0,
              input.totalBytes,
            );
          }
          throw new LibraryServiceError('CANCELLED');
        }
        return stagedEntries;
      })();
    }
    for (let index = 0; index < input.entries.length; index += 1) {
      if (input.cancelState?.cancelled && input.cancelState.mode === 'stop') {
        break;
      }
      stageIndex(index);
    }
    if (
      input.cancelState?.cancelled
      && input.cancelState.mode === 'stop'
      && stagedEntries.length === 0
    ) {
      if (input.importId) {
        this.emitManagedImportProgress(
          input.importId,
          'cancelled',
          0,
          input.totalFiles,
          0,
          input.totalBytes,
        );
      }
      throw new LibraryServiceError('CANCELLED');
    }
    return stagedEntries;
  },
};
