# 2026-12-09 100,000-Asset Full-Lifecycle Performance Optimization

## Scope & Methodology

End-to-end Worker and Renderer performance analysis, benchmarking, and architectural optimization targeting 100,000-asset (`10w`) repositories across:
1. **Asset Import (`导入`)**
2. **Cold/Warm Library Loading, Navigation, Filtering, Sorting & Search (`加载/检索`)**
3. **Preview, Thumbnail Queue Scheduling & WebDAV Sync Concurrency (`预览/并发`)**
4. **Asset & Folder Move + Undo (`资源/文件夹移动`)**
5. **Trash, Post-Delete Reload, Restore, Permanent Delete & Destructive Backup (`删除/回收站/安全备份`)**
6. **10-Point `PERF-003` Random Scrollbar Jump, `layoutOnly` Index & 100k Client Shuffle (`随机跳转/乱序/虚拟画布`)**

Reproducible benchmark and regression suites:
- `npm run test:perf:100k` (`tests/worker/perf-100k-lifecycle.test.ts` + `tests/unit/perf-100k-virtual-canvas.test.ts`)
- `npm run test:perf:search` (`tests/worker/search-performance.test.ts` — 100,000-asset search & filter gate)
- `npm run test:perf:large-library` (`tests/worker/large-library-performance.test.ts` — 20,000-asset repository baseline)
- `tests/worker/perf-review-regressions.test.ts` & `tests/unit/asset-move-projection.test.ts` (code-review hardening suite)

## Architectural Optimizations

1. **Wave 1 — Asset Import Pipeline (`src/worker/import-pipeline-fastpath.ts`, `src/worker/image-dimensions.ts`, `src/worker/library-service.ts`)**
   - Single-pass staging copy (`copyAndHashOpenedSourceToStage`) using a shared 1 MiB buffer with explicit file offsets and short-read header assembly that computes SHA-256, SHA-1 (`contentFingerprint`), and leading-chunk image dimensions in one loop while flushing every non-bulk staged file via `fdatasyncSync`.
   - Bounded sub-batch SQLite transactions (`IMPORT_COMMIT_SUB_BATCH_SIZE = 250`, decoupling post-commit callbacks from pre-commit rollback cleanup and falling back to per-item commits only on pre-commit runtime error or active failpoints), outside-transaction dimension JSON write, zero-SELECT `asset_search_index` insertion for fresh assets, and coalesced `asset.changed` IPC notifications.

2. **Wave 2 — 100k Loading, Navigation, Search & `BrowseSession` (`src/worker/catalog-order-cache.ts`, `src/shared/browse-scope.ts`, `src/shared/asset-name-sort.ts`, `src/worker/catalog-read.ts`)**
   - Raised `BROWSE_SCOPE_MAX_ASSETS` from `50,000` to `1,000,000`, fixing 50k truncation on `readBrowseSessionAssetIds`.
   - Added per-library `CatalogOrderCache` memoizing `assetFilenameSortKey` and caching ordered `asset_id[]` snapshots fenced by source-aligned `effectiveBrowseCacheFence` (using snapshot `manifest.sourceChangeSequence` when `NetworkReadThroughConnection` is active, and broad `library_change_sequence` when technical artifacts or `asset_search_index` participate).
   - Added Deferred-Join Two-Phase Pagination for non-FTS sorts and single-character contextual searches, plus `a.normalized_extension IN (...)` index predicates, empty `.serpentignore` short-circuit, `catalogVisibilityPresence` row-presence cache, deduplicated `managedFolderCountMaps`, covering-index Inclusion-Exclusion `listTags` + `tagListCache`, and `PRAGMA temp_store = MEMORY` + local `mmap_size = 256 MiB`.

