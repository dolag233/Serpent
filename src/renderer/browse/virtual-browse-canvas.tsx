import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";

import type { AssetSummary, BrowseLayoutEntry } from "../../shared/asset-types";
import { notifyCanvasLayoutCommitted } from "../canvas-layout-commit-signal";
import { buildJustifiedRowGeometry, type JustifiedRowGeometry } from "./justified-row-geometry";
export { buildJustifiedGeometry } from "./justified-row-geometry";
import { useJustifiedGeometrySnapshot } from "./use-justified-geometry-snapshot";
import { virtualSlotAsset } from "../browse-window-slots";
import {
  ASSET_GRID_GAP_PX,
  aspectRatioForAsset,
  countFittingColumns,
} from "../asset-grid-layout";
import {
  type CaptionBandAsset,
  type CaptionBandSource,
} from "../asset-caption-band";
import {
  estimateMasonryCardBodyPx,
  masonryColumnWidthPx,
  publishCanvasAssetLayoutIndex,
  type CanvasAssetLayoutIndex,
} from "../canvas-asset-layout";
import {
  itemIntersectsVisibleRange,
  readCanvasLocalViewportSnapshot,
  useCanvasLocalViewport,
  type CanvasLocalViewportRange,
} from "../viewport-window";
import { canvasHasPreviewScrollHold, logBrowseScrollWrite } from "../browse-scroll-debug";
import { isCanvasReflowRestorationPending } from "../canvas-reflow-restore";
import {
  type VirtualBrowseLayout,
  virtualLayoutEntryAt,
  virtualLayoutPublishedId,
} from "./virtual-browse-layout";
import { registerVirtualScrollAnchorCapture } from "./virtual-scroll-anchor-signal";
import {
  captureVirtualScrollAnchor,
  virtualScrollAnchorDelta,
  type VirtualScrollAnchor,
  type VirtualScrollAnchorModel,
} from "./virtual-scroll-anchor-model";

type VirtualCanvasAssetLayoutIndex = CanvasAssetLayoutIndex & VirtualScrollAnchorModel;

function virtualMasonryCardSlotStyle(input: {
  previewHeightPx: number;
  bodyHeightPx: number;
  isLast: boolean;
}): CSSProperties {
  const preview = Math.max(1, input.previewHeightPx);
  const body = Math.max(1, input.bodyHeightPx);
  return {
    height: body,
    flexShrink: 0,
    marginBottom: input.isLast ? undefined : ASSET_GRID_GAP_PX,
    ["--masonry-preview-height" as string]: `${preview}px`,
  };
}

export function virtualJustifiedSlotStyle(input: {
  id: string;
  width: number;
  height: number;
  slotHeight: number;
  sourceAspect?: number;
}): CSSProperties {
  void input.id;
  const width = Math.max(1, Math.round(input.width));
  const height = Math.max(1, Math.round(input.height));
  const aspect = input.sourceAspect;
  // Integer row allocation can give square media a 193 × 194 frame. Fill
  // only that rounding discrepancy, preserving every source pixel; genuine
  // letterboxing (including clamped portrait frames) still uses contain.
  const roundingOnly = aspect !== undefined && aspect > 0 &&
    Math.abs(width - height * aspect) <= 1 &&
    Math.abs(height - width / aspect) <= 1;
  return {
    width,
    height: Math.max(1, Math.round(input.slotHeight)),
    ["--justified-preview-height" as string]: `${height}px`,
    ["--justified-thumbnail-fit" as string]: roundingOnly ? "fill" : "contain",
  };
}

/**
 * Lock the justified row's used height to the geometry body. Caption/font
 * overflow must not grow the row, or loadImmediately offsets drift above the
 * real viewport and the top visible cards lose their thumbnails
 * (Serpent-614293). Masonry already does this with an explicit slot height.
 * Do not clip overflow here: the selection ring is an outward 2px box-shadow
 * that must paint into the 14px row gap (REQ-SELECT-003 / Serpent-ebff32).
 *
 * `captionBandPx` publishes the row's own caption band so its cards reserve
 * exactly the tallest band the row needs (Serpent-b1b0f2).
 */
export function virtualJustifiedRowStyle(input: {
  bodyHeightPx: number;
  isLast: boolean;
  captionBandPx?: number;
}): CSSProperties {
  return {
    height: Math.max(1, Math.round(input.bodyHeightPx)),
    flexShrink: 0,
    overflow: "visible",
    marginBottom: input.isLast ? undefined : ASSET_GRID_GAP_PX,
    ...(input.captionBandPx === undefined
      ? {}
      : {
          ["--justified-caption-band" as string]: `${Math.max(0, input.captionBandPx)}px`,
        }),
  };
}

type VariableWindow = {
  start: number;
  end: number;
  spacerBefore: number;
  spacerAfter: number;
  totalHeight: number;
};

type IndexedRect = {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
};

export type BrowseCardRenderOptions = {
  /** High priority is reserved for cards intersecting the real viewport. */
  loadImmediately: boolean;
  /**
   * The parent slot owns this card's identity: it is keyed by session index and
   * survives the loaded summary replacing the index-synthesized card. The card
   * must therefore not key itself by assetId — that key change is what unmounted
   * the media subtree and re-requested the cover on every geometry revision
   * (CANVAS-038).
   */
  stableSlot?: boolean;
};

