import { columnsFor, hasTable } from '../../lenient-columns';
import { mediaJobCountsFromRows, mediaJobCountTotal } from '../../media-job-status-summary';
import { isTiffExtension, MEDIA_JOB_KINDS, requireSharp, THUMBNAIL_VISIBLE_PAGE_SIZE } from '../infra/media-and-url-utils';
import { directoryExists, JOB_SUMMARY_CACHE_ENABLED, logMediaJobSummaryEvent, runSharpDecoder, sha256FileAtPath } from '../infra/process-and-fs-runtime';
import { clampMediaJobListLimit, type MediaJobListCursor, sliceMediaJobListPage } from '../../../shared/media-jobs';
import { buildFileName } from '../infra/database-migrations';
import { MediaQueueControl } from '../../media-queue-control';
import { sqliteRunInChunks, withSqliteInPredicate } from '../../sqlite-in';
import { IMPORTED_THUMBNAIL_NORMALIZATION_JOB } from '../../imported-thumbnail-policy';
import { mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { LibraryServiceError, type LibraryServiceOptions, type MediaExecutionContext, type MediaJobKind, type MediaJobStatus, type ModelThumbnailRenderer, type ModelThumbnailRendererInput, type ModelThumbnailRenderOutcome, type OpenLibrary } from '../infra/domain-models-and-errors';
import { LibraryServiceState } from '../service-core';
import { isBakeableStillImageFile } from '../../../shared/bakeable-still-image';
import { randomUUID } from 'node:crypto';
import { rotateStillImageFile } from '../../rotate-still-image-file';
import { normalizeAbsolutePath, portablePathSegmentIdentity } from '../../library-rules';
import { isLibraryRootFolderId } from '../../../shared/library-root-folder';
import { MediaInputCapacityError, MediaResourceExhaustedError, mediaResourceGuard } from '../../media-resource-guard';
import { imageDecoderForExtension, imageViewerDecoderForExtension, isOnlineAssetExtension, isRawImageExtension } from '../../../shared/media-formats';
import { DOCUMENT_THUMBNAIL_GENERATOR_VERSION, DOCUMENT_THUMBNAIL_WIDTH, FONT_THUMBNAIL_GENERATOR_VERSION, FONT_THUMBNAIL_HEIGHT } from '../../../shared/document-thumbnail-protocol';
import { readImageDimensions } from '../../image-dimensions';
import { canOverrideImageColorSpace } from '../../../shared/image-color-space';
import { MODEL_THUMBNAIL_GENERATOR_VERSION } from '../../../shared/model-thumbnail-protocol';
import { hasPdfCompatibleIllustratorHeader } from '../../illustrator-ai-format';
import { fontSampleQuerySuffix, readFontMetadata } from '../../font-file-metadata';
import type { FontMetadata } from '../../../shared/font-metadata';
import type { LibraryServiceHost } from '../service-host';

export interface MediaJobDocumentThumbPublic {
  hasQueuedPrimaryPreviewJobs(libraryId: string): boolean;
  listMediaJobs(libraryId: string, options?: {
    summaryOnly?: boolean;
    cursor?: MediaJobListCursor;
    limit?: number;
  }): {
    queuePaused: boolean;
    queued: number;
    running: number;
    succeeded: number;
    failed: number;
    paused: number;
    cancelled: number;
    nextCursor: MediaJobListCursor | null;
    hasMore: boolean;
    jobs: Array<{
      jobId: string;
      assetId: string;
      assetName: string | null;
      revisionId: string | null;
      kind: MediaJobKind;
      status: MediaJobStatus;
      progress: number;
      attemptCount: number;
      errorCode: string | null;
      errorDetail: string | null;
      createdAt: string;
      updatedAt: string;
    }>;
  };
  isMediaQueuePaused(libraryId: string): boolean;
  hasExplicitQueuedMediaJobs(libraryId: string, jobKinds?: readonly MediaJobKind[]): boolean;
  pauseMediaJobs(libraryId: string, jobIds?: string[]): { pausedCount: number };
  resumeMediaJobs(libraryId: string, jobIds?: string[]): { resumedCount: number };
  cancelMediaJobs(libraryId: string, jobIds?: string[]): { cancelledCount: number };
  retryMediaJobs(libraryId: string, jobIds: string[]): { retriedCount: number };
  interruptThumbnailJobsOutsideViewport(libraryId: string, assetIds: readonly string[]): { interruptedCount: number };
  drainLibraryMedia(libraryId: string, timeoutMs?: number): Promise<void>;
  rotateImageContent(libraryId: string, assetId: string, direction: 'clockwise' | 'counter-clockwise'): Promise<{ baked: true; revisionId: string } | { baked: false }>;
  resolveAssetPath(libraryId: string, assetId: string): string;
  resolveAssetIdsByAbsolutePaths(libraryId: string, sourcePaths: readonly string[]): string[];
  resolveFolderPath(libraryId: string, folderId: string): string;
  setPluginThumbnailExtensions(libraryId: string, extensions: readonly string[]): boolean;
  filterVisibleThumbnailAssetIds(libraryId: string, assetIds: readonly string[]): string[];
  generateThumbnail(input: {
    libraryId: string;
    assetId: string;
  }, execution?: MediaExecutionContext): Promise<{ artifactId: string } | null>;
  renderModelViewsSheet(input: { libraryId: string; assetId: string }, signal: AbortSignal, options?: {
      modelAiViewsRenderer?: (
        input: ModelThumbnailRendererInput,
      ) => Promise<ModelThumbnailRenderOutcome>;
    }): Promise<{ pngBytes: Uint8Array; mime: string }>;
  isModelAsset(libraryId: string, assetId: string): boolean;
}

export interface MediaJobDocumentThumbInternal {
  mediaJobSummaryToken(openLibrary: OpenLibrary): string | null;
  hasMediaJobStatusCountsTable(openLibrary: OpenLibrary): boolean;
  readMediaJobStatusCountsTable(openLibrary: OpenLibrary): ReturnType<typeof mediaJobCountsFromRows>;
  mediaQueueControl(openLibrary: OpenLibrary): MediaQueueControl;
  updateMediaJobStatus(libraryId: string, fromStatuses: string[], toStatus: 'paused' | 'queued' | 'cancelled', jobIds?: string[], origin?: 'automatic' | 'explicit'): number;
  abortActiveMediaJobs(libraryId: string, jobIds?: string[]): void;
  cancelMediaJobsForAssets(openLibrary: OpenLibrary, assetIds: readonly string[]): Promise<void>;
  drainActiveMediaJobsForAssets(openLibrary: OpenLibrary, assetIds: readonly string[]): Promise<void>;
  mediaJobState(libraryId: string, jobId: string): string | null;
  mediaArtifactSnapshot(openLibrary: OpenLibrary, revisionId: string): Set<string>;
  discardLateMediaArtifacts(openLibrary: OpenLibrary, revisionId: string, previousArtifactIds: Set<string>, context: {
      libraryId: string;
      jobId: string;
      assetId: string;
      /** The job may have committed an atomic replacement before cancellation. */
      preserveLateArtifacts?: boolean;
    }): void;
  assetBelongsToImageSequence(openLibrary: OpenLibrary, assetId: string): boolean;
  artifactsDir(openLibrary: OpenLibrary): string;
  claimsPluginThumbnail(libraryId: string, relativePath: string): boolean;
  thumbnailEligible(libraryId: string, relativePath: string): boolean;
  processModelThumbnailJob(openLibrary: OpenLibrary, input: {
      libraryId: string;
      assetId: string;
      revisionId: string;
      relativeFilePath: string;
      byteSize: number | null;
    }, options: { renderer?: ModelThumbnailRenderer; signal: AbortSignal }): Promise<{ artifactId: string } | null>;
  writeModelThumbnailArtifact(openLibrary: OpenLibrary, input: { libraryId: string; assetId: string; revisionId: string }, frame: { pngBytes: Uint8Array; width: number; height: number }, generatorVersion?: string): { artifactId: string };
  writeModelThumbnailFailure(openLibrary: OpenLibrary, revisionId: string, errorCode: string, generatorVersion?: string): void;
  generatePdfThumbnail(input: { libraryId: string; assetId: string }, openLibrary: OpenLibrary, assetPath: string, revisionId: string, execution: MediaExecutionContext): Promise<{ artifactId: string }>;
  readAssetFontMetadata(assetPath: string): FontMetadata | null;
  generateHtmlThumbnail(input: { libraryId: string; assetId: string }, openLibrary: OpenLibrary, assetPath: string, revisionId: string, execution: MediaExecutionContext, renderer: NonNullable<LibraryServiceOptions['documentThumbnailRenderer']>, options?: {
      readonly sample?: 'font';
      readonly generatorVersion?: string;
      readonly fontMetadata?: FontMetadata | null;
    }): Promise<{ artifactId: string } | null>;
}

export const mediaJobDocumentThumbDomain: MediaJobDocumentThumbPublic & MediaJobDocumentThumbInternal & ThisType<LibraryServiceHost> = {
  /**
   * 摘要内存缓存的有效性 token = 库变更序号 + 忽略规则序号。计数表路径不再做
   * 忽略路径 JOIN，token 仍保留给 GROUP BY 回退路径：忽略规则变化时不得继续
   * 使用带可见性过滤的陈旧 GROUP BY 结果。读路径不抛错。
   */
    mediaJobSummaryToken(this: LibraryServiceHost, openLibrary: OpenLibrary): string | null {
    try {
      const libraryRow = openLibrary.connection
        .prepare('SELECT sequence FROM library_change_sequence WHERE library_id = ?')
        .get(openLibrary.summary.libraryId) as { sequence: number } | undefined;
      const ignoreRow = openLibrary.connection
        .prepare('SELECT sequence FROM browse_change_sequence WHERE library_id = ?')
        .get(openLibrary.summary.libraryId) as { sequence: number } | undefined;
      if (
        !libraryRow || !Number.isSafeInteger(libraryRow.sequence)
        || !ignoreRow || !Number.isSafeInteger(ignoreRow.sequence)
      ) {
        return null;
      }
      return `${libraryRow.sequence}:${ignoreRow.sequence}`;
    } catch {
      return null;
    }
  },

  hasMediaJobStatusCountsTable(this: LibraryServiceHost, openLibrary: OpenLibrary): boolean {
    return columnsFor(openLibrary.connection, 'media_job_status_counts').has('count');
  },

  readMediaJobStatusCountsTable(this: LibraryServiceHost, openLibrary: OpenLibrary): ReturnType<typeof mediaJobCountsFromRows> {
    const rows = openLibrary.connection.prepare(
      'SELECT status, count FROM media_job_status_counts WHERE library_id = ?',
    ).all(openLibrary.summary.libraryId) as Array<{ status: string; count: number }>;
    return mediaJobCountsFromRows(rows);
  },

  hasQueuedPrimaryPreviewJobs(this: LibraryServiceHost, libraryId: string): boolean {
    const openLibrary = this.requireOpenLibrary(libraryId);
    return openLibrary.connection.prepare(
      `SELECT 1 FROM jobs
        WHERE library_id = ? AND status = 'queued'
          AND kind IN ('generate_thumbnail', 'generate_video_poster')
        LIMIT 1`,
    ).get(libraryId) !== undefined;
  },

  listMediaJobs(this: LibraryServiceHost, libraryId: string, options: {
    summaryOnly?: boolean;
    cursor?: MediaJobListCursor;
    limit?: number;
  } = {}): {
    queuePaused: boolean;
    queued: number;
    running: number;
    succeeded: number;
    failed: number;
    paused: number;
    cancelled: number;
    nextCursor: MediaJobListCursor | null;
    hasMore: boolean;
    jobs: Array<{
      jobId: string;
      assetId: string;
      assetName: string | null;
      revisionId: string | null;
      kind: MediaJobKind;
      status: MediaJobStatus;
      progress: number;
      attemptCount: number;
      errorCode: string | null;
      errorDetail: string | null;
      createdAt: string;
      updatedAt: string;
    }>;
  } {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const kindPlaceholders = MEDIA_JOB_KINDS.map(() => '?').join(',');
    // Ignored assets are outside the user's working set.  Do not surface
    // stale rows that were queued before an ignore rule was added (or that
    // were cancelled by the claim-time guard) in the task panel.  The rows
    // stay in SQLite for diagnostics, but they are not actionable media work.
    const visibleJobFilter = `
          AND (j.error_code IS NULL OR j.error_code NOT IN ('ASSET_IGNORED', 'SEQUENCE_MEMBER'))
          AND (j.asset_id IS NULL OR ${this.explicitIgnoreSql(openLibrary.connection, 'a')})`;
    const summaryToken = this.mediaJobSummaryToken(openLibrary);
    const tableCounts = JOB_SUMMARY_CACHE_ENABLED && this.hasMediaJobStatusCountsTable(openLibrary)
      ? this.readMediaJobStatusCountsTable(openLibrary)
      : null;
    let folded = tableCounts;
    if (folded !== null) {
      logMediaJobSummaryEvent({
        source: 'table',
        totalJobs: mediaJobCountTotal(folded),
        epoch: summaryToken ?? 'unavailable',
      });
    } else {
      const summaryRead = JOB_SUMMARY_CACHE_ENABLED && summaryToken !== null
        ? this.mediaJobSummaryCache.read(openLibrary.summary.libraryId, summaryToken)
        : { counts: null, source: 'miss' as const, ageMs: 0, totalJobs: 0 };
      if (summaryRead.counts === null) {
        const countRows = openLibrary.connection.prepare(
          `SELECT status, COUNT(*) AS count FROM jobs
            LEFT JOIN assets a ON a.asset_id = jobs.asset_id
            WHERE jobs.library_id = ? AND jobs.kind IN (${kindPlaceholders})
              AND (jobs.error_code IS NULL OR jobs.error_code NOT IN ('ASSET_IGNORED', 'SEQUENCE_MEMBER'))
              AND (jobs.asset_id IS NULL OR ${this.explicitIgnoreSql(openLibrary.connection, 'a')})
            GROUP BY status`,
        ).all(openLibrary.summary.libraryId, ...MEDIA_JOB_KINDS) as Array<{
          status: string;
          count: number;
        }>;
        folded = mediaJobCountsFromRows(countRows);
        if (summaryToken !== null) {
          this.mediaJobSummaryCache.store(
            openLibrary.summary.libraryId,
            summaryToken,
            folded,
            mediaJobCountTotal(folded),
          );
        }
        logMediaJobSummaryEvent({
          source: summaryToken === null ? 'rebuild-uncached' : 'rebuild',
          totalJobs: mediaJobCountTotal(folded),
          epoch: summaryToken ?? 'unavailable',
        });
      } else {
        folded = summaryRead.counts;
        logMediaJobSummaryEvent({
          source: summaryRead.source,
          ageMs: Math.round(summaryRead.ageMs),
          totalJobs: summaryRead.totalJobs,
        });
      }
    }
    const pageLimit = clampMediaJobListLimit(options.limit);
    const cursorCreatedAt = options.cursor?.createdAt ?? null;
    const cursorJobId = options.cursor?.jobId ?? null;
    const rawRows = options.summaryOnly
      ? []
      : openLibrary.connection.prepare(
        `SELECT j.job_id, j.asset_id, a.relative_file_path AS asset_name, j.revision_id, j.kind, j.status, j.progress,
                 j.attempt_count, j.error_code, j.error_detail, j.created_at, j.updated_at
            FROM jobs j
            LEFT JOIN assets a ON a.asset_id = j.asset_id
           WHERE j.library_id = ? AND j.kind IN (${kindPlaceholders})
             ${visibleJobFilter}
             AND (? IS NULL OR j.created_at < ? OR (j.created_at = ? AND j.job_id < ?))
           ORDER BY j.created_at DESC, j.job_id DESC
           LIMIT ?`,
      ).all(
        openLibrary.summary.libraryId,
        ...MEDIA_JOB_KINDS,
        cursorCreatedAt,
        cursorCreatedAt,
        cursorCreatedAt,
        cursorJobId,
        pageLimit + 1,
      ) as Array<{
        job_id: string;
        asset_id: string;
        asset_name: string | null;
        revision_id: string | null;
        kind: MediaJobKind;
        status: MediaJobStatus;
        progress: number;
        attempt_count: number;
        error_code: string | null;
        error_detail: string | null;
        created_at: string;
        updated_at: string;
      }>;
    const mapped = rawRows.map((row) => ({
      jobId: row.job_id,
      assetId: row.asset_id,
      assetName: row.asset_name ? buildFileName(row.asset_name) : null,
      revisionId: row.revision_id,
      kind: row.kind,
      status: row.status,
      progress: row.progress,
      attemptCount: row.attempt_count,
      errorCode: row.error_code,
      errorDetail: row.error_detail,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }));
    const paged = options.summaryOnly
      ? { page: mapped, nextCursor: null, hasMore: false }
      : sliceMediaJobListPage(mapped, pageLimit);
    return {
      ...folded,
      queuePaused: this.mediaQueueControl(openLibrary).isPaused(),
      nextCursor: paged.nextCursor,
      hasMore: paged.hasMore,
      jobs: paged.page,
    };
  },

  mediaQueueControl(this: LibraryServiceHost, openLibrary: OpenLibrary): MediaQueueControl {
    let control = this.mediaQueueControls.get(openLibrary);
    if (!control) {
      control = new MediaQueueControl(
        // Queue intent is writable truth, never a potentially stale NAS snapshot.
        openLibrary.writeConnection,
        openLibrary.summary.libraryId,
        columnsFor(openLibrary.writeConnection, 'library').has('media_queue_paused')
          && columnsFor(openLibrary.writeConnection, 'jobs').has('media_admission_origin'),
      );
      this.mediaQueueControls.set(openLibrary, control);
    }
    return control;
  },

  isMediaQueuePaused(this: LibraryServiceHost, libraryId: string): boolean {
    return this.mediaQueueControl(this.requireOpenLibrary(libraryId)).isPaused();
  },

  hasExplicitQueuedMediaJobs(this: LibraryServiceHost, libraryId: string, jobKinds: readonly MediaJobKind[] = MEDIA_JOB_KINDS): boolean {
    const openLibrary = this.requireOpenLibrary(libraryId);
    if (jobKinds.length === 0 || !this.mediaQueueControl(openLibrary).supported) return false;
    return openLibrary.writeConnection.prepare(
      `SELECT 1 FROM jobs WHERE library_id = ? AND status = 'queued'
        AND media_admission_origin = 'explicit'
        AND kind IN (${jobKinds.map(() => '?').join(',')}) LIMIT 1`,
    ).get(libraryId, ...jobKinds) !== undefined;
  },

  pauseMediaJobs(this: LibraryServiceHost, libraryId: string, jobIds?: string[]): { pausedCount: number } {
    if (jobIds?.length === 0) throw new TypeError('Media job ids must not be empty.');
    const update = () => this.updateMediaJobStatus(libraryId, ['queued', 'running'], 'paused', jobIds, 'automatic');
    const count = jobIds === undefined
      ? this.mediaQueueControl(this.requireOpenLibrary(libraryId)).change(true, update)
      : update();
    this.mediaJobSummaryCache.invalidate(libraryId);
    this.abortActiveMediaJobs(libraryId, jobIds);
    return { pausedCount: count };
  },

  resumeMediaJobs(this: LibraryServiceHost, libraryId: string, jobIds?: string[]): { resumedCount: number } {
    if (jobIds?.length === 0) throw new TypeError('Media job ids must not be empty.');
    const control = this.mediaQueueControl(this.requireOpenLibrary(libraryId));
    const count = jobIds === undefined
      ? control.change(false, () => this.updateMediaJobStatus(libraryId, ['paused'], 'queued', undefined, 'automatic'))
      : this.updateMediaJobStatus(libraryId, ['paused'], 'queued', jobIds, 'explicit');
    this.mediaJobSummaryCache.invalidate(libraryId);
    return { resumedCount: count };
  },

  cancelMediaJobs(this: LibraryServiceHost, libraryId: string, jobIds?: string[]): { cancelledCount: number } {
    const count = this.updateMediaJobStatus(
      libraryId,
      ['queued', 'paused', 'running'],
      'cancelled',
      jobIds,
    );
    if (count > 0) this.mediaJobSummaryCache.invalidate(libraryId);
    this.abortActiveMediaJobs(libraryId, jobIds);
    return { cancelledCount: count };
  },

  retryMediaJobs(this: LibraryServiceHost, libraryId: string, jobIds: string[]): { retriedCount: number } {
    if (jobIds.length === 0) throw new TypeError('Media job ids must not be empty.');
    const openLibrary = this.requireOpenLibrary(libraryId);
    const explicitOriginSql = this.mediaQueueControl(openLibrary).supported
      ? "media_admission_origin = 'explicit'," : '';
    const retriedCount = sqliteRunInChunks({
      connection: openLibrary.connection,
      values: jobIds,
      buildSql: (placeholders) =>
        `UPDATE jobs SET status = 'queued', ${explicitOriginSql} progress = 0.0, attempt_count = 0,
                error_code = CASE
                  WHEN error_code = '${IMPORTED_THUMBNAIL_NORMALIZATION_JOB}'
                  THEN '${IMPORTED_THUMBNAIL_NORMALIZATION_JOB}'
                  ELSE NULL
                END,
                error_detail = NULL, updated_at = ?
          WHERE library_id = ?
            AND kind IN (${MEDIA_JOB_KINDS.map(() => '?').join(',')})
            AND status = 'failed'
            AND job_id IN (${placeholders})`,
      bind: (chunk) => [
        new Date().toISOString(),
        openLibrary.summary.libraryId,
        ...MEDIA_JOB_KINDS,
        ...chunk,
      ],
    });
    if (retriedCount > 0) this.mediaJobSummaryCache.invalidate(libraryId);
    return { retriedCount };
  },

  updateMediaJobStatus(this: LibraryServiceHost, 
    libraryId: string,
    fromStatuses: string[],
    toStatus: 'paused' | 'queued' | 'cancelled',
    jobIds?: string[],
    origin?: 'automatic' | 'explicit',
  ): number {
    if (jobIds?.length === 0) throw new TypeError('Media job ids must not be empty.');
    const openLibrary = this.requireOpenLibrary(libraryId);
    const selectedIds = jobIds === undefined ? undefined : [...new Set(jobIds)];
    const updateOrigin = origin !== undefined && this.mediaQueueControl(openLibrary).supported;
    const originSql = updateOrigin ? 'media_admission_origin = ?,' : '';
    if (selectedIds === undefined) {
      return openLibrary.connection.prepare(
        `UPDATE jobs SET status = ?, ${originSql} progress = 0.0, updated_at = ?
          WHERE library_id = ?
            AND kind IN (${MEDIA_JOB_KINDS.map(() => '?').join(',')})
            AND status IN (${fromStatuses.map(() => '?').join(',')})`,
      ).run(
        toStatus,
        ...(updateOrigin ? [origin] : []),
        new Date().toISOString(),
        openLibrary.summary.libraryId,
        ...MEDIA_JOB_KINDS,
        ...fromStatuses,
      ).changes;
    }
    return sqliteRunInChunks({
      connection: openLibrary.connection,
      values: selectedIds,
      buildSql: (placeholders) =>
        `UPDATE jobs SET status = ?, ${originSql} progress = 0.0, updated_at = ?
          WHERE library_id = ?
            AND kind IN (${MEDIA_JOB_KINDS.map(() => '?').join(',')})
            AND status IN (${fromStatuses.map(() => '?').join(',')})
            AND job_id IN (${placeholders})`,
      bind: (chunk) => [
        toStatus,
        ...(updateOrigin ? [origin] : []),
        new Date().toISOString(),
        openLibrary.summary.libraryId,
        ...MEDIA_JOB_KINDS,
        ...fromStatuses,
        ...chunk,
      ],
    });
  },

  abortActiveMediaJobs(this: LibraryServiceHost, libraryId: string, jobIds?: string[]): void {
    const selected = jobIds ? new Set(jobIds) : undefined;
    for (const [jobId, active] of this.activeMediaJobs) {
      if (active.libraryId !== libraryId || (selected && !selected.has(jobId))) continue;
      active.controller.abort();
    }
  },

  /**
   * Serpent-4bdd26 收编 codex/large-library-performance@15f3325c：新视口使正在为
   * 旧视口或 startup 回填解码的任务过时。把视口外的 running 预览任务重新排队
   * （abort 让 visible 波立即抢到解码器），取消视口外的 queued 任务防止活动泵
   * 在新视口之前认领它们。后台回填会把 cancelled 行视为可调度并重建——不删除
   * 源文件也不删除 ready artifact。
   */
    interruptThumbnailJobsOutsideViewport(this: LibraryServiceHost, 
    libraryId: string,
    assetIds: readonly string[],
  ): { interruptedCount: number } {
    const selectedIds = [...new Set(assetIds)].slice(0, 300);
    if (selectedIds.length === 0) return { interruptedCount: 0 };
    const openLibrary = this.requireOpenLibrary(libraryId);
    const placeholders = selectedIds.map(() => '?').join(',');
    // Serpent-4bdd26 回归修正（用户报告缩略图生成巨慢）：只中断正在解码的
    // running 任务——这是抢占的全部收益。旧版还 cancel 视口外的 queued 任务，
    // 但后台回填会立刻把它们重建（priority 50），滚动期间形成 cancel→重建→
    // 再 cancel 的写循环，Windows 上每次取消都是一次 journal fsync，吞吐暴跌。
    // queued 任务本就被可见波(350)的优先级压住，无需取消。
    const rows = openLibrary.connection
      .prepare(
        `SELECT job_id, status
           FROM jobs
          WHERE library_id = ?
            AND kind IN ('generate_thumbnail', 'generate_video_poster')
            AND status = 'running'
            AND asset_id NOT IN (${placeholders})`,
      )
      .all(libraryId, ...selectedIds) as Array<{ job_id: string; status: 'running' }>;
    if (rows.length === 0) return { interruptedCount: 0 };

    const now = new Date().toISOString();
    const requeue = openLibrary.connection.prepare(
      "UPDATE jobs SET status = 'queued', updated_at = ? WHERE job_id = ? AND status = 'running'",
    );
    let count = 0;
    openLibrary.connection.transaction(() => {
      for (const row of rows) {
        requeue.run(now, row.job_id);
        count += 1;
      }
    })();
    // Running jobs were requeued; abort their controllers so the decoders stop
    // immediately and the visible wave can claim the freed capacity.
    this.abortActiveMediaJobs(libraryId, rows.map((row) => row.job_id));
    return { interruptedCount: count };
  },

  /**
   * Stop thumbnail/proxy work that may still hold a managed source file open.
   * The queue is concurrent, so aborting the controller alone is not enough:
   * wait for each active job's finally block to run before deleting on disk.
   */
    async cancelMediaJobsForAssets(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    assetIds: readonly string[],
  ): Promise<void> {
    const selectedAssetIds = [...new Set(assetIds)];
    if (selectedAssetIds.length === 0) return;
    const rows = withSqliteInPredicate(
      openLibrary.connection,
      'asset_id',
      selectedAssetIds,
      (sql, params) =>
        openLibrary.connection
          .prepare(
            `SELECT job_id FROM jobs
              WHERE library_id = ?
                AND ${sql}
                AND kind IN (${MEDIA_JOB_KINDS.map(() => '?').join(',')})
                AND status IN ('queued', 'running', 'paused')`,
          )
          .all(
            openLibrary.summary.libraryId,
            ...params,
            ...MEDIA_JOB_KINDS,
          ) as Array<{ job_id: string }>,
    );
    if (rows.length === 0) return;

    const jobIds = rows.map((row) => row.job_id);
    this.updateMediaJobStatus(
      openLibrary.summary.libraryId,
      ['queued', 'running', 'paused'],
      'cancelled',
      jobIds,
    );
    this.abortActiveMediaJobs(openLibrary.summary.libraryId, jobIds);

    const active = jobIds
      .map((jobId) => this.activeMediaJobs.get(jobId))
      .filter(
        (job): job is {
          controller: AbortController;
          libraryId: string;
          assetId: string;
          settled: Promise<void>;
        } => Boolean(job),
      );
    await Promise.all(active.map((job) => job.settled));
  },

  /**
   * Requeue any currently-running media work for `assetIds` and wait for their
   * decoders to drop source file handles before moving or renaming on disk.
   * Unlike `cancelMediaJobsForAssets`, queued work stays intact because the
   * moved assets remain active at their updated paths.
   */
    async drainActiveMediaJobsForAssets(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    assetIds: readonly string[],
  ): Promise<void> {
    if (this.activeMediaJobs.size === 0 || assetIds.length === 0) return;
    const targetAssets = new Set(assetIds);
    const matchingActive: Array<{
      jobId: string;
      controller: AbortController;
      settled: Promise<void>;
    }> = [];
    for (const [jobId, active] of this.activeMediaJobs) {
      if (active.libraryId === openLibrary.summary.libraryId && targetAssets.has(active.assetId)) {
        matchingActive.push({
          jobId,
          controller: active.controller,
          settled: active.settled,
        });
      }
    }
    if (matchingActive.length === 0) return;

    const jobIds = matchingActive.map((item) => item.jobId);
    this.updateMediaJobStatus(
      openLibrary.summary.libraryId,
      ['running'],
      'queued',
      jobIds,
    );
    for (const item of matchingActive) {
      item.controller.abort();
    }
    await Promise.allSettled(matchingActive.map((item) => item.settled));
  },

  /**
   * Abort thumbnail/ffmpeg/sharp work that still holds files under the library
   * root, then wait until those jobs drop their handles. Required before
   * Windows can delete the library directory (Serpent-dfgg).
   */
    async drainLibraryMedia(this: LibraryServiceHost, libraryId: string, timeoutMs?: number): Promise<void> {
    this.abortActiveMediaJobs(libraryId);
    const active = [...this.activeMediaJobs.values()].filter(
      (job) => job.libraryId === libraryId,
    );
    if (active.length === 0) return;
    const settled = Promise.allSettled(active.map((job) => job.settled)).then(() => undefined);
    if (timeoutMs === undefined) {
      // Closing SQLite before a media job's finally block releases its lease
      // can make the lease release touch a dead connection. A normal close is
      // therefore an unbounded safety boundary; callers that are deleting a
      // library may still opt into the existing bounded drain and retry path.
      await settled;
      return;
    }
    await Promise.race([
      settled,
      new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
  },

  mediaJobState(this: LibraryServiceHost, libraryId: string, jobId: string): string | null {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const row = openLibrary.connection.prepare(
      `SELECT status FROM jobs WHERE library_id = ? AND job_id = ?
        AND kind IN (${MEDIA_JOB_KINDS.map(() => '?').join(',')})`,
    ).get(openLibrary.summary.libraryId, jobId, ...MEDIA_JOB_KINDS) as {
      status: string;
    } | undefined;
    return row?.status ?? null;
  },

  mediaArtifactSnapshot(this: LibraryServiceHost, openLibrary: OpenLibrary, revisionId: string): Set<string> {
    const rows = openLibrary.connection.prepare(
      'SELECT artifact_id FROM revision_artifacts WHERE revision_id = ?',
    ).all(revisionId) as Array<{ artifact_id: string }>;
    return new Set(rows.map((row) => row.artifact_id));
  },

  discardLateMediaArtifacts(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    revisionId: string,
    previousArtifactIds: Set<string>,
    context: {
      libraryId: string;
      jobId: string;
      assetId: string;
      /** The job may have committed an atomic replacement before cancellation. */
      preserveLateArtifacts?: boolean;
    },
  ): void {
    if (context.preserveLateArtifacts) return;
    const rows = openLibrary.connection.prepare(
      'SELECT artifact_id, file_path FROM revision_artifacts WHERE revision_id = ?',
    ).all(revisionId) as Array<{ artifact_id: string; file_path: string }>;
    const lateRows = rows.filter((row) => !previousArtifactIds.has(row.artifact_id));
    if (lateRows.length === 0) return;
    openLibrary.connection.transaction(() => {
      const remove = openLibrary.connection.prepare(
        'DELETE FROM revision_artifacts WHERE artifact_id = ?',
      );
      for (const row of lateRows) remove.run(row.artifact_id);
    })();
    for (const row of lateRows) {
      try {
        rmSync(path.join(this.artifactsDir(openLibrary), row.file_path), { force: true });
      } catch (error) {
        this.diagnose('media-job.cancel-cleanup', error, {
          ...context,
          artifactId: row.artifact_id,
        });
      }
    }
  },

  // ── Thumbnails & Artifacts ─────────────────────────────────────────

  /**
   * Resolve the absolute filesystem path for an asset (no MIME lookup).
   */
  /**
   * Quarter-turn a bakeable still image's pixels and record a new revision.
   * Sequences, video, and formats we cannot rewrite return `{ baked: false }`.
   */
    async rotateImageContent(this: LibraryServiceHost, 
    libraryId: string,
    assetId: string,
    direction: 'clockwise' | 'counter-clockwise',
  ): Promise<{ baked: true; revisionId: string } | { baked: false }> {
    const openLibrary = this.requireOpenLibrary(libraryId);
    this.assertLibraryWritable(openLibrary);
    const asset = openLibrary.connection
      .prepare(
        `SELECT asset_id, location_kind, linked_folder_id, relative_file_path,
                current_revision_id, deleted_at, availability
           FROM assets
          WHERE asset_id = ?`,
      )
      .get(assetId) as {
        asset_id: string;
        location_kind: 'managed' | 'linked';
        linked_folder_id: string | null;
        relative_file_path: string;
        current_revision_id: string | null;
        deleted_at: string | null;
        availability: 'available' | 'missing';
      } | undefined;
    if (!asset || asset.deleted_at || asset.availability !== 'available' || !asset.current_revision_id) {
      throw new LibraryServiceError('ASSET_NOT_FOUND');
    }
    if (
      LibraryServiceState.detectMediaType(asset.relative_file_path) !== 'image'
      || !isBakeableStillImageFile(asset.relative_file_path)
      || this.assetBelongsToImageSequence(openLibrary, assetId)
    ) {
      return { baked: false };
    }
    const absolutePath = this.resolveAssetPath(libraryId, assetId);
    const now = new Date().toISOString();
    const revisionId = randomUUID();
    const previousRevisionId = asset.current_revision_id;
    const revisionColumns = columnsFor(openLibrary.connection, 'revisions');
    const record = openLibrary.connection.transaction(() => {
      const stat = statSync(absolutePath);
      const fingerprint = revisionColumns.has('content_fingerprint')
        ? sha256FileAtPath(absolutePath)
        : null;
      if (fingerprint === null) {
        openLibrary.connection
          .prepare(
            `INSERT INTO revisions
               (revision_id, asset_id, parent_revision_id, byte_size, modified_at,
                original_filename, origin, accepted_at)
             VALUES (?, ?, ?, ?, ?, ?, 'replace', ?)`,
          )
          .run(
            revisionId,
            asset.asset_id,
            previousRevisionId,
            stat.size,
            stat.mtime.toISOString(),
            path.posix.basename(asset.relative_file_path),
            now,
          );
      } else {
        openLibrary.connection
          .prepare(
            `INSERT INTO revisions
               (revision_id, asset_id, parent_revision_id, byte_size, modified_at,
                original_filename, origin, accepted_at, content_fingerprint)
             VALUES (?, ?, ?, ?, ?, ?, 'replace', ?, ?)`,
          )
          .run(
            revisionId,
            asset.asset_id,
            previousRevisionId,
            stat.size,
            stat.mtime.toISOString(),
            path.posix.basename(asset.relative_file_path),
            now,
            fingerprint,
          );
      }
      openLibrary.connection
        .prepare(
          `UPDATE assets
              SET current_revision_id = ?, availability = 'available', updated_at = ?
            WHERE asset_id = ?`,
        )
        .run(revisionId, now, asset.asset_id);
      openLibrary.connection
        .prepare(
          `UPDATE revision_artifacts
              SET invalidated_at = ?
            WHERE revision_id = ? AND invalidated_at IS NULL`,
        )
        .run(now, previousRevisionId);
      const insertJob = openLibrary.connection.prepare(
        `INSERT INTO jobs
           (job_id, library_id, asset_id, revision_id, kind, status, priority,
            progress, attempt_count, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'queued', 300, 0.0, 0, ?, ?)`,
      );
      for (const kind of ['generate_thumbnail', 'extract_metadata'] as const) {
        insertJob.run(randomUUID(), libraryId, asset.asset_id, revisionId, kind, now, now);
      }
    });
    try {
      await rotateStillImageFile(absolutePath, direction, () => {
        record();
      });
    } catch (error) {
      throw new LibraryServiceError('LIBRARY_NOT_WRITABLE', { cause: error });
    }
    this.emitClientAssetsChanged(libraryId, 1, true);
    return { baked: true, revisionId };
  },

  assetBelongsToImageSequence(this: LibraryServiceHost, openLibrary: OpenLibrary, assetId: string): boolean {
    if (
      !hasTable(openLibrary.connection, 'asset_sequence_frames')
      || !hasTable(openLibrary.connection, 'asset_sequences')
    ) {
      return false;
    }
    const row = openLibrary.connection
      .prepare(
        `SELECT 1 AS hit FROM asset_sequence_frames WHERE asset_id = ?
         UNION ALL
         SELECT 1 FROM asset_sequences WHERE primary_asset_id = ?
         LIMIT 1`,
      )
      .get(assetId, assetId) as { hit: number } | undefined;
    return row !== undefined;
  },

  resolveAssetPath(this: LibraryServiceHost, libraryId: string, assetId: string): string {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const asset = openLibrary.connection
      .prepare(
        `SELECT a.asset_id, a.location_kind, a.linked_folder_id, a.managed_folder_id,
                a.relative_file_path
           FROM assets a WHERE a.asset_id = ?`,
      )
      .get(assetId) as {
        asset_id: string;
        location_kind: 'managed' | 'linked';
        linked_folder_id: string | null;
        managed_folder_id: string | null;
        relative_file_path: string;
      } | undefined;
    if (!asset) throw new LibraryServiceError('ASSET_NOT_FOUND');
    if (this.isExplicitlyIgnored(
      openLibrary,
      asset.location_kind,
      asset.linked_folder_id,
      asset.relative_file_path,
      'asset',
    )) {
      throw new LibraryServiceError('ASSET_NOT_FOUND');
    }
    if (asset.location_kind === 'managed') {
      return this.folderPath(openLibrary, asset.relative_file_path);
    }
    return this.linkedAssetPath(openLibrary, asset.linked_folder_id, asset.relative_file_path);
  },

  /**
   * Resolve files from an OS-native drag back to current asset ids. The
   * absolute paths are consumed only in Worker; Renderer receives ids only.
   * Matching both managed and linked roots keeps native drags usable for
   * folder moves, collection membership, and trash drops.
   */
    resolveAssetIdsByAbsolutePaths(this: LibraryServiceHost, 
    libraryId: string,
    sourcePaths: readonly string[],
  ): string[] {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const rows = openLibrary.connection
      .prepare(
        `SELECT asset_id, location_kind, linked_folder_id, relative_file_path
           FROM assets
          WHERE deleted_at IS NULL`,
      )
      .all() as Array<{
        asset_id: string;
        location_kind: 'managed' | 'linked';
        linked_folder_id: string | null;
        relative_file_path: string;
      }>;
    const linkedRoots = new Map(
      (
        openLibrary.connection
          .prepare(
            `SELECT folder_id, absolute_root_path
               FROM linked_folders
              WHERE library_id = ? AND status = 'available'`,
          )
          .all(libraryId) as Array<{
          folder_id: string;
          absolute_root_path: string;
        }>
      ).map((row) => [row.folder_id, row.absolute_root_path] as const),
    );
    const root = path.join(openLibrary.summary.libraryPath, 'Assets');
    const key = (input: string): string => {
      const normalized = normalizeAbsolutePath(input);
      if (process.platform !== 'win32') return normalized;
      return normalized
        .split(path.sep)
        .map((segment) => portablePathSegmentIdentity(segment))
        .join('/');
    };
    const byPath = new Map<string, string>();
    for (const row of rows) {
      const base = row.location_kind === 'managed'
        ? root
        : row.linked_folder_id
          ? linkedRoots.get(row.linked_folder_id)
          : undefined;
      if (!base) continue;
      byPath.set(key(path.join(base, ...row.relative_file_path.split('/'))), row.asset_id);
    }
    const resolved: string[] = [];
    const seen = new Set<string>();
    for (const sourcePath of sourcePaths) {
      let assetId: string | undefined;
      try {
        assetId = byPath.get(key(sourcePath));
      } catch {
        continue;
      }
      if (assetId && !seen.has(assetId)) {
        seen.add(assetId);
        resolved.push(assetId);
      }
    }
    return resolved;
  },

  /**
   * Resolve the absolute path of a directory-tree folder (managed or linked)
   * for Main-process shell/clipboard actions (REQ-MENU-006). The value never
   * crosses to the Renderer (REQ-COMMAND-003).
   *
   * Managed folders resolve to the library Assets root + recorded relative
   * path; linked folders resolve to their (canonicalized) root. A folder that
   * is missing on disk — or a linked root that is offline or gone — fails
   * with a typed FOLDER_NOT_FOUND instead of handing Main a dead path. The
   * renderer disables these actions for offline linked folders, so the check
   * here is the defensive boundary for stale state.
   */
    resolveFolderPath(this: LibraryServiceHost, libraryId: string, folderId: string): string {
    const openLibrary = this.requireOpenLibrary(libraryId);
    // Serpent-316493: the folder panel's blank area is the library root — its
    // context menu resolves to the Assets directory that holds top-level files.
    if (isLibraryRootFolderId(folderId)) {
      const assetsPath = path.join(openLibrary.summary.libraryPath, 'Assets');
      if (!directoryExists(assetsPath)) throw new LibraryServiceError('FOLDER_NOT_FOUND');
      return assetsPath;
    }
    const managed = openLibrary.connection
      .prepare('SELECT relative_path FROM managed_folders WHERE folder_id = ?')
      .get(folderId) as { relative_path: string } | undefined;
    if (managed) {
      if (this.explicitFolderIgnored(openLibrary, 'managed', null, managed.relative_path)) {
        throw new LibraryServiceError('FOLDER_NOT_FOUND');
      }
      const targetPath = this.folderPath(openLibrary, managed.relative_path);
      if (!directoryExists(targetPath)) throw new LibraryServiceError('FOLDER_NOT_FOUND');
      return targetPath;
    }
    const linkedScope = this.resolveLinkedFolderScope(openLibrary, folderId);
    if (!linkedScope) throw new LibraryServiceError('FOLDER_NOT_FOUND');
    if (this.explicitFolderIgnored(
      openLibrary,
      'linked',
      linkedScope.linkedFolderId,
      linkedScope.relativePath,
    )) {
      throw new LibraryServiceError('FOLDER_NOT_FOUND');
    }
    if (linkedScope.status === 'offline' || this.linkedRootIsGone(linkedScope.absoluteRootPath)) {
      throw new LibraryServiceError('FOLDER_NOT_FOUND');
    }
    const targetPath = linkedScope.relativePath === ''
      ? linkedScope.absoluteRootPath
      : path.join(linkedScope.absoluteRootPath, ...linkedScope.relativePath.split('/'));
    try {
      return realpathSync(targetPath);
    } catch (error) {
      throw new LibraryServiceError('FOLDER_NOT_FOUND', { cause: error });
    }
  },

  /**
   * Return the .serpent/artifacts directory for an open library.
   */
    artifactsDir(this: LibraryServiceHost, openLibrary: OpenLibrary): string {
    return path.join(openLibrary.summary.libraryPath, '.serpent', 'artifacts');
  },

  /** Extensions a thumbnail provider claimed for this library, without a leading dot. */
    setPluginThumbnailExtensions(this: LibraryServiceHost, libraryId: string, extensions: readonly string[]): boolean {
    const previous = this.pluginThumbnailExtensions.get(libraryId);
    const normalized = new Set<string>();
    for (const value of extensions) {
      const extension = value.trim().replace(/^\./u, '').toLowerCase();
      if (/^[a-z0-9][a-z0-9+_-]*$/u.test(extension)) normalized.add(extension);
    }
    this.pluginThumbnailExtensions.set(libraryId, normalized);
    return [...normalized].some((extension) => !previous?.has(extension));
  },

  claimsPluginThumbnail(this: LibraryServiceHost, libraryId: string, relativePath: string): boolean {
    const extension = path.extname(relativePath).slice(1).toLowerCase();
    return extension.length > 0
      && (this.pluginThumbnailExtensions.get(libraryId)?.has(extension) ?? false);
  },

  thumbnailEligible(this: LibraryServiceHost, libraryId: string, relativePath: string): boolean {
    return this.claimsPluginThumbnail(libraryId, relativePath)
      || LibraryServiceState.supportsThumbnail(relativePath);
  },

  /**
   * Keep the fast visible-thumbnail wave on media that can complete in the
   * Worker. GPU models are rendered through Main's single-flight offscreen
   * window and stay off this wave.
   */
    filterVisibleThumbnailAssetIds(this: LibraryServiceHost, 
    libraryId: string,
    assetIds: readonly string[],
  ): string[] {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const selectedIds = [...new Set(assetIds)].slice(0, THUMBNAIL_VISIBLE_PAGE_SIZE);
    if (selectedIds.length === 0) return [];
    const rows = openLibrary.connection
      .prepare(
        `SELECT asset_id, relative_file_path
           FROM assets
          WHERE asset_id IN (${selectedIds.map(() => '?').join(',')})`,
      )
      .all(...selectedIds) as Array<{
        asset_id: string;
        relative_file_path: string;
      }>;
    const gpuModelIds = new Set(
      rows
        .filter((row) => LibraryServiceState.detectMediaType(row.relative_file_path) === 'model')
        .map((row) => row.asset_id),
    );
    return selectedIds.filter((assetId) => !gpuModelIds.has(assetId));
  },

  // ── Thumbnail Generation Dispatch ─────────────────────────────────

  /**
   * Generate thumbnails/artifacts for an asset, dispatching by media type.
   * Models return null here: their cards render offscreen in Main (slice E).
   */
    async generateThumbnail(this: LibraryServiceHost, input: {
    libraryId: string;
    assetId: string;
  }, execution: MediaExecutionContext = {}): Promise<{ artifactId: string } | null> {
    if (execution.signal?.aborted) {
      throw new DOMException('Media job cancelled before thumbnail generation.', 'AbortError');
    }
    if (mediaResourceGuard.isCoolingDown()) {
      throw new MediaResourceExhaustedError(
        'Native media work is temporarily paused after operating-system resource pressure.',
        'thumbnail',
      );
    }
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const assetPath = this.resolveAssetPath(input.libraryId, input.assetId);

    const mediaType = LibraryServiceState.detectMediaType(assetPath);

    // Get the current revision for this asset
    const assetRow = openLibrary.connection
      .prepare(
        `SELECT a.current_revision_id, r.byte_size AS source_byte_size
           FROM assets a
           LEFT JOIN revisions r ON r.revision_id = a.current_revision_id
          WHERE a.asset_id = ?`,
      )
      .get(input.assetId) as {
        current_revision_id: string | null;
        source_byte_size: number | null;
      } | undefined;
    if (!assetRow?.current_revision_id) throw new LibraryServiceError('ASSET_NOT_FOUND');
    const revisionId = assetRow.current_revision_id;
    const ext = path.extname(assetPath).toLowerCase();
    const imageDecoder = imageDecoderForExtension(ext);
    const viewerDecoder = imageViewerDecoderForExtension(ext);
    if (mediaType === 'other' || (mediaType === 'image' && !imageDecoder)) {
      throw new LibraryServiceError('UNSUPPORTED_MEDIA_TYPE');
    }

    // Models render offscreen in Main (slice E). The explicit command path
    // stays a benign no-op so the card keeps the generic icon.
    if (mediaType === 'model') {
      return null;
    }

    // Online webpage / online video JSON descriptors resolve covers via Main
    // (remote og:image / platform cover / offscreen capture) with offline SVG
    // fallback rendered cleanly through sharp.
    if (isOnlineAssetExtension(assetPath)) {
      return this.generateOnlineAssetThumbnail(
        input,
        openLibrary,
        assetPath,
        revisionId,
        execution,
      );
    }

    // Serpent-8ca259: PDF thumbnails render the first page with pdfjs-dist in
    // the Worker (pure JS, no offscreen window). HTML thumbnails render
    // offscreen in Main through the injected documentThumbnailRenderer.
    // Both are enqueued like any other asset — the enqueue gate must list the
    // document extensions (see enqueueThumbnailJobs supportedExtensions).
    if (mediaType === 'document' && (ext === '.pdf' || ext === '.ai')) {
      return this.generatePdfThumbnail(input, openLibrary, assetPath, revisionId, execution);
    }
    if (mediaType === 'document') {
      const renderer = this.options.documentThumbnailRenderer;
      if (!renderer) return null;
      return this.generateHtmlThumbnail(
        input,
        openLibrary,
        assetPath,
        revisionId,
        execution,
        renderer,
      );
    }

    // Serpent-485aeb: font cards show a real sample line. Main serves a small
    // sample sheet for the font (`sample=font`) and the existing offscreen
    // capture turns it into an artifact, so the Renderer never touches paths.
    // The sheet's label follows the script the font actually covers, which the
    // Worker reads from the font's own `name`/`cmap` tables.
    if (mediaType === 'font') {
      const renderer = this.options.documentThumbnailRenderer;
      if (!renderer) return null;
      const fontMetadata = this.readAssetFontMetadata(assetPath);
      return this.generateHtmlThumbnail(
        input,
        openLibrary,
        assetPath,
        revisionId,
        execution,
        renderer,
        {
          sample: 'font',
          generatorVersion: FONT_THUMBNAIL_GENERATOR_VERSION,
          fontMetadata,
        },
      );
    }

    const isGifAsset = assetPath.toLowerCase().endsWith('.gif');
    const artifactKinds = mediaType === 'video'
      ? [
          ...(execution.includeVideoMetadata === false ? [] : ['extracted_metadata']),
          'video_poster',
        ]
      : mediaType === 'audio'
        // thumbnail = 4:3 grid cover; video_poster = wide viewer strip (Serpent-vlx)
        ? ['extracted_metadata', 'thumbnail', 'video_poster']
      : isGifAsset
        ? ['thumbnail', 'extracted_metadata']
        // Images may also own an extracted motion-photo video (video_poster).
        : ['thumbnail', 'video_poster'];
    openLibrary.connection
      .prepare(
        `UPDATE revision_artifacts
            SET invalidated_at = ?
          WHERE revision_id = ?
            AND kind IN (${artifactKinds.map(() => '?').join(', ')})
            AND invalidated_at IS NULL`,
      )
      .run(new Date().toISOString(), revisionId, ...artifactKinds);

    const colorSpaceOverride = mediaType === 'image'
      ? this.getColorSpaceOverride(openLibrary.connection, input.assetId)
      : null;
    const hasSourceDimensions = Number.isSafeInteger(execution.sourceWidth)
      && Number.isSafeInteger(execution.sourceHeight)
      && execution.sourceWidth! > 0
      && execution.sourceHeight! > 0;
    // RAW files commonly use a TIFF-compatible header. Probe it once before
    // the card route so layout gets source dimensions without making the
    // embedded-JPEG path read the source a second time. A queued card already
    // carrying header dimensions skips this I/O entirely.
    const tiffHeaderSize = (isTiffExtension(ext) || isRawImageExtension(ext))
      && !hasSourceDimensions
      ? await readImageDimensions(assetPath)
      : null;
    const sourceExecution: MediaExecutionContext = {
      ...execution,
      sourceByteSize: execution.sourceByteSize ?? assetRow.source_byte_size,
      sourceWidth: execution.sourceWidth ?? tiffHeaderSize?.width,
      sourceHeight: execution.sourceHeight ?? tiffHeaderSize?.height,
    };
    if (mediaType === 'image' && imageDecoder === 'ffmpeg') {
      return this.generateHeifImage(openLibrary, assetPath, revisionId, 'thumbnail', sourceExecution.signal);
    }
    if (
      mediaType === 'image' &&
      imageDecoder === 'sharp' &&
      viewerDecoder === 'sharp' &&
      (!colorSpaceOverride || !canOverrideImageColorSpace(ext))
    ) {
      return this.generateImageThumbnail(input, openLibrary, assetPath, revisionId, sourceExecution);
    }

    // OIIO owns containers that Chromium cannot open directly, including TGA
    // and TIFF. Decoder choice is format-based, never a guessed source-size
    // or pixel-size threshold; the native tool decides whether the content is
    // actually readable.
    if (mediaType === 'image' && viewerDecoder === 'oiio') {
      // RAW output is already LibRaw/OIIO's display-ready default sRGB and
      // the embedded-JPEG card path does not consume a source colour-space
      // override. Avoid an otherwise redundant native `--info` probe before
      // the bounded embedded preview can be served.
      const colorSpace = isRawImageExtension(ext)
        ? null
        : await this.getImageColorSpace(revisionId, assetPath, 'oiio');
      return this.generateOiiOThumbnail(
        input,
        openLibrary,
        assetPath,
        revisionId,
        { inputColorSpace: colorSpaceOverride ?? colorSpace?.id },
        sourceExecution,
      );
    }

    if (mediaType === 'image' && imageDecoder === 'sharp' && colorSpaceOverride) {
      return this.generateOiiOThumbnail(
        input,
        openLibrary,
        assetPath,
        revisionId,
        { inputColorSpace: colorSpaceOverride },
        sourceExecution,
      );
    }

    if (mediaType === 'video') {
      return this.generateVideoArtifacts(
        input,
        openLibrary,
        assetPath,
        revisionId,
        sourceExecution,
        sourceExecution.includeVideoMetadata !== false,
      );
    }

    if (mediaType === 'audio') {
      return this.generateAudioArtifacts(input, openLibrary, assetPath, revisionId, sourceExecution);
    }

    throw new LibraryServiceError('INTERNAL_ERROR');
  },

  /**
   * Slice E (Serpent-hnmg): offscreen model thumbnail generation for a queue
   * job. The actual GPU render happens in Main (shared offscreen window); the
   * Worker performs the size guard (spec 3D-14), stores the returned PNG as
   * the standard `thumbnail` artifact, and records typed failures so the
   * queue dedupes and the card keeps the generic 3D icon (never a badge —
   * MODEL_* and FBX_* codes are benign-suppressed in thumbnail-support.ts).
   */
    async processModelThumbnailJob(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    input: {
      libraryId: string;
      assetId: string;
      revisionId: string;
      relativeFilePath: string;
      byteSize: number | null;
    },
    options: { renderer?: ModelThumbnailRenderer; signal: AbortSignal },
  ): Promise<{ artifactId: string } | null> {
    // No renderer wired (direct unit harness / legacy): keep the benign
    // no-op so thumbnailStatus stays null and nothing is written.
    if (!options.renderer) return null;

    const outcome = await options.renderer({
      libraryId: input.libraryId,
      assetId: input.assetId,
      revisionId: input.revisionId,
      relativeFilePath: input.relativeFilePath,
      byteSize: input.byteSize,
      signal: options.signal,
    });
    if (options.signal.aborted) {
      throw new DOMException('Model thumbnail cancelled during render.', 'AbortError');
    }
    if (outcome.status === 'failed') {
      if (outcome.errorCode === 'FBX_RESOURCE_EXHAUSTED') {
        throw new MediaResourceExhaustedError(
          'FBX conversion stopped because of host resource pressure.',
          'fbx',
          outcome.reason === undefined ? undefined : new Error(outcome.reason),
        );
      }
      this.writeModelThumbnailFailure(openLibrary, input.revisionId, outcome.errorCode);
      // The typed code lives on the failed artifact (the job's error_code);
      // the throw only routes into the queue's failure path.
      throw new LibraryServiceError('INTERNAL_ERROR', {
        reason: 'MEDIA_PROCESSING_FAILED',
        ...(outcome.errorCode === 'FBX_LIMIT_EXCEEDED'
          ? { cause: new MediaInputCapacityError(outcome.reason ?? outcome.errorCode) }
          : outcome.reason === undefined ? {} : { cause: new Error(outcome.reason) }),
      });
    }
    if ('frames' in outcome) {
      // Multi-view renders are consumed by the AI analysis path
      // (renderModelViewsSheet); a thumbnail job receiving frames is a bug.
      throw new LibraryServiceError('INTERNAL_ERROR', {
        reason: 'MEDIA_PROCESSING_FAILED',
      });
    }
    return this.writeModelThumbnailArtifact(
      openLibrary,
      input,
      outcome,
      MODEL_THUMBNAIL_GENERATOR_VERSION,
    );
  },

  /**
   * Render the AI four-view sheet for a model asset: four camera views
   * (斜45°/正视/侧视/俯视) rendered offscreen, tiled into a 1×4 strip
   * (≤2048 wide) and returned as PNG bytes. Not persisted — each analysis
   * re-renders so no schema migration is needed for the sheet kind.
   */
    async renderModelViewsSheet(this: LibraryServiceHost, 
    input: { libraryId: string; assetId: string },
    signal: AbortSignal,
    options: {
      modelAiViewsRenderer?: (
        input: ModelThumbnailRendererInput,
      ) => Promise<ModelThumbnailRenderOutcome>;
    } = {},
  ): Promise<{ pngBytes: Uint8Array; mime: string }> {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const renderer = options.modelAiViewsRenderer ?? this.modelAiViewsRenderer;
    const asset = openLibrary.connection
      .prepare(
        'SELECT relative_file_path, current_revision_id FROM assets WHERE asset_id = ?',
      )
      .get(input.assetId) as {
        relative_file_path: string;
        current_revision_id: string | null;
      } | undefined;
    if (!asset || !renderer) {
      throw new LibraryServiceError('AI_ANALYSIS_FAILED', { reason: 'THUMBNAIL_REQUIRED' });
    }
    const views: ReadonlyArray<readonly [number, number, number]> = [
      [0.6708203932499369, 0.5031153024374527, 0.6708203932499369], // 斜45°
      [0, 0, 1],   // 正视
      [1, 0, 0],   // 侧视
      [0, 1, 0],   // 俯视
    ];
    const outcome = await renderer({
      libraryId: input.libraryId,
      assetId: input.assetId,
      revisionId: asset.current_revision_id ?? '',
      relativeFilePath: asset.relative_file_path,
      byteSize: null,
      signal,
      views,
    });
    if (outcome.status === 'failed' || !('frames' in outcome)) {
      throw new LibraryServiceError('AI_ANALYSIS_FAILED', { reason: 'THUMBNAIL_REQUIRED' });
    }
    const frames = outcome.frames;
    // 1×4 strip, left to right: 斜45°/正视/侧视/俯视 (each frame ≤512 wide).
    const tiledResult = await runSharpDecoder(signal, undefined, async () => {
      const sharp = this.options.sharpFn ?? requireSharp();
      return sharp(
        Buffer.concat(frames.map((frame) => Buffer.from(frame.pngBytes))),
      ).composite(
        frames.map((frame, index) => ({
          input: Buffer.from(frame.pngBytes),
          left: index * frame.width,
          top: 0,
        })),
      ).png!().toBuffer!();
    }, {
      sourceByteSize: frames.reduce((total, frame) => total + frame.pngBytes.byteLength, 0),
      width: frames.reduce((total, frame) => total + frame.width, 0),
      height: 512,
    });
    return { pngBytes: tiledResult as Buffer, mime: 'image/png' };
  },

  /** Persist an offscreen-rendered model thumbnail as the standard artifact. */
    writeModelThumbnailArtifact(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    input: { libraryId: string; assetId: string; revisionId: string },
    frame: { pngBytes: Uint8Array; width: number; height: number },
    generatorVersion: string = MODEL_THUMBNAIL_GENERATOR_VERSION,
  ): { artifactId: string } {
    const bytes = frame.pngBytes;
    if (
      bytes.byteLength < 8
      || !Number.isInteger(frame.width)
      || !Number.isInteger(frame.height)
    ) {
      throw new LibraryServiceError('INTERNAL_ERROR', {
        reason: 'MEDIA_PROCESSING_FAILED',
      });
    }
    const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    for (let index = 0; index < signature.length; index += 1) {
      if (bytes[index] !== signature[index]) {
        throw new LibraryServiceError('INTERNAL_ERROR', {
          reason: 'MEDIA_PROCESSING_FAILED',
        });
      }
    }

    const artifactId = randomUUID();
    const artifactRelPath = `${artifactId}.png`;
    const artifactAbsPath = path.join(this.artifactsDir(openLibrary), artifactRelPath);
    mkdirSync(this.artifactsDir(openLibrary), { recursive: true });
    writeFileSync(artifactAbsPath, bytes, { flag: 'wx' });
    const now = new Date().toISOString();
    openLibrary.connection.transaction(() => {
      openLibrary.connection
        .prepare(
          `UPDATE revision_artifacts
              SET invalidated_at = ?
            WHERE revision_id = ? AND kind = 'thumbnail' AND invalidated_at IS NULL`,
        )
        .run(now, input.revisionId);
      openLibrary.connection
        .prepare(
          `INSERT INTO revision_artifacts
             (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
              width, height, generator_version, status, generated_at)
           VALUES (?, ?, 'thumbnail', 'image/png', ?, ?, ?, ?, ?, 'ready', ?)`,
        )
        .run(
          artifactId,
          input.revisionId,
          bytes.byteLength,
          artifactRelPath,
          frame.width,
          frame.height,
          generatorVersion,
          now,
        );
    })();
    return { artifactId };
  },

  /**
   * Terminal failed-artifact row for a model (dedupes re-enqueue and feeds
   * the thumbnailStatus map). No file is written; failed artifacts are never
   * served.
   */
    writeModelThumbnailFailure(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    revisionId: string,
    errorCode: string,
    generatorVersion: string = MODEL_THUMBNAIL_GENERATOR_VERSION,
  ): void {
    const artifactId = randomUUID();
    openLibrary.connection
      .prepare(
        `INSERT INTO revision_artifacts
           (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
            generator_version, status, error_code, generated_at)
         VALUES (?, ?, 'thumbnail', 'image/png', 0, ?, ?, 'failed', ?, ?)`,
      )
      .run(
        artifactId,
        revisionId,
        `${artifactId}.png`,
        generatorVersion,
        errorCode,
        new Date().toISOString(),
      );
  },

  /** Media-type lookup for a single asset (used by the direct thumbnail path). */
    isModelAsset(this: LibraryServiceHost, libraryId: string, assetId: string): boolean {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const row = openLibrary.connection
      .prepare('SELECT relative_file_path FROM assets WHERE asset_id = ?')
      .get(assetId) as { relative_file_path: string } | undefined;
    return (
      row !== undefined
      && LibraryServiceState.detectMediaType(row.relative_file_path) === 'model'
    );
  },

  /**
   * Render the first page of a PDF, or PDF-compatible AI file, to a standard
   * thumbnail artifact with pdfjs-dist + @napi-rs/canvas.
   * The render result is written through the same revision_artifacts pipeline
   * as image thumbnails, so cards/Inspector/hover work unchanged.
   */
    async generatePdfThumbnail(this: LibraryServiceHost, 
    input: { libraryId: string; assetId: string },
    openLibrary: OpenLibrary,
    assetPath: string,
    revisionId: string,
    execution: MediaExecutionContext,
  ): Promise<{ artifactId: string }> {
    const artifactId = randomUUID();
    const artifactsDir = this.artifactsDir(openLibrary);
    mkdirSync(artifactsDir, { recursive: true });
    const artifactRelPath = `${artifactId}.jpg`;
    const artifactAbsPath = path.join(artifactsDir, artifactRelPath);

    try {
      if (
        path.extname(assetPath).toLowerCase() === '.ai'
        && !hasPdfCompatibleIllustratorHeader(assetPath)
      ) {
        throw new Error('Illustrator file has no PDF-compatible representation.');
      }
      const pdfBytes = readFileSync(assetPath);
      if (pdfBytes.length === 0) {
        throw new Error('PDF file is empty.');
      }
      if (execution.signal?.aborted) {
        throw new DOMException('Media job cancelled before PDF load.', 'AbortError');
      }
      // pdfjs-dist 6.x ships an ESM build; load lazily so Worker startup is
      // unaffected when no PDFs are queued. The legacy build runs in Node.
      // Electron's bundled Node predates DOMMatrix (added in Node 24), and
      // pdfjs instantiates `new DOMMatrix` at module scope — importing it
      // without a polyfill crashes the whole Library Worker (Serpent-8ca259).
      // @napi-rs/canvas ships matching geometry classes; install them as
      // globals before pdfjs loads.
      const {
        createCanvas,
        DOMMatrix,
        DOMPoint,
        DOMRect,
        Path2D,
        ImageData,
      } = await import('@napi-rs/canvas');
      const workerGlobal = globalThis as {
        DOMMatrix?: unknown;
        DOMPoint?: unknown;
        DOMRect?: unknown;
        Path2D?: unknown;
        ImageData?: unknown;
      };
      if (workerGlobal.DOMMatrix === undefined) {
        Object.assign(globalThis, { DOMMatrix, DOMPoint, DOMRect });
      }
      if (workerGlobal.Path2D === undefined) {
        Object.assign(globalThis, { Path2D });
      }
      if (workerGlobal.ImageData === undefined) {
        Object.assign(globalThis, { ImageData });
      }
      const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
      // The bundled pdfjs defaults workerSrc to "./pdf.worker.mjs" relative to
      // its chunk, which does not exist in the build directory; the fake
      // worker then fails to load the worker module. Point at the real module
      // shipped next to the package (resolved from the bundle's location).
      const { createRequire } = await import('node:module');
      const { pathToFileURL } = await import('node:url');
      const requireFromBundle = createRequire(__filename);
      pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(
        requireFromBundle.resolve('pdfjs-dist/legacy/build/pdf.worker.mjs'),
      ).href;
      // pdfjs 6.x 把 wasm（jbig2/openjpeg）、cmaps、standard_fonts 放在
      // pdfjs-dist 顶层资源目录，不在 pdf.worker.mjs 同目录；不显式提供
      // wasmUrl 时，含 JBIG2 压缩图片的 PDF（扫描论文常见）无法解码
      // （ERR_MODULE_NOT_FOUND nulljbig2_nowasm_fallback.js），缩略图生成
      // 失败 → 文件夹封面反复失效重试。getDocument 的 URL 需以 / 结尾。
      const pdfjsRoot = path.dirname(requireFromBundle.resolve('pdfjs-dist/package.json'));
      const wasmUrl = pathToFileURL(`${pdfjsRoot}/wasm/`).href;
      const cMapUrl = pathToFileURL(`${pdfjsRoot}/cmaps/`).href;
      const standardFontDataUrl = pathToFileURL(`${pdfjsRoot}/standard_fonts/`).href;
      // Vite bundling breaks pdfjs's own node_utils bootstrap (it calls
      // createRequire(import.meta.url), which is undefined in the CJS
      // bundle), so internal image painting would hit the DOM canvas factory
      // and crash. Provide an explicit @napi-rs/canvas-backed factory class;
      // pdfjs instantiates it with `new CanvasFactory({ ownerDocument,
      // enableHWA })`.
      class NapiCanvasFactory {
        constructor(options: { ownerDocument?: unknown; enableHWA?: boolean } = {}) {
          void options;
        }
        create(width: number, height: number) {
          const canvas = createCanvas(width, height);
          return { canvas, context: canvas.getContext('2d') };
        }
        reset(
          canvasAndContext: { canvas: { width: number; height: number }; context: unknown },
          width: number,
          height: number,
        ) {
          canvasAndContext.canvas.width = width;
          canvasAndContext.canvas.height = height;
        }
        destroy(canvasAndContext: { canvas: { width: number; height: number }; context: unknown }) {
          // @napi-rs/canvas canvases are garbage-collected; no explicit disposal.
          void canvasAndContext;
        }
      }
      const loadingTask = pdfjs.getDocument({
        data: new Uint8Array(pdfBytes),
        CanvasFactory: NapiCanvasFactory,
        wasmUrl,
        cMapUrl,
        standardFontDataUrl,
      });
      const pdfDocument = await loadingTask.promise;
      try {
        const page = await pdfDocument.getPage(1);
        // Render at a fixed 1024px-longest-edge for a crisp 512 card after
        // sharp downscale (pdfjs viewport units are PDF points, 72dpi).
        const baseViewport = page.getViewport({ scale: 1 });
        const longestEdge = Math.max(baseViewport.width, baseViewport.height);
        const scale = longestEdge > 0 ? 1024 / longestEdge : 1;
        const viewport = page.getViewport({ scale });
        const canvas = createCanvas(
          Math.max(1, Math.ceil(viewport.width)),
          Math.max(1, Math.ceil(viewport.height)),
        );
        const context = canvas.getContext('2d');
        await page.render({
          canvas: canvas as never,
          canvasContext: context as never,
          viewport,
        }).promise;
        if (execution.signal?.aborted) {
          throw new DOMException('Media job cancelled after PDF render.', 'AbortError');
        }
        const pngBuffer = canvas.toBuffer('image/png');
        const width = Math.round(viewport.width);
        const height = Math.round(viewport.height);
        await runSharpDecoder(
          execution.signal,
          execution.lane,
          async () => {
            const sharp = this.options.sharpFn ?? requireSharp();
            await sharp(pngBuffer)
              .rotate()
              .toColourspace('srgb')
              .resize({ width: 512, height: 512, fit: 'inside', withoutEnlargement: true })
              .jpeg({ quality: 72 })
              .toFile(artifactAbsPath);
          },
          { sourceByteSize: pngBuffer.byteLength, width, height },
        );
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
            width || null,
            height || null,
            `pdfjs@${pdfjs.version ?? '6'}`,
            new Date().toISOString(),
          );
        return { artifactId };
      } finally {
        await loadingTask.destroy();
      }
    } catch (error) {
      // Failed PDF artifacts must land in revision_artifacts so the card shows
      // the failure badge and repair can re-run, mirroring image failures.
      try {
        openLibrary.connection
          .prepare(
            `INSERT INTO revision_artifacts
               (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
                width, height, generator_version, status, error_code, generated_at)
             VALUES (?, ?, 'thumbnail', 'application/pdf', 0, ?, NULL, NULL, ?, 'failed', ?, ?)`,
          )
          .run(
            artifactId,
            revisionId,
            artifactRelPath,
            `pdfjs@failed`,
            'UNSUPPORTED_FORMAT',
            new Date().toISOString(),
          );
      } catch {
        // Preserve the original error if the failure record itself fails.
      }
      throw error;
    }
  },

  /**
   * Serpent-8ca259: HTML thumbnail via the injected Main offscreen capture.
   * The PNG is downscaled with sharp and stored as a standard thumbnail
   * artifact; a null render or a failed record keeps the card on the generic
   * file icon (never `failed` for a benign missing renderer).
   */
  /**
   * Serpent-485aeb: font metadata for an asset path, or null when the file is
   * unreadable/not a font. Never throws: an unparsable font only costs the
   * sample sheet its label.
   */
    readAssetFontMetadata(this: LibraryServiceHost, assetPath: string): FontMetadata | null {
    return readFontMetadata(assetPath);
  },

  async generateHtmlThumbnail(this: LibraryServiceHost, 
    input: { libraryId: string; assetId: string },
    openLibrary: OpenLibrary,
    assetPath: string,
    revisionId: string,
    execution: MediaExecutionContext,
    renderer: NonNullable<LibraryServiceOptions['documentThumbnailRenderer']>,
    options?: {
      readonly sample?: 'font';
      readonly generatorVersion?: string;
      readonly fontMetadata?: FontMetadata | null;
    },
  ): Promise<{ artifactId: string } | null> {
    const sampleQuery =
      options?.sample === 'font'
        ? `&sample=font${fontSampleQuerySuffix(options.fontMetadata ?? null)}`
        : '';
    const url = `serpent://source/${encodeURIComponent(input.libraryId)}/${encodeURIComponent(input.assetId)}?revision=${encodeURIComponent(revisionId)}${sampleQuery}`;
    if (execution.signal?.aborted) {
      throw new DOMException('Media job cancelled before HTML render.', 'AbortError');
    }
    const rendered = await renderer({
      libraryId: input.libraryId,
      assetId: input.assetId,
      revisionId,
      url,
      width: DOCUMENT_THUMBNAIL_WIDTH,
      // 字体样张按 16:9 采集（用户反馈：卡片封面不要 4:3）。
      ...(options?.sample === 'font' ? { height: FONT_THUMBNAIL_HEIGHT } : {}),
      signal: execution.signal,
    });
    if (!rendered) return null;
    if (execution.signal?.aborted) {
      throw new DOMException('Media job cancelled after HTML render.', 'AbortError');
    }

    const artifactId = randomUUID();
    const artifactsDir = this.artifactsDir(openLibrary);
    mkdirSync(artifactsDir, { recursive: true });
    const artifactRelPath = `${artifactId}.jpg`;
    const artifactAbsPath = path.join(artifactsDir, artifactRelPath);
    await runSharpDecoder(
      execution.signal,
      execution.lane,
      async () => {
        const sharp = this.options.sharpFn ?? requireSharp();
        await sharp(Buffer.from(rendered.png))
          .rotate()
          .toColourspace('srgb')
          .resize({ width: 512, height: 512, fit: 'inside', withoutEnlargement: true })
          .jpeg({ quality: 72 })
          .toFile(artifactAbsPath);
      },
      {
        sourceByteSize: rendered.png.byteLength,
        width: rendered.width,
        height: rendered.height,
      },
    );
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
        rendered.width || null,
        rendered.height || null,
        options?.generatorVersion ?? DOCUMENT_THUMBNAIL_GENERATOR_VERSION,
        new Date().toISOString(),
      );
    return { artifactId };
  },
};
