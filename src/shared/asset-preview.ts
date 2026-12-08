import { isSourceDirectPreview, type SourceDirectPreviewInput } from "./preview-policy";

export type AssetPreviewMediaType = SourceDirectPreviewInput["mediaType"];
export type AssetPreviewAvailability = "available" | "missing";
export type AssetThumbnailStatus = "ready" | "pending" | "failed";
export type AssetPreviewSourceKind = "artifact" | "source";

/**
 * Canonical URL for a pre-generated thumbnail, poster, or waveform artifact.
 */
export function assetPreviewArtifactUrl(
  libraryId: string,
  artifactId: string,
): string {
  return `serpent://preview/${libraryId}/${artifactId}`;
}

/**
 * Canonical URL for a revision-pinned source-direct image preview.
 */
export function assetSourcePreviewUrl(
  libraryId: string,
  assetId: string,
  revisionId: string,
): string {
  return `serpent://source/${libraryId}/${assetId}?revision=${encodeURIComponent(revisionId)}`;
}

export type SourceDirectPreviewRoute = Readonly<{
  previewKind: "source";
  previewRevisionId: string;
}>;

export type SourceDirectRouteInput = SourceDirectPreviewInput &
  Readonly<{
    revisionId: string | null | undefined;
    availability?: AssetPreviewAvailability | null;
    deletedAt?: string | null;
  }>;

/**
 * Single decision point for whether an asset may render its thumbnail straight
 * from the original file (bounded source-direct policy) and under which
 * revision token.
 */
export function resolveSourceDirectRoute(
  input: SourceDirectRouteInput,
): SourceDirectPreviewRoute | null {
  if (!input.revisionId) return null;
  if (input.availability && input.availability !== "available") return null;
  if (input.deletedAt) return null;
  if (!isSourceDirectPreview(input)) return null;
  return {
    previewKind: "source",
    previewRevisionId: input.revisionId,
  };
}

export interface AssetThumbnailInput {
  assetId?: string | null;
  mediaType?: AssetPreviewMediaType | null;
  availability?: AssetPreviewAvailability | null;
  deletedAt?: string | null;
  thumbnailStatus?: AssetThumbnailStatus | null;
  thumbnailArtifactId?: string | null;
  /** Compact layout snapshot artifact (for example `BrowseLayoutEntry.previewArtifactId`). */
  previewArtifactId?: string | null;
  /** Same-session layout artifact fallback while full AssetSummary pages catch up. */
  layoutPreviewArtifactId?: string | null;
  previewKind?: "source" | null;
  previewRevisionId?: string | null;
}

export type ResolvedAssetThumbnail = Readonly<{
  url: string | null;
  kind: AssetPreviewSourceKind | null;
}>;

/**
 * Unified thumbnail URL resolver for every UI surface (grid cards, layout
 * placeholders, inspector, duplicate finder, sequence frames, folder cover
 * picker, conflict dialogs, etc.).
 */
export function resolveAssetThumbnail(
  libraryId: string | null | undefined,
  asset: AssetThumbnailInput | null | undefined,
): ResolvedAssetThumbnail {
  if (!libraryId || !asset) return { url: null, kind: null };

  const primaryArtifact = asset.thumbnailArtifactId ?? asset.previewArtifactId ?? null;
  const layoutArtifact = asset.layoutPreviewArtifactId ?? null;

  if (asset.thumbnailStatus !== undefined) {
    if (asset.thumbnailStatus === "ready") {
      const readyArtifact = primaryArtifact ?? layoutArtifact;
      if (readyArtifact) {
        return {
          url: assetPreviewArtifactUrl(libraryId, readyArtifact),
          kind: "artifact",
        };
      }
    }
    if (asset.thumbnailStatus !== "failed" && layoutArtifact) {
      return {
        url: assetPreviewArtifactUrl(libraryId, layoutArtifact),
        kind: "artifact",
      };
    }
  } else {
    const readyArtifact = primaryArtifact ?? layoutArtifact;
    if (readyArtifact) {
      return {
        url: assetPreviewArtifactUrl(libraryId, readyArtifact),
        kind: "artifact",
      };
    }
  }

  const imageAllowed = !asset.mediaType || asset.mediaType === "image";
  if (
    asset.assetId
    && asset.previewKind === "source"
    && asset.previewRevisionId
    && imageAllowed
    && asset.availability !== "missing"
    && !asset.deletedAt
  ) {
    return {
      url: assetSourcePreviewUrl(libraryId, asset.assetId, asset.previewRevisionId),
      kind: "source",
    };
  }

  return { url: null, kind: null };
}

/**
 * Convenience wrapper that returns the resolved thumbnail URL string, or `null`
 * when no thumbnail artifact or eligible source-direct image exists.
 */
export function resolveAssetThumbnailUrl(
  libraryId: string | null | undefined,
  asset: AssetThumbnailInput | null | undefined,
): string | null {
  return resolveAssetThumbnail(libraryId, asset).url;
}
