import path from 'node:path';
import { hasErrorCode, isMissingPathError, removePathWithRetry, sha256FileAtPath } from '../infra/process-and-fs-runtime';
import { portablePathIdentity } from '../../library-rules';
import { sourceDimensionColumnsSql } from '../infra/media-and-url-utils';
import { columnsFor } from '../../lenient-columns';
import { resolveSourceDirectRoute } from '../../../shared/asset-preview';
import { LibraryServiceState } from '../service-core';
import { type ExistingDestination, type ImportSourceEntry, type ImportSpaceInput, LibraryServiceError, type OpenLibrary, type OperationManifest, type PendingImport, serviceError, SimulatedCrashError, type Statement, type TransferCancelState } from '../infra/domain-models-and-errors';
import { ImportDestinationDirectoryCache } from '../../import-destination-directory-cache';
import { detectImageSequences } from '../../../shared/image-sequence';
import { createHash, randomUUID } from 'node:crypto';
import { createAutomationImportPlanHash } from '../../../shared/automation-file-plan';
import { existsSync, lstatSync, mkdirSync, rmdirSync, statfsSync } from 'node:fs';
import { ImportSourceFailurePause, type SkippedImportSource } from '../../import-source-failure';
import { isImportSourceFailurePlan } from '../../../shared/import-outcome';
import { preflightImportSpace } from '../../../shared/import-space-preflight';
import { sqliteAllInChunks } from '../../sqlite-in';
import type { AssetImportedSource, AutomationImportPlan, ImportCompletion, ImportConflictPlan, ImportSourceFailurePlan, ImportSpaceShortagePlan } from '../../../shared/protocol/responses';
import type { LibraryServiceHost } from '../service-host';

function maybeRecordAutomationImportHistory(
  host: LibraryServiceHost,
  input: {
    libraryId: string;
    moveSourceFiles?: boolean;
    importSource?: AssetImportedSource;
    automationPlan?: unknown;
  },
  completion: ImportCompletion,
): ImportCompletion {
  const isAutomationImport =
    input.automationPlan !== undefined
    || input.importSource === 'script'
    || input.importSource === 'mcp'
    || input.importSource === 'plugin';
  if (
    !isAutomationImport
    || input.moveSourceFiles === true
    || completion.replacedCount > 0
    || completion.assets.length === 0
  ) {
    return completion;
  }
  const source =
    input.importSource === 'script'
    || input.importSource === 'mcp'
    || input.importSource === 'plugin'
      ? input.importSource
      : 'desktop';
  try {
    host.recordImportedAssetsHistory({
      libraryId: input.libraryId,
      assetIds: completion.assets.map((asset) => asset.assetId),
      source,
    });
  } catch (error) {
    host.diagnose('import-history.record', error, {
      libraryId: input.libraryId,
      source,
      importedCount: completion.importedCount,
    });
  }
  return completion;
}

export interface ImportPlanningPreparePublic {
  previewAutomationImport(input: {
    libraryId: string;
    targetFolderId?: string;
    sourceKind: 'files' | 'folder';
    sourcePaths: string[];
    expandImageSequences?: boolean;
    imageSequenceFps?: number;
  }): AutomationImportPlan;
  validateAutomationImportPlan(input: {
    libraryId: string;
    targetFolderId?: string;
    sourceKind: 'files' | 'folder';
    sourcePaths: string[];
    expandImageSequences?: boolean;
    imageSequenceFps?: number;
    createImageSequence?: boolean;
    automationPlan?: {
      planHash: string;
      expectedChangeSequence: number;
      sourceStates: Array<{ sourcePath: string; stateToken: string }>;
    };
  }): void;
  prepareImport(input: {
    libraryId: string;
    targetFolderId?: string;
    sourceKind: 'files' | 'folder';
    sourcePaths: string[];
    moveSourceFiles?: boolean;
    expandImageSequences?: boolean;
    imageSequenceFps?: number;
    createImageSequence?: boolean;
    sourcePageUrl?: string;
    /** Internal adapter for importers whose logical path differs from disk. */
    sourceEntries?: ImportSourceEntry[];
    sourceDirectories?: string[];
    sourceSkipped?: SkippedImportSource[];
    dedupeSameNameByContent?: boolean;
    /** Avoid hashing every existing same-size asset for external bulk imports. */
    skipLibraryDuplicateScan?: boolean;
    /** Skip SHA-256/fingerprint of staged bytes; used for Eagle/Billfish conversion. */
    skipContentHash?: boolean;
    /** Optional progress callback for a caller-owned bulk import. */
    onStagedEntry?: (processedCount: number, bytesProcessed: number) => void;
    suppressAssetChangeEvents?: boolean;
    /** Shared destination identity map for multi-batch Eagle/Billfish conversion. */
    destinationIndex?: Map<string, ExistingDestination>;
    /** When set, emit import.progress and honor cancelImport(importId). */
    transferCancel?: TransferCancelState;
    /** Yield so a cancel command can run while files are staged. */
    yieldTransferCheckpoints?: boolean;
    importSource?: AssetImportedSource;
    suppressImportedEvent?: boolean;
  }): ImportConflictPlan | ImportSourceFailurePlan;
  prepareOrExecuteImport(input: {
    libraryId: string;
    targetFolderId?: string;
    sourceKind: 'files' | 'folder';
    sourcePaths: string[];
    moveSourceFiles?: boolean;
    expandImageSequences?: boolean;
    imageSequenceFps?: number;
    createImageSequence?: boolean;
    sourcePageUrl?: string;
    /** Opt a caller into content-deduping identical bytes even at the same path. */
    dedupeSameNameByContent?: boolean;
    importSource?: AssetImportedSource;
    suppressImportedEvent?: boolean;
    automationPlan?: {
      planHash: string;
      expectedChangeSequence: number;
      sourceStates: Array<{ sourcePath: string; stateToken: string }>;
    };
  }): ImportConflictPlan | ImportCompletion | ImportSourceFailurePlan;
  prepareOrExecuteImportCancellable(input: ImportSpaceInput): Promise<ImportConflictPlan | ImportCompletion | ImportSourceFailurePlan | ImportSpaceShortagePlan>;
  resolveImportSpaceCancellable(input: {
    libraryId: string;
    spaceImportId: string;
    decision: 'import-first-fitting' | 'cancel';
  }): Promise<
    | { cancelled: true; spaceImportId: string }
    | ImportConflictPlan
    | ImportCompletion
    | ImportSourceFailurePlan
    | ImportSpaceShortagePlan
  >;
  undoImportedAssets(input: {
    libraryId: string;
    undoToken: string;
  }): Promise<{ deletedCount: number; removedFolderCount: number }>;
  resolveImportCancellable(input: Parameters<LibraryServiceHost['resolveImport']>[0]): Promise<ImportCompletion>;
}

