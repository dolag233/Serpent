import {
  CanvasTexture,
  Color,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  NoColorSpace,
  RepeatWrapping,
  SRGBColorSpace,
  TextureLoader,
  type Material,
  type Mesh,
  type Object3D,
  type Texture,
} from 'three';
import {
  WORKFLOW_TEXTURE_SLOTS,
  type ModelTextureSlot,
  type ResolvedModelMaterialSlot,
  type ResolvedModelMaterialsConfig,
  type ResolvedModelTexture,
} from '../../shared/model-materials';

export interface EmbeddedTextureInfo {
  readonly previewUrl: string | null;
}

export interface ModelMaterialSlotInfo {
  readonly slotName: string;
  readonly meshCount: number;
  readonly hasTextures: boolean;
  readonly embeddedTextures: Partial<Record<ModelTextureSlot, EmbeddedTextureInfo>>;
}

const ORIGINAL_MATERIAL_USER_DATA_KEY = '__serpentOriginalMaterial';
const SLOT_NAME_USER_DATA_KEY = '__serpentSlotName';

function getOrAssignSlotName(material: Material, fallbackState: { nextIndex: number }): string {
  const existing = material.userData[SLOT_NAME_USER_DATA_KEY];
  if (typeof existing === 'string' && existing.trim()) {
    return existing;
  }
  const trimmed = material.name?.trim();
  const assigned = trimmed || `Material_${fallbackState.nextIndex++}`;
  material.userData[SLOT_NAME_USER_DATA_KEY] = assigned;
  return assigned;
}

function getOriginalMeshMaterials(mesh: Mesh): Material[] {
  const stored = mesh.userData[ORIGINAL_MATERIAL_USER_DATA_KEY] as Material | Material[] | undefined;
  if (stored !== undefined) {
    return Array.isArray(stored) ? stored : [stored];
  }
  mesh.userData[ORIGINAL_MATERIAL_USER_DATA_KEY] = mesh.material;
  return Array.isArray(mesh.material) ? mesh.material : [mesh.material];
}

export function restoreOriginalMaterials(root: Object3D): void {
  root.traverse((obj) => {
    const mesh = obj as Mesh;
    if (!mesh.isMesh) return;
    const original = mesh.userData[ORIGINAL_MATERIAL_USER_DATA_KEY] as Material | Material[] | undefined;
    if (original !== undefined) {
      mesh.material = original;
    }
  });
}

function materialHasAnyTexture(mat: Material): boolean {
  const candidate = mat as unknown as Record<string, unknown>;
  return Boolean(
    candidate.map
      || candidate.normalMap
      || candidate.roughnessMap
      || candidate.metalnessMap
      || candidate.specularMap
      || candidate.specularColorMap
      || candidate.aoMap,
  );
}

function extractTexturePreviewDataUrl(tex: unknown): string | null {
  if (!tex || typeof document === 'undefined') return null;
  try {
    const candidate = tex as {
      image?: {
        width?: number;
        height?: number;
        data?: ArrayLike<number>;
      };
    };
    const img = candidate.image;
    const width = img?.width ?? 0;
    const height = img?.height ?? 0;
    if (!img || width <= 0 || height <= 0) return null;

    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    if (img.data && img.data.length >= width * height * 4) {
      const srcCanvas = document.createElement('canvas');
      srcCanvas.width = width;
      srcCanvas.height = height;
      const srcCtx = srcCanvas.getContext('2d');
      if (!srcCtx) return null;
      const clamped = new Uint8ClampedArray(width * height * 4);
      for (let i = 0; i < clamped.length; i += 1) {
        clamped[i] = img.data[i] ?? 0;
      }
      srcCtx.putImageData(new ImageData(clamped, width, height), 0, 0);
      ctx.drawImage(srcCanvas, 0, 0, 64, 64);
    } else {
      ctx.drawImage(img as CanvasImageSource, 0, 0, 64, 64);
    }
    return canvas.toDataURL('image/png');
  } catch {
    return null;
  }
}

