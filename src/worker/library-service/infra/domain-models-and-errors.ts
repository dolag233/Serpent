import BetterSqlite3 from 'better-sqlite3';
import { type BigIntStats, type Stats, watch } from 'node:fs';
import { type opendir as opendirAsync, rm as rmAsync } from 'node:fs/promises';
import { classifyUnknownFailure, type PublicErrorCode, type PublicErrorReason, publicReasonFromError } from '../../../shared/protocol/errors';
import { LibraryInputError } from '../../library-rules';
import type { ImageDimensions } from '../../image-dimensions';
import type { MediaNativeMemoryEstimate } from '../../media-memory-budget';
import type { MEDIA_JOB_KINDS } from './media-and-url-utils';
import type { AssetChangeEvent, AssetImportedEvent, AssetImportedSource, DeleteProgressEvent, FileBatchProgressEvent, ExportProgressEvent, ImportProgressEvent, ImportSpaceShortagePlan, InternalLibrarySummary, LibraryChangedEvent } from '../../../shared/protocol/responses';
import type { LibraryChangeSubscription, LibraryJobLease } from '../../library-write-coordinator';
import type { GitIgnoreMatcher } from '../../gitignore';
import type { CatalogOrderCache } from '../../catalog-order-cache';
import type { AssetSummary, BrowseLayoutEntry, TagSummary } from '../../../shared/asset-types';
import type { LibraryNavigationSummary } from '../../../shared/library-navigation';
import type { NetworkMetadataCacheEvent, NetworkMetadataCacheManifest, NetworkMetadataSourceFingerprint, NetworkReadThroughConnection } from '../../network-metadata-cache';
import type { LibraryReconciliationTask } from '../../reconciliation-owner';
import type { SkippedImportSource } from '../../import-source-failure';
import type { LibraryService } from '../../library-service';
import type { HistoryDirection, HistoryEntryState, HistoryPolicy, HistoryRecipe, HistorySource, HistoryStatus } from '../../operation-history';
import type { LibraryStorageKind } from '../../network-storage';
import type { DnsLookup, PinnedHttpTransport } from '../../secure-http-download';
import type { RawImageMetadataParser } from '../../raw-image-metadata';
import type { OnlineMediaDownloadVideoRequest, OnlineMediaDownloadVideoResponse, OnlineMediaResolveRequest, OnlineMediaResolveResponse, OnlineMediaThumbnailRequest, OnlineMediaThumbnailResponse } from '../../../shared/online-asset-protocol';

/** Worker-internal admission handle; invalidated when its queue finishes. */
export type MediaQueueWakeRef = { current?: (maxJobs: number) => boolean };

export interface RawMetadataBackfillAdmissionState {
  token: string;
  cursorAssetId: string | null;
  exhausted: boolean;
  /** Durable write time, exposed for diagnostics/tests without affecting admission. */
  updatedAt?: string;
}

export type VisibleImageDimensions = ImageDimensions & {
  assetId: string;
  revisionId: string;
  previewKind: 'source' | null;
  previewRevisionId: string | null;
};

// sharp is an optional N-API dependency (no rebuild needed for Electron).
// The Worker loads it lazily so it can still start if sharp is missing.
export interface SharpModule {
  (input: string | Buffer, options?: {
    animated?: boolean;
    page?: number;
    pages?: number;
    failOn?: 'warning' | 'error' | 'none';
    sequentialRead?: boolean;
    limitInputPixels?: number | false;
  }): SharpInstance;
  cache?(options: boolean | { files?: number; memory?: number; items?: number }): unknown;
  concurrency?(threads?: number): number;
}

export interface SharpInstance {
  metadata(): Promise<{
    width?: number;
    height?: number;
    format?: string;
    orientation?: number;
    channels?: number;
    hasAlpha?: boolean;
    pages?: number;
    pageHeight?: number;
    delay?: number[];
    loop?: number;
    space?: string;
    hasProfile?: boolean;
    icc?: Buffer;
  }>;
  rotate(): SharpInstance;
  toColourspace(colourspace: 'srgb'): SharpInstance;
  resize(options: {
    width?: number;
    height?: number;
    fit?: 'inside' | 'cover' | 'fill' | 'outside';
    withoutEnlargement?: boolean;
  }): SharpInstance;
  composite(inputs: ReadonlyArray<{
    input: Buffer | string;
    left?: number;
    top?: number;
  }>): SharpInstance;
  jpeg(options?: { quality?: number }): SharpInstance;
  /** Replace transparent pixels with a solid background (audio waveform covers). */
  flatten?(options: {
    background: { r: number; g: number; b: number };
  }): SharpInstance;
  png?(options?: { quality?: number }): SharpInstance;
  raw?(): SharpInstance;
  toBuffer?(options?: { resolveWithObject?: false }): Promise<Buffer>;
  toBuffer?(options?: { resolveWithObject: true }): Promise<{
    data: Uint8Array;
    info: { channels: number };
  }>;
  webp(options: { quality?: number }): SharpInstance;
  toFile(output: string): Promise<unknown>;
  /** Drop native libvips handles immediately; GC is too late on Windows. */
  destroy?(): void;
}

export interface PaletteSharpInstance {
  rotate(): PaletteSharpInstance;
  toColourspace(colourspace: 'srgb'): PaletteSharpInstance;
  resize(options: {
    width?: number;
    height?: number;
    fit?: 'inside' | 'cover' | 'fill' | 'outside';
    withoutEnlargement?: boolean;
  }): PaletteSharpInstance;
  ensureAlpha(): PaletteSharpInstance;
  raw(): PaletteSharpInstance;
  toBuffer(options: { resolveWithObject: true }): Promise<{
    data: Uint8Array;
    info: { channels: number };
  }>;
}

export interface PaletteSharpModule {
  (input: string): PaletteSharpInstance;
}

export type MediaNativeMemoryEstimateInput = Omit<MediaNativeMemoryEstimate, 'decoder'>;

export type VideoProxyProfile = {
  codec: 'h264';
  encoder: string;
  extension: 'mp4' | 'webm';
  mimeType: 'video/mp4' | 'video/webm';
  args: string[];
};

export type MediaJobKind = (typeof MEDIA_JOB_KINDS)[number];

export type SecondaryMediaJobKind = Exclude<MediaJobKind, 'generate_thumbnail' | 'generate_video_poster'>;

export type MediaJobStatus = 'queued' | 'running' | 'paused' | 'succeeded' | 'failed' | 'cancelled';

