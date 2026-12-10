import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";

import type { ImageSequenceSummary } from "../shared/asset-types";
import type { SerpentShellApi } from "../shared/external-url";
import type { SerpentLibraryApi } from "../shared/library-api";
import type { ShortcutEventLike } from "../shared/shortcut-resolution";
import type { ViewerVideoShortcutAction } from "../shared/viewer-video-shortcuts";
import { iconActionAttrs } from "./icon-action-attrs";
import { Icon } from "./Icons";
import { useT } from "./i18n";
import { SequenceFrameCanvas } from "./SequenceFrameCanvas";
import { Slider } from "./ui/primitives";
import { advanceImageSequenceFrame } from "./image-sequence-playback";
import { listenForShortcutInputs } from "./shortcut-runtime";
import { hasActiveModalDialog } from "./use-dialog-focus-trap";
import {
  isTypingKeyboardTarget,
  matchVideoPlaybackRateKey,
  matchVideoPlaybackSeekKey,
  shouldHandleVideoSpaceKey,
  stepVideoPlaybackRate,
  videoSeekDeltaSeconds,
  formatVideoClockTime,
  type VideoPlaybackRate,
  type ViewerPlaybackHandle,
} from "./video-player-controls";
import { loadVideoSeekJumpPreferences, type VideoSeekJumpMode } from "./video-seek-jump-preferences";
import {
  ViewerPositionReadout,
  useViewerPositionMode,
  type ViewerPositionMode,
} from "./viewer-position-readout";
import type { ViewerDisplayTransform } from "./viewer-display-transform";
import { ZoomableImage } from "./zoomable-preview-image";
import { resolveSequenceFrameUrl } from "./sequence-frame-preview";

type RendererWindow = Window & {
  serpent?: { shell?: SerpentShellApi };
};

export interface ImageSequencePlayerProps {
  api: SerpentLibraryApi;
  displayTransform: ViewerDisplayTransform;
  isFullscreen: boolean;
  /** Keep preloaded navigation surfaces from capturing global shortcuts. */
  keyboardShortcutsDisabled?: boolean;
  /** Preloaded navigation surfaces must not start sequence playback. */
  preloadOnly?: boolean;
  libraryId: string;
  onFullscreen(): void;
  onPresentationReady?: () => void;
  onRotate?(): void;
  onRotateCounterClockwise?(): void;
  fitRequestToken?: number;
  onSwipeNext?: () => void;
  onSwipePrevious?: () => void;
  onUserActivity?: () => void;
  playbackHandleRef?: RefObject<ViewerPlaybackHandle | null>;
  positionMode?: ViewerPositionMode;
  onPositionModeChange?: (mode: ViewerPositionMode) => void;
  sequence: ImageSequenceSummary;
}

/**
 * Sequence viewer: play from decoded thumbnails on a canvas. Pause/scrub may
 * request client preview for the current frame. Space toggles playback
 * (capture phase so it wins over parent keybinds).
 */
