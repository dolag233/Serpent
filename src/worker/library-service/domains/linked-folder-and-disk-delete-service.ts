import { LibraryServiceError, type ManagedFolderRow, type OpenLibrary, serviceError, type TransferCancelState } from '../infra/domain-models-and-errors';
import { randomUUID } from 'node:crypto';
import { createProgressThrottle, isMissingPathError, realDirectoryExists, removePathWithRetry, transferCheckpoint } from '../infra/process-and-fs-runtime';
import { isPortablePathEqualOrDescendant, normalizeFolderName, normalizeRelativeAssetPath, portablePathIdentity, portablePathSegmentIdentity } from '../../library-rules';
import path from 'node:path';
import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { encodeLinkedVirtualFolderId, parentLinkedRelativePath, parseLinkedVirtualFolderId } from '../../../shared/linked-folder-tree';
import { renamePathWithRetry } from '../../windows-fs-retry';
import { hasTable } from '../../lenient-columns';
import { sqliteAllInChunks, withSqliteInPredicate } from '../../sqlite-in';
import { type PublicErrorReason, publicReasonFromError } from '../../../shared/protocol/errors';
import { deleteAssetsCascadeBatch } from '../../mutation-fastpath';
import { type EntityAppearance, type EntityAppearanceTarget, parseWritableAppearance } from '../../../shared/entity-appearance';
import type { LinkedFolderDirectoryMutation, ManagedFolderSummary } from '../../../shared/asset-types';
import type { LibraryServiceHost } from '../service-host';

export interface LinkedFolderDeletePublic {
  removeLinkedFolder(input: {
      libraryId: string;
      folderId: string;
    }, options?: { progress?: 'emit' | 'silent' }): Promise<{ removedAssetCount: number }>;
  deleteLinkedFolderSubtree(input: {
    libraryId: string;
    linkedFolderId: string;
    relativePath: string;
    deleteFromDisk: boolean;
  }): Promise<{ deletedAssetCount: number; failedCount: number }>;
  createLinkedFolderDirectory(input: {
    libraryId: string;
    linkedFolderId: string;
    relativePath: string;
    name: string;
  }): LinkedFolderDirectoryMutation;
  renameLinkedFolderDirectory(input: {
    libraryId: string;
    linkedFolderId: string;
    relativePath: string;
    newName: string;
  }): LinkedFolderDirectoryMutation;
  deleteAssetsFromDiskAsync(input: {
    libraryId: string;
    assetIds: string[];
  }): Promise<{
    deletedCount: number;
    failedCount: number;
    failures: Array<{ assetId: string; reason: PublicErrorReason }>;
  }>;
  listManagedFolders(libraryId: string, showIgnored?: boolean): ManagedFolderSummary[];
  setEntityAppearance(input: {
    libraryId: string;
    target: EntityAppearanceTarget;
    appearance: {
      glyphKind: 'emoji' | 'icon' | null;
      glyphValue: string | null;
      colorId: string | null;
    } | null;
  }): { target: EntityAppearanceTarget; appearance: EntityAppearance | null };
}

export interface LinkedFolderDeleteInternal {
  resolveLinkedDirectoryMutationTarget(openLibrary: OpenLibrary, linkedFolderId: string, relativePath: string): {
    linkedFolderId: string;
    relativePath: string;
    absoluteRootPath: string;
    absolutePath: string;
    status: 'available' | 'offline';
  };
  linkedDirectoryMutationSummary(input: {
      linkedFolderId: string;
      relativePath: string;
      name: string;
      status: 'available' | 'offline';
    }): LinkedFolderDirectoryMutation;
  assertLinkedDirectorySiblingAvailable(parentPath: string, name: string, sourceName?: string): string;
  collectManagedFolderSubtree(openLibrary: OpenLibrary, folderId: string): {
    folder: ManagedFolderRow;
    descendantFolders: ManagedFolderRow[];
    assetIds: string[];
  };
  removeManagedFolderRowsAndDirectory(openLibrary: OpenLibrary, folder: ManagedFolderRow, descendantFolders: ManagedFolderRow[]): number;
  removeManagedFolderRowsAndDirectoryAsync(openLibrary: OpenLibrary, folder: ManagedFolderRow, descendantFolders: ManagedFolderRow[]): Promise<number>;
  deleteActiveManagedAssetsFromDisk(openLibrary: OpenLibrary, assetIds: string[], onFileDeleted?: (processed: number, total: number) => void): number;
  promoteBrowseCachesAfterPureRemoval(openLibrary: OpenLibrary, previousBrowseSequence: number, removedAssetIds: readonly string[]): void;
  finalizeDiskDeletedAssetRows(openLibrary: OpenLibrary, libraryId: string, assetIds: string[]): void;
  deleteActiveManagedAssetsFromDiskAsync(openLibrary: OpenLibrary, libraryId: string, assetIds: string[], options?: {
      onFileDeleted?: (processed: number, total: number) => void;
      cancelState?: TransferCancelState;
    }): Promise<number>;
  deleteLinkedAssetsInBatches(input: {
    libraryId: string;
    assetIds: string[];
  }): Promise<{
    deletedCount: number;
    failedCount: number;
    failures: Array<{ assetId: string; reason: PublicErrorReason }>;
  }>;
  deleteActiveManagedAssetsFromDiskWithProgress(libraryId: string, openLibrary: OpenLibrary, assetIds: string[]): Promise<number>;
}

