import type { ParentPort } from 'electron';

import { DEFAULT_AI_ANALYSIS_CONCURRENCY } from '../shared/ai-concurrency';
import { parseLinkedMissingVisibilityMessage } from '../shared/linked-missing-visibility';
import { parseNetworkProxyConfigureMessage } from '../shared/network-proxy-protocol';
import {
  isInteractivePerformanceLane,
  performanceInteractionKeyForCommand,
  performanceLaneForCommand,
  shouldPreemptAutomaticMedia,
  type PerformanceRequestEnvelope,
} from '../shared/performance-contract';
import { parsePluginThumbnailExtensionsMessage } from '../shared/plugin-media-protocol';
import { createPublicError } from '../shared/protocol/errors';
import {
  parseWorkerRequest,
  type WorkerRequest,
} from '../shared/protocol/requests';
import {
  parseWorkerControlMessage,
  type AiProgressEvent,
  type WorkerResponse,
  type WorkerResult,
} from '../shared/protocol/responses';
import { AiJobAbortRegistry } from './ai/job-abort-registry';
import { AiProgressThrottler } from './ai/progress-throttler';
import { ProviderConcurrencyLimiter } from './ai/provider-concurrency-limiter';
import type { AiAnalysisControls } from './handlers/ai';
import {
  backupSemanticIndexWorkerLibrary,
  closeSemanticIndexWorkerLibrary,
} from './handlers/semantic-index';
import {
  InteractiveScheduler,
  SchedulerCancelledError,
} from './interactive-scheduler';
import { LibraryGenerationRegistry } from './library-generation';
import {
  LibraryService,
  LibraryServiceError,
  shutdownActiveMediaProcesses,
  shutdownWorkerResources,
  type ImportFailurePoint,
} from './library-service';
import {
  handleWorkerNetworkResolveProxyResponse,
  setWorkerNetworkProxyConfig,
} from './net/worker-proxy-runtime';
import {
  createWorkerOnlineMediaHooks,
  handleWorkerOnlineMediaResponse,
} from './online/online-worker-runtime';
import { publicErrorForWorkerFailure } from './public-error';
import { createWorkerMainRenderAndPluginBridge } from './runtime/main-render-and-plugin-bridge';
import { createWorkerMediaQueueScheduler } from './runtime/media-queue-scheduler';
import { createWorkerRequestDispatcher } from './runtime/request-dispatcher';
import {
  LatestSearchRequestCoordinator,
  searchRequestLaneKey,
} from './search-request-coordinator';
import { SegmentedMediaSourceValidationError } from './segmented-media';
import type { StartupBurstGateToken } from './startup-burst-gate';

const parentPort: ParentPort | undefined = process.parentPort;
if (!parentPort) {
  throw new Error('Library Worker must be started by the Electron main process.');
}

// Neutralize Electron utility-process marker so pdfjs-dist selects Node build paths.
Object.defineProperty(process, 'type', { value: undefined, configurable: true });

const WORKER_CMD_LOG = process.env.SERPENT_WORKER_CMD_LOG === '1';
const RAW_METADATA_EXHAUSTION_ENABLED =
  process.env.SERPENT_RAW_METADATA_EXHAUSTION !== '0';

let currentWorkerActivity = 'idle';

async function traceActivity<T>(label: string, work: () => Promise<T>): Promise<T> {
  const previous = currentWorkerActivity;
  currentWorkerActivity = label;
  try {
    return await work();
  } finally {
    currentWorkerActivity = previous;
  }
}

if (process.env.SERPENT_LAG_LOG === '1') {
  let lagWindowStart = Date.now();
  const lagTimer = setInterval(() => {
    const now = Date.now();
    const driftMs = now - lagWindowStart - 1_000;
    lagWindowStart = now;
    if (driftMs >= 200) {
      console.error(
        JSON.stringify({
          timestamp: new Date().toISOString(),
          scope: 'worker.eventLoop.lag',
          driftMs,
          activity: currentWorkerActivity,
        }),
      );
    }
  }, 1_000);
  lagTimer.unref?.();
}

