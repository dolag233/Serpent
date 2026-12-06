// @vitest-environment happy-dom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  FindDuplicatesDialog,
  duplicateItemPreviewUrl,
  type DuplicateKeepStrategy,
  type FindDuplicatesDialogProps,
} from "../../src/renderer/FindDuplicatesDialog";
import { LocaleProvider } from "../../src/renderer/i18n";
import type { FolderDuplicatesResult } from "../../src/shared/library-api";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeGroupsResult(
  overrides: Partial<FolderDuplicatesResult> = {},
): FolderDuplicatesResult {
  return {
    totalGroups: 2,
    totalDuplicates: 3,
    reclaimableBytes: 4096,
    truncated: false,
    groups: [
      {
        groupId: "group-1",
        byteSize: 2048,
        sha256: "hash-1",
        reclaimableBytes: 2048,
        items: [
          {
            assetId: "asset-m-oldest",
            displayName: "hero_v1.png",
            relativePath: "Characters/hero_v1.png",
            locationKind: "managed",
            folderId: "folder-1",
            linkedFolderId: null,
            createdAt: "2026-01-01T00:00:00.000Z",
            modifiedAt: "2026-01-01T00:00:00.000Z",
            thumbnailArtifactId: "thumb-1",
            rating: 5,
            favorite: true,
            tagCount: 3,
          },
          {
            assetId: "asset-m-copy",
            displayName: "hero_copy.png",
            relativePath: "Characters/Copies/hero_copy.png",
            locationKind: "managed",
            folderId: "folder-1",
            linkedFolderId: null,
            createdAt: "2026-01-02T00:00:00.000Z",
            modifiedAt: "2026-01-02T00:00:00.000Z",
            thumbnailArtifactId: null,
            rating: 1,
            favorite: false,
            tagCount: 0,
          },
        ],
      },
      {
        groupId: "group-2",
        byteSize: 1024,
        sha256: "hash-2",
        reclaimableBytes: 2048,
        items: [
          {
            assetId: "asset-l-oldest",
            displayName: "prop.png",
            relativePath: "Props/prop.png",
            locationKind: "linked",
            folderId: null,
            linkedFolderId: "linked-1",
            createdAt: "2026-02-01T00:00:00.000Z",
            modifiedAt: "2026-02-01T00:00:00.000Z",
            thumbnailArtifactId: "thumb-2",
            rating: 0,
            favorite: false,
            tagCount: 1,
          },
          {
            assetId: "asset-l-copy1",
            displayName: "prop_dup1.png",
            relativePath: "Props/Extra/prop_dup1.png",
            locationKind: "linked",
            folderId: null,
            linkedFolderId: "linked-1",
            createdAt: "2026-02-02T00:00:00.000Z",
            modifiedAt: "2026-02-02T00:00:00.000Z",
            thumbnailArtifactId: null,
            rating: 4,
            favorite: false,
            tagCount: 2,
          },
          {
            assetId: "asset-m-copy2",
            displayName: "prop_dup2.png",
            relativePath: "Props/prop_dup2.png",
            locationKind: "managed",
            folderId: "folder-1",
            linkedFolderId: null,
            createdAt: "2026-02-03T00:00:00.000Z",
            modifiedAt: "2026-02-03T00:00:00.000Z",
            thumbnailArtifactId: "thumb-3",
            rating: 0,
            favorite: false,
            tagCount: 0,
          },
        ],
      },
    ],
    ...overrides,
  };
}

describe("duplicateItemPreviewUrl (#104)", () => {
  const base = {
    assetId: "asset-1",
    thumbnailArtifactId: null,
    previewKind: undefined,
    previewRevisionId: undefined,
  } as const;

  it("uses the thumbnail artifact when there is one", () => {
    expect(
      duplicateItemPreviewUrl(
        "lib-1",
        { ...base, thumbnailArtifactId: "thumb-1", previewKind: "source", previewRevisionId: "rev-1" },
        false,
      ),
    ).toBe("serpent://preview/lib-1/thumb-1");
  });

  it("draws small images without a thumbnail from the original, like the browse grid", () => {
    expect(
      duplicateItemPreviewUrl(
        "lib-1",
        { ...base, previewKind: "source", previewRevisionId: "rev-1" },
        false,
      ),
    ).toBe("serpent://source/lib-1/asset-1?revision=rev-1");
  });

  it("falls back to the file icon when nothing can be drawn or the image failed to load", () => {
    expect(duplicateItemPreviewUrl("lib-1", base, false)).toBeNull();
    expect(duplicateItemPreviewUrl(null, { ...base, thumbnailArtifactId: "t" }, false)).toBeNull();
    expect(
      duplicateItemPreviewUrl("lib-1", { ...base, thumbnailArtifactId: "t" }, true),
    ).toBeNull();
    expect(
      duplicateItemPreviewUrl(
        "lib-1",
        { ...base, previewKind: "source", previewRevisionId: "rev-1" },
        true,
      ),
    ).toBeNull();
  });
});

