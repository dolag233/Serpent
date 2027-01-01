import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { resolveFfmpegPath, resolveFfprobePath, resolveOiiotoolPath } from '../../binary-resolver';
import { workerMediaDecodeConcurrency, workerMediaInteractiveDecodeConcurrency } from '../../media-concurrency';
import { estimateMediaNativeMemoryBytes, mediaNativeMemoryBudget, type MediaNativeMemoryEstimate } from '../../media-memory-budget';
import { copyNameForIndex, normalizeRelativeAssetPath } from '../../library-rules';
import { rm as rmAsync } from 'node:fs/promises';
import { DATABASE_BACKUP_DIRECTORY, type ExistingDestination, LibraryServiceError, type MediaAutoRepairComponent, type MediaDecodeLane, type SourceSnapshot, type SpawnResult, type TransferCancelState } from './domain-models-and-errors';
import path from 'node:path';
import { type BigIntStats, closeSync, constants, copyFileSync, type Dirent, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, type Stats, statSync, utimesSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { DEFAULT_LIBRARY_AI_SETTINGS, type LibraryAiSettings, normalizeLibraryAiSettings } from '../../../shared/ai-library-settings';
import type { PublicErrorReason } from '../../../shared/protocol/errors';

export function sameDestinationSnapshot(
  expected: ExistingDestination | undefined,
  current: ExistingDestination | undefined,
): boolean {
  if (expected === undefined || current === undefined) return expected === current;
  if (
    expected.actualRelativePath !== current.actualRelativePath ||
    expected.size !== current.size
  ) {
    return false;
  }
  const expectedVersion = expected.fileVersion;
  const currentVersion = current.fileVersion;
  if (expectedVersion === undefined || currentVersion === undefined) {
    return expectedVersion === currentVersion;
  }
  return expectedVersion.ctimeMs === currentVersion.ctimeMs
    && expectedVersion.dev === currentVersion.dev
    && expectedVersion.ino === currentVersion.ino
    && expectedVersion.mtimeMs === currentVersion.mtimeMs;
}

export const MEDIA_COMPONENT_PROBE_TIMEOUT_MS = 2_500;

export const MEDIA_COMPONENT_PROBE_RETRY_MS = 30_000;

/**
 * Check the external media environment without starting a persistent media
 * job. This is intentionally a small capability probe: the actual generator
 * remains the source of truth for codec/filter compatibility.
 */
export function defaultMediaComponentProbe(component: MediaAutoRepairComponent): boolean {
  const canRun = (command: string, args: string[]): boolean => {
    try {
      execFileSync(command, args, {
        stdio: 'ignore',
        timeout: MEDIA_COMPONENT_PROBE_TIMEOUT_MS,
        windowsHide: true,
      });
      return true;
    } catch {
      return false;
    }
  };

  if (component === 'ffmpeg') {
    return canRun(resolveFfmpegPath(), ['-version'])
      && canRun(resolveFfprobePath(), ['-version']);
  }
  return canRun(resolveOiiotoolPath(), ['--help']);
}

export const SPAWN_STDOUT_LIMIT_BYTES = 8 * 1024 * 1024;

export const SPAWN_STDERR_LIMIT_BYTES = 512 * 1024;

export class TailBuffer {
  private chunks: Buffer[] = [];
  private length = 0;

  constructor(private readonly limitBytes: number) {}

  append(chunk: Buffer): void {
    if (chunk.length >= this.limitBytes) {
      this.chunks = [chunk.subarray(chunk.length - this.limitBytes)];
      this.length = this.limitBytes;
      return;
    }

    this.chunks.push(chunk);
    this.length += chunk.length;
    while (this.length > this.limitBytes) {
      const first = this.chunks[0]!;
      const excess = this.length - this.limitBytes;
      if (first.length <= excess) {
        this.chunks.shift();
        this.length -= first.length;
      } else {
        this.chunks[0] = first.subarray(excess);
        this.length -= excess;
      }
    }
  }

  toBuffer(): Buffer {
    return Buffer.concat(this.chunks, this.length);
  }
}

export const activeMediaProcesses = new Set<ChildProcess>();

export function killMediaProcess(processHandle: ChildProcess, signal: 'SIGTERM' | 'SIGKILL' = 'SIGTERM'): void {
  if (processHandle.exitCode !== null) return;
  try {
    processHandle.kill(signal);
  } catch {
    // The process may have exited between the exitCode check and kill().
  }
}

/**
 * Terminate every real media child owned by this Worker. The Worker can be
 * asked to shut down while a queue promise is between awaits, so aborting the
 * job controller alone is not enough to prevent an ffmpeg orphan.
 */
export async function shutdownActiveMediaProcesses(timeoutMs = 1_000): Promise<void> {
  const processes = [...activeMediaProcesses];
  if (processes.length === 0) return;

  const closed = processes.map((processHandle) => new Promise<void>((resolve) => {
    if (processHandle.exitCode !== null) {
      resolve();
      return;
    }
    processHandle.once('close', () => resolve());
  }));
  for (const processHandle of processes) killMediaProcess(processHandle);
  await Promise.race([
    Promise.all(closed),
    new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
  ]);
  for (const processHandle of [...activeMediaProcesses]) {
    killMediaProcess(processHandle, 'SIGKILL');
  }
}

/**
 * Keep Worker shutdown ordering testable: terminate external media children,
 * let the service abort/close its active jobs, then catch children that raced
 * the first pass.
 */
export async function shutdownWorkerResources(
  closeAllAsync: (timeoutMs: number) => Promise<void>,
  shutdownMediaProcesses: (timeoutMs: number) => Promise<void> = shutdownActiveMediaProcesses,
  timeoutMs = 500,
): Promise<void> {
  await shutdownMediaProcesses(timeoutMs);
  await closeAllAsync(timeoutMs);
  await shutdownMediaProcesses(timeoutMs);
}

// If the UtilityProcess is terminated without receiving the normal shutdown
// control message, Node still gives us a synchronous exit hook. This closes
// the last gap that previously left ffmpeg.exe alive after Serpent stopped.
process.once('exit', () => {
  for (const processHandle of activeMediaProcesses) killMediaProcess(processHandle);
});

/** Real subprocess spawn (child_process.spawn with defaults). */
export function defaultSpawnFn(
  command: string,
  args: string[],
  options?: { timeoutMs?: number; signal?: AbortSignal },
): Promise<SpawnResult> {
  return new Promise((resolve, reject) => {
    if (options?.signal?.aborted) {
      reject(new DOMException('Media job was cancelled before the subprocess started.', 'AbortError'));
      return;
    }
    // Local media work has no honest wall-clock deadline: decode time depends
    // on the source and the user's filesystem. Only callers with an explicit
    // lifecycle/security reason may opt into a deadline.
    const timeoutMs = options?.timeoutMs;
    let timedOut = false;
    let aborted = false;
    let settled = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;

    const proc: ChildProcess = spawn(command, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    activeMediaProcesses.add(proc);

    const timer = timeoutMs === undefined
      ? undefined
      : setTimeout(() => {
        timedOut = true;
        killMediaProcess(proc);
        // Escalate to SIGKILL after 5s if still running.
        killTimer = setTimeout(() => killMediaProcess(proc, 'SIGKILL'), 5_000);
        killTimer.unref();
      }, timeoutMs);
    timer?.unref();

    const abort = (): void => {
      if (settled || aborted) return;
      aborted = true;
      killMediaProcess(proc);
      killTimer = setTimeout(() => killMediaProcess(proc, 'SIGKILL'), 5_000);
      killTimer.unref();
    };
    options?.signal?.addEventListener('abort', abort, { once: true });

    const stdoutTail = new TailBuffer(SPAWN_STDOUT_LIMIT_BYTES);
    const stderrTail = new TailBuffer(SPAWN_STDERR_LIMIT_BYTES);

    proc.stdout?.on('data', (chunk: Buffer) => stdoutTail.append(chunk));
    proc.stderr?.on('data', (chunk: Buffer) => stderrTail.append(chunk));

    proc.on('error', (err) => {
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      options?.signal?.removeEventListener('abort', abort);
      activeMediaProcesses.delete(proc);
      settled = true;
      reject(err);
    });

    proc.on('close', (code) => {
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      options?.signal?.removeEventListener('abort', abort);
      activeMediaProcesses.delete(proc);
      settled = true;
      if (aborted) {
        reject(new DOMException('Media job cancelled; subprocess terminated.', 'AbortError'));
        return;
      }
      resolve({
        stdout: stdoutTail.toBuffer(),
        stderr: stderrTail.toBuffer().toString('utf-8'),
        exitCode: code ?? (timedOut ? -1 : (proc.signalCode ? -1 : 0)),
      });
    });
  });
}

export class AsyncSemaphore {
  private active = 0;
  private readonly waiting: Array<{
    resolve: (release: () => void) => void;
    reject: (error: unknown) => void;
    signal?: AbortSignal;
    abort?: () => void;
  }> = [];

  constructor(private readonly limit: number) {}

  hasIdleCapacity(): boolean {
    return this.active < this.limit;
  }

  async run<T>(signal: AbortSignal | undefined, task: () => Promise<T>): Promise<T> {
    const release = await this.acquire(signal);
    try {
      if (signal?.aborted) throw new DOMException('Media job cancelled.', 'AbortError');
      return await task();
    } finally {
      release();
    }
  }

  private acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) {
      return Promise.reject(new DOMException('Media job cancelled.', 'AbortError'));
    }
    if (this.active < this.limit) {
      this.active += 1;
      return Promise.resolve(this.releaseFactory());
    }
    return new Promise((resolve, reject) => {
      const waiter: {
        resolve: (release: () => void) => void;
        reject: (error: unknown) => void;
        signal?: AbortSignal;
        abort?: () => void;
      } = { resolve, reject, signal };
      if (signal) {
        waiter.abort = () => {
          const index = this.waiting.indexOf(waiter);
          if (index >= 0) this.waiting.splice(index, 1);
          reject(new DOMException('Media job cancelled while waiting for a decoder.', 'AbortError'));
        };
        signal.addEventListener('abort', waiter.abort, { once: true });
      }
      this.waiting.push(waiter);
    });
  }

  private releaseFactory(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      while (this.waiting.length > 0) {
        const waiter = this.waiting.shift()!;
        waiter.signal?.removeEventListener('abort', waiter.abort!);
        if (waiter.signal?.aborted) {
          waiter.reject(new DOMException('Media job cancelled while waiting for a decoder.', 'AbortError'));
          continue;
        }
        waiter.resolve(this.releaseFactory());
        return;
      }
      this.active -= 1;
    };
  }
}

