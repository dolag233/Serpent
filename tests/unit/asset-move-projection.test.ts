import { describe, expect, it } from "vitest";

import type { ManagedFolderSummary } from "../../src/shared/asset-types";
import {
  canProjectLocalMoveOut,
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
