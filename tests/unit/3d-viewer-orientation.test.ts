import { describe, expect, it } from 'vitest';
import { Quaternion, Vector3 } from 'three';

import {
  projectViewerOrientationLabels,
  viewerOrientationLabelTransform,
} from '../../src/renderer/3d-viewer/viewer-orientation';

function label(
  labels: ReturnType<typeof projectViewerOrientationLabels>,
  id: string,
) {
  const result = labels.find((item) => item.id === id);
  if (!result) throw new Error(`Missing orientation label: ${id}`);
  return result;
}

function expectPosition(
  labels: ReturnType<typeof projectViewerOrientationLabels>,
  id: string,
  expected: { visible: boolean; x: number; y: number },
) {
  const actual = label(labels, id);
  expect(actual.visible).toBe(expected.visible);
  expect(actual.x).toBeCloseTo(expected.x, 8);
  expect(actual.y).toBeCloseTo(expected.y, 8);
}

describe('viewer orientation guide', () => {
  it('projects front, side, and up labels into the front camera view', () => {
    const labels = projectViewerOrientationLabels(new Quaternion(), 30);

    expectPosition(labels, 'front', { visible: true, x: 0, y: 0 });
    expectPosition(labels, 'right', { visible: true, x: 30, y: 0 });
    expectPosition(labels, 'left', { visible: true, x: -30, y: 0 });
    expectPosition(labels, 'up', { visible: true, x: 0, y: -30 });
    expectPosition(labels, 'back', { visible: false, x: 0, y: 0 });
  });

  it('moves the model right direction to the center when the camera faces it', () => {
    const cameraFacingPositiveX = new Quaternion().setFromUnitVectors(
      new Vector3(0, 0, -1),
      new Vector3(-1, 0, 0),
    );
    const labels = projectViewerOrientationLabels(cameraFacingPositiveX, 30);

    expectPosition(labels, 'right', { visible: true, x: 0, y: 0 });
    expectPosition(labels, 'left', { visible: false, x: 0, y: 0 });
    expectPosition(labels, 'front', { visible: true, x: -30, y: 0 });
    expectPosition(labels, 'back', { visible: true, x: 30, y: 0 });
  });

  it('formats a camera-relative label transform without changing its position', () => {
    expect(viewerOrientationLabelTransform({ x: 12, y: -8 })).toBe(
      'translate(-50%, -50%) translate(12px, -8px)',
    );
  });
});