export type OiioArtifactErrorCode =
  | 'OIIO_REQUIRED'
  | 'OIIO_COLOR_TRANSFORM_FAILED'
  | 'OIIO_GENERATION_FAILED';

export type ExrPlaneDescriptor = {
  index: number;
  label: string;
};

export interface RunResult {
  changes: number;
}

export interface Statement {
  all(...parameters: unknown[]): unknown[];
  get(...parameters: unknown[]): unknown;
  run(...parameters: unknown[]): RunResult;
}

export interface DatabaseConnection {
  backup(filename: string, options?: {
    progress?: (progress: { remainingPages: number; totalPages: number }) => number | void;
  }): Promise<{ remainingPages: number; totalPages: number }>;
  close(): void;
  exec(sql: string): void;
  function?(name: string, options: { deterministic: boolean }, callback: (value: string) => string): void;
  pragma(source: string, options?: { simple?: boolean }): unknown;
  prepare(sql: string): Statement;
  transaction<T>(operation: () => T): DatabaseTransaction<T>;
  unsafeMode?(enabled: boolean): unknown;
}

export interface DatabaseTransaction<T> {
  (): T;
  immediate(): T;
}

export interface DatabaseConstructor {
  new (filename: string, options?: {
    readonly?: boolean;
    fileMustExist?: boolean;
    /** better-sqlite3 statement trace; used only by the test trace seam. */
    verbose?: (sql: string) => void;
  }): DatabaseConnection;
}

export const Database = BetterSqlite3 as DatabaseConstructor;

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

export const REQUIRED_DIRECTORIES = ['Assets'] as const;

export const REGENERABLE_DIRECTORIES = ['previews', 'revisions', 'trash', 'artifacts'] as const;

export const DATABASE_BACKUP_DIRECTORY = 'backups';

export const DATABASE_BACKUP_INTERVAL_MS = 24 * 60 * 60 * 1_000;

export const FINALIZED_IMPORT_RETENTION_MS = 10 * 60_000;

// Keep individual recipes bounded so a DB-only mutation cannot turn the
// library database into an unbounded snapshot store. Large-content/history
// operations remain a separate phase with explicit byte retention policy.
export const OPERATION_HISTORY_MAX_RECIPE_BYTES = 4 * 1024 * 1024;

export const OPERATION_HISTORY_MAX_AUDIT_ENTRIES = 2_000;

export const OPERATION_HISTORY_STALE_RETENTION_MS = 180 * 24 * 60 * 60 * 1000;

export interface LibraryRow {
  library_id: string;
  display_name: string;
}

export interface MigrationRow {
  checksum: string;
  version: number;
}

export interface OpenLibrary {
  connection: DatabaseConnection;
  /** The remote writable truth source; `connection` may be a NAS read-through adapter. */
  writeConnection: DatabaseConnection;
  summary: InternalLibrarySummary;
  changeSubscription: LibraryChangeSubscription;
  /** Whether this handle was opened for inspection without write access. */
  readOnly: boolean;
  /** Managed path identities whose on-disk file must not be auto-reconciled after relink recovery preserved them. */
  preservedRelinkPathIdentities: Set<string>;
  linkedCopyRetry?: ReturnType<typeof setTimeout>;
  /** Last .serpentignore contents materialized into gitignore_ignored_paths. */
  gitignoreText: string;
  /** Parsed rules used while discovering files that are not in SQLite yet. */
  gitignoreMatcher: GitIgnoreMatcher;
  /** Whether the current ignore text has been materialized at least once. */
  gitignoreMaterialized: boolean;
  /**
   * Serpent-4bdd26: memo for the recursive per-collection asset counts keyed
   * by the narrow browse change sequence. The recursive CTE costs ~25-100ms
   * on a 20k library and the sidebar re-requests it after every mutation;
   * artifact/job progress is not a membership change and must not evict it.
   */
  collectionCountCache?: { browseChangeSequence: number; counts: Map<string, number> };
  /**
   * Serpent-4bdd26: memo for recursive per-folder asset counts keyed by
   * browse sequence + showIgnored. The sidebar re-requests it after every
   * mutation; the direct-count GROUP BY dominates the ~20ms otherwise.
   */
  folderCountCache?: { key: string; counts: Map<string, number> };
  /**
   * Ordered visible asset ids learned by the compact layout query. The
   * renderer already paid for this full-scope order to build the scrollbar;
   * reusing it turns a later deep page request into bounded primary-key reads
   * instead of another cold ORDER BY/OFFSET walk over the whole library. The
   * narrow browse sequence keeps thumbnail/job progress from discarding it.
   */
  browseIndexCache?: { browseChangeSequence: number; assetIds: string[] };
  catalogOrderCache?: CatalogOrderCache;
  lastResolvedOrderedIds?: { sequence: number; assetIds: readonly string[] };
  layoutIndexCache?: {
    key: string;
    changeSequence: number;
    browseChangeSequence: number;
    total: number;
    layout: BrowseLayoutEntry[];
  };
  lastVerifiedBackup?: {
    changeSequence: number;
    browseChangeSequence: number;
    dataVersion: number;
    totalChanges: number;
    dbSize: number;
    dbMtimeMs: number;
    walSize: number;
    walMtimeMs: number;
    backupSize: number;
    backupMtimeMs: number;
  };
  tagListCache?: { browseChangeSequence: number; tags: TagSummary[] };
  auxTableRowPresenceCache?: {
    browseChangeSequence: number;
    explicitIgnored: boolean;
    gitignoreIgnored: boolean;
    linkedIgnored: boolean;
    sequenceFrames: boolean;
  };
  /**
   * Coherent sidebar/count read model keyed by browse sequence and visibility.
   * The returned summary still carries the broad sequence for cross-process
   * fencing; artifact/job progress may therefore change that number without
   * forcing the expensive navigation queries to run again.
   */
  navigationSummaryCache?: { key: string; value: LibraryNavigationSummary };
  /**
   * Custom folder covers for the current browse + library change sequence.
   * Scoped folder-card reads reuse this map; a sequence change drops it.
   */
  folderCoverIndexCache?: {
    key: string;
    index: Map<string, {
      token: string;
      assetId?: string;
      artifactId?: string;
      revisionId?: string;
    }>;
  };
  /**
   * Remote-library metadata snapshot. The snapshot is disposable and
   * read-only; every write and ambiguous SQL statement remains on
   * `writeConnection` through the read-through adapter.
   */
  networkMetadataCache?: {
    cacheKey: string;
    databasePath: string;
    schemaVersion: number;
    readThrough: NetworkReadThroughConnection;
    writeThrough: NetworkReadThroughConnection;
    manifest?: NetworkMetadataCacheManifest;
    /** Fingerprint observed by this open generation; manifest mtime is advisory across opens. */
    observedSourceFingerprint?: NetworkMetadataSourceFingerprint;
    /** Narrow catalog cursor; volatile jobs/artifacts do not invalidate this snapshot. */
    observedSourceChangeSequence?: number;
    refreshInFlight?: Promise<void>;
  };
}

