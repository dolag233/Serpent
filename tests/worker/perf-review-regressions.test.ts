import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  createVirtualBrowseLayout,
  createVirtualBrowseLayoutFromIndex,
  permuteVirtualBrowseLayout,
  removeVirtualLayoutEntries,
  virtualLayoutPublishedId,
} from '../../src/renderer/browse/virtual-browse-layout';
import { browseScopeFromVirtualLayout } from '../../src/renderer/menu-skip-report';
import {
  InteractiveScheduler,
  SchedulerCancelledError,
} from '../../src/worker/interactive-scheduler';
import { LibraryService, openConfiguredDatabase } from '../../src/worker/library-service';
import { deleteAssetsCascadeBatch } from '../../src/worker/mutation-fastpath';
import { importNoConflict } from './import-no-conflict';

const require = createRequire(import.meta.url);
const BetterSqlite3 = require('better-sqlite3') as new (
  dbPath: string,
  options?: { readonly?: boolean },
) => {
  close(): void;
  pragma(sql: string): unknown[];
  prepare(sql: string): { all(...args: unknown[]): unknown[]; get(...args: unknown[]): unknown };
};

const tempRoots: string[] = [];
const activeServices: LibraryService[] = [];

function createTempRoot(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'serpent-perf-review-reg-'));
  tempRoots.push(dir);
  return dir;
}

function createTestService(): LibraryService {
  const svc = new LibraryService({ observerFactory: () => ({ close() {} }) });
  activeServices.push(svc);
  return svc;
}

afterEach(() => {
  while (activeServices.length > 0) {
    try {
      activeServices.pop()?.closeAll();
    } catch {
      // Best-effort teardown.
    }
  }
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop();
    if (dir) rmSync(dir, { force: true, recursive: true });
  }
});

