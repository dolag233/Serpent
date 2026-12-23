import type { ParentPort } from 'electron';

import {
  SYNC_ASSETS_DIR,
  SYNC_MANIFEST_FILE,
  SYNC_METADATA_DIR,
  normalizeWebDAVBaseUrl,
  sanitizeSyncDirectoryName,
} from '../../shared/sync-paths';
import type { WorkerRequest } from '../../shared/protocol/requests';
import type { WorkerResult } from '../../shared/protocol/responses';
import type { LibraryService } from '../library-service';
import { parseManifest, serializeManifest } from '../sync/manifest';
import { createLibrarySyncPort } from '../sync/library-port';
import { parseSyncAssetMetadata } from '../sync/sync-metadata';
import { RemoteStorageError } from '../sync/remote-storage';
import { SyncEngine, type SyncEngineOptions } from '../sync/sync-engine';
import { WebDAVDriver } from '../sync/webdav-driver';
import { createWorkerWebdavAgentResolver } from '../net/worker-proxy-runtime';

export interface SyncWorkerCommandHooks {
  runWithoutAdmission?: <T>(requestId: string, work: () => Promise<T> | T) => Promise<T>;
}

const cancelledOpenRemoteLibraryIds = new Set<string>();

function buildSyncEngine(
  libraryService: LibraryService,
  deviceId: string,
  parentPort: ParentPort | undefined,
  onProgress?: SyncEngineOptions['onProgress'],
  wrapNetworkIo?: SyncEngineOptions['wrapNetworkIo'],
  assertActive?: SyncEngineOptions['assertActive'],
): SyncEngine {
  return new SyncEngine(createLibrarySyncPort(libraryService, assertActive, wrapNetworkIo), {
    deviceId,
    onProgress,
    resolveAgent: createWorkerWebdavAgentResolver(parentPort),
    wrapNetworkIo,
    assertActive,
  });
}

/**
 * 把用户输入的 baseUrl 规范化后再建 driver（http://、非法地址抛可读的 INVALID_URL，
 * 而不是 new URL 的 TypeError 落到 INTERNAL_ERROR 兜底）。所有 sync 命令入口统一走这里。
 */
function syncWebDAVDriver(input: {
  baseUrl: string;
  username?: string;
  password?: string;
  allowInsecureTls?: boolean;
  parentPort?: ParentPort;
}): WebDAVDriver {
  const normalized = normalizeWebDAVBaseUrl(input.baseUrl);
  if (!normalized.ok) {
    throw new RemoteStorageError('INVALID_URL', normalized.error);
  }
  return new WebDAVDriver({
    baseUrl: normalized.value,
    username: input.username,
    password: input.password,
    allowInsecureTls: input.allowInsecureTls,
    resolveAgent: createWorkerWebdavAgentResolver(input.parentPort),
  });
}

