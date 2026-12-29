import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

import {
  app,
  type BrowserWindow,
  clipboard,
  ipcMain,
  nativeImage,
  safeStorage,
  shell,
  webContents,
} from "electron";

import { performanceConsumerIdForWindow } from "../../shared/performance-contract";
import {
  EMBEDDING_INSTALL_PROGRESS_CHANNEL,
  LIBRARY_REQUEST_CHANNEL,
} from "../../shared/protocol/channels";
import {
  createPublicError,
  toPublicError,
} from "../../shared/protocol/errors";
import {
  parseRendererRequest,
  type RendererRequest,
  type WorkerCommand,
} from "../../shared/protocol/requests";
import type {
  RendererLifecycleEvent,
  RendererResult,
  WorkerResult,
} from "../../shared/protocol/responses";
import { LibraryParentError } from "../../worker/library-parent";
import {
  assetClipboard,
  completeFileClipboardMove,
  completeInternalClipboardMove,
  pendingClipboardMoves,
  rememberClipboardMove,
  type FileClipboardSnapshot,
} from "../asset-clipboard";
import { executeAiMainCommand } from "../commands/ai";
import { executeAssetIngestionMainCommand } from "../commands/asset-ingestion";
import { executeAssetMutationMainCommand } from "../commands/asset-mutations";
import { executeAssetQueryMainCommand } from "../commands/asset-query";
import { executeBrowseSessionMainCommand } from "../commands/browse-session";
import { executeCollectionMainCommand } from "../commands/collections";
import { executeFolderMainCommand } from "../commands/folders";
import { executeIgnoreMainCommand } from "../commands/ignore";
import { executeLibraryMainCommand } from "../commands/library";
import { executeLibraryTransferMainCommand } from "../commands/library-transfer";
import { executeLinkedFolderMainCommand } from "../commands/linked-folders";
import { executeMediaJobMainCommand } from "../commands/media-jobs";
import { executeMediaPathMainCommand } from "../commands/media-paths";
import { executeSmartCollectionMainCommand } from "../commands/smart-collections";
import { executeSyncMainCommand } from "../commands/sync";
import { executeTagMainCommand } from "../commands/tags";
import { cleanupClipboardImage } from "../desktop-ingestion";
import { ExternalLibraryArchiveError } from "../external-library-archive";
import {
  createFileClipboardDeps,
  readFileClipboard,
  readFilePathsFromClipboard,
  writeFilePathsToClipboard,
} from "../file-clipboard";
import {
  beginLibraryDeleteMediaFence,
  endLibraryDeleteMediaFence,
  unblockLibraryMediaReads,
} from "../library-media-reads";
import { tryHandleAiOwnedRequest } from "../library-request/ai";
import { tryHandleEmbeddingModelRequest } from "../library-request/embedding-models";
import {
  applyImportWorkerResult,
  maybeProbeImportSequences,
  tryBuildIngestionCommand,
  tryHandleIngestionOwnedRequest,
} from "../library-request/ingestion";
import {
  tryBuildOpenRecentCommand,
  tryHandleLibraryOwnedRequest,
} from "../library-request/library";
import {
  applyExternalLibrarySourceCleanup,
  applyLibraryRendererLifecycle,
  applyLibraryReplacementAfterWorker,
  applyLibraryWorkerSideEffects,
  externalSourceRootFromCommand,
  mapBillfishInspectedDisplayName,
  maybeBeginLibraryDeleteFromDisk,
  maybeDelayE2eTrash,
  prepareLibraryLifecycle,
  tryHandleRecoveryReport,
} from "../library-request/lifecycle";
import { tryHandleMediaShellWorkerResult } from "../library-request/media-shell";
import { maybePrimeNativeDrag } from "../library-request/native-drag";
import { tryHandlePreviewOwnedRequest } from "../library-request/preview";
import {
  maybeRememberRelinkPreview,
  tryHandleRelinkOwnedRequest,
} from "../library-request/relink";
import { toRendererResult } from "../library-request/renderer-result";
import {
  applySyncWorkerBindings,
  bindingNeedsRunAfterManual,
  runSyncProbeWithRetry,
  tryHandleSyncOwnedRequest,
  type SyncBindingRecord,
} from "../library-request/sync";
import {
  selectCustomCoverImageFile,
  selectModelTextureFile,
  selectOpenDirectory,
  type NativeDialogHost,
} from "../native-dialogs";
import { MODEL_TEXTURE_EXTENSIONS } from "../../shared/model-materials";
import { registerModelTexturePath } from "../model-material-texture-cache";
import type { NetworkService } from "../network-service";
import {
  createOpenWithDeps,
  openPathWithOtherApplication,
} from "../open-with";
import {
  readPendingCleanupAsidePaths,
  writePendingCleanupAsidePaths,
} from "../pending-cleanup-store";
import type { PluginActivationCoordinator } from "../plugin-activation-coordinator";
import {
  clearActiveRecentLibrary,
  readRecentLibraryEntries,
  removeRecentLibrary,
} from "../recent-libraries";
import { RelinkPreviewStore } from "../relink-preview-store";
import { SyncAutoScheduler, type SyncBindingLike } from "../sync-auto-scheduler";
import {
  getLastWin32WrittenSnapshotIfUnchanged,
  readWin32ClipboardSequenceNumber,
} from "../win32-file-clipboard";
import { WorkerRequestTimeoutError } from "../worker-client";
import type { CriticalConfirmationFacade } from "./automation-and-mcp-coordinator";
import type { MediaArtifactFacade } from "./media-and-online-facade";
import type {
  AiConfigurationRepository,
  EmbeddingConfigurationRepository,
  LibraryPersistenceRepository,
  SyncConfigurationRepository,
} from "./persistence-repositories";
import {
  broadcastToWorkspaceWindows,
  isAuthorizedWindowSender,
  resolveWindowForSender,
  type ActiveLibraryOpenCancellation,
  type MainRuntimeContext,
  type PendingImageSequenceOfferEntry,
  type StoredImageSequenceOffer,
} from "./runtime-context";

const VIEWER_TIMING_LOG = process.env.SERPENT_VIEWER_TIMING_LOG === "1";

function cancelled(): RendererResult {
  return { ok: false, error: createPublicError("CANCELLED") };
}

function isLibraryOpenRequest(request: RendererRequest): boolean {
  return (
    request.type === "library.create.request" ||
    request.type === "library.open.request" ||
    request.type === "library.open-recent.request" ||
    request.type === "library.open-eagle.request" ||
    request.type === "library.open-billfish.request"
  );
}

function assertNever(value: never): never {
  throw new Error(`Unhandled Renderer request: ${String(value)}`);
}

function libraryRequestTraceEnabled(): boolean {
  return (
    process.env.SERPENT_E2E === "1" &&
    process.env.SERPENT_E2E_LIBRARY_TRACE === "1"
  );
}

