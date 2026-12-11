import { MediaPlaybackModeButton } from './MediaPlaybackModeButton';
import type { MediaPlaybackMode } from './media-playback-mode';
import { useCallback, useEffect, useRef, useState, type RefObject, type SyntheticEvent } from "react";

import { Icon } from "./Icons";
import { iconActionAttrs } from "./icon-action-attrs";
import { useT } from "./i18n";
import { createMediaSeekSession, type MediaSeekSession } from "./media-seek-session";
import { useViewerZoomPan } from "./use-viewer-zoom-pan";
import { resolveViewerFittedMediaStyle } from "./viewer-fit";
import {
  clampScrubTime,
  formatVideoClockTime,
  matchVideoPlaybackSeekKey,
  matchVideoPlaybackRateKey,
  nextFrameSeekTime,
  applyMediaAutoplayIntent,
  nextKeyboardSeekBase,
  nextPlaybackIntent,
  resolveFrameStepSeconds,
  shouldAutoStartMediaPlayback,
  scrubRatioFromClientX,
  scrubRatioFromTime,
  scrubTimeFromRatio,
  shouldHandleVideoSpaceKey,
  stepVideoPlaybackRate,
  videoSeekDeltaSeconds,
  videoWheelSeekTime,
  isTypingKeyboardTarget,
  type VideoPlaybackRate,
  type ViewerPlaybackHandle,
} from "./video-player-controls";
import { VideoPlaybackRateSelect } from "./VideoPlaybackRateSelect";
import { ViewerVolumeControls } from "./ViewerVolumeControls";
import { VIEWER_CHROME_TAB_INDEX } from "./viewer-focus-policy";
import { applyViewerVolumeToMedia } from "./viewer-volume-preferences";
import { loadVideoSeekJumpPreferences } from "./video-seek-jump-preferences";
import { bindVerticalWheelSteps } from "./viewer-wheel-intent";
import {
  ViewerPositionReadout,
  frameNumberAtTime,
  useViewerPositionMode,
  viewerPositionLabel,
  type ViewerPositionMode,
} from "./viewer-position-readout";
import type { SerpentShellApi } from "../shared/external-url";
import type { ViewerVideoShortcutAction } from "../shared/viewer-video-shortcuts";
import {
  IDENTITY_VIEWER_DISPLAY_TRANSFORM,
  viewerDisplaySize,
  viewerDisplayTransformCss,
  type ViewerDisplayTransform,
} from "./viewer-display-transform";
import { shouldHandleViewerFitKeyboardEvent } from "./viewer-fit-shortcut";
import { listenForShortcutInputs } from "./shortcut-runtime";
import { hasActiveModalDialog } from "./use-dialog-focus-trap";
import type { ShortcutEventLike } from "../shared/shortcut-resolution";

type RendererWindow = Window & {
  serpent?: { shell?: SerpentShellApi };
};

export interface VideoPlayerControlsProps {
  playbackMode?: MediaPlaybackMode;
  onPlaybackModeChange?: (mode: MediaPlaybackMode) => void;
  onEnded?: () => void;
  /** Optional probe fps for editorial frame steps (falls back to 30). */
  frameRateFps?: number | null;
  /** Parent viewer session may preserve readout mode across keyed media surfaces. */
  positionMode?: ViewerPositionMode;
  onPositionModeChange?: (mode: ViewerPositionMode) => void;
  isFullscreen?: boolean;
  /** Preloaded navigation surfaces must not start playback before promotion. */
  autoPlay?: boolean;
  muted: boolean;
  /** Keep preloaded navigation surfaces from capturing global shortcuts. */
  keyboardShortcutsDisabled?: boolean;
  onError(event: SyntheticEvent<HTMLVideoElement>): void;
  onFullscreen(): void;
  onRotate?(): void;
  onRotateCounterClockwise?(): void;
  onMutedChange(muted: boolean): void;
  onPresentationReady?(): void;
  onReady?(): void;
  onPlaying?(video: HTMLVideoElement): void;
  onSwipeNext?: () => void;
  onSwipePrevious?: () => void;
  fitRequestToken?: number;
  /** Wake viewer chrome (e.g. Main-forwarded IME letter shortcuts). */
  onUserActivity?: () => void;
  onVolumeChange(volume: number): void;
  posterUrl?: string;
  src: string;
  attachMedia?: (video: HTMLVideoElement) => (() => void) | void;
  onVideoElement?: (video: HTMLVideoElement | null) => void;
  volume: number;
  displayTransform?: ViewerDisplayTransform;
  playbackHandleRef?: RefObject<ViewerPlaybackHandle | null>;
}

