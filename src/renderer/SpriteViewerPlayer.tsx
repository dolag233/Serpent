import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";

import type { SpriteSheetMetadata } from "../shared/asset-types";
import type { SerpentShellApi } from "../shared/external-url";
import type { ViewerVideoShortcutAction } from "../shared/viewer-video-shortcuts";
import type { ShortcutEventLike } from "../shared/shortcut-resolution";
import { Icon } from "./Icons";
import { iconActionAttrs } from "./icon-action-attrs";
import { useEscapeLayer } from "./escape-layer-stack";
import { useT } from "./i18n";
import { VideoPlaybackRateSelect } from "./VideoPlaybackRateSelect";
import { listenForShortcutInputs } from "./shortcut-runtime";
import { hasActiveModalDialog } from "./use-dialog-focus-trap";
import { useViewerZoomPan } from "./use-viewer-zoom-pan";
import {
  IDENTITY_VIEWER_DISPLAY_TRANSFORM,
  viewerDisplaySize,
  viewerDisplayTransformCss,
  type ViewerDisplayTransform,
} from "./viewer-display-transform";
import { resolveViewerFittedMediaStyle } from "./viewer-fit";
import { shouldHandleViewerFitKeyboardEvent } from "./viewer-fit-shortcut";
import { VIEWER_CHROME_TAB_INDEX } from "./viewer-focus-policy";
import {
  clampScrubTime,
  formatVideoClockTime,
  isTypingKeyboardTarget,
  matchVideoPlaybackRateKey,
  matchVideoPlaybackSeekKey,
  scrubRatioFromClientX,
  shouldHandleVideoSpaceKey,
  stepVideoPlaybackRate,
  videoSeekDeltaSeconds,
  type VideoPlaybackRate,
  type ViewerPlaybackHandle,
} from "./video-player-controls";
import {
  ViewerPositionReadout,
  useViewerPositionMode,
  type ViewerPositionMode,
} from "./viewer-position-readout";
import { loadVideoSeekJumpPreferences } from "./video-seek-jump-preferences";
import {
  computeSpriteFrameRect,
  detectSpriteSheetLayout,
  normalizeSpriteSheetInput,
  SPRITE_SHEET_LIMITS,
  spriteAdjacentFrameIndex,
  spriteFrameIndexAtTime,
  spriteTimeAtFrameStart,
  spriteTimelineDurationMs,
} from "./sprite-sheet-playback";

type RendererWindow = Window & {
  serpent?: { shell?: SerpentShellApi };
};

export type SpriteViewerViewMode = "animated" | "sheet";

export type SpriteViewerPlayerProps = {
  alt: string;
  assetId: string;
  autoPlay?: boolean;
  displayTransform?: ViewerDisplayTransform;
  fitRequestToken?: number;
  isFullscreen?: boolean;
  keyboardShortcutsDisabled?: boolean;
  onFullscreen?: () => void;
  onPresentationReady?: () => void;
  onRotate?: () => void;
  onRotateCounterClockwise?: () => void;
  onSwipeNext?: () => void;
  onSwipePrevious?: () => void;
  onUpdateSpriteSheet?: (spriteSheet: SpriteSheetMetadata | null) => void;
  onUserActivity?: () => void;
  playbackHandleRef?: RefObject<ViewerPlaybackHandle | null>;
  positionMode?: ViewerPositionMode;
  onPositionModeChange?: (mode: ViewerPositionMode) => void;
  sprite: SpriteSheetMetadata;
  src: string;
};

/**
 * Full-screen/modal viewer for Sprite Sheet (flipbook) assets.
 * Supports switching between animated flipbook playback and the original sheet
 * with toggleable grid divider lines (`分割线`), full video playback shortcuts,
 * and a compact icon-triggered parameter popover.
 */
