import { randomUUID } from 'node:crypto';
import { MediaJobStatusSummaryCache } from '../media-job-status-summary';
import { ArtifactDescriptorCache } from '../artifact-descriptor-cache';
import { BrowseSessionStore } from '../browse-session-store';
import { LibraryReconciliationOwner } from '../reconciliation-owner';
import { defaultNetworkMetadataCacheDirectory, NetworkMetadataCache } from '../network-metadata-cache';
import { type AsyncSemaphore, defaultSpawnFn } from './infra/process-and-fs-runtime';
import { isSupportedDocumentExtension, isSupportedFontExtension, isSupportedImageExtension, isSupportedModelExtension, isSupportedOnlineVideoExtension, isSupportedOnlineWebpageExtension, isSupportedVideoExtension } from '../../shared/media-formats';
import { isAudioFileName } from '../../shared/audio-media';
import { isTextFileName } from '../../shared/text-media';
import { assetSupportsThumbnail } from '../../shared/thumbnail-support';
import path from 'node:path';
import type { ArtifactDescriptor, ArtifactPathCacheEntry, ExrPlaneDescriptor, ImportUndoRecord, LibraryServiceOptions, LibraryWatch, LinkedFolderWatch, MediaAutoRepairComponent, ModelThumbnailRendererInput, ModelThumbnailRenderOutcome, NetworkScanState, OpenLibrary, PendingImport, PendingImportSpace, SpawnFunction, TransferCancelState, VideoProbeResult, WatchRefreshState } from './infra/domain-models-and-errors';
import type { ImageColorSpaceInfo } from '../image-color-space';
import type { MediaQueueControl } from '../media-queue-control';
import type { LinkedDirectoryIndex } from '../linked-directory-index';
import type { SingleFlightRead } from '../single-flight-read';
import type { LibraryNavigationSummary } from '../../shared/library-navigation';
import type { ImageDimensions } from '../image-dimensions';
import type { countLinkedDirectoryAssets } from '../../shared/linked-folder-tree';
import type { LinkedFolderRule } from '../../shared/asset-types';

export class LibraryServiceState {
  /** Stable for this Worker process; a new app process gets a new session. */
    readonly applicationSessionId = randomUUID();

  reportedMemoryProbeUnavailable = false;

  /** App setting: audio grid thumbnails use cover art when the file has one. */
    audioPreviewPrefersCover = true;

  readonly openById = new Map<string, OpenLibrary>();

  readonly openIdByPath = new Map<string, string>();

  /**
   * Serpent-4bdd26: prepared-statement cache keyed by `libraryId\0sql`.
   * better-sqlite3 re-compiles on every `.prepare()` call; hot per-row paths
   * (isExplicitlyIgnored runs once per enumerated file) measured 410ms of
   * pure compile time per 20k rows vs 54ms with a cached statement.
   */
    readonly preparedStatementCache = new Map<string, unknown>();

  /**
   * Serpent-29125f: text cards only need a small UTF-8 prefix. Keep the
   * decoded result by revision so remounting cards (or opening the Inspector
   * for the same asset) does not reopen the linked source file in the Worker.
   * The cache is deliberately bounded and includes maxBytes because the text
   * editor requests a larger cap than browse cards.
   */
    readonly textAssetPreviewCache = new Map<string, {
    value: {
      assetId: string;
      revisionId: string;
      content: string;
      truncated: boolean;
      byteSize: number;
      lineCount: number;
      editable: boolean;
      mimeType: string;
    };
  }>();

  static readonly TEXT_ASSET_PREVIEW_CACHE_LIMIT = 256;

  /**
   * 进行中的同步会话（libraryId → sessionId）。内存级互斥：自动同步与
   * 手动同步不能同时在跑；进程退出自动释放，崩溃残留不会误锁。
   */
    readonly activeSyncSessions = new Map<string, string>();

  /** >0 时用户命令边界不广播 asset.changed，避免同步回放再触发自动同步。 */
    syncReplayDepth = 0;

