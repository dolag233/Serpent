import { z } from 'zod';

/**
 * Environment light intensity for the 3D preview.
 *
 * The toolbar control is called "light intensity", not "exposure": it scales
 * the environment light (`scene.environment.intensity`) that illuminates the
 * model, while tone mapping stays fixed at the neutral default. Dragging the
 * slider brightens/dims the lighting, matching user expectation.
 *
 * - Default 2.0 (+1 stop above neutral to compensate for the bundled studio
 *   HDRIs whose median luminance is low while softboxes carry the highlights).
 * - Bounds [0.1, 4.0]: allows dimming down or brightening up to +1 stop further
 *   without clipping the image to black/white (research §3.3 / §4.3).
 */
export const DEFAULT_LIGHT_INTENSITY = 2.0;
export const LIGHT_INTENSITY_MIN = 0.1;
export const LIGHT_INTENSITY_MAX = 4.0;

/** Clamp a numeric intensity into the valid range; non-finite input falls back to the default. */
export function clampLightIntensity(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_LIGHT_INTENSITY;
  return Math.min(LIGHT_INTENSITY_MAX, Math.max(LIGHT_INTENSITY_MIN, value));
}

const lightIntensitySchema = z.number().finite();

/**
 * Parse an untrusted persisted/input value (e.g. localStorage read by the
 * viewer toolbar) into a clamped intensity, falling back to the default.
 */
export function parseLightIntensity(input: unknown): number {
  const parsed = lightIntensitySchema.safeParse(input);
  return parsed.success ? clampLightIntensity(parsed.data) : DEFAULT_LIGHT_INTENSITY;
}
