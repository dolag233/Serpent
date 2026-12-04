import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { LibraryService } from '../../src/worker/library-service';
import { importNoConflict } from './import-no-conflict';

const tempRoots: string[] = [];
const openServices: LibraryService[] = [];

afterEach(async () => {
  for (const service of openServices.splice(0)) {
    service.closeAll();
  }
  for (const root of tempRoots.splice(0)) {
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

describe('Worker catalog name sort (Issue #103)', () => {
  it('sorts cross-folder collections, all-assets, layouts, browse sessions, and collection listings by filename in natural numeric order', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'serpent-name-sort-'));
    tempRoots.push(root);
    const service = new LibraryService();
    openServices.push(service);
    const created = service.createLibrary({
      displayName: 'NameSortLib',
      selectedParentPath: root,
    });
    const libraryId = created.libraryId;

    const folderSpecs = ['测试1', '测试2', '测试3', '测试10'] as const;
    const folders = folderSpecs.map((name) =>
      service.createManagedFolder({ libraryId, name }),
    );

    const fileMap = [
      { folder: folders[3]!, filename: '图01.png' },
      { folder: folders[1]!, filename: '图10.png' },
      { folder: folders[0]!, filename: '图03.png' },
      { folder: folders[2]!, filename: '图02.png' },
      { folder: folders[3]!, filename: 'asset2.png' },
      { folder: folders[0]!, filename: 'Asset10.png' },
    ];

    const assetIdsByName = new Map<string, string>();
    for (const entry of fileMap) {
      const sourceDir = path.join(root, entry.folder.name);
      mkdirSync(sourceDir, { recursive: true });
      const sourcePath = path.join(sourceDir, entry.filename);
      writeFileSync(sourcePath, `content-${entry.filename}`);
      const imported = importNoConflict(service, libraryId, sourcePath, entry.folder.folderId);
      assetIdsByName.set(entry.filename, imported.assets[0]!.assetId);
    }

    const collection = service.createCollection({
      libraryId,
      name: '测试合集',
    });
    service.addCollectionAssets({
      libraryId,
      collectionId: collection.collectionId,
      assetIds: [...assetIdsByName.values()],
    });

    const expectedAsc = [
      'asset2.png',
      'Asset10.png',
      '图01.png',
      '图02.png',
      '图03.png',
      '图10.png',
    ];

    const colAsc = service.searchAssets({
      libraryId,
      scope: { kind: 'collection', collectionId: collection.collectionId, recursive: false },
      sort: { field: 'name', order: 'asc' },
      limit: 50,
      offset: 0,
    });
    expect(colAsc.items.map((item) => item.displayName)).toEqual(expectedAsc);

    const colDesc = service.searchAssets({
      libraryId,
      scope: { kind: 'collection', collectionId: collection.collectionId, recursive: false },
      sort: { field: 'name', order: 'desc' },
      limit: 50,
      offset: 0,
    });
    expect(colDesc.items.map((item) => item.displayName)).toEqual([...expectedAsc].reverse());

    const allAsc = service.searchAssets({
      libraryId,
      sort: { field: 'name', order: 'asc' },
      limit: 50,
      offset: 0,
    });
    expect(allAsc.items.map((item) => item.displayName)).toEqual(expectedAsc);

    const layoutAsc = service.searchAssets({
      libraryId,
      sort: { field: 'name', order: 'asc' },
      layoutOnly: true,
    });
    expect(layoutAsc.layout?.map((entry) => entry.displayName)).toEqual(expectedAsc);

    const session = service.createBrowseSession({
      libraryId,
      libraryGeneration: 1,
      scope: { kind: 'collection', collectionId: collection.collectionId, recursive: false },
      query: null,
      sort: { field: 'name', order: 'asc' },
      limit: 50,
    });
    expect(session.items.map((item) => item.displayName)).toEqual(expectedAsc);

    const parentCol = service.createCollection({
      libraryId,
      name: '父合集',
    });
    const childColA = service.createCollection({
      libraryId,
      parentId: parentCol.collectionId,
      name: '子合集A',
    });
    const childColB = service.createCollection({
      libraryId,
      parentId: parentCol.collectionId,
      name: '子合集B',
    });
    service.addCollectionAssets({
      libraryId,
      collectionId: childColA.collectionId,
      assetIds: [assetIdsByName.get('图10.png')!],
    });
    service.addCollectionAssets({
      libraryId,
      collectionId: childColB.collectionId,
      assetIds: [assetIdsByName.get('图02.png')!],
    });
    const listedTieBreak = service.listCollectionAssets({
      libraryId,
      collectionId: parentCol.collectionId,
      recursive: true,
    });
    expect(listedTieBreak.map((item) => item.displayName)).toEqual(['图02.png', '图10.png']);
  });
});