// A Library Worker may own several open libraries. These module-level gates
// therefore cap decoder pressure across all LibraryService instances and all
// libraries in the process, not merely within one queue drain.
// Image decode gets a small hard-capped pool; physical CPU topology may only
// reduce it on single-core machines, never expand native memory pressure.
// FFmpeg concurrency adapts to current system memory; OIIO remains single-flight
// because its frame buffers are large.
export const MEDIA_DECODE_CONCURRENCY = workerMediaDecodeConcurrency();

export const MEDIA_INTERACTIVE_DECODE_CONCURRENCY = workerMediaInteractiveDecodeConcurrency();

// Background image work remains limited to the original two slots. Two extra
// process-wide Sharp slots are available only to the interactive image lane;
// the native gate keeps background + interactive work at most the interactive
// cap even when more than one library is open.
export const sharpNativeDecoderSemaphore = new AsyncSemaphore(MEDIA_INTERACTIVE_DECODE_CONCURRENCY);

export const sharpDecoderSemaphore = new AsyncSemaphore(MEDIA_DECODE_CONCURRENCY);

export const interactiveSharpDecoderSemaphore = new AsyncSemaphore(MEDIA_INTERACTIVE_DECODE_CONCURRENCY);

// Header reads do not allocate decoded pixels. Bound their filesystem pressure
// independently of Sharp, shared by visible geometry and primary admission.
export const IMAGE_HEADER_PROBE_CONCURRENCY = 2;

