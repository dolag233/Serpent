import { type AssetSummaryRow, type BatchRelinkAssetRow, type BatchRelinkMatch, defaultRemoveLinkedSourceFile, LibraryServiceError, type LinkedTrashOperationManifest, type ManagedFolderRow, type ManagedRelinkPlacementIdentity, type OpenLibrary, type OperationManifest, serviceError, SimulatedCrashError } from '../infra/domain-models-and-errors';
import { isPortablePathEqualOrDescendant, normalizeAbsolutePath, normalizeRelativeAssetPath, portablePathIdentity } from '../../library-rules';
import { sqliteAllInChunks, sqliteRunInChunks, withSqliteInPredicate } from '../../sqlite-in';
import path from 'node:path';
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, rmdirSync, type Stats, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createProgressThrottle, isMissingPathError, realDirectoryExists, realFileExists } from '../infra/process-and-fs-runtime';
import { LibraryServiceState } from '../service-core';
import { type PublicErrorReason, publicReasonFromError } from '../../../shared/protocol/errors';
import { inferRelinkBatchRoot } from '../../../shared/infer-relink-batch-root';
import type { AssetSummary, ManagedFolderSummary, TrashedFolderSummary } from '../../../shared/asset-types';
import type { LibraryServiceHost } from '../service-host';

export interface FolderTrashRelinkPublic {
  restoreTrashedManagedFolder(input: {
    libraryId: string;
    tombstoneId: string;
  }): {
    restoredFolderCount: number;
    restoredAssetCount: number;
    folders: ManagedFolderSummary[];
  };
  emptyTrash(libraryId: string): {
    purgedCount: number;
    skippedCount: number;
    failures: Array<{ assetId: string; reason: PublicErrorReason }>;
  };
  purgeExpiredTrash(libraryId: string): {
    purgedCount: number;
    skippedCount: number;
    failures: Array<{ assetId: string; reason: PublicErrorReason }>;
  };
  listTrashedFolders(libraryId: string): TrashedFolderSummary[];
  listTrash(libraryId: string): AssetSummary[];
  deleteLinkedAssets(input: {
    libraryId: string;
    assetIds: string[];
    deleteSourceFile: boolean;
    /**
     * 内部调用（文件夹子树、从磁盘删除的链接项）：把多批删除合并到同一个进度流。
     * 公开契约仍是「每批最多 20 个 id」，由调用方分批并传入累计进度。
     */
    progress?: {
      operationId: string;
      totalFiles: number;
      /** 本批开始前已处理的文件数。 */
      processedBefore: number;
      /** 本批结束时回调累计处理数（用于统一进度与最终 complete 事件）。 */
      onProcessed: (processed: number) => void;
    };
  }): Promise<{
    deletedCount: number;
    failedCount: number;
    failures: Array<{ assetId: string; reason: PublicErrorReason }>;
  }>;
  relinkAsset(input: {
    libraryId: string;
    assetId: string;
    newAbsolutePath: string;
  }): { asset: AssetSummary; batchFollowUpRoot: string };
  relinkBatchPreview(input: {
    libraryId: string;
    newRootPath: string;
  }): { matchedCount: number; unmatchedCount: number; totalCount: number; examples: Array<{ relativeFilePath: string; matched: boolean }> };
  relinkBatchApply(input: {
    libraryId: string;
    newRootPath: string;
    keepMetadata: boolean;
  }): { restoredCount: number; unchangedMissingCount: number; assets: AssetSummary[] };
}

export interface FolderTrashRelinkInternal {
  syncTrashedFolderTombstones(openLibrary: OpenLibrary): void;
  purgeTrashedAssetsById(libraryId: string, assetIds: string[], onPurged?: (processed: number, total: number) => void): {
    purgedCount: number;
    skippedCount: number;
    failures: Array<{ assetId: string; reason: PublicErrorReason }>;
  };
  trashedFolderCoverArtifactMap(openLibrary: OpenLibrary, tombstoneIds: string[]): Map<string, string[]>;
  batchRelinkRows(openLibrary: OpenLibrary): BatchRelinkAssetRow[];
  indexRelinkCandidates(newRoot: string): Map<string, string[]>;
  batchRelinkMatches(openLibrary: OpenLibrary, newRoot: string, rows: BatchRelinkAssetRow[]): Map<string, BatchRelinkMatch>;
}

