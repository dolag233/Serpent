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

describe('Worker catalog extension sort', () => {
  it('groups assets by lowercase extension with natural filename tie-breaking and keeps extensionless names last', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'serpent-ext-sort-'));
    tempRoots.push(root);
    const service = new LibraryService();
    openServices.push(service);
    const created = service.createLibrary({
      displayName: 'ExtSortLib',
      selectedParentPath: root,
    });
    const libraryId = created.libraryId;

    const folder = service.createManagedFolder({ libraryId, name: 'v1.2' });
    const sourceDir = path.join(root, 'src');
    mkdirSync(sourceDir, { recursive: true });

    const filenames = [
      'clip_10.MP4',
      'clip_2.mp4',
      'clip_1.LRF',
      'clip_2.lrf',
      'cover.JPG',
      'README',
    ];
    for (const filename of filenames) {
      const sourcePath = path.join(sourceDir, filename);
      writeFileSync(sourcePath, `content-${filename}`);
      importNoConflict(service, libraryId, sourcePath, folder.folderId);
    }

    const asc = service.searchAssets({
      libraryId,
      sort: { field: 'extension', order: 'asc' },
      limit: 50,
      offset: 0,
    });
    expect(asc.items.map((item) => item.displayName)).toEqual([
      'cover.JPG',
      'clip_1.LRF',
      'clip_2.lrf',
      'clip_2.mp4',
      'clip_10.MP4',
      'README',
    ]);

    const desc = service.searchAssets({
      libraryId,
      sort: { field: 'extension', order: 'desc' },
      limit: 50,
      offset: 0,
    });
    expect(desc.items.map((item) => item.displayName)).toEqual([
      'clip_2.mp4',
      'clip_10.MP4',
      'clip_1.LRF',
      'clip_2.lrf',
      'cover.JPG',
      'README',
    ]);

    const session = service.createBrowseSession({
      libraryId,
      libraryGeneration: 1,
      query: null,
      sort: { field: 'extension', order: 'asc' },
      limit: 50,
    });
    expect(session.items.map((item) => item.displayName)).toEqual(
      asc.items.map((item) => item.displayName),
    );
  });
});
