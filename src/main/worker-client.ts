import { randomUUID } from 'node:crypto';

import { utilityProcess, type UtilityProcess } from 'electron';

import type { WorkerCommand, WorkerHistoryContext } from '../shared/protocol/requests';
import {
  correlateBrokerRoundTrip,
  type PerformanceLane,
} from '../shared/performance-contract';
import type { AppLogger } from './app-logger';
import { LibraryRequestBroker } from './library-request-broker';
import { mediaBinaryWorkerEnv } from './media-binary-env';
import {
  parseWorkerControlMessage,
  parseAssetChangeEvent,
  parseAssetImportedEvent,
  parseLibraryChangedEvent,
  parseWorkerReadyMessage,
  parseWorkerResponse,
  parseProgressEvent,
  parseThumbnailEvent,
  parseAiInputReadyEvent,
  parseAiProgressEvent,
  parseAiAnalysisCompletedEvent,
  parseAiContentClearedEvent,
  type WorkerResult,
  type InternalLibrarySummary,
  type AssetChangeEvent,
  type AssetImportedEvent,
  type LibraryChangedEvent,
  type ProgressEvent,
  type ThumbnailEvent,
  type AiInputReadyEvent,
  type AiProgressEvent,
  type AiAnalysisCompletedEvent,
  type AiContentClearedEvent,
} from '../shared/protocol/responses';
import {
  parsePluginMediaProviderRequest,
  type PluginMediaProviderRequest,
  type PluginMediaProviderResult,
} from '../shared/plugin-media-protocol';
import {
  parseModelThumbnailRenderCancel,
  parseModelThumbnailMainRenderRequest,
  type ModelThumbnailSourceAuthorization,
  type ModelThumbnailRenderRequest,
  type ModelThumbnailRenderResult,
} from '../shared/model-thumbnail-protocol';
import {
  parseDocumentThumbnailRenderRequest,
  type DocumentThumbnailRenderRequest,
  type DocumentThumbnailRenderResponse,
} from '../shared/document-thumbnail-protocol';
import { parseNetworkResolveProxyRequest } from '../shared/network-proxy-protocol';
import type { NetworkProxyRuntimeConfig } from '../shared/network-settings';
import {
  parseOnlineMediaDownloadVideoRequest,
  parseOnlineMediaResolveRequest,
  parseOnlineMediaThumbnailRequest,
  type OnlineMediaDownloadVideoRequest,
  type OnlineMediaDownloadVideoResponse,
  type OnlineMediaResolveRequest,
  type OnlineMediaResolveResponse,
  type OnlineMediaThumbnailRequest,
  type OnlineMediaThumbnailResponse,
} from '../shared/online-asset-protocol';

interface PendingRequest {
  commandType: string;
  lane: PerformanceLane;
  resolve(result: WorkerResult): void;
  reject(error: Error): void;
  sentAt: number | undefined;
  sentAtEpochMs: number;
  timer: ReturnType<typeof setTimeout> | undefined;
}

// 15s: a cold UtilityProcess spawn under memory pressure (large game/IDE
// processes, AV scanning the fresh bundle) legitimately exceeds 5s before the
// worker module finishes loading; a too-tight handshake fails startup.
const READY_TIMEOUT_MS = 15_000;
const PROVIDER_REQUEST_TIMEOUT_MS = 15_000;
const FILE_OPERATION_TIMEOUT_MS = 5 * 60_000;
const AI_QUEUE_TIMEOUT_MS = 10 * 60_000;
const SHUTDOWN_TIMEOUT_MS = 10_000;
const WORKER_CMD_LOG = process.env.SERPENT_WORKER_CMD_LOG === '1';

/**
 * Local resource commands are allowed to finish at their own pace. Their
 * duration depends on the selected library, filesystem, media content and
 * current system load, none of which is a valid product deadline. Worker
 * liveness is handled by the child exit/protocol paths below; a slow local
 * operation must not be reported as a failed operation merely because a
 * guessed wall-clock budget expired.
 */
const LOCAL_RESOURCE_COMMAND_PREFIXES = [
  'library.',
  'folder.',
  'linked-folder.',
  'asset.',
  'online.asset.',
  'media.',
  'model.',
  'smart-collection.',
] as const;

/**
 * Disk-bound transfer commands that do not use one of the local prefixes
 * above. A slow machine or a large external-library conversion can run for
 * longer than any honest wall-clock budget; Main must wait until the Worker
 * finishes or the user cancels.
 */
const UNBOUNDED_WORKER_COMMANDS = new Set([
  'automation.file-import-plan',
  'automation.file-operation-plan',
  // WebDAV sync transfers every changed asset in both directions plus the
  // full remote manifest; a large library legitimately outlives the 15s
  // default, same as the disk-bound transfer commands above. Opening a
  // remote library also downloads the entire library before returning.
  'sync.preview',
  'sync.run',
  'sync.list-remote-libraries',
  'sync.open-remote-library',
  // A local file upload has no remote network deadline. The URL variant
  // remains bounded by the download policy below.
  'extension.save-from-file',
  'extension.save-segmented-video',
  'online.asset.download-video',
]);

// These requests cross a provider/network boundary and already have their
// own bounded protocol. Keep a finite Main-side envelope for a dead provider,
// but never use it as the default for local SQLite/filesystem work.
const BOUNDED_PROVIDER_COMMANDS = new Set([
  'ai.test-connection',
  'ai.list-models',
]);

