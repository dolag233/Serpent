import { describe, expect, it } from "vitest";
import { spriteSheetMetadataSchema } from "../../src/shared/asset-types";

import {
  computeSpriteFrameRect,
  detectSpriteSheetLayout,
  isSpriteEligibleAsset,
  normalizeSpriteSheetInput,
  SPRITE_SHEET_LIMITS,
  spriteAdjacentFrameIndex,
  spriteFrameIndexAtTime,
  spriteTimeAtFrameStart,
  spriteTimelineDurationMs,
} from "../../src/renderer/sprite-sheet-playback";

/**
 * Generates a synthetic RGBA sprite sheet buffer with uniform background
 * and animated moving sprites inside the first `frameCount` cells.
 */
function buildSyntheticSpriteRgba(options: {
  cols: number;
  rows: number;
  cellW: number;
  cellH: number;
  frameCount: number;
  transparentBg: boolean;
  borderPx?: number;
}) {
  const { cols, rows, cellW, cellH, frameCount, transparentBg, borderPx = 0 } = options;
  const width = cols * cellW;
  const height = rows * cellH;
  const pixels = new Uint8ClampedArray(width * height * 4);

  const bgR = transparentBg ? 0 : 28;
  const bgG = transparentBg ? 0 : 32;
  const bgB = transparentBg ? 0 : 38;
  const bgA = transparentBg ? 0 : 255;

  for (let i = 0; i < width * height; i++) {
    pixels[i * 4] = bgR;
    pixels[i * 4 + 1] = bgG;
    pixels[i * 4 + 2] = bgB;
    pixels[i * 4 + 3] = bgA;
  }

  for (let idx = 0; idx < frameCount; idx++) {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const x0 = col * cellW;
    const y0 = row * cellH;
    const pad = Math.max(4, Math.floor(Math.min(cellW, cellH) * 0.2)) + borderPx;
    const shiftX = Math.round(((idx % 5) - 2) * 2);
    const boxLeft = x0 + pad + shiftX;
    const boxRight = x0 + cellW - pad + shiftX;
    const boxTop = y0 + pad;
    const boxBottom = y0 + cellH - pad;

    for (let y = Math.max(y0, boxTop); y < Math.min(y0 + cellH, boxBottom); y++) {
      for (let x = Math.max(x0, boxLeft); x < Math.min(x0 + cellW, boxRight); x++) {
        const offset = (y * width + x) * 4;
        pixels[offset] = 220;
        pixels[offset + 1] = 140 + ((idx * 5) % 80);
        pixels[offset + 2] = 60;
        pixels[offset + 3] = 255;
      }
    }
  }

  return { pixels, width, height };
}

