import {
  forwardRef,
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from "react";

import { useT } from "./i18n";

/**
 * Motion-photo viewer overlay & controls (macOS Photos-style top-left frosted
 * capsule + concentric dotted-ring Live Photo glyph).
 *
 * Press-and-hold plays the video while the pointer is down (releasing stops
 * it); a quick tap toggles persistent play/pause. When mounted inside
 * ZoomableImage, the video shares the still image's zoom, pan, and rotation
 * transform while keeping pointer-events disabled so viewer gestures work
 * uninterrupted during playback.
 */

/** Hold past this many ms plays "press-to-play"; shorter is a click toggle. */
export const LIVE_PHOTO_HOLD_MS = 300;

export type LivePhotoPlayback = "idle" | "holdArming" | "playingHeld" | "playingPinned";

/**
 * Pure transition helper for the hold/pin state machine, kept separate so the
 * timing behaviour is unit-testable without timers or DOM.
 */
export function livePhotoOnRelease(current: LivePhotoPlayback): LivePhotoPlayback {
  if (current === "holdArming") return "playingPinned";
  if (current === "playingHeld") return "idle";
  if (current === "playingPinned") return "idle";
  return "idle";
}

export function livePhotoOnHoldElapsed(current: LivePhotoPlayback): LivePhotoPlayback {
  return current === "holdArming" ? "playingHeld" : current;
}

/**
 * Computes the top-left position of the Live Photo pill so it sits inset from
 * the visible top-left corner of the fitted photo (matching macOS Photos on
 * letterboxed/portrait images) and clamps smoothly inside the viewer pane when
 * zoomed past the viewport edges.
 */
export function resolveLivePhotoControlPosition(input: {
  viewportWidth: number;
  viewportHeight: number;
  naturalWidth: number;
  naturalHeight: number;
  quarterTurns: number;
  scale: number;
  fitScale: number;
  panX: number;
  panY: number;
  insetPx?: number;
}): { left: number; top: number } {
  const inset = input.insetPx ?? 12;
  const {
    viewportWidth: vw,
    viewportHeight: vh,
    naturalWidth: nw,
    naturalHeight: nh,
  } = input;
  const effectiveScale = input.scale > 0 ? input.scale : input.fitScale;
  if (vw <= 0 || vh <= 0 || nw <= 0 || nh <= 0 || effectiveScale <= 0) {
    return { left: inset, top: inset };
  }
  const dispW = input.quarterTurns % 2 !== 0 ? nh : nw;
  const dispH = input.quarterTurns % 2 !== 0 ? nw : nh;
  const renderedW = dispW * effectiveScale;
  const renderedH = dispH * effectiveScale;
  const imgLeft = (vw - renderedW) / 2 + input.panX;
  const imgTop = (vh - renderedH) / 2 + input.panY;
  const maxLeft = Math.max(inset, vw - 88);
  const maxTop = Math.max(inset, vh - 40);
  return {
    left: Math.round(Math.min(Math.max(inset, imgLeft + inset), maxLeft)),
    top: Math.round(Math.min(Math.max(inset, imgTop + inset), maxTop)),
  };
}

export function useLivePhotoPlayback(liveUrl: string | undefined) {
  const [playback, setPlayback] = useState<LivePhotoPlayback>("idle");
  const holdTimerRef = useRef<number | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);

  const clearHoldTimer = useCallback(() => {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    clearHoldTimer();
    setPlayback("idle");
  }, [liveUrl, clearHoldTimer]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (playback === "idle") {
      video.pause();
      try {
        video.currentTime = 0;
      } catch {
        /* currentTime may be unset before metadata; harmless. */
      }
    } else {
      void video.play().catch(() => undefined);
    }
  }, [playback]);

  useEffect(() => {
    if (playback !== "holdArming" && playback !== "playingHeld") return;
    const finish = () => {
      clearHoldTimer();
      setPlayback((current) => livePhotoOnRelease(current));
    };
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    return () => {
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
    };
  }, [playback, clearHoldTimer]);

  const onControlDown = useCallback(
    (event?: ReactPointerEvent<HTMLButtonElement>) => {
      event?.stopPropagation();
      if (playback === "playingPinned") {
        setPlayback("idle");
        return;
      }
      if (playback !== "idle") return;
      setPlayback("holdArming");
      clearHoldTimer();
      holdTimerRef.current = window.setTimeout(() => {
        setPlayback((current) => livePhotoOnHoldElapsed(current));
      }, LIVE_PHOTO_HOLD_MS);
    },
    [playback, clearHoldTimer],
  );

  return {
    playback,
    isPlaying: playback !== "idle",
    videoRef,
    onControlDown,
  };
}

export function LivePhotoGlyph({ isPlaying }: { isPlaying: boolean }) {
  return (
    <svg
      aria-hidden="true"
      className="live-photo-control-glyph"
      height="17"
      viewBox="0 0 20 20"
      width="17"
    >
      <circle
        className="live-photo-glyph-dots"
        cx="10"
        cy="10"
        fill="none"
        r="8.3"
        stroke="currentColor"
        strokeDasharray="0.15 2.4575"
        strokeLinecap="round"
        strokeWidth="1.35"
      />
      <circle
        cx="10"
        cy="10"
        fill="none"
        r="5.8"
        stroke="currentColor"
        strokeWidth="1.2"
      />
      {isPlaying ? (
        <>
          <rect fill="currentColor" height="4.8" rx="0.65" width="1.35" x="8.15" y="7.6" />
          <rect fill="currentColor" height="4.8" rx="0.65" width="1.35" x="10.5" y="7.6" />
        </>
      ) : (
        <path
          d="M8.75 7.55c0-.32.35-.52.63-.35l3.5 2.13c.26.16.26.54 0 .7l-3.5 2.13c-.28.17-.63-.03-.63-.35V7.55Z"
          fill="currentColor"
        />
      )}
    </svg>
  );
}

export const LivePhotoControlButton = forwardRef<
  HTMLButtonElement,
  {
    playback: LivePhotoPlayback;
    onControlDown: (event: ReactPointerEvent<HTMLButtonElement>) => void;
    style?: CSSProperties;
  }
>(function LivePhotoControlButton({ playback, onControlDown, style }, ref) {
  const t = useT();
  const isPlaying = playback !== "idle";
  return (
    <button
      aria-pressed={isPlaying}
      className="live-photo-control preview-chrome-fade"
      data-live-state={playback}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onPointerDown={onControlDown}
      ref={ref}
      style={style}
      type="button"
    >
      <LivePhotoGlyph isPlaying={isPlaying} />
      <span className="live-photo-control-label">{t("preview.liveBadge")}</span>
    </button>
  );
});

export function LivePhotoOverlay({ liveUrl }: { liveUrl: string }) {
  const t = useT();
  const { playback, isPlaying, videoRef, onControlDown } = useLivePhotoPlayback(liveUrl);
  return (
    <>
      {isPlaying ? (
        <video
          aria-label={t("preview.livePlaying")}
          className="live-photo-video"
          loop
          muted
          playsInline
          preload="auto"
          ref={videoRef}
          src={liveUrl}
        />
      ) : null}
      <LivePhotoControlButton onControlDown={onControlDown} playback={playback} />
    </>
  );
}
