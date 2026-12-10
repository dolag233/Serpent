import { performance } from 'node:perf_hooks';

import { describe, expect, it } from 'vitest';

import type { AssetSummary } from '../../src/shared/asset-types';
import { shuffledIndexOrder } from '../../src/renderer/client-shuffle';
import {
  buildChunkedJustifiedGeometry,
  buildChunkedMasonryGeometry,
  buildJustifiedGeometry,
  buildMasonryGeometry,
  makeJustifiedLayoutIndex,
  makeMasonryLayoutIndex,
  virtualViewportRenderKey,
} from '../../src/renderer/browse/virtual-browse-canvas';
import {
  createVirtualBrowseLayout,
  materializeVirtualLoadedEntries,
  mergeVirtualSummaryPage,
  permuteVirtualBrowseLayout,
  removeVirtualLayoutEntries,
  virtualLayoutEntryAt,
  virtualLayoutPublishedId,
} from '../../src/renderer/browse/virtual-browse-layout';

function makeFakeSummary(index: number): AssetSummary {
  const padded = String(index).padStart(6, '0');
  const width = index % 3 === 0 ? 3840 : index % 2 === 0 ? 1920 : 1080;
  const height = index % 3 === 0 ? 2160 : index % 2 === 0 ? 1080 : 1440;
  return {
    assetId: `asset_${padded}`,
    displayName: `shot_${padded}.png`,
    relativeFilePath: `Folder_${index % 50}/shot_${padded}.png`,
    currentRevisionId: `rev_${padded}`,
    availability: 'available',
    locationKind: 'managed',
    managedFolderId: 'fld_0',
    linkedFolderId: null,
    mediaType: 'image',
    byteSize: 65_536,
    modifiedAt: '2026-10-01T00:00:00.000Z',
    rating: index % 5,
    favorite: false,
    width,
    height,
    durationMs: null,
    thumbnailArtifactId: `thumb_${padded}`,
    thumbnailStatus: 'ready',
    previewKind: null,
    previewRevisionId: `rev_${padded}`,
    deletedAt: null,
    remainingDays: null,
    trashedFromPath: null,
    trashedFromTombstoneId: null,
  };
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

function bench(fn: () => unknown, iterations = 7): number {
  fn();
  const samples: number[] = [];
  for (let i = 0; i < iterations; i += 1) {
    const t0 = performance.now();
    fn();
    samples.push(performance.now() - t0);
  }
  return median(samples);
}

describe('100k virtual browse canvas, random jump, shuffle & local delete benchmark', () => {
  it('profiles 100k virtual layout hydration, masonry & justified geometry, PERF-003 random jumps, client shuffle, and local removal', () => {
    const TOTAL = 100_000;
    const firstPage = Array.from({ length: 100 }, (_, i) => makeFakeSummary(i));
    const metrics: Record<string, number> = {};

    // 1. Initial 100k VirtualBrowseLayout + 50 sequential/random page hydrations (5,000 loaded cards)
    let layout = createVirtualBrowseLayout({
      total: TOTAL,
      firstPage: { items: firstPage, offset: 0 },
    });
    const pages: Array<{ offset: number; items: AssetSummary[] }> = [];
    for (let p = 1; p <= 50; p += 1) {
      const offset = (p * 1900) % (TOTAL - 100);
      pages.push({
        offset,
        items: Array.from({ length: 100 }, (_, j) => makeFakeSummary(offset + j)),
      });
    }

    const tHydrate = performance.now();
    for (const page of pages) {
      layout = mergeVirtualSummaryPage(layout, page.offset, page.items);
    }
    metrics.hydrate50PagesInto100kMs = Number((performance.now() - tHydrate).toFixed(2));

    metrics.materializeLoadedEntries5kMs = Number(
      bench(() => {
        const list = materializeVirtualLoadedEntries(layout);
        expect(list.length).toBeGreaterThan(2_000);
      }).toFixed(2),
    );

    // 2. 100k Chunked Masonry Geometry build + deep viewport window + marquee intersection
    const captionBand = () => 44;
    let masonryColumns = buildChunkedMasonryGeometry({
      total: TOTAL,
      columnCount: 6,
      columnWidth: 220,
      showCaption: true,
      captionBand,
      geometryEntries: layout.geometryEntries,
    });
    metrics.buildChunkedMasonry100kMs = Number(
      bench(() => {
        masonryColumns = buildChunkedMasonryGeometry({
          total: TOTAL,
          columnCount: 6,
          columnWidth: 220,
          showCaption: true,
          captionBand,
          geometryEntries: layout.geometryEntries,
        });
      }).toFixed(2),
    );

    const masonryMaxHeight = Math.max(...masonryColumns.map((c) => c.totalHeight));
    const deepScrollTop = masonryMaxHeight * 0.88;
    const masonryIndex = makeMasonryLayoutIndex({
      total: TOTAL,
      columnCount: 6,
      columnWidth: 220,
      columns: masonryColumns,
      idAt: (idx) => virtualLayoutPublishedId(layout, idx),
    });

    metrics.masonryDeepViewportRenderKeyMs = Number(
      bench(() => {
        const key = virtualViewportRenderKey(masonryColumns, {
          start: deepScrollTop - 600,
          end: deepScrollTop + 1500,
          visibleStart: deepScrollTop,
          visibleEnd: deepScrollTop + 900,
        });
        const firstIdx = masonryIndex.firstVisibleIndex(deepScrollTop);
        if (firstIdx !== null) void virtualLayoutEntryAt(layout, firstIdx);
        expect(key.length).toBeGreaterThan(0);
      }, 15).toFixed(3),
    );

    metrics.masonryMarqueeHitTestDeepMs = Number(
      bench(() => {
        let hits = 0;
        masonryIndex.forEachIntersecting(
          { left: 50, right: 900, top: deepScrollTop, bottom: deepScrollTop + 800 },
          () => {
            hits += 1;
          },
        );
        expect(hits).toBeGreaterThan(0);
      }, 15).toFixed(3),
    );

    // 3. 100k Chunked Justified Geometry build + deep viewport window + marquee intersection
    let justifiedGeometry = buildChunkedJustifiedGeometry({
      total: TOTAL,
      itemsPerRow: 6,
      availableWidth: 1380,
      targetHeight: 200,
      captionBand,
      geometryEntries: layout.geometryEntries,
    });
    metrics.buildChunkedJustified100kMs = Number(
      bench(() => {
        justifiedGeometry = buildChunkedJustifiedGeometry({
          total: TOTAL,
          itemsPerRow: 6,
          availableWidth: 1380,
          targetHeight: 200,
          captionBand,
          geometryEntries: layout.geometryEntries,
        });
      }).toFixed(2),
    );

    const justifiedDeepTop = justifiedGeometry.totalHeight * 0.88;
    const justifiedIndex = makeJustifiedLayoutIndex({
      total: TOTAL,
      itemsPerRow: 6,
      geometry: justifiedGeometry,
      idAt: (idx) => virtualLayoutPublishedId(layout, idx),
    });
    metrics.justifiedDeepViewportAndHitTestMs = Number(
      bench(() => {
        const key = virtualViewportRenderKey([justifiedGeometry], {
          start: justifiedDeepTop - 600,
          end: justifiedDeepTop + 1500,
          visibleStart: justifiedDeepTop,
          visibleEnd: justifiedDeepTop + 900,
        });
        let hits = 0;
        justifiedIndex.forEachIntersecting(
          { left: 0, right: 1380, top: justifiedDeepTop, bottom: justifiedDeepTop + 900 },
          () => {
            hits += 1;
          },
        );
        expect(key.length).toBeGreaterThan(0);
        expect(hits).toBeGreaterThan(0);
      }, 15).toFixed(3),
    );

    // 4. PERF-003 10-Point Random Jump Sequence on 100k Virtual Canvas (4th size stop: 5 columns)
    const jumpFractions = [0.11, 0.83, 0.37, 0.69, 0.22, 0.77, 0.46, 0.61, 0.15, 0.54];
    let jumpLayout = createVirtualBrowseLayout({
      total: TOTAL,
      firstPage: { items: firstPage, offset: 0 },
    });
    const tRandomJumps = performance.now();
    for (const frac of jumpFractions) {
      const cols = buildChunkedMasonryGeometry({
        total: jumpLayout.total,
        columnCount: 5,
        columnWidth: 260,
        showCaption: true,
        captionBand,
        geometryEntries: jumpLayout.geometryEntries,
      });
      const maxH = Math.max(...cols.map((c) => c.totalHeight));
      const targetTop = Math.max(0, (maxH - 900) * frac);
      const idxModel = makeMasonryLayoutIndex({
        total: jumpLayout.total,
        columnCount: 5,
        columnWidth: 260,
        columns: cols,
        idAt: (idx) => virtualLayoutPublishedId(jumpLayout, idx),
      });
      let minRank = TOTAL;
      idxModel.forEachIntersecting(
        { left: 0, right: 1380, top: targetTop, bottom: targetTop + 900 },
        (rect) => {
          const parsed = rect.id.startsWith('__geometry__:')
            ? Number(rect.id.slice('__geometry__:'.length))
            : (jumpLayout.indexByAssetId.get(rect.id) ?? 0);
          if (parsed < minRank) minRank = parsed;
        },
      );
      const pageOffset = Math.floor(Math.min(TOTAL - 100, Math.max(0, minRank)) / 100) * 100;
      const pageItems = Array.from({ length: 100 }, (_, k) => makeFakeSummary(pageOffset + k));
      jumpLayout = mergeVirtualSummaryPage(jumpLayout, pageOffset, pageItems);
    }
    metrics.randomJump10CanvasCycleTotalMs = Number((performance.now() - tRandomJumps).toFixed(2));

    // 5. Client Shuffle (Serpent-hm28) at 100k + per-page permuteVirtualBrowseLayout
    let shuffleOrder: number[] = [];
    metrics.shuffleOrder100kMs = Number(
      bench(() => {
        shuffleOrder = shuffledIndexOrder(TOTAL, 20261210);
        expect(shuffleOrder).toHaveLength(TOTAL);
      }, 3).toFixed(2),
    );

    metrics.permuteVirtualLayout100kSingleMs = Number(
      bench(() => {
        const permuted = permuteVirtualBrowseLayout(layout, shuffleOrder);
        expect(permuted.total).toBe(TOTAL);
        expect(virtualLayoutPublishedId(permuted, 0)).toBeTruthy();
      }, 5).toFixed(2),
    );

    // 6. Local Optimistic Removal of 200 items from 100k VirtualBrowseLayout + Masonry reflow (< 200ms gate)
    const idsToRemove = Array.from({ length: 200 }, (_, k) => `asset_${String(k).padStart(6, '0')}`);
    metrics.localRemove200AndReflow100kMs = Number(
      bench(() => {
        const afterRemove = removeVirtualLayoutEntries(layout, idsToRemove, 200);
        const reflowed = buildChunkedMasonryGeometry({
          total: afterRemove.total,
          columnCount: 6,
          columnWidth: 220,
          showCaption: true,
          captionBand,
          geometryEntries: afterRemove.geometryEntries,
        });
        expect(afterRemove.total).toBe(TOTAL - 200);
        expect(reflowed).toHaveLength(6);
      }, 5).toFixed(2),
    );

    // Verify sparse permuted assetIdsByIndex invariant & quantitative performance budgets
    const permutedCheck = permuteVirtualBrowseLayout(layout, shuffleOrder);
    expect(permutedCheck.assetIdsByIndex.size).toBe(layout.assetIdsByIndex.size);
    expect(metrics.buildChunkedMasonry100kMs).toBeLessThan(25);
    expect(metrics.buildChunkedJustified100kMs).toBeLessThan(35);
    expect(metrics.permuteVirtualLayout100kSingleMs).toBeLessThan(20);
    expect(metrics.randomJump10CanvasCycleTotalMs).toBeLessThan(100);
    expect(metrics.localRemove200AndReflow100kMs).toBeLessThan(30);

    // Exact pixel parity check against dense buildMasonryGeometry & buildJustifiedGeometry across edge block sizes
    for (const sampleTotal of [0, 1, 127, 128, 129, 385]) {
      const sampleOverrides = new Map(
        [0, 3, 127, 128, 255, sampleTotal - 1]
          .filter((idx) => idx >= 0 && idx < sampleTotal)
          .map((idx) => [
            idx,
            {
              assetId: `s_${idx}`,
              width: idx % 2 === 0 ? 1920 : 900,
              height: idx % 2 === 0 ? 1080 : 1600,
              mediaType: 'image' as const,
            },
          ]),
      );
      const entryAt = (idx: number) =>
        sampleOverrides.get(idx) ?? { assetId: `__geometry__:${idx}`, width: null, height: null };
      const denseM = buildMasonryGeometry({
        total: sampleTotal,
        columnCount: 4,
        columnWidth: 210,
        showCaption: true,
        captionBand,
        entryAt,
      });
      const chunkM = buildChunkedMasonryGeometry({
        total: sampleTotal,
        columnCount: 4,
        columnWidth: 210,
        showCaption: true,
        captionBand,
        geometryEntries: sampleOverrides,
      });
      for (let col = 0; col < 4; col += 1) {
        expect(chunkM[col]!.totalHeight).toBeCloseTo(denseM[col]!.totalHeight, 9);
        for (let r = 0; r <= chunkM[col]!.count; r += 1) {
          expect(chunkM[col]!.offsetAt(r)).toBeCloseTo(denseM[col]!.offsetAt(r), 9);
        }
      }

      const denseJRows = buildJustifiedGeometry({
        total: sampleTotal,
        itemsPerRow: 4,
        availableWidth: 920,
        targetHeight: 180,
        captionBand,
        entryAt,
      });
      const chunkJ = buildChunkedJustifiedGeometry({
        total: sampleTotal,
        itemsPerRow: 4,
        availableWidth: 920,
        targetHeight: 180,
        captionBand,
        geometryEntries: sampleOverrides,
      });
      expect(chunkJ.count).toBe(denseJRows.length);
      for (let r = 0; r < chunkJ.count; r += 1) {
        expect(chunkJ.offsetAt(r)).toBeCloseTo(denseJRows[r]!.offset, 9);
        expect(chunkJ.heightAt(r)).toBeCloseTo(denseJRows[r]!.bodyHeight, 9);
      }
    }

    console.info(`[perf-100k-virtual-canvas] ${JSON.stringify(metrics, null, 2)}`);
  });
});