export interface NetworkMetadataSourceState {
  schemaVersion: number;
  sourceChangeSequence: number;
  sourceFingerprint: NetworkMetadataSourceFingerprint;
}

export interface NetworkMetadataSnapshotProgress {
  remainingPages: number;
  totalPages: number;
}

export const NETWORK_METADATA_SNAPSHOT_TABLES = [
  // These tables define catalog membership, ordering, folder/collection
  // navigation and the metadata shown in the browse surface. Everything not
  // explicitly listed remains on the remote primary, including future tables.
  'assets',
  'revisions',
  'managed_folders',
  'linked_folders',
  'linked_folder_rules',
  'linked_ignored_assets',
  'asset_sequence_frames',
  'asset_metadata',
  'asset_color_space_overrides',
  'tags',
  'human_asset_tags',
  'ai_asset_tags',
  'collections',
  'collection_assets',
  'smart_collections',
  'ai_content',
  'trashed_managed_folders',
  'explicit_ignored_paths',
  'gitignore_ignored_paths',
] as const;

export type DiscoveredSourceEntry = {
  assetId?: string;
  /** SHA-1 prepared during async reconciliation, before the SQLite batch. */
  contentFingerprint?: string;
  /** Stable source identity used to detect an in-root external rename. */
  sourceDevice?: string;
  sourceInode?: string;
  relativePath: string;
  byteSize: number;
  modifiedAt: string;
  originalFilename: string;
};

export interface RefreshManagedAssetsDiscovery {
  linkedEntriesByFolder: Map<string, DiscoveredSourceEntry[]>;
  managedEntries: DiscoveredSourceEntry[];
  scopedLinkedFolderIds?: ReadonlySet<string>;
  existingLinkedAssetIdsByFolder?: Map<string, Map<string, string>>;
  existingManagedAssetIdsByIdentity?: Map<string, string>;
  movedLinkedAssetsReconciled?: boolean;
}

export type OpenReconciliationTask = LibraryReconciliationTask<OpenLibrary>;

export interface ArtifactPathCacheEntry {
  absolutePath: string;
  kind: string;
  changeSequence: number;
}

export interface ArtifactDescriptor {
  artifactId: string;
  filePath: string;
  mimeType: string;
  generatorVersion: string;
  artifactRole: string | null;
  generatorId: string | null;
  settingsHash: string | null;
  artifactKey: string | null;
  status: string;
  errorCode: string | null;
  width: number | null;
  height: number | null;
  generatedAt: string | null;
}

export interface ManagedFolderRow {
  folder_id: string;
  name: string;
  parent_folder_id: string | null;
  relative_path: string;
  path_identity: string;
  /** Serpent-db1835: sidebar folder sort by creation time. */
  created_at?: string;
  appearance_glyph_kind?: string | null;
  appearance_glyph_value?: string | null;
  appearance_color_id?: string | null;
}

export interface AssetSummaryRow {
  asset_id: string;
  availability: 'available' | 'missing';
  byte_size: number;
  current_revision_id: string;
  managed_folder_id: string | null;
  linked_folder_id: string | null;
  location_kind: 'managed' | 'linked';
  modified_at: string;
  relative_file_path: string;
  rating: number;
  favorite: number;
  sprite_sheet?: string | null;
}

export interface BatchRelinkAssetRow {
  asset_id: string;
  location_kind: 'managed' | 'linked';
  linked_folder_id: string | null;
  managed_folder_id: string | null;
  relative_file_path: string;
  current_revision_id: string | null;
  content_fingerprint: string | null;
}

export interface BatchRelinkMatch {
  matchedPath: string;
  resolvedRelativePath: string;
}

export interface ImportSourceEntry {
  clipboardMoveSource?: string;
  byteSize: number;
  destinationRelativePath: string;
  /** Metadata projected from an Eagle item; absent for ordinary imports. */
  eagleMetadata?: EagleImportedMetadata;
  /** Thumbnail already copied during bulk staging so resolve can skip a second walk. */
  copiedThumbnail?: EagleCopiedThumbnail;
  /** Hash of the staged bytes, calculated once during preparation. */
  sha256?: string;
  /** SHA-1 content identity used to disambiguate missing-file recovery. */
  contentFingerprint?: string;
  /** Image header dimensions probed in memory during staging copy (null = probed & unknown). */
  probedDimensions?: { width: number; height: number } | null;
  /** Optional metadata intent committed atomically with this imported asset. */
  sourcePageUrl?: string;
  sourceSnapshot: SourceSnapshot;
  sourcePath: string;
}

export interface SourceSnapshot {
  ctimeNs: bigint;
  dev: bigint;
  ino: bigint;
  mtimeNs: bigint;
  size: bigint;
}

export interface EagleCopiedThumbnail {
  artifactAbsPath: string;
  artifactId: string;
  artifactKind: 'thumbnail' | 'video_poster';
  artifactRelPath: string;
  byteSize: number;
  generatorVersion: string;
  height: number | null;
  mimeType: string;
  width: number | null;
}

export interface EagleImportedMetadata {
  collectionIds: string[];
  description: string | null;
  rating: number;
  sourceModifiedAtMs: number;
  sourcePageUrl: string | null;
  sourceRootPath: string;
  tagIds: string[];
  thumbnailPath: string | null;
  thumbnailGeneratorVersion?: string;
  width?: number;
  height?: number;
}

export interface ManagedRelinkPlacementIdentity {
  ctimeNs: string;
  dev: string;
  ino: string;
  mtimeNs: string;
  sha256: string;
  size: string;
}

export interface ManagedRelinkPlacementManifestV3 {
  destinationRelativePath: string;
  kind: 'managed-relink-placement';
  phase: 'staged';
  stagedIdentity: ManagedRelinkPlacementIdentity;
  version: 3;
}

export interface ManagedRelinkPlacedMarkerV1 {
  kind: 'managed-relink-placement-complete';
  placedIdentity: ManagedRelinkPlacementIdentity;
  version: 1;
}

