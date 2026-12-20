import { LibraryServiceError, type MediaExecutionContext, type MediaNativeMemoryEstimateInput, type OiioArtifactErrorCode, type OpenLibrary, type VideoProbeResult, type VideoProxyProfile } from '../infra/domain-models-and-errors';
import { resolveBundledFontPath, resolveFfmpegPath, resolveFfprobePath, resolveOiiotoolPath } from '../../binary-resolver';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { EMBEDDED_IMAGE_METADATA_GENERATOR, escapeFfmpegFilterPath, FFMPEG_METADATA_GENERATOR, FFMPEG_VERSION, inspectMediaNativeInput, OIIO_VERSION, OiioInvocationError, RAW_EMBEDDED_THUMBNAIL_GENERATOR, rawViewerGeneratorPrefix, readIcoPageSizesFromPath, requireSharp, SERPENT_OCIO_CONFIG, VIDEO_PROXY_SCALE_FILTER } from '../infra/media-and-url-utils';
import { isMissingPathError, runSharpDecoder, throwIfMediaExecutionAborted, waitForSharedMediaOperation } from '../infra/process-and-fs-runtime';
import { isEmbeddedImageMetadataExtension, isRawImageExtension } from '../../../shared/media-formats';
import { extractRawImageMetadata, extractRawImageMetadataDetailed, normalizeRawImageMetadata, type RawImageMetadata, rawOrientationSwapsDimensions, resolvedExtractedPixelSize } from '../../raw-image-metadata';
import { ffprobeHasAttachedPicture } from '../../../shared/audio-media';
import { embeddedMetadataSearchText, normalizeProbeEmbeddedMetadata } from '../../embedded-metadata';
import { durationSecondsFromProbeStdout, videoPosterGeneratorVersion, videoPosterSeekSeconds } from '../../video-poster-seek';
import { asMediaResourceExhaustedError, MEDIA_RESOURCE_EXHAUSTED_ERROR_CODE } from '../../media-resource-guard';
import { encoderUsesHardwareName, ffmpegOneFrameEncodeArgs, listedH264ProxyEncoders, parseFfmpegEncoderTokens } from '../../video-proxy-encoder';
import { tmpdir } from 'node:os';
import { extractRawEmbeddedJpegThumbnail, extractRawEmbeddedThumbnail, extractRawEmbeddedViewerPreview, isNikonHighEfficiencyNef, jpegWithFallbackOrientation, RAW_EMBEDDED_VIEWER_MAX_BYTES } from '../../raw-embedded-thumbnail';
import { rawViewerLuminanceCdf, rawViewerProbeArgs, type RawViewerTone, rawViewerToneFromProbe } from '../../raw-viewer-color-match';
import { pickLargestIcoPage } from '../../ico-page';
import { OIIO_LITERAL_PATHS_MARK, oiioFailureCode } from '../../oiio-invocation';
import { readImageDimensions } from '../../image-dimensions';
import type { LibraryServiceHost } from '../service-host';

export type VideoTranscodeRawDecodePublic = Record<never, never>;

export interface VideoTranscodeRawDecodeInternal {
  generateQueuedVideoArtifact(libraryId: string, assetId: string, queuedRevisionId: string, kind: 'generate_contact_sheet' | 'generate_webm_proxy', execution: MediaExecutionContext): Promise<boolean>;
  generateQueuedVideoMetadata(libraryId: string, assetId: string, queuedRevisionId: string, execution: MediaExecutionContext): Promise<boolean>;
  readReadyVideoMetadataForRevision(openLibrary: OpenLibrary, revisionId: string): VideoProbeResult | null;
  probeVideoMetadataForRevision(input: { libraryId: string; assetId: string }, openLibrary: OpenLibrary, assetPath: string, revisionId: string, ffprobePath: string, execution: MediaExecutionContext): Promise<VideoProbeResult | null>;
  generateQueuedRawImageMetadata(libraryId: string, assetId: string, queuedRevisionId: string, execution: MediaExecutionContext): Promise<boolean>;
  generateQueuedAudioProxy(libraryId: string, assetId: string, queuedRevisionId: string, execution: MediaExecutionContext): Promise<boolean>;
  probeVideoAsset(input: { libraryId: string; assetId: string }, openLibrary: OpenLibrary, assetPath: string, revisionId: string, ffprobePath: string, execution: MediaExecutionContext): Promise<VideoProbeResult>;
  probeVideoDurationSeconds(ffprobePath: string, assetPath: string, execution: MediaExecutionContext): Promise<number | null>;
  generateVideoPoster(input: { libraryId: string; assetId: string }, openLibrary: OpenLibrary, assetPath: string, revisionId: string, ffmpegPath: string, ffprobePath: string, artifactsDir: string, execution: MediaExecutionContext, knownDurationSec: number | null): Promise<string>;
  generateContactSheet(input: { libraryId: string; assetId: string }, openLibrary: OpenLibrary, assetPath: string, revisionId: string, ffmpegPath: string, artifactsDir: string, durationSec: number, dimensions: { width: number; height: number }, ffprobePath: string, execution: MediaExecutionContext): Promise<string>;
  countVideoKeyframes(ffprobePath: string, assetPath: string, execution: MediaExecutionContext): Promise<number | null>;
  h264VideoProxyProfile(encoder: string): VideoProxyProfile;
  probeVideoProxyEncoder(ffmpegPath: string, execution: MediaExecutionContext): Promise<string | null>;
  resolveVideoProxyProfiles(ffmpegPath: string, execution: MediaExecutionContext): Promise<VideoProxyProfile[]>;
  generateVideoProxy(input: { libraryId: string; assetId: string }, openLibrary: OpenLibrary, assetPath: string, revisionId: string, ffmpegPath: string, artifactsDir: string, execution: MediaExecutionContext): Promise<string>;
  generateAudioProxy(input: { libraryId: string; assetId: string }, openLibrary: OpenLibrary, assetPath: string, revisionId: string, ffmpegPath: string, artifactsDir: string, execution: MediaExecutionContext): Promise<string>;
  tryGenerateRawEmbeddedThumbnail(input: { libraryId: string; assetId: string }, openLibrary: OpenLibrary, assetPath: string, revisionId: string, execution: MediaExecutionContext, options?: { allowLargeFallback?: boolean }): Promise<{ artifactId: string } | null>;
  tryGenerateRawEmbeddedViewerImage(input: { libraryId: string; assetId: string }, openLibrary: OpenLibrary, assetPath: string, revisionId: string, subimage: number, execution: MediaExecutionContext): Promise<{ artifactId: string } | null>;
  rawViewerDisplayTone(assetPath: string, oiiotoolPath: string, nativeInput: MediaNativeMemoryEstimateInput, execution: MediaExecutionContext): Promise<RawViewerTone | null>;
  generateOiiOThumbnail(input: { libraryId: string; assetId: string }, openLibrary: OpenLibrary, assetPath: string, revisionId: string, options?: {
      exposureStops?: number;
      inputColorSpace?: string;
      subimage?: number;
      artifactKind?: 'thumbnail' | 'viewer_image';
    }, execution?: MediaExecutionContext): Promise<{ artifactId: string }>;
  persistRawImageMetadata(openLibrary: OpenLibrary, assetId: string, revisionId: string, assetPath: string, metadata: RawImageMetadata, knownDimensions?: { width?: number | null; height?: number | null }): Promise<boolean>;
}

