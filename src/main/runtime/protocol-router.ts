import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";

import { app, protocol } from "electron";

import { PLUGIN_COMMUNITY_MEDIA_HOST } from "../../plugins/plugin-community-readme";
import { artifactProtocolMimeForExtension } from "../../shared/media-formats";
import { APP_ASSET_HOST, createAppAssetResponse } from "../app-assets";
import { createArtifactResponse } from "../artifact-response";
import {
  createFontSamplePage,
  resolveFontSampleRequest,
} from "../font-sample-page";
import {
  bindLibraryMediaReadSignal,
  isLibraryMediaReadBlocked,
} from "../library-media-reads";
import { resolveModelTexturePath } from "../model-material-texture-cache";
import { resolveModelThumbnailSourceAuthorization } from "../model-thumbnail-source-cache";
import { resolvePendingImportFrame } from "../pending-import-frame";
import type { PluginActivationCoordinator } from "../plugin-activation-coordinator";
import type { PluginCommunityCatalogStore } from "../plugin-community-catalog-store";
import {
  parsePluginLibraryMediaRequest,
  parsePluginUiAssetRequestFromNavigation,
  pluginUiMimeType,
  rewritePluginUiHtmlAssetUrls,
} from "../plugin-ui-assets";
import type { SourcePathResolution } from "../source-path-cache";
import type { MediaArtifactFacade } from "./media-and-online-facade";
import type {
  MainRuntimeContext,
  PendingImageSequenceOfferEntry,
} from "./runtime-context";

const VIEWER_TIMING_LOG = process.env.SERPENT_VIEWER_TIMING_LOG === "1";

/**
 * Registers `serpent://` and `serpent-plugin://` privileged custom protocols,
 * routing each hostname/path variant to its dedicated media or UI asset strategy.
 */
