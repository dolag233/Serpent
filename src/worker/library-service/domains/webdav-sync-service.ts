import { createHash, randomUUID } from 'node:crypto';
import { open, readFile } from 'node:fs/promises';
import { setImmediate as yieldToEventLoop } from 'node:timers/promises';
import { constants, existsSync, mkdirSync, mkdtempSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { isMissingPathError, logMediaQueueEvent, realDirectoryExists, sha256FileAtPath } from '../infra/process-and-fs-runtime';
import { emptySyncAssetMetadata, hasSyncAiLayer, metadataContentHash, type SyncAssetMetadata } from '../../sync/sync-metadata';
import path from 'node:path';
import { LibraryServiceError, type OpenLibrary, serviceError } from '../infra/domain-models-and-errors';
import { tmpdir } from 'node:os';
import { portablePathIdentity } from '../../library-rules';
import { hasTable } from '../../lenient-columns';
import { sqliteAllInChunks } from '../../sqlite-in';
import { parseManifest } from '../../sync/manifest';
import { deriveSyncCardStatus, isLocalSyncPending } from '../../../shared/sync-card-status';
import { LibraryServiceState } from '../service-core';
import { SHARP_VERSION } from '../infra/media-and-url-utils';
import type { TagSummary } from '../../../shared/asset-types';
import type { GifExtractedMetadata } from '../../gif-metadata';
import type { LibraryServiceHost } from '../service-host';

interface WebdavSnapshot {
  library: { libraryId: string; displayName: string };
  assets: Array<{
    syncId: string;
    assetId: string;
    relativePath: string;
    contentHash: string;
    size: number;
    modifiedAt: string;
    metadata?: SyncAssetMetadata;
  }>;
  missingAssets: Array<{ syncId: string; relativePath: string }>;
}

// 同步扫描和写租约心跳共享 Worker 的事件循环。逐块异步读取，
// 使单个大文件也能让出执行权，并沿用 sha256FileAtPath 的打开方式。
async function hashSyncAsset(filePath: string, buffer: Buffer): Promise<string> {
  const flags = constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW);
  const handle = await open(filePath, flags);
  try {
    const hash = createHash('sha256');
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (!bytesRead) return hash.digest('hex');
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    await handle.close();
  }
}

export interface WebdavSyncPublic {
  syncSnapshot(
    libraryId: string,
    assertActive?: () => void,
    wrapDiskIo?: <T>(work: () => Promise<T>) => Promise<T>,
  ): Promise<WebdavSnapshot>;
  applySyncContentUpdate(libraryId: string, syncId: string, relativePath: string, body: Buffer): { assetId: string; created: boolean };
  applySyncRelocate(libraryId: string, syncId: string, relativePath: string): void;
  applySyncRecycle(libraryId: string, syncId: string): void;
  applySyncConflictCopy(libraryId: string, relativePath: string, body: Buffer, conflictName: string): { syncId: string; contentHash: string; size: number };
  readSyncAssetMetadata(libraryId: string, syncId: string): SyncAssetMetadata;
  applySyncAssetMetadata(libraryId: string, syncId: string, metadata: SyncAssetMetadata): void;
  readSyncAssetContent(
    libraryId: string,
    syncId: string,
    wrapDiskIo?: <T>(work: () => Promise<T>) => Promise<T>,
  ): Promise<Buffer | null>;
  readSyncManifestCache(libraryId: string): string | null;
  beginSyncSession(libraryId: string): string;
  finishSyncSession(libraryId: string, sessionId: string, status: 'done' | 'failed' | 'cancelled', errorMessage?: string): void;
  listSyncCardStatuses(libraryId: string, assetIds: readonly string[]): Array<{ assetId: string; status: 'pending' | 'conflict' }>;
  writeSyncManifestCache(libraryId: string, manifestJson: string): void;
}

export interface WebdavSyncInternal {
  ensureAssetSyncId(openLibrary: OpenLibrary, assetId: string): string;
  readAssetSyncId(openLibrary: OpenLibrary, assetId: string): string | null;
  assetRowBySyncId(openLibrary: OpenLibrary, syncId: string): {
    asset_id: string;
    relative_file_path: string;
    location_kind: 'managed' | 'linked';
    linked_folder_id: string | null;
    current_revision_id: string | null;
  } | undefined;
  importManagedFileForSync(openLibrary: OpenLibrary, libraryId: string, relativePath: string, body: Buffer): string;
  bindSyncIdAndRelocate(libraryId: string, assetId: string, syncId: string, relativePath: string): void;
  pruneEmptyManagedFoldersAfterSyncRelocate(openLibrary: OpenLibrary, folderId: string | null): void;
  ensureManagedFolderIdForRelativeDir(openLibrary: OpenLibrary, libraryId: string, relativeDir: string): string;
  findOrCreateTagByName(openLibrary: OpenLibrary, name: string): TagSummary;
  readSyncAssetMetadataMap(openLibrary: OpenLibrary, assetIds: readonly string[]): Map<string, SyncAssetMetadata>;
  attachSyncAiLayer(openLibrary: OpenLibrary, assetIds: readonly string[], map: Map<string, SyncAssetMetadata>): void;
  libraryDisplayName(libraryId: string): string;
  persistSourceImageDimensions(openLibrary: OpenLibrary, revisionId: string, asset: {
      relative_file_path: string;
      location_kind: 'managed' | 'linked';
      linked_folder_id: string | null;
    }): { width: number; height: number } | null;
  persistExtractedImageDimensions(openLibrary: OpenLibrary, revisionId: string, size: { width: number; height: number }): boolean;
  persistGifExtractedMetadata(openLibrary: OpenLibrary, revisionId: string, metadata: GifExtractedMetadata): void;
}