export const folderTrashRelinkDomain: FolderTrashRelinkPublic & FolderTrashRelinkInternal & ThisType<LibraryServiceHost> = {
  syncTrashedFolderTombstones(this: LibraryServiceHost, openLibrary: OpenLibrary): void {
    const hasTombstones =
      openLibrary.connection
        .prepare('SELECT 1 AS present FROM trashed_managed_folders LIMIT 1')
        .get() !== undefined;
    if (!hasTombstones) return;
    openLibrary.connection.transaction(() => {
      // Prefer tombstone bind (Serpent-whvm). Path prefix only when that
      // relative_path is unique among tombstones — otherwise same-name
      // folders would inflate each other's counts.
      openLibrary.connection
        .prepare(
          `UPDATE trashed_managed_folders
              SET trashed_asset_count = (
                SELECT COUNT(*)
                  FROM assets
                 WHERE deleted_at IS NOT NULL
                   AND (
                     trashed_from_tombstone_id = trashed_managed_folders.tombstone_id
                     OR (
                       trashed_from_tombstone_id IS NULL
                       AND trashed_from_folder_id = trashed_managed_folders.folder_id
                     )
                     OR (
                       trashed_from_tombstone_id IS NULL
                       AND trashed_from_folder_id IS NULL
                       AND (
                         SELECT COUNT(*)
                           FROM trashed_managed_folders AS peers
                          WHERE peers.relative_path =
                                trashed_managed_folders.relative_path
                       ) = 1
                       AND (
                         trashed_from_relative_path =
                           trashed_managed_folders.relative_path
                         OR trashed_from_relative_path LIKE
                              (trashed_managed_folders.relative_path || '/%')
                       )
                     )
                   )
                   AND NOT EXISTS (
                     SELECT 1
                       FROM asset_sequence_frames hidden_sequence_frame
                      WHERE hidden_sequence_frame.asset_id = assets.asset_id
                        AND hidden_sequence_frame.position > 0
                   )
              )`,
        )
        .run();
      openLibrary.connection
        .prepare(
          `DELETE FROM trashed_managed_folders WHERE trashed_asset_count = 0`,
        )
        .run();
    })();
  },

  /**
   * Recreate managed folder rows (and disk paths) from trash tombstones, then
   * restore trashed assets that belonged to the subtree (Serpent-qufh).
   */
    restoreTrashedManagedFolder(this: LibraryServiceHost, input: {
    libraryId: string;
    tombstoneId: string;
  }): {
    restoredFolderCount: number;
    restoredAssetCount: number;
    folders: ManagedFolderSummary[];
  } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    const root = openLibrary.connection
      .prepare(
        `SELECT tombstone_id, folder_id, relative_path, name, parent_relative_path,
                trashed_at, trashed_asset_count
           FROM trashed_managed_folders
          WHERE tombstone_id = ?`,
      )
      .get(input.tombstoneId) as
      | {
          tombstone_id: string;
          folder_id: string;
          relative_path: string;
          name: string;
          parent_relative_path: string | null;
          trashed_at: string;
          trashed_asset_count: number;
        }
      | undefined;
    if (!root) throw new LibraryServiceError('FOLDER_NOT_FOUND');

    const tombstones = openLibrary.connection
      .prepare(
        `SELECT tombstone_id, folder_id, relative_path, name, parent_relative_path,
                trashed_at, trashed_asset_count
           FROM trashed_managed_folders
          WHERE trashed_at = ?
          ORDER BY length(relative_path) ASC`,
      )
      .all(root.trashed_at)
      .filter((row) => isPortablePathEqualOrDescendant(
        (row as { relative_path: string }).relative_path,
        root.relative_path,
      )) as Array<{
        tombstone_id: string;
        folder_id: string;
        relative_path: string;
        name: string;
        parent_relative_path: string | null;
        trashed_at: string;
        trashed_asset_count: number;
      }>;

    const folderIds = tombstones.map((row) => row.folder_id);
    const tombstoneIds = tombstones.map((row) => row.tombstone_id);

    // Serpent-gz4y / whvm: bind by tombstone id first so same-path tombstones
    // never steal each other's assets. folder_id is a secondary match for
    // rows that still retain the FK; path is a last-resort legacy fallback
    // only when that relative_path has a single competing tombstone.
    const restoreAssetIds: string[] = [];
    const seenRestoreAssetIds = new Set<string>();
    const rememberRestoreAssetId = (assetId: string) => {
      if (seenRestoreAssetIds.has(assetId)) return;
      seenRestoreAssetIds.add(assetId);
      restoreAssetIds.push(assetId);
    };

    if (tombstoneIds.length > 0) {
      const byTombstone = sqliteAllInChunks<string, { asset_id: string }>({
        connection: openLibrary.connection,
        values: tombstoneIds,
        buildSql: (placeholders) =>
          `SELECT asset_id FROM assets
            WHERE deleted_at IS NOT NULL
              AND trashed_from_tombstone_id IN (${placeholders})`,
      });
      for (const row of byTombstone) rememberRestoreAssetId(row.asset_id);
    }

    if (folderIds.length > 0) {
      const byFolderId = sqliteAllInChunks<string, { asset_id: string }>({
        connection: openLibrary.connection,
        values: folderIds,
        buildSql: (placeholders) =>
          `SELECT asset_id FROM assets
            WHERE deleted_at IS NOT NULL
              AND trashed_from_tombstone_id IS NULL
              AND trashed_from_folder_id IN (${placeholders})`,
      });
      for (const row of byFolderId) rememberRestoreAssetId(row.asset_id);
    }

    const ambiguousPaths = new Set<string>();
    const pathCounts = openLibrary.connection
      .prepare(
        `SELECT relative_path AS relative_path, COUNT(*) AS count
           FROM trashed_managed_folders
          GROUP BY relative_path
         HAVING COUNT(*) > 1`,
      )
      .all() as Array<{ relative_path: string; count: number }>;
    for (const row of pathCounts) ambiguousPaths.add(portablePathIdentity(row.relative_path));

    const tombstoneRelativePaths = tombstones.map((row) => row.relative_path);
    const trashedAssetRows = openLibrary.connection
      .prepare(
        `SELECT asset_id, trashed_from_relative_path, trashed_from_folder_id,
                trashed_from_tombstone_id
           FROM assets
          WHERE deleted_at IS NOT NULL
            AND trashed_from_tombstone_id IS NULL
            AND trashed_from_folder_id IS NULL`,
      )
      .all() as Array<{
        asset_id: string;
        trashed_from_relative_path: string | null;
        trashed_from_folder_id: string | null;
        trashed_from_tombstone_id: string | null;
      }>;
    for (const row of trashedAssetRows) {
      if (!row.trashed_from_relative_path) continue;
      const parentPath = path.posix.dirname(row.trashed_from_relative_path);
      const matchesSubtree = tombstoneRelativePaths.some((folderPath) => {
        if (ambiguousPaths.has(portablePathIdentity(folderPath))) return false;
        return isPortablePathEqualOrDescendant(parentPath, folderPath)
          || isPortablePathEqualOrDescendant(row.trashed_from_relative_path!, folderPath);
      });
      if (matchesSubtree) rememberRestoreAssetId(row.asset_id);
    }

    const expectedAssetCount = tombstones.reduce(
      (sum, row) => sum + row.trashed_asset_count,
      0,
    );
    if (expectedAssetCount > 0 && restoreAssetIds.length === 0) {
      throw new LibraryServiceError('ASSET_NOT_FOUND', {
        reason: 'SOURCE_CHANGED',
      });
    }

    const restoredFolders: ManagedFolderSummary[] = [];
    const createdFolderRows: Array<{ folderId: string; relativePath: string }> = [];
    const now = new Date().toISOString();

    // Recreating the folder skeleton and restoring its assets are two separate
    // durable operations: restoreAssets owns the file-operation journal for
    // the asset bytes, while this method owns the tombstone-bound folder rows.
    // If the second phase fails, do not leave an apparently restored folder
    // containing assets that are still in Trash.  Only rows created by this
    // invocation may be compensated; pre-existing folders are never removed.
    const compensateCreatedFolderRows = (reason: unknown): void => {
      if (createdFolderRows.length === 0) return;

      const createdFolderIds = createdFolderRows.map((row) => row.folderId);
      const activeAssets = withSqliteInPredicate(
        openLibrary.connection,
        'managed_folder_id',
        createdFolderIds,
        (sql, params) =>
          openLibrary.connection
            .prepare(
              `SELECT asset_id FROM assets
                 WHERE deleted_at IS NULL
                   AND ${sql}`,
            )
            .all(...params) as Array<{ asset_id: string }>,
      );
      if (activeAssets.length > 0) {
        // A partially successful asset restore owns live bytes.  Preserving
        // the folder rows is safer than deleting their parents out from under
        // those assets; the tombstone remains available for a later retry.
        this.diagnose('folder.restore.compensation-preserved', reason, {
          libraryId: input.libraryId,
          tombstoneId: input.tombstoneId,
          activeAssetIds: activeAssets.map((row) => row.asset_id),
        });
        return;
      }

      try {
        openLibrary.connection.transaction(() => {
          for (const row of [...createdFolderRows].sort(
            (left, right) => right.relativePath.length - left.relativePath.length,
          )) {
            openLibrary.connection
              .prepare('DELETE FROM managed_folders WHERE folder_id = ?')
              .run(row.folderId);
          }
        })();
      } catch (error) {
        this.diagnose('folder.restore.compensation-db', error, {
          libraryId: input.libraryId,
          tombstoneId: input.tombstoneId,
          createdFolderIds,
        });
        return;
      }

      for (const row of [...createdFolderRows].sort(
        (left, right) => right.relativePath.length - left.relativePath.length,
      )) {
        try {
          rmdirSync(this.folderPath(openLibrary, row.relativePath));
        } catch (error) {
          // Never recursively remove a directory here: an external writer may
          // have placed unrelated files in it while the restore was running.
          this.diagnose('folder.restore.compensation-filesystem', error, {
            libraryId: input.libraryId,
            tombstoneId: input.tombstoneId,
            relativePath: row.relativePath,
          });
        }
      }
    };

    try {
      openLibrary.connection.transaction(() => {
        for (const row of tombstones) {
          const existing = openLibrary.connection
            .prepare(
              'SELECT folder_id FROM managed_folders WHERE folder_id = ?',
            )
            .get(row.folder_id) as { folder_id: string } | undefined;
          if (existing) {
            const inserted = openLibrary.connection
              .prepare(
                'SELECT folder_id, parent_folder_id, name, relative_path, path_identity FROM managed_folders WHERE folder_id = ?',
              )
              .get(row.folder_id) as ManagedFolderRow;
            restoredFolders.push(
              this.summarizeManagedFolderRow(
                openLibrary,
                inserted,
                this.managedFolderCountMaps(openLibrary, [row.folder_id]),
              ),
            );
            continue;
          }

          let parentFolderId: string | null = null;
          if (row.parent_relative_path) {
            const parent = openLibrary.connection
              .prepare(
                'SELECT folder_id FROM managed_folders WHERE path_identity = ?',
              )
              .get(portablePathIdentity(row.parent_relative_path)) as { folder_id: string } | undefined;
            if (!parent) {
              throw new LibraryServiceError('FOLDER_NOT_FOUND', {
                reason: 'SOURCE_CHANGED',
              });
            }
            parentFolderId = parent.folder_id;
          }

          const targetPath = this.folderPath(openLibrary, row.relative_path);
          const pathIdentity = portablePathIdentity(row.relative_path);
          const conflict =
            openLibrary.connection
              .prepare('SELECT folder_id FROM managed_folders WHERE path_identity = ?')
              .get(pathIdentity) ??
            openLibrary.connection
              .prepare(
                'SELECT asset_id FROM assets WHERE path_identity = ? AND deleted_at IS NULL',
              )
              .get(pathIdentity) ??
            this.portableDiskDestination(openLibrary, row.relative_path);
          if (conflict) {
            throw new LibraryServiceError('FOLDER_ALREADY_EXISTS');
          }

          mkdirSync(targetPath, { recursive: true });
          openLibrary.connection
            .prepare(
              `INSERT INTO managed_folders
                 (folder_id, parent_folder_id, name, relative_path, path_identity, created_at)
               VALUES (?, ?, ?, ?, ?, ?)`,
            )
            .run(
              row.folder_id,
              parentFolderId,
              row.name,
              row.relative_path,
              pathIdentity,
              now,
            );
          createdFolderRows.push({
            folderId: row.folder_id,
            relativePath: row.relative_path,
          });
          const inserted = openLibrary.connection
            .prepare(
              'SELECT folder_id, parent_folder_id, name, relative_path, path_identity FROM managed_folders WHERE folder_id = ?',
            )
            .get(row.folder_id) as ManagedFolderRow;
          restoredFolders.push(
            this.summarizeManagedFolderRow(
              openLibrary,
              inserted,
              this.managedFolderCountMaps(openLibrary, [row.folder_id]),
            ),
          );
        }
      })();
    } catch (error) {
      compensateCreatedFolderRows(error);
      if (error instanceof LibraryServiceError) throw error;
      throw serviceError(error, 'LIBRARY_NOT_WRITABLE');
    }

    let restoredAssetCount = 0;
    try {
      if (restoreAssetIds.length > 0) {
        const result = this.restoreAssets({
          libraryId: input.libraryId,
          assetIds: restoreAssetIds,
        });
        restoredAssetCount = result.restoredCount;
      }
    } catch (error) {
      // Keep tombstones so the user can retry.  Newly-created folder rows are
      // compensated unless a partial asset restore left live bytes that need
      // their metadata preserved.
      compensateCreatedFolderRows(error);
      throw error instanceof LibraryServiceError
        ? error
        : serviceError(error, 'LIBRARY_NOT_WRITABLE');
    }

    if (tombstones.length > 0) {
      sqliteRunInChunks({
        connection: openLibrary.connection,
        values: tombstones.map((row) => row.tombstone_id),
        buildSql: (placeholders) =>
          `DELETE FROM trashed_managed_folders
            WHERE tombstone_id IN (${placeholders})`,
      });
    }

    return {
      restoredFolderCount: tombstones.length,
      restoredAssetCount,
      folders: restoredFolders,
    };
  },

  /** Permanently delete trashed assets by id; shared by emptyTrash and purgeExpiredTrash. */
    purgeTrashedAssetsById(this: LibraryServiceHost, 
    libraryId: string,
    assetIds: string[],
    onPurged?: (processed: number, total: number) => void,
  ): {
    purgedCount: number;
    skippedCount: number;
    failures: Array<{ assetId: string; reason: PublicErrorReason }>;
  } {
    if (assetIds.length === 0) {
      return { purgedCount: 0, skippedCount: 0, failures: [] };
    }
    const openLibrary = this.requireOpenLibrary(libraryId);
    let purgedCount = 0;
    let skippedCount = 0;
    const failures: Array<{ assetId: string; reason: PublicErrorReason }> = [];
    const seen = new Set<string>();
    const PURGE_BATCH_SIZE = 250;

    for (let offset = 0; offset < assetIds.length; offset += PURGE_BATCH_SIZE) {
      const slice = assetIds.slice(offset, offset + PURGE_BATCH_SIZE);
      const uniqueCandidateIds: string[] = [];
      for (const id of slice) {
        if (seen.has(id)) continue;
        seen.add(id);
        uniqueCandidateIds.push(id);
      }
      if (uniqueCandidateIds.length > 0) {
        const stillTrashed = new Set(
          sqliteAllInChunks<string, { asset_id: string }>({
            connection: openLibrary.connection,
            values: uniqueCandidateIds,
            buildSql: (placeholders) =>
              `SELECT asset_id FROM assets WHERE asset_id IN (${placeholders}) AND deleted_at IS NOT NULL`,
          }).map((row) => row.asset_id),
        );
        const batchIds = uniqueCandidateIds.filter((id) => stillTrashed.has(id));
        if (batchIds.length > 0) {
          const result = this.deleteAssetsPermanent({
            libraryId,
            assetIds: batchIds,
            suppressProgress: true,
            onFileProcessed: (count) => {
              // Reserve the batch boundary until the database cascade succeeds.
              if (count < batchIds.length) onPurged?.(offset + count, assetIds.length);
            },
          });
          purgedCount += result.deletedCount;
          skippedCount += result.skippedCount;
          failures.push(...result.skippedReasons);
        }
      }
      onPurged?.(Math.min(offset + PURGE_BATCH_SIZE, assetIds.length), assetIds.length);
    }

    return { purgedCount, skippedCount, failures };
  },

  /** Permanently delete every item currently in Trash (user-initiated empty). */
    emptyTrash(this: LibraryServiceHost, libraryId: string): {
    purgedCount: number;
    skippedCount: number;
    failures: Array<{ assetId: string; reason: PublicErrorReason }>;
  } {
    const openLibrary = this.requireOpenLibrary(libraryId);

    const rows = openLibrary.connection
      .prepare(`SELECT asset_id FROM assets WHERE deleted_at IS NOT NULL`)
      .all() as Array<{ asset_id: string }>;

    const operationId = randomUUID();
    const emptyThrottle = createProgressThrottle();
    let processed = 0;
    if (rows.length > 0) {
      this.emitDeleteProgress({
        operationId,
        libraryId,
        kind: 'permanent',
        phase: 'run',
        filesProcessed: 0,
        totalFiles: rows.length,
      });
    }

    let result: {
      purgedCount: number;
      skippedCount: number;
      failures: Array<{ assetId: string; reason: PublicErrorReason }>;
    };
    try {
      result = this.purgeTrashedAssetsById(
        libraryId,
        rows.map((row) => row.asset_id),
        (filesProcessed, totalFiles) => {
          processed = filesProcessed;
          if (emptyThrottle.shouldEmit(filesProcessed === totalFiles)) {
            this.emitDeleteProgress({
              operationId,
              libraryId,
              kind: 'permanent',
              phase: 'run',
              filesProcessed,
              totalFiles,
            });
          }
        },
      );
    } catch (error) {
      if (rows.length > 0) {
        this.emitDeleteProgress({
          operationId,
          libraryId,
          kind: 'permanent',
          phase: 'failed',
          filesProcessed: processed,
          totalFiles: rows.length,
        });
      }
      throw error;
    }

    if (rows.length > 0) {
      this.emitDeleteProgress({
        operationId,
        libraryId,
        kind: 'permanent',
        phase: 'complete',
        filesProcessed: rows.length,
        totalFiles: rows.length,
      });
    }

    // Serpent-b3kf: never wipe all tombstones when some assets remain in trash.
    if (result.skippedCount === 0) {
      openLibrary.connection.prepare('DELETE FROM trashed_managed_folders').run();
    } else {
      this.syncTrashedFolderTombstones(openLibrary);
    }

    return result;
  },

  purgeExpiredTrash(this: LibraryServiceHost, libraryId: string): {
    purgedCount: number;
    skippedCount: number;
    failures: Array<{ assetId: string; reason: PublicErrorReason }>;
  } {
    const openLibrary = this.requireOpenLibrary(libraryId);

    const expiryDate = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const rows = openLibrary.connection
      .prepare(
        `SELECT asset_id FROM assets WHERE deleted_at IS NOT NULL AND deleted_at < ?`,
      )
      .all(expiryDate) as Array<{ asset_id: string }>;

    if (rows.length === 0) return { purgedCount: 0, skippedCount: 0, failures: [] };

    const result = this.purgeTrashedAssetsById(
      libraryId,
      rows.map((row) => row.asset_id),
    );

    // Expiry cleanup is an irreversible mutation even though it is not
    // initiated from a visible command.  Add a barrier so an older user
    // operation cannot later be replayed across assets that no longer exist.
    if (result.purgedCount > 0) {
      this.recordOperationHistoryBarrier({
        libraryId,
        source: 'desktop',
        sourceReference: 'trash-expiration',
        commandId: 'trash.purge-expired',
        labelKey: 'history.trash.purge-expired',
        reason: 'expired-trash-purge',
        affectedCount: result.purgedCount,
        affectedEntities: rows.map((row) => row.asset_id),
      });
    }

    openLibrary.connection
      .prepare('DELETE FROM trashed_managed_folders WHERE trashed_at < ?')
      .run(expiryDate);

    return result;
  },

  listTrashedFolders(this: LibraryServiceHost, libraryId: string): TrashedFolderSummary[] {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const rows = openLibrary.connection
      .prepare(
        `SELECT tombstone_id, folder_id, relative_path, name, parent_relative_path,
                trashed_at, trashed_asset_count
           FROM trashed_managed_folders
          ORDER BY trashed_at DESC, relative_path COLLATE NOCASE`,
      )
      .all() as Array<{
        tombstone_id: string;
        folder_id: string;
        relative_path: string;
        name: string;
        parent_relative_path: string | null;
        trashed_at: string;
        trashed_asset_count: number;
      }>;

    const coverMap = this.trashedFolderCoverArtifactMap(
      openLibrary,
      rows.map((row) => row.tombstone_id),
    );

    return rows.map((row) => ({
      tombstoneId: row.tombstone_id,
      folderId: row.folder_id,
      relativePath: row.relative_path,
      name: row.name,
      parentRelativePath: row.parent_relative_path,
      trashedAt: row.trashed_at,
      assetCount: row.trashed_asset_count,
      coverArtifactIds: coverMap.get(row.tombstone_id) ?? [],
    }));
  },

  /**
   * Covers for trash folder cards keyed by tombstone id (Serpent-jcur / whvm).
   */
    trashedFolderCoverArtifactMap(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    tombstoneIds: string[],
  ): Map<string, string[]> {
    const covers = new Map<string, string[]>();
    if (tombstoneIds.length === 0) return covers;
    const rows = withSqliteInPredicate(
      openLibrary.connection,
      'a.trashed_from_tombstone_id',
      tombstoneIds,
      (sql, params) =>
        openLibrary.connection
          .prepare(
            `SELECT a.trashed_from_tombstone_id AS tombstone_id,
                    ra.artifact_id AS artifact_id
               FROM assets a
               JOIN revision_artifacts ra
                 ON ra.revision_id = a.current_revision_id
                AND ra.invalidated_at IS NULL
                AND ra.status = 'ready'
                AND ra.kind = CASE
                  WHEN LOWER(a.relative_file_path) LIKE '%.mp4'
                    OR LOWER(a.relative_file_path) LIKE '%.webm'
                    OR LOWER(a.relative_file_path) LIKE '%.mov'
                    OR LOWER(a.relative_file_path) LIKE '%.avi'
                    OR LOWER(a.relative_file_path) LIKE '%.wmv'
                    OR LOWER(a.relative_file_path) LIKE '%.mkv'
                    OR LOWER(a.relative_file_path) LIKE '%.m4v'
                    OR LOWER(a.relative_file_path) LIKE '%.flv'
                    OR LOWER(a.relative_file_path) LIKE '%.serpentvideo'
                  THEN 'video_poster'
                  ELSE 'thumbnail'
                END
              WHERE a.deleted_at IS NOT NULL
                AND ${sql}
              ORDER BY a.trashed_from_tombstone_id, a.relative_file_path`,
          )
          .all(...params) as Array<{ tombstone_id: string; artifact_id: string }>,
    );

    for (const row of rows) {
      const existing = covers.get(row.tombstone_id) ?? [];
      if (existing.length >= 3) continue;
      existing.push(row.artifact_id);
      covers.set(row.tombstone_id, existing);
    }
    return covers;
  },

  listTrash(this: LibraryServiceHost, libraryId: string): AssetSummary[] {
    const openLibrary = this.requireOpenLibrary(libraryId);

    const rows = openLibrary.connection
      .prepare(
        `SELECT a.asset_id, a.managed_folder_id, a.linked_folder_id, a.location_kind, a.relative_file_path,
                a.current_revision_id, a.availability, r.byte_size, r.modified_at,
                COALESCE(m.rating, 0) AS rating, COALESCE(m.favorite, 0) AS favorite,
                m.sprite_sheet,
                a.deleted_at, a.trashed_from_relative_path, a.trashed_from_tombstone_id
           FROM assets a
           JOIN revisions r ON r.revision_id = a.current_revision_id
           LEFT JOIN asset_metadata m ON m.asset_id = a.asset_id
          WHERE a.deleted_at IS NOT NULL
          ORDER BY a.deleted_at DESC`,
      )
      .all() as Array<AssetSummaryRow & {
        deleted_at: string | null;
        trashed_from_relative_path: string | null;
        trashed_from_tombstone_id: string | null;
      }>;

    // Expose the same thumbnail state as the trash search scope so every
    // trash listing path can render a preview for a trashed asset.
    const artifactMap = this.thumbnailArtifactMap(
      libraryId,
      rows.map((row) => row.asset_id),
    );
    const summaries = rows.map((row) => {
      const artifact = artifactMap.get(row.asset_id);
      const detectedMediaType = LibraryServiceState.detectMediaType(row.relative_file_path);
      return this.assetSummaryFromRow({
        ...row,
        thumbnail_status: artifact?.status ?? null,
        thumbnail_artifact_id: artifact?.artifactId ?? null,
        has_custom_cover: artifact?.hasCustomCover ?? false,
        is_live_photo: artifact?.isLivePhoto ?? false,
        artifact_width: artifact?.width ?? null,
        artifact_height: artifact?.height ?? null,
        artifact_duration_ms: artifact?.durationMs ?? null,
        media_type: LibraryServiceState.toSummaryMediaType(detectedMediaType),
      });
    });
    return this.withImageSequenceSummaries(openLibrary, summaries);
  },

  async deleteLinkedAssets(this: LibraryServiceHost, input: {
    libraryId: string;
    assetIds: string[];
    deleteSourceFile: boolean;
    /**
     * 内部调用（文件夹子树、从磁盘删除的链接项）：把多批删除合并到同一个进度流。
     * 公开契约仍是「每批最多 20 个 id」，由调用方分批并传入累计进度。
     */
    progress?: {
      operationId: string;
      totalFiles: number;
      /** 本批开始前已处理的文件数。 */
      processedBefore: number;
      /** 本批结束时回调累计处理数（用于统一进度与最终 complete 事件）。 */
      onProcessed: (processed: number) => void;
    };
  }): Promise<{
    deletedCount: number;
    failedCount: number;
    failures: Array<{ assetId: string; reason: PublicErrorReason }>;
  }> {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertAssetsNotExplicitlyIgnored(openLibrary, input.assetIds);
    if (input.assetIds.length === 0 || input.assetIds.length > 20) {
      throw new LibraryServiceError('INVALID_SELECTION');
    }
    if (new Set(input.assetIds).size !== input.assetIds.length) {
      throw new LibraryServiceError('INVALID_SELECTION');
    }

    const rows = withSqliteInPredicate(
      openLibrary.connection,
      'a.asset_id',
      input.assetIds,
      (sql, params) =>
        openLibrary.connection
          .prepare(
            `SELECT a.asset_id, a.linked_folder_id, a.relative_file_path
               FROM assets a
              WHERE ${sql}
                AND a.location_kind = 'linked'
                AND a.deleted_at IS NULL`,
          )
          .all(...params) as Array<{
            asset_id: string;
            linked_folder_id: string;
            relative_file_path: string;
          }>,
    );

    const foundIds = new Set(rows.map((r) => r.asset_id));
    for (const id of input.assetIds) {
      if (!foundIds.has(id)) {
        const exists = openLibrary.connection
          .prepare('SELECT location_kind, deleted_at FROM assets WHERE asset_id = ?')
          .get(id) as { location_kind: string; deleted_at: string | null } | undefined;
        if (!exists) throw new LibraryServiceError('ASSET_NOT_FOUND');
        if (exists.deleted_at !== null) {
          throw new LibraryServiceError('ASSET_ALREADY_TRASHED');
        }
        // A managed asset cannot be handled by the linked-asset delete path.
        throw new LibraryServiceError('INVALID_SELECTION');
      }
    }

    const rowById = new Map(rows.map((row) => [row.asset_id, row]));
    const orderedRows = input.assetIds.map((assetId) => rowById.get(assetId)!);

    if (!input.deleteSourceFile) {
      let cancelledAiJobIds: string[] = [];
      openLibrary.connection.transaction(() => {
        cancelledAiJobIds = this.cancelAiJobsForAssetsInDb(
          openLibrary,
          input.assetIds,
          'ASSET_NOT_FOUND',
        );
        this.dissolveImageSequencesForAssets(openLibrary, input.assetIds);
        for (const row of orderedRows) {
          openLibrary.connection
            .prepare('DELETE FROM assets WHERE asset_id = ?')
            .run(row.asset_id);
        }
      })();
      if (cancelledAiJobIds.length > 0) {
        this.options.onAiJobsCancelled?.(input.libraryId, cancelledAiJobIds);
      }
      return { deletedCount: orderedRows.length, failedCount: 0, failures: [] };
    }

    // 2026-09-15 用户决定：链接资产只有「强制从硬盘删除」——永久删除源文件，不再送
    // 系统回收站。旧实现对每个文件 spawn 一次系统回收站 helper（实测 126 ms/文件，
    // 1.5 万文件约 31 分钟），并在这段期间独占调度器。
    const removeSourceFile =
      this.options.removeLinkedSourceFile ?? defaultRemoveLinkedSourceFile;
    // 恢复日志（file_operations）每批一行、id 唯一；进度流可以由调用方跨批合并，
    // 两者必须解耦，否则第二批插入同一 operation_id 会撞主键。
    const journalOperationId = randomUUID();
    const progressOperationId = input.progress?.operationId ?? journalOperationId;
    const now = new Date().toISOString();
    const manifest: LinkedTrashOperationManifest = {
      version: 2,
      kind: 'linked-trash',
      assetIds: orderedRows.map((row) => row.asset_id),
      inFlightAssetId: null,
      trashedAssetIds: [],
    };
    const trashedRows: typeof orderedRows = [];
    const failures: Array<{ assetId: string; reason: PublicErrorReason }> = [];
    const totalFiles = input.progress?.totalFiles ?? orderedRows.length;
    const deleteThrottle = createProgressThrottle();
    let filesProcessed = input.progress?.processedBefore ?? 0;
    const emitRun = (force = false): void => {
      if (!deleteThrottle.shouldEmit(force || filesProcessed === totalFiles)) return;
      this.emitDeleteProgress({
        operationId: progressOperationId,
        libraryId: input.libraryId,
        kind: 'disk',
        phase: 'run',
        cancelable: true,
        filesProcessed,
        totalFiles,
      });
    };
    if (input.progress === undefined) {
      this.emitDeleteProgress({
        operationId: progressOperationId,
        libraryId: input.libraryId,
        kind: 'disk',
        phase: 'run',
        cancelable: true,
        filesProcessed: 0,
        totalFiles,
      });
    }

    openLibrary.connection
      .prepare(
        `INSERT INTO file_operations
           (operation_id, kind, status, manifest_json, error_code, created_at, updated_at)
         VALUES (?, 'delete-linked-source', 'applying', ?, NULL, ?, ?)`,
      )
      .run(journalOperationId, JSON.stringify(manifest), now, now);

    // 恢复日志按批落盘：旧实现每个文件写两次 manifest_json（1.5 万文件 ≈ 3 万次
    // SQLite 写）。删除本身是原子的（文件要么在、要么不在），所以最多 25 个文件的
    // 进度滞后不会破坏恢复语义——重放时已消失的文件按「已删除」处理即可。
    const JOURNAL_CHECKPOINT_EVERY = 25;
    const writeJournal = (force = false): void => {
      if (!force && filesProcessed % JOURNAL_CHECKPOINT_EVERY !== 0) return;
      openLibrary.connection
        .prepare('UPDATE file_operations SET manifest_json = ?, updated_at = ? WHERE operation_id = ?')
        .run(JSON.stringify(manifest), new Date().toISOString(), journalOperationId);
    };

    for (const row of orderedRows) {
      let sourcePath: string | undefined;
      let deleteAttempted = false;
      try {
        manifest.inFlightAssetId = row.asset_id;
        sourcePath = this.linkedAssetPath(
          openLibrary,
          row.linked_folder_id,
          row.relative_file_path,
        );
        const sourceEntry = lstatSync(sourcePath);
        if (sourceEntry.isSymbolicLink() || !sourceEntry.isFile()) {
          throw new LibraryServiceError('ASSET_SOURCE_TRASH_FAILED', {
            reason: 'UNSUPPORTED_FILE_ENTRY',
          });
        }
        deleteAttempted = true;
        await removeSourceFile(sourcePath);
        if (existsSync(sourcePath)) {
          throw new LibraryServiceError('ASSET_SOURCE_TRASH_FAILED', {
            reason: 'SOURCE_TRASH_FAILED',
          });
        }
        manifest.trashedAssetIds.push(row.asset_id);
        manifest.inFlightAssetId = null;
        filesProcessed += 1;
        writeJournal();
        emitRun();
      } catch (error) {
        const linkedFolder = openLibrary.connection
          .prepare('SELECT absolute_root_path, status FROM linked_folders WHERE folder_id = ?')
          .get(row.linked_folder_id) as {
            absolute_root_path: string;
            status: 'available' | 'offline';
          } | undefined;
        const linkedRootOnline = linkedFolder?.status === 'available' &&
          !this.linkedRootIsGone(linkedFolder.absolute_root_path);
        const sourceMissing = sourcePath !== undefined && isMissingPathError(error);
        if (sourceMissing && linkedRootOnline) {
          // A missing linked source has already been removed outside Serpent;
          // there is nothing left to send to the system trash. The index row
          // is still safe to remove because the linked root itself is online,
          // so this is not an offline/uncertain-source case.
          manifest.trashedAssetIds.push(row.asset_id);
          manifest.inFlightAssetId = null;
          filesProcessed += 1;
          writeJournal(true);
          emitRun();
          trashedRows.push(row);
          continue;
        }
        const sourceGoneAfterDelete = deleteAttempted && sourcePath !== undefined && !existsSync(sourcePath);
        const sourceWasDeleted = manifest.trashedAssetIds.includes(row.asset_id) ||
          (sourceGoneAfterDelete && linkedRootOnline);
        const sourceStateUncertain = sourceGoneAfterDelete && !linkedRootOnline;
        if (sourceWasDeleted && !manifest.trashedAssetIds.includes(row.asset_id)) {
          manifest.trashedAssetIds.push(row.asset_id);
        }
        manifest.inFlightAssetId = sourceStateUncertain ? row.asset_id : null;
        filesProcessed += 1;
        try {
          writeJournal(true);
        } catch {
          // The applying journal remains authoritative. Recovery only infers a
          // deleted in-flight item while its linked root is confirmed online.
        }
        emitRun();
        if (sourceWasDeleted || sourceStateUncertain) {
          const failure = new LibraryServiceError('ASSET_SOURCE_TRASH_FAILED', {
            cause: error,
            reason: 'SOURCE_TRASH_RECONCILIATION_REQUIRED',
          });
          this.diagnose('asset.delete-linked.persist-delete-progress', failure, {
            operationId: progressOperationId,
            libraryId: input.libraryId,
            assetId: row.asset_id,
          });
          throw failure;
        }
        const failure = error instanceof LibraryServiceError
          && error.code === 'ASSET_SOURCE_TRASH_FAILED'
          ? error
          : new LibraryServiceError('ASSET_SOURCE_TRASH_FAILED', {
              cause: error,
              reason: publicReasonFromError(error) ?? 'SOURCE_TRASH_FAILED',
            });
        const reason = failure.reason ?? 'SOURCE_TRASH_FAILED';
        failures.push({ assetId: row.asset_id, reason });
        this.diagnose('asset.delete-linked.delete-source', failure, {
          operationId: progressOperationId,
          libraryId: input.libraryId,
          assetId: row.asset_id,
        });
        continue;
      }
      trashedRows.push(row);
    }

    writeJournal(true);
    emitRun(true);

    let cancelledAiJobIds: string[] = [];
    try {
      openLibrary.connection.transaction(() => {
        cancelledAiJobIds = this.cancelAiJobsForAssetsInDb(
          openLibrary,
          trashedRows.map((row) => row.asset_id),
          'ASSET_NOT_FOUND',
        );
        this.dissolveImageSequencesForAssets(
          openLibrary,
          trashedRows.map((row) => row.asset_id),
        );
        for (const row of trashedRows) {
          openLibrary.connection
            .prepare('DELETE FROM assets WHERE asset_id = ?')
            .run(row.asset_id);
        }
        openLibrary.connection
          .prepare(
            `UPDATE file_operations
                SET status = 'committed', manifest_json = ?, error_code = NULL, updated_at = ?
              WHERE operation_id = ?`,
          )
          .run(JSON.stringify(manifest), new Date().toISOString(), journalOperationId);
      })();
    } catch (error) {
      const failure = new LibraryServiceError('ASSET_SOURCE_TRASH_FAILED', {
        cause: error,
        reason: 'SOURCE_TRASH_RECONCILIATION_REQUIRED',
      });
      this.diagnose('asset.delete-linked.delete-records', failure, {
        operationId: journalOperationId,
        libraryId: input.libraryId,
        sourceTrashedAssetIds: trashedRows.map((row) => row.asset_id),
      });
      throw failure;
    }

    const deletedAssetIds = trashedRows.map((row) => row.asset_id);
    if (cancelledAiJobIds.length > 0) {
      this.options.onAiJobsCancelled?.(input.libraryId, cancelledAiJobIds);
    }

    if (input.progress !== undefined) {
      // 分批调用时由调用方负责最终 complete/failed 事件。
      input.progress.onProcessed(filesProcessed);
    } else {
      this.emitDeleteProgress({
        operationId: progressOperationId,
        libraryId: input.libraryId,
        kind: 'disk',
        phase: failures.length > 0 ? 'failed' : 'complete',
        filesProcessed: deletedAssetIds.length,
        totalFiles,
      });
    }

    if (failures.length > 0) {
      this.diagnose(
        'asset.delete-linked.partial-failure',
        new LibraryServiceError('ASSET_SOURCE_TRASH_FAILED', {
          reason: failures[0]!.reason,
        }),
        {
          operationId: journalOperationId,
          libraryId: input.libraryId,
          succeededAssetIds: deletedAssetIds,
          failedAssetIds: failures.map(({ assetId }) => assetId),
        },
      );
    }

    return {
      deletedCount: deletedAssetIds.length,
      failedCount: failures.length,
      failures,
    };
  },

  relinkAsset(this: LibraryServiceHost, input: {
    libraryId: string;
    assetId: string;
    newAbsolutePath: string;
  }): { asset: AssetSummary; batchFollowUpRoot: string } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);

    // Validate asset is missing and not trashed
    const assetRow = openLibrary.connection
      .prepare(
        `SELECT asset_id, location_kind, managed_folder_id, linked_folder_id,
                relative_file_path, current_revision_id, availability, deleted_at
           FROM assets WHERE asset_id = ?`,
      )
      .get(input.assetId) as {
        asset_id: string;
        location_kind: 'managed' | 'linked';
        managed_folder_id: string | null;
        linked_folder_id: string | null;
        relative_file_path: string;
        current_revision_id: string | null;
        availability: 'available' | 'missing';
        deleted_at: string | null;
      } | undefined;
    if (!assetRow) throw new LibraryServiceError('ASSET_NOT_FOUND');
    if (assetRow.deleted_at !== null) throw new LibraryServiceError('ASSET_ALREADY_TRASHED');
    if (assetRow.availability !== 'missing') throw new LibraryServiceError('INVALID_STATE_TRANSITION');

    const batchFollowUpRoot = inferRelinkBatchRoot(
      assetRow.relative_file_path,
      input.newAbsolutePath,
    );

    // Validate new file
    let newPath: string;
    try {
      newPath = normalizeAbsolutePath(input.newAbsolutePath);
    } catch (error) {
      throw serviceError(error, 'INVALID_IMPORT_SOURCE');
    }

    if (!realFileExists(newPath)) {
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
        reason: 'UNSUPPORTED_FILE_ENTRY',
      });
    }

    // Reject if in managed space
    this.assertNotInManagedSpace(openLibrary, newPath);
    this.assertNoSymlinkEscape(newPath);

    let managedPlacement:
      | {
          destinationPath: string;
          operationPath: string;
          placedIdentity: ManagedRelinkPlacementIdentity;
          stat: Stats;
        }
      | undefined;
    let fileStat: Stats;
    try {
      fileStat = assetRow.location_kind === 'managed'
        ? (managedPlacement = this.placeManagedRelinkFile(
            openLibrary,
            newPath,
            assetRow.relative_file_path,
          )).stat
        : statSync(newPath);
    } catch (error) {
      throw serviceError(error, 'LIBRARY_NOT_WRITABLE');
    }

    const now = new Date().toISOString();
    let resolvedRelativePath = assetRow.relative_file_path;

    // For linked assets, verify the file is within the linked root
    if (assetRow.location_kind === 'linked') {
      if (!assetRow.linked_folder_id) throw new LibraryServiceError('LIBRARY_CORRUPT');
      const linkedFolder = openLibrary.connection
        .prepare('SELECT absolute_root_path FROM linked_folders WHERE folder_id = ?')
        .get(assetRow.linked_folder_id) as { absolute_root_path: string } | undefined;
      if (!linkedFolder) throw new LibraryServiceError('LIBRARY_CORRUPT');
      let canonicalRoot: string;
      let canonicalNew: string;
      try {
        canonicalRoot = realpathSync(linkedFolder.absolute_root_path);
        canonicalNew = realpathSync(newPath);
      } catch (error) {
        throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
          cause: error,
          reason: 'SOURCE_NOT_FOUND',
        });
      }
      const relation = path.relative(canonicalRoot, canonicalNew);
      if (relation === '' || relation.startsWith(`..${path.sep}`) || path.isAbsolute(relation)) {
        throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
          reason: 'NAME_NOT_SUPPORTED',
        });
      }
      resolvedRelativePath = normalizeRelativeAssetPath(relation.split(path.sep).join('/'));
    }
    const originalFilename = path.posix.basename(resolvedRelativePath);
    let contentFingerprint: string;
    try {
      contentFingerprint = this.computeContentFingerprint(
        managedPlacement?.destinationPath ?? newPath,
      );
    } catch (error) {
      if (managedPlacement) this.cleanupManagedRelinkPlacement(managedPlacement, true);
      throw serviceError(error, 'LIBRARY_NOT_WRITABLE');
    }

    try {
      openLibrary.connection.transaction(() => {
        this.failAt('crash-relink-after-filesystem');
        const revisionId = randomUUID();
        openLibrary.connection
          .prepare(
            `INSERT INTO revisions
               (revision_id, asset_id, parent_revision_id, byte_size, modified_at,
                original_filename, origin, accepted_at, content_fingerprint)
             VALUES (?, ?, ?, ?, ?, ?, 'relink', ?, ?)`,
          )
          .run(
            revisionId,
            input.assetId,
            assetRow.current_revision_id ?? null,
            fileStat.size,
            fileStat.mtime.toISOString(),
            originalFilename,
            now,
            contentFingerprint,
          );

        openLibrary.connection
          .prepare(
            `UPDATE assets
                SET current_revision_id = ?, availability = 'available',
                    relative_file_path = ?, path_identity = ?, source_device = ?,
                    source_inode = ?, updated_at = ?
              WHERE asset_id = ?`,
          )
          .run(
            revisionId,
            resolvedRelativePath,
            portablePathIdentity(resolvedRelativePath),
            assetRow.location_kind === 'linked' ? String(fileStat.dev) : null,
            assetRow.location_kind === 'linked' ? String(fileStat.ino) : null,
            now,
            input.assetId,
          );

        if (assetRow.current_revision_id) {
          openLibrary.connection
            .prepare(
              `UPDATE revision_artifacts
                  SET invalidated_at = ?
                WHERE revision_id = ? AND invalidated_at IS NULL`,
            )
            .run(now, assetRow.current_revision_id);
        }
        if (!this.isExplicitlyIgnored(
          openLibrary,
          assetRow.location_kind,
          assetRow.linked_folder_id,
          resolvedRelativePath,
          'asset',
        )) openLibrary.connection
          .prepare(
            `INSERT OR IGNORE INTO jobs
               (job_id, library_id, asset_id, revision_id, kind, status, priority,
                progress, attempt_count, created_at, updated_at)
             VALUES (?, ?, ?, ?, 'generate_thumbnail', 'queued', 0, 0.0, 0, ?, ?)`,
          )
          .run(randomUUID(), input.libraryId, input.assetId, revisionId, now, now);

        this.syncAssetSearchContent(openLibrary.connection, input.assetId);
        this.failAt('crash-relink-before-db-commit');
      })();
      this.failAt('crash-relink-after-db-commit');
    } catch (error) {
      if (managedPlacement && !(error instanceof SimulatedCrashError)) {
        this.cleanupManagedRelinkPlacement(managedPlacement, true);
      }
      throw serviceError(error, 'LIBRARY_NOT_WRITABLE');
    }
    if (managedPlacement) this.cleanupManagedRelinkPlacement(managedPlacement, false);

    // Fetch the updated asset
    const updated = openLibrary.connection
      .prepare(
        `SELECT a.asset_id, a.managed_folder_id, a.linked_folder_id, a.location_kind, a.relative_file_path,
                a.current_revision_id, a.availability, r.byte_size, r.modified_at,
                COALESCE(m.rating, 0) AS rating, COALESCE(m.favorite, 0) AS favorite,
                m.sprite_sheet,
                a.deleted_at, a.trashed_from_relative_path
           FROM assets a
           JOIN revisions r ON r.revision_id = a.current_revision_id
           LEFT JOIN asset_metadata m ON m.asset_id = a.asset_id
          WHERE a.asset_id = ?`,
      )
      .get(input.assetId) as AssetSummaryRow & {
        deleted_at: string | null;
        trashed_from_relative_path: string | null;
      } | undefined;
    if (!updated) throw new LibraryServiceError('ASSET_NOT_FOUND');

    this.emitClientAssetsChanged(input.libraryId, 1, true);
    return { asset: this.assetSummaryFromRow(updated), batchFollowUpRoot };
  },

  batchRelinkRows(this: LibraryServiceHost, openLibrary: OpenLibrary): BatchRelinkAssetRow[] {
    return openLibrary.connection
      .prepare(
        `SELECT assets.asset_id, assets.location_kind, assets.linked_folder_id,
                assets.managed_folder_id, assets.relative_file_path,
                assets.current_revision_id, r.content_fingerprint
           FROM assets
           LEFT JOIN revisions r ON r.revision_id = assets.current_revision_id
          WHERE assets.availability = 'missing' AND assets.deleted_at IS NULL
          ORDER BY assets.relative_file_path`,
      )
      .all() as BatchRelinkAssetRow[];
  },

  /**
   * Index a user-selected recovery root by basename. This is deliberately
   * built only for an explicit relink preview, never during library refresh,
   * so a large library does not pay a recursive scan on open/import.
   * Symlinked files and directories are ignored: recovery must not escape the
   * selected root or bind one physical file through an alias.
   */
    indexRelinkCandidates(this: LibraryServiceHost, newRoot: string): Map<string, string[]> {
    const candidates = new Map<string, string[]>();
    const visit = (directory: string): void => {
      let entries;
      try {
        entries = readdirSync(directory, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        const candidatePath = path.join(directory, entry.name);
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) {
          visit(candidatePath);
          continue;
        }
        if (!entry.isFile()) continue;
        try {
          const stat = lstatSync(candidatePath);
          if (!stat.isFile() || stat.isSymbolicLink()) continue;
          const canonicalPath = realpathSync(candidatePath);
          const name = path.basename(candidatePath).normalize('NFC');
          const existing = candidates.get(name) ?? [];
          if (!existing.includes(canonicalPath)) existing.push(canonicalPath);
          candidates.set(name, existing);
        } catch {
          // A file can disappear or become unreadable while the chooser is
          // open; leave it unmatched and let the next preview retry.
        }
      }
    };
    visit(newRoot);
    return candidates;
  },

  batchRelinkMatches(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    newRoot: string,
    rows: BatchRelinkAssetRow[],
  ): Map<string, BatchRelinkMatch> {
    const proposed = new Map<string, BatchRelinkMatch & { candidateIdentity: string }>();
    const candidateUseCount = new Map<string, number>();
    let indexedCandidates: Map<string, string[]> | undefined;
    const fingerprintCache = new Map<string, string | null>();
    const fingerprintFor = (candidatePath: string): string | null => {
      if (fingerprintCache.has(candidatePath)) return fingerprintCache.get(candidatePath) ?? null;
      try {
        const fingerprint = this.computeContentFingerprint(candidatePath);
        fingerprintCache.set(candidatePath, fingerprint);
        return fingerprint;
      } catch {
        fingerprintCache.set(candidatePath, null);
        return null;
      }
    };

    for (const asset of rows) {
      const segments = asset.relative_file_path.split('/');
      let matchedPath: string | undefined;
      for (let n = Math.min(segments.length, 5); n >= 1; n -= 1) {
        const candidatePath = path.join(newRoot, ...segments.slice(-n));
        try {
          const entry = lstatSync(candidatePath);
          if (entry.isFile() && !entry.isSymbolicLink()) {
            matchedPath = realpathSync(candidatePath);
            break;
          }
        } catch {
          // Continue trying a shorter suffix.
        }
      }
      if (!matchedPath) {
        indexedCandidates ??= this.indexRelinkCandidates(newRoot);
        const basename = path.posix.basename(asset.relative_file_path).normalize('NFC');
        const sameNameCandidates = indexedCandidates.get(basename) ?? [];
        if (sameNameCandidates.length === 1) {
          // A unique same-name candidate is recoverable even when the folder
          // hierarchy changed. If there are several, use the stored content
          // fingerprint as the tie-breaker instead of guessing.
          matchedPath = sameNameCandidates[0];
        } else if (sameNameCandidates.length > 1 && asset.content_fingerprint) {
          const fingerprintMatches = sameNameCandidates.filter(
            (candidate) => fingerprintFor(candidate) === asset.content_fingerprint,
          );
          if (fingerprintMatches.length === 1) matchedPath = fingerprintMatches[0];
        }
      }
      if (!matchedPath) continue;

      let resolvedRelativePath = asset.relative_file_path;
      if (asset.location_kind === 'linked') {
        if (!asset.linked_folder_id) continue;
        const linkedFolder = openLibrary.connection
          .prepare('SELECT absolute_root_path FROM linked_folders WHERE folder_id = ?')
          .get(asset.linked_folder_id) as { absolute_root_path: string } | undefined;
        if (!linkedFolder) continue;
        try {
          const canonicalRoot = realpathSync(linkedFolder.absolute_root_path);
          const relation = path.relative(canonicalRoot, matchedPath);
          if (relation === '' || relation.startsWith(`..${path.sep}`) || path.isAbsolute(relation)) {
            continue;
          }
          resolvedRelativePath = normalizeRelativeAssetPath(relation.split(path.sep).join('/'));
        } catch {
          continue;
        }
        const identityConflict = openLibrary.connection
          .prepare(
            `SELECT asset_id FROM assets
              WHERE linked_folder_id = ? AND path_identity = ?
                AND deleted_at IS NULL AND asset_id != ?`,
          )
          .get(
            asset.linked_folder_id,
            portablePathIdentity(resolvedRelativePath),
            asset.asset_id,
          );
        if (identityConflict) continue;
      }

      const candidateIdentity = matchedPath.normalize('NFC');
      proposed.set(asset.asset_id, { matchedPath, resolvedRelativePath, candidateIdentity });
      candidateUseCount.set(candidateIdentity, (candidateUseCount.get(candidateIdentity) ?? 0) + 1);
    }

    const matches = new Map<string, BatchRelinkMatch>();
    for (const [assetId, match] of proposed) {
      // One physical candidate must never be rebound to multiple asset
      // identities merely because their final basenames are equal.
      if (candidateUseCount.get(match.candidateIdentity) !== 1) continue;
      matches.set(assetId, {
        matchedPath: match.matchedPath,
        resolvedRelativePath: match.resolvedRelativePath,
      });
    }
    return matches;
  },

  relinkBatchPreview(this: LibraryServiceHost, input: {
    libraryId: string;
    newRootPath: string;
  }): { matchedCount: number; unmatchedCount: number; totalCount: number; examples: Array<{ relativeFilePath: string; matched: boolean }> } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);

    let newRoot: string;
    try {
      newRoot = normalizeAbsolutePath(input.newRootPath);
    } catch (error) {
      throw serviceError(error, 'INVALID_IMPORT_SOURCE');
    }

    if (!realDirectoryExists(newRoot)) {
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE');
    }
    this.assertNoSymlinkEscape(newRoot);

    const rows = this.batchRelinkRows(openLibrary);
    const matches = this.batchRelinkMatches(openLibrary, newRoot, rows);

    let matchedCount = 0;
    let unmatchedCount = 0;
    const examples: Array<{ relativeFilePath: string; matched: boolean }> = [];

    for (const row of rows) {
      const matched = matches.has(row.asset_id);

      if (matched) matchedCount += 1;
      else unmatchedCount += 1;

      if (examples.length < 8) {
        // Use only relative fragment (not absolute)
        const displaySegments = row.relative_file_path.split('/');
        const fragment = displaySegments.slice(-2).join('/');
        examples.push({ relativeFilePath: fragment, matched });
      }
    }

    return {
      matchedCount,
      unmatchedCount,
      totalCount: rows.length,
      examples,
    };
  },

  relinkBatchApply(this: LibraryServiceHost, input: {
    libraryId: string;
    newRootPath: string;
    keepMetadata: boolean;
  }): { restoredCount: number; unchangedMissingCount: number; assets: AssetSummary[] } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);

    let newRoot: string;
    try {
      newRoot = normalizeAbsolutePath(input.newRootPath);
    } catch (error) {
      throw serviceError(error, 'INVALID_IMPORT_SOURCE');
    }

    if (!realDirectoryExists(newRoot)) {
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE');
    }
    this.assertNoSymlinkEscape(newRoot);

    const rows = this.batchRelinkRows(openLibrary);
    const matches = this.batchRelinkMatches(openLibrary, newRoot, rows);

    const now = new Date().toISOString();
    const operationId = randomUUID();
    let restoredCount = 0;
    const restoredAssets: AssetSummary[] = [];
    const managedPlacements: Array<{
      destinationPath: string;
      operationPath: string;
      placedIdentity: ManagedRelinkPlacementIdentity;
      stat: Stats;
    }> = [];

    try {
      openLibrary.connection.transaction(() => {
        const manifest: OperationManifest = {
          version: 1,
          files: [],
          directories: [],
        };
        openLibrary.connection
          .prepare(
            `INSERT INTO file_operations
               (operation_id, kind, status, manifest_json, error_code, created_at, updated_at)
             VALUES (?, 'relink-batch', 'committed', ?, NULL, ?, ?)`,
          )
          .run(operationId, JSON.stringify(manifest), now, now);

        for (const asset of rows) {
          const match = matches.get(asset.asset_id);
          if (!match) continue;
          const { matchedPath, resolvedRelativePath } = match;

          let fileStat: Stats;
          let placedPath = matchedPath;
          if (asset.location_kind === 'managed') {
            const placement = this.placeManagedRelinkFile(
              openLibrary,
              matchedPath,
              asset.relative_file_path,
            );
            managedPlacements.push(placement);
            fileStat = placement.stat;
            placedPath = placement.destinationPath;
          } else {
            fileStat = statSync(matchedPath);
          }
          const contentFingerprint = this.computeContentFingerprint(placedPath);
          if (restoredCount === 0) this.failAt('crash-relink-batch-after-first-place');
          const revisionId = randomUUID();
          openLibrary.connection
            .prepare(
              `INSERT INTO revisions
                 (revision_id, asset_id, parent_revision_id, byte_size, modified_at,
                  original_filename, origin, accepted_at, content_fingerprint)
               VALUES (?, ?, ?, ?, ?, ?, 'relink', ?, ?)`,
            )
            .run(
              revisionId,
              asset.asset_id,
              asset.current_revision_id ?? null,
              fileStat.size,
              fileStat.mtime.toISOString(),
              path.posix.basename(resolvedRelativePath),
              now,
              contentFingerprint,
            );

          openLibrary.connection
            .prepare(
              `UPDATE assets
                  SET current_revision_id = ?, availability = 'available',
                      relative_file_path = ?, path_identity = ?, updated_at = ?
                WHERE asset_id = ?`,
            )
            .run(
              revisionId,
              resolvedRelativePath,
              portablePathIdentity(resolvedRelativePath),
              now,
              asset.asset_id,
            );

          if (asset.current_revision_id) {
            openLibrary.connection
              .prepare(
                `UPDATE revision_artifacts
                    SET invalidated_at = ?
                  WHERE revision_id = ? AND invalidated_at IS NULL`,
              )
              .run(now, asset.current_revision_id);
          }
          if (!this.isExplicitlyIgnored(
            openLibrary,
            asset.location_kind,
            asset.linked_folder_id,
            resolvedRelativePath,
            'asset',
          )) openLibrary.connection
            .prepare(
              `INSERT OR IGNORE INTO jobs
                 (job_id, library_id, asset_id, revision_id, kind, status, priority,
                  progress, attempt_count, created_at, updated_at)
               VALUES (?, ?, ?, ?, 'generate_thumbnail', 'queued', 0, 0.0, 0, ?, ?)`,
            )
            .run(randomUUID(), input.libraryId, asset.asset_id, revisionId, now, now);

          if (!input.keepMetadata) {
            // Clear human metadata
            openLibrary.connection
              .prepare(
                `UPDATE asset_metadata
                    SET description = NULL, rating = 0, favorite = 0,
                        palette = NULL, source_page_url = NULL, author = NULL,
                        entity_version = entity_version + 1, updated_at = ?
                  WHERE asset_id = ?`,
              )
              .run(now, asset.asset_id);
            openLibrary.connection
              .prepare('DELETE FROM human_asset_tags WHERE asset_id = ?')
              .run(asset.asset_id);
            openLibrary.connection
              .prepare('DELETE FROM collection_assets WHERE asset_id = ?')
              .run(asset.asset_id);
            openLibrary.connection
              .prepare('DELETE FROM ai_asset_tags WHERE asset_id = ?')
              .run(asset.asset_id);
            openLibrary.connection
              .prepare('DELETE FROM ai_content WHERE asset_id = ?')
              .run(asset.asset_id);
          }

          this.syncAssetSearchContent(openLibrary.connection, asset.asset_id);
          restoredCount += 1;
        }
        this.failAt('crash-relink-before-db-commit');
      })();
      this.failAt('crash-relink-after-db-commit');
    } catch (error) {
      if (!(error instanceof SimulatedCrashError)) {
        for (const placement of managedPlacements) {
          this.cleanupManagedRelinkPlacement(placement, true);
        }
      }
      throw serviceError(error, 'LIBRARY_NOT_WRITABLE');
    }
    for (const placement of managedPlacements) {
      this.cleanupManagedRelinkPlacement(placement, false);
    }

    // Fetch restored assets
    if (restoredCount > 0) {
      const restoredAssetIds = rows
        .filter((r) => {
          // Re-check which ones succeeded (transaction committed)
          const updated = openLibrary.connection
            .prepare(
              "SELECT asset_id FROM assets WHERE asset_id = ? AND availability = 'available'",
            )
            .get(r.asset_id);
          return !!updated;
        })
        .map((r) => r.asset_id);

      for (const assetId of restoredAssetIds) {
        const updated = openLibrary.connection
          .prepare(
            `SELECT a.asset_id, a.managed_folder_id, a.linked_folder_id, a.location_kind, a.relative_file_path,
                    a.current_revision_id, a.availability, r.byte_size, r.modified_at,
                    COALESCE(m.rating, 0) AS rating, COALESCE(m.favorite, 0) AS favorite,
                    m.sprite_sheet,
                    a.deleted_at, a.trashed_from_relative_path
               FROM assets a
               JOIN revisions r ON r.revision_id = a.current_revision_id
               LEFT JOIN asset_metadata m ON m.asset_id = a.asset_id
              WHERE a.asset_id = ?`,
          )
          .get(assetId) as AssetSummaryRow & {
            deleted_at: string | null;
            trashed_from_relative_path: string | null;
          } | undefined;
        if (updated) {
          restoredAssets.push(this.assetSummaryFromRow(updated));
        }
      }
    }

    const unchangedMissingCount =
      rows.filter((r) => {
        const still = openLibrary.connection
          .prepare(
            "SELECT asset_id FROM assets WHERE asset_id = ? AND availability = 'missing'",
          )
          .get(r.asset_id);
        return !!still;
      }).length;

    if (restoredCount > 0) {
      const refreshed = this.refreshManagedAssets(input.libraryId, { includeAssets: true });
      const restoredIds = new Set(
        rows.filter((row) => matches.has(row.asset_id)).map((row) => row.asset_id),
      );
      restoredAssets.length = 0;
      for (const asset of refreshed.assets ?? []) {
        if (restoredIds.has(asset.assetId)) {
          restoredAssets.push(asset);
        }
      }
    }

    if (restoredCount > 0) this.emitClientAssetsChanged(input.libraryId, restoredCount, true);
    return { restoredCount, unchangedMissingCount, assets: restoredAssets };
  },
};
