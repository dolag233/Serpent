import { Vector3, type Quaternion } from 'three';

export const VIEWER_ORIENTATION_DIRECTIONS = [
  { id: 'front', vector: [0, 0, 1] },
  { id: 'back', vector: [0, 0, -1] },
  { id: 'left', vector: [-1, 0, 0] },
  { id: 'right', vector: [1, 0, 0] },
  { id: 'up', vector: [0, 1, 0] },
] as const;

export type ViewerOrientationDirectionId =
  (typeof VIEWER_ORIENTATION_DIRECTIONS)[number]['id'];

export interface ViewerOrientationLabelPosition {
  readonly id: ViewerOrientationDirectionId;
  readonly visible: boolean;
  readonly x: number;
  readonly y: number;
}

const VISIBLE_HEMISPHERE_EPSILON = 0.08;

/** Project the model axes into camera space. Positive Z is front; positive Y is up. */
export function projectViewerOrientationLabels(
  cameraQuaternion: Quaternion,
  radius: number,
): readonly ViewerOrientationLabelPosition[] {
  const worldToCamera = cameraQuaternion.clone().invert();

  return VIEWER_ORIENTATION_DIRECTIONS.map(({ id, vector }) => {
    const viewDirection = new Vector3(...vector).applyQuaternion(worldToCamera);
    return {
      id,
      visible: viewDirection.z >= -VISIBLE_HEMISPHERE_EPSILON,
      x: Math.round(viewDirection.x * radius * 2) / 2,
      // Camera space is Y-up while CSS screen coordinates are Y-down.
      y: Math.round(-viewDirection.y * radius * 2) / 2,
    };
  });
}

export function viewerOrientationLabelTransform(position: {
  readonly x: number;
  readonly y: number;
}): string {
  return `translate(-50%, -50%) translate(${position.x}px, ${position.y}px)`;
}
