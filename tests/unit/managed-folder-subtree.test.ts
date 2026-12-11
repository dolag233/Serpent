import { describe, expect, it } from 'vitest';

import { managedFolderSubtree } from '../../src/renderer/managed-folder-subtree';

describe('managed folder subtree', () => {
  it('counts assets across the moved folder and all nested folders', () => {
    const result = managedFolderSubtree('root', [
      { folderId: 'root', parentFolderId: null, directAssetCount: 2 },
      { folderId: 'child', parentFolderId: 'root', directAssetCount: 3 },
      { folderId: 'grandchild', parentFolderId: 'child', directAssetCount: 5 },
      { folderId: 'sibling', parentFolderId: null, directAssetCount: 7 },
    ]);

    expect(result.assetCount).toBe(10);
    expect([...result.folderIds]).toEqual(['root', 'child', 'grandchild']);
  });

  it('keeps a folder with no descendants and no assets in the move set', () => {
    const result = managedFolderSubtree('empty', [
      { folderId: 'empty', parentFolderId: null, directAssetCount: 0 },
      { folderId: 'other', parentFolderId: null, directAssetCount: 1 },
    ]);

    expect(result.assetCount).toBe(0);
    expect([...result.folderIds]).toEqual(['empty']);
  });
});
