/**
 * Inspector technical metadata rows for a single-selected 3D model asset
 * (triangles, vertices, materials, textures).
 *
 * Mirrors `font-inspector-rows.ts`: the Worker extracts facts on demand from
 * the 3D file (or cached `model_glb` artifact for FBX); this module formats
 * only available fields and omits unknown ones.
 */

import type { ExtractedVideoMetadata } from "../shared/asset-types";

export type ModelInspectorRowKey =
  | "triangles"
  | "vertices"
  | "materials"
  | "textures";

export interface ModelInspectorRow {
  readonly key: ModelInspectorRowKey;
  /** i18n key of the row label. */
  readonly labelKey: string;
  readonly value: string;
}

export function buildModelInspectorRows(
  metadata: ExtractedVideoMetadata | null,
  options: {
    readonly formatNumber: (value: number) => string;
  },
): ModelInspectorRow[] {
  if (!metadata) return [];
  const rows: ModelInspectorRow[] = [];
  if (metadata.modelTriangles != null && Number.isFinite(metadata.modelTriangles)) {
    rows.push({
      key: "triangles",
      labelKey: "inspector.modelTriangles",
      value: options.formatNumber(Math.max(0, Math.floor(metadata.modelTriangles))),
    });
  }
  if (metadata.modelVertices != null && Number.isFinite(metadata.modelVertices)) {
    rows.push({
      key: "vertices",
      labelKey: "inspector.modelVertices",
      value: options.formatNumber(Math.max(0, Math.floor(metadata.modelVertices))),
    });
  }
  if (metadata.modelMaterials != null && Number.isFinite(metadata.modelMaterials)) {
    rows.push({
      key: "materials",
      labelKey: "inspector.modelMaterials",
      value: options.formatNumber(Math.max(0, Math.floor(metadata.modelMaterials))),
    });
  }
  if (metadata.modelTextures != null && Number.isFinite(metadata.modelTextures)) {
    rows.push({
      key: "textures",
      labelKey: "inspector.modelTextures",
      value: options.formatNumber(Math.max(0, Math.floor(metadata.modelTextures))),
    });
  }
  return rows;
}
