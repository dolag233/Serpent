import * as fs from 'node:fs';
import type * as NodeFs from 'node:fs';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { isImportCompletion, isImportSpaceShortagePlan } from '../../src/shared/import-outcome';
import { LibraryService } from '../../src/worker/library-service';

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>();
  return {
    ...actual,
    statfsSync: vi.fn(actual.statfsSync),
  };
});

const originalStatfsSync = vi.mocked(fs.statfsSync).getMockImplementation()!;

const roots: string[] = [];
const services: LibraryService[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(fs.statfsSync).mockReset();
  vi.mocked(fs.statfsSync).mockImplementation(originalStatfsSync);
  for (const service of services.splice(0)) service.closeAll();
  for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true });
});

function makeRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'serpent-import-space-undo-'));
  roots.push(root);
  return root;
}

function mockAvailableBytes(bytes: number) {
  const targets: string[] = [];
  vi.mocked(fs.statfsSync).mockImplementation(((target: fs.PathLike) => {
    targets.push(String(target));
    return {
      type: 0,
      bsize: 1,
      blocks: 1,
      bfree: bytes,
      bavail: bytes,
      files: 1,
      ffree: 1,
    } as ReturnType<typeof fs.statfsSync>;
  }) as typeof fs.statfsSync);
  return targets;
}