export function ImageSequencePlayer({
  api,
  displayTransform,
  isFullscreen,
  keyboardShortcutsDisabled = false,
  libraryId,
  onFullscreen,
  onPresentationReady,
  onRotate,
  onRotateCounterClockwise,
  fitRequestToken,
  onSwipeNext,
  onSwipePrevious,
  onUserActivity,
  playbackHandleRef,
  positionMode: positionModeOverride,
  onPositionModeChange,
  preloadOnly = false,
  sequence,
}: ImageSequencePlayerProps) {
  const t = useT();
  const [positionMode, togglePositionMode] = useViewerPositionMode(
    "frame",
    positionModeOverride,
    onPositionModeChange,
  );
  const thumbnailUrls = useMemo(
    () =>
      sequence.frames.map((frame) => resolveSequenceFrameUrl(libraryId, frame)),
    [libraryId, sequence.frames],
  );
  const [resolvedUrls, setResolvedUrls] = useState<Map<string, string>>(
    () => new Map(),
  );
  const [frameIndex, setFrameIndex] = useState(0);
  const [playbackRate, setPlaybackRate] = useState<VideoPlaybackRate>(1);
  // Keep the user's playback choice across a preload → visible promotion.
  // `isPlaying` masks the state while hidden, so a promoted sequence starts
  // with the same autoplay behavior as a directly opened sequence.
  const [playing, setPlaying] = useState(true);
  const isPlaying = !preloadOnly && playing;
  const playingRef = useRef(isPlaying);
  const frameIndexRef = useRef(frameIndex);
  const playbackRateRef = useRef<VideoPlaybackRate>(playbackRate);
  const onUserActivityRef = useRef(onUserActivity);
  const [frameErrorAssetId, setFrameErrorAssetId] = useState<string | null>(null);

  useEffect(() => {
    // A preloaded surface must be paused immediately after its prop changes.
    // This ref only serves imperative interval/key handling and is not render
    // state, so syncing it here avoids a cascading state update.
    playingRef.current = isPlaying;
  }, [isPlaying]);

  useEffect(() => {
    frameIndexRef.current = frameIndex;
    playbackRateRef.current = playbackRate;
    onUserActivityRef.current = onUserActivity;
  }, [frameIndex, onUserActivity, playbackRate]);

  const setPlayback = useCallback((nextPlaying: boolean) => {
    // Keep the imperative guard in sync before React processes the state
    // update. Otherwise a playback interval can win a race with a keyboard
    // slider event (Home/ArrowRight) and advance one extra frame.
    playingRef.current = nextPlaying;
    setPlaying(nextPlaying);
  }, []);

  const stepFrame = useCallback(
    (direction: 1 | -1) => {
      const total = sequence.frames.length;
      if (total <= 0) return;
      onUserActivityRef.current?.();
      setPlayback(false);
      const next = (frameIndexRef.current + direction + total) % total;
      frameIndexRef.current = next;
      setFrameIndex(next);
    },
    [sequence.frames.length, setPlayback],
  );

  const seekByConfiguredJump = useCallback(
    (direction: 1 | -1, unit?: VideoSeekJumpMode) => {
      const total = sequence.frames.length;
      if (total <= 0) return;
      onUserActivityRef.current?.();
      const fps = Math.max(1, sequence.fps);
      const durationSeconds = total / fps;
      const stored = loadVideoSeekJumpPreferences();
      const prefs = unit ? { ...stored, mode: unit } : stored;
      const deltaSeconds = videoSeekDeltaSeconds(
        { kind: "skip", direction },
        undefined,
        prefs,
        durationSeconds,
      );
      const deltaFrames = Math.round(deltaSeconds * fps);
      const next = Math.min(total - 1, Math.max(0, frameIndexRef.current + deltaFrames));
      frameIndexRef.current = next;
      setFrameIndex(next);
    },
    [sequence.fps, sequence.frames.length],
  );

  const togglePlayback = useCallback(() => {
    onUserActivityRef.current?.();
    setPlayback(!playingRef.current);
  }, [setPlayback]);

  const applyPlaybackRate = useCallback((next: VideoPlaybackRate) => {
    playbackRateRef.current = next;
    setPlaybackRate(next);
  }, []);

  useEffect(() => {
    const handleRef = playbackHandleRef;
    if (!handleRef) return;
    handleRef.current = {
      stepRate(direction) {
        applyPlaybackRate(stepVideoPlaybackRate(playbackRateRef.current, direction));
      },
      seekBy(direction, unit) {
        seekByConfiguredJump(direction, unit);
      },
      stepFrame(direction) {
        stepFrame(direction);
      },
    };
    return () => {
      handleRef.current = null;
    };
  }, [applyPlaybackRate, playbackHandleRef, seekByConfiguredJump, stepFrame]);

  useEffect(() => {
    if (!isPlaying) return;
    const timer = window.setInterval(
      () => {
        setFrameIndex((current) => {
          // The callback may already be queued when the user pauses or
          // scrubs. Re-check the ref inside the updater so that stale ticks
          // cannot apply after the slider has selected a frame.
          if (!playingRef.current) return current;
          return advanceImageSequenceFrame(
            current,
            sequence.frames.length,
            playingRef.current,
          );
        });
      },
      1000 / Math.max(1, sequence.fps * playbackRate),
    );
    return () => window.clearInterval(timer);
  }, [isPlaying, playbackRate, sequence.fps, sequence.frames.length]);

  const currentFrame = sequence.frames[frameIndex]!;

  const reportFrameError = useCallback(() => {
    setFrameErrorAssetId(currentFrame.assetId);
    onPresentationReady?.();
  }, [currentFrame.assetId, onPresentationReady]);

  useEffect(() => {
    if (isPlaying) return;
    let cancelled = false;
    void api
      .requestPreview({
        libraryId,
        assetId: currentFrame.assetId,
        mode: "client",
      })
      .then((result) => {
        if (cancelled) return;
        if (!result.ok || !result.value.url) {
          reportFrameError();
          return;
        }
        setResolvedUrls((current) => {
          if (current.has(currentFrame.assetId)) return current;
          const next = new Map(current);
          next.set(currentFrame.assetId, result.value.url!);
          return next;
        });
      })
      .catch(() => {
        if (!cancelled) reportFrameError();
      });
    return () => {
      cancelled = true;
    };
  }, [api, currentFrame.assetId, isPlaying, libraryId, reportFrameError]);

  useEffect(() => {
    if (keyboardShortcutsDisabled) return;
    const onShortcutInput = (shortcutInput: ShortcutEventLike, event: KeyboardEvent | MouseEvent) => {
      if (hasActiveModalDialog()) return;
      const input = { ...shortcutInput, target: event.target };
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

  const pausedUrl =
    resolvedUrls.get(currentFrame.assetId) ??
    thumbnailUrls[frameIndex] ??
    thumbnailUrls.find((url): url is string => Boolean(url)) ??
    null;

  return (
    <div className="preview-sequence-stage">
      {frameErrorAssetId === currentFrame.assetId ? (
        <div className="preview-state is-error" role="alert">
          <strong>{t("preview.unavailable")}</strong>
          <p>{t("preview.statusReadFailed")}</p>
        </div>
      ) : isPlaying ? (
        <div className="preview-sequence-play-stage">
          {thumbnailUrls.some(Boolean) ? (
            <SequenceFrameCanvas
              alt={currentFrame.displayName}
              displayTransform={displayTransform}
              fallbackUrl={thumbnailUrls[0]}
              frameIndex={frameIndex}
              frames={sequence.frames}
              libraryId={libraryId}
              onPresentationError={reportFrameError}
              onPresentationReady={onPresentationReady}
            />
          ) : (
            <div
              aria-busy="true"
              className="preview-state is-silent"
              role="status"
            />
          )}
        </div>
      ) : pausedUrl ? (
        <ZoomableImage
          alt={currentFrame.displayName}
          displayTransform={displayTransform}
          fitRequestToken={fitRequestToken}
          fitKeybinds="f-only"
          isFullscreen={isFullscreen}
          keyboardShortcutsDisabled={keyboardShortcutsDisabled}
          onPresentationReady={onPresentationReady}
          onFullscreen={onFullscreen}
          onRotate={onRotate}
          onRotateCounterClockwise={onRotateCounterClockwise}
          onSwipeNext={onSwipeNext}
          onSwipePrevious={onSwipePrevious}
          placeholderSrc={thumbnailUrls[frameIndex] ?? undefined}
          src={pausedUrl}
        />
      ) : (
        <div aria-busy="true" className="preview-state is-silent" role="status" />
      )}
      <div className="preview-sequence-controls preview-chrome-fade">
        <button
          onClick={() => setPlayback(!playingRef.current)}
          type="button"
          {...iconActionAttrs(
            isPlaying ? t("preview.sequencePause") : t("preview.sequencePlay"),
          )}
        >
          <span aria-hidden="true">{isPlaying ? "❚❚" : "▶"}</span>
        </button>
        <Slider
          aria-label={t("preview.sequenceFrame")}
          max={sequence.frames.length - 1}
          min={0}
          onValueChange={(nextFrame) => {
            setPlayback(false);
            setFrameIndex(nextFrame);
          }}
          step={1}
          value={frameIndex}
          wrapperClassName="preview-sequence-slider"
        />
        <ViewerPositionReadout
          frameLabel={`${frameIndex + 1} / ${sequence.frames.length} · ${sequence.fps} FPS${playbackRate !== 1 ? ` · ${playbackRate}×` : ""}`}
          mode={positionMode}
          onToggle={togglePositionMode}
          timeLabel={`${formatVideoClockTime(frameIndex / sequence.fps)} / ${formatVideoClockTime(sequence.frames.length / sequence.fps)} · ${sequence.fps} FPS${playbackRate !== 1 ? ` · ${playbackRate}×` : ""}`}
        />
        {onRotateCounterClockwise ? (
          <button
            onClick={onRotateCounterClockwise}
            type="button"
            {...iconActionAttrs(t("preview.rotateCounterClockwise"))}
          >
            <Icon name="rotate-ccw" size={14} />
          </button>
        ) : null}
        {onRotate ? (
          <button
            onClick={onRotate}
            type="button"
            {...iconActionAttrs(t("preview.rotateClockwise"))}
          >
            <Icon name="rotate-cw" size={14} />
          </button>
        ) : null}
        <button
          onClick={onFullscreen}
          type="button"
          {...iconActionAttrs(
            isFullscreen ? t("preview.exitFullscreen") : t("preview.fullscreen"),
          )}
        >
          <Icon
            name={isFullscreen ? "fullscreen-exit" : "fullscreen"}
            size={14}
          />
        </button>
      </div>
    </div>
  );
}
