import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { ViewerTabRaster, type ImageTabTarget } from "./ViewerTabRaster";
import type { TabImage } from "./viewer-tab-images";
import { Icon } from "./Icons";
import {
  LivePhotoControlButton,
  resolveLivePhotoControlPosition,
  useLivePhotoPlayback,
} from "./live-photo-overlay";
import { ViewerFailureDetails } from "./ViewerFailureDetails";
import { Select } from "./ui/primitives/Select";
import { iconActionAttrs } from "./icon-action-attrs";
import { useT } from "./i18n";
import {
  useViewerZoomPan,
  type ViewerViewportSize,
  type ViewerViewState,
} from "./use-viewer-zoom-pan";
import { VIEWER_CHROME_TAB_INDEX } from "./viewer-focus-policy";
import {
  isDecodedImage,
  resolveViewerImageDisplay,
  shouldRecoverCachedFullImage,
} from "./viewer-mip-upgrade";
import {
  IDENTITY_VIEWER_DISPLAY_TRANSFORM,
  viewerDisplaySize,
  viewerDisplayTransformCss,
  type ViewerDisplayTransform,
} from "./viewer-display-transform";
import {
  shouldUseGpuImageStage,
  isSvgImageSource,
  ViewerGpuImageStageController,
} from "./viewer-gpu-image-stage";
import { isViewerFitShortcut } from "./viewer-fit-shortcut";
import { listenForShortcutInputs } from "./shortcut-runtime";
import type { ShortcutEventLike } from "../shared/shortcut-resolution";
import {
  resolveViewerFittedMediaStyle,
  VIEWER_MAX_SCALE,
  VIEWER_MIN_SCALE,
} from "./viewer-fit";

export type ZoomableImageHandle = {
  fitToWindow: () => void;
  zoomToOneToOne: () => void;
  isOneToOne: () => boolean;
};

function isTypingTarget(target: EventTarget | null): boolean {
  if (target instanceof HTMLTextAreaElement) return true;
  if (target instanceof HTMLInputElement) {
    // Viewer chrome controls are deliberately not typing surfaces: a user
    // may click the zoom range and then press numpad `.` without first
    // moving focus back onto the image.
    const type = target.type.toLowerCase();
    return ![
      "button",
      "checkbox",
      "file",
      "radio",
      "range",
      "reset",
      "submit",
    ].includes(type);
  }
  if (target instanceof HTMLSelectElement) return false;
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || target.closest('[role="dialog"]') !== null)
  );
}

function serpentCorsMode(url: string | undefined): "anonymous" | undefined {
  return url && /^serpent:\/\//iu.test(url) ? "anonymous" : undefined;
}

export const ZoomableImage = forwardRef<
  ZoomableImageHandle,
  {
    alt: string;
    tabImage?: ImageTabTarget;
    /** Space fits by default; GIF/sequence players disable Space so it can
     * remain available for playback. The numpad decimal shortcut is always
     * enabled. */
    fitKeybinds?: "space-and-f" | "f-only";
    isFullscreen?: boolean;
    /** Keep the previewing status visible while only a cached thumbnail is available. */
    isResolvingOriginal?: boolean;
    /** Suppress global viewer shortcuts while this surface is preloading. */
    keyboardShortcutsDisabled?: boolean;
    onPresentationReady?: () => void;
    onFullImageReadyChange?: (ready: boolean) => void;
    onFullscreen?: () => void;
    onSwipeNext?: () => void;
    onSwipePrevious?: () => void;
    colorSpaceOptions?: Array<{ id: string; label: string }>;
    colorSpaceValue?: string;
    onColorSpaceChange?: (colorSpace: string) => void;
    onEnableSpriteSheet?: () => void;
    onRotate?: () => void;
    onRotateCounterClockwise?: () => void;
    fitRequestToken?: number;
    displayTransform?: ViewerDisplayTransform;
    /** Keep animated formats on their static placeholder until promotion. */
    isAnimated?: boolean;
    /**
     * Optional ready thumbnail / preview. Shown immediately; full `src`
     * upgrades quietly after decode (Serpent-eh07).
     */
    placeholderSrc?: string;
    /** Optional extracted motion-photo video URL rendered in sync with zoom/pan/rotation. */
    liveUrl?: string;
    /** Suppress animated full-source playback while this surface preloads. */
    preloadOnly?: boolean;
    src: string;
  }