export interface PendingImport {
  moveSourceFiles?: boolean;
  directories: string[];
  entries: ImportSourceEntry[];
  createImageSequence?: boolean;
  /** Eagle imports deliberately avoid the O(existing-assets × same-size) scan. */
  skipLibraryDuplicateScan?: boolean;
  expiryHandle?: unknown;
  imageSequenceFps?: number;
  libraryId: string;
  operationPath: string;
  dedupeSameNameByContent?: boolean;
  suppressAssetChangeEvents?: boolean;
  /** External bulk conversion skips full-file hashing (Serpent-7tjg). */
  skipContentHash?: boolean;
  /**
   * Identity → on-disk destination for bulk conversion. Avoids readdir of
   * Assets for every file (O(n²) on a 20k Eagle library).
   */
  destinationIndex?: Map<string, ExistingDestination>;
  /**
   * SHA-256 of existing same-size library files hashed during prepare.
   * Resolve reuses this so a no-conflict import does not re-read the library.
   */
  contentHashCache?: Map<string, string>;
  preparedChangeSequence?: number;
  hasZeroConflicts?: boolean;
  unstagedEntries?: ImportSourceEntry[];
  skippedSources?: SkippedImportSource[];
  skipRemainingSourceFailures?: boolean;
  awaitingSourceFailureDecision?: boolean;
  stagePath?: string;
  importSource?: AssetImportedSource;
  targetFolderId?: string;
  suppressImportedEvent?: boolean;
  prepareInput?: Parameters<LibraryService['prepareImport']>[0];
  preparingManifest?: OperationManifest;
}

export type ImportSpaceInput = {
  libraryId: string;
  targetFolderId?: string;
  sourceKind: 'files' | 'folder';
  sourcePaths: string[];
  moveSourceFiles?: boolean;
  expandImageSequences?: boolean;
  imageSequenceFps?: number;
  createImageSequence?: boolean;
  sourcePageUrl?: string;
  importSource?: AssetImportedSource;
  suppressImportedEvent?: boolean;
  sourceEntries?: ImportSourceEntry[];
  sourceDirectories?: string[];
  sourceSkipped?: SkippedImportSource[];
  automationPlan?: {
    planHash: string;
    expectedChangeSequence: number;
    sourceStates: Array<{ sourcePath: string; stateToken: string }>;
  };
};

export interface PendingImportSpace {
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly entries: ImportSourceEntry[];
  readonly directories: string[];
  readonly skipped: SkippedImportSource[];
  readonly input: ImportSpaceInput;
  readonly plan: ImportSpaceShortagePlan;
}

export interface ImportUndoAssetSnapshot {
  readonly assetId: string;
  readonly currentRevisionId: string;
  readonly relativePath: string;
  readonly updatedAt: string;
  readonly size: string;
  readonly mtimeNs: string;
}

export interface ImportUndoFolderSnapshot {
  readonly folderId: string;
  readonly relativePath: string;
}

export interface ImportUndoRecord {
  readonly libraryId: string;
  readonly assetSnapshots: ImportUndoAssetSnapshot[];
  readonly folders: ImportUndoFolderSnapshot[];
  readonly directories: string[];
  readonly expiresAt: number;
  readonly logicalAssetCount: number;
  readonly diskRemovedAssetIds: Set<string>;
  readonly deletedAssetIds: Set<string>;
  readonly removedFolderIds: Set<string>;
  assetsDeleted: boolean;
}

export interface ExistingAssetRow {
  asset_id: string;
  current_revision_id: string;
}

export interface ExistingDestination {
  actualRelativePath: string;
  size: number;
  fileVersion?: {
    ctimeMs: number;
    dev: number;
    ino: number;
    mtimeMs: number;
  };
}

export interface PortablePathRow {
  id: string;
  relative_path: string;
}

export interface ImportAction {
  destinationRelativePath: string;
  entry: ImportSourceEntry;
  existingAsset?: ExistingAssetRow;
  expectedDestination: ExistingDestination | undefined;
  isReplacement: boolean;
}

export interface OperationManifest {
  directories: Array<{ existed: boolean; relativePath: string }>;
  files: Array<{
    backupName: string;
    destinationRelativePath: string;
    hadDestination: boolean;
    stageName: string;
  }>;
  phase?: 'prepared' | 'staging';
  version: 1;
}

export interface LinkedTrashOperationManifest {
  assetIds: string[];
  inFlightAssetId: string | null;
  kind: 'linked-trash';
  trashedAssetIds: string[];
  version: 2;
}

export interface RestoreOperationManifest {
  files: Array<{
    assetId: string;
    backupDestinationRelativePath: string | null;
    backupName: string;
    conflictingAssetId: string | null;
    destinationRelativePath: string;
    hadDestination: boolean;
    trashFilename: string;
  }>;
  kind: 'restore';
  version: 3;
}

export interface ManagedMoveConflict {
  assetId: string | null;
  backupName: string;
  kind: 'managed' | 'untracked';
  managedFolderId: string | null;
  operationId: string;
  relativePath: string;
  /** False when the DB row remains but its source file disappeared. */
  sourceExists?: boolean;
  trashFilename: string | null;
}

export interface ManagedMoveOperationManifest {
  files: Array<{
    assetId: string;
    destinationConflict: ManagedMoveConflict | null;
    destinationFolderId: string | null;
    destinationRelativePath: string;
    restoreConflict: ManagedMoveConflict | null;
    sourceFolderId: string | null;
    sourceRelativePath: string;
  }>;
  kind: 'managed-move' | 'managed-move-undo';
  originalOperationId: string | null;
  version: 4;
}

/** Durable journal for managed-folder duplicate (Option/Alt drag copy). */
export interface ManagedCopyOperationManifest {
  files: Array<{
    destinationConflict: ManagedMoveConflict | null;
    destinationFolderId: string | null;
    destinationRelativePath: string;
    newAssetId: string;
    sourceAssetId: string;
    sourceRelativePath: string;
  }>;
  kind: 'managed-copy' | 'managed-copy-undo';
  originalOperationId: string | null;
  version: 5;
}

export interface ContentReplaceBatchOperationManifest {
  files: Array<{
    assetId: string;
    backupName: string;
    destinationRelativePath: string;
    renamedFileName?: string;
    newRevisionId: string;
    originalModifiedAt: string;
    originalSha256: string;
    previousRevisionId: string;
    sha256: string;
    stageName: string;
  }>;
  kind: 'content-replace-batch';
  version: 6;
}

/**
 * Durable journal for managed-folder trash. The folder tree is first moved to
 * the operation directory, then its DB rows are removed. This keeps a failed
 * SQLite commit or a Worker restart recoverable instead of leaving a missing
 * directory with live index rows.
 */
