import { describe, expect, it } from 'vitest';
import {
  computeThumbnailDimensions,
  thumbnailNeedsRegenerationForDimensions,
} from '../../src/shared/thumbnail-sizing';

describe('computeThumbnailDimensions', () => {
  it('caps normal aspect ratios at 512px long edge', () => {
    expect(computeThumbnailDimensions(4000, 3000)).toEqual({ width: 512, height: 384 });
    expect(computeThumbnailDimensions(3000, 4000)).toEqual({ width: 384, height: 512 });
    expect(computeThumbnailDimensions(2000, 2000)).toEqual({ width: 512, height: 512 });
    expect(computeThumbnailDimensions(2000, 1000)).toEqual({ width: 512, height: 256 });
  });

  it('preserves a 256px short edge for tall and wide strips up to the 2048px long-edge cap', () => {
    expect(computeThumbnailDimensions(1000, 4000)).toEqual({ width: 256, height: 1024 });
    expect(computeThumbnailDimensions(4000, 1000)).toEqual({ width: 1024, height: 256 });
    expect(computeThumbnailDimensions(1000, 8000)).toEqual({ width: 256, height: 2048 });
    expect(computeThumbnailDimensions(8000, 1000)).toEqual({ width: 2048, height: 256 });
  });

  it('clamps the long edge at 2048px for ultra-long strips (> 8:1)', () => {
    expect(computeThumbnailDimensions(1000, 12000)).toEqual({ width: 171, height: 2048 });
    expect(computeThumbnailDimensions(12000, 1000)).toEqual({ width: 2048, height: 171 });
    expect(computeThumbnailDimensions(100, 4000)).toEqual({ width: 51, height: 2048 });
  });

  it('never enlarges beyond the source dimensions', () => {
    expect(computeThumbnailDimensions(100, 1000)).toEqual({ width: 100, height: 1000 });
    expect(computeThumbnailDimensions(300, 200)).toEqual({ width: 300, height: 200 });
    expect(computeThumbnailDimensions(512, 512)).toEqual({ width: 512, height: 512 });
  });

  it('returns null for invalid dimensions', () => {
    expect(computeThumbnailDimensions(0, 1000)).toBeNull();
    expect(computeThumbnailDimensions(1000, -10)).toBeNull();
    expect(computeThumbnailDimensions(Number.NaN, 1000)).toBeNull();
  });
});

describe('thumbnailNeedsRegenerationForDimensions', () => {
  it('flags old 512px-capped thumbnails for tall strips as needing regeneration', () => {
    expect(
      thumbnailNeedsRegenerationForDimensions({
        sourceWidth: 1000,
        sourceHeight: 8000,
        thumbnailWidth: 64,
        thumbnailHeight: 512,
      }),
    ).toBe(true);
  });

  it('accepts thumbnails that already meet the target within rounding tolerance', () => {
    expect(
      thumbnailNeedsRegenerationForDimensions({
        sourceWidth: 1000,
        sourceHeight: 8000,
        thumbnailWidth: 256,
        thumbnailHeight: 2048,
      }),
    ).toBe(false);
    expect(
      thumbnailNeedsRegenerationForDimensions({
        sourceWidth: 4000,
        sourceHeight: 3000,
        thumbnailWidth: 512,
        thumbnailHeight: 384,
      }),
    ).toBe(false);
    expect(
      thumbnailNeedsRegenerationForDimensions({
        sourceWidth: 1000,
        sourceHeight: 12000,
        thumbnailWidth: 170,
        thumbnailHeight: 2048,
      }),
    ).toBe(false);
  });
});