export const IMAGE_HEADER_LIBRARY_LIMIT = 3;

export const imageHeaderProbeSemaphore = new AsyncSemaphore(4);

/** True when a visible/viewer Sharp job can start without aborting a running background decode. */
export function hasIdleForegroundImageSlot(): boolean {
  return interactiveSharpDecoderSemaphore.hasIdleCapacity()
    && sharpNativeDecoderSemaphore.hasIdleCapacity();
}

export function runSharpDecoder<T>(
  signal: AbortSignal | undefined,
  lane: MediaDecodeLane | undefined,
  task: () => Promise<T>,
  memory?: Omit<MediaNativeMemoryEstimate, 'decoder'>,
): Promise<T> {
  const laneSemaphore = lane === 'interactive'
    ? interactiveSharpDecoderSemaphore
    : sharpDecoderSemaphore;
  const memoryBytes = estimateMediaNativeMemoryBytes({ decoder: 'sharp', ...memory });
  return mediaNativeMemoryBudget.run(
    signal,
    memoryBytes,
    () => sharpNativeDecoderSemaphore.run(signal, () => laneSemaphore.run(signal, task)),
  );
}

export const MEDIA_QUEUE_LOG = process.env.SERPENT_MEDIA_QUEUE_LOG === '1';

// Serpent-e97c00：摘要命中/重算必须可观测，否则「面板关闭时不再全表扫描」无法作为
// 验收证据。与其它命令级诊断共用同一个开关（benchmark 已默认打开）。
export const JOB_SUMMARY_LOG = process.env.SERPENT_WORKER_CMD_LOG === '1';