export const videoTranscodeRawDecodeDomain: VideoTranscodeRawDecodeInternal & ThisType<LibraryServiceHost> = {
  async generateQueuedVideoArtifact(this: LibraryServiceHost, 
    libraryId: string,
    assetId: string,
    queuedRevisionId: string,
    kind: 'generate_contact_sheet' | 'generate_webm_proxy',
    execution: MediaExecutionContext,
  ): Promise<boolean> {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const assetPath = this.resolveAssetPath(libraryId, assetId);
    const asset = openLibrary.connection.prepare(
      'SELECT current_revision_id FROM assets WHERE asset_id = ?',
    ).get(assetId) as { current_revision_id: string | null } | undefined;
    if (!asset?.current_revision_id) throw new LibraryServiceError('ASSET_NOT_FOUND');
    if (asset.current_revision_id !== queuedRevisionId) return false;
    const revisionId = queuedRevisionId;
    const ffmpegPath = resolveFfmpegPath();
    const ffprobePath = resolveFfprobePath();
    const artifactsDir = this.artifactsDir(openLibrary);
    mkdirSync(artifactsDir, { recursive: true });
    if (kind === 'generate_webm_proxy') {
      await this.generateVideoProxy({ libraryId, assetId }, openLibrary, assetPath, revisionId, ffmpegPath, artifactsDir, execution);
      return true;
    }
    // Serpent-140fe2: Eagle/Billfish conversions can register videos with
    // width/height-only metadata (no ffprobe ever ran), so duration is
    // unknown and contact sheets used to fail forever while every open
    // re-enqueued the whole doomed batch. Self-heal instead: probe on demand
    // and surface the real ffprobe failure.
    try {
      let metadata = this.getCurrentArtifact(libraryId, assetId, 'extracted_metadata');
      const readParsedMetadata = (): { durationMs?: number; width?: number; height?: number } | null => {
        if (metadata?.status !== 'ready') return null;
        try {
          return JSON.parse(
            readFileSync(path.join(artifactsDir, metadata.filePath), 'utf-8'),
          ) as { durationMs?: number; width?: number; height?: number };
        } catch {
          return null;
        }
      };
      const isGifSource = assetPath.toLowerCase().endsWith('.gif');
      let parsed = readParsedMetadata();
      if ((!parsed || !Number.isFinite(parsed.durationMs) || (parsed.durationMs ?? 0) <= 0) && isGifSource) {
        const gifMeta = await this.probeGifMetadataForContactSheet(
          openLibrary,
          revisionId,
          assetPath,
          execution,
        );
        if (gifMeta) {
          parsed = gifMeta;
        }
      }
      if (!parsed || !Number.isFinite(parsed.durationMs) || (parsed.durationMs ?? 0) <= 0) {
        // Serpent-140fe2: probeVideoAsset now replaces any prior
        // extracted_metadata row transactionally AFTER a successful ffprobe,
        // so a failed probe never destroys conversion-recorded dimensions.
        const probed = await this.generateQueuedVideoMetadata(
          libraryId, assetId, revisionId, execution,
        );
        if (!probed) return false; // stale revision; caller cancels the job
        metadata = this.getCurrentArtifact(libraryId, assetId, 'extracted_metadata');
        parsed = readParsedMetadata();
      }
      const durationSec = (parsed?.durationMs ?? 0) / 1000;
      const width = Number.isFinite(parsed?.width) && (parsed?.width ?? 0) > 0
        ? parsed!.width!
        : 640;
      const height = Number.isFinite(parsed?.height) && (parsed?.height ?? 0) > 0
        ? parsed!.height!
        : 360;
      const dimensions = { width, height };
      if (!(durationSec > 0)) {
        throw new LibraryServiceError('INTERNAL_ERROR', {
          reason: 'MEDIA_PROCESSING_FAILED',
          cause: new Error(`Video has no measurable duration after ffprobe: ${assetPath}`),
        });
      }
      await this.generateContactSheet(
        { libraryId, assetId }, openLibrary, assetPath, revisionId, ffmpegPath, artifactsDir,
        Math.max(durationSec, 0.1), dimensions, ffprobePath, execution,
      );
    } catch (error) {
      if (execution.signal?.aborted) throw error;
      // Serpent-140fe2: persist the terminal failure so the terminal-artifact
      // guard in ensureVideoContactSheet stops regenerating this sheet. The
      // next revision change resets it naturally.
      // Adversarial-review fix: generateContactSheet's own catch already
      // wrote a failed contact_sheet row; a second INSERT would violate the
      // partial UNIQUE(revision_id, kind) index and mask the real ffmpeg
      // error. Only write when no terminal row exists yet.
      const existingTerminal = openLibrary.connection
        .prepare(
          "SELECT 1 FROM revision_artifacts WHERE revision_id = ? AND kind = 'contact_sheet' AND status IN ('ready', 'failed') AND invalidated_at IS NULL LIMIT 1",
        )
        .get(revisionId);
      if (!existingTerminal) {
        this.writeFailedArtifact(
          openLibrary, randomUUID(), revisionId, 'contact_sheet', 'image/jpeg',
          `${randomUUID()}.txt`, `ffmpeg@${FFMPEG_VERSION}`, error,
        );
      }
      throw error;
    }
    return true;
  },

  async generateQueuedVideoMetadata(this: LibraryServiceHost, 
    libraryId: string,
    assetId: string,
    queuedRevisionId: string,
    execution: MediaExecutionContext,
  ): Promise<boolean> {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const asset = openLibrary.connection.prepare(
      'SELECT current_revision_id FROM assets WHERE asset_id = ?',
    ).get(assetId) as { current_revision_id: string | null } | undefined;
    if (!asset?.current_revision_id) throw new LibraryServiceError('ASSET_NOT_FOUND');
    if (asset.current_revision_id !== queuedRevisionId) return false;
    const probed = await this.probeVideoMetadataForRevision(
      { libraryId, assetId },
      openLibrary,
      this.resolveAssetPath(libraryId, assetId),
      queuedRevisionId,
      resolveFfprobePath(),
      execution,
    );
    if (!probed) return false;
    const currentAfterProbe = openLibrary.connection
      .prepare('SELECT current_revision_id FROM assets WHERE asset_id = ?')
      .get(assetId) as { current_revision_id: string | null } | undefined;
    return currentAfterProbe?.current_revision_id === queuedRevisionId;
  },

  readReadyVideoMetadataForRevision(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    revisionId: string,
  ): VideoProbeResult | null {
    const artifact = openLibrary.connection.prepare(
      `SELECT file_path FROM revision_artifacts
        WHERE revision_id = ?
          AND kind = 'extracted_metadata'
          AND status = 'ready'
          AND invalidated_at IS NULL
          AND generator_version = ?
        ORDER BY generated_at DESC, artifact_id DESC
        LIMIT 1`,
    ).get(revisionId, FFMPEG_METADATA_GENERATOR) as { file_path: string } | undefined;
    if (!artifact) return null;
    try {
      const metadata = JSON.parse(
        readFileSync(this.artifactFilePathFromRow(openLibrary, artifact.file_path), 'utf-8'),
      ) as {
        durationMs?: unknown;
        width?: unknown;
        height?: unknown;
        hasCoverArt?: unknown;
      };
      if (
        typeof metadata.durationMs !== 'number'
        || !Number.isFinite(metadata.durationMs)
        || metadata.durationMs < 0
      ) return null;
      return {
        durationSec: metadata.durationMs / 1000,
        width: typeof metadata.width === 'number'
          && Number.isFinite(metadata.width)
          && metadata.width > 0
          ? metadata.width
          : null,
        height: typeof metadata.height === 'number'
          && Number.isFinite(metadata.height)
          && metadata.height > 0
          ? metadata.height
          : null,
        hasAttachedPicture: metadata.hasCoverArt === true,
      };
    } catch {
      // A missing or unreadable artifact is a cache miss. The source revision
      // remains authoritative and can be probed again without trusting bytes
      // from a different revision.
      return null;
    }
  },

  async probeVideoMetadataForRevision(this: LibraryServiceHost, 
    input: { libraryId: string; assetId: string },
    openLibrary: OpenLibrary,
    assetPath: string,
    revisionId: string,
    ffprobePath: string,
    execution: MediaExecutionContext,
  ): Promise<VideoProbeResult | null> {
    throwIfMediaExecutionAborted(execution.signal);
    const current = openLibrary.connection.prepare(
      'SELECT current_revision_id FROM assets WHERE asset_id = ?',
    ).get(input.assetId) as { current_revision_id: string | null } | undefined;
    if (!current?.current_revision_id) throw new LibraryServiceError('ASSET_NOT_FOUND');
    if (current.current_revision_id !== revisionId) return null;

    const cached = this.readReadyVideoMetadataForRevision(openLibrary, revisionId);
    if (cached) return cached;

    const inFlightKey = `${input.libraryId}\u0000${revisionId}`;
    let entry = this.videoMetadataProbeInFlight.get(inFlightKey);
    // An aborted producer may still be unwinding its subprocess. Its finally
    // guard uses identity, so replacing it cannot remove the new probe.
    if (entry?.controller.signal.aborted) entry = undefined;
    if (!entry) {
      const controller = new AbortController();
      const identity = {};
      const promise = (async () => {
        try {
          return await this.probeVideoAsset(
            input,
            openLibrary,
            assetPath,
            revisionId,
            ffprobePath,
            { ...execution, signal: controller.signal },
          );
        } finally {
          if (this.videoMetadataProbeInFlight.get(inFlightKey)?.identity === identity) {
            this.videoMetadataProbeInFlight.delete(inFlightKey);
          }
        }
      })();
      const createdEntry = { controller, promise, waiters: 0, identity };
      this.videoMetadataProbeInFlight.set(inFlightKey, createdEntry);
      entry = createdEntry;
    }

    const probed = await waitForSharedMediaOperation(entry, execution.signal);
    const currentAfterProbe = openLibrary.connection.prepare(
      'SELECT current_revision_id FROM assets WHERE asset_id = ?',
    ).get(input.assetId) as { current_revision_id: string | null } | undefined;
    return currentAfterProbe?.current_revision_id === revisionId ? probed : null;
  },

  async generateQueuedRawImageMetadata(this: LibraryServiceHost, 
    libraryId: string,
    assetId: string,
    queuedRevisionId: string,
    execution: MediaExecutionContext,
  ): Promise<boolean> {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const asset = openLibrary.connection
      .prepare(
        'SELECT relative_file_path, current_revision_id FROM assets WHERE asset_id = ?',
      )
      .get(assetId) as {
        relative_file_path: string;
        current_revision_id: string | null;
      } | undefined;
    if (!asset?.current_revision_id) throw new LibraryServiceError('ASSET_NOT_FOUND');
    if (asset.current_revision_id !== queuedRevisionId) return false;
    if (!isEmbeddedImageMetadataExtension(asset.relative_file_path)) return false;

    const assetPath = this.resolveAssetPath(libraryId, assetId);
    const extraction = await extractRawImageMetadataDetailed(
      assetPath,
      this.options.rawImageMetadataParser,
      execution.signal,
    );
    const current = openLibrary.connection
      .prepare('SELECT current_revision_id FROM assets WHERE asset_id = ?')
      .get(assetId) as { current_revision_id: string | null } | undefined;
    if (execution.signal?.aborted) {
      throw new DOMException('RAW metadata extraction cancelled.', 'AbortError');
    }
    if (current?.current_revision_id !== queuedRevisionId) return false;
    if (extraction.status === 'failed') {
      throw new Error('RAW image metadata extraction failed.', {
        cause: extraction.error,
      });
    }
    const metadata = extraction.status === 'metadata'
      ? extraction.metadata
      : normalizeRawImageMetadata({
        width: execution.sourceWidth ?? null,
        height: execution.sourceHeight ?? null,
      });
    const persisted = await this.persistRawImageMetadata(
      openLibrary,
      assetId,
      queuedRevisionId,
      assetPath,
      metadata,
      {
        width: execution.sourceWidth,
        height: execution.sourceHeight,
      },
    );
    if (!persisted) {
      throw new Error('RAW image metadata artifact could not be persisted.');
    }
    return true;
  },

  async generateQueuedAudioProxy(this: LibraryServiceHost, 
    libraryId: string,
    assetId: string,
    queuedRevisionId: string,
    execution: MediaExecutionContext,
  ): Promise<boolean> {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const asset = openLibrary.connection.prepare(
      'SELECT current_revision_id FROM assets WHERE asset_id = ?',
    ).get(assetId) as { current_revision_id: string | null } | undefined;
    if (!asset?.current_revision_id) throw new LibraryServiceError('ASSET_NOT_FOUND');
    if (asset.current_revision_id !== queuedRevisionId) return false;
    const assetPath = this.resolveAssetPath(libraryId, assetId);
    const artifactsDir = this.artifactsDir(openLibrary);
    mkdirSync(artifactsDir, { recursive: true });
    await this.generateAudioProxy(
      { libraryId, assetId },
      openLibrary,
      assetPath,
      queuedRevisionId,
      resolveFfmpegPath(),
      artifactsDir,
      execution,
    );
    return true;
  },

  /** Run ffprobe and store extracted_metadata artifact. */
    async probeVideoAsset(this: LibraryServiceHost, 
    input: { libraryId: string; assetId: string },
    openLibrary: OpenLibrary,
    assetPath: string,
    revisionId: string,
    ffprobePath: string,
    execution: MediaExecutionContext,
  ): Promise<VideoProbeResult> {
    const artifactId = randomUUID();
    const artifactsDir = this.artifactsDir(openLibrary);
    mkdirSync(artifactsDir, { recursive: true });
    const artifactRelPath = `${artifactId}.json`;
    const artifactAbsPath = path.join(artifactsDir, artifactRelPath);

    try {
      const result = await this.runFfmpeg(ffprobePath, [
        '-v', 'quiet',
        '-print_format', 'json',
        '-show_format',
        '-show_streams',
        assetPath,
      ], { signal: execution.signal });

      if (result.exitCode !== 0) {
        throw new Error(`ffprobe exited with code ${result.exitCode}: ${result.stderr.slice(-200)}`);
      }

      const probeJson = JSON.parse(result.stdout.toString('utf-8'));
      const hasAttachedPicture = ffprobeHasAttachedPicture(probeJson);
      const videoStream = probeJson.streams?.find(
        (s: { codec_type: string }) => s.codec_type === 'video',
      );
      const audioStream = probeJson.streams?.find(
        (s: { codec_type: string }) => s.codec_type === 'audio',
      );

      const durationSec = parseFloat(probeJson.format?.duration || '0') || 0;
      const width: number | null = videoStream?.width ?? null;
      const height: number | null = videoStream?.height ?? null;
      const framerate = videoStream?.r_frame_rate || null;

      // Retrieve rotation side_data if present
      let rotation = 0;
      if (videoStream?.side_data_list) {
        for (const sd of videoStream.side_data_list) {
          if (sd.rotation !== undefined) {
            rotation = sd.rotation;
            break;
          }
        }
      }

      // Store structured metadata as extracted_metadata artifact
      const metadata = {
        container: probeJson.format?.format_name || null,
        durationMs: Math.round(durationSec * 1000),
        width: width ?? 0,
        height: height ?? 0,
        framerate,
        rotation: rotation !== 0 ? rotation : undefined,
        videoCodec: videoStream?.codec_name || null,
        videoBitrate: videoStream?.bit_rate || null,
        pixelFormat: videoStream?.pix_fmt || null,
        hasAudio: !!audioStream,
        hasCoverArt: hasAttachedPicture,
        audioCodec: audioStream?.codec_name || null,
        audioBitrate: audioStream?.bit_rate || null,
        sampleRate: audioStream?.sample_rate || null,
        channels: audioStream?.channels || null,
        containerBitrate: probeJson.format?.bit_rate || null,
        ...normalizeProbeEmbeddedMetadata(probeJson),
      };

      throwIfMediaExecutionAborted(execution.signal);
      writeFileSync(artifactAbsPath, JSON.stringify(metadata, null, 2), 'utf-8');
      const outputStat = statSync(artifactAbsPath);
      throwIfMediaExecutionAborted(execution.signal);

      // Serpent-140fe2: replace any prior extracted_metadata row (e.g. a
      // width/height-only row written by an external conversion) in the same
      // transaction as the fresh insert. Probing first and only then
      // touching the old row means a failed ffprobe never destroys the
      // dimensions a conversion already recorded.
      openLibrary.connection.transaction(() => {
        openLibrary.connection
          .prepare(
            `DELETE FROM revision_artifacts
              WHERE revision_id = ? AND kind = 'extracted_metadata'
                AND status IN ('ready', 'failed')`,
          )
          .run(revisionId);
        openLibrary.connection
          .prepare(
          `INSERT INTO revision_artifacts
             (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
                width, height, duration_ms, generator_version, status, generated_at)
             VALUES (?, ?, 'extracted_metadata', 'application/json', ?, ?, ?, ?, ?, ?, 'ready', ?)`,
          )
          .run(
            artifactId, revisionId, outputStat.size, artifactRelPath,
            width, height, metadata.durationMs,
            FFMPEG_METADATA_GENERATOR,
            new Date().toISOString(),
          );
      })();
      const currentRevision = openLibrary.connection
        .prepare('SELECT current_revision_id FROM assets WHERE asset_id = ?')
        .get(input.assetId) as { current_revision_id: string | null } | undefined;
      if (currentRevision?.current_revision_id === revisionId) {
        this.syncAssetSearchContent(
          openLibrary.connection,
          input.assetId,
          embeddedMetadataSearchText(metadata),
          revisionId,
        );
      }

      return { durationSec, width, height, hasAttachedPicture };
    } catch (error) {
      if (execution.signal?.aborted) {
        rmSync(artifactAbsPath, { force: true });
        throw error;
      }
      // Write failed artifact
        this.writeFailedArtifact(openLibrary, artifactId, revisionId, 'extracted_metadata',
        'application/json', artifactRelPath, FFMPEG_METADATA_GENERATOR, error);
      throw error;
    }
  },

  async probeVideoDurationSeconds(this: LibraryServiceHost, 
    ffprobePath: string,
    assetPath: string,
    execution: MediaExecutionContext,
  ): Promise<number | null> {
    try {
      const result = await this.runFfmpeg(ffprobePath, [
        '-v', 'error',
        '-show_entries', 'format=duration:stream=codec_type,duration',
        '-select_streams', 'v:0',
        '-of', 'json',
        assetPath,
      ], { signal: execution.signal });
      if (result.exitCode !== 0) return null;
      return durationSecondsFromProbeStdout(result.stdout.toString('utf-8'));
    } catch (error) {
      const resourceError = asMediaResourceExhaustedError(error, 'ffprobe-video-duration');
      if (resourceError) throw resourceError;
      return null;
    }
  },

  /** Grab one poster frame at 30% of the duration. */
    async generateVideoPoster(this: LibraryServiceHost, 
    input: { libraryId: string; assetId: string },
    openLibrary: OpenLibrary,
    assetPath: string,
    revisionId: string,
    ffmpegPath: string,
    ffprobePath: string,
    artifactsDir: string,
    execution: MediaExecutionContext,
    knownDurationSec: number | null,
  ): Promise<string> {
    const artifactId = randomUUID();
    const artifactRelPath = `${artifactId}.jpg`;
    const artifactAbsPath = path.join(artifactsDir, artifactRelPath);
    const durationSec = knownDurationSec ?? await this.probeVideoDurationSeconds(
      ffprobePath,
      assetPath,
      execution,
    );
    const seekSeconds = durationSec === null ? null : videoPosterSeekSeconds(durationSec);

    try {
      const result = await this.runFfmpeg(ffmpegPath, [
        '-y',
        '-hide_banner',
        '-loglevel', 'error',
        '-threads:v', '1',
        '-filter_threads', '1',
        // Input seek jumps to a nearby keyframe. Output seek would decode
        // every frame from the start up to 30% of a long file.
        ...(seekSeconds === null ? [] : ['-ss', seekSeconds.toFixed(3)]),
        '-i', assetPath,
        // Do not let FFmpeg auto-select audio, subtitles, or data streams for
        // a one-frame image output. Those streams are irrelevant to a card
        // poster but can allocate their own codec buffers on large sources.
        '-map', '0:v:0',
        '-an',
        '-sn',
        '-dn',
        // One scaled frame. Do not run thumbnail=N: that filter only ranks
        // the next N frames after the start, which is the opening shot.
        '-vf', 'scale=640:-2:force_original_aspect_ratio=decrease',
        '-frames:v', '1',
        '-q:v', '3',
        artifactAbsPath,
      ], { signal: execution.signal });

      if (result.exitCode !== 0) {
        throw new Error(`ffmpeg poster exited with code ${result.exitCode}: ${result.stderr.slice(-200)}`);
      }

      const outputStat = statSync(artifactAbsPath);
      openLibrary.connection
        .prepare(
          `INSERT INTO revision_artifacts
             (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
              generator_version, status, generated_at)
           VALUES (?, ?, 'video_poster', 'image/jpeg', ?, ?, ?, 'ready', ?)`,
        )
        .run(artifactId, revisionId, outputStat.size, artifactRelPath,
          videoPosterGeneratorVersion(FFMPEG_VERSION), new Date().toISOString());

      return artifactId;
    } catch (error) {
      if (execution.signal?.aborted) {
        rmSync(artifactAbsPath, { force: true });
        throw error;
      }
      this.writeFailedArtifact(openLibrary, artifactId, revisionId, 'video_poster',
        'image/jpeg', artifactRelPath, videoPosterGeneratorVersion(FFMPEG_VERSION), error);
      throw error;
    }
  },

  /** Generate a contact sheet (grid of sampled frames). */
    async generateContactSheet(this: LibraryServiceHost, 
    input: { libraryId: string; assetId: string },
    openLibrary: OpenLibrary,
    assetPath: string,
    revisionId: string,
    ffmpegPath: string,
    artifactsDir: string,
    durationSec: number,
    dimensions: { width: number; height: number },
    ffprobePath: string,
    execution: MediaExecutionContext,
  ): Promise<string> {
    const artifactId = randomUUID();
    const artifactRelPath = `${artifactId}.jpg`;
    const artifactAbsPath = path.join(artifactsDir, artifactRelPath);

    // Serpent-6w40: the AI contact sheet must stay within a 2048 long edge
    // while showing at least 16 frames. Large videos shrink each frame to a
    // ~509 cell (4×4 baseline); small videos keep their native size, which
    // lets the grid grow to more frames.
    const { width, height } = dimensions;
    const TARGET_EDGE = 2048;
    const MARGIN = 2;
    const PADDING = 2;
    const longEdge = Math.max(width, height);
    const baselineCell = Math.floor((TARGET_EDGE - 2 * PADDING - 2 * MARGIN * 4) / 4);
    const frameEdge = Math.min(baselineCell, longEdge);
    const frameW = Math.max(2, Math.round((frameEdge * width / longEdge) / 2) * 2);
    const frameH = Math.max(2, Math.round((frameEdge * height / longEdge) / 2) * 2);
    const columns = Math.max(4, Math.min(20,
      Math.floor((TARGET_EDGE - 2 * PADDING + MARGIN) / (frameW + MARGIN))));
    const rows = Math.max(4, Math.min(20,
      Math.floor((TARGET_EDGE - 2 * PADDING + MARGIN) / (frameH + MARGIN))));
    const frameCount = columns * rows;
    const interval = durationSec / frameCount;

    // drawtext stamps the current frame time (HH:MM:SS.mmm) at the bottom
    // right of every frame. The bundled DejaVu Sans font keeps the LGPL
    // build independent of fontconfig/system fonts.
    const fontPath = resolveBundledFontPath();
    const escapedFontPath = fontPath
      ? escapeFfmpegFilterPath(fontPath)
      : null;
    const fontSize = Math.max(14, Math.round(frameH * 0.12));
    const isGifSource = assetPath.toLowerCase().endsWith('.gif');
    const keyframeCount = isGifSource
      ? null
      : await this.countVideoKeyframes(ffprobePath, assetPath, execution);
    const useKeyframeFastPath = !isGifSource && keyframeCount !== null && keyframeCount >= 16;
    const filterGraph = [
      `fps=1/${interval}`,
      `scale=${frameW}:${frameH}:flags=lanczos`,
      escapedFontPath
        ? `drawtext=fontfile='${escapedFontPath}':text='%{pts\\:hms}':x=w-tw-8:y=h-th-8:fontsize=${fontSize}:fontcolor=white:box=1:boxcolor=black@0.5`
        : null,
      `tile=${columns}x${rows}:margin=2:padding=2:color=#1a1a1a`,
    ].filter((part): part is string => part !== null).join(',');

    try {
      const result = await this.runFfmpeg(ffmpegPath, [
        '-y',
        ...(useKeyframeFastPath ? ['-skip_frame', 'nokey'] : []),
        '-i', assetPath,
        '-vf', filterGraph,
        '-frames:v', '1',
        '-q:v', '5',
        '-update', '1',
        artifactAbsPath,
      ], { signal: execution.signal });

      if (result.exitCode !== 0) {
        console.error('[CONTACT-SHEET-FFMPEG-ERR]', result.stderr.slice(-800));
        throw new Error(`ffmpeg contact sheet exited with code ${result.exitCode}: ${result.stderr.slice(-200)}`);
      }

      const outputStat = statSync(artifactAbsPath);
      openLibrary.connection
        .prepare(
          `INSERT INTO revision_artifacts
             (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
              generator_version, status, generated_at)
           VALUES (?, ?, 'contact_sheet', 'image/jpeg', ?, ?, ?, 'ready', ?)`,
        )
        .run(artifactId, revisionId, outputStat.size, artifactRelPath,
          `ffmpeg@${FFMPEG_VERSION}`, new Date().toISOString());

      return artifactId;
    } catch (error) {
      if (execution.signal?.aborted) {
        rmSync(artifactAbsPath, { force: true });
        throw error;
      }
      this.writeFailedArtifact(openLibrary, artifactId, revisionId, 'contact_sheet',
        'image/jpeg', artifactRelPath, `ffmpeg@${FFMPEG_VERSION}`, error);
      throw error;
    }
  },

  /**
   * Count decoder keyframes cheaply so long-GOP videos can avoid decoding
   * every inter-frame just to build an AI contact sheet. Short clips and
   * unusual streams fall back to the full sequential pass when the probe
   * cannot establish a safe fast path.
   */
    async countVideoKeyframes(this: LibraryServiceHost, 
    ffprobePath: string,
    assetPath: string,
    execution: MediaExecutionContext,
  ): Promise<number | null> {
    try {
      const result = await this.runFfmpeg(ffprobePath, [
        '-v', 'error',
        '-skip_frame', 'nokey',
        '-count_frames',
        '-select_streams', 'v:0',
        '-show_entries', 'stream=nb_read_frames',
        '-of', 'json',
        assetPath,
      ], { signal: execution.signal });
      if (result.exitCode !== 0) return null;
      const parsed = JSON.parse(result.stdout.toString('utf-8')) as {
        streams?: Array<{ nb_read_frames?: string | number }>;
      };
      const count = Number(parsed.streams?.[0]?.nb_read_frames);
      return Number.isInteger(count) && count >= 0 ? count : null;
    } catch {
      return null;
    }
  },

  h264VideoProxyProfile(this: LibraryServiceHost, encoder: string): VideoProxyProfile {
    return {
      codec: 'h264',
      encoder,
      extension: 'mp4',
      mimeType: 'video/mp4',
      args: [
        '-c:v', encoder,
        ...(encoder === 'h264_videotoolbox' ? ['-realtime', 'true'] : []),
        '-threads', '1',
        '-b:v', '1M',
        '-g', '60',
        '-pix_fmt', 'yuv420p',
        '-c:a', 'aac',
        '-b:a', '128k',
        '-movflags', '+faststart',
      ],
    };
  },

  /**
   * Listing an encoder in `ffmpeg -encoders` is not a capability proof.
   * Probe a 1-frame lavfi encode and keep the first H.264 encoder that writes
   * a non-empty file. If none works, proxy generation fails without trying VP9.
   */
    async probeVideoProxyEncoder(this: LibraryServiceHost, 
    ffmpegPath: string,
    execution: MediaExecutionContext,
  ): Promise<string | null> {
    let listed: string[] = [];
    try {
      const result = await this.runFfmpeg(
        ffmpegPath,
        ['-hide_banner', '-encoders'],
        { signal: execution.signal },
      );
      if (result.exitCode === 0) {
        listed = listedH264ProxyEncoders(
          parseFfmpegEncoderTokens(`${result.stdout.toString('utf8')}\n${result.stderr}`),
        );
      }
    } catch (error) {
      this.diagnose('video-proxy.encoder-list', error, { ffmpegPath });
    }

    const probeRoot = mkdtempSync(path.join(tmpdir(), 'serpent-proxy-encoder-'));
    try {
      for (const candidate of listed) {
        const outputPath = path.join(probeRoot, `${candidate}.mp4`);
        let encodeOk = false;
        let probeError: unknown = null;
        try {
          const result = await this.runFfmpeg(
            ffmpegPath,
            ffmpegOneFrameEncodeArgs(candidate, outputPath),
            { signal: execution.signal },
          );
          encodeOk = result.exitCode === 0
            && existsSync(outputPath)
            && statSync(outputPath).size > 0;
          if (!encodeOk) {
            probeError = new Error(
              result.stderr.slice(-200) || `ffmpeg probe exited ${result.exitCode}`,
            );
          }
        } catch (error) {
          probeError = error;
        }
        this.diagnose('video-proxy.encoder-probe-result', probeError, {
          ffmpegPath,
          encoder: candidate,
          encodeOk,
          hardwareNamed: encoderUsesHardwareName(candidate),
        });
        if (encodeOk) return candidate;
      }
    } finally {
      rmSync(probeRoot, { force: true, recursive: true });
    }
    return null;
  },

  async resolveVideoProxyProfiles(this: LibraryServiceHost, 
    ffmpegPath: string,
    execution: MediaExecutionContext,
  ): Promise<VideoProxyProfile[]> {
    let encoder = this.videoProxyEncoderByFfmpegPath.get(ffmpegPath);
    if (encoder === undefined) {
      encoder = await this.probeVideoProxyEncoder(ffmpegPath, execution);
      this.videoProxyEncoderByFfmpegPath.set(ffmpegPath, encoder);
    }

    return encoder === null ? [] : [this.h264VideoProxyProfile(encoder)];
  },

  /** Generate an H.264/MP4 proxy; VP9 is deliberately never used. */
    async generateVideoProxy(this: LibraryServiceHost, 
    input: { libraryId: string; assetId: string },
    openLibrary: OpenLibrary,
    assetPath: string,
    revisionId: string,
    ffmpegPath: string,
    artifactsDir: string,
    execution: MediaExecutionContext,
  ): Promise<string> {
    const artifactId = randomUUID();
    const profiles = await this.resolveVideoProxyProfiles(ffmpegPath, execution);
    let lastError: unknown = new Error('No H.264 video proxy encoder is available.');
    let failedProfile = profiles[0] ?? this.h264VideoProxyProfile('unavailable');

    for (const profile of profiles) {
      failedProfile = profile;
      const artifactRelPath = `${artifactId}.${profile.extension}`;
      const artifactAbsPath = path.join(artifactsDir, artifactRelPath);
      try {
        const result = await this.runFfmpeg(ffmpegPath, [
          '-y',
          '-i', assetPath,
          ...profile.args,
          '-vf', VIDEO_PROXY_SCALE_FILTER,
          artifactAbsPath,
        ], { signal: execution.signal });

        if (result.exitCode !== 0) {
          throw new Error(
            `ffmpeg ${profile.codec} proxy exited with code ${result.exitCode}: ${result.stderr.slice(-200)}`,
          );
        }

        const outputStat = statSync(artifactAbsPath);
        openLibrary.connection
          .prepare(
            `INSERT INTO revision_artifacts
               (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
                generator_version, status, generated_at)
             VALUES (?, ?, 'webm_proxy', ?, ?, ?, ?, 'ready', ?)`,
          )
          .run(
            artifactId,
            revisionId,
            profile.mimeType,
            outputStat.size,
            artifactRelPath,
            `ffmpeg@${FFMPEG_VERSION};proxy=${profile.codec};encoder=${profile.encoder}`,
            new Date().toISOString(),
          );

        return artifactId;
      } catch (error) {
        lastError = error;
        this.diagnose('video-proxy.encode', error, {
          libraryId: input.libraryId,
          assetId: input.assetId,
          codec: profile.codec,
          encoder: profile.encoder,
        });
        rmSync(artifactAbsPath, { force: true });
      }
    }

    const failedArtifactRelPath = `${artifactId}.${failedProfile.extension}`;
    this.writeFailedArtifact(
      openLibrary,
      artifactId,
      revisionId,
      'webm_proxy',
      failedProfile.mimeType,
      failedArtifactRelPath,
      `ffmpeg@${FFMPEG_VERSION};proxy=${failedProfile.codec};encoder=${failedProfile.encoder}`,
      lastError,
    );
    throw lastError;
  },

  /** Generate an Opus/Ogg proxy so audio playback does not rely on source codecs. */
    async generateAudioProxy(this: LibraryServiceHost, 
    input: { libraryId: string; assetId: string },
    openLibrary: OpenLibrary,
    assetPath: string,
    revisionId: string,
    ffmpegPath: string,
    artifactsDir: string,
    execution: MediaExecutionContext,
  ): Promise<string> {
    const artifactId = randomUUID();
    const artifactRelPath = `${artifactId}.ogg`;
    const artifactAbsPath = path.join(artifactsDir, artifactRelPath);

    try {
      const result = await this.runFfmpeg(ffmpegPath, [
        '-y',
        '-i', assetPath,
        '-map', '0:a:0?',
        '-vn',
        '-c:a', 'libopus',
        '-threads', '1',
        '-b:a', '128k',
        '-f', 'ogg',
        artifactAbsPath,
      ], { signal: execution.signal });
      if (result.exitCode !== 0) {
        throw new Error(`ffmpeg audio proxy exited with code ${result.exitCode}: ${result.stderr.slice(-200)}`);
      }
      const outputStat = statSync(artifactAbsPath);
      openLibrary.connection.prepare(
        `INSERT INTO revision_artifacts
           (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
            generator_version, status, generated_at)
         VALUES (?, ?, 'audio_proxy', 'audio/ogg', ?, ?, ?, 'ready', ?)`,
      ).run(
        artifactId,
        revisionId,
        outputStat.size,
        artifactRelPath,
        `ffmpeg@${FFMPEG_VERSION};opus@128k`,
        new Date().toISOString(),
      );
      return artifactId;
    } catch (error) {
      this.writeFailedArtifact(
        openLibrary,
        artifactId,
        revisionId,
        'audio_proxy',
        'audio/ogg',
        artifactRelPath,
        `ffmpeg@${FFMPEG_VERSION};opus@128k`,
        error,
      );
      throw error;
    }
  },

  // ── OIIO thumbnail (EXR/TGA and complex TIFF fallback) ─────────────

  /**
   * Prefer the camera's embedded JPEG for a card thumbnail. This path is
   * intentionally card-only: viewer_image must still use OIIO/LibRaw so the
   * embedded preview never masquerades as a full-resolution RAW decode.
   */
    async tryGenerateRawEmbeddedThumbnail(this: LibraryServiceHost, 
    input: { libraryId: string; assetId: string },
    openLibrary: OpenLibrary,
    assetPath: string,
    revisionId: string,
    execution: MediaExecutionContext,
    options?: { allowLargeFallback?: boolean },
  ): Promise<{ artifactId: string } | null> {
    const embedded = extractRawEmbeddedThumbnail(assetPath)
      ?? (options?.allowLargeFallback
        ? extractRawEmbeddedThumbnail(assetPath, { maxBytes: RAW_EMBEDDED_VIEWER_MAX_BYTES })
        : null);
    if (!embedded) return null;
    const embeddedJpeg = embedded.jpeg;

    const artifactId = randomUUID();
    const artifactsDir = this.artifactsDir(openLibrary);
    mkdirSync(artifactsDir, { recursive: true });
    const artifactRelPath = `${artifactId}.jpg`;
    const artifactAbsPath = path.join(artifactsDir, artifactRelPath);

    try {
      const embeddedDimensions = await runSharpDecoder(
        execution.signal,
        execution.lane,
        async () => {
          const sharp = this.options.sharpFn ?? requireSharp();
          let pipeline = sharp(embeddedJpeg, {
            failOn: 'none',
            sequentialRead: true,
            limitInputPixels: false,
          });
          const metadata = await pipeline.metadata();
          const width = metadata.width ?? 0;
          const height = metadata.height ?? 0;
          if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
            throw new Error('Embedded RAW JPEG dimensions are invalid.');
          }
          const ownOrientation = metadata.orientation && metadata.orientation >= 1 && metadata.orientation <= 8
            ? metadata.orientation : null;
          const orientation = ownOrientation ?? embedded.orientation ?? 1;
          if (ownOrientation === null && embedded.orientation !== null) {
            pipeline.destroy?.();
            pipeline = sharp(jpegWithFallbackOrientation(embeddedJpeg, orientation), {
              failOn: 'none', sequentialRead: true, limitInputPixels: false,
            });
          }
          const swapsDimensions = orientation >= 5 && orientation <= 8;
          const orientedWidth = swapsDimensions ? height : width;
          const orientedHeight = swapsDimensions ? width : height;
          await pipeline
            .rotate()
            .toColourspace('srgb')
            .resize({
              width: 512,
              height: 512,
              fit: 'inside',
              withoutEnlargement: true,
            })
            .jpeg({ quality: 72 })
            .toFile(artifactAbsPath);
          return { width: orientedWidth, height: orientedHeight, orientation };
        },
      );
      if (execution.signal?.aborted) {
        throw new DOMException('Media job cancelled after embedded RAW thumbnail generation.', 'AbortError');
      }

      const rawMetadata = execution.includeRawMetadata === false
        ? null
        : await extractRawImageMetadata(
          assetPath,
          this.options.rawImageMetadataParser,
        );
      const sensor = resolvedExtractedPixelSize(rawMetadata ?? {}, {
        width: execution.sourceWidth, height: execution.sourceHeight,
      });
      const sourceOrientation = embedded.orientation ?? embeddedDimensions.orientation;
      // Fresh camera metadata describes sensor pixels. Cached source sizes may
      // already be oriented by an earlier generation, so align those to the
      // decoded preview instead of blindly swapping them a second time.
      const freshSensor = resolvedExtractedPixelSize(rawMetadata ?? {}, null);
      const sourceRotated = freshSensor.width !== null
        ? sourceOrientation >= 5 && sourceOrientation <= 8
        : sensor.width !== null && sensor.height !== null
          && (sensor.width > sensor.height) !== (embeddedDimensions.width > embeddedDimensions.height);
      const sourceWidth = sensor.width === null ? embeddedDimensions.width
        : sourceRotated ? sensor.height! : sensor.width;
      const sourceHeight = sensor.height === null ? embeddedDimensions.height
        : sourceRotated ? sensor.width! : sensor.height;
      const outputStat = statSync(artifactAbsPath);
      openLibrary.connection
        .prepare(
          `INSERT INTO revision_artifacts
             (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
              width, height, generator_version, status, generated_at)
           VALUES (?, ?, 'thumbnail', 'image/jpeg', ?, ?, ?, ?, ?, 'ready', ?)`,
        )
        .run(
          artifactId,
          revisionId,
          outputStat.size,
          artifactRelPath,
          sourceWidth,
          sourceHeight,
          RAW_EMBEDDED_THUMBNAIL_GENERATOR,
          new Date().toISOString(),
        );
      if (rawMetadata) {
        await this.persistRawImageMetadata(openLibrary, input.assetId, revisionId, assetPath, rawMetadata, {
          width: execution.sourceWidth,
          height: execution.sourceHeight,
        });
      }
      return { artifactId };
    } catch (error) {
      rmSync(artifactAbsPath, { force: true });
      if (error instanceof Error && error.name === 'AbortError') throw error;
      this.diagnose('thumbnail.raw-embedded-fallback', error, {
        libraryId: input.libraryId,
        assetId: input.assetId,
        extension: path.extname(assetPath).toLowerCase(),
      });
      return null;
    }
  },

  /**
   * Decode the full-resolution embedded JPEG preview for RAW formats whose
   * sensor stream (e.g. Nikon HE/HE* TicoRAW) cannot be decoded by LibRaw.
   */
  async tryGenerateRawEmbeddedViewerImage(this: LibraryServiceHost,
    input: { libraryId: string; assetId: string },
    openLibrary: OpenLibrary,
    assetPath: string,
    revisionId: string,
    subimage: number,
    execution: MediaExecutionContext,
  ): Promise<{ artifactId: string } | null> {
    const embedded = extractRawEmbeddedViewerPreview(assetPath);
    if (!embedded) return null;
    const embeddedJpeg = embedded.jpeg;

    const artifactId = randomUUID();
    const artifactsDir = this.artifactsDir(openLibrary);
    mkdirSync(artifactsDir, { recursive: true });
    const artifactRelPath = `${artifactId}.jpg`;
    const artifactAbsPath = path.join(artifactsDir, artifactRelPath);

    try {
      const dimensions = await runSharpDecoder(
        execution.signal,
        execution.lane,
        async () => {
          const sharp = this.options.sharpFn ?? requireSharp();
          let pipeline = sharp(embeddedJpeg, {
            failOn: 'none',
            sequentialRead: true,
            limitInputPixels: false,
          });
          const metadata = await pipeline.metadata();
          const width = metadata.width ?? 0;
          const height = metadata.height ?? 0;
          if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0) {
            throw new Error('Embedded RAW viewer JPEG dimensions are invalid.');
          }
          const ownOrientation = metadata.orientation && metadata.orientation >= 1 && metadata.orientation <= 8
            ? metadata.orientation : null;
          const orientation = ownOrientation ?? embedded.orientation ?? 1;
          if (ownOrientation === null && embedded.orientation !== null) {
            pipeline.destroy?.();
            pipeline = sharp(jpegWithFallbackOrientation(embeddedJpeg, orientation), {
              failOn: 'none', sequentialRead: true, limitInputPixels: false,
            });
          }
          const swapsDimensions = orientation >= 5 && orientation <= 8;
          const orientedWidth = swapsDimensions ? height : width;
          const orientedHeight = swapsDimensions ? width : height;
          await pipeline
            .rotate()
            .toColourspace('srgb')
            .jpeg({ quality: 95 })
            .toFile(artifactAbsPath);
          return { width: orientedWidth, height: orientedHeight };
        },
      );
      if (execution.signal?.aborted) {
        throw new DOMException('Media job cancelled after embedded RAW viewer generation.', 'AbortError');
      }
      const outputStat = statSync(artifactAbsPath);
      openLibrary.connection
        .prepare(
          `INSERT INTO revision_artifacts
             (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
              width, height, generator_version, status, generated_at)
           VALUES (?, ?, 'viewer_image', 'image/jpeg', ?, ?, ?, ?, ?, 'ready', ?)`,
        )
        .run(
          artifactId,
          revisionId,
          outputStat.size,
          artifactRelPath,
          dimensions.width,
          dimensions.height,
          `${rawViewerGeneratorPrefix(assetPath)}raw-embedded-jpeg@1;subimage=${subimage};display-uint8`,
          new Date().toISOString(),
        );
      return { artifactId };
    } catch (error) {
      rmSync(artifactAbsPath, { force: true });
      if (error instanceof Error && error.name === 'AbortError') throw error;
      this.diagnose('viewer.raw-embedded-fallback', error, {
        libraryId: input.libraryId,
        assetId: input.assetId,
        extension: path.extname(assetPath).toLowerCase(),
      });
      return null;
    }
  },

  async rawViewerDisplayTone(this: LibraryServiceHost, 
    assetPath: string,
    oiiotoolPath: string,
    nativeInput: MediaNativeMemoryEstimateInput,
    execution: MediaExecutionContext,
  ): Promise<RawViewerTone | null> {
    const embeddedJpeg = extractRawEmbeddedJpegThumbnail(assetPath);
    if (!embeddedJpeg) return null;
    try {
      const previewCdf = await runSharpDecoder(execution.signal, execution.lane, async () => {
        const sharp = this.options.sharpFn ?? requireSharp();
        const bitmap = await sharp(embeddedJpeg, { failOn: 'none', limitInputPixels: false })
          .rotate()
          .toColourspace('srgb')
          .resize({ width: 128, height: 85, fit: 'fill' })
          .raw!()
          .toBuffer!({ resolveWithObject: true });
        return rawViewerLuminanceCdf(bitmap.data, bitmap.info.channels);
      });
      if (!previewCdf) return null;
      const probe = await this.runOiio(oiiotoolPath, rawViewerProbeArgs(assetPath), {
        signal: execution.signal,
        memory: nativeInput,
      });
      if (probe.exitCode !== 0) return null;
      return rawViewerToneFromProbe(previewCdf, probe.stdout.toString('utf8'));
    } catch (error) {
      throwIfMediaExecutionAborted(execution.signal);
      const resourceError = asMediaResourceExhaustedError(error, 'oiio');
      if (resourceError) throw resourceError;
      this.diagnose('oiio.raw-viewer-color-probe', error, {
        extension: path.extname(assetPath).toLowerCase(),
      });
      return null;
    }
  },

  async generateOiiOThumbnail(this: LibraryServiceHost, 
    input: { libraryId: string; assetId: string },
    openLibrary: OpenLibrary,
    assetPath: string,
    revisionId: string,
    options: {
      exposureStops?: number;
      inputColorSpace?: string;
      subimage?: number;
      artifactKind?: 'thumbnail' | 'viewer_image';
    } = {},
    execution: MediaExecutionContext = {},
  ): Promise<{ artifactId: string }> {
    const oiiotoolPath = resolveOiiotoolPath();
    const artifactId = randomUUID();
    const artifactsDir = this.artifactsDir(openLibrary);
    mkdirSync(artifactsDir, { recursive: true });
    const artifactKind = options.artifactKind ?? 'thumbnail';
    const isViewerImage = artifactKind === 'viewer_image';
    // RAW has no alpha. Its full-resolution PNG spends most of the viewer's
    // wait compressing a camera-sized raster, so use a display-ready JPEG.
    const isRawViewerImage = isViewerImage && isRawImageExtension(assetPath);
    const isArwViewerImage = isRawViewerImage && path.extname(assetPath).toLowerCase() === '.arw';
    const artifactMimeType = isRawViewerImage ? 'image/jpeg' : 'image/png';
    const artifactRelPath = `${artifactId}.${isRawViewerImage ? 'jpg' : 'png'}`;
    const artifactAbsPath = path.join(artifactsDir, artifactRelPath);
    let subimage = Number.isSafeInteger(options.subimage) && (options.subimage ?? 0) >= 0
      ? options.subimage ?? 0
      : 0;
    const isIcoAsset = path.extname(assetPath).toLowerCase() === '.ico';
    if (isIcoAsset && options.subimage === undefined) {
      // OIIO exposes ICO entries as subimages in directory order.  The first
      // entry is commonly 16px, so explicitly select the largest directory
      // entry instead of letting the decoder upscale a tiny icon.
      try {
        const icoPageSizes = readIcoPageSizesFromPath(assetPath);
        subimage = pickLargestIcoPage(icoPageSizes);
      } catch (error) {
        this.diagnose('oiio.ico-page-directory', error, { assetPath });
      }
    }

    try {
      const exposureStops = Number.isFinite(options.exposureStops)
        ? Math.max(-10, Math.min(10, options.exposureStops ?? 0))
        : 0;
      const exposureMultiplier = 2 ** exposureStops;
      const inputColorSpace = options.inputColorSpace?.trim() || null;
      const exposureValues = [
        exposureMultiplier,
        exposureMultiplier,
        exposureMultiplier,
        1,
      ].join(',');
      const isRawAsset = isRawImageExtension(assetPath);
      const isNefAsset = path.extname(assetPath).toLowerCase() === '.nef';
      const isNikonHeNef = isNefAsset && isNikonHighEfficiencyNef(assetPath);
      // Keep the card artifact inside a 512px square while preserving the
      // source aspect ratio. `--resize 0x512` makes a 2048x1024 source into a
      // 1024x512 card, which is twice as wide as the card contract and caused
      // the real TIFF E2E to expose the wrong raster size. This is an output
      // presentation size, not a source acceptance or processing limit.
      const resizeArgs = isViewerImage ? [] : ['--fit', '512x512'];
      // Chromium <img> does not paint 16-bit PNG. Card and viewer outputs are
      // display files, so force 8-bit before writing the PNG.
      const displayDepthArgs = ['-d', 'uint8'];

      if (isRawAsset && !isViewerImage) {
        const embeddedThumbnail = await this.tryGenerateRawEmbeddedThumbnail(
          input,
          openLibrary,
          assetPath,
          revisionId,
          execution,
          { allowLargeFallback: isNikonHeNef },
        );
        if (embeddedThumbnail) return embeddedThumbnail;
      }

      if (isRawViewerImage && isNikonHeNef) {
        const embeddedViewer = await this.tryGenerateRawEmbeddedViewerImage(
          input,
          openLibrary,
          assetPath,
          revisionId,
          subimage,
          execution,
        );
        if (embeddedViewer) return embeddedViewer;
      }

      if (isNikonHeNef) {
        throw new OiioInvocationError(
          'OIIO_GENERATION_FAILED',
          'Nikon High Efficiency (HE/HE*) RAW sensor decoding is not supported by bundled LibRaw and no usable embedded JPEG preview was found.',
        );
      }

      const nativeInput = await inspectMediaNativeInput(assetPath, execution);
      const viewerTone = isArwViewerImage
        ? await this.rawViewerDisplayTone(assetPath, oiiotoolPath, nativeInput, execution)
        : null;

      // LibRaw already converts camera RAW data to its display-ready default
      // output. Running that result through the studio OCIO display transform
      // makes some ARW/RAW files fail with OIIO_COLOR_TRANSFORM_FAILED, so RAW
      // stays on the decoder's default sRGB path. EXR/TGA and other OIIO
      // formats retain the established explicit OCIO route.
      const args: string[] = isRawAsset
        ? [
            // PPG keeps the full ARW raster while reducing demosaic time. The
            // camera JPEG determines the tone; LibRaw auto brightness alone
            // washes out some dark scenes and undercorrects others.
            ...(isArwViewerImage
              ? ['--iconfig', 'raw:auto_bright', '0', '--iconfig', 'raw:Demosaic', 'PPG']
              : []),
            '--subimage', String(subimage),
            assetPath,
            ...resizeArgs,
            ...(viewerTone
              ? ['--mulc', String(viewerTone.gain), '--powc', String(viewerTone.power)]
              : []),
            ...displayDepthArgs,
            ...(isRawViewerImage ? ['--compression', 'jpeg:95'] : []),
            '-o', artifactAbsPath,
          ]
        : [
            '--colorconfig', SERPENT_OCIO_CONFIG,
            '--subimage', String(subimage),
            assetPath,
            ...(inputColorSpace ? ['--iscolorspace', inputColorSpace] : []),
            // Preserve alpha while applying exposure to RGB color channels.
            '--mulc', exposureValues,
            // Empty display/view select the OCIO config defaults. Literal "default"
            // would instead request names that the selected config may not define.
            inputColorSpace
              ? `--ociodisplay:from=${inputColorSpace}:unpremult=1`
              : '--ociodisplay:unpremult=1',
            '', '',
            ...resizeArgs,
            ...displayDepthArgs,
            '-o', artifactAbsPath,
          ];

      const result = await this.runOiio(oiiotoolPath, args, {
        signal: execution.signal,
        memory: nativeInput,
      });

      if (result.exitCode !== 0) {
        if (isRawViewerImage) {
          const embeddedFallback = await this.tryGenerateRawEmbeddedViewerImage(
            input,
            openLibrary,
            assetPath,
            revisionId,
            subimage,
            execution,
          );
          if (embeddedFallback) return embeddedFallback;
        }
        throw new OiioInvocationError(
          oiioFailureCode(result.stderr),
          `oiiotool ${isRawAsset ? 'RAW decode' : 'OCIO display transform'} exited with code ${result.exitCode}: ${result.stderr.slice(-8192)}`,
        );
      }

      const outputStat = statSync(artifactAbsPath);
      const rawMetadata = isRawAsset && !isViewerImage && execution.includeRawMetadata !== false
        ? await extractRawImageMetadata(
          assetPath,
          this.options.rawImageMetadataParser,
        )
        : null;
      openLibrary.connection
        .prepare(
          `INSERT INTO revision_artifacts
             (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
              generator_version, status, generated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'ready', ?)`,
        )
        .run(artifactId, revisionId, artifactKind, artifactMimeType, outputStat.size, artifactRelPath,
          (isRawAsset
            ? `${isViewerImage ? rawViewerGeneratorPrefix(assetPath) : `oiio@${OIIO_VERSION};raw-default-srgb;${isNefAsset ? 'nefhe1;' : ''}`}subimage=${subimage};display-uint8`
            : isIcoAsset
              ? `oiio@${OIIO_VERSION};ico-largest-v1;subimage=${subimage};display-uint8`
              : `oiio@${OIIO_VERSION};${isViewerImage ? 'viewer-full;' : ''}ocio=studio-v4-aces2;colorspace=${inputColorSpace ?? 'auto'};exposure=${exposureStops};subimage=${subimage};display-uint8`) + `;${OIIO_LITERAL_PATHS_MARK}`,
          new Date().toISOString());
      if (rawMetadata) {
        await this.persistRawImageMetadata(openLibrary, input.assetId, revisionId, assetPath, rawMetadata, {
          width: execution.sourceWidth,
          height: execution.sourceHeight,
        });
      }

      return { artifactId };
    } catch (error) {
      const resourceError = asMediaResourceExhaustedError(error, 'oiio');
      const errorCode: OiioArtifactErrorCode | typeof MEDIA_RESOURCE_EXHAUSTED_ERROR_CODE = resourceError
        ? MEDIA_RESOURCE_EXHAUSTED_ERROR_CODE
        : isMissingPathError(error)
        ? 'OIIO_REQUIRED'
        : error instanceof OiioInvocationError
          ? error.artifactErrorCode
          : 'OIIO_GENERATION_FAILED';

      this.diagnose('oiio.thumbnail', error, {
        libraryId: input.libraryId,
        assetId: input.assetId,
        extension: path.extname(assetPath).toLowerCase(),
        errorCode,
        ocioConfig: SERPENT_OCIO_CONFIG,
      });

      openLibrary.connection
        .prepare(
          `INSERT INTO revision_artifacts
             (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
              generator_version, status, error_code, generated_at)
           VALUES (?, ?, ?, ?, 0, ?, ?, 'failed', ?, ?)`,
        )
        .run(
          artifactId, revisionId, artifactKind, artifactMimeType, artifactRelPath,
          (isRawImageExtension(assetPath)
            ? `${isViewerImage ? rawViewerGeneratorPrefix(assetPath) : `oiio@${OIIO_VERSION};raw-default-srgb;`}subimage=${subimage}`
            : isIcoAsset
              ? `oiio@${OIIO_VERSION};ico-largest-v1;subimage=${subimage}`
              : `oiio@${OIIO_VERSION};${isViewerImage ? 'viewer-full;' : ''}ocio=studio-v4-aces2;subimage=${subimage}`) + `;${OIIO_LITERAL_PATHS_MARK}`,
          errorCode,
          new Date().toISOString(),
        );

      if (resourceError) throw resourceError;
      throw new LibraryServiceError('INTERNAL_ERROR', {
        cause: error,
        reason: errorCode === 'OIIO_REQUIRED' ? 'OIIO_REQUIRED' : 'MEDIA_PROCESSING_FAILED',
      });
    }
  },

  /**
   * Store the small, allow-listed EXIF/IPTC/XMP projection used by the image
   * Inspector. Metadata extraction is deliberately best-effort: a file with
   * no readable embedded metadata must still keep its successful thumbnail.
   */
    async persistRawImageMetadata(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    assetId: string,
    revisionId: string,
    assetPath: string,
    metadata: RawImageMetadata,
    knownDimensions?: { width?: number | null; height?: number | null },
  ): Promise<boolean> {
    const artifactId = randomUUID();
    const artifactsDir = this.artifactsDir(openLibrary);
    const artifactRelPath = `${artifactId}.json`;
    const artifactAbsPath = path.join(artifactsDir, artifactRelPath);
    try {
      const hasKnownDimensions = Number.isSafeInteger(knownDimensions?.width)
        && Number.isSafeInteger(knownDimensions?.height)
        && knownDimensions!.width! > 0
        && knownDimensions!.height! > 0;
      const headerSize = hasKnownDimensions
        ? { width: knownDimensions!.width!, height: knownDimensions!.height! }
        : await readImageDimensions(assetPath);
      const sensorSize = resolvedExtractedPixelSize(metadata, headerSize);
      const hasSensorMetadata = resolvedExtractedPixelSize(metadata, null).width !== null;
      const pixelSize = hasSensorMetadata && rawOrientationSwapsDimensions(metadata.orientation)
        ? { width: sensorSize.height, height: sensorSize.width } : sensorSize;
      const stored = { ...metadata, width: pixelSize.width, height: pixelSize.height };
      writeFileSync(artifactAbsPath, JSON.stringify(stored, null, 2), 'utf-8');
      const outputStat = statSync(artifactAbsPath);
      const now = new Date().toISOString();
      openLibrary.connection.transaction(() => {
        openLibrary.connection
          .prepare(
            `UPDATE revision_artifacts
                SET invalidated_at = ?
              WHERE revision_id = ?
                AND kind = 'extracted_metadata'
                AND invalidated_at IS NULL`,
          )
          .run(now, revisionId);
        openLibrary.connection
          .prepare(
            `INSERT INTO revision_artifacts
               (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
                width, height, generator_version, status, generated_at)
             VALUES (?, ?, 'extracted_metadata', 'application/json', ?, ?, ?, ?, ?, 'ready', ?)`,
          )
          .run(
            artifactId,
            revisionId,
            outputStat.size,
            artifactRelPath,
            pixelSize.width,
            pixelSize.height,
            EMBEDDED_IMAGE_METADATA_GENERATOR,
            now,
        );
      })();
      const currentRevision = openLibrary.connection
        .prepare('SELECT current_revision_id FROM assets WHERE asset_id = ?')
        .get(assetId) as { current_revision_id: string | null } | undefined;
      if (currentRevision?.current_revision_id === revisionId) {
        this.syncAssetSearchContent(
          openLibrary.connection,
          assetId,
          embeddedMetadataSearchText(metadata),
          revisionId,
        );
      }
      return true;
    } catch (error) {
      rmSync(artifactAbsPath, { force: true });
      this.diagnose('image.raw-metadata', error, {
        revisionId,
        extension: path.extname(assetPath).toLowerCase(),
      });
      return false;
    }
  },
};
