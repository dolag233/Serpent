/**
 * Pure helpers for the asset viewer video player (REQ-VIEW-005 / Serpent-60k).
 *
 * The transport chrome (play/pause, scrub track, rate) is fully custom —
 * layering a thin UI on top of `HTMLVideoElement`'s native `controls` was
 * tried first (Serpent-2j9) and failed human acceptance: the browser's own
 * control auto-hide timer fights the viewer's chrome-idle fade, and its
 * shadow-DOM focus/keyboard handling made Space unreliable. This module
 * backs Space play/pause, the rate list, and the scrub-track position math
 * so all of it stays unit-testable outside a DOM environment.
 */

export const VIDEO_PLAYBACK_RATES = [0.25, 0.5, 1, 1.5, 2, 4] as const;

import { matchesRuntimeShortcut } from "./shortcut-runtime";
import type { ShortcutEventLike } from "../shared/shortcut-resolution";
import {
  DEFAULT_VIDEO_SEEK_JUMP_PREFERENCES,
  type VideoSeekJumpPreferences,
} from "./video-seek-jump-preferences";

export type VideoPlaybackRate = (typeof VIDEO_PLAYBACK_RATES)[number];

export type PlaybackIntent = "play" | "pause";

/** Minimal shape so helpers stay unit-testable outside a DOM environment. */
export type KeyboardTargetLike = {
  tagName?: string;
  role?: string;
  isContentEditable?: boolean;
  closest?: (selector: string) => unknown;
} | null;

export function nextPlaybackIntent(paused: boolean): PlaybackIntent {
  return paused ? "play" : "pause";
}

/** Minimal media surface so autoplay intent stays unit-testable. */
export type MediaPlaybackControls = {
  paused: boolean;
  pause(): void;
  play(): Promise<void> | void;
};

/**
 * Viewer navigation mounts the next surface with `autoPlay=false` so it can
 * decode without sound. Promoting it only flips the prop; the HTML `autoPlay`
 * attribute does not start an already-loaded element. Call this whenever the
 * intended autoplay state changes, and again on `canplay` if the source was
 * not ready yet.
 */
export function applyMediaAutoplayIntent(
  media: MediaPlaybackControls,
  autoPlay: boolean,
): void {
  if (autoPlay) {
    if (media.paused) {
      void Promise.resolve(media.play()).catch(() => undefined);
    }
    return;
  }
  if (!media.paused) media.pause();
}

/** True when a promoted viewer surface should start (or resume) playback. */
export function shouldAutoStartMediaPlayback(options: {
  autoPlay: boolean;
  userPaused: boolean;
}): boolean {
  return options.autoPlay && !options.userPaused;
}

/** True when Space must pick a rate option instead of toggling playback. */
export function isVideoPlaybackRateMenuTarget(
  target: KeyboardTargetLike | EventTarget | null,
): boolean {
  if (target == null || typeof target !== "object") return false;
  const el = target as KeyboardTargetLike & object;
  if (el.role === "listbox" || el.role === "option") return true;
  if (typeof el.closest === "function") {
    if (el.closest('[role="listbox"]')) return true;
    if (el.closest('[aria-haspopup="listbox"]')) return true;
  }
  return false;
}

export function isEditableKeyboardTarget(
  target: KeyboardTargetLike | EventTarget | null,
): boolean {
  if (target == null || typeof target !== "object") return false;
  const el = target as KeyboardTargetLike & object;
  const tag = el.tagName?.toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (el.isContentEditable) return true;
  if (typeof el.closest === "function" && el.closest('[role="dialog"]')) {
    return true;
  }
  return false;
}

/**
 * True only for targets where letter keys must type (Inspector fields etc.).
 * Viewer chrome `<select>` / buttons are NOT typing targets — D/F/X/C must
 * still work after the rate control was clicked (VIEWER-018 / Serpent-gwp1).
 */
