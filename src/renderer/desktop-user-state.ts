import type {
  AssetSummary,
  CollectionSummary,
  FilterClause,
  LinkedFolderSummary,
  ManagedFolderSummary,
  SmartCollectionSummary,
  SortDefinition,
  TagSummary,
} from '../shared/asset-types';
import {
  DESKTOP_SELECTION_MAX_TOTAL_IDS,
  DESKTOP_STATE_MAX_ASSET_SUMMARIES,
  DESKTOP_STATE_SUMMARY_SELECTION_CAP,
  emptyDesktopUserState,
  type DesktopUserState,
  type DesktopUserStateAssetSummary,
  type DesktopUserStateCollection,
  type DesktopUserStateFolder,
  type DesktopUserStateLayout,
  type DesktopUserStateTab,
  type DesktopUserStateView,
} from '../shared/desktop-user-state';
import { isLibraryRootFolderId, LIBRARY_ROOT_FOLDER_ID } from '../shared/library-root-folder';
import { parseLinkedVirtualFolderId } from '../shared/linked-folder-tree';
import type { RendererLibrarySummary } from '../shared/protocol/responses';
import { compactFormatFilterTokens } from '../shared/text-media';
import type { AssetDateFilterValue } from './asset-date-filter';
import { buildTagFilterClauses, resolveTagFilterSets } from './dimension-filter-selection';
import { parseSearchExpressionDetailed } from './search-expression';
import type { WorkspaceNavLocation } from './workspace-nav-history';

export interface DesktopWorkspaceTabInput {
  readonly id: string;
  readonly title: string;
  readonly pinned?: boolean;
  readonly active: boolean;
  readonly location: WorkspaceNavLocation;
}

export interface BuildDesktopFiltersAndSortInput {
  readonly searchValue: string;
  readonly formatFilter: string;
  readonly excludeFormatFilter: boolean;
  readonly colorFilter: string;
  readonly excludeColorFilter: boolean;
  readonly colorSimilarity: number;
  readonly activeTagId: string | null;
  readonly tags: readonly TagSummary[];
  readonly tagFilter: string;
  readonly tagFilterExpression: string;
  readonly tagFilterMode: 'selection' | 'expression';
  readonly tagFilterLastValidExpression: string;
  readonly excludeTagFilter: boolean;
  readonly excludedTagFilter: string;
  readonly includeAiTagFilter: boolean;
  readonly tagFilterMatch: 'any' | 'all';
  readonly ratingFilter: string;
  readonly excludeRatingFilter: boolean;
  readonly includeAiRatingFilter: boolean;
  readonly favoriteFilter: 'any' | 'yes' | 'no';
  readonly sourceUrlFilter: 'any' | 'yes' | 'no';
  readonly availabilityFilter: 'any' | 'available' | 'missing';
  readonly excludeAvailabilityFilter: boolean;
  readonly widthRange: { readonly min: string; readonly max: string; readonly exclude: boolean };
  readonly heightRange: { readonly min: string; readonly max: string; readonly exclude: boolean };
  readonly aspectRatioRange: { readonly min: string; readonly max: string; readonly exclude: boolean };
  readonly aspectRatioRanges: ReadonlyArray<{ readonly min: string; readonly max: string }>;
  readonly longEdgeRange: { readonly min: string; readonly max: string; readonly exclude: boolean };
  readonly durationRange: { readonly min: string; readonly max: string; readonly exclude: boolean };
  readonly dateFilter: AssetDateFilterValue | null;
  readonly sortField: SortDefinition['field'];
  readonly sortOrder: SortDefinition['order'];
  readonly searchSortField: SortDefinition['field'] | 'relevance';
  readonly searchSortOrder: SortDefinition['order'];
}

function parseDesktopNumericRange(
  minInput: string,
  maxInput: string,
  scale = 1,
  integer = true,
): { min?: number; max?: number } | null {
  const minRaw = minInput.trim() === '' ? undefined : Number(minInput) * scale;
  const maxRaw = maxInput.trim() === '' ? undefined : Number(maxInput) * scale;
  if (minRaw === undefined && maxRaw === undefined) return null;
  if (
    (minRaw !== undefined && (!Number.isFinite(minRaw) || minRaw < 0)) ||
    (maxRaw !== undefined && (!Number.isFinite(maxRaw) || maxRaw < 0)) ||
    (minRaw !== undefined && maxRaw !== undefined && minRaw > maxRaw)
  ) {
    return null;
  }
  const min = minRaw === undefined ? undefined : integer ? Math.round(minRaw) : minRaw;
  const max = maxRaw === undefined ? undefined : integer ? Math.round(maxRaw) : maxRaw;
  return {
    ...(min === undefined ? {} : { min }),
    ...(max === undefined ? {} : { max }),
  };
}

