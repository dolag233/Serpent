import { IMAGE_EXTENSIONS, isSupportedOnlineVideoExtension, JPEG_IMAGE_EXTENSIONS } from '../../../shared/media-formats';
import { type OnlineAssetDescriptor, parseOnlineAssetDescriptor } from '../../../shared/online-assets';
import { existsSync, mkdirSync, closeSync, openSync, readFileSync, readSync, renameSync, rmSync, statfsSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { findMotionPhotoTrailer } from '../../../shared/live-photo';
import { FFMPEG_VERSION, IMPORTED_ANIMATED_THUMBNAIL_GENERATOR, IMPORTED_THUMBNAIL_GENERATOR, NORMALIZATION_MEMORY_INPUT_MAX_BYTES, requireSharp, SHARP_THUMBNAIL_GENERATOR, SHARP_VERSION } from '../infra/media-and-url-utils';
import { IMAGE_HEADER_PROBE_CONCURRENCY, isMissingPathError, runSharpDecoder } from '../infra/process-and-fs-runtime';
import { renderOnlineThumbnailJpeg } from '../../online/online-worker-helpers';
import { type MediaExecutionContext, type OpenLibrary, serviceError, StaleMediaRevisionError, type VisibleImageDimensions } from '../infra/domain-models-and-errors';
import { LibraryServiceState } from '../service-core';
import { IMPORTED_THUMBNAIL_MAX_BYTES, IMPORTED_THUMBNAIL_MAX_EDGE, IMPORTED_THUMBNAIL_PRESERVED_GENERATOR, importedThumbnailNeedsNormalization, isLegacyImportedThumbnailGenerator } from '../../imported-thumbnail-policy';
import { columnsFor } from '../../lenient-columns';
import { artifactIdentityForPersistedRow } from '../../artifact-policy';
import { readFile as readFileAsync } from 'node:fs/promises';
import { removePathWithSyncRetry } from '../../windows-fs-retry';
import { readImageDimensions } from '../../image-dimensions';
import { GIF_GOOD_PAGE_SCORE_THRESHOLD, GIF_THUMBNAIL_PROBE_SIZE, pickBestGifPage, sampleGifPageIndices, scoreRawRgbFrame } from '../../gif-thumbnail-page';
import { buildGifExtractedMetadata, type GifExtractedMetadata } from '../../gif-metadata';
import { isDecoderMissingInputError } from '../../../shared/protocol/errors';
import { resolveFfmpegPath } from '../../binary-resolver';
import { resolveSourceDirectRoute } from '../../../shared/asset-preview';
import { computeThumbnailDimensions, THUMBNAIL_TARGET_LONG_EDGE_PX } from '../../../shared/thumbnail-sizing';
import type { LibraryServiceHost } from '../service-host';

export interface ImageThumbnailDimensionPublic {
  backfillMissingImageDimensions(libraryId: string, limit?: number): Array<{
    assetId: string;
    width: number;
    height: number;
    revisionId: string;
    previewKind: 'source' | null;
    previewRevisionId: string | null;
  }>;
  persistVisibleWindowImageDimensions(libraryId: string, assetIds: string[]): Array<{
    assetId: string;
    width: number;
    height: number;
    revisionId: string;
    previewKind: 'source' | null;
    previewRevisionId: string | null;
  }>;
  persistVisibleWindowImageDimensionsAsync(libraryId: string, assetIds: string[], signal?: AbortSignal, onReady?: (item: VisibleImageDimensions) => void, isWanted?: (assetId: string) => boolean): Promise<VisibleImageDimensions[]>;
}

export interface ImageThumbnailDimensionInternal {
  generateHeifImage(openLibrary: OpenLibrary, assetPath: string, revisionId: string, kind: 'thumbnail' | 'viewer_image', signal?: AbortSignal): Promise<{ artifactId: string }>;
  generateOnlineAssetThumbnail(input: { libraryId: string; assetId: string }, openLibrary: OpenLibrary, assetPath: string, revisionId: string, execution: MediaExecutionContext): Promise<{ artifactId: string } | null>;
  normalizeImportedThumbnailArtifact(openLibrary: OpenLibrary, input: { assetId: string; revisionId: string }, execution: MediaExecutionContext): Promise<{ artifactId: string } | null>;
  generateImageThumbnail(input: { libraryId: string; assetId: string }, openLibrary: OpenLibrary, assetPath: string, revisionId: string, execution: MediaExecutionContext): Promise<{ artifactId: string }>;
  tryExtractMotionPhotoArtifact(input: { libraryId: string; assetId: string }, openLibrary: OpenLibrary, assetPath: string, revisionId: string, thumbnailArtifactId: string): void;
  tryGenerateTruncatedJpegThumbnail(input: {
    openLibrary: OpenLibrary;
    assetPath: string;
    revisionId: string;
    artifactId: string;
    artifactRelPath: string;
    artifactAbsPath: string;
    execution: MediaExecutionContext;
    input: { libraryId: string; assetId: string };
  }): Promise<boolean>;
  persistSourceImageDimensionsForAssets(openLibrary: OpenLibrary, assetIds: string[]): void;
}

export const imageThumbnailDimensionDomain: ImageThumbnailDimensionPublic & ImageThumbnailDimensionInternal & ThisType<LibraryServiceHost> = {
  async generateOnlineAssetThumbnail(this: LibraryServiceHost, 
    input: { libraryId: string; assetId: string },
    openLibrary: OpenLibrary,
    assetPath: string,
    revisionId: string,
    execution: MediaExecutionContext,
  ): Promise<{ artifactId: string } | null> {
    if (execution.signal?.aborted) {
      throw new DOMException('Media job cancelled before online cover generation.', 'AbortError');
    }
    const isVideo = isSupportedOnlineVideoExtension(assetPath);
    let descriptor: OnlineAssetDescriptor | null;
    try {
      descriptor = parseOnlineAssetDescriptor(readFileSync(assetPath, 'utf-8'));
    } catch {
      descriptor = null;
    }
    if (!descriptor) {
      descriptor = {
        version: 1,
        kind: isVideo ? 'video' : 'webpage',
        url: 'https://serpent.invalid/',
        title: path.basename(assetPath),
        site: 'web',
        capturedAt: new Date().toISOString(),
      };
    }

    let fetchedBytes: Uint8Array | undefined;
    if (this.options.onlineThumbnailGenerator) {
      try {
        const thumbRes = await this.options.onlineThumbnailGenerator({
          type: 'online-media.thumbnail.request',
          requestId: randomUUID(),
          descriptor,
        });
        if (thumbRes.result.status === 'ready') {
          fetchedBytes = thumbRes.result.imageBytes;
        }
      } catch (error) {
        if (execution.signal?.aborted) throw error;
        this.diagnose('online.thumbnail.fetch-fallback', error, { assetId: input.assetId });
      }
    }
    if (execution.signal?.aborted) {
      throw new DOMException('Media job cancelled after online cover fetch.', 'AbortError');
    }

    if (isVideo && !fetchedBytes) {
      try {
        fetchedBytes = await this.captureOnlineVideoFrameAtThirtyPercent(
          descriptor,
          execution,
        );
      } catch (error) {
        if (execution.signal?.aborted) throw error;
        this.diagnose('online.thumbnail.video-frame-fallback', error, { assetId: input.assetId });
      }
    }
    if (execution.signal?.aborted) {
      throw new DOMException('Media job cancelled after online video frame capture.', 'AbortError');
    }

    const sharp = this.options.sharpFn ?? requireSharp();
    const rendered = await runSharpDecoder(
      execution.signal,
      execution.lane,
      () => renderOnlineThumbnailJpeg({ descriptor: descriptor!, imageBytes: fetchedBytes, sharp }),
      {
        sourceByteSize: fetchedBytes?.byteLength ?? 1024,
        width: descriptor.width ?? 512,
        height: descriptor.height ?? 360,
      },
    );

    const artifactId = randomUUID();
    const artifactsDir = this.artifactsDir(openLibrary);
    const artifactKind = isVideo ? 'video_poster' : 'thumbnail';
    // Never overwrite a valid non-fallback cover with a placeholder fallback if
    // a refresh/re-render encounters a transient fetch or offscreen error.
    if (rendered.fromFallback) {
      const existingNonFallback = openLibrary.connection
        .prepare(
          `SELECT artifact_id, file_path
             FROM revision_artifacts
            WHERE revision_id = ?
              AND kind = ?
              AND status = 'ready'
              AND invalidated_at IS NULL
              AND generator_version NOT LIKE '%-fallback@1'
            ORDER BY generated_at DESC
            LIMIT 1`,
        )
        .get(revisionId, artifactKind) as { artifact_id: string; file_path: string } | undefined;
      if (
        existingNonFallback?.file_path
        && existsSync(path.join(artifactsDir, existingNonFallback.file_path))
      ) {
        return { artifactId: existingNonFallback.artifact_id };
      }
    }

    mkdirSync(artifactsDir, { recursive: true });
    const artifactRelPath = `${artifactId}.jpg`;
    const artifactAbsPath = path.join(artifactsDir, artifactRelPath);
    writeFileSync(artifactAbsPath, rendered.buffer);

    const now = new Date().toISOString();
    const generatorVersion = rendered.fromFallback
      ? (isVideo ? 'online-video-fallback@1' : 'online-webpage-fallback@1')
      : (isVideo ? 'online-video@1' : 'online-webpage@1');
    openLibrary.connection.transaction(() => {
      openLibrary.connection
        .prepare(
          `UPDATE revision_artifacts
              SET invalidated_at = ?
            WHERE revision_id = ?
              AND kind = ?
              AND invalidated_at IS NULL`,
        )
        .run(now, revisionId, artifactKind);
      openLibrary.connection
        .prepare(
          `INSERT INTO revision_artifacts
             (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
              width, height, generator_version, status, generated_at)
           VALUES (?, ?, ?, 'image/jpeg', ?, ?, ?, ?, ?, 'ready', ?)`,
        )
        .run(
          artifactId,
          revisionId,
          artifactKind,
          rendered.buffer.byteLength,
          artifactRelPath,
          rendered.width,
          rendered.height,
          generatorVersion,
          now,
        );
      if (isVideo && (descriptor.durationMs != null || (descriptor.width && descriptor.height))) {
        const metaArtifactId = randomUUID();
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
                width, height, duration_ms, generator_version, status, generated_at)
             VALUES (?, ?, 'extracted_metadata', 'application/json', 0, '', ?, ?, ?, ?, 'ready', ?)`,
          )
          .run(
            metaArtifactId,
            revisionId,
            descriptor.width ?? rendered.width,
            descriptor.height ?? rendered.height,
            descriptor.durationMs ?? null,
            generatorVersion,
            now,
          );
      }
    })();

    return { artifactId };
  },

  // ── Image thumbnail (sharp) ────────────────────────────────────────

  /**
   * Replace one legacy Eagle/Billfish card preview with a bounded 512px
   * derivative. The old row stays ready throughout decoding and is swapped in
   * one SQLite transaction, so a failed conversion cannot blank the card.
   */
    async normalizeImportedThumbnailArtifact(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    input: { assetId: string; revisionId: string },
    execution: MediaExecutionContext,
  ): Promise<{ artifactId: string } | null> {
    const asset = openLibrary.connection
      .prepare(
        `SELECT relative_file_path, current_revision_id
           FROM assets
          WHERE asset_id = ?`,
      )
      .get(input.assetId) as {
        relative_file_path: string;
        current_revision_id: string | null;
      } | undefined;
    if (!asset) {
      throw new StaleMediaRevisionError('Imported thumbnail asset was deleted before normalization.');
    }
    if (asset.current_revision_id !== input.revisionId) {
      throw new StaleMediaRevisionError('Imported thumbnail revision is no longer current.');
    }
    const mediaType = LibraryServiceState.detectMediaType(asset.relative_file_path);
    const artifactKind = mediaType === 'video' ? 'video_poster' : 'thumbnail';
    const legacy = openLibrary.connection
      .prepare(
        `SELECT artifact_id, file_path, mime_type, byte_size, generator_version
           FROM revision_artifacts
          WHERE revision_id = ?
            AND kind = ?
            AND status = 'ready'
            AND invalidated_at IS NULL
          LIMIT 1`,
      )
      .get(input.revisionId, artifactKind) as {
        artifact_id: string;
        file_path: string;
        mime_type: string;
        byte_size: number;
        generator_version: string;
      } | undefined;
    if (!legacy || !isLegacyImportedThumbnailGenerator(legacy.generator_version)) {
      return null;
    }

    const oldArtifactPath = this.artifactFilePathFromRow(openLibrary, legacy.file_path);
    const newArtifactId = randomUUID();
    const artifactsDir = this.artifactsDir(openLibrary);
    mkdirSync(artifactsDir, { recursive: true });
    let temporaryPath: string | undefined;
    let finalPath: string | undefined;
    let replacementCommitted = false;
    const throwIfCancelled = (): void => {
      if (execution.signal?.aborted) {
        throw new DOMException('Imported thumbnail normalization was cancelled.', 'AbortError');
      }
    };
    const assertCurrentRevision = (): void => {
      const current = openLibrary.connection
        .prepare('SELECT current_revision_id FROM assets WHERE asset_id = ?')
        .get(input.assetId) as { current_revision_id: string | null } | undefined;
      if (!current || current.current_revision_id !== input.revisionId) {
        throw new StaleMediaRevisionError('Imported thumbnail revision is no longer current.');
      }
    };
    const markCurrentArtifact = (
      generatorVersion: string,
      previewDimensions: { width: number; height: number },
    ): void => {
      throwIfCancelled();
      const now = new Date().toISOString();
      openLibrary.connection.transaction(() => {
        throwIfCancelled();
        assertCurrentRevision();
        const current = openLibrary.connection
          .prepare(
            `SELECT artifact_id
               FROM revision_artifacts
              WHERE revision_id = ?
                AND kind = ?
                AND status = 'ready'
                AND invalidated_at IS NULL
              LIMIT 1`,
          )
          .get(input.revisionId, artifactKind) as { artifact_id: string } | undefined;
        if (!current || current.artifact_id !== legacy.artifact_id) {
          throw new Error('Imported thumbnail became stale before marking complete.');
        }
        const artifactColumns = columnsFor(openLibrary.connection, 'revision_artifacts');
        const identity = artifactIdentityForPersistedRow({
          assetId: input.assetId,
          revisionId: input.revisionId,
          kind: artifactKind,
          generatorVersion,
        });
        const hasIdentityColumns = [
          'artifact_role',
          'generator_id',
          'settings_hash',
          'artifact_key',
        ].every((column) => artifactColumns.has(column));
        if (hasIdentityColumns && identity === null) {
          throw new Error('Imported thumbnail has no artifact identity role.');
        }
        const updateColumns = ['generator_version = ?'];
        const updateParameters: unknown[] = [generatorVersion];
        if (artifactColumns.has('width') && artifactColumns.has('height')) {
          updateColumns.push('width = ?', 'height = ?');
          updateParameters.push(previewDimensions.width, previewDimensions.height);
        }
        if (hasIdentityColumns) {
          updateColumns.push(
            'artifact_role = ?',
            'generator_id = ?',
            'settings_hash = ?',
            'artifact_key = ?',
          );
          updateParameters.push(
            identity!.role,
            identity!.generatorId,
            identity!.settingsHash,
            identity!.key,
          );
        }
        updateColumns.push('generated_at = ?');
        updateParameters.push(
          now,
          legacy.artifact_id,
          input.revisionId,
          input.assetId,
          input.revisionId,
        );
        const result = openLibrary.connection
          .prepare(
            `UPDATE revision_artifacts
                SET ${updateColumns.join(', ')}
              WHERE artifact_id = ?
                AND revision_id = ?
                AND invalidated_at IS NULL
                AND EXISTS (
                  SELECT 1 FROM assets
                   WHERE asset_id = ?
                     AND current_revision_id = ?
                )`,
          )
          .run(...updateParameters);
        if (result.changes !== 1) {
          assertCurrentRevision();
          throw new Error('Imported thumbnail became stale before marking complete.');
        }
      })();
    };

    try {
      const output = await runSharpDecoder(
        execution.signal,
        execution.lane,
        async () => {
          const sharp = this.options.sharpFn ?? requireSharp();
          // Buffer ordinary thumbnails so libvips cannot retain a Windows
          // source handle after committing the replacement. Large legacy
          // previews still use its file-backed path to bound memory use.
          const oldSize = statSync(oldArtifactPath).size;
          const source = oldSize <= NORMALIZATION_MEMORY_INPUT_MAX_BYTES
            ? await readFileAsync(oldArtifactPath, { signal: execution.signal })
            : oldArtifactPath;
          const probe = sharp(source, {
            failOn: 'error',
            sequentialRead: true,
            // This is a user-provided media artifact. Do not impose a
            // product-side pixel limit; cancellation remains the only caller
            // controlled stop condition.
            limitInputPixels: false,
          });
          const metadata = await probe.metadata().finally(() => probe.destroy?.());
          throwIfCancelled();
          const inputWidth = metadata.width ?? 0;
          const inputHeight = metadata.height ?? 0;
          const pages = metadata.pages ?? 1;
          if (!Number.isSafeInteger(pages) || pages < 1) {
            throw new Error('Sharp returned invalid page metadata for the imported thumbnail.');
          }
          const extension = path.extname(oldArtifactPath).toLowerCase();
          const format = metadata.format?.toLowerCase();
          const animated = pages > 1
            && (format === 'gif' || format === 'webp' || extension === '.gif' || extension === '.webp');
          const needsNormalization = importedThumbnailNeedsNormalization({
            byteSize: legacy.byte_size,
            height: inputHeight,
            width: inputWidth,
          });
          const verifyDecodedPixels = async (): Promise<void> => {
            // metadata() only reads container headers. Decode each page one at
            // a time so a bounded preview is not marked preserved while its
            // compressed pixel stream is truncated, and never materialize all
            // animation frames in one native buffer.
            for (let page = 0; page < pages; page += 1) {
              throwIfCancelled();
              const pageDecoder = sharp(source, {
                animated: pages > 1,
                failOn: 'error',
                page,
                pages: 1,
                sequentialRead: true,
                limitInputPixels: false,
              });
              const rawDecoder = pageDecoder.raw?.();
              if (!rawDecoder?.toBuffer) {
                throw new Error('Sharp cannot validate imported thumbnail pixels.');
              }
              await rawDecoder.toBuffer().finally(() => rawDecoder.destroy?.());
              throwIfCancelled();
            }
          };
          // An imported animated preview is already the user's chosen card
          // image. Flattening it into a JPEG/WEBP would silently change its
          // semantics, so leave the copied artifact in place after validating
          // every frame and persist a current-generator marker. Without that
          // marker every subsequent startup backfill would enqueue it again.
          if (animated) {
            await verifyDecodedPixels();
            markCurrentArtifact(IMPORTED_ANIMATED_THUMBNAIL_GENERATOR, {
              height: inputHeight,
              width: inputWidth,
            });
            // Keep the existing artifact publication path unchanged. The
            // durable generator marker above is the completion record; no
            // newly generated artifact needs to be published for an
            // animation that was intentionally preserved in its original
            // format.
            return null;
          }
          // A source asset can be 4K while its external card preview is
          // already bounded. These are the actual preview dimensions, and the
          // pixel stream has now been decoded rather than merely inspected.
          if (!needsNormalization) {
            await verifyDecodedPixels();
            markCurrentArtifact(IMPORTED_THUMBNAIL_PRESERVED_GENERATOR, {
              height: inputHeight,
              width: inputWidth,
            });
            return null;
          }
          const hasAlpha = metadata.hasAlpha === true || metadata.channels === 4;
          const extensionForOutput = hasAlpha ? 'webp' : 'jpg';
          const relativePath = `${newArtifactId}.${extensionForOutput}`;
          const tempRelativePath = `${newArtifactId}.tmp`;
          const outputPath = path.join(artifactsDir, relativePath);
          const tempPath = path.join(artifactsDir, tempRelativePath);
          const qualityLevels = hasAlpha ? [80, 60, 40, 25] : [72, 56, 40, 28];
          const outputEdges = [
            IMPORTED_THUMBNAIL_MAX_EDGE,
            448,
            384,
            320,
            256,
          ];
          let data: Buffer | undefined;
          const byteBudget = IMPORTED_THUMBNAIL_MAX_BYTES;
          for (const outputEdge of outputEdges) {
            throwIfCancelled();
            for (const quality of qualityLevels) {
              throwIfCancelled();
              const pipeline = sharp(source, {
                failOn: 'error',
                sequentialRead: true,
                limitInputPixels: false,
              })
                .rotate()
                .toColourspace('srgb')
                .resize({
                  width: outputEdge,
                  height: outputEdge,
                  fit: 'inside',
                  withoutEnlargement: true,
                });
              const encoder = hasAlpha ? pipeline.webp({ quality }) : pipeline.jpeg({ quality });
              if (!encoder.toBuffer) throw new Error('Sharp cannot encode an imported thumbnail in memory.');
              data = await encoder.toBuffer().finally(() => encoder.destroy?.());
              throwIfCancelled();
              if (data.length <= byteBudget) break;
            }
            if (data && data.length <= byteBudget) break;
          }
          if (!data || data.length <= 0) throw new Error('Normalized imported thumbnail is empty.');
          if (data.length > byteBudget) {
            throw new Error('Normalized imported thumbnail exceeded the byte budget.');
          }
          const { width: outputWidth = 0, height: outputHeight = 0 } = await sharp(data).metadata();
          throwIfCancelled();
          if (
            !Number.isSafeInteger(outputWidth)
            || !Number.isSafeInteger(outputHeight)
            || outputWidth <= 0
            || outputHeight <= 0
            || outputWidth > IMPORTED_THUMBNAIL_MAX_EDGE
            || outputHeight > IMPORTED_THUMBNAIL_MAX_EDGE
          ) {
            throw new Error('Normalized imported thumbnail exceeded the edge budget.');
          }
          return {
            byteSize: data.length,
            data,
            height: outputHeight,
            mimeType: hasAlpha ? 'image/webp' : 'image/jpeg',
            outputHeight,
            outputWidth,
            relativePath,
            outputPath,
            tempPath,
            width: outputWidth,
          };
        },
      );

      if (output === null) return null;

      throwIfCancelled();
      const space = statfsSync(artifactsDir);
      if (space.bavail * space.bsize < output.byteSize) {
        throw new Error('Insufficient space to normalize the imported thumbnail.');
      }
      temporaryPath = output.tempPath;
      writeFileSync(temporaryPath, output.data, { flag: 'wx', mode: 0o600 });
      renameSync(temporaryPath, output.outputPath);
      finalPath = output.outputPath;
      temporaryPath = undefined;

      const now = new Date().toISOString();
      openLibrary.connection.transaction(() => {
        throwIfCancelled();
        assertCurrentRevision();
        const current = openLibrary.connection
          .prepare(
            `SELECT artifact_id
               FROM revision_artifacts
              WHERE revision_id = ?
                AND kind = ?
                AND status = 'ready'
                AND invalidated_at IS NULL
              LIMIT 1`,
          )
          .get(input.revisionId, artifactKind) as {
            artifact_id: string;
          } | undefined;
        if (!current || current.artifact_id !== legacy.artifact_id) {
          throw new Error('Imported thumbnail became stale before replacement.');
        }
        const invalidated = openLibrary.connection
          .prepare(
            `UPDATE revision_artifacts
                SET invalidated_at = ?
              WHERE artifact_id = ?
                AND revision_id = ?
                AND invalidated_at IS NULL`,
          )
          .run(now, legacy.artifact_id, input.revisionId);
        if (invalidated.changes !== 1) {
          throw new Error('Imported thumbnail became stale before replacement.');
        }
        openLibrary.connection
          .prepare(
            `INSERT INTO revision_artifacts
               (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
                width, height, generator_version, status, generated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ready', ?)`,
          )
          .run(
            newArtifactId,
            input.revisionId,
            artifactKind,
            output.mimeType,
            output.byteSize,
            output.relativePath,
            output.width,
            output.height,
            IMPORTED_THUMBNAIL_GENERATOR,
            now,
          );
      })();
      replacementCommitted = true;

      // The old copy is no longer reachable through the current artifact row.
      // Removal is best-effort: the reconciliation pass can clean an orphan
      // after a process crash between the transaction and this unlink.
      try {
        removePathWithSyncRetry(oldArtifactPath, { retryLimit: 2 });
      } catch (error) {
        this.diagnose('imported-thumbnail.normalize-cleanup', error, {
          assetId: input.assetId,
          revisionId: input.revisionId,
          artifactId: legacy.artifact_id,
        });
      }
      return { artifactId: newArtifactId };
    } catch (error) {
      for (const candidate of [temporaryPath, replacementCommitted ? undefined : finalPath]) {
        if (!candidate) continue;
        try {
          removePathWithSyncRetry(candidate, { retryLimit: 2 });
        } catch (cleanupError) {
          this.diagnose('imported-thumbnail.normalize-cleanup', cleanupError, {
            assetId: input.assetId,
            revisionId: input.revisionId,
            artifactId: newArtifactId,
          });
        }
      }
      this.diagnose('imported-thumbnail.normalize', error, {
        assetId: input.assetId,
        revisionId: input.revisionId,
        artifactId: legacy.artifact_id,
      });
      throw error;
    }
  },

  /**
   * Detect a motion-photo video appended after the JPEG EOI and extract it.
   * Stored as a `video_poster` artifact (kind reused for image revisions,
   * generator `motion-live@1`) and the thumbnail row is tagged with
   * `;motion=live` so catalog summaries and preview resolution advertise LIVE
   * playback without re-reading the source. Any failure degrades to a plain
   * still: thumbnail success never depends on this.
   */
  tryExtractMotionPhotoArtifact(
    this: LibraryServiceHost,
    input: { libraryId: string; assetId: string },
    openLibrary: OpenLibrary,
    assetPath: string,
    revisionId: string,
    thumbnailArtifactId: string,
  ): void {
    try {
      // Bound the full-file read: phone motion photos are a few MB; anything
      // larger is skipped to keep thumbnail generation bounded.
      const sourceStat = statSync(assetPath);
      if (sourceStat.size <= 0 || sourceStat.size > 32 * 1024 * 1024) return;
      const buffer = Buffer.allocUnsafe(sourceStat.size);
      const fd = openSync(assetPath, 'r');
      let offset = 0;
      try {
        while (offset < buffer.length) {
          const read = readSync(fd, buffer, offset, buffer.length - offset, offset);
          if (read <= 0) break;
          offset += read;
        }
      } finally {
        closeSync(fd);
      }
      if (offset !== buffer.length) return;
      const trailer = findMotionPhotoTrailer(buffer);
      if (!trailer) return;
      const video = buffer.subarray(trailer.videoStart, trailer.videoStart + trailer.videoSize);
      const liveArtifactId = randomUUID();
      const artifactsDir = this.artifactsDir(openLibrary);
      mkdirSync(artifactsDir, { recursive: true });
      const liveRelPath = `${liveArtifactId}.mp4`;
      const liveAbsPath = path.join(artifactsDir, liveRelPath);
      try {
        writeFileSync(liveAbsPath, video);
      } catch (writeError) {
        this.diagnose('live-photo.write', writeError, {
          libraryId: input.libraryId,
          assetId: input.assetId,
        });
        return;
      }
      openLibrary.connection
        .prepare(
          `INSERT INTO revision_artifacts
             (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
              width, height, generator_version, status, generated_at)
           VALUES (?, ?, 'video_poster', 'video/mp4', ?, ?, NULL, NULL, ?, 'ready', ?)`,
        )
        .run(
          liveArtifactId,
          revisionId,
          video.length,
          liveRelPath,
          `motion-live@1;brand=${(trailer.brand ?? 'unknown').replace(/[^a-z0-9]/giu, '')}`,
          new Date().toISOString(),
        );
      // Tag the thumbnail so catalog routing and getPreviewArtifact can read
      // the flag without touching the source again.
      openLibrary.connection
        .prepare(
          `UPDATE revision_artifacts
              SET generator_version = generator_version || ';motion=live'
            WHERE artifact_id = ?
              AND generator_version NOT LIKE '%motion=live%'`,
        )
        .run(thumbnailArtifactId);
    } catch (error) {
      this.diagnose('live-photo.detect', error, {
        libraryId: input.libraryId,
        assetId: input.assetId,
      });
    }
  },

  async generateHeifImage(this: LibraryServiceHost, openLibrary: OpenLibrary, assetPath: string,
    revisionId: string, kind: 'thumbnail' | 'viewer_image', signal?: AbortSignal,
  ): Promise<{ artifactId: string }> {
    const viewer = kind === 'viewer_image';
    const artifactId = randomUUID();
    const dir = this.artifactsDir(openLibrary);
    mkdirSync(dir, { recursive: true });
    const file = artifactId + (viewer ? '.png' : '.jpg');
    const output = path.join(dir, file);
    try {
      const result = await this.runFfmpeg(resolveFfmpegPath(), [
        '-nostdin', '-v', 'error', '-protocol_whitelist', 'file,pipe', '-f', 'mov',
        '-i', assetPath, '-frames:v', '1',
        ...(viewer ? ['-c:v', 'png', '-update', '1'] : [
          '-vf', "scale='min(512,iw)':'min(512,ih)':force_original_aspect_ratio=decrease",
          '-c:v', 'mjpeg', '-q:v', '3', '-update', '1',
        ]),
        output,
      ], { signal });
      signal?.throwIfAborted();
      if (result.exitCode !== 0 || !existsSync(output) || !statSync(output).size) {
        throw new Error('HEIF decode failed');
      }
      // libvips can read HEIF headers even when the optional HEVC codec is absent.
      const metadata = viewer ? null : await requireSharp()(assetPath).metadata().catch(() => null);
      const dimensions = metadata?.width && metadata.height
        ? { width: metadata.width, height: metadata.height }
        : viewer ? await readImageDimensions(output) : null;
      signal?.throwIfAborted();
      openLibrary.connection.transaction(() => {
        if (dimensions) this.persistExtractedImageDimensions(openLibrary, revisionId, dimensions);
        openLibrary.connection.prepare(
          `INSERT INTO revision_artifacts
             (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
              width, height, generator_version, status, generated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ready', ?)`,
        ).run(artifactId, revisionId, kind, viewer ? 'image/png' : 'image/jpeg',
          statSync(output).size, file, dimensions?.width ?? null, dimensions?.height ?? null,
          `ffmpeg@${FFMPEG_VERSION};heif-v1`, new Date().toISOString());
      })();
      return { artifactId };
    } catch (error) {
      rmSync(output, { force: true });
      if (!signal?.aborted && this.openById.get(openLibrary.summary.libraryId) === openLibrary) {
        openLibrary.connection.prepare(
          `INSERT INTO revision_artifacts
             (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
              generator_version, status, error_code, generated_at)
           VALUES (?, ?, ?, ?, 0, ?, ?, 'failed', ?, ?)`,
        ).run(artifactId, revisionId, kind, viewer ? 'image/png' : 'image/jpeg', file,
          `ffmpeg@${FFMPEG_VERSION};heif-v1`, 'MEDIA_PROCESSING_FAILED', new Date().toISOString());
      }
      throw error;
    }
  },

  async generateImageThumbnail(this: LibraryServiceHost, 
    input: { libraryId: string; assetId: string },
    openLibrary: OpenLibrary,
    assetPath: string,
    revisionId: string,
    execution: MediaExecutionContext,
  ): Promise<{ artifactId: string }> {
    const artifactId = randomUUID();
    const artifactsDir = this.artifactsDir(openLibrary);
    mkdirSync(artifactsDir, { recursive: true });
    // Serpent-thumb-perf: extension is decided after metadata (jpeg for
    // opaque images, webp only when alpha must be preserved).
    let artifactRelPath = `${artifactId}.webp`;
    let artifactAbsPath = path.join(artifactsDir, artifactRelPath);
    let imageProcessed = false;

    try {
      const headerSize = execution.sourceWidth != null
        && execution.sourceHeight != null
        && execution.sourceWidth > 0
        && execution.sourceHeight > 0
        ? {
            width: execution.sourceWidth,
            height: execution.sourceHeight,
          }
        : await readImageDimensions(assetPath);
      if (headerSize) {
        this.persistExtractedImageDimensions(openLibrary, revisionId, headerSize);
      }
      const { inputWidth, inputHeight, gifMetadata } = await runSharpDecoder(
        execution.signal,
        execution.lane,
        async () => {
          const s = this.options.sharpFn ?? requireSharp();
          // Serpent-thumb-perf: random access enables libvips shrink-on-load
          // for JPEG (a 2400px photo decodes at half/quarter scale before the
          // 512px resize instead of full resolution). GIF keeps sequential
          // reads for animation safety; failOn stays 'none' for truncation
          // tolerance.
          const probe = s(assetPath, {
            failOn: 'none',
            sequentialRead: false,
            limitInputPixels: false,
          });
          const metadata = await probe.metadata();
          const pages = metadata.pages ?? 1;
          const isGif =
            metadata.format === 'gif' || assetPath.toLowerCase().endsWith('.gif');
          const isAnimatedGif = isGif && pages > 1;

          let page = 0;
          if (isAnimatedGif) {
            const scored: Array<{ page: number; score: number }> = [];
            for (const candidate of sampleGifPageIndices(pages)) {
              if (execution.signal?.aborted) {
                throw new DOMException('Media job cancelled during GIF page probe.', 'AbortError');
              }
              try {
                const samplePipeline = s(assetPath, {
                  page: candidate,
                  limitInputPixels: false,
                })
                  .rotate()
                  .toColourspace('srgb')
                  .resize({
                    width: GIF_THUMBNAIL_PROBE_SIZE,
                    height: GIF_THUMBNAIL_PROBE_SIZE,
                    fit: 'inside',
                    withoutEnlargement: true,
                    // Keep the probe bounded to a small frame; the final card
                    // still preserves the existing thumbnail sampling policy.
                  });
                const rawFn = samplePipeline.raw;
                if (!rawFn) {
                  break;
                }
                const rawPipeline = rawFn.call(samplePipeline);
                const toBufferFn = rawPipeline.toBuffer;
                if (!toBufferFn) {
                  break;
                }
                const sample = await toBufferFn.call(rawPipeline, {
                  resolveWithObject: true,
                });
                const score = scoreRawRgbFrame(sample.data, sample.info.channels);
                scored.push({ page: candidate, score });
                // Serpent-azf6: a recognizable frame ends the probe early —
                // bright meme GIFs usually need 1-3 decodes instead of the
                // full sample spread; dark GIFs fall through to the cap.
                if (score >= GIF_GOOD_PAGE_SCORE_THRESHOLD) break;
              } catch (error) {
                this.diagnose('thumbnail.gif-page-probe', error, {
                  assetPath,
                  page: candidate,
                });
              }
            }
            if (scored.length > 0) {
              page = pickBestGifPage(scored, pages);
            }
          }

          const pipeline = isAnimatedGif
            ? s(assetPath, {
                page,
                failOn: 'none',
                sequentialRead: true,
                limitInputPixels: false,
              })
            : s(assetPath, {
                failOn: 'none',
                sequentialRead: false,
                limitInputPixels: false,
              });
          const finalMeta = isAnimatedGif ? await pipeline.metadata() : metadata;
          const swapsDimensions = finalMeta.orientation !== undefined
            && finalMeta.orientation >= 5
            && finalMeta.orientation <= 8;
          const inputWidth = swapsDimensions ? (finalMeta.height ?? 0) : (finalMeta.width ?? 0);
          const inputHeight = swapsDimensions ? (finalMeta.width ?? 0) : (finalMeta.height ?? 0);

          const hasAlpha =
            (finalMeta as { hasAlpha?: boolean }).hasAlpha === true ||
            (finalMeta as { channels?: number }).channels === 4;
          // Serpent-thumb-perf: opaque images encode as JPEG (libjpeg-turbo is
          // several times faster than WebP and the card is a 512px preview);
          // alpha-bearing images keep WebP so transparency survives.
          artifactRelPath = hasAlpha ? `${artifactId}.webp` : `${artifactId}.jpg`;
          artifactAbsPath = path.join(artifactsDir, artifactRelPath);
          const targetDimensions = computeThumbnailDimensions(inputWidth, inputHeight);
          const sized = pipeline
            .rotate()
            .toColourspace('srgb')
            .resize({
              width: targetDimensions?.width ?? THUMBNAIL_TARGET_LONG_EDGE_PX,
              height: targetDimensions?.height ?? THUMBNAIL_TARGET_LONG_EDGE_PX,
              fit: 'inside',
              withoutEnlargement: true,
              // Standard cards stay bounded to 512px; tall/wide strips keep
              // at least a 256px short edge up to a 2048px long-edge cap.
            });
          try {
            if (hasAlpha) {
              await sized.webp({ quality: 80 }).toFile(artifactAbsPath);
            } else {
              await sized.jpeg({ quality: 72 }).toFile(artifactAbsPath);
            }
          } finally {
            // Windows cannot rm/rename the library while libvips still holds
            // the source or artifact. Destroying here is required: files:0
            // only skips the cache, it does not close the current pipeline.
            sized.destroy?.();
            pipeline.destroy?.();
            probe.destroy?.();
          }
          if (execution.signal?.aborted) {
            throw new DOMException('Media job cancelled after image decoding.', 'AbortError');
          }

          const gifMeta: GifExtractedMetadata | null = isGif
            ? buildGifExtractedMetadata({
                width: inputWidth,
                height: inputHeight,
                pages,
                delay: metadata.delay,
              })
            : null;
          return { inputWidth, inputHeight, gifMetadata: gifMeta };
        },
        {
          sourceByteSize: execution.sourceByteSize,
          width: headerSize?.width ?? execution.sourceWidth,
          height: headerSize?.height ?? execution.sourceHeight,
        },
      );

      const outputStat = statSync(artifactAbsPath);
      imageProcessed = true;

      // AssetSummary.width/height describe the source image, not the bounded
      // WebP card artifact. Keeping the source dimensions here is important
      // when a plugin replaces a large image: both the old and new card
      // thumbnails may be capped at 512px, while the actual resolution has
      // changed substantially.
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
          // Serpent-thumb-perf: jpeg for opaque sources, webp for alpha.
          artifactRelPath.endsWith('.jpg') ? 'image/jpeg' : 'image/webp',
          outputStat.size,
          artifactRelPath,
          inputWidth || null,
          inputHeight || null,
          SHARP_THUMBNAIL_GENERATOR,
          new Date().toISOString(),
        );

      // Motion photos (Honor / Xiaomi / Samsung / etc.): an ISO-BMFF video
      // appended after the JPEG EOI. Phone captures keep the JPEG extension,
      // so probe only JPEG-family stills and never let extraction break the
      // thumbnail job.
      if (JPEG_IMAGE_EXTENSIONS.includes(path.extname(assetPath).toLowerCase() as (typeof JPEG_IMAGE_EXTENSIONS)[number])) {
        this.tryExtractMotionPhotoArtifact(
          input,
          openLibrary,
          assetPath,
          revisionId,
          artifactId,
        );
      }

      if (gifMetadata) {
        this.persistGifExtractedMetadata(
          openLibrary,
          revisionId,
          gifMetadata,
        );
      }

      // This runs inside the thumbnail job while that job is still marked
      // `running`; checking for any running thumbnail here would therefore
      // suppress EXIF author backfill for every queued thumbnail.
      await this.backfillAuthorFromExif(openLibrary, input.assetId, assetPath);

      return { artifactId };
    } catch (error) {
      const extension = path.extname(assetPath).toLowerCase();
      // A visible-window preemption or queue cancellation is not a decode
      // failure. Do not create a failed artifact, run a second header probe,
      // or misreport an AbortError as LIBRARY_NOT_WRITABLE; the queue will
      // leave the durable job queued for the newest viewport.
      if (execution.signal?.aborted || (error instanceof Error && error.name === 'AbortError')) {
        try {
          rmSync(artifactAbsPath, { force: true });
        } catch (cleanupError) {
          this.diagnose('thumbnail.abort-cleanup', cleanupError, {
            libraryId: input.libraryId,
            assetId: input.assetId,
          });
        }
        throw error;
      }
      if (
        !imageProcessed &&
        JPEG_IMAGE_EXTENSIONS.includes(extension as (typeof JPEG_IMAGE_EXTENSIONS)[number]) &&
        !execution.signal?.aborted
      ) {
        // Sharp correctly rejects severe JPEG truncation, while FFmpeg can
        // often still recover the decoded rows that precede the missing tail.
        // Keep this narrowly scoped to JPEGs and only enter it after the
        // normal Sharp path failed, so healthy images retain the faster
        // in-process decoder.
        const recovered = await this.tryGenerateTruncatedJpegThumbnail({
          openLibrary,
          assetPath,
          revisionId,
          artifactId,
          artifactRelPath,
          artifactAbsPath,
          execution,
          input,
        });
        if (recovered) return { artifactId };
      }
      if (!imageProcessed && (extension === '.tif' || extension === '.tiff')) {
        // libvips handles ordinary TIFFs efficiently. Complex/multi-part TIFFs
        // that it cannot decode fall back to the same OIIO + OCIO path as EXR
        // and TGA, without leaving a terminal sharp failure that would conflict
        // with the replacement thumbnail artifact.
        try {
          rmSync(artifactAbsPath, { force: true });
        } catch (cleanupError) {
          this.diagnose('thumbnail.tiff-sharp-cleanup', cleanupError, {
            libraryId: input.libraryId,
            assetId: input.assetId,
          });
        }
        this.diagnose('thumbnail.tiff-sharp-fallback', error, {
          libraryId: input.libraryId,
          assetId: input.assetId,
          extension,
        });
        return this.generateOiiOThumbnail(input, openLibrary, assetPath, revisionId, {}, execution);
      }

      // Write failed status
      const missingInput = isMissingPathError(error) || isDecoderMissingInputError(error);
      openLibrary.connection
        .prepare(
          `INSERT INTO revision_artifacts
             (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
              generator_version, status, error_code, generated_at)
           VALUES (?, ?, 'thumbnail', 'image/webp', 0, ?, ?, 'failed', ?, ?)`,
        )
        .run(
          artifactId,
          revisionId,
          artifactRelPath,
          `sharp@${SHARP_VERSION}`,
          missingInput
            ? 'SOURCE_NOT_FOUND'
            : typeof error === 'object' && error !== null && 'code' in error
              ? String(error.code)
              : 'THUMBNAIL_GENERATION_FAILED',
          new Date().toISOString(),
        );
      // GitHub #45: a second header open on a sync-volume placeholder can
      // block the Worker for minutes after Sharp already reported the file
      // missing. Dimensions come back when the source is readable again.
      if (!missingInput) {
        const headerSize = await readImageDimensions(assetPath);
        if (headerSize) {
          this.persistExtractedImageDimensions(openLibrary, revisionId, headerSize);
        }
      }

      throw serviceError(error, missingInput ? 'ASSET_NOT_FOUND' : 'LIBRARY_NOT_WRITABLE');
    }
  },

  async tryGenerateTruncatedJpegThumbnail(this: LibraryServiceHost, input: {
    openLibrary: OpenLibrary;
    assetPath: string;
    revisionId: string;
    artifactId: string;
    artifactRelPath: string;
    artifactAbsPath: string;
    execution: MediaExecutionContext;
    input: { libraryId: string; assetId: string };
  }): Promise<boolean> {
    const {
      openLibrary,
      assetPath,
      revisionId,
      artifactId,
      artifactRelPath,
      artifactAbsPath,
      execution,
    } = input;
    try {
      const result = await this.runFfmpeg(
        resolveFfmpegPath(),
        [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-err_detect',
          'ignore_err',
          '-i',
          assetPath,
          '-frames:v',
          '1',
          '-vf',
          'scale=512:512:force_original_aspect_ratio=decrease',
          '-c:v',
          'libwebp',
          '-q:v',
          '80',
          artifactAbsPath,
        ],
        { signal: execution.signal },
      );
      const outputStat = existsSync(artifactAbsPath)
        ? statSync(artifactAbsPath)
        : null;
      if (!outputStat || outputStat.size === 0) {
        rmSync(artifactAbsPath, { force: true });
        return false;
      }
      if (result.exitCode !== 0) {
        this.diagnose('thumbnail.jpeg-truncated-recovery-warning', new Error(
          `FFmpeg returned ${result.exitCode} after producing a thumbnail.`,
        ), {
          libraryId: input.input.libraryId,
          assetId: input.input.assetId,
          stderr: result.stderr.slice(-400),
        });
      }
      const headerSize = await readImageDimensions(assetPath);
      openLibrary.connection
        .prepare(
          `INSERT INTO revision_artifacts
             (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
              width, height, generator_version, status, generated_at)
           VALUES (?, ?, 'thumbnail', 'image/webp', ?, ?, ?, ?, ?, 'ready', ?)`,
        )
        .run(
          artifactId,
          revisionId,
          outputStat.size,
          artifactRelPath,
          headerSize?.width ?? null,
          headerSize?.height ?? null,
          `ffmpeg@${FFMPEG_VERSION};truncated-jpeg-recovery`,
          new Date().toISOString(),
        );
      if (headerSize) {
        this.persistExtractedImageDimensions(openLibrary, revisionId, headerSize);
      }
      return true;
    } catch (recoveryError) {
      rmSync(artifactAbsPath, { force: true });
      this.diagnose('thumbnail.jpeg-truncated-recovery', recoveryError, {
        libraryId: input.input.libraryId,
        assetId: input.input.assetId,
      });
      return false;
    }
  },

  backfillMissingImageDimensions(this: LibraryServiceHost, 
    libraryId: string,
    limit = 32,
  ): Array<{
    assetId: string;
    width: number;
    height: number;
    revisionId: string;
    previewKind: 'source' | null;
    previewRevisionId: string | null;
  }> {
    const openLibrary = this.requireOpenLibrary(libraryId);
    if (this.mediaQueueControl(openLibrary).isPaused()) return [];
    const imageSql = IMAGE_EXTENSIONS
      .map(() => 'LOWER(a.relative_file_path) LIKE ?')
      .join(' OR ');
    const rows = openLibrary.connection
      .prepare(
        `SELECT a.asset_id, a.relative_file_path, a.location_kind, a.linked_folder_id,
                a.current_revision_id, source_revision.byte_size AS source_byte_size
           FROM assets a
           JOIN revisions source_revision
             ON source_revision.revision_id = a.current_revision_id
          WHERE a.deleted_at IS NULL
            AND a.availability = 'available'
            AND a.current_revision_id IS NOT NULL
            AND (${imageSql})
            AND NOT EXISTS (
              SELECT 1 FROM revision_artifacts ra
               WHERE ra.revision_id = a.current_revision_id
                 AND ra.kind = 'extracted_metadata'
                 AND ra.invalidated_at IS NULL
                 AND ra.width IS NOT NULL
            )
          ORDER BY a.relative_file_path
          LIMIT ?`,
      )
      .all(
        ...IMAGE_EXTENSIONS.map((extension) => `%${extension}`),
        Math.max(1, Math.min(64, Math.trunc(limit))),
      ) as Array<{
        asset_id: string;
        relative_file_path: string;
        location_kind: 'managed' | 'linked';
        linked_folder_id: string | null;
        current_revision_id: string | null;
      source_byte_size: number;
      }>;
    const out: Array<{
      assetId: string;
      width: number;
      height: number;
      revisionId: string;
      previewKind: 'source' | null;
      previewRevisionId: string | null;
    }> = [];
    for (const row of rows) {
      if (!row.current_revision_id) continue;
      const size = this.persistSourceImageDimensions(
        openLibrary,
        row.current_revision_id,
        row,
      );
      if (size) {
        const sourceDirectRoute = resolveSourceDirectRoute({
          fileName: row.relative_file_path,
          mediaType: 'image',
          byteSize: row.source_byte_size,
          width: size.width,
          height: size.height,
          revisionId: row.current_revision_id,
        });
        out.push({
          assetId: row.asset_id,
          width: size.width,
          height: size.height,
          revisionId: row.current_revision_id,
          previewKind: sourceDirectRoute?.previewKind ?? null,
          previewRevisionId: sourceDirectRoute?.previewRevisionId ?? null,
        });
      }
    }
    return out;
  },

  /**
   * Serpent-visible-window: header-probe dimensions for the assets the user
   * is currently looking at, so masonry placeholders get correct sizes before
   * their thumbnails finish (no layout reflow glitch), and returns them for
   * asset.dimensions.ready events.
   */
    persistVisibleWindowImageDimensions(this: LibraryServiceHost, 
    libraryId: string,
    assetIds: string[],
  ): Array<{
    assetId: string;
    width: number;
    height: number;
    revisionId: string;
    previewKind: 'source' | null;
    previewRevisionId: string | null;
  }> {
    const openLibrary = this.requireOpenLibrary(libraryId);
    if (assetIds.length === 0) return [];
    const capped = assetIds.slice(0, 64);
    const placeholders = capped.map(() => '?').join(',');
    const rows = openLibrary.connection
      .prepare(
        `SELECT assets.asset_id, assets.relative_file_path, assets.location_kind,
                assets.linked_folder_id, assets.current_revision_id,
                source_revision.byte_size AS source_byte_size
           FROM assets
           JOIN revisions source_revision
             ON source_revision.revision_id = assets.current_revision_id
          WHERE assets.asset_id IN (${placeholders})
            AND NOT EXISTS (
              SELECT 1 FROM revision_artifacts ra
               WHERE ra.revision_id = assets.current_revision_id
                 AND ra.kind = 'extracted_metadata'
                 AND ra.invalidated_at IS NULL
                 AND ra.width IS NOT NULL
            )`,
      )
      .all(...capped) as Array<{
        asset_id: string;
        relative_file_path: string;
        location_kind: 'managed' | 'linked';
        linked_folder_id: string | null;
        current_revision_id: string | null;
        source_byte_size: number;
      }>;
    const out: Array<{
      assetId: string;
      width: number;
      height: number;
      revisionId: string;
      previewKind: 'source' | null;
      previewRevisionId: string | null;
    }> = [];
    for (const row of rows) {
      if (!row.current_revision_id) continue;
      const size = this.persistSourceImageDimensions(
        openLibrary,
        row.current_revision_id,
        row,
      );
      if (size) {
        const sourceDirectRoute = resolveSourceDirectRoute({
          fileName: row.relative_file_path,
          mediaType: 'image',
          byteSize: row.source_byte_size,
          width: size.width,
          height: size.height,
          revisionId: row.current_revision_id,
        });
        out.push({
          assetId: row.asset_id,
          width: size.width,
          height: size.height,
          revisionId: row.current_revision_id,
          previewKind: sourceDirectRoute?.previewKind ?? null,
          previewRevisionId: sourceDirectRoute?.previewRevisionId ?? null,
        });
      }
    }
    return out;
  },

  /**
   * Async counterpart for the renderer's visible-window hint. The synchronous
   * method above remains available to bounded worker/import code and tests,
   * but a scroll report must not hold the single Worker event loop while it
   * opens source files on a cold disk or a network-backed linked folder.
   *
   * Only source header I/O is concurrent; SQLite and artifact publication stay
   * owned by this service. Two consumers bound queued work after cancellation,
   * and onReady lets fast images publish without waiting for the slowest one.
   * Relevance is checked around each claimed read, without cancelling another
   * consumer's shared I/O when this viewport moves away.
   */
    async persistVisibleWindowImageDimensionsAsync(this: LibraryServiceHost, 
    libraryId: string,
    assetIds: string[],
    signal?: AbortSignal,
    onReady?: (item: VisibleImageDimensions) => void,
    isWanted?: (assetId: string) => boolean,
  ): Promise<VisibleImageDimensions[]> {
    const openLibrary = this.requireOpenLibrary(libraryId);
    if (assetIds.length === 0) return [];
    const capped = assetIds.slice(0, 64);
    const placeholders = capped.map(() => '?').join(',');
    const rows = openLibrary.connection
      .prepare(
        `SELECT assets.asset_id, assets.relative_file_path, assets.location_kind,
                assets.linked_folder_id, assets.current_revision_id,
                source_revision.byte_size AS source_byte_size
           FROM assets
           JOIN revisions source_revision
             ON source_revision.revision_id = assets.current_revision_id
          WHERE assets.asset_id IN (${placeholders})
            AND assets.deleted_at IS NULL
            AND assets.availability = 'available'
            AND (assets.location_kind != 'linked' OR EXISTS (
              SELECT 1 FROM linked_folders root
               WHERE root.folder_id = assets.linked_folder_id AND root.status = 'available'
            ))
            AND NOT EXISTS (
              SELECT 1 FROM revision_artifacts ra
               WHERE ra.revision_id = assets.current_revision_id
                 AND ra.kind = 'extracted_metadata'
                 AND ra.invalidated_at IS NULL
                 AND ra.width IS NOT NULL
            )`,
      )
      .all(...capped) as Array<{
        asset_id: string;
        relative_file_path: string;
        location_kind: 'managed' | 'linked';
        linked_folder_id: string | null;
        current_revision_id: string | null;
        source_byte_size: number;
      }>;
    const order = new Map(capped.map((assetId, index) => [assetId, index]));
    const candidates = rows.filter(row =>
      row.current_revision_id !== null && LibraryServiceState.detectMediaType(row.relative_file_path) === 'image')
      .sort((left, right) => order.get(left.asset_id)! - order.get(right.asset_id)!);
    const out: Array<VisibleImageDimensions | null> = new Array(candidates.length).fill(null);
    let nextIndex = 0;
    const run = async () => {
      while (nextIndex < candidates.length) {
        if (signal?.aborted) throw new DOMException('Visible-window probe aborted.', 'AbortError');
        const index = nextIndex++;
        const row = candidates[index]!;
        if (isWanted?.(row.asset_id) === false) continue;
        const revisionId = row.current_revision_id!;
        const size = await this.imageDimensionsForRevisionAsync(openLibrary, revisionId, row);
        if (signal?.aborted) throw new DOMException('Visible-window probe aborted.', 'AbortError');
        if (!size || this.openById.get(libraryId) !== openLibrary
          || isWanted?.(row.asset_id) === false) continue;
        const current = openLibrary.connection.prepare(
          `SELECT current_revision_id FROM assets
            WHERE asset_id = ? AND deleted_at IS NULL AND availability = 'available'
              AND (location_kind != 'linked' OR EXISTS (
                SELECT 1 FROM linked_folders root
                 WHERE root.folder_id = assets.linked_folder_id AND root.status = 'available'
              ))`,
        ).get(row.asset_id) as { current_revision_id: string | null } | undefined;
        if (current?.current_revision_id !== revisionId) continue;
        if (this.filterIgnoredAssetIds(libraryId, [row.asset_id]).length === 0) continue;
        if (!this.persistExtractedImageDimensions(openLibrary, revisionId, size)) continue;
        const sourceDirectRoute = resolveSourceDirectRoute({
          fileName: row.relative_file_path,
          mediaType: 'image',
          byteSize: row.source_byte_size,
          width: size.width,
          height: size.height,
          revisionId,
        });
        const item: VisibleImageDimensions = {
          assetId: row.asset_id, ...size, revisionId,
          previewKind: sourceDirectRoute?.previewKind ?? null,
          previewRevisionId: sourceDirectRoute?.previewRevisionId ?? null,
        };
        out[index] = item;
        onReady?.(item);
      }
    };
    const completed = await Promise.allSettled(Array.from(
      { length: Math.min(IMAGE_HEADER_PROBE_CONCURRENCY, candidates.length) }, run,
    ));
    // Join both consumers before propagating failure; no callbacks remain
    // detached after the caller observes cancellation or an error.
    for (const result of completed) {
      if (result.status === 'rejected') throw result.reason;
    }
    return out.filter((item): item is VisibleImageDimensions => item !== null);
  },

  persistSourceImageDimensionsForAssets(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    assetIds: string[],
  ): void {
    if (assetIds.length === 0) return;
    assetIds = assetIds.slice(0, 64);
    const placeholders = assetIds.map(() => '?').join(',');
    const rows = openLibrary.connection
      .prepare(
        `SELECT relative_file_path, location_kind, linked_folder_id, current_revision_id
           FROM assets
          WHERE asset_id IN (${placeholders})`,
      )
      .all(...assetIds) as Array<{
        relative_file_path: string;
        location_kind: 'managed' | 'linked';
        linked_folder_id: string | null;
        current_revision_id: string | null;
      }>;
    for (const row of rows) {
      if (!row.current_revision_id) continue;
      this.persistSourceImageDimensions(openLibrary, row.current_revision_id, row);
    }
  },
};
