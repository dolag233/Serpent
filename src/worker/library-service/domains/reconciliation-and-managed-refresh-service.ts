import { pendingLinkedPaths } from '../infra/linked-copy-journal';
import { createHash, randomUUID } from 'node:crypto';
import { type BigIntStats, closeSync, lstatSync, openSync, readSync, type Stats } from 'node:fs';
import { lstat as lstatAsync, opendir as opendirAsync, open as openFileAsync } from 'node:fs/promises';
import { normalizeRelativeAssetPath, portablePathIdentity } from '../../library-rules';
import { readLibraryIdentity } from '../infra/database-migrations';
import { type AssetRefreshResult, type DiscoveredSourceEntry, LibraryServiceError, type ManagedFolderRow, type OpenLibrary, type OpenReconciliationTask, type RefreshManagedAssetsDiscovery, type RefreshManagedAssetsOptions } from '../infra/domain-models-and-errors';
import path from 'node:path';
import { isDefaultIgnoredAssetEntry } from '../infra/media-and-url-utils';
import { isUnreadablePathError } from '../infra/process-and-fs-runtime';
import { sqliteAllInChunks, withSqliteInPredicate } from '../../sqlite-in';
import type { LibraryServiceHost } from '../service-host';

export type ReconciliationManagedRefreshPublic = Record<never, never>;

export interface ReconciliationManagedRefreshInternal {
  reconcileLinkedFolderStatuses(openLibrary: OpenLibrary, linkedFolderIds?: ReadonlySet<string>): void;
  computeContentFingerprint(filePath: string): string;
  computeContentFingerprintAsync(filePath: string, signal?: AbortSignal, buffer?: Buffer, yieldTurn?: () => Promise<void>): Promise<string>;
  watcherStableFileWindowMs(): number;
  networkDiscoveryFingerprint(discovery: RefreshManagedAssetsDiscovery): string;
  waitForWatcherStabilityWindow(task: OpenReconciliationTask, delayMs: number): Promise<void>;
  waitForStableWatcherDiscovery(task: OpenReconciliationTask, discovery: RefreshManagedAssetsDiscovery, existingAssets: ReadonlyArray<{
      asset_id: string;
      location_kind: 'managed' | 'linked';
      linked_folder_id: string | null;
      relative_file_path: string;
      byte_size: number | null;
      modified_at: string | null;
    }>): Promise<void>;
  prepareOpenReconciliationFingerprints(task: OpenReconciliationTask, discovery: RefreshManagedAssetsDiscovery, existingAssets: ReadonlyArray<{
      asset_id: string;
      location_kind: 'managed' | 'linked';
      linked_folder_id: string | null;
      relative_file_path: string;
      byte_size: number | null;
      modified_at: string | null;
    }>): Promise<void>;
  collectManagedAssetDiscovery(openLibrary: OpenLibrary): RefreshManagedAssetsDiscovery;
  reconciliationAbortError(): Error;
  assertReconciliationActive(task: OpenReconciliationTask): void;
  yieldReconciliation(task: OpenReconciliationTask): Promise<void>;
  scheduleDeferredOpenMaintenance(openLibrary: OpenLibrary, generation: number): void;
  cancelDeferredOpenMaintenance(libraryId: string): void;
  enumerateSourcesAsync(input: {
    errorCode: 'IMPORT_APPLY_FAILED' | 'INVALID_IMPORT_SOURCE';
    explicitlyIgnored: (relativePath: string, pathKind: 'asset' | 'folder') => boolean;
    isDirectoryIgnored?: (relativePath: string) => boolean;
    libraryId: string;
    linkedFolderId?: string;
    locationKind: 'managed' | 'linked';
    rootPath: string;
    task: OpenReconciliationTask;
    onDirectory?: (relativePath: string) => void;
  }): Promise<DiscoveredSourceEntry[]>;
  collectManagedAssetDiscoveryAsync(task: OpenReconciliationTask, options?: { linkedFolderIds?: readonly string[] }): Promise<RefreshManagedAssetsDiscovery>;
  applyDiscoveredAssetsInBatches(task: OpenReconciliationTask, discovery: RefreshManagedAssetsDiscovery): Promise<AssetRefreshResult & { importedAssets: Array<{ assetId: string; linkedFolderId?: string }> }>;
  refreshManagedAssetsImpl(libraryId: string, options?: RefreshManagedAssetsOptions): AssetRefreshResult;
}

