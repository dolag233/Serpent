import { useCallback, useEffect, useRef, useState } from "react";

import { useT } from "./i18n";

/**
 * Motion-photo viewer overlay (Android/OEM "live" photos).
 *
 * The image asset still renders through the normal ZoomableImage surface; this
 * overlay only adds a "LIVE" control and the extracted video. Press-and-hold
 * plays the video while the finger/pointer is down (releasing stops it); a
 * quick tap toggles a persistent play/pause. The overlay never covers the
 * image except while playing, so zoom/pan/swipe gestures on the image are
 * untouched — the control itself is a small pill in the corner.
 */

/** Hold past this many ms plays "press-to-play"; shorter is a click toggle. */
export const LIVE_PHOTO_HOLD_MS = 300;

export type LivePhotoPlayback = "idle" | "holdArming" | "playingHeld" | "playingPinned";

/**
 * Pure transition helper for the hold/pin state machine, kept separate so the
 * timing behaviour is unit-testable without timers or DOM.
 */
export function livePhotoOnRelease(current: LivePhotoPlayback): LivePhotoPlayback {
  // Releasing a press that never reached the hold threshold means it was a
  // tap: pin playback. Releasing a held play stops it. Pinned stops pinned.
  if (current === "holdArming") return "playingPinned";
  if (current === "playingHeld") return "idle";
  if (current === "playingPinned") return "idle";
  return "idle";
}

export function livePhotoOnHoldElapsed(current: LivePhotoPlayback): LivePhotoPlayback {
  return current === "holdArming" ? "playingHeld" : current;
}

export function LivePhotoOverlay({ liveUrl }: { liveUrl: string }) {
  const t = useT();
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
    const video = videoRef.current;
    if (!video) return;
    if (playback === "idle") {
      video.pause();
      // Rewind so the next press starts from the first frame.
      try {
        video.currentTime = 0;
      } catch {
        /* currentTime may be unset before metadata; harmless. */
      }
    } else {
      void video.play().catch(() => undefined);
    }
  }, [playback]);

  // A release anywhere (pointer up/cancel/leave) ends the hold.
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

  const onControlDown = () => {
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
  };

  const isPlaying = playback !== "idle";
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
      <button
        aria-pressed={isPlaying}
        className="live-photo-control"
        data-live-state={playback}
        onPointerDown={onControlDown}
        type="button"
      >
        <span className="live-photo-control-dot" aria-hidden="true" />
        <span>{t("preview.liveBadge")}</span>
      </button>
    </>
  );
}