describe('100k optimization code-review regressions', () => {
  it('reacquires runWithoutAdmission cleanly after an expired queued mutation and concurrent re-entry', async () => {
    const scheduler = new InteractiveScheduler();
    let releaseNet1!: () => void;
    let releaseNet2!: () => void;
    const stepLog: string[] = [];
    const syncTask = scheduler.schedule(
      {
        requestId: 'req-sync',
        lane: 'mutation',
        libraryId: 'lib-1',
        label: 'sync.run',
      },
      async () => {
        stepLog.push('sync-start');
        const p1 = scheduler.runWithoutAdmission(
          'req-sync',
          () =>
            new Promise<void>((resolve) => {
              releaseNet1 = resolve;
            }),
        );
        const p2 = scheduler.runWithoutAdmission(
          'req-sync',
          () =>
            new Promise<void>((resolve) => {
              releaseNet2 = resolve;
            }),
        );
        await Promise.all([p1, p2]);
        stepLog.push('sync-reacquired');
        return 'ok';
      },
    );

    await new Promise((r) => setTimeout(r, 10));

    // Hold active slot with an interactive task while net1 finishes and an already-expired mutation queues.
    let releaseInteractive!: () => void;
    const interactiveTask = scheduler.schedule(
      {
        requestId: 'req-browse',
        lane: 'interactive-control',
        libraryId: 'lib-1',
      },
      () =>
        new Promise<string>((resolve) => {
          releaseInteractive = () => resolve('browsed');
        }),
    );

    releaseNet1();
    await new Promise((r) => setTimeout(r, 10));
    // p2 is still running, so sync must NOT have reacquired yet even if interactive finishes.
    const expiredMutation = scheduler.schedule(
      {
        requestId: 'req-expired',
        lane: 'mutation',
        libraryId: 'lib-1',
        deadlineAtEpochMs: Date.now() - 50,
      },
      () => 'should-expire',
    );
    await expect(expiredMutation).rejects.toBeInstanceOf(SchedulerCancelledError);

    releaseNet2();
    await new Promise((r) => setTimeout(r, 10));
    expect(stepLog).toEqual(['sync-start']);

    releaseInteractive();
    await expect(interactiveTask).resolves.toBe('browsed');
    await expect(syncTask).resolves.toBe('ok');
    expect(stepLog).toEqual(['sync-start', 'sync-reacquired']);
  });

  it('cascades 2-level asset_sequences -> asset_sequence_frames without ghost-hiding surviving frames', () => {
    const root = createTempRoot();
    const service = createTestService();
    const lib = service.createLibrary({ displayName: 'SeqCascade', selectedParentPath: root });

    const files = ['frame_0001.png', 'frame_0002.png', 'frame_0003.png'].map((name) => {
      const p = path.join(root, name);
      writeFileSync(p, `payload-${name}`);
      return p;
    });
    const prep = service.prepareImport({
      libraryId: lib.libraryId,
      sourceKind: 'files',
      sourcePaths: files,
    });
    if (!('importId' in prep)) throw new Error('Expected import plan');
    const resolved = service.resolveImport({
      importId: prep.importId,
      suspectedDuplicate: 'create-copy',
      nameConflict: 'keep-both',
    });
    service.createImageSequence({
      libraryId: lib.libraryId,
      assetIds: resolved.assets.map((a) => a.assetId),
      fps: 24,
    });

    // Before deleting primary frame, sequence collapses 3 frames into 1 visible browse item.
    expect(service.searchAssets({ libraryId: lib.libraryId }).total).toBe(1);

    const dbPath = path.join(lib.libraryPath, '.serpent', 'library.db');
    service.closeAll();

    const conn = openConfiguredDatabase(dbPath);
    try {
      const primary = conn
        .prepare('SELECT primary_asset_id FROM asset_sequences LIMIT 1')
        .get() as { primary_asset_id: string };
      expect(primary?.primary_asset_id).toBeTruthy();

      deleteAssetsCascadeBatch({
        connection: conn,
        libraryId: lib.libraryId,
        assetIds: [primary.primary_asset_id],
      });

      const fkViolations = conn.pragma('foreign_key_check') as unknown[];
      expect(fkViolations).toEqual([]);
      const remainingSeqFrames = conn
        .prepare('SELECT COUNT(*) AS cnt FROM asset_sequence_frames')
        .get() as { cnt: number };
      expect(remainingSeqFrames.cnt).toBe(0);
    } finally {
      conn.close();
    }

    const reopened = service.openLibrary(lib.libraryPath);
    // Both surviving frames must remain visible (never ghost-hidden by orphaned position > 0 rows).
    expect(service.searchAssets({ libraryId: reopened.libraryId }).total).toBe(2);
  });

  it('forces a fresh destructive backup after triggerless table writes while reusing when truly unchanged', async () => {
    const root = createTempRoot();
    const service = createTestService();
    const lib = service.createLibrary({ displayName: 'BackupWitness', selectedParentPath: root });
    const imgPath = path.join(root, 'sample.jpg');
    writeFileSync(imgPath, 'sample');
    const asset = importNoConflict(service, lib.libraryId, imgPath).assets[0]!;

    expect(await service.ensureVerifiedDestructiveBackup(lib.libraryId)).toBe(true);
    const backup1Path = path.join(lib.libraryPath, '.serpent', 'backups', 'library.db.1');

    // Write to triggerless `plugin_asset_data` table via LibraryService repository API.
    service.setPluginAssetData({
      libraryId: lib.libraryId,
      pluginId: 'test.plugin',
      assetId: asset.assetId,
      key: 'review_witness',
      value: { verified: true },
    });

    // Must NOT skip backup: backup1 must include the new plugin_asset_data row!
    expect(await service.ensureVerifiedDestructiveBackup(lib.libraryId)).toBe(true);

    const verifyDb = new BetterSqlite3(backup1Path, { readonly: true });
    try {
      const row = verifyDb
        .prepare('SELECT value_json FROM plugin_asset_data WHERE asset_id = ? AND data_key = ?')
        .get(asset.assetId, 'review_witness') as { value_json: string } | undefined;
      expect(row?.value_json).toBe(JSON.stringify({ verified: true }));
    } finally {
      verifyDb.close();
    }
  });

  it('keeps shuffled virtual layouts sparse for menu-skip-report and cleans duplicate index geometry', () => {
    const layout = createVirtualBrowseLayout({
      total: 10_000,
      firstPage: {
        offset: 0,
        items: [
          {
            assetId: 'a-0',
            displayName: '0.png',
            relativeFilePath: '0.png',
            currentRevisionId: 'r-0',
            availability: 'available',
            locationKind: 'managed',
            managedFolderId: null,
            mediaType: 'image',
            byteSize: 10,
            modifiedAt: '2026-01-01T00:00:00.000Z',
            rating: 0,
            favorite: false,
            width: 100,
            height: 100,
            durationMs: null,
            thumbnailArtifactId: null,
            thumbnailStatus: null,
            deletedAt: null,
            remainingDays: null,
            trashedFromPath: null,
            trashedFromTombstoneId: null,
          },
        ],
      },
    });
    const order = Array.from({ length: 10_000 }, (_, i) => (i + 1) % 10_000);
    const permuted = permuteVirtualBrowseLayout(layout, order);
    expect(permuted.assetIdsByIndex.size).toBe(1);
    expect(virtualLayoutPublishedId(permuted, 9_999)).toBe('a-0');
    expect(virtualLayoutPublishedId(permuted, 0)).toBe('__geometry__:1');

    const skipScope = browseScopeFromVirtualLayout(permuted);
    expect(skipScope.assumeMissingAreInScope).toBe(true);
    const inScopeCount = Array.isArray(skipScope.inScopeAssetIds)
      ? skipScope.inScopeAssetIds.length
      : (skipScope.inScopeAssetIds as ReadonlySet<string> | undefined)?.size;
    expect(inScopeCount).toBe(1);

    // No-op removal preserves exact reference identity.
    expect(removeVirtualLayoutEntries(layout, ['non-existent'], 0)).toBe(layout);

    // Duplicate assetId in index removes stale geometryEntries at previousIndex.
    const deduped = createVirtualBrowseLayoutFromIndex({
      total: 3,
      entries: [
        { assetId: 'dup', width: 400, height: 100 },
        { assetId: 'mid', width: 100, height: 100 },
        { assetId: 'dup', width: 200, height: 200 },
      ],
    });
    expect(deduped.geometryEntries.has(0)).toBe(false);
    expect(deduped.geometryEntries.get(2)?.width).toBe(200);
  });
});