>(function ZoomableImage(
  {
    alt,
    tabImage,
    fitKeybinds = "space-and-f",
    isFullscreen = false,
    isResolvingOriginal = false,
    keyboardShortcutsDisabled = false,
    onPresentationReady,
    onFullImageReadyChange,
    onFullscreen,
    onSwipeNext,
    onSwipePrevious,
    colorSpaceOptions,
    colorSpaceValue,
    onColorSpaceChange,
    onEnableSpriteSheet,
    onRotate,
    onRotateCounterClockwise,
    fitRequestToken,
    displayTransform = IDENTITY_VIEWER_DISPLAY_TRANSFORM,
    isAnimated = false,
    liveUrl,
    placeholderSrc,
    preloadOnly = false,
    src,
  },
  ref,
) {
  const t = useT();
  const rasterRef = useRef<TabImage | null>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const fullImageRef = useRef<HTMLImageElement>(null);
  const gpuCanvasRef = useRef<HTMLCanvasElement>(null);
  const liveControlRef = useRef<HTMLButtonElement>(null);
  const {
    playback: livePlayback,
    isPlaying: isLivePlaying,
    videoRef: liveVideoRef,
    onControlDown: onLiveControlDown,
  } = useLivePhotoPlayback(liveUrl);
  const gpuControllerRef = useRef<ViewerGpuImageStageController | null>(null);
  const [gpuStageActive, setGpuStageActive] = useState(false);
  const [gpuRestoreNonce, setGpuRestoreNonce] = useState(0);
  const gpuStageActiveRef = useRef(false);
  const displayTransformRef = useRef(displayTransform);
  useLayoutEffect(() => {
    gpuStageActiveRef.current = gpuStageActive;
    displayTransformRef.current = displayTransform;
  }, [displayTransform, gpuStageActive]);
  const [decodedSource, setDecodedSource] = useState<string | null>(null);
  const [imageError, setImageError] = useState(false);
  const decodeRequestRef = useRef(0);
  const [sourceNatural, setSourceNatural] = useState({ w: 0, h: 0 });
  const sourceNaturalRef = useRef({ w: 0, h: 0 });
  const previousQuarterTurnsRef = useRef(displayTransform.quarterTurns);
  const useAnimatedPlaceholder = Boolean(
    preloadOnly && isAnimated && placeholderSrc,
  );
  const fullSource = useAnimatedPlaceholder ? placeholderSrc! : src;
  const activeSourceRef = useRef(fullSource);
  activeSourceRef.current = fullSource;
  // Keep the decode latch tied to the URL it proved. The first viewer render
  // can legitimately use the thumbnail as both `placeholderSrc` and `src`;
  // a later source URL must not inherit that thumbnail's decoded state.
  const fullDecoded = !useAnimatedPlaceholder && decodedSource === src;
  const fullLayerDecoded = decodedSource === fullSource;

  const handleLiveViewChange = useCallback(
    (nextView: ViewerViewState, viewportSize: ViewerViewportSize) => {
      const gpu = gpuControllerRef.current;
      if (gpu) {
        gpu.render({
          viewportWidth: viewportSize.width,
          viewportHeight: viewportSize.height,
          scale: nextView.scale,
          panX: nextView.x,
          panY: nextView.y,
          displayTransform: displayTransformRef.current,
        });
      }
      const { w, h } = sourceNaturalRef.current;
      const dt = displayTransformRef.current;
      const transformCss = viewerDisplayTransformCss(dt);
      if (w > 0 && h > 0 && nextView.scale > 0) {
        const nextTransform = `translate3d(${nextView.x}px, ${nextView.y}px, 0) scale(${nextView.scale}) ${transformCss}`;
        if (!gpuStageActiveRef.current && imageRef.current) {
          const activeImg = imageRef.current;
          activeImg.style.width = `${w}px`;
          activeImg.style.height = `${h}px`;
          activeImg.style.maxWidth = "none";
          activeImg.style.maxHeight = "none";
          activeImg.style.objectFit = "";
          activeImg.style.transform = nextTransform;
        }
        if (liveVideoRef.current) {
          const liveVideo = liveVideoRef.current;
          liveVideo.style.width = `${w}px`;
          liveVideo.style.height = `${h}px`;
          liveVideo.style.maxWidth = "none";
          liveVideo.style.maxHeight = "none";
          liveVideo.style.objectFit = "contain";
          liveVideo.style.transform = nextTransform;
        }
        if (liveControlRef.current) {
          const pos = resolveLivePhotoControlPosition({
            viewportWidth: viewportSize.width,
            viewportHeight: viewportSize.height,
            naturalWidth: w,
            naturalHeight: h,
            quarterTurns: dt.quarterTurns,
            scale: nextView.scale,
            fitScale: nextView.scale,
            panX: nextView.x,
            panY: nextView.y,
          });
          liveControlRef.current.style.left = `${pos.left}px`;
          liveControlRef.current.style.top = `${pos.top}px`;
        }
      }
    },
    [liveVideoRef],
  );

  const {
    fitScale,
    fitToWindow,
    zoomToOneToOne,
    measureAndFit,
    natural,
    view,
    viewRef,
    viewportMetricsRef,
    viewportPointerHandlers,
    viewportRef,
    zoomAt,
  } = useViewerZoomPan({
    keyboardShortcutsDisabled,
    onSwipeNext,
    onSwipePrevious,
    onLiveViewChange: handleLiveViewChange,
  });

  const notifyPresentationReady = useCallback(() => {
    onPresentationReady?.();
  }, [onPresentationReady]);

  const measureFromImage = useCallback(
    (image: HTMLImageElement) => {
      const rotated =
        previousQuarterTurnsRef.current !== displayTransform.quarterTurns;
      previousQuarterTurnsRef.current = displayTransform.quarterTurns;
      const hadNaturalSize = sourceNaturalRef.current.w > 0;
      setSourceNatural({ w: image.naturalWidth, h: image.naturalHeight });
      sourceNaturalRef.current = {
        w: image.naturalWidth,
        h: image.naturalHeight,
      };
      const size = viewerDisplaySize(
        image.naturalWidth,
        image.naturalHeight,
        displayTransform.quarterTurns,
      );
      // Serpent-esuj: preserve the user's zoom/pan when the placeholder
      // upgrades to the decoded original (mode "preserve" keeps the relative
      // scale and pan); first measurement and rotations reset to fit. With no
      // interaction the preserve ratio is 1, so behavior equals reset.
      const mode = rotated || !hadNaturalSize ? "reset" : "preserve";
      const measured = measureAndFit(mode, { w: size.width, h: size.height });
      if (!measured) {
        sourceNaturalRef.current = { w: 0, h: 0 };
      }
      return measured;
    },
    [displayTransform.quarterTurns, measureAndFit],
  );

  const oneToOneActive = natural.w > 0 && Math.abs(view.scale - 1) < 0.005;

  useImperativeHandle(ref, () => ({
    fitToWindow,
    zoomToOneToOne,
    isOneToOne: () => oneToOneActive,
  }), [fitToWindow, oneToOneActive, zoomToOneToOne]);

  useEffect(() => {
    onFullImageReadyChange?.(fullDecoded);
  }, [fullDecoded, onFullImageReadyChange]);

  useEffect(() => {
    if (fitRequestToken === undefined) return;
    fitToWindow();
  }, [fitRequestToken, fitToWindow]);

  const promoteDecodedImage = useCallback(
    (image: HTMLImageElement, source: string) => {
      if (!isDecodedImage(image)) return;
      const requestId = ++decodeRequestRef.current;
      void (async () => {
        try {
          // `load`/naturalWidth can precede the compositor's paint-ready
          // decode for large images. Wait for the browser's decode promise
          // before changing which layer is visible.
          if (typeof image.decode === "function") await image.decode();
        } catch {
          // A decode rejection is only recoverable when the image still proves
          // a usable current resource. Source changes/failed loads are stale.
          if (!isDecodedImage(image)) return;
        }
        await new Promise<void>((resolve) => {
          window.requestAnimationFrame(() => resolve());
        });
        const attributeSource = image.getAttribute("src");
        if (
          requestId !== decodeRequestRef.current ||
          activeSourceRef.current !== source ||
          (attributeSource !== source && image.currentSrc !== source) ||
          !image.isConnected ||
          !isDecodedImage(image)
        ) {
          return;
        }
        // Measure before committing the visible-layer switch so the first
        // full-image frame already has the correct fit/zoom geometry.
        measureFromImage(image);
        if (rasterRef.current?.image === image) rasterRef.current.decoded = true;
        setDecodedSource(source);
        notifyPresentationReady();
      })();
    },
    [measureFromImage, notifyPresentationReady],
  );
  const promoteDecodedImageRef = useRef(promoteDecodedImage);
  promoteDecodedImageRef.current = promoteDecodedImage;

  const imageTab = !isAnimated && !liveUrl && !isResolvingOriginal
    && fullSource !== placeholderSrc && !isSvgImageSource(fullSource, alt)
    ? tabImage : undefined;

  // Invalidate in layout, not a passive effect. A cache-hit `load` can fire
  // during commit (ABCBA's second A); a later useEffect would bump the decode
  // token after that promotion had already started, and no second load
  // arrives. Recover here if the full-source image is already decoded.
  useLayoutEffect(() => {
    decodeRequestRef.current += 1;
    const raster = rasterRef.current;
    if (raster?.decoded && raster.source === fullSource && isDecodedImage(raster.image)) {
      setDecodedSource(fullSource);
      setImageError(false);
      return;
    }
    setDecodedSource(null);
    setImageError(false);
    setGpuStageActive(false);
    gpuControllerRef.current?.clearImage();
    const image = fullImageRef.current;
    if (
      image &&
      shouldRecoverCachedFullImage({
        image,
        decodedSource: null,
        source: fullSource,
      })
    ) {
      promoteDecodedImageRef.current(image, fullSource);
    }
  }, [fullSource, placeholderSrc, src, imageTab?.cache, imageTab?.assetId, imageTab?.revisionId]);

  const handleImageError = useCallback(() => {
    // Do not leave Chromium's native broken-image glyph and alt text on the
    // canvas. The viewer owns a consistent, theme-aware failure surface.
    decodeRequestRef.current += 1;
    setImageError(true);
    setDecodedSource(null);
    setGpuStageActive(false);
    gpuControllerRef.current?.clearImage();
    setSourceNatural({ w: 0, h: 0 });
    sourceNaturalRef.current = { w: 0, h: 0 };
    notifyPresentationReady();
  }, [notifyPresentationReady]);

  const display = resolveViewerImageDisplay({
    placeholderUrl: placeholderSrc ?? null,
    fullUrl: src,
    fullDecoded,
  });
  const paintSrc = display.displayUrl ?? src;
  const hasFullUpgrade = Boolean(
    placeholderSrc && src && placeholderSrc !== src,
  );

  const eligibleForGpuStage =
    fullLayerDecoded &&
    !imageError &&
    shouldUseGpuImageStage({
      naturalWidth: sourceNatural.w,
      naturalHeight: sourceNatural.h,
      isAnimated,
      preloadOnly,
      src: fullSource,
      alt,
    });

  useEffect(() => {
    return () => {
      gpuControllerRef.current?.destroy();
      gpuControllerRef.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    if (!eligibleForGpuStage) {
      gpuControllerRef.current?.clearImage();
      if (gpuStageActiveRef.current) {
        setGpuStageActive(false);
      }
      return;
    }
    const canvas = gpuCanvasRef.current;
    const fullImg = fullImageRef.current;
    const viewport = viewportRef.current;
    if (!canvas || !fullImg || !viewport || !isDecodedImage(fullImg)) {
      return;
    }
    if (!gpuControllerRef.current) {
      const callbacks = {
        onActiveChange: setGpuStageActive,
        onRestored: () => setGpuRestoreNonce((n) => n + 1),
      };
      const raster = rasterRef.current;
      if (raster?.gpu) {
        gpuControllerRef.current = raster.gpu;
        raster.gpu.setCallbacks(callbacks);
      } else {
        gpuControllerRef.current = new ViewerGpuImageStageController(canvas, callbacks);
        if (raster) raster.gpu = gpuControllerRef.current;
      }
    }
    const metrics = viewportMetricsRef.current;
    const vw = metrics?.width || viewport.clientWidth;
    const vh = metrics?.height || viewport.clientHeight;
    const currentView = viewRef.current;
    gpuControllerRef.current.uploadImage(
      fullImg,
      `${fullSource}:${fullImg.naturalWidth}x${fullImg.naturalHeight}`,
      {
        viewportWidth: vw,
        viewportHeight: vh,
        scale: currentView.scale,
        panX: currentView.x,
        panY: currentView.y,
        displayTransform: displayTransformRef.current,
      },
    );
  }, [
    eligibleForGpuStage,
    fullSource,
    gpuRestoreNonce,
    sourceNatural.h,
    sourceNatural.w,
    viewRef,
    viewportMetricsRef,
    viewportRef,
  ]);

  useLayoutEffect(() => {
    if (!gpuStageActive) return;
    const gpu = gpuControllerRef.current;
    const viewport = viewportRef.current;
    if (!gpu || !viewport) return;
    const metrics = viewportMetricsRef.current;
    const vw = metrics?.width || viewport.clientWidth;
    const vh = metrics?.height || viewport.clientHeight;
    gpu.render({
      viewportWidth: vw,
      viewportHeight: vh,
      scale: view.scale,
      panX: view.x,
      panY: view.y,
      displayTransform,
    });
  }, [
    displayTransform,
    gpuStageActive,
    view.scale,
    view.x,
    view.y,
    viewportMetricsRef,
    viewportRef,
  ]);

  // Keep exactly one <img> reading the full source. The previous middle layer
  // fetched the same `src` again, decoded it through ImageBitmap, rasterized
  // a PNG, and then kept a second full-resolution <img> alive. That reduced
  // the visual gap on some files but doubled source I/O and decode pressure on
  // the viewer's critical path. The ready thumbnail remains visible while
  // this single full image loads and is revealed only after naturalWidth > 0.

  useLayoutEffect(() => {
    const image = imageRef.current;
    if (image && image.naturalWidth > 0) {
      measureFromImage(image);
      notifyPresentationReady();
    }
  }, [display.layer, fullLayerDecoded, measureFromImage, notifyPresentationReady]);

  useEffect(() => {
    if (keyboardShortcutsDisabled) return;
    const onShortcutInput = (input: ShortcutEventLike, event: KeyboardEvent | MouseEvent) => {
      if (isTypingTarget(event.target)) return;
      // The numpad decimal key is the viewer-wide fit command.  Chromium
      // normally reports NumpadDecimal; Windows/IME paths may expose the
      // legacy Decimal value instead.
      const numpadDecimalOk = isViewerFitShortcut(input);
      const spaceOk = input.kind !== "mouse"
        && fitKeybinds === "space-and-f"
        && input.key === " ";
      const fitOk = numpadDecimalOk || spaceOk;
      if (!fitOk) return;
      event.preventDefault();
      event.stopPropagation();
      fitToWindow();
    };
    return listenForShortcutInputs(window, onShortcutInput, true);
  }, [fitKeybinds, fitToWindow, keyboardShortcutsDisabled]);

  // The range must describe the same scale domain as wheel/keyboard zoom.
  // Using `fitScale * 4` made the slider stop early for small images while
  // the wheel continued to the viewer's real 8× ceiling.
  const sliderMin = VIEWER_MIN_SCALE;
  const sliderMax = VIEWER_MAX_SCALE;
  const mediaStyle = resolveViewerFittedMediaStyle({
    naturalWidth: sourceNatural.w,
    naturalHeight: sourceNatural.h,
    scale: view.scale,
    fitScale,
    x: view.x,
    y: view.y,
    quarterTurns: displayTransform.quarterTurns,
    transformCss: viewerDisplayTransformCss(displayTransform),
  });
  const hasPlaceholder = Boolean(placeholderSrc);
  const placeholderHidden = hasFullUpgrade && fullLayerDecoded;
  const directSrc = display.displayUrl ?? src;

  return (
    <>
      <div
        className="preview-image-viewport is-pannable"
        data-viewer-layer={display.layer}
        data-viewer-upgrading={display.upgrading ? "true" : "false"}
        data-viewer-gpu-stage={gpuStageActive ? "active" : undefined}
        ref={viewportRef}
        {...viewportPointerHandlers}
      >
        {imageError ? (
          <div
            aria-label={`${t("preview.viewerFailureDamaged")}: ${alt}`}
            className="preview-image-error"
            role="alert"
          >
            <Icon name="broken-file" size={42} />
            <strong>{t("preview.viewerFailureDamaged")}</strong>
            <span className="preview-image-error-name">{alt}</span>
            <ViewerFailureDetails errorCode="IMAGE_DECODE_FAILED" />
          </div>
        ) : hasPlaceholder ? (
          <>
            <img
              alt={placeholderHidden ? "" : alt}
              aria-hidden={placeholderHidden ? true : undefined}
              className={`preview-image preview-image-placeholder${placeholderHidden ? " is-hidden" : ""}`}
              crossOrigin={
                !hasFullUpgrade && placeholderSrc?.startsWith("serpent://source/")
                  ? "anonymous"
                  : undefined
              }
              draggable={false}
              key="placeholder"
              onError={() => {
                if (!hasFullUpgrade && !isResolvingOriginal) {
                  handleImageError();
                }
              }}
              onLoad={(event) => {
                setImageError(false);
                if (hasFullUpgrade) {
                  if (fullLayerDecoded || rasterRef.current?.decoded) return;
                  measureFromImage(event.currentTarget);
                  // The placeholder is already a valid presentation for a
                  // preloading viewer; it must not set the full-source latch.
                  notifyPresentationReady();
                } else {
                  promoteDecodedImage(event.currentTarget, paintSrc);
                }
              }}
              ref={(node) => {
                if (!hasFullUpgrade || !fullLayerDecoded) {
                  imageRef.current = node;
                }
                if (!hasFullUpgrade) {
                  fullImageRef.current = node;
                }
              }}
              src={placeholderSrc}
              style={placeholderHidden ? undefined : mediaStyle}
            />
            {hasFullUpgrade && !imageTab ? (
              <img
                alt={fullLayerDecoded ? alt : ""}
                aria-hidden={!fullLayerDecoded ? true : undefined}
                className={`preview-image preview-image-full${fullLayerDecoded ? " is-visible" : " is-hidden"}${gpuStageActive ? " is-gpu-backed" : ""}`}
                crossOrigin={serpentCorsMode(fullSource)}
                decoding="async"
                draggable={false}
                key="full"
                onError={handleImageError}
                onLoad={(event) => {
                  setImageError(false);
                  promoteDecodedImage(event.currentTarget, fullSource);
                }}
                ref={(node) => {
                  fullImageRef.current = node;
                  if (fullLayerDecoded) {
                    imageRef.current = node;
                  }
                }}
                src={fullSource}
                style={mediaStyle}
              />
            ) : null}
          </>
        ) : imageTab ? null : (
          <img
            alt={alt}
            className={`preview-image${gpuStageActive ? " is-gpu-backed" : ""}`}
            crossOrigin={serpentCorsMode(directSrc)}
            draggable={false}
            key="direct"
            onError={handleImageError}
            onLoad={(event) => {
              setImageError(false);
              promoteDecodedImage(event.currentTarget, paintSrc);
            }}
            ref={(node) => {
              imageRef.current = node;
              fullImageRef.current = node;
            }}
            src={directSrc}
            style={mediaStyle}
          />
        )}
        {imageTab && !imageError ? (
          <ViewerTabRaster
            target={imageTab}
            src={fullSource}
            crossOrigin={serpentCorsMode(fullSource)}
            alt={alt}
            upgraded={hasFullUpgrade}
            decoded={fullLayerDecoded}
            gpuActive={gpuStageActive}
            useGpu={eligibleForGpuStage || gpuStageActive}
            rasterRef={rasterRef}
            imageRef={imageRef}
            fullImageRef={fullImageRef}
            gpuCanvasRef={gpuCanvasRef}
            gpuControllerRef={gpuControllerRef}
            style={mediaStyle}
            onLoad={promoteDecodedImage}
            onError={handleImageError}
          />
        ) : eligibleForGpuStage || gpuStageActive ? (
          <canvas
            aria-hidden="true"
            className={`preview-image-gpu-stage${gpuStageActive ? " is-active" : ""}`}
            ref={gpuCanvasRef}
          />
        ) : null}
        {liveUrl && isLivePlaying && !imageError && !preloadOnly ? (
          <video
            aria-label={t("preview.livePlaying")}
            className="preview-image live-photo-video"
            loop
            muted
            playsInline
            preload="auto"
            ref={liveVideoRef}
            src={liveUrl}
            style={mediaStyle ? { ...mediaStyle, objectFit: "contain" } : undefined}
          />
        ) : null}
      </div>
      {liveUrl && !imageError && !preloadOnly ? (
        <LivePhotoControlButton
          onControlDown={onLiveControlDown}
          playback={livePlayback}
          ref={liveControlRef}
          style={(() => {
            const metrics = viewportMetricsRef.current;
            const pos = resolveLivePhotoControlPosition({
              viewportWidth: metrics?.width ?? 0,
              viewportHeight: metrics?.height ?? 0,
              naturalWidth: sourceNatural.w,
              naturalHeight: sourceNatural.h,
              quarterTurns: displayTransform.quarterTurns,
              scale: view.scale,
              fitScale,
              panX: view.x,
              panY: view.y,
            });
            return { left: `${pos.left}px`, top: `${pos.top}px` };
          })()}
        />
      ) : null}
      {(isResolvingOriginal || (hasFullUpgrade && !fullLayerDecoded)) && !imageError && !preloadOnly ? (
        <div
          className="preview-proxy-status viewer-original-upgrade-status"
          role="status"
        >
          <span className="activity-pulse" aria-hidden />
          <span>{t("preview.previewing")}</span>
        </div>
      ) : null}
      {oneToOneActive && !fullDecoded && !imageError && !preloadOnly ? (
        <div
          className="preview-proxy-status viewer-one-to-one-preview-notice"
          role="status"
        >
          {t("preview.zoomOneToOnePreviewNotice")}
        </div>
      ) : null}
      <div
        className="preview-zoom-controls preview-chrome-fade is-approach-toolbar"
        aria-label={t("preview.imageZoom")}
      >
        {colorSpaceOptions && colorSpaceOptions.length > 1 && onColorSpaceChange ? (
          <label className="preview-color-space-control">
            <span>{t("preview.colorSpace")}</span>
            <Select
              appearance="inline"
              aria-label={t("preview.colorSpace")}
              onValueChange={onColorSpaceChange}
              options={colorSpaceOptions.map((option) => ({
                value: option.id,
                label: option.label,
              }))}
              value={colorSpaceValue}
            />
          </label>
        ) : null}
        <input
          aria-label={t("preview.imageZoom")}
          max={sliderMax}
          min={sliderMin}
          onChange={(event) => {
            const bounds = viewportRef.current?.getBoundingClientRect();
            if (!bounds) return;
            zoomAt(
              bounds.left + bounds.width / 2,
              bounds.top + bounds.height / 2,
              Number(event.target.value),
            );
          }}
          // Keep the range endpoint reachable. A 0.04 step from a 0.05
          // minimum lands on 7.97 when the user presses End, despite max=8.
          step={0.01}
          tabIndex={VIEWER_CHROME_TAB_INDEX}
          type="range"
          value={Math.min(sliderMax, Math.max(sliderMin, view.scale))}
        />
        {onEnableSpriteSheet && (
          <button
            onClick={onEnableSpriteSheet}
            tabIndex={VIEWER_CHROME_TAB_INDEX}
            type="button"
            {...iconActionAttrs(t("preview.enableSpriteSheet"))}
          >
            <Icon name="grid" size={14} />
          </button>
        )}
        {onRotateCounterClockwise && (
          <button
            onClick={onRotateCounterClockwise}
            tabIndex={VIEWER_CHROME_TAB_INDEX}
            type="button"
            {...iconActionAttrs(t("preview.rotateCounterClockwise"))}
          >
            <Icon name="rotate-ccw" size={14} />
          </button>
        )}
        {onRotate && (
          <button
            onClick={onRotate}
            tabIndex={VIEWER_CHROME_TAB_INDEX}
            type="button"
            {...iconActionAttrs(t("preview.rotateClockwise"))}
          >
            <Icon name="rotate-cw" size={14} />
          </button>
        )}
        <button
          onClick={fitToWindow}
          tabIndex={VIEWER_CHROME_TAB_INDEX}
          type="button"
          {...iconActionAttrs(t("preview.fitWindow"))}
        >
          <Icon name="fit-window" size={14} />
        </button>
        {onFullscreen && (
          <button
            onClick={onFullscreen}
            tabIndex={VIEWER_CHROME_TAB_INDEX}
            type="button"
            {...iconActionAttrs(
              isFullscreen
                ? t("preview.exitFullscreen")
                : t("preview.fullscreen"),
            )}
          >
            <Icon
              name={isFullscreen ? "fullscreen-exit" : "fullscreen"}
              size={14}
            />
          </button>
        )}
      </div>
    </>
  );
});
