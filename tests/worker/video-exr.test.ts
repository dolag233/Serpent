import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadSharp } from '../../src/shared/load-sharp';
const sharp = loadSharp();

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  LibraryService,
  constrainFfmpegDecoderArgs,
  defaultSpawnFn,
  escapeFfmpegFilterPath,
  type LibraryServiceDiagnostic,
  type SpawnFunction,
  type SpawnResult,
} from '../../src/worker/library-service';
import { mediaResourceGuard } from '../../src/worker/media-resource-guard';
import { MEDIA_FFMPEG_MEMORY_THRESHOLD_BYTES } from '../../src/worker/media-memory-concurrency';
import { resolveOiiotoolPath } from '../../src/worker/binary-resolver';
import { extractRawEmbeddedJpegThumbnail } from '../../src/worker/raw-embedded-thumbnail';
import {
  rawViewerCdfDistance,
  rawViewerCdfFromProbe,
  rawViewerLuminanceCdf,
  rawViewerProbeArgs,
} from '../../src/worker/raw-viewer-color-match';
import { AUDIO_FORCED_WAVEFORM_GENERATOR_MARK, AUDIO_WAVEFORM_COVER_GENERATOR_TAG } from '../../src/shared/audio-media';
import { importNoConflict as sharedImportNoConflict } from './import-no-conflict';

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
  const root = mkdtempSync(path.join(tmpdir(), 'serpent-video-exr-'));
  temporaryRoots.push(root);
  return root;
}

const VALID_1X1_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==',
  'base64',
);

function buildRawWithEmbeddedJpeg(jpeg: Buffer, orientation?: number): Buffer {
  const firstIfdOffset = 8;
  const secondIfdOffset = orientation === undefined ? 16 : 32;
  const jpegOffset = secondIfdOffset + 2 + 2 * 12 + 4;
  const output = Buffer.alloc(jpegOffset + jpeg.length);
  output.write('II', 0, 'ascii');
  output.writeUInt16LE(42, 2);
  output.writeUInt32LE(firstIfdOffset, 4);
  output.writeUInt16LE(orientation === undefined ? 0 : 1, firstIfdOffset);
  if (orientation !== undefined) {
    output.writeUInt16LE(0x0112, firstIfdOffset + 2);
    output.writeUInt16LE(3, firstIfdOffset + 4);
    output.writeUInt32LE(1, firstIfdOffset + 6);
    output.writeUInt16LE(orientation, firstIfdOffset + 10);
  }
  output.writeUInt32LE(secondIfdOffset, firstIfdOffset + 2 + (orientation === undefined ? 0 : 12));
  output.writeUInt16LE(2, secondIfdOffset);
  output.writeUInt16LE(0x0201, secondIfdOffset + 2);
  output.writeUInt16LE(4, secondIfdOffset + 4);
  output.writeUInt32LE(1, secondIfdOffset + 6);
  output.writeUInt32LE(jpegOffset, secondIfdOffset + 10);
  output.writeUInt16LE(0x0202, secondIfdOffset + 14);
  output.writeUInt16LE(4, secondIfdOffset + 16);
  output.writeUInt32LE(1, secondIfdOffset + 18);
  output.writeUInt32LE(jpeg.length, secondIfdOffset + 22);
  output.writeUInt32LE(0, secondIfdOffset + 26);
  jpeg.copy(output, jpegOffset);
  return output;
}

function buildClassicTiffDimensions(width: number, height: number): Buffer {
  const output = Buffer.alloc(38);
  output.write('II', 0, 'ascii');
  output.writeUInt16LE(42, 2);
  output.writeUInt32LE(8, 4);
  output.writeUInt16LE(2, 8);
  output.writeUInt16LE(256, 10);
  output.writeUInt16LE(4, 12);
  output.writeUInt32LE(1, 14);
  output.writeUInt32LE(width, 18);
  output.writeUInt16LE(257, 22);
  output.writeUInt16LE(4, 24);
  output.writeUInt32LE(1, 26);
  output.writeUInt32LE(height, 30);
  output.writeUInt32LE(0, 34);
  return output;
}

function buildTgaDimensions(width: number, height: number): Buffer {
  const output = Buffer.alloc(18);
  output[2] = 2; // uncompressed true-color image
  output.writeUInt16LE(width, 12);
  output.writeUInt16LE(height, 14);
  output[16] = 24;
  return output;
}

it('escapes Windows paths embedded in FFmpeg filtergraphs', () => {
  expect(escapeFfmpegFilterPath(String.raw`C:\Serpent\fonts\DejaVuSans.ttf`))
    .toBe(String.raw`C\:/Serpent/fonts/DejaVuSans.ttf`);
  expect(escapeFfmpegFilterPath("/tmp/Serpent's font.ttf"))
    .toBe("/tmp/Serpent\\'s font.ttf");
});

it('bounds FFmpeg decoder and both filter thread pools without changing ffprobe', () => {
  expect(constrainFfmpegDecoderArgs('/fake/ffmpeg', ['-i', 'input.mp4', '-f', 'null', '-']))
    .toEqual([
      '-threads:v', '1',
      '-filter_threads', '1',
      '-filter_complex_threads', '1',
      '-i', 'input.mp4', '-f', 'null', '-',
    ]);
  expect(constrainFfmpegDecoderArgs('/fake/ffmpeg', [
    '-threads:v', '2', '-filter_threads', '2', '-filter_complex_threads', '2',
    '-i', 'input.mp4',
  ])).toEqual([
    '-threads:v', '2', '-filter_threads', '2', '-filter_complex_threads', '2',
    '-i', 'input.mp4',
  ]);
  expect(constrainFfmpegDecoderArgs('/fake/ffprobe', ['-i', 'input.mp4']))
    .toEqual(['-i', 'input.mp4']);
});

function createTestImage(destPath: string): void {
  mkdirSync(path.dirname(destPath), { recursive: true });
  writeFileSync(destPath, VALID_1X1_PNG);
}

function importNoConflict(
  service: LibraryService,
  libraryId: string,
  sourcePath: string,
): void {
  sharedImportNoConflict(service, libraryId, sourcePath);
}

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) {
    try {
      rmSync(root, { force: true, recursive: true });
    } catch {
      // Cleanup is best-effort.
    }
  }
  // Clean up process.env side effects
  delete process.env['SERPENT_FFMPEG_PATH'];
  delete process.env['SERPENT_OIIO_PATH'];
  mediaResourceGuard.reset();
});

// ── Mock spawn factories ───────────────────────────────────────────

/** Canned ffprobe JSON for a 30s 1920x1080 MP4. */
const CANNED_FFPROBE_JSON = JSON.stringify({
  streams: [
    {
      codec_type: 'video',
      codec_name: 'h264',
      width: 1920,
      height: 1080,
      r_frame_rate: '30000/1001',
      pix_fmt: 'yuv420p',
      bit_rate: '5000000',
      nb_read_frames: 32,
      side_data_list: [{ rotation: -90 }],
    },
    {
      codec_type: 'audio',
      codec_name: 'aac',
      channels: 2,
      sample_rate: '48000',
      tags: {
        album: 'Fixture Album',
        genre: 'Ambient',
      },
    },
  ],
  format: {
    filename: '/fake/video.mp4',
    format_name: 'mov,mp4,m4a,3gp,3g2,mj2',
    duration: '30.05',
    bit_rate: '5500000',
    tags: {
      title: 'Fixture Scene',
      artist: 'Fixture Artist',
      album_artist: 'Fixture Group',
      track: '7/12',
      custom_fixture: 'fixture-value',
    },
  },
});

/** Create a mock spawnFn that returns canned responses based on command name. */
interface MockSpawnConfig {
  ffprobeStdout?: string;
  ffprobeExitCode?: number;
  ffmpegExitCode?: number;
  oiiotoolExitCode?: number;
  /** Simulate ENOENT for a specific command */
  enoentCommand?: string;
}

function createMockSpawn(config: MockSpawnConfig): SpawnFunction {
  return async (
    command: string,
    args: string[],
  ): Promise<SpawnResult> => {
    if (config.enoentCommand && command === config.enoentCommand) {
      const err = new Error(
        `ENOENT: no such file or directory, open '${command}'`,
      );
      (err as NodeJS.ErrnoException).code = 'ENOENT';
      throw err;
    }

    // Write a small output file for any spawn that produces an output
    // (last argument is always the output file path).
    const outputPath = args[args.length - 1];
    const outputExtensions = ['.jpg', '.webm', '.ogg', '.png', '.webp', '.json'];
    if (outputPath && outputExtensions.some((ext) => outputPath.endsWith(ext))) {
      mkdirSync(path.dirname(outputPath), { recursive: true });
      // Valid 1×1 transparent PNG so sharp.flatten can composite waveform covers.
      // Other formats keep a tiny opaque stub.
      if (outputPath.endsWith('.png')) {
        writeFileSync(
          outputPath,
          Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
            'base64',
          ),
        );
      } else {
        writeFileSync(outputPath, Buffer.from('mock-output-data'));
      }
    }

    if (command === '/fake/ffprobe' || command.includes('ffprobe')) {
      return {
        stdout: Buffer.from(config.ffprobeStdout ?? CANNED_FFPROBE_JSON, 'utf-8'),
        stderr: '',
        exitCode: config.ffprobeExitCode ?? 0,
      };
    }

    if (command === '/fake/ffmpeg' || command.includes('ffmpeg')) {
      return {
        stdout: Buffer.alloc(0),
        stderr: '',
        exitCode: config.ffmpegExitCode ?? 0,
      };
    }

    if (command === '/fake/oiiotool' || command.includes('oiiotool')) {
      return {
        stdout: Buffer.alloc(0),
        stderr: '',
        exitCode: config.oiiotoolExitCode ?? 0,
      };
    }

    // Unknown command: simulate ENOENT
    const err = new Error(`ENOENT: no such file or directory, open '${command}'`);
    (err as NodeJS.ErrnoException).code = 'ENOENT';
    throw err;
  };
}

function assertDb(
  libraryPath: string,
): TestDatabaseConnection {
  return new TestDatabase(path.join(libraryPath, '.serpent', 'library.db'));
}

// ── Tests ──────────────────────────────────────────────────────────

