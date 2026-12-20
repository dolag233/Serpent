import { describe, expect, it } from 'vitest';
import { parseSyncProgressEvent, type SyncProgressBreakdown } from '../../src/shared/protocol/responses';

import type {
  DriverCapabilities,
  RemoteEntry,
  RemoteReadResult,
  RemoteStorageDriver,
  RemoteWriteOptions,
  RemoteWriteResult,
} from '../../src/worker/sync/remote-storage';
import { SyncEngine, type SyncLibraryPort, type SyncRootConfig } from '../../src/worker/sync/sync-engine';
import type { SyncAssetMetadata } from '../../src/worker/sync/sync-metadata';

class MemoryDriver implements RemoteStorageDriver {
  readonly files = new Map<string, Buffer>();
  private readonly etags = new Map<string, string>();
  private sequence = 0;
  contentTransfer = true;

  async list(path: string): Promise<RemoteEntry[]> {
    const prefix = path.endsWith('/') ? path : `${path}/`;
    return [...this.files.keys()]
      .filter((key) => key.startsWith(prefix))
      .map((key) => ({ path: key, isDirectory: false, size: this.files.get(key)!.length, etag: this.etags.get(key) }));
  }

  async read(path: string): Promise<RemoteReadResult> {
    const body = this.files.get(path);
    if (!body) throw new Error(`missing ${path}`);
    return { body, etag: this.etags.get(path) };
  }

  async write(path: string, body: Buffer, options: RemoteWriteOptions = {}): Promise<RemoteWriteResult> {
    if (options.ifMatch && this.etags.get(path) && options.ifMatch !== this.etags.get(path)) {
      throw new Error('precondition');
    }
    this.files.set(path, body);
    this.sequence += 1;
    const etag = `"etag-${this.sequence}"`;
    this.etags.set(path, etag);
    return { etag, status: 201 };
  }

  async delete(path: string): Promise<void> {
    this.files.delete(path);
    this.etags.delete(path);
  }

  async mkdir(): Promise<void> {}

  async move(from: string, to: string): Promise<void> {
    if (from === to) return;
    const body = this.files.get(from);
    if (!body) throw new Error(`missing ${from}`);
    this.files.set(to, body);
    const etag = this.etags.get(from);
    if (etag) this.etags.set(to, etag);
    this.files.delete(from);
    this.etags.delete(from);
  }

  async exists(path: string): Promise<boolean> {
    return this.files.has(path);
  }

  async probe(): Promise<DriverCapabilities> {
    return {
      auth: 'none',
      supportsContentTransfer: this.contentTransfer,
      supportsDepthInfinity: true,
      supportsEtagIfMatch: true,
      supportsMove: true,
      supportsLock: false,
    };
  }
}

interface FakeAsset {
  syncId: string;
  relativePath: string;
  body: Buffer;
  metadata?: SyncAssetMetadata;
}

class FakeLibrary implements SyncLibraryPort {
  assets = new Map<string, FakeAsset>();
  missingSyncIds: string[] = [];
  private cache = new Map<string, string>();
  calls: string[] = [];
  conflictCopies: Array<{ syncId: string; name: string }> = [];

  constructor(private readonly displayName = '参考库') {}

  async syncSnapshot(libraryId: string) {
    const missing = new Set(this.missingSyncIds);
    const assets = [...this.assets.values()]
      .filter((asset) => !missing.has(asset.syncId))
      .map((asset) => ({
        syncId: asset.syncId,
        assetId: asset.syncId,
        relativePath: asset.relativePath,
        contentHash: `hash-${Buffer.from(asset.body).toString('hex').slice(0, 8)}`,
        size: asset.body.length,
        modifiedAt: '2026-08-15T10:00:00Z',
        ...(asset.metadata === undefined ? {} : { metadata: asset.metadata }),
      }));
    return { library: { libraryId, displayName: this.displayName }, assets, missingAssets: [...missing].map((syncId) => {
      const asset = this.assets.get(syncId);
      return { syncId, relativePath: asset?.relativePath ?? `${syncId}.bin` };
    }) };
  }

