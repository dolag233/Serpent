import { createPublicError } from '../shared/protocol/errors';
import type { WorkerCommand } from '../shared/protocol/requests';
import type { WorkerResult } from '../shared/protocol/responses';
import type { LibraryService } from './library-service';

/**
 * Read-only Worker commands available through the Automation Gateway. Keep
 * this list intentionally small: adding a command requires Registry metadata,
 * Gateway tests and an explicit side-effect review.
 */
export const AUTOMATION_READ_ONLY_WORKER_COMMAND_TYPES = [
  'library.list',
  'library.change-sequence',
  'library.recovery-report',
  'library.navigation-summary',
  'history.status',
  'folder.list',
  'folder.find-duplicates',
  'folder.list-trashed',
  'linked-folder.list',
  'linked-folder.rules.get',
  'ignore.list',
  'ignore.gitignore.get',
  'ignore.gitignore.preview',
  'sync.asset-card-status',
  'asset.list',
  'asset.metadata.get',
  'asset.extracted-metadata.get',
  'asset.extracted-metadata.get-many',
  'asset.sequence.frames',
  'asset.search',
  'asset.list-trash',
  'asset.restore-preview',
  'asset.relink-batch.preview',
  'asset.palette.aggregate-recent',
  'asset.content.read',
  'asset.text.read',
  'asset.zip.list',
  'asset.zip.read-entry',
  'online.asset.read',
  'model.resolve-companions',
  'model.materials.get',
  'automation.file-operation-plan',
  'automation.file-import-plan',
  'tag.list',
  'tag.cooccurrence',
  'collection.list',
  'collection.assets.memberships',
  'collection.assets.list',
  'smart-collection.list',
  'smart-collection.execute',
  'media.get-thumbnail-artifact',
  'media.list-jobs',
  'ai.status',
  'ai.content.get',
] as const satisfies readonly WorkerCommand['type'][];

export type AutomationReadOnlyWorkerCommandType =
  (typeof AUTOMATION_READ_ONLY_WORKER_COMMAND_TYPES)[number];

const commandTypes = new Set<WorkerCommand['type']>(AUTOMATION_READ_ONLY_WORKER_COMMAND_TYPES);

export function isAutomationReadOnlyWorkerCommand(
  command: WorkerCommand,
): command is Extract<WorkerCommand, { type: AutomationReadOnlyWorkerCommandType }> {
  return commandTypes.has(command.type);
}

/**
 * This path deliberately does not call scheduleThumbnailScene, enqueue jobs,
 * start watchers or close a library. The desktop dispatch retains those
 * behaviors; automation reads must not mutate the library as a side effect.
 */
