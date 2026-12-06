import { resolveAssetThumbnailUrl } from "../shared/asset-preview";
import type { ImageSequenceSummary } from "../shared/asset-types";

type SequenceFrame = ImageSequenceSummary["frames"][number];

/** Resolve one sequence frame without falling back to another frame's URL. */
export function resolveSequenceFrameUrl(
  libraryId: string,
  frame: Pick<SequenceFrame, "assetId" | "thumbnailArtifactId" | "previewKind" | "previewRevisionId">,
): string | null {
  return resolveAssetThumbnailUrl(libraryId, frame);
}
