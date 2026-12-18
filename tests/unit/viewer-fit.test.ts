import { describe, expect, it } from 'vitest';

import {
  clampViewerPan,
  clampViewerScale,
  fitContainScale,
  isAtFitScale,
  resolveViewerFittedMediaStyle,
  VIEWER_MAX_SCALE,
  VIEWER_MIN_SCALE,
} from '../../src/renderer/viewer-fit';

describe('fitContainScale (REQ-VIEW-006)', () => {
  it('fits a landscape image by width when that is the constraining edge', () => {
    // 2000x1000 into 1000x800 → limited by width → 0.5
    expect(fitContainScale(2000, 1000, 1000, 800)).toBeCloseTo(0.5);
  });

  it('fits a portrait image by height when that is the constraining edge', () => {
    // 1000x2000 into 1000x800 → limited by height → 0.4
    expect(fitContainScale(1000, 2000, 1000, 800)).toBeCloseTo(0.4);
  });

  it('returns 0 for invalid sizes so callers do not treat it as 100% actual', () => {
    expect(fitContainScale(0, 100, 100, 100)).toBe(0);
    expect(fitContainScale(100, 100, 0, 100)).toBe(0);
  });
});

describe('clampViewerScale', () => {
  it('clamps to the viewer range', () => {
    expect(clampViewerScale(0.01)).toBe(VIEWER_MIN_SCALE);
    expect(clampViewerScale(12)).toBe(VIEWER_MAX_SCALE);
    expect(clampViewerScale(1.5)).toBe(1.5);
  });

  it('exposes one range for all viewer zoom inputs', () => {
    expect(VIEWER_MIN_SCALE).toBe(0.05);
    expect(VIEWER_MAX_SCALE).toBe(8);
    expect(VIEWER_MIN_SCALE).toBeLessThan(VIEWER_MAX_SCALE);
  });
});

describe('clampViewerPan', () => {
  it('locks pan when the image fits inside the viewport', () => {
    expect(clampViewerPan(40, -20, 800, 600, 0.5, 1000, 800)).toEqual({
      x: 0,
      y: 0,
    });
  });

  it('clamps to the overflow edges when zoomed in', () => {
    // 2000x1000 @ scale 1 in 1000x800 → maxX=500, maxY=100
    expect(clampViewerPan(800, 0, 2000, 1000, 1, 1000, 800)).toEqual({
      x: 500,
      y: 0,
    });
    expect(clampViewerPan(0, -400, 2000, 1000, 1, 1000, 800)).toEqual({
      x: 0,
      y: -100,
    });
  });
});

describe('isAtFitScale', () => {
  it('tolerates small float error around fit without swallowing 8% wheel steps on 10000x8000+ images', () => {
    expect(isAtFitScale(0.5, 0.5)).toBe(true);
    expect(isAtFitScale(0.505, 0.5)).toBe(true);
    expect(isAtFitScale(1, 0.5)).toBe(false);
    // For a 10800x8400 image at fitScale=0.09, an 8% wheel step (0.0972) must exit fit mode
    expect(isAtFitScale(0.0908, 0.09)).toBe(true);
    expect(isAtFitScale(0.0972, 0.09)).toBe(false);
  });
});

describe('resolveViewerFittedMediaStyle', () => {
  it('uses CSS object-fit contain when resting at fit scale without pan or odd rotation', () => {
    const style = resolveViewerFittedMediaStyle({
      naturalWidth: 10_000,
      naturalHeight: 8_000,
      scale: 0.1,
      fitScale: 0.1,
      x: 0,
      y: 0,
      quarterTurns: 0,
      transformCss: 'scale(1, 1) rotate(0deg)',
    });
    expect(style).toMatchObject({
      width: '100%',
      height: '100%',
      objectFit: 'contain',
      transform: 'scale(1, 1) rotate(0deg)',
    });
  });

  it('keeps fixed intrinsic width/height and drives zoom/pan via GPU-composited translate3d + scale', () => {
    const style = resolveViewerFittedMediaStyle({
      naturalWidth: 10_000,
      naturalHeight: 8_000,
      scale: 1.75,
      fitScale: 0.1,
      x: 120,
      y: -80,
      quarterTurns: 0,
      transformCss: 'scale(1, 1) rotate(0deg)',
    });
    expect(style).toEqual({
      width: 10_000,
      height: 8_000,
      maxWidth: 'none',
      maxHeight: 'none',
      transform: 'translate3d(120px, -80px, 0) scale(1.75) scale(1, 1) rotate(0deg)',
      transformOrigin: 'center center',
    });
  });
});
