import { AUDIO_EXTENSION_NAMES, AUDIO_FORCED_WAVEFORM_GENERATOR_MARK, AUDIO_WAVEFORM_COVER_BACKGROUND, AUDIO_WAVEFORM_COVER_HEIGHT, AUDIO_WAVEFORM_COVER_STROKE, AUDIO_WAVEFORM_COVER_WIDTH, AUDIO_WAVEFORM_VIEWER_HEIGHT, AUDIO_WAVEFORM_VIEWER_WIDTH, audioGridThumbnailNeedsRebuild } from '../../../shared/audio-media';
import { randomUUID } from 'node:crypto';
import { resolveFfmpegPath, resolveFfprobePath } from '../../binary-resolver';
import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { asMediaResourceExhaustedError } from '../../media-resource-guard';
import { LibraryServiceError, type MediaExecutionContext, type OpenLibrary, type PaletteSharpModule } from '../infra/domain-models-and-errors';
import path from 'node:path';
import { runSharpDecoder, throwIfMediaExecutionAborted, waitForSharedMediaOperation } from '../infra/process-and-fs-runtime';
import { AUDIO_WAVEFORM_GENERATOR, EMBEDDED_IMAGE_METADATA_GENERATOR, FFMPEG_METADATA_GENERATOR, RAW_IMAGE_METADATA_MAX_ATTEMPTS, RAW_IMAGE_METADATA_RETRY_DELAY_MS, requireSharp, SHARP_VERSION } from '../infra/media-and-url-utils';
import { admitArtifactJob } from '../../artifact-policy';
import { LibraryServiceState } from '../service-core';
import { embeddedImageMetadataExtensionMatchSql, rawImageExtensionMatchSql } from '../infra/sql-schemas';
import { columnsFor } from '../../lenient-columns';
import { isSourceDirectPreview } from '../../../shared/preview-policy';
import { mediaTypeSupportsAutoPalette } from '../../../shared/palette-visibility';
import { dominantColorMetrics, extractRepresentativePalette } from '../../palette-extractor';
import { sqliteInPlaceholders } from '../../sqlite-in';
import type { RawMetadataBackfillProbeOutcome } from '../../raw-metadata-backfill-gate';
import type { LibraryServiceHost } from '../service-host';

export interface AudioPaletteRawAdmissionPublic {
  setAudioPreviewPrefersCover(libraryId: string, preferCover: boolean): number;
  requeueRawImageMetadataBackfillRetries(libraryId: string, limit?: number): number;
  enqueueRawImageMetadataBackfill(libraryId: string, limit?: number): RawMetadataBackfillProbeOutcome;
  rawImageMetadataRetryDelayMs(libraryId: string): number | null;
  filterIgnoredAssetIds(libraryId: string, assetIds: readonly string[]): string[];
  ensureVideoContactSheet(libraryId: string, assetId: string, execution?: MediaExecutionContext): Promise<boolean>;
}

export interface AudioPaletteRawAdmissionInternal {
  generateAudioArtifacts(input: { libraryId: string; assetId: string }, openLibrary: OpenLibrary, assetPath: string, revisionId: string, execution: MediaExecutionContext): Promise<{ artifactId: string }>;
  generateAudioAlbumCoverThumbnail(input: { libraryId: string; assetId: string }, openLibrary: OpenLibrary, assetPath: string, revisionId: string, ffmpegPath: string, artifactsDir: string, execution: MediaExecutionContext): Promise<string | null>;
  generateAudioWaveformPng(input: { libraryId: string; assetId: string }, openLibrary: OpenLibrary, assetPath: string, revisionId: string, ffmpegPath: string, artifactsDir: string, execution: MediaExecutionContext, options: {
      kind: 'thumbnail' | 'video_poster';
      width: number;
      height: number;
      flattenBackground: { r: number; g: number; b: number };
      forcedWaveform?: boolean;
    }): Promise<string>;
  generateVideoArtifacts(input: { libraryId: string; assetId: string }, openLibrary: OpenLibrary, assetPath: string, revisionId: string, execution: MediaExecutionContext, includeMetadata: boolean): Promise<{ artifactId: string }>;
  enqueueVideoMetadataJob(openLibrary: OpenLibrary, assetId: string, revisionId: string, priority: number): void;
  requeueRawImageMetadataJobs(openLibrary: OpenLibrary, options: { assetIds?: readonly string[]; limit: number; extensions?: 'raw' | 'embedded' }): { admitted: number; probed: number };
  requeueNonPositiveExtractedImageDimensions(openLibrary: OpenLibrary, options: {
      assetIds: readonly string[];
      extension: { sql: string; params: readonly string[] };
      limit: number;
    }): void;
  enqueueRawImageMetadataJobs(openLibrary: OpenLibrary, options?: {
      assetIds?: readonly string[];
      limit?: number;
      /** The same durable job kind serves RAW and common image containers. */
      extensions?: 'raw' | 'embedded';
    }): RawMetadataBackfillProbeOutcome;
  enqueuePaletteJob(openLibrary: OpenLibrary, assetId: string, revisionId: string, priority: number): boolean;
  isPaletteEligibleAsset(openLibrary: OpenLibrary, assetId: string, revisionId: string): boolean;
  generateQueuedPaletteArtifact(libraryId: string, assetId: string, queuedRevisionId: string, execution: MediaExecutionContext): Promise<boolean>;
}