export interface ImportPlanningPrepareInternal {
  findActiveManagedAssetByContent(openLibrary: OpenLibrary, byteSize: number, sha256: string, contentHashCache: Map<string, string>, contentFingerprint?: string): {
    assetId: string;
    displayName: string;
    thumbnailArtifactId: string | null;
  } | null;
  findActiveManagedAssetAtPath(openLibrary: OpenLibrary, relativeFilePath: string): {
    assetId: string;
    displayName: string;
    thumbnailArtifactId: string | null;
  } | null;
  sourceDirectPreviewRevisionId(openLibrary: OpenLibrary, assetId: string): string | null;
  buildImportConflictExample(openLibrary: OpenLibrary, displayName: string, kind: 'library-duplicate' | 'suspected-duplicate' | 'name-conflict', existing: {
      assetId: string;
      displayName: string;
      thumbnailArtifactId: string | null;
    } | null): {
    displayName: string;
    kind: 'library-duplicate' | 'suspected-duplicate' | 'name-conflict';
    existingDisplayName?: string;
    existingAssetId?: string;
    existingThumbnailArtifactId?: string;
    existingPreviewRevisionId?: string;
  };
  findActiveManagedAssetIdByContent(openLibrary: OpenLibrary, byteSize: number, sha256: string, contentHashCache: Map<string, string>, contentFingerprint?: string): string | null;
  classifyImportEntryConflict(input: {
    openLibrary: OpenLibrary;
    entry: ImportSourceEntry;
    entrySha256: string;
    existingSize: number | undefined;
    existingAbsolutePath: string | undefined;
    contentHashCache: Map<string, string>;
    seenContentHashes: Set<string>;
    ignoreBatchContentHash?: boolean;
    skipLibraryDuplicateScan?: boolean;
  }): 'none' | 'suspected-duplicate' | 'name-conflict';
  failPreparedImport(error: unknown, context: {
      importId: string;
      operationPath: string;
      openLibrary: OpenLibrary;
      trackProgress: boolean;
    }): never;
  completePreparedImport(context: {
    input: Parameters<LibraryServiceHost['prepareImport']>[0];
    openLibrary: OpenLibrary;
    importId: string;
    operationPath: string;
    directories: string[];
    stagedEntries: ImportSourceEntry[];
    skipContentHash: boolean;
    destinationIndex: Map<string, ExistingDestination> | undefined;
    preparingManifest: OperationManifest;
    skippedSources?: SkippedImportSource[];
  }): ImportConflictPlan;
}

