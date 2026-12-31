import path from "node:path";

import { app, BrowserWindow } from "electron";

import { createPluginDomainEvent } from "../../plugins/plugin-domain-events";
import { toWireAiAnalysisSettings } from "../../shared/ai-analysis-settings";
import { AI_ANALYSIS_QUEUE_BATCH_SIZE } from "../../shared/ai-concurrency";
import { DEFAULT_AI_RELIABILITY_SETTINGS } from "../../shared/ai-reliability";
import {
  AI_CLEARED_CHANNEL,
  AI_COMPLETED_CHANNEL,
  AI_PROGRESS_CHANNEL,
  ASSET_CHANGE_CHANNEL,
  EXTENSION_SAVE_COMPLETED_CHANNEL,
  LIBRARY_CHANGED_CHANNEL,
  LIBRARY_LIFECYCLE_CHANNEL,
  PROGRESS_CHANNEL,
} from "../../shared/protocol/channels";
import type { WorkerCommand } from "../../shared/protocol/requests";
import {
  parseAiAnalysisCompletedEvent,
  parseAiContentClearedEvent,
  parseAiProgressEvent,
  parseAssetChangeEvent,
  parseAssetImportedEvent,
  parseExtensionSaveCompletedEvent,
  parseLibraryChangedEvent,
  parseRendererLifecycleEvent,
  type AiAnalysisCompletedEvent,
  type AiContentClearedEvent,
  type AiProgressEvent,
  type AssetChangeEvent,
  type AssetImportedEvent,
  type ExtensionSaveCompletedEvent,
  type LibraryChangedEvent,
  type ProgressEvent,
  type RendererLifecycleEvent,
} from "../../shared/protocol/responses";
import {
  captureAiConnectionSnapshot,
  legacyAiConnectionProfile,
} from "../ai-profile-store";
import { AiQueueScheduler } from "../ai-queue-scheduler";
import {
  readExtensionBrowseFolderIds,
  recordExtensionBrowseFolder,
} from "../extension-recent-browse-folders";
import { resolveExtensionSaveRouting } from "../extension-save-context";
import { mapWorkerSaveFailure } from "../extension-save-disposition";
import {
  createExtensionServer,
  extensionCollectionSummaries,
  reapExtensionUploadStaging,
  type ExtensionServer,
  type ListCollectionsDisposition,
  type ListFoldersDisposition,
  type SaveIntent,
  type SaveIntentDisposition,
  type SaveOnlineIntent,
  type SaveUploadDisposition,
  type SaveUploadRequest,
} from "../extension-server";
import type { NetworkService } from "../network-service";
import type { PluginActivationCoordinator } from "../plugin-activation-coordinator";
import {
  SegmentedMediaTransferManager,
  SegmentedSourceValidationError,
  type SegmentedMediaCommitInput,
} from "../segmented-media-transfer";
import { sendToLiveWebContents } from "../web-contents-send";
import type { LibraryWorkerClient } from "../worker-client";
import type { MediaArtifactFacade } from "./media-and-online-facade";
import type {
  AiConfigurationRepository,
  EmbeddingConfigurationRepository,
} from "./persistence-repositories";
import {
  broadcastToWorkspaceWindows,
  type MainRuntimeContext,
} from "./runtime-context";

// ── Worker Event Fan-Out, Crash Recovery & AI Queue Coordinator ──────────

