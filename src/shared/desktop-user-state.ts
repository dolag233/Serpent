import { z } from 'zod';

const identifierSchema = z.string().trim().min(1).max(255);

export const DESKTOP_STATE_MAX_ASSET_SUMMARIES = 100 as const;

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
  selectedAssetIds: z.array(identifierSchema).max(500),
  selectedAssets: z.array(desktopUserStateAssetSummarySchema).max(DESKTOP_STATE_MAX_ASSET_SUMMARIES),
  selectedFolderIds: z.array(z.string().min(1).max(512)).max(200),
  viewer: desktopUserStateViewerSchema,
  updatedAt: z.string().max(64),
});
export type DesktopUserState = z.infer<typeof desktopUserStateSchema>;

export const desktopUserSelectionSchema = z.strictObject({
  hasOpenLibrary: z.boolean(),
  libraryId: identifierSchema.nullable(),
  libraryName: z.string().max(255).nullable(),
  selectedCount: z.number().int().nonnegative(),
  selectedAssetIds: z.array(identifierSchema).max(500),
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
});
export type DesktopUserSelection = z.infer<typeof desktopUserSelectionSchema>;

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

export function toDesktopUserSelection(state: DesktopUserState): DesktopUserSelection {
  return {
    hasOpenLibrary: state.hasOpenLibrary,
    libraryId: state.libraryId,
    libraryName: state.libraryName,
    selectedCount: state.selectedAssetIds.length,
    selectedAssetIds: state.selectedAssetIds,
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
  };
}