export function isTypingKeyboardTarget(
  target: KeyboardTargetLike | EventTarget | null,
): boolean {
  if (target == null || typeof target !== "object") return false;
  const el = target as KeyboardTargetLike & object;
  const tag = el.tagName?.toUpperCase();
  if (tag === "TEXTAREA") return true;
  if (tag === "INPUT") {
    // Range/checkbox/button inputs are chrome, not typing surfaces.
    const type =
      "type" in el && typeof (el as { type?: unknown }).type === "string"
        ? String((el as { type: string }).type).toLowerCase()
        : "text";
    if (
      type === "button" ||
      type === "checkbox" ||
      type === "radio" ||
      type === "range" ||
      type === "file" ||
      type === "reset" ||
      type === "submit"
    ) {
      return false;
    }
    return true;
  }
  if (el.isContentEditable) return true;
  return false;
}

/**
 * Space toggles play/pause when the viewer is open. The video scrubber is
 * deliberately owned by the viewer shortcut so its native Space behavior
 * cannot turn a scrub operation into a control-only interaction. This applies
 * to every non-editable viewer control; real text fields retain their native
 * semantics.
 */
export function shouldHandleVideoSpaceKey(event: ShortcutEventLike & {
  target: KeyboardTargetLike | EventTarget | null;
}): boolean {
  if (event.repeat) return false;
  if (isEditableKeyboardTarget(event.target)) return false;
  if (isVideoPlaybackRateMenuTarget(event.target)) return false;
  return matchesRuntimeShortcut("viewer.media.play-pause", event) === true;
}

/**
 * Default frame duration when the container does not expose fps
 * (HTMLVideoElement has no standard frame-rate field). 30 fps matches
 * common screen/camera masters and is close enough for editorial stepping.
 */
export const VIDEO_FRAME_STEP_SECONDS = 1 / 30;

/** Default Ctrl+← / Ctrl+→ skip when the jump setting is “by time” (Serpent-sk1). */
export const VIDEO_SKIP_SECONDS = 2;

/**
 * Gap that still counts as one held Ctrl+Arrow. The first OS repeat can
 * arrive hundreds of milliseconds after the initial key; later repeats are
 * faster. While this window is open, the next jump continues from the last
 * commanded time so an in-flight seek does not freeze the step.
 */
export const KEYBOARD_SEEK_REPEAT_GAP_MS = 1200;

export function nextKeyboardSeekBase(
  currentTime: number,
  previous: { time: number; at: number } | null,
  now: number,
): number {
  if (previous !== null && now - previous.at <= KEYBOARD_SEEK_REPEAT_GAP_MS) {
    return previous.time;
  }
  return currentTime;
}

export type VideoKeyboardSeekAction =
  | { kind: "frame"; direction: 1 | -1 }
  | { kind: "skip"; direction: 1 | -1 };

/**
 * D = previous frame, F = next frame (Serpent-soii);
 * Ctrl+←/→ jumps by the seek setting (time or a share of the duration).
 * Capture-phase callers must stopPropagation so shell ←/→ asset nav does not fire.
 * Uses Ctrl (not Cmd) on all platforms per product request.
 */
export function matchVideoPlaybackSeekKey(event: ShortcutEventLike & {
  target: KeyboardTargetLike | EventTarget | null;
}): VideoKeyboardSeekAction | null {
  // Only block true typing surfaces — not viewer chrome select/buttons.
  if (isTypingKeyboardTarget(event.target)) return null;

  // Holding Ctrl+Arrow or frame-step keys repeats smoothly.
  const seekEvent = event.repeat === true ? { ...event, repeat: false } : event;
  if (matchesRuntimeShortcut("viewer.video.seek-back", seekEvent) === true) {
    return { kind: "skip", direction: -1 };
  }
  if (matchesRuntimeShortcut("viewer.video.seek-forward", seekEvent) === true) {
    return { kind: "skip", direction: 1 };
  }
  if (matchesRuntimeShortcut("viewer.video.frame-prev", seekEvent) === true) {
    return { kind: "frame", direction: -1 };
  }
  if (matchesRuntimeShortcut("viewer.video.frame-next", seekEvent) === true) {
    return { kind: "frame", direction: 1 };
  }
  return null;
}

