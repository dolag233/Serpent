import { randomUUID } from 'node:crypto';
import type { ParentPort } from 'electron';

import {
  parseDocumentThumbnailRenderResponse,
  type DocumentThumbnailRenderRequest,
  type DocumentThumbnailRenderResponse,
} from '../../shared/document-thumbnail-protocol';
import { BUNDLED_HDRI_PRESET_IDS } from '../../shared/hdri-presets';
import {
  MODEL_THUMBNAIL_DEFAULT_EDGE,
  modelThumbnailFormatForFileName,
  parseModelThumbnailRenderResponse,
  type ModelThumbnailRenderRequest,
  type ModelThumbnailRenderResult,
  type ModelThumbnailSourceAuthorization,
} from '../../shared/model-thumbnail-protocol';
import {
  hasAnyModelMaterialOverride,
  MODEL_TEXTURE_SLOTS,
} from '../../shared/model-materials';
import {
  parsePluginMediaProviderResponse,
  type PluginMediaProviderRequest,
  type PluginMediaProviderResult,
} from '../../shared/plugin-media-protocol';
import type {
  LibraryService,
  ModelThumbnailRenderOutcome,
} from '../library-service';

function waitForAbortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(new DOMException('Operation aborted.', 'AbortError'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      cleanup();
      reject(new DOMException('Operation aborted.', 'AbortError'));
    };
    const cleanup = (): void => signal.removeEventListener('abort', onAbort);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (error) => {
        cleanup();
        reject(error);
      },
    );
  });
}

function modelSourceUrl(libraryId: string, assetId: string, revisionId: string): string {
  return `serpent://source/${libraryId}/${assetId}?revision=${encodeURIComponent(revisionId)}`;
}

function authorizeModelSource(
  service: LibraryService,
  input: Pick<ModelThumbnailSourceAuthorization, 'libraryId' | 'assetId' | 'revisionId'>,
): ModelThumbnailSourceAuthorization {
  const source = service.getCurrentMediaSource(
    input.libraryId,
    input.assetId,
    input.revisionId,
  );
  return {
    ...input,
    absolutePath: source.absolutePath,
    mimeType: source.mimeType,
  };
}

/**
 * Gateway / Single-Flight Proxy bridging Worker media/plugin operations
 * across `parentPort` to Main-owned offscreen windows and plugin providers.
 */
