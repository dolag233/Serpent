import { expect, test, vi } from "vitest";

import {
  tryHandleMediaShellWorkerResult,
  type MediaShellResultRuntime,
} from "../../src/main/library-request/media-shell";

function runtime(overrides?: Partial<MediaShellResultRuntime>): MediaShellResultRuntime {
  return {
    logInfo: vi.fn(),
    logError: vi.fn(),
    openPath: vi.fn(async () => ""),
    showItemInFolder: vi.fn(),
    writeClipboardText: vi.fn(),
    writeClipboardFilePaths: vi.fn(() => true),
    openWith: vi.fn(async () => "opened" as const),
    ...overrides,
  };
}

test("unrelated worker results fall through", async () => {
  await expect(tryHandleMediaShellWorkerResult(
    { type: "folder.list.request", libraryId: "lib-1" },
    { ok: false as const, error: { code: "INTERNAL_ERROR" as const, message: "unused" } },
    runtime(),
  )).resolves.toBeUndefined();
});

test("asset.preview maps a source artifact onto a serpent URL", async () => {
  await expect(tryHandleMediaShellWorkerResult(
    {
      type: "asset.preview.request",
      libraryId: "lib-1",
      assetId: "asset-1",
      mode: "client",
    },
    {
      ok: true,
      type: "media.preview-artifact",
      assetId: "asset-1",
      mediaType: "video",
      status: "ready",
      kind: "webm_proxy",
      mimeType: "video/mp4",
      playbackMode: "source",
      sourceRevisionId: "rev-1",
    },
    runtime(),
  )).resolves.toMatchObject({
    ok: true,
    type: "asset.preview.resolved",
    assetId: "asset-1",
    url: "serpent://source/lib-1/asset-1?revision=rev-1",
    playbackToken: "asset-1:rev-1",
  });
});

test("asset.copy-file-path writes the Worker path to the clipboard", async () => {
  const writeClipboardText = vi.fn();
  await expect(tryHandleMediaShellWorkerResult(
    {
      type: "asset.copy-file-path.request",
      libraryId: "lib-1",
      assetId: "asset-1",
    },
    {
      ok: true,
      type: "media.asset-path",
      assetId: "asset-1",
      absolutePath: "C:\\libraries\\studio\\a.png",
    },
    runtime({ writeClipboardText }),
  )).resolves.toEqual({
    ok: true,
    type: "asset.copy-file-path.requested",
    assetId: "asset-1",
  });
  expect(writeClipboardText).toHaveBeenCalledWith("C:\\libraries\\studio\\a.png");
});

test('cut keeps the entire batch and operation in the OS clipboard and Main identity cache', async () => {
  const deps = runtime({ rememberAssetClipboard: vi.fn() });
  const assetIds = ['one', 'two'];
  const absolutePaths = ['C:\\one.png', 'C:\\two.png'];
  expect(await tryHandleMediaShellWorkerResult(
    { type: 'asset.copy-files.request', libraryId: 'lib', assetIds, operation: 'cut' },
    { ok: true, type: 'media.asset-paths', assetIds, absolutePaths },
    deps,
  )).toEqual({ ok: true, type: 'asset.copy-files.requested', assetIds });
  expect(deps.writeClipboardFilePaths).toHaveBeenCalledWith(absolutePaths, 'cut');
  expect(deps.rememberAssetClipboard).toHaveBeenCalledWith('lib', assetIds, 'cut');
});


test('writes a folder-only cut to the native clipboard and keeps its folder identity in Main', async () => {
  const deps = runtime({ rememberAssetClipboard: vi.fn() });
  const result = await tryHandleMediaShellWorkerResult(
    { type: 'asset.copy-files.request', libraryId: 'lib', assetIds: [], folderIds: ['folder'], operation: 'cut' },
    { ok: true, type: 'media.asset-paths', assetIds: [], folderIds: ['folder'], absolutePaths: ['C:\\Library\\Folder'] }, deps);
  expect(result).toEqual({ ok: true, type: 'asset.copy-files.requested', assetIds: [], folderIds: ['folder'] });
  expect(deps.writeClipboardFilePaths).toHaveBeenCalledWith(['C:\\Library\\Folder'], 'cut');
  expect(deps.rememberAssetClipboard).toHaveBeenCalledWith('lib', [], 'cut', ['folder']);
});

test('returns CLIPBOARD_WRITE_FAILED without remembering cut state when clipboard write fails', async () => {
  const deps = runtime({
    writeClipboardFilePaths: vi.fn(() => false),
    rememberAssetClipboard: vi.fn(),
  });
  const assetResult = await tryHandleMediaShellWorkerResult(
    { type: 'asset.copy-files.request', libraryId: 'lib', assetIds: ['one'], operation: 'cut' },
    { ok: true, type: 'media.asset-paths', assetIds: ['one'], absolutePaths: ['C:\\one.png'] },
    deps,
  );
  expect(assetResult).toMatchObject({ ok: false, error: { code: 'CLIPBOARD_WRITE_FAILED' } });
  expect(deps.rememberAssetClipboard).not.toHaveBeenCalled();

  const folderResult = await tryHandleMediaShellWorkerResult(
    { type: 'folder.copy.request', libraryId: 'lib', folderId: 'folder-1' },
    { ok: true, type: 'folder.path', folderId: 'folder-1', absolutePath: 'C:\\Library\\Folder' },
    deps,
  );
  expect(folderResult).toMatchObject({ ok: false, error: { code: 'CLIPBOARD_WRITE_FAILED' } });
  expect(deps.logError).toHaveBeenCalledTimes(2);
});

test('reveals the folder itself in the file manager instead of entering it', async () => {
  const deps = runtime();
  const result = await tryHandleMediaShellWorkerResult(
    { type: 'folder.open-in-file-manager.request', libraryId: 'lib', folderId: 'folder-1' },
    { ok: true, type: 'folder.path', folderId: 'folder-1', absolutePath: 'fixture/Assets/Example' },
    deps,
  );
  expect(result).toMatchObject({ ok: true, type: 'folder.open-in-file-manager.requested' });
  expect(deps.showItemInFolder).toHaveBeenCalledWith('fixture/Assets/Example');
  expect(deps.openPath).not.toHaveBeenCalled();
});
