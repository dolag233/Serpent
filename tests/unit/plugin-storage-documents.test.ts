import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  MAX_PLUGIN_DOCUMENT_BYTES,
  PluginStorageStore,
} from '../../src/main/plugin-storage-store';
import type { PluginStorageStoreError } from '../../src/main/plugin-storage-store';

const roots: string[] = [];

function temporaryRoot(prefix: string): string {
  const root = mkdtempSync(path.join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('PluginStorageStore structured documents', () => {
  it('writes, reads, lists, and deletes >64KB structured documents in library and user scopes', async () => {
    const userData = temporaryRoot('serpent-plugin-doc-user-');
    const library = temporaryRoot('serpent-plugin-doc-library-');
    const store = new PluginStorageStore(userData);

    const payload = {
      version: 1,
      presets: Array.from({ length: 1_200 }, (_, i) => ({
        id: `preset-${i}`,
        label: `Preset item ${i}`,
        params: { exposure: i * 0.01, gain: [1, 1.1, 0.95] },
      })),
    };
    expect(Buffer.byteLength(JSON.stringify(payload), 'utf8')).toBeGreaterThan(64 * 1024);

    await store.execute({
      operation: 'write-document',
      scope: 'library',
      pluginId: 'com.example.board',
      libraryId: 'lib-1',
      libraryDirectory: library,
      documentId: 'scene-graph',
      value: payload,
      permissions: ['storage.write', 'storage.read'],
    });
    await store.execute({
      operation: 'write-document',
      scope: 'user',
      pluginId: 'com.example.board',
      libraryId: 'lib-1',
      libraryDirectory: library,
      documentId: 'workspace-layout',
      value: { split: 0.3 },
      permissions: ['storage.write', 'storage.read'],
    });

    await expect(store.execute({
      operation: 'list-documents',
      scope: 'library',
      pluginId: 'com.example.board',
      libraryId: 'lib-1',
      libraryDirectory: library,
      permissions: ['storage.read'],
    })).resolves.toEqual({ documents: ['scene-graph'] });

    await expect(store.execute({
      operation: 'read-document',
      scope: 'library',
      pluginId: 'com.example.board',
      libraryId: 'lib-1',
      libraryDirectory: library,
      documentId: 'scene-graph',
      permissions: ['storage.read'],
    })).resolves.toEqual({ value: payload });

    const savedUserDoc = path.join(userData, 'plugin-files', 'com.example.board', 'documents', 'workspace-layout.json');
    expect(JSON.parse(readFileSync(savedUserDoc, 'utf8'))).toEqual({ split: 0.3 });

    await expect(store.execute({
      operation: 'delete-document',
      scope: 'library',
      pluginId: 'com.example.board',
      libraryId: 'lib-1',
      libraryDirectory: library,
      documentId: 'scene-graph',
      permissions: ['storage.write'],
    })).resolves.toEqual({ deleted: true });

    await expect(store.execute({
      operation: 'read-document',
      scope: 'library',
      pluginId: 'com.example.board',
      libraryId: 'lib-1',
      libraryDirectory: library,
      documentId: 'scene-graph',
      permissions: ['storage.read'],
    })).resolves.toEqual({ value: null });
  });

  it('rejects oversized documents, invalid document ids, and missing permissions', async () => {
    const userData = temporaryRoot('serpent-plugin-doc-guard-user-');
    const library = temporaryRoot('serpent-plugin-doc-guard-lib-');
    const store = new PluginStorageStore(userData);

    await expect(store.execute({
      operation: 'write-document',
      scope: 'library',
      pluginId: 'com.example.board',
      libraryId: 'lib-1',
      libraryDirectory: library,
      documentId: '../escape',
      value: { ok: true },
      permissions: ['storage.write'],
    })).rejects.toMatchObject({
      code: 'PLUGIN_STORAGE_KEY_INVALID',
    } satisfies Partial<PluginStorageStoreError>);

    await expect(store.execute({
      operation: 'write-document',
      scope: 'library',
      pluginId: 'com.example.board',
      libraryId: 'lib-1',
      libraryDirectory: library,
      documentId: 'huge',
      value: 'x'.repeat(MAX_PLUGIN_DOCUMENT_BYTES + 1),
      permissions: ['storage.write'],
    })).rejects.toMatchObject({
      code: 'PLUGIN_STORAGE_VALUE_INVALID',
    } satisfies Partial<PluginStorageStoreError>);

    await expect(store.execute({
      operation: 'read-document',
      scope: 'library',
      pluginId: 'com.example.board',
      libraryId: 'lib-1',
      libraryDirectory: library,
      documentId: 'scene-graph',
      permissions: [],
    })).rejects.toMatchObject({
      code: 'PLUGIN_STORAGE_PERMISSION',
    } satisfies Partial<PluginStorageStoreError>);
  });
});