export interface ManagedFolderTrashOperationManifest {
  assetIds: string[];
  assetOperationId: string | null;
  folder: {
    folderId: string;
    name: string;
    parentFolderId: string | null;
    pathIdentity: string;
    relativePath: string;
  };
  descendants: Array<{
    folderId: string;
    name: string;
    parentFolderId: string | null;
    pathIdentity: string;
    relativePath: string;
  }>;
  kind: 'folder-trash';
  phase: 'prepared' | 'assets-trashed' | 'tombstones-written' | 'filesystem-staged' | 'db-committed';
  trashedAt: string;
  tombstones: Array<{
    folderId: string;
    name: string;
    parentRelativePath: string | null;
    relativePath: string;
    tombstoneId: string;
    trashedAssetCount: number;
  }>;
  version: 7;
}

/** Durable journal for the irreversible managed-folder → linked-folder move. */
export interface ManagedFolderToLinkedOperationManifest {
  assetIds: string[];
  treeEntries: Array<{ relativePath: string; kind: 'directory' | 'file'; size: string | null }>;
  folder: {
    folderId: string;
    name: string;
    parentFolderId: string | null;
    relativePath: string;
  };
  kind: 'managed-folder-to-linked';
  linkedFolderId: string;
  markerName: string;
  phase: 'prepared' | 'copying' | 'copied' | 'source-staged' | 'db-committed';
  sourceStagingPath: string;
  targetRelativePath: string;
  version: 8;
}

export type PersistedOperationManifest =
  | OperationManifest
  | LinkedTrashOperationManifest
  | RestoreOperationManifest
  | ManagedMoveOperationManifest
  | ManagedCopyOperationManifest
  | ContentReplaceBatchOperationManifest
  | ManagedFolderTrashOperationManifest
  | ManagedFolderToLinkedOperationManifest;

export interface OperationRow {
  error_code: string | null;
  /** Present when selected; recoverFileOperations requires it for import lease skips. */
  kind?: string;
  manifest_json: string;
  operation_id: string;
  status: string;
}

export interface OperationHistoryRow {
  affected_count: number;
  applied_sequence: number;
  created_at: string;
  history_entry_id: string;
  label_args_json: string;
  label_key: string;
  policy: HistoryPolicy;
  source: HistorySource;
  source_reference: string | null;
  stale_code: string | null;
  state: HistoryEntryState;
  redo_sequence: number;
  updated_at: string;
}

export interface OperationHistoryStepRow {
  affected_entities_json: string;
  command_id: string;
  current_direction: 'forward' | 'inverse';
  forward_payload_json: string;
  history_entry_id: string;
  history_step_id: string;
  inverse_payload_json: string;
  ordinal: number;
  recipe_kind: string;
  recipe_version: number;
}

export interface RecordOperationHistoryInput {
  affectedCount: number;
  affectedEntities?: readonly string[];
  commandId: string;
  forwardRecipe: HistoryRecipe;
  inverseRecipe: HistoryRecipe;
  labelArgs?: Readonly<Record<string, string | number>>;
  labelKey: string;
  libraryId: string;
  policy?: HistoryPolicy;
  source?: HistorySource;
  sourceReference?: string | null;
}

export interface OperationHistoryGroupStepInput {
  affectedEntities?: readonly string[];
  commandId: string;
  forwardRecipe: HistoryRecipe;
  inverseRecipe: HistoryRecipe;
}

export interface TrashSelectionResult {
  historyEntryId: string;
  removedFolderCount: number;
  trashedAssetCount: number;
  trashedFolderCount: number;
}

export interface OperationHistoryTransitionResult {
  affectedCount: number;
  direction: HistoryDirection;
  historyEntryId: string;
  status: HistoryStatus;
}

export interface AssetMetadataHistorySnapshot {
  assetId: string;
  author: string | null;
  description: string | null;
  entityVersion: number;
  favorite: boolean;
  palette: string | null;
  rating: number;
  sourcePageUrl: string | null;
  updatedAt: string;
}

export interface ManagedFolderHistorySnapshot {
  folderId: string;
  parentFolderId: string | null;
  name: string;
  relativePath: string;
  pathIdentity: string;
}

export interface CollectionHistorySnapshot {
  collectionId: string;
  libraryId: string;
  parentId: string | null;
  name: string;
  description: string | null;
  coverAssetId: string | null;
  position: number;
}

export interface CollectionMembershipHistorySnapshot {
  collectionId: string;
  assetId: string;
  position: number;
}

export interface SmartCollectionHistorySnapshot {
  collectionId: string;
  libraryId: string;
  name: string;
  queryDefinitionJson: string;
  position: number;
}

export interface TagHistorySnapshot {
  transient?: boolean;
  tagId: string;
  libraryId: string;
  name: string;
  humanRelations: Array<{ assetId: string; tagId: string }>;
}

export type ImportFailurePoint =
  | 'after-stage'
  | 'after-backup'
  | 'after-first-place'
  | 'after-place'
  | 'after-import-metadata'
  | 'before-db-commit'
  | 'committed-cleanup'
  | 'committed-result-list'
  | 'crash-after-backup'
  | 'crash-after-place'
  | 'crash-during-prepare-stage'
  | 'crash-restore-before-filesystem'
  | 'crash-restore-after-backup'
  | 'crash-restore-after-filesystem'
  | 'crash-restore-before-db-commit'
  | 'crash-restore-after-db-commit'
  | 'crash-folder-trash-before-assets'
  | 'crash-folder-trash-after-assets'
  | 'crash-folder-trash-after-tombstones'
  | 'crash-folder-trash-after-filesystem'
  | 'crash-move-before-filesystem'
  | 'crash-move-after-conflict'
  | 'crash-move-after-filesystem'
  | 'crash-move-before-db-commit'
  | 'crash-move-after-db-commit'
  | 'crash-copy-before-filesystem'
  | 'crash-copy-after-conflict'
  | 'crash-copy-after-filesystem'
  | 'crash-copy-before-db-commit'
  | 'crash-copy-after-db-commit'
  | 'crash-content-replace-batch-after-backup'
  | 'crash-content-replace-batch-after-first-file'
  | 'crash-content-replace-batch-before-db-commit'
  | 'crash-content-replace-batch-after-db-commit'
  | 'crash-linked-copy-during-stage'
  | 'crash-linked-copy-after-placement'
  | 'crash-linked-copy-after-commit'
  | 'crash-linked-convert-after-filesystem'
  | 'crash-relink-before-manifest-write'
  | 'crash-relink-after-manifest-before-placement'
  | 'crash-relink-after-placement-before-manifest-update'
  | 'crash-relink-after-filesystem'
  | 'crash-relink-before-db-commit'
  | 'crash-relink-after-db-commit'
  | 'crash-relink-batch-after-first-place'
  | 'recovery-restore'
  | 'rollback-restore';

