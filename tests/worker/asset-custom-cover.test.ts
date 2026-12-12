import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { getAutomationCommandDescriptor } from '../../src/automation/command-registry';
import { listSerpentMcpTools } from '../../src/mcp/tool-catalog';
import { loadSharp } from '../../src/shared/load-sharp';
import { LibraryService, LibraryServiceError } from '../../src/worker/library-service';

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

async function createLargeRgbPngBuffer(width = 2400, height = 1800): Promise<Buffer> {
  const sharp = loadSharp() as {
    (
      input: Buffer,
      options: { raw: { width: number; height: number; channels: 3 } },
    ): {
      png(): { toBuffer(): Promise<Buffer> };
    };
  };
  const raw = Buffer.alloc(width * height * 3);
  // Fill high-entropy RGB values so uncompressed/lightly compressed PNG exceeds 256 KiB.
  let seed = 0x12345678;
  for (let i = 0; i < raw.length; i += 1) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    raw[i] = (seed >>> 24) & 0xff;
  }
  return sharp(raw, { raw: { width, height, channels: 3 } }).png().toBuffer();
}

describe('Non-image asset custom covers', () => {
  it('compresses oversized cover images, sets covers for all non-image types, resists background overwrite, and clears cleanly', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'serpent-custom-cover-test-'));
    temporaryRoots.push(root);

    const coverSourcePath = path.join(root, 'library-cover.png');
    writeFileSync(coverSourcePath, VALID_1X1_PNG);

    const hugeCoverPath = path.join(root, 'huge-cover.png');
    const hugePng = await createLargeRgbPngBuffer(2400, 1800);
    expect(hugePng.byteLength).toBeGreaterThan(256 * 1024);
    writeFileSync(hugeCoverPath, hugePng);

    const notePath = path.join(root, 'design-note.txt');
    writeFileSync(notePath, 'Design doc contents');

    const modelPath = path.join(root, 'crate.obj');
    writeFileSync(modelPath, 'v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n');

    const videoPath = path.join(root, 'clip.mp4');
    writeFileSync(videoPath, Buffer.from('not-a-real-mp4-for-custom-cover'));

    const archivePath = path.join(root, 'bundle.zip');
    writeFileSync(archivePath, Buffer.from('PK\x05\x06' + '\x00'.repeat(18)));

    const service = new LibraryService();
    services.push(service);
    const created = service.createLibrary({
      displayName: 'Custom Cover Test Library',
      selectedParentPath: root,
    });

    const imported = service.prepareOrExecuteImport({
      libraryId: created.libraryId,
      sourceKind: 'files',
      sourcePaths: [coverSourcePath, notePath, modelPath, videoPath, archivePath],
    });
    if (!('assets' in imported) || imported.assets.length !== 5) {
      throw new Error('Expected 5 imported assets.');
    }

    const imageAsset = imported.assets.find((asset) => asset.displayName === 'library-cover.png')!;
    const textAsset = imported.assets.find((asset) => asset.displayName === 'design-note.txt')!;
    const modelAsset = imported.assets.find((asset) => asset.displayName === 'crate.obj')!;
    const videoAsset = imported.assets.find((asset) => asset.displayName === 'clip.mp4')!;
    const archiveAsset = imported.assets.find((asset) => asset.displayName === 'bundle.zip')!;

    // Reject image assets as custom-cover targets.
    await expect(
      service.setAssetCustomCover({
        libraryId: created.libraryId,
        assetId: imageAsset.assetId,
        source: { kind: 'bytes', imageBase64: VALID_1X1_PNG.toString('base64') },
      }),
    ).rejects.toMatchObject({ code: 'UNSUPPORTED_MEDIA_TYPE' });

    expect(() =>
      service.clearAssetCustomCover({
        libraryId: created.libraryId,
        assetId: imageAsset.assetId,
      }),
    ).toThrow(LibraryServiceError);

    // 1. Set cover via local file with huge image -> compressed <= 768px & <= 256 KiB.
    const fileCoverResult = await service.setAssetCustomCover({
      libraryId: created.libraryId,
      assetId: textAsset.assetId,
      source: { kind: 'file', filePath: hugeCoverPath },
    });
    expect(fileCoverResult.width).toBeLessThanOrEqual(768);
    expect(fileCoverResult.height).toBeLessThanOrEqual(768);
    expect(fileCoverResult.byteSize).toBeLessThanOrEqual(256 * 1024);
    expect(fileCoverResult.asset.thumbnailStatus).toBe('ready');
    expect(fileCoverResult.asset.thumbnailArtifactId).toBe(fileCoverResult.artifactId);
    expect(fileCoverResult.asset.hasCustomCover).toBe(true);

    const textCoverAbsPath = service.getArtifactAbsolutePath(
      created.libraryId,
      fileCoverResult.artifactId,
    );
    expect(existsSync(textCoverAbsPath)).toBe(true);

    // 2. Set cover via in-library image asset on 3D model, video, and archive assets.
    const modelCover = await service.setAssetCustomCover({
      libraryId: created.libraryId,
      assetId: modelAsset.assetId,
      source: { kind: 'asset', coverAssetId: imageAsset.assetId },
    });
    expect(modelCover.asset.hasCustomCover).toBe(true);

    const videoCover = await service.setAssetCustomCover({
      libraryId: created.libraryId,
      assetId: videoAsset.assetId,
      source: { kind: 'asset', coverAssetId: imageAsset.assetId },
    });
    expect(videoCover.asset.hasCustomCover).toBe(true);
    expect(videoCover.asset.thumbnailArtifactId).toBe(videoCover.artifactId);

    const archiveCover = await service.setAssetCustomCover({
      libraryId: created.libraryId,
      assetId: archiveAsset.assetId,
      source: { kind: 'bytes', imageBase64: VALID_1X1_PNG.toString('base64'), mimeType: 'image/png' },
    });
    expect(archiveCover.asset.hasCustomCover).toBe(true);

    // 3. Reopen library & verify persistence in both listAssets and searchAssets + queue protection.
    service.closeAll();
    const service2 = new LibraryService();
    services.push(service2);
    const reopened = service2.openLibrary(created.libraryPath);

    service2.enqueueThumbnailJobs(reopened.libraryId, {
      assetIds: [textAsset.assetId, modelAsset.assetId, videoAsset.assetId, archiveAsset.assetId],
      origin: 'explicit',
    });
    await service2.processThumbnailQueue(reopened.libraryId, { maxJobs: 10 });

    const listed = service2.listAssets({
      libraryId: reopened.libraryId,
      recursive: false,
      assetIds: [textAsset.assetId, modelAsset.assetId, videoAsset.assetId, archiveAsset.assetId],
    });
    for (const item of listed) {
      expect(item.hasCustomCover).toBe(true);
      expect(item.thumbnailStatus).toBe('ready');
      expect(item.thumbnailArtifactId).toBeTruthy();
    }

    const searched = service2.searchAssets({
      libraryId: reopened.libraryId,
      query: { clauses: [{ field: null, values: ['clip'], exclude: false }] },
      limit: 20,
      offset: 0,
    });
    expect(searched.items.find((item) => item.assetId === videoAsset.assetId)?.hasCustomCover).toBe(true);

    // 4. Clear custom cover -> deletes custom cover artifact file & clears hasCustomCover flag.
    const cleared = service2.clearAssetCustomCover({
      libraryId: reopened.libraryId,
      assetId: textAsset.assetId,
    });
    expect(cleared.cleared).toBe(true);
    expect(cleared.asset.hasCustomCover).toBeUndefined();
    expect(cleared.asset.thumbnailArtifactId).toBeNull();
    expect(existsSync(textCoverAbsPath)).toBe(false);

    const clearedAgain = service2.clearAssetCustomCover({
      libraryId: reopened.libraryId,
      assetId: textAsset.assetId,
    });
    expect(clearedAgain.cleared).toBe(false);
  });

  it('exposes public MCP tools and automation descriptors for asset cover set and clear', () => {
    const setDesc = getAutomationCommandDescriptor('asset.cover.set');
    const clearDesc = getAutomationCommandDescriptor('asset.cover.clear');

    expect(setDesc?.mcp).toMatchObject({ public: true, toolName: 'serpent_asset_cover_set' });
    expect(clearDesc?.mcp).toMatchObject({ public: true, toolName: 'serpent_asset_cover_clear' });
    expect(setDesc?.allowedSources).toContain('script');
    expect(setDesc?.allowedSources).toContain('plugin');
    expect(setDesc?.allowedSources).toContain('mcp');

    const toolNames = new Set(
      listSerpentMcpTools({
        accessMode: 'full-access',
        activeLibraryId: 'lib-1',
        hostCapabilities: ['desktop-ui'],
      }).tools.map((tool) => tool.name),
    );
    expect(toolNames.has('serpent_asset_cover_set')).toBe(true);
    expect(toolNames.has('serpent_asset_cover_clear')).toBe(true);

    const assetCmd = setDesc!.toWorkerCommand('lib-1', setDesc!.inputSchema.parse({
      assetId: 'asset-video-1',
      coverAssetId: 'asset-img-1',
    }) as never);
    expect(assetCmd).toEqual({
      type: 'asset.custom-cover.set',
      libraryId: 'lib-1',
      assetId: 'asset-video-1',
      source: { kind: 'asset', coverAssetId: 'asset-img-1' },
    });

    const bytesCmd = setDesc!.toWorkerCommand('lib-1', setDesc!.inputSchema.parse({
      assetId: 'asset-model-1',
      imageBase64: 'YWJj',
      mimeType: 'image/png',
    }) as never);
    expect(bytesCmd).toEqual({
      type: 'asset.custom-cover.set',
      libraryId: 'lib-1',
      assetId: 'asset-model-1',
      source: { kind: 'bytes', imageBase64: 'YWJj', mimeType: 'image/png' },
    });

    expect(() => setDesc!.inputSchema.parse({ assetId: 'asset-1' })).toThrow();
    expect(() =>
      setDesc!.inputSchema.parse({
        assetId: 'asset-1',
        coverAssetId: 'a',
        filePath: '/tmp/x.png',
      }),
    ).toThrow();
  });
});