const SCRUB_STEP_SECONDS = 5;

function waitForVideoSeeked(video: HTMLVideoElement): Promise<void> {
  if (!video.seeking) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      window.clearTimeout(timer);
      video.removeEventListener("seeked", done);
      resolve();
    };
    const timer = window.setTimeout(done, 250);
    video.addEventListener("seeked", done, { once: true });
  });
}

/**
 * Fully custom chrome around `HTMLVideoElement` (REQ-VIEW-005 / Serpent-60k):
 * - Space play/pause when the viewer is focused (not in text fields)
 * - D / F frame step (D=back, F=forward) and Ctrl+←/→ ±2s skip (Serpent-sk1 / soii)
 * - X / C step playback rate within VIDEO_PLAYBACK_RATES (Serpent-soii)
 * - scrubbable progress track (mousedown / drag / click / arrow keys)
 * - playback rate dropdown (0.25–4; themed listbox, not native select)
 *
 * See `video-player-controls.ts` for why this replaced native
 * `<video controls>` rather than layering on top of it.
 * Seek/scrub uses `createMediaSeekSession` so Range fetches are not cancelled
 * on every pointermove (Serpent-jh2).
 */
export function VideoPlayerControls({
  playbackMode = 'repeat-one',
  onPlaybackModeChange,
  onEnded,
  frameRateFps = null,
  positionMode: positionModeOverride,
  onPositionModeChange,
  isFullscreen = false,
  autoPlay = true,
  muted,
  keyboardShortcutsDisabled = false,
  onError,
  onFullscreen,
  onMutedChange,
  onPresentationReady,
  onReady,
  onPlaying,
  onSwipeNext,
  onSwipePrevious,
  onUserActivity,
  onVolumeChange,
  posterUrl,
  src,
  attachMedia,
  onVideoElement,
  volume,
  onRotate,
  onRotateCounterClockwise,
  fitRequestToken,
  displayTransform = IDENTITY_VIEWER_DISPLAY_TRANSFORM,
  playbackHandleRef,
}: VideoPlayerControlsProps) {
  const t = useT();
  const [positionMode, togglePositionMode] = useViewerPositionMode(
    "time",
    positionModeOverride,
    onPositionModeChange,
  );
  const videoRef = useRef<HTMLVideoElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  // Zoom/pan/fit mirrors the image viewer. Space remains playback; F remains
  // the existing next-frame shortcut. Numpad . fits the viewer.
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
  const scrubbingPointerId = useRef<number | null>(null);
  const wheelTargetRef = useRef<number | null>(null);
  const wheelHoldUntilRef = useRef(0);
  const keyboardSeekRef = useRef<{ time: number; at: number } | null>(null);
  // Create the seek session in an effect (not render) so react-hooks/refs
  // doesn't flag the ref-reading closures. createMediaSeekSession stores
  // them and only calls them during seek events; all session access here is
  // event/effect time (after mount), so null-safe ?. is just for TypeScript.
  const seekSessionRef = useRef<MediaSeekSession | null>(null);
  useEffect(() => {
    const video = videoRef.current;
    onVideoElement?.(video);
    if (!video || !attachMedia) return () => onVideoElement?.(null);
    const cleanup = attachMedia(video);
    return () => {
      cleanup?.();
      onVideoElement?.(null);
    };
  }, [attachMedia, onVideoElement, src]);

  useEffect(() => {
    seekSessionRef.current = createMediaSeekSession(
      () => videoRef.current,
      (time: number) => {
        const video = videoRef.current;
        if (video) video.currentTime = time;
      },
    );
    return () => {
      seekSessionRef.current?.cancel();
    };
  }, []);
  const [playbackRate, setPlaybackRate] = useState<VideoPlaybackRate>(1);
  const [paused, setPaused] = useState(true);
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [sourceNatural, setSourceNatural] = useState({ w: 0, h: 0 });
  const [scrubRatio, setScrubRatio] = useState<number | null>(null);
  const playbackRateRef = useRef(playbackRate);
  const durationRef = useRef(duration);
  const frameRateFpsRef = useRef(frameRateFps);
  useEffect(() => {
    playbackRateRef.current = playbackRate;
    durationRef.current = duration;
    frameRateFpsRef.current = frameRateFps;
  }, [playbackRate, duration, frameRateFps]);
  const frameSeekGeneration = useRef(0);
  const frameSeekInFlightRef = useRef<1 | -1 | null>(null);
  const queuedFrameStepRef = useRef<1 | -1 | null>(null);
  const autoPlayRef = useRef(autoPlay);
  const userPausedRef = useRef(false);
  useEffect(() => {
    autoPlayRef.current = autoPlay;
  }, [autoPlay]);

  const togglePlayback = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (nextPlaybackIntent(video.paused) === "play") {
      userPausedRef.current = false;
      void video.play().catch(() => undefined);
    } else {
      userPausedRef.current = true;
      video.pause();
    }
  }, []);

  const applyPlaybackRate = useCallback((next: VideoPlaybackRate) => {
    setPlaybackRate(next);
    playbackRateRef.current = next;
    const video = videoRef.current;
    if (video) video.playbackRate = next;
  }, []);

  const stepFrame = useCallback(async (direction: 1 | -1) => {
    const video = videoRef.current;
    if (!video) return;
    // When holding D/F (key repeat), coalesce overlapping ticks in the same
    // direction into a single queued step so the active seek finishes painting
    // instead of cancelling itself before `seeked` fires.
    if (frameSeekInFlightRef.current === direction) {
      queuedFrameStepRef.current = direction;
      return;
    }
    queuedFrameStepRef.current = null;
    const generation = ++frameSeekGeneration.current;
    frameSeekInFlightRef.current = direction;
    userPausedRef.current = true;
    video.pause();
    setPaused(true);
    let activeDirection: 1 | -1 | null = direction;
    try {
      while (activeDirection !== null) {
        const mediaDuration = video.duration || durationRef.current;
        const frameStep = resolveFrameStepSeconds(frameRateFpsRef.current);
        const start = video.currentTime;
        // HTMLVideoElement often snaps to the nearest keyframe. Advance by
        // additional frame increments until the clock moves enough to paint a
        // new frame — otherwise D/F feel broken on typical GOP-encoded MP4s.
        let multiple = 1;
        let stepped = false;
        for (let attempt = 0; attempt < 48; attempt += 1) {
          if (generation !== frameSeekGeneration.current) return;
          const target = nextFrameSeekTime(
            start,
            mediaDuration,
            activeDirection,
            frameStep * multiple,
          );
          if (Math.abs(target - start) < 1e-4) {
            setCurrentTime(start);
            stepped = true;
            break;
          }
          video.currentTime = target;
          await waitForVideoSeeked(video);
          if (generation !== frameSeekGeneration.current) return;
          const moved = Math.abs(video.currentTime - start);
          if (
            moved >= frameStep * 0.45 ||
            video.currentTime <= 1e-4 ||
            video.currentTime >= mediaDuration - 1e-3
          ) {
            setCurrentTime(video.currentTime);
            stepped = true;
            break;
          }
          multiple += 1;
        }
        if (!stepped) {
          setCurrentTime(video.currentTime);
        }
        if (generation !== frameSeekGeneration.current) return;
        activeDirection = queuedFrameStepRef.current;
        queuedFrameStepRef.current = null;
      }
    } finally {
      if (generation === frameSeekGeneration.current) {
        frameSeekInFlightRef.current = null;
        queuedFrameStepRef.current = null;
      }
    }
  }, []);

  const seekByConfiguredJump = useCallback((direction: 1 | -1) => {
    const video = videoRef.current;
    if (!video) return;
    const mediaDuration = video.duration || durationRef.current;
    const now = Date.now();
    const base = nextKeyboardSeekBase(
      video.currentTime,
      keyboardSeekRef.current,
      now,
    );
    const nextTime = clampScrubTime(
      base + videoSeekDeltaSeconds(
        { kind: "skip", direction },
        undefined,
        loadVideoSeekJumpPreferences(),
        mediaDuration,
      ),
      mediaDuration,
    );
    keyboardSeekRef.current = { time: nextTime, at: now };
    seekSessionRef.current?.commit(nextTime);
    setCurrentTime(nextTime);
  }, []);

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
        const video = videoRef.current;
        if (!video) return;
        event.preventDefault();
        event.stopPropagation();
        if (action.kind === "frame") {
          void stepFrame(action.direction);
          return;
        }
        seekByConfiguredJump(action.direction);
        return;
      }
      const rateStep = matchVideoPlaybackRateKey(input);
      if (!rateStep) return;
      event.preventDefault();
      event.stopPropagation();
      applyPlaybackRate(
        stepVideoPlaybackRate(playbackRateRef.current, rateStep),
      );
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

  const onUserActivityRef = useRef(onUserActivity);
  useEffect(() => {
    onUserActivityRef.current = onUserActivity;
  }, [onUserActivity]);

  // Main path: Windows Menu accelerators + IMM32 IME suspend while armed.
  // Ctrl+Arrow is included so Chromium does not consume it as history navigation.
  useEffect(() => {
    if (keyboardShortcutsDisabled) return;
    const shell = (window as RendererWindow).serpent?.shell;
    if (!shell?.setViewerVideoShortcutsActive || !shell.onViewerVideoShortcut) {
      return;
    }

    const syncArmed = () => {
      // Only true typing surfaces disarm capture — keep armed under Chinese
      // IME while focus is on the viewer / chrome (product: any IME works).
      const typing = isTypingKeyboardTarget(document.activeElement);
      shell.setViewerVideoShortcutsActive(
        !typing && !hasActiveModalDialog(),
        "viewer.video",
      );
    };
    // Arm immediately so the first key after open is not lost to IME.
    shell.setViewerVideoShortcutsActive(true, "viewer.video");
    syncArmed();
    document.addEventListener("focusin", syncArmed, true);
    document.addEventListener("focusout", syncArmed, true);
    // Some IMEs flip composition without a focus change; re-check on keyup.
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
        void stepFrame(-1);
        return;
      }
      if (action === "frame-next") {
        void stepFrame(1);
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

  useEffect(() => {
    const video = videoRef.current;
    if (video) video.playbackRate = playbackRate;
  }, [playbackRate, src]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    applyViewerVolumeToMedia(video, { volume, muted });
  }, [volume, muted, src]);

  useEffect(() => {
    userPausedRef.current = false;
    const video = videoRef.current;
    if (!video) return;
    applyMediaAutoplayIntent(
      video,
      shouldAutoStartMediaPlayback({
        autoPlay,
        userPaused: userPausedRef.current,
      }),
    );
  }, [autoPlay, src]);

  useEffect(() => {
    seekSessionRef.current?.cancel();
    return () => seekSessionRef.current?.cancel();
  }, [src]);

  useEffect(() => {
    const handleRef = playbackHandleRef;
    if (!handleRef) return;
    handleRef.current = {
      stepRate(direction) {
        applyPlaybackRate(stepVideoPlaybackRate(playbackRateRef.current, direction));
      },
      seekBy(direction, unit) {
        const video = videoRef.current;
        if (!video) return;
        const duration = Number.isFinite(video.duration) && video.duration > 0
          ? video.duration
          : durationRef.current;
        const stored = loadVideoSeekJumpPreferences();
        const next = clampScrubTime(
          video.currentTime + videoSeekDeltaSeconds(
            { kind: "skip", direction },
            undefined,
            { ...stored, mode: unit },
            duration,
          ),
          duration,
        );
        wheelTargetRef.current = null;
        wheelHoldUntilRef.current = 0;
        seekSessionRef.current?.commit(next);
        setCurrentTime(next);
      },
      stepFrame(direction) {
        void stepFrame(direction);
      },
    };
    return () => {
      handleRef.current = null;
    };
  }, [applyPlaybackRate, playbackHandleRef, stepFrame]);

  useEffect(() => {
    const track = trackRef.current;
    if (!track) return;
    let holdTimer = 0;
    const unbind = bindVerticalWheelSteps(track, (steps) => {
      onUserActivity?.();
      const video = videoRef.current;
      if (!video) return;
      const duration = Number.isFinite(video.duration) && video.duration > 0
        ? video.duration
        : durationRef.current;
      const base = wheelTargetRef.current ?? video.currentTime;
      const next = videoWheelSeekTime(
        base,
        duration,
        steps,
        loadVideoSeekJumpPreferences(),
      );
      wheelTargetRef.current = next;
      wheelHoldUntilRef.current = Date.now() + 400;
      window.clearTimeout(holdTimer);
      holdTimer = window.setTimeout(() => {
        wheelTargetRef.current = null;
      }, 400);
      setCurrentTime(next);
      seekSessionRef.current?.request(next);
    });
    return () => {
      window.clearTimeout(holdTimer);
      unbind();
    };
  }, [onUserActivity]);

  const seekToRatio = useCallback((ratio: number, mode: "coalesce" | "commit") => {
    const video = videoRef.current;
    if (!video) return;
    const time = scrubTimeFromRatio(ratio, video.duration);
    if (mode === "commit") {
      seekSessionRef.current?.commit(time);
      return;
    }
    seekSessionRef.current?.request(time);
  }, []);

  const ratioFromPointer = useCallback((clientX: number): number => {
    const track = trackRef.current;
    if (!track) return 0;
    const rect = track.getBoundingClientRect();
    return scrubRatioFromClientX(clientX, { left: rect.left, width: rect.width });
  }, []);

  const displayRatio =
    scrubRatio ?? scrubRatioFromTime(currentTime, duration);
  const displayTime =
    scrubRatio !== null ? scrubTimeFromRatio(scrubRatio, duration) : currentTime;

  useEffect(() => {
    const video = videoRef.current;
    if (!video || video.videoWidth <= 0 || video.videoHeight <= 0) return;
    const size = viewerDisplaySize(
      video.videoWidth,
      video.videoHeight,
      displayTransform.quarterTurns,
    );
    measureAndFit("reset", { w: size.width, h: size.height });
  }, [displayTransform.quarterTurns, measureAndFit]);

  useEffect(() => {
    if (fitRequestToken === undefined) return;
    fitToWindow();
  }, [fitRequestToken, fitToWindow]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    // Media `error` is a non-bubbling event. Keep a direct listener on the
    // element so custom-protocol and test-created decode failures reach the
    // same fallback path even when React's delegated event listener is not
    // involved.
    const handleNativeError = () => {
      onError({ currentTarget: video } as unknown as SyntheticEvent<HTMLVideoElement>);
    };
    video.addEventListener("error", handleNativeError);
    return () => video.removeEventListener("error", handleNativeError);
  }, [onError]);

  // The video keeps its source dimensions; rotation itself swaps the visual
  // bounding box. The rotated dimensions are used only by the fit calculation.
  const videoStyle = resolveViewerFittedMediaStyle({
    naturalWidth: sourceNatural.w,
    naturalHeight: sourceNatural.h,
    scale: view.scale,
    fitScale: fitScale ?? 0,
    x: view.x,
    y: view.y,
    quarterTurns: displayTransform.quarterTurns,
    transformCss: viewerDisplayTransformCss(displayTransform),
  });

  return (
    <div className="preview-video-stage">
      <div
        className="preview-video-viewport is-pannable"
        ref={viewportRef}
        {...viewportPointerHandlers}
      >
        <video
          autoPlay={autoPlay}
          className="preview-video"
          loop={playbackMode === 'repeat-one'}
          onDurationChange={(event) =>
            setDuration(event.currentTarget.duration || 0)
          }
          onEnded={() => { setPaused(true); if (autoPlay && playbackMode === 'sequential') onEnded?.(); }}
          onLoadedMetadata={(event) => {
            const video = event.currentTarget;
            video.playbackRate = playbackRate;
            setDuration(video.duration || 0);
            setSourceNatural({ w: video.videoWidth, h: video.videoHeight });
            const size = viewerDisplaySize(
              video.videoWidth,
              video.videoHeight,
              displayTransform.quarterTurns,
            );
            measureAndFit("reset", { w: size.width, h: size.height });
          }}
          onCanPlay={(event) => {
            const video = event.currentTarget;
            // Chromium can emit `loadedmetadata` for an unsupported custom
            // source before reporting MEDIA_ERR_4. `canplay` is the first
            // event here that proves the recreated source is actually
            // playable, so only then clear a retained retry error.
            if (video.videoWidth > 0 && video.videoHeight > 0 && !video.error) {
              onReady?.();
              onPresentationReady?.();
              if (
                shouldAutoStartMediaPlayback({
                  autoPlay: autoPlayRef.current,
                  userPaused: userPausedRef.current,
                })
              ) {
                applyMediaAutoplayIntent(video, true);
              }
            }
          }}
          onPause={() => setPaused(true)}
          onPlay={() => {
            setPaused(false);
            if (videoRef.current) onPlaying?.(videoRef.current);
          }}
          onSeeked={() => {
            seekSessionRef.current?.onSeeked();
            if (scrubbingPointerId.current !== null) return;
            if (Date.now() < wheelHoldUntilRef.current) return;
            if (videoRef.current) setCurrentTime(videoRef.current.currentTime);
          }}
          onTimeUpdate={(event) => {
            if (scrubbingPointerId.current !== null) return;
            if (Date.now() < wheelHoldUntilRef.current) return;
            setCurrentTime(event.currentTarget.currentTime);
          }}
          poster={posterUrl}
          preload="auto"
          ref={videoRef}
          src={attachMedia ? undefined : src}
          style={videoStyle}
        >
          {t("preview.videoUnsupported")}
        </video>
      </div>
      <div aria-hidden="true" className="preview-video-progress-rail">
        <span
          style={{
            width: `${duration > 0 ? Math.min(100, Math.max(0, (displayTime / duration) * 100)) : 0}%`,
          }}
        />
      </div>
      <div className="preview-video-controls preview-chrome-fade is-drawer">
        <button
          className="preview-video-playpause"
          onClick={togglePlayback}
          tabIndex={VIEWER_CHROME_TAB_INDEX}
          type="button"
          {...iconActionAttrs(
            paused ? t("preview.videoPlay") : t("preview.videoPause"),
          )}
        >
          <span aria-hidden="true">{paused ? "▶" : "❚❚"}</span>
        </button>
        <ViewerPositionReadout
          frameLabel={t("preview.positionFrame", {
            frame: String(frameNumberAtTime(displayTime, frameRateFps)),
          })}
          mode={positionMode}
          onToggle={togglePositionMode}
          timeLabel={formatVideoClockTime(displayTime)}
        />
        <div
          aria-label={t("preview.videoScrubAria")}
          aria-valuemax={Math.round(duration)}
          aria-valuemin={0}
          aria-valuenow={Math.round(displayTime)}
          className="preview-video-track"
          onKeyDown={(event) => {
            const video = videoRef.current;
            if (!video) return;
            let nextTime: number | null = null;
            if (event.key === "ArrowLeft") {
              nextTime = clampScrubTime(
                video.currentTime - SCRUB_STEP_SECONDS,
                duration,
              );
            } else if (event.key === "ArrowRight") {
              nextTime = clampScrubTime(
                video.currentTime + SCRUB_STEP_SECONDS,
                duration,
              );
            } else if (event.key === "Home") {
              nextTime = 0;
            } else if (event.key === "End") {
              nextTime = clampScrubTime(duration, duration);
            }
            if (nextTime === null) return;
            event.preventDefault();
            seekSessionRef.current?.commit(nextTime);
            setCurrentTime(nextTime);
          }}
          onPointerDown={(event) => {
            event.preventDefault();
            wheelTargetRef.current = null;
            wheelHoldUntilRef.current = 0;
            keyboardSeekRef.current = null;
            // preventDefault suppresses the browser's implicit mousedown
            // focus, so focus explicitly to keep arrow-key seeking working.
            event.currentTarget.focus();
            scrubbingPointerId.current = event.pointerId;
            event.currentTarget.setPointerCapture(event.pointerId);
            const ratio = ratioFromPointer(event.clientX);
            setScrubRatio(ratio);
            seekToRatio(ratio, "coalesce");
          }}
          onPointerMove={(event) => {
            if (scrubbingPointerId.current !== event.pointerId) return;
            const ratio = ratioFromPointer(event.clientX);
            setScrubRatio(ratio);
            seekToRatio(ratio, "coalesce");
          }}
          onPointerUp={(event) => {
            if (scrubbingPointerId.current !== event.pointerId) return;
            scrubbingPointerId.current = null;
            const ratio = ratioFromPointer(event.clientX);
            setScrubRatio(null);
            seekToRatio(ratio, "commit");
            // Sync display state immediately so the thumb doesn't flicker
            // back to the pre-drag position while waiting for the next
            // native `timeupdate` tick.
            if (videoRef.current) setCurrentTime(videoRef.current.currentTime);
            if (event.currentTarget.hasPointerCapture(event.pointerId)) {
              event.currentTarget.releasePointerCapture(event.pointerId);
            }
          }}
          onPointerCancel={(event) => {
            if (scrubbingPointerId.current !== event.pointerId) return;
            scrubbingPointerId.current = null;
            setScrubRatio(null);
            seekSessionRef.current?.flush();
            if (videoRef.current) setCurrentTime(videoRef.current.currentTime);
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
        <span aria-hidden="true" className="preview-video-time">
          {viewerPositionLabel(
            positionMode,
            formatVideoClockTime(duration),
            t("preview.positionFrameTotal", {
              frame: String(frameNumberAtTime(duration, frameRateFps)),
            }),
          )}
        </span>
        <VideoPlaybackRateSelect
          onChange={applyPlaybackRate}
          onInteract={onUserActivity}
          value={playbackRate}
        />
        {onPlaybackModeChange && <MediaPlaybackModeButton mode={playbackMode} onChange={onPlaybackModeChange} onInteract={onUserActivity} />}
        <ViewerVolumeControls
          muted={muted}
          onInteract={onUserActivity}
          onMutedChange={onMutedChange}
          onVolumeChange={onVolumeChange}
          volume={volume}
        />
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
        <button
          className="preview-video-fit"
          onClick={onRotate}
          tabIndex={VIEWER_CHROME_TAB_INDEX}
          type="button"
          {...iconActionAttrs(t("preview.rotateClockwise"))}
        >
          <Icon name="rotate-cw" size={14} />
        </button>
        <button
          className="preview-video-fit"
          onClick={fitToWindow}
          tabIndex={VIEWER_CHROME_TAB_INDEX}
          type="button"
          {...iconActionAttrs(t("preview.fitWindow"))}
        >
          <Icon name="fit-window" size={14} />
        </button>
        <button
          className="preview-video-fullscreen"
          onClick={onFullscreen}
          tabIndex={VIEWER_CHROME_TAB_INDEX}
          type="button"
          {...iconActionAttrs(
            isFullscreen ? t("preview.exitFullscreen") : t("preview.fullscreen"),
          )}
        >
          <Icon name={isFullscreen ? "fullscreen-exit" : "fullscreen"} size={14} />
        </button>
      </div>
    </div>
  );
}
