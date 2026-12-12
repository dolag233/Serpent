import { z } from 'zod';
import {
  filterClauseSchema,
  searchScopeSchema,
  sortDefinitionSchema,
} from './asset-types';

const identifierSchema = z.string().trim().min(1).max(255);

export const DESKTOP_STATE_MAX_ASSET_SUMMARIES = 100 as const;
export const DESKTOP_STATE_SUMMARY_SELECTION_CAP = 500 as const;
export const DESKTOP_SELECTION_MAX_PAGE_SIZE = 5_000 as const;
export const DESKTOP_SELECTION_MAX_TOTAL_IDS = 50_000 as const;

export const desktopUserStateViewSchema = z.enum([
  'none',
  'all-assets',
  'library-root',
  'folder',
  'linked-folder',
  'collection',
  'smart-collection',
  'trash',
  'tag-management',
  'plugin-view',
]);
export type DesktopUserStateView = z.infer<typeof desktopUserStateViewSchema>;

export const desktopUserStateAssetSummarySchema = z.strictObject({
  assetId: identifierSchema,
  displayName: z.string().min(1).max(255),
  mediaKind: z.string().min(1).max(64),
  locationKind: z.enum(['managed', 'linked']),
  folderId: z.string().min(1).max(512).nullable(),
  rating: z.number().int().min(0).max(5),
  favorite: z.boolean(),
  mimeType: z.string().max(255).nullable(),
  width: z.number().int().nonnegative().nullable(),
  height: z.number().int().nonnegative().nullable(),
  byteSize: z.number().int().nonnegative(),
});
export type DesktopUserStateAssetSummary = z.infer<typeof desktopUserStateAssetSummarySchema>;

export const desktopUserStateFolderSchema = z.strictObject({
  id: z.string().min(1).max(512),
  name: z.string().max(255),
  locationKind: z.enum(['managed', 'linked', 'library-root']),
});
export type DesktopUserStateFolder = z.infer<typeof desktopUserStateFolderSchema>;

export const desktopUserStateCollectionSchema = z.strictObject({
  id: z.string().min(1).max(255),
  name: z.string().max(255),
  kind: z.enum(['collection', 'smart-collection']),
});
export type DesktopUserStateCollection = z.infer<typeof desktopUserStateCollectionSchema>;

export const desktopUserStateViewerSchema = z.strictObject({
  open: z.boolean(),
  asset: desktopUserStateAssetSummarySchema.nullable(),
});
export type DesktopUserStateViewer = z.infer<typeof desktopUserStateViewerSchema>;

export const desktopUserStateTabSchema = z.strictObject({
  tabId: identifierSchema,
  title: z.string().max(255),
  pinned: z.boolean(),
  active: z.boolean(),
  libraryId: identifierSchema.nullable(),
  view: z.string().min(1).max(64),
  folderId: z.string().min(1).max(512).nullable().optional(),
  collectionId: z.string().min(1).max(255).nullable().optional(),
  smartCollectionId: z.string().min(1).max(255).nullable().optional(),
});
export type DesktopUserStateTab = z.infer<typeof desktopUserStateTabSchema>;

export const desktopUserStateLayoutSchema = z.strictObject({
  mode: z.string().min(1).max(64),
  cardSize: z.number().finite().positive().optional(),
  showSubfolders: z.boolean().optional(),
});
export type DesktopUserStateLayout = z.infer<typeof desktopUserStateLayoutSchema>;

export const desktopUserStateSchema = z.strictObject({
  hasOpenLibrary: z.boolean(),
  libraryId: identifierSchema.nullable(),
  libraryName: z.string().max(255).nullable(),
  view: desktopUserStateViewSchema,
  activeFolder: desktopUserStateFolderSchema.nullable(),
  activeCollection: desktopUserStateCollectionSchema.nullable(),
  searchQuery: z.string().max(500).nullable(),
  includeSubfolders: z.boolean(),
  showIgnored: z.boolean(),
  selectedAssetIds: z.array(identifierSchema).max(DESKTOP_STATE_SUMMARY_SELECTION_CAP),
  selectedAssets: z.array(desktopUserStateAssetSummarySchema).max(DESKTOP_STATE_MAX_ASSET_SUMMARIES),
  selectedFolderIds: z.array(z.string().min(1).max(512)).max(200),
  viewer: desktopUserStateViewerSchema,
  updatedAt: z.string().max(64),
  tabs: z.array(desktopUserStateTabSchema).max(128).optional(),
  filters: z.array(filterClauseSchema).max(32).optional(),
  sort: sortDefinitionSchema.nullable().optional(),
  layout: desktopUserStateLayoutSchema.optional(),
  totalSelectedCount: z.number().int().nonnegative().optional(),
  /** Renderer->Main un-truncated selection sync payload (up to 50,000 IDs); stripped by Main store on get(). */
  allSelectedAssetIds: z.array(identifierSchema).max(DESKTOP_SELECTION_MAX_TOTAL_IDS).optional(),
});
export type DesktopUserState = z.infer<typeof desktopUserStateSchema>;