describe('video (ffprobe + ffmpeg)', () => {
  it('shares one full ffprobe between concurrent poster and metadata jobs for the same revision', async () => {
    process.env['SERPENT_FFMPEG_PATH'] = '/fake/ffmpeg';
    const root = temporaryRoot();
    let ffprobeCalls = 0;
    const baseSpawn = createMockSpawn({ ffprobeStdout: CANNED_FFPROBE_JSON });
    const service = new LibraryService({
      spawnFn: async (command, args) => {
        if (command.includes('ffprobe')) {
          ffprobeCalls += 1;
          // A controlled delay keeps concurrent queue workers on the same
          // probe window so the test also exercises single-flight behavior.
          await new Promise((resolve) => setTimeout(resolve, 8));
        }
        return await baseSpawn(command, args);
      },
    });
    const created = service.createLibrary({
      displayName: 'VideoProbeQueueReuse',
      selectedParentPath: root,
    });
    const sourcePath = path.join(root, 'video.mp4');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;

    service.enqueueThumbnailJobs(created.libraryId, { assetIds: [asset.assetId], priority: 300 });
    const queuedJobs = service.listMediaJobs(created.libraryId).jobs.filter(
      (job) => job.assetId === asset.assetId,
    );
    expect(new Set(queuedJobs.map((job) => job.revisionId))).toEqual(
      new Set([asset.currentRevisionId]),
    );
    expect(queuedJobs.map((job) => job.kind)).toEqual(
      expect.arrayContaining(['extract_metadata', 'generate_thumbnail']),
    );

    const derived: Array<{ assetId: string; kind: string; revisionId?: string }> = [];
    await service.processThumbnailQueue(created.libraryId, {
      maxJobs: 2,
      onDerivedReady: (event) => derived.push(event),
    });

    expect(service.getCurrentArtifact(created.libraryId, asset.assetId, 'extracted_metadata'))
      .toMatchObject({ status: 'ready' });
    expect(service.getCurrentArtifact(created.libraryId, asset.assetId, 'video_poster'))
      .toMatchObject({ status: 'ready' });
    expect(derived).toContainEqual(expect.objectContaining({
      assetId: asset.assetId,
      kind: 'extract_metadata',
      revisionId: asset.currentRevisionId,
    }));
    expect(ffprobeCalls).toBe(1);

    service.closeAll();
  });

  it('replaces an abandoned probe without letting its finalizer discard the new probe', async () => {
    process.env['SERPENT_FFMPEG_PATH'] = '/fake/ffmpeg';
    const root = temporaryRoot();
    const baseSpawn = createMockSpawn({ ffprobeStdout: CANNED_FFPROBE_JSON });
    let fullProbeCalls = 0;
    let firstProbeStarted!: () => void;
    let releaseFirstProbe!: () => void;
    let releaseSecondProbe!: () => void;
    const firstStarted = new Promise<void>((resolve) => { firstProbeStarted = resolve; });
    const firstReleased = new Promise<void>((resolve) => { releaseFirstProbe = resolve; });
    const secondReleased = new Promise<void>((resolve) => { releaseSecondProbe = resolve; });
    const service = new LibraryService({
      availablePhysicalMemoryBytesForTests: () => 8 * 1024 ** 3,
      spawnFn: async (command, args, options) => {
        if (command.includes('ffprobe') && args.includes('-show_streams')) {
          fullProbeCalls += 1;
          if (fullProbeCalls === 1) {
            firstProbeStarted();
            await firstReleased;
            if (options?.signal?.aborted) throw new DOMException('cancelled', 'AbortError');
          } else if (fullProbeCalls === 2) {
            await secondReleased;
          }
        }
        return await baseSpawn(command, args);
      },
    });
    const created = service.createLibrary({
      displayName: 'AbandonedVideoProbe',
      selectedParentPath: root,
    });
    const sourcePath = path.join(root, 'video.mp4');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;
    const assetId = asset.assetId;
    const inFlightKey = [created.libraryId, asset.currentRevisionId].join('\u0000');
    const probeMap = (service as unknown as {
      videoMetadataProbeInFlight: Map<string, { promise: Promise<unknown>; waiters: number }>;
    }).videoMetadataProbeInFlight;
    service.enqueueThumbnailJobs(created.libraryId, { assetIds: [assetId], priority: 300 });
    const metadataJobId = service.listMediaJobs(created.libraryId).jobs
      .find((job) => job.assetId === assetId && job.kind === 'extract_metadata')!.jobId;

    const metadataProcessing = service.processThumbnailQueue(created.libraryId, {
      maxJobs: 1,
      jobKinds: ['extract_metadata'],
    });
    let posterProcessing: Promise<number> | undefined;
    let contactSheetProcessing: Promise<boolean> | undefined;
    let abandonedProbe: Promise<unknown> | undefined;
    try {
      await firstStarted;
      abandonedProbe = probeMap.get(inFlightKey)?.promise;
      expect(abandonedProbe).toBeDefined();
      expect(service.cancelMediaJobs(created.libraryId, [metadataJobId]))
        .toEqual({ cancelledCount: 1 });
      await metadataProcessing;
      posterProcessing = service.processThumbnailQueue(created.libraryId, {
        maxJobs: 1,
        jobKinds: ['generate_thumbnail'],
      });
      // The first native process has not settled. The new poster must launch
      // its own full probe rather than wait on the cancelled producer.
      await vi.waitFor(() => expect(fullProbeCalls).toBe(2), { timeout: 2_000 });
      releaseFirstProbe();
      await expect(abandonedProbe).rejects.toMatchObject({ name: 'AbortError' });
      // The abandoned producer's finally has now run while the replacement
      // is still pending. A third consumer must join that replacement.
      contactSheetProcessing = service.ensureVideoContactSheet(created.libraryId, assetId);
      await vi.waitFor(() => expect(probeMap.get(inFlightKey)?.waiters).toBe(2), {
        timeout: 2_000,
      });
      expect(fullProbeCalls).toBe(2);
      releaseSecondProbe();
      await Promise.all([posterProcessing, contactSheetProcessing]);
      expect(service.getCurrentArtifact(created.libraryId, assetId, 'video_poster'))
        .toMatchObject({ status: 'ready' });
      expect(service.getCurrentArtifact(created.libraryId, assetId, 'contact_sheet'))
        .toMatchObject({ status: 'ready' });
    } finally {
      releaseFirstProbe();
      releaseSecondProbe();
      const pending: Promise<unknown>[] = [metadataProcessing];
      if (posterProcessing) pending.push(posterProcessing);
      if (contactSheetProcessing) pending.push(contactSheetProcessing);
      if (abandonedProbe) pending.push(abandonedProbe);
      await Promise.allSettled(pending);
      service.closeAll();
    }
  });

  it('reuses persisted video metadata for a later poster job only on the matching revision', async () => {
    process.env['SERPENT_FFMPEG_PATH'] = '/fake/ffmpeg';
    const root = temporaryRoot();
    let ffprobeCalls = 0;
    const baseSpawn = createMockSpawn({ ffprobeStdout: CANNED_FFPROBE_JSON });
    const service = new LibraryService({
      spawnFn: async (command, args) => {
        if (command.includes('ffprobe')) ffprobeCalls += 1;
        return await baseSpawn(command, args);
      },
    });
    const created = service.createLibrary({
      displayName: 'VideoMetadataRevisionReuse',
      selectedParentPath: root,
    });
    const sourcePath = path.join(root, 'video.mp4');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;

    service.enqueueThumbnailJobs(created.libraryId, { assetIds: [asset.assetId], priority: 300 });
    await service.processThumbnailQueue(created.libraryId, {
      maxJobs: 1,
      jobKinds: ['extract_metadata'],
    });
    expect(service.getCurrentArtifact(created.libraryId, asset.assetId, 'extracted_metadata'))
      .toMatchObject({ status: 'ready' });
    await service.processThumbnailQueue(created.libraryId, {
      maxJobs: 1,
      jobKinds: ['generate_thumbnail'],
    });
    expect(ffprobeCalls).toBe(1);
    expect(service.getCurrentArtifact(created.libraryId, asset.assetId, 'video_poster'))
      .toMatchObject({ status: 'ready' });

    writeFileSync(sourcePath, Buffer.alloc(8192, 1));
    const sourceStat = statSync(sourcePath);
    const replacementRevision = randomUUID();
    const db = assertDb(created.libraryPath);
    db.prepare(
      `INSERT INTO revisions
         (revision_id, asset_id, parent_revision_id, byte_size, modified_at,
          original_filename, origin, accepted_at)
       VALUES (?, ?, ?, ?, ?, 'video.mp4', 'external_change', ?)`,
    ).run(
      replacementRevision,
      asset.assetId,
      asset.currentRevisionId,
      sourceStat.size,
      sourceStat.mtime.toISOString(),
      new Date().toISOString(),
    );
    db.prepare('UPDATE assets SET current_revision_id = ? WHERE asset_id = ?')
      .run(replacementRevision, asset.assetId);
    db.close();

    service.enqueueThumbnailJobs(created.libraryId, { assetIds: [asset.assetId], priority: 300 });
    expect(service.listMediaJobs(created.libraryId).jobs.filter((job) => job.assetId === asset.assetId))
      .toEqual(expect.arrayContaining([
        expect.objectContaining({ revisionId: replacementRevision, kind: 'extract_metadata' }),
      ]));
    await service.processThumbnailQueue(created.libraryId, {
      maxJobs: 1,
      jobKinds: ['generate_thumbnail'],
    });
    expect(ffprobeCalls).toBe(2);
    expect(service.getCurrentArtifact(created.libraryId, asset.assetId, 'extracted_metadata'))
      .toMatchObject({ status: 'ready' });

    const derived: Array<{ assetId: string; kind: string; revisionId?: string; durationMs?: number }> = [];
    await service.processThumbnailQueue(created.libraryId, {
      maxJobs: 1,
      jobKinds: ['extract_metadata'],
      onDerivedReady: (event) => derived.push(event),
    });

    expect(ffprobeCalls).toBe(2);
    expect(service.getCurrentArtifact(created.libraryId, asset.assetId, 'extracted_metadata'))
      .toMatchObject({ status: 'ready' });
    expect(derived).toContainEqual(expect.objectContaining({
      assetId: asset.assetId,
      kind: 'extract_metadata',
      revisionId: replacementRevision,
      width: 1920,
      height: 1080,
      durationMs: 30050,
    }));
    expect(service.listAssets({ libraryId: created.libraryId, recursive: true })[0])
      .toMatchObject({ currentRevisionId: replacementRevision, durationMs: 30050 });

    service.closeAll();
  });

  it('keeps AI contact-sheet preparation independent from poster work (Serpent-140fe2)', async () => {
    process.env['SERPENT_FFMPEG_PATH'] = '/fake/ffmpeg';
    const root = temporaryRoot();
    const service = new LibraryService({
      spawnFn: createMockSpawn({ ffprobeStdout: CANNED_FFPROBE_JSON }),
    });
    const created = service.createLibrary({
      displayName: 'VideoAiInputIndependence',
      selectedParentPath: root,
    });
    const sourcePath = path.join(root, 'video.mp4');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, sourcePath);
    const assetId = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!.assetId;

    service.enqueueThumbnailJobs(created.libraryId, { assetIds: [assetId], priority: 300 });
    expect(service.listMediaJobs(created.libraryId).jobs.map((job) => job.kind)).toEqual(
      expect.arrayContaining(['extract_metadata', 'generate_thumbnail']),
    );

    await service.processThumbnailQueue(created.libraryId, { maxJobs: 1 });

    expect(service.getCurrentArtifact(created.libraryId, assetId, 'extracted_metadata'))
      .toMatchObject({ status: 'ready' });
    expect(service.getCurrentArtifact(created.libraryId, assetId, 'video_poster')).toBeNull();
    // Serpent-140fe2: nothing schedules a contact sheet proactively any more.
    expect(service.listMediaJobs(created.libraryId).jobs).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'generate_contact_sheet' }),
      ]),
    );
    // AI video analysis materializes it lazily at analysis time.
    const ensured = await service.ensureVideoContactSheet(created.libraryId, assetId);
    expect(ensured).toBe(true);
    expect(service.getCurrentArtifact(created.libraryId, assetId, 'contact_sheet'))
      .toMatchObject({ status: 'ready' });

    service.closeAll();
  });

  it('generates extracted_metadata artifact from ffprobe JSON', async () => {
    process.env['SERPENT_FFMPEG_PATH'] = '/fake/ffmpeg';
    const root = temporaryRoot();
    const service = new LibraryService({
      spawnFn: createMockSpawn({ ffprobeStdout: CANNED_FFPROBE_JSON }),
    });
    const created = service.createLibrary({
      displayName: 'VideoProbe',
      selectedParentPath: root,
    });

    // Create a dummy MP4 file
    const sourcePath = path.join(root, 'video.mp4');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, sourcePath);

    const assets = service.listAssets({
      libraryId: created.libraryId,
      recursive: true,
    });
    expect(assets).toHaveLength(1);

    service.enqueueThumbnailJobs(created.libraryId);
    await service.processThumbnailQueue(created.libraryId);

    // Verify extracted_metadata artifact
    const db = assertDb(created.libraryPath);
    const metaRow = db
      .prepare(
        "SELECT kind, status, mime_type, width, height FROM revision_artifacts WHERE kind = 'extracted_metadata'",
      )
      .get() as {
        kind: string;
        status: string;
        mime_type: string;
        width: number;
        height: number;
      } | undefined;
    expect(metaRow).toBeDefined();
    expect(metaRow!.kind).toBe('extracted_metadata');
    expect(metaRow!.status).toBe('ready');
    expect(metaRow!.mime_type).toBe('application/json');
    expect(metaRow!.width).toBe(1920);
    expect(metaRow!.height).toBe(1080);

    // Verify metadata JSON content
    const metaArtifact = db
      .prepare(
        "SELECT file_path FROM revision_artifacts WHERE kind = 'extracted_metadata'",
      )
      .get() as { file_path: string };
    const jsonPath = path.join(
      created.libraryPath,
      '.serpent',
      'artifacts',
      metaArtifact.file_path,
    );
    expect(existsSync(jsonPath)).toBe(true);
    const metadata = JSON.parse(
      require('node:fs').readFileSync(jsonPath, 'utf-8'),
    );
    expect(metadata.durationMs).toBe(30050);
    expect(metadata.width).toBe(1920);
    expect(service.listAssets({ libraryId: created.libraryId, recursive: true })[0])
      .toMatchObject({ width: 1920, height: 1080, durationMs: 30050 });
    expect(metadata.height).toBe(1080);
    expect(metadata.rotation).toBe(-90);
    expect(metadata.videoCodec).toBe('h264');
    expect(metadata.hasAudio).toBe(true);

    const extracted = service.getExtractedMetadata({
      libraryId: created.libraryId,
      assetId: assets[0]!.assetId,
    });
    expect(extracted.status).toBe('ready');
    expect(extracted.metadata).toMatchObject({
      videoCodec: 'h264',
      audioCodec: 'aac',
      framerate: '30000/1001',
      videoBitrate: '5000000',
      hasAudio: true,
      containerBitrate: '5500000',
      title: 'Fixture Scene',
      artist: 'Fixture Artist',
      album: 'Fixture Album',
      trackNumber: '7/12',
      customTags: [{ key: 'custom_fixture', value: 'fixture-value' }],
    });
    expect(service.searchAssets({
      libraryId: created.libraryId,
      query: { clauses: [{ field: 'metadata_text', values: ['fixture-value'], exclude: false }] },
    }).total).toBe(1);

    db.close();
    service.closeAll();
  });

  it('publishes source dimensions when extract_metadata finishes (Serpent-9c9f97)', async () => {
    process.env['SERPENT_FFMPEG_PATH'] = '/fake/ffmpeg';
    const root = temporaryRoot();
    const derived: Array<{
      assetId: string;
      kind: string;
      width?: number;
      height?: number;
      durationMs?: number;
    }> = [];
    const service = new LibraryService({
      spawnFn: createMockSpawn({ ffprobeStdout: CANNED_FFPROBE_JSON }),
    });
    const created = service.createLibrary({
      displayName: 'VideoDimensionEvent',
      selectedParentPath: root,
    });
    const sourcePath = path.join(root, 'video.mp4');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, sourcePath);
    const assetId = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!.assetId;

    service.enqueueThumbnailJobs(created.libraryId);
    await service.processThumbnailQueue(created.libraryId, {
      maxJobs: 1,
      jobKinds: ['extract_metadata'],
      onDerivedReady: (event) => {
        derived.push(event);
      },
    });

    expect(derived).toEqual([
      expect.objectContaining({
        assetId,
        kind: 'extract_metadata',
        width: 1920,
        height: 1080,
        durationMs: 30050,
      }),
    ]);
    service.closeAll();
  });

  it('returns missing extracted metadata safely before probe', () => {
    process.env['SERPENT_FFMPEG_PATH'] = '/fake/ffmpeg';
    const root = temporaryRoot();
    const service = new LibraryService({
      spawnFn: createMockSpawn({ ffprobeStdout: CANNED_FFPROBE_JSON }),
    });
    const created = service.createLibrary({
      displayName: 'VideoMetaMissing',
      selectedParentPath: root,
    });
    const sourcePath = path.join(root, 'video.mp4');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, sourcePath);
    const assets = service.listAssets({
      libraryId: created.libraryId,
      recursive: true,
    });
    expect(assets).toHaveLength(1);

    const extracted = service.getExtractedMetadata({
      libraryId: created.libraryId,
      assetId: assets[0]!.assetId,
    });
    expect(extracted).toMatchObject({
      assetId: assets[0]!.assetId,
      status: 'missing',
      metadata: null,
    });

    service.closeAll();
  });

  it('generates video_poster artifact via ffmpeg', async () => {
    process.env['SERPENT_FFMPEG_PATH'] = '/fake/ffmpeg';
    const root = temporaryRoot();
    const capturedSpawnArgs: Array<{ command: string; args: string[] }> = [];
    const service = new LibraryService({
      spawnFn: async (command, args) => {
        capturedSpawnArgs.push({ command, args });
        // Write output files
        const outPath = args[args.length - 1];
        if (outPath && (outPath.endsWith('.jpg') || outPath.endsWith('.webm') || outPath.endsWith('.json'))) {
          mkdirSync(path.dirname(outPath), { recursive: true });
          writeFileSync(outPath, Buffer.from('mock-output-data'));
        }
        if (command === '/fake/ffprobe' || command.includes('ffprobe')) {
          return { stdout: Buffer.from(CANNED_FFPROBE_JSON, 'utf-8'), stderr: '', exitCode: 0 };
        }
        return { stdout: Buffer.alloc(0), stderr: '', exitCode: 0 };
      },
    });
    const created = service.createLibrary({
      displayName: 'VideoPoster',
      selectedParentPath: root,
    });

    const sourcePath = path.join(root, 'video.avi');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, sourcePath);

    service.enqueueThumbnailJobs(created.libraryId);
    await service.processThumbnailQueue(created.libraryId);

    // Verify video_poster artifact exists
    const db = assertDb(created.libraryPath);
    const posterRow = db
      .prepare(
        "SELECT kind, status, mime_type FROM revision_artifacts WHERE kind = 'video_poster'",
      )
      .get() as { kind: string; status: string; mime_type: string } | undefined;
    expect(posterRow).toBeDefined();
    expect(posterRow!.kind).toBe('video_poster');
    expect(posterRow!.status).toBe('ready');
    expect(posterRow!.mime_type).toBe('image/jpeg');

    // Verify ffmpeg poster args are well-formed
    const posterCall = capturedSpawnArgs.find(
      (c) => c.command === '/fake/ffmpeg'
        && c.args.includes('-vf')
        && String(c.args[c.args.indexOf('-vf') + 1]).includes('scale=640:-2'),
    );
    expect(posterCall).toBeDefined();
    const vfIdx = posterCall!.args.indexOf('-vf');
    expect(vfIdx).not.toBe(-1);
    const vfValue = posterCall!.args[vfIdx + 1] as string;
    expect(vfValue).toBe('scale=640:-2:force_original_aspect_ratio=decrease');
    expect(vfValue).not.toContain('thumbnail=');
    expect(vfValue).not.toContain('fps=');
    const seekIdx = posterCall!.args.indexOf('-ss');
    expect(seekIdx).not.toBe(-1);
    expect(seekIdx).toBeLessThan(posterCall!.args.indexOf('-i'));
    expect(posterCall!.args[seekIdx + 1]).toBe('7.513');
    expect(posterCall!.args).toContain('-frames:v');
    expect(posterCall!.args).toContain('1');
    expect(posterCall!.args).toContain('-threads:v');
    expect(posterCall!.args).toContain('1');
    expect(posterCall!.args).toContain('-filter_threads');
    expect(posterCall!.args).toContain('-filter_complex_threads');
    expect(posterCall!.args).toEqual(expect.arrayContaining([
      '-map', '0:v:0', '-an', '-sn', '-dn',
    ]));

    db.close();
    service.closeAll();
  });

  it('backs off and requeues a native FFmpeg memory failure without hot retry', async () => {
    process.env['SERPENT_FFMPEG_PATH'] = '/fake/ffmpeg';
    const root = temporaryRoot();
    let posterAttempts = 0;
    const diagnostics: LibraryServiceDiagnostic[] = [];
    const service = new LibraryService({
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
      spawnFn: async (command, args) => {
        if (command.includes('ffprobe')) {
          return { stdout: Buffer.from(CANNED_FFPROBE_JSON), stderr: '', exitCode: 0 };
        }
        if (args.includes('-ss') && args.includes('-frames:v')) {
          posterAttempts += 1;
          return {
            stdout: Buffer.alloc(0),
            stderr: 'get_buffer() failed: Cannot allocate memory',
            exitCode: 3221225725,
          };
        }
        return { stdout: Buffer.alloc(0), stderr: '', exitCode: 0 };
      },
    });
    const created = service.createLibrary({ displayName: 'VideoResourcePressure', selectedParentPath: root });
    const sourcePath = path.join(root, 'video.mp4');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, sourcePath);
    service.enqueueThumbnailJobs(created.libraryId);

    await service.processThumbnailQueue(created.libraryId, {
      maxJobs: 1,
      jobKinds: ['generate_thumbnail'],
    });

    const job = service.listMediaJobs(created.libraryId).jobs
      .find((candidate) => candidate.kind === 'generate_thumbnail')!;
    expect(job.status).toBe('queued');
    expect(job.errorCode).toBe('MEDIA_RESOURCE_EXHAUSTED');
    expect(posterAttempts).toBe(1);
    expect(diagnostics).toContainEqual(expect.objectContaining({ scope: 'media-job.resource-exhausted' }));

    await service.processThumbnailQueue(created.libraryId, {
      maxJobs: 1,
      jobKinds: ['generate_thumbnail'],
    });
    expect(posterAttempts).toBe(1);
    service.closeAll();
  });

  it('generates a font-independent contact_sheet with fps/scale/tile args', async () => {
    process.env['SERPENT_FFMPEG_PATH'] = '/fake/ffmpeg';
    const root = temporaryRoot();
    const capturedSpawnArgs: Array<{ command: string; args: string[] }> = [];
    const service = new LibraryService({
      spawnFn: async (command, args) => {
        capturedSpawnArgs.push({ command, args });
        // Write output file for any output extension
        const outPath = args[args.length - 1];
        if (outPath && (outPath.endsWith('.jpg') || outPath.endsWith('.webm') || outPath.endsWith('.json'))) {
          mkdirSync(path.dirname(outPath), { recursive: true });
          writeFileSync(outPath, Buffer.from('mock-output-data'));
        }
        // Return ffprobe JSON for the probe step
        if (command === '/fake/ffprobe' || command.includes('ffprobe')) {
          return { stdout: Buffer.from(CANNED_FFPROBE_JSON, 'utf-8'), stderr: '', exitCode: 0 };
        }
        return { stdout: Buffer.alloc(0), stderr: '', exitCode: 0 };
      },
    });
    const created = service.createLibrary({
      displayName: 'ContactSheet',
      selectedParentPath: root,
    });

    const sourcePath = path.join(root, 'video.mp4');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, sourcePath);
    const assetId = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!.assetId;

    service.enqueueThumbnailJobs(created.libraryId);
    await service.processThumbnailQueue(created.libraryId);

    // Serpent-140fe2: sheets materialize at analysis time via lazy ensure.
    const ensured = await service.ensureVideoContactSheet(created.libraryId, assetId);
    expect(ensured).toBe(true);

    // Verify contact_sheet artifact exists
    const db = assertDb(created.libraryPath);
    const sheetRow = db
      .prepare(
        "SELECT kind, status, mime_type FROM revision_artifacts WHERE kind = 'contact_sheet'",
      )
      .get() as { kind: string; status: string; mime_type: string } | undefined;
    expect(sheetRow).toBeDefined();
    expect(sheetRow!.kind).toBe('contact_sheet');
    expect(sheetRow!.status).toBe('ready');
    expect(sheetRow!.mime_type).toBe('image/jpeg');

    // Verify contact sheet filter args are well-formed
    const sheetCall = capturedSpawnArgs.find(
      (c) => c.command === '/fake/ffmpeg' &&
        c.args.includes('-vf') &&
        c.args.some((a) => a.includes('tile=')),
    );
    expect(sheetCall).toBeDefined();
    const vfIdx2 = sheetCall!.args.indexOf('-vf');
    const vfValue2 = sheetCall!.args[vfIdx2 + 1] as string;
    expect(vfValue2).toContain('fps=');
    expect(vfValue2).toContain('scale=');
    // Serpent-6w40: the AI contact sheet stamps a timestamp (HH:MM:SS.mmm)
    // on every frame using the bundled DejaVu Sans font.
    expect(vfValue2).toContain('drawtext=');
    expect(vfValue2).toContain('%{pts\\:hms}');
    expect(vfValue2).toContain('DejaVuSans.ttf');
    expect(vfValue2).toContain('tile=');
    expect(sheetCall!.args).toContain('-skip_frame');
    expect(sheetCall!.args).toContain('nokey');

    db.close();
    service.closeAll();
  });

  it('generates an H.264/MP4 webm_proxy artifact when FFmpeg exposes H.264', async () => {
    process.env['SERPENT_FFMPEG_PATH'] = '/fake/ffmpeg';
    const root = temporaryRoot();
    const capturedSpawnArgs: Array<{ command: string; args: string[] }> = [];
    const service = new LibraryService({
      spawnFn: async (command, args) => {
        capturedSpawnArgs.push({ command, args });
        const outPath = args[args.length - 1];
        if (outPath && (outPath.endsWith('.mp4') || outPath.endsWith('.webm') || outPath.endsWith('.jpg') || outPath.endsWith('.json'))) {
          mkdirSync(path.dirname(outPath), { recursive: true });
          writeFileSync(outPath, Buffer.from('mock-output-data'));
        }
        if (args.includes('-encoders')) {
          return {
            stdout: Buffer.from(' V....D h264_videotoolbox H.264 VideoToolbox encoder\n', 'utf-8'),
            stderr: '',
            exitCode: 0,
          };
        }
        if (command === '/fake/ffprobe' || command.includes('ffprobe')) {
          return { stdout: Buffer.from(CANNED_FFPROBE_JSON, 'utf-8'), stderr: '', exitCode: 0 };
        }
        return { stdout: Buffer.alloc(0), stderr: '', exitCode: 0 };
      },
    });
    const created = service.createLibrary({
      displayName: 'WebmProxy',
      selectedParentPath: root,
    });

    const sourcePath = path.join(root, 'video.avi');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, sourcePath);

    const assets = service.listAssets({
      libraryId: created.libraryId,
      recursive: true,
    });
    const proxyJobId = service.enqueueArtifactRetry({
      libraryId: created.libraryId,
      assetId: assets[0]!.assetId,
      kind: 'webm_proxy',
    });
    service.enqueueThumbnailJobs(created.libraryId);
    await service.processThumbnailQueue(created.libraryId);

    // Verify webm_proxy artifact
    const db = assertDb(created.libraryPath);
    const proxyRow = db
      .prepare(
        "SELECT kind, status, mime_type FROM revision_artifacts WHERE kind = 'webm_proxy'",
      )
      .get() as { kind: string; status: string; mime_type: string } | undefined;
    expect(proxyRow).toBeDefined();
    expect(proxyRow!.kind).toBe('webm_proxy');
    expect(proxyRow!.status).toBe('ready');
    expect(proxyRow!.mime_type).toBe('video/mp4');
    expect(service.listMediaJobs(created.libraryId).jobs).toEqual(expect.arrayContaining([
      expect.objectContaining({ jobId: proxyJobId, status: 'succeeded' }),
    ]));

    expect(service.getPreviewArtifact(created.libraryId, assets[0]!.assetId)).toMatchObject({
      mediaType: 'video',
      status: 'ready',
      playbackMode: 'proxy',
      kind: 'webm_proxy',
      mimeType: 'video/mp4',
    });
    expect(service.getPreviewArtifact(created.libraryId, assets[0]!.assetId, 'proxy-fallback')).toMatchObject({
      mediaType: 'video',
      status: 'ready',
      kind: 'webm_proxy',
      mimeType: 'video/mp4',
    });

    // Verify H.264/MP4 proxy args are well-formed.
    const proxyCall = capturedSpawnArgs.find(
      (c) => c.command === '/fake/ffmpeg'
        && c.args.includes('h264_videotoolbox')
        && c.args.includes('-movflags'),
    );
    expect(proxyCall).toBeDefined();
    expect(proxyCall!.args).toContain('-c:v');
    expect(proxyCall!.args).toContain('h264_videotoolbox');
    expect(proxyCall!.args).toContain('-c:a');
    expect(proxyCall!.args).toContain('aac');
    expect(proxyCall!.args).toContain('-g');
    expect(proxyCall!.args).toContain('60');
    expect(proxyCall!.args).toContain('-pix_fmt');
    expect(proxyCall!.args).toContain('yuv420p');
    expect(proxyCall!.args).toContain('-movflags');
    expect(proxyCall!.args).toContain('+faststart');
    const proxyFilterIndex = proxyCall!.args.indexOf('-vf');
    expect(proxyCall!.args[proxyFilterIndex + 1]).toBe(
      'scale=w=min(720\\,iw):h=min(720\\,ih):force_original_aspect_ratio=decrease:force_divisible_by=2',
    );

    db.close();
    service.closeAll();
  });

  it('does not treat a listed hardware encoder as usable until a 1-frame probe succeeds', async () => {
    process.env['SERPENT_FFMPEG_PATH'] = '/fake/ffmpeg';
    const root = temporaryRoot();
    const capturedSpawnArgs: Array<{ command: string; args: string[] }> = [];
    const diagnostics: LibraryServiceDiagnostic[] = [];
    const service = new LibraryService({
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
      spawnFn: async (command, args) => {
        capturedSpawnArgs.push({ command, args });
        if (args.includes('-encoders')) {
          return {
            stdout: Buffer.from(' V....D h264_videotoolbox H.264 VideoToolbox encoder\n V..... libopenh264\n', 'utf-8'),
            stderr: '',
            exitCode: 0,
          };
        }
        const outPath = args[args.length - 1];
        if (args.includes('h264_videotoolbox') && args.includes('lavfi')) {
          return { stdout: Buffer.alloc(0), stderr: 'VideoToolbox probe failed', exitCode: 1 };
        }
        if (outPath && (outPath.endsWith('.mp4') || outPath.endsWith('.webm') || outPath.endsWith('.jpg') || outPath.endsWith('.json'))) {
          mkdirSync(path.dirname(outPath), { recursive: true });
          writeFileSync(outPath, Buffer.from('mock-output-data'));
        }
        if (command === '/fake/ffprobe' || command.includes('ffprobe')) {
          return { stdout: Buffer.from(CANNED_FFPROBE_JSON, 'utf-8'), stderr: '', exitCode: 0 };
        }
        return { stdout: Buffer.alloc(0), stderr: '', exitCode: 0 };
      },
    });
    const created = service.createLibrary({
      displayName: 'EncoderProbe',
      selectedParentPath: root,
    });
    const sourcePath = path.join(root, 'video.avi');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;
    // Playback proxies are opt-in now: the renderer requests this only after
    // a real source decode failure. Keep the encoder-selection assertions, but
    // model that explicit fallback request in the worker test.
    service.enqueueArtifactRetry({
      libraryId: created.libraryId,
      assetId: asset.assetId,
      kind: 'webm_proxy',
    });
    service.enqueueThumbnailJobs(created.libraryId);
    await service.processThumbnailQueue(created.libraryId);

    expect(service.getCurrentArtifact(created.libraryId, asset.assetId, 'webm_proxy'))
      .toMatchObject({ status: 'ready', mimeType: 'video/mp4' });
    expect(diagnostics).toContainEqual(expect.objectContaining({
      scope: 'video-proxy.encoder-probe-result',
      context: expect.objectContaining({
        encoder: 'h264_videotoolbox',
        encodeOk: false,
        hardwareNamed: true,
      }),
    }));
    expect(diagnostics).toContainEqual(expect.objectContaining({
      scope: 'video-proxy.encoder-probe-result',
      context: expect.objectContaining({
        encoder: 'libopenh264',
        encodeOk: true,
        hardwareNamed: false,
      }),
    }));
    expect(capturedSpawnArgs.some(
      (call) => call.args.includes('h264_videotoolbox') && call.args.includes('-movflags'),
    )).toBe(false);
    expect(capturedSpawnArgs.some(
      (call) => call.args.includes('libopenh264') && call.args.includes('-movflags'),
    )).toBe(true);

    service.closeAll();
  });

  it('fails video proxy generation without attempting VP9 when FFmpeg has no H.264 encoder', async () => {
    process.env['SERPENT_FFMPEG_PATH'] = '/fake/ffmpeg';
    const root = temporaryRoot();
    const capturedSpawnArgs: Array<{ command: string; args: string[] }> = [];
    const service = new LibraryService({
      spawnFn: async (command, args) => {
        capturedSpawnArgs.push({ command, args });
        const outPath = args[args.length - 1];
        if (outPath && (outPath.endsWith('.webm') || outPath.endsWith('.jpg') || outPath.endsWith('.json'))) {
          mkdirSync(path.dirname(outPath), { recursive: true });
          writeFileSync(outPath, Buffer.from('mock-output-data'));
        }
        if (args.includes('-encoders')) {
          return { stdout: Buffer.alloc(0), stderr: '', exitCode: 0 };
        }
        if (command === '/fake/ffprobe' || command.includes('ffprobe')) {
          return { stdout: Buffer.from(CANNED_FFPROBE_JSON, 'utf-8'), stderr: '', exitCode: 0 };
        }
        return { stdout: Buffer.alloc(0), stderr: '', exitCode: 0 };
      },
    });
    const created = service.createLibrary({
      displayName: 'Vp9ProxyFallback',
      selectedParentPath: root,
    });
    const sourcePath = path.join(root, 'video.avi');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, sourcePath);

    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;
    service.enqueueArtifactRetry({
      libraryId: created.libraryId,
      assetId: asset.assetId,
      kind: 'webm_proxy',
    });
    service.enqueueThumbnailJobs(created.libraryId);
    await service.processThumbnailQueue(created.libraryId);

    expect(service.getCurrentArtifact(created.libraryId, asset.assetId, 'webm_proxy'))
      .toMatchObject({ status: 'failed', mimeType: 'video/mp4' });
    expect(capturedSpawnArgs.some((call) => call.args.includes('libvpx-vp9'))).toBe(false);

    service.closeAll();
  });

  it('does not switch to VP9 when the selected H.264 proxy encode fails at runtime', async () => {
    process.env['SERPENT_FFMPEG_PATH'] = '/fake/ffmpeg';
    const root = temporaryRoot();
    const capturedSpawnArgs: Array<{ command: string; args: string[] }> = [];
    const service = new LibraryService({
      spawnFn: async (command, args) => {
        capturedSpawnArgs.push({ command, args });
        if (args.includes('-encoders')) {
          return { stdout: Buffer.from(' V....D libopenh264 H.264 encoder\n', 'utf-8'), stderr: '', exitCode: 0 };
        }
        const outPath = args[args.length - 1];
        if (outPath && (outPath.endsWith('.mp4') || outPath.endsWith('.webm') || outPath.endsWith('.jpg') || outPath.endsWith('.json'))) {
          mkdirSync(path.dirname(outPath), { recursive: true });
          writeFileSync(outPath, Buffer.from('mock-output-data'));
        }
        if (command === '/fake/ffprobe' || command.includes('ffprobe')) {
          return { stdout: Buffer.from(CANNED_FFPROBE_JSON, 'utf-8'), stderr: '', exitCode: 0 };
        }
        if (args.includes('testsrc2=size=128x72:rate=12:duration=0.25')) {
          return { stdout: Buffer.alloc(0), stderr: '', exitCode: 0 };
        }
        if (args.includes('libopenh264')) {
          return { stdout: Buffer.alloc(0), stderr: 'H.264 proxy encode failed', exitCode: 1 };
        }
        return { stdout: Buffer.alloc(0), stderr: '', exitCode: 0 };
      },
    });
    const created = service.createLibrary({
      displayName: 'H264RuntimeFallback',
      selectedParentPath: root,
    });
    const sourcePath = path.join(root, 'video.avi');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, sourcePath);

    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;
    service.enqueueArtifactRetry({
      libraryId: created.libraryId,
      assetId: asset.assetId,
      kind: 'webm_proxy',
    });
    service.enqueueThumbnailJobs(created.libraryId);
    await service.processThumbnailQueue(created.libraryId);

    expect(service.getCurrentArtifact(created.libraryId, asset.assetId, 'webm_proxy'))
      .toMatchObject({ status: 'failed', mimeType: 'video/mp4' });
    expect(capturedSpawnArgs.some((call) => call.args.includes('testsrc2=size=128x72:rate=12:duration=0.25')))
      .toBe(true);
    expect(capturedSpawnArgs.some((call) => call.args.includes('libopenh264') && !call.args.includes('-frames:v')))
      .toBe(true);
    expect(capturedSpawnArgs.some((call) => call.args.includes('libvpx-vp9'))).toBe(false);

    service.closeAll();
  });

  it('keeps the ORIGINAL source for natively playable videos even when a proxy artifact exists (REQ-VIEW-002)', async () => {
    // Regression: the video resolution branch used to return playbackMode
    // 'proxy' whenever a ready webm_proxy artifact existed, so the viewer
    // played the WebM derivative instead of the original MP4. REQ-VIEW-002
    // requires the viewer to present the original source for Chromium-playable
    // containers; the proxy is for hover and for non-direct containers
    // (MOV/AVI/WMV/MKV).
    process.env['SERPENT_FFMPEG_PATH'] = '/fake/ffmpeg';
    const root = temporaryRoot();
    const service = new LibraryService({
      spawnFn: async (command, args) => {
        const outPath = args[args.length - 1];
        if (
          outPath &&
          (outPath.endsWith('.webm') ||
            outPath.endsWith('.jpg') ||
            outPath.endsWith('.json'))
        ) {
          mkdirSync(path.dirname(outPath), { recursive: true });
          writeFileSync(outPath, Buffer.from('mock-output-data'));
        }
        if (command === '/fake/ffprobe' || command.includes('ffprobe')) {
          return {
            stdout: Buffer.from(CANNED_FFPROBE_JSON, 'utf-8'),
            stderr: '',
            exitCode: 0,
          };
        }
        return { stdout: Buffer.alloc(0), stderr: '', exitCode: 0 };
      },
    });
    const created = service.createLibrary({
      displayName: 'DirectSource',
      selectedParentPath: root,
    });
    const sourcePath = path.join(root, 'video.mp4');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, sourcePath);
    const assets = service.listAssets({
      libraryId: created.libraryId,
      recursive: true,
    });

    // Run the media queue so the ffprobe probe artifact (source of the
    // sourceCodecs hint) is written, like a real ingested video.
    service.enqueueThumbnailJobs(created.libraryId);
    await service.processThumbnailQueue(created.libraryId);

    // Premise: a ready WebM proxy derivative exists for the MP4.
    const proxyArtifact = service.writeDerivedArtifact({
      libraryId: created.libraryId,
      assetId: assets[0]!.assetId,
      kind: 'webm_proxy',
      mimeType: 'video/webm',
      bytes: Buffer.from('mock-proxy-bytes'),
      generatorVersion: 'test',
    });
    expect(proxyArtifact.artifactId).toBeTruthy();

    // The viewer resolution must still present the ORIGINAL source, with the
    // container/codecs populated so the renderer can probe and pre-warm the
    // proxy only as a fallback.
    expect(
      service.getPreviewArtifact(created.libraryId, assets[0]!.assetId),
    ).toMatchObject({
      mediaType: 'video',
      status: 'ready',
      playbackMode: 'source',
      sourceMimeType: 'video/mp4',
      sourceContainer: 'mp4',
      sourceCodecs: ['h264'],
    });

    // An explicit fallback request uses the ready proxy; ordinary viewer
    // requests still start from the original source for natively playable MP4.
    expect(
      service.getPreviewArtifact(created.libraryId, assets[0]!.assetId, 'proxy-fallback'),
    ).toMatchObject({
      mediaType: 'video',
      status: 'ready',
      kind: 'webm_proxy',
      mimeType: 'video/webm',
      playbackMode: 'proxy',
    });

    service.closeAll();
  });

  it('uses a ready proxy for MOV in the viewer so non-direct containers can actually preview', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({
      displayName: 'MovProxyPreview',
      selectedParentPath: root,
    });
    const sourcePath = path.join(root, 'clip.mov');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, sourcePath);
    const assets = service.listAssets({
      libraryId: created.libraryId,
      recursive: true,
    });

    expect(service.getPreviewArtifact(created.libraryId, assets[0]!.assetId)).toMatchObject({
      mediaType: 'video',
      status: 'ready',
      playbackMode: 'source',
      sourceMimeType: 'video/quicktime',
    });

    const proxyArtifact = service.writeDerivedArtifact({
      libraryId: created.libraryId,
      assetId: assets[0]!.assetId,
      kind: 'webm_proxy',
      mimeType: 'video/mp4',
      bytes: Buffer.from('mock-h264-proxy-bytes'),
      generatorVersion: 'test',
    });
    expect(proxyArtifact.artifactId).toBeTruthy();

    expect(service.getPreviewArtifact(created.libraryId, assets[0]!.assetId)).toMatchObject({
      mediaType: 'video',
      status: 'ready',
      kind: 'webm_proxy',
      mimeType: 'video/mp4',
      playbackMode: 'proxy',
      artifactId: proxyArtifact.artifactId,
    });
    expect(service.getPreviewArtifact(created.libraryId, assets[0]!.assetId, 'hover')).toMatchObject({
      playbackMode: 'proxy',
      artifactId: proxyArtifact.artifactId,
    });

    service.closeAll();
  });

  it('stores a generated H.264 proxy without an output-size gate', async () => {
    process.env['SERPENT_FFMPEG_PATH'] = '/fake/ffmpeg';
    const root = temporaryRoot();
    const diagnostics: LibraryServiceDiagnostic[] = [];
    const service = new LibraryService({
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
      spawnFn: async (_command, args) => {
        if (args.includes('-encoders')) {
          return {
            stdout: Buffer.from(' V..... libopenh264 H.264 encoder\n', 'utf-8'),
            stderr: '',
            exitCode: 0,
          };
        }
        if (args.includes('lavfi')) {
          const probeOutputPath = args[args.length - 1]!;
          mkdirSync(path.dirname(probeOutputPath), { recursive: true });
          writeFileSync(probeOutputPath, Buffer.from('valid-one-frame-probe'));
          return { stdout: Buffer.alloc(0), stderr: '', exitCode: 0 };
        }
        if (_command.includes('ffprobe')) {
          return { stdout: Buffer.from(CANNED_FFPROBE_JSON, 'utf-8'), stderr: '', exitCode: 0 };
        }
        const outputPath = args[args.length - 1]!;
        if (outputPath.endsWith('.mp4')) {
          mkdirSync(path.dirname(outputPath), { recursive: true });
          writeFileSync(outputPath, Buffer.from('oversized-proxy'));
          truncateSync(outputPath, 512 * 1024 * 1024 + 1);
        }
        return { stdout: Buffer.alloc(0), stderr: '', exitCode: 0 };
      },
    });
    const created = service.createLibrary({
      displayName: 'OversizedH264Proxy',
      selectedParentPath: root,
    });
    const sourcePath = path.join(root, 'oversized.avi');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;

    const jobId = service.enqueueArtifactRetry({
      libraryId: created.libraryId,
      assetId: asset.assetId,
      kind: 'webm_proxy',
    });
    await service.processThumbnailQueue(created.libraryId, { maxJobs: 1 });

    expect(service.listMediaJobs(created.libraryId).jobs.find((job) => job.jobId === jobId))
      .toMatchObject({ status: 'succeeded', errorCode: null });
    const artifact = service.getCurrentArtifact(created.libraryId, asset.assetId, 'webm_proxy');
    expect(artifact).toMatchObject({ status: 'ready' });
    expect(existsSync(path.join(created.libraryPath, '.serpent', 'artifacts', artifact!.filePath)))
      .toBe(true);
    expect(diagnostics).not.toContainEqual(expect.objectContaining({
      scope: 'media-job.failed',
      context: expect.objectContaining({ errorCode: 'MEDIA_PROCESSING_FAILED' }),
    }));
    service.closeAll();
  });

  it('writes failed artifact when ffmpeg binary is missing (ENOENT)', async () => {
    // Set env to a path that doesn't exist; our spawnFn will throw ENOENT
    process.env['SERPENT_FFMPEG_PATH'] = '/fake/ffmpeg-missing';
    const root = temporaryRoot();
    const service = new LibraryService({
      spawnFn: createMockSpawn({
        enoentCommand: '/fake/ffmpeg-missing',
        // ffprobe also needs to throw for the integrated flow
        ffprobeStdout: CANNED_FFPROBE_JSON,
        ffprobeExitCode: 0,
      }),
    });
    const created = service.createLibrary({
      displayName: 'MissingFFmpeg',
      selectedParentPath: root,
    });

    const sourcePath = path.join(root, 'video.mp4');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, sourcePath);

    const assets = service.listAssets({
      libraryId: created.libraryId,
      recursive: true,
    });

    await expect(service.generateThumbnail({
      libraryId: created.libraryId,
      assetId: assets[0]!.assetId,
    })).rejects.toMatchObject({ reason: 'MEDIA_PROCESSING_FAILED' });

    // Verify failed video_poster artifact with FFMPEG_REQUIRED
    const db = assertDb(created.libraryPath);
    const failedRows = db
      .prepare(
        "SELECT kind, status, error_code FROM revision_artifacts WHERE status = 'failed' AND error_code = 'FFMPEG_REQUIRED'",
      )
      .all() as Array<{ kind: string; status: string; error_code: string }>;
    expect(failedRows.length).toBeGreaterThanOrEqual(1);
    const posterFailed = failedRows.find((r) => r.kind === 'video_poster');
    expect(posterFailed).toBeDefined();

    // REQ-VIEW-002: the MP4 container is natively playable, so the viewer
    // resolution stays on the ORIGINAL source even when proxy generation
    // failed (the failed-artifact evidence is asserted above).
    expect(service.getPreviewArtifact(created.libraryId, assets[0]!.assetId)).toMatchObject({
      mediaType: 'video',
      status: 'ready',
      playbackMode: 'source',
      mimeType: 'video/mp4',
    });

    db.close();
    service.closeAll();
  });

  it('automatically requeues a component failure after the media environment is repaired', async () => {
    process.env['SERPENT_FFMPEG_PATH'] = '/fake/ffmpeg';
    const root = temporaryRoot();
    const failedService = new LibraryService({
      spawnFn: createMockSpawn({
        enoentCommand: '/fake/ffmpeg',
      }),
    });
    const created = failedService.createLibrary({
      displayName: 'AutoRepairVideo',
      selectedParentPath: root,
    });
    const sourcePath = path.join(root, 'video.mp4');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(failedService, created.libraryId, sourcePath);
    const asset = failedService.listAssets({
      libraryId: created.libraryId,
      recursive: true,
    })[0]!;

    expect(failedService.enqueueThumbnailJobs(created.libraryId)).toBe(1);
    await failedService.processThumbnailQueue(created.libraryId, { maxJobs: 3 });
    expect(failedService.listMediaJobs(created.libraryId).jobs.find(
      (job) => job.kind === 'generate_thumbnail',
    )).toMatchObject({
      status: 'failed',
      errorCode: 'FFMPEG_REQUIRED',
    });
    failedService.closeAll();

    const repairedService = new LibraryService({
      mediaComponentProbe: (component) => component === 'ffmpeg',
      spawnFn: createMockSpawn({}),
    });
    repairedService.openLibrary(created.libraryPath);

    // Startup media repair is deferred until the first thumbnail scheduling
    // wave so opening a large library remains responsive. Simulate that wave
    // explicitly instead of assuming openLibrary performs it synchronously.
    expect(repairedService.enqueueThumbnailJobs(created.libraryId, {
      repairFailed: true,
    })).toBeGreaterThan(0);
    expect(repairedService.listMediaJobs(created.libraryId).jobs).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'generate_thumbnail',
        status: 'queued',
        errorCode: null,
        attemptCount: 0,
      }),
    ]));
    expect(repairedService.enqueueThumbnailJobs(created.libraryId, {
      repairFailed: true,
    })).toBe(0);
    await repairedService.processThumbnailQueue(created.libraryId, { maxJobs: 3 });
    expect(repairedService.getCurrentArtifact(
      created.libraryId,
      asset.assetId,
      'video_poster',
    )).toMatchObject({ status: 'ready' });
    expect(repairedService.listMediaJobs(created.libraryId).jobs.find(
      (job) => job.kind === 'generate_thumbnail',
    )).toMatchObject({
      status: 'succeeded',
      errorCode: null,
    });
    repairedService.closeAll();
  });

  it('automatically requeues an OIIO component failure after repair', async () => {
    process.env['SERPENT_OIIO_PATH'] = '/fake/oiiotool';
    const root = temporaryRoot();
    const failedService = new LibraryService({
      spawnFn: createMockSpawn({
        enoentCommand: '/fake/oiiotool',
      }),
    });
    const created = failedService.createLibrary({
      displayName: 'AutoRepairOiio',
      selectedParentPath: root,
    });
    const sourcePath = path.join(root, 'render.exr');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(failedService, created.libraryId, sourcePath);
    const asset = failedService.listAssets({
      libraryId: created.libraryId,
      recursive: true,
    })[0]!;

    expect(failedService.enqueueThumbnailJobs(created.libraryId)).toBe(1);
    await failedService.processThumbnailQueue(created.libraryId, { maxJobs: 1 });
    expect(failedService.listMediaJobs(created.libraryId).jobs[0]).toMatchObject({
      status: 'failed',
      errorCode: 'OIIO_REQUIRED',
    });
    failedService.closeAll();

    const repairedService = new LibraryService({
      mediaComponentProbe: (component) => component === 'oiio',
      spawnFn: createMockSpawn({}),
    });
    repairedService.openLibrary(created.libraryPath);
    expect(repairedService.enqueueThumbnailJobs(created.libraryId, {
      repairFailed: true,
    })).toBe(1);
    expect(repairedService.listMediaJobs(created.libraryId).jobs).toEqual([
      expect.objectContaining({
        status: 'queued',
        errorCode: null,
        attemptCount: 0,
      }),
    ]);

    await repairedService.processThumbnailQueue(created.libraryId, { maxJobs: 1 });
    expect(repairedService.getCurrentArtifact(
      created.libraryId,
      asset.assetId,
      'thumbnail',
    )).toMatchObject({ status: 'ready' });
    const jobsBeforeSecondRepair = repairedService.listMediaJobs(created.libraryId).jobs;
    expect(repairedService.enqueueThumbnailJobs(created.libraryId, {
      repairFailed: true,
    })).toBe(0);
    expect(repairedService.listMediaJobs(created.libraryId).jobs).toHaveLength(
      jobsBeforeSecondRepair.length,
    );
    repairedService.closeAll();
  });

  it('automatically requeues a failed audio proxy after FFmpeg is repaired', async () => {
    process.env['SERPENT_FFMPEG_PATH'] = '/fake/ffmpeg';
    const root = temporaryRoot();
    const failedService = new LibraryService({
      spawnFn: createMockSpawn({ enoentCommand: '/fake/ffmpeg' }),
    });
    const created = failedService.createLibrary({
      displayName: 'AutoRepairAudioProxy',
      selectedParentPath: root,
    });
    const sourcePath = path.join(root, 'voice.flac');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(failedService, created.libraryId, sourcePath);
    const asset = failedService.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;
    failedService.enqueueArtifactRetry({
      libraryId: created.libraryId,
      assetId: asset.assetId,
      kind: 'audio_proxy',
    });
    await failedService.processThumbnailQueue(created.libraryId, { maxJobs: 1 });
    expect(failedService.getCurrentArtifact(created.libraryId, asset.assetId, 'audio_proxy'))
      .toMatchObject({ status: 'failed', errorCode: 'FFMPEG_REQUIRED' });
    failedService.closeAll();

    const repairedService = new LibraryService({
      mediaComponentProbe: (component) => component === 'ffmpeg',
      spawnFn: createMockSpawn({}),
    });
    repairedService.openLibrary(created.libraryPath);
    expect(repairedService.enqueueThumbnailJobs(created.libraryId, {
      repairFailed: true,
    })).toBeGreaterThan(0);
    expect(repairedService.listMediaJobs(created.libraryId).jobs.find((job) =>
      job.assetId === asset.assetId && job.kind === 'generate_audio_proxy',
    )).toMatchObject({ status: 'queued', errorCode: null, attemptCount: 0 });
    repairedService.closeAll();
  });

  it('throttles repeated probes while a required component remains unavailable', () => {
    process.env['SERPENT_FFMPEG_PATH'] = '/fake/ffmpeg';
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({
      displayName: 'AutoRepairProbeThrottle',
      selectedParentPath: root,
    });
    const sourcePath = path.join(root, 'video.mp4');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({
      libraryId: created.libraryId,
      recursive: true,
    })[0]!;
    const db = assertDb(created.libraryPath);
    db.prepare(
      `INSERT INTO revision_artifacts
         (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
          generator_version, status, error_code, generated_at)
       VALUES (?, ?, 'video_poster', 'image/jpeg', 0, ?, 'test', 'failed',
               'FFMPEG_REQUIRED', ?)`,
    ).run(
      randomUUID(),
      asset.currentRevisionId,
      'failed-poster.jpg',
      new Date().toISOString(),
    );
    db.close();
    service.closeAll();

    let probeCount = 0;
    const reopened = new LibraryService({
      mediaComponentProbe: () => {
        probeCount += 1;
        return false;
      },
    });
    reopened.openLibrary(created.libraryPath);
    // Component probing is part of the deferred repair wave, not the
    // synchronous library.open path.
    expect(probeCount).toBe(0);
    expect(reopened.enqueueThumbnailJobs(created.libraryId, {
      repairFailed: true,
    })).toBe(0);
    expect(probeCount).toBe(1);
    expect(reopened.enqueueThumbnailJobs(created.libraryId, {
      repairFailed: true,
    })).toBe(0);
    expect(probeCount).toBe(1);
    reopened.closeAll();
  });

  it('does not automatically retry a non-component thumbnail failure', () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({
      displayName: 'NoAutoRepairForCorruptInput',
      selectedParentPath: root,
    });
    const sourcePath = path.join(root, 'image.png');
    createTestImage(sourcePath);
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({
      libraryId: created.libraryId,
      recursive: true,
    })[0]!;
    const db = assertDb(created.libraryPath);
    db.prepare(
      `INSERT INTO revision_artifacts
         (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
          generator_version, status, error_code, generated_at)
       VALUES (?, ?, 'thumbnail', 'image/webp', 0, ?, 'test', 'failed',
               'THUMBNAIL_GENERATION_FAILED', ?)`,
    ).run(
      randomUUID(),
      asset.currentRevisionId,
      'failed-thumbnail.webp',
      new Date().toISOString(),
    );
    db.close();
    service.closeAll();

    const reopened = new LibraryService({
      mediaComponentProbe: () => true,
    });
    reopened.openLibrary(created.libraryPath);
    expect(reopened.listMediaJobs(created.libraryId).jobs).toHaveLength(0);
    reopened.closeAll();
  });

  it('invalidates the prior current artifacts before a successful retry', async () => {
    process.env['SERPENT_FFMPEG_PATH'] = '/fake/ffmpeg';
    const root = temporaryRoot();
    const service = new LibraryService({ spawnFn: createMockSpawn({}) });
    const created = service.createLibrary({ displayName: 'VideoRetry', selectedParentPath: root });
    const sourcePath = path.join(root, 'video.mp4');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;

    const first = (await service.generateThumbnail({ libraryId: created.libraryId, assetId: asset.assetId }))!;
    const second = (await service.generateThumbnail({ libraryId: created.libraryId, assetId: asset.assetId }))!;

    expect(second.artifactId).not.toBe(first.artifactId);
    const db = assertDb(created.libraryPath);
    const posters = db.prepare(
      `SELECT artifact_id, status, invalidated_at
         FROM revision_artifacts
        WHERE revision_id = ? AND kind = 'video_poster'
        ORDER BY generated_at`,
    ).all(asset.currentRevisionId) as Array<{
      artifact_id: string;
      status: string;
      invalidated_at: string | null;
    }>;
    expect(posters).toHaveLength(2);
    expect(posters.filter((row) => row.invalidated_at === null)).toEqual([
      expect.objectContaining({ artifact_id: second.artifactId, status: 'ready' }),
    ]);
    expect(posters.find((row) => row.artifact_id === first.artifactId)?.invalidated_at).not.toBeNull();

    db.close();
    service.closeAll();
  });

  it('rejects a failed poster retry and leaves one current failed artifact', async () => {
    process.env['SERPENT_FFMPEG_PATH'] = '/fake/ffmpeg';
    const root = temporaryRoot();
    let failPoster = false;
    let assetChangeEvents = 0;
    const diagnostics: LibraryServiceDiagnostic[] = [];
    const service = new LibraryService({
      onAssetsChanged: () => { assetChangeEvents += 1; },
      onDiagnostic: (diagnostic) => { diagnostics.push(diagnostic); },
      spawnFn: async (command, args) => {
        const outputPath = args[args.length - 1];
        if (outputPath && /\.(?:jpg|webm)$/u.test(outputPath)) {
          mkdirSync(path.dirname(outputPath), { recursive: true });
          writeFileSync(outputPath, 'output');
        }
        if (command.includes('ffprobe')) {
          return { stdout: Buffer.from(CANNED_FFPROBE_JSON), stderr: '', exitCode: 0 };
        }
        const isPoster = args.includes('-frames:v') && args.includes('1');
        return {
          stdout: Buffer.alloc(0),
          stderr: isPoster && failPoster ? `${'discarded '.repeat(40)}POSTER_FAILURE_TAIL` : '',
          exitCode: isPoster && failPoster ? 1 : 0,
        };
      },
    });
    const created = service.createLibrary({ displayName: 'VideoRetryFailure', selectedParentPath: root });
    const sourcePath = path.join(root, 'video.mp4');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;
    await service.generateThumbnail({ libraryId: created.libraryId, assetId: asset.assetId });

    assetChangeEvents = 0;
    failPoster = true;
    await expect(service.generateThumbnail({
      libraryId: created.libraryId,
      assetId: asset.assetId,
    })).rejects.toMatchObject({ reason: 'MEDIA_PROCESSING_FAILED' });
    expect(assetChangeEvents).toBe(0);
    const posterDiagnostic = diagnostics.find((diagnostic) => diagnostic.scope === 'video-poster');
    expect(posterDiagnostic?.error).toBeInstanceOf(Error);
    expect((posterDiagnostic?.error as Error).message.endsWith('POSTER_FAILURE_TAIL')).toBe(true);

    const db = assertDb(created.libraryPath);
    const currentPoster = db.prepare(
      `SELECT artifact_id, status, error_code
         FROM revision_artifacts
        WHERE revision_id = ? AND kind = 'video_poster' AND invalidated_at IS NULL`,
    ).get(asset.currentRevisionId) as {
      artifact_id: string;
      status: string;
      error_code: string;
    };
    expect(currentPoster.artifact_id).toBeTruthy();
    expect(currentPoster.status).toBe('failed');
    expect(currentPoster.error_code).toBe('VIDEO_POSTER_GENERATION_FAILED');

    db.close();
    service.closeAll();
  });
});

