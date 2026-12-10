import { SPRITE_SHEET_LIMITS, type AssetSummary, type SpriteSheetMetadata } from '../shared/asset-types';

export { SPRITE_SHEET_LIMITS };

export const DEFAULT_SPRITE_SHEET: SpriteSheetMetadata = {
  rows: 4,
  cols: 4,
  frameCount: 16,
  fps: 12,
};

export interface SpriteFrameRect {
  index: number;
  row: number;
  col: number;
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

export function isSpriteEligibleAsset(asset: Pick<AssetSummary, 'mediaType'>): boolean {
  return asset.mediaType === 'image';
}

export function normalizeSpriteSheetInput(input: {
  rows: number;
  cols: number;
  frameCount: number;
  fps: number;
}): SpriteSheetMetadata {
  const rows = Number.isFinite(input.rows)
    ? Math.max(SPRITE_SHEET_LIMITS.minRows, Math.min(SPRITE_SHEET_LIMITS.maxRows, Math.round(input.rows)))
    : SPRITE_SHEET_LIMITS.minRows;
  const cols = Number.isFinite(input.cols)
    ? Math.max(SPRITE_SHEET_LIMITS.minCols, Math.min(SPRITE_SHEET_LIMITS.maxCols, Math.round(input.cols)))
    : SPRITE_SHEET_LIMITS.minCols;
  const maxFrames = Math.min(SPRITE_SHEET_LIMITS.maxFrameCount, rows * cols);
  const frameCount = Number.isFinite(input.frameCount)
    ? Math.max(SPRITE_SHEET_LIMITS.minFrameCount, Math.min(maxFrames, Math.round(input.frameCount)))
    : maxFrames;
  const fps = Number.isFinite(input.fps)
    ? Math.max(SPRITE_SHEET_LIMITS.minFps, Math.min(SPRITE_SHEET_LIMITS.maxFps, Math.round(input.fps * 100) / 100))
    : 12;
  return { rows, cols, frameCount, fps };
}

export function computeSpriteFrameRect(
  imageWidth: number,
  imageHeight: number,
  sprite: SpriteSheetMetadata,
  frameIndex: number,
): SpriteFrameRect {
  const safeCount = Math.max(1, sprite.frameCount);
  const index = ((Math.trunc(frameIndex) % safeCount) + safeCount) % safeCount;
  const row = Math.floor(index / sprite.cols);
  const col = index % sprite.cols;
  const x0 = Math.round((col * imageWidth) / sprite.cols);
  const x1 = Math.round(((col + 1) * imageWidth) / sprite.cols);
  const y0 = Math.round((row * imageHeight) / sprite.rows);
  const y1 = Math.round(((row + 1) * imageHeight) / sprite.rows);
  return {
    index,
    row,
    col,
    sx: x0,
    sy: y0,
    sw: Math.max(1, x1 - x0),
    sh: Math.max(1, y1 - y0),
  };
}

export function spriteTimelineDurationMs(sprite: SpriteSheetMetadata): number {
  return (Math.max(1, sprite.frameCount) / Math.max(1, sprite.fps)) * 1000;
}

export function spriteFrameIndexAtTime(
  sprite: SpriteSheetMetadata,
  timeMs: number,
): number {
  const safeCount = Math.max(1, sprite.frameCount);
  const duration = spriteTimelineDurationMs(sprite);
  if (!Number.isFinite(timeMs) || duration <= 0) return 0;
  const wrapped = ((timeMs % duration) + duration) % duration;
  const idx = Math.floor((wrapped * Math.max(1, sprite.fps)) / 1000);
  return Math.max(0, Math.min(safeCount - 1, idx));
}

export function spriteTimeAtFrameStart(
  sprite: SpriteSheetMetadata,
  frameIndex: number,
): number {
  const safeCount = Math.max(1, sprite.frameCount);
  const clamped = ((Math.trunc(frameIndex) % safeCount) + safeCount) % safeCount;
  return (clamped / Math.max(1, sprite.fps)) * 1000;
}

export function spriteAdjacentFrameIndex(
  currentIndex: number,
  frameCount: number,
  delta: number,
): number {
  const safeCount = Math.max(1, frameCount);
  return (((Math.trunc(currentIndex) + delta) % safeCount) + safeCount) % safeCount;
}

function parseFilenameSpriteHint(
  fileName: string | undefined,
  defaultFps: number,
): SpriteSheetMetadata | null {
  if (!fileName) return null;
  const match = /(?:^|[_\-\s.])(\d{1,2})[xX×](\d{1,2})(?:[_\-\s.]*(\d{1,4})f)?(?:[_\-\s.]|$)/u.exec(
    fileName.replace(/\.[^.]+$/u, ''),
  );
  if (!match) return null;
  const cols = Number(match[1]);
  const rows = Number(match[2]);
  if (cols < 1 || cols > 32 || rows < 1 || rows > 32 || cols * rows < 2) {
    return null;
  }
  const frameCount = match[3] ? Number(match[3]) : cols * rows;
  return normalizeSpriteSheetInput({ rows, cols, frameCount, fps: defaultFps });
}

function computeSeamExcess(diffProfile: Float64Array, span: number, count: number): {
  meanExcess: number;
  minExcess: number;
  meanAbsDiff: number;
} {
  if (count <= 1) return { meanExcess: 0, minExcess: 0, meanAbsDiff: 0 };
  let excessSum = 0;
  let absSum = 0;
  let minExcess = Infinity;
  for (let k = 1; k < count; k++) {
    const pos = Math.round((k * span) / count);
    const center = Math.max(1, Math.min(span - 1, pos));
    let localPeak = 0;
    for (let dx = -1; dx <= 1; dx++) {
      const idx = Math.max(1, Math.min(span - 1, center + dx));
      if (diffProfile[idx]! > localPeak) localPeak = diffProfile[idx]!;
    }
    let neighborSum = 0;
    let neighborN = 0;
    for (const offset of [-3, -2, 2, 3]) {
      const idx = center + offset;
      if (idx >= 1 && idx < span) {
        neighborSum += diffProfile[idx]!;
        neighborN += 1;
      }
    }
    const neighborMean = neighborN > 0 ? neighborSum / neighborN : 0;
    const excess = Math.max(0, localPeak - neighborMean);
    excessSum += excess;
    absSum += localPeak;
    if (excess < minExcess) minExcess = excess;
  }
  const dividers = count - 1;
  return {
    meanExcess: excessSum / dividers,
    minExcess: minExcess === Infinity ? 0 : minExcess,
    meanAbsDiff: absSum / dividers,
  };
}

function isCellEmpty(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  cols: number,
  rows: number,
  row: number,
  col: number,
): boolean {
  const x0 = Math.round((col * width) / cols);
  const x1 = Math.round(((col + 1) * width) / cols);
  const y0 = Math.round((row * height) / rows);
  const y1 = Math.round(((row + 1) * height) / rows);
  const insetX = Math.max(0, Math.floor((x1 - x0) * 0.1));
  const insetY = Math.max(0, Math.floor((y1 - y0) * 0.1));
  const sx = Math.min(x1 - 1, x0 + insetX);
  const ex = Math.max(sx + 1, x1 - insetX);
  const sy = Math.min(y1 - 1, y0 + insetY);
  const ey = Math.max(sy + 1, y1 - insetY);

  let count = 0;
  let transparentCount = 0;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let sumSq = 0;

  for (let y = sy; y < ey; y++) {
    for (let x = sx; x < ex; x++) {
      const off = (y * width + x) * 4;
      const r = pixels[off]!;
      const g = pixels[off + 1]!;
      const b = pixels[off + 2]!;
      const a = pixels[off + 3]!;
      count += 1;
      if (a <= 8) {
        transparentCount += 1;
      } else {
        sumR += r;
        sumG += g;
        sumB += b;
        sumSq += r * r + g * g + b * b;
      }
    }
  }
  if (count === 0) return true;
  if (transparentCount / count > 0.985) return true;
  if (transparentCount / count > 0.02) return false;
  const opaqueCount = count - transparentCount;
  if (opaqueCount === 0) return true;
  const meanR = sumR / opaqueCount;
  const meanG = sumG / opaqueCount;
  const meanB = sumB / opaqueCount;
  const variance =
    sumSq / opaqueCount - (meanR * meanR + meanG * meanG + meanB * meanB);
  return Math.sqrt(Math.max(0, variance)) < 2.8;
}

function cellConsecutiveSimilarityScore(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  cols: number,
  rows: number,
): number {
  const sampleSize = 10;
  const signatures: Float32Array[] = [];
  const total = cols * rows;

  for (let idx = 0; idx < total; idx++) {
    const r = Math.floor(idx / cols);
    const c = idx % cols;
    if (isCellEmpty(pixels, width, height, cols, rows, r, c)) continue;
    const x0 = Math.round((c * width) / cols);
    const x1 = Math.round(((c + 1) * width) / cols);
    const y0 = Math.round((r * height) / rows);
    const y1 = Math.round(((r + 1) * height) / rows);
    const sig = new Float32Array(sampleSize * sampleSize * 4);
    let ptr = 0;
    for (let sy = 0; sy < sampleSize; sy++) {
      const py = Math.min(height - 1, y0 + Math.floor(((sy + 0.5) * (y1 - y0)) / sampleSize));
      for (let sx = 0; sx < sampleSize; sx++) {
        const px = Math.min(width - 1, x0 + Math.floor(((sx + 0.5) * (x1 - x0)) / sampleSize));
        const off = (py * width + px) * 4;
        sig[ptr++] = pixels[off]!;
        sig[ptr++] = pixels[off + 1]!;
        sig[ptr++] = pixels[off + 2]!;
        sig[ptr++] = pixels[off + 3]!;
      }
    }
    signatures.push(sig);
    if (signatures.length >= 16) break;
  }

  if (signatures.length < 2) return 0;
  let sadSum = 0;
  for (let i = 1; i < signatures.length; i++) {
    const a = signatures[i - 1]!;
    const b = signatures[i]!;
    let diff = 0;
    for (let j = 0; j < a.length; j++) {
      diff += Math.abs(a[j]! - b[j]!);
    }
    sadSum += diff / (a.length * 255);
  }
  const meanNormalizedDiff = sadSum / (signatures.length - 1);
  // Flipbook animation frames resemble their neighbors cleanly (low diff -> high bonus).
  return Math.max(0, 1 - meanNormalizedDiff * 2.5);
}

/**
 * Infers `(rows, cols, frameCount)` from RGBA image data by scoring grid seam
 * discontinuities, integer divisibility on original dimensions, single-cell
 * aspect ratio, consecutive-frame coherence, and trailing blank frames.
 */
export function detectSpriteSheetLayout(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  options?: {
    fileName?: string;
    originalWidth?: number;
    originalHeight?: number;
    defaultFps?: number;
  },
): SpriteSheetMetadata {
  const defaultFps = options?.defaultFps ?? 12;
  const hint = parseFilenameSpriteHint(options?.fileName, defaultFps);
  if (hint) return hint;

  if (width < 4 || height < 4 || pixels.length < width * height * 4) {
    return { ...DEFAULT_SPRITE_SHEET, fps: defaultFps };
  }

  const origW = options?.originalWidth ?? width;
  const origH = options?.originalHeight ?? height;

  // Detect whether the sheet sits on a uniform/transparent background so dividers
  // that slice right through sprite silhouettes are penalized cleanly.
  const cornerCoords = [
    [0, 0],
    [width - 1, 0],
    [0, height - 1],
    [width - 1, height - 1],
  ] as const;
  const refOff = 0;
  const bgR = pixels[refOff]!;
  const bgG = pixels[refOff + 1]!;
  const bgB = pixels[refOff + 2]!;
  const bgA = pixels[refOff + 3]!;
  let matchingCorners = 0;
  for (const [cx, cy] of cornerCoords) {
    const off = (cy * width + cx) * 4;
    const isSame =
      bgA <= 8
        ? pixels[off + 3]! <= 8
        : Math.abs(pixels[off]! - bgR) +
            Math.abs(pixels[off + 1]! - bgG) +
            Math.abs(pixels[off + 2]! - bgB) +
            Math.abs(pixels[off + 3]! - bgA) <=
          28;
    if (isSame) matchingCorners += 1;
  }
  const hasUniformBg = matchingCorners >= 3;

  const colFg = hasUniformBg ? new Float64Array(width) : null;
  const rowFg = hasUniformBg ? new Float64Array(height) : null;
  if (hasUniformBg && colFg && rowFg) {
    for (let y = 0; y < height; y++) {
      let rowHits = 0;
      for (let x = 0; x < width; x++) {
        const off = (y * width + x) * 4;
        const isFg =
          bgA <= 8
            ? pixels[off + 3]! > 16
            : Math.abs(pixels[off]! - bgR) +
                Math.abs(pixels[off + 1]! - bgG) +
                Math.abs(pixels[off + 2]! - bgB) >
              24;
        if (isFg) {
          colFg[x]! += 1 / height;
          rowHits += 1;
        }
      }
      rowFg[y] = rowHits / width;
    }
  }

  const measureGutterFg = (profile: Float64Array | null, span: number, count: number): number => {
    if (!profile || count <= 1) return 0;
    let sum = 0;
    for (let k = 1; k < count; k++) {
      const pos = Math.max(1, Math.min(span - 1, Math.round((k * span) / count)));
      const left = profile[Math.max(0, pos - 1)]!;
      const mid = profile[pos]!;
      const right = profile[Math.min(span - 1, pos + 1)]!;
      sum += Math.min(left, mid, right);
    }
    return sum / (count - 1);
  };

  // Build 1D horizontal & vertical boundary discontinuity profiles.
  const vDiff = new Float64Array(width);
  for (let x = 1; x < width; x++) {
    let sum = 0;
    for (let y = 0; y < height; y++) {
      const a = (y * width + (x - 1)) * 4;
      const b = (y * width + x) * 4;
      sum +=
        Math.abs(pixels[a]! - pixels[b]!) +
        Math.abs(pixels[a + 1]! - pixels[b + 1]!) +
        Math.abs(pixels[a + 2]! - pixels[b + 2]!) +
        Math.abs(pixels[a + 3]! - pixels[b + 3]!);
    }
    vDiff[x] = sum / (height * 4);
  }

  const hDiff = new Float64Array(height);
  for (let y = 1; y < height; y++) {
    let sum = 0;
    for (let x = 0; x < width; x++) {
      const a = ((y - 1) * width + x) * 4;
      const b = (y * width + x) * 4;
      sum +=
        Math.abs(pixels[a]! - pixels[b]!) +
        Math.abs(pixels[a + 1]! - pixels[b + 1]!) +
        Math.abs(pixels[a + 2]! - pixels[b + 2]!) +
        Math.abs(pixels[a + 3]! - pixels[b + 3]!);
    }
    hDiff[y] = sum / (width * 4);
  }

  const maxCandidateCols = Math.min(16, Math.max(1, Math.floor(origW / 16)));
  const maxCandidateRows = Math.min(16, Math.max(1, Math.floor(origH / 16)));

  const colMetrics = new Map<number, ReturnType<typeof computeSeamExcess>>();
  for (let cols = 1; cols <= maxCandidateCols; cols++) {
    colMetrics.set(cols, computeSeamExcess(vDiff, width, cols));
  }
  const rowMetrics = new Map<number, ReturnType<typeof computeSeamExcess>>();
  for (let rows = 1; rows <= maxCandidateRows; rows++) {
    rowMetrics.set(rows, computeSeamExcess(hDiff, height, rows));
  }

  let bestCols = 4;
  let bestRows = 4;
  let bestScore = -Infinity;

  for (let cols = 1; cols <= maxCandidateCols; cols++) {
    const colM = colMetrics.get(cols)!;
    const doubleCols = cols * 2 <= maxCandidateCols ? colMetrics.get(cols * 2)! : null;
    for (let rows = 1; rows <= maxCandidateRows; rows++) {
      if (cols * rows < 2) continue;
      const rowM = rowMetrics.get(rows)!;
      const doubleRows = rows * 2 <= maxCandidateRows ? rowMetrics.get(rows * 2)! : null;

      const cellW = origW / cols;
      const cellH = origH / rows;
      const ratio = cellW / Math.max(1, cellH);
      const symRatio = Math.min(ratio, 1 / ratio);
      // Skip implausibly skinny strips unless 1-row/1-col strip.
      if (cols > 1 && rows > 1 && symRatio < 0.35) continue;

      const colGutter = measureGutterFg(colFg, width, cols);
      const rowGutter = measureGutterFg(rowFg, height, rows);
      const colSeamValid = !hasUniformBg || colGutter <= 0.03;
      const rowSeamValid = !hasUniformBg || rowGutter <= 0.03;
      const seamScore =
        (cols > 1 && colSeamValid ? colM.meanExcess + colM.minExcess * 1.4 : 0) +
        (rows > 1 && rowSeamValid ? rowM.meanExcess + rowM.minExcess * 1.4 : 0);

      // Penalize sub-multiples if doubling still exposes clear interior grid seams.
      const subMultiplePenalty =
        (doubleCols && doubleCols.minExcess > Math.max(4, colM.meanExcess * 0.45)
          ? doubleCols.minExcess * 0.9
          : 0) +
        (doubleRows && doubleRows.minExcess > Math.max(4, rowM.meanExcess * 0.45)
          ? doubleRows.minExcess * 0.9
          : 0);

      const exactDivBonus =
        (origW % cols === 0 ? 5 : 0) + (origH % rows === 0 ? 5 : 0);
      const squareBonus = symRatio * 8;
      const frameCoherenceBonus =
        cellConsecutiveSimilarityScore(pixels, width, height, cols, rows) * 14;
      const gutterPenalty = (colGutter + rowGutter) * 120;
      const doubleColGutter =
        hasUniformBg && cols * 2 <= maxCandidateCols
          ? measureGutterFg(colFg, width, cols * 2)
          : 1;
      const doubleRowGutter =
        hasUniformBg && rows * 2 <= maxCandidateRows
          ? measureGutterFg(rowFg, height, rows * 2)
          : 1;
      const gutterSubMultiplePenalty =
        (colGutter <= 0.02 && doubleColGutter <= 0.02 ? 28 : 0) +
        (rowGutter <= 0.02 && doubleRowGutter <= 0.02 ? 28 : 0);

      const score =
        seamScore - subMultiplePenalty - gutterPenalty - gutterSubMultiplePenalty + exactDivBonus + squareBonus + frameCoherenceBonus;
      if (score > bestScore) {
        bestScore = score;
        bestCols = cols;
        bestRows = rows;
      }
    }
  }

  let trailingEmpty = 0;
  for (let idx = bestCols * bestRows - 1; idx >= 1; idx--) {
    const r = Math.floor(idx / bestCols);
    const c = idx % bestCols;
    if (!isCellEmpty(pixels, width, height, bestCols, bestRows, r, c)) break;
    trailingEmpty += 1;
  }

  return normalizeSpriteSheetInput({
    rows: bestRows,
    cols: bestCols,
    frameCount: bestCols * bestRows - trailingEmpty,
    fps: defaultFps,
  });
}

/**
 * Decodes an image URL in the browser, downsamples to <=512px on the long edge
 * for fast analysis, and returns the inferred Sprite Sheet layout.
 */
export async function detectSpriteSheetFromImageUrl(
  src: string,
  fileName?: string,
  defaultFps = 12,
): Promise<SpriteSheetMetadata> {
  const hint = parseFilenameSpriteHint(fileName, defaultFps);
  if (hint) return hint;

  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const origW = img.naturalWidth || img.width;
      const origH = img.naturalHeight || img.height;
      if (origW <= 0 || origH <= 0) {
        resolve({ ...DEFAULT_SPRITE_SHEET, fps: defaultFps });
        return;
      }
      const scale = Math.min(1, 512 / Math.max(origW, origH));
      const w = Math.max(1, Math.round(origW * scale));
      const h = Math.max(1, Math.round(origH * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve({ ...DEFAULT_SPRITE_SHEET, fps: defaultFps });
        return;
      }
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      const imageData = ctx.getImageData(0, 0, w, h);
      resolve(
        detectSpriteSheetLayout(imageData.data, w, h, {
          fileName,
          originalWidth: origW,
          originalHeight: origH,
          defaultFps,
        }),
      );
    };
    img.onerror = () => resolve({ ...DEFAULT_SPRITE_SHEET, fps: defaultFps });
    img.src = src;
  });
}
