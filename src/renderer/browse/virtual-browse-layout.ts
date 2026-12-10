import type {
  AssetSummary,
  BrowseLayoutEntry,
} from "../../shared/asset-types";

const GEOMETRY_PLACEHOLDER_PREFIX = "__geometry__:";

/** A bounded sparse index; unloaded positions are represented only by their integer index. */
export type VirtualBrowseLayout = {
  total: number;
  /**
   * Changes only when a slot's geometry identity changes. Summary/artifact
   * patches deliberately leave this untouched so the canvas does not redo
   * anchor compensation for every thumbnail-ready event.
   */
  geometryRevision: number;
  /** Stable geometry-only view; summary/artifact patches reuse this Map. */
  geometryEntries: ReadonlyMap<number, BrowseLayoutEntry>;
  /** Stable sparse index-to-asset identity view; artifact/summary patches reuse it. */
  assetIdsByIndex: ReadonlyMap<number, string>;
  entries: ReadonlyMap<number, BrowseLayoutEntry>;
  indexByAssetId: ReadonlyMap<string, number>;
  /**
   * Optional lazy placeholder-id resolver for client shuffle (`permuteVirtualBrowseLayout`).
   * Keeps `assetIdsByIndex` strictly sparse (containing only real loaded asset IDs)
   * while O(1) viewport queries resolve unloaded slots to their source-rank placeholder.
   */
  placeholderIdAt?: (index: number) => string;
};

export function geometryPlaceholderId(index: number): string {
  return `${GEOMETRY_PLACEHOLDER_PREFIX}${index}`;
}

export function isGeometryPlaceholder(
  entry: Pick<BrowseLayoutEntry, "assetId">,
): boolean {
  return entry.assetId.startsWith(GEOMETRY_PLACEHOLDER_PREFIX);
}

export function geometryPlaceholderIndex(assetId: string): number | undefined {
  if (!assetId.startsWith(GEOMETRY_PLACEHOLDER_PREFIX)) return undefined;
  const index = Number(assetId.slice(GEOMETRY_PLACEHOLDER_PREFIX.length));
  return Number.isSafeInteger(index) && index >= 0 ? index : undefined;
}

/** Slot id for the published canvas index: real asset, or a stable placeholder. */
export function virtualLayoutPublishedId(
  layout: Pick<VirtualBrowseLayout, "assetIdsByIndex"> & {
    readonly placeholderIdAt?: (index: number) => string;
  },
  index: number,
): string {
  return (
    layout.assetIdsByIndex.get(index)
    ?? (layout.placeholderIdAt
      ? layout.placeholderIdAt(index)
      : geometryPlaceholderId(index))
  );
}

type CachedShufflePermutation = {
  isIdentity: boolean;
  sourceToDisplay: Int32Array;
  placeholderIdAt: (display: number) => string;
  geometryCache: WeakMap<
    ReadonlyMap<number, BrowseLayoutEntry>,
    ReadonlyMap<number, BrowseLayoutEntry>
  >;
  assetIdMapCache: WeakMap<
    ReadonlyMap<number, string>,
    ReadonlyMap<number, string>
  >;
};

const shufflePermutationCache = new WeakMap<
  readonly number[],
  CachedShufflePermutation
>();

