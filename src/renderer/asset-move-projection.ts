import type {
  AssetSummary,
  FolderBrowseEntry,
  LinkedFolderSummary,
  ManagedFolderSummary,
} from "../shared/asset-types";
import { parseLinkedVirtualFolderId } from "../shared/linked-folder-tree";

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
