import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { pathIsWithin } from '../../path-utils';
import { type EagleAssetCandidate, type EagleFolderNode, EagleLibraryReadError, readEagleAssetCandidate, readEagleLibraryRoot, sumEagleLibrarySourceBytes } from '../../eagle-library';
import { existsSync, lstatSync, mkdirSync, realpathSync, renameSync, rmdirSync, rmSync, utimesSync } from 'node:fs';
import { normalizeAbsolutePath, normalizeAssetFileBaseName, normalizeRelativeAssetPath, portablePathIdentity } from '../../library-rules';
import { assertNameWithinFsLimit, copyFileExclusive, copyNameCandidates, hasErrorCode, isMissingPathError, sameDestinationSnapshot, sha256FileAtPath, sourceSnapshot, transferCheckpoint } from '../infra/process-and-fs-runtime';
import { type BillfishAssetCandidate, BillfishLibraryReadError, readBillfishLibrary } from '../../billfish-library';
import { type EagleCopiedThumbnail, type EagleImportedMetadata, type ExistingAssetRow, type ExistingDestination, type ImportAction, type ImportSourceEntry, type ImportUndoAssetSnapshot, type ImportUndoFolderSnapshot, LibraryServiceError, type ManagedFolderRow, type OpenLibrary, type OperationManifest, assertRecoveryOwnership, serviceError, SimulatedCrashError, type Statement, type TransferCancelState } from '../infra/domain-models-and-errors';
import { directImageMimeForExtension } from '../../../shared/media-formats';
import { LibraryServiceState } from '../service-core';
import { LibraryParentError, resolveWritableLibraryParent } from '../../library-parent';
import { isImportSourceFailurePlan } from '../../../shared/import-outcome';
import { ImportDestinationDirectoryCache } from '../../import-destination-directory-cache';
import { DEFAULT_IMAGE_SEQUENCE_FPS, detectImageSequences } from '../../../shared/image-sequence';
import { type LibraryJobLease, renewJobLeaseIfDue, LibraryWriteCoordinator, LibraryWriteCoordinatorError } from '../../library-write-coordinator';
import { sqliteAllInChunks } from '../../sqlite-in';
import { SHARP_VERSION } from '../infra/media-and-url-utils';
import { buildFreshImportedAssetSearchRow, IMPORT_COMMIT_SUB_BATCH_SIZE, type PreparedDimensionArtifactFile, writeExtractedDimensionArtifactFile } from '../../import-pipeline-fastpath';
import type { BillfishImportResult, EagleImportResult, ImportCompletion, ImportConflictPlan, ImportProgressEvent, InternalLibrarySummary } from '../../../shared/protocol/responses';
import type { NameConflictDecision, SuspectedDuplicateDecision } from '../../../shared/protocol/requests';
import type { LibraryServiceHost } from '../service-host';
import type { AssetSummary } from '../../../shared/asset-types';

export interface ExternalImportersCommitPublic {
  importEagleLibrary(input: {
    libraryId: string;
    sourceRootPath: string;
    placeInSourceSubfolder?: boolean;
  }): Promise<EagleImportResult>;
  inspectEagleLibrary(sourceRootPath: string): { displayName: string };
  openEagleLibrary(input: {
    sourceRootPath: string;
    selectedParentPath: string;
    displayName: string;
  }): Promise<InternalLibrarySummary>;
  importBillfishLibrary(input: {
    libraryId: string;
    sourceRootPath: string;
    placeInSourceSubfolder?: boolean;
  }): Promise<BillfishImportResult>;
  inspectBillfishLibrary(sourceRootPath: string, sourceDisplayName?: string): { displayName: string };
  openBillfishLibrary(input: {
    sourceRootPath: string;
    selectedParentPath: string;
    displayName: string;
  }): Promise<InternalLibrarySummary>;
  abandonImport(importId: string): string;
  resolveImport(input: {
    importId: string;
    suspectedDuplicate: SuspectedDuplicateDecision;
    nameConflict: NameConflictDecision;
  }): ImportCompletion;
}

export interface ExternalImportersCommitInternal {
  ensureEagleCollections(openLibrary: OpenLibrary, folders: readonly EagleFolderNode[]): Map<string, string>;
  ensureEagleTags(openLibrary: OpenLibrary, items: readonly EagleAssetCandidate[], tagIdsByName: Map<string, string>): void;
  buildExternalImportSubfolderName(sourceKind: 'Eagle' | 'Billfish', displayName: string): string;
  eagleImportEntry(sourceRootPath: string, item: EagleAssetCandidate, collectionIdsByFolder: ReadonlyMap<string, string>, tagIdsByName: ReadonlyMap<string, string>, subfolderPrefix?: string): ImportSourceEntry | null;
  ensureBillfishTags(openLibrary: OpenLibrary, items: readonly BillfishAssetCandidate[], tagIdsByName: Map<string, string>): void;
  billfishImportEntry(sourceRootPath: string, item: BillfishAssetCandidate, tagIdsByName: ReadonlyMap<string, string>, subfolderPrefix?: string): ImportSourceEntry | null;
  wrapEagleImportStageError(error: unknown, reason: 'IMPORT_COPY_FAILED' | 'IMPORT_REGISTER_FAILED'): LibraryServiceError;
  copyEagleThumbnailFile(openLibrary: OpenLibrary, destinationRelativePath: string, metadata: EagleImportedMetadata): EagleCopiedThumbnail | undefined;
  insertCopiedEagleThumbnail(openLibrary: OpenLibrary, assetId: string, revisionId: string, copied: EagleCopiedThumbnail): void;
  persistEagleThumbnailArtifact(openLibrary: OpenLibrary, assetId: string, revisionId: string, destinationRelativePath: string, metadata: EagleImportedMetadata): void;
}