// 诊断用开关：置 0 即回到「每次读取都重算」的旧行为，用于同树 A/B 归因（生产不设即启用缓存）。
export const JOB_SUMMARY_CACHE_ENABLED = process.env.SERPENT_JOB_SUMMARY_CACHE !== '0';

export function logMediaJobSummaryEvent(context: Record<string, unknown>): void {
  if (!JOB_SUMMARY_LOG) return;
  console.error(JSON.stringify({
    timestamp: new Date().toISOString(),
    scope: 'media.job-summary',
    ...context,
  }));
}

export function logMediaQueueEvent(
  stage: string,
  context: Record<string, unknown>,
): void {
  if (!MEDIA_QUEUE_LOG) return;
  try {
    console.error(JSON.stringify({
      timestamp: new Date().toISOString(),
      scope: 'worker.media-queue',
      // AppLogger keeps the structured `context` object when forwarding Worker
      // stderr and intentionally drops sibling fields. Keep the phase inside
      // that object so queue diagnostics retain their correlation point.
      context: { mediaStage: stage, ...context },
    }));
  } catch {
    // Diagnostic logging must never affect media queue correctness.
  }
}

/**
 * A media wave may claim many jobs while native decoders are completing. Keep
 * the SQLite owner responsive between claims so interactive browse/page
 * messages can enter the Worker instead of waiting behind a microtask chain.
 * The first claim remains immediate; subsequent claims pay one event-loop
 * checkpoint, which is negligible beside real decoding and bounded DB work.
 */
export function yieldBetweenMediaClaims(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

export function throwIfMediaExecutionAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new Error('Media operation aborted.');
  }
}

export async function waitForSharedMediaOperation<T>(
  entry: {
    controller: AbortController;
    promise: Promise<T>;
    waiters: number;
  },
  signal: AbortSignal | undefined,
): Promise<T> {
  entry.waiters += 1;
  try {
    if (!signal) return await entry.promise;
    if (signal.aborted) {
      throw signal.reason instanceof Error ? signal.reason : new Error('Media operation aborted.');
    }
    return await new Promise<T>((resolve, reject) => {
      const onAbort = (): void => {
        cleanup();
        reject(signal.reason instanceof Error ? signal.reason : new Error('Media operation aborted.'));
      };
      const cleanup = (): void => signal.removeEventListener('abort', onAbort);
      signal.addEventListener('abort', onAbort, { once: true });
      entry.promise.then(
        (value) => {
          cleanup();
          resolve(value);
        },
        (error) => {
          cleanup();
          reject(error);
        },
      );
    });
  } finally {
    entry.waiters -= 1;
    if (entry.waiters === 0 && !entry.controller.signal.aborted) {
      entry.controller.abort(new Error('All media operation waiters cancelled.'));
    }
  }
}

export function isMissingPathError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error.code === 'ENOENT' || error.code === 'ENOTDIR')
  );
}

export function normalizeWatcherRelativePath(filename: string | Buffer | null): string | undefined {
  if (filename === null) return undefined;
  const value = Buffer.isBuffer(filename) ? filename.toString('utf8') : filename;
  if (value.length === 0 || value.includes('\0') || value.trim() !== value) return undefined;
  try {
    return normalizeRelativeAssetPath(value);
  } catch {
    // Recursive fs.watch filenames are advisory. Any ambiguous or unsafe
    // value must fall back to the linked-root reconciliation, never widen the
    // targeted path or skip a source that may have changed.
    return undefined;
  }
}

export function sourceIdentityKey(device: string | null | undefined, inode: string | null | undefined): string | undefined {
  if (
    !device
    || !inode
    || device === '0'
    || inode === '0'
    || device === 'undefined'
    || inode === 'undefined'
    || device === 'null'
    || inode === 'null'
  ) return undefined;
  return `${device}\u0000${inode}`;
}

export const DISK_DELETE_RETRY_LIMIT = 12;