/** Result of a subprocess (ffmpeg, ffprobe, oiiotool) invocation. */
export interface SpawnResult {
  stdout: Buffer;
  stderr: string;
  exitCode: number;
}

/** Injectable subprocess spawn function for testing. */
export type SpawnFunction = (
  command: string,
  args: string[],
  options?: { timeoutMs?: number; signal?: AbortSignal },
) => Promise<SpawnResult>;

export type MediaAutoRepairComponent = 'ffmpeg' | 'oiio';

export type MediaDecodeLane = 'background' | 'interactive';

export interface MediaExecutionContext {
  signal?: AbortSignal;
  /** Video metadata has a durable queue job and may share a poster probe. */
  includeVideoMetadata?: boolean;
  /** Queue-owned RAW metadata is a separate low-priority durable job. */
  includeRawMetadata?: boolean;
  /** Visible image cards may use the bounded interactive Sharp lane. */
  lane?: MediaDecodeLane;
  /** Source facts already read during queue admission; avoids a second probe. */
  sourceByteSize?: number | null;
  sourceWidth?: number | null;
  sourceHeight?: number | null;
}

export interface VideoProbeResult {
  durationSec: number;
  width: number | null;
  height: number | null;
  hasAttachedPicture: boolean;
}

/**
 * Slice E (Serpent-hnmg): offscreen model-thumbnail renderer contract. The
 * Worker stays the queue/artifact owner; Main (via worker/index.ts) performs
 * the GPU render. `errorCode` may carry a MODEL_* code (render failure) or an
 * FBX_* code (conversion failure that preceded the render) — both are
 * benign-suppressed for the card (thumbnail-support.ts).
 */
export type ModelThumbnailRenderOutcome =
  | {
      status: 'ok';
      pngBytes: Uint8Array;
      width: number;
      height: number;
    }
  | {
      status: 'ok';
      frames: Array<{
        view: [number, number, number];
        pngBytes: Uint8Array;
        width: number;
        height: number;
      }>;
    }
  | {
      status: 'failed';
      errorCode: string;
      reason?: string;
    };

export interface ModelThumbnailRendererInput {
  libraryId: string;
  assetId: string;
  revisionId: string;
  relativeFilePath: string;
  byteSize: number | null;
  signal: AbortSignal;
  /** Multi-view render (AI four views) — omitted for the single thumbnail. */
  views?: ReadonlyArray<readonly [number, number, number]>;
}

export type ModelThumbnailRenderer = (
  input: ModelThumbnailRendererInput,
) => Promise<ModelThumbnailRenderOutcome>;