3. **Wave 3 — Thumbnail Enqueue SQL & WebDAV Sync Concurrency (`src/worker/library-service.ts`, `src/worker/interactive-scheduler.ts`, `src/worker/sync/sync-engine.ts`, `src/worker/sync/sync-runner.ts`, `src/worker/handlers/sync.ts`)**
   - Scoped all 6 stale-repair `UPDATE revision_artifacts` queries in `enqueueThumbnailJobs` to `selectedIds` and `normalized_extension`, aligned background enqueue ordering with `assets_active_created_desc_idx`, and gated `enqueueReadyPaletteJobs` / `cancelQueuedHiddenSequenceMemberJobs` on `normalized_extension` and `catalogVisibilityPresence`.
   - Wrapped WebDAV network HTTP operations in `InteractiveScheduler.runWithoutAdmission` while holding a heartbeating per-library writer lease (`acquireWriteLease`) during `sync.run` and verifying open-library/lease liveness before every local mutation and remote `manifest.json` upload (GitHub #75).

4. **Waves 5 & 6 — Asset/Folder Move, Trash, Restore, Permanent Delete & Safety Backup (`src/worker/mutation-fastpath.ts`, `src/worker/catalog-order-cache.ts`, `src/worker/destructive-backup.ts`, `src/worker/library-service.ts`, `src/renderer/asset-move-projection.ts`, `src/renderer/App.tsx`, `src/renderer/use-asset-drag-drop-handlers.ts`)**
   - Added `createSearchIndexPathUpdater` (1-statement PK path-only FTS update avoiding 3 `SELECT`s per moved/trashed/intact-restored asset while falling back to full `syncAssetSearchContent` whenever `availability` flips).
   - Added `deleteAssetsCascadeBatch` (live `PRAGMA foreign_key_list` + `schema_version`-verified indexed batch deletion inside an atomic transaction without modifying `v63` schema, explicitly cascading 2-level `asset_sequences -> asset_sequence_frames` rows and eliminating unindexed FK full-table scans).
   - Replaced `moveManagedFolders` 100k full-table `substr(...)` scan with a B-tree range scan (`>= oldPrefix AND < oldPrefixUpperBound`) on `assets_managed_relative_unique`.
   - Reused `ImportDestinationDirectoryCache` + `nextIndexByBase` across `moveAssets`, `undoMoveAssets`, `previewRestoreAssets`, and `restoreAssets`, batched `managedMoveSummaries`, batched `purgeTrashedAssetsById`, and short-circuited empty `syncTrashedFolderTombstones`.
   - Added `CatalogOrderCache.applyPureAssetRemovals` so post-trash / post-disk-delete 100k browse reloads promote cached order snapshots in ~2ms instead of re-sorting 100k rows (`Serpent-x710`).
   - Added `ensureVerifiedDestructiveBackup` (`Serpent-ad3b38`) using a before/after witness sandwich (`library_change_sequence`, `browse_change_sequence`, `PRAGMA data_version`, `SELECT total_changes()`, and `library.db`/`-wal` file stats) plus `{ readonly: true }` `quick_check(1)` verification with temporary sidecar cleanup.
   - Added modular `canProjectLocalMoveOut` (`src/renderer/asset-move-projection.ts`) wired into `App.tsx` and `use-asset-drag-drop-handlers.ts` for `< 200ms` local card removal on plain managed folder moves (safely falling back to immediate reload on `replace` conflicts, linked folders/`lfv:`, sequences, active filters, and visible child folder cards).

5. **Wave 7 — 100k Random Jump, `layoutOnly`, Client Shuffle & Sparse Chunked Geometry (`src/renderer/browse/virtual-browse-layout.ts`, `src/renderer/browse/virtual-browse-canvas.tsx`, `src/renderer/menu-skip-report.ts`)**
   - Enabled `CatalogOrderCache` + defensive-cloned `layoutIndexCache` on `layoutOnly` `searchAssets`.
   - Kept permuted `assetIdsByIndex` strictly sparse (`O(loaded)`) in `permuteVirtualBrowseLayout` with lazy `placeholderIdAt` and `WeakMap`-cached `Int32Array` inverse permutations (`13.34ms -> 0.62ms`).
   - Added lazy Map cloning on `mergeLayoutEntries` / `removeVirtualLayoutEntries`, O(`pageSize`) `evictVirtualSummaryPage`, and single-pass monotonic `materializeVirtualLoadedEntries` (`160.41ms -> 56.28ms` across 50 pages).
   - Replaced O(total) row summation in `buildChunkedMasonryGeometry` and `buildChunkedJustifiedGeometry` with single-pass override bucketing, sparse `blockDeltas` / `blocksWithOverrides`, and O(1) override-free `offsetAt` arithmetic.

## Verified 100,000-Asset Benchmark Results (Before -> After)

### 1. Import, Loading, Navigation, Search & Sync Concurrency (100,000 Assets)

| Metric (100k Library) | Baseline | Optimized | Speedup |
| --- | --- | --- | --- |
| `import500TotalMs` (500 PNGs, full `fdatasync`) | 2005.55 ms | 380.08 ms (0.76 ms/file) | 5.28x |
| `navSummaryColdMs` / `WarmMs` | 666.73 ms / 666.73 ms | 119.53 ms / 0.07 ms | 5.58x / 9,525x |
| `listTagsRepeatedMs` (60k links) | 78.51 ms | 0.03 ms | 2,617x |
| `browseSessionOpenCold` / `Warm` | 258.96 ms / 236.06 ms | 260.07 ms / 2.47 ms | 1.00x / 95.6x |
| `deepJumpOffset10k` / `50k` / `90k` | 303.4 / 450.8 / 545.0 ms | 1.80 / 1.80 / 1.77 ms | 169x–308x |
| `readBrowseSessionIds100kMs` | 265.88 ms (50k cap) | 0.52 ms (full 100k) | 511x |
| `folderSwitchMs` | 11.05 ms | 0.94 ms | 11.8x |
| `filterFormatPngJpg` / `Video` | 151.04 ms / 94.58 ms | 0.98 ms / 1.03 ms | 154x / 91.8x |
| `sortByteSizeDescMs` | 166.98 ms | 47.64 ms | 3.50x |
| `search-perf` browse / keyword / 1-char / filter-sort | 220.1 / 69.6 / 400.9 / 183.8 ms | 0.9 / 56.0 / 233.6 / 101.3 ms | up to 244x |
| `enqueueVisible40WithRepairMs` | 565.24 ms | 9.29 ms | 60.8x |
| `visibleThumbWaitDuringSyncMs` | 2195.1 ms | 0.1 ms | 21,951x |

### 2. Move, Trash, Restore, Permanent Delete, Safety Backup & Random Jump (100,000 Assets)

| Metric (100k Library) | Baseline | Optimized | Speedup |
| --- | --- | --- | --- |
| `randomJump10P50Ms` / `MaxMs` (`PERF-003`) | 12.38 ms / 13.56 ms | 11.27 ms / 15.81 ms | `< 100ms` gate passed |
| `layoutOnly100kCold` / `Warm` | 790.44 ms / 922.89 ms | 647.65 ms / 0.15 ms | 1.22x / 6,153x |
| `move200AssetsMs` | 130.25 ms | 66.40 ms | 1.96x |
| `move100AssetsConflictKeepBothMs` | 87.86 ms | 43.65 ms | 2.01x |
| `undoMove100AssetsMs` | 87.34 ms | 24.22 ms | 3.61x |
| `moveFolder2000AssetsMs` (2k subtree) | 933.93 ms | 363.25 ms | 2.57x |
| `postTrash2BrowseReload100kMs` (`Serpent-x710`) | 92.67 ms | 2.13 ms | 43.5x |
| `previewRestore200AssetsMs` | 13.75 ms | 3.88 ms | 3.54x |
| `restore200AssetsMs` | 110.87 ms | 37.27 ms | 2.97x |
| `permanentDelete100AssetsMs` (`Serpent-f24e55`) | 1105.75 ms | 23.32 ms | 47.4x |
| `destructiveBackup100kUnchangedRepeatMs` | 1489.60 ms | 0.14 ms | 10,640x |

### 3. Renderer Virtual Canvas, 100k Random Jump Render Cycle & Client Shuffle

| Metric (100k Virtual Slots) | Baseline | Optimized | Speedup |
| --- | --- | --- | --- |
| `hydrate50PagesInto100kMs` (5,000 cards) | 160.41 ms | 56.28 ms (1.13 ms/page) | 2.85x |
| `materializeLoadedEntries5kMs` | 0.46 ms | 0.08 ms | 5.75x |
| `buildChunkedMasonry100kMs` | 4.94 ms | 0.72 ms | 6.86x |
| `masonryMarqueeHitTestDeepMs` | 0.123 ms | 0.059 ms | 2.08x |
| `buildChunkedJustified100kMs` | 5.10 ms | 3.04 ms | 1.68x |
| `justifiedDeepViewportAndHitTestMs` | 0.225 ms | 0.084 ms | 2.68x |
| `randomJump10CanvasCycleTotalMs` (10 jumps) | 55.70 ms | 9.26 ms (0.93 ms/jump) | 6.02x |
| `permuteVirtualLayout100kSingleMs` (shuffle) | 13.34 ms | 0.62 ms | 21.52x |
| `localRemove200AndReflow100kMs` | 4.70 ms | 3.12 ms | 1.51x |

## Verification Commands, Platform & Results Summary

Executed on Linux x86_64 (`Node v24.15.0`, `Electron 43.1.0`, `better-sqlite3 12.11.1` ABI 148 with FTS5):
- `npm run test:perf:100k` -> **PASS** (`2/2` files, `4/4` tests, exit 0; temporary directories cleaned).
- `npm run test:perf:search` -> **PASS** (`5/5` tests, exit 0; `browse-first-page=0.9ms`, `keyword=56.0ms`, `one-character=233.6ms`, `filter-sort=101.3ms`).
- `npm run large-library:generate` + `npm run test:perf:large-library` (20,000-asset baseline, fixture removed after run) -> **PASS** (`3/3` tests, exit 0; `startupMs=8.5`, `allBrowseMs=1.2`, `folderSwitchMs=0.2`, `layoutMs=0.1`, `browseSessionOpenMs=1.1`, `browseSessionPageMs=1.2`, `navigationSummaryInitialMs=21`, `navigationSummaryWarmMs=0.1`, `inspectorMs=0.2`, `cachedBrowseStatements=[0,0,0,0,0,0,0]`, `viewerResolveP50Ms=0.3`).
- `npm run test:library-availability` -> **PASS** (`9/9` files, `246/246` tests, exit 0).
- Worker & unit regression suites (`trash-relink.test.ts`, `managed-move.test.ts`, `folder-delete.test.ts`, `folder-organize.test.ts`, `plugin-asset-data-repository.test.ts`, `network-metadata-cache.test.ts`, `virtual-browse-session.test.ts`, `virtual-browse-canvas.test.ts`, `menu-skip-report.test.ts`, `sync-handler.test.ts`, `destructive-backup.test.ts`, `asset-move-projection.test.ts`, `perf-review-regressions.test.ts`) -> **PASS** (exit 0).
- `NODE_OPTIONS="--max-old-space-size=4096" npm run typecheck` & `npx eslint` on all touched files -> **PASS** (0 errors, 0 warnings).
- GUI interactive Playwright E2E and native Windows/macOS real-hardware runs: **未验证** in this headless Linux environment.