export const reconciliationManagedRefreshDomain: ReconciliationManagedRefreshInternal & ThisType<LibraryServiceHost> = {
  /** Reconcile linked folder statuses: a folder whose root is gone flips to
   * offline; a folder whose root came back (e.g. a remounted volume) flips
   * to available. Must run before file-operation recovery so linked-trash
   * recovery can inspect in-flight sources against the current root state. */
    reconcileLinkedFolderStatuses(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    linkedFolderIds?: ReadonlySet<string>,
  ): void {
    const scopedIds = linkedFolderIds?.size ? [...linkedFolderIds] : undefined;
    const linkedFolders = openLibrary.connection
      .prepare(
        `SELECT folder_id, absolute_root_path, status
           FROM linked_folders
          ${scopedIds === undefined
            ? ''
            : `WHERE folder_id IN (${scopedIds.map(() => '?').join(',')})`}`,
      )
      .all(...(scopedIds ?? [])) as Array<{
        folder_id: string;
        absolute_root_path: string;
        status: 'available' | 'offline';
      }>;
    const folderNow = new Date().toISOString();
    for (const folder of linkedFolders) {
      const rootGone = this.linkedRootIsGone(folder.absolute_root_path);
      if (rootGone && folder.status === 'available') {
        openLibrary.connection
          .prepare("UPDATE linked_folders SET status = 'offline', updated_at = ? WHERE folder_id = ?")
          .run(folderNow, folder.folder_id);
        this.diagnose('linked-folder.sync.status-changed', 'Linked folder went offline (root path unavailable)', {
          libraryId: openLibrary.summary.libraryId,
          folderId: folder.folder_id,
          rootPath: folder.absolute_root_path,
          previousStatus: 'available',
          newStatus: 'offline',
        });
      } else if (!rootGone && folder.status === 'offline') {
        openLibrary.connection
          .prepare("UPDATE linked_folders SET status = 'available', updated_at = ? WHERE folder_id = ?")
          .run(folderNow, folder.folder_id);
        this.diagnose('linked-folder.sync.status-changed', 'Linked folder restored (root path available again)', {
          libraryId: openLibrary.summary.libraryId,
          folderId: folder.folder_id,
          rootPath: folder.absolute_root_path,
          previousStatus: 'offline',
          newStatus: 'available',
        });
      }
    }
  },

  /**
   * Content fingerprint of a file (SHA-1 of the full bytes). Used by
   * refreshManagedAssets to tell a real edit from a portable-library copy
   * (zip extraction rewrites every mtime but not the bytes). Sync by design:
   * it only runs when an mtime mismatch is already detected, so normal
   * refreshes never pay for it.
   */
    computeContentFingerprint(this: LibraryServiceHost, filePath: string): string {
    const hash = createHash('sha1');
    const descriptor = openSync(filePath, 'r');
    try {
      const buffer = Buffer.allocUnsafe(1 << 20);
      let bytesRead = 0;
      while ((bytesRead = readSync(descriptor, buffer, 0, buffer.length, null)) > 0) {
        hash.update(buffer.subarray(0, bytesRead));
      }
    } finally {
      closeSync(descriptor);
    }
    return hash.digest('hex');
  },

  /**
   * Compute a reconciliation fingerprint without retaining the source in
   * memory. The async iterator also gives the Worker event loop a scheduling
   * boundary between read chunks; callers must invoke this before entering
   * the short SQLite commit transaction.
   */
    async computeContentFingerprintAsync(this: LibraryServiceHost, 
    filePath: string,
    signal?: AbortSignal,
    buffer?: Buffer,
    yieldTurn?: () => Promise<void>,
  ): Promise<string> {
    if (signal?.aborted) throw this.reconciliationAbortError();
    if (this.options.contentFingerprintAsync) {
      const fingerprint = await this.options.contentFingerprintAsync(filePath, signal);
      if (signal?.aborted) throw this.reconciliationAbortError();
      return fingerprint;
    }

    const hash = createHash('sha1');
    const file = await openFileAsync(filePath, 'r');
    const readBuffer = buffer ?? Buffer.allocUnsafe(1 << 20);
    let position = 0;
    let sliceStartedAt = performance.now();
    try {
      while (true) {
        if (signal?.aborted) throw this.reconciliationAbortError();
        const result = await file.read(readBuffer, 0, readBuffer.length, position);
        if (result.bytesRead === 0) break;
        hash.update(readBuffer.subarray(0, result.bytesRead));
        position += result.bytesRead;
        if (yieldTurn && performance.now() - sliceStartedAt >= 6) {
          // FileHandle reads can resolve from the OS cache in a tight chain of
          // microtasks. Yield inside a large file as well as between files, so
          // one 8K/RAW source cannot monopolize the Worker past the maintenance
          // slice budget.
          await yieldTurn();
          sliceStartedAt = performance.now();
        }
      }
    } finally {
      await file.close();
    }
    if (signal?.aborted) throw this.reconciliationAbortError();
    return hash.digest('hex');
  },

  watcherStableFileWindowMs(this: LibraryServiceHost): number {
    const configured = this.options.watcherStableFileWindowMs;
    if (configured === undefined) return 200;
    if (!Number.isFinite(configured)) return 200;
    return Math.max(0, Math.min(5_000, Math.trunc(configured)));
  },

  /**
   * Build the network checkpoint from directory discovery metadata only. It
   * deliberately excludes content hashes and database ids: a remote scan
   * should detect name/size/mtime changes without reading file contents or
   * being invalidated by an unrelated local job/artifact write.
   */
    networkDiscoveryFingerprint(this: LibraryServiceHost, 
    discovery: RefreshManagedAssetsDiscovery,
  ): string {
    const hash = createHash('sha1');
    const updateEntries = (
      scope: string,
      entries: readonly DiscoveredSourceEntry[],
    ): void => {
      hash.update(scope);
      hash.update('\u0000');
      const ordered = entries.map(entry => ({ entry, identity: portablePathIdentity(entry.relativePath) }));
      ordered.sort((left, right) => left.identity.localeCompare(right.identity));
      for (const { entry, identity } of ordered) {
        hash.update(identity);
        hash.update('\u0000');
        hash.update(String(entry.byteSize));
        hash.update('\u0000');
        hash.update(entry.modifiedAt);
        hash.update('\u0000');
      }
    };
    for (const [folderId, entries] of [...discovery.linkedEntriesByFolder].sort(
      ([left], [right]) => left.localeCompare(right),
    )) {
      updateEntries(`linked:${folderId}`, entries);
    }
    updateEntries('managed', discovery.managedEntries);
    return hash.digest('hex');
  },

  async waitForWatcherStabilityWindow(this: LibraryServiceHost, 
    task: OpenReconciliationTask,
    delayMs: number,
  ): Promise<void> {
    this.assertReconciliationActive(task);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        task.controller.signal.removeEventListener('abort', abort);
        resolve();
      }, delayMs);
      timer.unref?.();
      const abort = (): void => {
        clearTimeout(timer);
        task.controller.signal.removeEventListener('abort', abort);
        reject(this.reconciliationAbortError());
      };
      task.controller.signal.addEventListener('abort', abort, { once: true });
    });
    this.assertReconciliationActive(task);
  },

  /**
   * Native watchers report the first write/rename edge, not a completed copy.
   * Only changed/new entries pay the extra stat samples; a quiet large library
   * therefore does not turn every watcher pass into a second full stat sweep.
   * Entries that keep changing are left out of this pass and will be retried
   * by the trailing coalesced event, never committed as partial revisions.
   */
    async waitForStableWatcherDiscovery(this: LibraryServiceHost, 
    task: OpenReconciliationTask,
    discovery: RefreshManagedAssetsDiscovery,
    existingAssets: ReadonlyArray<{
      asset_id: string;
      location_kind: 'managed' | 'linked';
      linked_folder_id: string | null;
      relative_file_path: string;
      byte_size: number | null;
      modified_at: string | null;
    }>,
  ): Promise<void> {
    const stableWindowMs = this.watcherStableFileWindowMs();
    if (stableWindowMs <= 0) return;

    const existingByKey = new Map(
      existingAssets.map((asset) => [
        `${asset.location_kind}\u0000${asset.linked_folder_id ?? ''}\u0000${portablePathIdentity(asset.relative_file_path)}`,
        asset,
      ]),
    );
    type Candidate = {
      entry: DiscoveredSourceEntry;
      absolutePath: string;
      byteSize: number;
      modifiedAt: string;
    };
    const candidates: Candidate[] = [];
    const addCandidates = (
      entries: DiscoveredSourceEntry[],
      locationKind: 'managed' | 'linked',
      linkedFolderId: string | null,
    ): void => {
      for (const entry of entries) {
        const key = `${locationKind}\u0000${linkedFolderId ?? ''}\u0000${portablePathIdentity(entry.relativePath)}`;
        const existing = existingByKey.get(key);
        const unchanged = existing !== undefined
          && existing.byte_size === entry.byteSize
          && Math.abs(Date.parse(existing.modified_at ?? '') - Date.parse(entry.modifiedAt)) <= 1;
        if (unchanged) continue;
        candidates.push({
          entry,
          absolutePath: locationKind === 'linked'
            ? this.linkedAssetPath(task.openLibrary, linkedFolderId, entry.relativePath)
            : this.folderPath(task.openLibrary, entry.relativePath),
          byteSize: entry.byteSize,
          modifiedAt: entry.modifiedAt,
        });
      }
    };
    for (const [folderId, entries] of discovery.linkedEntriesByFolder) {
      addCandidates(entries, 'linked', folderId);
    }
    addCandidates(discovery.managedEntries, 'managed', null);
    if (candidates.length === 0) return;

    let pending = candidates;
    const dropped = new Set<DiscoveredSourceEntry>();
    for (let attempt = 0; attempt < 3 && pending.length > 0; attempt += 1) {
      await this.waitForWatcherStabilityWindow(task, stableWindowMs);
      const unstable: Candidate[] = [];
      for (let offset = 0; offset < pending.length; offset += 128) {
        this.assertReconciliationActive(task);
        const batch = pending.slice(offset, offset + 128);
        const samples = await Promise.all(batch.map(async (candidate) => {
          try {
            const stat = await lstatAsync(candidate.absolutePath);
            if (stat.isSymbolicLink() || !stat.isFile()) {
              return { candidate, byteSize: null, modifiedAt: null };
            }
            return {
              candidate,
              byteSize: stat.size,
              modifiedAt: stat.mtime.toISOString(),
            };
          } catch {
            return { candidate, byteSize: null, modifiedAt: null };
          }
        }));
        for (const sample of samples) {
          if (!sample || sample.byteSize === null || sample.modifiedAt === null) {
            if (sample) dropped.add(sample.candidate.entry);
            continue;
          }
          const { candidate, byteSize, modifiedAt } = sample;
          if (byteSize !== candidate.byteSize || modifiedAt !== candidate.modifiedAt) {
            candidate.byteSize = byteSize;
            candidate.modifiedAt = modifiedAt;
            candidate.entry.byteSize = byteSize;
            candidate.entry.modifiedAt = modifiedAt;
            unstable.push(candidate);
          }
        }
        await this.yieldReconciliation(task);
      }
      pending = unstable;
    }
    for (const candidate of pending) dropped.add(candidate.entry);
    if (dropped.size === 0) return;

    discovery.managedEntries = discovery.managedEntries.filter((entry) => !dropped.has(entry));
    for (const [folderId, entries] of discovery.linkedEntriesByFolder) {
      discovery.linkedEntriesByFolder.set(
        folderId,
        entries.filter((entry) => !dropped.has(entry)),
      );
    }
    this.diagnose('asset-watcher.unstable-file', new Error('Watcher file did not reach a stable size window.'), {
      libraryId: task.libraryId,
      droppedCount: dropped.size,
    });
  },

  /**
   * Prepare fingerprints for the open-generation snapshot before any
   * `refreshManagedAssets` transaction starts. In particular, portable-copy
   * mtime changes must not make the transaction read and hash every source
   * file while holding SQLite's writer lock (0032 §7).
   */
    async prepareOpenReconciliationFingerprints(this: LibraryServiceHost, 
    task: OpenReconciliationTask,
    discovery: RefreshManagedAssetsDiscovery,
    existingAssets: ReadonlyArray<{
      asset_id: string;
      location_kind: 'managed' | 'linked';
      linked_folder_id: string | null;
      relative_file_path: string;
      byte_size: number | null;
      modified_at: string | null;
    }>,
  ): Promise<void> {
    const openLibrary = task.openLibrary;
    const existingById = new Map<string, typeof existingAssets[number]>();
    let sliceStartedAt = performance.now();
    let remaining = 1024;
    const yieldDue = () => --remaining === 0 || performance.now() - sliceStartedAt >= 6;
    const yieldTurn = async () => {
      await this.yieldReconciliation(task);
      remaining = 1024;
      sliceStartedAt = performance.now();
    };
    for (const asset of existingAssets) {
      if (yieldDue()) await yieldTurn();
      existingById.set(asset.asset_id, asset);
    }
    let readBuffer: Buffer | undefined;
    for (const entries of [...discovery.linkedEntriesByFolder.values(), discovery.managedEntries]) {
      for (const entry of entries) {
        // Unchanged entries and newly discovered files also consume the budget.
        if (yieldDue()) await yieldTurn();
        this.assertReconciliationActive(task);
        const asset = entry.assetId === undefined ? undefined : existingById.get(entry.assetId);
        if (!asset) continue;
        const previous = asset.modified_at ?? '';
        if (entry.byteSize === (asset.byte_size ?? -1) && (
          entry.modifiedAt === previous || Math.abs(Date.parse(entry.modifiedAt) - Date.parse(previous)) <= 1
        )) continue;

        const sourcePath = asset.location_kind === 'linked'
          ? this.linkedAssetPath(openLibrary, asset.linked_folder_id, entry.relativePath)
          : this.folderPath(openLibrary, entry.relativePath);
        // Read before the SQLite transaction and share one buffer across changed files.
        entry.contentFingerprint = await this.computeContentFingerprintAsync(
          sourcePath, task.controller.signal, readBuffer ??= Buffer.allocUnsafe(1 << 20), yieldTurn,
        );
      }
    }
  },

  collectManagedAssetDiscovery(this: LibraryServiceHost, openLibrary: OpenLibrary): RefreshManagedAssetsDiscovery {
    this.reconcileLinkedFolderStatuses(openLibrary);
    const libraryId = openLibrary.summary.libraryId;
    const linkedEntriesByFolder = new Map<string, DiscoveredSourceEntry[]>();
    const linkedFolderRows = openLibrary.connection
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

    for (const folder of linkedFolderRows) {
      if (this.linkedRootIsGone(folder.absolute_root_path)) continue;
      const rules = this.getLinkedFolderRules({
        libraryId,
        folderId: folder.folder_id,
      });
      const directories: string[] = [];
      linkedEntriesByFolder.set(
        folder.folder_id,
        this.enumerateLinkedSources(
          folder.absolute_root_path,
          folder.folder_id,
          rules,
          (relativePath, pathKind) => this.isExplicitlyIgnored(
            openLibrary,
            'linked',
            folder.folder_id,
            relativePath,
            pathKind,
          ),
          undefined,
          (relativePath) => directories.push(relativePath),
        ),
      );
      this.linkedDirectoryIndex(openLibrary).replace(folder.folder_id, directories);
    }

    return {
      linkedEntriesByFolder,
      managedEntries: this.enumerateManagedSources(
        this.assetsPath(openLibrary),
        (relativePath, pathKind) => this.isExplicitlyIgnored(
          openLibrary,
          'managed',
          null,
          relativePath,
          pathKind,
        ),
      ),
    };
  },

  reconciliationAbortError(this: LibraryServiceHost): Error {
    return this.reconciliationOwner.abortError();
  },

  assertReconciliationActive(this: LibraryServiceHost, task: OpenReconciliationTask): void {
    if (
      task.controller.signal.aborted
      || !this.reconciliationOwner.isCurrent(task)
      || this.openById.get(task.libraryId) !== task.openLibrary
      || !this.sqlitePrimaryIsOpen(task.openLibrary)
    ) {
      throw this.reconciliationAbortError();
    }
  },

  async yieldReconciliation(this: LibraryServiceHost, task: OpenReconciliationTask): Promise<void> {
    this.assertReconciliationActive(task);
    await new Promise<void>((resolve) => setImmediate(resolve));
    this.assertReconciliationActive(task);
    // Serpent-be29a9: hand the background admission back before parking. The
    // scheduler admits a queued interactive request or mutation immediately
    // instead of waiting for this pass to finish (measured: 28.3 s of
    // navigation wait behind one open reconciliation that ran up to 25.8 s as a
    // single admitted task). No-op when nothing is waiting.
    await task.admissionYield?.();
    this.assertReconciliationActive(task);
    // A single 100ms sleep is not an idle window: it merely delays the next
    // synchronous stage while the user is still interacting. The old code
    // then entered identity/source reconciliation with up to ~2s of active
    // viewer/browse traffic remaining, which reproduced as a 300–500ms page
    // queue on the first scrollbar jump. Stay parked in bounded timer slices
    // until the latest interaction deadline really expires.
    while (true) {
      const remainingMs = (this.interactiveIdleUntilByLibrary.get(task.libraryId) ?? 0) - Date.now();
      if (remainingMs <= 0) return;
      await new Promise<void>((resolve) => setTimeout(resolve, Math.min(remainingMs, 100)));
      this.assertReconciliationActive(task);
    }
  },

  scheduleDeferredOpenMaintenance(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    generation: number,
  ): void {
    const libraryId = openLibrary.summary.libraryId;
    const previous = this.deferredOpenMaintenanceByLibrary.get(libraryId);
    if (previous) clearTimeout(previous);

    const run = (): void => {
      this.deferredOpenMaintenanceByLibrary.delete(libraryId);
      if (
        this.openById.get(libraryId) !== openLibrary
        || this.reconciliationOwner.generation(libraryId) !== generation
      ) return;
      const remainingMs = (this.interactiveIdleUntilByLibrary.get(libraryId) ?? 0) - Date.now();
      if (remainingMs > 0) {
        const timer = setTimeout(run, Math.min(Math.max(remainingMs, 250), 1_000));
        timer.unref?.();
        this.deferredOpenMaintenanceByLibrary.set(libraryId, timer);
        return;
      }
      void (async () => {
        try {
          // Both operations are intentionally outside the open-reconciliation
          // promise. They remain owned by this Worker/library handle, but the
          // native backup transfer and its unavoidable synchronous quick_check
          // cannot delay the first viewer completion.
          await this.createDatabaseBackupForOpenLibrary(openLibrary, 'open');
          if (
            this.openById.get(libraryId) !== openLibrary
            || this.reconciliationOwner.generation(libraryId) !== generation
          ) return;
          readLibraryIdentity(openLibrary.connection);
        } catch (error) {
          this.diagnose('open.background-integrity-check', error, { libraryId, generation });
        }
      })();
    };

    const timer = setTimeout(run, 1_000);
    timer.unref?.();
    this.deferredOpenMaintenanceByLibrary.set(libraryId, timer);
  },

  cancelDeferredOpenMaintenance(this: LibraryServiceHost, libraryId: string): void {
    const timer = this.deferredOpenMaintenanceByLibrary.get(libraryId);
    if (timer) clearTimeout(timer);
    this.deferredOpenMaintenanceByLibrary.delete(libraryId);
  },

  async enumerateSourcesAsync(this: LibraryServiceHost, input: {
    errorCode: 'IMPORT_APPLY_FAILED' | 'INVALID_IMPORT_SOURCE';
    explicitlyIgnored: (relativePath: string, pathKind: 'asset' | 'folder') => boolean;
    isDirectoryIgnored?: (relativePath: string) => boolean;
    libraryId: string;
    linkedFolderId?: string;
    locationKind: 'managed' | 'linked';
    rootPath: string;
    task: OpenReconciliationTask;
    onDirectory?: (relativePath: string) => void;
  }): Promise<DiscoveredSourceEntry[]> {
    const entries: DiscoveredSourceEntry[] = [];
    const pendingDirectories: Array<{ absolutePath: string; relativePath: string; assetsHidden: boolean }> = [
      { absolutePath: input.rootPath, relativePath: '', assetsHidden: false },
    ];
    let sliceStartedAt = performance.now();

    while (pendingDirectories.length > 0) {
      this.assertReconciliationActive(input.task);
      const directory = pendingDirectories.pop()!;
      let handle;
      try {
        handle = await (this.options.sourceDirectoryOpener ?? opendirAsync)(directory.absolutePath);
      } catch (error) {
        throw new LibraryServiceError(input.errorCode, { cause: error });
      }

      try {
        let entriesRead = 0;
        for (;;) {
          const child = await handle.read();
          if (child === null) break;
          entriesRead += 1;
          this.assertReconciliationActive(input.task);
          const relativePath = directory.relativePath === ''
            ? child.name
            : path.posix.join(directory.relativePath, child.name);
          const absolutePath = path.join(directory.absolutePath, child.name);
          if (child.isSymbolicLink()) {
            this.diagnose(
              input.locationKind === 'managed'
                ? 'managed-asset.symlink-skipped'
                : 'linked-folder.symlink-skipped',
              new LibraryServiceError('INVALID_IMPORT_SOURCE', {
                reason: 'SYMBOLIC_LINK_NOT_ALLOWED',
              }),
              {
                libraryId: input.libraryId,
                ...(input.linkedFolderId ? { linkedFolderId: input.linkedFolderId } : {}),
                relativePath,
              },
            );
          } else if (child.isDirectory()) {
            if (
              !(input.locationKind === 'managed' && isDefaultIgnoredAssetEntry(child.name, 'directory'))
              && !input.isDirectoryIgnored?.(relativePath)
            ) {
              const assetsHidden = directory.assetsHidden || input.explicitlyIgnored(relativePath, 'folder');
              if (!assetsHidden || input.onDirectory) {
                input.onDirectory?.(normalizeRelativeAssetPath(relativePath));
                pendingDirectories.push({ absolutePath, relativePath, assetsHidden });
              }
            }
          } else if (child.isFile() && !directory.assetsHidden) {
            let stat: Stats | BigIntStats;
            try {
              // Keep the existing synchronous stat seam for deterministic tests;
              // production uses the promise API so a slow volume cannot block the
              // Worker event loop during open reconciliation.
              stat = this.options.assetLstat
                ? this.options.assetLstat(absolutePath)
                : await lstatAsync(absolutePath, { bigint: true });
            } catch (error) {
              if (isUnreadablePathError(error)) continue;
              throw new LibraryServiceError(input.errorCode, { cause: error });
            }
            if (!stat.isSymbolicLink() && stat.isFile()) {
              let normalized: string;
              try {
                normalized = normalizeRelativeAssetPath(relativePath);
              } catch (error) {
                throw new LibraryServiceError(input.errorCode, { cause: error });
              }
              if (
                !(input.locationKind === 'managed'
                  && isDefaultIgnoredAssetEntry(child.name, 'file'))
                && !input.explicitlyIgnored(normalized, 'asset')
              ) {
                const byteSize = Number(stat.size);
                if (!Number.isSafeInteger(byteSize)) {
                  throw new LibraryServiceError(input.errorCode, {
                    reason: 'UNSUPPORTED_FILE_ENTRY',
                  });
                }
                entries.push({
                  relativePath: normalized,
                  byteSize,
                  modifiedAt: stat.mtime.toISOString(),
                  originalFilename: child.name,
                  sourceDevice: String(stat.dev),
                  sourceInode: String(stat.ino),
                });
              }
            }
          }

          if (entriesRead % 64 === 0 || performance.now() - sliceStartedAt >= 6) {
            await this.yieldReconciliation(input.task);
            sliceStartedAt = performance.now();
          }
        }
      } finally {
        await handle.close();
      }
    }
    return entries;
  },

  async collectManagedAssetDiscoveryAsync(this: LibraryServiceHost, 
    task: OpenReconciliationTask,
    options?: { linkedFolderIds?: readonly string[] },
  ): Promise<RefreshManagedAssetsDiscovery> {
    const openLibrary = this.openById.get(task.libraryId);
    if (!openLibrary) throw this.reconciliationAbortError();
    this.assertReconciliationActive(task);
    const linkedFolderIds = options?.linkedFolderIds === undefined
      ? undefined
      : [...new Set(options.linkedFolderIds)];
    const scopedLinkedFolderIds = linkedFolderIds?.length
      ? new Set(linkedFolderIds)
      : undefined;
    this.reconcileLinkedFolderStatuses(openLibrary, scopedLinkedFolderIds);
    const linkedEntriesByFolder = new Map<string, DiscoveredSourceEntry[]>();
    const existingLinkedAssetIdsByFolder = new Map<string, Map<string, string>>();
    const existingManagedAssetIdsByIdentity = new Map<string, string>();
    if (scopedLinkedFolderIds === undefined) {
      for (const row of openLibrary.connection
        .prepare("SELECT asset_id, path_identity FROM assets WHERE location_kind = 'managed'")
        .all() as Array<{ asset_id: string; path_identity: string }>) {
        existingManagedAssetIdsByIdentity.set(row.path_identity, row.asset_id);
      }
    }
    const scopedIds = scopedLinkedFolderIds === undefined
      ? undefined
      : [...scopedLinkedFolderIds];
    const linkedFolderRows = openLibrary.connection
      .prepare(
        `SELECT folder_id, absolute_root_path, status
           FROM linked_folders
          WHERE library_id = ?
            ${scopedIds === undefined
              ? ''
              : `AND folder_id IN (${scopedIds.map(() => '?').join(',')})`}`,
      )
      .all(task.libraryId, ...(scopedIds ?? [])) as Array<{
        folder_id: string;
        absolute_root_path: string;
        status: 'available' | 'offline';
      }>;

    for (const [linkedRootIndex, folder] of linkedFolderRows.entries()) {
      this.assertReconciliationActive(task);
      if (this.linkedRootIsGone(folder.absolute_root_path)) continue;
      const rules = this.getLinkedFolderRules({
        libraryId: task.libraryId,
        folderId: folder.folder_id,
      });
      const existingAssetIdsByIdentity = new Map<string, string>();
      for (const row of openLibrary.connection
        .prepare('SELECT asset_id, path_identity FROM assets WHERE linked_folder_id = ?')
        .all(folder.folder_id) as Array<{ asset_id: string; path_identity: string }>) {
        existingAssetIdsByIdentity.set(row.path_identity, row.asset_id);
      }
      existingLinkedAssetIdsByFolder.set(folder.folder_id, existingAssetIdsByIdentity);
      const linkedScanStartedAt = performance.now();
      const directoryIndex = this.linkedDirectoryIndex(openLibrary);
      const directoryVersion = directoryIndex.beginScan(folder.folder_id);
      const directories: string[] = [];
      const entries = await this.enumerateSourcesAsync({
        errorCode: 'INVALID_IMPORT_SOURCE',
        explicitlyIgnored: (relativePath, pathKind) => this.isExplicitlyIgnored(
          openLibrary,
          'linked',
          folder.folder_id,
          relativePath,
          pathKind,
        ) || (
          pathKind === 'asset'
          && this.linkedPathIsIgnored(relativePath, rules)
        ),
        isDirectoryIgnored: (relativePath) => (
          !rules.some((rule) => rule.enabled && rule.action === 'include')
          && this.linkedPathIsIgnored(
            path.posix.join(relativePath, '__serpent_probe__'),
            rules,
          )
        ),
        libraryId: task.libraryId,
        linkedFolderId: folder.folder_id,
        locationKind: 'linked',
        rootPath: folder.absolute_root_path,
        task,
        onDirectory: (relativePath) => directories.push(relativePath),
      });
      await directoryIndex.publish(folder.folder_id, directories, directoryVersion, () => this.yieldReconciliation(task));
      if (process.env.SERPENT_REFRESH_STAGE_LOG === '1') {
        this.options.onDiagnostic?.({
          scope: 'open.refresh-managed-assets.source-scan',
          error: null,
          context: {
            libraryId: task.libraryId,
            generation: task.generation,
            reason: task.reason,
            locationKind: 'linked',
            linkedRootIndex,
            linkedRootCount: linkedFolderRows.length,
            scoped: scopedLinkedFolderIds !== undefined,
            entryCount: entries.length,
            durationMs: Math.round((performance.now() - linkedScanStartedAt) * 100) / 100,
          },
        });
      }
      for (const entry of entries) {
        entry.assetId = existingAssetIdsByIdentity.get(portablePathIdentity(entry.relativePath));
      }
      linkedEntriesByFolder.set(folder.folder_id, entries);
      await this.yieldReconciliation(task);
    }

    const managedScanStartedAt = performance.now();
    const managedEntries = scopedLinkedFolderIds === undefined
      ? await this.enumerateSourcesAsync({
          errorCode: 'IMPORT_APPLY_FAILED',
          explicitlyIgnored: (relativePath, pathKind) => this.isExplicitlyIgnored(
            openLibrary,
            'managed',
            null,
            relativePath,
            pathKind,
          ),
          libraryId: task.libraryId,
          locationKind: 'managed',
          rootPath: this.assetsPath(openLibrary),
          task,
        })
      : [];
    if (scopedLinkedFolderIds === undefined && process.env.SERPENT_REFRESH_STAGE_LOG === '1') {
      this.options.onDiagnostic?.({
        scope: 'open.refresh-managed-assets.source-scan',
        error: null,
        context: {
          libraryId: task.libraryId,
          generation: task.generation,
          reason: task.reason,
          locationKind: 'managed',
          scoped: false,
          entryCount: managedEntries.length,
          durationMs: Math.round((performance.now() - managedScanStartedAt) * 100) / 100,
        },
      });
    }
    for (const entry of managedEntries) {
      entry.assetId = existingManagedAssetIdsByIdentity.get(portablePathIdentity(entry.relativePath));
    }
    return {
      linkedEntriesByFolder,
      managedEntries,
      ...(scopedLinkedFolderIds === undefined ? {} : { scopedLinkedFolderIds }),
      existingLinkedAssetIdsByFolder,
      existingManagedAssetIdsByIdentity,
    };
  },

  async applyDiscoveredAssetsInBatches(this: LibraryServiceHost, 
    task: OpenReconciliationTask,
    discovery: RefreshManagedAssetsDiscovery,
  ): Promise<AssetRefreshResult & { importedAssets: Array<{ assetId: string; linkedFolderId?: string }> }> {
    const batchSize = this.openById.get(task.libraryId)?.summary.networkStorage ? 16 : 64;
    let changedCount = 0;
    let missingCount = 0;
    const importedAssets: Array<{ assetId: string; linkedFolderId?: string }> = [];
    const apply = async (entries: DiscoveredSourceEntry[], linkedFolderId?: string): Promise<void> => {
      for (let offset = 0; offset < entries.length; offset += batchSize) {
        this.assertReconciliationActive(task);
        const batch = entries.slice(offset, offset + batchSize);
        const batchDiscovery: RefreshManagedAssetsDiscovery = {
          linkedEntriesByFolder: linkedFolderId === undefined
            ? new Map()
            : new Map([[linkedFolderId, batch]]),
          managedEntries: linkedFolderId === undefined ? batch : [],
          existingLinkedAssetIdsByFolder: discovery.existingLinkedAssetIdsByFolder,
          existingManagedAssetIdsByIdentity: discovery.existingManagedAssetIdsByIdentity,
          movedLinkedAssetsReconciled: true,
        };
        const result = this.refreshManagedAssets(task.libraryId, {
          assetIds: batch.flatMap((entry) => entry.assetId ?? []),
          discovery: batchDiscovery,
          onDiscoveredNewAssets: (items) => {
            importedAssets.push(...items);
          },
        });
        changedCount += result.changedCount;
        missingCount += result.missingCount;
        await this.yieldReconciliation(task);
      }
    };
    for (const [folderId, entries] of discovery.linkedEntriesByFolder) {
      await apply(entries, folderId);
    }
    await apply(discovery.managedEntries);
    return { changedCount, missingCount, importedAssets };
  },

  refreshManagedAssetsImpl(this: LibraryServiceHost, 
    libraryId: string,
    options?: RefreshManagedAssetsOptions,
  ): AssetRefreshResult {
    const openLibrary = this.requireOpenLibrary(libraryId);
    // Serpent-4bdd26 收编 codex/large-library-performance@15f3325c：
    // assetIds 限定已有资产的 stat/revision 对账范围；空列表仍表示“只发现
    // 新文件”，而带 discovery 的非空列表还可以复用同一批异步文件快照来
    // 对账已有资产。discoverSources=false 跳过文件系统枚举（仅缺失资产
    // 批次走 fallback lstat）。
    const assetIds = options?.assetIds;
    type RefreshAssetRow = {
      asset_id: string;
      location_kind: 'managed' | 'linked';
      linked_folder_id: string | null;
      relative_file_path: string;
      current_revision_id: string;
      revision_row_id: string | null;
      availability: 'available' | 'missing';
      byte_size: number | null;
      modified_at: string | null;
      content_fingerprint: string | null;
      source_device: string | null;
      source_inode: string | null;
    };
    const queryBefore = (placeholders?: string): string =>
      `SELECT a.asset_id, a.location_kind, a.linked_folder_id, a.relative_file_path,
              a.current_revision_id, r.revision_id AS revision_row_id,
              a.availability, r.byte_size, r.modified_at,
              r.content_fingerprint, a.source_device, a.source_inode
        FROM assets a
         LEFT JOIN revisions r ON r.revision_id = a.current_revision_id
        WHERE a.deleted_at IS NULL${placeholders === undefined
          ? ''
          : placeholders === ''
            ? ' AND 1 = 0'
            : ` AND a.asset_id IN (${placeholders})`}
        ORDER BY a.relative_file_path`;
    const discoverSources = options?.discoverSources ?? true;
    const discovery = discoverSources
      ? options?.discovery ?? this.collectManagedAssetDiscovery(openLibrary)
      : undefined;
    if (discovery) this.reconcileMovedLinkedAssets(openLibrary, discovery);
    // Serpent-onch 风格分阶段计时：SERPENT_REFRESH_STAGE_LOG=1 时输出各阶段耗时，
    // 用于大库全量对账的归因（Serpent-4bdd26）。生产默认关闭。
    const stageLog = process.env.SERPENT_REFRESH_STAGE_LOG === '1';
    const stageStartedAt = stageLog ? performance.now() : 0;
    let stageMark = stageStartedAt;
    const markStage = (label: string): void => {
      if (!stageLog) return;
      const now = performance.now();
      console.error(JSON.stringify({
        scope: 'refresh.managed-assets.stage',
        libraryId,
        stage: label,
        durationMs: Math.round((now - stageMark) * 100) / 100,
      }));
      stageMark = now;
    };
    const requestedAssetIds = assetIds === undefined ? undefined : [...new Set(assetIds)];
    const before = requestedAssetIds === undefined
      ? openLibrary.connection.prepare(queryBefore()).all() as RefreshAssetRow[]
      : sqliteAllInChunks<string, RefreshAssetRow>({
          connection: openLibrary.connection,
          values: requestedAssetIds,
          buildSql: queryBefore,
        });
    markStage('before-query');

    // A refresh can also be triggered by a watcher or an explicit client
    // command, not only by the async open owner. Prepare any needed content
    // identity before the transaction for those callers too. The open path
    // already carries an async fingerprint on each discovery entry; ordinary
    // refreshes use a synchronous preflight. If a source appears in the small
    // race after that preflight, the commit below is deliberately conservative
    // and stores a null fingerprint rather than reading the file under the
    // SQLite writer lock (0032 §7/§14).
    const managedPreflightByIdentity = new Map(
      (discovery?.managedEntries ?? []).map((entry) => [
        portablePathIdentity(entry.relativePath),
        entry,
      ]),
    );
    const linkedPreflightByKey = new Map<string, DiscoveredSourceEntry>();
    const linkedPreflightByAssetId = new Map<string, DiscoveredSourceEntry>();
    for (const [folderId, entries] of discovery?.linkedEntriesByFolder ?? []) {
      for (const entry of entries) {
        linkedPreflightByKey.set(
          `${folderId}\u0000${portablePathIdentity(entry.relativePath)}`,
          entry,
        );
        if (entry.assetId !== undefined) linkedPreflightByAssetId.set(entry.assetId, entry);
      }
    }
    const preflightSourceByAssetId = new Map<string, {
      byteSize: number;
      modifiedAt: string;
      fingerprint?: string;
    }>();
    const preflightFingerprintFor = (
      asset: (typeof before)[number],
      entry: DiscoveredSourceEntry | undefined,
    ): void => {
      let byteSize: number;
      let modifiedAt: string;
      let sourcePath: string | undefined;
      if (entry) {
        byteSize = entry.byteSize;
        modifiedAt = entry.modifiedAt;
      } else if (options?.discoverSources === false) {
        sourcePath = asset.location_kind === 'linked'
          ? this.linkedAssetPath(openLibrary, asset.linked_folder_id, asset.relative_file_path)
          : this.folderPath(openLibrary, asset.relative_file_path);
        let fileStat: BigIntStats | Stats;
        try {
          fileStat = this.options.assetLstat
            ? this.options.assetLstat(sourcePath)
            : lstatSync(sourcePath, { bigint: true });
        } catch (error) {
          if (isUnreadablePathError(error)) return;
          throw new LibraryServiceError('IMPORT_APPLY_FAILED', { cause: error });
        }
        if (fileStat.isSymbolicLink() || !fileStat.isFile()) return;
        byteSize = Number(fileStat.size);
        modifiedAt = new Date(Number(fileStat.mtimeMs)).toISOString();
      } else {
        return;
      }
      if (!Number.isSafeInteger(byteSize)) {
        throw new LibraryServiceError('IMPORT_APPLY_FAILED', {
          reason: 'UNSUPPORTED_FILE_ENTRY',
        });
      }

      const previousModifiedAt = asset.modified_at ?? '';
      const previousByteSize = asset.byte_size ?? -1;
      const timestampEquivalent = Math.abs(Date.parse(modifiedAt) - Date.parse(previousModifiedAt)) <= 1;
      const byteChanged = byteSize !== previousByteSize;
      const mtimeChanged = modifiedAt !== previousModifiedAt && !timestampEquivalent;
      const sourceChanged = byteChanged || mtimeChanged || !asset.revision_row_id;
      let fingerprint: string | undefined;
      if (sourceChanged) {
        // Discovery already stat'ed and validated every unchanged entry.
        // Resolve/validate the path again only when this row is about to read
        // or replace source identity; doing it for every stable asset repeated
        // root + ancestor lstat/realpath calls on network libraries.
        sourcePath ??= asset.location_kind === 'linked'
          ? this.linkedAssetPath(
            openLibrary,
            asset.linked_folder_id,
            entry?.relativePath ?? asset.relative_file_path,
          )
          : this.folderPath(
            openLibrary,
            entry?.relativePath ?? asset.relative_file_path,
          );
        fingerprint = entry?.contentFingerprint ?? this.computeContentFingerprint(sourcePath);
      }
      preflightSourceByAssetId.set(asset.asset_id, {
        byteSize,
        modifiedAt,
        ...(fingerprint === undefined ? {} : { fingerprint }),
      });
    };
    for (const asset of before) {
      const entry = asset.location_kind === 'linked'
        ? linkedPreflightByKey.get(
          `${asset.linked_folder_id ?? ''}\u0000${portablePathIdentity(asset.relative_file_path)}`,
        ) ?? linkedPreflightByAssetId.get(asset.asset_id)
        : managedPreflightByIdentity.get(portablePathIdentity(asset.relative_file_path));
      preflightFingerprintFor(asset, entry);
    }
    markStage('precompute-fingerprints');

    let changedCount = 0;
    let missingCount = 0;
    const discoveredAssetIds: string[] = [];
    const newlyDiscoveredAssets: Array<{ assetId: string; linkedFolderId?: string }> = [];
    // Serpent-4bdd26: per-file stats gathered once by the enumerations below
    // and consumed by the comparison loop, so a full refresh costs one lstat
    // per file instead of two (measured ~10ms per round trip on SMB).
    const linkedSnapshot = new Map<string, DiscoveredSourceEntry>();

    openLibrary.connection.transaction(() => {
      if (!discovery) this.reconcileLinkedFolderStatuses(openLibrary);
      const folderNow = new Date().toISOString();
      // Each discovery batch carries one bounded filesystem snapshot. Reuse
      // the caller's identity maps so this loop does not rescan all 20k asset
      // identities for every 64-file transaction.
      const linkedFolderIds = discovery === undefined
        ? []
        : [...discovery.linkedEntriesByFolder.keys()];
      const inFlight = linkedFolderIds.length || before.some(asset => asset.location_kind === 'linked')
        ? pendingLinkedPaths(openLibrary) : undefined;
      const linkedFolderRows = linkedFolderIds.length === 0
        ? []
        : withSqliteInPredicate(
          openLibrary.connection,
          'folder_id',
          linkedFolderIds,
          (sql, params) =>
            openLibrary.connection
              .prepare(
                `SELECT folder_id, absolute_root_path, status
                   FROM linked_folders
                  WHERE ${sql}`,
              )
              .all(...params) as Array<{
                folder_id: string;
                absolute_root_path: string;
                status: 'available' | 'offline';
              }>,
        );
      for (const folder of linkedFolderRows) {
        if (this.linkedRootIsGone(folder.absolute_root_path)) continue;

        const existingIdentities = discovery?.existingLinkedAssetIdsByFolder?.get(folder.folder_id)
          ?? new Map(
            (openLibrary.connection
              .prepare('SELECT asset_id, path_identity FROM assets WHERE linked_folder_id = ?')
              .all(folder.folder_id) as Array<{ asset_id: string; path_identity: string }>)
              .map((row) => [row.path_identity, row.asset_id] as const),
          );
        const insertAsset = openLibrary.connection.prepare(
          `INSERT INTO assets
             (asset_id, location_kind, managed_folder_id, linked_folder_id, relative_file_path,
              path_identity, current_revision_id, availability, source_device, source_inode,
              created_at, updated_at)
           VALUES (?, 'linked', NULL, ?, ?, ?, NULL, 'available', ?, ?, ?, ?)`,
        );
        const insertRevision = openLibrary.connection.prepare(
          `INSERT INTO revisions
             (revision_id, asset_id, parent_revision_id, byte_size, modified_at,
              original_filename, origin, accepted_at)
           VALUES (?, ?, NULL, ?, ?, ?, 'external_change', ?)`,
        );
        const setCurrentRevision = openLibrary.connection.prepare(
          'UPDATE assets SET current_revision_id = ?, updated_at = ? WHERE asset_id = ?',
        );
        for (const entry of discovery?.linkedEntriesByFolder.get(folder.folder_id) ?? []) {
          // Serpent-4bdd26: the enumeration already lstat'ed every file; keep
          // its size/mtime so the comparison loop below reuses one stat per
          // file instead of issuing a second network round trip per asset.
          linkedSnapshot.set(
            `${folder.folder_id}\u0000${portablePathIdentity(entry.relativePath)}`,
            entry,
          );
          const pathIdentity = portablePathIdentity(entry.relativePath);
          if (existingIdentities.has(pathIdentity) ||
              inFlight?.has([folder.folder_id, pathIdentity].join('\u0000'))) continue;
          const assetId = randomUUID();
          const revisionId = randomUUID();
          insertAsset.run(
            assetId,
            folder.folder_id,
            entry.relativePath,
            pathIdentity,
            entry.sourceDevice ?? null,
            entry.sourceInode ?? null,
            folderNow,
            folderNow,
          );
          insertRevision.run(
            revisionId,
            assetId,
            entry.byteSize,
            entry.modifiedAt,
            entry.originalFilename,
            folderNow,
          );
          setCurrentRevision.run(revisionId, folderNow, assetId);
          existingIdentities.set(pathIdentity, assetId);
          this.syncAssetSearchContent(openLibrary.connection, assetId);
          discoveredAssetIds.push(assetId);
          newlyDiscoveredAssets.push({ assetId, linkedFolderId: folder.folder_id });
          changedCount += 1;
        }
      }

      const folderRows = openLibrary.connection
        .prepare(
          'SELECT folder_id, parent_folder_id, name, relative_path, path_identity, created_at, appearance_glyph_kind, appearance_glyph_value, appearance_color_id FROM managed_folders ORDER BY relative_path',
        )
        .all() as ManagedFolderRow[];
      const foldersByPath = new Map(folderRows.map((folder) => [folder.path_identity, folder]));
      const existingManagedIdentities = discovery?.existingManagedAssetIdsByIdentity
        ?? new Map(
          (openLibrary.connection
            .prepare("SELECT asset_id, path_identity FROM assets WHERE location_kind = 'managed'")
            .all() as Array<{ asset_id: string; path_identity: string }>)
            .map((row) => [row.path_identity, row.asset_id] as const),
        );
      const managedEntries = discovery?.managedEntries ?? [];
      markStage('enumerate-managed');
      // Serpent-4bdd26: reuse the enumeration stats for the comparison loop —
      // one lstat per file instead of two on the whole-library refresh.
      const managedSnapshot = new Map(
        managedEntries.map((entry) => [
          portablePathIdentity(entry.relativePath),
          entry,
        ]),
      );
      markStage('managed-snapshot');
      const directoriesNeeded = new Set<string>();
      for (const entry of managedEntries) {
        let directory = path.posix.dirname(entry.relativePath);
        while (directory !== '.') {
          directoriesNeeded.add(directory);
          directory = path.posix.dirname(directory);
        }
      }
      for (const relativeDirectory of [...directoriesNeeded].sort()) {
        const directoryIdentity = portablePathIdentity(relativeDirectory);
        if (foldersByPath.has(directoryIdentity)) continue;
        const parentPath = path.posix.dirname(relativeDirectory);
        const parentIdentity = parentPath === '.' ? undefined : portablePathIdentity(parentPath);
        const folder: ManagedFolderRow = {
          folder_id: randomUUID(),
          parent_folder_id:
            parentIdentity === undefined
              ? null
              : (foldersByPath.get(parentIdentity)?.folder_id ?? null),
          name: path.posix.basename(relativeDirectory),
          relative_path: relativeDirectory,
          path_identity: directoryIdentity,
        };
        if (parentPath !== '.' && folder.parent_folder_id === null) continue;
        openLibrary.connection
          .prepare(
            `INSERT INTO managed_folders
               (folder_id, parent_folder_id, name, relative_path, path_identity, created_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(
            folder.folder_id,
            folder.parent_folder_id,
            folder.name,
            folder.relative_path,
            folder.path_identity,
            folderNow,
          );
        foldersByPath.set(directoryIdentity, folder);
      }
      const insertManagedAsset = openLibrary.connection.prepare(
        `INSERT INTO assets
           (asset_id, location_kind, managed_folder_id, linked_folder_id, relative_file_path,
            path_identity, current_revision_id, availability, created_at, updated_at)
         VALUES (?, 'managed', ?, NULL, ?, ?, NULL, 'available', ?, ?)`,
      );
      const insertManagedRevision = openLibrary.connection.prepare(
        `INSERT INTO revisions
           (revision_id, asset_id, parent_revision_id, byte_size, modified_at,
            original_filename, origin, accepted_at)
         VALUES (?, ?, NULL, ?, ?, ?, 'external_change', ?)`,
      );
      const setManagedCurrentRevision = openLibrary.connection.prepare(
        'UPDATE assets SET current_revision_id = ?, updated_at = ? WHERE asset_id = ?',
      );
      for (const entry of managedEntries) {
        const pathIdentity = portablePathIdentity(entry.relativePath);
        if (existingManagedIdentities.has(pathIdentity)) continue;
        const directory = path.posix.dirname(entry.relativePath);
        const managedFolderId =
          directory === '.'
            ? null
            : (foldersByPath.get(portablePathIdentity(directory))?.folder_id ?? null);
        if (directory !== '.' && managedFolderId === null) continue;
        const assetId = randomUUID();
        const revisionId = randomUUID();
        insertManagedAsset.run(
          assetId,
          managedFolderId,
          entry.relativePath,
          pathIdentity,
          folderNow,
          folderNow,
        );
        insertManagedRevision.run(
          revisionId,
          assetId,
          entry.byteSize,
          entry.modifiedAt,
          entry.originalFilename,
          folderNow,
        );
        setManagedCurrentRevision.run(revisionId, folderNow, assetId);
        existingManagedIdentities.set(pathIdentity, assetId);
        this.syncAssetSearchContent(openLibrary.connection, assetId);
        discoveredAssetIds.push(assetId);
        newlyDiscoveredAssets.push({ assetId });
        if (this.thumbnailEligible(openLibrary.summary.libraryId, entry.relativePath)) {
          openLibrary.connection
            .prepare(
              `INSERT OR IGNORE INTO jobs
                 (job_id, library_id, asset_id, revision_id, kind, status, priority,
                  progress, attempt_count, created_at, updated_at)
               VALUES (?, ?, ?, ?, 'generate_thumbnail', 'queued', 0, 0.0, 0, ?, ?)`,
            )
            .run(randomUUID(), libraryId, assetId, revisionId, folderNow, folderNow);
        }
        changedCount += 1;
      }

      // 离线链接根（root 目录不可用）已由 reconcileLinkedFolderStatuses 置为
      // offline；其资产的缺失属于「目录整体离线」，status-changed 日志已覆盖，
      // 不做逐资产 asset-missing 刷屏（Serpent-c2d052）。
      const offlineLinkedFolderIds = new Set(
        (openLibrary.connection
          .prepare("SELECT folder_id FROM linked_folders WHERE status = 'offline'")
          .all() as Array<{ folder_id: string }>).map((row) => row.folder_id),
      );
      for (const asset of before) {
        if (
          asset.location_kind === 'managed' &&
          openLibrary.preservedRelinkPathIdentities.has(
            portablePathIdentity(asset.relative_file_path),
          )
        ) {
          continue;
        }
        // Serpent-4bdd26: the enumerations above already lstat'ed every
        // source file; consult that snapshot first and only fall back to a
        // direct lstat for rows it cannot cover (e.g. an offline linked root
        // skipped by its enumeration, or ignore-rule edge cases).
        const snapshotKey = asset.location_kind === 'linked'
          ? `${asset.linked_folder_id ?? ''}\u0000${portablePathIdentity(asset.relative_file_path)}`
          : portablePathIdentity(asset.relative_file_path);
        if (asset.location_kind === 'linked' && inFlight?.has(snapshotKey)) continue;
        const snapshotEntry = asset.location_kind === 'linked'
          ? linkedPreflightByAssetId.get(asset.asset_id)
            ?? linkedSnapshot.get(snapshotKey)
          : managedSnapshot.get(snapshotKey);
        const pathChanged = asset.location_kind === 'linked'
          && snapshotEntry !== undefined
          && portablePathIdentity(asset.relative_file_path)
            !== portablePathIdentity(snapshotEntry.relativePath);
        const preflightSource = preflightSourceByAssetId.get(asset.asset_id);
        let snapshotByteSize: number | null = null;
        let snapshotModifiedAt: string | null = null;
        // Serpent-4bdd26: only the fallback path needs a fully validated
        // absolute path. folderPath()/linkedAssetPath() lstat every path
        // component (symlink-escape guard) — ~290ms per 20k rows — which is
        // pure waste when the enumeration just walked that exact tree with
        // its own symlink checks. Content fingerprints resolve lazily below.
        const resolveAssetPath = (): string =>
          asset.location_kind === 'linked'
            ? this.linkedAssetPath(openLibrary, asset.linked_folder_id, asset.relative_file_path)
            : this.folderPath(openLibrary, asset.relative_file_path);
        let fileStat: BigIntStats | Stats | undefined;
        if (snapshotEntry) {
          snapshotByteSize = Number.isSafeInteger(snapshotEntry.byteSize)
            ? snapshotEntry.byteSize
            : null;
          snapshotModifiedAt = snapshotEntry.modifiedAt;
        } else {
          try {
            fileStat = this.options.assetLstat
              ? this.options.assetLstat(resolveAssetPath())
              : lstatSync(resolveAssetPath(), { bigint: true });
          } catch (error) {
            if (isUnreadablePathError(error)) {
              fileStat = undefined;
            } else {
              throw new LibraryServiceError('IMPORT_APPLY_FAILED', { cause: error });
            }
          }
        }
        const sourceDevice = asset.location_kind === 'linked'
          ? snapshotEntry?.sourceDevice
            ?? (fileStat === undefined ? null : String(fileStat.dev))
          : null;
        const sourceInode = asset.location_kind === 'linked'
          ? snapshotEntry?.sourceInode
            ?? (fileStat === undefined ? null : String(fileStat.ino))
          : null;
        const statIsFile = snapshotEntry
          ? true
          : Boolean(fileStat?.isFile() && !fileStat.isSymbolicLink());
        if (!snapshotEntry && (!fileStat || !statIsFile)) {
          if (asset.availability === 'available') {
            openLibrary.connection
              .prepare("UPDATE assets SET availability = 'missing', updated_at = ? WHERE asset_id = ?")
              .run(new Date().toISOString(), asset.asset_id);
            changedCount += 1;
            missingCount += 1;
            // 仅对「链接资产 + 文件夹未离线」的逐文件缺失打日志：managed 资产
            // 不属链接磁盘同步；文件夹整体离线由 status-changed 覆盖，避免
            // 整目录 N 条刷屏（Serpent-c2d052）。
            if (
              asset.location_kind === 'linked'
              && !offlineLinkedFolderIds.has(asset.linked_folder_id ?? '')
            ) {
              this.diagnose('linked-folder.sync.asset-missing', 'External file disappeared from disk; asset marked missing', {
                libraryId: openLibrary.summary.libraryId,
                assetId: asset.asset_id,
                locationKind: asset.location_kind,
                linkedFolderId: asset.linked_folder_id,
                relativeFilePath: asset.relative_file_path,
              });
            }
          }
          continue;
        }

        const byteSize = snapshotEntry
          ? snapshotByteSize!
          : Number(fileStat!.size);
        if (!Number.isSafeInteger(byteSize)) {
          throw new LibraryServiceError('IMPORT_APPLY_FAILED', {
            reason: 'UNSUPPORTED_FILE_ENTRY',
          });
        }
        // BigIntStats exposes integer mtimeMs while Stats may retain a fractional
        // value whose prebuilt Date rounds differently. Normalize both to the
        // filesystem millisecond used when linked/import revisions are created.
        const modifiedAt = snapshotModifiedAt
          ?? new Date(Number(fileStat!.mtimeMs)).toISOString();
        const currentRelativePath = snapshotEntry?.relativePath ?? asset.relative_file_path;
        if (!asset.revision_row_id) {
          // A dangling current_revision_id (or a NULL revision after a partial
          // write) must stay visible until this source-backed repair completes.
          // Rebuild the durable revision from the file instead of dropping the
          // asset from browse results through an inner join.
          const revisionId = randomUUID();
          const now = new Date().toISOString();
          openLibrary.connection
            .prepare(
              `INSERT INTO revisions
                 (revision_id, asset_id, parent_revision_id, byte_size, modified_at,
                  original_filename, origin, accepted_at, content_fingerprint)
               VALUES (?, ?, NULL, ?, ?, ?, 'external_change', ?, ?)`,
            )
            .run(
              revisionId,
              asset.asset_id,
              byteSize,
              modifiedAt,
              path.posix.basename(currentRelativePath),
              now,
              snapshotEntry?.contentFingerprint
                ?? preflightSource?.fingerprint
                ?? null,
            );
          openLibrary.connection
            .prepare(
              `UPDATE assets
                  SET current_revision_id = ?, availability = 'available',
                      relative_file_path = ?, path_identity = ?, source_device = ?,
                      source_inode = ?, updated_at = ?
                WHERE asset_id = ?`,
            )
            .run(
              revisionId,
              currentRelativePath,
              portablePathIdentity(currentRelativePath),
              sourceDevice,
              sourceInode,
              now,
              asset.asset_id,
            );
          if (
            this.thumbnailEligible(openLibrary.summary.libraryId, currentRelativePath)
            && !this.isExplicitlyIgnored(
              openLibrary,
              asset.location_kind,
              asset.linked_folder_id,
              currentRelativePath,
              'asset',
            )
          ) {
            openLibrary.connection
              .prepare(
                `INSERT OR IGNORE INTO jobs
                   (job_id, library_id, asset_id, revision_id, kind, status, priority,
                    progress, attempt_count, created_at, updated_at)
                 VALUES (?, ?, ?, ?, 'generate_thumbnail', 'queued', 0, 0.0, 0, ?, ?)`,
              )
              .run(randomUUID(), libraryId, asset.asset_id, revisionId, now, now);
          }
          this.syncAssetSearchContent(openLibrary.connection, asset.asset_id);
          discoveredAssetIds.push(asset.asset_id);
          changedCount += 1;
          continue;
        }
        // On APFS, fs.utimes() can restore an ISO millisecond as one microsecond
        // less (for example .178000 -> .177999), which crosses the Date floor and
        // used to create a phantom revision when a missing file reappeared. Only
        // tolerate that one-millisecond representation edge while restoring a
        // missing asset; available-file refreshes retain exact change detection.
        // Files copied from an exported library can round an ISO millisecond
        // timestamp by one millisecond on APFS/NTFS. Treat that representation
        // edge as equivalent for both available and reappearing assets; a
        // genuine source edit is still represented by a larger timestamp or
        // byte-size change.
        const previousModifiedAt = asset.modified_at ?? '';
        const previousByteSize = asset.byte_size ?? -1;
        const timestampEquivalent = Math.abs(Date.parse(modifiedAt) - Date.parse(previousModifiedAt)) <= 1;
        const byteChanged = byteSize !== previousByteSize;
        const mtimeChanged = modifiedAt !== previousModifiedAt && !timestampEquivalent;
        // Serpent-1tio: a library copied to another platform (zip export →
        // extraction) rewrites every file mtime while the bytes stay identical.
        // mtime alone would re-import the whole library and orphan the exported
        // artifacts. When only the mtime moved and the size matches, verify the
        // content fingerprint: a match keeps the revision (and its artifacts);
        // a NULL stored fingerprint means the revision was never verified —
        // backfill it from the file and treat the copy as unchanged.
        let statChanged = byteChanged || mtimeChanged;
        let fingerprint: string | null = null;
        if (statChanged) {
          // Open reconciliation precomputes this asynchronously before the
          // transaction. Non-open refresh callers retain the synchronous
          // preflight. A race that is not covered by either snapshot is
          // treated conservatively; it must never cause file I/O while the
          // bounded SQLite transaction is open.
          fingerprint = snapshotEntry?.contentFingerprint
            ?? preflightSource?.fingerprint
            ?? null;
          if (!byteChanged && mtimeChanged && fingerprint !== null) {
            const stored = asset.content_fingerprint;
            if (stored === null) {
              // Backfill also adopts the file's mtime: otherwise every later
              // refresh would re-hash the file (mtime still differs) while
              // the content is known identical.
              openLibrary.connection
                .prepare(
                  'UPDATE revisions SET content_fingerprint = ?, modified_at = ? WHERE revision_id = ?',
                )
                .run(fingerprint, modifiedAt, asset.current_revision_id);
              statChanged = false;
            } else if (fingerprint === stored) {
              statChanged = false;
            }
          }
        }
        const now = new Date().toISOString();
        if (statChanged) {
          const revisionId = randomUUID();
          openLibrary.connection
            .prepare(
              `INSERT INTO revisions
                 (revision_id, asset_id, parent_revision_id, byte_size, modified_at,
                  original_filename, origin, accepted_at, content_fingerprint)
               VALUES (?, ?, ?, ?, ?, ?, 'external_change', ?, ?)`,
            )
            .run(
              revisionId,
              asset.asset_id,
              asset.current_revision_id,
              byteSize,
              modifiedAt,
              path.posix.basename(currentRelativePath),
              now,
              fingerprint,
            );
          openLibrary.connection
            .prepare(
              `UPDATE assets
                  SET current_revision_id = ?, availability = 'available',
                      relative_file_path = ?, path_identity = ?, source_device = ?,
                      source_inode = ?, updated_at = ?
                WHERE asset_id = ?`,
            )
            .run(
              revisionId,
              currentRelativePath,
              portablePathIdentity(currentRelativePath),
              sourceDevice,
              sourceInode,
              now,
              asset.asset_id,
            );
          // Invalidate old revision artifacts
          openLibrary.connection
            .prepare(
              `UPDATE revision_artifacts
                  SET invalidated_at = ?
                WHERE revision_id = ?
                  AND invalidated_at IS NULL`,
            )
            .run(now, asset.current_revision_id);
          // Enqueue only decodable media; unsupported assets keep their normal
          // file icon and never churn through a permanently failing queue.
          if (
            this.thumbnailEligible(openLibrary.summary.libraryId, currentRelativePath)
            && !this.isExplicitlyIgnored(
              openLibrary,
              asset.location_kind,
              asset.linked_folder_id,
              currentRelativePath,
              'asset',
            )
          ) {
            openLibrary.connection
              .prepare(
                `INSERT OR IGNORE INTO jobs
                   (job_id, library_id, asset_id, revision_id, kind, status, priority,
                    progress, attempt_count, created_at, updated_at)
                 VALUES (?, ?, ?, ?, 'generate_thumbnail', 'queued', 0, 0.0, 0, ?, ?)`,
              )
              .run(randomUUID(), libraryId, asset.asset_id, revisionId, now, now);
          }
          changedCount += 1;
          this.syncAssetSearchContent(openLibrary.connection, asset.asset_id);
        } else if (
          pathChanged
          || (asset.location_kind === 'linked'
            && (sourceDevice !== asset.source_device || sourceInode !== asset.source_inode))
          || asset.availability === 'missing'
        ) {
          openLibrary.connection
            .prepare(
              `UPDATE assets
                  SET relative_file_path = ?, path_identity = ?, source_device = ?,
                      source_inode = ?, availability = 'available', updated_at = ?
                WHERE asset_id = ?`,
            )
            .run(
              currentRelativePath,
              portablePathIdentity(currentRelativePath),
              sourceDevice,
              sourceInode,
              now,
              asset.asset_id,
            );
          if (pathChanged || asset.availability === 'missing') changedCount += 1;
          if (pathChanged || asset.availability === 'missing') {
            this.syncAssetSearchContent(openLibrary.connection, asset.asset_id);
          }
        }
      }
      markStage('compare-loop');
    })();
    markStage('transaction');
    this.persistSourceImageDimensionsForAssets(openLibrary, discoveredAssetIds);
    this.reconcileLinkedWatchers(openLibrary);
    markStage('post-phases');
    if (newlyDiscoveredAssets.length > 0) {
      options?.onDiscoveredNewAssets?.(newlyDiscoveredAssets);
    }

    const result = {
      changedCount,
      missingCount,
      ...(options?.includeAssets
        ? { assets: this.listAssets({ libraryId, recursive: true }) }
        : {}),
    };
    markStage(options?.includeAssets ? 'list-assets' : 'return');
    if (changedCount > 0 || missingCount > 0) {
      // refreshManagedAssets 同时对账 managed 与 linked，摘要用中性 scope，
      // 避免纯 managed 变更被误标为链接磁盘同步（Serpent-c2d052）。
      this.diagnose('assets.sync.reconciled', 'Disk reconciliation applied changes', {
        libraryId,
        changedCount,
        missingCount,
      });
    }
    return result;
  },
};
