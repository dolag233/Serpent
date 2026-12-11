import path from "node:path";

import {
  app,
  BrowserWindow,
  ipcMain,
  net,
  safeStorage,
  session,
} from "electron";

import {
  isUnusableOnlinePageTitle,
  validateOnlineHttpUrl,
} from "../../shared/online-assets";
import {
  ASSET_NATIVE_DRAG_READINESS_CHANNEL,
  OFFSCREEN_THUMBNAIL_FRAME_CHANNEL,
} from "../../shared/protocol/channels";
import { ArtifactPathCache } from "../artifact-path-cache";
import { renderDocumentThumbnail } from "../document-thumbnail-renderer";
import { sanitizeResolvedModelMaterialsForRenderer } from "../model-material-texture-cache";
import {
  clearModelThumbnailSourceAuthorizations,
  registerModelThumbnailSourceAuthorizations,
} from "../model-thumbnail-source-cache";
import { NativeAssetDragCache } from "../native-asset-drag";
import { NativeAssetDragPrimeScheduler } from "../native-asset-drag-prime";
import { NetworkService } from "../network-service";
import {
  networkSettingsFilePath,
  NetworkSettingsStore,
} from "../network-settings-store";
import {
  createOffscreenThumbnailRenderer,
  packagedRendererOutDir,
  resolveOffscreenPageUrl,
  type OffscreenThumbnailRenderer,
} from "../offscreen-thumbnail-renderer";
import { OnlineEmbedHostServer } from "../online-embed-host";
import { OnlineMediaService } from "../online-media-service";
import { PreviewCache } from "../preview-cache";
import { logRendererConsoleMessage } from "../renderer-diagnostics";
import { SourcePathCache } from "../source-path-cache";
import type { LibraryWorkerClient } from "../worker-client";
import type { MainRuntimeContext } from "./runtime-context";

export const ONLINE_WEB_PARTITION = "persist:serpent-web";

// ── Online Session, Offscreen Capture & Network Facade ──────────────────

