// @vitest-environment happy-dom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AssetSummary } from "../../src/shared/asset-types";
import { useBrowseCommandKeyboard } from "../../src/renderer/use-browse-command-keyboard";

function makeAsset(overrides: Partial<AssetSummary> = {}): AssetSummary {
  return {
    assetId: "asset-viewed",
    libraryId: "lib-1",
    locationKind: "managed",
    folderId: "folder-1",
    linkedFolderId: null,
    displayName: "sample.png",
    relativeFilePath: "sample.png",
    extension: ".png",
    mediaKind: "image",
    mimeType: "image/png",
    byteSize: 1024,
    width: 100,
    height: 100,
    durationMs: null,
    rating: 0,
    favorite: false,
    description: "",
    label: null,
    palette: [],
    tags: [],
    collectionIds: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    modifiedAt: "2026-01-01T00:00:00.000Z",
    importedAt: "2026-01-01T00:00:00.000Z",
    deletedAt: null,
    availability: "available",
    thumbnailArtifactId: null,
    previewArtifactId: null,
    displayArtifactId: null,
    ...overrides,
  } as AssetSummary;
}

describe("useBrowseCommandKeyboard viewer copy (Ctrl+C / ⌘C)", () => {
  let root: Root | undefined;
  let container: HTMLDivElement | undefined;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  });

  afterEach(async () => {
    await act(async () => {
      root?.unmount();
    });
    root = undefined;
    container?.remove();
    container = undefined;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function mountHarness(
    overrides: Partial<{
      previewOpen: boolean;
      showTrash: boolean;
      platform: "windows" | "mac";
      asset: AssetSummary;
      onCopyFiles: (ids: string[]) => void;
    }> = {},
  ) {
    const asset = overrides.asset ?? makeAsset();
    const onCopyFiles = overrides.onCopyFiles ?? vi.fn();

    function Harness() {
      useBrowseCommandKeyboard({
        enabled: true,
        platform: overrides.platform ?? "windows",
        previewOpen: overrides.previewOpen ?? true,
        showTrash: overrides.showTrash ?? false,
        activeCollectionId: null,
        libraryOpen: true,
        busy: false,
        selectedAsset: asset,
        selectedAssets: [asset],
        selectedAssetIds: [asset.assetId],
        pasteDestinationFolderId: null,
        diskDeleteAssetIds: [],
        diskDeleteFolderIds: [],
        searchInputRef: { current: null },
        onOpenExternal: vi.fn(),
        onTrashManaged: vi.fn(),
        onRename: vi.fn(),
        onCopyFiles,
        onCopyFilePath: vi.fn(),
        onPasteIntoFolder: vi.fn(),
        onRevealInFolder: vi.fn(),
        onShowInLibraryFolder: vi.fn(),
        onDiskDelete: vi.fn(),
        onPermanentDelete: vi.fn(),
        onRemoveFromCurrentCollection: vi.fn(),
        onRefreshDisk: vi.fn(),
      });
      return null;
    }

    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(createElement(Harness));
    });

    return { onCopyFiles, asset };
  }

  it("copies the active viewed asset on Ctrl+C / ⌘C in viewer mode", async () => {
    const { onCopyFiles, asset } = await mountHarness({ platform: "windows" });

    const event = new KeyboardEvent("keydown", {
      key: "c",
      code: "KeyC",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => {
      document.dispatchEvent(event);
    });

    expect(event.defaultPrevented).toBe(true);
    expect(onCopyFiles).toHaveBeenCalledWith([asset.assetId]);
  });

  it("preserves native text copy when DOM text is selected in viewer mode", async () => {
    vi.spyOn(window, "getSelection").mockReturnValue({
      isCollapsed: false,
      toString: () => "highlighted snippet",
    } as Selection);

    const { onCopyFiles } = await mountHarness({ platform: "windows" });

    const event = new KeyboardEvent("keydown", {
      key: "c",
      code: "KeyC",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => {
      document.dispatchEvent(event);
    });

    expect(event.defaultPrevented).toBe(false);
    expect(onCopyFiles).not.toHaveBeenCalled();
  });

  it("skips unavailable viewed assets on Ctrl+C", async () => {
    const { onCopyFiles } = await mountHarness({
      asset: makeAsset({ availability: "missing" }),
    });

    const event = new KeyboardEvent("keydown", {
      key: "c",
      code: "KeyC",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    await act(async () => {
      document.dispatchEvent(event);
    });

    expect(event.defaultPrevented).toBe(false);
    expect(onCopyFiles).not.toHaveBeenCalled();
  });
});
