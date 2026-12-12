import { randomUUID } from 'node:crypto';
import dns from 'node:dns';
import net from 'node:net';

import { validateOnlineHttpUrl } from '../../shared/online-assets';
import {
  createPublicError,
  toPublicError,
  type PublicError,
} from '../../shared/protocol/errors';
import type { WorkerCommand } from '../../shared/protocol/requests';
import type { WorkerResult } from '../../shared/protocol/responses';
import { automationAssetSummary } from '../registry/capabilities-and-helpers';
import {
  type DomainB1CommandInput,
  type DomainB1CommandResult,
  redactCompanionRelativePath,
  sanitizeOnlineAssetDescriptorForAutomation,
  validatePublicRemoteHttpUrl,
} from '../registry/domain-b1-asset-commands';

const RELINK_PREVIEW_TTL_MS = 10 * 60_000;
const MTIME_TOLERANCE_MS = 1;

export type DomainBDryRunCommandId =
  | 'asset.copy'
  | 'asset.move'
  | 'asset.rename-files'
  | 'asset.restore-if-original-vacant';

export type DomainBHostHandledCommandId =
  | 'online.asset.create'
  | 'online.asset.read'
  | 'online.asset.update'
  | 'online.asset.refresh'
  | 'online.asset.download-video'
  | 'online.asset.save-frame'
  | 'asset.import-from-url'
  | 'model.convert-fbx'
  | 'asset.relink-batch.preview'
  | 'asset.relink-batch.apply'
  | 'asset.text.save'
  | DomainBDryRunCommandId;

export class DomainBHostHandlerError extends Error {
  readonly publicError: PublicError;

  constructor(publicError: PublicError) {
    super(publicError.message);
    this.name = 'DomainBHostHandlerError';
    this.publicError = publicError;
  }
}

export interface DomainBWorkerRequester {
  request(
    command: WorkerCommand,
    options?: {
      signal?: AbortSignal;
      readonly?: boolean;
    },
  ): Promise<WorkerResult>;
}

export interface DomainBRelinkPreviewStoreLike {
  create(libraryId: string, newRootPath: string): string;
  take(libraryId: string, previewId: string): string | undefined;
  cancel(libraryId: string, previewId: string): void;
}

export interface DomainBHostHandlersDeps {
  workerClient: DomainBWorkerRequester;
  relinkPreviewStore?: DomainBRelinkPreviewStoreLike;
  captureOnlineVideoFrameBase64?: (input: {
    libraryId: string;
    assetId: string;
    url: string;
    timestampMs?: number;
    mimeType?: 'image/png' | 'image/jpeg' | 'image/webp';
  }) => Promise<{
    dataBase64: string;
    mimeType?: 'image/png' | 'image/jpeg' | 'image/webp';
  } | null>;
  lookupHostAddresses?: (hostname: string) => Promise<readonly { address: string }[]>;
  onImportCompleted?: (input: {
    libraryId: string;
    assetIds: string[];
    targetFolderId?: string;
  }) => Promise<void> | void;
}

function createInMemoryRelinkPreviewStore(): DomainBRelinkPreviewStoreLike {
  const entries = new Map<
    string,
    { libraryId: string; newRootPath: string; expiresAt: number }
  >();

  const sweep = (now: number): void => {
    for (const [id, entry] of entries) {
      if (entry.expiresAt <= now) entries.delete(id);
    }
  };

  return {
    create(libraryId: string, newRootPath: string): string {
      const now = Date.now();
      sweep(now);
      const previewId = randomUUID();
      entries.set(previewId, {
        libraryId,
        newRootPath,
        expiresAt: now + RELINK_PREVIEW_TTL_MS,
      });
      return previewId;
    },
    take(libraryId: string, previewId: string): string | undefined {
      const now = Date.now();
      sweep(now);
      const entry = entries.get(previewId);
      if (!entry || entry.libraryId !== libraryId) return undefined;
      entries.delete(previewId);
      return entry.newRootPath;
    },
    cancel(libraryId: string, previewId: string): void {
      const entry = entries.get(previewId);
      if (entry?.libraryId === libraryId) entries.delete(previewId);
    },
  };
}

function stripMatchingExtension(title: string, currentDisplayName: string): string {
  const trimmed = title.trim();
  const dotIndex = currentDisplayName.lastIndexOf('.');
  if (dotIndex <= 0) return trimmed;
  const currentExt = currentDisplayName.slice(dotIndex);
  if (trimmed.length > currentExt.length && trimmed.toLowerCase().endsWith(currentExt.toLowerCase())) {
    return trimmed.slice(0, -currentExt.length).trim() || trimmed;
  }
  return trimmed;
}

