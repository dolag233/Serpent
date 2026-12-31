import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

const extractAuthorFromExifMock = vi.hoisted(() => vi.fn(async () => null as string | null));
vi.mock('../../src/worker/author-from-exif', () => ({
  extractAuthorFromExif: extractAuthorFromExifMock,
}));

import {
  LibraryService,
  LibraryServiceError,
  type LibraryServiceDiagnostic,
  SUPPORTED_SCHEMA_VERSION,
  THUMBNAIL_VISIBLE_PAGE_SIZE,
} from '../../src/worker/library-service';
import { MEDIA_QUEUE_CONCURRENCY } from '../../src/shared/media-concurrency';
import {
  workerMediaDecodeConcurrency,
} from '../../src/worker/media-concurrency';
import { importNoConflict as sharedImportNoConflict } from './import-no-conflict';
import { videoPosterGeneratorVersion } from '../../src/worker/video-poster-seek';
import { heifFixture } from '../heif-fixture';
import { loadSharp } from '../../src/shared/load-sharp';

const CURRENT_VIDEO_POSTER_GENERATOR = videoPosterGeneratorVersion('8.1');

const temporaryRoots: string[] = [];
const require = createRequire(import.meta.url);

interface TestDatabaseConnection {
  close(): void;
  exec(source: string): void;
  pragma(source: string, options?: { simple?: boolean }): unknown;
  prepare(source: string): {
    all(...parameters: unknown[]): unknown[];
    get(...parameters: unknown[]): unknown;
    run(...parameters: unknown[]): unknown;
  };
}

const TestDatabase = require('better-sqlite3') as new (
  filename: string,
) => TestDatabaseConnection;

function temporaryRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'serpent-thumbnail-'));
  temporaryRoots.push(root);
  return root;
}

// Valid 1x1 white PNG bytes (pre-computed)
const VALID_1X1_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==',
  'base64',
);

// Thumbnail queue tests need a source that intentionally exceeds the
// source-direct card policy. Small native images now skip derived thumbnails.
const THUMBNAIL_REQUIRED_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAACAEAAAABCAIAAAAqtLKbAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAOklEQVRYhe3YQQ0AAAgDMeRMImInBh+kySno8yZbESBAgAABAgQIECBAgAABAgQIECBAgAABAnk3zA9mXOIiDxU7WQAAAABJRU5ErkJggg==',
  'base64',
);

function createTestImage(destPath: string): void {
  mkdirSync(path.dirname(destPath), { recursive: true });
  writeFileSync(destPath, THUMBNAIL_REQUIRED_PNG);
}

function createCorruptImage(destPath: string): void {
  mkdirSync(path.dirname(destPath), { recursive: true });
  writeFileSync(destPath, Buffer.from('this is not an image', 'utf-8'));
}

async function createPngBytes(width: number, height: number): Promise<Buffer> {
  const sharp = (loadSharp() as unknown) as (input: unknown) => {
    png(): { toBuffer(): Promise<Buffer> };
  };
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 40, g: 120, b: 220 },
    },
  }).png().toBuffer();
}

async function createJpegBytes(width: number, height: number): Promise<Buffer> {
  const sharp = (loadSharp() as unknown) as (input: unknown) => {
    jpeg(): { toBuffer(): Promise<Buffer> };
  };
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 220, g: 120, b: 40 },
    },
  }).jpeg().toBuffer();
}

async function createAvifBytes(width: number, height: number): Promise<Buffer> {
  const sharp = (loadSharp() as unknown) as (input: unknown) => {
    avif(): { toBuffer(): Promise<Buffer> };
  };
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: { r: 80, g: 40, b: 200 },
    },
  }).avif().toBuffer();
}

function importNoConflict(service: LibraryService, libraryId: string, sourcePath: string): void {
  sharedImportNoConflict(service, libraryId, sourcePath);
}

function mediaJobOfKind(
  service: LibraryService,
  libraryId: string,
  kind: 'generate_thumbnail' | 'extract_metadata' | 'extract_palette',
) {
  return service.listMediaJobs(libraryId).jobs.find((job) => job.kind === kind);
}

afterEach(() => {
  extractAuthorFromExifMock.mockReset();
  extractAuthorFromExifMock.mockResolvedValue(null);
  for (const root of temporaryRoots.splice(0)) {
    try {
      rmSync(root, { force: true, recursive: true });
    } catch {
      // Cleanup is best-effort.
    }
  }
});

describe('schema v9 migration', () => {
  it('creates revision_artifacts and jobs tables', () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'V9', selectedParentPath: root });

    const db = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    expect(db.pragma('user_version', { simple: true })).toBe(SUPPORTED_SCHEMA_VERSION);
    expect(db.pragma('user_version', { simple: true })).toBe(SUPPORTED_SCHEMA_VERSION);

    const revArtifactCols = (db.prepare("PRAGMA table_info('revision_artifacts')").all() as Array<{ name: string }>).map((c) => c.name);
    expect(revArtifactCols).toContain('artifact_id');
    expect(revArtifactCols).toContain('revision_id');
    expect(revArtifactCols).toContain('kind');
    expect(revArtifactCols).toContain('status');
    expect(revArtifactCols).toContain('file_path');
    expect(revArtifactCols).toContain('generator_version');
    expect(revArtifactCols).toContain('invalidated_at');
    expect(revArtifactCols).toContain('duration_ms');
    expect(revArtifactCols).toContain('dominant_hue');
    expect(revArtifactCols).toContain('dominant_lightness');
    expect(revArtifactCols).toContain('artifact_role');
    expect(revArtifactCols).toContain('generator_id');
    expect(revArtifactCols).toContain('settings_hash');
    expect(revArtifactCols).toContain('artifact_key');

    const jobsCols = (db.prepare("PRAGMA table_info('jobs')").all() as Array<{ name: string }>).map((c) => c.name);
    expect(jobsCols).toContain('job_id');
    expect(jobsCols).toContain('asset_id');
    expect(jobsCols).toContain('kind');
    expect(jobsCols).toContain('status');
    expect(jobsCols).toContain('priority');

    db.close();
    service.closeAll();
  });

  it('has unique index on revision_artifacts_current', () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'Idx', selectedParentPath: root });

    const db = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    const indexes = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'revision_artifacts_current'").all() as Array<{ name: string }>);
    expect(indexes).toHaveLength(1);

    db.close();
    service.closeAll();
  });

  it('creates .serpent/artifacts directory', () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'Artifacts', selectedParentPath: root });

    expect(existsSync(path.join(created.libraryPath, '.serpent', 'artifacts'))).toBe(true);

    service.closeAll();
  });

  it('has jobs_library_status_priority index', () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'JobIdx', selectedParentPath: root });

    const db = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    const indexes = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'jobs_library_status_priority'").all() as Array<{ name: string }>);
    expect(indexes).toHaveLength(1);

    db.close();
    service.closeAll();
  });

  it('uses the recent-job ordering index for bounded task-panel pages', () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'RecentJobIdx', selectedParentPath: root });

    const db = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    const plan = db.prepare(
      `EXPLAIN QUERY PLAN
       SELECT j.job_id
         FROM jobs j
         LEFT JOIN assets a ON a.asset_id = j.asset_id
        WHERE j.library_id = ?
          AND j.kind IN (
            'generate_thumbnail', 'generate_video_poster', 'extract_metadata',
            'generate_contact_sheet', 'generate_webm_proxy', 'generate_audio_proxy',
            'extract_palette'
          )
          AND (j.error_code IS NULL OR j.error_code <> 'ASSET_IGNORED')
          AND (j.asset_id IS NULL OR a.deleted_at IS NULL)
        ORDER BY j.created_at DESC, j.job_id DESC
        LIMIT 500`,
    ).all(created.libraryId) as Array<{ detail: string }>;
    const details = plan.map((step) => step.detail).join('\n');
    expect(details).toContain('jobs_library_created_desc');
    expect(details).not.toContain('USE TEMP B-TREE FOR ORDER BY');

    db.close();
    service.closeAll();
  });
});

describe('detectMediaType', () => {
  it('detects product image types, including OIIO and RAW derivatives', () => {
    for (const filename of [
      'photo.png', 'photo.jpeg', 'photo.JFIF', 'photo.gif', 'photo.webp', 'photo.avif', 'photo.bmp',
      'photo.tiff', 'photo.tga', 'photo.exr', 'photo.ico', 'layer.psd',
      'camera.dng', 'camera.cr2', 'camera.cr3', 'camera.nef', 'camera.arw',
      'camera.raf', 'camera.orf', 'camera.rw2',
    ]) {
      expect(LibraryService.detectMediaType(filename)).toBe('image');
    }
  });

  it('detects video types', () => {
    for (const filename of [
      'video.mp4', 'video.mov', 'video.avi', 'video.wmv', 'video.webm',
      'video.mkv', 'video.m4v',
    ]) {
      expect(LibraryService.detectMediaType(filename)).toBe('video');
    }
  });

  it('returns other only for unknown extensions', () => {
    expect(LibraryService.detectMediaType('file.xyz')).toBe('other');
  });
});