export const DISK_DELETE_RETRY_DELAY_MS = 125;

export function isRetryableDiskDeleteError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return false;
  }
  return error.code === 'EBUSY' || error.code === 'EPERM' || error.code === 'EACCES';
}

/**
 * Windows keeps delete-pending files unavailable until the last decoder or
 * Chromium stream closes.  `fs.rm`'s built-in retry is only applied to
 * recursive removals, so asset-file deletes need an asynchronous retry loop
 * of their own.  Waiting asynchronously lets abort handlers and stream close
 * events actually run between attempts.
 */
export async function removePathWithRetry(
  targetPath: string,
  recursive: boolean,
): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rmAsync(targetPath, { force: true, recursive, maxRetries: 0 });
      return;
    } catch (error) {
      if (!isRetryableDiskDeleteError(error) || attempt >= DISK_DELETE_RETRY_LIMIT) {
        throw error;
      }
      await new Promise<void>((resolve) => {
        setTimeout(resolve, DISK_DELETE_RETRY_DELAY_MS * (attempt + 1));
      });
    }
  }
}

export const FS_NAME_COMPONENT_LIMIT = 255;

/**
 * NTFS caps each path component at 255 UTF-16 code units (JS string length);
 * POSIX filesystems cap it at 255 bytes. Past the limit every create/rename
 * fails — POSIX with ENAMETOOLONG, Windows with ENOENT
 * (ERROR_FILENAME_EXCED_RANGE), which would otherwise be misreported as
 * SOURCE_NOT_FOUND. Validate deterministically before placement so both
 * platforms surface the same PATH_LIMIT_EXCEEDED reason.
 */
export function assertNameWithinFsLimit(relativePath: string): void {
  for (const component of relativePath.split('/')) {
    if (
      component.length > FS_NAME_COMPONENT_LIMIT ||
      Buffer.byteLength(component, 'utf8') > FS_NAME_COMPONENT_LIMIT
    ) {
      throw new LibraryServiceError('IMPORT_APPLY_FAILED', { reason: 'PATH_LIMIT_EXCEEDED' });
    }
  }
}

/**
 * Existence probes in availability reconciliation must also accept EPERM as
 * "not there" on Windows: a tree in delete-pending state (removed while a
 * handle is still open) answers lstat/readdir with EPERM
 * (STATUS_DELETE_PENDING) until the last handle closes, whereas POSIX
 * reports ENOENT. Genuine permission/IO failures surface as EACCES/EIO and
 * must keep propagating instead of silently flipping availability, so the
 * tolerance is EPERM-only and win32-only.
 */
export function isUnreadablePathError(error: unknown): boolean {
  return (
    isMissingPathError(error) ||
    (process.platform === 'win32' &&
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === 'EPERM')
  );
}

export function hasErrorCode(error: unknown, code: string): boolean {
  let current = error;
  const visited = new Set<unknown>();
  while (typeof current === 'object' && current !== null && !visited.has(current)) {
    visited.add(current);
    if ('code' in current && current.code === code) return true;
    current = 'cause' in current ? current.cause : undefined;
  }
  return false;
}

export function copyNameCandidates(fileName: string, index: number): string[] {
  const extension = path.posix.extname(fileName);
  const baseName = extension.length === 0 ? fileName : fileName.slice(0, -extension.length);
  const graphemes = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(baseName)]
    .map((part) => part.segment);
  const suffix = ` (${index})`;
  const candidates = [copyNameForIndex(fileName, index)];
  for (let length = graphemes.length - 1; length >= 0; length -= 1) {
    candidates.push(`${graphemes.slice(0, length).join('')}${suffix}${extension}`);
  }
  return [...new Set(candidates)];
}

export function directoryExists(directoryPath: string): boolean {
  try {
    return statSync(directoryPath).isDirectory();
  } catch {
    return false;
  }
}

export function realDirectoryExists(directoryPath: string): boolean {
  try {
    const entry = lstatSync(directoryPath);
    return entry.isDirectory() && !entry.isSymbolicLink();
  } catch {
    return false;
  }
}

export function realFileExists(filePath: string): boolean {
  try {
    const entry = lstatSync(filePath);
    return entry.isFile() && !entry.isSymbolicLink();
  } catch {
    return false;
  }
}

