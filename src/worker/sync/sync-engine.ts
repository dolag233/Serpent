/**
 * 同步编排服务（Serpent-xffq）——SyncEngine 的高层入口。
 *
 * 职责：连接配置 → 能力探测 → 快照/远端 manifest/墓碑收集 → plan →
 * runner 执行 → 写回远端 manifest + 本地缓存。库副作用经 SyncLibraryPort
 * 注入（生产实现为 LibraryService 的同步方法集），驱动经 driver 工厂注入，
 * 因此本层可完全单测。
 */

import {
  SYNC_LIBRARY_AI_SETTINGS_FILE,
  SYNC_MANIFEST_FILE,
  SYNC_TRASH_DIR,
  sanitizeSyncDirectoryName,
  SYNC_FORMAT_VERSION,
  normalizeWebDAVBaseUrl,
} from '../../shared/sync-paths';
import {
  hasLibraryAiOverrides,
  normalizeLibraryAiSettings,
  type LibraryAiSettings,
} from '../../shared/ai-library-settings';
import type { DriverCapabilities, RemoteStorageDriver } from './remote-storage';
import { RemoteStorageError } from './remote-storage';
import type http from 'node:http';
import type https from 'node:https';
import { WebDAVDriver } from './webdav-driver';
import {
  createEmptyManifest,
  parseManifest,
  serializeManifest,
  stampRemoteIdentity,
  type SyncManifest,
} from './manifest';
import type { SyncProgressBreakdown } from '../../shared/protocol/responses';
import { planSyncActions, type LocalAssetSnapshotEntry, type SyncAction } from './sync-plan';
import type { SyncAssetMetadata } from './sync-metadata';
import { runSyncActions, withRetry, type SyncRunnerContext } from './sync-runner';

export interface SyncRootConfig {
  id: string;
  baseUrl: string;
  username?: string;
  password?: string;
  allowInsecureTls?: boolean;
  /** 覆盖库名派生的远端目录名（用户可编辑的同步文件夹名称）。 */
  directoryName?: string;
}

export interface SyncLibraryPort {
  syncSnapshot(libraryId: string): Promise<{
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
    /** 未进回收站、但磁盘文件不在的资产（syncId + 库内相对路径）。 */
    missingAssets?: Array<{ syncId: string; relativePath: string }>;
  }>;
  readLocalAssetMetadata?(libraryId: string, syncId: string): Promise<SyncAssetMetadata>;
  applyRemoteAssetMetadata?(
    libraryId: string,
    syncId: string,
    metadata: SyncAssetMetadata,
  ): Promise<void>;
  applySyncContentUpdate(
    libraryId: string,
    syncId: string,
    relativePath: string,
    body: Buffer,
  ): Promise<{ assetId: string; created: boolean }>;
  applySyncRelocate(libraryId: string, syncId: string, relativePath: string): Promise<void>;
  applySyncRecycle(libraryId: string, syncId: string): Promise<void>;
  applySyncConflictCopy(
    libraryId: string,
    relativePath: string,
    body: Buffer,
    conflictName: string,
  ): Promise<{ syncId: string; contentHash: string; size: number }>;
  readSyncManifestCache(libraryId: string): Promise<string | null>;
  writeSyncManifestCache(libraryId: string, manifestJson: string): Promise<void>;
  /** 读取本地资产内容（按 syncId）。 */
  readLocalAssetContent(libraryId: string, syncId: string): Promise<Buffer>;
  readLibraryAiSettings?(libraryId: string): Promise<LibraryAiSettings | null>;
  applyRemoteLibraryAiSettings?(libraryId: string, settings: LibraryAiSettings): Promise<void>;
}

export interface SyncPreviewReport {
  capabilities: DriverCapabilities;
  libraryDirectory: string;
  newLocal: number;
  newRemote: number;
  uploads: number;
  downloads: number;
  conflicts: number;
  remoteDeletes: number;
  localRecycles: number;
}