describe("sprite-sheet-playback", () => {
  it("identifies sprite-eligible assets cleanly", () => {
    expect(isSpriteEligibleAsset({ mediaType: "image" })).toBe(true);
    expect(isSpriteEligibleAsset({ mediaType: "video" })).toBe(false);
    expect(isSpriteEligibleAsset({ mediaType: "audio" })).toBe(false);
  });

  it("normalizes and clamps sprite sheet input dimensions", () => {
    expect(
      normalizeSpriteSheetInput({ rows: 0, cols: -3, frameCount: 99, fps: 0 }),
    ).toEqual({ rows: 1, cols: 1, frameCount: 1, fps: 1 });

    expect(
      normalizeSpriteSheetInput({ rows: 6, cols: 4, frameCount: 30, fps: 12 }),
    ).toEqual({ rows: 6, cols: 4, frameCount: 24, fps: 12 });

    expect(
      normalizeSpriteSheetInput({ rows: 6, cols: 4, frameCount: 22, fps: 24 }),
    ).toEqual({ rows: 6, cols: 4, frameCount: 22, fps: 24 });

    expect(SPRITE_SHEET_LIMITS).toEqual({
      minRows: 1,
      maxRows: 256,
      minCols: 1,
      maxCols: 256,
      minFrameCount: 1,
      maxFrameCount: 65536,
      minFps: 1,
      maxFps: 240,
    });

    const atMax = normalizeSpriteSheetInput({
      rows: 256,
      cols: 256,
      frameCount: 65536,
      fps: 240,
    });
    expect(atMax).toEqual({ rows: 256, cols: 256, frameCount: 65536, fps: 240 });
    expect(spriteSheetMetadataSchema.safeParse(atMax).success).toBe(true);

    expect(
      normalizeSpriteSheetInput({ rows: 999, cols: 512, frameCount: 999999, fps: 500 }),
    ).toEqual({ rows: 256, cols: 256, frameCount: 65536, fps: 240 });
  });

  it("computes exact cell rects with wrap-around indexing", () => {
    const sprite = { rows: 6, cols: 4, frameCount: 22, fps: 12 };
    expect(computeSpriteFrameRect(400, 600, sprite, 0)).toEqual({
      index: 0,
      row: 0,
      col: 0,
      sx: 0,
      sy: 0,
      sw: 100,
      sh: 100,
    });
    expect(computeSpriteFrameRect(400, 600, sprite, 21)).toEqual({
      index: 21,
      row: 5,
      col: 1,
      sx: 100,
      sy: 500,
      sw: 100,
      sh: 100,
    });
    expect(computeSpriteFrameRect(400, 600, sprite, 22).index).toBe(0);
    expect(computeSpriteFrameRect(400, 600, sprite, -1).index).toBe(21);
  });

  it("computes timeline duration, frame index, start time, and adjacent steps", () => {
    const sprite = { rows: 2, cols: 4, frameCount: 8, fps: 8 };
    expect(spriteTimelineDurationMs(sprite)).toBe(1000);
    expect(spriteFrameIndexAtTime(sprite, 0)).toBe(0);
    expect(spriteFrameIndexAtTime(sprite, 126)).toBe(1);
    expect(spriteFrameIndexAtTime(sprite, 1126)).toBe(1);
    expect(spriteTimeAtFrameStart(sprite, 3)).toBe(375);
    expect(spriteAdjacentFrameIndex(0, 8, -1)).toBe(7);
    expect(spriteAdjacentFrameIndex(7, 8, 1)).toBe(0);
  });

  it("detects opaque 4x6 (22 frames) and transparent 8x4 (30 frames) sprite sheets", () => {
    const opaque = buildSyntheticSpriteRgba({
      cols: 4,
      rows: 6,
      cellW: 48,
      cellH: 48,
      frameCount: 22,
      transparentBg: false,
    });
    expect(
      detectSpriteSheetLayout(opaque.pixels, opaque.width, opaque.height),
    ).toEqual({
      rows: 6,
      cols: 4,
      frameCount: 22,
      fps: 12,
    });

    const transparent = buildSyntheticSpriteRgba({
      cols: 8,
      rows: 4,
      cellW: 48,
      cellH: 48,
      frameCount: 30,
      transparentBg: true,
    });
    expect(
      detectSpriteSheetLayout(transparent.pixels, transparent.width, transparent.height, {
        defaultFps: 24,
      }),
    ).toEqual({
      rows: 4,
      cols: 8,
      frameCount: 30,
      fps: 24,
    });
  });

  it("honors explicit filename layout hints when present", () => {
    const dummy = buildSyntheticSpriteRgba({
      cols: 2,
      rows: 2,
      cellW: 32,
      cellH: 32,
      frameCount: 4,
      transparentBg: true,
    });
    expect(
      detectSpriteSheetLayout(dummy.pixels, dummy.width, dummy.height, {
        fileName: "explosion_4x6_22f.png",
        defaultFps: 15,
      }),
    ).toEqual({
      rows: 6,
      cols: 4,
      frameCount: 22,
      fps: 15,
    });
  });
});
