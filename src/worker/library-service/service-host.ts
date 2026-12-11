import type { LibraryService } from '../library-service';
import type { LibraryServiceState } from './service-core';
import type { WatcherBackupInternal } from './domains/watcher-and-backup-coordinator';
import type { DurableOperationInternal } from './domains/durable-operation-recovery';
import type { OperationHistoryInternal } from './domains/operation-history-service';
import type { PathDiscoveryInternal } from './domains/path-and-source-discovery';
import type { ManagedFolderInternal } from './domains/managed-folder-service';
import type { LinkedFolderDeleteInternal } from './domains/linked-folder-and-disk-delete-service';
import type { NavigationDuplicatesInternal } from './domains/navigation-and-duplicates-service';
import type { FolderTreeProjectionInternal } from './domains/folder-tree-projection-service';
import type { ImageSequenceLinkedImportInternal } from './domains/image-sequence-and-linked-import-service';
import type { TagsCollectionsInternal } from './domains/tags-and-collections-service';
import type { AssetMetadataInternal } from './domains/asset-metadata-and-ratings-service';
import type { AiPluginJobInternal } from './domains/ai-and-plugin-job-service';
import type { MediaJobDocumentThumbInternal } from './domains/media-job-control-and-document-thumbnails';
import type { ImageThumbnailDimensionInternal } from './domains/image-thumbnail-and-dimension-service';
import type { WebdavSyncInternal } from './domains/webdav-sync-service';
import type { AudioPaletteRawAdmissionInternal } from './domains/audio-palette-and-raw-admission-service';
import type { VideoTranscodeRawDecodeInternal } from './domains/video-transcode-and-raw-decode-service';
import type { ViewerArtifactCacheInternal } from './domains/viewer-artifact-and-cache-service';
import type { NetworkCacheReconciliationInternal } from './domains/network-cache-and-thumbnail-reconciliation';
import type { ThumbnailQueueProcessorInternal } from './domains/thumbnail-queue-processor';
import type { BrowseSearchSmartCollectionInternal } from './domains/browse-search-and-smart-collections';
import type { AssetMoveCopyInternal } from './domains/asset-move-and-copy-service';
import type { TextZipContentReplaceInternal } from './domains/text-zip-and-content-replace-service';
import type { FolderTrashRelinkInternal } from './domains/folder-trash-and-relink-service';
import type { IgnoreRulesLinkedIngestionInternal } from './domains/ignore-rules-and-linked-ingestion';
import type { ImportPlanningPrepareInternal } from './domains/import-planning-and-prepare-service';
import type { ExternalImportersCommitInternal } from './domains/external-importers-and-import-commit-service';
import type { ReconciliationManagedRefreshInternal } from './domains/reconciliation-and-managed-refresh-service';
import type { CatalogOpenRecoveryInternal } from './domains/catalog-open-recovery-and-ingestion-service';
import type { LibraryTransferCloseInternal } from './domains/library-transfer-and-close-service';
import type { OnlineAssetVideoInternal } from './domains/online-asset-and-video-service';

export interface LibraryServiceHost
  extends LibraryServiceState,
    LibraryService,
    WatcherBackupInternal,
    DurableOperationInternal,
    OperationHistoryInternal,
    PathDiscoveryInternal,
    ManagedFolderInternal,
    LinkedFolderDeleteInternal,
    NavigationDuplicatesInternal,
    FolderTreeProjectionInternal,
    ImageSequenceLinkedImportInternal,
    TagsCollectionsInternal,
    AssetMetadataInternal,
    AiPluginJobInternal,
    MediaJobDocumentThumbInternal,
    ImageThumbnailDimensionInternal,
    WebdavSyncInternal,
    AudioPaletteRawAdmissionInternal,
    VideoTranscodeRawDecodeInternal,
    ViewerArtifactCacheInternal,
    NetworkCacheReconciliationInternal,
    ThumbnailQueueProcessorInternal,
    BrowseSearchSmartCollectionInternal,
    AssetMoveCopyInternal,
    TextZipContentReplaceInternal,
    FolderTrashRelinkInternal,
    IgnoreRulesLinkedIngestionInternal,
    ImportPlanningPrepareInternal,
    ExternalImportersCommitInternal,
    ReconciliationManagedRefreshInternal,
    CatalogOpenRecoveryInternal,
    LibraryTransferCloseInternal,
    OnlineAssetVideoInternal {}
