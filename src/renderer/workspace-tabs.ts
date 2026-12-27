import {
  encodeLinkedVirtualFolderId,
  linkedAssetDirectory,
} from "../shared/linked-folder-tree";
import { DEFAULT_COLOR_SIMILARITY } from "../shared/color-filter-presets";
import type { AssetDateFilterValue } from "./asset-date-filter";
import {
  type WorkspaceNavLocation,
  type WorkspaceNavViewport,
} from "./workspace-nav-history";
import { resolveTagFilterSets } from "./dimension-filter-selection";

export interface WorkspaceTabBrowseFilters {
  formatFilter: string;
  excludeFormatFilter: boolean;
  colorFilter: string;
  excludeColorFilter: boolean;
  colorSimilarity: number;
  tagFilter: string;
  tagFilterExpression?: string;
  tagFilterMode?: "selection" | "expression";
  tagFilterLastValidExpression?: string;
  excludeTagFilter: boolean;
  excludedTagFilter: string;
  includeAiTagFilter: boolean;
  tagFilterMatch: "any" | "all";
  ratingFilter: string;
  excludeRatingFilter: boolean;
  includeAiRatingFilter: boolean;
  favoriteFilter: "any" | "yes" | "no";
  sourceUrlFilter: "any" | "yes" | "no";
  availabilityFilter: "any" | "available" | "missing";
  excludeAvailabilityFilter: boolean;
  widthRange: { min: string; max: string; exclude: boolean };
  heightRange: { min: string; max: string; exclude: boolean };
  aspectRatioRange: { min: string; max: string; exclude: boolean };
  aspectRatioRanges: Array<{ min: string; max: string }>;
  longEdgeRange: { min: string; max: string; exclude: boolean };
  durationRange: { min: string; max: string; exclude: boolean };
  /** Optional for restoring workspace sessions saved before date filtering. */
  dateFilter?: AssetDateFilterValue | null;
}