export async function executeSyncWorkerCommand(
  libraryService: LibraryService,
  parentPort: ParentPort | undefined,
  request: WorkerRequest,
  hooks?: SyncWorkerCommandHooks,
): Promise<WorkerResult | undefined> {
  const wrapNetworkIo: SyncEngineOptions['wrapNetworkIo'] = hooks?.runWithoutAdmission
    ? (work) => hooks.runWithoutAdmission!(request.requestId, work)
    : undefined;
  const runNet = <T>(work: () => Promise<T>): Promise<T> =>
    wrapNetworkIo ? wrapNetworkIo(work) : work();
  switch (request.command.type) {
    case 'sync.probe': {
      // Serpent-xffq：连接级能力探测（不触碰库）。
      const driver = syncWebDAVDriver({
        baseUrl: request.command.baseUrl,
        username: request.command.username,
        password: request.command.password,
        allowInsecureTls: request.command.allowInsecureTls,
        parentPort,
      });
      const capabilities = await runNet(() => driver.probe());
      return { ok: true, type: 'sync.probed', capabilities };
    }
    case 'sync.preview': {
      const normalized = normalizeWebDAVBaseUrl(request.command.baseUrl);
      if (!normalized.ok) {
        throw new RemoteStorageError('INVALID_URL', normalized.error);
      }
      const engine = buildSyncEngine(libraryService, request.command.deviceId, parentPort, undefined, wrapNetworkIo);
      const report = await engine.previewSync(request.command.libraryId, {
        id: 'request',
        baseUrl: normalized.value,
        username: request.command.username,
        password: request.command.password,
        allowInsecureTls: request.command.allowInsecureTls,
        directoryName: request.command.directoryName,
      });
      return { ok: true, type: 'sync.previewed', report };
    }
    case 'sync.run': {
      const libraryId = request.command.libraryId;
      const normalized = normalizeWebDAVBaseUrl(request.command.baseUrl);
      if (!normalized.ok) {
        throw new RemoteStorageError('INVALID_URL', normalized.error);
      }
      const sessionId = libraryService.beginSyncSession(libraryId);
      const lease = typeof libraryService.acquireWriteLease === 'function'
        ? await libraryService.acquireWriteLease(libraryId).catch((leaseError) => {
            if (libraryService.isLibraryOpen(libraryId)) {
              libraryService.finishSyncSession(
                libraryId,
                sessionId,
                'failed',
                leaseError instanceof Error ? leaseError.message : String(leaseError),
              );
            }
            throw leaseError;
          })
        : undefined;
      const leaseHeartbeat = lease?.startHeartbeat();
      const assertActive = (): void => {
        if (!libraryService.isLibraryOpen(libraryId)) {
          throw Object.assign(new Error('Library closed during sync.'), { code: 'LIBRARY_NOT_OPEN' });
        }
        lease?.assertCurrent();
      };
      const engine = buildSyncEngine(
        libraryService,
        request.command.deviceId,
        parentPort,
        (done, total, bytesDone, bytesTotal, breakdown) => {
          if (parentPort) {
            parentPort.postMessage({
              type: 'sync.progress',
              libraryId,
              phase: 'run',
              filesDone: done,
              filesTotal: total,
              breakdown,
              bytesDone,
              bytesTotal,
            });
          }
        },
        wrapNetworkIo,
        assertActive,
      );
      try {
        const outcome = await engine.syncOnce(libraryId, {
          id: 'request',
          baseUrl: normalized.value,
          username: request.command.username,
          password: request.command.password,
          allowInsecureTls: request.command.allowInsecureTls,
          directoryName: request.command.directoryName,
        });
        if (libraryService.isLibraryOpen(libraryId)) {
          libraryService.finishSyncSession(libraryId, sessionId, 'done');
        }
        if (parentPort) {
          parentPort.postMessage({
            type: 'sync.progress',
            libraryId,
            phase: 'complete',
            filesDone: 0,
            filesTotal: 0,
            bytesDone: 0,
            bytesTotal: 0,
          });
        }
        return { ok: true, type: 'sync.completed', report: outcome.report, conflicts: outcome.conflicts };
      } catch (error) {
        if (libraryService.isLibraryOpen(libraryId)) {
          libraryService.finishSyncSession(
            libraryId,
            sessionId,
            'failed',
            error instanceof Error ? error.message : String(error),
          );
        }
        if (parentPort) {
          parentPort.postMessage({
            type: 'sync.progress',
            libraryId,
            phase: 'complete',
            filesDone: 0,
            filesTotal: 0,
            bytesDone: 0,
            bytesTotal: 0,
          });
        }
        throw error;
      } finally {
        leaseHeartbeat?.stop();
        try {
          lease?.release();
        } catch {
          // Library may have closed while sync was aborted; lease cleanup is best-effort.
        }
      }
    }
    case 'sync.poll-remote': {
      // 自动同步轮询（Serpent-bfsb 后续）：轻量检测远端 manifest 变化，
      // 不做本地全量 hash，供 Main 定时调度器决定是否触发完整同步。
      // Serpent-140fe2/308675: pollRemoteChange 先打一轮 WebDAV 网络请求、
      // 之后才读本地缓存（需要库已打开）。对未打开的库必须快速跳过——
      // 否则每个轮询周期都用一次网络往返占用单线程 Worker，交互命令
      // （翻页/缩略图路径解析）在其后排队，表现为数秒级浏览卡顿。
      if (!libraryService.isLibraryOpen(request.command.libraryId)) {
        return {
          ok: true,
          type: 'sync.poll-remote.result',
          changed: false,
        };
      }
      const engine = buildSyncEngine(libraryService, request.command.deviceId, parentPort, undefined, wrapNetworkIo);
      const changed = await engine.pollRemoteChange(request.command.libraryId, {
        id: 'request',
        baseUrl: request.command.baseUrl,
        username: request.command.username,
        password: request.command.password,
        allowInsecureTls: request.command.allowInsecureTls,
        directoryName: request.command.directoryName,
      });
      return { ok: true, type: 'sync.poll-remote.result', changed };
    }
    case 'sync.asset-card-status': {
      if (!libraryService.isLibraryOpen(request.command.libraryId)) {
        return { ok: true, type: 'sync.asset-card-status', statuses: [] };
      }
      return {
        ok: true,
        type: 'sync.asset-card-status',
        statuses: libraryService.listSyncCardStatuses(
          request.command.libraryId,
          request.command.assetIds,
        ),
      };
    }
    case 'sync.list-remote-libraries': {
      const driver = syncWebDAVDriver({
        baseUrl: request.command.baseUrl,
        username: request.command.username,
        password: request.command.password,
        allowInsecureTls: request.command.allowInsecureTls,
        parentPort,
      });
      const entries = await runNet(() => driver.list('', '1'));
      const libraries: Array<{ libraryId: string; displayName: string; directoryName: string; totalBytes?: number; fileCount?: number }> = [];
      for (const entry of entries) {
        // 跳过根目录条目（path 为空）与非目录。
        if (!entry.isDirectory || entry.path === '') continue;
        try {
          const read = await runNet(() => driver.read(`${entry.path}/${SYNC_MANIFEST_FILE}`));
          const manifest = parseManifest(read.body.toString('utf-8'));
          const manifestEntries = Object.values(manifest.entries);
          const totalBytes = manifestEntries.reduce((sum, item) => sum + (Number.isFinite(item.size) && item.size > 0 ? item.size : 0), 0);
          libraries.push({
            libraryId: manifest.libraryId,
            displayName: manifest.displayName,
            directoryName: manifest.directoryName,
            totalBytes,
            fileCount: manifestEntries.length,
          });
        } catch {
          // 无有效 manifest 的目录不是同步库，跳过。
        }
      }
      return { ok: true, type: 'sync.remote-libraries', remoteLibraries: libraries };
    }
    case 'sync.open-remote-library': {
      const driver = syncWebDAVDriver({
        baseUrl: request.command.baseUrl,
        username: request.command.username,
        password: request.command.password,
        allowInsecureTls: request.command.allowInsecureTls,
        parentPort,
      });
      const directoryName = sanitizeSyncDirectoryName(
        request.command.directoryName || request.command.displayName,
        request.command.libraryId,
      );
      const manifest = parseManifest(
        (await runNet(() => driver.read(`${directoryName}/${SYNC_MANIFEST_FILE}`))).body.toString('utf-8'),
      );
      const requestLibraryId = request.command.libraryId;
      const identityLibraryId = manifest.libraryId || requestLibraryId;
      const identityDisplayName = manifest.displayName || request.command.displayName;
      cancelledOpenRemoteLibraryIds.delete(identityLibraryId);
      cancelledOpenRemoteLibraryIds.delete(requestLibraryId);
      const manifestEntries = Object.entries(manifest.entries);
      const filesTotal = manifestEntries.length;
      const bytesTotal = manifestEntries.reduce((sum, [, item]) => sum + (Number.isFinite(item.size) && item.size > 0 ? item.size : 0), 0);
      const postProgress = (phase: 'run' | 'complete', filesDone: number, bytesDone: number) => {
        if (!parentPort) return;
        parentPort.postMessage({
          type: 'sync.progress',
          libraryId: identityLibraryId,
          phase,
          filesDone,
          filesTotal: phase === 'complete' ? 0 : filesTotal,
          bytesDone,
          bytesTotal: phase === 'complete' ? 0 : bytesTotal,
        });
      };
      const isCancelled = () =>
        cancelledOpenRemoteLibraryIds.has(identityLibraryId)
        || cancelledOpenRemoteLibraryIds.has(requestLibraryId);
      const created = libraryService.createLibrary({
        displayName: identityDisplayName,
        selectedParentPath: request.command.selectedParentPath,
        libraryId: identityLibraryId,
      });
      let filesDone = 0;
      let bytesDone = 0;
      postProgress('run', 0, 0);
      try {
        for (const [syncId, entry] of manifestEntries) {
          if (isCancelled()) {
            throw new Error('SYNC_OPEN_CANCELED');
          }
          const read = await runNet(() => driver.read(`${directoryName}/${SYNC_ASSETS_DIR}/${entry.path}`));
          if (isCancelled()) {
            throw new Error('SYNC_OPEN_CANCELED');
          }
          libraryService.applySyncContentUpdate(created.libraryId, syncId, entry.path, read.body);
          try {
            const sidecar = await runNet(() => driver.read(`${directoryName}/${SYNC_METADATA_DIR}/${syncId}.json`));
            libraryService.applySyncAssetMetadata(
              created.libraryId,
              syncId,
              parseSyncAssetMetadata(sidecar.body.toString('utf-8')),
            );
          } catch {
            // 无 sidecar：只落媒体。
          }
          filesDone += 1;
          bytesDone += Number.isFinite(entry.size) && entry.size > 0 ? entry.size : read.body.byteLength;
          postProgress('run', filesDone, bytesDone);
        }
      } catch (error) {
        // 下载失败或已取消：关闭已创建的库并向上抛，用户可删除部分库后重试。
        try {
          libraryService.closeLibrary(created.libraryId);
        } catch {
          // 关闭失败不掩盖原始错误。
        }
        throw error;
      } finally {
        cancelledOpenRemoteLibraryIds.delete(identityLibraryId);
        cancelledOpenRemoteLibraryIds.delete(requestLibraryId);
        postProgress('complete', 0, 0);
      }
      libraryService.writeSyncManifestCache(created.libraryId, serializeManifest(manifest));
      return { ok: true, type: 'library.opened', library: created };
    }
    case 'sync.cancel-open-remote-library': {
      cancelledOpenRemoteLibraryIds.add(request.command.libraryId);
      return {
        ok: true,
        type: 'sync.open-remote-library.canceled',
        libraryId: request.command.libraryId,
      };
    }
    default:
      return undefined;
  }
}
