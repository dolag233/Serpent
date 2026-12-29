import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { reconciliationManagedRefreshDomain } from '../../src/worker/library-service/domains/reconciliation-and-managed-refresh-service';
import type { OpenReconciliationTask } from '../../src/worker/library-service/infra/domain-models-and-errors';
import { LibraryService } from '../../src/worker/library-service';

const roots: string[] = [];
const services: LibraryService[] = [];

afterEach(() => {
  for (const service of services.splice(0)) service.closeAll();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function collectEventLoopLagDuring<T>(operation: () => Promise<T>): Promise<{
  result: T;
  samples: number[];
  elapsedMs: number;
}> {
  const samples: number[] = [];
  const intervalMs = 5;
  let previous = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    samples.push(Math.max(0, now - previous - intervalMs));
    previous = now;
  }, intervalMs);
  const startedAt = performance.now();
  return operation().then((result) => ({
    result,
    samples,
    elapsedMs: performance.now() - startedAt,
  })).finally(() => clearInterval(timer));
}

describe('open reconciliation performance', () => {
  it('keeps the Worker event loop responsive while discovering managed files', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'serpent-reconciliation-perf-'));
    roots.push(root);
    const service = new LibraryService({
      observerFactory: () => ({ close() {} }),
      assetLstat: (assetPath) => {
        // Model a slow antivirus / network-backed stat without making the
        // benchmark depend on one machine's filesystem latency.
        const startedAt = performance.now();
        while (performance.now() - startedAt < 0.25) {
          // Intentional synchronous delay: this is the red-capable starvation
          // seam for the old recursive refresh implementation.
        }
        return lstatSync(assetPath);
      },
    });
    services.push(service);
    const created = service.createLibrary({
      displayName: 'Reconciliation performance',
      selectedParentPath: root,
    });
    const assetsRoot = path.join(created.libraryPath, 'Assets', 'Batch');
    mkdirSync(assetsRoot, { recursive: true });
    const fileCount = 1_200;
    for (let index = 0; index < fileCount; index += 1) {
      writeFileSync(path.join(assetsRoot, `asset-${index.toString().padStart(5, '0')}.txt`), 'x');
    }

    service.closeLibrary(created.libraryId);
    const reopened = service.openLibrary(created.libraryPath);
    const measured = await collectEventLoopLagDuring(() =>
      service.runOpenBackgroundReconciliation(reopened.libraryId));
    const maxLagMs = Math.max(...measured.samples, 0);
    const p95LagMs = measured.samples
      .toSorted((left, right) => left - right)
      .at(Math.max(0, Math.ceil(measured.samples.length * 0.95) - 1)) ?? 0;
    const assetCount = service.listAssets({
      libraryId: reopened.libraryId,
      recursive: true,
    }).length;

    console.info(`RECONCILIATION_PERF_JSON ${JSON.stringify({
      fileCount,
      discoveredAssetCount: assetCount,
      elapsedMs: Number(measured.elapsedMs.toFixed(1)),
      eventLoopLagP95Ms: Number(p95LagMs.toFixed(1)),
      eventLoopLagMaxMs: Number(maxLagMs.toFixed(1)),
    })}`);

    expect(assetCount).toBe(fileCount);
    // A single timer/GC scheduling spike is not a sustained Worker stall.
    // Keep the product regression line on both distribution and worst case.
    // The suite may run alongside many Electron/Worker forks on Windows, so
    // leave room for host scheduling variance while still catching a sustained
    // synchronous stall (the 20k benchmark provides the stricter load test).
    expect(p95LagMs).toBeLessThan(75);
    expect(maxLagMs).toBeLessThan(1_000);
  }, 120_000);

  it('cancels the old generation before closing its database', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'serpent-reconciliation-cancel-'));
    roots.push(root);
    const diagnostics: string[] = [];
    const service = new LibraryService({
      observerFactory: () => ({ close() {} }),
      onDiagnostic: ({ scope }) => diagnostics.push(scope),
    });
    services.push(service);
    const created = service.createLibrary({
      displayName: 'Reconciliation cancellation',
      selectedParentPath: root,
    });
    const assetsRoot = path.join(created.libraryPath, 'Assets');
    mkdirSync(assetsRoot, { recursive: true });
    for (let index = 0; index < 250; index += 1) {
      writeFileSync(path.join(assetsRoot, `asset-${index}.txt`), 'x');
    }
    service.closeLibrary(created.libraryId);
    const reopened = service.openLibrary(created.libraryPath);
    const reconciliation = service.runOpenBackgroundReconciliation(reopened.libraryId);
    await service.closeLibraryAsync(reopened.libraryId);
    await reconciliation;

    expect(diagnostics).not.toContain('open.background-reconciliation');
    expect(diagnostics).not.toContain('open.refresh-managed-assets');
    expect(() => service.openLibrary(created.libraryPath)).not.toThrow();
  }, 120_000);

  it('cleans an old unreferenced artifact left by a crashed replacement', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'serpent-reconciliation-artifact-orphan-'));
    roots.push(root);
    const service = new LibraryService({ observerFactory: () => ({ close() {} }) });
    services.push(service);
    const created = service.createLibrary({
      displayName: 'Artifact orphan cleanup',
      selectedParentPath: root,
    });
    const artifactsRoot = path.join(created.libraryPath, '.serpent', 'artifacts');
    mkdirSync(artifactsRoot, { recursive: true });
    const orphanPath = path.join(artifactsRoot, 'crashed-replacement.jpg');
    writeFileSync(orphanPath, 'orphan');
    const oldTime = new Date(Date.now() - 10 * 60_000);
    utimesSync(orphanPath, oldTime, oldTime);

    service.closeLibrary(created.libraryId);
    const reopened = service.openLibrary(created.libraryPath);
    await service.runOpenBackgroundReconciliation(reopened.libraryId);

    expect(existsSync(orphanPath)).toBe(false);
  }, 120_000);

  it('waits for active media lease cleanup before closing SQLite', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'serpent-reconciliation-media-close-'));
    roots.push(root);
    const service = new LibraryService({ observerFactory: () => ({ close() {} }) });
    services.push(service);
    const created = service.createLibrary({
      displayName: 'Media close settle',
      selectedParentPath: root,
    });
    type ActiveMediaJob = {
      controller: AbortController;
      libraryId: string;
      assetId: string;
      settled: Promise<void>;
    };
    const activeMediaJobs = (service as unknown as {
      activeMediaJobs: Map<string, ActiveMediaJob>;
    }).activeMediaJobs;
    const controller = new AbortController();
    const jobId = 'synthetic-close-settle-job';
    let settle!: () => void;
    const settled = new Promise<void>((resolve) => { settle = resolve; });
    controller.signal.addEventListener('abort', () => {
      setTimeout(() => {
        activeMediaJobs.delete(jobId);
        settle();
      }, 25);
    }, { once: true });
    activeMediaJobs.set(jobId, {
      controller,
      libraryId: created.libraryId,
      assetId: 'synthetic-asset',
      settled,
    });

    const startedAt = performance.now();
    await service.closeLibraryAsync(created.libraryId);

    expect(performance.now() - startedAt).toBeGreaterThanOrEqual(15);
    expect(activeMediaJobs.has(jobId)).toBe(false);
  }, 120_000);

  it('precomputes portable-copy fingerprints before the SQLite commit transaction', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'serpent-reconciliation-fingerprint-'));
    roots.push(root);
    let fingerprintCalls = 0;
    let hashing = false;
    let statementsDuringHash = 0;
    const service = new LibraryService({
      observerFactory: () => ({ close() {} }),
      contentFingerprintAsync: async (assetPath) => {
        fingerprintCalls += 1;
        hashing = true;
        await new Promise<void>((resolve) => setImmediate(resolve));
        const fingerprint = createHash('sha1').update(readFileSync(assetPath)).digest('hex');
        hashing = false;
        return fingerprint;
      },
      onDbStatement: () => {
        if (hashing) statementsDuringHash += 1;
      },
    });
    services.push(service);
    const created = service.createLibrary({
      displayName: 'Reconciliation fingerprint boundary',
      selectedParentPath: root,
    });
    const assetsRoot = path.join(created.libraryPath, 'Assets');
    mkdirSync(assetsRoot, { recursive: true });
    const fileCount = 32;
    const payload = Buffer.alloc(128 * 1024, 0x61);
    for (let index = 0; index < fileCount; index += 1) {
      writeFileSync(path.join(assetsRoot, `asset-${index.toString().padStart(3, '0')}.bin`), payload);
    }
    service.refreshManagedAssets(created.libraryId);
    const beforeRevisionIds = new Map(
      service.listAssets({ libraryId: created.libraryId, recursive: true })
        .map((asset) => [asset.relativeFilePath, asset.currentRevisionId]),
    );

    service.closeLibrary(created.libraryId);
    const copiedMtime = new Date(Date.now() + 60_000);
    for (let index = 0; index < fileCount; index += 1) {
      utimesSync(
        path.join(assetsRoot, `asset-${index.toString().padStart(3, '0')}.bin`),
        copiedMtime,
        copiedMtime,
      );
    }

    const reopened = service.openLibrary(created.libraryPath);
    await service.runOpenBackgroundReconciliation(reopened.libraryId);
    const afterAssets = service.listAssets({ libraryId: reopened.libraryId, recursive: true });

    expect(fingerprintCalls).toBe(fileCount);
    expect(statementsDuringHash).toBe(0);
    expect(new Map(afterAssets.map((asset) => [asset.relativeFilePath, asset.currentRevisionId])))
      .toEqual(beforeRevisionIds);
  }, 120_000);

  it('skips path revalidation for unchanged discovered assets but keeps it for changed files', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'serpent-reconciliation-path-check-'));
    roots.push(root);
    const linkedRoot = path.join(root, 'linked');
    mkdirSync(linkedRoot);
    const service = new LibraryService({ observerFactory: () => ({ close() {} }) });
    services.push(service);
    const created = service.createLibrary({
      displayName: 'Reconciliation path validation',
      selectedParentPath: root,
    });
    const managedPath = path.join(created.libraryPath, 'Assets', 'managed.txt');
    const linkedPath = path.join(linkedRoot, 'linked.txt');
    writeFileSync(managedPath, 'managed');
    writeFileSync(linkedPath, 'linked');
    service.importFolderAsLinked({
      libraryId: created.libraryId,
      sourceRootPath: linkedRoot,
    });
    await service.runOpenBackgroundReconciliation(created.libraryId);

    const internals = service as unknown as {
      folderPath: (library: unknown, relativePath: string) => string;
      linkedAssetPath: (library: unknown, folderId: string | null, relativePath: string) => string;
    };
    const managedPathResolver = vi.spyOn(internals, 'folderPath');
    const linkedPathResolver = vi.spyOn(internals, 'linkedAssetPath');

    expect(service.refreshManagedAssets(created.libraryId)).toMatchObject({
      changedCount: 0,
      missingCount: 0,
    });
    expect(managedPathResolver).not.toHaveBeenCalled();
    expect(linkedPathResolver).not.toHaveBeenCalled();

    managedPathResolver.mockClear();
    linkedPathResolver.mockClear();
    const changedAt = new Date(Date.now() + 60_000);
    writeFileSync(managedPath, 'managed changed');
    utimesSync(managedPath, changedAt, changedAt);
    writeFileSync(linkedPath, 'linked changed');
    utimesSync(linkedPath, changedAt, changedAt);

    expect(service.refreshManagedAssets(created.libraryId).changedCount).toBeGreaterThan(0);
    expect(managedPathResolver).toHaveBeenCalled();
    expect(linkedPathResolver).toHaveBeenCalled();
  }, 120_000);

  it('keeps background reconciliation parked until the interactive idle window expires', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'serpent-reconciliation-idle-'));
    roots.push(root);
    const service = new LibraryService({ observerFactory: () => ({ close() {} }) });
    services.push(service);
    const created = service.createLibrary({
      displayName: 'Reconciliation idle window',
      selectedParentPath: root,
    });
    service.closeLibrary(created.libraryId);
    const reopened = service.openLibrary(created.libraryPath);

    const idleWindowMs = 250;
    service.noteInteractiveActivity(reopened.libraryId, idleWindowMs);
    const startedAt = performance.now();
    await service.runOpenBackgroundReconciliation(reopened.libraryId);

    // A single 100ms wait (the old implementation) would finish far below
    // this bound. Keep enough margin for timer jitter while proving that the
    // first synchronous reconciliation stage cannot start during interaction.
    expect(performance.now() - startedAt).toBeGreaterThanOrEqual(idleWindowMs - 35);
  }, 120_000);

  it('preserves managed defaults and linked-folder rules during async discovery', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'serpent-reconciliation-rules-'));
    roots.push(root);
    const service = new LibraryService({ observerFactory: () => ({ close() {} }) });
    services.push(service);
    const created = service.createLibrary({
      displayName: 'Reconciliation rules',
      selectedParentPath: root,
    });
    const linkedRoot = path.join(root, 'linked');
    mkdirSync(linkedRoot);
    writeFileSync(path.join(linkedRoot, 'keep.txt'), 'keep');
    service.importFolderAsLinked({
      libraryId: created.libraryId,
      sourceRootPath: linkedRoot,
    });

    service.closeLibrary(created.libraryId);
    mkdirSync(path.join(linkedRoot, 'node_modules'), { recursive: true });
    writeFileSync(path.join(linkedRoot, 'node_modules', 'ignored.txt'), 'ignored');
    writeFileSync(path.join(linkedRoot, '.DS_Store'), 'ignored');
    writeFileSync(path.join(created.libraryPath, 'Assets', '.DS_Store'), 'ignored');
    writeFileSync(path.join(created.libraryPath, 'Assets', 'visible.txt'), 'visible');

    const reopened = service.openLibrary(created.libraryPath);
    await service.runOpenBackgroundReconciliation(reopened.libraryId);
    const allAssets = service.listAssets({ libraryId: reopened.libraryId, recursive: true });

    expect(allAssets.map((asset) => `${asset.locationKind}:${asset.relativeFilePath}`).sort())
      .toEqual(['linked:keep.txt', 'managed:visible.txt']);
  }, 120_000);
});

it('yields to browsing while checking unchanged entries without reading their content', async () => {
  const modifiedAt = '2026-01-01T00:00:00.000Z';
  const managedEntries = Array.from({ length: 4096 }, (_, i) => ({
    relativePath: i + '.png', originalFilename: i + '.png', assetId: String(i), byteSize: 1, modifiedAt,
  }));
  const existing = managedEntries.map(entry => ({
    asset_id: entry.assetId, location_kind: 'managed' as const, linked_folder_id: null,
    relative_file_path: entry.relativePath, byte_size: entry.byteSize, modified_at: modifiedAt,
  }));
  const yieldReconciliation = vi.fn(async () => {});
  const host = { assertReconciliationActive() {}, yieldReconciliation, computeContentFingerprintAsync: vi.fn() };
  await reconciliationManagedRefreshDomain.prepareOpenReconciliationFingerprints.call(
    host, {} as OpenReconciliationTask, { managedEntries, linkedEntriesByFolder: new Map() }, existing,
  );
  expect(yieldReconciliation).toHaveBeenCalled();
  expect(host.computeContentFingerprintAsync).not.toHaveBeenCalled();
});