function errorForLog(error: unknown, depth = 0): unknown {
  if (depth > 5) return { truncated: true };
  if (!(error instanceof Error)) return { value: String(error) };
  return {
    name: error.name,
    message: error.message,
    code: 'code' in error && typeof error.code === 'string' ? error.code : undefined,
    reason:
      'reason' in error && typeof error.reason === 'string'
        ? error.reason
        : undefined,
    stack: error.stack,
    cause:
      error.cause === undefined ? undefined : errorForLog(error.cause, depth + 1),
  };
}

function isLibraryTransitionCommand(commandType: string): boolean {
  return (
    commandType === 'library.open' ||
    commandType === 'library.open-eagle' ||
    commandType === 'library.open-billfish' ||
    commandType === 'library.create' ||
    commandType === 'library.close' ||
    commandType === 'library.delete-from-disk'
  );
}

function requestIdFrom(input: unknown): string | undefined {
  if (typeof input !== 'object' || input === null || !('requestId' in input)) {
    return undefined;
  }
  const requestId = input.requestId;
  return typeof requestId === 'string' &&
    requestId.trim() !== '' &&
    requestId.length <= 255
    ? requestId
    : undefined;
}

function performanceEnvelopeForRequest(
  request: WorkerRequest,
): PerformanceRequestEnvelope {
  if (request.performance) return request.performance;
  const libraryId =
    'libraryId' in request.command && typeof request.command.libraryId === 'string'
      ? request.command.libraryId
      : undefined;
  const interactionKey = performanceInteractionKeyForCommand(request.command);
  return {
    lane: performanceLaneForCommand(request.command),
    sentAtEpochMs: request.sentAt ?? Date.now(),
    ...(libraryId === undefined ? {} : { libraryId }),
    ...(interactionKey === undefined ? {} : { interactionKey }),
  };
}

function performanceAssetIdForRequest(request: WorkerRequest): string | undefined {
  return 'assetId' in request.command && typeof request.command.assetId === 'string'
    ? request.command.assetId
    : undefined;
}

function logWorkerRequestSpan(input: {
  request: WorkerRequest;
  performanceEnvelope: PerformanceRequestEnvelope;
  callbackAt: number;
  executeMs: number;
  outcome: 'ok' | 'cancelled' | 'failed';
  reasonCode?: string;
}): void {
  if (!WORKER_CMD_LOG) return;
  console.error(
    JSON.stringify({
      timestamp: new Date().toISOString(),
      scope: 'performance.span',
      requestId: input.request.requestId,
      ownerId: 'library-worker.request',
      libraryId: input.performanceEnvelope.libraryId,
      assetId: performanceAssetIdForRequest(input.request),
      lane: input.performanceEnvelope.lane,
      stage: 'request',
      queueMs: Math.max(
        0,
        input.callbackAt - input.performanceEnvelope.sentAtEpochMs,
      ),
      executeMs: Math.max(0, input.executeMs),
      outcome: input.outcome,
      ...(input.reasonCode === undefined ? {} : { reasonCode: input.reasonCode }),
    }),
  );
}

// ── Composition Root Wiring ──────────────────────────────────────────────

const aiJobAbortRegistry = new AiJobAbortRegistry();
const aiProcessBatchAbortControllers = new Map<string, AbortController>();
const libraryGenerationRegistry = new LibraryGenerationRegistry();
const providerConcurrencyLimiter = new ProviderConcurrencyLimiter(
  DEFAULT_AI_ANALYSIS_CONCURRENCY,
);
const aiProgressThrottler = new AiProgressThrottler((event) =>
  parentPort.postMessage(event),
);
const analysisControls = new Map<string, AiAnalysisControls>();
const latestAssetSearchRequests = new LatestSearchRequestCoordinator();
const interactiveScheduler = new InteractiveScheduler({
  onStall: (info) => {
    console.error(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        scope: 'worker.scheduler.stall',
        ...info,
      }),
    );
  },
});

const e2eTerminateProcessAt = (() => {
  if (process.env.SERPENT_E2E !== '1') return undefined;
  const configured = process.env.SERPENT_E2E_LIBRARY_TERMINATE_AT;
  if (configured !== 'crash-after-place' && configured !== 'crash-linked-copy-after-placement' &&
      configured !== 'crash-linked-copy-during-stage' && configured !== 'crash-linked-copy-after-commit') return undefined;
  return configured as ImportFailurePoint;
})();

const mainBridge = createWorkerMainRenderAndPluginBridge({
  parentPort,
  getLibraryService: () => libraryService,
});

