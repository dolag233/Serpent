import type { CSSProperties } from "react";

/**
 * Compute the scale that fits an image into a viewport using contain
 * (longest edge touches the window; the other edge may have letterbox).
 */
export function fitContainScale(
  imageWidth: number,
  imageHeight: number,
  viewportWidth: number,
  viewportHeight: number,
): number {
  if (
    imageWidth <= 0 ||
    imageHeight <= 0 ||
    viewportWidth <= 0 ||
    viewportHeight <= 0
  ) {
    return 0;
  }
  return Math.min(viewportWidth / imageWidth, viewportHeight / imageHeight);
}

/** The scale range shared by wheel, keyboard, and the viewer range control. */
export const VIEWER_MIN_SCALE = 0.05;
export const VIEWER_MAX_SCALE = 8;

/** Clamp a zoom scale between actual-size floor/ceiling for the viewer. */
export function clampViewerScale(scale: number): number {
  return Math.min(VIEWER_MAX_SCALE, Math.max(VIEWER_MIN_SCALE, scale));
}

/**
 * Clamp pan so the image cannot be dragged past the viewport edges.
 * When the scaled image is smaller than the viewport on an axis, that
 * axis is locked to 0 (centered).
 */
export function clampViewerPan(
  x: number,
  y: number,
  imageWidth: number,
  imageHeight: number,
  scale: number,
  viewportWidth: number,
  viewportHeight: number,
): { x: number; y: number } {
  if (
    imageWidth <= 0 ||
    imageHeight <= 0 ||
    scale <= 0 ||
    viewportWidth <= 0 ||
    viewportHeight <= 0
  ) {
    return { x: 0, y: 0 };
  }
  const displayW = imageWidth * scale;
  const displayH = imageHeight * scale;
  const maxX = Math.max(0, (displayW - viewportWidth) / 2);
  const maxY = Math.max(0, (displayH - viewportHeight) / 2);
  return {
    x: Math.min(maxX, Math.max(-maxX, x)) || 0,
    y: Math.min(maxY, Math.max(-maxY, y)) || 0,
  };
}

/** True when the current scale is effectively the fit scale. */
export function isAtFitScale(scale: number, fitScale: number): boolean {
  if (fitScale <= 0) return false;
  return Math.abs(scale - fitScale) <= Math.max(0.001, fitScale * 0.02);
}

/**
 * Resolves the media box style for zoom/pan viewer surfaces.
 *
 * When resting at fit-to-window (no pan offset, even quarter-turns), delegates
 * containment sizing to CSS (`width: 100%; height: 100%; object-fit: contain`)
 * so Blink resizes the picture in the exact same frame as the container rather
 * than lagging one async `ResizeObserver -> setState` render behind.
 *
 * When zoomed or panned, keeps CSS `width`/`height` fixed at the intrinsic
 * media dimensions (`naturalWidth × naturalHeight`) and drives zoom + pan
 * purely via GPU-composited `transform: translate3d(...) scale(...)` so Blink
 * never performs Main-Thread Layout or PaintChunk re-recording per zoom step.
 */
export function resolveViewerFittedMediaStyle(input: {
  naturalWidth: number;
  naturalHeight: number;
  scale: number;
  fitScale: number;
  x: number;
  y: number;
  quarterTurns: number;
  transformCss: string;
}): CSSProperties | undefined {
  if (input.naturalWidth <= 0 || input.naturalHeight <= 0 || input.scale <= 0) {
    return undefined;
  }
  const canUseCssContain =
    input.fitScale > 0
    && input.quarterTurns % 2 === 0
    && input.x === 0
    && input.y === 0
    && isAtFitScale(input.scale, input.fitScale);

  if (canUseCssContain) {
    return {
      width: "100%",
      height: "100%",
      maxWidth: "100%",
      maxHeight: "100%",
      objectFit: "contain",
      transform: input.transformCss,
      transformOrigin: "center center",
    };
  }

  return {
    width: input.naturalWidth,
    height: input.naturalHeight,
    maxWidth: "none",
    maxHeight: "none",
    transform: `translate3d(${input.x}px, ${input.y}px, 0) scale(${input.scale}) ${input.transformCss}`,
    transformOrigin: "center center",
  };
}