  async applySyncContentUpdate(libraryId: string, syncId: string, relativePath: string, body: Buffer) {
    this.calls.push(`update:${syncId}:${relativePath}`);
    this.missingSyncIds = this.missingSyncIds.filter((id) => id !== syncId);
    const existing = this.assets.get(syncId);
    if (existing) {
      existing.body = body;
      existing.relativePath = relativePath;
      return { assetId: syncId, created: false };
    }
    this.assets.set(syncId, { syncId, relativePath, body });
    return { assetId: syncId, created: true };
  }

  async applySyncRelocate(_libraryId: string, syncId: string, relativePath: string) {
    this.calls.push(`relocate:${syncId}:${relativePath}`);
    const existing = this.assets.get(syncId);
    if (existing) existing.relativePath = relativePath;
  }

  async applySyncRecycle(_libraryId: string, syncId: string) {
    this.calls.push(`recycle:${syncId}`);
    this.assets.delete(syncId);
  }

  async applySyncConflictCopy(_libraryId: string, _relativePath: string, _body: Buffer, conflictName: string) {
    const syncId = `copy-${conflictName}`;
    this.conflictCopies.push({ syncId, name: conflictName });
    return { syncId, contentHash: `hash-copy-${conflictName}`, size: _body.length };
  }

  async readSyncManifestCache(libraryId: string) {
    return this.cache.get(libraryId) ?? null;
  }

  async writeSyncManifestCache(libraryId: string, manifestJson: string) {
    this.cache.set(libraryId, manifestJson);
  }

  async readLocalAssetContent(_libraryId: string, syncId: string) {
    const asset = this.assets.get(syncId);
    if (!asset) throw new Error(`missing local ${syncId}`);
    return asset.body;
  }
}

const root: SyncRootConfig = { id: 'root-1', baseUrl: 'https://mock/' };