describe('media execution cancellation and global decoder limits', () => {
  it('terminates the default subprocess runner through AbortSignal', async () => {
    const controller = new AbortController();
    const running = defaultSpawnFn(
      process.execPath,
      ['-e', 'setInterval(() => {}, 1000)'],
      { timeoutMs: 30_000, signal: controller.signal },
    );
    controller.abort();
    await expect(running).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('aborts an in-flight FFmpeg job and discards every late failure artifact', async () => {
    process.env['SERPENT_FFMPEG_PATH'] = '/fake/ffmpeg';
    const root = temporaryRoot();
    let started!: () => void;
    const spawnStarted = new Promise<void>((resolve) => { started = resolve; });
    let observedSignal: AbortSignal | undefined;
    const service = new LibraryService({
      spawnFn: async (_command, _args, options) => {
        observedSignal = options?.signal;
        started();
        return await new Promise<SpawnResult>((_resolve, reject) => {
          options?.signal?.addEventListener(
            'abort',
            () => reject(new DOMException('cancelled', 'AbortError')),
            { once: true },
          );
        });
      },
    });
    const created = service.createLibrary({ displayName: 'AbortVideo', selectedParentPath: root });
    const source = path.join(root, 'abort.mp4');
    writeFileSync(source, Buffer.alloc(1024));
    importNoConflict(service, created.libraryId, source);
    service.enqueueThumbnailJobs(created.libraryId);
    const jobId = service.listMediaJobs(created.libraryId).jobs
      .find((job) => job.kind === 'extract_metadata')!.jobId;

    const processing = service.processThumbnailQueue(created.libraryId, { maxJobs: 1 });
    await spawnStarted;
    expect(service.cancelMediaJobs(created.libraryId, [jobId])).toEqual({ cancelledCount: 1 });
    await processing;

    expect(observedSignal?.aborted).toBe(true);
    expect(service.listMediaJobs(created.libraryId).jobs
      .find((job) => job.jobId === jobId)!.status).toBe('cancelled');
    const db = assertDb(created.libraryPath);
    expect(db.prepare('SELECT COUNT(*) AS count FROM revision_artifacts').get()).toMatchObject({ count: 0 });
    db.close();
    service.closeAll();
  });

  it.each([
    { tier: 'below 4 GiB', availableBytes: MEDIA_FFMPEG_MEMORY_THRESHOLD_BYTES - 1, limit: 1 },
    { tier: 'at 4 GiB', availableBytes: MEDIA_FFMPEG_MEMORY_THRESHOLD_BYTES, limit: 2 },
  ])('caps FFmpeg across concurrent libraries: $tier → $limit slots', async ({ availableBytes, limit }) => {
    process.env['SERPENT_FFMPEG_PATH'] = '/fake/ffmpeg';
    const root = temporaryRoot();
    let active = 0;
    let maximum = 0;
    const spawnFn: SpawnFunction = async (command, args) => {
      const isFfmpeg = !command.toLowerCase().includes('ffprobe');
      if (isFfmpeg) {
        active += 1;
        maximum = Math.max(maximum, active);
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
      const output = args[args.length - 1]!;
      if (!command.includes('ffprobe') && !args.includes('-encoders')) {
        mkdirSync(path.dirname(output), { recursive: true });
        writeFileSync(output, Buffer.from('video-artifact'));
      }
      if (isFfmpeg) active -= 1;
      return {
        stdout: command.includes('ffprobe')
          ? Buffer.from(CANNED_FFPROBE_JSON)
          : Buffer.alloc(0),
        stderr: '',
        exitCode: 0,
      };
    };
    const targets: Array<{ service: LibraryService; libraryId: string; assetId: string }> = [];
    for (const [index, name] of ['one.mp4', 'two.mp4', 'three.mp4', 'four.mp4', 'five.mp4'].entries()) {
      const service = new LibraryService({
        spawnFn,
        availablePhysicalMemoryBytesForTests: () => availableBytes,
      });
      const created = service.createLibrary({ displayName: `FfmpegLimit-${index}`, selectedParentPath: root });
      const source = path.join(root, name);
      writeFileSync(source, Buffer.alloc(1024));
      importNoConflict(service, created.libraryId, source);
      targets.push({
        service,
        libraryId: created.libraryId,
        assetId: service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!.assetId,
      });
    }
    await Promise.all(targets.map((target) => target.service.generateThumbnail({
      libraryId: target.libraryId,
      assetId: target.assetId,
    })));
    expect(maximum).toBe(limit);
    for (const target of targets) target.service.closeAll();
  });

  it('stops admitting queued FFmpeg work after system memory drops below 4 GiB', async () => {
    process.env['SERPENT_FFMPEG_PATH'] = '/fake/ffmpeg';
    const root = temporaryRoot();
    let availableBytes = MEDIA_FFMPEG_MEMORY_THRESHOLD_BYTES;
    let active = 0;
    let maximum = 0;
    let ffmpegStarts = 0;
    let notifyTwoStarted!: () => void;
    const twoStarted = new Promise<void>((resolve) => { notifyTwoStarted = resolve; });
    let unblockInitial!: () => void;
    const initialBlocked = new Promise<void>((resolve) => { unblockInitial = resolve; });
    const spawnFn: SpawnFunction = async (command, args) => {
      const isFfmpeg = !command.toLowerCase().includes('ffprobe');
      if (isFfmpeg) {
        active += 1;
        maximum = Math.max(maximum, active);
        ffmpegStarts += 1;
        if (ffmpegStarts === 2) {
          availableBytes = MEDIA_FFMPEG_MEMORY_THRESHOLD_BYTES - 1;
          notifyTwoStarted();
          await initialBlocked;
        }
        if (ffmpegStarts === 1) await initialBlocked;
      }
      const output = args[args.length - 1]!;
      if (isFfmpeg && !args.includes('-encoders')) {
        mkdirSync(path.dirname(output), { recursive: true });
        writeFileSync(output, Buffer.from('video-artifact'));
      }
      if (isFfmpeg) active -= 1;
      return {
        stdout: command.toLowerCase().includes('ffprobe')
          ? Buffer.from(CANNED_FFPROBE_JSON)
          : Buffer.alloc(0),
        stderr: '',
        exitCode: 0,
      };
    };
    const targets: Array<{ service: LibraryService; libraryId: string; assetId: string }> = [];
    for (const [index, name] of ['one.mp4', 'two.mp4', 'three.mp4', 'four.mp4', 'five.mp4'].entries()) {
      const service = new LibraryService({
        spawnFn,
        availablePhysicalMemoryBytesForTests: () => availableBytes,
      });
      const created = service.createLibrary({ displayName: `FfmpegDrop-${index}`, selectedParentPath: root });
      const source = path.join(root, name);
      writeFileSync(source, Buffer.alloc(1024));
      importNoConflict(service, created.libraryId, source);
      targets.push({
        service,
        libraryId: created.libraryId,
        assetId: service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!.assetId,
      });
    }
    const processing = Promise.all(targets.map((target) => target.service.generateThumbnail({
      libraryId: target.libraryId,
      assetId: target.assetId,
    })));
    await twoStarted;
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(ffmpegStarts).toBe(2);
    expect(maximum).toBe(2);

    unblockInitial();
    await processing;
    expect(maximum).toBe(2);
    expect(ffmpegStarts).toBeGreaterThan(2);
    for (const target of targets) target.service.closeAll();
  });

  it('limits OpenImageIO to one subprocess across concurrent libraries', async () => {
    process.env['SERPENT_OIIO_PATH'] = '/fake/oiiotool';
    const root = temporaryRoot();
    let active = 0;
    let maximum = 0;
    const spawnFn: SpawnFunction = async (_command, args) => {
      active += 1;
      maximum = Math.max(maximum, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      const output = args[args.length - 1]!;
      mkdirSync(path.dirname(output), { recursive: true });
      writeFileSync(output, VALID_1X1_PNG);
      active -= 1;
      return { stdout: Buffer.alloc(0), stderr: '', exitCode: 0 };
    };
    const targets: Array<{ service: LibraryService; libraryId: string; assetId: string }> = [];
    for (const [index, name] of ['one.exr', 'two.exr'].entries()) {
      const service = new LibraryService({ spawnFn });
      const created = service.createLibrary({ displayName: `OiioLimit-${index}`, selectedParentPath: root });
      const source = path.join(root, name);
      writeFileSync(source, Buffer.from('fake-exr'));
      importNoConflict(service, created.libraryId, source);
      targets.push({
        service,
        libraryId: created.libraryId,
        assetId: service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!.assetId,
      });
    }
    await Promise.all(targets.map((target) => target.service.generateThumbnail({
      libraryId: target.libraryId,
      assetId: target.assetId,
    })));
    expect(maximum).toBe(1);
    for (const target of targets) target.service.closeAll();
  });
});

describe('subprocess diagnostics', () => {
  it('caps stdout and stderr while preserving their tails', async () => {
    const nodePath = process.env['npm_node_execpath'] ?? 'node';
    const result = await defaultSpawnFn(nodePath, [
      '-e',
      `process.stdout.write('A'.repeat(9 * 1024 * 1024) + 'STDOUT_TAIL');` +
        `process.stderr.write('B'.repeat(600 * 1024) + 'STDERR_TAIL');`,
    ]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout.byteLength).toBe(8 * 1024 * 1024);
    expect(result.stdout.toString('utf-8').endsWith('STDOUT_TAIL')).toBe(true);
    expect(Buffer.byteLength(result.stderr)).toBe(512 * 1024);
    expect(result.stderr.endsWith('STDERR_TAIL')).toBe(true);
  });
});

describe('EXR/TGA (oiiotool)', () => {
  it('generates PNG thumbnail artifact for EXR via oiiotool', async () => {
    process.env['SERPENT_OIIO_PATH'] = '/fake/oiiotool';
    const root = temporaryRoot();
    const capturedSpawnArgs: Array<{ command: string; args: string[] }> = [];
    const service = new LibraryService({
      spawnFn: async (command, args) => {
        capturedSpawnArgs.push({ command, args });
        // Write the output PNG
        const outPath = args[args.length - 1];
        if (outPath && outPath.endsWith('.png')) {
          mkdirSync(path.dirname(outPath), { recursive: true });
          writeFileSync(outPath, Buffer.from('fake-png-data'));
        }
        return { stdout: Buffer.alloc(0), stderr: '', exitCode: 0 };
      },
    });
    const created = service.createLibrary({
      displayName: 'EXRThumb',
      selectedParentPath: root,
    });

    const sourcePath = path.join(root, 'render.exr');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, sourcePath);

    const assets = service.listAssets({
      libraryId: created.libraryId,
      recursive: true,
    });
    const result = (await service.generateThumbnail({
      libraryId: created.libraryId,
      assetId: assets[0]!.assetId,
    }))!;
    expect(result.artifactId).toBeTruthy();
    expect(result.artifactId).not.toBe('');

    // Verify thumbnail artifact
    const db = assertDb(created.libraryPath);
    const thumbRow = db
      .prepare(
        "SELECT kind, status, mime_type, generator_version FROM revision_artifacts WHERE kind = 'thumbnail'",
      )
      .get() as {
        kind: string;
        status: string;
        mime_type: string;
        generator_version: string;
      } | undefined;
    expect(thumbRow).toBeDefined();
    expect(thumbRow!.kind).toBe('thumbnail');
    expect(thumbRow!.status).toBe('ready');
    expect(thumbRow!.mime_type).toBe('image/png');
    expect(thumbRow!.generator_version).toContain('oiio@');

    // Verify oiiotool args
    const assetPath = service.resolveAssetPath(created.libraryId, assets[0]!.assetId);
    const oiioCall = capturedSpawnArgs.find(
      (c) => c.command === '/fake/oiiotool' && c.args.includes(assetPath) && c.args.includes('--colorconfig'),
    );
    expect(oiioCall).toBeDefined();
    expect(oiioCall!.args).toContain('--colorconfig');
    expect(oiioCall!.args).toContain('ocio://studio-config-v4.0.0_aces-v2.0_ocio-v2.5');
    expect(oiioCall!.args).toContain('--iscolorspace');
    expect(oiioCall!.args).toContain('scene_linear');
    expect(oiioCall!.args).toContain('--mulc');
    expect(oiioCall!.args).toContain('1,1,1,1');
    expect(oiioCall!.args).toContain('--ociodisplay:from=scene_linear:unpremult=1');
    const displayIndex = oiioCall!.args.indexOf('--ociodisplay:from=scene_linear:unpremult=1');
    expect(oiioCall!.args.slice(displayIndex + 1, displayIndex + 3)).toEqual(['', '']);
    expect(oiioCall!.args).toContain('--fit');
    expect(oiioCall!.args).toContain('512x512');
    expect(oiioCall!.args).toContain('-o');
    // Check that the input path is the resolved asset path (inside the library)
    expect(oiioCall!.args).toContain(assetPath);

    db.close();
    service.closeAll();
  });

  it('lists EXR parts and regenerates the selected part for the viewer', async () => {
    process.env['SERPENT_OIIO_PATH'] = '/fake/oiiotool';
    const root = temporaryRoot();
    const invocations: string[][] = [];
    const service = new LibraryService({
      spawnFn: async (_command, args) => {
        invocations.push(args);
        if (args.includes('--info')) {
          return {
            stdout: Buffer.from([
              ' subimage  0: 64 x 48, 3 channel, float openexr',
              '    name: "beauty"',
              ' subimage  1: 64 x 48, 3 channel, float openexr',
              '    name: "depth"',
              '',
            ].join('\n')),
            stderr: '',
            exitCode: 0,
          };
        }
        const outputPath = args.at(-1);
        if (outputPath?.endsWith('.png')) {
          mkdirSync(path.dirname(outputPath), { recursive: true });
          writeFileSync(outputPath, Buffer.from('fake-png-data'));
        }
        return { stdout: Buffer.alloc(0), stderr: '', exitCode: 0 };
      },
    });
    const created = service.createLibrary({ displayName: 'EXRParts', selectedParentPath: root });
    const sourcePath = path.join(root, 'layers.exr');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;

    await service.generateThumbnail({ libraryId: created.libraryId, assetId: asset.assetId });
    await expect(service.resolvePreviewArtifact(created.libraryId, asset.assetId, 1))
      .resolves.toMatchObject({
        mediaType: 'image',
        status: 'ready',
        selectedExrPlane: 1,
        exrPlanes: [
          { index: 0, label: 'Part 0: beauty' },
          { index: 1, label: 'Part 1: depth' },
        ],
      });
    const partOneDecode = invocations.find((args) =>
      args.includes('--subimage') && args[args.indexOf('--subimage') + 1] === '1',
    );
    expect(partOneDecode).toBeDefined();
    const db = assertDb(created.libraryPath);
    expect(db.prepare(
      "SELECT generator_version FROM revision_artifacts WHERE kind = 'thumbnail' AND invalidated_at IS NULL",
    ).get()).toMatchObject({ generator_version: expect.stringContaining('subimage=1') });
    db.close();
    service.closeAll();
  });

  it('routes every OIIO-backed image and RAW format through a derived PNG', async () => {
    process.env['SERPENT_OIIO_PATH'] = '/fake/oiiotool';
    const root = temporaryRoot();
    const invocations: string[][] = [];
    const service = new LibraryService({
      spawnFn: async (_command, args) => {
        invocations.push(args);
        const outputPath = args.at(-1);
        if (outputPath?.endsWith('.png')) {
          mkdirSync(path.dirname(outputPath), { recursive: true });
          writeFileSync(outputPath, Buffer.from('fake-png-data'));
        }
        return { stdout: Buffer.alloc(0), stderr: '', exitCode: 0 };
      },
    });
    const created = service.createLibrary({ displayName: 'OiioFormatMatrix', selectedParentPath: root });
    const extensions = [
      'bmp', 'ico', 'psd', 'exr', 'tga', 'dng', 'cr2', 'cr3', 'nef', 'arw', 'raf', 'orf', 'rw2', 'raw',
    ];
    for (const extension of extensions) {
      const sourcePath = path.join(root, `sample.${extension}`);
      writeFileSync(sourcePath, Buffer.alloc(4096, 0));
      importNoConflict(service, created.libraryId, sourcePath);
    }

    const assets = service.listAssets({ libraryId: created.libraryId, recursive: true });
    expect(assets).toHaveLength(extensions.length);
    for (const asset of assets) {
      const result = (await service.generateThumbnail({
        libraryId: created.libraryId,
        assetId: asset.assetId,
      }))!;
      expect(result.artifactId).toBeTruthy();
      expect(service.getCurrentArtifact(created.libraryId, asset.assetId, 'thumbnail'))
        .toMatchObject({ status: 'ready', mimeType: 'image/png' });
    }
    expect(invocations.filter((args) => args.includes('--colorconfig')))
      .toHaveLength(5);
    const rawInvocation = invocations.find((args) =>
      args.some((argument) => argument.toLowerCase().endsWith('.arw')),
    );
    expect(rawInvocation).toBeDefined();
    expect(rawInvocation).not.toContain('--colorconfig');
    expect(rawInvocation).not.toContain('--ociodisplay:from=scene_linear:unpremult=1');
    service.closeAll();
  });

  it('uses the OCIO display-transform path for TGA assets', async () => {
    process.env['SERPENT_OIIO_PATH'] = '/fake/oiiotool';
    const root = temporaryRoot();
    const capturedSpawnArgs: string[][] = [];
    const service = new LibraryService({
      spawnFn: async (_command, args) => {
        capturedSpawnArgs.push(args);
        const outputPath = args[args.length - 1];
        if (outputPath?.endsWith('.png')) {
          mkdirSync(path.dirname(outputPath), { recursive: true });
          writeFileSync(outputPath, Buffer.from('fake-png-data'));
        }
        return { stdout: Buffer.alloc(0), stderr: '', exitCode: 0 };
      },
    });
    const created = service.createLibrary({
      displayName: 'TGAThumb',
      selectedParentPath: root,
    });
    const sourcePath = path.join(root, 'paint.tga');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;

    await service.generateThumbnail({ libraryId: created.libraryId, assetId: asset.assetId });

    const invocation = capturedSpawnArgs.find((args) => args.includes(
      service.resolveAssetPath(created.libraryId, asset.assetId),
    ) && args.includes('--colorconfig'));
    expect(invocation).toEqual(expect.arrayContaining([
      '--colorconfig',
      'ocio://studio-config-v4.0.0_aces-v2.0_ocio-v2.5',
      '--ociodisplay:from=scene_linear:unpremult=1',
      '',
      '1,1,1,1',
    ]));
    service.closeAll();
  });

  it('uses the RAW default sRGB route and persists normalized camera metadata', async () => {
    process.env['SERPENT_OIIO_PATH'] = '/fake/oiiotool';
    const root = temporaryRoot();
    const invocations: string[][] = [];
    const service = new LibraryService({
      rawImageMetadataParser: {
        parse: async (_input, options) => {
          expect(options).toMatchObject({ tiff: true, exif: true, iptc: true, xmp: true });
          return {
            Make: 'Sony',
            Model: 'ILCE-7RM3',
            Artist: 'kanghong zhao',
            ExifImageWidth: 5184,
            ExifImageHeight: 3464,
            ISO: 800,
            FNumber: 3.5,
            ExposureTime: 0.01,
            ExposureProgram: 3,
            MeteringMode: 5,
            Flash: 0,
            FocalLength: 56,
          };
        },
      },
      spawnFn: async (_command, args) => {
        invocations.push(args);
        const outputPath = args.at(-1);
        if (outputPath?.endsWith('.png')) {
          mkdirSync(path.dirname(outputPath), { recursive: true });
          writeFileSync(outputPath, Buffer.from('fake-png-data'));
        }
        return { stdout: Buffer.alloc(0), stderr: '', exitCode: 0 };
      },
    });
    const created = service.createLibrary({ displayName: 'RawMetadata', selectedParentPath: root });
    const sourcePath = path.join(root, 'photo.ARW');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;

    const result = await service.generateThumbnail({
      libraryId: created.libraryId,
      assetId: asset.assetId,
    });

    expect(result?.artifactId).toBeTruthy();
    const rawInvocation = invocations.find((args) =>
      args.some((argument) => argument.toLowerCase().endsWith('.arw')),
    );
    expect(rawInvocation).toBeDefined();
    expect(rawInvocation).not.toContain('--colorconfig');
    expect(rawInvocation).not.toContain('--ociodisplay:from=scene_linear:unpremult=1');

    const db = assertDb(created.libraryPath);
    const metadataRow = db.prepare(
      `SELECT file_path, width, height, generator_version
         FROM revision_artifacts
        WHERE kind = 'extracted_metadata'
          AND status = 'ready'
          AND invalidated_at IS NULL`,
    ).get() as {
      file_path: string;
      width: number;
      height: number;
      generator_version: string;
    } | undefined;
    expect(metadataRow).toMatchObject({
      width: 5184,
      height: 3464,
      generator_version: 'exifr@7.1.3;embedded-image-metadata-v2',
    });
    const metadataPath = path.join(
      created.libraryPath,
      '.serpent',
      'artifacts',
      metadataRow!.file_path,
    );
    expect(JSON.parse(require('node:fs').readFileSync(metadataPath, 'utf-8'))).toMatchObject({
      cameraMake: 'Sony',
      cameraModel: 'ILCE-7RM3',
      author: 'kanghong zhao',
      iso: 800,
      exposureTime: 0.01,
    });
    expect(service.getExtractedMetadata({
      libraryId: created.libraryId,
      assetId: asset.assetId,
    })).toMatchObject({
      status: 'ready',
      metadata: {
        width: 5184,
        height: 3464,
        cameraMake: 'Sony',
        cameraModel: 'ILCE-7RM3',
        iso: 800,
      },
    });
    db.close();
    service.closeAll();
  });

  it('extracts common image embedded metadata through the secondary queue', async () => {
    const root = temporaryRoot();
    const service = new LibraryService({
      rawImageMetadataParser: {
        parse: async () => ({
          Title: 'Reference board',
          Description: 'Fixture image',
          GPSLatitude: [30, 15, 0],
          GPSLatitudeRef: 'S',
          GPSLongitude: [120, 30, 0],
          GPSLongitudeRef: 'E',
        }),
      },
    });
    const created = service.createLibrary({ displayName: 'ImageMetadata', selectedParentPath: root });
    const sourcePath = path.join(root, 'reference.png');
    writeFileSync(sourcePath, VALID_1X1_PNG);
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;

    service.enqueueThumbnailJobs(created.libraryId, { assetIds: [asset.assetId] });
    await service.processThumbnailQueue(created.libraryId);

    expect(service.getExtractedMetadata({
      libraryId: created.libraryId,
      assetId: asset.assetId,
    })).toMatchObject({
      status: 'ready',
      metadata: {
        title: 'Reference board',
        description: 'Fixture image',
        gpsLatitude: -30.25,
        gpsLongitude: 120.5,
      },
    });
    expect(service.searchAssets({
      libraryId: created.libraryId,
      query: { clauses: [{ field: 'metadata_text', values: ['Reference board'], exclude: false }] },
    }).total).toBe(1);
    service.closeAll();
  });

  it('stores the image header when EXIF dimensions are a zero stub', async () => {
    const root = temporaryRoot();
    const service = new LibraryService({
      rawImageMetadataParser: {
        parse: async () => ({
          ImageWidth: 0,
          ImageHeight: 0,
          Orientation: 0,
          Make: 'Stub',
        }),
      },
    });
    const created = service.createLibrary({ displayName: 'ZeroExif', selectedParentPath: root });
    const sourcePath = path.join(root, 'reference.png');
    writeFileSync(sourcePath, VALID_1X1_PNG);
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;

    service.enqueueThumbnailJobs(created.libraryId, { assetIds: [asset.assetId] });
    await service.processThumbnailQueue(created.libraryId);

    const db = assertDb(created.libraryPath);
    const metadataRow = db.prepare(
      `SELECT file_path, width, height
         FROM revision_artifacts
        WHERE kind = 'extracted_metadata'
          AND status = 'ready'
          AND invalidated_at IS NULL`,
    ).get() as { file_path: string; width: number; height: number };
    expect(metadataRow).toMatchObject({ width: 1, height: 1 });
    expect(JSON.parse(require('node:fs').readFileSync(
      path.join(created.libraryPath, '.serpent', 'artifacts', metadataRow.file_path),
      'utf-8',
    ))).toMatchObject({
      width: 1,
      height: 1,
      orientation: null,
      cameraMake: 'Stub',
    });

    db.prepare(
      `UPDATE revision_artifacts
          SET width = 0, height = 0
        WHERE kind = 'extracted_metadata'
          AND invalidated_at IS NULL`,
    ).run();
    db.prepare(
      `UPDATE jobs
          SET status = 'succeeded'
        WHERE kind = 'extract_metadata'`,
    ).run();
    db.close();

    const brokenLayout = service.searchAssets({
      libraryId: created.libraryId,
      layoutOnly: true,
    });
    expect(brokenLayout.layout?.every((entry) => entry.width !== 0 && entry.height !== 0)).toBe(true);

    service.enqueueThumbnailJobs(created.libraryId, { assetIds: [asset.assetId] });
    await service.processThumbnailQueue(created.libraryId);
    const repaired = assertDb(created.libraryPath);
    expect(repaired.prepare(
      `SELECT width, height
         FROM revision_artifacts
        WHERE kind = 'extracted_metadata'
          AND status = 'ready'
          AND invalidated_at IS NULL`,
    ).get()).toMatchObject({ width: 1, height: 1 });
    repaired.close();
    service.closeAll();
  });

  it.each([1, 2, 3, 4, 5, 6, 7, 8])('orients embedded RAW thumbnails from outer TIFF orientation %i', async (orientation) => {
    const root = temporaryRoot();
    const service = new LibraryService({ rawImageMetadataParser: { parse: async () => ({
      ExifImageWidth: 64, ExifImageHeight: 32, Orientation: orientation,
    }) } });
    try {
      const library = service.createLibrary({ displayName: 'OrientationFixture', selectedParentPath: root });
      const pixels = Buffer.alloc(64 * 32 * 3);
      for (let y = 0; y < 32; y++) for (let x = 0; x < 64; x++) {
        const offset = (y * 64 + x) * 3;
        pixels[offset] = x < 32 ? 220 : 30;
        pixels[offset + 1] = y < 16 ? 210 : 20;
        pixels[offset + 2] = 60;
      }
      const jpeg = await sharp(pixels, { raw: { width: 64, height: 32, channels: 3 } }).jpeg().toBuffer();
      const source = path.join(root, 'orientation.ARW');
      writeFileSync(source, buildRawWithEmbeddedJpeg(jpeg, orientation));
      importNoConflict(service, library.libraryId, source);
      const asset = service.listAssets({ libraryId: library.libraryId, recursive: true })[0]!;
      await service.generateThumbnail({ libraryId: library.libraryId, assetId: asset.assetId });
      const artifact = service.getCurrentArtifact(library.libraryId, asset.assetId, 'thumbnail')!;
      expect(artifact).toMatchObject({ width: orientation >= 5 ? 32 : 64, height: orientation >= 5 ? 64 : 32 });
      expect(service.getCurrentArtifact(library.libraryId, asset.assetId, 'extracted_metadata'))
        .toMatchObject({ width: orientation >= 5 ? 32 : 64, height: orientation >= 5 ? 64 : 32 });
      const actual = await sharp(path.join(library.libraryPath, '.serpent', 'artifacts', artifact.filePath)).raw().toBuffer({ resolveWithObject: true });
      const tagged = await sharp(jpeg).withMetadata({ orientation }).jpeg().toBuffer();
      const expected = await sharp(tagged).rotate().raw().toBuffer({ resolveWithObject: true });
      expect(actual.info.width).toBe(expected.info.width);
      expect(actual.info.height).toBe(expected.info.height);
      // Interior quadrant samples verify mirrors as well as portrait dimensions.
      for (const y of [8, actual.info.height - 9]) for (const x of [8, actual.info.width - 9]) {
        for (let c = 0; c < 3; c++) {
          const index = (y * actual.info.width + x) * 3 + c;
          expect(Math.abs(actual.data[index]! - expected.data[index]!)).toBeLessThan(18);
        }
      }
    } finally { service.closeAll(); }
  });

  it('keeps an already oriented camera JPEG upright and refreshes old RAW thumbnail generators', async () => {
    const root = temporaryRoot();
    const service = new LibraryService({ rawImageMetadataParser: { parse: async () => ({
      ExifImageWidth: 64, ExifImageHeight: 32, Orientation: 6,
    }) } });
    try {
      const library = service.createLibrary({ displayName: 'UprightFixture', selectedParentPath: root });
      const jpeg = await sharp({ create: { width: 32, height: 64, channels: 3, background: 'red' } })
        .withMetadata({ orientation: 1 }).jpeg().toBuffer();
      const source = path.join(root, 'upright.ARW');
      writeFileSync(source, buildRawWithEmbeddedJpeg(jpeg, 6));
      importNoConflict(service, library.libraryId, source);
      const asset = service.listAssets({ libraryId: library.libraryId, recursive: true })[0]!;
      await service.generateThumbnail({ libraryId: library.libraryId, assetId: asset.assetId });
      const artifact = service.getCurrentArtifact(library.libraryId, asset.assetId, 'thumbnail')!;
      const output = await sharp(path.join(library.libraryPath, '.serpent', 'artifacts', artifact.filePath)).metadata();
      expect(output).toMatchObject({ width: 32, height: 64 });
      expect(output.orientation).toBeUndefined();
      const db = assertDb(library.libraryPath);
      db.prepare("UPDATE revision_artifacts SET generator_version = 'raw-embedded-jpeg@1' WHERE artifact_id = ?").run(artifact.artifactId);
      db.close();
      expect(service.enqueueThumbnailJobs(library.libraryId, { assetIds: [asset.assetId] })).toBeGreaterThan(0);
      await service.processThumbnailQueue(library.libraryId);
      expect(service.getCurrentArtifact(library.libraryId, asset.assetId, 'thumbnail'))
        .toMatchObject({ status: 'ready', generatorVersion: expect.stringContaining('raw-embedded-jpeg@2') });
    } finally { service.closeAll(); }
  });

  it('uses the embedded RAW JPEG for the card and matches the full viewer to its tones', async () => {
    process.env['SERPENT_OIIO_PATH'] = '/fake/oiiotool';
    const root = temporaryRoot();
    const invocations: string[][] = [];
    const service = new LibraryService({
      rawImageMetadataParser: {
        parse: async () => ({
          Make: 'Sony',
          Model: 'ILCE-7RM3',
          ExifImageWidth: 6000,
          ExifImageHeight: 4000,
        }),
      },
      spawnFn: async (_command, args) => {
        invocations.push(args);
        if (args.includes('--rangecheck')) {
          const counts = Array.from({ length: 64 }, (_, index) =>
            `0 < 0\n0 > 1\n${(index + 1) / 64 >= 0.2 ? 100 : 0} within range`,
          ).join('\n');
          return { stdout: Buffer.from(counts), stderr: '', exitCode: 0 };
        }
        const outputPath = args.at(-1);
        if (outputPath?.endsWith('.jpg')) {
          mkdirSync(path.dirname(outputPath), { recursive: true });
          writeFileSync(outputPath, Buffer.from('fake-image-data'));
        }
        return { stdout: Buffer.alloc(0), stderr: '', exitCode: 0 };
      },
    });
    const created = service.createLibrary({ displayName: 'RawEmbedded', selectedParentPath: root });
    const sourcePath = path.join(root, 'embedded.ARW');
    const embeddedJpeg = await sharp({
      create: { width: 1, height: 1, channels: 3, background: { r: 90, g: 70, b: 55 } },
    }).jpeg().toBuffer();
    writeFileSync(sourcePath, buildRawWithEmbeddedJpeg(embeddedJpeg));
    expect(extractRawEmbeddedJpegThumbnail(sourcePath)).toEqual(embeddedJpeg);
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;

    const result = await service.generateThumbnail({
      libraryId: created.libraryId,
      assetId: asset.assetId,
    });

    expect(result?.artifactId).toBeTruthy();
    expect(invocations.filter((args) =>
      args.some((argument) => argument.toLowerCase().endsWith('.arw'))
      && !args.includes('--info'),
    )).toHaveLength(0);
    const artifact = service.getCurrentArtifact(created.libraryId, asset.assetId, 'thumbnail');
    expect(artifact).toMatchObject({
      status: 'ready',
      mimeType: 'image/jpeg',
      generatorVersion: expect.stringContaining('raw-embedded-jpeg@2'),
      width: 6000,
      height: 4000,
    });
    const artifactPath = path.join(
      created.libraryPath,
      '.serpent',
      'artifacts',
      artifact!.filePath,
    );
    const outputMetadata = await ((loadSharp() as unknown) as (input: string) => {
      metadata(): Promise<{ width?: number; height?: number }>;
    })(artifactPath).metadata();
    expect(outputMetadata).toMatchObject({ width: 1, height: 1 });

    const viewer = await service.resolvePreviewArtifact(created.libraryId, asset.assetId);
    expect(viewer).toMatchObject({ status: 'ready', mimeType: 'image/jpeg' });
    const probe = invocations.find((args) => args.includes('--rangecheck'));
    const fullDecode = invocations.find((args) => args.includes('--powc') && args.includes('-o'));
    expect(probe).toEqual(expect.arrayContaining(['raw:half_size', '1']));
    expect(probe?.filter((arg) => arg === '--rangecheck')).toHaveLength(64);
    expect(fullDecode).toEqual(expect.arrayContaining(['--compression', 'jpeg:95']));
    const gain = Number(fullDecode?.[fullDecode.indexOf('--mulc') + 1]);
    const power = Number(fullDecode?.[fullDecode.indexOf('--powc') + 1]);
    expect(gain).toBeGreaterThanOrEqual(0.5);
    expect(gain).toBeLessThanOrEqual(3);
    expect(power).toBeGreaterThanOrEqual(0.4);
    expect(power).toBeLessThanOrEqual(2);
    service.closeAll();
  });

  it('keeps queued RAW card generation independent from EXIF metadata extraction', async () => {
    const root = temporaryRoot();
    let metadataStarted!: () => void;
    const metadataStartedPromise = new Promise<void>((resolve) => {
      metadataStarted = resolve;
    });
    let releaseMetadata!: () => void;
    const metadataGate = new Promise<void>((resolve) => {
      releaseMetadata = resolve;
    });
    let parserCalls = 0;
    const service = new LibraryService({
      rawImageMetadataParser: {
        parse: async () => {
          parserCalls += 1;
          metadataStarted();
          await metadataGate;
          return {
            Make: 'Sony',
            Model: 'ILCE-7RM3',
            ExifImageWidth: 6000,
            ExifImageHeight: 4000,
          };
        },
      },
    });
    const created = service.createLibrary({ displayName: 'RawQueueLanes', selectedParentPath: root });
    const sourcePath = path.join(root, 'queued.ARW');
    const embeddedJpeg = await ((loadSharp() as unknown) as (input: Buffer) => {
      jpeg(options?: { quality?: number }): { toBuffer(): Promise<Buffer> };
    })(VALID_1X1_PNG).jpeg().toBuffer();
    writeFileSync(sourcePath, buildRawWithEmbeddedJpeg(embeddedJpeg));
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;

    // The return count is generate_thumbnail rows. Metadata is queued beside
    // the card and is asserted through the job list.
    expect(service.enqueueThumbnailJobs(created.libraryId)).toBe(1);
    expect(service.listMediaJobs(created.libraryId).jobs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ assetId: asset.assetId, kind: 'generate_thumbnail', status: 'queued' }),
        expect.objectContaining({ assetId: asset.assetId, kind: 'extract_metadata', status: 'queued' }),
      ]),
    );

    await service.processThumbnailQueue(created.libraryId, {
      maxJobs: 1,
      jobKinds: ['generate_thumbnail'],
    });
    expect(parserCalls).toBe(0);
    expect(service.getCurrentArtifact(created.libraryId, asset.assetId, 'thumbnail'))
      .toMatchObject({ status: 'ready', mimeType: 'image/jpeg' });

    const metadataProcessing = service.processThumbnailQueue(created.libraryId, {
      maxJobs: 1,
      jobKinds: ['extract_metadata'],
    });
    await metadataStartedPromise;
    expect(parserCalls).toBe(1);
    // The slow Inspector parser must not hold back the already-published card.
    expect(service.getCurrentArtifact(created.libraryId, asset.assetId, 'thumbnail'))
      .toMatchObject({ status: 'ready' });
    releaseMetadata();
    await metadataProcessing;

    expect(service.getCurrentArtifact(created.libraryId, asset.assetId, 'extracted_metadata'))
      .toMatchObject({ status: 'ready' });
    expect(service.enqueueThumbnailJobs(created.libraryId)).toBe(0);
    service.closeAll();
  });

  it('distinguishes header-only RAW dimensions from complete Inspector metadata', async () => {
    const root = temporaryRoot();
    const service = new LibraryService({
      rawImageMetadataParser: {
        parse: async () => ({
          Make: 'Nikon',
          Model: 'Z 8',
          ExifImageWidth: 8256,
          ExifImageHeight: 5504,
        }),
      },
    });
    const created = service.createLibrary({ displayName: 'RawMetadataCompleteness', selectedParentPath: root });
    const sourcePath = path.join(root, 'header-only.NEF');
    writeFileSync(sourcePath, buildClassicTiffDimensions(8256, 5504));
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;

    const headerArtifactId = randomUUID();
    const headerArtifactFile = `${headerArtifactId}.json`;
    const artifactsPath = path.join(created.libraryPath, '.serpent', 'artifacts');
    mkdirSync(artifactsPath, { recursive: true });
    writeFileSync(
      path.join(artifactsPath, headerArtifactFile),
      JSON.stringify({ width: 8256, height: 5504 }),
      'utf-8',
    );
    const db = assertDb(created.libraryPath);
    db.prepare(
      `INSERT INTO revision_artifacts
         (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
          width, height, generator_version, status, generated_at)
       VALUES (?, ?, 'extracted_metadata', 'application/json', ?, ?, ?, ?, ?, 'ready', ?)`,
    ).run(
      headerArtifactId,
      asset.currentRevisionId,
      Buffer.byteLength(JSON.stringify({ width: 8256, height: 5504 })),
      headerArtifactFile,
      8256,
      5504,
      'image-header@test',
      new Date().toISOString(),
    );
    db.close();
    expect(service.getExtractedMetadata({
      libraryId: created.libraryId,
      assetId: asset.assetId,
    })).toMatchObject({
      status: 'ready',
      metadataCompleteness: 'header-only',
      metadata: { width: 8256, height: 5504 },
    });

    expect(service.enqueueThumbnailJobs(created.libraryId)).toBe(1);
    await service.processThumbnailQueue(created.libraryId, {
      maxJobs: 1,
      jobKinds: ['extract_metadata'],
    });
    expect(service.getExtractedMetadata({
      libraryId: created.libraryId,
      assetId: asset.assetId,
    })).toMatchObject({
      status: 'ready',
      metadataCompleteness: 'complete',
      metadata: {
        width: 8256,
        height: 5504,
        cameraMake: 'Nikon',
        cameraModel: 'Z 8',
      },
    });
    service.closeAll();
  });

  it('drains RAW metadata beyond the first bounded admission batch', async () => {
    const root = temporaryRoot();
    const embeddedJpeg = await ((loadSharp() as unknown) as (input: Buffer) => {
      jpeg(options?: { quality?: number }): { toBuffer(): Promise<Buffer> };
    })(VALID_1X1_PNG).jpeg().toBuffer();
    const service = new LibraryService({
      rawImageMetadataParser: {
        parse: async () => ({
          Make: 'Sony',
          Model: 'ILCE-7RM3',
          ExifImageWidth: 6000,
          ExifImageHeight: 4000,
        }),
      },
    });
    const created = service.createLibrary({ displayName: 'RawMetadataBackfill', selectedParentPath: root });
    for (let index = 0; index < 60; index += 1) {
      writeFileSync(
        path.join(root, `camera-${String(index).padStart(2, '0')}.ARW`),
        buildRawWithEmbeddedJpeg(embeddedJpeg),
      );
      importNoConflict(
        service,
        created.libraryId,
        path.join(root, `camera-${String(index).padStart(2, '0')}.ARW`),
      );
    }
    const assets = service.listAssets({ libraryId: created.libraryId, recursive: true });
    expect(assets).toHaveLength(60);

    service.enqueueThumbnailJobs(created.libraryId, { limit: 50 });
    expect(service.listMediaJobs(created.libraryId).jobs.filter(
      (job) => job.kind === 'extract_metadata',
    )).toHaveLength(50);
    // The background backfill must not scan/admit another batch while its
    // bounded metadata lane is already full.
    expect(service.enqueueRawImageMetadataBackfill(created.libraryId, 50)).toEqual({
      admitted: 0,
      probed: 0,
      budgetCapped: true,
    });
    expect(service.listMediaJobs(created.libraryId).jobs.filter(
      (job) => job.kind === 'extract_metadata',
    )).toHaveLength(50);
    await service.processThumbnailQueue(created.libraryId, {
      maxJobs: 100,
      jobKinds: ['extract_metadata'],
    });

    expect(service.enqueueRawImageMetadataBackfill(created.libraryId, 50)).toEqual({
      admitted: 10,
      probed: 10,
      budgetCapped: false,
    });
    await service.processThumbnailQueue(created.libraryId, {
      maxJobs: 100,
      jobKinds: ['extract_metadata'],
    });
    expect(assets.every((asset) => service.getExtractedMetadata({
      libraryId: created.libraryId,
      assetId: asset.assetId,
    }).metadataCompleteness === 'complete')).toBe(true);
    expect(service.enqueueRawImageMetadataBackfill(created.libraryId, 50)).toEqual({
      admitted: 0,
      probed: 0,
      budgetCapped: false,
    });
    service.closeAll();
  });

  it('retries transient RAW metadata extraction failures after backoff', async () => {
    const root = temporaryRoot();
    let parserCalls = 0;
    const service = new LibraryService({
      rawImageMetadataParser: {
        parse: async () => {
          parserCalls += 1;
          if (parserCalls === 1) throw new Error('temporary metadata I/O failure');
          return { Make: 'Canon', Model: 'EOS R5', ExifImageWidth: 8192, ExifImageHeight: 5464 };
        },
      },
    });
    const created = service.createLibrary({ displayName: 'RawMetadataRetry', selectedParentPath: root });
    const sourcePath = path.join(root, 'retry.CR3');
    writeFileSync(sourcePath, Buffer.from('camera-raw-placeholder'));
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;

    service.enqueueThumbnailJobs(created.libraryId);
    await service.processThumbnailQueue(created.libraryId, {
      maxJobs: 1,
      jobKinds: ['extract_metadata'],
    });
    const failedJob = service.listMediaJobs(created.libraryId).jobs.find(
      (job) => job.kind === 'extract_metadata',
    )!;
    expect(failedJob).toMatchObject({
      status: 'failed',
      errorCode: 'RAW_METADATA_EXTRACTION_FAILED',
      attemptCount: 1,
    });
    expect(service.enqueueRawImageMetadataBackfill(created.libraryId)).toEqual({
      admitted: 0,
      probed: 0,
      budgetCapped: false,
    });

    const db = assertDb(created.libraryPath);
    db.prepare('UPDATE jobs SET updated_at = ? WHERE job_id = ?')
      .run(new Date(Date.now() - 31_000).toISOString(), failedJob.jobId);
    db.close();
    // Serpent-288cd9: due RAW retries are admitted by the idle-only requeue
    // path, not by the exhausted catalog cursor.
    expect(service.requeueRawImageMetadataBackfillRetries(created.libraryId)).toBe(1);
    await service.processThumbnailQueue(created.libraryId, {
      maxJobs: 1,
      jobKinds: ['extract_metadata'],
    });
    expect(parserCalls).toBe(2);
    expect(service.getExtractedMetadata({
      libraryId: created.libraryId,
      assetId: asset.assetId,
    })).toMatchObject({
      status: 'ready',
      metadataCompleteness: 'complete',
      metadata: { cameraMake: 'Canon', cameraModel: 'EOS R5' },
    });
    service.closeAll();
  });

  it('returns promptly when a queued RAW metadata parser is cancelled', async () => {
    const root = temporaryRoot();
    let metadataStarted!: () => void;
    const metadataStartedPromise = new Promise<void>((resolve) => {
      metadataStarted = resolve;
    });
    let releaseParser!: () => void;
    const parserGate = new Promise<void>((resolve) => {
      releaseParser = resolve;
    });
    const service = new LibraryService({
      rawImageMetadataParser: {
        parse: async () => {
          metadataStarted();
          await parserGate;
          return { Make: 'Fujifilm', Model: 'GFX', ExifImageWidth: 8256, ExifImageHeight: 5504 };
        },
      },
    });
    const created = service.createLibrary({ displayName: 'RawMetadataCancel', selectedParentPath: root });
    const sourcePath = path.join(root, 'cancel.RAF');
    writeFileSync(sourcePath, Buffer.from('camera-raw-placeholder'));
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;
    service.enqueueThumbnailJobs(created.libraryId);
    const controller = new AbortController();
    const processing = service.processThumbnailQueue(created.libraryId, {
      maxJobs: 1,
      jobKinds: ['extract_metadata'],
      signal: controller.signal,
    });
    await metadataStartedPromise;
    const cancelledAt = performance.now();
    controller.abort();
    await processing;
    expect(performance.now() - cancelledAt).toBeLessThan(1_000);
    expect(service.listMediaJobs(created.libraryId).jobs.find(
      (job) => job.kind === 'extract_metadata',
    )).toMatchObject({ status: 'queued' });
    expect(service.getCurrentArtifact(created.libraryId, asset.assetId, 'extracted_metadata'))
      .toBeNull();
    releaseParser();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(service.getCurrentArtifact(created.libraryId, asset.assetId, 'extracted_metadata'))
      .toBeNull();
    service.closeAll();
  });

  it('keeps a RAW thumbnail successful when EXIF metadata is unavailable', async () => {
    process.env['SERPENT_OIIO_PATH'] = '/fake/oiiotool';
    const root = temporaryRoot();
    const service = new LibraryService({
      rawImageMetadataParser: {
        parse: async () => ({}),
      },
      spawnFn: async (_command, args) => {
        const outputPath = args.at(-1);
        if (outputPath?.endsWith('.png')) {
          mkdirSync(path.dirname(outputPath), { recursive: true });
          writeFileSync(outputPath, Buffer.from('fake-png-data'));
        }
        return { stdout: Buffer.alloc(0), stderr: '', exitCode: 0 };
      },
    });
    const created = service.createLibrary({ displayName: 'RawNoMetadata', selectedParentPath: root });
    const sourcePath = path.join(root, 'without-exif.ARW');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;

    await expect(service.generateThumbnail({
      libraryId: created.libraryId,
      assetId: asset.assetId,
    })).resolves.toMatchObject({ artifactId: expect.any(String) });
    expect(service.getCurrentArtifact(created.libraryId, asset.assetId, 'thumbnail'))
      .toMatchObject({ status: 'ready', mimeType: 'image/png' });
    expect(service.getExtractedMetadata({
      libraryId: created.libraryId,
      assetId: asset.assetId,
    })).toMatchObject({
      status: 'missing',
      metadata: null,
    });
    service.closeAll();
  });

  it('uses one full-size viewer image for concurrent RAW opens', async () => {
    process.env['SERPENT_OIIO_PATH'] = '/fake/oiiotool';
    const root = temporaryRoot();
    const invocations: string[][] = [];
    const service = new LibraryService({
      rawImageMetadataParser: { parse: async () => ({}) },
      spawnFn: async (_command, args) => {
        invocations.push(args);
        const outputPath = args.at(-1);
        if (outputPath?.endsWith('.png') || outputPath?.endsWith('.jpg')) {
          mkdirSync(path.dirname(outputPath), { recursive: true });
          writeFileSync(outputPath, Buffer.from('fake-image-data'));
        }
        return { stdout: Buffer.alloc(0), stderr: '', exitCode: 0 };
      },
    });
    const created = service.createLibrary({ displayName: 'RawViewer', selectedParentPath: root });
    const sourcePath = path.join(root, 'viewer.ARW');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;

    await service.generateThumbnail({ libraryId: created.libraryId, assetId: asset.assetId });
    const [first, second] = await Promise.all([
      service.resolvePreviewArtifact(created.libraryId, asset.assetId),
      service.resolvePreviewArtifact(created.libraryId, asset.assetId),
    ]);

    expect(first).toMatchObject({ mediaType: 'image', status: 'ready' });
    expect(second).toMatchObject({ mediaType: 'image', status: 'ready' });
    expect(first.artifactId).toBe(second.artifactId);
    const reopened = await service.resolvePreviewArtifact(created.libraryId, asset.assetId);
    expect(reopened.artifactId).toBe(first.artifactId);
    const viewerDecodes = invocations.filter((args) =>
      args.some((argument) => argument.toLowerCase().endsWith('.arw'))
      && !args.includes('--info'),
    );
    expect(viewerDecodes).toHaveLength(2);
    expect(viewerDecodes[0]).toContain('--fit');
    expect(viewerDecodes[0]).toContain('512x512');
    expect(viewerDecodes[0]).not.toContain('raw:auto_bright');
    expect(viewerDecodes[0]).not.toContain('raw:Demosaic');
    expect(viewerDecodes[1]).not.toContain('--fit');
    expect(viewerDecodes[1]).toEqual(expect.arrayContaining(['--compression', 'jpeg:95']));
    expect(viewerDecodes[1]).toEqual(expect.arrayContaining(['--iconfig', 'raw:auto_bright', '0']));
    expect(viewerDecodes[1]).toEqual(expect.arrayContaining(['--iconfig', 'raw:Demosaic', 'PPG']));
    expect(viewerDecodes[1]).not.toContain('--powc');
    expect(service.getCurrentArtifact(created.libraryId, asset.assetId, 'viewer_image'))
      .toMatchObject({ status: 'ready', mimeType: 'image/jpeg' });
    service.closeAll();
  });

  it.skipIf(!process.env['SERPENT_REAL_RAW_TEST_FILE'])(
    'decodes a real RAW into a reusable full-size JPEG viewer artifact',
    async () => {
      const sourcePath = process.env['SERPENT_REAL_RAW_TEST_FILE']!;
      const root = temporaryRoot();
      const service = new LibraryService({
        rawImageMetadataParser: { parse: async () => ({}) },
      });
      try {
        const created = service.createLibrary({ displayName: 'RawViewerReal', selectedParentPath: root });
        importNoConflict(service, created.libraryId, sourcePath);
        const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;
        await service.generateThumbnail({ libraryId: created.libraryId, assetId: asset.assetId });

        const first = await service.resolvePreviewArtifact(created.libraryId, asset.assetId);
        const viewer = service.getCurrentArtifact(created.libraryId, asset.assetId, 'viewer_image');
        expect(first).toMatchObject({ status: 'ready', mimeType: 'image/jpeg' });
        expect(viewer).toMatchObject({ status: 'ready', mimeType: 'image/jpeg' });
        expect(viewer!.filePath).toMatch(/\.jpg$/u);
        expect(viewer!.generatorVersion).toContain('raw-viewer-full-jpeg95-ppg-neutral-histogram1-srgb');
        const metadata = await sharp(
          service.getArtifactAbsolutePath(created.libraryId, viewer!.artifactId),
        ).metadata();
        expect(metadata).toMatchObject({ format: 'jpeg', channels: 3 });
        expect(Math.max(metadata.width!, metadata.height!)).toBeGreaterThan(4000);

        const card = service.getCurrentArtifact(created.libraryId, asset.assetId, 'thumbnail');
        expect(card).toMatchObject({ status: 'ready', mimeType: 'image/jpeg' });
        const [cardBitmap, viewerBitmap] = await Promise.all([
          sharp(service.getArtifactAbsolutePath(created.libraryId, card!.artifactId))
            .resize(128, 85, { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true }),
          sharp(service.getArtifactAbsolutePath(created.libraryId, viewer!.artifactId))
            .resize(128, 85, { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true }),
        ]);
        const cardCdf = rawViewerLuminanceCdf(cardBitmap.data, cardBitmap.info.channels)!;
        const viewerCdf = rawViewerLuminanceCdf(viewerBitmap.data, viewerBitmap.info.channels)!;
        const neutralCdf = rawViewerCdfFromProbe(execFileSync(
          resolveOiiotoolPath(), rawViewerProbeArgs(sourcePath), { encoding: 'utf8' },
        ))!;
        expect(rawViewerCdfDistance(cardCdf, viewerCdf)).toBeLessThan(0.06);
        expect(rawViewerCdfDistance(cardCdf, viewerCdf))
          .toBeLessThan(rawViewerCdfDistance(cardCdf, neutralCdf));

        const second = await service.resolvePreviewArtifact(created.libraryId, asset.assetId);
        expect(second.artifactId).toBe(first.artifactId);
      } finally {
        service.closeAll();
      }
    },
    90_000,
  );

  it('retries a stale failed RAW viewer artifact after the decoder is repaired', async () => {
    process.env['SERPENT_OIIO_PATH'] = '/fake/oiiotool';
    const root = temporaryRoot();
    const invocations: string[][] = [];
    const service = new LibraryService({
      spawnFn: async (_command, args) => {
        invocations.push(args);
        const outputPath = args.at(-1);
        if (outputPath?.endsWith('.png') || outputPath?.endsWith('.jpg')) {
          mkdirSync(path.dirname(outputPath), { recursive: true });
          writeFileSync(outputPath, Buffer.from('fake-image-data'));
        }
        return { stdout: Buffer.alloc(0), stderr: '', exitCode: 0 };
      },
    });
    const created = service.createLibrary({ displayName: 'RawViewerRepair', selectedParentPath: root });
    const sourcePath = path.join(root, 'repair.ARW');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;
    await service.generateThumbnail({ libraryId: created.libraryId, assetId: asset.assetId });

    const db = assertDb(created.libraryPath);
    const revisionId = db.prepare(
      'SELECT current_revision_id FROM assets WHERE asset_id = ?',
    ).get(asset.assetId) as { current_revision_id: string };
    db.prepare(
      `INSERT INTO revision_artifacts
         (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
          generator_version, status, error_code, generated_at)
       VALUES (?, ?, 'viewer_image', 'image/png', 0, ?, ?, 'failed', ?, ?)`,
    ).run(
      randomUUID(),
      revisionId.current_revision_id,
      'stale-failed-viewer.png',
      'oiio@3.1.12.0;raw-viewer-full;subimage=0',
      'OIIO_GENERATION_FAILED',
      new Date().toISOString(),
    );
    db.close();

    const preview = await service.resolvePreviewArtifact(created.libraryId, asset.assetId);
    expect(preview).toMatchObject({ mediaType: 'image', status: 'ready' });
    expect(service.getCurrentArtifact(created.libraryId, asset.assetId, 'viewer_image'))
      .toMatchObject({ status: 'ready', mimeType: 'image/jpeg' });
    expect(invocations.some((args) =>
      args.some((argument) => argument.toLowerCase().endsWith('.arw')) && !args.includes('--resize'),
    )).toBe(true);
    service.closeAll();
  });

  it('requeues stale RAW OIIO failures on the next retryable browse wave', async () => {
    process.env['SERPENT_OIIO_PATH'] = '/fake/oiiotool';
    const root = temporaryRoot();
    const failingService = new LibraryService({
      spawnFn: async () => ({
        stdout: Buffer.alloc(0),
        stderr: 'legacy RAW OCIO transform failure',
        exitCode: 7,
      }),
    });
    const created = failingService.createLibrary({
      displayName: 'RawLegacyRepair',
      selectedParentPath: root,
    });
    const sourcePath = path.join(root, 'legacy.ARW');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(failingService, created.libraryId, sourcePath);
    const asset = failingService.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;

    await expect(failingService.generateThumbnail({
      libraryId: created.libraryId,
      assetId: asset.assetId,
    })).rejects.toMatchObject({ reason: 'MEDIA_PROCESSING_FAILED' });
    failingService.closeAll();

    const db = assertDb(created.libraryPath);
    db.prepare(
      `UPDATE revision_artifacts
          SET error_code = 'OIIO_GENERATION_FAILED',
              generator_version = 'oiio@3.1.12.0;raw-default-srgb'
        WHERE revision_id = (
          SELECT current_revision_id FROM assets WHERE asset_id = ?
        )
          AND kind = 'thumbnail'
          AND status = 'failed'
          AND invalidated_at IS NULL`,
    ).run(asset.assetId);
    db.close();

    const invocations: string[][] = [];
    const repairedService = new LibraryService({
      spawnFn: async (_command, args) => {
        invocations.push(args);
        const outputPath = args.at(-1);
        if (outputPath?.endsWith('.png')) {
          mkdirSync(path.dirname(outputPath), { recursive: true });
          writeFileSync(outputPath, Buffer.from('fake-png-data'));
        }
        return { stdout: Buffer.alloc(0), stderr: '', exitCode: 0 };
      },
    });
    repairedService.openLibrary(created.libraryPath);
    expect(repairedService.enqueueThumbnailJobs(created.libraryId, {
      assetIds: [asset.assetId],
      limit: 1,
      retryFailed: true,
    })).toBeGreaterThan(0);
    expect(repairedService.listMediaJobs(created.libraryId).jobs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          assetId: asset.assetId,
          kind: 'generate_thumbnail',
          status: 'queued',
        }),
      ]),
    );
    await repairedService.processThumbnailQueue(created.libraryId);
    expect(repairedService.getCurrentArtifact(
      created.libraryId,
      asset.assetId,
      'thumbnail',
    )).toMatchObject({ status: 'ready', mimeType: 'image/png' });
    const rawInvocation = invocations.find((args) =>
      args.some((argument) => argument.toLowerCase().endsWith('.arw')),
    );
    expect(rawInvocation).toBeDefined();
    expect(rawInvocation).not.toContain('--colorconfig');
    repairedService.closeAll();
  });

  it('renders Nikon High Efficiency (HE/HE*) NEF thumbnails and viewer images from SubIFD previews without oiiotool and invalidates stale v0.4.0 caches', async () => {
    process.env['SERPENT_OIIO_PATH'] = '/fake/oiiotool';
    const root = temporaryRoot();
    const oiiotoolCalls: string[][] = [];
    const buildNikonHeNef = (smallJpeg: Buffer, fullJpeg: Buffer, nefCompression: 13 | 14): Buffer => {
      // Build a minimal TIFF container: IFD0 (SubIFDs -> [rawSubIfd, fullSubIfd, smallSubIfd], ExifIFD -> Nikon MakerNote NEFCompression=13|14)
      const le = true;
      const chunks: Buffer[] = [];
      let cursor = 0;
      const alloc = (size: number) => {
        const buf = Buffer.alloc(size);
        const offset = cursor;
        chunks.push(buf);
        cursor += size;
        return { buf, offset };
      };
      const setEntry = (table: Buffer, idx: number, tag: number, type: number, count: number, val: number) => {
        const off = 2 + idx * 12;
        table.writeUInt16LE(tag, off);
        table.writeUInt16LE(type, off + 2);
        table.writeUInt32LE(count, off + 4);
        if (count === 1 && type === 3) table.writeUInt16LE(val, off + 8);
        else table.writeUInt32LE(val, off + 8);
      };
      void le;

      const { buf: hdr } = alloc(8);
      hdr.write('II', 0, 'ascii');
      hdr.writeUInt16LE(42, 2);
      hdr.writeUInt32LE(8, 4);

      const { buf: ifd0 } = alloc(2 + 3 * 12 + 4);
      ifd0.writeUInt16LE(3, 0);
      ifd0.writeUInt32LE(0, ifd0.length - 4);

      // SubIFD 0: TicoRAW/JPEG-XS sensor stream (FF 10 FF 50)
      const { buf: rawStream, offset: rawOff } = alloc(8);
      Buffer.from([0xff, 0x10, 0xff, 0x50, 0x00, 0x00, 0x00, 0x01]).copy(rawStream, 0);
      const { buf: subRaw, offset: subRawOff } = alloc(2 + 4 * 12 + 4);
      subRaw.writeUInt16LE(4, 0);
      setEntry(subRaw, 0, 0x0103, 3, 1, 34892);
      setEntry(subRaw, 1, 0x0106, 3, 1, 32803);
      setEntry(subRaw, 2, 0x0111, 4, 1, rawOff);
      setEntry(subRaw, 3, 0x0117, 4, 1, rawStream.length);

      // SubIFD 1: full preview JPEG
      const { buf: fullBuf, offset: fullOff } = alloc(fullJpeg.length);
      fullJpeg.copy(fullBuf, 0);
      const { buf: subFull, offset: subFullOff } = alloc(2 + 3 * 12 + 4);
      subFull.writeUInt16LE(3, 0);
      setEntry(subFull, 0, 0x0103, 3, 1, 7);
      setEntry(subFull, 1, 0x0201, 4, 1, fullOff);
      setEntry(subFull, 2, 0x0202, 4, 1, fullJpeg.length);

      // SubIFD 2: card preview JPEG
      const { buf: smallBuf, offset: smallOff } = alloc(smallJpeg.length);
      smallJpeg.copy(smallBuf, 0);
      const { buf: subSmall, offset: subSmallOff } = alloc(2 + 3 * 12 + 4);
      subSmall.writeUInt16LE(3, 0);
      setEntry(subSmall, 0, 0x0103, 3, 1, 6);
      setEntry(subSmall, 1, 0x0201, 4, 1, smallOff);
      setEntry(subSmall, 2, 0x0202, 4, 1, smallJpeg.length);

      const { buf: subArray, offset: subArrayOff } = alloc(12);
      subArray.writeUInt32LE(subRawOff, 0);
      subArray.writeUInt32LE(subFullOff, 4);
      subArray.writeUInt32LE(subSmallOff, 8);

      // MakerNote with NEFCompression = 13 or 14
      const makerStart = cursor;
      const { buf: makerHdr } = alloc(18);
      makerHdr.write('Nikon\0', 0, 'ascii');
      makerHdr.write('II', 10, 'ascii');
      makerHdr.writeUInt16LE(42, 12);
      makerHdr.writeUInt32LE(8, 14);
      const { buf: makerIfd } = alloc(2 + 12 + 4);
      makerIfd.writeUInt16LE(1, 0);
      setEntry(makerIfd, 0, 0x0093, 3, 1, nefCompression);
      const makerLength = cursor - makerStart;

      const { buf: exifIfd, offset: exifOff } = alloc(2 + 12 + 4);
      exifIfd.writeUInt16LE(1, 0);
      setEntry(exifIfd, 0, 0x927c, 7, makerLength, makerStart);

      setEntry(ifd0, 0, 0x0112, 3, 1, 6); // Orientation 6 (90 CW)
      setEntry(ifd0, 1, 0x014a, 4, 3, subArrayOff);
      setEntry(ifd0, 2, 0x8769, 4, 1, exifOff);
      return Buffer.concat(chunks);
    };

    const smallJpeg = await sharp({
      create: { width: 80, height: 40, channels: 3, background: { r: 20, g: 120, b: 220 } },
    }).jpeg().toBuffer();
    const fullJpeg = await sharp({
      create: { width: 1200, height: 800, channels: 3, background: { r: 40, g: 180, b: 90 } },
    }).jpeg({ quality: 92 }).toBuffer();

    const service = new LibraryService({
      rawImageMetadataParser: {
        parse: async () => ({ Make: 'NIKON CORPORATION', Model: 'NIKON Z 8', ExifImageWidth: 8256, ExifImageHeight: 5504 }),
      },
      spawnFn: async (_command, args) => {
        oiiotoolCalls.push(args);
        const outputPath = args.at(-1);
        if (outputPath?.endsWith('.jpg') || outputPath?.endsWith('.png')) {
          mkdirSync(path.dirname(outputPath), { recursive: true });
          writeFileSync(outputPath, Buffer.from('should-not-run-oiiotool'));
        }
        return { stdout: Buffer.alloc(0), stderr: '', exitCode: 0 };
      },
    });

    try {
      const created = service.createLibrary({ displayName: 'NikonHeNef', selectedParentPath: root });
      const hePath = path.join(root, 'z8_he.NEF');
      const heStarPath = path.join(root, 'z8_he_star.NEF');
      writeFileSync(hePath, buildNikonHeNef(smallJpeg, fullJpeg, 13));
      writeFileSync(heStarPath, buildNikonHeNef(smallJpeg, fullJpeg, 14));
      importNoConflict(service, created.libraryId, hePath);
      importNoConflict(service, created.libraryId, heStarPath);

      const assets = service.listAssets({ libraryId: created.libraryId, recursive: true });
      for (const asset of assets) {
        await service.generateThumbnail({ libraryId: created.libraryId, assetId: asset.assetId });
        const preview = await service.resolvePreviewArtifact(created.libraryId, asset.assetId);
        expect(preview).toMatchObject({ status: 'ready', mimeType: 'image/jpeg' });
        const viewerArtifact = service.getCurrentArtifact(created.libraryId, asset.assetId, 'viewer_image')!;
        expect(viewerArtifact.generatorVersion).toContain('raw-viewer-full-jpeg95-nefhe1-srgb');
        const viewerMeta = await sharp(
          service.getArtifactAbsolutePath(created.libraryId, viewerArtifact.artifactId),
        ).metadata();
        // IFD0 orientation 6 rotates 1200x800 -> 800x1200 cleanly without garbled OIIO decode.
        expect(viewerMeta).toMatchObject({ format: 'jpeg', width: 800, height: 1200 });
      }
      expect(
        oiiotoolCalls.filter((args) =>
          args.some((a) => a.toLowerCase().endsWith('.nef')) && !args.includes('--info'),
        ),
      ).toHaveLength(0);

      // Verify stale v0.4.0 .nef card thumbnail and viewer_image caches are invalidated on reconciliation/view.
      const firstAsset = assets[0]!;
      const db = assertDb(created.libraryPath);
      db.prepare(
        `UPDATE revision_artifacts
            SET generator_version = 'oiio@3.1.12.0;raw-default-srgb;subimage=0;display-uint8;literal-paths'
          WHERE revision_id = ? AND kind = 'thumbnail' AND invalidated_at IS NULL`,
      ).run(firstAsset.currentRevisionId);
      db.prepare(
        `UPDATE revision_artifacts
            SET generator_version = 'oiio@3.1.12.0;raw-viewer-full-jpeg95-srgb;subimage=0;display-uint8;literal-paths'
          WHERE revision_id = ? AND kind = 'viewer_image' AND invalidated_at IS NULL`,
      ).run(firstAsset.currentRevisionId);
      db.close();

      expect(service.enqueueThumbnailJobs(created.libraryId, { assetIds: [firstAsset.assetId], limit: 1 })).toBeGreaterThan(0);
      await service.processThumbnailQueue(created.libraryId);
      expect(service.getCurrentArtifact(created.libraryId, firstAsset.assetId, 'thumbnail'))
        .toMatchObject({ status: 'ready', generatorVersion: expect.stringContaining('raw-embedded-jpeg@2') });

      await service.resolvePreviewArtifact(created.libraryId, firstAsset.assetId);
      expect(service.getCurrentArtifact(created.libraryId, firstAsset.assetId, 'viewer_image')!.generatorVersion)
        .toContain('-nefhe1-srgb');
      expect(
        oiiotoolCalls.filter((args) =>
          args.some((a) => a.toLowerCase().endsWith('.nef')) && !args.includes('--info'),
        ),
      ).toHaveLength(0);
    } finally {
      service.closeAll();
    }
  });

  it('keeps Nikon Lossless NEF routing viewer_image through OIIO while using SubIFD JPEG for card thumbnails', async () => {
    process.env['SERPENT_OIIO_PATH'] = '/fake/oiiotool';
    const root = temporaryRoot();
    const oiiotoolCalls: string[][] = [];
    const cardJpeg = await sharp({
      create: { width: 120, height: 80, channels: 3, background: { r: 200, g: 160, b: 100 } },
    }).jpeg().toBuffer();

    const buildLosslessNef = (): Buffer => {
      const hdr = Buffer.alloc(8);
      hdr.write('II', 0, 'ascii');
      hdr.writeUInt16LE(42, 2);
      hdr.writeUInt32LE(8, 4);
      const ifd0 = Buffer.alloc(2 + 12 + 4);
      const subIfdOff = 8 + ifd0.length + cardJpeg.length;
      ifd0.writeUInt16LE(1, 0);
      ifd0.writeUInt16LE(0x014a, 2);
      ifd0.writeUInt16LE(4, 4);
      ifd0.writeUInt32LE(1, 6);
      ifd0.writeUInt32LE(subIfdOff, 10);
      ifd0.writeUInt32LE(0, 14);
      const subIfd = Buffer.alloc(2 + 2 * 12 + 4);
      const jpegOff = 8 + ifd0.length;
      subIfd.writeUInt16LE(2, 0);
      subIfd.writeUInt16LE(0x0201, 2);
      subIfd.writeUInt16LE(4, 4);
      subIfd.writeUInt32LE(1, 6);
      subIfd.writeUInt32LE(jpegOff, 10);
      subIfd.writeUInt16LE(0x0202, 14);
      subIfd.writeUInt16LE(4, 16);
      subIfd.writeUInt32LE(1, 18);
      subIfd.writeUInt32LE(cardJpeg.length, 22);
      return Buffer.concat([hdr, ifd0, cardJpeg, subIfd]);
    };

    const service = new LibraryService({
      rawImageMetadataParser: { parse: async () => ({ Make: 'NIKON CORPORATION', Model: 'NIKON Z 8' }) },
      spawnFn: async (_command, args) => {
        oiiotoolCalls.push(args);
        const outputPath = args.at(-1);
        if (outputPath?.endsWith('.jpg')) {
          mkdirSync(path.dirname(outputPath), { recursive: true });
          writeFileSync(outputPath, Buffer.from('fake-oiio-viewer-jpeg'));
        }
        return { stdout: Buffer.alloc(0), stderr: '', exitCode: 0 };
      },
    });
    try {
      const created = service.createLibrary({ displayName: 'NikonLosslessNef', selectedParentPath: root });
      const nefPath = path.join(root, 'z8_lossless.NEF');
      writeFileSync(nefPath, buildLosslessNef());
      importNoConflict(service, created.libraryId, nefPath);
      const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;
      await service.generateThumbnail({ libraryId: created.libraryId, assetId: asset.assetId });
      expect(oiiotoolCalls).toHaveLength(0);

      await service.resolvePreviewArtifact(created.libraryId, asset.assetId);
      expect(oiiotoolCalls.some((args) => args.some((a) => a.endsWith('z8_lossless.NEF')))).toBe(true);
      expect(service.getCurrentArtifact(created.libraryId, asset.assetId, 'viewer_image')!.generatorVersion)
        .toContain('raw-viewer-full-jpeg95-nefhe1-srgb');
    } finally {
      service.closeAll();
    }
  });

  it('routes TIFF thumbnails directly through OIIO', async () => {
    process.env['SERPENT_OIIO_PATH'] = '/fake/oiiotool';
    const root = temporaryRoot();
    const invocations: Array<{ command: string; args: string[] }> = [];
    const diagnostics: LibraryServiceDiagnostic[] = [];
    const service = new LibraryService({
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
      spawnFn: async (command, args) => {
        invocations.push({ command, args });
        const outputPath = args[args.length - 1];
        if (outputPath?.endsWith('.png')) {
          mkdirSync(path.dirname(outputPath), { recursive: true });
          writeFileSync(outputPath, Buffer.from('fake-png-data'));
        }
        return { stdout: Buffer.alloc(0), stderr: '', exitCode: 0 };
      },
    });
    const created = service.createLibrary({
      displayName: 'ComplexTIFF',
      selectedParentPath: root,
    });
    const sourcePath = path.join(root, 'multi-part.tiff');
    writeFileSync(sourcePath, Buffer.from('unsupported-complex-tiff'));
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;

    const result = (await service.generateThumbnail({
      libraryId: created.libraryId,
      assetId: asset.assetId,
    }))!;

    expect(invocations.some(({ command }) => command === '/fake/oiiotool')).toBe(true);
    expect(diagnostics.some(({ scope }) => scope === 'thumbnail.tiff-sharp-fallback')).toBe(false);
    const db = assertDb(created.libraryPath);
    const row = db.prepare(
      'SELECT status, mime_type, generator_version, error_code FROM revision_artifacts WHERE artifact_id = ?',
    ).get(result.artifactId) as {
      status: string;
      mime_type: string;
      generator_version: string;
      error_code: string | null;
    };
    expect(row).toMatchObject({ status: 'ready', mime_type: 'image/png', error_code: null });
    expect(row.generator_version).toContain('oiio@3.1.12.0');
    expect(db.prepare(
      "SELECT COUNT(*) AS count FROM revision_artifacts WHERE status = 'failed'",
    ).get()).toMatchObject({ count: 0 });
    db.close();
    service.closeAll();
  });

  it('uses the format-owned OIIO path for ordinary TIFF thumbnails', async () => {
    process.env['SERPENT_OIIO_PATH'] = '/fake/oiiotool';
    const root = temporaryRoot();
    const invocations: string[][] = [];
    const sharp = (loadSharp() as unknown) as (input: {
      create: {
        width: number;
        height: number;
        channels: number;
        background: Record<string, number>;
      };
    }) => {
      tiff(options?: { compression?: string }): { toFile(path: string): Promise<unknown> };
    };
    const service = new LibraryService({
      spawnFn: async (_command, args) => {
        invocations.push(args);
        const outputPath = args[args.length - 1];
        if (outputPath?.endsWith('.png')) {
          mkdirSync(path.dirname(outputPath), { recursive: true });
          writeFileSync(outputPath, Buffer.from('fake-png-data'));
        }
        return { stdout: Buffer.alloc(0), stderr: '', exitCode: 0 };
      },
    });
    const created = service.createLibrary({ displayName: 'SmallTIFF', selectedParentPath: root });
    const sourcePath = path.join(root, 'ordinary.tiff');
    await sharp({
      create: {
        width: 64,
        height: 48,
        channels: 3,
        background: { r: 120, g: 80, b: 40 },
      },
    }).tiff({ compression: 'lzw' }).toFile(sourcePath);
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;

    const result = (await service.generateThumbnail({
      libraryId: created.libraryId,
      assetId: asset.assetId,
    }))!;

    expect(invocations).toHaveLength(2);
    expect(service.getCurrentArtifact(created.libraryId, asset.assetId, 'thumbnail'))
      .toMatchObject({
        artifactId: result.artifactId,
        status: 'ready',
        mimeType: 'image/png',
        generatorId: expect.stringContaining('oiio@'),
      });
    service.closeAll();
  });

  it('lets OIIO process a large TGA without a size or wall-clock rejection', async () => {
    process.env['SERPENT_OIIO_PATH'] = '/fake/oiiotool';
    const root = temporaryRoot();
    const invocations: Array<{ command: string; args: string[]; timeoutMs?: number }> = [];
    const service = new LibraryService({
      spawnFn: async (command, args, options) => {
        invocations.push({ command, args, timeoutMs: options?.timeoutMs });
        const outputPath = args.at(-1);
        if (outputPath?.endsWith('.png')) {
          mkdirSync(path.dirname(outputPath), { recursive: true });
          writeFileSync(outputPath, Buffer.from('fake-png-data'));
        }
        return { stdout: Buffer.alloc(0), stderr: '', exitCode: 0 };
      },
    });
    const created = service.createLibrary({ displayName: 'LargeTga', selectedParentPath: root });
    const sourcePath = path.join(root, 'large.tga');
    writeFileSync(sourcePath, buildTgaDimensions(8_192, 8_192));
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;

    await expect(service.generateThumbnail({
      libraryId: created.libraryId,
      assetId: asset.assetId,
    })).resolves.toMatchObject({ artifactId: expect.any(String) });

    expect(invocations).toHaveLength(2);
    expect(invocations.every((invocation) => invocation.timeoutMs === undefined)).toBe(true);
    const db = assertDb(created.libraryPath);
    expect(db.prepare(
      "SELECT status, error_code FROM revision_artifacts WHERE kind = 'thumbnail'",
    ).get()).toMatchObject({ status: 'ready', error_code: null });
    db.close();
    service.closeAll();
  });

  it('keeps a legacy OIIO thumbnail current without a size-based decoder switch', async () => {
    process.env['SERPENT_OIIO_PATH'] = '/fake/oiiotool';
    const root = temporaryRoot();
    const service = new LibraryService({
      spawnFn: async (_command, args) => {
        const outputPath = args.at(-1);
        if (outputPath?.endsWith('.png')) {
          mkdirSync(path.dirname(outputPath), { recursive: true });
          writeFileSync(outputPath, Buffer.from('fake-png-data'));
        }
        return { stdout: Buffer.alloc(0), stderr: '', exitCode: 0 };
      },
    });
    const sharp = (loadSharp() as unknown) as (input: {
      create: {
        width: number;
        height: number;
        channels: number;
        background: Record<string, number>;
      };
    }) => {
      tiff(options?: { compression?: string }): { toFile(path: string): Promise<unknown> };
    };
    const created = service.createLibrary({ displayName: 'LegacyTIFF', selectedParentPath: root });
    const sourcePath = path.join(root, 'legacy.tiff');
    await sharp({
      create: {
        width: 64,
        height: 48,
        channels: 3,
        background: { r: 40, g: 80, b: 120 },
      },
    }).tiff({ compression: 'lzw' }).toFile(sourcePath);
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;
    const generated = (await service.generateThumbnail({
      libraryId: created.libraryId,
      assetId: asset.assetId,
    }))!;

    const db = assertDb(created.libraryPath);
    db.prepare(
      `UPDATE revision_artifacts
          SET generator_version = 'oiio@3.1.12.0;legacy-tiff'
        WHERE artifact_id = ?`,
    ).run(generated.artifactId);
    db.close();

    // Common TIFF metadata is admitted as a secondary job. The enqueue return
    // counts generate_thumbnail rows only, and this legacy thumbnail stays current.
    expect(service.enqueueThumbnailJobs(created.libraryId, {
      assetIds: [asset.assetId],
      limit: 1,
      priority: 350,
    })).toBe(0);
    expect(service.listMediaJobs(created.libraryId).jobs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          assetId: asset.assetId,
          kind: 'extract_metadata',
          status: 'queued',
        }),
      ]),
    );
    service.closeAll();
  });

  it('uses a full-resolution OIIO viewer artifact for non-native images', async () => {
    process.env['SERPENT_OIIO_PATH'] = '/fake/oiiotool';
    const root = temporaryRoot();
    const service = new LibraryService({
      spawnFn: async (_command, args) => {
        const outputPath = args.at(-1);
        if (outputPath?.endsWith('.png')) {
          mkdirSync(path.dirname(outputPath), { recursive: true });
          writeFileSync(outputPath, Buffer.from('fake-png-data'));
        }
        return { stdout: Buffer.alloc(0), stderr: '', exitCode: 0 };
      },
    });
    const created = service.createLibrary({ displayName: 'OiiOViewer', selectedParentPath: root });
    for (const extension of ['tiff', 'tga', 'psd']) {
      const sourcePath = path.join(root, `source-${extension}.${extension}`);
      writeFileSync(sourcePath, Buffer.from(`fake-${extension}`));
      importNoConflict(service, created.libraryId, sourcePath);
    }

    const assets = service.listAssets({ libraryId: created.libraryId, recursive: true });
    for (const asset of assets) {
      await service.generateThumbnail({ libraryId: created.libraryId, assetId: asset.assetId });
      const preview = await service.resolvePreviewArtifact(created.libraryId, asset.assetId);
      expect(preview).toMatchObject({ mediaType: 'image', status: 'ready' });
      const viewer = service.getCurrentArtifact(created.libraryId, asset.assetId, 'viewer_image');
      expect(viewer).toMatchObject({ status: 'ready', mimeType: 'image/png' });
      expect(viewer!.generatorVersion).toContain('viewer-full');
      expect(preview.artifactId).toBe(viewer!.artifactId);
    }
    service.closeAll();
  });

  it('records a safe transform error code and a full diagnostic', async () => {
    process.env['SERPENT_OIIO_PATH'] = '/fake/oiiotool';
    const root = temporaryRoot();
    const diagnostics: LibraryServiceDiagnostic[] = [];
    const service = new LibraryService({
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
      spawnFn: async () => ({
        stdout: Buffer.alloc(0),
        stderr: 'OCIO display/view transform rejected the selected config',
        exitCode: 7,
      }),
    });
    const created = service.createLibrary({
      displayName: 'TransformFailure',
      selectedParentPath: root,
    });
    const sourcePath = path.join(root, 'render.exr');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;

    await expect(service.generateThumbnail({
      libraryId: created.libraryId,
      assetId: asset.assetId,
    })).rejects.toMatchObject({ reason: 'MEDIA_PROCESSING_FAILED' });

    const db = assertDb(created.libraryPath);
    expect(db.prepare(
      "SELECT status, error_code FROM revision_artifacts WHERE kind = 'thumbnail'",
    ).get()).toMatchObject({ status: 'failed', error_code: 'OIIO_COLOR_TRANSFORM_FAILED' });
    const diagnostic = diagnostics.find(({ scope }) => scope === 'oiio.thumbnail');
    expect(diagnostic?.context).toMatchObject({
      assetId: asset.assetId,
      errorCode: 'OIIO_COLOR_TRANSFORM_FAILED',
      ocioConfig: 'ocio://studio-config-v4.0.0_aces-v2.0_ocio-v2.5',
    });
    expect(diagnostic?.error).toMatchObject({
      message: expect.stringContaining('display/view transform rejected'),
    });
    db.close();
    service.closeAll();
  });

  it('writes failed artifact when oiiotool binary is missing (ENOENT)', async () => {
    process.env['SERPENT_OIIO_PATH'] = '/fake/oiiotool-missing';
    const root = temporaryRoot();
    const diagnostics: LibraryServiceDiagnostic[] = [];
    const service = new LibraryService({
      onDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
      spawnFn: createMockSpawn({
        oiiotoolExitCode: 0,
        enoentCommand: '/fake/oiiotool-missing',
      }),
    });
    const created = service.createLibrary({
      displayName: 'MissingOIIO',
      selectedParentPath: root,
    });

    const sourcePath = path.join(root, 'render.exr');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, sourcePath);

    const assets = service.listAssets({
      libraryId: created.libraryId,
      recursive: true,
    });

    await expect(
      service.generateThumbnail({
        libraryId: created.libraryId,
        assetId: assets[0]!.assetId,
      }),
    ).rejects.toMatchObject({ reason: 'OIIO_REQUIRED' });

    // Verify failed artifact with OIIO_REQUIRED
    const db = assertDb(created.libraryPath);
    const failedRow = db
      .prepare(
        "SELECT kind, status, error_code FROM revision_artifacts WHERE status = 'failed'",
      )
      .get() as { kind: string; status: string; error_code: string } | undefined;
    expect(failedRow).toBeDefined();
    expect(failedRow!.status).toBe('failed');
    expect(failedRow!.error_code).toBe('OIIO_REQUIRED');
    expect(diagnostics.some((diagnostic) => (
      diagnostic.scope === 'oiio.thumbnail'
      && diagnostic.context?.['errorCode'] === 'OIIO_REQUIRED'
    ))).toBe(true);

    db.close();
    service.closeAll();
  });
});

