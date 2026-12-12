import { describe, expect, it } from 'vitest';
import { Quaternion, Vector3 } from 'three';

import {
  computeAxisSnapCameraPosition,
  projectViewerOrientationAxes,
  type ProjectedOrientationAxis,
} from '../../src/renderer/3d-viewer/viewer-orientation';

function findAxis(
  axes: readonly ProjectedOrientationAxis[],
  id: string,
): ProjectedOrientationAxis {
  const result = axes.find((item) => item.id === id);
  if (!result) throw new Error(`Missing orientation axis: ${id}`);
  return result;
}

describe('viewer orientation gizmo', () => {
  it('projects all 6 axes in back-to-front order for the default camera', () => {
    const axes = projectViewerOrientationAxes(new Quaternion(), 28);

    expect(axes).toHaveLength(6);
    expect(axes[0]?.id).toBe('neg-z');
    expect(axes[axes.length - 1]?.id).toBe('z');

    const posX = findAxis(axes, 'x');
    const negX = findAxis(axes, 'neg-x');
    const posY = findAxis(axes, 'y');
    const negY = findAxis(axes, 'neg-y');
    const posZ = findAxis(axes, 'z');
    const negZ = findAxis(axes, 'neg-z');

    expect(posX).toMatchObject({ x: 28, y: 0, positive: true });
    expect(negX).toMatchObject({ x: -28, y: 0, positive: false });
    expect(posY).toMatchObject({ x: 0, y: -28, positive: true });
    expect(negY).toMatchObject({ x: 0, y: 28, positive: false });
    expect(posZ).toMatchObject({ x: 0, y: 0, positive: true });
    expect(negZ).toMatchObject({ x: 0, y: 0, positive: false });
    expect(posZ.z).toBeCloseTo(1, 6);
    expect(negZ.z).toBeCloseTo(-1, 6);
  });

  it('updates projected coordinates and depth order when camera faces +X', () => {
    const cameraFacingPositiveX = new Quaternion().setFromUnitVectors(
      new Vector3(0, 0, -1),
      new Vector3(-1, 0, 0),
    );
    const axes = projectViewerOrientationAxes(cameraFacingPositiveX, 28);

    expect(axes[0]?.id).toBe('neg-x');
    expect(axes[axes.length - 1]?.id).toBe('x');
    expect(findAxis(axes, 'z')).toMatchObject({ x: -28, y: 0 });
    expect(findAxis(axes, 'neg-z')).toMatchObject({ x: 28, y: 0 });
  });

  it('computes snap camera positions preserving distance and avoiding +/-Y gimbal lock', () => {
    const target = new Vector3(1, 2, 3);
    const snapX = computeAxisSnapCameraPosition(target, 10, [1, 0, 0]);
    expect(snapX.distanceTo(target)).toBeCloseTo(10, 6);
    expect(snapX.x).toBeCloseTo(11, 6);
    expect(snapX.y).toBeCloseTo(2, 6);
    expect(snapX.z).toBeCloseTo(3, 6);

    const snapTop = computeAxisSnapCameraPosition(target, 10, [0, 1, 0]);
    expect(snapTop.distanceTo(target)).toBeCloseTo(10, 6);
    expect(snapTop.y).toBeCloseTo(12, 6);
    expect(snapTop.z).toBeGreaterThan(3);
  });
});