describe('generateThumbnail (sharp)', () => {
  it('imports, thumbnails, and serves a JPEG bitstream with a .jfif filename', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'Jfif', selectedParentPath: root });
    const sourcePath = path.join(root, 'reference.jfif');
    writeFileSync(sourcePath, await createJpegBytes(24, 16));
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;

    await expect(service.generateThumbnail({
      libraryId: created.libraryId,
      assetId: asset.assetId,
    })).resolves.toMatchObject({ artifactId: expect.any(String) });
    expect(service.listAssets({
      libraryId: created.libraryId,
      recursive: true,
    })[0]).toMatchObject({ width: 24, height: 16 });
    expect(service.getPreviewArtifact(created.libraryId, asset.assetId)).toMatchObject({
      mediaType: 'image',
      status: 'ready',
      playbackMode: 'source',
      sourceMimeType: 'image/jpeg',
    });
    expect(service.getCurrentMediaSource(
      created.libraryId,
      asset.assetId,
      asset.currentRevisionId,
    )).toMatchObject({ mimeType: 'image/jpeg' });

    service.closeAll();
  });

  it('fails a missing source as ASSET_NOT_FOUND instead of LIBRARY_NOT_WRITABLE', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'MissingThumb', selectedParentPath: root });
    const sourcePath = path.join(root, 'gone.jpg');
    writeFileSync(sourcePath, await createJpegBytes(24, 16));
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;
    unlinkSync(service.resolveAssetPath(created.libraryId, asset.assetId));

    await expect(service.generateThumbnail({
      libraryId: created.libraryId,
      assetId: asset.assetId,
    })).rejects.toMatchObject({ code: 'ASSET_NOT_FOUND' });
    expect(service.getCurrentArtifact(created.libraryId, asset.assetId, 'thumbnail'))
      .toMatchObject({ status: 'failed', errorCode: 'SOURCE_NOT_FOUND' });

    service.closeAll();
  });

  it('imports, thumbnails, and serves AVIF as a native image (Serpent-c93c75)', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'Avif', selectedParentPath: root });
    const sourcePath = path.join(root, 'poster.avif');
    writeFileSync(sourcePath, await createAvifBytes(24, 16));
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;

    await expect(service.generateThumbnail({
      libraryId: created.libraryId,
      assetId: asset.assetId,
    })).resolves.toMatchObject({ artifactId: expect.any(String) });
    expect(service.listAssets({
      libraryId: created.libraryId,
      recursive: true,
    })[0]).toMatchObject({
      mediaType: 'image',
      width: 24,
      height: 16,
    });
    expect(service.getPreviewArtifact(created.libraryId, asset.assetId)).toMatchObject({
      mediaType: 'image',
      status: 'ready',
      playbackMode: 'source',
      sourceMimeType: 'image/avif',
    });
    expect(service.getCurrentMediaSource(
      created.libraryId,
      asset.assetId,
      asset.currentRevisionId,
    )).toMatchObject({ mimeType: 'image/avif' });

    service.closeAll();
  });

  it('uses a bounded plugin artifact from the media queue before native decoding', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'PluginMedia', selectedParentPath: root });
    const sourcePath = path.join(root, 'broken.png');
    createCorruptImage(sourcePath);
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;
    const pluginBytes = VALID_1X1_PNG.toString('base64');

    service.enqueueThumbnailJobs(created.libraryId);
    let thumbnailResult: { width?: number; height?: number } | undefined;
    expect(await service.processThumbnailQueue(created.libraryId, {
      maxJobs: 1,
      onResult: (result) => {
        thumbnailResult = result;
      },
      pluginMediaProvider: async ({ assetId }) =>
        (await service.writePluginMediaArtifact({
          libraryId: created.libraryId,
          assetId,
          mimeType: 'image/png',
          bytesBase64: pluginBytes,
          providerId: 'probe-thumbnail',
        })).artifactId,
    })).toBe(1);
    expect(thumbnailResult).toMatchObject({ width: 1, height: 1 });

    const artifact = service.getCurrentArtifact(created.libraryId, asset.assetId, 'thumbnail');
    expect(artifact).toMatchObject({
      status: 'ready',
      mimeType: 'image/png',
      generatorVersion: 'plugin:probe-thumbnail',
      width: 1,
      height: 1,
    });
    expect(readFileSync(service.getArtifactAbsolutePath(created.libraryId, artifact!.artifactId)))
      .toEqual(VALID_1X1_PNG);
    service.closeAll();
  });

  it('serves a plugin image artifact for an otherwise unsupported preview', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'PluginPreview', selectedParentPath: root });
    const sourcePath = path.join(root, 'sample.probe');
    writeFileSync(sourcePath, 'plugin-owned-source');
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;

    const artifact = await service.writePluginMediaArtifact({
      libraryId: created.libraryId,
      assetId: asset.assetId,
      mimeType: 'image/png',
      bytesBase64: VALID_1X1_PNG.toString('base64'),
      providerId: 'probe-preview',
    });

    expect(service.getPreviewArtifact(created.libraryId, asset.assetId)).toMatchObject({
      mediaType: 'image',
      status: 'ready',
      artifactId: artifact.artifactId,
      mimeType: 'image/png',
    });
    service.closeAll();
  });

  it('does not repeatedly decode a damaged HEIC on viewer polls', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    try {
      const { libraryId } = service.createLibrary({ displayName: 'Invalid', selectedParentPath: root });
      const source = path.join(root, 'invalid.heic');
      writeFileSync(source, 'invalid');
      importNoConflict(service, libraryId, source);
      const { assetId } = service.listAssets({ libraryId, recursive: true })[0]!;
      const read = () => service.resolvePreviewArtifact(libraryId, assetId, undefined, undefined, 'viewer');
      const first = await read();
      expect(first.status).toBe('failed');
      expect((await read()).artifactId).toBe(first.artifactId);
    } finally {
      service.closeAll();
    }
  });

  it('decodes HEIC thumbnails and a separate full-size viewer image', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    try {
      const { libraryId, libraryPath } = service.createLibrary({ displayName: 'HEIF', selectedParentPath: root });
      const source = path.join(root, 'red.heic');
      writeFileSync(source, heifFixture);
      importNoConflict(service, libraryId, source);
      const { assetId } = service.listAssets({ libraryId, recursive: true })[0]!;
      const thumbnail = await service.generateThumbnail({ libraryId, assetId });
      expect(service.listAssets({ libraryId, recursive: true })[0]).toMatchObject({ width: 812, height: 528 });
      const viewer = await service.resolvePreviewArtifact(libraryId, assetId, undefined, undefined, 'viewer');
      expect(viewer).toMatchObject({ status: 'ready', mimeType: 'image/png' });
      const sharp = loadSharp();
      for (const [id, ext, width] of [[thumbnail!.artifactId, 'jpg', 512], [viewer.artifactId, 'png', 812]] as const) {
        const decoded = await sharp(path.join(libraryPath, '.serpent', 'artifacts', id + '.' + ext)).raw().toBuffer({ resolveWithObject: true });
        expect(decoded.info.width).toBe(width);
        expect(decoded.data[0]).toBeGreaterThan(230);
      }
    } finally {
      service.closeAll();
    }
  });

  it('generates a JPEG thumbnail for an opaque PNG asset (Serpent-thumb-perf)', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'PNG', selectedParentPath: root });

    const sourcePath = path.join(root, 'test.png');
    writeFileSync(sourcePath, await createPngBytes(2048, 1024));
    importNoConflict(service, created.libraryId, sourcePath);

    const assets = service.listAssets({ libraryId: created.libraryId, recursive: true });
    expect(assets).toHaveLength(1);

    const result = (await service.generateThumbnail({ libraryId: created.libraryId, assetId: assets[0]!.assetId }))!;
    expect(result.artifactId).toBeTruthy();

    // Opaque sources encode as JPEG now — several times faster than WebP.
    const artifactPath = path.join(created.libraryPath, '.serpent', 'artifacts', `${result.artifactId}.jpg`);
    expect(existsSync(artifactPath)).toBe(true);

    // Verify revision_artifacts row
    const db = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    const row = db.prepare('SELECT kind, status, mime_type, generator_version FROM revision_artifacts WHERE artifact_id = ?').get(result.artifactId) as { kind: string; status: string; mime_type: string; generator_version: string };
    expect(row.kind).toBe('thumbnail');
    expect(row.status).toBe('ready');
    expect(row.mime_type).toBe('image/jpeg');
    expect(row.generator_version).toContain('sharp@');
    db.close();

    const refreshed = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;
    expect(refreshed).toMatchObject({ width: 2048, height: 1024 });

    service.closeAll();
  });

  it('keeps WebP for an alpha PNG so transparency survives (Serpent-thumb-perf)', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'AlphaPNG', selectedParentPath: root });
    const sharp = (loadSharp() as unknown) as (input: {
      create: { width: number; height: number; channels: number; background: Record<string, number> };
    }) => { png(): { toFile(path: string): Promise<unknown> } };
    const sourcePath = path.join(root, 'alpha.png');
    await sharp({
      create: {
        width: 64,
        height: 48,
        channels: 4,
        background: { r: 10, g: 20, b: 30, alpha: 0.4 },
      },
    }).png().toFile(sourcePath);
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;
    const result = (await service.generateThumbnail({ libraryId: created.libraryId, assetId: asset.assetId }))!;
    const webpPath = path.join(created.libraryPath, '.serpent', 'artifacts', `${result.artifactId}.webp`);
    expect(existsSync(webpPath)).toBe(true);
    const db = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    const row = db.prepare('SELECT mime_type FROM revision_artifacts WHERE artifact_id = ?').get(result.artifactId) as { mime_type: string };
    db.close();
    expect(row.mime_type).toBe('image/webp');
    service.closeAll();
  });

  it('refreshes source dimensions after plugin-style content replacement', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'ReplaceDimensions', selectedParentPath: root });
    const sourcePath = path.join(root, 'upscale.png');
    writeFileSync(sourcePath, await createPngBytes(256, 128));
    importNoConflict(service, created.libraryId, sourcePath);

    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;
    await service.generateThumbnail({ libraryId: created.libraryId, assetId: asset.assetId });
    expect(service.listAssets({ libraryId: created.libraryId, recursive: true })[0])
      .toMatchObject({ width: 256, height: 128 });

    const upscaled = await createPngBytes(2048, 1024);
    const replacement = service.replaceManagedAssetContent({
      libraryId: created.libraryId,
      assetId: asset.assetId,
      dataBase64: upscaled.toString('base64'),
      expectedRevisionId: asset.currentRevisionId,
    });
    expect(replacement.byteSize).toBe(upscaled.byteLength);

    expect(await service.processThumbnailQueue(created.libraryId, { maxJobs: 1 })).toBe(1);
    expect(service.listAssets({ libraryId: created.libraryId, recursive: true })[0])
      .toMatchObject({
        currentRevisionId: replacement.revisionId,
        byteSize: upscaled.byteLength,
        width: 2048,
        height: 1024,
      });

    service.closeAll();
  });

  it('auto-orients EXIF orientation 6 and writes an sRGB thumbnail', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'Orientation', selectedParentPath: root });
    const sourcePath = path.join(root, 'portrait.jpg');
    const sharp = (loadSharp() as unknown) as (input: unknown) => {
      jpeg(): { withMetadata(metadata: { orientation: number }): { toFile(path: string): Promise<unknown> } };
    };
    await sharp({
      create: {
        width: 40,
        height: 20,
        channels: 3,
        background: { r: 200, g: 40, b: 20 },
      },
    }).jpeg().withMetadata({ orientation: 6 }).toFile(sourcePath);
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;

    const result = (await service.generateThumbnail({
      libraryId: created.libraryId,
      assetId: asset.assetId,
    }))!;
    const artifactPath = path.join(
      created.libraryPath,
      '.serpent',
      'artifacts',
      `${result.artifactId}.jpg`,
    );
    const metadata = await ((loadSharp() as unknown) as (input: string) => {
      metadata(): Promise<{ width?: number; height?: number; orientation?: number; space?: string }>;
    })(artifactPath).metadata();
    expect(metadata.width).toBe(20);
    expect(metadata.height).toBe(40);
    expect(metadata.orientation).toBeUndefined();
    expect(metadata.space).toBe('srgb');

    service.closeAll();
  });

  it('generates a JPEG thumbnail for a JPEG asset (Serpent-thumb-perf)', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'JPEG', selectedParentPath: root });

    // A real opaque JPEG (the old fixture wrote RGBA PNG bytes with a .jpg
    // name, which reads as an alpha image and would take the webp path).
    const sharp = (loadSharp() as unknown) as (input: {
      create: { width: number; height: number; channels: number; background: Record<string, number> };
    }) => { jpeg(): { toFile(path: string): Promise<unknown> } };
    const sourcePath = path.join(root, 'test.jpg');
    await sharp({
      create: {
        width: 32,
        height: 24,
        channels: 3,
        background: { r: 120, g: 80, b: 40 },
      },
    }).jpeg().toFile(sourcePath);
    importNoConflict(service, created.libraryId, sourcePath);

    const assets = service.listAssets({ libraryId: created.libraryId, recursive: true });
    const result = (await service.generateThumbnail({ libraryId: created.libraryId, assetId: assets[0]!.assetId }))!;
    expect(result.artifactId).toBeTruthy();
    expect(existsSync(path.join(created.libraryPath, '.serpent', 'artifacts', `${result.artifactId}.jpg`))).toBe(true);
    expect(service.getCurrentArtifact(created.libraryId, assets[0]!.assetId, 'thumbnail'))
      .toMatchObject({
        artifactRole: 'card-thumbnail',
        generatorId: expect.stringContaining('sharp@'),
        settingsHash: 'default',
        artifactKey: expect.stringContaining('card-thumbnail'),
      });

    service.closeAll();
  });

  it('recovers a truncated JPEG through the bundled FFmpeg fallback', async () => {
    const root = temporaryRoot();
    const service = new LibraryService({
      sharpFn: () => ({
        async metadata() {
          throw new Error('sharp rejected truncated JPEG');
        },
        rotate() { return this; },
        toColourspace() { return this; },
        resize() { return this; },
        composite() { return this; },
        webp() { return this; },
        jpeg() { return this; },
        async toFile() { throw new Error('sharp output should not be used'); },
      }),
      spawnFn: async (_command, args) => {
        const outputPath = args.at(-1)!;
        writeFileSync(outputPath, VALID_1X1_PNG);
        return { stdout: Buffer.alloc(0), stderr: '', exitCode: 0 };
      },
    });
    const created = service.createLibrary({ displayName: 'TruncatedJPEG', selectedParentPath: root });
    const sourcePath = path.join(root, 'truncated.jpg');
    // The decoder seam is the focus of this test; the mock FFmpeg output
    // represents the recoverable scanlines of a real truncated JPEG.
    writeFileSync(sourcePath, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]));
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;

    const result = await service.generateThumbnail({
      libraryId: created.libraryId,
      assetId: asset.assetId,
    });
    expect(result?.artifactId).toBeTruthy();
    expect(service.getCurrentArtifact(created.libraryId, asset.assetId, 'thumbnail'))
      .toMatchObject({
        status: 'ready',
        mimeType: 'image/webp',
        generatorVersion: expect.stringContaining('truncated-jpeg-recovery'),
      });

    service.closeAll();
  });

  it('sets status=failed for corrupt images', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'Corrupt', selectedParentPath: root });

    const sourcePath = path.join(root, 'corrupt.png');
    createCorruptImage(sourcePath);
    importNoConflict(service, created.libraryId, sourcePath);

    const assets = service.listAssets({ libraryId: created.libraryId, recursive: true });
    expect(assets).toHaveLength(1);

    await expect(
      service.generateThumbnail({ libraryId: created.libraryId, assetId: assets[0]!.assetId }),
    ).rejects.toBeInstanceOf(LibraryServiceError);

    // Verify failed artifact exists
    const db = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    const row = db.prepare("SELECT status, error_code FROM revision_artifacts WHERE revision_id = ? AND kind = 'thumbnail'").get(assets[0]!.currentRevisionId) as { status: string; error_code: string } | undefined;
    expect(row).toBeDefined();
    expect(row!.status).toBe('failed');
    db.close();

    service.closeAll();
  });

  it('rejects video generation when FFmpeg is missing without returning an empty artifact ID', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'Video', selectedParentPath: root });

    const sourcePath = path.join(root, 'video.mp4');
    writeFileSync(sourcePath, Buffer.alloc(1024, 0));
    importNoConflict(service, created.libraryId, sourcePath);

    const assets = service.listAssets({ libraryId: created.libraryId, recursive: true });
    await expect(service.generateThumbnail({
      libraryId: created.libraryId,
      assetId: assets[0]!.assetId,
    })).rejects.toMatchObject({ reason: 'MEDIA_PROCESSING_FAILED' });

    // Verify failed artifacts were created
    const db = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    const failedCount = db.prepare("SELECT COUNT(*) AS count FROM revision_artifacts WHERE revision_id = ? AND status = 'failed'").get(assets[0]!.currentRevisionId) as { count: number };
    expect(failedCount.count).toBeGreaterThan(0);
    db.close();

    service.closeAll();
  });

  it('rejects EXR assets when oiiotool is missing and writes failed artifact', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'EXR', selectedParentPath: root });

    const sourcePath = path.join(root, 'render.exr');
    writeFileSync(sourcePath, Buffer.alloc(1024, 0));
    importNoConflict(service, created.libraryId, sourcePath);

    const assets = service.listAssets({ libraryId: created.libraryId, recursive: true });
    await expect(
      service.generateThumbnail({ libraryId: created.libraryId, assetId: assets[0]!.assetId }),
    ).rejects.toThrow();

    service.closeAll();
  });

  it('handles non-existent asset gracefully', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'NAsset', selectedParentPath: root });

    await expect(
      service.generateThumbnail({ libraryId: created.libraryId, assetId: 'nonexistent-id' }),
    ).rejects.toThrow();

    service.closeAll();
  });
});

describe('getThumbnailArtifact', () => {
  it('returns null when no thumbnail exists', () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'NoThumb', selectedParentPath: root });

    const sourcePath = path.join(root, 'test.png');
    createTestImage(sourcePath);
    importNoConflict(service, created.libraryId, sourcePath);

    const assets = service.listAssets({ libraryId: created.libraryId, recursive: true });
    expect(service.getThumbnailArtifact(created.libraryId, assets[0]!.assetId)).toBeNull();

    service.closeAll();
  });

  it('returns artifact info after generation', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'WithThumb', selectedParentPath: root });

    const sourcePath = path.join(root, 'test.png');
    createTestImage(sourcePath);
    importNoConflict(service, created.libraryId, sourcePath);

    const assets = service.listAssets({ libraryId: created.libraryId, recursive: true });
    await service.generateThumbnail({ libraryId: created.libraryId, assetId: assets[0]!.assetId });

    const artifact = service.getThumbnailArtifact(created.libraryId, assets[0]!.assetId);
    expect(artifact).toBeTruthy();
    expect(artifact!.artifactId).toBeTruthy();
    expect(artifact!.filePath).toBeTruthy();

    service.closeAll();
  });

  it('returns a ready video poster as the card image artifact for native drag previews', () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'VideoPoster', selectedParentPath: root });
    const sourcePath = path.join(root, 'test.mp4');
    writeFileSync(sourcePath, Buffer.alloc(1024, 0));
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;
    const db = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    const posterPath = path.join(created.libraryPath, '.serpent', 'artifacts', 'drag-poster.jpg');
    createTestImage(posterPath);
    db.prepare(
      `INSERT INTO revision_artifacts
         (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
          generator_version, status, generated_at)
       VALUES (?, ?, 'video_poster', 'image/jpeg', ?, ?, 'test', 'ready', ?)`,
    ).run(
      'poster-for-drag',
      asset.currentRevisionId,
      readFileSync(posterPath).byteLength,
      'drag-poster.jpg',
      new Date().toISOString(),
    );
    db.close();

    expect(service.getThumbnailArtifact(created.libraryId, asset.assetId)).toMatchObject({
      artifactId: 'poster-for-drag',
      filePath: 'drag-poster.jpg',
    });
    expect(service.getArtifactAbsolutePath(
      created.libraryId,
      'poster-for-drag',
      'preview',
    )).toBe(posterPath);

    service.closeAll();
  });

  it('invalidates old artifacts on content change', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'Invalidate', selectedParentPath: root });

    const assetPath = path.join(root, 'inval.png');
    createTestImage(assetPath);
    importNoConflict(service, created.libraryId, assetPath);

    const assets = service.listAssets({ libraryId: created.libraryId, recursive: true });
    await service.generateThumbnail({ libraryId: created.libraryId, assetId: assets[0]!.assetId });

    const oldArtifact = service.getThumbnailArtifact(created.libraryId, assets[0]!.assetId);
    expect(oldArtifact).toBeTruthy();

    // Modify the file inside the library's Assets directory (where refreshManagedAssets scans)
    const managedAssetPath = service.resolveAssetPath(created.libraryId, assets[0]!.assetId);
    writeFileSync(managedAssetPath, Buffer.concat([VALID_1X1_PNG, Buffer.from('extra content')]));

    service.refreshManagedAssets(created.libraryId);

    // Old artifact should be invalidated
    const db = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    const oldRow = db.prepare('SELECT invalidated_at FROM revision_artifacts WHERE artifact_id = ?').get(oldArtifact!.artifactId) as { invalidated_at: string | null } | undefined;
    expect(oldRow).toBeTruthy();
    expect(oldRow!.invalidated_at).toBeTruthy();

    // A new thumbnail job should be queued
    const queuedJobs = db.prepare("SELECT COUNT(*) AS count FROM jobs WHERE asset_id = ? AND kind = 'generate_thumbnail' AND status = 'queued'").get(assets[0]!.assetId) as { count: number };
    expect(queuedJobs.count).toBeGreaterThanOrEqual(1);
    db.close();

    service.closeAll();
  });
});

describe('preview availability while derivatives are generated', () => {
  it('skips known source-direct images before applying the bounded catalog limit', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({
      displayName: 'SourceDirectCatalogAdmission',
      selectedParentPath: root,
    });
    const directPath = path.join(root, 'a-direct.png');
    const derivedPath = path.join(root, 'z-derived.png');
    writeFileSync(directPath, VALID_1X1_PNG);
    writeFileSync(derivedPath, await createPngBytes(2049, 1));
    importNoConflict(service, created.libraryId, directPath);
    importNoConflict(service, created.libraryId, derivedPath);
    const assets = service.listAssets({ libraryId: created.libraryId, recursive: true });
    const direct = assets.find((asset) => asset.displayName === 'a-direct.png')!;
    const derived = assets.find((asset) => asset.displayName === 'z-derived.png')!;
    expect(direct.previewKind).toBe('source');

    const db = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    db.prepare('UPDATE assets SET created_at = ? WHERE asset_id = ?')
      .run('2026-01-02T00:00:00.000Z', direct.assetId);
    db.prepare('UPDATE assets SET created_at = ? WHERE asset_id = ?')
      .run('2026-01-01T00:00:00.000Z', derived.assetId);
    db.close();

    expect(service.enqueueThumbnailJobs(created.libraryId, {
      limit: 1,
      priority: 50,
      skipStaleRepair: true,
    })).toBe(1);
    const verify = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    expect(verify.prepare(
      "SELECT asset_id FROM jobs WHERE kind = 'generate_thumbnail' AND status = 'queued'",
    ).all()).toEqual([{ asset_id: derived.assetId }]);
    verify.close();
    service.closeAll();
  });

  it('serves a low-pixel source just above 1 MiB without queuing a thumbnail', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'ImmediateLosslessImagePreview', selectedParentPath: root });
    const sourcePath = path.join(root, 'moderately-large.png');
    const encoded = await createPngBytes(1024, 768);
    const targetBytes = Math.floor(1.5 * 1024 * 1024);
    expect(encoded.byteLength).toBeLessThan(targetBytes);
    writeFileSync(sourcePath, Buffer.concat([encoded, Buffer.alloc(targetBytes - encoded.byteLength)]));
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;

    expect(asset.byteSize).toBe(targetBytes);
    expect(asset.previewKind).toBe('source');
    expect(asset.previewRevisionId).toBe(asset.currentRevisionId);
    expect(service.enqueueThumbnailJobs(created.libraryId)).toBe(0);
    expect(service.getPreviewArtifact(created.libraryId, asset.assetId)).toMatchObject({
      mediaType: 'image',
      status: 'ready',
      playbackMode: 'source',
      sourceRevisionId: asset.currentRevisionId,
      sourceMimeType: 'image/png',
    });

    service.closeAll();
  });

  it('serves a bounded native image source and skips its thumbnail job', () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'ImmediateImagePreview', selectedParentPath: root });
    const sourcePath = path.join(root, 'portrait.png');
    writeFileSync(sourcePath, VALID_1X1_PNG);
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;

    expect(asset.previewKind).toBe('source');
    expect(asset.previewRevisionId).toBe(asset.currentRevisionId);
    expect(service.enqueueThumbnailJobs(created.libraryId)).toBe(0);
    expect(service.getPreviewArtifact(created.libraryId, asset.assetId)).toMatchObject({
      mediaType: 'image',
      status: 'ready',
      playbackMode: 'source',
      sourceRevisionId: asset.currentRevisionId,
      sourceMimeType: 'image/png',
    });
    expect(service.getCurrentMediaSource(
      created.libraryId,
      asset.assetId,
      asset.currentRevisionId,
    )).toMatchObject({ mimeType: 'image/png' });

    service.closeAll();
  });

  it('keeps a generating video proxy untouched while mounting the source first', () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({
      displayName: 'ImmediateVideoPreview',
      selectedParentPath: root,
    });
    const sourcePath = path.join(root, 'clip.mp4');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;

    const db = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    db.prepare(
      `INSERT INTO revision_artifacts
         (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
          generator_version, status, generated_at)
       VALUES (?, ?, 'webm_proxy', 'video/webm', 0, ?, 'test', 'generating', ?)`,
    ).run(
      'art-generating-proxy',
      asset.currentRevisionId,
      'artifacts/pending-proxy.webm',
      new Date().toISOString(),
    );
    db.close();

    // Serpent-cljb: even an existing in-flight proxy must not steal playback
    // from the original source. The proxy is only a fallback after a real
    // media-element failure.
    expect(service.getPreviewArtifact(created.libraryId, asset.assetId, 'hover')).toMatchObject({
      mediaType: 'video',
      status: 'ready',
      kind: 'webm_proxy',
      mimeType: 'video/mp4',
      playbackMode: 'source',
      sourceRevisionId: asset.currentRevisionId,
    });
    expect(service.getCurrentArtifact(created.libraryId, asset.assetId, 'webm_proxy'))
      .toMatchObject({ status: 'generating', mimeType: 'video/webm' });

    service.closeAll();
  });

  it('keeps a failed video proxy as fallback state while mounting the source first', () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({
      displayName: 'FailedProxyFallsToSource',
      selectedParentPath: root,
    });
    const sourcePath = path.join(root, 'clip.mp4');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;

    const db = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    db.prepare(
      `INSERT INTO revision_artifacts
         (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
          generator_version, status, error_code, generated_at)
       VALUES (?, ?, 'webm_proxy', 'video/webm', 0, ?, 'test', 'failed', 'MEDIA_PROCESSING_FAILED', ?)`,
    ).run(
      'art-failed-proxy',
      asset.currentRevisionId,
      'artifacts/failed-proxy.webm',
      new Date().toISOString(),
    );
    db.close();

    expect(service.getPreviewArtifact(created.libraryId, asset.assetId, 'hover')).toMatchObject({
      mediaType: 'video',
      status: 'ready',
      kind: 'webm_proxy',
      mimeType: 'video/mp4',
      playbackMode: 'source',
      sourceRevisionId: asset.currentRevisionId,
    });
    expect(service.getCurrentArtifact(created.libraryId, asset.assetId, 'webm_proxy'))
      .toMatchObject({ status: 'failed', errorCode: 'MEDIA_PROCESSING_FAILED' });

    service.closeAll();
  });

  it('keeps natively playable WAV playback on the source without queuing a proxy', () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({
      displayName: 'ProxyFirstWav',
      selectedParentPath: root,
    });
    const sourcePath = path.join(root, 'voice.wav');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;

    expect(service.getPreviewArtifact(created.libraryId, asset.assetId, 'hover')).toMatchObject({
      mediaType: 'audio',
      status: 'ready',
      kind: 'audio_proxy',
      mimeType: 'audio/wav',
      playbackMode: 'source',
      sourceRevisionId: asset.currentRevisionId,
    });
    const db = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    expect(
      db.prepare(
        "SELECT kind, status FROM jobs WHERE asset_id = ? AND kind = 'generate_audio_proxy'",
      ).get(asset.assetId),
    ).toBeUndefined();
    db.close();
    service.closeAll();
  });

  it('marks an unsupported asset without offering a generatable preview', () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'UnsupportedPreview', selectedParentPath: root });
    const sourcePath = path.join(root, 'notes.dat');
    writeFileSync(sourcePath, 'plain text');
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;

    expect(service.getPreviewArtifact(created.libraryId, asset.assetId)).toMatchObject({
      mediaType: 'other',
      status: 'missing',
      errorCode: 'UNSUPPORTED_FORMAT',
    });
    expect(service.enqueueThumbnailJobs(created.libraryId)).toBe(0);
    service.closeAll();
  });
});

