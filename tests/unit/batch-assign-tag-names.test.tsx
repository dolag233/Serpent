// @vitest-environment happy-dom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { SerpentLibraryApi } from "../../src/shared/library-api";
import { LocaleProvider } from "../../src/renderer/i18n";
import { useBatchActions } from "../../src/renderer/useBatchActions";

describe("batchAssignTagNamesToSelection", () => {
  let root: Root | undefined;
  let container: HTMLDivElement | undefined;

  afterEach(() => {
    root?.unmount();
    root = undefined;
    container?.remove();
    container = undefined;
  });

  it("creates missing tags, assigns all names to the whole selection once, and reports one result", async () => {
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    const assetIds = Array.from({ length: 50 }, (_, index) => `asset-${index + 1}`);
    const existingTag = { tagId: "warm", name: "Warm", assetCount: 5 };
    const createdTag = { tagId: "scene", name: "Scene", assetCount: 0 };
    const listTags = vi.fn()
      .mockResolvedValueOnce({ ok: true, value: [existingTag] })
      .mockResolvedValueOnce({ ok: true, value: [existingTag, createdTag] });
    const createTag = vi.fn().mockResolvedValue({ ok: true, value: createdTag });
    const assignTags = vi.fn().mockResolvedValue({
      ok: true,
      value: { skipped: [], historyEntryId: "history-batch-tags" },
    });
    const notices: Array<{ message: string; historyEntryId?: string }> = [];
    const tagChanges: Array<{ tagId: string; tagName?: string; assetIds: readonly string[] }> = [];
    const api = { listTags, createTag, assignTags } as unknown as SerpentLibraryApi;

    function Harness() {
      const actions = useBatchActions({
        api,
        library: { libraryId: "library-test" } as never,
        setUiState: () => undefined,
        setTags: () => undefined,
        setCollections: () => undefined,
        setNotice: (message, historyEntryId) => notices.push({ message, historyEntryId }),
        setError: (message) => {
          throw new Error(message ?? "unexpected batch tag error");
        },
        reloadCurrentContent: async () => undefined,
        applyLocalAssetRemoval: () => () => undefined,
        isCurrentLibrary: () => true,
        chooseTag: async () => undefined,
        chooseCollection: async () => undefined,
        clearAssetSelection: () => undefined,
        reselectAssetIds: () => undefined,
        activeTagId: null,
        activeCollectionId: null,
        onTagsChanged: (action, tagId, changedAssetIds, tagName) => {
          if (action === "assign") {
            tagChanges.push({ tagId, tagName, assetIds: changedAssetIds });
          }
        },
      });
      return createElement("button", {
        onClick: () => void actions.batchAssignTagNamesToSelection(
          ["Warm", " Scene ", "warm"],
          assetIds,
        ),
      }, "Assign");
    }

    await act(async () => {
      root?.render(
        createElement(
          LocaleProvider,
          { children: null, initialPreference: "en" },
          createElement(Harness),
        ),
      );
    });
    await act(async () => {
      container!.querySelector("button")!.click();
    });

    expect(createTag).toHaveBeenCalledTimes(1);
    expect(createTag).toHaveBeenCalledWith({ libraryId: "library-test", name: "Scene" });
    expect(assignTags).toHaveBeenCalledTimes(1);
    expect(assignTags).toHaveBeenCalledWith({
      libraryId: "library-test",
      assetIds,
      tagIds: ["warm", "scene"],
    });
    expect(tagChanges).toHaveLength(2);
    expect(tagChanges[0]).toMatchObject({ tagId: "warm", tagName: "Warm", assetIds });
    expect(tagChanges[1]).toMatchObject({ tagId: "scene", tagName: "Scene", assetIds });
    expect(notices).toHaveLength(1);
    expect(notices[0]?.historyEntryId).toBe("history-batch-tags");
    expect(notices[0]?.message).toBe("Added 2 tags to 50 assets.");
  });
});