/**
 * Slot identity is the session index. Summary/geometry patches change the
 * card's props, never the node.
 */
export function virtualBrowseSlotKey(index: number): string {
  return `virtual-slot-${Math.max(0, Math.trunc(index))}`;
}

export function variableWindow(input: {
  heights: readonly number[];
  offsets: readonly number[];
  totalHeight: number;
  viewStart: number;
  viewEnd: number;
}): VariableWindow {
  const count = input.heights.length;
  if (count <= 0) {
    return { start: 0, end: 0, spacerBefore: 0, spacerAfter: 0, totalHeight: 0 };
  }
  const top = Number.isFinite(input.viewStart) ? Math.max(0, input.viewStart) : 0;
  const bottom = Number.isFinite(input.viewEnd)
    ? Math.max(top, input.viewEnd)
    : input.totalHeight;
  const firstVisible = (offset: number): number => {
    let low = 0;
    let high = count;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      const end = input.offsets[middle]! + input.heights[middle]!;
      if (end <= offset) low = middle + 1;
      else high = middle;
    }
    return low;
  };
  const firstAfter = (offset: number): number => {
    let low = 0;
    let high = count;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (input.offsets[middle]! < offset) low = middle + 1;
      else high = middle;
    }
    return low;
  };
  const start = Math.min(count - 1, firstVisible(top));
  const end = Math.min(count, Math.max(start + 1, firstAfter(bottom)));
  const cursor = end >= count ? input.totalHeight : input.offsets[end]!;
  return {
    start,
    end,
    spacerBefore: input.offsets[start] ?? 0,
    spacerAfter: Math.max(0, input.totalHeight - cursor),
    totalHeight: input.totalHeight,
  };
}

type GeometrySequence = {
  count: number;
  totalHeight: number;
  heightAt: (index: number) => number;
  offsetAt: (index: number) => number;
};

/** Same window contract as variableWindow, backed by bounded geometry blocks. */
function variableWindowForSequence(
  sequence: GeometrySequence,
  viewStart: number,
  viewEnd: number,
): VariableWindow {
  const count = sequence.count;
  if (count <= 0) {
    return { start: 0, end: 0, spacerBefore: 0, spacerAfter: 0, totalHeight: 0 };
  }
  const top = Number.isFinite(viewStart) ? Math.max(0, viewStart) : 0;
  const bottom = Number.isFinite(viewEnd)
    ? Math.max(top, viewEnd)
    : sequence.totalHeight;
  const firstVisible = (offset: number): number => {
    let low = 0;
    let high = count;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      const end = sequence.offsetAt(middle) + sequence.heightAt(middle);
      if (end <= offset) low = middle + 1;
      else high = middle;
    }
    return low;
  };
  const firstAfter = (offset: number): number => {
    let low = 0;
    let high = count;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (sequence.offsetAt(middle) < offset) low = middle + 1;
      else high = middle;
    }
    return low;
  };
  const start = Math.min(count - 1, firstVisible(top));
  const end = Math.min(count, Math.max(start + 1, firstAfter(bottom)));
  const cursor = end >= count ? sequence.totalHeight : sequence.offsetAt(end);
  return {
    start,
    end,
    spacerBefore: sequence.offsetAt(start),
    spacerAfter: Math.max(0, sequence.totalHeight - cursor),
    totalHeight: sequence.totalHeight,
  };
}

/** Render only when mounted slots or exact visible-card membership changes.
 * Coordinates still update in the hook's anchor snapshot on every scroll.
 */
export function virtualViewportRenderKey(
  sequences: readonly GeometrySequence[], viewport: CanvasLocalViewportRange,
): string {
  return sequences.map(sequence => {
    const mounted = variableWindowForSequence(sequence, viewport.start, viewport.end);
    const visible = variableWindowForSequence(sequence, viewport.visibleStart, viewport.visibleEnd);
    const active = (index: number) => sequence.count > 0 && itemIntersectsVisibleRange(
      sequence.offsetAt(index), sequence.heightAt(index), viewport.visibleStart, viewport.visibleEnd,
    );
    return `${mounted.start}:${mounted.end}:${visible.start}:${visible.end}:${active(visible.start)}:${active(visible.end - 1)}`;
  }).join('|');
}

function localBoxIntersects(
  item: { x: number; y: number; width: number; height: number },
  box: { left: number; top: number; right: number; bottom: number },
): boolean {
  return (
    item.x < box.right
    && item.x + item.width > box.left
    && item.y < box.bottom
    && item.y + item.height > box.top
  );
}

