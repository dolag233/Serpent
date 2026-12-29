import { linkedDirectoryCovers, prepareLinkedCovers, type LinkedCovers } from './folder-tree-projection-service';
import { type DatabaseConnection, LibraryServiceError, type ManagedFolderRow, type OpenLibrary } from '../infra/domain-models-and-errors';
import { commitReplacingFolderCoverFiles, folderCoverAbsolutePath, folderCoverMimeType, folderCoverStoredExtension, installFolderCoverFile, listStaleFolderCoverFiles, removeFolderCoverFile } from '../../folder-custom-cover';
import { linkedChildrenByParent } from '../../linked-asset-path-projection';
import { parentLinkedRelativePath, encodeLinkedVirtualFolderId, linkedAssetIsUnderDirectory, linkedDirectoryName, parseLinkedVirtualFolderId } from '../../../shared/linked-folder-tree';
import { columnsFor, hasTable } from '../../lenient-columns';
import { sqliteAllInChunks } from '../../sqlite-in';
import { FOLDER_NAVIGATION_COVER_CAP, type LibraryNavigationSummary } from '../../../shared/library-navigation';
import { buildCatalogAssetVisibilityPredicates, countCatalogNavigationAssets } from '../../catalog-read';
import { SingleFlightRead } from '../../single-flight-read';
import { navigationCheckpoint, sha256FileAtPath } from '../infra/process-and-fs-runtime';
import { NavigationReadMetrics } from '../../navigation-read-metrics';
import { singleDisplayArtifactJoin, sourceDimensionColumnsSql } from '../infra/media-and-url-utils';
import { isLibraryRootFolderId } from '../../../shared/library-root-folder';
import { resolveSourceDirectRoute } from '../../../shared/asset-preview';
import { LibraryServiceState } from '../service-core';
import path from 'node:path';
import { rollupDirectFolderCounts } from '../../../shared/filtered-folder-counts';
import type { DuplicateAssetGroup, DuplicateAssetItem, FolderDuplicatesResult } from '../../../shared/protocol/responses';
import type { FilterClause, FolderBrowseEntry } from '../../../shared/asset-types';
import type { LibraryServiceHost } from '../service-host';

export interface NavigationDuplicatesPublic {
  setFolderCustomCovers(input: {
    libraryId: string;
    folderIds: readonly string[];
    sourcePath: string;
  }): { folderIds: string[]; hasCustomCover: true };
  setFolderCustomCoverFromAsset(input: {
    libraryId: string;
    folderIds: readonly string[];
    assetId: string;
  }): { folderIds: string[]; hasCustomCover: true };
  clearFolderCustomCovers(input: {
    libraryId: string;
    folderIds: readonly string[];
  }): { folderIds: string[]; hasCustomCover: false };
  resolveFolderCustomCover(input: {
    libraryId: string;
    folderId: string;
  }): { absolutePath: string; mimeType: string } | null;
  getLibraryNavigationSummary(input: {
    libraryId: string;
    showIgnored?: boolean;
    includeTrashedFolders?: boolean;
  }): LibraryNavigationSummary;
  getLibraryNavigationSummaryAsync(input: {
    libraryId: string;
    showIgnored?: boolean;
    includeTrashedFolders?: boolean;
  }): Promise<LibraryNavigationSummary>;
  folderIndexedByteSizes(input: {
    libraryId: string;
    refs: Array<{ locationKind: 'managed' | 'linked'; folderId: string }>;
  }): Array<{ folderId: string; byteSize: number }>;
  findDuplicateAssetsAsync(input: {
    libraryId: string;
    folderId: string | null;
    showIgnored?: boolean;
  }): Promise<FolderDuplicatesResult>;
  filteredFolderCounts(input: {
    libraryId: string;
    filters?: FilterClause[] | null;
    showIgnored?: boolean;
  }): {
    all: number;
    root: number;
    folders: Array<{ folderId: string; count: number }>;
  };
  listFolderBrowseEntriesAsync(input: {
    libraryId: string; parentFolderId: string | null; showIgnored?: boolean;
  }): Promise<FolderBrowseEntry[]>;
  folderEntriesByRefsAsync(input: {
    libraryId: string; refs: Array<{ locationKind: 'managed' | 'linked'; folderId: string }>;
  }): Promise<FolderBrowseEntry[]>;
  listFolderBrowseEntries(input: {
    libraryId: string;
    parentFolderId: string | null;
    showIgnored?: boolean;
  }, preparedPaths?: ReadonlyMap<string, string[]>, preparedCovers?: LinkedCovers): FolderBrowseEntry[];
  folderEntriesByRefs(input: {
    libraryId: string;
    refs: Array<{ locationKind: 'managed' | 'linked'; folderId: string }>;
  }, preparedPaths?: ReadonlyMap<string, string[]>, preparedCovers?: ReadonlyMap<string, LinkedCovers>): FolderBrowseEntry[];
}

export interface NavigationDuplicatesInternal {
  assertFolderCoverTarget(openLibrary: OpenLibrary, folderId: string): void;
  scheduleOrphanFolderCoverSweep(openLibrary: OpenLibrary): void;
  sweepOrphanFolderCovers(openLibrary: OpenLibrary): void;
  folderCoverIndexCacheKey(openLibrary: OpenLibrary): string;
  folderCustomCoverRows(openLibrary: OpenLibrary, folderIds?: readonly string[]): Array<{
    folder_key: string;
    relative_name: string;
    updated_at: string;
    cover_asset_id: string | null;
    current_revision_id: string | null;
    deleted_at: string | null;
    relative_file_path: string | null;
    artifact_id: string | null;
  }>;
  coverIndexFromRows(rows: ReturnType<LibraryServiceHost['folderCustomCoverRows']>): Map<string, {
    token: string;
    assetId?: string;
    artifactId?: string;
    revisionId?: string;
  }>;
  loadFolderCustomCoverIndex(openLibrary: OpenLibrary, folderIds?: readonly string[]): Map<string, {
    token: string;
    assetId?: string;
    artifactId?: string;
    revisionId?: string;
  }>;
  listFolderNavigationCovers(openLibrary: OpenLibrary): LibraryNavigationSummary['folderCovers'];
  withCustomFolderCovers(openLibrary: OpenLibrary, entries: FolderBrowseEntry[]): FolderBrowseEntry[];
  countNavigationAssets(input: {
    libraryId: string;
    scope: 'all' | 'root' | 'trash';
    showIgnored: boolean;
  }): number;
  catalogTableHasRows(connection: DatabaseConnection, table: 'explicit_ignored_paths' | 'gitignore_ignored_paths' | 'linked_ignored_assets' | 'asset_sequence_frames'): boolean;
  invalidateInMemoryCatalogCaches(openLibrary: OpenLibrary): void;
  effectiveBrowseCacheFence(openLibrary: OpenLibrary): number | undefined;
  catalogVisibilityPresence(openLibrary: OpenLibrary): {
    explicitIgnored: boolean;
    gitignoreIgnored: boolean;
    linkedIgnored: boolean;
    sequenceFrames: boolean;
  };
  tryGetBrowseChangeSequence(openLibrary: OpenLibrary): number | undefined;
  navigationReadCheckpoint(libraryId: string, expectedLibrary: OpenLibrary): () => Promise<void>;
  buildLibraryNavigationSummaryAsync(input: {
    libraryId: string;
    showIgnored?: boolean;
    includeTrashedFolders?: boolean;
  }, expectedLibrary: OpenLibrary): Promise<LibraryNavigationSummary>;
  managedFolderIndexedByteTotals(openLibrary: OpenLibrary): Map<string, number>;
}

function linkedCoverScopes(refs: readonly { locationKind: string; folderId: string }[]) {
  const scopes = new Map<string, string>();
  for (const ref of refs) {
    if (ref.locationKind !== 'linked') continue;
    const virtual = parseLinkedVirtualFolderId(ref.folderId);
    const root = virtual?.linkedFolderId ?? ref.folderId;
    const directory = virtual?.relativePath ?? '';
    let common = scopes.get(root) ?? directory;
    while (common && common !== directory && !directory.startsWith(common + '/')) {
      common = parentLinkedRelativePath(common) ?? '';
    }
    scopes.set(root, common);
  }
  return scopes;
}

