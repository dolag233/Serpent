import type { ParentPort } from 'electron';

import { ThumbnailCompletionFanout } from '../../shared/thumbnail-completion-fanout';
import { isBenignThumbnailErrorCode } from '../../shared/thumbnail-support';
import {
  claimIdsForThumbnailWave,
  resolveViewportClaimIds,
  ViewportPriorityOverlay,
} from '../../shared/viewport-priority';
import type { AiJobAbortRegistry } from '../ai/job-abort-registry';
import { DeferredThumbnailAdmission } from '../deferred-thumbnail-admission';
import type { InteractiveScheduler } from '../interactive-scheduler';
import type { LibraryGenerationRegistry } from '../library-generation';
import {
  THUMBNAIL_VISIBLE_PAGE_SIZE,
  type LibraryService,
  type MediaQueueWakeRef,
  type RawMetadataBackfillAdmissionState,
  type VisibleImageDimensions,
} from '../library-service';
import { workerMediaDecodeWaveSize } from '../media-concurrency';
import { mediaResourceGuard } from '../media-resource-guard';
import { RawMetadataBackfillAdmissionGate } from '../raw-metadata-backfill-gate';
import {
  StartupBurstGateRegistry,
  type StartupBurstGateToken,
} from '../startup-burst-gate';
import { VisibleDimensionProbeCoordinator } from '../visible-dimension-probe-coordinator';
import {
  isViewportOnlyThumbnailWave,
  shouldRunThumbnailBackgroundRepair,
} from '../visible-window-policy';
import type { WorkerMainRenderAndPluginBridge } from './main-render-and-plugin-bridge';

const THUMBNAIL_QUEUE_FAILURE_RETRY_BASE_MS = 1_000;
const THUMBNAIL_QUEUE_FAILURE_RETRY_MAX_MS = 30_000;
const THUMBNAIL_VISIBLE_PRIORITY = 350;
const RECONCILED_PRIMARY_ASSET_BATCH_SIZE = 100;
const PRIMARY_MEDIA_JOB_KINDS = [
  'generate_thumbnail',
  'generate_video_poster',
] as const;
const SECONDARY_MEDIA_JOB_KINDS = [
  'extract_metadata',
  'generate_contact_sheet',
  'generate_webm_proxy',
  'generate_audio_proxy',
  'extract_palette',
] as const;
const SECONDARY_MEDIA_BATCH_SIZE = Math.max(1, Math.min(8, workerMediaDecodeWaveSize()));
const SECONDARY_MEDIA_BACKLOG_YIELD_MS = 10;
const SECONDARY_MEDIA_IDLE_TURN_MS = 50;
const RAW_METADATA_BACKFILL_BATCH_SIZE = 256;

type ReconciledPrimaryBatch = {
  assetIds: string[];
  superseded: boolean;
};

export type ThumbnailScheduleScene =
  | 'startup'
  | 'refresh'
  | 'visible'
  | 'linked'
  | 'restore'
  | 'mutation'
  | 'cover';

export interface ScheduleThumbnailQueueOptions {
  assetIds?: string[];
  limit?: number;
  priority?: number;
  repairFailed?: boolean;
  retryFailed?: boolean;
  skipStaleRepair?: boolean;
  processMaxJobs?: number;
  preemptVisible?: boolean;
  skipInitialEnqueue?: boolean;
  origin?: 'automatic' | 'explicit';
  skipBackgroundRepair?: boolean;
  suppressSecondaryQueue?: boolean;
  onQueueIdle?: (outcome?: {
    aborted: boolean;
    failed: boolean;
    rescheduled?: boolean;
  }) => void;
}

function thumbnailFailureReason(errorCode: string): string {
  switch (errorCode) {
    case 'MEDIA_RESOURCE_EXHAUSTED':
      return '系统内存压力过高，缩略图任务已延迟重试；请稍后再试。';
    case 'FFMPEG_REQUIRED':
      return '无法生成视频缩略图（媒体组件不可用）。请重新安装或修复 Serpent 后重试。';
    case 'OIIO_REQUIRED':
      return '缺少 OpenImageIO，无法解码此图片。请安装图像组件后重试。';
    case 'SHARP_UNAVAILABLE':
      return '图片解码组件不可用。请重新安装或更新 Serpent 后重试。';
    case 'SOURCE_NOT_FOUND':
      return '源文件不存在或当前不可访问。请恢复文件后重试。';
    default:
      return '缩略图生成失败，文件可能损坏或格式不受支持。请检查源文件后重试。';
  }
}

function isHighPriorityThumbnailQueue(options: {
  assetIds?: readonly string[];
  priority?: number;
}): boolean {
  return (
    options.assetIds !== undefined &&
    options.priority !== undefined &&
    options.priority >= THUMBNAIL_VISIBLE_PRIORITY
  );
}

/**
 * Cooperative Priority & Fairness Scheduler managing primary preview/thumbnail waves,
 * viewport preemption, reconciliation backfill, dimension header probes, and
 * idle-gated secondary derivatives (palettes, proxies, contact sheets, RAW metadata).
 */
