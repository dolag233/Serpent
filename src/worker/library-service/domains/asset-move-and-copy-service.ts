import { prepareMoveCounts } from '../infra/asset-move-counts';
import { moveLinkedSource } from '../infra/linked-move-sources';
import { FileBatchProgress } from '../../file-batch-progress';
import { catalogAssetSummaryFromRow, type CatalogAssetSummaryRow } from '../../catalog-read';
import { sqliteAllInChunks, withSqliteInPredicate } from '../../sqlite-in';
import { LibraryServiceState } from '../service-core';
import path from 'node:path';
import { constants, copyFileSync, lstatSync, mkdirSync, renameSync } from 'node:fs';
import { type LibraryJobLease, renewJobLeaseIfDue, LibraryWriteCoordinator, LibraryWriteCoordinatorError } from '../../library-write-coordinator';
import { LibraryServiceError, type ManagedCopyOperationManifest, type ManagedMoveConflict, type ManagedMoveOperationManifest, type OpenLibrary, type OperationRow, assertRecoveryOwnership, serviceError, SimulatedCrashError, UUID } from '../infra/domain-models-and-errors';
import { createSearchIndexPathUpdater } from '../../mutation-fastpath';
import { portablePathIdentity } from '../../library-rules';
import { realFileExists } from '../infra/process-and-fs-runtime';
import { randomUUID } from 'node:crypto';
import { ImportDestinationDirectoryCache } from '../../import-destination-directory-cache';
import type { LibraryServiceHost } from '../service-host';
import type { AssetSummary } from '../../../shared/asset-types';

export interface AssetMoveCopyPublic {
  moveAssetsIncludingLinked(input: Parameters<LibraryServiceHost['moveAssets']>[0]): Promise<ReturnType<LibraryServiceHost['moveAssets']>>;
  copyAssetsIncludingLinked(input: Parameters<LibraryServiceHost['copyAssets']>[0]): ReturnType<LibraryServiceHost['copyAssets']>;
  moveAssets(input: {
    libraryId: string;
    assetIds: string[];
    targetFolderId: string | null;
    conflictStrategy?: 'keep-both' | 'replace' | 'skip';
  }, progress?: FileBatchProgress): { movedCount: number; skippedCount: number; operationId: string | null; assets: AssetSummary[] };
  undoMoveAssets(input: {
    libraryId: string;
    operationId: string;
    conflictStrategy?: 'error' | 'keep-both' | 'replace' | 'skip';
  }): { undoneCount: number; skippedCount: number; assets: AssetSummary[] };
  copyAssets(input: {
    libraryId: string;
    assetIds: string[];
    targetFolderId: string | null;
    conflictStrategy?: 'keep-both' | 'replace' | 'skip';
    /** Internal history replay mapping; ordinary callers leave this unset. */
    outputAssetIds?: ReadonlyArray<{ sourceAssetId: string; newAssetId: string }>;
  }): {
    copiedCount: number;
    skippedCount: number;
    operationId: string | null;
    assets: AssetSummary[];
    outputAssetIdsBySource: Array<{ sourceAssetId: string; newAssetId: string }>;
  };
  undoCopyAssets(input: {
    libraryId: string;
    operationId: string;
    conflictStrategy?: 'error' | 'keep-both' | 'replace' | 'skip';
  }): { undoneCount: number; skippedCount: number; assets: AssetSummary[] };
}

export interface AssetMoveCopyInternal {
  assetSummaryFromRow(row: CatalogAssetSummaryRow): AssetSummary;
  managedMoveSummaries(openLibrary: OpenLibrary, assetIds: string[]): AssetSummary[];
  applyManagedMoveOperation(openLibrary: OpenLibrary, operationId: string, manifest: ManagedMoveOperationManifest, progress?: FileBatchProgress): void;
  managedMoveConflict(openLibrary: OpenLibrary, operationId: string, backupName: string, relativePath: string, excludedAssetId: string, directoryCache?: ImportDestinationDirectoryCache): ManagedMoveConflict | null;
  availableMoveDestination(openLibrary: OpenLibrary, relativePath: string, planned: Set<string>, directoryCache?: ImportDestinationDirectoryCache, nextIndexByBase?: Map<string, number>): string;
  applyManagedCopyOperation(openLibrary: OpenLibrary, operationId: string, manifest: ManagedCopyOperationManifest): void;
}

