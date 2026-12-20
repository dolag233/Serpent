import { randomUUID } from 'node:crypto';
import { sqliteAllInChunks, sqliteRunInChunks, withSqliteInPredicate } from '../../sqlite-in';
import { columnsFor, degradedDefaults, hasTable, missingColumns, qualify } from '../../lenient-columns';
import { DEFAULT_LINKED_FOLDER_RULES, pngBitDepth, singleDisplayArtifactJoin } from '../infra/media-and-url-utils';
import path from 'node:path';
import { detectImageSequences } from '../../../shared/image-sequence';
import { type ImageDimensions, readImageDimensions, readImageDimensionsSync } from '../../image-dimensions';
import { SingleFlightRead } from '../../single-flight-read';
import { AsyncSemaphore, directoryBirthNs, IMAGE_HEADER_LIBRARY_LIMIT, imageHeaderProbeSemaphore, isMissingPathError, logMediaQueueEvent, sourceDeviceHint, unsupportedSourceEntry } from '../infra/process-and-fs-runtime';
import { foldCatalogImageSequenceSummaries } from '../../catalog-read';
import { CUSTOM_ASSET_COVER_GENERATOR_VERSION } from '../../imported-thumbnail-policy';
import { type AssetSummaryRow, LibraryServiceError, type ManagedFolderRow, type OpenLibrary, serviceError } from '../infra/domain-models-and-errors';
import { linkedAssetIsDirectChild, linkedAssetIsUnderDirectory } from '../../../shared/linked-folder-tree';
import { LibraryServiceState } from '../service-core';
import { normalizeAbsolutePath, normalizeFolderName, portablePathIdentity } from '../../library-rules';
import { type BigIntStats, lstatSync, realpathSync } from 'node:fs';
import { pathIsWithin } from '../../path-utils';
import { normalizeSearchText } from '../../search-query';
import { buildFileName, buildFolderPath, buildMetadataText } from '../infra/database-migrations';
import { sanitizeEntityAppearance } from '../../../shared/entity-appearance';
import type { AssetSummary, LinkedFolderSummary } from '../../../shared/asset-types';
import type { LibraryServiceHost } from '../service-host';
import type { ImportProgressEvent } from '../../../shared/protocol/responses';

export interface ImageSequenceLinkedImportPublic {
  createImageSequence(input: {
    libraryId: string;
    assetIds: string[];
    fps: number;
  }): AssetSummary;
  listImageSequenceFrames(input: {
    libraryId: string;
    assetId: string;
  }): { assetId: string; sequenceId: string; fps: number; frames: AssetSummary[] };
  dissolveImageSequence(input: {
    libraryId: string;
    sequenceId: string;
  }): string;
  dissolveImageSequences(input: {
    libraryId: string;
    sequenceIds: string[];
  }): { sequenceIds: string[] };
  setImageSequenceFps(input: {
    libraryId: string;
    sequenceId: string;
    fps: number;
  }): { sequenceId: string; fps: number };
  listAssets(input: {
    libraryId: string;
    folderId?: string;
    recursive: boolean;
    showIgnored?: boolean;
    assetIds?: readonly string[];
  }): AssetSummary[];
  importFolderAsLinked(input: {
    libraryId: string;
    sourceRootPath: string;
    displayName?: string;
    /** Serpent-316493: managed folder to hang the linked root under. */
    parentFolderId?: string | null;
    /**
     * Worker RPC passes false so watcher setup runs after the command returns.
     * In-process tests keep the default and still see watchers immediately.
     */
    reconcileWatchers?: boolean;
  }): LinkedFolderSummary;
  relinkMissingFolderAsync(input: {
    libraryId: string; folderId: string; newRootPath: string;
  }): Promise<LinkedFolderSummary>;
  relinkMissingFoldersBatchAsync(input: {
    libraryId: string;
    mappings: readonly { folderId: string; newRootPath: string }[];
  }): Promise<{
    relinkedFolders: LinkedFolderSummary[];
    relinkedCount: number;
    failedCount: number;
  }>;
  relinkMissingFolder(input: {
    libraryId: string;
    folderId: string;
    newRootPath: string;
  }): LinkedFolderSummary;
}

export interface ImageSequenceLinkedImportInternal {
  insertImageSequence(openLibrary: OpenLibrary, frames: readonly { assetId: string; frameNumber: number }[], fps: number): string;
  cancelHiddenSequenceMemberMediaJobs(openLibrary: OpenLibrary, hiddenAssetIds: readonly string[]): void;
  repairUndisplayablePngThumbnails(openLibrary: OpenLibrary): void;
  cancelQueuedHiddenSequenceMemberJobs(openLibrary: OpenLibrary): void;
  dissolveImageSequencesForAssets(openLibrary: OpenLibrary, assetIds: readonly string[]): void;
  createDetectedImageSequences(openLibrary: OpenLibrary, assetIds: readonly string[], fps?: number): string[];
  imageDimensionsForAsset(openLibrary: OpenLibrary, asset: {
      relative_file_path: string;
      location_kind: 'managed' | 'linked';
      linked_folder_id: string | null;
    }): { width: number; height: number } | null;
  imageDimensionsForAssetAsync(openLibrary: OpenLibrary, asset: {
      relative_file_path: string;
      location_kind: 'managed' | 'linked';
      linked_folder_id: string | null;
    }): Promise<{ width: number; height: number } | null>;
  imageDimensionsForRevisionAsync(openLibrary: OpenLibrary, revisionId: string, asset: {
      relative_file_path: string;
      location_kind: 'managed' | 'linked';
      linked_folder_id: string | null;
    }): Promise<ImageDimensions | null>;
  withImageSequenceSummaries(openLibrary: OpenLibrary, assets: readonly AssetSummary[]): AssetSummary[];
  listAssetSummariesByIds(openLibrary: OpenLibrary, assetIds: readonly string[]): AssetSummary[];
}