export type VideoPlaybackRateStep = "slower" | "faster";

/** Commands the viewer context menu can run against the open player. */
export type ViewerPlaybackHandle = {
  stepRate(direction: VideoPlaybackRateStep): void;
  seekBy(direction: 1 | -1, unit: "time" | "percent"): void;
  stepFrame?(direction: 1 | -1): void;
};

/**
 * X = slower, C = faster — step within VIDEO_PLAYBACK_RATES (Serpent-soii).
 */
export function matchVideoPlaybackRateKey(event: ShortcutEventLike & {
  target: KeyboardTargetLike | EventTarget | null;
}): VideoPlaybackRateStep | null {
  if (isTypingKeyboardTarget(event.target)) return null;
  if (matchesRuntimeShortcut("viewer.video.rate-slower", event) === true) {
    return "slower";
  }
  if (matchesRuntimeShortcut("viewer.video.rate-faster", event) === true) {
    return "faster";
  }
  return null;
}

/** Frame duration from probe fps, else 1/30. */
export function resolveFrameStepSeconds(fps?: number | null): number {
  if (typeof fps === "number" && Number.isFinite(fps) && fps > 0) {
    return 1 / fps;
  }
  return VIDEO_FRAME_STEP_SECONDS;
}

/**
 * One editorial frame step target. HTMLVideoElement may snap to the nearest
 * keyframe; callers that need a visible advance can retry with a larger step.
 */
export function nextFrameSeekTime(
  currentTime: number,
  duration: number,
  direction: 1 | -1,
  frameStepSeconds: number = VIDEO_FRAME_STEP_SECONDS,
): number {
  const step =
    Number.isFinite(frameStepSeconds) && frameStepSeconds > 0
      ? frameStepSeconds
      : VIDEO_FRAME_STEP_SECONDS;
  return clampScrubTime(currentTime + direction * step, duration);
}

export function stepVideoPlaybackRate(
  current: VideoPlaybackRate,
  step: VideoPlaybackRateStep,
): VideoPlaybackRate {
  const index = VIDEO_PLAYBACK_RATES.indexOf(current);
  const resolvedIndex = index >= 0 ? index : VIDEO_PLAYBACK_RATES.indexOf(1);
  if (step === "slower") {
    return VIDEO_PLAYBACK_RATES[Math.max(0, resolvedIndex - 1)] ?? current;
  }
  return (
    VIDEO_PLAYBACK_RATES[
      Math.min(VIDEO_PLAYBACK_RATES.length - 1, resolvedIndex + 1)
    ] ?? current
  );
}

/** Seconds to add to `currentTime` for a matched seek action. */
export function videoSeekDeltaSeconds(
  action: VideoKeyboardSeekAction,
  frameStepSeconds: number = VIDEO_FRAME_STEP_SECONDS,
  jump: Pick<VideoSeekJumpPreferences, "mode" | "seconds" | "percent"> = DEFAULT_VIDEO_SEEK_JUMP_PREFERENCES,
  durationSeconds = 0,
): number {
  const step =
    action.kind === "frame"
      ? Number.isFinite(frameStepSeconds) && frameStepSeconds > 0
        ? frameStepSeconds
        : VIDEO_FRAME_STEP_SECONDS
      : seekJumpMagnitudeSeconds(jump, durationSeconds);
  return step * action.direction;
}

function seekJumpMagnitudeSeconds(
  jump: Pick<VideoSeekJumpPreferences, "mode" | "seconds" | "percent">,
  durationSeconds: number,
): number {
  if (jump.mode === "percent") {
    if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return 0;
    if (!Number.isFinite(jump.percent) || jump.percent <= 0) return 0;
    return durationSeconds * (jump.percent / 100);
  }
  return Number.isFinite(jump.seconds) && jump.seconds > 0
    ? jump.seconds
    : VIDEO_SKIP_SECONDS;
}

/**
 * One wheel notch on the progress track equals one configured jump.
 * Positive `steps` (wheel down) move earlier.
 */