export const assetMoveCopyDomain: AssetMoveCopyPublic & AssetMoveCopyInternal & ThisType<LibraryServiceHost> = {
  assetSummaryFromRow(this: LibraryServiceHost, 
    row: CatalogAssetSummaryRow,
  ): AssetSummary {
    return catalogAssetSummaryFromRow(row);
  },

  managedMoveSummaries(this: LibraryServiceHost, openLibrary: OpenLibrary, assetIds: string[]): AssetSummary[] {
    if (assetIds.length === 0) return [];
    type MoveSummaryRow = Parameters<LibraryServiceHost['assetSummaryFromRow']>[0];
    const rows = sqliteAllInChunks<string, MoveSummaryRow>({
      connection: openLibrary.connection,
      values: assetIds,
      buildSql: (placeholders) =>
        `SELECT a.asset_id, a.managed_folder_id, a.linked_folder_id, a.location_kind,
                a.relative_file_path, a.current_revision_id, a.availability,
                r.byte_size, r.modified_at,
                COALESCE(m.rating, 0) AS rating, COALESCE(m.favorite, 0) AS favorite,
                m.sprite_sheet,
                a.deleted_at, a.trashed_from_relative_path
           FROM assets a
           JOIN revisions r ON r.revision_id = a.current_revision_id
           LEFT JOIN asset_metadata m ON m.asset_id = a.asset_id
          WHERE a.asset_id IN (${placeholders})`,
    });
    const rowById = new Map(rows.map((row) => [row.asset_id, row]));
    const result: AssetSummary[] = [];
    for (const assetId of assetIds) {
      const row = rowById.get(assetId);
      if (!row) continue;
      result.push(
        this.assetSummaryFromRow({
          ...row,
          media_type: LibraryServiceState.toSummaryMediaType(
            LibraryServiceState.detectMediaType(row.relative_file_path),
          ),
        }),
      );
    }
    return result;
  },

  applyManagedMoveOperation(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    operationId: string,
    manifest: ManagedMoveOperationManifest,
    progress?: FileBatchProgress,
  ): void {
    const operationsRoot = this.assertSafeOperationsRoot(openLibrary.summary.libraryPath);
    const operationPath = path.join(operationsRoot, operationId);
    mkdirSync(path.join(operationPath, 'backup'), { recursive: true });
    this.assertSafeOperationPath(operationPath);
    const now = new Date().toISOString();
    openLibrary.connection.prepare(
      `INSERT INTO file_operations
         (operation_id, kind, status, manifest_json, error_code, created_at, updated_at)
       VALUES (?, ?, 'preparing', ?, NULL, ?, ?)`,
    ).run(operationId, manifest.kind, JSON.stringify(manifest), now, now);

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
      this.failAt('crash-move-before-filesystem');
      const applying = openLibrary.connection.prepare(
        "UPDATE file_operations SET status = 'applying', updated_at = ? WHERE operation_id = ? AND status = 'preparing'",
      ).run(new Date().toISOString(), operationId);
      if (applying.changes !== 1) throw new LibraryServiceError('LIBRARY_CORRUPT');

      for (const file of manifest.files) {
        renewJobLeaseIfDue(jobLease);
        if (!file.destinationConflict || file.destinationConflict.sourceExists === false) continue;
        const destinationPath = this.folderPath(openLibrary, file.destinationConflict.relativePath);
        const holdingPath = this.moveConflictHoldingPath(openLibrary, file.destinationConflict);
        mkdirSync(path.dirname(holdingPath), { recursive: true });
        this.renamePathWithWindowsRetry(destinationPath, holdingPath);
      }
      this.failAt('crash-move-after-conflict');

      const ensuredDirectories = new Set<string>();
      for (const file of manifest.files) {
        renewJobLeaseIfDue(jobLease);
        const sourcePath = this.folderPath(openLibrary, file.sourceRelativePath);
        const destinationPath = this.folderPath(openLibrary, file.destinationRelativePath);
        const destDir = path.dirname(destinationPath);
        if (!ensuredDirectories.has(destDir)) {
          mkdirSync(destDir, { recursive: true });
          ensuredDirectories.add(destDir);
        }
        this.renamePathWithWindowsRetry(sourcePath, destinationPath);
        progress?.advance();
      }
      for (const file of manifest.files) {
        renewJobLeaseIfDue(jobLease);
        if (!file.restoreConflict || file.restoreConflict.sourceExists === false) continue;
        const holdingPath = this.moveConflictHoldingPath(openLibrary, file.restoreConflict);
        const restorePath = this.folderPath(openLibrary, file.sourceRelativePath);
        const restoreDir = path.dirname(restorePath);
        if (!ensuredDirectories.has(restoreDir)) {
          mkdirSync(restoreDir, { recursive: true });
          ensuredDirectories.add(restoreDir);
        }
        renameSync(holdingPath, restorePath);
      }
      this.failAt('crash-move-after-filesystem');

      openLibrary.connection.transaction(() => {
        const searchPathUpdater = createSearchIndexPathUpdater(
          openLibrary.connection,
          (id) => this.syncAssetSearchContent(openLibrary.connection, id),
        );
        const trashConflictStmt = openLibrary.connection.prepare(
          `UPDATE assets SET relative_file_path = ?, managed_folder_id = NULL, path_identity = ?,
                  deleted_at = ?, trashed_from_relative_path = ?, trashed_from_folder_id = ?, updated_at = ?
            WHERE asset_id = ? AND deleted_at IS NULL`,
        );
        const moveAssetStmt = openLibrary.connection.prepare(
          `UPDATE assets SET relative_file_path = ?, managed_folder_id = ?, path_identity = ?, updated_at = ?
            WHERE asset_id = ? AND location_kind = 'managed' AND deleted_at IS NULL`,
        );
        const restoreConflictStmt = openLibrary.connection.prepare(
          `UPDATE assets SET relative_file_path = ?, managed_folder_id = ?, path_identity = ?,
                  deleted_at = NULL, trashed_from_relative_path = NULL,
                  trashed_from_folder_id = NULL, updated_at = ?
            WHERE asset_id = ? AND deleted_at IS NOT NULL`,
        );
        for (const file of manifest.files) {
          renewJobLeaseIfDue(jobLease);
          const conflict = file.destinationConflict;
          if (!conflict || conflict.kind !== 'managed' || !conflict.assetId || !conflict.trashFilename) continue;
          const trashRelativePath = `__trash__/${conflict.assetId}/${conflict.trashFilename}`;
          const changed = trashConflictStmt.run(
            trashRelativePath,
            portablePathIdentity(trashRelativePath),
            now,
            conflict.relativePath,
            conflict.managedFolderId,
            now,
            conflict.assetId,
          );
          if (changed.changes !== 1) throw new LibraryServiceError('ASSET_MOVE_CONFLICT', { reason: 'SOURCE_CHANGED' });
          searchPathUpdater.updatePathOnly(conflict.assetId, trashRelativePath);
        }
        for (const file of manifest.files) {
          renewJobLeaseIfDue(jobLease);
          const changed = moveAssetStmt.run(
            file.destinationRelativePath,
            file.destinationFolderId,
            portablePathIdentity(file.destinationRelativePath),
            now,
            file.assetId,
          );
          if (changed.changes !== 1) throw new LibraryServiceError('ASSET_MOVE_CONFLICT', { reason: 'SOURCE_CHANGED' });
          searchPathUpdater.updatePathOnly(file.assetId, file.destinationRelativePath);
        }
        for (const file of manifest.files) {
          renewJobLeaseIfDue(jobLease);
          const conflict = file.restoreConflict;
          if (!conflict || conflict.kind !== 'managed' || !conflict.assetId) continue;
          const changed = restoreConflictStmt.run(
            conflict.relativePath,
            conflict.managedFolderId,
            portablePathIdentity(conflict.relativePath),
            now,
            conflict.assetId,
          );
          if (changed.changes !== 1) throw new LibraryServiceError('ASSET_MOVE_CONFLICT', { reason: 'SOURCE_CHANGED' });
          searchPathUpdater.updatePathOnly(conflict.assetId, conflict.relativePath);
        }
        if (manifest.originalOperationId) {
          const consumed = openLibrary.connection.prepare(
            `UPDATE file_operations SET error_code = 'UNDONE', updated_at = ?
              WHERE operation_id = ? AND kind = 'managed-move' AND status = 'committed' AND error_code IS NULL`,
          ).run(now, manifest.originalOperationId);
          if (consumed.changes !== 1) throw new LibraryServiceError('ASSET_MOVE_CONFLICT', { reason: 'SOURCE_CHANGED' });
        }
        this.failAt('crash-move-before-db-commit');
        jobLease.assertCurrent();
        openLibrary.connection.prepare(
          "UPDATE file_operations SET status = 'committed', updated_at = ? WHERE operation_id = ?",
        ).run(new Date().toISOString(), operationId);
      })();
      this.failAt('crash-move-after-db-commit');

      if (manifest.kind === 'managed-move-undo') {
        this.removeOperation(operationPath);
        if (manifest.originalOperationId) this.removeOperation(path.join(operationsRoot, manifest.originalOperationId));
      }
    } catch (error) {
      if (error instanceof SimulatedCrashError) throw new LibraryServiceError('LIBRARY_NOT_WRITABLE', { cause: error });
      const row = openLibrary.connection.prepare(
        'SELECT status, manifest_json, error_code, operation_id FROM file_operations WHERE operation_id = ?',
      ).get(operationId) as OperationRow | undefined;
      if (row?.status === 'committed') {
        this.diagnose('asset.move.post-commit', error, { operationId, libraryId: openLibrary.summary.libraryId });
        return;
      }
      if (row) {
        assertRecoveryOwnership(jobLease);
        try {
          this.recoverManagedMoveOperation(openLibrary, row, manifest, operationPath);
        } catch (recoveryError) {
          openLibrary.connection.prepare(
            "UPDATE file_operations SET status = 'failed', error_code = 'MOVE_APPLY_FAILED', updated_at = ? WHERE operation_id = ?",
          ).run(new Date().toISOString(), operationId);
          this.diagnose('asset.move.rollback', recoveryError, { operationId, libraryId: openLibrary.summary.libraryId });
        }
      }
      throw serviceError(error, 'LIBRARY_NOT_WRITABLE');
    } finally {
      try {
        jobLease.release();
      } catch (releaseError) {
        this.diagnose('asset.move.lease-release', releaseError, {
          libraryId: openLibrary.summary.libraryId,
          operationId,
        });
      }
    }
  },

  managedMoveConflict(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    operationId: string,
    backupName: string,
    relativePath: string,
    excludedAssetId: string,
    directoryCache?: ImportDestinationDirectoryCache,
  ): ManagedMoveConflict | null {
    const identity = portablePathIdentity(relativePath);
    const active = openLibrary.connection.prepare(
      `SELECT asset_id, managed_folder_id, relative_file_path FROM assets
        WHERE path_identity = ? AND location_kind = 'managed' AND deleted_at IS NULL AND asset_id != ?`,
    ).get(identity, excludedAssetId) as {
      asset_id: string;
      managed_folder_id: string | null;
      relative_file_path: string;
    } | undefined;
    const disk = this.portableDiskDestination(openLibrary, relativePath, directoryCache);
    if (!active && !disk) return null;
    // Keep a metadata-only conflict when the DB row remains but its file has
    // disappeared. This lets keep-both/skip proceed and lets replace tombstone
    // the stale row without attempting an impossible filesystem rename.
    if (active && !disk) {
      return {
        assetId: active.asset_id,
        backupName,
        kind: 'managed',
        managedFolderId: active.managed_folder_id,
        operationId,
        relativePath,
        sourceExists: false,
        trashFilename: path.posix.basename(active.relative_file_path),
      };
    }
    if (disk && disk.size < 0) throw new LibraryServiceError('ASSET_MOVE_CONFLICT', { reason: 'UNSUPPORTED_FILE_ENTRY' });
    if (active) {
      return {
        assetId: active.asset_id,
        backupName,
        kind: 'managed',
        managedFolderId: active.managed_folder_id,
        operationId,
        relativePath: disk!.actualRelativePath,
        trashFilename: path.posix.basename(active.relative_file_path),
      };
    }
    return {
      assetId: null,
      backupName,
      kind: 'untracked',
      managedFolderId: null,
      operationId,
      relativePath: disk!.actualRelativePath,
      trashFilename: null,
    };
  },

  availableMoveDestination(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    relativePath: string,
    planned: Set<string>,
    directoryCache?: ImportDestinationDirectoryCache,
    nextIndexByBase?: Map<string, number>,
  ): string {
    const parent = path.posix.dirname(relativePath) === '.' ? '' : path.posix.dirname(relativePath);
    const filename = path.posix.basename(relativePath);
    const extension = path.posix.extname(filename);
    const base = extension ? filename.slice(0, -extension.length) : filename;
    const baseKey = portablePathIdentity(relativePath);
    const startIndex = nextIndexByBase?.get(baseKey) ?? 2;
    const checkConflictStmt = openLibrary.connection.prepare(
      "SELECT asset_id FROM assets WHERE path_identity = ? AND location_kind = 'managed' AND deleted_at IS NULL",
    );
    for (let index = startIndex; index < Number.MAX_SAFE_INTEGER; index += 1) {
      const name = `${base} (${index})${extension}`;
      const candidate = parent ? path.posix.join(parent, name) : name;
      const identity = portablePathIdentity(candidate);
      if (planned.has(identity)) continue;
      const dbConflict = checkConflictStmt.get(identity);
      if (
        !dbConflict
        && !this.portableDiskDestination(openLibrary, candidate, directoryCache, { snapshotFile: false })
      ) {
        nextIndexByBase?.set(baseKey, index + 1);
        return candidate;
      }
    }
    throw new LibraryServiceError('LIBRARY_NOT_WRITABLE');
  },

  /** Clipboard moves also accept linked sources; delete only verified, committed copies. */
    async moveAssetsIncludingLinked(this: LibraryServiceHost, input: Parameters<LibraryServiceHost['moveAssets']>[0]): Promise<ReturnType<LibraryServiceHost['moveAssets']>> {
    const progress = new FileBatchProgress(input.libraryId, 'move', input.assetIds.length, e => this.emitProgress(e));
    let success = false;
    try {
      const result = await run.call(this);
      success = true;
      return result;
    } finally {
      progress.finish(success);
    }

    async function run(this: LibraryServiceHost) {
      const openLibrary = this.requireOpenLibrary(input.libraryId);
      await this.drainActiveMediaJobsForAssets(openLibrary, input.assetIds);
      // Avoid building and sorting full media summaries just to route a managed move.
      const linked = sqliteAllInChunks<string, { asset_id: string }>({
        connection: openLibrary.connection,
        values: input.assetIds,
        buildSql: placeholders => `SELECT asset_id FROM assets
          WHERE asset_id IN (${placeholders}) AND location_kind = 'linked' AND deleted_at IS NULL LIMIT 1`,
      });
      if (linked.length === 0) return this.moveAssets(input, progress);
      const sources = this.listAssetSummariesByIds(openLibrary, input.assetIds);
      if (sources.length !== input.assetIds.length) throw new LibraryServiceError('ASSET_NOT_FOUND');
      let movedCount = 0;
      let skippedCount = 0;
      const assets: AssetSummary[] = [];
      // Managed sources below already publish their committed manifests.
      const target = input.targetFolderId ? this.linkedFolderRowForImport(openLibrary, input.targetFolderId) : null;
      const finishCounts = prepareMoveCounts(this, openLibrary, {
        assetIds: sources.filter(source => source.locationKind === 'linked').map(source => source.assetId),
        replaceIn: input.conflictStrategy === 'replace' ? target ?? {
          folder_id: null,
          relative_path: this.targetFolder(openLibrary, input.targetFolderId ?? undefined)?.relative_path ?? '',
        } : null,
      });
      const registeredIds: string[] = [];
      try {
        for (const source of sources) {
          if (source.locationKind === 'managed') {
            const moved = this.moveAssets({ ...input, assetIds: [source.assetId] });
            movedCount += moved.movedCount;
            skippedCount += moved.skippedCount;
            assets.push(...moved.assets);
            progress.advance();
            continue;
          }
          // Pasting a cut back into its own folder is a no-op.
          const parent = path.posix.dirname(source.relativeFilePath);
          if (target && target.folder_id === source.linkedFolderId && (target.relative_path || '.') === parent) {
            skippedCount += 1;
            progress.advance();
            continue;
          }
          const moved = await moveLinkedSource(this, openLibrary, source, input, target, registeredIds);
          if (moved) {
            movedCount += 1;
            assets.push(...moved);
          } else {
            skippedCount += 1;
          }
          progress.advance();
        }
      } finally {
        // A later failure must not hide an earlier committed copy.
        if (registeredIds.length > 0) {
          this.emitAssetsChanged(input.libraryId, registeredIds.length, 'client', true, undefined, finishCounts(registeredIds));
        }
      }
      return { movedCount, skippedCount, operationId: null, assets };
    }
  },

  copyAssetsIncludingLinked(this: LibraryServiceHost, input: Parameters<LibraryServiceHost['copyAssets']>[0]): ReturnType<LibraryServiceHost['copyAssets']> {
    const sources = this.listAssetSummariesByIds(this.requireOpenLibrary(input.libraryId), input.assetIds);
    if (!sources.some(asset => asset.locationKind === 'linked') || !sources.some(asset => asset.locationKind === 'managed')) return this.copyAssets(input);
    if (sources.length !== input.assetIds.length) throw new LibraryServiceError('ASSET_NOT_FOUND');
    const results = sources.map(asset => this.copyAssets({ ...input, assetIds: [asset.assetId] }));
    return {
      copiedCount: results.reduce((count, result) => count + result.copiedCount, 0),
      skippedCount: results.reduce((count, result) => count + result.skippedCount, 0),
      operationId: null,
      assets: results.flatMap(result => result.assets),
      outputAssetIdsBySource: results.flatMap(result => result.outputAssetIdsBySource),
    };
  },

  moveAssets(this: LibraryServiceHost, input: {
    libraryId: string;
    assetIds: string[];
    targetFolderId: string | null;
    conflictStrategy?: 'keep-both' | 'replace' | 'skip';
  }, progress?: FileBatchProgress): { movedCount: number; skippedCount: number; operationId: string | null; assets: AssetSummary[] } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    this.assertAssetsNotExplicitlyIgnored(openLibrary, input.assetIds);
    if (input.assetIds.length === 0 || new Set(input.assetIds).size !== input.assetIds.length) {
      throw new LibraryServiceError('INVALID_SELECTION');
    }
    // 目标是链接文件夹（链接根或其虚拟子目录）：把 managed 资产复制进链接
    // 外部目录并注册为链接资产，再永久删除已复制的 managed 源——对用户而言
    // 等价于「移动到链接文件夹」，链接资产与 managed 资产同为目标（Serpent-f6f779）。
    const linkedTarget = input.targetFolderId === null
      ? null
      : this.linkedFolderRowForImport(openLibrary, input.targetFolderId);
    if (linkedTarget) {
      const strategy = input.conflictStrategy ?? 'keep-both';
      // Delete expands covers to every physical frame. Plan the same members.
      const assetIds = this.catalogVisibilityPresence(openLibrary).sequenceFrames
        ? this.expandAssetIdsToSequenceMembers(openLibrary, input.assetIds) : input.assetIds;
      const managedSourceCount = sqliteAllInChunks<string, { count: number }>({
        connection: openLibrary.connection,
        values: assetIds,
        buildSql: (placeholders) =>
          `SELECT COUNT(*) AS count FROM assets
             WHERE asset_id IN (${placeholders})
               AND location_kind = 'managed' AND deleted_at IS NULL`,
      }).reduce((total, row) => total + row.count, 0);
      if (managedSourceCount !== assetIds.length) {
        // 链接资产移动到链接文件夹是另一场景，此处仅支持 managed → linked。
        throw new LibraryServiceError('INVALID_SELECTION');
      }
      const requested = new Set(input.assetIds);
      const finishCounts = prepareMoveCounts(this, openLibrary, {
        assetIds, replaceIn: strategy === 'replace' ? linkedTarget : null,
      });
      const copy = this.copyAssetsToLinkedFolder({
        libraryId: input.libraryId,
        folderId: linkedTarget.folder_id,
        ...(linkedTarget.relative_path
          ? { relativePath: linkedTarget.relative_path }
          : {}),
        assetIds,
        conflictStrategy: strategy,
        moving: true,
      }, progress ? id => { if (requested.has(id)) progress.advance(); } : undefined);
      // 只删除实际复制成功的源（skip 冲突的源保留在原位）。
      if (copy.copiedSourceAssetIds.length > 0) {
        try {
          this.deleteAssetsFromDisk({
            libraryId: input.libraryId,
            assetIds: copy.copiedSourceAssetIds,
          });
        } finally {
          this.emitAssetsChanged(input.libraryId, copy.copiedCount, 'client', true, undefined, finishCounts(copy.registeredIds));
        }
      }
      const movedCount = copy.copiedSourceAssetIds.filter(id => requested.has(id)).length;
      return {
        movedCount,
        skippedCount: input.assetIds.length - movedCount,
        operationId: null,
        assets: copy.assets,
      };
    }
    const targetFolder = input.targetFolderId === null ? undefined : this.targetFolder(openLibrary, input.targetFolderId);
    const rows = sqliteAllInChunks<string, {
      asset_id: string;
      relative_file_path: string;
      managed_folder_id: string | null;
      availability: 'available' | 'missing';
    }>({
      connection: openLibrary.connection,
      values: input.assetIds,
      buildSql: (placeholders) =>
        `SELECT asset_id, relative_file_path, managed_folder_id, availability FROM assets
          WHERE asset_id IN (${placeholders})
            AND location_kind = 'managed' AND deleted_at IS NULL`,
    });
    const byId = new Map(rows.map((row) => [row.asset_id, row]));
    for (const assetId of input.assetIds) {
      const row = byId.get(assetId);
      if (!row) throw new LibraryServiceError('ASSET_NOT_FOUND');
      if (row.availability !== 'available') throw new LibraryServiceError('ASSET_NOT_FOUND', { reason: 'SOURCE_NOT_FOUND' });
    }

    const operationId = randomUUID();
    const selectedIds = new Set(input.assetIds);
    const planned = new Set<string>();
    const directoryCache = new ImportDestinationDirectoryCache();
    const nextIndexByBase = new Map<string, number>();
    const strategy = input.conflictStrategy ?? 'keep-both';
    const files: ManagedMoveOperationManifest['files'] = [];
    let skippedCount = 0;
    const targetPrefix = targetFolder?.relative_path ?? '';

    for (const assetId of input.assetIds) {
      const row = byId.get(assetId)!;
      if (!realFileExists(this.folderPath(openLibrary, row.relative_file_path))) {
        throw new LibraryServiceError('ASSET_NOT_FOUND', { reason: 'SOURCE_NOT_FOUND' });
      }
      const filename = path.posix.basename(row.relative_file_path);
      let destinationRelativePath = targetPrefix ? path.posix.join(targetPrefix, filename) : filename;
      let identity = portablePathIdentity(destinationRelativePath);
      if (identity === portablePathIdentity(row.relative_file_path)) {
        skippedCount += 1;
        planned.add(identity);
        continue;
      }
      let conflict = this.managedMoveConflict(
        openLibrary,
        operationId,
        String(files.length),
        destinationRelativePath,
        assetId,
        directoryCache,
      );
      const selectedConflict = conflict?.assetId ? selectedIds.has(conflict.assetId) : false;
      const batchConflict = planned.has(identity) || selectedConflict;
      if (batchConflict || conflict) {
        if (strategy === 'skip') {
          skippedCount += 1;
          continue;
        }
        if (strategy === 'keep-both' || batchConflict) {
          destinationRelativePath = this.availableMoveDestination(
            openLibrary,
            destinationRelativePath,
            planned,
            directoryCache,
            nextIndexByBase,
          );
          identity = portablePathIdentity(destinationRelativePath);
          conflict = null;
        }
      }
      planned.add(identity);
      files.push({
        assetId,
        destinationConflict: strategy === 'replace' ? conflict : null,
        destinationFolderId: targetFolder?.folder_id ?? null,
        destinationRelativePath,
        restoreConflict: null,
        sourceFolderId: row.managed_folder_id,
        sourceRelativePath: row.relative_file_path,
      });
    }

    if (files.length === 0) return { movedCount: 0, skippedCount, operationId: null, assets: [] };
    const manifest: ManagedMoveOperationManifest = {
      files,
      kind: 'managed-move',
      originalOperationId: null,
      version: 4,
    };
    if (skippedCount) progress?.advance(skippedCount);
    const finishCounts = prepareMoveCounts(this, openLibrary, { files });
    this.applyManagedMoveOperation(openLibrary, operationId, manifest, progress);
    this.noteClientFilesystemMutation();
    this.emitAssetsChanged(input.libraryId, files.length, 'client', true, targetFolder ? {
      targetFolderId: targetFolder.folder_id,
      assetIds: files.map((file) => file.assetId),
    } : undefined, finishCounts());
    return { movedCount: files.length, skippedCount, operationId,
      assets: this.managedMoveSummaries(openLibrary, files.map((file) => file.assetId)) };
  },

  undoMoveAssets(this: LibraryServiceHost, input: {
    libraryId: string;
    operationId: string;
    conflictStrategy?: 'error' | 'keep-both' | 'replace' | 'skip';
  }): { undoneCount: number; skippedCount: number; assets: AssetSummary[] } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const operation = openLibrary.connection.prepare(
      `SELECT operation_id, status, manifest_json, error_code FROM file_operations
        WHERE operation_id = ? AND kind = 'managed-move'`,
    ).get(input.operationId) as OperationRow | undefined;
    if (!operation || operation.status !== 'committed' || operation.error_code !== null) {
      throw new LibraryServiceError('ASSET_MOVE_CONFLICT', { reason: 'SOURCE_CHANGED' });
    }
    const original = this.parseOperationManifest(operation.manifest_json);
    if (original.version !== 4 || original.kind !== 'managed-move') throw new LibraryServiceError('LIBRARY_CORRUPT');
    const undoOperationId = randomUUID();
    const strategy = input.conflictStrategy ?? 'error';
    const planned = new Set<string>();
    const directoryCache = new ImportDestinationDirectoryCache();
    const nextIndexByBase = new Map<string, number>();
    const files: ManagedMoveOperationManifest['files'] = [];
    let skippedCount = 0;
    const selectCurrentStmt = openLibrary.connection.prepare(
      `SELECT relative_file_path, managed_folder_id, availability FROM assets
        WHERE asset_id = ? AND location_kind = 'managed' AND deleted_at IS NULL`,
    );

    for (const originalFile of original.files) {
      const current = selectCurrentStmt.get(originalFile.assetId) as {
        relative_file_path: string;
        managed_folder_id: string | null;
        availability: 'available' | 'missing';
      } | undefined;
      if (!current || current.availability !== 'available' ||
        portablePathIdentity(current.relative_file_path) !== portablePathIdentity(originalFile.destinationRelativePath) ||
        !realFileExists(this.folderPath(openLibrary, current.relative_file_path))) {
        throw new LibraryServiceError('ASSET_MOVE_CONFLICT', { reason: 'SOURCE_CHANGED' });
      }
      if (originalFile.destinationConflict && originalFile.destinationConflict.sourceExists !== false &&
        !realFileExists(this.moveConflictHoldingPath(openLibrary, originalFile.destinationConflict))) {
        throw new LibraryServiceError('ASSET_MOVE_CONFLICT', { reason: 'SOURCE_CHANGED' });
      }

      let destinationRelativePath = originalFile.sourceRelativePath;
      let identity = portablePathIdentity(destinationRelativePath);
      let conflict = this.managedMoveConflict(
        openLibrary,
        undoOperationId,
        String(files.length),
        destinationRelativePath,
        originalFile.assetId,
        directoryCache,
      );
      const hasConflict = planned.has(identity) || conflict !== null;
      if (hasConflict && strategy === 'error') throw new LibraryServiceError('ASSET_MOVE_CONFLICT');
      if (hasConflict && strategy === 'skip') {
        skippedCount += 1;
        continue;
      }
      if (hasConflict && strategy === 'keep-both') {
        destinationRelativePath = this.availableMoveDestination(
          openLibrary,
          destinationRelativePath,
          planned,
          directoryCache,
          nextIndexByBase,
        );
        identity = portablePathIdentity(destinationRelativePath);
        conflict = null;
      }
      planned.add(identity);
      files.push({
        assetId: originalFile.assetId,
        destinationConflict: strategy === 'replace' ? conflict : null,
        destinationFolderId: originalFile.sourceFolderId,
        destinationRelativePath,
        restoreConflict: originalFile.destinationConflict,
        sourceFolderId: current.managed_folder_id,
        sourceRelativePath: originalFile.destinationRelativePath,
      });
    }

    const manifest: ManagedMoveOperationManifest = {
      files,
      kind: 'managed-move-undo',
      originalOperationId: input.operationId,
      version: 4,
    };
    const finishCounts = prepareMoveCounts(this, openLibrary, { files });
    this.applyManagedMoveOperation(openLibrary, undoOperationId, manifest);
    this.noteClientFilesystemMutation();
    this.emitAssetsChanged(input.libraryId, files.length, 'client', true, undefined, finishCounts());
    return { undoneCount: files.length, skippedCount,
      assets: this.managedMoveSummaries(openLibrary, files.map((file) => file.assetId)) };
  },

  /**
   * Duplicate managed assets into a target folder (Option/Alt drag copy).
   * Creates new asset identities; clones human metadata + tags; does not clone
   * AI content, collections, or thumbnail binaries (regenerated via jobs).
   */
    copyAssets(this: LibraryServiceHost, input: {
    libraryId: string;
    assetIds: string[];
    targetFolderId: string | null;
    conflictStrategy?: 'keep-both' | 'replace' | 'skip';
    /** Internal history replay mapping; ordinary callers leave this unset. */
    outputAssetIds?: ReadonlyArray<{ sourceAssetId: string; newAssetId: string }>;
  }): {
    copiedCount: number;
    skippedCount: number;
    operationId: string | null;
    assets: AssetSummary[];
    outputAssetIdsBySource: Array<{ sourceAssetId: string; newAssetId: string }>;
  } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    this.assertAssetsNotExplicitlyIgnored(openLibrary, input.assetIds);
    if (input.assetIds.length === 0 || new Set(input.assetIds).size !== input.assetIds.length) {
      throw new LibraryServiceError('INVALID_SELECTION');
    }
    // 目标是链接文件夹（链接根或其虚拟子目录）：与 moveAssets 的链接分支对称，
    // 复制进链接外部目录并注册为链接资产（copyAssetsToLinkedFolder 支持 managed
    // 与 linked 源，Serpent-f6f779）。此分支需先于 linked 源分支判定，否则
    // 链接目标会落到 copyLinkedAssetsToManagedFolder 上。
    const copyLinkedTarget = input.targetFolderId === null
      ? null
      : this.linkedFolderRowForImport(openLibrary, input.targetFolderId);
    if (copyLinkedTarget) {
      const copied = this.copyAssetsToLinkedFolder({
        libraryId: input.libraryId,
        folderId: copyLinkedTarget.folder_id,
        ...(copyLinkedTarget.relative_path
          ? { relativePath: copyLinkedTarget.relative_path }
          : {}),
        assetIds: input.assetIds,
        conflictStrategy: input.conflictStrategy ?? 'keep-both',
      });
      return {
        copiedCount: copied.copiedCount,
        skippedCount: copied.skippedCount,
        operationId: null,
        assets: copied.assets,
        outputAssetIdsBySource: [],
      };
    }
    const locationRows = sqliteAllInChunks<string, { asset_id: string; location_kind: 'managed' | 'linked' }>({
      connection: openLibrary.connection,
      values: input.assetIds,
      buildSql: (placeholders) =>
        `SELECT asset_id, location_kind
           FROM assets
          WHERE asset_id IN (${placeholders})
            AND deleted_at IS NULL`,
    });
    if (locationRows.some((row) => row.location_kind === 'linked')) {
      if (
        locationRows.length !== input.assetIds.length ||
        locationRows.some((row) => row.location_kind !== 'linked')
      ) {
        throw new LibraryServiceError('INVALID_SELECTION');
      }
      const linkedCopy = this.copyLinkedAssetsToManagedFolder({
        libraryId: input.libraryId,
        assetIds: input.assetIds,
        targetFolderId: input.targetFolderId,
      });
      return {
        ...linkedCopy,
        operationId: null,
        outputAssetIdsBySource: [],
      };
    }
    const targetFolder = input.targetFolderId === null
      ? undefined
      : this.targetFolder(openLibrary, input.targetFolderId);
    const rows = sqliteAllInChunks<string, {
      asset_id: string;
      relative_file_path: string;
      managed_folder_id: string | null;
      availability: 'available' | 'missing';
    }>({
      connection: openLibrary.connection,
      values: input.assetIds,
      buildSql: (placeholders) =>
        `SELECT asset_id, relative_file_path, managed_folder_id, availability FROM assets
          WHERE asset_id IN (${placeholders})
            AND location_kind = 'managed' AND deleted_at IS NULL`,
    });
    const byId = new Map(rows.map((row) => [row.asset_id, row]));
    for (const assetId of input.assetIds) {
      const row = byId.get(assetId);
      if (!row) throw new LibraryServiceError('ASSET_NOT_FOUND');
      if (row.availability !== 'available') {
        throw new LibraryServiceError('ASSET_NOT_FOUND', { reason: 'SOURCE_NOT_FOUND' });
      }
    }

    const operationId = randomUUID();
    const selectedIds = new Set(input.assetIds);
    const outputAssetIds = new Map<string, string>();
    for (const mapping of input.outputAssetIds ?? []) {
      if (
        !UUID.test(mapping.sourceAssetId)
        || !UUID.test(mapping.newAssetId)
        || !selectedIds.has(mapping.sourceAssetId)
        || outputAssetIds.has(mapping.sourceAssetId)
        || [...outputAssetIds.values()].includes(mapping.newAssetId)
      ) {
        throw new LibraryServiceError('LIBRARY_CORRUPT');
      }
      outputAssetIds.set(mapping.sourceAssetId, mapping.newAssetId);
    }
    if (outputAssetIds.size > 0) {
      const outputIds = [...outputAssetIds.values()];
      const existingOutputIds = withSqliteInPredicate(
        openLibrary.connection,
        'asset_id',
        outputIds,
        (sql, params) =>
          openLibrary.connection
            .prepare(
              `SELECT asset_id FROM assets
                 WHERE ${sql}`,
            )
            .all(...params) as Array<{ asset_id: string }>,
      );
      if (existingOutputIds.length > 0) {
        throw new LibraryServiceError('ASSET_MOVE_CONFLICT', { reason: 'SOURCE_CHANGED' });
      }
    }
    const planned = new Set<string>();
    const strategy = input.conflictStrategy ?? 'keep-both';
    const files: ManagedCopyOperationManifest['files'] = [];
    let skippedCount = 0;
    const targetPrefix = targetFolder?.relative_path ?? '';

    for (const assetId of input.assetIds) {
      const row = byId.get(assetId)!;
      if (!realFileExists(this.folderPath(openLibrary, row.relative_file_path))) {
        throw new LibraryServiceError('ASSET_NOT_FOUND', { reason: 'SOURCE_NOT_FOUND' });
      }
      const filename = path.posix.basename(row.relative_file_path);
      let destinationRelativePath = targetPrefix
        ? path.posix.join(targetPrefix, filename)
        : filename;
      let identity = portablePathIdentity(destinationRelativePath);
      // Same-folder / same-path always needs a keep-both style rename.
      const sameAsSource = identity === portablePathIdentity(row.relative_file_path);
      let conflict = sameAsSource
        ? null
        : this.managedMoveConflict(
            openLibrary,
            operationId,
            String(files.length),
            destinationRelativePath,
            assetId,
          );
      const selectedConflict = conflict?.assetId ? selectedIds.has(conflict.assetId) : false;
      const batchConflict = planned.has(identity) || selectedConflict || sameAsSource;
      if (batchConflict || conflict) {
        if (strategy === 'skip' && !sameAsSource) {
          skippedCount += 1;
          continue;
        }
        if (strategy === 'keep-both' || batchConflict || sameAsSource) {
          destinationRelativePath = this.availableMoveDestination(
            openLibrary,
            destinationRelativePath,
            planned,
          );
          identity = portablePathIdentity(destinationRelativePath);
          conflict = null;
        }
      }
      planned.add(identity);
      files.push({
        sourceAssetId: assetId,
        newAssetId: outputAssetIds.get(assetId) ?? randomUUID(),
        destinationConflict: strategy === 'replace' && !sameAsSource ? conflict : null,
        destinationFolderId: targetFolder?.folder_id ?? null,
        destinationRelativePath,
        sourceRelativePath: row.relative_file_path,
      });
    }

    if (files.length === 0) {
      return { copiedCount: 0, skippedCount, operationId: null, assets: [], outputAssetIdsBySource: [] };
    }
    const manifest: ManagedCopyOperationManifest = {
      files,
      kind: 'managed-copy',
      originalOperationId: null,
      version: 5,
    };
    this.applyManagedCopyOperation(openLibrary, operationId, manifest);
    if (targetFolder) {
      this.emitAssetsChanged(input.libraryId, files.length, 'client', true, {
        targetFolderId: targetFolder.folder_id,
        assetIds: files.map((file) => file.newAssetId),
      });
    }
    this.noteClientFilesystemMutation();
    return {
      copiedCount: files.length,
      skippedCount,
      operationId,
      assets: this.managedMoveSummaries(
        openLibrary,
        files.map((file) => file.newAssetId),
      ),
      outputAssetIdsBySource: files.map((file) => ({
        sourceAssetId: file.sourceAssetId,
        newAssetId: file.newAssetId,
      })),
    };
  },

  undoCopyAssets(this: LibraryServiceHost, input: {
    libraryId: string;
    operationId: string;
    conflictStrategy?: 'error' | 'keep-both' | 'replace' | 'skip';
  }): { undoneCount: number; skippedCount: number; assets: AssetSummary[] } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const operation = openLibrary.connection.prepare(
      `SELECT operation_id, status, manifest_json, error_code FROM file_operations
        WHERE operation_id = ? AND kind = 'managed-copy'`,
    ).get(input.operationId) as OperationRow | undefined;
    if (!operation || operation.status !== 'committed' || operation.error_code !== null) {
      throw new LibraryServiceError('ASSET_MOVE_CONFLICT', { reason: 'SOURCE_CHANGED' });
    }
    const original = this.parseOperationManifest(operation.manifest_json);
    if (original.version !== 5 || original.kind !== 'managed-copy') {
      throw new LibraryServiceError('LIBRARY_CORRUPT');
    }
    const strategy = input.conflictStrategy ?? 'error';
    const toDelete: string[] = [];
    let skippedCount = 0;

    for (const file of original.files) {
      const current = openLibrary.connection.prepare(
        `SELECT relative_file_path, availability FROM assets
          WHERE asset_id = ? AND location_kind = 'managed' AND deleted_at IS NULL`,
      ).get(file.newAssetId) as {
        relative_file_path: string;
        availability: 'available' | 'missing';
      } | undefined;
      const pathMatches = current
        && portablePathIdentity(current.relative_file_path)
          === portablePathIdentity(file.destinationRelativePath);
      if (!current || current.availability !== 'available' || !pathMatches) {
        if (strategy === 'skip') {
          skippedCount += 1;
          continue;
        }
        throw new LibraryServiceError('ASSET_MOVE_CONFLICT', { reason: 'SOURCE_CHANGED' });
      }
      if (!realFileExists(this.folderPath(openLibrary, current.relative_file_path))) {
        if (strategy === 'skip') {
          skippedCount += 1;
          continue;
        }
        throw new LibraryServiceError('ASSET_MOVE_CONFLICT', { reason: 'SOURCE_CHANGED' });
      }
      toDelete.push(file.newAssetId);
    }

    if (toDelete.length === 0) {
      return { undoneCount: 0, skippedCount, assets: [] };
    }

    const summaries = this.managedMoveSummaries(openLibrary, toDelete);
    this.deleteActiveManagedAssetsFromDisk(openLibrary, toDelete);
    const now = new Date().toISOString();
    const consumed = openLibrary.connection.prepare(
      `UPDATE file_operations SET error_code = 'UNDONE', updated_at = ?
        WHERE operation_id = ? AND kind = 'managed-copy' AND status = 'committed' AND error_code IS NULL`,
    ).run(now, input.operationId);
    if (consumed.changes !== 1) {
      throw new LibraryServiceError('ASSET_MOVE_CONFLICT', { reason: 'SOURCE_CHANGED' });
    }
    const operationsRoot = this.assertSafeOperationsRoot(openLibrary.summary.libraryPath);
    this.removeOperation(path.join(operationsRoot, input.operationId));
    return { undoneCount: toDelete.length, skippedCount, assets: summaries };
  },

  applyManagedCopyOperation(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    operationId: string,
    manifest: ManagedCopyOperationManifest,
  ): void {
    const operationsRoot = this.assertSafeOperationsRoot(openLibrary.summary.libraryPath);
    const operationPath = path.join(operationsRoot, operationId);
    mkdirSync(path.join(operationPath, 'backup'), { recursive: true });
    this.assertSafeOperationPath(operationPath);
    const now = new Date().toISOString();
    openLibrary.connection.prepare(
      `INSERT INTO file_operations
         (operation_id, kind, status, manifest_json, error_code, created_at, updated_at)
       VALUES (?, ?, 'preparing', ?, NULL, ?, ?)`,
    ).run(operationId, manifest.kind, JSON.stringify(manifest), now, now);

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
      this.failAt('crash-copy-before-filesystem');
      const applying = openLibrary.connection.prepare(
        "UPDATE file_operations SET status = 'applying', updated_at = ? WHERE operation_id = ? AND status = 'preparing'",
      ).run(new Date().toISOString(), operationId);
      if (applying.changes !== 1) throw new LibraryServiceError('LIBRARY_CORRUPT');

      for (const file of manifest.files) {
        renewJobLeaseIfDue(jobLease);
        if (!file.destinationConflict || file.destinationConflict.sourceExists === false) continue;
        const destinationPath = this.folderPath(openLibrary, file.destinationConflict.relativePath);
        const holdingPath = this.moveConflictHoldingPath(openLibrary, file.destinationConflict);
        mkdirSync(path.dirname(holdingPath), { recursive: true });
        this.renamePathWithWindowsRetry(destinationPath, holdingPath);
      }
      this.failAt('crash-copy-after-conflict');

      const ensuredDirectories = new Set<string>();
      for (const file of manifest.files) {
        renewJobLeaseIfDue(jobLease);
        const sourcePath = this.folderPath(openLibrary, file.sourceRelativePath);
        const destinationPath = this.folderPath(openLibrary, file.destinationRelativePath);
        const directory = path.dirname(destinationPath);
        if (!ensuredDirectories.has(directory)) {
          mkdirSync(directory, { recursive: true });
          ensuredDirectories.add(directory);
        }
        copyFileSync(sourcePath, destinationPath, constants.COPYFILE_EXCL);
      }
      this.failAt('crash-copy-after-filesystem');

      openLibrary.connection.transaction(() => {
        for (const file of manifest.files) {
          renewJobLeaseIfDue(jobLease);
          const conflict = file.destinationConflict;
          if (!conflict || conflict.kind !== 'managed' || !conflict.assetId || !conflict.trashFilename) {
            continue;
          }
          const trashRelativePath = `__trash__/${conflict.assetId}/${conflict.trashFilename}`;
          const changed = openLibrary.connection.prepare(
            `UPDATE assets SET relative_file_path = ?, managed_folder_id = NULL, path_identity = ?,
                    deleted_at = ?, trashed_from_relative_path = ?, trashed_from_folder_id = ?, updated_at = ?
              WHERE asset_id = ? AND deleted_at IS NULL`,
          ).run(
            trashRelativePath,
            portablePathIdentity(trashRelativePath),
            now,
            conflict.relativePath,
            conflict.managedFolderId,
            now,
            conflict.assetId,
          );
          if (changed.changes !== 1) {
            throw new LibraryServiceError('ASSET_MOVE_CONFLICT', { reason: 'SOURCE_CHANGED' });
          }
          this.syncAssetSearchContent(openLibrary.connection, conflict.assetId);
        }

        for (const file of manifest.files) {
          renewJobLeaseIfDue(jobLease);
          const destinationPath = this.folderPath(openLibrary, file.destinationRelativePath);
          const fileStat = lstatSync(destinationPath, { bigint: true });
          const fileByteSize = Number(fileStat.size);
          if (!Number.isSafeInteger(fileByteSize)) {
            throw new LibraryServiceError('LIBRARY_NOT_WRITABLE', {
              reason: 'UNSUPPORTED_FILE_ENTRY',
            });
          }
          const fileModifiedAt = new Date(Number(fileStat.mtimeMs)).toISOString();
          const revisionId = randomUUID();
          const pathIdentity = portablePathIdentity(file.destinationRelativePath);
          openLibrary.connection.prepare(
            `INSERT INTO assets
               (asset_id, location_kind, managed_folder_id, relative_file_path,
                path_identity, current_revision_id, availability, created_at, updated_at)
             VALUES (?, 'managed', ?, ?, ?, NULL, 'available', ?, ?)`,
          ).run(
            file.newAssetId,
            file.destinationFolderId,
            file.destinationRelativePath,
            pathIdentity,
            now,
            now,
          );
          openLibrary.connection.prepare(
            `INSERT INTO revisions
               (revision_id, asset_id, parent_revision_id, byte_size, modified_at,
                original_filename, origin, accepted_at)
             VALUES (?, ?, NULL, ?, ?, ?, 'import', ?)`,
          ).run(
            revisionId,
            file.newAssetId,
            fileByteSize,
            fileModifiedAt,
            path.posix.basename(file.destinationRelativePath),
            now,
          );
          openLibrary.connection.prepare(
            `UPDATE assets SET current_revision_id = ?, updated_at = ? WHERE asset_id = ?`,
          ).run(revisionId, now, file.newAssetId);

          const metadata = openLibrary.connection.prepare(
            `SELECT description, rating, favorite, palette, source_page_url, author
               FROM asset_metadata WHERE asset_id = ?`,
          ).get(file.sourceAssetId) as {
            description: string | null;
            rating: number;
            favorite: number;
            palette: string | null;
            source_page_url: string | null;
            author: string | null;
          } | undefined;
          if (metadata) {
            openLibrary.connection.prepare(
              `INSERT INTO asset_metadata
                 (asset_id, description, rating, favorite, palette,
                  source_page_url, author, entity_version, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`,
            ).run(
              file.newAssetId,
              metadata.description,
              metadata.rating,
              metadata.favorite,
              metadata.palette,
              metadata.source_page_url,
              metadata.author,
              now,
            );
          }

          const tags = openLibrary.connection.prepare(
            'SELECT tag_id FROM human_asset_tags WHERE asset_id = ?',
          ).all(file.sourceAssetId) as Array<{ tag_id: string }>;
          const insertTag = openLibrary.connection.prepare(
            'INSERT OR IGNORE INTO human_asset_tags (asset_id, tag_id) VALUES (?, ?)',
          );
          for (const tag of tags) {
            renewJobLeaseIfDue(jobLease);
            insertTag.run(file.newAssetId, tag.tag_id);
          }

          this.syncAssetSearchContent(openLibrary.connection, file.newAssetId);
        }

        this.failAt('crash-copy-before-db-commit');
        jobLease.assertCurrent();
        openLibrary.connection.prepare(
          "UPDATE file_operations SET status = 'committed', updated_at = ? WHERE operation_id = ?",
        ).run(new Date().toISOString(), operationId);
      })();
      this.failAt('crash-copy-after-db-commit');
    } catch (error) {
      if (error instanceof SimulatedCrashError) {
        throw new LibraryServiceError('LIBRARY_NOT_WRITABLE', { cause: error });
      }
      const row = openLibrary.connection.prepare(
        'SELECT status, manifest_json, error_code, operation_id FROM file_operations WHERE operation_id = ?',
      ).get(operationId) as OperationRow | undefined;
      if (row?.status === 'committed') {
        this.diagnose('asset.copy.post-commit', error, {
          operationId,
          libraryId: openLibrary.summary.libraryId,
        });
        return;
      }
      if (row) {
        assertRecoveryOwnership(jobLease);
        try {
          this.recoverManagedCopyOperation(openLibrary, row, manifest, operationPath);
        } catch (recoveryError) {
          openLibrary.connection.prepare(
            "UPDATE file_operations SET status = 'failed', error_code = 'COPY_APPLY_FAILED', updated_at = ? WHERE operation_id = ?",
          ).run(new Date().toISOString(), operationId);
          this.diagnose('asset.copy.rollback', recoveryError, {
            operationId,
            libraryId: openLibrary.summary.libraryId,
          });
        }
      }
      throw serviceError(error, 'LIBRARY_NOT_WRITABLE');
    } finally {
      try {
        jobLease.release();
      } catch (releaseError) {
        this.diagnose('asset.copy.lease-release', releaseError, {
          libraryId: openLibrary.summary.libraryId,
          operationId,
        });
      }
    }
  },
};
