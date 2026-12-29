/**
 * Thumbnail target dimension policy.
 *
 * - Normal aspect ratios (<= 2:1): cap the long edge at 512px.
 * - Extreme aspect ratios (tall/wide strips): if scaling to a 512px long edge
 *   would reduce the short edge below 256px, target a 256px short edge instead
 *   while capping the long edge at 2048px.
 * - Never enlarge beyond the source image dimensions.
 */
export const THUMBNAIL_TARGET_LONG_EDGE_PX = 512;
export const THUMBNAIL_MIN_SHORT_EDGE_PX = 256;
export const THUMBNAIL_MAX_LONG_EDGE_PX = 2048;
export const THUMBNAIL_DIMENSION_TOLERANCE_PX = 2;

export interface ThumbnailTargetDimensions {
  width: number;
  height: number;
}

export function computeThumbnailDimensions(
  inputWidth: number,
  inputHeight: number,
): ThumbnailTargetDimensions | null {
  if (
    !Number.isFinite(inputWidth) ||
    !Number.isFinite(inputHeight) ||
    inputWidth <= 0 ||
    inputHeight <= 0
  ) {
    return null;
  }

  const longEdge = Math.max(inputWidth, inputHeight);
  const shortEdge = Math.min(inputWidth, inputHeight);

  let scale = Math.min(1, THUMBNAIL_TARGET_LONG_EDGE_PX / longEdge);
  if (shortEdge * scale < THUMBNAIL_MIN_SHORT_EDGE_PX) {
    const shortEdgeScale = THUMBNAIL_MIN_SHORT_EDGE_PX / shortEdge;
    const maxLongEdgeScale = THUMBNAIL_MAX_LONG_EDGE_PX / longEdge;
    scale = Math.min(1, shortEdgeScale, maxLongEdgeScale);
  }

  return {
    width: Math.max(1, Math.round(inputWidth * scale)),
    height: Math.max(1, Math.round(inputHeight * scale)),
  };
}

export function thumbnailNeedsRegenerationForDimensions(input: {
  sourceWidth: number | null | undefined;
  sourceHeight: number | null | undefined;
  thumbnailWidth: number | null | undefined;
  thumbnailHeight: number | null | undefined;
}): boolean {
  if (
    !input.sourceWidth ||
    !input.sourceHeight ||
    !input.thumbnailWidth ||
    !input.thumbnailHeight
  ) {
    return false;
  }
  const target = computeThumbnailDimensions(input.sourceWidth, input.sourceHeight);
  if (!target) return false;
  const targetLong = Math.max(target.width, target.height);
  const targetShort = Math.min(target.width, target.height);
  const actualLong = Math.max(input.thumbnailWidth, input.thumbnailHeight);
  const actualShort = Math.min(input.thumbnailWidth, input.thumbnailHeight);
  return (
    actualLong + THUMBNAIL_DIMENSION_TOLERANCE_PX < targetLong ||
    actualShort + THUMBNAIL_DIMENSION_TOLERANCE_PX < targetShort
  );
}
