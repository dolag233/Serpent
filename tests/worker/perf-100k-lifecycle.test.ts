import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, statfsSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import zlib from 'node:zlib';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { isImportConflictPlan } from '../../src/shared/import-outcome';
import { InteractiveScheduler } from '../../src/worker/interactive-scheduler';
import { executeSyncWorkerCommand, type SyncWorkerCommandHooks } from '../../src/worker/handlers/sync';
import { LibraryService, type AssetRefreshResult } from '../../src/worker/library-service';
import { normalizeSearchText } from '../../src/worker/search-query';

const ASSET_COUNT = 100_000;
const FOLDER_COUNT = 50;
const TAG_COUNT = 100;
const COLLECTION_COUNT = 20;
const IMPORT_BATCH_COUNT = 500;
const require = createRequire(import.meta.url);

interface RawSqliteConnection {
  close(): void;
  exec(source: string): void;
  prepare(source: string): {
    run(...parameters: unknown[]): { changes: number };
  };
}

const RawDatabase = require('better-sqlite3') as new (
  filename: string,
) => RawSqliteConnection;

class Perf100kLibraryService extends LibraryService {
  override refreshManagedAssets(
    libraryId: string,
    options: { includeAssets: true },
  ): AssetRefreshResult & { assets: ReturnType<LibraryService['listAssets']> };
  override refreshManagedAssets(
    libraryId: string,
    options?: { includeAssets?: boolean },
  ): AssetRefreshResult {
    return {
      changedCount: 0,
      missingCount: 0,
      ...(options?.includeAssets
        ? { assets: this.listAssets({ libraryId, recursive: true }) }
        : {}),
    };
  }
}

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    crc ^= buffer[i]!;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function buildValidPngWithPayload(width: number, height: number, seed: number, targetBytes = 16_384): Buffer {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const rawScanlines = Buffer.alloc(height * (1 + width * 3), seed & 0xff);
  for (let y = 0; y < height; y += 1) {
    rawScanlines[y * (1 + width * 3)] = 0;
  }
  const idat = zlib.deflateSync(rawScanlines, { level: 1 });
  const padLen = Math.max(64, targetBytes - idat.length);
  const textPayload = Buffer.alloc(padLen);
  textPayload.write(`Comment\0seed-${seed}-`, 0, 'latin1');
  for (let i = 24; i + 4 <= padLen; i += 4) {
    textPayload.writeUInt32LE((seed * 2654435761 + i) >>> 0, i);
  }
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('tEXt', textPayload),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return sorted[idx]!;
}

function bench(fn: () => unknown, iterations = 5): number {
  fn();
  const samples: number[] = [];
  for (let i = 0; i < iterations; i += 1) {
    const t0 = performance.now();
    fn();
    samples.push(performance.now() - t0);
  }
  return median(samples);
}

interface Fixture100k {
  root: string;
  libraryPath: string;
  libraryId: string;
  folderIds: string[];
  folderRelativePaths: string[];
  collectionIds: string[];
  tagIds: string[];
  service: Perf100kLibraryService;
  importFilesDir: string;
  importFilePaths: string[];
  importedAssetIds: string[];
}

let fixture: Fixture100k | undefined;