function hasDryRunFlag(commandInput: unknown): boolean {
  return (
    typeof commandInput === 'object' &&
    commandInput !== null &&
    'dryRun' in commandInput &&
    (commandInput as { dryRun?: unknown }).dryRun === true
  );
}

export function createDomainBHostHandlers(deps: DomainBHostHandlersDeps) {
  const relinkStore = deps.relinkPreviewStore ?? createInMemoryRelinkPreviewStore();

  async function requestWorkerOrThrow(
    command: WorkerCommand,
    options?: { signal?: AbortSignal; readonly?: boolean },
  ): Promise<Extract<WorkerResult, { ok: true }>> {
    const result = await deps.workerClient.request(command, options);
    if (!result.ok) {
      throw new DomainBHostHandlerError(result.error);
    }
    return result;
  }

  async function assertPublicRemoteTargetUrl(
    rawUrl: string,
    options?: { resolveDns?: boolean },
  ): Promise<string> {
    const safeUrl = validatePublicRemoteHttpUrl(rawUrl);
    if (!safeUrl) {
      throw new DomainBHostHandlerError(createPublicError('WEB_MEDIA_URL_INVALID'));
    }
    if (options?.resolveDns) {
      const parsed = new URL(safeUrl);
      const host = parsed.hostname.replace(/^\[|\]$/gu, '');
      if (net.isIP(host) === 0) {
        const lookup = deps.lookupHostAddresses
          ?? ((hostname: string) => dns.promises.lookup(hostname, { all: true, verbatim: true }));
        let records: readonly { address: string }[];
        try {
          records = await lookup(host);
        } catch {
          throw new DomainBHostHandlerError(createPublicError('WEB_MEDIA_URL_INVALID'));
        }
        if (records.length === 0) {
          throw new DomainBHostHandlerError(createPublicError('WEB_MEDIA_URL_INVALID'));
        }
        for (const record of records) {
          const probeLiteral = record.address.includes(':')
            ? `http://[${record.address}]/`
            : `http://${record.address}/`;
          if (!validatePublicRemoteHttpUrl(probeLiteral)) {
            throw new DomainBHostHandlerError(createPublicError('WEB_MEDIA_URL_INVALID'));
          }
        }
      }
    }
    return safeUrl;
  }

  async function assertStoredOnlineAssetTargetsPublic(input: {
    libraryId: string;
    assetId: string;
    signal?: AbortSignal;
  }): Promise<DomainB1CommandResult<'online.asset.read'>> {
    const rawRead = await requestWorkerOrThrow(
      {
        type: 'online.asset.read',
        libraryId: input.libraryId,
        assetId: input.assetId,
      },
      { signal: input.signal, readonly: true },
    );
    if (rawRead.type !== 'online.asset.read') {
      throw new DomainBHostHandlerError(createPublicError('INTERNAL_ERROR'));
    }
    for (const candidate of [
      rawRead.descriptor.url,
      rawRead.descriptor.coverUrl,
      rawRead.descriptor.streamUrl,
      rawRead.descriptor.embedUrl,
    ]) {
      if (candidate !== undefined) {
        await assertPublicRemoteTargetUrl(candidate, { resolveDns: true });
      }
    }
    return {
      assetId: rawRead.assetId,
      descriptor: sanitizeOnlineAssetDescriptorForAutomation(rawRead.descriptor),
      isFallbackThumbnail: rawRead.isFallbackThumbnail ?? false,
    };
  }

  async function createOnlineAsset(input: {
    libraryId: string;
    commandInput: DomainB1CommandInput<'online.asset.create'>;
    signal?: AbortSignal;
  }): Promise<DomainB1CommandResult<'online.asset.create'>> {
    const safeUrl = await assertPublicRemoteTargetUrl(input.commandInput.url, {
      resolveDns: input.commandInput.skipResolve !== true,
    });
    const folderId = input.commandInput.targetFolderId ?? input.commandInput.folderId;
    const notes = input.commandInput.description ?? input.commandInput.notes;
    const result = await requestWorkerOrThrow(
      {
        type: 'online.asset.create',
        libraryId: input.libraryId,
        url: safeUrl,
        ...(folderId === undefined ? {} : { folderId }),
        ...(input.commandInput.kind === undefined ? {} : { kind: input.commandInput.kind }),
        ...(input.commandInput.title === undefined ? {} : { title: input.commandInput.title }),
        ...(input.commandInput.tags === undefined ? {} : { tags: input.commandInput.tags }),
        ...(notes === undefined ? {} : { notes }),
        ...(input.commandInput.skipResolve === undefined
          ? {}
          : { skipResolve: input.commandInput.skipResolve }),
      },
      { signal: input.signal },
    );
    if (result.type !== 'online.asset.created') {
      throw new DomainBHostHandlerError(createPublicError('INTERNAL_ERROR'));
    }
    await deps.onImportCompleted?.({
      libraryId: input.libraryId,
      assetIds: [result.asset.assetId],
      ...(folderId === undefined ? {} : { targetFolderId: folderId }),
    });
    return {
      asset: automationAssetSummary(result.asset),
      descriptor: sanitizeOnlineAssetDescriptorForAutomation(result.descriptor),
    };
  }

  async function readOnlineAsset(input: {
    libraryId: string;
    commandInput: DomainB1CommandInput<'online.asset.read'>;
    signal?: AbortSignal;
  }): Promise<DomainB1CommandResult<'online.asset.read'>> {
    const result = await requestWorkerOrThrow(
      {
        type: 'online.asset.read',
        libraryId: input.libraryId,
        assetId: input.commandInput.assetId,
      },
      { signal: input.signal, readonly: true },
    );
    if (result.type !== 'online.asset.read') {
      throw new DomainBHostHandlerError(createPublicError('INTERNAL_ERROR'));
    }
    return {
      assetId: result.assetId,
      descriptor: sanitizeOnlineAssetDescriptorForAutomation(result.descriptor),
      isFallbackThumbnail: result.isFallbackThumbnail ?? false,
    };
  }

  async function updateOnlineAsset(input: {
    libraryId: string;
    commandInput: DomainB1CommandInput<'online.asset.update'>;
    signal?: AbortSignal;
  }): Promise<DomainB1CommandResult<'online.asset.update'>> {
    const validateOptionalUrl = (value: string | null | undefined): string | null | undefined => {
      if (value === undefined || value === null) return value;
      const safe = validatePublicRemoteHttpUrl(value);
      if (!safe) {
        throw new DomainBHostHandlerError(createPublicError('WEB_MEDIA_URL_INVALID'));
      }
      return safe;
    };
    const url = validateOptionalUrl(input.commandInput.url) ?? undefined;
    const coverUrl = validateOptionalUrl(input.commandInput.coverUrl);
    const streamUrl = validateOptionalUrl(input.commandInput.streamUrl);
    const embedUrl = validateOptionalUrl(input.commandInput.embedUrl);
    const result = await requestWorkerOrThrow(
      {
        type: 'online.asset.update',
        libraryId: input.libraryId,
        assetId: input.commandInput.assetId,
        ...(url === undefined ? {} : { url }),
        ...(input.commandInput.title === undefined ? {} : { title: input.commandInput.title }),
        ...(input.commandInput.description === undefined
          ? {}
          : { description: input.commandInput.description }),
        ...(coverUrl === undefined ? {} : { coverUrl }),
        ...(streamUrl === undefined ? {} : { streamUrl }),
        ...(embedUrl === undefined ? {} : { embedUrl }),
      },
      { signal: input.signal },
    );
    if (result.type !== 'online.asset.updated') {
      throw new DomainBHostHandlerError(createPublicError('INTERNAL_ERROR'));
    }
    return {
      asset: automationAssetSummary(result.asset),
      descriptor: sanitizeOnlineAssetDescriptorForAutomation(result.descriptor),
    };
  }

  async function refreshOnlineAsset(input: {
    libraryId: string;
    commandInput: DomainB1CommandInput<'online.asset.refresh'>;
    signal?: AbortSignal;
  }): Promise<DomainB1CommandResult<'online.asset.refresh'>> {
    await assertStoredOnlineAssetTargetsPublic({
      libraryId: input.libraryId,
      assetId: input.commandInput.assetId,
      signal: input.signal,
    });
    const result = await requestWorkerOrThrow(
      {
        type: 'online.asset.refresh',
        libraryId: input.libraryId,
        assetId: input.commandInput.assetId,
        ...(input.commandInput.refreshCover === undefined
          ? {}
          : { refreshCover: input.commandInput.refreshCover }),
      },
      { signal: input.signal },
    );
    if (result.type !== 'online.asset.refreshed') {
      throw new DomainBHostHandlerError(createPublicError('INTERNAL_ERROR'));
    }
    return {
      asset: automationAssetSummary(result.asset),
      descriptor: sanitizeOnlineAssetDescriptorForAutomation(result.descriptor),
    };
  }

  async function downloadOnlineVideo(input: {
    libraryId: string;
    commandInput: DomainB1CommandInput<'online.asset.download-video'>;
    signal?: AbortSignal;
  }): Promise<DomainB1CommandResult<'online.asset.download-video'>> {
    await assertStoredOnlineAssetTargetsPublic({
      libraryId: input.libraryId,
      assetId: input.commandInput.assetId,
      signal: input.signal,
    });
    const result = await requestWorkerOrThrow(
      {
        type: 'online.asset.download-video',
        libraryId: input.libraryId,
        assetId: input.commandInput.assetId,
      },
      { signal: input.signal },
    );
    if (result.type !== 'online.asset.video-downloaded') {
      throw new DomainBHostHandlerError(createPublicError('INTERNAL_ERROR'));
    }
    await deps.onImportCompleted?.({
      libraryId: input.libraryId,
      assetIds: [result.asset.assetId],
    });
    return {
      asset: automationAssetSummary(result.asset),
    };
  }

  async function saveOnlineVideoFrame(input: {
    libraryId: string;
    commandInput: DomainB1CommandInput<'online.asset.save-frame'>;
    signal?: AbortSignal;
  }): Promise<DomainB1CommandResult<'online.asset.save-frame'>> {
    let imageBase64 = input.commandInput.dataBase64 ?? input.commandInput.imageBase64;
    let mimeType = input.commandInput.mimeType;

    if (!imageBase64) {
      if (!deps.captureOnlineVideoFrameBase64) {
        throw new DomainBHostHandlerError(createPublicError('UNSUPPORTED_MEDIA_TYPE'));
      }
      const online = await assertStoredOnlineAssetTargetsPublic({
        libraryId: input.libraryId,
        assetId: input.commandInput.assetId,
        signal: input.signal,
      });
      const captured = await deps.captureOnlineVideoFrameBase64({
        libraryId: input.libraryId,
        assetId: input.commandInput.assetId,
        url: online.descriptor.streamUrl ?? online.descriptor.url,
        ...(input.commandInput.timestampMs === undefined
          ? {}
          : { timestampMs: input.commandInput.timestampMs }),
        ...(mimeType === undefined ? {} : { mimeType }),
      });
      if (!captured?.dataBase64) {
        throw new DomainBHostHandlerError(createPublicError('UNSUPPORTED_MEDIA_TYPE'));
      }
      imageBase64 = captured.dataBase64;
      mimeType = captured.mimeType ?? mimeType;
    }

    const result = await requestWorkerOrThrow(
      {
        type: 'online.asset.save-frame',
        libraryId: input.libraryId,
        assetId: input.commandInput.assetId,
        imageBase64,
        ...(mimeType === undefined ? {} : { mimeType }),
        ...(input.commandInput.timestampMs === undefined
          ? {}
          : { timestampMs: input.commandInput.timestampMs }),
      },
      { signal: input.signal },
    );
    if (result.type !== 'online.asset.frame-saved') {
      throw new DomainBHostHandlerError(createPublicError('INTERNAL_ERROR'));
    }
    await deps.onImportCompleted?.({
      libraryId: input.libraryId,
      assetIds: [result.asset.assetId],
    });
    return {
      asset: automationAssetSummary(result.asset),
    };
  }

  async function assignTagNamesToAsset(input: {
    libraryId: string;
    assetId: string;
    tagNames: readonly string[];
    signal?: AbortSignal;
  }): Promise<void> {
    const normalizedNames = [
      ...new Set(input.tagNames.map((name) => name.trim()).filter((name) => name.length > 0)),
    ];
    if (normalizedNames.length === 0) return;

    const listed = await requestWorkerOrThrow(
      { type: 'tag.list', libraryId: input.libraryId },
      { signal: input.signal, readonly: true },
    );
    if (listed.type !== 'tag.list') {
      throw new DomainBHostHandlerError(createPublicError('INTERNAL_ERROR'));
    }
    const existingByLower = new Map(
      listed.tags.map((tag) => [tag.name.trim().toLowerCase(), tag.tagId]),
    );
    const tagIds: string[] = [];
    for (const tagName of normalizedNames) {
      const existingId = existingByLower.get(tagName.toLowerCase());
      if (existingId) {
        tagIds.push(existingId);
        continue;
      }
      const created = await requestWorkerOrThrow(
        {
          type: 'tag.create',
          libraryId: input.libraryId,
          name: tagName,
        },
        { signal: input.signal },
      );
      if (created.type !== 'tag.created') {
        throw new DomainBHostHandlerError(createPublicError('INTERNAL_ERROR'));
      }
      existingByLower.set(tagName.toLowerCase(), created.tag.tagId);
      tagIds.push(created.tag.tagId);
    }

    if (tagIds.length > 0) {
      await requestWorkerOrThrow(
        {
          type: 'tag.assign',
          libraryId: input.libraryId,
          assetIds: [input.assetId],
          tagIds,
        },
        { signal: input.signal },
      );
    }
  }

  async function importAssetFromUrl(input: {
    libraryId: string;
    commandInput: DomainB1CommandInput<'asset.import-from-url'>;
    signal?: AbortSignal;
  }): Promise<DomainB1CommandResult<'asset.import-from-url'>> {
    const safeMediaUrl = validatePublicRemoteHttpUrl(input.commandInput.url);
    if (!safeMediaUrl) {
      throw new DomainBHostHandlerError(createPublicError('WEB_MEDIA_URL_INVALID'));
    }
    let safeSourcePageUrl: string | undefined;
    if (input.commandInput.sourcePageUrl !== undefined) {
      const validatedSource = validateOnlineHttpUrl(input.commandInput.sourcePageUrl);
      if (!validatedSource) {
        throw new DomainBHostHandlerError(createPublicError('WEB_MEDIA_URL_INVALID'));
      }
      safeSourcePageUrl = validatedSource;
    }

    const requestedFolder =
      input.commandInput.targetFolderId !== undefined
        ? input.commandInput.targetFolderId
        : input.commandInput.folderId;
    const targetFolderId = requestedFolder ?? undefined;

    const saved = await requestWorkerOrThrow(
      {
        type: 'extension.save-from-url',
        libraryId: input.libraryId,
        mediaUrl: safeMediaUrl,
        ...(targetFolderId === undefined ? {} : { targetFolderId }),
        ...(safeSourcePageUrl === undefined ? {} : { sourcePageUrl: safeSourcePageUrl }),
        ...(input.commandInput.mediaType === undefined
          ? {}
          : { mediaType: input.commandInput.mediaType }),
      },
      { signal: input.signal },
    );
    if (saved.type !== 'extension.asset-saved') {
      throw new DomainBHostHandlerError(createPublicError('INTERNAL_ERROR'));
    }

    let currentAsset = saved.asset;
    let isDuplicate = saved.duplicate === true;

    if (isDuplicate && input.commandInput.suspectedDuplicateDecision === 'create-copy') {
      const copied = await requestWorkerOrThrow(
        {
          type: 'asset.copy',
          libraryId: input.libraryId,
          assetIds: [currentAsset.assetId],
          targetFolderId: targetFolderId ?? null,
          conflictStrategy: 'keep-both',
        },
        { signal: input.signal },
      );
      if (copied.type === 'asset.copied' && copied.assets[0]) {
        currentAsset = copied.assets[0];
        isDuplicate = false;
      }
    }

    if (!isDuplicate) {
      if (input.commandInput.title !== undefined) {
        const baseName = stripMatchingExtension(input.commandInput.title, currentAsset.displayName);
        if (baseName.length > 0) {
          const renamed = await requestWorkerOrThrow(
            {
              type: 'asset.rename-file',
              libraryId: input.libraryId,
              assetId: currentAsset.assetId,
              newBaseName: baseName,
            },
            { signal: input.signal },
          );
          if (renamed.type === 'asset.file-renamed') {
            currentAsset = renamed.asset;
          }
        }
      }

      if (input.commandInput.description !== undefined) {
        const currentMeta = await requestWorkerOrThrow(
          {
            type: 'asset.metadata.get',
            libraryId: input.libraryId,
            assetId: currentAsset.assetId,
          },
          { signal: input.signal, readonly: true },
        );
        if (currentMeta.type === 'asset.metadata.got') {
          await requestWorkerOrThrow(
            {
              type: 'asset.metadata.set',
              libraryId: input.libraryId,
              assetId: currentAsset.assetId,
              expectedVersion: currentMeta.metadata.entityVersion,
              description: input.commandInput.description,
            },
            { signal: input.signal },
          );
        }
      }

      if (input.commandInput.tags && input.commandInput.tags.length > 0) {
        await assignTagNamesToAsset({
          libraryId: input.libraryId,
          assetId: currentAsset.assetId,
          tagNames: input.commandInput.tags,
          signal: input.signal,
        });
      }

      await deps.onImportCompleted?.({
        libraryId: input.libraryId,
        assetIds: [currentAsset.assetId],
        ...(targetFolderId === undefined ? {} : { targetFolderId }),
      });
    }

    return {
      asset: automationAssetSummary(currentAsset),
      duplicate: isDuplicate,
    };
  }

  async function convertModelFbx(input: {
    libraryId: string;
    commandInput: DomainB1CommandInput<'model.convert-fbx'>;
    signal?: AbortSignal;
  }): Promise<DomainB1CommandResult<'model.convert-fbx'>> {
    const result = await requestWorkerOrThrow(
      {
        type: 'model.convert-fbx',
        libraryId: input.libraryId,
        assetId: input.commandInput.assetId,
      },
      { signal: input.signal },
    );
    if (result.type !== 'model.convert-fbx.done') {
      throw new DomainBHostHandlerError(createPublicError('INTERNAL_ERROR'));
    }
    return {
      assetId: result.assetId,
      status: result.status,
      ...(result.glbArtifactId === undefined ? {} : { glbArtifactId: result.glbArtifactId }),
      ...(result.errorCode === undefined ? {} : { errorCode: result.errorCode }),
      ...(result.reason === undefined ? {} : { reason: result.reason }),
      ...(result.stats === undefined ? {} : { stats: result.stats }),
      ...(result.missingTextures === undefined
        ? {}
        : { missingTextures: result.missingTextures.map(redactCompanionRelativePath) }),
      ...(result.warnings === undefined ? {} : { warnings: result.warnings }),
    };
  }

  async function previewAssetRelinkBatch(input: {
    libraryId: string;
    commandInput: DomainB1CommandInput<'asset.relink-batch.preview'>;
    signal?: AbortSignal;
  }): Promise<DomainB1CommandResult<'asset.relink-batch.preview'>> {
    const previewId = relinkStore.create(input.libraryId, input.commandInput.newRootPath);
    try {
      const result = await requestWorkerOrThrow(
        {
          type: 'asset.relink-batch.preview',
          libraryId: input.libraryId,
          newRootPath: input.commandInput.newRootPath,
        },
        { signal: input.signal, readonly: true },
      );
      if (result.type !== 'asset.relink-batch.preview') {
        relinkStore.cancel(input.libraryId, previewId);
        throw new DomainBHostHandlerError(createPublicError('INTERNAL_ERROR'));
      }
      return {
        previewId,
        matchedCount: result.matchedCount,
        unmatchedCount: result.unmatchedCount,
        totalCount: result.totalCount,
        examples: result.examples.map((example) => ({
          relativeFilePath: redactCompanionRelativePath(example.relativeFilePath),
          matched: example.matched,
        })),
      };
    } catch (error) {
      relinkStore.cancel(input.libraryId, previewId);
      throw error;
    }
  }

  async function applyAssetRelinkBatch(input: {
    libraryId: string;
    commandInput: DomainB1CommandInput<'asset.relink-batch.apply'>;
    signal?: AbortSignal;
  }): Promise<DomainB1CommandResult<'asset.relink-batch.apply'>> {
    let resolvedRootPath = input.commandInput.newRootPath;
    if (input.commandInput.previewId !== undefined) {
      const storedRoot = relinkStore.take(input.libraryId, input.commandInput.previewId);
      if (storedRoot !== undefined) {
        resolvedRootPath = storedRoot;
      } else if (resolvedRootPath === undefined) {
        throw new DomainBHostHandlerError(createPublicError('INVALID_STATE_TRANSITION'));
      }
    }
    if (!resolvedRootPath) {
      throw new DomainBHostHandlerError(createPublicError('INVALID_SELECTION'));
    }

    const result = await requestWorkerOrThrow(
      {
        type: 'asset.relink-batch.apply',
        libraryId: input.libraryId,
        newRootPath: resolvedRootPath,
        keepMetadata: input.commandInput.keepMetadata,
      },
      { signal: input.signal },
    );
    if (result.type !== 'asset.relink-batch.applied') {
      throw new DomainBHostHandlerError(createPublicError('INTERNAL_ERROR'));
    }
    return {
      restoredCount: result.restoredCount,
      unchangedMissingCount: result.unchangedMissingCount,
      assets: result.assets.map(automationAssetSummary),
    };
  }

  async function saveTextAsset(input: {
    libraryId: string;
    commandInput: DomainB1CommandInput<'asset.text.save'>;
    signal?: AbortSignal;
  }): Promise<DomainB1CommandResult<'asset.text.save'>> {
    if (input.commandInput.expectedMtimeMs !== undefined) {
      const listed = await requestWorkerOrThrow(
        {
          type: 'asset.list',
          libraryId: input.libraryId,
          recursive: true,
          showIgnored: true,
          assetIds: [input.commandInput.assetId],
        },
        { signal: input.signal, readonly: true },
      );
      if (listed.type !== 'asset.list') {
        throw new DomainBHostHandlerError(createPublicError('INTERNAL_ERROR'));
      }
      const existing = listed.assets.find((item) => item.assetId === input.commandInput.assetId);
      if (!existing) {
        throw new DomainBHostHandlerError(createPublicError('ASSET_NOT_FOUND'));
      }
      const currentMtimeMs = Date.parse(existing.modifiedAt);
      if (
        Number.isFinite(currentMtimeMs) &&
        Math.abs(currentMtimeMs - input.commandInput.expectedMtimeMs) > MTIME_TOLERANCE_MS
      ) {
        throw new DomainBHostHandlerError(createPublicError('VERSION_CONFLICT'));
      }
    }

    const result = await requestWorkerOrThrow(
      {
        type: 'asset.text.save',
        libraryId: input.libraryId,
        assetId: input.commandInput.assetId,
        content: input.commandInput.content,
        ...(input.commandInput.expectedRevisionId === undefined
          ? {}
          : { expectedRevisionId: input.commandInput.expectedRevisionId }),
        ...(input.commandInput.createRevision === undefined
          ? {}
          : { createRevision: input.commandInput.createRevision }),
      },
      { signal: input.signal },
    );
    if (result.type !== 'asset.text.saved') {
      throw new DomainBHostHandlerError(createPublicError('INTERNAL_ERROR'));
    }
    return {
      asset: automationAssetSummary(result.asset),
      revisionId: result.revisionId,
      byteSize: result.byteSize,
      lineCount: result.lineCount,
    };
  }

  async function projectDryRunMutationPlan(input: {
    commandId: DomainBDryRunCommandId;
    libraryId: string;
    commandInput:
      | DomainB1CommandInput<'asset.copy'>
      | DomainB1CommandInput<'asset.move'>
      | DomainB1CommandInput<'asset.rename-files'>
      | DomainB1CommandInput<'asset.restore-if-original-vacant'>;
    signal?: AbortSignal;
  }): Promise<{
    dryRun: true;
    plan: {
      targetCount: number;
      executableCount: number;
      blockedCount: number;
      conflictCount: number;
    };
  }> {
    let planCommand: WorkerCommand;
    switch (input.commandId) {
      case 'asset.copy': {
        const parsed = input.commandInput as DomainB1CommandInput<'asset.copy'>;
        planCommand = {
          type: 'automation.file-operation-plan',
          libraryId: input.libraryId,
          operation: 'copy',
          assetIds: parsed.assetIds,
          targetFolderId: parsed.targetFolderId,
          ...(parsed.conflictStrategy === undefined
            ? {}
            : { conflictStrategy: parsed.conflictStrategy }),
        };
        break;
      }
      case 'asset.move': {
        const parsed = input.commandInput as DomainB1CommandInput<'asset.move'>;
        planCommand = {
          type: 'automation.file-operation-plan',
          libraryId: input.libraryId,
          operation: 'move',
          assetIds: parsed.assetIds,
          targetFolderId: parsed.targetFolderId,
          ...(parsed.conflictStrategy === undefined
            ? {}
            : { conflictStrategy: parsed.conflictStrategy }),
        };
        break;
      }
      case 'asset.rename-files': {
        const parsed = input.commandInput as DomainB1CommandInput<'asset.rename-files'>;
        planCommand = {
          type: 'automation.file-operation-plan',
          libraryId: input.libraryId,
          operation: 'rename-files',
          assetIds: parsed.items.map((item) => item.assetId),
          renameItems: parsed.items,
        };
        break;
      }
      case 'asset.restore-if-original-vacant': {
        const parsed =
          input.commandInput as DomainB1CommandInput<'asset.restore-if-original-vacant'>;
        planCommand = {
          type: 'automation.file-operation-plan',
          libraryId: input.libraryId,
          operation: 'restore-if-original-vacant',
          assetIds: parsed.assetIds,
        };
        break;
      }
    }

    const planned = await requestWorkerOrThrow(planCommand, {
      signal: input.signal,
      readonly: true,
    });
    if (planned.type !== 'automation.file-operation-planned') {
      throw new DomainBHostHandlerError(createPublicError('INTERNAL_ERROR'));
    }
    return {
      dryRun: true,
      plan: {
        targetCount: planned.targetCount,
        executableCount: planned.executableCount,
        blockedCount: planned.blockedCount,
        conflictCount: planned.conflictCount,
      },
    };
  }

  function canHandle(
    commandId: string,
    commandInput?: unknown,
  ): commandId is DomainBHostHandledCommandId {
    switch (commandId) {
      case 'online.asset.create':
      case 'online.asset.read':
      case 'online.asset.update':
      case 'online.asset.refresh':
      case 'online.asset.download-video':
      case 'online.asset.save-frame':
      case 'asset.import-from-url':
      case 'model.convert-fbx':
      case 'asset.relink-batch.preview':
      case 'asset.relink-batch.apply':
        return true;
      case 'asset.text.save':
        return (
          typeof commandInput === 'object' &&
          commandInput !== null &&
          'expectedMtimeMs' in commandInput &&
          (commandInput as { expectedMtimeMs?: unknown }).expectedMtimeMs !== undefined
        );
      case 'asset.copy':
      case 'asset.move':
      case 'asset.rename-files':
      case 'asset.restore-if-original-vacant':
        return hasDryRunFlag(commandInput);
      default:
        return false;
    }
  }

  async function execute(input: {
    commandId: string;
    libraryId: string;
    commandInput: unknown;
    signal?: AbortSignal;
  }): Promise<{ ok: true; result: unknown } | { ok: false; error: PublicError }> {
    try {
      switch (input.commandId) {
        case 'online.asset.create':
          return {
            ok: true,
            result: await createOnlineAsset({
              libraryId: input.libraryId,
              commandInput: input.commandInput as DomainB1CommandInput<'online.asset.create'>,
              signal: input.signal,
            }),
          };
        case 'online.asset.read':
          return {
            ok: true,
            result: await readOnlineAsset({
              libraryId: input.libraryId,
              commandInput: input.commandInput as DomainB1CommandInput<'online.asset.read'>,
              signal: input.signal,
            }),
          };
        case 'online.asset.update':
          return {
            ok: true,
            result: await updateOnlineAsset({
              libraryId: input.libraryId,
              commandInput: input.commandInput as DomainB1CommandInput<'online.asset.update'>,
              signal: input.signal,
            }),
          };
        case 'online.asset.refresh':
          return {
            ok: true,
            result: await refreshOnlineAsset({
              libraryId: input.libraryId,
              commandInput: input.commandInput as DomainB1CommandInput<'online.asset.refresh'>,
              signal: input.signal,
            }),
          };
        case 'online.asset.download-video':
          return {
            ok: true,
            result: await downloadOnlineVideo({
              libraryId: input.libraryId,
              commandInput:
                input.commandInput as DomainB1CommandInput<'online.asset.download-video'>,
              signal: input.signal,
            }),
          };
        case 'online.asset.save-frame':
          return {
            ok: true,
            result: await saveOnlineVideoFrame({
              libraryId: input.libraryId,
              commandInput: input.commandInput as DomainB1CommandInput<'online.asset.save-frame'>,
              signal: input.signal,
            }),
          };
        case 'asset.import-from-url':
          return {
            ok: true,
            result: await importAssetFromUrl({
              libraryId: input.libraryId,
              commandInput: input.commandInput as DomainB1CommandInput<'asset.import-from-url'>,
              signal: input.signal,
            }),
          };
        case 'model.convert-fbx':
          return {
            ok: true,
            result: await convertModelFbx({
              libraryId: input.libraryId,
              commandInput: input.commandInput as DomainB1CommandInput<'model.convert-fbx'>,
              signal: input.signal,
            }),
          };
        case 'asset.relink-batch.preview':
          return {
            ok: true,
            result: await previewAssetRelinkBatch({
              libraryId: input.libraryId,
              commandInput:
                input.commandInput as DomainB1CommandInput<'asset.relink-batch.preview'>,
              signal: input.signal,
            }),
          };
        case 'asset.relink-batch.apply':
          return {
            ok: true,
            result: await applyAssetRelinkBatch({
              libraryId: input.libraryId,
              commandInput: input.commandInput as DomainB1CommandInput<'asset.relink-batch.apply'>,
              signal: input.signal,
            }),
          };
        case 'asset.text.save':
          return {
            ok: true,
            result: await saveTextAsset({
              libraryId: input.libraryId,
              commandInput: input.commandInput as DomainB1CommandInput<'asset.text.save'>,
              signal: input.signal,
            }),
          };
        case 'asset.copy':
        case 'asset.move':
        case 'asset.rename-files':
        case 'asset.restore-if-original-vacant':
          return {
            ok: true,
            result: await projectDryRunMutationPlan({
              commandId: input.commandId,
              libraryId: input.libraryId,
              commandInput: input.commandInput as
                | DomainB1CommandInput<'asset.copy'>
                | DomainB1CommandInput<'asset.move'>
                | DomainB1CommandInput<'asset.rename-files'>
                | DomainB1CommandInput<'asset.restore-if-original-vacant'>,
              signal: input.signal,
            }),
          };
        default:
          return { ok: false, error: createPublicError('INTERNAL_ERROR') };
      }
    } catch (error) {
      if (error instanceof DomainBHostHandlerError) {
        return { ok: false, error: error.publicError };
      }
      return { ok: false, error: toPublicError(error) };
    }
  }

  return {
    canHandle,
    execute,
    createOnlineAsset,
    readOnlineAsset,
    updateOnlineAsset,
    refreshOnlineAsset,
    downloadOnlineVideo,
    saveOnlineVideoFrame,
    importAssetFromUrl,
    convertModelFbx,
    previewAssetRelinkBatch,
    applyAssetRelinkBatch,
    saveTextAsset,
    projectDryRunMutationPlan,
  };
}

export type DomainBHostHandlers = ReturnType<typeof createDomainBHostHandlers>;
