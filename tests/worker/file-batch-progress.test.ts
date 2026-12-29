import type * as FileSystem from 'node:fs';
import { mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { LibraryService } from '../../src/worker/library-service';
import { parseProgressEvent, type ProgressEvent } from '../../src/shared/protocol/responses';
import { importNoConflict } from './import-no-conflict';

vi.mock('node:fs', async (load) => {
  const fs = await load<typeof FileSystem>();
  return { ...fs, readdirSync: vi.fn(fs.readdirSync), renameSync: vi.fn(fs.renameSync) };
});

it('keeps the move lease alive across slow files and reports progress for both batches', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'serpent-batch-'));
  const events: ProgressEvent[] = [];
  const changed = vi.fn();
  const service = new LibraryService({
    onProgress: e => events.push(parseProgressEvent(e)),
    onAssetsChanged: changed,
  });
  try {
    const { libraryId, libraryPath } = service.createLibrary({ selectedParentPath: root, displayName: 'Batch' });
    const { folderId } = service.createManagedFolder({ libraryId, name: 'Target' });
    const assetIds = Array.from({ length: 4 }, (_, i) => {
      const source = path.join(root, i + '.png');
      writeFileSync(source, String(i));
      return importNoConflict(service, libraryId, source).assets[0]!.assetId;
    });
    events.length = 0;
    let time = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => time);
    const fs = await vi.importActual<typeof FileSystem>('node:fs');
    vi.mocked(renameSync).mockImplementation((from, to) => {
      fs.renameSync(from, to);
      time += 6_000;
    });
    const moved = await service.moveAssetsIncludingLinked({
      libraryId, assetIds, targetFolderId: folderId, conflictStrategy: 'keep-both',
    });
    expect(moved.movedCount).toBe(4);
    expect(events[0]).toMatchObject({ kind: 'move', phase: 'prepare', totalFiles: 4 });
    expect(events).toContainEqual(expect.objectContaining({ phase: 'run', filesProcessed: 1 }));
    expect(events.at(-1)).toMatchObject({ phase: 'complete', filesProcessed: 4 });

    const items = assetIds.map((assetId, i) => ({ assetId, newBaseName: ['new', '0', 'NEW', 'last'][i]! }));
    const planInput = { libraryId, assetIds, operation: 'rename-files' as const, renameItems: items };
    const target = path.join(libraryPath, 'Assets', 'Target');
    const reads = () => vi.mocked(readdirSync).mock.calls.filter(([folder]) => folder === target).length;
    vi.mocked(readdirSync).mockClear();
    const plan = service.previewAutomationFileOperation(planInput);
    expect(reads()).toBe(1);
    const lateFile = path.join(target, 'last.png');
    writeFileSync(lateFile, 'untracked');
    expect(() => service.validateAutomationFileOperationPlan({
      ...planInput, assetStates: plan.assetStates, expectedChangeSequence: plan.changeSequence, planHash: plan.planHash,
    })).toThrowError(expect.objectContaining({ code: 'VERSION_CONFLICT' }));
    expect(reads()).toBe(2);
    rmSync(lateFile);

    events.length = 0;
    changed.mockClear();
    const result = service.renameAssetFiles({ libraryId, items });
    expect(reads()).toBe(3);
    expect(result.renamedCount).toBe(3);
    expect(readFileSync(path.join(libraryPath, 'Assets', 'Target', '0.png'), 'utf8')).toBe('1');
    expect(changed).toHaveBeenCalledTimes(1);
    expect(events[0]).toMatchObject({ kind: 'rename', phase: 'prepare', totalFiles: 4 });
    expect(events.at(-1)).toMatchObject({ phase: 'complete', filesProcessed: 4 });
    events.length = 0;
    await expect(service.moveAssetsIncludingLinked({
      libraryId, assetIds: ['missing', assetIds[0]!], targetFolderId: null,
    })).rejects.toMatchObject({ code: 'ASSET_NOT_FOUND' });
    expect(events.at(-1)).toMatchObject({ phase: 'failed' });
  } finally {
    vi.restoreAllMocks();
    vi.mocked(renameSync).mockReset();
    service.closeAll();
    rmSync(root, { recursive: true, force: true });
  }
});