export function copyFileExclusive(sourcePath: string, destinationPath: string): void {
  // Windows CopyFile does not clone; trying COPYFILE_FICLONE first just fails
  // and retries. APFS/XFS can clone, so keep the fallback there.
  const cloneFlag = process.platform === 'win32' || typeof constants.COPYFILE_FICLONE !== 'number'
    ? 0
    : constants.COPYFILE_FICLONE;
  if (cloneFlag === 0) {
    copyFileSync(sourcePath, destinationPath, constants.COPYFILE_EXCL);
    return;
  }
  try {
    copyFileSync(sourcePath, destinationPath, constants.COPYFILE_EXCL | cloneFlag);
  } catch {
    copyFileSync(sourcePath, destinationPath, constants.COPYFILE_EXCL);
  }
}

/**
 * Give the UtilityProcess message loop a chance to receive a cancellation
 * command. Transfer code uses this at file/entry boundaries, matching the
 * cancellation granularity promised by the protocol.
 *
 * Use a zero-delay timer, not setImmediate: setImmediate can keep running in
 * the same check phase and starve parentPort messages (the same reason
 * navigationCheckpoint uses setTimeout).
 *
 * On Windows the timer floor is about 15ms. Yielding once per file therefore
 * turns a 20,000-file transfer into more than ten minutes of waits. Yield
 * the timer only after a short slice of real work so Worker IPC still runs,
 * without paying that floor on every entry.
 */
export const transferYieldSliceMs = 50;

let nextTransferYieldAt = 0;