export async function executeAutomationReadOnlyWorkerCommand(
  libraryService: LibraryService,
  command: WorkerCommand,
): Promise<WorkerResult | undefined> {
  if (!isAutomationReadOnlyWorkerCommand(command)) return undefined;

  switch (command.type) {
    case 'library.list':
      return { ok: true, type: 'library.list', libraries: libraryService.listLibraries() };
    case 'library.change-sequence':
      return {
        ok: true,
        type: 'library.change-sequence',
        libraryId: command.libraryId,
        changeSequence: libraryService.getChangeSequence(command.libraryId),
      };
    case 'library.recovery-report':
      return {
        ok: true,
        type: 'library.recovery-report',
        reportPath: libraryService.getRecoveryReportPath(command.libraryId),
      };
    case 'library.navigation-summary':
      return {
        ok: true,
        type: 'library.navigation-summary',
        summary: await libraryService.getLibraryNavigationSummaryAsync({
          libraryId: command.libraryId,
          showIgnored: command.showIgnored === true,
          includeTrashedFolders: command.includeTrashedFolders === true,
        }),
      };
    case 'history.status':
      return {
        ok: true,
        type: 'history.status',
        status: libraryService.getOperationHistoryStatus(command.libraryId),
      };
    case 'folder.list':
      return {
        ok: true,
        type: 'folder.list',
        folders: libraryService.listManagedFolders(command.libraryId, command.showIgnored === true),
      };
    case 'folder.find-duplicates': {
      const result = await libraryService.findDuplicateAssetsAsync({
        libraryId: command.libraryId,
        folderId: command.folderId,
        showIgnored: command.showIgnored === true,
      });
      return {
        ok: true,
        type: 'folder.duplicates',
        ...result,
      };
    }
    case 'folder.list-trashed':
      return {
        ok: true,
        type: 'folder.list-trashed',
        folders: libraryService.listTrashedFolders(command.libraryId),
      };
    case 'linked-folder.list':
      return {
        ok: true,
        type: 'linked-folder.list',
        folders: await libraryService.listLinkedFoldersAsync(command.libraryId),
      };
    case 'linked-folder.rules.get':
      return {
        ok: true,
        type: 'linked-folder.rules',
        rules: libraryService.getLinkedFolderRules(command),
      };
    case 'ignore.list':
      return {
        ok: true,
        type: 'ignore.list',
        paths: libraryService.listIgnoredPaths(command.libraryId),
      };
    case 'ignore.gitignore.get':
      return {
        ok: true,
        type: 'ignore.gitignore',
        content: libraryService.getGitignore(command.libraryId).content,
      };
    case 'ignore.gitignore.preview':
      return {
        ok: true,
        type: 'ignore.gitignore.preview',
        preview: libraryService.previewGitignore(command.libraryId, command.content),
      };
    case 'sync.asset-card-status':
      if (!libraryService.isLibraryOpen(command.libraryId)) {
        return { ok: true, type: 'sync.asset-card-status', statuses: [] };
      }
      return {
        ok: true,
        type: 'sync.asset-card-status',
        statuses: libraryService.listSyncCardStatuses(command.libraryId, command.assetIds),
      };
    case 'asset.list':
      return listOrOrderAssets(libraryService, command);
    case 'asset.metadata.get':
      return {
        ok: true,
        type: 'asset.metadata.got',
        metadata: libraryService.getAssetMetadata(command),
      };
    case 'asset.extracted-metadata.get':
      return {
        ok: true,
        type: 'asset.extracted-metadata.got',
        result: libraryService.getExtractedMetadata(command),
      };
    case 'asset.extracted-metadata.get-many':
      return {
        ok: true,
        type: 'asset.extracted-metadata.got-many',
        items: libraryService.getExtractedMetadataMany(command),
      };
    case 'asset.sequence.frames': {
      const seq = libraryService.listImageSequenceFrames(command);
      return {
        ok: true,
        type: 'asset.sequence.frames',
        assetId: seq.assetId,
        sequenceId: seq.sequenceId,
        fps: seq.fps,
        frames: seq.frames,
      };
    }
    case 'asset.search': {
      const result = libraryService.searchAssets({
        libraryId: command.libraryId,
        query: command.query,
        filters: command.filters ?? null,
        scope: command.scope ?? null,
        sort: command.sort ?? null,
        scopeMode: command.scopeMode ?? false,
        showIgnored: command.showIgnored === true,
        limit: command.scopeMode ? null : (command.limit ?? 50),
        offset: command.scopeMode ? 0 : (command.offset ?? 0),
      });
      return {
        ok: true,
        type: 'asset.search.result',
        items: result.items,
        total: result.total,
        offset: result.offset,
        snippets: result.snippets,
      };
    }
    case 'asset.list-trash':
      return {
        ok: true,
        type: 'asset.list-trash',
        assets: libraryService.listTrash(command.libraryId),
      };
    case 'asset.restore-preview':
      return {
        ok: true,
        type: 'asset.restore-previewed',
        ...libraryService.previewRestoreAssets(command),
      };
    case 'asset.relink-batch.preview':
      return {
        ok: true,
        type: 'asset.relink-batch.preview',
        ...libraryService.relinkBatchPreview(command),
      };
    case 'asset.palette.aggregate-recent':
      return {
        ok: true,
        type: 'asset.palette.aggregated-recent',
        ...libraryService.aggregateRecentAssetPalette(command),
      };
    case 'asset.content.read':
      return {
        ok: true,
        type: 'asset.content.read',
        ...libraryService.readManagedAssetContent(command),
      };
    case 'asset.text.read':
      return {
        ok: true,
        type: 'asset.text.read',
        ...libraryService.readTextAsset(command),
      };
    case 'asset.zip.list': {
      const result = await libraryService.listZipEntries(command);
      return { ok: true, type: 'asset.zip.listed', ...result };
    }
    case 'asset.zip.read-entry': {
      const result = await libraryService.readZipEntry(command);
      return { ok: true, type: 'asset.zip.entry', ...result };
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
    case 'model.resolve-companions':
      return {
        ok: true,
        type: 'model.companions',
        assetId: command.assetId,
        companions: libraryService.resolveModelCompanions(command),
      };
    case 'model.materials.get':
      return {
        ok: true,
        type: 'model.materials.resolved',
        assetId: command.assetId,
        materials: libraryService.getModelMaterials({
          libraryId: command.libraryId,
          assetId: command.assetId,
        }),
      };
    case 'automation.file-operation-plan':
      return {
        ok: true,
        type: 'automation.file-operation-planned',
        ...libraryService.previewAutomationFileOperation(command),
      };
    case 'automation.file-import-plan':
      return {
        ok: true,
        type: 'automation.file-import-planned',
        plan: libraryService.previewAutomationImport(command),
      };
    case 'tag.list':
      return { ok: true, type: 'tag.list', tags: libraryService.listTags(command.libraryId) };
    case 'tag.cooccurrence':
      return {
        ok: true,
        type: 'tag.cooccurrence',
        graph: libraryService.getTagCooccurrenceGraph(command),
      };
    case 'collection.list':
      return {
        ok: true,
        type: 'collection.list',
        collections: libraryService.listCollections(command.libraryId),
      };
    case 'collection.assets.memberships':
      return {
        ok: true,
        type: 'collection.assets.memberships',
        memberships: libraryService.listAssetCollectionMemberships(command),
      };
    case 'collection.assets.list':
      return {
        ok: true,
        type: 'collection.assets.list',
        assets: libraryService.listCollectionAssets(command),
      };
    case 'smart-collection.list':
      return {
        ok: true,
        type: 'smart-collection.list',
        collections: libraryService.listSmartCollections(command.libraryId),
      };
    case 'smart-collection.execute': {
      const result = libraryService.executeSmartCollection(command);
      return {
        ok: true,
        type: 'smart-collection.executed',
        items: result.items,
        total: result.total,
        offset: result.offset,
      };
    }
    case 'media.get-thumbnail-artifact': {
      const info = libraryService.getThumbnailArtifact(command.libraryId, command.assetId);
      if (!info) return { ok: false, error: createPublicError('ASSET_NOT_FOUND') };
      return {
        ok: true,
        type: 'media.thumbnail-artifact',
        artifactId: info.artifactId,
        filePath: info.filePath,
        width: info.width,
        height: info.height,
      };
    }
    case 'media.list-jobs':
      return {
        ok: true,
        type: 'media.jobs.listed',
        libraryId: command.libraryId,
        ...libraryService.listMediaJobs(command.libraryId),
      };
    case 'ai.status':
      return {
        ok: true,
        type: 'ai.jobs.status',
        libraryId: command.libraryId,
        ...libraryService.getAiJobStatus(command.libraryId, command.jobIds),
      };
    case 'ai.content.get': {
      const rows = libraryService.getAiContent(command.libraryId, command.assetId);
      const tags = libraryService.listAiTagNames(command.libraryId, command.assetId);
      let description: string | null = null;
      let rating: number | null = null;
      let modelVersion: string | null = null;
      for (const row of rows) {
        modelVersion = row.modelVersion;
        if (row.fieldName === 'description') description = row.value;
        if (row.fieldName === 'rating') {
          const parsed = Number.parseInt(row.value, 10);
          if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 5) {
            rating = parsed;
          }
        }
      }
      if (!modelVersion) {
        modelVersion = libraryService.getAiTagModelVersion(command.libraryId, command.assetId);
      }
      return {
        ok: true,
        type: 'ai.content.got',
        assetId: command.assetId,
        description,
        tags,
        rating,
        modelVersion,
      };
    }
  }
}

/** Both ordinary and gateway requests must use the same catalog order. */
export function listOrOrderAssets(
  libraryService: LibraryService,
  command: Extract<WorkerCommand, { type: 'asset.list' }>,
): WorkerResult {
  const { orderOnly, assetIds, libraryId } = command;
  if (orderOnly && assetIds) {
    const result = libraryService.searchAssets({ libraryId, selectedIds: assetIds, idsOnly: true, sort: orderOnly, showIgnored: command.showIgnored });
    return { ok: true, type: 'asset.list', assets: [], orderedIds: result.assetIds ?? [] };
  }
  return { ok: true, type: 'asset.list', assets: libraryService.listAssets(command) };
}