export const importPlanningPrepareDomain: ImportPlanningPreparePublic & ImportPlanningPrepareInternal & ThisType<LibraryServiceHost> = {
  findActiveManagedAssetByContent(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    byteSize: number,
    sha256: string,
    contentHashCache: Map<string, string>,
    contentFingerprint?: string,
  ): {
    assetId: string;
    displayName: string;
    thumbnailArtifactId: string | null;
  } | null {
    const selectSameSize = `
      SELECT a.asset_id, a.relative_file_path,
             ra.artifact_id AS thumbnail_artifact_id,
             ra.status AS thumbnail_status
        FROM revisions AS r INDEXED BY revisions_size_fingerprint_idx
        JOIN assets a
          ON a.asset_id = r.asset_id
         AND a.current_revision_id = r.revision_id
       LEFT JOIN revision_artifacts ra
          ON ra.revision_id = r.revision_id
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
         AND ra.invalidated_at IS NULL
       WHERE a.deleted_at IS NULL
         AND a.location_kind = 'managed'
         AND r.byte_size = ?`;
    type MatchedAssetRow = {
      asset_id: string;
      relative_file_path: string;
      thumbnail_artifact_id: string | null;
      thumbnail_status: string | null;
    };
    const toMatch = (row: MatchedAssetRow) => ({
      assetId: row.asset_id,
      displayName: path.posix.basename(row.relative_file_path),
      thumbnailArtifactId:
        row.thumbnail_status === 'ready' ? row.thumbnail_artifact_id : null,
    });

    // Revisions already store a SHA-1 of file bytes. Matching that avoids
    // hashing every same-size library file for each imported item.
    if (contentFingerprint) {
      const fingerprinted = this.prepareCached<Statement>(
        openLibrary,
        `${selectSameSize} AND r.content_fingerprint = ?`,
      )
        .get(byteSize, contentFingerprint) as MatchedAssetRow | undefined;
      if (fingerprinted) return toMatch(fingerprinted);
    }

    const rows = this.prepareCached<Statement>(
      openLibrary,
      contentFingerprint
        ? `${selectSameSize} AND r.content_fingerprint IS NULL`
        : selectSameSize,
    )
      .all(byteSize) as MatchedAssetRow[];

    for (const row of rows) {
      const absolutePath = this.folderPath(openLibrary, row.relative_file_path);
      let fileHash = contentHashCache.get(absolutePath);
      if (fileHash === undefined) {
        try {
          fileHash = sha256FileAtPath(absolutePath);
          contentHashCache.set(absolutePath, fileHash);
        } catch {
          continue;
        }
      }
      if (fileHash === sha256) return toMatch(row);
    }
    return null;
  },

  /**
   * Serpent-793k: find the managed asset occupying a destination path (a
   * name-conflict collision target) so the conflict UI can show its real
   * display name and thumbnail. Path matching is case-insensitive (Windows).
   */
    findActiveManagedAssetAtPath(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    relativeFilePath: string,
  ): {
    assetId: string;
    displayName: string;
    thumbnailArtifactId: string | null;
  } | null {
    const row = this.prepareCached<Statement>(
      openLibrary,
      `SELECT a.asset_id, a.relative_file_path,
                ra.artifact_id AS thumbnail_artifact_id,
                ra.status AS thumbnail_status
           FROM assets a
           LEFT JOIN revision_artifacts ra
             ON ra.revision_id = a.current_revision_id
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
            AND ra.invalidated_at IS NULL
          WHERE a.deleted_at IS NULL
            AND a.location_kind = 'managed'
            AND a.current_revision_id IS NOT NULL
            AND a.path_identity = ?`,
    ).get(portablePathIdentity(relativeFilePath)) as {
      asset_id: string;
      relative_file_path: string;
      thumbnail_artifact_id: string | null;
      thumbnail_status: string | null;
    } | undefined;
    if (!row) return null;
    return {
      assetId: row.asset_id,
      displayName: path.posix.basename(row.relative_file_path),
      thumbnailArtifactId:
        row.thumbnail_status === 'ready' ? row.thumbnail_artifact_id : null,
    };
  },

  /**
   * Small images have no thumbnail artifact: the browse grid draws the
   * original file. Returns the revision id to draw an existing asset from the
   * same way (conflict dialogs show it), or null when it is not eligible.
   */
    sourceDirectPreviewRevisionId(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    assetId: string,
  ): string | null {
    const dimensions = sourceDimensionColumnsSql(
      columnsFor(openLibrary.connection, 'revision_artifacts'),
    );
    const row = this.prepareCached<Statement>(
      openLibrary,
      `SELECT a.relative_file_path, a.availability, a.current_revision_id,
              r.byte_size${dimensions}
         FROM assets a
         JOIN revisions r ON r.revision_id = a.current_revision_id
        WHERE a.asset_id = ?`,
    ).get(assetId) as {
      relative_file_path: string;
      availability: 'available' | 'missing';
      current_revision_id: string;
      byte_size: number | null;
      source_width: number | null;
      source_height: number | null;
    } | undefined;
    if (!row) return null;
    return resolveSourceDirectRoute({
      fileName: row.relative_file_path,
      mediaType: LibraryServiceState.toSummaryMediaType(
        LibraryServiceState.detectMediaType(row.relative_file_path),
      ),
      byteSize: Number(row.byte_size ?? 0),
      width: row.source_width,
      height: row.source_height,
      revisionId: row.current_revision_id,
      availability: row.availability,
    })?.previewRevisionId ?? null;
  },

  buildImportConflictExample(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    displayName: string,
    kind: 'library-duplicate' | 'suspected-duplicate' | 'name-conflict',
    existing: {
      assetId: string;
      displayName: string;
      thumbnailArtifactId: string | null;
    } | null,
  ): {
    displayName: string;
    kind: 'library-duplicate' | 'suspected-duplicate' | 'name-conflict';
    existingDisplayName?: string;
    existingAssetId?: string;
    existingThumbnailArtifactId?: string;
    existingPreviewRevisionId?: string;
  } {
    const previewRevisionId = existing && !existing.thumbnailArtifactId
      ? this.sourceDirectPreviewRevisionId(openLibrary, existing.assetId)
      : null;
    return {
      displayName,
      kind,
      ...(existing
        ? {
            existingDisplayName: existing.displayName,
            existingAssetId: existing.assetId,
            ...(existing.thumbnailArtifactId
              ? { existingThumbnailArtifactId: existing.thumbnailArtifactId }
              : {}),
            ...(previewRevisionId
              ? { existingPreviewRevisionId: previewRevisionId }
              : {}),
          }
        : {}),
    };
  },

  findActiveManagedAssetIdByContent(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    byteSize: number,
    sha256: string,
    contentHashCache: Map<string, string>,
    contentFingerprint?: string,
  ): string | null {
    return (
      this.findActiveManagedAssetByContent(
        openLibrary,
        byteSize,
        sha256,
        contentHashCache,
        contentFingerprint,
      )?.assetId ?? null
    );
  },

  classifyImportEntryConflict(this: LibraryServiceHost, input: {
    openLibrary: OpenLibrary;
    entry: ImportSourceEntry;
    entrySha256: string;
    existingSize: number | undefined;
    existingAbsolutePath: string | undefined;
    contentHashCache: Map<string, string>;
    seenContentHashes: Set<string>;
    ignoreBatchContentHash?: boolean;
    skipLibraryDuplicateScan?: boolean;
  }): 'none' | 'suspected-duplicate' | 'name-conflict' {
    const {
      openLibrary,
      entry,
      entrySha256,
      existingSize,
      contentHashCache,
      seenContentHashes,
      ignoreBatchContentHash = false,
      skipLibraryDuplicateScan = false,
    } = input;

    // Path collision always wins (IMPORT-007 / Serpent-12ae): same destination
    // basename is a name conflict even when the bytes also match. Content
    // duplicate is reserved for free destination names with matching content.
    if (existingSize !== undefined) {
      return 'name-conflict';
    }

    if (!ignoreBatchContentHash && seenContentHashes.has(entrySha256)) {
      return 'suspected-duplicate';
    }

    if (
      !skipLibraryDuplicateScan &&
      !ignoreBatchContentHash &&
      this.findActiveManagedAssetIdByContent(
        openLibrary,
        entry.byteSize,
        entrySha256,
        contentHashCache,
        entry.contentFingerprint,
      ) !== null
    ) {
      return 'suspected-duplicate';
    }

    return 'none';
  },

  previewAutomationImport(this: LibraryServiceHost, input: {
    libraryId: string;
    targetFolderId?: string;
    sourceKind: 'files' | 'folder';
    sourcePaths: string[];
    expandImageSequences?: boolean;
    imageSequenceFps?: number;
  }): AutomationImportPlan {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    if (this.linkedFolderRowForImport(openLibrary, input.targetFolderId)) {
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
        reason: 'SOURCE_NOT_FOUND',
      });
    }
    const targetFolder = this.targetFolder(openLibrary, input.targetFolderId);
    const { entries } = this.enumerateImportSources({
      sourceKind: input.sourceKind,
      sourcePaths: input.sourcePaths,
      targetPrefix: targetFolder?.relative_path ?? '',
      expandImageSequences: input.expandImageSequences === true,
    });
    const seenDestinations = new Map<string, number>();
    const destinationDirectoryCache = new ImportDestinationDirectoryCache();
    const contentHashCache = new Map<string, string>();
    const seenContentHashes = new Set<string>();
    const sequenceBatchPaths = new Set<string>();
    for (const candidate of detectImageSequences(
      entries.map((entry) => entry.destinationRelativePath),
    )) {
      for (const frame of candidate.frames) sequenceBatchPaths.add(frame.value);
    }
    const sourceStates: AutomationImportPlan['sourceStates'] = [];
    let suspectedDuplicateCount = 0;
    let libraryDuplicateCount = 0;
    let nameConflictCount = 0;
    let totalBytes = 0;

    for (const entry of entries) {
      const entrySha256 = sha256FileAtPath(entry.sourcePath);
      contentHashCache.set(entry.sourcePath, entrySha256);
      sourceStates.push({
        sourcePath: entry.sourcePath,
        stateToken: createHash('sha256')
          .update(`${entry.sourcePath}\0${entry.byteSize}\0${entrySha256}`, 'utf8')
          .digest('hex'),
      });
      totalBytes += entry.byteSize;
      const identity = portablePathIdentity(entry.destinationRelativePath);
      let existingSize = seenDestinations.get(identity);
      let existingAbsolutePath: string | undefined;
      if (existingSize === undefined) {
        const destination = this.portableDiskDestination(
          openLibrary,
          entry.destinationRelativePath,
          destinationDirectoryCache,
        );
        existingSize = destination?.size;
        if (destination && destination.size !== -1) {
          existingAbsolutePath = this.folderPath(openLibrary, destination.actualRelativePath);
        }
      }
      const conflictKind = this.classifyImportEntryConflict({
        openLibrary,
        entry,
        entrySha256,
        existingSize,
        existingAbsolutePath,
        contentHashCache,
        seenContentHashes,
        ignoreBatchContentHash: sequenceBatchPaths.has(entry.destinationRelativePath),
      });
      if (conflictKind === 'suspected-duplicate') {
        suspectedDuplicateCount += 1;
        if (existingSize === undefined) libraryDuplicateCount += 1;
      } else if (conflictKind === 'name-conflict') {
        nameConflictCount += 1;
      } else {
        seenContentHashes.add(entrySha256);
        seenDestinations.set(identity, entry.byteSize);
      }
    }
    const changeSequence = this.getChangeSequence(input.libraryId);
    return {
      libraryId: input.libraryId,
      planHash: createAutomationImportPlanHash({
        sourceKind: input.sourceKind,
        sourcePaths: input.sourcePaths,
        ...(input.targetFolderId === undefined ? {} : { targetFolderId: input.targetFolderId }),
        ...(input.imageSequenceFps === undefined ? {} : { imageSequenceFps: input.imageSequenceFps }),
        ...(input.expandImageSequences === undefined ? {} : { expandImageSequences: input.expandImageSequences }),
        expectedChangeSequence: changeSequence,
        sourceStates,
      }),
      changeSequence,
      fileCount: entries.length,
      totalBytes,
      suspectedDuplicateCount,
      libraryDuplicateCount,
      nameConflictCount,
      sourceStates,
    };
  },

  validateAutomationImportPlan(this: LibraryServiceHost, input: {
    libraryId: string;
    targetFolderId?: string;
    sourceKind: 'files' | 'folder';
    sourcePaths: string[];
    expandImageSequences?: boolean;
    imageSequenceFps?: number;
    createImageSequence?: boolean;
    automationPlan?: {
      planHash: string;
      expectedChangeSequence: number;
      sourceStates: Array<{ sourcePath: string; stateToken: string }>;
    };
  }): void {
    if (input.automationPlan === undefined) return;
    const plan = this.previewAutomationImport(input);
    const fallbackPlanHash =
      input.createImageSequence !== undefined
      && input.expandImageSequences === !input.createImageSequence
        ? createAutomationImportPlanHash({
            sourceKind: input.sourceKind,
            sourcePaths: input.sourcePaths,
            ...(input.targetFolderId === undefined ? {} : { targetFolderId: input.targetFolderId }),
            ...(input.imageSequenceFps === undefined ? {} : { imageSequenceFps: input.imageSequenceFps }),
            expectedChangeSequence: plan.changeSequence,
            sourceStates: plan.sourceStates,
          })
        : undefined;
    if (
      plan.changeSequence !== input.automationPlan.expectedChangeSequence
      || (
        plan.planHash !== input.automationPlan.planHash
        && fallbackPlanHash !== input.automationPlan.planHash
      )
    ) {
      throw new LibraryServiceError('VERSION_CONFLICT', {
        currentEntityVersion: plan.changeSequence,
      });
    }
    const expected = new Map(input.automationPlan.sourceStates.map((state) => [
      state.sourcePath,
      state.stateToken,
    ]));
    if (
      expected.size !== plan.sourceStates.length
      || plan.sourceStates.some((state) => expected.get(state.sourcePath) !== state.stateToken)
    ) {
      throw new LibraryServiceError('VERSION_CONFLICT', {
        currentEntityVersion: plan.changeSequence,
      });
    }
  },

  prepareImport(this: LibraryServiceHost, input: {
    libraryId: string;
    targetFolderId?: string;
    sourceKind: 'files' | 'folder';
    sourcePaths: string[];
    moveSourceFiles?: boolean;
    expandImageSequences?: boolean;
    imageSequenceFps?: number;
    createImageSequence?: boolean;
    sourcePageUrl?: string;
    /** Internal adapter for importers whose logical path differs from disk. */
    sourceEntries?: ImportSourceEntry[];
    sourceDirectories?: string[];
    sourceSkipped?: SkippedImportSource[];
    dedupeSameNameByContent?: boolean;
    /** Avoid hashing every existing same-size asset for external bulk imports. */
    skipLibraryDuplicateScan?: boolean;
    /** Skip SHA-256/fingerprint of staged bytes; used for Eagle/Billfish conversion. */
    skipContentHash?: boolean;
    /** Optional progress callback for a caller-owned bulk import. */
    onStagedEntry?: (processedCount: number, bytesProcessed: number) => void;
    suppressAssetChangeEvents?: boolean;
    /** Shared destination identity map for multi-batch Eagle/Billfish conversion. */
    destinationIndex?: Map<string, ExistingDestination>;
    /** When set, emit import.progress and honor cancelImport(importId). */
    transferCancel?: TransferCancelState;
    /** Yield so a cancel command can run while files are staged. */
    yieldTransferCheckpoints?: boolean;
    importSource?: AssetImportedSource;
    suppressImportedEvent?: boolean;
  }): ImportConflictPlan | ImportSourceFailurePlan {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    if (this.linkedFolderRowForImport(openLibrary, input.targetFolderId)) {
      // Linked imports skip the managed staging pipeline; callers should use
      // prepareOrExecuteImport. Surface a clear error if prepareImport is used alone.
      throw new LibraryServiceError('AUTOMATION_FILE_PLAN_INVALID');
    }
    const targetFolder = this.targetFolder(openLibrary, input.targetFolderId);
    const enumerated = input.sourceEntries
      ? {
          directories: input.sourceDirectories ?? [],
          entries: input.sourceEntries,
          skipped: input.sourceSkipped ?? [],
        }
      : this.enumerateImportSources({
          sourceKind: input.sourceKind,
          sourcePaths: input.sourcePaths,
          targetPrefix: targetFolder?.relative_path ?? '',
          expandImageSequences: input.expandImageSequences === true,
          ...(input.sourcePageUrl === undefined ? {} : { sourcePageUrl: input.sourcePageUrl }),
        });
    const { directories, entries } = enumerated;
    if (input.moveSourceFiles) {
      for (const entry of entries) entry.clipboardMoveSource = entry.sourcePath;
    }
    const importId = randomUUID();
    const operationPath = path.join(
      openLibrary.summary.libraryPath,
      '.serpent',
      'operations',
      importId,
    );
    const stagePath = path.join(operationPath, 'stage');
    const skipContentHash = input.skipContentHash === true;
    const destinationIndex = skipContentHash
      ? (input.destinationIndex ?? this.managedDestinationIndex(openLibrary))
      : undefined;
    const manifestDirectoryCache = new ImportDestinationDirectoryCache();
    let preparingManifest: OperationManifest;
    try {
      preparingManifest = {
        version: 1,
        phase: 'staging',
        files: entries.map((entry, index) => ({
          backupName: String(index),
          destinationRelativePath: entry.destinationRelativePath,
          hadDestination:
            this.lookupImportDestination(
              openLibrary,
              entry.destinationRelativePath,
              destinationIndex,
              manifestDirectoryCache,
              { validateMissingSegments: !skipContentHash },
            ) !== undefined,
          stageName: String(index),
        })),
        directories: directories.map((relativePath) => ({
          existed: skipContentHash
            ? existsSync(this.folderPath(openLibrary, relativePath))
            : this.portableDiskDestination(openLibrary, relativePath, manifestDirectoryCache) !== undefined,
          relativePath,
        })),
      };
    } catch (error) {
      throw serviceError(error, 'INVALID_IMPORT_SOURCE');
    }
    try {
      const now = new Date().toISOString();
      openLibrary.connection
        .prepare(
          `INSERT INTO file_operations
             (operation_id, kind, status, manifest_json, error_code, created_at, updated_at)
           VALUES (?, 'import', 'preparing', ?, NULL, ?, ?)`,
        )
        .run(importId, JSON.stringify(preparingManifest), now, now);
    } catch (error) {
      throw serviceError(error, 'IMPORT_APPLY_FAILED');
    }
    const cancelState = input.transferCancel;
    if (cancelState) {
      this.activeImports.set(importId, cancelState);
    }
    const trackProgress = cancelState !== undefined && input.onStagedEntry === undefined;
    const totalImportFiles = entries.length;
    const totalImportBytes = entries.reduce((total, entry) => total + entry.byteSize, 0);
    if (trackProgress) {
      this.emitManagedImportProgress(importId, 'validate', 0, totalImportFiles, 0, totalImportBytes);
    }
    let stagedEntries: ImportSourceEntry[];
    try {
      mkdirSync(stagePath, { recursive: true });
      if (enumerated.skipped.length > 0 && skipContentHash !== true) {
        return this.parkPendingImportSourceFailure({
          importId,
          input,
          directories,
          stagedEntries: [],
          remainingEntries: entries,
          skipped: enumerated.skipped,
          failed: enumerated.skipped,
          operationPath,
          stagePath,
          skipContentHash,
          destinationIndex,
          preparingManifest,
        });
      }
      const stagedResult = this.stageImportSourceEntries({
        openLibrary,
        entries,
        stagePath,
        skipContentHash,
        onStagedEntry: input.onStagedEntry,
        importId: trackProgress ? importId : undefined,
        totalFiles: totalImportFiles,
        totalBytes: totalImportBytes,
        cancelState,
        yieldCheckpoints: input.yieldTransferCheckpoints === true,
        skipRemainingSourceFailures: skipContentHash,
        skipped: [...enumerated.skipped],
      });
      if (typeof (stagedResult as Promise<ImportSourceEntry[]>).then === 'function') {
        return (stagedResult as Promise<ImportSourceEntry[]>).then((resolved) => {
          return this.completePreparedImport({
            input,
            openLibrary,
            importId,
            operationPath,
            directories,
            stagedEntries: resolved,
            skipContentHash,
            destinationIndex,
            preparingManifest,
          });
        }).catch((error: unknown) => {
          if (error instanceof ImportSourceFailurePause) {
            return this.parkPendingImportSourceFailure({
              importId,
              input,
              directories,
              stagedEntries: error.stagedEntries as ImportSourceEntry[],
              remainingEntries: error.remainingEntries as ImportSourceEntry[],
              skipped: error.skipped,
              failed: error.failed,
              operationPath,
              stagePath,
              skipContentHash,
              destinationIndex,
              preparingManifest,
            });
          }
          this.failPreparedImport(error, {
            importId,
            operationPath,
            openLibrary,
            trackProgress,
          });
        }) as unknown as ImportConflictPlan;
      }
      stagedEntries = stagedResult as ImportSourceEntry[];
    } catch (error) {
      if (error instanceof ImportSourceFailurePause) {
        return this.parkPendingImportSourceFailure({
          importId,
          input,
          directories,
          stagedEntries: error.stagedEntries as ImportSourceEntry[],
          remainingEntries: error.remainingEntries as ImportSourceEntry[],
          skipped: error.skipped,
          failed: error.failed,
          operationPath,
          stagePath,
          skipContentHash,
          destinationIndex,
          preparingManifest,
        });
      }
      this.failPreparedImport(error, {
        importId,
        operationPath,
        openLibrary,
        trackProgress,
      });
    }
    return this.completePreparedImport({
      input,
      openLibrary,
      importId,
      operationPath,
      directories,
      stagedEntries,
      skipContentHash,
      destinationIndex,
      preparingManifest,
    });
  },

  failPreparedImport(this: LibraryServiceHost, 
    error: unknown,
    context: {
      importId: string;
      operationPath: string;
      openLibrary: OpenLibrary;
      trackProgress: boolean;
    },
  ): never {
    if (error instanceof LibraryServiceError && error.code === 'CANCELLED') {
      this.removeOperation(context.operationPath);
      try {
        context.openLibrary.connection
          .prepare("UPDATE file_operations SET status = 'failed', error_code = 'CANCELLED', updated_at = ? WHERE operation_id = ?")
          .run(new Date().toISOString(), context.importId);
      } catch {
        // Best-effort bookkeeping; the cancelled error is the one callers see.
      }
      this.activeImports.delete(context.importId);
      if (context.trackProgress) {
        this.emitManagedImportProgress(context.importId, 'cancelled', 0, 0, 0, 0);
      }
      throw error;
    }
    if (error instanceof SimulatedCrashError) {
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { cause: error });
    }
    this.removeOperation(context.operationPath);
    try {
      context.openLibrary.connection
        .prepare("UPDATE file_operations SET status = 'failed', error_code = 'PREPARE_FAILED', updated_at = ? WHERE operation_id = ?")
        .run(new Date().toISOString(), context.importId);
    } catch {
      // Best-effort bookkeeping.
    }
    this.activeImports.delete(context.importId);
    if (context.trackProgress) {
      this.emitManagedImportProgress(context.importId, 'failed', 0, 0, 0, 0);
    }
    throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { cause: error });
  },

  completePreparedImport(this: LibraryServiceHost, context: {
    input: Parameters<LibraryServiceHost['prepareImport']>[0];
    openLibrary: OpenLibrary;
    importId: string;
    operationPath: string;
    directories: string[];
    stagedEntries: ImportSourceEntry[];
    skipContentHash: boolean;
    destinationIndex: Map<string, ExistingDestination> | undefined;
    preparingManifest: OperationManifest;
    skippedSources?: SkippedImportSource[];
  }): ImportConflictPlan {
    const {
      input,
      openLibrary,
      importId,
      operationPath,
      directories,
      stagedEntries,
      skipContentHash,
      destinationIndex,
      preparingManifest,
    } = context;
    const seenDestinations = new Map<string, number>();
    // Staging may take a long time. Do not reuse the initial manifest's disk
    // view; this snapshot belongs only to post-stage classification.
    const destinationDirectoryCache = new ImportDestinationDirectoryCache();
    const contentHashCache = new Map<string, string>();
    const seenContentHashes = new Set<string>();
    // Intra-batch identical bytes are common in particle/VFX sequences (clear frames).
    // Treat those as distinct assets when destination basenames form a numbered run.
    const sequenceBatchPaths = new Set<string>();
    if (!skipContentHash) {
      for (const candidate of detectImageSequences(
        stagedEntries.map((entry) => entry.destinationRelativePath),
      )) {
        for (const frame of candidate.frames) sequenceBatchPaths.add(frame.value);
      }
    }
    let suspectedDuplicateCount = 0;
    let libraryDuplicateCount = 0;
    let nameConflictCount = 0;
    const examples: ImportConflictPlan['examples'] = [];

    try {
      for (const entry of stagedEntries) {
        const entrySha256 = skipContentHash
          ? `bulk:${portablePathIdentity(entry.destinationRelativePath)}`
          : (entry.sha256 ?? sha256FileAtPath(entry.sourcePath));
        const identity = portablePathIdentity(entry.destinationRelativePath);
        let existingSize = seenDestinations.get(identity);
        let existingAbsolutePath: string | undefined;
        if (existingSize === undefined) {
          const destination = this.lookupImportDestination(
            openLibrary,
            entry.destinationRelativePath,
            destinationIndex,
            destinationDirectoryCache,
            { validateMissingSegments: !skipContentHash },
          );
          existingSize = destination?.size;
          if (destination && destination.size !== -1) {
            existingAbsolutePath = this.folderPath(openLibrary, destination.actualRelativePath);
          }
        }
        const conflictKind = this.classifyImportEntryConflict({
          openLibrary,
          entry,
          entrySha256,
          existingSize,
          existingAbsolutePath,
          contentHashCache,
          seenContentHashes,
          ignoreBatchContentHash: sequenceBatchPaths.has(entry.destinationRelativePath),
          skipLibraryDuplicateScan: input.skipLibraryDuplicateScan,
        });

        if (conflictKind === 'suspected-duplicate') {
          suspectedDuplicateCount += 1;
          const isLibraryScope = existingSize === undefined;
          if (isLibraryScope) libraryDuplicateCount += 1;
          if (examples.length < 8) {
            const matched = input.skipLibraryDuplicateScan
              ? null
              : this.findActiveManagedAssetByContent(
                  openLibrary,
                  entry.byteSize,
                  entrySha256,
                  contentHashCache,
                  entry.contentFingerprint,
                );
            examples.push(
              this.buildImportConflictExample(
                openLibrary,
                path.posix.basename(entry.destinationRelativePath),
                isLibraryScope ? 'library-duplicate' : 'suspected-duplicate',
                matched,
              ),
            );
          }
          continue;
        }
        if (conflictKind === 'name-conflict') {
          nameConflictCount += 1;
          if (examples.length < 8) {
            // Serpent-793k: surface the colliding (already-existing) asset's
            // display name + thumbnail in the name-conflict dialog, matching
            // what content duplicates already show.
            const destination = this.lookupImportDestination(
              openLibrary,
              entry.destinationRelativePath,
              destinationIndex,
              destinationDirectoryCache,
              { validateMissingSegments: !skipContentHash },
            );
            const existing =
              destination && destination.size !== -1
                ? this.findActiveManagedAssetAtPath(
                    openLibrary,
                    destination.actualRelativePath,
                  )
                : null;
            examples.push(
              this.buildImportConflictExample(
                openLibrary,
                path.posix.basename(entry.destinationRelativePath),
                'name-conflict',
                existing,
              ),
            );
          }
          continue;
        }

        seenContentHashes.add(entrySha256);
        seenDestinations.set(identity, entry.byteSize);
      }
    } catch (error) {
      this.removeOperation(operationPath);
      openLibrary.connection
        .prepare("UPDATE file_operations SET status = 'failed', error_code = 'PREPARE_FAILED', updated_at = ? WHERE operation_id = ?")
        .run(new Date().toISOString(), importId);
      throw serviceError(error, 'INVALID_IMPORT_SOURCE');
    }

    const preparedManifest: OperationManifest = {
      version: 1,
      phase: 'prepared',
      files: stagedEntries.map((entry, index) => ({
        backupName: String(index),
        destinationRelativePath: entry.destinationRelativePath,
        hadDestination:
          this.lookupImportDestination(
            openLibrary,
            entry.destinationRelativePath,
            destinationIndex,
            destinationDirectoryCache,
            { validateMissingSegments: !skipContentHash },
          ) !== undefined,
        stageName: String(index),
      })),
      directories: preparingManifest.directories,
    };
    openLibrary.connection
      .prepare('UPDATE file_operations SET manifest_json = ?, updated_at = ? WHERE operation_id = ?')
      .run(JSON.stringify(preparedManifest), new Date().toISOString(), importId);
    const pending: PendingImport = {
      directories,
      entries: stagedEntries,
      ...(input.moveSourceFiles ? { moveSourceFiles: true } : {}),
      libraryId: input.libraryId,
      operationPath,
      ...(context.skippedSources && context.skippedSources.length > 0
        ? { skippedSources: context.skippedSources }
        : {}),
      ...(input.createImageSequence !== undefined
        ? { createImageSequence: input.createImageSequence }
        : {}),
      ...(input.imageSequenceFps !== undefined
        ? { imageSequenceFps: input.imageSequenceFps }
        : {}),
      ...(input.suppressAssetChangeEvents === true
        ? { suppressAssetChangeEvents: true }
        : {}),
      ...(input.dedupeSameNameByContent === true
        ? { dedupeSameNameByContent: true }
        : {}),
      ...(input.skipLibraryDuplicateScan === true
        ? { skipLibraryDuplicateScan: true }
        : {}),
      ...(skipContentHash ? { skipContentHash: true } : {}),
      ...(destinationIndex ? { destinationIndex } : {}),
      ...(input.importSource !== undefined ? { importSource: input.importSource } : {}),
      ...(input.targetFolderId !== undefined ? { targetFolderId: input.targetFolderId } : {}),
      ...(input.suppressImportedEvent === true ? { suppressImportedEvent: true } : {}),
      contentHashCache,
      preparedChangeSequence: this.getChangeSequence(input.libraryId),
      hasZeroConflicts: suspectedDuplicateCount === 0 && nameConflictCount === 0,
    };
    this.pendingImports.set(importId, pending);
    this.scheduleImportExpiry(importId, pending);
    const plan: ImportConflictPlan = {
      importId,
      fileCount: stagedEntries.length,
      totalBytes: stagedEntries.reduce((total, entry) => total + entry.byteSize, 0),
      suspectedDuplicateCount,
      libraryDuplicateCount,
      nameConflictCount,
      examples,
    };
    return plan;
  },

  prepareOrExecuteImport(this: LibraryServiceHost, input: {
    libraryId: string;
    targetFolderId?: string;
    sourceKind: 'files' | 'folder';
    sourcePaths: string[];
    moveSourceFiles?: boolean;
    expandImageSequences?: boolean;
    imageSequenceFps?: number;
    createImageSequence?: boolean;
    sourcePageUrl?: string;
    /** Opt a caller into content-deduping identical bytes even at the same path. */
    dedupeSameNameByContent?: boolean;
    importSource?: AssetImportedSource;
    suppressImportedEvent?: boolean;
    automationPlan?: {
      planHash: string;
      expectedChangeSequence: number;
      sourceStates: Array<{ sourcePath: string; stateToken: string }>;
    };
  }): ImportConflictPlan | ImportCompletion | ImportSourceFailurePlan {
    if (input.automationPlan !== undefined) {
      this.validateAutomationImportPlan(input);
    }
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const linked = this.linkedFolderRowForImport(
      openLibrary,
      input.targetFolderId,
    );
    if (linked) {
      return this.importPathsIntoLinkedFolder({
        libraryId: input.libraryId,
        linkedFolderId: linked.folder_id,
        relativePath: linked.relative_path,
        sourceKind: input.sourceKind,
        sourcePaths: input.sourcePaths,
        moveSourceFiles: input.moveSourceFiles,
        expandImageSequences: input.expandImageSequences === true,
        imageSequenceFps: input.imageSequenceFps,
        ...(input.importSource === undefined ? {} : { importSource: input.importSource }),
        ...(input.targetFolderId === undefined ? {} : { targetFolderId: input.targetFolderId }),
        ...(input.suppressImportedEvent === undefined ? {} : { suppressImportedEvent: input.suppressImportedEvent }),
      });
    }
    const plan = this.prepareImport(input);
    if (isImportSourceFailurePlan(plan)) return plan;
    // An MCP/Desktop automation plan has already been shown to the user and
    // fenced against the readonly preview above.  Resolve the staged batch
    // with the same safe defaults as the normal no-conflict path so a
    // confirmed import cannot stop at an unreachable conflict token:
    // content duplicates are skipped and name collisions keep both files.
    if (input.automationPlan !== undefined) {
      return maybeRecordAutomationImportHistory(
        this,
        input,
        this.resolveImport({
          importId: plan.importId,
          suspectedDuplicate: 'skip',
          nameConflict: 'keep-both',
        }),
      );
    }
    if (plan.suspectedDuplicateCount !== 0 || plan.nameConflictCount !== 0) return plan;
    return maybeRecordAutomationImportHistory(
      this,
      input,
      this.resolveImport({
        importId: plan.importId,
        suspectedDuplicate: 'skip',
        nameConflict: 'keep-both',
      }),
    );
  },

  async prepareOrExecuteImportCancellable(this: LibraryServiceHost, 
    input: ImportSpaceInput,
  ): Promise<ImportConflictPlan | ImportCompletion | ImportSourceFailurePlan | ImportSpaceShortagePlan> {
    if (input.automationPlan !== undefined) {
      this.validateAutomationImportPlan(input);
    }
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const linked = this.linkedFolderRowForImport(
      openLibrary,
      input.targetFolderId,
    );
    const targetFolder = linked ? undefined : this.targetFolder(openLibrary, input.targetFolderId);
    const enumerated = input.sourceEntries
      ? {
          entries: input.sourceEntries,
          directories: input.sourceDirectories ?? [],
          skipped: input.sourceSkipped ?? [],
        }
      : this.enumerateImportSources({
          sourceKind: input.sourceKind,
          sourcePaths: input.sourcePaths,
          targetPrefix: linked?.relative_path ?? targetFolder?.relative_path ?? '',
          expandImageSequences: input.expandImageSequences === true,
          ...(input.sourcePageUrl === undefined ? {} : { sourcePageUrl: input.sourcePageUrl }),
        });

    // Check the destination volume before the staging pipeline copies even the
    // first source file. Space-choice plans keep enumerated paths in Worker
    // memory and return only an opaque id plus byte/file counts to Renderer.
    if (!input.automationPlan && !input.moveSourceFiles) {
      const destinationPath = linked
        ? path.join(linked.absolute_root_path, ...(linked.relative_path ? linked.relative_path.split('/') : []))
        : targetFolder
          ? this.folderPath(openLibrary, targetFolder.relative_path)
          : this.assetsPath(openLibrary);
      const space = statfsSync(destinationPath);
      const rawAvailableBytes = Number(space.bavail) * Number(space.bsize);
      if (!Number.isFinite(rawAvailableBytes) || rawAvailableBytes < 0) {
        throw new LibraryServiceError('LIBRARY_NOT_WRITABLE');
      }
      const availableBytes = Math.min(Number.MAX_SAFE_INTEGER, Math.floor(rawAvailableBytes));
      const spaceResult = preflightImportSpace(enumerated.entries, availableBytes);
      if (spaceResult.kind === 'insufficient') {
        const now = Date.now();
        for (const [id, pending] of this.pendingImportSpacePlans) {
          if (pending.expiresAt <= now) this.pendingImportSpacePlans.delete(id);
        }
        while (this.pendingImportSpacePlans.size >= 8) {
          const oldest = this.pendingImportSpacePlans.keys().next().value as string | undefined;
          if (oldest === undefined) break;
          this.pendingImportSpacePlans.delete(oldest);
        }
        const spaceImportId = randomUUID();
        const plan: ImportSpaceShortagePlan = {
          availableBytes: spaceResult.availableBytes,
          importFirstCount: spaceResult.importFirstCount,
          libraryId: input.libraryId,
          requiredBytes: spaceResult.requiredBytes,
          spaceImportId,
          totalFiles: enumerated.entries.length,
        };
        this.pendingImportSpacePlans.set(spaceImportId, {
          createdAt: now,
          expiresAt: now + 5 * 60_000,
          entries: enumerated.entries,
          directories: enumerated.directories,
          skipped: enumerated.skipped,
          input,
          plan,
        });
        return plan;
      }
    }

    input = {
      ...input,
      sourceEntries: enumerated.entries,
      sourceDirectories: enumerated.directories,
      sourceSkipped: enumerated.skipped,
    };
    if (linked) {
      return this.importPathsIntoLinkedFolder({
        libraryId: input.libraryId,
        linkedFolderId: linked.folder_id,
        relativePath: linked.relative_path,
        sourceKind: input.sourceKind,
        sourcePaths: input.sourcePaths,
        sourceEntries: input.sourceEntries,
        moveSourceFiles: input.moveSourceFiles,
        expandImageSequences: input.expandImageSequences === true,
        imageSequenceFps: input.imageSequenceFps,
        ...(input.importSource === undefined ? {} : { importSource: input.importSource }),
        ...(input.targetFolderId === undefined ? {} : { targetFolderId: input.targetFolderId }),
        ...(input.suppressImportedEvent === undefined ? {} : { suppressImportedEvent: input.suppressImportedEvent }),
      });
    }
    const cancelState: TransferCancelState = { cancelled: false };
    const plan = await Promise.resolve(
      this.prepareImport({
        ...input,
        transferCancel: cancelState,
        yieldTransferCheckpoints: true,
      }),
    );
    if (isImportSourceFailurePlan(plan)) return plan;
    if (cancelState.mode === 'stop') {
      cancelState.cancelled = false;
    }
    const finish = (completion: ImportCompletion): ImportCompletion => {
      this.emitManagedImportProgress(
        plan.importId,
        'complete',
        plan.fileCount,
        plan.fileCount,
        plan.totalBytes,
        plan.totalBytes,
      );
      this.activeImports.delete(plan.importId);
      return maybeRecordAutomationImportHistory(this, input, completion);
    };
    try {
      if (input.automationPlan !== undefined) {
        return finish(this.resolveImport({
          importId: plan.importId,
          suspectedDuplicate: 'skip',
          nameConflict: 'keep-both',
        }));
      }
      if (plan.suspectedDuplicateCount !== 0 || plan.nameConflictCount !== 0) {
        return plan;
      }
      return finish(this.resolveImport({
        importId: plan.importId,
        suspectedDuplicate: 'skip',
        nameConflict: 'keep-both',
      }));
    } catch (error) {
      this.activeImports.delete(plan.importId);
      throw error;
    }
  },

  async resolveImportSpaceCancellable(this: LibraryServiceHost, input: {
    libraryId: string;
    spaceImportId: string;
    decision: 'import-first-fitting' | 'cancel';
  }): Promise<
    | { cancelled: true; spaceImportId: string }
    | ImportConflictPlan
    | ImportCompletion
    | ImportSourceFailurePlan
    | ImportSpaceShortagePlan
  > {
    const pending = this.pendingImportSpacePlans.get(input.spaceImportId);
    if (
      !pending
      || pending.expiresAt <= Date.now()
      || pending.input.libraryId !== input.libraryId
    ) {
      this.pendingImportSpacePlans.delete(input.spaceImportId);
      throw new LibraryServiceError('IMPORT_APPLY_FAILED');
    }
    this.pendingImportSpacePlans.delete(input.spaceImportId);
    if (input.decision === 'cancel') {
      return { cancelled: true, spaceImportId: input.spaceImportId };
    }
    const entries = pending.entries.slice(0, pending.plan.importFirstCount);
    if (entries.length === 0) throw new LibraryServiceError('INVALID_SELECTION');
    const neededDirectories = new Set<string>();
    for (const entry of entries) {
      let parent = path.posix.dirname(entry.destinationRelativePath);
      while (parent !== '.') {
        neededDirectories.add(parent);
        parent = path.posix.dirname(parent);
      }
    }
    const directories = pending.directories.filter((directory) =>
      neededDirectories.has(directory),
    );
    return this.prepareOrExecuteImportCancellable({
      ...pending.input,
      sourceEntries: entries,
      sourceDirectories: directories,
      sourceSkipped: pending.skipped,
    });
  },

  async undoImportedAssets(this: LibraryServiceHost, input: {
    libraryId: string;
    undoToken: string;
  }): Promise<{ deletedCount: number; removedFolderCount: number }> {
    const record = this.importUndoRecords.get(input.undoToken);
    if (!record || record.expiresAt <= Date.now() || record.libraryId !== input.libraryId) {
      this.importUndoRecords.delete(input.undoToken);
      throw new LibraryServiceError('IMPORT_NOT_FOUND');
    }
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const remaining = record.assetSnapshots.filter(
      (snapshot) => !record.deletedAssetIds.has(snapshot.assetId),
    );
    if (!record.assetsDeleted) {
      const rows = sqliteAllInChunks<string, {
        asset_id: string;
        relative_file_path: string;
        current_revision_id: string | null;
        updated_at: string;
        location_kind: string;
        deleted_at: string | null;
      }>({
        connection: openLibrary.connection,
        values: remaining.map((snapshot) => snapshot.assetId),
        buildSql: (placeholders) =>
          `SELECT asset_id, relative_file_path, current_revision_id, updated_at,
                  location_kind, deleted_at
             FROM assets
            WHERE asset_id IN (${placeholders})`,
      });
      const rowsById = new Map(rows.map((row) => [row.asset_id, row]));
      // Validate every untouched file first so an edit made after import never
      // turns a multi-file undo into a partial destructive operation.
      for (const snapshot of remaining) {
        const row = rowsById.get(snapshot.assetId);
        if (!row) {
          if (record.diskRemovedAssetIds.has(snapshot.assetId)) {
            record.deletedAssetIds.add(snapshot.assetId);
            continue;
          }
          throw new LibraryServiceError('IMPORT_APPLY_FAILED');
        }
        if (
          row.location_kind !== 'managed'
          || row.deleted_at !== null
          || row.current_revision_id !== snapshot.currentRevisionId
          || row.relative_file_path !== snapshot.relativePath
          || row.updated_at !== snapshot.updatedAt
        ) {
          throw new LibraryServiceError('IMPORT_APPLY_FAILED');
        }
        if (record.diskRemovedAssetIds.has(snapshot.assetId)) continue;
        const stat = lstatSync(this.folderPath(openLibrary, snapshot.relativePath), { bigint: true });
        if (
          stat.isSymbolicLink()
          || !stat.isFile()
          || String(stat.size) !== snapshot.size
          || String(stat.mtimeNs) !== snapshot.mtimeNs
        ) {
          throw new LibraryServiceError('IMPORT_APPLY_FAILED');
        }
      }

      for (const snapshot of remaining) {
        if (record.deletedAssetIds.has(snapshot.assetId)) continue;
        if (!record.diskRemovedAssetIds.has(snapshot.assetId)) {
          try {
            await removePathWithRetry(this.folderPath(openLibrary, snapshot.relativePath), false);
          } catch (error) {
            if (!isMissingPathError(error)) throw serviceError(error, 'LIBRARY_NOT_WRITABLE');
          }
          // Keep progress in the same live undo record. If SQLite fails after
          // the disk removal, a retry finishes the row removal without looking
          // for a file that was already deleted.
          record.diskRemovedAssetIds.add(snapshot.assetId);
        }
        const stillIndexed = openLibrary.connection.prepare(
          'SELECT 1 FROM assets WHERE asset_id = ?',
        ).get(snapshot.assetId);
        if (stillIndexed) this.finalizeDiskDeletedAssetRows(openLibrary, input.libraryId, [snapshot.assetId]);
        record.deletedAssetIds.add(snapshot.assetId);
      }
      record.assetsDeleted = record.deletedAssetIds.size === record.assetSnapshots.length;
      if (!record.assetsDeleted) throw new LibraryServiceError('IMPORT_APPLY_FAILED');
    }

    const nonEmptyDirectories = new Set<string>();
    for (const relativePath of [...record.directories].sort((left, right) =>
      right.split('/').length - left.split('/').length || right.localeCompare(left),
    )) {
      try {
        rmdirSync(this.folderPath(openLibrary, relativePath));
      } catch (error) {
        if (isMissingPathError(error)) continue;
        if (hasErrorCode(error, 'ENOTEMPTY') || hasErrorCode(error, 'EEXIST')) {
          nonEmptyDirectories.add(relativePath);
          continue;
        }
        throw serviceError(error, 'LIBRARY_NOT_WRITABLE');
      }
    }

    const folderRows = [...record.folders].sort((left, right) =>
      right.relativePath.split('/').length - left.relativePath.split('/').length
      || right.relativePath.localeCompare(left.relativePath),
    );
    for (const folder of folderRows) {
      if (record.removedFolderIds.has(folder.folderId) || nonEmptyDirectories.has(folder.relativePath)) continue;
      const row = openLibrary.connection.prepare(
        'SELECT 1 FROM managed_folders WHERE folder_id = ?',
      ).get(folder.folderId);
      if (!row) {
        record.removedFolderIds.add(folder.folderId);
        continue;
      }
      const remainingAssets = openLibrary.connection.prepare(
        'SELECT 1 FROM assets WHERE managed_folder_id = ? LIMIT 1',
      ).get(folder.folderId);
      const remainingChildren = openLibrary.connection.prepare(
        'SELECT 1 FROM managed_folders WHERE parent_folder_id = ? LIMIT 1',
      ).get(folder.folderId);
      if (remainingAssets || remainingChildren) continue;
      const removed = openLibrary.connection.prepare(
        `DELETE FROM managed_folders
          WHERE folder_id = ?
            AND NOT EXISTS (SELECT 1 FROM assets WHERE managed_folder_id = ?)
            AND NOT EXISTS (SELECT 1 FROM managed_folders WHERE parent_folder_id = ?)`,
      ).run(folder.folderId, folder.folderId, folder.folderId).changes;
      if (removed > 0) record.removedFolderIds.add(folder.folderId);
    }
    this.importUndoRecords.delete(input.undoToken);
    return {
      deletedCount: record.logicalAssetCount,
      removedFolderCount: record.removedFolderIds.size,
    };
  },

  async resolveImportCancellable(this: LibraryServiceHost, 
    input: Parameters<LibraryServiceHost['resolveImport']>[0],
  ): Promise<ImportCompletion> {
    if (!this.activeImports.has(input.importId)) {
      this.activeImports.set(input.importId, { cancelled: false });
    }
    try {
      const completion = this.resolveImport(input);
      this.emitManagedImportProgress(
        input.importId,
        'complete',
        completion.importedCount + completion.replacedCount + completion.skippedCount,
        completion.importedCount + completion.replacedCount + completion.skippedCount,
        0,
        0,
      );
      return completion;
    } catch (error) {
      this.activeImports.delete(input.importId);
      throw error;
    } finally {
      this.activeImports.delete(input.importId);
    }
  },
};
