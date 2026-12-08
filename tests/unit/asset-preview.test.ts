import { describe, expect, it } from "vitest";

import {
  assetPreviewArtifactUrl,
  assetSourcePreviewUrl,
  resolveAssetThumbnail,
  resolveAssetThumbnailUrl,
  resolveSourceDirectRoute,
} from "../../src/shared/asset-preview";

describe("shared asset-preview interface", () => {
  it("resolves ready artifact and layout snapshot fallbacks with failure guards", () => {
    expect(
      resolveAssetThumbnail("lib-1", {
        assetId: "a1",
        mediaType: "image",
        thumbnailStatus: "ready",
        thumbnailArtifactId: "art-1",
      }),
    ).toEqual({
      url: assetPreviewArtifactUrl("lib-1", "art-1"),
      kind: "artifact",
    });

    expect(
      resolveAssetThumbnail("lib-1", {
        assetId: "a1",
        mediaType: "video",
        thumbnailStatus: "pending",
        thumbnailArtifactId: null,
        layoutPreviewArtifactId: "layout-1",
      }),
    ).toEqual({
      url: assetPreviewArtifactUrl("lib-1", "layout-1"),
      kind: "artifact",
    });

    expect(
      resolveAssetThumbnail("lib-1", {
        assetId: "a1",
        mediaType: "image",
        thumbnailStatus: "failed",
        thumbnailArtifactId: "art-1",
        layoutPreviewArtifactId: "layout-1",
      }),
    ).toEqual({ url: null, kind: null });
  });

  it("resolves statusless items (layout entries, duplicates, sequence frames)", () => {
    expect(
      resolveAssetThumbnailUrl("lib-1", {
        assetId: "a1",
        previewArtifactId: "layout-art",
        previewKind: "source",
        previewRevisionId: "rev-1",
      }),
    ).toBe("serpent://preview/lib-1/layout-art");

    expect(
      resolveAssetThumbnailUrl("lib-1", {
        assetId: "a2",
        thumbnailArtifactId: null,
        previewKind: "source",
        previewRevisionId: "rev 2/a",
      }),
    ).toBe(assetSourcePreviewUrl("lib-1", "a2", "rev 2/a"));
  });

  it("blocks source-direct fallback for missing, trashed, non-image, or unmarked items", () => {
    const base = {
      assetId: "a1",
      mediaType: "image" as const,
      thumbnailStatus: null,
      thumbnailArtifactId: null,
      previewKind: "source" as const,
      previewRevisionId: "rev-1",
    };

    expect(resolveAssetThumbnailUrl("lib-1", { ...base, availability: "missing" })).toBeNull();
    expect(resolveAssetThumbnailUrl("lib-1", { ...base, deletedAt: "2026-01-01T00:00:00Z" })).toBeNull();
    expect(resolveAssetThumbnailUrl("lib-1", { ...base, mediaType: "video" })).toBeNull();
    expect(resolveAssetThumbnailUrl("lib-1", { ...base, previewKind: null })).toBeNull();
    expect(resolveAssetThumbnailUrl("lib-1", { ...base, previewKind: undefined })).toBeNull();
    expect(resolveAssetThumbnailUrl(null, base)).toBeNull();
  });

  it("decides source-direct routing in resolveSourceDirectRoute consistently", () => {
    expect(
      resolveSourceDirectRoute({
        fileName: "small.png",
        mediaType: "image",
        byteSize: 1024,
        width: 512,
        height: 512,
        revisionId: "rev-1",
        availability: "available",
        deletedAt: null,
      }),
    ).toEqual({ previewKind: "source", previewRevisionId: "rev-1" });

    expect(
      resolveSourceDirectRoute({
        fileName: "small.png",
        mediaType: "image",
        byteSize: 1024,
        width: 512,
        height: 512,
        revisionId: "rev-1",
        availability: "missing",
      }),
    ).toBeNull();

    expect(
      resolveSourceDirectRoute({
        fileName: "small.png",
        mediaType: "image",
        byteSize: 1024,
        width: 512,
        height: 512,
        revisionId: "rev-1",
        deletedAt: "2026-01-01T00:00:00Z",
      }),
    ).toBeNull();

    expect(
      resolveSourceDirectRoute({
        fileName: "huge.png",
        mediaType: "image",
        byteSize: 5 * 1024 * 1024,
        width: 512,
        height: 512,
        revisionId: "rev-1",
      }),
    ).toBeNull();
  });
});