describe("FindDuplicatesDialog", () => {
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
    vi.unstubAllGlobals();
  });

  async function renderDialog(
    props: Partial<FindDuplicatesDialogProps> & {
      api: FindDuplicatesDialogProps["api"];
    },
    locale: "en" | "zh-CN" = "en",
  ) {
    if (!container) {
      container = document.createElement("div");
      document.body.append(container);
      root = createRoot(container);
    }

    const fullProps: FindDuplicatesDialogProps = {
      open: true,
      libraryId: "lib-1",
      targetFolderId: "folder-1",
      targetFolderName: "Characters",
      showIgnored: false,
      onClose: vi.fn(),
      onCleaned: vi.fn(),
      ...props,
    };

    await act(async () => {
      root?.render(
        createElement(
          LocaleProvider,
          { initialPreference: locale, children: null },
          createElement(FindDuplicatesDialog, fullProps),
        ),
      );
    });

    return fullProps;
  }

  async function chooseStrategyOption(
    trigger: HTMLButtonElement | null | undefined,
    value: DuplicateKeepStrategy,
  ) {
    expect(trigger).not.toBeNull();
    await act(async () => {
      trigger?.click();
    });
    const option = document.body.querySelector<HTMLButtonElement>(
      `.find-duplicates-strategy-menu [role="option"][data-value="${value}"]`,
    );
    expect(option).not.toBeNull();
    await act(async () => {
      option?.click();
    });
  }

  it("shows scanning state on open and ignores stale results if closed mid-scan", async () => {
    const pending = deferred<{ ok: true; value: FolderDuplicatesResult }>();
    const findFolderDuplicates = vi.fn().mockReturnValue(pending.promise);
    const api = {
      findFolderDuplicates,
      trashAssets: vi.fn(),
      deleteLinkedAssets: vi.fn(),
    };

    await renderDialog({ api });

    expect(findFolderDuplicates).toHaveBeenCalledWith({
      libraryId: "lib-1",
      folderId: "folder-1",
      showIgnored: false,
    });
    expect(container?.textContent).toContain(
      "Comparing file sizes and content hashes",
    );

    await renderDialog({ open: false, api });
    expect(container?.querySelector("#find-duplicates-dialog")).toBeNull();

    await act(async () => {
      pending.resolve({ ok: true, value: makeGroupsResult() });
      await pending.promise;
    });
    expect(container?.querySelector("#find-duplicates-dialog")).toBeNull();
  });

  it("renders empty state when no duplicate groups are found", async () => {
    const findFolderDuplicates = vi.fn().mockResolvedValue({
      ok: true,
      value: {
        totalGroups: 0,
        totalDuplicates: 0,
        reclaimableBytes: 0,
        truncated: false,
        groups: [],
      },
    });

    await renderDialog({
      api: {
        findFolderDuplicates,
        trashAssets: vi.fn(),
        deleteLinkedAssets: vi.fn(),
      },
    });

    expect(container?.textContent).toContain("No duplicate assets found");
    expect(container?.textContent).toContain(
      "No files with identical content bytes were found in this scope",
    );
    expect(container?.querySelector(".find-duplicates-clean-btn")).toBeNull();
  });

  it("renders duplicate groups, thumbnails, badges, favorite/rating/tag stats, and truncated note", async () => {
    const findFolderDuplicates = vi.fn().mockResolvedValue({
      ok: true,
      value: makeGroupsResult({ truncated: true, totalGroups: 5 }),
    });

    await renderDialog({
      api: {
        findFolderDuplicates,
        trashAssets: vi.fn(),
        deleteLinkedAssets: vi.fn(),
      },
    });

    const dialog = container?.querySelector("#find-duplicates-dialog");
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain("Scope: Characters");
    expect(dialog?.textContent).toContain(
      "5 duplicate group(s) (3 extra copy/copies), 4.0 KB reclaimable",
    );
    expect(dialog?.textContent).toContain(
      "Showing the first 2 of 5 groups. Rescan after cleaning up this batch.",
    );

    const groups = container?.querySelectorAll(".find-duplicates-group");
    expect(groups?.length).toBe(2);

    // Default keep strategy is Keep newest, so hero_copy.png and prop_dup2.png come first cleanly.
    const thumbs = Array.from(
      container?.querySelectorAll<HTMLImageElement>(".find-duplicates-thumb-img") ??
        [],
    ).map((img) => img.getAttribute("src"));
    expect(thumbs).toEqual([
      "serpent://preview/lib-1/thumb-1",
      "serpent://preview/lib-1/thumb-3",
      "serpent://preview/lib-1/thumb-2",
    ]);

    const keepPills = container?.querySelectorAll(".find-duplicates-pill.is-keep");
    expect(keepPills?.length).toBe(2);

    expect(dialog?.textContent).toContain("Characters/hero_v1.png");
    expect(dialog?.textContent).toContain("Props/Extra/prop_dup1.png");
    expect(dialog?.textContent).toContain("Managed");
    expect(dialog?.textContent).toContain("Linked");

    const favoriteStat = container?.querySelector(
      ".find-duplicates-stat.is-favorite.is-active",
    );
    expect(favoriteStat?.getAttribute("data-hover-tip")).toBe("Favorite");
    expect(favoriteStat?.textContent).toBe("");

    const ratingStats = Array.from(
      container?.querySelectorAll(".find-duplicates-stat.is-rating.is-active") ??
        [],
    );
    expect(
      ratingStats.map((el) => [el.textContent, el.getAttribute("data-hover-tip")]),
    ).toEqual([
      ["1", "1 star(s)"],
      ["5", "5 star(s)"],
      ["4", "4 star(s)"],
    ]);

    const tagStat = container?.querySelector(
      ".find-duplicates-stat.is-tags.is-active",
    );
    expect(tagStat?.getAttribute("data-hover-tip")).toBe("3 tag(s)");
    expect(tagStat?.textContent).toBe("3");
  });

  it("defaults to Keep newest, supports Keep oldest / Keep most important dropdowns, and provides tri-state group select-all checkbox", async () => {
    const findFolderDuplicates = vi.fn().mockResolvedValue({
      ok: true,
      value: makeGroupsResult(),
    });

    await renderDialog({
      api: {
        findFolderDuplicates,
        trashAssets: vi.fn(),
        deleteLinkedAssets: vi.fn(),
      },
    });

    const groupCheckboxes = () =>
      Array.from(
        container?.querySelectorAll<HTMLInputElement>(
          ".find-duplicates-group-checkbox",
        ) ?? [],
      );
    const itemCheckboxes = () =>
      Array.from(
        container?.querySelectorAll<HTMLInputElement>(
          ".find-duplicates-item-checkbox",
        ) ?? [],
      );
    const groupItemNames = (groupIndex: number) => {
      const group = container?.querySelectorAll(".find-duplicates-group")[groupIndex];
      return Array.from(
        group?.querySelectorAll(".find-duplicates-item-name") ?? [],
      ).map((el) => el.textContent);
    };

    // Default sorting is keep-newest: newest item is first in each group.
    expect(groupItemNames(0)).toEqual(["hero_copy.png", "hero_v1.png"]);
    expect(groupItemNames(1)).toEqual([
      "prop_dup2.png",
      "prop_dup1.png",
      "prop.png",
    ]);
    expect(itemCheckboxes().every((box) => !box.checked)).toBe(true);

    // Select all extras keeps index 0 (newest) unchecked and checks the rest -> groups are partial (indeterminate).
    const selectAllBtn = Array.from(
      container?.querySelectorAll<HTMLButtonElement>(
        ".find-duplicates-toolbar-btn",
      ) ?? [],
    ).find((btn) => btn.textContent?.includes("Select all extras"));
    await act(async () => {
      selectAllBtn?.click();
    });
    expect(itemCheckboxes().map((box) => box.checked)).toEqual([
      false,
      true,
      false,
      true,
      true,
    ]);
    expect(groupCheckboxes().map((box) => box.indeterminate)).toEqual([
      true,
      true,
    ]);

    // Group 1 tri-state checkbox: indeterminate -> click selects all in group 1 -> warning appears; click again deselects all.
    await act(async () => {
      groupCheckboxes()[0]?.click();
    });
    expect(groupCheckboxes()[0]?.checked).toBe(true);
    expect(groupCheckboxes()[0]?.indeterminate).toBe(false);
    expect(container?.querySelector(".inline-warning")?.textContent).toContain(
      "All copies in at least one group are selected",
    );

    await act(async () => {
      groupCheckboxes()[0]?.click();
    });
    expect(groupCheckboxes()[0]?.checked).toBe(false);
    expect(groupCheckboxes()[0]?.indeterminate).toBe(false);
    expect(itemCheckboxes().slice(0, 2).map((box) => box.checked)).toEqual([
      false,
      false,
    ]);
    expect(container?.querySelector(".inline-warning")).toBeNull();

    // Per-group dropdown in Group 2: switch to Keep most important (favorite -> rating -> tagCount) -> prop_dup1.png (4★, 2 tags) kept!
    const groupStrategyTriggers = container?.querySelectorAll<HTMLButtonElement>(
      ".find-duplicates-group-strategy-select .ui-select-trigger",
    );
    await chooseStrategyOption(groupStrategyTriggers?.[1], "keep-important");
    expect(groupItemNames(1)).toEqual([
      "prop_dup1.png",
      "prop.png",
      "prop_dup2.png",
    ]);
    // Group 2 index 0 (prop_dup1.png) kept unchecked, other two checked.
    expect(itemCheckboxes().slice(2).map((box) => box.checked)).toEqual([
      false,
      true,
      true,
    ]);

    // Global strategy dropdown: switch to Keep oldest -> both groups reorder oldest first & check extras.
    const globalTrigger = container?.querySelector<HTMLButtonElement>(
      ".find-duplicates-global-strategy-select .ui-select-trigger",
    );
    await chooseStrategyOption(globalTrigger, "keep-oldest");
    expect(groupItemNames(0)).toEqual(["hero_v1.png", "hero_copy.png"]);
    expect(groupItemNames(1)).toEqual([
      "prop.png",
      "prop_dup1.png",
      "prop_dup2.png",
    ]);
    expect(itemCheckboxes().map((box) => box.checked)).toEqual([
      false,
      true,
      false,
      true,
      true,
    ]);
  });

  it("cleans mixed managed and linked items after switching to keep-oldest, notifies onCleaned, and re-scans", async () => {
    const emptyResult: FolderDuplicatesResult = {
      totalGroups: 0,
      totalDuplicates: 0,
      reclaimableBytes: 0,
      truncated: false,
      groups: [],
    };
    const findFolderDuplicates = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, value: makeGroupsResult() })
      .mockResolvedValueOnce({ ok: true, value: emptyResult });
    const trashAssets = vi
      .fn()
      .mockResolvedValue({ ok: true, value: { trashedCount: 2 } });
    const deleteLinkedAssets = vi.fn().mockResolvedValue({
      ok: true,
      value: { deletedCount: 1, failedCount: 0, failures: [] },
    });
    const onCleaned = vi.fn();

    await renderDialog({
      onCleaned,
      api: {
        findFolderDuplicates,
        trashAssets,
        deleteLinkedAssets,
      },
    });

    const globalTrigger = container?.querySelector<HTMLButtonElement>(
      ".find-duplicates-global-strategy-select .ui-select-trigger",
    );
    await chooseStrategyOption(globalTrigger, "keep-oldest");

    const cleanBtn = container?.querySelector<HTMLButtonElement>(
      ".find-duplicates-clean-btn",
    );
    expect(cleanBtn?.disabled).toBe(false);
    expect(cleanBtn?.textContent).toContain("Clean selected (3)");

    await act(async () => {
      cleanBtn?.click();
    });

    expect(trashAssets).toHaveBeenCalledTimes(1);
    expect(trashAssets).toHaveBeenCalledWith({
      libraryId: "lib-1",
      assetIds: ["asset-m-copy", "asset-m-copy2"],
    });
    expect(deleteLinkedAssets).toHaveBeenCalledTimes(1);
    expect(deleteLinkedAssets).toHaveBeenCalledWith({
      libraryId: "lib-1",
      assetIds: ["asset-l-copy1"],
      deleteSourceFile: true,
    });
    expect(onCleaned).toHaveBeenCalledWith(3);
    expect(findFolderDuplicates).toHaveBeenCalledTimes(2);
    expect(container?.textContent).toContain("No duplicate assets found");
  });

  it("renders inline error banner when scan fails", async () => {
    const findFolderDuplicates = vi.fn().mockResolvedValue({
      ok: false,
      error: {
        code: "INTERNAL_ERROR",
        message: "scan boom",
      },
    });

    await renderDialog({
      api: {
        findFolderDuplicates,
        trashAssets: vi.fn(),
        deleteLinkedAssets: vi.fn(),
      },
    });

    expect(container?.querySelector(".inline-error")).not.toBeNull();
  });
});
