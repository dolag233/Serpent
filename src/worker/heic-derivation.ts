import { randomUUID } from 'node:crypto';
import { mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';

export {
  HEIC_IMAGE_EXTENSIONS,
  heicMimeForExtension,
  isHeicImageExtension,
} from '../shared/heic';

/**
 * Native HEIC/HEIF image derivation via bundled FFmpeg + Sharp.
 */

export const HEIC_THUMBNAIL_GENERATOR = 'mod-heic-ffmpeg-thumb-v2';
export const HEIC_VIEWER_GENERATOR = 'mod-heic-ffmpeg-viewer-v2';

export interface HeicDbLike {
  prepare(sql: string): {
    run(...params: unknown[]): unknown;
    get(...params: unknown[]): unknown;
  };
}

export type HeicFfmpegRunner = (
  binaryPath: string,
  args: string[],
  options?: { signal?: AbortSignal },
) => Promise<{ exitCode: number; stdout: Buffer; stderr: string }>;

export type HeicSharpResizeFn = (
  inputPath: string,
  outputPath: string,
  maxLongEdge: number,
) => Promise<void>;

export interface GenerateHeicArtifactInput {
  connection: HeicDbLike;
  artifactsDir: string;
  assetPath: string;
  revisionId: string;
  kind: 'thumbnail' | 'viewer_image';
  ffmpegPath: string;
  ffprobePath: string;
  runFfmpeg: HeicFfmpegRunner;
  resizeThumbnail?: HeicSharpResizeFn;
  signal?: AbortSignal;
}

async function probeHeicDimensions(
  ffprobePath: string,
  filePath: string,
  runFfmpeg: HeicFfmpegRunner,
  signal?: AbortSignal,
): Promise<{ width: number | null; height: number | null }> {
  try {
    const probe = await runFfmpeg(
      ffprobePath,
      [
        '-v', 'quiet',
        '-print_format', 'json',
        '-show_streams',
        '-select_streams', 'v:0',
        filePath,
      ],
      { signal },
    );
    if (probe.exitCode !== 0) return { width: null, height: null };
    const parsed = JSON.parse(probe.stdout.toString('utf-8')) as {
      streams?: Array<{ width?: number; height?: number }>;
    };
    const stream = parsed.streams?.[0];
    const width = typeof stream?.width === 'number' && stream.width > 0 ? stream.width : null;
    const height = typeof stream?.height === 'number' && stream.height > 0 ? stream.height : null;
    return { width, height };
  } catch {
    return { width: null, height: null };
  }
}

/**
 * Decode a HEIC/HEIF file into a JPEG artifact (`thumbnail` or `viewer_image`)
 * and persist its row into `revision_artifacts`.
 */
export async function generateHeicArtifact(
  input: GenerateHeicArtifactInput,
): Promise<{ artifactId: string }> {
  const {
    connection,
    artifactsDir,
    assetPath,
    revisionId,
    kind,
    ffmpegPath,
    ffprobePath,
    runFfmpeg,
    resizeThumbnail,
    signal,
  } = input;

  mkdirSync(artifactsDir, { recursive: true });
  const artifactId = randomUUID();
  const artifactRelPath = `${artifactId}.jpg`;
  const artifactAbsPath = path.join(artifactsDir, artifactRelPath);
  const decodeTargetPath = kind === 'thumbnail' && resizeThumbnail
    ? path.join(artifactsDir, `${artifactId}.heic-decode.tmp.jpg`)
    : artifactAbsPath;

  // No `-vf` here: FFmpeg 8.x uses an internal complex filtergraph for tiled HEIC grids.
  const ffmpegArgs = [
    '-y',
    '-hide_banner',
    '-loglevel', 'error',
    '-i', assetPath,
    '-frames:v', '1',
    '-update', '1',
    '-q:v', kind === 'thumbnail' ? '4' : '2',
    decodeTargetPath,
  ];

  try {
    const res = await runFfmpeg(ffmpegPath, ffmpegArgs, { signal });
    if (res.exitCode !== 0) {
      throw new Error(`ffmpeg HEIC decode failed (exit ${res.exitCode}): ${res.stderr.slice(-200)}`);
    }

    const decodedStat = statSync(decodeTargetPath);
    if (decodedStat.size <= 0) {
      throw new Error('ffmpeg HEIC decode produced an empty file.');
    }

    // Measure full decoded dimensions before thumbnail resizing.
    const decodedDims = await probeHeicDimensions(ffprobePath, decodeTargetPath, runFfmpeg, signal);

    if (kind === 'thumbnail' && resizeThumbnail && decodeTargetPath !== artifactAbsPath) {
      try {
        await resizeThumbnail(decodeTargetPath, artifactAbsPath, 512);
      } catch {
        renameSync(decodeTargetPath, artifactAbsPath);
      } finally {
        try { rmSync(decodeTargetPath, { force: true }); } catch { /* ignore */ }
      }
    }

    const outputStat = statSync(artifactAbsPath);
    const now = new Date().toISOString();
    const generatorVersion = kind === 'thumbnail' ? HEIC_THUMBNAIL_GENERATOR : HEIC_VIEWER_GENERATOR;

    connection
      .prepare(
        `UPDATE revision_artifacts
            SET invalidated_at = ?
          WHERE revision_id = ?
            AND kind = ?
            AND invalidated_at IS NULL`,
      )
      .run(now, revisionId, kind);

    connection
      .prepare(
        `INSERT INTO revision_artifacts
           (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
            width, height, generator_version, status, generated_at)
         VALUES (?, ?, ?, 'image/jpeg', ?, ?, ?, ?, ?, 'ready', ?)`,
      )
      .run(
        artifactId,
        revisionId,
        kind,
        outputStat.size,
        artifactRelPath,
        decodedDims.width,
        decodedDims.height,
        generatorVersion,
        now,
      );

    return { artifactId };
  } catch (error) {
    try { rmSync(decodeTargetPath, { force: true }); } catch { /* best effort */ }
    try { rmSync(artifactAbsPath, { force: true }); } catch { /* best effort */ }
    throw error;
  }
}

/**
 * On library open, reset any previously failed HEIC thumbnail jobs and failed
 * OIIO viewer_image artifacts so they automatically regenerate with the v2 decoder.
 */
export function repairFailedHeicArtifactsAndJobs(connection: HeicDbLike): void {
  try {
    connection
      .prepare(
        `DELETE FROM revision_artifacts
          WHERE status = 'failed'
            AND revision_id IN (
              SELECT current_revision_id FROM assets
               WHERE lower(relative_file_path) LIKE '%.heic'
                  OR lower(relative_file_path) LIKE '%.heif'
            )`,
      )
      .run();
    connection
      .prepare(
        `UPDATE jobs
            SET status = 'queued', attempt_count = 0, error_code = NULL, error_detail = NULL
          WHERE kind = 'generate_thumbnail'
            AND status = 'failed'
            AND asset_id IN (
              SELECT asset_id FROM assets
               WHERE lower(relative_file_path) LIKE '%.heic'
                  OR lower(relative_file_path) LIKE '%.heif'
            )`,
      )
      .run();
  } catch {
    // Non-fatal on read-only or degraded libraries.
  }
}