  readonly databaseBackupInFlight = new Map<string, Promise<boolean>>();

  readonly databaseBackupTimers = new Map<string, ReturnType<typeof setTimeout>>();

  readonly pendingImports = new Map<string, PendingImport>();

  /** Renderer never receives source paths for a disk-space choice. */
    readonly pendingImportSpacePlans = new Map<string, PendingImportSpace>();

  /** Same-session, short-lived undo handles for newly imported managed files. */
    readonly importUndoRecords = new Map<string, ImportUndoRecord>();

  /** Monotonic `import.progress.sequence` per importId. */
    readonly importProgressSequences = new Map<string, number>();

  /**
   * A resolve can finish the durable commit before a late cancel/abandon RPC
   * arrives. Retain those ids briefly so the already-successful operation is
   * idempotent from the renderer's point of view.
   */
    readonly finalizedImportIds = new Map<string, number>();

  readonly watchByLibraryId = new Map<string, LibraryWatch>();

  readonly linkedWatchByKey = new Map<string, LinkedFolderWatch>();

  /** One coalesced asynchronous filesystem refresh per open library. */
    readonly watchRefreshByLibrary = new Map<string, WatchRefreshState>();

  /** Network libraries use a low-frequency discovery fingerprint checkpoint. */
    readonly networkScanByLibrary = new Map<string, NetworkScanState>();

  readonly activeExports = new Map<string, TransferCancelState>();

  readonly activeImports = new Map<string, TransferCancelState>();

  readonly activeDiskDeletes = new Map<string, TransferCancelState>();

  readonly activeExportByLibraryId = new Map<string, string>();

  readonly activeImportBySource = new Map<string, string>();

  readonly activeImportByDestination = new Map<string, string>();

  readonly activeMediaJobs = new Map<string, {
    controller: AbortController;
    libraryId: string;
    assetId: string;
    settled: Promise<void>;
  }>();

  /**
   * A missing component can be repaired while a library remains open. Once a
   * repair wave has been queued, do not requeue the same component on every
   * visible-range refresh if the replacement fails again. Closing the library
   * starts a new detection wave.
   */
    readonly autoRepairAttemptedByLibrary = new Map<
    string,
    Set<MediaAutoRepairComponent>
  >();

  /** Eagle imports keep their media previews but never enter auto-AI later. */
    readonly autoAnalysisSuppressedAssetIds = new Map<string, Set<string>>();

  /** Serpent-140fe2 review fix: coalesce overlapping lazy contact-sheet generations. */
    readonly videoContactSheetInFlight = new Map<string, {
    controller: AbortController;
    promise: Promise<boolean>;
    waiters: number;
  }>();

  /** Coalesce full ffprobe metadata extraction by library and source revision. */
    readonly videoMetadataProbeInFlight = new Map<string, {
    controller: AbortController;
    promise: Promise<VideoProbeResult>;
    waiters: number;
    identity: object;
  }>();

  /** Avoid synchronously probing missing tools on every visible-range request. */
    readonly autoRepairProbeFailedAtByLibrary = new Map<
    string,
    Map<MediaAutoRepairComponent, number>
  >();

  /** Successful OIIO part probes are immutable for a revision. */
    readonly exrPlanesByRevision = new Map<string, ExrPlaneDescriptor[]>();

  /** Color metadata probes are immutable for a revision. */
    readonly imageColorSpaceByRevision = new Map<string, ImageColorSpaceInfo>();

  /** Coalesce concurrent RAW viewer decodes and remember a failed attempt per revision. */
    readonly rawViewerImageInFlight = new Map<string, Promise<void>>();

  /** ICO files can contain several sizes; coalesce the largest-page viewer decode. */
    readonly icoViewerImageInFlight = new Map<string, Promise<void>>();

  /** Coalesce full-resolution OIIO viewer decodes for TIFF/PSD/EXR/TGA/BMP. */
    readonly oiioViewerImageInFlight = new Map<string, Promise<void>>();

