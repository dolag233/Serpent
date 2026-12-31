import { describe, expect, it } from "vitest";

import type { ManagedFolderSummary } from "../../src/shared/asset-types";
import { encodeLinkedVirtualFolderId } from "../../src/shared/linked-folder-tree";
import {
  canProjectLocalMoveOut,
  projectMoveCounts,
  type LocalMoveOutProjectionInput,
} from "../../src/renderer/asset-move-projection";

function managedFolder(
  folderId: string,
  parentFolderId: string | null = null,
): ManagedFolderSummary {
  return {
    folderId,
    parentFolderId,
    name: folderId,
    relativePath: folderId,
    directAssetCount: 1,
    childFolderCount: 0,
  };
}

function linkedFolder(folderId: string): { folderId: string } {
  return { folderId };
}

function baseInput(
  overrides: Partial<LocalMoveOutProjectionInput> = {},
): LocalMoveOutProjectionInput {
  return {
    targetFolderId: "folder-b",
    movedAssetIds: ["asset-1"],
    movedCount: 1,
    conflictStrategy: "keep-both",
    assetScope: "folder-a",
    folderRecursive: false,
    showTrash: false,
    activeTagId: null,
    activeCollectionId: null,
    activeSmartCollectionId: null,
    searchValue: "",
    hasActiveFilters: false,
    folders: [
      managedFolder("folder-a", null),
      managedFolder("folder-a-child", "folder-a"),
      managedFolder("folder-b", null),
    ],
    linkedFolders: [linkedFolder("linked-root")],
    folderBrowseEntries: [],
    loadedAssets: [{ assetId: "asset-1" }],
    ...overrides,
  };
}

describe("canProjectLocalMoveOut", () => {
  it("projects immediate local removal when moving between sibling managed folders or to root", () => {
    expect(canProjectLocalMoveOut(baseInput())).toBe(true);
    expect(
      canProjectLocalMoveOut(baseInput({ targetFolderId: null })),
    ).toBe(true);
    expect(
      canProjectLocalMoveOut(
        baseInput({ assetScope: "root", targetFolderId: "folder-b" }),
      ),
    ).toBe(true);
  });

  it("falls back to reload for all-assets, active search/filters, collections, tags, or Trash", () => {
    expect(canProjectLocalMoveOut(baseInput({ assetScope: "all" }))).toBe(false);
    expect(canProjectLocalMoveOut(baseInput({ hasActiveFilters: true }))).toBe(false);
    expect(canProjectLocalMoveOut(baseInput({ searchValue: "hero" }))).toBe(false);
    expect(canProjectLocalMoveOut(baseInput({ showTrash: true }))).toBe(false);
    expect(canProjectLocalMoveOut(baseInput({ activeTagId: "tag-1" }))).toBe(false);
    expect(
      canProjectLocalMoveOut(baseInput({ activeCollectionId: "col-1" })),
    ).toBe(false);
    expect(
      canProjectLocalMoveOut(baseInput({ activeSmartCollectionId: "smart-1" })),
    ).toBe(false);
  });

  it("rejects linked folder roots and lfv: virtual subdirectories so minted linked IDs never corrupt counts", () => {
    expect(
      canProjectLocalMoveOut(baseInput({ targetFolderId: "linked-root" })),
    ).toBe(false);
    expect(
      canProjectLocalMoveOut(
        baseInput({ targetFolderId: "lfv:linked-root/shots/day1" }),
      ),
    ).toBe(false);
    expect(
      canProjectLocalMoveOut(baseInput({ assetScope: "linked-root" })),
    ).toBe(false);
    expect(
      canProjectLocalMoveOut(
        baseInput({ assetScope: "lfv:linked-root/shots" }),
      ),
    ).toBe(false);
  });

  it("rejects replace conflict strategy, image sequences, count mismatches, and visible child folder cards", () => {
    expect(
      canProjectLocalMoveOut(baseInput({ conflictStrategy: "replace" })),
    ).toBe(false);
    expect(
      canProjectLocalMoveOut(baseInput({ movedCount: 3 })),
    ).toBe(false);
    expect(
      canProjectLocalMoveOut(
        baseInput({
          loadedAssets: [
            {
              assetId: "asset-1",
              sequence: {
                sequenceId: "seq-1",
                frameCount: 12,
                fps: 24,
                frames: [],
              },
            },
          ],
        }),
      ),
    ).toBe(false);

    const visibleChildCard = { folderId: "folder-a-child" };
    expect(
      canProjectLocalMoveOut(
        baseInput({
          targetFolderId: "folder-a-child",
          folderBrowseEntries: [visibleChildCard],
        }),
      ),
    ).toBe(false);
  });

  it("respects recursive folder subtree membership", () => {
    expect(
      canProjectLocalMoveOut(
        baseInput({
          folderRecursive: true,
          targetFolderId: "folder-a-child",
        }),
      ),
    ).toBe(false);
    expect(
      canProjectLocalMoveOut(
        baseInput({
          folderRecursive: true,
          targetFolderId: "folder-b",
        }),
      ),
    ).toBe(true);
  });
});

