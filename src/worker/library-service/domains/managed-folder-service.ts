import { normalizeFolderName, normalizeRelativeAssetPath, portablePathIdentity, portablePathSegmentIdentity } from '../../library-rules';
import { LibraryServiceError, type ManagedFolderRow, type ManagedFolderToLinkedOperationManifest, type ManagedFolderTrashOperationManifest, type OpenLibrary, serviceError, SimulatedCrashError, UUID } from '../infra/domain-models-and-errors';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { type BigIntStats, type Dirent, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, statfsSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { copyFileExclusive, directoryExists, isMissingPathError, realDirectoryExists } from '../infra/process-and-fs-runtime';
import { pathIsWithin } from '../../path-utils';
import { sqliteAllInChunks, sqliteRunInChunks } from '../../sqlite-in';
import { renamePathWithRetry } from '../../windows-fs-retry';
import { createSearchIndexPathUpdater } from '../../mutation-fastpath';
import type { ManagedFolderSummary } from '../../../shared/asset-types';
import type { LibraryServiceHost } from '../service-host';

export interface ManagedFolderPublic {
  createManagedFolder(input: {
    libraryId: string;
    name: string;
    parentFolderId?: string;
  }): ManagedFolderSummary;
  renameManagedFolder(input: {
    libraryId: string;
    folderId: string;
    newName: string;
  }): ManagedFolderSummary;
  renameManagedFolderAsync(input: Parameters<LibraryServiceHost['renameManagedFolder']>[0]): Promise<ReturnType<LibraryServiceHost['renameManagedFolder']>>;
  moveManagedFolderToLinked(input: {
    libraryId: string;
    folderId: string;
    linkedFolderId: string;
    relativePath: string;
  }): {
    folderId: string;
    linkedFolderId: string;
    relativePath: string;
    movedAssetCount: number;
    assetIds: string[];
  };
  moveManagedFolderToLinkedAsync(input: Parameters<LibraryServiceHost['moveManagedFolderToLinked']>[0]): Promise<ReturnType<LibraryServiceHost['moveManagedFolderToLinked']>>;
  cloneManagedFolder(input: {
    libraryId: string;
    folderId: string;
  }): {
    folder: ManagedFolderSummary;
    clonedFolderCount: number;
    clonedAssetCount: number;
  };
  moveManagedFolders(input: {
    libraryId: string;
    folderIds: string[];
    targetParentFolderId: string | null;
    conflictStrategy?: 'keep-both' | 'skip';
  }): {
    movedCount: number;
    skippedCount: number;
    folders: ManagedFolderSummary[];
  };
  moveManagedFoldersAsync(input: Parameters<LibraryServiceHost['moveManagedFolders']>[0]): Promise<ReturnType<LibraryServiceHost['moveManagedFolders']>>;
  trashManagedFolder(input: {
    libraryId: string;
    folderId: string;
    /** Batch trash reserves these ids before execution so an open history
     * group has complete inverse recipes even if the Worker is interrupted. */
    operationId?: string;
    tombstoneIds?: readonly string[];
  }): {
    trashedAssetCount: number;
    removedFolderCount: number;
    tombstoneIds: string[];
    rootTombstoneId: string;
  };
  trashManagedFolderAsync(input: Parameters<LibraryServiceHost['trashManagedFolder']>[0]): Promise<ReturnType<LibraryServiceHost['trashManagedFolder']>>;
  trashSelectionAsync(input: Parameters<LibraryServiceHost['trashSelection']>[0]): Promise<ReturnType<LibraryServiceHost['trashSelection']>>;
  deleteManagedFolderFromDisk(input: {
    libraryId: string;
    folderId: string;
  }): { deletedAssetCount: number; removedFolderCount: number };
  deleteManagedFolderFromDiskAsync(input: {
    libraryId: string;
    folderId: string;
  }): Promise<{ deletedAssetCount: number; removedFolderCount: number }>;
  deleteEmptyManagedFolders(input: {
    libraryId: string;
    folderIds: string[];
  }): { deletedFolderIds: string[] };
}

export interface ManagedFolderInternal {
  availableSiblingFolderName(openLibrary: OpenLibrary, parentFolderId: string | null, baseName: string): string;
}

export const managedFolderDomain: ManagedFolderPublic & ManagedFolderInternal & ThisType<LibraryServiceHost> = {
  createManagedFolder(this: LibraryServiceHost, input: {
    libraryId: string;
    name: string;
    parentFolderId?: string;
  }): ManagedFolderSummary {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    let name: string;
    try {
      name = normalizeFolderName(input.name);
    } catch (error) {
      throw serviceError(error, 'INVALID_FOLDER_NAME');
    }

    let parent: ManagedFolderRow | undefined;
    if (input.parentFolderId) {
      parent = openLibrary.connection
        .prepare(
          // Serpent review: managed_folders lives inside the per-library DB —
          // there is no library_id column (the table is already library-scoped).
          'SELECT folder_id, parent_folder_id, name, relative_path, path_identity FROM managed_folders WHERE folder_id = ?',
        )
        .get(input.parentFolderId) as ManagedFolderRow | undefined;
      if (!parent) throw new LibraryServiceError('FOLDER_NOT_FOUND');
    }

    const relativePath = parent ? path.posix.join(parent.relative_path, name) : name;
    const pathIdentity = portablePathIdentity(relativePath);
    const targetPath = this.folderPath(openLibrary, relativePath);
    const databaseConflict =
      openLibrary.connection
        .prepare('SELECT folder_id FROM managed_folders WHERE path_identity = ?')
        .get(pathIdentity) ??
      openLibrary.connection
        .prepare('SELECT asset_id FROM assets WHERE path_identity = ?')
        .get(pathIdentity);
    if (databaseConflict || this.portableDiskDestination(openLibrary, relativePath)) {
      throw new LibraryServiceError('FOLDER_ALREADY_EXISTS');
    }

    const createdAt = new Date().toISOString();
    const folder: ManagedFolderSummary = {
      folderId: randomUUID(),
      parentFolderId: parent?.folder_id ?? null,
      name,
      relativePath,
      directAssetCount: 0,
      childFolderCount: 0,
      createdAt,
      // Every summary path reports appearance, so a single-row return and
      // listManagedFolders must not disagree (Serpent-df3049 follow-up).
      appearance: null,
    };
    try {
      mkdirSync(targetPath);
      openLibrary.connection
        .prepare(
          `INSERT INTO managed_folders
             (folder_id, parent_folder_id, name, relative_path, path_identity, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          folder.folderId,
          folder.parentFolderId,
          folder.name,
          folder.relativePath,
          pathIdentity,
          createdAt,
        );
      return folder;
    } catch (error) {
      try {
        if (directoryExists(targetPath)) rmdirSync(targetPath);
      } catch {
        // Preserve the primary operation failure; later reconciliation can index an empty directory.
      }
      if (error instanceof LibraryServiceError) throw error;
      throw new LibraryServiceError('LIBRARY_NOT_WRITABLE', { cause: error });
    }
  },

  /**
   * Renaming a managed folder renames the real directory and rewrites the
   * recorded path of every row underneath it: the folder row itself, all
   * descendant managed_folders rows, and every managed asset whose recorded
   * path lives in the subtree — including missing and already-trashed rows,
   * whose recorded paths must still follow the real directory so trash
   * restore and reconciliation keep working.
   *
   * Crash-safety convention follows renameAssetFile: rename on disk first,
   * then one DB transaction (path + FTS sync); on DB failure the disk rename
   * is rolled back best-effort. Content is untouched, so no revision row is
   * recorded.
   */
    renameManagedFolder(this: LibraryServiceHost, input: {
    libraryId: string;
    folderId: string;
    newName: string;
  }): ManagedFolderSummary {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    let name: string;
    try {
      name = normalizeFolderName(input.newName);
    } catch (error) {
      throw new LibraryServiceError('INVALID_FOLDER_NAME', {
        reason: 'NAME_NOT_SUPPORTED',
        cause: error,
      });
    }

    const row = openLibrary.connection
      .prepare(
        'SELECT folder_id, parent_folder_id, name, relative_path, path_identity, created_at, appearance_glyph_kind, appearance_glyph_value, appearance_color_id FROM managed_folders WHERE folder_id = ?',
      )
      .get(input.folderId) as ManagedFolderRow | undefined;
    if (!row) throw new LibraryServiceError('FOLDER_NOT_FOUND');

    // Identical target (same spelling, same case): success no-op, nothing on
    // disk or in the DB is touched.
    if (name === row.name) {
      return this.summarizeManagedFolderRowRecursive(openLibrary, row);
    }

    const oldRelativePath = row.relative_path;
    const parentRelativePath = path.posix.dirname(oldRelativePath);
    const newRelativePath =
      parentRelativePath === '.' ? name : path.posix.join(parentRelativePath, name);
    const newIdentity = portablePathIdentity(newRelativePath);

    const sourcePath = this.folderPath(openLibrary, oldRelativePath);
    if (!realDirectoryExists(sourcePath)) {
      throw new LibraryServiceError('FOLDER_NOT_FOUND', { reason: 'SOURCE_NOT_FOUND' });
    }

    // Conflicts are judged by portable (case-folded) identity so a case-only
    // match against a DIFFERENT entry is still a conflict on case-insensitive
    // volumes; the source directory's own entry is exempt, which is what
    // makes a pure case-change rename (a -> A) possible.
    const databaseConflict =
      openLibrary.connection
        .prepare('SELECT folder_id FROM managed_folders WHERE path_identity = ? AND folder_id != ?')
        .get(newIdentity, row.folder_id) ??
      openLibrary.connection
        .prepare(
          `SELECT asset_id FROM assets
            WHERE path_identity = ? AND location_kind = 'managed' AND deleted_at IS NULL`,
        )
        .get(newIdentity);
    if (databaseConflict) throw new LibraryServiceError('FOLDER_NAME_CONFLICT');

    const parentDirectoryPath = path.dirname(sourcePath);
    const targetSegmentIdentity = portablePathSegmentIdentity(name);
    let directoryEntries;
    try {
      directoryEntries = readdirSync(parentDirectoryPath, { withFileTypes: true });
    } catch (error) {
      throw new LibraryServiceError('LIBRARY_NOT_WRITABLE', { cause: error });
    }
    for (const entry of directoryEntries) {
      if (entry.name === row.name) continue;
      if (portablePathSegmentIdentity(entry.name) === targetSegmentIdentity) {
        throw new LibraryServiceError('FOLDER_NAME_CONFLICT');
      }
    }

    const destinationPath = path.join(parentDirectoryPath, name);
    const now = new Date().toISOString();
    let renamed = false;
    this.cancelReconciliationForClientMutation(input.libraryId);
    this.noteClientFilesystemMutation();
    try {
      this.renamePathWithWindowsRetry(sourcePath, destinationPath);
      renamed = true;
      openLibrary.connection.transaction(() => {
        const changed = openLibrary.connection
          .prepare(
            `UPDATE managed_folders
                SET name = ?, relative_path = ?, path_identity = ?
              WHERE folder_id = ?`,
          )
          .run(name, newRelativePath, newIdentity, row.folder_id);
        if (changed.changes !== 1) {
          throw new LibraryServiceError('FOLDER_NOT_FOUND', { reason: 'SOURCE_CHANGED' });
        }

        // Descendants are matched by an exact path prefix via substr (never
        // LIKE, so folder names containing LIKE wildcards stay literal).
        // SQLite substr counts characters, not UTF-16 code units, hence the
        // spread length rather than String.length.
        const prefixLength = [...oldRelativePath].length + 1;
        const oldPrefix = `${oldRelativePath}/`;
        const descendantFolders = openLibrary.connection
          .prepare(
            `SELECT folder_id, relative_path FROM managed_folders
              WHERE substr(relative_path, 1, ?) = ?`,
          )
          .all(prefixLength, oldPrefix) as Array<{
            folder_id: string;
            relative_path: string;
          }>;
        const updateDescendant = openLibrary.connection.prepare(
          `UPDATE managed_folders
              SET relative_path = ?, path_identity = ?
            WHERE folder_id = ?`,
        );
        for (const descendant of descendantFolders) {
          const rewritten = newRelativePath + descendant.relative_path.slice(oldRelativePath.length);
          updateDescendant.run(rewritten, portablePathIdentity(rewritten), descendant.folder_id);
        }

        // Every managed asset recorded under the subtree follows the real
        // directory, regardless of availability or trash state; only live
        // assets need their search content re-tokenized.
        const subtreeAssets = openLibrary.connection
          .prepare(
            `SELECT asset_id, relative_file_path, deleted_at FROM assets
              WHERE location_kind = 'managed'
                AND substr(relative_file_path, 1, ?) = ?`,
          )
          .all(prefixLength, oldPrefix) as Array<{
            asset_id: string;
            relative_file_path: string;
            deleted_at: string | null;
          }>;
        const updateAsset = openLibrary.connection.prepare(
          `UPDATE assets
              SET relative_file_path = ?, path_identity = ?, updated_at = ?
            WHERE asset_id = ?`,
        );
        for (const asset of subtreeAssets) {
          const rewritten = newRelativePath + asset.relative_file_path.slice(oldRelativePath.length);
          updateAsset.run(rewritten, portablePathIdentity(rewritten), now, asset.asset_id);
          if (asset.deleted_at === null) {
            this.syncAssetSearchContent(openLibrary.connection, asset.asset_id);
          }
        }
      })();
    } catch (error) {
      if (renamed) {
        try {
          this.renamePathWithWindowsRetry(destinationPath, sourcePath);
        } catch (rollbackError) {
          // The DB transaction did not commit; if the filesystem rollback also
          // failed the next refresh reconciles the moved directory back into
          // the library. Never mask the primary failure.
          this.diagnose('folder.rename.rollback', rollbackError, {
            libraryId: input.libraryId,
            folderId: row.folder_id,
          });
        }
      }
      if (isMissingPathError(error)) {
        throw new LibraryServiceError('FOLDER_NOT_FOUND', { reason: 'SOURCE_NOT_FOUND', cause: error });
      }
      const errno = this.errnoCodeForLog(error);
      this.diagnose('folder.rename.failed', error, {
        libraryId: input.libraryId,
        folderId: row.folder_id,
        ...(errno ? { errno } : {}),
      });
      throw serviceError(error, 'LIBRARY_NOT_WRITABLE');
    }

    this.emitClientAssetsChanged(input.libraryId, 1, true);
    return this.summarizeManagedFolderRowRecursive(openLibrary, {
      ...row,
      name,
      relative_path: newRelativePath,
    });
  },

  /** Worker entry point: drain active media decoders before renaming on disk. */
    async renameManagedFolderAsync(this: LibraryServiceHost, 
    input: Parameters<LibraryServiceHost['renameManagedFolder']>[0],
  ): Promise<ReturnType<LibraryServiceHost['renameManagedFolder']>> {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    const existing = openLibrary.connection
      .prepare('SELECT folder_id FROM managed_folders WHERE folder_id = ?')
      .get(input.folderId);
    if (existing) {
      const subtree = this.collectManagedFolderSubtree(openLibrary, input.folderId);
      await this.drainActiveMediaJobsForAssets(openLibrary, subtree.assetIds);
    }
    return this.renameManagedFolder(input);
  },

  /**
   * Move one managed folder subtree into an available linked directory. The
   * target copy is staged before the managed source is detached from SQLite;
   * the operation journal restores the source or finishes cleanup after a
   * Worker interruption. This move is intentionally irreversible in the UI.
   */
    moveManagedFolderToLinked(this: LibraryServiceHost, input: {
    libraryId: string;
    folderId: string;
    linkedFolderId: string;
    relativePath: string;
  }): {
    folderId: string;
    linkedFolderId: string;
    relativePath: string;
    movedAssetCount: number;
    assetIds: string[];
  } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    const { folder, descendantFolders, assetIds } = this.collectManagedFolderSubtree(
      openLibrary,
      input.folderId,
    );
    const targetParent = this.resolveLinkedDirectoryMutationTarget(
      openLibrary,
      input.linkedFolderId,
      input.relativePath,
    );
    const sourcePath = this.folderPath(openLibrary, folder.relative_path);
    if (!realDirectoryExists(sourcePath)) {
      throw new LibraryServiceError('FOLDER_NOT_FOUND', { reason: 'SOURCE_NOT_FOUND' });
    }
    if (pathIsWithin(sourcePath, targetParent.absolutePath)) {
      throw new LibraryServiceError('FOLDER_NAME_CONFLICT');
    }

    const tree: Array<{
      relativePath: string;
      kind: 'directory' | 'file';
      size: bigint;
      dev: bigint;
      ino: bigint;
      mtimeNs: bigint;
      atime: Date;
      mtime: Date;
    }> = [];
    const enumerate = (directoryPath: string, relativeDirectory: string): void => {
      let children: Dirent[];
      try {
        children = readdirSync(directoryPath, { withFileTypes: true });
      } catch (error) {
        throw serviceError(error, 'LIBRARY_NOT_WRITABLE');
      }
      for (const child of children) {
        const relativePath = relativeDirectory
          ? path.posix.join(relativeDirectory, child.name)
          : child.name;
        let childPath: string;
        try {
          childPath = normalizeRelativeAssetPath(relativePath);
        } catch (error) {
          throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
            reason: 'UNSUPPORTED_FILE_ENTRY',
            cause: error,
          });
        }
        let entry: BigIntStats;
        try {
          entry = lstatSync(path.join(directoryPath, child.name), { bigint: true });
        } catch (error) {
          throw serviceError(error, 'ASSET_NOT_FOUND');
        }
        if (entry.isSymbolicLink()) {
          throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
            reason: 'UNSUPPORTED_FILE_ENTRY',
          });
        }
        const snapshot = {
          relativePath: childPath,
          size: entry.isFile() ? entry.size : 0n,
          dev: entry.dev,
          ino: entry.ino,
          mtimeNs: entry.mtimeNs,
          atime: entry.atime,
          mtime: entry.mtime,
        };
        if (entry.isDirectory()) {
          tree.push({ ...snapshot, kind: 'directory' });
          enumerate(path.join(directoryPath, child.name), childPath);
        } else if (entry.isFile()) {
          tree.push({ ...snapshot, kind: 'file' });
        } else {
          throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
            reason: 'UNSUPPORTED_FILE_ENTRY',
          });
        }
      }
    };
    enumerate(sourcePath, '');

    const sourceAssetRows = sqliteAllInChunks<string, {
      asset_id: string;
      relative_file_path: string;
      availability: 'available' | 'missing';
    }>({
      connection: openLibrary.connection,
      values: assetIds,
      buildSql: (placeholders) =>
        `SELECT asset_id, relative_file_path, availability
           FROM assets
          WHERE asset_id IN (${placeholders})
            AND location_kind = 'managed' AND deleted_at IS NULL`,
    });
    if (sourceAssetRows.length !== assetIds.length) {
      throw new LibraryServiceError('ASSET_NOT_FOUND');
    }
    const treeFiles = new Set(tree.filter((entry) => entry.kind === 'file').map((entry) => entry.relativePath));
    for (const row of sourceAssetRows) {
      const relativePath = path.posix.relative(folder.relative_path, row.relative_file_path);
      if (
        row.availability !== 'available'
        || relativePath.startsWith('../')
        || relativePath === ''
        || !treeFiles.has(relativePath)
      ) {
        throw new LibraryServiceError('ASSET_NOT_FOUND', { reason: 'SOURCE_NOT_FOUND' });
      }
    }

    const totalBytes = tree.reduce(
      (sum, entry) => sum + (entry.kind === 'file' ? entry.size : 0n),
      0n,
    );
    let availableBytes: bigint;
    try {
      availableBytes = this.options.linkedDestinationAvailableBytesForTests
        ? this.options.linkedDestinationAvailableBytesForTests(targetParent.absolutePath)
        : (() => {
          const available = statfsSync(targetParent.absolutePath);
          return BigInt(available.bavail) * BigInt(available.bsize);
        })();
    } catch (error) {
      throw serviceError(error, 'LIBRARY_IO_ERROR');
    }
    if (availableBytes < totalBytes) throw new LibraryServiceError('DISK_FULL');

    const targetEntries = readdirSync(targetParent.absolutePath, { withFileTypes: true });
    const occupied = new Set(targetEntries.map((entry) => portablePathSegmentIdentity(entry.name)));
    const nameAvailable = (name: string): boolean => !occupied.has(portablePathSegmentIdentity(name));
    let destinationName: string | undefined;
    if (nameAvailable(folder.name)) {
      destinationName = folder.name;
    } else {
      for (let suffix = 1; suffix < 10_000 && destinationName === undefined; suffix += 1) {
        const candidate = suffix === 1 ? `${folder.name} copy` : `${folder.name} copy ${suffix}`;
        try {
          const normalized = normalizeFolderName(candidate);
          if (nameAvailable(normalized)) destinationName = normalized;
        } catch {
          // Long or reserved source names can still fit with a shorter suffix.
          continue;
        }
      }
    }
    if (!destinationName) throw new LibraryServiceError('FOLDER_NAME_CONFLICT');
    const destinationRelativePath = targetParent.relativePath
      ? path.posix.join(targetParent.relativePath, destinationName)
      : destinationName;
    const destinationPath = path.join(targetParent.absoluteRootPath, ...destinationRelativePath.split('/'));
    let operationId = randomUUID();
    while (tree.some((entry) => entry.relativePath === `.serpent-operation-${operationId}.json`)) {
      operationId = randomUUID();
    }
    const operationPath = path.join(this.assertSafeOperationsRoot(openLibrary.summary.libraryPath), operationId);
    const stagingName = `.serpent-stage-${operationId}`;
    const stagingRelativePath = targetParent.relativePath
      ? path.posix.join(targetParent.relativePath, stagingName)
      : stagingName;
    const stagingPath = path.join(targetParent.absoluteRootPath, ...stagingRelativePath.split('/'));
    const markerName = `.serpent-operation-${operationId}.json`;
    const manifest: ManagedFolderToLinkedOperationManifest = {
      assetIds,
      treeEntries: tree.map((entry) => ({
        relativePath: entry.relativePath,
        kind: entry.kind,
        size: entry.kind === 'file' ? entry.size.toString() : null,
      })),
      folder: {
        folderId: folder.folder_id,
        name: folder.name,
        parentFolderId: folder.parent_folder_id,
        relativePath: folder.relative_path,
      },
      kind: 'managed-folder-to-linked',
      linkedFolderId: targetParent.linkedFolderId,
      markerName,
      phase: 'prepared',
      sourceStagingPath: 'source-tree',
      targetRelativePath: destinationRelativePath,
      version: 8,
    };
    const now = new Date().toISOString();
    const markerContent = `serpent-managed-folder-to-linked:${operationId}`;
    let operationRecorded = false;
    let stagingCreated = false;
    let destinationPublished = false;
    let sourceStaged = false;
    let databaseCommitted = false;
    try {
      mkdirSync(operationPath, { recursive: true });
      openLibrary.connection.prepare(
        `INSERT INTO file_operations
           (operation_id, kind, status, manifest_json, error_code, created_at, updated_at)
         VALUES (?, 'managed-folder-to-linked', 'preparing', ?, NULL, ?, ?)`,
      ).run(operationId, JSON.stringify(manifest), now, now);
      operationRecorded = true;
      this.cancelReconciliationForClientMutation(input.libraryId);

      // Stage beside the linked destination so publishing the completed tree
      // is a same-volume rename. The marker lets restart recovery distinguish
      // our temporary tree from a path created by another application.
      mkdirSync(stagingPath);
      stagingCreated = true;
      writeFileSync(path.join(stagingPath, markerName), markerContent, { flag: 'wx' });
      manifest.phase = 'copying';
      openLibrary.connection.prepare(
        "UPDATE file_operations SET status = 'applying', manifest_json = ?, updated_at = ? WHERE operation_id = ?",
      ).run(JSON.stringify(manifest), new Date().toISOString(), operationId);

      for (const entry of tree) {
        const source = path.join(sourcePath, ...entry.relativePath.split('/'));
        const staged = path.join(stagingPath, ...entry.relativePath.split('/'));
        if (entry.kind === 'directory') {
          mkdirSync(staged);
          continue;
        }
        copyFileExclusive(source, staged);
        utimesSync(staged, entry.atime, entry.mtime);
        let current: BigIntStats;
        try {
          current = lstatSync(source, { bigint: true });
        } catch (error) {
          throw serviceError(error, 'ASSET_NOT_FOUND');
        }
        if (
          !current.isFile()
          || current.isSymbolicLink()
          || current.dev !== entry.dev
          || current.ino !== entry.ino
          || current.size !== entry.size
          || current.mtimeNs !== entry.mtimeNs
        ) {
          throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { reason: 'SOURCE_CHANGED' });
        }
      }
      manifest.phase = 'copied';
      openLibrary.connection.prepare(
        'UPDATE file_operations SET manifest_json = ?, updated_at = ? WHERE operation_id = ?',
      ).run(JSON.stringify(manifest), new Date().toISOString(), operationId);

      // The destination name was selected against the current disk snapshot;
      // check again immediately before publishing to avoid overwriting a path
      // created while the copy was in progress.
      this.assertLinkedDirectorySiblingAvailable(
        targetParent.absolutePath,
        destinationName,
      );
      renamePathWithRetry(stagingPath, destinationPath);
      stagingCreated = false;
      destinationPublished = true;

      const sourceStagingPath = path.join(operationPath, manifest.sourceStagingPath);
      if (existsSync(sourcePath) && existsSync(sourceStagingPath)) {
        throw new LibraryServiceError('LIBRARY_CORRUPT');
      }
      mkdirSync(path.dirname(sourceStagingPath), { recursive: true });
      this.renamePathWithWindowsRetry(sourcePath, sourceStagingPath);
      sourceStaged = true;
      manifest.phase = 'source-staged';
      openLibrary.connection.prepare(
        'UPDATE file_operations SET manifest_json = ?, updated_at = ? WHERE operation_id = ?',
      ).run(JSON.stringify(manifest), new Date().toISOString(), operationId);

      const destinationStatByAsset = new Map<string, { dev: string; ino: string; relativePath: string }>();
      for (const row of sourceAssetRows) {
        const relativePath = path.posix.relative(folder.relative_path, row.relative_file_path);
        const linkedRelativePath = path.posix.join(destinationRelativePath, relativePath);
        const linkedAbsolutePath = path.join(targetParent.absoluteRootPath, ...linkedRelativePath.split('/'));
        let linkedStat: BigIntStats;
        try {
          linkedStat = lstatSync(linkedAbsolutePath, { bigint: true });
        } catch (error) {
          throw serviceError(error, 'ASSET_NOT_FOUND');
        }
        if (!linkedStat.isFile() || linkedStat.isSymbolicLink()) {
          throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { reason: 'UNSUPPORTED_FILE_ENTRY' });
        }
        destinationStatByAsset.set(row.asset_id, {
          dev: String(linkedStat.dev),
          ino: String(linkedStat.ino),
          relativePath: linkedRelativePath,
        });
      }
      const linkedRules = this.getLinkedFolderRules({
        libraryId: input.libraryId,
        folderId: targetParent.linkedFolderId,
      });
      const committedAt = new Date().toISOString();
      openLibrary.connection.transaction(() => {
        const updateAsset = openLibrary.connection.prepare(
          `UPDATE assets
              SET location_kind = 'linked', managed_folder_id = NULL, linked_folder_id = ?,
                  relative_file_path = ?, path_identity = ?, source_device = ?, source_inode = ?,
                  availability = 'available', updated_at = ?
            WHERE asset_id = ? AND location_kind = 'managed' AND deleted_at IS NULL`,
        );
        for (const assetId of assetIds) {
          const destination = destinationStatByAsset.get(assetId);
          if (!destination) throw new LibraryServiceError('ASSET_NOT_FOUND');
          const changed = updateAsset.run(
            targetParent.linkedFolderId,
            destination.relativePath,
            portablePathIdentity(destination.relativePath),
            destination.dev,
            destination.ino,
            committedAt,
            assetId,
          );
          if (changed.changes !== 1) {
            throw new LibraryServiceError('ASSET_NOT_FOUND', { reason: 'SOURCE_CHANGED' });
          }
          const ignored = this.linkedPathIsIgnored(destination.relativePath, linkedRules)
            || this.isExplicitlyIgnored(
              openLibrary,
              'linked',
              targetParent.linkedFolderId,
              destination.relativePath,
              'asset',
            );
          if (ignored) {
            openLibrary.connection.prepare(
              'INSERT OR REPLACE INTO linked_ignored_assets(asset_id, ignored_at) VALUES (?, ?)',
            ).run(assetId, committedAt);
          } else {
            openLibrary.connection.prepare('DELETE FROM linked_ignored_assets WHERE asset_id = ?').run(assetId);
          }
          this.syncAssetSearchContent(openLibrary.connection, assetId);
        }
        for (const row of [...descendantFolders, folder]) {
          const changed = openLibrary.connection.prepare(
            'DELETE FROM managed_folders WHERE folder_id = ?',
          ).run(row.folder_id);
          if (changed.changes !== 1) throw new LibraryServiceError('FOLDER_NOT_FOUND', { reason: 'SOURCE_CHANGED' });
        }
        manifest.phase = 'db-committed';
        openLibrary.connection.prepare(
          "UPDATE file_operations SET status = 'committed', manifest_json = ?, error_code = NULL, updated_at = ? WHERE operation_id = ?",
        ).run(JSON.stringify(manifest), committedAt, operationId);
      })();
      databaseCommitted = true;

      const linkedDirs = new Set(this.linkedDirectoryIndex(openLibrary).paths(targetParent.linkedFolderId));
      linkedDirs.add(destinationRelativePath);
      for (const entry of tree) {
        if (entry.kind === 'directory') {
          linkedDirs.add(path.posix.join(destinationRelativePath, entry.relativePath));
        }
      }
      this.linkedDirectoryIndex(openLibrary).replace(targetParent.linkedFolderId, [...linkedDirs]);
      this.syncLinkedGitignoreHiddenAssets(openLibrary);
      this.invalidateNavigationSummary(openLibrary);
      this.noteClientFilesystemMutation();
      this.emitClientAssetsChanged(input.libraryId, assetIds.length, true);

      // All data now belongs to the linked target. Remove the staged managed
      // source and marker before reporting success; if cleanup is interrupted,
      // the committed journal retries it on the next open.
      rmSync(sourceStagingPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      unlinkSync(path.join(destinationPath, markerName));
      this.removeOperation(operationPath);
      return {
        folderId: folder.folder_id,
        linkedFolderId: targetParent.linkedFolderId,
        relativePath: destinationRelativePath,
        movedAssetCount: assetIds.length,
        assetIds,
      };
    } catch (error) {
      if (databaseCommitted) {
        this.diagnose('folder.move-to-linked.committed-cleanup', error, {
          libraryId: input.libraryId,
          folderId: folder.folder_id,
          operationId,
        });
        throw serviceError(error, 'LIBRARY_NOT_WRITABLE');
      }
      let rollbackFailed = false;
      try {
        const sourceStagingPath = path.join(operationPath, manifest.sourceStagingPath);
        if (sourceStaged && existsSync(sourceStagingPath)) {
          if (existsSync(sourcePath)) throw new LibraryServiceError('LIBRARY_CORRUPT');
          this.renamePathWithWindowsRetry(sourceStagingPath, sourcePath);
          sourceStaged = false;
        }
      } catch (rollbackError) {
        rollbackFailed = true;
        this.diagnose('folder.move-to-linked.source-rollback', rollbackError, {
          libraryId: input.libraryId,
          folderId: folder.folder_id,
          operationId,
        });
      }
      try {
        if (destinationPublished && existsSync(destinationPath)) {
          const markerPath = path.join(destinationPath, markerName);
          if (readFileSync(markerPath, 'utf8') !== markerContent) {
            throw new LibraryServiceError('FOLDER_TRASH_RECOVERY_REQUIRED');
          }
          rmSync(destinationPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
          destinationPublished = false;
        }
        if (stagingCreated && existsSync(stagingPath)) {
          const markerPath = path.join(stagingPath, markerName);
          if (existsSync(markerPath)) {
            if (readFileSync(markerPath, 'utf8') !== markerContent) {
              throw new LibraryServiceError('FOLDER_TRASH_RECOVERY_REQUIRED');
            }
            rmSync(stagingPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
            stagingCreated = false;
          } else {
            // A crash between mkdir and the marker write can leave only this
            // operation's empty, UUID-named staging directory.
            rmdirSync(stagingPath);
            stagingCreated = false;
          }
        }
        if (operationRecorded && !rollbackFailed) {
          this.removeOperation(operationPath);
          openLibrary.connection.prepare(
            "UPDATE file_operations SET status = 'rolled_back', error_code = 'MOVE_APPLY_FAILED', updated_at = ? WHERE operation_id = ?",
          ).run(new Date().toISOString(), operationId);
        }
      } catch (rollbackError) {
        rollbackFailed = true;
        this.diagnose('folder.move-to-linked.destination-rollback', rollbackError, {
          libraryId: input.libraryId,
          folderId: folder.folder_id,
          operationId,
        });
      }
      if (rollbackFailed && operationRecorded) {
        openLibrary.connection.prepare(
          "UPDATE file_operations SET status = 'failed', error_code = 'FOLDER_TRASH_RECOVERY_REQUIRED', updated_at = ? WHERE operation_id = ?",
        ).run(new Date().toISOString(), operationId);
        throw new LibraryServiceError('FOLDER_TRASH_RECOVERY_REQUIRED', { cause: error });
      }
      if (error instanceof LibraryServiceError) throw error;
      throw serviceError(error, 'LIBRARY_NOT_WRITABLE');
    }
  },

  /** Drain in-flight preview reads before the managed tree is renamed. */
    async moveManagedFolderToLinkedAsync(this: LibraryServiceHost, 
    input: Parameters<LibraryServiceHost['moveManagedFolderToLinked']>[0],
  ): Promise<ReturnType<LibraryServiceHost['moveManagedFolderToLinked']>> {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    const subtree = this.collectManagedFolderSubtree(openLibrary, input.folderId);
    await this.drainActiveMediaJobsForAssets(openLibrary, subtree.assetIds);
    return this.moveManagedFolderToLinked(input);
  },

  /**
   * Clone a managed folder as a sibling (REQ-MENU-005 / Serpent-vgp).
   * Creates a new folder tree with fresh folder/asset identities; human
   * metadata + tags are cloned via copyAssets. Linked folders are refused.
   */
    cloneManagedFolder(this: LibraryServiceHost, input: {
    libraryId: string;
    folderId: string;
  }): {
    folder: ManagedFolderSummary;
    clonedFolderCount: number;
    clonedAssetCount: number;
  } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const { folder, descendantFolders, assetIds } =
      this.collectManagedFolderSubtree(openLibrary, input.folderId);

    const cloneName = this.availableSiblingFolderName(
      openLibrary,
      folder.parent_folder_id,
      folder.name,
    );
    const rootClone = this.createManagedFolder({
      libraryId: input.libraryId,
      name: cloneName,
      parentFolderId: folder.parent_folder_id ?? undefined,
    });

    const idMap = new Map<string, string>([[folder.folder_id, rootClone.folderId]]);
    // Create descendants shallow→deep so parents exist before children.
    const descendantsShallowFirst = [...descendantFolders].sort(
      (left, right) => left.relative_path.length - right.relative_path.length,
    );
    for (const descendant of descendantsShallowFirst) {
      const parentCloneId = descendant.parent_folder_id
        ? idMap.get(descendant.parent_folder_id)
        : undefined;
      if (!parentCloneId) {
        throw new LibraryServiceError('LIBRARY_CORRUPT');
      }
      const created = this.createManagedFolder({
        libraryId: input.libraryId,
        name: descendant.name,
        parentFolderId: parentCloneId,
      });
      idMap.set(descendant.folder_id, created.folderId);
    }

    // Direct assets of each source folder → matching clone folder.
    let clonedAssetCount = 0;
    const foldersToCopy = [folder, ...descendantsShallowFirst];
    for (const sourceFolder of foldersToCopy) {
      const targetFolderId = idMap.get(sourceFolder.folder_id);
      if (!targetFolderId) continue;
      const directAssetIds = openLibrary.connection
        .prepare(
          `SELECT asset_id FROM assets
            WHERE location_kind = 'managed'
              AND deleted_at IS NULL
              AND availability = 'available'
              AND managed_folder_id = ?`,
        )
        .all(sourceFolder.folder_id) as Array<{ asset_id: string }>;
      if (directAssetIds.length === 0) continue;
      const copied = this.copyAssets({
        libraryId: input.libraryId,
        assetIds: directAssetIds.map((row) => row.asset_id),
        targetFolderId,
        conflictStrategy: 'keep-both',
      });
      clonedAssetCount += copied.copiedCount;
    }

    // assetIds was collected for the whole subtree; unused beyond validation.
    void assetIds;

    return {
      folder: this.summarizeManagedFolderRowRecursive(openLibrary, {
        folder_id: rootClone.folderId,
        parent_folder_id: rootClone.parentFolderId,
        name: rootClone.name,
        relative_path: rootClone.relativePath,
        path_identity: portablePathIdentity(rootClone.relativePath),
      }),
      clonedFolderCount: idMap.size,
      clonedAssetCount,
    };
  },

  /**
   * Move managed folders under a new parent (REQ-MENU-005 / Serpent-vgp).
   * Rejects moves into self/descendant. Nested selections are collapsed to
   * outermost folders so a parent move does not double-move a child.
   */
    moveManagedFolders(this: LibraryServiceHost, input: {
    libraryId: string;
    folderIds: string[];
    targetParentFolderId: string | null;
    conflictStrategy?: 'keep-both' | 'skip';
  }): {
    movedCount: number;
    skippedCount: number;
    folders: ManagedFolderSummary[];
  } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    if (
      input.folderIds.length === 0 ||
      new Set(input.folderIds).size !== input.folderIds.length
    ) {
      throw new LibraryServiceError('INVALID_SELECTION');
    }
    const strategy = input.conflictStrategy ?? 'keep-both';
    const targetParent =
      input.targetParentFolderId === null
        ? null
        : (openLibrary.connection
            .prepare(
              'SELECT folder_id, relative_path FROM managed_folders WHERE folder_id = ?',
            )
            .get(input.targetParentFolderId) as
            | { folder_id: string; relative_path: string }
            | undefined);
    if (input.targetParentFolderId !== null && !targetParent) {
      throw new LibraryServiceError('FOLDER_NOT_FOUND');
    }

    const rows = sqliteAllInChunks<string, ManagedFolderRow>({
      connection: openLibrary.connection,
      values: input.folderIds,
      buildSql: (placeholders) =>
        `SELECT folder_id, parent_folder_id, name, relative_path, path_identity, created_at
           FROM managed_folders
          WHERE folder_id IN (${placeholders})`,
    });
    if (rows.length !== input.folderIds.length) {
      throw new LibraryServiceError('FOLDER_NOT_FOUND');
    }

    // Drop folders that are descendants of another selected folder.
    const selected = rows.filter(
      (row) =>
        !rows.some(
          (other) =>
            other.folder_id !== row.folder_id &&
            (row.relative_path === other.relative_path ||
              row.relative_path.startsWith(`${other.relative_path}/`)),
        ),
    );

    let movedCount = 0;
    let skippedCount = 0;
    const moved: ManagedFolderSummary[] = [];

    for (const row of selected) {
      // Moving onto the current parent is a no-op skip.
      const currentParent = row.parent_folder_id;
      if (
        (currentParent === null && input.targetParentFolderId === null) ||
        currentParent === input.targetParentFolderId
      ) {
        skippedCount += 1;
        continue;
      }

      // Refuse move into self or descendant.
      if (input.targetParentFolderId !== null) {
        const targetRelative = targetParent!.relative_path;
        if (
          targetRelative === row.relative_path ||
          targetRelative.startsWith(`${row.relative_path}/`)
        ) {
          throw new LibraryServiceError('FOLDER_NAME_CONFLICT');
        }
      }

      const destParentRelative = targetParent?.relative_path ?? '';
      let destName = row.name;
      let destRelative = destParentRelative
        ? path.posix.join(destParentRelative, destName)
        : destName;
      let destIdentity = portablePathIdentity(destRelative);

      const conflict =
        openLibrary.connection
          .prepare(
            'SELECT folder_id FROM managed_folders WHERE path_identity = ? AND folder_id != ?',
          )
          .get(destIdentity, row.folder_id) ??
        openLibrary.connection
          .prepare(
            `SELECT asset_id FROM assets
              WHERE path_identity = ? AND location_kind = 'managed' AND deleted_at IS NULL`,
          )
          .get(destIdentity);

      if (conflict) {
        if (strategy === 'skip') {
          skippedCount += 1;
          continue;
        }
        destName = this.availableSiblingFolderName(
          openLibrary,
          input.targetParentFolderId,
          row.name,
        );
        destRelative = destParentRelative
          ? path.posix.join(destParentRelative, destName)
          : destName;
        destIdentity = portablePathIdentity(destRelative);
      }

      const sourcePath = this.folderPath(openLibrary, row.relative_path);
      if (!realDirectoryExists(sourcePath)) {
        throw new LibraryServiceError('FOLDER_NOT_FOUND', {
          reason: 'SOURCE_NOT_FOUND',
        });
      }
      if (this.portableDiskDestination(openLibrary, destRelative)) {
        if (strategy === 'skip') {
          skippedCount += 1;
          continue;
        }
        destName = this.availableSiblingFolderName(
          openLibrary,
          input.targetParentFolderId,
          row.name,
        );
        destRelative = destParentRelative
          ? path.posix.join(destParentRelative, destName)
          : destName;
        destIdentity = portablePathIdentity(destRelative);
      }
      const finalDestination = this.folderPath(openLibrary, destRelative);

      const oldRelativePath = row.relative_path;
      const now = new Date().toISOString();
      let renamed = false;
      this.cancelReconciliationForClientMutation(input.libraryId);
      this.noteClientFilesystemMutation();
      try {
        this.renamePathWithWindowsRetry(sourcePath, finalDestination);
        renamed = true;
        openLibrary.connection.transaction(() => {
          const changed = openLibrary.connection
            .prepare(
              `UPDATE managed_folders
                  SET parent_folder_id = ?, name = ?, relative_path = ?, path_identity = ?
                WHERE folder_id = ?`,
            )
            .run(
              input.targetParentFolderId,
              destName,
              destRelative,
              destIdentity,
              row.folder_id,
            );
          if (changed.changes !== 1) {
            throw new LibraryServiceError('FOLDER_NOT_FOUND', {
              reason: 'SOURCE_CHANGED',
            });
          }

          const prefixLength = [...oldRelativePath].length + 1;
          const oldPrefix = `${oldRelativePath}/`;
          const oldPrefixUpperBound = `${oldRelativePath}${String.fromCharCode('/'.charCodeAt(0) + 1)}`;
          const descendantFolders = openLibrary.connection
            .prepare(
              `SELECT folder_id, relative_path FROM managed_folders
                WHERE relative_path >= ? AND relative_path < ?
                  AND substr(relative_path, 1, ?) = ?`,
            )
            .all(oldPrefix, oldPrefixUpperBound, prefixLength, oldPrefix) as Array<{
              folder_id: string;
              relative_path: string;
            }>;
          const updateDescendant = openLibrary.connection.prepare(
            `UPDATE managed_folders
                SET relative_path = ?, path_identity = ?
              WHERE folder_id = ?`,
          );
          for (const descendant of descendantFolders) {
            const rewritten =
              destRelative +
              descendant.relative_path.slice(oldRelativePath.length);
            updateDescendant.run(
              rewritten,
              portablePathIdentity(rewritten),
              descendant.folder_id,
            );
          }

          // Range predicate [oldRelativePath + '/', oldRelativePath + '0') hits
          // `assets_managed_relative_unique` / `assets_active_name_idx` instead
          // of scanning all 100k rows.
          const subtreeAssets = openLibrary.connection
            .prepare(
              `SELECT asset_id, relative_file_path, deleted_at FROM assets
                WHERE location_kind = 'managed'
                  AND relative_file_path >= ? AND relative_file_path < ?`,
            )
            .all(oldPrefix, oldPrefixUpperBound) as Array<{
              asset_id: string;
              relative_file_path: string;
              deleted_at: string | null;
            }>;
          const updateAsset = openLibrary.connection.prepare(
            `UPDATE assets
                SET relative_file_path = ?, path_identity = ?, updated_at = ?
              WHERE asset_id = ?`,
          );
          const searchPathUpdater = createSearchIndexPathUpdater(
            openLibrary.connection,
            (id) => this.syncAssetSearchContent(openLibrary.connection, id),
          );
          for (const asset of subtreeAssets) {
            const rewritten =
              destRelative +
              asset.relative_file_path.slice(oldRelativePath.length);
            updateAsset.run(
              rewritten,
              portablePathIdentity(rewritten),
              now,
              asset.asset_id,
            );
            if (asset.deleted_at === null) {
              searchPathUpdater.updatePathOnly(asset.asset_id, rewritten);
            }
          }

          // Direct children whose path is exactly under the old folder but
          // matched via managed_folder_id when relative path uses the folder.
          // The substr prefix match already covers `oldRelativePath/` assets;
          // also cover the rare case of the folder path itself never holding
          // an asset file named equal to the folder.
        })();
      } catch (error) {
        if (renamed) {
          try {
            this.renamePathWithWindowsRetry(finalDestination, sourcePath);
          } catch (rollbackError) {
            this.diagnose('folder.move.rollback', rollbackError, {
              libraryId: input.libraryId,
              folderId: row.folder_id,
            });
          }
        }
        if (isMissingPathError(error)) {
          throw new LibraryServiceError('FOLDER_NOT_FOUND', {
            reason: 'SOURCE_NOT_FOUND',
            cause: error,
          });
        }
        const errno = this.errnoCodeForLog(error);
        this.diagnose('folder.move.failed', error, {
          libraryId: input.libraryId,
          folderId: row.folder_id,
          targetParentFolderId: input.targetParentFolderId,
          ...(errno ? { errno } : {}),
        });
        throw serviceError(error, 'LIBRARY_NOT_WRITABLE');
      }

      movedCount += 1;
      moved.push(
        this.summarizeManagedFolderRowRecursive(openLibrary, {
          ...row,
          parent_folder_id: input.targetParentFolderId,
          name: destName,
          relative_path: destRelative,
          path_identity: destIdentity,
        }),
      );
    }

    this.emitClientAssetsChanged(input.libraryId, movedCount, true);
    return { movedCount, skippedCount, folders: moved };
  },

  /** Worker entry point: drain active media decoders before moving directories. */
    async moveManagedFoldersAsync(this: LibraryServiceHost, 
    input: Parameters<LibraryServiceHost['moveManagedFolders']>[0],
  ): Promise<ReturnType<LibraryServiceHost['moveManagedFolders']>> {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    const assetIds = new Set<string>();
    for (const folderId of input.folderIds) {
      const exists = openLibrary.connection
        .prepare('SELECT folder_id FROM managed_folders WHERE folder_id = ?')
        .get(folderId);
      if (!exists) continue;
      for (const assetId of this.collectManagedFolderSubtree(openLibrary, folderId).assetIds) {
        assetIds.add(assetId);
      }
    }
    if (assetIds.size > 0) {
      await this.drainActiveMediaJobsForAssets(openLibrary, [...assetIds]);
    }
    return this.moveManagedFolders(input);
  },

  /** Sibling folder name that does not collide on disk or in the DB. */
    availableSiblingFolderName(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    parentFolderId: string | null,
    baseName: string,
  ): string {
    const parentRelative =
      parentFolderId === null
        ? ''
        : (
            openLibrary.connection
              .prepare(
                'SELECT relative_path FROM managed_folders WHERE folder_id = ?',
              )
              .get(parentFolderId) as { relative_path: string } | undefined
          )?.relative_path;
    if (parentFolderId !== null && parentRelative === undefined) {
      throw new LibraryServiceError('FOLDER_NOT_FOUND');
    }

    const candidates = [`${baseName} copy`];
    for (let index = 2; index < 10_000; index += 1) {
      candidates.push(`${baseName} copy ${index}`);
    }
    for (const candidate of candidates) {
      let name: string;
      try {
        name = normalizeFolderName(candidate);
      } catch {
        continue;
      }
      const relativePath = parentRelative
        ? path.posix.join(parentRelative, name)
        : name;
      const identity = portablePathIdentity(relativePath);
      const databaseConflict =
        openLibrary.connection
          .prepare(
            'SELECT folder_id FROM managed_folders WHERE path_identity = ?',
          )
          .get(identity) ??
        openLibrary.connection
          .prepare(
            `SELECT asset_id FROM assets
              WHERE path_identity = ? AND location_kind = 'managed' AND deleted_at IS NULL`,
          )
          .get(identity);
      if (databaseConflict) continue;
      if (this.portableDiskDestination(openLibrary, relativePath)) continue;
      return name;
    }
    throw new LibraryServiceError('FOLDER_ALREADY_EXISTS');
  },

  /**
   * Clarification #7 / Serpent-ekj: trash a managed folder (empty or not).
   * All active managed assets in the subtree move to the app trash; folder
   * rows and the real Assets/ directory tree are then removed. Restoring
   * assets falls back to the library root when the original folder is gone.
   */
    trashManagedFolder(this: LibraryServiceHost, input: {
    libraryId: string;
    folderId: string;
    /** Batch trash reserves these ids before execution so an open history
     * group has complete inverse recipes even if the Worker is interrupted. */
    operationId?: string;
    tombstoneIds?: readonly string[];
  }): {
    trashedAssetCount: number;
    removedFolderCount: number;
    tombstoneIds: string[];
    rootTombstoneId: string;
  } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    const existingTombstones = openLibrary.connection.prepare(
      `SELECT tombstone_id, relative_path FROM trashed_managed_folders
        WHERE folder_id = ? ORDER BY length(relative_path) ASC`,
    ).all(input.folderId) as Array<{ tombstone_id: string; relative_path: string }>;
    if (existingTombstones.length > 0) {
      const root = existingTombstones[0]!;
      return {
        trashedAssetCount: 0,
        removedFolderCount: existingTombstones.length,
        tombstoneIds: existingTombstones.map((row) => row.tombstone_id),
        rootTombstoneId: root.tombstone_id,
      };
    }

    const { folder, descendantFolders, assetIds } = this.collectManagedFolderSubtree(openLibrary, input.folderId);
    const folderOperationId = randomUUID();
    const operationsRoot = this.assertSafeOperationsRoot(openLibrary.summary.libraryPath);
    const operationPath = path.join(operationsRoot, folderOperationId);
    const stagedTreePath = path.join(operationPath, 'folder-tree');
    const trashedAt = new Date().toISOString();
    const tombstoneFolders = [...descendantFolders, folder];
    const tombstoneIds = tombstoneFolders.map((row, index) => input.tombstoneIds?.[index] ?? randomUUID());
    if (tombstoneIds.length !== tombstoneFolders.length || tombstoneIds.some((id) => !UUID.test(id))) {
      throw new LibraryServiceError('LIBRARY_CORRUPT');
    }
    const rootTombstoneId = tombstoneIds.at(-1);
    if (!rootTombstoneId) throw new LibraryServiceError('LIBRARY_CORRUPT');
    const assetOperationId = assetIds.length > 0 ? (input.operationId ?? randomUUID()) : null;
    const manifest: ManagedFolderTrashOperationManifest = {
      assetIds: [...assetIds],
      assetOperationId,
      folder: {
        folderId: folder.folder_id,
        name: folder.name,
        parentFolderId: folder.parent_folder_id,
        pathIdentity: portablePathIdentity(folder.relative_path),
        relativePath: folder.relative_path,
      },
      descendants: descendantFolders.map((row) => ({
        folderId: row.folder_id,
        name: row.name,
        parentFolderId: row.parent_folder_id,
        pathIdentity: portablePathIdentity(row.relative_path),
        relativePath: row.relative_path,
      })),
      kind: 'folder-trash',
      phase: 'prepared',
      tombstones: tombstoneFolders.map((row, index) => {
        const parentRelativePath = path.posix.dirname(row.relative_path);
        return {
          folderId: row.folder_id,
          name: row.name,
          parentRelativePath: parentRelativePath === '.' ? null : parentRelativePath,
          relativePath: row.relative_path,
          tombstoneId: tombstoneIds[index]!,
          trashedAssetCount: 0,
        };
      }),
      trashedAt,
      version: 7,
    };

    let tombstonesWritten = false;
    let folderTreeStaged = false;
    let folderRowsRemoved = false;
    try {
      mkdirSync(operationPath, { recursive: true });
      openLibrary.connection.prepare(
        `INSERT INTO file_operations
           (operation_id, kind, status, manifest_json, error_code, created_at, updated_at)
         VALUES (?, 'folder-trash', 'preparing', ?, NULL, ?, ?)`,
      ).run(folderOperationId, JSON.stringify(manifest), trashedAt, trashedAt);
      this.failAt('crash-folder-trash-before-assets');

      let trashedAssetCount = 0;
      if (assetIds.length > 0) {
        const result = this.trashAssets({
          libraryId: input.libraryId,
          assetIds,
          allowExplicitlyIgnored: true,
          operationId: assetOperationId!,
        });
        trashedAssetCount = result.trashedCount;
      }
      for (const tombstone of manifest.tombstones) {
        const count = openLibrary.connection.prepare(
          `SELECT COUNT(*) AS count FROM assets
            WHERE deleted_at IS NOT NULL AND trashed_from_folder_id = ?`,
        ).get(tombstone.folderId) as { count: number };
        tombstone.trashedAssetCount = count.count;
      }
      manifest.phase = 'assets-trashed';
      openLibrary.connection.prepare(
        "UPDATE file_operations SET status = 'applying', manifest_json = ?, updated_at = ? WHERE operation_id = ?",
      ).run(JSON.stringify(manifest), new Date().toISOString(), folderOperationId);
      this.failAt('crash-folder-trash-after-assets');

      openLibrary.connection.transaction(() => {
        const insert = openLibrary.connection.prepare(
          `INSERT INTO trashed_managed_folders
             (tombstone_id, folder_id, relative_path, name, parent_relative_path,
              trashed_at, trashed_asset_count)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const tombstone of manifest.tombstones) {
          insert.run(
            tombstone.tombstoneId,
            tombstone.folderId,
            tombstone.relativePath,
            tombstone.name,
            tombstone.parentRelativePath,
            trashedAt,
            tombstone.trashedAssetCount,
          );
          // Bind before deleting managed_folders rows (FK would null folder_id).
          openLibrary.connection
            .prepare(
              `UPDATE assets
                  SET trashed_from_tombstone_id = ?
                WHERE deleted_at IS NOT NULL
                  AND trashed_from_folder_id = ?`,
            )
            .run(tombstone.tombstoneId, tombstone.folderId);
        }
      })();
      tombstonesWritten = true;
      manifest.phase = 'tombstones-written';
      openLibrary.connection.prepare(
        'UPDATE file_operations SET manifest_json = ?, updated_at = ? WHERE operation_id = ?',
      ).run(JSON.stringify(manifest), new Date().toISOString(), folderOperationId);
      this.failAt('crash-folder-trash-after-tombstones');

      const directoryPath = this.folderPath(openLibrary, folder.relative_path);
      if (existsSync(directoryPath)) {
        mkdirSync(path.dirname(stagedTreePath), { recursive: true });
        // Windows: the folder rename fails with EPERM/EBUSY while the folder
        // (or a child) is held open — Explorer, Defender scan, a player.
        // Retry transient locks briefly; a persistent lock falls through to
        // the typed error below, surfaced to the user as FILE_BUSY.
        renamePathWithRetry(directoryPath, stagedTreePath);
      }
      folderTreeStaged = true;
      manifest.phase = 'filesystem-staged';
      openLibrary.connection.prepare(
        'UPDATE file_operations SET manifest_json = ?, updated_at = ? WHERE operation_id = ?',
      ).run(JSON.stringify(manifest), new Date().toISOString(), folderOperationId);
      this.failAt('crash-folder-trash-after-filesystem');

      openLibrary.connection.transaction(() => {
        const remove = openLibrary.connection.prepare('DELETE FROM managed_folders WHERE folder_id = ?');
        for (const row of [...descendantFolders, folder]) {
          if (remove.run(row.folder_id).changes !== 1) {
            throw new LibraryServiceError('FOLDER_NOT_FOUND', { reason: 'SOURCE_CHANGED' });
          }
        }
      })();
      folderRowsRemoved = true;
      manifest.phase = 'db-committed';
      openLibrary.connection.prepare(
        "UPDATE file_operations SET status = 'committed', manifest_json = ?, updated_at = ? WHERE operation_id = ?",
      ).run(JSON.stringify(manifest), new Date().toISOString(), folderOperationId);
      try {
        this.removeOperation(operationPath);
      } catch (cleanupError) {
        // The tombstones, asset trash and folder staging all committed — a
        // lingering handle on a staged file (Defender scan, Explorer) must
        // not turn a successful trash into a reported failure. A committed
        // operation directory is safe to retain; reopen recovery sweeps it.
        this.diagnose('folder.trash.committed-cleanup', cleanupError, {
          libraryId: input.libraryId,
          folderId: input.folderId,
          operationId: folderOperationId,
        });
      }
      const removedFolderCount = tombstoneFolders.length;
      return { trashedAssetCount, removedFolderCount, tombstoneIds, rootTombstoneId };
    } catch (error) {
      if (error instanceof SimulatedCrashError) {
        throw new LibraryServiceError('LIBRARY_NOT_WRITABLE', { cause: error });
      }
      if (folderRowsRemoved) {
        // SQLite has already committed the row removal. Do not attempt to
        // recreate asset paths from a missing managed folder; retain the
        // journal so the next open can finish the committed side safely.
        openLibrary.connection.prepare(
          "UPDATE file_operations SET status = 'failed', error_code = 'FOLDER_TRASH_RECOVERY_REQUIRED', updated_at = ? WHERE operation_id = ?",
        ).run(new Date().toISOString(), folderOperationId);
        throw serviceError(error, 'LIBRARY_NOT_WRITABLE');
      }
      let compensationFailed = false;
      try {
        if (folderTreeStaged && !folderRowsRemoved && existsSync(stagedTreePath)) {
          const originalPath = this.folderPath(openLibrary, folder.relative_path);
          if (!existsSync(originalPath)) renameSync(stagedTreePath, originalPath);
        }
        if (tombstonesWritten) {
          openLibrary.connection.transaction(() => {
            sqliteRunInChunks({
              connection: openLibrary.connection,
              values: tombstoneIds,
              buildSql: (placeholders) =>
                `DELETE FROM trashed_managed_folders WHERE tombstone_id IN (${placeholders})`,
            });
          })();
        }
        if (assetOperationId) {
          const operation = openLibrary.connection.prepare(
            'SELECT status, error_code FROM file_operations WHERE operation_id = ?',
          ).get(assetOperationId) as { status: string; error_code: string | null } | undefined;
          if (operation?.status === 'committed' && operation.error_code === null) {
            this.undoTrashAssets({
              libraryId: input.libraryId,
              operationId: assetOperationId,
              requireAll: true,
            });
          }
        }
        openLibrary.connection.prepare(
          "UPDATE file_operations SET status = 'rolled_back', error_code = 'FOLDER_TRASH_APPLY_FAILED', updated_at = ? WHERE operation_id = ?",
        ).run(new Date().toISOString(), folderOperationId);
        this.removeOperation(operationPath);
      } catch (rollbackError) {
        compensationFailed = true;
        this.diagnose('folder.trash.rollback', rollbackError, {
          libraryId: input.libraryId,
          folderId: input.folderId,
          operationId: folderOperationId,
        });
      }
      if (compensationFailed) {
        openLibrary.connection.prepare(
          "UPDATE file_operations SET status = 'failed', error_code = 'FOLDER_TRASH_RECOVERY_REQUIRED', updated_at = ? WHERE operation_id = ?",
        ).run(new Date().toISOString(), folderOperationId);
      }
      /*
       * The journal is the source of truth if compensation itself fails. The
       * caller still receives the original typed error; reopen will retry the
       * folder operation rather than exposing a stale history entry.
       */
      throw serviceError(error, 'LIBRARY_NOT_WRITABLE');
    }
  },

  /**
   * UI/Worker entry point. Folder trash is synchronous for the in-process
   * service tests and history recipe executor, but the real Worker awaits
   * media cancellation so Windows decoder handles are released before rename.
   */
    async trashManagedFolderAsync(this: LibraryServiceHost, input: Parameters<LibraryServiceHost['trashManagedFolder']>[0]): Promise<ReturnType<LibraryServiceHost['trashManagedFolder']>> {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    const subtree = this.collectManagedFolderSubtree(openLibrary, input.folderId);
    await this.cancelMediaJobsForAssets(openLibrary, subtree.assetIds);
    return this.trashManagedFolder(input);
  },

  async trashSelectionAsync(this: LibraryServiceHost, input: Parameters<LibraryServiceHost['trashSelection']>[0]): Promise<ReturnType<LibraryServiceHost['trashSelection']>> {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    const assetIds = new Set(input.assetIds);
    for (const folderId of input.folderIds) {
      for (const assetId of this.collectManagedFolderSubtree(openLibrary, folderId).assetIds) assetIds.add(assetId);
    }
    await this.cancelMediaJobsForAssets(openLibrary, [...assetIds]);
    return this.trashSelection(input);
  },

  /**
   * Clarification #7 / Serpent-ekj: permanently delete a managed folder and
   * every active managed asset in its subtree from disk. Irreversible.
   */
    deleteManagedFolderFromDisk(this: LibraryServiceHost, input: {
    libraryId: string;
    folderId: string;
  }): { deletedAssetCount: number; removedFolderCount: number } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    const { folder, descendantFolders, assetIds } =
      this.collectManagedFolderSubtree(openLibrary, input.folderId);

    let deletedAssetCount = 0;
    if (assetIds.length > 0) {
      deletedAssetCount = this.deleteActiveManagedAssetsFromDisk(
        openLibrary,
        assetIds,
      );
    }

    const removedFolderCount = this.removeManagedFolderRowsAndDirectory(
      openLibrary,
      folder,
      descendantFolders,
    );
    return { deletedAssetCount, removedFolderCount };
  },

  /**
   * Hard-delete entry point used by the Worker request handler.  Media
   * generators can still have a decoder process reading a managed source
   * while the UI asks for deletion.  Cancel those jobs and wait for their
   * finally blocks before touching the source paths; otherwise Windows can
   * report the transient handle as a misleading permission failure.
   */
    async deleteManagedFolderFromDiskAsync(this: LibraryServiceHost, input: {
    libraryId: string;
    folderId: string;
  }): Promise<{ deletedAssetCount: number; removedFolderCount: number }> {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    const { folder, descendantFolders, assetIds } =
      this.collectManagedFolderSubtree(openLibrary, input.folderId);
    await this.cancelMediaJobsForAssets(openLibrary, assetIds);
    const deletedAssetCount =
      assetIds.length === 0
        ? 0
        : await this.deleteActiveManagedAssetsFromDiskWithProgress(
            input.libraryId,
            openLibrary,
            assetIds,
          );
    const removedFolderCount = await this.removeManagedFolderRowsAndDirectoryAsync(
      openLibrary,
      folder,
      descendantFolders,
    );
    return { deletedAssetCount, removedFolderCount };
  },

  /**
   * Delete only genuinely empty managed folders.  This intentionally does not
   * recurse and does not enter the application trash: automation callers use
   * it for cleanup after an import, so an asset row, child folder, or even an
   * unmanaged file left on disk makes the whole request fail safely.
   */
    deleteEmptyManagedFolders(this: LibraryServiceHost, input: {
    libraryId: string;
    folderIds: string[];
  }): { deletedFolderIds: string[] } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    const folderIds = [...new Set(input.folderIds)];
    if (folderIds.length === 0) throw new LibraryServiceError('FOLDER_NOT_FOUND');

    const rows = sqliteAllInChunks<string, { folder_id: string; relative_path: string }>({
      connection: openLibrary.connection,
      values: folderIds,
      buildSql: (placeholders) =>
        // Serpent review: managed_folders lives inside the per-library DB —
        // there is no library_id column (the table is already library-scoped).
        `SELECT folder_id, relative_path
           FROM managed_folders
          WHERE folder_id IN (${placeholders})`,
    });
    if (rows.length !== folderIds.length) throw new LibraryServiceError('FOLDER_NOT_FOUND');

    const childCount = openLibrary.connection.prepare(
      'SELECT COUNT(*) AS count FROM managed_folders WHERE parent_folder_id = ?',
    );
    const assetCount = openLibrary.connection.prepare(
      `SELECT COUNT(*) AS count FROM assets
         WHERE managed_folder_id = ? AND location_kind = 'managed'`,
    );

    // Phase 1: validate EVERY target (children / assets / directory present
    // and empty) before touching anything — a batch with one non-empty folder
    // is rejected wholesale, nothing is deleted.
    const targetPaths: Array<{ folderId: string; directoryPath: string }> = [];
    for (const row of rows) {
      const children = childCount.get(row.folder_id) as { count: number };
      const assets = assetCount.get(row.folder_id) as { count: number };
      const directoryPath = this.folderPath(openLibrary, row.relative_path);
      if (children.count !== 0 || assets.count !== 0 || !realDirectoryExists(directoryPath)) {
        throw new LibraryServiceError(
          !realDirectoryExists(directoryPath) ? 'FOLDER_NOT_FOUND' : 'FOLDER_NOT_EMPTY',
        );
      }
      targetPaths.push({ folderId: row.folder_id, directoryPath });
    }

    // Phase 2: delete. rmdir (not recursive rm) is the final guard against
    // files created by an external process after validation; each rmdir is
    // paired with its DB row delete so a mid-batch failure leaves removed
    // folders consistent on disk and in the DB (refresh reconciles the rest).
    const removed: Array<{ folderId: string; directoryPath: string }> = [];
    for (const target of targetPaths) {
      try {
        rmdirSync(target.directoryPath);
        removed.push(target);
      } catch (error) {
        for (const done of removed) {
          try {
            mkdirSync(done.directoryPath);
          } catch {
            // Disk restore is best-effort; the DB row is kept below.
          }
        }
        if (isMissingPathError(error)) throw new LibraryServiceError('FOLDER_NOT_FOUND', { cause: error });
        const code = typeof error === 'object' && error !== null && 'code' in error
          ? (error as { code?: unknown }).code
          : undefined;
        if (code === 'ENOTEMPTY' || code === 'EEXIST') {
          throw new LibraryServiceError('FOLDER_NOT_EMPTY', { cause: error });
        }
        throw serviceError(error, 'LIBRARY_NOT_WRITABLE');
      }
    }

    try {
      openLibrary.connection.transaction(() => {
        const remove = openLibrary.connection.prepare(
          'DELETE FROM managed_folders WHERE folder_id = ?',
        );
        for (const folderId of folderIds) {
          if (remove.run(folderId).changes !== 1) {
            throw new LibraryServiceError('FOLDER_NOT_FOUND');
          }
        }
      })();
    } catch (error) {
      // A database failure after rmdir leaves only empty directories absent;
      // refresh can reconcile the index. Preserve the primary typed error.
      throw serviceError(error, 'LIBRARY_NOT_WRITABLE');
    }
    return { deletedFolderIds: folderIds };
  },
};