export function createOnlineNetworkFacade(ctx: MainRuntimeContext) {
  let onlineWebSessionConfigured = false;
  let networkService: NetworkService | undefined;
  let onlineMediaService: OnlineMediaService | undefined;
  let onlineEmbedHost: OnlineEmbedHostServer | undefined;

  function configureOnlineWebSession(): void {
    if (onlineWebSessionConfigured) return;
    onlineWebSessionConfigured = true;
    const webSession = session.fromPartition(ONLINE_WEB_PARTITION);
    const cleanUa = webSession
      .getUserAgent()
      .replace(/\s*Electron\/[^\s]+/gu, "")
      .replace(/\s*Serpent\/[^\s]+/gu, "")
      .trim();
    if (cleanUa) {
      webSession.setUserAgent(cleanUa);
    }
    // Ensure direct Bilibili media CDN playback in Renderer `<video>` includes a valid Referer.
    session.defaultSession.webRequest.onBeforeSendHeaders(
      { urls: ["*://*.bilivideo.com/*", "*://*.bilivideo.cn/*", "*://*.hdslb.com/*"] },
      (details, callback) => {
        const headers = { ...details.requestHeaders };
        const existingRef = headers.Referer ?? headers.referer;
        if (!existingRef || !existingRef.includes("bilibili.com")) {
          headers.Referer = "https://www.bilibili.com/";
        }
        if (!headers.Origin && !headers.origin) {
          headers.Origin = "https://www.bilibili.com";
        }
        if (cleanUa) {
          headers["User-Agent"] = cleanUa;
        }
        callback({ requestHeaders: headers });
      },
    );
  }

  function silenceOffscreenWebContents(win: BrowserWindow): void {
    try {
      win.webContents.setAudioMuted(true);
    } catch {
      // Ignore already destroyed webContents.
    }
  }

  async function captureOnlineWebpageOffscreenState(input: {
    url: string;
    width: number;
    height: number;
    captureScreenshot: boolean;
  }): Promise<{
    png: Buffer | null;
    pageTitle?: string;
    ogTitle?: string;
    description?: string;
    coverUrl?: string;
  }> {
    const safeUrl = validateOnlineHttpUrl(input.url);
    if (!safeUrl) return { png: null };
    let win: BrowserWindow | null = null;
    try {
      win = new BrowserWindow({
        useContentSize: true,
        width: input.width,
        height: input.height,
        show: false,
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          webSecurity: true,
          partition: ONLINE_WEB_PARTITION,
        },
      });
      silenceOffscreenWebContents(win);
      win.webContents.on("did-start-loading", () => {
        if (win && !win.isDestroyed()) silenceOffscreenWebContents(win);
      });
      win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      win.webContents.on("will-navigate", (event, targetUrl) => {
        if (!validateOnlineHttpUrl(targetUrl)) event.preventDefault();
      });
      await Promise.race([
        win.loadURL(safeUrl),
        new Promise<void>((_resolve, reject) =>
          setTimeout(() => reject(new Error("Online screenshot load timeout.")), 8_000),
        ),
      ]).catch(() => undefined);
      if (win.isDestroyed()) return { png: null };
      silenceOffscreenWebContents(win);

      for (let step = 0; step < 7; step += 1) {
        await new Promise((resolve) => setTimeout(resolve, step === 0 ? 600 : 300));
        if (win.isDestroyed()) return { png: null };
        const currentTitle = win.webContents.getTitle().trim();
        if (currentTitle && !isUnusableOnlinePageTitle(currentTitle) && step >= 1) {
          break;
        }
      }
      if (win.isDestroyed()) return { png: null };
      silenceOffscreenWebContents(win);

      const meta = (await win.webContents
        .executeJavaScript(
          `(() => {
            try {
              document.querySelectorAll('video,audio').forEach((el) => {
                try { el.muted = true; el.pause(); } catch {}
              });
            } catch {}
            const pick = (sel) => document.querySelector(sel)?.getAttribute('content')?.trim() || undefined;
            return {
              pageTitle: (document.title || '').trim() || undefined,
              ogTitle: pick('meta[property="og:title"]') || pick('meta[name="twitter:title"]'),
              description: pick('meta[property="og:description"]') || pick('meta[name="description"]'),
              coverUrl: pick('meta[property="og:image"]') || pick('meta[property="og:image:secure_url"]') || pick('meta[name="twitter:image"]'),
            };
          })()`,
          true,
        )
        .catch(() => ({}))) as {
        pageTitle?: string;
        ogTitle?: string;
        description?: string;
        coverUrl?: string;
      };

      let png: Buffer | null = null;
      if (input.captureScreenshot && !win.isDestroyed()) {
        const image = await win.webContents.capturePage();
        if (!image.isEmpty()) {
          const encoded = image.toPNG();
          if (encoded.byteLength > 0) png = encoded;
        }
      }

      return {
        png,
        ...(meta.pageTitle ? { pageTitle: meta.pageTitle } : {}),
        ...(meta.ogTitle ? { ogTitle: meta.ogTitle } : {}),
        ...(meta.description ? { description: meta.description } : {}),
        ...(meta.coverUrl ? { coverUrl: meta.coverUrl } : {}),
      };
    } catch {
      return { png: null };
    } finally {
      if (win && !win.isDestroyed()) {
        silenceOffscreenWebContents(win);
        win.destroy();
      }
    }
  }

  async function captureOnlineWebpageOffscreenScreenshot(input: {
    url: string;
    width: number;
    height: number;
  }): Promise<Buffer | null> {
    const result = await captureOnlineWebpageOffscreenState({
      ...input,
      captureScreenshot: true,
    });
    return result.png;
  }

  async function captureOnlineWebpageOffscreenMetadata(input: {
    url: string;
  }): Promise<{
    png?: Buffer | null;
    pageTitle?: string;
    ogTitle?: string;
    description?: string;
    coverUrl?: string;
  } | null> {
    const result = await captureOnlineWebpageOffscreenState({
      url: input.url,
      width: 1280,
      height: 800,
      captureScreenshot: true,
    });
    if (
      !result.png &&
      !result.pageTitle &&
      !result.ogTitle &&
      !result.description &&
      !result.coverUrl
    ) {
      return null;
    }
    return {
      ...(result.png ? { png: result.png } : {}),
      ...(result.pageTitle ? { pageTitle: result.pageTitle } : {}),
      ...(result.ogTitle ? { ogTitle: result.ogTitle } : {}),
      ...(result.description ? { description: result.description } : {}),
      ...(result.coverUrl ? { coverUrl: result.coverUrl } : {}),
    };
  }

  function ensureNetworkService(): NetworkService {
    if (networkService) return networkService;
    const store = new NetworkSettingsStore(
      networkSettingsFilePath(app.getPath("userData")),
      safeStorage,
    );
    networkService = new NetworkService({
      store,
      getSessions: () => [
        session.defaultSession,
        session.fromPartition(ONLINE_WEB_PARTITION),
      ],
      electronNetFetch: (input, init) =>
        net.fetch(input instanceof URL ? input.toString() : input, init),
      onProxyChanged: (config) => {
        ctx.workerClient?.publishNetworkProxyConfig(config);
      },
      onError: (scope, error) => {
        ctx.logger?.error(scope, error);
      },
    });
    return networkService;
  }

  function ensureOnlineMediaService(): OnlineMediaService {
    if (onlineMediaService) return onlineMediaService;
    const netService = ensureNetworkService();
    onlineMediaService = new OnlineMediaService({
      fetchImpl: netService.fetch,
      rawFetchImpl: netService.rawFetch,
      directFetchImpl: netService.directFetch,
      isSystemProxyMode: () => netService.getRuntimeProxyConfig().mode === "system",
      captureWebpageScreenshot: captureOnlineWebpageOffscreenScreenshot,
      captureWebpageMetadata: captureOnlineWebpageOffscreenMetadata,
      onError: (scope, error) => {
        ctx.logger?.error(scope, error);
      },
    });
    return onlineMediaService;
  }

  async function resolveEmbedFrameUrl(rawEmbedUrl: string): Promise<string | null> {
    onlineEmbedHost ??= new OnlineEmbedHostServer();
    try {
      return await onlineEmbedHost.resolveFrameUrl(rawEmbedUrl);
    } catch (error) {
      ctx.logger?.error("online-embed-host.resolve", error);
      return null;
    }
  }

  function hasEmbedHost(): boolean {
    return Boolean(onlineEmbedHost);
  }

  function closeEmbedHost(): Promise<void> | undefined {
    return onlineEmbedHost?.close();
  }

  return {
    configureOnlineWebSession,
    ensureNetworkService,
    ensureOnlineMediaService,
    resolveEmbedFrameUrl,
    hasEmbedHost,
    closeEmbedHost,
  };
}