describe('SyncEngine end-to-end (Serpent-xffq)', () => {
  it('counts originals, old-id cleanup and metadata separately without changing overall progress', async () => {
    const driver = new MemoryDriver();
    const library = new FakeLibrary();
    const events: SyncProgressBreakdown[] = [];
    const engine = new SyncEngine(library, {
      deviceId: 'dev-a',
      onProgress: (filesDone, filesTotal, bytesDone, bytesTotal, breakdown) => {
        const event = parseSyncProgressEvent({
          type: 'sync.progress', libraryId: 'lib-1', phase: 'run',
          filesDone, filesTotal, bytesDone, bytesTotal, breakdown,
        });
        expect(event.breakdown).toEqual(breakdown);
        const { originals, metadata, maintenance } = breakdown;
        expect(originals.total + metadata.total + maintenance.total).toBe(filesTotal);
        expect(originals.done + metadata.done + maintenance.done).toBe(filesDone);
        events.push(breakdown);
      },
    });
    engine.buildDriver = () => driver;
    library.assets.set('old', { syncId: 'old', relativePath: '0.png', body: Buffer.from('old') });
    await engine.syncOnce('lib-1', root);
    library.assets.clear();
    events.length = 0;
    for (const syncId of ['0', '1']) {
      library.assets.set(syncId, {
        syncId, relativePath: `${syncId}.png`, body: Buffer.from(syncId),
        metadata: { tags: [], description: null, favorite: false, rating: 0 },
      });
    }
    await engine.syncOnce('lib-1', root);
    expect(events[0]).toEqual({
      current: 'originals',
      originals: { done: 0, total: 2 },
      metadata: { done: 0, total: 2 },
      maintenance: { done: 0, total: 1 },
    });
    expect(events.some(e => e.current === 'maintenance' && e.originals.done === 2)).toBe(true);
    expect(events.some(e => e.current === 'metadata' && e.maintenance.done === 1 && !e.metadata.done)).toBe(true);
    expect(events.at(-1)).toMatchObject({ current: 'finalizing', metadata: { done: 2 } });
  });

  it('retries a failed media PUT even when metadata can be written, without re-uploading other assets', async () => {
    const driver = new MemoryDriver();
    const library = new FakeLibrary();
    const progress: SyncProgressBreakdown[] = [];
    const engine = new SyncEngine(library, {
      deviceId: 'dev-a',
      onProgress: (_done, _total, _bytes, _size, breakdown) => progress.push(breakdown),
    });
    engine.buildDriver = () => driver;
    library.assets.set('ok', { syncId: 'ok', relativePath: 'ok.png', body: Buffer.from('ok') });
    library.assets.set('bad', {
      syncId: 'bad', relativePath: 'bad.png', body: Buffer.from('retry'),
      metadata: { tags: ['photo'], description: null, favorite: false, rating: 0 },
    });
    const write = driver.write.bind(driver);
    driver.write = async (name, body, options) => {
      if (name.endsWith('/assets/bad.png')) throw new Error('simulated PUT failure');
      return write(name, body, options);
    };

    await expect(engine.syncOnce('lib-1', root)).rejects.toMatchObject({ code: 'PARTIAL_SYNC' });
    // Processed counts include the failed PUT and its skipped metadata, never a success signal.
    expect(progress.at(-1)).toMatchObject({
      originals: { done: 2, total: 2 }, metadata: { done: 1, total: 1 },
    });
    const cached = JSON.parse((await library.readSyncManifestCache('lib-1'))!);
    const remote = JSON.parse(driver.files.get('参考库/manifest.json')!.toString());
    expect(Object.keys(cached.entries)).toEqual(['ok']);
    expect(remote.entries).toEqual(cached.entries);
    expect(driver.files.has('参考库/metadata/entries/bad.json')).toBe(false);
    expect(driver.files.has('参考库/assets/bad.png')).toBe(false);

    driver.write = write;
    expect((await engine.syncOnce('lib-1', root)).report.uploads).toBe(2);
    expect(driver.files.get('参考库/assets/bad.png')?.toString()).toBe('retry');
    expect(driver.files.has('参考库/metadata/entries/bad.json')).toBe(true);
    expect((await engine.syncOnce('lib-1', root)).report.uploads).toBe(0);
  });

  it('performs a first full upload and persists the manifest', async () => {
    const driver = new MemoryDriver();
    const library = new FakeLibrary();
    library.assets.set('s1', { syncId: 's1', relativePath: 'dir/a.png', body: Buffer.from('aaa') });
    library.assets.set('s2', { syncId: 's2', relativePath: 'b.png', body: Buffer.from('bbb') });
    const engine = new SyncEngine(library, { deviceId: 'dev-a' });
    engine.buildDriver = () => driver;

    const outcome = await engine.syncOnce('lib-1', root);
    expect(outcome.report.uploads).toBe(2);
    expect(driver.files.get('参考库/assets/dir/a.png')?.toString()).toBe('aaa');
    expect(driver.files.get('参考库/manifest.json')).toBeTruthy();
    expect(await library.readSyncManifestCache('lib-1')).toBeTruthy();
    expect(outcome.conflicts).toEqual([]);
  });

  it('keeps the new remote file when retiring a cached id after reimport at the same path', async () => {
    const driver = new MemoryDriver();
    const library = new FakeLibrary();
    const engine = new SyncEngine(library, { deviceId: 'dev-a' });
    engine.buildDriver = () => driver;
    const relativePath = 'dir/again.png';
    library.assets.set('old', { syncId: 'old', relativePath, body: Buffer.from('before') });
    await engine.syncOnce('lib-1', root);

    library.assets.delete('old');
    library.assets.set('new', { syncId: 'new', relativePath, body: Buffer.from('after') });
    const result = await engine.syncOnce('lib-1', root);
    expect(driver.files.get('参考库/assets/dir/again.png')?.toString()).toBe('after');
    expect(result.report.remoteDeletes).toBe(0);
    expect(Object.keys(result.manifest.entries)).toEqual(['new']);
    expect(driver.files.has('参考库/trash/old.json')).toBe(true);
    expect((await engine.syncOnce('lib-1', root)).report.uploads).toBe(0);
  });

  it('redownloads a previously synced asset whose local file disappeared', async () => {
    const driver = new MemoryDriver();
    const library = new FakeLibrary();
    library.assets.set('s1', { syncId: 's1', relativePath: 'dir/a.png', body: Buffer.from('aaa') });
    const engine = new SyncEngine(library, { deviceId: 'dev-a' });
    engine.buildDriver = () => driver;

    await engine.syncOnce('lib-1', root);
    library.missingSyncIds = ['s1'];
    const outcome = await engine.syncOnce('lib-1', root);

    expect(outcome.report.remoteDeletes).toBe(0);
    expect(outcome.report.localRecycles).toBe(0);
    expect(outcome.report.downloads).toBe(1);
    expect(library.assets.get('s1')?.body.toString()).toBe('aaa');
    expect(driver.files.get('参考库/assets/dir/a.png')?.toString()).toBe('aaa');
    expect(library.missingSyncIds).toEqual([]);
  });

  it('downloads remote assets onto a fresh device', async () => {
    const driver = new MemoryDriver();
    driver.files.set('参考库/assets/a.png', Buffer.from('remote-content'));
    driver.files.set('参考库/manifest.json', Buffer.from(JSON.stringify({
      formatVersion: 1,
      libraryId: 'lib-1',
      displayName: '参考库',
      directoryName: '参考库',
      entries: {
        r1: {
          path: 'a.png', contentHash: 'hash-remote', size: 14, version: 1,
          deviceId: 'dev-b', modifiedAt: '2026-08-15T10:00:00Z', metadataVersion: 1,
        },
      },
    })));
    const library = new FakeLibrary();
    const engine = new SyncEngine(library, { deviceId: 'dev-a' });
    engine.buildDriver = () => driver;

    const outcome = await engine.syncOnce('lib-1', root);
    expect(outcome.report.downloads).toBe(1);
    expect(library.assets.get('r1')?.body.toString()).toBe('remote-content');
  });

  it.each(['local', 'remote'])('counts both versions once when the %s copy wins a conflict', async (winner) => {
    const driver = new MemoryDriver();
    // 远端版本与本地不同。
    driver.files.set('参考库/assets/a.png', Buffer.from('remote-version'));
    driver.files.set('参考库/manifest.json', Buffer.from(JSON.stringify({
      formatVersion: 1,
      libraryId: 'lib-1',
      displayName: '参考库',
      directoryName: '参考库',
      entries: {
        s1: {
          path: 'a.png', contentHash: 'hash-remote', size: 14, version: 2,
          deviceId: 'dev-b', modifiedAt: '2026-08-15T12:00:00Z', metadataVersion: 1,
        },
      },
    })));
    const library = new FakeLibrary();
    library.assets.set('s1', { syncId: 's1', relativePath: 'a.png', body: Buffer.from('local-new') });
    // 双端都修改了内容，通过版本号分别覆盖两种冲突结果。
    await library.writeSyncManifestCache('lib-1', JSON.stringify({
      formatVersion: 1,
      libraryId: 'lib-1',
      displayName: '参考库',
      directoryName: '参考库',
      entries: {
        s1: {
          path: 'a.png', contentHash: 'hash-1', size: 10, version: winner === 'local' ? 3 : 1,
          deviceId: 'dev-a', modifiedAt: '2026-08-15T10:00:00Z', metadataVersion: 1,
        },
      },
    }));
    const bytes: number[][] = [];
    const engine = new SyncEngine(library, {
      deviceId: 'dev-a',
      onProgress: (_done, _total, processed, total) => bytes.push([processed, total]),
    });
    engine.buildDriver = () => driver;

    const outcome = await engine.syncOnce('lib-1', root);
    expect(bytes.at(-1)).toEqual([23, 23]);
    expect(driver.files.get('参考库/assets/a.png')?.toString()).toBe(winner === 'local' ? 'local-new' : 'remote-version');
    expect(outcome.report.conflicts).toBe(1);
    expect(outcome.conflicts).toHaveLength(1);
    expect(library.conflictCopies).toHaveLength(1);
  });

  it('rejects servers without content transfer', async () => {
    const driver = new MemoryDriver();
    driver.contentTransfer = false;
    const library = new FakeLibrary();
    const engine = new SyncEngine(library, { deviceId: 'dev-a' });
    engine.buildDriver = () => driver;
    await expect(engine.syncOnce('lib-1', root)).rejects.toThrow(/无法用于同步/);
  });

  it('propagates local deletion as remote delete + tombstone', async () => {
    const driver = new MemoryDriver();
    driver.files.set('参考库/assets/a.png', Buffer.from('x'));
    driver.files.set('参考库/manifest.json', Buffer.from(JSON.stringify({
      formatVersion: 1,
      libraryId: 'lib-1',
      displayName: '参考库',
      directoryName: '参考库',
      entries: {
        s1: {
          path: 'a.png', contentHash: 'hash-x', size: 1, version: 1,
          deviceId: 'dev-a', modifiedAt: '2026-08-15T10:00:00Z', metadataVersion: 1,
        },
      },
    })));
    const library = new FakeLibrary();
    // 本地缓存里有过 s1（表示上次同步后本地删了）。
    await library.writeSyncManifestCache('lib-1', JSON.stringify({
      formatVersion: 1,
      libraryId: 'lib-1',
      displayName: '参考库',
      directoryName: '参考库',
      entries: {
        s1: {
          path: 'a.png', contentHash: 'hash-x', size: 1, version: 1,
          deviceId: 'dev-a', modifiedAt: '2026-08-15T10:00:00Z', metadataVersion: 1,
        },
      },
    }));
    const engine = new SyncEngine(library, { deviceId: 'dev-a' });
    engine.buildDriver = () => driver;

    const outcome = await engine.syncOnce('lib-1', root);
    expect(outcome.report.remoteDeletes).toBe(1);
    expect(driver.files.has('参考库/assets/a.png')).toBe(false);
    expect(driver.files.has('参考库/trash/s1.json')).toBe(true);
  });

  it('preview does not write anything', async () => {
    const driver = new MemoryDriver();
    const library = new FakeLibrary();
    library.assets.set('s1', { syncId: 's1', relativePath: 'a.png', body: Buffer.from('a') });
    const engine = new SyncEngine(library, { deviceId: 'dev-a' });
    engine.buildDriver = () => driver;

    const report = await engine.previewSync('lib-1', root);
    expect(report.uploads).toBe(1);
    expect(driver.files.size).toBe(0);
  });

  it('pollRemoteChange reports no change when remote matches the local cache (auto-sync)', async () => {
    const driver = new MemoryDriver();
    driver.files.set('参考库/manifest.json', Buffer.from(JSON.stringify({
      formatVersion: 1,
      libraryId: 'lib-1',
      displayName: '参考库',
      directoryName: '参考库',
      entries: {
        s1: {
          path: 'a.png', contentHash: 'hash-x', size: 1, version: 2,
          deviceId: 'dev-b', modifiedAt: '2026-08-15T12:00:00Z', metadataVersion: 1,
        },
      },
    })));
    const library = new FakeLibrary();
    // 本地缓存与远端一致 → 无需同步。
    await library.writeSyncManifestCache('lib-1', JSON.stringify({
      formatVersion: 1,
      libraryId: 'lib-1',
      displayName: '参考库',
      directoryName: '参考库',
      entries: {
        s1: {
          path: 'a.png', contentHash: 'hash-x', size: 1, version: 2,
          deviceId: 'dev-b', modifiedAt: '2026-08-15T12:00:00Z', metadataVersion: 1,
        },
      },
    }));
    const engine = new SyncEngine(library, { deviceId: 'dev-a' });
    engine.buildDriver = () => driver;
    const pollRoot: SyncRootConfig = { id: 'root-1', baseUrl: 'https://mock/', directoryName: '参考库' };

    await expect(engine.pollRemoteChange('lib-1', pollRoot)).resolves.toBe(false);
  });

  it('pollRemoteChange reports change when only metadataHash advanced', async () => {
    const driver = new MemoryDriver();
    driver.files.set('参考库/manifest.json', Buffer.from(JSON.stringify({
      formatVersion: 1,
      libraryId: 'lib-1',
      displayName: '参考库',
      directoryName: '参考库',
      entries: {
        s1: {
          path: 'a.png', contentHash: 'hash-x', size: 1, version: 2,
          deviceId: 'dev-b', modifiedAt: '2026-08-15T12:00:00Z', metadataVersion: 3,
          metadataHash: 'hash-meta-new',
        },
      },
    })));
    const library = new FakeLibrary();
    await library.writeSyncManifestCache('lib-1', JSON.stringify({
      formatVersion: 1,
      libraryId: 'lib-1',
      displayName: '参考库',
      directoryName: '参考库',
      entries: {
        s1: {
          path: 'a.png', contentHash: 'hash-x', size: 1, version: 2,
          deviceId: 'dev-b', modifiedAt: '2026-08-15T12:00:00Z', metadataVersion: 3,
          metadataHash: 'hash-meta-old',
        },
      },
    }));
    const engine = new SyncEngine(library, { deviceId: 'dev-a' });
    engine.buildDriver = () => driver;
    const pollRoot: SyncRootConfig = { id: 'root-1', baseUrl: 'https://mock/', directoryName: '参考库' };
    await expect(engine.pollRemoteChange('lib-1', pollRoot)).resolves.toBe(true);
  });

  it('pollRemoteChange reports change when remote advanced or local cache is missing (auto-sync)', async () => {
    const driver = new MemoryDriver();
    driver.files.set('参考库/manifest.json', Buffer.from(JSON.stringify({
      formatVersion: 1,
      libraryId: 'lib-1',
      displayName: '参考库',
      directoryName: '参考库',
      entries: {
        s1: {
          path: 'a.png', contentHash: 'hash-new', size: 2, version: 3,
          deviceId: 'dev-b', modifiedAt: '2026-08-15T13:00:00Z', metadataVersion: 1,
        },
      },
    })));
    const library = new FakeLibrary();
    // 本地缓存仍是旧版本 → 需要同步。
    await library.writeSyncManifestCache('lib-1', JSON.stringify({
      formatVersion: 1,
      libraryId: 'lib-1',
      displayName: '参考库',
      directoryName: '参考库',
      entries: {
        s1: {
          path: 'a.png', contentHash: 'hash-x', size: 1, version: 2,
          deviceId: 'dev-b', modifiedAt: '2026-08-15T12:00:00Z', metadataVersion: 1,
        },
      },
    }));
    const engine = new SyncEngine(library, { deviceId: 'dev-a' });
    engine.buildDriver = () => driver;
    const pollRoot: SyncRootConfig = { id: 'root-1', baseUrl: 'https://mock/', directoryName: '参考库' };
    await expect(engine.pollRemoteChange('lib-1', pollRoot)).resolves.toBe(true);

    // 无本地缓存 → 需要同步。
    const fresh = new FakeLibrary();
    const freshEngine = new SyncEngine(fresh, { deviceId: 'dev-a' });
    freshEngine.buildDriver = () => driver;
    await expect(freshEngine.pollRemoteChange('lib-1', pollRoot)).resolves.toBe(true);

    // 远端无 manifest → 需要同步（首次初始化）。
    const emptyDriver = new MemoryDriver();
    const emptyLibrary = new FakeLibrary();
    const emptyEngine = new SyncEngine(emptyLibrary, { deviceId: 'dev-a' });
    emptyEngine.buildDriver = () => emptyDriver;
    await expect(emptyEngine.pollRemoteChange('lib-1', root)).resolves.toBe(true);
  });

  it('reports byte progress for uploads and downloads (Serpent-bfsb 后续)', async () => {
    const driver = new MemoryDriver();
    const library = new FakeLibrary();
    library.assets.set('s1', { syncId: 's1', relativePath: 'a.png', body: Buffer.from('aaaa') });
    const progress: Array<{ done: number; total: number; bytesDone: number; bytesTotal: number }> = [];
    const engine = new SyncEngine(library, {
      deviceId: 'dev-a',
      onProgress: (done, total, bytesDone, bytesTotal) => {
        progress.push({ done, total, bytesDone, bytesTotal });
      },
    });
    engine.buildDriver = () => driver;

    await engine.syncOnce('lib-1', root);
    expect(progress.length).toBeGreaterThan(0);
    const last = progress.at(-1)!;
    expect(last.done).toBe(last.total);
    // 上传 4 字节（1 个文件）。
    expect(last.bytesDone).toBe(4);
    expect(last.bytesTotal).toBe(4);
  });

  it('reports progress for metadata-only uploads so the UI can show a sync toast', async () => {
    const driver = new MemoryDriver();
    const library = new FakeLibrary();
    library.assets.set('s1', { syncId: 's1', relativePath: 'a.png', body: Buffer.from('aaaa') });
    const engine = new SyncEngine(library, { deviceId: 'dev-a' });
    engine.buildDriver = () => driver;
    await engine.syncOnce('lib-1', root);

    library.assets.get('s1')!.metadata = {
      tags: ['角色'],
      description: '主角设定',
      rating: 4,
      favorite: false,
    };
    const progress: Array<{ done: number; total: number }> = [];
    const metaEngine = new SyncEngine(library, {
      deviceId: 'dev-a',
      onProgress: (done, total, _bytes, _size, breakdown) => {
        expect(breakdown.originals.total).toBe(0);
        expect(breakdown.metadata).toEqual({ done, total });
        progress.push({ done, total });
      },
    });
    metaEngine.buildDriver = () => driver;
    const outcome = await metaEngine.syncOnce('lib-1', root);
    expect(progress[0]).toEqual({ done: 0, total: 1 });
    expect(progress.at(-1)).toEqual({ done: 1, total: 1 });
    expect(outcome.report.uploads).toBe(1);
    expect([...driver.files.keys()].some((key) => key.includes('metadata/entries/s1.json'))).toBe(true);
  });

  it('moves a remote file when only the local folder path changed (Serpent-038ecf)', async () => {
    const driver = new MemoryDriver();
    const library = new FakeLibrary();
    library.assets.set('s1', { syncId: 's1', relativePath: 'cd.png', body: Buffer.from('cover') });
    const engine = new SyncEngine(library, { deviceId: 'dev-a' });
    engine.buildDriver = () => driver;

    await engine.syncOnce('lib-1', root);
    expect(driver.files.get('参考库/assets/cd.png')?.toString()).toBe('cover');

    library.assets.get('s1')!.relativePath = '2D/cd.png';
    const outcome = await engine.syncOnce('lib-1', root);
    expect(outcome.report.uploads).toBe(1);
    expect(driver.files.get('参考库/assets/2D/cd.png')?.toString()).toBe('cover');
    expect(driver.files.has('参考库/assets/cd.png')).toBe(false);
  });

  it('keeps the remote library identity when a second device syncs', async () => {
    const driver = new MemoryDriver();
    driver.files.set('参考库/manifest.json', Buffer.from(JSON.stringify({
      formatVersion: 1,
      libraryId: 'lib-a',
      displayName: 'A 库',
      directoryName: 'A库',
      entries: {
        s1: {
          path: 'a.png', contentHash: 'hash-aaa', size: 3, version: 1,
          deviceId: 'dev-a', modifiedAt: '2026-08-15T10:00:00Z', metadataVersion: 1,
        },
      },
    })));
    driver.files.set('参考库/assets/a.png', Buffer.from('aaa'));
    const library = new FakeLibrary();
    const engine = new SyncEngine(library, { deviceId: 'dev-b' });
    engine.buildDriver = () => driver;

    await engine.syncOnce('lib-b', root);
    const written = JSON.parse(driver.files.get('参考库/manifest.json')!.toString('utf-8')) as {
      libraryId: string;
      displayName: string;
    };
    expect(written.libraryId).toBe('lib-a');
    expect(written.displayName).toBe('A 库');
  });
});