function collectEmbeddedTextures(
  mat: Material,
): Partial<Record<ModelTextureSlot, EmbeddedTextureInfo>> {
  const candidate = mat as unknown as Record<string, unknown>;
  const result: Partial<Record<ModelTextureSlot, EmbeddedTextureInfo>> = {};
  const pairs: Array<[ModelTextureSlot, unknown]> = [
    ['baseColor', candidate.map],
    ['normal', candidate.normalMap],
    ['metallic', candidate.metalnessMap],
    ['roughness', candidate.roughnessMap],
    ['specular', candidate.specularColorMap ?? candidate.specularMap],
  ];
  for (const [slotKey, tex] of pairs) {
    if (tex) {
      result[slotKey] = {
        previewUrl: extractTexturePreviewDataUrl(tex),
      };
    }
  }
  return result;
}

export function inspectModelMaterialSlots(root: Object3D): ModelMaterialSlotInfo[] {
  const fallbackState = { nextIndex: 1 };
  const slots = new Map<
    string,
    {
      meshes: Set<Mesh>;
      hasTextures: boolean;
      embeddedTextures: Partial<Record<ModelTextureSlot, EmbeddedTextureInfo>>;
    }
  >();

  root.traverse((obj) => {
    const mesh = obj as Mesh;
    if (!mesh.isMesh) return;
    const originals = getOriginalMeshMaterials(mesh);
    for (const mat of originals) {
      if (!mat) continue;
      const slotName = getOrAssignSlotName(mat, fallbackState);
      let entry = slots.get(slotName);
      if (!entry) {
        entry = {
          meshes: new Set(),
          hasTextures: false,
          embeddedTextures: collectEmbeddedTextures(mat),
        };
        slots.set(slotName, entry);
      }
      entry.meshes.add(mesh);
      if (materialHasAnyTexture(mat)) {
        entry.hasTextures = true;
      }
    }
  });

  return Array.from(slots.entries()).map(([slotName, info]) => ({
    slotName,
    meshCount: info.meshes.size,
    hasTextures: info.hasTextures,
    embeddedTextures: info.embeddedTextures,
  }));
}

async function loadTextureFromUrl(
  url: string,
  colorSpace: typeof SRGBColorSpace | typeof NoColorSpace,
  signal?: AbortSignal,
): Promise<Texture> {
  if (signal?.aborted) {
    throw new DOMException('Texture load aborted.', 'AbortError');
  }
  const loader = new TextureLoader();
  const texture = await loader.loadAsync(url);
  if (signal?.aborted) {
    texture.dispose();
    throw new DOMException('Texture load aborted.', 'AbortError');
  }
  texture.colorSpace = colorSpace;
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.needsUpdate = true;
  return texture;
}

function invertGlossinessToRoughnessTexture(glossTex: Texture): Texture {
  const image = glossTex.image as CanvasImageSource & { width?: number; height?: number } | undefined;
  const width = image?.width ?? 0;
  const height = image?.height ?? 0;
  if (!image || width <= 0 || height <= 0 || typeof document === 'undefined') {
    return glossTex;
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return glossTex;
  }
  ctx.drawImage(image, 0, 0, width, height);
  const imgData = ctx.getImageData(0, 0, width, height);
  const data = imgData.data;
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 255 - (data[i] ?? 0);
    data[i + 1] = 255 - (data[i + 1] ?? 0);
    data[i + 2] = 255 - (data[i + 2] ?? 0);
  }
  ctx.putImageData(imgData, 0, 0);
  const converted = new CanvasTexture(canvas);
  converted.colorSpace = NoColorSpace;
  converted.wrapS = RepeatWrapping;
  converted.wrapT = RepeatWrapping;
  converted.needsUpdate = true;
  return converted;
}