export function transferCheckpoint(): Promise<void> {
  const now = Date.now();
  // Inside a slice, still yield one macrotask with setImmediate (no timer
  // floor) so in-process cancel requests run between files.
  if (now < nextTransferYieldAt) return new Promise((resolve) => setImmediate(resolve));
  nextTransferYieldAt = now + transferYieldSliceMs;
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export function createProgressThrottle(minIntervalMs = 250): {
  shouldEmit(force?: boolean): boolean;
} {
  let lastAt = 0;
  return {
    shouldEmit(force = false) {
      const now = Date.now();
      if (!force && now - lastAt < minIntervalMs) return false;
      lastAt = now;
      return true;
    },
  };
}

/**
 * Unlike file-transfer checkpoints, navigation hydration must let the
 * UtilityProcess message-poll phase run before starting its next synchronous
 * SQLite slice. A zero-delay timer moves the continuation to the next event
 * loop turn; setImmediate can continue in the same check phase and starve a
 * browse/page message that arrived while the sidebar pass was yielding.
 */
export function navigationCheckpoint(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * Resolves once the stream's 'close' event fires. Destroying a stream only
 * schedules the file-descriptor release; on Windows the file stays locked
 * (and undeletable) until 'close', unlike POSIX where unlinking an open file
 * is allowed. Await this before deleting a stream's target on any platform.
 */
export function waitForStreamClose(stream: {
  readonly closed: boolean;
  once(event: string, listener: () => void): unknown;
}): Promise<void> {
  if (stream.closed) return Promise.resolve();
  return new Promise((resolve) => {
    stream.once('close', () => resolve());
    stream.once('error', () => resolve());
  });
}

export function readLibraryTreeChildren(directoryPath: string): Dirent[] {
  let children;
  try {
    children = readdirSync(directoryPath, { withFileTypes: true });
  } catch (error) {
    throw new LibraryServiceError('NOT_A_LIBRARY', { cause: error });
  }
  for (const child of children) {
    if (child.isSymbolicLink()) {
      throw new LibraryServiceError('NOT_A_LIBRARY', { reason: 'SYMBOLIC_LINK_NOT_ALLOWED' });
    }
  }
  return children;
}

export async function copyDirRecursiveCancellable(
  sourcePath: string,
  destPath: string,
  cancelState: TransferCancelState,
  onFileCopied?: (byteSize: number) => void,
): Promise<void> {
  mkdirSync(destPath, { recursive: true });
  const children = readLibraryTreeChildren(sourcePath);
  for (const child of children) {
    await transferCheckpoint();
    if (cancelState.cancelled) return;
    const childSource = path.join(sourcePath, child.name);
    const childDest = path.join(destPath, child.name);
    if (child.isDirectory()) {
      await copyDirRecursiveCancellable(childSource, childDest, cancelState, onFileCopied);
    } else if (child.isFile()) {
      copyFileSync(childSource, childDest);
      // Keep the source mtime across a library copy. The first open compares
      // this value with the revision recorded in library.db; preserving it
      // avoids treating every copied asset as externally edited while still
      // allowing a genuinely changed source file to be reconciled normally.
      const sourceStat = statSync(childSource);
      utimesSync(childDest, sourceStat.atime, sourceStat.mtime);
      onFileCopied?.(sourceStat.size);
    }
  }
}

export function measureCopyTree(sourcePath: string): { fileCount: number; totalBytes: number } {
  let fileCount = 0;
  let totalBytes = 0;
  const visit = (directoryPath: string): void => {
    for (const child of readLibraryTreeChildren(directoryPath)) {
      const childPath = path.join(directoryPath, child.name);
      if (child.isDirectory()) {
        visit(childPath);
      } else if (child.isFile()) {
        fileCount += 1;
        totalBytes += statSync(childPath).size;
      }
    }
  };
  visit(sourcePath);
  return { fileCount, totalBytes };
}

export function assertTreeContainsNoSymlinks(rootPath: string): void {
  const visit = (directoryPath: string): void => {
    let children;
    try {
      children = readdirSync(directoryPath, { withFileTypes: true });
    } catch (error) {
      throw new LibraryServiceError('NOT_A_LIBRARY', { cause: error });
    }
    for (const child of children) {
      const childPath = path.join(directoryPath, child.name);
      let entry;
      try {
        entry = lstatSync(childPath);
      } catch (error) {
        throw new LibraryServiceError('NOT_A_LIBRARY', { cause: error });
      }
      if (entry.isSymbolicLink()) {
        throw new LibraryServiceError('NOT_A_LIBRARY', {
          reason: 'SYMBOLIC_LINK_NOT_ALLOWED',
        });
      }
      if (entry.isDirectory()) visit(childPath);
    }
  };
  visit(rootPath);
}

export function sourceSnapshot(stat: BigIntStats): SourceSnapshot {
  return {
    ctimeNs: stat.ctimeNs,
    dev: stat.dev,
    ino: stat.ino,
    mtimeNs: stat.mtimeNs,
    size: stat.size,
  };
}

/**
 * A numeric filesystem device id is only meaningful on one host. Include the
 * host and root inode identity in the persisted hint so a same-path mount on
 * another computer, or a replaced root on the same volume, cannot silently
 * pass the NAS safety check. Numeric hints from older libraries remain
 * accepted as a backwards-compatible fallback.
 */
export function sourceHostDeviceHint(device: number | bigint | string): string {
  return `v2:${createHash('sha256')
    .update(`${hostname()}\u0000${String(device)}`, 'utf8')
    .digest('hex')}`;
}

export function sourceDeviceHint(
  device: number | bigint | string,
  inode: number | bigint | string = 'unknown',
  birthNs: bigint | null = null,
): string {
  // v3 binds directory birth time as well as device/inode. On ext4 and tmpfs,
  // rm+mkdir at the same path can reuse the inode number; birth time still
  // changes, while adding or removing children does not. v2 stays the legacy
  // inode hint for libraries linked before birth time was recorded.
  if (birthNs !== null && birthNs > 0n) {
    return `v3:${createHash('sha256')
      .update(
        `${hostname()}\u0000${String(device)}\u0000${String(inode)}\u0000${birthNs.toString()}`,
        'utf8',
      )
      .digest('hex')}`;
  }
  return `v2:${createHash('sha256')
    .update(`${hostname()}\u0000${String(device)}\u0000${String(inode)}`, 'utf8')
    .digest('hex')}`;
}

export function directoryBirthNs(stat: Stats | BigIntStats): bigint | null {
  // Nanosecond birth time exists only on the bigint stat. Number stats omit it,
  // and a zero birth time (procfs, some network mounts) is not an identity.
  if (!('birthtimeNs' in stat)) return null;
  const raw = stat.birthtimeNs;
  if (typeof raw === 'bigint') return raw > 0n ? raw : null;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return BigInt(Math.trunc(raw));
  }
  return null;
}

export function sameSourceSnapshot(left: SourceSnapshot, right: SourceSnapshot): boolean {
  return (
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.size === right.size &&
    left.mtimeNs === right.mtimeNs &&
    left.ctimeNs === right.ctimeNs
  );
}

export function sha256DescriptorSync(descriptor: number, onChunk?: () => void): string {
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  let position = 0;
  for (;;) {
    const bytesRead = readSync(descriptor, buffer, 0, buffer.length, position);
    if (bytesRead === 0) break;
    hash.update(buffer.subarray(0, bytesRead));
    position += bytesRead;
    onChunk?.();
  }
  return hash.digest('hex');
}

export function sha256FileAtPath(filePath: string, onChunk?: () => void): string {
  const flags = constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW);
  const descriptor = openSync(filePath, flags);
  try {
    return sha256DescriptorSync(descriptor, onChunk);
  } finally {
    closeSync(descriptor);
  }
}