export type OnlineNetworkFacade = ReturnType<typeof createOnlineNetworkFacade>;

// ── Media Artifact Coalescing Cache, Native Drag & Offscreen Facade ─────

type ArtifactPathBatchWaiter = {
  artifactId: string;
  generation: number;
  resolve: (absolutePath: string) => void;
  reject: (error: Error) => void;
};

export function createMediaArtifactFacade(ctx: MainRuntimeContext) {
  const artifactPathBatches = new Map<string, ArtifactPathBatchWaiter[]>();
  const artifactPathCache = new ArtifactPathCache(4_096);
  const sourcePathCache = new SourcePathCache();
  const nativeAssetDragCache = new NativeAssetDragCache();
  const lastVisibleDragAssetIds = new Map<string, string[]>();
  let previewCache: PreviewCache | undefined;
  let offscreenThumbnailRenderer: OffscreenThumbnailRenderer | undefined;

  const nativeAssetDragPrimer = new NativeAssetDragPrimeScheduler({
    fetchEntries: async (libraryId, assetIds) => {
      if (!ctx.workerClient) return null;
      try {
        const result = await ctx.workerClient.request({
          type: "media.get-asset-drag-infos",
          libraryId,
          assetIds: [...assetIds],
        });
        return result.ok && result.type === "media.asset-drag-infos" ? result.entries : null;
      } catch (error) {
        ctx.logger?.info("main.native-asset-drag-cache", "Could not preheat native drag entries.", {
          libraryId,
          assetCount: assetIds.length,
          error: error instanceof Error ? error.message : String(error),
        });
        return null;
      }
    },
    applyEntries: (libraryId, entries, mode) => {
      if (mode === "replace") {
        nativeAssetDragCache.replace(
          libraryId,
          entries as Parameters<NativeAssetDragCache["replace"]>[1],
        );
      } else {
        nativeAssetDragCache.upsert(
          libraryId,
          entries as Parameters<NativeAssetDragCache["upsert"]>[1],
        );
      }
      const dragWindow = ctx.mainWindow;
      if (dragWindow && !dragWindow.isDestroyed()) {
        if (mode === "replace") {
          dragWindow.webContents.send(ASSET_NATIVE_DRAG_READINESS_CHANNEL, {
            type: "clear",
            libraryId,
          });
        }
        dragWindow.webContents.send(ASSET_NATIVE_DRAG_READINESS_CHANNEL, {
          type: "ready",
          libraryId,
          assetIds: (entries as Parameters<NativeAssetDragCache["upsert"]>[1]).map(
            (entry) => entry.assetId,
          ),
        });
      }
    },
  });

  function clearArtifactPathCache(libraryId?: string): void {
    if (libraryId === undefined) {
      artifactPathCache.clear();
      return;
    }
    artifactPathCache.clearLibrary(libraryId);
  }

  function evictArtifactPathCache(libraryId: string): void {
    artifactPathCache.clearLibrary(libraryId);
  }

  function invalidateArtifactPath(
    libraryId: string,
    artifactId: string,
    usage: "preview" | "proxy",
  ): void {
    artifactPathCache.invalidateArtifact(libraryId, artifactId, usage);
  }

  function cancelArtifactPathBatches(libraryId: string): void {
    const prefix = `${libraryId}\u0000`;
    const error = new Error("Library closed before artifact path resolution completed.");
    for (const [key, waiters] of artifactPathBatches) {
      if (!key.startsWith(prefix)) continue;
      artifactPathBatches.delete(key);
      for (const waiter of waiters) waiter.reject(error);
    }
  }

  function resolveArtifactPathBatched(
    libraryId: string,
    artifactId: string,
    usage: "preview" | "proxy",
  ): Promise<string> {
    const generation = artifactPathCache.generation(libraryId);
    const cached = artifactPathCache.get(libraryId, artifactId, usage, generation);
    if (cached !== undefined) {
      return Promise.resolve(cached);
    }
    const key = `${libraryId}\u0000${usage}\u0000${generation}`;
    return new Promise<string>((resolve, reject) => {
      const batch = artifactPathBatches.get(key) ?? [];
      batch.push({ artifactId, generation, resolve, reject });
      artifactPathBatches.set(key, batch);
      if (batch.length > 1) return;
      setTimeout(() => {
        const pending = artifactPathBatches.get(key) ?? [];
        artifactPathBatches.delete(key);
        const client = ctx.workerClient;
        if (!client) {
          const error = new Error("Library Worker is unavailable.");
          for (const waiter of pending) waiter.reject(error);
          return;
        }
        void (async () => {
          for (let index = 0; index < pending.length; index += 500) {
            const chunk = pending.slice(index, index + 500);
            const requestGeneration = chunk[0]?.generation ?? generation;
            try {
              const result = await client.request({
                type: "media.get-artifact-paths",
                libraryId,
                artifactIds: chunk.map((waiter) => waiter.artifactId),
                usage,
              });
              if (!result.ok || result.type !== "media.artifact-paths") {
                throw new Error("Artifact path batch lookup failed.");
              }
              const paths = new Map(
                result.entries.map((entry) => [entry.artifactId, entry.absolutePath]),
              );
              for (const waiter of chunk) {
                const absolutePath = paths.get(waiter.artifactId);
                if (
                  absolutePath &&
                  artifactPathCache.generation(libraryId) === requestGeneration
                ) {
                  artifactPathCache.set(
                    libraryId,
                    waiter.artifactId,
                    usage,
                    absolutePath,
                    requestGeneration,
                  );
                  waiter.resolve(absolutePath);
                } else if (absolutePath) {
                  waiter.reject(new Error("Artifact path resolution became stale."));
                } else {
                  artifactPathCache.invalidateArtifact(libraryId, waiter.artifactId, usage);
                  waiter.reject(new Error("Artifact was absent from path batch."));
                }
              }
            } catch (error) {
              const failure = error instanceof Error ? error : new Error(String(error));
              for (const waiter of chunk) waiter.reject(failure);
            }
          }
        })();
      }, 2);
    });
  }

  function clearNativeAssetDragCache(libraryId: string): void {
    lastVisibleDragAssetIds.delete(libraryId);
    nativeAssetDragCache.clear(libraryId);
    nativeAssetDragPrimer.invalidate(libraryId);
    const dragWindow = ctx.mainWindow;
    if (dragWindow && !dragWindow.isDestroyed()) {
      dragWindow.webContents.send(ASSET_NATIVE_DRAG_READINESS_CHANNEL, {
        type: "clear",
        libraryId,
      });
    }
  }

  function initializePreviewCache(): void {
    if (process.env.SERPENT_PREVIEW_CACHE_DISABLED === "1") return;
    if (process.env.SERPENT_E2E === "1" && process.env.SERPENT_PREVIEW_CACHE_FORCE !== "1") {
      return;
    }
    const budgetBytes = Number(process.env.SERPENT_PREVIEW_CACHE_BUDGET_BYTES ?? "");
    const cacheLogEnabled = process.env.SERPENT_PREVIEW_CACHE_LOG === "1";
    previewCache = new PreviewCache({
      rootDir: path.join(app.getPath("userData"), "preview-cache"),
      budgetBytes:
        Number.isFinite(budgetBytes) && budgetBytes > 0
          ? budgetBytes
          : 2 * 1024 * 1024 * 1024,
      onEvent: cacheLogEnabled
        ? (event) =>
            ctx.logger?.info(
              "preview-cache",
              `${event.kind} ${event.libraryId} ${event.artifactId}${event.detail ? ` ${event.detail}` : ""}`,
            )
        : undefined,
    });
    void previewCache.evictToBudget();
  }

  function getPreviewCache(): PreviewCache | undefined {
    return previewCache;
  }

  function bindOffscreenRenderers(workerClient: LibraryWorkerClient): void {
    offscreenThumbnailRenderer = createOffscreenThumbnailRenderer({
      createWindow: (windowOptions) => {
        const offscreenWindow = new BrowserWindow(windowOptions);
        offscreenWindow.webContents.on(
          "console-message",
          (_event, level, message, line, sourceId) => {
            logRendererConsoleMessage(ctx.logger, level, message, line, sourceId);
          },
        );
        offscreenWindow.webContents.on(
          "did-fail-load",
          (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
            ctx.logger?.error(
              "offscreen-thumbnail.page-load-failed",
              new Error(`${errorCode}: ${errorDescription}`),
              { errorCode, validatedURL, isMainFrame },
            );
          },
        );
        offscreenWindow.webContents.on("did-finish-load", () => {
          ctx.logger?.info(
            "offscreen-thumbnail.page-finished-load",
            "Offscreen renderer page finished loading.",
          );
          void offscreenWindow.webContents
            .executeJavaScript(
              "({ readyState: document.readyState, body: document.body.innerHTML, hasBridge: Boolean(window.offscreenThumbnail), debug: window.__serpentOffscreenThumbnailDebug })",
            )
            .then((state) => {
              ctx.logger?.info(
                "offscreen-thumbnail.page-state",
                "Inspected offscreen renderer page state.",
                { state },
              );
            })
            .catch((error: unknown) => {
              ctx.logger?.error("offscreen-thumbnail.page-state", error);
            });
        });
        return offscreenWindow;
      },
      onFrameMessage: (listener) => {
        const onFrameMessage = (_event: Electron.IpcMainEvent, payload: unknown): void => {
          listener(payload);
        };
        ipcMain.on(OFFSCREEN_THUMBNAIL_FRAME_CHANNEL, onFrameMessage);
        return () => ipcMain.removeListener(OFFSCREEN_THUMBNAIL_FRAME_CHANNEL, onFrameMessage);
      },
      logger: {
        error: (scope, error, context) => ctx.logger?.error(scope, error, context),
        info: (scope, message, context) => ctx.logger?.info(scope, message, context),
      },
      pageUrl: resolveOffscreenPageUrl({
        devServerUrl: ctx.devServerUrl ?? null,
        rendererOutDir: packagedRendererOutDir(),
      }),
      preloadPath: path.join(ctx.mainBundleDirectory, "offscreen.js"),
    });

    workerClient.onModelThumbnailRenderRequest((request, sourceAuthorizations) => {
      const renderer = offscreenThumbnailRenderer;
      if (!renderer) {
        return Promise.resolve({
          status: "failed" as const,
          errorCode: "MODEL_WINDOW_FAILED",
          reason: "offscreen thumbnail renderer unavailable",
        });
      }
      registerModelThumbnailSourceAuthorizations(sourceAuthorizations);
      const safeRequest = request.modelMaterials
        ? {
            ...request,
            modelMaterials: sanitizeResolvedModelMaterialsForRenderer(request.modelMaterials),
          }
        : request;
      return renderer.renderModelThumbnail(safeRequest).finally(() => {
        clearModelThumbnailSourceAuthorizations(sourceAuthorizations);
      });
    });

    workerClient.onModelThumbnailRenderCancel((requestId) => {
      offscreenThumbnailRenderer?.cancelModelThumbnail(requestId);
    });

    workerClient.onDocumentThumbnailRenderRequest((request) =>
      renderDocumentThumbnail(request, ctx.logger!),
    );
  }

  function disposeOffscreenRenderer(): void {
    offscreenThumbnailRenderer?.dispose();
    offscreenThumbnailRenderer = undefined;
  }

  return {
    sourcePathCache,
    nativeAssetDragCache,
    lastVisibleDragAssetIds,
    nativeAssetDragPrimer,
    clearArtifactPathCache,
    evictArtifactPathCache,
    invalidateArtifactPath,
    cancelArtifactPathBatches,
    resolveArtifactPathBatched,
    clearNativeAssetDragCache,
    initializePreviewCache,
    getPreviewCache,
    bindOffscreenRenderers,
    disposeOffscreenRenderer,
  };
}

export type MediaArtifactFacade = ReturnType<typeof createMediaArtifactFacade>;
