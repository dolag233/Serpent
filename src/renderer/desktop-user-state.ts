import type {
  AssetSummary,
  CollectionSummary,
  LinkedFolderSummary,
  ManagedFolderSummary,
  SmartCollectionSummary,
} from '../shared/asset-types';
import {
  DESKTOP_STATE_MAX_ASSET_SUMMARIES,
  emptyDesktopUserState,
  type DesktopUserState,
  type DesktopUserStateAssetSummary,
  type DesktopUserStateCollection,
  type DesktopUserStateFolder,
  type DesktopUserStateView,
} from '../shared/desktop-user-state';
import { isLibraryRootFolderId, LIBRARY_ROOT_FOLDER_ID } from '../shared/library-root-folder';
import { parseLinkedVirtualFolderId } from '../shared/linked-folder-tree';
import type { RendererLibrarySummary } from '../shared/protocol/responses';

export interface BuildDesktopUserStateInput {
  library: RendererLibrarySummary | null;
  assetScope: string;
  folders: readonly ManagedFolderSummary[];
  linkedFolders: readonly LinkedFolderSummary[];
  collections: readonly CollectionSummary[];
  smartCollections: readonly SmartCollectionSummary[];
  activeCollectionId: string | null;
  activeSmartCollectionId: string | null;
  folderRecursive: boolean;
  collectionRecursive: boolean;
  searchValue: string;
  showIgnoredItems: boolean;
  showTrash: boolean;
  showTagManagement: boolean;
  showPluginSidebarView: boolean;
  selectedAssetIds: readonly string[];
  visibleAssets: readonly AssetSummary[];
  selectedFolderIds: readonly string[];
  previewAsset: AssetSummary | null;
  updatedAt?: string;
}

function toDesktopAssetSummary(asset: AssetSummary): DesktopUserStateAssetSummary {
  return {
    assetId: asset.assetId,
    displayName: asset.displayName.slice(0, 255),
    mediaKind: asset.mediaType,
    locationKind: asset.locationKind,
    folderId: asset.locationKind === 'linked' ? (asset.linkedFolderId ?? null) : asset.managedFolderId,
    rating: asset.rating,
    favorite: asset.favorite,
    mimeType: null,
    width: asset.width,
    height: asset.height,
    byteSize: asset.byteSize,
  };
}

function resolveActiveFolder(
  assetScope: string,
  folders: readonly ManagedFolderSummary[],
  linkedFolders: readonly LinkedFolderSummary[],
): DesktopUserStateFolder | null {
  if (assetScope === 'all' || !assetScope) {
    return null;
  }
  if (assetScope === 'root' || isLibraryRootFolderId(assetScope)) {
    return {
      id: LIBRARY_ROOT_FOLDER_ID,
      name: 'Root',
      locationKind: 'library-root',
    };
  }
  const managed = folders.find((folder) => folder.folderId === assetScope);
  if (managed) {
    return {
      id: managed.folderId,
      name: managed.name.slice(0, 255),
      locationKind: 'managed',
    };
  }
  const linked = linkedFolders.find((folder) => folder.folderId === assetScope);
  if (linked) {
    return {
      id: linked.folderId,
      name: linked.displayName.slice(0, 255),
      locationKind: 'linked',
    };
  }
  const virtual = parseLinkedVirtualFolderId(assetScope);
  if (virtual) {
    const parent = linkedFolders.find(
      (folder) => folder.folderId === virtual.linkedFolderId || folder.linkedFolderId === virtual.linkedFolderId,
    );
    const segments = virtual.relativePath.split('/').filter(Boolean);
    const leafName = segments[segments.length - 1] ?? parent?.displayName ?? assetScope;
    return {
      id: assetScope.slice(0, 512),
      name: leafName.slice(0, 255),
      locationKind: 'linked',
    };
  }
  return null;
}