export const webdavSyncDomain: WebdavSyncPublic & WebdavSyncInternal & ThisType<LibraryServiceHost> = {
  // ── 资源库同步（Serpent-xffq）────────────────────────────────────────

  /** 读取/生成资产的跨设备稳定身份（sync_id）。 */
    ensureAssetSyncId(this: LibraryServiceHost, openLibrary: OpenLibrary, assetId: string): string {
    const row = openLibrary.connection
      .prepare('SELECT sync_id FROM assets WHERE asset_id = ?')
      .get(assetId) as { sync_id: string | null } | undefined;
    if (row?.sync_id) return row.sync_id;
    const syncId = randomUUID();
    openLibrary.connection
      .prepare('UPDATE assets SET sync_id = ? WHERE asset_id = ?')
      .run(syncId, assetId);
    return syncId;
  },

  readAssetSyncId(this: LibraryServiceHost, openLibrary: OpenLibrary, assetId: string): string | null {
    const row = openLibrary.connection
      .prepare('SELECT sync_id FROM assets WHERE asset_id = ?')
      .get(assetId) as { sync_id: string | null } | undefined;
    return row?.sync_id ?? null;
  },

  assetRowBySyncId(this: LibraryServiceHost, openLibrary: OpenLibrary, syncId: string): {
    asset_id: string;
    relative_file_path: string;
    location_kind: 'managed' | 'linked';
    linked_folder_id: string | null;
    current_revision_id: string | null;
  } | undefined {
    return openLibrary.connection
      .prepare(
        `SELECT asset_id, relative_file_path, location_kind, linked_folder_id, current_revision_id
           FROM assets
          WHERE sync_id = ? AND deleted_at IS NULL`,
      )
      .get(syncId) as
      | {
          asset_id: string;
          relative_file_path: string;
          location_kind: 'managed' | 'linked';
          linked_folder_id: string | null;
          current_revision_id: string | null;
        }
      | undefined;
  },

  /**
   * 计算当前库的同步快照：每个可用资产的 syncId、内容哈希与路径。
   * 磁盘文件缺失但库内行仍在的 syncId 单独列出，供规划器从远端拉回，
   * 而不是当成用户删除去写墓碑。
   * 大库全量哈希耗时由调用方在后台执行；快照是 planSyncActions 的本地输入。
   */
  async syncSnapshot(
    this: LibraryServiceHost,
    libraryId: string,
    assertActive?: () => void,
    wrapDiskIo?: <T>(work: () => Promise<T>) => Promise<T>,
  ): Promise<WebdavSnapshot> {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const checkLibrary = (): void => {
      if (this.requireOpenLibrary(libraryId) !== openLibrary) {
        throw new LibraryServiceError('LIBRARY_NOT_OPEN');
      }
      assertActive?.();
    };
    checkLibrary();
    const assets = this.listAssets({ libraryId, recursive: true }).filter(
      (asset) => asset.deletedAt === null,
    );
    const missingAssets: WebdavSnapshot['missingAssets'] = [];
    const candidates: Array<{
      asset: (typeof assets)[number];
      absolutePath: string;
    }> = [];
    // Phase A (under admission): resolve paths and collect missing rows via SQLite.
    for (const asset of assets) {
      let absolutePath: string | undefined;
      try {
        absolutePath = this.resolveAssetPath(libraryId, asset.assetId);
      } catch {
        const syncId = this.readAssetSyncId(openLibrary, asset.assetId);
        if (syncId) missingAssets.push({ syncId, relativePath: asset.relativeFilePath });
        continue;
      }
      if (asset.availability !== 'available') {
        const syncId = this.readAssetSyncId(openLibrary, asset.assetId);
        if (syncId) missingAssets.push({ syncId, relativePath: asset.relativeFilePath });
        continue;
      }
      candidates.push({ asset, absolutePath });
    }

    // Phase B (admission released): pure filesystem checks & SHA-256 hashing so
    // interactive commands, tag writes, and AI cancels are not blocked by disk I/O.
    const runDisk = <T>(work: () => Promise<T>): Promise<T> =>
      wrapDiskIo ? wrapDiskIo(work) : work();
    const hashed = await runDisk(async () => {
      const buffer = Buffer.allocUnsafe(1024 * 1024);
      const present: Array<{ asset: (typeof assets)[number]; contentHash: string }> = [];
      const disappeared: Array<(typeof assets)[number]> = [];
      let batchStart = performance.now();
      for (const candidate of candidates) {
        if (performance.now() - batchStart >= 125) {
          await yieldToEventLoop();
          checkLibrary();
          batchStart = performance.now();
        }
        if (!existsSync(candidate.absolutePath)) {
          disappeared.push(candidate.asset);
          continue;
        }
        let contentHash: string;
        try {
          contentHash = await hashSyncAsset(candidate.absolutePath, buffer);
        } catch (error) {
          const code = (error as NodeJS.ErrnoException)?.code;
          if (code === 'ENOENT' || code === 'ENOTDIR') {
            disappeared.push(candidate.asset);
            continue;
          }
          throw error;
        }
        checkLibrary();
        present.push({ asset: candidate.asset, contentHash });
      }
      return { present, disappeared };
    });

    // Phase C (reacquired admission): re-verify row state in case a concurrent
    // non-leased operation moved or trashed an asset during Phase B, commit
    // missing sync_ids, and read metadata in bounded chunks.
    checkLibrary();
    for (const asset of hashed.disappeared) {
      const syncId = this.readAssetSyncId(openLibrary, asset.assetId);
      if (syncId) missingAssets.push({ syncId, relativePath: asset.relativeFilePath });
    }
    const liveRowByAssetId = new Map<string, { relative_file_path: string; deleted_at: string | null }>();
    const presentIds = hashed.present.map((item) => item.asset.assetId);
    for (let start = 0; start < presentIds.length; start += 512) {
      const batchIds = presentIds.slice(start, start + 512);
      const placeholders = batchIds.map(() => '?').join(', ');
      const rows = openLibrary.connection
        .prepare(
          `SELECT asset_id, relative_file_path, deleted_at
             FROM assets
            WHERE asset_id IN (${placeholders})`,
        )
        .all(...batchIds) as Array<{
          asset_id: string;
          relative_file_path: string;
          deleted_at: string | null;
        }>;
      for (const row of rows) {
        liveRowByAssetId.set(row.asset_id, row);
      }
    }
    const out: WebdavSnapshot['assets'] = [];
    for (const item of hashed.present) {
      const liveRow = liveRowByAssetId.get(item.asset.assetId);
      if (!liveRow || liveRow.deleted_at !== null) continue;
      if (liveRow.relative_file_path !== item.asset.relativeFilePath) continue;
      out.push({
        syncId: this.ensureAssetSyncId(openLibrary, item.asset.assetId),
        assetId: item.asset.assetId,
        relativePath: item.asset.relativeFilePath,
        contentHash: item.contentHash,
        size: item.asset.byteSize,
        modifiedAt: item.asset.modifiedAt,
      });
    }
    const batchSize = 512;
    for (let start = 0; start < out.length; start += batchSize) {
      await yieldToEventLoop();
      checkLibrary();
      const batch = out.slice(start, start + batchSize);
      const metadataByAssetId = this.readSyncAssetMetadataMap(openLibrary, batch.map((asset) => asset.assetId));
      for (const asset of batch) {
        asset.metadata = metadataByAssetId.get(asset.assetId) ?? emptySyncAssetMetadata();
      }
    }
    return {
      library: { libraryId, displayName: this.libraryDisplayName(libraryId) },
      assets: out,
      missingAssets,
    };
  },

  /**
   * 把同步下载的字节导入为托管资产，并落在交换格式给出的相对路径上。
   * 只按 basename 丢进根目录会让后接入设备看到扁平 assets/（真实 WebDAV 验收已复现）。
   */
    importManagedFileForSync(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    libraryId: string,
    relativePath: string,
    body: Buffer,
  ): string {
    const normalized = path.posix.normalize(relativePath.replaceAll('\\', '/'));
    if (
      normalized.length === 0
      || path.posix.isAbsolute(normalized)
      || normalized.split('/').some((segment) => segment === '.' || segment === '..')
    ) {
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { reason: 'SOURCE_NOT_FOUND' });
    }
    const destDir = path.posix.dirname(normalized);
    const basename = path.posix.basename(normalized);
    const targetFolderId = destDir === '.'
      ? undefined
      : this.ensureManagedFolderIdForRelativeDir(openLibrary, libraryId, destDir);
    const existingIds = new Set(
      (
        openLibrary.connection
          .prepare('SELECT asset_id FROM assets WHERE deleted_at IS NULL')
          .all() as Array<{ asset_id: string }>
      ).map((row) => row.asset_id),
    );
    const stageDir = mkdtempSync(path.join(tmpdir(), 'serpent-sync-import-'));
    const stagePath = path.join(stageDir, basename);
    try {
      writeFileSync(stagePath, body);
      const prepared = this.prepareOrExecuteImport({
        libraryId,
        sourceKind: 'files',
        sourcePaths: [stagePath],
        ...(targetFolderId === undefined ? {} : { targetFolderId }),
      });
      this.finishImportWithoutUserDecision(prepared, {
        suspectedDuplicate: 'create-copy',
        nameConflict: 'keep-both',
      });
    } finally {
      rmSync(stageDir, { force: true, recursive: true });
    }
    const created = (
      openLibrary.connection
        .prepare(
          `SELECT asset_id, relative_file_path
             FROM assets
            WHERE deleted_at IS NULL`,
        )
        .all() as Array<{ asset_id: string; relative_file_path: string }>
    ).filter((row) => !existingIds.has(row.asset_id));
    const matched = created.find((row) =>
      portablePathIdentity(row.relative_file_path) === portablePathIdentity(normalized)
    ) ?? created.at(-1);
    if (!matched) {
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { reason: 'SOURCE_NOT_FOUND' });
    }
    return matched.asset_id;
  },

  bindSyncIdAndRelocate(this: LibraryServiceHost, 
    libraryId: string,
    assetId: string,
    syncId: string,
    relativePath: string,
  ): void {
    const openLibrary = this.requireOpenLibrary(libraryId);
    openLibrary.connection
      .prepare('UPDATE assets SET sync_id = ? WHERE asset_id = ?')
      .run(syncId, assetId);
    const current = openLibrary.connection
      .prepare('SELECT relative_file_path FROM assets WHERE asset_id = ?')
      .get(assetId) as { relative_file_path: string } | undefined;
    if (
      current
      && portablePathIdentity(current.relative_file_path) !== portablePathIdentity(relativePath)
    ) {
      this.applySyncRelocate(libraryId, syncId, relativePath);
    }
  },

  /**
   * 应用远端下载内容：本地无该 syncId 资产时导入为新资产并绑定 syncId；
   * 已存在时覆盖文件并创建新 revision（external_change 管线，缩略图重建）。
   * 返回本地 assetId。
   */
    applySyncContentUpdate(this: LibraryServiceHost, 
    libraryId: string,
    syncId: string,
    relativePath: string,
    body: Buffer,
  ): { assetId: string; created: boolean } {
    const openLibrary = this.requireOpenLibrary(libraryId);
    this.assertLibraryWritable(openLibrary);
    const existing = this.assetRowBySyncId(openLibrary, syncId);
    if (!existing) {
      return this.withSyncReplay(() => {
        const assetId = this.importManagedFileForSync(openLibrary, libraryId, relativePath, body);
        this.bindSyncIdAndRelocate(libraryId, assetId, syncId, relativePath);
        return { assetId, created: true };
      });
    }

    // 已存在：覆盖文件 + 新 revision。
    return this.withSyncReplay(() => {
      const absolutePath = existing.location_kind === 'linked'
        ? this.linkedAssetPath(openLibrary, existing.linked_folder_id, existing.relative_file_path)
        : this.folderPath(openLibrary, existing.relative_file_path);
      mkdirSync(path.dirname(absolutePath), { recursive: true });
      writeFileSync(absolutePath, body);
      const stat = statSync(absolutePath);
      const now = new Date().toISOString();
      const fingerprint = sha256FileAtPath(absolutePath);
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
          existing.asset_id,
          existing.current_revision_id,
          stat.size,
          stat.mtime.toISOString(),
          path.posix.basename(existing.relative_file_path),
          now,
          fingerprint,
        );
      openLibrary.connection
        .prepare(
          `UPDATE assets
              SET current_revision_id = ?, availability = 'available', updated_at = ?
            WHERE asset_id = ?`,
        )
        .run(revisionId, now, existing.asset_id);
      openLibrary.connection
        .prepare(
          `UPDATE revision_artifacts
              SET invalidated_at = ?
            WHERE revision_id = ? AND invalidated_at IS NULL`,
        )
        .run(now, existing.current_revision_id);
      if (
        this.thumbnailEligible(libraryId, existing.relative_file_path)
        && !this.isExplicitlyIgnored(
          openLibrary,
          existing.location_kind,
          existing.linked_folder_id,
          existing.relative_file_path,
          'asset',
        )
      ) {
        openLibrary.connection
          .prepare(
            `INSERT OR IGNORE INTO jobs
               (job_id, library_id, asset_id, revision_id, kind, status, priority,
                progress, attempt_count, created_at, updated_at)
             VALUES (?, ?, ?, ?, 'generate_thumbnail', 'queued', 300, 0.0, 0, ?, ?)`,
          )
          .run(randomUUID(), libraryId, existing.asset_id, revisionId, now, now);
      }
      this.syncAssetSearchContent(openLibrary.connection, existing.asset_id);
      this.emitClientAssetsChanged(libraryId, 1, true);
      return { assetId: existing.asset_id, created: false };
    });
  },

  /**
   * 远端单侧改路径：按交换格式相对路径搬动托管资产（建缺失文件夹后走既有 managed-move）。
   * 链接资产保持外部目录布局，此处为 no-op。
   */
    applySyncRelocate(this: LibraryServiceHost, libraryId: string, syncId: string, relativePath: string): void {
    const openLibrary = this.requireOpenLibrary(libraryId);
    this.assertLibraryWritable(openLibrary);
    const existing = openLibrary.connection
      .prepare(
        `SELECT asset_id, relative_file_path, location_kind, managed_folder_id, availability
           FROM assets
          WHERE sync_id = ? AND deleted_at IS NULL`,
      )
      .get(syncId) as
      | {
          asset_id: string;
          relative_file_path: string;
          location_kind: 'managed' | 'linked';
          managed_folder_id: string | null;
          availability: 'available' | 'missing';
        }
      | undefined;
    if (!existing) return;
    if (existing.location_kind !== 'managed') return;
    if (existing.availability !== 'available') {
      throw new LibraryServiceError('ASSET_NOT_FOUND', { reason: 'SOURCE_NOT_FOUND' });
    }
    if (portablePathIdentity(existing.relative_file_path) === portablePathIdentity(relativePath)) return;
    this.withSyncReplay(() => {
      const destDir = path.posix.dirname(relativePath);
      const destinationFolderId = destDir === '.' ? null : this.ensureManagedFolderIdForRelativeDir(
        openLibrary,
        libraryId,
        destDir,
      );
      const operationId = randomUUID();
      if (this.managedMoveConflict(openLibrary, operationId, '0', relativePath, existing.asset_id)) {
        throw new LibraryServiceError('ASSET_MOVE_CONFLICT', { reason: 'SOURCE_CHANGED' });
      }
      this.applyManagedMoveOperation(openLibrary, operationId, {
        files: [{
          assetId: existing.asset_id,
          destinationConflict: null,
          destinationFolderId,
          destinationRelativePath: relativePath,
          restoreConflict: null,
          sourceFolderId: existing.managed_folder_id,
          sourceRelativePath: existing.relative_file_path,
        }],
        kind: 'managed-move',
        originalOperationId: null,
        version: 4,
      });
      this.pruneEmptyManagedFoldersAfterSyncRelocate(openLibrary, existing.managed_folder_id);
      this.noteClientFilesystemMutation();
      this.emitClientAssetsChanged(libraryId, 1, true);
    });
  },

  /**
   * Sync replay only moves files (the exchange format is a file layout). After a
   * relocate the source directory can remain as an empty managed_folders row on
   * the receiving device. Walk the source folder and empty ancestors and remove
   * them: no child folders, no managed assets, and rmdir of an empty disk dir.
   * Folders that still have contents are left in place. Missing disk dirs still
   * drop the index row so the sidebar cannot keep a phantom empty folder.
   */
    pruneEmptyManagedFoldersAfterSyncRelocate(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    folderId: string | null,
  ): void {
    const childCount = openLibrary.connection.prepare(
      'SELECT COUNT(*) AS count FROM managed_folders WHERE parent_folder_id = ?',
    );
    const assetCount = openLibrary.connection.prepare(
      `SELECT COUNT(*) AS count FROM assets
         WHERE managed_folder_id = ? AND location_kind = 'managed'`,
    );
    const loadFolder = openLibrary.connection.prepare(
      'SELECT folder_id, parent_folder_id, relative_path FROM managed_folders WHERE folder_id = ?',
    );
    const remove = openLibrary.connection.prepare(
      'DELETE FROM managed_folders WHERE folder_id = ?',
    );

    let currentId: string | null = folderId;
    while (currentId) {
      const row = loadFolder.get(currentId) as
        | { folder_id: string; parent_folder_id: string | null; relative_path: string }
        | undefined;
      if (!row) break;
      const children = childCount.get(row.folder_id) as { count: number };
      const assets = assetCount.get(row.folder_id) as { count: number };
      if (children.count !== 0 || assets.count !== 0) break;

      const directoryPath = this.folderPath(openLibrary, row.relative_path);
      if (realDirectoryExists(directoryPath)) {
        try {
          rmdirSync(directoryPath);
        } catch (error) {
          if (!isMissingPathError(error)) {
            const code = typeof error === 'object' && error !== null && 'code' in error
              ? (error as { code?: unknown }).code
              : undefined;
            if (code === 'ENOTEMPTY' || code === 'EEXIST') break;
            throw serviceError(error, 'LIBRARY_NOT_WRITABLE');
          }
        }
      }

      const parentId = row.parent_folder_id;
      if (remove.run(row.folder_id).changes !== 1) break;
      currentId = parentId;
    }
  },

  /** 按 posix 相对路径逐级确保托管文件夹存在，返回最内层 folder_id。 */
    ensureManagedFolderIdForRelativeDir(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    libraryId: string,
    relativeDir: string,
  ): string {
    const segments = relativeDir.split('/').filter((part) => part.length > 0);
    let parentId: string | undefined;
    let acc = '';
    for (const segment of segments) {
      acc = acc === '' ? segment : `${acc}/${segment}`;
      const existing = openLibrary.connection
        .prepare(
          'SELECT folder_id FROM managed_folders WHERE path_identity = ?',
        )
        .get(portablePathIdentity(acc)) as { folder_id: string } | undefined;
      if (existing) {
        parentId = existing.folder_id;
        continue;
      }
      try {
        const created = this.createManagedFolder({
          libraryId,
          name: segment,
          ...(parentId === undefined ? {} : { parentFolderId: parentId }),
        });
        parentId = created.folderId;
      } catch (error) {
        if (!(error instanceof LibraryServiceError) || error.code !== 'FOLDER_ALREADY_EXISTS') throw error;
        const raced = openLibrary.connection
          .prepare(
            'SELECT folder_id FROM managed_folders WHERE path_identity = ?',
          )
          .get(portablePathIdentity(acc)) as { folder_id: string } | undefined;
        if (!raced) throw error;
        parentId = raced.folder_id;
      }
    }
    if (!parentId) throw new LibraryServiceError('FOLDER_NOT_FOUND');
    return parentId;
  },

  /** 远端墓碑传播：本地资产进回收站（已回收资产为幂等 no-op）。 */
    applySyncRecycle(this: LibraryServiceHost, libraryId: string, syncId: string): void {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const row = this.assetRowBySyncId(openLibrary, syncId);
    if (!row) return;
    this.withSyncReplay(() => {
      this.trashAssets({ libraryId, assetIds: [row.asset_id] });
    });
  },

  /**
   * 冲突败者副本落本地库：导入为独立资产（新 syncId，随后登记进 manifest，
   * 双端一致后不再产生动作）。返回新 syncId 与内容指纹。
   */
    applySyncConflictCopy(this: LibraryServiceHost, 
    libraryId: string,
    relativePath: string,
    body: Buffer,
    conflictName: string,
  ): { syncId: string; contentHash: string; size: number } {
    const openLibrary = this.requireOpenLibrary(libraryId);
    this.assertLibraryWritable(openLibrary);
    return this.withSyncReplay(() => {
      const assetId = this.importManagedFileForSync(openLibrary, libraryId, conflictName, body);
      const syncId = randomUUID();
      this.bindSyncIdAndRelocate(libraryId, assetId, syncId, conflictName);
      return {
        syncId,
        contentHash: sha256FileAtPath(this.resolveAssetPath(libraryId, assetId)),
        size: body.length,
      };
    });
  },

  readSyncAssetMetadata(this: LibraryServiceHost, libraryId: string, syncId: string): SyncAssetMetadata {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const row = this.assetRowBySyncId(openLibrary, syncId);
    if (!row) return emptySyncAssetMetadata();
    return this.readSyncAssetMetadataMap(openLibrary, [row.asset_id]).get(row.asset_id)
      ?? emptySyncAssetMetadata();
  },

  applySyncAssetMetadata(this: LibraryServiceHost, libraryId: string, syncId: string, metadata: SyncAssetMetadata): void {
    this.withSyncReplay(() => {
      const openLibrary = this.requireOpenLibrary(libraryId);
      this.assertLibraryWritable(openLibrary);
      const row = this.assetRowBySyncId(openLibrary, syncId);
      if (!row) return;
      const current = this.getAssetMetadata({ libraryId, assetId: row.asset_id });
      const currentHuman = current.tags.filter((tag) => tag.source === 'user');
      const desired = new Set(metadata.tags.map((tag) => tag.trim()).filter(Boolean));
      const toRemove = currentHuman.filter((tag) => !desired.has(tag.name));
      if (toRemove.length > 0) {
        this.removeTags({
          libraryId,
          assetIds: [row.asset_id],
          tagIds: toRemove.map((tag) => tag.id),
        });
      }
      for (const name of desired) {
        if (currentHuman.some((tag) => tag.name === name)) continue;
        const tag = this.findOrCreateTagByName(openLibrary, name);
        this.assignTags({ libraryId, assetIds: [row.asset_id], tagIds: [tag.tagId] });
      }
      this.setAssetMetadata({
        libraryId,
        assetId: row.asset_id,
        expectedVersion: current.entityVersion,
        description: metadata.description ?? '',
        rating: metadata.rating,
        favorite: metadata.favorite,
      });
      if (metadata.ai) {
        this.writeAiAnalysisResult({
          libraryId,
          assetId: row.asset_id,
          description: metadata.ai.description ?? undefined,
          tags: metadata.ai.tags,
          rating: metadata.ai.rating,
          modelId: metadata.ai.modelId || 'sync',
          modelVersion: metadata.ai.modelVersion || '1',
          enabledFields: { description: true, tags: true, rating: true },
        });
      }
    });
  },

  findOrCreateTagByName(this: LibraryServiceHost, openLibrary: OpenLibrary, name: string): TagSummary {
    const existing = openLibrary.connection
      .prepare('SELECT tag_id, name FROM tags WHERE library_id = ? AND name = ?')
      .get(openLibrary.summary.libraryId, name) as { tag_id: string; name: string } | undefined;
    if (existing) {
      return { tagId: existing.tag_id, name: existing.name, assetCount: 0 };
    }
    try {
      return this.createTag({ libraryId: openLibrary.summary.libraryId, name, transient: true });
    } catch (error) {
      if (error instanceof LibraryServiceError && error.code === 'FOLDER_ALREADY_EXISTS') {
        const retry = openLibrary.connection
          .prepare('SELECT tag_id, name FROM tags WHERE library_id = ? AND name = ?')
          .get(openLibrary.summary.libraryId, name) as { tag_id: string; name: string } | undefined;
        if (retry) return { tagId: retry.tag_id, name: retry.name, assetCount: 0 };
      }
      throw error;
    }
  },

  readSyncAssetMetadataMap(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    assetIds: readonly string[],
  ): Map<string, SyncAssetMetadata> {
    const map = new Map<string, SyncAssetMetadata>();
    if (assetIds.length === 0) return map;
    for (const assetId of assetIds) {
      map.set(assetId, emptySyncAssetMetadata());
    }
    if (hasTable(openLibrary.connection, 'tags') && hasTable(openLibrary.connection, 'human_asset_tags')) {
      const tagRows = sqliteAllInChunks<string, { asset_id: string; name: string }>({
        connection: openLibrary.connection,
        values: assetIds,
        buildSql: (placeholders) =>
          `SELECT hat.asset_id, t.name
             FROM human_asset_tags hat
             JOIN tags t ON t.tag_id = hat.tag_id
            WHERE hat.asset_id IN (${placeholders})`,
      });
      for (const row of tagRows) {
        const current = map.get(row.asset_id) ?? emptySyncAssetMetadata();
        if (!current.tags.includes(row.name)) current.tags.push(row.name);
        map.set(row.asset_id, current);
      }
    }
    if (hasTable(openLibrary.connection, 'asset_metadata')) {
      const metaRows = sqliteAllInChunks<string, {
        asset_id: string;
        description: string | null;
        rating: number;
        favorite: number;
      }>({
        connection: openLibrary.connection,
        values: assetIds,
        buildSql: (placeholders) =>
          `SELECT asset_id, description, rating, favorite
             FROM asset_metadata
            WHERE asset_id IN (${placeholders})`,
      });
      for (const row of metaRows) {
        const current = map.get(row.asset_id) ?? emptySyncAssetMetadata();
        current.description = row.description?.trim() ? row.description.trim() : null;
        current.rating = row.rating;
        current.favorite = row.favorite !== 0;
        map.set(row.asset_id, current);
      }
    }
    this.attachSyncAiLayer(openLibrary, assetIds, map);
    return map;
  },

  attachSyncAiLayer(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    assetIds: readonly string[],
    map: Map<string, SyncAssetMetadata>,
  ): void {
    if (assetIds.length === 0) return;
    const aiTagsByAsset = new Map<string, string[]>();
    const modelByAsset = new Map<string, { modelId: string; modelVersion: string }>();
    if (hasTable(openLibrary.connection, 'tags') && hasTable(openLibrary.connection, 'ai_asset_tags')) {
      const aiTagRows = sqliteAllInChunks<string, {
        asset_id: string;
        name: string;
        model_id: string;
        model_version: string;
      }>({
        connection: openLibrary.connection,
        values: assetIds,
        buildSql: (placeholders) =>
          `SELECT aat.asset_id, t.name, aat.model_id, aat.model_version
             FROM ai_asset_tags aat
             JOIN tags t ON t.tag_id = aat.tag_id
            WHERE aat.asset_id IN (${placeholders})`,
      });
      for (const row of aiTagRows) {
        const tags = aiTagsByAsset.get(row.asset_id) ?? [];
        if (!tags.includes(row.name)) tags.push(row.name);
        aiTagsByAsset.set(row.asset_id, tags);
        if (!modelByAsset.has(row.asset_id)) {
          modelByAsset.set(row.asset_id, { modelId: row.model_id, modelVersion: row.model_version });
        }
      }
    }
    const descriptionByAsset = new Map<string, { value: string; generatedAt: string }>();
    const ratingByAsset = new Map<string, { value: number; generatedAt: string }>();
    if (hasTable(openLibrary.connection, 'ai_content')) {
      const contentRows = sqliteAllInChunks<string, {
        asset_id: string;
        field_name: string;
        value: string;
        model_id: string;
        model_version: string;
        generated_at: string;
      }>({
        connection: openLibrary.connection,
        values: assetIds,
        buildSql: (placeholders) =>
          `SELECT asset_id, field_name, value, model_id, model_version, generated_at
             FROM ai_content
            WHERE asset_id IN (${placeholders})
              AND field_name IN ('description', 'rating')`,
      });
      for (const row of contentRows) {
        const generatedAt = row.generated_at ?? '';
        if (row.field_name === 'description') {
          const current = descriptionByAsset.get(row.asset_id);
          if (!current || generatedAt >= current.generatedAt) {
            const trimmed = row.value.trim();
            if (trimmed) descriptionByAsset.set(row.asset_id, { value: trimmed, generatedAt });
          }
        }
        if (row.field_name === 'rating') {
          const score = Number.parseInt(row.value.trim(), 10);
          if (Number.isInteger(score) && score >= 1 && score <= 5) {
            const current = ratingByAsset.get(row.asset_id);
            if (!current || generatedAt >= current.generatedAt) {
              ratingByAsset.set(row.asset_id, { value: score, generatedAt });
            }
          }
        }
        if (row.model_id && !modelByAsset.has(row.asset_id)) {
          modelByAsset.set(row.asset_id, { modelId: row.model_id, modelVersion: row.model_version });
        }
      }
    }
    for (const assetId of assetIds) {
      const ai = {
        tags: [...(aiTagsByAsset.get(assetId) ?? [])].sort((left, right) => left.localeCompare(right)),
        description: descriptionByAsset.get(assetId)?.value ?? null,
        rating: ratingByAsset.get(assetId)?.value ?? null,
        modelId: modelByAsset.get(assetId)?.modelId ?? 'sync',
        modelVersion: modelByAsset.get(assetId)?.modelVersion ?? '1',
      };
      if (!hasSyncAiLayer(ai)) continue;
      const current = map.get(assetId) ?? emptySyncAssetMetadata();
      current.ai = ai;
      map.set(assetId, current);
    }
  },

  /** 按 syncId 读取本地资产内容（同步上传用）。 */
  async readSyncAssetContent(
    this: LibraryServiceHost,
    libraryId: string,
    syncId: string,
    wrapDiskIo?: <T>(work: () => Promise<T>) => Promise<T>,
  ): Promise<Buffer | null> {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const row = this.assetRowBySyncId(openLibrary, syncId);
    if (!row) return null;
    const absolutePath = this.resolveAssetPath(libraryId, row.asset_id);
    return wrapDiskIo ? wrapDiskIo(() => readFile(absolutePath)) : readFile(absolutePath);
  },

  /** 读取本地 manifest 缓存。 */
    readSyncManifestCache(this: LibraryServiceHost, libraryId: string): string | null {    const openLibrary = this.requireOpenLibrary(libraryId);
    const row = openLibrary.connection
      .prepare('SELECT manifest_json FROM sync_manifest_cache WHERE library_id = ?')
      .get(libraryId) as { manifest_json: string } | undefined;
    return row?.manifest_json ?? null;
  },

  /** Serpent-xffq：开始一次同步会话（sync_sessions 记录，供 UI 查询状态）。 */
    beginSyncSession(this: LibraryServiceHost, libraryId: string): string {
    const openLibrary = this.requireOpenLibrary(libraryId);
    // 内存级互斥：自动同步（Main 调度器）与手动同步不能同时在跑。
    // 内存锁随进程消亡自动释放，崩溃残留不会误锁。
    if (this.activeSyncSessions.has(libraryId)) {
      throw new LibraryServiceError('SYNC_IN_PROGRESS', {
        reason: 'FILE_BUSY',
      });
    }
    const sessionId = randomUUID();
    this.activeSyncSessions.set(libraryId, sessionId);
    openLibrary.connection
      .prepare(
        `INSERT INTO sync_sessions (session_id, library_id, status, phase, progress_total, progress_done, started_at)
         VALUES (?, ?, 'running', 'collect', 0, 0, ?)`,
      )
      .run(sessionId, libraryId, new Date().toISOString());
    return sessionId;
  },

  /** Serpent-xffq：结束同步会话。 */
    finishSyncSession(this: LibraryServiceHost, libraryId: string, sessionId: string, status: 'done' | 'failed' | 'cancelled', errorMessage?: string): void {
    if (this.activeSyncSessions.get(libraryId) === sessionId) {
      this.activeSyncSessions.delete(libraryId);
    }
    const openLibrary = this.requireOpenLibrary(libraryId);
    openLibrary.connection
      .prepare(
        `UPDATE sync_sessions
            SET status = ?, phase = 'idle', finished_at = ?, error_message = ?
          WHERE session_id = ? AND library_id = ?`,
      )
      .run(status, new Date().toISOString(), errorMessage ?? null, sessionId, libraryId);
  },

  /**
   * Visible-card sync badges (Serpent-871f34). Compares path/size/sidecar hash
   * against the last local manifest cache. Does not hash file bytes or call WebDAV.
   * Linked / missing / trashed assets are omitted. Synced assets are omitted.
   */
    listSyncCardStatuses(this: LibraryServiceHost, 
    libraryId: string,
    assetIds: readonly string[],
  ): Array<{ assetId: string; status: 'pending' | 'conflict' }> {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const unique: string[] = [];
    const seen = new Set<string>();
    for (const assetId of assetIds) {
      if (seen.has(assetId) || unique.length >= 300) continue;
      seen.add(assetId);
      unique.push(assetId);
    }
    if (unique.length === 0) return [];
    const rows = sqliteAllInChunks<string, {
      asset_id: string;
      sync_id: string | null;
      relative_file_path: string;
      byte_size: number;
      location_kind: 'managed' | 'linked';
      deleted_at: string | null;
      availability: string;
    }>({
      connection: openLibrary.connection,
      values: unique,
      buildSql: (placeholders) =>
        `SELECT a.asset_id, a.sync_id, a.relative_file_path, r.byte_size, a.location_kind,
                a.deleted_at, a.availability
           FROM assets a
           JOIN revisions r ON r.revision_id = a.current_revision_id
          WHERE a.asset_id IN (${placeholders})`,
    });
    let cacheEntries: Record<string, { path: string; size: number; metadataHash?: string }> = {};
    const cachedJson = this.readSyncManifestCache(libraryId);
    if (cachedJson) {
      try {
        cacheEntries = parseManifest(cachedJson).entries;
      } catch {
        cacheEntries = {};
      }
    }
    const managedIds = rows
      .filter((row) => row.location_kind === 'managed' && row.deleted_at === null)
      .map((row) => row.asset_id);
    const metadataByAssetId = this.readSyncAssetMetadataMap(openLibrary, managedIds);
    const emptyHash = metadataContentHash(emptySyncAssetMetadata());
    const out: Array<{ assetId: string; status: 'pending' | 'conflict' }> = [];
    for (const row of rows) {
      const cacheEntry = row.sync_id ? cacheEntries[row.sync_id] : undefined;
      const metadata = metadataByAssetId.get(row.asset_id) ?? emptySyncAssetMetadata();
      const pending = isLocalSyncPending({
        hasCacheEntry: Boolean(cacheEntry),
        localPath: row.relative_file_path,
        ...(cacheEntry === undefined ? {} : { cachePath: cacheEntry.path, cacheSize: cacheEntry.size }),
        localSize: row.byte_size,
        localMetadataHash: metadataContentHash(metadata),
        ...(cacheEntry?.metadataHash === undefined ? {} : { cacheMetadataHash: cacheEntry.metadataHash }),
        emptyMetadataHash: emptyHash,
      });
      const status = deriveSyncCardStatus({
        eligible: row.location_kind === 'managed'
          && row.deleted_at === null
          && row.availability === 'available',
        pending,
        syncing: false,
        conflict: false,
      });
      if (status === 'pending' || status === 'conflict') {
        out.push({ assetId: row.asset_id, status });
      }
    }
    return out;
  },

  /** 写入本地 manifest 缓存（上次同步点）。 */
    writeSyncManifestCache(this: LibraryServiceHost, libraryId: string, manifestJson: string): void {
    const openLibrary = this.requireOpenLibrary(libraryId);
    openLibrary.connection
      .prepare(
        `INSERT INTO sync_manifest_cache (library_id, manifest_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(library_id) DO UPDATE SET manifest_json = excluded.manifest_json, updated_at = excluded.updated_at`,
      )
      .run(libraryId, manifestJson, new Date().toISOString());
  },

  libraryDisplayName(this: LibraryServiceHost, libraryId: string): string {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const row = openLibrary.connection
      .prepare('SELECT display_name FROM library WHERE library_id = ?')
      .get(libraryId) as { display_name: string } | undefined;
    return row?.display_name ?? '';
  },

  persistSourceImageDimensions(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    revisionId: string,
    asset: {
      relative_file_path: string;
      location_kind: 'managed' | 'linked';
      linked_folder_id: string | null;
    },
  ): { width: number; height: number } | null {
    if (LibraryServiceState.detectMediaType(asset.relative_file_path) !== 'image') return null;
    const size = this.imageDimensionsForAsset(openLibrary, asset);
    if (!size) return null;
    this.persistExtractedImageDimensions(openLibrary, revisionId, size);
    return size;
  },

  /**
   * Cheap header-probed width/height so masonry/sort do not wait for thumbnails
   * (Serpent-l1oi). Skips when extracted_metadata already exists.
   */
    persistExtractedImageDimensions(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    revisionId: string,
    size: { width: number; height: number },
  ): boolean {
    if (
      !Number.isInteger(size.width)
      || !Number.isInteger(size.height)
      || size.width <= 0
      || size.height <= 0
    ) {
      return false;
    }
    const existing = openLibrary.connection
      .prepare(
        `SELECT artifact_id, width, height, status
           FROM revision_artifacts
          WHERE revision_id = ?
            AND kind = 'extracted_metadata'
            AND invalidated_at IS NULL`,
      )
      .get(revisionId) as { artifact_id: string; width: number | null; height: number | null; status: string } | undefined;
    if (existing) return existing.status === 'ready' && existing.width === size.width && existing.height === size.height;
    const artifactId = randomUUID();
    const startedAt = performance.now();
    const artifactsDir = this.artifactsDir(openLibrary);
    mkdirSync(artifactsDir, { recursive: true });
    const artifactRelPath = `${artifactId}.json`;
    const artifactAbsPath = path.join(artifactsDir, artifactRelPath);
    try {
      writeFileSync(
        artifactAbsPath,
        JSON.stringify({ width: size.width, height: size.height }),
        'utf-8',
      );
      const outputStat = statSync(artifactAbsPath);
      const databaseStartedAt = performance.now();
      openLibrary.connection
        .prepare(
          `INSERT INTO revision_artifacts
             (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
              width, height, generator_version, status, generated_at)
           VALUES (?, ?, 'extracted_metadata', 'application/json', ?, ?, ?, ?, ?, 'ready', ?)`,
        )
        .run(
          artifactId,
          revisionId,
          outputStat.size,
          artifactRelPath,
          size.width,
          size.height,
          `image-header@${SHARP_VERSION}`,
          new Date().toISOString(),
        );
      logMediaQueueEvent('image-dimensions-persisted', {
        libraryId: openLibrary.summary.libraryId, revisionId,
        fileMs: databaseStartedAt - startedAt,
        databaseMs: performance.now() - databaseStartedAt,
      });
      return true;
    } catch (error) {
      rmSync(artifactAbsPath, { force: true });
      this.diagnose('image.extracted-dimensions', error, { revisionId });
      return false;
    }
  },

  /** Persist GIF duration / frame count as extracted_metadata (CU-D8). */
    persistGifExtractedMetadata(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    revisionId: string,
    metadata: GifExtractedMetadata,
  ): void {
    const artifactId = randomUUID();
    const artifactsDir = this.artifactsDir(openLibrary);
    mkdirSync(artifactsDir, { recursive: true });
    const artifactRelPath = `${artifactId}.json`;
    const artifactAbsPath = path.join(artifactsDir, artifactRelPath);
    try {
      writeFileSync(artifactAbsPath, JSON.stringify(metadata, null, 2), 'utf-8');
      const outputStat = statSync(artifactAbsPath);
      const now = new Date().toISOString();
      openLibrary.connection
        .prepare(
          `UPDATE revision_artifacts
              SET invalidated_at = ?
            WHERE revision_id = ?
              AND kind = 'extracted_metadata'
              AND invalidated_at IS NULL`,
        )
        .run(now, revisionId);
      openLibrary.connection
        .prepare(
          `INSERT INTO revision_artifacts
             (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
              width, height, duration_ms, generator_version, status, generated_at)
           VALUES (?, ?, 'extracted_metadata', 'application/json', ?, ?, ?, ?, ?, ?, 'ready', ?)`,
        )
        .run(
          artifactId,
          revisionId,
          outputStat.size,
          artifactRelPath,
          metadata.width || null,
          metadata.height || null,
          metadata.durationMs,
          `sharp-gif-meta@${SHARP_VERSION}`,
          now,
        );
    } catch (error) {
      rmSync(artifactAbsPath, { force: true });
      this.diagnose('gif.extracted-metadata', error, { revisionId });
    }
  },
};
