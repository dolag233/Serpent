import type { AssetSummary } from '../shared/asset-types';
import type { AssetRefreshResult, LibraryServiceOptions, RefreshManagedAssetsOptions } from './library-service/infra/domain-models-and-errors';
import { LibraryServiceState } from './library-service/service-core';
import type { LibraryServiceHost } from './library-service/service-host';
import { watcherBackupDomain, type WatcherBackupPublic } from './library-service/domains/watcher-and-backup-coordinator';
import { durableOperationDomain, type DurableOperationPublic } from './library-service/domains/durable-operation-recovery';
import { operationHistoryDomain, type OperationHistoryPublic } from './library-service/domains/operation-history-service';
import { pathDiscoveryDomain, type PathDiscoveryPublic } from './library-service/domains/path-and-source-discovery';
import { managedFolderDomain, type ManagedFolderPublic } from './library-service/domains/managed-folder-service';
import { linkedFolderDeleteDomain, type LinkedFolderDeletePublic } from './library-service/domains/linked-folder-and-disk-delete-service';
import { navigationDuplicatesDomain, type NavigationDuplicatesPublic } from './library-service/domains/navigation-and-duplicates-service';
import { folderTreeProjectionDomain, type FolderTreeProjectionPublic } from './library-service/domains/folder-tree-projection-service';
import { imageSequenceLinkedImportDomain, type ImageSequenceLinkedImportPublic } from './library-service/domains/image-sequence-and-linked-import-service';
import { tagsCollectionsDomain, type TagsCollectionsPublic } from './library-service/domains/tags-and-collections-service';
import { assetMetadataDomain, type AssetMetadataPublic } from './library-service/domains/asset-metadata-and-ratings-service';
import { aiPluginJobDomain, type AiPluginJobPublic } from './library-service/domains/ai-and-plugin-job-service';
import { mediaJobDocumentThumbDomain, type MediaJobDocumentThumbPublic } from './library-service/domains/media-job-control-and-document-thumbnails';
import { imageThumbnailDimensionDomain, type ImageThumbnailDimensionPublic } from './library-service/domains/image-thumbnail-and-dimension-service';
import { webdavSyncDomain, type WebdavSyncPublic } from './library-service/domains/webdav-sync-service';
import { audioPaletteRawAdmissionDomain, type AudioPaletteRawAdmissionPublic } from './library-service/domains/audio-palette-and-raw-admission-service';
import { videoTranscodeRawDecodeDomain } from './library-service/domains/video-transcode-and-raw-decode-service';
import { viewerArtifactCacheDomain, type ViewerArtifactCachePublic } from './library-service/domains/viewer-artifact-and-cache-service';
import { networkCacheReconciliationDomain, type NetworkCacheReconciliationPublic } from './library-service/domains/network-cache-and-thumbnail-reconciliation';
import { thumbnailQueueProcessorDomain, type ThumbnailQueueProcessorPublic } from './library-service/domains/thumbnail-queue-processor';
import { browseSearchSmartCollectionDomain, type BrowseSearchSmartCollectionPublic } from './library-service/domains/browse-search-and-smart-collections';
import { assetMoveCopyDomain, type AssetMoveCopyPublic } from './library-service/domains/asset-move-and-copy-service';
import { textZipContentReplaceDomain, type TextZipContentReplacePublic } from './library-service/domains/text-zip-and-content-replace-service';
import { assetTrashRestoreDomain, type AssetTrashRestorePublic } from './library-service/domains/asset-trash-and-restore-service';
import { folderTrashRelinkDomain, type FolderTrashRelinkPublic } from './library-service/domains/folder-trash-and-relink-service';
import { ignoreRulesLinkedIngestionDomain, type IgnoreRulesLinkedIngestionPublic } from './library-service/domains/ignore-rules-and-linked-ingestion';
import { importPlanningPrepareDomain, type ImportPlanningPreparePublic } from './library-service/domains/import-planning-and-prepare-service';
import { externalImportersCommitDomain, type ExternalImportersCommitPublic } from './library-service/domains/external-importers-and-import-commit-service';
import { reconciliationManagedRefreshDomain } from './library-service/domains/reconciliation-and-managed-refresh-service';
import { catalogOpenRecoveryDomain, type CatalogOpenRecoveryPublic } from './library-service/domains/catalog-open-recovery-and-ingestion-service';
import { libraryTransferCloseDomain, type LibraryTransferClosePublic } from './library-service/domains/library-transfer-and-close-service';
import { onlineAssetVideoDomain, type OnlineAssetVideoPublic } from './library-service/domains/online-asset-and-video-service';

