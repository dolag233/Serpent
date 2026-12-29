import { FileBatchProgress } from '../../file-batch-progress';
import { ImportDestinationDirectoryCache } from '../../import-destination-directory-cache';
import { createSearchIndexPathUpdater, type SearchIndexPathUpdater } from '../../mutation-fastpath';
import { LibraryServiceState } from '../service-core';
import { type ContentReplaceBatchOperationManifest, LibraryServiceError, type OpenLibrary, type OperationRow, assertRecoveryOwnership, serviceError, SimulatedCrashError, UUID } from '../infra/domain-models-and-errors';
import path from 'node:path';
import { listZipArchiveFiles, readZipArchiveEntry } from '../../zip-archive-preview';
import { countTextLines, TEXT_SAVE_MAX_BYTES, TEXT_VIEWER_MAX_BYTES, textMimeForExtension } from '../../../shared/text-media';
import { type BigIntStats, closeSync, copyFileSync, fstatSync, fsyncSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, type Stats, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { decodeTextBytes } from '../../../shared/text-encoding';
import { randomUUID } from 'node:crypto';
import { CONTENT_REPLACE_BATCH_MAX_ITEMS, CONTENT_REPLACE_STAGE_CHUNK_MAX_BYTES } from '../../../shared/content-replace';
import { assertNameWithinFsLimit, isMissingPathError, realFileExists, sha256FileAtPath } from '../infra/process-and-fs-runtime';
import { sqliteAllInChunks, withSqliteInPredicate } from '../../sqlite-in';
import { renewJobLeaseIfDue, LibraryWriteCoordinator } from '../../library-write-coordinator';
import { directImageMimeForExtension, videoMimeForExtension } from '../../../shared/media-formats';
import { audioMimeForExtension } from '../../../shared/audio-media';
import { LibraryInputError, normalizeAssetFileBaseName, portablePathIdentity, portablePathSegmentIdentity } from '../../library-rules';
import type { AssetSummary } from '../../../shared/asset-types';
import type { LibraryServiceHost } from '../service-host';

// Recheck the exact target after cached planning. A case-only rename
// can resolve to its own source on a case-insensitive volume.
function assertBatchRenameDestination(sourcePath: string, destinationPath: string): void {
  const target = lstatSync(destinationPath, { throwIfNoEntry: false });
  if (!target) return;
  const source = lstatSync(sourcePath);
  if (portablePathSegmentIdentity(path.basename(sourcePath)) !== portablePathSegmentIdentity(path.basename(destinationPath)) ||
      target.dev !== source.dev || target.ino !== source.ino) {
    throw new LibraryServiceError('ASSET_FILE_NAME_CONFLICT');
  }
}

interface RenameBatch {
  directory: ImportDestinationDirectoryCache;
  search: SearchIndexPathUpdater;
  changed: number;
}

interface ContentReplaceHistoryTransition {
  beforeFileName: string;
  beforeRevisionId: string;
  afterFileName: string;
  afterRevisionId: string;
  recordedAt: string;
}

interface ValidatedReplacementFileName {
  currentFileName: string;
  finalFileName: string;
  finalRelativePath: string;
  finalPathIdentity: string;
  isRenamed: boolean;
}

const CONTENT_HISTORY_MAX_TRANSITIONS = 64;

function contentHistoryAssetDirectory(libraryPath: string, assetId: string): string {
  return path.join(libraryPath, '.serpent', 'content-history', assetId);
}

function persistContentReplaceHistorySnapshot(input: {
  libraryPath: string;
  assetId: string;
  beforeFileName: string;
  beforeRevisionId: string;
  beforeSourcePath: string;
  afterFileName: string;
  afterRevisionId: string;
  afterSourceOrBytes: string | Buffer;
  checkpoint?: () => void;
}): void {
  const dir = contentHistoryAssetDirectory(input.libraryPath, input.assetId);
  mkdirSync(dir, { recursive: true });
  const beforeBinPath = path.join(dir, `${input.beforeRevisionId}.bin`);
  if (!realFileExists(beforeBinPath)) {
    copyFileSync(input.beforeSourcePath, beforeBinPath);
    input.checkpoint?.();
  }
  const afterBinPath = path.join(dir, `${input.afterRevisionId}.bin`);
  if (typeof input.afterSourceOrBytes === 'string') {
    copyFileSync(input.afterSourceOrBytes, afterBinPath);
  } else {
    writeFileSync(afterBinPath, input.afterSourceOrBytes, { mode: 0o600 });
  }

  input.checkpoint?.();
  const transitionsPath = path.join(dir, 'transitions.json');
  let existing: ContentReplaceHistoryTransition[] = [];
  try {
    const parsed: unknown = JSON.parse(readFileSync(transitionsPath, 'utf8'));
    if (Array.isArray(parsed)) {
      existing = parsed.filter(
        (item): item is ContentReplaceHistoryTransition =>
          typeof item === 'object'
          && item !== null
          && typeof (item as ContentReplaceHistoryTransition).beforeFileName === 'string'
          && typeof (item as ContentReplaceHistoryTransition).beforeRevisionId === 'string'
          && typeof (item as ContentReplaceHistoryTransition).afterFileName === 'string'
          && typeof (item as ContentReplaceHistoryTransition).afterRevisionId === 'string',
      );
    }
  } catch (error) {
    if (!isMissingPathError(error)) {
      existing = [];
    }
  }
  existing.push({
    beforeFileName: input.beforeFileName,
    beforeRevisionId: input.beforeRevisionId,
    afterFileName: input.afterFileName,
    afterRevisionId: input.afterRevisionId,
    recordedAt: new Date().toISOString(),
  });
  if (existing.length > CONTENT_HISTORY_MAX_TRANSITIONS) {
    existing = existing.slice(-CONTENT_HISTORY_MAX_TRANSITIONS);
  }
  const tmpTransitionsPath = `${transitionsPath}.tmp-${randomUUID()}`;
  try {
    writeFileSync(tmpTransitionsPath, JSON.stringify(existing), { encoding: 'utf8', mode: 0o600 });
    renameSync(tmpTransitionsPath, transitionsPath);
  } catch (error) {
    rmSync(tmpTransitionsPath, { force: true });
    throw new LibraryServiceError('LIBRARY_NOT_WRITABLE', { cause: error });
  }
}

function lookupContentReplaceHistoryReplay(input: {
  libraryPath: string;
  assetId: string;
  currentRevisionId: string;
  currentFileName: string;
  targetFileName: string;
}): { targetRevisionId: string; snapshotBinPath: string } | undefined {
  const dir = contentHistoryAssetDirectory(input.libraryPath, input.assetId);
  const transitionsPath = path.join(dir, 'transitions.json');
  let transitions: ContentReplaceHistoryTransition[];
  try {
    const parsed: unknown = JSON.parse(readFileSync(transitionsPath, 'utf8'));
    if (!Array.isArray(parsed)) return undefined;
    transitions = parsed as ContentReplaceHistoryTransition[];
  } catch {
    return undefined;
  }
  for (let index = transitions.length - 1; index >= 0; index -= 1) {
    const entry = transitions[index];
    if (!entry) continue;
    if (
      entry.afterRevisionId === input.currentRevisionId
      && entry.afterFileName === input.currentFileName
      && entry.beforeFileName === input.targetFileName
    ) {
      const snapshotBinPath = path.join(dir, `${entry.beforeRevisionId}.bin`);
      if (realFileExists(snapshotBinPath)) {
        return { targetRevisionId: entry.beforeRevisionId, snapshotBinPath };
      }
    }
    if (
      entry.beforeRevisionId === input.currentRevisionId
      && entry.beforeFileName === input.currentFileName
      && entry.afterFileName === input.targetFileName
    ) {
      const snapshotBinPath = path.join(dir, `${entry.afterRevisionId}.bin`);
      if (realFileExists(snapshotBinPath)) {
        return { targetRevisionId: entry.afterRevisionId, snapshotBinPath };
      }
    }
  }
  return undefined;
}

function validateReplacementTargetFileName(
  host: LibraryServiceHost,
  openLibrary: OpenLibrary,
  row: {
    asset_id: string;
    location_kind: 'managed' | 'linked';
    linked_folder_id: string | null;
    relative_file_path: string;
  },
  rawNewFileName: string | undefined,
  sourceAbsolutePath: string,
  reservedBatchIdentities?: Set<string>,
  directoryCache = new ImportDestinationDirectoryCache(),
): ValidatedReplacementFileName {
  const currentFileName = path.posix.basename(row.relative_file_path);
  if (rawNewFileName === undefined) {
    const currentIdentity = portablePathIdentity(row.relative_file_path);
    const scopeKey = `${row.location_kind}:${row.linked_folder_id ?? ''}:${currentIdentity}`;
    if (reservedBatchIdentities) {
      if (reservedBatchIdentities.has(scopeKey)) {
        throw new LibraryServiceError('ASSET_FILE_NAME_CONFLICT');
      }
      reservedBatchIdentities.add(scopeKey);
    }
    return {
      currentFileName,
      finalFileName: currentFileName,
      finalRelativePath: row.relative_file_path,
      finalPathIdentity: currentIdentity,
      isRenamed: false,
    };
  }

  let finalFileName: string;
  try {
    finalFileName = normalizeAssetFileBaseName(rawNewFileName);
  } catch (error) {
    throw new LibraryServiceError('INVALID_ASSET_FILE_NAME', {
      reason: 'NAME_NOT_SUPPORTED',
      cause: error,
    });
  }
  if (Buffer.byteLength(finalFileName, 'utf8') > 255) {
    throw new LibraryServiceError('INVALID_ASSET_FILE_NAME', {
      reason: 'NAME_NOT_SUPPORTED',
      cause: new LibraryInputError(
        'INVALID_ASSET_FILE_NAME',
        'File name with its extension must not exceed 255 bytes.',
      ),
    });
  }
  const currentDirectory = path.posix.dirname(row.relative_file_path);
  const finalRelativePath = currentDirectory === '.'
    ? finalFileName
    : path.posix.join(currentDirectory, finalFileName);
  const finalPathIdentity = portablePathIdentity(finalRelativePath);
  const scopeKey = `${row.location_kind}:${row.linked_folder_id ?? ''}:${finalPathIdentity}`;
  if (reservedBatchIdentities) {
    if (reservedBatchIdentities.has(scopeKey)) {
      throw new LibraryServiceError('ASSET_FILE_NAME_CONFLICT');
    }
    reservedBatchIdentities.add(scopeKey);
  }

  const isRenamed = finalFileName !== currentFileName;
  if (isRenamed) {
    host.assertAssetsNotExplicitlyIgnored(openLibrary, [row.asset_id]);
    const dbConflict = row.location_kind === 'managed'
      ? openLibrary.connection
          .prepare(
            `SELECT asset_id FROM assets
              WHERE path_identity = ? AND location_kind = 'managed'
                AND deleted_at IS NULL AND asset_id != ?`,
          )
          .get(finalPathIdentity, row.asset_id)
      : openLibrary.connection
          .prepare(
            `SELECT asset_id FROM assets
              WHERE linked_folder_id = ? AND path_identity = ? AND location_kind = 'linked'
                AND deleted_at IS NULL AND asset_id != ?`,
          )
          .get(row.linked_folder_id, finalPathIdentity, row.asset_id);
    if (dbConflict) {
      throw new LibraryServiceError('ASSET_FILE_NAME_CONFLICT');
    }

    const parentDirectoryPath = path.dirname(sourceAbsolutePath);
    const targetSegmentIdentity = portablePathSegmentIdentity(finalFileName);
    try {
      if (directoryCache.matches(parentDirectoryPath, targetSegmentIdentity).some(entry => entry.name !== currentFileName)) {
        throw new LibraryServiceError('ASSET_FILE_NAME_CONFLICT');
      }
    } catch (error) {
      if (error instanceof LibraryServiceError) throw error;
      throw new LibraryServiceError('LIBRARY_NOT_WRITABLE', { cause: error });
    }
  }

  return {
    currentFileName,
    finalFileName,
    finalRelativePath,
    finalPathIdentity,
    isRenamed,
  };
}

export interface TextZipContentReplacePublic {
  zipAssetAbsolutePath(input: { libraryId: string; assetId: string }): {
    absolutePath: string;
    revisionId: string;
  };
  listZipEntries(input: { libraryId: string; assetId: string }): Promise<{
    assetId: string;
    revisionId: string;
    status: 'ready' | 'unreadable';
    truncated: boolean;
    files: Array<{ index: number; name: string; uncompressedSize: number }>;
  }>;
  readZipEntry(input: { libraryId: string; assetId: string; index: number }): Promise<{
    assetId: string;
    index: number;
    name: string;
    uncompressedSize: number;
    kind: 'image' | 'text' | 'unavailable';
    mimeType?: string;
    bytesBase64?: string;
    text?: string;
    truncated?: boolean;
  }>;
  readTextAsset(input: {
    libraryId: string;
    assetId: string;
    maxBytes?: number;
  }): {
    assetId: string;
    revisionId: string;
    content: string;
    truncated: boolean;
    byteSize: number;
    lineCount: number;
    editable: boolean;
    mimeType: string;
  };
  createTextAsset(input: {
    libraryId: string;
    folderId?: string;
    fileName: string;
    content?: string;
  }): {
    asset: AssetSummary;
  };
  saveTextAsset(input: {
    libraryId: string;
    assetId: string;
    content: string;
    expectedRevisionId?: string;
    expectedMtimeMs?: number;
    createRevision?: boolean;
  }): {
    asset: AssetSummary;
    revisionId: string;
    byteSize: number;
    lineCount: number;
  };
  stageManagedAssetContent(input: {
    libraryId: string;
    assetId: string;
    stagingToken?: string;
    dataBase64: string;
    complete: boolean;
  }): {
    assetId: string;
    stagingToken: string;
    byteSize: number;
    complete: boolean;
  };
  replaceManagedAssetContent(input: {
    libraryId: string;
    assetId: string;
    dataBase64: string;
    newFileName?: string;
    expectedRevisionId?: string;
  }): {
    assetId: string;
    revisionId: string;
    byteSize: number;
  };
  replaceManagedAssetContentBatch(input: {
    libraryId: string;
    items: Array<{
      assetId: string;
      expectedRevisionId: string;
      newFileName?: string;
      dataBase64?: string;
      stagingToken?: string;
    }>;
    automationPlan?: {
      planHash: string;
      expectedChangeSequence: number;
      assetStates: Array<{ assetId: string; stateToken: string }>;
    };
  }): {
    operationId: string;
    items: Array<{ assetId: string; revisionId: string; byteSize: number }>;
  };
  readManagedAssetContent(input: {
    libraryId: string;
    assetId: string;
    maxBytes?: number;
    offsetBytes?: number;
  }): {
    assetId: string;
    revisionId: string;
    byteSize: number;
    dataBase64: string;
    truncated: boolean;
    mimeType: string | null;
  };
  renameAssetFile(input: {
    libraryId: string;
    assetId: string;
    newBaseName?: string;
    newFileName?: string;
  }, batch?: RenameBatch): { asset: AssetSummary };
  renameAssetFileAsync(input: Parameters<LibraryServiceHost['renameAssetFile']>[0]): Promise<ReturnType<LibraryServiceHost['renameAssetFile']>>;
  getAssetFileBaseName(input: { libraryId: string; assetId: string }): string;
  getAssetFileName(input: { libraryId: string; assetId: string }): string;
  renameAssetFiles(input: {
    libraryId: string;
    items: Array<{ assetId: string; newBaseName: string }>;
  }): {
    renamedCount: number;
    skipped: Array<{
      assetId: string;
      reason: 'asset_not_found' | 'asset_unavailable' | 'name_conflict' | 'invalid_name';
    }>;
    assets: AssetSummary[];
  };
}

export interface TextZipContentReplaceInternal {
  textAssetPreviewCacheKey(libraryId: string, assetId: string, revisionId: string, maxBytes: number): string;
  readCachedTextAssetPreview(key: string): {
    assetId: string;
    revisionId: string;
    content: string;
    truncated: boolean;
    byteSize: number;
    lineCount: number;
    editable: boolean;
    mimeType: string;
  } | undefined;
  cacheTextAssetPreview(key: string, value: {
      assetId: string;
      revisionId: string;
      content: string;
      truncated: boolean;
      byteSize: number;
      lineCount: number;
      editable: boolean;
      mimeType: string;
    }): void;
  invalidateTextAssetPreviewCache(libraryId: string, assetId: string): void;
  clearTextAssetPreviewCache(libraryId: string): void;
  expandAssetIdsToSequenceMembers(openLibrary: OpenLibrary, assetIds: readonly string[]): string[];
  countLogicalAssetUnits(openLibrary: OpenLibrary, assetIds: readonly string[]): number;
}

export const textZipContentReplaceDomain: TextZipContentReplacePublic & TextZipContentReplaceInternal & ThisType<LibraryServiceHost> = {
  /**
   * Read text for a text-classified asset with a hard byte cap (Serpent-sh7).
   * Managed and linked assets are editable. Trashed assets stay read-only.
   */
    textAssetPreviewCacheKey(this: LibraryServiceHost, 
    libraryId: string,
    assetId: string,
    revisionId: string,
    maxBytes: number,
  ): string {
    return `${libraryId}\0${assetId}\0${revisionId}\0${maxBytes}`;
  },

  readCachedTextAssetPreview(this: LibraryServiceHost, 
    key: string,
  ): {
    assetId: string;
    revisionId: string;
    content: string;
    truncated: boolean;
    byteSize: number;
    lineCount: number;
    editable: boolean;
    mimeType: string;
  } | undefined {
    const entry = this.textAssetPreviewCache.get(key);
    if (!entry) return undefined;
    // Map insertion order is used as a tiny LRU. Reinsert on a hit so a
    // frequently visible text card does not evict itself during a scroll.
    this.textAssetPreviewCache.delete(key);
    this.textAssetPreviewCache.set(key, entry);
    return entry.value;
  },

  cacheTextAssetPreview(this: LibraryServiceHost, 
    key: string,
    value: {
      assetId: string;
      revisionId: string;
      content: string;
      truncated: boolean;
      byteSize: number;
      lineCount: number;
      editable: boolean;
      mimeType: string;
    },
  ): void {
    this.textAssetPreviewCache.delete(key);
    this.textAssetPreviewCache.set(key, { value });
    while (
      this.textAssetPreviewCache.size
      > LibraryServiceState.TEXT_ASSET_PREVIEW_CACHE_LIMIT
    ) {
      const oldest = this.textAssetPreviewCache.keys().next().value;
      if (oldest === undefined) break;
      this.textAssetPreviewCache.delete(oldest);
    }
  },

  invalidateTextAssetPreviewCache(this: LibraryServiceHost, 
    libraryId: string,
    assetId: string,
  ): void {
    const prefix = `${libraryId}\0${assetId}\0`;
    for (const key of this.textAssetPreviewCache.keys()) {
      if (key.startsWith(prefix)) this.textAssetPreviewCache.delete(key);
    }
  },

  clearTextAssetPreviewCache(this: LibraryServiceHost, libraryId: string): void {
    const prefix = `${libraryId}\0`;
    for (const key of this.textAssetPreviewCache.keys()) {
      if (key.startsWith(prefix)) this.textAssetPreviewCache.delete(key);
    }
  },

  zipAssetAbsolutePath(this: LibraryServiceHost, input: { libraryId: string; assetId: string }): {
    absolutePath: string;
    revisionId: string;
  } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const row = openLibrary.connection
      .prepare(
        `SELECT asset_id, relative_file_path, current_revision_id,
                availability, deleted_at
           FROM assets WHERE asset_id = ?`,
      )
      .get(input.assetId) as {
        asset_id: string;
        relative_file_path: string;
        current_revision_id: string | null;
        availability: 'available' | 'missing';
        deleted_at: string | null;
      } | undefined;
    if (!row?.current_revision_id) {
      throw new LibraryServiceError('ASSET_NOT_FOUND', { reason: 'SOURCE_NOT_FOUND' });
    }
    const isTrashed = row.deleted_at !== null;
    if (!isTrashed && row.availability !== 'available') {
      throw new LibraryServiceError('ASSET_NOT_FOUND', { reason: 'SOURCE_NOT_FOUND' });
    }
    if (path.extname(row.relative_file_path).toLowerCase() !== '.zip') {
      throw new LibraryServiceError('UNSUPPORTED_MEDIA_TYPE');
    }
    const absolutePath = isTrashed
      ? this.trashPath(
          openLibrary,
          row.asset_id,
          path.posix.basename(row.relative_file_path),
        )
      : this.resolveAssetPath(input.libraryId, input.assetId);
    return { absolutePath, revisionId: row.current_revision_id };
  },

  async listZipEntries(this: LibraryServiceHost, input: { libraryId: string; assetId: string }): Promise<{
    assetId: string;
    revisionId: string;
    status: 'ready' | 'unreadable';
    truncated: boolean;
    files: Array<{ index: number; name: string; uncompressedSize: number }>;
  }> {
    const located = this.zipAssetAbsolutePath(input);
    try {
      const listing = await listZipArchiveFiles(located.absolutePath);
      return {
        assetId: input.assetId,
        revisionId: located.revisionId,
        status: listing.status,
        truncated: listing.truncated,
        files: listing.files,
      };
    } catch {
      return {
        assetId: input.assetId,
        revisionId: located.revisionId,
        status: 'unreadable',
        truncated: false,
        files: [],
      };
    }
  },

  async readZipEntry(this: LibraryServiceHost, input: { libraryId: string; assetId: string; index: number }): Promise<{
    assetId: string;
    index: number;
    name: string;
    uncompressedSize: number;
    kind: 'image' | 'text' | 'unavailable';
    mimeType?: string;
    bytesBase64?: string;
    text?: string;
    truncated?: boolean;
  }> {
    const located = this.zipAssetAbsolutePath(input);
    const entry = await readZipArchiveEntry(located.absolutePath, input.index);
    if (!entry) {
      return {
        assetId: input.assetId,
        index: input.index,
        name: 'entry',
        uncompressedSize: 0,
        kind: 'unavailable',
      };
    }
    return { assetId: input.assetId, index: input.index, ...entry };
  },

  readTextAsset(this: LibraryServiceHost, input: {
    libraryId: string;
    assetId: string;
    maxBytes?: number;
  }): {
    assetId: string;
    revisionId: string;
    content: string;
    truncated: boolean;
    byteSize: number;
    lineCount: number;
    editable: boolean;
    mimeType: string;
  } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const row = openLibrary.connection
      .prepare(
        `SELECT asset_id, location_kind, relative_file_path, current_revision_id,
                availability, deleted_at
           FROM assets WHERE asset_id = ?`,
      )
      .get(input.assetId) as {
        asset_id: string;
        location_kind: 'managed' | 'linked';
        relative_file_path: string;
        current_revision_id: string | null;
        availability: 'available' | 'missing';
        deleted_at: string | null;
      } | undefined;
    if (!row) {
      throw new LibraryServiceError('ASSET_NOT_FOUND', { reason: 'SOURCE_NOT_FOUND' });
    }
    const isTrashed = row.deleted_at !== null;
    if (!row.current_revision_id) {
      throw new LibraryServiceError('ASSET_NOT_FOUND', { reason: 'SOURCE_NOT_FOUND' });
    }
    if (!isTrashed && row.availability !== 'available') {
      throw new LibraryServiceError('ASSET_NOT_FOUND', { reason: 'SOURCE_NOT_FOUND' });
    }
    if (LibraryServiceState.detectMediaType(row.relative_file_path) !== 'text') {
      throw new LibraryServiceError('UNSUPPORTED_MEDIA_TYPE');
    }

    const absolutePath = isTrashed
      ? this.trashPath(
          openLibrary,
          row.asset_id,
          path.posix.basename(row.relative_file_path),
        )
      : this.resolveAssetPath(input.libraryId, input.assetId);
    const maxBytes = Math.min(
      Math.max(1, input.maxBytes ?? TEXT_VIEWER_MAX_BYTES),
      TEXT_VIEWER_MAX_BYTES,
    );
    const cacheKey = this.textAssetPreviewCacheKey(
      input.libraryId,
      input.assetId,
      row.current_revision_id,
      maxBytes,
    );
    const cached = this.readCachedTextAssetPreview(cacheKey);
    if (cached) return cached;
    let buffer: Buffer;
    try {
      const fd = openSync(absolutePath, 'r');
      try {
        const stat = fstatSync(fd);
        const toRead = Math.min(Number(stat.size), maxBytes + 1);
        buffer = Buffer.alloc(toRead);
        const bytesRead = readSync(fd, buffer, 0, toRead, 0);
        buffer = buffer.subarray(0, bytesRead);
      } finally {
        closeSync(fd);
      }
    } catch (error) {
      throw new LibraryServiceError('ASSET_NOT_FOUND', {
        reason: 'SOURCE_NOT_FOUND',
        cause: error,
      });
    }

    const truncated = buffer.length > maxBytes;
    const slice = truncated ? buffer.subarray(0, maxBytes) : buffer;
    const decoded = decodeTextBytes(slice);
    if (
      decoded.binary
      || (
        slice.includes(0)
        && decoded.encoding !== 'utf-16le'
        && decoded.encoding !== 'utf-16be'
      )
    ) {
      throw new LibraryServiceError('ASSET_CONTENT_INVALID');
    }
    const content = decoded.text;
    const extension = path.extname(row.relative_file_path).toLowerCase();
    const value = {
      assetId: row.asset_id,
      revisionId: row.current_revision_id,
      content,
      truncated,
      byteSize: truncated ? maxBytes : buffer.length,
      lineCount: countTextLines(content),
      editable: !isTrashed,
      mimeType: textMimeForExtension(extension) ?? 'text/plain',
    };
    this.cacheTextAssetPreview(cacheKey, value);
    return value;
  },

  /**
   * Create a new managed text or markdown file in the library (optionally
   * placed inside a target folder), preserving unique file naming via import.
   */
  createTextAsset(this: LibraryServiceHost, input: {
    libraryId: string;
    folderId?: string;
    fileName: string;
    content?: string;
  }): {
    asset: AssetSummary;
  } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    const content = input.content ?? '';
    if (Buffer.byteLength(content, 'utf8') > TEXT_SAVE_MAX_BYTES) {
      throw new LibraryServiceError('INVALID_ASSET_METADATA');
    }
    const trimmedName = input.fileName.trim();
    const baseName = path.basename(trimmedName);
    if (
      !trimmedName ||
      !baseName ||
      baseName === '.' ||
      baseName === '..' ||
      baseName !== trimmedName ||
      trimmedName.includes('/') ||
      trimmedName.includes('\\')
    ) {
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { reason: 'IO_ERROR' });
    }
    assertNameWithinFsLimit(baseName);
    if (LibraryServiceState.detectMediaType(baseName) !== 'text') {
      throw new LibraryServiceError('UNSUPPORTED_MEDIA_TYPE');
    }

    const stagingRoot = this.options.extensionStagingRoot ?? tmpdir();
    mkdirSync(stagingRoot, { recursive: true, mode: 0o700 });
    const stageDir = mkdtempSync(path.join(stagingRoot, 'serpent-text-create-'));
    try {
      const stageFile = path.join(stageDir, baseName);
      writeFileSync(stageFile, content, 'utf-8');
      const prepared = this.prepareOrExecuteImport({
        libraryId: input.libraryId,
        ...(input.folderId === undefined ? {} : { targetFolderId: input.folderId }),
        sourceKind: 'files',
        sourcePaths: [stageFile],
        dedupeSameNameByContent: false,
      });
      const completion = this.finishImportWithoutUserDecision(prepared, {
        suspectedDuplicate: 'create-copy',
        nameConflict: 'keep-both',
      });
      const created = completion.assets[0];
      if (!created) {
        throw new LibraryServiceError('IMPORT_APPLY_FAILED', { reason: 'IO_ERROR' });
      }
      const [freshSummary] = this.managedMoveSummaries(openLibrary, [created.assetId]);
      return {
        asset: freshSummary ?? created,
      };
    } finally {
      try {
        rmSync(stageDir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup.
      }
    }
  },

  /**
   * Save UTF-8 text back to the asset source. Managed files stay inside the
   * library. Linked files are written to their source path. Trashed assets
   * are rejected.
   */
    saveTextAsset(this: LibraryServiceHost, input: {
    libraryId: string;
    assetId: string;
    content: string;
    expectedRevisionId?: string;
    expectedMtimeMs?: number;
    createRevision?: boolean;
  }): {
    asset: AssetSummary;
    revisionId: string;
    byteSize: number;
    lineCount: number;
  } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    if (Buffer.byteLength(input.content, 'utf8') > TEXT_SAVE_MAX_BYTES) {
      throw new LibraryServiceError('INVALID_ASSET_METADATA');
    }

    const row = openLibrary.connection
      .prepare(
        `SELECT asset_id, location_kind, relative_file_path, current_revision_id,
                availability, deleted_at
           FROM assets WHERE asset_id = ?`,
      )
      .get(input.assetId) as {
        asset_id: string;
        location_kind: 'managed' | 'linked';
        relative_file_path: string;
        current_revision_id: string | null;
        availability: 'available' | 'missing';
        deleted_at: string | null;
      } | undefined;
    if (!row || row.deleted_at || row.availability !== 'available' || !row.current_revision_id) {
      throw new LibraryServiceError('ASSET_NOT_FOUND', { reason: 'SOURCE_NOT_FOUND' });
    }
    if (LibraryServiceState.detectMediaType(row.relative_file_path) !== 'text') {
      throw new LibraryServiceError('UNSUPPORTED_MEDIA_TYPE');
    }
    if (
      input.expectedRevisionId &&
      input.expectedRevisionId !== row.current_revision_id
    ) {
      throw new LibraryServiceError('VERSION_CONFLICT');
    }

    const absolutePath = this.resolveAssetPath(input.libraryId, input.assetId);
    if (input.expectedMtimeMs !== undefined) {
      let existingStat: Stats | BigIntStats;
      try {
        existingStat = this.options.assetLstat
          ? this.options.assetLstat(absolutePath)
          : lstatSync(absolutePath, { bigint: true });
      } catch (error) {
        throw new LibraryServiceError('ASSET_NOT_FOUND', {
          reason: 'SOURCE_NOT_FOUND',
          cause: error,
        });
      }
      if (Math.abs(Number(existingStat.mtimeMs) - input.expectedMtimeMs) > 1) {
        throw new LibraryServiceError('VERSION_CONFLICT');
      }
    }
    const dir = path.dirname(absolutePath);
    const tmpPath = path.join(dir, `.serpent-text-edit-${randomUUID()}.tmp`);
    const payload = Buffer.from(input.content, 'utf8');
    this.noteClientFilesystemMutation();
    try {
      writeFileSync(tmpPath, payload);
      const fd = openSync(tmpPath, 'r+');
      try {
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(tmpPath, absolutePath);
    } catch (error) {
      try {
        rmSync(tmpPath, { force: true });
      } catch {
        // Best-effort cleanup.
      }
      throw new LibraryServiceError('LIBRARY_NOT_WRITABLE', { cause: error });
    }

    // Persist the filesystem mtime/size so a subsequent watcher refresh does not
    // invent an `external_change` revision and break the next expectedRevisionId.
    let fileStat: Stats | BigIntStats;
    try {
      fileStat = this.options.assetLstat
        ? this.options.assetLstat(absolutePath)
        : lstatSync(absolutePath, { bigint: true });
    } catch (error) {
      throw new LibraryServiceError('LIBRARY_NOT_WRITABLE', { cause: error });
    }
    const storedByteSize = Number(fileStat.size);
    if (!Number.isSafeInteger(storedByteSize)) {
      throw new LibraryServiceError('LIBRARY_NOT_WRITABLE');
    }
    const modifiedAt = new Date(Number(fileStat.mtimeMs)).toISOString();
    const now = new Date().toISOString();
    const previousRevisionId = row.current_revision_id;
    const createRevision = input.createRevision === true;
    const revisionId = createRevision ? randomUUID() : previousRevisionId;
    openLibrary.connection.transaction(() => {
      if (createRevision) {
        openLibrary.connection
          .prepare(
            `INSERT INTO revisions
               (revision_id, asset_id, parent_revision_id, byte_size, modified_at,
                original_filename, origin, accepted_at)
             VALUES (?, ?, ?, ?, ?, ?, 'replace', ?)`,
          )
          .run(
            revisionId,
            input.assetId,
            previousRevisionId,
            storedByteSize,
            modifiedAt,
            path.posix.basename(row.relative_file_path),
            now,
          );
        openLibrary.connection
          .prepare(
            `UPDATE assets
                SET current_revision_id = ?, updated_at = ?
              WHERE asset_id = ?`,
          )
          .run(revisionId, now, input.assetId);
        openLibrary.connection
          .prepare(
            `UPDATE revision_artifacts
                SET invalidated_at = ?
              WHERE revision_id = ?
                AND invalidated_at IS NULL`,
          )
          .run(now, previousRevisionId);
      } else {
        openLibrary.connection
          .prepare(
            `UPDATE revisions
                SET byte_size = ?, modified_at = ?
              WHERE revision_id = ?`,
          )
          .run(storedByteSize, modifiedAt, revisionId);
        openLibrary.connection
          .prepare(`UPDATE assets SET updated_at = ? WHERE asset_id = ?`)
          .run(now, input.assetId);
        openLibrary.connection
          .prepare(
            `UPDATE revision_artifacts
                SET invalidated_at = ?
              WHERE revision_id = ?
                AND invalidated_at IS NULL`,
          )
          .run(now, revisionId);
      }
      this.syncAssetSearchContent(openLibrary.connection, input.assetId);
    })();

    const [asset] = this.managedMoveSummaries(openLibrary, [input.assetId]);
    if (!asset) throw new LibraryServiceError('ASSET_NOT_FOUND');
    this.invalidateTextAssetPreviewCache(input.libraryId, input.assetId);
    this.options.onAssetsChanged?.({
      type: 'asset.changed',
      libraryId: input.libraryId,
      changedCount: 1,
      missingCount: 0,
      source: 'text-save',
      nativeDragPathsChanged: true,
    });
    return {
      asset,
      revisionId,
      byteSize: storedByteSize,
      lineCount: countTextLines(input.content),
    };
  },

  /**
   * Append one bounded chunk to a Worker-owned content staging entry. The
   * token is opaque to callers and never resolves to a filesystem path.
   */
    stageManagedAssetContent(this: LibraryServiceHost, input: {
    libraryId: string;
    assetId: string;
    stagingToken?: string;
    dataBase64: string;
    complete: boolean;
  }): {
    assetId: string;
    stagingToken: string;
    byteSize: number;
    complete: boolean;
  } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    if (
      input.dataBase64.length === 0
      || input.dataBase64.length % 4 !== 0
      || !/^[A-Za-z0-9+/]*={0,2}$/u.test(input.dataBase64)
    ) {
      throw new LibraryServiceError('INVALID_ASSET_METADATA');
    }
    const payload = Buffer.from(input.dataBase64, 'base64');
    if (payload.length === 0 || payload.length > CONTENT_REPLACE_STAGE_CHUNK_MAX_BYTES) {
      throw new LibraryServiceError('INVALID_ASSET_METADATA');
    }
    const row = openLibrary.connection
      .prepare(`SELECT asset_id, location_kind, linked_folder_id, availability, deleted_at, current_revision_id
           FROM assets WHERE asset_id = ?`)
      .get(input.assetId) as {
        asset_id: string;
        location_kind: 'managed' | 'linked';
        linked_folder_id: string | null;
        availability: 'available' | 'missing';
        deleted_at: string | null;
        current_revision_id: string | null;
      } | undefined;
    if (
      !row ||
      row.availability !== 'available' ||
      row.deleted_at !== null ||
      row.current_revision_id === null
    ) {
      throw new LibraryServiceError('ASSET_NOT_FOUND', { reason: 'SOURCE_NOT_FOUND' });
    }
    if (row.location_kind === 'linked') {
      const linkedFolder = openLibrary.connection
        .prepare('SELECT absolute_root_path, status FROM linked_folders WHERE folder_id = ?')
        .get(row.linked_folder_id) as {
          absolute_root_path: string;
          status: 'available' | 'offline';
        } | undefined;
      if (
        !linkedFolder ||
        linkedFolder.status !== 'available' ||
        this.linkedRootIsGone(linkedFolder.absolute_root_path)
      ) {
        throw new LibraryServiceError('ASSET_NOT_FOUND', { reason: 'SOURCE_NOT_FOUND' });
      }
    }

    const stagingToken = input.stagingToken ?? randomUUID();
    if (!UUID.test(stagingToken)) {
      throw new LibraryServiceError('INVALID_ASSET_METADATA');
    }
    const stagingRoot = path.join(openLibrary.summary.libraryPath, '.serpent', 'content-staging');
    mkdirSync(stagingRoot, { recursive: true });
    const stagedPath = path.join(stagingRoot, `${stagingToken}.bin`);
    const metadataPath = path.join(stagingRoot, `${stagingToken}.json`);
    let metadata: { assetId: string; byteSize: number; complete: boolean } | undefined;
    try {
      const parsed = JSON.parse(readFileSync(metadataPath, 'utf8')) as unknown;
      if (
        typeof parsed !== 'object' ||
        parsed === null ||
        !('assetId' in parsed) ||
        typeof parsed.assetId !== 'string' ||
        !('byteSize' in parsed) ||
        typeof parsed.byteSize !== 'number' ||
        !Number.isSafeInteger(parsed.byteSize) ||
        !('complete' in parsed) ||
        typeof parsed.complete !== 'boolean'
      ) {
        throw new Error('Invalid content staging metadata.');
      }
      metadata = {
        assetId: parsed.assetId,
        byteSize: parsed.byteSize,
        complete: parsed.complete,
      };
    } catch (error) {
      if (!isMissingPathError(error)) {
        throw new LibraryServiceError('LIBRARY_CORRUPT', { cause: error });
      }
    }
    if (metadata !== undefined && metadata.assetId !== input.assetId) {
      throw new LibraryServiceError('INVALID_ASSET_METADATA');
    }
    if (metadata?.complete === true) {
      throw new LibraryServiceError('INVALID_ASSET_METADATA');
    }
    let existingByteSize = metadata?.byteSize ?? 0;
    let stagedByteSize: number | undefined;
    try {
      const entry = lstatSync(stagedPath);
      if (!entry.isFile() || entry.isSymbolicLink()) {
        throw new LibraryServiceError('LIBRARY_CORRUPT');
      }
      const byteSize = Number(entry.size);
      if (!Number.isSafeInteger(byteSize) || byteSize < 0) {
        throw new LibraryServiceError('LIBRARY_CORRUPT');
      }
      stagedByteSize = byteSize;
      if (metadata === undefined) {
        throw new LibraryServiceError('LIBRARY_CORRUPT');
      }
    } catch (error) {
      if (error instanceof LibraryServiceError) throw error;
      if (!isMissingPathError(error)) throw new LibraryServiceError('LIBRARY_CORRUPT', { cause: error });
      if (metadata !== undefined) throw new LibraryServiceError('LIBRARY_CORRUPT');
    }
    if (metadata !== undefined && stagedByteSize !== metadata.byteSize) {
      throw new LibraryServiceError('LIBRARY_CORRUPT');
    }
    const descriptor = openSync(stagedPath, 'a', 0o600);
    try {
      writeSync(descriptor, payload);
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
    existingByteSize += payload.length;
    const nextMetadata = JSON.stringify({
      assetId: input.assetId,
      byteSize: existingByteSize,
      complete: input.complete,
    });
    const metadataTempPath = `${metadataPath}.tmp-${randomUUID()}`;
    try {
      writeFileSync(metadataTempPath, nextMetadata, { encoding: 'utf8', mode: 0o600 });
      renameSync(metadataTempPath, metadataPath);
    } catch (error) {
      rmSync(metadataTempPath, { force: true });
      throw new LibraryServiceError('LIBRARY_NOT_WRITABLE', { cause: error });
    }
    return {
      assetId: input.assetId,
      stagingToken,
      byteSize: existingByteSize,
      complete: input.complete,
    };
  },

  /**
   * Replace the bytes of an available managed or linked asset while optionally
   * atomically updating its file name / extension (`newFileName`). When
   * `newFileName` is supplied, both the old and new content revisions are
   * preserved under `.serpent/content-history/<assetId>/` and an `asset-rename`
   * history entry is recorded so Undo/Redo restores both bytes and file name.
   */
    replaceManagedAssetContent(this: LibraryServiceHost, input: {
    libraryId: string;
    assetId: string;
    dataBase64: string;
    newFileName?: string;
    expectedRevisionId?: string;
  }): {
    assetId: string;
    revisionId: string;
    byteSize: number;
  } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    if (
      input.dataBase64.length === 0
      || input.dataBase64.length % 4 !== 0
      || !/^[A-Za-z0-9+/]*={0,2}$/u.test(input.dataBase64)
    ) {
      throw new LibraryServiceError('INVALID_ASSET_METADATA');
    }

    const payload = Buffer.from(input.dataBase64, 'base64');

    const row = openLibrary.connection
      .prepare(
        `SELECT asset_id, location_kind, linked_folder_id, relative_file_path, current_revision_id,
                availability, deleted_at
           FROM assets WHERE asset_id = ?`,
      )
      .get(input.assetId) as {
        asset_id: string;
        location_kind: 'managed' | 'linked';
        linked_folder_id: string | null;
        relative_file_path: string;
        current_revision_id: string | null;
        availability: 'available' | 'missing';
        deleted_at: string | null;
      } | undefined;
    if (!row) throw new LibraryServiceError('ASSET_NOT_FOUND');
    if (row.deleted_at !== null || row.availability !== 'available' || !row.current_revision_id) {
      throw new LibraryServiceError('ASSET_NOT_FOUND', { reason: 'SOURCE_NOT_FOUND' });
    }
    if (row.location_kind === 'linked') {
      const linkedFolder = openLibrary.connection
        .prepare('SELECT absolute_root_path, status FROM linked_folders WHERE folder_id = ?')
        .get(row.linked_folder_id) as {
          absolute_root_path: string;
          status: 'available' | 'offline';
        } | undefined;
      if (
        !linkedFolder ||
        linkedFolder.status !== 'available' ||
        this.linkedRootIsGone(linkedFolder.absolute_root_path)
      ) {
        throw new LibraryServiceError('ASSET_NOT_FOUND', { reason: 'SOURCE_NOT_FOUND' });
      }
    }
    if (
      input.expectedRevisionId !== undefined
      && input.expectedRevisionId !== row.current_revision_id
    ) {
      throw new LibraryServiceError('VERSION_CONFLICT');
    }

    const sourceAbsolutePath = this.resolveAssetPath(input.libraryId, input.assetId);
    const target = validateReplacementTargetFileName(
      this,
      openLibrary,
      row,
      input.newFileName,
      sourceAbsolutePath,
    );
    const dir = path.dirname(sourceAbsolutePath);
    const targetAbsolutePath = path.join(dir, target.finalFileName);
    const revisionId = randomUUID();

    if (input.newFileName !== undefined) {
      persistContentReplaceHistorySnapshot({
        libraryPath: openLibrary.summary.libraryPath,
        assetId: row.asset_id,
        beforeFileName: target.currentFileName,
        beforeRevisionId: row.current_revision_id,
        beforeSourcePath: sourceAbsolutePath,
        afterFileName: target.finalFileName,
        afterRevisionId: revisionId,
        afterSourceOrBytes: payload,
      });
    }

    const tmpPath = path.join(dir, `.serpent-content-replace-${randomUUID()}.tmp`);
    if (target.isRenamed) {
      this.cancelReconciliationForClientMutation(input.libraryId);
    }
    this.noteClientFilesystemMutation();
    const caseOnlyRename = target.isRenamed
      && portablePathSegmentIdentity(target.finalFileName) === portablePathSegmentIdentity(target.currentFileName);
    try {
      writeFileSync(tmpPath, payload);
      const fd = openSync(tmpPath, 'r+');
      try {
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      if (!target.isRenamed) {
        renameSync(tmpPath, sourceAbsolutePath);
      } else if (caseOnlyRename) {
        renameSync(tmpPath, sourceAbsolutePath);
        this.renamePathWithWindowsRetry(sourceAbsolutePath, targetAbsolutePath);
      } else {
        renameSync(tmpPath, targetAbsolutePath);
        rmSync(sourceAbsolutePath, { force: true });
      }
    } catch (error) {
      try {
        rmSync(tmpPath, { force: true });
      } catch {
        // Best-effort cleanup.
      }
      throw new LibraryServiceError('LIBRARY_NOT_WRITABLE', { cause: error });
    }

    let fileStat: Stats | BigIntStats;
    try {
      fileStat = this.options.assetLstat
        ? this.options.assetLstat(targetAbsolutePath)
        : lstatSync(targetAbsolutePath, { bigint: true });
    } catch (error) {
      throw new LibraryServiceError('LIBRARY_NOT_WRITABLE', { cause: error });
    }
    const storedByteSize = Number(fileStat.size);
    if (!Number.isSafeInteger(storedByteSize)) {
      throw new LibraryServiceError('LIBRARY_NOT_WRITABLE');
    }
    const modifiedAt = new Date(Number(fileStat.mtimeMs)).toISOString();
    const now = new Date().toISOString();
    try {
      openLibrary.connection.transaction(() => {
        openLibrary.connection
          .prepare(
            `INSERT INTO revisions
               (revision_id, asset_id, parent_revision_id, byte_size, modified_at,
                original_filename, origin, accepted_at)
             VALUES (?, ?, ?, ?, ?, ?, 'replace', ?)`,
          )
          .run(
            revisionId,
            input.assetId,
            row.current_revision_id,
            storedByteSize,
            modifiedAt,
            target.finalFileName,
            now,
          );
        if (target.isRenamed) {
          openLibrary.connection
            .prepare(
              `UPDATE assets
                  SET current_revision_id = ?, relative_file_path = ?, path_identity = ?, updated_at = ?
                WHERE asset_id = ?`,
            )
            .run(revisionId, target.finalRelativePath, target.finalPathIdentity, now, input.assetId);
        } else {
          openLibrary.connection
            .prepare(
              `UPDATE assets
                  SET current_revision_id = ?, updated_at = ?
                WHERE asset_id = ?`,
            )
            .run(revisionId, now, input.assetId);
        }
        openLibrary.connection
          .prepare(
            `UPDATE revision_artifacts
                SET invalidated_at = ?
              WHERE revision_id = ?
                AND invalidated_at IS NULL`,
          )
          .run(now, row.current_revision_id);
        this.syncAssetSearchContent(openLibrary.connection, input.assetId);
      })();
    } catch (error) {
      if (input.newFileName !== undefined) {
        const beforeBinPath = path.join(
          contentHistoryAssetDirectory(openLibrary.summary.libraryPath, row.asset_id),
          `${row.current_revision_id}.bin`,
        );
        try {
          if (realFileExists(beforeBinPath)) {
            if (target.isRenamed && !caseOnlyRename) {
              copyFileSync(beforeBinPath, sourceAbsolutePath);
              rmSync(targetAbsolutePath, { force: true });
            } else if (caseOnlyRename) {
              this.renamePathWithWindowsRetry(targetAbsolutePath, sourceAbsolutePath);
              copyFileSync(beforeBinPath, sourceAbsolutePath);
            } else {
              copyFileSync(beforeBinPath, sourceAbsolutePath);
            }
          }
        } catch (rollbackError) {
          this.diagnose('asset.content-replace.rollback', rollbackError, {
            libraryId: input.libraryId,
            assetId: row.asset_id,
          });
        }
      }
      throw error;
    }

    if (input.newFileName !== undefined && this.historyReplayDepth === 0) {
      this.recordOperationHistory({
        libraryId: input.libraryId,
        source: 'desktop',
        sourceReference: null,
        commandId: 'asset.content.replace',
        labelKey: 'history.asset.rename',
        labelArgs: { count: 1 },
        affectedCount: 1,
        affectedEntities: [input.assetId],
        forwardRecipe: {
          kind: 'asset-rename',
          version: 1,
          payload: {
            assetId: input.assetId,
            expectedFileName: target.currentFileName,
            newFileName: target.finalFileName,
          },
        },
        inverseRecipe: {
          kind: 'asset-rename',
          version: 1,
          payload: {
            assetId: input.assetId,
            expectedFileName: target.finalFileName,
            newFileName: target.currentFileName,
          },
        },
      });
    }

    this.invalidateTextAssetPreviewCache(input.libraryId, input.assetId);
    if (this.thumbnailEligible(input.libraryId, target.finalRelativePath)) {
      this.enqueueThumbnailJobs(input.libraryId, {
        assetIds: [input.assetId],
        priority: 300,
        repairFailed: true,
      });
    }
    this.options.onAssetsChanged?.({
      type: 'asset.changed',
      libraryId: input.libraryId,
      changedCount: 1,
      missingCount: 0,
      source: 'content-replace',
      nativeDragPathsChanged: true,
    });
    return {
      assetId: input.assetId,
      revisionId,
      byteSize: storedByteSize,
    };
  },

  /**
   * Replace several managed or linked assets under one change-sequence fence.
   * Every expected revision, staged source, and optional `newFileName` conflict
   * is validated before the first destination is touched.
   */
    replaceManagedAssetContentBatch(this: LibraryServiceHost, input: {
    libraryId: string;
    items: Array<{
      assetId: string;
      expectedRevisionId: string;
      newFileName?: string;
      dataBase64?: string;
      stagingToken?: string;
    }>;
    automationPlan?: {
      planHash: string;
      expectedChangeSequence: number;
      assetStates: Array<{ assetId: string; stateToken: string }>;
    };
  }): {
    operationId: string;
    items: Array<{ assetId: string; revisionId: string; byteSize: number }>;
  } {
    if (
      input.items.length === 0 ||
      input.items.length > CONTENT_REPLACE_BATCH_MAX_ITEMS ||
      new Set(input.items.map((item) => item.assetId)).size !== input.items.length ||
      input.items.some((item) => (
        (item.dataBase64 === undefined) === (item.stagingToken === undefined)
      ))
    ) {
      throw new LibraryServiceError('INVALID_ASSET_METADATA');
    }
    if (input.automationPlan !== undefined) {
      this.validateAutomationFileOperationPlan({
        libraryId: input.libraryId,
        operation: 'replace-content',
        assetIds: input.items.map((item) => item.assetId),
        planHash: input.automationPlan.planHash,
        expectedChangeSequence: input.automationPlan.expectedChangeSequence,
        assetStates: input.automationPlan.assetStates,
      });
    }
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    const itemIds = input.items.map((item) => item.assetId);
    const rows = withSqliteInPredicate(
      openLibrary.connection,
      'assets.asset_id',
      itemIds,
      (sql, params) =>
        openLibrary.connection.prepare(
          `SELECT assets.asset_id, assets.location_kind, assets.linked_folder_id, assets.relative_file_path, assets.current_revision_id,
                  revisions.modified_at AS current_modified_at,
                  availability, deleted_at
             FROM assets
             LEFT JOIN revisions ON revisions.revision_id = assets.current_revision_id
            WHERE ${sql}`,
        ).all(...params) as Array<{
          asset_id: string;
          location_kind: 'managed' | 'linked';
          linked_folder_id: string | null;
          relative_file_path: string;
          current_revision_id: string | null;
          availability: 'available' | 'missing';
          deleted_at: string | null;
          current_modified_at: string | null;
        }>,
    );
    const rowById = new Map(rows.map((row) => [row.asset_id, row]));
    const reservedBatchIdentities = new Set<string>();
    const directoryCache = new ImportDestinationDirectoryCache();
    const targetByAssetId = new Map<string, ValidatedReplacementFileName>();
    const anyItemHasNewFileName = input.items.some((item) => item.newFileName !== undefined);

    for (const item of input.items) {
      const row = rowById.get(item.assetId);
      if (
        !row ||
        row.deleted_at !== null ||
        row.availability !== 'available' ||
        row.current_revision_id === null
      ) {
        throw new LibraryServiceError('ASSET_NOT_FOUND', { reason: 'SOURCE_NOT_FOUND' });
      }
      if (row.location_kind === 'linked') {
        const linkedFolder = openLibrary.connection
          .prepare('SELECT absolute_root_path, status FROM linked_folders WHERE folder_id = ?')
          .get(row.linked_folder_id) as {
            absolute_root_path: string;
            status: 'available' | 'offline';
          } | undefined;
        if (
          !linkedFolder ||
          linkedFolder.status !== 'available' ||
          this.linkedRootIsGone(linkedFolder.absolute_root_path)
        ) {
          throw new LibraryServiceError('ASSET_NOT_FOUND', { reason: 'SOURCE_NOT_FOUND' });
        }
      }
      if (row.current_revision_id !== item.expectedRevisionId) {
        throw new LibraryServiceError('VERSION_CONFLICT');
      }
      const sourcePath = this.resolveAssetPath(input.libraryId, item.assetId);
      targetByAssetId.set(
        item.assetId,
        validateReplacementTargetFileName(
          this,
          openLibrary,
          row,
          item.newFileName,
          sourcePath,
          reservedBatchIdentities,
          directoryCache,
        ),
      );
    }

    const operationId = randomUUID();
    const operationPath = path.join(
      this.assertSafeOperationsRoot(openLibrary.summary.libraryPath),
      operationId,
    );
    const stagePath = path.join(operationPath, 'stage');
    const backupPath = path.join(operationPath, 'backup');
    const manifest: ContentReplaceBatchOperationManifest = {
      kind: 'content-replace-batch',
      version: 6,
      files: [],
    };
    const resultItems: Array<{ assetId: string; revisionId: string; byteSize: number }> = [];
    mkdirSync(stagePath, { recursive: true });
    mkdirSync(backupPath, { recursive: true });
    try {
      for (const [index, item] of input.items.entries()) {
        const row = rowById.get(item.assetId)!;
        const stageName = `${index}.stage`;
        const stageFilePath = path.join(stagePath, stageName);
        if (item.dataBase64 !== undefined) {
          if (
            item.dataBase64.length === 0 ||
            item.dataBase64.length % 4 !== 0 ||
            !/^[A-Za-z0-9+/]*={0,2}$/u.test(item.dataBase64)
          ) {
            throw new LibraryServiceError('INVALID_ASSET_METADATA');
          }
          const payload = Buffer.from(item.dataBase64, 'base64');
          if (payload.length === 0) {
            throw new LibraryServiceError('INVALID_ASSET_METADATA');
          }
          writeFileSync(stageFilePath, payload, { mode: 0o600 });
        } else {
          const stagingToken = item.stagingToken!;
          if (!UUID.test(stagingToken)) throw new LibraryServiceError('INVALID_ASSET_METADATA');
          const stagingRoot = path.join(openLibrary.summary.libraryPath, '.serpent', 'content-staging');
          const stagedPath = path.join(stagingRoot, `${stagingToken}.bin`);
          const metadataPath = path.join(stagingRoot, `${stagingToken}.json`);
          let metadata: unknown;
          let stagedByteSize: number | undefined;
          try {
            metadata = JSON.parse(readFileSync(metadataPath, 'utf8')) as unknown;
            const entry = lstatSync(stagedPath);
            if (!entry.isFile() || entry.isSymbolicLink()) throw new Error('Invalid staged content.');
            const byteSize = Number(entry.size);
            if (!Number.isSafeInteger(byteSize) || byteSize < 0) {
              throw new Error('Invalid staged content length.');
            }
            stagedByteSize = byteSize;
          } catch (error) {
            throw new LibraryServiceError('INVALID_ASSET_METADATA', { cause: error });
          }
          if (
            typeof metadata !== 'object' ||
            metadata === null ||
            !('assetId' in metadata) ||
            metadata.assetId !== item.assetId ||
            !('byteSize' in metadata) ||
            typeof metadata.byteSize !== 'number' ||
            !Number.isSafeInteger(metadata.byteSize) ||
            metadata.byteSize <= 0 ||
            !('complete' in metadata) ||
            metadata.complete !== true
          ) {
            throw new LibraryServiceError('INVALID_ASSET_METADATA');
          }
          if (stagedByteSize !== metadata.byteSize) {
            throw new LibraryServiceError('INVALID_ASSET_METADATA');
          }
          copyFileSync(stagedPath, stageFilePath);
        }
        const stat = lstatSync(stageFilePath);
        const byteSize = Number(stat.size);
        if (!Number.isSafeInteger(byteSize) || byteSize <= 0) {
          throw new LibraryServiceError('INVALID_ASSET_METADATA');
        }
        const revisionId = randomUUID();
        manifest.files.push({
          assetId: item.assetId,
          backupName: `${index}.backup`,
          destinationRelativePath: row.relative_file_path,
          renamedFileName: targetByAssetId.get(item.assetId)?.isRenamed ? targetByAssetId.get(item.assetId)!.finalFileName : undefined,
          newRevisionId: revisionId,
          originalModifiedAt: row.current_modified_at ?? (() => {
            throw new LibraryServiceError('LIBRARY_CORRUPT');
          })(),
          originalSha256: sha256FileAtPath(this.resolveAssetPath(input.libraryId, item.assetId)),
          previousRevisionId: row.current_revision_id!,
          sha256: sha256FileAtPath(stageFilePath),
          stageName,
        });
        resultItems.push({ assetId: item.assetId, revisionId, byteSize });
      }

      const now = new Date().toISOString();
      openLibrary.connection.prepare(
        `INSERT INTO file_operations
           (operation_id, kind, status, manifest_json, error_code, created_at, updated_at)
         VALUES (?, 'content-replace-batch', 'preparing', ?, NULL, ?, ?)`,
      ).run(operationId, JSON.stringify(manifest), now, now);
      const jobLease = new LibraryWriteCoordinator(openLibrary.writeConnection, input.libraryId)
        .claimJobOnce(operationId);
      const renamedOnDisk: Array<{ fromPath: string; toPath: string }> = [];
      try {
        openLibrary.connection.prepare(
          `UPDATE file_operations SET status = 'applying', updated_at = ? WHERE operation_id = ? AND status = 'preparing'`,
        ).run(new Date().toISOString(), operationId);
        for (const file of manifest.files) {
          renewJobLeaseIfDue(jobLease);
          const destinationPath = this.resolveAssetPath(input.libraryId, file.assetId);
          this.options.beforeContentReplaceBatchBackup?.({
            assetId: file.assetId,
            libraryId: input.libraryId,
          });
          if (sha256FileAtPath(destinationPath) !== file.originalSha256) {
            throw new LibraryServiceError('VERSION_CONFLICT', { reason: 'SOURCE_CHANGED' });
          }
          copyFileSync(destinationPath, path.join(backupPath, file.backupName));
        }
        this.failAt('crash-content-replace-batch-after-backup');
        for (const file of manifest.files) {
          renewJobLeaseIfDue(jobLease);
          const destinationPath = this.resolveAssetPath(input.libraryId, file.assetId);
          if (sha256FileAtPath(destinationPath) !== file.originalSha256) {
            throw new LibraryServiceError('VERSION_CONFLICT', { reason: 'SOURCE_CHANGED' });
          }
          const temporaryPath = path.join(
            path.dirname(destinationPath),
            `.serpent-content-replace-batch-${operationId}-${file.assetId}.tmp`,
          );
          renewJobLeaseIfDue(jobLease);
          copyFileSync(path.join(stagePath, file.stageName), temporaryPath);
          const descriptor = openSync(temporaryPath, 'r+');
          try {
            fsyncSync(descriptor);
          } finally {
            closeSync(descriptor);
          }
          renewJobLeaseIfDue(jobLease);
          this.noteClientFilesystemMutation();
          renameSync(temporaryPath, destinationPath);
          this.failAt('crash-content-replace-batch-after-first-file');
        }
        this.failAt('crash-content-replace-batch-before-db-commit');

        if (anyItemHasNewFileName) {
          this.cancelReconciliationForClientMutation(input.libraryId);
          for (const file of manifest.files) {
            renewJobLeaseIfDue(jobLease);
            const target = targetByAssetId.get(file.assetId)!;
            persistContentReplaceHistorySnapshot({
              libraryPath: openLibrary.summary.libraryPath,
              assetId: file.assetId,
              beforeFileName: target.currentFileName,
              beforeRevisionId: file.previousRevisionId,
              beforeSourcePath: path.join(backupPath, file.backupName),
              afterFileName: target.finalFileName,
              afterRevisionId: file.newRevisionId,
              afterSourceOrBytes: path.join(stagePath, file.stageName),
              checkpoint: () => renewJobLeaseIfDue(jobLease),
            });
            if (target.isRenamed) {
              renewJobLeaseIfDue(jobLease);
              const currentPath = this.resolveAssetPath(input.libraryId, file.assetId);
              const finalPath = path.join(path.dirname(currentPath), target.finalFileName);
              this.noteClientFilesystemMutation();
              assertBatchRenameDestination(currentPath, finalPath);
              this.renamePathWithWindowsRetry(currentPath, finalPath);
              renamedOnDisk.push({ fromPath: currentPath, toPath: finalPath });
            }
          }
        }

        const committedAt = new Date().toISOString();
        openLibrary.connection.transaction(() => {
          for (const file of manifest.files) {
            renewJobLeaseIfDue(jobLease);
            const target = targetByAssetId.get(file.assetId)!;
            const currentResolvedPath = this.resolveAssetPath(input.libraryId, file.assetId);
            const finalPath = target.isRenamed
              ? path.join(path.dirname(currentResolvedPath), target.finalFileName)
              : currentResolvedPath;
            const fileStat = lstatSync(finalPath, { bigint: true });
            const storedByteSize = Number(fileStat.size);
            if (!Number.isSafeInteger(storedByteSize)) {
              throw new LibraryServiceError('LIBRARY_NOT_WRITABLE');
            }
            openLibrary.connection.prepare(
              `INSERT INTO revisions
                 (revision_id, asset_id, parent_revision_id, byte_size, modified_at,
                  original_filename, origin, accepted_at)
               VALUES (?, ?, ?, ?, ?, ?, 'replace', ?)`,
            ).run(
              file.newRevisionId,
              file.assetId,
              file.previousRevisionId,
              storedByteSize,
              new Date(Number(fileStat.mtimeMs)).toISOString(),
              target.finalFileName,
              committedAt,
            );
            const changed = target.isRenamed
              ? openLibrary.connection.prepare(
                  `UPDATE assets
                      SET current_revision_id = ?, relative_file_path = ?, path_identity = ?, updated_at = ?
                    WHERE asset_id = ? AND current_revision_id = ?`,
                ).run(
                  file.newRevisionId,
                  target.finalRelativePath,
                  target.finalPathIdentity,
                  committedAt,
                  file.assetId,
                  file.previousRevisionId,
                )
              : openLibrary.connection.prepare(
                  `UPDATE assets SET current_revision_id = ?, updated_at = ?
                     WHERE asset_id = ? AND current_revision_id = ?`,
                ).run(file.newRevisionId, committedAt, file.assetId, file.previousRevisionId);
            if (changed.changes !== 1) {
              throw new LibraryServiceError('VERSION_CONFLICT');
            }
            openLibrary.connection.prepare(
              `UPDATE revision_artifacts SET invalidated_at = ?
                 WHERE revision_id = ? AND invalidated_at IS NULL`,
            ).run(committedAt, file.previousRevisionId);
            this.syncAssetSearchContent(openLibrary.connection, file.assetId);
          }
          jobLease.assertCurrent();
          openLibrary.connection.prepare(
            `UPDATE file_operations SET status = 'committed', updated_at = ? WHERE operation_id = ?`,
          ).run(committedAt, operationId);
        })();
        this.failAt('crash-content-replace-batch-after-db-commit');
      } catch (error) {
        if (error instanceof SimulatedCrashError) throw error;
        const row = openLibrary.connection.prepare(
          `SELECT status, manifest_json, error_code, operation_id FROM file_operations WHERE operation_id = ?`,
        ).get(operationId) as OperationRow | undefined;
        if (row?.status === 'committed') {
          this.diagnose('asset.content-replace-batch.post-commit', error, {
            operationId,
            libraryId: input.libraryId,
          });
        } else if (row) {
          assertRecoveryOwnership(jobLease);
          for (let idx = renamedOnDisk.length - 1; idx >= 0; idx -= 1) {
            const pair = renamedOnDisk[idx]!;
            try {
              this.renamePathWithWindowsRetry(pair.toPath, pair.fromPath);
            } catch (rollbackRenameError) {
              this.diagnose('asset.content-replace-batch.rename-rollback', rollbackRenameError, {
                operationId,
                libraryId: input.libraryId,
              });
            }
          }
          try {
            this.recoverContentReplaceBatchOperation(openLibrary, row, manifest, operationPath);
          } catch (recoveryError) {
            openLibrary.connection.prepare(
              `UPDATE file_operations SET status = 'failed', error_code = 'CONTENT_REPLACE_APPLY_FAILED', updated_at = ? WHERE operation_id = ?`,
            ).run(new Date().toISOString(), operationId);
            this.diagnose('asset.content-replace-batch.rollback', recoveryError, {
              operationId,
              libraryId: input.libraryId,
            });
          }
        }
        throw serviceError(error, 'LIBRARY_NOT_WRITABLE');
      } finally {
        try {
          jobLease.release();
        } catch (releaseError) {
          this.diagnose('asset.content-replace-batch.lease-release', releaseError, {
            operationId,
            libraryId: input.libraryId,
          });
        }
      }
    } catch (error) {
      if (error instanceof SimulatedCrashError) {
        throw new LibraryServiceError('LIBRARY_NOT_WRITABLE', { cause: error });
      }
      const operationRow = openLibrary.connection.prepare(
        'SELECT status, error_code FROM file_operations WHERE operation_id = ?',
      ).get(operationId) as { status: string; error_code: string | null } | undefined;
      // A recovery conflict deliberately retains the journal so the external
      // destination change remains explainable and can be resolved explicitly.
      if (operationRow?.status !== 'applying' &&
          (operationRow?.status !== 'failed' || operationRow.error_code !== 'CONTENT_REPLACE_RECOVERY_CONFLICT')) {
        this.removeOperation(operationPath);
      }
      throw error;
    }

    this.removeOperation(operationPath);
    const stagingRoot = path.join(openLibrary.summary.libraryPath, '.serpent', 'content-staging');
    for (const item of input.items) {
      if (item.stagingToken === undefined) continue;
      rmSync(path.join(stagingRoot, `${item.stagingToken}.bin`), { force: true });
      rmSync(path.join(stagingRoot, `${item.stagingToken}.json`), { force: true });
    }
    if (anyItemHasNewFileName && this.historyReplayDepth === 0) {
      this.recordOperationHistoryGroup({
        libraryId: input.libraryId,
        source: 'desktop',
        sourceReference: null,
        commandId: 'asset.content.replace-batch',
        labelKey: 'history.asset.rename',
        labelArgs: { count: resultItems.length },
        affectedCount: resultItems.length,
        affectedEntities: resultItems.map((item) => item.assetId),
        steps: input.items.map((item) => {
          const target = targetByAssetId.get(item.assetId)!;
          return {
            commandId: 'asset.content.replace',
            affectedEntities: [item.assetId],
            forwardRecipe: {
              kind: 'asset-rename',
              version: 1,
              payload: {
                assetId: item.assetId,
                expectedFileName: target.currentFileName,
                newFileName: target.finalFileName,
              },
            },
            inverseRecipe: {
              kind: 'asset-rename',
              version: 1,
              payload: {
                assetId: item.assetId,
                expectedFileName: target.finalFileName,
                newFileName: target.currentFileName,
              },
            },
          };
        }),
      });
    }
    for (const item of resultItems) {
      this.invalidateTextAssetPreviewCache(input.libraryId, item.assetId);
    }
    this.enqueueThumbnailJobs(input.libraryId, {
      assetIds: resultItems.map((item) => item.assetId),
      priority: 300,
      repairFailed: true,
    });
    this.options.onAssetsChanged?.({
      type: 'asset.changed',
      libraryId: input.libraryId,
      changedCount: resultItems.length,
      missingCount: 0,
      source: 'content-replace',
      nativeDragPathsChanged: true,
    });
    return { operationId, items: resultItems };
  },

  /**
   * Read a bounded prefix of an available managed asset. The absolute source
   * path remains inside the Worker and only opaque revision/content metadata
   * crosses the automation boundary.
   */
    readManagedAssetContent(this: LibraryServiceHost, input: {
    libraryId: string;
    assetId: string;
    maxBytes?: number;
    offsetBytes?: number;
  }): {
    assetId: string;
    revisionId: string;
    byteSize: number;
    dataBase64: string;
    truncated: boolean;
    mimeType: string | null;
  } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const row = openLibrary.connection
      .prepare(
        `SELECT asset_id, location_kind, relative_file_path, current_revision_id,
                availability, deleted_at
           FROM assets WHERE asset_id = ?`,
      )
      .get(input.assetId) as {
        asset_id: string;
        location_kind: 'managed' | 'linked';
        relative_file_path: string;
        current_revision_id: string | null;
        availability: 'available' | 'missing';
        deleted_at: string | null;
      } | undefined;
    if (!row) throw new LibraryServiceError('ASSET_NOT_FOUND');
    if (row.deleted_at !== null || row.availability !== 'available' || !row.current_revision_id) {
      throw new LibraryServiceError('ASSET_NOT_FOUND', { reason: 'SOURCE_NOT_FOUND' });
    }
    const offsetBytes = input.offsetBytes ?? 0;
    if (!Number.isSafeInteger(offsetBytes) || offsetBytes < 0) {
      throw new LibraryServiceError('INVALID_ASSET_METADATA');
    }
    const limitBytes = input.maxBytes;
    if (limitBytes !== undefined && (!Number.isSafeInteger(limitBytes) || limitBytes <= 0)) {
      throw new LibraryServiceError('INVALID_ASSET_METADATA');
    }

    const absolutePath = this.resolveAssetPath(input.libraryId, input.assetId);
    const extension = path.extname(row.relative_file_path).toLowerCase();
    const mimeType = directImageMimeForExtension(extension)
      ?? videoMimeForExtension(extension)
      ?? audioMimeForExtension(extension)
      ?? textMimeForExtension(extension);
    let descriptor: number | undefined;
    try {
      descriptor = openSync(absolutePath, 'r');
      const stats = fstatSync(descriptor);
      const byteSize = Number(stats.size);
      if (!Number.isSafeInteger(byteSize)) {
        throw new LibraryServiceError('LIBRARY_NOT_WRITABLE');
      }
      const readStart = Math.min(offsetBytes, byteSize);
      const bytesToRead = limitBytes === undefined
        ? byteSize - readStart
        : Math.min(limitBytes, byteSize - readStart);
      const buffer = Buffer.allocUnsafe(bytesToRead);
      let filled = 0;
      while (filled < bytesToRead) {
        const count = readSync(descriptor, buffer, filled, bytesToRead - filled, readStart + filled);
        if (count === 0) break;
        filled += count;
      }
      const payload = filled === buffer.length ? buffer : buffer.subarray(0, filled);
      return {
        assetId: row.asset_id,
        revisionId: row.current_revision_id,
        byteSize,
        dataBase64: payload.toString('base64'),
        truncated: readStart + payload.length < byteSize,
        mimeType,
      };
    } catch (error) {
      if (error instanceof LibraryServiceError) throw error;
      throw new LibraryServiceError('ASSET_NOT_FOUND', { reason: 'SOURCE_NOT_FOUND', cause: error });
    } finally {
      if (descriptor !== undefined) closeSync(descriptor);
    }
  },

  /**
   * REQ-MENU-002 / REQ-LABEL-002: renaming an asset's display name IS renaming
   * its real file, so this goes through file-operation semantics. The normal
   * automation path still accepts a base name, while the desktop inline editor
   * may provide the complete file name and intentionally change the extension.
   * A changed extension invalidates the old derived media artifacts so the
   * asset is reclassified from its new name.
   *
   * Crash-safety convention follows trashAssets for single-scope file moves:
   * rename on disk first, then one DB transaction (path + FTS sync); on DB
   * failure the disk rename is rolled back best-effort. Content is untouched,
   * so — exactly like moveAssets/trashAssets — no revision row is recorded.
   */
    renameAssetFile(this: LibraryServiceHost, input: {
    libraryId: string;
    assetId: string;
    newBaseName?: string;
    newFileName?: string;
  }, batch?: RenameBatch): { asset: AssetSummary } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    this.assertAssetsNotExplicitlyIgnored(openLibrary, [input.assetId]);
    if (
      (input.newBaseName === undefined && input.newFileName === undefined) ||
      (input.newBaseName !== undefined && input.newFileName !== undefined)
    ) {
      throw new LibraryServiceError('INVALID_ASSET_FILE_NAME', {
        reason: 'NAME_NOT_SUPPORTED',
      });
    }
    let requestedName: string;
    try {
      requestedName = normalizeAssetFileBaseName(
        input.newFileName ?? input.newBaseName!,
      );
    } catch (error) {
      throw new LibraryServiceError('INVALID_ASSET_FILE_NAME', {
        reason: 'NAME_NOT_SUPPORTED',
        cause: error,
      });
    }

    const row = openLibrary.connection
      .prepare(
        `SELECT asset_id, location_kind, linked_folder_id, relative_file_path,
                current_revision_id, availability, deleted_at
           FROM assets
          WHERE asset_id = ?`,
      )
      .get(input.assetId) as {
        asset_id: string;
        location_kind: 'managed' | 'linked';
        linked_folder_id: string | null;
        relative_file_path: string;
        current_revision_id: string;
        availability: 'available' | 'missing';
        deleted_at: string | null;
      } | undefined;
    if (!row) throw new LibraryServiceError('ASSET_NOT_FOUND');
    // Trashed, missing, and otherwise unavailable assets are rejected with the
    // same typed shape moveAssets uses for non-available sources.
    if (row.deleted_at !== null || row.availability !== 'available') {
      throw new LibraryServiceError('ASSET_NOT_FOUND', { reason: 'SOURCE_NOT_FOUND' });
    }
    if (row.location_kind === 'linked') {
      const linkedFolder = openLibrary.connection
        .prepare('SELECT absolute_root_path, status FROM linked_folders WHERE folder_id = ?')
        .get(row.linked_folder_id) as {
          absolute_root_path: string;
          status: 'available' | 'offline';
        } | undefined;
      if (
        !linkedFolder ||
        linkedFolder.status !== 'available' ||
        this.linkedRootIsGone(linkedFolder.absolute_root_path)
      ) {
        throw new LibraryServiceError('ASSET_NOT_FOUND', { reason: 'SOURCE_NOT_FOUND' });
      }
    }

    const currentFileName = path.posix.basename(row.relative_file_path);
    const extension = path.posix.extname(currentFileName);
    const newFileName = input.newFileName === undefined
      ? `${requestedName}${extension}`
      : requestedName;
    // The filesystem limit applies to the whole component, not just the base.
    if (Buffer.byteLength(newFileName, 'utf8') > 255) {
      throw new LibraryServiceError('INVALID_ASSET_FILE_NAME', {
        reason: 'NAME_NOT_SUPPORTED',
        cause: new LibraryInputError(
          'INVALID_ASSET_FILE_NAME',
          'File name with its extension must not exceed 255 bytes.',
        ),
      });
    }
    const currentDirectory = path.posix.dirname(row.relative_file_path);
    const newRelativePath =
      currentDirectory === '.' ? newFileName : path.posix.join(currentDirectory, newFileName);

    const contentReplay = this.historyReplayDepth > 0 && input.newFileName !== undefined
      ? lookupContentReplaceHistoryReplay({
          libraryPath: openLibrary.summary.libraryPath,
          assetId: row.asset_id,
          currentRevisionId: row.current_revision_id,
          currentFileName,
          targetFileName: newFileName,
        })
      : undefined;

    if (contentReplay) {
      const sourcePath = row.location_kind === 'managed'
        ? this.folderPath(openLibrary, row.relative_file_path)
        : this.linkedAssetPath(openLibrary, row.linked_folder_id, row.relative_file_path);
      if (!realFileExists(sourcePath)) {
        throw new LibraryServiceError('ASSET_NOT_FOUND', { reason: 'SOURCE_NOT_FOUND' });
      }
      const newIdentity = portablePathIdentity(newRelativePath);
      const parentDirectoryPath = path.dirname(sourcePath);
      if (newFileName !== currentFileName) {
        const dbConflict = row.location_kind === 'managed'
          ? openLibrary.connection
              .prepare(
                `SELECT asset_id FROM assets
                  WHERE path_identity = ? AND location_kind = 'managed'
                    AND deleted_at IS NULL AND asset_id != ?`,
              )
              .get(newIdentity, row.asset_id)
          : openLibrary.connection
              .prepare(
                `SELECT asset_id FROM assets
                  WHERE linked_folder_id = ? AND path_identity = ? AND location_kind = 'linked'
                    AND deleted_at IS NULL AND asset_id != ?`,
              )
              .get(row.linked_folder_id, newIdentity, row.asset_id);
        if (dbConflict) throw new LibraryServiceError('ASSET_FILE_NAME_CONFLICT');

        const targetSegmentIdentity = portablePathSegmentIdentity(newFileName);
        let directoryEntries;
        try {
          directoryEntries = readdirSync(parentDirectoryPath, { withFileTypes: true });
        } catch (error) {
          throw new LibraryServiceError('LIBRARY_NOT_WRITABLE', { cause: error });
        }
        for (const entry of directoryEntries) {
          if (entry.name === currentFileName) continue;
          if (portablePathSegmentIdentity(entry.name) === targetSegmentIdentity) {
            throw new LibraryServiceError('ASSET_FILE_NAME_CONFLICT');
          }
        }
      }

      const destinationPath = path.join(parentDirectoryPath, newFileName);
      const tmpPath = path.join(parentDirectoryPath, `.serpent-content-replay-${randomUUID()}.tmp`);
      const caseOnlyRename = newFileName !== currentFileName
        && portablePathSegmentIdentity(newFileName) === portablePathSegmentIdentity(currentFileName);
      this.cancelReconciliationForClientMutation(input.libraryId);
      this.noteClientFilesystemMutation();
      try {
        copyFileSync(contentReplay.snapshotBinPath, tmpPath);
        const fd = openSync(tmpPath, 'r+');
        try {
          fsyncSync(fd);
        } finally {
          closeSync(fd);
        }
        if (newFileName === currentFileName) {
          renameSync(tmpPath, sourcePath);
        } else if (caseOnlyRename) {
          renameSync(tmpPath, sourcePath);
          this.renamePathWithWindowsRetry(sourcePath, destinationPath);
        } else {
          renameSync(tmpPath, destinationPath);
          rmSync(sourcePath, { force: true });
        }

        const fileStat = this.options.assetLstat
          ? this.options.assetLstat(destinationPath)
          : lstatSync(destinationPath, { bigint: true });
        const storedByteSize = Number(fileStat.size);
        if (!Number.isSafeInteger(storedByteSize)) {
          throw new LibraryServiceError('LIBRARY_NOT_WRITABLE');
        }
        const modifiedAt = new Date(Number(fileStat.mtimeMs)).toISOString();
        const now = new Date().toISOString();
        openLibrary.connection.transaction(() => {
          openLibrary.connection
            .prepare(
              `UPDATE revisions
                  SET byte_size = ?, modified_at = ?
                WHERE revision_id = ?`,
            )
            .run(storedByteSize, modifiedAt, contentReplay.targetRevisionId);
          const changed = openLibrary.connection
            .prepare(
              `UPDATE assets
                  SET relative_file_path = ?, path_identity = ?, current_revision_id = ?, updated_at = ?
                WHERE asset_id = ? AND deleted_at IS NULL`,
            )
            .run(newRelativePath, newIdentity, contentReplay.targetRevisionId, now, row.asset_id);
          if (changed.changes !== 1) {
            throw new LibraryServiceError('ASSET_NOT_FOUND', { reason: 'SOURCE_CHANGED' });
          }
          openLibrary.connection
            .prepare(
              `UPDATE revision_artifacts
                  SET invalidated_at = ?
                WHERE revision_id IN (?, ?) AND invalidated_at IS NULL`,
            )
            .run(now, row.current_revision_id, contentReplay.targetRevisionId);
          this.syncAssetSearchContent(openLibrary.connection, row.asset_id);
        })();
      } catch (error) {
        rmSync(tmpPath, { force: true });
        throw serviceError(error, 'LIBRARY_NOT_WRITABLE');
      }

      this.invalidateTextAssetPreviewCache(input.libraryId, row.asset_id);
      if (this.thumbnailEligible(input.libraryId, newRelativePath)) {
        this.enqueueThumbnailJobs(input.libraryId, {
          assetIds: [row.asset_id],
          priority: 300,
          repairFailed: true,
        });
      }
      const [asset] = this.managedMoveSummaries(openLibrary, [row.asset_id]);
      if (!asset) throw new LibraryServiceError('ASSET_NOT_FOUND');
      this.options.onAssetsChanged?.({
        type: 'asset.changed',
        libraryId: input.libraryId,
        changedCount: 1,
        missingCount: 0,
        source: 'content-replace',
        nativeDragPathsChanged: true,
      });
      return { asset };
    }

    // Identical target (same spelling, same case): success no-op, nothing on
    // disk or in the DB is touched.
    if (newFileName === currentFileName) {
      const [asset] = this.managedMoveSummaries(openLibrary, [row.asset_id]);
      if (!asset) throw new LibraryServiceError('ASSET_NOT_FOUND');
      return { asset };
    }

    const sourcePath = row.location_kind === 'managed'
      ? this.folderPath(openLibrary, row.relative_file_path)
      : this.linkedAssetPath(openLibrary, row.linked_folder_id, row.relative_file_path);
    if (!realFileExists(sourcePath)) {
      throw new LibraryServiceError('ASSET_NOT_FOUND', { reason: 'SOURCE_NOT_FOUND' });
    }

    // Conflicts are judged by portable (case-folded) identity so a case-only
    // match against a DIFFERENT file is still a conflict on case-insensitive
    // volumes; the source file's own directory entry is exempt, which is what
    // makes a pure case-change rename (a.png -> A.png) possible.
    const newIdentity = portablePathIdentity(newRelativePath);
    const dbConflict = row.location_kind === 'managed'
      ? openLibrary.connection
          .prepare(
            `SELECT asset_id FROM assets
              WHERE path_identity = ? AND location_kind = 'managed'
                AND deleted_at IS NULL AND asset_id != ?`,
          )
          .get(newIdentity, row.asset_id)
      : openLibrary.connection
          .prepare(
            `SELECT asset_id FROM assets
              WHERE linked_folder_id = ? AND path_identity = ? AND location_kind = 'linked'
                AND deleted_at IS NULL AND asset_id != ?`,
          )
          .get(row.linked_folder_id, newIdentity, row.asset_id);
    if (dbConflict) throw new LibraryServiceError('ASSET_FILE_NAME_CONFLICT');

    const parentDirectoryPath = path.dirname(sourcePath);
    const targetSegmentIdentity = portablePathSegmentIdentity(newFileName);
    const destinationPath = path.join(parentDirectoryPath, newFileName);
    try {
      const directory = batch?.directory ?? new ImportDestinationDirectoryCache();
      if (directory.matches(parentDirectoryPath, targetSegmentIdentity).some(entry => entry.name !== currentFileName)) {
        throw new LibraryServiceError('ASSET_FILE_NAME_CONFLICT');
      }
      if (batch) assertBatchRenameDestination(sourcePath, destinationPath);
    } catch (error) {
      if (error instanceof LibraryServiceError) throw error;
      throw new LibraryServiceError('LIBRARY_NOT_WRITABLE', { cause: error });
    }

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
            `UPDATE assets
                SET relative_file_path = ?, path_identity = ?, updated_at = ?
              WHERE asset_id = ? AND deleted_at IS NULL`,
          )
          .run(newRelativePath, newIdentity, now, row.asset_id);
        if (changed.changes !== 1) {
          throw new LibraryServiceError('ASSET_NOT_FOUND', { reason: 'SOURCE_CHANGED' });
        }
        if (batch) batch.search.updatePathOnly(row.asset_id, newRelativePath);
        else this.syncAssetSearchContent(openLibrary.connection, row.asset_id);
        if (path.extname(currentFileName).toLowerCase() !== path.extname(newFileName).toLowerCase()) {
          openLibrary.connection
            .prepare(
              `UPDATE revision_artifacts
                  SET invalidated_at = ?
                WHERE revision_id = ? AND invalidated_at IS NULL`,
            )
            .run(now, row.current_revision_id);
        }
      })();
    } catch (error) {
      if (renamed) {
        try {
          this.renamePathWithWindowsRetry(destinationPath, sourcePath);
        } catch (rollbackError) {
          // The DB transaction did not commit; if the filesystem rollback also
          // failed the asset reconciles to 'missing' on the next refresh and
          // can be relinked. Never mask the primary failure.
          this.diagnose('asset.rename-file.rollback', rollbackError, {
            libraryId: input.libraryId,
            assetId: row.asset_id,
          });
        }
      }
      if (isMissingPathError(error)) {
        throw new LibraryServiceError('ASSET_NOT_FOUND', { reason: 'SOURCE_NOT_FOUND', cause: error });
      }
      const errno = this.errnoCodeForLog(error);
      this.diagnose('asset.rename-file.failed', error, {
        libraryId: input.libraryId,
        assetId: row.asset_id,
        ...(errno ? { errno } : {}),
      });
      throw serviceError(error, 'LIBRARY_NOT_WRITABLE');
    }

    if (batch) {
      batch.directory.recordRename(parentDirectoryPath, currentFileName, newFileName);
      batch.changed += 1;
    } else {
      this.emitClientAssetsChanged(input.libraryId, 1, true);
    }
    const [asset] = this.managedMoveSummaries(openLibrary, [row.asset_id]);
    if (!asset) throw new LibraryServiceError('ASSET_NOT_FOUND');
    return { asset };
  },

  /** Worker entry point: drain active media decoders before renaming a file. */
    async renameAssetFileAsync(this: LibraryServiceHost, 
    input: Parameters<LibraryServiceHost['renameAssetFile']>[0],
  ): Promise<ReturnType<LibraryServiceHost['renameAssetFile']>> {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    await this.drainActiveMediaJobsForAssets(openLibrary, [input.assetId]);
    return this.renameAssetFile(input);
  },

  /** Worker-only precondition value for the reversible file-name recipe. */
    getAssetFileBaseName(this: LibraryServiceHost, input: { libraryId: string; assetId: string }): string {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const row = openLibrary.connection.prepare(
      'SELECT relative_file_path FROM assets WHERE asset_id = ?',
    ).get(input.assetId) as { relative_file_path: string } | undefined;
    if (!row) throw new LibraryServiceError('ASSET_NOT_FOUND');
    const fileName = path.posix.basename(row.relative_file_path);
    const extension = path.posix.extname(fileName);
    return extension.length === 0 ? fileName : fileName.slice(0, -extension.length);
  },

  /** Worker-only precondition value for complete-file-name rename history. */
    getAssetFileName(this: LibraryServiceHost, input: { libraryId: string; assetId: string }): string {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const row = openLibrary.connection.prepare(
      'SELECT relative_file_path FROM assets WHERE asset_id = ?',
    ).get(input.assetId) as { relative_file_path: string } | undefined;
    if (!row) throw new LibraryServiceError('ASSET_NOT_FOUND');
    return path.posix.basename(row.relative_file_path);
  },

  /**
   * Batch convenience over the crash-safe single-file rename primitive.
   * Every successful item has the same disk-first / DB-rollback protection as
   * `renameAssetFile`; failures that are local to one item are returned for
   * the script to inspect, while an infrastructure failure stops the batch so
   * it cannot be mistaken for a normal name conflict.
   */
    renameAssetFiles(this: LibraryServiceHost, input: {
    libraryId: string;
    items: Array<{ assetId: string; newBaseName: string }>;
  }): {
    renamedCount: number;
    skipped: Array<{
      assetId: string;
      reason: 'asset_not_found' | 'asset_unavailable' | 'name_conflict' | 'invalid_name';
    }>;
    assets: AssetSummary[];
  } {
    if (input.items.length === 0 || new Set(input.items.map((item) => item.assetId)).size !== input.items.length) {
      throw new LibraryServiceError('INVALID_SELECTION');
    }
    const assets: AssetSummary[] = [];
    const skipped: Array<{
      assetId: string;
      reason: 'asset_not_found' | 'asset_unavailable' | 'name_conflict' | 'invalid_name';
    }> = [];
    const { connection } = this.requireOpenLibrary(input.libraryId);
    const batch: RenameBatch = {
      directory: new ImportDestinationDirectoryCache(),
      search: createSearchIndexPathUpdater(connection, id => this.syncAssetSearchContent(connection, id)),
      changed: 0,
    };
    const progress = new FileBatchProgress(input.libraryId, 'rename', input.items.length, e => this.emitProgress(e));
    let success = false;
    try {
      for (const item of input.items) {
        try {
          assets.push(this.renameAssetFile({
            libraryId: input.libraryId,
            assetId: item.assetId,
            newBaseName: item.newBaseName,
          }, batch).asset);
        } catch (error) {
          if (!(error instanceof LibraryServiceError)) throw error;
          if (error.code === 'ASSET_FILE_NAME_CONFLICT') {
            skipped.push({ assetId: item.assetId, reason: 'name_conflict' });
            continue;
          }
          if (error.code === 'INVALID_ASSET_FILE_NAME') {
            skipped.push({ assetId: item.assetId, reason: 'invalid_name' });
            continue;
          }
          if (error.code === 'ASSET_NOT_FOUND') {
            skipped.push({
              assetId: item.assetId,
              reason: error.reason === 'SOURCE_NOT_FOUND' ? 'asset_unavailable' : 'asset_not_found',
            });
            continue;
          }
          throw error;
        } finally {
          progress.advance();
        }
      }
      success = true;
    } finally {
      progress.finish(success);
      this.emitClientAssetsChanged(input.libraryId, batch.changed, true);
    }
    return { renamedCount: assets.length, skipped, assets };
  },

  expandAssetIdsToSequenceMembers(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    assetIds: readonly string[],
  ): string[] {
    const uniqueIds = [...new Set(assetIds)];
    if (uniqueIds.length === 0) return [];
    const sequenceRows = sqliteAllInChunks<string, { sequence_id: string }>({
      connection: openLibrary.connection,
      values: uniqueIds,
      buildSql: (placeholders) =>
        `SELECT DISTINCT sequence_id
           FROM asset_sequence_frames
          WHERE asset_id IN (${placeholders})`,
    });
    if (sequenceRows.length === 0) return uniqueIds;
    const memberRows = sqliteAllInChunks<string, { asset_id: string }>({
      connection: openLibrary.connection,
      values: sequenceRows.map((row) => row.sequence_id),
      buildSql: (placeholders) =>
        `SELECT DISTINCT asset_id
           FROM asset_sequence_frames
          WHERE sequence_id IN (${placeholders})`,
    });
    return [...new Set([...uniqueIds, ...memberRows.map((row) => row.asset_id)])];
  },

  /**
   * Visible unit count for toasts/badges: one sequence group counts as 1,
   * regardless of how many member frames were expanded for the mutation.
   */
    countLogicalAssetUnits(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    assetIds: readonly string[],
  ): number {
    const uniqueIds = [...new Set(assetIds)];
    if (uniqueIds.length === 0) return 0;
    const memberships = sqliteAllInChunks<
      string,
      { asset_id: string; sequence_id: string }
    >({
      connection: openLibrary.connection,
      values: uniqueIds,
      buildSql: (placeholders) =>
        `SELECT asset_id, sequence_id
           FROM asset_sequence_frames
          WHERE asset_id IN (${placeholders})`,
    });
    const inSequence = new Set(memberships.map((row) => row.asset_id));
    const sequences = new Set(memberships.map((row) => row.sequence_id));
    const standalone = uniqueIds.filter((id) => !inSequence.has(id)).length;
    return sequences.size + standalone;
  },
};
