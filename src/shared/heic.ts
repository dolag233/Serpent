/**
 * Browser-safe HEIC/HEIF format helpers shared across Renderer, Main, and Worker.
 */

export const HEIC_IMAGE_EXTENSIONS = ['.heic', '.heif'] as const;

const heicExtensionSet = new Set<string>(HEIC_IMAGE_EXTENSIONS);

export function isHeicImageExtension(extensionOrFilename: string): boolean {
  const lower = extensionOrFilename.toLowerCase();
  const lastDot = lower.lastIndexOf('.');
  const ext = lastDot >= 0 ? lower.slice(lastDot) : lower;
  return heicExtensionSet.has(ext);
}

export function heicMimeForExtension(extensionOrFilename: string): string | null {
  const lower = extensionOrFilename.toLowerCase();
  const lastDot = lower.lastIndexOf('.');
  const ext = lastDot >= 0 ? lower.slice(lastDot) : lower;
  if (ext === '.heic') return 'image/heic';
  if (ext === '.heif') return 'image/heif';
  return null;
}