export const externalImportersCommitDomain: ExternalImportersCommitPublic & ExternalImportersCommitInternal & ThisType<LibraryServiceHost> = {
  ensureEagleCollections(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    folders: readonly EagleFolderNode[],
  ): Map<string, string> {
    const collectionIdsByFolder = new Map<string, string>();
    const now = new Date().toISOString();
    openLibrary.connection.transaction(() => {
      for (const folder of folders) {
        const parentId = folder.parentFolderId === null
          ? null
          : (collectionIdsByFolder.get(folder.parentFolderId) ?? null);
        const existing = parentId === null
          ? openLibrary.connection
              .prepare(
                `SELECT collection_id FROM collections
                   WHERE library_id = ? AND parent_id IS NULL
                     AND name = ? COLLATE NOCASE
                   ORDER BY position, collection_id
                   LIMIT 1`,
              )
              .get(openLibrary.summary.libraryId, folder.name) as { collection_id: string } | undefined
          : openLibrary.connection
              .prepare(
                `SELECT collection_id FROM collections
                   WHERE library_id = ? AND parent_id = ?
                     AND name = ? COLLATE NOCASE
                   ORDER BY position, collection_id
                   LIMIT 1`,
              )
              .get(openLibrary.summary.libraryId, parentId, folder.name) as { collection_id: string } | undefined;
        if (existing) {
          collectionIdsByFolder.set(folder.folderId, existing.collection_id);
          continue;
        }

        const maxPosition = parentId === null
          ? openLibrary.connection
              .prepare(
                'SELECT COALESCE(MAX(position), -1) AS max_position FROM collections WHERE library_id = ? AND parent_id IS NULL',
              )
              .get(openLibrary.summary.libraryId) as { max_position: number }
          : openLibrary.connection
              .prepare(
                'SELECT COALESCE(MAX(position), -1) AS max_position FROM collections WHERE library_id = ? AND parent_id = ?',
              )
              .get(openLibrary.summary.libraryId, parentId) as { max_position: number };
        const collectionId = randomUUID();
        openLibrary.connection
          .prepare(
            `INSERT INTO collections
               (collection_id, library_id, parent_id, name, description, cover_asset_id,
                position, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
          )
          .run(
            collectionId,
            openLibrary.summary.libraryId,
            parentId,
            folder.name,
            folder.description,
            maxPosition.max_position + 1,
            now,
            now,
          );
        collectionIdsByFolder.set(folder.folderId, collectionId);
      }
    })();
    return collectionIdsByFolder;
  },

  ensureEagleTags(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    items: readonly EagleAssetCandidate[],
    tagIdsByName: Map<string, string>,
  ): void {
    const names = new Set(items.flatMap((item) => item.tags));
    const now = new Date().toISOString();
    openLibrary.connection.transaction(() => {
      for (const name of names) {
        if (tagIdsByName.has(name)) continue;
        const existing = openLibrary.connection
          .prepare(
            'SELECT tag_id FROM tags WHERE library_id = ? AND name = ? COLLATE NOCASE LIMIT 1',
          )
          .get(openLibrary.summary.libraryId, name) as { tag_id: string } | undefined;
        if (existing) {
          tagIdsByName.set(name, existing.tag_id);
          continue;
        }
        const tagId = randomUUID();
        openLibrary.connection
          .prepare(
            'INSERT OR IGNORE INTO tags (tag_id, library_id, name, created_at) VALUES (?, ?, ?, ?)',
          )
          .run(tagId, openLibrary.summary.libraryId, name, now);
        const inserted = openLibrary.connection
          .prepare(
            'SELECT tag_id FROM tags WHERE library_id = ? AND name = ? COLLATE NOCASE LIMIT 1',
          )
          .get(openLibrary.summary.libraryId, name) as { tag_id: string } | undefined;
        if (inserted) tagIdsByName.set(name, inserted.tag_id);
      }
    })();
  },

  buildExternalImportSubfolderName(this: LibraryServiceHost, 
    sourceKind: 'Eagle' | 'Billfish',
    displayName: string,
  ): string {
    const cleaned = displayName
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/gu, ' ')
      .replace(/\s+/g, ' ')
      .replace(/^\.+|\.+$/g, '')
      .trim()
      .slice(0, 100);
    if (!cleaned) return sourceKind;
    const lower = cleaned.toLowerCase();
    const prefixLower = sourceKind.toLowerCase();
    if (
      lower === prefixLower ||
      lower.startsWith(`${prefixLower} `) ||
      lower.startsWith(`${prefixLower}-`) ||
      lower.startsWith(`${prefixLower}_`)
    ) {
      return cleaned;
    }
    return `${sourceKind} - ${cleaned}`;
  },

  eagleImportEntry(this: LibraryServiceHost, 
    sourceRootPath: string,
    item: EagleAssetCandidate,
    collectionIdsByFolder: ReadonlyMap<string, string>,
    tagIdsByName: ReadonlyMap<string, string>,
    subfolderPrefix?: string,
  ): ImportSourceEntry | null {
    try {
      const resolvedSourcePath = path.resolve(item.sourcePath);
      if (!pathIsWithin(sourceRootPath, resolvedSourcePath)) {
        throw new EagleLibraryReadError('Eagle source escaped its library root.');
      }
      const sourceStat = lstatSync(resolvedSourcePath, { bigint: true });
      if (
        sourceStat.isSymbolicLink()
        || !sourceStat.isFile()
        || sourceStat.size > BigInt(Number.MAX_SAFE_INTEGER)
      ) {
        throw new EagleLibraryReadError('Eagle source is no longer a regular file.');
      }
      const fileName = normalizeAssetFileBaseName(path.basename(item.sourcePath));
      const destinationRelativePath = normalizeRelativeAssetPath(
        subfolderPrefix ? `${subfolderPrefix}/${fileName}` : fileName,
      );
      const tagIds = [...new Set(
        item.tags
          .map((tag) => tagIdsByName.get(tag))
          .filter((tagId): tagId is string => tagId !== undefined),
      )];
      const collectionIds = [...new Set(
        item.folderIds
          .map((folderId) => collectionIdsByFolder.get(folderId))
          .filter((collectionId): collectionId is string => collectionId !== undefined),
      )];
      return {
        byteSize: Number(sourceStat.size),
        destinationRelativePath,
        eagleMetadata: {
          collectionIds,
          description: item.description,
          rating: item.rating,
          sourceModifiedAtMs: item.sourceModifiedAtMs,
          sourcePageUrl: item.sourcePageUrl,
          sourceRootPath,
          tagIds,
          thumbnailPath: item.thumbnailPath ? path.resolve(item.thumbnailPath) : null,
          ...(item.width && item.height
            ? { width: item.width, height: item.height }
            : {}),
        },
        sourceSnapshot: sourceSnapshot(sourceStat),
        sourcePath: resolvedSourcePath,
      };
    } catch (error) {
      this.diagnose('eagle-import.item-skipped', error, { itemId: item.itemId });
      return null;
    }
  },

  ensureBillfishTags(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    items: readonly BillfishAssetCandidate[],
    tagIdsByName: Map<string, string>,
  ): void {
    const names = new Set(items.flatMap((item) => item.metadata?.tags ?? []));
    const now = new Date().toISOString();
    openLibrary.connection.transaction(() => {
      for (const name of names) {
        if (tagIdsByName.has(name)) continue;
        const existing = openLibrary.connection
          .prepare(
            'SELECT tag_id FROM tags WHERE library_id = ? AND name = ? COLLATE NOCASE LIMIT 1',
          )
          .get(openLibrary.summary.libraryId, name) as { tag_id: string } | undefined;
        if (existing) {
          tagIdsByName.set(name, existing.tag_id);
          continue;
        }
        const tagId = randomUUID();
        openLibrary.connection
          .prepare(
            'INSERT OR IGNORE INTO tags (tag_id, library_id, name, created_at) VALUES (?, ?, ?, ?)',
          )
          .run(tagId, openLibrary.summary.libraryId, name, now);
        const inserted = openLibrary.connection
          .prepare(
            'SELECT tag_id FROM tags WHERE library_id = ? AND name = ? COLLATE NOCASE LIMIT 1',
          )
          .get(openLibrary.summary.libraryId, name) as { tag_id: string } | undefined;
        if (inserted) tagIdsByName.set(name, inserted.tag_id);
      }
    })();
  },

  billfishImportEntry(this: LibraryServiceHost, 
    sourceRootPath: string,
    item: BillfishAssetCandidate,
    tagIdsByName: ReadonlyMap<string, string>,
    subfolderPrefix?: string,
  ): ImportSourceEntry | null {
    try {
      const resolvedSourcePath = path.resolve(item.sourcePath);
      if (!pathIsWithin(sourceRootPath, resolvedSourcePath)) {
        throw new BillfishLibraryReadError('Billfish source escaped its library root.');
      }
      const sourceStat = lstatSync(resolvedSourcePath, { bigint: true });
      if (
        sourceStat.isSymbolicLink()
        || !sourceStat.isFile()
        || sourceStat.size > BigInt(Number.MAX_SAFE_INTEGER)
      ) {
        throw new BillfishLibraryReadError('Billfish source is no longer a regular file.');
      }
      const destinationRelativePath = normalizeRelativeAssetPath(
        subfolderPrefix ? `${subfolderPrefix}/${item.relativePath}` : item.relativePath,
      );
      const metadata = item.metadata;
      const tagIds = [...new Set(
        (metadata?.tags ?? [])
          .map((tag) => tagIdsByName.get(tag))
          .filter((tagId): tagId is string => tagId !== undefined),
      )];
      return {
        byteSize: Number(sourceStat.size),
        destinationRelativePath,
        eagleMetadata: metadata
          ? {
              collectionIds: [],
              description: metadata.description,
              rating: metadata.rating,
              sourceModifiedAtMs: item.sourceModifiedAtMs,
              sourcePageUrl: metadata.sourcePageUrl,
              sourceRootPath,
              tagIds,
              thumbnailPath: metadata.thumbnailPath ? path.resolve(metadata.thumbnailPath) : null,
              thumbnailGeneratorVersion: 'billfish-thumbnail@1',
            }
          : undefined,
        sourceSnapshot: sourceSnapshot(sourceStat),
        sourcePath: resolvedSourcePath,
      };
    } catch (error) {
      this.diagnose('billfish-import.item-skipped', error, {
        relativePath: item.relativePath,
      });
      return null;
    }
  },

  wrapEagleImportStageError(this: LibraryServiceHost, 
    error: unknown,
    reason: 'IMPORT_COPY_FAILED' | 'IMPORT_REGISTER_FAILED',
  ): LibraryServiceError {
    if (error instanceof LibraryServiceError && error.code === 'CANCELLED') {
      return error;
    }
    if (error instanceof LibraryServiceError && error.reason) {
      return new LibraryServiceError('IMPORT_APPLY_FAILED', {
        cause: error,
        reason: error.reason,
      });
    }
    return new LibraryServiceError('IMPORT_APPLY_FAILED', { cause: error, reason });
  },

  /**
   * Eagle already stores a bounded still preview beside every normal item.
   * Keep that preview as Serpent's ready card artifact; importing a video
   * must not decode the full source merely to make the first screen visible.
   */
    copyEagleThumbnailFile(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    destinationRelativePath: string,
    metadata: EagleImportedMetadata,
  ): EagleCopiedThumbnail | undefined {
    if (!metadata.thumbnailPath) return undefined;
    const canonicalRoot = path.resolve(metadata.sourceRootPath);
    const resolvedThumbnailPath = path.resolve(metadata.thumbnailPath);
    if (!pathIsWithin(canonicalRoot, resolvedThumbnailPath)) {
      throw new EagleLibraryReadError('Eagle thumbnail escaped its library root.');
    }
    const thumbnailStat = lstatSync(resolvedThumbnailPath, { bigint: true });
    if (
      thumbnailStat.isSymbolicLink()
      || !thumbnailStat.isFile()
      || thumbnailStat.size <= 0n
      || thumbnailStat.size > BigInt(Number.MAX_SAFE_INTEGER)
    ) {
      throw new EagleLibraryReadError('Eagle thumbnail is not a supported regular file.');
    }
    const extension = path.extname(resolvedThumbnailPath).toLowerCase();
    const mimeType = directImageMimeForExtension(extension);
    if (!mimeType || !mimeType.startsWith('image/')) {
      throw new EagleLibraryReadError('Eagle thumbnail format is not supported.');
    }
    const artifactId = randomUUID();
    const artifactRelPath = `${artifactId}${extension || '.png'}`;
    const artifactsDir = this.artifactsDir(openLibrary);
    const artifactAbsPath = path.join(artifactsDir, artifactRelPath);
    if (!this.artifactsDirReady.has(openLibrary)) {
      mkdirSync(artifactsDir, { recursive: true });
      this.artifactsDirReady.add(openLibrary);
    }
    copyFileExclusive(resolvedThumbnailPath, artifactAbsPath);
    // Do not decode or trust the source metadata here. Copy-first must publish
    // the card without blocking the import, while the low-priority job below
    // performs a bounded pixel validation before it can retire this legacy
    // generator marker. This also keeps a truncated file from becoming a
    // permanently "verified" artifact merely because its header was readable.
    return {
      artifactAbsPath,
      artifactId,
      artifactKind: LibraryServiceState.detectMediaType(destinationRelativePath) === 'video'
        ? 'video_poster'
        : 'thumbnail',
      artifactRelPath,
      byteSize: Number(thumbnailStat.size),
      generatorVersion: metadata.thumbnailGeneratorVersion ?? 'eagle-thumbnail@1',
      height: metadata.height ?? null,
      mimeType,
      width: metadata.width ?? null,
    };
  },

  insertCopiedEagleThumbnail(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    assetId: string,
    revisionId: string,
    copied: EagleCopiedThumbnail,
  ): void {
    const now = new Date().toISOString();
    openLibrary.connection
      .prepare(
        `UPDATE revision_artifacts
            SET invalidated_at = ?
          WHERE revision_id = ? AND kind = ? AND invalidated_at IS NULL`,
      )
      .run(now, revisionId, copied.artifactKind);
    openLibrary.connection
      .prepare(
        `INSERT INTO revision_artifacts
           (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
            width, height, generator_version, status, generated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ready', ?)`,
      )
      .run(
        copied.artifactId,
        revisionId,
        copied.artifactKind,
        copied.mimeType,
        copied.byteSize,
        copied.artifactRelPath,
        copied.width,
        copied.height,
        copied.generatorVersion,
        now,
      );
    // Every copied preview is verified in the background, including a small
    // one. Header dimensions and metadata are not sufficient to prove that
    // the compressed pixel stream is readable.
    this.enqueueImportedThumbnailNormalizationJob(openLibrary, assetId, revisionId);
  },

  persistEagleThumbnailArtifact(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    assetId: string,
    revisionId: string,
    destinationRelativePath: string,
    metadata: EagleImportedMetadata,
  ): void {
    let artifactAbsPath: string | undefined;
    try {
      const copied = this.copyEagleThumbnailFile(
        openLibrary,
        destinationRelativePath,
        metadata,
      );
      if (!copied) return;
      artifactAbsPath = copied.artifactAbsPath;
      openLibrary.connection.transaction(() => {
        this.insertCopiedEagleThumbnail(openLibrary, assetId, revisionId, copied);
      })();
    } catch (error) {
      if (artifactAbsPath) rmSync(artifactAbsPath, { force: true });
      this.diagnose('eagle-import.thumbnail-skipped', error, {
        assetId,
        reason: 'EAGLE_THUMBNAIL_FAILED',
      });
    }
  },

  async importEagleLibrary(this: LibraryServiceHost, input: {
    libraryId: string;
    sourceRootPath: string;
    placeInSourceSubfolder?: boolean;
  }): Promise<EagleImportResult> {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    const importId = randomUUID();
    const cancelState: TransferCancelState = { cancelled: false };
    this.activeImports.set(importId, cancelState);
    let totalFiles = 0;
    let totalBytes = 0;
    let filesProcessed = 0;
    let bytesProcessed = 0;
    const emitEagleProgress = (
      phase: ImportProgressEvent['phase'],
      processedFiles = filesProcessed,
      processedBytes = bytesProcessed,
    ): void => {
      this.emitProgress({
        type: 'import.progress',
        importId,
        phase,
        cancelable: true,
        filesProcessed: processedFiles,
        totalFiles,
        bytesProcessed: processedBytes,
        totalBytes,
      });
    };
    const throwIfCancelled = (): void => {
      if (!cancelState.cancelled) return;
      emitEagleProgress('cancelled');
      throw new LibraryServiceError('CANCELLED');
    };

    emitEagleProgress('validate', 0, 0);
    let root: ReturnType<typeof readEagleLibraryRoot>;
    try {
      root = readEagleLibraryRoot(input.sourceRootPath);
    } catch (error) {
      emitEagleProgress('failed');
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
        cause: error,
        reason: 'EAGLE_METADATA_UNREADABLE',
      });
    }

    totalFiles = root.infoDirectoryNames.length;
    emitEagleProgress('validate', 0, 0);
    try {
      throwIfCancelled();
      const collectionIdsByFolder = this.ensureEagleCollections(openLibrary, root.folders);
      emitEagleProgress('validate', 0, 0);
      await transferCheckpoint();
      throwIfCancelled();
      const imagesPath = root.imagesPath;
      if (!imagesPath || root.infoDirectoryNames.length === 0) {
        emitEagleProgress('complete', 0, 0);
        return {
          sourceDisplayName: root.displayName,
          fileCount: 0,
          importedCount: 0,
          assetCount: 0,
          skippedCount: 0,
          replacedCount: 0,
          collectionCount: collectionIdsByFolder.size,
          tagCount: 0,
          invalidItemCount: 0,
          assets: [],
        };
      }
      const sizeScanBatch = 256;
      for (let offset = 0; offset < root.infoDirectoryNames.length; offset += sizeScanBatch) {
        throwIfCancelled();
        const slice = root.infoDirectoryNames.slice(offset, offset + sizeScanBatch);
        totalBytes += sumEagleLibrarySourceBytes(imagesPath, slice);
        emitEagleProgress('validate', Math.min(totalFiles, offset + slice.length), 0);
        await transferCheckpoint();
      }
      emitEagleProgress('validate', 0, 0);
      let importedCount = 0;
      let skippedCount = 0;
      let replacedCount = 0;
      let invalidItemCount = 0;
      const sampleAssets: AssetSummary[] = [];
      const tagIdsByName = new Map<string, string>();
      const batchSize = 128;
      const destinationIndex = this.managedDestinationIndex(openLibrary);
      let lastCopyProgressAt = 0;
      const emitCopyProgress = (force = false): void => {
        const now = Date.now();
        if (!force && now - lastCopyProgressAt < 250) return;
        lastCopyProgressAt = now;
        emitEagleProgress('copy');
      };

      for (let offset = 0; offset < root.infoDirectoryNames.length; offset += batchSize) {
        throwIfCancelled();
        const infoNames = root.infoDirectoryNames.slice(offset, offset + batchSize);
        emitEagleProgress('validate', offset, bytesProcessed);
        const items: EagleAssetCandidate[] = [];
        for (const infoDirectoryName of infoNames) {
          const result = readEagleAssetCandidate(imagesPath, infoDirectoryName);
          if ('item' in result) {
            items.push(result.item);
            continue;
          }
          skippedCount += 1;
          if (result.invalid) invalidItemCount += 1;
        }
        this.ensureEagleTags(openLibrary, items, tagIdsByName);
        const batch: ImportSourceEntry[] = [];
        for (const item of items) {
          const eagleSubfolderPrefix = input.placeInSourceSubfolder
            ? this.buildExternalImportSubfolderName('Eagle', root.displayName)
            : undefined;
          const entry = this.eagleImportEntry(
            root.sourceRootPath,
            item,
            collectionIdsByFolder,
            tagIdsByName,
            eagleSubfolderPrefix,
          );
          if (entry) batch.push(entry);
          else {
            skippedCount += 1;
            invalidItemCount += 1;
          }
        }
        const batchBytesBefore = bytesProcessed;
        let batchBytesCopied = 0;
        if (batch.length > 0) {
          let plan;
          try {
            plan = this.prepareImport({
              libraryId: input.libraryId,
              sourceKind: 'files',
              sourcePaths: batch.map((entry) => entry.sourcePath),
              sourceEntries: batch,
              sourceDirectories: input.placeInSourceSubfolder
                ? [this.buildExternalImportSubfolderName('Eagle', root.displayName)]
                : [],
              createImageSequence: false,
              dedupeSameNameByContent: true,
              skipLibraryDuplicateScan: true,
              skipContentHash: true,
              destinationIndex,
              onStagedEntry: (batchProcessed, stagedBytes) => {
                throwIfCancelled();
                batchBytesCopied += stagedBytes;
                filesProcessed = offset + batchProcessed;
                bytesProcessed = batchBytesBefore + batchBytesCopied;
                emitCopyProgress();
              },
              suppressAssetChangeEvents: true,
            });
          } catch (error) {
            throw this.wrapEagleImportStageError(error, 'IMPORT_COPY_FAILED');
          }
          let completion;
          try {
            completion = this.resolveImport({
              importId: plan.importId,
              suspectedDuplicate: 'skip',
              nameConflict: 'keep-both',
            });
          } catch (error) {
            throw this.wrapEagleImportStageError(error, 'IMPORT_REGISTER_FAILED');
          }
          importedCount += completion.importedCount;
          skippedCount += completion.skippedCount;
          replacedCount += completion.replacedCount;
          this.suppressAutoAnalysisForAssets(
            input.libraryId,
            completion.assets.map((asset) => asset.assetId),
          );
          if (sampleAssets.length < 300) {
            sampleAssets.push(...completion.assets.slice(0, 300 - sampleAssets.length));
          }
          if (completion.importedCount + completion.replacedCount > 0) {
            this.options.onAssetsChanged?.({
              type: 'asset.changed',
              libraryId: input.libraryId,
              changedCount: completion.importedCount + completion.replacedCount,
              missingCount: 0,
              source: 'client',
              nativeDragPathsChanged: true,
            });
          }
        }
        filesProcessed = Math.min(totalFiles, offset + infoNames.length);
        bytesProcessed = Math.min(totalBytes, batchBytesBefore + items.reduce((total, item) => total + item.byteSize, 0));
        emitCopyProgress(true);
        await transferCheckpoint();
        throwIfCancelled();
      }
      emitEagleProgress('complete', totalFiles, totalBytes);
      return {
        sourceDisplayName: root.displayName,
        fileCount: root.infoDirectoryNames.length,
        importedCount,
        assetCount: importedCount,
        skippedCount,
        replacedCount,
        collectionCount: collectionIdsByFolder.size,
        tagCount: tagIdsByName.size,
        invalidItemCount,
        assets: sampleAssets,
      };
    } catch (error) {
      if (error instanceof LibraryServiceError && error.code === 'CANCELLED') throw error;
      emitEagleProgress('failed');
      throw error;
    } finally {
      this.activeImports.delete(importId);
    }
  },

  /**
   * Read Eagle root metadata and return the default Serpent display name.
   * Main keeps the source path; Renderer only receives this name for the
   * rename panel that precedes choosing a save location.
   */
    inspectEagleLibrary(this: LibraryServiceHost, sourceRootPath: string): { displayName: string } {
    let root: ReturnType<typeof readEagleLibraryRoot>;
    try {
      root = readEagleLibraryRoot(sourceRootPath);
    } catch (error) {
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
        cause: error,
        reason: 'EAGLE_METADATA_UNREADABLE',
      });
    }
    const displayName = root.displayName.trim() || path.basename(root.sourceRootPath);
    return { displayName };
  },

  /**
   * Convert an Eagle library into a new Serpent library at a user-chosen
   * parent directory and open the converted result. The Eagle directory is
   * never modified; this is the implementation behind the library-name
   * menu's "Open Eagle library" action. Main inspects the source, the user
   * confirms a display name, then Main collects the Serpent save location
   * before this command runs. After that destination is chosen, Main closes
   * any previously open library before conversion starts.
   */
    async openEagleLibrary(this: LibraryServiceHost, input: {
    sourceRootPath: string;
    selectedParentPath: string;
    displayName: string;
  }): Promise<InternalLibrarySummary> {
    let root: ReturnType<typeof readEagleLibraryRoot>;
    try {
      root = readEagleLibraryRoot(input.sourceRootPath);
    } catch (error) {
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
        cause: error,
        reason: 'EAGLE_METADATA_UNREADABLE',
      });
    }

    let sourceRoot: string;
    let parentPath: string;
    try {
      sourceRoot = realpathSync(normalizeAbsolutePath(input.sourceRootPath));
      parentPath = resolveWritableLibraryParent({
        selectedParentPath: input.selectedParentPath,
        sourceRootPath: sourceRoot,
        createIfMissing: true,
      });
    } catch (error) {
      if (error instanceof LibraryParentError) {
        throw new LibraryServiceError(error.code, { reason: error.reason, cause: error });
      }
      throw serviceError(error, 'INVALID_LIBRARY_PATH');
    }

    const displayName = input.displayName.trim() || root.displayName.trim() || path.basename(sourceRoot);
    let created: InternalLibrarySummary | undefined;
    try {
      created = this.createLibrary({
        displayName,
        selectedParentPath: parentPath,
      });
      await this.importEagleLibrary({
        libraryId: created.libraryId,
        sourceRootPath: sourceRoot,
      });
      return created;
    } catch (error) {
      if (created) {
        try {
          this.closeLibrary(created.libraryId);
        } catch {
          // Best-effort close before removing a conversion that did not finish.
        }
        try {
          rmSync(created.libraryPath, { force: true, recursive: true });
        } catch (cleanupError) {
          this.diagnose('eagle-open.cleanup', cleanupError, {
            libraryPath: created.libraryPath,
          });
        }
      }
      throw error;
    }
  },

  async importBillfishLibrary(this: LibraryServiceHost, input: {
    libraryId: string;
    sourceRootPath: string;
    placeInSourceSubfolder?: boolean;
  }): Promise<BillfishImportResult> {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    const importId = randomUUID();
    const cancelState: TransferCancelState = { cancelled: false };
    this.activeImports.set(importId, cancelState);
    let totalFiles = 0;
    let totalBytes = 0;
    let filesProcessed = 0;
    let bytesProcessed = 0;
    const emitBillfishProgress = (
      phase: ImportProgressEvent['phase'],
      processedFiles = filesProcessed,
      processedBytes = bytesProcessed,
    ): void => {
      this.emitProgress({
        type: 'import.progress',
        importId,
        phase,
        cancelable: true,
        filesProcessed: processedFiles,
        totalFiles,
        bytesProcessed: processedBytes,
        totalBytes,
      });
    };
    const throwIfCancelled = (): void => {
      if (!cancelState.cancelled) return;
      emitBillfishProgress('cancelled');
      throw new LibraryServiceError('CANCELLED');
    };

    emitBillfishProgress('validate', 0, 0);
    let root: ReturnType<typeof readBillfishLibrary>;
    try {
      root = readBillfishLibrary(input.sourceRootPath);
    } catch (error) {
      emitBillfishProgress('failed');
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
        cause: error,
        reason: 'BILLFISH_METADATA_UNREADABLE',
      });
    }

    totalFiles = root.items.length;
    totalBytes = root.items.reduce((total, item) => total + item.byteSize, 0);
    const tagIdsByName = new Map<string, string>();
    let importedCount = 0;
    let skippedCount = root.skippedCount;
    let replacedCount = 0;
    let invalidItemCount = root.skippedCount;
    let metadataCount = 0;
    const sampleAssets: AssetSummary[] = [];
    const batchSize = 128;
    const destinationIndex = this.managedDestinationIndex(openLibrary);
    let lastCopyProgressAt = 0;
    const emitCopyProgress = (force = false): void => {
      const now = Date.now();
      if (!force && now - lastCopyProgressAt < 250) return;
      lastCopyProgressAt = now;
      emitBillfishProgress('copy');
    };

    try {
      for (let offset = 0; offset < root.items.length; offset += batchSize) {
        throwIfCancelled();
        const items = root.items.slice(offset, offset + batchSize);
        emitBillfishProgress('validate', offset, bytesProcessed);
        this.ensureBillfishTags(openLibrary, items, tagIdsByName);
        const batch: ImportSourceEntry[] = [];
        const billfishSubfolderPrefix = input.placeInSourceSubfolder
          ? this.buildExternalImportSubfolderName('Billfish', root.displayName)
          : undefined;
        for (const item of items) {
          const entry = this.billfishImportEntry(
            root.sourceRootPath,
            item,
            tagIdsByName,
            billfishSubfolderPrefix,
          );
          if (entry) {
            batch.push(entry);
            if (item.metadata) metadataCount += 1;
          } else {
            skippedCount += 1;
            invalidItemCount += 1;
          }
        }
        const batchBytesBefore = bytesProcessed;
        let batchBytesCopied = 0;
        if (batch.length > 0) {
          let plan: ImportConflictPlan;
          try {
            const prepared = this.prepareImport({
              libraryId: input.libraryId,
              sourceKind: 'files',
              sourcePaths: batch.map((entry) => entry.sourcePath),
              sourceEntries: batch,
              sourceDirectories: billfishSubfolderPrefix
                ? [
                    billfishSubfolderPrefix,
                    ...root.directories.map((dir) => `${billfishSubfolderPrefix}/${dir}`),
                  ]
                : root.directories,
              createImageSequence: false,
              dedupeSameNameByContent: true,
              skipLibraryDuplicateScan: true,
              skipContentHash: true,
              destinationIndex,
              onStagedEntry: (batchProcessed, stagedBytes) => {
                throwIfCancelled();
                batchBytesCopied += stagedBytes;
                filesProcessed = offset + batchProcessed;
                bytesProcessed = batchBytesBefore + batchBytesCopied;
                emitCopyProgress();
              },
              suppressAssetChangeEvents: true,
            });
            if (isImportSourceFailurePlan(prepared)) {
              throw new LibraryServiceError('INVALID_IMPORT_SOURCE');
            }
            plan = prepared;
          } catch (error) {
            throw this.wrapEagleImportStageError(error, 'IMPORT_COPY_FAILED');
          }
          let completion: ImportCompletion;
          try {
            completion = this.resolveImport({
              importId: plan.importId,
              suspectedDuplicate: 'skip',
              nameConflict: 'keep-both',
            });
          } catch (error) {
            throw this.wrapEagleImportStageError(error, 'IMPORT_REGISTER_FAILED');
          }
          importedCount += completion.importedCount;
          skippedCount += completion.skippedCount;
          replacedCount += completion.replacedCount;
          this.suppressAutoAnalysisForAssets(
            input.libraryId,
            completion.assets.map((asset) => asset.assetId),
          );
          if (sampleAssets.length < 300) {
            sampleAssets.push(...completion.assets.slice(0, 300 - sampleAssets.length));
          }
          if (completion.importedCount + completion.replacedCount > 0) {
            this.options.onAssetsChanged?.({
              type: 'asset.changed',
              libraryId: input.libraryId,
              changedCount: completion.importedCount + completion.replacedCount,
              missingCount: 0,
              source: 'client',
              nativeDragPathsChanged: true,
            });
          }
        }
        filesProcessed = Math.min(totalFiles, offset + items.length);
        bytesProcessed = Math.min(
          totalBytes,
          batchBytesBefore + items.reduce((total, item) => total + item.byteSize, 0),
        );
        emitCopyProgress(true);
        await transferCheckpoint();
        throwIfCancelled();
      }
      emitBillfishProgress('complete', totalFiles, totalBytes);
      return {
        sourceDisplayName: root.displayName,
        fileCount: root.items.length,
        importedCount,
        assetCount: importedCount,
        skippedCount,
        replacedCount,
        collectionCount: 0,
        tagCount: tagIdsByName.size,
        invalidItemCount,
        metadataCount,
        assets: sampleAssets,
      };
    } catch (error) {
      if (error instanceof LibraryServiceError && error.code === 'CANCELLED') throw error;
      emitBillfishProgress('failed');
      throw error;
    } finally {
      this.activeImports.delete(importId);
    }
  },

  inspectBillfishLibrary(this: LibraryServiceHost, 
    sourceRootPath: string,
    sourceDisplayName?: string,
  ): { displayName: string } {
    let root: ReturnType<typeof readBillfishLibrary>;
    try {
      root = readBillfishLibrary(sourceRootPath);
    } catch (error) {
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
        cause: error,
        reason: 'BILLFISH_METADATA_UNREADABLE',
      });
    }
    const rootDisplayName = root.displayName.trim();
    const extractedRootName = path.basename(root.sourceRootPath).trim();
    // `readBillfishLibrary` falls back to the extracted directory name when
    // the pack has no displayName metadata. That name is generated by Main
    // (`serpent-external-library-*`) and must never leak into the new-library
    // form; use the original .BillfishPack stem in that case.
    const displayName =
      sourceDisplayName?.trim() && rootDisplayName === extractedRootName
        ? sourceDisplayName.trim()
        : rootDisplayName || sourceDisplayName?.trim() || extractedRootName;
    return { displayName };
  },

  async openBillfishLibrary(this: LibraryServiceHost, input: {
    sourceRootPath: string;
    selectedParentPath: string;
    displayName: string;
  }): Promise<InternalLibrarySummary> {
    let root: ReturnType<typeof readBillfishLibrary>;
    try {
      root = readBillfishLibrary(input.sourceRootPath);
    } catch (error) {
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
        cause: error,
        reason: 'BILLFISH_METADATA_UNREADABLE',
      });
    }

    let sourceRoot: string;
    let parentPath: string;
    try {
      sourceRoot = realpathSync(normalizeAbsolutePath(input.sourceRootPath));
      parentPath = resolveWritableLibraryParent({
        selectedParentPath: input.selectedParentPath,
        sourceRootPath: sourceRoot,
        createIfMissing: true,
      });
    } catch (error) {
      if (error instanceof LibraryParentError) {
        throw new LibraryServiceError(error.code, { reason: error.reason, cause: error });
      }
      throw serviceError(error, 'INVALID_LIBRARY_PATH');
    }

    const displayName = input.displayName.trim() || root.displayName.trim() || path.basename(sourceRoot);
    let created: InternalLibrarySummary | undefined;
    try {
      created = this.createLibrary({
        displayName,
        selectedParentPath: parentPath,
      });
      await this.importBillfishLibrary({
        libraryId: created.libraryId,
        sourceRootPath: sourceRoot,
      });
      return created;
    } catch (error) {
      if (created) {
        try {
          this.closeLibrary(created.libraryId);
        } catch {
          // Best-effort close before removing a conversion that did not finish.
        }
        try {
          rmSync(created.libraryPath, { force: true, recursive: true });
        } catch (cleanupError) {
          this.diagnose('billfish-open.cleanup', cleanupError, {
            libraryPath: created.libraryPath,
          });
        }
      }
      throw error;
    }
  },

  abandonImport(this: LibraryServiceHost, importId: string): string {
    const pending = this.pendingImports.get(importId);
    if (!pending) {
      if (this.isFinalizedImport(importId)) return importId;
      throw new LibraryServiceError('IMPORT_NOT_FOUND');
    }
    this.pendingImports.delete(importId);
    this.cancelImportExpiry(pending);
    this.updateImportOperation(pending, 'rolled_back', 'IMPORT_ABANDONED');
    this.removeOperation(pending.operationPath);
    return importId;
  },

  resolveImport(this: LibraryServiceHost, input: {
    importId: string;
    suspectedDuplicate: SuspectedDuplicateDecision;
    nameConflict: NameConflictDecision;
  }): ImportCompletion {
    const pending = this.pendingImports.get(input.importId);
    if (!pending) throw new LibraryServiceError('IMPORT_NOT_FOUND');
    if (pending.awaitingSourceFailureDecision) {
      throw new LibraryServiceError('IMPORT_AWAITING_DECISION');
    }
    this.pendingImports.delete(input.importId);
    this.cancelImportExpiry(pending);
    if (
      !['skip', 'merge', 'create-copy'].includes(input.suspectedDuplicate) ||
      !['keep-both', 'replace', 'skip'].includes(input.nameConflict)
    ) {
      this.updateImportOperation(pending, 'rolled_back', 'INVALID_IMPORT_DECISION');
      this.removeOperation(pending.operationPath);
      throw new LibraryServiceError('INVALID_IMPORT_DECISION');
    }

    const openLibrary = this.requireOpenLibrary(pending.libraryId);
    const destinationDirectoryCache = new ImportDestinationDirectoryCache();
    const directoryByIdentity = new Map<string, string>();
    let resolvedDirectories: string[];
    try {
      resolvedDirectories = [...pending.directories]
        .sort((left, right) => left.split('/').length - right.split('/').length)
        .map((relativeDirectory) => {
        const parent = path.posix.dirname(relativeDirectory);
        const resolvedParent =
          parent === '.' ? '.' : (directoryByIdentity.get(portablePathIdentity(parent)) ?? parent);
        const candidate =
          resolvedParent === '.'
            ? path.posix.basename(relativeDirectory)
            : path.posix.join(resolvedParent, path.posix.basename(relativeDirectory));
        const existing = this.portableDiskDestination(
          openLibrary,
          candidate,
          destinationDirectoryCache,
        );
        if (existing && existing.size !== -1) {
          throw new LibraryServiceError('IMPORT_APPLY_FAILED', {
            reason: 'NAME_NOT_SUPPORTED',
          });
        }
        const resolved = existing?.actualRelativePath ?? candidate;
        directoryByIdentity.set(portablePathIdentity(relativeDirectory), resolved);
          return resolved;
        });
    } catch (error) {
      this.removeOperation(pending.operationPath);
      throw serviceError(error, 'IMPORT_APPLY_FAILED');
    }
    const occupied = new Map<string, ExistingDestination>();
    const actionIndexByIdentity = new Map<string, number>();
    const actions: ImportAction[] = [];
    const mergedAssetIds = new Set<string>();
    let skippedCount = 0;

    const destination = (relativePath: string): ExistingDestination | undefined => {
      const identity = portablePathIdentity(relativePath);
      return occupied.get(identity)
        ?? this.lookupImportDestination(
          openLibrary,
          relativePath,
          pending.destinationIndex,
          destinationDirectoryCache,
          { validateMissingSegments: !pending.skipContentHash },
        );
    };
    const copyPath = (relativePath: string): string => {
      const directory = path.posix.dirname(relativePath);
      const fileName = path.posix.basename(relativePath);
      for (let index = 2; index < Number.MAX_SAFE_INTEGER; index += 1) {
        let allCandidatesExceededNameLimit = true;
        let finalNameLimitError: unknown;
        for (const candidateName of copyNameCandidates(fileName, index)) {
          const candidate =
            directory === '.' ? candidateName : path.posix.join(directory, candidateName);
          try {
            const existing = destination(candidate);
            allCandidatesExceededNameLimit = false;
            if (existing === undefined) return candidate;
            break;
          } catch (error) {
            if (hasErrorCode(error, 'ENAMETOOLONG')) {
              finalNameLimitError = error;
              continue;
            }
            throw error;
          }
        }
        if (allCandidatesExceededNameLimit) throw finalNameLimitError;
      }
      throw new LibraryServiceError('IMPORT_APPLY_FAILED');
    };

    try {
      const contentHashCache = pending.contentHashCache ?? new Map<string, string>();
      const seenContentHashes = new Set<string>();
      const occupiedContentHashes = new Map<string, string>();
      const libraryUnchangedSinceZeroConflictPrepare =
        pending.hasZeroConflicts === true
        && pending.preparedChangeSequence !== undefined
        && pending.preparedChangeSequence === this.getChangeSequence(pending.libraryId);
      const sequenceBatchPaths = new Set<string>();
      if (!pending.skipContentHash && !libraryUnchangedSinceZeroConflictPrepare) {
        for (const candidate of detectImageSequences(
          pending.entries.map((entry) => entry.destinationRelativePath),
        )) {
          for (const frame of candidate.frames) sequenceBatchPaths.add(frame.value);
        }
      }
      for (const entry of pending.entries) {
        const entrySha256 = pending.skipContentHash
          ? `bulk:${portablePathIdentity(entry.destinationRelativePath)}`
          : (entry.sha256 ?? sha256FileAtPath(entry.sourcePath));
        const requestedDirectory = path.posix.dirname(entry.destinationRelativePath);
        const resolvedDirectory =
          requestedDirectory === '.'
            ? '.'
            : (directoryByIdentity.get(portablePathIdentity(requestedDirectory)) ??
              requestedDirectory);
        const requestedDestination =
          resolvedDirectory === '.'
            ? path.posix.basename(entry.destinationRelativePath)
            : path.posix.join(resolvedDirectory, path.posix.basename(entry.destinationRelativePath));
        const existingDestination = destination(requestedDestination);
        const existingSize = existingDestination?.size;
        const existingAbsolutePath =
          existingDestination && existingDestination.size !== -1
            ? this.folderPath(openLibrary, existingDestination.actualRelativePath)
            : undefined;
        let classified =
          libraryUnchangedSinceZeroConflictPrepare && existingDestination === undefined
            ? ('none' as const)
            : this.classifyImportEntryConflict({
                openLibrary,
                entry,
                entrySha256,
                existingSize,
                existingAbsolutePath,
                contentHashCache,
                seenContentHashes,
                ignoreBatchContentHash: sequenceBatchPaths.has(entry.destinationRelativePath),
                skipLibraryDuplicateScan: pending.skipLibraryDuplicateScan,
              });
        if (
          !pending.skipContentHash
          && pending.dedupeSameNameByContent
          && classified === 'name-conflict'
          && existingAbsolutePath !== undefined
        ) {
          const occupiedHash = occupiedContentHashes.get(
            portablePathIdentity(existingDestination?.actualRelativePath ?? requestedDestination),
          );
          let existingHash = occupiedHash ?? contentHashCache.get(existingAbsolutePath);
          if (existingHash === undefined) {
            try {
              existingHash = sha256FileAtPath(existingAbsolutePath);
              contentHashCache.set(existingAbsolutePath, existingHash);
            } catch {
              existingHash = undefined;
            }
          }
          if (existingHash === entrySha256) classified = 'suspected-duplicate';
        }
        const conflictKind =
          classified === 'none' ? undefined : classified;
        let destinationRelativePath =
          existingDestination?.actualRelativePath ?? requestedDestination;
        let isReplacement = false;
        if (conflictKind === 'suspected-duplicate') {
          if (input.suspectedDuplicate === 'skip') {
            skippedCount += 1;
            continue;
          }
          if (input.suspectedDuplicate === 'create-copy') {
            // Path-level duplicate: destination occupied → auto-number.
            // Library-level duplicate with a free destination basename: keep the
            // requested name (Serpent-hy1n); only renumber when the path is taken.
            const requestedIdentity = portablePathIdentity(requestedDestination);
            const destinationFree =
              existingDestination === undefined &&
              !occupied.has(requestedIdentity);
            destinationRelativePath = destinationFree
              ? requestedDestination
              : copyPath(requestedDestination);
          } else {
            const retainedAssetId = existingDestination
              ? (
                  this.prepareCached<Statement>(
                    openLibrary,
                    `SELECT asset_id FROM assets
                      WHERE path_identity = ?
                        AND location_kind = 'managed'
                        AND deleted_at IS NULL`,
                  ).get(portablePathIdentity(destinationRelativePath)) as
                    | { asset_id: string }
                    | undefined
                )?.asset_id
              : this.findActiveManagedAssetIdByContent(
                  openLibrary,
                  entry.byteSize,
                  entrySha256,
                  contentHashCache,
                  entry.contentFingerprint,
                );
            if (retainedAssetId) mergedAssetIds.add(retainedAssetId);
            else skippedCount += 1;
            continue;
          }
        } else if (conflictKind === 'name-conflict') {
          if (input.nameConflict === 'skip') {
            skippedCount += 1;
            continue;
          }
          if (input.nameConflict === 'keep-both') {
            destinationRelativePath = copyPath(requestedDestination);
          } else {
            if (existingSize === -1) {
              throw new LibraryServiceError('IMPORT_APPLY_FAILED');
            }
            isReplacement = true;
            const identity = portablePathIdentity(destinationRelativePath);
            const earlierActionIndex = actionIndexByIdentity.get(identity);
            if (earlierActionIndex !== undefined) {
              const earlierAction = actions[earlierActionIndex]!;
              actions[earlierActionIndex] = { ...earlierAction, entry };
              occupied.set(identity, {
                actualRelativePath: destinationRelativePath,
                size: entry.byteSize,
              });
              continue;
            }
          }
        }

        const pathIdentity = portablePathIdentity(destinationRelativePath);
        const existingAsset = this.prepareCached<Statement>(
          openLibrary,
          `SELECT asset_id, current_revision_id
             FROM assets
            WHERE path_identity = ?
              AND location_kind = 'managed'
              AND deleted_at IS NULL`,
        ).get(pathIdentity) as ExistingAssetRow | undefined;
        const expectedDestination = pending.skipContentHash
          ? undefined
          : (destinationRelativePath === requestedDestination && existingDestination === undefined
              ? undefined
              : this.portableDiskDestination(
                  openLibrary,
                  destinationRelativePath,
                  destinationDirectoryCache,
                ));
        occupied.set(pathIdentity, {
          actualRelativePath: destinationRelativePath,
          size: entry.byteSize,
        });
        pending.destinationIndex?.set(pathIdentity, {
          actualRelativePath: destinationRelativePath,
          size: entry.byteSize,
        });
        actionIndexByIdentity.set(pathIdentity, actions.length);
        actions.push({
          destinationRelativePath,
          entry,
          existingAsset,
          expectedDestination,
          isReplacement,
        });
        occupiedContentHashes.set(pathIdentity, entrySha256);
        seenContentHashes.add(entrySha256);
      }
    } catch (error) {
      this.removeOperation(pending.operationPath);
      throw serviceError(error, 'IMPORT_APPLY_FAILED');
    }

    const operationId = input.importId;
    const operationPath = pending.operationPath;
    const backupPath = path.join(operationPath, 'backup');
    const stagedPaths = actions.map((action) => action.entry.sourcePath);
    const placedPaths: string[] = [];
    const backups: Array<{ backupPath: string; destinationPath: string }> = [];
    const createdDirectories: string[] = [];
    const createdImportFolderRows: ImportUndoFolderSnapshot[] = [];
    const directoryPaths = new Set(resolvedDirectories);
    for (const action of actions) {
      const directory = path.posix.dirname(action.destinationRelativePath);
      if (directory !== '.') directoryPaths.add(directory);
    }
    for (const directory of [...directoryPaths]) {
      let current = directory;
      while (current !== '.') {
        directoryPaths.add(current);
        current = path.posix.dirname(current);
      }
    }
    const sortedDirectories = [...directoryPaths].sort(
      (left, right) => left.split('/').length - right.split('/').length || left.localeCompare(right),
    );
    // Fail fast on over-limit names before any filesystem side effects (see
    // assertNameWithinFsLimit for why this cannot rely on OS error codes).
    for (const action of actions) {
      assertNameWithinFsLimit(action.destinationRelativePath);
    }
    const manifest: OperationManifest = {
      version: 1,
      files: actions.map((action, index) => ({
        backupName: String(index),
        destinationRelativePath: action.destinationRelativePath,
        hadDestination: pending.skipContentHash
          ? false
          : action.expectedDestination !== undefined,
        stageName: path.basename(action.entry.sourcePath),
      })),
      directories: sortedDirectories.map((relativePath) => ({
        existed: pending.skipContentHash
          ? false
          : this.portableDiskDestination(
              openLibrary,
              relativePath,
              destinationDirectoryCache,
              { validateMissingSegments: false, snapshotFile: false },
            ) !== undefined,
        relativePath,
      })),
    };

    let jobLease: LibraryJobLease;
    try {
      jobLease = new LibraryWriteCoordinator(openLibrary.writeConnection, pending.libraryId)
        .claimJobOnce(operationId);
    } catch (error) {
      this.removeOperation(operationPath);
      if (error instanceof LibraryWriteCoordinatorError) {
        try {
          openLibrary.connection
            .prepare(
              `UPDATE file_operations
                  SET status = 'failed', error_code = 'JOB_LEASE_BUSY', updated_at = ?
                WHERE operation_id = ? AND status = 'preparing'`,
            )
            .run(new Date().toISOString(), operationId);
        } catch {
          // Best-effort status update; the caller still receives IMPORT_APPLY_FAILED.
        }
      }
      throw serviceError(error, 'IMPORT_APPLY_FAILED');
    }

    try {
      const now = new Date().toISOString();
      const updated = openLibrary.connection
        .prepare(
          `UPDATE file_operations
              SET status = 'applying', manifest_json = ?, error_code = NULL, updated_at = ?
            WHERE operation_id = ? AND status = 'preparing'`,
        )
        .run(JSON.stringify(manifest), now, operationId);
      if (updated.changes !== 1) throw new Error('Pending operation is not preparing.');
    } catch (error) {
      try {
        jobLease.release();
      } catch (releaseError) {
        this.diagnose('import-apply.lease-release', releaseError, {
          libraryId: pending.libraryId,
          operationId,
        });
      }
      this.removeOperation(operationPath);
      throw serviceError(error, 'IMPORT_APPLY_FAILED');
    }

    const rollbackFiles = (): boolean => {
      let succeeded = true;
      for (const destinationPath of [...placedPaths].reverse()) {
        try {
          rmSync(destinationPath, { force: true, recursive: true });
        } catch {
          succeeded = false;
        }
      }
      for (const backup of [...backups].reverse()) {
        try {
          if (existsSync(backup.backupPath)) {
            this.failAt('rollback-restore');
            renameSync(backup.backupPath, backup.destinationPath);
          }
        } catch {
          succeeded = false;
        }
      }
      for (const directoryPath of [...createdDirectories].reverse()) {
        try {
          rmdirSync(directoryPath);
        } catch {
          succeeded = false;
        }
      }
      if (succeeded) this.removeOperation(operationPath);
      return succeeded;
    };

    const affectedAssetIds: string[] = [];
    const newlyCreatedAssetIds: string[] = [];
    const committedMoveSources: ImportAction[] = [];
    let sourceRetainedCount = 0;
    let moveSourcesSettled = false;
    let importedCount = 0;
    let replacedCount = 0;
    let committed = false;
    let destinationGuardFailed = false;

    const completeCommittedImport = (): ImportCompletion => {
      if (!moveSourcesSettled) {
        moveSourcesSettled = true;
        for (const action of committedMoveSources) {
          if (!this.finishClipboardMoveSource(action.entry, this.folderPath(openLibrary, action.destinationRelativePath))) {
            sourceRetainedCount += 1;
          }
        }
      }
      if (
        !pending.suppressAssetChangeEvents
        && !pending.suppressImportedEvent
        && newlyCreatedAssetIds.length > 0
      ) {
        this.emitAssetsImported(
          pending.libraryId,
          newlyCreatedAssetIds,
          pending.importSource ?? 'file-import',
          pending.targetFolderId,
        );
      }
      const affected = [...new Set([...affectedAssetIds, ...mergedAssetIds])];
      let assetCount = new Set(affectedAssetIds).size;
      try {
        assetCount = this.countLogicalAssetUnits(openLibrary, affectedAssetIds);
      } catch (error) {
        this.diagnose('import-apply.post-commit-count', error, {
          libraryId: pending.libraryId,
          operationId,
          affectedCount: affectedAssetIds.length,
        });
      }

      let assets: AssetSummary[] = [];
      try {
        this.failAt('committed-result-list');
        if (pending.skipContentHash) {
          this.suppressAutoAnalysisForAssets(pending.libraryId, affectedAssetIds);
        } else {
          assets = this.listAssetSummariesByIds(openLibrary, affected);
        }
      } catch (error) {
        this.diagnose('import-apply.post-commit-result', error, {
          libraryId: pending.libraryId,
          operationId,
          affectedCount: affected.length,
        });
      }

      let undoToken: string | undefined;
      if (
        !pending.skipContentHash
        && !pending.moveSourceFiles
        && replacedCount === 0
        && newlyCreatedAssetIds.length > 0
      ) {
        try {
          const rows = sqliteAllInChunks<string, {
            asset_id: string;
            relative_file_path: string;
            current_revision_id: string | null;
            updated_at: string;
          }>({
            connection: openLibrary.connection,
            values: newlyCreatedAssetIds,
            buildSql: (placeholders) =>
              `SELECT asset_id, relative_file_path, current_revision_id, updated_at
                 FROM assets
                WHERE asset_id IN (${placeholders})
                  AND location_kind = 'managed' AND deleted_at IS NULL`,
          });
          if (rows.length === newlyCreatedAssetIds.length) {
            const snapshots: ImportUndoAssetSnapshot[] = [];
            for (const row of rows) {
              if (!row.current_revision_id) throw new Error('Imported asset has no current revision.');
              const absolutePath = this.folderPath(openLibrary, row.relative_file_path);
              const stat = lstatSync(absolutePath, { bigint: true });
              if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('Imported file changed before undo was offered.');
              snapshots.push({
                assetId: row.asset_id,
                currentRevisionId: row.current_revision_id,
                relativePath: row.relative_file_path,
                updatedAt: row.updated_at,
                size: String(stat.size),
                mtimeNs: String(stat.mtimeNs),
              });
            }
            const assetsRoot = this.assetsPath(openLibrary);
            const directories = createdDirectories.map((absolutePath) =>
              path.relative(assetsRoot, absolutePath).split(path.sep).join('/'),
            ).filter((relativePath) => relativePath.length > 0);
            const token = randomUUID();
            const now = Date.now();
            for (const [candidate, record] of this.importUndoRecords) {
              if (record.expiresAt <= now) this.importUndoRecords.delete(candidate);
            }
            while (this.importUndoRecords.size >= 32) {
              const oldest = [...this.importUndoRecords.entries()].sort((left, right) =>
                left[1].expiresAt - right[1].expiresAt,
              )[0]?.[0];
              if (!oldest) break;
              this.importUndoRecords.delete(oldest);
            }
            const logicalAssetCount = this.countLogicalAssetUnits(openLibrary, newlyCreatedAssetIds);
            this.importUndoRecords.set(token, {
              libraryId: pending.libraryId,
              assetSnapshots: snapshots,
              folders: createdImportFolderRows,
              directories,
              expiresAt: now + 60_000,
              logicalAssetCount,
              diskRemovedAssetIds: new Set(),
              deletedAssetIds: new Set(),
              removedFolderIds: new Set(),
              assetsDeleted: false,
            });
            undoToken = token;
          }
        } catch (error) {
          this.diagnose('import-undo.snapshot', error, {
            libraryId: pending.libraryId,
            operationId,
            assetCount: newlyCreatedAssetIds.length,
          });
        }
      }

      return {
        ...(undoToken ? { undoToken } : {}),
        ...(pending.moveSourceFiles ? { pasteAction: 'move' as const } : {}),
        ...(sourceRetainedCount ? { sourceRetainedCount } : {}),
        importedCount,
        fileCount: importedCount,
        assetCount,
        skippedCount,
        replacedCount,
        assets,
      };
    };

    try {
      mkdirSync(backupPath, { recursive: true });
      this.failAt('after-stage');

      for (const relativeDirectory of sortedDirectories) {
        renewJobLeaseIfDue(jobLease);
        const directoryPath = this.folderPath(openLibrary, relativeDirectory);
        if (!existsSync(directoryPath)) {
          mkdirSync(directoryPath);
          createdDirectories.push(directoryPath);
        } else if (!lstatSync(directoryPath).isDirectory()) {
          throw new Error('An imported directory conflicts with a file.');
        }
      }

      // Directory creation and durable operation bookkeeping happen after
      // classification. Take one final filesystem snapshot immediately
      // before touching destinations so a file created while the user was
      // deciding cannot be silently overwritten.
      try {
        this.options.beforeImportDestinationApply?.();
        const applicationDirectoryCache = new ImportDestinationDirectoryCache();
        for (const action of actions) {
          renewJobLeaseIfDue(jobLease);
          const currentDestination = this.portableDiskDestination(
            openLibrary,
            action.destinationRelativePath,
            applicationDirectoryCache,
            pending.skipContentHash
              ? { validateMissingSegments: false, snapshotFile: false }
              : undefined,
          );
          if (pending.skipContentHash) {
            // Bulk import actions are always keep-both placements; any physical
            // occupant absent from the identity index is an unapproved target.
            if (currentDestination !== undefined) {
              throw new LibraryServiceError('IMPORT_APPLY_FAILED');
            }
            continue;
          }
          if (
            !sameDestinationSnapshot(action.expectedDestination, currentDestination)
            || (currentDestination !== undefined && !action.isReplacement)
          ) {
            throw new LibraryServiceError('IMPORT_APPLY_FAILED');
          }
        }
      } catch (error) {
        destinationGuardFailed = true;
        throw error;
      }

      actions.forEach((action, index) => {
        renewJobLeaseIfDue(jobLease);
        if (pending.skipContentHash) return;
        if (action.expectedDestination === undefined && !action.isReplacement) return;
        const destinationPath = this.folderPath(openLibrary, action.destinationRelativePath);
        if (existsSync(destinationPath)) {
          const existingBackupPath = path.join(backupPath, String(index));
          renameSync(destinationPath, existingBackupPath);
          backups.push({ backupPath: existingBackupPath, destinationPath });
        }
      });
      this.failAt('after-backup');
      this.failAt('crash-after-backup');
      actions.forEach((action, index) => {
        renewJobLeaseIfDue(jobLease);
        const destinationPath = this.folderPath(openLibrary, action.destinationRelativePath);
        renameSync(stagedPaths[index]!, destinationPath);
        const sourceModifiedAtMs = action.entry.eagleMetadata?.sourceModifiedAtMs;
        if (sourceModifiedAtMs !== undefined && Number.isFinite(sourceModifiedAtMs)) {
          try {
            const timestamp = new Date(sourceModifiedAtMs);
            if (Number.isFinite(timestamp.getTime())) utimesSync(destinationPath, timestamp, timestamp);
          } catch (error) {
            // Eagle's timestamp is advisory. A filesystem that cannot restore
            // it must not turn an otherwise valid byte import into a rollback.
            this.diagnose('eagle-import.restore-mtime', error, {
              relativeFilePath: action.destinationRelativePath,
            });
          }
        }
        placedPaths.push(destinationPath);
        if (index === 0) this.failAt('after-first-place');
      });
      this.failAt('after-place');
      this.failAt('crash-after-place');

      // Serpent-yqrl: commit folders first, then each asset in its own
      // transaction so the canvas can refresh as items become durable.
      // failAt('before-db-commit') still fires before the first asset commit
      // (import-planning rollback tests). After ≥1 asset commits, later
      // failures keep those assets and return a partial completion.
      const now = new Date().toISOString();
      const folderRows = openLibrary.connection
        .prepare(
          'SELECT folder_id, parent_folder_id, name, relative_path, path_identity, created_at, appearance_glyph_kind, appearance_glyph_value, appearance_color_id FROM managed_folders ORDER BY relative_path',
        )
        .all() as ManagedFolderRow[];
      const foldersByPath = new Map(folderRows.map((folder) => [folder.path_identity, folder]));
      openLibrary.connection.transaction(() => {
        for (const relativeDirectory of sortedDirectories) {
          renewJobLeaseIfDue(jobLease);
          const directoryIdentity = portablePathIdentity(relativeDirectory);
          if (foldersByPath.has(directoryIdentity)) continue;
          const parentPath = path.posix.dirname(relativeDirectory);
          const parentIdentity = parentPath === '.' ? undefined : portablePathIdentity(parentPath);
          const folder: ManagedFolderRow = {
            folder_id: randomUUID(),
            parent_folder_id:
              parentIdentity === undefined
                ? null
                : (foldersByPath.get(parentIdentity)?.folder_id ?? null),
            name: path.posix.basename(relativeDirectory),
            relative_path: relativeDirectory,
            path_identity: directoryIdentity,
          };
          if (parentPath !== '.' && folder.parent_folder_id === null) {
            throw new Error('Imported folder parent is missing.');
          }
          openLibrary.connection
            .prepare(
              `INSERT INTO managed_folders
                 (folder_id, parent_folder_id, name, relative_path, path_identity, created_at)
               VALUES (?, ?, ?, ?, ?, ?)`,
            )
            .run(
              folder.folder_id,
              folder.parent_folder_id,
              folder.name,
              folder.relative_path,
              folder.path_identity,
              now,
            );
          foldersByPath.set(directoryIdentity, folder);
          createdImportFolderRows.push({ folderId: folder.folder_id, relativePath: folder.relative_path });
        }
      })();

      const deferredThumbnails: Array<{
        assetId: string;
        copied?: EagleCopiedThumbnail;
        destinationRelativePath: string;
        metadata: EagleImportedMetadata;
        revisionId: string;
      }> = [];
      const bulkCommit = pending.skipContentHash === true;
      const collectionNextPosition = bulkCommit ? new Map<string, number>() : undefined;
      const insertAssetStmt = this.prepareCached<Statement>(
        openLibrary,
        `INSERT INTO assets
           (asset_id, location_kind, managed_folder_id, relative_file_path,
            path_identity, current_revision_id, availability, created_at, updated_at)
         VALUES (?, 'managed', ?, ?, ?, NULL, 'available', ?, ?)`,
      );
      const insertRevisionStmt = this.prepareCached<Statement>(
        openLibrary,
        `INSERT INTO revisions
           (revision_id, asset_id, parent_revision_id, byte_size, modified_at,
            original_filename, origin, accepted_at, content_fingerprint)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const linkNewAssetRevisionStmt = this.prepareCached<Statement>(
        openLibrary,
        `UPDATE assets SET current_revision_id = ? WHERE asset_id = ?`,
      );
      const updateExistingAssetStmt = this.prepareCached<Statement>(
        openLibrary,
        `UPDATE assets
            SET managed_folder_id = ?, relative_file_path = ?, path_identity = ?,
                current_revision_id = ?, availability = 'available', updated_at = ?
          WHERE asset_id = ?`,
      );
      const insertDimensionArtifactStmt = this.prepareCached<Statement>(
        openLibrary,
        `INSERT INTO revision_artifacts
           (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
            width, height, generator_version, status, generated_at)
         VALUES (?, ?, 'extracted_metadata', 'application/json', ?, ?, ?, ?, ?, 'ready', ?)`,
      );
      const upsertSourceUrlMetadataStmt = this.prepareCached<Statement>(
        openLibrary,
        `INSERT INTO asset_metadata
           (asset_id, description, rating, favorite, palette,
            source_page_url, entity_version, updated_at)
         VALUES (?, NULL, 0, 0, NULL, ?, 1, ?)
         ON CONFLICT(asset_id) DO UPDATE SET
           source_page_url = excluded.source_page_url,
           entity_version = asset_metadata.entity_version + 1,
           updated_at = excluded.updated_at`,
      );
      const insertFreshSearchStmt = this.prepareCached<Statement>(
        openLibrary,
        `INSERT INTO asset_search_index
           (asset_id, filename, tags, description, source_url, author, folder_path, metadata_text)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(asset_id) DO UPDATE SET
           filename = excluded.filename,
           tags = excluded.tags,
           description = excluded.description,
           source_url = excluded.source_url,
           author = excluded.author,
           folder_path = excluded.folder_path,
           metadata_text = excluded.metadata_text`,
      );
      const artifactsDir = this.artifactsDir(openLibrary);
      const ensuredArtifactsDir = { ensured: false };
      const imageHeaderGeneratorVersion = `image-header@${SHARP_VERSION}`;

      type PreparedCommitItem = {
        action: ImportAction;
        fileByteSize: number;
        fileModifiedAt: string;
        contentFingerprint: string | null;
        dimensionFile: PreparedDimensionArtifactFile | null;
      };

      const prepareCommitItemOutsideTx = (action: ImportAction): PreparedCommitItem => {
        const destinationPath = this.folderPath(openLibrary, action.destinationRelativePath);
        let fileByteSize: number;
        let fileModifiedAt: string;
        if (bulkCommit) {
          fileByteSize = action.entry.byteSize;
          if (!Number.isSafeInteger(fileByteSize) || fileByteSize < 0) {
            throw new LibraryServiceError('IMPORT_APPLY_FAILED', {
              reason: 'UNSUPPORTED_FILE_ENTRY',
            });
          }
          const sourceModifiedAtMs = action.entry.eagleMetadata?.sourceModifiedAtMs;
          fileModifiedAt =
            sourceModifiedAtMs !== undefined && Number.isFinite(sourceModifiedAtMs)
              ? new Date(sourceModifiedAtMs).toISOString()
              : now;
        } else {
          const fileStat = lstatSync(destinationPath, { bigint: true });
          fileByteSize = Number(fileStat.size);
          if (!Number.isSafeInteger(fileByteSize)) {
            throw new LibraryServiceError('IMPORT_APPLY_FAILED', {
              reason: 'UNSUPPORTED_FILE_ENTRY',
            });
          }
          fileModifiedAt = new Date(Number(fileStat.mtimeMs)).toISOString();
        }
        const contentFingerprint =
          action.entry.contentFingerprint
          ?? (pending.skipContentHash ? null : this.computeContentFingerprint(destinationPath));

        const eagleSize =
          action.entry.eagleMetadata?.width && action.entry.eagleMetadata.height
            ? {
                width: action.entry.eagleMetadata.width,
                height: action.entry.eagleMetadata.height,
              }
            : null;
        let resolvedDimensions: { width: number; height: number } | null = eagleSize;
        if (!resolvedDimensions && !pending.skipContentHash) {
          if (action.entry.probedDimensions !== undefined) {
            resolvedDimensions = action.entry.probedDimensions;
          } else if (LibraryServiceState.detectMediaType(action.destinationRelativePath) === 'image') {
            resolvedDimensions = this.imageDimensionsForAsset(openLibrary, {
              relative_file_path: action.destinationRelativePath,
              location_kind: 'managed',
              linked_folder_id: null,
            });
          }
        }
        const dimensionFile = resolvedDimensions
          ? writeExtractedDimensionArtifactFile(
              artifactsDir,
              ensuredArtifactsDir,
              resolvedDimensions,
            )
          : null;

        return {
          action,
          fileByteSize,
          fileModifiedAt,
          contentFingerprint,
          dimensionFile,
        };
      };

      const executePreparedItemsInDb = (
        items: readonly PreparedCommitItem[],
      ): Array<{ action: ImportAction; assetId: string; revisionId: string }> => {
        const committedBatch: Array<{ action: ImportAction; assetId: string; revisionId: string }> = [];
        for (const item of items) {
          renewJobLeaseIfDue(jobLease);
          const { action, fileByteSize, fileModifiedAt, contentFingerprint, dimensionFile } = item;
          const directory = path.posix.dirname(action.destinationRelativePath);
          const managedFolderId =
            directory === '.'
              ? null
              : (foldersByPath.get(portablePathIdentity(directory))?.folder_id ?? null);
          const assetId = action.existingAsset?.asset_id ?? randomUUID();
          const revisionId = randomUUID();
          const pathIdentity = portablePathIdentity(action.destinationRelativePath);
          if (!action.existingAsset) {
            insertAssetStmt.run(
              assetId,
              managedFolderId,
              action.destinationRelativePath,
              pathIdentity,
              now,
              now,
            );
          }
          insertRevisionStmt.run(
            revisionId,
            assetId,
            action.existingAsset?.current_revision_id ?? null,
            fileByteSize,
            fileModifiedAt,
            path.posix.basename(action.entry.destinationRelativePath),
            action.existingAsset ? 'replace' : 'import',
            now,
            contentFingerprint,
          );
          if (!action.existingAsset) {
            linkNewAssetRevisionStmt.run(revisionId, assetId);
          } else {
            updateExistingAssetStmt.run(
              managedFolderId,
              action.destinationRelativePath,
              pathIdentity,
              revisionId,
              now,
              assetId,
            );
          }
          if (dimensionFile) {
            insertDimensionArtifactStmt.run(
              dimensionFile.artifactId,
              revisionId,
              dimensionFile.byteSize,
              dimensionFile.artifactRelPath,
              dimensionFile.width,
              dimensionFile.height,
              imageHeaderGeneratorVersion,
              now,
            );
          }
          if (action.entry.eagleMetadata) {
            this.persistEagleImportedMetadata(
              openLibrary,
              assetId,
              action.entry.eagleMetadata,
              now,
              collectionNextPosition,
            );
          }
          let trimmedSourcePageUrl: string | undefined;
          if (action.entry.sourcePageUrl !== undefined) {
            trimmedSourcePageUrl = action.entry.sourcePageUrl.trim();
            if (trimmedSourcePageUrl === '') {
              throw new LibraryServiceError('IMPORT_APPLY_FAILED');
            }
            upsertSourceUrlMetadataStmt.run(assetId, trimmedSourcePageUrl, now);
            this.failAt('after-import-metadata');
          }
          if (!action.existingAsset && !action.entry.eagleMetadata) {
            insertFreshSearchStmt.run(
              ...buildFreshImportedAssetSearchRow({
                assetId,
                destinationRelativePath: action.destinationRelativePath,
                byteSize: fileByteSize,
                sourcePageUrl: trimmedSourcePageUrl,
              }),
            );
          } else {
            this.syncAssetSearchContent(openLibrary.connection, assetId);
          }
          committedBatch.push({ action, assetId, revisionId });
        }
        return committedBatch;
      };

      const recordCommittedBatch = (
        committedBatch: readonly { action: ImportAction; assetId: string; revisionId: string }[],
      ): void => {
        if (committedBatch.length === 0) return;
        for (const { action, assetId, revisionId } of committedBatch) {
          renewJobLeaseIfDue(jobLease);
          if (!action.existingAsset) {
            importedCount += 1;
            if (action.isReplacement) replacedCount += 1;
            newlyCreatedAssetIds.push(assetId);
          } else {
            replacedCount += 1;
          }
          affectedAssetIds.push(assetId);
          if (action.entry.clipboardMoveSource) committedMoveSources.push(action);
          if (action.entry.eagleMetadata) {
            if (bulkCommit) {
              deferredThumbnails.push({
                assetId,
                copied: action.entry.copiedThumbnail,
                destinationRelativePath: action.destinationRelativePath,
                metadata: action.entry.eagleMetadata,
                revisionId,
              });
            } else {
              this.persistEagleThumbnailArtifact(
                openLibrary,
                assetId,
                revisionId,
                action.destinationRelativePath,
                action.entry.eagleMetadata,
              );
            }
          }
        }
        if (!bulkCommit) {
          this.noteClientFilesystemMutation();
          if (!pending.suppressAssetChangeEvents) {
            this.emitClientAssetsChanged(pending.libraryId, committedBatch.length, true);
          }
        }
      };

      class PostCommitBatchError extends Error {
        constructor(readonly originalError: unknown) {
          super('Post-commit batch side effect failed.');
        }
      }

      const commitOnePreparedSlice = (slice: readonly ImportAction[]): void => {
        const preparedItems: PreparedCommitItem[] = [];
        let committedBatch: ReturnType<typeof executePreparedItemsInDb>;
        try {
          for (const action of slice) {
            renewJobLeaseIfDue(jobLease);
            preparedItems.push(prepareCommitItemOutsideTx(action));
          }
          committedBatch = bulkCommit
            ? executePreparedItemsInDb(preparedItems)
            : openLibrary.connection.transaction(() => executePreparedItemsInDb(preparedItems))();
        } catch (error) {
          for (const item of preparedItems) {
            if (item.dimensionFile) {
              rmSync(item.dimensionFile.artifactAbsPath, { force: true });
            }
          }
          throw error;
        }
        try {
          recordCommittedBatch(committedBatch);
        } catch (postCommitError) {
          throw new PostCommitBatchError(postCommitError);
        }
      };

      const commitImportedAssets = (): void => {
        if (actions.length === 0) return;
        if (bulkCommit) {
          this.failAt('before-db-commit');
          try {
            commitOnePreparedSlice(actions);
          } catch (error) {
            if (error instanceof PostCommitBatchError) throw error.originalError;
            throw error;
          }
          if (!pending.suppressAssetChangeEvents && actions.length > 0) {
            this.emitClientAssetsChanged(pending.libraryId, actions.length, true);
          }
          return;
        }
        const subBatchSize = this.options.failAt !== undefined ? 1 : IMPORT_COMMIT_SUB_BATCH_SIZE;
        for (let offset = 0; offset < actions.length; offset += subBatchSize) {
          this.failAt('before-db-commit');
          const slice = actions.slice(offset, offset + subBatchSize);
          try {
            commitOnePreparedSlice(slice);
          } catch (batchError) {
            if (batchError instanceof LibraryWriteCoordinatorError) throw batchError;
            if (batchError instanceof PostCommitBatchError) throw batchError.originalError;
            if (slice.length <= 1) throw batchError;
            for (const singleAction of slice) {
              renewJobLeaseIfDue(jobLease);
              try {
                commitOnePreparedSlice([singleAction]);
              } catch (singleError) {
                if (singleError instanceof PostCommitBatchError) throw singleError.originalError;
                throw singleError;
              }
            }
          }
        }
      };

      if (bulkCommit) {
        openLibrary.connection.transaction(commitImportedAssets)();
        this.noteClientFilesystemMutation();
        const copiedThumbs: Array<{
          assetId: string;
          copied: EagleCopiedThumbnail;
          revisionId: string;
        }> = [];
        for (const item of deferredThumbnails) {
          renewJobLeaseIfDue(jobLease);
          try {
            const copied = item.copied ?? this.copyEagleThumbnailFile(
              openLibrary,
              item.destinationRelativePath,
              item.metadata,
            );
            if (copied) copiedThumbs.push({
              assetId: item.assetId,
              copied,
              revisionId: item.revisionId,
            });
          } catch (error) {
            this.diagnose('eagle-import.thumbnail-skipped', error, {
              assetId: item.assetId,
              reason: 'EAGLE_THUMBNAIL_FAILED',
            });
          }
        }
        if (copiedThumbs.length > 0) {
          try {
            openLibrary.connection.transaction(() => {
              for (const item of copiedThumbs) {
                renewJobLeaseIfDue(jobLease);
                this.insertCopiedEagleThumbnail(
                  openLibrary,
                  item.assetId,
                  item.revisionId,
                  item.copied,
                );
              }
            })();
          } catch (error) {
            for (const item of copiedThumbs) {
              rmSync(item.copied.artifactAbsPath, { force: true });
            }
            if (error instanceof LibraryWriteCoordinatorError) throw error;
            this.diagnose('eagle-import.thumbnail-skipped', error, {
              reason: 'EAGLE_THUMBNAIL_BATCH_FAILED',
              count: copiedThumbs.length,
            });
          }
        }
      } else {
        commitImportedAssets();
      }

      jobLease.assertCurrent();
      openLibrary.connection
        .prepare("UPDATE file_operations SET status = 'committed', updated_at = ? WHERE operation_id = ?")
        .run(new Date().toISOString(), operationId);
      committed = true;
      this.rememberFinalizedImport(input.importId);
      if (pending.createImageSequence !== false) {
        try {
          this.createDetectedImageSequences(
            openLibrary,
            affectedAssetIds,
            pending.imageSequenceFps ?? DEFAULT_IMAGE_SEQUENCE_FPS,
          );
        } catch (error) {
          this.diagnose('import-apply.post-commit-sequences', error, {
            libraryId: pending.libraryId,
            operationId,
            affectedCount: affectedAssetIds.length,
          });
        }
      }

      // The SQLite commit is the point of no return. Cleanup is recoverable from the
      // committed operation row and must never enter the pre-commit rollback path.
      try {
        this.failAt('committed-cleanup');
        this.removeOperation(operationPath);
      } catch {
        // recoverFileOperations removes committed operation data on the next open.
      }
      return completeCommittedImport();
    } catch (error) {
      if (committed) {
        return completeCommittedImport();
      }
      // A lost owner cannot finalize another process's operation, including
      // via the partial-success fallback. Leave its manifest for recovery.
      if (error instanceof LibraryWriteCoordinatorError) throw serviceError(error, 'IMPORT_APPLY_FAILED');
      assertRecoveryOwnership(jobLease, 'IMPORT_APPLY_FAILED');
      if (affectedAssetIds.length > 0) {
        // Partial durable import: keep committed rows/files and finish the op.
        try {
          openLibrary.connection
            .prepare("UPDATE file_operations SET status = 'committed', updated_at = ? WHERE operation_id = ?")
            .run(new Date().toISOString(), operationId);
          this.removeOperation(operationPath);
        } catch {
          // Recovery can finalize a stale applying row on the next open.
        }
        this.rememberFinalizedImport(input.importId);
        if (pending.createImageSequence !== false) {
          try {
            this.createDetectedImageSequences(
              openLibrary,
              affectedAssetIds,
              pending.imageSequenceFps ?? DEFAULT_IMAGE_SEQUENCE_FPS,
            );
          } catch (postCommitError) {
            this.diagnose('import-apply.partial-post-commit-sequences', postCommitError, {
              libraryId: pending.libraryId,
              operationId,
              affectedCount: affectedAssetIds.length,
            });
          }
        }
        return completeCommittedImport();
      }
      if (error instanceof SimulatedCrashError) {
        throw new LibraryServiceError('IMPORT_APPLY_FAILED', { cause: error });
      }
      const untouchedGuardFailure = destinationGuardFailed
        && backups.length === 0
        && placedPaths.length === 0;
      const rolledBack = untouchedGuardFailure
        ? (() => {
            let succeeded = true;
            for (const directoryPath of [...createdDirectories].reverse()) {
              try {
                rmdirSync(directoryPath);
              } catch (cleanupError) {
                if (
                  isMissingPathError(cleanupError)
                  || hasErrorCode(cleanupError, 'ENOTEMPTY')
                  || hasErrorCode(cleanupError, 'EEXIST')
                ) {
                  // The guard may have found a newly-created external file in
                  // this directory. Preserve that occupied directory.
                  continue;
                }
                succeeded = false;
                this.diagnose('import-apply.preflight-directory-cleanup', cleanupError, {
                  libraryId: pending.libraryId,
                  operationId,
                });
              }
            }
            try {
              this.removeOperation(operationPath);
            } catch (cleanupError) {
              succeeded = false;
              this.diagnose('import-apply.preflight-operation-cleanup', cleanupError, {
                libraryId: pending.libraryId,
                operationId,
              });
            }
            return succeeded;
          })()
        : rollbackFiles();
      try {
        openLibrary.connection
          .prepare(
            `UPDATE file_operations
                SET status = ?, error_code = 'IMPORT_APPLY_FAILED', updated_at = ?
              WHERE operation_id = ?`,
          )
          .run(rolledBack ? 'rolled_back' : 'failed', new Date().toISOString(), operationId);
      } catch {
        // The filesystem rollback is authoritative; recovery can retry a stale applying row.
      }
      throw serviceError(error, 'IMPORT_APPLY_FAILED');
    } finally {
      try {
        jobLease.release();
      } catch (releaseError) {
        this.diagnose('import-apply.lease-release', releaseError, {
          libraryId: pending.libraryId,
          operationId,
        });
      }
    }
  },
};
