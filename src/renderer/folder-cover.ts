import { resolveAssetThumbnailUrl } from "../shared/asset-preview";
import type { FolderBrowseEntry } from "../shared/asset-types";
import type { FolderNavigationCover } from "../shared/library-navigation";

/**
 * Point sidebar/breadcrumb covers at a thumbnail that just became ready.
 * Folders that do not use this asset are left unchanged.
 */
export function patchFolderNavigationCoverArtifact(
  covers: readonly FolderNavigationCover[],
  assetId: string,
  artifactId: string,
): { covers: FolderNavigationCover[]; changed: boolean } {
  let changed = false;
  const next = covers.map((cover) => {
    if (cover.assetId !== assetId || cover.artifactId === artifactId) return cover;
    changed = true;
    return { ...cover, artifactId };
  });
  return { covers: changed ? next : [...covers], changed };
}

/** Cover image stored with the library, addressed without a filesystem path. */
export function folderCustomCoverSrc(
  libraryId: string,
  folderId: string,
  token: string,
): string {
  const url = new URL(`serpent://folder-cover/${encodeURIComponent(libraryId)}`);
  url.searchParams.set("folder", folderId);
  url.searchParams.set("v", token);
  return url.toString();
}

/** Custom cover when one is stored; otherwise the first automatic cover. */
export function folderCoverImageSrc(
  libraryId: string,
  entry: Pick<
    FolderBrowseEntry,
    | "folderId"
    | "coverArtifactIds"
    | "coverSourcePreviews"
    | "hasCustomCover"
    | "customCoverToken"
    | "customCoverAssetId"
    | "customCoverArtifactId"
    | "customCoverSourcePreview"
  >,
): string | null {
  if (entry.customCoverAssetId) {
    return resolveAssetThumbnailUrl(libraryId, {
      assetId: entry.customCoverSourcePreview?.assetId ?? entry.customCoverAssetId,
      thumbnailArtifactId: entry.customCoverArtifactId,
      previewKind: entry.customCoverSourcePreview ? "source" : null,
      previewRevisionId: entry.customCoverSourcePreview?.revisionId,
    });
  } else if (entry.hasCustomCover && entry.customCoverToken) {
    return folderCustomCoverSrc(libraryId, entry.folderId, entry.customCoverToken);
  }
  return folderAutomaticCoverSrc(libraryId, entry);
}

/** Automatic cover, ignoring a stored custom cover. Used when that image fails to load. */
export function folderAutomaticCoverSrc(
  libraryId: string,
  entry: Pick<FolderBrowseEntry, "coverArtifactIds" | "coverSourcePreviews">,
): string | null {
  const source = entry.coverSourcePreviews?.[0];
  return resolveAssetThumbnailUrl(libraryId, {
    assetId: source?.assetId,
    thumbnailArtifactId: entry.coverArtifactIds[0] ?? null,
    previewKind: source ? "source" : null,
    previewRevisionId: source?.revisionId,
  });
}

/** Folder targets that actually have a custom cover and can be restored. */
export function folderCoverClearTargets(
  folderIds: readonly string[],
  customCoverFolderIds: ReadonlySet<string>,
): string[] {
  return folderIds.filter((folderId) => customCoverFolderIds.has(folderId));
}