function resolveShufflePermutation(
  displayToSource: readonly number[],
): CachedShufflePermutation {
  const cached = shufflePermutationCache.get(displayToSource);
  if (cached) return cached;

  let isIdentity = true;
  for (let display = 0; display < displayToSource.length; display += 1) {
    if (displayToSource[display] !== display) {
      isIdentity = false;
      break;
    }
  }

  const sourceToDisplay = new Int32Array(isIdentity ? 0 : displayToSource.length);
  if (!isIdentity) {
    sourceToDisplay.fill(-1);
    for (let display = 0; display < displayToSource.length; display += 1) {
      const source = displayToSource[display];
      if (
        source !== undefined
        && source >= 0
        && source < sourceToDisplay.length
      ) {
        sourceToDisplay[source] = display;
      }
    }
  }

  const placeholderIdAt = (display: number): string => {
    const source =
      Number.isInteger(display) && display >= 0 && display < displayToSource.length
        ? displayToSource[display]!
        : display;
    return geometryPlaceholderId(source);
  };

  const resolved: CachedShufflePermutation = {
    isIdentity,
    sourceToDisplay,
    placeholderIdAt,
    geometryCache: new WeakMap(),
    assetIdMapCache: new WeakMap(),
  };
  shufflePermutationCache.set(displayToSource, resolved);
  return resolved;
}

/**
 * Reorder virtual slots for client shuffle without changing Worker rank.
 * Unloaded slots keep the source rank in their placeholder id via `placeholderIdAt`
 * while `assetIdsByIndex` stays strictly sparse (`O(loaded)` instead of `O(total)`),
 * so downstream `ReadonlyMap` consumers never iterate 100k synthetic placeholders.
 */
export function permuteVirtualBrowseLayout(
  layout: VirtualBrowseLayout,
  displayToSource: readonly number[],
): VirtualBrowseLayout {
  if (displayToSource.length !== layout.total) return layout;
  const permutation = resolveShufflePermutation(displayToSource);
  if (permutation.isIdentity) return layout;

  const { sourceToDisplay, placeholderIdAt } = permutation;

  let geometryEntries = permutation.geometryCache.get(layout.geometryEntries);
  if (!geometryEntries) {
    const mappedGeometry = new Map<number, BrowseLayoutEntry>();
    for (const [source, entry] of layout.geometryEntries) {
      if (source < 0 || source >= sourceToDisplay.length) continue;
      const display = sourceToDisplay[source]!;
      if (display < 0) continue;
      mappedGeometry.set(display, entry);
    }
    geometryEntries = mappedGeometry;
    permutation.geometryCache.set(layout.geometryEntries, geometryEntries);
  }

  const entries = new Map<number, BrowseLayoutEntry>();
  const indexByAssetId = new Map<string, number>();
  for (const [source, entry] of layout.entries) {
    if (source < 0 || source >= sourceToDisplay.length) continue;
    const display = sourceToDisplay[source]!;
    if (display < 0) continue;
    entries.set(display, entry);
    indexByAssetId.set(entry.assetId, display);
  }

  let assetIdsByIndex = permutation.assetIdMapCache.get(layout.assetIdsByIndex);
  if (!assetIdsByIndex) {
    const mappedAssetIds = new Map<number, string>();
    for (const [source, assetId] of layout.assetIdsByIndex) {
      if (source < 0 || source >= sourceToDisplay.length) continue;
      const display = sourceToDisplay[source]!;
      if (display < 0) continue;
      mappedAssetIds.set(display, assetId);
    }
    assetIdsByIndex = mappedAssetIds;
    permutation.assetIdMapCache.set(layout.assetIdsByIndex, assetIdsByIndex);
  }

  return {
    total: layout.total,
    geometryRevision: layout.geometryRevision,
    geometryEntries,
    assetIdsByIndex,
    entries,
    indexByAssetId,
    placeholderIdAt,
  };
}

function layoutEntryFromAsset(asset: AssetSummary): BrowseLayoutEntry {
  return {
    assetId: asset.assetId,
    width: asset.width,
    height: asset.height,
    previewArtifactId: asset.thumbnailArtifactId,
    ...(asset.previewKind !== undefined
      ? { previewKind: asset.previewKind }
      : {}),
    ...(asset.previewRevisionId !== undefined
      ? { previewRevisionId: asset.previewRevisionId }
      : {}),
    displayName: asset.displayName,
    relativeFilePath: asset.relativeFilePath,
    byteSize: asset.byteSize,
    modifiedAt: asset.modifiedAt,
    rating: asset.rating,
    // Without this the summary page *overwrites* the index's mediaType with
    // nothing, `virtualSlotAsset` falls back to `other`, and every image grows
    // an extension badge the moment its summary lands (CANVAS-038).
    mediaType: asset.mediaType,
  };
}