export function createLibraryRequestPipeline(
  ctx: MainRuntimeContext,
  deps: {
    aiRepo: AiConfigurationRepository;
    syncRepo: SyncConfigurationRepository;
    embeddingRepo: EmbeddingConfigurationRepository;
    libraryPersistence: LibraryPersistenceRepository;
    mediaFacade: MediaArtifactFacade;
    confirmations: CriticalConfirmationFacade;
    ensureNetworkService: () => NetworkService;
    createNativeDialogHost: () => NativeDialogHost;
    selectDirectory: (
      dialogId: "createLibrary" | "openLibrary",
    ) => Promise<string | undefined>;
    selectImportSources: (
      sourceKind: "files" | "folder",
    ) => Promise<string[] | undefined>;
    refreshApplicationMenuRecentLibraries: () => void;
    publishLifecycle: (event: RendererLifecycleEvent) => void;
    processAiQueue: (libraryId: string) => Promise<void>;
    cancelAiQueue?: (libraryId: string) => void;
    enqueueAutoAnalyzeAfterImport: (
      libraryId: string,
      importedAssetIds: string[],
      folderId?: string,
    ) => Promise<void>;
    notifyLibraryOpenedSideEffects: (input: {
      libraryId: string;
      libraryDirectory: string;
    }) => Promise<void>;
    getPluginActivationCoordinator: () => PluginActivationCoordinator | undefined;
    clearPluginAutomationContextsForLibrary: (libraryId: string) => void;
  },
) {
  const pendingRelinkPreviews = new RelinkPreviewStore();
  const pendingImportSources = new Map<string, string>();
  const pendingImportLibraries = new Map<string, string>();
  const pendingImportCollections = new Map<string, string>();
  const pendingImageSequenceOffers = new Map<
    string,
    PendingImageSequenceOfferEntry
  >();
  const manualSyncRuns = new Map<
    string,
    {
      count: number;
      serverId: string;
      directoryName?: string;
      savedBindingDuringRun: boolean;
    }
  >();

  let syncAutoScheduler: SyncAutoScheduler | undefined;
  let pendingEagleOpenSourcePath: string | undefined;
  let pendingBillfishOpenSourcePath: string | undefined;
  let activeLibraryOpenCancellation: ActiveLibraryOpenCancellation | undefined;

  function startSyncAutoScheduler(): void {
    if (!ctx.workerClient || !ctx.logger) return;
    syncAutoScheduler = new SyncAutoScheduler({
      workerClient: ctx.workerClient,
      deviceId: () => deps.syncRepo.syncDeviceId(),
      readBindings: () =>
        deps.syncRepo.readSyncBindings() as unknown as Record<
          string,
          SyncBindingLike
        >,
      writeBindings: (bindings) =>
        deps.syncRepo.writeSyncBindings(
          bindings as unknown as Record<string, SyncBindingRecord>,
        ),
      resolveCredentials: (serverId) =>
        deps.syncRepo.resolveSyncServerCredentials(serverId),
      isManualSyncActive: (libraryId) => manualSyncRuns.has(libraryId),
      logger: ctx.logger,
    });
    syncAutoScheduler.start();
  }

  function stopSyncAutoScheduler(): void {
    syncAutoScheduler?.stop();
    syncAutoScheduler = undefined;
  }

  function rememberImageSequenceOffer(
    offer: StoredImageSequenceOffer,
  ): StoredImageSequenceOffer {
    const offerId = randomUUID();
    pendingImageSequenceOffers.set(offerId, {
      offer,
      expiresAt: Date.now() + 10 * 60_000,
      nextSequenceIndex: 0,
    });
    for (const [id, entry] of pendingImageSequenceOffers) {
      if (entry.expiresAt <= Date.now()) pendingImageSequenceOffers.delete(id);
    }
    return {
      defaultFps: offer.defaultFps,
      libraryId: offer.libraryId,
      offerId,
      sequences: offer.sequences.map((sequence) => ({
        displayName: sequence.displayName,
        extension: sequence.extension,
        firstFrame: sequence.firstFrame,
        frameCount: sequence.frameCount,
        height: sequence.height,
        lastFrame: sequence.lastFrame,
        numberStyle: sequence.numberStyle,
        numericWidth: sequence.numericWidth,
        prefix: sequence.prefix,
        width: sequence.width,
      })),
      ...(offer.targetFolderId ? { targetFolderId: offer.targetFolderId } : {}),
      ...(offer.targetCollectionId
        ? { targetCollectionId: offer.targetCollectionId }
        : {}),
    };
  }

  async function closeOpenLibrariesBeforeReplacement(): Promise<string[]> {
    const previousPaths: string[] = [];
    if (!ctx.workerClient) return previousPaths;
    try {
      const listed = await ctx.workerClient.request({ type: "library.list" });
      if (!listed.ok || listed.type !== "library.list") return previousPaths;
      for (const library of listed.libraries) {
        previousPaths.push(library.libraryPath);
        try {
          const closed = await ctx.workerClient.request({
            type: "library.close",
            libraryId: library.libraryId,
          });
          if (!closed.ok || closed.type !== "library.closed") continue;
          deps.mediaFacade.clearNativeAssetDragCache(library.libraryId);
          clearActiveRecentLibrary(
            deps.libraryPersistence.recentLibraryPath(),
            closed.libraryId,
            (error) => {
              ctx.logger?.error("recent-library.clear", error);
            },
          );
          deps.publishLifecycle({
            type: "library.closed",
            libraryId: library.libraryId,
          });
        } catch (error) {
          ctx.logger?.error("external-library-open.close-previous", error, {
            libraryId: library.libraryId,
          });
        }
      }
    } catch (error) {
      ctx.logger?.error("external-library-open.list-previous", error);
    }
    return previousPaths;
  }

  async function reopenLibrariesAfterFailedReplacement(
    libraryPaths: readonly string[],
  ): Promise<void> {
    if (!ctx.workerClient || libraryPaths.length === 0) return;
    for (const selectedLibraryPath of libraryPaths) {
      try {
        const opened = await ctx.workerClient.request({
          type: "library.open",
          selectedLibraryPath,
        });
        if (!opened.ok || opened.type !== "library.opened") continue;
        deps.publishLifecycle({
          type: "library.opened",
          library: {
            libraryId: opened.library.libraryId,
            displayName: opened.library.displayName,
            displayPath: opened.library.libraryPath,
          },
          source: "replacement-restore",
        });
      } catch (error) {
        ctx.logger?.error("external-library-open.restore-previous", error, {
          selectedLibraryPath,
        });
      }
    }
  }

  async function commandFor(
    request: RendererRequest,
    callbacks?: {
      onBillfishSourceSelected?: () => void;
    },
  ): Promise<WorkerCommand | undefined> {
    switch (request.type) {
      case "library.create.request":
      case "library.open.request":
      case "library.recovery-report.request":
      case "library.inspect-eagle.request":
      case "library.inspect-billfish.request":
      case "library.inspect-eagle.cancel.request":
      case "library.inspect-billfish.cancel.request":
      case "library.open-eagle.request":
      case "library.open-billfish.request":
      case "library.close.request":
      case "library.rename.request":
      case "library.delete-from-disk.request":
      case "library.list.request":
      case "history.status.request":
      case "history.undo.request":
      case "history.redo.request":
      case "library.list-recent.request":
      case "library.open-recent.request":
      case "library.forget-recent.request":
      case "library.relink-recent.request":
      case "library.open-cancel.request":
      case "library.choose-path.request":
      case "library.choose-create-location.request": {
        return executeLibraryMainCommand(
          request,
          {
            selectDirectory: deps.selectDirectory,
            createNativeDialogHost: deps.createNativeDialogHost,
            cleanupExternalSource: deps.libraryPersistence.cleanupExternalSource,
            getPendingEagleOpenSourcePath: () => pendingEagleOpenSourcePath,
            setPendingEagleOpenSourcePath: (value) => {
              pendingEagleOpenSourcePath = value;
            },
            getPendingBillfishOpenSourcePath: () => pendingBillfishOpenSourcePath,
            setPendingBillfishOpenSourcePath: (value) => {
              pendingBillfishOpenSourcePath = value;
            },
            materializeSelectedExternalLibrary:
              deps.libraryPersistence.materializeSelectedExternalLibrary,
            rememberExternalSource:
              deps.libraryPersistence.rememberExternalSource,
          },
          callbacks,
        );
      }
      case "folder.create.request":
      case "folder.rename.request":
      case "appearance.set.request":
      case "folder.cover.set.request":
      case "folder.cover.clear.request":
      case "folder.cover.set-asset.request":
      case "folder.list.request":
      case "folder.browse-entries.request":
      case "folder.filtered-counts.request":
      case "folder.entries-request":
      case "folder.indexed-bytes.request":
      case "folder.find-duplicates.request":
      case "folder.trash.request":
      case "selection.trash.request":
      case "folder.delete-from-disk.request":
      case "linked-folder.remove.request":
      case "linked-folder.delete-subtree.request":
      case "linked-folder.create-directory.request":
      case "linked-folder.rename-directory.request":
      case "folder.open-in-file-manager.request":
      case "folder.open-with.request":
      case "folder.copy-path.request":
      case "folder.copy.request":
      case "folder.paste.request":
      case "folder.clone.request":
      case "folder.move.request": {
        return executeFolderMainCommand(request, {
          createNativeDialogHost: deps.createNativeDialogHost,
        });
      }
      case "asset.list.request": {
        return executeAssetQueryMainCommand(request);
      }
      case "asset.import-files.request":
      case "asset.import-folder.request":
      case "asset.import-eagle.request":
      case "asset.import-billfish.request":
      case "asset.import.space-resolve.request":
      case "asset.import.undo.request":
      case "asset.import-drop.request":
      case "asset.resolve-dropped-paths.request":
      case "asset.import-sequence.confirm":
      case "asset.import-drop-invalid.report":
      case "asset.import-web.request":
      case "asset.import-web-invalid.report":
      case "asset.import-clipboard.request":
      case "asset.import.resolve":
      case "asset.import.skip-source-failure":
      case "asset.import.abandon":
      case "asset.refresh.request":
      case "asset.import-linked.request": {
        return executeAssetIngestionMainCommand(request, {
          selectImportSources: deps.selectImportSources,
          createNativeDialogHost: deps.createNativeDialogHost,
          materializeSelectedExternalLibrary:
            deps.libraryPersistence.materializeSelectedExternalLibrary,
          rememberExternalSource:
            deps.libraryPersistence.rememberExternalSource,
          fallbackDirectoryForLibraryId:
            deps.libraryPersistence.fallbackDirectoryForLibraryId,
          isUnpackagedE2e: () =>
            !app.isPackaged && process.env.SERPENT_E2E === "1",
        });
      }
      case "linked-folder.list.request":
      case "linked-folder.relink.request":
      case "linked-folder.relink-batch.apply.request":
      case "linked-folder.rules.get.request":
      case "linked-folder.rules.set.request": {
        return executeLinkedFolderMainCommand(request, {
          createNativeDialogHost: deps.createNativeDialogHost,
        });
      }
      case "ignore.list.request":
      case "ignore.gitignore.get.request":
      case "ignore.gitignore.preview.request":
      case "ignore.gitignore.set.request":
      case "ignore.set.request": {
        return executeIgnoreMainCommand(request);
      }
      case "linked-folder.assets.copy.request":
      case "linked-folder.convert.request":
      case "linked-folder.move-managed.request": {
        return executeLinkedFolderMainCommand(request, {
          createNativeDialogHost: deps.createNativeDialogHost,
        });
      }
      case "tag.list.request":
      case "tag.create.request":
      case "tag.rename.request":
      case "tag.delete.request":
      case "tag.delete-many.request":
      case "tag.merge.request":
      case "tag.cooccurrence.request":
      case "tag.assign.request":
      case "tag.remove.request": {
        return executeTagMainCommand(request);
      }
      case "collection.list.request":
      case "collection.create.request":
      case "collection.update.request":
      case "collection.reorder.request":
      case "collection.delete.request":
      case "collection.assets.add.request":
      case "collection.assets.remove.request":
      case "collection.assets.reorder.request":
      case "collection.assets.list.request":
      case "collection.assets.memberships.request": {
        return executeCollectionMainCommand(request);
      }
      case "asset.metadata.get.request":
      case "asset.extracted-metadata.get.request":
      case "asset.color-space.set.request":
      case "asset.metadata.set.request":
      case "asset.metadata.backfill.request":
      case "asset.rating.set.request":
      case "asset.search.request": {
        return executeAssetQueryMainCommand(request);
      }
      case "browse.session.open.request":
      case "browse.session.page.request":
      case "browse.session.ids.request":
      case "browse.session.close.request":
      case "library.navigation-summary.request":
      case "ai.search-plan.request": {
        return executeBrowseSessionMainCommand(request);
      }
      case "smart-collection.list.request":
      case "smart-collection.create.request":
      case "smart-collection.update.request":
      case "smart-collection.delete.request":
      case "smart-collection.execute.request": {
        return executeSmartCollectionMainCommand(request);
      }
      case "asset.trash.request":
      case "asset.sequence.create.request":
      case "asset.sequence.dissolve.request":
      case "asset.sequence.dissolve-batch.request":
      case "asset.sequence.set-fps.request":
      case "asset.restore.request":
      case "asset.restore-preview.request":
      case "asset.move.request":
      case "asset.move-undo.request":
      case "asset.copy.request":
      case "asset.copy-undo.request":
      case "asset.rename-file.request":
      case "asset.zip.list.request":
      case "asset.zip.read-entry.request":
      case "asset.text.read.request":
      case "asset.text.create.request":
      case "asset.text.save.request":
      case "asset.delete-permanent.request":
      case "asset.delete-from-disk.request":
      case "trash.list.request":
      case "trash.list-folders.request":
      case "trash.restore-folder.request":
      case "trash.purge.request":
      case "asset.delete-linked.request":
      case "asset.relink.request":
      case "asset.relink-batch.preview-at-root.request":
      case "asset.relink-batch.request":
      case "asset.relink-batch.apply.request":
      case "linked-folder.relink-batch.preview.request":
      case "asset.relink-batch.cancel.request": {
        return executeAssetMutationMainCommand(request, {
          createNativeDialogHost: deps.createNativeDialogHost,
          consumeRelinkPreview: (libraryId, previewId) =>
            pendingRelinkPreviews.consume(libraryId, previewId),
        });
      }
      case "library.export.request":
      case "library.export.cancel.request":
      case "library.import.request":
      case "library.import-zip.request":
      case "library.import.cancel.request":
      case "asset.delete-cancel.request":
      case "library.import.copy.request":
      case "library.import.open-in-place.request": {
        return executeLibraryTransferMainCommand(request, {
          createNativeDialogHost: deps.createNativeDialogHost,
          downloadsPath: () => app.getPath("downloads"),
          pendingImportSources,
        });
      }
      case "ai.config.get.request":
      case "ai.config.set.request":
      case "ai.library-config.get.request":
      case "ai.library-config.set.request":
      case "ai.profiles.save.request":
      case "ai.profiles.activate.request":
      case "ai.profiles.delete.request":
      case "ai.list-models.request":
      case "ai.test-connection.request":
      case "ai.clear-content.request": {
        return executeAiMainCommand(request, {
          loadAiConfig: deps.aiRepo.loadAiConfig,
          getDecryptedApiKey: deps.aiRepo.getDecryptedApiKey,
          loadAiConfigForLibrary: deps.aiRepo.loadAiConfigForLibrarySync,
          getDecryptedApiKeyForLibrary:
            deps.aiRepo.getDecryptedApiKeyForLibrarySync,
        });
      }
      case "media.job-summary.request":
      case "media.set-audio-preview-preference.request":
      case "asset.rotate-image-content.request":
      case "media.list-jobs.request":
      case "plugin.list-jobs.request":
      case "media.pause-jobs.request":
      case "media.resume-jobs.request":
      case "media.cancel-jobs.request":
      case "media.retry-jobs.request": {
        return executeMediaJobMainCommand(request);
      }
      case "ai.pause-jobs.request":
      case "ai.cancel-jobs.request":
        if (request.jobIds === undefined) {
          deps.cancelAiQueue?.(request.libraryId);
        }
        return executeAiMainCommand(request, {
          loadAiConfig: deps.aiRepo.loadAiConfig,
          getDecryptedApiKey: deps.aiRepo.getDecryptedApiKey,
          loadAiConfigForLibrary: deps.aiRepo.loadAiConfigForLibrarySync,
          getDecryptedApiKeyForLibrary:
            deps.aiRepo.getDecryptedApiKeyForLibrarySync,
        });
      case "ai.resume-jobs.request":
      case "ai.retry-jobs.request":
      case "ai.status.request":
      case "ai.pending-assets.request":
      case "asset.analyze.request":
      case "assets.analyze.request":
      case "ai.content.get.request": {
        return executeAiMainCommand(request, {
          loadAiConfig: deps.aiRepo.loadAiConfig,
          getDecryptedApiKey: deps.aiRepo.getDecryptedApiKey,
          loadAiConfigForLibrary: deps.aiRepo.loadAiConfigForLibrarySync,
          getDecryptedApiKeyForLibrary:
            deps.aiRepo.getDecryptedApiKeyForLibrarySync,
        });
      }
      case "asset.thumbnail.request":
      case "asset.thumbnail.visible-window.request": {
        return executeMediaPathMainCommand(request);
      }
      case "sync.asset-card-status.request":
      case "sync.probe.request":
      case "sync.preview.request":
      case "sync.run.request":
      case "sync.list-remote-libraries.request":
      case "sync.open-remote-library.request":
      case "sync.cancel-open-remote-library.request": {
        return executeSyncMainCommand(request, {
          resolveSyncServerCredentials:
            deps.syncRepo.resolveSyncServerCredentials,
          syncDeviceId: deps.syncRepo.syncDeviceId,
          createNativeDialogHost: deps.createNativeDialogHost,
        });
      }
      case "model.resolve-companions.request":
      case "model.convert-fbx.request":
      case "model.materials.get.request":
      case "model.materials.set.request":
      case "model.materials.reset.request":
      case "model.pick-texture-file.request":
      case "asset.custom-cover.set.request":
      case "asset.custom-cover.set-from-dialog.request":
      case "asset.custom-cover.clear.request":
      case "asset.preview.request":
      case "asset.close-preview.request":
      case "asset.preview-error.report":
      case "asset.recovery-probe.request":
      case "asset.open-external.request":
      case "asset.open-with.request":
      case "asset.reveal-in-folder.request":
      case "asset.copy-file-path.request":
      case "asset.copy-files.request":
      case "asset.retry-artifact.request":
      case "library.regenerate-thumbnails.request": {
        return executeMediaPathMainCommand(request);
      }
      case "asset.clipboard-state.request":
        return undefined;
      case "sync.servers.list.request":
      case "sync.servers.upsert.request":
      case "sync.servers.delete.request":
      case "sync.library.binding.save.request":
      case "sync.library.binding.get.request":
      case "sync.preflight-open-remote-library.request": {
        return executeSyncMainCommand(request, {
          resolveSyncServerCredentials:
            deps.syncRepo.resolveSyncServerCredentials,
          syncDeviceId: deps.syncRepo.syncDeviceId,
          createNativeDialogHost: deps.createNativeDialogHost,
        });
      }
      case "embedding.models.list.request":
      case "embedding.models.upsert.request":
      case "embedding.models.delete.request":
      case "embedding.models.set-default.request":
      case "embedding.services.list.request":
      case "embedding.services.save.request":
      case "embedding.services.delete.request":
      case "embedding.services.probe.request":
      case "embedding.services.grant.request":
      case "embedding.binding.get.request":
      case "embedding.binding.save.request":
      case "embedding.install.status.request":
      case "embedding.install.start.request":
      case "embedding.install.delete.request":
      case "embedding.index.status.request":
      case "embedding.search.request":
      case "embedding.similar.request":
        return undefined;
      case "online.asset.create.request":
        return { ...request, type: "online.asset.create" };
      case "online.asset.read.request":
        return { ...request, type: "online.asset.read" };
      case "online.asset.update.request":
        return { ...request, type: "online.asset.update" };
      case "online.asset.refresh.request":
        return { ...request, type: "online.asset.refresh" };
      case "online.asset.download-video.request":
        return { ...request, type: "online.asset.download-video" };
      case "online.asset.save-frame.request":
        return { ...request, type: "online.asset.save-frame" };
      case "online.asset.set-cover.request": {
        if (request.imageBase64) {
          return {
            type: "online.asset.set-cover",
            libraryId: request.libraryId,
            assetId: request.assetId,
            imageBase64: request.imageBase64,
            ...(request.mimeType ? { mimeType: request.mimeType } : {}),
          };
        }
        if (!request.webContentsId) {
          throw new Error(
            "Screenshot capture requires either image data or a webview target.",
          );
        }
        const target = webContents.fromId(request.webContentsId);
        if (!target || target.isDestroyed() || target.getType() !== "webview") {
          throw new Error(
            "Target webview is unavailable for screenshot capture.",
          );
        }
        const captured = await target.capturePage();
        if (captured.isEmpty()) {
          throw new Error("Captured webpage screenshot is empty.");
        }
        const jpeg = captured.toJPEG(90);
        if (jpeg.byteLength === 0) {
          throw new Error("Captured webpage screenshot is empty.");
        }
        return {
          type: "online.asset.set-cover",
          libraryId: request.libraryId,
          assetId: request.assetId,
          imageBase64: jpeg.toString("base64"),
          mimeType: "image/jpeg",
        };
      }
      default:
        return assertNever(request);
    }
  }

  async function handleLibraryRequest(
    input: unknown,
    options: { consumerId: string; senderWindow?: BrowserWindow },
  ): Promise<RendererResult> {
    if (libraryRequestTraceEnabled()) {
      ctx.logger?.info(
        "diag.library-request.enter",
        "Library request entered Main.",
        {
          requestType: (input as { type?: unknown } | null)?.type,
        },
      );
    }
    let operation:
      | "create"
      | "open"
      | "import"
      | "open-eagle"
      | "open-billfish"
      | undefined;
    let lifecyclePublished = false;
    let clipboardStageDirectory: string | undefined;
    let pastedAssetClipboardSnapshot: FileClipboardSnapshot | undefined;
    let pastedFileClipboardMoveSnapshot: FileClipboardSnapshot | undefined;
    let command: WorkerCommand | undefined;
    let retainExternalSource = false;
    let deleteFromDiskLibraryId: string | undefined;
    let relinkPreviewContext:
      | { libraryId: string; previewId: string }
      | undefined;
    let previousLibraryPaths: string[] = [];
    let openCancellation: ActiveLibraryOpenCancellation | undefined;
    let navigationTrace:
      | {
          navigationId: string;
          rendererStartedAtEpochMs?: number;
          mainEnteredAt: number;
          workerReturnedAt?: number;
        }
      | undefined;
    const navigationTraceEnabled =
      process.env.SERPENT_NAVIGATION_TRACE === "1" ||
      libraryRequestTraceEnabled();
    const logNavigationStage = (
      stage: string,
      fields: Record<string, unknown> = {},
    ): void => {
      if (!navigationTraceEnabled || !navigationTrace) return;
      ctx.logger?.info(
        "performance.navigation",
        "Browse navigation performance stage.",
        {
          navigationId: navigationTrace.navigationId,
          stage,
          ...fields,
        },
      );
    };
    try {
      const request = parseRendererRequest(input);
      if (request.type === "asset.thumbnail.visible-window.request") {
        deps.mediaFacade.lastVisibleDragAssetIds.set(request.libraryId, [
          ...request.assetIds,
        ]);
        deps.mediaFacade.nativeAssetDragPrimer.scheduleVisible(
          request.libraryId,
          request.assetIds,
        );
      } else if (
        request.type === "browse.session.open.request" ||
        request.type === "browse.session.page.request"
      ) {
        deps.mediaFacade.lastVisibleDragAssetIds.delete(request.libraryId);
        deps.mediaFacade.nativeAssetDragPrimer.cancelScheduledVisible(
          request.libraryId,
        );
      }
      if (
        request.type === "browse.session.open.request" &&
        request.navigationId
      ) {
        navigationTrace = {
          navigationId: request.navigationId,
          ...(request.navigationStartedAtEpochMs === undefined
            ? {}
            : { rendererStartedAtEpochMs: request.navigationStartedAtEpochMs }),
          mainEnteredAt: performance.now(),
        };
        logNavigationStage("main-enter", {
          ...(navigationTrace.rendererStartedAtEpochMs === undefined
            ? {}
            : {
                rendererToMainMs: Math.max(
                  0,
                  Date.now() - navigationTrace.rendererStartedAtEpochMs,
                ),
              }),
        });
      }

      const libraryOwnedResult = await tryHandleLibraryOwnedRequest(request, {
        getActiveLibraryOpenCancellation: () => activeLibraryOpenCancellation,
        logInfo: (scope, message) => {
          ctx.logger?.info(scope, message);
        },
        logError: (scope, error) => {
          ctx.logger?.error(scope, error);
        },
        selectDirectory: deps.selectDirectory,
        recentLibraryPath: deps.libraryPersistence.recentLibraryPath,
        readRecentLibraryEntries,
        removeRecentLibrary,
        refreshApplicationMenuRecentLibraries:
          deps.refreshApplicationMenuRecentLibraries,
        cleanupExternalSource: deps.libraryPersistence.cleanupExternalSource,
        getPendingEagleOpenSourcePath: () => pendingEagleOpenSourcePath,
        setPendingEagleOpenSourcePath: (value) => {
          pendingEagleOpenSourcePath = value;
        },
        getPendingBillfishOpenSourcePath: () => pendingBillfishOpenSourcePath,
        setPendingBillfishOpenSourcePath: (value) => {
          pendingBillfishOpenSourcePath = value;
        },
      });
      if (libraryOwnedResult) return libraryOwnedResult;

      openCancellation = isLibraryOpenRequest(request)
        ? { cancelled: false }
        : undefined;
      if (openCancellation) activeLibraryOpenCancellation = openCancellation;

      if (deps.confirmations.criticalRendererRequest(request)) {
        ctx.logger?.info(
          "critical-confirmation.route",
          "Routing a renderer request through the critical confirmation window.",
          { requestType: request.type },
        );
        if (
          !(await deps.confirmations.confirmCriticalRendererRequest(
            request,
            options.senderWindow,
          ))
        ) {
          return cancelled();
        }
      }

      const deleteFromDiskLibraryIdFromRequest = maybeBeginLibraryDeleteFromDisk(
        request,
        {
          beginFence: beginLibraryDeleteMediaFence,
          clearNativeAssetDragCache: deps.mediaFacade.clearNativeAssetDragCache,
        },
      );
      if (deleteFromDiskLibraryIdFromRequest) {
        deleteFromDiskLibraryId = deleteFromDiskLibraryIdFromRequest;
      }

      const ingestionOwnedResult = await tryHandleIngestionOwnedRequest(
        request,
        {
          logError: (scope, error, context) => {
            ctx.logger?.error(scope, error, context);
          },
        },
      );
      if (ingestionOwnedResult) return ingestionOwnedResult;

      const syncOwnedResult = await tryHandleSyncOwnedRequest(request, {
        readSyncServers: deps.syncRepo.readSyncServers,
        writeSyncServers: deps.syncRepo.writeSyncServers,
        readSyncBindings: deps.syncRepo.readSyncBindings,
        writeSyncBindings: deps.syncRepo.writeSyncBindings,
        encryptPassword: (password) =>
          safeStorage.encryptString(password).toString("base64"),
        pickOpenSyncLibraryParent: async () =>
          (await selectOpenDirectory(
            deps.createNativeDialogHost(),
            "openSyncLibraryDestination",
            process.env.SERPENT_E2E_OPEN_SYNC_LIBRARY_PARENT,
            { createDirectory: true },
          )) ?? null,
        syncNow: (libraryId) => {
          const manual = manualSyncRuns.get(libraryId);
          if (manual) {
            const binding = deps.syncRepo.readSyncBindings()[libraryId];
            if (bindingNeedsRunAfterManual(binding, manual)) {
              syncAutoScheduler?.syncNow(libraryId);
            } else {
              manual.savedBindingDuringRun = true;
            }
            return;
          }
          syncAutoScheduler?.syncNow(libraryId);
        },
      });
      if (syncOwnedResult) {
        if (request.type === "sync.run.request" && syncOwnedResult.ok) {
          deps.aiRepo.clearLibraryCache(request.libraryId);
        }
        return syncOwnedResult;
      }

      const embeddingModelResult = await tryHandleEmbeddingModelRequest(
        request,
        {
          readCatalog: deps.embeddingRepo.readEmbeddingModels,
          writeCatalog: deps.embeddingRepo.writeEmbeddingModels,
          readServices: deps.embeddingRepo.readEmbeddingServices,
          writeServices: deps.embeddingRepo.writeEmbeddingServices,
          serviceCredentials: {
            has: deps.embeddingRepo.hasEmbeddingServiceKey,
            read: deps.embeddingRepo.readEmbeddingServiceKey,
            write: deps.embeddingRepo.writeEmbeddingServiceKey,
            delete: deps.embeddingRepo.deleteEmbeddingServiceKey,
          },
          userDataPath: () => app.getPath("userData"),
          homePath: () => app.getPath("home"),
          readBindings: deps.embeddingRepo.readEmbeddingBindings,
          writeBindings: deps.embeddingRepo.writeEmbeddingBindings,
          embeddingIndex: deps.embeddingRepo.embeddingIndex(),
          embeddingHttpIndex: deps.embeddingRepo.embeddingHttp(),
          fetchImpl: deps.ensureNetworkService().fetch,
          stopGemmaIndex: () => {
            void deps.embeddingRepo.closeLocalIndex();
          },
          stopHttpIndex: async () => {
            await deps.embeddingRepo.closeHttpIndex();
          },
          onInstallProgress: (event) => {
            broadcastToWorkspaceWindows(
              ctx,
              EMBEDDING_INSTALL_PROGRESS_CHANNEL,
              event,
            );
          },
          logError: (scope, error, context) => {
            ctx.logger?.error(scope, error, context);
          },
        },
      );
      if (embeddingModelResult) return embeddingModelResult;

      const aiOwnedResult = await tryHandleAiOwnedRequest(request, {
        loadAiConfig: deps.aiRepo.loadAiConfig,
        getDecryptedApiKey: deps.aiRepo.getDecryptedApiKey,
        getDecryptedProfileApiKey: deps.aiRepo.getDecryptedProfileApiKey,
        resolveLibraryAiConfig: deps.aiRepo.resolveLibraryAiConfig,
        saveLibraryAiSettings: deps.aiRepo.saveLibraryAiSettings,
        saveAiConfig: deps.aiRepo.saveAiConfig,
        saveConnectionProfile: deps.aiRepo.saveAiConnectionProfile,
        activateConnectionProfile: deps.aiRepo.activateAiConnectionProfile,
        deleteConnectionProfile: deps.aiRepo.deleteAiConnectionProfile,
        workerAvailable: () => ctx.workerClient?.available ?? false,
        requestWorker: (workerCmd) => {
          if (!ctx.workerClient) {
            throw new Error("Library Worker is unavailable.");
          }
          return ctx.workerClient.request(workerCmd);
        },
        processAiQueue: deps.processAiQueue,
        fetchImpl: deps.ensureNetworkService().fetch,
        logInfo: (scope, message, context) => {
          ctx.logger?.info(scope, message, context);
        },
        logError: (scope, error, context) => {
          ctx.logger?.error(scope, error, context);
        },
      });
      if (aiOwnedResult) return aiOwnedResult;

      const previewOwnedResult = await tryHandlePreviewOwnedRequest(request, {
        logError: (scope, error, context) => {
          ctx.logger?.error(scope, error, context);
        },
      });
      if (previewOwnedResult) return previewOwnedResult;

      if (request.type === "model.pick-texture-file.request") {
        const pickedPath = await selectModelTextureFile(
          deps.createNativeDialogHost(),
          MODEL_TEXTURE_EXTENSIONS,
        );
        if (!pickedPath) {
          return {
            ok: true,
            type: "model.texture-file.picked",
            canceled: true,
          };
        }
        const registered = registerModelTexturePath(pickedPath);
        return {
          ok: true,
          type: "model.texture-file.picked",
          canceled: false,
          token: registered.token,
          displayName: registered.displayName,
        };
      }

      let pickedCustomCoverFilePath: string | undefined;
      if (request.type === "asset.custom-cover.set-from-dialog.request") {
        pickedCustomCoverFilePath = await selectCustomCoverImageFile(
          deps.createNativeDialogHost(),
          ["png", "jpg", "jpeg", "webp", "bmp", "gif", "tif", "tiff", "avif"],
        );
        if (!pickedCustomCoverFilePath) {
          return {
            ok: true,
            type: "asset.custom-cover.file-dialog.result",
            canceled: true,
          };
        }
      }

      const relinkOwnedResult = await tryHandleRelinkOwnedRequest(request, {
        cancelRelinkPreview: (libraryId, previewId) => {
          pendingRelinkPreviews.cancel(libraryId, previewId);
        },
        selectRelinkBaseDirectory: () =>
          selectOpenDirectory(
            deps.createNativeDialogHost(),
            "relinkFolder",
            process.env.SERPENT_E2E_LINKED_NEW_ROOT,
          ),
      });
      if (relinkOwnedResult) return relinkOwnedResult;

      const openRecent = tryBuildOpenRecentCommand(request, {
        getActiveLibraryOpenCancellation: () => activeLibraryOpenCancellation,
        logInfo: (scope, message) => {
          ctx.logger?.info(scope, message);
        },
        logError: (scope, error) => {
          ctx.logger?.error(scope, error);
        },
        selectDirectory: deps.selectDirectory,
        recentLibraryPath: deps.libraryPersistence.recentLibraryPath,
        readRecentLibraryEntries,
        removeRecentLibrary,
        refreshApplicationMenuRecentLibraries:
          deps.refreshApplicationMenuRecentLibraries,
        cleanupExternalSource: deps.libraryPersistence.cleanupExternalSource,
        getPendingEagleOpenSourcePath: () => pendingEagleOpenSourcePath,
        setPendingEagleOpenSourcePath: (value) => {
          pendingEagleOpenSourcePath = value;
        },
        getPendingBillfishOpenSourcePath: () => pendingBillfishOpenSourcePath,
        setPendingBillfishOpenSourcePath: (value) => {
          pendingBillfishOpenSourcePath = value;
        },
      });
      if (openRecent?.kind === "result") return openRecent.result;
      if (openRecent?.kind === "command") {
        command = openRecent.command;
      } else {
        const ingestion = await tryBuildIngestionCommand(request, {
          isUnpackagedE2e: () =>
            !app.isPackaged && process.env.SERPENT_E2E === "1",
          e2eEnv: (name) => process.env[name],
          workerAvailable: () => ctx.workerClient?.available ?? false,
          requestWorker: (workerCommand) => {
            if (!ctx.workerClient) {
              throw new Error("Library Worker is unavailable.");
            }
            return ctx.workerClient.request(workerCommand);
          },
          logInfo: (scope, message, context) => {
            ctx.logger?.info(scope, message, context);
          },
          logError: (scope, error, context) => {
            ctx.logger?.error(scope, error, context);
          },
          getPendingSequenceOffer: (offerId) =>
            pendingImageSequenceOffers.get(offerId),
          deletePendingSequenceOffer: (offerId) => {
            pendingImageSequenceOffers.delete(offerId);
          },
          setPendingSequenceNextIndex: (offerId, nextSequenceIndex) => {
            const pending = pendingImageSequenceOffers.get(offerId);
            if (pending) pending.nextSequenceIndex = nextSequenceIndex;
          },
          tempPath: () => app.getPath("temp"),
          now: () => new Date(),
          createImageFromBuffer: (buffer) => nativeImage.createFromBuffer(buffer),
          readFileBuffer: (filePath) => readFileSync(filePath),
          clipboardImageDeps: {
            readImage: () => clipboard.readImage(),
            readBuffer: (format) => clipboard.readBuffer(format),
            readHTML: () => clipboard.readHTML(),
            createFromBuffer: (buffer) => nativeImage.createFromBuffer(buffer),
          },
          clipboardAvailableFormats: () => clipboard.availableFormats(),
          readClipboardFilePaths: () =>
            readFilePathsFromClipboard(createFileClipboardDeps()),
          readFileClipboard: () => readFileClipboard(createFileClipboardDeps()),
          readClipboardSequence: readWin32ClipboardSequenceNumber,
          onCutPasteCompleted: (snapshot, assetIds, folderIds) =>
            completeInternalClipboardMove(snapshot, assetIds, folderIds, {
              read: () => readFileClipboard(createFileClipboardDeps()),
              clear: () => clipboard.clear(),
            }),
        });
        if (ingestion?.kind === "result") return ingestion.result;
        if (ingestion?.kind === "command") {
          command = ingestion.command;
          clipboardStageDirectory = ingestion.clipboardStageDirectory;
          pastedAssetClipboardSnapshot = ingestion.assetClipboardSnapshot;
          pastedFileClipboardMoveSnapshot = ingestion.fileClipboardMoveSnapshot;
        } else if (
          pickedCustomCoverFilePath
          && request.type === "asset.custom-cover.set-from-dialog.request"
        ) {
          command = {
            type: "asset.custom-cover.set",
            libraryId: request.libraryId,
            assetId: request.assetId,
            source: { kind: "file", filePath: pickedCustomCoverFilePath },
          };
        } else {
          command = await commandFor(
            request,
            request.type === "library.inspect-billfish.request"
              ? {
                  onBillfishSourceSelected: () => {
                    operation = "open-billfish";
                    lifecyclePublished = true;
                    deps.publishLifecycle({
                      type: "library.opening",
                      operation: "open-billfish",
                    });
                  },
                }
              : undefined,
          );
        }
      }
      if (!command || openCancellation?.cancelled) return cancelled();

      const sequenceProbe = await maybeProbeImportSequences(request, command, {
        isUnpackagedE2e: () =>
          !app.isPackaged && process.env.SERPENT_E2E === "1",
        workerAvailable: () => ctx.workerClient?.available ?? false,
        requestWorker: (workerCommand) => {
          if (!ctx.workerClient) {
            throw new Error("Library Worker is unavailable.");
          }
          return ctx.workerClient.request(workerCommand);
        },
        rememberSequenceOffer: rememberImageSequenceOffer,
      });
      if (sequenceProbe?.kind === "result") return sequenceProbe.result;
      if (sequenceProbe?.kind === "command") command = sequenceProbe.command;

      relinkPreviewContext = maybeRememberRelinkPreview(
        request,
        command,
        (libraryId, newRootPath) =>
          pendingRelinkPreviews.create(libraryId, newRootPath),
      );
      if (!ctx.workerClient) throw new Error("Library Worker is unavailable.");

      const lifecycle = await prepareLibraryLifecycle(
        command,
        {
          operation,
          lifecyclePublished,
        },
        {
          closeOpenLibrariesBeforeReplacement,
          publishOpening: (nextOperation) => {
            deps.publishLifecycle({
              type: "library.opening",
              operation: nextOperation,
            });
          },
        },
      );
      if (lifecycle.kind === "result") return lifecycle.result;
      command = lifecycle.command;
      operation = lifecycle.operation;
      previousLibraryPaths = lifecycle.previousLibraryPaths;
      if (lifecycle.clearPendingEagle) pendingEagleOpenSourcePath = undefined;
      if (lifecycle.clearPendingBillfish) {
        pendingBillfishOpenSourcePath = undefined;
      }

      await maybeDelayE2eTrash(command, {
        isUnpackagedE2e: () =>
          !app.isPackaged && process.env.SERPENT_E2E === "1",
        env: (name) => process.env[name],
        delay: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      });

      const viewerRequest =
        command.type === "media.get-preview-artifact" ? command : undefined;
      const viewerWorkerStartedAt =
        VIEWER_TIMING_LOG && viewerRequest !== undefined
          ? performance.now()
          : 0;
      const navigationWorkerStartedAt = navigationTrace
        ? performance.now()
        : 0;
      const workerResult =
        command.type === "sync.probe"
          ? await runSyncProbeWithRetry(command, (probe) => {
              if (!ctx.workerClient) {
                throw new Error("Library Worker is unavailable.");
              }
              return ctx.workerClient.request(probe);
            })
          : await (async () => {
              const traceLibraryRequest = libraryRequestTraceEnabled();
              if (traceLibraryRequest) {
                ctx.logger?.info(
                  "diag.library-request.dispatch",
                  "Dispatching the library command to the Worker.",
                  { workerCommand: command.type },
                );
              }
              const manualRequest =
                request.type === "sync.run.request" ? request : undefined;
              const manualLibraryId = manualRequest?.libraryId;
              if (manualLibraryId !== undefined) {
                const active = manualSyncRuns.get(manualLibraryId);
                manualSyncRuns.set(manualLibraryId, {
                  count: (active?.count ?? 0) + 1,
                  serverId: manualRequest!.serverId,
                  directoryName: manualRequest!.directoryName,
                  savedBindingDuringRun: active?.savedBindingDuringRun ?? false,
                });
              }
              let result: WorkerResult | undefined;
              try {
                result = await ctx.workerClient!.request(command, {
                  consumerId: options.consumerId,
                });
              } finally {
                if (manualLibraryId !== undefined) {
                  const active = manualSyncRuns.get(manualLibraryId);
                  if (active && active.count > 1) {
                    manualSyncRuns.set(manualLibraryId, {
                      ...active,
                      count: active.count - 1,
                    });
                  } else {
                    manualSyncRuns.delete(manualLibraryId);
                    syncAutoScheduler?.manualSyncFinished(
                      manualLibraryId,
                      Boolean(
                        active?.savedBindingDuringRun &&
                          (!result || !result.ok),
                      ),
                    );
                  }
                }
              }
              if (traceLibraryRequest) {
                ctx.logger?.info(
                  "diag.library-request.dispatched",
                  "The Worker answered the library command.",
                  {
                    workerCommand: command.type,
                    ok: result.ok,
                    resultType: result.ok ? result.type : undefined,
                  },
                );
              }
              return result;
            })();

      const clipboardImportId =
        request.type === "asset.import.resolve" ||
        request.type === "asset.import.skip-source-failure" ||
        request.type === "asset.import.abandon"
          ? request.importId
          : undefined;
      const fileMoveSnapshot =
        pastedFileClipboardMoveSnapshot ??
        (clipboardImportId
          ? pendingClipboardMoves.get(clipboardImportId)
          : undefined);
      if (fileMoveSnapshot && workerResult.ok) {
        if (
          workerResult.type === "asset.import.conflicts" ||
          workerResult.type === "asset.import.source-failure"
        ) {
          rememberClipboardMove(workerResult.plan.importId, fileMoveSnapshot);
        } else if (workerResult.type === "asset.import.completed") {
          completeFileClipboardMove(fileMoveSnapshot, {
            read: () => readFileClipboard(createFileClipboardDeps()),
            exists: existsSync,
            write: (paths) =>
              writeFilePathsToClipboard(
                paths,
                createFileClipboardDeps(),
                "cut",
              ),
            clear: () => clipboard.clear(),
          });
          if (clipboardImportId) pendingClipboardMoves.delete(clipboardImportId);
        }
      }
      if (request.type === "asset.import.abandon") {
        pendingClipboardMoves.delete(request.importId);
      }

      if (navigationTrace) {
        navigationTrace.workerReturnedAt = performance.now();
        logNavigationStage("worker-returned", {
          workerRoundTripMs: Math.max(
            0,
            navigationTrace.workerReturnedAt - navigationWorkerStartedAt,
          ),
          mainElapsedMs: Math.max(
            0,
            navigationTrace.workerReturnedAt - navigationTrace.mainEnteredAt,
          ),
          ok: workerResult.ok,
          resultType: workerResult.ok ? workerResult.type : undefined,
        });
      }
      if (viewerWorkerStartedAt > 0) {
        ctx.logger?.info(
          "viewer.preview-worker-timing",
          "Preview request resolved.",
          {
            libraryId: viewerRequest?.libraryId,
            assetId: viewerRequest?.assetId,
            workerMs: Math.round(performance.now() - viewerWorkerStartedAt),
            resultType: workerResult.ok ? workerResult.type : undefined,
            errorCode: workerResult.ok ? undefined : workerResult.error.code,
          },
        );
      }

      const replacementOutcome = await applyLibraryReplacementAfterWorker(
        workerResult,
        {
          cancelled: Boolean(openCancellation?.cancelled),
          previousLibraryPaths,
          operation,
        },
        {
          closeOpenedLibrary: async (libraryId) => {
            if (!ctx.workerClient) {
              throw new Error("Library Worker is unavailable.");
            }
            await ctx.workerClient.request(
              {
                type: "library.close",
                libraryId,
              },
              { consumerId: options.consumerId },
            );
          },
          logError: (scope, error, context) => {
            ctx.logger?.error(scope, error, context);
          },
          reopenLibrariesAfterFailedReplacement,
          publishLifecycle: deps.publishLifecycle,
        },
      );
      if (replacementOutcome) return replacementOutcome;

      const externalSource = await applyExternalLibrarySourceCleanup(
        command,
        workerResult,
        {
          cleanupExternalSource: deps.libraryPersistence.cleanupExternalSource,
        },
      );
      retainExternalSource = externalSource.retainExternalSource;

      maybePrimeNativeDrag(request, workerResult, {
        pendingImportLibraries,
        primeImmediately: (libraryId, assetIds, mode) => {
          void deps.mediaFacade.nativeAssetDragPrimer.primeImmediately(
            libraryId,
            assetIds,
            mode,
          );
        },
      });

      if (!workerResult.ok && relinkPreviewContext) {
        pendingRelinkPreviews.cancel(
          relinkPreviewContext.libraryId,
          relinkPreviewContext.previewId,
        );
      }

      applyLibraryWorkerSideEffects(request, command, workerResult, {
        rememberOpenedLibrary: deps.libraryPersistence.rememberOpenedLibrary,
        removeRecentLibrary,
        recentLibraryPath: deps.libraryPersistence.recentLibraryPath,
        logError: (scope, error, context) => {
          ctx.logger?.error(scope, error, context);
        },
        setPendingEagleOpenSourcePath: (value) => {
          pendingEagleOpenSourcePath = value;
        },
        setPendingBillfishOpenSourcePath: (value) => {
          pendingBillfishOpenSourcePath = value;
        },
        purgePreviewLibrary: (libraryId) => {
          void deps.mediaFacade.getPreviewCache()?.purgeLibrary(libraryId);
        },
        pendingCleanupPath: deps.libraryPersistence.pendingLibraryCleanupPath,
        readPendingCleanupAsidePaths,
        writePendingCleanupAsidePaths,
        retryPendingLibraryCleanups: () => {
          void deps.libraryPersistence.retryPendingLibraryCleanups();
        },
        clearRelinkLibrary: (libraryId) =>
          pendingRelinkPreviews.clearLibrary(libraryId),
        clearSourcePathLibrary: (libraryId) => {
          deps.mediaFacade.sourcePathCache.clearLibrary(libraryId);
          deps.aiRepo.clearLibraryCache(libraryId);
        },
        clearArtifactPathCache: deps.mediaFacade.clearArtifactPathCache,
        cancelArtifactPathBatches: deps.mediaFacade.cancelArtifactPathBatches,
        clearPendingImportsForLibrary: (libraryId) => {
          for (const [importId, pendingLibraryId] of pendingImportLibraries) {
            if (pendingLibraryId !== libraryId) continue;
            pendingImportLibraries.delete(importId);
            pendingImportCollections.delete(importId);
          }
        },
        processAiQueue: (libraryId) => {
          void deps.processAiQueue(libraryId);
        },
        notifyLibraryOpened: (openedInput) => {
          deps.notifyLibraryOpenedSideEffects(openedInput).catch((error) => {
            ctx.logger?.error(
              "plugin.activation.library-opened",
              error,
              {
                libraryId: openedInput.libraryId,
              },
            );
          });
        },
        onLibraryClosed: (libraryId) => {
          deps.getPluginActivationCoordinator()?.onLibraryClosed(libraryId);
          deps.clearPluginAutomationContextsForLibrary(libraryId);
        },
      });

      applySyncWorkerBindings(request, workerResult, {
        readSyncBindings: deps.syncRepo.readSyncBindings,
        writeSyncBindings: deps.syncRepo.writeSyncBindings,
        now: () => new Date(),
      });

      const mediaShellResult = await tryHandleMediaShellWorkerResult(
        request,
        workerResult,
        {
          logInfo: (scope, message, context) => {
            ctx.logger?.info(scope, message, context);
          },
          logError: (scope, error, context) => {
            ctx.logger?.error(scope, error, context);
          },
          openPath: (absolutePath) => shell.openPath(absolutePath),
          showItemInFolder: (absolutePath) => {
            shell.showItemInFolder(absolutePath);
          },
          writeClipboardText: (text) => {
            clipboard.writeText(text);
          },
          writeClipboardFilePaths: (absolutePaths, clipOperation) =>
            writeFilePathsToClipboard(
              absolutePaths,
              createFileClipboardDeps(),
              clipOperation,
            ),
          rememberAssetClipboard: (
            libraryId,
            assetIds,
            clipOperation,
            folderIds,
          ) => {
            const snapshot = readFileClipboard(createFileClipboardDeps());
            const effectiveSnapshot = snapshot.unavailable
              ? (getLastWin32WrittenSnapshotIfUnchanged() ?? snapshot)
              : snapshot;
            assetClipboard.remember(
              libraryId,
              assetIds,
              effectiveSnapshot,
              clipOperation,
              folderIds,
            );
          },
          openWith: (absolutePath) =>
            openPathWithOtherApplication(
              absolutePath,
              createOpenWithDeps(
                ctx.appLocale,
                () =>
                  options.senderWindow ??
                  ctx.windowRouter.lastFocusedWindow() ??
                  ctx.mainWindow ??
                  null,
              ),
            ),
        },
      );
      if (mediaShellResult) return mediaShellResult;

      if (
        request.type === "folder.paste.request" &&
        workerResult.ok &&
        (workerResult.type === "asset.moved" ||
          workerResult.type === "asset.copied")
      ) {
        if (
          workerResult.type === "asset.moved" &&
          command.type === "asset.move" &&
          workerResult.skippedCount === 0
        ) {
          const snapshot = readFileClipboard(createFileClipboardDeps());
          const current = assetClipboard.read(snapshot);
          if (
            current?.libraryId === command.libraryId &&
            JSON.stringify(current.snapshot) ===
              JSON.stringify(pastedAssetClipboardSnapshot)
          ) {
            assetClipboard.completed(command);
            if (!snapshot.unavailable && !assetClipboard.read(snapshot)) {
              clipboard.clear();
            }
          }
        }
        const count =
          workerResult.type === "asset.moved"
            ? workerResult.movedCount
            : workerResult.copiedCount;
        return {
          ok: true,
          type: "asset.import.completed",
          completion: {
            pasteAction:
              count === 0 && workerResult.type === "asset.moved"
                ? "noop"
                : workerResult.type === "asset.moved"
                  ? "move"
                  : "copy",
            importedCount: count,
            fileCount: count,
            assetCount: count,
            replacedCount: 0,
            skippedCount: workerResult.skippedCount,
            assets: workerResult.assets,
          },
        } satisfies RendererResult;
      }

      const importPostProcess = await applyImportWorkerResult(
        request,
        workerResult,
        {
          pendingImportLibraries,
          pendingImportCollections,
          logError: (scope, error, context) => {
            ctx.logger?.error(scope, error, context);
          },
          requestWorker: (workerCommand) => {
            if (!ctx.workerClient) {
              throw new Error("Library Worker is unavailable.");
            }
            return ctx.workerClient.request(workerCommand);
          },
          enqueueAutoAnalyzeAfterImport: (
            libraryId,
            assetIds,
            importedFolderId,
          ) => {
            void deps.enqueueAutoAnalyzeAfterImport(
              libraryId,
              assetIds,
              importedFolderId,
            );
          },
        },
      );
      if (importPostProcess) return importPostProcess;

      const recoveryReport = tryHandleRecoveryReport(request, workerResult, {
        showItemInFolder: (absolutePath) => {
          shell.showItemInFolder(absolutePath);
        },
        logError: (scope, error) => {
          ctx.logger?.error(scope, error);
        },
      });
      if (recoveryReport) return recoveryReport;

      const rendererWorkerResult = mapBillfishInspectedDisplayName(
        command,
        workerResult,
      );
      const result = toRendererResult(
        rendererWorkerResult,
        relinkPreviewContext?.previewId,
      );
      if (navigationTrace) {
        const responseReadyAt = performance.now();
        logNavigationStage("main-response-ready", {
          mainPostProcessMs:
            navigationTrace.workerReturnedAt === undefined
              ? 0
              : Math.max(0, responseReadyAt - navigationTrace.workerReturnedAt),
          mainTotalMs: Math.max(
            0,
            responseReadyAt - navigationTrace.mainEnteredAt,
          ),
          ok: result.ok,
          resultType: result.ok ? result.type : undefined,
        });
      }
      applyLibraryRendererLifecycle(command, result, workerResult, operation, {
        removeRecentLibrary,
        recentLibraryPath: deps.libraryPersistence.recentLibraryPath,
        logError: (scope, error) => {
          ctx.logger?.error(scope, error);
        },
        unblockLibraryMediaReads,
        publishLifecycle: deps.publishLifecycle,
        clearNativeAssetDragCache: deps.mediaFacade.clearNativeAssetDragCache,
        clearActiveRecentLibrary,
      });
      if (!result.ok) return result;
      logNavigationStage("main-return", {
        mainToIpcReturnMs:
          navigationTrace?.workerReturnedAt === undefined
            ? undefined
            : Math.max(0, performance.now() - navigationTrace.workerReturnedAt),
      });
      return result;
    } catch (error) {
      if (relinkPreviewContext) {
        pendingRelinkPreviews.cancel(
          relinkPreviewContext.libraryId,
          relinkPreviewContext.previewId,
        );
      }
      ctx.logger?.error("main.library-request", error);
      if (previousLibraryPaths.length > 0) {
        await reopenLibrariesAfterFailedReplacement(previousLibraryPaths);
      }
      const publicError =
        error instanceof ExternalLibraryArchiveError
          ? createPublicError(error.publicCode, error.reason)
          : error instanceof LibraryParentError
            ? createPublicError(error.code, error.reason)
            : error instanceof WorkerRequestTimeoutError
              ? createPublicError("INTERNAL_ERROR")
              : toPublicError(error);
      if (operation) {
        deps.publishLifecycle({
          type: "library.open-failed",
          operation,
          error: publicError,
        });
      }
      return { ok: false, error: publicError };
    } finally {
      if (activeLibraryOpenCancellation === openCancellation) {
        activeLibraryOpenCancellation = undefined;
      }
      if (deleteFromDiskLibraryId) {
        endLibraryDeleteMediaFence(deleteFromDiskLibraryId);
      }
      if (!retainExternalSource) {
        await deps.libraryPersistence.cleanupExternalSource(
          externalSourceRootFromCommand(command),
        );
      }
      if (clipboardStageDirectory) {
        try {
          cleanupClipboardImage(clipboardStageDirectory);
        } catch (error) {
          ctx.logger?.error("desktop-ingestion.clipboard-cleanup", error);
        }
      }
    }
  }

  function registerLibraryRequestIpc(): void {
    ipcMain.handle(LIBRARY_REQUEST_CHANNEL, (event, input: unknown) => {
      if (!isAuthorizedWindowSender(ctx, event.sender)) {
        return {
          ok: false,
          error: createPublicError("INTERNAL_ERROR"),
        } satisfies RendererResult;
      }
      const senderWindow = resolveWindowForSender(ctx, event.sender);
      return handleLibraryRequest(input, {
        consumerId: performanceConsumerIdForWindow(event.sender.id),
        ...(senderWindow ? { senderWindow } : {}),
      });
    });
  }

  return {
    pendingImageSequenceOffers,
    startSyncAutoScheduler,
    stopSyncAutoScheduler,
    handleLibraryRequest,
    registerLibraryRequestIpc,
  };
}

export type LibraryRequestPipeline = ReturnType<
  typeof createLibraryRequestPipeline
>;