export const navigationDuplicatesDomain: NavigationDuplicatesPublic & NavigationDuplicatesInternal & ThisType<LibraryServiceHost> = {
  /**
   * Copy a chosen image into the library and use it as the folder cover.
   * Clearing removes that file and the folder goes back to its automatic cover.
   */
    setFolderCustomCovers(this: LibraryServiceHost, input: {
    libraryId: string;
    folderIds: readonly string[];
    sourcePath: string;
  }): { folderIds: string[]; hasCustomCover: true } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    const folderIds = [...new Set(input.folderIds)];
    if (folderIds.length === 0) throw new LibraryServiceError('INVALID_SELECTION');
    for (const folderId of folderIds) this.assertFolderCoverTarget(openLibrary, folderId);
    const now = new Date().toISOString();
    const libraryPath = openLibrary.summary.libraryPath;
    const previous = openLibrary.connection.prepare(
      `SELECT relative_name FROM folder_custom_covers
        WHERE library_id = ? AND folder_key = ?`,
    );
    const upsert = openLibrary.connection.prepare(
      `INSERT INTO folder_custom_covers
         (library_id, folder_key, relative_name, cover_asset_id, updated_at)
       VALUES (?, ?, ?, NULL, ?)
       ON CONFLICT (library_id, folder_key) DO UPDATE SET
         relative_name = excluded.relative_name,
         cover_asset_id = NULL,
         updated_at = excluded.updated_at`,
    );
    const staged: Array<{ folderId: string; relativeName: string; previous: string | null }> = [];
    let committed = false;
    try {
      for (const folderId of folderIds) {
        const existing = previous.get(openLibrary.summary.libraryId, folderId) as
          | { relative_name: string }
          | undefined;
        let relativeName: string;
        try {
          relativeName = installFolderCoverFile({
            libraryPath,
            folderKey: folderId,
            sourcePath: input.sourcePath,
            previousRelativeName: existing?.relative_name,
          });
        } catch (error) {
          const code = error instanceof Error ? error.message : '';
          if (code === 'FOLDER_COVER_UNSUPPORTED' || code === 'FOLDER_COVER_NO_SPACE') {
            throw new LibraryServiceError(code);
          }
          throw error;
        }
        staged.push({
          folderId,
          relativeName,
          previous: existing?.relative_name ? existing.relative_name : null,
        });
      }
      commitReplacingFolderCoverFiles({
        libraryPath,
        stagedRelativeNames: staged.map((item) => item.relativeName),
        previousRelativeNames: staged.flatMap((item) => item.previous ? [item.previous] : []),
        commit: () => {
          openLibrary.connection.transaction(() => {
            for (const item of staged) {
              upsert.run(openLibrary.summary.libraryId, item.folderId, item.relativeName, now);
            }
          })();
        },
      });
      committed = true;
    } catch (error) {
      if (!committed) {
        for (const item of staged) {
          try {
            removeFolderCoverFile(libraryPath, item.relativeName);
          } catch {
            // The commit already failed. Leave the previous cover in place.
          }
        }
      }
      if (error instanceof LibraryServiceError) throw error;
      throw new LibraryServiceError('LIBRARY_IO_ERROR', { cause: error });
    }
    this.invalidateNavigationSummary(openLibrary);
    this.emitClientAssetsChanged(input.libraryId, folderIds.length);
    return { folderIds, hasCustomCover: true };
  },

  /**
   * Use an image already in the library as the folder cover.
   * The asset id is the durable reference; the file is not copied again.
   */
    setFolderCustomCoverFromAsset(this: LibraryServiceHost, input: {
    libraryId: string;
    folderIds: readonly string[];
    assetId: string;
  }): { folderIds: string[]; hasCustomCover: true } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    const folderIds = [...new Set(input.folderIds)];
    if (folderIds.length === 0) throw new LibraryServiceError('INVALID_SELECTION');
    for (const folderId of folderIds) this.assertFolderCoverTarget(openLibrary, folderId);
    const asset = openLibrary.connection.prepare(
      `SELECT asset_id, relative_file_path, deleted_at
         FROM assets
        WHERE asset_id = ?`,
    ).get(input.assetId) as
      | { asset_id: string; relative_file_path: string; deleted_at: string | null }
      | undefined;
    if (!asset || asset.deleted_at) throw new LibraryServiceError('ASSET_NOT_FOUND');
    if (!folderCoverStoredExtension(asset.relative_file_path)) {
      throw new LibraryServiceError('FOLDER_COVER_UNSUPPORTED');
    }
    const now = new Date().toISOString();
    const previous = openLibrary.connection.prepare(
      `SELECT relative_name FROM folder_custom_covers
        WHERE library_id = ? AND folder_key = ?`,
    );
    const upsert = openLibrary.connection.prepare(
      `INSERT INTO folder_custom_covers
         (library_id, folder_key, relative_name, cover_asset_id, updated_at)
       VALUES (?, ?, '', ?, ?)
       ON CONFLICT (library_id, folder_key) DO UPDATE SET
         relative_name = '',
         cover_asset_id = excluded.cover_asset_id,
         updated_at = excluded.updated_at`,
    );
    const libraryPath = openLibrary.summary.libraryPath;
    const previousFiles: string[] = [];
    openLibrary.connection.transaction(() => {
      for (const folderId of folderIds) {
        const existing = previous.get(openLibrary.summary.libraryId, folderId) as
          | { relative_name: string }
          | undefined;
        if (existing?.relative_name) previousFiles.push(existing.relative_name);
        upsert.run(openLibrary.summary.libraryId, folderId, input.assetId, now);
      }
    })();
    for (const relativeName of previousFiles) {
      try {
        removeFolderCoverFile(libraryPath, relativeName);
      } catch {
        // The asset id is already committed. A later sweep can remove the file.
      }
    }
    this.invalidateNavigationSummary(openLibrary);
    this.emitClientAssetsChanged(input.libraryId, folderIds.length);
    return { folderIds, hasCustomCover: true };
  },

  clearFolderCustomCovers(this: LibraryServiceHost, input: {
    libraryId: string;
    folderIds: readonly string[];
  }): { folderIds: string[]; hasCustomCover: false } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    const folderIds = [...new Set(input.folderIds)];
    const select = openLibrary.connection.prepare(
      `SELECT relative_name FROM folder_custom_covers
        WHERE library_id = ? AND folder_key = ?`,
    );
    const remove = openLibrary.connection.prepare(
      `DELETE FROM folder_custom_covers WHERE library_id = ? AND folder_key = ?`,
    );
    const libraryPath = openLibrary.summary.libraryPath;
    const previousFiles: string[] = [];
    openLibrary.connection.transaction(() => {
      for (const folderId of folderIds) {
        const row = select.get(openLibrary.summary.libraryId, folderId) as
          | { relative_name: string }
          | undefined;
        remove.run(openLibrary.summary.libraryId, folderId);
        if (row?.relative_name) previousFiles.push(row.relative_name);
      }
    })();
    for (const relativeName of previousFiles) {
      try {
        removeFolderCoverFile(libraryPath, relativeName);
      } catch {
        // The row is already gone. A later sweep can remove the file.
      }
    }
    this.invalidateNavigationSummary(openLibrary);
    this.emitClientAssetsChanged(input.libraryId, folderIds.length);
    return { folderIds, hasCustomCover: false };
  },

  resolveFolderCustomCover(this: LibraryServiceHost, input: {
    libraryId: string;
    folderId: string;
  }): { absolutePath: string; mimeType: string } | null {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const row = openLibrary.connection.prepare(
      `SELECT relative_name FROM folder_custom_covers
        WHERE library_id = ? AND folder_key = ?`,
    ).get(openLibrary.summary.libraryId, input.folderId) as
      | { relative_name: string }
      | undefined;
    if (!row?.relative_name) return null;
    return {
      absolutePath: folderCoverAbsolutePath(openLibrary.summary.libraryPath, row.relative_name),
      mimeType: folderCoverMimeType(row.relative_name),
    };
  },

  assertFolderCoverTarget(this: LibraryServiceHost, openLibrary: OpenLibrary, folderId: string): void {
    const managed = openLibrary.connection
      .prepare('SELECT 1 AS ok FROM managed_folders WHERE folder_id = ?')
      .get(folderId);
    if (managed) return;
    const linked = openLibrary.connection
      .prepare('SELECT 1 AS ok FROM linked_folders WHERE folder_id = ? AND library_id = ?')
      .get(folderId, openLibrary.summary.libraryId);
    if (linked) return;
    const virtual = parseLinkedVirtualFolderId(folderId);
    if (virtual) {
      const root = openLibrary.connection
        .prepare('SELECT 1 AS ok FROM linked_folders WHERE folder_id = ? AND library_id = ?')
        .get(virtual.linkedFolderId, openLibrary.summary.libraryId);
      if (root) return;
    }
    const trashed = openLibrary.connection
      .prepare('SELECT 1 AS ok FROM trashed_managed_folders WHERE folder_id = ?')
      .get(folderId);
    if (trashed) return;
    throw new LibraryServiceError('FOLDER_NOT_FOUND');
  },

  /**
   * Orphan cover rows and unreferenced files are not needed to paint the
   * sidebar. Run them after the navigation summary returns.
   */
    scheduleOrphanFolderCoverSweep(this: LibraryServiceHost, openLibrary: OpenLibrary): void {
    if (this.folderCoverSweepScheduled.has(openLibrary)) return;
    this.folderCoverSweepScheduled.add(openLibrary);
    setImmediate(() => {
      try {
        this.sweepOrphanFolderCovers(openLibrary);
      } catch (error) {
        this.diagnose('folder-cover.sweep', error, {
          libraryId: openLibrary.summary.libraryId,
        });
      }
    });
  },

  sweepOrphanFolderCovers(this: LibraryServiceHost, openLibrary: OpenLibrary): void {
    if (!hasTable(openLibrary.connection, 'folder_custom_covers')) return;
    const assetColumn = columnsFor(openLibrary.connection, 'folder_custom_covers').has('cover_asset_id');
    const rows = openLibrary.connection.prepare(
      assetColumn
        ? `SELECT folder_key, relative_name, cover_asset_id
             FROM folder_custom_covers WHERE library_id = ?`
        : `SELECT folder_key, relative_name, NULL AS cover_asset_id
             FROM folder_custom_covers WHERE library_id = ?`,
    ).all(openLibrary.summary.libraryId) as Array<{
      folder_key: string;
      relative_name: string;
      cover_asset_id: string | null;
    }>;
    const remove = openLibrary.connection.prepare(
      `DELETE FROM folder_custom_covers WHERE library_id = ? AND folder_key = ?`,
    );
    const assetExists = openLibrary.connection.prepare(
      `SELECT 1 AS ok FROM assets WHERE asset_id = ?`,
    );
    let dropped = false;
    const referenced = new Set<string>();
    for (const row of rows) {
      let drop = false;
      try {
        this.assertFolderCoverTarget(openLibrary, row.folder_key);
      } catch (error) {
        if (!(error instanceof LibraryServiceError) || error.code !== 'FOLDER_NOT_FOUND') throw error;
        drop = true;
      }
      if (!drop && row.cover_asset_id && !assetExists.get(row.cover_asset_id)) drop = true;
      if (drop) {
        remove.run(openLibrary.summary.libraryId, row.folder_key);
        if (row.relative_name) removeFolderCoverFile(openLibrary.summary.libraryPath, row.relative_name);
        dropped = true;
        continue;
      }
      if (row.relative_name) referenced.add(row.relative_name);
    }
    const stale = listStaleFolderCoverFiles(openLibrary.summary.libraryPath, referenced);
    for (const relativeName of stale) {
      removeFolderCoverFile(openLibrary.summary.libraryPath, relativeName);
    }
    if (dropped || stale.length > 0) {
      openLibrary.folderCoverIndexCache = undefined;
      openLibrary.navigationSummaryCache = undefined;
    }
  },

  folderCoverIndexCacheKey(this: LibraryServiceHost, openLibrary: OpenLibrary): string {
    const libraryId = openLibrary.summary.libraryId;
    return `${this.getBrowseChangeSequence(libraryId)}\u0000${this.getChangeSequence(libraryId)}`;
  },

  folderCustomCoverRows(this: LibraryServiceHost, openLibrary: OpenLibrary, folderIds?: readonly string[]): Array<{
    folder_key: string;
    relative_name: string;
    updated_at: string;
    cover_asset_id: string | null;
    current_revision_id: string | null;
    deleted_at: string | null;
    relative_file_path: string | null;
    artifact_id: string | null;
  }> {
    if (!hasTable(openLibrary.connection, 'folder_custom_covers')) return [];
    const assetColumn = columnsFor(openLibrary.connection, 'folder_custom_covers').has('cover_asset_id');
    const artifactColumns = columnsFor(openLibrary.connection, 'revision_artifacts');
    const artifactIdSelect = hasTable(openLibrary.connection, 'revision_artifacts')
      && ['artifact_id', 'revision_id', 'kind'].every((column) => artifactColumns.has(column))
      ? `(SELECT ra.artifact_id
           FROM revision_artifacts ra
          WHERE ra.revision_id = a.current_revision_id
            ${artifactColumns.has('invalidated_at') ? 'AND ra.invalidated_at IS NULL' : ''}
            ${artifactColumns.has('status') ? "AND ra.status = 'ready'" : ''}
            AND ra.kind = 'thumbnail'
          LIMIT 1)`
      : 'NULL';
    const select = assetColumn
      ? `SELECT c.folder_key AS folder_key,
                c.relative_name AS relative_name,
                c.updated_at AS updated_at,
                c.cover_asset_id AS cover_asset_id,
                a.current_revision_id AS current_revision_id,
                a.deleted_at AS deleted_at,
                a.relative_file_path AS relative_file_path,
                ${artifactIdSelect} AS artifact_id
           FROM folder_custom_covers c
           LEFT JOIN assets a ON a.asset_id = c.cover_asset_id
          WHERE c.library_id = ?`
      : `SELECT c.folder_key AS folder_key,
                c.relative_name AS relative_name,
                c.updated_at AS updated_at,
                NULL AS cover_asset_id,
                NULL AS current_revision_id,
                NULL AS deleted_at,
                NULL AS relative_file_path,
                NULL AS artifact_id
           FROM folder_custom_covers c
          WHERE c.library_id = ?`;
    const mapRow = (row: {
      folder_key: string;
      relative_name: string;
      updated_at: string;
      cover_asset_id: string | null;
      current_revision_id: string | null;
      deleted_at: string | null;
      relative_file_path: string | null;
      artifact_id: string | null;
    }) => row;
    if (!folderIds) {
      return (openLibrary.connection.prepare(
        `${select} ORDER BY c.updated_at DESC`,
      ).all(openLibrary.summary.libraryId) as Array<ReturnType<typeof mapRow>>).map(mapRow);
    }
    const ids = [...new Set(folderIds)];
    if (ids.length === 0) return [];
    return sqliteAllInChunks<string, ReturnType<typeof mapRow>>({
      connection: openLibrary.connection,
      values: ids,
      buildSql: (placeholders) =>
        `${select} AND c.folder_key IN (${placeholders}) ORDER BY c.updated_at DESC`,
      bind: (chunk) => [openLibrary.summary.libraryId, ...chunk],
    });
  },

  coverIndexFromRows(this: LibraryServiceHost, rows: ReturnType<LibraryServiceHost['folderCustomCoverRows']>): Map<string, {
    token: string;
    assetId?: string;
    artifactId?: string;
    revisionId?: string;
  }> {
    const index = new Map<string, {
      token: string;
      assetId?: string;
      artifactId?: string;
      revisionId?: string;
    }>();
    for (const row of rows) {
      if (row.cover_asset_id) {
        if (!row.current_revision_id || row.deleted_at) continue;
        if (!row.relative_file_path || !folderCoverStoredExtension(row.relative_file_path)) continue;
        const revisionId = row.current_revision_id;
        index.set(row.folder_key, {
          token: row.updated_at,
          assetId: row.cover_asset_id,
          ...(row.artifact_id ? { artifactId: row.artifact_id } : { revisionId }),
        });
        continue;
      }
      if (!row.relative_name) continue;
      index.set(row.folder_key, { token: row.updated_at });
    }
    return index;
  },

  loadFolderCustomCoverIndex(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    folderIds?: readonly string[],
  ): Map<string, {
    token: string;
    assetId?: string;
    artifactId?: string;
    revisionId?: string;
  }> {
    const cacheKey = this.folderCoverIndexCacheKey(openLibrary);
    const cached = openLibrary.folderCoverIndexCache;
    if (cached?.key === cacheKey) {
      if (!folderIds) return cached.index;
      const scoped = new Map<string, {
        token: string;
        assetId?: string;
        artifactId?: string;
        revisionId?: string;
      }>();
      for (const folderId of folderIds) {
        const cover = cached.index.get(folderId);
        if (cover) scoped.set(folderId, cover);
      }
      return scoped;
    }
    if (folderIds) {
      return this.coverIndexFromRows(this.folderCustomCoverRows(openLibrary, folderIds));
    }
    const index = this.coverIndexFromRows(this.folderCustomCoverRows(openLibrary));
    openLibrary.folderCoverIndexCache = { key: cacheKey, index };
    return index;
  },

  listFolderNavigationCovers(this: LibraryServiceHost, openLibrary: OpenLibrary): LibraryNavigationSummary['folderCovers'] {
    const covers: NonNullable<LibraryNavigationSummary['folderCovers']> = [];
    for (const [folderId, cover] of this.loadFolderCustomCoverIndex(openLibrary)) {
      if (covers.length >= FOLDER_NAVIGATION_COVER_CAP) break;
      if (cover.assetId) {
        covers.push({
          folderId,
          assetId: cover.assetId,
          ...(cover.artifactId ? { artifactId: cover.artifactId } : {}),
          ...(cover.revisionId ? { revisionId: cover.revisionId } : {}),
        });
        continue;
      }
      if (cover.token.length > 0 && cover.token.length <= 64) {
        covers.push({ folderId, fileToken: cover.token });
      }
    }
    return covers;
  },

  withCustomFolderCovers(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    entries: FolderBrowseEntry[],
  ): FolderBrowseEntry[] {
    if (entries.length === 0) return entries;
    const covers = this.loadFolderCustomCoverIndex(
      openLibrary,
      entries.map((entry) => entry.folderId),
    );
    if (covers.size === 0) return entries;
    return entries.map((entry) => {
      const cover = covers.get(entry.folderId);
      if (!cover) return entry;
      const token = cover.token.length <= 64 ? cover.token : cover.token.slice(0, 64);
      if (cover.assetId) {
        return {
          ...entry,
          hasCustomCover: true,
          customCoverToken: token,
          customCoverAssetId: cover.assetId,
          ...(cover.artifactId ? { customCoverArtifactId: cover.artifactId } : {}),
          ...(cover.revisionId
            ? { customCoverSourcePreview: { assetId: cover.assetId, revisionId: cover.revisionId } }
            : {}),
        };
      }
      return { ...entry, hasCustomCover: true, customCoverToken: token };
    });
  },

  /**
   * Navigation badges only need a count. Keep them on a narrow COUNT query
   * instead of routing through searchAssets, which also builds a first page,
   * joins display metadata, and performs sequence/artifact enrichment. The
   * predicates intentionally mirror searchAssets' default browse/trash scope
   * so the progressive sidebar does not drift from the canvas visibility.
   */
    countNavigationAssets(this: LibraryServiceHost, input: {
    libraryId: string;
    scope: 'all' | 'root' | 'trash';
    showIgnored: boolean;
  }): number {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const connection = openLibrary.connection;
    const hasExplicitIgnores = this.catalogTableHasRows(connection, 'explicit_ignored_paths')
      || this.catalogTableHasRows(connection, 'gitignore_ignored_paths');
    return countCatalogNavigationAssets(connection, {
      scope: input.scope,
      showIgnored: input.showIgnored,
      showMissingLinked: this.showMissingLinkedFiles,
      explicitIgnoreSql: hasExplicitIgnores ? this.explicitIgnoreSql(connection, 'a', input.showIgnored) : '1 = 1',
      hasLinkedIgnoredAssets: this.catalogTableHasRows(connection, 'linked_ignored_assets'),
      hasSequenceFrames: this.catalogTableHasRows(connection, 'asset_sequence_frames'),
    });
  },

  catalogTableHasRows(this: LibraryServiceHost, connection: DatabaseConnection, table: 'explicit_ignored_paths' | 'gitignore_ignored_paths' | 'linked_ignored_assets' | 'asset_sequence_frames'): boolean {
    return hasTable(connection, table) && connection.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get() !== undefined;
  },

  invalidateInMemoryCatalogCaches(this: LibraryServiceHost, openLibrary: OpenLibrary): void {
    openLibrary.catalogOrderCache?.clear();
    openLibrary.browseIndexCache = undefined;
    openLibrary.lastResolvedOrderedIds = undefined;
    openLibrary.layoutIndexCache = undefined;
    openLibrary.tagListCache = undefined;
    openLibrary.auxTableRowPresenceCache = undefined;
    openLibrary.collectionCountCache = undefined;
    openLibrary.folderCountCache = undefined;
  },

  /**
   * Returns a browse-sequence fence aligned with the active read source:
   * - When `NetworkReadThroughConnection` is serving a local metadata snapshot,
   *   returns the snapshot's own `manifest.sourceChangeSequence` (zero remote
   *   SQL statements and zero cross-source poisoning between remote primary and
   *   local snapshot).
   * - Otherwise reads `browse_change_sequence` from the primary connection.
   */
    effectiveBrowseCacheFence(this: LibraryServiceHost, openLibrary: OpenLibrary): number | undefined {
    const netCache = openLibrary.networkMetadataCache;
    if (netCache?.readThrough.readCacheActive) {
      return netCache.manifest?.sourceChangeSequence;
    }
    return hasTable(openLibrary.connection, 'browse_change_sequence')
      ? this.tryGetBrowseChangeSequence(openLibrary)
      : undefined;
  },

  catalogVisibilityPresence(this: LibraryServiceHost, openLibrary: OpenLibrary): {
    explicitIgnored: boolean;
    gitignoreIgnored: boolean;
    linkedIgnored: boolean;
    sequenceFrames: boolean;
  } {
    const connection = openLibrary.connection;
    const browseSeq = this.effectiveBrowseCacheFence(openLibrary);
    if (
      browseSeq !== undefined
      && openLibrary.auxTableRowPresenceCache?.browseChangeSequence === browseSeq
    ) {
      return openLibrary.auxTableRowPresenceCache;
    }
    const presence = {
      explicitIgnored: this.catalogTableHasRows(connection, 'explicit_ignored_paths'),
      gitignoreIgnored: this.catalogTableHasRows(connection, 'gitignore_ignored_paths'),
      linkedIgnored: this.catalogTableHasRows(connection, 'linked_ignored_assets'),
      sequenceFrames: this.catalogTableHasRows(connection, 'asset_sequence_frames'),
    };
    if (browseSeq !== undefined) {
      openLibrary.auxTableRowPresenceCache = {
        browseChangeSequence: browseSeq,
        ...presence,
      };
    }
    return presence;
  },

  tryGetBrowseChangeSequence(this: LibraryServiceHost, openLibrary: OpenLibrary): number | undefined {
    try {
      if (!hasTable(openLibrary.connection, 'browse_change_sequence')) return undefined;
      const row = openLibrary.connection
        .prepare('SELECT sequence FROM browse_change_sequence WHERE library_id = ?')
        .get(openLibrary.summary.libraryId) as { sequence: number } | undefined;
      return row && Number.isSafeInteger(row.sequence) && row.sequence >= 0
        ? row.sequence
        : undefined;
    } catch {
      return undefined;
    }
  },

  /**
   * Build the complete navigation read model in one Worker turn. Individual
   * list methods remain public for mutation dialogs, but the main browse path
   * uses this cached aggregate so it does not enqueue one IPC and one COUNT
   * chain per sidebar section.
   */
    getLibraryNavigationSummary(this: LibraryServiceHost, input: {
    libraryId: string;
    showIgnored?: boolean;
    includeTrashedFolders?: boolean;
  }): LibraryNavigationSummary {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.scheduleOrphanFolderCoverSweep(openLibrary);
    const showIgnored = input.showIgnored === true;
    const includeTrashedFolders = input.includeTrashedFolders === true;
    const changeSequence = this.getChangeSequence(input.libraryId);
    const browseChangeSequence = this.getBrowseChangeSequence(input.libraryId);
    const key = `${browseChangeSequence}\u0000${showIgnored ? 'ignored' : 'visible'}\u0000${includeTrashedFolders ? 'trash-folders' : 'no-trash-folders'}\u0000${this.showMissingLinkedFiles ? 'missing-linked' : 'hide-missing-linked'}`;
    const cached = openLibrary.navigationSummaryCache;
    if (cached?.key === key) {
      // The summary contents are governed by the narrow browse sequence. Keep
      // the public broad sequence current for automation/write fencing without
      // re-running every sidebar COUNT after a thumbnail/job write.
      return cached.value.changeSequence === changeSequence
        ? cached.value
        : { ...cached.value, changeSequence };
    }

    const summary: LibraryNavigationSummary = {
      libraryId: input.libraryId,
      changeSequence,
      allAssetCount: this.countNavigationAssets({
        libraryId: input.libraryId,
        scope: 'all',
        showIgnored,
      }),
      rootAssetCount: this.countNavigationAssets({
        libraryId: input.libraryId,
        scope: 'root',
        showIgnored,
      }),
      trashedAssetCount: this.countNavigationAssets({
        libraryId: input.libraryId,
        scope: 'trash',
        showIgnored,
      }),
      folders: this.listManagedFolders(input.libraryId, showIgnored),
      linkedFolders: this.listLinkedFolders(input.libraryId),
      tags: this.listTags(input.libraryId),
      collections: this.listCollections(input.libraryId),
      smartCollections: this.listSmartCollections(input.libraryId),
      trashedFolders: includeTrashedFolders
        ? this.listTrashedFolders(input.libraryId)
        : [],
      folderCovers: this.listFolderNavigationCovers(openLibrary),
    };
    if (
      this.getBrowseChangeSequence(input.libraryId) === browseChangeSequence
    ) {
      openLibrary.navigationSummaryCache = { key, value: summary };
    }
    return summary;
  },

  /**
   * Progressive counterpart used by the Worker request path. Navigation is a
   * read model, but its cold construction contains several independent COUNT
   * and recursive-list queries. Yield after each pass so the scheduler can
   * run a browse page or visible-media request between them. The synchronous
   * method above remains for in-process callers and tests that need a single
   * coherent turn.
   */
    async getLibraryNavigationSummaryAsync(this: LibraryServiceHost, input: {
    libraryId: string;
    showIgnored?: boolean;
    includeTrashedFolders?: boolean;
  }): Promise<LibraryNavigationSummary> {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    let builds = this.navigationBuilds.get(openLibrary);
    if (!builds) {
      builds = new SingleFlightRead<LibraryNavigationSummary>();
      this.navigationBuilds.set(openLibrary, builds);
    }
    const key = `${this.getBrowseChangeSequence(input.libraryId)}:${input.showIgnored === true}:${input.includeTrashedFolders === true}:${this.showMissingLinkedFiles}`;
    return builds.run(key, () => this.buildLibraryNavigationSummaryAsync(input, openLibrary));
  },

  navigationReadCheckpoint(this: LibraryServiceHost, libraryId: string, expectedLibrary: OpenLibrary): () => Promise<void> {
    let nextYieldAt = performance.now() + 6;
    let nextPollAt = 0;
    const checkpoint = async (): Promise<void> => {
      // Windows timers can cost a full tick. Yield by work slice rather than
      // paying that floor after every sub-millisecond catalog query.
      if (performance.now() >= nextYieldAt) {
        if (performance.now() >= nextPollAt) {
          await navigationCheckpoint();
          nextPollAt = performance.now() + 50;
        } else {
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
        nextYieldAt = performance.now() + 6;
      }
      if (this.openById.get(libraryId) !== expectedLibrary) throw this.reconciliationAbortError();
    };
    return checkpoint;
  },

  async buildLibraryNavigationSummaryAsync(this: LibraryServiceHost, input: {
    libraryId: string;
    showIgnored?: boolean;
    includeTrashedFolders?: boolean;
  }, expectedLibrary: OpenLibrary): Promise<LibraryNavigationSummary> {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    if (openLibrary !== expectedLibrary) throw this.reconciliationAbortError();
    const checkpoint = this.navigationReadCheckpoint(input.libraryId, expectedLibrary);
    this.scheduleOrphanFolderCoverSweep(openLibrary);
    const showIgnored = input.showIgnored === true;
    const includeTrashedFolders = input.includeTrashedFolders === true;
    const changeSequence = this.getChangeSequence(input.libraryId);
    const browseChangeSequence = this.getBrowseChangeSequence(input.libraryId);
    const key = `${browseChangeSequence}\u0000${showIgnored ? 'ignored' : 'visible'}\u0000${includeTrashedFolders ? 'trash-folders' : 'no-trash-folders'}\u0000${this.showMissingLinkedFiles ? 'missing-linked' : 'hide-missing-linked'}`;
    const cached = openLibrary.navigationSummaryCache;
    if (cached?.key === key) {
      return cached.value.changeSequence === changeSequence
        ? cached.value
        : { ...cached.value, changeSequence };
    }

    const metrics = new NavigationReadMetrics();
    const allAssetCount = metrics.measure('all-count', () => this.countNavigationAssets({
      libraryId: input.libraryId,
      scope: 'all',
      showIgnored,
    }));
    await checkpoint();
    const rootAssetCount = metrics.measure('root-count', () => this.countNavigationAssets({
      libraryId: input.libraryId,
      scope: 'root',
      showIgnored,
    }));
    await checkpoint();
    const trashedAssetCount = metrics.measure('trash-count', () => this.countNavigationAssets({
      libraryId: input.libraryId,
      scope: 'trash',
      showIgnored,
    }));
    await checkpoint();
    const folders = metrics.measure('managed-folders', () => this.listManagedFolders(input.libraryId, showIgnored));
    await checkpoint();
    const preparedLinkedPaths = await metrics.measureAsync('linked-asset-projection', () => this.prepareLinkedAssetPaths(openLibrary, false, checkpoint));
    const linkedFolders = metrics.measure('linked-folders', () => this.listLinkedFolders(input.libraryId, preparedLinkedPaths));
    await checkpoint();
    const tags = metrics.measure('tags', () => this.listTags(input.libraryId));
    await checkpoint();
    const collections = metrics.measure('collections', () => this.listCollections(input.libraryId));
    await checkpoint();
    const smartCollections = metrics.measure('smart-collections', () => this.listSmartCollections(input.libraryId));
    await checkpoint();
    const trashedFolders = includeTrashedFolders
      ? this.listTrashedFolders(input.libraryId)
      : [];

    const summary: LibraryNavigationSummary = {
      libraryId: input.libraryId,
      changeSequence,
      allAssetCount,
      rootAssetCount,
      trashedAssetCount,
      folders,
      linkedFolders,
      tags,
      collections,
      smartCollections,
      trashedFolders,
      folderCovers: this.listFolderNavigationCovers(openLibrary),
    };
    if (
      this.getBrowseChangeSequence(input.libraryId) === browseChangeSequence
    ) {
      openLibrary.navigationSummaryCache = { key, value: summary };
    }
    const timing = metrics.result();
    if (timing.durationMs >= 250 || process.env.SERPENT_REFRESH_STAGE_LOG === '1') {
      this.diagnose('navigation.summary', null, { libraryId: input.libraryId, ...timing });
    }
    return summary;
  },

  /**
   * Indexed byte total for folder inspector details. Sums stored revision
   * sizes for the folder and its descendants. Linked folders use the catalog
   * only — this never walks the source disk.
   */
    folderIndexedByteSizes(this: LibraryServiceHost, input: {
    libraryId: string;
    refs: Array<{ locationKind: 'managed' | 'linked'; folderId: string }>;
  }): Array<{ folderId: string; byteSize: number }> {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const refs = input.refs.slice(0, 32);
    const sizes = new Map<string, number>();

    const managedIds = refs
      .filter((ref) => ref.locationKind === 'managed')
      .map((ref) => ref.folderId);
    if (managedIds.length > 0) {
      const rolled = this.managedFolderIndexedByteTotals(openLibrary);
      for (const folderId of managedIds) {
        sizes.set(folderId, rolled.get(folderId) ?? 0);
      }
    }

    const linkedIds = [...new Set(refs
      .filter((ref) => ref.locationKind === 'linked')
      .map((ref) => ref.folderId))];
    if (linkedIds.length > 0) {
      const filesByRoot = new Map<string, Array<{ path: string; byteSize: number }>>();
      for (const folderId of linkedIds) {
        const resolved = this.resolveLinkedFolderScope(openLibrary, folderId);
        if (!resolved) {
          sizes.set(folderId, 0);
          continue;
        }
        let files = filesByRoot.get(resolved.linkedFolderId);
        if (!files) {
          const rows = openLibrary.connection
            .prepare(
              `SELECT a.relative_file_path AS path, COALESCE(r.byte_size, 0) AS byte_size
                 FROM assets a
                 LEFT JOIN revisions r ON r.revision_id = a.current_revision_id
                WHERE a.deleted_at IS NULL
                  AND a.location_kind = 'linked'
                  AND a.linked_folder_id = ?
                  AND ${this.explicitIgnoreSql(openLibrary.connection, 'a', false)}`,
            )
            .all(resolved.linkedFolderId) as Array<{ path: string; byte_size: number }>;
          files = rows.map((file) => ({ path: file.path, byteSize: Number(file.byte_size) || 0 }));
          filesByRoot.set(resolved.linkedFolderId, files);
        }
        const prefix = resolved.relativePath;
        const total = files.reduce((sum, file) => {
          if (prefix === '' || file.path === prefix || file.path.startsWith(`${prefix}/`)) {
            return sum + file.byteSize;
          }
          return sum;
        }, 0);
        sizes.set(folderId, total);
      }
    }

    return refs.map((ref) => ({
      folderId: ref.folderId,
      byteSize: sizes.get(ref.folderId) ?? 0,
    }));
  },

  /**
   * Scan a library or folder scope for byte-identical duplicate assets using
   * the same SHA-256 verification semantics as import deduplication.
   */
    async findDuplicateAssetsAsync(this: LibraryServiceHost, input: {
    libraryId: string;
    folderId: string | null;
    showIgnored?: boolean;
  }): Promise<FolderDuplicatesResult> {
    const MAX_DUPLICATE_GROUPS = 200;
    const MAX_GROUP_ITEMS = 200;
    const YIELD_EVERY_HASHED_FILES = 32;
    const compareStrings = (left: string, right: string): number =>
      left < right ? -1 : left > right ? 1 : 0;

    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const conn = openLibrary.connection;
    const showIgnored = input.showIgnored === true;
    const ignoreSql = this.explicitIgnoreSql(conn, 'a', showIgnored);
    const linkedIgnoredSql = hasTable(conn, 'linked_ignored_assets')
      ? 'AND NOT EXISTS (SELECT 1 FROM linked_ignored_assets ignored WHERE ignored.asset_id = a.asset_id)'
      : '';
    const revisionColumns = columnsFor(conn, 'revisions');
    const artifactColumns = columnsFor(conn, 'revision_artifacts');
    const hasContentFingerprint = revisionColumns.has('content_fingerprint');
    const hasArtifactId = artifactColumns.has('artifact_id');
    const displayArtifactJoin = hasArtifactId
      ? singleDisplayArtifactJoin(
          'ra',
          artifactColumns.has('status') ? "AND chosen.status = 'ready'" : '',
        )
      : '';
    // Small images are drawn straight from the original (no thumbnail
    // artifact), exactly like the browse grid; see sourceDimensionColumnsSql.
    const sourceDimensionColumns = sourceDimensionColumnsSql(artifactColumns);
    const selectColumnsSql = `
      a.asset_id,
      a.relative_file_path,
      a.location_kind,
      a.managed_folder_id,
      a.linked_folder_id,
      a.created_at,
      a.availability,
      a.current_revision_id,
      r.modified_at,
      r.byte_size,
      ${hasContentFingerprint ? 'r.content_fingerprint' : 'NULL AS content_fingerprint'},
      ${hasArtifactId ? 'ra.artifact_id AS thumbnail_artifact_id' : 'NULL AS thumbnail_artifact_id'}${sourceDimensionColumns}
    `;

    type DuplicateCandidateRow = {
      asset_id: string;
      relative_file_path: string;
      location_kind: 'managed' | 'linked';
      managed_folder_id: string | null;
      linked_folder_id: string | null;
      created_at: string;
      availability: 'available' | 'missing';
      current_revision_id: string;
      modified_at: string;
      byte_size: number | null;
      content_fingerprint: string | null;
      thumbnail_artifact_id: string | null;
      source_width: number | null;
      source_height: number | null;
    };

    let rows: DuplicateCandidateRow[];
    if (input.folderId === null || isLibraryRootFolderId(input.folderId)) {
      rows = conn
        .prepare(
          `SELECT ${selectColumnsSql}
             FROM assets a
             JOIN revisions r ON r.revision_id = a.current_revision_id
             ${displayArtifactJoin}
            WHERE a.deleted_at IS NULL
              AND a.location_kind IN ('managed', 'linked')
              AND r.byte_size IS NOT NULL
              ${linkedIgnoredSql}
              AND ${ignoreSql}`,
        )
        .all() as DuplicateCandidateRow[];
    } else {
      const resolvedLinked = this.resolveLinkedFolderScope(openLibrary, input.folderId);
      if (resolvedLinked) {
        const linkedRows = conn
          .prepare(
            `SELECT ${selectColumnsSql}
               FROM assets a
               JOIN revisions r ON r.revision_id = a.current_revision_id
               ${displayArtifactJoin}
              WHERE a.deleted_at IS NULL
                AND a.location_kind = 'linked'
                AND a.linked_folder_id = ?
                AND r.byte_size IS NOT NULL
                ${linkedIgnoredSql}
                AND ${ignoreSql}`,
          )
          .all(resolvedLinked.linkedFolderId) as DuplicateCandidateRow[];
        rows = linkedRows.filter((row) =>
          linkedAssetIsUnderDirectory(row.relative_file_path, resolvedLinked.relativePath),
        );
      } else if (parseLinkedVirtualFolderId(input.folderId)) {
        throw new LibraryServiceError('FOLDER_NOT_FOUND');
      } else {
        const managedFolder = conn
          .prepare('SELECT folder_id FROM managed_folders WHERE folder_id = ?')
          .get(input.folderId) as { folder_id: string } | undefined;
        if (!managedFolder) {
          throw new LibraryServiceError('FOLDER_NOT_FOUND');
        }
        const hasLinkedParentFolderId = columnsFor(conn, 'linked_folders').has('parent_folder_id');
        const linkedScopeSql = hasLinkedParentFolderId
          ? `OR (
               a.location_kind = 'linked'
               AND a.linked_folder_id IN (
                 SELECT lf.folder_id
                   FROM linked_folders lf
                  WHERE lf.library_id = ?
                    AND lf.parent_folder_id IN (SELECT folder_id FROM subfolders)
               )
             )`
          : '';
        const params = hasLinkedParentFolderId
          ? [input.folderId, openLibrary.summary.libraryId]
          : [input.folderId];
        rows = conn
          .prepare(
            `WITH RECURSIVE subfolders AS (
               SELECT folder_id FROM managed_folders WHERE folder_id = ?
               UNION ALL
               SELECT mf.folder_id
                 FROM managed_folders mf
                 JOIN subfolders sf ON mf.parent_folder_id = sf.folder_id
             )
             SELECT ${selectColumnsSql}
               FROM assets a
               JOIN revisions r ON r.revision_id = a.current_revision_id
               ${displayArtifactJoin}
              WHERE a.deleted_at IS NULL
                AND r.byte_size IS NOT NULL
                AND (
                  (a.location_kind = 'managed' AND a.managed_folder_id IN (SELECT folder_id FROM subfolders))
                  ${linkedScopeSql}
                )
                ${linkedIgnoredSql}
                AND ${ignoreSql}`,
          )
          .all(...params) as DuplicateCandidateRow[];
      }
    }

    const sizeBuckets = new Map<number, DuplicateCandidateRow[]>();
    for (const row of rows) {
      if (row.byte_size === null) continue;
      const byteSize = Number(row.byte_size);
      if (!Number.isInteger(byteSize) || byteSize < 0) continue;
      let bucket = sizeBuckets.get(byteSize);
      if (!bucket) {
        bucket = [];
        sizeBuckets.set(byteSize, bucket);
      }
      bucket.push(row);
    }

    const allGroups: DuplicateAssetGroup[] = [];
    let totalDuplicates = 0;
    let totalReclaimableBytes = 0;
    let hashedFiles = 0;

    for (const [byteSize, bucket] of sizeBuckets.entries()) {
      if (bucket.length < 2) continue;

      const fingerprintCounts = new Map<string, number>();
      let nullCount = 0;
      for (const item of bucket) {
        if (item.content_fingerprint) {
          fingerprintCounts.set(
            item.content_fingerprint,
            (fingerprintCounts.get(item.content_fingerprint) ?? 0) + 1,
          );
        } else {
          nullCount += 1;
        }
      }

      const candidates = bucket.filter((item) => {
        if (
          item.content_fingerprint &&
          nullCount === 0 &&
          (fingerprintCounts.get(item.content_fingerprint) ?? 0) < 2
        ) {
          return false;
        }
        return true;
      });
      if (candidates.length < 2) continue;

      const bySha256 = new Map<string, DuplicateCandidateRow[]>();
      for (const item of candidates) {
        if (hashedFiles > 0 && hashedFiles % YIELD_EVERY_HASHED_FILES === 0) {
          await new Promise<void>((resolve) => setImmediate(resolve));
          if (!this.hasOpenLibrary(input.libraryId)) {
            throw new LibraryServiceError('LIBRARY_NOT_OPEN');
          }
        }
        hashedFiles += 1;

        let sha256: string;
        try {
          const absolutePath = item.location_kind === 'managed'
            ? this.folderPath(openLibrary, item.relative_file_path)
            : this.linkedAssetPath(openLibrary, item.linked_folder_id, item.relative_file_path);
          sha256 = sha256FileAtPath(absolutePath);
        } catch {
          continue;
        }

        let matched = bySha256.get(sha256);
        if (!matched) {
          matched = [];
          bySha256.set(sha256, matched);
        }
        matched.push(item);
      }

      for (const [sha256, matched] of bySha256.entries()) {
        if (matched.length < 2) continue;
        const items: DuplicateAssetItem[] = matched
          .map((row) => {
            const sourceDirectRoute = resolveSourceDirectRoute({
              fileName: row.relative_file_path,
              mediaType: LibraryServiceState.toSummaryMediaType(
                LibraryServiceState.detectMediaType(row.relative_file_path),
              ),
              byteSize: Number(row.byte_size ?? 0),
              width: row.source_width,
              height: row.source_height,
              revisionId: row.current_revision_id,
              availability: row.availability,
            });
            return {
              assetId: row.asset_id,
              displayName: path.posix.basename(row.relative_file_path),
              relativePath: row.relative_file_path,
              locationKind: row.location_kind,
              folderId: row.managed_folder_id,
              linkedFolderId: row.linked_folder_id,
              createdAt: row.created_at,
              modifiedAt: row.modified_at,
              thumbnailArtifactId: row.thumbnail_artifact_id ?? null,
              ...(sourceDirectRoute ?? {}),
              rating: 0,
              favorite: false,
              tagCount: 0,
            };
          })
          .sort((left, right) =>
            compareStrings(left.createdAt, right.createdAt) ||
            compareStrings(left.relativePath, right.relativePath) ||
            compareStrings(left.assetId, right.assetId),
          );

        const groupReclaimableBytes = byteSize * (items.length - 1);
        totalDuplicates += items.length - 1;
        totalReclaimableBytes += groupReclaimableBytes;
        allGroups.push({
          groupId: sha256,
          byteSize,
          sha256,
          reclaimableBytes: groupReclaimableBytes,
          items: items.slice(0, MAX_GROUP_ITEMS),
        });
      }
    }

    allGroups.sort((left, right) => {
      if (right.reclaimableBytes !== left.reclaimableBytes) {
        return right.reclaimableBytes - left.reclaimableBytes;
      }
      return compareStrings(left.groupId, right.groupId);
    });

    const visibleGroups = allGroups.slice(0, MAX_DUPLICATE_GROUPS);
    const visibleAssetIds = Array.from(
      new Set(visibleGroups.flatMap((group) => group.items.map((item) => item.assetId))),
    );
    if (visibleAssetIds.length > 0) {
      const metaByAssetId = new Map<string, { rating: number; favorite: boolean }>();
      if (hasTable(conn, 'asset_metadata')) {
        const metaRows = sqliteAllInChunks<
          string,
          { asset_id: string; rating: number | null; favorite: number | null }
        >({
          connection: conn,
          values: visibleAssetIds,
          buildSql: (placeholders) =>
            `SELECT asset_id, rating, favorite
               FROM asset_metadata
              WHERE asset_id IN (${placeholders})`,
        });
        for (const meta of metaRows) {
          const rating = Number(meta.rating ?? 0);
          metaByAssetId.set(meta.asset_id, {
            rating: Number.isInteger(rating) && rating >= 0 && rating <= 5 ? rating : 0,
            favorite: Number(meta.favorite ?? 0) === 1,
          });
        }
      }

      const tagIdsByAssetId = new Map<string, Set<string>>();
      const recordTagRows = (rowsToAdd: Array<{ asset_id: string; tag_id: string }>) => {
        for (const tagRow of rowsToAdd) {
          let set = tagIdsByAssetId.get(tagRow.asset_id);
          if (!set) {
            set = new Set<string>();
            tagIdsByAssetId.set(tagRow.asset_id, set);
          }
          set.add(tagRow.tag_id);
        }
      };

      if (hasTable(conn, 'human_asset_tags')) {
        recordTagRows(
          sqliteAllInChunks<string, { asset_id: string; tag_id: string }>({
            connection: conn,
            values: visibleAssetIds,
            buildSql: (placeholders) =>
              `SELECT asset_id, tag_id
                 FROM human_asset_tags
                WHERE asset_id IN (${placeholders})`,
          }),
        );
      }

      if (hasTable(conn, 'ai_asset_tags')) {
        recordTagRows(
          sqliteAllInChunks<string, { asset_id: string; tag_id: string }>({
            connection: conn,
            values: visibleAssetIds,
            buildSql: (placeholders) =>
              `SELECT asset_id, tag_id
                 FROM ai_asset_tags
                WHERE asset_id IN (${placeholders})`,
          }),
        );
      }

      for (const group of visibleGroups) {
        for (const item of group.items) {
          const meta = metaByAssetId.get(item.assetId);
          item.rating = meta?.rating ?? 0;
          item.favorite = meta?.favorite ?? false;
          item.tagCount = tagIdsByAssetId.get(item.assetId)?.size ?? 0;
        }
      }
    }

    return {
      totalGroups: allGroups.length,
      totalDuplicates,
      reclaimableBytes: totalReclaimableBytes,
      truncated: allGroups.length > MAX_DUPLICATE_GROUPS,
      groups: visibleGroups,
    };
  },

  managedFolderIndexedByteTotals(this: LibraryServiceHost, openLibrary: OpenLibrary): Map<string, number> {
    const folders = openLibrary.connection
      .prepare('SELECT folder_id, parent_folder_id FROM managed_folders')
      .all() as Array<{ folder_id: string; parent_folder_id: string | null }>;
    const totals = new Map(folders.map((folder) => [folder.folder_id, 0]));
    const direct = openLibrary.connection
      .prepare(
        `SELECT a.managed_folder_id AS folder_id, COALESCE(SUM(r.byte_size), 0) AS bytes
           FROM assets a
           LEFT JOIN revisions r ON r.revision_id = a.current_revision_id
          WHERE a.deleted_at IS NULL
            AND a.location_kind = 'managed'
            AND a.managed_folder_id IS NOT NULL
            AND ${this.explicitIgnoreSql(openLibrary.connection, 'a', false)}
          GROUP BY a.managed_folder_id`,
      )
      .all() as Array<{ folder_id: string; bytes: number }>;
    for (const row of direct) {
      if (totals.has(row.folder_id)) totals.set(row.folder_id, Number(row.bytes) || 0);
    }
    const depth = new Map<string, number>();
    const byId = new Map(folders.map((folder) => [folder.folder_id, folder]));
    const depthOf = (folderId: string): number => {
      const cached = depth.get(folderId);
      if (cached !== undefined) return cached;
      const parentId = byId.get(folderId)?.parent_folder_id;
      const value = parentId ? depthOf(parentId) + 1 : 0;
      depth.set(folderId, value);
      return value;
    };
    const deepestFirst = [...folders].sort(
      (left, right) => depthOf(right.folder_id) - depthOf(left.folder_id),
    );
    for (const folder of deepestFirst) {
      if (!folder.parent_folder_id) continue;
      totals.set(
        folder.parent_folder_id,
        (totals.get(folder.parent_folder_id) ?? 0) + (totals.get(folder.folder_id) ?? 0),
      );
    }
    return totals;
  },

  /**
   * Recursive counts for the assets that match the current discovery filters.
   * Folder ids match the sidebar: managed folder ids, linked roots, and
   * linked virtual subdirectory ids. Folders with no matches are omitted.
   */
    filteredFolderCounts(this: LibraryServiceHost, input: {
    libraryId: string;
    filters?: FilterClause[] | null;
    showIgnored?: boolean;
  }): {
    all: number;
    root: number;
    folders: Array<{ folderId: string; count: number }>;
  } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const connection = openLibrary.connection;
    const filters = input.filters ?? [];
    const showIgnored = input.showIgnored === true;
    const artifactColumns = columnsFor(connection, 'revision_artifacts');
    const hasIgnoreTable = hasTable(connection, 'linked_ignored_assets');
    const hasAiContent = hasTable(connection, 'ai_content');
    const hasAiAssetTags = hasTable(connection, 'ai_asset_tags');
    const hasSequenceFrames = hasTable(connection, 'asset_sequence_frames');
    const assetColumns = columnsFor(connection, 'assets');
    const revisionColumns = columnsFor(connection, 'revisions');
    const filterFields = new Set(filters.map((filter) => filter.field));
    const { sql: filterWhere, params: filterParams } = this.buildFilterWhere(filters, {
      hasAiContent,
      hasAiAssetTags,
      hasAssetCreatedAt: assetColumns.has('created_at'),
      hasRevisionModifiedAt: revisionColumns.has('modified_at'),
      hasRevisionArtifacts: artifactColumns.has('status') && artifactColumns.has('invalidated_at'),
    });
    const needsDurationMeta =
      filterFields.has('width') ||
      filterFields.has('height') ||
      filterFields.has('duration_ms') ||
      filterFields.has('long_edge') ||
      filterFields.has('aspect_ratio');
    const needsPaletteMeta = filterFields.has('color');
    const needsTechnicalThumbnail =
      filterFields.has('width') ||
      filterFields.has('height') ||
      filterFields.has('long_edge') ||
      filterFields.has('aspect_ratio');
    const needsMetadata =
      filterFields.has('rating') ||
      filterFields.has('favorite') ||
      filterFields.has('source_url');
    const needsModifiedDate = filters.some(
      (filter) => filter.field === 'asset_date' && filter.dateField === 'modified_at',
    );
    const durationMetaJoin = needsDurationMeta
      ? `LEFT JOIN revision_artifacts duration_meta
           ON duration_meta.revision_id = a.current_revision_id
          AND duration_meta.kind = 'extracted_metadata'
          ${artifactColumns.has('status') ? "AND duration_meta.status = 'ready'" : ''}
          AND duration_meta.invalidated_at IS NULL`
      : '';
    const paletteMetaJoin = needsPaletteMeta
      ? `LEFT JOIN revision_artifacts palette_meta
           ON palette_meta.revision_id = a.current_revision_id
          AND palette_meta.kind = 'extracted_palette'
          ${artifactColumns.has('status') ? "AND palette_meta.status = 'ready'" : ''}
          AND palette_meta.invalidated_at IS NULL`
      : '';
    const technicalThumbnailJoin = needsTechnicalThumbnail
      ? singleDisplayArtifactJoin(
          'technical_thumbnail',
          artifactColumns.has('status') ? "AND chosen.status = 'ready'" : '',
        )
      : '';
    const from = `FROM assets a
         ${needsModifiedDate ? 'LEFT JOIN revisions r ON r.revision_id = a.current_revision_id' : ''}
         ${needsMetadata ? 'LEFT JOIN asset_metadata m ON m.asset_id = a.asset_id' : ''}
         ${durationMetaJoin}
         ${paletteMetaJoin}
         ${technicalThumbnailJoin}`;
    const whereParts = buildCatalogAssetVisibilityPredicates({
      scopeKind: 'all',
      showIgnored,
      showMissingLinked: this.showMissingLinkedFiles,
      explicitIgnoreSql: this.explicitIgnoreSql(connection, 'a', showIgnored),
      hasLinkedIgnoredAssets: hasIgnoreTable,
      hasSequenceFrames,
    });
    const params: unknown[] = [];
    if (filterWhere.length > 0) {
      whereParts.push(filterWhere);
      params.push(...filterParams);
    }
    const rows = connection.prepare(
      `SELECT a.location_kind AS location_kind,
              a.managed_folder_id AS managed_folder_id,
              a.linked_folder_id AS linked_folder_id,
              a.relative_file_path AS relative_file_path
         ${from}
        WHERE ${whereParts.join(' AND ')}`,
    ).all(...params) as Array<{
      location_kind: 'managed' | 'linked';
      managed_folder_id: string | null;
      linked_folder_id: string | null;
      relative_file_path: string;
    }>;

    const direct = new Map<string, number>();
    const linkedPaths = new Map<string, string[]>();
    let root = 0;
    for (const row of rows) {
      if (row.location_kind === 'linked' && row.linked_folder_id) {
        const paths = linkedPaths.get(row.linked_folder_id) ?? [];
        paths.push(row.relative_file_path);
        linkedPaths.set(row.linked_folder_id, paths);
        continue;
      }
      if (row.managed_folder_id) {
        direct.set(row.managed_folder_id, (direct.get(row.managed_folder_id) ?? 0) + 1);
      } else {
        root += 1;
      }
    }

    const managedFolders = connection.prepare(
      'SELECT folder_id, parent_folder_id FROM managed_folders',
    ).all() as Array<{ folder_id: string; parent_folder_id: string | null }>;
    const rolled = rollupDirectFolderCounts(
      managedFolders.map((folder) => ({
        folderId: folder.folder_id,
        parentFolderId: folder.parent_folder_id,
      })),
      direct,
    );
    const folders: Array<{ folderId: string; count: number }> = [];
    for (const [folderId, count] of rolled) {
      if (count > 0) folders.push({ folderId, count });
    }
    for (const [linkedFolderId, paths] of linkedPaths) {
      const counts = this.countLinkedAssets(paths);
      for (const [relativePath, count] of counts) {
        if (count.recursive <= 0) continue;
        folders.push({
          folderId: relativePath === ''
            ? linkedFolderId
            : encodeLinkedVirtualFolderId(linkedFolderId, relativePath),
          count: count.recursive,
        });
      }
    }
    return { all: rows.length, root, folders };
  },

  /**
   * Direct child folder cards for the browse canvas (REQ-FOLDER-001/002/003).
   * Counts and covers are batched — never N+1 per card.
   */
    async listFolderBrowseEntriesAsync(this: LibraryServiceHost, input: {
    libraryId: string; parentFolderId: string | null; showIgnored?: boolean;
  }): Promise<FolderBrowseEntry[]> {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const scope = input.parentFolderId === null ? null : this.resolveLinkedFolderScope(openLibrary, input.parentFolderId);
    const prepared = scope ? await this.prepareLinkedAssetPaths(openLibrary, input.showIgnored === true,
      this.navigationReadCheckpoint(input.libraryId, openLibrary), [scope.linkedFolderId], false) : undefined;
    const counts = scope && prepared && this.countLinkedAssets(prepared.get(scope.linkedFolderId)!).get(scope.relativePath);
    const covers = scope && counts && counts.recursive > counts.direct
      ? await prepareLinkedCovers(this.navigationReadCheckpoint(input.libraryId, openLibrary), this, openLibrary,
        scope.linkedFolderId, input.showIgnored === true, scope.relativePath) : undefined;
    return this.listFolderBrowseEntries(input, prepared, covers);
  },

  async folderEntriesByRefsAsync(this: LibraryServiceHost, input: {
    libraryId: string; refs: Array<{ locationKind: 'managed' | 'linked'; folderId: string }>;
  }): Promise<FolderBrowseEntry[]> {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const roots = input.refs.filter((ref) => ref.locationKind === 'linked')
      .flatMap((ref) => this.resolveLinkedFolderScope(openLibrary, ref.folderId)?.linkedFolderId ?? []);
    const prepared = roots.length ? await this.prepareLinkedAssetPaths(openLibrary, false,
      this.navigationReadCheckpoint(input.libraryId, openLibrary), roots, false) : undefined;
    const covers = new Map<string, LinkedCovers>();
    const checkpoint = this.navigationReadCheckpoint(input.libraryId, openLibrary);
    const scopes = linkedCoverScopes(input.refs);
    for (const root of new Set(roots)) {
      covers.set(root, await prepareLinkedCovers(checkpoint, this, openLibrary, root, false, scopes.get(root) ?? ''));
    }
    return this.folderEntriesByRefs(input, prepared, covers);
  },

  listFolderBrowseEntries(this: LibraryServiceHost, input: {
    libraryId: string;
    parentFolderId: string | null;
    showIgnored?: boolean;
  }, preparedPaths?: ReadonlyMap<string, string[]>, preparedCovers?: LinkedCovers): FolderBrowseEntry[] {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    if (input.parentFolderId !== null) {
      const linkedEntries = this.listLinkedFolderBrowseEntries(openLibrary, input, preparedPaths, preparedCovers);
      if (linkedEntries !== null) return linkedEntries;
      const parent = openLibrary.connection
        .prepare('SELECT folder_id FROM managed_folders WHERE folder_id = ?')
        .get(input.parentFolderId) as { folder_id: string } | undefined;
      if (!parent) throw new LibraryServiceError('FOLDER_NOT_FOUND');
    }

    const children = (
      input.parentFolderId === null
        ? openLibrary.connection
            .prepare(
              `SELECT folder_id, parent_folder_id, name, relative_path, path_identity
                 FROM managed_folders
                WHERE parent_folder_id IS NULL
                ORDER BY name COLLATE NOCASE`,
            )
            .all()
        : openLibrary.connection
            .prepare(
              `SELECT folder_id, parent_folder_id, name, relative_path, path_identity
                 FROM managed_folders
                WHERE parent_folder_id = ?
                ORDER BY name COLLATE NOCASE`,
            )
            .all(input.parentFolderId)
    ) as ManagedFolderRow[];
    const visibleChildren = children.filter((row) =>
      input.showIgnored === true || !this.explicitFolderIgnored(openLibrary, 'managed', null, row.relative_path),
    );
    if (visibleChildren.length === 0) return [];

    const counts = this.managedFolderCountMaps(openLibrary, visibleChildren.map((row) => row.folder_id), input.showIgnored === true);
    const recursiveCounts = this.managedFolderRecursiveAssetCounts(
      openLibrary,
      visibleChildren,
      input.showIgnored === true,
    );
    const coverMap = this.folderCoverArtifactMap(
      openLibrary,
      visibleChildren.map((row) => row.folder_id),
      input.showIgnored === true,
    );
    // Serpent-d0nv: scheduling candidates are the top-3 direct assets by path
    // with NO ready-thumbnail requirement — the cover scene must enqueue the
    // folders that have no covers yet (the user-visible symptom).
    const coverCandidateMap = this.folderCoverCandidateAssetMap(
      openLibrary,
      visibleChildren.map((row) => row.folder_id),
      input.showIgnored === true,
    );

    return this.withSequenceFolderCovers(openLibrary, visibleChildren.map((row) => {
      const directAssetCount = counts.directAssetCounts.get(row.folder_id) ?? 0;
      return {
        folderId: row.folder_id,
        parentFolderId: row.parent_folder_id,
        locationKind: 'managed' as const,
        name: row.name,
        relativePath: row.relative_path,
        status: 'available' as const,
        directAssetCount,
        // Serpent-toh / REQ-FOLDER-003: display all descendant assets.
        recursiveAssetCount: recursiveCounts.get(row.folder_id) ?? directAssetCount,
        childFolderCount: counts.childFolderCounts.get(row.folder_id) ?? 0,
        coverArtifactIds: coverMap.get(row.folder_id) ?? [],
        // Serpent-d0nv: cover candidates as asset ids (cover scene scheduling
        // + progressive refresh on thumbnail.ready). Candidates do NOT require
        // a ready thumbnail — ungenerated assets get enqueued by the cover
        // scene; display covers stay ready-gated in coverArtifactIds.
        coverAssetIds: coverCandidateMap.get(row.folder_id) ?? [],
        linkedFolderId: null,
      };
    }));
  },

  /**
   * Serpent-f74e48: real FolderBrowseEntry (counts + covers) for concrete
   * folder refs matched by text search — so search-result folder cards reuse
   * the exact asset-browser cards (preview images included). Accepts managed
   * ids, linked-root ids and encoded linked virtual subdirectory ids.
   */
    folderEntriesByRefs(this: LibraryServiceHost, input: {
    libraryId: string;
    refs: Array<{ locationKind: 'managed' | 'linked'; folderId: string }>;
  }, preparedPaths?: ReadonlyMap<string, string[]>, preparedCovers?: ReadonlyMap<string, LinkedCovers>): FolderBrowseEntry[] {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const results: FolderBrowseEntry[] = [];

    const managedIds = input.refs
      .filter((ref) => ref.locationKind === 'managed')
      .map((ref) => ref.folderId);
    if (managedIds.length > 0) {
      const rows = sqliteAllInChunks<string, ManagedFolderRow>({
        connection: openLibrary.connection,
        values: managedIds,
        buildSql: (placeholders) =>
          `SELECT folder_id, parent_folder_id, name, relative_path, path_identity
             FROM managed_folders
            WHERE folder_id IN (${placeholders})`,
      });
      const rowById = new Map(rows.map((row) => [row.folder_id, row]));
      const visibleIds = rows
        .filter(
          (row) =>
            !this.explicitFolderIgnored(
              openLibrary,
              'managed',
              null,
              row.relative_path,
            ),
        )
        .map((row) => row.folder_id);
      const counts = this.managedFolderCountMaps(openLibrary, visibleIds, false);
      const recursiveCounts = this.managedFolderRecursiveAssetCounts(
        openLibrary,
        rows,
        false,
      );
      const coverMap = this.folderCoverArtifactMap(openLibrary, visibleIds, false);
      const coverCandidateMap = this.folderCoverCandidateAssetMap(
        openLibrary,
        visibleIds,
        false,
      );
      for (const folderId of managedIds) {
        const row = rowById.get(folderId);
        if (!row) continue;
        if (
          this.explicitFolderIgnored(
            openLibrary,
            'managed',
            null,
            row.relative_path,
          )
        ) {
          continue;
        }
        const directAssetCount = counts.directAssetCounts.get(folderId) ?? 0;
        results.push({
          folderId: row.folder_id,
          parentFolderId: row.parent_folder_id,
          locationKind: 'managed' as const,
          name: row.name,
          relativePath: row.relative_path,
          status: 'available' as const,
          directAssetCount,
          recursiveAssetCount:
            recursiveCounts.get(folderId) ?? directAssetCount,
          childFolderCount: counts.childFolderCounts.get(folderId) ?? 0,
          coverArtifactIds: coverMap.get(folderId) ?? [],
          coverAssetIds: coverCandidateMap.get(folderId) ?? [],
          linkedFolderId: null,
        });
      }
    }

    const linkedRefs = input.refs.filter(
      (ref) => ref.locationKind === 'linked',
    );
    const scopes = linkedCoverScopes(linkedRefs);
    const projections = new Map<string, {
      assetCounts: ReturnType<LibraryServiceHost['countLinkedAssets']>;
      children: Map<string, string[]>;
      covers: LinkedCovers;
    }>();
    for (const ref of linkedRefs) {
      const resolved = this.resolveLinkedFolderScope(openLibrary, ref.folderId);
      if (!resolved) continue;
      const root = resolved.linkedFolderId;
      let projection = projections.get(root);
      if (!projection) {
        const paths = preparedPaths?.get(root) ?? this.listLinkedAssetRelativePaths(openLibrary, root, false);
        const assetCounts = this.countLinkedAssets(paths);
        projection = {
          assetCounts,
          children: linkedChildrenByParent([...assetCounts.keys()].sort()),
          covers: preparedCovers?.get(root) ?? linkedDirectoryCovers(this, openLibrary, root, false, scopes.get(root) ?? ''),
        };
        projections.set(root, projection);
      }
      const { assetCounts, children, covers } = projection;
      const isRoot = resolved.relativePath === '';
      const directoryCounts = assetCounts.get(resolved.relativePath);
      const directAssetCount = directoryCounts?.direct ?? 0;
      const recursiveAssetCount = directoryCounts?.recursive ?? 0;
      const directChildDirs = children.get(resolved.relativePath) ?? [];
      const pureChildDirs = directAssetCount === 0 && directChildDirs.length > 0 ? directChildDirs : [];
      const name = isRoot
        ? this.linkedFolderDisplayName(openLibrary, resolved.linkedFolderId)
        : linkedDirectoryName(resolved.relativePath);
      results.push({
        folderId: ref.folderId,
        parentFolderId: null,
        locationKind: 'linked' as const,
        name,
        relativePath: resolved.relativePath,
        status: resolved.status,
        directAssetCount,
        recursiveAssetCount,
        childFolderCount: 0,
        coverArtifactIds: covers.artifacts(resolved.relativePath, pureChildDirs),
        coverAssetIds: covers.candidates(resolved.relativePath, pureChildDirs),
        linkedFolderId: resolved.linkedFolderId,
      });
    }

    return this.withSequenceFolderCovers(openLibrary, results);
  },
};