export interface LibraryServiceOptions {
  /** Profile-owned staging for browser extension downloads and imports. */
  extensionStagingRoot?: string | undefined;
  /** User-scoped local cache root for remote-library metadata snapshots. */
  networkMetadataCacheDirectory?: string;
  /** Test/diagnostic seam; events never contain absolute library/cache paths. */
  onNetworkMetadataCacheEvent?: (event: NetworkMetadataCacheEvent) => void;
  /** Test-only seam for proving stale-snapshot behavior when source state is unavailable. */
  networkMetadataSourceStateForTests?: (input: {
    libraryId: string;
    sourceDatabasePath: string;
  }) => NetworkMetadataSourceState | undefined;
  /** Test-only seam for injecting a concurrent writer during SQLite backup. */
  onNetworkMetadataSnapshotProgress?: (progress: NetworkMetadataSnapshotProgress) => void;
  /** Worker-owned SQLite backup for the independent semantic sidecar. */
  backupSemanticIndex?: (input: {
    libraryId: string;
    libraryPath: string;
    storageKind: LibraryStorageKind;
    destinationPath: string;
  }) => Promise<boolean>;
  afterSourceSnapshotCopy?: (sourcePath: string) => void;
  assetLstat?: (assetPath: string) => Stats;
  /** Test-only seams for classifying linked-root access failures on open. */
  linkedRootLstat?: (absoluteRootPath: string) => Stats | BigIntStats;
  linkedRootAccess?: (absoluteRootPath: string) => void;
  /** Test-only seam for proving linked-copy space checks run before any write. */
  linkedDestinationAvailableBytesForTests?: (absoluteRootPath: string) => bigint;
  /** Test-only async fingerprint seam for proving file I/O stays outside DB transactions. */
  contentFingerprintAsync?: (assetPath: string, signal?: AbortSignal) => Promise<string>;
  beforeSourceSnapshotOpen?: (sourcePath: string) => void;
  debounceMs?: number;
  /**
   * Watcher-only settling window. A changed or newly-created file must report
   * the same size/mtime after this interval before it is committed. Zero is
   * useful for deterministic tests; production defaults to a short window so
   * a copy-in-progress does not become a partial revision.
   */
  watcherStableFileWindowMs?: number;
  /**
   * Low-frequency scan cadence for libraries whose root is on a network
   * filesystem. Native fs.watch is not a reliable cross-machine change
   * source there; zero disables the periodic scan for deterministic tests.
   */
  networkScanIntervalMs?: number;
  /** Test-only storage classification seam for deterministic NAS scan tests. */
  storageKindOverrideForTests?: LibraryStorageKind;
  /** DNS resolver used to reject non-public URL download targets on every hop. */
  dnsLookup?: DnsLookup;
  /** HTTP(S) transport receives an already validated, pinned address per hop. */
  pinnedHttpTransport?: PinnedHttpTransport;
  destinationLstat?: (destinationPath: string) => Stats;
  /** Test-only seam for an external destination appearing just before apply. */
  beforeImportDestinationApply?: () => void;
  failAt?: ImportFailurePoint | ImportFailurePoint[];
  /** E2E-only hard stop used to leave an operation at a real process boundary. */
  terminateProcessAt?: ImportFailurePoint;
  importClock?: ImportExpiryClock;
  importTtlMs?: number;
  onAssetsChanged?: (event: AssetsChangedEvent) => void;
  onAiJobsCancelled?: (libraryId: string, jobIds: string[]) => void;
  onAssetsImported?: (event: AssetImportedEvent) => void;
  onLibraryChanged?: (event: LibraryChangedEvent) => void;
  onDiagnostic?: (diagnostic: LibraryServiceDiagnostic) => void;
  onProgress?: (event: ExportProgressEvent | ImportProgressEvent | DeleteProgressEvent | FileBatchProgressEvent) => void;
  observerFactory?: AssetObserverFactory;
  /** Deterministic slow/unavailable source-directory seam for Worker tests. */
  sourceDirectoryOpener?: typeof opendirAsync;
  scheduler?: DebounceScheduler;
  /** Injectable Sharp-compatible decoder for deterministic concurrency tests. */
  sharpFn?: SharpModule;
  /** Injectable raw-pixel decoder used only by local palette extraction. */
  paletteSharpFn?: PaletteSharpModule;
  /** Injectable EXIF/IPTC/XMP parser for RAW Inspector metadata tests. */
  rawImageMetadataParser?: RawImageMetadataParser;
  /**
   * Injectable media capability probe. Production probes ffmpeg+ffprobe or
   * oiiotool before automatically re-queuing component-missing artifacts.
   */
  mediaComponentProbe?: (component: MediaAutoRepairComponent) => boolean;
  /** Injectable spawn for binary subprocesses (ffmpeg/ffprobe/oiiotool). */
  spawnFn?: SpawnFunction;
  /** Test-only system-memory seam for deterministic adaptive FFmpeg concurrency coverage. */
  availablePhysicalMemoryBytesForTests?: () => number | undefined;
  /**
   * 永久删除一个链接资产的源文件。可注入，用于覆盖权限/占用/磁盘错误等路径。
   * 2026-09-15 起链接资产的删除**不再使用系统回收站**。
   */
  removeLinkedSourceFile?: (sourcePath: string) => Promise<void>;
  /** Test-only seam invoked after bounded-write lease acquisition. */
  beforeBoundedWriteTransaction?: (libraryId: string) => void;
  /** Test-only seam invoked immediately before the v23+ migration transaction. */
  beforeSchemaMigrationTransaction?: () => void;
  /** Test-only seam invoked before a batch content replacement backs up a target. */
  beforeContentReplaceBatchBackup?: (input: { assetId: string; libraryId: string }) => void;
  /** Test-only seam invoked after BEGIN IMMEDIATE acquires the migration mutex. */
  afterSchemaMigrationTransactionBegin?: () => void;
  /**
   * Test-only seam invoked after a damaged primary has been quarantined and
   * before Assets rescue creates a replacement database. Used to prove a
   * failed rescue puts the original file back.
   */
  beforeLibraryRescueForTests?: () => void;
  /**
   * Serpent-8ca259: offscreen HTML document thumbnail renderer, injected by
   * the Worker (asks Main to capture the source). When absent, HTML thumbnails
   * stay a benign no-op (generic file icon, never `failed`).
   */
  documentThumbnailRenderer?: (input: {
    libraryId: string;
    assetId: string;
    revisionId: string;
    url: string;
    /** Capture viewport (px); height omitted → the document default. */
    width: number;
    height?: number;
    signal?: AbortSignal;
  }) => Promise<{ png: Uint8Array; width: number; height: number } | null>;
  /** Main-process resolvers/downloaders for `.serpentweb` / `.serpentvideo` online assets. */
  onlineMediaResolver?: (request: OnlineMediaResolveRequest) => Promise<OnlineMediaResolveResponse>;
  onlineThumbnailGenerator?: (request: OnlineMediaThumbnailRequest) => Promise<OnlineMediaThumbnailResponse>;
  onlineVideoDownloader?: (request: OnlineMediaDownloadVideoRequest) => Promise<OnlineMediaDownloadVideoResponse>;
  onlineProxyUrlProvider?: (targetUrl?: string) => Promise<string | null> | string | null;
  /** Test-only override for deterministic SQLite writer-contention tests. */
  sqliteBusyTimeoutMsForTests?: number;  /** Test-only clock for the 24-hour database-backup throttle. */
  databaseBackupClock?: { now(): number };
  /**
   * Test-only seam (Serpent-xoaz): receives every SQL statement executed on
   * the open-library connection, used by queue-throughput benchmarks to
   * assert DB write counts (e.g. batched success UPDATEs). Never set in
   * production — it adds a callback per statement.
   */
  onDbStatement?: (sql: string) => void;
  /** Removes one Serpent trash directory; injectable for platform-error tests. */
  removeTrashPath?: (trashPath: string) => void;
  /** Renames one path on disk; injectable for transient lock retry tests. */
  renamePath?: (from: string, to: string) => void;
  /** Retry backoff hook for transient filesystem locks; injectable for fast tests. */
  fsRetryWaitFn?: (milliseconds: number) => void;
  /**
   * Clock for the client-mutation watcher-notification suppression window.
   * Tests that drive the debounce scheduler manually inject a controllable
   * clock; production falls back to Date.now().
   */
  watchNotifyClock?: { now(): number };
}

export interface LibraryServiceDiagnostic {
  context?: Record<string, unknown>;
  error: unknown;
  scope: string;
}

export interface AssetsChangedEvent {
  linkedTransferWarning?: AssetChangeEvent['linkedTransferWarning'];
  folderCountDeltas?: AssetChangeEvent['folderCountDeltas'];
  arrivals?: { targetFolderId: string; assetIds: string[] };
  changedCount: number;
  libraryId: string;
  missingCount: number;
  source?: 'watcher' | 'text-save' | 'content-replace' | 'client' | 'sync';
  /** Filesystem or served drag-icon path may have changed; metadata-only edits omit it. */
  nativeDragPathsChanged?: true;
  type: 'asset.changed';
}

export interface ImportExpiryClock {
  cancel(handle: unknown): void;
  now(): number;
  schedule(callback: () => void, delayMs: number): unknown;
}

export interface AssetRefreshResult {
  /**
   * Serpent-4bdd26: the full recursive asset list is opt-in. Every internal
   * caller (open reconciliation, watcher refresh) only reads the counters,
   * and the eager `listAssets(recursive: true)` re-scan cost ~400ms per
   * refresh on a 20k library — pure waste when nobody consumes the rows.
   */
  assets?: AssetSummary[];
  changedCount: number;
  missingCount: number;
}

/**
 * Serpent-4bdd26 收编 codex/large-library-performance@15f3325c：开库对账的
 * 渐进批次选项。assetIds 限定 stat 范围（空列表 = 仅发现新文件）；
 * discoverSources=false 跳过文件系统枚举。
 */
