import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { getAutomationCommandDescriptor } from '../../src/automation/command-registry';
import { LibraryService } from '../../src/worker/library-service';

const services: LibraryService[] = [];
const temporaryRoots: string[] = [];
const VALID_1X1_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

afterEach(() => {
  for (const service of services.splice(0)) service.closeAll();
  for (const root of temporaryRoots.splice(0)) {
    rmSync(root, { force: true, recursive: true });
  }
});

describe('3D model material persistence & MCP descriptors', () => {
  it('persists slot overrides across reopen, detects missing textures, and resets cleanly', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'serpent-model-materials-test-'));
    temporaryRoots.push(root);

    const modelPath = path.join(root, 'cube.obj');
    writeFileSync(modelPath, 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n');

    const libTexPath = path.join(root, 'albedo.png');
    writeFileSync(libTexPath, VALID_1X1_PNG);

    const extTexPath = path.join(root, 'external-normal.png');
    writeFileSync(extTexPath, VALID_1X1_PNG);

    const service = new LibraryService();
    services.push(service);
    const created = service.createLibrary({
      displayName: 'Model Materials Test',
      selectedParentPath: root,
    });

    const imported = service.prepareOrExecuteImport({
      libraryId: created.libraryId,
      sourceKind: 'files',
      sourcePaths: [modelPath, libTexPath],
    });
    if (!('assets' in imported) || imported.assets.length !== 2) {
      throw new Error('Expected 2 imported assets.');
    }
    const modelAsset = imported.assets.find((a) => a.displayName === 'cube.obj')!;
    const texAsset = imported.assets.find((a) => a.displayName === 'albedo.png')!;

    expect(
      service.getModelMaterials({ libraryId: created.libraryId, assetId: modelAsset.assetId }),
    ).toEqual({ version: 1, materials: {} });

    const setResult = service.setModelMaterial({
      libraryId: created.libraryId,
      assetId: modelAsset.assetId,
      materialName: 'ArmorPlate',
      patch: {
        workflow: 'metallic-roughness',
        textures: {
          baseColor: { kind: 'asset', assetId: texAsset.assetId, displayName: 'albedo.png' },
          normal: { kind: 'external', path: extTexPath, displayName: 'external-normal.png' },
        },
        metalness: 0.7,
        roughness: 0.3,
      },
      regenerateThumbnail: false,
    });

    expect(setResult.materials.ArmorPlate?.workflow).toBe('metallic-roughness');
    expect(setResult.materials.ArmorPlate?.textures.baseColor?.missing).toBe(false);
    expect(setResult.materials.ArmorPlate?.textures.baseColor?.url).toContain(texAsset.assetId);
    expect(setResult.materials.ArmorPlate?.textures.normal?.missing).toBe(false);
    expect(setResult.materials.ArmorPlate?.textures.normal?.externalPath).toBe(extTexPath);
    expect(setResult.materials.ArmorPlate?.metalness).toBe(0.7);
    expect(setResult.materials.ArmorPlate?.roughness).toBe(0.3);

    // Reopen library and confirm persistence.
    service.closeAll();
    const service2 = new LibraryService();
    services.push(service2);
    const reopened = service2.openLibrary(created.libraryPath);
    const afterReopen = service2.getModelMaterials({
      libraryId: reopened.libraryId,
      assetId: modelAsset.assetId,
    });
    expect(afterReopen.materials.ArmorPlate?.metalness).toBe(0.7);

    // Removing the external texture marks that texture as missing while keeping other fields intact.
    unlinkSync(extTexPath);
    const afterDeleteExt = service2.getModelMaterials({
      libraryId: reopened.libraryId,
      assetId: modelAsset.assetId,
    });
    expect(afterDeleteExt.materials.ArmorPlate?.textures.normal?.missing).toBe(true);
    expect(afterDeleteExt.materials.ArmorPlate?.textures.baseColor?.missing).toBe(false);

    // Reset clears the override slot cleanly.
    const afterReset = service2.resetModelMaterials({
      libraryId: reopened.libraryId,
      assetId: modelAsset.assetId,
      materialName: 'ArmorPlate',
      regenerateThumbnail: false,
    });
    expect(afterReset).toEqual({ version: 1, materials: {} });
  });

  it('registers public MCP commands for model material read, write, and reset', () => {
    const getDesc = getAutomationCommandDescriptor('asset.model-materials.get');
    const setDesc = getAutomationCommandDescriptor('asset.model-materials.set');
    const resetDesc = getAutomationCommandDescriptor('asset.model-materials.reset');

    expect(getDesc?.mcp).toMatchObject({ public: true, toolName: 'serpent_asset_model_materials_get' });
    expect(setDesc?.mcp).toMatchObject({ public: true, toolName: 'serpent_asset_model_materials_set' });
    expect(resetDesc?.mcp).toMatchObject({ public: true, toolName: 'serpent_asset_model_materials_reset' });

    const setCmd = setDesc!.toWorkerCommand('lib-1', {
      assetId: 'asset-1',
      materialName: 'Body',
      patch: {
        workflow: 'specular-glossiness',
        glossiness: 0.65,
      },
      regenerateThumbnail: false,
    } as never);
    expect(setCmd).toMatchObject({
      type: 'model.materials.set',
      libraryId: 'lib-1',
      assetId: 'asset-1',
      materialName: 'Body',
      patch: { workflow: 'specular-glossiness', glossiness: 0.65 },
      regenerateThumbnail: false,
    });
  });
});
