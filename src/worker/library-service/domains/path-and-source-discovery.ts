import { type EagleImportedMetadata, type ExistingDestination, type ImportSourceEntry, LibraryServiceError, type ManagedFolderRow, type OpenLibrary } from '../infra/domain-models-and-errors';
import { sqliteAllInChunks } from '../../sqlite-in';
import { createHash } from 'node:crypto';
import { copyFileExclusive, directoryBirthNs, hasErrorCode, isMissingPathError, isUnreadablePathError, realFileExists, runSharpDecoder, sameSourceSnapshot, sourceChanged, sourceDeviceHint, sourceHostDeviceHint, sourceSnapshot, unsupportedSourceEntry } from '../infra/process-and-fs-runtime';
import path from 'node:path';
import { normalizeAbsolutePath, normalizeAssetFileBaseName, normalizeRelativeAssetPath, portablePathIdentity, portablePathSegmentIdentity } from '../../library-rules';
import { accessSync, type BigIntStats, closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { createAutomationFilePlanHash } from '../../../shared/automation-file-plan';
import { type PublicErrorReason, publicReasonFromError } from '../../../shared/protocol/errors';
import { lstat as lstatAsync, realpath as realpathAsync } from 'node:fs/promises';
import { columnsFor } from '../../lenient-columns';
import { copyAndHashOpenedSourceToStage, type SinglePassStageCopyResult } from '../../import-pipeline-fastpath';
import { discoverSelectedImageSequenceFrames } from '../../image-sequence-import-discovery';
import { isDefaultIgnoredAssetEntry, requireSharp } from '../infra/media-and-url-utils';
import { DEFAULT_IMAGE_SEQUENCE_FPS, formatImageSequenceDisplayName, type ImageSequenceFrameCandidate } from '../../../shared/image-sequence';
import { isSkippableImportSourceFailure, type SkippedImportSource, skippedImportSourceFromError } from '../../import-source-failure';
import { ONLINE_SHORTCUT_IMPORT_EXTENSIONS } from '../../../shared/media-formats';
import { convertShortcutBufferToOnlineDescriptor } from '../../online/online-worker-helpers';
import type { ImageSequenceImportOffer } from '../../../shared/protocol/responses';
import type { ImportDestinationDirectoryCache } from '../../import-destination-directory-cache';
import type { LibraryServiceHost } from '../service-host';

export interface PathDiscoveryPublic {
  previewAutomationFileOperation(input: {
    libraryId: string;
    operation: 'trash' | 'replace-content' | 'move' | 'copy' | 'rename-file' | 'rename-files' | 'copy' | 'restore-if-original-vacant';
    assetIds: string[];
    newBaseName?: string;
    newFileName?: string;
    renameItems?: Array<{ assetId: string; newBaseName: string }>;
    targetFolderId?: string | null;
    conflictStrategy?: 'keep-both' | 'replace' | 'skip';
  }): {
    libraryId: string;
    operation: 'trash' | 'replace-content' | 'move' | 'copy' | 'rename-file' | 'rename-files' | 'copy' | 'restore-if-original-vacant';
    planHash: string;
    changeSequence: number;
    targetCount: number;
    executableCount: number;
    blockedCount: number;
    conflictCount: number;
    undoSupported: boolean;
    assetStates: Array<{ assetId: string; stateToken: string }>;
  };
  validateAutomationFileOperationPlan(input: {
    libraryId: string;
    operation: 'trash' | 'replace-content' | 'move' | 'copy' | 'rename-file' | 'rename-files' | 'copy' | 'restore-if-original-vacant';
    assetIds: string[];
    newBaseName?: string;
    newFileName?: string;
    renameItems?: Array<{ assetId: string; newBaseName: string }>;
    targetFolderId?: string | null;
    conflictStrategy?: 'keep-both' | 'replace' | 'skip';
    expectedChangeSequence: number;
    planHash: string;
    assetStates: Array<{ assetId: string; stateToken: string }>;
  }): void;
  probeImageSequenceImportOffer(input: {
    libraryId: string;
    targetFolderId?: string;
    targetCollectionId?: string;
    sourcePaths: string[];
  }): Promise<ImageSequenceImportOffer | null>;
}

export interface PathDiscoveryInternal {
  automationAssetStateToken(row: {
    asset_id: string;
    current_revision_id: string;
    relative_file_path: string;
    deleted_at: string | null;
    availability: 'available' | 'missing';
    location_kind: 'managed' | 'linked';
  }): string;
  folderPath(openLibrary: OpenLibrary, relativePath: string): string;
  linkedRootAvailability(absoluteRootPath: string): | {
        available: true;
        deviceHint: string;
        legacyInodeHint: string;
        legacyHostDeviceHint?: string;
        legacyDeviceHint?: string;
      }
    | { available: false; reason: PublicErrorReason };
  linkedRootIsGone(absoluteRootPath: string): boolean;
  linkedAssetPath(openLibrary: OpenLibrary, linkedFolderId: string | null, relativeFilePath: string): string;
  folderPathAsync(openLibrary: OpenLibrary, relativePath: string): Promise<string>;
  linkedAssetPathAsync(openLibrary: OpenLibrary, linkedFolderId: string | null, relativeFilePath: string): Promise<string>;
  portableDiskDestination(openLibrary: OpenLibrary, relativePath: string, directoryCache?: ImportDestinationDirectoryCache, options?: { validateMissingSegments?: boolean; snapshotFile?: boolean }): ExistingDestination | undefined;
  managedDestinationIndex(openLibrary: OpenLibrary): Map<string, ExistingDestination>;
  lookupImportDestination(openLibrary: OpenLibrary, relativePath: string, index: Map<string, ExistingDestination> | undefined, directoryCache?: ImportDestinationDirectoryCache, options?: { validateMissingSegments?: boolean }): ExistingDestination | undefined;
  assetsPath(openLibrary: OpenLibrary): string;
  targetFolder(openLibrary: OpenLibrary, folderId?: string): ManagedFolderRow | undefined;
  copySourceSnapshot(entry: ImportSourceEntry, stagedPath: string, options?: {
      bulk?: boolean;
      computeHashes?: boolean;
      probeImageDimensions?: boolean;
      fsyncStage?: boolean;
    }): number;
  copySourceSnapshotDetailed(entry: ImportSourceEntry, stagedPath: string, options?: {
      bulk?: boolean;
      computeHashes?: boolean;
      probeImageDimensions?: boolean;
      fsyncStage?: boolean;
    }): SinglePassStageCopyResult;
  expandImageSequenceSourcePaths(sourcePaths: readonly string[]): string[];
  enumerateImportSources(input: {
    sourceKind: 'files' | 'folder';
    sourcePaths: string[];
    targetPrefix: string;
    expandImageSequences?: boolean;
    sourcePageUrl?: string;
  }): { directories: string[]; entries: ImportSourceEntry[]; skipped: SkippedImportSource[] };
  persistEagleImportedMetadata(openLibrary: OpenLibrary, assetId: string, metadata: EagleImportedMetadata, now: string, collectionNextPosition?: Map<string, number>): void;
}

export const pathDiscoveryDomain: PathDiscoveryPublic & PathDiscoveryInternal & ThisType<LibraryServiceHost> = {
  /**
   * Side-effect-free preflight for an Automation Gateway file-operation plan.
   * The result contains only opaque state tokens; source paths and filenames
   * remain inside the Worker. The execution command later validates both the
   * durable change sequence and every token before touching the filesystem.
   */
    previewAutomationFileOperation(this: LibraryServiceHost, input: {
    libraryId: string;
    operation: 'trash' | 'replace-content' | 'move' | 'copy' | 'rename-file' | 'rename-files' | 'copy' | 'restore-if-original-vacant';
    assetIds: string[];
    newBaseName?: string;
    newFileName?: string;
    renameItems?: Array<{ assetId: string; newBaseName: string }>;
    targetFolderId?: string | null;
    conflictStrategy?: 'keep-both' | 'replace' | 'skip';
  }): {
    libraryId: string;
    operation: 'trash' | 'replace-content' | 'move' | 'copy' | 'rename-file' | 'rename-files' | 'copy' | 'restore-if-original-vacant';
    planHash: string;
    changeSequence: number;
    targetCount: number;
    executableCount: number;
    blockedCount: number;
    conflictCount: number;
    undoSupported: boolean;
    assetStates: Array<{ assetId: string; stateToken: string }>;
  } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    if (input.assetIds.length === 0 || new Set(input.assetIds).size !== input.assetIds.length) {
      throw new LibraryServiceError('INVALID_SELECTION');
    }
    if (input.operation === 'move' || input.operation === 'copy') {
      // Validate target folder exists when moving into a non-root folder.
      if (input.targetFolderId) {
        const folder = openLibrary.connection.prepare(
          'SELECT folder_id FROM managed_folders WHERE folder_id = ?',
        ).get(input.targetFolderId);
        if (!folder) throw new LibraryServiceError('INVALID_SELECTION');
      }
    }
    const rows = sqliteAllInChunks<string, {
      asset_id: string;
      current_revision_id: string;
      relative_file_path: string;
      deleted_at: string | null;
      availability: 'available' | 'missing';
      location_kind: 'managed' | 'linked';
      linked_folder_id: string | null;
    }>({
      connection: openLibrary.connection,
      values: input.assetIds,
      buildSql: (placeholders) =>
        `SELECT asset_id, current_revision_id, relative_file_path, deleted_at,
                availability, location_kind, linked_folder_id
           FROM assets
          WHERE asset_id IN (${placeholders})`,
    });
    const rowById = new Map(rows.map((row) => [row.asset_id, row]));
    const assetStates: Array<{ assetId: string; stateToken: string }> = [];
    const resolutionFacts: Array<{
      assetId: string;
      outcome: 'execute' | 'blocked' | 'no-op';
      destination?: string;
      conflict?: boolean;
    }> = [];
    let executableCount = 0;
    let conflictCount = 0;
    const plannedDestinations = new Set<string>();
    const selectedIds = new Set(input.assetIds);
    const moveStrategy = input.conflictStrategy ?? 'keep-both';
    const renameItems = new Map(
      (input.renameItems ?? []).map((item) => [item.assetId, item.newBaseName]),
    );
    for (const assetId of input.assetIds) {
      const row = rowById.get(assetId);
      if (!row) {
        assetStates.push({
          assetId,
          stateToken: createHash('sha256').update(`missing:${assetId}`, 'utf8').digest('hex'),
        });
        resolutionFacts.push({ assetId, outcome: 'blocked' });
        continue;
      }
      assetStates.push({
        assetId,
        stateToken: this.automationAssetStateToken(row),
      });
      let outcome: 'execute' | 'blocked' | 'no-op' = 'blocked';
      let destination: string | undefined;
      let hasConflict = false;
      if (input.operation === 'trash') {
        if (row.location_kind === 'managed' && row.deleted_at === null) outcome = 'execute';
      } else if (input.operation === 'replace-content') {
        if (
          row.deleted_at === null
          && row.availability === 'available'
        ) {
          if (row.location_kind === 'linked') {
            const linkedFolder = openLibrary.connection
              .prepare('SELECT absolute_root_path, status FROM linked_folders WHERE folder_id = ?')
              .get(row.linked_folder_id) as {
                absolute_root_path: string;
                status: 'available' | 'offline';
              } | undefined;
            if (
              linkedFolder
              && linkedFolder.status === 'available'
              && !this.linkedRootIsGone(linkedFolder.absolute_root_path)
            ) {
              outcome = 'execute';
            }
          } else if (row.location_kind === 'managed') {
            outcome = 'execute';
          }
        }
      } else if (input.operation === 'restore-if-original-vacant') {
        if (row.location_kind === 'managed' && row.deleted_at !== null) outcome = 'execute';
      } else if (input.operation === 'copy') {
        const copyable = row.deleted_at === null && row.availability === 'available';
        if (copyable) {
          const sourcePath = row.location_kind === 'managed'
            ? this.folderPath(openLibrary, row.relative_file_path)
            : this.linkedAssetPath(openLibrary, row.linked_folder_id, row.relative_file_path);
          if (!realFileExists(sourcePath)) {
            resolutionFacts.push({ assetId, outcome: 'blocked' });
            continue;
          }
          const targetPrefix = input.targetFolderId
            ? (openLibrary.connection.prepare('SELECT relative_path FROM managed_folders WHERE folder_id = ?')
              .get(input.targetFolderId) as { relative_path: string } | undefined)?.relative_path ?? ''
            : '';
          const filename = path.posix.basename(row.relative_file_path);
          destination = targetPrefix ? path.posix.join(targetPrefix, filename) : filename;
          let identity = portablePathIdentity(destination);
          const samePath = row.location_kind === 'managed' && identity === portablePathIdentity(row.relative_file_path);
          const conflict = samePath
            ? { assetId: row.asset_id }
            : this.managedMoveConflict(openLibrary, 'automation-plan', String(resolutionFacts.length), destination, '');
          const batchConflict = plannedDestinations.has(identity) || samePath;
          if (conflict || batchConflict) {
            hasConflict = true;
            conflictCount += 1;
            if (moveStrategy === 'skip') {
              outcome = 'blocked';
            } else if (moveStrategy === 'keep-both' || batchConflict) {
              destination = this.availableMoveDestination(openLibrary, destination, plannedDestinations);
              identity = portablePathIdentity(destination);
              plannedDestinations.add(identity);
              outcome = 'execute';
            } else {
              plannedDestinations.add(identity);
              outcome = 'execute';
            }
          } else {
            plannedDestinations.add(identity);
            outcome = 'execute';
          }
        }
      } else if (input.operation === 'move') {
        const movable = row.location_kind === 'managed'
          && row.deleted_at === null
          && row.availability === 'available';
        if (movable) {
          if (!realFileExists(this.folderPath(openLibrary, row.relative_file_path))) {
            resolutionFacts.push({ assetId, outcome: 'blocked' });
            continue;
          }
          const targetPrefix = input.targetFolderId
            ? (openLibrary.connection.prepare('SELECT relative_path FROM managed_folders WHERE folder_id = ?')
              .get(input.targetFolderId) as { relative_path: string } | undefined)?.relative_path ?? ''
            : '';
          const filename = path.posix.basename(row.relative_file_path);
          destination = targetPrefix ? path.posix.join(targetPrefix, filename) : filename;
          let identity = portablePathIdentity(destination);
          if (identity === portablePathIdentity(row.relative_file_path)) {
            plannedDestinations.add(identity);
            outcome = 'no-op';
          } else {
            const conflict = this.managedMoveConflict(
              openLibrary,
              'automation-plan',
              String(resolutionFacts.length),
              destination,
              assetId,
            );
            const selectedConflict = conflict?.assetId ? selectedIds.has(conflict.assetId) : false;
            const batchConflict = plannedDestinations.has(identity) || selectedConflict;
            if (conflict || batchConflict) {
              hasConflict = true;
              conflictCount += 1;
              if (moveStrategy === 'skip') {
                outcome = 'blocked';
              } else if (moveStrategy === 'keep-both' || batchConflict) {
                destination = this.availableMoveDestination(openLibrary, destination, plannedDestinations);
                identity = portablePathIdentity(destination);
                plannedDestinations.add(identity);
                outcome = 'execute';
              } else {
                plannedDestinations.add(identity);
                outcome = 'execute';
              }
            } else {
              plannedDestinations.add(identity);
              outcome = 'execute';
            }
          }
        }
      } else if (input.operation === 'rename-file' || input.operation === 'rename-files') {
        const requestedBaseName = input.operation === 'rename-file'
          ? input.newBaseName
          : renameItems.get(assetId);
        const requestedFileName = input.operation === 'rename-file'
          ? input.newFileName
          : undefined;
        if (
          row.deleted_at === null
          && row.availability === 'available'
          && (requestedBaseName !== undefined || requestedFileName !== undefined)
        ) {
          try {
            const currentFileName = path.posix.basename(row.relative_file_path);
            const extension = path.posix.extname(currentFileName);
            const newFileName = requestedFileName !== undefined
              ? normalizeAssetFileBaseName(requestedFileName)
              : `${normalizeAssetFileBaseName(requestedBaseName!)}${extension}`;
            const currentDirectory = path.posix.dirname(row.relative_file_path);
            destination = currentDirectory === '.'
              ? newFileName
              : path.posix.join(currentDirectory, newFileName);
            if (Buffer.byteLength(newFileName, 'utf8') > 255) throw new Error('filename too long');
            if (newFileName === currentFileName) {
              outcome = 'no-op';
            } else {
              const newIdentity = portablePathIdentity(destination);
              const dbConflict = row.location_kind === 'managed'
                ? openLibrary.connection.prepare(
                  `SELECT asset_id FROM assets
                    WHERE path_identity = ? AND location_kind = 'managed'
                      AND deleted_at IS NULL AND asset_id != ?`,
                ).get(newIdentity, row.asset_id)
                : openLibrary.connection.prepare(
                  `SELECT asset_id FROM assets
                    WHERE linked_folder_id = ? AND path_identity = ?
                      AND location_kind = 'linked' AND deleted_at IS NULL AND asset_id != ?`,
                ).get(row.linked_folder_id, newIdentity, row.asset_id);
              const sourcePath = row.location_kind === 'managed'
                ? this.folderPath(openLibrary, row.relative_file_path)
                : this.linkedAssetPath(openLibrary, row.linked_folder_id, row.relative_file_path);
              if (!realFileExists(sourcePath)) throw new Error('source missing');
              let diskConflict = false;
              try {
                const entries = readdirSync(path.dirname(sourcePath), { withFileTypes: true });
                const targetSegmentIdentity = portablePathSegmentIdentity(newFileName);
                diskConflict = entries.some((entry) => (
                  entry.name !== currentFileName
                  && portablePathSegmentIdentity(entry.name) === targetSegmentIdentity
                ));
              } catch {
                diskConflict = true;
              }
              hasConflict = Boolean(dbConflict) || diskConflict;
              if (hasConflict) {
                conflictCount += 1;
              } else {
                outcome = 'execute';
              }
            }
          } catch {
            outcome = 'blocked';
          }
        }
      }
      if (outcome === 'execute' || outcome === 'no-op') executableCount += 1;
      resolutionFacts.push({
        assetId,
        outcome,
        ...(destination === undefined ? {} : { destination }),
        ...(hasConflict ? { conflict: true } : {}),
      });
    }
    const changeSequence = this.getChangeSequence(input.libraryId);
    return {
      libraryId: input.libraryId,
      operation: input.operation,
      planHash: createAutomationFilePlanHash({
        operation: input.operation,
        assetIds: input.assetIds,
        ...(input.targetFolderId === undefined ? {} : { targetFolderId: input.targetFolderId }),
        ...(input.newBaseName === undefined ? {} : { newBaseName: input.newBaseName }),
        ...(input.renameItems === undefined ? {} : { renameItems: input.renameItems }),
        ...(input.conflictStrategy === undefined ? {} : { conflictStrategy: input.conflictStrategy }),
        expectedChangeSequence: changeSequence,
        assetStates,
        resolutionFacts,
      }),
      changeSequence,
      targetCount: input.assetIds.length,
      executableCount,
      blockedCount: resolutionFacts.filter((fact) => fact.outcome === 'blocked').length,
      conflictCount,
      undoSupported: input.operation === 'trash' || input.operation === 'move',
      assetStates,
    };
  },

  validateAutomationFileOperationPlan(this: LibraryServiceHost, input: {
    libraryId: string;
    operation: 'trash' | 'replace-content' | 'move' | 'copy' | 'rename-file' | 'rename-files' | 'copy' | 'restore-if-original-vacant';
    assetIds: string[];
    newBaseName?: string;
    newFileName?: string;
    renameItems?: Array<{ assetId: string; newBaseName: string }>;
    targetFolderId?: string | null;
    conflictStrategy?: 'keep-both' | 'replace' | 'skip';
    expectedChangeSequence: number;
    planHash: string;
    assetStates: Array<{ assetId: string; stateToken: string }>;
  }): void {
    const assetStateIds = input.assetStates.map((state) => state.assetId);
    if (input.assetIds.length === 0
      || input.assetIds.some((assetId) => assetId.length === 0)
      || new Set(input.assetIds).size !== input.assetIds.length
      || input.assetStates.length !== input.assetIds.length
      || new Set(assetStateIds).size !== assetStateIds.length
      || assetStateIds.some((assetId) => !input.assetIds.includes(assetId))) {
      throw new LibraryServiceError('AUTOMATION_FILE_PLAN_INVALID');
    }
    const plan = this.previewAutomationFileOperation({
      libraryId: input.libraryId,
      operation: input.operation,
      assetIds: input.assetIds,
      ...(input.newBaseName === undefined ? {} : { newBaseName: input.newBaseName }),
      ...(input.newFileName === undefined ? {} : { newFileName: input.newFileName }),
      ...(input.renameItems === undefined ? {} : { renameItems: input.renameItems }),
      ...(input.targetFolderId === undefined ? {} : { targetFolderId: input.targetFolderId }),
      ...(input.conflictStrategy === undefined ? {} : { conflictStrategy: input.conflictStrategy }),
    });
    if (plan.changeSequence !== input.expectedChangeSequence
      || plan.planHash !== input.planHash
      || plan.assetStates.some((state, index) => (
        state.assetId !== input.assetStates[index]?.assetId
        || state.stateToken !== input.assetStates[index]?.stateToken
      ))) {
      throw new LibraryServiceError('VERSION_CONFLICT', {
        currentEntityVersion: plan.changeSequence,
      });
    }
  },

  automationAssetStateToken(this: LibraryServiceHost, row: {
    asset_id: string;
    current_revision_id: string;
    relative_file_path: string;
    deleted_at: string | null;
    availability: 'available' | 'missing';
    location_kind: 'managed' | 'linked';
  }): string {
    return createHash('sha256').update(JSON.stringify([
      row.asset_id,
      row.current_revision_id,
      row.relative_file_path,
      row.deleted_at,
      row.availability,
      row.location_kind,
    ]), 'utf8').digest('hex');
  },

  folderPath(this: LibraryServiceHost, openLibrary: OpenLibrary, relativePath: string): string {
    const assetsPath = path.join(openLibrary.summary.libraryPath, 'Assets');
    const assetsStat = lstatSync(assetsPath);
    if (!assetsStat.isDirectory() || assetsStat.isSymbolicLink()) {
      throw new LibraryServiceError('INVALID_LIBRARY_PATH');
    }
    const targetPath = path.resolve(assetsPath, ...relativePath.split('/'));
    const relation = path.relative(assetsPath, targetPath);
    if (relation === '' || relation.startsWith(`..${path.sep}`) || path.isAbsolute(relation)) {
      throw new LibraryServiceError('INVALID_LIBRARY_PATH');
    }
    let cursor = assetsPath;
    for (const component of relation.split(path.sep)) {
      cursor = path.join(cursor, component);
      try {
        if (lstatSync(cursor).isSymbolicLink()) {
          throw new LibraryServiceError('INVALID_LIBRARY_PATH');
        }
      } catch (error) {
        if (error instanceof LibraryServiceError) throw error;
        if (isUnreadablePathError(error)) break;
        throw new LibraryServiceError('INVALID_LIBRARY_PATH', { cause: error });
      }
    }
    return targetPath;
  },

  linkedRootAvailability(this: LibraryServiceHost, 
    absoluteRootPath: string,
  ):
    | {
        available: true;
        deviceHint: string;
        legacyInodeHint: string;
        legacyHostDeviceHint?: string;
        legacyDeviceHint?: string;
      }
    | { available: false; reason: PublicErrorReason } {
    const lstat = this.options.linkedRootLstat
      ?? ((rootPath: string) => lstatSync(rootPath, { bigint: true }));
    const access = this.options.linkedRootAccess ?? ((rootPath: string) => {
      accessSync(rootPath, constants.R_OK | constants.X_OK);
    });
    try {
      const entry = lstat(absoluteRootPath);
      if (entry.isSymbolicLink()) {
        return { available: false, reason: 'SYMBOLIC_LINK_NOT_ALLOWED' };
      }
      if (!entry.isDirectory()) {
        return { available: false, reason: 'UNSUPPORTED_FILE_ENTRY' };
      }
      // Windows delete-pending: a just-removed tree can leave a directory
      // entry that lstat still sees but that rejects every access with EPERM
      // until the last open handle closes. POSIX reports ENOENT at the lstat
      // above, so only Windows needs this second check — without it the
      // refresh falls through to enumeration and crashes on the EPERM.
      access(absoluteRootPath);
      const device =
        typeof entry.dev === 'number' || typeof entry.dev === 'bigint'
          ? entry.dev
          : 'unknown';
      const inode =
        typeof entry.ino === 'number' || typeof entry.ino === 'bigint'
          ? entry.ino
          : 'unknown';
      const birthNs = directoryBirthNs(entry);
      return {
        available: true,
        deviceHint: sourceDeviceHint(device, inode, birthNs),
        legacyInodeHint: sourceDeviceHint(device, inode),
        ...(device === 'unknown'
          ? {}
          : { legacyHostDeviceHint: sourceHostDeviceHint(device) }),
        ...(device === 'unknown' ? {} : { legacyDeviceHint: String(device) }),
      };
    } catch (error) {
      const code =
        typeof error === 'object' && error !== null && 'code' in error &&
        typeof error.code === 'string'
          ? error.code
          : undefined;
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        return { available: false, reason: 'LINKED_FOLDER_NOT_FOUND' };
      }
      if (code === 'EIO') {
        return { available: false, reason: 'IO_ERROR' };
      }
      if (
        code === 'ENODEV' || code === 'ESTALE' || code === 'ECONNRESET' ||
        code === 'ENETUNREACH' || code === 'EHOSTUNREACH'
      ) {
        return {
          available: false,
          reason: 'LINKED_FOLDER_NETWORK_DISCONNECTED',
        };
      }
      return {
        available: false,
        reason: publicReasonFromError(error) ?? 'IO_ERROR',
      };
    }
  },

  linkedRootIsGone(this: LibraryServiceHost, absoluteRootPath: string): boolean {
    return !this.linkedRootAvailability(absoluteRootPath).available;
  },

  linkedAssetPath(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    linkedFolderId: string | null,
    relativeFilePath: string,
  ): string {
    if (!linkedFolderId) throw new LibraryServiceError('LIBRARY_CORRUPT');
    const folder = openLibrary.connection
      .prepare('SELECT absolute_root_path FROM linked_folders WHERE folder_id = ?')
      .get(linkedFolderId) as { absolute_root_path: string } | undefined;
    if (!folder) throw new LibraryServiceError('LIBRARY_CORRUPT');
    // If the root is gone, replaced, or replaced by a symlink, return a path that
    // will stat as missing so the asset reconciles to 'missing' rather than
    // aborting the refresh. A later slice flips the whole folder to 'offline'.
    let rootPath: string;
    try {
      const rootEntry = lstatSync(folder.absolute_root_path);
      if (rootEntry.isSymbolicLink() || !rootEntry.isDirectory()) {
        return path.join(folder.absolute_root_path, ...relativeFilePath.split('/'));
      }
      rootPath = realpathSync(folder.absolute_root_path);
    } catch {
      return path.join(folder.absolute_root_path, ...relativeFilePath.split('/'));
    }
    const targetPath = path.resolve(rootPath, ...relativeFilePath.split('/'));
    const relation = path.relative(rootPath, targetPath);
    if (relation === '' || relation.startsWith(`..${path.sep}`) || path.isAbsolute(relation)) {
      throw new LibraryServiceError('INVALID_LIBRARY_PATH');
    }
    let cursor = rootPath;
    for (const component of relation.split(path.sep)) {
      cursor = path.join(cursor, component);
      try {
        if (lstatSync(cursor).isSymbolicLink()) {
          throw new LibraryServiceError('INVALID_LIBRARY_PATH');
        }
      } catch (error) {
        if (error instanceof LibraryServiceError) throw error;
        if (isUnreadablePathError(error)) break;
        throw new LibraryServiceError('INVALID_LIBRARY_PATH', { cause: error });
      }
    }
    return targetPath;
  },

  async folderPathAsync(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    relativePath: string,
  ): Promise<string> {
    const assetsPath = path.join(openLibrary.summary.libraryPath, 'Assets');
    const assetsStat = await lstatAsync(assetsPath);
    if (!assetsStat.isDirectory() || assetsStat.isSymbolicLink()) {
      throw new LibraryServiceError('INVALID_LIBRARY_PATH');
    }
    const targetPath = path.resolve(assetsPath, ...relativePath.split('/'));
    const relation = path.relative(assetsPath, targetPath);
    if (relation === '' || relation.startsWith(`..${path.sep}`) || path.isAbsolute(relation)) {
      throw new LibraryServiceError('INVALID_LIBRARY_PATH');
    }
    let cursor = assetsPath;
    for (const component of relation.split(path.sep)) {
      cursor = path.join(cursor, component);
      try {
        if ((await lstatAsync(cursor)).isSymbolicLink()) {
          throw new LibraryServiceError('INVALID_LIBRARY_PATH');
        }
      } catch (error) {
        if (error instanceof LibraryServiceError) throw error;
        if (isUnreadablePathError(error)) break;
        throw new LibraryServiceError('INVALID_LIBRARY_PATH', { cause: error });
      }
    }
    return targetPath;
  },

  async linkedAssetPathAsync(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    linkedFolderId: string | null,
    relativeFilePath: string,
  ): Promise<string> {
    if (!linkedFolderId) throw new LibraryServiceError('LIBRARY_CORRUPT');
    const folder = openLibrary.connection
      .prepare('SELECT absolute_root_path FROM linked_folders WHERE folder_id = ?')
      .get(linkedFolderId) as { absolute_root_path: string } | undefined;
    if (!folder) throw new LibraryServiceError('LIBRARY_CORRUPT');

    let rootPath: string;
    try {
      const rootEntry = await lstatAsync(folder.absolute_root_path);
      if (rootEntry.isSymbolicLink() || !rootEntry.isDirectory()) {
        return path.join(folder.absolute_root_path, ...relativeFilePath.split('/'));
      }
      rootPath = await realpathAsync(folder.absolute_root_path);
    } catch {
      return path.join(folder.absolute_root_path, ...relativeFilePath.split('/'));
    }
    const targetPath = path.resolve(rootPath, ...relativeFilePath.split('/'));
    const relation = path.relative(rootPath, targetPath);
    if (relation === '' || relation.startsWith(`..${path.sep}`) || path.isAbsolute(relation)) {
      throw new LibraryServiceError('INVALID_LIBRARY_PATH');
    }
    let cursor = rootPath;
    for (const component of relation.split(path.sep)) {
      cursor = path.join(cursor, component);
      try {
        if ((await lstatAsync(cursor)).isSymbolicLink()) {
          throw new LibraryServiceError('INVALID_LIBRARY_PATH');
        }
      } catch (error) {
        if (error instanceof LibraryServiceError) throw error;
        if (isUnreadablePathError(error)) break;
        throw new LibraryServiceError('INVALID_LIBRARY_PATH', { cause: error });
      }
    }
    return targetPath;
  },

  portableDiskDestination(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    relativePath: string,
    directoryCache?: ImportDestinationDirectoryCache,
    options: { validateMissingSegments?: boolean; snapshotFile?: boolean } = {},
  ): ExistingDestination | undefined {
    const normalized = normalizeRelativeAssetPath(relativePath);
    const segments = normalized.split('/');
    let cursor = this.assetsPath(openLibrary);
    const actualSegments: string[] = [];

    for (const [index, segment] of segments.entries()) {
      const segmentIdentity = portablePathSegmentIdentity(segment);
      let matches;
      try {
        matches = directoryCache
          ? directoryCache.matches(cursor, segmentIdentity)
          : readdirSync(cursor, { withFileTypes: true }).filter(
              (entry) => portablePathSegmentIdentity(entry.name) === segmentIdentity,
            );
      } catch (error) {
        if (isMissingPathError(error)) return undefined;
        throw error;
      }
      if (matches.length > 1) {
        throw new LibraryServiceError('IMPORT_APPLY_FAILED', {
          reason: 'NAME_NOT_SUPPORTED',
        });
      }
      const match = matches[0];
      if (!match) {
        if (options.validateMissingSegments === false) return undefined;
        // Let the target filesystem, rather than a guessed constant, decide
        // whether this absent component is a valid candidate name.
        const candidatePath = path.join(cursor, segment);
        try {
          (this.options.destinationLstat ?? lstatSync)(candidatePath);
        } catch (error) {
          if (isMissingPathError(error)) return undefined;
          throw error;
        }
        throw new LibraryServiceError('IMPORT_APPLY_FAILED');
      }
      if (match.isSymbolicLink()) {
        throw new LibraryServiceError('INVALID_LIBRARY_PATH');
      }
      actualSegments.push(match.name);
      if (index < segments.length - 1) {
        if (!match.isDirectory()) {
          throw new LibraryServiceError('IMPORT_APPLY_FAILED', {
            reason: 'NAME_NOT_SUPPORTED',
          });
        }
        cursor = path.join(cursor, match.name);
        continue;
      }
      let size = -1;
      let fileVersion: ExistingDestination['fileVersion'];
      if (match.isFile() && options.snapshotFile !== false) {
        const stat = lstatSync(path.join(cursor, match.name));
        size = stat.size;
        fileVersion = {
          ctimeMs: stat.ctimeMs,
          dev: stat.dev,
          ino: stat.ino,
          mtimeMs: stat.mtimeMs,
        };
      }
      return {
        actualRelativePath: actualSegments.join('/'),
        size,
        ...(fileVersion ? { fileVersion } : {}),
      };
    }
    return undefined;
  },

  /**
   * SQLite path_identity lookup for bulk Eagle/Billfish conversion.
   * `portableDiskDestination` readdirs Assets for every file; that becomes
   * the dominant cost long before payload copy on a 20k-item library.
   */
    managedDestinationIndex(this: LibraryServiceHost, openLibrary: OpenLibrary): Map<string, ExistingDestination> {
    const assetColumns = columnsFor(openLibrary.connection, 'assets');
    const filters = ["a.location_kind = 'managed'"];
    if (assetColumns.has('deleted_at')) filters.push('a.deleted_at IS NULL');
    const rows = openLibrary.connection
      .prepare(
        `SELECT a.path_identity AS path_identity,
                a.relative_file_path AS relative_file_path,
                r.byte_size AS byte_size
           FROM assets a
           LEFT JOIN revisions r ON r.revision_id = a.current_revision_id
          WHERE ${filters.join(' AND ')}`,
      )
      .all() as Array<{
        path_identity: string;
        relative_file_path: string;
        byte_size: number | null;
      }>;
    const index = new Map<string, ExistingDestination>();
    for (const row of rows) {
      index.set(row.path_identity, {
        actualRelativePath: row.relative_file_path,
        size: row.byte_size ?? -1,
      });
    }
    return index;
  },

  lookupImportDestination(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    relativePath: string,
    index: Map<string, ExistingDestination> | undefined,
    directoryCache?: ImportDestinationDirectoryCache,
    options: { validateMissingSegments?: boolean } = {},
  ): ExistingDestination | undefined {
    if (index) {
      const indexedDestination = index.get(portablePathIdentity(relativePath));
      if (indexedDestination !== undefined) return indexedDestination;
    }
    return this.portableDiskDestination(
      openLibrary,
      relativePath,
      directoryCache,
      options,
    );
  },

  assetsPath(this: LibraryServiceHost, openLibrary: OpenLibrary): string {
    return path.join(openLibrary.summary.libraryPath, 'Assets');
  },

  targetFolder(this: LibraryServiceHost, openLibrary: OpenLibrary, folderId?: string): ManagedFolderRow | undefined {
    if (!folderId) return undefined;
    const folder = openLibrary.connection
      .prepare(
        'SELECT folder_id, parent_folder_id, name, relative_path, path_identity FROM managed_folders WHERE folder_id = ?',
      )
      .get(folderId) as ManagedFolderRow | undefined;
    if (!folder) throw new LibraryServiceError('FOLDER_NOT_FOUND');
    return folder;
  },

  copySourceSnapshot(this: LibraryServiceHost, 
    entry: ImportSourceEntry,
    stagedPath: string,
    options?: {
      bulk?: boolean;
      computeHashes?: boolean;
      probeImageDimensions?: boolean;
      fsyncStage?: boolean;
    },
  ): number {
    return this.copySourceSnapshotDetailed(entry, stagedPath, options).byteSize;
  },

  copySourceSnapshotDetailed(this: LibraryServiceHost, 
    entry: ImportSourceEntry,
    stagedPath: string,
    options?: {
      bulk?: boolean;
      computeHashes?: boolean;
      probeImageDimensions?: boolean;
      fsyncStage?: boolean;
    },
  ): SinglePassStageCopyResult {
    this.options.beforeSourceSnapshotOpen?.(entry.sourcePath);
    if (options?.bulk === true) {
      copyFileExclusive(entry.sourcePath, stagedPath);
      const byteSize = entry.byteSize;
      if (!Number.isSafeInteger(byteSize) || byteSize < 0) {
        throw sourceChanged();
      }
      return { byteSize };
    }
    const sourceFlags =
      constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW);
    let sourceFd: number | undefined;
    let stageFd: number | undefined;
    try {
      try {
        sourceFd = openSync(entry.sourcePath, sourceFlags);
      } catch (error) {
        if (hasErrorCode(error, 'ELOOP')) {
          throw unsupportedSourceEntry('SYMBOLIC_LINK_NOT_ALLOWED', error);
        }
        throw error;
      }

      const openedStat = fstatSync(sourceFd, { bigint: true });
      let pathStat: BigIntStats;
      try {
        pathStat = lstatSync(entry.sourcePath, { bigint: true });
      } catch (error) {
        throw sourceChanged(error);
      }
      if (pathStat.isSymbolicLink()) {
        throw unsupportedSourceEntry('SYMBOLIC_LINK_NOT_ALLOWED');
      }
      if (!pathStat.isFile() || !openedStat.isFile()) {
        throw unsupportedSourceEntry('UNSUPPORTED_FILE_ENTRY');
      }
      const openedSnapshot = sourceSnapshot(openedStat);
      if (
        !sameSourceSnapshot(entry.sourceSnapshot, openedSnapshot) ||
        !sameSourceSnapshot(sourceSnapshot(pathStat), openedSnapshot)
      ) {
        throw sourceChanged();
      }
      const expectedByteSize = Number(openedSnapshot.size);
      if (!Number.isSafeInteger(expectedByteSize) || expectedByteSize < 0) {
        throw unsupportedSourceEntry('UNSUPPORTED_FILE_ENTRY');
      }

      stageFd = openSync(
        stagedPath,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
        Number(openedStat.mode & 0o777n),
      );
      const copyResult = copyAndHashOpenedSourceToStage({
        sourceFd,
        stageFd,
        expectedFileSize: expectedByteSize,
        computeHashes: options?.computeHashes === true,
        probeImageDimensions: options?.probeImageDimensions === true,
        fsyncStage: options?.fsyncStage ?? true,
      });
      this.options.afterSourceSnapshotCopy?.(entry.sourcePath);

      const finalSourceStat = fstatSync(sourceFd, { bigint: true });
      if (!sameSourceSnapshot(openedSnapshot, sourceSnapshot(finalSourceStat))) {
        throw sourceChanged();
      }
      if (copyResult.byteSize !== expectedByteSize) {
        throw sourceChanged();
      }
      return copyResult;
    } finally {
      if (stageFd !== undefined) closeSync(stageFd);
      if (sourceFd !== undefined) closeSync(sourceFd);
    }
  },

  expandImageSequenceSourcePaths(this: LibraryServiceHost, sourcePaths: readonly string[]): string[] {
    const expanded = new Map<string, string>();
    const selectedPaths: string[] = [];
    const selectedPathSet = new Set<string>();
    for (const rawPath of sourcePaths) {
      let selectedPath: string;
      try {
        selectedPath = normalizeAbsolutePath(rawPath);
      } catch {
        expanded.set(rawPath, rawPath);
        continue;
      }
      expanded.set(selectedPath, selectedPath);
      if (!selectedPathSet.has(selectedPath)) {
        selectedPathSet.add(selectedPath);
        selectedPaths.push(selectedPath);
      }
    }

    const sequencesBySelectedPath = discoverSelectedImageSequenceFrames(selectedPaths);
    for (const selectedPath of selectedPaths) {
      const sequence = sequencesBySelectedPath.get(selectedPath)?.candidate;
      if (!sequence) continue;
      for (const frame of sequence.frames) {
        expanded.set(frame.value, frame.value);
      }
    }
    return [...expanded.values()];
  },

  /**
   * Probe disk siblings for numbered image runs covering the selection.
   * Frames must share one pixel size (sharp metadata). A candidate is offered
   * only when every frame in the numbered run is readable and has the same
   * dimensions; a mismatched frame rejects the complete candidate.
   */
    async probeImageSequenceImportOffer(this: LibraryServiceHost, input: {
    libraryId: string;
    targetFolderId?: string;
    targetCollectionId?: string;
    sourcePaths: string[];
  }): Promise<ImageSequenceImportOffer | null> {
    this.requireOpenLibrary(input.libraryId);

    const selectedPaths: string[] = [];
    const selectedPathSet = new Set<string>();
    for (const rawPath of input.sourcePaths) {
      try {
        const selectedPath = normalizeAbsolutePath(rawPath);
        if (selectedPathSet.has(selectedPath)) continue;
        selectedPathSet.add(selectedPath);
        selectedPaths.push(selectedPath);
      } catch {
        // Invalid selection paths are ignored for probing.
      }
    }
    if (selectedPaths.length === 0) return null;

    const sharp = requireSharp();
    const sequencesBySelectedPath = discoverSelectedImageSequenceFrames(selectedPaths);
    const metadataCache = new Map<string, { width: number; height: number } | null>();
    const sequences: ImageSequenceImportOffer['sequences'] = [];
    const seenRunKeys = new Set<string>();

    const readSize = async (
      absolutePath: string,
    ): Promise<{ width: number; height: number } | null> => {
      if (metadataCache.has(absolutePath)) {
        return metadataCache.get(absolutePath) ?? null;
      }
      try {
        const metadata = await runSharpDecoder(
          undefined,
          'background',
          () => sharp(absolutePath).metadata(),
        );
        const width = metadata.width;
        const height = metadata.height;
        if (
          typeof width !== 'number' ||
          typeof height !== 'number' ||
          !Number.isInteger(width) ||
          !Number.isInteger(height) ||
          width <= 0 ||
          height <= 0
        ) {
          metadataCache.set(absolutePath, null);
          return null;
        }
        const size = { width, height };
        metadataCache.set(absolutePath, size);
        return size;
      } catch {
        metadataCache.set(absolutePath, null);
        return null;
      }
    };

    for (const selectedPath of selectedPaths) {
      const candidate = sequencesBySelectedPath.get(selectedPath)?.candidate;
      if (!candidate) continue;
      const runKey = candidate.frames.map((frame) => frame.value).join('\0');
      if (seenRunKeys.has(runKey)) continue;
      seenRunKeys.add(runKey);

      await Promise.all(
        candidate.frames.map(async (frame) => {
          try {
            await readSize(normalizeAbsolutePath(frame.value));
          } catch {
            // Cached as null inside readSize on failure paths.
          }
        }),
      );

      const referenceSize = await readSize(selectedPath);
      if (!referenceSize) continue;

      const matching: ImageSequenceFrameCandidate[] = [];
      let complete = true;
      for (const frame of candidate.frames) {
        let absolutePath: string;
        try {
          absolutePath = normalizeAbsolutePath(frame.value);
        } catch {
          complete = false;
          continue;
        }
        const size = metadataCache.get(absolutePath);
        if (
          !size ||
          size.width !== referenceSize.width ||
          size.height !== referenceSize.height
        ) {
          complete = false;
          continue;
        }
        matching.push({ ...frame, value: absolutePath });
      }
      if (!complete || matching.length !== candidate.frames.length) continue;
      if (!matching.some((frame) => selectedPathSet.has(frame.value))) continue;
      const firstFrame = matching[0]!.frameNumber;
      const lastFrame = matching.at(-1)!.frameNumber;
      sequences.push({
        displayName: formatImageSequenceDisplayName({
          prefix: candidate.prefix,
          firstFrame,
          lastFrame,
          numberStyle: candidate.numberStyle,
          numericWidth: candidate.numericWidth,
        }),
        extension: candidate.extension,
        firstFrame,
        frameCount: matching.length,
        framePaths: matching.map((frame) => frame.value),
        height: referenceSize.height,
        lastFrame,
        numberStyle: candidate.numberStyle,
        numericWidth: candidate.numericWidth,
        prefix: candidate.prefix,
        width: referenceSize.width,
      });
    }

    if (sequences.length === 0) return null;
    return {
      defaultFps: DEFAULT_IMAGE_SEQUENCE_FPS,
      libraryId: input.libraryId,
      selectedPaths,
      sequences,
      ...(input.targetFolderId ? { targetFolderId: input.targetFolderId } : {}),
      ...(input.targetCollectionId
        ? { targetCollectionId: input.targetCollectionId }
        : {}),
    };
  },

  enumerateImportSources(this: LibraryServiceHost, input: {
    sourceKind: 'files' | 'folder';
    sourcePaths: string[];
    targetPrefix: string;
    expandImageSequences?: boolean;
    sourcePageUrl?: string;
  }): { directories: string[]; entries: ImportSourceEntry[]; skipped: SkippedImportSource[] } {
    const directories = new Set<string>();
    const pathsByIdentity = new Map<string, { kind: 'directory' | 'file'; path: string }>();
    const entries: ImportSourceEntry[] = [];
    const skipped: SkippedImportSource[] = [];
    const recordSkippable = (error: unknown, sourcePath: string): void => {
      if (!isSkippableImportSourceFailure(error)) throw error;
      skipped.push(skippedImportSourceFromError(error, sourcePath));
    };
    const assertSupportedSourceSegment = (segment: string): void => {
      if (path.sep === '/' && segment.includes('\\')) {
        throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
          reason: 'NAME_NOT_SUPPORTED',
        });
      }
    };
    const registerPortablePath = (
      relativePath: string,
      kind: 'directory' | 'file',
    ): void => {
      const identity = portablePathIdentity(relativePath);
      const existing = pathsByIdentity.get(identity);
      if (
        existing &&
        (existing.kind !== kind || (kind === 'directory' && existing.path !== relativePath))
      ) {
        throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
          reason: 'NAME_NOT_SUPPORTED',
        });
      }
      pathsByIdentity.set(identity, { kind, path: relativePath });
    };
    const addFile = (sourcePath: string, relativePath: string): void => {
      if (isDefaultIgnoredAssetEntry(path.basename(sourcePath), 'file')) return;
      let sourceStat: BigIntStats;
      try {
        sourceStat = lstatSync(sourcePath, { bigint: true });
      } catch (error) {
        throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { cause: error });
      }
      if (sourceStat.isSymbolicLink() || !sourceStat.isFile()) {
        throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
          reason: sourceStat.isSymbolicLink()
            ? 'SYMBOLIC_LINK_NOT_ALLOWED'
            : 'UNSUPPORTED_FILE_ENTRY',
        });
      }
      let normalized: string;
      try {
        normalized = normalizeRelativeAssetPath(relativePath);
      } catch (error) {
        throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { cause: error });
      }
      assertSupportedSourceSegment(path.basename(sourcePath));
      const byteSize = Number(sourceStat.size);
      if (!Number.isSafeInteger(byteSize)) {
        throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
          reason: 'UNSUPPORTED_FILE_ENTRY',
        });
      }
      const sourceExt = path.extname(sourcePath).toLowerCase();
      if (
        (ONLINE_SHORTCUT_IMPORT_EXTENSIONS as readonly string[]).includes(sourceExt)
        && byteSize > 0
        && byteSize <= 256 * 1024
      ) {
        try {
          const shortcutContent = readFileSync(sourcePath);
          const converted = convertShortcutBufferToOnlineDescriptor(
            path.basename(sourcePath),
            shortcutContent,
          );
          if (converted) {
            normalized = normalized.replace(/\.(?:url|webloc)$/iu, converted.extension);
          }
        } catch {
          // Keep original shortcut extension when conversion cannot inspect source.
        }
      }
      registerPortablePath(normalized, 'file');
      entries.push({
        byteSize,
        destinationRelativePath: normalized,
        ...(input.sourcePageUrl === undefined ? {} : { sourcePageUrl: input.sourcePageUrl }),
        sourceSnapshot: sourceSnapshot(sourceStat),
        sourcePath,
      });
    };

    const visitDirectory = (directoryPath: string, relativeDirectory: string): void => {
      let directoryStat: BigIntStats;
      try {
        directoryStat = lstatSync(directoryPath, { bigint: true });
      } catch (error) {
        throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { cause: error });
      }
      if (directoryStat.isSymbolicLink() || !directoryStat.isDirectory()) {
        throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
          reason: directoryStat.isSymbolicLink()
            ? 'SYMBOLIC_LINK_NOT_ALLOWED'
            : 'UNSUPPORTED_FILE_ENTRY',
        });
      }
      let normalizedDirectory: string;
      try {
        normalizedDirectory = normalizeRelativeAssetPath(relativeDirectory);
      } catch (error) {
        throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { cause: error });
      }
      assertSupportedSourceSegment(path.basename(directoryPath));
      registerPortablePath(normalizedDirectory, 'directory');
      directories.add(normalizedDirectory);
      let children;
      try {
        children = readdirSync(directoryPath, { withFileTypes: true }).sort((left, right) =>
          left.name.localeCompare(right.name),
        );
      } catch (error) {
        throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { cause: error });
      }
      // Node does not expose openat(2)/directory-handle-relative traversal, so a
      // hostile writer can still replace an ancestor between individual calls.
      // Revalidate every directory at access time and every child again before
      // opening it; no imported bytes are accepted from a pathname-only read.
      let directoryAfterRead: BigIntStats;
      try {
        directoryAfterRead = lstatSync(directoryPath, { bigint: true });
      } catch (error) {
        throw sourceChanged(error);
      }
      if (directoryAfterRead.isSymbolicLink()) {
        throw unsupportedSourceEntry('SYMBOLIC_LINK_NOT_ALLOWED');
      }
      if (
        !directoryAfterRead.isDirectory() ||
        !sameSourceSnapshot(sourceSnapshot(directoryStat), sourceSnapshot(directoryAfterRead))
      ) {
        throw sourceChanged();
      }
      for (const child of children) {
        const childKind = child.isDirectory() ? 'directory' : 'file';
        if (isDefaultIgnoredAssetEntry(child.name, childKind)) continue;
        const childSourcePath = path.join(directoryPath, child.name);
        const childRelativePath = path.posix.join(relativeDirectory, child.name);
        try {
          assertSupportedSourceSegment(child.name);
          if (child.isSymbolicLink()) {
            throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
              reason: 'SYMBOLIC_LINK_NOT_ALLOWED',
            });
          }
          if (child.isDirectory()) visitDirectory(childSourcePath, childRelativePath);
          else if (child.isFile()) addFile(childSourcePath, childRelativePath);
          else {
            throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
              reason: 'UNSUPPORTED_FILE_ENTRY',
            });
          }
        } catch (error) {
          recordSkippable(error, childSourcePath);
        }
      }
    };

    if (input.sourceKind === 'files') {
      // Native Explorer drops can contain any mix of files and directories.
      // Keep the single-directory path above for the traditional folder
      // import, but treat every multi-source selection as a set of roots here.
      // Sequence expansion is applied only to explicitly selected files;
      // recursively walking a selected directory already discovers its files.
      const selectedFiles: string[] = [];
      const selectedDirectories: string[] = [];
      for (const rawSourcePath of input.sourcePaths) {
        let sourcePath: string;
        try {
          sourcePath = normalizeAbsolutePath(rawSourcePath);
        } catch (error) {
          throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { cause: error });
        }
        let sourceStat: BigIntStats;
        try {
          sourceStat = lstatSync(sourcePath, { bigint: true });
        } catch (error) {
          recordSkippable(new LibraryServiceError('INVALID_IMPORT_SOURCE', { cause: error }), sourcePath);
          continue;
        }
        if (sourceStat.isSymbolicLink()) {
          recordSkippable(new LibraryServiceError('INVALID_IMPORT_SOURCE', {
            reason: 'SYMBOLIC_LINK_NOT_ALLOWED',
          }), sourcePath);
          continue;
        }
        if (sourceStat.isDirectory()) selectedDirectories.push(sourcePath);
        else if (sourceStat.isFile()) selectedFiles.push(sourcePath);
        else {
          recordSkippable(new LibraryServiceError('INVALID_IMPORT_SOURCE', {
            reason: 'UNSUPPORTED_FILE_ENTRY',
          }), sourcePath);
        }
      }
      const filePaths = input.expandImageSequences
        ? this.expandImageSequenceSourcePaths(selectedFiles)
        : selectedFiles;
      for (const sourcePath of filePaths) {
        try {
          addFile(sourcePath, path.posix.join(input.targetPrefix, path.basename(sourcePath)));
        } catch (error) {
          recordSkippable(error, sourcePath);
        }
      }
      for (const sourcePath of selectedDirectories) {
        if (sourcePath === path.parse(sourcePath).root) {
          throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
            reason: 'ROOT_NOT_ALLOWED',
          });
        }
        visitDirectory(
          sourcePath,
          path.posix.join(input.targetPrefix, path.basename(sourcePath)),
        );
      }
    } else {
      if (input.sourcePaths.length !== 1) throw new LibraryServiceError('INVALID_IMPORT_SOURCE');
      let sourcePath: string;
      try {
        sourcePath = normalizeAbsolutePath(input.sourcePaths[0]!);
      } catch (error) {
        throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { cause: error });
      }
      // Serpent-8b5b.3: walking a filesystem root would import the whole disk
      // (the folder branch recurses); reject '/' and 'C:\' explicitly.
      if (sourcePath === path.parse(sourcePath).root) {
        throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
          reason: 'ROOT_NOT_ALLOWED',
        });
      }
      visitDirectory(
        sourcePath,
        path.posix.join(input.targetPrefix, path.basename(sourcePath)),
      );
    }

    if (entries.length === 0 && skipped.length > 0) {
      const first = skipped[0]!;
      throw new LibraryServiceError(
        'INVALID_IMPORT_SOURCE',
        first.reason === undefined ? undefined : { reason: first.reason },
      );
    }
    if (entries.length === 0 && directories.size === 0) {
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE');
    }
    return { directories: [...directories].sort(), entries, skipped };
  },

  persistEagleImportedMetadata(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    assetId: string,
    metadata: EagleImportedMetadata,
    now: string,
    collectionNextPosition?: Map<string, number>,
  ): void {
    openLibrary.connection
      .prepare(
        `INSERT INTO asset_metadata
           (asset_id, description, rating, favorite, palette,
            source_page_url, entity_version, updated_at)
         VALUES (?, ?, ?, 0, NULL, ?, 1, ?)
         ON CONFLICT(asset_id) DO UPDATE SET
           description = excluded.description,
           rating = excluded.rating,
           favorite = excluded.favorite,
           source_page_url = excluded.source_page_url,
           entity_version = asset_metadata.entity_version + 1,
           updated_at = excluded.updated_at`,
      )
      .run(
        assetId,
        metadata.description,
        metadata.rating,
        metadata.sourcePageUrl,
        now,
      );

    const insertTag = openLibrary.connection.prepare(
      'INSERT OR IGNORE INTO human_asset_tags (asset_id, tag_id) VALUES (?, ?)',
    );
    for (const tagId of metadata.tagIds) insertTag.run(assetId, tagId);

    const maxCollectionPosition = openLibrary.connection.prepare(
      'SELECT COALESCE(MAX(position), -1) AS max_position FROM collection_assets WHERE collection_id = ?',
    );
    const insertCollection = openLibrary.connection.prepare(
      'INSERT OR IGNORE INTO collection_assets (collection_id, asset_id, position) VALUES (?, ?, ?)',
    );
    for (const collectionId of metadata.collectionIds) {
      let nextPosition = collectionNextPosition?.get(collectionId);
      if (nextPosition === undefined) {
        const row = maxCollectionPosition.get(collectionId) as { max_position: number };
        nextPosition = row.max_position + 1;
      }
      insertCollection.run(collectionId, assetId, nextPosition);
      collectionNextPosition?.set(collectionId, nextPosition + 1);
    }
    // Search FTS is rebuilt once after the asset row commits; doing it here
    // doubled the GROUP_CONCAT + FTS write on every Eagle/Billfish item.
  },
};
