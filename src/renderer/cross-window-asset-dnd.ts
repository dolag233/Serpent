import type {
  CollectionSummary,
  LinkedFolderSummary,
  ManagedFolderSummary,
} from "../shared/asset-types";
import type { ProcessAssetDragBroadcast } from "../shared/multi-window";
import { linkedRevealFolderId } from "../shared/linked-folder-tree";
import {
  parseManagedAssetDrag,
  resolveCollectionDrop,
  resolveFolderDrop,
  resolveTrashDrop,
  supportsManagedAssetDrag,
  type DragAssetFact,
  type DragDropMode,
} from "./asset-drag-drop";
import type { TranslateFn } from "./i18n";

/**
 * Copy modifier across platforms:
 * - macOS: Option/Alt (`altKey`)
 * - Windows/Linux: `Ctrl` (`ctrlKey`) or `Alt` (`altKey`, preserving existing muscle memory)
 */
export function resolveCrossWindowAssetDropMode(
  modifiers: { readonly altKey: boolean; readonly ctrlKey?: boolean },
  isMac: boolean,
): DragDropMode {
  const copy = isMac
    ? modifiers.altKey
    : Boolean(modifiers.ctrlKey || modifiers.altKey);
  return copy ? "copy" : "move";
}

export interface ActiveProcessAssetDragContext {
  readonly active: boolean;
  readonly libraryId: string | null;
  readonly sourceFolderId: string | null | undefined;
  readonly assets: readonly DragAssetFact[];
  readonly isCrossWindow: boolean;
}

export function resolveActiveAssetDragFacts(input: {
  readonly transfer: DataTransfer | null;
  readonly currentLibraryId: string | null;
  readonly processDrag: ProcessAssetDragBroadcast | null;
  readonly localDragActive: boolean;
  readonly localFallbackFacts?: readonly DragAssetFact[] | null;
}): ActiveProcessAssetDragContext | null {
  const {
    transfer,
    currentLibraryId,
    processDrag,
    localDragActive,
    localFallbackFacts,
  } = input;
  if (!currentLibraryId) return null;

  if (
    processDrag?.active &&
    (!processDrag.libraryId || processDrag.libraryId === currentLibraryId) &&
    processDrag.assets &&
    processDrag.assets.length > 0
  ) {
    return {
      active: true,
      libraryId: processDrag.libraryId ?? currentLibraryId,
      sourceFolderId: processDrag.sourceFolderId,
      assets: processDrag.assets,
      isCrossWindow: !localDragActive,
    };
  }

  if (transfer && supportsManagedAssetDrag(transfer)) {
    const parsedIds = parseManagedAssetDrag(transfer);
    const facts: DragAssetFact[] =
      localFallbackFacts && localFallbackFacts.length > 0
        ? [...localFallbackFacts]
        : (parsedIds ?? []).map((assetId) => ({
            assetId,
            locationKind: "managed",
            availability: "available",
            deletedAt: null,
          }));
    if (facts.length > 0) {
      return {
        active: true,
        libraryId: currentLibraryId,
        sourceFolderId: processDrag?.sourceFolderId,
        assets: facts,
        isCrossWindow: !localDragActive,
      };
    }
  }

  if (localDragActive && localFallbackFacts && localFallbackFacts.length > 0) {
    return {
      active: true,
      libraryId: currentLibraryId,
      sourceFolderId: processDrag?.sourceFolderId,
      assets: localFallbackFacts,
      isCrossWindow: false,
    };
  }

  return null;
}

export type CanvasAssetDropPlan =
  | {
      readonly allowed: true;
      readonly kind: "move-to-folder" | "copy-to-folder";
      readonly targetFolderId: string | null;
      readonly assetIds: string[];
      readonly mode: DragDropMode;
      readonly badgeText: string;
    }
  | {
      readonly allowed: true;
      readonly kind: "add-to-collection";
      readonly collectionId: string;
      readonly assetIds: string[];
      readonly mode: DragDropMode;
      readonly badgeText: string;
    }
  | {
      readonly allowed: true;
      readonly kind: "move-to-trash";
      readonly assetIds: string[];
      readonly badgeText: string;
    }
  | {
      readonly allowed: false;
      readonly kind: "forbidden-same-folder" | "forbidden-non-container";
      readonly badgeText: string;
    };

export function resolveFolderDisplayName(
  folderId: string | null,
  folders: readonly ManagedFolderSummary[],
  linkedFolders: readonly LinkedFolderSummary[],
  rootLabel: string,
): { readonly name: string; readonly offline: boolean } {
  if (folderId === null || folderId === "root") {
    return { name: rootLabel, offline: false };
  }
  const managed = folders.find((f) => f.folderId === folderId);
  if (managed) {
    return { name: managed.name, offline: false };
  }
  for (const lf of linkedFolders) {
    const virtualId = linkedRevealFolderId(
      lf.folderId,
      lf.relativePath === "" ? undefined : lf.relativePath,
    );
    if (lf.folderId === folderId || virtualId === folderId) {
      return {
        name: lf.displayName,
        offline: lf.status === "offline",
      };
    }
  }
  return { name: rootLabel, offline: false };
}