export function buildActiveDesktopFiltersAndSort(input: BuildDesktopFiltersAndSortInput): {
  filters: FilterClause[];
  sort: SortDefinition | null;
} {
  const filters: FilterClause[] = [];
  const colors = input.colorFilter
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
  if (colors.length > 0) {
    filters.push({
      field: 'color',
      values: colors,
      exclude: input.excludeColorFilter,
      similarity: input.colorSimilarity,
    });
  }

  const formatValues = compactFormatFilterTokens(
    input.formatFilter
      .split(',')
      .map((v) => v.trim().replace(/^\./, ''))
      .filter(Boolean),
  );
  if (formatValues.length > 0) {
    filters.push({
      field: 'format',
      values: formatValues,
      exclude: input.excludeFormatFilter,
    });
  }

  const exactTag = input.activeTagId
    ? input.tags.find((tag) => tag.tagId === input.activeTagId)
    : undefined;
  if (
    exactTag &&
    input.tagFilterMode === 'expression' &&
    input.tagFilterExpression === JSON.stringify(exactTag.name)
  ) {
    filters.push({
      field: 'tag',
      values: [exactTag.name],
      exclude: false,
      includeAi: input.includeAiTagFilter,
    });
  } else if (input.tagFilterMode === 'expression') {
    const parsedTags = parseSearchExpressionDetailed(input.tagFilterExpression ?? '', 'tags');
    if (!parsedTags.ok && input.tagFilterLastValidExpression) {
      const lastValidTags = parseSearchExpressionDetailed(
        input.tagFilterLastValidExpression,
        'tags',
      );
      if (lastValidTags.ok && lastValidTags.expression.root) {
        filters.push({
          field: 'tag_expression',
          exclude: false,
          expression: lastValidTags.expression,
          expressionSource: input.tagFilterLastValidExpression,
          includeAi: input.includeAiTagFilter,
        });
      }
    }
    if (parsedTags.ok && parsedTags.expression.root) {
      filters.push({
        field: 'tag_expression',
        exclude: false,
        expression: parsedTags.expression,
        expressionSource: input.tagFilterExpression,
        includeAi: input.includeAiTagFilter,
      });
    }
  } else {
    filters.push(
      ...buildTagFilterClauses(
        resolveTagFilterSets({
          tagFilter: input.tagFilter,
          excludeTagFilter: input.excludeTagFilter,
          excludedTagFilter: input.excludedTagFilter,
        }),
        input.tagFilterMatch,
        input.includeAiTagFilter,
      ),
    );
  }

  const ratings = input.ratingFilter
    .split(',')
    .map((v) => v.trim())
    .filter((v) => /^[0-5]$/.test(v));
  if (ratings.length > 0) {
    filters.push({
      field: 'rating',
      values: ratings,
      exclude: input.excludeRatingFilter,
      includeAi: input.includeAiRatingFilter,
    });
  }
  if (input.favoriteFilter !== 'any') {
    filters.push({
      field: 'favorite',
      values: [],
      exclude: input.favoriteFilter === 'no',
    });
  }
  if (input.sourceUrlFilter !== 'any') {
    filters.push({
      field: 'source_url',
      values: [],
      exclude: input.sourceUrlFilter === 'no',
    });
  }
  if (input.availabilityFilter !== 'any') {
    filters.push({
      field: 'availability',
      values: [input.availabilityFilter],
      exclude: input.excludeAvailabilityFilter,
    });
  }
  if (input.dateFilter) {
    filters.push({
      field: 'asset_date',
      dateField: input.dateFilter.dateField,
      min: input.dateFilter.min,
      maxExclusive: input.dateFilter.maxExclusive,
    });
  }

  const aspectInputs =
    input.aspectRatioRanges.length > 0
      ? input.aspectRatioRanges
      : input.aspectRatioRange.min || input.aspectRatioRange.max
        ? [{ min: input.aspectRatioRange.min, max: input.aspectRatioRange.max }]
        : [];
  const aspectParsed = aspectInputs
    .map((item) => parseDesktopNumericRange(item.min, item.max, 1, false))
    .filter((range): range is NonNullable<typeof range> => range !== null);
  if (aspectParsed.length > 0) {
    filters.push({
      field: 'aspect_ratio',
      ranges: aspectParsed,
      exclude: input.aspectRatioRange.exclude,
    });
  }

  const technicalRanges: Array<{
    field: 'width' | 'height' | 'duration_ms' | 'long_edge';
    rangeInput: { readonly min: string; readonly max: string; readonly exclude: boolean };
    scale?: number;
  }> = [
    { field: 'width', rangeInput: input.widthRange },
    { field: 'height', rangeInput: input.heightRange },
    { field: 'long_edge', rangeInput: input.longEdgeRange },
    { field: 'duration_ms', rangeInput: input.durationRange, scale: 1_000 },
  ];
  for (const { field, rangeInput, scale = 1 } of technicalRanges) {
    const parsed = parseDesktopNumericRange(rangeInput.min, rangeInput.max, scale, true);
    if (parsed) {
      filters.push({ field, ranges: [parsed], exclude: rangeInput.exclude });
    }
  }

  const hasSearch = Boolean(input.searchValue.trim());
  const effectiveSortField = hasSearch ? input.searchSortField : input.sortField;
  const effectiveSortOrder = hasSearch ? input.searchSortOrder : input.sortOrder;
  const sort: SortDefinition | null =
    hasSearch && effectiveSortField === 'relevance'
      ? null
      : effectiveSortField === 'relevance'
        ? { field: input.sortField, order: input.sortOrder }
        : { field: effectiveSortField, order: effectiveSortOrder };

  return { filters, sort };
}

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
  tabs?: readonly DesktopWorkspaceTabInput[];
  filters?: readonly FilterClause[];
  sort?: SortDefinition | null;
  layout?: DesktopUserStateLayout;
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

