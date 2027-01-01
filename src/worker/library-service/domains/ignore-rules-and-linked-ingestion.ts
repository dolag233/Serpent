import { type DatabaseConnection, type ImportSourceEntry, LibraryServiceError, type OpenLibrary, serviceError } from '../infra/domain-models-and-errors';
import { normalizeRelativeAssetPath, portablePathIdentity } from '../../library-rules';
import { buildCatalogExplicitIgnoreSql } from '../../catalog-read';
import { hasTable } from '../../lenient-columns';
import { gitignoreMatchesPath, parseGitignore } from '../../gitignore';
import { sqliteAllInChunks } from '../../sqlite-in';
import { copyNameCandidates, gitignorePath, isUnreadablePathError, readLibraryAiSettingsFromDisk, realDirectoryExists, writeLibraryAiSettingsToDisk } from '../infra/process-and-fs-runtime';
import { type LibraryAiModelConfig, type LibraryAiRulesConfig, type LibraryAiSettings, normalizeLibraryAiModelConfig, normalizeLibraryAiRulesConfig, normalizeLibraryAiSettings } from '../../../shared/ai-library-settings';
import { type BigIntStats, constants, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, rmSync, type Stats, writeFileSync } from 'node:fs';
import { collectLinkedDirectoryPrefixes, parseLinkedVirtualFolderId } from '../../../shared/linked-folder-tree';
import { diffGitignoreHits } from '../../gitignore-preview';
import { type GitignorePreviewCandidate, gitignorePreviewCandidateKey } from '../../../shared/gitignore-preview';
import { isAlwaysIgnoredAssetPath, isDefaultIgnoredAssetEntry } from '../infra/media-and-url-utils';
import { compileLinkedFolderRules } from '../../linked-folder-rule-matcher';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { GitignorePreview, IgnoredPath, LinkedFolderRule } from '../../../shared/asset-types';
import type { AssetImportedSource, ImportCompletion } from '../../../shared/protocol/responses';
import type { LibraryServiceHost } from '../service-host';

export interface IgnoreRulesLinkedIngestionPublic {
  getLibraryAiSettings(libraryId: string): LibraryAiSettings;
  setLibraryAiSettings(input: {
    libraryId: string;
    modelConfig: LibraryAiModelConfig | null;
    rulesConfig: LibraryAiRulesConfig | null;
  }): LibraryAiSettings;
  applySyncLibraryAiSettings(libraryId: string, remote: LibraryAiSettings): void;
  getGitignore(libraryId: string): { content: string };
  setGitignore(input: { libraryId: string; content: string }): { content: string };
  listIgnoredPaths(libraryId: string): IgnoredPath[];
  previewGitignore(libraryId: string, content: string): GitignorePreview;
  setIgnore(input: {
    libraryId: string;
    locationKind: 'managed' | 'linked';
    linkedFolderId?: string | null;
    relativePath: string;
    pathKind: 'asset' | 'folder' | 'extension';
    ignored: boolean;
  }): { ignored: boolean; path: IgnoredPath };
  importPathsIntoLinkedFolder(input: {
    libraryId: string;
    linkedFolderId: string;
    relativePath?: string;
    sourceKind: 'files' | 'folder';
    sourcePaths: string[];
    sourceEntries?: ImportSourceEntry[];
    moveSourceFiles?: boolean;
    expandImageSequences?: boolean;
    imageSequenceFps?: number;
    importSource?: AssetImportedSource;
    targetFolderId?: string;
    suppressImportedEvent?: boolean;
  }): ImportCompletion;
}

export interface IgnoreRulesLinkedIngestionInternal {
  normalizeLinkedFolderRule(rule: LinkedFolderRule): LinkedFolderRule;
  normalizeExplicitIgnorePath(relativePath: string, allowRoot?: boolean): string;
  explicitIgnoreSql(connection: DatabaseConnection, alias?: string, showIgnored?: boolean): string;
  explicitFolderIgnored(openLibrary: OpenLibrary, locationKind: 'managed' | 'linked', linkedFolderId: string | null, relativePath: string): boolean;
  isExplicitlyIgnored(openLibrary: OpenLibrary, locationKind: 'managed' | 'linked', linkedFolderId: string | null, relativePath: string, pathKind: 'asset' | 'folder'): boolean;
  assertAssetsNotExplicitlyIgnored(openLibrary: OpenLibrary, assetIds: string[]): void;
  updateGitignoreRule(openLibrary: OpenLibrary, positive: string, ignored: boolean): void;
  ignoreGitignoreRule(locationKind: 'managed' | 'linked', relativePath: string, pathKind: 'asset' | 'folder' | 'extension'): string | undefined;
  managedGitignoreRule(relativePath: string, pathKind: 'asset' | 'folder' | 'extension'): string | undefined;
  collectGitignorePreviewCandidates(openLibrary: OpenLibrary): GitignorePreviewCandidate[];
  linkedPathIsIgnored(relativePath: string, rules: LinkedFolderRule[]): boolean;
  enumerateLinkedSources(rootPath: string, linkedFolderId?: string, suppliedRules?: LinkedFolderRule[], explicitlyIgnored?: (relativePath: string, pathKind: 'asset' | 'folder') => boolean, onDiscovered?: (foundCount: number, entryBytes: number) => void, onDirectory?: (relativePath: string) => void): Array<{
    relativePath: string;
    byteSize: number;
    modifiedAt: string;
    originalFilename: string;
    sourceDevice: string;
    sourceInode: string;
  }>;
  enumerateManagedSources(assetsRootPath: string, explicitlyIgnored?: (relativePath: string, pathKind: 'asset' | 'folder') => boolean): Array<{
    relativePath: string;
    byteSize: number;
    modifiedAt: string;
    originalFilename: string;
    sourceDevice: string;
    sourceInode: string;
  }>;
  registerWrittenLinkedAssets(openLibrary: OpenLibrary, linkedFolderId: string, absoluteRootPath: string,
    writtenRelativePaths: readonly string[], replacements?: ReadonlySet<string>): string[];
  linkedFolderRowForImport(openLibrary: OpenLibrary, folderId: string | undefined): { folder_id: string; absolute_root_path: string; status: string; relative_path: string } | null;
}