describe('generateThumbnail dispatch by media type', () => {
  it('dispatches image assets to sharp (existing path)', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({
      displayName: 'DispatchImage',
      selectedParentPath: root,
    });

    const sourcePath = path.join(root, 'photo.png');
    createTestImage(sourcePath);
    importNoConflict(service, created.libraryId, sourcePath);

    const assets = service.listAssets({
      libraryId: created.libraryId,
      recursive: true,
    });
    const result = (await service.generateThumbnail({
      libraryId: created.libraryId,
      assetId: assets[0]!.assetId,
    }))!;
    expect(result.artifactId).toBeTruthy();

    // Verify sharp-generated WebP thumbnail
    const db = assertDb(created.libraryPath);
    const row = db
      .prepare(
        "SELECT kind, mime_type, generator_version FROM revision_artifacts WHERE artifact_id = ?",
      )
      .get(result.artifactId) as {
        kind: string;
        mime_type: string;
        generator_version: string;
      } | undefined;
    expect(row).toBeDefined();
    expect(row!.kind).toBe('thumbnail');
    expect(row!.mime_type).toBe('image/webp');
    expect(row!.generator_version).toContain('sharp@');
    db.close();

    service.closeAll();
  });

  it('dispatches video assets to ffmpeg (mocked)', async () => {
    process.env['SERPENT_FFMPEG_PATH'] = '/fake/ffmpeg';
    const root = temporaryRoot();
    const service = new LibraryService({
      spawnFn: createMockSpawn({ ffprobeStdout: CANNED_FFPROBE_JSON }),
    });
    const created = service.createLibrary({
      displayName: 'DispatchVideo',
      selectedParentPath: root,
    });

    const sourcePath = path.join(root, 'video.mp4');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, sourcePath);

    const assets = service.listAssets({
      libraryId: created.libraryId,
      recursive: true,
    });
    const result = (await service.generateThumbnail({
      libraryId: created.libraryId,
      assetId: assets[0]!.assetId,
    }))!;
    expect(result.artifactId).toBeTruthy();

    // Verify artifacts were created (extracted_metadata + video_poster at minimum)
    const db = assertDb(created.libraryPath);
    const kinds = db
      .prepare(
        "SELECT kind FROM revision_artifacts WHERE revision_id = ?",
      )
      .all(assets[0]!.currentRevisionId) as Array<{ kind: string }>;
    const kindNames = kinds.map((k) => k.kind);
    expect(kindNames).toContain('extracted_metadata');
    expect(kindNames).toContain('video_poster');
    db.close();

    service.closeAll();

    const reopenedService = new LibraryService({
      spawnFn: createMockSpawn({ ffprobeStdout: CANNED_FFPROBE_JSON }),
    });
    const reopened = reopenedService.openLibrary(created.libraryPath);
    const listed = reopenedService.listAssets({
      libraryId: reopened.libraryId,
      recursive: true,
    });
    expect(listed[0]).toMatchObject({
      mediaType: 'video',
      thumbnailStatus: 'ready',
      thumbnailArtifactId: result.artifactId,
    });
    const searched = reopenedService.searchAssets({
      libraryId: reopened.libraryId,
      filters: [],
    });
    expect(searched.items[0]).toMatchObject({
      mediaType: 'video',
      thumbnailStatus: 'ready',
      thumbnailArtifactId: result.artifactId,
    });
    const reopenedDb = assertDb(created.libraryPath);
    const queued = reopenedDb.prepare(
      "SELECT COUNT(*) AS count FROM jobs WHERE kind = 'generate_thumbnail' AND status = 'queued'",
    ).get() as { count: number };
    expect(queued.count).toBe(0);
    reopenedDb.close();
    reopenedService.closeAll();
  });

  it('dispatches EXR assets to oiiotool (mocked)', async () => {
    process.env['SERPENT_OIIO_PATH'] = '/fake/oiiotool';
    const root = temporaryRoot();
    const service = new LibraryService({
      spawnFn: createMockSpawn({ oiiotoolExitCode: 0 }),
    });
    const created = service.createLibrary({
      displayName: 'DispatchEXR',
      selectedParentPath: root,
    });

    const sourcePath = path.join(root, 'render.exr');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, sourcePath);

    const assets = service.listAssets({
      libraryId: created.libraryId,
      recursive: true,
    });
    const result = (await service.generateThumbnail({
      libraryId: created.libraryId,
      assetId: assets[0]!.assetId,
    }))!;
    expect(result.artifactId).toBeTruthy();
    expect(result.artifactId).not.toBe('');

    // Verify oiiotool-generated thumbnail
    const db = assertDb(created.libraryPath);
    const row = db
      .prepare(
        "SELECT kind, generator_version FROM revision_artifacts WHERE artifact_id = ?",
      )
      .get(result.artifactId) as {
        kind: string;
        generator_version: string;
      } | undefined;
    expect(row).toBeDefined();
    expect(row!.kind).toBe('thumbnail');
    expect(row!.generator_version).toContain('oiio@');
    db.close();

    service.closeAll();
  });

  it('rejects unsupported formats', async () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({
      displayName: 'UnsupportedFormat',
      selectedParentPath: root,
    });

    const sourcePath = path.join(root, 'file.xyz');
    writeFileSync(sourcePath, Buffer.alloc(1024, 0));
    importNoConflict(service, created.libraryId, sourcePath);

    const assets = service.listAssets({
      libraryId: created.libraryId,
      recursive: true,
    });
    await expect(
      service.generateThumbnail({
        libraryId: created.libraryId,
        assetId: assets[0]!.assetId,
      }),
    ).rejects.toThrow();

    service.closeAll();
  });
});

