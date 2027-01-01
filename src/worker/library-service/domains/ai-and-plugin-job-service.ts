import { randomUUID } from 'node:crypto';
import { sanitizeAiDescription } from '../../../shared/ai-analysis-settings';
import { hasTable, selectColumns } from '../../lenient-columns';
import { LibraryServiceError, type OpenLibrary } from '../infra/domain-models-and-errors';
import { sqliteAllInChunks, sqliteInPlaceholders, sqliteRunInChunks, withSqliteInPredicate } from '../../sqlite-in';
import { IMAGE_EXTENSIONS, MODEL_EXTENSIONS, VIDEO_EXTENSIONS } from '../../../shared/media-formats';
import path from 'node:path';
import { IMPORTED_THUMBNAIL_NORMALIZATION_JOB } from '../../imported-thumbnail-policy';
import { EXPLICIT_PROXY_FALLBACK_MARKER } from '../../artifact-policy';
import { buildFileName } from '../infra/database-migrations';
import { cancelPluginJobRecord, claimNextPluginJobRecord, completePluginJobRecord, enqueuePluginJobRecord, listPluginJobRecords, pausePluginJobRecord, pausePluginJobsForOwners as pausePluginJobRowsForOwners, reportPluginJobProgress, resumePluginJobRecord, retryPluginJobRecord } from '../../plugin-job-repository';
import { materializePluginDerivedFields as materializePluginDerivedFieldRows, queryPluginDerivedFields as queryPluginDerivedFieldRows } from '../../plugin-derived-field-repository';
import { deletePluginAssetData as deletePluginAssetDataRow, getPluginAssetData as getPluginAssetDataRow, listPluginAssetDataKeys as listPluginAssetDataKeyRows, setPluginAssetData as setPluginAssetDataRow } from '../../plugin-asset-data-repository';
import type { PluginJobCheckpoint, PluginJobHandlerCapabilities, PluginJobItemResult, PluginJobRecord, PluginJobRecoveryStrategy } from '../../../plugins/plugin-jobs';
import type { PluginProviderFieldType } from '../../../plugins/plugin-providers';
import type { LibraryServiceHost } from '../service-host';

export interface AiPluginJobPublic {
  writeAiAnalysisResult(input: {
    libraryId: string;
    assetId: string;
    description?: string;
    tags?: string[];
    /** Aesthetic score 1–5 as string or number; AI layer only. */
    rating?: number | string | null;
    modelId: string;
    modelVersion: string;
    guardJobId?: string;
    enabledFields: {
      description: boolean;
      tags: boolean;
      rating: boolean;
    };
  }): { tagsWritten: string[]; fieldsWritten: string[]; committed: boolean };
  setAiContent(input: {
    libraryId: string;
    assetId: string;
    description?: string | null;
    tags?: string[];
    rating?: number | null;
    modelVersion?: string;
  }): {
    assetId: string;
    description: string | null;
    tags: string[];
    rating: number | null;
    modelVersion: string | null;
  };
  getAiContent(libraryId: string, assetId: string): Array<{
    fieldName: string;
    value: string;
    modelId: string;
    modelVersion: string;
    generatedAt: string;
  }>;
  listAiTagNames(libraryId: string, assetId: string): string[];
  getAiTagModelVersion(libraryId: string, assetId: string): string | null;
  clearAiContent(input: {
    libraryId: string;
    scope: {
      kind: 'asset' | 'selection' | 'folder' | 'library';
      assetIds?: string[];
      folderId?: string;
    };
    confirm: boolean;
    /** Omit to clear every AI layer; otherwise only the listed layers. */
    fields?: Array<'description' | 'rating' | 'tags'>;
  }): { clearedCount: number; affectedAssetIds: string[] };
  pendingAiAssets(input: {
    libraryId: string;
    assetIds: string[];
  }): string[];
  enqueueAiAnalysisJobs(input: {
    libraryId: string;
    assetIds?: string[];
    folderId?: string;
    resumePaused?: boolean;
    forceExisting?: boolean;
  }): {
    enqueued: number;
    jobIds: string[];
    alreadyPendingJobIds: string[];
    skippedAssetIds: string[];
  };
  claimNextAiJob(libraryId: string, excludedJobIds?: string[]): {
    jobId: string;
    assetId: string;
    kind: 'ai.image.analysis' | 'ai.video.analysis';
    attemptCount: number;
  } | null;
  completeAiJob(libraryId: string, jobId: string): void;
  getAiJobState(libraryId: string, jobId: string): string | null;
  failAiJob(libraryId: string, jobId: string, failure: {
      errorCode: string;
      retryable: boolean;
      maxAttempts?: number;
      /** Redacted user/developer-facing detail (Serpent-iokf). */
      errorDetail?: string | null;
    }): { status: 'queued' | 'failed' };
  pauseJobs(libraryId: string, jobIds?: string[]): { pausedCount: number };
  resumeJobs(libraryId: string, jobIds?: string[]): { resumedCount: number };
  cancelJobs(libraryId: string, jobIds?: string[]): { cancelledCount: number };
  cancelAiJobsForAssets(libraryId: string, assetIds: readonly string[], errorCode?: string): string[];
  retryJobs(libraryId: string, jobIds: string[]): { retriedCount: number };
  getAiJobStatus(libraryId: string, jobIds?: string[]): {
    queued: number;
    running: number;
    succeeded: number;
    failed: number;
    paused: number;
    cancelled: number;
    jobs: Array<{
      jobId: string;
      assetId: string;
      assetName: string | null;
      kind: 'ai.image.analysis' | 'ai.video.analysis';
      status: 'queued' | 'running' | 'paused' | 'succeeded' | 'failed' | 'cancelled';
      errorCode: string | null;
      errorDetail: string | null;
      updatedAt: string;
    }>;
  };
  enqueuePluginJob(input: {
    libraryId: string;
    ownerPluginId: string;
    ownerPackageHash: string;
    ownerPluginInstanceId: string;
    ownerScope: 'library' | 'global';
    ownerLibraryId: string;
    pluginHandlerId: string;
    payload?: Record<string, unknown>;
    recoveryStrategy: PluginJobRecoveryStrategy;
    priority?: number;
  }): PluginJobRecord;
  listPluginJobs(libraryId: string): PluginJobRecord[];
  claimNextPluginJob(input: {
    libraryId: string;
    ownerPluginId: string;
    ownerPackageHash: string;
    ownerPluginInstanceId: string;
    ownerScope: 'library' | 'global';
    ownerLibraryId: string;
  }): PluginJobRecord | null;
  completePluginJob(input: {
    libraryId: string;
    jobId: string;
    ownerPluginId: string;
    ownerPackageHash: string;
    ownerPluginInstanceId: string;
    ownerScope: 'library' | 'global';
    ownerLibraryId: string;
    status: 'succeeded' | 'failed' | 'cancelled';
    errorCode?: string;
    errorDetail?: string;
    progress?: number;
    completed?: number;
    total?: number;
    phase?: string;
    message?: string;
    itemResults?: PluginJobItemResult[];
    failedAssetIds?: string[];
    retryInput?: Record<string, unknown>;
    checkpoint?: PluginJobCheckpoint;
  }): PluginJobRecord | null;
  controlPluginJob(input: {
    libraryId: string;
    jobId: string;
    action: 'cancel' | 'pause' | 'resume' | 'retry';
    ownerPluginId: string;
    ownerPackageHash: string;
    ownerPluginInstanceId: string;
    ownerScope: 'library' | 'global';
    ownerLibraryId: string;
    reason?: string;
    retryInput?: Record<string, unknown>;
    capabilities?: PluginJobHandlerCapabilities;
    checkpoint?: PluginJobCheckpoint;
  }): PluginJobRecord | null;
  reportPluginJobProgress(input: {
    libraryId: string;
    jobId: string;
    ownerPluginId: string;
    ownerPackageHash: string;
    ownerPluginInstanceId: string;
    ownerScope: 'library' | 'global';
    ownerLibraryId: string;
    completed: number;
    total: number;
    phase: string;
    message: string;
    progress?: number;
  }): PluginJobRecord | null;
  pausePluginJobsForOwners(input: {
    libraryId: string;
    owners: ReadonlyArray<{ pluginId: string; packageHash?: string }>;
    errorCode?: string;
    errorDetail?: string;
  }): number;
  materializePluginDerivedFields(input: {
    libraryId: string;
    pluginId: string;
    packageHash: string;
    fieldId: string;
    fieldType: PluginProviderFieldType;
    values: ReadonlyArray<{ assetId: string; value: string | number | boolean | null }>;
  }): { writtenCount: number; fieldKey: string };
  queryPluginDerivedFields(input: {
    libraryId: string;
    pluginId: string;
    packageHash: string;
    fieldId: string;
    operator: 'equals' | 'contains' | 'gt' | 'gte' | 'lt' | 'lte';
    value: string | number | boolean | null;
    limit?: number;
    offset?: number;
  }): { assetIds: string[]; total: number };
  getPluginAssetData(input: {
    libraryId: string;
    assetId: string;
    pluginId: string;
    key: string;
  }): { value: unknown | null; updatedAt: string | null };
  setPluginAssetData(input: {
    libraryId: string;
    assetId: string;
    pluginId: string;
    key: string;
    value: unknown;
  }): { ok: true; updatedAt: string };
  deletePluginAssetData(input: {
    libraryId: string;
    assetId: string;
    pluginId: string;
    key: string;
  }): { deleted: boolean };
  listPluginAssetDataKeys(input: {
    libraryId: string;
    assetId: string;
    pluginId: string;
  }): { keys: string[] };
}

