import { directChildLinkedDirectories, encodeLinkedVirtualFolderId, linkedDirectoryName, parentLinkedRelativePath, parseLinkedVirtualFolderId } from '../../../shared/linked-folder-tree';
import { collectLinkedAssetPaths } from '../../linked-asset-path-projection';
import { columnsFor, hasTable } from '../../lenient-columns';
import { sqliteAllInChunks, withSqliteInPredicate } from '../../sqlite-in';
import { sanitizeEntityAppearance } from '../../../shared/entity-appearance';
import { LibraryServiceError, type ManagedFolderRow, type OpenLibrary, type OperationManifest, serviceError, SimulatedCrashError } from '../infra/domain-models-and-errors';
import { copyNameCandidates, realDirectoryExists, realFileExists } from '../infra/process-and-fs-runtime';
import { type BigIntStats, constants, copyFileSync, existsSync, lstatSync, mkdirSync, renameSync, rmdirSync, rmSync, statfsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { normalizeFolderName, normalizeRelativeAssetPath, portablePathIdentity } from '../../library-rules';
import type { AssetSummary, FolderBrowseEntry, LinkedFolderRule, LinkedFolderSummary, ManagedFolderSummary } from '../../../shared/asset-types';
import type { LibraryServiceHost } from '../service-host';

export interface FolderTreeProjectionPublic {
  listLinkedFoldersAsync(libraryId: string): Promise<LinkedFolderSummary[]>;
  listLinkedFolders(libraryId: string, preparedPaths?: ReadonlyMap<string, string[]>): LinkedFolderSummary[];
  getLinkedFolderRules(input: { libraryId: string; folderId: string }): LinkedFolderRule[];
  setLinkedFolderRules(input: {
    libraryId: string;
    folderId: string;
    rules: LinkedFolderRule[];
  }): { rules: LinkedFolderRule[]; hiddenCount: number; restoredCount: number };
  copyAssetsToLinkedFolder(input: {
    libraryId: string;
    folderId: string;
    relativePath?: string;
    assetIds: string[];
    conflictStrategy: 'keep-both' | 'replace' | 'skip';
  }, onProcessed?: () => void): {
    copiedCount: number;
    skippedCount: number;
    assets: AssetSummary[];
    /** 本次实际复制成功的源资产 id（skip 冲突时不包含被跳过的），供 moveAssets 移动后清理源。 */
    copiedSourceAssetIds: string[];
  };
  copyLinkedAssetsToManagedFolder(input: {
    libraryId: string;
    assetIds: string[];
    targetFolderId: string | null;
  }): { copiedCount: number; skippedCount: number; assets: AssetSummary[] };
  convertLinkedFolderToManaged(input: {
    libraryId: string;
    folderId: string;
    targetFolderId?: string;
  }): { managedFolderId: string; convertedCount: number; assets: AssetSummary[] };
}

export interface FolderTreeProjectionInternal {
  linkedFolderDisplayName(openLibrary: OpenLibrary, linkedFolderId: string): string;
  listLinkedFolderBrowseEntries(openLibrary: OpenLibrary, input: { parentFolderId: string | null; showIgnored?: boolean }, preparedPaths?: ReadonlyMap<string, string[]>): FolderBrowseEntry[] | null;
  resolveLinkedFolderScope(openLibrary: OpenLibrary, folderId: string): {
    linkedFolderId: string;
    relativePath: string;
    status: 'available' | 'offline';
    absoluteRootPath: string;
  } | null;
  linkedAssetPathKey(openLibrary: OpenLibrary, linkedFolderId: string, showIgnored: boolean): string;
  prepareLinkedAssetPaths(openLibrary: OpenLibrary, showIgnored: boolean, checkpoint: () => Promise<void>, rootIds?: readonly string[], prepareDirectories?: boolean): Promise<Map<string, string[]>>;
  listLinkedAssetRelativePaths(openLibrary: OpenLibrary, linkedFolderId: string, showIgnored: boolean): string[];
  readLinkedAssetPaths(openLibrary: OpenLibrary, linkedFolderId: string, showIgnored: boolean, page?: { after: string | null; limit: number }): string[];
  linkedDirectoryCoverArtifactIds(openLibrary: OpenLibrary, linkedFolderId: string, relativePath: string, showIgnored: boolean, childDirs?: string[]): string[];
  linkedDirectoryCoverCandidateAssetIds(openLibrary: OpenLibrary, linkedFolderId: string, relativePath: string, showIgnored: boolean, childDirs?: string[]): string[];
  managedFolderRecursiveAssetCounts(openLibrary: OpenLibrary, folders: Array<{ folder_id: string; relative_path: string }>, showIgnored?: boolean, precomputedDirectCounts?: ReadonlyMap<string, number>): Map<string, number>;
  managedFolderCountMaps(openLibrary: OpenLibrary, folderIds?: string[], showIgnored?: boolean): {
    directAssetCounts: Map<string, number>;
    childFolderCounts: Map<string, number>;
  };
  withSequenceFolderCovers(openLibrary: OpenLibrary, entries: FolderBrowseEntry[]): FolderBrowseEntry[];
  folderCoverArtifactMap(openLibrary: OpenLibrary, folderIds: string[], showIgnored?: boolean): Map<string, string[]>;
  populateChildFolderCovers(openLibrary: OpenLibrary, parentFolderIds: string[], covers: Map<string, string[]>, showIgnored?: boolean): void;
  folderCoverCandidateAssetMap(openLibrary: OpenLibrary, folderIds: string[], showIgnored?: boolean): Map<string, string[]>;
  populateChildFolderCandidateAssets(openLibrary: OpenLibrary, parentFolderIds: string[], candidates: Map<string, string[]>, showIgnored?: boolean): void;
  summarizeManagedFolderRow(openLibrary: OpenLibrary, row: ManagedFolderRow, counts?: {
      directAssetCounts: Map<string, number>;
      childFolderCounts: Map<string, number>;
    }): ManagedFolderSummary;
  summarizeManagedFolderRowRecursive(openLibrary: OpenLibrary, row: ManagedFolderRow): ManagedFolderSummary;
  indexedLinkedDirectoryPrefixes(openLibrary: OpenLibrary, linkedFolderId: string, rules: LinkedFolderRule[], includeGitignoreHidden?: boolean, parent?: string): string[];
}

export const folderTreeProjectionDomain: FolderTreeProjectionPublic & FolderTreeProjectionInternal & ThisType<LibraryServiceHost> = {
  linkedFolderDisplayName(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    linkedFolderId: string,
  ): string {
    const row = openLibrary.connection
      .prepare(
        `SELECT display_name FROM linked_folders WHERE folder_id = ?`,
      )
      .get(linkedFolderId) as { display_name: string } | undefined;
    return row?.display_name ?? 'Linked';
  },

  /**
   * Serpent-a9vh: virtual child folders for a linked root or linked subdir.
   * Returns null when `parentFolderId` is not a linked scope.
   */
    listLinkedFolderBrowseEntries(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    input: { parentFolderId: string | null; showIgnored?: boolean },
    preparedPaths?: ReadonlyMap<string, string[]>,
  ): FolderBrowseEntry[] | null {
    if (input.parentFolderId === null) return null;
    const resolved = this.resolveLinkedFolderScope(openLibrary, input.parentFolderId);
    if (!resolved) return null;

    const paths = preparedPaths?.get(resolved.linkedFolderId) ?? this.listLinkedAssetRelativePaths(
      openLibrary,
      resolved.linkedFolderId,
      input.showIgnored === true,
    );
    const assetCounts = this.countLinkedAssets(paths);
    const assetPrefixes = [...assetCounts.keys()].filter((prefix) => prefix !== '');
    const rules = this.getLinkedFolderRules({ libraryId: openLibrary.summary.libraryId, folderId: resolved.linkedFolderId });
    const diskChildren = (parent: string) => this.indexedLinkedDirectoryPrefixes(openLibrary,
      resolved.linkedFolderId, rules, input.showIgnored === true, parent);
    const folderIgnored = this.linkedFolderIgnored(openLibrary, resolved.linkedFolderId);
    const children = [...new Set([...directChildLinkedDirectories(assetPrefixes, resolved.relativePath),
      ...diskChildren(resolved.relativePath)])].sort()
      .filter((relativePath) => input.showIgnored === true || !folderIgnored(relativePath));
    if (children.length === 0) return [];
    const diskGrandchildren = this.linkedDirectoryIndex(openLibrary).childrenByParent(resolved.linkedFolderId, children);
    const childDirectories = new Map(children.map((relativePath) => [relativePath,
      [...new Set([...directChildLinkedDirectories(assetPrefixes, relativePath), ...(diskGrandchildren.get(relativePath) ?? []).filter((path) => !this.linkedPathIsIgnored(`${path}/__serpent_probe__`, rules)
        && (input.showIgnored === true || !folderIgnored(path)))])],
    ]));

    return this.withSequenceFolderCovers(openLibrary, children.map((relativePath) => {
      const folderId = encodeLinkedVirtualFolderId(resolved.linkedFolderId, relativePath);
      const directoryAssetCounts = assetCounts.get(relativePath);
      const directAssetCount = directoryAssetCounts?.direct ?? 0;
      const recursiveAssetCount = directoryAssetCounts?.recursive ?? 0;
      const directChildDirs = childDirectories.get(relativePath) ?? [];
      const childFolderCount = directChildDirs.length;
      const pureChildDirs = directAssetCount === 0 && childFolderCount > 0 ? directChildDirs : [];
      return {
        folderId,
        parentFolderId: input.parentFolderId,
        locationKind: 'linked' as const,
        name: linkedDirectoryName(relativePath),
        relativePath,
        status: resolved.status,
        directAssetCount,
        recursiveAssetCount,
        childFolderCount,
        coverArtifactIds: this.linkedDirectoryCoverArtifactIds(
          openLibrary,
          resolved.linkedFolderId,
          relativePath,
          input.showIgnored === true,
          pureChildDirs,
        ),
        // Serpent-d0nv: cover candidates as asset ids (cover scene scheduling
        // + progressive refresh on thumbnail.ready). Candidates do NOT require
        // a ready thumbnail — ungenerated assets get enqueued by the cover
        // scene; display covers stay ready-gated in coverArtifactIds.
        coverAssetIds: this.linkedDirectoryCoverCandidateAssetIds(
          openLibrary,
          resolved.linkedFolderId,
          relativePath,
          input.showIgnored === true,
          pureChildDirs,
        ),
        linkedFolderId: resolved.linkedFolderId,
      };
    }));
  },

  resolveLinkedFolderScope(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    folderId: string,
  ): {
    linkedFolderId: string;
    relativePath: string;
    status: 'available' | 'offline';
    absoluteRootPath: string;
  } | null {
    const virtual = parseLinkedVirtualFolderId(folderId);
    const linkedFolderId = virtual?.linkedFolderId ?? folderId;
    const row = openLibrary.connection
      .prepare(
        `SELECT folder_id, status, absolute_root_path
           FROM linked_folders
          WHERE folder_id = ? AND library_id = ?`,
      )
      .get(linkedFolderId, openLibrary.summary.libraryId) as
      | {
          folder_id: string;
          status: 'available' | 'offline';
          absolute_root_path: string;
        }
      | undefined;
    if (!row) return null;
    if (virtual && virtual.relativePath === '') return null;
    return {
      linkedFolderId: row.folder_id,
      relativePath: virtual?.relativePath ?? '',
      status: row.status,
      absoluteRootPath: row.absolute_root_path,
    };
  },

  linkedAssetPathKey(this: LibraryServiceHost, openLibrary: OpenLibrary, linkedFolderId: string, showIgnored: boolean): string {
    const membershipVersion = this.linkedDirectoryIndex(openLibrary).membershipVersion(linkedFolderId)
      ?? this.getBrowseChangeSequence(openLibrary.summary.libraryId);
    return `${membershipVersion}:${showIgnored}:${this.showMissingLinkedFiles}`;
  },

  async prepareLinkedAssetPaths(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    showIgnored: boolean,
    checkpoint: () => Promise<void>,
    rootIds?: readonly string[],
    prepareDirectories = true,
  ): Promise<Map<string, string[]>> {
    const prepared = new Map<string, string[]>();
    let roots = this.linkedAssetPaths.get(openLibrary);
    if (!roots) {
      roots = new Map();
      this.linkedAssetPaths.set(openLibrary, roots);
    }
    const rows = rootIds ? [...new Set(rootIds)].map((folder_id) => ({ folder_id }))
      : openLibrary.connection.prepare('SELECT folder_id FROM linked_folders').all() as Array<{ folder_id: string }>;
    for (const row of rows) {
      if (!rootIds && !showIgnored && this.linkedFolderIgnored(openLibrary, row.folder_id)('')) continue;
      if (prepareDirectories) await this.linkedDirectoryIndex(openLibrary).prepare(row.folder_id, checkpoint);
      const key = this.linkedAssetPathKey(openLibrary, row.folder_id, showIgnored);
      const rootKey = `${row.folder_id}:${showIgnored}`;
      const cached = roots.get(rootKey);
      if (cached?.key === key) {
        prepared.set(row.folder_id, cached.paths);
        continue;
      }
      const projection = await collectLinkedAssetPaths(
        (after, limit) => this.readLinkedAssetPaths(openLibrary, row.folder_id, showIgnored, { after, limit }),
        checkpoint,
      );
      prepared.set(row.folder_id, projection.paths);
      this.linkedAssetCounts.set(projection.paths, projection.counts);
      if (this.linkedAssetPathKey(openLibrary, row.folder_id, showIgnored) === key) {
        roots.set(rootKey, { key, paths: projection.paths });
      }
    }
    return prepared;
  },

  listLinkedAssetRelativePaths(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    linkedFolderId: string,
    showIgnored: boolean,
  ): string[] {
    const key = this.linkedAssetPathKey(openLibrary, linkedFolderId, showIgnored);
    let roots = this.linkedAssetPaths.get(openLibrary);
    if (!roots) {
      roots = new Map();
      this.linkedAssetPaths.set(openLibrary, roots);
    }
    const rootKey = `${linkedFolderId}:${showIgnored}`;
    const cached = roots.get(rootKey);
    if (cached?.key === key) return cached.paths;
    const paths = this.readLinkedAssetPaths(openLibrary, linkedFolderId, showIgnored);
    roots.set(rootKey, { key, paths });
    return paths;
  },

  readLinkedAssetPaths(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    linkedFolderId: string,
    showIgnored: boolean,
    page?: { after: string | null; limit: number },
  ): string[] {
    const connection = openLibrary.connection;
    const hasIgnoreTable = this.catalogTableHasRows(connection, 'linked_ignored_assets');
    const hasSequenceFrames = this.catalogTableHasRows(connection, 'asset_sequence_frames');
    const hasExplicitIgnores = this.catalogTableHasRows(connection, 'explicit_ignored_paths')
      || this.catalogTableHasRows(connection, 'gitignore_ignored_paths');
    const rows = connection
      .prepare(
        `SELECT a.relative_file_path
           FROM assets a
          WHERE a.linked_folder_id = ?
            ${page?.after === null || page === undefined ? '' : 'AND a.relative_file_path > ?'}
            AND a.location_kind = 'linked'
            AND a.deleted_at IS NULL
            ${this.showMissingLinkedFiles ? '' : "AND a.availability <> 'missing'"}
            ${hasIgnoreTable
              ? 'AND NOT EXISTS (SELECT 1 FROM linked_ignored_assets ignored WHERE ignored.asset_id = a.asset_id)'
              : ''}
            AND ${hasExplicitIgnores ? this.explicitIgnoreSql(connection, 'a', showIgnored) : '1 = 1'}
            ${hasSequenceFrames
              ? `AND NOT EXISTS (
              SELECT 1
                FROM asset_sequence_frames hidden_sequence_frame
               WHERE hidden_sequence_frame.asset_id = a.asset_id
                 AND hidden_sequence_frame.position > 0
            )`
              : ''}
            ${page === undefined ? '' : 'ORDER BY a.relative_file_path LIMIT ?'}`,
      )
      .all(linkedFolderId, ...(page?.after === null || page === undefined ? [] : [page.after]), ...(page === undefined ? [] : [page.limit])) as Array<{ relative_file_path: string }>;
    return rows.map((row) => row.relative_file_path);
  },

  linkedDirectoryCoverArtifactIds(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    linkedFolderId: string,
    relativePath: string,
    showIgnored: boolean,
    childDirs: string[] = [],
  ): string[] {
    if (!columnsFor(openLibrary.connection, 'revision_artifacts').has('status')) {
      return [];
    }
    const prefix = relativePath === '' ? '' : `${relativePath}/`;
    const rows = openLibrary.connection
      .prepare(
        `SELECT ra.artifact_id, a.relative_file_path
           FROM assets a
           JOIN revision_artifacts ra
             ON ra.revision_id = a.current_revision_id
            AND ra.kind IN ('thumbnail', 'video_poster')
            AND ra.status = 'ready'
            AND ra.invalidated_at IS NULL
          WHERE a.linked_folder_id = ?
            AND a.location_kind = 'linked'
            AND a.deleted_at IS NULL
            ${this.showMissingLinkedFiles ? '' : "AND a.availability <> 'missing'"}
            AND ${this.explicitIgnoreSql(openLibrary.connection, 'a', showIgnored)}
            AND (
              ? = ''
              OR a.relative_file_path = ?
              OR (? != '' AND substr(a.relative_file_path, 1, ?) = ?)
            )
          ORDER BY a.relative_file_path`,
      )
      .all(
        linkedFolderId,
        relativePath,
        relativePath,
        prefix,
        [...prefix].length,
        prefix,
      ) as Array<{ artifact_id: string; relative_file_path: string }>;

    const scopedRows = relativePath === '' && childDirs.length === 0
      ? rows.filter((row) => !row.relative_file_path.includes('/'))
      : rows;

    if (childDirs.length === 0) {
      return scopedRows.slice(0, 3).map((row) => row.artifact_id);
    }

    // Serpent-9021d1: Pure linked folder — round-robin across direct child directories
    const childPrefixes = childDirs.map((d) => (d === '' ? '' : `${d}/`));
    const byChild: string[][] = childDirs.map(() => []);
    for (const row of rows) {
      for (let i = 0; i < childDirs.length; i++) {
        const cPrefix = childPrefixes[i]!;
        if (row.relative_file_path === childDirs[i] || row.relative_file_path.startsWith(cPrefix)) {
          byChild[i]!.push(row.artifact_id);
          break;
        }
      }
    }

    const picked: string[] = [];
    let round = 0;
    while (picked.length < 4) {
      let addedInRound = false;
      for (let c = 0; c < childDirs.length && picked.length < 4; c++) {
        const list = byChild[c];
        if (list && round < list.length) {
          picked.push(list[round]!);
          addedInRound = true;
        }
      }
      if (!addedInRound) break;
      round++;
    }
    return picked;
  },

  /**
   * Serpent-d0nv: linked-directory cover scheduling candidates — the top-4
   * direct linked assets by path, with NO ready-thumbnail requirement (see
   * folderCoverCandidateAssetMap).
   */
    linkedDirectoryCoverCandidateAssetIds(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    linkedFolderId: string,
    relativePath: string,
    showIgnored: boolean,
    childDirs: string[] = [],
  ): string[] {
    const prefix = relativePath === '' ? '' : `${relativePath}/`;
    const rows = openLibrary.connection
      .prepare(
        `SELECT a.asset_id, a.relative_file_path
           FROM assets a
          WHERE a.linked_folder_id = ?
            AND a.location_kind = 'linked'
            AND a.deleted_at IS NULL
            AND ${this.explicitIgnoreSql(openLibrary.connection, 'a', showIgnored)}
            AND (
              ? = ''
              OR a.relative_file_path = ?
              OR (? != '' AND substr(a.relative_file_path, 1, ?) = ?)
            )
          ORDER BY a.relative_file_path`,
      )
      .all(
        linkedFolderId,
        relativePath,
        relativePath,
        prefix,
        [...prefix].length,
        prefix,
      ) as Array<{ asset_id: string; relative_file_path: string }>;

    const scopedRows = relativePath === '' && childDirs.length === 0
      ? rows.filter((row) => !row.relative_file_path.includes('/'))
      : rows;

    if (childDirs.length === 0) {
      return scopedRows.slice(0, 3).map((row) => row.asset_id);
    }

    // Serpent-9021d1: Pure linked folder — round-robin across direct child directories
    const childPrefixes = childDirs.map((d) => (d === '' ? '' : `${d}/`));
    const byChild: string[][] = childDirs.map(() => []);
    for (const row of rows) {
      for (let i = 0; i < childDirs.length; i++) {
        const cPrefix = childPrefixes[i]!;
        if (row.relative_file_path === childDirs[i] || row.relative_file_path.startsWith(cPrefix)) {
          byChild[i]!.push(row.asset_id);
          break;
        }
      }
    }

    const picked: string[] = [];
    let round = 0;
    while (picked.length < 4) {
      let addedInRound = false;
      for (let c = 0; c < childDirs.length && picked.length < 4; c++) {
        const list = byChild[c];
        if (list && round < list.length) {
          picked.push(list[round]!);
          addedInRound = true;
        }
      }
      if (!addedInRound) break;
      round++;
    }
    return picked;
  },

  /**
   * Count assets in each folder's full subtree (self + descendants by
   * relative_path prefix). Serpent-toh / REQ-FOLDER-003.
   */
    managedFolderRecursiveAssetCounts(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    folders: Array<{ folder_id: string; relative_path: string }>,
    showIgnored = false,
    precomputedDirectCounts?: ReadonlyMap<string, number>,
  ): Map<string, number> {
    const result = new Map<string, number>();
    if (folders.length === 0) return result;

    // Serpent-4bdd26 / 0032-E.3: serve the recursive totals from the memo
    // until a browse-visible write advances the narrow sequence. Thumbnail,
    // job and artifact progress must not evict this sidebar read model.
    const browseChangeSequence = this.getBrowseChangeSequence(openLibrary.summary.libraryId);
    const cacheKey = `${browseChangeSequence}\u0000${showIgnored ? 'ignored' : 'visible'}`;
    if (openLibrary.folderCountCache?.key === cacheKey) {
      const cached = openLibrary.folderCountCache.counts;
      for (const folder of folders) {
        result.set(folder.folder_id, cached.get(folder.folder_id) ?? 0);
      }
      return result;
    }

    const allFolders = (openLibrary.connection
      .prepare(
        'SELECT folder_id, parent_folder_id, relative_path FROM managed_folders',
      )
      .all() as Array<{
        folder_id: string;
        parent_folder_id: string | null;
        relative_path: string;
      }>).filter((folder) =>
        showIgnored || !this.explicitFolderIgnored(openLibrary, 'managed', null, folder.relative_path),
    );
    const directAssetCounts = precomputedDirectCounts
      ?? this.managedFolderCountMaps(
        openLibrary,
        undefined,
        showIgnored,
      ).directAssetCounts;
    const totals = new Map(
      allFolders.map((folder) => [
        folder.folder_id,
        directAssetCounts.get(folder.folder_id) ?? 0,
      ] as const),
    );

    // Aggregate each folder into its parent once, deepest first. The previous
    // implementation compared every folder path with every other path (O(F²))
    // on every sidebar/navigation load; the parent relation makes this O(F log
    // F) for the depth ordering plus O(F) aggregation.
    const deepestFirst = [...allFolders].sort(
      (left, right) =>
        right.relative_path.split('/').length - left.relative_path.split('/').length,
    );
    for (const folder of deepestFirst) {
      if (!folder.parent_folder_id) continue;
      const parentTotal = totals.get(folder.parent_folder_id);
      if (parentTotal === undefined) continue;
      totals.set(
        folder.parent_folder_id,
        parentTotal + (totals.get(folder.folder_id) ?? 0),
      );
    }
    openLibrary.folderCountCache = { key: cacheKey, counts: totals };
    for (const folder of folders) {
      result.set(folder.folder_id, totals.get(folder.folder_id) ?? 0);
    }
    return result;
  },

  managedFolderCountMaps(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    folderIds?: string[],
    showIgnored = false,
  ): {
    directAssetCounts: Map<string, number>;
    childFolderCounts: Map<string, number>;
  } {
    const directAssetCounts = new Map<string, number>();
    const childFolderCounts = new Map<string, number>();

    if (folderIds && folderIds.length === 0) {
      return { directAssetCounts, childFolderCounts };
    }

    const presence = this.catalogVisibilityPresence(openLibrary);
    const hasIgnoreTable = presence.linkedIgnored;
    const hasSequenceFrames = presence.sequenceFrames;
    const hasExplicitIgnore = presence.explicitIgnored;
    const hasGitignore = presence.gitignoreIgnored;
    const hasAnyPathIgnores = hasExplicitIgnore || hasGitignore;

    if (folderIds) {
      const connection = openLibrary.connection;
      const assetRows = withSqliteInPredicate(
        openLibrary.connection,
        'managed_folder_id',
        folderIds,
        (sql, params) =>
          openLibrary.connection
            .prepare(
              `SELECT managed_folder_id AS folder_id, COUNT(*) AS count
                 FROM assets
                WHERE ${sql}
                  AND deleted_at IS NULL
                  ${hasIgnoreTable
                    ? 'AND NOT EXISTS (SELECT 1 FROM linked_ignored_assets ignored WHERE ignored.asset_id = assets.asset_id)'
                    : ''}
                  ${!showIgnored && hasAnyPathIgnores
                    ? `AND ${this.explicitIgnoreSql(connection, 'assets', showIgnored)}`
                    : ''}
                  ${hasSequenceFrames
                    ? `AND NOT EXISTS (
                    SELECT 1
                      FROM asset_sequence_frames hidden_sequence_frame
                     WHERE hidden_sequence_frame.asset_id = assets.asset_id
                       AND hidden_sequence_frame.position > 0
                  )`
                    : ''}
                GROUP BY managed_folder_id`,
            )
            .all(...params) as Array<{ folder_id: string; count: number }>,
      );
      for (const row of assetRows) directAssetCounts.set(row.folder_id, row.count);

      const folderIgnoreClauses = [
        hasExplicitIgnore
          ? `NOT EXISTS (
            SELECT 1 FROM explicit_ignored_paths ignored_folder
             WHERE ignored_folder.location_kind = 'managed'
               AND ignored_folder.linked_folder_id = ''
               AND ignored_folder.path_kind = 'folder'
               AND (mf.relative_path = ignored_folder.relative_path
                 OR mf.relative_path LIKE ignored_folder.relative_path || '/%')
          )`
          : null,
        hasGitignore
          ? `NOT EXISTS (
            SELECT 1 FROM gitignore_ignored_paths ignored_git
             WHERE ignored_git.path_kind = 'folder'
               AND (mf.relative_path = ignored_git.relative_path
                 OR mf.relative_path LIKE ignored_git.relative_path || '/%')
          )`
          : null,
      ].filter((sql): sql is string => sql !== null);
      const childRows = withSqliteInPredicate(
        openLibrary.connection,
        'parent_folder_id',
        folderIds,
        (sql, params) =>
          openLibrary.connection
            .prepare(
              `SELECT parent_folder_id AS folder_id, COUNT(*) AS count
                 FROM managed_folders mf
                WHERE ${sql}
                  AND ${
                    showIgnored || folderIgnoreClauses.length === 0
                      ? '1 = 1'
                      : folderIgnoreClauses.join(' AND ')
                  }
                GROUP BY parent_folder_id`,
            )
            .all(...params) as Array<{ folder_id: string; count: number }>,
      );
      for (const row of childRows) childFolderCounts.set(row.folder_id, row.count);
      return { directAssetCounts, childFolderCounts };
    }

    const connection = openLibrary.connection;
    const assetRows = openLibrary.connection
      .prepare(
        `SELECT managed_folder_id AS folder_id, COUNT(*) AS count
           FROM assets
          WHERE managed_folder_id IS NOT NULL
            AND deleted_at IS NULL
            ${hasIgnoreTable
              ? 'AND NOT EXISTS (SELECT 1 FROM linked_ignored_assets ignored WHERE ignored.asset_id = assets.asset_id)'
              : ''}
            ${!showIgnored && hasAnyPathIgnores
              ? `AND ${this.explicitIgnoreSql(connection, 'assets', showIgnored)}`
              : ''}
            ${hasSequenceFrames
              ? `AND NOT EXISTS (
              SELECT 1
                FROM asset_sequence_frames hidden_sequence_frame
               WHERE hidden_sequence_frame.asset_id = assets.asset_id
                 AND hidden_sequence_frame.position > 0
            )`
              : ''}
          GROUP BY managed_folder_id`,
      )
      .all() as Array<{ folder_id: string; count: number }>;
    for (const row of assetRows) directAssetCounts.set(row.folder_id, row.count);

    const folderIgnoreClauses = [
      hasExplicitIgnore
        ? `NOT EXISTS (
          SELECT 1 FROM explicit_ignored_paths ignored_folder
           WHERE ignored_folder.location_kind = 'managed'
             AND ignored_folder.linked_folder_id = ''
             AND ignored_folder.path_kind = 'folder'
             AND (mf.relative_path = ignored_folder.relative_path
               OR mf.relative_path LIKE ignored_folder.relative_path || '/%')
        )`
        : null,
      hasGitignore
        ? `NOT EXISTS (
          SELECT 1 FROM gitignore_ignored_paths ignored_git
           WHERE ignored_git.path_kind = 'folder'
             AND (mf.relative_path = ignored_git.relative_path
               OR mf.relative_path LIKE ignored_git.relative_path || '/%')
        )`
        : null,
    ].filter((sql): sql is string => sql !== null);
    const childRows = openLibrary.connection
      .prepare(
        `SELECT parent_folder_id AS folder_id, COUNT(*) AS count
           FROM managed_folders mf
          WHERE parent_folder_id IS NOT NULL
            AND ${
              showIgnored || folderIgnoreClauses.length === 0
                ? '1 = 1'
                : folderIgnoreClauses.join(' AND ')
            }
          GROUP BY parent_folder_id`,
      )
      .all() as Array<{ folder_id: string; count: number }>;
    for (const row of childRows) childFolderCounts.set(row.folder_id, row.count);
    return { directAssetCounts, childFolderCounts };
  },

  /**
   * Sequence frames shown from the original file have no thumbnail artifact,
   * so a folder that only contains a sequence would otherwise stay on the
   * default folder glyph. Point the cover at the sequence's first frame.
   */
    withSequenceFolderCovers(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    entries: FolderBrowseEntry[],
  ): FolderBrowseEntry[] {
    if (!hasTable(openLibrary.connection, 'asset_sequence_frames')) {
      return this.withCustomFolderCovers(openLibrary, entries);
    }
    const pending = entries.filter((entry) => entry.coverArtifactIds.length === 0);
    if (pending.length === 0) return this.withCustomFolderCovers(openLibrary, entries);
    const previews = new Map<string, { assetId: string; revisionId: string }>();
    const managedIds = pending
      .filter((entry) => entry.locationKind === 'managed')
      .map((entry) => entry.folderId);
    if (managedIds.length > 0) {
      const rows = sqliteAllInChunks<string, {
        folder_id: string;
        asset_id: string;
        revision_id: string;
      }>({
        connection: openLibrary.connection,
        values: managedIds,
        buildSql: (placeholders) =>
          `SELECT a.managed_folder_id AS folder_id,
                  a.asset_id,
                  a.current_revision_id AS revision_id
             FROM assets a
             JOIN asset_sequence_frames frame
               ON frame.asset_id = a.asset_id
              AND frame.position = 0
            WHERE a.managed_folder_id IN (${placeholders})
              AND a.deleted_at IS NULL
              AND a.current_revision_id IS NOT NULL
            ORDER BY a.relative_file_path`,
      });
      for (const row of rows) {
        if (!previews.has(row.folder_id)) {
          previews.set(row.folder_id, {
            assetId: row.asset_id,
            revisionId: row.revision_id,
          });
        }
      }
    }
    const linkedIds = [...new Set(
      pending
        .filter((entry) => entry.locationKind === 'linked' && entry.linkedFolderId)
        .map((entry) => entry.linkedFolderId!),
    )];
    if (linkedIds.length > 0) {
      const rows = sqliteAllInChunks<string, {
        linked_folder_id: string;
        relative_file_path: string;
        asset_id: string;
        revision_id: string;
      }>({
        connection: openLibrary.connection,
        values: linkedIds,
        buildSql: (placeholders) =>
          `SELECT a.linked_folder_id,
                  a.relative_file_path,
                  a.asset_id,
                  a.current_revision_id AS revision_id
             FROM assets a
             JOIN asset_sequence_frames frame
               ON frame.asset_id = a.asset_id
              AND frame.position = 0
            WHERE a.linked_folder_id IN (${placeholders})
              AND a.deleted_at IS NULL
              AND a.current_revision_id IS NOT NULL
            ORDER BY a.relative_file_path`,
      });
      for (const entry of pending) {
        if (entry.locationKind !== 'linked' || !entry.linkedFolderId) continue;
        const prefix = entry.relativePath === '' ? '' : `${entry.relativePath}/`;
        const match = rows.find((row) => {
          if (row.linked_folder_id !== entry.linkedFolderId) return false;
          const parent = row.relative_file_path.includes('/')
            ? row.relative_file_path.slice(0, row.relative_file_path.lastIndexOf('/'))
            : '';
          return parent === entry.relativePath
            || (prefix !== '' && row.relative_file_path.startsWith(prefix) && parent === entry.relativePath);
        });
        if (match) {
          previews.set(entry.folderId, {
            assetId: match.asset_id,
            revisionId: match.revision_id,
          });
        }
      }
    }
    if (previews.size === 0) return this.withCustomFolderCovers(openLibrary, entries);
    return this.withCustomFolderCovers(openLibrary, entries.map((entry) => {
      const preview = previews.get(entry.folderId);
      if (!preview || entry.coverArtifactIds.length > 0) return entry;
      return { ...entry, coverSourcePreviews: [preview] };
    }));
  },

  folderCoverArtifactMap(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    folderIds: string[],
    showIgnored = false,
  ): Map<string, string[]> {
    const covers = new Map<string, string[]>();
    if (folderIds.length === 0) return covers;
    // Serpent-verg review fix: libraries predating revision_artifacts.status
    // (v9) or linked_ignored_assets have no covers to map.
    if (
      !columnsFor(openLibrary.connection, 'revision_artifacts').has('status') ||
      !hasTable(openLibrary.connection, 'linked_ignored_assets')
    ) {
      return covers;
    }
    const rows = withSqliteInPredicate(
      openLibrary.connection,
      'a.managed_folder_id',
      folderIds,
      (sql, params) =>
        openLibrary.connection
          .prepare(
            `SELECT a.managed_folder_id AS folder_id, ra.artifact_id AS artifact_id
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
              WHERE ${sql}
                AND a.deleted_at IS NULL
                AND NOT EXISTS (
                  SELECT 1 FROM linked_ignored_assets ignored WHERE ignored.asset_id = a.asset_id
                )
                AND ${this.explicitIgnoreSql(openLibrary.connection, 'a', showIgnored)}
              ORDER BY a.managed_folder_id, a.relative_file_path`,
          )
          .all(...params) as Array<{ folder_id: string; artifact_id: string }>,
    );

    for (const row of rows) {
      const existing = covers.get(row.folder_id) ?? [];
      if (existing.length >= 3) continue;
      existing.push(row.artifact_id);
      covers.set(row.folder_id, existing);
    }

    // Serpent-9021d1: For pure folders (folders with directAssetCount === 0),
    // pick up to 4 covers from their child folders in round-robin order so
    // the folder card displays a 2x2 collage preview of its subfolder contents.
    const missingFolderIds = folderIds.filter((id) => (covers.get(id)?.length ?? 0) === 0);
    if (missingFolderIds.length > 0) {
      this.populateChildFolderCovers(openLibrary, missingFolderIds, covers, showIgnored);
    }

    return covers;
  },

  /**
   * Serpent-9021d1: For pure folders (folders with directAssetCount === 0),
   * pick up to 4 covers from their child folders in round-robin order so
   * the folder card displays a 2x2 collage preview of its subfolder contents.
   */
    populateChildFolderCovers(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    parentFolderIds: string[],
    covers: Map<string, string[]>,
    showIgnored = false,
  ): void {
    if (parentFolderIds.length === 0) return;

    const allFolders = (
      openLibrary.connection
        .prepare('SELECT folder_id, parent_folder_id, relative_path, name FROM managed_folders')
        .all() as ManagedFolderRow[]
    ).filter(
      (folder) => showIgnored || !this.explicitFolderIgnored(openLibrary, 'managed', null, folder.relative_path),
    );

    const parentToChildren = new Map<string, ManagedFolderRow[]>();
    for (const folder of allFolders) {
      if (folder.parent_folder_id) {
        const list = parentToChildren.get(folder.parent_folder_id) ?? [];
        list.push(folder);
        parentToChildren.set(folder.parent_folder_id, list);
      }
    }
    for (const list of parentToChildren.values()) {
      list.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    }

    const folderToDirectChild = new Map<string, { parentFolderId: string; childIndex: number }>();
    const allDescendantFolderIds: string[] = [];

    for (const parentId of parentFolderIds) {
      const directChildren = parentToChildren.get(parentId) ?? [];
      for (let i = 0; i < directChildren.length; i++) {
        const child = directChildren[i]!;
        const queue = [child.folder_id];
        while (queue.length > 0) {
          const currId = queue.shift()!;
          if (!folderToDirectChild.has(currId)) {
            folderToDirectChild.set(currId, { parentFolderId: parentId, childIndex: i });
            allDescendantFolderIds.push(currId);
          }
          const subChildren = parentToChildren.get(currId);
          if (subChildren) {
            for (const sub of subChildren) {
              queue.push(sub.folder_id);
            }
          }
        }
      }
    }

    if (allDescendantFolderIds.length === 0) return;

    const rows = withSqliteInPredicate(
      openLibrary.connection,
      'a.managed_folder_id',
      allDescendantFolderIds,
      (sql, params) =>
        openLibrary.connection
          .prepare(
            `SELECT a.managed_folder_id AS folder_id, ra.artifact_id AS artifact_id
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
              WHERE ${sql}
                AND a.deleted_at IS NULL
                AND NOT EXISTS (
                  SELECT 1 FROM linked_ignored_assets ignored WHERE ignored.asset_id = a.asset_id
                )
                AND ${this.explicitIgnoreSql(openLibrary.connection, 'a', showIgnored)}
              ORDER BY a.managed_folder_id, a.relative_file_path`,
          )
          .all(...params) as Array<{ folder_id: string; artifact_id: string }>,
    );

    const artifactsByParentAndChild = new Map<string, Map<number, string[]>>();
    for (const row of rows) {
      const match = folderToDirectChild.get(row.folder_id);
      if (!match) continue;
      let childMap = artifactsByParentAndChild.get(match.parentFolderId);
      if (!childMap) {
        childMap = new Map();
        artifactsByParentAndChild.set(match.parentFolderId, childMap);
      }
      const list = childMap.get(match.childIndex) ?? [];
      list.push(row.artifact_id);
      childMap.set(match.childIndex, list);
    }

    for (const parentId of parentFolderIds) {
      const directChildren = parentToChildren.get(parentId) ?? [];
      if (directChildren.length === 0) continue;
      const childMap = artifactsByParentAndChild.get(parentId);
      if (!childMap) continue;

      const picked: string[] = [];
      let round = 0;
      while (picked.length < 4) {
        let addedInRound = false;
        for (let c = 0; c < directChildren.length && picked.length < 4; c++) {
          const list = childMap.get(c);
          if (list && round < list.length) {
            picked.push(list[round]!);
            addedInRound = true;
          }
        }
        if (!addedInRound) break;
        round++;
      }
      if (picked.length > 0) {
        covers.set(parentId, picked);
      }
    }
  },

  /**
   * Serpent-d0nv: cover scheduling candidates — the top-4 direct assets per
   * folder by path, with NO ready-thumbnail requirement. The cover thumbnail
   * scene (priority 400) schedules these asset ids so folders without covers
   * generate their cover before the p50 path-alphabetical backfill; assets
   * that already have a ready artifact are a no-op in enqueueThumbnailJobs.
   */
    folderCoverCandidateAssetMap(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    folderIds: string[],
    showIgnored = false,
  ): Map<string, string[]> {
    const candidates = new Map<string, string[]>();
    if (folderIds.length === 0) return candidates;
    if (!hasTable(openLibrary.connection, 'linked_ignored_assets')) {
      return candidates;
    }
    const rows = withSqliteInPredicate(
      openLibrary.connection,
      'a.managed_folder_id',
      folderIds,
      (sql, params) =>
        openLibrary.connection
          .prepare(
            `SELECT a.managed_folder_id AS folder_id, a.asset_id AS asset_id
               FROM assets a
              WHERE ${sql}
                AND a.deleted_at IS NULL
                AND NOT EXISTS (
                  SELECT 1 FROM linked_ignored_assets ignored WHERE ignored.asset_id = a.asset_id
                )
                AND ${this.explicitIgnoreSql(openLibrary.connection, 'a', showIgnored)}
              ORDER BY a.managed_folder_id, a.relative_file_path`,
          )
          .all(...params) as Array<{ folder_id: string; asset_id: string }>,
    );

    for (const row of rows) {
      const existing = candidates.get(row.folder_id) ?? [];
      if (existing.length >= 3) continue;
      existing.push(row.asset_id);
      candidates.set(row.folder_id, existing);
    }

    // Serpent-9021d1: Candidate assets for pure folders' child folder covers
    // so thumbnail generation at `cover` scene schedules them proactively.
    const missingFolderIds = folderIds.filter((id) => (candidates.get(id)?.length ?? 0) === 0);
    if (missingFolderIds.length > 0) {
      this.populateChildFolderCandidateAssets(openLibrary, missingFolderIds, candidates, showIgnored);
    }

    return candidates;
  },

  /**
   * Serpent-9021d1: For pure folders (folders with directAssetCount === 0),
   * pick up to 4 candidate asset ids from their child folders in round-robin
   * order so the cover thumbnail scene schedules them proactively.
   */
    populateChildFolderCandidateAssets(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    parentFolderIds: string[],
    candidates: Map<string, string[]>,
    showIgnored = false,
  ): void {
    if (parentFolderIds.length === 0) return;

    const allFolders = (
      openLibrary.connection
        .prepare('SELECT folder_id, parent_folder_id, relative_path, name FROM managed_folders')
        .all() as ManagedFolderRow[]
    ).filter(
      (folder) => showIgnored || !this.explicitFolderIgnored(openLibrary, 'managed', null, folder.relative_path),
    );

    const parentToChildren = new Map<string, ManagedFolderRow[]>();
    for (const folder of allFolders) {
      if (folder.parent_folder_id) {
        const list = parentToChildren.get(folder.parent_folder_id) ?? [];
        list.push(folder);
        parentToChildren.set(folder.parent_folder_id, list);
      }
    }
    for (const list of parentToChildren.values()) {
      list.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    }

    const folderToDirectChild = new Map<string, { parentFolderId: string; childIndex: number }>();
    const allDescendantFolderIds: string[] = [];

    for (const parentId of parentFolderIds) {
      const directChildren = parentToChildren.get(parentId) ?? [];
      for (let i = 0; i < directChildren.length; i++) {
        const child = directChildren[i]!;
        const queue = [child.folder_id];
        while (queue.length > 0) {
          const currId = queue.shift()!;
          if (!folderToDirectChild.has(currId)) {
            folderToDirectChild.set(currId, { parentFolderId: parentId, childIndex: i });
            allDescendantFolderIds.push(currId);
          }
          const subChildren = parentToChildren.get(currId);
          if (subChildren) {
            for (const sub of subChildren) {
              queue.push(sub.folder_id);
            }
          }
        }
      }
    }

    if (allDescendantFolderIds.length === 0) return;

    const rows = withSqliteInPredicate(
      openLibrary.connection,
      'a.managed_folder_id',
      allDescendantFolderIds,
      (sql, params) =>
        openLibrary.connection
          .prepare(
            `SELECT a.managed_folder_id AS folder_id, a.asset_id AS asset_id
               FROM assets a
              WHERE ${sql}
                AND a.deleted_at IS NULL
                AND NOT EXISTS (
                  SELECT 1 FROM linked_ignored_assets ignored WHERE ignored.asset_id = a.asset_id
                )
                AND ${this.explicitIgnoreSql(openLibrary.connection, 'a', showIgnored)}
              ORDER BY a.managed_folder_id, a.relative_file_path`,
          )
          .all(...params) as Array<{ folder_id: string; asset_id: string }>,
    );

    const assetsByParentAndChild = new Map<string, Map<number, string[]>>();
    for (const row of rows) {
      const match = folderToDirectChild.get(row.folder_id);
      if (!match) continue;
      let childMap = assetsByParentAndChild.get(match.parentFolderId);
      if (!childMap) {
        childMap = new Map();
        assetsByParentAndChild.set(match.parentFolderId, childMap);
      }
      const list = childMap.get(match.childIndex) ?? [];
      list.push(row.asset_id);
      childMap.set(match.childIndex, list);
    }

    for (const parentId of parentFolderIds) {
      const directChildren = parentToChildren.get(parentId) ?? [];
      if (directChildren.length === 0) continue;
      const childMap = assetsByParentAndChild.get(parentId);
      if (!childMap) continue;

      const picked: string[] = [];
      let round = 0;
      while (picked.length < 4) {
        let addedInRound = false;
        for (let c = 0; c < directChildren.length && picked.length < 4; c++) {
          const list = childMap.get(c);
          if (list && round < list.length) {
            picked.push(list[round]!);
            addedInRound = true;
          }
        }
        if (!addedInRound) break;
        round++;
      }
      if (picked.length > 0) {
        candidates.set(parentId, picked);
      }
    }
  },

  summarizeManagedFolderRow(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    row: ManagedFolderRow,
    counts?: {
      directAssetCounts: Map<string, number>;
      childFolderCounts: Map<string, number>;
    },
  ): ManagedFolderSummary {
    const resolved = counts ?? this.managedFolderCountMaps(openLibrary, [row.folder_id]);
    return {
      folderId: row.folder_id,
      parentFolderId: row.parent_folder_id,
      name: row.name,
      relativePath: row.relative_path,
      directAssetCount: resolved.directAssetCounts.get(row.folder_id) ?? 0,
      childFolderCount: resolved.childFolderCounts.get(row.folder_id) ?? 0,
      createdAt: row.created_at,
      appearance: sanitizeEntityAppearance({
        glyphKind: row.appearance_glyph_kind,
        glyphValue: row.appearance_glyph_value,
        colorId: row.appearance_color_id,
      }),
    };
  },

  /**
   * Serpent-toh: single-row returns (rename no-op / normal) must show the
   * displayed recursive directAssetCount, matching listManagedFolders —
   * otherwise the badge flickers from direct-only to recursive on refresh.
   */
    summarizeManagedFolderRowRecursive(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    row: ManagedFolderRow,
  ): ManagedFolderSummary {
    const summary = this.summarizeManagedFolderRow(openLibrary, row);
    const recursive = this.managedFolderRecursiveAssetCounts(openLibrary, [
      row,
    ]);
    return {
      ...summary,
      directAssetCount:
        recursive.get(row.folder_id) ?? summary.directAssetCount,
    };
  },

  /**
   * Linked subfolders are virtual rows.  Asset-derived prefixes cover normal
   * populated folders, but an empty directory created from Serpent must also
   * remain visible after refresh/reopen, so include real directories from the
   * linked root as well.  Symlinks and ignored directories are never followed.
   */
    indexedLinkedDirectoryPrefixes(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    linkedFolderId: string,
    rules: LinkedFolderRule[],
    includeGitignoreHidden = false,
    parent?: string,
  ): string[] {
    const folderIgnored = this.linkedFolderIgnored(openLibrary, linkedFolderId);
    const index = this.linkedDirectoryIndex(openLibrary);
    const paths = parent === undefined ? index.paths(linkedFolderId) : index.children(linkedFolderId, parent);
    return paths.filter((relativePath) =>
      !this.linkedPathIsIgnored(`${relativePath}/__serpent_probe__`, rules)
      && (includeGitignoreHidden || !folderIgnored(relativePath)),
    );
  },

  async listLinkedFoldersAsync(this: LibraryServiceHost, libraryId: string): Promise<LinkedFolderSummary[]> {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const paths = await this.prepareLinkedAssetPaths(openLibrary, false,
      this.navigationReadCheckpoint(libraryId, openLibrary));
    return this.listLinkedFolders(libraryId, paths);
  },

  listLinkedFolders(this: LibraryServiceHost, libraryId: string, preparedPaths?: ReadonlyMap<string, string[]>): LinkedFolderSummary[] {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const rows = openLibrary.connection
      .prepare(
        `SELECT folder_id, display_name, status, absolute_root_path, parent_folder_id,
                created_at, appearance_glyph_kind, appearance_glyph_value, appearance_color_id
           FROM linked_folders WHERE library_id = ? ORDER BY display_name`,
      )
      .all(libraryId) as Array<{
        folder_id: string;
        display_name: string;
        status: 'available' | 'offline';
        absolute_root_path: string;
        parent_folder_id: string | null;
        created_at: string;
        appearance_glyph_kind?: string | null;
        appearance_glyph_value?: string | null;
        appearance_color_id?: string | null;
      }>;
    return rows
      .filter((row) => !this.explicitFolderIgnored(openLibrary, 'linked', row.folder_id, ''))
      .flatMap((row) => {
        const paths = preparedPaths?.get(row.folder_id)
          ?? this.listLinkedAssetRelativePaths(openLibrary, row.folder_id, false);
        const assetCounts = this.countLinkedAssets(paths);
        const assetPrefixes = [...assetCounts.keys()].filter((prefix) => prefix !== '');
        const diskPrefixes = this.indexedLinkedDirectoryPrefixes(
            openLibrary,
            row.folder_id,
            this.getLinkedFolderRules({ libraryId, folderId: row.folder_id }),
          );
        const prefixes = [...new Set([...assetPrefixes, ...diskPrefixes])].sort();
        const folderIgnored = this.linkedFolderIgnored(openLibrary, row.folder_id);
        const root: LinkedFolderSummary = {
          folderId: row.folder_id,
          displayName: row.display_name,
          status: row.status,
          assetCount: paths.length,
          absoluteRootPath: row.absolute_root_path,
          linkedFolderId: row.folder_id,
          relativePath: '',
          // Serpent-316493: a linked root may hang under a managed folder.
          parentFolderId: row.parent_folder_id ?? null,
          createdAt: row.created_at,
          appearance: sanitizeEntityAppearance({
            glyphKind: row.appearance_glyph_kind,
            glyphValue: row.appearance_glyph_value,
            colorId: row.appearance_color_id,
          }),
        };
        const children = prefixes
          .filter((prefix) => !folderIgnored(prefix))
          .map((relativePath) => {
            const parentPath = parentLinkedRelativePath(relativePath);
            return {
              folderId: encodeLinkedVirtualFolderId(row.folder_id, relativePath),
              displayName: linkedDirectoryName(relativePath),
              status: row.status,
              assetCount: assetCounts.get(relativePath)?.recursive ?? 0,
              absoluteRootPath: row.absolute_root_path,
              linkedFolderId: row.folder_id,
              relativePath,
              parentFolderId:
                parentPath === null || parentPath === ''
                  ? row.folder_id
                  : encodeLinkedVirtualFolderId(row.folder_id, parentPath),
            };
          });
        return [root, ...children];
      });
  },

  getLinkedFolderRules(this: LibraryServiceHost, input: { libraryId: string; folderId: string }): LinkedFolderRule[] {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const folder = openLibrary.connection
      .prepare('SELECT folder_id FROM linked_folders WHERE folder_id = ? AND library_id = ?')
      .get(input.folderId, input.libraryId);
    if (!folder) throw new LibraryServiceError('FOLDER_NOT_FOUND');
    return (openLibrary.connection.prepare(
      `SELECT rule_id, action, target, pattern, enabled
         FROM linked_folder_rules WHERE folder_id = ? ORDER BY position`,
    ).all(input.folderId) as Array<{
      rule_id: string; action: 'include' | 'exclude'; target: LinkedFolderRule['target']; pattern: string; enabled: number;
    }>).map((row) => ({
      ruleId: row.rule_id,
      action: row.action,
      target: row.target,
      pattern: row.pattern,
      enabled: row.enabled === 1,
    }));
  },

  setLinkedFolderRules(this: LibraryServiceHost, input: {
    libraryId: string;
    folderId: string;
    rules: LinkedFolderRule[];
  }): { rules: LinkedFolderRule[]; hiddenCount: number; restoredCount: number } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const folder = openLibrary.connection.prepare(
      'SELECT folder_id FROM linked_folders WHERE folder_id = ? AND library_id = ?',
    ).get(input.folderId, input.libraryId);
    if (!folder) throw new LibraryServiceError('FOLDER_NOT_FOUND');
    if (input.rules.length > 200 || new Set(input.rules.map((rule) => rule.ruleId)).size !== input.rules.length) {
      throw new LibraryServiceError('INVALID_SELECTION');
    }
    const rules = input.rules.map((rule) => this.normalizeLinkedFolderRule(rule));
    let hiddenCount = 0;
    let restoredCount = 0;
    const now = new Date().toISOString();
    openLibrary.connection.transaction(() => {
      openLibrary.connection.prepare('DELETE FROM linked_folder_rules WHERE folder_id = ?').run(input.folderId);
      const insertRule = openLibrary.connection.prepare(
        `INSERT INTO linked_folder_rules(rule_id, folder_id, position, action, target, pattern, enabled)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      rules.forEach((rule, position) => insertRule.run(
        rule.ruleId, input.folderId, position, rule.action, rule.target, rule.pattern, rule.enabled ? 1 : 0,
      ));
      const assets = openLibrary.connection.prepare(
        `SELECT a.asset_id, a.relative_file_path,
                EXISTS(SELECT 1 FROM linked_ignored_assets ignored WHERE ignored.asset_id = a.asset_id) AS ignored
           FROM assets a WHERE a.linked_folder_id = ?`,
      ).all(input.folderId) as Array<{ asset_id: string; relative_file_path: string; ignored: number }>;
      for (const asset of assets) {
        const ignored = this.linkedPathIsIgnored(asset.relative_file_path, rules)
          || this.isExplicitlyIgnored(
            openLibrary,
            'linked',
            input.folderId,
            asset.relative_file_path,
            'asset',
          );
        if (ignored && asset.ignored === 0) {
          openLibrary.connection.prepare(
            'INSERT OR REPLACE INTO linked_ignored_assets(asset_id, ignored_at) VALUES (?, ?)',
          ).run(asset.asset_id, now);
          hiddenCount += 1;
        } else if (!ignored && asset.ignored === 1) {
          openLibrary.connection.prepare('DELETE FROM linked_ignored_assets WHERE asset_id = ?').run(asset.asset_id);
          restoredCount += 1;
        }
      }
    })();
    this.refreshManagedAssets(input.libraryId);
    return { rules: this.getLinkedFolderRules(input), hiddenCount, restoredCount };
  },

  copyAssetsToLinkedFolder(this: LibraryServiceHost, input: {
    libraryId: string;
    folderId: string;
    relativePath?: string;
    assetIds: string[];
    conflictStrategy: 'keep-both' | 'replace' | 'skip';
  }, onProcessed?: () => void): {
    copiedCount: number;
    skippedCount: number;
    assets: AssetSummary[];
    /** 本次实际复制成功的源资产 id（skip 冲突时不包含被跳过的），供 moveAssets 移动后清理源。 */
    copiedSourceAssetIds: string[];
  } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertAssetsNotExplicitlyIgnored(openLibrary, input.assetIds);
    const folder = openLibrary.connection.prepare(
      `SELECT absolute_root_path, status FROM linked_folders
        WHERE folder_id = ? AND library_id = ?`,
    ).get(input.folderId, input.libraryId) as { absolute_root_path: string; status: string } | undefined;
    if (!folder) throw new LibraryServiceError('FOLDER_NOT_FOUND');
    if (folder.status !== 'available' || !realDirectoryExists(folder.absolute_root_path)) {
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { reason: 'SOURCE_NOT_FOUND' });
    }
    const target = this.resolveLinkedDirectoryMutationTarget(
      openLibrary,
      input.folderId,
      input.relativePath ?? '',
    );
    const rows = sqliteAllInChunks<string, {
      asset_id: string;
      location_kind: 'managed' | 'linked';
      linked_folder_id: string | null;
      relative_file_path: string;
    }>({
      connection: openLibrary.connection,
      values: input.assetIds,
      buildSql: (placeholders) =>
        `SELECT a.asset_id, a.location_kind, a.linked_folder_id, a.relative_file_path
           FROM assets a
          WHERE a.asset_id IN (${placeholders})
            AND a.deleted_at IS NULL AND a.availability = 'available'`,
    });
    if (rows.length !== input.assetIds.length) throw new LibraryServiceError('ASSET_NOT_FOUND');
    let requiredBytes = 0n;
    for (const row of rows) {
      const sourcePath = row.location_kind === 'managed'
        ? this.folderPath(openLibrary, row.relative_file_path)
        : this.linkedAssetPath(
          openLibrary,
          row.linked_folder_id,
          row.relative_file_path,
        );
      let sourceStat: BigIntStats;
      try {
        sourceStat = lstatSync(sourcePath, { bigint: true });
      } catch (error) {
        throw serviceError(error, 'ASSET_NOT_FOUND');
      }
      if (!sourceStat.isFile() || sourceStat.isSymbolicLink()) {
        throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
          reason: 'UNSUPPORTED_FILE_ENTRY',
        });
      }
      requiredBytes += sourceStat.size;
    }
    try {
      const availableBytes = this.options.linkedDestinationAvailableBytesForTests
        ? this.options.linkedDestinationAvailableBytesForTests(target.absolutePath)
        : (() => {
          const available = statfsSync(target.absolutePath);
          return BigInt(available.bavail) * BigInt(available.bsize);
        })();
      if (availableBytes < requiredBytes) {
        throw new LibraryServiceError('DISK_FULL');
      }
    } catch (error) {
      if (error instanceof LibraryServiceError) throw error;
      throw serviceError(error, 'LIBRARY_IO_ERROR');
    }
    const copiedPaths: string[] = [];
    const copiedSourceAssetIds: string[] = [];
    const backups: Array<{ destination: string; backup: string }> = [];
    const operationId = randomUUID();
    const operationPath = path.join(this.assertSafeOperationsRoot(openLibrary.summary.libraryPath), operationId);
    const backupPath = path.join(operationPath, 'backup');
    let skippedCount = 0;
    try {
      mkdirSync(backupPath, { recursive: true });
      const occupied = new Set<string>();
      for (const [index, row] of rows.entries()) {
        const sourcePath = row.location_kind === 'managed'
          ? this.folderPath(openLibrary, row.relative_file_path)
          : this.linkedAssetPath(
            openLibrary,
            row.linked_folder_id,
            row.relative_file_path,
          );
        const sourceEntry = lstatSync(sourcePath);
        if (!sourceEntry.isFile() || sourceEntry.isSymbolicLink()) {
          throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { reason: 'UNSUPPORTED_FILE_ENTRY' });
        }
        const originalName = path.posix.basename(row.relative_file_path);
        let relativeDestination = target.relativePath === ''
          ? normalizeRelativeAssetPath(originalName)
          : normalizeRelativeAssetPath(path.posix.join(target.relativePath, originalName));
        let destination = path.join(folder.absolute_root_path, ...relativeDestination.split('/'));
        const destinationExists = (): boolean => occupied.has(portablePathIdentity(relativeDestination)) || existsSync(destination);
        if (destinationExists()) {
          if (input.conflictStrategy === 'skip') {
            skippedCount += 1;
            onProcessed?.();
            continue;
          }
          if (input.conflictStrategy === 'keep-both') {
            let found = false;
            for (let suffix = 2; suffix < 10_000 && !found; suffix += 1) {
              for (const candidate of copyNameCandidates(originalName, suffix)) {
                relativeDestination = target.relativePath === ''
                  ? normalizeRelativeAssetPath(candidate)
                  : normalizeRelativeAssetPath(path.posix.join(target.relativePath, candidate));
                destination = path.join(folder.absolute_root_path, ...relativeDestination.split('/'));
                if (!destinationExists()) { found = true; break; }
              }
            }
            if (!found) throw new LibraryServiceError('IMPORT_APPLY_FAILED', { reason: 'NAME_NOT_SUPPORTED' });
          } else {
            const destinationEntry = lstatSync(destination);
            if (!destinationEntry.isFile() || destinationEntry.isSymbolicLink()) {
              throw new LibraryServiceError('IMPORT_APPLY_FAILED', { reason: 'UNSUPPORTED_FILE_ENTRY' });
            }
            const backup = path.join(backupPath, String(index));
            renameSync(destination, backup);
            backups.push({ destination, backup });
          }
        }
        copyFileSync(sourcePath, destination, constants.COPYFILE_EXCL);
        copiedPaths.push(relativeDestination);
        copiedSourceAssetIds.push(row.asset_id);
        onProcessed?.();
        occupied.add(portablePathIdentity(relativeDestination));
      }
      rmSync(operationPath, { recursive: true, force: true });
    } catch (error) {
      for (const relativePath of copiedPaths.reverse()) {
        rmSync(path.join(folder.absolute_root_path, ...relativePath.split('/')), { force: true });
      }
      for (const backup of backups.reverse()) {
        if (existsSync(backup.backup)) renameSync(backup.backup, backup.destination);
      }
      rmSync(operationPath, { recursive: true, force: true });
      this.diagnose('linked-folder.copy-assets', error, {
        libraryId: input.libraryId, linkedFolderId: input.folderId, requestedCount: input.assetIds.length,
      });
      throw serviceError(error, 'IMPORT_APPLY_FAILED');
    }
    // 只注册本次复制的文件，避免 refreshManagedAssets 全量枚举导致的复制缓慢。
    this.registerWrittenLinkedAssets(
      openLibrary,
      input.folderId,
      folder.absolute_root_path,
      copiedPaths,
    );
    const copiedIdentities = new Set(copiedPaths.map(portablePathIdentity));
    const assets = this.listAssets({ libraryId: input.libraryId, folderId: input.folderId, recursive: true })
      .filter((asset) => copiedIdentities.has(portablePathIdentity(asset.relativeFilePath)));
    return {
      copiedCount: copiedPaths.length,
      skippedCount,
      assets,
      copiedSourceAssetIds,
    };
  },

  /**
   * Copy assets that live in an external linked folder into the managed
   * library. Linked sources are intentionally copied (never removed from the
   * user's external directory); this is the symmetric counterpart to
   * copyAssetsToLinkedFolder and lets linked assets participate in ordinary
   * folder drag-and-drop.
   */
    copyLinkedAssetsToManagedFolder(this: LibraryServiceHost, input: {
    libraryId: string;
    assetIds: string[];
    targetFolderId: string | null;
  }): { copiedCount: number; skippedCount: number; assets: AssetSummary[] } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    this.assertAssetsNotExplicitlyIgnored(openLibrary, input.assetIds);
    if (input.assetIds.length === 0 || new Set(input.assetIds).size !== input.assetIds.length) {
      throw new LibraryServiceError('INVALID_SELECTION');
    }
    const rows = sqliteAllInChunks<string, {
      asset_id: string;
      linked_folder_id: string | null;
      relative_file_path: string;
      availability: 'available' | 'missing';
    }>({
      connection: openLibrary.connection,
      values: input.assetIds,
      buildSql: (placeholders) =>
        `SELECT asset_id, linked_folder_id, relative_file_path, availability
           FROM assets
          WHERE asset_id IN (${placeholders})
            AND location_kind = 'linked' AND deleted_at IS NULL`,
    });
    if (rows.length !== input.assetIds.length) {
      throw new LibraryServiceError('ASSET_NOT_FOUND');
    }
    const sourcePaths = rows.map((row) => {
      if (row.availability !== 'available') {
        throw new LibraryServiceError('ASSET_NOT_FOUND', { reason: 'SOURCE_NOT_FOUND' });
      }
      const sourcePath = this.linkedAssetPath(
        openLibrary,
        row.linked_folder_id,
        row.relative_file_path,
      );
      if (!realFileExists(sourcePath)) {
        throw new LibraryServiceError('ASSET_NOT_FOUND', { reason: 'SOURCE_NOT_FOUND' });
      }
      return sourcePath;
    });
    // A linked asset is already indexed in this library. This operation is an
    // explicit copy, so the source's content hash must not be treated as a
    // library duplicate and silently skipped.
    const prepared = this.prepareImport({
      libraryId: input.libraryId,
      targetFolderId: input.targetFolderId ?? undefined,
      sourceKind: 'files',
      sourcePaths,
      skipLibraryDuplicateScan: true,
    });
    const completion = this.finishImportWithoutUserDecision(prepared, {
      suspectedDuplicate: 'skip',
      nameConflict: 'keep-both',
    });
    return {
      copiedCount: completion.importedCount + completion.replacedCount,
      skippedCount: completion.skippedCount,
      assets: completion.assets,
    };
  },

  convertLinkedFolderToManaged(this: LibraryServiceHost, input: {
    libraryId: string;
    folderId: string;
    targetFolderId?: string;
  }): { managedFolderId: string; convertedCount: number; assets: AssetSummary[] } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const linked = openLibrary.connection.prepare(
      `SELECT display_name, absolute_root_path, status FROM linked_folders
        WHERE folder_id = ? AND library_id = ?`,
    ).get(input.folderId, input.libraryId) as {
      display_name: string; absolute_root_path: string; status: 'available' | 'offline';
    } | undefined;
    if (!linked) throw new LibraryServiceError('FOLDER_NOT_FOUND');
    if (linked.status !== 'available' || !realDirectoryExists(linked.absolute_root_path)) {
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { reason: 'SOURCE_NOT_FOUND' });
    }
    const parent = input.targetFolderId
      ? openLibrary.connection.prepare(
          'SELECT folder_id, relative_path FROM managed_folders WHERE folder_id = ?',
        ).get(input.targetFolderId) as { folder_id: string; relative_path: string } | undefined
      : undefined;
    if (input.targetFolderId && !parent) throw new LibraryServiceError('FOLDER_NOT_FOUND');

    let folderName = normalizeFolderName(linked.display_name);
    let targetPrefix = parent ? path.posix.join(parent.relative_path, folderName) : folderName;
    for (let suffix = 2; this.portableDiskDestination(openLibrary, targetPrefix) || openLibrary.connection.prepare(
      'SELECT 1 FROM managed_folders WHERE path_identity = ?',
    ).get(portablePathIdentity(targetPrefix)); suffix += 1) {
      folderName = normalizeFolderName(copyNameCandidates(linked.display_name, suffix)[0]!);
      targetPrefix = parent ? path.posix.join(parent.relative_path, folderName) : folderName;
      if (suffix > 9_999) throw new LibraryServiceError('FOLDER_ALREADY_EXISTS');
    }

    const rules = this.getLinkedFolderRules({ libraryId: input.libraryId, folderId: input.folderId });
      const entries = this.enumerateLinkedSources(
        linked.absolute_root_path,
        input.folderId,
        rules,
        (relativePath, pathKind) => this.isExplicitlyIgnored(
          openLibrary,
          'linked',
          input.folderId,
          relativePath,
          pathKind,
        ),
      );
    const linkedAssets = openLibrary.connection.prepare(
      `SELECT a.asset_id, a.relative_file_path,
              EXISTS(SELECT 1 FROM linked_ignored_assets ignored WHERE ignored.asset_id = a.asset_id) AS ignored
         FROM assets a WHERE a.linked_folder_id = ?`,
    ).all(input.folderId) as Array<{ asset_id: string; relative_file_path: string; ignored: number }>;
    const operationId = randomUUID();
    const operationsRoot = this.assertSafeOperationsRoot(openLibrary.summary.libraryPath);
    const operationPath = path.join(operationsRoot, operationId);
    const stagePath = path.join(operationPath, 'stage');
    const directorySet = new Set<string>([targetPrefix]);
    for (const entry of entries) {
      let cursor = path.posix.dirname(path.posix.join(targetPrefix, entry.relativePath));
      while (cursor !== '.' && cursor !== path.posix.dirname(cursor)) {
        directorySet.add(cursor);
        if (cursor === targetPrefix) break;
        cursor = path.posix.dirname(cursor);
      }
    }
    const directories = [...directorySet].sort((a, b) => a.split('/').length - b.split('/').length);
    const manifest: OperationManifest = {
      version: 1,
      phase: 'prepared',
      directories: directories.map((relativePath) => ({ relativePath, existed: false })),
      files: entries.map((entry, index) => ({
        stageName: String(index), backupName: String(index), hadDestination: false,
        destinationRelativePath: path.posix.join(targetPrefix, entry.relativePath),
      })),
    };
    const now = new Date().toISOString();
    try {
      openLibrary.connection.prepare(
        `INSERT INTO file_operations(operation_id, kind, status, manifest_json, error_code, created_at, updated_at)
         VALUES (?, 'import', 'preparing', ?, NULL, ?, ?)`,
      ).run(operationId, JSON.stringify(manifest), now, now);
      mkdirSync(stagePath, { recursive: true });
      entries.forEach((entry, index) => {
        const sourcePath = this.linkedAssetPath(openLibrary, input.folderId, entry.relativePath);
        copyFileSync(sourcePath, path.join(stagePath, String(index)), constants.COPYFILE_EXCL);
      });
      openLibrary.connection.prepare(
        "UPDATE file_operations SET status = 'applying', updated_at = ? WHERE operation_id = ?",
      ).run(new Date().toISOString(), operationId);
      for (const directory of directories) mkdirSync(this.folderPath(openLibrary, directory));
      entries.forEach((entry, index) => {
        renameSync(
          path.join(stagePath, String(index)),
          this.folderPath(openLibrary, path.posix.join(targetPrefix, entry.relativePath)),
        );
      });
      this.failAt('crash-linked-convert-after-filesystem');
      const managedFolderId = randomUUID();
      const convertedAt = new Date().toISOString();
      openLibrary.connection.transaction(() => {
        openLibrary.connection.prepare(
          `INSERT INTO managed_folders(folder_id, parent_folder_id, name, relative_path, path_identity, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        ).run(
          managedFolderId, parent?.folder_id ?? null, folderName, targetPrefix,
          portablePathIdentity(targetPrefix), convertedAt,
        );
        const updateAsset = openLibrary.connection.prepare(
          `UPDATE assets SET location_kind = 'managed', managed_folder_id = ?, linked_folder_id = NULL,
                  relative_file_path = ?, path_identity = ?, availability = ?, updated_at = ?
            WHERE asset_id = ?`,
        );
        for (const asset of linkedAssets) {
          const managedPath = path.posix.join(targetPrefix, asset.relative_file_path);
          const copied = !asset.ignored && entries.some((entry) =>
            portablePathIdentity(entry.relativePath) === portablePathIdentity(asset.relative_file_path));
          updateAsset.run(
            managedFolderId, managedPath, portablePathIdentity(managedPath), copied ? 'available' : 'missing',
            convertedAt, asset.asset_id,
          );
          openLibrary.connection.prepare('DELETE FROM linked_ignored_assets WHERE asset_id = ?').run(asset.asset_id);
          this.syncAssetSearchContent(openLibrary.connection, asset.asset_id);
        }
        openLibrary.connection.prepare("DELETE FROM explicit_ignored_paths WHERE linked_folder_id = ?").run(input.folderId);
        openLibrary.connection.prepare('DELETE FROM linked_folders WHERE folder_id = ?').run(input.folderId);
        openLibrary.connection.prepare(
          "UPDATE file_operations SET status = 'committed', updated_at = ? WHERE operation_id = ?",
        ).run(convertedAt, operationId);
      })();
      this.stopLinkedWatcher(input.libraryId, input.folderId);
      try {
        this.removeOperation(operationPath);
      } catch (cleanupError) {
        // The database and destination bytes committed atomically. A committed
        // operation directory is safe to retain; normal reopen recovery removes it.
        this.diagnose('linked-folder.convert.committed-cleanup', cleanupError, {
          libraryId: input.libraryId, folderId: input.folderId, operationId,
        });
      }
      const assetIds = new Set(linkedAssets.map((asset) => asset.asset_id));
      const assets = this.listAssets({ libraryId: input.libraryId, folderId: managedFolderId, recursive: true })
        .filter((asset) => assetIds.has(asset.assetId));
      if (linkedAssets.length > 0) this.emitClientAssetsChanged(input.libraryId, linkedAssets.length, true);
      return { managedFolderId, convertedCount: entries.length, assets };
    } catch (error) {
      if (error instanceof SimulatedCrashError) {
        throw new LibraryServiceError('IMPORT_APPLY_FAILED', { cause: error });
      }
      try {
        for (const entry of [...entries].reverse()) {
          rmSync(this.folderPath(openLibrary, path.posix.join(targetPrefix, entry.relativePath)), { force: true });
        }
        for (const directory of [...directories].reverse()) {
          try { rmdirSync(this.folderPath(openLibrary, directory)); } catch { /* external writer or non-empty */ }
        }
        this.removeOperation(operationPath);
        openLibrary.connection.prepare(
          "UPDATE file_operations SET status = 'rolled_back', error_code = 'IMPORT_APPLY_FAILED', updated_at = ? WHERE operation_id = ?",
        ).run(new Date().toISOString(), operationId);
      } catch (rollbackError) {
        this.diagnose('linked-folder.convert.rollback', rollbackError, { libraryId: input.libraryId, folderId: input.folderId });
      }
      this.diagnose('linked-folder.convert', error, { libraryId: input.libraryId, folderId: input.folderId });
      throw serviceError(error, 'IMPORT_APPLY_FAILED');
    }
  },
};