describe('enqueueThumbnailJobs handles all media types', () => {
  it('enqueues jobs for video assets', () => {
    process.env['SERPENT_FFMPEG_PATH'] = '/fake/ffmpeg';
    const root = temporaryRoot();
    const service = new LibraryService({
      spawnFn: createMockSpawn({ ffprobeStdout: CANNED_FFPROBE_JSON }),
    });
    const created = service.createLibrary({
      displayName: 'EnqueueVideo',
      selectedParentPath: root,
    });

    const sourcePath = path.join(root, 'video.mp4');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, sourcePath);

    const enqueued = service.enqueueThumbnailJobs(created.libraryId);
    expect(enqueued).toBe(1);

    service.closeAll();
  });

  it('does not re-enqueue video assets with ready video_poster', async () => {
    process.env['SERPENT_FFMPEG_PATH'] = '/fake/ffmpeg';
    const root = temporaryRoot();
    const service = new LibraryService({
      spawnFn: createMockSpawn({ ffprobeStdout: CANNED_FFPROBE_JSON }),
    });
    const created = service.createLibrary({
      displayName: 'NoReEnqueue',
      selectedParentPath: root,
    });

    const sourcePath = path.join(root, 'video.mp4');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, sourcePath);

    // First enqueue
    expect(service.enqueueThumbnailJobs(created.libraryId)).toBe(1);

    // Process the queue to generate artifacts
    await service.processThumbnailQueue(created.libraryId);

    // Should not re-enqueue (video_poster is ready)
    expect(service.enqueueThumbnailJobs(created.libraryId)).toBe(0);

    service.closeAll();
  });

  it('enqueues jobs for EXR assets', () => {
    process.env['SERPENT_OIIO_PATH'] = '/fake/oiiotool';
    const root = temporaryRoot();
    const service = new LibraryService({
      spawnFn: createMockSpawn({ oiiotoolExitCode: 0 }),
    });
    const created = service.createLibrary({
      displayName: 'EnqueueEXR',
      selectedParentPath: root,
    });

    const sourcePath = path.join(root, 'render.exr');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, sourcePath);

    const enqueued = service.enqueueThumbnailJobs(created.libraryId);
    expect(enqueued).toBe(1);

    service.closeAll();
  });

  it('enqueues jobs for audio assets (Serpent-13v)', () => {
    process.env['SERPENT_FFMPEG_PATH'] = '/fake/ffmpeg';
    const root = temporaryRoot();
    const service = new LibraryService({
      spawnFn: createMockSpawn({ ffprobeStdout: CANNED_FFPROBE_JSON }),
    });
    const created = service.createLibrary({
      displayName: 'EnqueueAudio',
      selectedParentPath: root,
    });

    const sourcePath = path.join(root, 'clip.wav');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, sourcePath);

    const enqueued = service.enqueueThumbnailJobs(created.libraryId);
    expect(enqueued).toBe(1);

    service.closeAll();
  });

  it('enqueues audio when only the viewer strip exists (Serpent-051)', async () => {
    process.env['SERPENT_FFMPEG_PATH'] = '/fake/ffmpeg';
    const root = temporaryRoot();
    const service = new LibraryService({
      spawnFn: createMockSpawn({ ffprobeStdout: CANNED_FFPROBE_JSON }),
    });
    const created = service.createLibrary({
      displayName: 'AudioPosterOnly',
      selectedParentPath: root,
    });

    const sourcePath = path.join(root, 'only-poster.mp3');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, sourcePath);

    const asset = service.listAssets({
      libraryId: created.libraryId,
      recursive: true,
    })[0]!;
    await service.generateThumbnail({
      libraryId: created.libraryId,
      assetId: asset.assetId,
    });

    const db = assertDb(created.libraryPath);
    const invalidated = db
      .prepare(
        `UPDATE revision_artifacts
            SET invalidated_at = ?
          WHERE kind = 'thumbnail'
            AND invalidated_at IS NULL
            AND revision_id = ?`,
      )
      .run(new Date().toISOString(), asset.currentRevisionId) as {
      changes: number;
    };
    expect(invalidated.changes).toBeGreaterThan(0);
    const poster = db
      .prepare(
        `SELECT artifact_id FROM revision_artifacts
          WHERE kind = 'video_poster'
            AND status = 'ready'
            AND invalidated_at IS NULL
            AND revision_id = ?`,
      )
      .get(asset.currentRevisionId) as { artifact_id: string } | undefined;
    expect(poster).toBeDefined();
    db.close();

    // Browse must not adopt the wide strip as the grid cover.
    const before = service.searchAssets({
      libraryId: created.libraryId,
      query: null,
      limit: 10,
      offset: 0,
    });
    expect(before.items[0]).toMatchObject({
      mediaType: 'audio',
      thumbnailStatus: null,
      thumbnailArtifactId: null,
    });

    expect(service.enqueueThumbnailJobs(created.libraryId)).toBe(1);

    service.closeAll();
  });
});