export const audioPaletteRawAdmissionDomain: AudioPaletteRawAdmissionPublic & AudioPaletteRawAdmissionInternal & ThisType<LibraryServiceHost> = {
  /**
   * Remember whether audio cards should prefer cover art, and queue a rebuild
   * for grid thumbnails that would show a different image.
   */
    setAudioPreviewPrefersCover(this: LibraryServiceHost, libraryId: string, preferCover: boolean): number {
    this.audioPreviewPrefersCover = preferCover;
    const openLibrary = this.requireOpenLibrary(libraryId);
    const audioExtensionSql = AUDIO_EXTENSION_NAMES
      .map(() => 'LOWER(a.relative_file_path) LIKE ?')
      .join(' OR ');
    const rows = openLibrary.connection
      .prepare(
        `SELECT a.asset_id, a.current_revision_id, ra.artifact_id,
                ra.mime_type, ra.width, ra.height, ra.generator_version
           FROM assets a
           JOIN revision_artifacts ra ON ra.revision_id = a.current_revision_id
          WHERE a.deleted_at IS NULL
            AND a.availability = 'available'
            AND a.current_revision_id IS NOT NULL
            AND (${audioExtensionSql})
            AND ra.kind = 'thumbnail'
            AND ra.status = 'ready'
            AND ra.invalidated_at IS NULL`,
      )
      .all(...AUDIO_EXTENSION_NAMES.map((extension) => `%.${extension}`)) as Array<{
        asset_id: string;
        current_revision_id: string;
        artifact_id: string;
        mime_type: string;
        width: number | null;
        height: number | null;
        generator_version: string;
      }>;
    const stale = rows.filter((row) => audioGridThumbnailNeedsRebuild({
      preferCover,
      mimeType: row.mime_type,
      width: row.width,
      height: row.height,
      generatorVersion: row.generator_version,
    }));
    if (stale.length === 0) return 0;
    const now = new Date().toISOString();
    const invalidate = openLibrary.connection.prepare(
      `UPDATE revision_artifacts
          SET invalidated_at = ?
        WHERE artifact_id = ?
          AND invalidated_at IS NULL`,
    );
    const activeJob = openLibrary.connection.prepare(
      `SELECT 1 FROM jobs
        WHERE asset_id = ?
          AND kind = 'generate_thumbnail'
          AND status IN ('queued', 'running', 'paused')
        LIMIT 1`,
    );
    const insert = openLibrary.connection.prepare(
      `INSERT INTO jobs
         (job_id, library_id, asset_id, revision_id, kind, status, priority, progress,
          attempt_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'generate_thumbnail', 'queued', 200, 0.0, 0, ?, ?)`,
    );
    let enqueued = 0;
    openLibrary.connection.transaction(() => {
      for (const row of stale) {
        invalidate.run(now, row.artifact_id);
        if (activeJob.get(row.asset_id)) continue;
        insert.run(
          randomUUID(),
          libraryId,
          row.asset_id,
          row.current_revision_id,
          now,
          now,
        );
        enqueued += 1;
      }
    })();
    return enqueued;
  },

  // ── Audio artifacts (ffprobe + waveform thumbnail) ─────────────────

  /**
   * Audio path (Serpent-0x5 / Serpent-690060): extract metadata, then store a
   * grid `thumbnail` from embedded album art when present, otherwise a
   * waveform PNG. Viewer strip stays a wide waveform (`video_poster`).
   * Playback uses the native source via `serpent://source` — no proxy needed.
   */
    async generateAudioArtifacts(this: LibraryServiceHost, 
    input: { libraryId: string; assetId: string },
    openLibrary: OpenLibrary,
    assetPath: string,
    revisionId: string,
    execution: MediaExecutionContext,
  ): Promise<{ artifactId: string }> {
    const ffprobePath = resolveFfprobePath();
    const ffmpegPath = resolveFfmpegPath();
    const artifactsDir = this.artifactsDir(openLibrary);
    mkdirSync(artifactsDir, { recursive: true });

    let hasAttachedPicture = false;
    try {
      const probe = await this.probeVideoMetadataForRevision(
        input, openLibrary, assetPath, revisionId, ffprobePath, execution,
      );
      hasAttachedPicture = probe?.hasAttachedPicture ?? false;
    } catch (error) {
      const resourceError = asMediaResourceExhaustedError(error, 'ffmpeg-audio');
      if (resourceError) throw resourceError;
      this.diagnose('audio-probe', error, { libraryId: input.libraryId, assetId: input.assetId });
    }

    const preferCover = this.audioPreviewPrefersCover;
    let thumbnailArtifactId: string | null = null;
    if (preferCover && hasAttachedPicture) {
      try {
        thumbnailArtifactId = await this.generateAudioAlbumCoverThumbnail(
          input,
          openLibrary,
          assetPath,
          revisionId,
          ffmpegPath,
          artifactsDir,
          execution,
        );
      } catch (error) {
        const resourceError = asMediaResourceExhaustedError(error, 'ffmpeg-audio-cover');
        if (resourceError) throw resourceError;
        this.diagnose('audio-album-cover', error, {
          libraryId: input.libraryId,
          assetId: input.assetId,
        });
      }
    }

    if (!thumbnailArtifactId) {
      try {
        thumbnailArtifactId = await this.generateAudioWaveformPng(
          input,
          openLibrary,
          assetPath,
          revisionId,
          ffmpegPath,
          artifactsDir,
          execution,
          {
            kind: 'thumbnail',
            width: AUDIO_WAVEFORM_COVER_WIDTH,
            height: AUDIO_WAVEFORM_COVER_HEIGHT,
            flattenBackground: { ...AUDIO_WAVEFORM_COVER_BACKGROUND },
            forcedWaveform: hasAttachedPicture && !preferCover,
          },
        );
      } catch (error) {
        const resourceError = asMediaResourceExhaustedError(error, 'ffmpeg-audio-waveform');
        if (resourceError) throw resourceError;
        this.diagnose('audio-waveform', error, { libraryId: input.libraryId, assetId: input.assetId });
      }
    }

    try {
      await this.generateAudioWaveformPng(
        input,
        openLibrary,
        assetPath,
        revisionId,
        ffmpegPath,
        artifactsDir,
        execution,
        {
          kind: 'video_poster',
          width: AUDIO_WAVEFORM_VIEWER_WIDTH,
          height: AUDIO_WAVEFORM_VIEWER_HEIGHT,
          // Viewer shell paints theme --pane; flatten to near-black so fill
          // stretch does not flash a light letterbox fringe.
          flattenBackground: { r: 0x1a, g: 0x1c, b: 0x1f },
        },
      );
    } catch (error) {
      const resourceError = asMediaResourceExhaustedError(error, 'ffmpeg-audio-viewer-waveform');
      if (resourceError) throw resourceError;
      this.diagnose('audio-waveform-viewer', error, {
        libraryId: input.libraryId,
        assetId: input.assetId,
      });
    }

    if (!thumbnailArtifactId) {
      throw new LibraryServiceError('INTERNAL_ERROR', {
        reason: 'MEDIA_PROCESSING_FAILED',
      });
    }

    return { artifactId: thumbnailArtifactId };
  },

  /**
   * Extract the attached picture stream and store it as the grid `thumbnail`
   * (Serpent-690060). Uses the same 512px-inside encode as image cards so
   * album art keeps its aspect instead of being flattened onto the 4:3
   * waveform stage.
   */
    async generateAudioAlbumCoverThumbnail(this: LibraryServiceHost, 
    input: { libraryId: string; assetId: string },
    openLibrary: OpenLibrary,
    assetPath: string,
    revisionId: string,
    ffmpegPath: string,
    artifactsDir: string,
    execution: MediaExecutionContext,
  ): Promise<string | null> {
    const artifactId = randomUUID();
    let artifactRelPath = `${artifactId}.jpg`;
    let artifactAbsPath = path.join(artifactsDir, artifactRelPath);
    const tempAbsPath = path.join(artifactsDir, `${artifactId}.cover-tmp.png`);

    try {
      const result = await this.runFfmpeg(ffmpegPath, [
        '-y',
        '-i', assetPath,
        '-an',
        '-map', '0:v:0',
        '-frames:v', '1',
        '-update', '1',
        tempAbsPath,
      ], { signal: execution.signal });

      if (result.exitCode !== 0) {
        throw new Error(
          `ffmpeg album-cover extract exited with code ${result.exitCode}: ${result.stderr.slice(-200)}`,
        );
      }

      const { inputWidth, inputHeight, mimeType } = await runSharpDecoder(
        execution.signal,
        execution.lane,
        async () => {
          const sharp = this.options.sharpFn ?? requireSharp();
          const pipeline = sharp(tempAbsPath, {
            failOn: 'none',
            sequentialRead: false,
            limitInputPixels: false,
          });
          const metadata = await pipeline.metadata();
          const swapsDimensions = metadata.orientation !== undefined
            && metadata.orientation >= 5
            && metadata.orientation <= 8;
          const inputWidth = swapsDimensions ? (metadata.height ?? 0) : (metadata.width ?? 0);
          const inputHeight = swapsDimensions ? (metadata.width ?? 0) : (metadata.height ?? 0);
          if (inputWidth <= 0 || inputHeight <= 0) {
            throw new Error('Attached picture has no usable pixel size.');
          }
          const hasAlpha =
            (metadata as { hasAlpha?: boolean }).hasAlpha === true ||
            (metadata as { channels?: number }).channels === 4;
          artifactRelPath = hasAlpha ? `${artifactId}.webp` : `${artifactId}.jpg`;
          artifactAbsPath = path.join(artifactsDir, artifactRelPath);
          const sized = pipeline
            .rotate()
            .toColourspace('srgb')
            .resize({
              width: 512,
              height: 512,
              fit: 'inside',
              withoutEnlargement: true,
            });
          try {
            if (hasAlpha) {
              await sized.webp({ quality: 80 }).toFile(artifactAbsPath);
            } else {
              await sized.jpeg({ quality: 72 }).toFile(artifactAbsPath);
            }
          } finally {
            sized.destroy?.();
            pipeline.destroy?.();
          }
          return {
            inputWidth,
            inputHeight,
            mimeType: hasAlpha ? 'image/webp' : 'image/jpeg',
          };
        },
        {
          width: 512,
          height: 512,
        },
      );

      rmSync(tempAbsPath, { force: true });

      const outputStat = statSync(artifactAbsPath);
      if (!this.audioPreviewPrefersCover) {
        rmSync(artifactAbsPath, { force: true });
        return null;
      }
      openLibrary.connection
        .prepare(
          `INSERT INTO revision_artifacts
             (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
              width, height, generator_version, status, generated_at)
           VALUES (?, ?, 'thumbnail', ?, ?, ?, ?, ?, ?, 'ready', ?)`,
        )
        .run(
          artifactId,
          revisionId,
          mimeType,
          outputStat.size,
          artifactRelPath,
          inputWidth || null,
          inputHeight || null,
          AUDIO_WAVEFORM_GENERATOR,
          new Date().toISOString(),
        );

      return artifactId;
    } catch (error) {
      rmSync(tempAbsPath, { force: true });
      rmSync(artifactAbsPath, { force: true });
      throw error;
    }
  },

  /**
   * Render a mono waveform PNG for grid cover (`thumbnail`) or viewer strip
   * (`video_poster` for audio — Serpent-vlx).
   */
    async generateAudioWaveformPng(this: LibraryServiceHost, 
    input: { libraryId: string; assetId: string },
    openLibrary: OpenLibrary,
    assetPath: string,
    revisionId: string,
    ffmpegPath: string,
    artifactsDir: string,
    execution: MediaExecutionContext,
    options: {
      kind: 'thumbnail' | 'video_poster';
      width: number;
      height: number;
      flattenBackground: { r: number; g: number; b: number };
      forcedWaveform?: boolean;
    },
  ): Promise<string> {
    const artifactId = randomUUID();
    const artifactRelPath = `${artifactId}.png`;
    const artifactAbsPath = path.join(artifactsDir, artifactRelPath);
    const tempAbsPath = path.join(artifactsDir, `${artifactId}.wave-tmp.png`);

    try {
      const result = await this.runFfmpeg(ffmpegPath, [
        '-y',
        '-i', assetPath,
        '-filter_complex',
        `aformat=channel_layouts=mono,compand,showwavespic=s=${options.width}x${options.height}:colors=${AUDIO_WAVEFORM_COVER_STROKE}:scale=sqrt`,
        '-frames:v', '1',
        '-update', '1',
        tempAbsPath,
      ], { signal: execution.signal });

      if (result.exitCode !== 0) {
        throw new Error(
          `ffmpeg waveform exited with code ${result.exitCode}: ${result.stderr.slice(-200)}`,
        );
      }

      await runSharpDecoder(execution.signal, execution.lane, async () => {
        const sharp = this.options.sharpFn ?? requireSharp();
        const flatten = sharp(tempAbsPath).flatten?.({
          background: { ...options.flattenBackground },
        });
        if (!flatten?.png || !flatten.toFile) {
          throw new Error('Sharp flatten/png API unavailable for waveform covers.');
        }
        await flatten.png().toFile(artifactAbsPath);
      }, {
        width: options.width,
        height: options.height,
      });
      rmSync(tempAbsPath, { force: true });

      const outputStat = statSync(artifactAbsPath);
      openLibrary.connection
        .prepare(
          `INSERT INTO revision_artifacts
             (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
              width, height, generator_version, status, generated_at)
           VALUES (?, ?, ?, 'image/png', ?, ?, ?, ?, ?, 'ready', ?)`,
        )
        .run(
          artifactId,
          revisionId,
          options.kind,
          outputStat.size,
          artifactRelPath,
          options.width,
          options.height,
          options.forcedWaveform
            ? `${AUDIO_WAVEFORM_GENERATOR}+${AUDIO_FORCED_WAVEFORM_GENERATOR_MARK}`
            : AUDIO_WAVEFORM_GENERATOR,
          new Date().toISOString(),
        );

      return artifactId;
    } catch (error) {
      rmSync(tempAbsPath, { force: true });
      rmSync(artifactAbsPath, { force: true });
      this.writeFailedArtifact(
        openLibrary,
        artifactId,
        revisionId,
        options.kind,
        'image/png',
        artifactRelPath,
        AUDIO_WAVEFORM_GENERATOR,
        error,
      );
      throw error;
    }
  },

  // ── Video artifacts (ffprobe + ffmpeg) ─────────────────────────────

  /**
   * Generate a video poster and its revision's full metadata from one ffprobe.
   * The durable metadata job reuses the same in-flight or persisted result;
   * the poster falls back to a duration-only probe only when full metadata is
   * unavailable or has no usable duration.
   * Returns the poster artifact ID (the primary visual thumbnail).
   */
    async generateVideoArtifacts(this: LibraryServiceHost, 
    input: { libraryId: string; assetId: string },
    openLibrary: OpenLibrary,
    assetPath: string,
    revisionId: string,
    execution: MediaExecutionContext,
    includeMetadata: boolean,
  ): Promise<{ artifactId: string }> {
    const ffprobePath = resolveFfprobePath();
    const ffmpegPath = resolveFfmpegPath();
    const artifactsDir = this.artifactsDir(openLibrary);
    mkdirSync(artifactsDir, { recursive: true });

    let posterArtifactId: string | null = null;
    let durationSec: number | null = null;

    try {
      // Queue poster jobs used to run a duration-only ffprobe while the
      // separate metadata job ran a full ffprobe for the same revision. A
      // shared full probe supplies both the poster seek point and Inspector
      // metadata without waiting for another queue job.
      const probed = await this.probeVideoMetadataForRevision(
        input, openLibrary, assetPath, revisionId, ffprobePath, execution,
      );
      durationSec = probed && probed.durationSec > 0 ? probed.durationSec : null;
    } catch (error) {
      const resourceError = asMediaResourceExhaustedError(error, 'ffprobe');
      if (resourceError) throw resourceError;
      this.diagnose(
        includeMetadata ? 'video-probe' : 'video-poster-metadata-probe',
        error,
        { libraryId: input.libraryId, assetId: input.assetId },
      );
      // Continue with the poster even if full metadata probing fails. The
      // poster helper can still make a duration-only attempt.
    }

    // 2. Video poster
    try {
      posterArtifactId = await this.generateVideoPoster(
        input, openLibrary, assetPath, revisionId, ffmpegPath, ffprobePath,
        artifactsDir, execution, durationSec,
      );
    } catch (error) {
      const resourceError = asMediaResourceExhaustedError(error, 'ffmpeg-video-poster');
      if (resourceError) throw resourceError;
      this.diagnose('video-poster', error, { libraryId: input.libraryId, assetId: input.assetId });
      // Continue with remaining artifacts
    }

    if (!posterArtifactId) {
      throw new LibraryServiceError('INTERNAL_ERROR', {
        reason: 'MEDIA_PROCESSING_FAILED',
      });
    }

    return { artifactId: posterArtifactId };
  },

  enqueueVideoMetadataJob(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    assetId: string,
    revisionId: string,
    priority: number,
  ): void {
    if (this.mediaQueueControl(openLibrary).isPaused()) return;
    const asset = openLibrary.connection
      .prepare(
        `SELECT location_kind, linked_folder_id, relative_file_path,
                current_revision_id, availability
           FROM assets
          WHERE asset_id = ? AND deleted_at IS NULL`,
      )
      .get(assetId) as {
        location_kind: 'managed' | 'linked';
        linked_folder_id: string | null;
        relative_file_path: string;
        current_revision_id: string | null;
        availability: 'available' | 'missing';
      } | undefined;
    if (!asset || this.isExplicitlyIgnored(
      openLibrary,
      asset.location_kind,
      asset.linked_folder_id,
      asset.relative_file_path,
      'asset',
    )) return;
    const terminalArtifact = openLibrary.connection.prepare(
      `SELECT artifact_id, status FROM revision_artifacts WHERE revision_id = ? AND kind = 'extracted_metadata'
        AND status IN ('ready', 'failed') AND invalidated_at IS NULL
        AND generator_version = ? LIMIT 1`,
    ).get(revisionId, FFMPEG_METADATA_GENERATOR) as { artifact_id: string; status: 'ready' | 'failed' } | undefined;
    const active = openLibrary.connection.prepare(
      `SELECT job_id FROM jobs WHERE asset_id = ? AND revision_id = ? AND kind = 'extract_metadata'
        AND status IN ('queued', 'running', 'paused') LIMIT 1`,
    ).get(assetId, revisionId) as { job_id: string } | undefined;
    const admission = admitArtifactJob({
      assetId,
      revisionId,
      currentRevisionId: asset.current_revision_id,
      mediaType: LibraryServiceState.detectMediaType(asset.relative_file_path),
      jobKind: 'extract_metadata',
      availability: asset.availability,
      ignored: false,
      readyArtifact: terminalArtifact?.status === 'ready',
      failedArtifact: terminalArtifact?.status === 'failed',
      activeJob: active !== undefined,
    });
    if (!admission.admitted) return;
    const now = new Date().toISOString();
    openLibrary.connection.prepare(
      `INSERT INTO jobs
         (job_id, library_id, asset_id, revision_id, kind, status, priority, progress,
          attempt_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'extract_metadata', 'queued', ?, 0.0, 0, ?, ?)`,
    ).run(randomUUID(), openLibrary.summary.libraryId, assetId, revisionId, priority, now, now);
  },

  /**
   * Enqueue bounded RAW technical-metadata work without coupling it to the
   * card thumbnail. Header-only artifacts are intentionally not terminal:
   * they provide layout dimensions, but the Inspector still needs the later
   * EXIF/IPTC/XMP projection. A successful no-metadata job is terminal at the
   * job layer so unsupported/metadata-less camera files do not requeue on
   * every browse refresh. The queue also persists a normalized, empty
   * metadata artifact so the terminal state is visible to readers.
   */
    requeueRawImageMetadataJobs(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    options: { assetIds?: readonly string[]; limit: number; extensions?: 'raw' | 'embedded' },
  ): { admitted: number; probed: number } {
    const selectedIds = [...new Set(options.assetIds ?? [])].slice(0, 500);
    const selectedSql = selectedIds.length > 0
      ? `AND a.asset_id IN (${selectedIds.map(() => '?').join(',')})`
      : '';
    const extensionMatch = options.extensions === 'embedded'
      ? embeddedImageMetadataExtensionMatchSql(openLibrary.connection, 'a')
      : rawImageExtensionMatchSql(openLibrary.connection, 'a');
    const limit = Math.max(1, Math.min(500, Math.trunc(options.limit)));
    const retryCutoff = new Date(Date.now() - RAW_IMAGE_METADATA_RETRY_DELAY_MS).toISOString();
    const retryRows = openLibrary.connection
      .prepare(
        `SELECT j.job_id
           FROM jobs j
           JOIN assets a ON a.asset_id = j.asset_id
          WHERE j.library_id = ?
            AND j.kind = 'extract_metadata'
            AND j.status = 'failed'
            AND j.error_code = 'RAW_METADATA_EXTRACTION_FAILED'
            AND j.attempt_count < ?
            AND j.updated_at <= ?
            AND a.deleted_at IS NULL
            AND a.current_revision_id = j.revision_id
            AND a.availability = 'available'
            ${selectedSql}
            AND NOT EXISTS (
              SELECT 1 FROM linked_folders loff
               WHERE loff.folder_id = a.linked_folder_id
                 AND loff.status = 'offline'
            )
            AND ${extensionMatch.sql}
            AND ${this.explicitIgnoreSql(openLibrary.connection, 'a')}
            AND NOT EXISTS (
              SELECT 1 FROM revision_artifacts complete_metadata
               WHERE complete_metadata.revision_id = a.current_revision_id
                 AND complete_metadata.kind = 'extracted_metadata'
                 AND complete_metadata.status = 'ready'
                 AND complete_metadata.invalidated_at IS NULL
                 AND complete_metadata.generator_version = ?
            )
            AND NOT EXISTS (
              SELECT 1 FROM revision_artifacts failed_metadata
               WHERE failed_metadata.revision_id = a.current_revision_id
                 AND failed_metadata.kind = 'extracted_metadata'
                 AND failed_metadata.status = 'failed'
                 AND failed_metadata.invalidated_at IS NULL
            )
          ORDER BY j.updated_at, j.job_id
          LIMIT ?`,
      )
      .all(
        openLibrary.summary.libraryId,
        RAW_IMAGE_METADATA_MAX_ATTEMPTS,
        retryCutoff,
        ...selectedIds,
        ...extensionMatch.params,
        EMBEDDED_IMAGE_METADATA_GENERATOR,
        limit,
      ) as Array<{ job_id: string }>;
    if (retryRows.length === 0) return { admitted: 0, probed: 0 };
    const now = new Date().toISOString();
    const requeue = openLibrary.connection.prepare(
      `UPDATE jobs
          SET status = 'queued', progress = 0.0,
              error_code = NULL, error_detail = NULL, updated_at = ?
        WHERE job_id = ? AND status = 'failed'`,
    );
    let admitted = 0;
    openLibrary.connection.transaction(() => {
      for (const row of retryRows) admitted += requeue.run(now, row.job_id).changes;
    })();
    return { admitted, probed: retryRows.length };
  },

  /** Requeue only due RAW failures; this path never probes the catalog cursor. */
    requeueRawImageMetadataBackfillRetries(this: LibraryServiceHost, libraryId: string, limit = 256): number {
    const openLibrary = this.requireOpenLibrary(libraryId);
    if (this.mediaQueueControl(openLibrary).isPaused()) return 0;
    if (!columnsFor(openLibrary.connection, 'revision_artifacts').has('status')) return 0;
    const pending = Number((openLibrary.connection
      .prepare(
        `SELECT COUNT(*) AS count
           FROM jobs
          WHERE library_id = ?
            AND kind = 'extract_metadata'
            AND status IN ('queued', 'running', 'paused')`,
      )
      .get(libraryId) as { count: number } | undefined)?.count ?? 0);
    const available = Math.max(0, Math.min(500, Math.trunc(limit)) - pending);
    if (available === 0) return 0;
    return this.requeueRawImageMetadataJobs(openLibrary, { limit: available }).admitted;
  },

  /**
   * A ready extracted_metadata row whose width or height is not a positive
   * pixel size was a failed probe (commonly an EXIF stub of 0×0). It must not
   * stay terminal: invalidate it and put the metadata job back on the queue
   * so the container header can replace it.
   */
    requeueNonPositiveExtractedImageDimensions(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    options: {
      assetIds: readonly string[];
      extension: { sql: string; params: readonly string[] };
      limit: number;
    },
  ): void {
    const selectedSql = options.assetIds.length > 0
      ? `AND a.asset_id IN (${options.assetIds.map(() => '?').join(',')})`
      : '';
    const rows = openLibrary.connection
      .prepare(
        `SELECT ra.artifact_id, a.current_revision_id AS revision_id
           FROM assets a
           JOIN revision_artifacts ra ON ra.revision_id = a.current_revision_id
          WHERE a.deleted_at IS NULL
            AND a.current_revision_id IS NOT NULL
            AND a.availability = 'available'
            ${selectedSql}
            AND ${options.extension.sql}
            AND ra.kind = 'extracted_metadata'
            AND ra.status = 'ready'
            AND ra.invalidated_at IS NULL
            AND (
              (ra.width IS NOT NULL AND ra.width <= 0)
              OR (ra.height IS NOT NULL AND ra.height <= 0)
            )
          LIMIT ?`,
      )
      .all(
        ...options.assetIds,
        ...options.extension.params,
        options.limit,
      ) as Array<{ artifact_id: string; revision_id: string }>;
    if (rows.length === 0) return;
    const now = new Date().toISOString();
    const invalidate = openLibrary.connection.prepare(
      `UPDATE revision_artifacts
          SET invalidated_at = ?
        WHERE artifact_id = ?
          AND invalidated_at IS NULL`,
    );
    const requeue = openLibrary.connection.prepare(
      `UPDATE jobs
          SET status = 'queued', progress = 0.0,
              error_code = NULL, error_detail = NULL, updated_at = ?
        WHERE revision_id = ?
          AND kind = 'extract_metadata'
          AND status IN ('succeeded', 'failed', 'cancelled')`,
    );
    openLibrary.connection.transaction(() => {
      for (const row of rows) {
        invalidate.run(now, row.artifact_id);
        requeue.run(now, row.revision_id);
      }
    })();
  },

  enqueueRawImageMetadataJobs(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    options: {
      assetIds?: readonly string[];
      limit?: number;
      /** The same durable job kind serves RAW and common image containers. */
      extensions?: 'raw' | 'embedded';
    } = {},
  ): RawMetadataBackfillProbeOutcome {
    if (this.mediaQueueControl(openLibrary).isPaused()) return { admitted: 0, probed: 0, budgetCapped: true };
    const targeted = options.assetIds !== undefined;
    const isBackfill = options.extensions !== 'embedded' && !targeted;
    const selectedIds = [...new Set(options.assetIds ?? [])].slice(0, 500);
    if (targeted && selectedIds.length === 0) {
      return { admitted: 0, probed: 0, budgetCapped: true };
    }
    const selectedSql = selectedIds.length > 0
      ? `AND a.asset_id IN (${selectedIds.map(() => '?').join(',')})`
      : '';
    const extensionMatch = options.extensions === 'embedded'
      ? embeddedImageMetadataExtensionMatchSql(openLibrary.connection, 'a')
      : rawImageExtensionMatchSql(openLibrary.connection, 'a');
    this.requeueNonPositiveExtractedImageDimensions(openLibrary, {
      assetIds: selectedIds,
      extension: extensionMatch,
      limit: options.limit === undefined
        ? 64
        : Math.max(1, Math.min(64, Math.trunc(options.limit))),
    });
    // Metadata is a secondary Inspector aid. Keep each enqueue call bounded;
    // the regular background scheduler will admit the next batch after the
    // primary thumbnail wave yields.
    const limit = options.limit === undefined
      ? 256
      : Math.max(1, Math.min(500, Math.trunc(options.limit)));
    // Backfill is a secondary maintenance lane. Keep its durable queue bounded
    // so each scheduler turn does not rescan every asset while hundreds of
    // metadata jobs are already waiting. The jobs library/status index makes
    // this count cheap; explicit asset requests bypass the cap so visible or
    // newly-mutated assets still receive immediate derived work.
    const pendingMetadataCount = options.assetIds === undefined
      ? Number((openLibrary.connection
          .prepare(
            `SELECT COUNT(*) AS count
               FROM jobs
              WHERE library_id = ?
                AND kind = 'extract_metadata'
                AND status IN ('queued', 'running', 'paused')`,
          )
          .get(openLibrary.summary.libraryId) as { count: number } | undefined)?.count ?? 0)
      : 0;
    const availableAdmissionLimit = Math.max(0, limit - pendingMetadataCount);
    // 全局上限已满：本轮 0 结果是「排队预算用尽」而不是「候选扫完」，不得据此标记
    // exhausted（Serpent-288cd9）。
    if (availableAdmissionLimit === 0) {
      return { admitted: 0, probed: 0, budgetCapped: true };
    }
    const admissionToken = isBackfill ? this.rawMetadataBackfillToken(openLibrary) : null;
    const persistedAdmission = isBackfill
      ? this.getRawMetadataBackfillAdmissionState(openLibrary.summary.libraryId)
      : null;
    const admissionStateMatches = admissionToken !== null
      && persistedAdmission?.token === admissionToken;
    if (admissionStateMatches && persistedAdmission?.exhausted) {
      return { admitted: 0, probed: 0, budgetCapped: false };
    }
    const cursorAssetId = admissionStateMatches ? persistedAdmission?.cursorAssetId ?? null : null;
    const cursorSql = isBackfill && cursorAssetId !== null
      ? 'AND a.asset_id > ?'
      : '';
    const cursorParams = cursorSql === '' ? [] : [cursorAssetId];
    const retryAdmission = this.requeueRawImageMetadataJobs(openLibrary, {
      ...(targeted ? { assetIds: selectedIds } : {}),
      ...(options.extensions === undefined ? {} : { extensions: options.extensions }),
      limit: availableAdmissionLimit,
    });
    const retryRows = retryAdmission.probed;
    let enqueued = retryAdmission.admitted;
    const now = new Date().toISOString();
    const remainingLimit = Math.max(0, availableAdmissionLimit - enqueued);
    if (remainingLimit === 0) {
      return { admitted: enqueued, probed: retryRows, budgetCapped: true };
    }
    const rows = openLibrary.connection
      .prepare(
        `SELECT a.asset_id, a.current_revision_id
           FROM assets a
          WHERE a.deleted_at IS NULL
            AND a.current_revision_id IS NOT NULL
            AND a.availability = 'available'
            ${selectedSql}
            ${cursorSql}
            AND NOT EXISTS (
              SELECT 1 FROM linked_folders loff
               WHERE loff.folder_id = a.linked_folder_id
                 AND loff.status = 'offline'
            )
            AND ${extensionMatch.sql}
            AND ${this.explicitIgnoreSql(openLibrary.connection, 'a')}
            AND NOT EXISTS (
              SELECT 1 FROM jobs active
               WHERE active.library_id = ?
                 AND active.asset_id = a.asset_id
                 AND active.revision_id = a.current_revision_id
                 AND active.kind = 'extract_metadata'
                 AND active.status IN ('queued', 'running', 'paused')
            )
            AND NOT EXISTS (
              SELECT 1 FROM jobs terminal
               WHERE terminal.library_id = ?
                 AND terminal.asset_id = a.asset_id
                 AND terminal.revision_id = a.current_revision_id
                 AND terminal.kind = 'extract_metadata'
                 AND terminal.status = 'succeeded'
            )
            AND NOT EXISTS (
              SELECT 1 FROM jobs failed_retry
               WHERE failed_retry.library_id = ?
                 AND failed_retry.asset_id = a.asset_id
                 AND failed_retry.revision_id = a.current_revision_id
                 AND failed_retry.kind = 'extract_metadata'
                 AND failed_retry.status = 'failed'
                 AND failed_retry.error_code = 'RAW_METADATA_EXTRACTION_FAILED'
            )
            AND NOT EXISTS (
              SELECT 1 FROM revision_artifacts complete_metadata
               WHERE complete_metadata.revision_id = a.current_revision_id
                 AND complete_metadata.kind = 'extracted_metadata'
                 AND complete_metadata.status = 'ready'
                 AND complete_metadata.invalidated_at IS NULL
                 AND complete_metadata.generator_version = ?
            )
            AND NOT EXISTS (
              SELECT 1 FROM revision_artifacts failed_metadata
               WHERE failed_metadata.revision_id = a.current_revision_id
                 AND failed_metadata.kind = 'extracted_metadata'
                 AND failed_metadata.status = 'failed'
                 AND failed_metadata.invalidated_at IS NULL
            )
          ${isBackfill ? 'ORDER BY a.asset_id' : 'ORDER BY a.created_at DESC, a.relative_file_path'}
          LIMIT ?`,
      )
      .all(
        ...selectedIds,
        ...cursorParams,
        ...extensionMatch.params,
        openLibrary.summary.libraryId,
        openLibrary.summary.libraryId,
        openLibrary.summary.libraryId,
        EMBEDDED_IMAGE_METADATA_GENERATOR,
        remainingLimit,
      ) as Array<{ asset_id: string; current_revision_id: string }>;
    // A change observed between the token sampled at admission and the end
    // of the candidate read invalidates this page. Do not mark that newer
    // token exhausted or carry a cursor across the concurrent mutation.
    const tokenAfterProbe = isBackfill ? this.rawMetadataBackfillToken(openLibrary) : null;
    if (rows.length === 0) {
      if (isBackfill && admissionToken !== null) {
        // Preserve a cursor only when the token stayed stable during the
        // probe. A concurrent catalog mutation must restart from the keyset
        // boundary on the next token.
        const postToken = this.rawMetadataBackfillToken(openLibrary);
        if (postToken !== null) {
          const probeWasStable = tokenAfterProbe !== null
            && this.rawMetadataBackfillPostTokenMatchesOwnWrites(
              admissionToken,
              tokenAfterProbe,
            )
            && this.rawMetadataBackfillPostTokenMatchesOwnWrites(
              tokenAfterProbe,
              postToken,
            );
          this.persistRawMetadataBackfillAdmissionState(openLibrary, {
            token: postToken,
            cursorAssetId: probeWasStable ? cursorAssetId : null,
            exhausted: probeWasStable,
          });
        }
      }
      return {
        admitted: enqueued,
        probed: retryRows,
        budgetCapped: targeted,
      };
    }

    const insert = openLibrary.connection.prepare(
      `INSERT INTO jobs
         (job_id, library_id, asset_id, revision_id, kind, status, priority,
          progress, attempt_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'extract_metadata', 'queued', -25, 0.0, 0, ?, ?)`,
    );
    openLibrary.connection.transaction(() => {
      for (const row of rows) {
        const admission = admitArtifactJob({
          assetId: row.asset_id,
          revisionId: row.current_revision_id,
          currentRevisionId: row.current_revision_id,
          mediaType: 'image',
          jobKind: 'extract_metadata',
          availability: 'available',
          ignored: false,
          readyArtifact: false,
          failedArtifact: false,
          activeJob: false,
        });
        if (!admission.admitted) continue;
        enqueued += insert.run(
          randomUUID(),
          openLibrary.summary.libraryId,
          row.asset_id,
          row.current_revision_id,
          now,
          now,
        ).changes;
      }
    })();
    const budgetCapped = targeted || rows.length >= remainingLimit;
    if (isBackfill && admissionToken !== null) {
      const postToken = this.rawMetadataBackfillToken(openLibrary);
      if (postToken !== null) {
        const probeWasStable = tokenAfterProbe !== null
          && this.rawMetadataBackfillPostTokenMatchesOwnWrites(
            admissionToken,
            tokenAfterProbe,
          )
          && this.rawMetadataBackfillPostTokenMatchesOwnWrites(
            tokenAfterProbe,
            postToken,
          );
        this.persistRawMetadataBackfillAdmissionState(openLibrary, {
          token: postToken,
          cursorAssetId: probeWasStable
            ? rows.at(-1)?.asset_id ?? cursorAssetId
            : null,
          exhausted: probeWasStable && !budgetCapped,
        });
      }
    }
    return {
      admitted: enqueued,
      probed: retryRows + rows.length,
      // 候选填满预算说明可能还有下一批；定向探测与全局上限一律不参与判定。
      budgetCapped,
    };
  },

  /**
   * Admit the next bounded RAW metadata batch for the idle secondary pump.
   * This is intentionally separate from visible thumbnail admission so a
   * large RAW catalogue is eventually drained without expanding the card
   * queue or putting EXIF work on the first-content path.
   */
    enqueueRawImageMetadataBackfill(this: LibraryServiceHost, 
    libraryId: string,
    limit = 256,
  ): RawMetadataBackfillProbeOutcome {
    const openLibrary = this.requireOpenLibrary(libraryId);
    if (!columnsFor(openLibrary.connection, 'revision_artifacts').has('status')) {
      return { admitted: 0, probed: 0, budgetCapped: true };
    }
    return this.enqueueRawImageMetadataJobs(openLibrary, { limit });
  },

  /** Return the delay before an eligible transient RAW metadata failure may retry. */
    rawImageMetadataRetryDelayMs(this: LibraryServiceHost, libraryId: string): number | null {
    const openLibrary = this.requireOpenLibrary(libraryId);
    // Leniently opened pre-status libraries cannot have durable metadata job
    // state. The secondary scheduler must treat them as having no retryable
    // RAW work instead of issuing a schema-incompatible query on every pump.
    if (!columnsFor(openLibrary.connection, 'revision_artifacts').has('status')) return null;
    const extensionMatch = embeddedImageMetadataExtensionMatchSql(openLibrary.connection, 'a');
    const row = openLibrary.connection
      .prepare(
        `SELECT MIN(j.updated_at) AS updated_at
           FROM jobs j
           JOIN assets a ON a.asset_id = j.asset_id
          WHERE j.library_id = ?
            AND j.kind = 'extract_metadata'
            AND j.status = 'failed'
            AND j.error_code = 'RAW_METADATA_EXTRACTION_FAILED'
            AND j.attempt_count < ?
            AND a.deleted_at IS NULL
            AND a.current_revision_id = j.revision_id
            AND a.availability = 'available'
            AND NOT EXISTS (
              SELECT 1 FROM linked_folders loff
               WHERE loff.folder_id = a.linked_folder_id
                 AND loff.status = 'offline'
            )
            AND ${extensionMatch.sql}
            AND ${this.explicitIgnoreSql(openLibrary.connection, 'a')}
            AND NOT EXISTS (
              SELECT 1 FROM revision_artifacts complete_metadata
               WHERE complete_metadata.revision_id = a.current_revision_id
                 AND complete_metadata.kind = 'extracted_metadata'
                 AND complete_metadata.status = 'ready'
                 AND complete_metadata.invalidated_at IS NULL
                 AND complete_metadata.generator_version = ?
            )
            AND NOT EXISTS (
              SELECT 1 FROM revision_artifacts failed_metadata
               WHERE failed_metadata.revision_id = a.current_revision_id
                 AND failed_metadata.kind = 'extracted_metadata'
                 AND failed_metadata.status = 'failed'
                 AND failed_metadata.invalidated_at IS NULL
            )`,
      )
      .get(
        openLibrary.summary.libraryId,
        RAW_IMAGE_METADATA_MAX_ATTEMPTS,
        ...extensionMatch.params,
        EMBEDDED_IMAGE_METADATA_GENERATOR,
      ) as { updated_at: string | null } | undefined;
    if (!row?.updated_at) return null;
    const updatedAt = Date.parse(row.updated_at);
    if (!Number.isFinite(updatedAt)) return null;
    return Math.max(0, updatedAt + RAW_IMAGE_METADATA_RETRY_DELAY_MS - Date.now());
  },

  enqueuePaletteJob(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    assetId: string,
    revisionId: string,
    priority: number,
  ): boolean {
    if (this.mediaQueueControl(openLibrary).isPaused()) return false;
    const artifactColumns = columnsFor(openLibrary.connection, 'revision_artifacts');
    const sourceDimensionColumns = artifactColumns.has('width') && artifactColumns.has('height')
      ? `,
                (SELECT source_metadata.width
                   FROM revision_artifacts source_metadata
                  WHERE source_metadata.revision_id = a.current_revision_id
                    AND source_metadata.kind = 'extracted_metadata'
                    AND source_metadata.status = 'ready'
                    AND source_metadata.invalidated_at IS NULL
                  ORDER BY source_metadata.generated_at DESC
                  LIMIT 1) AS source_width,
                (SELECT source_metadata.height
                   FROM revision_artifacts source_metadata
                  WHERE source_metadata.revision_id = a.current_revision_id
                    AND source_metadata.kind = 'extracted_metadata'
                    AND source_metadata.status = 'ready'
                    AND source_metadata.invalidated_at IS NULL
                  ORDER BY source_metadata.generated_at DESC
                  LIMIT 1) AS source_height`
      : ', NULL AS source_width, NULL AS source_height';
    const asset = openLibrary.connection
      .prepare(
        `SELECT a.location_kind, a.linked_folder_id, a.relative_file_path,
                a.current_revision_id, a.availability,
                source_revision.byte_size AS source_byte_size
                ${sourceDimensionColumns}
           FROM assets a
           LEFT JOIN revisions source_revision
             ON source_revision.revision_id = a.current_revision_id
          WHERE a.asset_id = ? AND a.deleted_at IS NULL`,
      )
    .get(assetId) as {
      location_kind: 'managed' | 'linked';
      linked_folder_id: string | null;
      relative_file_path: string;
      current_revision_id: string | null;
      availability: 'available' | 'missing';
      source_byte_size: number | null;
      source_width: number | null;
      source_height: number | null;
    } | undefined;
    if (!asset || this.isExplicitlyIgnored(
      openLibrary,
      asset.location_kind,
      asset.linked_folder_id,
      asset.relative_file_path,
      'asset',
    )) return false;
    if (!this.isPaletteEligibleAsset(openLibrary, assetId, revisionId)) {
      return false;
    }
    const source = openLibrary.connection.prepare(
      `SELECT artifact_id FROM revision_artifacts
        WHERE revision_id = ?
          AND kind IN ('thumbnail', 'video_poster')
          AND status = 'ready'
          AND invalidated_at IS NULL
        LIMIT 1`,
    ).get(revisionId);
    const sourceDirect = isSourceDirectPreview({
      fileName: asset.relative_file_path,
      mediaType: LibraryServiceState.toSummaryMediaType(
        LibraryServiceState.detectMediaType(asset.relative_file_path),
      ),
      byteSize: asset.source_byte_size ?? 0,
      width: asset.source_width,
      height: asset.source_height,
    });
    if (!source && !sourceDirect) return false;
    const terminal = openLibrary.connection.prepare(
      `SELECT artifact_id, status FROM revision_artifacts
        WHERE revision_id = ? AND kind = 'extracted_palette'
          AND status IN ('ready', 'failed') AND invalidated_at IS NULL LIMIT 1`,
    ).get(revisionId) as { artifact_id: string; status: 'ready' | 'failed' } | undefined;
    const active = openLibrary.connection.prepare(
      `SELECT job_id FROM jobs WHERE asset_id = ? AND revision_id = ?
        AND kind = 'extract_palette' AND status IN ('queued', 'running', 'paused') LIMIT 1`,
    ).get(assetId, revisionId) as { job_id: string } | undefined;
    const admission = admitArtifactJob({
      assetId,
      revisionId,
      currentRevisionId: asset.current_revision_id,
      mediaType: LibraryServiceState.detectMediaType(asset.relative_file_path),
      jobKind: 'extract_palette',
      availability: asset.availability,
      ignored: false,
      readyArtifact: terminal?.status === 'ready',
      failedArtifact: terminal?.status === 'failed',
      activeJob: active !== undefined,
    });
    if (!admission.admitted) return false;
    const now = new Date().toISOString();
    const result = openLibrary.connection.prepare(
      `INSERT INTO jobs
         (job_id, library_id, asset_id, revision_id, kind, status, priority, progress,
          attempt_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'extract_palette', 'queued', ?, 0.0, 0, ?, ?)`,
    ).run(randomUUID(), openLibrary.summary.libraryId, assetId, revisionId, priority, now, now);
    return result.changes > 0;
  },

  /**
   * Palette extraction is only meaningful for assets with a visual surface.
   * Audio waveform covers are deliberately excluded even though they use the
   * `video_poster` artifact kind for viewer compatibility.
   */
    isPaletteEligibleAsset(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    assetId: string,
    revisionId: string,
  ): boolean {
    const asset = openLibrary.connection.prepare(
      `SELECT relative_file_path, current_revision_id
         FROM assets
        WHERE asset_id = ?`,
    ).get(assetId) as {
      relative_file_path: string;
      current_revision_id: string | null;
    } | undefined;
    return Boolean(
      asset
      && asset.current_revision_id === revisionId
      && mediaTypeSupportsAutoPalette(LibraryServiceState.detectMediaType(asset.relative_file_path)),
    );
  },

  async generateQueuedPaletteArtifact(this: LibraryServiceHost, 
    libraryId: string,
    assetId: string,
    queuedRevisionId: string,
    execution: MediaExecutionContext,
  ): Promise<boolean> {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const artifactColumns = columnsFor(openLibrary.connection, 'revision_artifacts');
    const sourceDimensionColumns = artifactColumns.has('width') && artifactColumns.has('height')
      ? `,
             (SELECT source_metadata.width
                FROM revision_artifacts source_metadata
               WHERE source_metadata.revision_id = a.current_revision_id
                 AND source_metadata.kind = 'extracted_metadata'
                 AND source_metadata.status = 'ready'
                 AND source_metadata.invalidated_at IS NULL
               ORDER BY source_metadata.generated_at DESC
               LIMIT 1) AS source_width,
             (SELECT source_metadata.height
                FROM revision_artifacts source_metadata
               WHERE source_metadata.revision_id = a.current_revision_id
                 AND source_metadata.kind = 'extracted_metadata'
                 AND source_metadata.status = 'ready'
                 AND source_metadata.invalidated_at IS NULL
               ORDER BY source_metadata.generated_at DESC
               LIMIT 1) AS source_height`
      : ', NULL AS source_width, NULL AS source_height';
    const asset = openLibrary.connection.prepare(
      `SELECT a.relative_file_path, a.current_revision_id, a.availability,
              a.deleted_at, source_revision.byte_size AS source_byte_size
              ${sourceDimensionColumns}
         FROM assets a
         LEFT JOIN revisions source_revision
           ON source_revision.revision_id = a.current_revision_id
        WHERE a.asset_id = ?`,
    ).get(assetId) as {
      relative_file_path: string;
      current_revision_id: string | null;
      availability: 'available' | 'missing';
      deleted_at: string | null;
      source_byte_size: number | null;
      source_width: number | null;
      source_height: number | null;
    } | undefined;
    if (!asset?.current_revision_id) throw new LibraryServiceError('ASSET_NOT_FOUND');
    if (asset.current_revision_id !== queuedRevisionId) return false;
    if (!this.isPaletteEligibleAsset(openLibrary, assetId, queuedRevisionId)) return false;

    const source = openLibrary.connection.prepare(
      `SELECT artifact_id FROM revision_artifacts
        WHERE revision_id = ?
          AND kind IN ('thumbnail', 'video_poster')
          AND status = 'ready'
          AND invalidated_at IS NULL
        ORDER BY CASE kind WHEN 'thumbnail' THEN 0 ELSE 1 END
        LIMIT 1`,
    ).get(queuedRevisionId) as { artifact_id: string } | undefined;
    const sourceDirect = isSourceDirectPreview({
      fileName: asset.relative_file_path,
      mediaType: LibraryServiceState.toSummaryMediaType(
        LibraryServiceState.detectMediaType(asset.relative_file_path),
      ),
      byteSize: asset.source_byte_size ?? 0,
      width: asset.source_width,
      height: asset.source_height,
    });
    if (!source && !sourceDirect) {
      throw new LibraryServiceError('INTERNAL_ERROR', { reason: 'PALETTE_SOURCE_NOT_READY' });
    }
    const sourcePath = source
      ? this.getArtifactAbsolutePath(libraryId, source.artifact_id)
      : this.getCurrentMediaSource(libraryId, assetId, queuedRevisionId).absolutePath;
    const artifactId = randomUUID();
    const artifactRelPath = `${artifactId}.json`;
    const artifactAbsPath = path.join(this.artifactsDir(openLibrary), artifactRelPath);

    openLibrary.connection.prepare(
      `UPDATE revision_artifacts SET invalidated_at = ?
        WHERE revision_id = ? AND kind = 'extracted_palette' AND invalidated_at IS NULL`,
    ).run(new Date().toISOString(), queuedRevisionId);

    try {
      const palette = await runSharpDecoder(execution.signal, execution.lane, async () => {
        const sharp = this.options.paletteSharpFn
          ?? (requireSharp() as unknown as PaletteSharpModule);
        // No `ensureAlpha()`: the extractor accepts RGB or RGBA and skips only
        // genuinely transparent pixels, so forcing a fourth channel on opaque
        // sources only widened the buffer it has to scan.
        const decoded = await sharp(sourcePath)
          .rotate()
          .toColourspace('srgb')
          .resize({ width: 64, height: 64, fit: 'inside', withoutEnlargement: true })
          .raw()
          .toBuffer({ resolveWithObject: true });
        if (execution.signal?.aborted) {
          throw new DOMException('Media job cancelled after palette decoding.', 'AbortError');
        }
        return extractRepresentativePalette(decoded.data, decoded.info.channels, 6);
      });
      if (palette.length === 0) {
        throw new Error('The decoded preview contains no visible pixels.');
      }
      const dominant = dominantColorMetrics(palette[0]!.hex);
      writeFileSync(artifactAbsPath, JSON.stringify(palette), 'utf-8');
      if (execution.signal?.aborted) {
        throw new DOMException('Media job cancelled after palette serialization.', 'AbortError');
      }
      const outputStat = statSync(artifactAbsPath);
      openLibrary.connection.prepare(
        `INSERT INTO revision_artifacts
           (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
            generator_version, status, generated_at, dominant_hue, dominant_lightness, dominant_saturation)
         VALUES (?, ?, 'extracted_palette', 'application/json', ?, ?, ?, 'ready', ?, ?, ?, ?)`,
      ).run(
        artifactId,
        queuedRevisionId,
        outputStat.size,
        artifactRelPath,
        `serpent-palette@1;sharp@${SHARP_VERSION}`,
        new Date().toISOString(),
        dominant.hue,
        dominant.lightness,
        dominant.saturation,
      );
      return true;
    } catch (error) {
      rmSync(artifactAbsPath, { force: true });
      if (execution.signal?.aborted || (error instanceof DOMException && error.name === 'AbortError')) {
        throw error;
      }
      openLibrary.connection.prepare(
        `INSERT INTO revision_artifacts
           (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
            generator_version, status, error_code, generated_at)
         VALUES (?, ?, 'extracted_palette', 'application/json', 0, ?, ?, 'failed',
                 'PALETTE_EXTRACTION_FAILED', ?)`,
      ).run(
        artifactId,
        queuedRevisionId,
        artifactRelPath,
        `serpent-palette@1;sharp@${SHARP_VERSION}`,
        new Date().toISOString(),
      );
      throw error;
    }
  },

  /**
   * Serpent-4bc4ac: drop asset ids the user explicitly ignored so scheduling
   * and visible-window reporting never touch them (v6m3: ignored = not
   * indexed, not operated on).
   */
    filterIgnoredAssetIds(this: LibraryServiceHost, libraryId: string, assetIds: readonly string[]): string[] {
    if (assetIds.length === 0) return [];
    const openLibrary = this.requireOpenLibrary(libraryId);
    // Visible-window reports and bounded queue fills call this with many ids.
    // The old per-id asset lookup followed by a per-id ignore-rule lookup made
    // one report perform dozens of SQLite turns, even though the result is a
    // simple membership filter. Keep the original caller order (and duplicate
    // ids) while doing the rule evaluation in one bounded query per chunk.
    const uniqueAssetIds = [...new Set(assetIds)];
    const keptAssetIds = new Set<string>();
    const chunkSize = 500;
    const ignoreSql = this.explicitIgnoreSql(openLibrary.connection, 'a');
    for (let offset = 0; offset < uniqueAssetIds.length; offset += chunkSize) {
      const chunk = uniqueAssetIds.slice(offset, offset + chunkSize);
      const rows = openLibrary.connection
        .prepare(
          `SELECT a.asset_id
             FROM assets a
            WHERE a.asset_id IN (${sqliteInPlaceholders(chunk)})
              AND ${ignoreSql}`,
        )
        .all(...chunk) as Array<{ asset_id: string }>;
      for (const row of rows) keptAssetIds.add(row.asset_id);
    }
    return assetIds.filter((assetId) => keptAssetIds.has(assetId));
  },

  /**
   * Serpent-140fe2: AI contact sheets are generated lazily, only when video
   * analysis actually needs them. Proactive scheduling flooded converted
   * libraries with doomed FFmpeg batches on every open. Returns false when
   * the asset's revision changed mid-flight (caller cancels).
   */
    async ensureVideoContactSheet(this: LibraryServiceHost, 
    libraryId: string,
    assetId: string,
    execution: MediaExecutionContext = { signal: undefined },
  ): Promise<boolean> {
    throwIfMediaExecutionAborted(execution.signal);
    const openLibrary = this.requireOpenLibrary(libraryId);
    const assetRow = openLibrary.connection
      .prepare('SELECT current_revision_id FROM assets WHERE asset_id = ?')
      .get(assetId) as { current_revision_id: string | null } | undefined;
    const revisionId = assetRow?.current_revision_id ?? null;
    if (!revisionId) return false;
    const existing = openLibrary.connection
      .prepare(
        "SELECT status FROM revision_artifacts WHERE revision_id = ? AND kind = 'contact_sheet' AND invalidated_at IS NULL LIMIT 1",
      )
      .get(revisionId) as { status?: string } | undefined;
    if (existing?.status === 'ready') return true;
    // Serpent-140fe2 review fix: overlapping analysis requests for the same
    // video must share one generation, or the losers hit
    // UNIQUE(revision_id, kind) and mask the real outcome.
    const inFlightKey = `${libraryId}\u0000${revisionId}`;
    const inFlight = this.videoContactSheetInFlight.get(inFlightKey);
    // The last waiter can abort a producer before its promise settles. A new
    // request must start fresh instead of joining that abandoned generation.
    if (inFlight && !inFlight.controller.signal.aborted) {
      return await waitForSharedMediaOperation(inFlight, execution.signal);
    }
    if (existing) {
      // Explicit retry: clear the previous terminal row so either outcome —
      // a fresh ready sheet or a renewed failed marker — can register without
      // tripping UNIQUE(revision_id, kind).
      openLibrary.connection
        .prepare(
          "DELETE FROM revision_artifacts WHERE revision_id = ? AND kind = 'contact_sheet' AND invalidated_at IS NULL",
        )
        .run(revisionId);
    }
    const controller = new AbortController();
    const entry: {
      controller: AbortController;
      promise: Promise<boolean>;
      waiters: number;
    } = {
      controller,
      promise: Promise.resolve(false),
      waiters: 0,
    };
    entry.promise = (async () => {
      try {
        return await this.generateQueuedVideoArtifact(
          libraryId,
          assetId,
          revisionId,
          'generate_contact_sheet',
          { ...execution, signal: controller.signal },
        );
      } finally {
        if (this.videoContactSheetInFlight.get(inFlightKey) === entry) {
          this.videoContactSheetInFlight.delete(inFlightKey);
        }
      }
    })();
    this.videoContactSheetInFlight.set(inFlightKey, entry);
    return await waitForSharedMediaOperation(entry, execution.signal);
  },
};