describe('import space choice and undo', () => {
  it('preflights the selected destination volume before creating operation files', async () => {
    const root = makeRoot();
    const source = path.join(root, 'large.txt');
    writeFileSync(source, '1234');
    const service = new LibraryService();
    services.push(service);
    const library = service.createLibrary({ selectedParentPath: root, displayName: 'Space Check' });
    const statPaths = mockAvailableBytes(0);

    const result = await service.prepareOrExecuteImportCancellable({
      libraryId: library.libraryId,
      sourceKind: 'files',
      sourcePaths: [source],
    });

    expect(isImportSpaceShortagePlan(result)).toBe(true);
    if (!isImportSpaceShortagePlan(result)) throw new Error('Expected a space choice.');
    expect(result).toMatchObject({ requiredBytes: 4, availableBytes: 0, importFirstCount: 0, totalFiles: 1 });
    expect(statPaths).toContain(path.join(library.libraryPath, 'Assets'));
    const operationsPath = path.join(library.libraryPath, '.serpent', 'operations');
    expect(existsSync(operationsPath) ? readdirSync(operationsPath) : []).toEqual([]);
    expect(readdirSync(path.join(library.libraryPath, 'Assets'))).toEqual([]);
    expect(existsSync(source)).toBe(true);
  });

  it('imports only the largest fitting prefix and cancels without touching the library', async () => {
    const root = makeRoot();
    const first = path.join(root, 'first.txt');
    const second = path.join(root, 'second.txt');
    writeFileSync(first, '1234');
    writeFileSync(second, '567');
    const service = new LibraryService();
    services.push(service);
    const library = service.createLibrary({ selectedParentPath: root, displayName: 'Partial Import' });
    mockAvailableBytes(5);

    const initial = await service.prepareOrExecuteImportCancellable({
      libraryId: library.libraryId,
      sourceKind: 'files',
      sourcePaths: [first, second],
    });
    expect(isImportSpaceShortagePlan(initial)).toBe(true);
    if (!isImportSpaceShortagePlan(initial)) throw new Error('Expected a space choice.');
    expect(initial.importFirstCount).toBe(1);

    const completed = await service.resolveImportSpaceCancellable({
      libraryId: library.libraryId,
      spaceImportId: initial.spaceImportId,
      decision: 'import-first-fitting',
    });
    expect("cancelled" in completed ? false : isImportCompletion(completed)).toBe(true);
    expect(existsSync(path.join(library.libraryPath, 'Assets', 'first.txt'))).toBe(true);
    expect(existsSync(path.join(library.libraryPath, 'Assets', 'second.txt'))).toBe(false);

  });

  it('cancels a space choice without creating library files', async () => {
    const root = makeRoot();
    const first = path.join(root, 'first.txt');
    const second = path.join(root, 'second.txt');
    writeFileSync(first, '1234');
    writeFileSync(second, '567');
    const service = new LibraryService();
    services.push(service);
    const library = service.createLibrary({ selectedParentPath: root, displayName: 'Cancelled Import' });
    mockAvailableBytes(5);

    const initial = await service.prepareOrExecuteImportCancellable({
      libraryId: library.libraryId,
      sourceKind: 'files',
      sourcePaths: [first, second],
    });
    expect(isImportSpaceShortagePlan(initial)).toBe(true);
    if (!isImportSpaceShortagePlan(initial)) throw new Error('Expected a space choice.');

    const cancelled = await service.resolveImportSpaceCancellable({
      libraryId: library.libraryId,
      spaceImportId: initial.spaceImportId,
      decision: 'cancel',
    });
    expect(cancelled).toEqual({ cancelled: true, spaceImportId: initial.spaceImportId });
    expect(service.listAssets({ libraryId: library.libraryId, recursive: true })).toEqual([]);
    expect(readdirSync(path.join(library.libraryPath, 'Assets'))).toEqual([]);
    expect(existsSync(first)).toBe(true);
    expect(existsSync(second)).toBe(true);
  });

  it('undo removes imported copies and the newly created empty folder hierarchy', async () => {
    const root = makeRoot();
    const sourceRoot = path.join(root, 'Batch');
    const nested = path.join(sourceRoot, 'Nested');
    mkdirSync(nested, { recursive: true });
    writeFileSync(path.join(nested, 'asset.txt'), 'imported copy');
    const service = new LibraryService();
    services.push(service);
    const library = service.createLibrary({ selectedParentPath: root, displayName: 'Undo Import' });

    const imported = await service.prepareOrExecuteImportCancellable({
      libraryId: library.libraryId,
      sourceKind: 'folder',
      sourcePaths: [sourceRoot],
    });
    expect(isImportCompletion(imported)).toBe(true);
    if (!isImportCompletion(imported) || !imported.undoToken) {
      throw new Error('Expected a completion with an undo token.');
    }
    const importedPath = path.join(library.libraryPath, 'Assets', 'Batch', 'Nested', 'asset.txt');
    expect(existsSync(importedPath)).toBe(true);

    const undone = await service.undoImportedAssets({ libraryId: library.libraryId, undoToken: imported.undoToken });
    expect(undone).toMatchObject({ deletedCount: 1, removedFolderCount: 2 });
    expect(service.listAssets({ libraryId: library.libraryId, recursive: true })).toEqual([]);
    expect(existsSync(importedPath)).toBe(false);
    expect(existsSync(path.join(library.libraryPath, 'Assets', 'Batch'))).toBe(false);
  });

  it('undo cancels pending/running AI analysis jobs for undone imported assets', async () => {
    const root = makeRoot();
    const sourceRoot = path.join(root, 'AiUndo');
    mkdirSync(sourceRoot, { recursive: true });
    writeFileSync(path.join(sourceRoot, 'shot.png'), 'png-bytes');
    const cancelledCalls: Array<{ libraryId: string; jobIds: string[] }> = [];
    const service = new LibraryService({
      onAiJobsCancelled: (libraryId, jobIds) => {
        cancelledCalls.push({ libraryId, jobIds });
      },
    });
    services.push(service);
    const library = service.createLibrary({ selectedParentPath: root, displayName: 'Undo Cancels AI' });

    const imported = await service.prepareOrExecuteImportCancellable({
      libraryId: library.libraryId,
      sourceKind: 'folder',
      sourcePaths: [sourceRoot],
    });
    expect(isImportCompletion(imported)).toBe(true);
    if (!isImportCompletion(imported) || !imported.undoToken) {
      throw new Error('Expected a completion with an undo token.');
    }

    const enqueued = service.enqueueAiAnalysisJobs({
      libraryId: library.libraryId,
      assetIds: imported.assets.map((asset) => asset.assetId),
    });
    expect(enqueued.enqueued).toBe(1);
    const jobId = enqueued.jobIds[0]!;

    await service.undoImportedAssets({ libraryId: library.libraryId, undoToken: imported.undoToken });

    expect(cancelledCalls).toEqual([{ libraryId: library.libraryId, jobIds: [jobId] }]);
    expect(service.getAiJobStatus(library.libraryId)).toMatchObject({
      queued: 0,
      running: 0,
      paused: 0,
    });
    expect(service.claimNextAiJob(library.libraryId)).toBeNull();
  });
});