export { type AssetObserver, type AssetObserverEvent, type AssetObserverFactory, type AssetRefreshResult, type AssetsChangedEvent, type DebounceScheduler, type ExrPlaneDescriptor, type ImportExpiryClock, type ImportFailurePoint, type LibraryServiceDiagnostic, LibraryServiceError, type LibraryServiceOptions, type MediaQueueWakeRef, type ModelThumbnailRenderer, type ModelThumbnailRendererInput, type ModelThumbnailRenderOutcome, type NetworkMetadataSnapshotProgress, type NetworkMetadataSourceState, type OperationHistoryGroupStepInput, type OperationHistoryTransitionResult, type RawMetadataBackfillAdmissionState, type RecordOperationHistoryInput, type RefreshManagedAssetsOptions, type SchemaTooNewSignal, type SharpInstance, type SharpModule, SimulatedCrashError, type SpawnFunction, type SpawnResult, type TrashSelectionResult, type VisibleImageDimensions } from './library-service/infra/domain-models-and-errors';
export { constrainFfmpegDecoderArgs, escapeFfmpegFilterPath, parseExrPlaneDescriptors, THUMBNAIL_VISIBLE_PAGE_SIZE } from './library-service/infra/media-and-url-utils';
export { defaultSpawnFn, hasIdleForegroundImageSlot, shutdownActiveMediaProcesses, shutdownWorkerResources } from './library-service/infra/process-and-fs-runtime';
export { MIGRATIONS, openConfiguredDatabase, SUPPORTED_SCHEMA_VERSION, TABLE_REBUILD_MIGRATION_VERSIONS } from './library-service/infra/database-migrations';

export interface LibraryService
  extends WatcherBackupPublic,
    DurableOperationPublic,
    OperationHistoryPublic,
    PathDiscoveryPublic,
    ManagedFolderPublic,
    LinkedFolderDeletePublic,
    NavigationDuplicatesPublic,
    FolderTreeProjectionPublic,
    ImageSequenceLinkedImportPublic,
    TagsCollectionsPublic,
    AssetMetadataPublic,
    AiPluginJobPublic,
    MediaJobDocumentThumbPublic,
    ImageThumbnailDimensionPublic,
    WebdavSyncPublic,
    AudioPaletteRawAdmissionPublic,
    ViewerArtifactCachePublic,
    NetworkCacheReconciliationPublic,
    ThumbnailQueueProcessorPublic,
    BrowseSearchSmartCollectionPublic,
    AssetMoveCopyPublic,
    TextZipContentReplacePublic,
    AssetTrashRestorePublic,
    FolderTrashRelinkPublic,
    IgnoreRulesLinkedIngestionPublic,
    ImportPlanningPreparePublic,
    ExternalImportersCommitPublic,
    CatalogOpenRecoveryPublic,
    LibraryTransferClosePublic,
    OnlineAssetVideoPublic {
  refreshManagedAssets(libraryId: string, options: { includeAssets: true } & RefreshManagedAssetsOptions): AssetRefreshResult & { assets: AssetSummary[] };
  refreshManagedAssets(libraryId: string, options?: RefreshManagedAssetsOptions): AssetRefreshResult;
}

const LibraryServiceClass = class LibraryService extends LibraryServiceState {
  refreshManagedAssets(libraryId: string, options: { includeAssets: true } & RefreshManagedAssetsOptions): AssetRefreshResult & { assets: AssetSummary[] };
  refreshManagedAssets(libraryId: string, options?: RefreshManagedAssetsOptions): AssetRefreshResult;
  refreshManagedAssets(
    libraryId: string,
    options?: RefreshManagedAssetsOptions,
  ): AssetRefreshResult | (AssetRefreshResult & { assets: AssetSummary[] }) {
    return (this as unknown as LibraryServiceHost).refreshManagedAssetsImpl(libraryId, options);
  }
};

const LIBRARY_SERVICE_DOMAINS: readonly object[] = [
  watcherBackupDomain,
  durableOperationDomain,
  operationHistoryDomain,
  pathDiscoveryDomain,
  managedFolderDomain,
  linkedFolderDeleteDomain,
  navigationDuplicatesDomain,
  folderTreeProjectionDomain,
  imageSequenceLinkedImportDomain,
  tagsCollectionsDomain,
  assetMetadataDomain,
  aiPluginJobDomain,
  mediaJobDocumentThumbDomain,
  imageThumbnailDimensionDomain,
  webdavSyncDomain,
  audioPaletteRawAdmissionDomain,
  videoTranscodeRawDecodeDomain,
  viewerArtifactCacheDomain,
  networkCacheReconciliationDomain,
  thumbnailQueueProcessorDomain,
  browseSearchSmartCollectionDomain,
  assetMoveCopyDomain,
  textZipContentReplaceDomain,
  assetTrashRestoreDomain,
  folderTrashRelinkDomain,
  ignoreRulesLinkedIngestionDomain,
  importPlanningPrepareDomain,
  externalImportersCommitDomain,
  reconciliationManagedRefreshDomain,
  catalogOpenRecoveryDomain,
  libraryTransferCloseDomain,
  onlineAssetVideoDomain,
];

for (const domain of LIBRARY_SERVICE_DOMAINS) {
  for (const key of Reflect.ownKeys(domain)) {
    if (Object.prototype.hasOwnProperty.call(LibraryServiceClass.prototype, key)) {
      throw new Error(`Duplicate LibraryService domain method: ${String(key)}`);
    }
    const descriptor = Object.getOwnPropertyDescriptor(domain, key);
    if (descriptor) {
      Object.defineProperty(LibraryServiceClass.prototype, key, {
        ...descriptor,
        enumerable: false,
      });
    }
  }
}

interface LibraryServiceConstructor {
  new (options?: LibraryServiceOptions): LibraryService;
  readonly prototype: LibraryService;
  detectMediaType: typeof LibraryServiceState.detectMediaType;
  toSummaryMediaType: typeof LibraryServiceState.toSummaryMediaType;
  supportsThumbnail: typeof LibraryServiceState.supportsThumbnail;
}

export const LibraryService: LibraryServiceConstructor = LibraryServiceClass as unknown as LibraryServiceConstructor;
