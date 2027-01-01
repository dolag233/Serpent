import { LinkedDirectoryIndex } from '../../linked-directory-index';
import { countLinkedDirectoryAssets, parseLinkedVirtualFolderId } from '../../../shared/linked-folder-tree';
import { hasTable } from '../../lenient-columns';
import { linkedDirectoryIgnored } from '../../linked-directory-visibility';
import { gitignoreMatchesPath } from '../../gitignore';
import { renamePathWithRetry } from '../../windows-fs-retry';
import { normalizeRelativeAssetPath, portablePathIdentity } from '../../library-rules';
import path from 'node:path';
import { pathIsWithin } from '../../path-utils';
import { lstat as lstatAsync } from 'node:fs/promises';
import { databaseBackupPath, databaseBackupTemporaryPath, databasePath, defaultMediaComponentProbe, isMissingPathError, normalizeWatcherRelativePath, realDirectoryExists, realFileExists, sourceIdentityKey } from '../infra/process-and-fs-runtime';
import { closeIgnoringFailure, openConfiguredDatabase } from '../infra/database-migrations';
import { type BigIntStats, existsSync, lstatSync, mkdirSync, realpathSync, renameSync, rmSync, type Stats, statSync, utimesSync } from 'node:fs';
import { type AssetObserverEvent, type AssetsChangedEvent, DATABASE_BACKUP_INTERVAL_MS, type DatabaseConnection, DEFAULT_ASSET_OBSERVER_FACTORY, DEFAULT_DEBOUNCE_SCHEDULER, type DiscoveredSourceEntry, type ImportFailurePoint, LibraryServiceError, type LinkedWatcherChanges, MAX_LINKED_WATCHER_CHANGED_FILES, type MediaAutoRepairComponent, type OpenLibrary, type OpenReconciliationTask, type RefreshManagedAssetsDiscovery, SimulatedCrashError, type SpawnResult, type TransferCancelState, UUID, type WatchRefreshState } from '../infra/domain-models-and-errors';
import { constrainFfmpegDecoderArgs } from '../infra/media-and-url-utils';
import { estimateMediaNativeMemoryBytes, mediaNativeMemoryBudget, type MediaNativeMemoryEstimate } from '../../media-memory-budget';
import { asMediaResourceExhaustedError, mediaResourceFailureFromSpawnResult } from '../../media-resource-guard';
import { mediaFfmpegConcurrencyLimit, systemAvailablePhysicalMemoryBytes } from '../../media-memory-concurrency';
import { literalOiioArgs } from '../../oiio-invocation';
import type { AssetImportedSource } from '../../../shared/protocol/responses';
import type { LibraryServiceHost } from '../service-host';

export interface WatcherBackupPublic {
  noteInteractiveActivity(libraryId: string, idleMs?: number): void;
  shouldAutoAnalyzeAsset(libraryId: string, assetId: string): boolean;
  notifyWatcherDiscoveredAssets(libraryId: string, items: ReadonlyArray<{ assetId: string; linkedFolderId?: string }>): void;
  createDatabaseBackup(libraryId: string): Promise<boolean>;
  ensureVerifiedDestructiveBackup(libraryId: string): Promise<boolean>;
  reportDiagnostic(scope: string, error: unknown, context?: Record<string, unknown>): void;
}

export interface WatcherBackupInternal {
  linkedDirectoryIndex(openLibrary: OpenLibrary): LinkedDirectoryIndex;
  countLinkedAssets(paths: string[]): ReturnType<typeof countLinkedDirectoryAssets>;
  linkedFolderIgnored(openLibrary: OpenLibrary, rootId: string): (relativePath: string) => boolean;
  suppressAutoAnalysisForAssets(libraryId: string, assetIds: readonly string[]): void;
  invalidateArtifactPathCache(libraryId: string): void;
  withSyncReplay<T>(fn: () => T): T;
  emitClientAssetsChanged(libraryId: string, changedCount: number, nativeDragPathsChanged?: boolean): void;
  emitAssetsChanged(libraryId: string, changedCount: number, source: NonNullable<AssetsChangedEvent['source']>, nativeDragPathsChanged?: boolean, arrivals?: AssetsChangedEvent['arrivals'], folderCountDeltas?: AssetsChangedEvent['folderCountDeltas']): void;
  normalizeImportedTargetFolderId(targetFolderId?: string): string | undefined;
  emitAssetsImported(libraryId: string, assetIds: readonly string[], source: AssetImportedSource, targetFolderId?: string): void;
  emitDiscoveredAssetsImported(libraryId: string, items: ReadonlyArray<{ assetId: string; linkedFolderId?: string }>, source: AssetImportedSource): void;
  noteClientFilesystemMutation(): void;
  renamePathWithWindowsRetry(sourcePath: string, destinationPath: string): void;
  errnoCodeForLog(error: unknown): string | undefined;
  shouldEmitWatcherAssetChange(): boolean;
  refreshManagedAssetsOnOpen(libraryId: string, task: OpenReconciliationTask, diagnosticScope?: string): Promise<void>;
  refreshLinkedWatcherFileChanges(task: OpenReconciliationTask, pathsByFolder: Map<string, Set<string>>): Promise<{
    changedCount: number;
    inspectedPathCount: number;
    missingCount: number;
  } | null>;
  reconcileMovedLinkedAssets(openLibrary: OpenLibrary, discovery: RefreshManagedAssetsDiscovery, linkedFolderIds?: RefreshManagedAssetsDiscovery['scopedLinkedFolderIds']): void;
  restoreManagedAssetTimestamps(libraryPath: string): void;
  watchNotifyNow(): number;
  createConsistentDatabaseSnapshot(connection: DatabaseConnection, destinationPath: string, cancelState: TransferCancelState): Promise<void>;
  databaseBackupNow(): number;
  createDatabaseBackupForOpenLibrary(openLibrary: OpenLibrary, reason: 'open' | 'close' | 'destructive' | 'periodic', force?: boolean, options?: { maxDurationMs?: number }): Promise<boolean>;
  armDatabaseBackupTimer(openLibrary: OpenLibrary): void;
  sampleDatabaseBackupWitness(openLibrary: OpenLibrary): {
    changeSequence: number;
    browseChangeSequence: number;
    dataVersion: number;
    totalChanges: number;
    dbSize: number;
    dbMtimeMs: number;
    walSize: number;
    walMtimeMs: number;
  } | undefined;
  sameDatabaseBackupWitness(left: NonNullable<ReturnType<LibraryServiceHost['sampleDatabaseBackupWitness']>>, right: NonNullable<ReturnType<LibraryServiceHost['sampleDatabaseBackupWitness']>>): boolean;
  mediaComponentAvailable(component: MediaAutoRepairComponent): boolean;
  runFfmpeg(command: string, args: string[], options?: {
      timeoutMs?: number;
      signal?: AbortSignal;
      memory?: Omit<MediaNativeMemoryEstimate, 'decoder'>;
    }): Promise<SpawnResult>;
  runOiio(command: string, args: string[], options?: {
      timeoutMs?: number;
      signal?: AbortSignal;
      memory?: Omit<MediaNativeMemoryEstimate, 'decoder'>;
    }): Promise<SpawnResult>;
  diagnose(scope: string, error: unknown, context?: Record<string, unknown>): void;
  availablePhysicalMemoryBytes(): number | undefined;
  failAt(point: ImportFailurePoint): void;
  startAssetWatcher(openLibrary: OpenLibrary): void;
  networkScanIntervalMs(): number;
  startNetworkScan(libraryId: string): void;
  scheduleNetworkScan(libraryId: string, delayMs: number): void;
  scheduleAssetRefresh(libraryId: string): void;
  scheduleWatcherRefresh(libraryId: string, diagnosticContext: Record<string, unknown>, reason?: 'watcher' | 'network', linkedChanges?: LinkedWatcherChanges): void;
  finishWatcherRefresh(libraryId: string, state: WatchRefreshState): void;
  runWatcherReconciliation(libraryId: string, reason?: 'watcher' | 'network', triggerScope?: string, linkedFolderIds?: string[], linkedFilePathsByFolder?: Map<string, Set<string>>): Promise<void>;
  stopAssetWatcher(libraryId: string): void;
  linkedWatchKey(libraryId: string, folderId: string): string;
  startLinkedWatcher(openLibrary: OpenLibrary, folder: { folder_id: string; absolute_root_path: string }): void;
  scheduleLinkedRefresh(libraryId: string, folderId: string, event?: AssetObserverEvent): void;
  stopLinkedWatcher(libraryId: string, folderId: string): void;
  reconcileLinkedWatchers(openLibrary: OpenLibrary): void;
  stopLinkedWatchers(libraryId: string): void;
  assertSafeOperationsRoot(libraryPath: string): string;
  assertSafeOperationPath(operationPath: string): void;
}