describe('audio waveform thumbnail (Serpent-13v)', () => {
  it('dispatches audio assets to ffmpeg waveform + opaque cover', async () => {
    process.env['SERPENT_FFMPEG_PATH'] = '/fake/ffmpeg';
    const root = temporaryRoot();
    const service = new LibraryService({
      spawnFn: createMockSpawn({ ffprobeStdout: CANNED_FFPROBE_JSON }),
    });
    const created = service.createLibrary({
      displayName: 'AudioWaveform',
      selectedParentPath: root,
    });

    const sourcePath = path.join(root, 'tone.mp3');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, sourcePath);

    const assets = service.listAssets({
      libraryId: created.libraryId,
      recursive: true,
    });
    const result = (await service.generateThumbnail({
      libraryId: created.libraryId,
      assetId: assets[0]!.assetId,
    }))!;
    expect(result.artifactId).toBeTruthy();

    const db = assertDb(created.libraryPath);
    const row = db
      .prepare(
        "SELECT kind, mime_type, generator_version, width, height, status FROM revision_artifacts WHERE artifact_id = ?",
      )
      .get(result.artifactId) as {
        kind: string;
        mime_type: string;
        generator_version: string;
        width: number;
        height: number;
        status: string;
      } | undefined;
    expect(row).toBeDefined();
    expect(row!.kind).toBe('thumbnail');
    expect(row!.mime_type).toBe('image/png');
    expect(row!.status).toBe('ready');
    expect(row!.generator_version).toContain(AUDIO_WAVEFORM_COVER_GENERATOR_TAG);
    expect(row!.width).toBe(640);
    expect(row!.height).toBe(480);
    db.close();

    expect(assets[0]).toMatchObject({ mediaType: 'audio' });
    const listed = service.listAssets({
      libraryId: created.libraryId,
      recursive: true,
    });
    expect(listed[0]).toMatchObject({
      mediaType: 'audio',
      thumbnailStatus: 'ready',
      thumbnailArtifactId: result.artifactId,
    });

    service.closeAll();
  });

  it('uses attached album art as the grid thumbnail (Serpent-690060)', async () => {
    process.env['SERPENT_FFMPEG_PATH'] = '/fake/ffmpeg';
    const sharp = (loadSharp() as unknown) as (input: unknown) => {
      png(): { toBuffer(): Promise<Buffer> };
    };
    const coverPng = await sharp({
      create: {
        width: 32,
        height: 24,
        channels: 3,
        background: { r: 200, g: 40, b: 80 },
      },
    }).png().toBuffer();
    const probeJson = JSON.stringify({
      streams: [
        {
          codec_type: 'audio',
          codec_name: 'mp3',
          channels: 2,
          sample_rate: '44100',
        },
        {
          codec_type: 'video',
          codec_name: 'mjpeg',
          width: 32,
          height: 24,
          disposition: { attached_pic: 1 },
        },
      ],
      format: {
        filename: '/fake/song.mp3',
        format_name: 'mp3',
        duration: '12.0',
        bit_rate: '128000',
      },
    });

    const root = temporaryRoot();
    const service = new LibraryService({
      spawnFn: async (command, args) => {
        const outputPath = args.at(-1);
        if (outputPath && ['.jpg', '.png', '.webp', '.json'].some((extension) => outputPath.endsWith(extension))) {
          mkdirSync(path.dirname(outputPath), { recursive: true });
          if (outputPath.endsWith('.png')) {
            const isWaveform = args.some((argument) => argument.includes('showwavespic'));
            writeFileSync(outputPath, isWaveform ? VALID_1X1_PNG : coverPng);
          } else {
            writeFileSync(outputPath, Buffer.from('mock-output-data'));
          }
        }
        if (command.includes('ffprobe')) {
          return { stdout: Buffer.from(probeJson), stderr: '', exitCode: 0 };
        }
        return { stdout: Buffer.alloc(0), stderr: '', exitCode: 0 };
      },
    });
    const created = service.createLibrary({
      displayName: 'AudioAlbumCover',
      selectedParentPath: root,
    });
    const sourcePath = path.join(root, 'song.mp3');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({
      libraryId: created.libraryId,
      recursive: true,
    })[0]!;

    const result = (await service.generateThumbnail({
      libraryId: created.libraryId,
      assetId: asset.assetId,
    }))!;

    const db = assertDb(created.libraryPath);
    const thumb = db
      .prepare(
        "SELECT kind, mime_type, generator_version, width, height, status FROM revision_artifacts WHERE artifact_id = ?",
      )
      .get(result.artifactId) as {
        kind: string;
        mime_type: string;
        generator_version: string;
        width: number;
        height: number;
        status: string;
      };
    expect(thumb).toMatchObject({
      kind: 'thumbnail',
      mime_type: 'image/jpeg',
      status: 'ready',
      width: 32,
      height: 24,
    });
    expect(thumb.generator_version).toContain(AUDIO_WAVEFORM_COVER_GENERATOR_TAG);
    expect(thumb.width).not.toBe(640);
    const poster = db
      .prepare(
        "SELECT kind, width, height, status FROM revision_artifacts WHERE revision_id = ? AND kind = 'video_poster' AND invalidated_at IS NULL",
      )
      .get(
        (db.prepare('SELECT current_revision_id FROM assets WHERE asset_id = ?').get(asset.assetId) as { current_revision_id: string }).current_revision_id,
      ) as { kind: string; width: number; height: number; status: string };
    expect(poster).toMatchObject({
      kind: 'video_poster',
      width: 1280,
      height: 220,
      status: 'ready',
    });
    db.close();
    service.closeAll();
  });

  it('rebuilds a cover thumbnail as a waveform when cover preference is off', async () => {
    process.env['SERPENT_FFMPEG_PATH'] = '/fake/ffmpeg';
    const sharp = (loadSharp() as unknown) as (input: unknown) => {
      png(): { toBuffer(): Promise<Buffer> };
    };
    const coverPng = await sharp({
      create: {
        width: 32,
        height: 24,
        channels: 3,
        background: { r: 200, g: 40, b: 80 },
      },
    }).png().toBuffer();
    const probeJson = JSON.stringify({
      streams: [
        { codec_type: 'audio', codec_name: 'mp3', channels: 2, sample_rate: '44100' },
        {
          codec_type: 'video',
          codec_name: 'mjpeg',
          width: 32,
          height: 24,
          disposition: { attached_pic: 1 },
        },
      ],
      format: { filename: '/fake/song.mp3', format_name: 'mp3', duration: '12.0', bit_rate: '128000' },
    });
    const root = temporaryRoot();
    const service = new LibraryService({
      spawnFn: async (command, args) => {
        const outputPath = args.at(-1);
        if (outputPath && ['.jpg', '.png', '.webp', '.json'].some((extension) => outputPath.endsWith(extension))) {
          mkdirSync(path.dirname(outputPath), { recursive: true });
          if (outputPath.endsWith('.png')) {
            const isWaveform = args.some((argument) => argument.includes('showwavespic'));
            writeFileSync(outputPath, isWaveform ? VALID_1X1_PNG : coverPng);
          } else {
            writeFileSync(outputPath, Buffer.from('mock-output-data'));
          }
        }
        if (command.includes('ffprobe')) {
          return { stdout: Buffer.from(probeJson), stderr: '', exitCode: 0 };
        }
        return { stdout: Buffer.alloc(0), stderr: '', exitCode: 0 };
      },
    });
    const created = service.createLibrary({
      displayName: 'AudioPreviewPreference',
      selectedParentPath: root,
    });
    const sourcePath = path.join(root, 'song.mp3');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({
      libraryId: created.libraryId,
      recursive: true,
    })[0]!;
    await service.generateThumbnail({
      libraryId: created.libraryId,
      assetId: asset.assetId,
    });
    expect(service.setAudioPreviewPrefersCover(created.libraryId, false)).toBe(1);
    await service.processThumbnailQueue(created.libraryId, { maxJobs: 1 });
    const db = assertDb(created.libraryPath);
    const thumb = db.prepare(
      `SELECT mime_type, width, height, generator_version
         FROM revision_artifacts
        WHERE revision_id = ?
          AND kind = 'thumbnail'
          AND status = 'ready'
          AND invalidated_at IS NULL`,
    ).get(asset.currentRevisionId) as {
      mime_type: string;
      width: number;
      height: number;
      generator_version: string;
    };
    expect(thumb).toMatchObject({ mime_type: 'image/png', width: 640, height: 480 });
    expect(thumb.generator_version).toContain(AUDIO_FORCED_WAVEFORM_GENERATOR_MARK);
    const poster = db.prepare(
      `SELECT width, height FROM revision_artifacts
        WHERE revision_id = ? AND kind = 'video_poster' AND status = 'ready' AND invalidated_at IS NULL`,
    ).get(asset.currentRevisionId) as { width: number; height: number };
    expect(poster).toMatchObject({ width: 1280, height: 220 });
    db.close();
    expect(service.setAudioPreviewPrefersCover(created.libraryId, true)).toBe(1);
    await service.processThumbnailQueue(created.libraryId, { maxJobs: 1 });
    const dbAfter = assertDb(created.libraryPath);
    const restored = dbAfter.prepare(
      `SELECT mime_type, generator_version
         FROM revision_artifacts
        WHERE revision_id = ?
          AND kind = 'thumbnail'
          AND status = 'ready'
          AND invalidated_at IS NULL`,
    ).get(asset.currentRevisionId) as { mime_type: string; generator_version: string };
    expect(restored.mime_type).toBe('image/jpeg');
    expect(restored.generator_version).not.toContain(AUDIO_FORCED_WAVEFORM_GENERATOR_MARK);
    dbAfter.close();
    service.closeAll();
  });

  it('does not generate an Opus/Ogg playback proxy for WAV until explicitly requested', async () => {
    process.env['SERPENT_FFMPEG_PATH'] = '/fake/ffmpeg';
    const root = temporaryRoot();
    const capturedSpawnArgs: Array<{ command: string; args: string[] }> = [];
    const service = new LibraryService({
      spawnFn: async (command, args) => {
        capturedSpawnArgs.push({ command, args });
        const outputPath = args.at(-1);
        if (outputPath && ['.ogg', '.png', '.json'].some((extension) => outputPath.endsWith(extension))) {
          mkdirSync(path.dirname(outputPath), { recursive: true });
          if (outputPath.endsWith('.png')) {
            writeFileSync(outputPath, VALID_1X1_PNG);
          } else {
            writeFileSync(outputPath, Buffer.from('mock-output-data'));
          }
        }
        if (command.includes('ffprobe')) {
          return { stdout: Buffer.from(CANNED_FFPROBE_JSON), stderr: '', exitCode: 0 };
        }
        return { stdout: Buffer.alloc(0), stderr: '', exitCode: 0 };
      },
    });
    const created = service.createLibrary({ displayName: 'AudioProxy', selectedParentPath: root });
    const sourcePath = path.join(root, 'tone.wav');
    writeFileSync(sourcePath, Buffer.alloc(4096, 0));
    importNoConflict(service, created.libraryId, sourcePath);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;

    service.enqueueThumbnailJobs(created.libraryId);
    await service.processThumbnailQueue(created.libraryId);

    expect(service.getCurrentArtifact(created.libraryId, asset.assetId, 'audio_proxy')).toBeNull();
    // REQ-VIEW-002: WAV is natively playable, so both viewer and hover stay on
    // the ORIGINAL source. A proxy is only created after the renderer reports
    // a real source decode failure and explicitly retries the artifact.
    expect(service.getPreviewArtifact(created.libraryId, asset.assetId)).toMatchObject({
      mediaType: 'audio',
      status: 'ready',
      playbackMode: 'source',
      mimeType: 'audio/wav',
    });
    expect(service.getPreviewArtifact(created.libraryId, asset.assetId, 'hover')).toMatchObject({
      mediaType: 'audio',
      status: 'ready',
      playbackMode: 'source',
      mimeType: 'audio/wav',
    });
    expect(capturedSpawnArgs.some((call) =>
      call.args.includes('libopus') && call.args.at(-1)?.endsWith('.ogg'),
    )).toBe(false);

    service.enqueueArtifactRetry({
      libraryId: created.libraryId,
      assetId: asset.assetId,
      kind: 'audio_proxy',
    });
    await service.processThumbnailQueue(created.libraryId);
    expect(service.getCurrentArtifact(created.libraryId, asset.assetId, 'audio_proxy'))
      .toMatchObject({ status: 'ready', mimeType: 'audio/ogg' });
    const proxyCall = capturedSpawnArgs.find((call) =>
      call.args.includes('libopus') && call.args.at(-1)?.endsWith('.ogg'),
    );
    expect(proxyCall).toBeDefined();
    expect(proxyCall!.args).toContain('-vn');
    expect(proxyCall!.args).toContain('-f');
    expect(proxyCall!.args).toContain('ogg');
    service.closeAll();
  });
});