export function videoWheelSeekTime(
  currentTime: number,
  duration: number,
  steps: number,
  jump: Pick<VideoSeekJumpPreferences, "mode" | "seconds" | "percent"> = DEFAULT_VIDEO_SEEK_JUMP_PREFERENCES,
): number {
  if (!Number.isFinite(steps) || steps === 0) {
    return clampScrubTime(currentTime, duration);
  }
  const direction = steps > 0 ? -1 : 1;
  const count = Math.min(24, Math.abs(Math.trunc(steps)));
  let time = Number.isFinite(currentTime) ? currentTime : 0;
  for (let index = 0; index < count; index += 1) {
    time = clampScrubTime(
      time + videoSeekDeltaSeconds(
        { kind: "skip", direction },
        VIDEO_FRAME_STEP_SECONDS,
        jump,
        duration,
      ),
      duration,
    );
  }
  return time;
}

/** Positive `steps` (wheel down) select a slower rate. */
export function playbackRateAfterWheelSteps(
  current: VideoPlaybackRate,
  steps: number,
): VideoPlaybackRate {
  if (!Number.isFinite(steps) || steps === 0) return current;
  const step: VideoPlaybackRateStep = steps > 0 ? "slower" : "faster";
  let rate = current;
  const count = Math.min(VIDEO_PLAYBACK_RATES.length, Math.abs(Math.trunc(steps)));
  for (let index = 0; index < count; index += 1) {
    rate = stepVideoPlaybackRate(rate, step);
  }
  return rate;
}

export function parsePlaybackRate(value: string): VideoPlaybackRate {
  const parsed = Number(value);
  if ((VIDEO_PLAYBACK_RATES as readonly number[]).includes(parsed)) {
    return parsed as VideoPlaybackRate;
  }
  return 1;
}

/** Geometry of the scrub track, in the same coordinate space as `clientX`. */
export interface ScrubTrackGeometry {
  left: number;
  width: number;
}

/**
 * Convert a pointer's `clientX` into a 0..1 ratio along the scrub track,
 * clamped to the track bounds. Pure so drag math is testable without a DOM.
 */
export function scrubRatioFromClientX(
  clientX: number,
  track: ScrubTrackGeometry,
): number {
  if (!Number.isFinite(track.width) || track.width <= 0) return 0;
  const ratio = (clientX - track.left) / track.width;
  if (!Number.isFinite(ratio)) return 0;
  return Math.min(1, Math.max(0, ratio));
}

/** Ratio (0..1) along the track → seconds, clamped to `[0, duration]`. */
export function scrubTimeFromRatio(ratio: number, duration: number): number {
  if (!Number.isFinite(duration) || duration <= 0) return 0;
  const clampedRatio = Math.min(1, Math.max(0, ratio));
  return clampedRatio * duration;
}

/** Playback time → 0..1 ratio along the track, for rendering fill/thumb. */
export function scrubRatioFromTime(
  currentTime: number,
  duration: number,
): number {
  if (!Number.isFinite(duration) || duration <= 0) return 0;
  if (!Number.isFinite(currentTime) || currentTime <= 0) return 0;
  return Math.min(1, currentTime / duration);
}

/** Clamp a seek target (e.g. from arrow-key stepping) to `[0, duration]`. */
export function clampScrubTime(time: number, duration: number): number {
  if (!Number.isFinite(duration) || duration <= 0) return 0;
  if (!Number.isFinite(time)) return 0;
  return Math.min(duration, Math.max(0, time));
}

/** `mm:ss`, growing to `h:mm:ss` past one hour. Non-finite input → `0:00`. */
export function formatVideoClockTime(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds < 0) return "0:00";
  const whole = Math.floor(totalSeconds);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const seconds = whole % 60;
  const pad = (value: number) => String(value).padStart(2, "0");
  return hours > 0
    ? `${hours}:${pad(minutes)}:${pad(seconds)}`
    : `${minutes}:${pad(seconds)}`;
}