export function SpriteViewerPlayer({
  alt,
  assetId,
  autoPlay = true,
  displayTransform = IDENTITY_VIEWER_DISPLAY_TRANSFORM,
  fitRequestToken,
  isFullscreen,
  keyboardShortcutsDisabled = false,
  onFullscreen,
  onPresentationReady,
  onRotate,
  onRotateCounterClockwise,
  onSwipeNext,
  onSwipePrevious,
  onUpdateSpriteSheet,
  onUserActivity,
  playbackHandleRef,
  positionMode: positionModeOverride,
  onPositionModeChange,
  sprite,
  src,
}: SpriteViewerPlayerProps) {
  const t = useT();
  const [positionMode, togglePositionMode] = useViewerPositionMode(
    "frame",
    positionModeOverride,
    onPositionModeChange,
  );
  const [viewMode, setViewMode] = useState<SpriteViewerViewMode>("animated");
  const [showGrid, setShowGrid] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [playing, setPlaying] = useState(autoPlay);
  const [playbackRate, setPlaybackRate] = useState<VideoPlaybackRate>(1);
  const [frameIndex, setFrameIndex] = useState(0);
  const [scrubRatio, setScrubRatio] = useState<number | null>(null);
  const [imageSize, setImageSize] = useState({ w: 0, h: 0 });
  const [detecting, setDetecting] = useState(false);

  const [draft, setDraft] = useState({
    rows: String(sprite.rows),
    cols: String(sprite.cols),
    frameCount: String(sprite.frameCount),
    fps: String(sprite.fps),
  });
  const spriteSyncKey = `${sprite.rows}:${sprite.cols}:${sprite.frameCount}:${sprite.fps}`;
  const [trackedSpriteKey, setTrackedSpriteKey] = useState(spriteSyncKey);
  const sourceKey = `${assetId}:${src}`;
  const [trackedSourceKey, setTrackedSourceKey] = useState(sourceKey);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const settingsHostRef = useRef<HTMLDivElement | null>(null);
  const playingRef = useRef(playing);
  const playbackRateRef = useRef<VideoPlaybackRate>(playbackRate);
  const spriteRef = useRef(sprite);
  const timeRef = useRef(0);
  const indexRef = useRef(0);
  const scrubbingRef = useRef(false);
  const scrubbingPointerId = useRef<number | null>(null);
  const presentationReadyRef = useRef(onPresentationReady);
  const onUserActivityRef = useRef(onUserActivity);

  if (trackedSourceKey !== sourceKey) {
    setTrackedSourceKey(sourceKey);
    setViewMode("animated");
    setShowGrid(true);
    setSettingsOpen(false);
    setPlaying(autoPlay);
    setFrameIndex(0);
    setScrubRatio(null);
    setImageSize({ w: 0, h: 0 });
  }

  if (trackedSpriteKey !== spriteSyncKey) {
    setTrackedSpriteKey(spriteSyncKey);
    setDraft({
      rows: String(sprite.rows),
      cols: String(sprite.cols),
      frameCount: String(sprite.frameCount),
      fps: String(sprite.fps),
    });
    setFrameIndex((current) =>
      Math.min(Math.max(0, sprite.frameCount - 1), current),
    );
  }

  useEffect(() => {
    spriteRef.current = sprite;
    const clampedIndex = Math.min(Math.max(0, sprite.frameCount - 1), indexRef.current);
    indexRef.current = clampedIndex;
    timeRef.current = spriteTimeAtFrameStart(sprite, clampedIndex);
  }, [sprite]);

  useEffect(() => {
    timeRef.current = 0;
    indexRef.current = 0;
  }, [assetId, src]);

  useEffect(() => {
    playingRef.current = playing;
    playbackRateRef.current = playbackRate;
    presentationReadyRef.current = onPresentationReady;
    onUserActivityRef.current = onUserActivity;
  }, [onPresentationReady, onUserActivity, playbackRate, playing]);

  useEscapeLayer(settingsOpen, "popover", () => {
    setSettingsOpen(false);
  });

  // Dismiss parameter popover when clicking outside.
  useEffect(() => {
    if (!settingsOpen) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      const host = settingsHostRef.current;
      if (host && event.target instanceof Node && !host.contains(event.target)) {
        setSettingsOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [settingsOpen]);

  const {
    fitScale,
    fitToWindow,
    measureAndFit,
    view,
    viewportPointerHandlers,
    viewportRef,
  } = useViewerZoomPan({
    keyboardShortcutsDisabled,
    onSwipeNext,
    onSwipePrevious,
  });

  // Load decoded HTMLImageElement so we can paint cropped flipbook frames onto canvas.
  useEffect(() => {
    let cancelled = false;
    imageRef.current = null;
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.decoding = "async";
    const onReady = () => {
      if (cancelled || img.naturalWidth <= 0 || img.naturalHeight <= 0) return;
      imageRef.current = img;
      setImageSize({ w: img.naturalWidth, h: img.naturalHeight });
      presentationReadyRef.current?.();
    };
    img.addEventListener("load", onReady, { once: true });
    img.src = src;
    if (img.complete && img.naturalWidth > 0) {
      onReady();
    }
    return () => {
      cancelled = true;
      img.removeEventListener("load", onReady);
    };
  }, [src]);

  const paintFrame = useCallback((index: number, currentSprite: SpriteSheetMetadata) => {
    const img = imageRef.current;
    const canvas = canvasRef.current;
    if (!img || !canvas || img.naturalWidth <= 0 || img.naturalHeight <= 0) return;
    const rect = computeSpriteFrameRect(
      img.naturalWidth,
      img.naturalHeight,
      currentSprite,
      index,
    );
    const dw = Math.max(1, Math.round(rect.sw));
    const dh = Math.max(1, Math.round(rect.sh));
    if (canvas.width !== dw || canvas.height !== dh) {
      canvas.width = dw;
      canvas.height = dh;
    }
    const context = canvas.getContext("2d");
    if (!context) return;
    context.clearRect(0, 0, dw, dh);
    context.drawImage(img, rect.sx, rect.sy, rect.sw, rect.sh, 0, 0, dw, dh);
  }, []);

  // Repaint current animated frame whenever image, sprite config, mode, or paused scrub updates.
  useEffect(() => {
    if (viewMode !== "animated" || imageSize.w <= 0 || imageSize.h <= 0) return;
    paintFrame(frameIndex, sprite);
  }, [frameIndex, imageSize.h, imageSize.w, paintFrame, sprite, viewMode]);

  const seekToFrame = useCallback((nextIndex: number) => {
    const active = spriteRef.current;
    const clamped = Math.min(Math.max(0, active.frameCount - 1), Math.max(0, nextIndex));
    indexRef.current = clamped;
    timeRef.current = spriteTimeAtFrameStart(active, clamped);
    setFrameIndex(clamped);
    paintFrame(clamped, active);
  }, [paintFrame]);

  const seekToMs = useCallback((timeMs: number) => {
    const active = spriteRef.current;
    const durationMs = spriteTimelineDurationMs(active);
    const clampedMs = Math.min(durationMs, Math.max(0, timeMs));
    timeRef.current = clampedMs;
    const nextIndex = spriteFrameIndexAtTime(active, clampedMs);
    indexRef.current = nextIndex;
    setFrameIndex(nextIndex);
    paintFrame(nextIndex, active);
  }, [paintFrame]);

  const seekByConfiguredJump = useCallback((direction: 1 | -1) => {
    onUserActivityRef.current?.();
    setViewMode("animated");
    const durationSeconds = spriteTimelineDurationMs(spriteRef.current) / 1000;
    const nextSeconds = clampScrubTime(
      timeRef.current / 1000 +
        videoSeekDeltaSeconds(
          { kind: "skip", direction },
          undefined,
          loadVideoSeekJumpPreferences(),
          durationSeconds,
        ),
      durationSeconds,
    );
    seekToMs(nextSeconds * 1000);
  }, [seekToMs]);

  const stepFrame = useCallback((direction: 1 | -1) => {
    onUserActivityRef.current?.();
    setViewMode("animated");
    setPlaying(false);
    const active = spriteRef.current;
    const next = spriteAdjacentFrameIndex(indexRef.current, active.frameCount, direction);
    seekToFrame(next);
  }, [seekToFrame]);

  const seekToRatio = useCallback((ratio: number) => {
    const active = spriteRef.current;
    const duration = spriteTimelineDurationMs(active);
    const ms = Math.max(0, Math.min(1, ratio)) * duration;
    timeRef.current = ms;
    const next = spriteFrameIndexAtTime(active, ms);
    indexRef.current = next;
    setFrameIndex(next);
    paintFrame(next, active);
  }, [paintFrame]);

  const togglePlayback = useCallback(() => {
    onUserActivityRef.current?.();
    if (viewMode === "sheet") {
      setViewMode("animated");
      setPlaying(true);
      return;
    }
    setPlaying((current) => !current);
  }, [viewMode]);

  const applyPlaybackRate = useCallback((rate: VideoPlaybackRate) => {
    playbackRateRef.current = rate;
    setPlaybackRate(rate);
  }, []);

  // Playback loop (animated mode only).
  useEffect(() => {
    if (!playing || viewMode !== "animated" || imageSize.w <= 0 || imageSize.h <= 0) {
      return undefined;
    }
    let rafId = 0;
    let lastNow = performance.now();
    const tick = (now: number) => {
      const deltaMs = Math.max(0, now - lastNow);
      lastNow = now;
      if (!scrubbingRef.current) {
        const active = spriteRef.current;
        const durationMs = spriteTimelineDurationMs(active);
        if (durationMs > 0) {
          timeRef.current = (timeRef.current + deltaMs * playbackRateRef.current) % durationMs;
          const nextIndex = spriteFrameIndexAtTime(active, timeRef.current);
          if (nextIndex !== indexRef.current) {
            indexRef.current = nextIndex;
            setFrameIndex(nextIndex);
            paintFrame(nextIndex, active);
          }
        }
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [imageSize.h, imageSize.w, paintFrame, playing, viewMode]);

  // Compute active media natural size based on view mode.
  const activeNatural = useMemo(() => {
    if (imageSize.w <= 0 || imageSize.h <= 0) return { w: 0, h: 0 };
    if (viewMode === "sheet") return imageSize;
    return {
      w: Math.max(1, Math.round(imageSize.w / sprite.cols)),
      h: Math.max(1, Math.round(imageSize.h / sprite.rows)),
    };
  }, [imageSize, sprite.cols, sprite.rows, viewMode]);

  useEffect(() => {
    if (activeNatural.w <= 0 || activeNatural.h <= 0) return;
    const display = viewerDisplaySize(
      activeNatural.w,
      activeNatural.h,
      displayTransform.quarterTurns,
    );
    measureAndFit("reset", { w: display.width, h: display.height });
  }, [activeNatural.h, activeNatural.w, displayTransform.quarterTurns, measureAndFit]);

  useEffect(() => {
    if (fitRequestToken === undefined) return;
    fitToWindow();
  }, [fitRequestToken, fitToWindow]);

  useEffect(() => {
    if (!playbackHandleRef) return;
    playbackHandleRef.current = {
      stepRate(direction) {
        applyPlaybackRate(stepVideoPlaybackRate(playbackRateRef.current, direction));
      },
      seekBy(direction, unit) {
        setViewMode("animated");
        const durationSeconds = spriteTimelineDurationMs(spriteRef.current) / 1000;
        const stored = loadVideoSeekJumpPreferences();
        const nextSeconds = clampScrubTime(
          timeRef.current / 1000 +
            videoSeekDeltaSeconds(
              { kind: "skip", direction },
              undefined,
              { ...stored, mode: unit },
              durationSeconds,
            ),
          durationSeconds,
        );
        seekToMs(nextSeconds * 1000);
      },
      stepFrame(direction) {
        stepFrame(direction);
      },
    };
    return () => {
      playbackHandleRef.current = null;
    };
  }, [applyPlaybackRate, playbackHandleRef, seekToMs, stepFrame]);

  // Keyboard shortcuts matching GifViewerPlayer / VideoPlayerControls.
  useEffect(() => {
    if (keyboardShortcutsDisabled) return;
    const onShortcutInput = (shortcutInput: ShortcutEventLike, event: KeyboardEvent | MouseEvent) => {
      if (hasActiveModalDialog()) return;
      const input = { ...shortcutInput, target: event.target };
      if (shouldHandleViewerFitKeyboardEvent(input, { modalOpen: false })) {
        event.preventDefault();
        event.stopPropagation();
        fitToWindow();
        return;
      }
      if (shouldHandleVideoSpaceKey(input)) {
        event.preventDefault();
        event.stopPropagation();
        togglePlayback();
        return;
      }
      const action = matchVideoPlaybackSeekKey(input);
      if (action) {
        event.preventDefault();
        event.stopPropagation();
        if (action.kind === "frame") {
          stepFrame(action.direction);
          return;
        }
        seekByConfiguredJump(action.direction);
        return;
      }
      const rateStep = matchVideoPlaybackRateKey(input);
      if (!rateStep) return;
      event.preventDefault();
      event.stopPropagation();
      applyPlaybackRate(stepVideoPlaybackRate(playbackRateRef.current, rateStep));
    };
    return listenForShortcutInputs(window, onShortcutInput, true);
  }, [
    applyPlaybackRate,
    fitToWindow,
    keyboardShortcutsDisabled,
    seekByConfiguredJump,
    stepFrame,
    togglePlayback,
  ]);

  // Main-process accelerator capture for viewer.video shortcuts (D/F/Ctrl+Arrow/X/C/Space).
  useEffect(() => {
    if (keyboardShortcutsDisabled) return;
    const shell = (window as RendererWindow).serpent?.shell;
    if (!shell?.setViewerVideoShortcutsActive || !shell.onViewerVideoShortcut) {
      return;
    }
    const syncArmed = () => {
      const typing = isTypingKeyboardTarget(document.activeElement);
      shell.setViewerVideoShortcutsActive(
        !typing && !hasActiveModalDialog(),
        "viewer.video",
      );
    };
    shell.setViewerVideoShortcutsActive(true, "viewer.video");
    syncArmed();
    document.addEventListener("focusin", syncArmed, true);
    document.addEventListener("focusout", syncArmed, true);
    window.addEventListener("keyup", syncArmed, true);
    const applyMainAction = (action: ViewerVideoShortcutAction) => {
      if (isTypingKeyboardTarget(document.activeElement)) return;
      if (hasActiveModalDialog()) return;
      onUserActivityRef.current?.();
      if (action === "play-pause") {
        togglePlayback();
        return;
      }
      if (action === "frame-prev") {
        stepFrame(-1);
        return;
      }
      if (action === "frame-next") {
        stepFrame(1);
        return;
      }
      if (action === "seek-back" || action === "seek-forward") {
        seekByConfiguredJump(action === "seek-back" ? -1 : 1);
        return;
      }
      applyPlaybackRate(
        stepVideoPlaybackRate(
          playbackRateRef.current,
          action === "rate-slower" ? "slower" : "faster",
        ),
      );
    };
    const unsubscribe = shell.onViewerVideoShortcut(applyMainAction);
    return () => {
      shell.setViewerVideoShortcutsActive(false);
      document.removeEventListener("focusin", syncArmed, true);
      document.removeEventListener("focusout", syncArmed, true);
      window.removeEventListener("keyup", syncArmed, true);
      unsubscribe();
    };
  }, [
    applyPlaybackRate,
    keyboardShortcutsDisabled,
    seekByConfiguredJump,
    stepFrame,
    togglePlayback,
  ]);

  const commitDraft = () => {
    if (!onUpdateSpriteSheet) return;
    const rawRows = Number.parseInt(draft.rows, 10);
    const rawCols = Number.parseInt(draft.cols, 10);
    const rawFrames = Number.parseInt(draft.frameCount, 10);
    const rawFps = Number.parseInt(draft.fps, 10);
    const nextRows = Number.isFinite(rawRows) ? rawRows : sprite.rows;
    const nextCols = Number.isFinite(rawCols) ? rawCols : sprite.cols;
    const wasFullGrid = sprite.frameCount === sprite.rows * sprite.cols;
    const next = normalizeSpriteSheetInput({
      rows: nextRows,
      cols: nextCols,
      frameCount:
        (nextRows !== sprite.rows || nextCols !== sprite.cols)
        && wasFullGrid
        && rawFrames === sprite.frameCount
          ? nextRows * nextCols
          : Number.isFinite(rawFrames)
            ? rawFrames
            : sprite.frameCount,
      fps: Number.isFinite(rawFps) ? rawFps : sprite.fps,
    });
    setDraft({
      rows: String(next.rows),
      cols: String(next.cols),
      frameCount: String(next.frameCount),
      fps: String(next.fps),
    });
    if (
      next.rows !== sprite.rows
      || next.cols !== sprite.cols
      || next.frameCount !== sprite.frameCount
      || next.fps !== sprite.fps
    ) {
      onUpdateSpriteSheet(next);
    }
  };

  const handleAutoDetect = () => {
    const img = imageRef.current;
    if (!img || img.naturalWidth <= 0 || img.naturalHeight <= 0 || !onUpdateSpriteSheet || detecting) {
      return;
    }
    setDetecting(true);
    try {
      const sampleCanvas = document.createElement("canvas");
      const maxDim = 512;
      const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
      const sw = Math.max(1, Math.round(img.naturalWidth * scale));
      const sh = Math.max(1, Math.round(img.naturalHeight * scale));
      sampleCanvas.width = sw;
      sampleCanvas.height = sh;
      const ctx = sampleCanvas.getContext("2d", { willReadFrequently: true });
      if (ctx) {
        ctx.drawImage(img, 0, 0, sw, sh);
        const data = ctx.getImageData(0, 0, sw, sh);
        const detected = detectSpriteSheetLayout(
          data.data,
          sw,
          sh,
          {
            fileName: alt,
            originalWidth: img.naturalWidth,
            originalHeight: img.naturalHeight,
            defaultFps: sprite.fps,
          },
        );
        onUpdateSpriteSheet(detected);
      }
    } finally {
      setDetecting(false);
    }
  };

  const canvasStyle = resolveViewerFittedMediaStyle({
    naturalWidth: activeNatural.w,
    naturalHeight: activeNatural.h,
    scale: view.scale,
    fitScale: fitScale ?? 0,
    x: view.x,
    y: view.y,
    quarterTurns: displayTransform.quarterTurns,
    transformCss: viewerDisplayTransformCss(displayTransform),
  });

  // For Original Sheet (`原图`) mode, keep explicit natural * scale pixel dimensions
  // so neither the wrapper div nor its SVG grid overlay ever stretches to the viewport ratio.
  const effectiveSheetScale = view.scale > 0 ? view.scale : (fitScale ?? 0);
  const sheetLayerStyle =
    activeNatural.w > 0 && activeNatural.h > 0 && effectiveSheetScale > 0
      ? {
          width: activeNatural.w * effectiveSheetScale,
          height: activeNatural.h * effectiveSheetScale,
          maxWidth: "none" as const,
          maxHeight: "none" as const,
          transform: `translate(${view.x}px, ${view.y}px) ${viewerDisplayTransformCss(displayTransform)}`,
          transformOrigin: "center center",
        }
      : undefined;

  const displayRatio =
    scrubRatio ??
    (sprite.frameCount > 1 ? frameIndex / (sprite.frameCount - 1) : 0);

  const ratioFromPointer = (clientX: number): number => {
    const track = trackRef.current;
    if (!track) return 0;
    const rect = track.getBoundingClientRect();
    return scrubRatioFromClientX(clientX, { left: rect.left, width: rect.width });
  };

  const unusedCells = useMemo(() => {
    if (viewMode !== "sheet" || !showGrid || imageSize.w <= 0 || imageSize.h <= 0) {
      return [];
    }
    const cellW = imageSize.w / sprite.cols;
    const cellH = imageSize.h / sprite.rows;
    const cells: Array<{ key: string; x: number; y: number; w: number; h: number }> = [];
    const total = sprite.rows * sprite.cols;
    for (let i = sprite.frameCount; i < total; i++) {
      const col = i % sprite.cols;
      const row = Math.floor(i / sprite.cols);
      cells.push({
        key: `${row}-${col}`,
        x: col * cellW,
        y: row * cellH,
        w: cellW,
        h: cellH,
      });
    }
    return cells;
  }, [imageSize.h, imageSize.w, showGrid, sprite.cols, sprite.frameCount, sprite.rows, viewMode]);

  return (
    <div className="preview-video-stage">
      <div
        className="preview-video-viewport is-pannable"
        ref={viewportRef}
        {...viewportPointerHandlers}
      >
        {viewMode === "animated" ? (
          <canvas
            aria-label={alt}
            className="preview-video"
            ref={canvasRef}
            style={canvasStyle}
          />
        ) : imageSize.w > 0 && imageSize.h > 0 ? (
          <div
            className="sprite-viewer-sheet-layer"
            style={sheetLayerStyle}
          >
            <img
              alt={alt}
              className="sprite-viewer-sheet-image"
              draggable={false}
              src={src}
            />
            {showGrid ? (
              <svg
                aria-hidden="true"
                className="sprite-viewer-grid-overlay"
                preserveAspectRatio="none"
                viewBox={`0 0 ${imageSize.w} ${imageSize.h}`}
              >
                {unusedCells.map((cell) => (
                  <rect
                    className="sprite-viewer-grid-unused"
                    height={cell.h}
                    key={cell.key}
                    width={cell.w}
                    x={cell.x}
                    y={cell.y}
                  />
                ))}
                <rect
                  className="sprite-viewer-grid-border"
                  height={imageSize.h}
                  strokeWidth={1}
                  vectorEffect="non-scaling-stroke"
                  width={imageSize.w}
                  x={0}
                  y={0}
                />
                {Array.from({ length: Math.max(0, sprite.cols - 1) }, (_, idx) => {
                  const x = ((idx + 1) / sprite.cols) * imageSize.w;
                  return (
                    <line
                      className="sprite-viewer-grid-line"
                      key={`v-${idx}`}
                      strokeWidth={1}
                      vectorEffect="non-scaling-stroke"
                      x1={x}
                      x2={x}
                      y1={0}
                      y2={imageSize.h}
                    />
                  );
                })}
                {Array.from({ length: Math.max(0, sprite.rows - 1) }, (_, idx) => {
                  const y = ((idx + 1) / sprite.rows) * imageSize.h;
                  return (
                    <line
                      className="sprite-viewer-grid-line"
                      key={`h-${idx}`}
                      strokeWidth={1}
                      vectorEffect="non-scaling-stroke"
                      x1={0}
                      x2={imageSize.w}
                      y1={y}
                      y2={y}
                    />
                  );
                })}
              </svg>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className="preview-video-controls preview-chrome-fade is-drawer sprite-viewer-controls">
        <div className="sprite-viewer-segmented" role="group">
          <button
            aria-pressed={viewMode === "animated"}
            className={`sprite-viewer-seg-btn${viewMode === "animated" ? " is-active" : ""}`}
            onClick={() => {
              onUserActivity?.();
              setViewMode("animated");
            }}
            tabIndex={VIEWER_CHROME_TAB_INDEX}
            type="button"
          >
            {t("preview.spriteModeAnimated")}
          </button>
          <button
            aria-pressed={viewMode === "sheet"}
            className={`sprite-viewer-seg-btn${viewMode === "sheet" ? " is-active" : ""}`}
            onClick={() => {
              onUserActivity?.();
              setViewMode("sheet");
            }}
            tabIndex={VIEWER_CHROME_TAB_INDEX}
            type="button"
          >
            {t("preview.spriteModeSheet")}
          </button>
        </div>

        {viewMode === "animated" ? (
          <>
            <button
              className="preview-video-fit"
              onClick={() => stepFrame(-1)}
              tabIndex={VIEWER_CHROME_TAB_INDEX}
              type="button"
              {...iconActionAttrs(t("preview.spritePrevFrame"))}
            >
              <Icon name="chevron-left" size={14} />
            </button>
            <button
              className="preview-video-playpause"
              onClick={togglePlayback}
              tabIndex={VIEWER_CHROME_TAB_INDEX}
              type="button"
              {...iconActionAttrs(
                playing ? t("preview.videoPause") : t("preview.videoPlay"),
              )}
            >
              <span aria-hidden="true">{playing ? "❚❚" : "▶"}</span>
            </button>
            <button
              className="preview-video-fit"
              onClick={() => stepFrame(1)}
              tabIndex={VIEWER_CHROME_TAB_INDEX}
              type="button"
              {...iconActionAttrs(t("preview.spriteNextFrame"))}
            >
              <Icon name="chevron-right" size={14} />
            </button>

            <ViewerPositionReadout
              frameLabel={`${frameIndex + 1}/${sprite.frameCount}`}
              mode={positionMode}
              onToggle={togglePositionMode}
              timeLabel={`${formatVideoClockTime(frameIndex / sprite.fps)} / ${formatVideoClockTime(sprite.frameCount / sprite.fps)} · ${sprite.fps} FPS`}
            />

            <div
              aria-label={t("preview.spriteScrubAria")}
              aria-valuemax={sprite.frameCount}
              aria-valuemin={1}
              aria-valuenow={frameIndex + 1}
              className="preview-video-track"
              onKeyDown={(event) => {
                if (event.key === "ArrowLeft") {
                  event.preventDefault();
                  stepFrame(-1);
                } else if (event.key === "ArrowRight") {
                  event.preventDefault();
                  stepFrame(1);
                } else if (event.key === "Home") {
                  event.preventDefault();
                  seekToFrame(0);
                } else if (event.key === "End") {
                  event.preventDefault();
                  seekToFrame(sprite.frameCount - 1);
                }
              }}
              onPointerDown={(event) => {
                event.preventDefault();
                event.currentTarget.focus();
                scrubbingPointerId.current = event.pointerId;
                scrubbingRef.current = true;
                event.currentTarget.setPointerCapture(event.pointerId);
                const ratio = ratioFromPointer(event.clientX);
                setScrubRatio(ratio);
                seekToRatio(ratio);
              }}
              onPointerMove={(event) => {
                if (scrubbingPointerId.current !== event.pointerId) return;
                const ratio = ratioFromPointer(event.clientX);
                setScrubRatio(ratio);
                seekToRatio(ratio);
              }}
              onPointerUp={(event) => {
                if (scrubbingPointerId.current !== event.pointerId) return;
                scrubbingPointerId.current = null;
                scrubbingRef.current = false;
                const ratio = ratioFromPointer(event.clientX);
                setScrubRatio(null);
                seekToRatio(ratio);
                if (event.currentTarget.hasPointerCapture(event.pointerId)) {
                  event.currentTarget.releasePointerCapture(event.pointerId);
                }
              }}
              onPointerCancel={(event) => {
                if (scrubbingPointerId.current !== event.pointerId) return;
                scrubbingPointerId.current = null;
                scrubbingRef.current = false;
                setScrubRatio(null);
              }}
              ref={trackRef}
              role="slider"
              tabIndex={VIEWER_CHROME_TAB_INDEX}
            >
              <div
                className="preview-video-track-fill"
                style={{ width: `${displayRatio * 100}%` }}
              />
              <div
                className="preview-video-track-thumb"
                style={{ left: `${displayRatio * 100}%` }}
              />
            </div>

            <VideoPlaybackRateSelect
              onChange={applyPlaybackRate}
              onInteract={onUserActivity}
              value={playbackRate}
            />
          </>
        ) : (
          <div className="sprite-viewer-sheet-actions">
            <button
              aria-pressed={showGrid}
              className={`sprite-viewer-toggle-btn${showGrid ? " is-active" : ""}`}
              onClick={() => {
                onUserActivity?.();
                setShowGrid((prev) => !prev);
              }}
              tabIndex={VIEWER_CHROME_TAB_INDEX}
              type="button"
            >
              <Icon name="grid" size={13} />
              <span>{t("preview.spriteGridLines")}</span>
            </button>
          </div>
        )}

        {onUpdateSpriteSheet ? (
          <div className="sprite-viewer-settings-host" ref={settingsHostRef}>
            <button
              aria-expanded={settingsOpen}
              className={`preview-video-fit${settingsOpen ? " is-active" : ""}`}
              onClick={() => {
                onUserActivity?.();
                setSettingsOpen((open) => !open);
              }}
              tabIndex={VIEWER_CHROME_TAB_INDEX}
              type="button"
              {...iconActionAttrs(t("preview.spriteSettings"))}
            >
              <Icon name="sliders" size={14} />
            </button>

            {settingsOpen ? (
              <div
                aria-label={t("preview.spriteSettings")}
                className="ui-menu-surface sprite-viewer-settings-popover"
                role="group"
              >
                <div className="sprite-viewer-settings-grid">
                  {(
                    [
                      ["rows", t("inspector.spriteRows"), SPRITE_SHEET_LIMITS.minRows, SPRITE_SHEET_LIMITS.maxRows],
                      ["cols", t("inspector.spriteCols"), SPRITE_SHEET_LIMITS.minCols, SPRITE_SHEET_LIMITS.maxCols],
                      ["frameCount", t("inspector.spriteFrames"), SPRITE_SHEET_LIMITS.minFrameCount, SPRITE_SHEET_LIMITS.maxFrameCount],
                      ["fps", t("inspector.spriteFps"), SPRITE_SHEET_LIMITS.minFps, SPRITE_SHEET_LIMITS.maxFps],
                    ] as const
                  ).map(([field, label, min, max]) => (
                    <label className="sprite-viewer-settings-cell" key={field}>
                      <span className="sprite-viewer-settings-label">{label}</span>
                      <input
                        className="sprite-viewer-param-input"
                        inputMode="numeric"
                        max={max}
                        min={min}
                        onBlur={commitDraft}
                        onChange={(event) => {
                          const value = event.currentTarget.value;
                          setDraft((prev) => ({ ...prev, [field]: value }));
                        }}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            commitDraft();
                            event.currentTarget.blur();
                          }
                        }}
                        tabIndex={VIEWER_CHROME_TAB_INDEX}
                        type="number"
                        value={draft[field]}
                      />
                    </label>
                  ))}
                </div>
                <div className="sprite-viewer-settings-actions">
                  <button
                    className="inspector-sprite-btn"
                    disabled={detecting || imageSize.w <= 0}
                    onClick={() => {
                      onUserActivity?.();
                      handleAutoDetect();
                    }}
                    tabIndex={VIEWER_CHROME_TAB_INDEX}
                    type="button"
                  >
                    {t("preview.spriteAutoDetect")}
                  </button>
                  <button
                    className="inspector-sprite-btn"
                    onClick={() => {
                      onUserActivity?.();
                      setSettingsOpen(false);
                      onUpdateSpriteSheet(null);
                    }}
                    tabIndex={VIEWER_CHROME_TAB_INDEX}
                    type="button"
                  >
                    {t("preview.disableSpriteSheet")}
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        {onRotateCounterClockwise ? (
          <button
            className="preview-video-fit"
            onClick={onRotateCounterClockwise}
            tabIndex={VIEWER_CHROME_TAB_INDEX}
            type="button"
            {...iconActionAttrs(t("preview.rotateCounterClockwise"))}
          >
            <Icon name="rotate-ccw" size={14} />
          </button>
        ) : null}
        {onRotate ? (
          <button
            className="preview-video-fit"
            onClick={onRotate}
            tabIndex={VIEWER_CHROME_TAB_INDEX}
            type="button"
            {...iconActionAttrs(t("preview.rotateClockwise"))}
          >
            <Icon name="rotate-cw" size={14} />
          </button>
        ) : null}
        <button
          className="preview-video-fit"
          onClick={fitToWindow}
          tabIndex={VIEWER_CHROME_TAB_INDEX}
          type="button"
          {...iconActionAttrs(t("preview.fitWindow"))}
        >
          <Icon name="fit-window" size={14} />
        </button>
        {onFullscreen ? (
          <button
            className="preview-video-fullscreen"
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
        ) : null}
      </div>
    </div>
  );
}
