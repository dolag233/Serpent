/**
 * LibraryService → SyncLibraryPort 适配（Serpent-xffq）。
 *
 * SyncEngine 依赖的窄端口由这里绑定到真实 LibraryService 的方法，
 * 使同步编排层保持可单测而生产实现复用既有导入/修订/回收站管线。
 */

import type { LibraryService } from '../library-service';
import type { SyncLibraryPort } from './sync-engine';

export function createLibrarySyncPort(
  libraryService: LibraryService,
  assertActive?: () => void,
  wrapDiskIo?: <T>(work: () => Promise<T>) => Promise<T>,
): SyncLibraryPort {
  return {
    async syncSnapshot(libraryId) {
      const snapshot = await libraryService.syncSnapshot(libraryId, assertActive, wrapDiskIo);
      return {
        library: snapshot.library,
        assets: snapshot.assets.map((asset) => ({
          syncId: asset.syncId,
          assetId: asset.assetId,
          relativePath: asset.relativePath,
          contentHash: asset.contentHash,
          size: asset.size,
          modifiedAt: asset.modifiedAt,
          ...(asset.metadata === undefined ? {} : { metadata: asset.metadata }),
        })),
        missingAssets: snapshot.missingAssets,
      };
    },
    async readLocalAssetMetadata(libraryId, syncId) {
      return libraryService.readSyncAssetMetadata(libraryId, syncId);
    },
    async applyRemoteAssetMetadata(libraryId, syncId, metadata) {
      libraryService.applySyncAssetMetadata(libraryId, syncId, metadata);
    },
    async applySyncContentUpdate(libraryId, syncId, relativePath, body) {
      return libraryService.applySyncContentUpdate(libraryId, syncId, relativePath, body);
    },
    async applySyncRelocate(libraryId, syncId, relativePath) {
      libraryService.applySyncRelocate(libraryId, syncId, relativePath);
    },
    async applySyncRecycle(libraryId, syncId) {
      libraryService.applySyncRecycle(libraryId, syncId);
    },
    async applySyncConflictCopy(libraryId, relativePath, body, conflictName) {
      return libraryService.applySyncConflictCopy(libraryId, relativePath, body, conflictName);
    },
    async readSyncManifestCache(libraryId) {
      return libraryService.readSyncManifestCache(libraryId);
    },
    async writeSyncManifestCache(libraryId, manifestJson) {
      libraryService.writeSyncManifestCache(libraryId, manifestJson);
    },
    async readLocalAssetContent(libraryId, syncId) {
      const content = await libraryService.readSyncAssetContent(libraryId, syncId, wrapDiskIo);
      assertActive?.();
      if (!content) throw new Error(`Missing local sync asset: ${syncId}`);
      return content;
    },
    async readLibraryAiSettings(libraryId) {
      return libraryService.getLibraryAiSettings(libraryId);
    },
    async applyRemoteLibraryAiSettings(libraryId, settings) {
      libraryService.applySyncLibraryAiSettings(libraryId, settings);
    },
  };
}