  /** Cache the first H.264 encoder that actually encodes a 1-frame probe. */
    readonly videoProxyEncoderByFfmpegPath = new Map<string, string | null>();

  /**
   * Serving a serpent:// preview used to repeat one artifact lookup and four
   * containment filesystem probes for every image request. The cache is
   * scoped by library and invalidated by the durable library change sequence;
   * entries are never shared across libraries or usages.
   */
    readonly artifactPathCache = new Map<string, ArtifactPathCacheEntry>();

  /**
   * Serpent-e97c00：任务面板/状态栏读的是按状态分组的总数，而该查询要遍历整个媒体
   * 任务历史（真实库中位约 110 ms）。`jobs` 的写入已经由 `library_change_on_jobs_*`
   * 触发器 bump `library_change_sequence`，所以按序号校验 + 有界陈旧即可把它变成
   * O(1) 读，不需要在每个任务写路径挂钩子。
   */
    readonly mediaJobSummaryCache = new MediaJobStatusSummaryCache();

  readonly mediaQueueControls = new WeakMap<OpenLibrary, MediaQueueControl>();

  /**
   * The descriptor is tiny, but getPreviewArtifact/getExtractedMetadata can
   * ask for the same current row repeatedly while a card remounts. Entries
   * are fenced by the durable library change sequence, so artifact writes
   * invalidate only affected descriptors on the next lookup.
   */
    readonly artifactDescriptorCache = new ArtifactDescriptorCache<ArtifactDescriptor | null>();

  /** Worker-owned ordered browse snapshots; summaries are fetched per page. */
    readonly browseSessionStore = new BrowseSessionStore();

  /** Disk-heavy open maintenance yields while the user is actively browsing. */
    readonly interactiveIdleUntilByLibrary = new Map<string, number>();

  /**
   * Open-time backup and full quick_check are deferred so synchronous SQLite
   * work cannot end the first browse/viewer wave. The timer is still owned by
   * the open generation and is cancelled when that generation closes.
   */
    readonly deferredOpenMaintenanceByLibrary = new Map<string, ReturnType<typeof setTimeout>>();

  /** One cancellable reconciliation owner per open library generation. */
    readonly reconciliationOwner = new LibraryReconciliationOwner<OpenLibrary>();

  /**
   * Open automation groups are keyed by their Main-owned execution source.
   * The value is an in-memory reservation until the first real step is
   * recorded. Keeping the reservation out of `operation_history` prevents a
   * history-group handshake from invalidating an approved file-operation plan.
   */
    readonly openOperationHistoryGroups = new Map<string, string>();

  /** Prevent a replayed history recipe from creating a second history entry. */
    historyReplayDepth = 0;

  /** User-scoped disposable read snapshots for network libraries. */
    readonly networkMetadataCache: NetworkMetadataCache;

  /**
   * After in-app filesystem mutations (text save, copy, move, import…), watcher
   * refreshes still update DB but must not surface a "disk synced" toast — that
   * copy is reserved for true external changes.
   */
    suppressWatcherNotifyUntilMs = 0;

  artifactsDirReady = new WeakSet<OpenLibrary>();

  readonly linkedDirectoryIndexes = new WeakMap<OpenLibrary, LinkedDirectoryIndex>();

  readonly navigationBuilds = new WeakMap<OpenLibrary, SingleFlightRead<LibraryNavigationSummary>>();

  readonly imageHeaderReads = new WeakMap<OpenLibrary, {
    reads: SingleFlightRead<ImageDimensions | null>;
    admission: AsyncSemaphore;
  }>();

  readonly linkedAssetPaths = new WeakMap<OpenLibrary, Map<string, { key: string; paths: string[] }>>();

  readonly linkedAssetCounts = new WeakMap<string[], ReturnType<typeof countLinkedDirectoryAssets>>();

  readonly linkedRuleMatchers = new WeakMap<LinkedFolderRule[], (relativePath: string) => boolean>();

  constructor(readonly options: LibraryServiceOptions = {}) {
    this.networkMetadataCache = new NetworkMetadataCache(
      options.networkMetadataCacheDirectory ?? defaultNetworkMetadataCacheDirectory(),
    );
  }