function buildMissingMagentaMaterial(slotName: string, template?: Material): MeshBasicMaterial {
  return new MeshBasicMaterial({
    color: 0xff00ff,
    name: slotName,
    ...(template ? { side: template.side } : {}),
  });
}

async function buildSlotMaterial(
  slotName: string,
  slot: ResolvedModelMaterialSlot,
  template: Material | undefined,
  createdMaterials: Material[],
  createdTextures: Texture[],
  signal?: AbortSignal,
): Promise<{ material: Material; missing: boolean }> {
  const activeSlots = WORKFLOW_TEXTURE_SLOTS[slot.workflow];
  const configuredEntries: Array<[keyof ResolvedModelMaterialSlot['textures'], ResolvedModelTexture]> = [];
  for (const key of activeSlots) {
    const tex = slot.textures[key];
    if (!tex) continue;
    if (tex.missing || !tex.url) {
      const magenta = buildMissingMagentaMaterial(slotName, template);
      createdMaterials.push(magenta);
      return { material: magenta, missing: true };
    }
    configuredEntries.push([key, tex]);
  }

  const loadedMap = new Map<keyof ResolvedModelMaterialSlot['textures'], Texture>();
  try {
    await Promise.all(
      configuredEntries.map(async ([key, tex]) => {
        const colorSpace =
          key === 'baseColor' || key === 'specular' ? SRGBColorSpace : NoColorSpace;
        const loaded = await loadTextureFromUrl(tex.url!, colorSpace, signal);
        createdTextures.push(loaded);
        loadedMap.set(key, loaded);
      }),
    );
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw error;
    }
    const magenta = buildMissingMagentaMaterial(slotName, template);
    createdMaterials.push(magenta);
    return { material: magenta, missing: true };
  }

  const templateProps = template as unknown as {
    map?: Texture | null;
    normalMap?: Texture | null;
    metalnessMap?: Texture | null;
    roughnessMap?: Texture | null;
    specularColorMap?: Texture | null;
    specularMap?: Texture | null;
    metalness?: number;
    roughness?: number;
  } | undefined;

  if (slot.workflow === 'metallic-roughness') {
    const baseTex = loadedMap.get('baseColor') ?? templateProps?.map ?? undefined;
    const normalTex = loadedMap.get('normal') ?? templateProps?.normalMap ?? undefined;
    const metallicTex = loadedMap.get('metallic') ?? templateProps?.metalnessMap ?? undefined;
    const roughnessTex = loadedMap.get('roughness') ?? templateProps?.roughnessMap ?? undefined;
    const mat = new MeshStandardMaterial({
      name: slotName,
      color: new Color(0xffffff),
      ...(template ? { side: template.side } : {}),
      ...(baseTex ? { map: baseTex } : {}),
      ...(normalTex ? { normalMap: normalTex } : {}),
      ...(metallicTex ? { metalnessMap: metallicTex } : {}),
      ...(roughnessTex ? { roughnessMap: roughnessTex } : {}),
      metalness: slot.metalness ?? (loadedMap.get('metallic') ? 1 : (templateProps?.metalness ?? (metallicTex ? 1 : 0))),
      roughness: slot.roughness ?? (loadedMap.get('roughness') ? 1 : (templateProps?.roughness ?? 1)),
    });
    createdMaterials.push(mat);
    return { material: mat, missing: false };
  }

  const diffuseTex = loadedMap.get('baseColor') ?? templateProps?.map ?? undefined;
  const normalTex = loadedMap.get('normal') ?? templateProps?.normalMap ?? undefined;
  const specularTex =
    loadedMap.get('specular')
    ?? templateProps?.specularColorMap
    ?? templateProps?.specularMap
    ?? undefined;
  const glossTex = loadedMap.get('glossiness');
  let roughnessMapTex: Texture | undefined;
  if (glossTex) {
    roughnessMapTex = invertGlossinessToRoughnessTexture(glossTex);
    if (roughnessMapTex !== glossTex) {
      createdTextures.push(roughnessMapTex);
    }
  } else if (templateProps?.roughnessMap) {
    roughnessMapTex = templateProps.roughnessMap;
  }
  const mat = new MeshPhysicalMaterial({
    name: slotName,
    color: new Color(0xffffff),
    metalness: 0,
    specularColor: new Color(0xffffff),
    specularIntensity: 1,
    ...(template ? { side: template.side } : {}),
    ...(diffuseTex ? { map: diffuseTex } : {}),
    ...(normalTex ? { normalMap: normalTex } : {}),
    ...(specularTex ? { specularColorMap: specularTex } : {}),
    ...(roughnessMapTex ? { roughnessMap: roughnessMapTex } : {}),
    roughness:
      slot.glossiness !== undefined
        ? Math.max(0, Math.min(1, 1 - slot.glossiness))
        : glossTex
          ? 1
          : 0.5,
  });
  createdMaterials.push(mat);
  return { material: mat, missing: false };
}