/** Restore the tag condition while migrating workspaces saved before expressions existed. */
export function resolveWorkspaceTagExpression(
  filters: Pick<WorkspaceTabBrowseFilters,
    "tagFilter" | "tagFilterExpression" | "tagFilterMode" | "excludeTagFilter" | "excludedTagFilter" | "tagFilterMatch">,
): string {
  if (filters.tagFilterMode === "expression") return filters.tagFilterExpression ?? "";
  if (!filters.tagFilterMode && filters.tagFilterExpression?.trim()) return filters.tagFilterExpression;

  const selection = resolveTagFilterSets({
    tagFilter: filters.tagFilter,
    excludeTagFilter: filters.excludeTagFilter,
    excludedTagFilter: filters.excludedTagFilter,
  });
  const quote = (name: string) => `"${name.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
  const includes = selection.includes.map(quote);
  const positive = includes.length === 0
    ? []
    : filters.tagFilterMatch === "all" || includes.length === 1
      ? includes
      : [`(${includes.join(" | ")})`];
  return [...positive, ...selection.excludes.map((name) => `-${quote(name)}`)].join(" ");
}

export interface WorkspaceTabBrowseState {
  searchValue: string;
  filters: WorkspaceTabBrowseFilters;
  sortField: "name" | "extension" | "modified_at" | "created_at" | "byte_size" | "long_edge" | "duration" | "rating" | "color" | "author";
  sortOrder: "asc" | "desc";
  shuffleSeed: number | null;
  folderRecursive: boolean;
  collectionRecursive: boolean;
  showIgnoredItems: boolean;
}

const EMPTY_VIEWPORT: WorkspaceNavViewport = {
  scrollTop: 0,
  scrollProgress: 0,
  scrollExtent: 0,
};

export const MAX_WORKSPACE_TABS = 50;

export interface WorkspaceTabSession {
  readonly id: string;
  /**
   * This tab's current location (the view it shows when active). The shared
   * Back/Forward timeline lives outside the tabs; this is only the tab's
   * present state, restored when it is re-activated.
   */
  location: WorkspaceNavLocation;
  /** Cached scroll position restored when the tab is re-activated. */
  viewport: WorkspaceNavViewport;
  selectedAssetIds: string[];
  selectedAssetId: string | null;
  browseState: WorkspaceTabBrowseState | null;
  cachedTitle: string | null;
}

export interface WorkspaceTabsState {
  readonly tabs: readonly WorkspaceTabSession[];
  readonly activeTabId: string;
}

export interface CloseWorkspaceTabResult {
  readonly state: WorkspaceTabsState;
  readonly removedTabIds: readonly string[];
  readonly shouldNavigateToAll: boolean;
}

export interface DetachWorkspaceTabResult {
  readonly state: WorkspaceTabsState;
  readonly detachedTab: WorkspaceTabSession | null;
  readonly wasActive: boolean;
}

export type WorkspaceTabIdFactory = () => string;

let fallbackId = 0;

export function createWorkspaceTabId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  return uuid ?? `workspace-tab-${Date.now().toString(36)}-${(++fallbackId).toString(36)}`;
}

function createTab(id: string, location: WorkspaceNavLocation = { kind: "all" }): WorkspaceTabSession {
  return {
    id,
    location,
    viewport: { ...EMPTY_VIEWPORT },
    selectedAssetIds: [],
    selectedAssetId: null,
    browseState: null,
    cachedTitle: null,
  };
}

export function cloneWorkspaceTabBrowseState(
  state: WorkspaceTabBrowseState,
): WorkspaceTabBrowseState {
  return {
    ...state,
    filters: {
      ...state.filters,
      widthRange: { ...state.filters.widthRange },
      heightRange: { ...state.filters.heightRange },
      aspectRatioRange: { ...state.filters.aspectRatioRange },
      aspectRatioRanges: state.filters.aspectRatioRanges.map((range) => ({ ...range })),
      longEdgeRange: { ...state.filters.longEdgeRange },
      durationRange: { ...state.filters.durationRange },
      ...(state.filters.dateFilter
        ? { dateFilter: { ...state.filters.dateFilter } }
        : {}),
    },
  };
}

function cloneWorkspaceTabSession(
  tab: WorkspaceTabSession,
  idOverride = tab.id,
): WorkspaceTabSession {
  return {
    id: idOverride,
    location: tab.location,
    viewport: { ...tab.viewport },
    selectedAssetIds: [...tab.selectedAssetIds],
    selectedAssetId: tab.selectedAssetId,
    browseState: tab.browseState
      ? cloneWorkspaceTabBrowseState(tab.browseState)
      : null,
    cachedTitle: tab.cachedTitle,
  };
}

export function createDefaultWorkspaceTabBrowseState(
  sortField: WorkspaceTabBrowseState["sortField"] = "name",
  sortOrder: WorkspaceTabBrowseState["sortOrder"] = "asc",
): WorkspaceTabBrowseState {
  const emptyRange = () => ({ min: "", max: "", exclude: false });
  return {
    searchValue: "",
    filters: {
      formatFilter: "",
      excludeFormatFilter: false,
      colorFilter: "",
      excludeColorFilter: false,
      colorSimilarity: DEFAULT_COLOR_SIMILARITY,
      tagFilter: "",
      tagFilterExpression: "",
      tagFilterMode: "expression",
      tagFilterLastValidExpression: "",
      excludeTagFilter: false,
      excludedTagFilter: "",
      includeAiTagFilter: true,
      tagFilterMatch: "any",
      ratingFilter: "",
      excludeRatingFilter: false,
      includeAiRatingFilter: true,
      favoriteFilter: "any",
      sourceUrlFilter: "any",
      availabilityFilter: "any",
      excludeAvailabilityFilter: false,
      widthRange: emptyRange(),
      heightRange: emptyRange(),
      aspectRatioRange: emptyRange(),
      aspectRatioRanges: [],
      longEdgeRange: emptyRange(),
      durationRange: emptyRange(),
      dateFilter: null,
    },
    sortField,
    sortOrder,
    shuffleSeed: null,
    folderRecursive: false,
    collectionRecursive: true,
    showIgnoredItems: false,
  };
}

export function workspaceTabBrowseStateHasDiscoveryInput(
  state: WorkspaceTabBrowseState,
): boolean {
  const filters = state.filters;
  return Boolean(
    state.searchValue.trim() ||
    filters.colorFilter.trim() ||
    filters.formatFilter.trim() ||
    filters.tagFilter.trim() ||
    Boolean(filters.tagFilterExpression?.trim()) ||
    filters.ratingFilter.trim() ||
    filters.favoriteFilter !== "any" ||
    filters.sourceUrlFilter !== "any" ||
    filters.availabilityFilter !== "any" ||
    filters.widthRange.min || filters.widthRange.max ||
    filters.heightRange.min || filters.heightRange.max ||
    filters.aspectRatioRange.min || filters.aspectRatioRange.max ||
    filters.aspectRatioRanges.length > 0 ||
    filters.durationRange.min || filters.durationRange.max ||
    filters.longEdgeRange.min || filters.longEdgeRange.max ||
    Boolean(filters.dateFilter) ||
    state.sortField !== "name" ||
    state.sortOrder !== "asc"
  );
}

export function createWorkspaceTabs(
  idFactory: WorkspaceTabIdFactory = createWorkspaceTabId,
): WorkspaceTabsState {
  const first = createTab(idFactory());
  return { tabs: [first], activeTabId: first.id };
}

export function getWorkspaceTab(
  state: WorkspaceTabsState,
  tabId: string,
): WorkspaceTabSession | undefined {
  return state.tabs.find((tab) => tab.id === tabId);
}

export function addWorkspaceTab(
  state: WorkspaceTabsState,
  locationOrIdFactory: WorkspaceNavLocation | WorkspaceTabIdFactory = createWorkspaceTabId,
  maybeIdFactory: WorkspaceTabIdFactory = createWorkspaceTabId,
): WorkspaceTabsState {
  const location =
    typeof locationOrIdFactory === "function"
      ? ({ kind: "all" } as const)
      : locationOrIdFactory;
  const idFactory =
    typeof locationOrIdFactory === "function" ? locationOrIdFactory : maybeIdFactory;
  const tab = createTab(idFactory(), location);
  return { tabs: [...state.tabs, tab], activeTabId: tab.id };
}

export function selectWorkspaceTab(
  state: WorkspaceTabsState,
  tabId: string,
): WorkspaceTabsState {
  if (state.activeTabId === tabId || !state.tabs.some((tab) => tab.id === tabId)) {
    return state;
  }
  return { ...state, activeTabId: tabId };
}

/** Reorders tabs without touching tab identity, history, or the active tab. */
export function moveWorkspaceTab(
  state: WorkspaceTabsState,
  tabId: string,
  toIndex: number,
): WorkspaceTabsState {
  const fromIndex = state.tabs.findIndex((tab) => tab.id === tabId);
  if (fromIndex < 0) return state;
  const targetIndex = Math.max(
    0,
    Math.min(Math.trunc(toIndex), state.tabs.length - 1),
  );
  if (targetIndex === fromIndex) return state;
  const tabs = [...state.tabs];
  const [moved] = tabs.splice(fromIndex, 1);
  tabs.splice(targetIndex, 0, moved!);
  return { ...state, tabs };
}

/**
 * Detaches a tab for cross-window transfer WITHOUT recording it as closed.
 * If the detached tab was active and >= 1 tabs remain, activates its right
 * neighbor (`tabs[removedIndex]`), or its left neighbor (`tabs[removedIndex - 1]`)
 * when detaching the rightmost tab.
 */
export function detachWorkspaceTab(
  state: WorkspaceTabsState,
  tabId: string,
  fallbackIdFactory: WorkspaceTabIdFactory = createWorkspaceTabId,
): DetachWorkspaceTabResult {
  const removedIndex = state.tabs.findIndex((tab) => tab.id === tabId);
  if (removedIndex < 0) {
    return { state, detachedTab: null, wasActive: false };
  }
  const detachedTab = cloneWorkspaceTabSession(state.tabs[removedIndex]!);
  const wasActive = state.activeTabId === tabId;

  if (state.tabs.length === 1) {
    return {
      state: createWorkspaceTabs(fallbackIdFactory),
      detachedTab,
      wasActive,
    };
  }

  const tabs = state.tabs.filter((tab) => tab.id !== tabId);
  const activeTabId = wasActive
    ? tabs[Math.min(removedIndex, tabs.length - 1)]!.id
    : state.activeTabId;
  return {
    state: { tabs, activeTabId },
    detachedTab,
    wasActive,
  };
}

/**
 * Inserts a transferred tab session into `state` at `insertIndex`, preserving
 * its full browse filters, scroll viewport, and selection, ensuring id
 * uniqueness, respecting the 50-tab cap, and activating the inserted tab.
 */
export function insertWorkspaceTabSession(
  state: WorkspaceTabsState,
  tab: WorkspaceTabSession,
  insertIndex?: number,
  idFactory: WorkspaceTabIdFactory = createWorkspaceTabId,
): WorkspaceTabsState {
  if (state.tabs.length >= MAX_WORKSPACE_TABS) {
    return state;
  }
  let resolvedId = tab.id;
  while (state.tabs.some((existing) => existing.id === resolvedId)) {
    resolvedId = idFactory();
  }
  const insertedTab = cloneWorkspaceTabSession(tab, resolvedId);
  const clampedIndex = Math.max(
    0,
    Math.min(
      insertIndex === undefined ? state.tabs.length : Math.trunc(insertIndex),
      state.tabs.length,
    ),
  );
  const tabs = [...state.tabs];
  tabs.splice(clampedIndex, 0, insertedTab);
  return {
    tabs,
    activeTabId: insertedTab.id,
  };
}

/**
 * How much of the tab-width budget a tab may use at a given tab count. The
 * budget itself lives in CSS (an eight-character title plus the icon, paddings
 * and close chip, so it also follows the font-scale setting); few tabs get all
 * of it, and past three the share steps down so every title keeps a readable
 * run of text instead of every tab collapsing to an ellipsis.
 */
export const WORKSPACE_TAB_WIDTH_SCALES = [
  1, 1, 1, 0.94, 0.88, 0.82, 0.76, 0.75,
] as const;

export function workspaceTabWidthScale(tabCount: number): number {
  const index = Math.min(
    Math.max(Math.trunc(tabCount) - 1, 0),
    WORKSPACE_TAB_WIDTH_SCALES.length - 1,
  );
  return WORKSPACE_TAB_WIDTH_SCALES[index]!;
}

export function updateWorkspaceTabContext(
  state: WorkspaceTabsState,
  tabId: string,
  context: {
    selectedAssetIds?: readonly string[];
    selectedAssetId?: string | null;
    cachedTitle?: string;
  },
): WorkspaceTabsState {
  const index = state.tabs.findIndex((tab) => tab.id === tabId);
  if (index < 0) return state;
  const current = state.tabs[index]!;
  const nextTab: WorkspaceTabSession = {
    ...current,
    selectedAssetIds: context.selectedAssetIds
      ? [...context.selectedAssetIds]
      : current.selectedAssetIds,
    selectedAssetId: context.selectedAssetId === undefined
      ? current.selectedAssetId
      : context.selectedAssetId,
    cachedTitle: context.cachedTitle ?? current.cachedTitle,
  };
  const tabs = [...state.tabs];
  tabs[index] = nextTab;
  return { ...state, tabs };
}

export function updateWorkspaceTabBrowseState(
  state: WorkspaceTabsState,
  tabId: string,
  browseState: WorkspaceTabBrowseState,
): WorkspaceTabsState {
  const index = state.tabs.findIndex((tab) => tab.id === tabId);
  if (index < 0) return state;
  const tabs = [...state.tabs];
  tabs[index] = { ...tabs[index]!, browseState };
  return { ...state, tabs };
}

/** Sets a tab's current location (tab-switch replay / user navigation cache). */
export function setWorkspaceTabLocation(
  state: WorkspaceTabsState,
  tabId: string,
  location: WorkspaceNavLocation,
): WorkspaceTabsState {
  const index = state.tabs.findIndex((tab) => tab.id === tabId);
  if (index < 0) return state;
  const tabs = [...state.tabs];
  tabs[index] = { ...tabs[index]!, location };
  return { ...state, tabs };
}

/** Sets a tab's cached scroll viewport (cross-tab Back/Forward replay). */
export function setWorkspaceTabViewport(
  state: WorkspaceTabsState,
  tabId: string,
  viewport: WorkspaceNavViewport,
): WorkspaceTabsState {
  const index = state.tabs.findIndex((tab) => tab.id === tabId);
  if (index < 0) return state;
  const tabs = [...state.tabs];
  tabs[index] = { ...tabs[index]!, viewport };
  return { ...state, tabs };
}

export function closeWorkspaceTab(
  state: WorkspaceTabsState,
  tabId: string,
): CloseWorkspaceTabResult {
  const index = state.tabs.findIndex((tab) => tab.id === tabId);
  if (index < 0) {
    return { state, removedTabIds: [], shouldNavigateToAll: false };
  }

  if (state.tabs.length === 1) {
    const onlyTab = state.tabs[0]!;
    onlyTab.location = { kind: "all" };
    onlyTab.viewport = { ...EMPTY_VIEWPORT };
    onlyTab.selectedAssetIds = [];
    onlyTab.selectedAssetId = null;
    onlyTab.browseState = null;
    onlyTab.cachedTitle = null;
    return {
      state: { ...state, tabs: [...state.tabs] },
      removedTabIds: [],
      shouldNavigateToAll: true,
    };
  }

  const tabs = state.tabs.filter((tab) => tab.id !== tabId);
  const activeTabId = state.activeTabId === tabId
    ? tabs[Math.min(index, tabs.length - 1)]!.id
    : state.activeTabId;
  return {
    state: { tabs, activeTabId },
    removedTabIds: [tabId],
    shouldNavigateToAll: state.activeTabId === tabId,
  };
}

export function closeWorkspaceTabsExcept(
  state: WorkspaceTabsState,
  keepTabId: string,
): CloseWorkspaceTabResult {
  const keepTab = getWorkspaceTab(state, keepTabId);
  if (!keepTab) return { state, removedTabIds: [], shouldNavigateToAll: false };
  const removedTabIds = state.tabs.filter((tab) => tab.id !== keepTabId).map((tab) => tab.id);
  return {
    state: { tabs: [keepTab], activeTabId: keepTabId },
    removedTabIds,
    shouldNavigateToAll: state.activeTabId !== keepTabId,
  };
}

export const MAX_CLOSED_WORKSPACE_TABS = 20;

export interface ClosedWorkspaceTabRecord {
  readonly location: WorkspaceNavLocation;
  readonly viewport: WorkspaceNavViewport;
  readonly browseState: WorkspaceTabBrowseState | null;
  readonly cachedTitle: string | null;
  readonly closedAtIndex: number;
}

export function pushClosedWorkspaceTab(
  stack: readonly ClosedWorkspaceTabRecord[],
  tab: WorkspaceTabSession,
  closedAtIndex: number,
  maxEntries: number = MAX_CLOSED_WORKSPACE_TABS,
): ClosedWorkspaceTabRecord[] {
  const record: ClosedWorkspaceTabRecord = {
    location: tab.location,
    viewport: { ...tab.viewport },
    browseState: tab.browseState,
    cachedTitle: tab.cachedTitle,
    closedAtIndex: Math.max(0, Math.trunc(closedAtIndex)),
  };
  const next = [...stack, record];
  return next.length > maxEntries ? next.slice(next.length - maxEntries) : next;
}

export function popClosedWorkspaceTab(
  stack: readonly ClosedWorkspaceTabRecord[],
): {
  readonly record: ClosedWorkspaceTabRecord | null;
  readonly stack: ClosedWorkspaceTabRecord[];
} {
  if (stack.length === 0) return { record: null, stack: [] };
  return {
    record: stack[stack.length - 1]!,
    stack: stack.slice(0, -1),
  };
}

export function reopenWorkspaceTab(
  state: WorkspaceTabsState,
  record: ClosedWorkspaceTabRecord,
  idFactory: WorkspaceTabIdFactory = createWorkspaceTabId,
): WorkspaceTabsState {
  const tab: WorkspaceTabSession = {
    id: idFactory(),
    location: record.location,
    viewport: { ...record.viewport },
    selectedAssetIds: [],
    selectedAssetId: null,
    browseState: record.browseState,
    cachedTitle: record.cachedTitle,
  };
  const insertAt = Math.max(0, Math.min(record.closedAtIndex, state.tabs.length));
  const tabs = [...state.tabs];
  tabs.splice(insertAt, 0, tab);
  return { tabs, activeTabId: tab.id };
}

/**
 * Whether a workspace location itself renders a browsable asset list. Plugin
 * standalone pages and the tag-management workspace are tools rather than
 * asset lists; a viewer tab opened from them must fall back to the asset's
 * own folder as its backing grid.
 */
export function workspaceLocationHostsAssetList(
  location: WorkspaceNavLocation,
): boolean {
  return location.kind !== "tag-management" && location.kind !== "plugin-sidebar";
}

/** The library folder that actually contains a managed or linked asset. */
export function assetFolderWorkspaceLocation(asset: {
  locationKind: "managed" | "linked";
  managedFolderId: string | null;
  linkedFolderId?: string | null;
  relativeFilePath?: string;
}): WorkspaceNavLocation {
  if (asset.locationKind === "linked") {
    if (!asset.linkedFolderId) return { kind: "all" };
    const directory = asset.relativeFilePath
      ? linkedAssetDirectory(asset.relativeFilePath)
      : "";
    return {
      kind: "folder",
      folderId:
        directory === ""
          ? asset.linkedFolderId
          : encodeLinkedVirtualFolderId(asset.linkedFolderId, directory),
    };
  }
  return asset.managedFolderId
    ? { kind: "folder", folderId: asset.managedFolderId }
    : { kind: "root" };
}