function publishAiProgress(
  libraryId: string,
  changed?:
    | NonNullable<AiProgressEvent['changedJobs']>[number]
    | NonNullable<AiProgressEvent['changedJobs']>,
): void {
  try {
    const status = libraryService.getAiJobStatus(libraryId);
    const changedJobs = Array.isArray(changed)
      ? changed
      : changed
        ? [changed]
        : undefined;
    aiProgressThrottler.publish({
      type: 'ai.progress',
      libraryId,
      queued: status.queued,
      running: status.running,
      succeeded: status.succeeded,
      failed: status.failed,
      ...(changedJobs && changedJobs.length > 0 ? { changedJobs } : {}),
    });
  } catch (error) {
    if (!(error instanceof LibraryServiceError && error.code === 'LIBRARY_NOT_OPEN')) {
      throw error;
    }
  }
}

const libraryService = new LibraryService({
  extensionStagingRoot: process.env.SERPENT_EXTENSION_STAGING_ROOT,
  backupSemanticIndex: backupSemanticIndexWorkerLibrary,
  onAssetsChanged: (event) => {
    mediaScheduler.resetVisibleViewportTracking(event.libraryId);
    parentPort.postMessage(event);
  },
  onAiJobsCancelled: (libraryId, jobIds) => {
    aiJobAbortRegistry.abort(libraryId, jobIds);
    publishAiProgress(
      libraryId,
      jobIds.map((jobId) => ({ jobId, status: 'cancelled' as const })),
    );
  },
  onAssetsImported: (event) => {
    parentPort.postMessage(event);
  },
  onLibraryChanged: (event) => {
    mediaScheduler.resetVisibleViewportTracking(event.libraryId);
    parentPort.postMessage(event);
  },
  onProgress: (event) => parentPort.postMessage(event),
  documentThumbnailRenderer: (input) =>
    mainBridge.renderDocumentThumbnailViaMain(input),
  ...createWorkerOnlineMediaHooks(parentPort),
  ...(e2eTerminateProcessAt === undefined
    ? {}
    : {
        failAt: e2eTerminateProcessAt,
        terminateProcessAt: e2eTerminateProcessAt,
      }),
  onDiagnostic: ({ scope, error, context }) => {
    try {
      console.error(
        JSON.stringify({
          timestamp: new Date().toISOString(),
          scope: `worker.${scope}`,
          context,
          error: errorForLog(error),
        }),
      );
    } catch {
      // Serialization or stderr failure must not alter background execution.
    }
  },
});

const mediaScheduler = createWorkerMediaQueueScheduler({
  parentPort,
  libraryService,
  mainBridge,
  interactiveScheduler,
  libraryGenerationRegistry,
  aiJobAbortRegistry,
  publishAiProgress,
  traceActivity,
  workerCmdLogEnabled: WORKER_CMD_LOG,
  rawMetadataExhaustionEnabled: RAW_METADATA_EXHAUSTION_ENABLED,
});

const requestDispatcher = createWorkerRequestDispatcher({
  parentPort,
  libraryService,
  mainBridge,
  mediaScheduler,
  interactiveScheduler,
  libraryGenerationRegistry,
  latestAssetSearchRequests,
  aiJobAbortRegistry,
  aiProcessBatchAbortControllers,
  providerConcurrencyLimiter,
  analysisControls,
  publishAiProgress,
});

const processLifetime = setInterval(() => {}, 60 * 60_000);

// ── Worker Message Loop ──────────────────────────────────────────────────

