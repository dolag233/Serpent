export function assetFilenameFromRelativePath(relativeFilePath: string): string {
  const slashIndex = relativeFilePath.lastIndexOf('/');
  const backslashIndex = relativeFilePath.lastIndexOf('\\');
  const separatorIndex = slashIndex > backslashIndex ? slashIndex : backslashIndex;
  return separatorIndex >= 0 ? relativeFilePath.slice(separatorIndex + 1) : relativeFilePath;
}

/**
 * Extracts a lowercase file extension (without the leading dot) from the
 * basename only so dotted parent directories never affect the sort key.
 * Returns an empty string for extensionless names, dotfiles (e.g. `.gitignore`),
 * and names ending with a trailing dot.
 */
export function assetExtensionSortKey(relativeFilePath: string): string {
  const filename = assetFilenameFromRelativePath(relativeFilePath);
  const dotIndex = filename.lastIndexOf('.');
  if (dotIndex <= 0 || dotIndex === filename.length - 1) {
    return '';
  }
  return filename.slice(dotIndex + 1).toLowerCase();
}

const ZERO_PAD_PREFIXES = [
  '00000',
  '00001',
  '00002',
  '00003',
  '00004',
  '00005',
  '00006',
  '00007',
  '00008',
  '00009',
  '00010',
  '00011',
  '00012',
  '00013',
  '00014',
  '00015',
  '00016',
] as const;

function digitLengthPrefix(length: number): string {
  if (length < ZERO_PAD_PREFIXES.length) {
    return ZERO_PAD_PREFIXES[length]!;
  }
  return `0${String(Math.min(length, 9999)).padStart(4, '0')}`;
}

/**
 * Encodes a relative asset path into a deterministic UTF-8 sortable key based
 * ONLY on its filename (ignoring parent directories), with case-insensitive
 * natural numeric ordering (e.g. 图01 < 图02 < 图03 < 图10).
 */
export function assetFilenameSortKey(relativeFilePath: string): string {
  const filename = assetFilenameFromRelativePath(relativeFilePath);
  const lower = filename.toLowerCase();
  const len = lower.length;
  let key = '';
  let index = 0;

  while (index < len) {
    const code = lower.charCodeAt(index);
    if (code >= 48 && code <= 57) {
      let runEnd = index + 1;
      while (runEnd < len) {
        const nextCode = lower.charCodeAt(runEnd);
        if (nextCode < 48 || nextCode > 57) break;
        runEnd += 1;
      }
      let significantStart = index;
      while (significantStart < runEnd - 1 && lower.charCodeAt(significantStart) === 48) {
        significantStart += 1;
      }
      const digitLen = runEnd - significantStart;
      key += digitLengthPrefix(digitLen) + lower.slice(significantStart, runEnd);
      index = runEnd;
    } else {
      let runEnd = index + 1;
      while (runEnd < len) {
        const nextCode = lower.charCodeAt(runEnd);
        if (nextCode >= 48 && nextCode <= 57) break;
        runEnd += 1;
      }
      key += index === 0 && runEnd === len ? lower : lower.slice(index, runEnd);
      index = runEnd;
    }
  }

  return `${key}\u0001${filename}`;
}

export function compareAssetFilenames(
  leftRelativePath: string,
  rightRelativePath: string,
): number {
  const leftKey = assetFilenameSortKey(leftRelativePath);
  const rightKey = assetFilenameSortKey(rightRelativePath);
  if (leftKey !== rightKey) {
    return leftKey < rightKey ? -1 : 1;
  }
  if (leftRelativePath !== rightRelativePath) {
    return leftRelativePath < rightRelativePath ? -1 : 1;
  }
  return 0;
}
