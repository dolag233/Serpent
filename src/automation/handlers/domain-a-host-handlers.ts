import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';

import type {
  GitignorePreview,
  IgnoredPath,
  LinkedFolderSummary,
} from '../../shared/asset-types';
import {
  computeBatchRemapCandidates,
  extractOfflineLinkedRoots,
  findCommonRootPrefix,
  isPathStrictlyInsideBase,
  type OfflineLinkedFolderItem,
} from '../../shared/linked-folder-batch-relink';
import {
  createPublicError,
  toPublicError,
  type PublicError,
} from '../../shared/protocol/errors';
import type { WorkerCommand } from '../../shared/protocol/requests';
import {
  libraryRecoveryModeSchema,
  recoveryMetadataLossSchema,
  type WorkerResult,
} from '../../shared/protocol/responses';
import type { SyncCommandCredentials } from '../../main/commands/sync';
import {
  effectiveSyncDirectoryName,
  runSyncProbeWithRetry,
  type SyncBindingRecord,
} from '../../main/library-request/sync';
import { AUTOMATION_MAX_PAGE_SIZE } from '../registry/capabilities-and-helpers';
import type {
  DomainACommandInput,
  DomainACommandResult,
} from '../registry/domain-a-library-folder-commands';

export type RedactedLinkedFolderSummary = Omit<LinkedFolderSummary, 'absoluteRootPath'>;

const POSIX_KNOWN_ROOT_PREFIX_RE =
  /^\/(?:Users|home|root|var|tmp|private|Volumes|mnt|media|opt|etc|srv|usr|nix|run|proc|sys)(?:\/|$)/u;
const WINDOWS_DRIVE_PATH_RE = /^[A-Za-z]:[\\/]/u;
const UNC_PATH_RE = /^(?:\\\\|\/\/)[^\\/]+[\\/][^\\/]+/u;
const FILE_URI_RE = /^file:\/\//iu;

/**
 * Returns true when `value` looks like an OS absolute filesystem path, UNC share,
 * or `file://` URI that must not cross into guest/MCP automation results.
 */
export function looksLikeHostAbsolutePath(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0) return false;
  return (
    trimmed.startsWith('/') ||
    WINDOWS_DRIVE_PATH_RE.test(trimmed) ||
    UNC_PATH_RE.test(trimmed) ||
    FILE_URI_RE.test(trimmed)
  );
}

/**
 * Extracts only the non-empty leaf segment from any POSIX, Windows, UNC, or `file://` path.
 * Never returns a drive root, share root, or directory prefix.
 */
export function redactHostPathToBasename(rawPath: string): string {
  const withoutScheme = rawPath.trim().replace(/^file:\/\/+/iu, '');
  const normalized = withoutScheme.replace(/\\/gu, '/').replace(/\/+$/gu, '');
  const segments = normalized
    .split('/')
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0 && segment !== '.' && segment !== '..' && !/^[A-Za-z]:$/u.test(segment));
  return segments.at(-1) ?? 'redacted';
}

/**
 * Scrubs URL userinfo credentials and embedded host filesystem paths from
 * untrusted diagnostic strings (e.g. SQLite recovery failure messages).
 */