export interface AiPluginJobInternal {
  recoverInterruptedAiJobs(openLibrary: OpenLibrary): void;
  recoverInterruptedThumbnailJobs(openLibrary: OpenLibrary): void;
  retireLegacyGifProxyJobs(openLibrary: OpenLibrary): void;
  cancelAiJobsForAssetsInDb(openLibrary: OpenLibrary, assetIds: readonly string[], errorCode?: string): string[];
  updateJobStatus(conn: { prepare(sql: string): { run(...params: unknown[]): { changes: number }; get(...params: unknown[]): unknown; all(...params: unknown[]): unknown[] } }, libId: string, fromStatuses: string[], toStatus: string, jobIds?: string[]): { count: number };
}

export const aiPluginJobDomain: AiPluginJobPublic & AiPluginJobInternal & ThisType<LibraryServiceHost> = {
  /**
   * Atomically write AI-generated content for an asset.
   * For tags: find-or-create by NOCASE name, then INSERT OR IGNORE into ai_asset_tags.
   * For description/rating: DELETE old row(s) + INSERT new row in ai_content
   *   (one row per (asset_id, field_name)). Never writes human asset_metadata.rating.
   * After writing, sync the asset's FTS search content.
   */
    writeAiAnalysisResult(this: LibraryServiceHost, input: {
    libraryId: string;
    assetId: string;
    description?: string;
    tags?: string[];
    /** Aesthetic score 1–5 as string or number; AI layer only. */
    rating?: number | string | null;
    modelId: string;
    modelVersion: string;
    guardJobId?: string;
    enabledFields: {
      description: boolean;
      tags: boolean;
      rating: boolean;
    };
  }): { tagsWritten: string[]; fieldsWritten: string[]; committed: boolean } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const now = new Date().toISOString();
    const tagsWritten: string[] = [];
    const fieldsWritten: string[] = [];

    const revisionRow = openLibrary.connection
      .prepare('SELECT current_revision_id FROM assets WHERE asset_id = ?')
      .get(input.assetId) as { current_revision_id: string | null } | undefined;
    const revisionId = revisionRow?.current_revision_id ?? null;

    const committed = openLibrary.connection.transaction(() => {
      if (input.guardJobId) {
        const job = openLibrary.connection.prepare(
          "SELECT status FROM jobs WHERE library_id = ? AND job_id = ? AND status = 'running'",
        ).get(openLibrary.summary.libraryId, input.guardJobId);
        if (!job) return false;
      }
      // A successful analysis replaces the complete enabled AI layer. Clear
      // old tags even when the provider returns an empty list so stale model
      // output cannot survive a re-analysis.
      if (input.enabledFields.tags) {
        openLibrary.connection
          .prepare(`DELETE FROM ai_asset_tags WHERE asset_id = ? AND tag_id NOT IN (
            SELECT t.tag_id FROM json_each(?) n JOIN tags t ON t.name = n.value COLLATE NOCASE WHERE t.library_id = ?
          )`)
          .run(input.assetId, JSON.stringify((input.tags ?? []).map(name => name.trim())), input.libraryId);
      }
      if (input.enabledFields.tags && input.tags && input.tags.length > 0) {
        const findTag = openLibrary.connection.prepare(
          'SELECT tag_id, name FROM tags WHERE library_id = ? AND name = ? COLLATE NOCASE',
        );
        const insertTag = openLibrary.connection.prepare(
          'INSERT OR IGNORE INTO tags (tag_id, library_id, name, created_at) VALUES (?, ?, ?, ?)',
        );
        const insertAiTag = openLibrary.connection.prepare(
          `INSERT INTO ai_asset_tags
             (asset_id, tag_id, revision_id, model_id, model_version)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(asset_id, tag_id) DO UPDATE SET revision_id = excluded.revision_id,
             model_id = excluded.model_id, model_version = excluded.model_version`,
        );

        for (const tagName of input.tags) {
          const trimmed = tagName.trim();
          if (trimmed.length === 0) continue;

          let tag = findTag.get(openLibrary.summary.libraryId, trimmed) as
            | { tag_id: string; name: string }
            | undefined;
          if (!tag) {
            const tagId = randomUUID();
            insertTag.run(tagId, openLibrary.summary.libraryId, trimmed, now);
            tag = { tag_id: tagId, name: trimmed };
          }

          insertAiTag.run(
            input.assetId,
            tag.tag_id,
            revisionId,
            input.modelId,
            input.modelVersion,
          );
          tagsWritten.push(trimmed);
        }
      }

      // Description / rating: DELETE old row(s) + INSERT when enabled.
      const deleteOld = openLibrary.connection.prepare(
        'DELETE FROM ai_content WHERE asset_id = ? AND field_name = ?',
      );
      const insertContent = openLibrary.connection.prepare(
        `INSERT INTO ai_content
           (ai_content_id, asset_id, revision_id, field_name, value,
            model_id, model_version, generated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );

      const writeField = (fieldName: string, value: string): void => {
        insertContent.run(
          randomUUID(),
          input.assetId,
          revisionId,
          fieldName,
          value,
          input.modelId,
          input.modelVersion,
          now,
        );
        fieldsWritten.push(fieldName);
      };

      if (input.enabledFields.description) {
        deleteOld.run(input.assetId, 'description');
      }
      if (input.enabledFields.rating) {
        deleteOld.run(input.assetId, 'rating');
      }

      if (
        input.enabledFields.description &&
        input.description !== undefined
      ) {
        const cleaned = sanitizeAiDescription(input.description);
        if (cleaned.length > 0) {
          writeField('description', cleaned);
        }
      }

      if (input.enabledFields.rating && input.rating != null) {
        const score =
          typeof input.rating === 'number'
            ? input.rating
            : Number.parseInt(String(input.rating).trim(), 10);
        if (Number.isInteger(score) && score >= 1 && score <= 5) {
          writeField('rating', String(score));
        }
      }
      this.syncAssetSearchContent(openLibrary.connection, input.assetId);
      return true;
    })();

    if (committed) {
      this.emitClientAssetsChanged(input.libraryId, 1);
    }

    return { tagsWritten, fieldsWritten, committed };
  },

  setAiContent(this: LibraryServiceHost, input: {
    libraryId: string;
    assetId: string;
    description?: string | null;
    tags?: string[];
    rating?: number | null;
    modelVersion?: string;
  }): {
    assetId: string;
    description: string | null;
    tags: string[];
    rating: number | null;
    modelVersion: string | null;
  } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const exists = openLibrary.connection
      .prepare('SELECT asset_id FROM assets WHERE asset_id = ? AND deleted_at IS NULL')
      .get(input.assetId);
    if (!exists) {
      throw new LibraryServiceError('ASSET_NOT_FOUND');
    }
    this.assertAssetsNotExplicitlyIgnored(openLibrary, [input.assetId]);
    const modelLabel = input.modelVersion?.trim() || 'external-agent';
    this.writeAiAnalysisResult({
      libraryId: input.libraryId,
      assetId: input.assetId,
      ...(input.description === undefined ? {} : { description: input.description ?? '' }),
      ...(input.tags === undefined ? {} : { tags: input.tags }),
      ...(input.rating === undefined ? {} : { rating: input.rating }),
      modelId: modelLabel,
      modelVersion: modelLabel,
      enabledFields: {
        description: input.description !== undefined,
        tags: input.tags !== undefined,
        rating: input.rating !== undefined,
      },
    });
    const rows = this.getAiContent(input.libraryId, input.assetId);
    const tags = this.listAiTagNames(input.libraryId, input.assetId);
    let description: string | null = null;
    let rating: number | null = null;
    let resolvedModelVersion: string | null = null;
    for (const row of rows) {
      resolvedModelVersion = row.modelVersion || resolvedModelVersion;
      if (row.fieldName === 'description') description = row.value;
      if (row.fieldName === 'rating') {
        const parsed = Number.parseInt(row.value, 10);
        if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 5) rating = parsed;
      }
    }
    if (!resolvedModelVersion) {
      resolvedModelVersion = this.getAiTagModelVersion(input.libraryId, input.assetId);
    }
    return {
      assetId: input.assetId,
      description,
      tags,
      rating,
      modelVersion: resolvedModelVersion,
    };
  },

  /** Retrieve current AI content rows for an asset. */
    getAiContent(this: LibraryServiceHost, libraryId: string, assetId: string): Array<{
    fieldName: string;
    value: string;
    modelId: string;
    modelVersion: string;
    generatedAt: string;
  }> {
    const openLibrary = this.requireOpenLibrary(libraryId);
    // Serpent-verg.2 — lenient read (0031 §1): libraries predating ai_content
    // have no AI content; the whitelisted columns fill with empty strings.
    const connection = openLibrary.connection;
    const present = hasTable(connection, 'ai_content')
      ? selectColumns(connection, 'ai_content', [
          'field_name',
          'value',
          'model_id',
          'model_version',
          'generated_at',
        ])
      : [];
    const rows = present.length === 0
      ? []
      : connection
          .prepare(
            `SELECT ${present.join(', ')}
               FROM ai_content
              WHERE asset_id = ?
              ORDER BY ${present.includes('field_name') ? 'field_name' : 'rowid'}`,
          )
          .all(assetId) as Array<{
            field_name?: string;
            value?: string;
            model_id?: string;
            model_version?: string;
            generated_at?: string;
          }>;
    return rows.map((r) => ({
      fieldName: r.field_name ?? '',
      value: r.value ?? '',
      modelId: r.model_id ?? '',
      modelVersion: r.model_version ?? '',
      generatedAt: r.generated_at ?? '',
    }));
  },

  /** AI-layer tag names for an asset (ordered by name). */
    listAiTagNames(this: LibraryServiceHost, libraryId: string, assetId: string): string[] {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const rows = openLibrary.connection
      .prepare(
        `SELECT t.name AS name
           FROM ai_asset_tags aat
           JOIN tags t ON t.tag_id = aat.tag_id
          WHERE aat.asset_id = ?
          ORDER BY t.name COLLATE NOCASE ASC`,
      )
      .all(assetId) as Array<{ name: string }>;
    return rows.map((row) => row.name);
  },

  /** Latest model_version stamped on AI tags for this asset, if any. */
    getAiTagModelVersion(this: LibraryServiceHost, 
    libraryId: string,
    assetId: string,
  ): string | null {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const row = openLibrary.connection
      .prepare(
        `SELECT model_version
           FROM ai_asset_tags
          WHERE asset_id = ?
          ORDER BY rowid DESC
          LIMIT 1`,
      )
      .get(assetId) as { model_version: string } | undefined;
    return row?.model_version ?? null;
  },

  /**
   * Clear AI content for a scope of assets. Only deletes rows from
   * `ai_content` and `ai_asset_tags`; never touches human content,
   * human_asset_tags, or Tag entities. After clearing, re-syncs FTS.
   */
    clearAiContent(this: LibraryServiceHost, input: {
    libraryId: string;
    scope: {
      kind: 'asset' | 'selection' | 'folder' | 'library';
      assetIds?: string[];
      folderId?: string;
    };
    confirm: boolean;
    /** Omit to clear every AI layer; otherwise only the listed layers. */
    fields?: Array<'description' | 'rating' | 'tags'>;
  }): { clearedCount: number; affectedAssetIds: string[] } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);

    // Batch operations require confirmation.
    if (
      (input.scope.kind === 'library' || input.scope.kind === 'folder') &&
      !input.confirm
    ) {
      throw new LibraryServiceError('CONFIRMATION_REQUIRED');
    }

    const conn = openLibrary.connection;

    // Gather target asset IDs based on scope.
    let targetAssetIds: string[];
    switch (input.scope.kind) {
      case 'asset':
      case 'selection':
        targetAssetIds = input.scope.assetIds ?? [];
        break;
      case 'folder': {
        if (!input.scope.folderId) {
          throw new LibraryServiceError('INVALID_SELECTION');
        }
        // Recursive: get all assets under this folder (assets.managed_folder_id).
        const folderRows = conn
          .prepare(
            `WITH RECURSIVE subfolders AS (
               SELECT folder_id FROM managed_folders WHERE folder_id = ?
               UNION ALL
               SELECT mf.folder_id
                 FROM managed_folders mf
                 JOIN subfolders sf ON mf.parent_folder_id = sf.folder_id
             )
             SELECT a.asset_id
               FROM assets a
              WHERE a.managed_folder_id IN (SELECT folder_id FROM subfolders)`,
          )
          .all(input.scope.folderId) as Array<{ asset_id: string }>;
        targetAssetIds = folderRows.map((r) => r.asset_id);
        break;
      }
      case 'library': {
        const allRows = conn
          .prepare('SELECT asset_id FROM assets')
          .all() as Array<{ asset_id: string }>;
        targetAssetIds = allRows.map((r) => r.asset_id);
        break;
      }
      default:
        throw new LibraryServiceError('INTERNAL_ERROR');
    }

    if (targetAssetIds.length === 0) {
      return { clearedCount: 0, affectedAssetIds: [] };
    }

    const clearAll = !input.fields || input.fields.length === 0;
    const clearDescription = clearAll || input.fields!.includes('description');
    const clearRating = clearAll || input.fields!.includes('rating');
    const clearTags = clearAll || input.fields!.includes('tags');

    const deleteAiField = conn.prepare(
      'DELETE FROM ai_content WHERE asset_id = ? AND field_name = ?',
    );
    const deleteAllAiContent = conn.prepare(
      'DELETE FROM ai_content WHERE asset_id = ?',
    );
    const deleteAiTags = conn.prepare(
      'DELETE FROM ai_asset_tags WHERE asset_id = ?',
    );

    conn.transaction(() => {
      for (const assetId of targetAssetIds) {
        if (clearAll) {
          deleteAllAiContent.run(assetId);
        } else {
          if (clearDescription) deleteAiField.run(assetId, 'description');
          if (clearRating) deleteAiField.run(assetId, 'rating');
        }
        if (clearTags) deleteAiTags.run(assetId);
        this.syncAssetSearchContent(conn, assetId);
      }
    })();

    this.emitClientAssetsChanged(input.libraryId, targetAssetIds.length);
    return { clearedCount: targetAssetIds.length, affectedAssetIds: targetAssetIds };
  },

  /**
   * 返回给定资产里没有任何 AI 生成数据的（ai_content 无记录）——供
   * 「AI分析未分析项」菜单计数与批量跳过（运行时判断，不动数据库字段）。
   */
    pendingAiAssets(this: LibraryServiceHost, input: {
    libraryId: string;
    assetIds: string[];
  }): string[] {
    const conn = this.requireOpenLibrary(input.libraryId).connection;
    if (input.assetIds.length === 0) return [];
    return withSqliteInPredicate(
      conn,
      'asset_id',
      input.assetIds,
      (sql, params) =>
        conn
          .prepare(
            `SELECT asset_id FROM assets
              WHERE ${sql}
                AND NOT EXISTS (
                  SELECT 1 FROM ai_content
                   WHERE ai_content.asset_id = assets.asset_id
                )`,
          )
          .all(...params) as Array<{ asset_id: string }>,
    ).map((r) => r.asset_id);
  },

  /** Enqueue image jobs and video jobs whose contact sheet is ready. */
    enqueueAiAnalysisJobs(this: LibraryServiceHost, input: {
    libraryId: string;
    assetIds?: string[];
    folderId?: string;
    resumePaused?: boolean;
    forceExisting?: boolean;
  }): {
    enqueued: number;
    jobIds: string[];
    alreadyPendingJobIds: string[];
    skippedAssetIds: string[];
  } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const conn = openLibrary.connection;
    const now = new Date().toISOString();
    const libId = openLibrary.summary.libraryId;

    // Determine target asset IDs.
    let targetAssetIds: string[];
    if (input.assetIds && input.assetIds.length > 0) {
      targetAssetIds = input.assetIds;
    } else if (input.folderId) {
      const folderRows = conn
        .prepare(
          `WITH RECURSIVE subfolders AS (
             SELECT folder_id FROM managed_folders WHERE folder_id = ?
             UNION ALL
             SELECT mf.folder_id
               FROM managed_folders mf
               JOIN subfolders sf ON mf.parent_folder_id = sf.folder_id
           )
           SELECT a.asset_id
             FROM assets a
            WHERE a.deleted_at IS NULL
              AND (a.managed_folder_id IN (SELECT folder_id FROM subfolders)
               OR a.linked_folder_id = ?)`,
        )
        .all(input.folderId, input.folderId) as Array<{ asset_id: string }>;
      targetAssetIds = folderRows.map((r) => r.asset_id);
    } else {
      // All library assets (single-library database, so no library_id filter needed).
      const allRows = conn
        .prepare('SELECT asset_id FROM assets WHERE deleted_at IS NULL')
        .all() as Array<{ asset_id: string }>;
      targetAssetIds = allRows.map((r) => r.asset_id);
    }

    const insertJob = conn.prepare(
      `INSERT INTO jobs
         (job_id, library_id, asset_id, revision_id, kind, status,
          priority, progress, attempt_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'queued', 0, 0.0, 0, ?, ?)`,
    );
    const getRevision = conn.prepare(
      'SELECT current_revision_id FROM assets WHERE asset_id = ?',
    );
    const resumePausedJob = conn.prepare(
      `UPDATE jobs
          SET status = 'queued', updated_at = ?
        WHERE job_id = ? AND status = 'paused'`,
    );

    // Product format registry, shared with thumbnail dispatch. Importing a
    // file is intentionally broader than this set; this gate only decides
    // whether AI can obtain a decoded visual derivative.
    const imageExts = new Set<string>(IMAGE_EXTENSIONS);
    const videoExts = new Set<string>(VIDEO_EXTENSIONS);
    const modelExts = new Set<string>(MODEL_EXTENSIONS);

    let enqueued = 0;
    const jobIds: string[] = [];
    const alreadyPendingJobIds: string[] = [];
    const skippedAssetIds: string[] = [];
    conn.transaction(() => {
      for (const assetId of targetAssetIds) {
        const row = conn
          .prepare(
            `SELECT relative_file_path, location_kind, linked_folder_id FROM assets
             WHERE asset_id = ? AND deleted_at IS NULL`,
          )
          .get(assetId) as {
            relative_file_path: string;
            location_kind: string;
            linked_folder_id: string | null;
          } | undefined;
        if (!row) {
          skippedAssetIds.push(assetId);
          continue;
        }

        // Ignored assets must never appear in the task queue. Keep this gate
        // before format/dedup checks so explicit AI requests cannot briefly
        // expose a queued row that is only cancelled after claim.
        if (this.isExplicitlyIgnored(
          openLibrary,
          row.location_kind as 'managed' | 'linked',
          row.linked_folder_id,
          row.relative_file_path,
          'asset',
        )) {
          skippedAssetIds.push(assetId);
          continue;
        }

        const ext = path.extname(row.relative_file_path).toLowerCase();
        const isImage = imageExts.has(ext);
        const isVideo = videoExts.has(ext);
        const isModel = modelExts.has(ext);
        if (!isImage && !isVideo && !isModel) {
          skippedAssetIds.push(assetId);
          continue;
        }
        // Serpent-140fe2: videos no longer require a pre-existing contact
        // sheet here. The analysis lane materializes it lazily via
        // ensureVideoContactSheet when the job executes, so converted
        // libraries whose sheets never existed can finally be analysed.

        // Check if there's already a pending/running AI job for this asset.
        const existingJob = conn
          .prepare(
            "SELECT job_id, status FROM jobs WHERE asset_id = ? AND kind IN ('ai.image.analysis', 'ai.video.analysis') AND status IN ('queued', 'running', 'paused') LIMIT 1",
          )
          .get(assetId) as { job_id: string; status: 'queued' | 'running' | 'paused' } | undefined;
        if (existingJob) {
          if (existingJob.status === 'paused' && input.resumePaused) {
            resumePausedJob.run(now, existingJob.job_id);
          }
          alreadyPendingJobIds.push(existingJob.job_id);
          continue;
        }

        // Automatic reconciliation and the explicit “unanalysed only” path
        // skip assets that already have AI content. Manual analysis passes
        // forceExisting so a user can deliberately replace an old result.
        if (!input.forceExisting) {
          const hasAiContent = conn
            .prepare('SELECT 1 FROM ai_content WHERE asset_id = ? LIMIT 1')
            .get(assetId);
          if (hasAiContent) {
            skippedAssetIds.push(assetId);
            continue;
          }
        }

        const jobId = randomUUID();
        const revisionRow = getRevision.get(assetId) as
          | { current_revision_id: string | null }
          | undefined;
        const revisionId = revisionRow?.current_revision_id ?? null;

        insertJob.run(
          jobId,
          libId,
          assetId,
          revisionId,
          isVideo ? 'ai.video.analysis' : 'ai.image.analysis',
          now,
          now,
        );
        enqueued++;
        jobIds.push(jobId);
      }
    })();

    return { enqueued, jobIds, alreadyPendingJobIds, skippedAssetIds };
  },

  claimNextAiJob(this: LibraryServiceHost, libraryId: string, excludedJobIds: string[] = []): {
    jobId: string;
    assetId: string;
    kind: 'ai.image.analysis' | 'ai.video.analysis';
    attemptCount: number;
  } | null {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const conn = openLibrary.connection;
    const libId = openLibrary.summary.libraryId;
    let prunedJobIds: string[] = [];
    const claimed = conn.transaction(() => {
      if (!openLibrary.readOnly) {
        const staleRows = conn.prepare(
          `SELECT j.job_id
             FROM jobs j
             LEFT JOIN assets a ON a.asset_id = j.asset_id
            WHERE j.library_id = ?
              AND j.kind IN ('ai.image.analysis', 'ai.video.analysis')
              AND j.status = 'queued'
              AND (j.asset_id IS NULL OR a.asset_id IS NULL OR a.deleted_at IS NOT NULL)`,
        ).all(libId) as Array<{ job_id: string }>;
        if (staleRows.length > 0) {
          prunedJobIds = staleRows.map((stale) => stale.job_id);
          const now = new Date().toISOString();
          sqliteRunInChunks({
            connection: conn,
            values: prunedJobIds,
            buildSql: (placeholders) =>
              `UPDATE jobs
                  SET status = 'cancelled',
                      error_code = 'ASSET_NOT_FOUND',
                      updated_at = ?
                WHERE library_id = ?
                  AND status = 'queued'
                  AND job_id IN (${placeholders})`,
            bind: (chunk) => [now, libId, ...chunk],
          });
        }
      }
      const row = excludedJobIds.length === 0
        ? conn.prepare(
          `SELECT job_id, asset_id, kind, attempt_count FROM jobs
            WHERE library_id = ? AND kind IN ('ai.image.analysis', 'ai.video.analysis')
              AND status = 'queued'
              AND EXISTS (
                SELECT 1 FROM assets a
                 WHERE a.asset_id = jobs.asset_id
                   AND a.deleted_at IS NULL
              )
            ORDER BY priority DESC, created_at ASC, job_id ASC LIMIT 1`,
        ).get(libId) as { job_id: string; asset_id: string; kind: 'ai.image.analysis' | 'ai.video.analysis'; attempt_count: number } | undefined
        : withSqliteInPredicate(
          conn,
          'job_id',
          excludedJobIds,
          (sql, params) =>
            conn.prepare(
              `SELECT job_id, asset_id, kind, attempt_count FROM jobs
                WHERE library_id = ? AND kind IN ('ai.image.analysis', 'ai.video.analysis')
                  AND status = 'queued'
                  AND EXISTS (
                    SELECT 1 FROM assets a
                     WHERE a.asset_id = jobs.asset_id
                       AND a.deleted_at IS NULL
                  )
                  AND NOT (${sql})
                ORDER BY priority DESC, created_at ASC, job_id ASC LIMIT 1`,
            ).get(libId, ...params) as { job_id: string; asset_id: string; kind: 'ai.image.analysis' | 'ai.video.analysis'; attempt_count: number } | undefined,
        );
      if (!row) return null;
      const attemptCount = row.attempt_count + 1;
      const result = conn.prepare(
        `UPDATE jobs SET status = 'running', attempt_count = ?, progress = 0.0,
          error_code = NULL, error_detail = NULL, updated_at = ?
          WHERE job_id = ? AND library_id = ? AND status = 'queued'`,
      ).run(attemptCount, new Date().toISOString(), row.job_id, libId);
      if (result.changes !== 1) return null;
      return { jobId: row.job_id, assetId: row.asset_id, kind: row.kind, attemptCount };
    })();
    if (prunedJobIds.length > 0) {
      this.options.onAiJobsCancelled?.(libraryId, prunedJobIds);
    }
    return claimed;
  },

  completeAiJob(this: LibraryServiceHost, libraryId: string, jobId: string): void {
    const openLibrary = this.requireOpenLibrary(libraryId);
    openLibrary.connection.prepare(
      `UPDATE jobs SET status = 'succeeded', progress = 1.0, error_code = NULL,
        error_detail = NULL, updated_at = ?
        WHERE library_id = ? AND job_id = ? AND status = 'running'
          AND kind IN ('ai.image.analysis', 'ai.video.analysis')`,
    ).run(new Date().toISOString(), openLibrary.summary.libraryId, jobId);
  },

  getAiJobState(this: LibraryServiceHost, libraryId: string, jobId: string): string | null {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const row = openLibrary.connection.prepare(
      `SELECT status FROM jobs WHERE library_id = ? AND job_id = ?
        AND kind IN ('ai.image.analysis', 'ai.video.analysis')`,
    ).get(openLibrary.summary.libraryId, jobId) as { status: string } | undefined;
    return row?.status ?? null;
  },

  failAiJob(this: LibraryServiceHost, 
    libraryId: string,
    jobId: string,
    failure: {
      errorCode: string;
      retryable: boolean;
      maxAttempts?: number;
      /** Redacted user/developer-facing detail (Serpent-iokf). */
      errorDetail?: string | null;
    },
  ): { status: 'queued' | 'failed' } {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const conn = openLibrary.connection;
    const libId = openLibrary.summary.libraryId;
    const row = conn.prepare(
      `SELECT attempt_count FROM jobs WHERE library_id = ? AND job_id = ?
        AND status = 'running' AND kind IN ('ai.image.analysis', 'ai.video.analysis')`,
    ).get(libId, jobId) as { attempt_count: number } | undefined;
    if (!row) return { status: 'failed' };
    const status = failure.retryable && row.attempt_count < (failure.maxAttempts ?? 3) ? 'queued' : 'failed';
    const detail =
      typeof failure.errorDetail === 'string' && failure.errorDetail.trim()
        ? failure.errorDetail.trim().slice(0, 500)
        : null;
    conn.prepare(
      `UPDATE jobs SET status = ?, progress = 0.0, error_code = ?, error_detail = ?,
        updated_at = ? WHERE library_id = ? AND job_id = ? AND status = 'running'`,
    ).run(status, failure.errorCode, detail, new Date().toISOString(), libId, jobId);
    return { status };
  },

  recoverInterruptedAiJobs(this: LibraryServiceHost, openLibrary: OpenLibrary): void {
    const nowMs = Date.now();
    openLibrary.connection.prepare(
      `UPDATE jobs SET status = 'queued', progress = 0.0,
        error_code = 'PROCESS_INTERRUPTED', error_detail = NULL, updated_at = ?
        WHERE library_id = ? AND status = 'running'
          AND kind IN ('ai.image.analysis', 'ai.video.analysis')
          AND NOT EXISTS (
            SELECT 1 FROM library_job_leases
             WHERE library_job_leases.library_id = jobs.library_id
               AND library_job_leases.job_id = jobs.job_id
               AND library_job_leases.expires_at_ms > ?
          )`,
    ).run(new Date().toISOString(), openLibrary.summary.libraryId, nowMs);
  },

  recoverInterruptedThumbnailJobs(this: LibraryServiceHost, openLibrary: OpenLibrary): void {
    const nowMs = Date.now();
    openLibrary.connection.prepare(
      `UPDATE jobs SET status = 'queued', progress = 0.0,
        error_code = CASE
          WHEN kind = 'generate_thumbnail'
            AND error_code = '${IMPORTED_THUMBNAIL_NORMALIZATION_JOB}'
          THEN '${IMPORTED_THUMBNAIL_NORMALIZATION_JOB}'
          WHEN kind IN ('generate_webm_proxy', 'generate_audio_proxy')
            AND error_code = '${EXPLICIT_PROXY_FALLBACK_MARKER}'
          THEN '${EXPLICIT_PROXY_FALLBACK_MARKER}'
          ELSE 'PROCESS_INTERRUPTED'
        END,
        error_detail = NULL, updated_at = ?
        WHERE library_id = ? AND status = 'running'
          AND kind IN ('generate_thumbnail', 'generate_video_poster',
                       'generate_contact_sheet', 'generate_webm_proxy', 'generate_audio_proxy',
                       'extract_palette')
          AND NOT EXISTS (
            SELECT 1 FROM library_job_leases
             WHERE library_job_leases.library_id = jobs.library_id
               AND library_job_leases.job_id = jobs.job_id
               AND library_job_leases.expires_at_ms > ?
          )`,
    ).run(new Date().toISOString(), openLibrary.summary.libraryId, nowMs);
  },

  /**
   * Serpent-43d32f: cancel queued/paused WebM-proxy jobs for GIF assets that
   * older builds scheduled proactively (Serpent-azf6). Nothing consumes GIF
   * proxies anymore, so draining them after an upgrade would only burn one
   * doomed FFmpeg transcode per GIF. Runs after
   * {@link recoverInterruptedThumbnailJobs} so recovered rows are covered too;
   * jobs still running under a live lease finish on their own.
   */
    retireLegacyGifProxyJobs(this: LibraryServiceHost, openLibrary: OpenLibrary): void {
    openLibrary.connection.prepare(
      `UPDATE jobs SET status = 'cancelled', error_code = 'GIF_PROXY_RETIRED', updated_at = ?
        WHERE library_id = ? AND kind = 'generate_webm_proxy'
          AND status IN ('queued', 'paused')
          AND asset_id IN (
            SELECT asset_id FROM assets WHERE lower(relative_file_path) LIKE '%.gif'
          )`,
    ).run(new Date().toISOString(), openLibrary.summary.libraryId);
  },

  // ── AI Job Queue Management ──────────────────────────────────────

  /**
   * Pause AI analysis jobs. If no jobIds provided, pauses all
   * queued/running AI jobs for the library.
   */
    pauseJobs(this: LibraryServiceHost, 
    libraryId: string,
    jobIds?: string[],
  ): { pausedCount: number } {
    const openLibrary = this.requireOpenLibrary(libraryId);
    if (openLibrary.readOnly) return { pausedCount: 0 };
    const result = this.updateJobStatus(
      openLibrary.connection,
      openLibrary.summary.libraryId,
      ['queued', 'running'],
      'paused',
      jobIds,
    );
    return { pausedCount: result.count };
  },

  /**
   * Resume paused AI jobs.
   */
    resumeJobs(this: LibraryServiceHost, 
    libraryId: string,
    jobIds?: string[],
  ): { resumedCount: number } {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const result = this.updateJobStatus(
      openLibrary.connection,
      openLibrary.summary.libraryId,
      ['paused'],
      'queued',
      jobIds,
    );
    return { resumedCount: result.count };
  },

  /**
   * Cancel AI analysis jobs. If no jobIds provided, cancels all
   * queued/paused/running AI jobs for the library.
   */
    cancelJobs(this: LibraryServiceHost, 
    libraryId: string,
    jobIds?: string[],
  ): { cancelledCount: number } {
    const openLibrary = this.requireOpenLibrary(libraryId);
    // ADR-0028: a SQLite-readonly handle cannot accept job-status writes.
    // Closing or switching away from a read-only library must still succeed.
    if (openLibrary.readOnly) return { cancelledCount: 0 };
    const result = this.updateJobStatus(
      openLibrary.connection,
      openLibrary.summary.libraryId,
      ['queued', 'paused', 'running'],
      'cancelled',
      jobIds,
    );
    return { cancelledCount: result.count };
  },

  cancelAiJobsForAssetsInDb(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    assetIds: readonly string[],
    errorCode?: string,
  ): string[] {
    if (openLibrary.readOnly || assetIds.length === 0) return [];
    const uniqueAssetIds = [...new Set(assetIds)];
    const libId = openLibrary.summary.libraryId;
    const rows = sqliteAllInChunks<string, { job_id: string }>({
      connection: openLibrary.connection,
      values: uniqueAssetIds,
      buildSql: (placeholders) =>
        `SELECT job_id FROM jobs
          WHERE library_id = ?
            AND kind IN ('ai.image.analysis', 'ai.video.analysis')
            AND status IN ('queued', 'running', 'paused')
            AND asset_id IN (${placeholders})`,
      bind: (chunk) => [libId, ...chunk],
    });
    if (rows.length === 0) return [];
    const cancelledJobIds = rows.map((row) => row.job_id);
    const now = new Date().toISOString();
    sqliteRunInChunks({
      connection: openLibrary.connection,
      values: cancelledJobIds,
      buildSql: (placeholders) =>
        `UPDATE jobs
            SET status = 'cancelled',
                error_code = COALESCE(?, error_code),
                updated_at = ?
          WHERE library_id = ?
            AND status IN ('queued', 'running', 'paused')
            AND job_id IN (${placeholders})`,
      bind: (chunk) => [errorCode ?? null, now, libId, ...chunk],
    });
    return cancelledJobIds;
  },

  /**
   * Cancel active/queued AI analysis jobs belonging to deleted or trashed
   * assets and notify listeners so in-flight requests abort immediately.
   */
    cancelAiJobsForAssets(this: LibraryServiceHost, 
    libraryId: string,
    assetIds: readonly string[],
    errorCode = 'ASSET_NOT_FOUND',
  ): string[] {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const cancelledJobIds = this.cancelAiJobsForAssetsInDb(
      openLibrary,
      assetIds,
      errorCode,
    );
    if (cancelledJobIds.length > 0) {
      this.options.onAiJobsCancelled?.(libraryId, cancelledJobIds);
    }
    return cancelledJobIds;
  },

  /**
   * Retry failed AI analysis jobs. Resets attempt_count and re-enqueues.
   */
    retryJobs(this: LibraryServiceHost, 
    libraryId: string,
    jobIds: string[],
  ): { retriedCount: number } {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const libId = openLibrary.summary.libraryId;

    const retriedCount = sqliteRunInChunks({
      connection: openLibrary.connection,
      values: jobIds,
      buildSql: (placeholders) =>
        `UPDATE jobs
            SET status = 'queued',
                attempt_count = 0,
                error_code = NULL,
                error_detail = NULL,
                updated_at = ?
          WHERE library_id = ?
            AND kind IN ('ai.image.analysis', 'ai.video.analysis')
            AND status = 'failed'
            AND job_id IN (${placeholders})`,
      bind: (chunk) => [new Date().toISOString(), libId, ...chunk],
    });

    return { retriedCount };
  },

  /** List all AI jobs for a library with counts by status. */
    getAiJobStatus(this: LibraryServiceHost, libraryId: string, jobIds?: string[]): {
    queued: number;
    running: number;
    succeeded: number;
    failed: number;
    paused: number;
    cancelled: number;
    jobs: Array<{
      jobId: string;
      assetId: string;
      assetName: string | null;
      kind: 'ai.image.analysis' | 'ai.video.analysis';
      status: 'queued' | 'running' | 'paused' | 'succeeded' | 'failed' | 'cancelled';
      errorCode: string | null;
      errorDetail: string | null;
      updatedAt: string;
    }>;
  } {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const conn = openLibrary.connection;
    const libId = openLibrary.summary.libraryId;

    type AiJobRow = {
      job_id: string;
      asset_id: string;
      asset_name: string | null;
      kind: 'ai.image.analysis' | 'ai.video.analysis';
      status: 'queued' | 'running' | 'paused' | 'succeeded' | 'failed' | 'cancelled';
      error_code: string | null;
      error_detail: string | null;
      updated_at: string;
    };
    const statusMap: Record<string, number> = {};
    let jobs: AiJobRow[];

    if (jobIds && jobIds.length > 0) {
      // SQLite binds only a limited number of values per statement. Chunking
      // keeps large user selections exact instead of silently truncating them.
      const requestedJobIds = [...new Set(jobIds)];
      const rows: AiJobRow[] = [];
      for (let index = 0; index < requestedJobIds.length; index += 900) {
        const chunk = requestedJobIds.slice(index, index + 900);
        rows.push(...conn
          .prepare(
            `SELECT j.job_id, j.asset_id, a.relative_file_path AS asset_name, j.kind, j.status,
                    j.error_code, j.error_detail, j.updated_at
               FROM jobs j
               LEFT JOIN assets a ON a.asset_id = j.asset_id
              WHERE j.library_id = ?
                AND j.kind IN ('ai.image.analysis', 'ai.video.analysis')
                AND j.job_id IN (${sqliteInPlaceholders(chunk)})`,
          )
          .all(libId, ...chunk) as AiJobRow[]);
      }
      jobs = rows;
      for (const job of jobs) statusMap[job.status] = (statusMap[job.status] ?? 0) + 1;
    } else {
      const counts = conn
        .prepare(
          `SELECT status, COUNT(*) as cnt
             FROM jobs j
             LEFT JOIN assets a ON a.asset_id = j.asset_id
            WHERE j.library_id = ?
              AND j.kind IN ('ai.image.analysis', 'ai.video.analysis')
              AND (j.error_code IS NULL OR j.error_code <> 'ASSET_IGNORED')
              AND (j.asset_id IS NULL OR ${this.explicitIgnoreSql(conn, 'a')})
              AND (
                j.status NOT IN ('queued', 'running', 'paused')
                OR (a.asset_id IS NOT NULL AND a.deleted_at IS NULL)
              )
            GROUP BY status`,
        )
        .all(libId) as Array<{ status: string; cnt: number }>;
      for (const count of counts) statusMap[count.status] = count.cnt;
      jobs = conn
        .prepare(
          `SELECT j.job_id, j.asset_id, a.relative_file_path AS asset_name, j.kind, j.status,
                  j.error_code, j.error_detail, j.updated_at
             FROM jobs j
             LEFT JOIN assets a ON a.asset_id = j.asset_id
            WHERE j.library_id = ?
              AND j.kind IN ('ai.image.analysis', 'ai.video.analysis')
              AND (j.error_code IS NULL OR j.error_code <> 'ASSET_IGNORED')
              AND (j.asset_id IS NULL OR ${this.explicitIgnoreSql(conn, 'a')})
              AND (
                j.status NOT IN ('queued', 'running', 'paused')
                OR (a.asset_id IS NOT NULL AND a.deleted_at IS NULL)
              )
            ORDER BY j.created_at DESC
            LIMIT 200`,
        )
        .all(libId) as AiJobRow[];
    }

    return {
      queued: statusMap['queued'] ?? 0,
      running: statusMap['running'] ?? 0,
      succeeded: statusMap['succeeded'] ?? 0,
      failed: statusMap['failed'] ?? 0,
      paused: statusMap['paused'] ?? 0,
      cancelled: statusMap['cancelled'] ?? 0,
      jobs: jobs.map((j) => ({
        jobId: j.job_id,
        assetId: j.asset_id,
        assetName: j.asset_name ? buildFileName(j.asset_name) : null,
        kind: j.kind,
        status: j.status,
        errorCode: j.error_code,
        errorDetail: j.error_detail,
        updatedAt: j.updated_at,
      })),
    };
  },

  updateJobStatus(this: LibraryServiceHost, 
    conn: { prepare(sql: string): { run(...params: unknown[]): { changes: number }; get(...params: unknown[]): unknown; all(...params: unknown[]): unknown[] } },
    libId: string,
    fromStatuses: string[],
    toStatus: string,
    jobIds?: string[],
  ): { count: number } {
    const statusPlaceholders = fromStatuses.map(() => '?').join(',');
    const aiKinds = ['ai.image.analysis', 'ai.video.analysis'];
    const now = new Date().toISOString();

    if (jobIds && jobIds.length > 0) {
      return {
        count: sqliteRunInChunks({
          connection: conn,
          values: jobIds,
          buildSql: (placeholders) =>
            `UPDATE jobs
                SET status = ?, updated_at = ?
              WHERE library_id = ?
                AND kind IN (?, ?)
                AND status IN (${statusPlaceholders})
                AND job_id IN (${placeholders})`,
          bind: (chunk) => [toStatus, now, libId, ...aiKinds, ...fromStatuses, ...chunk],
        }),
      };
    }
    const query = `UPDATE jobs
                 SET status = ?, updated_at = ?
               WHERE library_id = ?
                 AND kind IN (?, ?)
                 AND status IN (${statusPlaceholders})`;
    const params = [toStatus, now, libId, ...aiKinds, ...fromStatuses];
    const result = conn.prepare(query).run(...params);
    return { count: result.changes as number };
  },

  // ── Media Job Queue Management ────────────────────────────────────

    enqueuePluginJob(this: LibraryServiceHost, input: {
    libraryId: string;
    ownerPluginId: string;
    ownerPackageHash: string;
    ownerPluginInstanceId: string;
    ownerScope: 'library' | 'global';
    ownerLibraryId: string;
    pluginHandlerId: string;
    payload?: Record<string, unknown>;
    recoveryStrategy: PluginJobRecoveryStrategy;
    priority?: number;
  }): PluginJobRecord {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    if (input.ownerLibraryId === '__serpent_global_runtime__'
      || input.ownerLibraryId !== openLibrary.summary.libraryId) {
      throw new Error('Plugin job owner library must be the concrete open library.');
    }
    return enqueuePluginJobRecord(openLibrary.connection, {
      libraryId: openLibrary.summary.libraryId,
      ownerPluginId: input.ownerPluginId,
      ownerPackageHash: input.ownerPackageHash,
      ownerPluginInstanceId: input.ownerPluginInstanceId,
      ownerScope: input.ownerScope,
      ownerLibraryId: input.ownerLibraryId,
      applicationSessionId: this.applicationSessionId,
      pluginHandlerId: input.pluginHandlerId,
      payload: input.payload,
      recoveryStrategy: input.recoveryStrategy,
      priority: input.priority,
    });
  },

  listPluginJobs(this: LibraryServiceHost, libraryId: string): PluginJobRecord[] {
    const openLibrary = this.requireOpenLibrary(libraryId);
    return listPluginJobRecords(openLibrary.connection, openLibrary.summary.libraryId);
  },

  claimNextPluginJob(this: LibraryServiceHost, input: {
    libraryId: string;
    ownerPluginId: string;
    ownerPackageHash: string;
    ownerPluginInstanceId: string;
    ownerScope: 'library' | 'global';
    ownerLibraryId: string;
  }): PluginJobRecord | null {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    if (input.ownerLibraryId === '__serpent_global_runtime__'
      || input.ownerLibraryId !== openLibrary.summary.libraryId) {
      throw new Error('Plugin job owner library must be the concrete open library.');
    }
    return claimNextPluginJobRecord(openLibrary.connection, {
      libraryId: openLibrary.summary.libraryId,
      ownerPluginId: input.ownerPluginId,
      ownerPackageHash: input.ownerPackageHash,
      ownerPluginInstanceId: input.ownerPluginInstanceId,
      ownerScope: input.ownerScope,
      ownerLibraryId: input.ownerLibraryId,
    });
  },

  completePluginJob(this: LibraryServiceHost, input: {
    libraryId: string;
    jobId: string;
    ownerPluginId: string;
    ownerPackageHash: string;
    ownerPluginInstanceId: string;
    ownerScope: 'library' | 'global';
    ownerLibraryId: string;
    status: 'succeeded' | 'failed' | 'cancelled';
    errorCode?: string;
    errorDetail?: string;
    progress?: number;
    completed?: number;
    total?: number;
    phase?: string;
    message?: string;
    itemResults?: PluginJobItemResult[];
    failedAssetIds?: string[];
    retryInput?: Record<string, unknown>;
    checkpoint?: PluginJobCheckpoint;
  }): PluginJobRecord | null {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    return completePluginJobRecord(openLibrary.connection, {
      jobId: input.jobId,
      owner: {
        pluginId: input.ownerPluginId,
        packageHash: input.ownerPackageHash,
        pluginInstanceId: input.ownerPluginInstanceId,
        scope: input.ownerScope,
        libraryId: input.ownerLibraryId,
      },
      status: input.status,
      errorCode: input.errorCode,
      errorDetail: input.errorDetail,
      progress: input.progress,
      completed: input.completed,
      total: input.total,
      phase: input.phase,
      message: input.message,
      itemResults: input.itemResults,
      failedAssetIds: input.failedAssetIds,
      retryInput: input.retryInput,
      checkpoint: input.checkpoint,
    });
  },

  controlPluginJob(this: LibraryServiceHost, input: {
    libraryId: string;
    jobId: string;
    action: 'cancel' | 'pause' | 'resume' | 'retry';
    ownerPluginId: string;
    ownerPackageHash: string;
    ownerPluginInstanceId: string;
    ownerScope: 'library' | 'global';
    ownerLibraryId: string;
    reason?: string;
    retryInput?: Record<string, unknown>;
    capabilities?: PluginJobHandlerCapabilities;
    checkpoint?: PluginJobCheckpoint;
  }): PluginJobRecord | null {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    if (input.ownerLibraryId === '__serpent_global_runtime__'
      || input.ownerLibraryId !== openLibrary.summary.libraryId) {
      throw new Error('Plugin job owner library must be the concrete open library.');
    }
    const owner = {
      pluginId: input.ownerPluginId,
      packageHash: input.ownerPackageHash,
      pluginInstanceId: input.ownerPluginInstanceId,
      scope: input.ownerScope,
      libraryId: input.ownerLibraryId,
    } as const;
    switch (input.action) {
      case 'cancel':
        return cancelPluginJobRecord(openLibrary.connection, { jobId: input.jobId, owner, reason: input.reason });
      case 'pause':
        if (input.capabilities === undefined || input.checkpoint === undefined) {
          throw new Error('Pausing a plugin job requires handler capabilities and a checkpoint.');
        }
        return pausePluginJobRecord(openLibrary.connection, {
          jobId: input.jobId,
          owner,
          capabilities: input.capabilities,
          checkpoint: input.checkpoint,
        });
      case 'resume':
        if (input.capabilities === undefined) {
          throw new Error('Resuming a plugin job requires handler capabilities.');
        }
        return resumePluginJobRecord(openLibrary.connection, {
          jobId: input.jobId,
          owner,
          capabilities: input.capabilities,
        });
      case 'retry':
        return retryPluginJobRecord(openLibrary.connection, {
          jobId: input.jobId,
          owner,
          retryInput: input.retryInput,
          applicationSessionId: this.applicationSessionId,
        });
    }
  },

  reportPluginJobProgress(this: LibraryServiceHost, input: {
    libraryId: string;
    jobId: string;
    ownerPluginId: string;
    ownerPackageHash: string;
    ownerPluginInstanceId: string;
    ownerScope: 'library' | 'global';
    ownerLibraryId: string;
    completed: number;
    total: number;
    phase: string;
    message: string;
    progress?: number;
  }): PluginJobRecord | null {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    if (input.ownerLibraryId === '__serpent_global_runtime__'
      || input.ownerLibraryId !== openLibrary.summary.libraryId) {
      throw new Error('Plugin job owner library must be the concrete open library.');
    }
    return reportPluginJobProgress(openLibrary.connection, {
      jobId: input.jobId,
      ownerPluginId: input.ownerPluginId,
      ownerPackageHash: input.ownerPackageHash,
      ownerPluginInstanceId: input.ownerPluginInstanceId,
      ownerScope: input.ownerScope,
      ownerLibraryId: input.ownerLibraryId,
      progress: {
        completed: input.completed,
        total: input.total,
        phase: input.phase,
        message: input.message,
        ...(input.progress === undefined ? {} : { progress: input.progress }),
      },
    });
  },

  pausePluginJobsForOwners(this: LibraryServiceHost, input: {
    libraryId: string;
    owners: ReadonlyArray<{ pluginId: string; packageHash?: string }>;
    errorCode?: string;
    errorDetail?: string;
  }): number {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    return pausePluginJobRowsForOwners(openLibrary.connection, {
      libraryId: openLibrary.summary.libraryId,
      owners: input.owners,
      errorCode: input.errorCode ?? 'PLUGIN_UNAVAILABLE',
      errorDetail: input.errorDetail
        ?? 'The owning plugin is missing, disabled, or incompatible on this device.',
    });
  },

  materializePluginDerivedFields(this: LibraryServiceHost, input: {
    libraryId: string;
    pluginId: string;
    packageHash: string;
    fieldId: string;
    fieldType: PluginProviderFieldType;
    values: ReadonlyArray<{ assetId: string; value: string | number | boolean | null }>;
  }): { writtenCount: number; fieldKey: string } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    return materializePluginDerivedFieldRows(openLibrary.connection, {
      ...input,
      libraryId: openLibrary.summary.libraryId,
    });
  },

  queryPluginDerivedFields(this: LibraryServiceHost, input: {
    libraryId: string;
    pluginId: string;
    packageHash: string;
    fieldId: string;
    operator: 'equals' | 'contains' | 'gt' | 'gte' | 'lt' | 'lte';
    value: string | number | boolean | null;
    limit?: number;
    offset?: number;
  }): { assetIds: string[]; total: number } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    return queryPluginDerivedFieldRows(openLibrary.connection, {
      ...input,
      libraryId: openLibrary.summary.libraryId,
    });
  },

  getPluginAssetData(this: LibraryServiceHost, input: {
    libraryId: string;
    assetId: string;
    pluginId: string;
    key: string;
  }): { value: unknown | null; updatedAt: string | null } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    return getPluginAssetDataRow(openLibrary.connection, {
      ...input,
      libraryId: openLibrary.summary.libraryId,
    });
  },

  setPluginAssetData(this: LibraryServiceHost, input: {
    libraryId: string;
    assetId: string;
    pluginId: string;
    key: string;
    value: unknown;
  }): { ok: true; updatedAt: string } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    return setPluginAssetDataRow(openLibrary.connection, {
      ...input,
      libraryId: openLibrary.summary.libraryId,
    });
  },

  deletePluginAssetData(this: LibraryServiceHost, input: {
    libraryId: string;
    assetId: string;
    pluginId: string;
    key: string;
  }): { deleted: boolean } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    return deletePluginAssetDataRow(openLibrary.connection, {
      ...input,
      libraryId: openLibrary.summary.libraryId,
    });
  },

  listPluginAssetDataKeys(this: LibraryServiceHost, input: {
    libraryId: string;
    assetId: string;
    pluginId: string;
  }): { keys: string[] } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    return listPluginAssetDataKeyRows(openLibrary.connection, {
      ...input,
      libraryId: openLibrary.summary.libraryId,
    });
  },
};