export function createWorkerMediaQueueScheduler(deps: {
  parentPort: ParentPort;
  libraryService: LibraryService;
  mainBridge: WorkerMainRenderAndPluginBridge;
  interactiveScheduler: InteractiveScheduler;
  libraryGenerationRegistry: LibraryGenerationRegistry;
  aiJobAbortRegistry: AiJobAbortRegistry;
  publishAiProgress: (libraryId: string) => void;
  traceActivity: <T>(label: string, work: () => Promise<T>) => Promise<T>;
  workerCmdLogEnabled: boolean;
  rawMetadataExhaustionEnabled: boolean;
}) {
  const { libraryService, parentPort } = deps;

  const activeThumbnailQueues = new Set<string>();
  const rescheduledThumbnailQueues = new Set<string>();
  const activeThumbnailQueueControllers = new Map<string, AbortController>();
  const activeForegroundPrimaryWaves = new Map<string, AbortController>();
  const activeThumbnailQueueAssetScopes = new Map<
    string,
    {
      current: string[] | undefined;
      wakeRef?: MediaQueueWakeRef;
      wakePending?: NodeJS.Immediate;
    }
  >();
  const pendingThumbnailQueueAborts = new Set<string>();
  const deferredMediaResourceRetries = new Map<string, ReturnType<typeof setTimeout>>();
  const pendingThumbnailQueueFailureRetries = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  const thumbnailQueueFailureAttempts = new Map<string, number>();
  const pendingThumbnailQueueFailureRecoveries = new Set<string>();
  const closingLibraryIds = new Set<string>();
  const pendingVisibleThumbnailWaves = new Map<
    string,
    {
      assetIds: string[];
      waveSize: number;
    }
  >();
  const pendingReconciledPrimaryAssetIds = new Map<string, Set<string>>();
  const pendingExplicitPrimaryWakes = new Set<string>();
  const activeReconciledPrimaryBatches = new Map<string, ReconciledPrimaryBatch>();
  const pendingReconciledPrimaryResumes = new Map<string, () => void>();
  const pendingReconciledPrimaryIdleRetries = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  const lastVisibleWindowKeyByLibrary = new Map<string, string>();
  const lastVisibleWindowAssetIdsByLibrary = new Map<string, string[]>();
  const thumbnailCompletionFanout = new ThumbnailCompletionFanout({
    publish: (event) => parentPort.postMessage(event),
  });
  const viewportPriorityOverlay = new ViewportPriorityOverlay();
  const lastViewportVisibleChangeAtMs = new Map<string, number>();
  const lastViewportPreemptAtMs = new Map<string, number>();
  const deferredStartupThumbnailGenerations = new Map<string, number>();
  const pendingStartupThumbnailAdmission = new DeferredThumbnailAdmission();
  const visibleDimensionProbeStates = new Map<
    string,
    VisibleDimensionProbeCoordinator<VisibleImageDimensions>
  >();
  const startupThumbnailVisibleWindows = new Set<string>();
  const startupBurstGates = new StartupBurstGateRegistry();

  const activeSecondaryMediaQueues = new Set<string>();
  const activeSecondaryMediaQueueControllers = new Map<string, AbortController>();
  const secondaryMediaIdleUntil = new Map<string, number>();
  const rescheduledSecondaryMediaQueues = new Set<string>();
  const urgentSecondaryMediaQueues = new Set<string>();
  const urgentSecondaryMediaAssetIds = new Map<string, Set<string>>();
  const resumeNormalSecondaryAfterUrgent = new Set<string>();
  const secondaryMediaRetryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const secondaryMediaFairnessTurns = new Map<string, number>();
  const rawMetadataBackfillAdmissionGate = new RawMetadataBackfillAdmissionGate();

  function libraryAccessAllowed(libraryId: string): boolean {
    return !closingLibraryIds.has(libraryId) && libraryService.hasOpenLibrary(libraryId);
  }

  function automaticMediaAdmissionAllowed(libraryId: string): boolean {
    return (
      libraryAccessAllowed(libraryId) && !libraryService.isMediaQueuePaused(libraryId)
    );
  }

  function resetVisibleViewportTracking(libraryId: string): void {
    lastVisibleWindowKeyByLibrary.delete(libraryId);
    lastVisibleWindowAssetIdsByLibrary.delete(libraryId);
    thumbnailCompletionFanout.setImmediateAssetIds(libraryId, []);
  }

  async function withMediaSchedulingSuspended<T>(
    libraryId: string | undefined,
    operation: () => T | PromiseLike<T>,
    options: { resumeScheduling?: boolean } = {},
  ): Promise<T> {
    mediaResourceGuard.enterExternalHold();
    try {
      return await operation();
    } finally {
      mediaResourceGuard.exitExternalHold();
      const shouldResume =
        options.resumeScheduling !== false && !mediaResourceGuard.isCoolingDown();
      if (shouldResume) {
        const libraryIds = libraryId
          ? [libraryId]
          : libraryService.listLibraries().map((library) => library.libraryId);
        for (const scheduledLibraryId of libraryIds) {
          if (!libraryService.hasOpenLibrary(scheduledLibraryId)) continue;
          try {
            scheduleThumbnailQueue(scheduledLibraryId);
          } catch (error) {
            libraryService.reportDiagnostic(
              'thumbnail-schedule.after-import',
              error,
              { libraryId: scheduledLibraryId },
            );
          }
        }
      }
    }
  }

  function wakeExplicitQueuedMediaJobs(libraryId: string): boolean {
    if (!libraryAccessAllowed(libraryId)) return false;
    let primaryPending: boolean;
    let secondaryPending: boolean;
    try {
      primaryPending = libraryService.hasExplicitQueuedMediaJobs(
        libraryId,
        PRIMARY_MEDIA_JOB_KINDS,
      );
      secondaryPending = libraryService.hasExplicitQueuedMediaJobs(
        libraryId,
        SECONDARY_MEDIA_JOB_KINDS,
      );
    } catch (error) {
      libraryService.reportDiagnostic('media-schedule.explicit-wake-check', error, {
        libraryId,
      });
      return false;
    }
    if (!primaryPending && !secondaryPending) return false;
    if (primaryPending) {
      try {
        scheduleThumbnailQueue(libraryId, {
          origin: 'explicit',
          skipInitialEnqueue: true,
          skipStaleRepair: true,
          skipBackgroundRepair: true,
          suppressSecondaryQueue: true,
        });
      } catch (error) {
        libraryService.reportDiagnostic('thumbnail-schedule.explicit-wake', error, {
          libraryId,
        });
      }
    }
    if (secondaryPending) scheduleSecondaryMediaQueue(libraryId, { urgent: true });
    return true;
  }

  function resumePendingExplicitPrimaryWake(libraryId: string): boolean {
    if (!pendingExplicitPrimaryWakes.delete(libraryId)) return false;
    if (!libraryAccessAllowed(libraryId)) return false;
    try {
      if (
        !libraryService.hasExplicitQueuedMediaJobs(libraryId, PRIMARY_MEDIA_JOB_KINDS)
      ) {
        return false;
      }
      scheduleThumbnailQueue(libraryId, {
        origin: 'explicit',
        skipInitialEnqueue: true,
        skipStaleRepair: true,
        skipBackgroundRepair: true,
        suppressSecondaryQueue: true,
      });
      return true;
    } catch (error) {
      libraryService.reportDiagnostic('thumbnail-schedule.explicit-resume', error, {
        libraryId,
      });
      return false;
    }
  }

  function scheduleMediaResourceRetry(libraryId: string): void {
    if (
      mediaResourceGuard.hasExternalHold() ||
      !mediaResourceGuard.isCoolingDown()
    ) {
      return;
    }
    if (deferredMediaResourceRetries.has(libraryId)) return;
    const delayMs = Math.max(1_000, mediaResourceGuard.remainingMs());
    const timer = setTimeout(() => {
      deferredMediaResourceRetries.delete(libraryId);
      if (!libraryAccessAllowed(libraryId)) return;
      if (!automaticMediaAdmissionAllowed(libraryId)) {
        wakeExplicitQueuedMediaJobs(libraryId);
        return;
      }
      try {
        scheduleThumbnailQueue(libraryId);
      } catch (error) {
        libraryService.reportDiagnostic('thumbnail-schedule.resource-retry', error, {
          libraryId,
        });
      }
    }, delayMs);
    timer.unref?.();
    deferredMediaResourceRetries.set(libraryId, timer);
  }

  function cancelMediaResourceRetry(libraryId: string): void {
    const timer = deferredMediaResourceRetries.get(libraryId);
    if (timer !== undefined) clearTimeout(timer);
    deferredMediaResourceRetries.delete(libraryId);
  }

  function cancelThumbnailQueueFailureRetry(libraryId: string): void {
    const timer = pendingThumbnailQueueFailureRetries.get(libraryId);
    if (timer !== undefined) clearTimeout(timer);
    pendingThumbnailQueueFailureRetries.delete(libraryId);
    thumbnailQueueFailureAttempts.delete(libraryId);
    pendingThumbnailQueueFailureRecoveries.delete(libraryId);
  }

  function scheduleThumbnailQueueFailureRetry(libraryId: string): void {
    pendingThumbnailQueueFailureRecoveries.add(libraryId);
    if (pendingThumbnailQueueFailureRetries.has(libraryId)) return;
    const attempt = (thumbnailQueueFailureAttempts.get(libraryId) ?? 0) + 1;
    thumbnailQueueFailureAttempts.set(libraryId, attempt);
    const delayMs = Math.min(
      THUMBNAIL_QUEUE_FAILURE_RETRY_MAX_MS,
      THUMBNAIL_QUEUE_FAILURE_RETRY_BASE_MS * 2 ** Math.min(attempt - 1, 10),
    );
    const timer = setTimeout(() => {
      pendingThumbnailQueueFailureRetries.delete(libraryId);
      if (!libraryAccessAllowed(libraryId)) {
        cancelThumbnailQueueFailureRetry(libraryId);
        return;
      }
      if (wakeExplicitQueuedMediaJobs(libraryId)) return;
      if (!automaticMediaAdmissionAllowed(libraryId)) {
        cancelThumbnailQueueFailureRetry(libraryId);
        return;
      }
      if (activeThumbnailQueues.has(libraryId)) {
        scheduleThumbnailQueueFailureRetry(libraryId);
        return;
      }
      try {
        if (
          drainPendingReconciledPrimaryQueue(libraryId, () => {
            try {
              scheduleThumbnailQueue(libraryId);
            } catch (error) {
              libraryService.reportDiagnostic(
                'thumbnail-schedule.failure-retry-resume',
                error,
                { libraryId },
              );
              scheduleThumbnailQueueFailureRetry(libraryId);
            }
          })
        ) {
          return;
        }
        scheduleThumbnailQueue(libraryId);
      } catch (error) {
        libraryService.reportDiagnostic('thumbnail-schedule.failure-retry', error, {
          libraryId,
        });
        scheduleThumbnailQueueFailureRetry(libraryId);
      }
    }, delayMs);
    timer.unref?.();
    pendingThumbnailQueueFailureRetries.set(libraryId, timer);
  }

  function scheduleThumbnailQueue(
    libraryId: string,
    options: ScheduleThumbnailQueueOptions = {},
  ): number {
    const origin = options.origin ?? 'automatic';
    if (origin === 'explicit') {
      if (!libraryAccessAllowed(libraryId)) return 0;
    } else if (!automaticMediaAdmissionAllowed(libraryId)) {
      return 0;
    }
    let enqueued: number;
    try {
      const { skipInitialEnqueue, ...enqueueOptions } = options;
      enqueueOptions.origin = origin;
      enqueued = skipInitialEnqueue
        ? 0
        : libraryService.enqueueThumbnailJobs(libraryId, {
            ...enqueueOptions,
            origin,
          });
    } catch (error) {
      libraryService.reportDiagnostic('thumbnail-schedule.enqueue', error, {
        libraryId,
      });
      throw error;
    }

    if (activeThumbnailQueues.has(libraryId)) {
      if (origin === 'explicit') {
        pendingExplicitPrimaryWakes.add(libraryId);
        const activeController = activeThumbnailQueueControllers.get(libraryId);
        if (activeController) activeController.abort();
        else pendingThumbnailQueueAborts.add(libraryId);
        return enqueued;
      }
      const reconciledBatch = activeReconciledPrimaryBatches.get(libraryId);
      if (isHighPriorityThumbnailQueue(options)) {
        if (reconciledBatch) reconciledBatch.superseded = true;
        pendingVisibleThumbnailWaves.set(libraryId, {
          assetIds: [...new Set(options.assetIds)].slice(0, 100),
          waveSize: Math.max(
            pendingVisibleThumbnailWaves.get(libraryId)?.waveSize ?? 0,
            options.assetIds?.length ?? 0,
          ),
        });
        const assetScope = activeThumbnailQueueAssetScopes.get(libraryId);
        if (assetScope) {
          assetScope.current = resolveViewportClaimIds(
            viewportPriorityOverlay.rankedClaimIds(libraryId),
            options.assetIds,
          );
          if (assetScope.wakeRef && !assetScope.wakePending) {
            const controller = activeThumbnailQueueControllers.get(libraryId);
            assetScope.wakePending = setImmediate(() => {
              delete assetScope.wakePending;
              if (
                activeThumbnailQueueAssetScopes.get(libraryId) !== assetScope ||
                activeThumbnailQueueControllers.get(libraryId) !== controller ||
                controller?.signal.aborted ||
                !automaticMediaAdmissionAllowed(libraryId)
              ) {
                return;
              }
              const pending = pendingVisibleThumbnailWaves.get(libraryId);
              if (
                pending &&
                controller &&
                assetScope.wakeRef?.current?.(
                  Math.max(1, Math.min(100, pending.waveSize)),
                )
              ) {
                activeForegroundPrimaryWaves.set(libraryId, controller);
              }
            });
            assetScope.wakePending.unref();
          }
        }
      }
      rescheduledThumbnailQueues.add(libraryId);
      return enqueued;
    }
    activeThumbnailQueues.add(libraryId);

    const runBatch = async (): Promise<void> => {
      let continueImmediately = false;
      let pendingVisibleWaveCompleted = false;
      let queueWasAborted = false;
      let queueFailed = false;
      let completedViewportOnlyWave = false;
      let processedPrimaryJobs = 0;
      const pendingVisibleWave =
        options.origin === 'explicit'
          ? undefined
          : pendingVisibleThumbnailWaves.get(libraryId);
      const queueController = new AbortController();
      const assetScope: NonNullable<
        ReturnType<typeof activeThumbnailQueueAssetScopes.get>
      > = {
        current: activeThumbnailQueueAssetScopes.get(libraryId)?.current,
        ...(origin === 'explicit' ? {} : { wakeRef: {} }),
      };
      activeThumbnailQueueControllers.set(libraryId, queueController);
      activeThumbnailQueueAssetScopes.set(libraryId, assetScope);
      if (pendingThumbnailQueueAborts.delete(libraryId)) {
        queueController.abort();
      }
      const resumeOrdinaryQueue = () => {
        try {
          scheduleThumbnailQueue(libraryId, {
            ...options,
            skipInitialEnqueue: true,
          });
        } catch (error) {
          libraryService.reportDiagnostic(
            'thumbnail-schedule.reconciled-resume',
            error,
            { libraryId },
          );
        }
      };
      const resumeBackgroundPrimaryQueue = () => {
        try {
          scheduleThumbnailQueue(libraryId, {
            skipInitialEnqueue: true,
            skipStaleRepair: true,
          });
        } catch (error) {
          libraryService.reportDiagnostic(
            'thumbnail-schedule.background-resume',
            error,
            { libraryId },
          );
        }
      };
      if (
        origin !== 'explicit' &&
        options.onQueueIdle === undefined &&
        !isHighPriorityThumbnailQueue(options) &&
        !pendingVisibleThumbnailWaves.has(libraryId) &&
        hasPendingReconciledPrimaryAssetIds(libraryId)
      ) {
        if (activeThumbnailQueueControllers.get(libraryId) === queueController) {
          activeThumbnailQueueControllers.delete(libraryId);
        }
        if (activeThumbnailQueueAssetScopes.get(libraryId) === assetScope) {
          activeThumbnailQueueAssetScopes.delete(libraryId);
        }
        activeThumbnailQueues.delete(libraryId);
        if (resumePendingExplicitPrimaryWake(libraryId)) return;
        rescheduledThumbnailQueues.delete(libraryId);
        if (drainPendingReconciledPrimaryQueue(libraryId, resumeOrdinaryQueue)) return;
        resumeOrdinaryQueue();
        return;
      }
      try {
        const onResult = (result: {
          assetId: string;
          artifactId?: string;
          errorCode?: string;
          width?: number;
          height?: number;
          durationMs?: number;
          revisionId?: string;
          previewKind?: 'source' | null;
          previewRevisionId?: string | null;
        }) => {
          if (result.artifactId) {
            thumbnailCompletionFanout.publishReady({
              libraryId,
              assetId: result.assetId,
              artifactId: result.artifactId,
              ...(result.width === undefined ? {} : { width: result.width }),
              ...(result.height === undefined ? {} : { height: result.height }),
              ...(result.durationMs === undefined
                ? {}
                : { durationMs: result.durationMs }),
            });
          } else {
            const errorCode = result.errorCode ?? 'THUMBNAIL_GENERATION_FAILED';
            if (
              errorCode === 'SOURCE_DIRECT' &&
              result.width !== undefined &&
              result.height !== undefined &&
              result.revisionId !== undefined
            ) {
              parentPort.postMessage({
                type: 'asset.dimensions.ready',
                libraryId,
                assetId: result.assetId,
                width: result.width,
                height: result.height,
                revisionId: result.revisionId,
                previewKind: result.previewKind ?? 'source',
                previewRevisionId: result.previewRevisionId ?? result.revisionId,
              });
              return;
            }
            if (isBenignThumbnailErrorCode(errorCode)) return;
            thumbnailCompletionFanout.publishFailed({
              libraryId,
              assetId: result.assetId,
              errorCode,
              reason: thumbnailFailureReason(errorCode),
            });
          }
        };

        const thumbnailWaveSize = workerMediaDecodeWaveSize();
        const viewportOnlyWave =
          options.origin !== 'explicit' &&
          isViewportOnlyThumbnailWave({
            skipStaleRepair: options.skipStaleRepair,
            assetIds: options.assetIds,
            pendingVisibleWindow: pendingVisibleWave !== undefined,
          });
        if (
          origin === 'explicit' ||
          (viewportOnlyWave &&
            (pendingVisibleWave !== undefined || options.onQueueIdle === undefined))
        ) {
          activeForegroundPrimaryWaves.set(libraryId, queueController);
        }
        const visibleAssetIds =
          pendingVisibleWave?.assetIds ??
          (options.skipStaleRepair && options.assetIds
            ? [...new Set(options.assetIds)].slice(0, 100)
            : undefined);
        if (assetScope.current === undefined && visibleAssetIds !== undefined) {
          assetScope.current = visibleAssetIds;
        }
        const waveClaimIds = claimIdsForThumbnailWave({
          viewportOnlyWave,
          rankedOverlayIds: viewportPriorityOverlay.rankedClaimIds(libraryId),
          fallbackIds: assetScope.current ?? visibleAssetIds,
        });
        if (viewportOnlyWave) {
          if (waveClaimIds !== undefined) assetScope.current = waveClaimIds;
        } else if (assetScope.current === undefined) {
          assetScope.current = waveClaimIds;
        }
        const processWaveSize =
          pendingVisibleWave !== undefined
            ? Math.max(1, Math.min(100, Math.trunc(pendingVisibleWave.waveSize)))
            : options.processMaxJobs !== undefined
              ? Math.max(1, Math.min(100, Math.trunc(options.processMaxJobs)))
              : options.skipStaleRepair && options.assetIds
                ? Math.min(100, Math.max(thumbnailWaveSize, options.assetIds.length))
                : thumbnailWaveSize;

        const processed = await deps.traceActivity(
          `thumbnail-wave:${libraryId}`,
          () =>
            libraryService.processThumbnailQueue(libraryId, {
              maxJobs: processWaveSize,
              jobKinds: ['generate_thumbnail', 'generate_video_poster'],
              ...(options.origin === undefined ? {} : { origin: options.origin }),
              interactive: viewportOnlyWave,
              ...(visibleAssetIds === undefined ? {} : { assetIds: visibleAssetIds }),
              signal: queueController.signal,
              claimAssetIdsRef: assetScope,
              ...(assetScope.wakeRef ? { wakeRef: assetScope.wakeRef } : {}),
              onResult,
              onAiInputReady: (event) => {
                parentPort.postMessage({
                  type: 'asset.ai-input.ready',
                  libraryId,
                  assetId: event.assetId,
                  artifactId: event.artifactId,
                });
              },
              pluginMediaProvider: async ({ assetId, signal, asset }) => {
                if (signal?.aborted) return null;
                return (
                  (
                    await deps.mainBridge.writePluginMediaArtifact({
                      libraryId,
                      assetId,
                      kind: 'thumbnail',
                      ...(asset === undefined ? {} : { asset }),
                    })
                  )?.artifactId ?? null
                );
              },
              modelThumbnailRenderer: (input) =>
                deps.mainBridge.renderModelThumbnailViaMain(input),
              modelAiViewsRenderer: (input) =>
                deps.mainBridge.renderModelAiViewsViaMain(input),
            }),
        );
        pendingVisibleWaveCompleted = true;
        processedPrimaryJobs = processed;
        queueWasAborted = queueController.signal.aborted;
        completedViewportOnlyWave = viewportOnlyWave && !queueWasAborted;
        if (mediaResourceGuard.isCoolingDown()) {
          scheduleMediaResourceRetry(libraryId);
        }
        const explicitPrimaryWorkRemains =
          options.origin === 'explicit' &&
          libraryService.hasExplicitQueuedMediaJobs(
            libraryId,
            PRIMARY_MEDIA_JOB_KINDS,
          );
        continueImmediately =
          !queueWasAborted &&
          !viewportOnlyWave &&
          processed === processWaveSize &&
          !hasPendingReconciledPrimaryAssetIds(libraryId) &&
          (options.origin !== 'explicit' || explicitPrimaryWorkRemains);

        const visibleWavePending = pendingVisibleThumbnailWaves.has(libraryId);
        const mayRunBackgroundRepair = () =>
          options.origin !== 'explicit' &&
          automaticMediaAdmissionAllowed(libraryId) &&
          !options.skipBackgroundRepair &&
          !hasPendingReconciledPrimaryAssetIds(libraryId) &&
          shouldRunThumbnailBackgroundRepair({
            viewportOnlyWave,
            queueWasAborted,
            continueImmediately,
            visibleWavePending,
          });

        if (mayRunBackgroundRepair()) {
          const filled = await deps.traceActivity(
            `thumbnail-enqueue:${libraryId}`,
            async () =>
              libraryService.enqueueThumbnailJobs(libraryId, {
                limit: 500,
                priority: 50,
                skipStaleRepair: true,
              }),
          );
          continueImmediately = filled > 0;
        }
        if (mayRunBackgroundRepair()) {
          try {
            const dimensions = await deps.traceActivity(
              `dimension-backfill:${libraryId}`,
              async () => libraryService.backfillMissingImageDimensions(libraryId, 48),
            );
            for (const item of dimensions) {
              parentPort.postMessage({
                type: 'asset.dimensions.ready',
                libraryId,
                assetId: item.assetId,
                width: item.width,
                height: item.height,
                revisionId: item.revisionId,
                previewKind: item.previewKind,
                previewRevisionId: item.previewRevisionId,
              });
            }
            if (dimensions.length > 0) continueImmediately = true;
          } catch (dimensionError) {
            libraryService.reportDiagnostic(
              'thumbnail-schedule.dimensions',
              dimensionError,
              { libraryId },
            );
          }
        }
        if (
          options.onQueueIdle === undefined &&
          hasPendingReconciledPrimaryAssetIds(libraryId)
        ) {
          continueImmediately = false;
        }
      } catch (error) {
        queueFailed = true;
        libraryService.reportDiagnostic('thumbnail-schedule.process', error, {
          libraryId,
        });
      } finally {
        if (assetScope.wakePending) {
          clearImmediate(assetScope.wakePending);
          delete assetScope.wakePending;
        }
        if (activeForegroundPrimaryWaves.get(libraryId) === queueController) {
          activeForegroundPrimaryWaves.delete(libraryId);
        }
      }

      if (
        processedPrimaryJobs > 0 &&
        !queueFailed &&
        !queueController.signal.aborted &&
        automaticMediaAdmissionAllowed(libraryId)
      ) {
        scheduleSecondaryMediaQueue(libraryId);
      }
      if (continueImmediately) {
        setTimeout(() => void runBatch(), 0);
        return;
      }
      if (activeThumbnailQueueControllers.get(libraryId) === queueController) {
        activeThumbnailQueueControllers.delete(libraryId);
      }
      if (activeThumbnailQueueAssetScopes.get(libraryId) === assetScope) {
        activeThumbnailQueueAssetScopes.delete(libraryId);
      }
      activeThumbnailQueues.delete(libraryId);
      thumbnailCompletionFanout.flush(libraryId);

      const completedVisibleWaveIsCurrent =
        pendingVisibleWaveCompleted &&
        pendingVisibleWave !== undefined &&
        pendingVisibleThumbnailWaves.get(libraryId) === pendingVisibleWave &&
        !queueController.signal.aborted;

      if (!options.onQueueIdle && resumePendingExplicitPrimaryWake(libraryId)) return;
      const queueWasRescheduled = rescheduledThumbnailQueues.delete(libraryId);

      if (
        options.origin === 'explicit' &&
        automaticMediaAdmissionAllowed(libraryId) &&
        pendingVisibleThumbnailWaves.has(libraryId)
      ) {
        const visibleWave = pendingVisibleThumbnailWaves.get(libraryId)!;
        scheduleThumbnailQueue(libraryId, {
          assetIds: visibleWave.assetIds,
          limit: visibleWave.waveSize,
          priority: THUMBNAIL_VISIBLE_PRIORITY,
          skipInitialEnqueue: true,
          skipStaleRepair: true,
        });
        return;
      }
      if (options.origin === 'explicit') {
        if (queueFailed) scheduleThumbnailQueueFailureRetry(libraryId);
        options.onQueueIdle?.({ aborted: queueWasAborted, failed: queueFailed });
        if (queueWasRescheduled && automaticMediaAdmissionAllowed(libraryId)) {
          resumeBackgroundPrimaryQueue();
        }
        return;
      }
      if (queueFailed) {
        scheduleThumbnailQueueFailureRetry(libraryId);
      } else if (
        pendingThumbnailQueueFailureRecoveries.has(libraryId) &&
        !queueWasAborted &&
        !queueWasRescheduled &&
        !completedVisibleWaveIsCurrent &&
        !completedViewportOnlyWave &&
        options.assetIds === undefined &&
        options.onQueueIdle === undefined
      ) {
        try {
          if (libraryService.hasQueuedPrimaryPreviewJobs(libraryId)) {
            scheduleThumbnailQueueFailureRetry(libraryId);
          } else {
            cancelThumbnailQueueFailureRetry(libraryId);
          }
        } catch (error) {
          libraryService.reportDiagnostic(
            'thumbnail-schedule.failure-retry-check',
            error,
            { libraryId },
          );
          scheduleThumbnailQueueFailureRetry(libraryId);
        }
      }
      if (completedVisibleWaveIsCurrent) {
        pendingVisibleThumbnailWaves.delete(libraryId);
      }
      if (queueWasRescheduled) {
        if (completedVisibleWaveIsCurrent) {
          if (options.onQueueIdle) {
            pendingReconciledPrimaryResumes.set(
              libraryId,
              resumeBackgroundPrimaryQueue,
            );
            options.onQueueIdle({
              aborted: queueWasAborted,
              failed: queueFailed,
              rescheduled: true,
            });
          } else if (drainPendingReconciledPrimaryQueue(libraryId)) {
            return;
          } else if (interactiveThumbnailIdleDelayMs(libraryId) > 0) {
            pendingReconciledPrimaryResumes.set(
              libraryId,
              resumeBackgroundPrimaryQueue,
            );
            continueReconciledPrimaryWork(libraryId);
            return;
          } else if (resumePendingStartupThumbnailAdmission(libraryId)) {
            return;
          } else {
            resumeBackgroundPrimaryQueue();
          }
          return;
        }
        if (options.onQueueIdle && !pendingVisibleThumbnailWaves.has(libraryId)) {
          options.onQueueIdle({
            aborted: queueWasAborted,
            failed: queueFailed,
            rescheduled: true,
          });
          return;
        }
        if (
          options.onQueueIdle === undefined &&
          !pendingVisibleThumbnailWaves.has(libraryId) &&
          drainPendingReconciledPrimaryQueue(libraryId, resumeOrdinaryQueue)
        ) {
          return;
        }
        if (
          options.onQueueIdle === undefined &&
          !pendingVisibleThumbnailWaves.has(libraryId) &&
          interactiveThumbnailIdleDelayMs(libraryId) > 0
        ) {
          pendingReconciledPrimaryResumes.set(libraryId, resumeOrdinaryQueue);
          continueReconciledPrimaryWork(libraryId);
          return;
        }
        activeThumbnailQueues.add(libraryId);
        setTimeout(() => void runBatch(), 0);
        return;
      }
      if (options.onQueueIdle) {
        options.onQueueIdle({ aborted: queueWasAborted, failed: queueFailed });
        return;
      }
      if (drainPendingReconciledPrimaryQueue(libraryId, resumeOrdinaryQueue)) {
        return;
      }
      if (interactiveThumbnailIdleDelayMs(libraryId) > 0) {
        pendingReconciledPrimaryResumes.set(
          libraryId,
          completedViewportOnlyWave
            ? resumeBackgroundPrimaryQueue
            : resumeOrdinaryQueue,
        );
        continueReconciledPrimaryWork(libraryId);
        return;
      }
      if (resumePendingStartupThumbnailAdmission(libraryId)) {
        return;
      } else if (completedViewportOnlyWave) {
        resumeBackgroundPrimaryQueue();
        return;
      } else if (!options.suppressSecondaryQueue) {
        scheduleSecondaryMediaQueue(libraryId);
      }
    };

    setTimeout(() => void runBatch(), 0);
    return enqueued;
  }

  function drainPendingReconciledPrimaryQueue(
    libraryId: string,
    resumeAfterDrain?: () => void,
  ): boolean {
    if (
      !automaticMediaAdmissionAllowed(libraryId) ||
      (!startupThumbnailVisibleWindows.has(libraryId) &&
        deferredStartupThumbnailGenerations.has(libraryId)) ||
      activeThumbnailQueues.has(libraryId)
    ) {
      return false;
    }
    const pending = pendingReconciledPrimaryAssetIds.get(libraryId);
    if (!pending || pending.size === 0) {
      pendingReconciledPrimaryAssetIds.delete(libraryId);
      return false;
    }
    if (resumeAfterDrain) {
      pendingReconciledPrimaryResumes.set(libraryId, resumeAfterDrain);
    }
    if (interactiveThumbnailIdleDelayMs(libraryId) > 0) {
      continueReconciledPrimaryWork(libraryId);
      return true;
    }
    const batch = [...pending].slice(0, RECONCILED_PRIMARY_ASSET_BATCH_SIZE);
    const batchState: ReconciledPrimaryBatch = { assetIds: batch, superseded: false };
    try {
      scheduleThumbnailQueue(libraryId, {
        assetIds: batch,
        limit: batch.length,
        processMaxJobs: batch.length,
        skipStaleRepair: true,
        skipInitialEnqueue: true,
        skipBackgroundRepair: true,
        suppressSecondaryQueue: true,
        onQueueIdle: (outcome) => {
          if (activeReconciledPrimaryBatches.get(libraryId) === batchState) {
            activeReconciledPrimaryBatches.delete(libraryId);
            if (outcome?.rescheduled && !pendingReconciledPrimaryResumes.has(libraryId)) {
              pendingReconciledPrimaryResumes.set(libraryId, () =>
                scheduleQueuedThumbnailWork(libraryId),
              );
            }
            if (outcome?.aborted || outcome?.failed || batchState.superseded) {
              rememberReconciledPrimaryAssetIds(libraryId, batchState.assetIds);
            }
          }
          if (resumePendingExplicitPrimaryWake(libraryId)) return;
          continueReconciledPrimaryWork(libraryId);
        },
      });
      activeReconciledPrimaryBatches.set(libraryId, batchState);
      for (const assetId of batch) pending.delete(assetId);
      if (pending.size === 0) pendingReconciledPrimaryAssetIds.delete(libraryId);
    } catch (error) {
      if (
        resumeAfterDrain &&
        pendingReconciledPrimaryResumes.get(libraryId) === resumeAfterDrain
      ) {
        pendingReconciledPrimaryResumes.delete(libraryId);
      }
      libraryService.reportDiagnostic(
        'thumbnail-schedule.reconciled-missing-artifacts',
        error,
        { libraryId },
      );
      return false;
    }
    return true;
  }

  function hasPendingReconciledPrimaryAssetIds(libraryId: string): boolean {
    return (pendingReconciledPrimaryAssetIds.get(libraryId)?.size ?? 0) > 0;
  }

  function scheduleQueuedThumbnailWork(libraryId: string): void {
    try {
      scheduleThumbnailQueue(libraryId, {
        skipInitialEnqueue: true,
        skipStaleRepair: true,
      });
    } catch (error) {
      libraryService.reportDiagnostic('thumbnail-schedule.reconciled-resume', error, {
        libraryId,
      });
    }
  }

  function interactiveThumbnailIdleDelayMs(libraryId: string): number {
    return Math.max(0, (secondaryMediaIdleUntil.get(libraryId) ?? 0) - Date.now());
  }

  function continueReconciledPrimaryWork(libraryId: string): void {
    const delayMs = interactiveThumbnailIdleDelayMs(libraryId);
    if (delayMs > 0) {
      if (pendingReconciledPrimaryIdleRetries.has(libraryId)) return;
      const timer = setTimeout(() => {
        pendingReconciledPrimaryIdleRetries.delete(libraryId);
        if (!automaticMediaAdmissionAllowed(libraryId)) return;
        continueReconciledPrimaryWork(libraryId);
      }, delayMs);
      timer.unref?.();
      pendingReconciledPrimaryIdleRetries.set(libraryId, timer);
      return;
    }
    if (drainPendingReconciledPrimaryQueue(libraryId)) return;
    const resume = pendingReconciledPrimaryResumes.get(libraryId);
    if (resume) {
      pendingReconciledPrimaryResumes.delete(libraryId);
      setTimeout(resume, 0);
      return;
    }
    resumePendingStartupThumbnailAdmission(libraryId);
  }

  function cancelReconciledPrimaryIdleRetry(libraryId: string): void {
    const timer = pendingReconciledPrimaryIdleRetries.get(libraryId);
    if (timer !== undefined) clearTimeout(timer);
    pendingReconciledPrimaryIdleRetries.delete(libraryId);
  }

  function rememberReconciledPrimaryAssetIds(
    libraryId: string,
    assetIds: readonly string[],
  ): void {
    if (assetIds.length === 0) return;
    const pending = pendingReconciledPrimaryAssetIds.get(libraryId) ?? new Set<string>();
    for (const assetId of assetIds) pending.add(assetId);
    pendingReconciledPrimaryAssetIds.set(libraryId, pending);
  }

  function scheduleReconciledMissingPrimaryQueue(
    libraryId: string,
    assetIds: readonly string[],
  ): void {
    rememberReconciledPrimaryAssetIds(libraryId, assetIds);
    drainPendingReconciledPrimaryQueue(libraryId);
  }

  function scheduleOpenBackgroundReconciliation(
    libraryId: string,
    libraryGeneration: number,
  ): StartupBurstGateToken {
    const token = startupBurstGates.open(libraryId, libraryGeneration);
    void startupBurstGates
      .waitForDrain(token)
      .then(() => {
        if (!libraryAccessAllowed(libraryId)) return undefined;
        return deps.interactiveScheduler.schedule(
          {
            requestId: `reconciliation:${libraryId}:${libraryGeneration}`,
            lane: 'maintenance',
            libraryId,
            libraryGeneration,
            isCurrent: () =>
              deps.libraryGenerationRegistry.isCurrent(libraryId, libraryGeneration),
          },
          () =>
            deps.traceActivity(`open-reconciliation:${libraryId}`, async () => {
              const missingPrimaryArtifactIds = new Set<string>();
              await libraryService.runOpenBackgroundReconciliation(libraryId, {
                admissionYield: () =>
                  deps.interactiveScheduler.yieldAdmission(
                    `reconciliation:${libraryId}:${libraryGeneration}`,
                  ),
                onMissingPrimaryArtifacts: (assetIds) => {
                  if (assetIds.length === 0) return;
                  for (const assetId of assetIds) {
                    missingPrimaryArtifactIds.add(assetId);
                  }
                  rememberReconciledPrimaryAssetIds(libraryId, assetIds);
                  try {
                    libraryService.enqueueThumbnailJobs(libraryId, {
                      assetIds,
                      limit: assetIds.length,
                      priority: 50,
                      skipStaleRepair: true,
                    });
                  } catch (error) {
                    libraryService.reportDiagnostic(
                      'thumbnail-schedule.reconciled-missing-artifacts',
                      error,
                      { libraryId },
                    );
                  }
                },
              });
              if (
                missingPrimaryArtifactIds.size > 0 &&
                (startupThumbnailVisibleWindows.has(libraryId) ||
                  !deferredStartupThumbnailGenerations.has(libraryId))
              ) {
                scheduleReconciledMissingPrimaryQueue(libraryId, [
                  ...missingPrimaryArtifactIds,
                ]);
              }
            }),
          { cancel: () => libraryService.cancelOpenBackgroundReconciliation(libraryId) },
        );
      })
      .catch(() => {
        // Gate failure never surfaces as unhandled rejection.
      });
    return token;
  }

  function deferStartupThumbnailScene(
    libraryId: string,
    libraryGeneration: number,
  ): void {
    deferredStartupThumbnailGenerations.set(libraryId, libraryGeneration);
    startupThumbnailVisibleWindows.delete(libraryId);
  }

  function cancelDeferredStartupThumbnailScene(libraryId: string): void {
    deferredStartupThumbnailGenerations.delete(libraryId);
    pendingStartupThumbnailAdmission.cancel(libraryId);
    startupThumbnailVisibleWindows.delete(libraryId);
    pendingVisibleThumbnailWaves.delete(libraryId);
    lastVisibleWindowKeyByLibrary.delete(libraryId);
    lastVisibleWindowAssetIdsByLibrary.delete(libraryId);
    thumbnailCompletionFanout.clear(libraryId);
    viewportPriorityOverlay.clearLibrary(libraryId);
    lastViewportVisibleChangeAtMs.delete(libraryId);
    lastViewportPreemptAtMs.delete(libraryId);
  }

  function admitStartupThumbnailScene(
    libraryId: string,
    libraryGeneration: number,
  ): void {
    if (
      !automaticMediaAdmissionAllowed(libraryId) ||
      deps.libraryGenerationRegistry.current(libraryId) !== libraryGeneration
    ) {
      return;
    }
    if (activeThumbnailQueues.has(libraryId)) {
      pendingStartupThumbnailAdmission.defer({
        libraryId,
        generation: libraryGeneration,
      });
      return;
    }
    scheduleThumbnailScene(libraryId, 'startup');
  }

  function resumePendingStartupThumbnailAdmission(libraryId: string): boolean {
    const generation = pendingStartupThumbnailAdmission.takeWhenIdle(
      libraryId,
      deps.libraryGenerationRegistry.current(libraryId),
      activeThumbnailQueues.has(libraryId),
    );
    if (generation === undefined) return false;
    setTimeout(() => admitStartupThumbnailScene(libraryId, generation), 0);
    return true;
  }

  function startDeferredStartupThumbnailScene(
    libraryId: string,
    libraryGeneration: number,
  ): void {
    if (deferredStartupThumbnailGenerations.get(libraryId) !== libraryGeneration) return;
    deferredStartupThumbnailGenerations.delete(libraryId);
    const token = { libraryId, generation: libraryGeneration };
    void startupBurstGates
      .waitForDrain(token)
      .then(() => {
        admitStartupThumbnailScene(libraryId, libraryGeneration);
        return undefined;
      })
      .catch(() => {
        // Never let automatic media work surface as unhandled rejection.
      });
  }

  function enqueueVisibleWindowDimensionProbes(
    libraryId: string,
    assetIds: readonly string[],
  ): void {
    let state = visibleDimensionProbeStates.get(libraryId);
    if (!state) {
      if (assetIds.length === 0) return;
      const coordinator =
        new VisibleDimensionProbeCoordinator<VisibleImageDimensions>({
          probeBatch: (batch, signal, onReady, isWanted) =>
            deps.traceActivity(`dimension-probes:${libraryId}`, () =>
              libraryService.persistVisibleWindowImageDimensionsAsync(
                libraryId,
                batch,
                signal,
                onReady,
                isWanted,
              ),
            ),
          publish: (item) => {
            if (visibleDimensionProbeStates.get(libraryId) !== coordinator) return;
            parentPort.postMessage({
              type: 'asset.dimensions.ready',
              libraryId,
              ...item,
            });
          },
          onError: (error) =>
            libraryService.reportDiagnostic('visible-window.dimensions', error, {
              libraryId,
            }),
          onIdle: () => {
            if (visibleDimensionProbeStates.get(libraryId) === coordinator) {
              visibleDimensionProbeStates.delete(libraryId);
            }
          },
          yieldAfterBatch: async () => {
            if (startupBurstGates.isBrowseServed(libraryId)) {
              await new Promise<void>((resolve) => setImmediate(resolve));
            }
          },
        });
      state = coordinator;
      visibleDimensionProbeStates.set(libraryId, coordinator);
    }
    state.update(assetIds);
  }

  function cancelVisibleWindowDimensionProbes(libraryId: string): void {
    const state = visibleDimensionProbeStates.get(libraryId);
    if (!state) return;
    state.stop();
    visibleDimensionProbeStates.delete(libraryId);
  }

  function cancelSecondaryMediaRetry(libraryId: string): void {
    const timer = secondaryMediaRetryTimers.get(libraryId);
    if (timer !== undefined) clearTimeout(timer);
    secondaryMediaRetryTimers.delete(libraryId);
  }

  function scheduleSecondaryMediaRetry(libraryId: string, delayMs: number): void {
    if (secondaryMediaRetryTimers.has(libraryId)) return;
    const timer = setTimeout(() => {
      secondaryMediaRetryTimers.delete(libraryId);
      if (!libraryAccessAllowed(libraryId)) return;
      if (automaticMediaAdmissionAllowed(libraryId)) {
        scheduleSecondaryMediaQueue(libraryId);
      } else {
        wakeExplicitQueuedMediaJobs(libraryId);
      }
    }, Math.max(250, delayMs));
    timer.unref?.();
    secondaryMediaRetryTimers.set(libraryId, timer);
  }

  function noteInteractiveMediaRequest(
    libraryId: string,
    options: { abortSecondary?: boolean } = {},
  ): void {
    const idleUntil = Date.now() + 2_000;
    secondaryMediaIdleUntil.set(libraryId, idleUntil);
    libraryService.noteInteractiveActivity(libraryId, 2_000);
    if (options.abortSecondary !== false && !urgentSecondaryMediaQueues.has(libraryId)) {
      const controller = activeSecondaryMediaQueueControllers.get(libraryId);
      if (controller) {
        rescheduledSecondaryMediaQueues.add(libraryId);
        controller.abort();
      }
    }
  }

  function suspendAutomaticMediaForInteractive(libraryId: string): void {
    const thumbnailController = activeThumbnailQueueControllers.get(libraryId);
    if (thumbnailController) {
      thumbnailController.abort();
    } else if (activeThumbnailQueues.has(libraryId)) {
      pendingThumbnailQueueAborts.add(libraryId);
    }
    if (!urgentSecondaryMediaQueues.has(libraryId)) {
      const controller = activeSecondaryMediaQueueControllers.get(libraryId);
      if (controller) {
        rescheduledSecondaryMediaQueues.add(libraryId);
        controller.abort();
      }
    }
  }

  function cancelAutomaticMediaForLibrary(libraryId: string): void {
    const thumbnailController = activeThumbnailQueueControllers.get(libraryId);
    if (thumbnailController) {
      thumbnailController.abort();
    } else if (activeThumbnailQueues.has(libraryId)) {
      pendingThumbnailQueueAborts.add(libraryId);
    } else {
      pendingThumbnailQueueAborts.delete(libraryId);
    }
    rescheduledThumbnailQueues.delete(libraryId);
    pendingExplicitPrimaryWakes.delete(libraryId);
    pendingVisibleThumbnailWaves.delete(libraryId);
    pendingReconciledPrimaryAssetIds.delete(libraryId);
    activeReconciledPrimaryBatches.delete(libraryId);
    pendingReconciledPrimaryResumes.delete(libraryId);
    cancelReconciledPrimaryIdleRetry(libraryId);
    cancelThumbnailQueueFailureRetry(libraryId);
    cancelMediaResourceRetry(libraryId);
    pendingStartupThumbnailAdmission.cancel(libraryId);
    const secondaryController = activeSecondaryMediaQueueControllers.get(libraryId);
    if (secondaryController) secondaryController.abort();
    rescheduledSecondaryMediaQueues.delete(libraryId);
    resumeNormalSecondaryAfterUrgent.delete(libraryId);
    cancelSecondaryMediaRetry(libraryId);
    secondaryMediaFairnessTurns.delete(libraryId);
    rawMetadataBackfillAdmissionGate.cancel(libraryId);
    secondaryMediaIdleUntil.delete(libraryId);
    urgentSecondaryMediaQueues.delete(libraryId);
    urgentSecondaryMediaAssetIds.delete(libraryId);
  }

  function scheduleSecondaryMediaQueue(
    libraryId: string,
    options: { urgent?: boolean; assetId?: string } = {},
  ): void {
    if (!libraryAccessAllowed(libraryId)) return;
    const urgentExplicit =
      options.urgent === true &&
      libraryService.hasExplicitQueuedMediaJobs(libraryId, SECONDARY_MEDIA_JOB_KINDS);
    if (!automaticMediaAdmissionAllowed(libraryId) && !urgentExplicit) return;
    if (options.urgent && !urgentExplicit) return;
    cancelSecondaryMediaRetry(libraryId);
    if (
      options.urgent &&
      activeSecondaryMediaQueues.has(libraryId) &&
      !urgentSecondaryMediaQueues.has(libraryId)
    ) {
      resumeNormalSecondaryAfterUrgent.add(libraryId);
    }
    if (
      !options.urgent &&
      activeSecondaryMediaQueues.has(libraryId) &&
      urgentSecondaryMediaQueues.has(libraryId)
    ) {
      resumeNormalSecondaryAfterUrgent.add(libraryId);
    }
    if (options.urgent) {
      urgentSecondaryMediaQueues.add(libraryId);
      if (options.assetId) {
        const assetIds =
          urgentSecondaryMediaAssetIds.get(libraryId) ?? new Set<string>();
        assetIds.add(options.assetId);
        urgentSecondaryMediaAssetIds.set(libraryId, assetIds);
      }
      secondaryMediaIdleUntil.set(libraryId, Date.now());
    }
    if (activeSecondaryMediaQueues.has(libraryId)) {
      if (activeSecondaryMediaQueueControllers.get(libraryId)?.signal.aborted) {
        rescheduledSecondaryMediaQueues.add(libraryId);
      }
      return;
    }
    activeSecondaryMediaQueues.add(libraryId);
    const queueController = new AbortController();
    activeSecondaryMediaQueueControllers.set(libraryId, queueController);
    const clearUrgentSecondaryAdmission = (): void => {
      urgentSecondaryMediaQueues.delete(libraryId);
      urgentSecondaryMediaAssetIds.delete(libraryId);
    };
    const finish = () => {
      if (activeSecondaryMediaQueueControllers.get(libraryId) === queueController) {
        activeSecondaryMediaQueueControllers.delete(libraryId);
        activeSecondaryMediaQueues.delete(libraryId);
        const shouldReschedule = rescheduledSecondaryMediaQueues.has(libraryId);
        const explicitStillQueued =
          urgentSecondaryMediaQueues.has(libraryId) &&
          libraryAccessAllowed(libraryId) &&
          libraryService.hasExplicitQueuedMediaJobs(
            libraryId,
            SECONDARY_MEDIA_JOB_KINDS,
          );
        const shouldKeepAutomaticOpen = automaticMediaAdmissionAllowed(libraryId);
        const shouldResumeNormal =
          resumeNormalSecondaryAfterUrgent.delete(libraryId) &&
          shouldKeepAutomaticOpen;
        if (
          (urgentSecondaryMediaQueues.has(libraryId) &&
            (shouldKeepAutomaticOpen || explicitStillQueued)) ||
          (shouldReschedule && shouldKeepAutomaticOpen)
        ) {
          const urgent = urgentSecondaryMediaQueues.has(libraryId);
          rescheduledSecondaryMediaQueues.delete(libraryId);
          setTimeout(
            () =>
              scheduleSecondaryMediaQueue(
                libraryId,
                urgent ? { urgent: true } : {},
              ),
            0,
          );
        } else {
          rescheduledSecondaryMediaQueues.delete(libraryId);
          clearUrgentSecondaryAdmission();
          if (shouldResumeNormal) {
            setTimeout(() => scheduleSecondaryMediaQueue(libraryId), 0);
          }
        }
      }
    };
    const deferOrdinaryClaim = (): boolean => {
      if (urgentSecondaryMediaQueues.has(libraryId)) return false;
      if (
        !automaticMediaAdmissionAllowed(libraryId) ||
        activeForegroundPrimaryWaves.has(libraryId) ||
        pendingVisibleThumbnailWaves.has(libraryId)
      ) {
        finish();
        return true;
      }
      const delayMs = interactiveThumbnailIdleDelayMs(libraryId);
      if (delayMs <= 0) return false;
      setTimeout(() => void runOne(), delayMs);
      return true;
    };
    const runOne = async (): Promise<void> => {
      if (queueController.signal.aborted) {
        finish();
        return;
      }
      let urgent = urgentSecondaryMediaQueues.has(libraryId);
      if (mediaResourceGuard.isCoolingDown()) {
        scheduleMediaResourceRetry(libraryId);
        if (urgent) {
          clearUrgentSecondaryAdmission();
        }
        finish();
        return;
      }
      if (deferOrdinaryClaim()) return;
      try {
        let admittedRawMetadata = 0;
        if (
          deps.rawMetadataExhaustionEnabled &&
          !rawMetadataBackfillAdmissionGate.hasState(libraryId)
        ) {
          try {
            const persistedAdmission: RawMetadataBackfillAdmissionState | null =
              libraryService.getRawMetadataBackfillAdmissionState(libraryId);
            if (persistedAdmission) {
              rawMetadataBackfillAdmissionGate.restore(libraryId, {
                exhaustedToken: persistedAdmission.exhausted
                  ? persistedAdmission.token
                  : null,
              });
            }
          } catch {
            // Lenient fallback for older/partial libraries.
          }
        }
        const rawMetadataBackfillToken = deps.rawMetadataExhaustionEnabled
          ? (() => {
              try {
                return String(libraryService.getBrowseChangeSequence(libraryId));
              } catch {
                return null;
              }
            })()
          : null;
        const attemptedRawMetadataBackfill =
          !urgent &&
          rawMetadataBackfillAdmissionGate.shouldAttempt(
            libraryId,
            rawMetadataBackfillToken,
          );
        if (attemptedRawMetadataBackfill) {
          try {
            const rawMetadataAdmission = await deps.traceActivity(
              `raw-metadata-enqueue:${libraryId}`,
              async () =>
                libraryService.enqueueRawImageMetadataBackfill(
                  libraryId,
                  RAW_METADATA_BACKFILL_BATCH_SIZE,
                ),
            );
            admittedRawMetadata = rawMetadataAdmission.admitted;
            rawMetadataBackfillAdmissionGate.noteResult(
              libraryId,
              rawMetadataBackfillToken,
              rawMetadataAdmission,
            );
            if (deps.workerCmdLogEnabled) {
              console.error(
                JSON.stringify({
                  timestamp: new Date().toISOString(),
                  scope: 'raw-metadata.admission',
                  admitted: rawMetadataAdmission.admitted,
                  probed: rawMetadataAdmission.probed,
                  budgetCapped: rawMetadataAdmission.budgetCapped,
                  exhaustedSkips:
                    rawMetadataBackfillAdmissionGate.stats().exhaustedSkips,
                }),
              );
            }
          } catch (error) {
            rawMetadataBackfillAdmissionGate.noteResult(
              libraryId,
              rawMetadataBackfillToken,
              { admitted: 0, probed: 0, budgetCapped: true },
            );
            throw error;
          }
        }
        if (queueController.signal.aborted) {
          finish();
          return;
        }
        if (deferOrdinaryClaim()) return;
        urgent = urgentSecondaryMediaQueues.has(libraryId);
        const urgentAssetIds = urgentSecondaryMediaAssetIds.get(libraryId);
        const secondaryBatchSize =
          !urgent &&
          (activeThumbnailQueues.has(libraryId) ||
            libraryService.hasQueuedPrimaryPreviewJobs(libraryId))
            ? 1
            : SECONDARY_MEDIA_BATCH_SIZE;
        const fairnessTurn =
          (secondaryMediaFairnessTurns.get(libraryId) ?? 0) + 1;
        secondaryMediaFairnessTurns.set(libraryId, fairnessTurn);
        const preferRawMetadata = !urgent && fairnessTurn % 4 === 0;

        const runSecondaryJobs = (
          jobKinds: typeof SECONDARY_MEDIA_JOB_KINDS | readonly ['extract_metadata'],
        ) =>
          deps.traceActivity(`secondary-media:${libraryId}`, () =>
            libraryService.processThumbnailQueue(libraryId, {
              maxJobs: secondaryBatchSize,
              jobKinds,
              ...(urgent ? { origin: 'explicit' as const } : {}),
              ...(urgentAssetIds && urgentAssetIds.size > 0
                ? { assetIds: [...urgentAssetIds] }
                : {}),
              signal: queueController.signal,
              onDerivedReady: (event) => {
                parentPort.postMessage({
                  type: 'asset.derived.ready',
                  libraryId,
                  assetId: event.assetId,
                  kind: event.kind,
                });
                if (event.width && event.height) {
                  parentPort.postMessage({
                    type: 'asset.dimensions.ready',
                    libraryId,
                    assetId: event.assetId,
                    width: event.width,
                    height: event.height,
                    ...(event.revisionId === undefined
                      ? {}
                      : { revisionId: event.revisionId }),
                    ...(event.previewKind === undefined
                      ? {}
                      : { previewKind: event.previewKind }),
                    ...(event.previewRevisionId === undefined
                      ? {}
                      : { previewRevisionId: event.previewRevisionId }),
                    ...(event.durationMs === undefined
                      ? {}
                      : { durationMs: event.durationMs }),
                  });
                }
              },
            }),
          );

        let processed = await runSecondaryJobs(
          preferRawMetadata ? ['extract_metadata'] : SECONDARY_MEDIA_JOB_KINDS,
        );
        if (
          processed === 0 &&
          preferRawMetadata &&
          !queueController.signal.aborted
        ) {
          processed = await runSecondaryJobs(SECONDARY_MEDIA_JOB_KINDS);
        }
        if (mediaResourceGuard.isCoolingDown()) {
          scheduleMediaResourceRetry(libraryId);
          if (urgent) {
            clearUrgentSecondaryAdmission();
          }
          finish();
          return;
        }
        if (processed > 0 && !queueController.signal.aborted) {
          const backlogged = !urgent && processed >= secondaryBatchSize;
          setTimeout(
            () => void runOne(),
            backlogged
              ? SECONDARY_MEDIA_BACKLOG_YIELD_MS
              : SECONDARY_MEDIA_IDLE_TURN_MS,
          );
          return;
        }
        if (!urgent && !queueController.signal.aborted) {
          let retryDelay = libraryService.rawImageMetadataRetryDelayMs(libraryId);
          if (retryDelay !== null && retryDelay <= 0) {
            admittedRawMetadata += await deps.traceActivity(
              `raw-metadata-retry:${libraryId}`,
              async () =>
                libraryService.requeueRawImageMetadataBackfillRetries(
                  libraryId,
                  RAW_METADATA_BACKFILL_BATCH_SIZE,
                ),
            );
            retryDelay = libraryService.rawImageMetadataRetryDelayMs(libraryId);
          }
          if (retryDelay !== null) {
            scheduleSecondaryMediaRetry(libraryId, retryDelay);
          }
          if (
            retryDelay === null &&
            !attemptedRawMetadataBackfill &&
            !rawMetadataBackfillAdmissionGate.shouldAttempt(
              libraryId,
              rawMetadataBackfillToken,
            )
          ) {
            const backfillDelay =
              rawMetadataBackfillAdmissionGate.remainingDelayMs(libraryId);
            if (backfillDelay > 0) {
              setTimeout(() => void runOne(), backfillDelay);
              return;
            }
          }
          if (admittedRawMetadata > 0) {
            setTimeout(() => void runOne(), 50);
            return;
          }
        }
        if (urgent) {
          clearUrgentSecondaryAdmission();
        }
      } catch (error) {
        if (!queueController.signal.aborted) {
          libraryService.reportDiagnostic(
            'secondary-media-schedule.process',
            error,
            { libraryId },
          );
          if (urgent) {
            clearUrgentSecondaryAdmission();
          }
        }
      }
      finish();
    };
    setTimeout(() => void runOne(), options.urgent ? 0 : 1_000);
  }

  function scheduleThumbnailScene(
    libraryId: string,
    scene: ThumbnailScheduleScene,
    assetIds?: string[],
    maxIdsOverride?: number,
    options: { light?: boolean; preemptVisible?: boolean; explicit?: boolean } = {},
  ): void {
    const configs: Record<
      ThumbnailScheduleScene,
      { limit?: number; priority: number; maxIds?: number; processMaxJobs?: number }
    > = {
      startup: { limit: 50, priority: 100, processMaxJobs: 2 },
      refresh: { limit: 50, priority: 150 },
      visible: {
        limit: THUMBNAIL_VISIBLE_PAGE_SIZE,
        priority: THUMBNAIL_VISIBLE_PRIORITY,
        maxIds: THUMBNAIL_VISIBLE_PAGE_SIZE,
      },
      linked: { limit: 50, priority: 250, maxIds: 50 },
      restore: { priority: 250, maxIds: 500 },
      mutation: { priority: 300, maxIds: 500 },
      cover: { limit: 100, priority: 400, maxIds: 300 },
    };
    const config = configs[scene];
    const maxIds = maxIdsOverride ?? config.maxIds ?? 500;
    if (
      (scene === 'cover' || scene === 'mutation') &&
      assetIds &&
      assetIds.length > 0
    ) {
      thumbnailCompletionFanout.addImmediateAssetIds(
        libraryId,
        assetIds.slice(0, maxIds),
      );
    }
    try {
      scheduleThumbnailQueue(libraryId, {
        ...(assetIds ? { assetIds: assetIds.slice(0, maxIds) } : {}),
        ...(config.limit === undefined ? {} : { limit: config.limit }),
        priority: config.priority,
        ...(config.processMaxJobs === undefined
          ? {}
          : { processMaxJobs: config.processMaxJobs }),
        origin: options.explicit ? 'explicit' : 'automatic',
        repairFailed: options.explicit ? false : !options.light,
        retryFailed: !options.explicit,
        ...(options.light || options.explicit ? { skipStaleRepair: true } : {}),
        ...(options.explicit
          ? { skipBackgroundRepair: true, suppressSecondaryQueue: true }
          : {}),
        ...(options.preemptVisible === undefined
          ? {}
          : { preemptVisible: options.preemptVisible }),
      });
    } catch {
      // Automatic media work never turns a successful foreground command into failure.
    }
  }

  function stopSchedulingOnlyForOutgoingLibrary(outgoingLibraryId: string): void {
    cancelDeferredStartupThumbnailScene(outgoingLibraryId);
    cancelAutomaticMediaForLibrary(outgoingLibraryId);
    cancelMediaResourceRetry(outgoingLibraryId);
    cancelVisibleWindowDimensionProbes(outgoingLibraryId);
    lastVisibleWindowKeyByLibrary.delete(outgoingLibraryId);
    lastVisibleWindowAssetIdsByLibrary.delete(outgoingLibraryId);
    thumbnailCompletionFanout.clear(outgoingLibraryId);
    viewportPriorityOverlay.clearLibrary(outgoingLibraryId);
    lastViewportVisibleChangeAtMs.delete(outgoingLibraryId);
    lastViewportPreemptAtMs.delete(outgoingLibraryId);
  }

  function stopAutomaticWorkForLibrary(
    libraryId: string,
    options?: { cancelQueuedJobs?: boolean },
  ): void {
    stopSchedulingOnlyForOutgoingLibrary(libraryId);
    if (options?.cancelQueuedJobs !== false) libraryService.cancelJobs(libraryId);
    deps.publishAiProgress(libraryId);
    deps.aiJobAbortRegistry.abort(libraryId);
  }

  function markLibraryClosing(libraryId: string): void {
    closingLibraryIds.add(libraryId);
    startupBurstGates.cancel(
      libraryId,
      'Library lifecycle boundary superseded startup reconciliation.',
    );
  }

  function unmarkLibraryClosing(libraryId: string): void {
    closingLibraryIds.delete(libraryId);
  }

  function shutdownAllScheduledWork(hooks?: {
    afterStartupBurstCancel?: () => void;
    beforeClosingLibraryClear?: () => void;
  }): void {
    startupBurstGates.cancelAll(
      'Worker shutdown cancelled startup reconciliation.',
    );
    hooks?.afterStartupBurstCancel?.();
    for (const libraryId of [...deferredMediaResourceRetries.keys()]) {
      cancelMediaResourceRetry(libraryId);
    }
    for (const libraryId of [...visibleDimensionProbeStates.keys()]) {
      cancelVisibleWindowDimensionProbes(libraryId);
    }
    for (const libraryId of new Set([
      ...activeThumbnailQueues,
      ...activeThumbnailQueueControllers.keys(),
      ...deferredStartupThumbnailGenerations.keys(),
      ...activeSecondaryMediaQueues,
      ...activeSecondaryMediaQueueControllers.keys(),
      ...secondaryMediaRetryTimers.keys(),
      ...pendingThumbnailQueueAborts,
      ...pendingExplicitPrimaryWakes,
      ...pendingThumbnailQueueFailureRetries.keys(),
      ...pendingThumbnailQueueFailureRecoveries,
    ])) {
      cancelAutomaticMediaForLibrary(libraryId);
    }
    hooks?.beforeClosingLibraryClear?.();
    closingLibraryIds.clear();
  }

  return {
    startupBurstGates,
    thumbnailCompletionFanout,
    viewportPriorityOverlay,
    startupThumbnailVisibleWindows,
    deferredStartupThumbnailGenerations,
    lastVisibleWindowKeyByLibrary,
    lastVisibleWindowAssetIdsByLibrary,
    lastViewportVisibleChangeAtMs,
    lastViewportPreemptAtMs,
    activeThumbnailQueueAssetScopes,
    resetVisibleViewportTracking,
    withMediaSchedulingSuspended,
    wakeExplicitQueuedMediaJobs,
    scheduleThumbnailQueue,
    scheduleSecondaryMediaQueue,
    scheduleThumbnailScene,
    scheduleOpenBackgroundReconciliation,
    deferStartupThumbnailScene,
    startDeferredStartupThumbnailScene,
    enqueueVisibleWindowDimensionProbes,
    noteInteractiveMediaRequest,
    suspendAutomaticMediaForInteractive,
    cancelAutomaticMediaForLibrary,
    stopSchedulingOnlyForOutgoingLibrary,
    stopAutomaticWorkForLibrary,
    markLibraryClosing,
    unmarkLibraryClosing,
    shutdownAllScheduledWork,
  };
}

export type WorkerMediaQueueScheduler = ReturnType<
  typeof createWorkerMediaQueueScheduler
>;
