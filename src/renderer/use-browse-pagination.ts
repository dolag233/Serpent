/**
 * Serpent-ws4k / Serpent-sa65: virtualized browse/search loading controller.
 *
 * First page paints immediately; a compact full-scope identity/geometry index
 * owns scrollbar layout. Scroll jumps fetch only the contiguous real-summary
 * pages intersecting the viewport. No synthetic AssetSummary cards exist.
 */

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";

import type {
  AssetSummary,
  BrowseLayoutEntry,
  FilterClause,
  SearchQuery,
  SearchScope,
  SortDefinition,
} from "../shared/asset-types";
import type { LibraryApiResult, SerpentLibraryApi } from "../shared/library-api";
import type { VirtualBrowseLayout } from "./browse/virtual-browse-layout";
import {
  DEFAULT_SEMANTIC_SEARCH_PAGE_SIZE,
  type SemanticSearchPageSize,
} from "./semantic-search-preferences";
import {
  browseLoadMoreObserverRoot,
  excludeLocallyDeletedAssets,
} from "./asset-browse-load-more";
import {
  browsePageOffset,
  compactBrowseLayoutIsComplete,
  browsePageOffsetsForIndices,
  contiguousBrowsePageRuns,
  mergeLoadedBrowsePage,
  mergeRankedBrowseLayoutPage,
  nextUnfilledBrowsePageOffset,
} from "./browse-window-slots";
import {
  shouldFetchCompleteBrowseIndex,
  useVirtualBrowseSession,
  type VirtualBrowseSessionLocalSnapshot,
} from "./browse/use-virtual-browse-session";

const browseDiagnosticsEnabled = Boolean(
  (globalThis as typeof globalThis & {
    serpent?: { e2e?: unknown };
  }).serpent?.e2e,
);

/** Page size for browse/search first load and window fetches. */
export const BROWSE_PAGE_SIZE = 100;
/** Default semantic batch size; each ranked query can carry its own preference. */
export const SEMANTIC_SEARCH_PAGE_SIZE = DEFAULT_SEMANTIC_SEARCH_PAGE_SIZE;
/** Scattered shuffle viewports must not enqueue the whole corpus. */
const SHUFFLE_VISIBLE_PAGE_FETCH_CAP = 6;

/**
 * The tail sentinel is deliberately disabled while the compact layout index
 * is hydrating. During that window the sentinel is still rendered directly
 * after the first page, so a large scope can look "near the end" and enqueue
 * a tail query before the full scrollbar geometry exists. That background
 * query competes with the first real scrollbar jump for the single Worker.
 */
export function shouldRunBrowseSentinel(options: {
  layoutHydrationComplete: boolean;
  total: number;
}): boolean {
  return options.layoutHydrationComplete && options.total > 0;
}

/** Match the observer's 800px root margin with an explicit geometry guard. */
export function isBrowseRootNearTail(
  root: Pick<HTMLElement, "scrollTop" | "clientHeight" | "scrollHeight"> | null,
): boolean {
  if (!root) return true;
  return root.scrollTop + root.clientHeight >= root.scrollHeight - 800;
}

export type BrowsePageDefinition =
  | {
      kind: "search";
      libraryId: string;
      query: SearchQuery | null;
      filters?: FilterClause[] | null;
      scope?: SearchScope | null;
      sort?: SortDefinition | null;
      showIgnored: boolean;
      sessionId?: string;
      target: "assets" | "trash";
      /** Keep the supplied item order. Do not replace it with a keyword layout. */
      pinnedOrder?: boolean;
      /** Stable semantic ranking snapshot; pages must never fall back to keyword search. */
      rankedAssetIds?: readonly string[];
      /** Batch size captured when this semantic query started. */
      rankedPageSize?: SemanticSearchPageSize;
      /** Image whose vector is the query. Absent for text semantic search. */
      similaritySourceAssetId?: string;
    }
  | {
      kind: "smart-collection";
      libraryId: string;
      collectionId: string;
      sessionId?: string;
      target: "assets";
    };

export type BrowseFirstPage = {
  items: AssetSummary[];
  total: number;
  offset: number;
  sessionId?: string;
  snippets?: Array<{ assetId: string; text: string }>;
};

export type BrowseAssetPage = {
  items: AssetSummary[];
  total: number;
  offset: number;
};

export function browsePageSize(definition: BrowsePageDefinition | null): number {
  return definition?.kind === "search" && definition.rankedAssetIds
    ? definition.rankedPageSize ?? SEMANTIC_SEARCH_PAGE_SIZE
    : BROWSE_PAGE_SIZE;
}

/** A ranked ID slice is consumed even when some or all summaries have vanished. */
export function browsePageFilledOffsets(options: {
  definition: BrowsePageDefinition;
  offset: number;
  limit: number;
  itemCount: number;
  pageSize: number;
}): number[] {
  const { definition, offset, limit, itemCount, pageSize } = options;
  if (definition.kind === "search" && definition.rankedAssetIds !== undefined) {
    return definition.rankedAssetIds.slice(offset, offset + limit).length > 0
      ? [browsePageOffset(offset, pageSize)]
      : [];
  }
  const filled: number[] = [];
  for (let index = 0; index < itemCount; index += pageSize) {
    filled.push(offset + index);
  }
  return filled;
}

