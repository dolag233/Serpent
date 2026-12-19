import { FFMPEG_METADATA_GENERATOR, MEDIA_JOB_KINDS, MEDIA_JOB_LEASE_DURATION_MS, MEDIA_RESOURCE_RETRY_DELAY_MS, safeMediaJobErrorDetail } from '../infra/media-and-url-utils';
import { columnsFor, hasTable } from '../../lenient-columns';
import { isSourceDirectPreview, isSourceDirectPreviewCandidate, SOURCE_DIRECT_IMAGE_EXTENSIONS, SOURCE_DIRECT_MAX_BYTES, SOURCE_DIRECT_MAX_LONG_EDGE_PX, SOURCE_DIRECT_MAX_PIXELS } from '../../../shared/preview-policy';
import {
  CUSTOM_ASSET_COVER_GENERATOR_VERSION,
  IMPORTED_THUMBNAIL_NORMALIZATION_JOB,
} from '../../imported-thumbnail-policy';
import { workerMediaDecodeConcurrency, workerMediaDecodeWaveSize, workerMediaInteractiveDecodeConcurrency } from '../../media-concurrency';
import { LibraryServiceState } from '../service-core';
import { admitArtifactJob, type ArtifactJobKind, artifactKindForJob, EXPLICIT_PROXY_FALLBACK_MARKER } from '../../artifact-policy';
import { IMAGE_EXTENSIONS } from '../../../shared/media-formats';
import { shouldFallbackViewportClaimToPersistentQueue, uniqueAssetIdsInOrder, VIEWPORT_CLAIM_ID_LIMIT, viewportClaimRankOrderSql } from '../../../shared/viewport-priority';
import { asMediaResourceExhaustedError, MEDIA_RESOURCE_EXHAUSTED_ERROR_CODE, mediaResourceGuard } from '../../media-resource-guard';
import { logMediaQueueEvent, yieldBetweenMediaClaims } from '../infra/process-and-fs-runtime';
import { sqliteInPlaceholders } from '../../sqlite-in';
import { type LibraryJobLease, LibraryWriteCoordinatorError } from '../../library-write-coordinator';
import path from 'node:path';
import { resolveSourceDirectRoute } from '../../../shared/asset-preview';
import { isStaleMediaRevisionError, type MediaJobKind, type MediaQueueWakeRef, type ModelThumbnailRenderer, type ModelThumbnailRendererInput, type ModelThumbnailRenderOutcome, type SecondaryMediaJobKind } from '../infra/domain-models-and-errors';
import { WakeableWorkerPool } from '../../wakeable-worker-pool';
import { readCatalogThumbnailArtifacts } from '../../catalog-read';
import type { LibraryServiceHost } from '../service-host';

export interface ThumbnailQueueProcessorPublic {
  processThumbnailQueue(libraryId: string, options?: {
      maxJobs?: number;
      /** Restrict a pump to one media lane; omitted preserves full-queue behavior. */
      jobKinds?: readonly MediaJobKind[];
      /** Current viewport image cards may use the bounded interactive lane. */
      interactive?: boolean;
      /** An explicit pump consumes only durable grants, never ordinary backlog. */
      origin?: 'automatic' | 'explicit';
      /**
       * Mutable claim scope updated by the Worker when a newer visible window
       * arrives while this queue is awaiting native media work. Array order
       * carries the latest viewport rank, even when its members do not change.
       * Undefined keeps the original queue-wide scope.
       */
      claimAssetIdsRef?: { current: readonly string[] | undefined };
      /** Reuse free automatic queue workers for a newer visible window. */
      wakeRef?: MediaQueueWakeRef;
      /**
       * Restrict a visible-window pump to the latest viewport asset ids.
       * Background pumps omit this so overlay `IN (...)` can fall back to the
       * persistent queue once those ids have no queued work.
       */
      assetIds?: readonly string[];
      /** Serpent-4bdd26 收编：Stop claiming more jobs when a newer queue scene supersedes this pump. */
      signal?: AbortSignal;
      onResult?: (result: {
        assetId: string;
        artifactId?: string;
        errorCode?: string;
        width?: number;
        height?: number;
        durationMs?: number;
        revisionId?: string;
        previewKind?: 'source' | null;
        previewRevisionId?: string | null;
      }) => void;
      /** Fired once a durable visual input is ready for automatic AI. */
      onAiInputReady?: (event: { assetId: string; artifactId: string }) => void;
      /** Notify the renderer when a secondary artifact changes Inspector data. */
      onDerivedReady?: (event: {
        assetId: string;
        kind: SecondaryMediaJobKind;
        width?: number;
        height?: number;
        durationMs?: number;
        revisionId?: string;
        previewKind?: 'source' | null;
        previewRevisionId?: string | null;
      }) => void;
      pluginMediaProvider?: (input: {
        assetId: string;
        signal: AbortSignal;
        asset?: {
          assetId: string;
          displayName: string;
          relativeFilePath: string;
          currentRevisionId: string;
        };
      }) => Promise<string | null>;
      /** Slice E: offscreen renderer for model assets (null keeps the legacy no-op). */
      modelThumbnailRenderer?: ModelThumbnailRenderer;
      /** Serpent-6w40: renders the AI four-view sheet via the offscreen page. */
      modelAiViewsRenderer?: (
        input: ModelThumbnailRendererInput,
      ) => Promise<ModelThumbnailRenderOutcome>;
    }): Promise<number>;
  setShowMissingLinkedFiles(show: boolean): void;
}

export interface ThumbnailQueueProcessorInternal {
  thumbnailArtifactMap(libraryId: string, assetIds: string[]): Map<string, {
    status: 'ready' | 'pending' | 'failed' | null;
    artifactId: string | null;
    width: number | null;
    height: number | null;
    durationMs: number | null;
    hasCustomCover?: boolean;
    isLivePhoto?: boolean;
  }>;
  thumbnailStatusMap(libraryId: string, assetIds: string[]): Map<string, 'ready' | 'pending' | 'failed' | null>;
}