export function createWorkerMainRenderAndPluginBridge(deps: {
  parentPort: ParentPort;
  getLibraryService: () => LibraryService;
}) {
  const pendingPluginMediaProviderRequests = new Map<
    string,
    {
      resolve: (result: PluginMediaProviderResult) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();

  const pendingModelThumbnailRenders = new Map<
    string,
    {
      resolve: (result: ModelThumbnailRenderResult) => void;
      cleanup: () => void;
    }
  >();

  const pendingDocumentThumbnailRenders = new Map<
    string,
    {
      resolve: (result: DocumentThumbnailRenderResponse['result']) => void;
      cleanup: () => void;
    }
  >();

  let modelRenderTail: Promise<void> = Promise.resolve();

  function requestPluginMediaProvider(
    input: Omit<PluginMediaProviderRequest, 'type' | 'requestId'>,
  ): Promise<PluginMediaProviderResult> {
    const requestId = randomUUID();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendingPluginMediaProviderRequests.delete(requestId);
        resolve({
          status: 'native-fallback',
          assetId: input.assetId,
          kind: input.kind,
          errorCode: 'PLUGIN_PROVIDER_TIMEOUT',
        });
      }, 35_000);
      timer.unref?.();
      pendingPluginMediaProviderRequests.set(requestId, { resolve, timer });
      deps.parentPort.postMessage({
        type: 'plugin-media-provider.request',
        requestId,
        ...input,
      });
    });
  }

  function requestModelThumbnailRender(
    input: Omit<ModelThumbnailRenderRequest, 'type' | 'requestId'> & {
      sourceAuthorizations: readonly ModelThumbnailSourceAuthorization[];
    },
    signal?: AbortSignal,
  ): Promise<ModelThumbnailRenderResult> {
    const requestId = randomUUID();
    return new Promise((resolve, reject) => {
      const onAbort = (): void => {
        pendingModelThumbnailRenders.delete(requestId);
        deps.parentPort.postMessage({
          type: 'model-thumbnail.render-cancel',
          requestId,
        });
        reject(new DOMException('Model thumbnail render request aborted.', 'AbortError'));
      };
      if (signal?.aborted) {
        onAbort();
        return;
      }
      const cleanup = (): void => signal?.removeEventListener('abort', onAbort);
      signal?.addEventListener('abort', onAbort, { once: true });
      pendingModelThumbnailRenders.set(requestId, { resolve, cleanup });
      deps.parentPort.postMessage({
        type: 'model-thumbnail.render-request',
        requestId,
        ...input,
      });
    });
  }

  function requestDocumentThumbnailRender(
    input: Omit<DocumentThumbnailRenderRequest, 'type' | 'requestId'>,
    signal?: AbortSignal,
  ): Promise<DocumentThumbnailRenderResponse['result']> {
    const requestId = randomUUID();
    return new Promise((resolve, reject) => {
      const onAbort = (): void => {
        pendingDocumentThumbnailRenders.delete(requestId);
        reject(new DOMException('Document thumbnail render request aborted.', 'AbortError'));
      };
      const cleanup = (): void => signal?.removeEventListener('abort', onAbort);
      signal?.addEventListener('abort', onAbort, { once: true });
      pendingDocumentThumbnailRenders.set(requestId, { resolve, cleanup });
      deps.parentPort.postMessage({
        type: 'document-thumbnail.render-request',
        requestId,
        ...input,
      });
    });
  }

  async function renderDocumentThumbnailViaMain(input: {
    libraryId: string;
    assetId: string;
    revisionId: string;
    url: string;
    width: number;
    height?: number;
    signal?: AbortSignal;
  }): Promise<{ png: Uint8Array; width: number; height: number } | null> {
    try {
      const result = await requestDocumentThumbnailRender(
        {
          url: input.url,
          width: input.width,
          ...(input.height === undefined ? {} : { height: input.height }),
        },
        input.signal,
      );
      if (result.status === 'ok') {
        return { png: result.png, width: result.width, height: result.height };
      }
      return null;
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') throw error;
      deps.getLibraryService().reportDiagnostic('document-thumbnail.orchestrate', error, {
        libraryId: input.libraryId,
        assetId: input.assetId,
      });
      return null;
    }
  }

  async function withModelRenderGate<T>(
    signal: AbortSignal | undefined,
    fn: () => Promise<T>,
  ): Promise<T> {
    const previous = modelRenderTail;
    let release!: () => void;
    modelRenderTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    let acquired = false;
    try {
      await waitForAbortable(previous, signal);
      acquired = true;
      if (signal?.aborted) {
        throw new DOMException(
          'Model render cancelled before acquiring the render gate.',
          'AbortError',
        );
      }
      return await fn();
    } finally {
      if (acquired) {
        release();
      } else {
        void previous.then(release, release);
      }
    }
  }

  async function orchestrateRender(input: {
    libraryId: string;
    assetId: string;
    revisionId: string;
    relativeFilePath: string;
    byteSize: number | null;
    signal: AbortSignal;
    views?: ReadonlyArray<readonly [number, number, number]>;
  }): Promise<ModelThumbnailRenderOutcome> {
    const libraryService = deps.getLibraryService();
    const format = modelThumbnailFormatForFileName(input.relativeFilePath);
    if (!format) {
      return { status: 'failed', errorCode: 'MODEL_LOAD_FAILED' };
    }
    const companions = libraryService.resolveModelCompanions({
      libraryId: input.libraryId,
      assetId: input.assetId,
    });
    const modelMaterials = libraryService.getModelMaterials({
      libraryId: input.libraryId,
      assetId: input.assetId,
    });
    const extraAssetTextures: Array<{ assetId: string; revisionId: string }> = [];
    const seenAuthKeys = new Set<string>([
      `${input.assetId}:${input.revisionId}`,
      ...companions.map((c) => `${c.assetId}:${c.revisionId}`),
    ]);
    for (const slot of Object.values(modelMaterials.materials)) {
      for (const slotKey of MODEL_TEXTURE_SLOTS) {
        const tex = slot.textures[slotKey];
        if (!tex || tex.missing || tex.kind !== 'asset' || !tex.assetId || !tex.revisionId) continue;
        const key = `${tex.assetId}:${tex.revisionId}`;
        if (seenAuthKeys.has(key)) continue;
        seenAuthKeys.add(key);
        extraAssetTextures.push({ assetId: tex.assetId, revisionId: tex.revisionId });
      }
    }
    const sourceAuthorizations: ModelThumbnailSourceAuthorization[] = [
      authorizeModelSource(libraryService, {
        libraryId: input.libraryId,
        assetId: input.assetId,
        revisionId: input.revisionId,
      }),
      ...companions.map((companion) =>
        authorizeModelSource(libraryService, {
          libraryId: input.libraryId,
          assetId: companion.assetId,
          revisionId: companion.revisionId,
        }),
      ),
      ...extraAssetTextures.map((tex) =>
        authorizeModelSource(libraryService, {
          libraryId: input.libraryId,
          assetId: tex.assetId,
          revisionId: tex.revisionId,
        }),
      ),
    ];
    return requestModelThumbnailRender(
      {
        libraryId: input.libraryId,
        assetId: input.assetId,
        revisionId: input.revisionId,
        format,
        renderUrl: modelSourceUrl(input.libraryId, input.assetId, input.revisionId),
        companionMap: companions.map((companion) => ({
          relativeFilePath: companion.relativeFilePath,
          assetId: companion.assetId,
          revisionId: companion.revisionId,
          extension: companion.extension,
        })),
        hdriPresetId: BUNDLED_HDRI_PRESET_IDS[0]!,
        enableHdri: true,
        width: MODEL_THUMBNAIL_DEFAULT_EDGE,
        height: MODEL_THUMBNAIL_DEFAULT_EDGE,
        sourceAuthorizations,
        ...(hasAnyModelMaterialOverride(modelMaterials) ? { modelMaterials } : {}),
        ...(input.views === undefined
          ? {}
          : { views: input.views.map((v) => [v[0], v[1], v[2]] as [number, number, number]) }),
      },
      input.signal,
    );
  }

  async function renderModelThumbnailViaMain(input: {
    libraryId: string;
    assetId: string;
    revisionId: string;
    relativeFilePath: string;
    byteSize: number | null;
    signal: AbortSignal;
  }): Promise<ModelThumbnailRenderOutcome> {
    return withModelRenderGate(input.signal, async () => {
      try {
        return await orchestrateRender(input);
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') throw error;
        deps.getLibraryService().reportDiagnostic('model-thumbnail.orchestrate', error, {
          libraryId: input.libraryId,
          assetId: input.assetId,
        });
        return { status: 'failed', errorCode: 'MODEL_LOAD_FAILED' };
      }
    });
  }

  async function renderModelAiViewsViaMain(input: {
    libraryId: string;
    assetId: string;
    revisionId: string;
    relativeFilePath: string;
    byteSize: number | null;
    signal: AbortSignal;
    views?: ReadonlyArray<readonly [number, number, number]>;
  }): Promise<ModelThumbnailRenderOutcome> {
    return withModelRenderGate(input.signal, async () => {
      try {
        return await orchestrateRender({ ...input, views: input.views });
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') throw error;
        deps.getLibraryService().reportDiagnostic('model-views.orchestrate', error, {
          libraryId: input.libraryId,
          assetId: input.assetId,
        });
        return { status: 'failed', errorCode: 'MODEL_LOAD_FAILED' };
      }
    });
  }

  async function writePluginMediaArtifact(input: {
    libraryId: string;
    assetId: string;
    kind: 'preview' | 'thumbnail';
    asset?: PluginMediaProviderRequest['asset'];
  }): Promise<{ artifactId: string } | null> {
    const libraryService = deps.getLibraryService();
    const providerAsset =
      input.asset ??
      libraryService.getPluginMediaProviderAsset(input.libraryId, input.assetId);
    const result = await requestPluginMediaProvider({
      ...input,
      ...(providerAsset === undefined ? {} : { asset: providerAsset }),
    });
    if (
      result.status !== 'provided' ||
      result.assetId !== input.assetId ||
      !result.media
    ) {
      return null;
    }
    try {
      return libraryService.writePluginMediaArtifact({
        libraryId: input.libraryId,
        assetId: input.assetId,
        mimeType: result.media.mimeType,
        bytesBase64: result.media.bytesBase64,
        ...(result.providerId === undefined ? {} : { providerId: result.providerId }),
      });
    } catch (error) {
      libraryService.reportDiagnostic('plugin-media-artifact.write', error, {
        libraryId: input.libraryId,
        assetId: input.assetId,
        kind: input.kind,
      });
      return null;
    }
  }

  function tryHandleBridgeResponseMessage(input: unknown): boolean {
    try {
      const providerResponse = parsePluginMediaProviderResponse(input);
      const pending = pendingPluginMediaProviderRequests.get(providerResponse.requestId);
      if (pending) {
        clearTimeout(pending.timer);
        pendingPluginMediaProviderRequests.delete(providerResponse.requestId);
        pending.resolve(providerResponse.result);
      }
      return true;
    } catch {
      // Not a plugin media provider response.
    }

    try {
      const renderResponse = parseModelThumbnailRenderResponse(input);
      const pending = pendingModelThumbnailRenders.get(renderResponse.requestId);
      if (pending) {
        pending.cleanup();
        pendingModelThumbnailRenders.delete(renderResponse.requestId);
        pending.resolve(renderResponse.result);
      }
      return true;
    } catch {
      // Not a model thumbnail render response.
    }

    try {
      const documentResponse = parseDocumentThumbnailRenderResponse(input);
      const pendingDocument = pendingDocumentThumbnailRenders.get(
        documentResponse.requestId,
      );
      if (pendingDocument) {
        pendingDocument.cleanup();
        pendingDocumentThumbnailRenders.delete(documentResponse.requestId);
        pendingDocument.resolve(documentResponse.result);
      }
      return true;
    } catch {
      // Not a document thumbnail render response.
    }

    return false;
  }

  return {
    renderDocumentThumbnailViaMain,
    renderModelThumbnailViaMain,
    renderModelAiViewsViaMain,
    writePluginMediaArtifact,
    tryHandleBridgeResponseMessage,
  };
}

export type WorkerMainRenderAndPluginBridge = ReturnType<
  typeof createWorkerMainRenderAndPluginBridge
>;
