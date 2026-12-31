import { LibraryServiceError, type ManagedFolderRow, type OperationHistoryGroupStepInput, type OperationManifest, type OperationRow, type RestoreOperationManifest, assertRecoveryOwnership, serviceError, SimulatedCrashError, type TrashSelectionResult } from '../infra/domain-models-and-errors';
import { sqliteAllInChunks, withSqliteInPredicate } from '../../sqlite-in';
import { randomUUID } from 'node:crypto';
import { createProgressThrottle, isMissingPathError, isUnreadablePathError, realDirectoryExists, realFileExists } from '../infra/process-and-fs-runtime';
import path from 'node:path';
import { existsSync, lstatSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { createSearchIndexPathUpdater, deleteAssetsCascadeBatch } from '../../mutation-fastpath';
import { isPortablePathEqualOrDescendant, portablePathIdentity } from '../../library-rules';
import { ImportDestinationDirectoryCache } from '../../import-destination-directory-cache';
import { type LibraryJobLease, renewJobLeaseIfDue, LibraryWriteCoordinator, LibraryWriteCoordinatorError } from '../../library-write-coordinator';
import type { HistoryRecipe, HistorySource } from '../../operation-history';
import type { AssetSummary } from '../../../shared/asset-types';
import type { PublicErrorReason } from '../../../shared/protocol/errors';
import type { LibraryServiceHost } from '../service-host';

export interface AssetTrashRestorePublic {
  trashAssets(input: {
    libraryId: string;
    assetIds: string[];
    /** Folder deletion intentionally includes assets hidden by ignore rules. */
    allowExplicitlyIgnored?: boolean;
    operationId?: string;
  }): { trashedCount: number; operationId: string };
  trashSelection(input: {
    libraryId: string;
    assetIds: readonly string[];
    folderIds: readonly string[];
    source?: HistorySource;
    sourceReference?: string | null;
  }): TrashSelectionResult;
  previewRestoreAssets(input: {
    libraryId: string;
    assetIds: string[];
    targetFolderId?: string | null;
  }): { hasNameConflicts: boolean };
  restoreAssets(input: {
    libraryId: string;
    assetIds: string[];
    targetFolderId?: string | null;
    conflictStrategy?: 'keep-both' | 'replace' | 'skip';
  }): { restoredCount: number; assets: AssetSummary[]; operationId: string };
  undoTrashAssets(input: {
    libraryId: string;
    operationId: string;
    /** History replay must never acknowledge a partially restored batch. */
    requireAll?: boolean;
  }): {
    restoredCount: number;
    skippedCount: number;
    assets: AssetSummary[];
  };
  restoreAssetsIfOriginalVacant(input: {
    libraryId: string;
    assetIds: string[];
    /** Reject before mutation when any requested asset cannot be restored. */
    requireAll?: boolean;
  }): {
    restoredCount: number;
    skippedCount: number;
    skipped: Array<{
      assetId: string;
      reason: 'original_folder_missing' | 'name_conflict' | 'trash_file_missing';
    }>;
    assets: AssetSummary[];
  };
  deleteAssetsFromDisk(input: {
    libraryId: string;
    assetIds: string[];
  }): { deletedCount: number };
  deleteAssetsPermanent(input: {
    libraryId: string;
    assetIds: string[];
    suppressProgress?: boolean;
    onFileProcessed?: (count: number) => void;
  }): { deletedCount: number; skippedCount: number; skippedReasons: Array<{ assetId: string; reason: PublicErrorReason }> };
}

export type AssetTrashRestoreInternal = Record<never, never>;

export const assetTrashRestoreDomain: AssetTrashRestorePublic & ThisType<LibraryServiceHost> = {
  trashAssets(this: LibraryServiceHost, input: {
    libraryId: string;
    assetIds: string[];
    /** Folder deletion intentionally includes assets hidden by ignore rules. */
    allowExplicitlyIgnored?: boolean;
    operationId?: string;
  }): { trashedCount: number; operationId: string } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    if (!input.allowExplicitlyIgnored) {
      this.assertAssetsNotExplicitlyIgnored(openLibrary, input.assetIds);
    }
    if (input.assetIds.length === 0 || new Set(input.assetIds).size !== input.assetIds.length) {
      throw new LibraryServiceError('INVALID_SELECTION');
    }
    const logicalCount = this.countLogicalAssetUnits(
      openLibrary,
      input.assetIds,
    );
    const assetIds = this.expandAssetIdsToSequenceMembers(
      openLibrary,
      input.assetIds,
    );
    if (assetIds.length === 0 || new Set(assetIds).size !== assetIds.length) {
      throw new LibraryServiceError('INVALID_SELECTION');
    }

    // Validate all assets are managed, active, and exist.
    const rows = sqliteAllInChunks<string, {
      asset_id: string;
      relative_file_path: string;
      managed_folder_id: string | null;
    }>({
      connection: openLibrary.connection,
      values: assetIds,
      buildSql: (placeholders) =>
        `SELECT a.asset_id, a.relative_file_path, a.managed_folder_id
           FROM assets a
          WHERE a.asset_id IN (${placeholders})
            AND a.location_kind = 'managed'
            AND a.deleted_at IS NULL`,
    });

    const foundIds = new Set(rows.map((r) => r.asset_id));
    for (const id of assetIds) {
      if (!foundIds.has(id)) {
        const exists = openLibrary.connection
          .prepare('SELECT location_kind, deleted_at FROM assets WHERE asset_id = ?')
          .get(id) as { location_kind: string; deleted_at: string | null } | undefined;
        if (!exists) throw new LibraryServiceError('ASSET_NOT_FOUND');
        if (exists.location_kind !== 'managed') throw new LibraryServiceError('ASSET_NOT_MANAGED');
        if (exists.deleted_at !== null) throw new LibraryServiceError('ASSET_ALREADY_TRASHED');
      }
    }

    const movedEntries: Array<{
      assetId: string;
      originalPath: string;
      trashName: string;
    }> = [];
    const operationId = input.operationId ?? randomUUID();
    const totalDeleteFiles = rows.length;
    let deletedFilesProcessed = 0;
    const deleteThrottle = createProgressThrottle();
    this.emitDeleteProgress({
      operationId,
      libraryId: input.libraryId,
      kind: 'trash',
      phase: 'run',
      filesProcessed: 0,
      totalFiles: totalDeleteFiles,
    });

    try {
      // Phase 1: move files to trash when the source still exists on disk.
      // Already-missing managed assets are metadata-only trash rows.
      for (const row of rows) {
        const filename = path.posix.basename(row.relative_file_path);
        const sourcePath = this.folderPath(openLibrary, row.relative_file_path);
        let sourceExists = false;
        try {
          const sourceStat = lstatSync(sourcePath, { bigint: true });
          sourceExists = sourceStat.isFile() && !sourceStat.isSymbolicLink();
        } catch (error) {
          if (!isUnreadablePathError(error)) {
            throw new LibraryServiceError('LIBRARY_IO_ERROR', { reason: 'IO_ERROR', cause: error });
          }
        }
        if (!sourceExists) {
          deletedFilesProcessed += 1;
          continue;
        }

        const trashDir = path.join(openLibrary.summary.libraryPath, '.serpent', 'trash', row.asset_id);
        mkdirSync(trashDir, { recursive: true });
        const trashFilePath = path.join(trashDir, filename);
        renameSync(sourcePath, trashFilePath);
        movedEntries.push({
          assetId: row.asset_id,
          originalPath: sourcePath,
          trashName: filename,
        });
        deletedFilesProcessed += 1;
        if (deleteThrottle.shouldEmit(deletedFilesProcessed === totalDeleteFiles)) {
          this.emitDeleteProgress({
            operationId,
            libraryId: input.libraryId,
            kind: 'trash',
            phase: 'run',
            filesProcessed: deletedFilesProcessed,
            totalFiles: totalDeleteFiles,
          });
        }
      }

      // Phase 2: write file_operations + update DB in a single transaction
      const now = new Date().toISOString();
      const trashRelativePrefix = '__trash__';
      const prevBrowseSeq = this.tryGetBrowseChangeSequence(openLibrary);

      openLibrary.connection.transaction(() => {
        // Keep sequence membership so trash lists one sequence card and restore
        // can bring the whole run back intact (Serpent-vijg).
        const manifest: OperationManifest = {
          version: 1,
          files: rows.map((row) => ({
            backupName: row.asset_id,
            destinationRelativePath: `${trashRelativePrefix}/${row.asset_id}/${path.posix.basename(row.relative_file_path)}`,
            hadDestination: false,
            stageName: row.asset_id,
          })),
          directories: [],
        };

        openLibrary.connection
          .prepare(
            `INSERT INTO file_operations
               (operation_id, kind, status, manifest_json, error_code, created_at, updated_at)
             VALUES (?, 'trash', 'committed', ?, NULL, ?, ?)`,
          )
          .run(operationId, JSON.stringify(manifest), now, now);

        const updateTrashStmt = openLibrary.connection.prepare(
          `UPDATE assets
              SET relative_file_path = ?, managed_folder_id = NULL,
                  path_identity = ?, deleted_at = ?,
                  trashed_from_relative_path = ?, trashed_from_folder_id = ?,
                  updated_at = ?
            WHERE asset_id = ?`,
        );
        const searchPathUpdater = createSearchIndexPathUpdater(
          openLibrary.connection,
          (id) => this.syncAssetSearchContent(openLibrary.connection, id),
        );

        for (const row of rows) {
          const filename = path.posix.basename(row.relative_file_path);
          const trashRelativePath = `${trashRelativePrefix}/${row.asset_id}/${filename}`;
          const trashPathIdentity = portablePathIdentity(trashRelativePath);

          updateTrashStmt.run(
            trashRelativePath,
            trashPathIdentity,
            now,
            row.relative_file_path,
            row.managed_folder_id,
            now,
            row.asset_id,
          );
          searchPathUpdater.updatePathOnly(row.asset_id, trashRelativePath);
        }
      })();

      if (prevBrowseSeq !== undefined) {
        this.promoteBrowseCachesAfterPureRemoval(openLibrary, prevBrowseSeq, assetIds);
      }

      // Soft-delete is a library mutation, not only a local UI action. Emit
      // after the filesystem move and DB transaction both succeed so other
      // renderer windows, plugins, and automation refresh their trash count.
      this.cancelAiJobsForAssets(input.libraryId, assetIds);
      this.emitClientAssetsChanged(input.libraryId, assetIds.length, true);

      this.emitDeleteProgress({
        operationId,
        libraryId: input.libraryId,
        kind: 'trash',
        phase: 'complete',
        filesProcessed: totalDeleteFiles,
        totalFiles: totalDeleteFiles,
      });
      return { trashedCount: logicalCount, operationId };
    } catch (error) {
      this.emitDeleteProgress({
        operationId,
        libraryId: input.libraryId,
        kind: 'trash',
        phase: 'failed',
        filesProcessed: deletedFilesProcessed,
        totalFiles: totalDeleteFiles,
      });
      // Rollback filesystem: move trashed files back
      for (const entry of [...movedEntries].reverse()) {
        try {
          const trashDir = path.join(openLibrary.summary.libraryPath, '.serpent', 'trash', entry.assetId);
          const trashFilePath = path.join(trashDir, entry.trashName);
          if (existsSync(trashFilePath)) {
            mkdirSync(path.dirname(entry.originalPath), { recursive: true });
            renameSync(trashFilePath, entry.originalPath);
          }
        } catch {
          // Best-effort rollback; the DB transaction was not committed.
        }
      }
      throw serviceError(error, 'LIBRARY_NOT_WRITABLE');
    }
  },

  /**
   * Desktop-only mixed trash batch. The Worker owns the selection snapshot,
   * parent/child collapse, forward execution, compensation and one history
   * entry; the Renderer never loops individual trash commands.
   */
    trashSelection(this: LibraryServiceHost, input: {
    libraryId: string;
    assetIds: readonly string[];
    folderIds: readonly string[];
    source?: HistorySource;
    sourceReference?: string | null;
  }): TrashSelectionResult {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    const assetIds = [...input.assetIds];
    const folderIds = [...input.folderIds];
    if (assetIds.length === 0 && folderIds.length === 0) {
      throw new LibraryServiceError('INVALID_SELECTION');
    }
    if (
      new Set(assetIds).size !== assetIds.length
      || new Set(folderIds).size !== folderIds.length
      || assetIds.length > 10_000
      || folderIds.length > 10_000
    ) {
      throw new LibraryServiceError('INVALID_SELECTION');
    }

    // Resolve and collapse folders before touching either the filesystem or
    // the history table. Selecting a parent and child is one logical target.
    const folderRows = folderIds.map((folderId) => {
      const row = openLibrary.connection.prepare(
        'SELECT folder_id, parent_folder_id, name, relative_path, path_identity FROM managed_folders WHERE folder_id = ?',
      ).get(folderId) as ManagedFolderRow | undefined;
      if (!row) throw new LibraryServiceError('FOLDER_NOT_FOUND');
      if (!realDirectoryExists(this.folderPath(openLibrary, row.relative_path))) {
        throw new LibraryServiceError('FOLDER_NOT_FOUND', { reason: 'SOURCE_NOT_FOUND' });
      }
      return row;
    });
    const roots = folderRows.filter((row) => !folderRows.some((other) => (
      other.folder_id !== row.folder_id
      && isPortablePathEqualOrDescendant(row.relative_path, other.relative_path)
      && portablePathIdentity(row.relative_path) !== portablePathIdentity(other.relative_path)
    )));

    const subtreeAssetIds = new Set<string>();
    const folderPlans = roots.map((root) => {
      const subtree = this.collectManagedFolderSubtree(openLibrary, root.folder_id);
      for (const assetId of subtree.assetIds) subtreeAssetIds.add(assetId);
      const tombstoneFolders = [...subtree.descendantFolders, subtree.folder];
      const tombstoneIds = tombstoneFolders.map(() => randomUUID());
      const rootTombstoneId = tombstoneIds[tombstoneFolders.length - 1];
      if (!rootTombstoneId) throw new LibraryServiceError('LIBRARY_CORRUPT');
      return {
        folderId: root.folder_id,
        operationId: randomUUID(),
        tombstoneIds,
        rootTombstoneId,
      };
    });

    // An explicit asset inside a selected folder is already covered by that
    // folder step. Assets outside selected subtrees retain normal single-asset
    // trash validation, including ignore rules.
    const independentAssetIds = assetIds.filter((assetId) => !subtreeAssetIds.has(assetId));
    if (independentAssetIds.length > 0) {
      this.assertAssetsNotExplicitlyIgnored(openLibrary, independentAssetIds);
      const rows = withSqliteInPredicate(
        openLibrary.connection,
        'asset_id',
        independentAssetIds,
        (sql, params) =>
          openLibrary.connection.prepare(
            `SELECT asset_id, location_kind, deleted_at
               FROM assets
              WHERE ${sql}`,
          ).all(...params) as Array<{
            asset_id: string;
            location_kind: string;
            deleted_at: string | null;
          }>,
      );
      const rowById = new Map(rows.map((row) => [row.asset_id, row]));
      for (const assetId of independentAssetIds) {
        const row = rowById.get(assetId);
        if (!row) throw new LibraryServiceError('ASSET_NOT_FOUND');
        if (row.location_kind !== 'managed') {
          throw new LibraryServiceError('ASSET_NOT_MANAGED');
        }
        if (row.deleted_at !== null) {
          throw new LibraryServiceError('ASSET_ALREADY_TRASHED');
        }
      }
    }

    type AssetPlan = { assetIds: string[]; operationId: string };
    type FolderPlan = (typeof folderPlans)[number];
    const assetPlans: AssetPlan[] = independentAssetIds.length === 0
      ? []
      : [{ assetIds: independentAssetIds, operationId: randomUUID() }];
    const historySteps: OperationHistoryGroupStepInput[] = [
      ...assetPlans.map((plan) => ({
        commandId: 'asset.trash',
        affectedEntities: plan.assetIds,
        forwardRecipe: {
          kind: 'asset-trash',
          version: 1,
          payload: { assetIds: plan.assetIds },
        } satisfies HistoryRecipe,
        inverseRecipe: {
          kind: 'asset-trash-undo',
          version: 1,
          payload: { operationId: plan.operationId },
        } satisfies HistoryRecipe,
      })),
      ...folderPlans.map((plan: FolderPlan) => ({
        commandId: 'folder.trash',
        affectedEntities: [plan.folderId],
        forwardRecipe: {
          kind: 'managed-folder-trash',
          version: 1,
          payload: { folderId: plan.folderId },
        } satisfies HistoryRecipe,
        inverseRecipe: {
          kind: 'managed-folder-restore',
          version: 1,
          payload: { tombstoneId: plan.rootTombstoneId },
        } satisfies HistoryRecipe,
      })),
    ];
    const affectedEntities = [...independentAssetIds, ...roots.map((row) => row.folder_id)];
    const history = this.recordOperationHistoryGroup({
      libraryId: input.libraryId,
      source: input.source,
      sourceReference: input.sourceReference,
      commandId: 'selection.trash',
      labelKey: 'history.selection.trash',
      labelArgs: { assets: 0, folders: roots.length },
      affectedCount: roots.length + independentAssetIds.length,
      affectedEntities,
      steps: historySteps,
      commit: false,
    });
    const completed: Array<
      | { kind: 'asset'; operationId: string }
      | { kind: 'folder'; tombstoneId: string }
    > = [];
    let trashedAssetCount = 0;
    let removedFolderCount = 0;
    try {
      for (const plan of assetPlans) {
        const result = this.trashAssets({
          libraryId: input.libraryId,
          assetIds: plan.assetIds,
          operationId: plan.operationId,
        });
        trashedAssetCount += result.trashedCount;
        completed.push({ kind: 'asset', operationId: result.operationId });
      }
      for (const plan of folderPlans) {
        const result = this.trashManagedFolder({
          libraryId: input.libraryId,
          folderId: plan.folderId,
          operationId: plan.operationId,
          tombstoneIds: plan.tombstoneIds,
        });
        trashedAssetCount += result.trashedAssetCount;
        removedFolderCount += result.removedFolderCount;
        completed.push({ kind: 'folder', tombstoneId: result.rootTombstoneId });
      }
      // Update the label only after the real logical counts are known. This is
      // a display projection; the recipes and entity set remain unchanged.
      openLibrary.connection.prepare(
        'UPDATE operation_history SET label_args_json = ?, affected_count = ?, updated_at = ? WHERE history_entry_id = ?',
      ).run(
        JSON.stringify({ assets: trashedAssetCount, folders: roots.length }),
        roots.length + trashedAssetCount,
        new Date().toISOString(),
        history.historyEntryId,
      );
      this.completeOperationHistoryGroup(input.libraryId, history.historyEntryId);
      return {
        historyEntryId: history.historyEntryId,
        removedFolderCount,
        trashedAssetCount,
        trashedFolderCount: roots.length,
      };
    } catch (error) {
      let compensationFailed = false;
      for (const step of [...completed].reverse()) {
        try {
          if (step.kind === 'asset') {
            this.undoTrashAssets({
              libraryId: input.libraryId,
              operationId: step.operationId,
              requireAll: true,
            });
          } else {
            this.restoreTrashedManagedFolder({
              libraryId: input.libraryId,
              tombstoneId: step.tombstoneId,
            });
          }
        } catch (rollbackError) {
          compensationFailed = true;
          this.diagnose('selection.trash.rollback', rollbackError, {
            libraryId: input.libraryId,
            historyEntryId: history.historyEntryId,
            stepKind: step.kind,
          });
        }
      }
      if (compensationFailed) {
        this.markOperationHistoryGroupStale(
          input.libraryId,
          history.historyEntryId,
          'BATCH_COMPENSATION_FAILED',
        );
      } else {
        this.discardOperationHistoryGroup(input.libraryId, history.historyEntryId);
      }
      throw serviceError(error, 'LIBRARY_NOT_WRITABLE');
    }
  },

  previewRestoreAssets(this: LibraryServiceHost, input: {
    libraryId: string;
    assetIds: string[];
    targetFolderId?: string | null;
  }): { hasNameConflicts: boolean } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const assetIds = input.assetIds;
    if (assetIds.length === 0 || new Set(assetIds).size !== assetIds.length) {
      throw new LibraryServiceError('INVALID_SELECTION');
    }

    const rows = sqliteAllInChunks<string, {
      asset_id: string;
      relative_file_path: string;
      deleted_at: string;
      trashed_from_relative_path: string;
      trashed_from_folder_id: string | null;
    }>({
      connection: openLibrary.connection,
      values: assetIds,
      buildSql: (placeholders) =>
        `SELECT a.asset_id, a.relative_file_path, a.deleted_at,
                a.trashed_from_relative_path, a.trashed_from_folder_id
           FROM assets a
          WHERE a.asset_id IN (${placeholders})
            AND a.deleted_at IS NOT NULL`,
    });

    const foundIds = new Set(rows.map((r) => r.asset_id));
    for (const id of assetIds) {
      if (!foundIds.has(id)) {
        const exists = openLibrary.connection
          .prepare('SELECT asset_id FROM assets WHERE asset_id = ?')
          .get(id);
        if (!exists) throw new LibraryServiceError('ASSET_NOT_FOUND');
        throw new LibraryServiceError('ASSET_NOT_TRASHED');
      }
    }

    const rowById = new Map(rows.map((row) => [row.asset_id, row]));
    const orderedRows = assetIds.map((assetId) => rowById.get(assetId)!);

    const hasExplicitTarget = input.targetFolderId !== undefined;
    let targetFolder: ManagedFolderRow | undefined;
    if (typeof input.targetFolderId === 'string') {
      targetFolder = this.targetFolder(openLibrary, input.targetFolderId);
    }

    const directoryCache = new ImportDestinationDirectoryCache();
    const folderPathCache = new Map<string, string>();
    const selectFolderStmt = openLibrary.connection.prepare(
      'SELECT folder_id, relative_path FROM managed_folders WHERE folder_id = ?',
    );
    const selectConflictStmt = openLibrary.connection.prepare(
      `SELECT asset_id FROM assets
          WHERE path_identity = ? AND location_kind = 'managed'
            AND deleted_at IS NULL AND asset_id != ?`,
    );

    for (const row of orderedRows) {
      const filename = path.posix.basename(row.trashed_from_relative_path);

      let targetFolderPath = '';
      if (targetFolder) {
        targetFolderPath = targetFolder.relative_path;
      } else if (!hasExplicitTarget && row.trashed_from_folder_id) {
        let cachedFolderPath = folderPathCache.get(row.trashed_from_folder_id);
        if (cachedFolderPath === undefined) {
          const origFolder = selectFolderStmt.get(row.trashed_from_folder_id) as
            | { folder_id: string; relative_path: string }
            | undefined;
          cachedFolderPath = origFolder?.relative_path ?? '';
          folderPathCache.set(row.trashed_from_folder_id, cachedFolderPath);
        }
        targetFolderPath = cachedFolderPath;
      }

      const destRelativePath = targetFolderPath
        ? path.posix.join(targetFolderPath, filename)
        : filename;
      const destIdentity = portablePathIdentity(destRelativePath);
      const activeConflict = selectConflictStmt.get(destIdentity, row.asset_id);
      const diskConflict = this.portableDiskDestination(
        openLibrary,
        destRelativePath,
        directoryCache,
        { snapshotFile: false },
      );
      if (activeConflict || diskConflict) {
        return { hasNameConflicts: true };
      }
    }

    return { hasNameConflicts: false };
  },

  restoreAssets(this: LibraryServiceHost, input: {
    libraryId: string;
    assetIds: string[];
    targetFolderId?: string | null;
    conflictStrategy?: 'keep-both' | 'replace' | 'skip';
  }): { restoredCount: number; assets: AssetSummary[]; operationId: string } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    if (input.assetIds.length === 0 || new Set(input.assetIds).size !== input.assetIds.length) {
      throw new LibraryServiceError('INVALID_SELECTION');
    }
    const assetIds = this.expandAssetIdsToSequenceMembers(
      openLibrary,
      input.assetIds,
    );
    if (assetIds.length === 0 || new Set(assetIds).size !== assetIds.length) {
      throw new LibraryServiceError('INVALID_SELECTION');
    }

    // Validate all assets are trashed (deleted_at IS NOT NULL).
    const rows = sqliteAllInChunks<string, {
      asset_id: string;
      relative_file_path: string;
      availability: string;
      deleted_at: string;
      trashed_from_relative_path: string;
      trashed_from_folder_id: string | null;
      trashed_from_tombstone_id: string | null;
      current_revision_id: string;
      byte_size: number;
      modified_at: string;
    }>({
      connection: openLibrary.connection,
      values: assetIds,
      buildSql: (placeholders) =>
        `SELECT a.asset_id, a.relative_file_path, a.availability, a.deleted_at,
                a.trashed_from_relative_path, a.trashed_from_folder_id,
                a.trashed_from_tombstone_id, a.current_revision_id,
                r.byte_size, r.modified_at
           FROM assets a
           JOIN revisions r ON r.revision_id = a.current_revision_id
          WHERE a.asset_id IN (${placeholders})
            AND a.deleted_at IS NOT NULL`,
    });

    const foundIds = new Set(rows.map((r) => r.asset_id));
    for (const id of assetIds) {
      if (!foundIds.has(id)) {
        const exists = openLibrary.connection
          .prepare('SELECT asset_id FROM assets WHERE asset_id = ?')
          .get(id);
        if (!exists) throw new LibraryServiceError('ASSET_NOT_FOUND');
        throw new LibraryServiceError('ASSET_NOT_TRASHED');
      }
    }

    const rowById = new Map(rows.map((row) => [row.asset_id, row]));
    const orderedRows = assetIds.map((assetId) => rowById.get(assetId)!);

    // Resolve target folder
    const hasExplicitTarget = input.targetFolderId !== undefined;
    let targetFolder: ManagedFolderRow | undefined;
    if (typeof input.targetFolderId === 'string') {
      targetFolder = this.targetFolder(openLibrary, input.targetFolderId);
    }
    const conflictStrategy = input.conflictStrategy ?? 'keep-both';

    type RestorePlan = {
      assetId: string;
      backupDestinationRelativePath: string | null;
      backupName: string;
      conflictingAssetId: string | null;
      destinationRelativePath: string;
      managedFolderId: string | null;
      previousAvailability: string;
      trashFilename: string;
      trashFileMissing: boolean;
    };
    const plans: RestorePlan[] = [];
    const plannedDestinations = new Set<string>();
    const directoryCache = new ImportDestinationDirectoryCache();
    const nextIndexByBase = new Map<string, number>();
    const folderLookupCache = new Map<string, { folder_id: string; relative_path: string } | null>();
    const selectOrigFolderStmt = openLibrary.connection.prepare(
      'SELECT folder_id, relative_path FROM managed_folders WHERE folder_id = ?',
    );
    const selectTombstoneFolderStmt = openLibrary.connection.prepare(
      `SELECT f.folder_id, f.relative_path
         FROM trashed_managed_folders t
         JOIN managed_folders f ON f.folder_id = t.folder_id
        WHERE t.tombstone_id = ?`,
    );
    const selectActiveConflictStmt = openLibrary.connection.prepare(
      `SELECT asset_id FROM assets
        WHERE path_identity = ? AND location_kind = 'managed'
          AND deleted_at IS NULL AND asset_id != ?`,
    );

    try {
      // Planning is side-effect free. The complete plan is persisted before the
      // first source or conflicting destination is moved.
      for (const row of orderedRows) {
        const filename = path.posix.basename(row.trashed_from_relative_path);
        const trashFilePath = this.trashPath(openLibrary, row.asset_id, filename);
        let trashFileMissing = false;
        try {
          const trashEntry = lstatSync(trashFilePath);
          if (!trashEntry.isFile() || trashEntry.isSymbolicLink()) {
            throw new LibraryServiceError('LIBRARY_CORRUPT');
          }
        } catch (error) {
          if (isMissingPathError(error)) {
            trashFileMissing = true;
          } else {
            throw error;
          }
        }

        // Determine target folder path
        let targetFolderPath = '';
        let resolvedFolderId: string | null = null;
        if (targetFolder) {
          targetFolderPath = targetFolder.relative_path;
          resolvedFolderId = targetFolder.folder_id;
        } else if (!hasExplicitTarget) {
          if (row.trashed_from_folder_id) {
            let origFolder = folderLookupCache.get(row.trashed_from_folder_id);
            if (origFolder === undefined) {
              origFolder = (selectOrigFolderStmt.get(row.trashed_from_folder_id) as
                | { folder_id: string; relative_path: string }
                | undefined) ?? null;
              folderLookupCache.set(row.trashed_from_folder_id, origFolder);
            }
            if (origFolder) {
              targetFolderPath = origFolder.relative_path;
              resolvedFolderId = origFolder.folder_id;
            }
          }
          if (resolvedFolderId === null && row.trashed_from_tombstone_id) {
            const tombstoneFolder = selectTombstoneFolderStmt.get(
              row.trashed_from_tombstone_id,
            ) as { folder_id: string; relative_path: string } | undefined;
            if (tombstoneFolder) {
              targetFolderPath = tombstoneFolder.relative_path;
              resolvedFolderId = tombstoneFolder.folder_id;
            }
          }
        }

        let destRelativePath = targetFolderPath
          ? path.posix.join(targetFolderPath, filename)
          : filename;

        // Handle name conflicts
        const destIdentity = portablePathIdentity(destRelativePath);
        let activeConflict = selectActiveConflictStmt.get(
          destIdentity,
          row.asset_id,
        ) as { asset_id: string } | undefined;

        let diskConflict = this.portableDiskDestination(openLibrary, destRelativePath, directoryCache);
        const conflictsWithRestoreBatch = plannedDestinations.has(destIdentity);
        if ((activeConflict || diskConflict || conflictsWithRestoreBatch) && conflictStrategy === 'skip') {
          continue;
        }

        let backupDestinationRelativePath: string | null = null;
        let conflictingAssetId: string | null = null;
        if (
          (activeConflict || diskConflict)
          && !conflictsWithRestoreBatch
          && conflictStrategy === 'replace'
          && (!diskConflict || diskConflict.size >= 0)
        ) {
          const actualRelativePath = diskConflict?.actualRelativePath ?? destRelativePath;
          if (diskConflict) {
            backupDestinationRelativePath = actualRelativePath;
          }
          conflictingAssetId = activeConflict?.asset_id ?? null;
          activeConflict = undefined;
          diskConflict = undefined;
        }

        if (activeConflict || diskConflict || conflictsWithRestoreBatch) {
          const extension = path.posix.extname(filename);
          const baseName = extension.length === 0 ? filename : filename.slice(0, -extension.length);
          const baseKey = destIdentity;
          const startIdx = nextIndexByBase.get(baseKey) ?? 2;
          for (let index = startIdx; index < Number.MAX_SAFE_INTEGER; index += 1) {
            const candidateName = `${baseName} (${index})${extension}`;
            destRelativePath = targetFolderPath
              ? path.posix.join(targetFolderPath, candidateName)
              : candidateName;
            const candidateIdentity = portablePathIdentity(destRelativePath);
            if (plannedDestinations.has(candidateIdentity)) continue;
            const candidateConflict = selectActiveConflictStmt.get(candidateIdentity, row.asset_id);
            if (
              !candidateConflict &&
              this.portableDiskDestination(
                openLibrary,
                destRelativePath,
                directoryCache,
                { snapshotFile: false },
              ) === undefined
            ) {
              nextIndexByBase.set(baseKey, index + 1);
              break;
            }
          }
        }

        plannedDestinations.add(portablePathIdentity(destRelativePath));
        plans.push({
          assetId: row.asset_id,
          backupDestinationRelativePath,
          backupName: String(plans.length),
          conflictingAssetId,
          destinationRelativePath: destRelativePath,
          managedFolderId: resolvedFolderId,
          previousAvailability: row.availability,
          trashFilename: filename,
          trashFileMissing,
        });
      }

      const operationId = randomUUID();
      const operationsPath = this.assertSafeOperationsRoot(openLibrary.summary.libraryPath);
      const operationPath = path.join(operationsPath, operationId);
      const backupPath = path.join(operationPath, 'backup');
      const manifest: RestoreOperationManifest = {
        version: 3,
        kind: 'restore',
        files: plans.map((plan) => ({
          assetId: plan.assetId,
          backupDestinationRelativePath: plan.backupDestinationRelativePath,
          backupName: plan.backupName,
          conflictingAssetId: plan.conflictingAssetId,
          destinationRelativePath: plan.destinationRelativePath,
          hadDestination: plan.backupDestinationRelativePath !== null,
          trashFilename: plan.trashFilename,
        })),
      };

      mkdirSync(backupPath, { recursive: true });
      this.assertSafeOperationPath(operationPath);
      const now = new Date().toISOString();
      openLibrary.connection
        .prepare(
          `INSERT INTO file_operations
             (operation_id, kind, status, manifest_json, error_code, created_at, updated_at)
           VALUES (?, 'restore', 'preparing', ?, NULL, ?, ?)`,
        )
        .run(operationId, JSON.stringify(manifest), now, now);

      let jobLease: LibraryJobLease;
      try {
        jobLease = new LibraryWriteCoordinator(openLibrary.writeConnection, openLibrary.summary.libraryId)
          .claimJobOnce(operationId);
      } catch (error) {
        this.removeOperation(operationPath);
        if (error instanceof LibraryWriteCoordinatorError) {
          try {
            openLibrary.connection.prepare(
              `UPDATE file_operations
                  SET status = 'failed', error_code = 'JOB_LEASE_BUSY', updated_at = ?
                WHERE operation_id = ? AND status = 'preparing'`,
            ).run(new Date().toISOString(), operationId);
          } catch {
            // Best-effort status update.
          }
        }
        throw serviceError(error, 'LIBRARY_NOT_WRITABLE');
      }

      try {
        this.failAt('crash-restore-before-filesystem');
        const applying = openLibrary.connection
          .prepare(
            "UPDATE file_operations SET status = 'applying', updated_at = ? WHERE operation_id = ? AND status = 'preparing'",
          )
          .run(new Date().toISOString(), operationId);
        if (applying.changes !== 1) throw new Error('Restore operation is not preparing.');

        for (const plan of plans) {
          renewJobLeaseIfDue(jobLease);
          if (plan.backupDestinationRelativePath === null) continue;
          const destinationPath = this.folderPath(openLibrary, plan.backupDestinationRelativePath);
          renameSync(destinationPath, path.join(backupPath, plan.backupName));
        }
        this.failAt('crash-restore-after-backup');

        const ensuredRestoreDirs = new Set<string>();
        for (const plan of plans) {
          renewJobLeaseIfDue(jobLease);
          if (plan.trashFileMissing) continue;
          const sourcePath = this.trashPath(openLibrary, plan.assetId, plan.trashFilename);
          const destinationPath = this.folderPath(openLibrary, plan.destinationRelativePath);
          const destDir = path.dirname(destinationPath);
          if (!ensuredRestoreDirs.has(destDir)) {
            mkdirSync(destDir, { recursive: true });
            ensuredRestoreDirs.add(destDir);
          }
          renameSync(sourcePath, destinationPath);
        }
        this.failAt('crash-restore-after-filesystem');

        // The database mutation and committed marker share one SQLite commit.
        // Startup recovery therefore never has to guess whether DB state won.
        openLibrary.connection.transaction(() => {
          const deleteConflictStmt = openLibrary.connection.prepare(
            'DELETE FROM assets WHERE asset_id = ?',
          );
          for (const plan of plans) {
            renewJobLeaseIfDue(jobLease);
            if (plan.conflictingAssetId) {
              deleteConflictStmt.run(plan.conflictingAssetId);
            }
          }
          const updateRestoredStmt = openLibrary.connection.prepare(
            `UPDATE assets
                SET relative_file_path = ?, managed_folder_id = ?,
                    path_identity = ?, deleted_at = NULL,
                    trashed_from_relative_path = NULL, trashed_from_folder_id = NULL,
                    trashed_from_tombstone_id = NULL,
                    availability = ?, updated_at = ?
              WHERE asset_id = ?`,
          );
          const searchPathUpdater = createSearchIndexPathUpdater(
            openLibrary.connection,
            (id) => this.syncAssetSearchContent(openLibrary.connection, id),
          );
          for (const plan of plans) {
            renewJobLeaseIfDue(jobLease);
            const pathIdentity = portablePathIdentity(plan.destinationRelativePath);
            const nextAvailability = plan.trashFileMissing ? 'missing' : 'available';
            updateRestoredStmt.run(
              plan.destinationRelativePath,
              plan.managedFolderId,
              pathIdentity,
              nextAvailability,
              now,
              plan.assetId,
            );
            if (plan.previousAvailability !== nextAvailability) {
              this.syncAssetSearchContent(openLibrary.connection, plan.assetId);
            } else {
              searchPathUpdater.updatePathOnly(plan.assetId, plan.destinationRelativePath);
            }
          }
          this.failAt('crash-restore-before-db-commit');
          jobLease.assertCurrent();
          openLibrary.connection
            .prepare("UPDATE file_operations SET status = 'committed', updated_at = ? WHERE operation_id = ?")
            .run(new Date().toISOString(), operationId);
        })();
        this.failAt('crash-restore-after-db-commit');

        try {
          this.removeOperation(operationPath);
        } catch (error) {
          // The committed row makes cleanup retryable on the next open.
          this.diagnose('asset.restore.cleanup-operation', error, {
            libraryId: input.libraryId,
            operationId,
          });
        }
      } catch (error) {
        if (error instanceof SimulatedCrashError) {
          throw new LibraryServiceError('LIBRARY_NOT_WRITABLE', { cause: error });
        }

        const operation = openLibrary.connection
          .prepare('SELECT status, manifest_json, error_code, operation_id FROM file_operations WHERE operation_id = ?')
          .get(operationId) as OperationRow | undefined;
        if (operation?.status === 'committed') {
          this.diagnose('asset.restore.post-commit', error, { libraryId: input.libraryId, operationId });
        } else if (operation) {
          assertRecoveryOwnership(jobLease);
          try {
            this.recoverRestoreOperation(openLibrary, operation, manifest, operationPath);
          } catch (recoveryError) {
            openLibrary.connection
              .prepare(
                "UPDATE file_operations SET status = 'failed', error_code = 'RESTORE_APPLY_FAILED', updated_at = ? WHERE operation_id = ?",
              )
              .run(new Date().toISOString(), operationId);
            this.diagnose('asset.restore.rollback', recoveryError, {
              libraryId: input.libraryId,
              operationId,
            });
          }
          throw serviceError(error, 'LIBRARY_NOT_WRITABLE');
        } else {
          throw serviceError(error, 'LIBRARY_NOT_WRITABLE');
        }
      } finally {
        try {
          jobLease.release();
        } catch (releaseError) {
          this.diagnose('asset.restore.lease-release', releaseError, {
            libraryId: input.libraryId,
            operationId,
          });
        }
      }

      const restoredAssets = this.managedMoveSummaries(
        openLibrary,
        plans.map((plan) => plan.assetId),
      );

      // Restore changes the library-wide Trash count even when the caller is
      // browsing another scope. Sequence membership is already on the restored
      // rows; disk reconcile must not invent a new sequence.
      if (restoredAssets.length > 0) {
        this.options.onAssetsChanged?.({
          type: 'asset.changed',
          libraryId: input.libraryId,
          changedCount: restoredAssets.length,
          missingCount: 0,
          source: 'client',
          nativeDragPathsChanged: true,
        });
      }

      return {
        // `skip` can remove every planned file (or only a subset of a
        // sequence). Report the logical units actually restored, never the
        // originally requested count.
        restoredCount: this.countLogicalAssetUnits(openLibrary, plans.map((plan) => plan.assetId)),
        assets: this.withImageSequenceSummaries(openLibrary, restoredAssets),
        operationId,
      };
    } catch (error) {
      throw serviceError(error, 'LIBRARY_NOT_WRITABLE');
    }
  },

  undoTrashAssets(this: LibraryServiceHost, input: {
    libraryId: string;
    operationId: string;
    /** History replay must never acknowledge a partially restored batch. */
    requireAll?: boolean;
  }): {
    restoredCount: number;
    skippedCount: number;
    assets: AssetSummary[];
  } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const operation = openLibrary.connection.prepare(
      `SELECT operation_id, status, manifest_json, error_code FROM file_operations
        WHERE operation_id = ? AND kind = 'trash'`,
    ).get(input.operationId) as OperationRow | undefined;
    if (!operation || operation.status !== 'committed' || operation.error_code !== null) {
      throw new LibraryServiceError('ASSET_MOVE_CONFLICT', { reason: 'SOURCE_CHANGED' });
    }
    let manifest: unknown;
    try {
      manifest = JSON.parse(operation.manifest_json);
    } catch (error) {
      throw new LibraryServiceError('LIBRARY_CORRUPT', { cause: error });
    }
    if (
      typeof manifest !== 'object'
      || manifest === null
      || !Array.isArray((manifest as { files?: unknown }).files)
    ) {
      throw new LibraryServiceError('LIBRARY_CORRUPT');
    }
    const assetIds = (manifest as { files: unknown[] }).files.map((file) => (
      typeof file === 'object' && file !== null && typeof (file as { backupName?: unknown }).backupName === 'string'
        ? (file as { backupName: string }).backupName
        : null
    ));
    if (assetIds.some((assetId) => assetId === null) || assetIds.length === 0) {
      throw new LibraryServiceError('LIBRARY_CORRUPT');
    }
    const restored = this.restoreAssetsIfOriginalVacant({
      libraryId: input.libraryId,
      assetIds: assetIds as string[],
      requireAll: input.requireAll === true,
    });
    if (restored.skippedCount === 0) {
      openLibrary.connection.prepare(
        "UPDATE file_operations SET status = 'rolled_back', updated_at = ? WHERE operation_id = ?",
      ).run(new Date().toISOString(), input.operationId);
    }
    return {
      restoredCount: restored.restoredCount,
      skippedCount: restored.skippedCount,
      assets: restored.assets,
    };
  },

  /**
   * Conservative recovery helper for Automation. Unlike the normal Restore
   * UI, it never falls back to another folder, adds a suffix, or replaces a
   * collision. Each selected asset must still have its original managed
   * folder and its exact original path must be vacant at execution time.
   */
    restoreAssetsIfOriginalVacant(this: LibraryServiceHost, input: {
    libraryId: string;
    assetIds: string[];
    /** Reject before mutation when any requested asset cannot be restored. */
    requireAll?: boolean;
  }): {
    restoredCount: number;
    skippedCount: number;
    skipped: Array<{
      assetId: string;
      reason: 'original_folder_missing' | 'name_conflict' | 'trash_file_missing';
    }>;
    assets: AssetSummary[];
  } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    if (input.assetIds.length === 0 || new Set(input.assetIds).size !== input.assetIds.length) {
      throw new LibraryServiceError('INVALID_SELECTION');
    }
    const assetIds = this.expandAssetIdsToSequenceMembers(openLibrary, input.assetIds);
    if (assetIds.length === 0 || new Set(assetIds).size !== assetIds.length) {
      throw new LibraryServiceError('INVALID_SELECTION');
    }
    const rows = sqliteAllInChunks<string, {
      asset_id: string;
      relative_file_path: string;
      deleted_at: string;
      trashed_from_relative_path: string;
      trashed_from_folder_id: string | null;
    }>({
      connection: openLibrary.connection,
      values: assetIds,
      buildSql: (placeholders) =>
        `SELECT asset_id, relative_file_path, deleted_at,
                trashed_from_relative_path, trashed_from_folder_id
           FROM assets
          WHERE asset_id IN (${placeholders})
            AND deleted_at IS NOT NULL`,
    });
    const rowById = new Map(rows.map((row) => [row.asset_id, row]));
    for (const assetId of assetIds) {
      if (rowById.has(assetId)) continue;
      const existing = openLibrary.connection.prepare('SELECT asset_id FROM assets WHERE asset_id = ?').get(assetId);
      if (!existing) throw new LibraryServiceError('ASSET_NOT_FOUND');
      throw new LibraryServiceError('ASSET_NOT_TRASHED');
    }

    const accepted: string[] = [];
    const skipped: Array<{
      assetId: string;
      reason: 'original_folder_missing' | 'name_conflict' | 'trash_file_missing';
    }> = [];
    const plannedDestinations = new Set<string>();
    for (const assetId of assetIds) {
      const row = rowById.get(assetId)!;
      const originalDirectory = path.posix.dirname(row.trashed_from_relative_path);
      if (row.trashed_from_folder_id !== null) {
        const originalFolder = openLibrary.connection.prepare(
          'SELECT relative_path FROM managed_folders WHERE folder_id = ?',
        ).get(row.trashed_from_folder_id) as { relative_path: string } | undefined;
        if (!originalFolder || portablePathIdentity(originalFolder.relative_path) !== portablePathIdentity(originalDirectory)) {
          skipped.push({ assetId, reason: 'original_folder_missing' });
          continue;
        }
      } else if (originalDirectory !== '.') {
        // A non-root file with no surviving managed-folder mapping cannot be
        // restored to its actual original location safely.
        skipped.push({ assetId, reason: 'original_folder_missing' });
        continue;
      }

      const trashFilename = path.posix.basename(row.relative_file_path);
      const trashFilePath = this.trashPath(openLibrary, assetId, trashFilename);
      if (!realFileExists(trashFilePath)) {
        skipped.push({ assetId, reason: 'trash_file_missing' });
        continue;
      }

      const destinationIdentity = portablePathIdentity(row.trashed_from_relative_path);
      const activeConflict = openLibrary.connection.prepare(
        `SELECT asset_id FROM assets
          WHERE path_identity = ? AND location_kind = 'managed'
            AND deleted_at IS NULL AND asset_id != ?`,
      ).get(destinationIdentity, assetId);
      if (
        activeConflict
        || plannedDestinations.has(destinationIdentity)
        || this.portableDiskDestination(openLibrary, row.trashed_from_relative_path) !== undefined
      ) {
        skipped.push({ assetId, reason: 'name_conflict' });
        continue;
      }
      plannedDestinations.add(destinationIdentity);
      accepted.push(assetId);
    }

    if (accepted.length === 0) {
      if (input.requireAll && skipped.length > 0) {
        throw new LibraryServiceError('ASSET_MOVE_CONFLICT', { reason: 'SOURCE_CHANGED' });
      }
      return { restoredCount: 0, skippedCount: skipped.length, skipped, assets: [] };
    }
    if (input.requireAll && skipped.length > 0) {
      throw new LibraryServiceError('ASSET_MOVE_CONFLICT', { reason: 'SOURCE_CHANGED' });
    }
    const restored = this.restoreAssets({
      libraryId: input.libraryId,
      assetIds: accepted,
      conflictStrategy: 'skip',
    });
    return {
      restoredCount: restored.restoredCount,
      skippedCount: skipped.length,
      skipped,
      assets: restored.assets,
    };
  },

  /**
   * Clarification #7 / Serpent-9zc: permanently delete active managed assets
   * from disk (not via app trash). Irreversible; shares confirm preference
   * with folder disk-delete.
   */
    deleteAssetsFromDisk(this: LibraryServiceHost, input: {
    libraryId: string;
    assetIds: string[];
  }): { deletedCount: number } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    this.assertAssetsNotExplicitlyIgnored(openLibrary, input.assetIds);
    if (input.assetIds.length === 0 || new Set(input.assetIds).size !== input.assetIds.length) {
      throw new LibraryServiceError('INVALID_SELECTION');
    }
    const logicalCount = this.countLogicalAssetUnits(
      openLibrary,
      input.assetIds,
    );
    const assetIds = this.expandAssetIdsToSequenceMembers(
      openLibrary,
      input.assetIds,
    );

    const rows = sqliteAllInChunks<string, { asset_id: string; relative_file_path: string }>({
      connection: openLibrary.connection,
      values: assetIds,
      buildSql: (placeholders) =>
        `SELECT asset_id, relative_file_path
           FROM assets
          WHERE asset_id IN (${placeholders})
            AND location_kind = 'managed'
            AND deleted_at IS NULL`,
    });

    if (rows.length !== assetIds.length) {
      for (const id of assetIds) {
        const exists = openLibrary.connection
          .prepare(
            'SELECT asset_id, location_kind, deleted_at FROM assets WHERE asset_id = ?',
          )
          .get(id) as
          | { asset_id: string; location_kind: string; deleted_at: string | null }
          | undefined;
        if (!exists) throw new LibraryServiceError('ASSET_NOT_FOUND');
        if (exists.location_kind !== 'managed') {
          throw new LibraryServiceError('ASSET_NOT_MANAGED');
        }
        if (exists.deleted_at !== null) {
          throw new LibraryServiceError('ASSET_ALREADY_TRASHED');
        }
      }
    }

    const operationId = randomUUID();
    const diskThrottle = createProgressThrottle();
    let filesProcessed = 0;
    this.emitDeleteProgress({
      operationId,
      libraryId: input.libraryId,
      kind: 'disk',
      phase: 'run',
      filesProcessed: 0,
      totalFiles: assetIds.length,
    });
    try {
      this.deleteActiveManagedAssetsFromDisk(
        openLibrary,
        assetIds,
        (processed, totalFiles) => {
          filesProcessed = processed;
          if (diskThrottle.shouldEmit(processed === totalFiles)) {
            this.emitDeleteProgress({
              operationId,
              libraryId: input.libraryId,
              kind: 'disk',
              phase: 'run',
              filesProcessed: processed,
              totalFiles,
            });
          }
        },
      );
      this.emitDeleteProgress({
        operationId,
        libraryId: input.libraryId,
        kind: 'disk',
        phase: 'complete',
        filesProcessed: assetIds.length,
        totalFiles: assetIds.length,
      });
      return { deletedCount: logicalCount };
    } catch (error) {
      this.emitDeleteProgress({
        operationId,
        libraryId: input.libraryId,
        kind: 'disk',
        phase: 'failed',
        filesProcessed,
        totalFiles: assetIds.length,
      });
      throw error;
    }
  },

  deleteAssetsPermanent(this: LibraryServiceHost, input: {
    libraryId: string;
    assetIds: string[];
    suppressProgress?: boolean;
    onFileProcessed?: (count: number) => void;
  }): { deletedCount: number; skippedCount: number; skippedReasons: Array<{ assetId: string; reason: PublicErrorReason }> } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    this.assertAssetsNotExplicitlyIgnored(openLibrary, input.assetIds);
    if (input.assetIds.length === 0 || new Set(input.assetIds).size !== input.assetIds.length) {
      throw new LibraryServiceError('INVALID_SELECTION');
    }
    const logicalInputCount = this.countLogicalAssetUnits(
      openLibrary,
      input.assetIds,
    );
    const assetIds = this.expandAssetIdsToSequenceMembers(
      openLibrary,
      input.assetIds,
    );

    const rows = sqliteAllInChunks<string, { asset_id: string; relative_file_path: string }>({
      connection: openLibrary.connection,
      values: assetIds,
      buildSql: (placeholders) =>
        `SELECT asset_id, relative_file_path
           FROM assets
          WHERE asset_id IN (${placeholders})
            AND deleted_at IS NOT NULL`,
    });

    if (rows.length !== assetIds.length) {
      // Validate the complete batch before touching the filesystem. A mixed
      // active/trashed or unknown batch must never partially delete the valid
      // subset while silently ignoring the rest.
      for (const id of assetIds) {
        const exists = openLibrary.connection
          .prepare('SELECT asset_id, deleted_at FROM assets WHERE asset_id = ?')
          .get(id) as { asset_id: string; deleted_at: string | null } | undefined;
        if (!exists) throw new LibraryServiceError('ASSET_NOT_FOUND');
        if (exists.deleted_at === null) {
          throw new LibraryServiceError('ASSET_NOT_TRASHED', { reason: 'PERMANENT_DELETE_NEEDS_TRASH' });
        }
      }
    }

    let deletedCount = 0;
    const skippedReasons: Array<{ assetId: string; reason: PublicErrorReason }> = [];
    const deletedAssetIds: string[] = [];
    const operationId = randomUUID();
    const permanentThrottle = createProgressThrottle();
    const emitPermanent = !input.suppressProgress && input.assetIds.length >= 2;
    if (emitPermanent) {
      this.emitDeleteProgress({
        operationId,
        libraryId: input.libraryId,
        kind: 'permanent',
        phase: 'run',
        filesProcessed: 0,
        totalFiles: rows.length,
      });
    }

    for (const row of rows) {
      // Remove trash directory
      const trashDir = path.join(openLibrary.summary.libraryPath, '.serpent', 'trash', row.asset_id);
      let skipReason: PublicErrorReason | undefined;
      try {
        (this.options.removeTrashPath ?? ((trashPath: string) => {
          rmSync(trashPath, { force: true, recursive: true });
        }))(trashDir);
      } catch (error) {
        if (isMissingPathError(error)) {
          // Already gone, proceed with DB delete
        } else {
          const code = (error as NodeJS.ErrnoException).code;
          if (code === 'EBUSY') {
            skipReason = 'FILE_BUSY';
          } else if (code === 'EPERM' || code === 'EACCES') {
            skipReason = 'PERMISSION_DENIED';
          } else {
            throw error;
          }
        }
      }

      if (skipReason) {
        skippedReasons.push({ assetId: row.asset_id, reason: skipReason });
        this.diagnose(
          'asset.delete-permanent.skip',
          new LibraryServiceError('LIBRARY_NOT_WRITABLE', { reason: skipReason }),
          { libraryId: input.libraryId, assetId: row.asset_id },
        );
      } else {
        deletedAssetIds.push(row.asset_id);
      }
      input.onFileProcessed?.(deletedAssetIds.length + skippedReasons.length);
      if (emitPermanent && permanentThrottle.shouldEmit(deletedAssetIds.length + skippedReasons.length === rows.length)) {
        this.emitDeleteProgress({
          operationId,
          libraryId: input.libraryId,
          kind: 'permanent',
          phase: 'run',
          filesProcessed: deletedAssetIds.length + skippedReasons.length,
          totalFiles: rows.length,
        });
      }
    }

    // Delete DB rows (cascades to revisions, metadata, tags, collections)
    const logicalDeletedCount =
      deletedAssetIds.length === 0
        ? 0
        : this.countLogicalAssetUnits(openLibrary, deletedAssetIds);
    if (deletedAssetIds.length > 0) {
      let cancelledAiJobIds: string[] = [];
      deleteAssetsCascadeBatch({
        connection: openLibrary.connection,
        libraryId: input.libraryId,
        assetIds: deletedAssetIds,
        beforeDeleteInTx: () => {
          cancelledAiJobIds = this.cancelAiJobsForAssetsInDb(
            openLibrary,
            deletedAssetIds,
            'ASSET_NOT_FOUND',
          );
          this.dissolveImageSequencesForAssets(openLibrary, deletedAssetIds);
        },
      });
      deletedCount = logicalDeletedCount;
      if (cancelledAiJobIds.length > 0) {
        this.options.onAiJobsCancelled?.(input.libraryId, cancelledAiJobIds);
      }
    }

    this.syncTrashedFolderTombstones(openLibrary);

    if (deletedAssetIds.length > 0) {
      // The cross-process change subscription is polled, but a local
      // permanent delete must stop serving the deleted asset immediately.
      this.invalidateArtifactPathCache(input.libraryId);
      this.options.onAssetsChanged?.({
        type: 'asset.changed',
        libraryId: input.libraryId,
        changedCount: deletedAssetIds.length,
        missingCount: 0,
        source: 'client',
        nativeDragPathsChanged: true,
      });
    }

    if (emitPermanent) {
      this.emitDeleteProgress({
        operationId,
        libraryId: input.libraryId,
        kind: 'permanent',
        phase: 'complete',
        filesProcessed: rows.length,
        totalFiles: rows.length,
      });
    }

    return {
      deletedCount,
      skippedCount: Math.max(0, logicalInputCount - deletedCount),
      skippedReasons,
    };
  },
};