function safeIndex(index: number): number {
  return Number.isSafeInteger(index) && index >= 0 ? index : -1;
}

function safeTotal(total: number): number {
  return Number.isSafeInteger(total) && total >= 0 ? total : 0;
}

function mergeLayoutEntries(
  current: VirtualBrowseLayout,
  updates: readonly { index: number; entry: BrowseLayoutEntry }[],
): VirtualBrowseLayout {
  if (updates.length === 0 || current.total <= 0) return current;
  let mutableEntries: Map<number, BrowseLayoutEntry> | undefined;
  let mutableIndexByAssetId: Map<string, number> | undefined;
  let mutableAssetIdsByIndex: Map<number, string> | undefined;
  let mutableGeometryEntries: Map<number, BrowseLayoutEntry> | undefined;
  let geometryRevisionDelta = 0;

  for (let i = 0; i < updates.length; i += 1) {
    const { index, entry } = updates[i]!;
    if (index < 0 || index >= current.total) continue;
    const entries = mutableEntries ?? (mutableEntries = new Map(current.entries));
    const previous = entries.get(index);
    const identityChanged = previous?.assetId !== entry.assetId;
    const activeIndexByAssetId = mutableIndexByAssetId ?? current.indexByAssetId;

    if (previous && identityChanged && activeIndexByAssetId.get(previous.assetId) === index) {
      (mutableIndexByAssetId ??= new Map(current.indexByAssetId)).delete(previous.assetId);
    }
    const previousIndex = (mutableIndexByAssetId ?? current.indexByAssetId).get(entry.assetId);
    if (previousIndex !== undefined && previousIndex !== index) {
      entries.delete(previousIndex);
      (mutableIndexByAssetId ??= new Map(current.indexByAssetId)).delete(entry.assetId);
      (mutableAssetIdsByIndex ??= new Map(current.assetIdsByIndex)).delete(previousIndex);
      if ((mutableGeometryEntries ??= new Map(current.geometryEntries)).delete(previousIndex)) {
        geometryRevisionDelta += 1;
      }
    }
    entries.set(index, entry);
    if (identityChanged || previousIndex !== index) {
      (mutableIndexByAssetId ??= new Map(current.indexByAssetId)).set(entry.assetId, index);
    }
    if (identityChanged) {
      const nextAssetIdsByIndex = mutableAssetIdsByIndex
        ?? (mutableAssetIdsByIndex = new Map(current.assetIdsByIndex));
      if (previous !== undefined) {
        nextAssetIdsByIndex.delete(index);
      }
      nextAssetIdsByIndex.set(index, entry.assetId);
    }
    // mediaType decides whether a card renders a resolution line, so it is part
    // of the geometry identity: a media-type-only correction must reflow the
    // caption band instead of leaving the slot one line short (Serpent-b1b0f2).
    const geometryChanged = identityChanged
      || previous?.width !== entry.width
      || previous?.height !== entry.height
      || previous?.mediaType !== entry.mediaType;
    if (geometryChanged) {
      (mutableGeometryEntries ??= new Map(current.geometryEntries)).set(index, {
        assetId: entry.assetId,
        width: entry.width,
        height: entry.height,
        ...(entry.mediaType === undefined ? {} : { mediaType: entry.mediaType }),
      });
      geometryRevisionDelta += 1;
    }
  }

  if (!mutableEntries) return current;

  return {
    ...current,
    geometryRevision: current.geometryRevision + geometryRevisionDelta,
    geometryEntries: mutableGeometryEntries ?? current.geometryEntries,
    assetIdsByIndex: mutableAssetIdsByIndex ?? current.assetIdsByIndex,
    entries: mutableEntries,
    indexByAssetId: mutableIndexByAssetId ?? current.indexByAssetId,
  };
}

