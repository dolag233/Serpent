import { z } from 'zod';

export const MODEL_MATERIAL_WORKFLOWS = ['metallic-roughness', 'specular-glossiness'] as const;
export type ModelMaterialWorkflow = (typeof MODEL_MATERIAL_WORKFLOWS)[number];

export const MODEL_TEXTURE_SLOTS = [
  'baseColor',
  'normal',
  'metallic',
  'roughness',
  'specular',
  'glossiness',
] as const;
export type ModelTextureSlot = (typeof MODEL_TEXTURE_SLOTS)[number];

export const WORKFLOW_TEXTURE_SLOTS: Record<ModelMaterialWorkflow, readonly ModelTextureSlot[]> = {
  'metallic-roughness': ['baseColor', 'normal', 'metallic', 'roughness'],
  'specular-glossiness': ['baseColor', 'normal', 'specular', 'glossiness'],
};

export const MODEL_TEXTURE_EXTENSIONS = [
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.bmp',
  '.tga',
  '.tif',
  '.tiff',
  '.avif',
] as const;

const nonBlankStringSchema = z.string().trim().min(1);

export const modelTextureSourceSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('asset'),
    assetId: nonBlankStringSchema,
    displayName: z.string().optional(),
  }),
  z.strictObject({
    kind: z.literal('external'),
    path: nonBlankStringSchema,
    displayName: z.string().optional(),
  }),
]);
export type ModelTextureSource = z.infer<typeof modelTextureSourceSchema>;

export const modelMaterialTexturesSchema = z.strictObject({
  baseColor: modelTextureSourceSchema.optional(),
  normal: modelTextureSourceSchema.optional(),
  metallic: modelTextureSourceSchema.optional(),
  roughness: modelTextureSourceSchema.optional(),
  specular: modelTextureSourceSchema.optional(),
  glossiness: modelTextureSourceSchema.optional(),
});
export type ModelMaterialTextures = z.infer<typeof modelMaterialTexturesSchema>;

export const modelMaterialSlotOverrideSchema = z.strictObject({
  workflow: z.enum(MODEL_MATERIAL_WORKFLOWS),
  textures: modelMaterialTexturesSchema.default({}),
  metalness: z.number().min(0).max(1).optional(),
  roughness: z.number().min(0).max(1).optional(),
  glossiness: z.number().min(0).max(1).optional(),
});
export type ModelMaterialSlotOverride = z.infer<typeof modelMaterialSlotOverrideSchema>;

export const modelMaterialsConfigSchema = z.strictObject({
  version: z.literal(1),
  materials: z.record(nonBlankStringSchema, modelMaterialSlotOverrideSchema),
});
export type ModelMaterialsConfig = z.infer<typeof modelMaterialsConfigSchema>;

export const modelTextureRendererInputSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('asset'),
    assetId: nonBlankStringSchema,
    displayName: z.string().optional(),
  }),
  z.strictObject({
    kind: z.literal('external-token'),
    token: nonBlankStringSchema,
    displayName: z.string().optional(),
  }),
]);
export type ModelTextureRendererInput = z.infer<typeof modelTextureRendererInputSchema>;

export const modelMaterialRendererPatchSchema = z.strictObject({
  workflow: z.enum(MODEL_MATERIAL_WORKFLOWS).optional(),
  textures: z
    .strictObject({
      baseColor: modelTextureRendererInputSchema.nullable().optional(),
      normal: modelTextureRendererInputSchema.nullable().optional(),
      metallic: modelTextureRendererInputSchema.nullable().optional(),
      roughness: modelTextureRendererInputSchema.nullable().optional(),
      specular: modelTextureRendererInputSchema.nullable().optional(),
      glossiness: modelTextureRendererInputSchema.nullable().optional(),
    })
    .optional(),
  metalness: z.number().min(0).max(1).nullable().optional(),
  roughness: z.number().min(0).max(1).nullable().optional(),
  glossiness: z.number().min(0).max(1).nullable().optional(),
});
export type ModelMaterialRendererPatch = z.infer<typeof modelMaterialRendererPatchSchema>;

export const modelMaterialSlotPatchSchema = z.strictObject({
  workflow: z.enum(MODEL_MATERIAL_WORKFLOWS).optional(),
  textures: z
    .strictObject({
      baseColor: modelTextureSourceSchema.nullable().optional(),
      normal: modelTextureSourceSchema.nullable().optional(),
      metallic: modelTextureSourceSchema.nullable().optional(),
      roughness: modelTextureSourceSchema.nullable().optional(),
      specular: modelTextureSourceSchema.nullable().optional(),
      glossiness: modelTextureSourceSchema.nullable().optional(),
    })
    .optional(),
  metalness: z.number().min(0).max(1).nullable().optional(),
  roughness: z.number().min(0).max(1).nullable().optional(),
  glossiness: z.number().min(0).max(1).nullable().optional(),
});
export type ModelMaterialSlotPatch = z.infer<typeof modelMaterialSlotPatchSchema>;

export const resolvedModelTextureSchema = z.strictObject({
  kind: z.enum(['asset', 'external']),
  assetId: z.string().optional(),
  revisionId: z.string().optional(),
  url: z.string().optional(),
  externalPath: z.string().optional(),
  displayName: z.string(),
  missing: z.boolean(),
});
export type ResolvedModelTexture = z.infer<typeof resolvedModelTextureSchema>;

export const resolvedModelMaterialTexturesSchema = z.strictObject({
  baseColor: resolvedModelTextureSchema.optional(),
  normal: resolvedModelTextureSchema.optional(),
  metallic: resolvedModelTextureSchema.optional(),
  roughness: resolvedModelTextureSchema.optional(),
  specular: resolvedModelTextureSchema.optional(),
  glossiness: resolvedModelTextureSchema.optional(),
});
export type ResolvedModelMaterialTextures = z.infer<typeof resolvedModelMaterialTexturesSchema>;

export const resolvedModelMaterialSlotSchema = z.strictObject({
  workflow: z.enum(MODEL_MATERIAL_WORKFLOWS),
  textures: resolvedModelMaterialTexturesSchema,
  metalness: z.number().min(0).max(1).optional(),
  roughness: z.number().min(0).max(1).optional(),
  glossiness: z.number().min(0).max(1).optional(),
});
export type ResolvedModelMaterialSlot = z.infer<typeof resolvedModelMaterialSlotSchema>;

export const resolvedModelMaterialsConfigSchema = z.strictObject({
  version: z.literal(1),
  materials: z.record(z.string(), resolvedModelMaterialSlotSchema),
});
export type ResolvedModelMaterialsConfig = z.infer<typeof resolvedModelMaterialsConfigSchema>;

export function emptyModelMaterialsConfig(): ModelMaterialsConfig {
  return { version: 1, materials: {} };
}

export function emptyResolvedModelMaterialsConfig(): ResolvedModelMaterialsConfig {
  return { version: 1, materials: {} };
}

export function parseStoredModelMaterials(raw: string | null | undefined): ModelMaterialsConfig {
  if (!raw || !raw.trim()) {
    return emptyModelMaterialsConfig();
  }
  try {
    const parsed = modelMaterialsConfigSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : emptyModelMaterialsConfig();
  } catch {
    return emptyModelMaterialsConfig();
  }
}

export function hasAnyModelMaterialOverride(
  config: Pick<ResolvedModelMaterialsConfig, 'materials'> | Pick<ModelMaterialsConfig, 'materials'> | null | undefined,
): boolean {
  if (!config) return false;
  return Object.keys(config.materials).length > 0;
}