function isLocalResourceCommand(commandType: string): boolean {
  return LOCAL_RESOURCE_COMMAND_PREFIXES.some((prefix) => commandType.startsWith(prefix));
}

export class WorkerRequestTimeoutError extends Error {
  readonly code = 'WORKER_REQUEST_TIMEOUT' as const;

  constructor(
    readonly requestId: string,
    readonly commandType: string,
  ) {
    super(`Library Worker request timed out (${requestId}).`);
    this.name = 'WorkerRequestTimeoutError';
  }
}

export class WorkerUnavailableError extends Error {
  readonly code = 'WORKER_UNAVAILABLE' as const;

  constructor() {
    super('Library Worker is unavailable.');
    this.name = 'WorkerUnavailableError';
  }
}

export type WorkerRecoveryEvent =
  | { state: 'recovering'; exitCode: number }
  | { state: 'recovered'; libraries: InternalLibrarySummary[]; failedLibraryIds: string[] }
  | { state: 'failed' };

export function requestTimeoutForCommand(
  command: WorkerCommand | WorkerCommand['type'],
): number | null {
  const commandType = typeof command === 'string' ? command : command.type;
  // AI requests have their own provider request/cancellation policy. Keep
  // their finite request envelope ahead of the broad asset.* local rule.
  if (commandType === 'ai.process-queue') {
    if (typeof command === 'object' && command.type === 'ai.process-queue') {
      const lanes = Math.max(1, Math.min(command.maxJobs, command.concurrencyLimit));
      const waves = Math.ceil(command.maxJobs / lanes);
      return Math.max(
        AI_QUEUE_TIMEOUT_MS,
        (waves * command.requestTimeoutMs) + 60_000,
      );
    }
    return AI_QUEUE_TIMEOUT_MS;
  }
  if (commandType === 'asset.analyze') {
    return AI_QUEUE_TIMEOUT_MS;
  }
  if (BOUNDED_PROVIDER_COMMANDS.has(commandType)) {
    return PROVIDER_REQUEST_TIMEOUT_MS;
  }
  // A probe can wait behind an exclusive, hours-long sync.run mutation. Its
  // HTTP calls have their own deadlines in WebDAVDriver; a Main-side timer
  // would expire while the request is still in the Worker admission queue.
  if (commandType === 'sync.probe') return null;
  if (UNBOUNDED_WORKER_COMMANDS.has(commandType) || isLocalResourceCommand(commandType)) {
    return null;
  }
  if (
    commandType === 'extension.save-from-url'
  ) return FILE_OPERATION_TIMEOUT_MS;
  return null;
}

/** True when a Worker message looks like a push event rather than a request/response. */
export function isWorkerEventShapedMessage(message: unknown): boolean {
  if (typeof message !== 'object' || message === null || Array.isArray(message)) return false;
  const record = message as Record<string, unknown>;
  if (typeof record.type !== 'string' || record.type.length === 0) return false;
  if ('requestId' in record) return false;
  if ('result' in record) return false;
  return true;
}

export class LibraryWorkerClient {
  readonly #modulePath: string;
  #child: UtilityProcess | undefined;
  #ready = false;
  #pending = new Map<string, PendingRequest>();
  #expiredRequestIds = new Set<string>();
  #requestBroker = new LibraryRequestBroker();
  #shutdownAck: (() => void) | undefined;
  #shuttingDown = false;
  #stopping = false;
  #hasStarted = false;
  #recoveryPromise: Promise<void> | undefined;
  #recentUnexpectedExits: number[] = [];
  #knownLibraries = new Map<string, InternalLibrarySummary>();
  #recoveryListeners = new Set<(event: WorkerRecoveryEvent) => void>();
  #assetChangeListeners = new Set<(event: AssetChangeEvent) => void>();
  #assetImportedListeners = new Set<(event: AssetImportedEvent) => void>();
  #libraryChangedListeners = new Set<(event: LibraryChangedEvent) => void>();
  #progressListeners = new Set<(event: ProgressEvent) => void>();
  #thumbnailListeners = new Set<(event: ThumbnailEvent) => void>();
  #aiInputReadyListeners = new Set<(event: AiInputReadyEvent) => void>();
  #aiProgressListeners = new Set<(event: AiProgressEvent) => void>();
  #aiCompletedListeners = new Set<(event: AiAnalysisCompletedEvent) => void>();
  #aiClearedListeners = new Set<(event: AiContentClearedEvent) => void>();
  #pluginMediaProviderListener:
    ((request: PluginMediaProviderRequest) => Promise<PluginMediaProviderResult>) | undefined;
  #modelThumbnailRenderListener:
    ((
      request: ModelThumbnailRenderRequest,
      sourceAuthorizations: readonly ModelThumbnailSourceAuthorization[],
    ) => Promise<ModelThumbnailRenderResult>) | undefined;
  #modelThumbnailRenderCancelListener: ((requestId: string) => void) | undefined;
  #documentThumbnailRenderListener:
    ((request: DocumentThumbnailRenderRequest) => Promise<DocumentThumbnailRenderResponse["result"]>) | undefined;
  #networkResolveProxyListener: ((url: string) => Promise<string>) | undefined;
  #onlineMediaResolveListener:
    ((request: OnlineMediaResolveRequest) => Promise<OnlineMediaResolveResponse['result']>) | undefined;
  #onlineMediaThumbnailListener:
    ((request: OnlineMediaThumbnailRequest) => Promise<OnlineMediaThumbnailResponse['result']>) | undefined;
  #onlineMediaDownloadVideoListener:
    ((request: OnlineMediaDownloadVideoRequest) => Promise<OnlineMediaDownloadVideoResponse['result']>) | undefined;

