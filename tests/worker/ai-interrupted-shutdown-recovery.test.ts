import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  rmSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { deflateSync } from 'node:zlib';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_AI_ANALYSIS_SETTINGS } from '../../src/shared/ai-analysis-settings';
import { AiJobAbortRegistry } from '../../src/worker/ai/job-abort-registry';
import { ProviderConcurrencyLimiter } from '../../src/worker/ai/provider-concurrency-limiter';
import { executeAiWorkerCommand, type AiRuntime } from '../../src/worker/handlers/ai';
import { LibraryService } from '../../src/worker/library-service';
import { importNoConflict } from './import-no-conflict';

const require = createRequire(import.meta.url);

interface RawSqliteDb {
  close(): void;
  exec(sql: string): void;
  pragma(source: string, options?: { simple?: boolean }): unknown;
  prepare(source: string): {
    all(...parameters: unknown[]): unknown[];
    get(...parameters: unknown[]): unknown;
    run(...parameters: unknown[]): { changes: number };
  };
}

const Database = require('better-sqlite3') as new (
  filename: string,
  options?: { readonly?: boolean },
) => RawSqliteDb;

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i]!;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeAndData = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typeAndData), 0);
  return Buffer.concat([len, typeAndData, crc]);
}

function uniquePng(seed: number): Buffer {
  const width = 4;
  const height = 4;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const rawRows: Buffer[] = [];
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width * 3);
    row[0] = 0;
    for (let x = 0; x < width; x++) {
      const offset = 1 + x * 3;
      row[offset] = (seed * 37 + x * 17 + y * 11) & 0xff;
      row[offset + 1] = (seed * 73 + x * 29 + 40) & 0xff;
      row[offset + 2] = (seed * 113 + y * 43 + 90) & 0xff;
    }
    rawRows.push(row);
  }
  const idat = deflateSync(Buffer.concat(rawRows));
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

const roots: string[] = [];
const services: LibraryService[] = [];

function temporaryRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'serpent-ai-shutdown-recovery-'));
  roots.push(root);
  return root;
}

function newService(): LibraryService {
  const service = new LibraryService();
  services.push(service);
  return service;
}

function dbFilePath(libraryPath: string): string {
  return path.join(libraryPath, '.serpent', 'library.db');
}

afterEach(async () => {
  vi.restoreAllMocks();
  for (const service of services.splice(0)) {
    try {
      await service.closeAllAsync();
    } catch {
      service.closeAll();
    }
  }
  for (const root of roots.splice(0)) {
    rmSync(root, { force: true, recursive: true });
  }
});