export function createWorkerEventAndAiCoordinator(
  ctx: MainRuntimeContext,
  deps: {
    aiRepo: AiConfigurationRepository;
    embeddingRepo: EmbeddingConfigurationRepository;
    mediaFacade: MediaArtifactFacade;
    getPluginActivationCoordinator: () => PluginActivationCoordinator | undefined;
    pluginThumbnailExtensionsFor: (libraryId: string) => string[];
    notifyLibraryOpenedSideEffects: (input: {
      libraryId: string;
      libraryDirectory: string;
    }) => Promise<void>;
  },
) {
  const aiQueueScheduler = new AiQueueScheduler(processAiQueueBatch, {
    batchSize: AI_ANALYSIS_QUEUE_BATCH_SIZE,
    baseRetryDelayMs: DEFAULT_AI_RELIABILITY_SETTINGS.retryBaseDelayMs,
    maxRetryDelayMs: DEFAULT_AI_RELIABILITY_SETTINGS.retryMaxDelayMs,
    retryJitterRatio: DEFAULT_AI_RELIABILITY_SETTINGS.retryJitterRatio,
  });

  function publishLifecycle(event: RendererLifecycleEvent): void {
    broadcastToWorkspaceWindows(
      ctx,
      LIBRARY_LIFECYCLE_CHANNEL,
      parseRendererLifecycleEvent(event),
    );
  }

  function publishAssetChange(event: AssetChangeEvent): void {
    const parsed = parseAssetChangeEvent(event);
    deps.mediaFacade.sourcePathCache.clearLibrary(parsed.libraryId);
    deps.mediaFacade.evictArtifactPathCache(parsed.libraryId);
    if (parsed.nativeDragPathsChanged === true || parsed.source === "watcher") {
      const visibleDragIds = deps.mediaFacade.lastVisibleDragAssetIds.get(parsed.libraryId);
      deps.mediaFacade.clearNativeAssetDragCache(parsed.libraryId);
      if (visibleDragIds) {
        deps.mediaFacade.lastVisibleDragAssetIds.set(parsed.libraryId, visibleDragIds);
        deps.mediaFacade.nativeAssetDragPrimer.scheduleVisible(
          parsed.libraryId,
          visibleDragIds,
        );
      }
    }
    deps.embeddingRepo.catchUpAll(parsed.libraryId);
    deps.getPluginActivationCoordinator()?.fanOutDomainEvent(
      createPluginDomainEvent({
        kind: "asset.changed",
        libraryId: parsed.libraryId,
        summary: {
          ...(parsed.arrivals ? { arrivals: parsed.arrivals } : {}),
          changedCount: parsed.changedCount,
          missingCount: parsed.missingCount,
          ...(parsed.source === undefined ? {} : { source: parsed.source }),
        },
      }),
    );
    broadcastToWorkspaceWindows(ctx, ASSET_CHANGE_CHANNEL, parsed);
  }

  function publishAssetsImported(event: AssetImportedEvent): void {
    const parsed = parseAssetImportedEvent(event);
    const domainEvent = createPluginDomainEvent({
      kind: "asset.imported",
      libraryId: parsed.libraryId,
      summary: {
        assetIds: parsed.assetIds,
        source: parsed.source,
        ...(parsed.targetFolderId === undefined
          ? {}
          : { targetFolderId: parsed.targetFolderId }),
      },
    });
    deps.getPluginActivationCoordinator()?.fanOutDomainEvent(domainEvent);
  }

  function publishLibraryChanged(event: LibraryChangedEvent): void {
    const parsed = parseLibraryChangedEvent(event);
    deps.getPluginActivationCoordinator()?.fanOutDomainEvent(
      createPluginDomainEvent({
        kind: "library.changed",
        libraryId: parsed.libraryId,
        summary: {
          changeSequence: parsed.changeSequence,
        },
      }),
    );
    broadcastToWorkspaceWindows(ctx, LIBRARY_CHANGED_CHANNEL, parsed);
  }

  function publishExtensionSaveCompleted(
    windowId: number | null,
    event: ExtensionSaveCompletedEvent,
  ): void {
    const target =
      windowId === null
        ? (ctx.windowRouter.lastFocusedWindow() ?? ctx.mainWindow)
        : (ctx.windowRouter.window(windowId) ??
          BrowserWindow.getAllWindows().find((window) => window.id === windowId));
    if (!target || target.isDestroyed()) return;
    sendToLiveWebContents(
      target.webContents,
      EXTENSION_SAVE_COMPLETED_CHANNEL,
      parseExtensionSaveCompletedEvent(event),
    );
  }

  function publishProgress(event: ProgressEvent): void {
    broadcastToWorkspaceWindows(ctx, PROGRESS_CHANNEL, event);
  }

  function publishAiProgress(event: AiProgressEvent): void {
    broadcastToWorkspaceWindows(
      ctx,
      AI_PROGRESS_CHANNEL,
      parseAiProgressEvent(event),
    );
  }

  function publishAiCompleted(event: AiAnalysisCompletedEvent): void {
    broadcastToWorkspaceWindows(
      ctx,
      AI_COMPLETED_CHANNEL,
      parseAiAnalysisCompletedEvent(event),
    );
  }

  function publishAiCleared(event: AiContentClearedEvent): void {
    broadcastToWorkspaceWindows(
      ctx,
      AI_CLEARED_CHANNEL,
      parseAiContentClearedEvent(event),
    );
  }

  async function processAiQueue(libraryId: string): Promise<void> {
    try {
      const config = deps.aiRepo.loadAiConfig();
      aiQueueScheduler.setRetryPolicy(config.reliabilitySettings);
      await aiQueueScheduler.trigger(libraryId);
    } catch (error) {
      ctx.logger?.error("ai.queue.config", error, { libraryId });
    }
  }

  async function enqueueAutoAnalyzeAfterImport(
    libraryId: string,
    importedAssetIds: string[],
    folderId?: string,
  ): Promise<void> {
    try {
      const resolved = await deps.aiRepo.resolveLibraryAiConfig(libraryId);
      const config = resolved.effective;
      if (!config.autoAnalyzeEnabled || !config.hasKey || !config.apiFormat) return;
      if ((importedAssetIds.length === 0 && !folderId) || !ctx.workerClient) return;

      const result = await ctx.workerClient.request({
        type: "ai.enqueue-analysis",
        libraryId,
        ...(importedAssetIds.length > 0 ? { assetIds: importedAssetIds } : {}),
        ...(folderId ? { folderId } : {}),
      });
      if (result.ok && result.type === "ai.jobs.enqueued") {
        ctx.logger?.info(
          "auto-analyze",
          `Enqueued ${result.enqueued} AI analysis jobs after import.`,
        );
        await processAiQueue(libraryId);
      }
    } catch (error) {
      ctx.logger?.error("auto-analyze", error);
    }
  }

  const aiQueueCancelEpochByLibrary = new Map<string, number>();

  function cancelAiQueue(libraryId: string): void {
    aiQueueCancelEpochByLibrary.set(
      libraryId,
      (aiQueueCancelEpochByLibrary.get(libraryId) ?? 0) + 1,
    );
    aiQueueScheduler.cancelLibrary(libraryId);
  }

  async function processAiQueueBatch(
    libraryId: string,
    maxJobs: number,
  ): Promise<{ processed: number; requeued: number }> {
    const startCancelEpoch = aiQueueCancelEpochByLibrary.get(libraryId) ?? 0;
    let resolved: Awaited<ReturnType<AiConfigurationRepository["resolveLibraryAiConfig"]>>;
    try {
      resolved = await deps.aiRepo.resolveLibraryAiConfig(libraryId);
    } catch (error) {
      ctx.logger?.error("ai.queue.config", error, { libraryId });
      return { processed: 0, requeued: 0 };
    }
    const config = resolved.effective;
    if (resolved.bindingStatus === "missing_profile") {
      return { processed: 0, requeued: 0 };
    }
    const activeProfile = config.profiles.find(
      (profile) => profile.id === resolved.resolvedProfileId,
    );
    const legacyFallbackAvailable =
      !activeProfile &&
      resolved.resolvedProfileId === null &&
      !deps.aiRepo.hasCompletedAiProfileMigration() &&
      Boolean(config.apiFormat);
    if (!config.hasKey || !ctx.workerClient || (!activeProfile && !legacyFallbackAvailable)) {
      return { processed: 0, requeued: 0 };
    }
    try {
      const baseProfile =
        activeProfile ??
        legacyAiConnectionProfile({
          apiFormat: config.apiFormat,
          model: config.model,
          baseUrl: config.baseUrl,
        });
      const profile = {
        ...baseProfile,
        model: config.model || baseProfile.model,
      };
      const apiKey = activeProfile
        ? deps.aiRepo.getDecryptedProfileApiKey(activeProfile.id)
        : deps.aiRepo.getDecryptedApiKey();
      const connection = captureAiConnectionSnapshot(profile, apiKey);
      const sliceSize = Math.max(1, Math.min(config.concurrencyLimit, 8));
      let processed = 0;
      let requeued = 0;
      while (processed < maxJobs) {
        if ((aiQueueCancelEpochByLibrary.get(libraryId) ?? 0) !== startCancelEpoch) {
          break;
        }
        const requested = Math.min(sliceSize, maxJobs - processed);
        const result = await ctx.workerClient.request({
          type: "ai.process-queue",
          libraryId,
          apiFormat: connection.apiFormat,
          model: connection.model,
          apiKey: connection.apiKey,
          ...(connection.baseUrl.trim() ? { baseUrl: connection.baseUrl.trim() } : {}),
          enabledFields: {
            description: config.descriptionEnabled,
            tags: config.tagEnabled,
            rating: config.ratingEnabled,
          },
          analysisSettings: toWireAiAnalysisSettings(config.analysisSettings),
          languages: config.languages,
          concurrencyLimit: config.concurrencyLimit,
          maxAnalysisImageEdgePx: config.maxAnalysisImageEdgePx,
          requestTimeoutMs: config.reliabilitySettings.requestTimeoutMs,
          maxAttempts: config.reliabilitySettings.maxAttempts,
          maxJobs: requested,
        });
        if (!result.ok) {
          ctx.logger?.error(
            "ai.queue.process",
            new Error(`Worker rejected AI queue batch: ${result.error.code}`),
          );
          break;
        }
        if (result.type !== "ai.jobs.processed") {
          ctx.logger?.error(
            "ai.queue.process",
            new Error(`Unexpected AI queue result: ${result.type}`),
          );
          break;
        }
        processed += result.processed;
        requeued += result.requeued;
        if (result.requeued > 0 || result.processed < requested) break;
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      return { processed, requeued };
    } catch (error) {
      ctx.logger?.error("ai.queue.process", error);
      return { processed: 0, requeued: 0 };
    }
  }

  function bindWorkerRecovery(
    activeWorkerClient: LibraryWorkerClient,
    activeNetworkService: NetworkService,
  ): void {
    let workerRecoveryEpoch = 0;
    activeWorkerClient.onRecovery((event) => {
      if (event.state === "recovering") {
        workerRecoveryEpoch += 1;
        publishLifecycle({ type: "worker.recovering" });
        return;
      }
      if (event.state === "failed") {
        workerRecoveryEpoch += 1;
        publishLifecycle({ type: "worker.failed" });
        return;
      }
      const recoveryEpoch = ++workerRecoveryEpoch;
      for (const libraryId of event.failedLibraryIds) {
        deps.mediaFacade.sourcePathCache.clearLibrary(libraryId);
        deps.mediaFacade.clearArtifactPathCache(libraryId);
        deps.mediaFacade.clearNativeAssetDragCache(libraryId);
      }
      for (const library of event.libraries) {
        deps.mediaFacade.sourcePathCache.clearLibrary(library.libraryId);
        deps.mediaFacade.clearArtifactPathCache(library.libraryId);
        deps.mediaFacade.clearNativeAssetDragCache(library.libraryId);
        activeWorkerClient.publishPluginThumbnailExtensions(
          library.libraryId,
          deps.pluginThumbnailExtensionsFor(library.libraryId),
        );
      }
      activeWorkerClient.publishNetworkProxyConfig(
        activeNetworkService.getRuntimeProxyConfig(),
      );
      activeWorkerClient.publishShowMissingLinkedFiles(ctx.showMissingLinkedFiles);

      setTimeout(() => {
        void (async () => {
          if (recoveryEpoch !== workerRecoveryEpoch || !activeWorkerClient.available) return;
          for (const libraryId of event.failedLibraryIds) {
            deps.getPluginActivationCoordinator()?.onLibraryClosed(libraryId);
            publishLifecycle({ type: "library.closed", libraryId });
          }
          for (const library of event.libraries) {
            if (recoveryEpoch !== workerRecoveryEpoch || !activeWorkerClient.available) return;
            try {
              await deps.notifyLibraryOpenedSideEffects({
                libraryId: library.libraryId,
                libraryDirectory: library.libraryPath,
              });
            } catch (error) {
              ctx.logger?.error("worker.recovery.library-side-effects", error, {
                libraryId: library.libraryId,
              });
            }
          }
          if (recoveryEpoch !== workerRecoveryEpoch || !activeWorkerClient.available) return;
          publishLifecycle({
            type: "worker.recovered",
            libraryIds: event.libraries.map((library) => library.libraryId),
            failedLibraryIds: event.failedLibraryIds,
          });
        })().catch((error) => {
          ctx.logger?.error("worker.recovery.main-state", error);
          if (recoveryEpoch === workerRecoveryEpoch && activeWorkerClient.available) {
            publishLifecycle({
              type: "worker.recovered",
              libraryIds: event.libraries.map((library) => library.libraryId),
              failedLibraryIds: event.failedLibraryIds,
            });
          }
        });
      }, 0);
    });
  }

  function clearAiQueue(): void {
    aiQueueScheduler.clearAll();
  }

  return {
    publishLifecycle,
    publishAssetChange,
    publishAssetsImported,
    publishLibraryChanged,
    publishExtensionSaveCompleted,
    publishProgress,
    publishAiProgress,
    publishAiCompleted,
    publishAiCleared,
    processAiQueue,
    cancelAiQueue,
    enqueueAutoAnalyzeAfterImport,
    bindWorkerRecovery,
    clearAiQueue,
  };
}

export type WorkerEventAndAiCoordinator = ReturnType<
  typeof createWorkerEventAndAiCoordinator
>;

// ── Browser Extension HTTP Server & Segmented Transfer Coordinator ───────

export function createExtensionServerCoordinator(
  ctx: MainRuntimeContext,
  deps: {
    focusSerpentWindow: (windowId?: number) => boolean;
    publishExtensionSaveCompleted: (
      windowId: number | null,
      event: ExtensionSaveCompletedEvent,
    ) => void;
    enqueueAutoAnalyzeAfterImport: (
      libraryId: string,
      importedAssetIds: string[],
      folderId?: string,
    ) => Promise<void>;
  },
) {
  let extensionServer: ExtensionServer | undefined;
  let segmentedMediaTransferManager: SegmentedMediaTransferManager | undefined;
  let extensionBrowseFoldersStorePath: string | undefined;
  let lastExtensionTargetWindowId: number | undefined;
  const focusedContexts = new Map<
    number,
    { libraryId: string | null; selectedFolderId?: string }
  >();

  function fallbackMainWindowId(): number | null {
    const win = ctx.windowRouter.lastFocusedWindow() ?? ctx.mainWindow;
    return win && !win.isDestroyed() ? win.id : null;
  }

  function onWindowFocused(windowId: number): void {
    lastExtensionTargetWindowId = windowId;
  }

  function onWindowClosed(windowId: number): void {
    focusedContexts.delete(windowId);
    if (lastExtensionTargetWindowId === windowId) {
      lastExtensionTargetWindowId = ctx.windowRouter.lastFocusedWindow()?.id;
    }
  }

  function recordActiveBrowseContext(
    windowId: number,
    context: { libraryId: string | null; selectedFolderId?: string },
  ): void {
    focusedContexts.set(windowId, context);
    if (context.libraryId) {
      lastExtensionTargetWindowId = windowId;
    }
    if (
      extensionBrowseFoldersStorePath &&
      context.libraryId &&
      context.selectedFolderId
    ) {
      recordExtensionBrowseFolder(
        extensionBrowseFoldersStorePath,
        context.libraryId,
        context.selectedFolderId,
      );
    }
  }

  function getExtensionSaveRouting() {
    const focusedWindow = BrowserWindow.getFocusedWindow();
    return resolveExtensionSaveRouting({
      focusedWindowId: focusedWindow?.id ?? null,
      contexts: focusedContexts,
      lastTargetWindowId: lastExtensionTargetWindowId ?? null,
      mainWindowId: fallbackMainWindowId(),
    });
  }

  function getExtensionSaveContext() {
    return getExtensionSaveRouting().context;
  }

  async function handleListFolders(): Promise<ListFoldersDisposition> {
    if (!ctx.workerClient) {
      return { ok: false, status: 503, reason: "worker unavailable" };
    }
    const saveContext = getExtensionSaveContext();
    if (!saveContext) {
      return { ok: false, status: 503, reason: "no active library" };
    }

    const result = await ctx.workerClient.request({
      type: "folder.list",
      libraryId: saveContext.libraryId,
    });
    if (!result.ok) {
      return {
        ok: false,
        status: result.error.code === "LIBRARY_NOT_OPEN" ? 503 : 422,
        reason: result.error.reason ?? result.error.code,
      };
    }
    if (result.type !== "folder.list") {
      return { ok: false, status: 500, reason: "unexpected worker response" };
    }

    let libraryDisplayName = "Serpent";
    const librariesResult = await ctx.workerClient.request({ type: "library.list" });
    if (librariesResult.ok && librariesResult.type === "library.list") {
      const match = librariesResult.libraries.find(
        (library) => library.libraryId === saveContext.libraryId,
      );
      if (match?.displayName) libraryDisplayName = match.displayName;
    }

    let linkedExtensionFolders: Array<{
      folderId: string;
      name: string;
      relativePath: string;
      assetCount: number;
    }> = [];
    const linkedResult = await ctx.workerClient.request({
      type: "linked-folder.list",
      libraryId: saveContext.libraryId,
    });
    if (linkedResult.ok && linkedResult.type === "linked-folder.list") {
      const rootNames = new Map(
        linkedResult.folders
          .filter((folder) => (folder.relativePath ?? "") === "")
          .map((folder) => [folder.folderId, folder.displayName]),
      );
      linkedExtensionFolders = linkedResult.folders.map((folder) => {
        const rootName =
          (folder.linkedFolderId ? rootNames.get(folder.linkedFolderId) : undefined) ??
          folder.displayName;
        return {
          folderId: folder.folderId,
          name: folder.displayName,
          relativePath:
            (folder.relativePath ?? "") === ""
              ? rootName
              : `${rootName}/${folder.relativePath}`,
          assetCount: folder.assetCount,
        };
      });
    }

    return {
      ok: true,
      libraryDisplayName,
      recentBrowsedFolderIds: (() => {
        let ids = extensionBrowseFoldersStorePath
          ? readExtensionBrowseFolderIds(
              extensionBrowseFoldersStorePath,
              saveContext.libraryId,
            )
          : [];
        if (saveContext.selectedFolderId) {
          ids = [
            saveContext.selectedFolderId,
            ...ids.filter((id) => id !== saveContext.selectedFolderId),
          ];
        }
        return ids;
      })(),
      folders: [
        ...result.folders.map((folder) => ({
          folderId: folder.folderId,
          name: folder.name,
          relativePath: folder.relativePath,
          assetCount: folder.directAssetCount,
        })),
        ...linkedExtensionFolders,
      ],
    };
  }

  async function handleListCollections(): Promise<ListCollectionsDisposition> {
    if (!ctx.workerClient) {
      return { ok: false, status: 503, reason: "worker unavailable" };
    }
    const saveContext = getExtensionSaveContext();
    if (!saveContext) {
      return { ok: false, status: 503, reason: "no active library" };
    }

    const result = await ctx.workerClient.request({
      type: "collection.list",
      libraryId: saveContext.libraryId,
    });
    if (!result.ok) {
      return {
        ok: false,
        status: result.error.code === "LIBRARY_NOT_OPEN" ? 503 : 422,
        reason: result.error.reason ?? result.error.code,
      };
    }
    if (result.type !== "collection.list") {
      return { ok: false, status: 500, reason: "unexpected worker response" };
    }

    let libraryDisplayName = "Serpent";
    const librariesResult = await ctx.workerClient.request({ type: "library.list" });
    if (librariesResult.ok && librariesResult.type === "library.list") {
      const match = librariesResult.libraries.find(
        (library) => library.libraryId === saveContext.libraryId,
      );
      if (match?.displayName) libraryDisplayName = match.displayName;
    }

    return {
      ok: true,
      libraryDisplayName,
      collections: extensionCollectionSummaries(result.collections),
    };
  }

  async function handleSaveIntent(intent: SaveIntent): Promise<SaveIntentDisposition> {
    if (!ctx.workerClient) {
      return { accepted: false, status: 503, reason: "worker unavailable" };
    }

    const focusedWindow = BrowserWindow.getFocusedWindow();
    const saveContext = getExtensionSaveContext();
    if (!saveContext) {
      ctx.logger?.info(
        "extension-server.save",
        focusedWindow
          ? "No active library in focused window; dropping save intent."
          : "No focused Serpent window and no fallback browse context; dropping save intent.",
        {
          focusedWindowId: focusedWindow?.id ?? null,
          lastTargetWindowId: lastExtensionTargetWindowId ?? null,
          mainWindowId: fallbackMainWindowId(),
          contextWindowCount: focusedContexts.size,
        },
      );
      return { accepted: false, status: 503, reason: "no active library" };
    }

    const targetFolderId =
      intent.targetFolderId !== undefined
        ? intent.targetFolderId ?? undefined
        : saveContext.selectedFolderId;

    const command: WorkerCommand = {
      type: "extension.save-from-url",
      libraryId: saveContext.libraryId,
      targetFolderId,
      sourcePageUrl: intent.sourcePageUrl,
      mediaUrl: intent.mediaUrl,
      mediaType: intent.mediaType,
    };

    try {
      const result = await ctx.workerClient.request(command);
      if (!result.ok) {
        ctx.logger?.error(
          "extension-server.save",
          new Error(`Save failed: ${result.error.message}`),
          {
            code: result.error.code,
            reason: result.error.reason,
          },
        );
        return mapWorkerSaveFailure(result);
      }
      ctx.logger?.info("extension-server.save", "Asset saved successfully.", {
        type: result.type,
      });
      if (result.type === "extension.asset-saved" && !result.duplicate) {
        void deps.enqueueAutoAnalyzeAfterImport(saveContext.libraryId, [
          result.asset.assetId,
        ]);
      }
      return {
        accepted: true,
        ...(result.type === "extension.asset-saved" && result.duplicate
          ? { duplicate: true as const }
          : {}),
        ...(result.type === "extension.asset-saved"
          ? { assetId: result.asset.assetId }
          : {}),
      };
    } catch (error) {
      ctx.logger?.error("extension-server.save", error);
      throw error;
    }
  }

  async function handleSaveOnlineIntent(
    intent: SaveOnlineIntent,
  ): Promise<SaveIntentDisposition> {
    if (!ctx.workerClient) {
      return { accepted: false, status: 503, reason: "worker unavailable" };
    }

    const saveContext = getExtensionSaveContext();
    if (!saveContext) {
      return { accepted: false, status: 503, reason: "no active library" };
    }

    const targetFolderId =
      intent.targetFolderId !== undefined
        ? intent.targetFolderId ?? undefined
        : saveContext.selectedFolderId;

    const command: WorkerCommand = {
      type: "online.asset.create",
      libraryId: saveContext.libraryId,
      ...(targetFolderId ? { folderId: targetFolderId } : {}),
      url: intent.url,
      ...(intent.kind ? { kind: intent.kind } : {}),
      ...(intent.title?.trim() ? { title: intent.title.trim() } : {}),
    };

    try {
      const result = await ctx.workerClient.request(command);
      if (!result.ok) {
        ctx.logger?.error(
          "extension-server.save-online",
          new Error(`Online save failed: ${result.error.message}`),
          { code: result.error.code, reason: result.error.reason },
        );
        return mapWorkerSaveFailure(result);
      }
      ctx.logger?.info("extension-server.save-online", "Online asset saved successfully.");
      const onlineAssetId =
        "asset" in result &&
        result.asset &&
        typeof result.asset === "object" &&
        "assetId" in result.asset &&
        typeof result.asset.assetId === "string"
          ? result.asset.assetId
          : undefined;
      return {
        accepted: true,
        ...(onlineAssetId ? { assetId: onlineAssetId } : {}),
      };
    } catch (error) {
      ctx.logger?.error("extension-server.save-online", error);
      throw error;
    }
  }

  async function handleSaveUpload(
    upload: SaveUploadRequest,
  ): Promise<SaveUploadDisposition> {
    if (!ctx.workerClient) {
      return { accepted: false, status: 503, reason: "worker unavailable" };
    }

    const focusedWindow = BrowserWindow.getFocusedWindow();
    const saveRouting = getExtensionSaveRouting();
    const saveContext = saveRouting.context;
    if (!saveContext) {
      ctx.logger?.info(
        "extension-server.save-upload",
        focusedWindow
          ? "No active library in focused window; dropping upload."
          : "No focused Serpent window and no fallback browse context; dropping upload.",
        {
          focusedWindowId: focusedWindow?.id ?? null,
          lastTargetWindowId: lastExtensionTargetWindowId ?? null,
          mainWindowId: fallbackMainWindowId(),
          contextWindowCount: focusedContexts.size,
        },
      );
      return { accepted: false, status: 503, reason: "no active library" };
    }
    if (
      upload.expectedLibraryId !== undefined &&
      upload.expectedLibraryId !== saveContext.libraryId
    ) {
      return {
        accepted: false,
        status: 409,
        reason: "the original library is no longer active",
      };
    }

    const targetFolderId = upload.targetCollectionId
      ? undefined
      : upload.targetFolderId !== undefined
        ? upload.targetFolderId ?? undefined
        : saveContext.selectedFolderId;

    const command: WorkerCommand = {
      type: "extension.save-from-file",
      kind: upload.kind,
      libraryId: saveContext.libraryId,
      targetFolderId,
      sourcePageUrl: upload.sourcePageUrl,
      mediaUrl: upload.mediaUrl,
      stagedFilePath: upload.stagedFilePath,
      contentType: upload.contentType,
      filename: upload.filename,
    };

    try {
      const result = await ctx.workerClient.request(command);
      if (!result.ok) {
        ctx.logger?.error(
          "extension-server.save-upload",
          new Error(`Upload save failed: ${result.error.message}`),
          {
            code: result.error.code,
            reason: result.error.reason,
          },
        );
        return mapWorkerSaveFailure(result);
      }
      if (result.type !== "extension.asset-saved") {
        return { accepted: false, status: 500, reason: "unexpected worker response" };
      }
      if (upload.targetCollectionId) {
        const added = await ctx.workerClient.request({
          type: "collection.assets.add",
          libraryId: saveContext.libraryId,
          collectionId: upload.targetCollectionId,
          assetIds: [result.asset.assetId],
        });
        if (!added.ok || added.type !== "collection.assets.added") {
          const detail = added.ok
            ? "unexpected worker response"
            : added.error.reason ?? added.error.code;
          return {
            accepted: false,
            status: !added.ok && added.error.code === "LIBRARY_NOT_OPEN" ? 503 : 422,
            reason: `未能加入合集：${detail}`,
          };
        }
      }
      ctx.logger?.info("extension-server.save-upload", "Asset saved successfully.", {
        type: result.type,
        byteLength: upload.byteLength,
        assetId: result.asset.assetId,
      });
      if (upload.focusAppAfterSave) {
        deps.focusSerpentWindow(saveRouting.targetWindowId ?? undefined);
      }
      if (upload.revealInLibrary) {
        deps.publishExtensionSaveCompleted(saveRouting.targetWindowId, {
          type: "extension.save.completed",
          libraryId: saveContext.libraryId,
          asset: result.asset,
        });
      }
      if (!result.duplicate) {
        void deps.enqueueAutoAnalyzeAfterImport(saveContext.libraryId, [
          result.asset.assetId,
        ]);
      }
      return {
        accepted: true,
        assetId: result.asset.assetId,
        ...(result.duplicate ? { duplicate: true as const } : {}),
      };
    } catch (error) {
      ctx.logger?.error("extension-server.save-upload", error);
      throw error;
    }
  }

  async function handleUndoExtensionAsset(
    assetId: string,
  ): Promise<{ ok: true } | { ok: false; status: number; reason: string }> {
    if (!ctx.workerClient) {
      return { ok: false, status: 503, reason: "worker unavailable" };
    }
    const saveContext = getExtensionSaveContext();
    if (!saveContext) {
      return { ok: false, status: 503, reason: "no active library" };
    }
    const result = await ctx.workerClient.request({
      type: "asset.trash",
      libraryId: saveContext.libraryId,
      assetIds: [assetId],
    });
    if (!result.ok) {
      return {
        ok: false,
        status: result.error.code === "LIBRARY_NOT_OPEN" ? 503 : 422,
        reason: result.error.reason ?? result.error.message ?? result.error.code,
      };
    }
    return { ok: true };
  }

  async function handleMoveExtensionAsset(input: {
    assetId: string;
    targetFolderId: string | null;
  }): Promise<{ ok: true } | { ok: false; status: number; reason: string }> {
    if (!ctx.workerClient) {
      return { ok: false, status: 503, reason: "worker unavailable" };
    }
    const saveContext = getExtensionSaveContext();
    if (!saveContext) {
      return { ok: false, status: 503, reason: "no active library" };
    }
    const result = await ctx.workerClient.request({
      type: "asset.move",
      libraryId: saveContext.libraryId,
      assetIds: [input.assetId],
      targetFolderId: input.targetFolderId,
    });
    if (!result.ok) {
      return {
        ok: false,
        status: result.error.code === "LIBRARY_NOT_OPEN" ? 503 : 422,
        reason: result.error.reason ?? result.error.message ?? result.error.code,
      };
    }
    return { ok: true };
  }

  async function commitSegmentedMediaTransfer(
    transfer: SegmentedMediaCommitInput,
  ): Promise<{ duplicate?: true }> {
    if (!ctx.workerClient) throw new Error("Worker unavailable");
    const result = await ctx.workerClient.request({
      type: "extension.save-segmented-video",
      libraryId: transfer.target.libraryId,
      transferId: transfer.sessionId,
      ...(transfer.target.targetFolderId === undefined
        ? {}
        : { targetFolderId: transfer.target.targetFolderId }),
      sourcePageUrl: transfer.sourcePageUrl,
      mediaUrl: transfer.mediaUrl,
      stagingDirectory: transfer.stagingDirectory,
      contentType: "video/mp4",
      filename: transfer.filename,
      protocol: transfer.protocol,
      totalBytes: transfer.totalBytes,
      tracks: transfer.tracks,
    });
    if (!result.ok) {
      if (result.errorCode === "SEGMENTED_SOURCE_VALIDATION") {
        throw new SegmentedSourceValidationError(
          result.error.reason ?? "The selected video failed media validation.",
        );
      }
      throw new Error(result.error.reason ?? result.error.code);
    }
    if (result.type !== "extension.asset-saved") {
      throw new Error("Unexpected segmented media worker response");
    }

    if (transfer.target.targetCollectionId) {
      const added = await ctx.workerClient.request({
        type: "collection.assets.add",
        libraryId: transfer.target.libraryId,
        collectionId: transfer.target.targetCollectionId,
        assetIds: [result.asset.assetId],
      });
      if (!added.ok || added.type !== "collection.assets.added") {
        throw new Error(
          added.ok
            ? "Unable to add the asset to its collection"
            : added.error.reason ?? added.error.code,
        );
      }
    }
    ctx.logger?.info(
      "extension-server.segmented-media",
      "Segmented video saved successfully.",
      {
        transferId: transfer.sessionId,
        byteLength: transfer.totalBytes,
        assetId: result.asset.assetId,
      },
    );
    if (transfer.focusAppAfterSave) {
      deps.focusSerpentWindow(transfer.target.targetWindowId ?? undefined);
    }
    if (transfer.revealInLibrary) {
      deps.publishExtensionSaveCompleted(transfer.target.targetWindowId ?? null, {
        type: "extension.save.completed",
        libraryId: transfer.target.libraryId,
        asset: result.asset,
      });
    }
    if (!result.duplicate) {
      void deps.enqueueAutoAnalyzeAfterImport(transfer.target.libraryId, [
        result.asset.assetId,
      ]);
    }
    return result.duplicate ? { duplicate: true } : {};
  }

  async function cancelSegmentedMediaWorkerTransfer(transferId: string): Promise<void> {
    if (!ctx.workerClient) return;
    const result = await ctx.workerClient.request({
      type: "extension.cancel-segmented-video",
      transferId,
    });
    if (!result.ok) throw new Error(result.error.reason ?? result.error.code);
    if (result.type !== "extension.segmented-video.cancelled") {
      throw new Error("Unexpected segmented media cancellation response");
    }
  }

  async function startExtensionServer(uploadStagingRoot: string): Promise<void> {
    extensionBrowseFoldersStorePath = path.join(
      app.getPath("userData"),
      "extension-recent-browse-folders.json",
    );
    try {
      segmentedMediaTransferManager = new SegmentedMediaTransferManager(
        app.getPath("temp"),
        {
          resolveTarget: async (request) => {
            const routing = getExtensionSaveRouting();
            const context = routing.context;
            if (!context) return undefined;
            const targetFolderId = request.targetCollectionId
              ? undefined
              : request.targetFolderId !== undefined
                ? request.targetFolderId ?? undefined
                : context.selectedFolderId;
            return {
              libraryId: context.libraryId,
              ...(targetFolderId === undefined ? {} : { targetFolderId }),
              ...(request.targetCollectionId === undefined
                ? {}
                : { targetCollectionId: request.targetCollectionId }),
              targetWindowId: routing.targetWindowId,
            };
          },
          commit: commitSegmentedMediaTransfer,
          cancelCommit: cancelSegmentedMediaWorkerTransfer,
        },
      );
      await segmentedMediaTransferManager.initialize();
      await reapExtensionUploadStaging(uploadStagingRoot, (error) => {
        ctx.logger?.error("extension-server.stale-upload", error);
      });
      extensionServer = await createExtensionServer({
        port: 19876,
        uploadStagingRoot,
        segmentedMediaTransferManager,
        onListFolders: handleListFolders,
        onListCollections: handleListCollections,
        onSaveIntent: handleSaveIntent,
        onSaveOnline: handleSaveOnlineIntent,
        onSaveUpload: handleSaveUpload,
        onUndoAsset: handleUndoExtensionAsset,
        onMoveAsset: handleMoveExtensionAsset,
        onError: (err) => ctx.logger?.error("extension-server", err),
      });
      ctx.logger?.info(
        "extension-server",
        `Browser extension server started on port ${extensionServer.port}.`,
      );
    } catch (error) {
      ctx.logger?.error("extension-server", error);
    }
  }

  function closeExtensionLoopback(): Promise<void> {
    const segmentedTransferClose =
      segmentedMediaTransferManager?.dispose() ?? Promise.resolve();
    segmentedMediaTransferManager = undefined;
    try {
      extensionServer?.server.close();
    } catch (error) {
      ctx.logger?.error("extension-server", error);
    }
    extensionServer = undefined;
    return segmentedTransferClose;
  }

  return {
    onWindowFocused,
    onWindowClosed,
    recordActiveBrowseContext,
    startExtensionServer,
    closeExtensionLoopback,
  };
}

export type ExtensionServerCoordinator = ReturnType<
  typeof createExtensionServerCoordinator
>;
