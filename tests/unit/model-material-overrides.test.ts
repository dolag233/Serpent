import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BoxGeometry,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  Texture,
  TextureLoader,
} from 'three';

import {
  applyModelMaterialOverrides,
  inspectModelMaterialSlots,
} from '../../src/renderer/3d-viewer/model-material-overrides';
import type { ResolvedModelMaterialsConfig } from '../../src/shared/model-materials';

function makeTestModel(): { root: Group; namedMesh: Mesh; unnamedMesh: Mesh } {
  const root = new Group();
  const namedMat = new MeshStandardMaterial({ name: 'ArmorPlate', metalness: 0.2, roughness: 0.8 });
  const namedMesh = new Mesh(new BoxGeometry(1, 1, 1), namedMat);
  const unnamedMat = new MeshStandardMaterial({ name: '' });
  const unnamedMesh = new Mesh(new BoxGeometry(1, 1, 1), unnamedMat);
  root.add(namedMesh, unnamedMesh);
  return { root, namedMesh, unnamedMesh };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('3D model material overrides', () => {
  it('inspects named and fallback material slots stably', () => {
    const { root } = makeTestModel();
    const first = inspectModelMaterialSlots(root);
    const second = inspectModelMaterialSlots(root);

    expect(first).toHaveLength(2);
    expect(first.map((s) => s.slotName)).toEqual(['ArmorPlate', 'Material_1']);
    expect(second.map((s) => s.slotName)).toEqual(['ArmorPlate', 'Material_1']);
    expect(first[0]?.embeddedTextures).toEqual({});
  });

  it('detects embedded textures and preserves untouched slots during partial override', async () => {
    const embeddedAlbedo = new Texture();
    const root = new Group();
    const mat = new MeshStandardMaterial({
      name: 'Stone',
      map: embeddedAlbedo,
    });
    const mesh = new Mesh(new BoxGeometry(1, 1, 1), mat);
    root.add(mesh);

    const inspected = inspectModelMaterialSlots(root);
    expect(inspected[0]?.embeddedTextures.baseColor).toBeDefined();
    expect(inspected[0]?.embeddedTextures.normal).toBeUndefined();

    const overrideNormal = new Texture();
    vi.spyOn(TextureLoader.prototype, 'loadAsync').mockResolvedValue(overrideNormal as never);

    const applied = await applyModelMaterialOverrides(root, {
      version: 1,
      materials: {
        Stone: {
          workflow: 'metallic-roughness',
          textures: {
            normal: {
              kind: 'asset',
              assetId: 'norm-1',
              revisionId: 'rev-1',
              url: 'serpent://source/lib/norm-1?revision=rev-1',
              displayName: 'stone_n.png',
              missing: false,
            },
          },
        },
      },
    });
    expect(mesh.material).toBeInstanceOf(MeshStandardMaterial);
    const updated = mesh.material as MeshStandardMaterial;
    expect(updated.map).toBe(embeddedAlbedo);
    expect(updated.normalMap).toBe(overrideNormal);
    applied.dispose();
  });

  it('applies metallic-roughness and specular-glossiness overrides cleanly and restores originals', async () => {
    const { root, namedMesh, unnamedMesh } = makeTestModel();
    const origNamed = namedMesh.material;
    const origUnnamed = unnamedMesh.material;

    vi.spyOn(TextureLoader.prototype, 'loadAsync').mockImplementation(async () => new Texture());

    const mrConfig: ResolvedModelMaterialsConfig = {
      version: 1,
      materials: {
        ArmorPlate: {
          workflow: 'metallic-roughness',
          textures: {
            baseColor: {
              kind: 'asset',
              assetId: 'tex-1',
              revisionId: 'rev-1',
              url: 'serpent://source/lib/tex-1?revision=rev-1',
              displayName: 'albedo.png',
              missing: false,
            },
          },
          metalness: 0.85,
          roughness: 0.25,
        },
        Material_1: {
          workflow: 'specular-glossiness',
          textures: {
            specular: {
              kind: 'external',
              url: 'serpent://model-texture/tok-1',
              displayName: 'spec.png',
              missing: false,
            },
          },
          glossiness: 0.9,
        },
      },
    };

    const applied = await applyModelMaterialOverrides(root, mrConfig);
    expect(applied.appliedSlotNames).toEqual(['ArmorPlate', 'Material_1']);
    expect(applied.missingSlotNames).toEqual([]);

    expect(namedMesh.material).toBeInstanceOf(MeshStandardMaterial);
    const stdMat = namedMesh.material as MeshStandardMaterial;
    expect(stdMat.metalness).toBeCloseTo(0.85);
    expect(stdMat.roughness).toBeCloseTo(0.25);
    expect(stdMat.map).toBeInstanceOf(Texture);

    expect(unnamedMesh.material).toBeInstanceOf(MeshPhysicalMaterial);
    const physMat = unnamedMesh.material as MeshPhysicalMaterial;
    expect(physMat.metalness).toBe(0);
    expect(physMat.roughness).toBeCloseTo(0.1);
    expect(physMat.specularColorMap).toBeInstanceOf(Texture);

    // Clearing overrides restores original material instances cleanly.
    const cleared = await applyModelMaterialOverrides(root, { version: 1, materials: {} });
    expect(cleared.appliedSlotNames).toEqual([]);
    expect(namedMesh.material).toBe(origNamed);
    expect(unnamedMesh.material).toBe(origUnnamed);
    applied.dispose();
  });

  it('replaces a material slot with unlit pure magenta when any configured texture is missing', async () => {
    const { root, namedMesh } = makeTestModel();

    const config: ResolvedModelMaterialsConfig = {
      version: 1,
      materials: {
        ArmorPlate: {
          workflow: 'metallic-roughness',
          textures: {
            normal: {
              kind: 'external',
              displayName: 'missing_normal.png',
              missing: true,
            },
          },
        },
      },
    };

    const applied = await applyModelMaterialOverrides(root, config);
    expect(applied.missingSlotNames).toEqual(['ArmorPlate']);
    expect(namedMesh.material).toBeInstanceOf(MeshBasicMaterial);
    expect((namedMesh.material as MeshBasicMaterial).color.getHex()).toBe(0xff00ff);
    applied.dispose();
  });

  it('falls back to unlit pure magenta when TextureLoader fails to load a texture URL', async () => {
    const { root, namedMesh } = makeTestModel();
    vi.spyOn(TextureLoader.prototype, 'loadAsync').mockRejectedValue(new Error('HTTP 404'));

    const config: ResolvedModelMaterialsConfig = {
      version: 1,
      materials: {
        ArmorPlate: {
          workflow: 'metallic-roughness',
          textures: {
            baseColor: {
              kind: 'external',
              url: 'serpent://model-texture/missing-token',
              displayName: 'broken.png',
              missing: false,
            },
          },
        },
      },
    };

    const applied = await applyModelMaterialOverrides(root, config);
    expect(applied.missingSlotNames).toEqual(['ArmorPlate']);
    expect(namedMesh.material).toBeInstanceOf(MeshBasicMaterial);
    expect((namedMesh.material as MeshBasicMaterial).color.getHex()).toBe(0xff00ff);
    applied.dispose();
  });
});
