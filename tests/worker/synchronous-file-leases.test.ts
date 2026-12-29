import type * as FileSystem from 'node:fs';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { LibraryWriteCoordinator } from '../../src/worker/library-write-coordinator';
import { LibraryService } from '../../src/worker/library-service';

vi.mock('node:fs', async (load) => {
  const fs = await load<typeof FileSystem>();
  return { ...fs, readdirSync: vi.fn(fs.readdirSync), copyFileSync: vi.fn(fs.copyFileSync), renameSync: vi.fn(fs.renameSync) };
});

it.each(['copy', 'restore', 'import', 'replace'] as const)(
  'keeps ownership during slow synchronous %s batches', async operation => {
    const fs = await vi.importActual<typeof FileSystem>('node:fs');
    const root = mkdtempSync(path.join(tmpdir(), 'serpent-slow-files-'));
    const service = new LibraryService();
    try {
      const { libraryId, libraryPath } = service.createLibrary({ selectedParentPath: root, displayName: 'Slow files' });
      const sources = Array.from({ length: 4 }, (_, index) => {
        const source = path.join(root, index + '.png');
        writeFileSync(source, String(index));
        return source;
      });
      const importFiles = () => {
        const result = service.prepareOrExecuteImport({ libraryId, sourceKind: 'files', sourcePaths: sources });
        if (!('assets' in result)) throw new Error('Unexpected import conflict');
        return result.assets;
      };
      const assets = operation === 'import' ? [] : importFiles();
      const assetIds = assets.map(asset => asset.assetId);
      if (operation === 'restore') service.trashAssets({ libraryId, assetIds });
      let now = Date.now();
      vi.spyOn(Date, 'now').mockImplementation(() => now);
      vi.mocked(renameSync).mockImplementation((from, to) => {
        fs.renameSync(from, to);
        now += 6_000;
      });
      vi.mocked(copyFileSync).mockImplementation((from, to, flags) => {
        fs.copyFileSync(from, to, flags);
        now += 6_000;
      });
      const renew = vi.spyOn(LibraryWriteCoordinator.prototype, 'renewJobLease');
      const start = now;
      const destination = path.join(libraryPath, 'Assets');
      if (operation === 'copy') {
        const target = service.createManagedFolder({ libraryId, name: 'Copies' });
        expect(service.copyAssets({ libraryId, assetIds, targetFolderId: target.folderId }).copiedCount).toBe(4);
      } else if (operation === 'restore') {
        expect(service.restoreAssets({ libraryId, assetIds }).restoredCount).toBe(4);
      } else if (operation === 'import') {
        expect(importFiles()).toHaveLength(4);
      } else {
        vi.mocked(readdirSync).mockClear();
        const result = service.replaceManagedAssetContentBatch({
          libraryId,
          items: assets.map(asset => ({
            newFileName: 'updated-' + asset.displayName,
            assetId: asset.assetId, expectedRevisionId: asset.currentRevisionId,
            dataBase64: Buffer.from('changed').toString('base64'),
          })),
        });
        expect(result.items).toHaveLength(4);
        expect(vi.mocked(readdirSync).mock.calls.filter(([folder]) => folder === destination)).toHaveLength(1);
      }
      expect(renew).toHaveBeenCalled();
      expect(now - start).toBeGreaterThan(15_000);
      for (let i = 0; i < 4; i++) {
        const file = path.join(destination, operation === 'copy' ? 'Copies' : '', (operation === 'replace' ? 'updated-' : '') + i + '.png');
        expect(readFileSync(file, 'utf8')).toBe(operation === 'replace' ? 'changed' : String(i));
      }
    } finally {
      vi.restoreAllMocks();
      vi.mocked(renameSync).mockReset();
      vi.mocked(copyFileSync).mockReset();
      service.closeAll();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it('does not report success when one blocked import placement outlives ownership', async () => {
  const fs = await vi.importActual<typeof FileSystem>('node:fs');
  const root = mkdtempSync(path.join(tmpdir(), 'serpent-expired-import-'));
  const service = new LibraryService();
  const reopened = new LibraryService();
  try {
    const { libraryId, libraryPath } = service.createLibrary({ selectedParentPath: root, displayName: 'Expired' });
    const source = path.join(root, 'single.png');
    writeFileSync(source, 'original');
    const destination = path.join(libraryPath, 'Assets', 'single.png');
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    vi.mocked(renameSync).mockImplementation((from, to) => {
      fs.renameSync(from, to);
      if (to === destination) now += 16_000;
    });
    expect(() => service.prepareOrExecuteImport({
      libraryId, sourceKind: 'files', sourcePaths: [source],
    })).toThrowError(expect.objectContaining({ code: 'IMPORT_APPLY_FAILED' }));
    expect(fs.existsSync(destination)).toBe(true);
    service.closeAll();
    reopened.openLibrary(libraryPath);
    expect(reopened.listAssets({ libraryId, recursive: true })).toEqual([]);
    expect(fs.existsSync(destination)).toBe(false);
    expect(readFileSync(source, 'utf8')).toBe('original');
  } finally {
    vi.restoreAllMocks();
    vi.mocked(renameSync).mockReset();
    service.closeAll();
    reopened.closeAll();
    rmSync(root, { recursive: true, force: true });
  }
});

it.each(['copy', 'replace'] as const)('leaves interrupted %s to the next owner', async operation => {
  const fs = await vi.importActual<typeof FileSystem>('node:fs');
  const root = mkdtempSync(path.join(tmpdir(), 'serpent-expired-batch-'));
  const service = new LibraryService();
  const reopened = new LibraryService();
  try {
    const { libraryId, libraryPath } = service.createLibrary({ selectedParentPath: root, displayName: 'Expired' });
    const source = path.join(root, 'single.png');
    writeFileSync(source, 'original');
    const result = service.prepareOrExecuteImport({ libraryId, sourceKind: 'files', sourcePaths: [source] });
    if (!('assets' in result)) throw new Error('Unexpected import conflict');
    const asset = result.assets[0]!;
    const target = service.createManagedFolder({ libraryId, name: 'Copies' });
    const destination = path.join(libraryPath, 'Assets', operation === 'copy' ? 'Copies/single.png' : 'updated.png');
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    vi.mocked(renameSync).mockImplementation((from, to) => {
      fs.renameSync(from, to);
      if (to === destination) now += 16_000;
    });
    vi.mocked(copyFileSync).mockImplementation((from, to, flags) => {
      fs.copyFileSync(from, to, flags);
      if (to === destination) now += 16_000;
    });
    expect(() => operation === 'copy'
      ? service.copyAssets({ libraryId, assetIds: [asset.assetId], targetFolderId: target.folderId })
      : service.replaceManagedAssetContentBatch({ libraryId, items: [{
        assetId: asset.assetId, expectedRevisionId: asset.currentRevisionId, newFileName: 'updated.png',
        dataBase64: Buffer.from('changed').toString('base64'),
      }] })).toThrow();
    expect(fs.existsSync(destination)).toBe(true);
    service.closeAll();
    reopened.openLibrary(libraryPath);
    expect(fs.existsSync(destination)).toBe(false);
    expect(readFileSync(path.join(libraryPath, 'Assets', 'single.png'), 'utf8')).toBe('original');
    expect(reopened.listAssets({ libraryId, recursive: true }).map(item => item.assetId)).toEqual([asset.assetId]);
  } finally {
    vi.restoreAllMocks();
    vi.mocked(renameSync).mockReset();
    vi.mocked(copyFileSync).mockReset();
    service.closeAll();
    reopened.closeAll();
    rmSync(root, { recursive: true, force: true });
  }
});