describe('interrupted AI analysis shutdown & self-healing library reopen (Issue #113)', () => {
  it('aborts and drains ai.process-queue immediately on shutdown without claiming subsequent jobs or corrupting reopen', async () => {
    const root = temporaryRoot();
    const service = newService();
    const created = service.createLibrary({
      displayName: 'Ollama Batch Quit',
      selectedParentPath: root,
    });

    const names = ['alpha.png', 'bravo.png', 'charlie.png', 'delta.png', 'echo.png'];
    const assetIds: string[] = [];
    for (let i = 0; i < names.length; i++) {
      const file = path.join(root, names[i]!);
      writeFileSync(file, uniquePng(i + 1));
      const imported = await Promise.resolve(
        importNoConflict(service, created.libraryId, file),
      );
      assetIds.push(imported.assets[0]!.assetId);
    }

    // Complete AI analysis + human metadata on asset 0 before starting batch on 1..4.
    const collection = service.createCollection({
      libraryId: created.libraryId,
      name: '精选摄影',
    });
    service.addCollectionAssets({
      libraryId: created.libraryId,
      collectionId: collection.collectionId,
      assetIds: [assetIds[0]!, assetIds[1]!],
    });
    const humanTag = service.createTag({
      libraryId: created.libraryId,
      name: '人像外拍',
    });
    service.assignTags({
      libraryId: created.libraryId,
      assetIds: [assetIds[0]!],
      tagIds: [humanTag.tagId],
    });
    service.writeAiAnalysisResult({
      libraryId: created.libraryId,
      assetId: assetIds[0]!,
      description: '傍晚暖光海边胶片人像',
      tags: ['海边', '胶片感'],
      rating: 5,
      modelId: 'qwen2.5vl:7b',
      modelVersion: 'qwen2.5vl:7b',
      enabledFields: { description: true, tags: true, rating: true },
    });

    const enqueued = service.enqueueAiAnalysisJobs({
      libraryId: created.libraryId,
      assetIds: assetIds.slice(1),
      forceExisting: true,
    });
    expect(enqueued.enqueued).toBe(4);

    let fetchCalls = 0;
    let notifyInFlight!: () => void;
    const inFlightReached = new Promise<void>((resolve) => {
      notifyInFlight = resolve;
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(((_url, init) => {
      fetchCalls += 1;
      notifyInFlight();
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        const onAbort = () => {
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        };
        if (signal?.aborted) {
          onAbort();
          return;
        }
        signal?.addEventListener('abort', onAbort, { once: true });
      });
    }) as typeof globalThis.fetch);

    const aiJobAbortRegistry = new AiJobAbortRegistry();
    const aiProcessBatchAbortControllers = new Map<string, AbortController>();
    const claimSpy = vi.spyOn(service, 'claimNextAiJob');

    const runtime: AiRuntime = {
      analysisControls: new Map(),
      publishAiProgress: vi.fn(),
      aiJobAbortRegistry,
      providerConcurrencyLimiter: new ProviderConcurrencyLimiter(1),
      aiProcessBatchAbortControllers,
      parentPort: undefined,
      runWithoutAdmission: async (_requestId, work) => work(),
    };

    const batchPromise = executeAiWorkerCommand(
      service,
      {
        requestId: 'batch-ollama-1',
        command: {
          type: 'ai.process-queue',
          libraryId: created.libraryId,
          apiFormat: 'openai_chat',
          model: 'qwen2.5vl:7b',
          apiKey: 'ollama',
          baseUrl: 'http://127.0.0.1:11434/v1',
          enabledFields: { description: true, tags: true, rating: true },
          analysisSettings: DEFAULT_AI_ANALYSIS_SETTINGS,
          languages: ['zh-CN'],
          concurrencyLimit: 1,
          requestTimeoutMs: 60_000,
          maxAttempts: 3,
          maxJobs: 4,
        },
      },
      runtime,
    );

    await inFlightReached;
    expect(fetchCalls).toBe(1);
    expect(claimSpy).toHaveBeenCalledTimes(1);

    // Simulate Worker shutdown while Ollama inference is mid-flight:
    aiJobAbortRegistry.abortAll();
    await aiJobAbortRegistry.drain(undefined, 1_500);

    // Neither a second job claim nor a second provider request may fire!
    expect(claimSpy).toHaveBeenCalledTimes(1);
    expect(fetchCalls).toBe(1);

    await service.closeAllAsync();
    const batchOutcome = await batchPromise;
    expect(batchOutcome).toMatchObject({
      ok: true,
      type: 'ai.jobs.processed',
      processed: 1,
    });

    // Reopen must succeed cleanly with zero recovery loss and all prior work intact.
    const reopenedService = newService();
    const reopened = reopenedService.openLibrary(created.libraryPath);
    expect(reopened.libraryId).toBe(created.libraryId);
    expect(reopened.recovery).toBeUndefined();
    expect(reopenedService.getAiContent(reopened.libraryId, assetIds[0]!)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ fieldName: 'description', value: '傍晚暖光海边胶片人像' }),
        expect.objectContaining({ fieldName: 'rating', value: '5' }),
      ]),
    );
    expect(reopenedService.listAiTagNames(reopened.libraryId, assetIds[0]!)).toEqual(
      expect.arrayContaining(['海边', '胶片感']),
    );
    expect(
      reopenedService.searchAssets({
        libraryId: reopened.libraryId,
        query: { clauses: [{ field: null, values: ['胶片人像'], exclude: false }] },
        limit: 10,
      }).items.map((item) => item.assetId),
    ).toEqual([assetIds[0]!]);
  });

  it('self-heals desynchronized FTS5 asset_search virtual table on reopen and live writes without losing metadata', async () => {
    const root = temporaryRoot();
    const service = newService();
    const created = service.createLibrary({
      displayName: 'FTS5 Desync Recovery',
      selectedParentPath: root,
    });

    const file1 = path.join(root, 'kyoto-autumn.png');
    const file2 = path.join(root, 'arashiyama.png');
    writeFileSync(file1, uniquePng(11));
    writeFileSync(file2, uniquePng(12));
    const asset1 = (await Promise.resolve(importNoConflict(service, created.libraryId, file1)))
      .assets[0]!.assetId;
    const asset2 = (await Promise.resolve(importNoConflict(service, created.libraryId, file2)))
      .assets[0]!.assetId;

    service.writeAiAnalysisResult({
      libraryId: created.libraryId,
      assetId: asset1,
      description: '京都红叶秋日庭院风景',
      tags: ['京都', '红叶'],
      rating: 4,
      modelId: 'qwen2.5vl:7b',
      modelVersion: 'qwen2.5vl:7b',
      enabledFields: { description: true, tags: true, rating: true },
    });
    const enq = service.enqueueAiAnalysisJobs({
      libraryId: created.libraryId,
      assetIds: [asset2],
      forceExisting: true,
    });
    expect(service.claimNextAiJob(created.libraryId)?.jobId).toBe(enq.jobIds[0]);
    service.closeAll();

    // Simulate ungraceful exit + FTS5 external-content desynchronization (with zero backups!).
    const rawDb = new Database(dbFilePath(created.libraryPath));
    rawDb.prepare("UPDATE jobs SET status = 'running' WHERE job_id = ?").run(enq.jobIds[0]);
    rawDb.exec(`
      DROP TRIGGER asset_search_index_au;
      UPDATE asset_search_index
         SET description = 'tampered_without_fts_trigger', tags = 'corrupt_fts_state'
       WHERE asset_id = '${asset1}';
      CREATE TRIGGER asset_search_index_au AFTER UPDATE ON asset_search_index BEGIN
        INSERT INTO asset_search(asset_search, rowid, filename, tags, description, source_url, author, folder_path, metadata_text)
        VALUES ('delete', old.rowid, old.filename, old.tags, old.description,
                old.source_url, old.author, old.folder_path, old.metadata_text);
        INSERT INTO asset_search(rowid, filename, tags, description, source_url, author, folder_path, metadata_text)
        VALUES (new.rowid, new.filename, new.tags, new.description,
                new.source_url, new.author, new.folder_path, new.metadata_text);
      END;
    `);
    rawDb.close();

    // Also drop OS junk & stale backup temp into .serpent to verify startup tolerates them.
    mkdirSync(path.join(created.libraryPath, '.serpent', 'operations'), { recursive: true });
    writeFileSync(path.join(created.libraryPath, '.serpent', 'operations', 'Thumbs.db'), 'junk');
    mkdirSync(path.join(created.libraryPath, '.serpent', 'backups'), { recursive: true });
    writeFileSync(
      path.join(created.libraryPath, '.serpent', 'backups', '.library.db.tmp'),
      'partial-backup',
    );

    const reopenedService = newService();
    const reopened = reopenedService.openLibrary(created.libraryPath);
    expect(reopened.libraryId).toBe(created.libraryId);
    expect(reopened.recovery).toBeUndefined();

    expect(() =>
      reopenedService.writeAiAnalysisResult({
        libraryId: reopened.libraryId,
        assetId: asset1,
        description: '京都岚山竹林清晨阳光',
        tags: ['京都', '竹林'],
        rating: 5,
        modelId: 'qwen2.5vl:7b',
        modelVersion: 'qwen2.5vl:7b',
        enabledFields: { description: true, tags: true, rating: true },
      }),
    ).not.toThrow();

    expect(
      reopenedService.searchAssets({
        libraryId: reopened.libraryId,
        query: { clauses: [{ field: null, values: ['岚山竹林'], exclude: false }] },
        limit: 10,
      }).items.map((item) => item.assetId),
    ).toEqual([asset1]);
    expect(reopenedService.getAiJobStatus(reopened.libraryId).queued).toBe(1);
  });

  it('repairs corrupted secondary indexes in place when quick_check(1) alone would have locked out openLibrary', async () => {
    const root = temporaryRoot();
    const service = newService();
    const created = service.createLibrary({
      displayName: 'Index Repair Library',
      selectedParentPath: root,
    });

    const file = path.join(root, 'portrait.png');
    writeFileSync(file, uniquePng(21));
    const asset = (await Promise.resolve(importNoConflict(service, created.libraryId, file)))
      .assets[0]!;
    const tag = service.createTag({ libraryId: created.libraryId, name: '商业修图' });
    service.assignTags({
      libraryId: created.libraryId,
      assetIds: [asset.assetId],
      tagIds: [tag.tagId],
    });
    service.setAssetsRating({
      libraryId: created.libraryId,
      assetIds: [asset.assetId],
      rating: 5,
    });
    const enq = service.enqueueAiAnalysisJobs({
      libraryId: created.libraryId,
      assetIds: [asset.assetId],
      forceExisting: true,
    });
    service.closeAll();

    // Corrupt the root page of `jobs_library_status_priority` index on disk while leaving
    // table B-trees intact, and set the AI job to `running` so startup recovery touches `jobs`.
    const primary = dbFilePath(created.libraryPath);
    const rawDb = new Database(primary);
    rawDb.pragma('journal_mode = DELETE');
    rawDb.prepare("UPDATE jobs SET status = 'running' WHERE job_id = ?").run(enq.jobIds[0]);
    const pageSize = Number(rawDb.pragma('page_size', { simple: true }));
    const idxRow = rawDb
      .prepare(
        "SELECT rootpage FROM sqlite_master WHERE type = 'index' AND name = 'jobs_library_status_priority'",
      )
      .get() as { rootpage: number };
    rawDb.close();

    const fd = openSync(primary, 'r+');
    try {
      const corruptBytes = Buffer.alloc(128, 0xff);
      writeSync(fd, corruptBytes, 0, corruptBytes.length, (idxRow.rootpage - 1) * pageSize);
    } finally {
      closeSync(fd);
    }

    const reopenedService = newService();
    const reopened = reopenedService.openLibrary(created.libraryPath);
    expect(reopened.libraryId).toBe(created.libraryId);
    // In-place REINDEX repairs the index with zero metadata loss (no destructive rescue!).
    expect(reopened.recovery).toBeUndefined();

    const meta = reopenedService.getAssetMetadata({
      libraryId: reopened.libraryId,
      assetId: asset.assetId,
    });
    expect(meta.rating).toBe(5);
    expect(meta.tags.map((t) => t.name)).toEqual(['商业修图']);
    expect(reopenedService.getAiJobStatus(reopened.libraryId).queued).toBe(1);
  });

  it('salvages all user collections, tags, ratings, descriptions, and AI results when jobs table B-tree is damaged and backups are missing or stale', async () => {
    const root = temporaryRoot();
    const service = newService();
    const created = service.createLibrary({
      displayName: 'Multi-Day Album Work',
      selectedParentPath: root,
    });

    // Day-1 backup taken right after empty library creation (simulating a stale 23h-old backup).
    await service.createDatabaseBackup(created.libraryId);

    // User subsequently spends days importing photos, organizing folders/collections, tagging, and running AI analysis.
    const folder = service.createManagedFolder({
      libraryId: created.libraryId,
      name: '2026旅拍精选',
    });
    const file = path.join(root, 'kyoto-night.png');
    writeFileSync(file, uniquePng(31));
    const asset = (await Promise.resolve(importNoConflict(service, created.libraryId, file)))
      .assets[0]!;
    service.moveAssets({
      libraryId: created.libraryId,
      assetIds: [asset.assetId],
      targetFolderId: folder.folderId,
    });
    const collection = service.createCollection({
      libraryId: created.libraryId,
      name: '年度最佳作品',
    });
    service.addCollectionAssets({
      libraryId: created.libraryId,
      collectionId: collection.collectionId,
      assetIds: [asset.assetId],
    });
    const humanTag = service.createTag({
      libraryId: created.libraryId,
      name: '夜景街拍',
    });
    service.assignTags({
      libraryId: created.libraryId,
      assetIds: [asset.assetId],
      tagIds: [humanTag.tagId],
    });
    const currentMeta = service.getAssetMetadata({
      libraryId: created.libraryId,
      assetId: asset.assetId,
    });
    service.setAssetMetadata({
      libraryId: created.libraryId,
      assetId: asset.assetId,
      expectedVersion: currentMeta.entityVersion,
      description: '手动记录：花见小路雨后夜景',
      rating: 5,
      favorite: true,
    });
    service.writeAiAnalysisResult({
      libraryId: created.libraryId,
      assetId: asset.assetId,
      description: '雨夜石板路灯笼倒影',
      tags: ['雨夜', '灯笼'],
      rating: 4,
      modelId: 'qwen2.5vl:7b',
      modelVersion: 'qwen2.5vl:7b',
      enabledFields: { description: true, tags: true, rating: true },
    });
    service.enqueueAiAnalysisJobs({
      libraryId: created.libraryId,
      assetIds: [asset.assetId],
      forceExisting: true,
    });
    service.closeAll();

    // Corrupt the `jobs` table root B-tree page on disk so both quick_check(1) and REINDEX fail.
    const primary = dbFilePath(created.libraryPath);
    const rawDb = new Database(primary);
    rawDb.pragma('journal_mode = DELETE');
    const pageSize = Number(rawDb.pragma('page_size', { simple: true }));
    const jobsTableRow = rawDb
      .prepare("SELECT rootpage FROM sqlite_master WHERE type = 'table' AND name = 'jobs'")
      .get() as { rootpage: number };
    rawDb.close();

    const fd = openSync(primary, 'r+');
    try {
      const corruptBytes = Buffer.alloc(256, 0xaa);
      writeSync(fd, corruptBytes, 0, corruptBytes.length, (jobsTableRow.rootpage - 1) * pageSize);
    } finally {
      closeSync(fd);
    }

    const reopenedService = newService();
    const reopened = reopenedService.openLibrary(created.libraryPath);

    // Must preserve the library identity and ALL days of user + AI metadata instead of rolling
    // back to the empty day-1 backup or wiping everything via bare Assets rescue!
    expect(reopened.libraryId).toBe(created.libraryId);
    expect(reopened.recovery?.mode).not.toBe('rescue');
    expect(
      existsSync(path.join(created.libraryPath, '.serpent', 'corrupt-backup')),
    ).toBe(true);

    const collections = reopenedService.listCollections(reopened.libraryId);
    expect(collections.map((c) => c.name)).toContain('年度最佳作品');

    const salvagedMeta = reopenedService.getAssetMetadata({
      libraryId: reopened.libraryId,
      assetId: asset.assetId,
    });
    expect(salvagedMeta.description).toBe('手动记录：花见小路雨后夜景');
    expect(salvagedMeta.rating).toBe(5);
    expect(salvagedMeta.favorite).toBe(true);
    expect(salvagedMeta.tags.map((t) => t.name)).toEqual(
      expect.arrayContaining(['夜景街拍', '灯笼', '雨夜']),
    );
    expect(salvagedMeta.tags.find((t) => t.name === '夜景街拍')?.source).toBe('user');

    const salvagedAiTags = reopenedService.listAiTagNames(reopened.libraryId, asset.assetId);
    expect(salvagedAiTags).toEqual(expect.arrayContaining(['雨夜', '灯笼']));

    const salvagedAi = reopenedService.getAiContent(reopened.libraryId, asset.assetId);
    expect(salvagedAi).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ fieldName: 'description', value: '雨夜石板路灯笼倒影' }),
        expect.objectContaining({ fieldName: 'rating', value: '4' }),
      ]),
    );

    expect(
      reopenedService.searchAssets({
        libraryId: reopened.libraryId,
        query: { clauses: [{ field: null, values: ['灯笼倒影'], exclude: false }] },
        limit: 10,
      }).items.map((item) => item.assetId),
    ).toEqual([asset.assetId]);
  });

  it('recovers cleanly when an abrupt hard-kill leaves corrupt -wal/-shm sidecars and a leftover .library.db.tmp snapshot', () => {
    const root = temporaryRoot();
    const service = newService();
    const created = service.createLibrary({
      displayName: 'Hard Killed WAL Sidecars',
      selectedParentPath: root,
    });
    const sourceDir = path.join(root, 'source');
    mkdirSync(sourceDir, { recursive: true });
    const filePath = path.join(sourceDir, 'shibuya-crossing.png');
    writeFileSync(filePath, uniquePng(701));

    const imported = importNoConflict(service, created.libraryId, filePath);
    const asset = imported.assets[0]!;
    const tag = service.createTag({ libraryId: created.libraryId, name: '街头摄影' });
    service.assignTags({
      libraryId: created.libraryId,
      assetIds: [asset.assetId],
      tagIds: [tag.tagId],
    });
    service.writeAiAnalysisResult({
      libraryId: created.libraryId,
      assetId: asset.assetId,
      description: '涩谷十字路口人潮夜景',
      tags: ['涩谷', '霓虹灯'],
      rating: 5,
      modelId: 'qwen2.5vl:7b',
      modelVersion: 'qwen2.5vl:7b',
      enabledFields: { description: true, tags: true, rating: true },
    });
    service.closeAll();

    const primary = dbFilePath(created.libraryPath);
    const backupsDir = path.join(created.libraryPath, '.serpent', 'backups');
    const opsDir = path.join(created.libraryPath, '.serpent', 'operations');
    mkdirSync(backupsDir, { recursive: true });
    mkdirSync(opsDir, { recursive: true });
    // Simulate corrupt WAL/SHM sidecars + unfinished close-backup .tmp + OS/tmp files in .serpent/operations
    writeFileSync(`${primary}-wal`, Buffer.from('corrupt-truncated-wal-header-bytes'));
    writeFileSync(`${primary}-shm`, Buffer.alloc(64, 0xff));
    writeFileSync(path.join(backupsDir, '.library.db.tmp'), Buffer.from('unfinished-close-backup'));
    writeFileSync(path.join(opsDir, 'stale-op.json.tmp'), Buffer.from('unfinished-op-journal'));
    writeFileSync(path.join(opsDir, 'Thumbs.db'), Buffer.from('windows-shell-cache'));

    const reopenedService = newService();
    const reopened = reopenedService.openLibrary(created.libraryPath);

    expect(reopened.libraryId).toBe(created.libraryId);
    expect(reopened.recovery?.mode).not.toBe('rescue');
    const meta = reopenedService.getAssetMetadata({
      libraryId: reopened.libraryId,
      assetId: asset.assetId,
    });
    expect(meta.tags.map((t) => t.name)).toEqual(
      expect.arrayContaining(['街头摄影', '涩谷', '霓虹灯']),
    );
    const aiContent = reopenedService.getAiContent(reopened.libraryId, asset.assetId);
    expect(aiContent).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ fieldName: 'description', value: '涩谷十字路口人潮夜景' }),
        expect.objectContaining({ fieldName: 'rating', value: '5' }),
      ]),
    );
  });
});