export const imageSequenceLinkedImportDomain: ImageSequenceLinkedImportPublic & ImageSequenceLinkedImportInternal & ThisType<LibraryServiceHost> = {
  insertImageSequence(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    frames: readonly { assetId: string; frameNumber: number }[],
    fps: number,
  ): string {
    const sequenceId = randomUUID();
    const now = new Date().toISOString();
    openLibrary.connection.prepare(
      `INSERT INTO asset_sequences
         (sequence_id, primary_asset_id, fps, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(sequenceId, frames[0]!.assetId, fps, now, now);
    const insertFrame = openLibrary.connection.prepare(
      `INSERT INTO asset_sequence_frames
         (sequence_id, asset_id, frame_number, position)
       VALUES (?, ?, ?, ?)`,
    );
    frames.forEach((frame, position) => {
      insertFrame.run(sequenceId, frame.assetId, frame.frameNumber, position);
    });
    this.cancelHiddenSequenceMemberMediaJobs(
      openLibrary,
      frames.slice(1).map((frame) => frame.assetId),
    );
    return sequenceId;
  },

  /**
   * Hidden sequence frames are not browse cards. Cancel leftover primary and
   * palette jobs so they cannot occupy the background queue.
   */
    cancelHiddenSequenceMemberMediaJobs(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    hiddenAssetIds: readonly string[],
  ): void {
    const uniqueIds = [...new Set(hiddenAssetIds.filter(Boolean))];
    if (uniqueIds.length === 0) return;
    const jobIds = sqliteAllInChunks<string, { job_id: string }>({
      connection: openLibrary.connection,
      values: uniqueIds,
      buildSql: (placeholders) =>
        `SELECT job_id
           FROM jobs
          WHERE library_id = ?
            AND kind IN ('generate_thumbnail', 'extract_palette')
            AND status IN ('queued', 'paused', 'running')
            AND asset_id IN (${placeholders})`,
      bind: (chunk) => [openLibrary.summary.libraryId, ...chunk],
    }).map((row) => row.job_id);
    if (jobIds.length === 0) return;
    const now = new Date().toISOString();
    sqliteRunInChunks({
      connection: openLibrary.connection,
      values: jobIds,
      buildSql: (placeholders) =>
        `UPDATE jobs
            SET status = 'cancelled', error_code = 'SEQUENCE_MEMBER', updated_at = ?
          WHERE library_id = ?
            AND status IN ('queued', 'paused', 'running')
            AND job_id IN (${placeholders})`,
      bind: (chunk) => [now, openLibrary.summary.libraryId, ...chunk],
    });
    this.abortActiveMediaJobs(openLibrary.summary.libraryId, jobIds);
    this.mediaJobSummaryCache.invalidate(openLibrary.summary.libraryId);
  },

  /**
   * Chromium cannot paint a 16-bit PNG card. Stamp 8-bit OIIO thumbnails so
   * they are not scanned again, and replace 16-bit ones with a new 8-bit job.
   */
    repairUndisplayablePngThumbnails(this: LibraryServiceHost, openLibrary: OpenLibrary): void {
    const artifactColumns = columnsFor(openLibrary.connection, 'revision_artifacts');
    if (!artifactColumns.has('status') || !artifactColumns.has('generator_version')) return;
    const rows = openLibrary.connection.prepare(
      `SELECT ra.artifact_id, ra.file_path, a.asset_id
         FROM revision_artifacts ra
         JOIN assets a ON a.current_revision_id = ra.revision_id
        WHERE ra.kind = 'thumbnail'
          AND ra.status = 'ready'
          AND ra.mime_type = 'image/png'
          AND ra.invalidated_at IS NULL
          AND ra.generator_version LIKE 'oiio@%'
          AND ra.generator_version NOT LIKE '%display-uint8%'
        LIMIT 24`,
    ).all() as Array<{ artifact_id: string; file_path: string; asset_id: string }>;
    if (rows.length === 0) return;
    const artifactsDir = this.artifactsDir(openLibrary);
    const eightBitIds: string[] = [];
    const rebuildArtifactIds: string[] = [];
    const rebuildAssetIds: string[] = [];
    for (const row of rows) {
      const depth = pngBitDepth(path.join(artifactsDir, row.file_path));
      if (depth === 8) eightBitIds.push(row.artifact_id);
      else if (depth === 16) {
        rebuildArtifactIds.push(row.artifact_id);
        rebuildAssetIds.push(row.asset_id);
      }
    }
    if (eightBitIds.length > 0) {
      sqliteRunInChunks({
        connection: openLibrary.connection,
        values: eightBitIds,
        buildSql: (placeholders) =>
          `UPDATE revision_artifacts
              SET generator_version = generator_version || ';display-uint8'
            WHERE artifact_id IN (${placeholders})
              AND generator_version NOT LIKE '%display-uint8%'`,
      });
    }
    if (rebuildArtifactIds.length === 0) return;
    const now = new Date().toISOString();
    sqliteRunInChunks({
      connection: openLibrary.connection,
      values: rebuildArtifactIds,
      buildSql: (placeholders) =>
        `UPDATE revision_artifacts
            SET invalidated_at = ?
          WHERE artifact_id IN (${placeholders})
            AND invalidated_at IS NULL`,
      bind: (chunk) => [now, ...chunk],
    });
    this.enqueueThumbnailJobs(openLibrary.summary.libraryId, {
      assetIds: [...new Set(rebuildAssetIds)],
      priority: 200,
    });
  },

  cancelQueuedHiddenSequenceMemberJobs(this: LibraryServiceHost, openLibrary: OpenLibrary): void {
    if (!this.catalogVisibilityPresence(openLibrary).sequenceFrames) return;
    const now = new Date().toISOString();
    const result = openLibrary.connection
      .prepare(
        `UPDATE jobs
            SET status = 'cancelled', error_code = 'SEQUENCE_MEMBER', updated_at = ?
          WHERE library_id = ?
            AND kind IN ('generate_thumbnail', 'extract_palette', 'extract_metadata')
            AND status IN ('queued', 'paused')
            AND EXISTS (
              SELECT 1
                FROM asset_sequence_frames hidden_sequence_frame
               WHERE hidden_sequence_frame.asset_id = jobs.asset_id
                 AND hidden_sequence_frame.position > 0
            )`,
      )
      .run(now, openLibrary.summary.libraryId);
    if (result.changes > 0) {
      this.mediaJobSummaryCache.invalidate(openLibrary.summary.libraryId);
    }
  },

  dissolveImageSequencesForAssets(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    assetIds: readonly string[],
  ): void {
    const uniqueIds = [...new Set(assetIds)];
    if (uniqueIds.length === 0) return;
    if (!hasTable(openLibrary.connection, 'asset_sequences')) return;
    const hasFrames = hasTable(openLibrary.connection, 'asset_sequence_frames');
    const sequenceIds = new Set<string>();
    if (hasFrames) {
      for (const row of sqliteAllInChunks<string, { sequence_id: string }>({
        connection: openLibrary.connection,
        values: uniqueIds,
        buildSql: (placeholders) =>
          `SELECT DISTINCT sequence_id FROM asset_sequence_frames WHERE asset_id IN (${placeholders})`,
      })) {
        sequenceIds.add(row.sequence_id);
      }
    }
    for (const row of sqliteAllInChunks<string, { sequence_id: string }>({
      connection: openLibrary.connection,
      values: uniqueIds,
      buildSql: (placeholders) =>
        `SELECT sequence_id FROM asset_sequences WHERE primary_asset_id IN (${placeholders})`,
    })) {
      sequenceIds.add(row.sequence_id);
    }
    if (sequenceIds.size === 0) return;
    const seqList = [...sequenceIds];
    if (hasFrames) {
      sqliteRunInChunks({
        connection: openLibrary.connection,
        values: seqList,
        buildSql: (placeholders) =>
          `DELETE FROM asset_sequence_frames WHERE sequence_id IN (${placeholders})`,
      });
    }
    sqliteRunInChunks({
      connection: openLibrary.connection,
      values: seqList,
      buildSql: (placeholders) =>
        `DELETE FROM asset_sequences WHERE sequence_id IN (${placeholders})`,
    });
  },

  createDetectedImageSequences(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    assetIds: readonly string[],
    fps = 30,
  ): string[] {
    const uniqueIds = [...new Set(assetIds)];
    if (uniqueIds.length === 0) return [];
    const triggerRows = sqliteAllInChunks<string, { relative_file_path: string }>({
      connection: openLibrary.connection,
      values: uniqueIds,
      buildSql: (placeholders) =>
        `SELECT a.relative_file_path
           FROM assets a
          WHERE a.asset_id IN (${placeholders})
            AND a.deleted_at IS NULL`,
    });
    const directories = new Set(
      triggerRows.map((row) => path.posix.dirname(row.relative_file_path)),
    );
    const rowsByDirectory = new Map<
      string,
      Array<{
        asset_id: string;
        relative_file_path: string;
        location_kind: 'managed' | 'linked';
        linked_folder_id: string | null;
      }>
    >();
    for (const directory of directories) {
      const directoryRows = (
        directory === "."
          ? openLibrary.connection.prepare(
              `SELECT a.asset_id, a.relative_file_path, a.location_kind, a.linked_folder_id
                 FROM assets a
                WHERE a.deleted_at IS NULL
                  AND instr(a.relative_file_path, '/') = 0
                  AND NOT EXISTS (
                    SELECT 1
                      FROM asset_sequence_frames sf
                     WHERE sf.asset_id = a.asset_id
                  )`,
            ).all()
          : openLibrary.connection.prepare(
              `SELECT a.asset_id, a.relative_file_path, a.location_kind, a.linked_folder_id
                 FROM assets a
                WHERE a.deleted_at IS NULL
                  AND a.relative_file_path LIKE ? ESCAPE '\\'
                  AND NOT EXISTS (
                    SELECT 1
                      FROM asset_sequence_frames sf
                     WHERE sf.asset_id = a.asset_id
                  )`,
            ).all(
              `${directory.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_")}/%`,
            )
      ) as Array<{
        asset_id: string;
        relative_file_path: string;
        location_kind: 'managed' | 'linked';
        linked_folder_id: string | null;
      }>;
      rowsByDirectory.set(
        directory,
        directoryRows.filter(
          (row) => path.posix.dirname(row.relative_file_path) === directory,
        ),
      );
    }
    const created: string[] = [];
    openLibrary.connection.transaction(() => {
      for (const rows of rowsByDirectory.values()) {
        const rowsByPath = new Map(
          rows.map((row) => [row.relative_file_path, row]),
        );
        for (const candidate of detectImageSequences(
          rows.map((row) => row.relative_file_path),
        )) {
          const candidateRows = candidate.frames.map((frame) => rowsByPath.get(frame.value));
          if (candidateRows.some((row) => row === undefined)) continue;
          const reference = this.imageDimensionsForAsset(openLibrary, candidateRows[0]!);
          if (!reference) continue;
          const dimensionsMatch = candidateRows.every((row) => {
            const size = this.imageDimensionsForAsset(openLibrary, row!);
            return size?.width === reference.width && size.height === reference.height;
          });
          if (!dimensionsMatch) continue;
          const frames = candidate.frames.map((frame, index) => ({
            assetId: candidateRows[index]!.asset_id,
            frameNumber: frame.frameNumber,
          }));
          created.push(this.insertImageSequence(openLibrary, frames, fps));
        }
      }
    })();
    return created;
  },

  imageDimensionsForAsset(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    asset: {
      relative_file_path: string;
      location_kind: 'managed' | 'linked';
      linked_folder_id: string | null;
    },
  ): { width: number; height: number } | null {
    const filePath = asset.location_kind === 'linked'
      ? this.linkedAssetPath(openLibrary, asset.linked_folder_id, asset.relative_file_path)
      : this.folderPath(openLibrary, asset.relative_file_path);
    return readImageDimensionsSync(filePath);
  },

  async imageDimensionsForAssetAsync(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    asset: {
      relative_file_path: string;
      location_kind: 'managed' | 'linked';
      linked_folder_id: string | null;
    },
  ): Promise<{ width: number; height: number } | null> {
    const filePath = asset.location_kind === 'linked'
      ? await this.linkedAssetPathAsync(openLibrary, asset.linked_folder_id, asset.relative_file_path)
      : await this.folderPathAsync(openLibrary, asset.relative_file_path);
    return readImageDimensions(filePath);
  },

  /** Share only in-flight reads; a later revision or reopened library never
   * inherits a completed header or another consumer's cancellation signal.
   */
    imageDimensionsForRevisionAsync(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    revisionId: string,
    asset: {
      relative_file_path: string;
      location_kind: 'managed' | 'linked';
      linked_folder_id: string | null;
    },
  ): Promise<ImageDimensions | null> {
    let state = this.imageHeaderReads.get(openLibrary);
    if (!state) {
      state = {
        reads: new SingleFlightRead<ImageDimensions | null>(),
        admission: new AsyncSemaphore(IMAGE_HEADER_LIBRARY_LIMIT),
      };
      this.imageHeaderReads.set(openLibrary, state);
    }
    // One slow library may occupy three reads, leaving capacity for the next
    // library. Neither consumer can abort another consumer's shared read.
    const { reads, admission } = state;
    const requestedAt = performance.now();
    const load = () => imageHeaderProbeSemaphore.run(undefined, async () => {
      if (this.openById.get(openLibrary.summary.libraryId) !== openLibrary) return null;
      // Another consumer may have durably filled this revision while this
      // request waited for admission. Reuse those facts before opening it again.
      const known = openLibrary.connection.prepare(
        `SELECT width, height FROM revision_artifacts
          WHERE revision_id = ? AND kind = 'extracted_metadata' AND status = 'ready'
            AND invalidated_at IS NULL AND width > 0 AND height > 0
          ORDER BY generated_at DESC, artifact_id DESC LIMIT 1`,
      ).get(revisionId) as ImageDimensions | undefined;
      if (known) return known;
      const startedAt = performance.now();
      try {
        return await this.imageDimensionsForAssetAsync(openLibrary, asset);
      } finally {
        logMediaQueueEvent('image-header-finish', {
          libraryId: openLibrary.summary.libraryId, revisionId,
          admissionMs: startedAt - requestedAt,
          readMs: performance.now() - startedAt,
        });
      }
    });
    return reads.run(revisionId, () => admission.run(undefined, load));
  },

  withImageSequenceSummaries(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    assets: readonly AssetSummary[],
  ): AssetSummary[] {
    if (assets.length === 0) return [];
    // Serpent-verg.2 — lenient read (0031 §1): libraries predating the
    // sequence tables have no memberships; return assets unchanged.
    if (
      !hasTable(openLibrary.connection, 'asset_sequence_frames') ||
      !hasTable(openLibrary.connection, 'asset_sequences')
    ) {
      return assets.map((asset) => ({ ...asset, sequence: null }));
    }
    const assetIds = [...new Set(assets.map((asset) => asset.assetId))];
    const memberships = sqliteAllInChunks<
      string,
      { asset_id: string; position: number; sequence_id: string }
    >({
      connection: openLibrary.connection,
      values: assetIds,
      buildSql: (placeholders) =>
        `SELECT sf.asset_id, sf.position, sf.sequence_id
           FROM asset_sequence_frames sf
          WHERE sf.asset_id IN (${placeholders})`,
    });
    const hiddenIds = new Set(
      memberships
        .filter((membership) => membership.position > 0)
        .map((membership) => membership.asset_id),
    );
    const primaryMembershipIds = new Set(
      memberships
        .filter((membership) => membership.position === 0)
        .map((membership) => membership.asset_id),
    );
    const visible = assets.filter((asset) => !hiddenIds.has(asset.assetId));
    const primaryIds = visible
      .filter((asset) => primaryMembershipIds.has(asset.assetId))
      .map((asset) => asset.assetId);
    if (primaryIds.length === 0) {
      return foldCatalogImageSequenceSummaries({
        assets,
        memberships,
        frameRows: [],
        artifacts: new Map(),
      });
    }
    const sequenceArtifactColumns = columnsFor(openLibrary.connection, 'revision_artifacts');
    const sequenceSourceDimensionColumns = sequenceArtifactColumns.has('width') && sequenceArtifactColumns.has('height')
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
    const frameRows = sqliteAllInChunks<string, {
      sequence_id: string;
      primary_asset_id: string;
      fps: number;
      asset_id: string;
      frame_number: number;
      position: number;
      relative_file_path: string;
      current_revision_id: string;
      availability: 'available' | 'missing';
      deleted_at: string | null;
      byte_size: number;
      source_width: number | null;
      source_height: number | null;
    }>({
      connection: openLibrary.connection,
      values: primaryIds,
      buildSql: (placeholders) =>
        `SELECT s.sequence_id, s.primary_asset_id, s.fps,
                sf.asset_id, sf.frame_number, sf.position,
                a.relative_file_path, a.current_revision_id, a.availability, a.deleted_at,
                r.byte_size
                ${sequenceSourceDimensionColumns}
           FROM asset_sequences s
           JOIN asset_sequence_frames sf ON sf.sequence_id = s.sequence_id
           JOIN assets a ON a.asset_id = sf.asset_id
           JOIN revisions r ON r.revision_id = a.current_revision_id
          WHERE s.primary_asset_id IN (${placeholders})
          ORDER BY s.sequence_id, sf.position`,
    });
    const artifacts = this.thumbnailArtifactMap(
      openLibrary.summary.libraryId,
      frameRows.map((row) => row.asset_id),
    );
    return foldCatalogImageSequenceSummaries({
      assets,
      memberships,
      frameRows,
      artifacts,
    });
  },

  createImageSequence(this: LibraryServiceHost, input: {
    libraryId: string;
    assetIds: string[];
    fps: number;
  }): AssetSummary {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    if (!Number.isFinite(input.fps) || input.fps < 1 || input.fps > 240) {
      throw new LibraryServiceError('INTERNAL_ERROR');
    }
    const uniqueIds = [...new Set(input.assetIds)];
    if (uniqueIds.length < 3 || uniqueIds.length !== input.assetIds.length) {
      throw new LibraryServiceError('INVALID_SELECTION');
    }
    const rows = sqliteAllInChunks<string, { asset_id: string; relative_file_path: string }>({
      connection: openLibrary.connection,
      values: uniqueIds,
      buildSql: (placeholders) =>
        `SELECT a.asset_id, a.relative_file_path
           FROM assets a
          WHERE a.asset_id IN (${placeholders})
            AND a.deleted_at IS NULL
            AND a.availability = 'available'
            AND NOT EXISTS (
              SELECT 1 FROM asset_sequence_frames sf WHERE sf.asset_id = a.asset_id
            )`,
    });
    if (rows.length !== uniqueIds.length) {
      throw new LibraryServiceError('ASSET_STATE_CONFLICT');
    }
    const directories = new Set(rows.map((row) => path.posix.dirname(row.relative_file_path)));
    if (directories.size !== 1) throw new LibraryServiceError('INVALID_SELECTION', { reason: 'IMAGE_SEQUENCE_SELECTION' });
    const candidate = detectImageSequences(rows.map((row) => row.relative_file_path))
      .find((item) => item.frames.length === rows.length);
    if (!candidate) throw new LibraryServiceError('INVALID_SELECTION', { reason: 'IMAGE_SEQUENCE_SELECTION' });
    const byPath = new Map(rows.map((row) => [row.relative_file_path, row.asset_id]));
    const frames = candidate.frames.map((frame) => ({
      assetId: byPath.get(frame.value)!,
      frameNumber: frame.frameNumber,
    }));
    openLibrary.connection.transaction(() => {
      this.insertImageSequence(openLibrary, frames, input.fps);
    })();
    const asset = this.listAssets({ libraryId: input.libraryId, recursive: true })
      .find((item) => item.assetId === frames[0]!.assetId);
    if (!asset) throw new LibraryServiceError('ASSET_NOT_FOUND');
    return asset;
  },

  listImageSequenceFrames(this: LibraryServiceHost, input: {
    libraryId: string;
    assetId: string;
  }): { assetId: string; sequenceId: string; fps: number; frames: AssetSummary[] } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    if (
      !hasTable(openLibrary.connection, 'asset_sequences') ||
      !hasTable(openLibrary.connection, 'asset_sequence_frames')
    ) {
      throw new LibraryServiceError('ASSET_NOT_FOUND');
    }
    const seqRow = openLibrary.connection.prepare(
      `SELECT s.sequence_id, s.primary_asset_id, s.fps
         FROM asset_sequences s
        WHERE s.primary_asset_id = ?
           OR s.sequence_id = ?
           OR EXISTS (
             SELECT 1 FROM asset_sequence_frames sf
              WHERE sf.sequence_id = s.sequence_id AND sf.asset_id = ?
           )
        LIMIT 1`,
    ).get(input.assetId, input.assetId, input.assetId) as
      | { sequence_id: string; primary_asset_id: string; fps: number }
      | undefined;
    if (!seqRow) {
      throw new LibraryServiceError('ASSET_NOT_FOUND');
    }
    const frameRows = openLibrary.connection.prepare(
      `SELECT a.asset_id, a.location_kind, a.managed_folder_id, a.linked_folder_id,
              a.relative_file_path, a.current_revision_id, a.availability,
              r.byte_size, r.modified_at,
              COALESCE(m.rating, 0) AS rating, COALESCE(m.favorite, 0) AS favorite,
              m.sprite_sheet,
              a.deleted_at, a.trashed_from_relative_path
         FROM asset_sequence_frames sf
         JOIN assets a ON a.asset_id = sf.asset_id
         JOIN revisions r ON r.revision_id = a.current_revision_id
         LEFT JOIN asset_metadata m ON m.asset_id = a.asset_id
        WHERE sf.sequence_id = ?
        ORDER BY sf.position ASC`,
    ).all(seqRow.sequence_id) as Array<{
      asset_id: string;
      location_kind: 'managed' | 'linked';
      managed_folder_id: string | null;
      linked_folder_id?: string | null;
      relative_file_path: string;
      current_revision_id: string;
      availability: 'available' | 'missing';
      byte_size: number;
      modified_at: string;
      rating: number;
      favorite: number;
      sprite_sheet?: string | null;
      deleted_at: string | null;
      trashed_from_relative_path: string | null;
    }>;
    const artifactMap = this.thumbnailArtifactMap(
      input.libraryId,
      frameRows.map((row) => row.asset_id),
    );
    const frames = frameRows.map((row) => {
      const base = this.assetSummaryFromRow(row);
      const artifact = artifactMap.get(row.asset_id);
      return {
        ...base,
        thumbnailStatus: artifact ? artifact.status : base.thumbnailStatus,
        thumbnailArtifactId: artifact?.status === 'ready' ? artifact.artifactId : base.thumbnailArtifactId,
        ...(artifact?.hasCustomCover ? { hasCustomCover: true } : {}),
        ...(artifact?.isLivePhoto ? { isLivePhoto: true } : {}),
        width: artifact?.width ?? base.width,
        height: artifact?.height ?? base.height,
        durationMs: artifact?.durationMs ?? base.durationMs ?? null,
        sequence: null,
      };
    });
    return {
      assetId: seqRow.primary_asset_id,
      sequenceId: seqRow.sequence_id,
      fps: seqRow.fps,
      frames,
    };
  },

  dissolveImageSequence(this: LibraryServiceHost, input: {
    libraryId: string;
    sequenceId: string;
  }): string {
    const result = this.dissolveImageSequences({
      libraryId: input.libraryId,
      sequenceIds: [input.sequenceId],
    });
    return result.sequenceIds[0]!;
  },

  dissolveImageSequences(this: LibraryServiceHost, input: {
    libraryId: string;
    sequenceIds: string[];
  }): { sequenceIds: string[] } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const sequenceIds = [...new Set(input.sequenceIds)];
    if (sequenceIds.length === 0) throw new LibraryServiceError('ASSET_NOT_FOUND');
    const existing = withSqliteInPredicate(
      openLibrary.connection,
      'sequence_id',
      sequenceIds,
      (sql, params) =>
        openLibrary.connection
          .prepare(`SELECT sequence_id FROM asset_sequences WHERE ${sql}`)
          .all(...params) as Array<{ sequence_id: string }>,
    );
    if (existing.length !== sequenceIds.length) {
      throw new LibraryServiceError('ASSET_NOT_FOUND');
    }
    sqliteRunInChunks({
      connection: openLibrary.connection,
      values: sequenceIds,
      buildSql: (placeholders) =>
        `DELETE FROM asset_sequences WHERE sequence_id IN (${placeholders})`,
    });
    return { sequenceIds };
  },

  setImageSequenceFps(this: LibraryServiceHost, input: {
    libraryId: string;
    sequenceId: string;
    fps: number;
  }): { sequenceId: string; fps: number } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    if (!Number.isFinite(input.fps) || input.fps < 1 || input.fps > 240) {
      throw new LibraryServiceError('INTERNAL_ERROR');
    }
    const result = openLibrary.connection
      .prepare(
        `UPDATE asset_sequences
            SET fps = ?, updated_at = ?
          WHERE sequence_id = ?`,
      )
      .run(input.fps, new Date().toISOString(), input.sequenceId);
    if (result.changes !== 1) {
      throw new LibraryServiceError('ASSET_NOT_FOUND');
    }
    return { sequenceId: input.sequenceId, fps: input.fps };
  },

  listAssets(this: LibraryServiceHost, input: {
    libraryId: string;
    folderId?: string;
    recursive: boolean;
    showIgnored?: boolean;
    assetIds?: readonly string[];
  }): AssetSummary[] {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const idList = [...new Set((input.assetIds ?? []).filter((id) => id.length > 0))];
    const byIds = idList.length > 0;
    const managedFolder = input.folderId
      ? openLibrary.connection
          .prepare(
            'SELECT folder_id, parent_folder_id, name, relative_path, path_identity FROM managed_folders WHERE folder_id = ?',
          )
          .get(input.folderId) as ManagedFolderRow | undefined
      : undefined;
    const linkedScope = input.folderId && !managedFolder
      ? this.resolveLinkedFolderScope(openLibrary, input.folderId)
      : null;
    if (!byIds && input.folderId && !managedFolder && !linkedScope) {
      throw new LibraryServiceError('FOLDER_NOT_FOUND');
    }
    // Serpent-verg.2 — lenient read (0031 §1): display/derived columns added
    // after the earliest supported schema are whitelisted per table; columns
    // missing on an older library are omitted from the query and filled with
    // degraded defaults instead of failing. Core identity columns below are
    // hard-required (every supported schema has them).
    const connection = openLibrary.connection;
    const assetColumns = columnsFor(connection, 'assets');
    const revisionColumns = columnsFor(connection, 'revisions');
    const artifactColumns = columnsFor(connection, 'revision_artifacts');
    const metadataColumns = columnsFor(connection, 'asset_metadata');
    const selectList = [
      'a.asset_id',
      'a.managed_folder_id',
      'a.linked_folder_id',
      'a.location_kind',
      'a.relative_file_path',
      "CASE WHEN r.revision_id IS NULL THEN 'corrupt:' || a.asset_id ELSE a.current_revision_id END AS current_revision_id",
      "CASE WHEN r.revision_id IS NULL THEN 'missing' ELSE a.availability END AS availability",
      'a.deleted_at',
      ...qualify('a', assetColumns, ['trashed_from_relative_path']),
      ...(revisionColumns.has('byte_size') ? ['COALESCE(r.byte_size, 0) AS byte_size'] : []),
      ...(revisionColumns.has('modified_at')
        ? ["COALESCE(r.modified_at, '1970-01-01T00:00:00.000Z') AS modified_at"]
        : []),
      // Rating/favorite fall back to 0 when the metadata row is absent;
      // when the column itself is missing on an older library the row is
      // filled with 0 below instead of failing.
      ...(metadataColumns.has('rating') ? ['COALESCE(m.rating, 0) AS rating'] : []),
      ...(metadataColumns.has('favorite') ? ['COALESCE(m.favorite, 0) AS favorite'] : []),
      ...(metadataColumns.has('sprite_sheet') ? ['m.sprite_sheet AS sprite_sheet'] : []),
      ...(artifactColumns.has('status') ? ['ra.status AS thumbnail_status'] : []),
      ...(artifactColumns.has('artifact_id') ? ['ra.artifact_id AS thumbnail_artifact_id'] : []),
      ...(artifactColumns.has('generator_version') ? ['ra.generator_version AS thumbnail_generator_version'] : []),
      ...(artifactColumns.has('width')
        ? ['COALESCE(ra.width, video_meta.width) AS artifact_width']
        : []),
      ...(artifactColumns.has('height')
        ? ['COALESCE(ra.height, video_meta.height) AS artifact_height']
        : []),
      ...(artifactColumns.has('duration_ms')
        ? ['video_meta.duration_ms AS artifact_duration_ms']
        : []),
    ].join(',\n');
    const listAssetSql = (idPredicateSql: string): string =>
      `SELECT ${selectList}
         FROM assets a
         LEFT JOIN revisions r ON r.revision_id = a.current_revision_id
         LEFT JOIN asset_metadata m ON m.asset_id = a.asset_id
         ${singleDisplayArtifactJoin(
            'ra',
            artifactColumns.has('status')
              ? "AND chosen.status IN ('ready', 'pending', 'generating', 'failed')"
              : '',
          )}
         LEFT JOIN revision_artifacts video_meta
           ON video_meta.revision_id = a.current_revision_id
          AND video_meta.kind = 'extracted_metadata'
          ${artifactColumns.has('status') ? "AND video_meta.status = 'ready'" : ''}
          AND video_meta.invalidated_at IS NULL
        WHERE ${hasTable(connection, 'linked_ignored_assets')
          ? 'NOT EXISTS (SELECT 1 FROM linked_ignored_assets ignored WHERE ignored.asset_id = a.asset_id) AND '
          : ''}${this.explicitIgnoreSql(connection, 'a', input.showIgnored === true)} AND ${idPredicateSql}
        ORDER BY a.relative_file_path`;
    type ListAssetRow = AssetSummaryRow & {
      deleted_at: string | null;
      trashed_from_relative_path: string | null;
      thumbnail_status: 'ready' | 'pending' | 'generating' | 'failed' | null;
      thumbnail_artifact_id: string | null;
      thumbnail_generator_version: string | null;
      artifact_width: number | null;
      artifact_height: number | null;
      artifact_duration_ms: number | null;
      sprite_sheet?: string | null;
    };
    const rows = byIds
      ? withSqliteInPredicate(connection, 'a.asset_id', idList, (sql, params) =>
        connection.prepare(listAssetSql(sql)).all(...params) as ListAssetRow[])
      : connection.prepare(listAssetSql('1')).all() as ListAssetRow[];

    // Serpent-verg.2 — fill degraded defaults for whitelisted columns that
    // an older library does not have (0031 §1.1): the feature degrades
    // (size/metadata/thumbnail not shown) instead of the query failing.
    // Column-name defaults come from the shared registry; the thumbnail row
    // aliases (thumbnail_status/artifact_*) are keyed by result-field name
    // and stay explicit here.
    const degradedFill: Record<string, unknown> = {
      ...degradedDefaults('assets', missingColumns(connection, 'assets', ['trashed_from_relative_path'])),
      ...degradedDefaults('revisions', missingColumns(connection, 'revisions', ['byte_size', 'modified_at'])),
      ...degradedDefaults('asset_metadata', missingColumns(connection, 'asset_metadata', ['rating', 'favorite', 'sprite_sheet'])),
      ...(!artifactColumns.has('status') ? { thumbnail_status: null } : {}),
      ...(!artifactColumns.has('artifact_id') ? { thumbnail_artifact_id: null } : {}),
      ...(!artifactColumns.has('generator_version') ? { thumbnail_generator_version: null } : {}),
      ...(!artifactColumns.has('width') ? { artifact_width: null } : {}),
      ...(!artifactColumns.has('height') ? { artifact_height: null } : {}),
      ...(!artifactColumns.has('duration_ms') ? { artifact_duration_ms: null } : {}),
    };

    const assets = rows
      .map((row) => ({ ...degradedFill, ...row }))
      .filter((row) => {
        if (byIds) return true;
        if (managedFolder) {
          if (!input.recursive) return row.managed_folder_id === managedFolder.folder_id;
          return (
            row.relative_file_path.startsWith(`${managedFolder.relative_path}/`) ||
            row.managed_folder_id === managedFolder.folder_id
          );
        }
        if (linkedScope) {
          if (row.linked_folder_id !== linkedScope.linkedFolderId) return false;
          if (!input.recursive) {
            return linkedAssetIsDirectChild(row.relative_file_path, linkedScope.relativePath);
          }
          if (linkedScope.relativePath === '') return true;
          return linkedAssetIsUnderDirectory(row.relative_file_path, linkedScope.relativePath);
        }
        return input.recursive || row.managed_folder_id === null;
      })
      .map((row) => this.assetSummaryFromRow({
        ...row,
        thumbnail_status: row.thumbnail_status === 'ready' ? 'ready'
          : row.thumbnail_status === 'failed' ? 'failed'
          : row.thumbnail_status === 'pending' || row.thumbnail_status === 'generating' ? 'pending'
          : null,
        thumbnail_artifact_id: row.thumbnail_status === 'ready' ? row.thumbnail_artifact_id : null,
        has_custom_cover: row.thumbnail_status === 'ready'
          && row.thumbnail_generator_version === CUSTOM_ASSET_COVER_GENERATOR_VERSION,
        is_live_photo: row.thumbnail_status === 'ready'
          && (row.thumbnail_generator_version ?? '').includes('motion=live'),
        media_type: (() => {
          return LibraryServiceState.toSummaryMediaType(
            LibraryServiceState.detectMediaType(row.relative_file_path),
          );
        })(),
      }));
    return this.withImageSequenceSummaries(openLibrary, assets);
  },

  /**
   * Resolve a large affected-id set through listAssets, which now chunks IN
   * binds instead of silently truncating after 200 IDs.
   */
    listAssetSummariesByIds(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    assetIds: readonly string[],
  ): AssetSummary[] {
    const uniqueIds = [...new Set(assetIds.filter((assetId) => assetId.length > 0))];
    if (uniqueIds.length === 0) return [];
    return this.listAssets({
      libraryId: openLibrary.summary.libraryId,
      recursive: true,
      assetIds: uniqueIds,
    }).sort((left, right) =>
      left.relativeFilePath.localeCompare(right.relativeFilePath),
    );
  },

  importFolderAsLinked(this: LibraryServiceHost, input: {
    libraryId: string;
    sourceRootPath: string;
    displayName?: string;
    /** Serpent-316493: managed folder to hang the linked root under. */
    parentFolderId?: string | null;
    /**
     * Worker RPC passes false so watcher setup runs after the command returns.
     * In-process tests keep the default and still see watchers immediately.
     */
    reconcileWatchers?: boolean;
  }): LinkedFolderSummary {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    let sourceRoot: string;
    try {
      sourceRoot = normalizeAbsolutePath(input.sourceRootPath);
    } catch (error) {
      throw serviceError(error, 'INVALID_IMPORT_SOURCE');
    }

    // Serpent-316493: the parent must be an active managed folder of this
    // library. Linked ids never match, so "link under a linked folder" is
    // rejected here rather than silently accepted.
    const parentFolderId = input.parentFolderId ?? null;
    if (parentFolderId !== null) {
      // managed_folders has no library_id column: the library is the database
      // file itself.
      const parent = openLibrary.connection
        .prepare('SELECT folder_id FROM managed_folders WHERE folder_id = ?')
        .get(parentFolderId);
      if (!parent) throw new LibraryServiceError('FOLDER_NOT_FOUND');
    }

    let rootStat: BigIntStats;
    try {
      rootStat = lstatSync(sourceRoot, { bigint: true });
    } catch (error) {
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { cause: error });
    }
    if (rootStat.isSymbolicLink()) throw unsupportedSourceEntry('SYMBOLIC_LINK_NOT_ALLOWED');
    if (!rootStat.isDirectory()) throw unsupportedSourceEntry('UNSUPPORTED_FILE_ENTRY');

    const displayName = input.displayName ?? path.basename(sourceRoot);
    let normalizedName: string;
    try {
      normalizedName = normalizeFolderName(displayName);
    } catch (error) {
      throw serviceError(error, 'INVALID_FOLDER_NAME');
    }

    let canonicalRoot: string;
    try {
      canonicalRoot = realpathSync(sourceRoot);
    } catch (error) {
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { cause: error });
    }
    // realpath is the linked-folder identity: it canonicalizes case-insensitive
    // equivalents on APFS/NTFS and resolves any trailing-slash variants, which
    // is sufficient to prevent linking the same physical root twice. portable
    // path identity (NFC + casefold per segment) is not used here because the
    // helper rejects absolute paths; the linked root is device-specific anyway.
    const pathIdentity = canonicalRoot;

    // Serpent-316493 rejection rules: the library's own tree is managed by
    // Serpent, and a folder already covered by a linked root would be indexed
    // twice. Both are reported with a specific reason so the UI can explain.
    let canonicalLibraryPath = openLibrary.summary.libraryPath;
    try {
      canonicalLibraryPath = realpathSync(canonicalLibraryPath);
    } catch {
      // Unresolvable library path: fall back to the configured one.
    }
    if (pathIsWithin(canonicalLibraryPath, canonicalRoot)) {
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
        reason: 'LINKED_SOURCE_INSIDE_LIBRARY',
      });
    }
    const linkedRoots = openLibrary.connection
      .prepare('SELECT absolute_root_path FROM linked_folders WHERE library_id = ?')
      .all(input.libraryId) as Array<{ absolute_root_path: string }>;
    for (const linkedRoot of linkedRoots) {
      if (!pathIsWithin(linkedRoot.absolute_root_path, canonicalRoot)) continue;
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
        reason:
          linkedRoot.absolute_root_path === canonicalRoot
            ? 'LINKED_SOURCE_ALREADY_LINKED'
            : 'LINKED_SOURCE_INSIDE_LINKED_FOLDER',
      });
    }

    const existing = openLibrary.connection
      .prepare('SELECT folder_id FROM linked_folders WHERE path_identity = ?')
      .get(pathIdentity);
    if (existing) {
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
        reason: 'LINKED_SOURCE_ALREADY_LINKED',
      });
    }

    const folderId = randomUUID();
    const importId = randomUUID();
    const defaultRules = DEFAULT_LINKED_FOLDER_RULES.map((rule) => ({ ...rule, ruleId: randomUUID() }));
    let lastProgressAt = 0;
    const emitLinkedProgress = (
      phase: ImportProgressEvent['phase'],
      filesProcessed: number,
      totalFiles: number,
      bytesProcessed: number,
      totalBytes: number,
      force = false,
    ): void => {
      const now = Date.now();
      if (!force && now - lastProgressAt < 200) return;
      lastProgressAt = now;
      this.emitLinkedFolderImportProgress(
        importId,
        phase,
        filesProcessed,
        totalFiles,
        bytesProcessed,
        totalBytes,
      );
    };

    try {
      emitLinkedProgress('validate', 0, 0, 0, 0, true);
      let scannedBytes = 0;
      const directories: string[] = [];
      const entries = this.enumerateLinkedSources(
        canonicalRoot,
        folderId,
        defaultRules,
        (relativePath, pathKind) => this.isExplicitlyIgnored(
          openLibrary,
          'linked',
          folderId,
          relativePath,
          pathKind,
        ),
        (foundCount, entryBytes) => {
          scannedBytes += entryBytes;
          emitLinkedProgress('validate', foundCount, 0, scannedBytes, 0);
        },
        (relativePath) => directories.push(relativePath),
      );
      const totalBytes = scannedBytes;
      emitLinkedProgress('copy', 0, entries.length, 0, totalBytes, true);
      const now = new Date().toISOString();
      const sourceDeviceHintValue = sourceDeviceHint(
        rootStat.dev,
        rootStat.ino,
        directoryBirthNs(rootStat),
      );
      const importedAssetIds: string[] = [];

      openLibrary.connection.transaction(() => {
        openLibrary.connection
          .prepare(
            `INSERT INTO linked_folders
             (folder_id, library_id, display_name, absolute_root_path, source_device_hint,
              status, path_identity, parent_folder_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'available', ?, ?, ?, ?)`,
          )
          .run(
            folderId,
            openLibrary.summary.libraryId,
            normalizedName,
            canonicalRoot,
            sourceDeviceHintValue,
            pathIdentity,
            parentFolderId,
            now,
            now,
          );
        const insertRule = openLibrary.connection.prepare(
          `INSERT INTO linked_folder_rules(rule_id, folder_id, position, action, target, pattern, enabled)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        );
        defaultRules.forEach((rule, position) => insertRule.run(
          rule.ruleId, folderId, position, rule.action, rule.target, rule.pattern, 1,
        ));
        const insertAsset = openLibrary.connection.prepare(
          `INSERT INTO assets
           (asset_id, location_kind, managed_folder_id, linked_folder_id, relative_file_path,
            path_identity, current_revision_id, availability, source_device, source_inode,
            created_at, updated_at)
         VALUES (?, 'linked', NULL, ?, ?, ?, ?, 'available', ?, ?, ?, ?)`,
        );
        const insertRevision = openLibrary.connection.prepare(
          `INSERT INTO revisions
           (revision_id, asset_id, parent_revision_id, byte_size, modified_at,
            original_filename, origin, accepted_at)
         VALUES (?, ?, NULL, ?, ?, ?, 'import', ?)`,
        );
        // These assets have just been created and cannot have tags, metadata,
        // or a prior search row. Build their initial FTS content from the
        // import snapshot instead of rereading four tables for every file.
        const insertInitialSearch = openLibrary.connection.prepare(
          `INSERT INTO asset_search_index
           (asset_id, filename, tags, description, source_url, author, folder_path, metadata_text)
           VALUES (?, ?, '', '', '', '', ?, ?)`,
        );
        let filesProcessed = 0;
        let bytesProcessed = 0;
        for (const entry of entries) {
          const assetId = randomUUID();
          const revisionId = randomUUID();
          const assetPathIdentity = portablePathIdentity(entry.relativePath);
          insertAsset.run(
            assetId,
            folderId,
            entry.relativePath,
            assetPathIdentity,
            revisionId,
            entry.sourceDevice,
            entry.sourceInode,
            now,
            now,
          );
          insertRevision.run(
            revisionId,
            assetId,
            entry.byteSize,
            entry.modifiedAt,
            entry.originalFilename,
            now,
          );
          insertInitialSearch.run(
            assetId,
            normalizeSearchText(buildFileName(entry.relativePath)),
            normalizeSearchText(buildFolderPath(entry.relativePath)),
            normalizeSearchText(buildMetadataText({
              availability: 'available',
              byteSize: entry.byteSize,
              relativeFilePath: entry.relativePath,
            })),
          );
          importedAssetIds.push(assetId);
          filesProcessed += 1;
          bytesProcessed += entry.byteSize;
          emitLinkedProgress(
            'copy',
            filesProcessed,
            entries.length,
            bytesProcessed,
            totalBytes,
            filesProcessed === entries.length,
          );
        }
        this.linkedDirectoryIndex(openLibrary).replace(folderId, directories);
      })();
      // GitHub #45: emit complete as soon as catalog rows are committed so
      // the renderer can drop “正在导入”. Header probes still run next for
      // masonry, but a late copy event cannot resurrect the overlay.
      emitLinkedProgress(
        'complete',
        entries.length,
        entries.length,
        totalBytes,
        totalBytes,
        true,
      );
      // A linked folder is the disk directory itself. Numbered frames stay as
      // separate files, and content that already exists elsewhere in the
      // library is still listed. Copy import is the path that asks about
      // sequences and content duplicates.
      // Header probes stay on the visible-window / dimension-backfill lanes.
      // Watcher reconcile is optional here so the Worker RPC can return as soon
      // as the catalog is committed (GitHub #45): overlay and later commands
      // do not wait on fs.watch setup.
      if (input.reconcileWatchers !== false) {
        this.reconcileLinkedWatchers(openLibrary);
      }

      if (importedAssetIds.length > 0) {
        this.emitAssetsImported(input.libraryId, importedAssetIds, 'linked-folder', folderId);
      }

      return {
        folderId,
        displayName: normalizedName,
        status: 'available',
        assetCount: entries.length,
        absoluteRootPath: canonicalRoot,
        linkedFolderId: folderId,
        relativePath: '',
        // Serpent-316493: echo the requested parent (null = library root).
        parentFolderId,
        createdAt: now,
        // New linked root: default look, matching listLinkedFolders.
        appearance: null,
      };
    } catch (error) {
      emitLinkedProgress('failed', 0, 0, 0, 0, true);
      throw error;
    }
  },

  async relinkMissingFolderAsync(this: LibraryServiceHost, input: {
    libraryId: string; folderId: string; newRootPath: string;
  }): Promise<LinkedFolderSummary> {
    const result = this.relinkMissingFolder(input);
    // Watcher registration does not deliver an initial event for existing directories.
    await this.runWatcherReconciliation(input.libraryId, 'watcher', 'linked-folder.relink', [input.folderId]);
    return result;
  },

  async relinkMissingFoldersBatchAsync(this: LibraryServiceHost, input: {
    libraryId: string;
    mappings: readonly { folderId: string; newRootPath: string }[];
  }): Promise<{
    relinkedFolders: LinkedFolderSummary[];
    relinkedCount: number;
    failedCount: number;
  }> {
    const relinkedFolders: LinkedFolderSummary[] = [];
    let failedCount = 0;
    for (const mapping of input.mappings) {
      try {
        const linkedFolder = this.relinkMissingFolder({
          libraryId: input.libraryId,
          folderId: mapping.folderId,
          newRootPath: mapping.newRootPath,
        });
        relinkedFolders.push(linkedFolder);
      } catch (error) {
        failedCount += 1;
        this.diagnose('linked-folder.relink-batch-item-failed', error, {
          folderId: mapping.folderId,
        });
      }
    }
    if (relinkedFolders.length > 0) {
      await this.runWatcherReconciliation(
        input.libraryId,
        'watcher',
        'linked-folder.relink',
        relinkedFolders.map((folder) => folder.folderId),
      );
    }
    return {
      relinkedFolders,
      relinkedCount: relinkedFolders.length,
      failedCount,
    };
  },

  relinkMissingFolder(this: LibraryServiceHost, input: {
    libraryId: string;
    folderId: string;
    newRootPath: string;
  }): LinkedFolderSummary {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    // The explicit relink is authoritative for the new root. Fence any
    // in-flight watcher/open snapshot before changing the path it describes.
    this.cancelReconciliationForClientMutation(input.libraryId);
    const folder = openLibrary.connection
      .prepare(
        `SELECT folder_id, display_name, created_at, appearance_glyph_kind,
                appearance_glyph_value, appearance_color_id
           FROM linked_folders WHERE folder_id = ?`,
      )
      .get(input.folderId) as
        | {
            folder_id: string;
            display_name: string;
            created_at: string;
            appearance_glyph_kind?: string | null;
            appearance_glyph_value?: string | null;
            appearance_color_id?: string | null;
          }
        | undefined;
    if (!folder) throw new LibraryServiceError('FOLDER_NOT_FOUND');

    let newRoot: string;
    try {
      newRoot = normalizeAbsolutePath(input.newRootPath);
    } catch (error) {
      throw serviceError(error, 'INVALID_IMPORT_SOURCE');
    }
    let rootStat: BigIntStats;
    try {
      rootStat = lstatSync(newRoot, { bigint: true });
    } catch (error) {
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { cause: error });
    }
    if (rootStat.isSymbolicLink()) throw unsupportedSourceEntry('SYMBOLIC_LINK_NOT_ALLOWED');
    if (!rootStat.isDirectory()) throw unsupportedSourceEntry('UNSUPPORTED_FILE_ENTRY');

    let canonicalNewRoot: string;
    try {
      canonicalNewRoot = realpathSync(newRoot);
    } catch (error) {
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { cause: error });
    }
    const newPathIdentity = canonicalNewRoot;
    const conflict = openLibrary.connection
      .prepare(
        'SELECT folder_id FROM linked_folders WHERE path_identity = ? AND folder_id != ?',
      )
      .get(newPathIdentity, input.folderId);
    if (conflict) throw new LibraryServiceError('FOLDER_ALREADY_EXISTS');

    const sourceDeviceHintValue = sourceDeviceHint(
      rootStat.dev,
      rootStat.ino,
      directoryBirthNs(rootStat),
    );
    const now = new Date().toISOString();

    let linkedAssetCount = 0;
    openLibrary.connection.transaction(() => {
      openLibrary.connection
        .prepare(
          `UPDATE linked_folders
              SET absolute_root_path = ?, source_device_hint = ?, status = 'available',
                  path_identity = ?, updated_at = ?
            WHERE folder_id = ?`,
        )
        .run(canonicalNewRoot, sourceDeviceHintValue, newPathIdentity, now, input.folderId);
      this.linkedDirectoryIndex(openLibrary).replace(input.folderId, []);

      const assets = openLibrary.connection
        .prepare(
          'SELECT asset_id, relative_file_path, current_revision_id, availability FROM assets WHERE linked_folder_id = ?',
        )
        .all(input.folderId) as Array<{
          asset_id: string;
          relative_file_path: string;
          current_revision_id: string;
          availability: 'available' | 'missing';
        }>;
      linkedAssetCount = assets.length;
      for (const asset of assets) {
        const assetPath = path.join(canonicalNewRoot, ...asset.relative_file_path.split('/'));
        let fileStat;
        try {
          // Route through the same stat seam as refreshManagedAssets so tests
          // can inject non-missing-path faults (EACCES/EIO) deterministically.
          fileStat = this.options.assetLstat
            ? this.options.assetLstat(assetPath)
            : lstatSync(assetPath, { bigint: true });
        } catch (error) {
          if (!isMissingPathError(error)) {
            this.diagnose(
              'linked-folder.relink-skip-asset',
              new LibraryServiceError('IMPORT_APPLY_FAILED', { cause: error }),
              { folderId: input.folderId, relativePath: asset.relative_file_path },
            );
          }
          fileStat = undefined;
        }
        if (!fileStat?.isFile() || fileStat.isSymbolicLink()) {
          if (asset.availability === 'available') {
            openLibrary.connection
              .prepare("UPDATE assets SET availability = 'missing', updated_at = ? WHERE asset_id = ?")
              .run(now, asset.asset_id);
          }
          continue;
        }
        const revisionId = randomUUID();
        openLibrary.connection
          .prepare(
            `INSERT INTO revisions
               (revision_id, asset_id, parent_revision_id, byte_size, modified_at,
                original_filename, origin, accepted_at)
             VALUES (?, ?, ?, ?, ?, ?, 'external_change', ?)`,
          )
          .run(
            revisionId,
            asset.asset_id,
            asset.current_revision_id,
            Number(fileStat.size),
            fileStat.mtime.toISOString(),
            path.posix.basename(asset.relative_file_path),
            now,
          );
        openLibrary.connection
          .prepare(
            "UPDATE assets SET current_revision_id = ?, availability = 'available', updated_at = ? WHERE asset_id = ?",
          )
          .run(revisionId, now, asset.asset_id);
      }
    })();
    this.reconcileLinkedWatchers(openLibrary);

    const countRow = openLibrary.connection
      .prepare(`SELECT COUNT(*) AS count FROM assets a
                 WHERE a.linked_folder_id = ?
                   AND NOT EXISTS (
                     SELECT 1
                       FROM asset_sequence_frames hidden_sequence_frame
                      WHERE hidden_sequence_frame.asset_id = a.asset_id
                        AND hidden_sequence_frame.position > 0
                   )`)
      .get(input.folderId) as { count: number };
    if (linkedAssetCount > 0) this.emitClientAssetsChanged(input.libraryId, linkedAssetCount, true);
    return {
      folderId: input.folderId,
      displayName: folder.display_name,
      status: 'available',
      assetCount: countRow.count,
      absoluteRootPath: canonicalNewRoot,
      linkedFolderId: input.folderId,
      relativePath: '',
      parentFolderId: null,
      createdAt: folder.created_at,
      // Relinking keeps the custom look the user already chose.
      appearance: sanitizeEntityAppearance({
        glyphKind: folder.appearance_glyph_kind,
        glyphValue: folder.appearance_glyph_value,
        colorId: folder.appearance_color_id,
      }),
    };
  },
};