export function mapWorkspaceTabsToDesktopTabs(input: {
  tabs: readonly DesktopWorkspaceTabInput[];
  libraryId: string | null;
  linkedFolders: readonly LinkedFolderSummary[];
}): DesktopUserStateTab[] {
  const linkedIds = new Set(input.linkedFolders.map((folder) => folder.folderId));
  return input.tabs.slice(0, 128).map((tab) => {
    const loc = tab.location;
    let view: string = 'all-assets';
    let folderId: string | null | undefined;
    let collectionId: string | null | undefined;
    let smartCollectionId: string | null | undefined;

    switch (loc.kind) {
      case 'all':
        view = 'all-assets';
        break;
      case 'root':
        view = 'library-root';
        folderId = LIBRARY_ROOT_FOLDER_ID;
        break;
      case 'folder': {
        const isLinked =
          linkedIds.has(loc.folderId) || parseLinkedVirtualFolderId(loc.folderId) !== null;
        view = isLinked ? 'linked-folder' : 'folder';
        folderId = loc.folderId.slice(0, 512);
        break;
      }
      case 'collection':
        view = 'collection';
        collectionId = loc.collectionId.slice(0, 255);
        break;
      case 'smart-collection':
        view = 'smart-collection';
        smartCollectionId = loc.collectionId.slice(0, 255);
        break;
      case 'trash':
        view = 'trash';
        break;
      case 'tag-management':
        view = 'tag-management';
        break;
      case 'plugin-sidebar':
        view = 'plugin-view';
        break;
      case 'preview':
        view = 'viewer';
        break;
      case 'similar':
        view = 'similar';
        break;
      case 'tag':
        view = 'tag';
        break;
    }

    return {
      tabId: tab.id.slice(0, 255),
      title: (tab.title || view).slice(0, 255),
      pinned: Boolean(tab.pinned),
      active: tab.active,
      libraryId: input.libraryId,
      view,
      ...(folderId === undefined ? {} : { folderId }),
      ...(collectionId === undefined ? {} : { collectionId }),
      ...(smartCollectionId === undefined ? {} : { smartCollectionId }),
    };
  });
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

  const allSelectedIds = input.selectedAssetIds
    .filter((id) => typeof id === 'string' && id.trim().length > 0)
    .slice(0, DESKTOP_SELECTION_MAX_TOTAL_IDS);
  const cappedSelectedIds = allSelectedIds.slice(0, DESKTOP_STATE_SUMMARY_SELECTION_CAP);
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
  const mappedTabs =
    input.tabs === undefined
      ? undefined
      : mapWorkspaceTabsToDesktopTabs({
        tabs: input.tabs,
        libraryId: input.library.libraryId,
        linkedFolders: input.linkedFolders,
      });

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
    ...(mappedTabs === undefined ? {} : { tabs: mappedTabs }),
    ...(input.filters === undefined ? {} : { filters: [...input.filters].slice(0, 32) }),
    ...(input.sort === undefined ? {} : { sort: input.sort }),
    ...(input.layout === undefined ? {} : { layout: input.layout }),
    ...(allSelectedIds.length > DESKTOP_STATE_SUMMARY_SELECTION_CAP
      ? {
        totalSelectedCount: allSelectedIds.length,
        allSelectedAssetIds: allSelectedIds,
      }
      : {}),
  };
}
