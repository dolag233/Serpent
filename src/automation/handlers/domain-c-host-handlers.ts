import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import {
  clipboard as electronClipboard,
  nativeImage as electronNativeImage,
  type NativeImage,
} from 'electron';

import type {
  PluginContributionTarget,
} from '../../plugins/plugin-contributions';
import type { AssetSummary } from '../../shared/asset-types';
import {
  desktopWorkspaceControlPayloadSchema,
  type DesktopUserSelection,
  type DesktopUserState,
  type PluginOpenViewLocation,
} from '../../shared/desktop-user-state';
import { isEmbeddingSelectionId } from '../../shared/embedding/http-service';
import { resolveEffectiveEmbeddingSelection } from '../../shared/embedding/library-binding';
import { loadSharp } from '../../shared/load-sharp';
import {
  SHELL_OPEN_PLUGIN_VIEW_CHANNEL,
  SHELL_REVEAL_ASSET_CHANNEL,
  SHELL_WORKSPACE_CONTROL_CHANNEL,
} from '../../shared/protocol/channels';
import {
  createPublicError,
  type PublicError,
} from '../../shared/protocol/errors';
import type { WorkerCommand } from '../../shared/protocol/requests';
import type { WorkerResult } from '../../shared/protocol/responses';
import type { DesktopUserStateStore } from '../../main/desktop-user-state-store';
import { parseEmbeddingModelCatalog } from '../../main/embedding-model-catalog';
import {
  tryHandleEmbeddingModelRequest,
  type EmbeddingModelRuntime,
} from '../../main/library-request/embedding-models';
import { resolveHostMediaBinaries } from '../../main/media-binary-env';
import {
  automationAssetSummary,
  pageFromCompleteList,
  type AutomationSource,
} from '../registry/capabilities-and-helpers';
import {
  DERIVATIVE_READ_MAX_BYTES,
  DERIVATIVE_READ_MAX_EDGE_PX,
  type DomainCCommandId,
  type DomainCCommandInput,
  type DomainCCommandResult,
} from '../registry/domain-c-ai-media-desktop-commands';

const execFileAsync = promisify(execFile);

export type DomainCHostErrorCode =
  | 'EMBEDDING_NOT_CONFIGURED'
  | 'SEMANTIC_INDEX_NOT_READY'
  | 'SEMANTIC_SEARCH_FAILED'
  | 'ASSET_NOT_FOUND'
  | 'UNSUPPORTED_MEDIA_TYPE'
  | 'DERIVATIVE_NOT_READY'
  | 'DERIVATIVE_TOO_LARGE'
  | 'MEDIA_BINARIES_NOT_FOUND'
  | 'CLIPBOARD_WRITE_FAILED'
  | 'PLUGIN_VIEW_NOT_FOUND'
  | 'DESKTOP_WINDOW_UNAVAILABLE'
  | 'WORKER_UNAVAILABLE';

export class DomainCHostHandlerError extends Error {
  public readonly code: DomainCHostErrorCode;
  public readonly publicError: PublicError;

  public constructor(
    code: DomainCHostErrorCode,
    publicError: PublicError,
    message?: string,
  ) {
    super(message ?? publicError.message);
    this.name = 'DomainCHostHandlerError';
    this.code = code;
    this.publicError = publicError;
  }
}

export interface DomainCWorkerRequester {
  request(
    command: WorkerCommand,
    options?: { signal?: AbortSignal; readonly?: boolean },
  ): Promise<WorkerResult>;
}

export interface DomainCWindowTarget {
  isDestroyed(): boolean;
  send(channel: string, payload: unknown): void;
}

export interface DomainCPluginContributionItem {
  readonly id: string;
  readonly localId?: string;
  readonly pluginId: string;
  readonly pluginInstanceId: string;
  readonly target: PluginContributionTarget;
}

export interface DomainCPluginContributionProvider {
  listContributions(filter?: {
    target?: PluginContributionTarget;
  }): readonly DomainCPluginContributionItem[];
}

export interface DomainCClipboardAdapter {
  writeImage(image: NativeImage): void;
}

export interface DomainCNativeImageAdapter {
  createFromBuffer(buffer: Buffer): NativeImage;
  createFromPath(filePath: string): NativeImage;
}

export interface DomainCHostHandlersDependencies {
  getWorkerClient(): DomainCWorkerRequester | undefined;
  getWindowTarget(): DomainCWindowTarget | null;
  desktopUserStateStore: DesktopUserStateStore;
  getEmbeddingRuntime?(): EmbeddingModelRuntime | undefined;
  resolveActiveEmbeddingModelId?(libraryId: string): string | null;
  getPluginContributionProvider?(): DomainCPluginContributionProvider | undefined;
  resolveMediaBinaries?(): { ffmpegPath: string; ffprobePath: string } | undefined;
  clipboard?: DomainCClipboardAdapter;
  nativeImage?: DomainCNativeImageAdapter;
}

export const DOMAIN_C_MAIN_HANDLED_COMMAND_IDS = [
  'desktop.state.get',
  'desktop.selection.get',
  'desktop.navigate',
  'desktop.selection.set',
  'desktop.open-viewer',
  'ui.open-view',
  'clipboard.write-asset-image',
  'asset.semantic-search',
  'asset.find-similar',
  'asset.derivative.read',
  'semantic.index.status',
  'semantic.index.pause',
  'semantic.index.rebuild',
] as const satisfies readonly DomainCCommandId[];

export type DomainCMainHandledCommandId =
  (typeof DOMAIN_C_MAIN_HANDLED_COMMAND_IDS)[number];

const domainCMainHandledSet = new Set<string>(DOMAIN_C_MAIN_HANDLED_COMMAND_IDS);

export function isDomainCHostCommand(
  commandId: string,
): commandId is DomainCMainHandledCommandId {
  return domainCMainHandledSet.has(commandId);
}

const VIEW_TARGETS_BY_LOCATION: Readonly<
  Record<PluginOpenViewLocation, readonly PluginContributionTarget[]>
> = {
  'left-sidebar': ['sidebar.entries'],
  sidebar: ['sidebar.entries'],
  inspector: ['inspector.views', 'inspector.sections'],
  'bottom-panel': ['workspace.views'],
  workspace: ['workspace.views'],
  modal: ['viewer.overlays', 'dialogs'],
  viewer: ['viewer.overlays'],
  settings: ['settings.pages', 'settings.sections'],
};

const DEFAULT_OPEN_VIEW_TARGETS: readonly PluginContributionTarget[] = [
  'sidebar.entries',
  'inspector.views',
  'workspace.views',
  'viewer.overlays',
  'dialogs',
  'settings.pages',
];

function canonicalLocationForTarget(
  target: PluginContributionTarget,
  requested?: PluginOpenViewLocation,
): PluginOpenViewLocation {
  if (requested !== undefined) return requested;
  switch (target) {
    case 'sidebar.entries':
      return 'left-sidebar';
    case 'inspector.views':
    case 'inspector.sections':
      return 'inspector';
    case 'workspace.views':
      return 'bottom-panel';
    case 'viewer.overlays':
    case 'dialogs':
      return 'modal';
    case 'settings.pages':
    case 'settings.sections':
      return 'settings';
    default:
      return 'left-sidebar';
  }
}