export const linkedFolderDeleteDomain: LinkedFolderDeletePublic & LinkedFolderDeleteInternal & ThisType<LibraryServiceHost> = {
  /**
   * Clarification #7（2026-09-15 修订）：移除链接文件夹 = 只删除链接记录，源文件从不改动。
   * 链接子树删完后需要清掉链接记录时，由调用方传 `progress: 'silent'`，避免在同一个操作里
   * 再发一条空进度流（否则界面会看到一条 0/0 的终态进度）。
   */
    async removeLinkedFolder(this: LibraryServiceHost, 
    input: {
      libraryId: string;
      folderId: string;
    },
    options: { progress?: 'emit' | 'silent' } = {},
  ): Promise<{ removedAssetCount: number }> {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    this.cancelReconciliationForClientMutation(input.libraryId);
    const linked = openLibrary.connection
      .prepare(
        'SELECT folder_id FROM linked_folders WHERE folder_id = ? AND library_id = ?',
      )
      .get(input.folderId, input.libraryId) as { folder_id: string } | undefined;
    if (!linked) throw new LibraryServiceError('FOLDER_NOT_FOUND');

    const assetRows = openLibrary.connection
      .prepare(
        `SELECT asset_id FROM assets
          WHERE linked_folder_id = ? AND location_kind = 'linked' AND deleted_at IS NULL`,
      )
      .all(input.folderId) as Array<{ asset_id: string }>;

    // 2026-09-15：索引行的删除分批进行，批间让出事件循环。旧实现在单个事务里逐行
    // DELETE——1.5 万条记录会长时间独占 mutation 车道，且界面没有任何进度反馈。
    const operationId = randomUUID();
    const totalFiles = assetRows.length;
    const removeThrottle = createProgressThrottle();
    const silent = options.progress === 'silent';
    let processed = 0;
    const emitRun = (force = false): void => {
      if (silent) return;
      if (!removeThrottle.shouldEmit(force || processed === totalFiles)) return;
      this.emitDeleteProgress({
        operationId,
        libraryId: input.libraryId,
        kind: 'linked-remove',
        phase: 'run',
        filesProcessed: processed,
        totalFiles,
      });
    };
    if (!silent) {
      this.emitDeleteProgress({
        operationId,
        libraryId: input.libraryId,
        kind: 'linked-remove',
        phase: 'run',
        filesProcessed: 0,
        totalFiles,
      });
    }

    const cancelledAiJobIds = this.cancelAiJobsForAssetsInDb(
      openLibrary,
      assetRows.map((row) => row.asset_id),
      'ASSET_NOT_FOUND',
    );
    const REMOVE_CHUNK_SIZE = 500;
    const removeAsset = openLibrary.connection.prepare(
      'DELETE FROM assets WHERE asset_id = ?',
    );
    for (let offset = 0; offset < assetRows.length; offset += REMOVE_CHUNK_SIZE) {
      const chunk = assetRows.slice(offset, offset + REMOVE_CHUNK_SIZE);
      openLibrary.connection.transaction(() => {
        for (const row of chunk) removeAsset.run(row.asset_id);
      })();
      processed += chunk.length;
      emitRun();
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    if (cancelledAiJobIds.length > 0) {
      this.options.onAiJobsCancelled?.(input.libraryId, cancelledAiJobIds);
    }

    openLibrary.connection.transaction(() => {
      openLibrary.connection
        .prepare('DELETE FROM explicit_ignored_paths WHERE linked_folder_id = ?')
        .run(input.folderId);
      const removed = openLibrary.connection
        .prepare('DELETE FROM linked_folders WHERE folder_id = ?')
        .run(input.folderId);
      if (removed.changes !== 1) {
        throw new LibraryServiceError('FOLDER_NOT_FOUND');
      }
    })();

    this.linkedDirectoryIndex(openLibrary).forget(input.folderId);
    this.linkedAssetPaths.get(openLibrary)?.delete(`${input.folderId}:true`);
    this.linkedAssetPaths.get(openLibrary)?.delete(`${input.folderId}:false`);
    this.stopLinkedWatcher(input.libraryId, input.folderId);
    if (!silent) {
      this.emitDeleteProgress({
        operationId,
        libraryId: input.libraryId,
        kind: 'linked-remove',
        phase: 'complete',
        filesProcessed: totalFiles,
        totalFiles,
      });
    }
    return { removedAssetCount: assetRows.length };
  },

  /**
   * Delete a linked folder path (2026-09-15 user decision: links never enter the
   * OS recycle bin, and the library trash never owns linked bytes).
   * - `deleteFromDisk: true`: permanently delete the source files of the whole
   *   subtree (one unified progress stream), remove source leftovers that were
   *   never indexed, then drop the index rows.
   * - `deleteFromDisk: false`: remove only the link records; the external source
   *   files are left untouched (same semantics as 「移除链接文件夹」).
   * - `relativePath === ''` targets the linked folder root, which also removes
   *   the `linked_folders` row; a child path keeps the root link in place.
   */
    async deleteLinkedFolderSubtree(this: LibraryServiceHost, input: {
    libraryId: string;
    linkedFolderId: string;
    relativePath: string;
    deleteFromDisk: boolean;
  }): Promise<{ deletedAssetCount: number; failedCount: number }> {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    this.cancelReconciliationForClientMutation(input.libraryId);
    const isLinkedRoot = input.relativePath === '';
    let relativePath: string;
    if (isLinkedRoot) {
      relativePath = '';
    } else {
      try {
        relativePath = normalizeRelativeAssetPath(input.relativePath);
      } catch (error) {
        throw new LibraryServiceError('INVALID_FOLDER_NAME', { cause: error });
      }
    }

    const linked = openLibrary.connection
      .prepare(
        `SELECT folder_id, absolute_root_path, status
           FROM linked_folders WHERE folder_id = ? AND library_id = ?`,
      )
      .get(input.linkedFolderId, input.libraryId) as
      | {
          folder_id: string;
          absolute_root_path: string;
          status: 'available' | 'offline';
        }
      | undefined;
    if (!linked) throw new LibraryServiceError('FOLDER_NOT_FOUND');

    const prefix = isLinkedRoot ? '' : `${relativePath}/`;
    const assetQuery = isLinkedRoot
      ? openLibrary.connection
          .prepare(
            `SELECT asset_id FROM assets
              WHERE linked_folder_id = ?
                AND location_kind = 'linked'
                AND deleted_at IS NULL`,
          )
          .all(input.linkedFolderId)
      : openLibrary.connection
          .prepare(
            `SELECT asset_id FROM assets
              WHERE linked_folder_id = ?
                AND location_kind = 'linked'
                AND deleted_at IS NULL
                AND (relative_file_path = ? OR substr(relative_file_path, 1, ?) = ?)`,
          )
          .all(
            input.linkedFolderId,
            relativePath,
            [...prefix].length,
            prefix,
          );
    const assetRows = assetQuery as Array<{ asset_id: string }>;

    const dirPath = isLinkedRoot
      ? linked.absolute_root_path
      : path.join(linked.absolute_root_path, ...relativePath.split('/'));

    if (input.deleteFromDisk) {
      // 2026-09-15 用户决定：链接文件夹的删除动作是「强制从硬盘删除」——永久删除源
      // 文件（不再送系统回收站），并带进度。整棵子树一次交给同一个例程，避免旧实现
      // 「每 20 个一批」造成 750 次独立操作与 750 段碎片进度。
      const ids = assetRows.map((row) => row.asset_id);
      const result = ids.length > 0
        ? await this.deleteLinkedAssetsInBatches({
            libraryId: input.libraryId,
            assetIds: ids,
          })
        : { deletedCount: 0, failedCount: 0 };
      if (linked.status === 'available' && existsSync(dirPath)) {
        try {
          // 未纳入索引的文件（其它类型或已被忽略）同样属于本次删除目标。
          rmSync(dirPath, { force: true, recursive: true });
        } catch (error) {
          throw serviceError(error, 'LIBRARY_NOT_WRITABLE');
        }
      }
      if (isLinkedRoot) {
        // 进度由上面的批量删除统一上报；这里只清链接记录，避免再冒出一条 0/0 的进度。
        await this.removeLinkedFolder(
          {
            libraryId: input.libraryId,
            folderId: input.linkedFolderId,
          },
          { progress: 'silent' },
        );
      } else {
        this.linkedDirectoryIndex(openLibrary).remove(input.linkedFolderId, relativePath);
      }
      return {
        deletedAssetCount: result.deletedCount,
        failedCount: result.failedCount,
      };
    }

    // 只删链接记录：不动源文件（与「移除链接文件夹」同语义）。旧的逐文件系统回收站
    // 分支已按 2026-09-15 用户决定移除——它会为每个文件 spawn 一次系统回收站 helper。
    if (isLinkedRoot) {
      const removed = await this.removeLinkedFolder({
        libraryId: input.libraryId,
        folderId: input.linkedFolderId,
      });
      return { deletedAssetCount: removed.removedAssetCount, failedCount: 0 };
    }
    const childIds = assetRows.map((row) => row.asset_id);
    const removeOperationId = randomUUID();
    const removeTotalFiles = childIds.length;
    const removeThrottle = createProgressThrottle();
    let removeProcessed = 0;
    this.emitDeleteProgress({
      operationId: removeOperationId,
      libraryId: input.libraryId,
      kind: 'linked-remove',
      phase: 'run',
      filesProcessed: 0,
      totalFiles: removeTotalFiles,
    });
    const cancelledAiJobIds = this.cancelAiJobsForAssetsInDb(
      openLibrary,
      childIds,
      'ASSET_NOT_FOUND',
    );
    const removeAsset = openLibrary.connection.prepare(
      'DELETE FROM assets WHERE asset_id = ?',
    );
    for (let offset = 0; offset < childIds.length; offset += 500) {
      const chunk = childIds.slice(offset, offset + 500);
      openLibrary.connection.transaction(() => {
        for (const assetId of chunk) removeAsset.run(assetId);
      })();
      removeProcessed += chunk.length;
      if (removeThrottle.shouldEmit(removeProcessed === removeTotalFiles)) {
        this.emitDeleteProgress({
          operationId: removeOperationId,
          libraryId: input.libraryId,
          kind: 'linked-remove',
          phase: 'run',
          filesProcessed: removeProcessed,
          totalFiles: removeTotalFiles,
        });
      }
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    if (cancelledAiJobIds.length > 0) {
      this.options.onAiJobsCancelled?.(input.libraryId, cancelledAiJobIds);
    }
    this.emitDeleteProgress({
      operationId: removeOperationId,
      libraryId: input.libraryId,
      kind: 'linked-remove',
      phase: 'complete',
      filesProcessed: removeTotalFiles,
      totalFiles: removeTotalFiles,
    });
    return { deletedAssetCount: childIds.length, failedCount: 0 };
  },

  /**
   * Resolve a linked root/virtual directory without exposing its filesystem
   * path to the renderer.  The relative path is validated at this boundary so
   * every linked-directory mutation is confined to the imported root.
   */
    resolveLinkedDirectoryMutationTarget(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    linkedFolderId: string,
    relativePath: string,
  ): {
    linkedFolderId: string;
    relativePath: string;
    absoluteRootPath: string;
    absolutePath: string;
    status: 'available' | 'offline';
  } {
    let normalizedPath: string;
    try {
      normalizedPath = relativePath === ''
        ? ''
        : normalizeRelativeAssetPath(relativePath);
    } catch (error) {
      throw new LibraryServiceError('INVALID_FOLDER_NAME', { cause: error });
    }
    const linked = openLibrary.connection
      .prepare(
        `SELECT folder_id, absolute_root_path, status
           FROM linked_folders
          WHERE folder_id = ? AND library_id = ?`,
      )
      .get(linkedFolderId, openLibrary.summary.libraryId) as
      | {
          folder_id: string;
          absolute_root_path: string;
          status: 'available' | 'offline';
        }
      | undefined;
    if (!linked) throw new LibraryServiceError('FOLDER_NOT_FOUND');
    if (linked.status !== 'available' || this.linkedRootIsGone(linked.absolute_root_path)) {
      throw new LibraryServiceError('FOLDER_NOT_FOUND');
    }

    // Use the same component-by-component symlink guard as linkedAssetPath.
    // A probe is intentionally not required to exist; missing final probe
    // components stop validation after all real parent components are checked.
    const probe = normalizedPath === ''
      ? '.serpent-folder-probe'
      : `${normalizedPath}/.serpent-folder-probe`;
    this.linkedAssetPath(openLibrary, linked.folder_id, probe);
    const absolutePath = normalizedPath === ''
      ? linked.absolute_root_path
      : path.join(linked.absolute_root_path, ...normalizedPath.split('/'));
    if (!realDirectoryExists(absolutePath)) {
      throw new LibraryServiceError('FOLDER_NOT_FOUND');
    }
    return {
      linkedFolderId: linked.folder_id,
      relativePath: normalizedPath,
      absoluteRootPath: linked.absolute_root_path,
      absolutePath,
      status: linked.status,
    };
  },

  linkedDirectoryMutationSummary(this: LibraryServiceHost, 
    input: {
      linkedFolderId: string;
      relativePath: string;
      name: string;
      status: 'available' | 'offline';
    },
  ): LinkedFolderDirectoryMutation {
    const parentRelativePath = parentLinkedRelativePath(input.relativePath);
    return {
      folderId: encodeLinkedVirtualFolderId(input.linkedFolderId, input.relativePath),
      linkedFolderId: input.linkedFolderId,
      parentFolderId: parentRelativePath === null || parentRelativePath === ''
        ? input.relativePath === '' ? null : input.linkedFolderId
        : encodeLinkedVirtualFolderId(input.linkedFolderId, parentRelativePath),
      name: input.name,
      relativePath: input.relativePath,
      status: input.status,
    };
  },

  assertLinkedDirectorySiblingAvailable(this: LibraryServiceHost, 
    parentPath: string,
    name: string,
    sourceName?: string,
  ): string {
    let entries;
    try {
      entries = readdirSync(parentPath, { withFileTypes: true });
    } catch (error) {
      throw new LibraryServiceError('FOLDER_NOT_FOUND', { cause: error });
    }
    const targetIdentity = portablePathSegmentIdentity(name);
    for (const entry of entries) {
      if (sourceName !== undefined && entry.name === sourceName) continue;
      if (portablePathSegmentIdentity(entry.name) === targetIdentity) {
        throw new LibraryServiceError('FOLDER_NAME_CONFLICT');
      }
    }
    return path.join(parentPath, name);
  },

  /** Create an actual directory inside a linked root or virtual child. */
    createLinkedFolderDirectory(this: LibraryServiceHost, input: {
    libraryId: string;
    linkedFolderId: string;
    relativePath: string;
    name: string;
  }): LinkedFolderDirectoryMutation {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    let name: string;
    try {
      name = normalizeFolderName(input.name);
    } catch (error) {
      throw new LibraryServiceError('INVALID_FOLDER_NAME', { cause: error });
    }
    const parent = this.resolveLinkedDirectoryMutationTarget(
      openLibrary,
      input.linkedFolderId,
      input.relativePath,
    );
    const targetPath = this.assertLinkedDirectorySiblingAvailable(parent.absolutePath, name);
    this.cancelReconciliationForClientMutation(input.libraryId);
    try {
      mkdirSync(targetPath);
    } catch (error) {
      if (isMissingPathError(error)) {
        throw new LibraryServiceError('FOLDER_NOT_FOUND', { cause: error });
      }
      throw serviceError(error, 'LIBRARY_NOT_WRITABLE');
    }
    const relativePath = parent.relativePath === ''
      ? name
      : path.posix.join(parent.relativePath, name);
    this.linkedDirectoryIndex(openLibrary).add(parent.linkedFolderId, relativePath);
    this.noteClientFilesystemMutation();
    return this.linkedDirectoryMutationSummary({
      linkedFolderId: parent.linkedFolderId,
      relativePath,
      name,
      status: parent.status,
    });
  },

  /** Rename a linked root or a physical virtual-child directory in place. */
    renameLinkedFolderDirectory(this: LibraryServiceHost, input: {
    libraryId: string;
    linkedFolderId: string;
    relativePath: string;
    newName: string;
  }): LinkedFolderDirectoryMutation {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    let name: string;
    try {
      name = normalizeFolderName(input.newName);
    } catch (error) {
      throw new LibraryServiceError('INVALID_FOLDER_NAME', { cause: error });
    }
    const target = this.resolveLinkedDirectoryMutationTarget(
      openLibrary,
      input.linkedFolderId,
      input.relativePath,
    );
    const sourceName = path.basename(target.absolutePath);
    const parentPath = path.dirname(target.absolutePath);
    const destinationPath = this.assertLinkedDirectorySiblingAvailable(
      parentPath,
      name,
      sourceName,
    );
    if (destinationPath === target.absolutePath) {
      return this.linkedDirectoryMutationSummary({
        linkedFolderId: target.linkedFolderId,
        relativePath: target.relativePath,
        name,
        status: target.status,
      });
    }

    this.cancelReconciliationForClientMutation(input.libraryId);
    let renamed = false;
    try {
      renamePathWithRetry(target.absolutePath, destinationPath);
      renamed = true;
      const now = new Date().toISOString();
      if (target.relativePath === '') {
        let canonicalDestination: string;
        try {
          canonicalDestination = realpathSync(destinationPath);
        } catch (error) {
          throw new LibraryServiceError('FOLDER_NOT_FOUND', { cause: error });
        }
        openLibrary.connection.transaction(() => {
          const changed = openLibrary.connection
            .prepare(
              `UPDATE linked_folders
                  SET display_name = ?, absolute_root_path = ?, path_identity = ?, updated_at = ?
                WHERE folder_id = ? AND library_id = ?`,
            )
            .run(name, canonicalDestination, canonicalDestination, now, target.linkedFolderId, input.libraryId);
          if (changed.changes !== 1) throw new LibraryServiceError('FOLDER_NOT_FOUND');
        })();
        this.stopLinkedWatcher(input.libraryId, target.linkedFolderId);
        this.reconcileLinkedWatchers(openLibrary);
        this.noteClientFilesystemMutation();
        const assetCount = openLibrary.connection
          .prepare('SELECT COUNT(*) AS count FROM assets WHERE linked_folder_id = ?')
          .get(target.linkedFolderId) as { count: number };
        if (assetCount.count > 0) this.emitClientAssetsChanged(input.libraryId, assetCount.count, true);
        return this.linkedDirectoryMutationSummary({
          linkedFolderId: target.linkedFolderId,
          relativePath: '',
          name,
          status: target.status,
        });
      }

      const oldPrefix = `${target.relativePath}/`;
      const newParent = parentLinkedRelativePath(target.relativePath) ?? '';
      const newRelativePath = newParent === ''
        ? name
        : path.posix.join(newParent, name);
      const prefixLength = [...oldPrefix].length;
      const linkedAssets = openLibrary.connection
        .prepare(
          `SELECT asset_id, relative_file_path
             FROM assets
            WHERE linked_folder_id = ? AND location_kind = 'linked'
              AND (relative_file_path = ? OR substr(relative_file_path, 1, ?) = ?)`,
        )
        .all(target.linkedFolderId, target.relativePath, prefixLength, oldPrefix) as Array<{
          asset_id: string;
          relative_file_path: string;
        }>;
      const ignoredPaths = hasTable(openLibrary.connection, 'explicit_ignored_paths')
        ? openLibrary.connection
          .prepare(
            `SELECT location_kind, linked_folder_id, relative_path, path_kind, ignored_at
               FROM explicit_ignored_paths
              WHERE location_kind = 'linked' AND linked_folder_id = ?
                AND path_kind IN ('asset', 'folder')
                AND (relative_path = ? OR substr(relative_path, 1, ?) = ?)`,
          )
          .all(target.linkedFolderId, target.relativePath, prefixLength, oldPrefix) as Array<{
            location_kind: 'linked';
            linked_folder_id: string;
            relative_path: string;
            path_kind: 'asset' | 'folder';
            ignored_at: string;
          }>
        : [];
      openLibrary.connection.transaction(() => {
        const updateAsset = openLibrary.connection.prepare(
          `UPDATE assets
              SET relative_file_path = ?, path_identity = ?, updated_at = ?
            WHERE asset_id = ?`,
        );
        for (const asset of linkedAssets) {
          const rewritten = asset.relative_file_path === target.relativePath
            ? newRelativePath
            : newRelativePath + asset.relative_file_path.slice(target.relativePath.length);
          updateAsset.run(rewritten, portablePathIdentity(rewritten), now, asset.asset_id);
          this.syncAssetSearchContent(openLibrary.connection, asset.asset_id);
        }
        if (ignoredPaths.length > 0) {
          const remove = openLibrary.connection.prepare(
            `DELETE FROM explicit_ignored_paths
              WHERE location_kind = ? AND linked_folder_id = ?
                AND relative_path = ? AND path_kind = ?`,
          );
          const insert = openLibrary.connection.prepare(
            `INSERT OR REPLACE INTO explicit_ignored_paths
              (location_kind, linked_folder_id, relative_path, path_kind, ignored_at)
             VALUES (?, ?, ?, ?, ?)`,
          );
          for (const ignored of ignoredPaths) {
            const rewritten = ignored.relative_path === target.relativePath
              ? newRelativePath
              : newRelativePath + ignored.relative_path.slice(target.relativePath.length);
            remove.run(ignored.location_kind, ignored.linked_folder_id, ignored.relative_path, ignored.path_kind);
            insert.run(ignored.location_kind, ignored.linked_folder_id, rewritten, ignored.path_kind, ignored.ignored_at);
          }
        }
        this.linkedDirectoryIndex(openLibrary).rename(target.linkedFolderId, target.relativePath, newRelativePath);
        this.linkedDirectoryIndex(openLibrary).add(target.linkedFolderId, newRelativePath);
      })();
      this.noteClientFilesystemMutation();
      if (linkedAssets.length > 0) this.emitClientAssetsChanged(input.libraryId, linkedAssets.length, true);
      return this.linkedDirectoryMutationSummary({
        linkedFolderId: target.linkedFolderId,
        relativePath: newRelativePath,
        name,
        status: target.status,
      });
    } catch (error) {
      if (renamed) {
        try {
          renamePathWithRetry(destinationPath, target.absolutePath);
        } catch (rollbackError) {
          this.diagnose('linked-folder.rename.rollback', rollbackError, {
            libraryId: input.libraryId,
            linkedFolderId: input.linkedFolderId,
            relativePath: input.relativePath,
          });
        }
      }
      if (isMissingPathError(error)) {
        throw new LibraryServiceError('FOLDER_NOT_FOUND', { cause: error });
      }
      if (error instanceof LibraryServiceError) throw error;
      throw serviceError(error, 'LIBRARY_NOT_WRITABLE');
    }
  },

  collectManagedFolderSubtree(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    folderId: string,
  ): {
    folder: ManagedFolderRow;
    descendantFolders: ManagedFolderRow[];
    assetIds: string[];
  } {
    const folder = openLibrary.connection
      .prepare(
        'SELECT folder_id, parent_folder_id, name, relative_path, path_identity FROM managed_folders WHERE folder_id = ?',
      )
      .get(folderId) as ManagedFolderRow | undefined;
    if (!folder) throw new LibraryServiceError('FOLDER_NOT_FOUND');

    const descendantFolders = openLibrary.connection
      .prepare(
        `SELECT folder_id, parent_folder_id, name, relative_path, path_identity
           FROM managed_folders
          ORDER BY length(relative_path) DESC`,
      )
      .all()
      .filter((row) => {
        const candidate = row as ManagedFolderRow;
        return candidate.folder_id !== folder.folder_id
          && isPortablePathEqualOrDescendant(candidate.relative_path, folder.relative_path);
      }) as ManagedFolderRow[];

    const folderIds = [folder.folder_id, ...descendantFolders.map((row) => row.folder_id)];
    const assetRows = withSqliteInPredicate(
      openLibrary.connection,
      'managed_folder_id',
      folderIds,
      (sql, params) =>
        openLibrary.connection
          .prepare(
            `SELECT asset_id FROM assets
              WHERE location_kind = 'managed'
                AND deleted_at IS NULL
                AND ${sql}`,
          )
          .all(...params) as Array<{ asset_id: string }>,
    );

    return {
      folder,
      descendantFolders,
      assetIds: assetRows.map((row) => row.asset_id),
    };
  },

  removeManagedFolderRowsAndDirectory(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    folder: ManagedFolderRow,
    descendantFolders: ManagedFolderRow[],
  ): number {
    const ordered = [...descendantFolders, folder];
    const directoryPath = this.folderPath(openLibrary, folder.relative_path);
    // Remove the filesystem tree before dropping its index rows. If Windows
    // still has a handle open, the operation must fail without leaving a
    // half-deleted database entry that can no longer be retried from the UI.
    try {
      if (existsSync(directoryPath)) {
        rmSync(directoryPath, {
          force: true,
          recursive: true,
          maxRetries: 5,
          retryDelay: 100,
        });
      }
    } catch (error) {
      throw serviceError(error, 'LIBRARY_NOT_WRITABLE');
    }

    openLibrary.connection.transaction(() => {
      for (const row of ordered) {
        const result = openLibrary.connection
          .prepare('DELETE FROM managed_folders WHERE folder_id = ?')
          .run(row.folder_id);
        if (result.changes !== 1) {
          throw new LibraryServiceError('FOLDER_NOT_FOUND', { reason: 'SOURCE_CHANGED' });
        }
      }
    })();

    return ordered.length;
  },

  async removeManagedFolderRowsAndDirectoryAsync(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    folder: ManagedFolderRow,
    descendantFolders: ManagedFolderRow[],
  ): Promise<number> {
    const ordered = [...descendantFolders, folder];
    const directoryPath = this.folderPath(openLibrary, folder.relative_path);
    try {
      await removePathWithRetry(directoryPath, true);
    } catch (error) {
      throw serviceError(error, 'LIBRARY_NOT_WRITABLE');
    }

    openLibrary.connection.transaction(() => {
      for (const row of ordered) {
        const result = openLibrary.connection
          .prepare('DELETE FROM managed_folders WHERE folder_id = ?')
          .run(row.folder_id);
        if (result.changes !== 1) {
          throw new LibraryServiceError('FOLDER_NOT_FOUND', { reason: 'SOURCE_CHANGED' });
        }
      }
    })();

    return ordered.length;
  },

  deleteActiveManagedAssetsFromDisk(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    assetIds: string[],
    onFileDeleted?: (processed: number, total: number) => void,
  ): number {
    if (assetIds.length === 0) return 0;
    const rows = sqliteAllInChunks<string, { asset_id: string; relative_file_path: string }>({
      connection: openLibrary.connection,
      values: assetIds,
      buildSql: (placeholders) =>
        `SELECT asset_id, relative_file_path FROM assets
          WHERE asset_id IN (${placeholders})
            AND location_kind = 'managed'
            AND deleted_at IS NULL`,
    });

    if (rows.length !== assetIds.length) {
      throw new LibraryServiceError('INVALID_STATE_TRANSITION');
    }

    for (let index = 0; index < rows.length; index += 1) {
      const row = rows[index]!;
      const filePath = this.folderPath(openLibrary, row.relative_file_path);
      try {
        if (existsSync(filePath)) {
          rmSync(filePath, { force: true, maxRetries: 5, retryDelay: 100 });
        }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') {
          throw new LibraryServiceError('LIBRARY_NOT_WRITABLE', {
            reason:
              code === 'EACCES'
                ? 'PERMISSION_DENIED'
                : (publicReasonFromError(error) ?? 'PERMISSION_DENIED'),
            cause: error,
          });
        }
        if (!isMissingPathError(error)) {
          throw serviceError(error, 'LIBRARY_NOT_WRITABLE');
        }
      }
      onFileDeleted?.(index + 1, rows.length);
    }

    const hadSequenceFramesBefore = this.catalogVisibilityPresence(openLibrary).sequenceFrames;
    const prevBrowseSeq = !hadSequenceFramesBefore
      ? this.tryGetBrowseChangeSequence(openLibrary)
      : undefined;
    let cancelledAiJobIds: string[] = [];
    deleteAssetsCascadeBatch({
      connection: openLibrary.connection,
      libraryId: openLibrary.summary.libraryId,
      assetIds: rows.map((row) => row.asset_id),
      beforeDeleteInTx: () => {
        cancelledAiJobIds = this.cancelAiJobsForAssetsInDb(
          openLibrary,
          rows.map((row) => row.asset_id),
          'ASSET_NOT_FOUND',
        );
        this.dissolveImageSequencesForAssets(openLibrary, assetIds);
      },
    });
    if (cancelledAiJobIds.length > 0) {
      this.options.onAiJobsCancelled?.(openLibrary.summary.libraryId, cancelledAiJobIds);
    }
    if (prevBrowseSeq !== undefined) {
      this.promoteBrowseCachesAfterPureRemoval(openLibrary, prevBrowseSeq, rows.map((row) => row.asset_id));
    }

    return rows.length;
  },

  promoteBrowseCachesAfterPureRemoval(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    previousBrowseSequence: number,
    removedAssetIds: readonly string[],
  ): void {
    if (removedAssetIds.length === 0) return;
    const nextBrowseSequence = this.tryGetBrowseChangeSequence(openLibrary);
    if (nextBrowseSequence === undefined || nextBrowseSequence === previousBrowseSequence) return;
    const removedSet = new Set(removedAssetIds);
    openLibrary.catalogOrderCache?.applyPureAssetRemovals(
      previousBrowseSequence,
      nextBrowseSequence,
      removedSet,
    );
    if (openLibrary.browseIndexCache?.browseChangeSequence === previousBrowseSequence) {
      openLibrary.browseIndexCache = {
        browseChangeSequence: nextBrowseSequence,
        assetIds: openLibrary.browseIndexCache.assetIds.filter((id) => !removedSet.has(id)),
      };
    }
    openLibrary.lastResolvedOrderedIds = undefined;
  },

  finalizeDiskDeletedAssetRows(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    libraryId: string,
    assetIds: string[],
  ): void {
    if (assetIds.length === 0) return;
    const hadSequenceFramesBefore = this.catalogVisibilityPresence(openLibrary).sequenceFrames;
    const prevBrowseSeq = !hadSequenceFramesBefore
      ? this.tryGetBrowseChangeSequence(openLibrary)
      : undefined;
    let cancelledAiJobIds: string[] = [];
    deleteAssetsCascadeBatch({
      connection: openLibrary.connection,
      libraryId,
      assetIds,
      beforeDeleteInTx: () => {
        cancelledAiJobIds = this.cancelAiJobsForAssetsInDb(
          openLibrary,
          assetIds,
          'ASSET_NOT_FOUND',
        );
        this.dissolveImageSequencesForAssets(openLibrary, assetIds);
      },
    });
    if (cancelledAiJobIds.length > 0) {
      this.options.onAiJobsCancelled?.(libraryId, cancelledAiJobIds);
    }
    if (prevBrowseSeq !== undefined) {
      this.promoteBrowseCachesAfterPureRemoval(openLibrary, prevBrowseSeq, assetIds);
    }
    this.invalidateArtifactPathCache(libraryId);
    this.options.onAssetsChanged?.({
      type: 'asset.changed',
      libraryId,
      changedCount: assetIds.length,
      missingCount: 0,
      source: 'client',
      nativeDragPathsChanged: true,
    });
  },

  async deleteActiveManagedAssetsFromDiskAsync(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    libraryId: string,
    assetIds: string[],
    options?: {
      onFileDeleted?: (processed: number, total: number) => void;
      cancelState?: TransferCancelState;
    },
  ): Promise<number> {
    if (assetIds.length === 0) return 0;
    const rows = sqliteAllInChunks<string, { asset_id: string; relative_file_path: string }>({
      connection: openLibrary.connection,
      values: assetIds,
      buildSql: (placeholders) =>
        `SELECT asset_id, relative_file_path FROM assets
          WHERE asset_id IN (${placeholders})
            AND location_kind = 'managed'
            AND deleted_at IS NULL`,
    });

    if (rows.length !== assetIds.length) {
      throw new LibraryServiceError('INVALID_STATE_TRANSITION');
    }

    const deletedFromDiskIds: string[] = [];
    for (let index = 0; index < rows.length; index += 1) {
      if (options?.cancelState?.cancelled) {
        this.finalizeDiskDeletedAssetRows(openLibrary, libraryId, deletedFromDiskIds);
        throw new LibraryServiceError('CANCELLED');
      }
      if (options?.cancelState) {
        await transferCheckpoint();
      }
      const row = rows[index]!;
      const filePath = this.folderPath(openLibrary, row.relative_file_path);
      try {
        await removePathWithRetry(filePath, false);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') {
          throw new LibraryServiceError('LIBRARY_NOT_WRITABLE', {
            reason:
              code === 'EACCES'
                ? 'PERMISSION_DENIED'
                : (publicReasonFromError(error) ?? 'PERMISSION_DENIED'),
            cause: error,
          });
        }
        if (!isMissingPathError(error)) {
          throw serviceError(error, 'LIBRARY_NOT_WRITABLE');
        }
      }
      deletedFromDiskIds.push(row.asset_id);
      options?.onFileDeleted?.(index + 1, rows.length);
    }

    this.finalizeDiskDeletedAssetRows(
      openLibrary,
      libraryId,
      rows.map((row) => row.asset_id),
    );

    return rows.length;
  },

  /** Async hard-delete path used by direct disk-delete commands. */
    async deleteAssetsFromDiskAsync(this: LibraryServiceHost, input: {
    libraryId: string;
    assetIds: string[];
  }): Promise<{
    deletedCount: number;
    failedCount: number;
    failures: Array<{ assetId: string; reason: PublicErrorReason }>;
  }> {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    if (input.assetIds.length === 0 || new Set(input.assetIds).size !== input.assetIds.length) {
      throw new LibraryServiceError('INVALID_SELECTION');
    }
    const logicalCount = this.countLogicalAssetUnits(
      openLibrary,
      input.assetIds,
    );
    const assetIds = this.expandAssetIdsToSequenceMembers(openLibrary, input.assetIds);
    const sequenceMemberships = sqliteAllInChunks<string, {
      asset_id: string;
      sequence_id: string;
    }>({
      connection: openLibrary.connection,
      values: assetIds,
      buildSql: (placeholders) =>
        `SELECT asset_id, sequence_id
           FROM asset_sequence_frames
          WHERE asset_id IN (${placeholders})`,
    });
    const sequenceByAssetId = new Map(sequenceMemberships.map((row) => [row.asset_id, row.sequence_id]));
    const rows = sqliteAllInChunks<string, {
      asset_id: string;
      location_kind: string;
      deleted_at: string | null;
    }>({
      connection: openLibrary.connection,
      values: assetIds,
      buildSql: (placeholders) =>
        `SELECT asset_id, location_kind, deleted_at
           FROM assets
          WHERE asset_id IN (${placeholders})`,
    });
    if (rows.length !== assetIds.length) {
      for (const id of assetIds) {
        const row = rows.find((candidate) => candidate.asset_id === id);
        if (!row) throw new LibraryServiceError('ASSET_NOT_FOUND');
        if (row.deleted_at !== null) {
          throw new LibraryServiceError('ASSET_ALREADY_TRASHED');
        }
      }
    }
    if (rows.some((row) => row.deleted_at !== null)) {
      throw new LibraryServiceError('ASSET_ALREADY_TRASHED');
    }
    // 2026-09-15 用户决定：链接资产的唯一删除动作也是「强制从硬盘删除」。托管与链接
    // 在同一个命令里分流，各自的例程负责文件删除、产物/任务清理、索引行与进度。
    const managedAssetIds = rows
      .filter((row) => row.location_kind === 'managed')
      .map((row) => row.asset_id);
    const linkedAssetIds = rows
      .filter((row) => row.location_kind !== 'managed')
      .map((row) => row.asset_id);

    if (managedAssetIds.length > 0) {
      await this.cancelMediaJobsForAssets(openLibrary, managedAssetIds);
      await this.deleteActiveManagedAssetsFromDiskWithProgress(
        input.libraryId,
        openLibrary,
        managedAssetIds,
      );
    }
    let failures: Array<{ assetId: string; reason: PublicErrorReason }> = [];
    if (linkedAssetIds.length > 0) {
      const linkedResult = await this.deleteLinkedAssetsInBatches({
        libraryId: input.libraryId,
        assetIds: linkedAssetIds,
      });
      failures = linkedResult.failures;
    }
    const failedLogicalUnits = new Set(
      failures.map(({ assetId }) => sequenceByAssetId.get(assetId) ?? assetId),
    ).size;
    return {
      deletedCount: Math.max(0, logicalCount - failedLogicalUnits),
      failedCount: failures.length,
      failures,
    };
  },

  /**
   * 公开契约 `deleteLinkedAssets` 每批最多 20 个 id；链接文件夹子树与多选删除都可能涉及
   * 上万个文件，因此在这里内部分批，并把所有批次合并成**同一个**进度流——否则界面会出现
   * 数百段碎片进度。批间让出事件循环，避免长时间独占调度器。
   */
    async deleteLinkedAssetsInBatches(this: LibraryServiceHost, input: {
    libraryId: string;
    assetIds: string[];
  }): Promise<{
    deletedCount: number;
    failedCount: number;
    failures: Array<{ assetId: string; reason: PublicErrorReason }>;
  }> {
    const operationId = randomUUID();
    const totalFiles = input.assetIds.length;
    const throttle = createProgressThrottle();
    let processed = 0;
    const emitRun = (force = false): void => {
      if (!throttle.shouldEmit(force || processed === totalFiles)) return;
      this.emitDeleteProgress({
        operationId,
        libraryId: input.libraryId,
        kind: 'disk',
        phase: 'run',
        cancelable: true,
        filesProcessed: processed,
        totalFiles,
      });
    };
    this.emitDeleteProgress({
      operationId,
      libraryId: input.libraryId,
      kind: 'disk',
      phase: 'run',
      cancelable: true,
      filesProcessed: 0,
      totalFiles,
    });

    const LINKED_DELETE_CHUNK_SIZE = 20;
    let deletedCount = 0;
    let failedCount = 0;
    const failures: Array<{ assetId: string; reason: PublicErrorReason }> = [];
    for (let offset = 0; offset < totalFiles; offset += LINKED_DELETE_CHUNK_SIZE) {
      const chunk = input.assetIds.slice(offset, offset + LINKED_DELETE_CHUNK_SIZE);
      const result = await this.deleteLinkedAssets({
        libraryId: input.libraryId,
        assetIds: chunk,
        deleteSourceFile: true,
        progress: {
          operationId,
          totalFiles,
          processedBefore: processed,
          onProcessed: (next) => {
            processed = next;
          },
        },
      });
      deletedCount += result.deletedCount;
      failedCount += result.failedCount;
      failures.push(...result.failures);
      emitRun();
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    this.emitDeleteProgress({
      operationId,
      libraryId: input.libraryId,
      kind: 'disk',
      phase: failedCount > 0 ? 'failed' : 'complete',
      filesProcessed: processed,
      totalFiles,
    });
    return { deletedCount, failedCount, failures };
  },

  async deleteActiveManagedAssetsFromDiskWithProgress(this: LibraryServiceHost, 
    libraryId: string,
    openLibrary: OpenLibrary,
    assetIds: string[],
  ): Promise<number> {
    const operationId = randomUUID();
    const cancelState: TransferCancelState = { cancelled: false };
    this.activeDiskDeletes.set(operationId, cancelState);
    const diskThrottle = createProgressThrottle();
    let filesProcessed = 0;
    const emitRun = (processed: number, totalFiles: number) => {
      if (diskThrottle.shouldEmit(processed === totalFiles)) {
        this.emitDeleteProgress({
          operationId,
          libraryId,
          kind: 'disk',
          phase: 'run',
          cancelable: true,
          filesProcessed: processed,
          totalFiles,
        });
      }
    };
    this.emitDeleteProgress({
      operationId,
      libraryId,
      kind: 'disk',
      phase: 'run',
      cancelable: true,
      filesProcessed: 0,
      totalFiles: assetIds.length,
    });
    try {
      const deletedCount = await this.deleteActiveManagedAssetsFromDiskAsync(
        openLibrary,
        libraryId,
        assetIds,
        {
          cancelState,
          onFileDeleted: (processed, totalFiles) => {
            filesProcessed = processed;
            emitRun(processed, totalFiles);
          },
        },
      );
      this.emitDeleteProgress({
        operationId,
        libraryId,
        kind: 'disk',
        phase: 'complete',
        filesProcessed: assetIds.length,
        totalFiles: assetIds.length,
      });
      return deletedCount;
    } catch (error) {
      if (error instanceof LibraryServiceError && error.code === 'CANCELLED') {
        this.emitDeleteProgress({
          operationId,
          libraryId,
          kind: 'disk',
          phase: 'cancelled',
          filesProcessed,
          totalFiles: assetIds.length,
        });
        throw error;
      }
      this.emitDeleteProgress({
        operationId,
        libraryId,
        kind: 'disk',
        phase: 'failed',
        filesProcessed,
        totalFiles: assetIds.length,
      });
      throw error;
    } finally {
      this.activeDiskDeletes.delete(operationId);
    }
  },

  listManagedFolders(this: LibraryServiceHost, libraryId: string, showIgnored = false): ManagedFolderSummary[] {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const rows = (openLibrary.connection
      .prepare(
        'SELECT folder_id, parent_folder_id, name, relative_path, path_identity, created_at, appearance_glyph_kind, appearance_glyph_value, appearance_color_id FROM managed_folders ORDER BY relative_path',
      )
      .all() as ManagedFolderRow[]).filter((row) =>
      showIgnored || !this.explicitFolderIgnored(openLibrary, 'managed', null, row.relative_path),
    );
    const counts = this.managedFolderCountMaps(openLibrary, undefined, showIgnored);
    // Serpent-toh: ManagedFolderSummary.directAssetCount is the displayed
    // badge count = all descendants (schema field name kept for compat).
    const recursive = this.managedFolderRecursiveAssetCounts(
      openLibrary,
      rows,
      showIgnored,
      counts.directAssetCounts,
    );
    return rows.map((row) => {
      const summary = this.summarizeManagedFolderRow(openLibrary, row, counts);
      return {
        ...summary,
        directAssetCount: recursive.get(row.folder_id) ?? summary.directAssetCount,
      };
    });
  },

  /**
   * Store a catalog appearance on a folder/collection row. This is library
   * metadata only — it must not rename or move anything on disk.
   */
    setEntityAppearance(this: LibraryServiceHost, input: {
    libraryId: string;
    target: EntityAppearanceTarget;
    appearance: {
      glyphKind: 'emoji' | 'icon' | null;
      glyphValue: string | null;
      colorId: string | null;
    } | null;
  }): { target: EntityAppearanceTarget; appearance: EntityAppearance | null } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    const parsed = parseWritableAppearance(input.appearance);
    if (!parsed.ok) throw new LibraryServiceError('INVALID_APPEARANCE');
    const appearance = parsed.appearance;
    const glyphKind = appearance?.glyphKind ?? null;
    const glyphValue = appearance?.glyphValue ?? null;
    const colorId = appearance?.colorId ?? null;
    const now = new Date().toISOString();

    let changed = 0;
    switch (input.target.kind) {
      case 'managed-folder':
        changed = openLibrary.connection
          .prepare(
            `UPDATE managed_folders
                SET appearance_glyph_kind = ?, appearance_glyph_value = ?, appearance_color_id = ?
              WHERE folder_id = ?`,
          )
          .run(glyphKind, glyphValue, colorId, input.target.id).changes;
        break;
      case 'linked-folder':
        if (parseLinkedVirtualFolderId(input.target.id)) {
          throw new LibraryServiceError('FOLDER_NOT_FOUND');
        }
        changed = openLibrary.connection
          .prepare(
            `UPDATE linked_folders
                SET appearance_glyph_kind = ?, appearance_glyph_value = ?, appearance_color_id = ?, updated_at = ?
              WHERE folder_id = ? AND library_id = ?`,
          )
          .run(
            glyphKind,
            glyphValue,
            colorId,
            now,
            input.target.id,
            openLibrary.summary.libraryId,
          ).changes;
        break;
      case 'collection':
        changed = openLibrary.connection
          .prepare(
            `UPDATE collections
                SET appearance_glyph_kind = ?, appearance_glyph_value = ?, appearance_color_id = ?, updated_at = ?
              WHERE collection_id = ? AND library_id = ?`,
          )
          .run(
            glyphKind,
            glyphValue,
            colorId,
            now,
            input.target.id,
            openLibrary.summary.libraryId,
          ).changes;
        break;
      case 'smart-collection':
        changed = openLibrary.connection
          .prepare(
            `UPDATE smart_collections
                SET appearance_glyph_kind = ?, appearance_glyph_value = ?, appearance_color_id = ?, updated_at = ?
              WHERE collection_id = ? AND library_id = ?`,
          )
          .run(
            glyphKind,
            glyphValue,
            colorId,
            now,
            input.target.id,
            openLibrary.summary.libraryId,
          ).changes;
        break;
    }

    if (changed === 0) throw new LibraryServiceError('FOLDER_NOT_FOUND');
    return { target: input.target, appearance };
  },
};