  modelAiViewsRenderer?: (
    input: ModelThumbnailRendererInput,
  ) => Promise<ModelThumbnailRenderOutcome>;

  get spawnFn(): SpawnFunction {
    return this.options.spawnFn ?? defaultSpawnFn;
  }

  folderCoverSweepScheduled = new WeakSet<OpenLibrary>();

  /**
   * Detect media type from a file extension.
   * Returns a product media category, not a Chromium capability. Images whose
   * source cannot be safely mounted in Chromium (RAW, EXR, PSD, etc.) still
   * classify as `image` because the Worker owns an OIIO-derived preview path.
   * `model` covers the T1 3D set. FBX/OBJ/glTF/GLB/STL preview and thumbnails
   * are renderer-side (slices C/E). `.blend` classifies as `other`.
   */
    static detectMediaType(filenameOrMime: string): 'image' | 'video' | 'audio' | 'text' | 'model' | 'document' | 'font' | 'webpage' | 'other' {
    const lower = filenameOrMime.toLowerCase();
    if (isSupportedImageExtension(lower)) {
      return 'image';
    }
    if (isSupportedOnlineVideoExtension(lower) || isSupportedVideoExtension(lower)) {
      return 'video';
    }
    if (isSupportedOnlineWebpageExtension(lower)) {
      return 'webpage';
    }
    if (isSupportedModelExtension(lower)) {
      return 'model';
    }
    if (isAudioFileName(lower)) {
      return 'audio';
    }
    // Serpent-8ca259: PDF and HTML are documents previewed in a browser-like
    // renderer, not plain text. Check before the text whitelist so they
    // classify as `document`.
    if (isSupportedDocumentExtension(lower)) {
      return 'document';
    }
    // Serpent-485aeb: fonts get their own media type (card sample + viewer).
    if (isSupportedFontExtension(lower)) {
      return 'font';
    }
    if (isTextFileName(lower)) {
      return 'text';
    }
    return 'other';
  }

  /**
   * Map detector output onto AssetSummary.mediaType.
   * searchAssets / trash listing previously collapsed audio+text to `other`
   * (Serpent-671), which hid duration badges and Inspector audio tech lines.
   * `model` passes through unchanged since slice A.
   */
    static toSummaryMediaType(
    detected: ReturnType<typeof LibraryServiceState.detectMediaType>,
  ): 'image' | 'video' | 'audio' | 'text' | 'model' | 'document' | 'font' | 'webpage' | 'other' {
    return detected === 'image' ||
      detected === 'video' ||
      detected === 'audio' ||
      detected === 'text' ||
      detected === 'model' ||
      detected === 'document' ||
      detected === 'font' ||
      detected === 'webpage'
      ? detected
      : 'other';
  }

  readonly pluginThumbnailExtensions = new Map<string, Set<string>>();

  static supportsThumbnail(filename: string): boolean {
    return assetSupportsThumbnail({
      mediaType: LibraryServiceState.toSummaryMediaType(
        LibraryServiceState.detectMediaType(filename),
      ),
      displayName: path.basename(filename),
    });
  }

  // ── Search ──────────────────────────────────────────────────────────

  /**
   * The compact layout query and the ordinary all-assets browse share the
   * same stable order. Keep this narrow: filters, folders, collections and
   * explicit sorts each have their own semantics and must use the SQL path.
   */
  /** Linked assets with availability `missing` stay in browse until this is false. */
    showMissingLinkedFiles = true;

  // ── ZIP export ───────────────────────────────────────────────────────────

  /** Maximum total size for a standard (non-ZIP64) ZIP archive: 4 GiB = 4,294,967,296 bytes. */
    static readonly ZIP_MAX_BYTES = 4 * 1024 * 1024 * 1024;

  /** Maximum entry count for a standard (non-ZIP64) ZIP archive: 65535. */
    static readonly ZIP_MAX_ENTRIES = 65534;
}
