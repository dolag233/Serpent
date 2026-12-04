export function assetFilenameFromRelativePath(relativeFilePath: string): string {
  const slashIndex = relativeFilePath.lastIndexOf('/');
  const backslashIndex = relativeFilePath.lastIndexOf('\\');
  const separatorIndex = Math.max(slashIndex, backslashIndex);
  return separatorIndex >= 0 ? relativeFilePath.slice(separatorIndex + 1) : relativeFilePath;
}

/**
 * Encodes a relative asset path into a deterministic UTF-8 sortable key based
 * ONLY on its filename (ignoring parent directories), with case-insensitive
 * natural numeric ordering (e.g. 图01 < 图02 < 图03 < 图10).
 */
export function assetFilenameSortKey(relativeFilePath: string): string {
  const filename = assetFilenameFromRelativePath(relativeFilePath);
  const lower = filename.toLowerCase();
  let key = '';
  let index = 0;

  while (index < lower.length) {
    const code = lower.charCodeAt(index);
    if (code >= 48 && code <= 57) {
      let runEnd = index + 1;
      while (runEnd < lower.length) {
        const nextCode = lower.charCodeAt(runEnd);
        if (nextCode < 48 || nextCode > 57) break;
        runEnd++;
      }
      let significantStart = index;
      while (significantStart < runEnd - 1 && lower.charCodeAt(significantStart) === 48) {
        significantStart++;
      }
      const digits = lower.slice(significantStart, runEnd);
      const lengthPrefix = String(Math.min(digits.length, 9999)).padStart(4, '0');
      key += `0${lengthPrefix}${digits}`;
      index = runEnd;
    } else {
      let runEnd = index + 1;
      while (runEnd < lower.length) {
        const nextCode = lower.charCodeAt(runEnd);
        if (nextCode >= 48 && nextCode <= 57) break;
        runEnd++;
      }
      key += lower.slice(index, runEnd);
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