function mimeTypeForFormat(
  format: 'webp' | 'jpeg' | 'png',
): 'image/webp' | 'image/jpeg' | 'image/png' {
  switch (format) {
    case 'webp':
      return 'image/webp';
    case 'jpeg':
      return 'image/jpeg';
    case 'png':
      return 'image/png';
  }
}

function inferFormatFromFilePath(filePath: string): 'webp' | 'jpeg' | 'png' | null {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.webp') return 'webp';
  if (ext === '.jpg' || ext === '.jpeg') return 'jpeg';
  if (ext === '.png') return 'png';
  return null;
}

function parseKeywordSearchQuery(rawQuery: string) {
  const tokens = rawQuery
    .trim()
    .split(/\s+/u)
    .map((token) => token.trim().slice(0, 128))
    .filter((token) => token.length > 0)
    .slice(0, 16);
  if (tokens.length === 0) return null;
  return {
    clauses: [
      {
        field: null,
        values: tokens,
        exclude: false,
      },
    ],
  };
}

async function fetchAssetsByIdsInOrder(
  worker: DomainCWorkerRequester,
  libraryId: string,
  orderedIds: readonly string[],
  allowTrashed: boolean,
  signal?: AbortSignal,
): Promise<Map<string, AssetSummary>> {
  const map = new Map<string, AssetSummary>();
  if (orderedIds.length === 0) return map;
  const uniqueIds = [...new Set(orderedIds)];
  for (let offset = 0; offset < uniqueIds.length; offset += 200) {
    const chunk = uniqueIds.slice(offset, offset + 200);
    const listRes = await worker.request(
      {
        type: 'asset.list',
        libraryId,
        recursive: true,
        assetIds: chunk,
      },
      { readonly: true, ...(signal === undefined ? {} : { signal }) },
    );
    if (listRes.ok && listRes.type === 'asset.list') {
      for (const asset of listRes.assets) {
        if (!allowTrashed && asset.deletedAt !== null) continue;
        map.set(asset.assetId, asset);
      }
    }
  }
  if (allowTrashed && map.size < uniqueIds.length) {
    const trashRes = await worker.request(
      { type: 'asset.list-trash', libraryId },
      { readonly: true, ...(signal === undefined ? {} : { signal }) },
    );
    if (trashRes.ok && trashRes.type === 'asset.list-trash') {
      const wanted = new Set(uniqueIds);
      for (const asset of trashRes.assets) {
        if (wanted.has(asset.assetId)) {
          map.set(asset.assetId, asset);
        }
      }
    }
  }
  return map;
}

async function probeVideoDurationSec(
  ffprobePath: string,
  videoPath: string,
  signal?: AbortSignal,
): Promise<{ durationSec: number; width: number; height: number }> {
  try {
    const { stdout } = await execFileAsync(
      ffprobePath,
      [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=width,height:format=duration',
        '-of',
        'json',
        videoPath,
      ],
      { timeout: 15_000, ...(signal === undefined ? {} : { signal }) },
    );
    const parsed = JSON.parse(stdout) as {
      streams?: Array<{ width?: number; height?: number }>;
      format?: { duration?: string | number };
    };
    const stream = parsed.streams?.[0];
    const rawDuration = Number(parsed.format?.duration ?? 0);
    return {
      durationSec: Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : 9,
      width: typeof stream?.width === 'number' && stream.width > 0 ? stream.width : 1280,
      height: typeof stream?.height === 'number' && stream.height > 0 ? stream.height : 720,
    };
  } catch {
    return { durationSec: 9, width: 1280, height: 720 };
  }
}

