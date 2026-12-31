import { isMissingPathError, runSharpDecoder } from '../infra/process-and-fs-runtime';
import { columnsFor, hasTable, selectColumns } from '../../lenient-columns';
import { sqliteInPlaceholders, withSqliteInPredicate } from '../../sqlite-in';
import { DISPLAY_PREVIEW_KIND_SQL, inspectMediaNativeInput, NORMALIZATION_TEMP_NAME, OIIO_VERSION, ORPHAN_ARTIFACT_GRACE_MS, parseExrPlaneDescriptors, rawViewerGeneratorPrefix, requireSharp } from '../infra/media-and-url-utils';
import path from 'node:path';
import { LibraryServiceState } from '../service-core';
import { type ArtifactDescriptor, type DatabaseConnection, type ExrPlaneDescriptor, LibraryServiceError, type OpenLibrary } from '../infra/domain-models-and-errors';
import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { ArtifactDescriptorCache, type ArtifactDescriptorCacheMetrics } from '../../artifact-descriptor-cache';
import { readCatalogArtifactDescriptor } from '../../catalog-read';
import { colorSpaceInfoFromName, COMMON_IMAGE_COLOR_SPACE_OPTIONS, defaultImageColorSpace, type ImageColorSpaceInfo, type ImageColorSpaceOption, parseIccProfileDescription, parseOiioColorSpaceInfo } from '../../image-color-space';
import { resolveOiiotoolPath } from '../../binary-resolver';
import { directImageMimeForExtension, DOCUMENT_EXTENSIONS, fontMimeForExtension, IMAGE_EXTENSIONS, imageDecoderForExtension, imageViewerDecoderForExtension, isChromiumDirectPlayVideoExtension, isOnlineAssetExtension, isRawImageExtension, isSupportedModelExtension, MODEL_EXTENSIONS, modelMimeForExtension, VIDEO_EXTENSIONS, videoMimeForExtension } from '../../../shared/media-formats';
import { canOverrideImageColorSpace } from '../../../shared/image-color-space';
import { hasPdfCompatibleIllustratorHeader } from '../../illustrator-ai-format';
import { textMimeForExtension } from '../../../shared/text-media';
import { queryModelCompanionAssets, resolveModelPreviewResolution } from '../../model-resolution';
import { EXPLICIT_PROXY_FALLBACK_MARKER } from '../../artifact-policy';
import { lstat as lstatAsync, opendir as opendirAsync, realpath as realpathAsync, rm as rmAsync } from 'node:fs/promises';
import { audioMimeForExtension } from '../../../shared/audio-media';
import { isSourceDirectPreview, SOURCE_DIRECT_MAX_BYTES, SOURCE_DIRECT_MAX_LONG_EDGE_PX, SOURCE_DIRECT_MAX_PIXELS } from '../../../shared/preview-policy';
import { thumbnailNeedsRegenerationForDimensions } from '../../../shared/thumbnail-sizing';
import { CUSTOM_ASSET_COVER_GENERATOR_VERSION } from '../../imported-thumbnail-policy';
import { readImageDimensionsSync } from '../../image-dimensions';
import type { AssetSummary } from '../../../shared/asset-types';
import type { LibraryServiceHost } from '../service-host';
import type { ModelCompanionAsset } from '../../../shared/model-companions';

export interface ViewerArtifactCachePublic {
  getThumbnailArtifact(libraryId: string, assetId: string): {
    artifactId: string;
    filePath: string;
    width: number | null;
    height: number | null;
  } | null;
  getSemanticAssetSources(libraryId: string, assetIds: readonly string[]): Array<{
    assetId: string;
    currentRevisionId: string;
    relativeFilePath: string;
    displayName: string;
    mediaType: AssetSummary['mediaType'];
    availability: AssetSummary['availability'];
    deletedAt: string | null;
    thumbnailStatus: 'ready' | null;
    thumbnailArtifactId: string | null;
    sequence: boolean;
  }>;
  writePluginMediaArtifact(input: {
    libraryId: string;
    assetId: string;
    mimeType: string;
    bytesBase64: string;
    providerId?: string;
  }): Promise<{ artifactId: string }>;
  writeDerivedArtifact(input: {
    libraryId: string;
    assetId: string;
    kind: string;
    mimeType: string;
    bytes: Uint8Array;
    generatorVersion: string;
  }): { artifactId: string; filePath: string };
  getCurrentArtifact(libraryId: string, assetId: string, kind: string, options?: { expectedGeneratorVersion?: string }): ArtifactDescriptor | null;
  getArtifactDescriptorCacheMetrics(): ArtifactDescriptorCacheMetrics;
  resetArtifactDescriptorCacheMetrics(): void;
  resolvePreviewArtifact(libraryId: string, assetId: string, requestedExrPlane?: number, requestedColorSpace?: string, intent?: 'viewer' | 'hover' | 'proxy-fallback'): Promise<ReturnType<LibraryServiceHost['getPreviewArtifact']> & {
    exrPlanes?: ExrPlaneDescriptor[];
    selectedExrPlane?: number;
    colorSpace?: ImageColorSpaceInfo & { options: ImageColorSpaceOption[] };
    colorSpacePending?: boolean;
  }>;
  getPreviewArtifact(libraryId: string, assetId: string, intent?: 'viewer' | 'hover' | 'proxy-fallback'): {
    mediaType: 'image' | 'video' | 'audio' | 'text' | 'model' | 'document' | 'font' | 'webpage' | 'other';
    status: 'ready' | 'pending' | 'failed' | 'missing';
    kind: 'thumbnail' | 'webm_proxy' | 'audio_proxy';
    artifactId?: string;
    mimeType: string;
    errorCode?: string;
    posterArtifactId?: string;
    /** Ready extracted video of a motion photo (kind borrows video_poster). */
    liveArtifactId?: string;
    playbackMode?: 'source' | 'proxy';
    sourceRevisionId?: string;
    sourceMimeType?: string;
    sourceContainer?: 'mp4' | 'mov' | 'webm';
    sourceCodecs?: string[];
  };
  resolveModelCompanions(input: {
    libraryId: string;
    assetId: string;
  }): ModelCompanionAsset[];
  enqueueArtifactRetry(input: {
    libraryId: string;
    assetId: string;
    kind: 'thumbnail' | 'webm_proxy' | 'audio_proxy';
  }): string;
  regenerateThumbnails(input: {
    libraryId: string;
    mode: 'needed' | 'all';
  }): {
    mode: 'needed' | 'all';
    scanned: number;
    queued: number;
    skipped: number;
    queuedAssetIds: string[];
  };
  getArtifactAbsolutePath(libraryId: string, artifactId: string, usage?: 'preview' | 'proxy'): string;
  getArtifactAbsolutePaths(libraryId: string, artifactIds: readonly string[], usage: 'preview' | 'proxy'): Array<{ artifactId: string; absolutePath: string }>;
  resolveAssetDragInfos(libraryId: string, assetIds: readonly string[]): Promise<Array<{
    assetId: string;
    absolutePath: string;
    thumbnailAbsolutePath?: string;
  }>>;
  getCurrentMediaSource(libraryId: string, assetId: string, revisionId: string): { absolutePath: string; mimeType: string };
  getCurrentVideoSource(libraryId: string, assetId: string, revisionId: string): { absolutePath: string; mimeType: string };
}

export interface ViewerArtifactCacheInternal {
  writeFailedArtifact(openLibrary: OpenLibrary, artifactId: string, revisionId: string, kind: string, mimeType: string, filePath: string, generatorVersion: string, error: unknown): void;
  ensureOiiOViewerImage(input: { libraryId: string; assetId: string }, openLibrary: OpenLibrary, assetPath: string, revisionId: string, options?: { inputColorSpace?: string; subimage?: number }): Promise<void>;
  ensureRawViewerImage(input: { libraryId: string; assetId: string }, openLibrary: OpenLibrary, assetPath: string, revisionId: string): Promise<void>;
  generateIcoViewerImage(input: { libraryId: string; assetId: string }, openLibrary: OpenLibrary, assetPath: string, revisionId: string): Promise<{ artifactId: string }>;
  ensureIcoViewerImage(input: { libraryId: string; assetId: string }, openLibrary: OpenLibrary, assetPath: string, revisionId: string): Promise<void>;
  getImageColorSpace(revisionId: string, assetPath: string, decoder: 'sharp' | 'oiio'): Promise<ImageColorSpaceInfo>;
  getColorSpaceOverride(connection: DatabaseConnection, assetId: string): string | null;
  getExrPlanes(revisionId: string, assetPath: string): Promise<ExrPlaneDescriptor[]>;
  assertArtifactUsage(kind: string, usage?: 'preview' | 'proxy'): void;
  validateCachedArtifactPath(openLibrary: OpenLibrary, absolutePath: string): void;
  artifactFilePathFromRow(openLibrary: OpenLibrary, relativeFilePath: string): string;
  artifactRootPath(openLibrary: OpenLibrary): string;
  artifactRootPathAsync(openLibrary: OpenLibrary): Promise<string>;
  artifactFilePathFromRoot(artifactsRoot: string, relativeFilePath: string): string;
  artifactFilePathFromRootAsync(artifactsRoot: string, relativeFilePath: string): Promise<string>;
  enqueueReadyPaletteJobs(openLibrary: OpenLibrary, options: { assetIds?: string[]; limit?: number; priority?: number }): number;
  reconcileMissingArtifactFiles(openLibrary: OpenLibrary, yieldTurn?: () => Promise<void>, onMissingPrimaryArtifacts?: (assetIds: string[]) => void): Promise<number>;
  reconcileOrphanArtifactFiles(openLibrary: OpenLibrary, yieldTurn?: () => Promise<void>): Promise<number>;
}