const handleLibraryWorkerMessage = async (event: { data: unknown }): Promise<void> => {
  const input: unknown = event.data;
  const callbackAt = WORKER_CMD_LOG ? Date.now() : 0;

  const linkedMissingVisibility = parseLinkedMissingVisibilityMessage(input);
  if (linkedMissingVisibility) {
    libraryService.setShowMissingLinkedFiles(linkedMissingVisibility.show);
    return;
  }

  try {
    const proxyConfigure = parseNetworkProxyConfigureMessage(input);
    setWorkerNetworkProxyConfig(proxyConfigure.config);
    return;
  } catch {
    // Not a network proxy configure message.
  }

  if (handleWorkerNetworkResolveProxyResponse(input)) {
    return;
  }

  if (handleWorkerOnlineMediaResponse(input)) {
    return;
  }

  const thumbnailExtensions = parsePluginThumbnailExtensionsMessage(input);
  if (thumbnailExtensions) {
    const hasNewExtensions = libraryService.setPluginThumbnailExtensions(
      thumbnailExtensions.libraryId,
      thumbnailExtensions.extensions,
    );
    if (
      hasNewExtensions &&
      libraryService.hasOpenLibrary(thumbnailExtensions.libraryId)
    ) {
      mediaScheduler.scheduleThumbnailQueue(thumbnailExtensions.libraryId, {
        limit: 50,
        priority: 100,
        skipStaleRepair: true,
      });
    }
    return;
  }

  if (mainBridge.tryHandleBridgeResponseMessage(input)) {
    return;
  }

  try {
    const control = parseWorkerControlMessage(input);
    if (control.type === 'worker.shutdown') {
      mediaScheduler.shutdownAllScheduledWork({
        afterStartupBurstCancel: () => {
          for (const controller of aiProcessBatchAbortControllers.values()) {
            controller.abort();
          }
          aiJobAbortRegistry.abortAll();
          aiProgressThrottler.clearAll();
        },
        beforeClosingLibraryClear: () => {
          interactiveScheduler.cancelAllQueued();
        },
      });
      libraryGenerationRegistry.reset();
      await aiJobAbortRegistry.drain(undefined, 1_500);
      await closeSemanticIndexWorkerLibrary();
      await shutdownWorkerResources(
        (timeoutMs) => libraryService.closeAllAsync(timeoutMs),
        shutdownActiveMediaProcesses,
        500,
      );
      parentPort.postMessage({ type: 'worker.shutdown.ack' });
      clearInterval(processLifetime);
      return;
    }
  } catch {
    // Normal Worker request; validate below.
  }

  const requestId = requestIdFrom(input);
  if (!requestId) return;

  const cmdLogReceivedAt = WORKER_CMD_LOG ? performance.now() : 0;

  let response: WorkerResponse;
  const responseCommandType =
    typeof input === 'object' &&
    input !== null &&
    'command' in input &&
    typeof input.command === 'object' &&
    input.command !== null &&
    'type' in input.command
      ? String(input.command.type)
      : '';
  let trackedLibraryId: string | undefined;
  let trackedLibraryGeneration: number | undefined;
  let startupResponseGate: StartupBurstGateToken | undefined;

  try {
    const request = parseWorkerRequest(input);
    const performanceEnvelope = performanceEnvelopeForRequest(request);
    const cmdNavigationIdRaw = (request.command as { navigationId?: unknown })
      .navigationId;
    const cmdLogNavigationId =
      typeof cmdNavigationIdRaw === 'string' ? cmdNavigationIdRaw : undefined;
    trackedLibraryId = performanceEnvelope.libraryId;
    trackedLibraryGeneration =
      performanceEnvelope.libraryGeneration ??
      (trackedLibraryId === undefined
        ? undefined
        : libraryGenerationRegistry.current(trackedLibraryId));
    if (trackedLibraryId !== undefined) {
      mediaScheduler.startupBurstGates.beginCommand(
        trackedLibraryId,
        trackedLibraryGeneration,
      );
    }

    const generationBoundLibraryId = performanceEnvelope.libraryId;
    const generationBoundGeneration = performanceEnvelope.libraryGeneration;
    const generationBound =
      generationBoundGeneration === undefined ||
      generationBoundLibraryId === undefined
        ? undefined
        : () =>
            libraryGenerationRegistry.isCurrent(
              generationBoundLibraryId,
              generationBoundGeneration,
            );

    const scheduledRequest = {
      requestId: request.requestId,
      lane: performanceEnvelope.lane,
      label: request.command.type,
      ...(performanceEnvelope.deadlineAtEpochMs === undefined
        ? {}
        : { deadlineAtEpochMs: performanceEnvelope.deadlineAtEpochMs }),
      ...(performanceEnvelope.libraryId === undefined
        ? {}
        : { libraryId: performanceEnvelope.libraryId }),
      ...(performanceEnvelope.libraryGeneration === undefined
        ? {}
        : { libraryGeneration: performanceEnvelope.libraryGeneration }),
      ...(performanceEnvelope.consumerId === undefined
        ? {}
        : { consumerId: performanceEnvelope.consumerId }),
      ...(performanceEnvelope.interactionKey === undefined
        ? {}
        : { interactionKey: performanceEnvelope.interactionKey }),
      ...(performanceEnvelope.interactionGeneration === undefined
        ? {}
        : { interactionGeneration: performanceEnvelope.interactionGeneration }),
      ...(request.command.type === 'library.close' ||
      request.command.type === 'library.delete-from-disk'
        ? { lifecycleBoundary: true }
        : {}),
      ...(isLibraryTransitionCommand(request.command.type)
        ? { lifecyclePriority: true }
        : {}),
      ...(generationBound === undefined ? {} : { isCurrent: generationBound }),
    } as const;

    const lifecycleBoundary =
      request.command.type === 'library.close' ||
      request.command.type === 'library.delete-from-disk';
    const lifecycleLibraryId =
      request.command.type === 'library.close' ||
      request.command.type === 'library.delete-from-disk'
        ? request.command.libraryId
        : undefined;

    const onAdmitted = (): void => {
      if (lifecycleBoundary) {
        mediaScheduler.markLibraryClosing(lifecycleLibraryId!);
      }
      if (
        isInteractivePerformanceLane(performanceEnvelope.lane) &&
        performanceEnvelope.libraryId !== undefined &&
        shouldPreemptAutomaticMedia(request.command, performanceEnvelope.lane)
      ) {
        mediaScheduler.suspendAutomaticMediaForInteractive(
          performanceEnvelope.libraryId,
        );
      }
      if (
        request.command.type === 'media.get-preview-artifact' ||
        request.command.type === 'asset.text.read' ||
        request.command.type === 'asset.zip.list' ||
        request.command.type === 'asset.zip.read-entry' ||
        request.command.type === 'media.get-source-path'
      ) {
        mediaScheduler.noteInteractiveMediaRequest(request.command.libraryId, {
          abortSecondary: request.command.type !== 'media.get-source-path',
        });
        if (request.command.type === 'media.get-preview-artifact') {
          libraryService.interruptThumbnailJobsOutsideViewport(
            request.command.libraryId,
            [request.command.assetId],
          );
        }
      }
      if (request.command.type === 'asset.search') {
        mediaScheduler.noteInteractiveMediaRequest(request.command.libraryId, {
          abortSecondary: false,
        });
        latestAssetSearchRequests.mark(
          request.command.libraryId,
          searchRequestLaneKey(request.command),
          request.requestId,
        );
      } else if (request.command.type === 'asset.thumbnail.visible-window') {
        mediaScheduler.noteInteractiveMediaRequest(request.command.libraryId);
      }
    };

    const runScheduled = async (): Promise<WorkerResult> => {
      const dispatchStartedAt = performance.now();
      const previousActivity = currentWorkerActivity;
      currentWorkerActivity = `command:${request.command.type}`;
      let outcome: 'ok' | 'failed' = 'ok';
      let reasonCode: string | undefined;
      try {
        const result = await requestDispatcher.handleRequest(request);
        if (!result.ok) {
          outcome = 'failed';
          reasonCode = result.error.code;
        }
        libraryGenerationRegistry.observeResult(result);
        if (result.ok && result.type === 'library.opened') {
          mediaScheduler.unmarkLibraryClosing(result.library.libraryId);
          if (result.library.readOnly) return result;
          mediaScheduler.wakeExplicitQueuedMediaJobs(result.library.libraryId);
          const generation = libraryGenerationRegistry.current(
            result.library.libraryId,
          );
          if (generation !== undefined) {
            startupResponseGate =
              mediaScheduler.scheduleOpenBackgroundReconciliation(
                result.library.libraryId,
                generation,
              );
            mediaScheduler.deferStartupThumbnailScene(
              result.library.libraryId,
              generation,
            );
          }
        }
        return result;
      } catch (error) {
        outcome = 'failed';
        reasonCode = error instanceof Error ? error.name : 'UNKNOWN_ERROR';
        throw error;
      } finally {
        if (lifecycleBoundary && outcome === 'failed') {
          mediaScheduler.unmarkLibraryClosing(lifecycleLibraryId!);
        }
        const executeMs = performance.now() - dispatchStartedAt;
        currentWorkerActivity = previousActivity;
        logWorkerRequestSpan({
          request,
          performanceEnvelope,
          callbackAt,
          executeMs,
          outcome,
          ...(reasonCode === undefined ? {} : { reasonCode }),
        });
        if (WORKER_CMD_LOG) {
          console.error(
            JSON.stringify({
              timestamp: new Date().toISOString(),
              scope: 'worker.cmd',
              requestId: request.requestId,
              type: request.command.type,
              lane: performanceEnvelope.lane,
              ...(performanceEnvelope.libraryId === undefined
                ? {}
                : { libraryId: performanceEnvelope.libraryId }),
              ...(cmdLogNavigationId === undefined
                ? {}
                : { navigationId: cmdLogNavigationId }),
              callbackAt,
              sentAt: performanceEnvelope.sentAtEpochMs,
              queueMs: Math.max(
                0,
                callbackAt - performanceEnvelope.sentAtEpochMs,
              ),
              schedulerWaitMs:
                Math.round((dispatchStartedAt - cmdLogReceivedAt) * 100) / 100,
              runMs: Math.round(executeMs * 100) / 100,
              outcome,
              ...(reasonCode === undefined ? {} : { reasonCode }),
            }),
          );
        }
      }
    };

    try {
      const cancelWhileTransferRuns =
        request.command.type === 'library.import-cancel' ||
        request.command.type === 'library.export-cancel' ||
        request.command.type === 'asset.delete-cancel' ||
        request.command.type === 'extension.cancel-segmented-video' ||
        request.command.type === 'semantic.index.cancel-search' ||
        request.command.type === 'ai.cancel-jobs' ||
        request.command.type === 'ai.pause-jobs';
      const aiProcessLibraryId =
        request.command.type === 'ai.process-queue'
          ? request.command.libraryId
          : undefined;
      response = {
        requestId: request.requestId,
        result: cancelWhileTransferRuns
          ? generationBound !== undefined && !generationBound()
            ? { ok: false, error: createPublicError('CANCELLED') }
            : await runScheduled()
          : await interactiveScheduler.schedule(
              scheduledRequest,
              runScheduled,
              {
                ...(lifecycleBoundary
                  ? { cancelQueuedForLibrary: lifecycleLibraryId! }
                  : {}),
                ...(aiProcessLibraryId === undefined
                  ? {}
                  : {
                      cancel: () => {
                        aiProcessBatchAbortControllers
                          .get(request.requestId)
                          ?.abort();
                        aiJobAbortRegistry.abort(aiProcessLibraryId);
                      },
                    }),
                onAdmitted,
              },
            ),
      };
    } catch (error) {
      if (!(error instanceof SchedulerCancelledError)) throw error;
      logWorkerRequestSpan({
        request,
        performanceEnvelope,
        callbackAt,
        executeMs: 0,
        outcome: 'cancelled',
        reasonCode: error.reasonCode,
      });
      response = {
        requestId: request.requestId,
        result: { ok: false, error: createPublicError('CANCELLED') },
      };
    }
  } catch (error) {
    console.error(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        scope: 'worker.request',
        requestId,
        commandType:
          typeof input === 'object' &&
          input !== null &&
          'command' in input &&
          typeof input.command === 'object' &&
          input.command !== null &&
          'type' in input.command
            ? String(input.command.type)
            : 'malformed',
        error: errorForLog(error),
      }),
    );
    response = {
      requestId,
      result: {
        ok: false,
        error: publicErrorForWorkerFailure(error),
        ...(error instanceof SegmentedMediaSourceValidationError
          ? { errorCode: 'SEGMENTED_SOURCE_VALIDATION' as const }
          : {}),
      },
    };
  }

  parentPort.postMessage(response);
  if (startupResponseGate !== undefined) {
    mediaScheduler.startupBurstGates.finishOpenResponse(startupResponseGate);
  }
  if (trackedLibraryId !== undefined) {
    mediaScheduler.startupBurstGates.finishCommand({
      libraryId: trackedLibraryId,
      ...(trackedLibraryGeneration === undefined
        ? {}
        : { generation: trackedLibraryGeneration }),
      commandType: responseCommandType,
      servedSuccessfully: response.result.ok,
    });
  }
};

parentPort.on('message', (event) => {
  void handleLibraryWorkerMessage(event);
});

process.stdout.write(
  `${JSON.stringify({ scope: 'worker.boot', message: 'worker module loaded, sending ready.' })}\n`,
);
parentPort.postMessage({ type: 'worker.ready' });