describe("committed move counts", () => {
  it("updates linked descendants and their root once, separately from its managed parent", () => {
    const managed = [managedFolder("container")];
    const top = { folderId: "external", parentFolderId: "container", assetCount: 4 };
    const sub = { folderId: encodeLinkedVirtualFolderId(top.folderId, "sub"), parentFolderId: top.folderId, assetCount: 2 };
    const leaf = encodeLinkedVirtualFolderId(top.folderId, "sub/leaf");
    const patch = projectMoveCounts(managed, [
      { folderId: "container", delta: -1 }, { folderId: leaf, delta: 1 },
    ], false);
    expect(patch.sidebar(managed)[0]?.directAssetCount).toBe(0);
    expect(patch.linked([top, sub]).map(entry => entry.assetCount)).toEqual([5, 3]);
    const card = { folderId: sub.folderId, locationKind: "linked" as const, directAssetCount: 1, recursiveAssetCount: 2 };
    expect(patch.cards([card])[0]).toEqual({ ...card, recursiveAssetCount: 3 });
    expect(patch.root(7)).toBe(7);
    expect(patch.all(12)).toBe(12);
  });

  it("rolls direct changes up once, keeps common parents stable and treats root separately", () => {
    const folders = [
      managedFolder("parent"), managedFolder("from", "parent"), managedFolder("to", "parent"),
      managedFolder("child", "to"), managedFolder("unrelated"),
    ];
    const patch = projectMoveCounts(folders, [
      { folderId: "from", delta: -1 }, { folderId: "child", delta: 1 },
    ], false);
    const next = patch.sidebar(folders);
    expect(next.map(folder => folder.directAssetCount)).toEqual([1, 0, 2, 2, 1]);
    expect(next[0]).toBe(folders[0]);
    expect(next[4]).toBe(folders[4]);
    const card = { folderId: "to", locationKind: "managed" as const, directAssetCount: 0, recursiveAssetCount: 1 };
    expect(patch.cards([card])[0]).toEqual({ ...card, recursiveAssetCount: 2 });
    expect(patch.root(4)).toBe(4);
  });

  it("honors ignored paths, clamps stale counts, and composes back-to-back moves", () => {
    const folders = [managedFolder("a")];
    const changes = [{ folderId: null, delta: -1 }, { folderId: "a", delta: 0, includingIgnoredDelta: 1 }];
    const hidden = projectMoveCounts(folders, changes, false);
    const shown = projectMoveCounts(folders, changes, true);
    expect(hidden.sidebar(folders)).toBe(folders);
    expect(hidden.root(0)).toBe(0);
    expect(shown.root(3)).toBe(2);
    expect(shown.sidebar(shown.sidebar(folders))[0]?.directAssetCount).toBe(3);
    expect(shown.all(5)).toBe(5);
    expect(hidden.all(5)).toBe(4);
  });
});