describe('enqueueThumbnailJobs', () => {
  it('enqueues jobs for assets missing thumbnails', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'Enqueue', selectedParentPath: root });

    const png1 = path.join(root, 'a.png');
    const png2 = path.join(root, 'b.png');
    createTestImage(png1);
    createTestImage(png2);
    importNoConflict(service, created.libraryId, png1);
    importNoConflict(service, created.libraryId, png2);

    const assets = service.listAssets({ libraryId: created.libraryId, recursive: true });
    await service.generateThumbnail({ libraryId: created.libraryId, assetId: assets[0]!.assetId });

    const enqueued = service.enqueueThumbnailJobs(created.libraryId);
    expect(enqueued).toBe(1);

    service.closeAll();
  });

  it('does not enqueue duplicate jobs', () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'NoDup', selectedParentPath: root });

    const png = path.join(root, 'nodup.png');
    createTestImage(png);
    importNoConflict(service, created.libraryId, png);

    expect(service.enqueueThumbnailJobs(created.libraryId)).toBe(1);
    expect(service.enqueueThumbnailJobs(created.libraryId)).toBe(0);

    service.closeAll();
  });

  it('locally invalidates a visible artifact from an older generator before enqueueing', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'StaleGenerator', selectedParentPath: root });
    const source = path.join(root, 'stale.png');
    createTestImage(source);
    importNoConflict(service, created.libraryId, source);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;
    await service.generateThumbnail({ libraryId: created.libraryId, assetId: asset.assetId });

    const db = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    db.prepare(
      `UPDATE revision_artifacts
          SET generator_version = 'sharp@legacy'
        WHERE revision_id = ? AND kind = 'thumbnail' AND invalidated_at IS NULL`,
    ).run(asset.currentRevisionId);
    db.close();

    expect(service.enqueueThumbnailJobs(created.libraryId, { assetIds: [asset.assetId] })).toBe(1);
    const check = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    const rows = check.prepare(
      `SELECT invalidated_at FROM revision_artifacts
        WHERE revision_id = ? AND kind = 'thumbnail'
        ORDER BY generated_at DESC`,
    ).all(asset.currentRevisionId) as Array<{ invalidated_at: string | null }>;
    expect(rows.some((row) => row.invalidated_at !== null)).toBe(true);
    check.close();
    service.closeAll();
  });

  it('caches ready and failed descriptors until the library sequence changes', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'DescriptorCache', selectedParentPath: root });
    const source = path.join(root, 'descriptor-cache.png');
    createTestImage(source);
    importNoConflict(service, created.libraryId, source);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;
    await service.generateThumbnail({ libraryId: created.libraryId, assetId: asset.assetId });

    service.resetArtifactDescriptorCacheMetrics();
    const readyFirst = service.getCurrentArtifact(created.libraryId, asset.assetId, 'thumbnail');
    const readySecond = service.getCurrentArtifact(created.libraryId, asset.assetId, 'thumbnail');
    expect(readyFirst).toMatchObject({ status: 'ready', artifactRole: 'card-thumbnail' });
    expect(readySecond).toMatchObject({ status: 'ready', artifactRole: 'card-thumbnail' });
    expect(service.getArtifactDescriptorCacheMetrics()).toMatchObject({
      misses: 1,
      hits: 1,
      stores: 1,
    });

    const db = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    db.prepare(
      `UPDATE revision_artifacts
          SET status = 'failed', error_code = 'CACHE_PROBE_FAILED'
        WHERE revision_id = ? AND kind = 'thumbnail' AND invalidated_at IS NULL`,
    ).run(asset.currentRevisionId);
    db.close();

    const failedFirst = service.getCurrentArtifact(created.libraryId, asset.assetId, 'thumbnail');
    const failedSecond = service.getCurrentArtifact(created.libraryId, asset.assetId, 'thumbnail');
    expect(failedFirst).toMatchObject({ status: 'failed', errorCode: 'CACHE_PROBE_FAILED' });
    expect(failedSecond).toMatchObject({ status: 'failed', errorCode: 'CACHE_PROBE_FAILED' });
    expect(service.getArtifactDescriptorCacheMetrics()).toMatchObject({
      misses: 2,
      hits: 2,
      stores: 2,
      invalidations: 1,
    });
    service.closeAll();
  });

  it('limits startup work, skips unsupported assets, and prioritizes an explicit visible range', () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'VisibleFirst', selectedParentPath: root });

    const assetIds: string[] = [];
    for (let index = 0; index < 6; index += 1) {
      const source = path.join(root, `image-${String.fromCharCode(97 + index)}.png`);
      createTestImage(source);
      importNoConflict(service, created.libraryId, source);
    }
    const unsupported = path.join(root, 'notes.txt');
    writeFileSync(unsupported, 'not media');
    importNoConflict(service, created.libraryId, unsupported);
    assetIds.push(...service.listAssets({ libraryId: created.libraryId, recursive: true })
      .filter((asset) => asset.displayName.endsWith('.png'))
      .map((asset) => asset.assetId));

    // Serpent-xoaz: the background fill drains most-recently-imported assets
    // first (created_at DESC). Stamp distinct import times so the fill picks
    // a deterministic pair regardless of per-import clock granularity.
    const db = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    const base = Date.parse('2026-01-01T00:00:00.000Z');
    const stamp = db.prepare('UPDATE assets SET created_at = ? WHERE asset_id = ?');
    assetIds.forEach((assetId, index) => {
      stamp.run(new Date(base + index * 1000).toISOString(), assetId);
    });
    db.close();

    // Startup fill (limit 2) takes the two newest assets (last two imported).
    expect(service.enqueueThumbnailJobs(created.libraryId, { limit: 2 })).toBe(2);
    // The explicit visible range schedules an asset the fill did not pick yet
    // — the oldest one — at a higher priority.
    expect(service.enqueueThumbnailJobs(created.libraryId, {
      assetIds: [assetIds[0]!],
      limit: 1,
      priority: 200,
    })).toBe(1);

    const db2 = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    const jobs = db2.prepare(
      "SELECT asset_id, priority FROM jobs WHERE kind = 'generate_thumbnail' ORDER BY priority DESC, created_at",
    ).all() as Array<{ asset_id: string; priority: number }>;
    db2.close();
    expect(jobs).toHaveLength(3);
    expect(jobs[0]).toEqual({ asset_id: assetIds[0], priority: 200 });
    service.closeAll();
  });

  it('defers the startup thumbnail enqueue out of library.open but requeues on demand', () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'ReopenQueue', selectedParentPath: root });
    const source = path.join(root, 'reopen.png');
    createTestImage(source);
    importNoConflict(service, created.libraryId, source);
    service.closeAll();

    // Serpent-4bdd26: the synchronous open no longer enqueues the startup
    // wave (~230ms of full-table scans on a 20k library). The Worker's
    // deferStartupThumbnailScene schedules the same parameters after the
    // renderer reports its first viewport; an explicit caller (automation,
    // CLI) triggers it directly.
    const reopened = service.openLibrary(created.libraryPath);
    const db = new TestDatabase(path.join(reopened.libraryPath, '.serpent', 'library.db'));
    const queuedBefore = db.prepare(
      "SELECT COUNT(*) AS count FROM jobs WHERE kind = 'generate_thumbnail' AND status = 'queued'",
    ).get() as { count: number };
    expect(queuedBefore.count).toBe(0);

    const enqueued = service.enqueueThumbnailJobs(reopened.libraryId, {
      limit: 50,
      priority: 100,
      repairFailed: true,
      retryFailed: true,
    });
    expect(enqueued).toBe(1);
    const queuedAfter = db.prepare(
      "SELECT COUNT(*) AS count FROM jobs WHERE kind = 'generate_thumbnail' AND status = 'queued'",
    ).get() as { count: number };
    expect(queuedAfter.count).toBe(1);
    db.close();
    service.closeAll();
  });

  it('limits visible retryable artifact repair to the requested assets', () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'ScopedFailedRetry', selectedParentPath: root });
    for (const name of ['first.png', 'second.png']) {
      const source = path.join(root, name);
      createTestImage(source);
      importNoConflict(service, created.libraryId, source);
    }
    const assets = service.listAssets({ libraryId: created.libraryId, recursive: true });
    expect(assets).toHaveLength(2);
    const oldFailure = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const databasePath = path.join(created.libraryPath, '.serpent', 'library.db');
    const db = new TestDatabase(databasePath);
    const insertFailed = db.prepare(
      `INSERT INTO revision_artifacts
         (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
          generator_version, status, error_code, generated_at)
       VALUES (?, ?, 'thumbnail', 'image/jpeg', 0, ?, 'test', 'failed',
               'MEDIA_PROCESSING_FAILED', ?)`,
    );
    for (const [index, asset] of assets.entries()) {
      insertFailed.run(`scoped-failed-${index}`, asset.currentRevisionId, `scoped-failed-${index}.jpg`, oldFailure);
    }
    db.close();

    service.enqueueThumbnailJobs(created.libraryId, {
      assetIds: [assets[0]!.assetId],
      retryFailed: true,
      skipStaleRepair: true,
    });
    const afterVisible = new TestDatabase(databasePath);
    expect(afterVisible.prepare(
      'SELECT artifact_id, invalidated_at FROM revision_artifacts WHERE artifact_id LIKE ? ORDER BY artifact_id',
    ).all('scoped-failed-%')).toEqual([
      { artifact_id: 'scoped-failed-0', invalidated_at: expect.any(String) },
      { artifact_id: 'scoped-failed-1', invalidated_at: null },
    ]);
    afterVisible.close();

    service.enqueueThumbnailJobs(created.libraryId, { retryFailed: true, skipStaleRepair: true, limit: 2 });
    const afterBackground = new TestDatabase(databasePath);
    expect(afterBackground.prepare(
      "SELECT invalidated_at FROM revision_artifacts WHERE artifact_id = 'scoped-failed-1'",
    ).get()).toEqual({ invalidated_at: expect.any(String) });
    afterBackground.close();
    service.closeAll();
  });
});