export interface SyncOutcome {
  report: SyncPreviewReport;
  manifest: SyncManifest;
  conflicts: Array<{ syncId: string; conflictCopyPath: string }>;
}

function progressGroup(action: SyncAction): Exclude<SyncProgressBreakdown['current'], 'finalizing'> {
  switch (action.type) {
    case 'upload':
    case 'download':
    case 'conflict':
      return 'originals';
    case 'upload-metadata':
    case 'download-metadata':
      return 'metadata';
    case 'move-remote':
    case 'relocate-local':
    case 'delete-remote':
    case 'delete-local':
    case 'tombstone-upload':
    case 'clear-tombstone':
      return 'maintenance';
  }
}

export interface SyncEngineOptions {
  deviceId: string;
  now?(): string;
  /**
   * 传输进度回调（Serpent-xffq 增量）：done/total 为已处理动作数，
   * bytesDone/bytesTotal 为本轮原文件已处理与计划字节数，非网络流量。
   * breakdown 按动作类型分组，不改变原有总进度。
   */
  onProgress?(done: number, total: number, bytesDone: number, bytesTotal: number, breakdown: SyncProgressBreakdown): void;
  isCancelled?(): boolean;
  resolveAgent?: (url: string, timeoutMs?: number) => Promise<http.Agent | https.Agent | undefined>;
  /** Release Worker InteractiveScheduler admission while awaiting network HTTP I/O. */
  wrapNetworkIo?: <T>(work: () => Promise<T>) => Promise<T>;
  /** Assert that the open library and write lease remain valid before mutating local or remote state. */
  assertActive?: () => void;
}

export class SyncEngine {
  constructor(private readonly library: SyncLibraryPort, private readonly options: SyncEngineOptions) {}

