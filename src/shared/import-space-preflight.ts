/**
 * Computes the largest deterministic prefix of an import that fits in the
 * destination's currently available space. Source enumeration supplies files
 * in import order; this helper does not inspect paths or touch the filesystem.
 */
export type ImportSpacePreflightResult =
  | { kind: "fits"; requiredBytes: number; availableBytes: number }
  | {
      kind: "insufficient";
      requiredBytes: number;
      availableBytes: number;
      importFirstCount: number;
    };

export function preflightImportSpace(
  entries: readonly { byteSize: number }[],
  availableBytes: number,
): ImportSpacePreflightResult {
  if (!Number.isSafeInteger(availableBytes) || availableBytes < 0) {
    throw new RangeError("Available disk space must be a nonnegative safe integer.");
  }

  let requiredBytes = 0;
  for (const entry of entries) {
    if (!Number.isSafeInteger(entry.byteSize) || entry.byteSize < 0) {
      throw new RangeError("Import file size must be a nonnegative safe integer.");
    }
    requiredBytes += entry.byteSize;
    if (!Number.isSafeInteger(requiredBytes)) {
      throw new RangeError("Total import size exceeds the supported range.");
    }
  }

  if (requiredBytes <= availableBytes) {
    return { kind: "fits", requiredBytes, availableBytes };
  }

  let importFirstCount = 0;
  let prefixBytes = 0;
  for (const entry of entries) {
    if (prefixBytes + entry.byteSize > availableBytes) break;
    prefixBytes += entry.byteSize;
    importFirstCount += 1;
  }

  // The offer is specifically a prefix, so later smaller files are not
  // considered after the first file that would exceed the available space.
  return {
    kind: "insufficient",
    requiredBytes,
    availableBytes,
    importFirstCount,
  };
}
