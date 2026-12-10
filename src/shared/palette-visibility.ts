/**
 * Auto-palette eligibility for assets that have visual content.
 * Documents are currently PDF/HTML, and models are the supported 3D formats.
 */

export type AssetMediaType = "image" | "video" | "audio" | "text" | "model" | "document" | "font" | "webpage" | "other";

/** True when a single asset media kind may produce or show an auto palette. */
export function mediaTypeSupportsAutoPalette(
  mediaType: AssetMediaType | null | undefined,
): boolean {
  return (
    mediaType === "image"
    || mediaType === "video"
    || mediaType === "model"
    || mediaType === "document"
    || mediaType === "webpage"
  );
}

/**
 * True when the Inspector (or any palette entry) should render the palette section.
 * Multi-select hides the auto color palette completely so users are not misled
 * by a single-asset swatch bar; empty or non-visual selections also hide chrome.
 */
export function shouldShowAutoPaletteSection(
  mediaTypes: readonly (AssetMediaType | null | undefined)[],
): boolean {
  if (mediaTypes.length !== 1) {
    return false;
  }
  return mediaTypeSupportsAutoPalette(mediaTypes[0]);
}
