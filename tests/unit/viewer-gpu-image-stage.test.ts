import { describe, expect, it } from "vitest";

import { IDENTITY_VIEWER_DISPLAY_TRANSFORM } from "../../src/renderer/viewer-display-transform";
import {
  GPU_TILE_OVERLAP_PX,
  isSvgImageSource,
  LARGE_IMAGE_GPU_STAGE_MIN_PIXELS,
  MAX_GPU_STAGE_PYRAMID_PIXELS,
  planGpuImageTiles,
  projectImagePointToScreen,
  shouldUseGpuImageStage,
  writeTileQuadVertices,
} from "../../src/renderer/viewer-gpu-image-stage";

describe("viewer-gpu-image-stage", () => {
  it("enables the GPU stage only for >=8MP non-animated, non-SVG, active raster surfaces", () => {
    expect(LARGE_IMAGE_GPU_STAGE_MIN_PIXELS).toBe(8_000_000);

    expect(
      shouldUseGpuImageStage({
        naturalWidth: 10_000,
        naturalHeight: 8_000,
        isAnimated: false,
        preloadOnly: false,
        src: "serpent://source/huge.png",
        alt: "huge.png",
      }),
    ).toBe(true);

    // Small images remain on the lightweight DOM compositor transform path
    expect(
      shouldUseGpuImageStage({
        naturalWidth: 2_048,
        naturalHeight: 1_536,
        isAnimated: false,
        preloadOnly: false,
        src: "serpent://source/normal.png",
        alt: "normal.png",
      }),
    ).toBe(false);

    // Animated GIFs, vector SVGs, and background preloading surfaces are excluded
    expect(
      shouldUseGpuImageStage({
        naturalWidth: 10_000,
        naturalHeight: 8_000,
        isAnimated: true,
        preloadOnly: false,
        src: "serpent://source/anim.gif",
        alt: "anim.gif",
      }),
    ).toBe(false);

    expect(
      shouldUseGpuImageStage({
        naturalWidth: 10_000,
        naturalHeight: 8_000,
        isAnimated: false,
        preloadOnly: false,
        src: "serpent://source/vector.svg?rev=1",
        alt: "vector.svg",
      }),
    ).toBe(false);

    expect(
      shouldUseGpuImageStage({
        naturalWidth: 10_000,
        naturalHeight: 8_000,
        isAnimated: false,
        preloadOnly: true,
        src: "serpent://source/huge.png",
        alt: "huge.png",
      }),
    ).toBe(false);

    expect(isSvgImageSource("data:image/svg+xml;base64,PHN2Zz4=", "icon")).toBe(
      true,
    );
  });

  it("uses direct 1:1 single-texture upload for 10000x8000 when GPU MAX_TEXTURE_SIZE >= 16384", () => {
    const plan = planGpuImageTiles({
      naturalWidth: 10_000,
      naturalHeight: 8_000,
      maxTextureSize: 16_384,
    });

    expect(plan.downsample).toBe(1);
    expect(plan.uploadWidth).toBe(10_000);
    expect(plan.uploadHeight).toBe(8_000);
    expect(plan.tiles).toHaveLength(1);
    expect(plan.tiles[0]).toMatchObject({
      lx0: -5_000,
      ly0: -4_000,
      lx1: 5_000,
      ly1: 4_000,
      u0: 0,
      v0: 0,
      u1: 1,
      v1: 1,
      texWidth: 10_000,
      texHeight: 8_000,
      directImageUpload: true,
    });
  });

  it("slices into seam-free overlapped tiles when image exceeds MAX_TEXTURE_SIZE or VRAM pixel ceiling", () => {
    const plan = planGpuImageTiles({
      naturalWidth: 10_000,
      naturalHeight: 8_000,
      maxTextureSize: 8_192,
      maxTileEdge: 4_096,
    });

    expect(plan.downsample).toBe(1);
    expect(plan.tiles.length).toBe(6); // 3 cols x 2 rows
    const first = plan.tiles[0]!;
    const second = plan.tiles[1]!;

    // Exact vertex continuity at interior seam
    expect(first.lx1).toBeCloseTo(second.lx0, 6);
    // Interior border carries overlap skirt so u1 < 1 on left tile and u0 > 0 on right tile
    expect(first.directImageUpload).toBe(false);
    expect(first.u0).toBe(0);
    expect(first.u1).toBeLessThan(1);
    expect(second.u0).toBeGreaterThan(0);
    expect(first.texWidth).toBe(
      4_096 - GPU_TILE_OVERLAP_PX * 2 + GPU_TILE_OVERLAP_PX,
    );

    // Gigapixel 24000x18000 (432 MP) downscales smoothly into MAX_GPU_STAGE_PYRAMID_PIXELS
    const gigaPlan = planGpuImageTiles({
      naturalWidth: 24_000,
      naturalHeight: 18_000,
      maxTextureSize: 16_384,
    });
    expect(gigaPlan.downsample).toBeLessThan(1);
    expect(gigaPlan.uploadWidth * gigaPlan.uploadHeight).toBeLessThanOrEqual(
      MAX_GPU_STAGE_PYRAMID_PIXELS * 1.002,
    );
    expect(gigaPlan.tiles[0]?.lx0).toBeCloseTo(-12_000, 3);
    expect(gigaPlan.tiles.at(-1)?.lx1).toBeCloseTo(12_000, 3);
  });

  it("projects rotation, flip, zoom, pan, and frustum culling identically to CSS transforms", () => {
    const base = {
      viewportWidth: 1_000,
      viewportHeight: 800,
      scale: 0.5,
      panX: 40,
      panY: -20,
      displayTransform: IDENTITY_VIEWER_DISPLAY_TRANSFORM,
    };

    // Image top-left (-500, -300) at 0.5x + pan (40, -20) around viewport center (500, 400)
    expect(projectImagePointToScreen(-500, -300, base)).toEqual({
      x: 500 + 40 - 250,
      y: 400 - 20 - 150,
    });

    // 90 deg CW + horizontal flip: (-500, -300) -> rotate(300, -500) -> flipX(-300, -500)
    const rotatedFlipped = projectImagePointToScreen(-500, -300, {
      ...base,
      scale: 1,
      panX: 0,
      panY: 0,
      displayTransform: {
        quarterTurns: 1,
        flipHorizontal: true,
        flipVertical: false,
      },
    });
    expect(rotatedFlipped).toEqual({ x: 200, y: -100 });

    const plan = planGpuImageTiles({
      naturalWidth: 10_000,
      naturalHeight: 8_000,
      maxTextureSize: 8_192,
    });
    const out = new Float32Array(24);
    expect(writeTileQuadVertices(plan.tiles[0]!, base, out)).toBe(true);

    // Far off-screen pan culls invisible tile
    expect(
      writeTileQuadVertices(
        plan.tiles[0]!,
        { ...base, scale: 2, panX: 50_000, panY: 50_000 },
        out,
      ),
    ).toBe(false);
  });
});
