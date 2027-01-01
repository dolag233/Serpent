import type * as FileSystem from 'node:fs';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { LibraryWriteCoordinator } from '../../src/worker/library-write-coordinator';
import { LibraryService } from '../../src/worker/library-service';

const simulated = vi.hoisted(() => ({
  otherVolume: '', crossDevice: 0, noLinks: 0, readDelay: 0, time: 0,
}));
vi.mock('node:fs', async load => {
  const fs = await load<typeof FileSystem>();
  return {
    ...fs,
    lstatSync: new Proxy(fs.lstatSync, {
      apply(target, receiver, args) {
        const stat = Reflect.apply(target, receiver, args);
        if (simulated.otherVolume && args[0] === simulated.otherVolume) {
          stat.dev = typeof stat.dev === 'bigint' ? stat.dev + 1n : stat.dev + 1;
        }
        return stat;
      },
    }),
    readSync: new Proxy(fs.readSync, {
      apply(target, receiver, args) {
        const count = Reflect.apply(target, receiver, args);
        if (count) simulated.time += simulated.readDelay;
        return count;
      },
    }),
    renameSync(from: string, to: string) {
      if (simulated.otherVolume &&
          (path.dirname(from) === simulated.otherVolume) !== (path.dirname(to) === simulated.otherVolume)) {
        simulated.crossDevice++;
        throw Object.assign(new Error('Cross-device rename'), { code: 'EXDEV' });
      }
      fs.renameSync(from, to);
    },
    linkSync(from: string, to: string) {
      if (simulated.otherVolume && path.dirname(to) === simulated.otherVolume) {
        simulated.noLinks++;
        throw Object.assign(new Error('No hard links'), { code: 'EOPNOTSUPP' });
      }
      fs.linkSync(from, to);
    },
  };
});

afterEach(() => {
  vi.restoreAllMocks();
  Object.assign(simulated, { otherVolume: '', crossDevice: 0, noLinks: 0, readDelay: 0, time: 0 });
});

it.each(['commit', 'interruption'] as const)(
  'preserves originals and renews ownership during a slow cross-volume replacement and %s', mode => {
    const root = mkdtempSync(path.join(tmpdir(), 'serpent-linked-io-'));
    const service = new LibraryService(mode === 'interruption' ? { failAt: 'crash-linked-copy-after-placement' } : {});
    const recovery = new LibraryService();
    try {
      const { libraryId, libraryPath } = service.createLibrary({ selectedParentPath: root, displayName: 'Transfers' });
      const external = path.join(root, 'External');
      mkdirSync(external);
      const filename = 'scene.png';
      const file = path.join(root, filename);
      const target = path.join(external, filename);
      const original = Buffer.alloc(3 * 1024 * 1024 + 111, 42);
      const changed = Buffer.alloc(3 * 1024 * 1024 + 333, 84);
      writeFileSync(target, original);
      writeFileSync(file, changed);
      const linked = service.importFolderAsLinked({ libraryId, sourceRootPath: external });
      const imported = service.prepareOrExecuteImport({ libraryId, sourceKind: 'files', sourcePaths: [file] });
      if ('importId' in imported) throw new Error('Unexpected conflict');
      simulated.otherVolume = linked.absoluteRootPath;
      simulated.time = Date.now();
      simulated.readDelay = 5_500;
      vi.spyOn(Date, 'now').mockImplementation(() => simulated.time);
      const renew = vi.spyOn(LibraryWriteCoordinator.prototype, 'renewJobLease');
      const copy = () => service.copyAssetsToLinkedFolder({
        libraryId, assetIds: [imported.assets[0]!.assetId], folderId: linked.folderId, conflictStrategy: 'replace',
      });
      if (mode === 'interruption') {
        expect(copy).toThrow();
        expect(readFileSync(target).equals(changed)).toBe(true);
        service.closeAll();
        renew.mockClear();
        recovery.openLibrary(libraryPath);
        expect(readFileSync(target).equals(original)).toBe(true);
        expect(simulated.crossDevice).toBe(2);
      } else {
        expect(copy().copiedCount).toBe(1);
        expect(readFileSync(target).equals(changed)).toBe(true);
        expect(simulated.crossDevice).toBe(1);
      }
      expect(renew.mock.calls.length).toBeGreaterThan(2);
      expect(simulated.noLinks).toBe(1);
      expect(readdirSync(external)).toEqual([filename]);
      expect(existsSync(path.join(libraryPath, 'Assets', filename))).toBe(true);
      const operations = path.join(libraryPath, '.serpent', 'operations');
      expect(existsSync(operations) ? readdirSync(operations) : []).toEqual([]);
    } finally {
      service.closeAll();
      recovery.closeAll();
      rmSync(root, { recursive: true, force: true });
    }
  },
);
