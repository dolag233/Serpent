import type {
  AssetSummary,
  FolderBrowseEntry,
  LinkedFolderSummary,
  ManagedFolderSummary,
} from "../shared/asset-types";
import { rollupDirectFolderCounts } from "../shared/filtered-folder-counts";
import type { AssetChangeEvent } from "../shared/protocol/responses";
import {
  encodeLinkedVirtualFolderId,
  parentLinkedRelativePath,
  parseLinkedVirtualFolderId,
} from "../shared/linked-folder-tree";

export interface LocalMoveOutProjectionInput {
  readonly targetFolderId: string | null;
  readonly movedAssetIds: readonly string[];
  readonly movedCount: number;
  readonly conflictStrategy?: "keep-both" | "replace" | "skip";
  readonly assetScope: string;
  readonly folderRecursive: boolean;
  readonly showTrash: boolean;
  readonly activeTagId: string | null;
  readonly activeCollectionId: string | null;
  readonly activeSmartCollectionId: string | null;
  readonly searchValue: string;
  readonly hasActiveFilters: boolean;
  readonly folders: readonly ManagedFolderSummary[];
  readonly linkedFolders: readonly Pick<LinkedFolderSummary, "folderId">[];
  readonly folderBrowseEntries: readonly Pick<FolderBrowseEntry, "folderId">[];
  readonly loadedAssets: readonly Pick<AssetSummary, "assetId" | "sequence">[];
}

function isLinkedScopeOrFolderId(
  folderId: string | null,
  linkedFolders: readonly Pick<LinkedFolderSummary, "folderId">[],
): boolean {
  if (!folderId) return false;
  if (parseLinkedVirtualFolderId(folderId) !== null) return true;
  return linkedFolders.some((folder) => folder.folderId === folderId);
}

/**
 * Pure decision gate for optimistic `< 200ms` local card removal after moving
 * managed assets out of the currently viewed folder scope.
 *
 * Returns `false` (falling back to immediate `reloadCurrentContent()`) whenever:
 * - `conflictStrategy === "replace"` (overwritten target files move to Trash,
 *   changing library-wide `allAssetCount` and Trash count),
 * - the target or current scope is a linked folder or `lfv:` virtual subfolder
 *   (Worker returns newly minted linked `assetId`s rather than source IDs),
 * - an image sequence is involved or `movedCount !== movedAssetIds.length`
 *   (1 canvas slot != N sequence frames),
 * - filters, text search, collections, tags, or Trash are active,
 * - the target folder is rendered as a direct child `.folder-card` on the
 *   current canvas (whose badge count and 4-grid cover must update immediately),
 * - or `folderRecursive` is enabled and `targetFolderId` remains inside the
 *   current folder's descendant subtree.
 */
export function canProjectLocalMoveOut(
  input: LocalMoveOutProjectionInput,
): boolean {
  const {
    targetFolderId,
    movedAssetIds,
    movedCount,
    conflictStrategy,
    assetScope,
    folderRecursive,
    showTrash,
    activeTagId,
    activeCollectionId,
    activeSmartCollectionId,
    searchValue,
    hasActiveFilters,
    folders,
    linkedFolders,
    folderBrowseEntries,
    loadedAssets,
  } = input;

  if (movedAssetIds.length === 0 || movedCount !== movedAssetIds.length) {
    return false;
  }
  if (conflictStrategy === "replace") {
    return false;
  }
  if (
    showTrash
    || activeTagId !== null
    || activeCollectionId !== null
    || activeSmartCollectionId !== null
    || searchValue.trim() !== ""
    || hasActiveFilters
  ) {
    return false;
  }
  if (assetScope === "all") {
    return false;
  }
  if (
    isLinkedScopeOrFolderId(assetScope, linkedFolders)
    || isLinkedScopeOrFolderId(targetFolderId, linkedFolders)
  ) {
    return false;
  }
  if (
    targetFolderId !== null
    && folderBrowseEntries.some((entry) => entry.folderId === targetFolderId)
  ) {
    return false;
  }

  const loadedById = new Map(
    loadedAssets.map((asset) => [asset.assetId, asset] as const),
  );
  for (const assetId of movedAssetIds) {
    const loaded = loadedById.get(assetId);
    if (loaded?.sequence) {
      return false;
    }
  }

  const parentById = new Map(
    folders.map((folder) => [folder.folderId, folder.parentFolderId] as const),
  );

  if (assetScope === "root") {
    return targetFolderId !== null && parentById.has(targetFolderId);
  }

  if (!parentById.has(assetScope)) {
    return false;
  }
  if (targetFolderId === assetScope) {
    return false;
  }
  if (targetFolderId !== null && !parentById.has(targetFolderId)) {
    return false;
  }
  if (folderRecursive && targetFolderId !== null) {
    let cursor: string | null | undefined = targetFolderId;
    const visited = new Set<string>();
    while (cursor) {
      if (cursor === assetScope) return false;
      if (visited.has(cursor)) return false;
      visited.add(cursor);
      cursor = parentById.get(cursor);
    }
  }
  return true;
}

