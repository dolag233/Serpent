// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AssetSummary } from "../../src/shared/asset-types";
import type { SerpentLibraryApi } from "../../src/shared/library-api";
import {
  AssetPreviewModal,
  shouldToggleViewerFullscreenOnDoubleClick,
} from "../../src/renderer/AssetPreviewModal";
import { LocaleProvider } from "../../src/renderer/i18n";

describe("viewer double-click fullscreen", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  afterEach(async () => {
    if (root) {
      await act(async () => root!.unmount());
      root = null;
    }
    host?.remove();
    host = null;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("allows double-click fullscreen only on media stages and ignores controls", () => {
    const imageViewport = document.createElement("div");
    imageViewport.className = "preview-image-viewport";
    const img = document.createElement("img");
    const zoomBar = document.createElement("div");
    zoomBar.className = "preview-zoom-controls";
    const slider = document.createElement("input");
    zoomBar.append(slider);
    const errorBox = document.createElement("div");
    errorBox.className = "preview-image-error";
    imageViewport.append(img, zoomBar, errorBox);

    expect(
      shouldToggleViewerFullscreenOnDoubleClick(img, { preloadOnly: false }),
    ).toBe(true);
    expect(
      shouldToggleViewerFullscreenOnDoubleClick(imageViewport, { preloadOnly: false }),
    ).toBe(true);
    expect(
      shouldToggleViewerFullscreenOnDoubleClick(img, { preloadOnly: true }),
    ).toBe(false);
    expect(
      shouldToggleViewerFullscreenOnDoubleClick(slider, { preloadOnly: false }),
    ).toBe(false);
    expect(
      shouldToggleViewerFullscreenOnDoubleClick(errorBox, { preloadOnly: false }),
    ).toBe(false);

    const videoViewport = document.createElement("div");
    videoViewport.className = "preview-video-viewport";
    const video = document.createElement("video");
    videoViewport.append(video);
    expect(
      shouldToggleViewerFullscreenOnDoubleClick(video, { preloadOnly: false }),
    ).toBe(true);

    const seqStage = document.createElement("div");
    seqStage.className = "preview-sequence-play-stage";
    const seqCanvas = document.createElement("canvas");
    seqStage.append(seqCanvas);
    expect(
      shouldToggleViewerFullscreenOnDoubleClick(seqCanvas, { preloadOnly: false }),
    ).toBe(true);

    const modelCanvas = document.createElement("canvas");
    modelCanvas.className = "preview-3d-canvas";
    expect(
      shouldToggleViewerFullscreenOnDoubleClick(modelCanvas, { preloadOnly: false }),
    ).toBe(false);

    const navButton = document.createElement("button");
    navButton.className = "preview-nav";
    expect(
      shouldToggleViewerFullscreenOnDoubleClick(navButton, { preloadOnly: false }),
    ).toBe(false);
  });

  it("toggles fullscreen when double-clicking an image in AssetPreviewModal", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const requestPreview = vi.fn(async () => ({
      ok: true as const,
      value: {
        assetId: "asset-1",
        mediaType: "image" as const,
        status: "ready" as const,
        kind: "source" as const,
        mimeType: "image/png",
        playbackMode: "source" as const,
        url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      },
    }));
    const api = {
      onThumbnailEvent: vi.fn(() => () => undefined),
      requestPreview,
      reportPreviewError: vi.fn(async () => ({ ok: true as const, value: undefined })),
    } as unknown as SerpentLibraryApi;
    const asset: AssetSummary = {
      assetId: "asset-1",
      locationKind: "managed",
      managedFolderId: null,
      relativeFilePath: "sample.png",
      displayName: "sample.png",
      currentRevisionId: "rev-1",
      byteSize: 64,
      modifiedAt: "2026-11-29T00:00:00.000Z",
      availability: "available",
      rating: 0,
      favorite: false,
      deletedAt: null,
      trashedFromPath: null,
      trashedFromTombstoneId: null,
      remainingDays: null,
      thumbnailStatus: "ready",
      thumbnailArtifactId: null,
      mediaType: "image",
      width: 100,
      height: 100,
      durationMs: null,
    };

    let fullscreenEl: Element | null = null;
    const originalFs = Object.getOwnPropertyDescriptor(document, "fullscreenElement");
    Object.defineProperty(document, "fullscreenElement", {
      configurable: true,
      get: () => fullscreenEl,
    });
    const exitFullscreen = vi.fn(async () => {
      fullscreenEl = null;
      document.dispatchEvent(new Event("fullscreenchange"));
    });
    const originalExit = Object.getOwnPropertyDescriptor(document, "exitFullscreen");
    Object.defineProperty(document, "exitFullscreen", {
      configurable: true,
      value: exitFullscreen,
    });

    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);

    try {
      await act(async () => {
        root!.render(
          createElement(
            LocaleProvider,
            { children: null, initialPreference: "zh-CN" },
            createElement(AssetPreviewModal, {
              api,
              asset,
              chromeIdle: false,
              libraryId: "lib-1",
              onChromeActivity: vi.fn(),
              onClose: vi.fn(),
              onNext: vi.fn(),
              onPrevious: vi.fn(),
            }),
          ),
        );
      });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      const fsRoot = host.querySelector<HTMLElement>(".workspace-viewer-transition");
      expect(fsRoot).not.toBeNull();
      const requestFullscreen = vi.fn(async () => {
        fullscreenEl = fsRoot;
        document.dispatchEvent(new Event("fullscreenchange"));
      });
      Object.defineProperty(fsRoot!, "requestFullscreen", {
        configurable: true,
        value: requestFullscreen,
      });

      const viewport = host.querySelector<HTMLElement>(".preview-image-viewport");
      const nextButton = host.querySelector<HTMLElement>(".preview-nav.is-next");
      expect(viewport).not.toBeNull();
      expect(nextButton).not.toBeNull();

      // Double-clicking the navigation arrow must NOT trigger fullscreen.
      await act(async () => {
        nextButton!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      });
      expect(requestFullscreen).not.toHaveBeenCalled();

      // Double-clicking the image viewport enters fullscreen.
      await act(async () => {
        viewport!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      });
      expect(requestFullscreen).toHaveBeenCalledTimes(1);

      // Double-clicking again exits fullscreen.
      await act(async () => {
        viewport!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      });
      expect(exitFullscreen).toHaveBeenCalledTimes(1);
    } finally {
      if (originalFs) Object.defineProperty(document, "fullscreenElement", originalFs);
      else Reflect.deleteProperty(document, "fullscreenElement");
      if (originalExit) Object.defineProperty(document, "exitFullscreen", originalExit);
      else Reflect.deleteProperty(document, "exitFullscreen");
    }
  });
});