/** Fetch one ordered summary batch from a semantic ID snapshot without keyword search. */
export async function fetchRankedBrowsePage(options: {
  api: SerpentLibraryApi;
  definition: BrowsePageDefinition;
  offset: number;
  limit: number;
}): Promise<LibraryApiResult<BrowseAssetPage> | null> {
  const { api, definition } = options;
  if (definition.kind !== "search" || !definition.rankedAssetIds) return null;
  const offset = Math.max(0, Math.trunc(options.offset));
  const limit = Math.max(0, Math.trunc(options.limit));
  const assetIds = definition.rankedAssetIds.slice(offset, offset + limit);
  if (assetIds.length === 0) {
    return {
      ok: true,
      value: { items: [], total: definition.rankedAssetIds.length, offset },
    };
  }
  const listed = await api.listAssets({
    libraryId: definition.libraryId,
    recursive: true,
    assetIds,
  });
  if (!listed.ok) return listed;
  const rank = new Map(assetIds.map((assetId, index) => [assetId, index] as const));
  return {
    ok: true,
    value: {
      items: [...listed.value].sort((left, right) =>
        (rank.get(left.assetId) ?? assetIds.length) - (rank.get(right.assetId) ?? assetIds.length)),
      total: definition.rankedAssetIds.length,
      offset,
    },
  };
}

export async function fetchFirstRankedBrowsePage(options: {
  api: SerpentLibraryApi;
  libraryId: string;
  rankedAssetIds: readonly string[];
  pageSize: SemanticSearchPageSize;
  shouldContinue?: () => boolean;
}): Promise<LibraryApiResult<{ items: AssetSummary[]; rankedAssetIds: readonly string[] }> | null> {
  const definition: BrowsePageDefinition = {
    kind: "search",
    libraryId: options.libraryId,
    query: null,
    showIgnored: false,
    target: "assets",
    rankedAssetIds: options.rankedAssetIds,
  };
  for (let offset = 0; offset < options.rankedAssetIds.length; offset += options.pageSize) {
    if (options.shouldContinue?.() === false) return null;
    const page = await fetchRankedBrowsePage({
      api: options.api,
      definition,
      offset,
      limit: options.pageSize,
    });
    if (!page) return null;
    if (!page.ok) return page;
    if (options.shouldContinue?.() === false) return null;
    if (page.value.items.length > 0) {
      return {
        ok: true,
        value: {
          items: page.value.items,
          rankedAssetIds: options.rankedAssetIds.slice(offset),
        },
      };
    }
  }
  return { ok: true, value: { items: [], rankedAssetIds: [] } };
}

export type BeginBrowsePage = (
  definition: BrowsePageDefinition,
  firstPage: BrowseFirstPage,
) => void;

/**
 * Fetch the full-scope id set for select-all / invert (idsOnly). Pure helper —
 * the hook wraps it in a generation guard so a stale result is never applied.
 */
export async function fetchBrowseScopeIds(options: {
  api: SerpentLibraryApi;
  definition: BrowsePageDefinition;
}): Promise<string[] | null> {
  const { api, definition } = options;
  if (definition.kind === "search" && definition.rankedAssetIds) {
    return [...definition.rankedAssetIds];
  }
  if (definition.sessionId) {
    const result = await api.fetchBrowseSessionAssetIds({
      libraryId: definition.libraryId,
      sessionId: definition.sessionId,
    });
    return result.ok && Array.isArray(result.value)
      ? result.value
      : null;
  }
  if (definition.kind === "smart-collection") {
    const result = await api.executeSmartCollection({
      libraryId: definition.libraryId,
      collectionId: definition.collectionId,
      idsOnly: true,
    });
    return result.ok ? (result.value.assetIds ?? []) : null;
  }
  const result = await api.searchAssets({
    libraryId: definition.libraryId,
    query: definition.query,
    filters: definition.filters ?? undefined,
    scope: definition.scope ?? undefined,
    sort: definition.sort ?? undefined,
    showIgnored: definition.showIgnored,
    idsOnly: true,
  });
  return result.ok ? (result.value.assetIds ?? []) : null;
}

/** Fetch only the full-scope identity + geometry index used by virtual layout. */
export async function fetchBrowseLayout(options: {
  api: SerpentLibraryApi;
  definition: BrowsePageDefinition;
}): Promise<BrowseLayoutEntry[] | null> {
  const { api, definition } = options;
  if (definition.kind === "search" && definition.rankedAssetIds) return null;
  const result = definition.kind === "smart-collection"
    ? await api.executeSmartCollection({
        libraryId: definition.libraryId,
        collectionId: definition.collectionId,
        layoutOnly: true,
      })
    : await api.searchAssets({
        libraryId: definition.libraryId,
        query: definition.query,
        filters: definition.filters ?? undefined,
        scope: definition.scope ?? undefined,
        sort: definition.sort ?? undefined,
        showIgnored: definition.showIgnored,
        layoutOnly: true,
      });
  return result.ok && result.value.layout !== undefined
    ? result.value.layout
    : null;
}

/**
 * Guard a scope-id fetch against a superseded browse definition (Serpent-ws4k
 * review). The captured generation is compared again after the await: switching
 * folder/scope while the ids query is in flight bumps the controller
 * generation, so the stale id set is discarded instead of being applied to the
 * new scope's selection.
 *
 * Returns null both on failure and on staleness. Callers treat null/empty as a
 * no-op — they must not clear an existing selection: the synchronous
 * pre-pagination behavior only reached an empty id set through an empty scope,
 * where the keyboard/menu guards already no-op'd (see
 * dispatchSelectionKeyboardAction / hasBrowseAssets).
 */
export async function fetchBrowseScopeAssetIdsGuarded(options: {
  api: SerpentLibraryApi | null;
  definition: BrowsePageDefinition | null;
  currentGeneration: () => number;
  fetch?: (input: {
    api: SerpentLibraryApi;
    definition: BrowsePageDefinition;
  }) => Promise<string[] | null>;
}): Promise<string[] | null> {
  const { api, definition, currentGeneration } = options;
  const fetchImpl = options.fetch ?? fetchBrowseScopeIds;
  if (!api || !definition) return null;
  const generation = currentGeneration();
  const ids = await fetchImpl({ api, definition });
  if (generation !== currentGeneration()) return null;
  return ids;
}