export const watcherBackupDomain: WatcherBackupPublic & WatcherBackupInternal & ThisType<LibraryServiceHost> = {
  linkedDirectoryIndex(this: LibraryServiceHost, openLibrary: OpenLibrary): LinkedDirectoryIndex {
    let index = this.linkedDirectoryIndexes.get(openLibrary);
    if (!index) {
      index = new LinkedDirectoryIndex(() => openLibrary.connection);
      this.linkedDirectoryIndexes.set(openLibrary, index);
    }
    return index;
  },

  countLinkedAssets(this: LibraryServiceHost, paths: string[]): ReturnType<typeof countLinkedDirectoryAssets> {
    let counts = this.linkedAssetCounts.get(paths);
    if (!counts) {
      counts = countLinkedDirectoryAssets(paths);
      this.linkedAssetCounts.set(paths, counts);
    }
    return counts;
  },

  linkedFolderIgnored(this: LibraryServiceHost, openLibrary: OpenLibrary, rootId: string): (relativePath: string) => boolean {
    const rows = hasTable(openLibrary.connection, 'explicit_ignored_paths')
      ? openLibrary.connection.prepare(`
          SELECT relative_path FROM explicit_ignored_paths
           WHERE location_kind = 'linked' AND linked_folder_id = ? AND path_kind = 'folder'
        `).all(rootId) as Array<{ relative_path: string }>
      : [];
    return linkedDirectoryIgnored(rows.map((row) => row.relative_path), (relativePath) =>
      gitignoreMatchesPath(openLibrary.gitignoreMatcher, relativePath, 'folder', 'linked'),
    );
  },

  noteInteractiveActivity(this: LibraryServiceHost, libraryId: string, idleMs = 1_000): void {
    this.interactiveIdleUntilByLibrary.set(
      libraryId,
      Math.max(
        this.interactiveIdleUntilByLibrary.get(libraryId) ?? 0,
        Date.now() + idleMs,
      ),
    );
  },

  /**
   * Mark imported assets as preview-only. This is deliberately kept in the
   * Worker rather than sent through Main so a large Eagle import does not
   * materialize thousands of asset ids in the renderer process.
   */
    suppressAutoAnalysisForAssets(this: LibraryServiceHost, 
    libraryId: string,
    assetIds: readonly string[],
  ): void {
    if (assetIds.length === 0) return;
    const openLibrary = this.requireOpenLibrary(libraryId);
    const uniqueAssetIds = [...new Set(assetIds)];
    const now = new Date().toISOString();
    const insert = openLibrary.connection.prepare(
      `INSERT OR IGNORE INTO asset_auto_analysis_suppression
         (asset_id, reason, created_at)
       VALUES (?, 'external-library-import', ?)`,
    );
    openLibrary.connection.transaction(() => {
      for (const assetId of uniqueAssetIds) insert.run(assetId, now);
    })();
    const suppressed = this.autoAnalysisSuppressedAssetIds.get(libraryId) ?? new Set<string>();
    for (const assetId of uniqueAssetIds) suppressed.add(assetId);
    this.autoAnalysisSuppressedAssetIds.set(libraryId, suppressed);
  },

  /** Used by the media queue at the visual-input boundary. */
    shouldAutoAnalyzeAsset(this: LibraryServiceHost, libraryId: string, assetId: string): boolean {
    const cached = this.autoAnalysisSuppressedAssetIds.get(libraryId);
    if (cached?.has(assetId)) return false;
    const openLibrary = this.requireOpenLibrary(libraryId);
    const suppressed = openLibrary.connection
      .prepare('SELECT 1 FROM asset_auto_analysis_suppression WHERE asset_id = ? LIMIT 1')
      .get(assetId);
    if (suppressed !== undefined) {
      const next = cached ?? new Set<string>();
      next.add(assetId);
      this.autoAnalysisSuppressedAssetIds.set(libraryId, next);
      return false;
    }
    return true;
  },

  invalidateArtifactPathCache(this: LibraryServiceHost, libraryId: string): void {
    const prefix = `${libraryId}\u0000`;
    for (const key of this.artifactPathCache.keys()) {
      if (key.startsWith(prefix)) this.artifactPathCache.delete(key);
    }
  },

  withSyncReplay<T>(this: LibraryServiceHost, fn: () => T): T {
    this.syncReplayDepth += 1;
    try {
      return fn();
    } finally {
      this.syncReplayDepth -= 1;
    }
  },

  emitClientAssetsChanged(this: LibraryServiceHost, libraryId: string, changedCount: number, nativeDragPathsChanged = false): void {
    this.emitAssetsChanged(libraryId, changedCount, 'client', nativeDragPathsChanged);
  },

  /**
   * 用户手势发 `client`；同步回放中的 `client` 改成 `sync`，让 Renderer
   * 刷新文件夹树/画布，同时让自动同步调度器忽略，避免回放死循环。
   */
    emitAssetsChanged(this: LibraryServiceHost, 
    libraryId: string,
    changedCount: number,
    source: NonNullable<AssetsChangedEvent['source']>,
    nativeDragPathsChanged = false,
    arrivals?: AssetsChangedEvent['arrivals'],
    folderCountDeltas?: AssetsChangedEvent['folderCountDeltas'],
  ): void {
    if (changedCount <= 0) return;
    this.options.onAssetsChanged?.({
      type: 'asset.changed',
      libraryId,
      changedCount,
      missingCount: 0,
      source: this.syncReplayDepth > 0 && source === 'client' ? 'sync' : source,
      ...(arrivals && !this.syncReplayDepth ? { arrivals } : {}),
      ...(folderCountDeltas?.length ? { folderCountDeltas } : {}),
      ...(nativeDragPathsChanged ? { nativeDragPathsChanged: true } : {}),
    });
  },

  normalizeImportedTargetFolderId(this: LibraryServiceHost, targetFolderId?: string): string | undefined {
    if (!targetFolderId) return undefined;
    const virtual = parseLinkedVirtualFolderId(targetFolderId);
    return virtual ? virtual.linkedFolderId : targetFolderId;
  },

  emitAssetsImported(this: LibraryServiceHost, 
    libraryId: string,
    assetIds: readonly string[],
    source: AssetImportedSource,
    targetFolderId?: string,
  ): void {
    if (assetIds.length === 0 || this.syncReplayDepth > 0) return;
    const unique = [...new Set(assetIds)];
    const normalizedFolderId = this.normalizeImportedTargetFolderId(targetFolderId);
    for (let offset = 0; offset < unique.length; offset += 500) {
      this.options.onAssetsImported?.({
        type: 'asset.imported',
        libraryId,
        assetIds: unique.slice(offset, offset + 500),
        source,
        ...(normalizedFolderId ? { targetFolderId: normalizedFolderId } : {}),
      });
    }
  },

  emitDiscoveredAssetsImported(this: LibraryServiceHost, 
    libraryId: string,
    items: ReadonlyArray<{ assetId: string; linkedFolderId?: string }>,
    source: AssetImportedSource,
  ): void {
    if (items.length === 0) return;
    const grouped = new Map<string, string[]>();
    for (const item of items) {
      const key = item.linkedFolderId ?? '';
      const bucket = grouped.get(key);
      if (bucket) bucket.push(item.assetId);
      else grouped.set(key, [item.assetId]);
    }
    for (const [linkedFolderId, assetIds] of grouped) {
      this.emitAssetsImported(libraryId, assetIds, source, linkedFolderId || undefined);
    }
  },

  notifyWatcherDiscoveredAssets(this: LibraryServiceHost, 
    libraryId: string,
    items: ReadonlyArray<{ assetId: string; linkedFolderId?: string }>,
  ): void {
    if (items.length === 0 || !this.shouldEmitWatcherAssetChange()) return;
    this.emitDiscoveredAssetsImported(libraryId, items, 'watcher');
  },

  noteClientFilesystemMutation(this: LibraryServiceHost): void {
    const debounceMs = this.options.debounceMs ?? 250;
    this.suppressWatcherNotifyUntilMs = Math.max(
      this.suppressWatcherNotifyUntilMs,
      this.watchNotifyNow() + debounceMs * 6,
    );
  },

  renamePathWithWindowsRetry(this: LibraryServiceHost, sourcePath: string, destinationPath: string): void {
    renamePathWithRetry(sourcePath, destinationPath, {
      ...(this.options.renamePath ? { renameFn: this.options.renamePath } : {}),
      ...(this.options.fsRetryWaitFn ? { waitFn: this.options.fsRetryWaitFn } : {}),
    });
  },

  errnoCodeForLog(this: LibraryServiceHost, error: unknown): string | undefined {
    return typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
      ? error.code
      : undefined;
  },

  shouldEmitWatcherAssetChange(this: LibraryServiceHost): boolean {
    return this.watchNotifyNow() >= this.suppressWatcherNotifyUntilMs;
  },

  /**
   * Reconcile disk changes that happened while the app was closed. Existing
   * assets are processed in small transactions so a large NAS/library scan
   * cannot monopolize the Worker event loop. Discovery of new files remains a
   * final pass, preserving normal refresh semantics without holding the
   * connection in one long transaction.
   * Serpent-4bdd26 收编 codex/large-library-performance@15f3325c。
   */
    async refreshManagedAssetsOnOpen(this: LibraryServiceHost, 
    libraryId: string,
    task: OpenReconciliationTask,
    diagnosticScope = 'open.refresh-managed-assets',
  ): Promise<void> {
    // 分阶段计时（SERPENT_REFRESH_STAGE_LOG=1）：打开路径里整段对账会堵住 Worker
    // 事件循环数秒（SMB 库实测 7.3 s），必须能区分是「枚举」「指纹」还是「应用批次」。
    const stageLog = process.env.SERPENT_REFRESH_STAGE_LOG === '1';
    let stageMarkAt = performance.now();
    const markRefreshStage = (stage: string, details?: Record<string, unknown>): void => {
      if (!stageLog) return;
      const now = performance.now();
      console.error(JSON.stringify({
        scope: 'open.refresh-managed-assets.stage',
        libraryId,
        generation: task.generation,
        reason: task.reason,
        triggerScope: task.triggerScope ?? diagnosticScope,
        diagnosticScope,
        stage,
        durationMs: Math.round((now - stageMarkAt) * 100) / 100,
        ...details,
      }));
      stageMarkAt = now;
    };
    try {
      this.assertReconciliationActive(task);
      const openLibrary = this.openById.get(libraryId);
      if (!openLibrary || openLibrary.readOnly) return;
      const linkedFolderIds = task.reason === 'watcher' && task.linkedFolderIds?.length
        ? [...new Set(task.linkedFolderIds)]
        : undefined;
      const linkedFolderIdScope = linkedFolderIds === undefined
        ? undefined
        : new Set(linkedFolderIds);
      if (task.reason === 'watcher' && task.linkedFilePathsByFolder !== undefined) {
        const pathCount = [...task.linkedFilePathsByFolder.values()]
          .reduce((total, paths) => total + paths.size, 0);
        const changedPathRefresh = await this.refreshLinkedWatcherFileChanges(
          task,
          task.linkedFilePathsByFolder,
        );
        if (changedPathRefresh !== null) {
          markRefreshStage('linked-file-changes', {
            requestedLinkedFolderCount: task.linkedFilePathsByFolder.size,
            changedPathCount: pathCount,
            inspectedPathCount: changedPathRefresh.inspectedPathCount,
            changedCount: changedPathRefresh.changedCount,
            missingCount: changedPathRefresh.missingCount,
          });
          if (changedPathRefresh.changedCount > 0 && this.shouldEmitWatcherAssetChange()) {
            this.options.onAssetsChanged?.({
              type: 'asset.changed',
              libraryId,
              changedCount: changedPathRefresh.changedCount,
              missingCount: changedPathRefresh.missingCount,
              source: 'watcher',
            });
          }
          return;
        }
        markRefreshStage('linked-file-fallback', {
          requestedLinkedFolderCount: task.linkedFilePathsByFolder.size,
          changedPathCount: pathCount,
        });
      }
      const linkedFolderFilter = linkedFolderIds === undefined
        ? ''
        : ` AND a.linked_folder_id IN (${linkedFolderIds.map(() => '?').join(',')})`;
      const existingAssets = (openLibrary.connection
        .prepare(
          `SELECT a.asset_id, a.location_kind, a.linked_folder_id, a.relative_file_path,
                  r.byte_size, r.modified_at
             FROM assets a
             LEFT JOIN revisions r ON r.revision_id = a.current_revision_id
            WHERE a.deleted_at IS NULL
              AND ${this.explicitIgnoreSql(openLibrary.connection, 'a')}
              ${linkedFolderFilter}
            ORDER BY a.relative_file_path`,
        )
        .all(...(linkedFolderIds ?? [])) as Array<{
          asset_id: string;
          location_kind: 'managed' | 'linked';
          linked_folder_id: string | null;
          relative_file_path: string;
          byte_size: number | null;
          modified_at: string | null;
        }>);

      // One async filesystem walk supplies both the existing-asset snapshot
      // and the new-file discovery set. The old implementation first lstat'ed
      // every existing row, then walked the same tree again to find new files;
      // on a 20k library that doubled NAS metadata traffic and forced hundreds
      // of synchronous DB batches.
      this.assertReconciliationActive(task);
      markRefreshStage('existing-snapshot');
      const discovery = await this.collectManagedAssetDiscoveryAsync(
        task,
        linkedFolderIds === undefined ? undefined : { linkedFolderIds },
      );
      this.assertReconciliationActive(task);
      const linkedEntryCount = [...discovery.linkedEntriesByFolder.values()]
        .reduce((total, entries) => total + entries.length, 0);
      markRefreshStage('discovery-walk', {
        requestedLinkedFolderCount: linkedFolderIdScope?.size ?? null,
        scannedLinkedFolderCount: discovery.linkedEntriesByFolder.size,
        linkedEntryCount,
        managedEntryCount: discovery.managedEntries.length,
      });
      if (task.reason === 'watcher' || task.reason === 'network') {
        await this.waitForStableWatcherDiscovery(task, discovery, existingAssets);
        this.assertReconciliationActive(task);
      }
      this.reconcileMovedLinkedAssets(openLibrary, discovery, linkedFolderIdScope);
      const networkFingerprint = task.reason === 'network' && openLibrary.summary.networkStorage
        ? this.networkDiscoveryFingerprint(discovery)
        : undefined;
      const networkScan = this.networkScanByLibrary.get(libraryId);
      if (
        task.reason === 'network'
        && networkFingerprint !== undefined
        && networkScan?.fingerprint === networkFingerprint
      ) {
        // The remote tree is unchanged since the last completed checkpoint.
        // Do not repeat SQLite comparison, revision hashing, or artifact
        // admission merely because the low-frequency timer fired.
        return;
      }
      await this.prepareOpenReconciliationFingerprints(task, discovery, existingAssets);
      this.assertReconciliationActive(task);
      markRefreshStage('prepare-fingerprints');
      const discoveredManagedPaths = new Set(
        discovery.managedEntries.map((entry) => portablePathIdentity(entry.relativePath)),
      );
      const discoveredLinkedPaths = new Map(
        [...discovery.linkedEntriesByFolder].map(([folderId, entries]) => [
          folderId,
          new Set(entries.map((entry) => portablePathIdentity(entry.relativePath))),
        ]),
      );
      const discoveredLinkedAssetIds = new Set(
        [...discovery.linkedEntriesByFolder.values()]
          .flat()
          .flatMap((entry) => entry.assetId === undefined ? [] : [entry.assetId]),
      );
      const staleExistingAssetIds = existingAssets
        .filter((asset) => {
          if (asset.location_kind === 'linked' && discoveredLinkedAssetIds.has(asset.asset_id)) {
            return false;
          }
          if (asset.location_kind === 'managed') {
            return !discoveredManagedPaths.has(portablePathIdentity(asset.relative_file_path));
          }
          const linkedPaths = discoveredLinkedPaths.get(asset.linked_folder_id ?? '');
          // An offline linked root is not scanned and must not be converted to
          // missing merely because the NAS is temporarily unavailable.
          return linkedPaths !== undefined
            && !linkedPaths.has(portablePathIdentity(asset.relative_file_path));
        })
        .map((asset) => asset.asset_id);
      let changedCount = 0;
      let missingCount = 0;
      // Missing rows are the only remaining fallback-lstat path. It is usually
      // a tiny set; keep it small on network libraries because a missing NAS
      // entry can still spend a full timeout in the OS path resolver.
      const missingBatchSize = openLibrary.summary.networkStorage ? 1 : 32;
      for (let offset = 0; offset < staleExistingAssetIds.length; offset += missingBatchSize) {
        this.assertReconciliationActive(task);
        const refresh = this.refreshManagedAssets(libraryId, {
          assetIds: staleExistingAssetIds.slice(offset, offset + missingBatchSize),
          discoverSources: false,
        });
        changedCount += refresh.changedCount;
        missingCount += refresh.missingCount;
        await this.yieldReconciliation(task);
      }

      // Discovery is separate from SQLite writes. The async scanner yielded as
      // it walked the tree; now commit its entries in short transactions while
      // reusing the same existing-identity maps for every batch.
      this.assertReconciliationActive(task);
      markRefreshStage('stale-missing-batches');
      const discovered = await this.applyDiscoveredAssetsInBatches(task, discovery);
      changedCount += discovered.changedCount;
      missingCount += discovered.missingCount;
      markRefreshStage('apply-discovered-batches');
      if (changedCount > 0 && this.shouldEmitWatcherAssetChange()) {
        this.options.onAssetsChanged?.({
          type: 'asset.changed',
          libraryId,
          changedCount,
          missingCount,
          source: 'watcher',
        });
        if ((task.reason === 'watcher' || task.reason === 'network') && discovered.importedAssets.length > 0) {
          this.emitDiscoveredAssetsImported(libraryId, discovered.importedAssets, 'watcher');
        }
      }
      if (networkFingerprint !== undefined && networkScan) {
        networkScan.fingerprint = networkFingerprint;
      }
    } catch (error) {
      if (task.controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) return;
      this.diagnose(
        task.reason === 'network' ? 'network-scan.offline' : diagnosticScope,
        error,
        { libraryId },
      );
    }
  },

  async refreshLinkedWatcherFileChanges(this: LibraryServiceHost, 
    task: OpenReconciliationTask,
    pathsByFolder: Map<string, Set<string>>,
  ): Promise<{
    changedCount: number;
    inspectedPathCount: number;
    missingCount: number;
  } | null> {
    const openLibrary = task.openLibrary;
    const linkedEntriesByFolder = new Map<string, DiscoveredSourceEntry[]>();
    const existingLinkedAssetIdsByFolder = new Map<string, Map<string, string>>();
    const existingAssets: Array<{
      asset_id: string;
      location_kind: 'linked';
      linked_folder_id: string;
      relative_file_path: string;
      byte_size: number | null;
      modified_at: string | null;
    }> = [];
    const missingAssetIds: string[] = [];
    let inspectedPathCount = 0;

    if (pathsByFolder.size === 0) return null;
    for (const [folderId, relativePaths] of pathsByFolder) {
      this.assertReconciliationActive(task);
      this.reconcileLinkedFolderStatuses(openLibrary, new Set([folderId]));
      const folder = openLibrary.connection
        .prepare('SELECT absolute_root_path, status FROM linked_folders WHERE library_id = ? AND folder_id = ?')
        .get(task.libraryId, folderId) as {
          absolute_root_path: string;
          status: 'available' | 'offline';
        } | undefined;
      if (!folder || folder.status !== 'available' || this.linkedRootIsGone(folder.absolute_root_path)) {
        return null;
      }
      const rules = this.getLinkedFolderRules({ libraryId: task.libraryId, folderId });
      const entries: DiscoveredSourceEntry[] = [];
      const existingByIdentity = new Map<string, string>();

      for (const relativePath of relativePaths) {
        this.assertReconciliationActive(task);
        let normalizedPath: string;
        try {
          normalizedPath = normalizeRelativeAssetPath(relativePath);
        } catch {
          return null;
        }
        const absolutePath = path.resolve(folder.absolute_root_path, ...normalizedPath.split('/'));
        if (!pathIsWithin(folder.absolute_root_path, absolutePath)) return null;
        const pathIdentity = portablePathIdentity(normalizedPath);
        const existing = openLibrary.connection
          .prepare(
            `SELECT a.asset_id, a.relative_file_path, r.byte_size, r.modified_at
               FROM assets a
               LEFT JOIN revisions r ON r.revision_id = a.current_revision_id
              WHERE a.deleted_at IS NULL
                AND a.location_kind = 'linked'
                AND a.linked_folder_id = ?
                AND a.path_identity = ?
              LIMIT 1`,
          )
          .get(folderId, pathIdentity) as {
            asset_id: string;
            relative_file_path: string;
            byte_size: number | null;
            modified_at: string | null;
          } | undefined;

        let stat: Stats | BigIntStats;
        try {
          stat = await lstatAsync(absolutePath, { bigint: true });
        } catch (error) {
          if (!isMissingPathError(error)) return null;
          if (existing) missingAssetIds.push(existing.asset_id);
          inspectedPathCount += 1;
          continue;
        }
        if (stat.isSymbolicLink() || !stat.isFile() || !existing) return null;
        if (
          this.isExplicitlyIgnored(openLibrary, 'linked', folderId, normalizedPath, 'asset')
          || this.linkedPathIsIgnored(normalizedPath, rules)
        ) {
          // Ignore-rule changes and newly ignored sources need the ordinary
          // snapshot path so availability is reconciled with the same rules as
          // a complete linked-root pass.
          return null;
        }

        const byteSize = Number(stat.size);
        if (!Number.isSafeInteger(byteSize)) return null;
        const entry: DiscoveredSourceEntry = {
          relativePath: normalizedPath,
          byteSize,
          modifiedAt: new Date(Number(stat.mtimeMs)).toISOString(),
          originalFilename: path.posix.basename(normalizedPath),
          sourceDevice: String(stat.dev),
          sourceInode: String(stat.ino),
          assetId: existing.asset_id,
        };
        entries.push(entry);
        existingByIdentity.set(pathIdentity, existing.asset_id);
        existingAssets.push({
          asset_id: existing.asset_id,
          location_kind: 'linked',
          linked_folder_id: folderId,
          relative_file_path: existing.relative_file_path,
          byte_size: existing.byte_size,
          modified_at: existing.modified_at,
        });
        inspectedPathCount += 1;
      }

      if (entries.length > 0) linkedEntriesByFolder.set(folderId, entries);
      if (existingByIdentity.size > 0) {
        existingLinkedAssetIdsByFolder.set(folderId, existingByIdentity);
      }
      await this.yieldReconciliation(task);
    }

    let changedCount = 0;
    let missingCount = 0;
    const missingBatchSize = openLibrary.summary.networkStorage ? 16 : 64;
    for (let offset = 0; offset < missingAssetIds.length; offset += missingBatchSize) {
      this.assertReconciliationActive(task);
      const result = this.refreshManagedAssets(task.libraryId, {
        assetIds: missingAssetIds.slice(offset, offset + missingBatchSize),
        discoverSources: false,
      });
      changedCount += result.changedCount;
      missingCount += result.missingCount;
      await this.yieldReconciliation(task);
    }

    if (linkedEntriesByFolder.size > 0) {
      const discovery: RefreshManagedAssetsDiscovery = {
        linkedEntriesByFolder,
        managedEntries: [],
        scopedLinkedFolderIds: new Set(pathsByFolder.keys()),
        existingLinkedAssetIdsByFolder,
        existingManagedAssetIdsByIdentity: new Map(),
        movedLinkedAssetsReconciled: true,
      };
      await this.waitForStableWatcherDiscovery(task, discovery, existingAssets);
      await this.prepareOpenReconciliationFingerprints(task, discovery, existingAssets);
      const result = await this.applyDiscoveredAssetsInBatches(task, discovery);
      changedCount += result.changedCount;
      missingCount += result.missingCount;
    }

    return { changedCount, inspectedPathCount, missingCount };
  },

  /**
   * Relative paths identify catalog locations, not linked source files. A
   * same-volume move keeps the source device/inode, so claim an unclaimed new
   * path for the old asset before stale rows are marked missing. Ambiguous or
   * unavailable identities are deliberately left as missing + new: guessing
   * would silently attach the wrong file to the user's metadata.
   */
    reconcileMovedLinkedAssets(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    discovery: RefreshManagedAssetsDiscovery,
    linkedFolderIds = discovery.scopedLinkedFolderIds,
  ): void {
    if (discovery.movedLinkedAssetsReconciled) return;
    const scopedLinkedFolderIds = linkedFolderIds?.size
      ? [...linkedFolderIds]
      : undefined;
    const rows = openLibrary.connection
      .prepare(
        `SELECT asset_id, linked_folder_id, source_device, source_inode
           FROM assets
          WHERE location_kind = 'linked' AND deleted_at IS NULL
            ${scopedLinkedFolderIds === undefined
              ? ''
              : `AND linked_folder_id IN (${scopedLinkedFolderIds.map(() => '?').join(',')})`}`,
      )
      .all(...(scopedLinkedFolderIds ?? [])) as Array<{
        asset_id: string;
        linked_folder_id: string;
        source_device: string | null;
        source_inode: string | null;
      }>;
    const sourceAssetByIdentity = new Map<string, string | null>();
    for (const row of rows) {
      const sourceIdentity = sourceIdentityKey(row.source_device, row.source_inode);
      const identity = sourceIdentity === undefined
        ? undefined
        : `${row.linked_folder_id}\u0000${sourceIdentity}`;
      if (!identity) continue;
      if (!sourceAssetByIdentity.has(identity)) {
        sourceAssetByIdentity.set(identity, row.asset_id);
      } else {
        // Duplicate identities are not safe to reconcile automatically. This
        // can happen on filesystems that report a zero/unstable inode; keep
        // the key explicitly ambiguous instead of letting insertion order win.
        sourceAssetByIdentity.set(identity, null);
      }
    }

    for (const [folderId, entries] of discovery.linkedEntriesByFolder) {
      const existingByPath = discovery.existingLinkedAssetIdsByFolder?.get(folderId)
        ?? new Map(
          (openLibrary.connection
            .prepare('SELECT asset_id, path_identity FROM assets WHERE linked_folder_id = ?')
            .all(folderId) as Array<{ asset_id: string; path_identity: string }>)
            .map((row) => [row.path_identity, row.asset_id] as const),
        );
      discovery.existingLinkedAssetIdsByFolder ??= new Map();
      discovery.existingLinkedAssetIdsByFolder.set(folderId, existingByPath);
      const claimedAssetIds = new Set(
        entries.flatMap((entry) => entry.assetId === undefined ? [] : [entry.assetId]),
      );
      for (const entry of entries) {
        if (entry.assetId !== undefined) continue;
        const sourceIdentity = sourceIdentityKey(entry.sourceDevice, entry.sourceInode);
        const identity = sourceIdentity === undefined
          ? undefined
          : `${folderId}\u0000${sourceIdentity}`;
        if (!identity) continue;
        const assetId = sourceAssetByIdentity.get(identity);
        if (assetId === undefined || assetId === null || claimedAssetIds.has(assetId)) continue;
        const pathIdentity = portablePathIdentity(entry.relativePath);
        if (existingByPath.has(pathIdentity)) continue;
        entry.assetId = assetId;
        existingByPath.set(pathIdentity, assetId);
        claimedAssetIds.add(assetId);
        this.diagnose('linked-folder.sync.asset-moved', 'External file moved within the linked root; asset reconciled to new path', {
          libraryId: openLibrary.summary.libraryId,
          assetId,
          linkedFolderId: folderId,
          newRelativePath: entry.relativePath,
        });
      }
    }
    discovery.movedLinkedAssetsReconciled = true;
  },

  /**
   * Restore the source timestamps recorded by an exported library before it is
   * opened on another platform. ZIP entries do not carry a timezone and the
   * streaming extractor intentionally writes new files without trusting the
   * archive timestamp. If we leave those files with the extraction time,
   * `refreshManagedAssetsOnOpen` treats every asset as externally edited,
   * invalidates its ready derived artifacts, and queues a new decode wave.
   * That is especially visible when a macOS library is imported on Windows.
   * Only same-size, non-symlink managed files are adjusted; a content mismatch
   * remains an external change and is handled by the normal refresh path.
   */
    restoreManagedAssetTimestamps(this: LibraryServiceHost, libraryPath: string): void {
    const dbPath = databasePath(libraryPath);
    let connection: DatabaseConnection | undefined;
    try {
      connection = openConfiguredDatabase(
        dbPath,
        this.options.sqliteBusyTimeoutMsForTests,
        { readonly: true },
      );
      const rows = connection
        .prepare(
          `SELECT a.relative_file_path, r.byte_size, r.modified_at
             FROM assets a
             JOIN revisions r ON r.revision_id = a.current_revision_id
            WHERE a.location_kind = 'managed'
              AND a.deleted_at IS NULL`,
        )
        .all() as Array<{
          relative_file_path: string;
          byte_size: number;
          modified_at: string;
        }>;
      const assetsRoot = path.join(libraryPath, 'Assets');
      for (const row of rows) {
        const targetPath = path.resolve(assetsRoot, ...row.relative_file_path.split('/'));
        if (!pathIsWithin(assetsRoot, targetPath)) continue;
        try {
          const stat = lstatSync(targetPath);
          const modifiedAt = Date.parse(row.modified_at);
          if (
            !stat.isFile()
            || stat.isSymbolicLink()
            || stat.size !== row.byte_size
            || !Number.isFinite(modifiedAt)
          ) {
            continue;
          }
          const timestamp = new Date(modifiedAt);
          utimesSync(targetPath, timestamp, timestamp);
        } catch (error) {
          // A single unreadable asset must not make an otherwise valid import
          // fail; refreshManagedAssetsOnOpen will report it as missing.
          this.diagnose('import.restore-asset-timestamp', error, {
            libraryPath,
            relativeFilePath: row.relative_file_path,
          });
        }
      }
    } catch (error) {
      // Timestamp restoration is a compatibility aid, not a validity gate.
      // The normal open/reconcile path remains authoritative if this fails.
      this.diagnose('import.restore-asset-timestamps', error, { libraryPath });
    } finally {
      closeIgnoringFailure(connection);
    }
  },

  /**
   * Clock used to arm/check the client-mutation suppression window. Injectable
   * so watcher tests that drive the debounce scheduler manually can advance
   * time past the suppression instead of relying on wall-clock sleeps.
   */
    watchNotifyNow(this: LibraryServiceHost): number {
    return this.options.watchNotifyClock?.now() ?? Date.now();
  },

  async createConsistentDatabaseSnapshot(this: LibraryServiceHost, 
    connection: DatabaseConnection,
    destinationPath: string,
    cancelState: TransferCancelState,
  ): Promise<void> {
    try {
      await connection.backup(destinationPath, {
        progress: () => {
          if (cancelState.cancelled) throw new LibraryServiceError('CANCELLED');
          return cancelState.backupPageBatch ?? 100;
        },
      });
    } catch (error) {
      try { rmSync(destinationPath, { force: true }); } catch { /* best effort */ }
      try { rmSync(`${destinationPath}-wal`, { force: true }); } catch { /* best effort */ }
      try { rmSync(`${destinationPath}-shm`, { force: true }); } catch { /* best effort */ }
      try { rmSync(`${destinationPath}-journal`, { force: true }); } catch { /* best effort */ }
      if (error instanceof LibraryServiceError) throw error;
      throw new LibraryServiceError('LIBRARY_CORRUPT', { cause: error });
    }

    let verifyConnection: DatabaseConnection | undefined;
    try {
      verifyConnection = openConfiguredDatabase(destinationPath, 5_000, { readonly: true });
      const result = verifyConnection.pragma('quick_check(1)', { simple: true });
      if (result !== 'ok') throw new LibraryServiceError('LIBRARY_CORRUPT');
    } catch (error) {
      try { rmSync(destinationPath, { force: true }); } catch { /* best effort */ }
      if (error instanceof LibraryServiceError) throw error;
      throw new LibraryServiceError('LIBRARY_CORRUPT', { cause: error });
    } finally {
      closeIgnoringFailure(verifyConnection);
      try { rmSync(`${destinationPath}-wal`, { force: true }); } catch { /* best effort */ }
      try { rmSync(`${destinationPath}-shm`, { force: true }); } catch { /* best effort */ }
      try { rmSync(`${destinationPath}-journal`, { force: true }); } catch { /* best effort */ }
    }
  },

  databaseBackupNow(this: LibraryServiceHost): number {
    return this.options.databaseBackupClock?.now() ?? Date.now();
  },

  /**
   * Write one verified online snapshot and rotate it into the two-slot local
   * safety net. The temp file is never considered a backup and is removed on
   * every failure, so a half-written snapshot cannot replace a good slot.
   */
    async createDatabaseBackupForOpenLibrary(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    reason: 'open' | 'close' | 'destructive' | 'periodic',
    force = false,
    options?: { maxDurationMs?: number },
  ): Promise<boolean> {
    if (openLibrary.readOnly) return false;
    const existing = this.databaseBackupInFlight.get(openLibrary.summary.libraryId);
    if (existing) {
      if (!force) {
        if (options?.maxDurationMs !== undefined) {
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            return await Promise.race([
              existing,
              new Promise<boolean>((resolve) => {
                timer = setTimeout(() => resolve(false), Math.max(0, options.maxDurationMs!));
                timer.unref?.();
              }),
            ]);
          } finally {
            if (timer !== undefined) clearTimeout(timer);
          }
        }
        return existing;
      }
      // A maintenance snapshot may have started before the destructive
      // command acquired its writer lease. Wait for it, then take a fresh
      // snapshot under that lease; joining the old task would be stale.
      await existing;
      return this.createDatabaseBackupForOpenLibrary(openLibrary, reason, force, options);
    }

    const backup1 = databaseBackupPath(openLibrary.summary.libraryPath, 1);
    if (!force && realFileExists(backup1)) {
      if (openLibrary.lastVerifiedBackup) {
        try {
          const stat = statSync(backup1);
          const current = this.sampleDatabaseBackupWitness(openLibrary);
          if (
            current
            && stat.size === openLibrary.lastVerifiedBackup.backupSize
            && stat.mtimeMs === openLibrary.lastVerifiedBackup.backupMtimeMs
            && this.sameDatabaseBackupWitness(current, openLibrary.lastVerifiedBackup)
          ) {
            return false;
          }
        } catch {
          // Fall through to age check or fresh snapshot.
        }
      }
      try {
        const age = this.databaseBackupNow() - statSync(backup1).mtimeMs;
        if (age >= 0 && age < DATABASE_BACKUP_INTERVAL_MS) return false;
      } catch {
        // A disappearing or unreadable slot is handled by a fresh snapshot.
      }
    }

    const task = (async () => {
      const backupDirectory = path.dirname(backup1);
      const temporaryPath = databaseBackupTemporaryPath(openLibrary.summary.libraryPath);
      const cancelState: TransferCancelState = {
        cancelled: false,
        // Open/periodic snapshots are maintenance work. Keep each native
        // backup transfer below the event-loop budget. Destructive and close
        // snapshots use bounded 16 MiB (4096-page) batches to avoid thousands
        // of 100-page turns on large libraries while still yielding between
        // transfers.
        ...(reason === 'open' || reason === 'periodic'
          ? { backupPageBatch: 1 }
          : reason === 'destructive' || reason === 'close'
            ? { backupPageBatch: 4096 }
            : {}),
      };
      const deadlineTimer = options?.maxDurationMs !== undefined
        ? setTimeout(() => {
            cancelState.cancelled = true;
          }, Math.max(0, options.maxDurationMs))
        : undefined;
      deadlineTimer?.unref?.();
      try {
        const witnessBefore = this.sampleDatabaseBackupWitness(openLibrary);
        mkdirSync(backupDirectory, { recursive: true });
        await this.createConsistentDatabaseSnapshot(
          openLibrary.connection,
          temporaryPath,
          cancelState,
        );

        const backup2 = databaseBackupPath(openLibrary.summary.libraryPath, 2);
        if (existsSync(backup2)) rmSync(backup2, { force: true });
        if (existsSync(backup1)) renameSync(backup1, backup2);
        renameSync(temporaryPath, backup1);
        try {
          const stat = statSync(backup1);
          const witnessAfter = this.sampleDatabaseBackupWitness(openLibrary);
          if (
            witnessBefore
            && witnessAfter
            && this.sameDatabaseBackupWitness(witnessBefore, witnessAfter)
          ) {
            openLibrary.lastVerifiedBackup = {
              ...witnessAfter,
              backupSize: stat.size,
              backupMtimeMs: stat.mtimeMs,
            };
          } else {
            openLibrary.lastVerifiedBackup = undefined;
          }
        } catch {
          openLibrary.lastVerifiedBackup = undefined;
        }
        return true;
      } catch (error) {
        try { rmSync(temporaryPath, { force: true }); } catch { /* best effort */ }
        if (!(error instanceof LibraryServiceError && error.code === 'CANCELLED')) {
          this.diagnose('library.backup.failed', error, {
            libraryId: openLibrary.summary.libraryId,
            libraryPath: openLibrary.summary.libraryPath,
            reason,
          });
        }
        return false;
      } finally {
        if (deadlineTimer !== undefined) clearTimeout(deadlineTimer);
      }
    })();
    this.databaseBackupInFlight.set(openLibrary.summary.libraryId, task);
    try {
      return await task;
    } finally {
      if (this.databaseBackupInFlight.get(openLibrary.summary.libraryId) === task) {
        this.databaseBackupInFlight.delete(openLibrary.summary.libraryId);
      }
    }
  },

  armDatabaseBackupTimer(this: LibraryServiceHost, openLibrary: OpenLibrary): void {
    const libraryId = openLibrary.summary.libraryId;
    const oldTimer = this.databaseBackupTimers.get(libraryId);
    if (oldTimer) clearTimeout(oldTimer);
    const timer = setTimeout(() => {
      this.databaseBackupTimers.delete(libraryId);
      const current = this.openById.get(libraryId);
      if (!current || current.readOnly) return;
      void this.createDatabaseBackupForOpenLibrary(current, 'periodic', true)
        .finally(() => this.armDatabaseBackupTimer(current));
    }, DATABASE_BACKUP_INTERVAL_MS);
    // A backup timer must never keep a headless Worker alive on its own.
    timer.unref?.();
    this.databaseBackupTimers.set(libraryId, timer);
  },

  /** Explicit test/maintenance hook for a verified backup of an open library. */
    async createDatabaseBackup(this: LibraryServiceHost, libraryId: string): Promise<boolean> {
    const openLibrary = this.openById.get(libraryId);
    if (!openLibrary) throw new LibraryServiceError('LIBRARY_NOT_OPEN');
    return this.createDatabaseBackupForOpenLibrary(openLibrary, 'destructive', true);
  },

  /**
   * Serpent-ad3b38: Destructive commands require a verified safety snapshot
   * covering the exact current database state. If a previously verified backup
   * slot still exists intact on disk, no maintenance backup is in flight, and
   * all three monotonic database state witnesses (`library_change_sequence`,
   * `browse_change_sequence`, and SQLite `PRAGMA data_version`) match, reuse
   * that verified snapshot instead of re-copying and re-checking hundreds of MB.
   */
    sampleDatabaseBackupWitness(this: LibraryServiceHost, openLibrary: OpenLibrary): {
    changeSequence: number;
    browseChangeSequence: number;
    dataVersion: number;
    totalChanges: number;
    dbSize: number;
    dbMtimeMs: number;
    walSize: number;
    walMtimeMs: number;
  } | undefined {
    try {
      const writeConn = openLibrary.writeConnection;
      const changeSequence = hasTable(writeConn, 'library_change_sequence')
        ? this.getChangeSequence(openLibrary.summary.libraryId)
        : -1;
      const browseChangeSequence = hasTable(writeConn, 'browse_change_sequence')
        ? this.getBrowseChangeSequence(openLibrary.summary.libraryId)
        : -1;
      const dataVersion = Number(writeConn.pragma('data_version', { simple: true }) ?? -1);
      const totalChangesRow = writeConn
        .prepare('SELECT total_changes() AS cnt')
        .get() as { cnt: number } | undefined;
      const totalChanges = Number(totalChangesRow?.cnt ?? -1);
      const dbPath = path.join(openLibrary.summary.libraryPath, '.serpent', 'library.db');
      const dbStat = statSync(dbPath);
      let walSize = 0;
      let walMtimeMs = 0;
      try {
        const walStat = statSync(`${dbPath}-wal`);
        walSize = walStat.size;
        walMtimeMs = walStat.mtimeMs;
      } catch {
        // No WAL sidecar present (or DELETE journal mode).
      }
      if (changeSequence < 0 || totalChanges < 0) return undefined;
      return {
        changeSequence,
        browseChangeSequence,
        dataVersion,
        totalChanges,
        dbSize: dbStat.size,
        dbMtimeMs: dbStat.mtimeMs,
        walSize,
        walMtimeMs,
      };
    } catch {
      return undefined;
    }
  },

  sameDatabaseBackupWitness(this: LibraryServiceHost, 
    left: NonNullable<ReturnType<LibraryServiceHost['sampleDatabaseBackupWitness']>>,
    right: NonNullable<ReturnType<LibraryServiceHost['sampleDatabaseBackupWitness']>>,
  ): boolean {
    return (
      left.changeSequence === right.changeSequence
      && left.browseChangeSequence === right.browseChangeSequence
      && left.dataVersion === right.dataVersion
      && left.totalChanges === right.totalChanges
      && left.dbSize === right.dbSize
      && left.dbMtimeMs === right.dbMtimeMs
      && left.walSize === right.walSize
      && left.walMtimeMs === right.walMtimeMs
    );
  },

  async ensureVerifiedDestructiveBackup(this: LibraryServiceHost, libraryId: string): Promise<boolean> {
    const openLibrary = this.openById.get(libraryId);
    if (!openLibrary) throw new LibraryServiceError('LIBRARY_NOT_OPEN');
    if (openLibrary.readOnly) return false;
    if (!this.databaseBackupInFlight.has(libraryId) && openLibrary.lastVerifiedBackup) {
      const recorded = openLibrary.lastVerifiedBackup;
      const backup1 = databaseBackupPath(openLibrary.summary.libraryPath, 1);
      if (realFileExists(backup1)) {
        try {
          const stat = statSync(backup1);
          const current = this.sampleDatabaseBackupWitness(openLibrary);
          if (
            current
            && stat.size === recorded.backupSize
            && stat.mtimeMs === recorded.backupMtimeMs
            && this.sameDatabaseBackupWitness(current, recorded)
          ) {
            return true;
          }
        } catch {
          // Fall through to take a fresh verified backup.
        }
      }
    }
    return this.createDatabaseBackupForOpenLibrary(openLibrary, 'destructive', true);
  },

  mediaComponentAvailable(this: LibraryServiceHost, component: MediaAutoRepairComponent): boolean {
    try {
      return this.options.mediaComponentProbe?.(component)
        ?? defaultMediaComponentProbe(component);
    } catch (error) {
      this.diagnose('media-component.probe', error, { component });
      return false;
    }
  },

  runFfmpeg(this: LibraryServiceHost, 
    command: string,
    args: string[],
    options: {
      timeoutMs?: number;
      signal?: AbortSignal;
      memory?: Omit<MediaNativeMemoryEstimate, 'decoder'>;
    } = {},
  ): Promise<SpawnResult> {
    const { memory, ...spawnOptions } = options;
    const boundedArgs = constrainFfmpegDecoderArgs(command, args);
    const memoryBytes = estimateMediaNativeMemoryBytes({ decoder: 'ffmpeg', ...memory });
    return mediaNativeMemoryBudget.run(
      spawnOptions.signal,
      memoryBytes,
      async () => {
        try {
          const result = await this.spawnFn(command, boundedArgs, spawnOptions);
          if (mediaResourceFailureFromSpawnResult(result)) {
            throw asMediaResourceExhaustedError(result, 'ffmpeg')
              ?? new Error('FFmpeg reported native resource pressure.');
          }
          return result;
        } catch (error) {
          throw asMediaResourceExhaustedError(error, 'ffmpeg') ?? error;
        }
      },
      {
        key: 'ffmpeg',
        limit: () => mediaFfmpegConcurrencyLimit(this.availablePhysicalMemoryBytes()),
      },
    );
  },

  runOiio(this: LibraryServiceHost, 
    command: string,
    args: string[],
    options: {
      timeoutMs?: number;
      signal?: AbortSignal;
      memory?: Omit<MediaNativeMemoryEstimate, 'decoder'>;
    } = {},
  ): Promise<SpawnResult> {
    const { memory, ...spawnOptions } = options;
    const memoryBytes = estimateMediaNativeMemoryBytes({ decoder: 'oiio', ...memory });
    return mediaNativeMemoryBudget.run(
      spawnOptions.signal,
      memoryBytes,
      async () => {
        try {
          const result = await this.spawnFn(command, literalOiioArgs(args), spawnOptions);
          if (mediaResourceFailureFromSpawnResult(result)) {
            throw asMediaResourceExhaustedError(result, 'oiio')
              ?? new Error('OpenImageIO reported native resource pressure.');
          }
          return result;
        } catch (error) {
          throw asMediaResourceExhaustedError(error, 'oiio') ?? error;
        }
      },
      { key: 'oiio', limit: () => 1 },
    );
  },

  diagnose(this: LibraryServiceHost, scope: string, error: unknown, context?: Record<string, unknown>): void {
    try {
      this.options.onDiagnostic?.({ scope, error, context });
    } catch {
      // Diagnostics are strictly best effort and must never replace the primary failure.
    }
  },

  availablePhysicalMemoryBytes(this: LibraryServiceHost): number | undefined {
    let bytes: number | undefined;
    try {
      bytes = this.options.availablePhysicalMemoryBytesForTests
        ? this.options.availablePhysicalMemoryBytesForTests()
        : systemAvailablePhysicalMemoryBytes();
    } catch {
      bytes = undefined;
    }

    if (Number.isSafeInteger(bytes) && bytes! > 0) {
      this.reportedMemoryProbeUnavailable = false;
      return bytes;
    }

    if (!this.reportedMemoryProbeUnavailable) {
      this.reportedMemoryProbeUnavailable = true;
      this.diagnose(
        'media-memory.probe-unavailable',
        new Error('System physical memory is unavailable; FFmpeg concurrency uses the conservative limit.'),
        { fallback: 'conservative', maxConcurrentFfmpeg: mediaFfmpegConcurrencyLimit(undefined) },
      );
    }
    return undefined;
  },

  reportDiagnostic(this: LibraryServiceHost, scope: string, error: unknown, context?: Record<string, unknown>): void {
    this.diagnose(scope, error, context);
  },

  failAt(this: LibraryServiceHost, point: ImportFailurePoint): void {
    const configured = this.options.failAt;
    if (configured !== point && (!Array.isArray(configured) || !configured.includes(point))) return;
    if (this.options.terminateProcessAt === point) {
      // The option is only wired from SERPENT_E2E in the UtilityProcess. A
      // synchronous exit is intentional here: the preceding failpoint is
      // placed after the durable manifest and filesystem placement, so the
      // next process must exercise the real recovery path instead of the
      // in-process rollback catch below.
      process.exit(86);
    }
    if (point.startsWith('crash-')) throw new SimulatedCrashError(`Injected crash: ${point}`);
    throw new Error(`Injected import failure: ${point}`);
  },

  startAssetWatcher(this: LibraryServiceHost, openLibrary: OpenLibrary): void {
    const libraryId = openLibrary.summary.libraryId;
    if (!this.watchRefreshByLibrary.has(libraryId)) {
      this.watchRefreshByLibrary.set(libraryId, { dirty: false, reason: 'watcher' });
    }
    if (openLibrary.summary.networkStorage) {
      // fs.watch is not a trustworthy cross-machine change source on SMB/NFS.
      // Keep the managed root on the low-frequency, fingerprinted scanner;
      // linked roots may still have their own local observer below.
      this.startNetworkScan(libraryId);
      return;
    }
    const observerFactory = this.options.observerFactory ?? DEFAULT_ASSET_OBSERVER_FACTORY;
    try {
      const assetsPath = this.assetsPath(openLibrary);
      const observer = observerFactory(
        assetsPath,
        () => this.scheduleAssetRefresh(libraryId),
        (error) => this.diagnose('asset-watcher.error', error, { libraryId, assetsPath }),
      );
      this.watchByLibraryId.set(libraryId, { observer });
    } catch (error) {
      this.diagnose('asset-watcher.start', error, {
        libraryId,
        assetsPath: this.assetsPath(openLibrary),
      });
      // Watching is opportunistic; library open and explicit refresh must still work.
    }
  },

  networkScanIntervalMs(this: LibraryServiceHost): number {
    const configured = this.options.networkScanIntervalMs;
    if (configured === undefined || !Number.isFinite(configured)) return 30_000;
    return Math.max(0, Math.min(86_400_000, Math.trunc(configured)));
  },

  startNetworkScan(this: LibraryServiceHost, libraryId: string): void {
    if (this.networkScanIntervalMs() <= 0) return;
    if (!this.networkScanByLibrary.has(libraryId)) {
      this.networkScanByLibrary.set(libraryId, {});
    }
    this.scheduleNetworkScan(libraryId, this.networkScanIntervalMs());
  },

  scheduleNetworkScan(this: LibraryServiceHost, libraryId: string, delayMs: number): void {
    const state = this.networkScanByLibrary.get(libraryId);
    const openLibrary = this.openById.get(libraryId);
    if (
      !state
      || state.timer !== undefined
      || !openLibrary
      || openLibrary.readOnly
      || !openLibrary.summary.networkStorage
    ) return;
    const scheduler = this.options.scheduler ?? DEFAULT_DEBOUNCE_SCHEDULER;
    try {
      state.timer = scheduler.schedule(() => {
        state.timer = undefined;
        const current = this.openById.get(libraryId);
        if (!current || current.readOnly || !current.summary.networkStorage) return;
        this.scheduleWatcherRefresh(
          libraryId,
          { scope: 'network-watcher.schedule', libraryId },
          'network',
        );
      }, Math.max(0, Math.trunc(delayMs)));
    } catch (error) {
      state.timer = undefined;
      this.diagnose('network-watcher.schedule', error, { libraryId });
    }
  },

  scheduleAssetRefresh(this: LibraryServiceHost, libraryId: string): void {
    const libraryWatch = this.watchByLibraryId.get(libraryId);
    if (!libraryWatch || !this.openById.has(libraryId)) return;
    this.scheduleWatcherRefresh(libraryId, { scope: 'asset-watcher.schedule', libraryId });
  },

  /**
   * Coalesce native watcher noise at the library boundary. Managed and linked
   * roots share this state, so a bulk copy touching both trees creates one
   * asynchronous reconciliation rather than one full scan per observer.
   */
    scheduleWatcherRefresh(this: LibraryServiceHost, 
    libraryId: string,
    diagnosticContext: Record<string, unknown>,
    reason: 'watcher' | 'network' = 'watcher',
    linkedChanges?: LinkedWatcherChanges,
  ): void {
    const state = this.watchRefreshByLibrary.get(libraryId);
    if (!state || !this.openById.has(libraryId)) return;
    const wasDirty = state.dirty;
    state.dirty = true;
    state.triggerScope = String(
      diagnosticContext.scope ?? state.triggerScope ?? 'asset-watcher.schedule',
    );
    const requestedLinkedFolderIds = [
      ...(typeof diagnosticContext.linkedFolderId === 'string'
        ? [diagnosticContext.linkedFolderId]
        : []),
      ...(Array.isArray(diagnosticContext.linkedFolderIds)
        ? diagnosticContext.linkedFolderIds.filter((value): value is string => typeof value === 'string')
        : []),
    ];
    if (
      reason === 'network'
      || diagnosticContext.fullRefresh === true
      || requestedLinkedFolderIds.length === 0
    ) {
      state.fullRefreshRequested = true;
      state.linkedFolderIds?.clear();
      state.linkedChanges = undefined;
    } else if (state.fullRefreshRequested !== true) {
      state.linkedFolderIds ??= new Set<string>();
      for (const folderId of requestedLinkedFolderIds) state.linkedFolderIds.add(folderId);
      if (state.linkedChanges?.kind === 'scope' || linkedChanges?.kind === 'scope' || linkedChanges === undefined) {
        state.linkedChanges = { kind: 'scope' };
      } else {
        const pathsByFolder = new Map<string, Set<string>>(
          [...(state.linkedChanges?.pathsByFolder ?? new Map())]
            .map(([folderId, paths]) => [folderId, new Set(paths)]),
        );
        for (const [folderId, paths] of linkedChanges.pathsByFolder) {
          const mergedPaths = pathsByFolder.get(folderId) ?? new Set<string>();
          for (const relativePath of paths) mergedPaths.add(relativePath);
          pathsByFolder.set(folderId, mergedPaths);
        }
        const changedPathCount = [...pathsByFolder.values()]
          .reduce((total, paths) => total + paths.size, 0);
        state.linkedChanges = changedPathCount > MAX_LINKED_WATCHER_CHANGED_FILES
          ? { kind: 'scope' }
          : { kind: 'files', pathsByFolder };
      }
    }
    // A native event is more specific than the periodic checkpoint. If both
    // arrive in one debounce window, retain the watcher reason so a changed
    // file is reconciled immediately instead of being fingerprint-only.
    if (reason === 'watcher' || !wasDirty) state.reason = reason;
    else if (state.reason !== 'watcher') state.reason = reason;
    // A refresh already owns the filesystem snapshot. The completion handler
    // schedules one trailing pass if another event arrived while it ran.
    if (state.promise) return;
    const scheduler = this.options.scheduler ?? DEFAULT_DEBOUNCE_SCHEDULER;
    try {
      if (state.timer !== undefined) scheduler.cancel(state.timer);
      state.timer = scheduler.schedule(() => {
        state.timer = undefined;
        if (!state.dirty || !this.openById.has(libraryId)) return;
        state.dirty = false;
        const refreshReason = state.reason;
        const triggerScope = state.triggerScope;
        const fullRefresh = state.fullRefreshRequested === true || refreshReason === 'network';
        const linkedFolderIds = fullRefresh
          ? undefined
          : [...(state.linkedFolderIds ?? [])];
        const linkedChanges = fullRefresh ? undefined : state.linkedChanges;
        state.reason = 'watcher';
        state.triggerScope = undefined;
        state.fullRefreshRequested = false;
        state.linkedFolderIds = undefined;
        state.linkedChanges = undefined;
        const refresh = this.runWatcherReconciliation(
          libraryId,
          refreshReason,
          triggerScope,
          linkedFolderIds?.length ? linkedFolderIds : undefined,
          linkedChanges?.kind === 'files' ? linkedChanges.pathsByFolder : undefined,
        );
        state.promise = refresh;
        return refresh.then(
          () => this.finishWatcherRefresh(libraryId, state),
          (error) => {
            if (!(error instanceof Error && error.name === 'AbortError')) {
              this.diagnose('asset-watcher.refresh', error, { libraryId });
            }
            this.finishWatcherRefresh(libraryId, state);
          },
        );
      }, this.options.debounceMs ?? 250);
    } catch (error) {
      state.timer = undefined;
      this.diagnose(String(diagnosticContext.scope ?? 'asset-watcher.schedule'), error, diagnosticContext);
      if (state.reason === 'network') {
        this.scheduleNetworkScan(libraryId, this.networkScanIntervalMs());
      }
      // Scheduler failures leave explicit/manual refresh available and must
      // never escape the native observer callback.
    }
  },

  finishWatcherRefresh(this: LibraryServiceHost, libraryId: string, state: WatchRefreshState): void {
    if (this.watchRefreshByLibrary.get(libraryId) !== state) return;
    state.promise = undefined;
    if (state.dirty && this.openById.has(libraryId)) {
      const fullRefresh = state.fullRefreshRequested === true || state.reason === 'network';
      const linkedFolderIds = fullRefresh ? undefined : [...(state.linkedFolderIds ?? [])];
      const linkedChanges = fullRefresh ? undefined : state.linkedChanges;
      this.scheduleWatcherRefresh(
        libraryId,
        {
          scope: state.triggerScope ?? 'asset-watcher.schedule',
          libraryId,
          ...(fullRefresh
            ? { fullRefresh: true }
            : linkedFolderIds?.length
              ? { linkedFolderIds }
              : {}),
        },
        state.reason,
        linkedChanges,
      );
      return;
    }
    if (this.openById.get(libraryId)?.summary.networkStorage) {
      this.scheduleNetworkScan(libraryId, this.networkScanIntervalMs());
    }
  },

  /**
   * Run the watcher pass through the same cancellable async discovery owner as
   * open reconciliation. A watcher never performs the old synchronous full
   * `refreshManagedAssets` call on the Worker event loop.
   */
    async runWatcherReconciliation(this: LibraryServiceHost, 
    libraryId: string,
    reason: 'watcher' | 'network' = 'watcher',
    triggerScope?: string,
    linkedFolderIds?: string[],
    linkedFilePathsByFolder?: Map<string, Set<string>>,
  ): Promise<void> {
    const initialLibrary = this.openById.get(libraryId);
    if (!initialLibrary || initialLibrary.readOnly) return;
    const previous = this.reconciliationOwner.current(libraryId);
    if (previous) {
      try {
        await previous.promise;
      } catch (error) {
        if (!(error instanceof Error && error.name === 'AbortError')) {
          this.diagnose('asset-watcher.wait-for-reconciliation', error, { libraryId });
        }
      }
    }
    const openLibrary = this.openById.get(libraryId);
    if (!openLibrary || openLibrary !== initialLibrary || openLibrary.readOnly) return;

    const task = this.reconciliationOwner.register({
      libraryId,
      openLibrary,
      reason,
      ...(triggerScope === undefined ? {} : { triggerScope }),
      ...(linkedFolderIds === undefined ? {} : { linkedFolderIds }),
      ...(linkedFilePathsByFolder === undefined ? {} : { linkedFilePathsByFolder }),
    });
    task.promise = (async () => {
      try {
        await this.yieldReconciliation(task);
        if (reason === 'network') {
          await this.refreshNetworkMetadataCache(openLibrary, task, 'network');
        }
        await this.refreshManagedAssetsOnOpen(
          libraryId,
          task,
          reason === 'network' ? 'network-scan.refresh' : 'asset-watcher.refresh',
        );
      } catch (error) {
        // Closing a library deliberately aborts a watcher reconciliation before
        // awaiting it. Treat that cancellation as a settled task so close does
        // not leak an expected AbortError through the Worker IPC boundary.
        if (error instanceof Error && error.name === 'AbortError') return;
        throw error;
      }
    })();
    try {
      await task.promise;
    } finally {
      this.reconciliationOwner.clearIfCurrent(task);
    }
  },

  stopAssetWatcher(this: LibraryServiceHost, libraryId: string): void {
    const libraryWatch = this.watchByLibraryId.get(libraryId);
    this.watchByLibraryId.delete(libraryId);
    const state = this.watchRefreshByLibrary.get(libraryId);
    this.watchRefreshByLibrary.delete(libraryId);
    if (state?.timer !== undefined) {
      try {
        (this.options.scheduler ?? DEFAULT_DEBOUNCE_SCHEDULER).cancel(state.timer);
      } catch (error) {
        this.diagnose('asset-watcher.cancel', error, { libraryId });
        // Continue closing the observer and database.
      }
    }
    const networkScan = this.networkScanByLibrary.get(libraryId);
    this.networkScanByLibrary.delete(libraryId);
    if (networkScan?.timer !== undefined) {
      try {
        (this.options.scheduler ?? DEFAULT_DEBOUNCE_SCHEDULER).cancel(networkScan.timer);
      } catch (error) {
        this.diagnose('network-watcher.cancel', error, { libraryId });
      }
    }
    if (!libraryWatch) return;
    try {
      libraryWatch.observer.close();
    } catch (error) {
      this.diagnose('asset-watcher.close', error, { libraryId });
      // Closing the database is still required even if the native observer already failed.
    }
  },

  linkedWatchKey(this: LibraryServiceHost, libraryId: string, folderId: string): string {
    return `${libraryId}:${folderId}`;
  },

  startLinkedWatcher(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    folder: { folder_id: string; absolute_root_path: string },
  ): void {
    const libraryId = openLibrary.summary.libraryId;
    if (!this.watchRefreshByLibrary.has(libraryId)) {
      this.watchRefreshByLibrary.set(libraryId, { dirty: false, reason: 'watcher' });
    }
    const key = this.linkedWatchKey(libraryId, folder.folder_id);
    const existing = this.linkedWatchByKey.get(key);
    if (existing?.rootPath === folder.absolute_root_path) return;
    if (existing) this.stopLinkedWatcher(libraryId, folder.folder_id);
    if (this.linkedRootIsGone(folder.absolute_root_path)) return;

    const observerFactory = this.options.observerFactory ?? DEFAULT_ASSET_OBSERVER_FACTORY;
    try {
      const observer = observerFactory(
        folder.absolute_root_path,
        (event) => this.scheduleLinkedRefresh(libraryId, folder.folder_id, event),
        (error) => this.diagnose('linked-watcher.error', error, {
          libraryId,
          linkedFolderId: folder.folder_id,
          rootPath: folder.absolute_root_path,
        }),
      );
      this.linkedWatchByKey.set(key, {
        folderId: folder.folder_id,
        libraryId,
        observer,
        rootPath: folder.absolute_root_path,
      });
    } catch (error) {
      this.diagnose('linked-watcher.start', error, {
        libraryId,
        linkedFolderId: folder.folder_id,
        rootPath: folder.absolute_root_path,
      });
    }
  },

  scheduleLinkedRefresh(this: LibraryServiceHost, 
    libraryId: string,
    folderId: string,
    event?: AssetObserverEvent,
  ): void {
    const key = this.linkedWatchKey(libraryId, folderId);
    const linkedWatch = this.linkedWatchByKey.get(key);
    if (!linkedWatch || !this.openById.has(libraryId)) return;
    const relativePath = event?.eventType === 'change'
      ? normalizeWatcherRelativePath(event.filename ?? null)
      : undefined;
    const linkedChanges: LinkedWatcherChanges = relativePath === undefined
      ? { kind: 'scope' }
      : {
          kind: 'files',
          pathsByFolder: new Map([[folderId, new Set([relativePath])]]),
        };
    this.scheduleWatcherRefresh(libraryId, {
      scope: 'linked-watcher.schedule',
      libraryId,
      linkedFolderId: folderId,
    }, 'watcher', linkedChanges);
  },

  stopLinkedWatcher(this: LibraryServiceHost, libraryId: string, folderId: string): void {
    const key = this.linkedWatchKey(libraryId, folderId);
    const linkedWatch = this.linkedWatchByKey.get(key);
    if (!linkedWatch) return;
    this.linkedWatchByKey.delete(key);
    try {
      linkedWatch.observer.close();
    } catch (error) {
      this.diagnose('linked-watcher.close', error, { libraryId, linkedFolderId: folderId });
    }
  },

  reconcileLinkedWatchers(this: LibraryServiceHost, openLibrary: OpenLibrary): void {
    const libraryId = openLibrary.summary.libraryId;
    const folders = openLibrary.connection
      .prepare(
        `SELECT folder_id, absolute_root_path, status
           FROM linked_folders
          WHERE library_id = ?`,
      )
      .all(libraryId) as Array<{
        folder_id: string;
        absolute_root_path: string;
        status: 'available' | 'offline';
      }>;
    const desired = new Map(
      folders
        .filter((folder) => folder.status === 'available' && !this.linkedRootIsGone(folder.absolute_root_path))
        .map((folder) => [this.linkedWatchKey(libraryId, folder.folder_id), folder]),
    );

    for (const [key, linkedWatch] of this.linkedWatchByKey) {
      if (linkedWatch.libraryId !== libraryId) continue;
      const folder = desired.get(key);
      if (!folder || folder.absolute_root_path !== linkedWatch.rootPath) {
        this.stopLinkedWatcher(libraryId, linkedWatch.folderId);
      }
    }
    for (const folder of desired.values()) this.startLinkedWatcher(openLibrary, folder);
  },

  stopLinkedWatchers(this: LibraryServiceHost, libraryId: string): void {
    for (const linkedWatch of [...this.linkedWatchByKey.values()]) {
      if (linkedWatch.libraryId === libraryId) {
        this.stopLinkedWatcher(libraryId, linkedWatch.folderId);
      }
    }
  },

  assertSafeOperationsRoot(this: LibraryServiceHost, libraryPath: string): string {
    const serpentPath = path.join(libraryPath, '.serpent');
    if (!realDirectoryExists(serpentPath)) throw new LibraryServiceError('LIBRARY_CORRUPT');
    const operationsPath = path.join(serpentPath, 'operations');
    let operationsEntry;
    try {
      operationsEntry = lstatSync(operationsPath);
    } catch (error) {
      if (isMissingPathError(error)) return operationsPath;
      throw new LibraryServiceError('LIBRARY_CORRUPT', { cause: error });
    }
    if (!operationsEntry.isDirectory() || operationsEntry.isSymbolicLink()) {
      throw new LibraryServiceError('LIBRARY_CORRUPT');
    }
    const relation = path.relative(realpathSync(serpentPath), realpathSync(operationsPath));
    if (relation !== 'operations') throw new LibraryServiceError('LIBRARY_CORRUPT');
    return operationsPath;
  },

  assertSafeOperationPath(this: LibraryServiceHost, operationPath: string): void {
    const operationsPath = this.assertSafeOperationsRoot(
      path.dirname(path.dirname(path.dirname(operationPath))),
    );
    const relation = path.relative(operationsPath, operationPath);
    const basename = path.basename(operationPath);
    const uuidCandidate = basename;
    if (
      !UUID.test(uuidCandidate) ||
      relation !== basename ||
      path.isAbsolute(relation)
    ) {
      throw new LibraryServiceError('LIBRARY_CORRUPT');
    }
    let operationEntry;
    try {
      operationEntry = lstatSync(operationPath);
    } catch (error) {
      if (isMissingPathError(error)) return;
      throw new LibraryServiceError('LIBRARY_CORRUPT', { cause: error });
    }
    if (!operationEntry.isDirectory() || operationEntry.isSymbolicLink()) {
      throw new LibraryServiceError('LIBRARY_CORRUPT');
    }
    const realRelation = path.relative(realpathSync(operationsPath), realpathSync(operationPath));
    if (realRelation !== path.basename(operationPath)) {
      throw new LibraryServiceError('LIBRARY_CORRUPT');
    }
    for (const childName of ['stage', 'backup']) {
      const childPath = path.join(operationPath, childName);
      try {
        const child = lstatSync(childPath);
        if (!child.isDirectory() || child.isSymbolicLink()) {
          throw new LibraryServiceError('LIBRARY_CORRUPT');
        }
      } catch (error) {
        if (error instanceof LibraryServiceError) throw error;
        if (!isMissingPathError(error)) {
          throw new LibraryServiceError('LIBRARY_CORRUPT', { cause: error });
        }
      }
    }
  },
};
