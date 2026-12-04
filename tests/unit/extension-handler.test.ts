import { expect, test, vi } from 'vitest';

import { executeExtensionWorkerCommand } from '../../src/worker/handlers/extension';
import type { LibraryService } from '../../src/worker/library-service';
import type { WorkerRequest } from '../../src/shared/protocol/requests';

function extensionRequest(command: WorkerRequest['command']): WorkerRequest {
  return { requestId: 'req-1', command };
}

test('extension.save-from-url schedules a mutation thumbnail', async () => {
  const asset = { assetId: 'asset-1' };
  const libraryService = {
    saveAssetFromUrl: vi.fn(async () => ({ asset })),
  } as unknown as LibraryService;
  const scheduleMutationThumbnails = vi.fn();

  await expect(executeExtensionWorkerCommand(
    libraryService,
    extensionRequest({
      type: 'extension.save-from-url',
      libraryId: 'lib-1',
      mediaUrl: 'https://example.com/hero.png',
    }),
    { scheduleMutationThumbnails },
  )).resolves.toEqual({
    ok: true,
    type: 'extension.asset-saved',
    asset,
  });
  expect(scheduleMutationThumbnails).toHaveBeenCalledWith('lib-1', ['asset-1']);
});

test('extension.save-from-file schedules a mutation thumbnail', async () => {
  const asset = { assetId: 'asset-2' };
  const libraryService = {
    saveAssetFromFile: vi.fn(async () => ({ asset })),
  } as unknown as LibraryService;
  const scheduleMutationThumbnails = vi.fn();

  await expect(executeExtensionWorkerCommand(
    libraryService,
    extensionRequest({
      type: 'extension.save-from-file',
      kind: 'image',
      libraryId: 'lib-1',
      stagedFilePath: 'C:\\temp\\staged.png',
      contentType: 'image/png',
      filename: 'hero.png',
    }),
    { scheduleMutationThumbnails },
  )).resolves.toEqual({
    ok: true,
    type: 'extension.asset-saved',
    asset,
  });
  expect(scheduleMutationThumbnails).toHaveBeenCalledWith('lib-1', ['asset-2']);
});

test('extension.save-from-file accepts audio and schedules a mutation thumbnail', async () => {
  const asset = { assetId: 'asset-audio' };
  const libraryService = {
    saveAssetFromFile: vi.fn(async () => ({ asset })),
  } as unknown as LibraryService;
  const scheduleMutationThumbnails = vi.fn();

  await expect(executeExtensionWorkerCommand(
    libraryService,
    extensionRequest({
      type: 'extension.save-from-file',
      kind: 'audio',
      libraryId: 'lib-1',
      stagedFilePath: 'C:\\temp\\staged.mp3',
      contentType: 'audio/mpeg',
      filename: 'theme.mp3',
    }),
    { scheduleMutationThumbnails },
  )).resolves.toEqual({
    ok: true,
    type: 'extension.asset-saved',
    asset,
  });
  expect(scheduleMutationThumbnails).toHaveBeenCalledWith('lib-1', ['asset-audio']);
});

test('extension save commands report duplicates without scheduling thumbnail work', async () => {
  const asset = { assetId: 'asset-existing' };
  const libraryService = {
    saveAssetFromUrl: vi.fn(async () => ({ asset, duplicate: true as const })),
    saveAssetFromFile: vi.fn(async () => ({ asset, duplicate: true as const })),
  } as unknown as LibraryService;
  const scheduleMutationThumbnails = vi.fn();
  const hooks = { scheduleMutationThumbnails };

  await expect(executeExtensionWorkerCommand(
    libraryService,
    extensionRequest({
      type: 'extension.save-from-url',
      libraryId: 'lib-1',
      mediaUrl: 'https://example.com/hero.png',
    }),
    hooks,
  )).resolves.toEqual({
    ok: true,
    type: 'extension.asset-saved',
    asset,
    duplicate: true,
  });

  await expect(executeExtensionWorkerCommand(
    libraryService,
    extensionRequest({
      type: 'extension.save-from-file',
      kind: 'image',
      libraryId: 'lib-1',
      stagedFilePath: 'C:\\temp\\staged.png',
      contentType: 'image/png',
      filename: 'hero.png',
    }),
    hooks,
  )).resolves.toEqual({
    ok: true,
    type: 'extension.asset-saved',
    asset,
    duplicate: true,
  });

  expect(scheduleMutationThumbnails).not.toHaveBeenCalled();
});