function seed100kDatabase(input: {
  libraryPath: string;
  libraryId: string;
  folderEntries: Array<{ folderId: string; relativePath: string }>;
  collectionIds: string[];
  tagIds: string[];
}): void {
  const dbPath = path.join(input.libraryPath, '.serpent', 'library.db');
  const db = new RawDatabase(dbPath);
  const now = '2026-10-01T00:00:00.000Z';
  const extensions = ['png', 'jpg', 'webp', 'gif', 'mp4', 'mp3'] as const;

  const insertAsset = db.prepare(
    `INSERT INTO assets (
       asset_id, location_kind, managed_folder_id, linked_folder_id,
       relative_file_path, current_revision_id, availability, path_identity,
       created_at, updated_at
     ) VALUES (?, 'managed', ?, NULL, ?, ?, 'available', ?, ?, ?)`,
  );
  const insertRevision = db.prepare(
    `INSERT INTO revisions (
       revision_id, asset_id, parent_revision_id, byte_size, content_fingerprint,
       modified_at, original_filename, origin, accepted_at
     ) VALUES (?, ?, NULL, ?, ?, ?, ?, 'import', ?)`,
  );
  const insertMetadata = db.prepare(
    `INSERT INTO asset_metadata (
       asset_id, description, rating, favorite, palette,
       source_page_url, entity_version, updated_at
     ) VALUES (?, ?, ?, ?, NULL, ?, 1, ?)`,
  );
  const insertSearchIndex = db.prepare(
    `INSERT INTO asset_search_index (
       asset_id, filename, tags, description, source_url,
       folder_path, metadata_text
     ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertArtifact = db.prepare(
    `INSERT INTO revision_artifacts (
       artifact_id, revision_id, kind, status, file_path, mime_type,
       byte_size, width, height, duration_ms, generator_version, generated_at
     ) VALUES (?, ?, ?, 'ready', ?, ?, 2048, ?, ?, ?, 'perf-seed-v1', ?)`,
  );
  const insertHumanTag = db.prepare(
    `INSERT INTO human_asset_tags (asset_id, tag_id) VALUES (?, ?)`,
  );
  const insertAiTag = db.prepare(
    `INSERT INTO ai_asset_tags (asset_id, tag_id, revision_id, model_id, model_version) VALUES (?, ?, ?, 'seed-model', '1.0')`,
  );
  const insertCollectionAsset = db.prepare(
    `INSERT INTO collection_assets (collection_id, asset_id, position) VALUES (?, ?, ?)`,
  );

  db.exec('BEGIN IMMEDIATE');
  try {
    for (let i = 0; i < ASSET_COUNT; i += 1) {
      const padded = String(i).padStart(6, '0');
      const assetId = `asset_${padded}`;
      const revisionId = `rev_${padded}`;
      const folder = input.folderEntries[i % input.folderEntries.length]!;
      const ext = extensions[i % extensions.length]!;
      const naturalNum = (i * 37) % 100_000;
      const filename = `shot_${naturalNum}_v${(i % 9) + 1}.${ext}`;
      const relativePath = `${folder.relativePath}/${filename}`;
      const byteSize = 4096 + (i % 5000) * 128;
      const fingerprint = createHash('sha1').update(assetId).digest('hex');
      const rating = i % 6;
      const favorite = i % 7 === 0 ? 1 : 0;
      const description = i % 15 === 0 ? `Hero concept artwork ${padded}` : `Asset note ${i % 200}`;
      const sourceUrl = i % 5 === 0 ? `https://assets.example.test/item/${padded}` : null;
      const width = i % 3 === 0 ? 3840 : i % 2 === 0 ? 1920 : 1080;
      const height = i % 3 === 0 ? 2160 : i % 2 === 0 ? 1080 : 1350;

      insertAsset.run(
        assetId,
        folder.folderId,
        relativePath,
        revisionId,
        relativePath.toLocaleLowerCase('en-US'),
        now,
        now,
      );
      insertRevision.run(revisionId, assetId, byteSize, fingerprint, now, filename, now);
      insertMetadata.run(assetId, description, rating, favorite, sourceUrl, now);
      insertSearchIndex.run(
        assetId,
        normalizeSearchText(filename),
        '',
        normalizeSearchText(description),
        normalizeSearchText(sourceUrl ?? ''),
        normalizeSearchText(folder.relativePath),
        '',
      );

      if (i % 20 < 17) {
        insertArtifact.run(
          `meta_${padded}`,
          revisionId,
          'extracted_metadata',
          `.serpent/cache/artifacts/meta_${padded}.json`,
          'application/json',
          width,
          height,
          ext === 'mp4' || ext === 'mp3' ? 12_500 : null,
          now,
        );
      }
      if (i % 5 !== 0) {
        const isVideo = ext === 'mp4';
        insertArtifact.run(
          `thumb_${padded}`,
          revisionId,
          isVideo ? 'video_poster' : 'thumbnail',
          `.serpent/cache/artifacts/thumb_${padded}.jpg`,
          'image/jpeg',
          480,
          Math.round((480 * height) / width),
          null,
          now,
        );
      }
      if (i < 40_000) {
        insertHumanTag.run(assetId, input.tagIds[i % input.tagIds.length]!);
      }
      if (i >= 20_000 && i < 40_000) {
        insertAiTag.run(assetId, input.tagIds[(i + 7) % input.tagIds.length]!, revisionId);
      }
      if (i < 10_000) {
        const colIdx = i % input.collectionIds.length;
        insertCollectionAsset.run(
          input.collectionIds[colIdx]!,
          assetId,
          Math.floor(i / input.collectionIds.length) + 1,
        );
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  } finally {
    db.close();
  }
}

const MIN_REQUIRED_FREE_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB preflight check (AGENTS.md)

function cleanupPerf100kFixture(): void {
  try {
    fixture?.service.closeAll();
  } catch {
    // Best-effort cleanup on teardown/signal.
  }
  if (fixture?.root) {
    try {
      rmSync(fixture.root, { force: true, recursive: true });
    } catch {
      // Best-effort cleanup on teardown/signal.
    }
    fixture = undefined;
  }
}

process.once('SIGINT', cleanupPerf100kFixture);
process.once('SIGTERM', cleanupPerf100kFixture);

beforeAll(() => {
  const fsStat = statfsSync(tmpdir());
  const availableBytes = Number(fsStat.bavail) * Number(fsStat.bsize);
  if (Number.isFinite(availableBytes) && availableBytes < MIN_REQUIRED_FREE_BYTES) {
    throw new Error(
      `Insufficient free space in ${tmpdir()} for 100k benchmark: ${(availableBytes / (1024 ** 3)).toFixed(2)} GiB available, >= 2.00 GiB required.`,
    );
  }
  const t0 = performance.now();
  const root = mkdtempSync(path.join(tmpdir(), 'serpent-perf-100k-'));
  const service = new Perf100kLibraryService({ observerFactory: () => ({ close() {} }) });
  try {
    const lib = service.createLibrary({
      displayName: 'Perf100kBench',
      selectedParentPath: root,
    });

    const folderEntries: Array<{ folderId: string; relativePath: string }> = [];
    for (let f = 0; f < FOLDER_COUNT; f += 1) {
      const folder = service.createManagedFolder({
        libraryId: lib.libraryId,
        name: `Folder_${String(f).padStart(2, '0')}`,
      });
      folderEntries.push({ folderId: folder.folderId, relativePath: folder.relativePath });
    }
    const tagIds: string[] = [];
    for (let t = 0; t < TAG_COUNT; t += 1) {
      const created = service.createTag({
        libraryId: lib.libraryId,
        name: `tag_${String(t).padStart(3, '0')}`,
      });
      tagIds.push(created.tagId);
    }
    const collectionIds: string[] = [];
    for (let c = 0; c < COLLECTION_COUNT; c += 1) {
      const created = service.createCollection({
        libraryId: lib.libraryId,
        name: `Collection_${String(c).padStart(2, '0')}`,
      });
      collectionIds.push(created.collectionId);
    }

    service.closeAll();
    seed100kDatabase({
      libraryPath: lib.libraryPath,
      libraryId: lib.libraryId,
      folderEntries,
      collectionIds,
      tagIds,
    });

    const importFilesDir = path.join(root, 'import-batch');
    mkdirSync(importFilesDir, { recursive: true });
    const importFilePaths: string[] = [];
    for (let i = 0; i < IMPORT_BATCH_COUNT; i += 1) {
      const filePath = path.join(importFilesDir, `incoming_${String(i).padStart(4, '0')}.png`);
      writeFileSync(filePath, buildValidPngWithPayload(16, 12, i + 1, 24_576));
      importFilePaths.push(filePath);
    }

    console.info(`[perf-100k] seeded 100k fixture + ${IMPORT_BATCH_COUNT} PNG files in ${(performance.now() - t0).toFixed(0)}ms`);

    fixture = {
      root,
      libraryPath: lib.libraryPath,
      libraryId: lib.libraryId,
      folderIds: folderEntries.map((f) => f.folderId),
      folderRelativePaths: folderEntries.map((f) => f.relativePath),
      collectionIds,
      tagIds,
      service,
      importFilesDir,
      importFilePaths,
      importedAssetIds: [],
    };
  } catch (error) {
    service.closeAll();
    rmSync(root, { force: true, recursive: true });
    throw error;
  }
}, 180_000);

afterAll(() => {
  cleanupPerf100kFixture();
});

function ensureFixtureImportedBatchReady(): void {
  const currentFixture = fixture!;
  if (!currentFixture.service.isLibraryOpen(currentFixture.libraryId)) {
    const opened = currentFixture.service.openLibrary(currentFixture.libraryPath);
    currentFixture.libraryId = opened.libraryId;
  }
  if (currentFixture.importedAssetIds.length === IMPORT_BATCH_COUNT) return;
  const prepared = currentFixture.service.prepareImport({
    libraryId: currentFixture.libraryId,
    sourceKind: 'files',
    sourcePaths: currentFixture.importFilePaths,
    targetFolderId: currentFixture.folderIds[1]!,
  });
  if (!isImportConflictPlan(prepared)) {
    throw new Error('Expected prepared import plan');
  }
  const resolved = currentFixture.service.resolveImport({
    importId: prepared.importId,
    suspectedDuplicate: 'create-copy',
    nameConflict: 'keep-both',
  });
  for (const asset of resolved.assets) {
    if (asset.sequence?.sequenceId) {
      currentFixture.service.dissolveImageSequence({
        libraryId: currentFixture.libraryId,
        sequenceId: asset.sequence.sequenceId,
      });
    }
  }
  const folder1Assets = currentFixture.service.listAssets({
    libraryId: currentFixture.libraryId,
    folderId: currentFixture.folderIds[1]!,
    recursive: false,
  });
  currentFixture.importedAssetIds = folder1Assets
    .filter((a) => a.displayName.startsWith('incoming_'))
    .sort((a, b) => a.displayName.localeCompare(b.displayName))
    .map((a) => a.assetId);
}

describe('100k full-lifecycle performance benchmark', () => {
  it('profiles 100k open, navigation, browse session, deep scroll, filters, thumbnails, and import', () => {
    const currentFixture = fixture!;
    const metrics: Record<string, number> = {};
    const { service } = currentFixture;

    // 1. Cold openLibrary + cold navigation summary on 100k DB
    const tOpen = performance.now();
    const opened = service.openLibrary(currentFixture.libraryPath);
    metrics.coldOpenLibraryMs = Number((performance.now() - tOpen).toFixed(2));
    const libraryId = opened.libraryId;
    currentFixture.libraryId = libraryId;

    // 2. Navigation summary (cold vs warm) + listTags
    const tNavCold = performance.now();
    const navSummary = service.getLibraryNavigationSummary({ libraryId });
    metrics.navSummaryColdMs = Number((performance.now() - tNavCold).toFixed(2));
    expect(navSummary.allAssetCount).toBe(ASSET_COUNT);
    expect(navSummary.tags).toHaveLength(TAG_COUNT);
    metrics.navSummaryWarmMs = Number(
      bench(() => service.getLibraryNavigationSummary({ libraryId })).toFixed(2),
    );
    metrics.listTagsRepeatedMs = Number(
      bench(() => service.listTags(libraryId)).toFixed(2),
    );

    // 3. BrowseSession open + deep scrollbar jumps (default name sort at 100k)
    const tSessionOpen = performance.now();
    const openedSession = service.createBrowseSession({
      libraryId,
      libraryGeneration: 1,
      query: null,
      limit: 100,
    });
    metrics.browseSessionOpenColdMs = Number((performance.now() - tSessionOpen).toFixed(2));
    expect(openedSession.total).toBe(ASSET_COUNT);
    expect(openedSession.items).toHaveLength(100);

    metrics.browseSessionOpenWarmMs = Number(
      bench(() =>
        service.createBrowseSession({
          libraryId,
          libraryGeneration: 1,
          query: null,
          limit: 100,
        }),
      ).toFixed(2),
    );

    const sessionId = openedSession.session.sessionId;
    metrics.deepJumpOffset10kMs = Number(
      bench(() => {
        const res = service.readBrowseSessionPage({
          libraryId,
          libraryGeneration: 1,
          sessionId,
          offset: 10_000,
          limit: 100,
        });
        expect(res.status).toBe('ready');
      }).toFixed(2),
    );
    metrics.deepJumpOffset50kMs = Number(
      bench(() => {
        const res = service.readBrowseSessionPage({
          libraryId,
          libraryGeneration: 1,
          sessionId,
          offset: 50_000,
          limit: 100,
        });
        expect(res.status).toBe('ready');
      }).toFixed(2),
    );
    metrics.deepJumpOffset90kMs = Number(
      bench(() => {
        const res = service.readBrowseSessionPage({
          libraryId,
          libraryGeneration: 1,
          sessionId,
          offset: 90_000,
          limit: 100,
        });
        expect(res.status).toBe('ready');
      }).toFixed(2),
    );

    // 4. Select-all / readBrowseSessionAssetIds at 100k
    let sessionIdsCount = 0;
    const tSessionIds = performance.now();
    const idsRes = service.readBrowseSessionAssetIds({
      libraryId,
      libraryGeneration: 1,
      sessionId,
    });
    metrics.readBrowseSessionIds100kMs = Number((performance.now() - tSessionIds).toFixed(2));
    if (idsRes.status === 'ready') {
      sessionIdsCount = idsRes.assetIds.length;
    }
    metrics.readBrowseSessionIdsReturned = sessionIdsCount;

    // 5. Folder & collection switch + format filters + sorts
    metrics.folderSwitchMs = Number(
      bench(() =>
        service.searchAssets({
          libraryId,
          scope: { kind: 'folder', folderId: currentFixture.folderIds[0]!, recursive: false },
          limit: 50,
          offset: 0,
        }),
      ).toFixed(2),
    );
    metrics.collectionSwitchMs = Number(
      bench(() =>
        service.searchAssets({
          libraryId,
          scope: { kind: 'collection', collectionId: currentFixture.collectionIds[0]!, recursive: false },
          limit: 50,
          offset: 0,
        }),
      ).toFixed(2),
    );
    metrics.filterFormatPngJpgMs = Number(
      bench(() =>
        service.searchAssets({
          libraryId,
          filters: [{ field: 'format', values: ['png', 'jpg'], exclude: false }],
          limit: 50,
          offset: 0,
        }),
      ).toFixed(2),
    );
    metrics.filterFormatVideoMs = Number(
      bench(() =>
        service.searchAssets({
          libraryId,
          filters: [{ field: 'format', values: ['mp4'], exclude: false }],
          limit: 50,
          offset: 0,
        }),
      ).toFixed(2),
    );
    metrics.sortByteSizeDescMs = Number(
      bench(() =>
        service.searchAssets({
          libraryId,
          sort: { field: 'byte_size', order: 'desc' },
          limit: 50,
          offset: 0,
        }),
      ).toFixed(2),
    );
    metrics.oneCharSearchMs = Number(
      bench(() =>
        service.searchAssets({
          libraryId,
          query: { clauses: [{ field: null, values: ['s'], exclude: false }] },
          limit: 50,
          offset: 0,
        }),
      ).toFixed(2),
    );

    // 6. Thumbnail scheduling & artifact join at 100k
    const visible40Ids = openedSession.items.slice(0, 40).map((i) => i.assetId);
    const visible200Ids = Array.from({ length: 200 }, (_, idx) => `asset_${String(idx).padStart(6, '0')}`);

    metrics.enqueueVisible40WithRepairMs = Number(
      bench(() =>
        service.enqueueThumbnailJobs(libraryId, {
          assetIds: visible40Ids,
          limit: 40,
          priority: 300,
          skipStaleRepair: false,
        }),
      ).toFixed(2),
    );
    metrics.enqueueVisible40LightMs = Number(
      bench(() =>
        service.enqueueThumbnailJobs(libraryId, {
          assetIds: visible40Ids,
          limit: 40,
          priority: 300,
          skipStaleRepair: true,
        }),
      ).toFixed(2),
    );
    metrics.enqueueBackground500Ms = Number(
      bench(
        () =>
          service.enqueueThumbnailJobs(libraryId, {
            limit: 500,
            priority: 50,
            skipStaleRepair: true,
          }),
        3,
      ).toFixed(2),
    );
    const svcInternal = service as unknown as {
      thumbnailArtifactMap(libId: string, ids: string[]): Map<string, unknown>;
    };
    metrics.thumbnailArtifactMap200Ms = Number(
      bench(() => svcInternal.thumbnailArtifactMap(libraryId, visible200Ids)).toFixed(2),
    );

    // 7. Batch Import of 500 real PNG files into existing 100k library
    const tPrepare = performance.now();
    const prepared = service.prepareImport({
      libraryId,
      sourceKind: 'files',
      sourcePaths: currentFixture.importFilePaths,
      targetFolderId: currentFixture.folderIds[1]!,
    });
    metrics.import500PrepareMs = Number((performance.now() - tPrepare).toFixed(2));
    expect(isImportConflictPlan(prepared)).toBe(true);
    let importResolveMs = 0;
    if (isImportConflictPlan(prepared)) {
      const tResolve = performance.now();
      const resolved = service.resolveImport({
        importId: prepared.importId,
        suspectedDuplicate: 'skip',
        nameConflict: 'keep-both',
      });
      importResolveMs = Number((performance.now() - tResolve).toFixed(2));
      expect(resolved.importedCount).toBe(IMPORT_BATCH_COUNT);
      for (const item of resolved.assets) {
        if (item.sequence?.sequenceId) {
          service.dissolveImageSequence({
            libraryId,
            sequenceId: item.sequence.sequenceId,
          });
        }
      }
      const folder1Assets = service.listAssets({
        libraryId,
        folderId: currentFixture.folderIds[1]!,
        recursive: false,
      });
      currentFixture.importedAssetIds = folder1Assets
        .filter((a) => a.displayName.startsWith('incoming_'))
        .sort((a, b) => a.displayName.localeCompare(b.displayName))
        .map((a) => a.assetId);
    }
    metrics.import500ResolveMs = importResolveMs;
    metrics.import500TotalMs = Number(((metrics.import500PrepareMs ?? 0) + importResolveMs).toFixed(2));
    metrics.importPerFileMs = Number(((metrics.import500TotalMs ?? 0) / IMPORT_BATCH_COUNT).toFixed(2));

    console.info(`[perf-100k-metrics] ${JSON.stringify(metrics, null, 2)}`);
  }, 180_000);

  it('benchmarks 100k random jump (PERF-003), layoutOnly geometry, asset/folder move, trash/restore/permanent delete, and destructive backup', async () => {
    ensureFixtureImportedBatchReady();
    const currentFixture = fixture!;
    const { service, libraryId, folderIds, folderRelativePaths, importedAssetIds, tagIds } = currentFixture;
    expect(importedAssetIds).toHaveLength(IMPORT_BATCH_COUNT);
    const metrics: Record<string, number> = {};

    // Attach realistic tags & description to the 500 real on-disk PNG assets so move/trash FTS sync is realistically stressed.
    service.assignTags({
      libraryId,
      assetIds: importedAssetIds,
      tagIds: [tagIds[0]!, tagIds[1]!, tagIds[2]!],
    });

    // 1. PERF-003 / Serpent-sa65 / Serpent-9e1d8d: 10-point random jump sequence (<100ms page + visible thumb enqueue)
    const activeSession = service.createBrowseSession({
      libraryId,
      libraryGeneration: 1,
      query: null,
      limit: 100,
    });
    const jumpFractions = [0.11, 0.83, 0.37, 0.69, 0.22, 0.77, 0.46, 0.61, 0.15, 0.54];
    const jumpSamples: number[] = [];
    for (const fraction of jumpFractions) {
      const targetOffset = Math.floor(Math.max(0, activeSession.total - 100) * fraction / 100) * 100;
      const tJump = performance.now();
      const pageRes = service.readBrowseSessionPage({
        libraryId,
        libraryGeneration: 1,
        sessionId: activeSession.session.sessionId,
        offset: targetOffset,
        limit: 100,
      });
      expect(pageRes.status).toBe('ready');
      if (pageRes.status === 'ready') {
        const visibleIds = pageRes.items.slice(0, 25).map((item) => item.assetId);
        service.enqueueThumbnailJobs(libraryId, {
          assetIds: visibleIds,
          limit: 25,
          priority: 350,
          skipStaleRepair: true,
        });
      }
      jumpSamples.push(performance.now() - tJump);
    }
    metrics.randomJump10P50Ms = Number(percentile(jumpSamples, 0.5).toFixed(2));
    metrics.randomJump10P95Ms = Number(percentile(jumpSamples, 0.95).toFixed(2));
    metrics.randomJump10MaxMs = Number(Math.max(...jumpSamples).toFixed(2));
    metrics.randomJump10TotalMs = Number(jumpSamples.reduce((acc, v) => acc + v, 0).toFixed(2));

    // 2. Serpent-a81a86: Full-scope 100k layoutOnly compact geometry query (cold vs warm)
    const tLayoutCold = performance.now();
    const layoutRes = service.searchAssets({
      libraryId,
      layoutOnly: true,
    });
    metrics.layoutOnly100kColdMs = Number((performance.now() - tLayoutCold).toFixed(2));
    expect((layoutRes.layout ?? []).length).toBeGreaterThanOrEqual(ASSET_COUNT);
    metrics.layoutOnly100kWarmMs = Number(
      bench(() => service.searchAssets({ libraryId, layoutOnly: true }), 3).toFixed(2),
    );

    // 3. Asset Move & Folder Move at 100k scale
    const tMove1 = performance.now();
    const moved1 = service.moveAssets({
      libraryId,
      assetIds: [importedAssetIds[0]!],
      targetFolderId: folderIds[2]!,
    });
    metrics.move1AssetMs = Number((performance.now() - tMove1).toFixed(2));
    expect(moved1.movedCount).toBe(1);

    const batch200Ids = importedAssetIds.slice(1, 201);
    const tMove200 = performance.now();
    const moved200 = service.moveAssets({
      libraryId,
      assetIds: batch200Ids,
      targetFolderId: folderIds[2]!,
    });
    metrics.move200AssetsMs = Number((performance.now() - tMove200).toFixed(2));
    expect(moved200.movedCount).toBe(200);

    // Prepare 100 real colliding files on disk in Folder_03 to benchmark keep-both conflict move + undoMoveAssets
    const conflict100Ids = importedAssetIds.slice(201, 301);
    const folder3AbsPath = path.join(currentFixture.libraryPath, 'Assets', folderRelativePaths[3]!);
    mkdirSync(folder3AbsPath, { recursive: true });
    for (let i = 201; i < 301; i += 1) {
      writeFileSync(
        path.join(folder3AbsPath, `incoming_${String(i).padStart(4, '0')}.png`),
        Buffer.from('untracked-conflict'),
      );
    }
    const tMoveConflict100 = performance.now();
    const movedConflict100 = service.moveAssets({
      libraryId,
      assetIds: conflict100Ids,
      targetFolderId: folderIds[3]!,
      conflictStrategy: 'keep-both',
    });
    metrics.move100AssetsConflictKeepBothMs = Number((performance.now() - tMoveConflict100).toFixed(2));
    expect(movedConflict100.movedCount).toBe(100);
    expect(movedConflict100.operationId).toBeTruthy();

    const tUndoMove100 = performance.now();
    const undone100 = service.undoMoveAssets({
      libraryId,
      operationId: movedConflict100.operationId!,
    });
    metrics.undoMove100AssetsMs = Number((performance.now() - tUndoMove100).toFixed(2));
    expect(undone100.undoneCount).toBe(100);

    // Move Folder_04 (containing ~2,000 assets) into Folder_05, then restore to root
    const tMoveFolder = performance.now();
    const movedFolder = service.moveManagedFolders({
      libraryId,
      folderIds: [folderIds[4]!],
      targetParentFolderId: folderIds[5]!,
    });
    metrics.moveFolder2000AssetsMs = Number((performance.now() - tMoveFolder).toFixed(2));
    expect(movedFolder.movedCount).toBe(1);
    service.moveManagedFolders({
      libraryId,
      folderIds: [folderIds[4]!],
      targetParentFolderId: null,
    });

    // 4. Asset Delete / Trash / Post-Trash Reload (Serpent-a711e8 & Serpent-x710) / Restore / Permanent Delete
    // Pre-warm All Assets browse order snapshot just as an active user browsing All Assets has before hitting Delete
    service.createBrowseSession({
      libraryId,
      libraryGeneration: 1,
      query: null,
      limit: 100,
    });

    const trash2Ids = importedAssetIds.slice(301, 303);
    const tTrash2 = performance.now();
    const trashed2 = await service.trashSelectionAsync({
      libraryId,
      assetIds: trash2Ids,
      folderIds: [],
    });
    metrics.trash2AssetsRpcMs = Number((performance.now() - tTrash2).toFixed(2));
    expect(trashed2.trashedAssetCount).toBe(2);

    const tPostTrashReload = performance.now();
    const reloadedAfterTrash2 = service.createBrowseSession({
      libraryId,
      libraryGeneration: 1,
      query: null,
      limit: 100,
    });
    metrics.postTrash2BrowseReload100kMs = Number((performance.now() - tPostTrashReload).toFixed(2));
    expect(reloadedAfterTrash2.items).toHaveLength(100);

    const tTrash200 = performance.now();
    const trashed200 = await service.trashSelectionAsync({
      libraryId,
      assetIds: batch200Ids,
      folderIds: [],
    });
    metrics.trash200AssetsMs = Number((performance.now() - tTrash200).toFixed(2));
    expect(trashed200.trashedAssetCount).toBe(200);

    const tPreviewRestore200 = performance.now();
    const restorePreview = service.previewRestoreAssets({
      libraryId,
      assetIds: batch200Ids,
    });
    metrics.previewRestore200AssetsMs = Number((performance.now() - tPreviewRestore200).toFixed(2));
    expect(restorePreview.hasNameConflicts).toBe(false);

    const tRestore200 = performance.now();
    const restored200 = service.restoreAssets({
      libraryId,
      assetIds: batch200Ids,
    });
    metrics.restore200AssetsMs = Number((performance.now() - tRestore200).toFixed(2));
    expect(restored200.restoredCount).toBe(200);

    const perm100Ids = importedAssetIds.slice(303, 403);
    service.trashAssets({ libraryId, assetIds: perm100Ids });
    const tPermDelete100 = performance.now();
    const permDeleted = service.deleteAssetsPermanent({
      libraryId,
      assetIds: perm100Ids,
    });
    metrics.permanentDelete100AssetsMs = Number((performance.now() - tPermDelete100).toFixed(2));
    expect(permDeleted.deletedCount).toBe(100);

    // 5. Serpent-ad3b38: Destructive delete verified online database backup on 100k DB (cold vs unchanged back-to-back)
    const tBackupCold = performance.now();
    const backupOk1 = await service.ensureVerifiedDestructiveBackup(libraryId);
    metrics.destructiveBackup100kColdMs = Number((performance.now() - tBackupCold).toFixed(2));
    expect(backupOk1).toBe(true);

    const tBackupRepeat = performance.now();
    const backupOk2 = await service.ensureVerifiedDestructiveBackup(libraryId);
    metrics.destructiveBackup100kUnchangedRepeatMs = Number((performance.now() - tBackupRepeat).toFixed(2));
    expect(backupOk2).toBe(true);

    console.info(`[perf-100k-move-delete-jump] ${JSON.stringify(metrics, null, 2)}`);
  }, 240_000);

  it('measures interactive thumbnail/browse wait while WebDAV sync.run is transferring over network', async () => {
    const http = await import('node:http');
    const server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        setTimeout(() => {
          if (req.method === 'OPTIONS') {
            res.writeHead(200, { DAV: '1, 2', Allow: 'OPTIONS, GET, HEAD, PUT, DELETE, MKCOL, MOVE, PROPFIND' });
            res.end();
            return;
          }
          if (req.method === 'PROPFIND') {
            res.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8' });
            res.end(`<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:"><d:response><d:href>${req.url}</d:href><d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`);
            return;
          }
          if (req.method === 'GET') {
            res.writeHead(404);
            res.end('Not Found');
            return;
          }
          res.writeHead(201);
          res.end();
        }, 120);
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;

    const smallRoot = mkdtempSync(path.join(tmpdir(), 'serpent-sync-contention-'));
    const smallService = new LibraryService({ observerFactory: () => ({ close() {} }) });
    try {
      const lib = smallService.createLibrary({
        displayName: 'SyncContention',
        selectedParentPath: smallRoot,
      });
      const files: string[] = [];
      for (let i = 0; i < 6; i += 1) {
        const fp = path.join(smallRoot, `sync_${i}.png`);
        writeFileSync(fp, buildValidPngWithPayload(16, 16, i + 100, 4096));
        files.push(fp);
      }
      const prep = smallService.prepareImport({
        libraryId: lib.libraryId,
        sourceKind: 'files',
        sourcePaths: files,
      });
      if (isImportConflictPlan(prep)) {
        smallService.resolveImport({
          importId: prep.importId,
          suspectedDuplicate: 'skip',
          nameConflict: 'keep-both',
        });
      }

      const scheduler = new InteractiveScheduler();
      const syncHooks: SyncWorkerCommandHooks = {
        runWithoutAdmission: <T>(requestId: string, work: () => Promise<T> | T) =>
          scheduler.runWithoutAdmission(requestId, work),
      };
      const syncStartedAt = performance.now();
      const syncPromise = scheduler.schedule(
        {
          requestId: 'req-sync-1',
          lane: 'mutation',
          libraryId: lib.libraryId,
          label: 'sync.run',
        },
        () =>
          executeSyncWorkerCommand(
            smallService,
            undefined,
            {
              requestId: 'req-sync-1',
              command: {
                type: 'sync.run',
                libraryId: lib.libraryId,
                deviceId: 'dev-bench',
                baseUrl: `http://127.0.0.1:${port}/dav`,
                allowInsecureTls: true,
              },
            },
            syncHooks,
          ),
      );

      await new Promise((r) => setTimeout(r, 50));
      const visibleQueuedAt = performance.now();
      let visibleAdmittedWaitMs = 0;
      await scheduler.schedule(
        {
          requestId: 'req-visible-thumb-1',
          lane: 'visible-media',
          libraryId: lib.libraryId,
          label: 'asset.thumbnail.visible-window',
        },
        () => {
          visibleAdmittedWaitMs = performance.now() - visibleQueuedAt;
          return 'ok';
        },
      );

      await syncPromise;
      const totalSyncMs = performance.now() - syncStartedAt;
      console.info(
        `[perf-sync-contention] totalSyncMs=${totalSyncMs.toFixed(1)}ms visibleThumbWaitDuringSyncMs=${visibleAdmittedWaitMs.toFixed(1)}ms`,
      );
      expect(totalSyncMs).toBeGreaterThan(200);
    } finally {
      smallService.closeAll();
      rmSync(smallRoot, { force: true, recursive: true });
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 30_000);
});
