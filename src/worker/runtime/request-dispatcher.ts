import type { ParentPort } from 'electron';

import type {
  WorkerCommand,
  WorkerRequest,
} from '../../shared/protocol/requests';
import type { WorkerResult } from '../../shared/protocol/responses';
import type { AiJobAbortRegistry } from '../ai/job-abort-registry';
import type { ProviderConcurrencyLimiter } from '../ai/provider-concurrency-limiter';
import { dispatchAutomationReadOnlyRequest } from '../automation-readonly-dispatch';
import {
  boundedWriteLibraryId,
  executeBoundedWriteWorkerCommand,
} from '../bounded-write-command';
import { runWithVerifiedDestructiveBackup } from '../destructive-backup';
import { executeAiWorkerCommand, type AiAnalysisControls } from '../handlers/ai';
import { executeAssetIngestionWorkerCommand } from '../handlers/asset-ingestion';
import { executeAssetMutationWorkerCommand } from '../handlers/asset-mutations';
import { executeAssetQueryWorkerCommand } from '../handlers/asset-query';
import { executeBrowseSessionWorkerCommand } from '../handlers/browse-session';
import { executeCollectionWorkerCommand } from '../handlers/collections';
import { executeExtensionWorkerCommand } from '../handlers/extension';
import { executeFolderWorkerCommand } from '../handlers/folders';
import { executeIgnoreWorkerCommand } from '../handlers/ignore';
import { executeLibraryIdentityWorkerCommand } from '../handlers/library-identity';
import { executeLibraryLifecycleWorkerCommand } from '../handlers/library-lifecycle';
import { executeLibraryTransferWorkerCommand } from '../handlers/library-transfer';
import { executeLinkedFolderWorkerCommand } from '../handlers/linked-folders';
import { executeMediaGenerationWorkerCommand } from '../handlers/media-generation';
import { executeMediaJobWorkerCommand } from '../handlers/media-jobs';
import { executeMediaPathWorkerCommand } from '../handlers/media-paths';
import { executeOnlineWorkerCommand } from '../handlers/online';
import { executePluginJobWorkerCommand } from '../handlers/plugin-jobs';
import {
  closeSemanticIndexWorkerLibrary,
  executeSemanticIndexWorkerCommand,
  reserveSemanticDeleteCleanup,
  semanticPermanentDeleteCandidates,
  withSemanticDeleteCleanupStatus,
} from '../handlers/semantic-index';
import { executeSmartCollectionWorkerCommand } from '../handlers/smart-collections';
import { executeSyncWorkerCommand } from '../handlers/sync';
import { executeTagWorkerCommand } from '../handlers/tags';
import { executeVisibleWindowWorkerCommand } from '../handlers/visible-window';
import type { InteractiveScheduler } from '../interactive-scheduler';
import type { LibraryGenerationRegistry } from '../library-generation';
import { stopOutgoingLibrariesForOpen } from '../library-open-stop';
import {
  hasIdleForegroundImageSlot,
  LibraryServiceError,
  type LibraryService,
} from '../library-service';
import { DEFAULT_LIBRARY_WRITE_LEASE_RETRY_INTERVAL_MS } from '../library-write-coordinator';
import type { LatestSearchRequestCoordinator } from '../search-request-coordinator';
import type { AiProgressEvent } from '../../shared/protocol/responses';
import type { WorkerMainRenderAndPluginBridge } from './main-render-and-plugin-bridge';
import type { WorkerMediaQueueScheduler } from './media-queue-scheduler';

function destructiveBackupLibraryId(command: WorkerCommand): string | undefined {
  switch (command.type) {
    case 'asset.delete-permanent':
    case 'asset.delete-from-disk':
    case 'asset.delete-linked':
    case 'asset.purge-trash':
    case 'folder.delete-from-disk':
    case 'folder.delete-empty':
    case 'linked-folder.remove':
    case 'linked-folder.delete-subtree':
      return command.libraryId;
    default:
      return undefined;
  }
}

/** The library whose write lease this command acquires, if it acquires one. */
function writeLeaseLibraryId(command: WorkerCommand): string | undefined {
  switch (command.type) {
    case 'history.group.begin':
    case 'history.group.complete':
    case 'history.undo':
    case 'history.redo':
    case 'selection.trash':
    case 'linked-folder.create-directory':
    case 'linked-folder.rename-directory':
      return command.libraryId;
    default:
      return destructiveBackupLibraryId(command) ?? boundedWriteLibraryId(command);
  }
}