function assertFinitePositive(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

type MasonryColumnGeometry = {
  heights: number[];
  offsets: number[];
  totalHeight: number;
  count: number;
  heightAt: (row: number) => number;
  offsetAt: (row: number) => number;
};

const GEOMETRY_BLOCK_SIZE = 128;
const GEOMETRY_MATERIALIZATION_LIMIT = 20_000;

function denseMasonryColumnGeometry(
  heights: number[],
  offsets: number[],
  totalHeight: number,
): MasonryColumnGeometry {
  return {
    heights,
    offsets,
    totalHeight,
    count: heights.length,
    heightAt: (row) => heights[row] ?? 1,
    offsetAt: (row) => offsets[row] ?? totalHeight,
  };
}

export function buildMasonryGeometry(input: {
  total: number;
  columnCount: number;
  columnWidth: number;
  showCaption: boolean;
  captionBand: CaptionBandSource;
  entryAt: (index: number) => BrowseLayoutEntry;
}): MasonryColumnGeometry[] {
  const total = Math.max(0, Math.trunc(input.total));
  const columns = Math.max(1, Math.trunc(input.columnCount));
  const width = assertFinitePositive(input.columnWidth, 1);
  return Array.from({ length: columns }, (_, columnIndex) => {
    const itemCount = Math.max(0, Math.ceil((total - columnIndex) / columns));
    const heights: number[] = [];
    const offsets: number[] = [];
    let cursor = 0;
    for (let row = 0; row < itemCount; row += 1) {
      const index = row * columns + columnIndex;
      const height = assertFinitePositive(
        estimateMasonryCardBodyPx(
          input.entryAt(index),
          width,
          input.showCaption,
          input.captionBand,
        ),
        1,
      );
      offsets.push(cursor);
      heights.push(height);
      cursor += height;
      if (row < itemCount - 1) cursor += ASSET_GRID_GAP_PX;
    }
    return denseMasonryColumnGeometry(heights, offsets, cursor);
  });
}

/**
 * Build masonry geometry without materializing every placeholder row. The
 * session owns only a bounded sparse map of real dimensions; unknown rows use
 * the same square-ish estimate as the existing placeholder card. Block
 * checkpoints make scrollbar jumps logarithmic while each visible block is
 * resolved at most once per layout query.
 */
export function buildChunkedMasonryGeometry(input: {
  total: number;
  columnCount: number;
  columnWidth: number;
  showCaption: boolean;
  captionBand: CaptionBandSource;
  geometryEntries: ReadonlyMap<number, BrowseLayoutEntry>;
}): MasonryColumnGeometry[] {
  const total = Math.max(0, Math.trunc(input.total));
  const columns = Math.max(1, Math.trunc(input.columnCount));
  const width = assertFinitePositive(input.columnWidth, 1);
  const defaultHeight = assertFinitePositive(
    estimateMasonryCardBodyPx(
      { width: null, height: null },
      width,
      input.showCaption,
      input.captionBand,
    ),
    1,
  );
  const columnCounts = Array.from({ length: columns }, (_, columnIndex) =>
    Math.max(0, Math.ceil((total - columnIndex) / columns)),
  );
  const columnOverrides = Array.from(
    { length: columns },
    () => new Map<number, number>(),
  );
  const columnBlockDeltas = Array.from(
    { length: columns },
    () => new Map<number, number>(),
  );

  for (const [index, entry] of input.geometryEntries) {
    if (index < 0 || index >= total) continue;
    const columnIndex = index % columns;
    const row = Math.floor(index / columns);
    const count = columnCounts[columnIndex]!;
    if (row < 0 || row >= count) continue;
    const height = assertFinitePositive(
      estimateMasonryCardBodyPx(
        entry,
        width,
        input.showCaption,
        input.captionBand,
      ),
      defaultHeight,
    );
    const overrides = columnOverrides[columnIndex]!;
    const previous = overrides.get(row) ?? defaultHeight;
    overrides.set(row, height);
    const delta = height - previous;
    if (delta !== 0) {
      const block = Math.floor(row / GEOMETRY_BLOCK_SIZE);
      const blockDeltas = columnBlockDeltas[columnIndex]!;
      blockDeltas.set(block, (blockDeltas.get(block) ?? 0) + delta);
    }
  }

  const defaultStep = defaultHeight + ASSET_GRID_GAP_PX;

  return Array.from({ length: columns }, (_, columnIndex) => {
    const count = columnCounts[columnIndex]!;
    const overrides = columnOverrides[columnIndex]!;
    const blockDeltas = columnBlockDeltas[columnIndex]!;
    const blockCount = Math.ceil(count / GEOMETRY_BLOCK_SIZE);
    const blockOffsets = new Array<number>(blockCount);
    let totalHeight = 0;
    for (let block = 0; block < blockCount; block += 1) {
      const start = block * GEOMETRY_BLOCK_SIZE;
      const end = Math.min(count, start + GEOMETRY_BLOCK_SIZE);
      const rowsInBlock = end - start;
      const gapsInBlock = end < count ? rowsInBlock : Math.max(0, rowsInBlock - 1);
      const blockHeight =
        rowsInBlock * defaultHeight
        + gapsInBlock * ASSET_GRID_GAP_PX
        + (blockDeltas.get(block) ?? 0);
      blockOffsets[block] = totalHeight;
      totalHeight += blockHeight;
    }
    const heightAt = (row: number): number => (
      overrides.get(row) ?? defaultHeight
    );
    const offsetAt = (row: number): number => {
      if (row <= 0) return 0;
      if (row >= count) return totalHeight;
      const block = Math.floor(row / GEOMETRY_BLOCK_SIZE);
      let offset = blockOffsets[block] ?? 0;
      const start = block * GEOMETRY_BLOCK_SIZE;
      if (!blockDeltas.has(block)) {
        return offset + (row - start) * defaultStep;
      }
      for (let current = start; current < row; current += 1) {
        offset += heightAt(current);
        if (current < count - 1) offset += ASSET_GRID_GAP_PX;
      }
      return offset;
    };
    return {
      heights: [],
      offsets: [],
      totalHeight,
      count,
      heightAt,
      offsetAt,
    };
  });
}

export function makeMasonryLayoutIndex(input: {
  total: number;
  columnCount: number;
  columnWidth: number;
  columns: readonly MasonryColumnGeometry[];
  idAt: (index: number) => string | undefined;
}): VirtualCanvasAssetLayoutIndex {
  const total = Math.max(0, Math.trunc(input.total));
  const columns = Math.max(1, Math.trunc(input.columnCount));
  const width = assertFinitePositive(input.columnWidth, 1);
  const rectAt = (index: number): IndexedRect | null => {
    const id = input.idAt(index);
    if (!id) return null;
    const column = index % columns;
    const row = Math.floor(index / columns);
    const geometry = input.columns[column];
    if (!geometry || row < 0 || row >= geometry.count) return null;
    return {
      id,
      x: column * (width + ASSET_GRID_GAP_PX),
      y: geometry.offsetAt(row),
      width,
      height: geometry.heightAt(row),
    };
  };
  return {
    total,
    assetRectAtIndex: rectAt,
    rectAtIndex: (index) => {
      const rect = rectAt(index);
      return rect ? { top: rect.y, height: rect.height } : null;
    },
    firstVisibleIndex: (top) => {
      let first: { index: number; top: number; x: number } | null = null;
      for (let column = 0; column < columns; column += 1) {
        const geometry = input.columns[column];
        if (!geometry || geometry.count === 0) continue;
        const row = variableWindowForSequence({
          count: geometry.count,
          heightAt: geometry.heightAt,
          offsetAt: geometry.offsetAt,
          totalHeight: geometry.totalHeight,
        }, top, top + 1).start;
        const index = row * columns + column;
        const rect = rectAt(index);
        if (!rect) continue;
        if (!first || rect.y < first.top || (rect.y === first.top && rect.x < first.x)) {
          first = { index, top: rect.y, x: rect.x };
        }
      }
      return first?.index ?? null;
    },
    forEachIntersecting: (box, visit) => {
      if (total <= 0) return;
      const firstColumn = Math.max(
        0,
        Math.floor(Math.max(0, box.left) / (width + ASSET_GRID_GAP_PX)) - 1,
      );
      const lastColumn = Math.min(
        columns - 1,
        Math.floor(Math.max(0, box.right) / (width + ASSET_GRID_GAP_PX)),
      );
      for (let column = firstColumn; column <= lastColumn; column += 1) {
        const geometry = input.columns[column];
        if (!geometry) continue;
        const window = variableWindowForSequence({
          count: geometry.count,
          heightAt: geometry.heightAt,
          offsetAt: geometry.offsetAt,
          totalHeight: geometry.totalHeight,
        }, box.top, box.bottom);
        const firstRow = Math.max(0, window.start - 1);
        const lastRow = Math.min(geometry.count, window.end + 1);
        for (let row = firstRow; row < lastRow; row += 1) {
          const index = row * columns + column;
          if (index >= total) continue;
          const rect = rectAt(index);
          if (rect && localBoxIntersects(rect, box)) visit(rect);
        }
      }
    },
    forEachAll: (visit) => {
      for (let index = 0; index < total; index += 1) {
        const rect = rectAt(index);
        if (rect) visit(rect);
      }
    },
  };
}

type JustifiedGeometryModel = {
  count: number;
  totalHeight: number;
  rowAt: (row: number) => JustifiedRowGeometry;
  heightAt: (row: number) => number;
  offsetAt: (row: number) => number;
};

function justifiedModelFromDenseRows(
  rows: readonly JustifiedRowGeometry[],
): JustifiedGeometryModel {
  const count = rows.length;
  const totalHeight = count === 0
    ? 0
    : rows[count - 1]!.offset + rows[count - 1]!.bodyHeight;
  return {
    count,
    totalHeight,
    rowAt: (row) => rows[row] ?? {
      previewHeight: 1,
      bodyHeight: 1,
      captionBand: 0,
      widths: [],
      offset: totalHeight,
    },
    heightAt: (row) => rows[row]?.bodyHeight ?? 1,
    offsetAt: (row) => rows[row]?.offset ?? totalHeight,
  };
}

export function buildChunkedJustifiedGeometry(input: {
  total: number;
  itemsPerRow: number;
  availableWidth: number;
  targetHeight: number;
  captionBand: CaptionBandSource;
  geometryEntries: ReadonlyMap<number, BrowseLayoutEntry>;
}): JustifiedGeometryModel {
  const total = Math.max(0, Math.trunc(input.total));
  const itemsPerRow = Math.max(1, Math.trunc(input.itemsPerRow));
  const count = Math.ceil(total / itemsPerRow);
  const placeholder = (index: number): BrowseLayoutEntry => (
    input.geometryEntries.get(index) ?? {
      assetId: `__geometry__:${index}`,
      width: null,
      height: null,
    }
  );
  const knownRows = new Set<number>();
  for (const index of input.geometryEntries.keys()) {
    if (index < 0 || index >= total) continue;
    knownRows.add(Math.floor(index / itemsPerRow));
  }
  const rowOverrides = new Map<number, JustifiedRowGeometry>();
  const blocksWithOverrides = new Set<number>();
  for (const row of knownRows) {
    rowOverrides.set(row, buildJustifiedRowGeometry({
      row,
      total,
      itemsPerRow,
      availableWidth: input.availableWidth,
      targetHeight: input.targetHeight,
      captionBand: input.captionBand,
      entryAt: placeholder,
    }));
    blocksWithOverrides.add(Math.floor(row / GEOMETRY_BLOCK_SIZE));
  }
  const normalDefault = count > 1
    ? buildJustifiedRowGeometry({
        row: 0,
        total: count * itemsPerRow,
        itemsPerRow,
        availableWidth: input.availableWidth,
        targetHeight: input.targetHeight,
        captionBand: input.captionBand,
        entryAt: () => ({ assetId: '__geometry__', width: null, height: null }),
      })
    : undefined;
  const lastDefault = count > 0
    ? buildJustifiedRowGeometry({
        row: count - 1,
        total,
        itemsPerRow,
        availableWidth: input.availableWidth,
        targetHeight: input.targetHeight,
        captionBand: input.captionBand,
        entryAt: () => ({ assetId: '__geometry__', width: null, height: null }),
      })
    : undefined;
  const defaultRowAt = (row: number): JustifiedRowGeometry => (
    row === count - 1 ? lastDefault! : normalDefault!
  );
  const rowGeometryWithoutOffset = (row: number): JustifiedRowGeometry => (
    rowOverrides.get(row) ?? defaultRowAt(row)
  );
  const normalStep = (normalDefault?.bodyHeight ?? 0) + ASSET_GRID_GAP_PX;
  const blockCount = Math.ceil(count / GEOMETRY_BLOCK_SIZE);
  const blockOffsets = new Array<number>(blockCount);
  let totalHeight = 0;
  for (let block = 0; block < blockCount; block += 1) {
    const start = block * GEOMETRY_BLOCK_SIZE;
    const end = Math.min(count, start + GEOMETRY_BLOCK_SIZE);
    let blockHeight = 0;
    if (!blocksWithOverrides.has(block) && end < count && normalDefault !== undefined) {
      blockHeight = (end - start) * normalStep;
    } else {
      for (let row = start; row < end; row += 1) {
        blockHeight += rowGeometryWithoutOffset(row).bodyHeight;
        if (row < count - 1) blockHeight += ASSET_GRID_GAP_PX;
      }
    }
    blockOffsets[block] = totalHeight;
    totalHeight += blockHeight;
  }
  const heightAt = (row: number): number => rowGeometryWithoutOffset(row).bodyHeight;
  const offsetAt = (row: number): number => {
    if (row <= 0) return 0;
    if (row >= count) return totalHeight;
    const block = Math.floor(row / GEOMETRY_BLOCK_SIZE);
    let offset = blockOffsets[block] ?? 0;
    const start = block * GEOMETRY_BLOCK_SIZE;
    if (!blocksWithOverrides.has(block) && normalDefault !== undefined) {
      return offset + (row - start) * normalStep;
    }
    for (let current = start; current < row; current += 1) {
      offset += heightAt(current);
      if (current < count - 1) offset += ASSET_GRID_GAP_PX;
    }
    return offset;
  };
  const rowCache = new Map<number, JustifiedRowGeometry>();
  const rowAt = (row: number): JustifiedRowGeometry => {
    const cached = rowCache.get(row);
    if (cached) return cached;
    const geometry = {
      ...rowGeometryWithoutOffset(row),
      offset: offsetAt(row),
    };
    rowCache.set(row, geometry);
    while (rowCache.size > GEOMETRY_BLOCK_SIZE * 2) {
      rowCache.delete(rowCache.keys().next().value!);
    }
    return geometry;
  };
  return { count, totalHeight, rowAt, heightAt, offsetAt };
}

export function makeJustifiedLayoutIndex(input: {
  total: number;
  itemsPerRow: number;
  geometry: JustifiedGeometryModel;
  idAt: (index: number) => string | undefined;
}): VirtualCanvasAssetLayoutIndex {
  const total = Math.max(0, Math.trunc(input.total));
  const itemsPerRow = Math.max(1, Math.trunc(input.itemsPerRow));
  const rectAt = (index: number) => {
    const id = input.idAt(index);
    if (!id) return null;
    const row = Math.floor(index / itemsPerRow);
    const column = index % itemsPerRow;
    const geometry = input.geometry.rowAt(row);
    if (!geometry || geometry.widths[column] === undefined) return null;
    return {
      id,
      x: geometry.widths
        .slice(0, column)
        .reduce((sum, itemWidth) => sum + itemWidth + ASSET_GRID_GAP_PX, 0),
      y: input.geometry.offsetAt(row),
      width: geometry.widths[column]!,
      height: geometry.bodyHeight,
    };
  };
  return {
    total,
    assetRectAtIndex: rectAt,
    rectAtIndex: (index) => {
      const rect = rectAt(index);
      return rect ? { top: rect.y, height: rect.height } : null;
    },
    firstVisibleIndex: (top) => {
      if (input.geometry.count === 0) return null;
      const row = variableWindowForSequence({
        count: input.geometry.count,
        heightAt: input.geometry.heightAt,
        offsetAt: input.geometry.offsetAt,
        totalHeight: input.geometry.totalHeight,
      }, top, top + 1).start;
      const index = row * itemsPerRow;
      return rectAt(index) ? index : null;
    },
    forEachIntersecting: (box, visit) => {
      if (total <= 0) return;
      const window = variableWindowForSequence({
        count: input.geometry.count,
        heightAt: input.geometry.heightAt,
        offsetAt: input.geometry.offsetAt,
        totalHeight: input.geometry.totalHeight,
      }, box.top, box.bottom);
      const firstRow = Math.max(0, window.start - 1);
      const lastRow = Math.min(input.geometry.count, window.end + 1);
      for (let row = firstRow; row < lastRow; row += 1) {
        const count = input.geometry.rowAt(row).widths.length;
        for (let column = 0; column < count; column += 1) {
          const index = row * itemsPerRow + column;
          if (index >= total) continue;
          const rect = rectAt(index);
          if (rect && localBoxIntersects(rect, box)) visit(rect);
        }
      }
    },
    forEachAll: (visit) => {
      for (let index = 0; index < total; index += 1) {
        const rect = rectAt(index);
        if (rect) visit(rect);
      }
    },
  };
}

/**
 * Geometry blocks arrive after the first paint. Keep the first logical slot
 * near the viewport top as an anchor and compensate only the delta introduced
 * by newly-known dimensions. This prevents a late portrait/landscape block
 * from moving the user's scrollbar target while preserving native scrolling.
 */
function useVirtualScrollAnchor(
  containerRef: { current: HTMLDivElement | null },
  model: VirtualScrollAnchorModel,
  geometryRevision: number,
): void {
  const anchorRef = useRef<VirtualScrollAnchor | null>(null);
  const modelRef = useRef(model);
  const revisionRef = useRef(geometryRevision);
  const captureRef = useRef<() => void>(() => undefined);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const canvas = container.closest<HTMLElement>(".workspace-canvas");
    if (!canvas) return;
    const capture = () => {
      const snapshot = readCanvasLocalViewportSnapshot(container);
      if (!snapshot || canvasHasPreviewScrollHold(canvas)) return;
      anchorRef.current = captureVirtualScrollAnchor(
        modelRef.current,
        snapshot.scrollTop - snapshot.contentTop,
        snapshot.scrollTop - snapshot.contentTop + snapshot.height,
        anchorRef.current,
      );
    };
    captureRef.current = capture;
    capture();
    const unregister = registerVirtualScrollAnchorCapture(() => captureRef.current());
    return () => {
      unregister();
      captureRef.current = () => undefined;
    };
  }, [containerRef]);

  useLayoutEffect(() => {
    const container = containerRef.current;
    const canvas = container?.closest<HTMLElement>(".workspace-canvas");
    const anchor = anchorRef.current;
    const changed = geometryRevision !== revisionRef.current;
    modelRef.current = model;
    revisionRef.current = geometryRevision;
    if (!changed) return;
    if (!container || !canvas || !anchor) return;
    if (!readCanvasLocalViewportSnapshot(container) || canvasHasPreviewScrollHold(canvas)) return;
    // Card-size and panel reflow own the scroll offset until their anchor
    // settle finishes. Applying a first-visible-slot delta here drops the
    // pointer card out of the viewport.
    if (isCanvasReflowRestorationPending(canvas)) return;
    const delta = virtualScrollAnchorDelta(model, anchor);
    if (delta !== null && Math.abs(delta) > 0.5) {
      logBrowseScrollWrite("virtualScrollAnchor.delta", canvas, {
        index: anchor.index,
        delta: Math.round(delta),
      });
      canvas.scrollTop = Math.max(0, canvas.scrollTop + delta);
    }
    captureRef.current();
  }, [containerRef, geometryRevision, model]);
}