export const thumbnailQueueProcessorDomain: ThumbnailQueueProcessorPublic & ThumbnailQueueProcessorInternal & ThisType<LibraryServiceHost> = {
  /**
   * Process a bounded wave of media jobs. Returns the number of jobs processed
   * (success + failure + an in-flight pause/cancel).
   */
    async processThumbnailQueue(this: LibraryServiceHost, 
    libraryId: string,
    options: {
      maxJobs?: number;
      /** Restrict a pump to one media lane; omitted preserves full-queue behavior. */
      jobKinds?: readonly MediaJobKind[];
      /** Current viewport image cards may use the bounded interactive lane. */
      interactive?: boolean;
      /** An explicit pump consumes only durable grants, never ordinary backlog. */
      origin?: 'automatic' | 'explicit';
      /**
       * Mutable claim scope updated by the Worker when a newer visible window
       * arrives while this queue is awaiting native media work. Array order
       * carries the latest viewport rank, even when its members do not change.
       * Undefined keeps the original queue-wide scope.
       */
      claimAssetIdsRef?: { current: readonly string[] | undefined };
      /** Reuse free automatic queue workers for a newer visible window. */
      wakeRef?: MediaQueueWakeRef;
      /**
       * Restrict a visible-window pump to the latest viewport asset ids.
       * Background pumps omit this so overlay `IN (...)` can fall back to the
       * persistent queue once those ids have no queued work.
       */
      assetIds?: readonly string[];
      /** Serpent-4bdd26 收编：Stop claiming more jobs when a newer queue scene supersedes this pump. */
      signal?: AbortSignal;
      onResult?: (result: {
        assetId: string;
        artifactId?: string;
        errorCode?: string;
        width?: number;
        height?: number;
        durationMs?: number;
        revisionId?: string;
        previewKind?: 'source' | null;
        previewRevisionId?: string | null;
      }) => void;
      /** Fired once a durable visual input is ready for automatic AI. */
      onAiInputReady?: (event: { assetId: string; artifactId: string }) => void;
      /** Notify the renderer when a secondary artifact changes Inspector data. */
      onDerivedReady?: (event: {
        assetId: string;
        kind: SecondaryMediaJobKind;
        width?: number;
        height?: number;
        durationMs?: number;
        revisionId?: string;
        previewKind?: 'source' | null;
        previewRevisionId?: string | null;
      }) => void;
      pluginMediaProvider?: (input: {
        assetId: string;
        signal: AbortSignal;
        asset?: {
          assetId: string;
          displayName: string;
          relativeFilePath: string;
          currentRevisionId: string;
        };
      }) => Promise<string | null>;
      /** Slice E: offscreen renderer for model assets (null keeps the legacy no-op). */
      modelThumbnailRenderer?: ModelThumbnailRenderer;
      /** Serpent-6w40: renders the AI four-view sheet via the offscreen page. */
      modelAiViewsRenderer?: (
        input: ModelThumbnailRendererInput,
      ) => Promise<ModelThumbnailRenderOutcome>;
    } = {},
  ): Promise<number> {
    if (options.modelAiViewsRenderer) {
      this.modelAiViewsRenderer = options.modelAiViewsRenderer;
    }
    const openLibrary = this.requireOpenLibrary(libraryId);
    const mediaControl = this.mediaQueueControl(openLibrary);
    if (!mediaControl.isPaused()) {
      this.cancelQueuedHiddenSequenceMemberJobs(openLibrary);
      this.repairUndisplayablePngThumbnails(openLibrary);
    }
    const pauseClaimSql = mediaControl.supported
      ? `AND (jobs.media_admission_origin = 'explicit'
          OR (SELECT media_queue_paused FROM library WHERE library_id = ?) = 0)` : '';
    const explicitClaimSql = mediaControl.supported && options.origin === 'explicit'
      ? "AND jobs.media_admission_origin = 'explicit'" : '';
    const jobKinds = options.jobKinds ?? MEDIA_JOB_KINDS;
    if (jobKinds.length === 0) return 0;
    if (options.signal?.aborted) return 0;
    const processArtifactColumns = columnsFor(openLibrary.connection, 'revision_artifacts');
    const claimSourceDimensionColumns = processArtifactColumns.has('width') && processArtifactColumns.has('height')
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
    const pumpAssetIds = options.assetIds === undefined
      ? undefined
      : [...new Set(options.assetIds)].slice(0, 100);
    const buildAssetClause = (assetIds: readonly string[] | undefined): string => assetIds === undefined
      ? ''
      : assetIds.length === 0
        ? 'AND 1 = 0'
        : `AND asset_id IN (${assetIds.map(() => '?').join(',')})`;
    const assetClause = buildAssetClause(pumpAssetIds);
    // Primary previews must not be held behind a secondary FFmpeg derivative
    // for the same revision. This matters even with a single FFmpeg decoder
    // slot: a proxy claimed first can hold that slot while the poster waits
    // forever for a user-visible result (the proxy may be waiting on an
    // encoder or a slow source). Metadata jobs are intentionally excluded:
    // either they or poster jobs may start a revision-scoped full ffprobe and
    // share the result without waiting for the other durable job. The
    // claim-time guard also covers the second queue
    // worker, which could otherwise see the primary as `running` and still
    // claim the secondary job concurrently. A proxy-only pump keeps its
    // explicit playback request independent of this browse-lane preference.
    const primaryPreviewKinds = new Set<MediaJobKind>([
      'generate_thumbnail',
      'generate_video_poster',
    ]);
    const secondaryFfmpegKinds = [
      'generate_contact_sheet',
      'generate_webm_proxy',
      'generate_audio_proxy',
    ] as const;
    const pendingSecondaryFfmpegJob = openLibrary.connection.prepare(
      `SELECT 1
         FROM jobs
        WHERE library_id = ?
          AND asset_id = ?
          AND revision_id = ?
          AND kind IN (${secondaryFfmpegKinds.map(() => '?').join(',')})
          AND status IN ('queued', 'running', 'paused')
        LIMIT 1`,
    );
    // A primary preview completing during this bounded wave must not
    // immediately unlock a proxy/contact-sheet job and consume the same
    // wave's remaining budget. Besides preserving the wave contract, this
    // keeps a newly visible page from turning one primary result into a
    // secondary FFmpeg chain before the next scheduling boundary. Jobs that
    // were already succeeded before this wave remain eligible; only a primary
    // row whose terminal update happened after the wave began is deferred.
    const waveStartedAtIso = new Date().toISOString();
    const deferSecondaryAfterPrimarySql = options.maxJobs !== undefined
      && jobKinds.some((kind) => primaryPreviewKinds.has(kind))
      ? `
          AND NOT (
            jobs.kind IN (${secondaryFfmpegKinds.map((kind) => `'${kind}'`).join(', ')})
            AND EXISTS (
              SELECT 1
                FROM jobs completed_primary
               WHERE completed_primary.library_id = jobs.library_id
                 AND completed_primary.asset_id = jobs.asset_id
                 AND completed_primary.revision_id = jobs.revision_id
                 AND completed_primary.kind IN ('generate_thumbnail', 'generate_video_poster')
                 AND completed_primary.status = 'succeeded'
                 AND completed_primary.updated_at >= ?
            )
          )`
      : '';
    const primaryPreviewClaimGuard = jobKinds.some((kind) => primaryPreviewKinds.has(kind))
      ? `
          AND (
            jobs.kind IN ('generate_thumbnail', 'generate_video_poster')
            OR jobs.kind NOT IN (${secondaryFfmpegKinds.map((kind) => `'${kind}'`).join(', ')})
            OR NOT EXISTS (
              SELECT 1
                FROM jobs primary_job
               WHERE primary_job.library_id = jobs.library_id
                 AND primary_job.asset_id = jobs.asset_id
                 AND primary_job.revision_id = jobs.revision_id
                 AND primary_job.kind IN ('generate_thumbnail', 'generate_video_poster')
                 AND primary_job.status IN ('queued', 'running', 'paused')
            )
          )`
      : '';

    // Existing libraries can contain durable thumbnail rows created before
    // the source-direct admission policy was introduced. Claim-time guards
    // keep those rows safe. An explicit visible/reconciliation asset scope
    // can additionally prune its queued rows before native work starts; a
    // queue-wide pre-scan is deliberately avoided because LIMIT would not
    // bound the JOIN work over a large history.
    if (jobKinds.some((kind) => primaryPreviewKinds.has(kind))) {
      const now = new Date().toISOString();
      const sourceDirectExtensionSql = SOURCE_DIRECT_IMAGE_EXTENSIONS
        .map((extension) => `LOWER(source_asset.relative_file_path) LIKE '%${extension}'`)
        .join(' OR ');
      if (
        pumpAssetIds !== undefined
        && processArtifactColumns.has('width')
        && processArtifactColumns.has('height')
      ) {
        const sourceDirectRows = pumpAssetIds.length === 0
          ? []
          : openLibrary.connection
          .prepare(
            `SELECT jobs.asset_id, jobs.revision_id, source_metadata.width, source_metadata.height
               FROM jobs
               JOIN assets source_asset
                 ON source_asset.asset_id = jobs.asset_id
                AND source_asset.current_revision_id = jobs.revision_id
               JOIN revisions source_revision
                 ON source_revision.revision_id = jobs.revision_id
               JOIN revision_artifacts source_metadata
                 ON source_metadata.revision_id = jobs.revision_id
                AND source_metadata.kind = 'extracted_metadata'
                AND source_metadata.status = 'ready'
                AND source_metadata.invalidated_at IS NULL
                AND source_metadata.width > 0
                AND source_metadata.height > 0
                AND source_metadata.width <= ${SOURCE_DIRECT_MAX_LONG_EDGE_PX}
                AND source_metadata.height <= ${SOURCE_DIRECT_MAX_LONG_EDGE_PX}
                AND source_metadata.width * source_metadata.height <= ${SOURCE_DIRECT_MAX_PIXELS}
              WHERE jobs.library_id = ?
                AND jobs.status = 'queued'
                AND jobs.kind = 'generate_thumbnail'
                AND COALESCE(jobs.error_code, '') <> '${IMPORTED_THUMBNAIL_NORMALIZATION_JOB}'
                AND jobs.asset_id IN (${pumpAssetIds.map(() => '?').join(',')})
                AND source_asset.deleted_at IS NULL
                AND source_asset.availability = 'available'
                AND source_revision.byte_size BETWEEN 1 AND ${SOURCE_DIRECT_MAX_BYTES}
                AND (${sourceDirectExtensionSql})`,
          )
          .all(libraryId, ...pumpAssetIds) as Array<{
            asset_id: string;
            revision_id: string;
            width: number;
            height: number;
          }>;
        openLibrary.connection
          .prepare(
            `UPDATE jobs
                SET status = 'cancelled', error_code = 'SOURCE_DIRECT', updated_at = ?
              WHERE library_id = ?
                AND status = 'queued'
                AND kind = 'generate_thumbnail'
                AND COALESCE(error_code, '') <> '${IMPORTED_THUMBNAIL_NORMALIZATION_JOB}'
                ${assetClause}
                AND EXISTS (
                  SELECT 1
                    FROM assets source_asset
                    JOIN revisions source_revision
                      ON source_revision.revision_id = source_asset.current_revision_id
                   WHERE source_asset.asset_id = jobs.asset_id
                     AND source_asset.current_revision_id = jobs.revision_id
                     AND source_asset.deleted_at IS NULL
                     AND source_asset.availability = 'available'
                     AND source_revision.byte_size > 0
                     AND source_revision.byte_size <= ${SOURCE_DIRECT_MAX_BYTES}
                     AND (${sourceDirectExtensionSql})
                     AND EXISTS (
                       SELECT 1
                         FROM revision_artifacts source_metadata
                        WHERE source_metadata.revision_id = jobs.revision_id
                          AND source_metadata.kind = 'extracted_metadata'
                          AND source_metadata.status = 'ready'
                          AND source_metadata.invalidated_at IS NULL
                          AND source_metadata.width > 0
                          AND source_metadata.height > 0
                          AND source_metadata.width <= ${SOURCE_DIRECT_MAX_LONG_EDGE_PX}
                          AND source_metadata.height <= ${SOURCE_DIRECT_MAX_LONG_EDGE_PX}
                          AND source_metadata.width * source_metadata.height <= ${SOURCE_DIRECT_MAX_PIXELS}
                     )
                )`,
          )
          .run(now, libraryId, ...(pumpAssetIds ?? []));
        for (const row of sourceDirectRows) {
          options.onResult?.({
            assetId: row.asset_id,
            errorCode: 'SOURCE_DIRECT',
            width: row.width,
            height: row.height,
            revisionId: row.revision_id,
            previewKind: 'source',
            previewRevisionId: row.revision_id,
          });
        }
      }
      // Use the same media-aware policy as claim-time admission for both
      // thumbnail and video-poster jobs. `generate_thumbnail` produces
      // `video_poster` for videos; ready rows also need the current revision,
      // a live artifact row, and a generator family that is still current.
      // Imported normalization jobs, failed rows, and running jobs are left
      // to their existing paths.
      const readyArtifactJobKinds: ArtifactJobKind[] = [
        ...(jobKinds.includes('generate_thumbnail') ? ['generate_thumbnail' as const] : []),
        ...(jobKinds.includes('generate_video_poster') ? ['generate_video_poster' as const] : []),
      ];
      if (readyArtifactJobKinds.length > 0 && pumpAssetIds !== undefined) {
        // Claim pruning is intentionally limited to an explicit asset scope.
        // A queue-wide JOIN over a large history would still scan/sort that
        // history before LIMIT can help. The normal unscoped claim below is
        // already bounded by maxJobs and re-checks the same artifact policy
        // before decoder admission, so it converges ready rows one at a time
        // without a repeated queue-wide prune scan.
        const readyArtifactCandidateLimit = Math.max(
          1,
          Math.min(100, Math.trunc(options.maxJobs ?? workerMediaDecodeWaveSize())),
        );
        const readyArtifactJobs = openLibrary.connection
          .prepare(
            `SELECT jobs.job_id, jobs.kind AS job_kind,
                    ready_asset.relative_file_path, ready_artifact.kind AS artifact_kind,
                    ready_artifact.generator_version,
                    jobs.priority, jobs.created_at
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
                AND jobs.kind IN (${readyArtifactJobKinds.map(() => '?').join(',')})
                AND COALESCE(jobs.error_code, '') <> '${IMPORTED_THUMBNAIL_NORMALIZATION_JOB}'
                ${pumpAssetIds === undefined
                  ? ''
                  : pumpAssetIds.length === 0
                    ? 'AND 1 = 0'
                    : `AND jobs.asset_id IN (${pumpAssetIds.map(() => '?').join(',')})`}
              ORDER BY jobs.priority DESC, jobs.created_at, jobs.job_id
              LIMIT ?`,
          )
          .all(
            libraryId,
            ...readyArtifactJobKinds,
            ...(pumpAssetIds ?? []),
            readyArtifactCandidateLimit,
          ) as Array<{
            job_id: string;
            job_kind: string;
            relative_file_path: string;
            artifact_kind: string;
            generator_version: string;
            priority: number;
            created_at: string;
          }>;
        const readyCurrentJobIds = [...new Set(
          readyArtifactJobs
            .filter((row) => {
              const mediaType = LibraryServiceState.detectMediaType(row.relative_file_path);
              const artifactKind = artifactKindForJob(
                row.job_kind as ArtifactJobKind,
                mediaType,
              );
              return artifactKind === row.artifact_kind
                && (row.artifact_kind === 'thumbnail' || row.artifact_kind === 'video_poster')
                && this.primaryArtifactGeneratorIsCurrent(
                  row.relative_file_path,
                  row.artifact_kind,
                  row.generator_version,
                );
            })
            .map((row) => row.job_id),
        )];
        if (readyCurrentJobIds.length > 0) {
          openLibrary.connection.transaction(() => {
            for (let offset = 0; offset < readyCurrentJobIds.length; offset += 500) {
              const batch = readyCurrentJobIds.slice(offset, offset + 500);
              openLibrary.connection
                .prepare(
                  `UPDATE jobs
                      SET status = 'cancelled', error_code = 'ARTIFACT_READY', updated_at = ?
                    WHERE library_id = ?
                      AND status = 'queued'
                      AND job_id IN (${batch.map(() => '?').join(',')})`,
                )
                .run(now, libraryId, ...batch);
            }
          })();
        }
      }
    }
    // The visible wave is a latency budget, not a general FIFO pump. Video
    // posters share the primary job kind with images, but their FFmpeg path
    // is deliberately single-flight and can take materially longer. If a
    // video happens to be older than an image in the same viewport, claiming
    // it first consumes one of the interactive workers without improving the
    // image-card gate. Keep image jobs ahead of other primary media only for
    // the visible wave; background/import ordering remains unchanged.
    let interactiveMode = options.interactive === true;
    const interactiveImageFirstOrder = `CASE WHEN jobs.kind = 'generate_thumbnail' AND EXISTS (
             SELECT 1
               FROM assets visible_asset
              WHERE visible_asset.asset_id = jobs.asset_id
                AND (${IMAGE_EXTENSIONS
                  .map((extension) => `LOWER(visible_asset.relative_file_path) LIKE '%${extension}'`)
                  .join(' OR ')})
           ) THEN 1 ELSE 0 END DESC, `;
    // Imported previews are already ready copies. Their low-priority
    // normalization must never consume a visible-wave slot just because the
    // visible asset has no missing primary job; leave it to the background
    // queue after the interaction window yields.
    const interactiveImportedNormalizationGuard = `AND NOT (
          jobs.kind = 'generate_thumbnail'
          AND COALESCE(jobs.error_code, '') = '${IMPORTED_THUMBNAIL_NORMALIZATION_JOB}'
        )`;
    const hiddenSequenceClaimGuard = hasTable(openLibrary.connection, 'asset_sequence_frames')
      ? `AND NOT EXISTS (
            SELECT 1
              FROM asset_sequence_frames hidden_sequence_frame
             WHERE hidden_sequence_frame.asset_id = jobs.asset_id
               AND hidden_sequence_frame.position > 0
          )`
      : '';
    const nextJobQuery = (claimAssetIds: readonly string[] | undefined) => {
      const rankOrder = viewportClaimRankOrderSql(claimAssetIds);
      return openLibrary.connection.prepare(
      `SELECT job_id, asset_id, revision_id, kind, priority, attempt_count, error_code
         FROM jobs
        WHERE library_id = ?
          AND kind IN (${jobKinds.map(() => '?').join(',')})
          AND status = 'queued'
          ${pauseClaimSql}
          ${explicitClaimSql}
          ${buildAssetClause(claimAssetIds)}
          ${primaryPreviewClaimGuard}
          ${interactiveMode ? interactiveImportedNormalizationGuard : ''}
          ${hiddenSequenceClaimGuard}
          ${deferSecondaryAfterPrimarySql}
          AND (
            error_code IS NULL
            OR error_code NOT IN ('JOB_LEASE_LOST', '${MEDIA_RESOURCE_EXHAUSTED_ERROR_CODE}')
            OR updated_at <= ?
          )
        ORDER BY ${interactiveMode ? interactiveImageFirstOrder : ''}${rankOrder.sql}priority DESC, created_at
        LIMIT 1`,
    );
    };
    const normalizedClaimAssetIds = (assetIds: readonly string[] | undefined): string[] | undefined =>
      assetIds === undefined ? undefined : uniqueAssetIdsInOrder(assetIds, VIEWPORT_CLAIM_ID_LIMIT);
    const claimAssetIdsKey = (assetIds: readonly string[] | undefined): string | undefined =>
      assetIds === undefined ? undefined : assetIds.join('\u0000');
    let nextJobAssetIds: readonly string[] | undefined = pumpAssetIds;
    let nextJobAssetKey = claimAssetIdsKey(nextJobAssetIds);
    let nextJob = nextJobQuery(nextJobAssetIds);
    const executeClaimQuery = (): unknown => {
      const rankOrder = viewportClaimRankOrderSql(nextJobAssetIds);
      return nextJob.get(
        libraryId,
        ...jobKinds,
        ...(mediaControl.supported ? [libraryId] : []),
        ...(nextJobAssetIds ?? []),
        ...(deferSecondaryAfterPrimarySql === '' ? [] : [waveStartedAtIso]),
        new Date(Date.now() - MEDIA_RESOURCE_RETRY_DELAY_MS).toISOString(),
        ...rankOrder.params,
      );
    };
    const adoptClaimAssetIds = (assetIds: readonly string[] | undefined): void => {
      // IN placeholders and CASE rank slots depend only on the count. A new
      // viewport can reorder the same candidates; refresh its parameters
      // without recompiling an identical statement on each rank change.
      if (assetIds?.length !== nextJobAssetIds?.length) {
        nextJob = nextJobQuery(assetIds);
      }
      nextJobAssetIds = assetIds;
      nextJobAssetKey = claimAssetIdsKey(assetIds);
    };
    const claimNextJob = (): unknown => {
      const requestedAssetIds = options.claimAssetIdsRef?.current ?? pumpAssetIds;
      const currentAssetIds = normalizedClaimAssetIds(requestedAssetIds);
      const currentAssetKey = claimAssetIdsKey(currentAssetIds);
      if (currentAssetKey !== nextJobAssetKey) {
        adoptClaimAssetIds(currentAssetIds);
      }
      const scoped = executeClaimQuery();
      if (
        scoped !== undefined
        || !shouldFallbackViewportClaimToPersistentQueue({
          interactive: interactiveMode,
          restrictedByAssetIds: options.assetIds !== undefined,
          scopedClaimIds: nextJobAssetIds,
        })
      ) {
        return scoped;
      }
      if (options.claimAssetIdsRef) {
        options.claimAssetIdsRef.current = undefined;
      }
      adoptClaimAssetIds(undefined);
      return executeClaimQuery();
    };

    let processed = 0;
    const decodeConcurrency = options.interactive
      ? workerMediaInteractiveDecodeConcurrency()
      : workerMediaDecodeConcurrency();
    const maxJobs = Math.max(
      1,
      Math.min(100, options.maxJobs ?? workerMediaDecodeWaveSize()),
    );
    // Media jobs run with a small fixed queue worker count. The per-lane
    // Sharp/FFmpeg/OIIO decoder semaphores cap native pressure independently;
    // CPU topology must never expand the memory budget. The claim UPDATE is atomic
    // (WHERE status = 'queued'), so concurrent workers never double-execute a
    // job. `budget` is reserved synchronously at claim time (before any await),
    // so a wave starts at most maxJobs jobs exactly; a lease-busy retry
    // returns its slot.
    const workerCount = Math.min(maxJobs, decodeConcurrency);
    const waveStartedAt = performance.now();
    logMediaQueueEvent('wave-start', {
      libraryId,
      maxJobs,
      workerCount,
      jobKinds,
      assetCount: pumpAssetIds?.length ?? null,
    });
    let budget = maxJobs;
    const claimedJobIds = new Set<string>();
    const pauseClaimedMediaJobs = (): void => {
      const now = new Date().toISOString();
      for (const jobId of claimedJobIds) {
        openLibrary.connection
          .prepare(
            "UPDATE jobs SET status = 'queued', progress = 0.0, updated_at = ? WHERE job_id = ? AND status = 'running'",
          )
          .run(now, jobId);
        this.activeMediaJobs.get(jobId)?.controller.abort();
      }
    };
    options.signal?.addEventListener('abort', pauseClaimedMediaJobs, { once: true });
    const runWorker = async (): Promise<void> => {
      // Serpent-xoaz: the per-job terminal UPDATE is the hottest write in the
      // queue loop (one statement + one WAL commit per job). Batch it: each
      // worker collects the jobs that reached the success path and flushes a
      // single multi-row UPDATE when its wave budget is exhausted. The
      // `status = 'running'` guard is preserved, so a job cancelled/paused or
      // lease-lost between the final check and the flush is left untouched —
      // identical semantics to the old per-job UPDATE, far fewer commits.
      const completedJobIds: string[] = [];
      let consecutiveLeaseBusy = 0;
      let hasAttemptedClaim = false;
      const flushCompletedJobs = (): void => {
        if (completedJobIds.length === 0) return;
        const placeholders = sqliteInPlaceholders(completedJobIds);
        openLibrary.connection
          .prepare(
            `UPDATE jobs
                SET status = 'succeeded', progress = 1.0, error_code = NULL, error_detail = NULL, updated_at = ?
              WHERE job_id IN (${placeholders})
                AND status = 'running'`,
          )
          .run(new Date().toISOString(), ...completedJobIds);
        completedJobIds.length = 0;
      };
      try {
      while (budget > 0) {
      if (hasAttemptedClaim) {
        await yieldBetweenMediaClaims();
        // The sibling queue worker may have consumed the final shared budget
        // while this worker was yielding. Re-check after the await; otherwise
        // both workers can pass the stale `while (budget > 0)` condition and
        // claim one job too many.
        if (budget <= 0) return;
      }
      hasAttemptedClaim = true;
      if (options.signal?.aborted) return;
      if (mediaResourceGuard.isCoolingDown()) return;
      budget -= 1;
      const job = claimNextJob() as {
        job_id: string;
        asset_id: string;
        revision_id: string;
        kind: MediaJobKind;
        priority: number;
        attempt_count: number;
        error_code: string | null;
      } | undefined;
      if (!job) return;
      const now = new Date().toISOString();
      const claimed = openLibrary.connection
        .prepare(
          "UPDATE jobs SET status = 'running', attempt_count = ?, updated_at = ? WHERE job_id = ? AND status = 'queued'",
        )
        .run(job.attempt_count + 1, now, job.job_id);
      if (claimed.changes === 0) continue;
      // A later visible wake must not change the lane of an already claimed job.
      const interactiveClaim = interactiveMode;
      claimedJobIds.add(job.job_id);
      const jobStartedAt = performance.now();
      logMediaQueueEvent('job-start', {
        libraryId,
        jobId: job.job_id,
        assetId: job.asset_id,
        kind: job.kind,
        priority: job.priority,
        budgetRemaining: budget,
      });
      const isImportedThumbnailNormalization =
        job.kind === 'generate_thumbnail'
        && job.error_code === IMPORTED_THUMBNAIL_NORMALIZATION_JOB;

      // Admission is checked again after the durable claim. Queue insertion
      // and claim are separate SQLite turns, so an ignore rule, delete, source
      // availability change, or revision replacement can happen in between.
      // This prevents stale/unsupported work from reaching Sharp/FFmpeg/OIIO.
      const claimAsset = openLibrary.connection
        .prepare(
          `SELECT location_kind, linked_folder_id, relative_file_path,
                  current_revision_id, availability, deleted_at,
                  source_revision.byte_size AS source_byte_size
                  ${claimSourceDimensionColumns}
             FROM assets a
             LEFT JOIN revisions source_revision
               ON source_revision.revision_id = a.current_revision_id
            WHERE a.asset_id = ?`,
        )
        .get(job.asset_id) as {
          location_kind: 'managed' | 'linked';
          linked_folder_id: string | null;
          relative_file_path: string;
          current_revision_id: string | null;
          availability: 'available' | 'missing';
          deleted_at: string | null;
          source_byte_size: number | null;
          source_width: number | null;
          source_height: number | null;
        } | undefined;
      const detectedClaimMediaType = claimAsset
        ? LibraryServiceState.detectMediaType(claimAsset.relative_file_path)
        : 'other';
      // Plugin-owned formats stay `other` for the viewer and native decoders.
      // Admission still needs an image thumbnail role so the provider can run.
      const claimMediaType = claimAsset
        && detectedClaimMediaType === 'other'
        && this.claimsPluginThumbnail(libraryId, claimAsset.relative_file_path)
        ? 'image'
        : detectedClaimMediaType;
      const claimSourceDirect = claimAsset
        ? isSourceDirectPreview({
            fileName: claimAsset.relative_file_path,
            mediaType: LibraryServiceState.toSummaryMediaType(claimMediaType),
            byteSize: claimAsset.source_byte_size ?? 0,
            width: claimAsset.source_width,
            height: claimAsset.source_height,
          })
        : false;
      const claimIgnored = claimAsset
        ? this.isExplicitlyIgnored(
          openLibrary,
          claimAsset.location_kind,
          claimAsset.linked_folder_id,
          claimAsset.relative_file_path,
          'asset',
        )
        : false;
      const claimArtifactKind = artifactKindForJob(
        job.kind as ArtifactJobKind,
        claimMediaType,
      );
      const currentArtifact = claimAsset?.current_revision_id === job.revision_id
        && claimArtifactKind
          ? openLibrary.connection
            .prepare(
            `SELECT status, generator_version FROM revision_artifacts
               WHERE revision_id = ? AND kind = ? AND invalidated_at IS NULL
               LIMIT 1`,
            )
            .get(job.revision_id, claimArtifactKind) as {
              status: string;
              generator_version: string;
            } | undefined
        : undefined;
      const currentPrimaryArtifactIsCurrent = currentArtifact
        && currentArtifact.status === 'ready'
        && (claimArtifactKind === 'thumbnail' || claimArtifactKind === 'video_poster')
        ? this.primaryArtifactGeneratorIsCurrent(
          claimAsset?.relative_file_path ?? '',
          claimArtifactKind,
          currentArtifact.generator_version,
        )
        : true;
      const headerOnlyImageMetadata = job.kind === 'extract_metadata'
        && claimMediaType === 'image'
        && currentArtifact?.status === 'ready'
        && currentArtifact.generator_version.startsWith('image-header@');
      const siblingJob = openLibrary.connection
        .prepare(
          `SELECT 1 FROM jobs
             WHERE asset_id = ? AND revision_id = ? AND kind = ?
               AND job_id != ? AND status IN ('queued', 'running', 'paused')
             LIMIT 1`,
        )
        .get(job.asset_id, job.revision_id, job.kind, job.job_id);
      const claimAdmission = admitArtifactJob({
        assetId: job.asset_id,
        revisionId: job.revision_id,
        currentRevisionId: claimAsset?.current_revision_id ?? null,
        mediaType: claimMediaType,
        jobKind: job.kind as ArtifactJobKind,
        availability: claimAsset?.availability ?? 'missing',
        deleted: claimAsset === undefined || claimAsset.deleted_at !== null,
        ignored: claimIgnored,
        // A normalization job intentionally runs while the copied artifact is
        // still ready and while the source may qualify for source-direct
        // serving. It owns a replacement transaction, not a new primary row.
        sourceDirect: isImportedThumbnailNormalization ? false : claimSourceDirect,
        // A durable proxy row is created only by the explicit viewer fallback
        // path. Legacy automatic rows are rejected by the policy instead of
        // being allowed to consume another FFmpeg slot.
        explicitRequest: job.error_code === EXPLICIT_PROXY_FALLBACK_MARKER,
        readyArtifact: isImportedThumbnailNormalization
          ? false
          : currentArtifact?.status === 'ready'
            && !headerOnlyImageMetadata
            && currentPrimaryArtifactIsCurrent,
        failedArtifact: currentArtifact?.status === 'failed',
        retryFailed: true,
        activeJob: siblingJob !== undefined,
      });
      if (!claimAdmission.admitted) {
        const errorCode = claimAdmission.reason === 'ignored'
          ? 'ASSET_IGNORED'
          : claimAdmission.reason === 'stale-revision'
            ? 'STALE_REVISION'
            : claimAdmission.reason === 'already-ready'
              ? 'ARTIFACT_READY'
              : claimAdmission.reason === 'source-direct'
                ? 'SOURCE_DIRECT'
                : claimAdmission.reason === 'single-flight'
                  ? 'SINGLE_FLIGHT'
                  : claimAdmission.reason === 'unavailable'
                    ? 'SOURCE_NOT_FOUND'
                    : claimAdmission.reason === 'deleted'
                      ? 'ASSET_DELETED'
                      : 'ARTIFACT_NOT_ADMITTED';
        openLibrary.connection
          .prepare(
            "UPDATE jobs SET status = 'cancelled', error_code = ?, updated_at = ? WHERE job_id = ? AND status = 'running'",
          )
          .run(errorCode, new Date().toISOString(), job.job_id);
        if (
          claimAdmission.reason === 'source-direct'
          && claimAsset?.current_revision_id === job.revision_id
          && claimAsset.source_width != null
          && claimAsset.source_height != null
        ) {
          options.onResult?.({
            assetId: job.asset_id,
            errorCode: 'SOURCE_DIRECT',
            width: claimAsset.source_width,
            height: claimAsset.source_height,
            revisionId: job.revision_id,
            previewKind: 'source',
            previewRevisionId: job.revision_id,
          });
        }
        if (
          claimAdmission.reason === 'already-ready'
          && job.kind === 'extract_metadata'
          && claimMediaType === 'video'
          && claimAsset?.current_revision_id === job.revision_id
        ) {
          // A poster may have completed the shared ffprobe before this durable
          // metadata job is claimed. Publish the ready facts before cancelling
          // the redundant job so Inspector receives the same update as when
          // the metadata job itself performs the probe.
          const metadata = openLibrary.connection.prepare(
            `SELECT width, height, duration_ms
               FROM revision_artifacts
              WHERE revision_id = ?
                AND kind = 'extracted_metadata'
                AND status = 'ready'
                AND invalidated_at IS NULL
                AND generator_version = ?
              ORDER BY generated_at DESC, artifact_id DESC
              LIMIT 1`,
          ).get(job.revision_id, FFMPEG_METADATA_GENERATOR) as {
            width: number | null;
            height: number | null;
            duration_ms: number | null;
          } | undefined;
          if (metadata) {
            options.onDerivedReady?.({
              assetId: job.asset_id,
              kind: 'extract_metadata',
              revisionId: job.revision_id,
              ...(metadata.width == null ? {} : { width: metadata.width }),
              ...(metadata.height == null ? {} : { height: metadata.height }),
              ...(metadata.duration_ms == null ? {} : { durationMs: metadata.duration_ms }),
              previewKind: null,
              previewRevisionId: null,
            });
          }
        }
        processed += 1;
        continue;
      }

      let jobLease: LibraryJobLease;
      try {
        // Serpent-308675: media jobs run under full-decoder CPU saturation.
        // A 15s lease expired whenever the event loop stalled, producing
        // lease-lost failures + repair retries that added MORE load. 60s
        // tolerates ~3 missed 20s heartbeats before anyone steals the job.
        jobLease = await this.acquireJobLease(libraryId, job.job_id, {
          timeoutMs: 0,
          leaseDurationMs: MEDIA_JOB_LEASE_DURATION_MS,
        });
        logMediaQueueEvent('job-lease-acquired', {
          libraryId,
          jobId: job.job_id,
          assetId: job.asset_id,
          kind: job.kind,
          elapsedMs: Math.round((performance.now() - jobStartedAt) * 100) / 100,
        });
      } catch (error) {
        if (!(error instanceof LibraryWriteCoordinatorError)) throw error;
        const retryErrorCode = job.kind === 'generate_thumbnail'
          && job.error_code === IMPORTED_THUMBNAIL_NORMALIZATION_JOB
          ? IMPORTED_THUMBNAIL_NORMALIZATION_JOB
          : 'JOB_LEASE_BUSY';
        openLibrary.connection.prepare(
          'UPDATE jobs SET status = \'queued\', error_code = ?, updated_at = ? WHERE job_id = ? AND status = \'running\'',
        ).run(retryErrorCode, new Date().toISOString(), job.job_id);
        budget += 1;
        // Serpent-308675 adversarial-review fix: timeoutMs:0 makes claimJob
        // throw immediately, and the reset-to-queued above means the same
        // top-priority job is re-selected on the next iteration — a hot
        // microtask spin that starves every other Worker command for as long
        // as a foreign lease lives. Yield briefly and cap consecutive spins.
        consecutiveLeaseBusy += 1;
        if (consecutiveLeaseBusy >= 4) {
          await new Promise((resolveResolveTick) => setTimeout(resolveResolveTick, 250));
          consecutiveLeaseBusy = 0;
        }
        continue;
      }
      consecutiveLeaseBusy = 0;
      const jobHeartbeat = jobLease.startHeartbeat({
        leaseDurationMs: MEDIA_JOB_LEASE_DURATION_MS,
      });
      const controller = new AbortController();
      const previousArtifacts = this.mediaArtifactSnapshot(openLibrary, job.revision_id);
      const providerAssetRow = openLibrary.connection
        .prepare(
          `SELECT a.relative_file_path, r.byte_size
             FROM assets a
             JOIN revisions r ON r.revision_id = a.current_revision_id
            WHERE a.asset_id = ?`,
        )
        .get(job.asset_id) as { relative_file_path: string; byte_size: number | null } | undefined;
      let settleActiveJob!: () => void;
      const settled = new Promise<void>((resolve) => {
        settleActiveJob = resolve;
      });
      this.activeMediaJobs.set(job.job_id, {
        controller,
        libraryId,
        assetId: job.asset_id,
        settled,
      });

      try {
        if (job.kind === 'generate_thumbnail' || job.kind === 'generate_video_poster') {
          // A primary job can outlive the source revision that created it
          // (for example, an external change can land while a proxy is
          // waiting). Do not let the primary lane regenerate the *current*
          // revision under a stale job row; cancel it before any decoder
          // starts so secondary jobs can make the same stale-revision
          // decision on this pump.
          const currentRevision = openLibrary.connection
            .prepare('SELECT current_revision_id FROM assets WHERE asset_id = ?')
            .get(job.asset_id) as { current_revision_id: string | null } | undefined;
          if (!currentRevision?.current_revision_id || currentRevision.current_revision_id !== job.revision_id) {
            openLibrary.connection.prepare(
              "UPDATE jobs SET status = 'cancelled', error_code = 'STALE_REVISION', updated_at = ? WHERE job_id = ? AND status = 'running'",
            ).run(new Date().toISOString(), job.job_id);
            processed += 1;
            continue;
          }
          // Protect user/automation-defined custom covers from being overwritten by
          // automatic or repaired thumbnail/poster jobs for the same revision.
          const artifactColumns = columnsFor(openLibrary.connection, 'revision_artifacts');
          if (artifactColumns.has('generator_version')) {
            const customCoverArtifact = openLibrary.connection
              .prepare(
                `SELECT artifact_id FROM revision_artifacts
                  WHERE revision_id = ?
                    AND kind = ?
                    AND generator_version = ?
                    AND status = 'ready'
                    AND invalidated_at IS NULL
                  LIMIT 1`,
              )
              .get(
                job.revision_id,
                job.kind === 'generate_video_poster' ? 'video_poster' : 'thumbnail',
                CUSTOM_ASSET_COVER_GENERATOR_VERSION,
              ) as { artifact_id: string } | undefined;
            if (customCoverArtifact) {
              openLibrary.connection.prepare(
                "UPDATE jobs SET status = 'cancelled', error_code = 'CUSTOM_COVER_ACTIVE', updated_at = ? WHERE job_id = ? AND status = 'running'",
              ).run(new Date().toISOString(), job.job_id);
              processed += 1;
              continue;
            }
          }
          let probedSourceSize: { width: number; height: number } | null = null;
          // Fresh linked images often have no dimensions yet. The queue used
          // to decode and encode a thumbnail before discovering that the
          // original qualified for source-direct serving. A bounded header
          // read resolves that policy first, without taking a Sharp slot.
          if (job.kind === 'generate_thumbnail'
            && !isImportedThumbnailNormalization
            && claimAsset
            && (claimAsset.source_width == null || claimAsset.source_height == null)
            && isSourceDirectPreviewCandidate({
              fileName: claimAsset.relative_file_path,
              mediaType: LibraryServiceState.toSummaryMediaType(claimMediaType),
              byteSize: claimAsset.source_byte_size ?? 0,
            })) {
            try {
              probedSourceSize = await this.imageDimensionsForRevisionAsync(openLibrary, job.revision_id, claimAsset);
            } catch {
              // Preserve the decoder's existing missing/corrupt-source path.
            }
            if (controller.signal.aborted || this.openById.get(libraryId) !== openLibrary
              || this.mediaJobState(libraryId, job.job_id) !== 'running') {
              processed += 1;
              continue;
            }
            const latest = openLibrary.connection.prepare(
              `SELECT a.current_revision_id, a.availability, a.deleted_at,
                      CASE WHEN a.location_kind = 'linked' THEN root.status ELSE 'available' END AS root_status
                 FROM assets a LEFT JOIN linked_folders root ON root.folder_id = a.linked_folder_id
                WHERE a.asset_id = ?`,
            ).get(job.asset_id) as {
              current_revision_id: string | null; availability: string; deleted_at: string | null; root_status: string | null;
            } | undefined;
            const lateRejection = latest?.current_revision_id !== job.revision_id ? 'STALE_REVISION'
              : latest.deleted_at !== null ? 'ASSET_DELETED'
                : latest.availability !== 'available' || latest.root_status !== 'available' ? 'SOURCE_NOT_FOUND'
                  : this.filterIgnoredAssetIds(libraryId, [job.asset_id]).length === 0 ? 'ASSET_IGNORED' : null;
            if (lateRejection) {
              openLibrary.connection.prepare(
                "UPDATE jobs SET status = 'cancelled', error_code = ?, updated_at = ? WHERE job_id = ? AND status = 'running'",
              ).run(lateRejection, new Date().toISOString(), job.job_id);
              processed += 1;
              continue;
            }
            if (probedSourceSize) {
              jobLease.assertCurrent();
              const dimensionsPersisted = this.persistExtractedImageDimensions(openLibrary, job.revision_id, probedSourceSize);
              if (dimensionsPersisted && isSourceDirectPreview({
                fileName: claimAsset.relative_file_path,
                mediaType: LibraryServiceState.toSummaryMediaType(claimMediaType),
                byteSize: claimAsset.source_byte_size ?? 0,
                width: probedSourceSize.width,
                height: probedSourceSize.height,
              })) {
                const cancelled = openLibrary.connection.prepare(
                  "UPDATE jobs SET status = 'cancelled', error_code = 'SOURCE_DIRECT', updated_at = ? WHERE job_id = ? AND status = 'running'",
                ).run(new Date().toISOString(), job.job_id);
                if (cancelled.changes > 0) {
                  options.onResult?.({
                    assetId: job.asset_id,
                    errorCode: 'SOURCE_DIRECT',
                    width: probedSourceSize.width,
                    height: probedSourceSize.height,
                    revisionId: job.revision_id,
                    previewKind: 'source',
                    previewRevisionId: job.revision_id,
                  });
                }
                processed += 1;
                continue;
              }
            }
          }
          const pluginArtifactId = !isImportedThumbnailNormalization && options.pluginMediaProvider
            ? await options.pluginMediaProvider({
              assetId: job.asset_id,
              signal: controller.signal,
              ...(providerAssetRow === undefined ? {} : {
                asset: {
                  assetId: job.asset_id,
                  displayName: path.basename(providerAssetRow.relative_file_path),
                  relativeFilePath: providerAssetRow.relative_file_path,
                  currentRevisionId: job.revision_id,
                },
              }),
            })
            : null;
          const generated = isImportedThumbnailNormalization
            ? await this.normalizeImportedThumbnailArtifact(
                openLibrary,
                {
                  assetId: job.asset_id,
                  revisionId: job.revision_id,
                },
                { signal: controller.signal },
              )
            : pluginArtifactId
              ? { artifactId: pluginArtifactId }
              : providerAssetRow !== undefined
                  && LibraryServiceState.detectMediaType(providerAssetRow.relative_file_path) === 'model'
                ? await this.processModelThumbnailJob(
                    openLibrary,
                    {
                      libraryId,
                      assetId: job.asset_id,
                      revisionId: job.revision_id,
                      relativeFilePath: providerAssetRow.relative_file_path,
                      byteSize: providerAssetRow.byte_size,
                    },
                    {
                      renderer: options.modelThumbnailRenderer,
                      signal: controller.signal,
                    },
                  )
                : await this.generateThumbnail(
                  { libraryId, assetId: job.asset_id },
                  {
                    signal: controller.signal,
                    includeVideoMetadata: false,
                    includeRawMetadata: false,
                    sourceByteSize: claimAsset?.source_byte_size,
                    sourceWidth: claimAsset?.source_width ?? probedSourceSize?.width,
                    sourceHeight: claimAsset?.source_height ?? probedSourceSize?.height,
                    // Only image jobs use the interactive image lane. The
                    // lane is selected by user intent, never by source size,
                    // dimensions, or detected machine capacity.
                    lane: interactiveClaim
                      && claimMediaType === 'image'
                      ? 'interactive'
                      : 'background',
                  },
                );
          logMediaQueueEvent('job-generated', {
            libraryId,
            jobId: job.job_id,
            assetId: job.asset_id,
            kind: job.kind,
            elapsedMs: Math.round((performance.now() - jobStartedAt) * 100) / 100,
          });
          if (controller.signal.aborted || this.mediaJobState(libraryId, job.job_id) !== 'running') {
            this.discardLateMediaArtifacts(openLibrary, job.revision_id, previousArtifacts, {
              libraryId,
              jobId: job.job_id,
              assetId: job.asset_id,
              preserveLateArtifacts: isImportedThumbnailNormalization,
            });
            processed += 1;
            continue;
          }
          // Native audio stays source-first after its waveform cover is ready.
          // Playback proxies are requested only by the renderer's explicit
          // source-decode failure path (`retryArtifact(audio_proxy)`).
          // Serpent-43d32f: animated GIFs no longer chain a WebM proxy off the
          // still thumbnail; they stay on the native image path everywhere.
          this.enqueuePaletteJob(openLibrary, job.asset_id, job.revision_id, -10);
          // generated stays null when the offscreen renderer failed with a
          // benign outcome (the failed artifact was already written and the
          // job was marked failed by the catch path) or when no renderer is
          // wired (legacy no-op); nothing is published either way.
          if (generated) {
            const mediaInfo = this.thumbnailArtifactMap(libraryId, [job.asset_id]).get(job.asset_id);
            options.onResult?.({
              assetId: job.asset_id,
              artifactId: generated.artifactId,
              ...(mediaInfo?.width ? { width: mediaInfo.width } : {}),
              ...(mediaInfo?.height ? { height: mediaInfo.height } : {}),
              ...(mediaInfo?.durationMs != null ? { durationMs: mediaInfo.durationMs } : {}),
            });
          }
        } else if (job.kind === 'extract_metadata') {
          const current = claimMediaType === 'image'
            ? await this.generateQueuedRawImageMetadata(
              libraryId,
              job.asset_id,
              job.revision_id,
              {
                signal: controller.signal,
                sourceWidth: claimAsset?.source_width,
                sourceHeight: claimAsset?.source_height,
              },
            )
            : await this.generateQueuedVideoMetadata(
              libraryId, job.asset_id, job.revision_id, { signal: controller.signal },
            );
          if (!current) {
            openLibrary.connection.prepare(
              "UPDATE jobs SET status = 'cancelled', error_code = 'STALE_REVISION', updated_at = ? WHERE job_id = ?",
            ).run(new Date().toISOString(), job.job_id);
            processed += 1;
            continue;
          }
          // Serpent-140fe2: contact sheets are generated on demand by AI video
          // analysis (ensureVideoContactSheet), not chained off metadata.
        } else if (job.kind === 'extract_palette') {
          if (!this.isPaletteEligibleAsset(openLibrary, job.asset_id, job.revision_id)) {
            openLibrary.connection.prepare(
              "UPDATE jobs SET status = 'cancelled', error_code = 'PALETTE_NOT_APPLICABLE', updated_at = ? WHERE job_id = ?",
            ).run(new Date().toISOString(), job.job_id);
            processed += 1;
            continue;
          }
          const current = await this.generateQueuedPaletteArtifact(
            libraryId,
            job.asset_id,
            job.revision_id,
            { signal: controller.signal },
          );
          if (!current) {
            openLibrary.connection.prepare(
              "UPDATE jobs SET status = 'cancelled', error_code = 'STALE_REVISION', updated_at = ? WHERE job_id = ?",
            ).run(new Date().toISOString(), job.job_id);
            processed += 1;
            continue;
          }
        } else if (job.kind === 'generate_audio_proxy') {
          const current = await this.generateQueuedAudioProxy(
            libraryId, job.asset_id, job.revision_id, { signal: controller.signal },
          );
          if (!current) {
            openLibrary.connection.prepare(
              "UPDATE jobs SET status = 'cancelled', error_code = 'STALE_REVISION', updated_at = ? WHERE job_id = ?",
            ).run(new Date().toISOString(), job.job_id);
            processed += 1;
            continue;
          }
        } else {
          const current = await this.generateQueuedVideoArtifact(
            libraryId, job.asset_id, job.revision_id, job.kind,
            { signal: controller.signal },
          );
          if (!current) {
            openLibrary.connection.prepare(
              "UPDATE jobs SET status = 'cancelled', error_code = 'STALE_REVISION', updated_at = ? WHERE job_id = ?",
            ).run(new Date().toISOString(), job.job_id);
            processed += 1;
            continue;
          }
        }
        if (controller.signal.aborted || this.mediaJobState(libraryId, job.job_id) !== 'running') {
          this.discardLateMediaArtifacts(openLibrary, job.revision_id, previousArtifacts, {
            libraryId,
            jobId: job.job_id,
            assetId: job.asset_id,
            preserveLateArtifacts: isImportedThumbnailNormalization,
          });
          processed += 1;
          continue;
        }
          jobLease.assertCurrent();
        mediaResourceGuard.recordHealthyCompletion();
        if (!primaryPreviewKinds.has(job.kind)) {
          let derivedWidth: number | undefined;
          let derivedHeight: number | undefined;
          let derivedDurationMs: number | undefined;
          let sourceDirectRoute: {
            previewKind: 'source' | null;
            previewRevisionId: string | null;
          } | undefined;
          if (job.kind === 'extract_metadata' && processArtifactColumns.has('width')) {
            const durationSelect = processArtifactColumns.has('duration_ms')
              ? ', duration_ms'
              : '';
            const extracted = openLibrary.connection
              .prepare(
                `SELECT width, height${durationSelect}
                   FROM revision_artifacts
                  WHERE revision_id = ?
                    AND kind = 'extracted_metadata'
                    AND status = 'ready'
                    ${processArtifactColumns.has('invalidated_at') ? 'AND invalidated_at IS NULL' : ''}
                  ORDER BY generated_at DESC, artifact_id DESC
                  LIMIT 1`,
              )
              .get(job.revision_id) as {
                width: number | null;
                height: number | null;
                duration_ms?: number | null;
              } | undefined;
            if (extracted?.width && extracted.width > 0) derivedWidth = extracted.width;
            if (extracted?.height && extracted.height > 0) derivedHeight = extracted.height;
            if (extracted?.duration_ms != null && extracted.duration_ms >= 0) {
              derivedDurationMs = extracted.duration_ms;
            }
            if (claimAsset) {
              sourceDirectRoute = resolveSourceDirectRoute({
                fileName: claimAsset.relative_file_path,
                mediaType: LibraryServiceState.toSummaryMediaType(claimMediaType),
                byteSize: claimAsset.source_byte_size ?? 0,
                width: extracted?.width,
                height: extracted?.height,
                revisionId: job.revision_id,
              }) ?? { previewKind: null, previewRevisionId: null };
            }
          }
          options.onDerivedReady?.({
            assetId: job.asset_id,
            kind: job.kind as SecondaryMediaJobKind,
            ...(derivedWidth === undefined ? {} : { width: derivedWidth }),
            ...(derivedHeight === undefined ? {} : { height: derivedHeight }),
            ...(derivedDurationMs === undefined ? {} : { durationMs: derivedDurationMs }),
            ...(job.kind !== 'extract_metadata'
              ? {}
              : {
                revisionId: job.revision_id,
                previewKind: sourceDirectRoute?.previewKind ?? null,
                previewRevisionId: sourceDirectRoute?.previewRevisionId ?? null,
              }),
          });
        }
        // Serpent-xoaz: deferred to the worker's batched flush (see
        // flushCompletedJobs) — one multi-row UPDATE per worker instead of
        // one statement + WAL commit per job.
        completedJobIds.push(job.job_id);
        // A directly requested proxy/contact sheet is allowed to run in a
        // separate bounded lane, but its claim guard must see the poster's
        // terminal state. Flush only for this same-asset dependency; ordinary
        // image batches retain the one-flush-per-worker write behavior.
        if (
          primaryPreviewKinds.has(job.kind)
          && pendingSecondaryFfmpegJob.get(
            libraryId,
            job.asset_id,
            job.revision_id,
            ...secondaryFfmpegKinds,
          ) !== undefined
        ) {
          flushCompletedJobs();
        }
        if (job.kind === 'generate_contact_sheet') {
          const contactSheet = this.getCurrentArtifact(libraryId, job.asset_id, 'contact_sheet');
          if (contactSheet?.status === 'ready' && this.shouldAutoAnalyzeAsset(libraryId, job.asset_id)) {
            options.onAiInputReady?.({
              assetId: job.asset_id,
              artifactId: contactSheet.artifactId,
            });
          }
        } else if (job.kind === 'generate_thumbnail') {
          // Model AI uses a four-view render rather than the browse thumbnail,
          // but a successful model thumbnail proves that the offscreen model
          // renderer is initialized. Re-trigger the import-time AI enqueue at
          // this boundary so a race cannot leave the model job unprocessed.
          const asset = openLibrary.connection
            .prepare('SELECT relative_file_path FROM assets WHERE asset_id = ?')
            .get(job.asset_id) as { relative_file_path: string } | undefined;
          if (asset && LibraryServiceState.detectMediaType(asset.relative_file_path) === 'model') {
            const thumbnail = this.getCurrentArtifact(libraryId, job.asset_id, 'thumbnail');
            if (thumbnail?.status === 'ready' && this.shouldAutoAnalyzeAsset(libraryId, job.asset_id)) {
              options.onAiInputReady?.({
                assetId: job.asset_id,
                artifactId: thumbnail.artifactId,
              });
            }
          }
        }
      } catch (error) {
        if (isStaleMediaRevisionError(error)) {
          this.discardLateMediaArtifacts(openLibrary, job.revision_id, previousArtifacts, {
            libraryId,
            jobId: job.job_id,
            assetId: job.asset_id,
          });
          openLibrary.connection.prepare(
            `UPDATE jobs
                SET status = 'cancelled', error_code = 'STALE_REVISION',
                    error_detail = ?, updated_at = ?
              WHERE job_id = ? AND status = 'running'`,
          ).run(
            safeMediaJobErrorDetail('STALE_REVISION'),
            new Date().toISOString(),
            job.job_id,
          );
          this.diagnose('media-job.stale-revision', error, {
            libraryId,
            jobId: job.job_id,
            assetId: job.asset_id,
            kind: job.kind,
          });
          processed += 1;
          continue;
        }
        const resourceError = asMediaResourceExhaustedError(error, 'media-job');
        if (resourceError) {
          this.discardLateMediaArtifacts(openLibrary, job.revision_id, previousArtifacts, {
            libraryId,
            jobId: job.job_id,
            assetId: job.asset_id,
            preserveLateArtifacts: isImportedThumbnailNormalization,
          });
          const cooldownMs = mediaResourceGuard.recordFailure();
          const retryErrorCode = isImportedThumbnailNormalization
            ? IMPORTED_THUMBNAIL_NORMALIZATION_JOB
            : (
              (job.kind === 'generate_webm_proxy' || job.kind === 'generate_audio_proxy')
              && job.error_code === EXPLICIT_PROXY_FALLBACK_MARKER
            )
              ? EXPLICIT_PROXY_FALLBACK_MARKER
              : MEDIA_RESOURCE_EXHAUSTED_ERROR_CODE;
          openLibrary.connection.prepare(
            `UPDATE jobs
                SET status = 'queued', error_code = ?,
                    error_detail = ?, updated_at = ?
              WHERE job_id = ? AND status = 'running'`,
          ).run(
            retryErrorCode,
            safeMediaJobErrorDetail(MEDIA_RESOURCE_EXHAUSTED_ERROR_CODE),
            new Date().toISOString(),
            job.job_id,
          );
          this.diagnose('media-job.resource-exhausted', resourceError, {
            libraryId,
            jobId: job.job_id,
            assetId: job.asset_id,
            kind: job.kind,
            cooldownMs,
          });
          processed += 1;
          continue;
        }
        if (jobHeartbeat.error !== undefined || error instanceof LibraryWriteCoordinatorError) {
          this.discardLateMediaArtifacts(openLibrary, job.revision_id, previousArtifacts, {
            libraryId,
            jobId: job.job_id,
            assetId: job.asset_id,
            preserveLateArtifacts: isImportedThumbnailNormalization,
          });
          // Lease loss must not leave the job stuck in `running`; requeue so a
          // later wave (or process restart recovery) can claim it again.
          const retryErrorCode = isImportedThumbnailNormalization
            ? IMPORTED_THUMBNAIL_NORMALIZATION_JOB
            : (
              (job.kind === 'generate_webm_proxy' || job.kind === 'generate_audio_proxy')
              && job.error_code === EXPLICIT_PROXY_FALLBACK_MARKER
            )
              ? EXPLICIT_PROXY_FALLBACK_MARKER
              : 'JOB_LEASE_LOST';
          openLibrary.connection.prepare(
            "UPDATE jobs SET status = 'queued', error_code = ?, updated_at = ? WHERE job_id = ? AND status = 'running'",
          ).run(retryErrorCode, new Date().toISOString(), job.job_id);
          this.diagnose('media-job.lease-lost', error, {
            libraryId,
            jobId: job.job_id,
            assetId: job.asset_id,
            kind: job.kind,
          });
          processed += 1;
          continue;
        }
        const state = this.mediaJobState(libraryId, job.job_id);
        if (controller.signal.aborted || state === 'paused' || state === 'cancelled') {
          this.discardLateMediaArtifacts(openLibrary, job.revision_id, previousArtifacts, {
            libraryId,
            jobId: job.job_id,
            assetId: job.asset_id,
            preserveLateArtifacts: isImportedThumbnailNormalization,
          });
          this.diagnose('media-job.interrupted', error, {
            libraryId,
            jobId: job.job_id,
            assetId: job.asset_id,
            kind: job.kind,
            status: state,
          });
          processed += 1;
          continue;
        }
        const failedKind = job.kind === 'extract_palette'
          ? 'extracted_palette'
          : job.kind === 'extract_metadata'
            ? 'extracted_metadata'
          : job.kind === 'generate_contact_sheet'
            ? 'contact_sheet'
          : job.kind === 'generate_webm_proxy'
            ? 'webm_proxy'
            : job.kind === 'generate_audio_proxy'
              ? 'audio_proxy'
              : null;
        const failedArtifact = openLibrary.connection
          .prepare(
            `SELECT error_code FROM revision_artifacts
              WHERE revision_id = ? AND invalidated_at IS NULL AND status = 'failed'
                AND (? IS NULL OR kind = ?)
              ORDER BY generated_at DESC LIMIT 1`,
          )
          .get(job.revision_id, failedKind, failedKind) as { error_code: string | null } | undefined;
        const errorCode = isImportedThumbnailNormalization
          ? IMPORTED_THUMBNAIL_NORMALIZATION_JOB
          : job.kind === 'extract_metadata' && claimMediaType === 'image'
            ? 'RAW_METADATA_EXTRACTION_FAILED'
            : failedArtifact?.error_code
              ?? (job.kind === 'generate_thumbnail'
                ? 'THUMBNAIL_GENERATION_FAILED'
                : job.kind === 'extract_palette'
                  ? 'PALETTE_EXTRACTION_FAILED'
                  : 'MEDIA_PROCESSING_FAILED');
        openLibrary.connection
          .prepare(
            `UPDATE jobs
                SET status = 'failed', error_code = ?, error_detail = ?, updated_at = ?
              WHERE job_id = ? AND status = 'running'`,
          )
          .run(
            errorCode,
            safeMediaJobErrorDetail(errorCode),
            new Date().toISOString(),
            job.job_id,
          );
        this.diagnose('media-job.failed', error, {
          libraryId,
          jobId: job.job_id,
          assetId: job.asset_id,
          kind: job.kind,
          attemptCount: job.attempt_count + 1,
          errorCode,
        });
        if (job.kind === 'generate_thumbnail' || job.kind === 'generate_video_poster') {
          const mediaInfo = this.thumbnailArtifactMap(libraryId, [job.asset_id]).get(job.asset_id);
          options.onResult?.({
            assetId: job.asset_id,
            errorCode,
            ...(mediaInfo?.width ? { width: mediaInfo.width } : {}),
            ...(mediaInfo?.height ? { height: mediaInfo.height } : {}),
          });
        }
      } finally {
        logMediaQueueEvent('job-finish', {
          libraryId,
          jobId: job.job_id,
          assetId: job.asset_id,
          kind: job.kind,
          elapsedMs: Math.round((performance.now() - jobStartedAt) * 100) / 100,
        });
        jobHeartbeat.stop();
        jobLease.release();
        this.activeMediaJobs.delete(job.job_id);
        claimedJobIds.delete(job.job_id);
        settleActiveJob();
      }
      processed += 1;
      }
      } finally {
        // Flush this worker's completed jobs before the wave returns so
        // callers/tests observe terminal `succeeded` state immediately.
        flushCompletedJobs();
      }
    };
    let acceptingWakes = true;
    const pool = new WakeableWorkerPool({
      maxWorkers: workerMediaInteractiveDecodeConcurrency(),
      runWorker,
      onError: () => { budget = 0; acceptingWakes = false; },
    });
    const wake = (requestedMaxJobs: number): boolean => {
      if (!acceptingWakes || options.signal?.aborted || options.origin === 'explicit'
        || mediaControl.isPaused() || mediaResourceGuard.isCoolingDown()
        || !Number.isSafeInteger(requestedMaxJobs) || requestedMaxJobs < 1) return false;
      // Repeated viewport reports replenish a bounded remaining budget rather
      // than adding one wave for every report. Native decoder limits still apply.
      budget = Math.max(budget, Math.min(100, requestedMaxJobs));
      if (!interactiveMode) {
        interactiveMode = true;
        nextJob = nextJobQuery(nextJobAssetIds);
      }
      return pool.wake(workerMediaInteractiveDecodeConcurrency());
    };
    if (options.wakeRef && options.origin !== 'explicit') options.wakeRef.current = wake;
    try {
      await pool.start(workerCount);
    } finally {
      acceptingWakes = false;
      if (options.wakeRef?.current === wake) delete options.wakeRef.current;
      options.signal?.removeEventListener('abort', pauseClaimedMediaJobs);
    }

    logMediaQueueEvent('wave-finish', {
      libraryId,
      processed,
      elapsedMs: Math.round((performance.now() - waveStartedAt) * 100) / 100,
    });

    return processed;
  },

  /** Return current image-thumbnail or video-poster state for asset summaries. */
    thumbnailArtifactMap(this: LibraryServiceHost, 
    libraryId: string,
    assetIds: string[],
  ): Map<string, {
    status: 'ready' | 'pending' | 'failed' | null;
    artifactId: string | null;
    width: number | null;
    height: number | null;
    durationMs: number | null;
    hasCustomCover?: boolean;
    isLivePhoto?: boolean;
  }> {
    const openLibrary = this.requireOpenLibrary(libraryId);
    if (assetIds.length === 0) return new Map();
    // Serpent-verg.2 — lenient read (0031 §1): libraries predating
    // revision_artifacts.status have no thumbnail artifacts to map.
    const artifactColumns = columnsFor(openLibrary.connection, 'revision_artifacts');
    if (!artifactColumns.has('status')) {
      return new Map();
    }
    return readCatalogThumbnailArtifacts(openLibrary.connection, assetIds, {
      hasNormalizedExtension: columnsFor(openLibrary.connection, 'assets').has('normalized_extension'),
      hasGeneratorVersion: artifactColumns.has('generator_version'),
    });
  },

  /** Return only statuses for callers that do not need artifact ids. */
    thumbnailStatusMap(this: LibraryServiceHost, 
    libraryId: string,
    assetIds: string[],
  ): Map<string, 'ready' | 'pending' | 'failed' | null> {
    return new Map(
      [...this.thumbnailArtifactMap(libraryId, assetIds)]
        .map(([assetId, artifact]) => [assetId, artifact.status]),
    );
  },

  setShowMissingLinkedFiles(this: LibraryServiceHost, show: boolean): void {
    this.showMissingLinkedFiles = show;
  },
};