type CountCard = Pick<FolderBrowseEntry, "folderId" | "locationKind" | "directAssetCount" | "recursiveAssetCount">;

// A linked root may hang under a managed folder, but the two catalogs count
// independently. Walk virtual IDs even when the branch hasn't been expanded.
function addLinkedDelta(totals: Map<string, number>, folderId: string, delta: number) {
  if (!delta) return;
  const ref = parseLinkedVirtualFolderId(folderId);
  totals.set(folderId, (totals.get(folderId) ?? 0) + delta);
  if (!ref) return;
  let parent = parentLinkedRelativePath(ref.relativePath);
  while (parent !== null) {
    const id = encodeLinkedVirtualFolderId(ref.linkedFolderId, parent);
    totals.set(id, (totals.get(id) ?? 0) + delta);
    parent = parentLinkedRelativePath(parent);
  }
}

/** The sidebar's historical directAssetCount field actually displays the
 * subtree total. Folder cards expose both totals, and the root is direct. */
export function projectMoveCounts(
  folders: readonly ManagedFolderSummary[],
  deltas: NonNullable<AssetChangeEvent["folderCountDeltas"]>,
  showIgnored: boolean,
) {
  const direct = new Map<string, number>();
  let root = 0;
  let all = 0;
  for (const change of deltas) {
    const delta = showIgnored ? change.includingIgnoredDelta ?? change.delta : change.delta;
    if (!delta) continue;
    all += delta;
    if (change.folderId === null) root += delta;
    else direct.set(change.folderId, delta);
  }
  const rolled = rollupDirectFolderCounts(folders, direct);
  const linked = new Map<string, number>();
  const linkedCards = showIgnored ? new Map<string, number>() : linked;
  for (const { folderId, delta, includingIgnoredDelta } of deltas) {
    if (folderId === null || rolled.has(folderId)) continue;
    // The linked sidebar always hides ignored paths, even in Show Hidden.
    addLinkedDelta(linked, folderId, delta);
    if (showIgnored) addLinkedDelta(linkedCards, folderId, includingIgnoredDelta ?? delta);
  }
  return {
    root: (value: number) => Math.max(0, value + root),
    all: (value: number) => Math.max(0, value + all),
    sidebar: (current: ManagedFolderSummary[]) => {
      if (!direct.size) return current;
      return current.map((folder) => {
        const delta = rolled.get(folder.folderId);
        return !delta ? folder : {
          ...folder,
          directAssetCount: Math.max(0, folder.directAssetCount + delta),
        };
      });
    },
    linked: <T extends Pick<LinkedFolderSummary, "folderId" | "assetCount">>(current: T[]) => {
      if (!linked.size) return current;
      return current.map((folder) => {
        const delta = linked.get(folder.folderId);
        return !delta ? folder : { ...folder, assetCount: Math.max(0, folder.assetCount + delta) };
      });
    },
    cards: <T extends CountCard>(current: T[]) => current.map((entry) => {
      const own = direct.get(entry.folderId) ?? 0;
      const subtree = (entry.locationKind === "linked" ? linkedCards : rolled).get(entry.folderId) ?? 0;
      if (!own && !subtree) return entry;
      return {
        ...entry,
        directAssetCount: Math.max(0, entry.directAssetCount + own),
        recursiveAssetCount: Math.max(0, entry.recursiveAssetCount + subtree),
      };
    }),
  };
}
