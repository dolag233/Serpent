import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import sharp from 'sharp';
import { afterEach, describe, expect, it } from 'vitest';

import { readImageDimensionsSync } from '../../src/worker/image-dimensions';
import { LibraryService } from '../../src/worker/library-service';
import { importNoConflict } from './import-no-conflict';

const tempRoots: string[] = [];
const openServices: LibraryService[] = [];

afterEach(async () => {
  for (const service of openServices.splice(0)) {
    service.closeAll();
  }
  for (const root of tempRoots.splice(0)) {
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

async function writeSolidJpeg(filePath: string, width: number, height: number): Promise<void> {
  await sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 72, g: 112, b: 168 },
    },
  })
    .jpeg({ quality: 75 })
    .toFile(filePath);
}

describe('Thumbnail sizing and regeneration', () => {
  it('generates 256px short-edge thumbnails (clamped at 2048px long edge) for tall strips and keeps normal images at 512px', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'serpent-thumb-sizing-'));
    tempRoots.push(root);
    const service = new LibraryService();
    openServices.push(service);

    const created = service.createLibrary({
      displayName: 'ThumbSizingLib',
      selectedParentPath: root,
    });
    const libraryId = created.libraryId;

    const sourceDir = path.join(root, 'src');
    mkdirSync(sourceDir, { recursive: true });

    const normalPath = path.join(sourceDir, 'normal-4000x3000.jpg');
    const tall8xPath = path.join(sourceDir, 'tall-1000x8000.jpg');
    const tall12xPath = path.join(sourceDir, 'tall-1000x12000.jpg');
    const smallPath = path.join(sourceDir, 'small-300x200.jpg');

    await Promise.all([
      writeSolidJpeg(normalPath, 4000, 3000),
      writeSolidJpeg(tall8xPath, 1000, 8000),
      writeSolidJpeg(tall12xPath, 1000, 12000),
      writeSolidJpeg(smallPath, 300, 200),
    ]);

    const normalAsset = importNoConflict(service, libraryId, normalPath).assets[0]!;
    const tall8xAsset = importNoConflict(service, libraryId, tall8xPath).assets[0]!;
    const tall12xAsset = importNoConflict(service, libraryId, tall12xPath).assets[0]!;
    const smallAsset = importNoConflict(service, libraryId, smallPath).assets[0]!;

    await service.generateThumbnail({ libraryId, assetId: normalAsset.assetId });
    await service.generateThumbnail({ libraryId, assetId: tall8xAsset.assetId });
    await service.generateThumbnail({ libraryId, assetId: tall12xAsset.assetId });

    const normalArtifact = service.getThumbnailArtifact(libraryId, normalAsset.assetId);
    const tall8xArtifact = service.getThumbnailArtifact(libraryId, tall8xAsset.assetId);
    const tall12xArtifact = service.getThumbnailArtifact(libraryId, tall12xAsset.assetId);

    expect(normalArtifact).not.toBeNull();
    expect(tall8xArtifact).not.toBeNull();
    expect(tall12xArtifact).not.toBeNull();

    const normalThumbPath = service.getArtifactAbsolutePath(libraryId, normalArtifact!.artifactId, 'preview');
    const tall8xThumbPath = service.getArtifactAbsolutePath(libraryId, tall8xArtifact!.artifactId, 'preview');
    const tall12xThumbPath = service.getArtifactAbsolutePath(libraryId, tall12xArtifact!.artifactId, 'preview');

    expect(readImageDimensionsSync(normalThumbPath)).toEqual({ width: 512, height: 384 });
    expect(readImageDimensionsSync(tall8xThumbPath)).toEqual({ width: 256, height: 2048 });
    expect(readImageDimensionsSync(tall12xThumbPath)).toEqual({ width: 171, height: 2048 });

    // Up-to-date library: mode 'needed' queues nothing and skips all 4 (3 up-to-date + 1 source-direct small image).
    const upToDate = service.regenerateThumbnails({ libraryId, mode: 'needed' });
    expect(upToDate.queued).toBe(0);
    expect(upToDate.skipped).toBe(4);
    expect(upToDate.queuedAssetIds).toEqual([]);

    // Simulate an old 512px-capped thumbnail on disk for the tall 8x image,
    // and delete the normal image's thumbnail file on disk.
    await writeSolidJpeg(tall8xThumbPath, 64, 512);
    rmSync(normalThumbPath, { force: true });

    const needed = service.regenerateThumbnails({ libraryId, mode: 'needed' });
    expect(needed.queued).toBe(2);
    expect(new Set(needed.queuedAssetIds)).toEqual(new Set([normalAsset.assetId, tall8xAsset.assetId]));
    expect(needed.queuedAssetIds).not.toContain(tall12xAsset.assetId);
    expect(needed.queuedAssetIds).not.toContain(smallAsset.assetId);
    // Old undersized file should have been unlinked when invalidated.
    expect(existsSync(tall8xThumbPath)).toBe(false);

    // Force rebuild all: queues all 3 non-source-direct images, skips small source-direct image,
    // and removes the old tall12x artifact file from disk.
    const rebuildAll = service.regenerateThumbnails({ libraryId, mode: 'all' });
    expect(rebuildAll.queued).toBe(3);
    expect(rebuildAll.skipped).toBe(1);
    expect(new Set(rebuildAll.queuedAssetIds)).toEqual(
      new Set([normalAsset.assetId, tall8xAsset.assetId, tall12xAsset.assetId]),
    );
    expect(existsSync(tall12xThumbPath)).toBe(false);
  });
});