/** Live dimension patches (video ffprobe, image header) must bump geometry. */
export function patchVirtualLayoutGeometry(
  current: VirtualBrowseLayout,
  patches: ReadonlyMap<string, { width: number; height: number }>,
): VirtualBrowseLayout {
  if (patches.size === 0) return current;
  const updates: Array<{ index: number; entry: BrowseLayoutEntry }> = [];
  for (const [assetId, size] of patches) {
    const index = current.indexByAssetId.get(assetId);
    if (index === undefined) continue;
    const previous = current.entries.get(index);
    if (!previous) continue;
    if (previous.width === size.width && previous.height === size.height) continue;
    updates.push({
      index,
      entry: { ...previous, width: size.width, height: size.height },
    });
  }
  return mergeLayoutEntries(current, updates);
}

/** Preview route changes do not affect slot geometry or scrollbar identity. */
export function patchVirtualLayoutPreviews(
  current: VirtualBrowseLayout,
  patches: ReadonlyMap<string, {
    previewKind: 'source' | null;
    previewRevisionId: string | null;
  }>,
): VirtualBrowseLayout {
  if (patches.size === 0) return current;
  let entries: Map<number, BrowseLayoutEntry> | undefined;
  for (const [assetId, preview] of patches) {
    const index = current.indexByAssetId.get(assetId);
    if (index === undefined) continue;
    const previous = (entries ?? current.entries).get(index);
    if (!previous) continue;
    if (
      previous.previewKind === preview.previewKind
      && previous.previewRevisionId === preview.previewRevisionId
    ) continue;
    (entries ??= new Map(current.entries)).set(index, {
      ...previous,
      previewKind: preview.previewKind,
      previewRevisionId: preview.previewRevisionId,
    });
  }
  return entries ? { ...current, entries } : current;
}

export function createVirtualBrowseLayout(input: {
  total: number;
  firstPage: { items: readonly AssetSummary[]; offset: number };
}): VirtualBrowseLayout {
  const current: VirtualBrowseLayout = {
    total: safeTotal(Math.trunc(input.total)),
    geometryRevision: 0,
    geometryEntries: new Map(),
    assetIdsByIndex: new Map(),
    entries: new Map(),
    indexByAssetId: new Map(),
  };
  return mergeVirtualSummaryPage(current, input.firstPage.offset, input.firstPage.items);
}

/**
 * Build the whole-scope virtual layout from ONE complete compact index.
 */
export function createVirtualBrowseLayoutFromIndex(input: {
  total: number;
  entries: readonly BrowseLayoutEntry[];
}): VirtualBrowseLayout {
  const total = Math.max(safeTotal(Math.trunc(input.total)), input.entries.length);
  const geometryEntries = new Map<number, BrowseLayoutEntry>();
  const assetIdsByIndex = new Map<number, string>();
  const entries = new Map<number, BrowseLayoutEntry>();
  const indexByAssetId = new Map<string, number>();
  let geometryRevision = 0;

  for (let index = 0; index < input.entries.length; index += 1) {
    if (index >= total) break;
    const entry = input.entries[index]!;
    const previousIndex = indexByAssetId.get(entry.assetId);
    if (previousIndex !== undefined && previousIndex !== index) {
      entries.delete(previousIndex);
      assetIdsByIndex.delete(previousIndex);
      geometryEntries.delete(previousIndex);
    }
    entries.set(index, entry);
    indexByAssetId.set(entry.assetId, index);
    assetIdsByIndex.set(index, entry.assetId);
    geometryEntries.set(index, {
      assetId: entry.assetId,
      width: entry.width,
      height: entry.height,
      ...(entry.mediaType === undefined ? {} : { mediaType: entry.mediaType }),
    });
    geometryRevision += 1;
  }

  return {
    total,
    geometryRevision,
    geometryEntries,
    assetIdsByIndex,
    entries,
    indexByAssetId,
  };
}

