import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type http from 'node:http';
import crypto from 'node:crypto';

import { performanceLaneForCommand } from '../../src/shared/performance-contract';
import { DEFAULT_AI_ANALYSIS_SETTINGS } from '../../src/shared/ai-analysis-settings';
import {
  InteractiveScheduler,
  SchedulerCancelledError,
} from '../../src/worker/interactive-scheduler';
import { executeAiWorkerCommand, type AiRuntime } from '../../src/worker/handlers/ai';
import { OpenAIVendorAdapter } from '../../src/worker/ai/openai-adapter';
import { AiJobAbortRegistry } from '../../src/worker/ai/job-abort-registry';
import { ProviderConcurrencyLimiter } from '../../src/worker/ai/provider-concurrency-limiter';
import { AiQueueScheduler } from '../../src/main/ai-queue-scheduler';
import { webdavSyncDomain } from '../../src/worker/library-service/domains/webdav-sync-service';
import { createProxiedFetch } from '../../src/shared/net/proxied-fetch';
import type { LibraryService } from '../../src/worker/library-service';

const tempDirs: string[] = [];
const servers: http.Server[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

afterAll(async () => {
  await Promise.all(
    servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('Issue #136 concurrency & cancellation regressions', () => {
  it('releases scheduler admission during syncSnapshot disk hashing and skips rows trashed/moved during scan', async () => {
    const dir = makeTempDir('serpent-136-sync-');
    const filePaths: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      const p = path.join(dir, `asset-${i}.bin`);
      writeFileSync(p, crypto.randomBytes(64 * 1024));
      filePaths.push(p);
    }

    const scheduler = new InteractiveScheduler();
    const events: string[] = [];
    const liveRows = new Map(
      filePaths.map((p, index) => [
        `asset-${index}`,
        {
          asset_id: `asset-${index}`,
          relative_file_path: path.basename(p),
          deleted_at: null as string | null,
        },
      ]),
    );
    const openLibrary = {
      summary: { libraryId: 'lib-1', displayName: 'TestLib' },
      connection: {
        prepare: () => ({
          all: (...ids: string[]) => ids.map((id) => liveRows.get(id)).filter(Boolean),
        }),
      },
    };
    const fakeHost = {
      requireOpenLibrary: () => openLibrary,
      listAssets: () =>
        filePaths.map((p, index) => ({
          assetId: `asset-${index}`,
          relativeFilePath: path.basename(p),
          availability: 'available',
          deletedAt: null,
          byteSize: 64 * 1024,
          modifiedAt: '2026-01-01T00:00:00.000Z',
        })),
      resolveAssetPath: (_libId: string, assetId: string) => {
        const idx = Number(assetId.replace('asset-', ''));
        return filePaths[idx]!;
      },
      readAssetSyncId: () => null,
      ensureAssetSyncId: (_lib: unknown, assetId: string) => `sync-${assetId}`,
      readSyncAssetMetadataMap: () => new Map(),
      libraryDisplayName: () => 'TestLib',
    };

    let releaseDiskPhase!: () => void;
    let enteredDiskPhase!: () => void;
    const diskEntered = new Promise<void>((resolve) => {
      enteredDiskPhase = resolve;
    });
    const diskGate = new Promise<void>((resolve) => {
      releaseDiskPhase = resolve;
    });

    const syncTask = scheduler.schedule(
      {
        requestId: 'sync-1',
        lane: performanceLaneForCommand({ type: 'sync.run' }),
        label: 'sync.run',
        libraryId: 'lib-1',
      },
      () =>
        webdavSyncDomain.syncSnapshot.call(
          fakeHost as never,
          'lib-1',
          undefined,
          <T>(work: () => Promise<T>) =>
            scheduler.runWithoutAdmission('sync-1', async () => {
              events.push('disk:enter');
              enteredDiskPhase();
              await diskGate;
              return work();
            }),
        ),
    );

    await diskEntered;
    await Promise.all([
      scheduler.schedule(
        {
          requestId: 'folder-1',
          lane: performanceLaneForCommand({ type: 'folder.list' }),
          label: 'folder.list',
          libraryId: 'lib-1',
        },
        () => {
          events.push('folder.list:ran');
        },
      ),
      scheduler.schedule(
        {
          requestId: 'cfg-1',
          lane: performanceLaneForCommand({ type: 'ai.configure' }),
          label: 'ai.configure',
        },
        () => {
          events.push('ai.configure:ran');
        },
      ),
      scheduler.schedule(
        {
          requestId: 'tag-1',
          lane: performanceLaneForCommand({ type: 'tag.assign' }),
          label: 'tag.assign',
          libraryId: 'lib-1',
        },
        () => {
          events.push('tag.assign:ran');
        },
      ),
    ]);

    // Simulate one asset trashed and one moved while Phase B was released.
    liveRows.get('asset-0')!.deleted_at = '2026-01-02T00:00:00.000Z';
    liveRows.get('asset-1')!.relative_file_path = 'moved/asset-1.bin';

    expect(performanceLaneForCommand({ type: 'ai.configure' })).toBe('interactive-control');
    expect(events).toContain('folder.list:ran');
    expect(events).toContain('ai.configure:ran');
    expect(events).toContain('tag.assign:ran');

    releaseDiskPhase();
    const snapshot = await syncTask;
    expect(snapshot.assets).toHaveLength(4);
    expect(snapshot.assets.map((a) => a.assetId)).not.toContain('asset-0');
    expect(snapshot.assets.map((a) => a.assetId)).not.toContain('asset-1');
  });

  it('starts AND completes ai.test-connection before a long maintenance reconciliation ends', async () => {
    const scheduler = new InteractiveScheduler();
    vi.spyOn(OpenAIVendorAdapter.prototype, 'probeConnection').mockImplementation(() => delay(30));
    const runtime: AiRuntime = {
      analysisControls: new Map(),
      publishAiProgress: vi.fn(),
      aiJobAbortRegistry: new AiJobAbortRegistry(),
      providerConcurrencyLimiter: new ProviderConcurrencyLimiter(2),
      aiProcessBatchAbortControllers: new Map(),
      parentPort: undefined,
      runWithoutAdmission: (reqId, work) => scheduler.runWithoutAdmission(reqId, work),
    };
    const libraryService = { reportDiagnostic: vi.fn() } as unknown as LibraryService;

    let maintenanceFinished = false;
    const maintenance = scheduler.schedule(
      {
        requestId: 'reconciliation:lib-1:1',
        lane: 'maintenance',
        label: 'reconciliation:lib-1:1',
        libraryId: 'lib-1',
      },
      async () => {
        await delay(400);
        maintenanceFinished = true;
      },
    );

    await delay(10);
    const queuedAt = performance.now();
    let probeStartMs = -1;
    const probe = scheduler.schedule(
      {
        requestId: 'ai-probe-1',
        lane: performanceLaneForCommand({ type: 'ai.test-connection' }),
        label: 'ai.test-connection',
      },
      () => {
        probeStartMs = Math.round(performance.now() - queuedAt);
        return executeAiWorkerCommand(
          libraryService,
          {
            requestId: 'ai-probe-1',
            command: {
              type: 'ai.test-connection',
              apiFormat: 'openai_chat',
              apiKey: 'fixture-key',
              model: 'fixture-model',
            },
          },
          runtime,
        );
      },
    );

    const probeResult = await probe;
    expect(probeResult).toMatchObject({ ok: true, type: 'ai.test-connection.result', success: true });
    expect(probeStartMs).toBeLessThan(80);
    expect(maintenanceFinished).toBe(false);
    await maintenance;
  });

  it('lets a fast concurrent AI lane commit without waiting for a slower sibling lane', async () => {
    const dir = makeTempDir('serpent-136-ai-');
    const png1x1 = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64',
    );
    const fastPath = path.join(dir, 'fast.png');
    const slowPath = path.join(dir, 'slow.png');
    writeFileSync(fastPath, png1x1);
    writeFileSync(slowPath, png1x1);

    const scheduler = new InteractiveScheduler();
    const marks = new Map<string, number>();
    const t0 = performance.now();
    const mark = (name: string) => marks.set(name, Math.round(performance.now() - t0));

    let claimIndex = 0;
    const states = new Map<string, string>([
      ['job-fast', 'queued'],
      ['job-slow', 'queued'],
    ]);

    vi.spyOn(OpenAIVendorAdapter.prototype, 'analyze').mockImplementation(async (req) => {
      if (req.filename === 'fast.png') {
        await delay(30);
        mark('fast:provider-done');
        return { description: 'fast', tags: ['a'], rating: 3, modelVersion: 'v1' };
      }
      await delay(350);
      mark('slow:provider-done');
      return { description: 'slow', tags: ['b'], rating: 4, modelVersion: 'v1' };
    });

    const libraryService = {
      isLibraryOpen: () => true,
      claimNextAiJob: () => {
        claimIndex += 1;
        if (claimIndex === 1) {
          states.set('job-fast', 'running');
          return { jobId: 'job-fast', assetId: 'asset-fast' };
        }
        if (claimIndex === 2) {
          states.set('job-slow', 'running');
          return { jobId: 'job-slow', assetId: 'asset-slow' };
        }
        return null;
      },
      getAiJobState: (_lib: string, jobId: string) => states.get(jobId) ?? null,
      resolveAssetFilePath: (_lib: string, assetId: string) => ({
        filePath: assetId === 'asset-fast' ? fastPath : slowPath,
        mime: 'image/png',
        isVideo: false,
      }),
      hasHumanDescription: () => false,
      getAssetManagedFolderId: () => undefined,
      listTagNamesForAiPrompt: () => [],
      getAssetDisplayName: (_lib: string, assetId: string) => assetId,
      writeAiAnalysisResult: () => ({
        tagsWritten: ['a'],
        fieldsWritten: ['description'],
        committed: true,
      }),
      completeAiJob: (_lib: string, jobId: string) => {
        states.set(jobId, 'succeeded');
        mark(`${jobId}:complete`);
      },
      reportDiagnostic: vi.fn(),
    } as unknown as LibraryService;

    const runtime: AiRuntime = {
      analysisControls: new Map(),
      publishAiProgress: vi.fn(),
      aiJobAbortRegistry: new AiJobAbortRegistry(),
      providerConcurrencyLimiter: new ProviderConcurrencyLimiter(2),
      aiProcessBatchAbortControllers: new Map(),
      parentPort: undefined,
      runWithoutAdmission: (reqId, work) => scheduler.runWithoutAdmission(reqId, work),
      runWithCommitAdmission: (commitRequestId, libraryId, work) =>
        scheduler.schedule(
          {
            requestId: commitRequestId,
            lane: 'background-secondary',
            label: 'ai.process-queue-step',
            libraryId,
          },
          work,
        ),
    };

    await scheduler.schedule(
      {
        requestId: 'ai-batch-1',
        lane: performanceLaneForCommand({ type: 'ai.process-queue' }),
        label: 'ai.process-queue',
        libraryId: 'lib-1',
      },
      () =>
        executeAiWorkerCommand(
          libraryService,
          {
            requestId: 'ai-batch-1',
            command: {
              type: 'ai.process-queue',
              libraryId: 'lib-1',
              apiFormat: 'openai_chat',
              apiKey: 'fixture-key',
              model: 'fixture-model',
              enabledFields: { description: true, tags: true, rating: true },
              analysisSettings: DEFAULT_AI_ANALYSIS_SETTINGS,
              languages: ['en'],
              concurrencyLimit: 2,
              requestTimeoutMs: 5_000,
              maxAttempts: 1,
              maxJobs: 2,
            },
          },
          runtime,
        ),
    );

    const fastCommit = marks.get('job-fast:complete')!;
    const slowDone = marks.get('slow:provider-done')!;
    expect(fastCommit).toBeLessThan(slowDone - 100);
  });

  it('converges cleanly when commit admission is cancelled by library close without leaving sibling lanes orphaned', async () => {
    const dir = makeTempDir('serpent-136-ai-cancel-');
    const png1x1 = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64',
    );
    const p1 = path.join(dir, 'one.png');
    const p2 = path.join(dir, 'two.png');
    writeFileSync(p1, png1x1);
    writeFileSync(p2, png1x1);

    let claimIndex = 0;
    let lane2Settled = false;
    const states = new Map<string, string>([
      ['job-1', 'queued'],
      ['job-2', 'queued'],
    ]);
    vi.spyOn(OpenAIVendorAdapter.prototype, 'analyze').mockImplementation(async (req) => {
      if (req.filename === 'one.png') {
        await delay(20);
        return { description: 'one', tags: ['a'], rating: 3, modelVersion: 'v1' };
      }
      await delay(120);
      lane2Settled = true;
      return { description: 'two', tags: ['b'], rating: 4, modelVersion: 'v1' };
    });

    let stepCalls = 0;
    const libraryService = {
      isLibraryOpen: () => true,
      claimNextAiJob: () => {
        claimIndex += 1;
        if (claimIndex === 1) {
          states.set('job-1', 'running');
          return { jobId: 'job-1', assetId: 'asset-1' };
        }
        if (claimIndex === 2) {
          states.set('job-2', 'running');
          return { jobId: 'job-2', assetId: 'asset-2' };
        }
        return null;
      },
      getAiJobState: (_lib: string, jobId: string) => states.get(jobId) ?? null,
      resolveAssetFilePath: (_lib: string, assetId: string) => ({
        filePath: assetId === 'asset-1' ? p1 : p2,
        mime: 'image/png',
        isVideo: false,
      }),
      hasHumanDescription: () => false,
      getAssetManagedFolderId: () => undefined,
      listTagNamesForAiPrompt: () => [],
      getAssetDisplayName: (_lib: string, assetId: string) => assetId,
      writeAiAnalysisResult: () => ({ tagsWritten: ['a'], fieldsWritten: ['description'], committed: true }),
      completeAiJob: vi.fn(),
      reportDiagnostic: vi.fn(),
    } as unknown as LibraryService;

    const runtime: AiRuntime = {
      analysisControls: new Map(),
      publishAiProgress: vi.fn(),
      aiJobAbortRegistry: new AiJobAbortRegistry(),
      providerConcurrencyLimiter: new ProviderConcurrencyLimiter(2),
      aiProcessBatchAbortControllers: new Map(),
      parentPort: undefined,
      runWithoutAdmission: (_reqId, work) => Promise.resolve().then(work),
      runWithCommitAdmission: async (commitRequestId, _lib, work) => {
        stepCalls += 1;
        // Simulate SchedulerCancelledError when job-1 tries to commit.
        if (stepCalls >= 7) {
          throw new SchedulerCancelledError(commitRequestId);
        }
        return work();
      },
    };

    const result = await executeAiWorkerCommand(
      libraryService,
      {
        requestId: 'ai-batch-cancel',
        command: {
          type: 'ai.process-queue',
          libraryId: 'lib-1',
          apiFormat: 'openai_chat',
          apiKey: 'fixture-key',
          model: 'fixture-model',
          enabledFields: { description: true, tags: true, rating: true },
          analysisSettings: DEFAULT_AI_ANALYSIS_SETTINGS,
          languages: ['en'],
          concurrencyLimit: 2,
          requestTimeoutMs: 5_000,
          maxAttempts: 1,
          maxJobs: 2,
        },
      },
      runtime,
    );

    expect(result).toMatchObject({ ok: true, type: 'ai.jobs.processed' });
    expect(lane2Settled).toBe(true);
  });

  it('stops follow-up batches on cancelLibrary and still runs a new trigger arriving before the cancelled batch returns', async () => {
    vi.useFakeTimers();
    let releaseFirst!: (value: { processed: number; requeued: number }) => void;
    const processBatch = vi
      .fn()
      .mockReturnValueOnce(
        new Promise<{ processed: number; requeued: number }>((resolve) => {
          releaseFirst = resolve;
        }),
      )
      .mockResolvedValueOnce({ processed: 1, requeued: 0 });
    const scheduler = new AiQueueScheduler(processBatch, {
      batchSize: 5,
      baseRetryDelayMs: 100,
      maxRetryDelayMs: 500,
    });

    // Case 1: cancel without re-triggering stops retry/follow-up work.
    const running = scheduler.trigger('lib-1');
    scheduler.cancelLibrary('lib-1');
    releaseFirst({ processed: 5, requeued: 1 });
    await running;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(processBatch).toHaveBeenCalledTimes(1);

    // Case 2: cancel followed immediately by trigger before old batch resolves runs the new batch.
    let releaseSecond!: (value: { processed: number; requeued: number }) => void;
    const scheduler2 = new AiQueueScheduler(
      vi
        .fn()
        .mockReturnValueOnce(
          new Promise<{ processed: number; requeued: number }>((resolve) => {
            releaseSecond = resolve;
          }),
        )
        .mockResolvedValueOnce({ processed: 2, requeued: 0 }),
      {
        batchSize: 5,
        baseRetryDelayMs: 100,
        maxRetryDelayMs: 500,
      },
    );
    const spyProcess = (scheduler2 as unknown as { processBatch: ReturnType<typeof vi.fn> }).processBatch;
    const inFlight = scheduler2.trigger('lib-1');
    scheduler2.cancelLibrary('lib-1');
    const reTriggered = scheduler2.trigger('lib-1');
    releaseSecond({ processed: 5, requeued: 1 });
    await Promise.all([inFlight, reTriggered]);
    expect(spyProcess).toHaveBeenCalledTimes(2);
  });

  it('passes AbortSignal to proxy resolver so cancelled requests do not wait for proxy timeout', async () => {
    const controller = new AbortController();
    const proxiedFetch = createProxiedFetch(
      (_url, signal) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener(
            'abort',
            () => reject(new DOMException('aborted', 'AbortError')),
            { once: true },
          );
        }),
    );

    const start = performance.now();
    const promise = proxiedFetch('http://example.invalid/ai', { signal: controller.signal });
    setTimeout(() => controller.abort(), 30);

    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
    expect(performance.now() - start).toBeLessThan(500);
  });
});