export const viewerArtifactCacheDomain: ViewerArtifactCachePublic & ViewerArtifactCacheInternal & ThisType<LibraryServiceHost> = {
  /** Write a failed revision_artifact row. Used across video and OIIO paths. */
    writeFailedArtifact(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    artifactId: string,
    revisionId: string,
    kind: string,
    mimeType: string,
    filePath: string,
    generatorVersion: string,
    error: unknown,
  ): void {
    let errorCode: string;
    if (isMissingPathError(error) || (typeof error === 'object' && error !== null && 'code' in error && (error as Record<string, unknown>).code === 'ENOENT')) {
      errorCode = kind === 'extracted_metadata' || kind === 'video_poster' || kind === 'contact_sheet' || kind === 'webm_proxy' || kind === 'audio_proxy'
        ? 'FFMPEG_REQUIRED' : 'OIIO_REQUIRED';
    } else if (typeof error === 'object' && error !== null && 'code' in error) {
      errorCode = String((error as Record<string, unknown>).code);
    } else {
      errorCode = `${kind.toUpperCase()}_GENERATION_FAILED`;
    }
    openLibrary.connection
      .prepare(
        `INSERT INTO revision_artifacts
           (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
            generator_version, status, error_code, generated_at)
         VALUES (?, ?, ?, ?, 0, ?, ?, 'failed', ?, ?)`,
      )
      .run(artifactId, revisionId, kind, mimeType, filePath, generatorVersion, errorCode, new Date().toISOString());
  },

  /**
   * Return the current card image artifact for an asset's current revision.
   * Videos use `video_poster`; other card media uses `thumbnail`.
   */
    getThumbnailArtifact(this: LibraryServiceHost, 
    libraryId: string,
    assetId: string,
  ): {
    artifactId: string;
    filePath: string;
    width: number | null;
    height: number | null;
  } | null {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const assetRow = openLibrary.connection
      .prepare('SELECT current_revision_id, relative_file_path FROM assets WHERE asset_id = ?')
      .get(assetId) as { current_revision_id: string | null; relative_file_path: string } | undefined;
    if (!assetRow?.current_revision_id) return null;

    const row = openLibrary.connection
      .prepare(
        `SELECT artifact_id, file_path, width, height
           FROM revision_artifacts
          WHERE revision_id = ?
            AND kind = CASE
              WHEN LOWER(?) LIKE '%.mp4' OR LOWER(?) LIKE '%.webm' OR LOWER(?) LIKE '%.mov'
                OR LOWER(?) LIKE '%.avi' OR LOWER(?) LIKE '%.wmv' OR LOWER(?) LIKE '%.mkv'
                OR LOWER(?) LIKE '%.m4v' OR LOWER(?) LIKE '%.flv' OR LOWER(?) LIKE '%.serpentvideo'
              THEN 'video_poster' ELSE 'thumbnail' END
            AND status = 'ready'
            AND invalidated_at IS NULL
          ORDER BY CASE mime_type WHEN 'image/jpeg' THEN 0 WHEN 'image/webp' THEN 1
            WHEN 'image/png' THEN 2 ELSE 3 END, rowid DESC
          LIMIT 1`,
      )
      .get(assetRow.current_revision_id, ...Array(9).fill(assetRow.relative_file_path)) as {
        artifact_id: string;
        file_path: string;
        width: number | null;
        height: number | null;
      } | undefined;

    return row
      ? {
          artifactId: row.artifact_id,
          filePath: row.file_path,
          width: row.width,
          height: row.height,
        }
      : null;
  },

  /**
   * Narrow Worker-only projection for semantic revision checks. It avoids
   * materializing complete AssetSummary objects (metadata, layout and folder
   * adornments) when the vector index only needs source identity.
   */
    getSemanticAssetSources(this: LibraryServiceHost, libraryId: string, assetIds: readonly string[]): Array<{
    assetId: string;
    currentRevisionId: string;
    relativeFilePath: string;
    displayName: string;
    mediaType: AssetSummary['mediaType'];
    availability: AssetSummary['availability'];
    deletedAt: string | null;
    thumbnailStatus: 'ready' | null;
    thumbnailArtifactId: string | null;
    sequence: boolean;
  }> {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const ids = [...new Set(assetIds.filter((assetId) => assetId.length > 0))];
    if (ids.length === 0) return [];
    const hasFrames = hasTable(openLibrary.connection, 'asset_sequence_frames');
    const hasSequences = hasTable(openLibrary.connection, 'asset_sequences');
    const sequenceSql = hasFrames && hasSequences
      ? `EXISTS (SELECT 1 FROM asset_sequence_frames sf WHERE sf.asset_id = a.asset_id)
         OR EXISTS (SELECT 1 FROM asset_sequences ss WHERE ss.primary_asset_id = a.asset_id)`
      : '0';
    const rows = withSqliteInPredicate(openLibrary.connection, 'a.asset_id', ids, (predicate, parameters) =>
      openLibrary.connection.prepare(`
        SELECT a.asset_id, a.current_revision_id, a.relative_file_path, a.availability, a.deleted_at,
               (${sequenceSql}) AS is_sequence,
               (SELECT chosen.artifact_id FROM revision_artifacts chosen
                 WHERE chosen.revision_id = a.current_revision_id
                   AND chosen.kind = ${DISPLAY_PREVIEW_KIND_SQL}
                   AND chosen.status = 'ready' AND chosen.invalidated_at IS NULL
                 ORDER BY CASE chosen.mime_type WHEN 'image/jpeg' THEN 0 WHEN 'image/webp' THEN 1
                   WHEN 'image/png' THEN 2 ELSE 3 END, chosen.rowid DESC LIMIT 1) AS thumbnail_artifact_id
          FROM assets a WHERE ${predicate}
      `).all(...parameters) as Array<{
        asset_id: string; current_revision_id: string; relative_file_path: string;
        availability: 'available' | 'missing'; deleted_at: string | null;
        is_sequence: number;
        thumbnail_artifact_id: string | null;
      }>);
    return rows.map((row) => ({
      assetId: row.asset_id,
      currentRevisionId: row.current_revision_id,
      relativeFilePath: row.relative_file_path,
      displayName: path.posix.basename(row.relative_file_path),
      mediaType: LibraryServiceState.toSummaryMediaType(LibraryServiceState.detectMediaType(row.relative_file_path)),
      availability: row.availability,
      deletedAt: row.deleted_at,
      thumbnailStatus: row.thumbnail_artifact_id ? 'ready' : null,
      thumbnailArtifactId: row.thumbnail_artifact_id,
      sequence: row.is_sequence !== 0,
    }));
  },

  /** Persist bounded Main-brokered plugin media as the normal thumbnail artifact. */
    async writePluginMediaArtifact(this: LibraryServiceHost, input: {
    libraryId: string;
    assetId: string;
    mimeType: string;
    bytesBase64: string;
    providerId?: string;
  }): Promise<{ artifactId: string }> {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const asset = openLibrary.connection
      .prepare('SELECT current_revision_id FROM assets WHERE asset_id = ? AND deleted_at IS NULL')
      .get(input.assetId) as { current_revision_id: string | null } | undefined;
    if (!asset?.current_revision_id) throw new LibraryServiceError('ASSET_NOT_FOUND');

    const bytes = Buffer.from(input.bytesBase64, 'base64');
    if (bytes.length === 0 || bytes.length > 512 * 1024) {
      throw new LibraryServiceError('INTERNAL_ERROR');
    }

    const mimeLower = input.mimeType.toLowerCase().split(';')[0]?.trim() ?? '';
    const ext = mimeLower === 'image/png'
      ? '.png'
      : (mimeLower === 'image/jpeg' || mimeLower === 'image/jpg')
        ? '.jpg'
        : mimeLower === 'image/webp'
          ? '.webp'
          : '.plugin';
    const artifactId = randomUUID();
    const artifactRelPath = `${artifactId}${ext}`;
    const artifactAbsPath = path.join(this.artifactsDir(openLibrary), artifactRelPath);
    let width: number | null = null;
    let height: number | null = null;
    if (input.mimeType.toLowerCase().startsWith('image/')) {
      try {
        const metadata = await runSharpDecoder(
          undefined,
          'background',
          () => (this.options.sharpFn ?? requireSharp())(bytes, {
            failOn: 'none',
            limitInputPixels: false,
          }).metadata(),
          { sourceByteSize: bytes.length },
        );
        const metadataWidth = metadata.width;
        const metadataHeight = metadata.height;
        width = typeof metadataWidth === 'number'
          && Number.isInteger(metadataWidth)
          && metadataWidth > 0
          ? metadataWidth
          : null;
        height = typeof metadataHeight === 'number'
          && Number.isInteger(metadataHeight)
          && metadataHeight > 0
          ? metadataHeight
          : null;
      } catch (error) {
        this.diagnose('plugin-media-artifact.metadata', error, {
          libraryId: input.libraryId,
          assetId: input.assetId,
          mimeType: input.mimeType,
        });
      }
    }
    mkdirSync(this.artifactsDir(openLibrary), { recursive: true });
    try {
      writeFileSync(artifactAbsPath, bytes, { flag: 'wx' });
      const now = new Date().toISOString();
      openLibrary.connection.transaction(() => {
        openLibrary.connection
          .prepare(
            `UPDATE revision_artifacts
                SET invalidated_at = ?
              WHERE revision_id = ? AND kind = 'thumbnail' AND invalidated_at IS NULL`,
          )
          .run(now, asset.current_revision_id);
        openLibrary.connection
          .prepare(
            `INSERT INTO revision_artifacts
               (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
                width, height, generator_version, status, generated_at)
             VALUES (?, ?, 'thumbnail', ?, ?, ?, ?, ?, ?, 'ready', ?)`,
          )
          .run(
            artifactId,
            asset.current_revision_id,
            input.mimeType,
            bytes.length,
            artifactRelPath,
            width,
            height,
            `plugin:${input.providerId ?? 'media-provider'}`,
            now,
          );
      })();
      return { artifactId };
    } catch (error) {
      rmSync(artifactAbsPath, { force: true });
      throw error;
    }
  },

  /**
   * Write a derived binary artifact for an asset's current revision.
   *
   * Slice-0030 addition (FBX→GLB pipeline): like writePluginMediaArtifact but
   * the artifact kind and generator version are caller supplied. Local
   * resources have no product-size gate; the artifact is written atomically.
   * Cache semantics stay the same as the other derived pipelines: the
   * artifact is keyed by (revision_id, kind) —
   * a new source revision invalidates the previous artifact — and the
   * `generator_version` column lets consumers detect a stale converter
   * (resolveConvertedGlb in src/worker/fbx/converter.ts).
   */
    writeDerivedArtifact(this: LibraryServiceHost, input: {
    libraryId: string;
    assetId: string;
    kind: string;
    mimeType: string;
    bytes: Uint8Array;
    generatorVersion: string;
  }): { artifactId: string; filePath: string } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const asset = openLibrary.connection
      .prepare('SELECT current_revision_id FROM assets WHERE asset_id = ? AND deleted_at IS NULL')
      .get(input.assetId) as { current_revision_id: string | null } | undefined;
    if (!asset?.current_revision_id) throw new LibraryServiceError('ASSET_NOT_FOUND');
    if (input.bytes.length === 0) {
      throw new LibraryServiceError('INTERNAL_ERROR');
    }

    const artifactId = randomUUID();
    const artifactRelPath = `${artifactId}.${input.kind}`;
    const artifactAbsPath = path.join(this.artifactsDir(openLibrary), artifactRelPath);
    mkdirSync(this.artifactsDir(openLibrary), { recursive: true });
    try {
      writeFileSync(artifactAbsPath, input.bytes, { flag: 'wx' });
      const now = new Date().toISOString();
      openLibrary.connection.transaction(() => {
        openLibrary.connection
          .prepare(
            `UPDATE revision_artifacts
                SET invalidated_at = ?
              WHERE revision_id = ? AND kind = ? AND invalidated_at IS NULL`,
          )
          .run(now, asset.current_revision_id, input.kind);
        openLibrary.connection
          .prepare(
            `INSERT INTO revision_artifacts
               (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
                generator_version, status, generated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'ready', ?)`,
          )
          .run(
            artifactId,
            asset.current_revision_id,
            input.kind,
            input.mimeType,
            input.bytes.length,
            artifactRelPath,
            input.generatorVersion,
            now,
          );
      })();
      return { artifactId, filePath: artifactRelPath };
    } catch (error) {
      rmSync(artifactAbsPath, { force: true });
      throw error;
    }
  },

  /**
   * Return the current (invalidated_at IS NULL) artifact of a given kind
   * for an asset's current revision. Returns null if none exists.
   * Unlike getThumbnailArtifact, this also returns the raw status so
   * callers can distinguish ready vs failed artifacts.
   */
    getCurrentArtifact(this: LibraryServiceHost, 
    libraryId: string,
    assetId: string,
    kind: string,
    options: { expectedGeneratorVersion?: string } = {},
  ): ArtifactDescriptor | null {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const assetRow = openLibrary.connection
      .prepare('SELECT current_revision_id FROM assets WHERE asset_id = ?')
      .get(assetId) as { current_revision_id: string | null } | undefined;
    if (!assetRow?.current_revision_id) return null;

    const cacheKey = ArtifactDescriptorCache.key(
      libraryId,
      assetId,
      assetRow.current_revision_id,
      kind,
      options.expectedGeneratorVersion,
    );
    const changeSequence = openLibrary.changeSubscription.refresh?.()
      ?? openLibrary.changeSubscription.lastSequence;

    // Serpent-verg.2 — lenient read (0031 §1): libraries predating the
    // artifact table (or the columns needed to address an artifact) have no
    // current artifact; callers already treat null as "no artifact".
    const connection = openLibrary.connection;
    const artifactColumns = columnsFor(connection, 'revision_artifacts');
    if (!artifactColumns.has('artifact_id') || !artifactColumns.has('kind')) {
      return null;
    }
    const cached = this.artifactDescriptorCache.get(cacheKey, changeSequence);
    if (cached !== undefined) return cached;
    const present = selectColumns(connection, 'revision_artifacts', [
      'artifact_id',
      'file_path',
      'mime_type',
      'generator_version',
      'artifact_role',
      'generator_id',
      'settings_hash',
      'artifact_key',
      'status',
      'error_code',
      'width',
      'height',
      'generated_at',
    ]);
    if (present.length === 0) {
      this.artifactDescriptorCache.set(cacheKey, null, changeSequence);
      return null;
    }
    const descriptor = readCatalogArtifactDescriptor(connection, {
      revisionId: assetRow.current_revision_id,
      kind,
      selectedColumns: present,
      hasInvalidatedAt: artifactColumns.has('invalidated_at'),
      expectedGeneratorVersion: options.expectedGeneratorVersion,
    });
    if (!descriptor) {
      this.artifactDescriptorCache.set(cacheKey, null, changeSequence);
      return null;
    }
    this.artifactDescriptorCache.set(cacheKey, descriptor, changeSequence);
    return descriptor;
  },

  /** Diagnostic snapshot for cache-hit/miss/eviction benchmarks. */
    getArtifactDescriptorCacheMetrics(this: LibraryServiceHost): ArtifactDescriptorCacheMetrics {
    return this.artifactDescriptorCache.metrics();
  },

  resetArtifactDescriptorCacheMetrics(this: LibraryServiceHost): void {
    this.artifactDescriptorCache.resetMetrics();
  },

  /**
   * OIIO-backed cards use a small thumbnail, but the viewer needs a decoded
   * image at the source dimensions. Keep this derivative separate and make
   * the request single-flight; a viewer opening twice must not race two OIIO
   * writers against the same revision_artifacts unique index.
   */
    async ensureOiiOViewerImage(this: LibraryServiceHost, 
    input: { libraryId: string; assetId: string },
    openLibrary: OpenLibrary,
    assetPath: string,
    revisionId: string,
    options: { inputColorSpace?: string; subimage?: number } = {},
  ): Promise<void> {
    const subimage = Number.isSafeInteger(options.subimage) && (options.subimage ?? 0) >= 0
      ? options.subimage ?? 0
      : 0;
    const colorSpace = options.inputColorSpace?.trim() || 'auto';
    const key = `${input.libraryId}:${input.assetId}:${revisionId}:${colorSpace}:${subimage}`;
    const expected = `oiio@${OIIO_VERSION};viewer-full;`;
    const existing = this.getCurrentArtifact(input.libraryId, input.assetId, 'viewer_image');
    if (
      existing?.status === 'ready'
      && existing.generatorVersion.includes(expected)
      && existing.generatorVersion.includes(`colorspace=${colorSpace}`)
      && existing.generatorVersion.includes(`subimage=${subimage}`)
    ) {
      return;
    }
    if (existing) {
      openLibrary.connection
        .prepare(
          `UPDATE revision_artifacts
              SET invalidated_at = ?
            WHERE artifact_id = ? AND invalidated_at IS NULL`,
        )
        .run(new Date().toISOString(), existing.artifactId);
    }
    const running = this.oiioViewerImageInFlight.get(key);
    if (running) {
      await running;
      return;
    }
    const task = this.generateOiiOThumbnail(
      input,
      openLibrary,
      assetPath,
      revisionId,
      {
        artifactKind: 'viewer_image',
        inputColorSpace: options.inputColorSpace,
        subimage,
      },
    ).then(() => undefined).catch(() => undefined);
    this.oiioViewerImageInFlight.set(key, task);
    try {
      await task;
    } finally {
      this.oiioViewerImageInFlight.delete(key);
    }
  },

  async ensureRawViewerImage(this: LibraryServiceHost, 
    input: { libraryId: string; assetId: string },
    openLibrary: OpenLibrary,
    assetPath: string,
    revisionId: string,
  ): Promise<void> {
    const key = `${input.libraryId}:${input.assetId}:${revisionId}`;
    const existing = this.getCurrentArtifact(input.libraryId, input.assetId, 'viewer_image');
    const expected = rawViewerGeneratorPrefix(assetPath);
    // A failed viewer artifact is not a durable verdict about the source.
    // In particular, a library can remain open while its media bundle is
    // repaired or replaced. Retry failed/legacy artifacts once the RAW reader
    // is available instead of returning the stale failure forever.
    if (existing?.status === 'ready' && existing.generatorVersion.includes(expected)) return;
    if (existing) {
      openLibrary.connection
        .prepare(
          `UPDATE revision_artifacts
              SET invalidated_at = ?
            WHERE artifact_id = ? AND invalidated_at IS NULL`,
        )
        .run(new Date().toISOString(), existing.artifactId);
    }
    const running = this.rawViewerImageInFlight.get(key);
    if (running) {
      await running;
      return;
    }
    const task = this.generateOiiOThumbnail(
      input,
      openLibrary,
      assetPath,
      revisionId,
      { artifactKind: 'viewer_image' },
    ).then(() => undefined).catch(() => undefined);
    this.rawViewerImageInFlight.set(key, task);
    try {
      await task;
    } finally {
      this.rawViewerImageInFlight.delete(key);
    }
  },

  /**
   * ICO files are multi-page containers rather than one fixed raster. Chromium
   * may choose the first/smallest page when the source URL is used directly,
   * so the viewer receives a dedicated PNG generated from the largest page.
   * The implementation shares the OIIO selection path with card thumbnails
   * and is single-flight per revision, just like the RAW viewer artifact.
   */
    async generateIcoViewerImage(this: LibraryServiceHost, 
    input: { libraryId: string; assetId: string },
    openLibrary: OpenLibrary,
    assetPath: string,
    revisionId: string,
  ): Promise<{ artifactId: string }> {
    // ICO is owned by the bundled OIIO decoder. Reusing the same path as the
    // card thumbnail keeps viewer and grid selection identical and avoids
    // Sharp's platform-dependent/unsupported ICO handling.
    return this.generateOiiOThumbnail(
      input,
      openLibrary,
      assetPath,
      revisionId,
      { artifactKind: 'viewer_image' },
    );
  },

  async ensureIcoViewerImage(this: LibraryServiceHost, 
    input: { libraryId: string; assetId: string },
    openLibrary: OpenLibrary,
    assetPath: string,
    revisionId: string,
  ): Promise<void> {
    const key = `${input.libraryId}:${input.assetId}:${revisionId}`;
    const existing = this.getCurrentArtifact(input.libraryId, input.assetId, 'viewer_image');
    if (existing?.status === 'ready' && existing.generatorVersion.includes('ico-largest-v1')) return;
    if (existing) {
      openLibrary.connection
        .prepare(
          `UPDATE revision_artifacts
              SET invalidated_at = ?
            WHERE artifact_id = ? AND invalidated_at IS NULL`,
        )
        .run(new Date().toISOString(), existing.artifactId);
    }
    const running = this.icoViewerImageInFlight.get(key);
    if (running) {
      await running;
      return;
    }
    const task = this.generateIcoViewerImage(
      input,
      openLibrary,
      assetPath,
      revisionId,
    ).then(() => undefined).catch(() => undefined);
    this.icoViewerImageInFlight.set(key, task);
    try {
      await task;
    } finally {
      this.icoViewerImageInFlight.delete(key);
    }
  },

  async getImageColorSpace(this: LibraryServiceHost, 
    revisionId: string,
    assetPath: string,
    decoder: 'sharp' | 'oiio',
  ): Promise<ImageColorSpaceInfo> {
    const cached = this.imageColorSpaceByRevision.get(revisionId);
    if (cached) return cached;
    const extension = path.extname(assetPath).toLowerCase();
    let detected: ImageColorSpaceInfo | undefined;
    try {
      if (decoder === 'sharp') {
        const metadata = await runSharpDecoder(undefined, 'background', async () =>
          (this.options.sharpFn ?? requireSharp())(assetPath).metadata(),
        );
        const profileName = parseIccProfileDescription(metadata.icc);
        detected = colorSpaceInfoFromName(profileName, 'embedded')
          ?? colorSpaceInfoFromName(metadata.space, metadata.hasProfile ? 'embedded' : 'metadata');
      } else {
        const nativeInput = await inspectMediaNativeInput(assetPath, {});
        const result = await this.runOiio(resolveOiiotoolPath(), [
          '--info', '-v', '-a', assetPath,
        ], { memory: nativeInput });
        if (result.exitCode === 0) {
          detected = parseOiioColorSpaceInfo(result.stdout.toString('utf-8'));
        }
      }
    } catch (error) {
      this.diagnose('image.colorspace-probe', error, { revisionId, decoder });
    }
    const resolved = detected ?? defaultImageColorSpace(extension);
    this.imageColorSpaceByRevision.set(revisionId, resolved);
    return resolved;
  },

  getColorSpaceOverride(this: LibraryServiceHost, 
    connection: DatabaseConnection,
    assetId: string,
  ): string | null {
    const row = connection
      .prepare('SELECT color_space FROM asset_color_space_overrides WHERE asset_id = ?')
      .get(assetId) as { color_space: string } | undefined;
    return row?.color_space ?? null;
  },

  async getExrPlanes(this: LibraryServiceHost, 
    revisionId: string,
    assetPath: string,
  ): Promise<ExrPlaneDescriptor[]> {
    const cached = this.exrPlanesByRevision.get(revisionId);
    if (cached) return cached;
    try {
      const nativeInput = await inspectMediaNativeInput(assetPath, {});
      const result = await this.runOiio(resolveOiiotoolPath(), [
        '--info', '-v', '-a', assetPath,
      ], { memory: nativeInput });
      if (result.exitCode !== 0) return [{ index: 0, label: 'Part 0' }];
      const planes = parseExrPlaneDescriptors(result.stdout.toString('utf-8'));
      this.exrPlanesByRevision.set(revisionId, planes);
      return planes;
    } catch (error) {
      this.diagnose('oiio.exr-plane-info', error, { revisionId });
      return [{ index: 0, label: 'Part 0' }];
    }
  },

  /**
   * Async renderer entrypoint. Base preview resolution stays synchronous for
   * cards and worker tests; EXR selection is the only on-demand derivative
   * because each part needs a distinct OIIO decode.
   */
    async resolvePreviewArtifact(this: LibraryServiceHost, 
    libraryId: string,
    assetId: string,
    requestedExrPlane?: number,
    requestedColorSpace?: string,
    intent: 'viewer' | 'hover' | 'proxy-fallback' = 'viewer',
  ): Promise<ReturnType<LibraryServiceHost['getPreviewArtifact']> & {
    exrPlanes?: ExrPlaneDescriptor[];
    selectedExrPlane?: number;
    colorSpace?: ImageColorSpaceInfo & { options: ImageColorSpaceOption[] };
    colorSpacePending?: boolean;
  }> {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const asset = openLibrary.connection
      .prepare(
        `SELECT relative_file_path, current_revision_id, availability
           FROM assets
          WHERE asset_id = ? AND deleted_at IS NULL`,
      )
      .get(assetId) as {
        relative_file_path: string;
        current_revision_id: string | null;
        availability: 'available' | 'missing';
      } | undefined;
    if (!asset) throw new LibraryServiceError('ASSET_NOT_FOUND');
    if (asset.availability === 'missing') {
      throw new LibraryServiceError('ASSET_NOT_FOUND', { reason: 'SOURCE_NOT_FOUND' });
    }

    const basePreview = this.getPreviewArtifact(libraryId, assetId, intent);
    const extension = path.extname(asset.relative_file_path).toLowerCase();
    const decoder = imageDecoderForExtension(extension);
    const viewerDecoder = imageViewerDecoderForExtension(extension);
    const isRawAsset = isRawImageExtension(extension);
    const isIcoAsset = extension === '.ico';
    if (basePreview.mediaType === 'video' && asset.current_revision_id) {
      const override = this.getColorSpaceOverride(openLibrary.connection, assetId);
      const selected = colorSpaceInfoFromName(requestedColorSpace ?? override ?? undefined, 'metadata')
        ?? defaultImageColorSpace(extension);
      return {
        ...basePreview,
        colorSpace: {
          ...selected,
          options: [...COMMON_IMAGE_COLOR_SPACE_OPTIONS],
        },
      };
    }
    if (basePreview.mediaType !== 'image' || !asset.current_revision_id || !decoder || !viewerDecoder) {
      return basePreview;
    }
    if (viewerDecoder === 'ffmpeg' || decoder === 'ffmpeg') {
      const existing = this.getCurrentArtifact(libraryId, assetId, 'viewer_image');
      if (intent !== 'viewer' || existing?.status === 'ready' || existing?.status === 'failed') {
        return basePreview;
      }
      const key = `heif:${libraryId}:${assetId}:${asset.current_revision_id}`;
      let task = this.oiioViewerImageInFlight.get(key);
      if (!task) {
        task = this.generateHeifImage(openLibrary, this.resolveAssetPath(libraryId, assetId),
          asset.current_revision_id, 'viewer_image').then(() => undefined).catch(error => {
            this.diagnose('viewer.heif-decode', error, { libraryId, assetId });
          })
          .finally(() => this.oiioViewerImageInFlight.delete(key));
        this.oiioViewerImageInFlight.set(key, task);
      }
      await task;
      return this.getPreviewArtifact(libraryId, assetId, intent);
    }
    if ((isRawAsset || isIcoAsset) && intent === 'viewer') {
      const ensureViewerImage = isRawAsset
        ? this.ensureRawViewerImage.bind(this)
        : this.ensureIcoViewerImage.bind(this);
      await ensureViewerImage(
        { libraryId, assetId },
        openLibrary,
        this.resolveAssetPath(libraryId, assetId),
        asset.current_revision_id,
      );
    }
    const storedOverride = this.getColorSpaceOverride(openLibrary.connection, assetId);
    const cachedColorSpace = this.imageColorSpaceByRevision.get(asset.current_revision_id);
    const canWarmColorSpaceInBackground =
      basePreview.playbackMode === 'source'
      && decoder === 'sharp'
      && viewerDecoder === 'sharp'
      && !isRawAsset
      && requestedColorSpace === undefined
      && storedOverride === null;

    // Native images already have a browser-readable source URL. Do not make
    // the viewer wait for a filesystem probe or Sharp metadata just to decide
    // which label to show beside the image. Return the source with a safe
    // default immediately, then resolve the path and warm the colour-space
    // cache on a detached turn; the next normal preview poll merges the exact
    // embedded profile without replacing the decoded image.
    if (canWarmColorSpaceInBackground) {
      const detectedColorSpace = cachedColorSpace ?? defaultImageColorSpace(extension);
      if (!cachedColorSpace) {
        void Promise.resolve()
          .then(() => this.resolveAssetPath(libraryId, assetId))
        .then((assetPath) => this.getImageColorSpace(
            asset.current_revision_id!,
            assetPath,
            viewerDecoder,
          ))
          .catch(() => undefined);
      }
      return {
        ...basePreview,
        colorSpace: {
          ...detectedColorSpace,
          options: canOverrideImageColorSpace(extension)
            ? [...COMMON_IMAGE_COLOR_SPACE_OPTIONS]
            : [{
              id: detectedColorSpace.id,
              label: detectedColorSpace.label,
              isLinear: detectedColorSpace.isLinear,
            }],
        },
        ...(cachedColorSpace ? {} : { colorSpacePending: true }),
      };
    }

    const assetPath = this.resolveAssetPath(libraryId, assetId);
    let detectedColorSpace: ImageColorSpaceInfo;
    if (cachedColorSpace) {
      detectedColorSpace = cachedColorSpace;
    } else {
      detectedColorSpace = await this.getImageColorSpace(
        asset.current_revision_id,
        assetPath,
        viewerDecoder,
      );
    }
    const selectedColorSpace = colorSpaceInfoFromName(
      requestedColorSpace ?? storedOverride ?? undefined,
      'metadata',
    ) ?? detectedColorSpace;
    const colorSpace = {
      ...selectedColorSpace,
      options: viewerDecoder === 'oiio' || canOverrideImageColorSpace(extension)
        ? [...COMMON_IMAGE_COLOR_SPACE_OPTIONS]
        : [{ id: detectedColorSpace.id, label: detectedColorSpace.label, isLinear: detectedColorSpace.isLinear }],
    };
    let planes: ExrPlaneDescriptor[] | undefined;
    let selected = 0;
    if (extension === '.exr') {
      planes = await this.getExrPlanes(
        asset.current_revision_id,
        this.resolveAssetPath(libraryId, assetId),
      );
      const requested = Number.isSafeInteger(requestedExrPlane) && requestedExrPlane! >= 0
        ? requestedExrPlane!
        : 0;
      selected = planes.some((plane) => plane.index === requested)
        ? requested
        : 0;
    }

    // Chromium cannot render the remaining supported image containers (TIFF,
    // BMP, TGA, PSD and EXR) from their source URL.  Give the viewer a
    // source-resolution OIIO decode instead of reusing the 512px card
    // thumbnail.  The selected colour space and EXR plane are part of the
    // artifact identity so changing either option cannot show stale pixels.
    if (
      intent === 'viewer'
      && viewerDecoder === 'oiio'
      && !isRawAsset
      && !isIcoAsset
    ) {
      await this.ensureOiiOViewerImage(
        { libraryId, assetId },
        openLibrary,
        assetPath,
        asset.current_revision_id,
        {
          inputColorSpace: selectedColorSpace.id,
          ...(extension === '.exr' ? { subimage: selected } : {}),
        },
      );
    }

    // OIIO derivatives must be regenerated when the source profile or the
    // viewer override differs from the artifact that is currently cached. This
    // also repairs older PSD/EXR thumbnails created before color metadata was
    // wired into the generator version.
    const shouldRegenerateWithOiiO =
      !isRawAsset &&
      !isIcoAsset &&
      basePreview.status === 'ready' &&
      (viewerDecoder === 'oiio' || requestedColorSpace !== undefined || storedOverride !== null) &&
      canOverrideImageColorSpace(extension);
    if (shouldRegenerateWithOiiO) {
      const current = openLibrary.connection.prepare(
        `SELECT generator_version
           FROM revision_artifacts
          WHERE revision_id = ?
            AND kind = 'thumbnail'
            AND status = 'ready'
            AND invalidated_at IS NULL
          LIMIT 1`,
      ).get(asset.current_revision_id) as { generator_version: string } | undefined;
      const version = current?.generator_version ?? '';
      const needsColor = !version.includes(`colorspace=${selectedColorSpace.id}`);
      const needsPlane = extension === '.exr' && !version.includes(`subimage=${selected}`);
      if (needsColor || needsPlane) {
        openLibrary.connection.prepare(
          `UPDATE revision_artifacts
              SET invalidated_at = ?
            WHERE revision_id = ?
              AND kind = 'thumbnail'
              AND invalidated_at IS NULL`,
        ).run(new Date().toISOString(), asset.current_revision_id);
        try {
          await this.generateOiiOThumbnail(
            { libraryId, assetId },
            openLibrary,
            this.resolveAssetPath(libraryId, assetId),
            asset.current_revision_id,
            {
              inputColorSpace: selectedColorSpace.id,
              ...(extension === '.exr' ? { subimage: selected } : {}),
            },
          );
        } catch {
          // The refreshed artifact carries the renderer-safe failure reason.
        }
      }
    }

    return {
      ...this.getPreviewArtifact(libraryId, assetId, intent),
      ...(planes ? { exrPlanes: planes, selectedExrPlane: selected } : {}),
      colorSpace,
    };
  },

  /**
   * Resolve the renderer-safe preview state for an asset. The renderer receives
   * only an opaque artifact id; absolute and library-relative paths stay in the
   * Worker/Main boundary.
   */
    getPreviewArtifact(this: LibraryServiceHost, 
    libraryId: string,
    assetId: string,
    intent: 'viewer' | 'hover' | 'proxy-fallback' = 'viewer',
  ): {
    mediaType: 'image' | 'video' | 'audio' | 'text' | 'model' | 'document' | 'font' | 'webpage' | 'other';
    status: 'ready' | 'pending' | 'failed' | 'missing';
    kind: 'thumbnail' | 'webm_proxy' | 'audio_proxy';
    artifactId?: string;
    mimeType: string;
    errorCode?: string;
    posterArtifactId?: string;
    /** Ready extracted video of a motion photo (kind borrows video_poster). */
    liveArtifactId?: string;
    playbackMode?: 'source' | 'proxy';
    sourceRevisionId?: string;
    sourceMimeType?: string;
    sourceContainer?: 'mp4' | 'mov' | 'webm';
    sourceCodecs?: string[];
  } {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const asset = openLibrary.connection
      .prepare(
        `SELECT relative_file_path, current_revision_id, availability
           FROM assets
          WHERE asset_id = ? AND deleted_at IS NULL`,
      )
      .get(assetId) as { relative_file_path: string; current_revision_id: string; availability: 'available' | 'missing' } | undefined;
    if (!asset) throw new LibraryServiceError('ASSET_NOT_FOUND');
    if (asset.availability === 'missing') {
      throw new LibraryServiceError('ASSET_NOT_FOUND', { reason: 'SOURCE_NOT_FOUND' });
    }

    const mediaType = LibraryServiceState.detectMediaType(asset.relative_file_path);
    const kind = mediaType === 'video'
      ? 'webm_proxy'
      : mediaType === 'audio'
        ? 'audio_proxy'
        : 'thumbnail';
    const extension = path.extname(asset.relative_file_path).toLowerCase();
    const viewerImageArtifact = mediaType === 'image'
      && intent === 'viewer'
      && directImageMimeForExtension(extension) === null
      && (imageViewerDecoderForExtension(extension) === 'oiio' || imageViewerDecoderForExtension(extension) === 'ffmpeg')
      ? this.getCurrentArtifact(libraryId, assetId, 'viewer_image')
      : null;
    const artifact = viewerImageArtifact?.status === 'ready'
      || (viewerImageArtifact?.status === 'failed' && imageViewerDecoderForExtension(extension) === 'ffmpeg')
      ? viewerImageArtifact
      : this.getCurrentArtifact(libraryId, assetId, kind);
    const mimeType = mediaType === 'video'
      ? artifact?.mimeType ?? 'video/mp4'
      : mediaType === 'audio'
        ? 'audio/ogg'
        : mediaType === 'text'
          ? 'text/plain'
        : 'image/webp';
    if (mediaType === 'other') {
      if (artifact?.status === 'ready' && artifact.generatorVersion.startsWith('plugin:')) {
        return {
          mediaType: 'image',
          status: 'ready',
          kind: 'thumbnail',
          artifactId: artifact.artifactId,
          mimeType: artifact.mimeType,
        };
      }
      return {
        mediaType,
        status: 'missing',
        kind,
        mimeType,
        errorCode: 'UNSUPPORTED_FORMAT',
      };
    }

    // Online webpages (.serpentweb) and online videos (.serpentvideo) read their
    // JSON descriptor via serpent://source and show their ready poster/thumbnail
    // when available; never invoke FFmpeg proxies against descriptor files.
    if (isOnlineAssetExtension(extension) && asset.current_revision_id) {
      const onlineArtifact = mediaType === 'video'
        ? this.getCurrentArtifact(libraryId, assetId, 'video_poster')
        : this.getCurrentArtifact(libraryId, assetId, 'thumbnail');
      return {
        mediaType,
        status: 'ready',
        kind: 'thumbnail',
        ...(onlineArtifact?.status === 'ready'
          ? {
              artifactId: onlineArtifact.artifactId,
              mimeType: onlineArtifact.mimeType,
              ...(mediaType === 'video' ? { posterArtifactId: onlineArtifact.artifactId } : {}),
            }
          : { mimeType: 'image/jpeg' }),
        playbackMode: 'source',
        sourceRevisionId: asset.current_revision_id,
        sourceMimeType: 'application/json',
      };
    }

    // PDF/HTML documents and PDF-compatible AI files open the original source
    // through serpent://source; the renderer previews them with pdfjs / an
    // embedded browser. No thumbnail job is required to open.
    if (mediaType === 'document' && asset.current_revision_id) {
      const extension = path.extname(asset.relative_file_path).toLowerCase();
      if (
        extension === '.ai'
        && !hasPdfCompatibleIllustratorHeader(this.resolveAssetPath(libraryId, assetId))
      ) {
        return {
          mediaType,
          status: 'missing',
          kind,
          mimeType: 'application/octet-stream',
          errorCode: 'UNSUPPORTED_FORMAT',
        };
      }
      const documentMime = extension === '.pdf' || extension === '.ai'
        ? 'application/pdf'
        : extension === '.html' || extension === '.htm'
          ? 'text/html'
          : 'application/octet-stream';
      return {
        mediaType,
        status: 'ready',
        kind,
        mimeType: documentMime,
        playbackMode: 'source',
        sourceRevisionId: asset.current_revision_id,
        sourceMimeType: documentMime,
      };
    }

    // Serpent-485aeb: fonts open from the original source; the renderer loads
    // them with @font-face and renders the sample text itself.
    if (mediaType === 'font' && asset.current_revision_id) {
      const fontMime = fontMimeForExtension(asset.relative_file_path)
        ?? 'application/octet-stream';
      return {
        mediaType,
        status: 'ready',
        kind,
        mimeType: fontMime,
        playbackMode: 'source',
        sourceRevisionId: asset.current_revision_id,
        sourceMimeType: fontMime,
      };
    }

    // Text assets are previewed via capped IPC (asset.text.read), not serpent://.
    // Still mark ready so the viewer can open without a thumbnail job.
    if (mediaType === 'text' && asset.current_revision_id) {
      const extension = path.extname(asset.relative_file_path).toLowerCase();
      const textMime = textMimeForExtension(extension) ?? 'text/plain';
      return {
        mediaType,
        status: 'ready',
        kind,
        mimeType: textMime,
        playbackMode: 'source',
        sourceRevisionId: asset.current_revision_id,
        sourceMimeType: textMime,
      };
    }

    // Models resolve to their original source (serpent://source via
    // playbackMode/sourceRevisionId, same route as direct-play video). The
    // renderer's 3D surface (slice C) loads it with three.js; thumbnail/poster
    // artifacts are not needed for the viewer. Resolution logic lives in
    // model-resolution.ts so slices B/E can extend it without touching this
    // dispatch.
    const modelPreview = resolveModelPreviewResolution(
      asset.relative_file_path,
      asset.current_revision_id,
    );
    if (modelPreview) {
      return modelPreview;
    }

    const nativeMimeTypes: Record<string, string> = {
      '.mp4': 'video/mp4',
      '.mov': 'video/quicktime',
      '.webm': 'video/webm',
      '.wav': 'audio/wav',
      '.mp3': 'audio/mpeg',
      '.ogg': 'audio/ogg',
      '.oga': 'audio/ogg',
      '.m4a': 'audio/mp4',
      '.aac': 'audio/aac',
      '.flac': 'audio/flac',
      '.opus': 'audio/ogg',
    };
    const nativeMimeType = directImageMimeForExtension(extension)
      ?? nativeMimeTypes[extension]
      ?? (mediaType === 'video' ? videoMimeForExtension(extension) : null);
    // Audio: viewer uses wide `video_poster` strip; fall back to 4:3 thumbnail
    // until cover6 regeneration lands (Serpent-vlx).
    const poster = mediaType === 'video'
      ? this.getCurrentArtifact(libraryId, assetId, 'video_poster')
      : mediaType === 'audio'
        ? (this.getCurrentArtifact(libraryId, assetId, 'video_poster')
          ?? this.getCurrentArtifact(libraryId, assetId, 'thumbnail'))
      : null;
    const posterArtifactId = poster?.status === 'ready' ? poster.artifactId : undefined;
    const posterErrorCode = poster?.status === 'failed'
      ? poster.errorCode ?? 'MEDIA_PROCESSING_FAILED'
      : undefined;
    // Motion photos: the thumbnail generator marker (written when the video
    // tail was extracted) says this image owns a `video_poster` live clip.
    const liveArtifact = mediaType === 'image'
      && (artifact?.generatorVersion ?? '').includes('motion=live')
      ? this.getCurrentArtifact(libraryId, assetId, 'video_poster')
      : null;
    const liveArtifactId = liveArtifact?.status === 'ready' ? liveArtifact.artifactId : undefined;
    // Serpent-43d32f: animated GIFs intentionally stay on the native image
    // path (no WebM proxy). Chromium renders animated GIFs inside <img>, so
    // hover/viewer play the source directly; the azf6 proactive per-GIF FFmpeg
    // transcode was a long-standing Windows failure point, and on-demand
    // semantics have no trigger because <img> GIF decoding never fails.
    if (mediaType === 'video' || mediaType === 'audio') {
      // Serpent-cljb: source playback is the viewer starting point for
      // Chromium-playable containers (mp4/webm/m4v). Other containers
      // (mov/avi/wmv/mkv/flv) are not a playback guarantee; a ready proxy is
      // the viewer URL so generating a proxy actually unblocks preview.
      // Hover (Serpent-c8a1a3): a ready proxy wins for every video so
      // undecodable containers can still preview in-place.
      if (mediaType === 'video' && intent !== 'proxy-fallback' && asset.current_revision_id) {
        const preferReadyProxy = intent === 'hover'
          || !isChromiumDirectPlayVideoExtension(extension);
        if (preferReadyProxy) {
          const readyProxy = this.getCurrentArtifact(libraryId, assetId, 'webm_proxy');
          if (readyProxy?.status === 'ready') {
            return {
              mediaType,
              status: 'ready',
              kind,
              artifactId: readyProxy.artifactId,
              mimeType: readyProxy.mimeType,
              playbackMode: 'proxy',
              ...(posterArtifactId ? { posterArtifactId } : {}),
            };
          }
        }
        const extracted =
          this.getExtractedMetadata({ libraryId, assetId });
        const sourceCodecs =
          extracted?.status === 'ready' && extracted.metadata?.videoCodec
            ? [extracted.metadata.videoCodec]
            : undefined;
        const sourceContainer =
          mediaType === 'video' && extension === '.mp4'
            ? 'mp4'
            : mediaType === 'video' && extension === '.mov'
              ? 'mov'
              : mediaType === 'video' && extension === '.webm'
                ? 'webm'
                : undefined;
        return {
          mediaType,
          status: 'ready',
          kind,
          mimeType: nativeMimeType ?? 'application/octet-stream',
          ...(posterArtifactId ? { posterArtifactId } : {}),
          ...(posterErrorCode ? { errorCode: posterErrorCode } : {}),
          playbackMode: 'source',
          sourceRevisionId: asset.current_revision_id,
          sourceMimeType: nativeMimeType ?? 'application/octet-stream',
          ...(sourceContainer ? { sourceContainer } : {}),
          ...(sourceContainer && sourceCodecs ? { sourceCodecs } : {}),
        };
      }
      // Audio follows the same source-first policy as video for both the
      // viewer and hover card. A ready proxy is only selected after the
      // renderer reports a real source decode failure (`proxy-fallback`).
      if (mediaType === 'audio' && intent !== 'proxy-fallback' && nativeMimeType && asset.current_revision_id) {
        return {
          mediaType,
          status: 'ready',
          kind,
          mimeType: nativeMimeType,
          ...(posterArtifactId ? { posterArtifactId } : {}),
          playbackMode: 'source',
          sourceRevisionId: asset.current_revision_id,
          sourceMimeType: nativeMimeType,
        };
      }
      const status = artifact?.status === 'generating' ? 'pending' : artifact?.status;
      if (status === 'ready' && artifact) {
        return {
          mediaType,
          status,
          kind,
          artifactId: artifact.artifactId,
          mimeType: artifact.mimeType,
          playbackMode: 'proxy',
          ...(posterArtifactId ? { posterArtifactId } : {}),
        };
      }
      if (status === 'failed' && artifact) {
        return {
          mediaType,
          status,
          kind,
          artifactId: artifact.artifactId,
          mimeType: artifact.mimeType,
          errorCode: artifact.errorCode ?? 'MEDIA_PROCESSING_FAILED',
          ...(posterArtifactId ? { posterArtifactId } : {}),
        };
      }
      // Do not enqueue an audio proxy merely because a preview was requested.
      // `retryArtifact(audio_proxy)` is the explicit source-decode failure
      // path, and keeps native formats from producing background conversions.
      return {
        mediaType,
        status: 'pending',
        kind,
        mimeType,
        ...(posterArtifactId ? { posterArtifactId } : {}),
      };
    }
    if (artifact) {
      const status = artifact.status === 'generating' ? 'pending' : artifact.status;
      // Prefer a ready derivative, except native images always use the original
      // (REQ-VIEW-002: uncompressed source in the viewer).
      if (
        status === 'ready' &&
        !(mediaType === 'image' && nativeMimeType && !artifact.generatorVersion.startsWith('plugin:'))
      ) {
        return {
          mediaType,
          status,
          kind,
          artifactId: artifact.artifactId,
          mimeType: artifact.mimeType,
          ...(posterArtifactId ? { posterArtifactId } : {}),
          ...(liveArtifactId ? { liveArtifactId } : {}),
        };
      }
      // Non-native formats have no Chromium-playable source: surface derivative
      // pending/failed. Native formats fall through to source below.
      if (!nativeMimeType) {
        if (status === 'failed') {
          return {
            mediaType,
            status,
            kind,
            artifactId: artifact.artifactId,
            mimeType: artifact.mimeType,
            errorCode: artifact.errorCode ?? 'MEDIA_PROCESSING_FAILED',
            ...(posterArtifactId ? { posterArtifactId } : {}),
            ...(liveArtifactId ? { liveArtifactId } : {}),
          };
        }
        return {
          mediaType,
          status: 'pending',
          kind,
          artifactId: artifact.artifactId,
          mimeType: artifact.mimeType,
          ...(posterArtifactId ? { posterArtifactId } : {}),
          ...(liveArtifactId ? { liveArtifactId } : {}),
        };
      }
    }

    // Browsing native images remains an optimization. Audio and video take the
    // safe proxy branch above because a container extension is not a
    // cross-platform playback guarantee.
    if (nativeMimeType && asset.current_revision_id) {
        return {
          mediaType,
          status: 'ready',
          kind,
          mimeType: nativeMimeType,
          ...(posterArtifactId ? { posterArtifactId } : {}),
          ...(liveArtifactId ? { liveArtifactId } : {}),
          playbackMode: 'source',
          sourceRevisionId: asset.current_revision_id,
          sourceMimeType: nativeMimeType,
        };
    }

    const activeJob = openLibrary.connection
      .prepare(
        `SELECT status
           FROM jobs
          WHERE asset_id = ?
             AND kind IN ('generate_thumbnail', 'generate_webm_proxy', 'generate_audio_proxy')
            AND status IN ('queued', 'running', 'paused')
          ORDER BY updated_at DESC
          LIMIT 1`,
      )
      .get(assetId) as { status: 'queued' | 'running' | 'paused' } | undefined;
    if (activeJob) {
      return {
        mediaType,
        status: 'pending',
        kind,
        mimeType,
        ...(posterArtifactId ? { posterArtifactId } : {}),
        ...(liveArtifactId ? { liveArtifactId } : {}),
      };
    }
    return {
      mediaType,
      status: 'missing',
      kind,
      mimeType,
      ...(posterArtifactId ? { posterArtifactId } : {}),
      ...(liveArtifactId ? { liveArtifactId } : {}),
    };
  },

  /**
   * Companion-texture mapping for a model asset (model.resolve-companions).
   *
   * Returns every library asset inside the model's own directory (recursive),
   * excluding the model itself — the index slice C uses to rewrite OBJ+MTL /
   * FBX external texture references by relative path. Read-only; only
   * relative paths and ids cross the boundary, never absolute paths.
   */
    resolveModelCompanions(this: LibraryServiceHost, input: {
    libraryId: string;
    assetId: string;
  }): ModelCompanionAsset[] {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const asset = openLibrary.connection
      .prepare(
        `SELECT relative_file_path, current_revision_id, availability
           FROM assets
          WHERE asset_id = ? AND deleted_at IS NULL`,
      )
      .get(input.assetId) as {
        relative_file_path: string;
        current_revision_id: string | null;
        availability: 'available' | 'missing';
      } | undefined;
    if (!asset) throw new LibraryServiceError('ASSET_NOT_FOUND');
    if (asset.availability === 'missing') {
      throw new LibraryServiceError('ASSET_NOT_FOUND', { reason: 'SOURCE_NOT_FOUND' });
    }
    if (!isSupportedModelExtension(asset.relative_file_path)) {
      throw new LibraryServiceError('UNSUPPORTED_MEDIA_TYPE');
    }
    return queryModelCompanionAssets(openLibrary.connection, asset.relative_file_path);
  },

  /** Queue an artifact retry and return before any decoder subprocess starts. */
    enqueueArtifactRetry(this: LibraryServiceHost, input: {
    libraryId: string;
    assetId: string;
    kind: 'thumbnail' | 'webm_proxy' | 'audio_proxy';
  }): string {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const asset = openLibrary.connection
      .prepare(
        `SELECT relative_file_path, location_kind, linked_folder_id,
                current_revision_id, availability
           FROM assets
          WHERE asset_id = ? AND deleted_at IS NULL`,
      )
      .get(input.assetId) as {
        relative_file_path: string;
        location_kind: 'managed' | 'linked';
        linked_folder_id: string | null;
        current_revision_id: string | null;
        availability: 'available' | 'missing';
      } | undefined;
    if (!asset?.current_revision_id) throw new LibraryServiceError('ASSET_NOT_FOUND');
    if (asset && this.isExplicitlyIgnored(
      openLibrary,
      asset.location_kind,
      asset.linked_folder_id,
      asset.relative_file_path,
      'asset',
    )) throw new LibraryServiceError('ASSET_NOT_FOUND');
    if (asset.availability !== 'available') {
      throw new LibraryServiceError('ASSET_NOT_FOUND', { reason: 'SOURCE_NOT_FOUND' });
    }
    const assetMediaType = LibraryServiceState.detectMediaType(asset.relative_file_path);
    if (isOnlineAssetExtension(asset.relative_file_path) && (input.kind === 'webm_proxy' || input.kind === 'audio_proxy')) {
      throw new LibraryServiceError('UNSUPPORTED_MEDIA_TYPE');
    }
    const expectedKind = assetMediaType === 'video'
      ? 'webm_proxy'
      : assetMediaType === 'audio'
        ? 'audio_proxy'
        : 'thumbnail';
    if (input.kind !== expectedKind) {
      throw new LibraryServiceError('UNSUPPORTED_MEDIA_TYPE');
    }
    const jobKind = input.kind === 'webm_proxy'
      ? 'generate_webm_proxy'
      : input.kind === 'audio_proxy'
        ? 'generate_audio_proxy'
        : 'generate_thumbnail';
    const explicitProxyFallback = input.kind === 'webm_proxy' || input.kind === 'audio_proxy';

    // A playback failure can race a proxy that was generated by an earlier
    // session or by another viewer. Keep a valid current proxy intact and
    // let the caller resolve it immediately; retrying must never turn a
    // successful fallback into another full encode (Serpent-cljb).
    if (input.kind === 'webm_proxy' || input.kind === 'audio_proxy') {
      const currentArtifact = this.getCurrentArtifact(
        input.libraryId,
        input.assetId,
        input.kind,
      );
      if (currentArtifact?.status === 'ready') {
        try {
          this.getArtifactAbsolutePath(
            input.libraryId,
            currentArtifact.artifactId,
            'proxy',
          );
          return currentArtifact.artifactId;
        } catch {
          // The DB row is stale or the artifact file is gone. Invalidate it
          // below and create a replacement for this explicit playback error.
        }
      }
    }

    return openLibrary.connection.transaction(() => {
      const active = openLibrary.connection
        .prepare(
          `SELECT job_id
             FROM jobs
            WHERE asset_id = ?
              AND kind = ?
              AND revision_id = ?
              AND status IN ('queued', 'running', 'paused')
            ORDER BY updated_at DESC
            LIMIT 1`,
        )
        .get(input.assetId, jobKind, asset.current_revision_id) as { job_id: string } | undefined;
      if (active) {
        if (this.mediaQueueControl(openLibrary).supported) {
          openLibrary.connection.prepare(
            `UPDATE jobs SET media_admission_origin = 'explicit',
               status = CASE WHEN status = 'paused' THEN 'queued' ELSE status END
              WHERE job_id = ?`,
          ).run(active.job_id);
        }
        if (explicitProxyFallback) {
          openLibrary.connection.prepare(
            'UPDATE jobs SET priority = MAX(priority, 300), error_code = ?, updated_at = ? WHERE job_id = ?',
          ).run(EXPLICIT_PROXY_FALLBACK_MARKER, new Date().toISOString(), active.job_id);
        } else {
          openLibrary.connection.prepare(
            'UPDATE jobs SET priority = MAX(priority, 300), updated_at = ? WHERE job_id = ?',
          ).run(new Date().toISOString(), active.job_id);
        }
        return active.job_id;
      }

      if (input.kind === 'webm_proxy' || input.kind === 'audio_proxy') {
        openLibrary.connection.prepare(
          `UPDATE revision_artifacts SET invalidated_at = ?
            WHERE revision_id = ? AND kind = ? AND invalidated_at IS NULL`,
        ).run(new Date().toISOString(), asset.current_revision_id, input.kind);
      } else {
        // An explicit thumbnail retry is allowed to replace a ready artifact.
        // Invalidate it before the claim-time admission check so the durable
        // job cannot be mistaken for an automatic duplicate.
        openLibrary.connection.prepare(
          `UPDATE revision_artifacts SET invalidated_at = ?
            WHERE revision_id = ? AND kind = 'thumbnail' AND invalidated_at IS NULL`,
        ).run(new Date().toISOString(), asset.current_revision_id);
      }

      const jobId = randomUUID();
      const now = new Date().toISOString();
      openLibrary.connection
        .prepare(
          `INSERT INTO jobs
             (job_id, library_id, asset_id, revision_id, kind, status, priority, progress,
              attempt_count, error_code, created_at, updated_at${this.mediaQueueControl(openLibrary).supported ? ', media_admission_origin' : ''})
           VALUES (?, ?, ?, ?, ?, 'queued', 300, 0.0, 0, ?, ?, ?${this.mediaQueueControl(openLibrary).supported ? ", 'explicit'" : ''})`,
        )
        .run(
          jobId,
          input.libraryId,
          input.assetId,
          asset.current_revision_id,
          jobKind,
          explicitProxyFallback ? EXPLICIT_PROXY_FALLBACK_MARKER : null,
          now,
          now,
        );
      return jobId;
    })();
  },

  regenerateThumbnails(
    this: LibraryServiceHost,
    input: {
      libraryId: string;
      mode: 'needed' | 'all';
    },
  ): {
    mode: 'needed' | 'all';
    scanned: number;
    queued: number;
    skipped: number;
    queuedAssetIds: string[];
  } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const assetColumns = columnsFor(openLibrary.connection, 'assets');
    const revisionColumns = columnsFor(openLibrary.connection, 'revisions');
    const artifactColumns = columnsFor(openLibrary.connection, 'revision_artifacts');
    const hasLinkedFolders = hasTable(openLibrary.connection, 'linked_folders');
    const hasSequenceHidden = assetColumns.has('sequence_hidden');

    const notOfflineLinkedFolderSql = hasLinkedFolders
      ? `AND (a.linked_folder_id IS NULL OR NOT EXISTS (
           SELECT 1 FROM linked_folders lf
            WHERE lf.folder_id = a.linked_folder_id
              AND lf.status = 'offline'
         ))`
      : '';
    const hiddenSequenceMemberSql = hasSequenceHidden
      ? 'AND COALESCE(a.sequence_hidden, 0) = 0'
      : '';
    const revisionWidthSql = revisionColumns.has('width') ? 'r.width' : 'NULL';
    const revisionHeightSql = revisionColumns.has('height') ? 'r.height' : 'NULL';

    const assetRows = openLibrary.connection
      .prepare(
        `SELECT a.asset_id,
                a.current_revision_id,
                a.relative_file_path,
                r.byte_size AS source_byte_size,
                ${revisionWidthSql} AS source_width,
                ${revisionHeightSql} AS source_height
           FROM assets a
           JOIN revisions r ON r.revision_id = a.current_revision_id
          WHERE a.deleted_at IS NULL
            AND a.current_revision_id IS NOT NULL
            AND a.availability = 'available'
            ${notOfflineLinkedFolderSql}
            ${hiddenSequenceMemberSql}
          ORDER BY a.created_at DESC, a.asset_id ASC`,
      )
      .all() as Array<{
        asset_id: string;
        current_revision_id: string;
        relative_file_path: string;
        source_byte_size: number;
        source_width: number | null;
        source_height: number | null;
      }>;

    const schedulableIds = new Set(
      this.filterIgnoredAssetIds(
        input.libraryId,
        assetRows.map((row) => row.asset_id),
      ),
    );

    const artifactWidthSql = artifactColumns.has('width') ? 'width' : 'NULL';
    const artifactHeightSql = artifactColumns.has('height') ? 'height' : 'NULL';
    const artifactGenSql = artifactColumns.has('generator_version') ? 'generator_version' : 'NULL';
    const currentArtifacts = openLibrary.connection
      .prepare(
        `SELECT revision_id, kind, status, file_path,
                ${artifactWidthSql} AS width,
                ${artifactHeightSql} AS height,
                ${artifactGenSql} AS generator_version
           FROM revision_artifacts
          WHERE kind IN ('thumbnail', 'video_poster', 'extracted_metadata')
            AND invalidated_at IS NULL
          ORDER BY generated_at DESC, rowid DESC`,
      )
      .all() as Array<{
        revision_id: string;
        kind: 'thumbnail' | 'video_poster' | 'extracted_metadata';
        status: string;
        file_path: string;
        width: number | null;
        height: number | null;
        generator_version: string | null;
      }>;

    const artifactByRevKind = new Map<string, typeof currentArtifacts[number]>();
    for (const artifact of currentArtifacts) {
      const key = `${artifact.revision_id}\u0000${artifact.kind}`;
      if (!artifactByRevKind.has(key)) {
        artifactByRevKind.set(key, artifact);
      }
    }

    type QueuedCandidate = {
      assetId: string;
      revisionId: string;
      jobKind: 'generate_thumbnail' | 'generate_video_poster';
      artifactKind: 'thumbnail' | 'video_poster';
    };

    const toQueue: QueuedCandidate[] = [];
    let scanned = 0;
    let skipped = 0;

    for (const row of assetRows) {
      if (!schedulableIds.has(row.asset_id)) continue;
      const detectedMediaType = LibraryServiceState.detectMediaType(row.relative_file_path);
      const mediaType =
        detectedMediaType === 'other' &&
        this.claimsPluginThumbnail(input.libraryId, row.relative_file_path)
          ? 'image'
          : detectedMediaType;

      let jobKind: 'generate_thumbnail' | 'generate_video_poster';
      let artifactKind: 'thumbnail' | 'video_poster';
      if (mediaType === 'video') {
        jobKind = 'generate_video_poster';
        artifactKind = 'video_poster';
      } else if (
        mediaType === 'image' ||
        mediaType === 'document' ||
        mediaType === 'model' ||
        mediaType === 'webpage'
      ) {
        jobKind = 'generate_thumbnail';
        artifactKind = 'thumbnail';
      } else {
        continue;
      }

      scanned += 1;

      const currentArtifact = artifactByRevKind.get(
        `${row.current_revision_id}\u0000${artifactKind}`,
      );

      // Protect user-defined custom covers from being overwritten.
      if (
        currentArtifact?.status === 'ready' &&
        currentArtifact.generator_version === CUSTOM_ASSET_COVER_GENERATOR_VERSION
      ) {
        skipped += 1;
        continue;
      }

      const extractedMeta = artifactByRevKind.get(
        `${row.current_revision_id}\u0000extracted_metadata`,
      );
      let sourceWidth =
        row.source_width ??
        currentArtifact?.width ??
        (extractedMeta?.status === 'ready' ? extractedMeta.width : null) ??
        null;
      let sourceHeight =
        row.source_height ??
        currentArtifact?.height ??
        (extractedMeta?.status === 'ready' ? extractedMeta.height : null) ??
        null;

      if (mediaType === 'image' && (!sourceWidth || !sourceHeight)) {
        try {
          const sourceAbsPath = this.resolveAssetPath(input.libraryId, row.asset_id);
          const probed = readImageDimensionsSync(sourceAbsPath);
          if (probed) {
            sourceWidth = probed.width;
            sourceHeight = probed.height;
          }
        } catch {
          // Ignore unreadable/missing source; normal generation will handle it.
        }
      }

      // Small images render directly from source and do not need thumbnails.
      if (
        isSourceDirectPreview({
          fileName: row.relative_file_path,
          mediaType: LibraryServiceState.toSummaryMediaType(mediaType),
          byteSize: row.source_byte_size,
          width: sourceWidth,
          height: sourceHeight,
        })
      ) {
        skipped += 1;
        continue;
      }

      let needsRegen = input.mode === 'all';
      if (!needsRegen) {
        if (!currentArtifact || currentArtifact.status !== 'ready') {
          needsRegen = true;
        } else {
          let artifactAbsPath: string | null;
          try {
            artifactAbsPath = this.artifactFilePathFromRow(
              openLibrary,
              currentArtifact.file_path,
            );
          } catch {
            artifactAbsPath = null;
          }
          if (!artifactAbsPath || !existsSync(artifactAbsPath)) {
            needsRegen = true;
          } else if (mediaType === 'image') {
            const thumbDimensions = readImageDimensionsSync(artifactAbsPath);
            if (!thumbDimensions) {
              needsRegen = true;
            } else if (
              thumbnailNeedsRegenerationForDimensions({
                sourceWidth,
                sourceHeight,
                thumbnailWidth: thumbDimensions.width,
                thumbnailHeight: thumbDimensions.height,
              })
            ) {
              needsRegen = true;
            }
          }
        }
      }

      if (!needsRegen) {
        skipped += 1;
        continue;
      }

      toQueue.push({
        assetId: row.asset_id,
        revisionId: row.current_revision_id,
        jobKind,
        artifactKind,
      });
    }

    const oldArtifactRelPaths: string[] = [];
    const control = this.mediaQueueControl(openLibrary);
    const hasGenCol = artifactColumns.has('generator_version');

    if (toQueue.length > 0) {
      const now = new Date().toISOString();
      const selectOldFiles = openLibrary.connection.prepare(
        hasGenCol
          ? `SELECT file_path FROM revision_artifacts
              WHERE revision_id = ?
                AND kind = ?
                AND invalidated_at IS NULL
                AND (generator_version IS NULL OR generator_version != ?)`
          : `SELECT file_path FROM revision_artifacts
              WHERE revision_id = ?
                AND kind = ?
                AND invalidated_at IS NULL`,
      );
      const invalidateArtifacts = openLibrary.connection.prepare(
        hasGenCol
          ? `UPDATE revision_artifacts
                SET invalidated_at = ?
              WHERE revision_id = ?
                AND kind = ?
                AND invalidated_at IS NULL
                AND (generator_version IS NULL OR generator_version != ?)`
          : `UPDATE revision_artifacts
                SET invalidated_at = ?
              WHERE revision_id = ?
                AND kind = ?
                AND invalidated_at IS NULL`,
      );
      const selectActiveJob = openLibrary.connection.prepare(
        `SELECT job_id
           FROM jobs
          WHERE asset_id = ?
            AND kind = ?
            AND revision_id = ?
            AND status IN ('queued', 'running', 'paused')
          ORDER BY updated_at DESC
          LIMIT 1`,
      );
      const bumpActiveJob = openLibrary.connection.prepare(
        control.supported
          ? `UPDATE jobs
                SET priority = MAX(priority, 200),
                    media_admission_origin = 'explicit',
                    status = CASE WHEN status = 'paused' THEN 'queued' ELSE status END,
                    updated_at = ?
              WHERE job_id = ?`
          : `UPDATE jobs
                SET priority = MAX(priority, 200),
                    status = CASE WHEN status = 'paused' THEN 'queued' ELSE status END,
                    updated_at = ?
              WHERE job_id = ?`,
      );
      const insertJob = openLibrary.connection.prepare(
        `INSERT INTO jobs
           (job_id, library_id, asset_id, revision_id, kind, status, priority, progress,
            attempt_count, error_code, created_at, updated_at${control.supported ? ', media_admission_origin' : ''})
         VALUES (?, ?, ?, ?, ?, 'queued', 200, 0.0, 0, NULL, ?, ?${control.supported ? ", 'explicit'" : ''})`,
      );

      openLibrary.connection.transaction(() => {
        for (const item of toQueue) {
          const oldRows = (
            hasGenCol
              ? selectOldFiles.all(item.revisionId, item.artifactKind, CUSTOM_ASSET_COVER_GENERATOR_VERSION)
              : selectOldFiles.all(item.revisionId, item.artifactKind)
          ) as Array<{ file_path: string }>;
          for (const oldRow of oldRows) {
            if (oldRow.file_path) oldArtifactRelPaths.push(oldRow.file_path);
          }

          if (hasGenCol) {
            invalidateArtifacts.run(now, item.revisionId, item.artifactKind, CUSTOM_ASSET_COVER_GENERATOR_VERSION);
          } else {
            invalidateArtifacts.run(now, item.revisionId, item.artifactKind);
          }

          const active = selectActiveJob.get(
            item.assetId,
            item.jobKind,
            item.revisionId,
          ) as { job_id: string } | undefined;
          if (active) {
            bumpActiveJob.run(now, active.job_id);
          } else {
            insertJob.run(
              randomUUID(),
              input.libraryId,
              item.assetId,
              item.revisionId,
              item.jobKind,
              now,
              now,
            );
          }
        }
      })();

      // Remove invalidated old thumbnail files from disk so forced regeneration
      // does not leave orphaned files inside `.serpent/artifacts`.
      for (const relPath of new Set(oldArtifactRelPaths)) {
        try {
          const absPath = this.artifactFilePathFromRow(openLibrary, relPath);
          rmSync(absPath, { force: true });
        } catch {
          // Ignore invalid/missing paths; orphan reconciler handles any locked file.
        }
      }
    }

    const queuedAssetIds = toQueue.map((item) => item.assetId);
    return {
      mode: input.mode,
      scanned,
      queued: queuedAssetIds.length,
      skipped,
      queuedAssetIds,
    };
  },

  /** Get the absolute filesystem path for an artifact. */
    getArtifactAbsolutePath(this: LibraryServiceHost, 
    libraryId: string,
    artifactId: string,
    usage?: 'preview' | 'proxy',
  ): string {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const cacheKey = `${libraryId}\u0000${artifactId}`;
    const currentChangeSequence = openLibrary.changeSubscription.lastSequence;
    const cached = this.artifactPathCache.get(cacheKey);
    if (cached && cached.changeSequence === currentChangeSequence) {
      this.assertArtifactUsage(cached.kind, usage);
      this.validateCachedArtifactPath(openLibrary, cached.absolutePath);
      return cached.absolutePath;
    }
    // The join against the asset's current revision is the serving boundary:
    // permanently deleted assets lose their row and stop resolving here, while
    // trashed assets keep resolving so the trash scope can show a decodable
    // preview (the derived artifact is not moved or invalidated by trashing).
    const row = openLibrary.connection
      .prepare(
        `SELECT ra.artifact_id, ra.file_path, ra.kind
           FROM revision_artifacts ra
           JOIN assets a ON a.current_revision_id = ra.revision_id
          WHERE ra.artifact_id = ?
            AND ra.status = 'ready'
            AND ra.invalidated_at IS NULL`,
      )
      .get(artifactId) as { artifact_id: string; file_path: string; kind: string } | undefined;
    if (!row) throw new LibraryServiceError('ASSET_NOT_FOUND');
    this.assertArtifactUsage(row.kind, usage);
    const absolutePath = this.artifactFilePathFromRow(openLibrary, row.file_path);
    this.artifactPathCache.set(cacheKey, {
      absolutePath,
      kind: row.kind,
      changeSequence: openLibrary.changeSubscription.lastSequence,
    });
    return absolutePath;
  },

  /** Resolve a burst of virtual-card previews with one query/root check. */
    getArtifactAbsolutePaths(this: LibraryServiceHost, 
    libraryId: string,
    artifactIds: readonly string[],
    usage: 'preview' | 'proxy',
  ): Array<{ artifactId: string; absolutePath: string }> {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const ids = [...new Set(artifactIds)].slice(0, 500);
    if (ids.length === 0) return [];
    const rows = openLibrary.connection.prepare(
      `SELECT ra.artifact_id, ra.file_path, ra.kind
         FROM revision_artifacts ra
         JOIN assets a ON a.current_revision_id = ra.revision_id
        WHERE ra.artifact_id IN (${ids.map(() => '?').join(',')})
          AND ra.status = 'ready'
          AND ra.invalidated_at IS NULL`,
    ).all(...ids) as Array<{ artifact_id: string; file_path: string; kind: string }>;
    const byId = new Map(rows.map((row) => [row.artifact_id, row] as const));
    const artifactsRoot = this.artifactRootPath(openLibrary);
    const changeSequence = openLibrary.changeSubscription.lastSequence;
    const entries: Array<{ artifactId: string; absolutePath: string }> = [];
    for (const artifactId of ids) {
      const row = byId.get(artifactId);
      if (!row) continue;
      try {
        this.assertArtifactUsage(row.kind, usage);
      } catch {
        // Preserve the single-artifact 404 semantics for one stale or
        // incompatible id without discarding valid siblings in the batch.
        continue;
      }
      try {
        const absolutePath = this.artifactFilePathFromRoot(artifactsRoot, row.file_path);
        this.artifactPathCache.set(`${libraryId}\u0000${artifactId}`, {
          absolutePath,
          kind: row.kind,
          changeSequence,
        });
        entries.push({ artifactId, absolutePath });
      } catch (error) {
        if (
          error instanceof LibraryServiceError
          && (error.code === 'ASSET_NOT_FOUND' || error.code === 'INVALID_LIBRARY_PATH')
        ) {
          continue;
        }
        throw error;
      }
    }
    return entries;
  },

  assertArtifactUsage(this: LibraryServiceHost, kind: string, usage?: 'preview' | 'proxy'): void {
    if (!usage) return;
    const allowedKinds = usage === 'proxy'
      ? new Set(['webm_proxy', 'audio_proxy'])
      : new Set(['thumbnail', 'viewer_image', 'video_poster', 'model_glb']);
    if (!allowedKinds.has(kind)) throw new LibraryServiceError('ASSET_NOT_FOUND');
  },

  validateCachedArtifactPath(this: LibraryServiceHost, openLibrary: OpenLibrary, absolutePath: string): void {
    const artifactsDir = this.artifactsDir(openLibrary);
    try {
      const rootEntry = lstatSync(artifactsDir);
      if (!rootEntry.isDirectory() || rootEntry.isSymbolicLink()) {
        throw new LibraryServiceError('INVALID_LIBRARY_PATH');
      }
      const artifactsRoot = realpathSync(artifactsDir);
      const targetEntry = lstatSync(absolutePath);
      if (!targetEntry.isFile() || targetEntry.isSymbolicLink()) {
        throw new LibraryServiceError('INVALID_LIBRARY_PATH');
      }
      const realTarget = realpathSync(absolutePath);
      const relation = path.relative(artifactsRoot, realTarget);
      if (
        relation === ''
        || relation.startsWith(`..${path.sep}`)
        || path.isAbsolute(relation)
      ) {
        throw new LibraryServiceError('INVALID_LIBRARY_PATH');
      }
    } catch (error) {
      if (error instanceof LibraryServiceError) throw error;
      throw new LibraryServiceError('ASSET_NOT_FOUND', { cause: error });
    }
  },

  /**
   * Containment-checked absolute path for an artifact row's relative path.
   * The artifacts root itself must be a real directory (no symlink), the
   * resolved target must stay inside it, and the target file must exist as a
   * regular non-symlink file. Callers that already hold the artifact row skip
   * the per-artifact DB lookup (Serpent-v4jf batch drag priming).
   */
    artifactFilePathFromRow(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    relativeFilePath: string,
  ): string {
    return this.artifactFilePathFromRoot(
      this.artifactRootPath(openLibrary),
      relativeFilePath,
    );
  },

  artifactRootPath(this: LibraryServiceHost, openLibrary: OpenLibrary): string {
    const artifactsDir = this.artifactsDir(openLibrary);
    try {
      const rootEntry = lstatSync(artifactsDir);
      if (!rootEntry.isDirectory() || rootEntry.isSymbolicLink()) {
        throw new LibraryServiceError('INVALID_LIBRARY_PATH');
      }
      return realpathSync(artifactsDir);
    } catch (error) {
      if (error instanceof LibraryServiceError) throw error;
      throw new LibraryServiceError('INVALID_LIBRARY_PATH', { cause: error });
    }
  },

  async artifactRootPathAsync(this: LibraryServiceHost, openLibrary: OpenLibrary): Promise<string> {
    const artifactsDir = this.artifactsDir(openLibrary);
    try {
      const rootEntry = await lstatAsync(artifactsDir);
      if (!rootEntry.isDirectory() || rootEntry.isSymbolicLink()) {
        throw new LibraryServiceError('INVALID_LIBRARY_PATH');
      }
      return await realpathAsync(artifactsDir);
    } catch (error) {
      if (error instanceof LibraryServiceError) throw error;
      throw new LibraryServiceError('INVALID_LIBRARY_PATH', { cause: error });
    }
  },

  artifactFilePathFromRoot(this: LibraryServiceHost, 
    artifactsRoot: string,
    relativeFilePath: string,
  ): string {
    const targetPath = path.resolve(artifactsRoot, ...relativeFilePath.split('/'));
    const relation = path.relative(artifactsRoot, targetPath);
    if (
      relation === '' ||
      relation.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relation)
    ) {
      throw new LibraryServiceError('INVALID_LIBRARY_PATH');
    }
    try {
      const targetEntry = lstatSync(targetPath);
      if (!targetEntry.isFile() || targetEntry.isSymbolicLink()) {
        throw new LibraryServiceError('INVALID_LIBRARY_PATH');
      }
      const realTarget = realpathSync(targetPath);
      const realRelation = path.relative(artifactsRoot, realTarget);
      if (
        realRelation === '' ||
        realRelation.startsWith(`..${path.sep}`) ||
        path.isAbsolute(realRelation)
      ) {
        throw new LibraryServiceError('INVALID_LIBRARY_PATH');
      }
      return realTarget;
    } catch (error) {
      if (error instanceof LibraryServiceError) throw error;
      throw new LibraryServiceError('ASSET_NOT_FOUND', { cause: error });
    }
  },

  /** Async equivalent for bounded bulk serving; keep the sync point API intact. */
    async artifactFilePathFromRootAsync(this: LibraryServiceHost, 
    artifactsRoot: string,
    relativeFilePath: string,
  ): Promise<string> {
    const targetPath = path.resolve(artifactsRoot, ...relativeFilePath.split('/'));
    const relation = path.relative(artifactsRoot, targetPath);
    if (
      relation === '' ||
      relation.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relation)
    ) {
      throw new LibraryServiceError('INVALID_LIBRARY_PATH');
    }
    try {
      const targetEntry = await lstatAsync(targetPath);
      if (!targetEntry.isFile() || targetEntry.isSymbolicLink()) {
        throw new LibraryServiceError('INVALID_LIBRARY_PATH');
      }
      const realTarget = await realpathAsync(targetPath);
      const realRelation = path.relative(artifactsRoot, realTarget);
      if (
        realRelation === '' ||
        realRelation.startsWith(`..${path.sep}`) ||
        path.isAbsolute(realRelation)
      ) {
        throw new LibraryServiceError('INVALID_LIBRARY_PATH');
      }
      return realTarget;
    } catch (error) {
      if (error instanceof LibraryServiceError) throw error;
      throw new LibraryServiceError('ASSET_NOT_FOUND', { cause: error });
    }
  },

  /**
   * Batched native-drag priming entries (Serpent-v4jf).
   *
   * The legacy per-asset loop cost 3-4 point queries per asset (resolveAssetPath,
   * getThumbnailArtifact, getArtifactAbsolutePath plus their internal lookups);
   * priming a 50k-item browse result stalled the Worker event loop with ~150k+
   * queries while Main awaited the primer before forwarding the browse response.
   * This resolves the same semantics in 500-id chunks: one assets query per
   * chunk (with the standard explicit-ignore filter), one ready
   * thumbnail/video_poster query per chunk (video_poster preferred, matching
   * getThumbnailArtifact), then per-entry filesystem checks that keep the
   * exact safety boundary of the single-entry resolvers. Missing entries are
   * skipped like the legacy loop; hard failures still throw.
   */
    async resolveAssetDragInfos(this: LibraryServiceHost, 
    libraryId: string,
    assetIds: readonly string[],
  ): Promise<Array<{
    assetId: string;
    absolutePath: string;
    thumbnailAbsolutePath?: string;
  }>> {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const uniqueIds = [...new Set(assetIds)];
    if (uniqueIds.length === 0) return [];
    const connection = openLibrary.connection;
    const batchSize = 500;

    const assetRows: Array<{
      asset_id: string;
      location_kind: 'managed' | 'linked';
      linked_folder_id: string | null;
      relative_file_path: string;
      current_revision_id: string | null;
    }> = [];
    for (let i = 0; i < uniqueIds.length; i += batchSize) {
      const batch = uniqueIds.slice(i, i + batchSize);
      const placeholders = sqliteInPlaceholders(batch);
      assetRows.push(
        ...(connection
          .prepare(
            `SELECT a.asset_id, a.location_kind, a.linked_folder_id,
                    a.relative_file_path, a.current_revision_id
               FROM assets a
              WHERE a.asset_id IN (${placeholders})
                AND ${this.explicitIgnoreSql(connection, 'a', false)}`,
          )
          .all(...batch) as typeof assetRows),
      );
    }

    // Lenient read: libraries predating revision_artifacts.status/kind have no
    // served thumbnails to resolve (the single-entry path would fail the same
    // columns); degrade to source-path-only entries instead of throwing.
    const artifactColumns = columnsFor(connection, 'revision_artifacts');
    const canResolveThumbnails =
      artifactColumns.has('status') && artifactColumns.has('kind');
    const thumbnailByRevision = new Map<
      string,
      { filePath: string }
    >();
    if (canResolveThumbnails) {
      const revisionIds = [
        ...new Set(
          assetRows
            .map((row) => row.current_revision_id)
            .filter((id): id is string => id !== null && id.length > 0),
        ),
      ];
      for (let i = 0; i < revisionIds.length; i += batchSize) {
        const batch = revisionIds.slice(i, i + batchSize);
        const placeholders = sqliteInPlaceholders(batch);
        const rows = connection
          .prepare(
            `SELECT revision_id, file_path
               FROM revision_artifacts
              WHERE revision_id IN (${placeholders})
                AND kind IN ('thumbnail', 'video_poster')
                AND status = 'ready'
                AND invalidated_at IS NULL
              ORDER BY revision_id, CASE kind WHEN 'video_poster' THEN 0 ELSE 1 END`,
          )
          .all(...batch) as Array<{ revision_id: string; file_path: string }>;
        for (const row of rows) {
          if (!thumbnailByRevision.has(row.revision_id)) {
            thumbnailByRevision.set(row.revision_id, { filePath: row.file_path });
          }
        }
      }
    }

    const entries: Array<{
      assetId: string;
      absolutePath: string;
      thumbnailAbsolutePath?: string;
    } | null> = Array.from({ length: assetRows.length }, () => null);
    const failures: unknown[] = [];
    let nextIndex = 0;
    // The SQL reads are short, but synchronous path validation across a drag
    // primer's page can hold the only Worker event loop for over a second.
    // Preserve each containment check while letting interactive requests run
    // between bounded filesystem operations.
    await Promise.all(Array.from({ length: Math.min(8, assetRows.length) }, async () => {
      for (;;) {
        const index = nextIndex++;
        if (index >= assetRows.length) return;
        const row = assetRows[index]!;
        let absolutePath: string;
        try {
          absolutePath =
            row.location_kind === 'managed'
              ? await this.folderPathAsync(openLibrary, row.relative_file_path)
              : await this.linkedAssetPathAsync(
                  openLibrary,
                  row.linked_folder_id,
                  row.relative_file_path,
                );
        } catch (error) {
          if (
            error instanceof LibraryServiceError &&
            error.code === 'ASSET_NOT_FOUND'
          ) {
            continue;
          }
          failures.push(error);
          continue;
        }
        const thumbnail =
          row.current_revision_id === null
            ? undefined
            : thumbnailByRevision.get(row.current_revision_id);
        let thumbnailAbsolutePath: string | undefined;
        if (thumbnail) {
          try {
            thumbnailAbsolutePath = await this.artifactFilePathFromRootAsync(
              await this.artifactRootPathAsync(openLibrary), thumbnail.filePath,
            );
          } catch (error) {
            if (
              !(error instanceof LibraryServiceError) ||
              error.code !== 'ASSET_NOT_FOUND'
            ) {
              failures.push(error);
              continue;
            }
          }
        }
        entries[index] = {
          assetId: row.asset_id,
          absolutePath,
          ...(thumbnailAbsolutePath === undefined
            ? {}
            : { thumbnailAbsolutePath }),
        };
      }
    }));
    if (failures.length > 0) throw failures[0];
    return entries.filter((entry): entry is NonNullable<typeof entry> => entry !== null);
  },

  getCurrentMediaSource(this: LibraryServiceHost, 
    libraryId: string,
    assetId: string,
    revisionId: string,
  ): { absolutePath: string; mimeType: string } {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const asset = openLibrary.connection.prepare(
      `SELECT relative_file_path, current_revision_id, availability, deleted_at
         FROM assets WHERE asset_id = ?`,
    ).get(assetId) as {
      relative_file_path: string;
      current_revision_id: string | null;
      availability: 'available' | 'missing';
      deleted_at: string | null;
    } | undefined;
    if (!asset || asset.deleted_at || asset.availability !== 'available') {
      throw new LibraryServiceError('ASSET_NOT_FOUND');
    }
    if (asset.current_revision_id !== revisionId) {
      throw new LibraryServiceError('ASSET_NOT_FOUND');
    }
    const extension = path.extname(asset.relative_file_path).toLowerCase();
    const mimeTypes: Record<string, string> = {
      '.wav': 'audio/wav',
      '.mp3': 'audio/mpeg',
      '.ogg': 'audio/ogg',
      '.oga': 'audio/ogg',
      '.m4a': 'audio/mp4',
      '.aac': 'audio/aac',
      '.flac': 'audio/flac',
      '.opus': 'audio/ogg',
      // PDF/HTML and PDF-compatible AI source responses need their real MIME
      // so the renderer can present them (pdfjs / iframe) instead of download.
      '.pdf': 'application/pdf',
      '.ai': 'application/pdf',
      '.html': 'text/html; charset=utf-8',
      '.htm': 'text/html; charset=utf-8',
    };
    const mimeType = directImageMimeForExtension(extension)
      ?? videoMimeForExtension(extension)
      ?? mimeTypes[extension]
      ?? audioMimeForExtension(extension)
      ?? modelMimeForExtension(extension)
      // Companion files (MTL, TGA textures, …) have no registered media
      // MIME; serving them as octet-stream through the source route (which
      // still requires a valid revision token) lets 3D loaders fetch them.
      ?? 'application/octet-stream';
    return { absolutePath: this.resolveAssetPath(libraryId, assetId), mimeType };
  },

  /** @deprecated Use getCurrentMediaSource; kept for protocol and test compatibility. */
    getCurrentVideoSource(this: LibraryServiceHost, 
    libraryId: string,
    assetId: string,
    revisionId: string,
  ): { absolutePath: string; mimeType: string } {
    return this.getCurrentMediaSource(libraryId, assetId, revisionId);
  },

  enqueueReadyPaletteJobs(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    options: { assetIds?: string[]; limit?: number; priority?: number },
  ): number {
    if (this.mediaQueueControl(openLibrary).isPaused()) return 0;
    const selectedIds = [...new Set(options.assetIds ?? [])].slice(0, 500);
    if (options.assetIds && selectedIds.length === 0) return 0;
    const selectedSql = selectedIds.length > 0
      ? `AND a.asset_id IN (${selectedIds.map(() => '?').join(',')})`
      : '';
    const limit = options.limit === undefined
      ? 500
      : Math.max(0, Math.min(500, Math.trunc(options.limit)));
    if (limit === 0) return 0;
    const paletteExtensions = [
      ...IMAGE_EXTENSIONS,
      ...VIDEO_EXTENSIONS,
      ...MODEL_EXTENSIONS,
      ...DOCUMENT_EXTENSIONS,
    ];
    const hasNormalizedExtForPalette = columnsFor(openLibrary.connection, 'assets').has('normalized_extension');
    const hasSourceDimensions = columnsFor(openLibrary.connection, 'revision_artifacts').has('width')
      && columnsFor(openLibrary.connection, 'revision_artifacts').has('height');
    const sourceDirectExtensions = IMAGE_EXTENSIONS.map((extension) => extension.slice(1));
    const palettePresence = this.catalogVisibilityPresence(openLibrary);
    const paletteIgnoreSql = palettePresence.explicitIgnored || palettePresence.gitignoreIgnored
      ? `AND ${this.explicitIgnoreSql(openLibrary.connection, 'a')}`
      : '';
    const paletteExtSql = hasNormalizedExtForPalette
      ? `a.normalized_extension IN (${paletteExtensions.map(() => '?').join(',')})`
      : paletteExtensions.map(() => 'LOWER(a.relative_file_path) LIKE ?').join(' OR ');
    const paletteExtParams = hasNormalizedExtForPalette
      ? paletteExtensions.map((ext) => ext.toLowerCase())
      : paletteExtensions.map((extension) => `%.${extension.slice(1)}`);
    const sourceDirectExtSql = hasNormalizedExtForPalette
      ? `a.normalized_extension IN (${sourceDirectExtensions.map(() => '?').join(',')})`
      : sourceDirectExtensions.map(() => 'LOWER(a.relative_file_path) LIKE ?').join(' OR ');
    const sourceDirectExtParams = hasNormalizedExtForPalette
      ? sourceDirectExtensions.map((ext) => `.${ext.toLowerCase()}`)
      : sourceDirectExtensions.map((extension) => `%.${extension}`);
    const sourceDirectSql = hasSourceDimensions
      ? `
             OR (
               source_revision.byte_size <= ${SOURCE_DIRECT_MAX_BYTES}
               AND (${sourceDirectExtSql})
               AND EXISTS (
                 SELECT 1 FROM revision_artifacts source_metadata
                  WHERE source_metadata.revision_id = a.current_revision_id
                    AND source_metadata.kind = 'extracted_metadata'
                    AND source_metadata.status = 'ready'
                    AND source_metadata.invalidated_at IS NULL
                    AND source_metadata.width > 0
                    AND source_metadata.height > 0
                    AND source_metadata.width <= ${SOURCE_DIRECT_MAX_LONG_EDGE_PX}
                    AND source_metadata.height <= ${SOURCE_DIRECT_MAX_LONG_EDGE_PX}
                    AND source_metadata.width * source_metadata.height <= ${SOURCE_DIRECT_MAX_PIXELS}
               )
             )`
      : '';
    const paletteOrderBySql = selectedIds.length > 0 ? '' : 'ORDER BY a.relative_file_path';
    const rows = openLibrary.connection.prepare(
      `SELECT a.asset_id, a.current_revision_id, a.relative_file_path,
              source_revision.byte_size AS source_byte_size
              ${hasSourceDimensions ? `,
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
                LIMIT 1) AS source_height` : ', NULL AS source_width, NULL AS source_height'}
         FROM assets a
         JOIN revisions source_revision
           ON source_revision.revision_id = a.current_revision_id
        WHERE a.deleted_at IS NULL
          AND a.availability = 'available'
          AND a.current_revision_id IS NOT NULL
          ${paletteIgnoreSql}
          ${selectedSql}
          AND (${paletteExtSql})
          AND (
            EXISTS (
              SELECT 1 FROM revision_artifacts source
               WHERE source.revision_id = a.current_revision_id
                 AND source.kind IN ('thumbnail', 'video_poster')
                 AND source.status = 'ready'
                 AND source.invalidated_at IS NULL
            )${sourceDirectSql}
          )
          AND NOT EXISTS (
            SELECT 1 FROM revision_artifacts palette
             WHERE palette.revision_id = a.current_revision_id
               AND palette.kind = 'extracted_palette'
               AND palette.status IN ('ready', 'failed')
               AND palette.invalidated_at IS NULL
          )
          AND NOT EXISTS (
            SELECT 1 FROM jobs job
             WHERE job.asset_id = a.asset_id
               AND job.revision_id = a.current_revision_id
               AND job.kind = 'extract_palette'
               AND job.status IN ('queued', 'running', 'paused')
          )
        ${paletteOrderBySql}
        LIMIT ?`,
    ).all(
      ...selectedIds,
      ...paletteExtParams,
      ...(hasSourceDimensions ? sourceDirectExtParams : []),
      limit,
    ) as Array<{
      asset_id: string;
      current_revision_id: string;
      relative_file_path: string;
      source_byte_size: number;
      source_width: number | null;
      source_height: number | null;
    }>;
    let enqueued = 0;
    for (const row of rows) {
      if (this.enqueuePaletteJob(
        openLibrary,
        row.asset_id,
        row.current_revision_id,
        options.priority ?? -10,
      )) enqueued += 1;
    }
    return enqueued;
  },

  /**
   * Invalidate ready artifacts whose files are missing under `.serpent/artifacts`.
   * Used after import/open when an older export omitted the artifacts tree while
   * the DB still recorded status=ready (Serpent-pxd).
   */
    async reconcileMissingArtifactFiles(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    yieldTurn?: () => Promise<void>,
    onMissingPrimaryArtifacts?: (assetIds: string[]) => void,
  ): Promise<number> {
    // Serpent-verg.2 — lenient open (0031 §1): libraries predating
    // revision_artifacts.status skip this recovery step instead of failing
    // to open.
    if (!columnsFor(openLibrary.connection, 'revision_artifacts').has('status')) {
      return 0;
    }
    const artifactsDir = this.artifactsDir(openLibrary);
    let artifactsRoot: string;
    try {
      const rootEntry = lstatSync(artifactsDir);
      if (!rootEntry.isDirectory() || rootEntry.isSymbolicLink()) return 0;
      artifactsRoot = realpathSync(artifactsDir);
    } catch {
      return 0;
    }

    const rows = openLibrary.connection
      .prepare(
        `SELECT ra.artifact_id, ra.file_path, ra.kind, a.asset_id
           FROM revision_artifacts ra
           JOIN assets a ON a.current_revision_id = ra.revision_id
          WHERE ra.status = 'ready'
            AND ra.invalidated_at IS NULL
            AND a.deleted_at IS NULL
            AND ${this.explicitIgnoreSql(openLibrary.connection, 'a')}`,
      )
      .all() as Array<{
        artifact_id: string;
        file_path: string;
        kind: string;
        asset_id: string;
      }>;
    if (rows.length === 0) return 0;

    const now = new Date().toISOString();

    // The artifacts directory is flat (artifact_id + extension written by the
    // generators), so one directory listing replaces per-file lstat+realpath.
    // On SMB/NAS each lstat is a network round trip (~10ms measured), which
    // made this sweep cost minutes of pure latency on a 20k-artifact store;
    // a single readdir costs one directory enumeration regardless of how the
    // entries are checked afterwards. A symlinked or subdirectory entry is
    // never treated as present, matching the old containment rules.
    // Serpent-4bdd26 现场教训（用户 NAS 库打开 5 分钟）：21k 条目的 readdirSync
    // 是一次 ~21 秒的同步调用，期间 Worker 事件循环完全停摆——所有并发请求
    // 撞上 15s 超时。改为 opendir 异步流式构建集合，让事件循环持续可响应。
    // Serpent-2cc492 补充实测（真实 NAS 生产库）：即便纯异步，21,508 条目的
    // 目录枚举本身也要 ~16.5s——SMB 目录元数据是海量小往返。因此：
    // ① names-only readdir（Dirent 类型判定在本目录全是常规文件的扁平结构里
    //    没有额外价值；路径逃逸防护仍由 artifactFilePresent 的 containment
    //    检查承担；同名符号链接/子目录被当作存在的代价只是少触发一次重建，
    //    可接受）；
    // ② 枚举循环每 4k 条让步一次事件循环——配合链尾调度 + startup gate，
    //    交互请求到达时永远不需要等待整个枚举完成。
    let presentArtifactPaths: Set<string>;
    try {
      presentArtifactPaths = new Set();
      const dir = await opendirAsync(artifactsRoot);
      try {
        let sinceYield = 0;
        for (;;) {
          const entry = await dir.read();
          if (entry === null) break;
          if (entry.name.startsWith('.')) continue;
          presentArtifactPaths.add(entry.name);
          if (++sinceYield >= 4_096 && yieldTurn) {
            sinceYield = 0;
            await yieldTurn();
          }
        }
      } finally {
        await dir.close();
      }
    } catch {
      return 0;
    }
    const artifactFilePresent = (filePath: string): boolean => {
      // Same containment rules as getArtifactAbsolutePath — escape / symlink → treat missing.
      const targetPath = path.resolve(artifactsRoot, ...filePath.split('/'));
      const relation = path.relative(artifactsRoot, targetPath);
      if (
        relation === '' ||
        relation.startsWith(`..${path.sep}`) ||
        path.isAbsolute(relation)
      ) {
        return false;
      }
      return presentArtifactPaths.has(targetPath.slice(artifactsRoot.length + path.sep.length));
    };

    // Serpent-tumv: sweep in batches and yield between batches so a large
    // artifact store does not stall the Worker event loop for seconds.
    // Serpent-4bdd26: each batch is one multi-row UPDATE instead of a
    // per-row transaction. Network libraries run under a rollback journal,
    // where any open write blocks concurrent reads — collapsing 400
    // statements into one keeps that write window (and the user-visible
    // stall it can cause on SMB) as short as possible.
    const batchSize = 400;
    let invalidated = 0;
    for (let offset = 0; offset < rows.length; offset += batchSize) {
      const missingRows = rows
        .slice(offset, offset + batchSize)
        .filter((row) => !artifactFilePresent(row.file_path));
      const missingIds = missingRows.map((row) => row.artifact_id);
      if (missingIds.length > 0) {
        const changed = openLibrary.connection.prepare(
          `UPDATE revision_artifacts
              SET invalidated_at = ?
            WHERE artifact_id IN (${sqliteInPlaceholders(missingIds)})
              AND invalidated_at IS NULL`,
        ).run(now, ...missingIds).changes;
        invalidated += changed;
        const missingPrimaryAssetIds = [...new Set(
          missingRows
            .filter((row) => row.kind === 'thumbnail' || row.kind === 'video_poster')
            .map((row) => row.asset_id),
        )];
        if (changed > 0 && missingPrimaryAssetIds.length > 0) {
          try {
            onMissingPrimaryArtifacts?.(missingPrimaryAssetIds);
          } catch (error) {
            this.diagnose('artifact.missing-primary-queue-notify', error, {
              libraryId: openLibrary.summary.libraryId,
              affectedAssetCount: missingPrimaryAssetIds.length,
            });
          }
        }
      }
      if (yieldTurn && offset + batchSize < rows.length) {
        await yieldTurn();
      }
    }
    return invalidated;
  },

  /**
   * Remove old artifact files left behind by a crash after a DB replacement
   * commit but before the best-effort unlink. Only the flat artifacts root is
   * scanned, only paths older than the grace period are eligible, and every
   * non-temporary file still referenced by an active artifact row is retained.
   */
    async reconcileOrphanArtifactFiles(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    yieldTurn?: () => Promise<void>,
  ): Promise<number> {
    let artifactsRoot: string;
    try {
      const artifactsDir = this.artifactsDir(openLibrary);
      const rootEntry = lstatSync(artifactsDir);
      if (!rootEntry.isDirectory() || rootEntry.isSymbolicLink()) return 0;
      artifactsRoot = realpathSync(artifactsDir);
    } catch {
      return 0;
    }

    const referencedPaths = new Set<string>();
    const rows = openLibrary.connection
      .prepare(
        `SELECT file_path
           FROM revision_artifacts
          WHERE file_path IS NOT NULL
            AND invalidated_at IS NULL`,
      )
      .all() as Array<{ file_path: string }>;
    for (const row of rows) {
      const targetPath = path.resolve(artifactsRoot, ...row.file_path.split('/'));
      const relation = path.relative(artifactsRoot, targetPath);
      if (
        relation === ''
        || relation.startsWith(`..${path.sep}`)
        || path.isAbsolute(relation)
      ) continue;
      referencedPaths.add(targetPath);
    }

    let removed = 0;
    let scanned = 0;
    let enumerated = 0;
    let probed = 0;
    let skippedReferenced = 0;
    const scanStartedAt = performance.now();
    const now = Date.now();
    const directory = await opendirAsync(artifactsRoot);
    try {
      for (;;) {
        const entry = await directory.read();
        if (entry === null) break;
        enumerated += 1;
        // Only normalization owns this exact legacy staging name. Other
        // temporary names may belong to operation recovery or another writer.
        if (entry.name.startsWith('.') || (entry.name.endsWith('.tmp') && !NORMALIZATION_TEMP_NAME.test(entry.name))) continue;
        const candidatePath = path.join(artifactsRoot, entry.name);
        // Serpent-26f22b: consult the reference set *before* the filesystem.
        // This directory holds tens of thousands of artifacts and nearly every
        // one is still referenced, so probing first spent the whole scan on
        // paths the database already accounted for (measured on a 44k-asset
        // library: 17.2 s of `artifact-orphan-cleanup` per open).
        if (referencedPaths.has(candidatePath)) {
          skippedReferenced += 1;
          continue;
        }
        let entryStat: Awaited<ReturnType<typeof lstatAsync>>;
        try {
          probed += 1;
          entryStat = await lstatAsync(candidatePath);
        } catch {
          continue;
        }
        if (
          !entryStat.isFile()
          || entryStat.isSymbolicLink()
          || now - entryStat.mtimeMs < ORPHAN_ARTIFACT_GRACE_MS
        ) continue;
        try {
          await rmAsync(candidatePath, { force: true });
          removed += 1;
        } catch (error) {
          this.diagnose('artifact.orphan-cleanup', error, {
            libraryId: openLibrary.summary.libraryId,
            fileName: entry.name,
          });
        }
        scanned += 1;
        if (yieldTurn && scanned % 256 === 0) await yieldTurn();
      }
    } finally {
      await directory.close();
    }
    // Stage metrics for the reconciliation perf ticket: enumeration, probes,
    // candidates excluded by reference and actual removals are separate numbers.
    if (process.env.SERPENT_REFRESH_STAGE_LOG === '1') {
      console.error(JSON.stringify({
        scope: 'open.reconciliation.stage',
        libraryId: openLibrary.summary.libraryId,
        stage: 'artifact-orphan-scan',
        enumerated,
        probed,
        skippedReferenced,
        referencedPaths: referencedPaths.size,
        candidates: removed,
        durationMs: Math.round((performance.now() - scanStartedAt) * 100) / 100,
      }));
    }
    return removed;
  },
};
