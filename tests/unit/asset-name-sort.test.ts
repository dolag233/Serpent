import { describe, expect, it } from 'vitest';

import {
  assetExtensionSortKey,
  assetFilenameFromRelativePath,
  assetFilenameSortKey,
  compareAssetFilenames,
} from '../../src/shared/asset-name-sort';

describe('asset filename natural sort', () => {
  it('extracts basenames regardless of directory separator', () => {
    expect(assetFilenameFromRelativePath('测试10/图01.png')).toBe('图01.png');
    expect(assetFilenameFromRelativePath('a/b/c.png')).toBe('c.png');
    expect(assetFilenameFromRelativePath('single.png')).toBe('single.png');
  });

  it('sorts cross-folder paths by filename using natural numeric order instead of path order', () => {
    const paths = [
      '测试10/图10.png',
      '测试2/图02.png',
      '测试1/图01.png',
      '测试3/图03.png',
    ];
    const sorted = [...paths].sort(compareAssetFilenames);
    expect(sorted).toEqual([
      '测试1/图01.png',
      '测试2/图02.png',
      '测试3/图03.png',
      '测试10/图10.png',
    ]);

    const reversedFolders = [
      '测试1/图10.png',
      '测试3/图02.png',
      '测试10/图01.png',
      '测试2/图03.png',
    ];
    expect([...reversedFolders].sort(compareAssetFilenames)).toEqual([
      '测试10/图01.png',
      '测试3/图02.png',
      '测试2/图03.png',
      '测试1/图10.png',
    ]);
  });

  it('handles multi-digit numbers, leading zeroes, case-insensitivity, and identical filenames cleanly', () => {
    const filenames = [
      'dirB/item100.png',
      'dirA/item2.png',
      'dirC/Item10.png',
      'dirD/item1.png',
      'dirA/a1.png',
      'dirB/B1.png',
      'dirA/a01.png',
      'dirB/same.png',
      'dirA/same.png',
    ];
    expect([...filenames].sort(compareAssetFilenames)).toEqual([
      'dirA/a01.png',
      'dirA/a1.png',
      'dirB/B1.png',
      'dirD/item1.png',
      'dirA/item2.png',
      'dirC/Item10.png',
      'dirB/item100.png',
      'dirA/same.png',
      'dirB/same.png',
    ]);
    expect(assetFilenameSortKey('x/img2.png') < assetFilenameSortKey('a/img10.png')).toBe(true);
  });

  it('extracts lowercase extensions from basenames without leaking dotted directories or dotfiles', () => {
    expect(assetExtensionSortKey('clips/clip_0001.MP4')).toBe('mp4');
    expect(assetExtensionSortKey('clips/clip_0001.lrf')).toBe('lrf');
    expect(assetExtensionSortKey('dir\\archive.tar.gz')).toBe('gz');
    expect(assetExtensionSortKey('folder.v1/README')).toBe('');
    expect(assetExtensionSortKey('config/.gitignore')).toBe('');
    expect(assetExtensionSortKey('notes/draft.')).toBe('');
    expect(assetExtensionSortKey('noext')).toBe('');
  });
});