function resolveActiveCollection(
  activeCollectionId: string | null,
  activeSmartCollectionId: string | null,
  collections: readonly CollectionSummary[],
  smartCollections: readonly SmartCollectionSummary[],
): DesktopUserStateCollection | null {
  if (activeSmartCollectionId) {
    const smart = smartCollections.find((item) => item.collectionId === activeSmartCollectionId);
    if (smart) {
      return {
        id: smart.collectionId.slice(0, 255),
        name: smart.name.slice(0, 255),
        kind: 'smart-collection',
      };
    }
  }
  if (activeCollectionId) {
    const collection = collections.find((item) => item.collectionId === activeCollectionId);
    if (collection) {
      return {
        id: collection.collectionId.slice(0, 255),
        name: collection.name.slice(0, 255),
        kind: 'collection',
      };
    }
  }
  return null;
}

function resolveView(input: {
  showPluginSidebarView: boolean;
  showTrash: boolean;
  showTagManagement: boolean;
  activeCollection: DesktopUserStateCollection | null;
  activeFolder: DesktopUserStateFolder | null;
}): DesktopUserStateView {
  if (input.showPluginSidebarView) return 'plugin-view';
  if (input.showTrash) return 'trash';
  if (input.showTagManagement) return 'tag-management';
  if (input.activeCollection?.kind === 'smart-collection') return 'smart-collection';
  if (input.activeCollection?.kind === 'collection') return 'collection';
  if (input.activeFolder?.locationKind === 'library-root') return 'library-root';
  if (input.activeFolder?.locationKind === 'linked') return 'linked-folder';
  if (input.activeFolder?.locationKind === 'managed') return 'folder';
  return 'all-assets';
}

/**
 * Builds the privacy-safe DesktopUserState snapshot from renderer React state
 * for synchronization to Main/Gateway (MCP tools and QuickJS scripts).
 */
export function buildDesktopUserState(input: BuildDesktopUserStateInput): DesktopUserState {
  const updatedAt = input.updatedAt ?? new Date().toISOString();
  if (!input.library) {
    return {
      ...emptyDesktopUserState(),
      updatedAt,
    };
  }

  const assetById = new Map<string, AssetSummary>();
  for (const asset of input.visibleAssets) {
    assetById.set(asset.assetId, asset);
  }
  if (input.previewAsset) {
    assetById.set(input.previewAsset.assetId, input.previewAsset);
  }

  const cappedSelectedIds = input.selectedAssetIds
    .filter((id) => typeof id === 'string' && id.trim().length > 0)
    .slice(0, 500);
  const selectedAssets: DesktopUserStateAssetSummary[] = [];
  for (const id of cappedSelectedIds) {
    if (selectedAssets.length >= DESKTOP_STATE_MAX_ASSET_SUMMARIES) {
      break;
    }
    const found = assetById.get(id);
    if (found) {
      selectedAssets.push(toDesktopAssetSummary(found));
    }
  }

  const activeCollection = resolveActiveCollection(
    input.activeCollectionId,
    input.activeSmartCollectionId,
    input.collections,
    input.smartCollections,
  );
  const activeFolder = activeCollection
    ? null
    : resolveActiveFolder(input.assetScope, input.folders, input.linkedFolders);
  const view = resolveView({
    showPluginSidebarView: input.showPluginSidebarView,
    showTrash: input.showTrash,
    showTagManagement: input.showTagManagement,
    activeCollection,
    activeFolder,
  });
  const trimmedSearch = input.searchValue.trim();

  return {
    hasOpenLibrary: true,
    libraryId: input.library.libraryId,
    libraryName: input.library.displayName.slice(0, 255),
    view,
    activeFolder,
    activeCollection,
    searchQuery: trimmedSearch.length > 0 ? trimmedSearch.slice(0, 500) : null,
    includeSubfolders: activeCollection ? input.collectionRecursive : input.folderRecursive,
    showIgnored: input.showIgnoredItems,
    selectedAssetIds: cappedSelectedIds,
    selectedAssets,
    selectedFolderIds: input.selectedFolderIds
      .filter((id) => typeof id === 'string' && id.trim().length > 0)
      .slice(0, 200),
    viewer: {
      open: input.previewAsset !== null,
      asset: input.previewAsset ? toDesktopAssetSummary(input.previewAsset) : null,
    },
    updatedAt,
  };
}
