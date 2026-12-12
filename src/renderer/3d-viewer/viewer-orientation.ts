import { Vector3, type Quaternion } from 'three';

export const VIEWER_ORIENTATION_AXES = [
  { id: 'x', axis: 'x', positive: true, label: 'X', vector: [1, 0, 0] },
  { id: 'neg-x', axis: 'x', positive: false, label: '-X', vector: [-1, 0, 0] },
  { id: 'y', axis: 'y', positive: true, label: 'Y', vector: [0, 1, 0] },
  { id: 'neg-y', axis: 'y', positive: false, label: '-Y', vector: [0, -1, 0] },
  { id: 'z', axis: 'z', positive: true, label: 'Z', vector: [0, 0, 1] },
  { id: 'neg-z', axis: 'z', positive: false, label: '-Z', vector: [0, 0, -1] },
] as const;

export type ViewerOrientationAxisSpec = (typeof VIEWER_ORIENTATION_AXES)[number];
export type ViewerOrientationAxisId = ViewerOrientationAxisSpec['id'];
export type ViewerOrientationAxisKey = ViewerOrientationAxisSpec['axis'];

export interface ProjectedOrientationAxis {
  readonly id: ViewerOrientationAxisId;
  readonly axis: ViewerOrientationAxisKey;
  readonly positive: boolean;
  readonly label: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly opacity: number;
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

/**
 * Project the 6 world axes (+X/-X, +Y/-Y, +Z/-Z) into camera screen coordinates,
 * sorted back-to-front by camera-space depth (`z`) for painter's-order rendering.
 */
export function projectViewerOrientationAxes(
  cameraQuaternion: Quaternion,
  radius: number,
): readonly ProjectedOrientationAxis[] {
  const worldToCamera = cameraQuaternion.clone().invert();

  return VIEWER_ORIENTATION_AXES.map((spec) => {
    const viewDir = new Vector3(...spec.vector).applyQuaternion(worldToCamera);
    const depth = clamp01((viewDir.z + 1) / 2);
    const opacity = spec.positive
      ? 0.52 + 0.48 * depth
      : 0.34 + 0.46 * depth;
    return {
      id: spec.id,
      axis: spec.axis,
      positive: spec.positive,
      label: spec.label,
      x: Math.round(viewDir.x * radius * 2) / 2 + 0,
      // Camera space is Y-up while SVG screen coordinates are Y-down.
      y: Math.round(-viewDir.y * radius * 2) / 2 + 0,
      z: viewDir.z,
      opacity,
    };
  }).sort((a, b) => a.z - b.z);
}

/**
 * Compute camera position snapped to face the model along `vector`, preserving
 * orbit distance while avoiding OrbitControls polar gimbal lock on +/-Y poles.
 */
export function computeAxisSnapCameraPosition(
  target: Vector3,
  distance: number,
  vector: readonly [number, number, number],
): Vector3 {
  const dir = new Vector3(vector[0], vector[1], vector[2]);
  if (Math.abs(dir.y) > 0.999 && dir.x === 0 && dir.z === 0) {
    dir.z = 1e-4;
  }
  dir.normalize();
  return target.clone().addScaledVector(dir, Math.max(distance, 0.01));
}