export const desktopUserSelectionSchema = z.strictObject({
  hasOpenLibrary: z.boolean(),
  libraryId: identifierSchema.nullable(),
  libraryName: z.string().max(255).nullable(),
  selectedCount: z.number().int().nonnegative(),
  selectedAssetIds: z.array(identifierSchema).max(DESKTOP_SELECTION_MAX_PAGE_SIZE),
  selectedAssets: z.array(desktopUserStateAssetSummarySchema).max(DESKTOP_STATE_MAX_ASSET_SUMMARIES),
  selectedFolderIds: z.array(z.string().min(1).max(512)).max(200),
  viewerOpen: z.boolean(),
  viewedAsset: desktopUserStateAssetSummarySchema.nullable(),
  activeScope: z.strictObject({
    view: desktopUserStateViewSchema,
    activeFolder: desktopUserStateFolderSchema.nullable(),
    activeCollection: desktopUserStateCollectionSchema.nullable(),
    searchQuery: z.string().max(500).nullable(),
  }),
  updatedAt: z.string().max(64),
  offset: z.number().int().nonnegative().optional(),
  limit: z.number().int().positive().max(DESKTOP_SELECTION_MAX_PAGE_SIZE).optional(),
  hasMore: z.boolean().optional(),
});
export type DesktopUserSelection = z.infer<typeof desktopUserSelectionSchema>;

export const pluginOpenViewLocationSchema = z.enum([
  'left-sidebar',
  'sidebar',
  'inspector',
  'bottom-panel',
  'workspace',
  'modal',
  'viewer',
  'settings',
]);
export type PluginOpenViewLocation = z.infer<typeof pluginOpenViewLocationSchema>;

export const desktopWorkspaceControlPayloadSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('navigate'),
    libraryId: identifierSchema,
    openInNewTab: z.boolean(),
    tabId: identifierSchema.optional(),
    title: z.string().min(1).max(160).optional(),
    scope: searchScopeSchema.nullable().optional(),
    searchText: z.string().max(500).optional(),
    filters: z.array(filterClauseSchema).max(16).nullable().optional(),
    sort: sortDefinitionSchema.nullable().optional(),
  }),
  z.strictObject({
    kind: z.literal('selection.set'),
    libraryId: identifierSchema,
    assetIds: z.array(identifierSchema).max(10_000),
    folderIds: z.array(z.string().min(1).max(512)).max(1_000).optional(),
    scrollIntoView: z.boolean(),
  }),
]);
export type DesktopWorkspaceControlPayload = z.infer<typeof desktopWorkspaceControlPayloadSchema>;

export function emptyDesktopUserState(): DesktopUserState {
  return {
    hasOpenLibrary: false,
    libraryId: null,
    libraryName: null,
    view: 'none',
    activeFolder: null,
    activeCollection: null,
    searchQuery: null,
    includeSubfolders: false,
    showIgnored: false,
    selectedAssetIds: [],
    selectedAssets: [],
    selectedFolderIds: [],
    viewer: {
      open: false,
      asset: null,
    },
    updatedAt: new Date(0).toISOString(),
  };
}

export interface DesktopSelectionPaginationOptions {
  offset?: number;
  limit?: number;
  allSelectedAssetIds?: readonly string[];
}

export function toDesktopUserSelection(
  state: DesktopUserState,
  options?: DesktopSelectionPaginationOptions,
): DesktopUserSelection {
  const fullIds = options?.allSelectedAssetIds ?? state.allSelectedAssetIds ?? state.selectedAssetIds;
  const totalCount = Math.max(state.totalSelectedCount ?? 0, fullIds.length, state.selectedAssetIds.length);
  const paginationRequested = options?.offset !== undefined || options?.limit !== undefined;
  const offset = options?.offset ?? 0;
  const limit = options?.limit ?? DESKTOP_STATE_SUMMARY_SELECTION_CAP;
  const pageIds = paginationRequested
    ? fullIds.slice(offset, offset + limit)
    : fullIds.slice(0, DESKTOP_STATE_SUMMARY_SELECTION_CAP);

  return {
    hasOpenLibrary: state.hasOpenLibrary,
    libraryId: state.libraryId,
    libraryName: state.libraryName,
    selectedCount: totalCount,
    selectedAssetIds: [...pageIds],
    selectedAssets: state.selectedAssets,
    selectedFolderIds: state.selectedFolderIds,
    viewerOpen: state.viewer.open,
    viewedAsset: state.viewer.asset,
    activeScope: {
      view: state.view,
      activeFolder: state.activeFolder,
      activeCollection: state.activeCollection,
      searchQuery: state.searchQuery,
    },
    updatedAt: state.updatedAt,
    ...(paginationRequested
      ? {
        offset,
        limit,
        hasMore: offset + pageIds.length < fullIds.length,
      }
      : {}),
  };
}