/**
 * True when a freshly reported first page is the same ordered scope that the
 * committed index already describes.
 */
export function virtualIndexMatchesFirstPage(
  layout: VirtualBrowseLayout | null,
  firstPage: { offset: number; items: readonly Pick<AssetSummary, "assetId">[] },
): boolean {
  if (!layout || layout.total <= 0) return false;
  const offset = Math.max(0, Math.trunc(firstPage.offset));
  if (firstPage.items.length === 0) return false;
  for (let index = 0; index < firstPage.items.length; index += 1) {
    const entry = layout.entries.get(offset + index);
    if (!entry || entry.assetId !== firstPage.items[index]!.assetId) return false;
  }
  return true;
}

/** Patch only summaries that have arrived; all other positions remain implicit. */
export function mergeVirtualSummaryPage(
  current: VirtualBrowseLayout,
  offset: number,
  items: readonly AssetSummary[],
): VirtualBrowseLayout {
  const start = safeIndex(Math.trunc(offset));
  if (start < 0 || items.length === 0) return current;
  const updates = new Array<{ index: number; entry: BrowseLayoutEntry }>(items.length);
  for (let i = 0; i < items.length; i += 1) {
    updates[i] = {
      index: start + i,
      entry: layoutEntryFromAsset(items[i]!),
    };
  }
  return mergeLayoutEntries(current, updates);
}

/** Return a transient slot for one position without allocating a full list. */
export function virtualLayoutEntryAt(
  layout: VirtualBrowseLayout,
  index: number,
): BrowseLayoutEntry {
  const stored = layout.entries.get(index);
  if (stored) return stored;
  const geo = layout.geometryEntries.get(index);
  return {
    assetId: virtualLayoutPublishedId(layout, index),
    width: geo?.width ?? null,
    height: geo?.height ?? null,
    ...(geo?.mediaType === undefined ? {} : { mediaType: geo.mediaType }),
  };
}

export function virtualLayoutEntryForAsset(
  layout: VirtualBrowseLayout,
  assetId: string,
): BrowseLayoutEntry | undefined {
  const index = layout.indexByAssetId.get(assetId);
  return index === undefined ? undefined : layout.entries.get(index);
}

/** Materialize only loaded entries, in snapshot order, for legacy pagination helpers. */
export function materializeVirtualLoadedEntries(
  layout: VirtualBrowseLayout,
): BrowseLayoutEntry[] {
  const size = layout.entries.size;
  if (size === 0) return [];
  let monotonic = true;
  let previousIndex = -1;
  for (const index of layout.entries.keys()) {
    if (index <= previousIndex) {
      monotonic = false;
      break;
    }
    previousIndex = index;
  }
  if (monotonic) {
    return Array.from(layout.entries.values());
  }
  const indices = Array.from(layout.entries.keys());
  indices.sort((left, right) => left - right);
  const result = new Array<BrowseLayoutEntry>(indices.length);
  for (let i = 0; i < indices.length; i += 1) {
    result[i] = layout.entries.get(indices[i]!)!;
  }
  return result;
}

/**
 * Drop the heavy summary fields for one page while retaining any geometry
 * already fetched for its slots. A later viewport request can fetch the page
 * again; the sparse index never has to retain every visited AssetSummary.
 */
