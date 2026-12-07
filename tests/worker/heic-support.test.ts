import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { LibraryService } from '../../src/worker/library-service';
import {
  directImageMimeForExtension,
  imageDecoderForExtension,
  imageMimeForExtension,
  imageViewerDecoderForExtension,
  isEmbeddedImageMetadataExtension,
  isSupportedImageExtension,
} from '../../src/shared/media-formats';
import { FORMAT_FILTER_GROUPS } from '../../src/renderer/format-filter-presets';
import {
  generateHeicArtifact,
  HEIC_THUMBNAIL_GENERATOR,
  HEIC_VIEWER_GENERATOR,
  isHeicImageExtension,
} from '../../src/worker/heic-derivation';

const tempRoots: string[] = [];
const services: LibraryService[] = [];

afterEach(() => {
  while (services.length > 0) {
    try { services.pop()!.closeAll(); } catch { /* best effort */ }
  }
  while (tempRoots.length > 0) {
    try { rmSync(tempRoots.pop()!, { recursive: true, force: true }); } catch { /* best effort */ }
  }
});

describe('native HEIC/HEIF registration & derivation', () => {
  it('registers .heic and .heif across format registry, MIME, metadata, and filter chips', () => {
    for (const sample of ['IMG_0001.heic', 'IMG_0002.HEIC', 'photo.heif', 'PHOTO.HEIF']) {
      expect(isHeicImageExtension(sample)).toBe(true);
      expect(isSupportedImageExtension(sample)).toBe(true);
      expect(isEmbeddedImageMetadataExtension(sample)).toBe(true);
      expect(directImageMimeForExtension(sample)).toBeNull();
      expect(imageDecoderForExtension(sample)).toBe('oiio');
      expect(imageViewerDecoderForExtension(sample)).toBe('oiio');
    }
    expect(imageMimeForExtension('.heic')).toBe('image/heic');
    expect(imageMimeForExtension('.heif')).toBe('image/heif');

    const imageGroup = FORMAT_FILTER_GROUPS.find((g) => g.labelKey === 'filter.formatGroupImage');
    expect(imageGroup?.extensions).toContain('heic');
    expect(imageGroup?.extensions).toContain('heif');
  });

  it('indexes .HEIC as image and derives thumbnail/viewer_image without altering source', async () => {
    const parentDir = mkdtempSync(path.join(tmpdir(), 'serpent-heic-mod-'));
    tempRoots.push(parentDir);

    const service = new LibraryService();
    services.push(service);

    const created = service.createLibrary({
      displayName: '相册HEIC测试',
      selectedParentPath: parentDir,
    });
    const libPath = created.libraryPath;
    mkdirSync(path.join(libPath, 'Assets', '2026'), { recursive: true });

    const heicPath = path.join(libPath, 'Assets', '2026', 'IMG_2026.HEIC');
    const sourceBytes = Buffer.from('fake-heic-payload-keep-untouched');
    writeFileSync(heicPath, sourceBytes);

    const refreshed = service.refreshManagedAssets(created.libraryId, { includeAssets: true });
    expect(refreshed.assets.length).toBe(1);
    const asset = refreshed.assets[0]!;
    expect(asset.displayName).toBe('IMG_2026.HEIC');
    expect(LibraryService.detectMediaType(asset.relativeFilePath)).toBe('image');

    const conn = (service as unknown as {
      openById: Map<string, { connection: Parameters<typeof generateHeicArtifact>[0]['connection'] }>;
    }).openById.get(created.libraryId)!.connection;
    const artifactsDir = path.join(libPath, '.serpent', 'artifacts');

    const calls: string[][] = [];
    const fakeRunner: Parameters<typeof generateHeicArtifact>[0]['runFfmpeg'] = async (bin, args) => {
      calls.push([bin, ...args]);
      if (bin.includes('ffprobe')) {
        return {
          exitCode: 0,
          stdout: Buffer.from(JSON.stringify({ streams: [{ width: 4032, height: 3024 }] })),
          stderr: '',
        };
      }
      const outFile = args[args.length - 1]!;
      writeFileSync(outFile, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]));
      return { exitCode: 0, stdout: Buffer.alloc(0), stderr: '' };
    };

    const thumb = await generateHeicArtifact({
      connection: conn,
      artifactsDir,
      assetPath: heicPath,
      revisionId: asset.currentRevisionId,
      kind: 'thumbnail',
      ffmpegPath: 'ffmpeg',
      ffprobePath: 'ffprobe',
      runFfmpeg: fakeRunner,
    });
    expect(existsSync(path.join(artifactsDir, `${thumb.artifactId}.jpg`))).toBe(true);

    const viewer = await generateHeicArtifact({
      connection: conn,
      artifactsDir,
      assetPath: heicPath,
      revisionId: asset.currentRevisionId,
      kind: 'viewer_image',
      ffmpegPath: 'ffmpeg',
      ffprobePath: 'ffprobe',
      runFfmpeg: fakeRunner,
    });
    expect(existsSync(path.join(artifactsDir, `${viewer.artifactId}.jpg`))).toBe(true);

    const thumbRow = conn
      .prepare('SELECT generator_version, width, height FROM revision_artifacts WHERE artifact_id = ?')
      .get(thumb.artifactId) as { generator_version: string; width: number; height: number };
    expect(thumbRow).toEqual({
      generator_version: HEIC_THUMBNAIL_GENERATOR,
      width: 4032,
      height: 3024,
    });

    const viewerRow = conn
      .prepare('SELECT generator_version, width, height FROM revision_artifacts WHERE artifact_id = ?')
      .get(viewer.artifactId) as { generator_version: string; width: number; height: number };
    expect(viewerRow).toEqual({
      generator_version: HEIC_VIEWER_GENERATOR,
      width: 4032,
      height: 3024,
    });

    // Source HEIC file must remain 100% untouched.
    expect(readFileSync(heicPath).equals(sourceBytes)).toBe(true);
    // FFmpeg must NOT use `-vf` (breaks tiled HEIC complex filtergraph in FFmpeg 8.x).
    expect(calls.some((c) => c[0] === 'ffmpeg' && c.includes('-update'))).toBe(true);
    expect(calls.some((c) => c[0] === 'ffmpeg' && c.includes('-vf'))).toBe(false);
  });
});