export function redactEmbeddedHostPaths(text: string): string {
  return text
    .replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/giu, '$1[REDACTED]@')
    .replace(/file:\/\/[^\s"'<>)]+/giu, (match) => `[REDACTED_PATH]/${redactHostPathToBasename(match)}`)
    .replace(/[A-Za-z]:[\\/][^\s"'<>:;,)]+/gu, (match) => `[REDACTED_PATH]/${redactHostPathToBasename(match)}`)
    .replace(/\\\\[^\s"'<>:;,)]+/gu, (match) => `[REDACTED_PATH]/${redactHostPathToBasename(match)}`)
    .replace(
      /\/(?:Users|home|root|var|tmp|private|Volumes|mnt|media|opt|etc|srv|usr|nix|run)(?:\/[^\s"'<>:;,)]+)+/gu,
      (match) => `[REDACTED_PATH]/${redactHostPathToBasename(match)}`,
    );
}

/**
 * Strips `absoluteRootPath` from a `LinkedFolderSummary` (fixing `BUG-03`) and
 * sanitizes `displayName` if it was set to an absolute host path.
 */
export function redactLinkedFolderSummary(
  folder: LinkedFolderSummary,
): RedactedLinkedFolderSummary {
  const { absoluteRootPath: _omittedRootPath, ...rest } = folder;
  void _omittedRootPath;
  const safeDisplayName = looksLikeHostAbsolutePath(rest.displayName)
    ? redactHostPathToBasename(rest.displayName)
    : rest.displayName;
  return {
    ...rest,
    displayName: safeDisplayName,
  };
}

export function redactIgnoredPathEntry(entry: IgnoredPath): IgnoredPath {
  return {
    ...entry,
    relativePath: looksLikeHostAbsolutePath(entry.relativePath)
      ? redactHostPathToBasename(entry.relativePath)
      : entry.relativePath,
    displayName: looksLikeHostAbsolutePath(entry.displayName)
      ? redactHostPathToBasename(entry.displayName)
      : entry.displayName,
  };
}

export function redactGitignorePreview(preview: GitignorePreview): GitignorePreview {
  return {
    ...preview,
    rows: preview.rows.map((row) => ({
      ...row,
      relativePath: looksLikeHostAbsolutePath(row.relativePath)
        ? redactHostPathToBasename(row.relativePath)
        : row.relativePath,
      displayName: looksLikeHostAbsolutePath(row.displayName)
        ? redactHostPathToBasename(row.displayName)
        : row.displayName,
    })),
  };
}

/**
 * Computes a strictly relative POSIX subpath for `candidatePath` inside `baseDir`.
 * Falls back to the leaf basename so host parent directories never leak.
 */
export function relativeSubpathInsideBase(baseDir: string, candidatePath: string): string {
  const splitSegments = (raw: string): { segments: string[]; ci: boolean } => {
    const trimmed = raw.trim();
    const ci = WINDOWS_DRIVE_PATH_RE.test(trimmed) || UNC_PATH_RE.test(trimmed);
    const stripped = UNC_PATH_RE.test(trimmed)
      ? trimmed.replace(/\\/gu, '/').replace(/^\/\/[^/]+\/[^/]+/u, '')
      : WINDOWS_DRIVE_PATH_RE.test(trimmed)
        ? trimmed.slice(2).replace(/\\/gu, '/')
        : trimmed.replace(/\\/gu, '/');
    return {
      segments: stripped.split('/').filter((seg) => seg.length > 0 && seg !== '.' && seg !== '..'),
      ci,
    };
  };
  const base = splitSegments(baseDir);
  const cand = splitSegments(candidatePath);
  const ci = base.ci || cand.ci;
  const prefixMatches =
    cand.segments.length > base.segments.length &&
    base.segments.every((seg, idx) =>
      ci
        ? cand.segments[idx]?.toLowerCase() === seg.toLowerCase()
        : cand.segments[idx] === seg,
    );
  if (prefixMatches) {
    const rel = cand.segments.slice(base.segments.length).join('/');
    if (rel.length > 0) return rel;
  }
  return redactHostPathToBasename(candidatePath);
}

/**
 * Maps `createImageSequence` to `expandImageSequences` when `expandImageSequences`
 * is omitted (`createImageSequence === false` -> `expandImageSequences: true`,
 * `createImageSequence === true` -> `expandImageSequences: false`).
 */
export function resolveImportExpandImageSequences(input: {
  expandImageSequences?: boolean;
  createImageSequence?: boolean;
}): boolean | undefined {
  if (input.expandImageSequences !== undefined) return input.expandImageSequences;
  if (input.createImageSequence !== undefined) return !input.createImageSequence;
  return undefined;
}

function sanitizeRemoteDirectoryLabel(raw: string | undefined | null): string | null {
  if (typeof raw !== 'string' || raw.trim().length === 0) return null;
  const trimmed = raw.trim();
  if (
    POSIX_KNOWN_ROOT_PREFIX_RE.test(trimmed) ||
    WINDOWS_DRIVE_PATH_RE.test(trimmed) ||
    UNC_PATH_RE.test(trimmed) ||
    /^[a-z][a-z0-9+.-]*:\/\//iu.test(trimmed)
  ) {
    return redactHostPathToBasename(trimmed);
  }
  return trimmed.replace(/^\/+|\/+$/gu, '') || redactHostPathToBasename(trimmed);
}

function sanitizeRelativeConflictPath(rawPath: string): string {
  if (looksLikeHostAbsolutePath(rawPath)) {
    return redactHostPathToBasename(rawPath);
  }
  const normalized = rawPath
    .replace(/\\/gu, '/')
    .split('/')
    .filter((seg) => seg.length > 0 && seg !== '.' && seg !== '..')
    .join('/');
  return normalized.length > 0 ? normalized : redactHostPathToBasename(rawPath);
}

function defaultIsExistingDirectoryOnDisk(candidatePath: string): boolean {
  try {
    const stat = lstatSync(candidatePath);
    return stat.isDirectory() && !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

function defaultReadRecoveryReportFile(absolutePath: string): string | null {
  try {
    return readFileSync(absolutePath, 'utf8');
  } catch {
    return null;
  }
}

export class DomainAHostHandlerError extends Error {
  readonly publicError: PublicError;

  constructor(publicError: PublicError) {
    super(publicError.message);
    this.name = 'DomainAHostHandlerError';
    this.publicError = publicError;
  }
}

export interface DomainAWorkerRequester {
  request(
    command: WorkerCommand,
    options?: {
      signal?: AbortSignal;
      readonly?: boolean;
    },
  ): Promise<WorkerResult>;
}

export interface DomainASyncRepositoryLike {
  readSyncBindings: () => Record<string, SyncBindingRecord>;
  writeSyncBindings?: (bindings: Record<string, SyncBindingRecord>) => void;
  resolveSyncServerCredentials: (serverId: string) => SyncCommandCredentials | null;
  syncDeviceId: () => string;
}

export interface DomainAHostHandlersDeps {
  workerClient: DomainAWorkerRequester;
  syncRepo?: DomainASyncRepositoryLike;
  isDirectoryOnDisk?: (candidatePath: string) => boolean;
  readRecoveryReportFile?: (absolutePath: string) => string | null;
  now?: () => Date;
  previewTtlMs?: number;
  probeRetryDelay?: (ms: number) => Promise<void>;
}

interface StoredLinkedFolderBatchPreview {
  libraryId: string;
  expiresAt: number;
  mappings: Array<{ folderId: string; newRootPath: string }>;
}

const DEFAULT_PREVIEW_TTL_MS = 10 * 60_000;
const MAX_STORED_PREVIEWS = 64;

export type DomainAHostHandledCommandId =
  | 'sync.probe'
  | 'sync.preview'
  | 'sync.run'
  | 'sync.asset-card-status'
  | 'linked-folder.relink-batch.preview'
  | 'linked-folder.relink-batch.apply'
  | 'library.recovery-report'
  | 'file.import';

export interface DomainAHostHandlers {
  canHandle(commandId: string, commandInput?: unknown): boolean;
  execute(input: {
    commandId: string;
    libraryId: string;
    commandInput: unknown;
    signal?: AbortSignal;
  }): Promise<{ ok: true; result: unknown } | { ok: false; error: PublicError }>;
  syncProbe(input: {
    libraryId: string;
    signal?: AbortSignal;
  }): Promise<DomainACommandResult<'sync.probe'>>;
  syncPreview(input: {
    libraryId: string;
    signal?: AbortSignal;
  }): Promise<DomainACommandResult<'sync.preview'>>;
  syncRun(input: {
    libraryId: string;
    dryRun?: boolean;
    signal?: AbortSignal;
  }): Promise<DomainACommandResult<'sync.run'>>;
  syncAssetCardStatus(input: {
    libraryId: string;
    assetIds?: readonly string[];
    signal?: AbortSignal;
  }): Promise<DomainACommandResult<'sync.asset-card-status'>>;
  previewLinkedFolderRelinkBatch(input: {
    libraryId: string;
    candidateParentPath: string;
    folderIds?: readonly string[];
    signal?: AbortSignal;
  }): Promise<DomainACommandResult<'linked-folder.relink-batch.preview'>>;
  applyLinkedFolderRelinkBatch(input: {
    libraryId: string;
    previewId?: string;
    folderIds?: readonly string[];
    mappings?: ReadonlyArray<{ folderId: string; newRootPath: string }>;
    signal?: AbortSignal;
  }): Promise<DomainACommandResult<'linked-folder.relink-batch.apply'>>;
  getLibraryRecoveryReport(input: {
    libraryId: string;
    signal?: AbortSignal;
  }): Promise<DomainACommandResult<'library.recovery-report'>>;
  previewFileImportDryRun(input: {
    libraryId: string;
    commandInput: DomainACommandInput<'file.import'>;
    signal?: AbortSignal;
  }): Promise<DomainACommandResult<'file.import'>>;
}

export function createDomainAHostHandlers(
  deps: DomainAHostHandlersDeps,
): DomainAHostHandlers {
  const now = deps.now ?? (() => new Date());
  const previewTtlMs = deps.previewTtlMs ?? DEFAULT_PREVIEW_TTL_MS;
  const checkDir = deps.isDirectoryOnDisk ?? defaultIsExistingDirectoryOnDisk;
  const readReport = deps.readRecoveryReportFile ?? defaultReadRecoveryReportFile;
  const previewStore = new Map<string, StoredLinkedFolderBatchPreview>();

  function pruneExpiredPreviews(): void {
    const currentMs = now().getTime();
    for (const [id, entry] of previewStore) {
      if (entry.expiresAt <= currentMs) previewStore.delete(id);
    }
    while (previewStore.size >= MAX_STORED_PREVIEWS) {
      const oldestKey = previewStore.keys().next().value;
      if (oldestKey === undefined) break;
      previewStore.delete(oldestKey);
    }
  }

  function resolveBoundSyncTarget(libraryId: string):
    | { status: 'not_configured'; binding: undefined; credentials: undefined }
    | { status: 'missing_server'; binding: SyncBindingRecord; credentials: undefined }
    | { status: 'bound'; binding: SyncBindingRecord; credentials: SyncCommandCredentials } {
    if (!deps.syncRepo) {
      return { status: 'not_configured', binding: undefined, credentials: undefined };
    }
    const bindings = deps.syncRepo.readSyncBindings();
    const binding = bindings[libraryId];
    if (!binding) {
      return { status: 'not_configured', binding: undefined, credentials: undefined };
    }
    const credentials = deps.syncRepo.resolveSyncServerCredentials(binding.serverId);
    if (!credentials) {
      return { status: 'missing_server', binding, credentials: undefined };
    }
    return { status: 'bound', binding, credentials };
  }

  async function syncProbe(input: {
    libraryId: string;
    signal?: AbortSignal;
  }): Promise<DomainACommandResult<'sync.probe'>> {
    const target = resolveBoundSyncTarget(input.libraryId);
    if (target.status === 'not_configured') {
      return {
        configured: false,
        reachable: false,
        remoteLibraryId: null,
        remoteDirectoryName: null,
        status: 'not_configured',
      };
    }
    const remoteDirectoryName = sanitizeRemoteDirectoryLabel(
      effectiveSyncDirectoryName(target.binding),
    );
    if (target.status === 'missing_server') {
      return {
        configured: false,
        reachable: false,
        remoteLibraryId: null,
        remoteDirectoryName,
        autoSyncEnabled: target.binding.enabled ?? false,
        lastSyncedAt: target.binding.lastSyncedAt ?? null,
        status: 'missing_server',
      };
    }

    const probeResult = await runSyncProbeWithRetry(
      {
        type: 'sync.probe',
        baseUrl: target.credentials.baseUrl,
        ...(target.credentials.username === undefined
          ? {}
          : { username: target.credentials.username }),
        ...(target.credentials.password === undefined
          ? {}
          : { password: target.credentials.password }),
        allowInsecureTls: target.credentials.allowInsecureTls,
      },
      (command) => deps.workerClient.request(command, { signal: input.signal }),
      deps.probeRetryDelay,
    );

    if (!probeResult.ok) {
      return {
        configured: true,
        reachable: false,
        remoteLibraryId: input.libraryId,
        remoteDirectoryName,
        autoSyncEnabled: target.binding.enabled ?? false,
        lastSyncedAt: target.binding.lastSyncedAt ?? null,
        status: 'unreachable',
        errorCode: probeResult.error.code,
        ...(probeResult.error.reason === undefined
          ? {}
          : { errorReason: probeResult.error.reason }),
      };
    }
    if (probeResult.type !== 'sync.probed') {
      throw new DomainAHostHandlerError(createPublicError('INTERNAL_ERROR'));
    }
    return {
      configured: true,
      reachable: true,
      remoteLibraryId: input.libraryId,
      remoteDirectoryName,
      autoSyncEnabled: target.binding.enabled ?? false,
      lastSyncedAt: target.binding.lastSyncedAt ?? null,
      status: 'reachable',
      capabilities: probeResult.capabilities,
    };
  }

  async function syncPreview(input: {
    libraryId: string;
    signal?: AbortSignal;
  }): Promise<DomainACommandResult<'sync.preview'>> {
    const target = resolveBoundSyncTarget(input.libraryId);
    if (target.status === 'not_configured') {
      return {
        configured: false,
        status: 'not_configured',
        remoteDirectoryName: null,
        uploadCount: 0,
        downloadCount: 0,
        deleteCount: 0,
        conflictCount: 0,
        newLocalCount: 0,
        newRemoteCount: 0,
        remoteDeleteCount: 0,
        localRecycleCount: 0,
      };
    }
    const configuredDir = effectiveSyncDirectoryName(target.binding);
    if (target.status === 'missing_server' || !deps.syncRepo) {
      return {
        configured: false,
        status: 'missing_server',
        remoteDirectoryName: sanitizeRemoteDirectoryLabel(configuredDir),
        uploadCount: 0,
        downloadCount: 0,
        deleteCount: 0,
        conflictCount: 0,
        newLocalCount: 0,
        newRemoteCount: 0,
        remoteDeleteCount: 0,
        localRecycleCount: 0,
      };
    }

    const previewed = await deps.workerClient.request(
      {
        type: 'sync.preview',
        libraryId: input.libraryId,
        deviceId: deps.syncRepo.syncDeviceId(),
        baseUrl: target.credentials.baseUrl,
        ...(target.credentials.username === undefined
          ? {}
          : { username: target.credentials.username }),
        ...(target.credentials.password === undefined
          ? {}
          : { password: target.credentials.password }),
        allowInsecureTls: target.credentials.allowInsecureTls,
        ...(configuredDir === undefined ? {} : { directoryName: configuredDir }),
      },
      { signal: input.signal },
    );
    if (!previewed.ok) {
      throw new DomainAHostHandlerError(previewed.error);
    }
    if (previewed.type !== 'sync.previewed') {
      throw new DomainAHostHandlerError(createPublicError('INTERNAL_ERROR'));
    }
    const { report } = previewed;
    return {
      configured: true,
      status: 'ready',
      remoteDirectoryName: sanitizeRemoteDirectoryLabel(report.libraryDirectory),
      uploadCount: report.uploads,
      downloadCount: report.downloads,
      deleteCount: report.remoteDeletes + report.localRecycles,
      conflictCount: report.conflicts,
      newLocalCount: report.newLocal,
      newRemoteCount: report.newRemote,
      remoteDeleteCount: report.remoteDeletes,
      localRecycleCount: report.localRecycles,
      capabilities: report.capabilities,
    };
  }

  async function syncRun(input: {
    libraryId: string;
    dryRun?: boolean;
    signal?: AbortSignal;
  }): Promise<DomainACommandResult<'sync.run'>> {
    if (input.dryRun === true) {
      const preview = await syncPreview({ libraryId: input.libraryId, signal: input.signal });
      const target = resolveBoundSyncTarget(input.libraryId);
      return {
        configured: preview.configured,
        dryRun: true,
        status:
          preview.status === 'ready'
            ? 'dry-run'
            : preview.status,
        remoteDirectoryName: preview.remoteDirectoryName,
        uploadCount: preview.uploadCount,
        downloadCount: preview.downloadCount,
        deleteCount: preview.deleteCount,
        conflictCount: preview.conflictCount,
        newLocalCount: preview.newLocalCount,
        newRemoteCount: preview.newRemoteCount,
        remoteDeleteCount: preview.remoteDeleteCount,
        localRecycleCount: preview.localRecycleCount,
        conflicts: [],
        lastSyncedAt: target.binding?.lastSyncedAt ?? null,
        ...(preview.capabilities === undefined ? {} : { capabilities: preview.capabilities }),
      };
    }

    const target = resolveBoundSyncTarget(input.libraryId);
    if (target.status === 'not_configured') {
      return {
        configured: false,
        dryRun: false,
        status: 'not_configured',
        remoteDirectoryName: null,
        uploadCount: 0,
        downloadCount: 0,
        deleteCount: 0,
        conflictCount: 0,
        newLocalCount: 0,
        newRemoteCount: 0,
        remoteDeleteCount: 0,
        localRecycleCount: 0,
        conflicts: [],
        lastSyncedAt: null,
      };
    }
    const configuredDir = effectiveSyncDirectoryName(target.binding);
    if (target.status === 'missing_server' || !deps.syncRepo) {
      return {
        configured: false,
        dryRun: false,
        status: 'missing_server',
        remoteDirectoryName: sanitizeRemoteDirectoryLabel(configuredDir),
        uploadCount: 0,
        downloadCount: 0,
        deleteCount: 0,
        conflictCount: 0,
        newLocalCount: 0,
        newRemoteCount: 0,
        remoteDeleteCount: 0,
        localRecycleCount: 0,
        conflicts: [],
        lastSyncedAt: target.binding.lastSyncedAt ?? null,
      };
    }

    const completed = await deps.workerClient.request(
      {
        type: 'sync.run',
        libraryId: input.libraryId,
        deviceId: deps.syncRepo.syncDeviceId(),
        baseUrl: target.credentials.baseUrl,
        ...(target.credentials.username === undefined
          ? {}
          : { username: target.credentials.username }),
        ...(target.credentials.password === undefined
          ? {}
          : { password: target.credentials.password }),
        allowInsecureTls: target.credentials.allowInsecureTls,
        ...(configuredDir === undefined ? {} : { directoryName: configuredDir }),
      },
      { signal: input.signal },
    );
    if (!completed.ok) {
      throw new DomainAHostHandlerError(completed.error);
    }
    if (completed.type !== 'sync.completed') {
      throw new DomainAHostHandlerError(createPublicError('INTERNAL_ERROR'));
    }

    const completedAtIso = now().toISOString();
    let persistedLastSyncedAt: string | null = completedAtIso;
    if (deps.syncRepo.writeSyncBindings) {
      const currentBindings = deps.syncRepo.readSyncBindings();
      const latest = currentBindings[input.libraryId];
      if (
        !latest ||
        (latest.serverId === target.binding.serverId &&
          effectiveSyncDirectoryName(latest) === configuredDir)
      ) {
        currentBindings[input.libraryId] = {
          ...latest,
          serverId: target.binding.serverId,
          ...(configuredDir === undefined ? {} : { directoryName: configuredDir }),
          lastSyncedAt: completedAtIso,
          enabled: latest?.enabled ?? target.binding.enabled ?? false,
        };
        deps.syncRepo.writeSyncBindings(currentBindings);
      } else {
        persistedLastSyncedAt = latest.lastSyncedAt ?? null;
      }
    }

    const { report } = completed;
    return {
      configured: true,
      dryRun: false,
      status: 'completed',
      remoteDirectoryName: sanitizeRemoteDirectoryLabel(report.libraryDirectory),
      uploadCount: report.uploads,
      downloadCount: report.downloads,
      deleteCount: report.remoteDeletes + report.localRecycles,
      conflictCount: report.conflicts,
      newLocalCount: report.newLocal,
      newRemoteCount: report.newRemote,
      remoteDeleteCount: report.remoteDeletes,
      localRecycleCount: report.localRecycles,
      conflicts: completed.conflicts
        .slice(0, AUTOMATION_MAX_PAGE_SIZE)
        .map((conflict) => ({
          syncId: conflict.syncId,
          conflictCopyPath: sanitizeRelativeConflictPath(conflict.conflictCopyPath),
        })),
      lastSyncedAt: persistedLastSyncedAt,
      capabilities: report.capabilities,
    };
  }

  async function syncAssetCardStatus(input: {
    libraryId: string;
    assetIds?: readonly string[];
    signal?: AbortSignal;
  }): Promise<DomainACommandResult<'sync.asset-card-status'>> {
    const target = resolveBoundSyncTarget(input.libraryId);
    const configured = target.status === 'bound';
    let targetAssetIds: string[];
    if (input.assetIds !== undefined) {
      targetAssetIds = [...input.assetIds].slice(0, 300);
    } else {
      const listed = await deps.workerClient.request(
        { type: 'asset.list', libraryId: input.libraryId, recursive: true },
        { signal: input.signal, readonly: true },
      );
      if (!listed.ok) {
        throw new DomainAHostHandlerError(listed.error);
      }
      if (listed.type !== 'asset.list') {
        throw new DomainAHostHandlerError(createPublicError('INTERNAL_ERROR'));
      }
      targetAssetIds = listed.assets
        .slice(0, AUTOMATION_MAX_PAGE_SIZE)
        .map((asset) => asset.assetId);
    }

    if (targetAssetIds.length === 0) {
      return { configured, statuses: [] };
    }

    const statusResult = await deps.workerClient.request(
      {
        type: 'sync.asset-card-status',
        libraryId: input.libraryId,
        assetIds: targetAssetIds,
      },
      { signal: input.signal, readonly: true },
    );
    if (!statusResult.ok) {
      throw new DomainAHostHandlerError(statusResult.error);
    }
    if (statusResult.type !== 'sync.asset-card-status') {
      throw new DomainAHostHandlerError(createPublicError('INTERNAL_ERROR'));
    }
    return {
      configured,
      statuses: statusResult.statuses,
    };
  }

  async function previewLinkedFolderRelinkBatch(input: {
    libraryId: string;
    candidateParentPath: string;
    folderIds?: readonly string[];
    signal?: AbortSignal;
  }): Promise<DomainACommandResult<'linked-folder.relink-batch.preview'>> {
    pruneExpiredPreviews();
    const listed = await deps.workerClient.request(
      { type: 'linked-folder.list', libraryId: input.libraryId },
      { signal: input.signal, readonly: true },
    );
    if (!listed.ok) {
      throw new DomainAHostHandlerError(listed.error);
    }
    if (listed.type !== 'linked-folder.list') {
      throw new DomainAHostHandlerError(createPublicError('INTERNAL_ERROR'));
    }

    let targets: OfflineLinkedFolderItem[];
    if (input.folderIds !== undefined && input.folderIds.length > 0) {
      const requested = new Set(input.folderIds);
      targets = listed.folders
        .filter(
          (folder) =>
            (!folder.relativePath || folder.relativePath === '') &&
            requested.has(folder.folderId),
        )
        .map((folder) => ({
          folderId: folder.folderId,
          displayName: folder.displayName,
          absoluteRootPath: folder.absoluteRootPath,
        }));
    } else {
      targets = extractOfflineLinkedRoots(listed.folders);
    }

    const oldPrefix = findCommonRootPrefix(targets.map((folder) => folder.absoluteRootPath));
    const candidates = computeBatchRemapCandidates(
      targets,
      oldPrefix,
      input.candidateParentPath,
    );
    const evaluated = candidates.map((candidate) => ({
      ...candidate,
      matched:
        isPathStrictlyInsideBase(input.candidateParentPath, candidate.candidatePath) &&
        checkDir(candidate.candidatePath),
    }));

    const matchedMappings = evaluated
      .filter((item) => item.matched)
      .map((item) => ({
        folderId: item.folderId,
        newRootPath: item.candidatePath,
      }));
    const previewId = randomUUID();
    previewStore.set(previewId, {
      libraryId: input.libraryId,
      expiresAt: now().getTime() + previewTtlMs,
      mappings: matchedMappings,
    });

    const matchedCount = matchedMappings.length;
    return {
      previewId,
      matchedCount,
      unmatchedCount: evaluated.length - matchedCount,
      items: evaluated.slice(0, AUTOMATION_MAX_PAGE_SIZE).map((item) => ({
        folderId: item.folderId,
        displayName: looksLikeHostAbsolutePath(item.displayName)
          ? redactHostPathToBasename(item.displayName)
          : item.displayName,
        candidateSubpath: relativeSubpathInsideBase(
          input.candidateParentPath,
          item.candidatePath,
        ),
        matched: item.matched,
      })),
    };
  }

  async function applyLinkedFolderRelinkBatch(input: {
    libraryId: string;
    previewId?: string;
    folderIds?: readonly string[];
    mappings?: ReadonlyArray<{ folderId: string; newRootPath: string }>;
    signal?: AbortSignal;
  }): Promise<DomainACommandResult<'linked-folder.relink-batch.apply'>> {
    pruneExpiredPreviews();
    let effectiveMappings: Array<{ folderId: string; newRootPath: string }> = [];

    if (input.previewId !== undefined) {
      const stored = previewStore.get(input.previewId);
      if (!stored || stored.libraryId !== input.libraryId) {
        throw new DomainAHostHandlerError(createPublicError('INVALID_SELECTION'));
      }
      previewStore.delete(input.previewId);
      const filterSet =
        input.folderIds !== undefined && input.folderIds.length > 0
          ? new Set(input.folderIds)
          : undefined;
      effectiveMappings = filterSet
        ? stored.mappings.filter((mapping) => filterSet.has(mapping.folderId))
        : [...stored.mappings];
    } else if (input.mappings !== undefined && input.mappings.length > 0) {
      effectiveMappings = input.mappings.map((mapping) => ({
        folderId: mapping.folderId,
        newRootPath: mapping.newRootPath,
      }));
    }

    if (effectiveMappings.length === 0) {
      throw new DomainAHostHandlerError(createPublicError('INVALID_SELECTION'));
    }

    const applied = await deps.workerClient.request(
      {
        type: 'linked-folder.relink-batch.apply',
        libraryId: input.libraryId,
        mappings: effectiveMappings,
      },
      { signal: input.signal },
    );
    if (!applied.ok) {
      throw new DomainAHostHandlerError(applied.error);
    }
    if (applied.type !== 'linked-folder.relink-batch.applied') {
      throw new DomainAHostHandlerError(createPublicError('INTERNAL_ERROR'));
    }
    return {
      relinkedFolders: applied.relinkedFolders.map(redactLinkedFolderSummary),
      relinkedCount: applied.relinkedCount,
      failedCount: applied.failedCount,
    };
  }

  async function getLibraryRecoveryReport(input: {
    libraryId: string;
    signal?: AbortSignal;
  }): Promise<DomainACommandResult<'library.recovery-report'>> {
    const listed = await deps.workerClient.request(
      { type: 'library.list' },
      { signal: input.signal, readonly: true },
    );
    if (!listed.ok) {
      throw new DomainAHostHandlerError(listed.error);
    }
    const summary =
      listed.type === 'library.list'
        ? listed.libraries.find((entry) => entry.libraryId === input.libraryId)
        : undefined;
    if (!summary) {
      throw new DomainAHostHandlerError(createPublicError('LIBRARY_NOT_OPEN'));
    }

    const reportRes = await deps.workerClient.request(
      { type: 'library.recovery-report', libraryId: input.libraryId },
      { signal: input.signal, readonly: true },
    );

    let reportPath: string | undefined;
    if (reportRes.ok && reportRes.type === 'library.recovery-report') {
      reportPath = reportRes.reportPath;
    } else if (!reportRes.ok && reportRes.error.code !== 'LIBRARY_NOT_FOUND') {
      throw new DomainAHostHandlerError(reportRes.error);
    }

    if (!reportPath && !summary.recovery) {
      return {
        libraryId: input.libraryId,
        hasRecoveryReport: false,
        reportFileName: null,
        recovery: null,
      };
    }

    let parsedDiskReport: Record<string, unknown> | null = null;
    if (reportPath) {
      const rawContent = readReport(reportPath);
      if (rawContent) {
        try {
          const candidate: unknown = JSON.parse(rawContent);
          if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
            parsedDiskReport = candidate as Record<string, unknown>;
          }
        } catch {
          parsedDiskReport = null;
        }
      }
    }

    const modeParsed = libraryRecoveryModeSchema.safeParse(
      parsedDiskReport?.mode ?? summary.recovery?.mode,
    );
    const mode = modeParsed.success ? modeParsed.data : (summary.recovery?.mode ?? 'rescue');

    const rawRecoveredCount =
      typeof parsedDiskReport?.recoveredAssetCount === 'number' &&
      Number.isInteger(parsedDiskReport.recoveredAssetCount) &&
      parsedDiskReport.recoveredAssetCount >= 0
        ? parsedDiskReport.recoveredAssetCount
        : summary.recovery?.recoveredAssetCount;

    const rawMetadataRecovered =
      typeof parsedDiskReport?.metadataRecovered === 'boolean'
        ? parsedDiskReport.metadataRecovered
        : summary.recovery?.metadataRecovered;

    const rawLosses = Array.isArray(parsedDiskReport?.metadataLosses)
      ? parsedDiskReport.metadataLosses.flatMap((loss) => {
          const checked = recoveryMetadataLossSchema.safeParse(loss);
          return checked.success ? [checked.data] : [];
        })
      : summary.recovery?.metadataLosses;

    const recoveredFrom =
      typeof parsedDiskReport?.recoveredFrom === 'string' &&
      parsedDiskReport.recoveredFrom.trim().length > 0
        ? looksLikeHostAbsolutePath(parsedDiskReport.recoveredFrom)
          ? redactHostPathToBasename(parsedDiskReport.recoveredFrom)
          : parsedDiskReport.recoveredFrom.trim()
        : undefined;

    const primaryFailure =
      typeof parsedDiskReport?.primaryFailure === 'string' &&
      parsedDiskReport.primaryFailure.trim().length > 0
        ? redactEmbeddedHostPaths(parsedDiskReport.primaryFailure.trim()).slice(0, 2048)
        : undefined;

    const createdAt =
      typeof parsedDiskReport?.createdAt === 'string' &&
      parsedDiskReport.createdAt.trim().length > 0
        ? parsedDiskReport.createdAt.trim()
        : undefined;

    return {
      libraryId: input.libraryId,
      hasRecoveryReport: Boolean(reportPath || summary.recovery),
      reportFileName: reportPath ? redactHostPathToBasename(reportPath) : null,
      recovery: {
        mode,
        ...(recoveredFrom === undefined ? {} : { recoveredFrom }),
        ...(rawRecoveredCount === undefined ? {} : { recoveredAssetCount: rawRecoveredCount }),
        ...(rawMetadataRecovered === undefined ? {} : { metadataRecovered: rawMetadataRecovered }),
        ...(rawLosses === undefined ? {} : { metadataLosses: rawLosses }),
        ...(primaryFailure === undefined ? {} : { primaryFailure }),
        ...(createdAt === undefined ? {} : { createdAt }),
      },
    };
  }

  async function previewFileImportDryRun(input: {
    libraryId: string;
    commandInput: DomainACommandInput<'file.import'>;
    signal?: AbortSignal;
  }): Promise<DomainACommandResult<'file.import'>> {
    const expandImageSequences = resolveImportExpandImageSequences(input.commandInput);
    const planned = await deps.workerClient.request(
      {
        type: 'automation.file-import-plan',
        libraryId: input.libraryId,
        sourceKind: input.commandInput.sourceKind,
        sourcePaths: input.commandInput.sourcePaths.slice(0, 1_000),
        ...(input.commandInput.targetFolderId === undefined
          ? {}
          : { targetFolderId: input.commandInput.targetFolderId }),
        ...(input.commandInput.imageSequenceFps === undefined
          ? {}
          : { imageSequenceFps: input.commandInput.imageSequenceFps }),
        ...(expandImageSequences === undefined ? {} : { expandImageSequences }),
      },
      { signal: input.signal, readonly: true },
    );
    if (!planned.ok) {
      throw new DomainAHostHandlerError(planned.error);
    }
    if (planned.type !== 'automation.file-import-planned') {
      throw new DomainAHostHandlerError(createPublicError('INTERNAL_ERROR'));
    }
    const { plan } = planned;
    const blockedCount = plan.suspectedDuplicateCount + plan.nameConflictCount;
    return {
      status: 'dry-run',
      dryRun: true,
      plan: {
        targetCount: plan.fileCount,
        executableCount: Math.max(0, plan.fileCount - blockedCount),
        blockedCount,
        conflictCount: plan.nameConflictCount,
        totalBytes: plan.totalBytes,
        suspectedDuplicateCount: plan.suspectedDuplicateCount,
        libraryDuplicateCount: plan.libraryDuplicateCount,
        nameConflictCount: plan.nameConflictCount,
      },
    };
  }

  function canHandle(
    commandId: string,
    commandInput?: unknown,
  ): commandId is DomainAHostHandledCommandId {
    switch (commandId) {
      case 'sync.probe':
      case 'sync.preview':
      case 'sync.run':
      case 'sync.asset-card-status':
      case 'linked-folder.relink-batch.preview':
      case 'linked-folder.relink-batch.apply':
      case 'library.recovery-report':
        return true;
      case 'file.import':
        return (
          typeof commandInput === 'object' &&
          commandInput !== null &&
          'dryRun' in commandInput &&
          (commandInput as { dryRun?: unknown }).dryRun === true
        );
      default:
        return false;
    }
  }

  return {
    canHandle,
    syncProbe,
    syncPreview,
    syncRun,
    syncAssetCardStatus,
    previewLinkedFolderRelinkBatch,
    applyLinkedFolderRelinkBatch,
    getLibraryRecoveryReport,
    previewFileImportDryRun,
    async execute({ commandId, libraryId, commandInput, signal }) {
      try {
        switch (commandId) {
          case 'sync.probe':
            return { ok: true, result: await syncProbe({ libraryId, signal }) };
          case 'sync.preview':
            return { ok: true, result: await syncPreview({ libraryId, signal }) };
          case 'sync.run': {
            const parsed = (commandInput ?? {}) as DomainACommandInput<'sync.run'>;
            return {
              ok: true,
              result: await syncRun({ libraryId, dryRun: parsed.dryRun, signal }),
            };
          }
          case 'sync.asset-card-status': {
            const parsed = (commandInput ?? {}) as DomainACommandInput<'sync.asset-card-status'>;
            return {
              ok: true,
              result: await syncAssetCardStatus({
                libraryId,
                assetIds: parsed.assetIds,
                signal,
              }),
            };
          }
          case 'linked-folder.relink-batch.preview': {
            const parsed =
              commandInput as DomainACommandInput<'linked-folder.relink-batch.preview'>;
            return {
              ok: true,
              result: await previewLinkedFolderRelinkBatch({
                libraryId,
                candidateParentPath: parsed.candidateParentPath,
                folderIds: parsed.folderIds,
                signal,
              }),
            };
          }
          case 'linked-folder.relink-batch.apply': {
            const parsed =
              commandInput as DomainACommandInput<'linked-folder.relink-batch.apply'>;
            return {
              ok: true,
              result: await applyLinkedFolderRelinkBatch({
                libraryId,
                previewId: parsed.previewId,
                folderIds: parsed.folderIds,
                mappings: parsed.mappings,
                signal,
              }),
            };
          }
          case 'library.recovery-report':
            return {
              ok: true,
              result: await getLibraryRecoveryReport({ libraryId, signal }),
            };
          case 'file.import': {
            const parsed = commandInput as DomainACommandInput<'file.import'>;
            return {
              ok: true,
              result: await previewFileImportDryRun({
                libraryId,
                commandInput: parsed,
                signal,
              }),
            };
          }
          default:
            return { ok: false, error: createPublicError('INTERNAL_ERROR') };
        }
      } catch (error) {
        if (error instanceof DomainAHostHandlerError) {
          return { ok: false, error: error.publicError };
        }
        return { ok: false, error: toPublicError(error) };
      }
    },
  };
}