async function generateTemporaryVideoContactSheet(input: {
  ffmpegPath: string;
  ffprobePath: string;
  videoPath: string;
  maxEdgePx: number;
  durationMsHint: number | null;
  widthHint: number | null;
  heightHint: number | null;
  signal?: AbortSignal;
}): Promise<{ tempFilePath: string; cleanup: () => Promise<void> }> {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'serpent-contact-sheet-'));
  const tempFilePath = path.join(tempDir, 'sheet.jpg');
  const cleanup = async () => {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  };

  try {
    const probed =
      input.durationMsHint !== null &&
      input.durationMsHint > 0 &&
      input.widthHint !== null &&
      input.heightHint !== null
        ? {
          durationSec: Math.max(0.5, input.durationMsHint / 1000),
          width: input.widthHint,
          height: input.heightHint,
        }
        : await probeVideoDurationSec(input.ffprobePath, input.videoPath, input.signal);

    const gridCols = 3;
    const gridRows = 3;
    const frameCount = gridCols * gridRows;
    const targetEdge = Math.min(DERIVATIVE_READ_MAX_EDGE_PX, Math.max(256, input.maxEdgePx));
    const margin = 2;
    const padding = 2;
    const cellBudget = Math.max(
      64,
      Math.floor((targetEdge - 2 * padding - margin * (gridCols - 1)) / gridCols),
    );
    const longEdge = Math.max(1, probed.width, probed.height);
    const cellW = Math.max(16, Math.round(((cellBudget * probed.width) / longEdge) / 2) * 2);
    const cellH = Math.max(16, Math.round(((cellBudget * probed.height) / longEdge) / 2) * 2);
    const interval = Math.max(0.05, probed.durationSec / frameCount);
    const filterGraph = [
      `fps=1/${interval.toFixed(4)}`,
      `scale=${cellW}:${cellH}:flags=lanczos`,
      `tile=${gridCols}x${gridRows}:margin=${margin}:padding=${padding}:color=#1a1a1a`,
    ].join(',');

    await execFileAsync(
      input.ffmpegPath,
      [
        '-y',
        '-i',
        input.videoPath,
        '-vf',
        filterGraph,
        '-frames:v',
        '1',
        '-q:v',
        '4',
        '-update',
        '1',
        tempFilePath,
      ],
      { timeout: 30_000, ...(input.signal === undefined ? {} : { signal: input.signal }) },
    );
    return { tempFilePath, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

async function encodeRasterDerivativeBuffer(input: {
  sourceFilePath: string;
  sourceKnownWidth?: number | null;
  sourceKnownHeight?: number | null;
  maxEdgePx: number;
  format: 'webp' | 'jpeg' | 'png';
  quality: number;
  nativeImageAdapter: DomainCNativeImageAdapter;
}): Promise<{
  buffer: Buffer;
  width: number;
  height: number;
  mimeType: 'image/webp' | 'image/jpeg' | 'image/png';
}> {
  const targetEdge = Math.min(DERIVATIVE_READ_MAX_EDGE_PX, Math.max(64, input.maxEdgePx));
  const mimeType = mimeTypeForFormat(input.format);
  const clampedQuality = Math.min(100, Math.max(1, Math.round(input.quality)));

  // Fast path: if file already matches requested format, known dimensions <= targetEdge, and <= 4 MiB, verify/use sharp or raw bytes.
  try {
    const sharpFactory = loadSharp();
    const encodeAt = async (edge: number, quality: number) => {
      let pipeline = sharpFactory(input.sourceFilePath, { failOn: 'none' })
        .rotate()
        .resize({
          width: edge,
          height: edge,
          fit: 'inside',
          withoutEnlargement: true,
        });
      if (input.format === 'webp') {
        pipeline = pipeline.webp({ quality });
      } else if (input.format === 'jpeg') {
        pipeline = pipeline.jpeg({ quality, mozjpeg: true });
      } else {
        pipeline = pipeline.png({ compressionLevel: 9 });
      }
      return pipeline.toBuffer({ resolveWithObject: true });
    };

    let currentEdge = targetEdge;
    let currentQuality = clampedQuality;
    let encoded = await encodeAt(currentEdge, currentQuality);

    for (let attempt = 0; attempt < 3 && encoded.data.byteLength > DERIVATIVE_READ_MAX_BYTES; attempt += 1) {
      if (input.format !== 'png' && currentQuality > 45) {
        currentQuality = Math.max(40, Math.floor(currentQuality * 0.72));
      } else {
        currentEdge = Math.max(64, Math.floor(currentEdge * 0.72));
      }
      encoded = await encodeAt(currentEdge, currentQuality);
    }

    if (encoded.data.byteLength > DERIVATIVE_READ_MAX_BYTES) {
      throw new DomainCHostHandlerError(
        'DERIVATIVE_TOO_LARGE',
        createPublicError('SEMANTIC_IMAGE_TOO_LARGE'),
        'Encoded derivative image exceeds the 4 MiB output ceiling.',
      );
    }

    return {
      buffer: encoded.data,
      width: Math.min(DERIVATIVE_READ_MAX_EDGE_PX, Math.max(1, encoded.info.width)),
      height: Math.min(DERIVATIVE_READ_MAX_EDGE_PX, Math.max(1, encoded.info.height)),
      mimeType,
    };
  } catch (error) {
    if (error instanceof DomainCHostHandlerError) {
      throw error;
    }

    // Fallback 1: raw artifact bytes if already in matching format and within dimension & byte limits.
    const rawFormat = inferFormatFromFilePath(input.sourceFilePath);
    if (
      rawFormat === input.format &&
      typeof input.sourceKnownWidth === 'number' &&
      typeof input.sourceKnownHeight === 'number' &&
      input.sourceKnownWidth > 0 &&
      input.sourceKnownHeight > 0 &&
      Math.max(input.sourceKnownWidth, input.sourceKnownHeight) <= targetEdge
    ) {
      const rawBytes = await fs.readFile(input.sourceFilePath);
      if (rawBytes.byteLength > 0 && rawBytes.byteLength <= DERIVATIVE_READ_MAX_BYTES) {
        return {
          buffer: rawBytes,
          width: input.sourceKnownWidth,
          height: input.sourceKnownHeight,
          mimeType,
        };
      }
    }

    // Fallback 2: Electron nativeImage resize/encode (supports PNG & JPEG natively).
    const nativeImg = input.nativeImageAdapter.createFromPath(input.sourceFilePath);
    if (!nativeImg.isEmpty()) {
      const size = nativeImg.getSize();
      const longEdge = Math.max(size.width, size.height);
      const resized =
        longEdge > targetEdge && longEdge > 0
          ? nativeImg.resize(
            size.width >= size.height
              ? { width: targetEdge }
              : { height: targetEdge },
          )
          : nativeImg;
      const finalSize = resized.getSize();
      if (input.format === 'jpeg') {
        const jpg = resized.toJPEG(clampedQuality);
        if (jpg.byteLength <= DERIVATIVE_READ_MAX_BYTES) {
          return {
            buffer: jpg,
            width: Math.max(1, finalSize.width),
            height: Math.max(1, finalSize.height),
            mimeType: 'image/jpeg',
          };
        }
      } else if (input.format === 'png') {
        const png = resized.toPNG();
        if (png.byteLength <= DERIVATIVE_READ_MAX_BYTES) {
          return {
            buffer: png,
            width: Math.max(1, finalSize.width),
            height: Math.max(1, finalSize.height),
            mimeType: 'image/png',
          };
        }
      }
    }

    throw new DomainCHostHandlerError(
      'UNSUPPORTED_MEDIA_TYPE',
      createPublicError('UNSUPPORTED_MEDIA_TYPE', 'MEDIA_PROCESSING_FAILED'),
      error instanceof Error ? error.message : 'Could not decode raster derivative.',
    );
  }
}

export function createDomainCHostHandlers(deps: DomainCHostHandlersDependencies) {
  const pausedSemanticLibraries = new Set<string>();
  const clipboardAdapter: DomainCClipboardAdapter = deps.clipboard ?? electronClipboard;
  const nativeImageAdapter: DomainCNativeImageAdapter = deps.nativeImage ?? electronNativeImage;

  function requireWorker(): DomainCWorkerRequester {
    const client = deps.getWorkerClient();
    if (client === undefined) {
      throw new DomainCHostHandlerError(
        'WORKER_UNAVAILABLE',
        createPublicError('WORKER_UNAVAILABLE'),
      );
    }
    return client;
  }

  function requireWindow(): DomainCWindowTarget {
    const win = deps.getWindowTarget();
    if (win === null || win.isDestroyed()) {
      throw new DomainCHostHandlerError(
        'DESKTOP_WINDOW_UNAVAILABLE',
        createPublicError('INTERNAL_ERROR'),
        'The Serpent desktop window is not available.',
      );
    }
    return win;
  }

  function resolveActiveEmbeddingModelId(libraryId: string): string | null {
    if (deps.resolveActiveEmbeddingModelId !== undefined) {
      return deps.resolveActiveEmbeddingModelId(libraryId);
    }
    const runtime = deps.getEmbeddingRuntime?.();
    if (runtime === undefined) return null;
    const bindings = runtime.readBindings?.() ?? {};
    const binding = bindings[libraryId];
    let defaultModelId: string;
    try {
      defaultModelId = parseEmbeddingModelCatalog(runtime.readCatalog()).defaultModelId ?? '';
    } catch {
      defaultModelId = '';
    }
    const resolved = resolveEffectiveEmbeddingSelection({
      globalEnabled: true,
      defaultModelId,
      libraryBinding: binding,
    });
    return resolved !== null && isEmbeddingSelectionId(resolved) ? resolved : null;
  }

  async function requireSingleAsset(
    worker: DomainCWorkerRequester,
    libraryId: string,
    assetId: string,
    signal?: AbortSignal,
  ): Promise<AssetSummary> {
    const listed = await worker.request(
      {
        type: 'asset.list',
        libraryId,
        recursive: true,
        assetIds: [assetId],
      },
      { readonly: true, ...(signal === undefined ? {} : { signal }) },
    );
    if (!listed.ok || listed.type !== 'asset.list') {
      throw new DomainCHostHandlerError(
        'ASSET_NOT_FOUND',
        !listed.ok ? listed.error : createPublicError('ASSET_NOT_FOUND'),
      );
    }
    const found = listed.assets.find(
      (candidate) => candidate.assetId === assetId && candidate.deletedAt === null,
    );
    if (found === undefined) {
      throw new DomainCHostHandlerError(
        'ASSET_NOT_FOUND',
        createPublicError('ASSET_NOT_FOUND'),
      );
    }
    return found;
  }

  function getDesktopState(): DesktopUserState {
    return deps.desktopUserStateStore.get();
  }

  function getDesktopSelection(
    input: DomainCCommandInput<'desktop.selection.get'>,
  ): DesktopUserSelection {
    return deps.desktopUserStateStore.getSelection({
      ...(input.offset === undefined ? {} : { offset: input.offset }),
      ...(input.limit === undefined ? {} : { limit: input.limit }),
    });
  }

  async function semanticSearch(params: {
    libraryId: string;
    input: DomainCCommandInput<'asset.semantic-search'>;
    signal?: AbortSignal;
  }): Promise<DomainCCommandResult<'asset.semantic-search'>> {
    const worker = requireWorker();
    const runtime = deps.getEmbeddingRuntime?.();
    const modelId = resolveActiveEmbeddingModelId(params.libraryId);
    if (runtime === undefined || modelId === null) {
      throw new DomainCHostHandlerError(
        'EMBEDDING_NOT_CONFIGURED',
        createPublicError('AI_SETTINGS_INCOMPLETE', 'AI_NOT_CONFIGURED'),
        'No semantic embedding model or service is configured for this library.',
      );
    }

    const mode = params.input.mode ?? 'hybrid';
    const topK = params.input.topK ?? 50;
    const semanticResponse = await tryHandleEmbeddingModelRequest(
      {
        type: 'embedding.search.request',
        libraryId: params.libraryId,
        modelId,
        query: params.input.query,
        ...(params.input.filters ? { filters: params.input.filters } : {}),
        ...(params.input.scope !== undefined ? { scope: params.input.scope } : {}),
      },
      runtime,
    );

    if (semanticResponse === undefined || !semanticResponse.ok) {
      throw new DomainCHostHandlerError(
        'SEMANTIC_SEARCH_FAILED',
        semanticResponse && !semanticResponse.ok
          ? semanticResponse.error
          : createPublicError('AI_SEARCH_FAILED'),
      );
    }
    if (
      semanticResponse.type !== 'embedding.search' ||
      semanticResponse.phase === 'unavailable' ||
      (semanticResponse.done === 0 &&
        semanticResponse.assetIds.length === 0 &&
        semanticResponse.phase !== 'ready')
    ) {
      throw new DomainCHostHandlerError(
        'SEMANTIC_INDEX_NOT_READY',
        createPublicError('AI_SEARCH_FAILED', 'AI_NOT_CONFIGURED'),
        'Semantic index is not ready for this library.',
      );
    }

    pausedSemanticLibraries.delete(params.libraryId);
    const semanticScoreById = new Map<string, number>();
    semanticResponse.assetIds.forEach((assetId, idx) => {
      const rawScore = semanticResponse.scores?.[idx];
      const score = typeof rawScore === 'number' && Number.isFinite(rawScore)
        ? rawScore
        : Math.max(0, 1 - idx * 0.001);
      if (!semanticScoreById.has(assetId)) {
        semanticScoreById.set(assetId, score);
      }
    });

    const orderedCandidates: Array<{ assetId: string; score: number }> = [];
    const seenIds = new Set<string>();

    if (mode === 'hybrid') {
      const keywordQuery = parseKeywordSearchQuery(params.input.query);
      if (keywordQuery !== null) {
        const keywordRes = await worker.request(
          {
            type: 'asset.search',
            libraryId: params.libraryId,
            query: keywordQuery,
            ...(params.input.filters ? { filters: params.input.filters } : {}),
            ...(params.input.scope ? { scope: params.input.scope } : {}),
            limit: topK,
            offset: 0,
          },
          {
            readonly: true,
            ...(params.signal === undefined ? {} : { signal: params.signal }),
          },
        );
        if (keywordRes.ok && keywordRes.type === 'asset.search.result') {
          for (const item of keywordRes.items) {
            if (seenIds.has(item.assetId)) continue;
            const combinedScore = Math.max(1, semanticScoreById.get(item.assetId) ?? 1);
            if (params.input.minScore !== undefined && combinedScore < params.input.minScore) {
              continue;
            }
            seenIds.add(item.assetId);
            orderedCandidates.push({ assetId: item.assetId, score: combinedScore });
          }
        }
      }
    }

    for (const [assetId, score] of semanticScoreById) {
      if (seenIds.has(assetId)) continue;
      if (params.input.minScore !== undefined && score < params.input.minScore) continue;
      seenIds.add(assetId);
      orderedCandidates.push({ assetId, score });
    }

    const cappedCandidates = orderedCandidates.slice(0, topK);
    const allowTrashed = params.input.scope?.kind === 'trash';
    const assetsById = await fetchAssetsByIdsInOrder(
      worker,
      params.libraryId,
      cappedCandidates.map((entry) => entry.assetId),
      allowTrashed,
      params.signal,
    );

    const rankedItems: Array<{
      asset: ReturnType<typeof automationAssetSummary>;
      score: number;
      rank: number;
    }> = [];
    for (const candidate of cappedCandidates) {
      const asset = assetsById.get(candidate.assetId);
      if (asset === undefined) continue;
      rankedItems.push({
        asset: automationAssetSummary(asset),
        score: candidate.score,
        rank: rankedItems.length + 1,
      });
    }

    return {
      ...pageFromCompleteList(rankedItems, params.input),
      modelId,
      mode,
      indexPhase: semanticResponse.phase,
    };
  }

  async function findSimilar(params: {
    libraryId: string;
    input: DomainCCommandInput<'asset.find-similar'>;
    signal?: AbortSignal;
  }): Promise<DomainCCommandResult<'asset.find-similar'>> {
    const worker = requireWorker();
    const runtime = deps.getEmbeddingRuntime?.();
    const modelId = resolveActiveEmbeddingModelId(params.libraryId);
    if (runtime === undefined || modelId === null) {
      throw new DomainCHostHandlerError(
        'EMBEDDING_NOT_CONFIGURED',
        createPublicError('AI_SETTINGS_INCOMPLETE', 'AI_NOT_CONFIGURED'),
        'No semantic embedding model or service is configured for this library.',
      );
    }

    await requireSingleAsset(worker, params.libraryId, params.input.assetId, params.signal);

    const topK = params.input.topK ?? 30;
    const similarResponse = await tryHandleEmbeddingModelRequest(
      {
        type: 'embedding.similar.request',
        libraryId: params.libraryId,
        modelId,
        assetId: params.input.assetId,
        ...(params.input.filters ? { filters: params.input.filters } : {}),
        ...(params.input.scope !== undefined ? { scope: params.input.scope } : {}),
      },
      runtime,
    );

    if (similarResponse === undefined || !similarResponse.ok) {
      throw new DomainCHostHandlerError(
        'SEMANTIC_SEARCH_FAILED',
        similarResponse && !similarResponse.ok
          ? similarResponse.error
          : createPublicError('AI_SEARCH_FAILED'),
      );
    }
    if (
      similarResponse.type !== 'embedding.similar' ||
      similarResponse.phase === 'unavailable' ||
      similarResponse.status === 'unavailable'
    ) {
      throw new DomainCHostHandlerError(
        'SEMANTIC_INDEX_NOT_READY',
        createPublicError('AI_SEARCH_FAILED', 'AI_NOT_CONFIGURED'),
        'Semantic index is not ready for similarity search.',
      );
    }
    if (similarResponse.status === 'unsupported') {
      throw new DomainCHostHandlerError(
        'UNSUPPORTED_MEDIA_TYPE',
        createPublicError('UNSUPPORTED_MEDIA_TYPE'),
        'The source asset media type does not support semantic similarity.',
      );
    }

    pausedSemanticLibraries.delete(params.libraryId);
    const scores = 'scores' in similarResponse && Array.isArray(similarResponse.scores)
      ? (similarResponse.scores as unknown[])
      : [];
    const candidates: Array<{ assetId: string; score: number }> = [];
    const seenIds = new Set<string>([params.input.assetId]);

    similarResponse.assetIds.forEach((candidateId, idx) => {
      if (seenIds.has(candidateId)) return;
      const rawScore = scores[idx];
      const score = typeof rawScore === 'number' && Number.isFinite(rawScore)
        ? rawScore
        : Math.max(0, 1 - idx * 0.001);
      if (params.input.minScore !== undefined && score < params.input.minScore) return;
      seenIds.add(candidateId);
      candidates.push({ assetId: candidateId, score });
    });

    const capped = candidates.slice(0, topK);
    const allowTrashed = params.input.scope?.kind === 'trash';
    const assetsById = await fetchAssetsByIdsInOrder(
      worker,
      params.libraryId,
      capped.map((entry) => entry.assetId),
      allowTrashed,
      params.signal,
    );

    const rankedItems: Array<{
      asset: ReturnType<typeof automationAssetSummary>;
      score: number;
      rank: number;
    }> = [];
    for (const candidate of capped) {
      const asset = assetsById.get(candidate.assetId);
      if (asset === undefined) continue;
      rankedItems.push({
        asset: automationAssetSummary(asset),
        score: candidate.score,
        rank: rankedItems.length + 1,
      });
    }

    return {
      ...pageFromCompleteList(rankedItems, params.input),
      sourceAssetId: params.input.assetId,
      modelId,
      status: similarResponse.status,
    };
  }

  async function resolveThumbnailPath(
    worker: DomainCWorkerRequester,
    libraryId: string,
    thumbnail: { artifactId: string; width: number | null; height: number | null },
    signal?: AbortSignal,
  ): Promise<{ filePath: string; width: number | null; height: number | null }> {
    // The thumbnail row stores a library-relative name. Resolve by ID in the
    // worker so revision, usage and library path checks also apply to MCP.
    const resolved = await worker.request(
      {
        type: 'media.get-artifact-path',
        libraryId,
        artifactId: thumbnail.artifactId,
        usage: 'preview',
      },
      ...(signal === undefined ? [] : [{ signal }]),
    );
    if (!resolved.ok || resolved.type !== 'media.artifact-path') {
      throw new DomainCHostHandlerError(
        'DERIVATIVE_NOT_READY',
        !resolved.ok ? resolved.error : createPublicError('ASSET_STATE_CONFLICT', 'THUMBNAIL_REQUIRED'),
      );
    }
    return { filePath: resolved.absolutePath, width: thumbnail.width, height: thumbnail.height };
  }

  async function resolveThumbnailOrPosterFilePath(
    worker: DomainCWorkerRequester,
    libraryId: string,
    asset: AssetSummary,
    generateIfMissing: boolean,
    signal?: AbortSignal,
  ): Promise<{ filePath: string; width: number | null; height: number | null }> {
    const thumb = await worker.request(
      { type: 'media.get-thumbnail-artifact', libraryId, assetId: asset.assetId },
      { readonly: true, ...(signal === undefined ? {} : { signal }) },
    );
    if (thumb.ok && thumb.type === 'media.thumbnail-artifact') {
      return resolveThumbnailPath(worker, libraryId, thumb, signal);
    }

    if (generateIfMissing) {
      await worker.request(
        { type: 'media.generate-thumbnail', libraryId, assetId: asset.assetId },
        ...(signal === undefined ? [] : [{ signal }]),
      );
      const retried = await worker.request(
        { type: 'media.get-thumbnail-artifact', libraryId, assetId: asset.assetId },
        { readonly: true, ...(signal === undefined ? {} : { signal }) },
      );
      if (retried.ok && retried.type === 'media.thumbnail-artifact') {
        return resolveThumbnailPath(worker, libraryId, retried, signal);
      }
      if (asset.mediaType === 'image') {
        const assetPathRes = await worker.request(
          { type: 'media.get-asset-path', libraryId, assetId: asset.assetId },
          ...(signal === undefined ? [] : [{ signal }]),
        );
        if (assetPathRes.ok && assetPathRes.type === 'media.asset-path') {
          return {
            filePath: assetPathRes.absolutePath,
            width: asset.width,
            height: asset.height,
          };
        }
      }
    }

    throw new DomainCHostHandlerError(
      'DERIVATIVE_NOT_READY',
      createPublicError('ASSET_STATE_CONFLICT', 'THUMBNAIL_REQUIRED'),
      'Requested derivative artifact is not ready.',
    );
  }

  async function resolvePreviewRasterFilePath(
    worker: DomainCWorkerRequester,
    libraryId: string,
    asset: AssetSummary,
    options: {
      exrPlane?: string;
      colorSpace?: string;
      generateIfMissing: boolean;
      signal?: AbortSignal;
    },
  ): Promise<{ filePath: string; width: number | null; height: number | null }> {
    const exrPlaneNumber =
      options.exrPlane !== undefined && /^\d+$/u.test(options.exrPlane.trim())
        ? Number.parseInt(options.exrPlane.trim(), 10)
        : undefined;
    const previewRes = await worker.request(
      {
        type: 'media.get-preview-artifact',
        libraryId,
        assetId: asset.assetId,
        intent: 'viewer',
        ...(exrPlaneNumber === undefined || exrPlaneNumber > 255
          ? {}
          : { exrPlane: exrPlaneNumber }),
        ...(options.colorSpace === undefined ? {} : { colorSpace: options.colorSpace }),
      },
      ...(options.signal === undefined ? [] : [{ signal: options.signal }]),
    );

    if (previewRes.ok && previewRes.type === 'media.preview-artifact') {
      const targetArtifactId =
        previewRes.kind === 'thumbnail'
          ? previewRes.artifactId
          : previewRes.posterArtifactId;
      if (targetArtifactId !== undefined && previewRes.status === 'ready') {
        const pathRes = await worker.request(
          {
            type: 'media.get-artifact-path',
            libraryId,
            artifactId: targetArtifactId,
            usage: 'preview',
          },
          ...(options.signal === undefined ? [] : [{ signal: options.signal }]),
        );
        if (pathRes.ok && pathRes.type === 'media.artifact-path') {
          return {
            filePath: pathRes.absolutePath,
            width: asset.width,
            height: asset.height,
          };
        }
      }
      if (asset.mediaType === 'image') {
        const sourceRes = await worker.request(
          { type: 'media.get-asset-path', libraryId, assetId: asset.assetId },
          ...(options.signal === undefined ? [] : [{ signal: options.signal }]),
        );
        if (sourceRes.ok && sourceRes.type === 'media.asset-path') {
          return {
            filePath: sourceRes.absolutePath,
            width: asset.width,
            height: asset.height,
          };
        }
      }
    }

    return resolveThumbnailOrPosterFilePath(
      worker,
      libraryId,
      asset,
      options.generateIfMissing,
      options.signal,
    );
  }

  async function readAssetDerivative(params: {
    libraryId: string;
    input: DomainCCommandInput<'asset.derivative.read'>;
    signal?: AbortSignal;
  }): Promise<DomainCCommandResult<'asset.derivative.read'>> {
    const worker = requireWorker();
    const asset = await requireSingleAsset(
      worker,
      params.libraryId,
      params.input.assetId,
      params.signal,
    );
    const kind = params.input.kind ?? 'thumbnail';
    const maxEdgePx = Math.min(
      DERIVATIVE_READ_MAX_EDGE_PX,
      Math.max(64, params.input.maxEdgePx ?? 1024),
    );
    const format = params.input.format ?? 'webp';
    const quality = params.input.quality ?? 82;
    const generateIfMissing = params.input.generateIfMissing ?? true;

    if ((kind === 'video_poster' || kind === 'contact_sheet') && asset.mediaType !== 'video') {
      throw new DomainCHostHandlerError(
        'UNSUPPORTED_MEDIA_TYPE',
        createPublicError('UNSUPPORTED_MEDIA_TYPE'),
        `${kind} derivatives are only available for video assets.`,
      );
    }

    if (kind === 'contact_sheet') {
      if (!generateIfMissing) {
        throw new DomainCHostHandlerError(
          'DERIVATIVE_NOT_READY',
          createPublicError('ASSET_STATE_CONFLICT', 'THUMBNAIL_REQUIRED'),
          'Video contact sheet generation was disabled by generateIfMissing=false.',
        );
      }
      const binaries = (deps.resolveMediaBinaries ?? resolveHostMediaBinaries)();
      if (binaries === undefined) {
        throw new DomainCHostHandlerError(
          'MEDIA_BINARIES_NOT_FOUND',
          createPublicError('UNSUPPORTED_MEDIA_TYPE', 'FFMPEG_REQUIRED'),
          'FFmpeg/ffprobe binaries are unavailable for video contact sheet rendering.',
        );
      }
      const videoSourceRes = await worker.request(
        {
          type: 'media.get-asset-path',
          libraryId: params.libraryId,
          assetId: asset.assetId,
        },
        ...(params.signal === undefined ? [] : [{ signal: params.signal }]),
      );
      if (!videoSourceRes.ok || videoSourceRes.type !== 'media.asset-path') {
        throw new DomainCHostHandlerError(
          'ASSET_NOT_FOUND',
          !videoSourceRes.ok ? videoSourceRes.error : createPublicError('ASSET_NOT_FOUND'),
        );
      }
      const tempSheet = await generateTemporaryVideoContactSheet({
        ffmpegPath: binaries.ffmpegPath,
        ffprobePath: binaries.ffprobePath,
        videoPath: videoSourceRes.absolutePath,
        maxEdgePx,
        durationMsHint: asset.durationMs ?? null,
        widthHint: asset.width,
        heightHint: asset.height,
        ...(params.signal === undefined ? {} : { signal: params.signal }),
      });
      try {
        const encoded = await encodeRasterDerivativeBuffer({
          sourceFilePath: tempSheet.tempFilePath,
          maxEdgePx,
          format,
          quality,
          nativeImageAdapter,
        });
        return {
          assetId: asset.assetId,
          kind,
          mimeType: encoded.mimeType,
          width: encoded.width,
          height: encoded.height,
          byteLength: encoded.buffer.byteLength,
          dataBase64: encoded.buffer.toString('base64'),
        };
      } finally {
        await tempSheet.cleanup();
      }
    }

    const resolvedSource =
      kind === 'preview'
        ? await resolvePreviewRasterFilePath(worker, params.libraryId, asset, {
          ...(params.input.exrPlane === undefined ? {} : { exrPlane: params.input.exrPlane }),
          ...(params.input.colorSpace === undefined ? {} : { colorSpace: params.input.colorSpace }),
          generateIfMissing,
          ...(params.signal === undefined ? {} : { signal: params.signal }),
        })
        : await resolveThumbnailOrPosterFilePath(
          worker,
          params.libraryId,
          asset,
          generateIfMissing,
          params.signal,
        );

    const encoded = await encodeRasterDerivativeBuffer({
      sourceFilePath: resolvedSource.filePath,
      sourceKnownWidth: resolvedSource.width,
      sourceKnownHeight: resolvedSource.height,
      maxEdgePx,
      format,
      quality,
      nativeImageAdapter,
    });

    return {
      assetId: asset.assetId,
      kind,
      mimeType: encoded.mimeType,
      width: encoded.width,
      height: encoded.height,
      byteLength: encoded.buffer.byteLength,
      dataBase64: encoded.buffer.toString('base64'),
    };
  }

  async function writeAssetImageToClipboard(params: {
    libraryId: string;
    input: DomainCCommandInput<'clipboard.write-asset-image'>;
    signal?: AbortSignal;
  }): Promise<DomainCCommandResult<'clipboard.write-asset-image'>> {
    const worker = requireWorker();
    const asset = await requireSingleAsset(
      worker,
      params.libraryId,
      params.input.assetId,
      params.signal,
    );

    const requestedSource = params.input.source ?? 'original';
    const candidateOrder: Array<'original' | 'preview' | 'thumbnail'> =
      requestedSource === 'original'
        ? asset.mediaType === 'image'
          ? ['original', 'preview', 'thumbnail']
          : ['preview', 'thumbnail']
        : requestedSource === 'preview'
          ? ['preview', 'thumbnail', ...(asset.mediaType === 'image' ? (['original'] as const) : [])]
          : ['thumbnail', 'preview'];

    let resolvedPath: string | undefined;
    let sourceUsed: 'original' | 'preview' | 'thumbnail' = candidateOrder[0] ?? 'thumbnail';

    for (const candidate of candidateOrder) {
      try {
        if (candidate === 'original') {
          const pathRes = await worker.request(
            { type: 'media.get-asset-path', libraryId: params.libraryId, assetId: asset.assetId },
            ...(params.signal === undefined ? [] : [{ signal: params.signal }]),
          );
          if (pathRes.ok && pathRes.type === 'media.asset-path') {
            resolvedPath = pathRes.absolutePath;
            sourceUsed = 'original';
            break;
          }
        } else if (candidate === 'preview') {
          const previewSource = await resolvePreviewRasterFilePath(
            worker,
            params.libraryId,
            asset,
            {
              generateIfMissing: true,
              ...(params.signal === undefined ? {} : { signal: params.signal }),
            },
          );
          resolvedPath = previewSource.filePath;
          sourceUsed = 'preview';
          break;
        } else {
          const thumbSource = await resolveThumbnailOrPosterFilePath(
            worker,
            params.libraryId,
            asset,
            true,
            params.signal,
          );
          resolvedPath = thumbSource.filePath;
          sourceUsed = 'thumbnail';
          break;
        }
      } catch {
        // Try next fallback raster source.
      }
    }

    if (resolvedPath === undefined) {
      throw new DomainCHostHandlerError(
        'UNSUPPORTED_MEDIA_TYPE',
        createPublicError('UNSUPPORTED_MEDIA_TYPE'),
        'No raster representation is available for copying to the clipboard.',
      );
    }

    let pngBuffer: Buffer;
    let width: number;
    let height: number;
    try {
      const sharpFactory = loadSharp();
      let pipeline = sharpFactory(resolvedPath, { failOn: 'none' }).rotate();
      if (params.input.maxEdgePx !== undefined) {
        pipeline = pipeline.resize({
          width: params.input.maxEdgePx,
          height: params.input.maxEdgePx,
          fit: 'inside',
          withoutEnlargement: true,
        });
      }
      const encoded = await pipeline.png().toBuffer({ resolveWithObject: true });
      pngBuffer = encoded.data;
      width = Math.max(1, encoded.info.width);
      height = Math.max(1, encoded.info.height);
    } catch {
      const fallbackImg = nativeImageAdapter.createFromPath(resolvedPath);
      if (fallbackImg.isEmpty()) {
        throw new DomainCHostHandlerError(
          'CLIPBOARD_WRITE_FAILED',
          createPublicError('CLIPBOARD_WRITE_FAILED'),
          'Failed to decode asset image pixels for clipboard.',
        );
      }
      const rawSize = fallbackImg.getSize();
      const maxEdge = params.input.maxEdgePx;
      const resized =
        maxEdge !== undefined && Math.max(rawSize.width, rawSize.height) > maxEdge
          ? fallbackImg.resize(
            rawSize.width >= rawSize.height ? { width: maxEdge } : { height: maxEdge },
          )
          : fallbackImg;
      const finalSize = resized.getSize();
      pngBuffer = resized.toPNG();
      width = Math.max(1, finalSize.width);
      height = Math.max(1, finalSize.height);
    }

    try {
      const nativeImg = nativeImageAdapter.createFromBuffer(pngBuffer);
      if (nativeImg.isEmpty()) {
        throw new Error('nativeImage buffer decoded as empty.');
      }
      clipboardAdapter.writeImage(nativeImg);
    } catch (error) {
      throw new DomainCHostHandlerError(
        'CLIPBOARD_WRITE_FAILED',
        createPublicError('CLIPBOARD_WRITE_FAILED'),
        error instanceof Error ? error.message : 'Could not write image to OS clipboard.',
      );
    }

    return {
      copied: true,
      assetId: asset.assetId,
      sourceUsed,
      width,
      height,
    };
  }

  function navigateDesktop(params: {
    libraryId: string;
    source: AutomationSource;
    input: DomainCCommandInput<'desktop.navigate'>;
  }): DomainCCommandResult<'desktop.navigate'> {
    const win = requireWindow();
    const openedInNewTab =
      params.input.openInNewTab ??
      (params.source === 'mcp' && params.input.tabId === undefined);

    const payload = desktopWorkspaceControlPayloadSchema.parse({
      kind: 'navigate',
      libraryId: params.libraryId,
      openInNewTab: openedInNewTab,
      ...(params.input.tabId === undefined ? {} : { tabId: params.input.tabId }),
      ...(params.input.title === undefined ? {} : { title: params.input.title }),
      ...(params.input.scope === undefined ? {} : { scope: params.input.scope }),
      ...(params.input.searchText === undefined ? {} : { searchText: params.input.searchText }),
      ...(params.input.filters === undefined ? {} : { filters: params.input.filters }),
      ...(params.input.sort === undefined ? {} : { sort: params.input.sort }),
    });
    win.send(SHELL_WORKSPACE_CONTROL_CHANNEL, payload);

    return {
      navigated: true,
      openedInNewTab,
      ...(params.input.tabId === undefined ? {} : { tabId: params.input.tabId }),
    };
  }

  function setDesktopSelection(params: {
    libraryId: string;
    input: DomainCCommandInput<'desktop.selection.set'>;
  }): DomainCCommandResult<'desktop.selection.set'> {
    const win = requireWindow();
    const uniqueAssetIds = [...new Set(params.input.assetIds)].slice(0, 10_000);
    const uniqueFolderIds =
      params.input.folderIds === undefined
        ? undefined
        : [...new Set(params.input.folderIds)].slice(0, 1_000);

    const payload = desktopWorkspaceControlPayloadSchema.parse({
      kind: 'selection.set',
      libraryId: params.libraryId,
      assetIds: uniqueAssetIds,
      ...(uniqueFolderIds === undefined ? {} : { folderIds: uniqueFolderIds }),
      scrollIntoView: params.input.scrollIntoView ?? false,
    });
    win.send(SHELL_WORKSPACE_CONTROL_CHANNEL, payload);

    return {
      updated: true,
      selectedAssetCount: uniqueAssetIds.length,
      selectedFolderCount: uniqueFolderIds?.length ?? 0,
    };
  }

  async function openDesktopViewer(params: {
    libraryId: string;
    input: DomainCCommandInput<'desktop.open-viewer'>;
    signal?: AbortSignal;
  }): Promise<DomainCCommandResult<'desktop.open-viewer'>> {
    const win = requireWindow();
    const worker = requireWorker();
    const asset = await requireSingleAsset(
      worker,
      params.libraryId,
      params.input.assetId,
      params.signal,
    );
    win.send(SHELL_REVEAL_ASSET_CHANNEL, {
      libraryId: params.libraryId,
      asset,
      openViewer: true,
    });
    return {
      opened: true,
      assetId: asset.assetId,
    };
  }

  function openPluginView(params: {
    pluginId?: string;
    pluginInstanceId?: string;
    input: DomainCCommandInput<'ui.open-view'>;
  }): DomainCCommandResult<'ui.open-view'> {
    const win = requireWindow();
    const provider = deps.getPluginContributionProvider?.();
    const targets =
      params.input.location !== undefined
        ? VIEW_TARGETS_BY_LOCATION[params.input.location]
        : DEFAULT_OPEN_VIEW_TARGETS;

    let matched: DomainCPluginContributionItem | undefined;
    for (const target of targets) {
      const candidates = provider?.listContributions({ target }) ?? [];
      matched = candidates.find((candidate) => {
        if (
          params.pluginInstanceId !== undefined &&
          candidate.pluginInstanceId !== params.pluginInstanceId
        ) {
          return false;
        }
        if (params.pluginId !== undefined && candidate.pluginId !== params.pluginId) {
          return false;
        }
        return (
          candidate.id === params.input.viewId ||
          candidate.localId === params.input.viewId ||
          candidate.id.endsWith(`.${params.input.viewId}`)
        );
      });
      if (matched !== undefined) break;
    }

    if (matched === undefined) {
      throw new DomainCHostHandlerError(
        'PLUGIN_VIEW_NOT_FOUND',
        createPublicError('INVALID_SELECTION'),
        `Plugin view not found: ${params.input.viewId}`,
      );
    }

    const resolvedLocation = canonicalLocationForTarget(matched.target, params.input.location);
    win.send(SHELL_OPEN_PLUGIN_VIEW_CHANNEL, {
      contributionId: matched.id,
      target: matched.target,
      location: resolvedLocation,
    });

    return {
      opened: true,
      location: resolvedLocation,
    };
  }

  async function getSemanticIndexStatus(params: {
    libraryId: string;
    input: DomainCCommandInput<'semantic.index.status'>;
  }): Promise<DomainCCommandResult<'semantic.index.status'>> {
    const runtime = deps.getEmbeddingRuntime?.();
    const modelId = resolveActiveEmbeddingModelId(params.libraryId);
    if (runtime === undefined || modelId === null) {
      return {
        configured: false,
        modelId: null,
        phase: 'unavailable',
        done: 0,
        total: 0,
        failedCount: 0,
        paused: pausedSemanticLibraries.has(params.libraryId),
      };
    }

    const run = params.input.run ?? false;
    if (run) {
      pausedSemanticLibraries.delete(params.libraryId);
    }

    const res = await tryHandleEmbeddingModelRequest(
      {
        type: 'embedding.index.status.request',
        libraryId: params.libraryId,
        modelId,
        run,
        restart: false,
      },
      runtime,
    );

    if (res === undefined || !res.ok || res.type !== 'embedding.index.status') {
      return {
        configured: true,
        modelId,
        phase: 'unavailable',
        done: 0,
        total: 0,
        failedCount: 0,
        paused: pausedSemanticLibraries.has(params.libraryId),
      };
    }

    return {
      configured: true,
      modelId,
      phase: res.phase,
      done: res.done,
      total: res.total,
      failedCount: res.failedCount,
      paused: pausedSemanticLibraries.has(params.libraryId),
      ...('hold' in res && typeof res.hold === 'string' ? { hold: res.hold } : {}),
    };
  }

  async function pauseSemanticIndex(params: {
    libraryId: string;
  }): Promise<DomainCCommandResult<'semantic.index.pause'>> {
    const runtime = deps.getEmbeddingRuntime?.();
    const modelId = resolveActiveEmbeddingModelId(params.libraryId);
    pausedSemanticLibraries.add(params.libraryId);
    if (runtime !== undefined) {
      runtime.stopGemmaIndex?.();
      await runtime.stopHttpIndex?.();
      await runtime.embeddingIndex?.close();
      await runtime.embeddingHttpIndex?.close();
    }
    return {
      paused: true,
      modelId,
    };
  }

  async function rebuildSemanticIndex(params: {
    libraryId: string;
    signal?: AbortSignal;
  }): Promise<DomainCCommandResult<'semantic.index.rebuild'>> {
    const worker = requireWorker();
    const runtime = deps.getEmbeddingRuntime?.();
    const modelId = resolveActiveEmbeddingModelId(params.libraryId);
    if (runtime === undefined || modelId === null) {
      throw new DomainCHostHandlerError(
        'EMBEDDING_NOT_CONFIGURED',
        createPublicError('AI_SETTINGS_INCOMPLETE', 'AI_NOT_CONFIGURED'),
        'No semantic embedding model or service is configured for this library.',
      );
    }

    pausedSemanticLibraries.delete(params.libraryId);
    runtime.stopGemmaIndex?.();
    await runtime.stopHttpIndex?.();
    await runtime.embeddingIndex?.close();
    await runtime.embeddingHttpIndex?.close();

    const rebuilt = await worker.request(
      {
        type: 'semantic.index.rebuild',
        libraryId: params.libraryId,
        sessionGeneration: randomUUID(),
        confirmed: true,
      },
      ...(params.signal === undefined ? [] : [{ signal: params.signal }]),
    );
    if (!rebuilt.ok || rebuilt.type !== 'semantic.index.rebuilt') {
      throw new DomainCHostHandlerError(
        'SEMANTIC_SEARCH_FAILED',
        !rebuilt.ok ? rebuilt.error : createPublicError('INTERNAL_ERROR'),
        'Worker rejected semantic index rebuild.',
      );
    }

    const status = await tryHandleEmbeddingModelRequest(
      {
        type: 'embedding.index.status.request',
        libraryId: params.libraryId,
        modelId,
        run: true,
        restart: true,
      },
      runtime,
    );

    if (status !== undefined && status.ok && status.type === 'embedding.index.status') {
      return {
        rebuilding: true,
        modelId,
        phase: status.phase,
        done: status.done,
        total: status.total,
        failedCount: status.failedCount,
      };
    }

    return {
      rebuilding: true,
      modelId,
      phase: 'starting',
      done: 0,
      total: 0,
      failedCount: 0,
    };
  }

  async function executeDomainCHostCommand<Id extends DomainCMainHandledCommandId>(params: {
    commandId: Id;
    libraryId: string | null;
    source: AutomationSource;
    input: DomainCCommandInput<Id>;
    pluginId?: string;
    pluginInstanceId?: string;
    signal?: AbortSignal;
  }): Promise<DomainCCommandResult<Id>> {
    const requireLibraryId = (): string => {
      if (params.libraryId === null || params.libraryId.trim().length === 0) {
        throw new DomainCHostHandlerError(
          'ASSET_NOT_FOUND',
          createPublicError('LIBRARY_NOT_OPEN'),
          'A target libraryId is required for this command.',
        );
      }
      return params.libraryId;
    };

    switch (params.commandId) {
      case 'desktop.state.get':
        return getDesktopState() as DomainCCommandResult<Id>;
      case 'desktop.selection.get':
        return getDesktopSelection(
          params.input as DomainCCommandInput<'desktop.selection.get'>,
        ) as DomainCCommandResult<Id>;
      case 'desktop.navigate':
        return navigateDesktop({
          libraryId: requireLibraryId(),
          source: params.source,
          input: params.input as DomainCCommandInput<'desktop.navigate'>,
        }) as DomainCCommandResult<Id>;
      case 'desktop.selection.set':
        return setDesktopSelection({
          libraryId: requireLibraryId(),
          input: params.input as DomainCCommandInput<'desktop.selection.set'>,
        }) as DomainCCommandResult<Id>;
      case 'desktop.open-viewer':
        return (await openDesktopViewer({
          libraryId: requireLibraryId(),
          input: params.input as DomainCCommandInput<'desktop.open-viewer'>,
          ...(params.signal === undefined ? {} : { signal: params.signal }),
        })) as DomainCCommandResult<Id>;
      case 'ui.open-view':
        return openPluginView({
          ...(params.pluginId === undefined ? {} : { pluginId: params.pluginId }),
          ...(params.pluginInstanceId === undefined
            ? {}
            : { pluginInstanceId: params.pluginInstanceId }),
          input: params.input as DomainCCommandInput<'ui.open-view'>,
        }) as DomainCCommandResult<Id>;
      case 'clipboard.write-asset-image':
        return (await writeAssetImageToClipboard({
          libraryId: requireLibraryId(),
          input: params.input as DomainCCommandInput<'clipboard.write-asset-image'>,
          ...(params.signal === undefined ? {} : { signal: params.signal }),
        })) as DomainCCommandResult<Id>;
      case 'asset.semantic-search':
        return (await semanticSearch({
          libraryId: requireLibraryId(),
          input: params.input as DomainCCommandInput<'asset.semantic-search'>,
          ...(params.signal === undefined ? {} : { signal: params.signal }),
        })) as DomainCCommandResult<Id>;
      case 'asset.find-similar':
        return (await findSimilar({
          libraryId: requireLibraryId(),
          input: params.input as DomainCCommandInput<'asset.find-similar'>,
          ...(params.signal === undefined ? {} : { signal: params.signal }),
        })) as DomainCCommandResult<Id>;
      case 'asset.derivative.read':
        return (await readAssetDerivative({
          libraryId: requireLibraryId(),
          input: params.input as DomainCCommandInput<'asset.derivative.read'>,
          ...(params.signal === undefined ? {} : { signal: params.signal }),
        })) as DomainCCommandResult<Id>;
      case 'semantic.index.status':
        return (await getSemanticIndexStatus({
          libraryId: requireLibraryId(),
          input: params.input as DomainCCommandInput<'semantic.index.status'>,
        })) as DomainCCommandResult<Id>;
      case 'semantic.index.pause':
        return (await pauseSemanticIndex({
          libraryId: requireLibraryId(),
        })) as DomainCCommandResult<Id>;
      case 'semantic.index.rebuild':
        return (await rebuildSemanticIndex({
          libraryId: requireLibraryId(),
          ...(params.signal === undefined ? {} : { signal: params.signal }),
        })) as DomainCCommandResult<Id>;
    }
  }

  return {
    getDesktopState,
    getDesktopSelection,
    semanticSearch,
    findSimilar,
    readAssetDerivative,
    writeAssetImageToClipboard,
    navigateDesktop,
    setDesktopSelection,
    openDesktopViewer,
    openPluginView,
    getSemanticIndexStatus,
    pauseSemanticIndex,
    rebuildSemanticIndex,
    executeDomainCHostCommand,
  };
}

export type DomainCHostHandlers = ReturnType<typeof createDomainCHostHandlers>;
