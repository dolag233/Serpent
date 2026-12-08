import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { LIBRARY_ROOT_FOLDER_ID } from '../../src/shared/library-root-folder';
import { encodeLinkedVirtualFolderId } from '../../src/shared/linked-folder-tree';
import { folderDuplicatesResultSchema } from '../../src/shared/protocol/responses';
import { executeFolderWorkerCommand } from '../../src/worker/handlers/folders';
import { LibraryService, LibraryServiceError } from '../../src/worker/library-service';

const temporaryRoots: string[] = [];
const services: LibraryService[] = [];
const require = createRequire(import.meta.url);

interface TestDatabaseConnection {
  close(): void;
  prepare(source: string): {
    run(...parameters: unknown[]): unknown;
  };
}

const TestDatabase = require('better-sqlite3') as new (filename: string) => TestDatabaseConnection;

function newService(): LibraryService {
  const service = new LibraryService();
  services.push(service);
  return service;
}

function temporaryRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'serpent-find-duplicates-'));
  temporaryRoots.push(root);
  return root;
}

function sha256Hex(content: Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

function importCopy(
  service: LibraryService,
  input: {
    libraryId: string;
    sourcePath: string;
    targetFolderId?: string;
  },
) {
  const prepared = service.prepareOrExecuteImport({
    libraryId: input.libraryId,
    sourceKind: 'files',
    sourcePaths: [input.sourcePath],
    ...(input.targetFolderId ? { targetFolderId: input.targetFolderId } : {}),
  });
  if ('importId' in prepared) {
    return service.resolveImport({
      importId: prepared.importId,
      suspectedDuplicate: 'create-copy',
      nameConflict: 'keep-both',
    }).assets[0]!;
  }
  return prepared.assets[0]!;
}

afterEach(() => {
  for (const service of services.splice(0)) {
    service.closeAll();
  }
  for (const root of temporaryRoots.splice(0)) {
    rmSync(root, { force: true, recursive: true });
  }
});

describe('folder.find-duplicates', () => {
  it('scans library root (null and LIBRARY_ROOT_FOLDER_ID) across folders and names, ignoring same-name different-content files', async () => {
    const root = temporaryRoot();
    const stage = path.join(root, 'stage');
    mkdirSync(stage, { recursive: true });

    const service = newService();
    const library = service.createLibrary({ displayName: 'DupRoot', selectedParentPath: root });

    const folderA = service.createManagedFolder({ libraryId: library.libraryId, name: 'FolderA' });
    const folderB = service.createManagedFolder({ libraryId: library.libraryId, name: 'FolderB' });

    const largeBytes = Buffer.alloc(1024, 0x41);
    const smallBytes = Buffer.from('small-duplicate-content-bytes');
    const uniqueBytesA = Buffer.from('same-name-content-alpha');
    const uniqueBytesB = Buffer.from('same-name-content-bravo');

    const srcLarge1 = path.join(stage, 'hero-texture.png');
    const srcLarge2 = path.join(stage, 'renamed-copy.png');
    const srcSmall1 = path.join(stage, 'note-one.txt');
    const srcSmall2 = path.join(stage, 'note-two.txt');
    const srcSameName1 = path.join(stage, 'shared.bin');
    const srcSameName2Dir = path.join(stage, 'other');
    mkdirSync(srcSameName2Dir, { recursive: true });
    const srcSameName2 = path.join(srcSameName2Dir, 'shared.bin');

    writeFileSync(srcLarge1, largeBytes);
    writeFileSync(srcLarge2, largeBytes);
    writeFileSync(srcSmall1, smallBytes);
    writeFileSync(srcSmall2, smallBytes);
    writeFileSync(srcSameName1, uniqueBytesA);
    writeFileSync(srcSameName2, uniqueBytesB);

    const largeAsset1 = importCopy(service, {
      libraryId: library.libraryId,
      sourcePath: srcLarge1,
      targetFolderId: folderA.folderId,
    });
    const largeAsset2 = importCopy(service, {
      libraryId: library.libraryId,
      sourcePath: srcLarge2,
      targetFolderId: folderB.folderId,
    });
    const smallAsset1 = importCopy(service, {
      libraryId: library.libraryId,
      sourcePath: srcSmall1,
    });
    const smallAsset2 = importCopy(service, {
      libraryId: library.libraryId,
      sourcePath: srcSmall2,
      targetFolderId: folderA.folderId,
    });
    const sameName1 = importCopy(service, {
      libraryId: library.libraryId,
      sourcePath: srcSameName1,
      targetFolderId: folderA.folderId,
    });
    const sameName2 = importCopy(service, {
      libraryId: library.libraryId,
      sourcePath: srcSameName2,
      targetFolderId: folderB.folderId,
    });

    // Attach a ready display thumbnail plus rating, favorite, and tags to verify importance metadata.
    const nowIso = new Date().toISOString();
    const db = new TestDatabase(path.join(library.libraryPath, '.serpent', 'library.db'));
    try {
      db.prepare(
        `INSERT INTO revision_artifacts
           (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
            width, height, generator_version, status, generated_at)
         VALUES (?, ?, 'thumbnail', 'image/png', 32, 'artifacts/thumb.png', 1, 1, 'test', 'ready', ?)`,
      ).run('art_dup_thumb', largeAsset1.currentRevisionId, nowIso);
      db.prepare(
        `INSERT OR REPLACE INTO asset_metadata (asset_id, rating, favorite, updated_at)
         VALUES (?, 4, 1, ?)`,
      ).run(largeAsset2.assetId, nowIso);
      db.prepare(
        `INSERT INTO tags (tag_id, library_id, name, created_at) VALUES (?, ?, ?, ?)`,
      ).run('tag_hero', library.libraryId, 'Hero', nowIso);
      db.prepare(
        `INSERT INTO tags (tag_id, library_id, name, created_at) VALUES (?, ?, ?, ?)`,
      ).run('tag_char', library.libraryId, 'Character', nowIso);
      db.prepare(
        `INSERT INTO human_asset_tags (asset_id, tag_id) VALUES (?, ?)`,
      ).run(largeAsset2.assetId, 'tag_hero');
      // Add same tag as AI tag plus a second tag to verify deduplicated human+AI union count (= 2).
      db.prepare(
        `INSERT INTO ai_asset_tags (asset_id, tag_id, revision_id, model_id, model_version)
         VALUES (?, ?, ?, 'test-model', 'v1')`,
      ).run(largeAsset2.assetId, 'tag_hero', largeAsset2.currentRevisionId);
      db.prepare(
        `INSERT INTO ai_asset_tags (asset_id, tag_id, revision_id, model_id, model_version)
         VALUES (?, ?, ?, 'test-model', 'v1')`,
      ).run(largeAsset2.assetId, 'tag_char', largeAsset2.currentRevisionId);
    } finally {
      db.close();
    }

    const commandResult = await executeFolderWorkerCommand(
      service,
      {
        requestId: 'req-dup-root',
        command: {
          type: 'folder.find-duplicates',
          libraryId: library.libraryId,
          folderId: null,
        },
      },
      {
        scheduleCoverThumbnails: () => undefined,
        recordPermanentDeleteBarrier: () => undefined,
      },
    );

    expect(commandResult).toBeDefined();
    expect(commandResult?.ok).toBe(true);
    if (!commandResult || !commandResult.ok || commandResult.type !== 'folder.duplicates') {
      throw new Error('Expected folder.duplicates response');
    }

    const parsed = folderDuplicatesResultSchema.parse({
      totalGroups: commandResult.totalGroups,
      totalDuplicates: commandResult.totalDuplicates,
      reclaimableBytes: commandResult.reclaimableBytes,
      truncated: commandResult.truncated,
      groups: commandResult.groups,
    });

    expect(parsed.totalGroups).toBe(2);
    expect(parsed.totalDuplicates).toBe(2);
    expect(parsed.reclaimableBytes).toBe(largeBytes.length + smallBytes.length);
    expect(parsed.truncated).toBe(false);

    // Groups sorted by reclaimableBytes DESC: large group first, small group second.
    expect(parsed.groups[0]!.sha256).toBe(sha256Hex(largeBytes));
    expect(parsed.groups[0]!.reclaimableBytes).toBe(largeBytes.length);
    expect(parsed.groups[0]!.items.map((item) => item.assetId)).toEqual([
      largeAsset1.assetId,
      largeAsset2.assetId,
    ]);
    expect(parsed.groups[0]!.items[0]!.thumbnailArtifactId).toBe('art_dup_thumb');
    expect(parsed.groups[0]!.items[0]!.rating).toBe(0);
    expect(parsed.groups[0]!.items[0]!.favorite).toBe(false);
    expect(parsed.groups[0]!.items[0]!.tagCount).toBe(0);
    expect(parsed.groups[0]!.items[1]!.thumbnailArtifactId).toBeNull();
    expect(parsed.groups[0]!.items[1]!.rating).toBe(4);
    expect(parsed.groups[0]!.items[1]!.favorite).toBe(true);
    expect(parsed.groups[0]!.items[1]!.tagCount).toBe(2);

    expect(parsed.groups[1]!.sha256).toBe(sha256Hex(smallBytes));
    expect(parsed.groups[1]!.items.map((item) => item.assetId)).toEqual([
      smallAsset1.assetId,
      smallAsset2.assetId,
    ]);

    const flaggedIds = new Set(parsed.groups.flatMap((group) => group.items.map((item) => item.assetId)));
    expect(flaggedIds.has(sameName1.assetId)).toBe(false);
    expect(flaggedIds.has(sameName2.assetId)).toBe(false);

    const sentinelResult = await service.findDuplicateAssetsAsync({
      libraryId: library.libraryId,
      folderId: LIBRARY_ROOT_FOLDER_ID,
    });
    expect(sentinelResult).toEqual(parsed);
  });

  it('scopes managed folder scans to the target folder and its subfolders only', async () => {
    const root = temporaryRoot();
    const stage = path.join(root, 'stage');
    mkdirSync(stage, { recursive: true });

    const service = newService();
    const library = service.createLibrary({ displayName: 'DupScope', selectedParentPath: root });

    const target = service.createManagedFolder({ libraryId: library.libraryId, name: 'Target' });
    const nested = service.createManagedFolder({
      libraryId: library.libraryId,
      parentFolderId: target.folderId,
      name: 'Nested',
    });
    const outside = service.createManagedFolder({ libraryId: library.libraryId, name: 'Outside' });

    const sharedA = Buffer.from('scoped-duplicate-alpha');
    const sharedB = Buffer.from('outside-only-duplicate');

    const fileA1 = path.join(stage, 'a1.bin');
    const fileA2 = path.join(stage, 'a2.bin');
    const fileA3 = path.join(stage, 'a3.bin');
    const fileB1 = path.join(stage, 'b1.bin');
    const fileB2 = path.join(stage, 'b2.bin');

    writeFileSync(fileA1, sharedA);
    writeFileSync(fileA2, sharedA);
    writeFileSync(fileA3, sharedA);
    writeFileSync(fileB1, sharedB);
    writeFileSync(fileB2, sharedB);

    const inTarget = importCopy(service, {
      libraryId: library.libraryId,
      sourcePath: fileA1,
      targetFolderId: target.folderId,
    });
    const inNested = importCopy(service, {
      libraryId: library.libraryId,
      sourcePath: fileA2,
      targetFolderId: nested.folderId,
    });
    const inOutsideA = importCopy(service, {
      libraryId: library.libraryId,
      sourcePath: fileA3,
      targetFolderId: outside.folderId,
    });
    importCopy(service, {
      libraryId: library.libraryId,
      sourcePath: fileB1,
      targetFolderId: outside.folderId,
    });
    importCopy(service, {
      libraryId: library.libraryId,
      sourcePath: fileB2,
    });

    const scoped = await service.findDuplicateAssetsAsync({
      libraryId: library.libraryId,
      folderId: target.folderId,
    });

    expect(scoped.totalGroups).toBe(1);
    expect(scoped.totalDuplicates).toBe(1);
    expect(scoped.reclaimableBytes).toBe(sharedA.length);
    expect(scoped.groups[0]!.items.map((item) => item.assetId)).toEqual([
      inTarget.assetId,
      inNested.assetId,
    ]);
    expect(scoped.groups[0]!.items.some((item) => item.assetId === inOutsideA.assetId)).toBe(false);

    await expect(
      service.findDuplicateAssetsAsync({
        libraryId: library.libraryId,
        folderId: 'missing-folder-id',
      }),
    ).rejects.toThrowError(LibraryServiceError);
  });

  it('finds duplicates in linked folders and virtual subfolders (with and without content_fingerprint) and skips missing/deleted/offline files', async () => {
    const root = temporaryRoot();
    const linkedRoot = path.join(root, 'linked-source');
    const subDir = path.join(linkedRoot, 'sub');
    const otherDir = path.join(linkedRoot, 'other');
    mkdirSync(subDir, { recursive: true });
    mkdirSync(otherDir, { recursive: true });

    const payloadA = Buffer.from('linked-duplicate-bytes-alpha');
    const payloadB = Buffer.from('linked-duplicate-bytes-bravo');

    writeFileSync(path.join(subDir, 'one.png'), payloadA);
    writeFileSync(path.join(subDir, 'two.png'), payloadA);
    writeFileSync(path.join(subDir, 'gone.png'), payloadA);
    writeFileSync(path.join(otherDir, 'three.png'), payloadA);
    writeFileSync(path.join(otherDir, 'b1.png'), payloadB);
    writeFileSync(path.join(otherDir, 'b2.png'), payloadB);
    writeFileSync(path.join(otherDir, 'trashed.png'), payloadB);

    const service = newService();
    const library = service.createLibrary({ displayName: 'DupLinked', selectedParentPath: root });
    const linked = service.importFolderAsLinked({
      libraryId: library.libraryId,
      sourceRootPath: linkedRoot,
    });

    // Clear content_fingerprint on revisions for one group and mark another deleted,
    // and delete one file directly from disk to verify graceful skipping.
    unlinkSync(path.join(subDir, 'gone.png'));
    const db = new TestDatabase(path.join(library.libraryPath, '.serpent', 'library.db'));
    try {
      db.prepare("UPDATE revisions SET content_fingerprint = NULL WHERE asset_id IN (SELECT asset_id FROM assets WHERE relative_file_path LIKE 'sub/%')").run();
      db.prepare("UPDATE assets SET deleted_at = ? WHERE relative_file_path = 'other/trashed.png'").run(
        new Date().toISOString(),
      );
    } finally {
      db.close();
    }

    const subVirtualId = encodeLinkedVirtualFolderId(linked.folderId, 'sub');
    const subResult = await service.findDuplicateAssetsAsync({
      libraryId: library.libraryId,
      folderId: subVirtualId,
    });

    expect(subResult.totalGroups).toBe(1);
    expect(subResult.totalDuplicates).toBe(1);
    expect(subResult.reclaimableBytes).toBe(payloadA.length);
    expect(subResult.groups[0]!.items.map((item) => item.relativePath)).toEqual([
      'sub/one.png',
      'sub/two.png',
    ]);

    const linkedRootResult = await service.findDuplicateAssetsAsync({
      libraryId: library.libraryId,
      folderId: linked.folderId,
    });
    expect(linkedRootResult.totalGroups).toBe(2);
    expect(linkedRootResult.totalDuplicates).toBe(3); // 3 copies of payloadA (2 extra) + 2 copies of payloadB (1 extra)

    // Offline linked folder: files unreachable on disk -> gracefully skipped without throwing.
    const movedOfflinePath = path.join(root, 'linked-source-offline');
    rmSync(movedOfflinePath, { force: true, recursive: true });
    rmSync(linkedRoot, { force: true, recursive: true });
    const offlineResult = await service.findDuplicateAssetsAsync({
      libraryId: library.libraryId,
      folderId: linked.folderId,
    });
    expect(offlineResult.totalGroups).toBe(0);
    expect(offlineResult.totalDuplicates).toBe(0);
    expect(offlineResult.reclaimableBytes).toBe(0);
    expect(offlineResult.groups).toEqual([]);

    await expect(
      service.findDuplicateAssetsAsync({
        libraryId: library.libraryId,
        folderId: encodeLinkedVirtualFolderId('missing-linked-root', 'sub'),
      }),
    ).rejects.toThrowError(LibraryServiceError);
  });

  it('includes nested linked folders when scanning a parent managed folder', async () => {
    const root = temporaryRoot();
    const stage = path.join(root, 'stage');
    const nestedLinkedDir = path.join(root, 'nested-linked');
    mkdirSync(stage, { recursive: true });
    mkdirSync(nestedLinkedDir, { recursive: true });

    const sharedBytes = Buffer.from('cross-managed-and-linked-identical-bytes');
    const managedSource = path.join(stage, 'managed-copy.bin');
    writeFileSync(managedSource, sharedBytes);
    writeFileSync(path.join(nestedLinkedDir, 'linked-copy.bin'), sharedBytes);

    const service = newService();
    const library = service.createLibrary({ displayName: 'DupNestedLinked', selectedParentPath: root });

    const parent = service.createManagedFolder({ libraryId: library.libraryId, name: 'Parent' });
    const child = service.createManagedFolder({
      libraryId: library.libraryId,
      parentFolderId: parent.folderId,
      name: 'Child',
    });

    const managedAsset = importCopy(service, {
      libraryId: library.libraryId,
      sourcePath: managedSource,
      targetFolderId: child.folderId,
    });
    const linked = service.importFolderAsLinked({
      libraryId: library.libraryId,
      sourceRootPath: nestedLinkedDir,
      parentFolderId: parent.folderId,
    });

    const result = await service.findDuplicateAssetsAsync({
      libraryId: library.libraryId,
      folderId: parent.folderId,
    });

    expect(result.totalGroups).toBe(1);
    expect(result.totalDuplicates).toBe(1);
    expect(result.reclaimableBytes).toBe(sharedBytes.length);
    const items = result.groups[0]!.items;
    expect(items).toHaveLength(2);
    expect(items.some((item) => item.assetId === managedAsset.assetId && item.locationKind === 'managed')).toBe(true);
    expect(items.some((item) => item.linkedFolderId === linked.folderId && item.locationKind === 'linked')).toBe(true);
  });

  it('lets small images without a thumbnail be drawn from the original, like the browse grid (#104)', async () => {
    const root = temporaryRoot();
    const stage = path.join(root, 'stage');
    mkdirSync(stage, { recursive: true });

    const service = newService();
    const library = service.createLibrary({ displayName: 'DupSource', selectedParentPath: root });
    const folders = ['Small', 'Unknown', 'Huge', 'Thumbed'].map((name) =>
      service.createManagedFolder({ libraryId: library.libraryId, name }),
    );

    const bytes = Buffer.alloc(2048, 0x42);
    const [small, unknown, huge, thumbed] = folders.map((folder, index) => {
      const source = path.join(stage, `copy-${index}.png`);
      writeFileSync(source, bytes);
      return importCopy(service, {
        libraryId: library.libraryId,
        sourcePath: source,
        targetFolderId: folder.folderId,
      });
    }) as [
      ReturnType<typeof importCopy>,
      ReturnType<typeof importCopy>,
      ReturnType<typeof importCopy>,
      ReturnType<typeof importCopy>,
    ];

    const nowIso = new Date().toISOString();
    const db = new TestDatabase(path.join(library.libraryPath, '.serpent', 'library.db'));
    try {
      const insertArtifact = db.prepare(
        `INSERT INTO revision_artifacts
           (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
            width, height, generator_version, status, generated_at)
         VALUES (?, ?, ?, ?, 16, ?, ?, ?, 'test', 'ready', ?)`,
      );
      // Known small pixel size: eligible for source-direct display.
      insertArtifact.run('meta_small', small.currentRevisionId, 'extracted_metadata', 'application/json', 'meta-small.json', 320, 200, nowIso);
      // Pixel size above the source-direct limit: not eligible.
      insertArtifact.run('meta_huge', huge.currentRevisionId, 'extracted_metadata', 'application/json', 'meta-huge.json', 8000, 6000, nowIso);
      // A real thumbnail artifact: the dialog keeps using it.
      insertArtifact.run('thumb_real', thumbed.currentRevisionId, 'thumbnail', 'image/png', 'thumb.png', 64, 64, nowIso);
    } finally {
      db.close();
    }

    const result = folderDuplicatesResultSchema.parse(
      await service.findDuplicateAssetsAsync({ libraryId: library.libraryId, folderId: null }),
    );
    expect(result.totalGroups).toBe(1);
    const byId = new Map(result.groups[0]!.items.map((item) => [item.assetId, item]));

    const smallItem = byId.get(small.assetId)!;
    expect(smallItem.thumbnailArtifactId).toBeNull();
    expect(smallItem.previewKind).toBe('source');
    expect(smallItem.previewRevisionId).toBe(small.currentRevisionId);

    // No pixel size known yet: stays on the file icon rather than guessing.
    expect(byId.get(unknown.assetId)!.previewKind).toBeUndefined();
    expect(byId.get(unknown.assetId)!.previewRevisionId).toBeUndefined();

    // Too large for the original to be mounted as a card image.
    expect(byId.get(huge.assetId)!.previewKind).toBeUndefined();

    // Has a thumbnail artifact: that is still what the dialog uses.
    expect(byId.get(thumbed.assetId)!.thumbnailArtifactId).toBe('thumb_real');
  });
});