export type BrowseSearchPageRegistration = {
  libraryId: string;
  query: SearchQuery | null;
  filters?: FilterClause[] | null;
  scope?: SearchScope | null;
  sort?: SortDefinition | null;
  showIgnored: boolean;
  sessionId?: string;
  target?: "assets" | "trash";
  items: AssetSummary[];
  total: number;
  offset: number;
  snippets?: Array<{ assetId: string; text: string }>;
  pinnedOrder?: boolean;
  rankedAssetIds?: readonly string[];
  rankedPageSize?: SemanticSearchPageSize;
  similaritySourceAssetId?: string;
};

/** Shared registration for every search-shaped first page (Serpent-ws4k). */
export function registerBrowseSearchPage(
  beginPage: BeginBrowsePage,
  input: BrowseSearchPageRegistration,
): void {
  beginPage(
    {
      kind: "search",
      libraryId: input.libraryId,
      query: input.query,
      filters: input.filters ?? null,
      scope: input.scope ?? null,
      sort: input.sort ?? null,
      showIgnored: input.showIgnored,
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      ...(input.pinnedOrder ? { pinnedOrder: true } : {}),
      ...(input.rankedAssetIds ? { rankedAssetIds: input.rankedAssetIds } : {}),
      ...(input.rankedPageSize ? { rankedPageSize: input.rankedPageSize } : {}),
      ...(input.similaritySourceAssetId ? { similaritySourceAssetId: input.similaritySourceAssetId } : {}),
      target: input.target ?? "assets",
    },
    {
      items: input.items,
      total: input.total,
      offset: input.offset,
      sessionId: input.sessionId,
      snippets: input.snippets,
    },
  );
}

export type BrowseSmartCollectionPageRegistration = {
  libraryId: string;
  collectionId: string;
  sessionId?: string;
  items: AssetSummary[];
  total: number;
  offset: number;
  snippets?: Array<{ assetId: string; text: string }>;
};

/** Shared registration for smart-collection first pages (Serpent-ws4k). */
export function registerBrowseSmartCollectionPage(
  beginPage: BeginBrowsePage,
  input: BrowseSmartCollectionPageRegistration,
): void {
  beginPage(
    {
      kind: "smart-collection",
      libraryId: input.libraryId,
      collectionId: input.collectionId,
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      target: "assets",
    },
    {
      items: input.items,
      total: input.total,
      offset: input.offset,
      sessionId: input.sessionId,
      snippets: input.snippets,
    },
  );
}

export type UseBrowsePaginationArgs = {
  api: SerpentLibraryApi | null;
  setAssets: Dispatch<SetStateAction<AssetSummary[]>>;
  setTrashedAssets: Dispatch<SetStateAction<AssetSummary[]>>;
  setBrowseLayout: Dispatch<SetStateAction<BrowseLayoutEntry[]>>;
  setVirtualBrowseLayout: Dispatch<SetStateAction<VirtualBrowseLayout | null>>;
  setSearchTotal: Dispatch<SetStateAction<number | null>>;
  setSearchOffset: Dispatch<SetStateAction<number>>;
  setSearchSnippets: Dispatch<SetStateAction<Map<string, string>>>;
  /** Called once when a current-generation page fetch fails (scope deleted mid-scroll). */
  onLoadMoreFailed?: () => void;
};

export type UseBrowsePaginationResult = {
  /** Register a brand-new query/scope and begin its compact layout fetch. */
  beginPage: (definition: BrowsePageDefinition, firstPage: BrowseFirstPage) => void;
  /** Fetch the page covering this index range (scrollbar jumps, not sequential). */
  ensureVisibleRange: (startIndex: number, endIndex: number) => Promise<void>;
  /** Fetch pages that contain these ranks (client shuffle, not a min..max span). */
  ensureVisibleIndices: (indices: readonly number[]) => Promise<void>;
  /** Fetch the next unfilled page (scroll sentinel fallback). */
  appendNextPage: () => Promise<void>;
  /** Full-scope asset ids for select-all / invert (idsOnly query). */
  fetchScopeAssetIds: () => Promise<string[] | null>;
  /** Matching ids across the active browse definition, including unloaded pages. */
  searchFilenamePrefix: (prefix: string) => Promise<string[] | null>;
  /**
   * Serpent-关联刷新: fold a local deletion into the pagination bookkeeping so
   * an in-flight/next append cannot resurrect deleted rows and the offset
   * counters stay consistent until the deferred full reconcile re-registers.
   */
  removeLocally: (assetIds: string[], removedCount: number) => () => void;
  /** Apply measured media geometry without restarting the browse session. */
  applyGeometryPatches: (
    patches: ReadonlyMap<string, { width: number; height: number }>,
  ) => void;
  /** Apply source/artifact route changes without restarting the browse session. */
  applyPreviewPatches: (
    patches: ReadonlyMap<string, {
      previewKind: 'source' | null;
      previewRevisionId: string | null;
    }>,
  ) => void;
  /** Drop the current definition (library close / navigation to non-browse views). */
  reset: () => void;
  hasMorePages: boolean;
  loadingMore: boolean;
  sentinelRef: (node: HTMLDivElement | null) => void;
};

/**
 * Worker discards a superseded browse-window search by returning an empty
 * page (`items: []`, `total: 0`) instead of CANCELLED. Do not treat that as
 * an empty library or as a filled offset — especially offset 0, which the
 * older `offset > 0` guard would apply and then refuse to refetch.
 */
export function isDiscardedBrowseWindowPage(
  page: { items: readonly unknown[]; total: number },
  requestOffset: number,
  knownTotal: number,
): boolean {
  return (
    page.items.length === 0 &&
    page.total === 0 &&
    (requestOffset > 0 || knownTotal > 0)
  );
}

export function isIgnorableBrowseWindowFailure(code: string | undefined): boolean {
  return code === "CANCELLED";
}