function withSemanticDeleteResult(
  service: LibraryService,
  command: WorkerCommand,
  candidates: readonly string[],
  result: WorkerResult,
): WorkerResult {
  const libraryId = 'libraryId' in command ? command.libraryId : undefined;
  if (!libraryId) return result;
  return withSemanticDeleteCleanupStatus(service, libraryId, candidates, result);
}

function assertNever(value: never): never {
  throw new Error(`Unhandled Worker command: ${String(value)}`);
}

/**
 * Command Dispatcher & Transaction Decorator orchestrating semantic-index pre-routing,
 * automation read-only fast-path, verified destructive backups, per-library writer
 * leases, and exhaustive routing to domain handlers under `src/worker/handlers/*`.
 */
export function createWorkerRequestDispatcher(deps: {
  parentPort: ParentPort;
  libraryService: LibraryService;
  mainBridge: WorkerMainRenderAndPluginBridge;
  mediaScheduler: WorkerMediaQueueScheduler;
  interactiveScheduler: InteractiveScheduler;
  libraryGenerationRegistry: LibraryGenerationRegistry;
  latestAssetSearchRequests: LatestSearchRequestCoordinator;
  aiJobAbortRegistry: AiJobAbortRegistry;
  aiProcessBatchAbortControllers: Map<string, AbortController>;
  providerConcurrencyLimiter: ProviderConcurrencyLimiter;
  analysisControls: Map<string, AiAnalysisControls>;
  publishAiProgress: (
    libraryId: string,
    changed?:
      | NonNullable<AiProgressEvent['changedJobs']>[number]
      | NonNullable<AiProgressEvent['changedJobs']>,
  ) => void;
}) {
  const { libraryService, mediaScheduler, parentPort } = deps;

  function recordPermanentDeleteBarrier(input: {
    affectedCount: number;
    affectedEntities?: readonly string[];
    commandId: string;
    labelKey: string;
    libraryId: string;
    reason: string;
    historyContext?: WorkerRequest['historyContext'];
  }): void {
    if (input.affectedCount <= 0) return;
    libraryService.recordOperationHistoryBarrier({
      libraryId: input.libraryId,
      source: input.historyContext?.source ?? 'desktop',
      sourceReference: input.historyContext?.sourceReference ?? null,
      commandId: input.commandId,
      labelKey: input.labelKey,
      reason: input.reason,
      affectedCount: input.affectedCount,
      affectedEntities: input.affectedEntities,
    });
  }

  async function handleRequestWithoutWriteLease(
    request: WorkerRequest,
  ): Promise<WorkerResult> {
    switch (request.command.type) {
      case 'library.list':
      case 'library.change-sequence':
      case 'history.status':
      case 'history.group.begin':
      case 'history.group.complete':
      case 'history.undo':
      case 'history.redo':
      case 'library.create':
      case 'library.recovery-report':
      case 'library.inspect-eagle':
      case 'library.open-eagle':
      case 'library.inspect-billfish':
      case 'library.open-billfish':
      case 'library.navigation-summary': {
        const result = await executeLibraryIdentityWorkerCommand(
          libraryService,
          request,
        );
        if (result === undefined) {
          throw new Error(
            `Unhandled library identity command: ${request.command.type}`,
          );
        }
        return result;
      }
      case 'sync.probe':
      case 'sync.preview':
      case 'sync.run':
      case 'sync.poll-remote':
      case 'sync.asset-card-status':
      case 'sync.list-remote-libraries':
      case 'sync.open-remote-library':
      case 'sync.cancel-open-remote-library': {
        const result = await executeSyncWorkerCommand(
          libraryService,
          parentPort,
          request,
          {
            runWithoutAdmission: (requestId, work) =>
              deps.interactiveScheduler.runWithoutAdmission(requestId, work),
          },
        );
        if (result === undefined) {
          throw new Error(`Unhandled sync command: ${request.command.type}`);
        }
        return result;
      }
      case 'library.open':
      case 'library.close':
      case 'library.rename':
      case 'library.delete-from-disk':
      case 'system.cleanup-pending-deletions': {
        const result = await executeLibraryLifecycleWorkerCommand(
          libraryService,
          request,
          {
            prepareForOpen: async () => {
              const stopped = stopOutgoingLibrariesForOpen({
                openLibraryIds: libraryService.listOpenLibraryIds(),
                cancelQueuedJobs: false,
                stopper: {
                  stopScheduling: (outgoingLibraryId) => {
                    mediaScheduler.stopSchedulingOnlyForOutgoingLibrary(
                      outgoingLibraryId,
                    );
                  },
                  cancelQueuedJobs: (outgoingLibraryId) => {
                    libraryService.cancelJobs(outgoingLibraryId);
                  },
                  dropQueuedViewportHints: (outgoingLibraryId) => {
                    deps.interactiveScheduler.cancelQueuedViewportHintsForLibrary(
                      outgoingLibraryId,
                    );
                  },
                  abortAiJobs: (outgoingLibraryId) => {
                    deps.aiJobAbortRegistry.abort(outgoingLibraryId);
                  },
                  publishAiProgress: deps.publishAiProgress,
                },
              });
              if (stopped.length > 0) {
                await Promise.all(
                  stopped.map((outgoingLibraryId) =>
                    deps.aiJobAbortRegistry.drain(outgoingLibraryId, 1_500)),
                );
              }
            },
            stopAutomaticWork: mediaScheduler.stopAutomaticWorkForLibrary,
            drainAutomaticWork: (closingLibraryId) =>
              deps.aiJobAbortRegistry.drain(closingLibraryId, 1_500),
          },
        );
        if (result === undefined) {
          throw new Error(
            `Unhandled library lifecycle command: ${request.command.type}`,
          );
        }
        return result;
      }
      case 'folder.create':
        throw new Error(
          'Bounded folder.create write was not dispatched through its transaction fence.',
        );
      case 'appearance.set':
        throw new Error(
          'Bounded appearance.set write was not dispatched through its transaction fence.',
        );
      case 'folder.cover.set':
        throw new Error(
          'Bounded folder.cover.set write was not dispatched through its transaction fence.',
        );
      case 'folder.cover.clear':
        throw new Error(
          'Bounded folder.cover.clear write was not dispatched through its transaction fence.',
        );
      case 'folder.cover.set-asset':
        throw new Error(
          'Bounded folder.cover.set-asset write was not dispatched through its transaction fence.',
        );
      case 'folder.cover.resolve': {
        const resolved = libraryService.resolveFolderCustomCover(request.command);
        if (!resolved) throw new LibraryServiceError('FOLDER_NOT_FOUND');
        return {
          ok: true,
          type: 'folder.cover.resolved',
          absolutePath: resolved.absolutePath,
          mimeType: resolved.mimeType,
        };
      }
      case 'folder.rename':
      case 'folder.clone':
      case 'folder.move':
      case 'folder.get-path':
      case 'folder.list':
      case 'folder.browse-entries':
      case 'folder.filtered-counts':
      case 'folder.entries':
      case 'folder.indexed-bytes':
      case 'folder.find-duplicates':
      case 'folder.list-trashed':
      case 'folder.restore-trashed':
      case 'folder.trash':
      case 'folder.delete-from-disk':
      case 'folder.delete-empty': {
        const result = await executeFolderWorkerCommand(
          libraryService,
          request,
          {
            scheduleCoverThumbnails: (libraryId, assetIds, maxIds) => {
              mediaScheduler.scheduleThumbnailScene(
                libraryId,
                'cover',
                assetIds,
                maxIds,
              );
            },
            recordPermanentDeleteBarrier,
          },
        );
        if (result === undefined) {
          throw new Error(`Unhandled folder command: ${request.command.type}`);
        }
        return result;
      }
      case 'linked-folder.remove':
      case 'linked-folder.delete-subtree':
      case 'linked-folder.create-directory':
      case 'linked-folder.rename-directory':
      case 'linked-folder.list':
      case 'linked-folder.relink':
      case 'linked-folder.relink-batch.apply':
      case 'linked-folder.rules.get':
      case 'linked-folder.rules.set':
      case 'linked-folder.assets.copy':
      case 'linked-folder.convert':
      case 'linked-folder.move-managed': {
        const result = await executeLinkedFolderWorkerCommand(
          libraryService,
          request,
          {
            scheduleThumbnails: (libraryId, scene, assetIds) => {
              mediaScheduler.scheduleThumbnailScene(libraryId, scene, assetIds);
            },
            recordPermanentDeleteBarrier,
          },
        );
        if (result === undefined) {
          throw new Error(
            `Unhandled linked-folder command: ${request.command.type}`,
          );
        }
        return result;
      }
      case 'asset.list':
      case 'asset.sequence.create':
      case 'asset.sequence.dissolve':
      case 'asset.sequence.dissolve-batch':
      case 'asset.sequence.set-fps':
      case 'asset.import.probe-sequences':
      case 'asset.import.prepare':
      case 'asset.import-eagle':
      case 'asset.import-billfish':
      case 'asset.import.resolve':
      case 'asset.import.skip-source-failure':
      case 'asset.import.abandon':
      case 'asset.import.space-resolve':
      case 'asset.import.undo':
      case 'asset.refresh':
      case 'asset.import-linked': {
        const result = await executeAssetIngestionWorkerCommand(
          libraryService,
          request,
          {
            scheduleThumbnails: (libraryId, scene, assetIds) => {
              mediaScheduler.scheduleThumbnailScene(libraryId, scene, assetIds);
            },
            withMediaSchedulingSuspended:
              mediaScheduler.withMediaSchedulingSuspended,
          },
        );
        if (result === undefined) {
          throw new Error(
            `Unhandled asset ingestion command: ${request.command.type}`,
          );
        }
        return result;
      }
      case 'ignore.list':
      case 'ignore.gitignore.get':
      case 'ignore.gitignore.preview':
      case 'ignore.gitignore.set':
      case 'ignore.set': {
        const result = executeIgnoreWorkerCommand(libraryService, request, {
          scheduleRefreshThumbnails: (libraryId) => {
            mediaScheduler.scheduleThumbnailScene(libraryId, 'refresh');
          },
        });
        if (result === undefined) {
          throw new Error(`Unhandled ignore command: ${request.command.type}`);
        }
        return result;
      }
      case 'tag.list':
      case 'tag.create':
      case 'tag.rename':
      case 'tag.delete':
      case 'tag.delete-many':
      case 'tag.merge':
      case 'tag.cooccurrence':
      case 'tag.assign':
      case 'tag.remove': {
        const result = executeTagWorkerCommand(libraryService, request);
        if (result === undefined) {
          throw new Error(`Unhandled tag command: ${request.command.type}`);
        }
        return result;
      }
      case 'collection.list':
      case 'collection.create':
      case 'collection.update':
      case 'collection.reorder':
      case 'collection.delete':
      case 'collection.assets.add':
      case 'collection.assets.remove':
      case 'collection.assets.reorder':
      case 'collection.assets.list':
      case 'collection.assets.memberships': {
        const result = executeCollectionWorkerCommand(libraryService, request);
        if (result === undefined) {
          throw new Error(
            `Unhandled collection command: ${request.command.type}`,
          );
        }
        return result;
      }
      case 'asset.metadata.get':
      case 'asset.extracted-metadata.get':
      case 'asset.color-space.set':
      case 'asset.metadata.set':
      case 'asset.metadata.set-many':
      case 'asset.metadata.backfill':
      case 'asset.rating.set':
      case 'asset.search': {
        const result = await executeAssetQueryWorkerCommand(
          libraryService,
          request,
          {
            shouldYieldForSearchCoalescing: (libraryId) =>
              mediaScheduler.startupBurstGates.isBrowseServed(libraryId),
            isLatestSearchRequest: (libraryId, laneKey, requestId) =>
              deps.latestAssetSearchRequests.isLatest(
                libraryId,
                laneKey,
                requestId,
              ),
          },
        );
        if (result === undefined) {
          throw new Error(
            `Unhandled asset query command: ${request.command.type}`,
          );
        }
        return result;
      }
      case 'browse.session.open':
      case 'browse.session.page':
      case 'browse.session.ids':
      case 'browse.session.close': {
        const result = executeBrowseSessionWorkerCommand(
          libraryService,
          (libraryId) => deps.libraryGenerationRegistry.current(libraryId) ?? 0,
          request,
        );
        if (result === undefined) {
          throw new Error(
            `Unhandled browse session command: ${request.command.type}`,
          );
        }
        return result;
      }
      case 'smart-collection.list':
      case 'smart-collection.create':
      case 'smart-collection.update':
      case 'smart-collection.delete':
      case 'smart-collection.execute': {
        const result = executeSmartCollectionWorkerCommand(
          libraryService,
          request,
        );
        if (result === undefined) {
          throw new Error(
            `Unhandled smart-collection command: ${request.command.type}`,
          );
        }
        return result;
      }
      case 'asset.trash':
      case 'asset.content.replace':
      case 'asset.content.stage':
      case 'asset.content.replace-batch':
      case 'asset.content.read':
      case 'asset.restore':
      case 'asset.restore-preview':
      case 'asset.move':
      case 'asset.move-undo':
      case 'asset.trash-undo':
      case 'asset.copy':
      case 'asset.copy-undo':
      case 'asset.rename-file':
      case 'asset.rename-files':
      case 'asset.restore-if-original-vacant':
      case 'asset.palette.aggregate-recent':
      case 'asset.zip.list':
      case 'asset.zip.read-entry':
      case 'asset.text.read':
      case 'asset.text.create':
      case 'asset.text.save':
      case 'asset.delete-permanent':
      case 'asset.delete-from-disk':
      case 'asset.delete-linked':
      case 'asset.list-trash':
      case 'asset.purge-trash':
      case 'asset.relink':
      case 'asset.recovery-probe':
      case 'asset.relink-batch.preview':
      case 'asset.relink-batch.apply':
      case 'asset.delete-cancel': {
        const result = await executeAssetMutationWorkerCommand(
          libraryService,
          request,
          {
            scheduleThumbnails: (libraryId, scene, assetIds) => {
              mediaScheduler.scheduleThumbnailScene(libraryId, scene, assetIds);
            },
            recordPermanentDeleteBarrier,
          },
        );
        if (result === undefined) {
          throw new Error(
            `Unhandled asset mutation command: ${request.command.type}`,
          );
        }
        return result;
      }
      case 'extension.save-from-url':
      case 'extension.save-from-file':
      case 'extension.save-segmented-video':
      case 'extension.cancel-segmented-video': {
        const result = await executeExtensionWorkerCommand(
          libraryService,
          request,
          {
            scheduleMutationThumbnails: (libraryId, assetIds) => {
              mediaScheduler.scheduleThumbnailScene(
                libraryId,
                'mutation',
                assetIds,
              );
            },
            emitAssetsImported: (event) => {
              parentPort.postMessage(event);
            },
          },
        );
        if (result === undefined) {
          throw new Error(
            `Unhandled extension command: ${request.command.type}`,
          );
        }
        return result;
      }
      case 'online.asset.create':
      case 'online.asset.read':
      case 'online.asset.update':
      case 'online.asset.refresh':
      case 'online.asset.download-video':
      case 'online.asset.save-frame':
      case 'online.asset.set-cover': {
        const result = await executeOnlineWorkerCommand(
          libraryService,
          request,
          {
            scheduleMutationThumbnails: (libraryId, assetIds) => {
              mediaScheduler.scheduleThumbnailScene(
                libraryId,
                'mutation',
                assetIds,
              );
            },
            publishThumbnailReady: (event) => {
              mediaScheduler.thumbnailCompletionFanout.publishImmediate(event);
            },
          },
        );
        if (result === undefined) {
          throw new Error(
            `Unhandled online asset command: ${request.command.type}`,
          );
        }
        return result;
      }
      case 'library.export':
      case 'library.export-cancel':
      case 'library.import-folder':
      case 'library.import-zip':
      case 'library.import-cancel':
      case 'library.import-validate': {
        const result = await executeLibraryTransferWorkerCommand(
          libraryService,
          request,
        );
        if (result === undefined) {
          throw new Error(
            `Unhandled library transfer command: ${request.command.type}`,
          );
        }
        return result;
      }
      case 'asset.analyze':
      case 'ai.content.get':
      case 'ai.configure':
      case 'ai.test-connection':
      case 'ai.enqueue-analysis':
      case 'ai.pending-assets.request':
      case 'ai.process-queue':
      case 'ai.set-concurrency-limit':
      case 'ai.clear-content':
      case 'ai.pause-jobs':
      case 'ai.resume-jobs':
      case 'ai.cancel-jobs':
      case 'ai.retry-jobs':
      case 'ai.status':
      case 'ai.library-settings.get':
      case 'ai.library-settings.set': {
        const result = await executeAiWorkerCommand(libraryService, request, {
          analysisControls: deps.analysisControls,
          publishAiProgress: deps.publishAiProgress,
          aiJobAbortRegistry: deps.aiJobAbortRegistry,
          providerConcurrencyLimiter: deps.providerConcurrencyLimiter,
          aiProcessBatchAbortControllers: deps.aiProcessBatchAbortControllers,
          parentPort,
          runWithoutAdmission: (requestId, work) =>
            deps.interactiveScheduler.runWithoutAdmission(requestId, work),
          runWithCommitAdmission: (commitRequestId, libraryId, work) =>
            deps.interactiveScheduler.schedule(
              {
                requestId: commitRequestId,
                lane: 'background-secondary',
                label: 'ai.process-queue-step',
                libraryId,
              },
              work,
            ),
        });
        if (result === undefined) {
          throw new Error(`Unhandled AI command: ${request.command.type}`);
        }
        return result;
      }
      case 'media.generate-thumbnail':
      case 'media.retry-artifact':
      case 'media.regenerate-thumbnails': {
        const result = await executeMediaGenerationWorkerCommand(
          libraryService,
          request,
          {
            writePluginMediaArtifact: deps.mainBridge.writePluginMediaArtifact,
            scheduleThumbnails: (libraryId, scene, assetIds, options) => {
              mediaScheduler.scheduleThumbnailScene(
                libraryId,
                scene,
                assetIds,
                undefined,
                options,
              );
            },
            publishThumbnailReady: (event) => {
              mediaScheduler.thumbnailCompletionFanout.publishImmediate(event);
            },
            scheduleSecondaryMediaQueue:
              mediaScheduler.scheduleSecondaryMediaQueue,
          },
        );
        if (result === undefined) {
          throw new Error(
            `Unhandled media generation command: ${request.command.type}`,
          );
        }
        return result;
      }
      case 'model.convert-fbx':
      case 'model.materials.get':
      case 'model.materials.set':
      case 'model.materials.reset':
      case 'media.get-artifact-path':
      case 'media.get-artifact-paths':
      case 'media.get-source-path':
      case 'media.get-thumbnail-artifact':
      case 'media.get-preview-artifact':
      case 'media.get-asset-path':
      case 'model.resolve-companions':
      case 'media.get-asset-paths':
      case 'media.get-asset-drag-infos':
      case 'media.resolve-asset-paths':
      case 'asset.custom-cover.set':
      case 'asset.custom-cover.clear': {
        const result = await executeMediaPathWorkerCommand(
          libraryService,
          request,
          {
            writePluginMediaArtifact: deps.mainBridge.writePluginMediaArtifact,
            scheduleThumbnails: (
              libraryId,
              scene,
              assetIds,
              maxIds,
              options,
            ) => {
              mediaScheduler.scheduleThumbnailScene(
                libraryId,
                scene,
                assetIds,
                maxIds,
                options,
              );
            },
            mutationPendingFor: (libraryId) =>
              deps.interactiveScheduler.mutationPendingFor(libraryId),
            publishThumbnailReady: (event) => {
              mediaScheduler.thumbnailCompletionFanout.publishImmediate(event);
            },
          },
        );
        if (result === undefined) {
          throw new Error(
            `Unhandled media path command: ${request.command.type}`,
          );
        }
        return result;
      }
      case 'asset.thumbnail.visible-window': {
        const result = executeVisibleWindowWorkerCommand(
          libraryService,
          request,
          {
            startupThumbnailVisibleWindows:
              mediaScheduler.startupThumbnailVisibleWindows,
            deferredStartupThumbnailGenerations:
              mediaScheduler.deferredStartupThumbnailGenerations,
            startDeferredStartupThumbnailScene:
              mediaScheduler.startDeferredStartupThumbnailScene,
            viewportPriorityOverlay: mediaScheduler.viewportPriorityOverlay,
            currentLibraryGeneration: (libraryId) =>
              deps.libraryGenerationRegistry.current(libraryId),
            lastVisibleWindowKeyByLibrary:
              mediaScheduler.lastVisibleWindowKeyByLibrary,
            lastVisibleWindowAssetIdsByLibrary:
              mediaScheduler.lastVisibleWindowAssetIdsByLibrary,
            lastViewportVisibleChangeAtMs:
              mediaScheduler.lastViewportVisibleChangeAtMs,
            lastViewportPreemptAtMs: mediaScheduler.lastViewportPreemptAtMs,
            activeThumbnailQueueAssetScopes:
              mediaScheduler.activeThumbnailQueueAssetScopes,
            setImmediateAssetIds: (libraryId, assetIds) => {
              mediaScheduler.thumbnailCompletionFanout.setImmediateAssetIds(
                libraryId,
                assetIds,
              );
            },
            hasIdleForegroundImageSlot,
            scheduleVisibleThumbnails: (libraryId, assetIds, preemptVisible) => {
              mediaScheduler.scheduleThumbnailScene(
                libraryId,
                'visible',
                assetIds,
                assetIds.length,
                { light: true, preemptVisible },
              );
            },
            enqueueVisibleWindowDimensionProbes:
              mediaScheduler.enqueueVisibleWindowDimensionProbes,
          },
        );
        if (result === undefined) {
          throw new Error(
            `Unhandled visible-window command: ${request.command.type}`,
          );
        }
        return result;
      }
      case 'media.enqueue-thumbnail-jobs':
      case 'media.set-audio-preview-preference':
      case 'asset.rotate-image-content':
      case 'media.process-thumbnail-queue':
      case 'media.job-summary':
      case 'media.list-jobs':
      case 'media.pause-jobs':
      case 'media.resume-jobs':
      case 'media.cancel-jobs':
      case 'media.retry-jobs': {
        const result = await executeMediaJobWorkerCommand(
          libraryService,
          request,
          {
            scheduleThumbnailQueue: mediaScheduler.scheduleThumbnailQueue,
            scheduleSecondaryMediaQueue:
              mediaScheduler.scheduleSecondaryMediaQueue,
            cancelAutomaticMediaForLibrary:
              mediaScheduler.cancelAutomaticMediaForLibrary,
          },
        );
        if (result === undefined) {
          throw new Error(
            `Unhandled media job command: ${request.command.type}`,
          );
        }
        return result;
      }
      case 'plugin.jobs.enqueue':
      case 'plugin.jobs.list':
      case 'plugin.jobs.claim-next':
      case 'plugin.jobs.complete':
      case 'plugin.jobs.cancel':
      case 'plugin.jobs.pause':
      case 'plugin.jobs.resume':
      case 'plugin.jobs.retry':
      case 'plugin.jobs.report-progress':
      case 'plugin.jobs.pause-owners':
      case 'plugin.derived-fields.materialize':
      case 'plugin.derived-fields.query':
      case 'plugin.asset-data.get':
      case 'plugin.asset-data.set':
      case 'plugin.asset-data.delete':
      case 'plugin.asset-data.list': {
        const result = executePluginJobWorkerCommand(libraryService, request);
        if (result === undefined) {
          throw new Error(
            `Unhandled plugin job command: ${request.command.type}`,
          );
        }
        return result;
      }
      case 'asset.sequence.frames': {
        const seq = libraryService.listImageSequenceFrames(request.command);
        return {
          ok: true,
          type: 'asset.sequence.frames',
          assetId: seq.assetId,
          sequenceId: seq.sequenceId,
          fps: seq.fps,
          frames: seq.frames,
        };
      }
      case 'asset.extracted-metadata.get-many': {
        const items = libraryService.getExtractedMetadataMany(request.command);
        return {
          ok: true,
          type: 'asset.extracted-metadata.got-many',
          items,
        };
      }
      case 'ai.content.set': {
        const updated = libraryService.setAiContent(request.command);
        return {
          ok: true,
          type: 'ai.content.set',
          ...updated,
        };
      }
      case 'automation.file-operation-plan':
        throw new Error(
          'Automation file-operation planning requires automation-readonly dispatch.',
        );
      case 'automation.file-import-plan':
        throw new Error(
          'Automation import planning requires automation-readonly dispatch.',
        );
      case 'semantic.index.begin':
      case 'semantic.index.rebuild':
      case 'semantic.index.targets':
      case 'semantic.index.prepare':
      case 'semantic.index.audio.release':
      case 'semantic.index.audio-window':
      case 'semantic.index.write':
      case 'semantic.index.search':
      case 'semantic.index.cancel-search':
      case 'semantic.index.similar':
      case 'semantic.index.close':
      case 'semantic.index.job':
      case 'semantic.index.import-legacy':
        throw new Error(
          'Semantic index commands must be dispatched through the Worker-owned index handler.',
        );
      case 'selection.trash':
        throw new Error(
          'Selection trash must be dispatched through its writer lease.',
        );
      default:
        return assertNever(request.command);
    }
  }

  // One shared wait per library, so waiting writes resume in arrival order.
  const writeLeaseWaits = new Map<string, Promise<void>>();

  function isWriteLeaseTaken(libraryId: string): boolean {
    return libraryService.isLibraryOpen(libraryId) &&
      libraryService.hasLiveWriteLease(libraryId);
  }

  function whenWriteLeaseIsFree(libraryId: string): Promise<void> {
    let wait = writeLeaseWaits.get(libraryId);
    if (!wait) {
      wait = (async () => {
        while (isWriteLeaseTaken(libraryId)) {
          await new Promise<void>((resolve) =>
            setTimeout(resolve, DEFAULT_LIBRARY_WRITE_LEASE_RETRY_INTERVAL_MS));
        }
      })().finally(() => writeLeaseWaits.delete(libraryId));
      writeLeaseWaits.set(libraryId, wait);
    }
    return wait;
  }

  /**
   * `sync.run` keeps the write lease while it gives up its scheduler admission
   * for network I/O. A write admitted in that window must not wait for the
   * lease while holding the admission: the sync needs it back to finish and
   * release the lease, so neither would ever complete.
   */
  async function waitForWriteLeaseWithoutAdmission(
    request: WorkerRequest,
  ): Promise<void> {
    const libraryId = writeLeaseLibraryId(request.command);
    if (!libraryId) return;
    // Check again after re-admission: the lease can be taken meanwhile.
    while (writeLeaseWaits.has(libraryId) || isWriteLeaseTaken(libraryId)) {
      await deps.interactiveScheduler.runWithoutAdmission(
        request.requestId,
        () => whenWriteLeaseIsFree(libraryId),
      );
    }
  }

  async function handleRequest(request: WorkerRequest): Promise<WorkerResult> {
    if (
      request.command.type === 'library.open' ||
      request.command.type === 'library.close' ||
      request.command.type === 'library.delete-from-disk'
    ) {
      await closeSemanticIndexWorkerLibrary(
        request.command.type === 'library.open'
          ? undefined
          : request.command.libraryId,
      );
    }
    const semanticResult = await executeSemanticIndexWorkerCommand(
      libraryService,
      request,
      {
        runWithoutAdmission: (work) =>
          deps.interactiveScheduler.runWithoutAdmission(request.requestId, work),
      },
    );
    if (semanticResult) return semanticResult;

    const automationResult = await dispatchAutomationReadOnlyRequest(
      libraryService,
      request,
    );
    if (automationResult) return automationResult;

    await waitForWriteLeaseWithoutAdmission(request);

    const destructiveLibraryId = destructiveBackupLibraryId(request.command);
    if (destructiveLibraryId) {
      return runWithVerifiedDestructiveBackup(
        libraryService,
        destructiveLibraryId,
        async () => {
          const candidates = semanticPermanentDeleteCandidates(
            libraryService,
            request.command,
          );
          if (candidates.length > 0) {
            reserveSemanticDeleteCleanup(
              libraryService,
              destructiveLibraryId,
              candidates,
            );
          }
          const result = await handleRequestWithoutWriteLease(request);
          return withSemanticDeleteResult(
            libraryService,
            request.command,
            candidates,
            result,
          );
        },
      );
    }

    if (
      request.command.type === 'history.group.begin' ||
      request.command.type === 'history.group.complete'
    ) {
      const lease = await libraryService.acquireWriteLease(
        request.command.libraryId,
      );
      try {
        const historyContext = request.historyContext;
        if (
          historyContext?.sourceReference === undefined ||
          historyContext.sourceReference === null
        ) {
          throw new LibraryServiceError('LIBRARY_CORRUPT');
        }
        if (request.command.type === 'history.group.begin') {
          const result = libraryService.beginOperationHistoryGroup({
            libraryId: request.command.libraryId,
            source: historyContext.source,
            sourceReference: historyContext.sourceReference,
          });
          return {
            ok: true,
            type: 'history.group.begun',
            historyEntryId: result.historyEntryId,
          };
        }
        const result = libraryService.completeOperationHistoryGroup(
          request.command.libraryId,
          request.command.expectedHistoryEntryId,
        );
        return {
          ok: true,
          type: 'history.group.completed',
          historyEntryId: result.historyEntryId,
          status: libraryService.getOperationHistoryStatus(
            request.command.libraryId,
          ),
        };
      } finally {
        lease.release();
      }
    }

    if (request.command.type === 'selection.trash') {
      const lease = await libraryService.acquireWriteLease(
        request.command.libraryId,
      );
      try {
        const result = await libraryService.trashSelectionAsync({
          libraryId: request.command.libraryId,
          assetIds: request.command.assetIds,
          folderIds: request.command.folderIds,
          source: request.historyContext?.source ?? 'desktop',
          sourceReference: request.historyContext?.sourceReference ?? null,
        });
        return { ok: true, type: 'selection.trashed', ...result };
      } finally {
        try {
          lease.release();
        } catch (error) {
          libraryService.reportDiagnostic(
            'selection.trash.lease-release',
            error,
            { libraryId: request.command.libraryId },
          );
        }
      }
    }

    const libraryId = boundedWriteLibraryId(request.command);
    if (!libraryId) {
      return handleRequestWithoutWriteLease(request);
    }

    try {
      const result = await libraryService.runBoundedWrite(libraryId, () =>
        executeBoundedWriteWorkerCommand(
          libraryService,
          request.command,
          request.historyContext,
        ),
      );
      if (result === undefined) {
        throw new Error(
          `Bounded write command ${request.command.type} has no executor.`,
        );
      }
      return result;
    } catch (error) {
      libraryService.reportDiagnostic('write-lease.execute', error, {
        libraryId,
        commandType: request.command.type,
      });
      throw error;
    }
  }

  return {
    handleRequest,
  };
}

export type WorkerRequestDispatcher = ReturnType<
  typeof createWorkerRequestDispatcher
>;