/**
 * Import staging already reads every byte once for duplicate detection. Keep
 * the recovery fingerprint in that same pass instead of adding another full
 * read per asset to large-library imports.
 */
export function sha256AndContentFingerprintFileAtPath(filePath: string): {
  sha256: string;
  contentFingerprint: string;
} {
  const flags = constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW);
  const descriptor = openSync(filePath, flags);
  const sha256 = createHash('sha256');
  const contentFingerprint = createHash('sha1');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  let position = 0;
  try {
    for (;;) {
      const bytesRead = readSync(descriptor, buffer, 0, buffer.length, position);
      if (bytesRead === 0) break;
      const chunk = buffer.subarray(0, bytesRead);
      sha256.update(chunk);
      contentFingerprint.update(chunk);
      position += bytesRead;
    }
  } finally {
    closeSync(descriptor);
  }
  return {
    sha256: sha256.digest('hex'),
    contentFingerprint: contentFingerprint.digest('hex'),
  };
}

export function sourceChanged(cause?: unknown): LibraryServiceError {
  return new LibraryServiceError('INVALID_IMPORT_SOURCE', {
    cause,
    reason: 'SOURCE_CHANGED',
  });
}

export function unsupportedSourceEntry(reason: PublicErrorReason, cause?: unknown): LibraryServiceError {
  return new LibraryServiceError('INVALID_IMPORT_SOURCE', { cause, reason });
}

export function databasePath(libraryPath: string): string {
  return path.join(libraryPath, '.serpent', 'library.db');
}

export function libraryAiSettingsPath(libraryPath: string): string {
  return path.join(libraryPath, '.serpent', 'ai-settings.json');
}

export function readLibraryAiSettingsFromDisk(libraryPath: string): LibraryAiSettings {
  try {
    const raw = readFileSync(libraryAiSettingsPath(libraryPath), 'utf8');
    return normalizeLibraryAiSettings(JSON.parse(raw) as unknown);
  } catch {
    return { ...DEFAULT_LIBRARY_AI_SETTINGS };
  }
}

export function writeLibraryAiSettingsToDisk(
  libraryPath: string,
  settings: LibraryAiSettings,
): void {
  const target = libraryAiSettingsPath(libraryPath);
  mkdirSync(path.dirname(target), { recursive: true });
  const tempPath = path.join(
    path.dirname(target),
    `.ai-settings.${randomUUID()}.tmp`,
  );
  writeFileSync(tempPath, JSON.stringify(settings, null, 2), 'utf8');
  renameSync(tempPath, target);
}

export function databaseBackupPath(libraryPath: string, slot: 1 | 2): string {
  return path.join(
    libraryPath,
    '.serpent',
    DATABASE_BACKUP_DIRECTORY,
    `library.db.${slot}`,
  );
}

export function databaseBackupTemporaryPath(libraryPath: string): string {
  return path.join(
    libraryPath,
    '.serpent',
    DATABASE_BACKUP_DIRECTORY,
    `.library.db.${randomUUID()}.tmp`,
  );
}

export function gitignorePath(libraryPath: string): string {
  return path.join(libraryPath, '.serpentignore');
}

export function legacyGitignorePath(libraryPath: string): string {
  return path.join(libraryPath, '.gitignore');
}

export function existingIgnoreConfigPath(libraryPath: string): string | null {
  const currentPath = gitignorePath(libraryPath);
  if (realFileExists(currentPath)) return currentPath;
  const legacyPath = legacyGitignorePath(libraryPath);
  return realFileExists(legacyPath) ? legacyPath : null;
}

export function readGitignoreText(libraryPath: string): string {
  const currentPath = gitignorePath(libraryPath);
  try {
    return readFileSync(currentPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new LibraryServiceError('LIBRARY_NOT_WRITABLE', { cause: error });
    }
    try {
      return readFileSync(legacyGitignorePath(libraryPath), 'utf8');
    } catch (legacyError) {
      if ((legacyError as NodeJS.ErrnoException).code === 'ENOENT') return '';
      throw new LibraryServiceError('LIBRARY_NOT_WRITABLE', { cause: legacyError });
    }
  }
}