describe('independent video derivative jobs', () => {
  it('serves only the current revision through the opaque source token', () => {
    const root = temporaryRoot();
    const service = new LibraryService();
    const created = service.createLibrary({ displayName: 'CurrentSourceOnly', selectedParentPath: root });
    const source = path.join(root, 'current.mp4');
    writeFileSync(source, Buffer.alloc(1024));
    importNoConflict(service, created.libraryId, source);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;

    expect(service.getCurrentVideoSource(
      created.libraryId,
      asset.assetId,
      asset.currentRevisionId,
    )).toMatchObject({ mimeType: 'video/mp4' });

    const replacementRevision = randomUUID();
    const db = assertDb(created.libraryPath);
    db.prepare(
      `INSERT INTO revisions
         (revision_id, asset_id, parent_revision_id, byte_size, modified_at, original_filename, origin, accepted_at)
       VALUES (?, ?, ?, 2048, ?, 'current.mp4', 'external_change', ?)`,
    ).run(replacementRevision, asset.assetId, asset.currentRevisionId, new Date().toISOString(), new Date().toISOString());
    db.prepare('UPDATE assets SET current_revision_id = ? WHERE asset_id = ?')
      .run(replacementRevision, asset.assetId);
    db.close();

    expect(() => service.getCurrentVideoSource(
      created.libraryId,
      asset.assetId,
      asset.currentRevisionId,
    )).toThrow('ASSET_NOT_FOUND');
    service.closeAll();
  });

  it('publishes the poster before a slow proxy job resolves', async () => {
    process.env['SERPENT_FFMPEG_PATH'] = '/fake/ffmpeg';
    const root = temporaryRoot();
    let finishProxy!: () => void;
    const proxyGate = new Promise<SpawnResult>((resolve) => {
      finishProxy = () => resolve({ stdout: Buffer.alloc(0), stderr: '', exitCode: 0 });
    });
    const service = new LibraryService({
      spawnFn: async (command, args) => {
        if (args.includes('-encoders')) {
          return { stdout: Buffer.alloc(0), stderr: '', exitCode: 0 };
        }
        if (command.includes('ffprobe')) {
          return { stdout: Buffer.from(CANNED_FFPROBE_JSON), stderr: '', exitCode: 0 };
        }
        const output = args[args.length - 1]!;
        if (output.endsWith('.webm')) {
          mkdirSync(path.dirname(output), { recursive: true });
          writeFileSync(output, Buffer.from('proxy'));
          return proxyGate;
        }
        mkdirSync(path.dirname(output), { recursive: true });
        writeFileSync(output, Buffer.from('poster'));
        return { stdout: Buffer.alloc(0), stderr: '', exitCode: 0 };
      },
    });
    const created = service.createLibrary({ displayName: 'PosterFirst', selectedParentPath: root });
    const source = path.join(root, 'slow.avi');
    writeFileSync(source, Buffer.alloc(1024));
    importNoConflict(service, created.libraryId, source);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;
    service.enqueueArtifactRetry({
      libraryId: created.libraryId,
      assetId: asset.assetId,
      kind: 'webm_proxy',
    });
    service.enqueueThumbnailJobs(created.libraryId);
    let posterReady!: () => void;
    const ready = new Promise<void>((resolve) => { posterReady = resolve; });
    let eventDimensions: { width?: number; height?: number; durationMs?: number } | undefined;
    const processing = service.processThumbnailQueue(created.libraryId, {
      maxJobs: 4,
      onResult: ({ assetId, artifactId, width, height, durationMs }) => {
        if (assetId === asset.assetId && artifactId) {
          eventDimensions = { width, height, durationMs };
          posterReady();
        }
      },
    });

    await ready;
    // The poster is available before the slow proxy resolves. Metadata may
    // already be ready because the poster and metadata jobs share one
    // revision-scoped ffprobe; the primary preview still does not wait for the
    // proxy lane.
    expect(eventDimensions).toBeDefined();
    expect(service.getCurrentArtifact(created.libraryId, asset.assetId, 'video_poster'))
      .toMatchObject({ status: 'ready' });
    expect(service.listAssets({ libraryId: created.libraryId, recursive: true })[0])
      .toMatchObject({ thumbnailStatus: 'ready' });
    const db = assertDb(created.libraryPath);
    expect(db.prepare(
      "SELECT status FROM jobs WHERE kind = 'generate_thumbnail'",
    ).get()).toMatchObject({ status: 'succeeded' });
    db.close();
    finishProxy();
    await processing;
    expect(service.getCurrentArtifact(created.libraryId, asset.assetId, 'extracted_metadata'))
      .toMatchObject({ status: 'ready', width: 1920, height: 1080 });
    service.closeAll();
  });

  it('cancels a derivative job whose queued revision is no longer current', async () => {
    process.env['SERPENT_FFMPEG_PATH'] = '/fake/ffmpeg';
    const root = temporaryRoot();
    const service = new LibraryService({ spawnFn: createMockSpawn({ ffprobeStdout: CANNED_FFPROBE_JSON }) });
    const created = service.createLibrary({ displayName: 'StaleDerivative', selectedParentPath: root });
    const source = path.join(root, 'stale.avi');
    writeFileSync(source, Buffer.alloc(1024));
    importNoConflict(service, created.libraryId, source);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;
    const proxyJobId = service.enqueueArtifactRetry({
      libraryId: created.libraryId,
      assetId: asset.assetId,
      kind: 'webm_proxy',
    });
    service.enqueueThumbnailJobs(created.libraryId);

    const db = assertDb(created.libraryPath);
    const replacementRevision = randomUUID();
    db.prepare(
      `INSERT INTO revisions
         (revision_id, asset_id, parent_revision_id, byte_size, modified_at, original_filename, origin, accepted_at)
       VALUES (?, ?, ?, 2048, ?, 'stale.avi', 'external_change', ?)`,
    ).run(replacementRevision, asset.assetId, asset.currentRevisionId, new Date().toISOString(), new Date().toISOString());
    db.prepare('UPDATE assets SET current_revision_id = ? WHERE asset_id = ?')
      .run(replacementRevision, asset.assetId);
    db.close();

    await service.processThumbnailQueue(created.libraryId, { maxJobs: 3 });
    const verified = assertDb(created.libraryPath);
    expect(verified.prepare(
      "SELECT status, error_code FROM jobs WHERE kind = 'generate_webm_proxy' AND job_id = ?",
    ).get(proxyJobId)).toMatchObject({ status: 'cancelled', error_code: 'STALE_REVISION' });
    expect(verified.prepare(
      "SELECT COUNT(*) AS count FROM revision_artifacts WHERE kind = 'webm_proxy' AND revision_id = ?",
    ).get(asset.currentRevisionId)).toMatchObject({ count: 0 });
    verified.close();
    service.closeAll();
  });

  it('recovers interrupted derivative jobs when reopening a library', async () => {
    process.env['SERPENT_FFMPEG_PATH'] = '/fake/ffmpeg';
    const root = temporaryRoot();
    const service = new LibraryService({ spawnFn: createMockSpawn({ ffprobeStdout: CANNED_FFPROBE_JSON }) });
    const created = service.createLibrary({ displayName: 'RecoverDerivative', selectedParentPath: root });
    const source = path.join(root, 'recover.avi');
    writeFileSync(source, Buffer.alloc(1024));
    importNoConflict(service, created.libraryId, source);
    const asset = service.listAssets({ libraryId: created.libraryId, recursive: true })[0]!;
    service.enqueueArtifactRetry({
      libraryId: created.libraryId,
      assetId: asset.assetId,
      kind: 'webm_proxy',
    });
    service.enqueueThumbnailJobs(created.libraryId);
    await service.processThumbnailQueue(created.libraryId, { maxJobs: 3 });
    const db = assertDb(created.libraryPath);
    db.prepare("UPDATE jobs SET status = 'running' WHERE kind = 'generate_webm_proxy'").run();
    db.close();
    service.closeAll();

    const reopened = new LibraryService({ spawnFn: createMockSpawn({ ffprobeStdout: CANNED_FFPROBE_JSON }) });
    reopened.openLibrary(created.libraryPath);
    const recoveredDb = assertDb(created.libraryPath);
    expect(recoveredDb.prepare(
      "SELECT status, error_code FROM jobs WHERE kind = 'generate_webm_proxy'",
    ).get()).toMatchObject({ status: 'queued', error_code: 'EXPLICIT_PROXY_FALLBACK' });
    recoveredDb.close();
    reopened.closeAll();
  });
});