export function evictVirtualSummaryPage(
  layout: VirtualBrowseLayout,
  startIndex: number,
  pageSize: number,
): VirtualBrowseLayout {
  const start = Math.max(0, Math.trunc(startIndex));
  const end = Math.min(
    layout.total,
    start + Math.max(1, Math.trunc(pageSize)),
  );
  if (start >= end || layout.entries.size === 0) return layout;

  let entries: Map<number, BrowseLayoutEntry> | undefined;
  let indexByAssetId: Map<string, number> | undefined;
  let assetIdsByIndex: Map<number, string> | undefined;

  for (let index = start; index < end; index += 1) {
    const entry = layout.entries.get(index);
    if (!entry || entry.displayName === undefined) continue;
    const geometry: BrowseLayoutEntry = {
      assetId: entry.assetId,
      width: entry.width,
      height: entry.height,
      ...(entry.previewArtifactId === undefined
        ? {}
        : { previewArtifactId: entry.previewArtifactId }),
      ...(entry.previewKind === undefined
        ? {}
        : { previewKind: entry.previewKind }),
      ...(entry.previewRevisionId === undefined
        ? {}
        : { previewRevisionId: entry.previewRevisionId }),
      // Eviction keeps the slot renderable from the index, so it must keep the
      // caption band inputs too: dropping mediaType would shrink the band and
      // shift every row below it (Serpent-b1b0f2).
      ...(entry.mediaType === undefined ? {} : { mediaType: entry.mediaType }),
    };
    const hasGeometry = geometry.width !== undefined
      || geometry.height !== undefined
      || geometry.previewArtifactId !== undefined;
    const mutableEntries = entries ?? (entries = new Map(layout.entries));
    if (hasGeometry) {
      mutableEntries.set(index, geometry);
    } else {
      mutableEntries.delete(index);
      (indexByAssetId ??= new Map(layout.indexByAssetId)).delete(entry.assetId);
      (assetIdsByIndex ??= new Map(layout.assetIdsByIndex)).delete(index);
    }
  }

  if (!entries) return layout;
  return {
    ...layout,
    entries,
    indexByAssetId: indexByAssetId ?? layout.indexByAssetId,
    assetIdsByIndex: assetIdsByIndex ?? layout.assetIdsByIndex,
  };
}

/** IDs whose full summary fields are currently resident in the sparse map. */
export function virtualSummaryAssetIds(
  layout: VirtualBrowseLayout,
): Set<string> {
  const ids = new Set<string>();
  for (const entry of layout.entries.values()) {
    if (entry.displayName !== undefined) {
      ids.add(entry.assetId);
    }
  }
  return ids;
}

/** Local optimistic deletion; the next reconciliation creates a fresh snapshot. */
export function removeVirtualLayoutEntries(
  layout: VirtualBrowseLayout,
  assetIds: readonly string[],
  removedCount: number,
): VirtualBrowseLayout {
  const removed = new Set(assetIds);
  let entries: Map<number, BrowseLayoutEntry> | undefined;
  let indexByAssetId: Map<string, number> | undefined;
  let assetIdsByIndex: Map<number, string> | undefined;
  let geometryEntries: Map<number, BrowseLayoutEntry> | undefined;
  let geometryRevision = layout.geometryRevision;
  for (const assetId of removed) {
    const index = (indexByAssetId ?? layout.indexByAssetId).get(assetId);
    if (index === undefined) continue;
    (indexByAssetId ??= new Map(layout.indexByAssetId)).delete(assetId);
    (entries ??= new Map(layout.entries)).delete(index);
    (assetIdsByIndex ??= new Map(layout.assetIdsByIndex)).delete(index);
    if ((geometryEntries ??= new Map(layout.geometryEntries)).delete(index)) {
      geometryRevision += 1;
    }
  }
  const nextTotal = Math.max(0, layout.total - Math.max(0, Math.trunc(removedCount)));
  if (!entries && nextTotal === layout.total) {
    return layout;
  }
  return {
    ...layout,
    total: nextTotal,
    geometryRevision,
    entries: entries ?? layout.entries,
    indexByAssetId: indexByAssetId ?? layout.indexByAssetId,
    assetIdsByIndex: assetIdsByIndex ?? layout.assetIdsByIndex,
    geometryEntries: geometryEntries ?? layout.geometryEntries,
  };
}