/**
 * A stale/missing BrowseSession must not freeze the canvas on the first
 * window of 100. Later pages continue through the live search query for the
 * same definition (offset/limit/filters/scope).
 */
export function browseWindowQueryMode(input: {
  sessionId?: string;
  sessionUnusable?: boolean;
}): "session" | "live" {
  if (input.sessionId && input.sessionUnusable !== true) return "session";
  return "live";
}

export function isBrowseSessionPageUnusable(
  result: { ok: boolean; value?: unknown },
): boolean {
  return (
    result.ok === true &&
    typeof result.value === "object" &&
    result.value !== null &&
    "stale" in result.value &&
    (result.value as { stale?: unknown }).stale === true
  );
}

export function useBrowsePagination(
  args: UseBrowsePaginationArgs,
): UseBrowsePaginationResult {
  const {
    api,
    setAssets,
    setTrashedAssets,
    setBrowseLayout,
    setVirtualBrowseLayout,
    setSearchTotal,
    setSearchOffset,
    setSearchSnippets,
    onLoadMoreFailed,
  } = args;

  const {
    begin: beginVirtualBrowseSession,
    seedIndex: seedVirtualBrowseIndex,
    noteVisibleRange: noteVirtualVisibleRange,
    applySummaryPage: applyVirtualSummaryPage,
    getLayout: getLoadedBrowseLayout,
    getLoadedSummaryAssetIds,
    removeEntries: removeVirtualLayoutEntries,
    applyGeometryPatches: applyVirtualGeometryPatches,
    applyPreviewPatches: applyVirtualPreviewPatches,
    isVirtualized: isVirtualBrowseSession,
    reset: resetVirtualBrowseSession,
    restoreLocalState: restoreVirtualBrowseLocalState,
    snapshotLocalState: snapshotVirtualBrowseLocalState,
  } = useVirtualBrowseSession({
    setBrowseLayout,
    setVirtualBrowseLayout,
  });

  const definitionRef = useRef<BrowsePageDefinition | null>(null);
  const generationRef = useRef(0);
  const totalRef = useRef(0);
  const layoutRef = useRef<BrowseLayoutEntry[]>([]);
  const layoutHydrationCompleteRef = useRef(false);
  const filledOffsetsRef = useRef<Set<number>>(new Set());
  const inFlightOffsetsRef = useRef<Set<number>>(new Set());
  const deletedIdsRef = useRef<Set<string>>(new Set());
  const [hasMorePages, setHasMorePages] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [sentinelNode, setSentinelNode] = useState<HTMLDivElement | null>(null);
  // Re-arm the IntersectionObserver after the compact layout response settles.
  // The observer must not depend on the large layout array itself.
  const [layoutHydrationVersion, setLayoutHydrationVersion] = useState(0);

  const applyTarget = useCallback(
    (definition: BrowsePageDefinition) =>
      definition.target === "trash" ? setTrashedAssets : setAssets,
    [setAssets, setTrashedAssets],
  );

  const refreshHasMore = useCallback((
    total: number,
    filled: ReadonlySet<number>,
    pageSize = BROWSE_PAGE_SIZE,
  ) => {
    for (let offset = 0; offset < total; offset += pageSize) {
      if (!filled.has(offset)) {
        setHasMorePages(true);
        return;
      }
    }
    setHasMorePages(false);
  }, []);

  const refreshUnrankedLayoutFromSession = useCallback(() => {
    const definition = definitionRef.current;
    // Ranked searches own an ordered compact layout in this hook. The virtual
    // session intentionally has no complete layout for them, so copying its
    // empty/partial cache here would discard already loaded ranked batches.
    if (
      definition?.kind === "search"
      && definition.rankedAssetIds !== undefined
    ) return;
    layoutRef.current = getLoadedBrowseLayout();
  }, [getLoadedBrowseLayout]);

  const beginPage = useCallback(
    (definition: BrowsePageDefinition, firstPage: BrowseFirstPage) => {
      definitionRef.current = definition;
      generationRef.current += 1;
      inFlightOffsetsRef.current = new Set();
      deletedIdsRef.current = new Set();
      totalRef.current = firstPage.total;
      const generation = generationRef.current;
      const pageSize = browsePageSize(definition);
      const virtualized = beginVirtualBrowseSession({
        libraryId: definition.libraryId,
        sessionId: definition.sessionId,
        total: firstPage.total,
        generation,
        firstPage,
      });
      layoutRef.current = getLoadedBrowseLayout();
      // Compact scopes paginate from the first window. Blocking the sentinel
      // until layout-only hydration used to freeze folders >100 on page 0
      // when that fetch lagged or failed (Serpent-9cfc8c). Virtual sessions
      // (first page smaller than COUNT) already carry full-range COUNT geometry,
      // so a tail probe is safe.
      layoutHydrationCompleteRef.current = true;
      setLayoutHydrationVersion((version) => version + 1);
      const filled = new Set<number>();
      filled.add(browsePageOffset(firstPage.offset, pageSize));
      filledOffsetsRef.current = filled;
      setLoadingMore(false);
      setSearchOffset(firstPage.offset + firstPage.items.length);
      setSearchTotal(firstPage.total);
      setSearchSnippets(
        new Map(
          (firstPage.snippets ?? []).map((snippet) => [snippet.assetId, snippet.text]),
        ),
      );
      refreshHasMore(firstPage.total, filled, pageSize);
      applyTarget(definition)([...firstPage.items]);
      if (definition.kind === "search" && (definition.pinnedOrder || definition.rankedAssetIds)) {
        setVirtualBrowseLayout(null);
        layoutRef.current = definition.rankedAssetIds
          ? mergeRankedBrowseLayoutPage({
              current: [],
              items: firstPage.items,
              rankedAssetIds: definition.rankedAssetIds,
            })
          : firstPage.items.map((asset) => ({
              assetId: asset.assetId,
              width: asset.width,
              height: asset.height,
              displayName: asset.displayName,
              relativeFilePath: asset.relativeFilePath,
              byteSize: asset.byteSize,
              modifiedAt: asset.modifiedAt,
              rating: asset.rating,
              previewArtifactId: asset.thumbnailArtifactId,
              ...(asset.previewKind ? { previewKind: asset.previewKind } : {}),
              ...(asset.previewRevisionId ? { previewRevisionId: asset.previewRevisionId } : {}),
            }));
        setBrowseLayout(layoutRef.current);
        return;
      }
      if (api) {
        // CANVAS-038: a scope within the one-shot bound loads its complete compact
        // index exactly once, so geometry never changes again while scrolling.
        // Above the bound that request is O(scope) on the renderer main thread
        // (payload + Zod validation + index maps + compact array) and stalled the
        // app behind the loading overlay when switching to a very large library.
        // Those scopes fill identity and geometry from the bounded 100-row summary
        // pages instead; slots stay keyed by index, so they still never remount.
        if (virtualized) noteVirtualVisibleRange(
          firstPage.offset,
          firstPage.offset + Math.max(0, firstPage.items.length - 1),
        );
        if (virtualized && !shouldFetchCompleteBrowseIndex(totalRef.current)) return;
        void fetchBrowseLayout({ api, definition }).then((layout) => {
          if (generation !== generationRef.current) return;
          layoutHydrationCompleteRef.current = true;
          setLayoutHydrationVersion((version) => version + 1);
          // A superseded/failed layout response must never erase the geometry
          // that currently owns the scrollbar. An actually empty scope is valid
          // only when the first page also reported total=0.
          if (!layout || (layout.length === 0 && totalRef.current > 0)) return;
          if (virtualized) {
            seedVirtualBrowseIndex({ total: totalRef.current, entries: layout });
            layoutRef.current = getLoadedBrowseLayout();
            return;
          }
          layoutRef.current = layout;
          setBrowseLayout(layout);
          applyTarget(definition)((current) =>
            mergeLoadedBrowsePage({ current, items: [], layout }),
          );
        });
      }
    },
    [
      api,
      applyTarget,
      refreshHasMore,
      setSearchOffset,
      setSearchSnippets,
      setSearchTotal,
      beginVirtualBrowseSession,
      seedVirtualBrowseIndex,
      noteVirtualVisibleRange,
      getLoadedBrowseLayout,
      setBrowseLayout,
      setVirtualBrowseLayout,
    ],
  );

  const fetchPageAt = useCallback(
    async (offset: number, generation: number, requestedLimit?: number) => {
      const definition = definitionRef.current;
      if (!definition || !api) return;
      const pageSize = browsePageSize(definition);
      const limit = requestedLimit ?? pageSize;
      const coveredOffsets: number[] = [];
      for (
        let covered = offset;
        covered < Math.min(totalRef.current, offset + limit);
        covered += pageSize
      ) {
        coveredOffsets.push(covered);
      }
      if (coveredOffsets.every((covered) => filledOffsetsRef.current.has(covered))) return;
      if (coveredOffsets.some((covered) => inFlightOffsetsRef.current.has(covered))) return;
      for (const covered of coveredOffsets) inFlightOffsetsRef.current.add(covered);
      if (browseDiagnosticsEnabled) {
        // Serpent-9e1d8d: issue-time marker. The existing -result/-page events
        // only fire on resolution/apply, so jump-latency attribution could not
        // separate renderer decision delay from worker query cost.
        window.dispatchEvent(new CustomEvent("serpent:e2e-browse-request", {
          detail: {
            requestOffset: offset,
            requestLimit: limit,
            requestGeneration: generation,
          },
        }));
      }
      setLoadingMore(true);
      try {
        const fetchLivePage = () =>
          definition.kind === "smart-collection"
            ? api.executeSmartCollection({
                libraryId: definition.libraryId,
                collectionId: definition.collectionId,
                limit,
                offset,
              })
            : api.searchAssets({
                libraryId: definition.libraryId,
                query: definition.query,
                filters: definition.filters ?? undefined,
                scope: definition.scope ?? undefined,
                sort: definition.sort ?? undefined,
                showIgnored: definition.showIgnored,
                limit,
                offset,
              });
        let result = await fetchRankedBrowsePage({ api, definition, offset, limit })
          ?? (
            browseWindowQueryMode({ sessionId: definition.sessionId }) === "session"
              && definition.sessionId
              ? await api.fetchBrowseSessionPage({
                  libraryId: definition.libraryId,
                  sessionId: definition.sessionId,
                  limit,
                  offset,
                })
              : await fetchLivePage()
          );
        if (isBrowseSessionPageUnusable(result)) {
          // Background catalog writes (sequence frames, ignore paths, AI rows)
          // bump browse_change_sequence and mark the snapshot stale. Stopping
          // here froze All Assets / large folders on the first window of 100.
          if (definitionRef.current) {
            definitionRef.current = { ...definitionRef.current, sessionId: undefined };
          }
          result = await fetchLivePage();
        }
        if (browseDiagnosticsEnabled) {
          window.dispatchEvent(new CustomEvent("serpent:e2e-browse-result", {
            detail: {
              requestOffset: offset,
              requestLimit: limit,
              ok: result.ok,
              errorCode: result.ok ? null : result.error.code,
              currentGeneration: generationRef.current,
              requestGeneration: generation,
            },
          }));
        }
        if (generation !== generationRef.current) return;
        if (!result.ok) {
          if (isIgnorableBrowseWindowFailure(result.error.code)) return;
          setHasMorePages(false);
          onLoadMoreFailed?.();
          return;
        }
        if ("stale" in result.value) {
          return;
        }
        const page = result.value as {
          items: AssetSummary[];
          total: number;
          offset: number;
          snippets?: Array<{ assetId: string; text: string }>;
        };
        if (browseDiagnosticsEnabled) {
          window.dispatchEvent(new CustomEvent("serpent:e2e-browse-page", {
            detail: {
              requestOffset: offset,
              requestLimit: limit,
              resultOffset: page.offset,
              itemCount: page.items.length,
              firstAssetId: page.items[0]?.assetId ?? null,
              lastAssetId: page.items.at(-1)?.assetId ?? null,
            },
          }));
        }
        const hasRankedSnapshot = definition.kind === "search"
          && definition.rankedAssetIds !== undefined;
        if (!hasRankedSnapshot && isDiscardedBrowseWindowPage(page, offset, totalRef.current)) return;
        const liveItems = excludeLocallyDeletedAssets(
          page.items,
          deletedIdsRef.current,
        );
        const evictedSummaryPages = applyVirtualSummaryPage({ offset, items: liveItems });
        for (const evictedOffset of evictedSummaryPages) {
          filledOffsetsRef.current.delete(evictedOffset);
        }
        const rankedOrder = definition.kind === "search" && definition.rankedAssetIds
          ? new Map(definition.rankedAssetIds.map((assetId, index) => [assetId, index] as const))
          : null;
        if (rankedOrder && definition.kind === "search" && definition.rankedAssetIds) {
          layoutRef.current = mergeRankedBrowseLayoutPage({
            current: layoutRef.current,
            items: liveItems,
            rankedAssetIds: definition.rankedAssetIds,
          });
          setBrowseLayout(layoutRef.current);
        } else {
          layoutRef.current = getLoadedBrowseLayout();
        }
        if (offset === 0 && page.total > 0) {
          totalRef.current = page.total;
        } else if (page.total > totalRef.current) {
          totalRef.current = page.total;
        }
        for (const filledOffset of browsePageFilledOffsets({
          definition,
          offset,
          limit,
          itemCount: page.items.length,
          pageSize,
        })) filledOffsetsRef.current.add(filledOffset);
        setSearchTotal(totalRef.current);
        setSearchOffset(offset + page.items.length);
        refreshHasMore(totalRef.current, filledOffsetsRef.current, pageSize);
        const snippets = page.snippets ?? [];
        if (snippets.length > 0) {
          setSearchSnippets((current) => {
            const next = new Map(current);
            for (const snippet of snippets) {
              next.set(snippet.assetId, snippet.text);
            }
            return next;
          });
        }
        const loadedSummaryIds = getLoadedSummaryAssetIds();
        applyTarget(definition)((current) => {
          const merged = mergeLoadedBrowsePage({
            current: loadedSummaryIds === null
              ? current
              : current.filter((asset) => loadedSummaryIds.has(asset.assetId)),
            items: liveItems,
            layout: layoutRef.current,
          });
          return rankedOrder
            ? merged.sort((left, right) =>
                (rankedOrder.get(left.assetId) ?? Number.MAX_SAFE_INTEGER)
                - (rankedOrder.get(right.assetId) ?? Number.MAX_SAFE_INTEGER))
            : merged;
        });
      } finally {
        for (const covered of coveredOffsets) {
          inFlightOffsetsRef.current.delete(covered);
        }
        if (inFlightOffsetsRef.current.size === 0) setLoadingMore(false);
      }
    },
    [
      api,
      applyTarget,
      onLoadMoreFailed,
      refreshHasMore,
      setSearchOffset,
      setSearchSnippets,
      setSearchTotal,
      applyVirtualSummaryPage,
      getLoadedBrowseLayout,
      getLoadedSummaryAssetIds,
      setBrowseLayout,
    ],
  );

  const ensureVisibleRange = useCallback(
    async (startIndex: number, endIndex: number) => {
      const definition = definitionRef.current;
      if (!definition || !api) return;
      const generation = generationRef.current;
      const pageSize = browsePageSize(definition);
      // Geometry is already committed for the whole scope, so a viewport change
      // only needs to keep the visible summary pages hot in the LRU.
      noteVirtualVisibleRange(
        Math.max(0, Math.min(startIndex, endIndex)),
        Math.max(startIndex, endIndex),
      );
      const firstOffset = browsePageOffset(
        Math.max(0, Math.min(startIndex, endIndex)),
        pageSize,
      );
      const lastOffset = browsePageOffset(
        Math.min(totalRef.current - 1, Math.max(startIndex, endIndex)),
        pageSize,
      );
      const offsets: number[] = [];
      for (let offset = firstOffset; offset <= lastOffset; offset += pageSize) {
        if (
          !filledOffsetsRef.current.has(offset)
          && !inFlightOffsetsRef.current.has(offset)
        ) offsets.push(offset);
      }
      if (offsets.length === 0) {
        refreshUnrankedLayoutFromSession();
        return;
      }
      // Do not let an older in-flight page block a new destination. Split the
      // missing pages around in-flight gaps, then request the contiguous run
      // nearest the viewport center. This keeps the latest search lane
      // serialized while still allowing a jump from page A to page B to make
      // progress when A is already being fetched.
      const runs = contiguousBrowsePageRuns(offsets, pageSize);
      const center = (startIndex + endIndex) / 2;
      runs.sort((left, right) => {
        const leftCenter = ((left[0] ?? center) + (left.at(-1) ?? center)) / 2;
        const rightCenter = ((right[0] ?? center) + (right.at(-1) ?? center)) / 2;
        return Math.abs(leftCenter - center) - Math.abs(rightCenter - center);
      });
      const selectedRun = runs[0]!;
      const requestOffset = selectedRun[0]!;
      const requestLimit = Math.min(
        definition.kind === "search" && definition.rankedAssetIds ? pageSize : 500,
        selectedRun.at(-1)! - requestOffset + pageSize,
      );
      await fetchPageAt(requestOffset, generation, requestLimit);
      refreshUnrankedLayoutFromSession();
    },
    [api, noteVirtualVisibleRange, fetchPageAt, refreshUnrankedLayoutFromSession],
  );

  const ensureVisibleIndices = useCallback(
    async (indices: readonly number[]) => {
      const definition = definitionRef.current;
      if (!definition || !api || indices.length === 0) return;
      const generation = generationRef.current;
      const pageSize = browsePageSize(definition);
      const total = totalRef.current;
      const ranks = [
        ...new Set(
          indices
            .map((index) => Math.trunc(index))
            .filter(
              (index) => Number.isSafeInteger(index) && index >= 0 && index < total,
            ),
        ),
      ];
      if (ranks.length === 0) return;
      for (const rank of ranks) noteVirtualVisibleRange(rank, rank);
      const offsets = browsePageOffsetsForIndices({
        indices: ranks,
        total,
        pageSize,
      }).filter(
        (offset) =>
          !filledOffsetsRef.current.has(offset)
          && !inFlightOffsetsRef.current.has(offset),
      );
      if (offsets.length === 0) {
        refreshUnrankedLayoutFromSession();
        return;
      }
      const hits = new Map<number, number>();
      for (const rank of ranks) {
        const offset = browsePageOffset(rank, pageSize);
        hits.set(offset, (hits.get(offset) ?? 0) + 1);
      }
      offsets.sort(
        (left, right) => (hits.get(right) ?? 0) - (hits.get(left) ?? 0),
      );
      const selected = offsets.slice(0, SHUFFLE_VISIBLE_PAGE_FETCH_CAP);
      const runs = contiguousBrowsePageRuns(
        [...selected].sort((left, right) => left - right),
        pageSize,
      );
      for (const run of runs) {
        if (generation !== generationRef.current) return;
        const requestOffset = run[0]!;
        const requestLimit = Math.min(
          definition.kind === "search" && definition.rankedAssetIds ? pageSize : 500,
          run.at(-1)! - requestOffset + pageSize,
        );
        await fetchPageAt(requestOffset, generation, requestLimit);
      }
      refreshUnrankedLayoutFromSession();
    },
    [api, noteVirtualVisibleRange, fetchPageAt, refreshUnrankedLayoutFromSession],
  );

  const appendNextPage = useCallback(async () => {
    const total = totalRef.current;
    const definition = definitionRef.current;
    if (total <= 0) return;
    // Full geometry (virtual placeholders or a complete compact index) can
    // jump to the tail. An incomplete first-page layout must append the next
    // window in order or cards 101+ never appear (Serpent-9cfc8c).
    if (
      isVirtualBrowseSession()
      || compactBrowseLayoutIsComplete(layoutRef.current.length, total)
    ) {
      const last = Math.max(0, total - 1);
      await ensureVisibleRange(last, last);
      return;
    }
    const nextOffset = nextUnfilledBrowsePageOffset(
      filledOffsetsRef.current,
      total,
      browsePageSize(definition),
    );
    if (nextOffset === null) return;
    await fetchPageAt(nextOffset, generationRef.current);
  }, [ensureVisibleRange, fetchPageAt, isVirtualBrowseSession]);

  const fetchScopeAssetIds = useCallback(
    (): Promise<string[] | null> =>
      fetchBrowseScopeAssetIdsGuarded({
        api,
        definition: definitionRef.current,
        currentGeneration: () => generationRef.current,
      }),
    [api],
  );

  const searchFilenamePrefix = useCallback(async (prefix: string): Promise<string[] | null> => {
    const definition = definitionRef.current;
    if (!api || !definition || prefix.length === 0) return null;
    if (definition.sessionId) {
      const result = await api.fetchBrowseSessionAssetIds({
        libraryId: definition.libraryId,
        sessionId: definition.sessionId,
        filenamePrefix: prefix,
      });
      return result.ok && Array.isArray(result.value) ? result.value : null;
    }
    const result = definition.kind === "smart-collection"
      ? await api.executeSmartCollection({
          libraryId: definition.libraryId,
          collectionId: definition.collectionId,
          idsOnly: true,
          filenamePrefix: prefix,
        })
      : await api.searchAssets({
          libraryId: definition.libraryId,
          query: definition.query,
          filters: definition.filters ?? undefined,
          scope: definition.scope ?? undefined,
          sort: definition.sort ?? undefined,
          showIgnored: definition.showIgnored,
          idsOnly: true,
          filenamePrefix: prefix,
        });
    if (!result.ok) return null;
    const assetIds = result.value.assetIds ?? [];
    if (definition.kind === "search" && definition.rankedAssetIds) {
      const matches = new Set(assetIds);
      return definition.rankedAssetIds.filter((assetId) => matches.has(assetId));
    }
    return assetIds;
  }, [api]);

  const removeLocally = useCallback(
    (assetIds: string[], removedCount: number): (() => void) => {
      const currentDefinition = definitionRef.current;
      const isRankedSnapshot = currentDefinition?.kind === "search"
        && currentDefinition.rankedAssetIds !== undefined;
      if (isRankedSnapshot) generationRef.current += 1;
      const generation = generationRef.current;
      const previous = {
        definition: currentDefinition,
        deletedIds: new Set(deletedIdsRef.current),
        filledOffsets: new Set(filledOffsetsRef.current),
        layout: layoutRef.current,
        total: totalRef.current,
        virtual: snapshotVirtualBrowseLocalState(),
      } satisfies {
        definition: BrowsePageDefinition | null;
        deletedIds: Set<string>;
        filledOffsets: Set<number>;
        layout: BrowseLayoutEntry[];
        total: number;
        virtual: VirtualBrowseSessionLocalSnapshot;
      };
      for (const assetId of assetIds) {
        deletedIdsRef.current.add(assetId);
      }
      const removed = new Set(assetIds);
      if (isRankedSnapshot && currentDefinition?.kind === "search") {
        const rankedAssetIds = currentDefinition.rankedAssetIds!.filter((assetId) => !removed.has(assetId));
        definitionRef.current = { ...currentDefinition, rankedAssetIds };
        totalRef.current = rankedAssetIds.length;
        filledOffsetsRef.current = new Set();
      } else {
        totalRef.current = Math.max(0, totalRef.current - removedCount);
      }
      layoutRef.current = layoutRef.current.filter(
        (entry) => !removed.has(entry.assetId),
      );
      removeVirtualLayoutEntries(assetIds, removedCount);
      if (previous.virtual.virtualLayout) {
        layoutRef.current = getLoadedBrowseLayout();
      }
      setBrowseLayout(layoutRef.current);
      refreshHasMore(totalRef.current, filledOffsetsRef.current, browsePageSize(definitionRef.current));
      return () => {
        if (generation !== generationRef.current) return;
        definitionRef.current = previous.definition;
        deletedIdsRef.current = previous.deletedIds;
        filledOffsetsRef.current = previous.filledOffsets;
        totalRef.current = previous.total;
        layoutRef.current = previous.layout;
        restoreVirtualBrowseLocalState(previous.virtual);
        setBrowseLayout(previous.layout);
        setSearchTotal(previous.total);
        refreshHasMore(previous.total, previous.filledOffsets, browsePageSize(previous.definition));
      };
    },
    [
      getLoadedBrowseLayout,
      refreshHasMore,
      removeVirtualLayoutEntries,
      restoreVirtualBrowseLocalState,
      setBrowseLayout,
      setSearchTotal,
      snapshotVirtualBrowseLocalState,
    ],
  );

  const applyGeometryPatches = useCallback((
    patches: ReadonlyMap<string, { width: number; height: number }>,
  ) => {
    if (patches.size === 0) return;
    if (isVirtualBrowseSession()) {
      applyVirtualGeometryPatches(patches);
      layoutRef.current = getLoadedBrowseLayout();
      return;
    }
    let changed = false;
    const next = layoutRef.current.map((entry) => {
      const patch = patches.get(entry.assetId);
      if (!patch) return entry;
      if (entry.width === patch.width && entry.height === patch.height) return entry;
      changed = true;
      return { ...entry, width: patch.width, height: patch.height };
    });
    if (!changed) return;
    layoutRef.current = next;
    setBrowseLayout(next);
  }, [
    applyVirtualGeometryPatches,
    getLoadedBrowseLayout,
    isVirtualBrowseSession,
    setBrowseLayout,
  ]);

  const applyPreviewPatches = useCallback((
    patches: ReadonlyMap<string, {
      previewKind: 'source' | null;
      previewRevisionId: string | null;
    }>,
  ) => {
    if (patches.size === 0) return;
    if (isVirtualBrowseSession()) {
      applyVirtualPreviewPatches(patches);
      layoutRef.current = getLoadedBrowseLayout();
      return;
    }
    let changed = false;
    const next = layoutRef.current.map((entry) => {
      const patch = patches.get(entry.assetId);
      if (!patch) return entry;
      if (
        entry.previewKind === patch.previewKind
        && entry.previewRevisionId === patch.previewRevisionId
      ) return entry;
      changed = true;
      return {
        ...entry,
        previewKind: patch.previewKind,
        previewRevisionId: patch.previewRevisionId,
      };
    });
    if (!changed) return;
    layoutRef.current = next;
    setBrowseLayout(next);
  }, [
    applyVirtualPreviewPatches,
    getLoadedBrowseLayout,
    isVirtualBrowseSession,
    setBrowseLayout,
  ]);

  const reset = useCallback(() => {
    const previous = definitionRef.current;
    if (api && previous?.kind === "search" && previous.sessionId) {
      void api.closeBrowseSession({
        libraryId: previous.libraryId,
        sessionId: previous.sessionId,
      });
    }
    definitionRef.current = null;
    generationRef.current += 1;
    resetVirtualBrowseSession();
    totalRef.current = 0;
    layoutRef.current = [];
    layoutHydrationCompleteRef.current = false;
    setLayoutHydrationVersion((version) => version + 1);
    setBrowseLayout([]);
    filledOffsetsRef.current = new Set();
    inFlightOffsetsRef.current = new Set();
    setLoadingMore(false);
    setHasMorePages(false);
  }, [api, resetVirtualBrowseSession, setBrowseLayout]);

  const sentinelRef = useCallback((node: HTMLDivElement | null) => {
    setSentinelNode(node);
  }, []);

  useEffect(() => {
    if (!sentinelNode) return;
    const root = browseLoadMoreObserverRoot(sentinelNode);
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (
            entry.isIntersecting
            && isBrowseRootNearTail(root)
            && shouldRunBrowseSentinel({
              layoutHydrationComplete: layoutHydrationCompleteRef.current,
              total: totalRef.current,
            })
            // A visible-range request is the interactive path. Let it finish
            // before the low-priority tail fallback can start another Worker
            // query for the same scope.
            && inFlightOffsetsRef.current.size === 0
          ) void appendNextPage();
        }
      },
      { root, rootMargin: "800px 0px" },
    );
    observer.observe(sentinelNode);
    return () => observer.disconnect();
  }, [appendNextPage, layoutHydrationVersion, sentinelNode]);

  return {
    beginPage,
    ensureVisibleRange,
    ensureVisibleIndices,
    appendNextPage,
    fetchScopeAssetIds,
    searchFilenamePrefix,
    removeLocally,
    applyGeometryPatches,
    applyPreviewPatches,
    reset,
    hasMorePages,
    loadingMore,
    sentinelRef,
  };
}