/**
 * Evaluates dropping an in-process asset drag onto a window's center browse canvas.
 */
export function evaluateCanvasAssetDrop(input: {
  readonly drag: ActiveProcessAssetDragContext;
  readonly mode: DragDropMode;
  readonly assetScope: string;
  readonly showTrash: boolean;
  readonly showTagManagement: boolean;
  readonly showPluginSidebarView: boolean;
  readonly activeCollectionId: string | null;
  readonly activeSmartCollectionId: string | null;
  readonly activeTagId: string | null;
  readonly findSimilarActive: boolean;
  readonly readOnly: boolean;
  readonly folders: readonly ManagedFolderSummary[];
  readonly linkedFolders: readonly LinkedFolderSummary[];
  readonly collections: readonly CollectionSummary[];
  readonly t: TranslateFn;
}): CanvasAssetDropPlan {
  const {
    drag,
    mode,
    assetScope,
    showTrash,
    showTagManagement,
    showPluginSidebarView,
    activeCollectionId,
    activeSmartCollectionId,
    activeTagId,
    findSimilarActive,
    readOnly,
    folders,
    linkedFolders,
    collections,
    t,
  } = input;

  if (
    readOnly ||
    showTagManagement ||
    showPluginSidebarView ||
    activeSmartCollectionId !== null ||
    activeTagId !== null ||
    findSimilarActive
  ) {
    return {
      allowed: false,
      kind: "forbidden-non-container",
      badgeText: t("multiWindow.dropForbiddenNonContainer"),
    };
  }

  if (showTrash) {
    const resolved = resolveTrashDrop(drag.assets);
    if (resolved.assetIds.length === 0) {
      return {
        allowed: false,
        kind: "forbidden-non-container",
        badgeText: t("multiWindow.dropForbiddenNonContainer"),
      };
    }
    return {
      allowed: true,
      kind: "move-to-trash",
      assetIds: resolved.assetIds,
      badgeText: t("multiWindow.dropMoveToTrash"),
    };
  }

  if (activeCollectionId !== null) {
    const resolved = resolveCollectionDrop({ assets: drag.assets, mode });
    if (resolved.kind === "reject") {
      return {
        allowed: false,
        kind: "forbidden-non-container",
        badgeText: t("multiWindow.dropForbiddenNonContainer"),
      };
    }
    const collectionName =
      collections.find((c) => c.collectionId === activeCollectionId)?.name ?? "";
    return {
      allowed: true,
      kind: "add-to-collection",
      collectionId: activeCollectionId,
      assetIds: resolved.assetIds,
      mode,
      badgeText: t("multiWindow.dropAddToCollection", { name: collectionName }),
    };
  }

  if (assetScope === "all") {
    return {
      allowed: false,
      kind: "forbidden-non-container",
      badgeText: t("multiWindow.dropForbiddenNonContainer"),
    };
  }

  const targetFolderId = assetScope === "root" ? null : assetScope;
  const folderInfo = resolveFolderDisplayName(
    targetFolderId,
    folders,
    linkedFolders,
    t("scope.rootFolder"),
  );
  if (folderInfo.offline) {
    return {
      allowed: false,
      kind: "forbidden-non-container",
      badgeText: t("multiWindow.dropForbiddenNonContainer"),
    };
  }

  const folderResolution = resolveFolderDrop({
    targetFolderId,
    currentFolderId:
      drag.sourceFolderId === undefined ? "__unknown__" : drag.sourceFolderId,
    assets: drag.assets,
    mode,
  });

  if (folderResolution.kind === "reject") {
    return {
      allowed: false,
      kind:
        folderResolution.reason === "same-folder"
          ? "forbidden-same-folder"
          : "forbidden-non-container",
      badgeText:
        folderResolution.reason === "same-folder"
          ? t("multiWindow.dropForbiddenSameFolder")
          : t("multiWindow.dropForbiddenNonContainer"),
    };
  }

  return {
    allowed: true,
    kind: mode === "copy" ? "copy-to-folder" : "move-to-folder",
    targetFolderId,
    assetIds: folderResolution.assetIds,
    mode,
    badgeText:
      mode === "copy"
        ? t("multiWindow.dropCopyToFolder", { name: folderInfo.name })
        : t("multiWindow.dropMoveToFolder", { name: folderInfo.name }),
  };
}