export function registerSerpentProtocols(
  ctx: MainRuntimeContext,
  deps: {
    mediaFacade: MediaArtifactFacade;
    pendingImageSequenceOffers: ReadonlyMap<string, PendingImageSequenceOfferEntry>;
    ensurePluginCommunityCatalogStore: () => PluginCommunityCatalogStore;
    getPluginActivationCoordinator: () => PluginActivationCoordinator | undefined;
  },
): void {
  protocol.handle("serpent", async (request) => {
    try {
      const url = new URL(request.url);

      if (url.hostname === APP_ASSET_HOST) {
        const response = createAppAssetResponse({
          route: url.pathname,
          appPath: app.getAppPath(),
          isPackaged: app.isPackaged,
        });
        if (!response) {
          ctx.logger?.info(
            "serpent-protocol.app-asset-missing",
            "Rejected unknown or unverified app-asset route.",
            { route: url.pathname },
          );
          return new Response("App asset not found", { status: 404 });
        }
        return response;
      }

      if (url.hostname === PLUGIN_COMMUNITY_MEDIA_HOST) {
        const remoteUrl = url.searchParams.get("url");
        if (!remoteUrl) {
          return new Response("Missing community media URL", { status: 400 });
        }
        const media = await deps
          .ensurePluginCommunityCatalogStore()
          .loadMediaImage(remoteUrl);
        if (media === null) {
          return new Response("Community media not found", { status: 404 });
        }
        return new Response(new Uint8Array(media.bytes), {
          status: 200,
          headers: {
            "Content-Type": media.mimeType,
            "Cache-Control": "public, max-age=86400",
            ...(media.mimeType === "image/svg+xml"
              ? {
                  "Content-Security-Policy":
                    "default-src 'none'; style-src 'unsafe-inline'; sandbox",
                }
              : {}),
          },
        });
      }

      if (url.hostname === "folder-cover") {
        const folderLibraryId = decodeURIComponent(
          url.pathname.replace(/^\/+/, "").split("/")[0] ?? "",
        );
        const folderId = url.searchParams.get("folder") ?? "";
        if (
          !folderLibraryId ||
          !folderId ||
          folderId.length > 4096 ||
          folderLibraryId.includes("..") ||
          folderId.includes("\0")
        ) {
          return new Response("Invalid folder cover", { status: 400 });
        }
        if (isLibraryMediaReadBlocked(folderLibraryId)) {
          return new Response("Library unavailable", { status: 410 });
        }
        if (!ctx.workerClient) return new Response("Worker unavailable", { status: 503 });
        try {
          const resolved = await ctx.workerClient.request({
            type: "folder.cover.resolve",
            libraryId: folderLibraryId,
            folderId,
          });
          if (!resolved.ok || resolved.type !== "folder.cover.resolved") {
            return new Response("Folder cover not found", { status: 404 });
          }
          return await createArtifactResponse(
            resolved.absolutePath,
            resolved.mimeType,
            {
              rangeHeader: request.headers.get("range"),
              signal: bindLibraryMediaReadSignal(folderLibraryId, request.signal),
              onStreamError: (error) =>
                ctx.logger?.error("serpent-protocol.folder-cover-stream", error, {
                  libraryId: folderLibraryId,
                }),
            },
          );
        } catch (error) {
          ctx.logger?.error("serpent-protocol.folder-cover-read", error, {
            libraryId: folderLibraryId,
          });
          return new Response("Folder cover unreadable", { status: 404 });
        }
      }

      if (url.hostname === "model-texture") {
        const token = decodeURIComponent(
          url.pathname.replace(/^\/+/, "").split("/")[0] ?? "",
        );
        const absolutePath = resolveModelTexturePath(token);
        if (!absolutePath || !existsSync(absolutePath)) {
          return new Response("Model texture not found", { status: 404 });
        }
        const ext = path.extname(absolutePath).toLowerCase();
        const mimeType =
          artifactProtocolMimeForExtension(ext) ??
          (ext === ".tga" ? "application/octet-stream" : "application/octet-stream");
        try {
          return await createArtifactResponse(absolutePath, mimeType, {
            rangeHeader: request.headers.get("range"),
            signal: request.signal,
            onStreamError: (error) =>
              ctx.logger?.error("serpent-protocol.model-texture-stream", error),
          });
        } catch (error) {
          ctx.logger?.error("serpent-protocol.model-texture-read", error);
          return new Response("Model texture unreadable", { status: 404 });
        }
      }

      if (
        url.hostname !== "preview" &&
        url.hostname !== "proxy" &&
        url.hostname !== "source" &&
        url.hostname !== "import-frame"
      ) {
        ctx.logger?.info(
          "serpent-protocol.invalid-host",
          "Rejected unsupported artifact protocol host.",
        );
        return new Response("Invalid serpent:// path", { status: 400 });
      }

      if (url.hostname === "import-frame") {
        const frameParts = url.pathname.replace(/^\/+/, "").split("/");
        if (frameParts.length !== 3) {
          return new Response("Invalid frame path", { status: 400 });
        }
        const [rawOfferId, rawSequenceIndex, rawFrameNumber] = frameParts as [
          string,
          string,
          string,
        ];
        const sequenceIndex = Number(rawSequenceIndex);
        const frameNumber = Number(rawFrameNumber);
        if (
          !/^[A-Za-z0-9-]{1,64}$/.test(rawOfferId) ||
          !Number.isInteger(sequenceIndex) ||
          sequenceIndex < 0 ||
          !Number.isInteger(frameNumber) ||
          frameNumber < 0
        ) {
          return new Response("Invalid frame request", { status: 400 });
        }
        const pending = deps.pendingImageSequenceOffers.get(rawOfferId);
        if (!pending || pending.expiresAt <= Date.now()) {
          return new Response("Import offer expired", { status: 404 });
        }
        const pendingFrame = resolvePendingImportFrame({
          sequences: pending.offer.sequences,
          sequenceIndex,
          frameNumber,
        });
        if (!pendingFrame) {
          return new Response("Frame not found", { status: 404 });
        }
        if (isLibraryMediaReadBlocked(pending.offer.libraryId)) {
          return new Response("Library unavailable", { status: 410 });
        }
        try {
          return await createArtifactResponse(
            pendingFrame.absolutePath,
            pendingFrame.mimeType,
            {
              rangeHeader: request.headers.get("range"),
              signal: request.signal,
              onStreamError: (error) =>
                ctx.logger?.error("serpent-protocol.import-frame-stream", error, {
                  sequenceIndex,
                  frameNumber,
                }),
            },
          );
        } catch (error) {
          ctx.logger?.error("serpent-protocol.import-frame-read", error, {
            sequenceIndex,
            frameNumber,
          });
          return new Response("Frame unreadable", { status: 404 });
        }
      }

      const parts = url.pathname.replace(/^\/+/, "").split("/");
      if (parts.length !== 2) {
        ctx.logger?.info(
          "serpent-protocol.invalid-path",
          "Rejected malformed artifact protocol URL.",
        );
        return new Response("Invalid URL format", { status: 400 });
      }
      const libraryId = parts[0]!;
      const artifactId = parts[1]!;
      if (
        !libraryId ||
        !artifactId ||
        libraryId.includes("..") ||
        artifactId.includes("..")
      ) {
        ctx.logger?.info(
          "serpent-protocol.invalid-identifiers",
          "Rejected malformed artifact identifiers.",
        );
        return new Response("Invalid identifiers", { status: 400 });
      }
      if (isLibraryMediaReadBlocked(libraryId)) {
        return new Response("Library unavailable", { status: 410 });
      }

      if (!ctx.workerClient) {
        ctx.logger?.error(
          "serpent-protocol.worker-unavailable",
          new Error("Library Worker is unavailable."),
        );
        return new Response("Worker unavailable", { status: 503 });
      }

      if (url.hostname === "source") {
        const sourceWorkerClient = ctx.workerClient;
        if (!sourceWorkerClient) {
          return new Response("Worker unavailable", { status: 503 });
        }
        ctx.logger?.info(
          "serpent-protocol.source-request",
          "Resolving a source asset request.",
          { libraryId, assetId: artifactId },
        );
        if (url.searchParams.get("sample") === "font") {
          const sample = resolveFontSampleRequest(url);
          return new Response(
            createFontSamplePage({
              fontUrl: sample.fontUrl,
              family: sample.family,
              language: sample.language,
            }),
            {
              headers: {
                "cache-control": "no-store",
                "content-type": "text/html; charset=utf-8",
                "x-content-type-options": "nosniff",
              },
            },
          );
        }
        const revisionId = url.searchParams.get("revision");
        if (!revisionId || !/^[A-Za-z0-9_-]{1,255}$/.test(revisionId)) {
          ctx.logger?.info(
            "serpent-protocol.invalid-revision",
            "Rejected malformed source revision token.",
          );
          return new Response("Invalid revision", { status: 400 });
        }
        const authorizedSource = resolveModelThumbnailSourceAuthorization({
          libraryId,
          assetId: artifactId,
          revisionId,
        });
        if (authorizedSource) {
          try {
            if (isLibraryMediaReadBlocked(libraryId)) {
              return new Response("Library unavailable", { status: 410 });
            }
            return await createArtifactResponse(
              authorizedSource.absolutePath,
              authorizedSource.mimeType,
              {
                rangeHeader: request.headers.get("range"),
                signal: bindLibraryMediaReadSignal(libraryId, request.signal),
                onStreamError: (error) =>
                  ctx.logger?.error("serpent-protocol.model-source-stream", error, {
                    libraryId,
                    assetId: artifactId,
                  }),
              },
            );
          } catch (error) {
            ctx.logger?.error("serpent-protocol.model-source-read", error, {
              libraryId,
              assetId: artifactId,
            });
            return new Response("Source file missing", { status: 404 });
          }
        }
        const sourceStartedAt = performance.now();
        const sourceKey: SourcePathResolution = {
          libraryId,
          assetId: artifactId,
          revisionId,
          absolutePath: "",
          mimeType: "",
        };
        const sourceCacheHit = deps.mediaFacade.sourcePathCache.has(
          libraryId,
          artifactId,
          revisionId,
        );
        let sourceResult: SourcePathResolution;
        try {
          sourceResult = await deps.mediaFacade.sourcePathCache.getOrResolve(
            sourceKey,
            async () => {
              const result = await sourceWorkerClient.request({
                type: "media.get-source-path",
                libraryId,
                assetId: artifactId,
                revisionId,
              });
              if (!result.ok || result.type !== "media.source-path") {
                throw new Error("Source not found");
              }
              return {
                libraryId,
                assetId: artifactId,
                revisionId,
                absolutePath: result.absolutePath,
                mimeType: result.mimeType,
              };
            },
          );
        } catch (error) {
          deps.mediaFacade.sourcePathCache.delete(libraryId, artifactId, revisionId);
          ctx.logger?.info(
            "serpent-protocol.source-stale",
            "Rejected missing or stale source token.",
            { libraryId, assetId: artifactId },
          );
          if (VIEWER_TIMING_LOG) {
            ctx.logger?.info("viewer.source-timing", "Source lookup failed.", {
              libraryId,
              assetId: artifactId,
              revisionId,
              cacheHit: sourceCacheHit,
              workerMs: Math.round(performance.now() - sourceStartedAt),
              error: error instanceof Error ? error.message : String(error),
            });
          }
          return new Response("Source not found", { status: 404 });
        }
        if (isLibraryMediaReadBlocked(libraryId)) {
          return new Response("Library unavailable", { status: 410 });
        }
        try {
          const response = await createArtifactResponse(
            sourceResult.absolutePath,
            sourceResult.mimeType,
            {
              rangeHeader: request.headers.get("range"),
              signal: bindLibraryMediaReadSignal(libraryId, request.signal),
              onStreamError: (error) =>
                ctx.logger?.error("serpent-protocol.source-stream", error, {
                  libraryId,
                  assetId: artifactId,
                }),
            },
          );
          if (VIEWER_TIMING_LOG) {
            ctx.logger?.info("viewer.source-timing", "Source response ready.", {
              libraryId,
              assetId: artifactId,
              revisionId,
              cacheHit: sourceCacheHit,
              workerMs: Math.round(performance.now() - sourceStartedAt),
              status: response.status,
              range: request.headers.get("range") ?? undefined,
            });
          }
          return response;
        } catch (error) {
          deps.mediaFacade.sourcePathCache.delete(libraryId, artifactId, revisionId);
          ctx.logger?.error("serpent-protocol.source-read", error, {
            libraryId,
            assetId: artifactId,
          });
          return new Response("Source file missing", { status: 404 });
        }
      }

      const absoluteArtifactPath = await deps.mediaFacade.resolveArtifactPathBatched(
        libraryId,
        artifactId,
        url.hostname,
      );
      const ext = path.extname(absoluteArtifactPath).toLowerCase();
      const mimeType = artifactProtocolMimeForExtension(ext);

      if (isLibraryMediaReadBlocked(libraryId)) {
        return new Response("Library unavailable", { status: 410 });
      }

      const previewCache = deps.mediaFacade.getPreviewCache();
      const isCacheableImageMime = mimeType.startsWith("image/");
      const cachedMirror = isCacheableImageMime
        ? previewCache?.locateSync(libraryId, artifactId, ext)
        : null;
      if (cachedMirror) {
        try {
          return await createArtifactResponse(cachedMirror, mimeType, {
            rangeHeader: request.headers.get("range"),
            signal: bindLibraryMediaReadSignal(libraryId, request.signal),
            onStreamError: (error) =>
              ctx.logger?.error("preview-cache.stream", error, {
                libraryId,
                artifactId,
              }),
          });
        } catch {
          // Fall through to origin and refresh mirror.
        }
      }

      try {
        const response = await createArtifactResponse(
          absoluteArtifactPath,
          mimeType,
          {
            rangeHeader: request.headers.get("range"),
            signal: bindLibraryMediaReadSignal(libraryId, request.signal),
            onStreamError: (error) =>
              ctx.logger?.error("serpent-protocol.stream", error, {
                libraryId,
                artifactId,
              }),
          },
        );
        if (isCacheableImageMime && !request.headers.get("range")) {
          void previewCache?.store(libraryId, artifactId, absoluteArtifactPath, ext);
        }
        return response;
      } catch (error) {
        ctx.logger?.error("serpent-protocol.read", error, {
          libraryId,
          artifactId,
        });
        deps.mediaFacade.invalidateArtifactPath(libraryId, artifactId, url.hostname);
        return new Response("Artifact file missing", { status: 404 });
      }
    } catch (error) {
      ctx.logger?.error("serpent-protocol", error, { url: request.url });
      return new Response("Internal error", { status: 500 });
    }
  });

  protocol.handle("serpent-plugin", async (request) => {
    const coordinator = deps.getPluginActivationCoordinator();
    const libraryMedia = parsePluginLibraryMediaRequest(request.url);
    if (libraryMedia !== undefined) {
      if (!coordinator?.authorizePluginUiLibraryMedia(libraryMedia)) {
        ctx.logger?.info(
          "plugin-ui.library-media-rejected",
          "Rejected unauthorized plugin library media request.",
          {
            pluginId: libraryMedia.pluginId,
            instanceId: libraryMedia.instanceId,
            contributionId: libraryMedia.contributionId,
            kind: libraryMedia.kind,
          },
        );
        return new Response("Library media access denied", { status: 403 });
      }
      if (isLibraryMediaReadBlocked(libraryMedia.libraryId)) {
        return new Response("Library unavailable", { status: 410 });
      }
      if (!ctx.workerClient) {
        return new Response("Worker unavailable", { status: 503 });
      }
      try {
        let absolutePath: string | undefined;
        let mimeType: string | undefined;
        if (libraryMedia.kind === "thumbnail") {
          const thumbResult = await ctx.workerClient.request({
            type: "media.get-thumbnail-artifact",
            libraryId: libraryMedia.libraryId,
            assetId: libraryMedia.assetId,
          });
          if (thumbResult.ok && thumbResult.type === "media.thumbnail-artifact") {
            absolutePath = await deps.mediaFacade.resolveArtifactPathBatched(
              libraryMedia.libraryId,
              thumbResult.artifactId,
              "preview",
            );
            mimeType = artifactProtocolMimeForExtension(
              path.extname(absolutePath).toLowerCase(),
            );
          } else {
            const previewFallback = await ctx.workerClient.request({
              type: "media.get-preview-artifact",
              libraryId: libraryMedia.libraryId,
              assetId: libraryMedia.assetId,
              intent: "viewer",
            });
            if (
              previewFallback.ok &&
              previewFallback.type === "media.preview-artifact" &&
              previewFallback.status === "ready" &&
              previewFallback.playbackMode !== "source" &&
              previewFallback.artifactId
            ) {
              absolutePath = await deps.mediaFacade.resolveArtifactPathBatched(
                libraryMedia.libraryId,
                previewFallback.artifactId,
                previewFallback.playbackMode === "proxy" ? "proxy" : "preview",
              );
              mimeType = artifactProtocolMimeForExtension(
                path.extname(absolutePath).toLowerCase(),
              );
            }
          }
        } else if (libraryMedia.kind === "preview") {
          const previewResult = await ctx.workerClient.request({
            type: "media.get-preview-artifact",
            libraryId: libraryMedia.libraryId,
            assetId: libraryMedia.assetId,
            intent: "viewer",
          });
          if (
            previewResult.ok &&
            previewResult.type === "media.preview-artifact" &&
            previewResult.status === "ready"
          ) {
            if (previewResult.playbackMode !== "source" && previewResult.artifactId) {
              absolutePath = await deps.mediaFacade.resolveArtifactPathBatched(
                libraryMedia.libraryId,
                previewResult.artifactId,
                previewResult.playbackMode === "proxy" ? "proxy" : "preview",
              );
              mimeType = artifactProtocolMimeForExtension(
                path.extname(absolutePath).toLowerCase(),
              );
            }
          }
        }
        if (absolutePath === undefined) {
          const sourceResult = await ctx.workerClient.request({
            type: "media.get-asset-path",
            libraryId: libraryMedia.libraryId,
            assetId: libraryMedia.assetId,
          });
          if (!sourceResult.ok || sourceResult.type !== "media.asset-path") {
            return new Response("Library media not found", { status: 404 });
          }
          absolutePath = sourceResult.absolutePath;
          mimeType = artifactProtocolMimeForExtension(
            path.extname(absolutePath).toLowerCase(),
          );
        }
        if (isLibraryMediaReadBlocked(libraryMedia.libraryId)) {
          return new Response("Library unavailable", { status: 410 });
        }
        const mediaResponse = await createArtifactResponse(
          absolutePath,
          mimeType ?? "application/octet-stream",
          {
            rangeHeader: request.headers.get("range"),
            signal: bindLibraryMediaReadSignal(libraryMedia.libraryId, request.signal),
            onStreamError: (error) =>
              ctx.logger?.error("plugin-ui.library-media-stream", error, {
                pluginId: libraryMedia.pluginId,
                libraryId: libraryMedia.libraryId,
                assetId: libraryMedia.assetId,
              }),
          },
        );
        const corsHeaders = new Headers(mediaResponse.headers);
        corsHeaders.set("access-control-allow-origin", "*");
        return new Response(mediaResponse.body, {
          status: mediaResponse.status,
          statusText: mediaResponse.statusText,
          headers: corsHeaders,
        });
      } catch (error) {
        ctx.logger?.error("plugin-ui.library-media-read", error, {
          pluginId: libraryMedia.pluginId,
          libraryId: libraryMedia.libraryId,
          assetId: libraryMedia.assetId,
        });
        return new Response("Library media unavailable", { status: 404 });
      }
    }

    const parsed = parsePluginUiAssetRequestFromNavigation(
      request.url,
      request.headers.get("referer") ?? request.headers.get("Referer"),
    );
    if (parsed === undefined) {
      return new Response("Invalid plugin UI URL", { status: 400 });
    }
    const resolved = coordinator?.resolvePluginUiAsset(parsed);
    if (resolved === undefined) {
      ctx.logger?.info(
        "plugin-ui.protocol-rejected",
        "Rejected an inactive or unallowlisted plugin UI asset.",
        {
          pluginId: parsed.pluginId,
          instanceId: parsed.instanceId,
          contributionId: parsed.contributionId,
        },
      );
      return new Response("Plugin UI asset not found", { status: 404 });
    }
    try {
      let body: Buffer = await readFile(resolved.absolutePath);
      const contentType = pluginUiMimeType(parsed.relativePath);
      if (contentType.startsWith("text/html")) {
        body = Buffer.from(
          rewritePluginUiHtmlAssetUrls(body.toString("utf8"), request.url),
          "utf8",
        );
      }
      const pluginOrigin = `serpent-plugin://${parsed.pluginId}`;
      return new Response(new Uint8Array(body), {
        headers: {
          "cache-control": "no-store",
          "content-security-policy": [
            "default-src 'none'",
            `script-src 'self' ${pluginOrigin}`,
            `style-src 'self' ${pluginOrigin} 'unsafe-inline'`,
            `img-src 'self' ${pluginOrigin} data: blob:`,
            `font-src 'self' ${pluginOrigin}`,
            `media-src 'self' ${pluginOrigin} data: blob:`,
            `connect-src 'self' ${pluginOrigin} blob:`,
            "object-src 'none'",
            "base-uri 'none'",
            "form-action 'none'",
            "frame-src 'none'",
          ].join("; "),
          "content-type": contentType,
          "x-content-type-options": "nosniff",
        },
      });
    } catch (error) {
      ctx.logger?.error("plugin-ui.protocol-read", error, {
        pluginId: parsed.pluginId,
        contributionId: parsed.contributionId,
        relativePath: parsed.relativePath,
      });
      return new Response("Plugin UI asset unavailable", { status: 404 });
    }
  });
}