export function VirtualMasonryColumns({
  assets,
  layout,
  cardSize,
  showCaption,
  captionBandForAsset,
  renderCard,
}: {
  assets: AssetSummary[];
  layout: VirtualBrowseLayout;
  cardSize: number;
  showCaption: boolean;
  /** Every card resolves its own caption band (Serpent-b1b0f2). */
  captionBandForAsset: (asset: CaptionBandAsset) => number;
  renderCard: (
    asset: AssetSummary,
    options: BrowseCardRenderOptions,
  ) => ReactNode;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [availableWidth, setAvailableWidth] = useState(0);
  const assetById = useMemo(
    () => new Map(assets.map((asset) => [asset.assetId, asset] as const)),
    [assets],
  );
  const columnCount = countFittingColumns(availableWidth, cardSize);
  const columnWidth = masonryColumnWidthPx(availableWidth, columnCount);
  const geometry = useMemo(
    () => layout.total > GEOMETRY_MATERIALIZATION_LIMIT
      ? buildChunkedMasonryGeometry({
          total: layout.total,
          columnCount,
          columnWidth,
          showCaption,
          captionBand: captionBandForAsset,
          geometryEntries: layout.geometryEntries,
        })
      : buildMasonryGeometry({
          total: layout.total,
          columnCount,
          columnWidth,
          showCaption,
          captionBand: captionBandForAsset,
          entryAt: (index) => layout.geometryEntries.get(index) ?? {
            assetId: `__geometry__:${index}`,
            width: null,
            height: null,
          },
        }),
    [captionBandForAsset, columnCount, columnWidth, layout.geometryEntries, layout.total, showCaption],
  );
  const viewportKey = useCallback((range: CanvasLocalViewportRange) =>
    virtualViewportRenderKey(geometry, range), [geometry]);
  const viewport = useCanvasLocalViewport(containerRef, cardSize, viewportKey);
  const { total, assetIdsByIndex, placeholderIdAt } = layout;
  const layoutIndex = useMemo(
    () => makeMasonryLayoutIndex({
      total,
      columnCount,
      columnWidth,
      columns: geometry,
      idAt: (index) =>
        virtualLayoutPublishedId({ assetIdsByIndex, placeholderIdAt }, index),
    }),
    [columnCount, columnWidth, geometry, assetIdsByIndex, placeholderIdAt, total],
  );
  useVirtualScrollAnchor(containerRef, layoutIndex, layout.geometryRevision);

  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    publishCanvasAssetLayoutIndex(element, layoutIndex);
  }, [layoutIndex]);

  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    notifyCanvasLayoutCommitted(element);
  }, [layoutIndex, viewport.start, viewport.end, viewport.visibleStart, viewport.visibleEnd]);

  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const updateWidth = () => setAvailableWidth(element.clientWidth);
    updateWidth();
    const observer = new ResizeObserver(updateWidth);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      className="masonry-columns"
      ref={containerRef}
      style={{ gridTemplateColumns: `repeat(${columnCount}, minmax(0, 1fr))` }}
    >
      {Array.from({ length: columnCount }, (_, columnIndex) => {
        const column = geometry[columnIndex]!;
        const itemCount = column.count;
        const visibleWindow = variableWindowForSequence({
          count: column.count,
          heightAt: column.heightAt,
          offsetAt: column.offsetAt,
          totalHeight: column.totalHeight,
        }, viewport.start, viewport.end);
        return (
          <div
            className="masonry-column"
            key={`virtual-masonry-column-${columnIndex}`}
            style={{ gap: 0, minHeight: visibleWindow.totalHeight }}
          >
            {visibleWindow.spacerBefore > 0 ? (
              <div aria-hidden style={{ height: visibleWindow.spacerBefore, flexShrink: 0 }} />
            ) : null}
            {Array.from(
              { length: visibleWindow.end - visibleWindow.start },
              (_, offset) => {
                const row = visibleWindow.start + offset;
                const index = row * columnCount + columnIndex;
                const entry = virtualLayoutEntryAt(layout, index);
                const asset = virtualSlotAsset(assetById, entry);
                const isLast = row === itemCount - 1;
                const bodyHeight = column.heightAt(row);
                const cardTop = column.offsetAt(row);
                const loadImmediately = itemIntersectsVisibleRange(
                  cardTop,
                  bodyHeight,
                  viewport.visibleStart,
                  viewport.visibleEnd,
                );
                return (
                  <div
                    aria-hidden={asset ? undefined : true}
                    className="masonry-card-slot"
                    data-layout-asset-id={entry.assetId}
                    data-layout-index={index}
                    data-layout-rank={index}
                    key={virtualBrowseSlotKey(index)}
                    style={virtualMasonryCardSlotStyle({
                      previewHeightPx: Math.max(
                        1,
                        bodyHeight - (showCaption ? captionBandForAsset(entry) : 0),
                      ),
                      bodyHeightPx: bodyHeight,
                      isLast,
                    })}
                  >
                    {asset
                      ? renderCard(asset, { loadImmediately, stableSlot: true })
                      : null}
                  </div>
                );
              },
            )}
            {visibleWindow.spacerAfter > 0 ? (
              <div aria-hidden style={{ height: visibleWindow.spacerAfter, flexShrink: 0 }} />
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

export function VirtualJustifiedAssetRows({
  assets,
  layout,
  cardSize,
  captionBandForAsset,
  renderCard,
}: {
  assets: AssetSummary[];
  layout: VirtualBrowseLayout;
  cardSize: number;
  /** Each row resolves the tallest band its own cards need (Serpent-b1b0f2). */
  captionBandForAsset: (asset: CaptionBandAsset) => number;
  renderCard: (
    asset: AssetSummary,
    options: BrowseCardRenderOptions,
  ) => ReactNode;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [availableWidth, setAvailableWidth] = useState(0);
  const assetById = useMemo(
    () => new Map(assets.map((asset) => [asset.assetId, asset] as const)),
    [assets],
  );
  const itemsPerRow = Math.max(
    1,
    Math.floor((Math.max(0, availableWidth) + ASSET_GRID_GAP_PX) / (Math.max(1, cardSize) + ASSET_GRID_GAP_PX)),
  );
  const denseSnapshot = useJustifiedGeometrySnapshot(
    layout.total > GEOMETRY_MATERIALIZATION_LIMIT ? null : {
      total: layout.total,
      itemsPerRow,
      availableWidth,
      targetHeight: cardSize,
      captionBand: captionBandForAsset,
      geometryEntries: layout.geometryEntries,
    },
  );
  const denseRows = denseSnapshot?.rows;
  const denseGeometry = useMemo(
    () => denseRows ? justifiedModelFromDenseRows(denseRows) : null,
    [denseRows],
  );
  const geometry = useMemo(
    () => denseGeometry ?? buildChunkedJustifiedGeometry({
          total: layout.total,
          itemsPerRow,
          availableWidth,
          targetHeight: cardSize,
          captionBand: captionBandForAsset,
          geometryEntries: layout.geometryEntries,
        }),
    [denseGeometry, availableWidth, captionBandForAsset, cardSize, itemsPerRow, layout.geometryEntries, layout.total],
  );
  const viewportKey = useCallback((range: CanvasLocalViewportRange) =>
    virtualViewportRenderKey([geometry], range), [geometry]);
  const viewport = useCanvasLocalViewport(containerRef, cardSize, viewportKey);
  const { total, assetIdsByIndex, placeholderIdAt } = layout;
  const layoutIndex = useMemo(
    () => makeJustifiedLayoutIndex({
      total,
      itemsPerRow,
      geometry,
      idAt: (index) =>
        virtualLayoutPublishedId({ assetIdsByIndex, placeholderIdAt }, index),
    }),
    [geometry, itemsPerRow, assetIdsByIndex, placeholderIdAt, total],
  );
  useVirtualScrollAnchor(containerRef, layoutIndex, layout.geometryRevision);

  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    publishCanvasAssetLayoutIndex(element, layoutIndex);
  }, [layoutIndex]);

  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    notifyCanvasLayoutCommitted(element);
  }, [layoutIndex, viewport.start, viewport.end, viewport.visibleStart, viewport.visibleEnd]);

  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const updateWidth = () => setAvailableWidth(element.clientWidth);
    updateWidth();
    const observer = new ResizeObserver(updateWidth);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const rowWindow = variableWindowForSequence({
    count: geometry.count,
    heightAt: geometry.heightAt,
    offsetAt: geometry.offsetAt,
    totalHeight: geometry.totalHeight,
  }, viewport.start, viewport.end);

  return (
    <div
      className="justified-rows"
      ref={containerRef}
      style={{
        gap: 0,
        minHeight: rowWindow.totalHeight,
      }}
    >
      {rowWindow.spacerBefore > 0 ? (
        <div aria-hidden style={{ height: rowWindow.spacerBefore, flexShrink: 0 }} />
      ) : null}
      {Array.from({ length: rowWindow.end - rowWindow.start }, (_, offset) => {
        const rowIndex = rowWindow.start + offset;
        const rowGeometry = geometry.rowAt(rowIndex);
        const start = rowIndex * itemsPerRow;
        const count = rowGeometry?.widths.length ?? 0;
        const rowTop = rowGeometry?.offset ?? 0;
        const bodyHeight = rowGeometry?.bodyHeight ?? 0;
        const loadImmediately = itemIntersectsVisibleRange(
          rowTop,
          bodyHeight,
          viewport.visibleStart,
          viewport.visibleEnd,
        );
        return (
          <div
            className="justified-row"
            key={`virtual-justified-row-${rowIndex}`}
            style={virtualJustifiedRowStyle({
              bodyHeightPx: bodyHeight,
              isLast: rowIndex === geometry.count - 1,
              captionBandPx: rowGeometry?.captionBand ?? 0,
            })}
          >
            {Array.from({ length: Math.max(0, count) }, (_, itemOffset) => {
              const index = start + itemOffset;
              const entry = virtualLayoutEntryAt(layout, index);
              const asset = virtualSlotAsset(assetById, entry);
              return (
                <div
                  aria-hidden={asset ? undefined : true}
                  className="justified-card-slot"
                  data-layout-asset-id={entry.assetId}
                  data-layout-index={index}
                  key={virtualBrowseSlotKey(index)}
                  style={virtualJustifiedSlotStyle({
                    id: entry.assetId,
                    width: rowGeometry?.widths[itemOffset] ?? 1,
                    height: rowGeometry?.previewHeight ?? 1,
                    slotHeight: bodyHeight,
                    sourceAspect: entry.width && entry.height
                      ? aspectRatioForAsset(entry.width, entry.height, entry.mediaType)
                      : undefined,
                  })}
                >
                  {asset
                    ? renderCard(asset, { loadImmediately, stableSlot: true })
                    : null}
                </div>
              );
            })}
          </div>
        );
      })}
      {rowWindow.spacerAfter > 0 ? (
        <div aria-hidden style={{ height: rowWindow.spacerAfter, flexShrink: 0 }} />
      ) : null}
    </div>
  );
}