export interface RefreshManagedAssetsOptions {
  /** Restrict the stat/revision pass; an empty list means discovery only. */
  assetIds?: readonly string[];
  /** Skip filesystem discovery when processing an existing-asset batch. */
  discoverSources?: boolean;
  /** Pre-scanned source entries; used by the cancellable background scanner. */
  discovery?: RefreshManagedAssetsDiscovery;
  /** Avoid materializing all AssetSummary objects for background maintenance. */
  includeAssets?: boolean;
  /** Collect newly discovered (non-duplicate) assets inserted during this refresh. */
  onDiscoveredNewAssets?: (items: Array<{ assetId: string; linkedFolderId?: string }>) => void;
}

export interface AssetObserver {
  close(): void;
}

export interface AssetObserverEvent {
  eventType: 'change' | 'rename';
  filename: string | Buffer | null;
}

export type AssetObserverFactory = (
  assetsPath: string,
  onEvent: (event?: AssetObserverEvent) => void,
  onError: (error: unknown) => void,
) => AssetObserver;

export type LinkedWatcherChanges =
  | { kind: 'files'; pathsByFolder: Map<string, Set<string>> }
  | { kind: 'scope' };

export const MAX_LINKED_WATCHER_CHANGED_FILES = 64;

export interface DebounceScheduler {
  cancel(handle: unknown): void;
  schedule(callback: () => void, delayMs: number): unknown;
}

export interface LibraryWatch {
  observer: AssetObserver;
}

export interface WatchRefreshState {
  dirty: boolean;
  reason: 'watcher' | 'network';
  triggerScope?: string;
  fullRefreshRequested?: boolean;
  linkedFolderIds?: Set<string>;
  linkedChanges?: LinkedWatcherChanges;
  timer?: unknown;
  promise?: Promise<void>;
}

export interface NetworkScanState {
  fingerprint?: string;
  timer?: unknown;
}

export interface LinkedFolderWatch extends LibraryWatch {
  folderId: string;
  libraryId: string;
  rootPath: string;
}

export const DEFAULT_DEBOUNCE_SCHEDULER: DebounceScheduler = {
  cancel: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  schedule: (callback, delayMs) => setTimeout(callback, delayMs),
};

export const DEFAULT_IMPORT_EXPIRY_CLOCK: ImportExpiryClock = {
  cancel: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
  schedule: (callback, delayMs) => {
    const handle = setTimeout(callback, delayMs);
    handle.unref();
    return handle;
  },
};

export const DEFAULT_ASSET_OBSERVER_FACTORY: AssetObserverFactory = (assetsPath, onEvent, onError) => {
  const observer = watch(assetsPath, { recursive: true }, (eventType, filename) => onEvent({
    eventType,
    filename,
  }));
  observer.on('error', onError);
  return observer;
};

/**
 * 永久删除一个链接资产的源文件。
 *
 * 2026-09-15 用户决定：链接资产/文件夹的删除动作就是「强制从硬盘删除」，不再使用
 * 系统回收站。旧实现为每个文件 spawn 一次 `trash` 的本地 helper（实测 126 ms/文件，
 * 1.5 万文件约 31 分钟，并且全程独占 Worker 调度器），既慢又不可在库内恢复。
 */
export async function defaultRemoveLinkedSourceFile(sourcePath: string): Promise<void> {
  await rmAsync(sourcePath, { force: true, maxRetries: 5, retryDelay: 120 });
}

export class SimulatedCrashError extends Error {}

export class StaleMediaRevisionError extends Error {
  readonly code = 'STALE_REVISION';

  constructor(message: string) {
    super(message);
    this.name = 'StaleMediaRevisionError';
  }
}

export function isStaleMediaRevisionError(error: unknown): error is StaleMediaRevisionError {
  return error instanceof StaleMediaRevisionError;
}

export class LibraryServiceError extends Error {
  constructor(
    readonly code: PublicErrorCode,
    options?: {
      cause?: unknown;
      reason?: PublicErrorReason;
      retryable?: boolean;
      currentEntityVersion?: number;
    },
  ) {
    super(code, options);
    this.name = 'LibraryServiceError';
    this.reason = options?.reason ?? publicReasonFromError(options?.cause);
    this.retryable = options?.retryable;
    this.currentEntityVersion = options?.currentEntityVersion;
  }

  readonly reason?: PublicErrorReason;
  readonly retryable?: boolean;
  readonly currentEntityVersion?: number;
}

// A synchronous syscall can outlast the lease even when it fails. Only the
// current owner may roll back disk changes or finalize partial progress.
export function assertRecoveryOwnership(lease: LibraryJobLease, fallback: PublicErrorCode = 'LIBRARY_NOT_WRITABLE'): void {
  try {
    lease.assertCurrent();
  } catch (error) {
    throw serviceError(error, fallback);
  }
}

export function serviceError(error: unknown, fallback: PublicErrorCode): LibraryServiceError {
  if (error instanceof LibraryServiceError) return error;
  if (error instanceof LibraryInputError) return new LibraryServiceError(error.code, { cause: error });
  const classified = classifyUnknownFailure(error);
  if (classified) {
    return new LibraryServiceError(classified.code, {
      cause: error,
      reason: classified.reason,
    });
  }
  return new LibraryServiceError(fallback, { cause: error });
}

export interface TransferCancelState {
  cancelled: boolean;
  /** abandon = roll back this import; stop = keep files already staged. */
  mode?: 'abandon' | 'stop';
  onCancel?: () => void;
  /** Keep maintenance snapshots inside the same small event-loop slice budget. */
  backupPageBatch?: number;
}

export interface ActiveImportTransfer {
  importId: string;
  sourceKey: string;
  destinationKey: string;
}

/**
 * Schema v24 is the first migration opened routinely by two independent
 * Serpent processes: an existing library can be opened by Desktop while a
 * future MCP host connects to the same database.  Serialize the v23 -> v24
 * boundary with SQLite's writer mutex, then re-read the version *inside* the
 * transaction.  The second opener therefore observes the committed v24
 * history instead of both trying to create the coordination tables/triggers.
 *
 * Older migrations rebuild tables while temporarily changing `foreign_keys`.
 * SQLite forbids that PRAGMA inside a transaction, so they intentionally keep
 * their established per-migration transaction model below.  Every released
 * v0.1 library is v23 before this change, which is the upgrade boundary that
 * needs cross-process protection now.
 */
/**
 * Serpent-033e: migrateDatabase refuses to rewrite a newer schema. Desktop
 * still opens that library writable; create/import validation treats the
 * same signal as LIBRARY_VERSION_TOO_NEW.
 */
export interface SchemaTooNewSignal {
  readonly libraryVersion: number;
}