describe('processThumbnailQueue', () => {
  it.each(['png', 'jpg'])(
    'probes a queued %s with unknown dimensions and serves the source without encoding',
    async (extension) => {
      const root = temporaryRoot();
      const service = new LibraryService();
      let db: TestDatabaseConnection | undefined;
      let verify: TestDatabaseConnection | undefined;
      try {
        const created = service.createLibrary({ displayName: 'QueuedSourceDirectProbe', selectedParentPath: root });
        const sourcePath = path.join(root, `small.${extension}`);
        writeFileSync(sourcePath, extension === 'png'
          ? await createPngBytes(480, 480)
          : await createJpegBytes(480, 480));
        importNoConflict(service, created.libraryId, sourcePath);
        const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;
        const dbPath = path.join(created.libraryPath, '.serpent', 'library.db');
        db = new TestDatabase(dbPath);
        db.prepare('DELETE FROM jobs').run();
        db.prepare(
          "DELETE FROM revision_artifacts WHERE revision_id = ? AND kind = 'extracted_metadata'",
        ).run(asset.currentRevisionId);
        const now = new Date().toISOString();
        db.prepare(
          `INSERT INTO jobs
             (job_id, library_id, asset_id, revision_id, kind, status, priority, progress,
              attempt_count, created_at, updated_at)
           VALUES ('unknown-dimensions', ?, ?, ?, 'generate_thumbnail', 'queued', 100, 0.0, 0, ?, ?)`,
        ).run(created.libraryId, asset.assetId, asset.currentRevisionId, now, now);
        db.close();
        db = undefined;

        const results: Array<{ errorCode?: string; width?: number; height?: number; previewKind?: 'source' | null }> = [];
        expect(await service.processThumbnailQueue(created.libraryId, {
          maxJobs: 1,
          jobKinds: ['generate_thumbnail'],
          assetIds: [asset.assetId],
          onResult: (result) => results.push(result),
        })).toBe(1);
        expect(results).toContainEqual(expect.objectContaining({
          errorCode: 'SOURCE_DIRECT', width: 480, height: 480, previewKind: 'source',
        }));

        verify = new TestDatabase(dbPath);
        expect(verify.prepare(
          "SELECT status, error_code FROM jobs WHERE job_id = 'unknown-dimensions'",
        ).get()).toEqual({ status: 'cancelled', error_code: 'SOURCE_DIRECT' });
        expect(verify.prepare(
          "SELECT width, height FROM revision_artifacts WHERE revision_id = ? AND kind = 'extracted_metadata' AND status = 'ready' AND invalidated_at IS NULL",
        ).get(asset.currentRevisionId)).toEqual({ width: 480, height: 480 });
        expect(verify.prepare(
          "SELECT COUNT(*) AS count FROM revision_artifacts WHERE revision_id = ? AND kind = 'thumbnail'",
        ).get(asset.currentRevisionId)).toEqual({ count: 0 });
      } finally {
        verify?.close();
        db?.close();
        service.closeAll();
      }
    },
  );

  it('cancels queued metadata jobs for hidden sequence frames', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({
      displayName: 'HiddenSequenceMetadata',
      selectedParentPath: root,
    });
    const firstPath = path.join(root, 'frame-0001.png');
    const secondPath = path.join(root, 'frame-0002.png');
    createTestImage(firstPath);
    createTestImage(secondPath);
    importNoConflict(service, created.libraryId, firstPath);
    importNoConflict(service, created.libraryId, secondPath);
    const assets = service.listAssets({ libraryId: created.libraryId, recursive: true });
    const first = assets.find((asset) => asset.displayName === 'frame-0001.png')!;
    const second = assets.find((asset) => asset.displayName === 'frame-0002.png')!;
    const db = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO asset_sequences
         (sequence_id, primary_asset_id, fps, created_at, updated_at)
       VALUES ('seq-hidden', ?, 24, ?, ?)`,
    ).run(first.assetId, now, now);
    const insertFrame = db.prepare(
      `INSERT INTO asset_sequence_frames
         (sequence_id, asset_id, frame_number, position)
       VALUES ('seq-hidden', ?, ?, ?)`,
    );
    insertFrame.run(first.assetId, 1, 0);
    insertFrame.run(second.assetId, 2, 1);
    db.prepare(
      `INSERT INTO jobs
         (job_id, library_id, asset_id, revision_id, kind, status, priority, progress,
          attempt_count, created_at, updated_at)
       VALUES ('hidden-metadata', ?, ?, ?, 'extract_metadata', 'queued', 100, 0.0, 0, ?, ?)`,
    ).run(created.libraryId, second.assetId, second.currentRevisionId, now, now);
    db.close();

    await service.processThumbnailQueue(created.libraryId, { maxJobs: 1 });

    const verify = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    const job = verify.prepare(
      `SELECT status, error_code FROM jobs WHERE job_id = 'hidden-metadata'`,
    ).get() as { status: string; error_code: string | null };
    expect(job).toMatchObject({ status: 'cancelled', error_code: 'SEQUENCE_MEMBER' });
    verify.close();
    service.closeAll();
  });

  it('prunes legacy source-direct and current thumbnail rows', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'LegacyAdmissionPrune', selectedParentPath: root });

    const sourceDirectPath = path.join(root, 'source-direct.jfif');
    writeFileSync(sourceDirectPath, await createJpegBytes(1, 1));
    importNoConflict(service, created.libraryId, sourceDirectPath);

    const derivedPath = path.join(root, 'derived.png');
    createTestImage(derivedPath);
    importNoConflict(service, created.libraryId, derivedPath);
    const assets = service.listAssets({ libraryId: created.libraryId, recursive: true });
    const sourceDirect = assets.find((asset) => asset.displayName === 'source-direct.jfif')!;
    const derived = assets.find((asset) => asset.displayName === 'derived.png')!;
    await service.generateThumbnail({ libraryId: created.libraryId, assetId: derived.assetId });
    expect(service.getCurrentArtifact(created.libraryId, derived.assetId, 'thumbnail'))
      .toMatchObject({ status: 'ready' });

    const db = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    db.prepare('DELETE FROM jobs').run();
    const now = new Date().toISOString();
    const insert = db.prepare(
      `INSERT INTO jobs
         (job_id, library_id, asset_id, revision_id, kind, status, priority, progress,
          attempt_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'generate_thumbnail', 'queued', 100, 0.0, 0, ?, ?)`,
    );
    insert.run(
      'legacy-source-direct', created.libraryId, sourceDirect.assetId,
      sourceDirect.currentRevisionId, now, now,
    );
    insert.run(
      'legacy-ready-thumbnail', created.libraryId, derived.assetId,
      derived.currentRevisionId, now, now,
    );
    db.close();

    const directResults: Array<{
      assetId: string;
      errorCode?: string;
      width?: number;
      height?: number;
      revisionId?: string;
      previewKind?: 'source' | null;
      previewRevisionId?: string | null;
    }> = [];
    expect(await service.processThumbnailQueue(created.libraryId, {
      maxJobs: 2,
      jobKinds: ['generate_thumbnail'],
      assetIds: [sourceDirect.assetId, derived.assetId],
      onResult: (result) => directResults.push(result),
    })).toBe(0);
    expect(directResults).toContainEqual({
      assetId: sourceDirect.assetId,
      errorCode: 'SOURCE_DIRECT',
      width: 1,
      height: 1,
      revisionId: sourceDirect.currentRevisionId,
      previewKind: 'source',
      previewRevisionId: sourceDirect.currentRevisionId,
    });

    const verify = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    expect(verify.prepare(
      'SELECT job_id, status, error_code FROM jobs ORDER BY job_id',
    ).all()).toEqual([
      { job_id: 'legacy-ready-thumbnail', status: 'cancelled', error_code: 'ARTIFACT_READY' },
      { job_id: 'legacy-source-direct', status: 'cancelled', error_code: 'SOURCE_DIRECT' },
    ]);
    verify.close();
    service.closeAll();
  });

  it('regenerates an obsolete current thumbnail instead of pruning its queued job', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'ObsoleteThumbnailGenerator', selectedParentPath: root });
    const sourcePath = path.join(root, 'obsolete-generator.png');
    // Exceed the source-direct pixel budget so claim-time admission must
    // regenerate instead of serving the source image directly.
    writeFileSync(sourcePath, await createPngBytes(2048, 1024));
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;

    const db = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    db.prepare('DELETE FROM jobs').run();
    db.prepare(
      "DELETE FROM revision_artifacts WHERE revision_id = ? AND kind = 'extracted_metadata'",
    ).run(asset.currentRevisionId);
    db.prepare(
      `INSERT INTO revision_artifacts
         (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
          generator_version, status, generated_at)
       VALUES (?, ?, 'thumbnail', 'image/jpeg', 1024, 'obsolete-thumbnail.jpg',
               'obsolete-sharp@0', 'ready', ?)`,
    ).run('obsolete-thumbnail', asset.currentRevisionId, new Date().toISOString());
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO jobs
         (job_id, library_id, asset_id, revision_id, kind, status, priority, progress,
          attempt_count, created_at, updated_at)
       VALUES ('obsolete-generator-job', ?, ?, ?, 'generate_thumbnail', 'queued', 100, 0.0, 0, ?, ?)`,
    ).run(created.libraryId, asset.assetId, asset.currentRevisionId, now, now);
    db.close();

    expect(await service.processThumbnailQueue(created.libraryId, {
      maxJobs: 1,
      jobKinds: ['generate_thumbnail'],
      assetIds: [asset.assetId],
    })).toBe(1);

    const verify = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    expect(verify.prepare(
      'SELECT status, error_code FROM jobs WHERE kind = ? AND asset_id = ? ORDER BY created_at DESC LIMIT 1',
    ).get('generate_thumbnail', asset.assetId)).toEqual({ status: 'succeeded', error_code: null });
    expect(verify.prepare(
      "SELECT width, height FROM revision_artifacts WHERE revision_id = ? AND kind = 'extracted_metadata' AND status = 'ready' AND invalidated_at IS NULL",
    ).get(asset.currentRevisionId)).toEqual({ width: 2048, height: 1024 });
    const artifacts = verify.prepare(
      `SELECT artifact_id, status, generator_version, invalidated_at
         FROM revision_artifacts
        WHERE revision_id = ? AND kind = 'thumbnail'
        ORDER BY artifact_id`,
    ).all(asset.currentRevisionId) as Array<{
      artifact_id: string;
      status: string;
      generator_version: string;
      invalidated_at: string | null;
    }>;
    expect(artifacts.find((row) => row.artifact_id === 'obsolete-thumbnail'))
      .toMatchObject({ status: 'ready', generator_version: 'obsolete-sharp@0' });
    expect(artifacts.find((row) => row.artifact_id === 'obsolete-thumbnail')?.invalidated_at)
      .toBeTruthy();
    expect(artifacts.some((row) => row.status === 'ready'
      && row.invalidated_at === null
      && row.generator_version !== 'obsolete-sharp@0')).toBe(true);
    verify.close();
    service.closeAll();
  });

  it('prunes ready current video posters for legacy generate_thumbnail jobs without decoding', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'ReadyVideoPosterPrune', selectedParentPath: root });
    const validPath = path.join(root, 'ready.mp4');
    const stalePath = path.join(root, 'stale.mp4');
    const invalidatedPath = path.join(root, 'invalidated.mp4');
    for (const sourcePath of [validPath, stalePath, invalidatedPath]) {
      writeFileSync(sourcePath, Buffer.alloc(1024, 0));
      importNoConflict(service, created.libraryId, sourcePath);
    }

    const beforeRefresh = service.listAssets({ libraryId: created.libraryId, recursive: true });
    const staleAsset = beforeRefresh.find((asset) => asset.displayName === 'stale.mp4')!;
    const staleRevisionId = staleAsset.currentRevisionId;
    const managedStalePath = service.resolveAssetPath(created.libraryId, staleAsset.assetId);
    writeFileSync(managedStalePath, Buffer.concat([Buffer.alloc(1024, 0), Buffer.from('new revision')]));
    service.refreshManagedAssets(created.libraryId);

    const assets = service.listAssets({ libraryId: created.libraryId, recursive: true });
    const readyAsset = assets.find((asset) => asset.displayName === 'ready.mp4')!;
    const currentStaleAsset = assets.find((asset) => asset.displayName === 'stale.mp4')!;
    const invalidatedAsset = assets.find((asset) => asset.displayName === 'invalidated.mp4')!;
    expect(currentStaleAsset.currentRevisionId).not.toBe(staleRevisionId);

    const db = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    db.prepare('DELETE FROM jobs').run();
    const now = new Date().toISOString();
    const insertJob = db.prepare(
      `INSERT INTO jobs
         (job_id, library_id, asset_id, revision_id, kind, status, priority, progress,
          attempt_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'generate_thumbnail', ?, 100, 0.0, 0, ?, ?)`,
    );
    const insertVideoPoster = db.prepare(
      `INSERT INTO revision_artifacts
         (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
          generator_version, status, generated_at, invalidated_at)
       VALUES (?, ?, 'video_poster', 'image/jpeg', 1024, ?, ?, ?, ?, ?)`,
    );
    const artifactDirectory = path.join(created.libraryPath, '.serpent', 'artifacts');
    mkdirSync(artifactDirectory, { recursive: true });
    writeFileSync(
      path.join(artifactDirectory, 'test-video-poster.jpg'),
      await createJpegBytes(64, 48),
    );
    insertVideoPoster.run(
      'ready-current-video-poster', readyAsset.currentRevisionId,
      'test-video-poster.jpg', CURRENT_VIDEO_POSTER_GENERATOR, 'ready', now, null,
    );
    // A ready artifact from an older revision must not satisfy the current job.
    insertVideoPoster.run(
      'stale-video-poster', staleRevisionId,
      'test-video-poster.jpg', CURRENT_VIDEO_POSTER_GENERATOR, 'ready', now, null,
    );
    // Nor may a ready row that has been invalidated satisfy it.
    insertVideoPoster.run(
      'invalidated-video-poster', invalidatedAsset.currentRevisionId,
      'test-video-poster.jpg', CURRENT_VIDEO_POSTER_GENERATOR, 'ready', now, now,
    );
    db.prepare(
      `INSERT INTO revision_artifacts
         (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
          generator_version, status, error_code, generated_at)
       VALUES (?, ?, 'video_poster', 'image/jpeg', 0, 'failed-poster.jpg',
               '${CURRENT_VIDEO_POSTER_GENERATOR}', 'failed', 'MEDIA_PROCESSING_FAILED', ?)`
    ).run('failed-video-poster', invalidatedAsset.currentRevisionId, now);

    insertJob.run('ready-video-queued', created.libraryId, readyAsset.assetId,
      readyAsset.currentRevisionId, 'queued', now, now);
    insertJob.run('stale-video-queued', created.libraryId, currentStaleAsset.assetId,
      currentStaleAsset.currentRevisionId, 'queued', now, now);
    insertJob.run('stale-video-running', created.libraryId, currentStaleAsset.assetId,
      currentStaleAsset.currentRevisionId, 'running', now, now);
    insertJob.run('invalidated-video-queued', created.libraryId, invalidatedAsset.assetId,
      invalidatedAsset.currentRevisionId, 'queued', now, now);
    insertJob.run('invalidated-video-running', created.libraryId, invalidatedAsset.assetId,
      invalidatedAsset.currentRevisionId, 'running', now, now);
    db.prepare(
      `INSERT INTO jobs
         (job_id, library_id, asset_id, revision_id, kind, status, priority, progress,
          attempt_count, error_code, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'generate_thumbnail', 'failed', 100, 0.0, 1,
               'MEDIA_PROCESSING_FAILED', ?, ?)`
    ).run(
      'invalidated-video-failed', created.libraryId, invalidatedAsset.assetId,
      invalidatedAsset.currentRevisionId, now, now,
    );
    db.close();

    expect(await service.processThumbnailQueue(created.libraryId, {
      maxJobs: 3,
      jobKinds: ['generate_thumbnail'],
      assetIds: [readyAsset.assetId, currentStaleAsset.assetId, invalidatedAsset.assetId],
    })).toBe(2);

    const verify = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    expect(verify.prepare(
      'SELECT job_id, status, error_code FROM jobs ORDER BY job_id',
    ).all()).toEqual([
      { job_id: 'invalidated-video-failed', status: 'failed', error_code: 'MEDIA_PROCESSING_FAILED' },
      { job_id: 'invalidated-video-queued', status: 'cancelled', error_code: 'SINGLE_FLIGHT' },
      { job_id: 'invalidated-video-running', status: 'running', error_code: null },
      { job_id: 'ready-video-queued', status: 'cancelled', error_code: 'ARTIFACT_READY' },
      { job_id: 'stale-video-queued', status: 'cancelled', error_code: 'SINGLE_FLIGHT' },
      { job_id: 'stale-video-running', status: 'running', error_code: null },
    ]);
    verify.close();
    service.closeAll();
  });

  it('bounds scoped ready-artifact pruning and skips the unscoped pre-scan', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'BoundedReadyPrune', selectedParentPath: root });
    for (let index = 0; index < 6; index += 1) {
      const sourcePath = path.join(root, `bounded-${index}.mp4`);
      writeFileSync(sourcePath, Buffer.alloc(1024, index));
      importNoConflict(service, created.libraryId, sourcePath);
    }
    const assets = service.listAssets({ libraryId: created.libraryId, recursive: true })
      .toSorted((left, right) => left.displayName.localeCompare(right.displayName));
    const db = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    db.prepare('DELETE FROM jobs').run();
    const now = new Date().toISOString();
    const insertArtifact = db.prepare(
      `INSERT INTO revision_artifacts
         (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
          generator_version, status, generated_at)
       VALUES (?, ?, 'video_poster', 'image/jpeg', 1024, 'bounded-poster.jpg',
               '${CURRENT_VIDEO_POSTER_GENERATOR}', 'ready', ?)`,
    );
    const insertJob = db.prepare(
      `INSERT INTO jobs
         (job_id, library_id, asset_id, revision_id, kind, status, priority, progress,
          attempt_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'generate_thumbnail', 'queued', ?, 0.0, 0, ?, ?)`,
    );
    assets.forEach((asset, index) => {
      insertArtifact.run(`bounded-poster-${index}`, asset.currentRevisionId, now);
      insertJob.run(
        `bounded-ready-job-${index}`,
        created.libraryId,
        asset.assetId,
        asset.currentRevisionId,
        100 - index,
        now,
        now,
      );
    });
    const scopedAssetIds = assets.slice(2, 4).map((asset) => asset.assetId);
    const prunePlan = db.prepare(
      `EXPLAIN QUERY PLAN
       SELECT jobs.job_id
         FROM jobs INDEXED BY jobs_asset_kind_status
         JOIN assets ready_asset
           ON ready_asset.asset_id = jobs.asset_id
          AND ready_asset.current_revision_id = jobs.revision_id
         JOIN revision_artifacts ready_artifact
           ON ready_artifact.revision_id = jobs.revision_id
          AND ready_artifact.kind IN ('thumbnail', 'video_poster')
          AND ready_artifact.status = 'ready'
          AND ready_artifact.invalidated_at IS NULL
        WHERE jobs.library_id = ?
          AND jobs.status = 'queued'
          AND jobs.kind IN ('generate_thumbnail')
          AND COALESCE(jobs.error_code, '') <> 'IMPORTED_THUMBNAIL_NORMALIZATION'
          AND jobs.asset_id IN (?, ?)
        ORDER BY jobs.priority DESC, jobs.created_at, jobs.job_id
        LIMIT ?`,
    ).all(created.libraryId, ...scopedAssetIds, 2) as Array<{ detail: string }>;
    const prunePlanDetails = prunePlan.map((step) => step.detail).join('\n');
    expect(prunePlanDetails).not.toBe('');
    expect(prunePlanDetails).toContain('jobs_asset_kind_status');
    expect(prunePlanDetails).not.toContain('SCAN jobs');
    console.info(`READY_ARTIFACT_PRUNE_PLAN ${prunePlanDetails}`);
    db.close();

    // With no explicit asset scope, claim-time admission is the only ready
    // check. It claims at most maxJobs and does not run a queue-wide JOIN.
    expect(await service.processThumbnailQueue(created.libraryId, {
      maxJobs: 2,
      jobKinds: ['generate_thumbnail'],
    })).toBe(2);

    const verify = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    expect(verify.prepare(
      `SELECT status, error_code, COUNT(*) AS count
         FROM jobs
        WHERE kind = 'generate_thumbnail'
        GROUP BY status, error_code
        ORDER BY status, error_code`,
    ).all()).toEqual([
      { status: 'cancelled', error_code: 'ARTIFACT_READY', count: 2 },
      { status: 'queued', error_code: null, count: 4 },
    ]);
    verify.close();

    // An explicit 2-ID scope enables the bounded prune and consumes only
    // those IDs; the remaining two rows stay queued for a later wave.
    expect(await service.processThumbnailQueue(created.libraryId, {
      maxJobs: 2,
      jobKinds: ['generate_thumbnail'],
      assetIds: scopedAssetIds,
    })).toBe(0);
    const afterScopedPrune = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    expect(afterScopedPrune.prepare(
      `SELECT status, error_code, COUNT(*) AS count
         FROM jobs
        WHERE kind = 'generate_thumbnail'
        GROUP BY status, error_code
        ORDER BY status, error_code`,
    ).all()).toEqual([
      { status: 'cancelled', error_code: 'ARTIFACT_READY', count: 4 },
      { status: 'queued', error_code: null, count: 2 },
    ]);
    afterScopedPrune.close();
    service.closeAll();
  });

  it('re-enqueues a missing primary preview found after the startup queue prunes it', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'MissingStartupArtifact', selectedParentPath: root });
    const sourcePath = path.join(root, 'missing-startup-artifact.png');
    createTestImage(sourcePath);
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;
    expect(service.enqueueThumbnailJobs(created.libraryId, { assetIds: [asset.assetId] })).toBe(1);
    expect(await service.processThumbnailQueue(created.libraryId, {
      maxJobs: 1,
      jobKinds: ['generate_thumbnail'],
      assetIds: [asset.assetId],
    })).toBe(1);
    const readyArtifact = service.getCurrentArtifact(created.libraryId, asset.assetId, 'thumbnail');
    expect(readyArtifact).toMatchObject({ status: 'ready' });
    const artifactPath = service.getArtifactAbsolutePath(
      created.libraryId,
      readyArtifact!.artifactId,
    );
    expect(existsSync(artifactPath)).toBe(true);

    const beforeClose = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    beforeClose.prepare('DELETE FROM jobs WHERE asset_id = ?').run(asset.assetId);
    const now = new Date().toISOString();
    beforeClose.prepare(
      `INSERT INTO jobs
         (job_id, library_id, asset_id, revision_id, kind, status, priority, progress,
          attempt_count, created_at, updated_at)
       VALUES ('startup-missing-preview', ?, ?, ?, 'generate_thumbnail', 'queued', 100, 0.0, 0, ?, ?)`,
    ).run(created.libraryId, asset.assetId, asset.currentRevisionId, now, now);
    beforeClose.close();
    service.closeAll();
    rmSync(artifactPath);

    const reopenedService = new LibraryService();
    const reopened = reopenedService.openLibrary(created.libraryPath);
    // The first browse can still see the stale ready row; the visible startup
    // queue is admitted before the deferred missing-file reconciliation.
    expect(reopenedService.listAssets({ libraryId: reopened.libraryId, recursive: true })[0])
      .toMatchObject({ thumbnailStatus: 'ready' });
    expect(reopenedService.enqueueThumbnailJobs(reopened.libraryId, {
      assetIds: [asset.assetId],
      priority: 100,
    })).toBe(0);
    expect(await reopenedService.processThumbnailQueue(reopened.libraryId, {
      maxJobs: 1,
      jobKinds: ['generate_thumbnail'],
      assetIds: [asset.assetId],
    })).toBe(0);

    const afterPrune = new TestDatabase(path.join(reopened.libraryPath, '.serpent', 'library.db'));
    expect(afterPrune.prepare(
      'SELECT status, error_code FROM jobs WHERE job_id = ?',
    ).get('startup-missing-preview')).toEqual({ status: 'cancelled', error_code: 'ARTIFACT_READY' });
    afterPrune.close();

    const notifiedAssetIds: string[] = [];
    let requeued = 0;
    await reopenedService.runOpenBackgroundReconciliation(reopened.libraryId, {
      onMissingPrimaryArtifacts: (assetIds: string[]) => {
        notifiedAssetIds.push(...assetIds);
        requeued += reopenedService.enqueueThumbnailJobs(reopened.libraryId, {
          assetIds,
          priority: 50,
          skipStaleRepair: true,
        });
      },
    });

    expect(notifiedAssetIds).toEqual([asset.assetId]);
    expect(requeued).toBe(1);
    const afterReconciliation = new TestDatabase(path.join(reopened.libraryPath, '.serpent', 'library.db'));
    expect(afterReconciliation.prepare(
      "SELECT COUNT(*) AS count FROM jobs WHERE asset_id = ? AND kind = 'generate_thumbnail' AND status = 'queued'",
    ).get(asset.assetId)).toEqual({ count: 1 });
    afterReconciliation.close();

    expect(await reopenedService.processThumbnailQueue(reopened.libraryId, {
      maxJobs: 1,
      jobKinds: ['generate_thumbnail'],
      assetIds: [asset.assetId],
    })).toBe(1);
    const regenerated = reopenedService.getCurrentArtifact(
      reopened.libraryId,
      asset.assetId,
      'thumbnail',
    );
    expect(regenerated).toMatchObject({ status: 'ready' });
    expect(existsSync(reopenedService.getArtifactAbsolutePath(
      reopened.libraryId,
      regenerated!.artifactId,
    ))).toBe(true);
    expect(reopenedService.enqueueThumbnailJobs(reopened.libraryId, {
      assetIds: [asset.assetId],
      skipStaleRepair: true,
    })).toBe(0);
    expect(await reopenedService.processThumbnailQueue(reopened.libraryId, {
      maxJobs: 1,
      jobKinds: ['generate_thumbnail'],
      assetIds: [asset.assetId],
    })).toBe(0);

    reopenedService.closeAll();
  });

  it('re-enqueues a missing video poster through the reconciliation callback', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'MissingVideoPoster', selectedParentPath: root });
    const sourcePath = path.join(root, 'missing-video-poster.mp4');
    writeFileSync(sourcePath, Buffer.alloc(1024, 0));
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;
    const db = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    db.prepare('DELETE FROM jobs').run();
    const now = new Date().toISOString();
    const artifactsDirectory = path.join(created.libraryPath, '.serpent', 'artifacts');
    mkdirSync(artifactsDirectory, { recursive: true });
    writeFileSync(path.join(artifactsDirectory, 'missing-video-poster.jpg'), await createJpegBytes(64, 48));
    db.prepare(
      `INSERT INTO revision_artifacts
         (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
          generator_version, status, generated_at)
       VALUES ('missing-video-poster', ?, 'video_poster', 'image/jpeg', 1024,
               'missing-video-poster.jpg', '${CURRENT_VIDEO_POSTER_GENERATOR}', 'ready', ?)`,
    ).run(asset.currentRevisionId, now);
    db.prepare(
      `INSERT INTO jobs
         (job_id, library_id, asset_id, revision_id, kind, status, priority, progress,
          attempt_count, created_at, updated_at)
       VALUES ('missing-video-poster-job', ?, ?, ?, 'generate_thumbnail', 'queued',
               100, 0.0, 0, ?, ?)`,
    ).run(created.libraryId, asset.assetId, asset.currentRevisionId, now, now);
    db.close();
    service.closeAll();
    rmSync(path.join(artifactsDirectory, 'missing-video-poster.jpg'));

    const reopenedService = new LibraryService();
    const reopened = reopenedService.openLibrary(created.libraryPath);
    expect(await reopenedService.processThumbnailQueue(reopened.libraryId, {
      maxJobs: 1,
      jobKinds: ['generate_thumbnail'],
      assetIds: [asset.assetId],
    })).toBe(0);
    const afterPrune = new TestDatabase(path.join(reopened.libraryPath, '.serpent', 'library.db'));
    expect(afterPrune.prepare(
      'SELECT status, error_code FROM jobs WHERE job_id = ?',
    ).get('missing-video-poster-job')).toEqual({ status: 'cancelled', error_code: 'ARTIFACT_READY' });
    afterPrune.close();

    const notifiedAssetIds: string[] = [];
    let enqueued = 0;
    await reopenedService.runOpenBackgroundReconciliation(reopened.libraryId, {
      onMissingPrimaryArtifacts: (assetIds: string[]) => {
        notifiedAssetIds.push(...assetIds);
        enqueued += reopenedService.enqueueThumbnailJobs(reopened.libraryId, {
          assetIds,
          limit: assetIds.length,
          priority: 50,
          skipStaleRepair: true,
        });
      },
    });
    expect(notifiedAssetIds).toEqual([asset.assetId]);
    expect(enqueued).toBe(1);
    const afterReconciliation = new TestDatabase(path.join(reopened.libraryPath, '.serpent', 'library.db'));
    expect(afterReconciliation.prepare(
      "SELECT COUNT(*) AS count FROM jobs WHERE asset_id = ? AND kind = 'generate_thumbnail' AND status = 'queued'",
    ).get(asset.assetId)).toEqual({ count: 1 });
    afterReconciliation.close();
    reopenedService.closeAll();
  });

  it('reports every missing primary asset when reconciliation exceeds one claim wave', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'MissingPrimaryScope', selectedParentPath: root });
    const assetCount = 101;
    for (let index = 0; index < assetCount; index += 1) {
      const sourcePath = path.join(root, `missing-primary-${index}-x.png`);
      createTestImage(sourcePath);
      importNoConflict(service, created.libraryId, sourcePath);
    }
    const db = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    const assets = db.prepare(
      `SELECT asset_id, current_revision_id
         FROM assets
        WHERE deleted_at IS NULL
        ORDER BY relative_file_path`,
    ).all() as Array<{
      asset_id: string;
      current_revision_id: string;
    }>;
    expect(assets).toHaveLength(assetCount);
    db.prepare('DELETE FROM jobs').run();
    const now = new Date().toISOString();
    const insertArtifact = db.prepare(
      `INSERT INTO revision_artifacts
         (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
          generator_version, status, generated_at)
       VALUES (?, ?, 'thumbnail', 'image/jpeg', 1024, ?, 'sharp@1', 'ready', ?)`
    );
    assets.forEach((asset, index) => {
      insertArtifact.run(
        `missing-primary-artifact-${index}`,
        asset.current_revision_id,
        `missing-primary-${index}.jpg`,
        now,
      );
    });
    db.close();

    const notifiedAssetIds: string[] = [];
    let requeued = 0;
    await service.runOpenBackgroundReconciliation(created.libraryId, {
      onMissingPrimaryArtifacts: (assetIds: string[]) => {
        notifiedAssetIds.push(...assetIds);
        requeued += service.enqueueThumbnailJobs(created.libraryId, {
          assetIds,
          limit: assetIds.length,
          priority: 50,
          skipStaleRepair: true,
        });
      },
    });

    expect(notifiedAssetIds).toHaveLength(assetCount);
    expect(new Set(notifiedAssetIds).size).toBe(assetCount);
    expect(requeued).toBe(assetCount);
    const verify = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    expect(verify.prepare(
      "SELECT COUNT(*) AS count FROM jobs WHERE kind = 'generate_thumbnail' AND status = 'queued'",
    ).get()).toEqual({ count: assetCount });
    verify.close();
    service.closeAll();
  }, 30_000);

  it('keeps a reconciliation asset exact while an ordinary queue wave is active', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'ConcurrentMissingPrimary', selectedParentPath: root });
    const busyModelPath = path.join(root, 'busy-model.glb');
    writeFileSync(busyModelPath, Buffer.from('glTF'));
    importNoConflict(service, created.libraryId, busyModelPath);
    const missingSourcePath = path.join(root, 'concurrent-missing.png');
    createTestImage(missingSourcePath);
    importNoConflict(service, created.libraryId, missingSourcePath);
    const assets = service.listAssets({ libraryId: created.libraryId, recursive: true });
    const busyModel = assets.find((asset) => asset.displayName === 'busy-model.glb')!;
    const missingAsset = assets.find((asset) => asset.displayName === 'concurrent-missing.png')!;

    const db = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    db.prepare('DELETE FROM jobs').run();
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO revision_artifacts
         (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
          generator_version, status, generated_at)
       VALUES ('concurrent-missing-artifact', ?, 'thumbnail', 'image/jpeg', 1024,
               'concurrent-missing.jpg', 'sharp@1', 'ready', ?)`,
    ).run(missingAsset.currentRevisionId, now);
    const insertJob = db.prepare(
      `INSERT INTO jobs
         (job_id, library_id, asset_id, revision_id, kind, status, priority, progress,
          attempt_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'generate_thumbnail', 'queued', ?, 0.0, 0, ?, ?)`,
    );
    insertJob.run(
      'concurrent-busy-model', created.libraryId, busyModel.assetId,
      busyModel.currentRevisionId, 100, now, now,
    );
    insertJob.run(
      'concurrent-missing-preview', created.libraryId, missingAsset.assetId,
      missingAsset.currentRevisionId, 50, now, now,
    );
    db.close();

    let releaseRenderer!: () => void;
    const rendererReady = new Promise<void>((resolve) => {
      releaseRenderer = resolve;
    });
    let rendererStarted!: () => void;
    const rendererStartedPromise = new Promise<void>((resolve) => {
      rendererStarted = resolve;
    });
    const ordinaryWave = service.processThumbnailQueue(created.libraryId, {
      maxJobs: 1,
      jobKinds: ['generate_thumbnail'],
      modelThumbnailRenderer: async () => {
        rendererStarted();
        await rendererReady;
        return { status: 'failed', errorCode: 'MODEL_RENDER_FAILED' };
      },
    });
    await rendererStartedPromise;

    const notifiedAssetIds: string[] = [];
    await service.runOpenBackgroundReconciliation(created.libraryId, {
      onMissingPrimaryArtifacts: (assetIds: string[]) => {
        notifiedAssetIds.push(...assetIds);
        service.enqueueThumbnailJobs(created.libraryId, {
          assetIds,
          limit: assetIds.length,
          priority: 50,
          skipStaleRepair: true,
        });
      },
    });
    expect(notifiedAssetIds).toEqual([missingAsset.assetId]);

    const whileBusy = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    expect(whileBusy.prepare(
      'SELECT job_id, status FROM jobs ORDER BY job_id',
    ).all()).toEqual([
      { job_id: 'concurrent-busy-model', status: 'running' },
      { job_id: 'concurrent-missing-preview', status: 'queued' },
    ]);
    whileBusy.close();

    releaseRenderer();
    await ordinaryWave;
    const afterOrdinaryWave = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    expect(afterOrdinaryWave.prepare(
      'SELECT job_id, status FROM jobs ORDER BY job_id',
    ).all()).toEqual([
      { job_id: 'concurrent-busy-model', status: 'failed' },
      { job_id: 'concurrent-missing-preview', status: 'queued' },
    ]);
    afterOrdinaryWave.close();

    expect(await service.processThumbnailQueue(created.libraryId, {
      maxJobs: 1,
      jobKinds: ['generate_thumbnail'],
      assetIds: [missingAsset.assetId],
    })).toBe(1);
    const afterExactWave = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    expect(afterExactWave.prepare(
      'SELECT job_id, status FROM jobs WHERE job_id IN (?, ?) ORDER BY job_id',
    ).all('concurrent-busy-model', 'concurrent-missing-preview')).toEqual([
      { job_id: 'concurrent-busy-model', status: 'failed' },
      { job_id: 'concurrent-missing-preview', status: 'succeeded' },
    ]);
    afterExactWave.close();
    service.closeAll();
  }, 30_000);

  it('processes queued jobs', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'Process', selectedParentPath: root });

    const png = path.join(root, 'proc.png');
    createTestImage(png);
    importNoConflict(service, created.libraryId, png);

    service.enqueueThumbnailJobs(created.libraryId);
    const processed = await service.processThumbnailQueue(created.libraryId);
    expect(processed).toBeGreaterThanOrEqual(2);

    // Verify job is succeeded
    const db = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    const job = db.prepare("SELECT status FROM jobs WHERE kind = 'generate_thumbnail' LIMIT 1").get() as { status: string } | undefined;
    expect(job).toBeTruthy();
    expect(job!.status).toBe('succeeded');
    db.close();

    service.closeAll();
  });

  it('re-checks the revision at claim and cancels stale work before decoding', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'StaleAdmission', selectedParentPath: root });
    const firstPath = path.join(root, 'first.png');
    const secondPath = path.join(root, 'second.png');
    createTestImage(firstPath);
    createTestImage(secondPath);
    importNoConflict(service, created.libraryId, firstPath);
    importNoConflict(service, created.libraryId, secondPath);
    const assets = service.listAssets({ libraryId: created.libraryId, recursive: true });
    const first = assets.find((asset) => asset.displayName === 'first.png')!;
    const second = assets.find((asset) => asset.displayName === 'second.png')!;

    const db = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    db.prepare('DELETE FROM jobs').run();
    db.prepare(
      `INSERT INTO jobs
         (job_id, library_id, asset_id, revision_id, kind, status, priority, progress,
          attempt_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'generate_thumbnail', 'queued', 100, 0.0, 0, ?, ?)`,
    ).run(
      'stale-thumbnail-job',
      created.libraryId,
      first.assetId,
      second.currentRevisionId,
      new Date().toISOString(),
      new Date().toISOString(),
    );
    db.close();

    expect(await service.processThumbnailQueue(created.libraryId, {
      maxJobs: 1,
      jobKinds: ['generate_thumbnail'],
      assetIds: [first.assetId],
    })).toBe(1);

    const verify = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    expect(verify.prepare(
      'SELECT status, error_code FROM jobs WHERE job_id = ?',
    ).get('stale-thumbnail-job')).toEqual({ status: 'cancelled', error_code: 'STALE_REVISION' });
    verify.close();
    service.closeAll();
  });

  it('does not enter a non-visual asset into the palette lane after a thumbnail completes', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'NoAudioPalette', selectedParentPath: root });
    const audioPath = path.join(root, 'voice.wav');
    writeFileSync(audioPath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, audioPath);
    const audio = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;

    expect(service.enqueueThumbnailJobs(created.libraryId)).toBe(1);
    await service.processThumbnailQueue(created.libraryId, {
      maxJobs: 1,
      jobKinds: ['generate_thumbnail'],
      assetIds: [audio.assetId],
    });

    const db = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    expect(db.prepare(
      "SELECT COUNT(*) AS count FROM jobs WHERE asset_id = ? AND kind = 'extract_palette'",
    ).get(audio.assetId)).toEqual({ count: 0 });
    db.close();
    service.closeAll();
  });

  it('keeps decoder paths in diagnostics and out of Renderer-visible job details', async () => {
    const root = temporaryRoot();
    const privatePath = path.join(root, 'private-source.png');
    const diagnostics: LibraryServiceDiagnostic[] = [];
    const service = new LibraryService({
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
      sharpFn: () => ({
        async metadata() { throw new Error(`decoder failed at ${privatePath}`); },
        rotate() { return this; },
        toColourspace() { return this; },
        resize() { return this; },
        composite() { return this; },
        webp() { return this; },
        jpeg() { return this; },
        async toFile() { throw new Error('unreachable'); },
      }),
    });
    const created = service.createLibrary({ displayName: 'SafeMediaFailure', selectedParentPath: root });
    createTestImage(privatePath);
    importNoConflict(service, created.libraryId, privatePath);

    service.enqueueThumbnailJobs(created.libraryId);
    await service.processThumbnailQueue(created.libraryId);

    const failed = mediaJobOfKind(service, created.libraryId, 'generate_thumbnail')!;
    expect(failed.status).toBe('failed');
    expect(failed.errorDetail).toContain('local Serpent log');
    expect(failed.errorDetail).not.toContain(root);
    const diagnosticError = diagnostics.find(({ scope, context }) =>
      scope === 'media-job.failed' && context?.kind === 'generate_thumbnail',
    )?.error;
    expect(diagnosticError).toBeInstanceOf(Error);
    expect(diagnosticError).toMatchObject({ cause: { message: expect.stringContaining(privatePath) } });
    service.closeAll();
  });

  it('lists and controls media jobs without touching AI jobs', () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'MediaControls', selectedParentPath: root });
    const png = path.join(root, 'controls.png');
    createTestImage(png);
    importNoConflict(service, created.libraryId, png);
    expect(service.enqueueThumbnailJobs(created.libraryId)).toBe(1);

    let status = service.listMediaJobs(created.libraryId);
    const thumbnail = mediaJobOfKind(service, created.libraryId, 'generate_thumbnail')!;
    expect(thumbnail).toMatchObject({
      kind: 'generate_thumbnail',
      status: 'queued',
      attemptCount: 0,
    });
    const jobId = thumbnail.jobId;
    expect(status.queued).toBeGreaterThanOrEqual(1);
    expect(service.listMediaJobs(created.libraryId, { summaryOnly: true })).toMatchObject({
      running: 0,
      succeeded: 0,
      failed: 0,
      paused: 0,
      cancelled: 0,
      jobs: [],
    });
    expect(service.listMediaJobs(created.libraryId, { summaryOnly: true }).queued).toBeGreaterThanOrEqual(1);

    expect(service.pauseMediaJobs(created.libraryId, [jobId])).toEqual({ pausedCount: 1 });
    expect(mediaJobOfKind(service, created.libraryId, 'generate_thumbnail')).toMatchObject({
      status: 'paused',
    });
    expect(service.resumeMediaJobs(created.libraryId, [jobId])).toEqual({ resumedCount: 1 });
    expect(mediaJobOfKind(service, created.libraryId, 'generate_thumbnail')).toMatchObject({
      status: 'queued',
    });
    expect(service.cancelMediaJobs(created.libraryId, [jobId])).toEqual({ cancelledCount: 1 });
    expect(mediaJobOfKind(service, created.libraryId, 'generate_thumbnail')).toMatchObject({
      status: 'cancelled',
    });

    const db = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    db.prepare(
      "UPDATE jobs SET status = 'failed', attempt_count = 2, error_code = 'TEST_FAILURE' WHERE job_id = ?",
    ).run(jobId);
    db.close();
    expect(service.retryMediaJobs(created.libraryId, [jobId])).toEqual({ retriedCount: 1 });
    status = service.listMediaJobs(created.libraryId);
    expect(mediaJobOfKind(service, created.libraryId, 'generate_thumbnail')).toMatchObject({
      status: 'queued',
      attemptCount: 0,
      errorCode: null,
    });
    expect(status.failed).toBe(0);

    service.closeAll();
  });

  it('backfills EXIF author metadata from a queued thumbnail job', async () => {
    extractAuthorFromExifMock.mockResolvedValue('Queue Author');
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'ExifQueueAuthor', selectedParentPath: root });
    const png = path.join(root, 'author.png');
    createTestImage(png);
    const { assets } = sharedImportNoConflict(service, created.libraryId, png);

    service.enqueueThumbnailJobs(created.libraryId);
    await service.processThumbnailQueue(created.libraryId);

    expect(service.getAssetMetadata({
      libraryId: created.libraryId,
      assetId: assets[0]!.assetId,
    }).author).toBe('Queue Author');
    expect(extractAuthorFromExifMock).toHaveBeenCalledWith(expect.any(String));
    service.closeAll();
  });

  it('recovers running media jobs as queued without resetting attempt_count', () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'MediaRecovery', selectedParentPath: root });
    const png = path.join(root, 'recover.png');
    createTestImage(png);
    importNoConflict(service, created.libraryId, png);
    service.enqueueThumbnailJobs(created.libraryId);
    const jobId = mediaJobOfKind(service, created.libraryId, 'generate_thumbnail')!.jobId;
    const db = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    db.prepare("UPDATE jobs SET status = 'running', attempt_count = 2 WHERE job_id = ?").run(jobId);
    db.close();
    service.closeAll();

    const reopened = new LibraryService();
    reopened.openLibrary(created.libraryPath);
    expect(reopened.listMediaJobs(created.libraryId).jobs.find((job) => job.jobId === jobId)).toMatchObject({
      status: 'queued',
      attemptCount: 2,
      errorCode: 'PROCESS_INTERRUPTED',
    });
    reopened.closeAll();
  });

  it('preserves an explicit playback-fallback intent across process recovery', () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'RecoverExplicitProxy', selectedParentPath: root });
    const source = path.join(root, 'recover.mp4');
    writeFileSync(source, Buffer.alloc(1024));
    importNoConflict(service, created.libraryId, source);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;
    const jobId = service.enqueueArtifactRetry({
      libraryId: created.libraryId,
      assetId: asset.assetId,
      kind: 'webm_proxy',
    });
    const db = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    expect(db.prepare('SELECT error_code FROM jobs WHERE job_id = ?').get(jobId))
      .toEqual({ error_code: 'EXPLICIT_PROXY_FALLBACK' });
    db.prepare("UPDATE jobs SET status = 'running' WHERE job_id = ?").run(jobId);
    db.close();
    service.closeAll();

    const reopened = new LibraryService();
    reopened.openLibrary(created.libraryPath);
    const recoveredDb = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    expect(recoveredDb.prepare(
      'SELECT status, error_code FROM jobs WHERE job_id = ?',
    ).get(jobId)).toEqual({ status: 'queued', error_code: 'EXPLICIT_PROXY_FALLBACK' });
    recoveredDb.close();
    reopened.closeAll();
  });

  it('does not retain artifacts completed after an in-flight cancellation', async () => {
    const root = temporaryRoot();
    let releaseDecode!: () => void;
    let decodeStarted!: () => void;
    const started = new Promise<void>((resolve) => { decodeStarted = resolve; });
    const blocked = new Promise<void>((resolve) => { releaseDecode = resolve; });
    const pipeline = {
      metadata: async () => ({ width: 1, height: 1, format: 'png' }),
      rotate() { return this; },
      toColourspace() { return this; },
      resize() { return this; },
      composite() { return this; },
      webp() { return this; },
      jpeg() { return this; },
      async toFile(outputPath: string) {
        decodeStarted();
        await blocked;
        writeFileSync(outputPath, VALID_1X1_PNG);
      },
    };
    const service = new LibraryService({ sharpFn: () => pipeline });
    const created = service.createLibrary({ displayName: 'MediaCancel', selectedParentPath: root });
    const png = path.join(root, 'late.png');
    createTestImage(png);
    importNoConflict(service, created.libraryId, png);
    service.enqueueThumbnailJobs(created.libraryId);
    const jobId = mediaJobOfKind(service, created.libraryId, 'generate_thumbnail')!.jobId;

    const processing = service.processThumbnailQueue(created.libraryId, { maxJobs: 1 });
    await started;
    expect(service.cancelMediaJobs(created.libraryId, [jobId])).toEqual({ cancelledCount: 1 });
    releaseDecode();
    await processing;

    expect(service.listMediaJobs(created.libraryId).jobs.find((job) => job.jobId === jobId)!.status).toBe('cancelled');
    const db = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    // Header-probed extracted_metadata is intentionally persisted before the
    // decoder is cancelled; the cancellation contract is that no thumbnail
    // artifact from the interrupted job remains.
    expect(db.prepare("SELECT COUNT(*) AS count FROM revision_artifacts WHERE kind = 'thumbnail'").get())
      .toMatchObject({ count: 0 });
    db.close();
    service.closeAll();
  });

  it('requeues and aborts the active wave when its queue signal is cancelled', async () => {
    const root = temporaryRoot();
    let releaseDecode!: () => void;
    let decodeStarted!: () => void;
    const started = new Promise<void>((resolve) => { decodeStarted = resolve; });
    const blocked = new Promise<void>((resolve) => { releaseDecode = resolve; });
    const pipeline = {
      metadata: async () => ({ width: 2049, height: 1, format: 'png' }),
      rotate() { return this; },
      toColourspace() { return this; },
      resize() { return this; },
      composite() { return this; },
      webp() { return this; },
      jpeg() { return this; },
      async toFile(outputPath: string) {
        decodeStarted();
        await blocked;
        writeFileSync(outputPath, VALID_1X1_PNG);
      },
    };
    const service = new LibraryService({ sharpFn: () => pipeline });
    const created = service.createLibrary({ displayName: 'QueueAbort', selectedParentPath: root });
    const source = path.join(root, 'queued-abort.png');
    createTestImage(source);
    importNoConflict(service, created.libraryId, source);
    service.enqueueThumbnailJobs(created.libraryId);
    const jobId = mediaJobOfKind(service, created.libraryId, 'generate_thumbnail')!.jobId;
    const queueController = new AbortController();

    const processing = service.processThumbnailQueue(created.libraryId, {
      maxJobs: 1,
      signal: queueController.signal,
    });
    await started;
    queueController.abort();
    releaseDecode();
    await processing;

    expect(service.listMediaJobs(created.libraryId).jobs.find((job) => job.jobId === jobId))
      .toMatchObject({ status: 'queued' });
    expect(service.getCurrentArtifact(
      created.libraryId,
      service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!.assetId,
      'thumbnail',
    )).toBeNull();
    service.closeAll();
  });

  it('caps Sharp work at the fixed memory-safe pool across assets', async () => {
    const root = temporaryRoot();
    let active = 0;
    let maximum = 0;
    const releases: Array<() => void> = [];
    const waiters: Array<() => void> = [];
    const changed = (): void => { for (const notify of waiters.splice(0)) notify(); };
    const waitFor = async (predicate: () => boolean): Promise<void> => {
      while (!predicate()) await new Promise<void>((resolve) => waiters.push(resolve));
    };
    const sharpFn = () => {
      const pipeline = {
        metadata: async () => ({ width: 1, height: 1, format: 'png' }),
        rotate() { return this; },
        toColourspace() { return this; },
        resize() { return this; },
        composite() { return this; },
        webp() { return this; },
        jpeg() { return this; },
        async toFile(outputPath: string) {
          active += 1;
          maximum = Math.max(maximum, active);
          changed();
          await new Promise<void>((resolve) => releases.push(resolve));
          writeFileSync(outputPath, VALID_1X1_PNG);
          active -= 1;
          changed();
        },
      };
      return pipeline;
    };
    const targets: Array<{ service: LibraryService; libraryId: string; assetId: string }> = [];
    for (let index = 0; index < 5; index += 1) {
      const service = new LibraryService({ sharpFn });
      const created = service.createLibrary({ displayName: `SharpLimit-${index}`, selectedParentPath: root });
      const source = path.join(root, `limit-${index}.png`);
      createTestImage(source);
      importNoConflict(service, created.libraryId, source);
      targets.push({
        service,
        libraryId: created.libraryId,
        assetId: service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!.assetId,
      });
    }
    let completed = 0;
    const operations = targets.map((target) => target.service.generateThumbnail({
      libraryId: target.libraryId,
      assetId: target.assetId,
    }).finally(() => {
      completed += 1;
      changed();
    }));

    expect(workerMediaDecodeConcurrency()).toBeLessThanOrEqual(MEDIA_QUEUE_CONCURRENCY);
    const expectedMaximum = Math.min(targets.length, workerMediaDecodeConcurrency());
    await waitFor(() => active === expectedMaximum);
    expect(maximum).toBe(expectedMaximum);
    releases.splice(0).forEach((release) => release());
    // The held slots free up in waves. Do not assume the final wave size: a
    // fixed two-job pool produces 2 + 2 + 1, while a single-core machine
    // produces 1 + 1 + 1 + 1 + 1.
    while (completed < targets.length) {
      await waitFor(() => releases.length > 0 || completed === targets.length);
      releases.splice(0).forEach((release) => release());
    }
    await Promise.all(operations);
    expect(maximum).toBe(expectedMaximum);
    for (const target of targets) target.service.closeAll();
  });
});

describe('AssetSummary thumbnail enrichment', () => {
  it('includes thumbnailStatus and mediaType', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'Summary', selectedParentPath: root });

    const png = path.join(root, 'sum.png');
    createTestImage(png);
    importNoConflict(service, created.libraryId, png);

    let assets = service.listAssets({ libraryId: created.libraryId, recursive: true });
    expect(assets[0]!.mediaType).toBe('image');
    expect(assets[0]!.thumbnailStatus).toBeNull();
    expect(assets[0]!.thumbnailArtifactId).toBeNull();

    await service.generateThumbnail({ libraryId: created.libraryId, assetId: assets[0]!.assetId });

    assets = service.listAssets({ libraryId: created.libraryId, recursive: true });
    expect(assets[0]!.thumbnailStatus).toBe('ready');
    expect(assets[0]!.thumbnailArtifactId).toBeTruthy();

    service.closeAll();
  });

  it('detects video mediaType', () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'VideoSummary', selectedParentPath: root });

    const mp4 = path.join(root, 'vid.mp4');
    writeFileSync(mp4, Buffer.alloc(1024, 0));
    importNoConflict(service, created.libraryId, mp4);

    const assets = service.listAssets({ libraryId: created.libraryId, recursive: true });
    expect(assets[0]!.mediaType).toBe('video');
    expect(assets[0]!.thumbnailStatus).toBeNull();

    service.closeAll();
  });
});

describe('getArtifactAbsolutePath', () => {
  it('resolves artifact path', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'ResolvePath', selectedParentPath: root });

    const png = path.join(root, 'path.png');
    createTestImage(png);
    importNoConflict(service, created.libraryId, png);

    const assets = service.listAssets({ libraryId: created.libraryId, recursive: true });
    const result = (await service.generateThumbnail({ libraryId: created.libraryId, assetId: assets[0]!.assetId }))!;

    const absPath = service.getArtifactAbsolutePath(created.libraryId, result.artifactId);
    expect(absPath).toContain('.serpent');
    expect(absPath).toContain('artifacts');
    expect(() => service.getArtifactAbsolutePath(
      created.libraryId,
      result.artifactId,
      'proxy',
    )).toThrow(LibraryServiceError);
    expect(existsSync(absPath)).toBe(true);

    service.closeAll();
  });


  it('reuses validated paths and drops them after artifact invalidation', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'CachedArtifactPath', selectedParentPath: root });
    const png = path.join(root, 'cached.png');
    createTestImage(png);
    importNoConflict(service, created.libraryId, png);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;
    const first = (await service.generateThumbnail({ libraryId: created.libraryId, assetId: asset.assetId }))!;
    const firstPath = service.getArtifactAbsolutePath(created.libraryId, first.artifactId, 'preview');
    expect(service.getArtifactAbsolutePath(created.libraryId, first.artifactId, 'preview')).toBe(firstPath);

    const second = (await service.generateThumbnail({ libraryId: created.libraryId, assetId: asset.assetId }))!;
    expect(second.artifactId).not.toBe(first.artifactId);
    // The cache follows the library change sequence subscription. Give its
    // cross-process polling boundary one tick before checking the old token.
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(() => service.getArtifactAbsolutePath(
      created.libraryId,
      first.artifactId,
      'preview',
    )).toThrow(LibraryServiceError);
    expect(existsSync(service.getArtifactAbsolutePath(created.libraryId, second.artifactId, 'preview'))).toBe(true);
    service.closeAll();
  });

  it('rejects an artifact file replaced by a symlink', async () => {
    if (process.platform === 'win32') return;
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'SymlinkArtifact', selectedParentPath: root });
    const sourcePath = path.join(root, 'source.png');
    createTestImage(sourcePath);
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;
    const result = (await service.generateThumbnail({ libraryId: created.libraryId, assetId: asset.assetId }))!;
    const artifactPath = service.getArtifactAbsolutePath(created.libraryId, result.artifactId, 'preview');
    const outsidePath = path.join(root, 'outside-secret.txt');
    writeFileSync(outsidePath, 'must-not-be-served');
    unlinkSync(artifactPath);
    symlinkSync(outsidePath, artifactPath);

    expect(() => service.getArtifactAbsolutePath(
      created.libraryId,
      result.artifactId,
      'preview',
    )).toThrow(LibraryServiceError);

    service.closeAll();
  });

  it('rejects non-existent artifact', () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'NoArt', selectedParentPath: root });

    const png = path.join(root, 'noart.png');
    createTestImage(png);
    importNoConflict(service, created.libraryId, png);

    expect(() =>
      service.getArtifactAbsolutePath(created.libraryId, 'nonexistent-artifact'),
    ).toThrow(LibraryServiceError);

    service.closeAll();
  });
});

describe('resolveAssetPath', () => {
  it('resolves managed asset path', () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'Resolved', selectedParentPath: root });

    const png = path.join(root, 'resolve.png');
    createTestImage(png);
    importNoConflict(service, created.libraryId, png);

    const assets = service.listAssets({ libraryId: created.libraryId, recursive: true });
    const assetAbsPath = service.resolveAssetPath(created.libraryId, assets[0]!.assetId);
    expect(existsSync(assetAbsPath)).toBe(true);

    service.closeAll();
  });

  it('maps native dropped managed and linked paths back to live asset ids', () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'DropResolve', selectedParentPath: root });

    const managedSource = path.join(root, 'managed.png');
    createTestImage(managedSource);
    importNoConflict(service, created.libraryId, managedSource);
    // The imported source is copied into Assets; use the Worker-owned path as
    // the exact path that Electron would later hand back on a native drop.
    const managedAsset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;
    const managedPath = service.resolveAssetPath(created.libraryId, managedAsset.assetId);

    const linkedRoot = path.join(root, 'linked-source');
    mkdirSync(linkedRoot);
    const linkedPath = path.join(linkedRoot, 'linked.png');
    createTestImage(linkedPath);
    service.importFolderAsLinked({
      libraryId: created.libraryId,
      sourceRootPath: linkedRoot,
    });
    const linkedAsset = service
      .listAssets({ libraryId: created.libraryId, recursive: true })
      .find((asset) => asset.locationKind === 'linked');
    expect(linkedAsset).toBeDefined();

    const linkedDropPath = service.resolveAssetPath(
      created.libraryId,
      linkedAsset!.assetId,
    );

    expect(
      service.resolveAssetIdsByAbsolutePaths(created.libraryId, [
        managedPath,
        managedPath,
        linkedDropPath,
        path.join(root, 'not-managed.png'),
      ]),
    ).toEqual([managedAsset.assetId, linkedAsset!.assetId]);

    service.closeAll();
  });
});

describe('generateThumbnail (animated GIF still page)', () => {
  it('avoids pure-black intro frames for multi-page GIFs', async () => {
    const { execFileSync } = await import('node:child_process');
    const ffmpeg = process.env['SERPENT_FFMPEG_PATH'] ?? 'ffmpeg';
    try {
      execFileSync(ffmpeg, ['-version'], { stdio: 'ignore' });
    } catch {
      return;
    }

    const root = temporaryRoot();
    const frameDir = path.join(root, 'frames');
    mkdirSync(frameDir, { recursive: true });
    const sharp = (loadSharp() as unknown) as (
      input: unknown,
      options?: { page?: number },
    ) => {
      png(): { toFile(path: string): Promise<unknown> };
      raw(): {
        toBuffer(options: { resolveWithObject: true }): Promise<{
          data: Uint8Array;
          info: { channels: number };
        }>;
      };
    };

    for (let i = 0; i < 6; i += 1) {
      const background = i < 3
        ? { r: 0, g: 0, b: 0 }
        : { r: 240, g: 80, b: 40 };
      await sharp({
        create: { width: 32, height: 32, channels: 3, background },
      }).png().toFile(path.join(frameDir, `f${i}.png`));
    }

    const gifPath = path.join(root, 'intro-black.gif');
    execFileSync(
      ffmpeg,
      [
        '-y',
        '-framerate', '2',
        '-i', path.join(frameDir, 'f%d.png'),
        '-frames:v', '6',
        gifPath,
      ],
      { stdio: 'pipe' },
    );

    const service = new LibraryService();
    const created = service.createLibrary({
      displayName: 'GIF Still',
      selectedParentPath: root,
    });
    importNoConflict(service, created.libraryId, gifPath);
    const asset = service.listAssets({
      libraryId: created.libraryId,
      recursive: true,
    })[0]!;

    const result = (await service.generateThumbnail({
      libraryId: created.libraryId,
      assetId: asset.assetId,
    }))!;
    // Serpent-thumb-perf: GIF stills encode as webp when the palette reports
    // alpha, jpeg otherwise — assert through the stored file path instead of
    // hardcoding an extension.
    const dbPathForCheck = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    const storedPath = (dbPathForCheck.prepare(
      'SELECT file_path FROM revision_artifacts WHERE artifact_id = ?',
    ).get(result.artifactId) as { file_path: string }).file_path;
    dbPathForCheck.close();
    const artifactPath = path.join(
      created.libraryPath,
      '.serpent',
      'artifacts',
      ...storedPath.split('/'),
    );
    expect(existsSync(artifactPath)).toBe(true);

    const { data, info } = await sharp(artifactPath)
      .raw()
      .toBuffer({ resolveWithObject: true });
    let sum = 0;
    const pixels = Math.floor(data.length / info.channels);
    for (let i = 0; i < pixels; i += 1) {
      const offset = i * info.channels;
      sum += ((data[offset] ?? 0) + (data[offset + 1] ?? 0) + (data[offset + 2] ?? 0)) / 3;
    }
    expect(sum / pixels).toBeGreaterThan(40);

    const db = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    const row = db.prepare(
      'SELECT generator_version FROM revision_artifacts WHERE artifact_id = ?',
    ).get(result.artifactId) as { generator_version: string };
    expect(row.generator_version).toContain('gifstill');
    db.close();
    service.closeAll();
  });
});

describe('animated GIF native playback (Serpent-43d32f)', () => {
  async function buildGif(root: string, frames: number): Promise<string> {
    const { execFileSync } = await import('node:child_process');
    const ffmpeg = process.env['SERPENT_FFMPEG_PATH'] ?? 'ffmpeg';
    try {
      execFileSync(ffmpeg, ['-version'], { stdio: 'ignore' });
    } catch {
      return '';
    }
    const frameDir = path.join(root, 'frames');
    mkdirSync(frameDir, { recursive: true });
    const sharp = loadSharp();
    for (let i = 0; i < frames; i += 1) {
      await sharp({
        create: {
          width: 24,
          height: 24,
          channels: 3,
          background: { r: 200, g: 60 + i * 20, b: 40 },
        },
      }).png().toFile(path.join(frameDir, `f${i}.png`));
    }
    const gifPath = path.join(root, `gif-${frames}-frames.gif`);
    execFileSync(
      ffmpeg,
      ['-y', '-framerate', '2', '-i', path.join(frameDir, 'f%d.png'), '-frames:v', String(frames), gifPath],
      { stdio: 'pipe' },
    );
    return gifPath;
  }

  function openJobs(
    created: { libraryPath: string },
  ): (sql: string, ...params: unknown[]) => unknown[] {
    const db = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    return (sql: string, ...params: unknown[]): unknown[] => {
      const rows = db.prepare(sql).all(...params);
      db.close();
      return rows;
    };
  }

  it('keeps animated GIFs on the native image path — no proxy job, source playback', async () => {
    const root = temporaryRoot();
    const gifPath = await buildGif(root, 4);
    if (gifPath === '') return; // ffmpeg unavailable in this environment
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'GIF Native', selectedParentPath: root });
    importNoConflict(service, created.libraryId, gifPath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;

    service.enqueueThumbnailJobs(created.libraryId, { assetIds: [asset.assetId] });
    await service.processThumbnailQueue(created.libraryId, { maxJobs: 4 });

    const rows = openJobs(created)(
      `SELECT kind FROM jobs WHERE asset_id = ? AND kind = 'generate_webm_proxy'`,
      asset.assetId,
    ) as Array<{ kind: string }>;
    expect(rows).toHaveLength(0);

    // Chromium renders animated GIFs inside <img>, so hover/viewer play the
    // original source instead of a WebM transcode (Serpent-43d32f).
    const preview = await service.resolvePreviewArtifact(created.libraryId, asset.assetId);
    expect(preview.mediaType).toBe('image');
    expect(preview.kind).not.toBe('webm_proxy');
    expect(preview.playbackMode).toBe('source');
    expect(preview.status).toBe('ready');
    service.closeAll();
  });

  it('retires queued webm proxy jobs for GIFs left by older builds on reopen', async () => {
    const root = temporaryRoot();
    const gifPath = await buildGif(root, 4);
    if (gifPath === '') return;
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'GIF Retire', selectedParentPath: root });
    importNoConflict(service, created.libraryId, gifPath);
    const db = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    const gifAsset = db.prepare(
      "SELECT asset_id, current_revision_id FROM assets WHERE lower(relative_file_path) LIKE '%.gif'",
    ).get() as { asset_id: string; current_revision_id: string };
    db.prepare(
      `INSERT INTO jobs
         (job_id, library_id, asset_id, revision_id, kind, status, priority, progress,
          attempt_count, created_at, updated_at)
       VALUES ('legacy-gif-proxy', ?, ?, ?, 'generate_webm_proxy', 'queued', 100, 0.0, 0,
               strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`,
    ).run(created.libraryId, gifAsset.asset_id, gifAsset.current_revision_id);
    db.close();
    service.closeAll();

    const reopened = new LibraryService();
    const reopenedLibrary = reopened.openLibrary(created.libraryPath);
    // Serpent-4bdd26: the retirement moved into the background reconciliation
    // (its GIF scan costs ~180ms on SMB); drive it explicitly.
    await reopened.runOpenBackgroundReconciliation(reopenedLibrary.libraryId);
    const verifyDb = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    const legacyJob = verifyDb.prepare(
      "SELECT status, error_code FROM jobs WHERE job_id = 'legacy-gif-proxy'",
    ).get() as { status: string; error_code: string | null };
    verifyDb.close();
    expect(legacyJob).toMatchObject({ status: 'cancelled', error_code: 'GIF_PROXY_RETIRED' });
    reopened.closeAll();
  });

  it('keeps static single-page GIFs on the plain image path (no proxy job)', async () => {
    const root = temporaryRoot();
    const gifPath = await buildGif(root, 1);
    if (gifPath === '') return;
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'GIF Static', selectedParentPath: root });
    importNoConflict(service, created.libraryId, gifPath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;

    service.enqueueThumbnailJobs(created.libraryId, { assetIds: [asset.assetId] });
    await service.processThumbnailQueue(created.libraryId, { maxJobs: 4 });

    const rows = openJobs(created)(
      `SELECT kind FROM jobs WHERE asset_id = ? AND kind = 'generate_webm_proxy'`,
      asset.assetId,
    ) as Array<{ kind: string }>;
    expect(rows).toHaveLength(0);
    const preview = await service.resolvePreviewArtifact(created.libraryId, asset.assetId);
    expect(preview.kind).not.toBe('webm_proxy');
    service.closeAll();
  });
});

describe('visible-wave priority boost (Serpent-azf6)', () => {
  it('raises queued preview jobs of the scheduled assets to the scene priority', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'Boost', selectedParentPath: root });
    const source = path.join(root, 'boost.png');
    createTestImage(source);
    importNoConflict(service, created.libraryId, source);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;

    // Queue the thumbnail at the mutation-wave priority first.
    service.enqueueThumbnailJobs(created.libraryId, { assetIds: [asset.assetId], priority: 300 });
    const db = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    const before = db.prepare(
      'SELECT priority FROM jobs WHERE asset_id = ? AND kind = ? AND status = ?',
    ).get(asset.assetId, 'generate_thumbnail', 'queued') as { priority: number } | undefined;
    expect(before?.priority).toBe(300);

    // The visible browse wave schedules the same asset at 350.
    service.enqueueThumbnailJobs(created.libraryId, { assetIds: [asset.assetId], priority: 350 });
    const after = db.prepare(
      'SELECT priority FROM jobs WHERE asset_id = ? AND kind = ? AND status = ?',
    ).get(asset.assetId, 'generate_thumbnail', 'queued') as { priority: number } | undefined;
    db.close();
    expect(after?.priority).toBe(350);
    service.closeAll();
  });

  it('never lowers the priority of an already-higher queued job', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'BoostKeep', selectedParentPath: root });
    const source = path.join(root, 'boost-keep.png');
    createTestImage(source);
    importNoConflict(service, created.libraryId, source);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;

    service.enqueueThumbnailJobs(created.libraryId, { assetIds: [asset.assetId], priority: 350 });
    service.enqueueThumbnailJobs(created.libraryId, { assetIds: [asset.assetId], priority: 300 });
    const db = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    const priority = db.prepare(
      'SELECT priority FROM jobs WHERE asset_id = ? AND kind = ? AND status = ?',
    ).get(asset.assetId, 'generate_thumbnail', 'queued') as { priority: number };
    db.close();
    expect(priority.priority).toBe(350);
    service.closeAll();
  });
});

describe('cover-wave priority (Serpent-d0nv)', () => {
  it('enqueues cover candidates at the cover tier (400) so they beat the visible wave (350)', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'CoverWave', selectedParentPath: root });
    const source = path.join(root, 'cover.png');
    createTestImage(source);
    importNoConflict(service, created.libraryId, source);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;

    // folder.browse-entries schedules the cover scene: limit 100, priority 400.
    service.enqueueThumbnailJobs(created.libraryId, {
      assetIds: [asset.assetId],
      limit: 100,
      priority: 400,
    });
    const db = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    const queued = db.prepare(
      'SELECT priority FROM jobs WHERE asset_id = ? AND kind = ? AND status = ?',
    ).get(asset.assetId, 'generate_thumbnail', 'queued') as { priority: number } | undefined;
    expect(queued?.priority).toBe(400);

    // The visible browse wave (350) for the same asset must not lower the
    // queued cover job (MAX boost semantics; covers outrank the current view).
    service.enqueueThumbnailJobs(created.libraryId, {
      assetIds: [asset.assetId],
      priority: 350,
    });
    const after = db.prepare(
      'SELECT priority FROM jobs WHERE asset_id = ? AND kind = ? AND status = ?',
    ).get(asset.assetId, 'generate_thumbnail', 'queued') as { priority: number } | undefined;
    db.close();
    expect(after?.priority).toBe(400);
    service.closeAll();
  });
});

describe('visible page window covers the whole browse page (Serpent-x9xu)', () => {
  it('boosts the entire returned page (300) above the mutation wave and leaves unbrowsed assets at 300', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'VisiblePage', selectedParentPath: root });

    // More assets than the page size so a tail of the library is never part
    // of the current page. Each file gets distinct trailing bytes so content
    // dedup does not collapse the batch into copies.
    const totalCount = THUMBNAIL_VISIBLE_PAGE_SIZE + 20;
    const sourceDir = path.join(root, 'sources');
    mkdirSync(sourceDir, { recursive: true });
    for (let index = 0; index < totalCount; index += 1) {
      const name = `img-${String.fromCharCode(97 + Math.floor(index / 26))}${String.fromCharCode(97 + (index % 26))}.png`;
      const uniqueTrailer = Buffer.from([
        (index >> 24) & 0xff, (index >> 16) & 0xff, (index >> 8) & 0xff, index & 0xff,
      ]);
      writeFileSync(path.join(sourceDir, name), Buffer.concat([THUMBNAIL_REQUIRED_PNG, uniqueTrailer]));
    }
    const prepared = service.prepareOrExecuteImport({
      libraryId: created.libraryId,
      sourceKind: 'folder',
      sourcePaths: [sourceDir],
    });
    if ('importId' in prepared) {
      service.resolveImport({
        importId: prepared.importId,
        suspectedDuplicate: 'create-copy',
        nameConflict: 'keep-both',
      });
    }
    const assetIds = service.listAssets({ libraryId: created.libraryId, recursive: true })
      .map((asset) => asset.assetId);
    expect(assetIds).toHaveLength(totalCount);

    // The import flood has already queued every asset at the mutation tier (300).
    expect(service.enqueueThumbnailJobs(created.libraryId, {
      assetIds,
      priority: 300,
      limit: totalCount,
    })).toBe(totalCount);

    // scheduleThumbnailScene('visible', pageAssetIds) semantics: the current
    // browse page (THUMBNAIL_VISIBLE_PAGE_SIZE assets) is scheduled at 350.
    const pageAssetIds = assetIds.slice(0, THUMBNAIL_VISIBLE_PAGE_SIZE);
    const offPageAssetIds = assetIds.slice(THUMBNAIL_VISIBLE_PAGE_SIZE);
    service.enqueueThumbnailJobs(created.libraryId, {
      assetIds: pageAssetIds,
      limit: THUMBNAIL_VISIBLE_PAGE_SIZE,
      priority: 350,
      repairFailed: true,
      retryFailed: true,
    });

    const db = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    const jobs = db.prepare(
      "SELECT asset_id, priority FROM jobs WHERE kind = 'generate_thumbnail' AND status = 'queued' ORDER BY priority DESC, created_at",
    ).all() as Array<{ asset_id: string; priority: number }>;
    db.close();
    expect(jobs).toHaveLength(totalCount);

    // The whole page sits in the 350 tier — the old cap of 100 would have
    // left 200 page assets behind — and it strictly precedes the 300 tier.
    expect(jobs.map((job) => job.priority)).toEqual([
      ...Array.from({ length: THUMBNAIL_VISIBLE_PAGE_SIZE }, () => 350),
      ...Array.from({ length: offPageAssetIds.length }, () => 300),
    ]);
    const boostedIds = new Set(
      jobs.slice(0, THUMBNAIL_VISIBLE_PAGE_SIZE).map((job) => job.asset_id),
    );
    for (const assetId of pageAssetIds) {
      expect(boostedIds.has(assetId)).toBe(true);
    }
    // Unbrowsed assets never take a visible slot: they stay at the mutation
    // tier and none of them appears in the 350 group.
    const remainingIds = new Set(jobs.slice(THUMBNAIL_VISIBLE_PAGE_SIZE).map((job) => job.asset_id));
    for (const assetId of offPageAssetIds) {
      expect(remainingIds.has(assetId)).toBe(true);
    }
    service.closeAll();
  });
});

describe('visible-window header probe (Serpent-visible-window)', () => {
  it('returns header-probed dimensions for visible images, persists them as extracted_metadata, and skips non-images', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'VisibleWindowProbe', selectedParentPath: root });

    const sharp = (loadSharp() as unknown) as (input: {
      create: { width: number; height: number; channels: number; background: Record<string, number> };
    }) => { jpeg(): { toFile(path: string): Promise<unknown> } };
    const jpegPath = path.join(root, 'viewport.jpg');
    await sharp({
      create: {
        width: 32,
        height: 24,
        channels: 3,
        background: { r: 10, g: 90, b: 200 },
      },
    }).jpeg().toFile(jpegPath);
    const textPath = path.join(root, 'notes.txt');
    writeFileSync(textPath, 'not an image', 'utf-8');
    importNoConflict(service, created.libraryId, jpegPath);
    importNoConflict(service, created.libraryId, textPath);

    const byRelativePath = new Map(
      service.listAssets({ libraryId: created.libraryId, recursive: true })
        .map((asset) => [asset.relativeFilePath, asset] as const),
    );
    const jpegAsset = byRelativePath.get('viewport.jpg')!;
    const textAsset = byRelativePath.get('notes.txt')!;
    expect(jpegAsset).toBeTruthy();
    expect(textAsset).toBeTruthy();

    // The import already header-probes its first 64 discovered assets, so the
    // visible-window probe must skip rows that carry extracted_metadata. Clear
    // the JPEG's metadata first to simulate an asset whose dimensions were
    // never probed (e.g. beyond the import cap, or imported before the probe
    // existed).
    const db = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    const revision = db.prepare(
      'SELECT current_revision_id FROM assets WHERE asset_id = ?',
    ).get(jpegAsset.assetId) as { current_revision_id: string };
    db.prepare(
      "DELETE FROM revision_artifacts WHERE revision_id = ? AND kind = 'extracted_metadata'",
    ).run(revision.current_revision_id);

    const asyncDimensions = await service.persistVisibleWindowImageDimensionsAsync(
      created.libraryId,
      [
        jpegAsset.assetId,
        textAsset.assetId,
        'missing-asset',
      ],
    );
    expect(asyncDimensions).toEqual([{
      assetId: jpegAsset.assetId,
      width: 32,
      height: 24,
      revisionId: revision.current_revision_id,
      previewKind: 'source',
      previewRevisionId: revision.current_revision_id,
    }]);

    // The synchronous helper remains covered for direct maintenance callers,
    // but the Worker visible-window path uses the async variant above.
    db.prepare(
      "DELETE FROM revision_artifacts WHERE revision_id = ? AND kind = 'extracted_metadata'",
    ).run(revision.current_revision_id);
    const dimensions = service.persistVisibleWindowImageDimensions(created.libraryId, [
      jpegAsset.assetId,
      textAsset.assetId,
      'missing-asset',
    ]);
    expect(dimensions).toEqual([{
      assetId: jpegAsset.assetId,
      width: 32,
      height: 24,
      revisionId: revision.current_revision_id,
      previewKind: 'source',
      previewRevisionId: revision.current_revision_id,
    }]);

    // The probe must leave a ready extracted_metadata artifact so summaries
    // and masonry placeholders read the dimensions without waiting for the
    // thumbnail job.
    const rows = db.prepare(
      "SELECT width, height, status FROM revision_artifacts WHERE revision_id = ? AND kind = 'extracted_metadata' AND invalidated_at IS NULL",
    ).all(revision.current_revision_id) as Array<{ width: number | null; height: number | null; status: string }>;
    expect(rows.length).toBe(1);
    expect(rows[0]).toEqual({ width: 32, height: 24, status: 'ready' });

    // Re-reporting the same visible window must skip the already-probed asset
    // (no re-probe, no event spam) and keep exactly one metadata artifact.
    const again = service.persistVisibleWindowImageDimensions(created.libraryId, [
      jpegAsset.assetId,
    ]);
    expect(again).toEqual([]);
    const count = db.prepare(
      "SELECT COUNT(*) AS n FROM revision_artifacts WHERE revision_id = ? AND kind = 'extracted_metadata' AND invalidated_at IS NULL",
    ).get(revision.current_revision_id) as { n: number };
    expect(count.n).toBe(1);
    db.close();

    service.closeAll();
  });

  it('generates a first-page thumbnail for a PDF asset (Serpent-8ca259)', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'PDF', selectedParentPath: root });

    // Minimal single-page PDF with the text "Hello PDF" (hand-assembled).
    const pdfBytes = Buffer.from(
      '%PDF-1.4\n'
      + '1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n'
      + '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n'
      + '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n'
      + '4 0 obj<</Length 46>>stream\n'
      + 'BT /F1 24 Tf 30 100 Td (Hello PDF) Tj ET\n'
      + 'endstream endobj\n'
      + '5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\n'
      + 'xref\n0 6\n0000000000 65535 f \n'
      + '0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \n0000000290 00000 n \n0000000385 00000 n \n'
      + 'trailer<</Size 6/Root 1 0 R>>\n'
      + 'startxref\n470\n%%EOF\n',
      'latin1',
    );

    const sourcePath = path.join(root, 'sample.pdf');
    writeFileSync(sourcePath, pdfBytes);
    importNoConflict(service, created.libraryId, sourcePath);

    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;
    expect(asset).toMatchObject({ mediaType: 'document' });

    const result = (await service.generateThumbnail({ libraryId: created.libraryId, assetId: asset.assetId }))!;
    expect(result.artifactId).toBeTruthy();

    const artifactPath = path.join(created.libraryPath, '.serpent', 'artifacts', `${result.artifactId}.jpg`);
    expect(existsSync(artifactPath)).toBe(true);

    const db = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    const row = db.prepare('SELECT kind, status, mime_type, generator_version FROM revision_artifacts WHERE artifact_id = ?').get(result.artifactId) as { kind: string; status: string; mime_type: string; generator_version: string };
    expect(row.kind).toBe('thumbnail');
    expect(row.status).toBe('ready');
    expect(row.mime_type).toBe('image/jpeg');
    expect(row.generator_version).toContain('pdfjs@');
    db.close();

    service.closeAll();
  });

  it('stores an offscreen-captured HTML thumbnail as a JPEG artifact (Serpent-8ca259)', async () => {
    const root = temporaryRoot();
    const service = new LibraryService({
      documentThumbnailRenderer: async ({ url, signal }) => {
        expect(url).toContain('serpent://source/');
        expect(signal?.aborted ?? false).toBe(false);
        // 1x1 white PNG returned by the Main offscreen capture.
        return {
          png: new Uint8Array(VALID_1X1_PNG),
          width: 6,
          height: 6,
        };
      },
    });
    const created = service.createLibrary({ displayName: 'HTML', selectedParentPath: root });
    const sourcePath = path.join(root, 'sample.html');
    writeFileSync(sourcePath, '<!doctype html><html><body>Hello</body></html>');
    importNoConflict(service, created.libraryId, sourcePath);

    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;
    expect(asset).toMatchObject({ mediaType: 'document' });

    const result = (await service.generateThumbnail({ libraryId: created.libraryId, assetId: asset.assetId }))!;
    expect(result.artifactId).toBeTruthy();

    const artifactPath = path.join(created.libraryPath, '.serpent', 'artifacts', `${result.artifactId}.jpg`);
    expect(existsSync(artifactPath)).toBe(true);

    const db = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    const row = db.prepare('SELECT kind, status, mime_type, generator_version FROM revision_artifacts WHERE artifact_id = ?').get(result.artifactId) as { kind: string; status: string; mime_type: string; generator_version: string };
    expect(row.kind).toBe('thumbnail');
    expect(row.status).toBe('ready');
    expect(row.mime_type).toBe('image/jpeg');
    expect(row.generator_version).toContain('offscreen-web-1');
    db.close();

    service.closeAll();
  });

  it('enqueues generate_thumbnail jobs for PDF and HTML document assets (Serpent-8ca259)', () => {
    // Regression: the enqueue gate used to whitelist only image/video/audio/
    // model extensions, so document assets never received a generate_thumbnail
    // job — cards stayed on the generic icon with no artifact row at all.
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'DocEnqueue', selectedParentPath: root });
    const pdfPath = path.join(root, 'page.pdf');
    writeFileSync(pdfPath, '%PDF-1.4\n%%EOF\n');
    importNoConflict(service, created.libraryId, pdfPath);
    const htmlPath = path.join(root, 'page.html');
    writeFileSync(htmlPath, '<!doctype html><html><body>Hi</body></html>');
    importNoConflict(service, created.libraryId, htmlPath);

    const assets = service.listAssets({ libraryId: created.libraryId, recursive: true });
    const pdfAsset = assets.find((asset) => asset.displayName.endsWith('.pdf'))!;
    const htmlAsset = assets.find((asset) => asset.displayName.endsWith('.html'))!;
    expect(pdfAsset.mediaType).toBe('document');
    expect(htmlAsset.mediaType).toBe('document');

    service.enqueueThumbnailJobs(created.libraryId);

    const db = new TestDatabase(path.join(created.libraryPath, '.serpent', 'library.db'));
    const queuedFor = (assetId: string): number => {
      const row = db
        .prepare(
          `SELECT COUNT(*) AS count FROM jobs
            WHERE asset_id = ? AND kind = 'generate_thumbnail' AND status = 'queued'`,
        )
        .get(assetId) as { count: number };
      return row.count;
    };
    expect(queuedFor(pdfAsset.assetId)).toBeGreaterThanOrEqual(1);
    expect(queuedFor(htmlAsset.assetId)).toBeGreaterThanOrEqual(1);
    db.close();

    service.closeAll();
  });

  it('serves PDF and HTML sources with their real MIME for the viewer (Serpent-8ca259)', () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'DocMime', selectedParentPath: root });
    const pdfPath = path.join(root, 'page.pdf');
    writeFileSync(pdfPath, '%PDF-1.4\n%%EOF\n');
    importNoConflict(service, created.libraryId, pdfPath);
    const htmlPath = path.join(root, 'page.html');
    writeFileSync(htmlPath, '<!doctype html><html><body>Hi</body></html>');
    importNoConflict(service, created.libraryId, htmlPath);

    const pdfAsset = service.listAssets({ libraryId: created.libraryId, recursive: true })!
      .find((asset) => asset.displayName.endsWith('.pdf'))!;
    const htmlAsset = service.listAssets({ libraryId: created.libraryId, recursive: true })!
      .find((asset) => asset.displayName.endsWith('.html'))!;

    expect(service.getCurrentMediaSource(
      created.libraryId,
      pdfAsset.assetId,
      pdfAsset.currentRevisionId,
    )).toMatchObject({ mimeType: 'application/pdf' });
    expect(service.getCurrentMediaSource(
      created.libraryId,
      htmlAsset.assetId,
      htmlAsset.currentRevisionId,
    )).toMatchObject({ mimeType: 'text/html; charset=utf-8' });

    service.closeAll();
  });
});

describe('motion photo (live photo) extraction', () => {
  async function createMotionPhotoJpeg(destPath: string): Promise<void> {
    // A real sharp-rendered JPEG plus a synthesized ISO-BMFF trailer after
    // the FF D9 EOI — the exact layout of Android/OEM motion photos.
    const jpeg = await createJpegBytes(640, 480);
    const ftyp = Buffer.concat([
      Buffer.from([0x00, 0x00, 0x00, 0x1c]),
      Buffer.from('ftypisom', 'ascii'),
      Buffer.from([0x00, 0x00, 0x02, 0x00]),
      Buffer.from('isomiso2avc1mp41', 'ascii'),
      Buffer.alloc(4),
    ]);
    const mdatSize = 8 + 1024;
    const mdat = Buffer.concat([
      (() => {
        const head = Buffer.alloc(8);
        head.writeUInt32BE(mdatSize, 0);
        head.write('mdat', 4, 'ascii');
        return head;
      })(),
      Buffer.alloc(1024),
    ]);
    mkdirSync(path.dirname(destPath), { recursive: true });
    writeFileSync(destPath, Buffer.concat([jpeg, ftyp, mdat]));
  }

  it('extracts the appended video into a ready video_poster artifact and tags the thumbnail', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'LivePhoto', selectedParentPath: root });
    const sourcePath = path.join(root, 'live.jpg');
    await createMotionPhotoJpeg(sourcePath);
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;
    expect(asset.mediaType).toBe('image');

    const thumb = await service.generateThumbnail({ libraryId: created.libraryId, assetId: asset.assetId });
    expect(thumb?.artifactId).toBeTruthy();
    const thumbRow = service.getCurrentArtifact(created.libraryId, asset.assetId, 'thumbnail');
    expect(thumbRow?.status).toBe('ready');
    expect(thumbRow?.generatorVersion).toContain('motion=live');

    const liveRow = service.getCurrentArtifact(created.libraryId, asset.assetId, 'video_poster');
    expect(liveRow?.status).toBe('ready');
    expect(liveRow?.mimeType).toBe('video/mp4');
    expect(liveRow?.generatorVersion).toContain('motion-live@1');
    const absolute = service.getArtifactAbsolutePath(created.libraryId, liveRow!.artifactId, 'preview');
    const served = readFileSync(absolute);
    expect(served.length).toBeGreaterThan(1000);
    expect(served.subarray(4, 8).toString('ascii')).toBe('ftyp');

    // Card summaries carry the flag without extra file reads.
    const summary = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;
    expect(summary.isLivePhoto).toBe(true);

    // The viewer preview keeps the source image route but exposes the clip.
    const preview = service.getPreviewArtifact(created.libraryId, asset.assetId, 'viewer');
    expect(preview.mediaType).toBe('image');
    expect(preview.status).toBe('ready');
    expect(preview.liveArtifactId).toBe(liveRow!.artifactId);

    // Reconciliation sweeps must keep the live clip: an image revision's
    // video_poster belongs to the motion-live@ generator family, not the
    // ffmpeg video-poster family for videos.
    service.enqueueThumbnailJobs(created.libraryId, { assetIds: [asset.assetId] });
    expect(service.getCurrentArtifact(created.libraryId, asset.assetId, 'video_poster')?.status).toBe('ready');
    expect(service.getPreviewArtifact(created.libraryId, asset.assetId, 'viewer').liveArtifactId)
      .toBe(liveRow!.artifactId);

    // Regenerating the same revision replaces both artifacts without tripping
    // the revision_artifacts identity uniqueness constraints.
    await service.generateThumbnail({ libraryId: created.libraryId, assetId: asset.assetId });
    const regeneratedLive = service.getCurrentArtifact(created.libraryId, asset.assetId, 'video_poster');
    expect(regeneratedLive?.status).toBe('ready');
    expect(regeneratedLive?.artifactId).not.toBe(liveRow!.artifactId);
    expect(service.getCurrentArtifact(created.libraryId, asset.assetId, 'thumbnail')?.generatorVersion)
      .toContain('motion=live');

    service.closeAll();
  });

  it('leaves ordinary JPEGs without a video_poster artifact', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'PlainJpeg', selectedParentPath: root });
    const sourcePath = path.join(root, 'plain.jpg');
    writeFileSync(sourcePath, await createJpegBytes(640, 480));
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;

    await service.generateThumbnail({ libraryId: created.libraryId, assetId: asset.assetId });
    const thumbRow = service.getCurrentArtifact(created.libraryId, asset.assetId, 'thumbnail');
    expect(thumbRow?.generatorVersion).not.toContain('motion=live');
    expect(service.getCurrentArtifact(created.libraryId, asset.assetId, 'video_poster')).toBeNull();

    const summary = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;
    expect(summary.isLivePhoto ?? false).toBe(false);
    service.closeAll();
  });

  it('invalidates the extracted video when the asset content changes', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'LiveReplace', selectedParentPath: root });
    const sourcePath = path.join(root, 'live.jpg');
    await createMotionPhotoJpeg(sourcePath);
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;
    await service.generateThumbnail({ libraryId: created.libraryId, assetId: asset.assetId });
    expect(service.getCurrentArtifact(created.libraryId, asset.assetId, 'video_poster')?.status).toBe('ready');

    // Replace content with a plain JPEG: re-importing the changed bytes
    // creates a new revision whose image artifacts exclude video_poster.
    writeFileSync(sourcePath, await createJpegBytes(640, 480));
    importNoConflict(service, created.libraryId, sourcePath);
    const assetAfter = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;
    await service.generateThumbnail({ libraryId: created.libraryId, assetId: assetAfter.assetId });
    expect(service.getCurrentArtifact(created.libraryId, assetAfter.assetId, 'video_poster')).toBeNull();
    service.closeAll();
  });
});
