import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { sortDefinitionSchema } from '../../src/shared/asset-types';
import { PUBLIC_ERROR_MESSAGES } from '../../src/shared/protocol/errors';
import {
  executeAutomationReadOnlyWorkerCommand,
  isAutomationReadOnlyWorkerCommand,
} from '../../src/worker/automation-readonly-command-executor';
import { dispatchAutomationReadOnlyRequest } from '../../src/worker/automation-readonly-dispatch';
import { LibraryService } from '../../src/worker/library-service';

const roots: string[] = [];
const services: LibraryService[] = [];

afterEach(() => {
  for (const service of services.splice(0)) service.closeAll();
  for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true });
});

function digest(filename: string): string {
  return createHash('sha256').update(readFileSync(filename)).digest('hex');
}

describe('Automation read-only Worker dispatch', () => {
  it('orders only requested IDs exactly like browse for every sort field and direction', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'serpent-sort-scope-'));
    roots.push(root);
    const service = new LibraryService();
    services.push(service);
    const { libraryId } = service.createLibrary({ displayName: 'Sort', selectedParentPath: root });
    const sourcePaths = ['page-10.txt', 'page-2.txt', 'page-3.md', 'other.txt'].map((name, index) => {
      const file = path.join(root, name);
      writeFileSync(file, 'a'.repeat(index + 1));
      return file;
    });
    await service.prepareOrExecuteImportCancellable({ libraryId, sourceKind: 'files', sourcePaths });
    const assetIds = service.listAssets({ libraryId, recursive: true })
      .filter(asset => asset.displayName.startsWith('page-')).map(asset => asset.assetId);
    expect(assetIds).toHaveLength(3);
    for (const field of sortDefinitionSchema.shape.field.options) {
      for (const order of ['asc', 'desc'] as const) {
        const sort = { field, order };
        const expected = service.searchAssets({ libraryId, sort, idsOnly: true }).assetIds!
          .filter(id => assetIds.includes(id));
        const result = await executeAutomationReadOnlyWorkerCommand(service, {
          type: 'asset.list', libraryId, recursive: true, assetIds, orderOnly: sort,
        });
        expect(result).toMatchObject({ ok: true, assets: [], orderedIds: expected });
      }
    }
  });

  it('does not admit mutating Worker commands', () => {
    expect(isAutomationReadOnlyWorkerCommand({
      type: 'tag.create',
      libraryId: 'library-1',
      name: 'new-tag',
    })).toBe(false);
  });

  it('fails closed at the actual automation dispatch boundary instead of falling through to desktop writes', async () => {
    let createTagCalls = 0;
    const service = {
      createTag: () => {
        createTagCalls++;
        return { tagId: 'forbidden', name: 'forbidden', assetCount: 0 };
      },
    } as unknown as LibraryService;

    const result = await dispatchAutomationReadOnlyRequest(service, {
      requestId: 'automation-write-rejected',
      dispatch: 'automation-readonly',
      command: { type: 'tag.create', libraryId: 'library-1', name: 'forbidden' },
    });

    expect(result).toEqual({
      ok: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: PUBLIC_ERROR_MESSAGES.INTERNAL_ERROR,
      },
    });
    expect(createTagCalls).toBe(0);
  });

  it('uses the existing LibraryService read path without changing library bytes', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'serpent-automation-readonly-'));
    roots.push(root);
    const service = new LibraryService();
    services.push(service);
    const library = service.createLibrary({
      displayName: 'Automation read only',
      selectedParentPath: root,
    });
    const databasePath = path.join(library.libraryPath, '.serpent', 'library.db');
    const before = digest(databasePath);

    const result = await executeAutomationReadOnlyWorkerCommand(service, {
      type: 'tag.list',
      libraryId: library.libraryId,
    });

    expect(result).toEqual({ ok: true, type: 'tag.list', tags: [] });
    expect(digest(databasePath)).toBe(before);
  });

  it('serves automation file-operation previews only through the readonly dispatcher', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'serpent-automation-plan-'));
    roots.push(root);
    const service = new LibraryService();
    services.push(service);
    const library = service.createLibrary({
      displayName: 'Automation plan',
      selectedParentPath: root,
    });
    const databasePath = path.join(library.libraryPath, '.serpent', 'library.db');
    const before = digest(databasePath);

    const result = await dispatchAutomationReadOnlyRequest(service, {
      requestId: 'automation-plan',
      dispatch: 'automation-readonly',
      command: {
        type: 'automation.file-operation-plan',
        libraryId: library.libraryId,
        operation: 'trash',
        assetIds: ['missing-asset'],
      },
    });

    expect(result).toMatchObject({
      ok: true,
      type: 'automation.file-operation-planned',
      targetCount: 1,
      executableCount: 0,
      blockedCount: 1,
      undoSupported: true,
    });
    expect(digest(databasePath)).toBe(before);
  });

  it('admits asset.content.read through the readonly executor', async () => {
    let readCalls = 0;
    const service = {
      readManagedAssetContent: (command: { assetId: string; maxBytes: number }) => {
        readCalls += 1;
        expect(command).toEqual({
          type: 'asset.content.read',
          libraryId: 'library-1',
          assetId: 'asset-1',
          maxBytes: 4,
        });
        return {
          assetId: 'asset-1',
          revisionId: 'revision-1',
          byteSize: 8,
          dataBase64: 'AQIDBA==',
          truncated: true,
          mimeType: 'image/png',
        };
      },
    } as unknown as LibraryService;

    expect(isAutomationReadOnlyWorkerCommand({
      type: 'asset.content.read',
      libraryId: 'library-1',
      assetId: 'asset-1',
      maxBytes: 4,
    })).toBe(true);

    const result = await executeAutomationReadOnlyWorkerCommand(service, {
      type: 'asset.content.read',
      libraryId: 'library-1',
      assetId: 'asset-1',
      maxBytes: 4,
    });

    expect(result).toEqual({
      ok: true,
      type: 'asset.content.read',
      assetId: 'asset-1',
      revisionId: 'revision-1',
      byteSize: 8,
      dataBase64: 'AQIDBA==',
      truncated: true,
      mimeType: 'image/png',
    });
    expect(readCalls).toBe(1);
  });

  it('reads the current AI layer without mutating the library', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'serpent-automation-ai-readonly-'));
    roots.push(root);
    const sourcePath = path.join(root, 'asset.txt');
    writeFileSync(sourcePath, 'AI result fixture');
    const service = new LibraryService();
    services.push(service);
    const library = service.createLibrary({
      displayName: 'Automation AI read only',
      selectedParentPath: root,
    });
    const imported = service.prepareOrExecuteImport({
      libraryId: library.libraryId,
      sourceKind: 'files',
      sourcePaths: [sourcePath],
    });
    if (!('assets' in imported) || imported.assets.length !== 1) {
      throw new Error('Expected one imported asset.');
    }
    const assetId = imported.assets[0]!.assetId;
    service.writeAiAnalysisResult({
      libraryId: library.libraryId,
      assetId,
      description: 'AI generated description',
      tags: ['cloud', 'cumulus'],
      rating: 4,
      modelId: 'test-model',
      modelVersion: 'test-model-v1',
      enabledFields: { description: true, tags: true, rating: true },
    });

    const databasePath = path.join(library.libraryPath, '.serpent', 'library.db');
    const before = digest(databasePath);
    const result = await executeAutomationReadOnlyWorkerCommand(service, {
      type: 'ai.content.get',
      libraryId: library.libraryId,
      assetId,
    });

    expect(result).toEqual({
      ok: true,
      type: 'ai.content.got',
      assetId,
      description: 'AI generated description',
      tags: ['cloud', 'cumulus'],
      rating: 4,
      modelVersion: 'test-model-v1',
    });
    expect(digest(databasePath)).toBe(before);
  });
});