export async function applyModelMaterialOverrides(
  root: Object3D,
  overrides: ResolvedModelMaterialsConfig,
  options?: { signal?: AbortSignal },
): Promise<{
  appliedSlotNames: string[];
  missingSlotNames: string[];
  dispose: () => void;
}> {
  restoreOriginalMaterials(root);
  const slotEntries = Object.entries(overrides.materials);
  if (slotEntries.length === 0) {
    return {
      appliedSlotNames: [],
      missingSlotNames: [],
      dispose: () => {},
    };
  }

  // Ensure all meshes record original materials and deterministic slot names before matching.
  inspectModelMaterialSlots(root);

  const createdMaterials: Material[] = [];
  const createdTextures: Texture[] = [];
  const builtMaterials = new Map<string, Material>();
  const appliedSlotNames: string[] = [];
  const missingSlotNames: string[] = [];

  const templateBySlot = new Map<string, Material>();
  root.traverse((obj) => {
    const mesh = obj as Mesh;
    if (!mesh.isMesh) return;
    for (const originalMat of getOriginalMeshMaterials(mesh)) {
      if (!originalMat) continue;
      const slotName = originalMat.userData[SLOT_NAME_USER_DATA_KEY] as string | undefined;
      if (slotName && !templateBySlot.has(slotName)) {
        templateBySlot.set(slotName, originalMat);
      }
    }
  });

  const dispose = () => {
    for (const mat of createdMaterials) {
      mat.dispose();
    }
    for (const tex of createdTextures) {
      tex.dispose();
    }
  };

  try {
    for (const [slotName, slotConfig] of slotEntries) {
      const template = templateBySlot.get(slotName);
      if (!template) continue;
      const built = await buildSlotMaterial(
        slotName,
        slotConfig,
        template,
        createdMaterials,
        createdTextures,
        options?.signal,
      );
      builtMaterials.set(slotName, built.material);
      appliedSlotNames.push(slotName);
      if (built.missing) {
        missingSlotNames.push(slotName);
      }
    }
  } catch (error) {
    dispose();
    throw error;
  }

  root.traverse((obj) => {
    const mesh = obj as Mesh;
    if (!mesh.isMesh) return;
    const stored = mesh.userData[ORIGINAL_MATERIAL_USER_DATA_KEY] as Material | Material[] | undefined;
    if (!stored) return;
    if (Array.isArray(stored)) {
      mesh.material = stored.map((orig) => {
        const slotName = orig?.userData[SLOT_NAME_USER_DATA_KEY] as string | undefined;
        return (slotName ? builtMaterials.get(slotName) : undefined) ?? orig;
      });
    } else {
      const slotName = stored.userData[SLOT_NAME_USER_DATA_KEY] as string | undefined;
      mesh.material = (slotName ? builtMaterials.get(slotName) : undefined) ?? stored;
    }
  });

  return {
    appliedSlotNames,
    missingSlotNames,
    dispose,
  };
}
