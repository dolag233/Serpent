import type { WorkerRequest } from '../../shared/protocol/requests';
import type { WorkerResult } from '../../shared/protocol/responses';
import type { LibraryService } from '../library-service';

export async function executeOnlineWorkerCommand(
  libraryService: LibraryService,
  request: WorkerRequest,
  hooks: {
    scheduleMutationThumbnails: (libraryId: string, assetIds: string[]) => void;
    publishThumbnailReady?: (event: {
      type: 'asset.thumbnail.ready';
      libraryId: string;
      assetId: string;
      artifactId: string;
    }) => void;
  },
): Promise<WorkerResult | undefined> {
  const { command } = request;
  switch (command.type) {
    case 'online.asset.create': {
      const created = await libraryService.createOnlineAsset(command);
      hooks.scheduleMutationThumbnails(command.libraryId, [created.asset.assetId]);
      return {
        ok: true,
        type: 'online.asset.created',
        asset: created.asset,
        descriptor: created.descriptor,
      };
    }
    case 'online.asset.read': {
      const loaded = await libraryService.readOnlineAsset(command);
      return {
        ok: true,
        type: 'online.asset.read',
        assetId: loaded.assetId,
        descriptor: loaded.descriptor,
        isFallbackThumbnail: loaded.isFallbackThumbnail,
      };
    }
    case 'online.asset.update': {
      const updated = await libraryService.updateOnlineAsset(command);
      hooks.scheduleMutationThumbnails(command.libraryId, [updated.asset.assetId]);
      return {
        ok: true,
        type: 'online.asset.updated',
        asset: updated.asset,
        descriptor: updated.descriptor,
      };
    }
    case 'online.asset.refresh': {
      const refreshed = await libraryService.refreshOnlineAsset(command);
      if (command.refreshCover !== false) {
        hooks.scheduleMutationThumbnails(command.libraryId, [refreshed.asset.assetId]);
      }
      return {
        ok: true,
        type: 'online.asset.refreshed',
        asset: refreshed.asset,
        descriptor: refreshed.descriptor,
      };
    }
    case 'online.asset.download-video': {
      const converted = await libraryService.downloadOnlineVideo(command);
      hooks.scheduleMutationThumbnails(command.libraryId, [converted.asset.assetId]);
      return {
        ok: true,
        type: 'online.asset.video-downloaded',
        asset: converted.asset,
      };
    }
    case 'online.asset.save-frame': {
      const saved = await libraryService.saveOnlineVideoFrame(command);
      hooks.scheduleMutationThumbnails(command.libraryId, [saved.asset.assetId]);
      return {
        ok: true,
        type: 'online.asset.frame-saved',
        asset: saved.asset,
      };
    }
    case 'online.asset.set-cover': {
      const updated = await libraryService.setOnlineAssetCover(command);
      hooks.publishThumbnailReady?.({
        type: 'asset.thumbnail.ready',
        libraryId: command.libraryId,
        assetId: updated.asset.assetId,
        artifactId: updated.artifactId,
      });
      return {
        ok: true,
        type: 'online.asset.cover-updated',
        asset: updated.asset,
        artifactId: updated.artifactId,
      };
    }
    default:
      return undefined;
  }
}