export const ignoreRulesLinkedIngestionDomain: IgnoreRulesLinkedIngestionPublic & IgnoreRulesLinkedIngestionInternal & ThisType<LibraryServiceHost> = {
  normalizeLinkedFolderRule(this: LibraryServiceHost, rule: LinkedFolderRule): LinkedFolderRule {
    const pattern = rule.pattern.trim().normalize('NFC');
    if (pattern.length === 0 || pattern.length > 512 || pattern.includes('\0')) {
      throw new LibraryServiceError('INVALID_FOLDER_NAME');
    }
    if (rule.target === 'path') {
      try {
        return { ...rule, pattern: normalizeRelativeAssetPath(pattern) };
      } catch (error) {
        throw new LibraryServiceError('INVALID_FOLDER_NAME', { cause: error });
      }
    }
    if (pattern.includes('/') || pattern.includes('\\') || pattern === '.' || pattern === '..') {
      throw new LibraryServiceError('INVALID_FOLDER_NAME');
    }
    const normalizedPattern = rule.target === 'extension'
      ? pattern.replace(/^\.+/u, '').toLowerCase()
      : pattern;
    if (normalizedPattern.length === 0) throw new LibraryServiceError('INVALID_FOLDER_NAME');
    return { ...rule, pattern: normalizedPattern };
  },

  normalizeExplicitIgnorePath(this: LibraryServiceHost, relativePath: string, allowRoot = false): string {
    const trimmed = relativePath.trim().normalize('NFC').replaceAll('\\', '/');
    if (allowRoot && trimmed === '') return '';
    try {
      return normalizeRelativeAssetPath(trimmed);
    } catch (error) {
      throw new LibraryServiceError('INVALID_FOLDER_NAME', { cause: error });
    }
  },

  explicitIgnoreSql(this: LibraryServiceHost, 
    connection: DatabaseConnection,
    alias = 'a',
    showIgnored = false,
  ): string {
    if (showIgnored) {
      return buildCatalogExplicitIgnoreSql({
        alias,
        showIgnored,
        hasExplicitIgnorePaths: false,
        hasGitignoreIgnoredPaths: false,
      });
    }
    // Serpent-verg.2 — lenient read (0031 §1): libraries predating the
    // ignore-rule tables have no ignored paths to exclude; skip the
    // subqueries instead of failing on the missing tables.
    return buildCatalogExplicitIgnoreSql({
      alias,
      showIgnored,
      hasExplicitIgnorePaths: hasTable(connection, 'explicit_ignored_paths'),
      hasGitignoreIgnoredPaths: hasTable(connection, 'gitignore_ignored_paths'),
    });
  },

  explicitFolderIgnored(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    locationKind: 'managed' | 'linked',
    linkedFolderId: string | null,
    relativePath: string,
  ): boolean {
    if (gitignoreMatchesPath(openLibrary.gitignoreMatcher, relativePath, 'folder', locationKind)) {
      return true;
    }
    // Serpent-verg review fix: libraries predating the ignore-rule table
    // have no explicit ignores.
    if (!hasTable(openLibrary.connection, 'explicit_ignored_paths')) return false;
    const presence = this.catalogVisibilityPresence(openLibrary);
    if (!presence.explicitIgnored && (locationKind !== 'managed' || !presence.gitignoreIgnored)) {
      return false;
    }
    const normalized = this.normalizeExplicitIgnorePath(relativePath, locationKind === 'linked');
    const row = this.prepareCached<{ get(...parameters: unknown[]): unknown }>(
      openLibrary,
      `SELECT 1 FROM explicit_ignored_paths
        WHERE location_kind = ?
          AND linked_folder_id = ?
          AND path_kind = 'folder'
          AND (
            relative_path = ''
            OR ? = relative_path
            OR ? LIKE relative_path || '/%'
          )
       UNION ALL
       SELECT 1 FROM gitignore_ignored_paths
        WHERE ? = 'managed'
          AND path_kind = 'folder'
          AND (
            relative_path = ?
            OR ? LIKE relative_path || '/%'
          )
        LIMIT 1`,
    ).get(locationKind, linkedFolderId ?? '', normalized, normalized, locationKind, normalized, normalized);
    return row !== undefined;
  },

  isExplicitlyIgnored(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    locationKind: 'managed' | 'linked',
    linkedFolderId: string | null,
    relativePath: string,
    pathKind: 'asset' | 'folder',
  ): boolean {
    if (pathKind === 'folder') {
      return this.explicitFolderIgnored(openLibrary, locationKind, linkedFolderId, relativePath);
    }
    if (gitignoreMatchesPath(openLibrary.gitignoreMatcher, relativePath, 'asset', locationKind)) {
      return true;
    }
    const normalized = this.normalizeExplicitIgnorePath(
      relativePath,
      false,
    );
    // Serpent-4bdd26: this runs once per enumerated file on every refresh;
    // a per-call .prepare() recompiled the 4-way UNION each time (measured
    // ~410ms of pure compile time per 20k files vs 54ms cached).
    const row = this.prepareCached<{ get(...parameters: unknown[]): unknown }>(
      openLibrary,
      `SELECT 1 FROM explicit_ignored_paths
        WHERE location_kind = ?
          AND linked_folder_id = ?
          AND path_kind = 'folder'
          AND (
            relative_path = ''
            OR ? = relative_path
            OR ? LIKE relative_path || '/%'
          )
        UNION ALL
       SELECT 1 FROM explicit_ignored_paths
        WHERE location_kind = ?
          AND linked_folder_id = ?
          AND path_kind = 'asset'
          AND relative_path = ?
        UNION ALL
       SELECT 1 FROM explicit_ignored_paths
        WHERE location_kind = ?
          AND linked_folder_id = ?
          AND path_kind = 'extension'
          AND LOWER(?) LIKE '%.' || LOWER(relative_path)
       UNION ALL
       SELECT 1 FROM gitignore_ignored_paths
        WHERE ? = 'managed'
          AND path_kind = 'asset'
          AND relative_path = ?
        LIMIT 1`,
    ).get(
      locationKind,
      linkedFolderId ?? '',
      normalized,
      normalized,
      locationKind,
      linkedFolderId ?? '',
      normalized,
      locationKind,
      linkedFolderId ?? '',
      normalized,
      locationKind,
      normalized,
    );
    if (!row) return false;
    return true;
  },

  assertAssetsNotExplicitlyIgnored(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    assetIds: string[],
  ): void {
    if (assetIds.length === 0) return;
    const rows = sqliteAllInChunks<string, {
      asset_id: string;
      location_kind: 'managed' | 'linked';
      linked_folder_id: string | null;
      relative_file_path: string;
    }>({
      connection: openLibrary.connection,
      values: assetIds,
      buildSql: (placeholders) =>
        `SELECT asset_id, location_kind, linked_folder_id, relative_file_path
           FROM assets
          WHERE asset_id IN (${placeholders})
            AND deleted_at IS NULL`,
    });
    for (const row of rows) {
      if (this.isExplicitlyIgnored(openLibrary, row.location_kind, row.linked_folder_id, row.relative_file_path, 'asset')) {
        throw new LibraryServiceError('ASSET_NOT_FOUND');
      }
    }
  },

  getLibraryAiSettings(this: LibraryServiceHost, libraryId: string): LibraryAiSettings {
    const openLibrary = this.requireOpenLibrary(libraryId);
    return readLibraryAiSettingsFromDisk(openLibrary.summary.libraryPath);
  },

  setLibraryAiSettings(this: LibraryServiceHost, input: {
    libraryId: string;
    modelConfig: LibraryAiModelConfig | null;
    rulesConfig: LibraryAiRulesConfig | null;
  }): LibraryAiSettings {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    if (openLibrary.readOnly) {
      throw new LibraryServiceError('LIBRARY_NOT_WRITABLE');
    }
    const next: LibraryAiSettings = {
      version: 1,
      updatedAt: Date.now(),
      modelConfig: normalizeLibraryAiModelConfig(input.modelConfig),
      rulesConfig: normalizeLibraryAiRulesConfig(input.rulesConfig),
    };
    try {
      writeLibraryAiSettingsToDisk(openLibrary.summary.libraryPath, next);
    } catch (error) {
      throw new LibraryServiceError('LIBRARY_NOT_WRITABLE', { cause: error });
    }
    this.noteClientFilesystemMutation();
    return next;
  },

  applySyncLibraryAiSettings(this: LibraryServiceHost, libraryId: string, remote: LibraryAiSettings): void {
    const openLibrary = this.requireOpenLibrary(libraryId);
    if (openLibrary.readOnly) return;
    const normalized = normalizeLibraryAiSettings(remote);
    writeLibraryAiSettingsToDisk(openLibrary.summary.libraryPath, normalized);
    this.noteClientFilesystemMutation();
  },

  getGitignore(this: LibraryServiceHost, libraryId: string): { content: string } {
    const openLibrary = this.requireOpenLibrary(libraryId);
    return { content: openLibrary.gitignoreText };
  },

  setGitignore(this: LibraryServiceHost, input: { libraryId: string; content: string }): { content: string } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    if (openLibrary.readOnly || input.content.length > 1_000_000 || input.content.includes('\0')) {
      throw new LibraryServiceError('LIBRARY_NOT_WRITABLE');
    }
    try {
      writeFileSync(gitignorePath(openLibrary.summary.libraryPath), input.content, 'utf8');
    } catch (error) {
      throw new LibraryServiceError('LIBRARY_NOT_WRITABLE', { cause: error });
    }
    this.noteClientFilesystemMutation();
    this.syncGitignore(openLibrary, input.content);
    return { content: input.content };
  },

  updateGitignoreRule(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    positive: string,
    ignored: boolean,
  ): void {
    if (positive.length === 0) return;
    const negative = `!${positive}`;
    const lines = openLibrary.gitignoreText.split(/\r?\n/u);
    const filtered = lines.filter((line) => {
      // Keep comments and blank separators intact.  Only remove the exact
      // generated positive/negative rule (plus harmless trailing spaces), so
      // repeated context-menu actions never accumulate duplicates or erase
      // the user's formatting.
      const comparable = line.trimEnd();
      return comparable !== positive && comparable !== negative;
    });
    while (filtered.at(-1) === '') filtered.pop();
    filtered.push(ignored ? positive : negative);
    const next = `${filtered.join('\n')}\n`;
    if (next === openLibrary.gitignoreText) return;
    try {
      writeFileSync(gitignorePath(openLibrary.summary.libraryPath), next, 'utf8');
    } catch (error) {
      throw new LibraryServiceError('LIBRARY_NOT_WRITABLE', { cause: error });
    }
    this.noteClientFilesystemMutation();
    this.syncGitignore(openLibrary, next);
  },

  ignoreGitignoreRule(this: LibraryServiceHost, 
    locationKind: 'managed' | 'linked',
    relativePath: string,
    pathKind: 'asset' | 'folder' | 'extension',
  ): string | undefined {
    const normalized = pathKind === 'extension'
      ? relativePath.trim().replace(/^\.+/u, '').toLowerCase()
      : this.normalizeExplicitIgnorePath(relativePath, false);
    if (!normalized) return undefined;
    if (pathKind === 'extension') return `*.${normalized}`;
    const suffix = pathKind === 'folder' ? '/' : '';
    return locationKind === 'managed'
      ? `Assets/${normalized}${suffix}`
      : `${normalized}${suffix}`;
  },

  managedGitignoreRule(this: LibraryServiceHost, 
    relativePath: string,
    pathKind: 'asset' | 'folder' | 'extension',
  ): string | undefined {
    return this.ignoreGitignoreRule('managed', relativePath, pathKind);
  },

  listIgnoredPaths(this: LibraryServiceHost, libraryId: string): IgnoredPath[] {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const rows = openLibrary.connection.prepare(
      `SELECT e.location_kind, NULLIF(e.linked_folder_id, '') AS linked_folder_id,
              e.relative_path, e.path_kind, e.ignored_at,
              CASE
                WHEN e.relative_path = '' THEN COALESCE(l.display_name, 'Assets')
                ELSE e.relative_path
              END AS display_name
         FROM explicit_ignored_paths e
         LEFT JOIN linked_folders l ON l.folder_id = e.linked_folder_id
        ORDER BY e.location_kind, e.relative_path, e.path_kind`,
    ).all() as Array<{
      location_kind: 'managed' | 'linked';
      linked_folder_id: string | null;
      relative_path: string;
      path_kind: 'asset' | 'folder' | 'extension';
      ignored_at: string;
      display_name: string;
    }>;
    // Managed rules are stored in .serpentignore. The materialized table is
    // used by browse/search hot paths, but can lag behind a newly discovered
    // file; evaluate the current matcher here so Settings always shows the
    // actual files and folders currently affected by the rules.
    const ignoredAt = new Date().toISOString();
    if (hasTable(openLibrary.connection, 'managed_folders')) {
      const managedFolders = openLibrary.connection.prepare(
        `SELECT relative_path FROM managed_folders ORDER BY relative_path`,
      ).all() as Array<{ relative_path: string }>;
      for (const folder of managedFolders) {
        if (!gitignoreMatchesPath(openLibrary.gitignoreMatcher, folder.relative_path, 'folder')) {
          continue;
        }
        rows.push({
          location_kind: 'managed',
          linked_folder_id: null,
          relative_path: folder.relative_path,
          path_kind: 'folder',
          ignored_at: ignoredAt,
          display_name: folder.relative_path,
        });
      }
    }
    if (hasTable(openLibrary.connection, 'assets')) {
      const managedAssets = openLibrary.connection.prepare(
        `SELECT relative_file_path AS relative_path
           FROM assets
          WHERE location_kind = 'managed' AND deleted_at IS NULL
          ORDER BY relative_file_path`,
      ).all() as Array<{ relative_path: string }>;
      for (const asset of managedAssets) {
        if (!gitignoreMatchesPath(openLibrary.gitignoreMatcher, asset.relative_path, 'asset')) {
          continue;
        }
        rows.push({
          location_kind: 'managed',
          linked_folder_id: null,
          relative_path: asset.relative_path,
          path_kind: 'asset',
          ignored_at: ignoredAt,
          display_name: asset.relative_path,
        });
      }
      const linkedAssets = openLibrary.connection.prepare(
        `SELECT linked_folder_id, relative_file_path AS relative_path
           FROM assets
          WHERE location_kind = 'linked' AND deleted_at IS NULL AND linked_folder_id IS NOT NULL
          ORDER BY linked_folder_id, relative_file_path`,
      ).all() as Array<{ linked_folder_id: string; relative_path: string }>;
      const linkedPathsByFolder = new Map<string, string[]>();
      for (const asset of linkedAssets) {
        const paths = linkedPathsByFolder.get(asset.linked_folder_id);
        if (paths) paths.push(asset.relative_path);
        else linkedPathsByFolder.set(asset.linked_folder_id, [asset.relative_path]);
        if (gitignoreMatchesPath(openLibrary.gitignoreMatcher, asset.relative_path, 'asset', 'linked')) {
          rows.push({
            location_kind: 'linked',
            linked_folder_id: asset.linked_folder_id,
            relative_path: asset.relative_path,
            path_kind: 'asset',
            ignored_at: ignoredAt,
            display_name: asset.relative_path,
          });
        }
      }
      for (const [linkedFolderId, paths] of linkedPathsByFolder) {
        for (const prefix of collectLinkedDirectoryPrefixes(paths)) {
          if (!gitignoreMatchesPath(openLibrary.gitignoreMatcher, prefix, 'folder', 'linked')) {
            continue;
          }
          rows.push({
            location_kind: 'linked',
            linked_folder_id: linkedFolderId,
            relative_path: prefix,
            path_kind: 'folder',
            ignored_at: ignoredAt,
            display_name: prefix,
          });
        }
      }
    }
    return rows
      .sort((a, b) =>
        a.location_kind.localeCompare(b.location_kind) ||
        a.relative_path.localeCompare(b.relative_path) ||
        a.path_kind.localeCompare(b.path_kind),
      )
      .map((row) => ({
        locationKind: row.location_kind,
        linkedFolderId: row.linked_folder_id,
        relativePath: row.relative_path,
        pathKind: row.path_kind,
        displayName: row.display_name,
        ignoredAt: row.ignored_at,
      }));
  },

  previewGitignore(this: LibraryServiceHost, libraryId: string, content: string): GitignorePreview {
    const openLibrary = this.requireOpenLibrary(libraryId);
    return diffGitignoreHits(
      this.collectGitignorePreviewCandidates(openLibrary),
      openLibrary.gitignoreMatcher,
      parseGitignore(content),
    );
  },

  collectGitignorePreviewCandidates(this: LibraryServiceHost, openLibrary: OpenLibrary): GitignorePreviewCandidate[] {
    const byKey = new Map<string, GitignorePreviewCandidate>();
    const add = (candidate: GitignorePreviewCandidate) => {
      if (candidate.relativePath.length === 0) return;
      byKey.set(gitignorePreviewCandidateKey(candidate), candidate);
    };
    const linkedFolders = hasTable(openLibrary.connection, 'linked_folders')
      ? openLibrary.connection.prepare(
        `SELECT folder_id, display_name, status, absolute_root_path
           FROM linked_folders`,
      ).all() as Array<{
        folder_id: string;
        display_name: string;
        status: 'available' | 'offline';
        absolute_root_path: string;
      }>
      : [];
    const linkedNames = new Map(linkedFolders.map((folder) => [folder.folder_id, folder.display_name]));
    const linkedDisplayName = (linkedFolderId: string, relativePath: string): string => {
      const rootName = linkedNames.get(linkedFolderId);
      return rootName === undefined ? relativePath : `${rootName}/${relativePath}`;
    };

    if (hasTable(openLibrary.connection, 'managed_folders')) {
      const managedFolders = openLibrary.connection.prepare(
        `SELECT relative_path FROM managed_folders ORDER BY relative_path`,
      ).all() as Array<{ relative_path: string }>;
      for (const folder of managedFolders) {
        add({
          locationKind: 'managed',
          linkedFolderId: null,
          relativePath: folder.relative_path,
          pathKind: 'folder',
          displayName: folder.relative_path,
        });
      }
    }

    if (hasTable(openLibrary.connection, 'assets')) {
      const managedAssets = openLibrary.connection.prepare(
        `SELECT relative_file_path AS relative_path
           FROM assets
          WHERE location_kind = 'managed' AND deleted_at IS NULL
          ORDER BY relative_file_path`,
      ).all() as Array<{ relative_path: string }>;
      for (const asset of managedAssets) {
        add({
          locationKind: 'managed',
          linkedFolderId: null,
          relativePath: asset.relative_path,
          pathKind: 'asset',
          displayName: asset.relative_path,
        });
      }

      const linkedAssets = openLibrary.connection.prepare(
        `SELECT linked_folder_id, relative_file_path AS relative_path
           FROM assets
          WHERE location_kind = 'linked' AND deleted_at IS NULL AND linked_folder_id IS NOT NULL
          ORDER BY linked_folder_id, relative_file_path`,
      ).all() as Array<{ linked_folder_id: string; relative_path: string }>;
      const linkedPathsByFolder = new Map<string, string[]>();
      for (const asset of linkedAssets) {
        const paths = linkedPathsByFolder.get(asset.linked_folder_id);
        if (paths) paths.push(asset.relative_path);
        else linkedPathsByFolder.set(asset.linked_folder_id, [asset.relative_path]);
        add({
          locationKind: 'linked',
          linkedFolderId: asset.linked_folder_id,
          relativePath: asset.relative_path,
          pathKind: 'asset',
          displayName: linkedDisplayName(asset.linked_folder_id, asset.relative_path),
        });
      }
      for (const [linkedFolderId, paths] of linkedPathsByFolder) {
        for (const prefix of collectLinkedDirectoryPrefixes(paths)) {
          add({
            locationKind: 'linked',
            linkedFolderId,
            relativePath: prefix,
            pathKind: 'folder',
            displayName: linkedDisplayName(linkedFolderId, prefix),
          });
        }
      }
    }

    const libraryId = openLibrary.summary.libraryId;
    for (const folder of linkedFolders) {
      const prefixes = this.indexedLinkedDirectoryPrefixes(
        openLibrary,
        folder.folder_id,
        this.getLinkedFolderRules({ libraryId, folderId: folder.folder_id }),
        true,
      );
      for (const prefix of prefixes) {
        add({
          locationKind: 'linked',
          linkedFolderId: folder.folder_id,
          relativePath: prefix,
          pathKind: 'folder',
          displayName: linkedDisplayName(folder.folder_id, prefix),
        });
      }
    }

    return [...byKey.values()];
  },

  setIgnore(this: LibraryServiceHost, input: {
    libraryId: string;
    locationKind: 'managed' | 'linked';
    linkedFolderId?: string | null;
    relativePath: string;
    pathKind: 'asset' | 'folder' | 'extension';
    ignored: boolean;
  }): { ignored: boolean; path: IgnoredPath } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const linkedFolderId = input.locationKind === 'linked' ? input.linkedFolderId ?? null : null;
    const relativePath = input.pathKind === 'extension'
      ? input.relativePath.trim().replace(/^\.+/u, '').toLowerCase()
      : this.normalizeExplicitIgnorePath(
        input.relativePath,
        input.locationKind === 'linked' && input.pathKind === 'folder',
      );
    if (input.pathKind === 'extension' && (relativePath.length === 0 || relativePath.includes('/') || relativePath.includes('\\'))) {
      throw new LibraryServiceError('INVALID_FOLDER_NAME');
    }
    if (input.locationKind === 'linked' && !linkedFolderId) {
      throw new LibraryServiceError('FOLDER_NOT_FOUND');
    }
    if (input.pathKind === 'asset') {
      const row = openLibrary.connection.prepare(
        `SELECT asset_id FROM assets
          WHERE location_kind = ?
            AND linked_folder_id IS ?
            AND relative_file_path = ?
            AND deleted_at IS NULL`,
      ).get(input.locationKind, linkedFolderId, relativePath);
      if (!row) throw new LibraryServiceError('ASSET_NOT_FOUND');
    } else if (input.pathKind === 'extension') {
      if (input.locationKind === 'linked' && !linkedFolderId) {
        throw new LibraryServiceError('FOLDER_NOT_FOUND');
      }
    } else if (input.locationKind === 'managed') {
      const row = openLibrary.connection.prepare(
        'SELECT folder_id FROM managed_folders WHERE relative_path = ?',
      ).get(relativePath);
      if (!row) throw new LibraryServiceError('FOLDER_NOT_FOUND');
    } else {
      const row = openLibrary.connection.prepare(
        'SELECT folder_id FROM linked_folders WHERE folder_id = ? AND library_id = ?',
      ).get(linkedFolderId, input.libraryId);
      if (!row) throw new LibraryServiceError('FOLDER_NOT_FOUND');
    }
    if (input.locationKind === 'managed' || !(input.pathKind === 'folder' && relativePath === '')) {
      // File-backed ignore: one .serpentignore for managed and linked trees.
      // An empty linked-root path still uses explicit_ignored_paths because
      // there is no relative path to write into the ignore file.
      const rule = this.ignoreGitignoreRule(input.locationKind, relativePath, input.pathKind);
      if (rule !== undefined) this.updateGitignoreRule(openLibrary, rule, input.ignored);
      if (input.locationKind === 'linked' && !input.ignored) {
        openLibrary.connection.prepare(
          `DELETE FROM explicit_ignored_paths
            WHERE location_kind = ? AND linked_folder_id = ? AND relative_path = ? AND path_kind = ?`,
        ).run(input.locationKind, linkedFolderId ?? '', relativePath, input.pathKind);
      }
      return {
        ignored: input.ignored,
        path: {
          locationKind: input.locationKind,
          linkedFolderId: input.locationKind === 'linked' ? linkedFolderId : null,
          relativePath,
          pathKind: input.pathKind,
          displayName: relativePath || 'Assets',
          ignoredAt: new Date().toISOString(),
        },
      };
    }
    const sourceFolderId = linkedFolderId ?? '';
    const write = openLibrary.connection.prepare(
      `INSERT OR REPLACE INTO explicit_ignored_paths
        (location_kind, linked_folder_id, relative_path, path_kind, ignored_at)
       VALUES (?, ?, ?, ?, ?)`,
    );
    const remove = openLibrary.connection.prepare(
      `DELETE FROM explicit_ignored_paths
        WHERE location_kind = ? AND linked_folder_id = ? AND relative_path = ? AND path_kind = ?`,
    );
    if (input.ignored) {
      write.run(input.locationKind, sourceFolderId, relativePath, input.pathKind, new Date().toISOString());
    } else {
      remove.run(input.locationKind, sourceFolderId, relativePath, input.pathKind);
    }
    const pathRow = openLibrary.connection.prepare(
      `SELECT e.location_kind, NULLIF(e.linked_folder_id, '') AS linked_folder_id,
              e.relative_path, e.path_kind, e.ignored_at,
              CASE WHEN e.relative_path = '' THEN COALESCE(l.display_name, 'Assets')
                   ELSE e.relative_path END AS display_name
         FROM explicit_ignored_paths e
         LEFT JOIN linked_folders l ON l.folder_id = e.linked_folder_id
        WHERE e.location_kind = ? AND e.linked_folder_id = ?
          AND e.relative_path = ? AND e.path_kind = ?`,
    ).get(input.locationKind, sourceFolderId, relativePath, input.pathKind) as {
      location_kind: 'managed' | 'linked'; linked_folder_id: string | null;
      relative_path: string; path_kind: 'asset' | 'folder' | 'extension'; ignored_at: string; display_name: string;
    } | undefined;
    return {
      ignored: input.ignored,
      path: pathRow ? {
        locationKind: pathRow.location_kind,
        linkedFolderId: pathRow.linked_folder_id,
        relativePath: pathRow.relative_path,
        pathKind: pathRow.path_kind,
        displayName: pathRow.display_name,
        ignoredAt: pathRow.ignored_at,
      } : {
        locationKind: input.locationKind,
        linkedFolderId,
        relativePath,
        pathKind: input.pathKind,
        displayName: relativePath || 'Assets',
        ignoredAt: new Date().toISOString(),
      },
    };
  },

  linkedPathIsIgnored(this: LibraryServiceHost, relativePath: string, rules: LinkedFolderRule[]): boolean {
    const normalizedPath = normalizeRelativeAssetPath(relativePath);
    if (isAlwaysIgnoredAssetPath(normalizedPath)) return true;
    let matches = this.linkedRuleMatchers.get(rules);
    if (!matches) {
      matches = compileLinkedFolderRules(rules.filter((rule) => rule.enabled).map((rule) => this.normalizeLinkedFolderRule(rule)));
      this.linkedRuleMatchers.set(rules, matches);
    }
    return matches(normalizedPath);
  },

  enumerateLinkedSources(this: LibraryServiceHost, 
    rootPath: string,
    linkedFolderId?: string,
    suppliedRules?: LinkedFolderRule[],
    explicitlyIgnored?: (relativePath: string, pathKind: 'asset' | 'folder') => boolean,
    onDiscovered?: (foundCount: number, entryBytes: number) => void,
    onDirectory?: (relativePath: string) => void,
  ): Array<{
    relativePath: string;
    byteSize: number;
    modifiedAt: string;
    originalFilename: string;
    sourceDevice: string;
    sourceInode: string;
  }> {
    const entries: Array<{
      relativePath: string;
      byteSize: number;
      modifiedAt: string;
      originalFilename: string;
      sourceDevice: string;
      sourceInode: string;
    }> = [];
    const rules = suppliedRules ?? (linkedFolderId
      ? this.getLinkedFolderRules({
          libraryId: [...this.openById.values()].find((open) => open.connection.prepare(
            'SELECT folder_id FROM linked_folders WHERE folder_id = ?',
          ).get(linkedFolderId))?.summary.libraryId ?? '',
          folderId: linkedFolderId,
        })
      : []);
    const visit = (directoryPath: string, relativeDirectory: string, assetsHidden = false): void => {
      let children;
      try {
        children = readdirSync(directoryPath, { withFileTypes: true }).sort((left, right) =>
          left.name.localeCompare(right.name),
        );
      } catch (error) {
        throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { cause: error });
      }
      for (const child of children) {
        const childRelative =
          relativeDirectory === ''
            ? child.name
            : path.posix.join(relativeDirectory, child.name);
        // Symlinks are neither followed nor registered; this prevents a linked
        // root from pulling in bytes outside itself via a hostile link.
        if (child.isSymbolicLink()) {
          this.diagnose(
            'linked-folder.symlink-skipped',
            new LibraryServiceError('INVALID_IMPORT_SOURCE', {
              reason: 'SYMBOLIC_LINK_NOT_ALLOWED',
            }),
            { linkedFolderId, rootPath, relativePath: childRelative },
          );
          continue;
        }
        if (child.isDirectory()) {
          const canPrune = !rules.some((rule) => rule.enabled && rule.action === 'include')
            && this.linkedPathIsIgnored(path.posix.join(childRelative, '__serpent_probe__'), rules);
          if (canPrune) continue;
          const hidden = assetsHidden || explicitlyIgnored?.(childRelative, 'folder') === true;
          if (hidden && !onDirectory) continue;
          onDirectory?.(normalizeRelativeAssetPath(childRelative));
          visit(path.join(directoryPath, child.name), childRelative, hidden);
          continue;
        }
        if (!child.isFile() || assetsHidden) continue;
        const childPath = path.join(directoryPath, child.name);
        let stat: BigIntStats | Stats;
        try {
          // Serpent-4bdd26: honor the assetLstat test seam so injected stat
          // failures surface during enumeration, before the comparison loop
          // can shortcut via the snapshot.
          stat = this.options.assetLstat
            ? this.options.assetLstat(childPath)
            : lstatSync(childPath, { bigint: true });
        } catch (error) {
          throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { cause: error });
        }
        if (stat.isSymbolicLink()) {
          this.diagnose(
            'linked-folder.symlink-skipped',
            new LibraryServiceError('INVALID_IMPORT_SOURCE', {
              reason: 'SYMBOLIC_LINK_NOT_ALLOWED',
            }),
            { linkedFolderId, rootPath, relativePath: childRelative },
          );
          continue;
        }
        if (!stat.isFile()) continue;
        let normalized: string;
        try {
          normalized = normalizeRelativeAssetPath(childRelative);
        } catch (error) {
          throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { cause: error });
        }
        if (this.linkedPathIsIgnored(normalized, rules) || explicitlyIgnored?.(normalized, 'asset')) continue;
        const byteSize = Number(stat.size);
        if (!Number.isSafeInteger(byteSize)) {
          throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
            reason: 'UNSUPPORTED_FILE_ENTRY',
          });
        }
        entries.push({
          relativePath: normalized,
          byteSize,
          modifiedAt: stat.mtime.toISOString(),
          originalFilename: child.name,
          sourceDevice: String(stat.dev),
          sourceInode: String(stat.ino),
        });
        onDiscovered?.(entries.length, byteSize);
      }
    };
    visit(rootPath, '');
    return entries;
  },

  enumerateManagedSources(this: LibraryServiceHost, 
    assetsRootPath: string,
    explicitlyIgnored?: (relativePath: string, pathKind: 'asset' | 'folder') => boolean,
  ): Array<{
    relativePath: string;
    byteSize: number;
    modifiedAt: string;
    originalFilename: string;
    sourceDevice: string;
    sourceInode: string;
  }> {
    const entries: Array<{
      relativePath: string;
      byteSize: number;
      modifiedAt: string;
      originalFilename: string;
      sourceDevice: string;
      sourceInode: string;
    }> = [];
    const visit = (directoryPath: string, relativeDirectory: string): void => {
      let children;
      try {
        children = readdirSync(directoryPath, { withFileTypes: true }).sort((left, right) =>
          left.name.localeCompare(right.name),
        );
      } catch (error) {
        throw new LibraryServiceError('IMPORT_APPLY_FAILED', { cause: error });
      }
      for (const child of children) {
        const childRelative =
          relativeDirectory === ''
            ? child.name
            : path.posix.join(relativeDirectory, child.name);
        if (child.isSymbolicLink()) {
          this.diagnose(
            'managed-asset.symlink-skipped',
            new LibraryServiceError('INVALID_IMPORT_SOURCE', {
              reason: 'SYMBOLIC_LINK_NOT_ALLOWED',
            }),
            { assetsRootPath, relativePath: childRelative },
          );
          continue;
        }
        if (child.isDirectory()) {
          if (isDefaultIgnoredAssetEntry(child.name, 'directory')) continue;
          if (explicitlyIgnored?.(childRelative, 'folder')) continue;
          visit(path.join(directoryPath, child.name), childRelative);
          continue;
        }
        if (!child.isFile()) continue;
        const childPath = path.join(directoryPath, child.name);
        let stat: BigIntStats | Stats;
        try {
          // Serpent-4bdd26: honor the assetLstat test seam so injected stat
          // failures surface during enumeration, before the comparison loop
          // can shortcut via the snapshot.
          stat = this.options.assetLstat
            ? this.options.assetLstat(childPath)
            : lstatSync(childPath, { bigint: true });
        } catch (error) {
          // ENOENT/ENOTDIR mean the entry vanished between readdir and stat;
          // skip it here so the comparison loop records it as missing instead
          // of aborting the whole refresh (same classification as the loop's
          // own fallback stat). EACCES/EIO and friends still propagate.
          if (isUnreadablePathError(error)) continue;
          throw new LibraryServiceError('IMPORT_APPLY_FAILED', { cause: error });
        }
        if (stat.isSymbolicLink()) {
          this.diagnose(
            'managed-asset.symlink-skipped',
            new LibraryServiceError('INVALID_IMPORT_SOURCE', {
              reason: 'SYMBOLIC_LINK_NOT_ALLOWED',
            }),
            { assetsRootPath, relativePath: childRelative },
          );
          continue;
        }
        if (!stat.isFile()) continue;
        if (isDefaultIgnoredAssetEntry(child.name, 'file')) continue;
        let normalized: string;
        try {
          normalized = normalizeRelativeAssetPath(childRelative);
        } catch (error) {
          throw new LibraryServiceError('IMPORT_APPLY_FAILED', { cause: error });
        }
        const byteSize = Number(stat.size);
        if (!Number.isSafeInteger(byteSize)) {
          throw new LibraryServiceError('IMPORT_APPLY_FAILED', {
            reason: 'UNSUPPORTED_FILE_ENTRY',
          });
        }
        if (explicitlyIgnored?.(normalized, 'asset')) continue;
        entries.push({
          relativePath: normalized,
          byteSize,
          modifiedAt: new Date(Number(stat.mtimeMs)).toISOString(),
          originalFilename: child.name,
          sourceDevice: String(stat.dev),
          sourceInode: String(stat.ino),
        });
      }
    };
    visit(assetsRootPath, '');
    return entries;
  },

  /**
   * Copy external paths into a linked folder root and register via refresh
   * (Serpent-d3h / LINK-005). Returns an ImportCompletion-shaped result when
   * called from prepareOrExecuteImport; prepareImport routes linked targets
   * here via a zero-conflict plan + immediate resolve is not used — instead
   * prepareOrExecuteImport short-circuits.
   */
    importPathsIntoLinkedFolder(this: LibraryServiceHost, input: {
    libraryId: string;
    linkedFolderId: string;
    relativePath?: string;
    sourceKind: 'files' | 'folder';
    sourcePaths: string[];
    sourceEntries?: ImportSourceEntry[];
    moveSourceFiles?: boolean;
    expandImageSequences?: boolean;
    imageSequenceFps?: number;
    importSource?: AssetImportedSource;
    targetFolderId?: string;
    suppressImportedEvent?: boolean;
  }): ImportCompletion {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const folder = openLibrary.connection
      .prepare(
        `SELECT folder_id, absolute_root_path, status
           FROM linked_folders
          WHERE folder_id = ? AND library_id = ?`,
      )
      .get(input.linkedFolderId, input.libraryId) as
      | { folder_id: string; absolute_root_path: string; status: string }
      | undefined;
    if (!folder) throw new LibraryServiceError('FOLDER_NOT_FOUND');
    if (folder.status !== 'available' || !realDirectoryExists(folder.absolute_root_path)) {
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
        reason: 'SOURCE_NOT_FOUND',
      });
    }

    let targetPrefix = '';
    if (input.relativePath !== undefined && input.relativePath !== '') {
      const target = this.resolveLinkedDirectoryMutationTarget(
        openLibrary,
        input.linkedFolderId,
        input.relativePath,
      );
      targetPrefix = target.relativePath;
    }

    const entries = input.sourceEntries ?? this.enumerateImportSources({
      sourceKind: input.sourceKind,
      sourcePaths: input.sourcePaths,
      targetPrefix,
      expandImageSequences: input.expandImageSequences === true,
    }).entries;
    if (entries.length === 0) {
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE');
    }

    const occupied = new Set<string>();
    const written: string[] = [];
    const movedEntries: Array<{ entry: ImportSourceEntry; destination: string }> = [];
    try {
      for (const entry of entries) {
        const originalRelative = normalizeRelativeAssetPath(
          entry.destinationRelativePath,
        );
        const originalName = path.posix.basename(originalRelative);
        const parentRelative = path.posix.dirname(originalRelative);
        let relativeDestination = originalRelative;
        let destination = path.join(
          folder.absolute_root_path,
          ...relativeDestination.split('/'),
        );
        const destinationExists = (): boolean =>
          occupied.has(portablePathIdentity(relativeDestination)) ||
          existsSync(destination);
        if (destinationExists()) {
          let found = false;
          for (let suffix = 2; suffix < 10_000 && !found; suffix += 1) {
            for (const candidate of copyNameCandidates(originalName, suffix)) {
              relativeDestination = normalizeRelativeAssetPath(
                parentRelative === '.'
                  ? candidate
                  : path.posix.join(parentRelative, candidate),
              );
              destination = path.join(
                folder.absolute_root_path,
                ...relativeDestination.split('/'),
              );
              if (!destinationExists()) {
                found = true;
                break;
              }
            }
          }
          if (!found) {
            throw new LibraryServiceError('IMPORT_APPLY_FAILED', {
              reason: 'NAME_NOT_SUPPORTED',
            });
          }
        }
        mkdirSync(path.dirname(destination), { recursive: true });
        copyFileSync(entry.sourcePath, destination, constants.COPYFILE_EXCL);
        written.push(relativeDestination);
        if (input.moveSourceFiles) movedEntries.push({ entry: { ...entry, clipboardMoveSource: entry.sourcePath }, destination });
        occupied.add(portablePathIdentity(relativeDestination));
      }
    } catch (error) {
      for (const relativePath of written.reverse()) {
        rmSync(
          path.join(folder.absolute_root_path, ...relativePath.split('/')),
          { force: true },
        );
      }
      throw serviceError(error, 'IMPORT_APPLY_FAILED');
    }

    // 只注册本次写入的文件，避免 refreshManagedAssets 全量枚举所有链接文件夹
    // 导致的导入缓慢（Serpent-f6f779）。
    const registeredIds = this.registerWrittenLinkedAssets(
      openLibrary,
      input.linkedFolderId,
      folder.absolute_root_path,
      written,
    );
    const assets = this.listAssetSummariesByIds(openLibrary, registeredIds);
    let sourceRetainedCount = 0;
    if (assets.length === written.length) {
      for (const item of movedEntries) {
        if (!this.finishClipboardMoveSource(item.entry, item.destination)) sourceRetainedCount += 1;
      }
    } else sourceRetainedCount = movedEntries.length;
    if (!input.suppressImportedEvent && assets.length > 0) {
      this.emitAssetsImported(
        input.libraryId,
        assets.map((asset) => asset.assetId),
        input.importSource ?? 'file-import',
        input.targetFolderId ?? input.linkedFolderId,
      );
    }
    return {
      ...(input.moveSourceFiles ? { pasteAction: 'move' as const } : {}),
      ...(sourceRetainedCount ? { sourceRetainedCount } : {}),
      importedCount: assets.length,
      fileCount: assets.length,
      assetCount: assets.length,
      skippedCount: Math.max(0, entries.length - assets.length),
      replacedCount: 0,
      assets,
    };
  },

  /**
   * 直接把新写入链接目录的文件注册为链接资产，替代全库 refreshManagedAssets。
   * 写入路径（importPathsIntoLinkedFolder / copyAssetsToLinkedFolder）原先调用
   * refreshManagedAssets(libraryId) 全量枚举所有链接文件夹来注册新增文件——链接
   * 文件夹大时导入明显变慢。这里按 importFolderAsLinked 的注册模式（INSERT
   * assets + revisions）只登记本次写入的文件；content_fingerprint 留待后续
   * 自然 reconciliation 计算，与 importFolderAsLinked 初始索引行为一致。
   */
    registerWrittenLinkedAssets(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    linkedFolderId: string,
    absoluteRootPath: string,
    writtenRelativePaths: readonly string[],
    replacements?: ReadonlySet<string>,
  ): string[] {
    if (writtenRelativePaths.length === 0) return [];
    const registeredIds: string[] = [];
    const now = new Date().toISOString();
    const insertAsset = openLibrary.connection.prepare(
      `INSERT INTO assets
         (asset_id, location_kind, managed_folder_id, linked_folder_id, relative_file_path,
          path_identity, current_revision_id, availability, source_device, source_inode,
          created_at, updated_at)
       VALUES (?, 'linked', NULL, ?, ?, ?, NULL, 'available', ?, ?, ?, ?)`,
    );
    const existing = replacements?.size ? openLibrary.connection.prepare(
      `SELECT asset_id, current_revision_id FROM assets
         WHERE location_kind = 'linked' AND linked_folder_id = ?
           AND path_identity = ? AND deleted_at IS NULL`,
    ) : null;
    const invalidate = existing ? openLibrary.connection.prepare(
      'UPDATE revision_artifacts SET invalidated_at = ? WHERE revision_id = ? AND invalidated_at IS NULL',
    ) : null;
    const insertRevision = openLibrary.connection.prepare(
      `INSERT INTO revisions
         (revision_id, asset_id, parent_revision_id, byte_size, modified_at,
          original_filename, origin, accepted_at)
       VALUES (?, ?, ?, ?, ?, ?, 'import', ?)`,
    );
    const setCurrentRevision = openLibrary.connection.prepare(
      `UPDATE assets SET current_revision_id = ?, updated_at = ?, availability = 'available',
         source_device = ?, source_inode = ? WHERE asset_id = ?`,
    );
    // transaction() 返回可调用包装，必须立即调用（与 importFolderAsLinked 一致）。
    openLibrary.connection.transaction(() => {
      for (const relativePath of writtenRelativePaths) {
        const absolute = path.join(absoluteRootPath, ...relativePath.split('/'));
        let stat: Stats;
        try {
          stat = lstatSync(absolute);
        } catch {
          if (replacements) throw new LibraryServiceError('ASSET_STATE_CONFLICT');
          continue;
        }
        if (!stat.isFile() || stat.isSymbolicLink()) {
          if (replacements) throw new LibraryServiceError('ASSET_STATE_CONFLICT');
          continue;
        }
        const previous = replacements?.has(relativePath)
          ? existing?.get(linkedFolderId, portablePathIdentity(relativePath)) as { asset_id: string; current_revision_id: string | null } | undefined
          : undefined;
        const assetId = previous?.asset_id ?? randomUUID();
        const revisionId = randomUUID();
        if (previous) {
          this.assertAssetsNotExplicitlyIgnored(openLibrary, [assetId]);
          invalidate?.run(now, previous.current_revision_id);
        } else {
          insertAsset.run(assetId, linkedFolderId, relativePath, portablePathIdentity(relativePath),
            String(stat.dev), String(stat.ino), now, now);
        }
        insertRevision.run(
          revisionId,
          assetId,
          previous?.current_revision_id ?? null,
          stat.size,
          stat.mtime.toISOString(),
          path.posix.basename(relativePath),
          now,
        );
        setCurrentRevision.run(revisionId, now, String(stat.dev), String(stat.ino), assetId);
        this.syncAssetSearchContent(openLibrary.connection, assetId);
        registeredIds.push(assetId);
      }
    })();
    return registeredIds;
  },

  linkedFolderRowForImport(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    folderId: string | undefined,
  ): { folder_id: string; absolute_root_path: string; status: string; relative_path: string } | null {
    if (!folderId) return null;
    const virtual = parseLinkedVirtualFolderId(folderId);
    const rootId = virtual?.linkedFolderId ?? folderId;
    const row = openLibrary.connection
      .prepare(
        `SELECT folder_id, absolute_root_path, status
           FROM linked_folders
          WHERE folder_id = ? AND library_id = ?`,
      )
      .get(rootId, openLibrary.summary.libraryId) as
      | { folder_id: string; absolute_root_path: string; status: string }
      | undefined;
    return row ? { ...row, relative_path: virtual?.relativePath ?? '' } : null;
  },
};
