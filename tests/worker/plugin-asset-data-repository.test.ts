import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { LibraryService } from '../../src/worker/library-service';
import {
  PLUGIN_ASSET_DATA_MAX_KEYS_PER_ASSET,
  PLUGIN_ASSET_DATA_MAX_VALUE_BYTES,
  PluginAssetDataError,
} from '../../src/worker/plugin-asset-data-repository';

describe('plugin per-asset custom data repository (v62)', () => {
  const roots: string[] = [];

  afterEach(() => {
    while (roots.length > 0) {
      const root = roots.pop();
      if (root !== undefined) rmSync(root, { recursive: true, force: true });
    }
  });

  function setupLibraryWithAsset() {
    const root = mkdtempSync(path.join(tmpdir(), 'serpent-plugin-asset-data-'));
    roots.push(root);
    const service = new LibraryService();
    const library = service.createLibrary({
      displayName: 'Plugin Asset Data',
      selectedParentPath: root,
    });
    const source = path.join(root, 'sample.png');
    writeFileSync(source, 'asset-content');
    const imported = service.prepareOrExecuteImport({
      libraryId: library.libraryId,
      sourceKind: 'files',
      sourcePaths: [source],
    });
    if ('importId' in imported) throw new Error('Unexpected import conflict.');
    const assetId = imported.assets[0]!.assetId;
    return { root, service, library, assetId };
  }

  it('stores, reads, lists, deletes, and isolates plugin data per asset across reopens', () => {
    const { service, library, assetId } = setupLibraryWithAsset();
    try {
      expect(service.getPluginAssetData({
        libraryId: library.libraryId,
        assetId,
        pluginId: 'com.example.alpha',
        key: 'hover-config',
      })).toEqual({ value: null, updatedAt: null });

      const written = service.setPluginAssetData({
        libraryId: library.libraryId,
        assetId,
        pluginId: 'com.example.alpha',
        key: 'hover-config',
        value: { fps: 24, loop: true, bookmarks: [0.2, 0.7] },
      });
      expect(written.ok).toBe(true);
      expect(typeof written.updatedAt).toBe('string');

      service.setPluginAssetData({
        libraryId: library.libraryId,
        assetId,
        pluginId: 'com.example.alpha',
        key: 'annotation',
        value: 'Hero idle loop',
      });
      service.setPluginAssetData({
        libraryId: library.libraryId,
        assetId,
        pluginId: 'com.example.beta',
        key: 'hover-config',
        value: { differentPlugin: true },
      });

      expect(service.listPluginAssetDataKeys({
        libraryId: library.libraryId,
        assetId,
        pluginId: 'com.example.alpha',
      })).toEqual({ keys: ['annotation', 'hover-config'] });

      expect(service.getPluginAssetData({
        libraryId: library.libraryId,
        assetId,
        pluginId: 'com.example.alpha',
        key: 'hover-config',
      }).value).toEqual({ fps: 24, loop: true, bookmarks: [0.2, 0.7] });

      expect(service.getPluginAssetData({
        libraryId: library.libraryId,
        assetId,
        pluginId: 'com.example.beta',
        key: 'hover-config',
      }).value).toEqual({ differentPlugin: true });

      service.closeLibrary(library.libraryId);
      const reopened = service.openLibrary(library.libraryPath);
      expect(service.getPluginAssetData({
        libraryId: reopened.libraryId,
        assetId,
        pluginId: 'com.example.alpha',
        key: 'hover-config',
      }).value).toEqual({ fps: 24, loop: true, bookmarks: [0.2, 0.7] });

      expect(service.deletePluginAssetData({
        libraryId: reopened.libraryId,
        assetId,
        pluginId: 'com.example.alpha',
        key: 'annotation',
      })).toEqual({ deleted: true });
      expect(service.deletePluginAssetData({
        libraryId: reopened.libraryId,
        assetId,
        pluginId: 'com.example.alpha',
        key: 'annotation',
      })).toEqual({ deleted: false });

      service.closeLibrary(reopened.libraryId);
    } finally {
      try {
        service.closeLibrary(library.libraryId);
      } catch {
        // Ignore if already closed.
      }
    }
  });

  it('validates keys, missing assets, size cap, key cap, and cascades on asset deletion', () => {
    const { service, library, assetId } = setupLibraryWithAsset();
    try {
      expect(() => service.setPluginAssetData({
        libraryId: library.libraryId,
        assetId,
        pluginId: 'com.example.alpha',
        key: '../bad-key',
        value: 'x',
      })).toThrowError(PluginAssetDataError);

      expect(() => service.setPluginAssetData({
        libraryId: library.libraryId,
        assetId: 'missing-asset-id',
        pluginId: 'com.example.alpha',
        key: 'valid-key',
        value: 'x',
      })).toThrowError(PluginAssetDataError);

      const oversized = 'a'.repeat(PLUGIN_ASSET_DATA_MAX_VALUE_BYTES + 1);
      expect(() => service.setPluginAssetData({
        libraryId: library.libraryId,
        assetId,
        pluginId: 'com.example.alpha',
        key: 'oversized',
        value: oversized,
      })).toThrowError(PluginAssetDataError);

      for (let i = 0; i < PLUGIN_ASSET_DATA_MAX_KEYS_PER_ASSET; i += 1) {
        service.setPluginAssetData({
          libraryId: library.libraryId,
          assetId,
          pluginId: 'com.example.alpha',
          key: `k-${i}`,
          value: i,
        });
      }
      expect(() => service.setPluginAssetData({
        libraryId: library.libraryId,
        assetId,
        pluginId: 'com.example.alpha',
        key: 'overflow-key',
        value: 1,
      })).toThrowError(PluginAssetDataError);

      // Move to trash & permanently delete to verify ON DELETE CASCADE.
      service.trashSelection({ libraryId: library.libraryId, assetIds: [assetId], folderIds: [] });
      service.emptyTrash(library.libraryId);
      expect(service.listPluginAssetDataKeys({
        libraryId: library.libraryId,
        assetId,
        pluginId: 'com.example.alpha',
      })).toEqual({ keys: [] });
    } finally {
      service.closeLibrary(library.libraryId);
    }
  });
});