  constructor(
    modulePath: string,
    private readonly logger: AppLogger,
    private readonly workerEnvironment: NodeJS.ProcessEnv = process.env,
  ) {
    this.#modulePath = modulePath;
  }

  get available(): boolean {
    return this.#ready && this.#child !== undefined && this.#recoveryPromise === undefined;
  }

  onRecovery(listener: (event: WorkerRecoveryEvent) => void): () => void {
    this.#recoveryListeners.add(listener);
    return () => this.#recoveryListeners.delete(listener);
  }

  #publishRecovery(event: WorkerRecoveryEvent): void {
    for (const listener of this.#recoveryListeners) listener(event);
  }

  async start(): Promise<void> {
    if (this.#child) throw new Error('Library Worker has already been started.');

    // A cold UtilityProcess spawn can be transiently slow on loaded machines
    // (memory pressure, antivirus scanning the freshly built bundle): the
    // fixed 5s ready handshake used to fail `npm start` outright (regression
    // observed on Windows under heavy load — worker.boot never logged, the
    // module simply had not finished loading). Retry the spawn once before
    // failing startup so a slow first boot survives.
    let lastError: unknown;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        await this.#startAttempt(attempt);
        return;
      } catch (error) {
        lastError = error;
        if (attempt === 1) {
          this.logger.info(
            'worker.ready-retry',
            'Library Worker failed to become ready on the first attempt; retrying the spawn.',
          );
        }
      }
    }
    throw lastError;
  }

  async #startAttempt(attempt: number): Promise<void> {
    // Profiling hook: `SERPENT_WORKER_INSPECT=<port>` starts the Library Worker
    // with a V8 inspector so an operator benchmark can attach a CPU profiler to
    // the process that owns SQLite and the filesystem. Never set in production.
    const inspectPort = process.env.SERPENT_WORKER_INSPECT;
    const child = utilityProcess.fork(this.#modulePath, [], {
      serviceName: 'Serpent Library Worker',
      stdio: 'pipe',
      ...(inspectPort && /^\d+$/.test(inspectPort)
        ? { execArgv: [`--inspect=127.0.0.1:${inspectPort}`] }
        : {}),
      // GUI / UtilityProcess PATH often omits user-installed ffmpeg; pin
      // absolute bundled/dev media CLIs so video posters match hover preview.
      env: mediaBinaryWorkerEnv(this.workerEnvironment),
    });
    this.#child = child;
    child.stdout?.on('data', (chunk) => this.logger.worker('stdout', chunk));
    child.stdout?.on('error', (error) => this.logger.error('worker.stdout', error));
    child.stderr?.on('data', (chunk) => this.logger.worker('stderr', chunk));
    child.stderr?.on('error', (error) => this.logger.error('worker.stderr', error));
    child.on('error', (type, location, report) => {
      this.logger.error('worker.fatal', new Error(`Library Worker fatal error: ${type}.`), {
        location,
        report,
      });
    });
    child.on('spawn', () => {
      this.logger.info('worker.spawn', 'Library Worker spawned.', {
        pid: child.pid,
        attempt,
      });
    });
    child.on('exit', (code) => this.#onExit(child, code));

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        // CI 诊断：超时是启动慢还是 worker 死，靠 worker.boot / worker.exit
        // 日志区分；此处补一条超时记录（此前 reject 前无日志，main 若随后
        // 崩溃会完全无痕）。
        this.logger.error(
          'worker.ready-timeout',
          new Error('Library Worker ready handshake timed out.'),
          { pid: child.pid, timeoutMs: READY_TIMEOUT_MS, attempt },
        );
        child.kill();
        reject(new Error('Library Worker ready handshake timed out.'));
      }, READY_TIMEOUT_MS);

      const onInitialMessage = (message: unknown) => {
        try {
          parseWorkerReadyMessage(message);
        } catch (error) {
          clearTimeout(timer);
          child.off('message', onInitialMessage);
          child.kill();
          reject(new Error('Library Worker sent a malformed ready handshake.', { cause: error }));
          return;
        }

        clearTimeout(timer);
        child.off('message', onInitialMessage);
        this.#ready = true;
        this.#hasStarted = true;
        child.on('message', (message) => {
          if (this.#child === child) this.#onMessage(message);
        });
        resolve();
      };

      child.once('exit', (code) => {
        if (!this.#ready) {
          clearTimeout(timer);
          reject(new Error(`Library Worker exited before ready (${code}).`));
        }
      });
      child.on('message', onInitialMessage);
    });
  }

  request(
    command: WorkerCommand,
    options: {
      dispatch?: 'automation-readonly';
      historyContext?: WorkerHistoryContext;
      consumerId?: string;
      catalogSequence?: number;
      snapshotGeneration?: number | null;
      minCatalogSequence?: number;
    } = {},
  ): Promise<WorkerResult> {
    if (this.#recoveryPromise) {
      return this.#recoveryPromise.then(() => this.#requestReady(command, options));
    }
    return this.#requestReady(command, options);
  }

  #requestReady(
    command: WorkerCommand,
    options: {
      dispatch?: 'automation-readonly';
      historyContext?: WorkerHistoryContext;
      consumerId?: string;
      catalogSequence?: number;
      snapshotGeneration?: number | null;
      minCatalogSequence?: number;
    } = {},
  ): Promise<WorkerResult> {
    const child = this.#child;
    if (!child || !this.#ready) return Promise.reject(new WorkerUnavailableError());

    const requestId = randomUUID();
    const sentAtEpochMs = Date.now();
    return new Promise<WorkerResult>((resolve, reject) => {
      const baseTimeout = requestTimeoutForCommand(command);
      const performanceEnvelope = this.#requestBroker.envelopeFor(command, {
        sentAtEpochMs,
        timeoutMs: baseTimeout,
        ...(options.consumerId === undefined ? {} : { consumerId: options.consumerId }),
        ...(options.catalogSequence === undefined ? {} : { catalogSequence: options.catalogSequence }),
        ...(options.snapshotGeneration === undefined
          ? {}
          : { snapshotGeneration: options.snapshotGeneration }),
        ...(options.minCatalogSequence === undefined
          ? {}
          : { minCatalogSequence: options.minCatalogSequence }),
      });
      const timer = baseTimeout == null
        ? undefined
        : setTimeout(() => {
          this.#pending.delete(requestId);
          this.#expiredRequestIds.add(requestId);
          const cleanupTimer = setTimeout(
            () => this.#expiredRequestIds.delete(requestId),
            10 * 60_000,
          );
          cleanupTimer.unref();
          reject(new WorkerRequestTimeoutError(requestId, command.type));
        }, baseTimeout);

      const sentAt = WORKER_CMD_LOG ? Date.now() : undefined;
      this.#pending.set(requestId, {
        commandType: command.type,
        lane: performanceEnvelope.lane,
        resolve,
        reject,
        sentAt,
        sentAtEpochMs,
        timer,
      });
      child.postMessage({
        requestId,
        command,
        ...(sentAt === undefined ? {} : { sentAt }),
        performance: performanceEnvelope,
        ...(options.dispatch === undefined ? {} : { dispatch: options.dispatch }),
        ...(options.historyContext === undefined ? {} : { historyContext: options.historyContext }),
      });
    });
  }

  onAssetsChanged(listener: (event: AssetChangeEvent) => void): () => void {
    this.#assetChangeListeners.add(listener);
    return () => this.#assetChangeListeners.delete(listener);
  }

  onAssetsImported(listener: (event: AssetImportedEvent) => void): () => void {
    this.#assetImportedListeners.add(listener);
    return () => this.#assetImportedListeners.delete(listener);
  }

  onLibraryChanged(listener: (event: LibraryChangedEvent) => void): () => void {
    this.#libraryChangedListeners.add(listener);
    return () => this.#libraryChangedListeners.delete(listener);
  }

  onProgress(listener: (event: ProgressEvent) => void): () => void {
    this.#progressListeners.add(listener);
    return () => this.#progressListeners.delete(listener);
  }

  onThumbnailEvent(listener: (event: ThumbnailEvent) => void): () => void {
    this.#thumbnailListeners.add(listener);
    return () => this.#thumbnailListeners.delete(listener);
  }

  onAiInputReady(listener: (event: AiInputReadyEvent) => void): () => void {
    this.#aiInputReadyListeners.add(listener);
    return () => this.#aiInputReadyListeners.delete(listener);
  }

  onAiProgress(listener: (event: AiProgressEvent) => void): () => void {
    this.#aiProgressListeners.add(listener);
    return () => this.#aiProgressListeners.delete(listener);
  }

  onAiAnalysisCompleted(listener: (event: AiAnalysisCompletedEvent) => void): () => void {
    this.#aiCompletedListeners.add(listener);
    return () => this.#aiCompletedListeners.delete(listener);
  }

  onAiContentCleared(listener: (event: AiContentClearedEvent) => void): () => void {
    this.#aiClearedListeners.add(listener);
    return () => this.#aiClearedListeners.delete(listener);
  }

  publishPluginThumbnailExtensions(libraryId: string, extensions: readonly string[]): void {
    this.#child?.postMessage({
      type: 'plugin-thumbnail-extensions.set',
      libraryId,
      extensions,
    });
  }

  publishShowMissingLinkedFiles(show: boolean): void {
    this.#child?.postMessage({
      type: 'linked-missing-visibility.set',
      show,
    });
  }

  publishNetworkProxyConfig(config: NetworkProxyRuntimeConfig): void {
    this.#child?.postMessage({
      type: 'network.proxy.configure',
      config,
    });
  }

  onNetworkResolveProxyRequest(
    listener: (url: string) => Promise<string>,
  ): () => void {
    this.#networkResolveProxyListener = listener;
    return () => {
      if (this.#networkResolveProxyListener === listener) {
        this.#networkResolveProxyListener = undefined;
      }
    };
  }

  onOnlineMediaResolveRequest(
    listener: (request: OnlineMediaResolveRequest) => Promise<OnlineMediaResolveResponse['result']>,
  ): () => void {
    this.#onlineMediaResolveListener = listener;
    return () => {
      if (this.#onlineMediaResolveListener === listener) {
        this.#onlineMediaResolveListener = undefined;
      }
    };
  }

  onOnlineMediaThumbnailRequest(
    listener: (request: OnlineMediaThumbnailRequest) => Promise<OnlineMediaThumbnailResponse['result']>,
  ): () => void {
    this.#onlineMediaThumbnailListener = listener;
    return () => {
      if (this.#onlineMediaThumbnailListener === listener) {
        this.#onlineMediaThumbnailListener = undefined;
      }
    };
  }

  onOnlineMediaDownloadVideoRequest(
    listener: (request: OnlineMediaDownloadVideoRequest) => Promise<OnlineMediaDownloadVideoResponse['result']>,
  ): () => void {
    this.#onlineMediaDownloadVideoListener = listener;
    return () => {
      if (this.#onlineMediaDownloadVideoListener === listener) {
        this.#onlineMediaDownloadVideoListener = undefined;
      }
    };
  }

  onPluginMediaProviderRequest(
    listener: (request: PluginMediaProviderRequest) => Promise<PluginMediaProviderResult>,
  ): () => void {
    this.#pluginMediaProviderListener = listener;
    return () => {
      if (this.#pluginMediaProviderListener === listener) {
        this.#pluginMediaProviderListener = undefined;
      }
    };
  }

  /** Slice E: worker asks Main to render one model thumbnail offscreen. */
  onModelThumbnailRenderRequest(
    listener: (
      request: ModelThumbnailRenderRequest,
      sourceAuthorizations: readonly ModelThumbnailSourceAuthorization[],
    ) => Promise<ModelThumbnailRenderResult>,
  ): () => void {
    this.#modelThumbnailRenderListener = listener;
    return () => {
      if (this.#modelThumbnailRenderListener === listener) {
        this.#modelThumbnailRenderListener = undefined;
      }
    };
  }

  /** Cancel a queued or active model render in Main's offscreen queue. */
  onModelThumbnailRenderCancel(listener: (requestId: string) => void): () => void {
    this.#modelThumbnailRenderCancelListener = listener;
    return () => {
      if (this.#modelThumbnailRenderCancelListener === listener) {
        this.#modelThumbnailRenderCancelListener = undefined;
      }
    };
  }

  /** Serpent-8ca259: worker asks Main to capture an HTML document thumbnail. */
  onDocumentThumbnailRenderRequest(
    listener: (request: DocumentThumbnailRenderRequest) => Promise<DocumentThumbnailRenderResponse["result"]>,
  ): () => void {
    this.#documentThumbnailRenderListener = listener;
    return () => {
      if (this.#documentThumbnailRenderListener === listener) {
        this.#documentThumbnailRenderListener = undefined;
      }
    };
  }

  /**
   * Handle a worker `model-thumbnail.render-request` (slice E): hand it to the
   * offscreen renderer listener and post the typed result back to the Worker.
   * Returns true when the message was a render request (consumed).
   */
  #dispatchModelThumbnailRenderRequest(message: unknown): boolean {
    let mainRenderRequest;
    try {
      mainRenderRequest = parseModelThumbnailMainRenderRequest(message);
    } catch (error) {
      if (
        typeof message !== 'object'
        || message === null
        || !('type' in message)
        || message.type !== 'model-thumbnail.render-request'
      ) {
        return false;
      }
      const requestId = 'requestId' in message && typeof message.requestId === 'string'
        ? message.requestId
        : undefined;
      this.logger.error('worker.model-thumbnail.invalid-request', error, {
        hasRequestId: requestId !== undefined,
        companionCount: 'companionMap' in message && Array.isArray(message.companionMap)
          ? message.companionMap.length
          : undefined,
        authorizationCount: 'sourceAuthorizations' in message && Array.isArray(message.sourceAuthorizations)
          ? message.sourceAuthorizations.length
          : undefined,
      });
      const child = this.#child;
      if (child && requestId) {
        child.postMessage({
          type: 'model-thumbnail.render-response',
          requestId,
          result: {
            status: 'failed',
            errorCode: 'MODEL_LOAD_FAILED',
            reason: 'The model thumbnail request was invalid.',
          },
        });
      }
      return true;
    }
    const { sourceAuthorizations, ...renderRequest } = mainRenderRequest;
    const child = this.#child;
    if (!child) {
      this.logger.error(
        'worker.model-thumbnail.render-request',
        new Error('Received a model render request without a live worker.'),
      );
      return true;
    }
    void (this.#modelThumbnailRenderListener
      ? this.#modelThumbnailRenderListener(renderRequest, sourceAuthorizations)
      : Promise.resolve({
          status: 'failed' as const,
          errorCode: 'MODEL_WINDOW_FAILED',
          reason: 'offscreen thumbnail renderer unavailable',
        }))
      .catch(() => ({
        status: 'failed' as const,
        errorCode: 'MODEL_WINDOW_FAILED',
        reason: 'offscreen thumbnail renderer failed',
      }))
      .then((result) => {
        child.postMessage({
          type: 'model-thumbnail.render-response',
          requestId: renderRequest.requestId,
          result,
        });
      });
    return true;
  }

  #dispatchModelThumbnailRenderCancel(message: unknown): boolean {
    if (typeof message !== 'object' || message === null || !('type' in message)) return false;
    if (message.type !== 'model-thumbnail.render-cancel') return false;
    try {
      const { requestId } = parseModelThumbnailRenderCancel(message);
      this.#modelThumbnailRenderCancelListener?.(requestId);
    } catch {
      this.logger.error(
        'worker.model-thumbnail.invalid-cancel',
        new Error('Malformed model thumbnail cancellation request.'),
      );
    }
    return true;
  }

  /**
   * Handle a worker `document-thumbnail.render-request` (Serpent-8ca259):
   * hand it to the offscreen document renderer listener and post the typed
   * result back to the Worker. Returns true when consumed.
   */
  #dispatchDocumentThumbnailRenderRequest(message: unknown): boolean {
    let renderRequest;
    try {
      renderRequest = parseDocumentThumbnailRenderRequest(message);
    } catch {
      if (
        typeof message !== 'object'
        || message === null
        || !('type' in message)
        || message.type !== 'document-thumbnail.render-request'
      ) {
        return false;
      }
      const requestId = 'requestId' in message && typeof message.requestId === 'string'
        ? message.requestId
        : undefined;
      this.logger.error('worker.document-thumbnail.invalid-request', new Error('Malformed document thumbnail render request.'), {
        hasRequestId: requestId !== undefined,
      });
      const child = this.#child;
      if (child && requestId) {
        child.postMessage({
          type: 'document-thumbnail.render-response',
          requestId,
          result: {
            status: 'failed',
            errorCode: 'DOCUMENT_FRAME_INVALID',
            reason: 'The document thumbnail request was invalid.',
          },
        });
      }
      return true;
    }
    const child = this.#child;
    if (!child) {
      this.logger.error(
        'worker.document-thumbnail.render-request',
        new Error('Received a document render request without a live worker.'),
      );
      return true;
    }
    void (this.#documentThumbnailRenderListener
      ? this.#documentThumbnailRenderListener(renderRequest)
      : Promise.resolve({
          status: 'failed' as const,
          errorCode: 'DOCUMENT_WINDOW_FAILED' as const,
          reason: 'document thumbnail renderer unavailable',
        }))
      .catch(() => ({
        status: 'failed' as const,
        errorCode: 'DOCUMENT_WINDOW_FAILED' as const,
        reason: 'document thumbnail renderer failed',
      }))
      .then((result) => {
        child.postMessage({
          type: 'document-thumbnail.render-response',
          requestId: renderRequest.requestId,
          result,
        });
      });
    return true;
  }

  async shutdown(): Promise<void> {
    this.#stopping = true;
    const child = this.#child;
    if (!child) return;

    this.#shuttingDown = true;
    if (this.#ready) {
      await Promise.race([
        new Promise<void>((resolve) => {
          this.#shutdownAck = resolve;
          child.postMessage({ type: 'worker.shutdown' });
        }),
        new Promise<void>((resolve) => setTimeout(resolve, SHUTDOWN_TIMEOUT_MS)),
      ]);
    }

    this.#shutdownAck = undefined;
    this.#ready = false;
    this.#rejectAll(new Error('Library Worker is shutting down.'));
    child.kill();
    this.#child = undefined;
  }

  readonly #onMessage = (message: unknown) => {
    // Slice E render requests must be handled before the generic event
    // parsers: the request is answered with a typed response, not forwarded.
    if (this.#dispatchModelThumbnailRenderCancel(message)) return;
    if (this.#dispatchModelThumbnailRenderRequest(message)) return;
    // Serpent-8ca259: HTML document thumbnail capture, same request/response
    // pattern as model thumbnails.
    if (this.#dispatchDocumentThumbnailRenderRequest(message)) return;

    try {
      const resolveRequest = parseNetworkResolveProxyRequest(message);
      const child = this.#child;
      if (!child) return;
      void (this.#networkResolveProxyListener
        ? this.#networkResolveProxyListener(resolveRequest.url)
        : Promise.resolve('DIRECT'))
        .catch(() => 'DIRECT')
        .then((proxyString) => {
          child.postMessage({
            type: 'network.resolve-proxy.response',
            requestId: resolveRequest.requestId,
            proxyString,
          });
        });
      return;
    } catch {
      // Not a network resolve-proxy request; continue parsing.
    }

    try {
      const onlineResolve = parseOnlineMediaResolveRequest(message);
      const child = this.#child;
      if (!child) return;
      void (this.#onlineMediaResolveListener
        ? this.#onlineMediaResolveListener(onlineResolve)
        : Promise.resolve({ ok: false as const, errorCode: 'ONLINE_SERVICE_UNAVAILABLE' }))
        .catch((error: unknown) => ({
          ok: false as const,
          errorCode: 'ONLINE_RESOLVE_FAILED',
          reason: error instanceof Error ? error.message : 'Online resolve failed.',
        }))
        .then((result) => {
          child.postMessage({
            type: 'online-media.resolve.response',
            requestId: onlineResolve.requestId,
            result,
          });
        });
      return;
    } catch {
      // Not an online-media resolve request.
    }

    try {
      const onlineThumbnail = parseOnlineMediaThumbnailRequest(message);
      const child = this.#child;
      if (!child) return;
      void (this.#onlineMediaThumbnailListener
        ? this.#onlineMediaThumbnailListener(onlineThumbnail)
        : Promise.resolve({ status: 'fallback' as const }))
        .catch(() => ({ status: 'fallback' as const }))
        .then((result) => {
          child.postMessage({
            type: 'online-media.thumbnail.response',
            requestId: onlineThumbnail.requestId,
            result,
          });
        });
      return;
    } catch {
      // Not an online-media thumbnail request.
    }

    try {
      const onlineDownload = parseOnlineMediaDownloadVideoRequest(message);
      const child = this.#child;
      if (!child) return;
      void (this.#onlineMediaDownloadVideoListener
        ? this.#onlineMediaDownloadVideoListener(onlineDownload)
        : Promise.resolve({ ok: false as const, errorCode: 'ONLINE_SERVICE_UNAVAILABLE' }))
        .catch((error: unknown) => ({
          ok: false as const,
          errorCode: 'ONLINE_VIDEO_DOWNLOAD_FAILED',
          reason: error instanceof Error ? error.message : 'Online video download failed.',
        }))
        .then((result) => {
          child.postMessage({
            type: 'online-media.download-video.response',
            requestId: onlineDownload.requestId,
            result,
          });
        });
      return;
    } catch {
      // Not an online-media download request.
    }

    try {
      const providerRequest = parsePluginMediaProviderRequest(message);
      const child = this.#child;
      if (!child) return;
      void (this.#pluginMediaProviderListener
        ? this.#pluginMediaProviderListener(providerRequest)
        : Promise.resolve({
          status: 'native-fallback' as const,
          assetId: providerRequest.assetId,
          kind: providerRequest.kind,
          errorCode: 'PLUGIN_PROVIDER_UNAVAILABLE',
        }))
        .catch(() => ({
          status: 'native-fallback' as const,
          assetId: providerRequest.assetId,
          kind: providerRequest.kind,
          errorCode: 'PLUGIN_PROVIDER_FAILED',
        }))
        .then((result) => {
          child.postMessage({
            type: 'plugin-media-provider.response',
            requestId: providerRequest.requestId,
            result,
          });
        });
      return;
    } catch {
      // Not a plugin media provider request; continue with normal Worker events.
    }

    // Progress events take priority over asset-change events.
    try {
      const progress = parseProgressEvent(message);
      for (const listener of this.#progressListeners) listener(progress);
      return;
    } catch {
      // Not a progress event; try thumbnail next.
    }

    try {
      const thumbnail = parseThumbnailEvent(message);
      for (const listener of this.#thumbnailListeners) listener(thumbnail);
      return;
    } catch {
      // Not a thumbnail event; try video AI-input readiness next.
    }

    try {
      const aiInputReady = parseAiInputReadyEvent(message);
      for (const listener of this.#aiInputReadyListeners) listener(aiInputReady);
      return;
    } catch {
      // Not an AI-input event; try AI progress next.
    }

    try {
      const aiProgress = parseAiProgressEvent(message);
      for (const listener of this.#aiProgressListeners) listener(aiProgress);
      return;
    } catch {
      // Not an AI progress event.
    }

    try {
      const aiCompleted = parseAiAnalysisCompletedEvent(message);
      for (const listener of this.#aiCompletedListeners) listener(aiCompleted);
      return;
    } catch {
      // Not an AI completed event.
    }

    try {
      const aiCleared = parseAiContentClearedEvent(message);
      for (const listener of this.#aiClearedListeners) listener(aiCleared);
      return;
    } catch {
      // Not an AI cleared event.
    }

    try {
      const libraryChanged = parseLibraryChangedEvent(message);
      for (const listener of this.#libraryChangedListeners) listener(libraryChanged);
      return;
    } catch {
      // Not a library change event; continue parsing worker messages.
    }

    try {
      const event = parseAssetChangeEvent(message);
      for (const listener of this.#assetChangeListeners) listener(event);
      return;
    } catch {
      // A response or control message is not an asset event; validate it below.
    }

    try {
      const imported = parseAssetImportedEvent(message);
      for (const listener of this.#assetImportedListeners) listener(imported);
      return;
    } catch {
      // Not an asset.imported event; validate below.
    }

    try {
      const control = parseWorkerControlMessage(message);
      if (control.type === 'worker.shutdown.ack') {
        this.#shutdownAck?.();
        return;
      }
    } catch {
      // A response is not a control message; validate it below.
    }

    let response;
    try {
      response = parseWorkerResponse(message);
    } catch (error) {
      // Event-shaped payloads that fail their dedicated parsers (schema drift,
      // new source enums, etc.) must not take down the Library Worker. Only
      // kill the process when the message cannot be classified as an event.
      if (isWorkerEventShapedMessage(message)) {
        this.logger.error('worker.protocol.ignored-event', error, {
          type: typeof message === 'object' && message !== null && 'type' in message
            ? String((message as { type: unknown }).type)
            : undefined,
        });
        return;
      }
      this.#protocolFailure(new Error('Library Worker sent a malformed response.', { cause: error }));
      return;
    }

    // Lifecycle generations describe Worker state, not request bookkeeping.
    // Observe them even when Main already timed out and discarded the pending
    // promise, otherwise the next request could be sent without the fence.
    this.#requestBroker.observeResult(response.result);

    const pending = this.#pending.get(response.requestId);
    if (!pending) {
      if (this.#expiredRequestIds.delete(response.requestId)) {
        this.logger.info(
          'worker.response.late',
          'Ignored a valid response for a timed-out request.',
          { requestId: response.requestId },
        );
        return;
      }
      this.#protocolFailure(new Error('Library Worker response has no matching request.'));
      return;
    }

    clearTimeout(pending.timer);
    this.#pending.delete(response.requestId);
    this.#observeLibraryResult(response.result);
    if (WORKER_CMD_LOG && pending.sentAt !== undefined) {
      const roundTrip = correlateBrokerRoundTrip({
        requestId: response.requestId,
        sentAtEpochMs: pending.sentAtEpochMs,
        completedAtEpochMs: Date.now(),
      });
      this.logger.info(
        'worker.cmd.roundtrip',
        'Library Worker command roundtrip completed.',
        {
          requestId: roundTrip.requestId,
          commandType: pending.commandType,
          lane: pending.lane,
          sentAtEpochMs: roundTrip.sentAtEpochMs,
          completedAtEpochMs: roundTrip.completedAtEpochMs,
          roundTripMs: roundTrip.roundTripMs,
          totalMs: Math.max(0, Date.now() - pending.sentAt),
        },
      );
    }
    pending.resolve(response.result);
  };

  #observeLibraryResult(result: WorkerResult): void {
    if (!result.ok) return;
    if (result.type === 'library.list') {
      this.#knownLibraries = new Map(result.libraries.map((library) => [library.libraryId, library]));
    } else if (result.type === 'library.opened' || result.type === 'library.renamed') {
      this.#knownLibraries.set(result.library.libraryId, result.library);
    } else if (result.type === 'library.imported') {
      this.#knownLibraries.set(result.libraryId, {
        libraryId: result.libraryId,
        libraryPath: result.libraryPath,
        displayName: result.displayName,
      });
    } else if (result.type === 'library.closed' || result.type === 'library.deleted') {
      this.#knownLibraries.delete(result.libraryId);
    }
  }

  async #recover(): Promise<void> {
    const expectedLibraries = [...this.#knownLibraries.values()];
    for (let attempt = 0; attempt < 3 && !this.#stopping && this.#recentUnexpectedExits.length < 3; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, [500, 1_000, 2_000][attempt]));
      if (this.#stopping || this.#recentUnexpectedExits.length >= 3) break;
      try {
        await this.start();
        const restored: InternalLibrarySummary[] = [];
        const failedLibraryIds: string[] = [];
        for (const library of expectedLibraries) {
          const result = await this.#requestReady({
            type: 'library.open',
            selectedLibraryPath: library.libraryPath,
          });
          if (result.ok && result.type === 'library.opened' && result.library.libraryId === library.libraryId) {
            restored.push(result.library);
          } else {
            failedLibraryIds.push(library.libraryId);
            this.#knownLibraries.delete(library.libraryId);
            if (result.ok && result.type === 'library.opened') {
              await this.#requestReady({ type: 'library.close', libraryId: result.library.libraryId });
            }
          }
        }
        this.#publishRecovery({ state: 'recovered', libraries: restored, failedLibraryIds });
        return;
      } catch (error) {
        this.logger.error('worker.recovery.attempt', error, { attempt: attempt + 1 });
        this.#child?.kill();
        this.#ready = false;
        this.#child = undefined;
      }
    }
    if (this.#stopping) return;
    this.#publishRecovery({ state: 'failed' });
    throw new WorkerUnavailableError();
  }

  #onExit(child: UtilityProcess, code: number): void {
    if (this.#child !== child) return;
    const expected = this.#shuttingDown;
    if (expected) {
      this.logger.info('worker.exit', 'Library Worker exited during shutdown.', { code });
    } else {
      this.logger.error('worker.exit', new Error(`Library Worker exited unexpectedly (${code}).`), {
        code,
      });
    }
    this.#ready = false;
    this.#child = undefined;
    this.#shuttingDown = false;
    this.#requestBroker.reset();
    this.#rejectAll(new WorkerUnavailableError());
    if (expected || this.#stopping || !this.#hasStarted) return;
    const now = Date.now();
    this.#recentUnexpectedExits = this.#recentUnexpectedExits.filter((time) => now - time < 60_000);
    this.#recentUnexpectedExits.push(now);
    if (!this.#recoveryPromise) this.#beginRecovery(code);
  }

  #beginRecovery(exitCode: number): void {
    if (this.#stopping) return;
    if (this.#recentUnexpectedExits.length >= 3) {
      this.#publishRecovery({ state: 'failed' });
      return;
    }
    this.#publishRecovery({ state: 'recovering', exitCode });
    let succeeded = false;
    this.#recoveryPromise = this.#recover().then(() => {
      succeeded = true;
    }).finally(() => {
      this.#recoveryPromise = undefined;
      // A newly restored child can exit after the recovered notification but
      // before the admission gate is released. Continue the crash sequence.
      if (succeeded && !this.#child) this.#beginRecovery(exitCode);
    });
    // The recovery promise is also an admission gate; consume its rejection
    // here when no request happens to be waiting for it.
    void this.#recoveryPromise.catch(() => undefined);
  }

  #protocolFailure(error: Error): void {
    this.logger.error('worker.protocol', error);
    this.#ready = false;
    this.#rejectAll(error);
    this.#child?.kill();
  }

  #rejectAll(error: Error): void {
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.#pending.clear();
  }
}
