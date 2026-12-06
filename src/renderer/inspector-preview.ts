import type { AssetSummary } from "../shared/asset-types";
import { resolveAssetThumbnailUrl } from "../shared/asset-preview";
import type { RendererLibrarySummary } from "../shared/protocol/responses";

export function resolveInspectorPreviewSrc(
  asset: Pick<AssetSummary, "thumbnailStatus" | "thumbnailArtifactId">
    & Partial<
      Pick<
        AssetSummary,
        | "assetId"
        | "mediaType"
        | "availability"
        | "deletedAt"
        | "previewKind"
        | "previewRevisionId"
      >
    >,
  library: Pick<RendererLibrarySummary, "libraryId"> | null | undefined,
): string | null {
  return resolveAssetThumbnailUrl(library?.libraryId, asset);
}