  buildDriver(root: SyncRootConfig): RemoteStorageDriver {
    // Serpent-fatf: 纵深防御 —— 命令入口已规范化，但 engine 可能被直接
    // 调用（后台定时同步等）；非法地址在这里给可读错误而非 TypeError。
    const normalized = normalizeWebDAVBaseUrl(root.baseUrl);
    if (!normalized.ok) {
      throw new RemoteStorageError('INVALID_URL', normalized.error);
    }
    const rawDriver = new WebDAVDriver({
      baseUrl: normalized.value,
      username: root.username,
      password: root.password,
      allowInsecureTls: root.allowInsecureTls ?? false,
      resolveAgent: this.options.resolveAgent,
    });
    const wrapNetworkIo = this.options.wrapNetworkIo;
    if (!wrapNetworkIo) return rawDriver;
    return new Proxy(rawDriver, {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver);
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) =>
          wrapNetworkIo(() => Promise.resolve((value as (...a: unknown[]) => unknown).apply(target, args)));
      },
    });
  }

  /** 首次同步预览：只计算差异，不执行任何写入。 */
  async previewSync(libraryId: string, root: SyncRootConfig): Promise<SyncPreviewReport> {
    const driver = this.buildDriver(root);
    const capabilities = await driver.probe();
    const snapshot = await this.library.syncSnapshot(libraryId);
    const directoryName = sanitizeSyncDirectoryName(root.directoryName ?? snapshot.library.displayName, snapshot.library.libraryId);
    const { remoteManifest, tombstones } = await this.loadRemoteState(driver, directoryName, snapshot.library.libraryId);
    const localManifest = await this.loadLocalManifest(libraryId, snapshot.library, directoryName);
    const localAssets = this.snapshotToMap(snapshot);
    const actions = planSyncActions({
      localAssets,
      localMissing: this.snapshotToMissingMap(snapshot),
      localManifest,
      remoteManifest,
      remoteTombstones: tombstones,
    });
    return this.summarize(snapshot, localManifest, remoteManifest, capabilities, directoryName, actions);
  }

  /** 完整同步：plan → 执行 → 写回 manifest。 */
  async syncOnce(libraryId: string, root: SyncRootConfig): Promise<SyncOutcome> {
    const driver = this.buildDriver(root);
    const capabilities = await driver.probe();
    if (!capabilities.supportsContentTransfer) {
      throw new RemoteStorageError('WRITE_UNSUPPORTED', '服务器不支持上传文件，无法用于同步。');
    }
    const snapshot = await this.library.syncSnapshot(libraryId);
    const directoryName = sanitizeSyncDirectoryName(root.directoryName ?? snapshot.library.displayName, snapshot.library.libraryId);
    const { remoteManifest, tombstones, existed: remoteExisted } = await this.loadRemoteState(
      driver,
      directoryName,
      snapshot.library.libraryId,
    );
    const localManifest = await this.loadLocalManifest(libraryId, snapshot.library, directoryName);
    const localAssets = this.snapshotToMap(snapshot);
    const actions = planSyncActions({
      localAssets,
      localMissing: this.snapshotToMissingMap(snapshot),
      localManifest,
      remoteManifest,
      remoteTombstones: tombstones,
    });

    const now = this.options.now?.() ?? new Date().toISOString();
    const context: SyncRunnerContext = {
      driver,
      libraryDirectory: directoryName,
      deviceId: this.options.deviceId,
      now: () => now,
      readLocalAsset: async (syncId) => this.library.readLocalAssetContent(libraryId, syncId),
      writeLocalAsset: async (syncId, relativePath, body) => {
        await this.library.applySyncContentUpdate(libraryId, syncId, relativePath, body);
      },
      relocateLocalAsset: async (syncId, relativePath) => {
        await this.library.applySyncRelocate(libraryId, syncId, relativePath);
      },
      recycleLocalAsset: async (syncId) => this.library.applySyncRecycle(libraryId, syncId),
      saveLocalConflictCopy: (syncId, relativePath, body, conflictName) =>
        this.library.applySyncConflictCopy(libraryId, relativePath, body, conflictName),
      readLocalMetadata: this.library.readLocalAssetMetadata
        ? (syncId) => this.library.readLocalAssetMetadata!(libraryId, syncId)
        : undefined,
      applyRemoteMetadata: this.library.applyRemoteAssetMetadata
        ? (syncId, metadata) => this.library.applyRemoteAssetMetadata!(libraryId, syncId, metadata)
        : undefined,
    };

    const total = actions.length;
    let done = 0;
    const counts = {
      originals: { done: 0, total: 0 },
      metadata: { done: 0, total: 0 },
      maintenance: { done: 0, total: 0 },
    };
    // 预计算总字节：upload=本地大小、download=远端大小、conflict=双端之和。
    let bytesTotal = 0;
    for (const action of actions) {
      counts[progressGroup(action)].total += 1;
      if (action.type === 'upload') {
        bytesTotal += localAssets.get(action.assetId)?.size ?? 0;
      } else if (action.type === 'download') {
        bytesTotal += action.entry.size ?? 0;
      } else if (action.type === 'conflict') {
        bytesTotal += (action.local.size ?? 0) + (action.remote.size ?? 0);
      }
    }
    let bytesDone = 0;
    const reportProgress = (): void => {
      // 动作可能交错。按下一项显示当前类别，独立快照避免后续计数改变已发出的事件。
      const next = actions[done];
      this.options.onProgress?.(done, total, bytesDone, bytesTotal, {
        current: next ? progressGroup(next) : 'finalizing',
        originals: { ...counts.originals },
        metadata: { ...counts.metadata },
        maintenance: { ...counts.maintenance },
      });
    };
    // 元数据-only 会话没有媒体读写回调；起步先发 0/total，Renderer 才能弹出「正在同步」。
    reportProgress();
    const reportBytes = (body: Buffer) => {
      bytesDone += body.length;
      reportProgress();
    };
    const wrappedContext: SyncRunnerContext = {
      ...context,
      readLocalAsset: async (syncId) => {
        const body = await context.readLocalAsset(syncId);
        reportBytes(body);
        return body;
      },
      writeLocalAsset: async (syncId, path, body) => {
        await context.writeLocalAsset(syncId, path, body);
        reportBytes(body);
      },
      relocateLocalAsset: async (syncId, relativePath) => {
        await context.relocateLocalAsset(syncId, relativePath);
        reportProgress();
      },
      recycleLocalAsset: async (syncId) => {
        await context.recycleLocalAsset(syncId);
        reportProgress();
      },
      saveLocalConflictCopy: async (syncId, path, body, conflictName) => {
        const meta = await context.saveLocalConflictCopy(syncId, path, body, conflictName);
        // 远端胜出时，本地副本的字节已经在 readLocalAsset 计入。
        const action = actions[done];
        if (action?.type === 'conflict' && action.winner === 'local') reportBytes(body);
        return meta;
      },
      readLocalMetadata: context.readLocalMetadata,
      applyRemoteMetadata: context.applyRemoteMetadata,
      onActionComplete: (action) => {
        // 失败和跳过也计为已处理，成功与否以最终结果为准。
        counts[progressGroup(action)].done += 1;
        done += 1;
        reportProgress();
      },
      assertActive: this.options.assertActive,
    };

    const result = await runSyncActions(actions, localManifest, wrappedContext);
    this.options.assertActive?.();
    result.manifest = stampRemoteIdentity(result.manifest, remoteManifest, remoteExisted);

    const syncedAiUpdatedAt = await this.reconcileLibraryAiSettings(
      driver,
      directoryName,
      libraryId,
    );
    this.options.assertActive?.();
    if (syncedAiUpdatedAt > 0) {
      result.manifest.libraryAiSettingsUpdatedAt = syncedAiUpdatedAt;
    } else if (remoteManifest.libraryAiSettingsUpdatedAt) {
      result.manifest.libraryAiSettingsUpdatedAt = remoteManifest.libraryAiSettingsUpdatedAt;
    }

    // 写回远端 manifest（带版本戳）与本地缓存前必须再次确认库仍打开且租约有效。
    this.options.assertActive?.();
    await withRetry(() => driver.mkdir(directoryName === '' ? '.' : directoryName));
    const manifestPath = `${directoryName === '' ? '' : `${directoryName}/`}${SYNC_MANIFEST_FILE}`;
    await withRetry(() => driver.write(manifestPath, Buffer.from(serializeManifest(result.manifest), 'utf-8')));
    const metaDir = `${directoryName === '' ? '' : `${directoryName}/`}.serpent-sync`;
    await withRetry(() => driver.mkdir(metaDir));
    await withRetry(() => driver.write(`${metaDir}/format-version`, Buffer.from(String(SYNC_FORMAT_VERSION))));
    await this.library.writeSyncManifestCache(libraryId, serializeManifest(result.manifest));
    if (result.failed > 0) {
      throw new RemoteStorageError('PARTIAL_SYNC', `有 ${result.failed} 项未同步成功。已保存成功进度，请检查文件和网络后重新同步。`);
    }

    return {
      report: this.summarize(snapshot, localManifest, remoteManifest, capabilities, directoryName, actions),
      manifest: result.manifest,
      conflicts: result.conflicts.map((conflict) => ({ syncId: conflict.assetId, conflictCopyPath: conflict.conflictCopyPath })),
    };
  }

  /**
   * 轻量云端变化检测（自动同步轮询）：只读远端 manifest 与本地缓存对比，
   * 不扫描本地资产、不计算差异动作。true = 远端有改动（新增/版本推进/
   * 删除/内容变化），需要一次完整同步。远端无 manifest 视为有变化
   * （首次同步需要初始化）。
   */
  async pollRemoteChange(libraryId: string, root: SyncRootConfig): Promise<boolean> {
    const driver = this.buildDriver(root);
    const library = { libraryId, displayName: root.directoryName ?? '' };
    const directoryName = sanitizeSyncDirectoryName(root.directoryName ?? library.displayName, libraryId);
    const prefix = directoryName === '' ? '' : `${directoryName}/`;
    let remoteManifest: SyncManifest;
    try {
      const read = await driver.read(`${prefix}${SYNC_MANIFEST_FILE}`);
      remoteManifest = parseManifest(read.body.toString('utf-8'));
    } catch {
      // 远端无 manifest：首次同步或远端被清空，都需要一次完整同步。
      return true;
    }
    const cached = await this.library.readSyncManifestCache(libraryId);
    if (!cached) return true;
    let localManifest: SyncManifest;
    try {
      localManifest = parseManifest(cached);
    } catch {
      return true;
    }
    // 逐条比较关键字段；不依赖 JSON 键序（entries 是对象，序列化顺序不定）。
    const remoteEntries = remoteManifest.entries;
    const localEntries = localManifest.entries;
    const remoteKeys = Object.keys(remoteEntries);
    const localKeys = Object.keys(localEntries);
    if (remoteKeys.length !== localKeys.length) return true;
    for (const syncId of remoteKeys) {
      const remote = remoteEntries[syncId];
      const local = localEntries[syncId];
      if (!remote || !local) return true;
      if (
        remote.contentHash !== local.contentHash
        || remote.version !== local.version
        || remote.path !== local.path
        || remote.size !== local.size
        || remote.metadataVersion !== local.metadataVersion
        || remote.metadataHash !== local.metadataHash
      ) {
        return true;
      }
    }
    if (
      (remoteManifest.libraryAiSettingsUpdatedAt ?? 0)
      !== (localManifest.libraryAiSettingsUpdatedAt ?? 0)
    ) {
      return true;
    }
    return false;
  }

  private async reconcileLibraryAiSettings(
    driver: RemoteStorageDriver,
    directoryName: string,
    libraryId: string,
  ): Promise<number> {
    if (!this.library.readLibraryAiSettings) return 0;
    const local = await this.library.readLibraryAiSettings(libraryId);
    const prefix = directoryName === '' ? '' : `${directoryName}/`;
    const remotePath = `${prefix}${SYNC_LIBRARY_AI_SETTINGS_FILE}`;

    let remote: LibraryAiSettings | null = null;
    try {
      const read = await driver.read(remotePath);
      remote = normalizeLibraryAiSettings(JSON.parse(read.body.toString('utf-8')) as unknown);
    } catch {
      // 远端尚未保存资源库 AI 设置：按本地状态决定是否上传。
    }

    const localUpdatedAt = local?.updatedAt ?? 0;
    const remoteUpdatedAt = remote?.updatedAt ?? 0;
    if (remote && remoteUpdatedAt > localUpdatedAt) {
      await this.library.applyRemoteLibraryAiSettings?.(libraryId, remote);
      return remoteUpdatedAt;
    }
    if (local && (localUpdatedAt > remoteUpdatedAt || (!remote && hasLibraryAiOverrides(local)))) {
      const stamp = localUpdatedAt > 0 ? localUpdatedAt : Date.now();
      const outgoing: LibraryAiSettings = { ...local, updatedAt: stamp };
      await withRetry(() => driver.mkdir(`${prefix}metadata`));
      await withRetry(() => driver.write(remotePath, Buffer.from(JSON.stringify(outgoing, null, 2), 'utf-8')));
      return stamp;
    }
    return Math.max(localUpdatedAt, remoteUpdatedAt);
  }

  private snapshotToMap(snapshot: Awaited<ReturnType<SyncLibraryPort['syncSnapshot']>>): Map<string, LocalAssetSnapshotEntry> {
    const map = new Map<string, LocalAssetSnapshotEntry>();
    for (const asset of snapshot.assets) {
      map.set(asset.syncId, {
        contentHash: asset.contentHash,
        size: asset.size,
        modifiedAt: asset.modifiedAt,
        path: asset.relativePath,
        ...(asset.metadata === undefined ? {} : { metadata: asset.metadata }),
      });
    }
    return map;
  }

  private snapshotToMissingMap(
    snapshot: Awaited<ReturnType<SyncLibraryPort['syncSnapshot']>>,
  ): Map<string, string> {
    const map = new Map<string, string>();
    for (const asset of snapshot.missingAssets ?? []) {
      map.set(asset.syncId, asset.relativePath);
    }
    return map;
  }

  private async loadRemoteState(
    driver: RemoteStorageDriver,
    directoryName: string,
    libraryId: string,
  ): Promise<{ remoteManifest: SyncManifest; tombstones: Set<string>; existed: boolean }> {
    const prefix = directoryName === '' ? '' : `${directoryName}/`;
    const tombstones = new Set<string>();
    let remoteManifest = createEmptyManifest({ libraryId, displayName: '', directoryName });
    let existed = false;
    try {
      const read = await driver.read(`${prefix}${SYNC_MANIFEST_FILE}`);
      remoteManifest = parseManifest(read.body.toString('utf-8'));
      existed = true;
    } catch {
      // 无 manifest：视为首次同步。
    }
    try {
      const entries = await driver.list(`${prefix}${SYNC_TRASH_DIR}/`, '1');
      for (const entry of entries) {
        if (entry.isDirectory) continue;
        const match = entry.path.match(/([^/]+)\.json$/);
        if (match) tombstones.add(decodeURIComponent(match[1]!));
      }
    } catch {
      // 无 trash 目录：无墓碑。
    }
    return { remoteManifest, tombstones, existed };
  }

  private async loadLocalManifest(
    libraryId: string,
    library: { libraryId: string; displayName: string },
    directoryName: string,
  ): Promise<SyncManifest> {
    const cached = await this.library.readSyncManifestCache(libraryId);
    if (cached) {
      try {
        return parseManifest(cached);
      } catch {
        // 缓存损坏：重新开始。
      }
    }
    return createEmptyManifest({
      libraryId: library.libraryId,
      displayName: library.displayName,
      directoryName,
    });
  }

  private summarize(
    snapshot: Awaited<ReturnType<SyncLibraryPort['syncSnapshot']>>,
    localManifest: SyncManifest,
    remoteManifest: SyncManifest,
    capabilities: DriverCapabilities,
    directoryName: string,
    actions: ReturnType<typeof planSyncActions>,
  ): SyncPreviewReport {
    let uploads = 0;
    let downloads = 0;
    let conflicts = 0;
    let remoteDeletes = 0;
    let localRecycles = 0;
    for (const action of actions) {
      if (action.type === 'upload' || action.type === 'move-remote' || action.type === 'upload-metadata') {
        uploads += 1;
      } else if (
        action.type === 'download'
        || action.type === 'relocate-local'
        || action.type === 'download-metadata'
      ) {
        downloads += 1;
      } else if (action.type === 'conflict') conflicts += 1;
      else if (action.type === 'delete-remote') remoteDeletes += 1;
      else if (action.type === 'delete-local') localRecycles += 1;
    }
    const localKnown = new Set(Object.keys(localManifest.entries));
    const remoteKnown = new Set(Object.keys(remoteManifest.entries));
    return {
      capabilities,
      libraryDirectory: directoryName,
      newLocal: [...snapshot.assets.map((asset) => asset.syncId)].filter((id) => !remoteKnown.has(id)).length,
      newRemote: [...remoteKnown].filter((id) => !localKnown.has(id)).length,
      uploads,
      downloads,
      conflicts,
      remoteDeletes,
      localRecycles,
    };
  }
}
