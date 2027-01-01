import { buildOnlineAssetFilename, classifyOnlineUrl, isOnlineStreamLikelyExpired, isUnusableOnlinePageTitle, type OnlineAssetDescriptor, type OnlineAssetKind, parseOnlineAssetDescriptor, sanitizeOnlineFilenameBase, serializeOnlineAssetDescriptor, validateOnlineHttpUrl } from '../../../shared/online-assets';
import { LibraryServiceError, type MediaExecutionContext, type OpenLibrary } from '../infra/domain-models-and-errors';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { closeSync, copyFileSync, existsSync, fsyncSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, statfsSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { assertNameWithinFsLimit, runSharpDecoder, sha256AndContentFingerprintFileAtPath } from '../infra/process-and-fs-runtime';
import { CUSTOM_ASSET_COVER_GENERATOR_VERSION, IMPORTED_THUMBNAIL_NORMALIZATION_JOB } from '../../imported-thumbnail-policy';
import { pathIsWithin } from '../../path-utils';
import { LibraryServiceState } from '../service-core';
import { tmpdir } from 'node:os';
import { isOnlineAssetExtension, isSupportedOnlineVideoExtension } from '../../../shared/media-formats';
import { resolveFfmpegPath, resolveFfprobePath } from '../../binary-resolver';
import { resolveFfmpegHttpProxyForUrl } from '../../online/online-worker-runtime';
import { durationSecondsFromProbeStdout } from '../../video-poster-seek';
import { spawn } from 'node:child_process';
import { requireSharp } from '../infra/media-and-url-utils';
import { renderOnlineThumbnailJpeg } from '../../online/online-worker-helpers';
import type { AssetSummary } from '../../../shared/asset-types';
import type { LibraryServiceHost } from '../service-host';

export interface OnlineAssetVideoPublic {
  createOnlineAsset(input: {
    libraryId: string;
    folderId?: string;
    url: string;
    kind?: OnlineAssetKind;
    title?: string;
    tags?: string[];
    notes?: string;
    skipResolve?: boolean;
  }): Promise<{ asset: AssetSummary; descriptor: OnlineAssetDescriptor }>;
  readOnlineAsset(input: {
    libraryId: string;
    assetId: string;
  }): Promise<{ assetId: string; descriptor: OnlineAssetDescriptor; isFallbackThumbnail: boolean }>;
  updateOnlineAsset(input: {
    libraryId: string;
    assetId: string;
    url?: string;
    title?: string;
    description?: string | null;
    coverUrl?: string | null;
    streamUrl?: string | null;
    embedUrl?: string | null;
  }): Promise<{ asset: AssetSummary; descriptor: OnlineAssetDescriptor }>;
  refreshOnlineAsset(input: {
    libraryId: string;
    assetId: string;
    refreshCover?: boolean;
  }): Promise<{ asset: AssetSummary; descriptor: OnlineAssetDescriptor }>;
  downloadOnlineVideo(input: {
    libraryId: string;
    assetId: string;
  }): Promise<{ asset: AssetSummary }>;
  saveOnlineVideoFrame(input: {
    libraryId: string;
    assetId: string;
    imageBase64: string;
    mimeType?: 'image/png' | 'image/jpeg' | 'image/webp';
    timestampMs?: number;
  }): Promise<{ asset: AssetSummary }>;
  setOnlineAssetCover(input: {
    libraryId: string;
    assetId: string;
    imageBase64: string;
    mimeType?: 'image/png' | 'image/jpeg' | 'image/webp';
  }): Promise<{ asset: AssetSummary; artifactId: string }>;
  setAssetCustomCover(input: {
    libraryId: string;
    assetId: string;
    source:
      | { kind: 'asset'; coverAssetId: string }
      | { kind: 'file'; filePath: string }
      | { kind: 'bytes'; imageBase64: string; mimeType?: 'image/png' | 'image/jpeg' | 'image/webp' };
  }): Promise<{
    asset: AssetSummary;
    artifactId: string;
    width: number;
    height: number;
    byteSize: number;
    mimeType: 'image/webp' | 'image/jpeg';
  }>;
  clearAssetCustomCover(input: {
    libraryId: string;
    assetId: string;
  }): { asset: AssetSummary; cleared: boolean };
}

export interface OnlineAssetVideoInternal {
  resolveDescriptorFromUrl(url: string, preferredKind?: OnlineAssetKind, skipResolve?: boolean): Promise<OnlineAssetDescriptor>;
  readManagedOnlineAssetRecord(openLibrary: OpenLibrary, assetId: string): {
    asset_id: string;
    relative_file_path: string;
    current_revision_id: string;
    location_kind: 'managed' | 'linked';
    linked_folder_id: string | null;
    availability: 'available' | 'missing';
    deleted_at: string | null;
  };
  writeDescriptorReplacement(openLibrary: OpenLibrary, assetId: string, row: { relative_file_path: string; current_revision_id: string }, absolutePath: string, descriptor: OnlineAssetDescriptor, invalidateArtifacts: boolean): AssetSummary;
  syncOnlineAssetFilenameForTitle(openLibrary: OpenLibrary, assetId: string, descriptor: OnlineAssetDescriptor, currentRelativePath: string, directoryPathLength: number): AssetSummary | undefined;
  captureOnlineVideoFrameAtThirtyPercent(descriptor: OnlineAssetDescriptor, execution: MediaExecutionContext): Promise<Uint8Array | undefined>;
  remuxHlsStreamWithFfmpeg(streamUrl: string, outputPath: string): Promise<void>;
  customCoverAssetSummary(openLibrary: OpenLibrary, assetId: string): AssetSummary;
}

export const onlineAssetVideoDomain: OnlineAssetVideoPublic & OnlineAssetVideoInternal & ThisType<LibraryServiceHost> = {
  // ── Online Webpage & Online Video Assets (Issue #95) ───────────────────

    async resolveDescriptorFromUrl(this: LibraryServiceHost, 
    url: string,
    preferredKind?: OnlineAssetKind,
    skipResolve?: boolean,
  ): Promise<OnlineAssetDescriptor> {
    const classified = classifyOnlineUrl(url, preferredKind);
    if (!classified) {
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { reason: 'IO_ERROR' });
    }
    const baseDescriptor: OnlineAssetDescriptor = {
      version: 1,
      kind: preferredKind ?? classified.kind,
      url: classified.normalizedUrl,
      title: classified.suggestedTitle,
      site: classified.site,
      provider: classified.provider,
      ...(classified.streamUrl ? { streamUrl: classified.streamUrl } : {}),
      ...(classified.streamKind ? { streamKind: classified.streamKind } : {}),
      ...(classified.embedUrl ? { embedUrl: classified.embedUrl } : {}),
      ...(classified.fallbackCoverUrl ? { coverUrl: classified.fallbackCoverUrl } : {}),
      capturedAt: new Date().toISOString(),
    };
    if (skipResolve || !this.options.onlineMediaResolver) {
      return baseDescriptor;
    }
    try {
      const response = await this.options.onlineMediaResolver({
        type: 'online-media.resolve.request',
        requestId: randomUUID(),
        url: classified.normalizedUrl,
        preferredKind: preferredKind ?? classified.kind,
      });
      if (!response.result.ok) {
        return baseDescriptor;
      }
      const r = response.result;
      return {
        version: 1,
        kind: preferredKind ?? r.kind,
        url: validateOnlineHttpUrl(r.url) ?? classified.normalizedUrl,
        title: r.title.trim() || baseDescriptor.title,
        site: r.site.trim() || baseDescriptor.site,
        provider: r.provider,
        ...(r.description ? { description: r.description } : {}),
        ...(r.coverUrl ? { coverUrl: r.coverUrl } : {}),
        ...(r.faviconUrl ? { faviconUrl: r.faviconUrl } : {}),
        ...(r.streamUrl ? { streamUrl: r.streamUrl } : {}),
        ...(r.streamKind ? { streamKind: r.streamKind } : {}),
        ...(r.streamExpiresAt ? { streamExpiresAt: r.streamExpiresAt } : {}),
        ...(r.embedUrl ? { embedUrl: r.embedUrl } : {}),
        ...(r.durationMs !== undefined ? { durationMs: r.durationMs } : {}),
        ...(r.width !== undefined ? { width: r.width } : {}),
        ...(r.height !== undefined ? { height: r.height } : {}),
        capturedAt: new Date().toISOString(),
      };
    } catch {
      return baseDescriptor;
    }
  },

  readManagedOnlineAssetRecord(this: LibraryServiceHost, openLibrary: OpenLibrary, assetId: string): {
    asset_id: string;
    relative_file_path: string;
    current_revision_id: string;
    location_kind: 'managed' | 'linked';
    linked_folder_id: string | null;
    availability: 'available' | 'missing';
    deleted_at: string | null;
  } {
    const row = openLibrary.connection
      .prepare(
        `SELECT asset_id, relative_file_path, current_revision_id, location_kind,
                linked_folder_id, availability, deleted_at
           FROM assets
          WHERE asset_id = ?`,
      )
      .get(assetId) as {
        asset_id: string;
        relative_file_path: string;
        current_revision_id: string | null;
        location_kind: 'managed' | 'linked';
        linked_folder_id: string | null;
        availability: 'available' | 'missing';
        deleted_at: string | null;
      } | undefined;
    if (!row || !row.current_revision_id || row.deleted_at !== null || row.availability !== 'available') {
      throw new LibraryServiceError('ASSET_NOT_FOUND', { reason: 'SOURCE_NOT_FOUND' });
    }
    return { ...row, current_revision_id: row.current_revision_id };
  },

  writeDescriptorReplacement(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    assetId: string,
    row: { relative_file_path: string; current_revision_id: string },
    absolutePath: string,
    descriptor: OnlineAssetDescriptor,
    invalidateArtifacts: boolean,
  ): AssetSummary {
    const serialized = serializeOnlineAssetDescriptor(descriptor);
    const dir = path.dirname(absolutePath);
    const tmpPath = path.join(dir, `.serpent-online-update-${randomUUID()}.tmp`);
    this.noteClientFilesystemMutation();
    try {
      writeFileSync(tmpPath, serialized, 'utf-8');
      const fd = openSync(tmpPath, 'r+');
      try {
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(tmpPath, absolutePath);
    } catch (error) {
      try {
        rmSync(tmpPath, { force: true });
      } catch {
        // Best-effort cleanup.
      }
      throw new LibraryServiceError('LIBRARY_NOT_WRITABLE', { cause: error });
    }

    const stat = statSync(absolutePath);
    const now = new Date().toISOString();
    const revisionId = randomUUID();
    const control = this.mediaQueueControl(openLibrary);
    openLibrary.connection.transaction(() => {
      openLibrary.connection
        .prepare(
          `INSERT INTO revisions
             (revision_id, asset_id, parent_revision_id, byte_size, modified_at,
              original_filename, origin, accepted_at)
           VALUES (?, ?, ?, ?, ?, ?, 'replace', ?)`,
        )
        .run(
          revisionId,
          assetId,
          row.current_revision_id,
          stat.size,
          new Date(stat.mtimeMs).toISOString(),
          path.posix.basename(row.relative_file_path),
          now,
        );
      openLibrary.connection
        .prepare(
          `UPDATE assets
              SET current_revision_id = ?, updated_at = ?
            WHERE asset_id = ?`,
        )
        .run(revisionId, now, assetId);
      openLibrary.connection
        .prepare(
          `UPDATE asset_metadata
              SET source_page_url = ?
            WHERE asset_id = ?`,
        )
        .run(descriptor.url, assetId);
      if (invalidateArtifacts) {
        // Keep ready non-fallback covers visible until a refreshed cover
        // succeeds, rather than blanking the card on transient network failures.
        const movedPrimary = openLibrary.connection
          .prepare(
            `UPDATE revision_artifacts
                SET revision_id = ?
              WHERE revision_id = ?
                AND invalidated_at IS NULL
                AND kind IN ('thumbnail', 'video_poster')
                AND status = 'ready'
                AND generator_version NOT LIKE '%-fallback@1'`,
          )
          .run(revisionId, row.current_revision_id);
        openLibrary.connection
          .prepare(
            `UPDATE revision_artifacts
                SET invalidated_at = ?
              WHERE revision_id = ?
                AND invalidated_at IS NULL`,
          )
          .run(now, row.current_revision_id);
        if (movedPrimary.changes > 0) {
          openLibrary.connection
            .prepare(
              `INSERT OR IGNORE INTO jobs
                 (job_id, library_id, asset_id, revision_id, kind, status, priority, progress,
                  attempt_count, created_at, updated_at${control.supported ? ', media_admission_origin' : ''})
               VALUES (?, ?, ?, ?, 'generate_thumbnail', 'queued', 300, 0.0, 0, ?, ?${control.supported ? ", 'automatic'" : ''})`,
            )
            .run(
              randomUUID(),
              openLibrary.summary.libraryId,
              assetId,
              revisionId,
              now,
              now,
            );
        }
      } else {
        openLibrary.connection
          .prepare(
            `UPDATE revision_artifacts
                SET revision_id = ?
              WHERE revision_id = ?
                AND invalidated_at IS NULL`,
          )
          .run(revisionId, row.current_revision_id);
      }
      this.syncAssetSearchContent(openLibrary.connection, assetId);
    })();

    this.options.onAssetsChanged?.({
      type: 'asset.changed',
      libraryId: openLibrary.summary.libraryId,
      changedCount: 1,
      missingCount: 0,
      source: 'content-replace',
    });
    const [asset] = this.managedMoveSummaries(openLibrary, [assetId]);
    if (!asset) throw new LibraryServiceError('ASSET_NOT_FOUND');
    return asset;
  },

  async createOnlineAsset(this: LibraryServiceHost, input: {
    libraryId: string;
    folderId?: string;
    url: string;
    kind?: OnlineAssetKind;
    title?: string;
    tags?: string[];
    notes?: string;
    skipResolve?: boolean;
  }): Promise<{ asset: AssetSummary; descriptor: OnlineAssetDescriptor }> {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    const validUrl = validateOnlineHttpUrl(input.url);
    if (!validUrl) {
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { reason: 'IO_ERROR' });
    }

    const resolved = await this.resolveDescriptorFromUrl(validUrl, input.kind, input.skipResolve);
    const descriptor: OnlineAssetDescriptor = {
      ...resolved,
      ...(input.title?.trim() ? { title: input.title.trim().slice(0, 512) } : {}),
    };
    const serialized = serializeOnlineAssetDescriptor(descriptor);
    const filename = buildOnlineAssetFilename(descriptor.title, descriptor.url, descriptor.kind, {
      directoryPathLength: path.join(openLibrary.summary.libraryPath, 'assets').length + 32,
    });
    assertNameWithinFsLimit(filename);

    const stagingRoot = this.options.extensionStagingRoot ?? tmpdir();
    mkdirSync(stagingRoot, { recursive: true, mode: 0o700 });
    const stageDir = mkdtempSync(path.join(stagingRoot, 'serpent-online-create-'));
    try {
      const stageFile = path.join(stageDir, filename);
      writeFileSync(stageFile, serialized, 'utf-8');
      const prepared = this.prepareOrExecuteImport({
        libraryId: input.libraryId,
        ...(input.folderId === undefined ? {} : { targetFolderId: input.folderId }),
        sourceKind: 'files',
        sourcePaths: [stageFile],
        dedupeSameNameByContent: false,
        sourcePageUrl: descriptor.url,
      });
      const completion = this.finishImportWithoutUserDecision(prepared, {
        suspectedDuplicate: 'create-copy',
        nameConflict: 'keep-both',
      });
      const created = completion.assets[0];
      if (!created) {
        throw new LibraryServiceError('IMPORT_APPLY_FAILED', { reason: 'IO_ERROR' });
      }

      const initialNotes = (input.notes ?? descriptor.description ?? '').trim();
      if (initialNotes.length > 0) {
        const meta = this.getAssetMetadata({ libraryId: input.libraryId, assetId: created.assetId });
        this.setAssetMetadata({
          libraryId: input.libraryId,
          assetId: created.assetId,
          expectedVersion: meta.entityVersion,
          description: initialNotes.slice(0, 10_000),
          sourcePageUrl: descriptor.url,
        });
      }

      if (input.tags && input.tags.length > 0) {
        const tagIds: string[] = [];
        for (const rawName of input.tags) {
          const cleanName = rawName.trim();
          if (!cleanName) continue;
          const existing = openLibrary.connection
            .prepare('SELECT tag_id FROM tags WHERE library_id = ? AND LOWER(name) = LOWER(?) LIMIT 1')
            .get(openLibrary.summary.libraryId, cleanName) as { tag_id: string } | undefined;
          if (existing) {
            tagIds.push(existing.tag_id);
          } else {
            const tag = this.createTag({ libraryId: input.libraryId, name: cleanName, transient: true });
            tagIds.push(tag.tagId);
          }
        }
        if (tagIds.length > 0) {
          this.assignTags({ libraryId: input.libraryId, assetIds: [created.assetId], tagIds });
        }
      }

      const [freshSummary] = this.managedMoveSummaries(openLibrary, [created.assetId]);
      return {
        asset: freshSummary ?? created,
        descriptor,
      };
    } finally {
      try {
        rmSync(stageDir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup.
      }
    }
  },

  async readOnlineAsset(this: LibraryServiceHost, input: {
    libraryId: string;
    assetId: string;
  }): Promise<{ assetId: string; descriptor: OnlineAssetDescriptor; isFallbackThumbnail: boolean }> {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    const row = this.readManagedOnlineAssetRecord(openLibrary, input.assetId);
    if (!isOnlineAssetExtension(row.relative_file_path)) {
      throw new LibraryServiceError('UNSUPPORTED_MEDIA_TYPE');
    }
    const assetPath = this.resolveAssetPath(input.libraryId, input.assetId);
    let descriptor: OnlineAssetDescriptor | null;
    try {
      descriptor = parseOnlineAssetDescriptor(readFileSync(assetPath, 'utf-8'));
    } catch {
      descriptor = null;
    }
    if (!descriptor) {
      throw new LibraryServiceError('ASSET_NOT_FOUND', { reason: 'SOURCE_NOT_FOUND' });
    }
    const thumbMeta = openLibrary.connection
      .prepare(
        `SELECT generator_version
           FROM revision_artifacts
          WHERE revision_id = ?
            AND kind IN ('thumbnail', 'video_poster')
            AND status = 'ready'
            AND invalidated_at IS NULL
          ORDER BY generated_at DESC
          LIMIT 1`,
      )
      .get(row.current_revision_id) as { generator_version?: string | null } | undefined;
    const isFallbackThumbnail = Boolean(thumbMeta?.generator_version?.endsWith('-fallback@1'));
    return { assetId: input.assetId, descriptor, isFallbackThumbnail };
  },

  async updateOnlineAsset(this: LibraryServiceHost, input: {
    libraryId: string;
    assetId: string;
    url?: string;
    title?: string;
    description?: string | null;
    coverUrl?: string | null;
    streamUrl?: string | null;
    embedUrl?: string | null;
  }): Promise<{ asset: AssetSummary; descriptor: OnlineAssetDescriptor }> {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    const row = this.readManagedOnlineAssetRecord(openLibrary, input.assetId);
    if (!isOnlineAssetExtension(row.relative_file_path)) {
      throw new LibraryServiceError('UNSUPPORTED_MEDIA_TYPE');
    }
    const assetPath = this.resolveAssetPath(input.libraryId, input.assetId);
    const current = parseOnlineAssetDescriptor(readFileSync(assetPath, 'utf-8'));
    if (!current) {
      throw new LibraryServiceError('UNSUPPORTED_MEDIA_TYPE');
    }
    const nextUrl = input.url !== undefined ? validateOnlineHttpUrl(input.url) : current.url;
    if (!nextUrl) {
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { reason: 'IO_ERROR' });
    }
    const nextCover = input.coverUrl === null
      ? undefined
      : input.coverUrl !== undefined
        ? (validateOnlineHttpUrl(input.coverUrl) ?? current.coverUrl)
        : current.coverUrl;
    const nextStream = input.streamUrl === null
      ? undefined
      : input.streamUrl !== undefined
        ? (validateOnlineHttpUrl(input.streamUrl) ?? current.streamUrl)
        : current.streamUrl;
    const nextEmbed = input.embedUrl === null
      ? undefined
      : input.embedUrl !== undefined
        ? (validateOnlineHttpUrl(input.embedUrl) ?? current.embedUrl)
        : current.embedUrl;

    const updated: OnlineAssetDescriptor = {
      ...current,
      url: nextUrl,
      ...(input.url !== undefined ? { site: classifyOnlineUrl(nextUrl, current.kind)?.site ?? current.site } : {}),
      title: input.title?.trim() || current.title,
      ...(input.description === null
        ? {}
        : input.description !== undefined
          ? { description: input.description }
          : current.description
            ? { description: current.description }
            : {}),
      ...(nextCover ? { coverUrl: nextCover } : {}),
      ...(nextStream ? { streamUrl: nextStream } : {}),
      ...(nextEmbed ? { embedUrl: nextEmbed } : {}),
    };
    const invalidateCover = nextCover !== current.coverUrl;
    let asset = this.writeDescriptorReplacement(
      openLibrary,
      input.assetId,
      row,
      assetPath,
      updated,
      invalidateCover,
    );
    if (updated.title !== current.title && !isUnusableOnlinePageTitle(updated.title)) {
      const renamed = this.syncOnlineAssetFilenameForTitle(
        openLibrary,
        input.assetId,
        updated,
        row.relative_file_path,
        path.dirname(assetPath).length,
      );
      if (renamed) asset = renamed;
    }
    return { asset, descriptor: updated };
  },

  syncOnlineAssetFilenameForTitle(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    assetId: string,
    descriptor: OnlineAssetDescriptor,
    currentRelativePath: string,
    directoryPathLength: number,
  ): AssetSummary | undefined {
    const currentFileName = path.posix.basename(currentRelativePath);
    const targetFileName = buildOnlineAssetFilename(descriptor.title, descriptor.url, descriptor.kind, {
      directoryPathLength,
    });
    if (targetFileName === currentFileName) return undefined;

    const ext = path.posix.extname(targetFileName);
    const base = targetFileName.slice(0, targetFileName.length - ext.length);
    for (let attempt = 0; attempt <= 20; attempt += 1) {
      const candidate = attempt === 0 ? targetFileName : `${base} (${attempt})${ext}`;
      if (candidate === currentFileName) return undefined;
      try {
        const result = this.renameAssetFile({
          libraryId: openLibrary.summary.libraryId,
          assetId,
          newFileName: candidate,
        });
        return result.asset;
      } catch (error) {
        if (error instanceof LibraryServiceError && error.code === 'ASSET_FILE_NAME_CONFLICT') {
          continue;
        }
        return undefined;
      }
    }
    return undefined;
  },

  async refreshOnlineAsset(this: LibraryServiceHost, input: {
    libraryId: string;
    assetId: string;
    refreshCover?: boolean;
  }): Promise<{ asset: AssetSummary; descriptor: OnlineAssetDescriptor }> {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    const row = this.readManagedOnlineAssetRecord(openLibrary, input.assetId);
    if (!isOnlineAssetExtension(row.relative_file_path)) {
      throw new LibraryServiceError('UNSUPPORTED_MEDIA_TYPE');
    }
    const assetPath = this.resolveAssetPath(input.libraryId, input.assetId);
    const current = parseOnlineAssetDescriptor(readFileSync(assetPath, 'utf-8'));
    if (!current) {
      throw new LibraryServiceError('UNSUPPORTED_MEDIA_TYPE');
    }

    const resolved = await this.resolveDescriptorFromUrl(current.url, current.kind, false);
    const classified = classifyOnlineUrl(current.url, current.kind);
    const resolvedTitle = resolved.title?.trim();
    const canAdoptResolvedTitle = Boolean(
      resolvedTitle
      && !isUnusableOnlinePageTitle(resolvedTitle)
      && (isUnusableOnlinePageTitle(current.title) || resolvedTitle !== classified?.suggestedTitle),
    );
    const refreshed: OnlineAssetDescriptor = {
      ...current,
      ...resolved,
      kind: current.kind,
      title: canAdoptResolvedTitle ? resolvedTitle! : current.title,
      coverUrl: resolved.coverUrl ?? current.coverUrl,
      streamUrl: resolved.streamUrl ?? current.streamUrl,
      streamKind: resolved.streamKind ?? current.streamKind,
      streamExpiresAt: resolved.streamExpiresAt ?? current.streamExpiresAt,
      embedUrl: resolved.embedUrl ?? current.embedUrl,
      capturedAt: new Date().toISOString(),
    };
    let asset = this.writeDescriptorReplacement(
      openLibrary,
      input.assetId,
      row,
      assetPath,
      refreshed,
      input.refreshCover !== false,
    );
    if (refreshed.title !== current.title && !isUnusableOnlinePageTitle(refreshed.title)) {
      const renamed = this.syncOnlineAssetFilenameForTitle(
        openLibrary,
        input.assetId,
        refreshed,
        row.relative_file_path,
        path.dirname(assetPath).length,
      );
      if (renamed) asset = renamed;
    }
    return { asset, descriptor: refreshed };
  },

  async downloadOnlineVideo(this: LibraryServiceHost, input: {
    libraryId: string;
    assetId: string;
  }): Promise<{ asset: AssetSummary }> {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    const row = this.readManagedOnlineAssetRecord(openLibrary, input.assetId);
    if (row.location_kind !== 'managed' || !isSupportedOnlineVideoExtension(row.relative_file_path)) {
      throw new LibraryServiceError('UNSUPPORTED_MEDIA_TYPE');
    }

    const sourceAbsPath = this.resolveAssetPath(input.libraryId, input.assetId);
    let descriptor = parseOnlineAssetDescriptor(readFileSync(sourceAbsPath, 'utf-8'));
    if (!descriptor) {
      throw new LibraryServiceError('UNSUPPORTED_MEDIA_TYPE');
    }

    if ((!descriptor.streamUrl || isOnlineStreamLikelyExpired(descriptor)) && this.options.onlineMediaResolver) {
      const resolved = await this.resolveDescriptorFromUrl(descriptor.url, 'video', false);
      descriptor = {
        ...descriptor,
        ...resolved,
        kind: 'video',
      };
    }

    const assetsDir = path.dirname(sourceAbsPath);
    const stagingRoot = this.options.extensionStagingRoot ?? assetsDir;
    mkdirSync(stagingRoot, { recursive: true, mode: 0o700 });
    const stageDir = mkdtempSync(path.join(stagingRoot, 'serpent-online-video-dl-'));
    try {
      const baseName = path.basename(row.relative_file_path, path.extname(row.relative_file_path));
      let targetExt: '.mp4' | '.webm' | '.m4v' = descriptor.streamKind === 'webm'
        ? '.webm'
        : descriptor.streamKind === 'm4v'
          ? '.m4v'
          : '.mp4';
      let downloadedStagePath = path.join(stageDir, `${baseName}${targetExt}`);

      if (descriptor.streamKind === 'hls' && descriptor.streamUrl) {
        await this.remuxHlsStreamWithFfmpeg(descriptor.streamUrl, downloadedStagePath);
      } else if (this.options.onlineVideoDownloader) {
        const res = await this.options.onlineVideoDownloader({
          type: 'online-media.download-video.request',
          requestId: randomUUID(),
          url: descriptor.url,
          ...(descriptor.streamUrl ? { streamUrl: descriptor.streamUrl } : {}),
          ...(descriptor.streamKind ? { streamKind: descriptor.streamKind } : {}),
          ...(descriptor.provider ? { provider: descriptor.provider } : {}),
          destinationPath: downloadedStagePath,
        });
        if (!res.result.ok) {
          if (res.result.errorCode === 'ONLINE_VIDEO_HLS_REQUIRES_WORKER_FFMPEG' && descriptor.streamUrl) {
            downloadedStagePath = path.join(stageDir, `${baseName}.mp4`);
            targetExt = '.mp4';
            await this.remuxHlsStreamWithFfmpeg(descriptor.streamUrl, downloadedStagePath);
          } else {
            throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
              reason: 'IO_ERROR',
              cause: new Error(res.result.reason ?? res.result.errorCode),
            });
          }
        } else {
          downloadedStagePath = res.result.filePath;
          targetExt = res.result.extension;
        }
      } else {
        throw new LibraryServiceError('INVALID_IMPORT_SOURCE', {
          reason: 'IO_ERROR',
          cause: new Error('Online video downloader is unavailable.'),
        });
      }

      const stageStat = statSync(downloadedStagePath);
      if (!stageStat.isFile() || stageStat.size <= 0) {
        throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { reason: 'IO_ERROR' });
      }
      const available = statfsSync(assetsDir);
      if (BigInt(available.bavail) * BigInt(available.bsize) < BigInt(stageStat.size)) {
        throw new LibraryServiceError('DISK_FULL');
      }

      const parentRelDir = path.posix.dirname(row.relative_file_path);
      let candidateName = `${baseName}${targetExt}`;
      let suffix = 1;
      while (existsSync(path.join(assetsDir, candidateName))) {
        candidateName = `${baseName} (${suffix})${targetExt}`;
        suffix += 1;
      }
      const newRelativePath = parentRelDir === '.' ? candidateName : path.posix.join(parentRelDir, candidateName);
      const targetAbsPath = path.join(assetsDir, candidateName);

      this.noteClientFilesystemMutation();
      const tmpInLibrary = path.join(assetsDir, `.serpent-video-dl-${randomUUID()}.tmp`);
      try {
        copyFileSync(downloadedStagePath, tmpInLibrary);
        const fd = openSync(tmpInLibrary, 'r+');
        try {
          fsyncSync(fd);
        } finally {
          closeSync(fd);
        }
        renameSync(tmpInLibrary, targetAbsPath);
      } catch (error) {
        try {
          rmSync(tmpInLibrary, { force: true });
        } catch {
          // Best-effort cleanup.
        }
        throw new LibraryServiceError('LIBRARY_NOT_WRITABLE', { cause: error });
      }

      const finalStat = statSync(targetAbsPath);
      const hashes = sha256AndContentFingerprintFileAtPath(targetAbsPath);
      const now = new Date().toISOString();
      const revisionId = randomUUID();
      openLibrary.connection.transaction(() => {
        openLibrary.connection
          .prepare(
            `INSERT INTO revisions
               (revision_id, asset_id, parent_revision_id, byte_size, modified_at,
                content_fingerprint, original_filename, origin, accepted_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'replace', ?)`,
          )
          .run(
            revisionId,
            input.assetId,
            row.current_revision_id,
            finalStat.size,
            new Date(finalStat.mtimeMs).toISOString(),
            hashes.contentFingerprint,
            candidateName,
            now,
          );
        openLibrary.connection
          .prepare(
            `UPDATE assets
                SET relative_file_path = ?,
                    current_revision_id = ?,
                    updated_at = ?
              WHERE asset_id = ?`,
          )
          .run(newRelativePath, revisionId, now, input.assetId);
        openLibrary.connection
          .prepare(
            `UPDATE asset_metadata
                SET source_page_url = COALESCE(NULLIF(source_page_url, ''), ?)
              WHERE asset_id = ?`,
          )
          .run(descriptor!.url, input.assetId);
        openLibrary.connection
          .prepare(
            `UPDATE revision_artifacts
                SET invalidated_at = ?
              WHERE revision_id = ?
                AND invalidated_at IS NULL`,
          )
          .run(now, row.current_revision_id);
        this.syncAssetSearchContent(openLibrary.connection, input.assetId);
      })();

      try {
        unlinkSync(sourceAbsPath);
      } catch {
        // If Windows momentarily holds a handle, watcher/reconcile will clean up or flag.
      }

      this.enqueueThumbnailJobs(input.libraryId, {
        assetIds: [input.assetId],
        priority: 300,
        repairFailed: true,
      });
      this.options.onAssetsChanged?.({
        type: 'asset.changed',
        libraryId: input.libraryId,
        changedCount: 1,
        missingCount: 0,
        source: 'content-replace',
        nativeDragPathsChanged: true,
      });
      const [updatedAsset] = this.managedMoveSummaries(openLibrary, [input.assetId]);
      if (!updatedAsset) throw new LibraryServiceError('ASSET_NOT_FOUND');
      return { asset: updatedAsset };
    } finally {
      try {
        rmSync(stageDir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup.
      }
    }
  },

  async captureOnlineVideoFrameAtThirtyPercent(this: LibraryServiceHost, 
    descriptor: OnlineAssetDescriptor,
    execution: MediaExecutionContext,
  ): Promise<Uint8Array | undefined> {
    let targetStream = descriptor.streamUrl;
    if ((!targetStream || isOnlineStreamLikelyExpired(descriptor)) && this.options.onlineMediaResolver) {
      const refreshed = await this.resolveDescriptorFromUrl(descriptor.url, 'video', false);
      if (refreshed.streamUrl) {
        targetStream = refreshed.streamUrl;
      }
    }
    if (!targetStream) return undefined;

    let ffmpegPath: string;
    let ffprobePath: string;
    try {
      ffmpegPath = resolveFfmpegPath();
      ffprobePath = resolveFfprobePath();
    } catch {
      return undefined;
    }

    const proxyUrl = await resolveFfmpegHttpProxyForUrl(targetStream, this.options.onlineProxyUrlProvider);
    const originHeader = (() => {
      try {
        return new URL(descriptor.url).origin;
      } catch {
        return undefined;
      }
    })();
    const headerLines = [
      `Referer: ${descriptor.url}`,
      ...(originHeader ? [`Origin: ${originHeader}`] : []),
    ].join('\r\n') + '\r\n';
    const inputIoArgs = [
      ...(proxyUrl ? ['-http_proxy', proxyUrl] : []),
      '-user_agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
      '-headers', headerLines,
    ];

    let durationSec: number | null =
      typeof descriptor.durationMs === 'number' && descriptor.durationMs > 0
        ? descriptor.durationMs / 1000
        : null;
    if (durationSec === null) {
      try {
        const probeRes = await this.runFfmpeg(
          ffprobePath,
          [
            '-v', 'error',
            ...inputIoArgs,
            '-show_entries', 'format=duration:stream=codec_type,duration',
            '-select_streams', 'v:0',
            '-of', 'json',
            targetStream,
          ],
          { signal: execution.signal },
        );
        if (probeRes.exitCode === 0) {
          durationSec = durationSecondsFromProbeStdout(probeRes.stdout.toString('utf-8'));
        }
      } catch {
        durationSec = null;
      }
    }

    const seekSeconds =
      durationSec !== null && durationSec > 0
        ? Math.min(durationSec * 0.3, Math.max(0, durationSec - 0.05))
        : 1;

    const frameStageRoot = this.options.extensionStagingRoot ?? tmpdir();
    mkdirSync(frameStageRoot, { recursive: true, mode: 0o700 });
    const stageDir = mkdtempSync(path.join(frameStageRoot, 'serpent-online-frame30-'));
    const outFramePath = path.join(stageDir, 'frame.jpg');
    try {
      const args = [
        '-y',
        '-hide_banner',
        '-loglevel', 'error',
        '-threads:v', '1',
        ...inputIoArgs,
        '-ss', seekSeconds.toFixed(3),
        '-i', targetStream,
        '-map', '0:v:0',
        '-an',
        '-sn',
        '-dn',
        '-vf', 'scale=640:-2:force_original_aspect_ratio=decrease',
        '-frames:v', '1',
        '-q:v', '3',
        outFramePath,
      ];
      const run = await this.runFfmpeg(ffmpegPath, args, { signal: execution.signal });
      if (run.exitCode === 0 && existsSync(outFramePath)) {
        const bytes = readFileSync(outFramePath);
        if (bytes.byteLength > 0) {
          return new Uint8Array(bytes);
        }
      }
      return undefined;
    } finally {
      try {
        rmSync(stageDir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup.
      }
    }
  },

  async remuxHlsStreamWithFfmpeg(this: LibraryServiceHost, streamUrl: string, outputPath: string): Promise<void> {
    const ffmpegPath = resolveFfmpegPath();
    const proxyUrl = await resolveFfmpegHttpProxyForUrl(streamUrl, this.options.onlineProxyUrlProvider);
    const args = [
      '-y',
      ...(proxyUrl ? ['-http_proxy', proxyUrl] : []),
      '-i',
      streamUrl,
      '-c',
      'copy',
      '-bsf:a',
      'aac_adtstoasc',
      '-movflags',
      '+faststart',
      outputPath,
    ];
    await new Promise<void>((resolve, reject) => {
      const child = spawn(ffmpegPath, args, {
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'pipe'],
      });
      let stderr = '';
      child.stderr?.on('data', (chunk: Buffer) => {
        if (stderr.length < 2048) stderr += chunk.toString('utf-8');
      });
      child.once('error', (error: Error) => reject(error));
      child.once('exit', (code: number | null) => {
        if (code === 0) resolve();
        else reject(new Error(`ffmpeg exited with code ${code}: ${stderr.trim()}`));
      });
    });
  },

  async saveOnlineVideoFrame(this: LibraryServiceHost, input: {
    libraryId: string;
    assetId: string;
    imageBase64: string;
    mimeType?: 'image/png' | 'image/jpeg' | 'image/webp';
    timestampMs?: number;
  }): Promise<{ asset: AssetSummary }> {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    const row = this.readManagedOnlineAssetRecord(openLibrary, input.assetId);
    const descriptor = parseOnlineAssetDescriptor(
      readFileSync(this.resolveAssetPath(input.libraryId, input.assetId), 'utf-8'),
    );

    const cleanBase64 = input.imageBase64.replace(/^data:image\/[a-z0-9+.-]+;base64,/iu, '');
    const buffer = Buffer.from(cleanBase64, 'base64');
    if (buffer.byteLength === 0 || buffer.byteLength > 10 * 1024 * 1024) {
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { reason: 'UNSUPPORTED_FILE_ENTRY' });
    }

    const ext = input.mimeType === 'image/jpeg'
      ? '.jpg'
      : input.mimeType === 'image/webp'
        ? '.webp'
        : '.png';
    const rawBaseTitle = path.basename(row.relative_file_path, path.extname(row.relative_file_path));
    const timeSuffix = input.timestampMs !== undefined
      ? `-${Math.max(0, Math.round(input.timestampMs / 1000))}s`
      : '';
    const frameBase = sanitizeOnlineFilenameBase(`${rawBaseTitle}-frame${timeSuffix}`, 'frame', {
      maxChars: Math.max(24, 180 - path.join(openLibrary.summary.libraryPath, 'assets').length - ext.length),
      maxUtf8Bytes: Math.max(48, 220 - ext.length),
    });
    const filename = `${frameBase}${ext}`;
    assertNameWithinFsLimit(filename);

    const folderRow = openLibrary.connection
      .prepare('SELECT managed_folder_id FROM assets WHERE asset_id = ? LIMIT 1')
      .get(input.assetId) as { managed_folder_id: string | null } | undefined;
    const targetFolderId = folderRow?.managed_folder_id ?? undefined;

    const stagingRoot = this.options.extensionStagingRoot ?? tmpdir();
    mkdirSync(stagingRoot, { recursive: true, mode: 0o700 });
    const available = statfsSync(stagingRoot);
    if (BigInt(available.bavail) * BigInt(available.bsize) < BigInt(buffer.byteLength)) {
      throw new LibraryServiceError('DISK_FULL');
    }
    const stageDir = mkdtempSync(path.join(stagingRoot, 'serpent-online-frame-'));
    try {
      const frameFile = path.join(stageDir, filename);
      writeFileSync(frameFile, buffer);
      const prepared = this.prepareOrExecuteImport({
        libraryId: input.libraryId,
        ...(targetFolderId === undefined ? {} : { targetFolderId }),
        sourceKind: 'files',
        sourcePaths: [frameFile],
        dedupeSameNameByContent: false,
        ...(descriptor?.url ? { sourcePageUrl: descriptor.url } : {}),
      });
      const completion = this.finishImportWithoutUserDecision(prepared, {
        suspectedDuplicate: 'create-copy',
        nameConflict: 'keep-both',
      });
      const asset = completion.assets[0];
      if (!asset) {
        throw new LibraryServiceError('IMPORT_APPLY_FAILED', { reason: 'IO_ERROR' });
      }
      return { asset };
    } finally {
      try {
        rmSync(stageDir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup.
      }
    }
  },

  async setOnlineAssetCover(this: LibraryServiceHost, input: {
    libraryId: string;
    assetId: string;
    imageBase64: string;
    mimeType?: 'image/png' | 'image/jpeg' | 'image/webp';
  }): Promise<{ asset: AssetSummary; artifactId: string }> {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    const row = this.readManagedOnlineAssetRecord(openLibrary, input.assetId);
    if (!isOnlineAssetExtension(row.relative_file_path)) {
      throw new LibraryServiceError('UNSUPPORTED_MEDIA_TYPE');
    }

    const cleanBase64 = input.imageBase64.replace(/^data:image\/[a-z0-9+.-]+;base64,/iu, '');
    const buffer = Buffer.from(cleanBase64, 'base64');
    if (buffer.byteLength === 0 || buffer.byteLength > 10 * 1024 * 1024) {
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { reason: 'UNSUPPORTED_FILE_ENTRY' });
    }

    const isVideo = isSupportedOnlineVideoExtension(row.relative_file_path);
    const assetPath = this.resolveAssetPath(input.libraryId, input.assetId);
    let descriptor: OnlineAssetDescriptor | null;
    try {
      descriptor = parseOnlineAssetDescriptor(readFileSync(assetPath, 'utf-8'));
    } catch {
      descriptor = null;
    }
    const fallbackDescriptor: OnlineAssetDescriptor = descriptor ?? {
      version: 1,
      kind: isVideo ? 'video' : 'webpage',
      url: 'https://serpent.invalid/',
      title: path.basename(assetPath),
      site: 'web',
      capturedAt: new Date().toISOString(),
    };

    const sharp = this.options.sharpFn ?? requireSharp();
    const rendered = await renderOnlineThumbnailJpeg({
      descriptor: fallbackDescriptor,
      imageBytes: buffer,
      sharp,
    });
    if (rendered.fromFallback) {
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { reason: 'UNSUPPORTED_FILE_ENTRY' });
    }

    const artifactId = randomUUID();
    const artifactsDir = this.artifactsDir(openLibrary);
    mkdirSync(artifactsDir, { recursive: true });
    const artifactRelPath = `${artifactId}.jpg`;
    writeFileSync(path.join(artifactsDir, artifactRelPath), rendered.buffer);

    const now = new Date().toISOString();
    const artifactKind = isVideo ? 'video_poster' : 'thumbnail';
    const generatorVersion = isVideo ? 'online-video@1' : 'online-webpage@1';
    openLibrary.connection.transaction(() => {
      openLibrary.connection
        .prepare(
          `UPDATE revision_artifacts
              SET invalidated_at = ?
            WHERE revision_id = ?
              AND kind = ?
              AND invalidated_at IS NULL`,
        )
        .run(now, row.current_revision_id, artifactKind);
      openLibrary.connection
        .prepare(
          `INSERT INTO revision_artifacts
             (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
              width, height, generator_version, status, generated_at)
           VALUES (?, ?, ?, 'image/jpeg', ?, ?, ?, ?, ?, 'ready', ?)`,
        )
        .run(
          artifactId,
          row.current_revision_id,
          artifactKind,
          rendered.buffer.byteLength,
          artifactRelPath,
          rendered.width,
          rendered.height,
          generatorVersion,
          now,
        );
      openLibrary.connection
        .prepare(
          `UPDATE jobs
              SET status = 'cancelled', updated_at = ?
            WHERE revision_id = ?
              AND kind = 'generate_thumbnail'
              AND status = 'queued'`,
        )
        .run(now, row.current_revision_id);
    })();

    this.options.onAssetsChanged?.({
      type: 'asset.changed',
      libraryId: openLibrary.summary.libraryId,
      changedCount: 1,
      missingCount: 0,
      source: 'client',
    });
    const [asset] = this.managedMoveSummaries(openLibrary, [input.assetId]);
    if (!asset) throw new LibraryServiceError('ASSET_NOT_FOUND');
    return { asset, artifactId };
  },

  customCoverAssetSummary(
    this: LibraryServiceHost,
    openLibrary: OpenLibrary,
    assetId: string,
  ): AssetSummary {
    const [base] = this.managedMoveSummaries(openLibrary, [assetId]);
    if (!base) throw new LibraryServiceError('ASSET_NOT_FOUND');
    const artifact = this.thumbnailArtifactMap(openLibrary.summary.libraryId, [assetId]).get(assetId);
    return {
      ...base,
      thumbnailStatus: artifact?.status ?? null,
      thumbnailArtifactId: artifact?.artifactId ?? null,
      ...(artifact?.hasCustomCover ? { hasCustomCover: true } : {}),
      ...(artifact?.isLivePhoto ? { isLivePhoto: true } : {}),
      ...(artifact?.width != null && artifact.width > 0 ? { width: artifact.width } : {}),
      ...(artifact?.height != null && artifact.height > 0 ? { height: artifact.height } : {}),
      ...(artifact?.durationMs != null ? { durationMs: artifact.durationMs } : {}),
    };
  },

  async setAssetCustomCover(
    this: LibraryServiceHost,
    input: {
      libraryId: string;
      assetId: string;
      source:
        | { kind: 'asset'; coverAssetId: string }
        | { kind: 'file'; filePath: string }
        | { kind: 'bytes'; imageBase64: string; mimeType?: 'image/png' | 'image/jpeg' | 'image/webp' };
    },
  ): Promise<{
    asset: AssetSummary;
    artifactId: string;
    width: number;
    height: number;
    byteSize: number;
    mimeType: 'image/webp' | 'image/jpeg';
  }> {
    const MAX_COVER_FILE_BYTES = 50 * 1024 * 1024;
    const MAX_COVER_BASE64_BYTES = 20 * 1024 * 1024;
    const CUSTOM_COVER_MAX_EDGE = 768;
    const CUSTOM_COVER_MAX_BYTES = 256 * 1024;

    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    this.assertAssetsNotExplicitlyIgnored(openLibrary, [input.assetId]);

    const targetRow = openLibrary.connection
      .prepare(
        `SELECT asset_id, relative_file_path, current_revision_id, deleted_at
           FROM assets
          WHERE asset_id = ?`,
      )
      .get(input.assetId) as {
        asset_id: string;
        relative_file_path: string;
        current_revision_id: string;
        deleted_at: string | null;
      } | undefined;
    if (!targetRow || targetRow.deleted_at !== null) {
      throw new LibraryServiceError('ASSET_NOT_FOUND');
    }

    const mediaType = LibraryServiceState.detectMediaType(targetRow.relative_file_path);
    if (mediaType === 'image') {
      throw new LibraryServiceError('UNSUPPORTED_MEDIA_TYPE');
    }
    const isVideo = mediaType === 'video' || isSupportedOnlineVideoExtension(targetRow.relative_file_path);
    const artifactKind: 'video_poster' | 'thumbnail' = isVideo ? 'video_poster' : 'thumbnail';

    let sourceBuffer: Buffer;
    if (input.source.kind === 'asset') {
      this.assertAssetsNotExplicitlyIgnored(openLibrary, [input.source.coverAssetId]);
      const coverRow = openLibrary.connection
        .prepare(
          `SELECT asset_id, relative_file_path, deleted_at
             FROM assets
            WHERE asset_id = ?`,
        )
        .get(input.source.coverAssetId) as {
          asset_id: string;
          relative_file_path: string;
          deleted_at: string | null;
        } | undefined;
      if (!coverRow || coverRow.deleted_at !== null) {
        throw new LibraryServiceError('ASSET_NOT_FOUND');
      }
      if (LibraryServiceState.detectMediaType(coverRow.relative_file_path) !== 'image') {
        throw new LibraryServiceError('UNSUPPORTED_MEDIA_TYPE');
      }
      const coverAbsPath = this.resolveAssetPath(input.libraryId, input.source.coverAssetId);
      let stat: ReturnType<typeof statSync>;
      try {
        stat = statSync(coverAbsPath);
      } catch {
        throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { reason: 'IO_ERROR' });
      }
      if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_COVER_FILE_BYTES) {
        throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { reason: 'UNSUPPORTED_FILE_ENTRY' });
      }
      sourceBuffer = readFileSync(coverAbsPath);
    } else if (input.source.kind === 'file') {
      const filePath = input.source.filePath.trim();
      if (!filePath) {
        throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { reason: 'UNSUPPORTED_FILE_ENTRY' });
      }
      let stat: ReturnType<typeof statSync>;
      try {
        stat = statSync(filePath);
      } catch {
        throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { reason: 'IO_ERROR' });
      }
      if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_COVER_FILE_BYTES) {
        throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { reason: 'UNSUPPORTED_FILE_ENTRY' });
      }
      sourceBuffer = readFileSync(filePath);
    } else {
      const cleanBase64 = input.source.imageBase64.replace(/^data:image\/[a-z0-9+.-]+;base64,/iu, '');
      sourceBuffer = Buffer.from(cleanBase64, 'base64');
      if (sourceBuffer.byteLength === 0 || sourceBuffer.byteLength > MAX_COVER_BASE64_BYTES) {
        throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { reason: 'UNSUPPORTED_FILE_ENTRY' });
      }
    }

    const sharp = this.options.sharpFn ?? requireSharp();
    const compressed = await runSharpDecoder(
      undefined,
      'interactive',
      async () => {
        const probe = sharp(sourceBuffer, {
          failOn: 'error',
          sequentialRead: true,
          limitInputPixels: false,
        });
        const metadata = await probe.metadata().finally(() => probe.destroy?.());
        if (
          typeof metadata.width !== 'number'
          || typeof metadata.height !== 'number'
          || !Number.isFinite(metadata.width)
          || !Number.isFinite(metadata.height)
          || metadata.width <= 0
          || metadata.height <= 0
        ) {
          throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { reason: 'UNSUPPORTED_FILE_ENTRY' });
        }
        const hasAlpha = metadata.hasAlpha === true || metadata.channels === 4;
        const extension: 'webp' | 'jpg' = hasAlpha ? 'webp' : 'jpg';
        const mimeType: 'image/webp' | 'image/jpeg' = hasAlpha ? 'image/webp' : 'image/jpeg';
        const outputEdges = [CUSTOM_COVER_MAX_EDGE, 512, 384, 256];
        const qualityLevels = hasAlpha ? [82, 68, 52, 36] : [82, 66, 50, 34];

        let encoded: Buffer | undefined;
        for (const edge of outputEdges) {
          for (const quality of qualityLevels) {
            const pipeline = sharp(sourceBuffer, {
              failOn: 'error',
              sequentialRead: true,
              limitInputPixels: false,
            })
              .rotate()
              .toColourspace('srgb')
              .resize({
                width: edge,
                height: edge,
                fit: 'inside',
                withoutEnlargement: true,
              });
            const encoder = hasAlpha ? pipeline.webp({ quality }) : pipeline.jpeg({ quality });
            if (!encoder.toBuffer) {
              throw new Error('Sharp cannot encode a custom cover buffer.');
            }
            encoded = await encoder.toBuffer().finally(() => encoder.destroy?.());
            if (encoded.byteLength > 0 && encoded.byteLength <= CUSTOM_COVER_MAX_BYTES) break;
          }
          if (encoded && encoded.byteLength > 0 && encoded.byteLength <= CUSTOM_COVER_MAX_BYTES) break;
        }
        if (!encoded || encoded.byteLength === 0 || encoded.byteLength > CUSTOM_COVER_MAX_BYTES) {
          throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { reason: 'UNSUPPORTED_FILE_ENTRY' });
        }
        const outputProbe = sharp(encoded);
        const outputMeta = await outputProbe.metadata().finally(() => outputProbe.destroy?.());
        const outWidth = typeof outputMeta.width === 'number' && outputMeta.width > 0
          ? Math.trunc(outputMeta.width)
          : Math.min(Math.trunc(metadata.width), CUSTOM_COVER_MAX_EDGE);
        const outHeight = typeof outputMeta.height === 'number' && outputMeta.height > 0
          ? Math.trunc(outputMeta.height)
          : Math.min(Math.trunc(metadata.height), CUSTOM_COVER_MAX_EDGE);
        return {
          buffer: encoded,
          extension,
          mimeType,
          width: outWidth,
          height: outHeight,
        };
      },
    ).catch((error) => {
      if (error instanceof LibraryServiceError) throw error;
      throw new LibraryServiceError('INVALID_IMPORT_SOURCE', { reason: 'UNSUPPORTED_FILE_ENTRY', cause: error });
    });

    const artifactId = randomUUID();
    const artifactsDir = this.artifactsDir(openLibrary);
    mkdirSync(artifactsDir, { recursive: true });
    const artifactRelPath = `${artifactId}.${compressed.extension}`;
    const finalPath = path.join(artifactsDir, artifactRelPath);
    const tempPath = path.join(artifactsDir, `${artifactId}.tmp`);
    try {
      writeFileSync(tempPath, compressed.buffer);
      renameSync(tempPath, finalPath);
    } catch (error) {
      try {
        if (existsSync(tempPath)) unlinkSync(tempPath);
      } catch {
        // Best-effort temp cleanup.
      }
      throw error;
    }

    const now = new Date().toISOString();
    let supersededCustomCoverPaths: string[] = [];
    try {
      openLibrary.connection.transaction(() => {
        const supersededRows = openLibrary.connection
          .prepare(
            `SELECT file_path
               FROM revision_artifacts
              WHERE revision_id = ?
                AND kind = ?
                AND generator_version = ?
                AND invalidated_at IS NULL`,
          )
          .all(targetRow.current_revision_id, artifactKind, CUSTOM_ASSET_COVER_GENERATOR_VERSION) as Array<{
            file_path: string | null;
          }>;
        supersededCustomCoverPaths = supersededRows
          .map((row) => row.file_path)
          .filter((filePath): filePath is string => typeof filePath === 'string' && filePath.length > 0);

        openLibrary.connection
          .prepare(
            `UPDATE revision_artifacts
                SET invalidated_at = ?
              WHERE revision_id = ?
                AND kind = ?
                AND invalidated_at IS NULL`,
          )
          .run(now, targetRow.current_revision_id, artifactKind);
        openLibrary.connection
          .prepare(
            `INSERT INTO revision_artifacts
               (artifact_id, revision_id, kind, mime_type, byte_size, file_path,
                width, height, generator_version, status, generated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ready', ?)`,
          )
          .run(
            artifactId,
            targetRow.current_revision_id,
            artifactKind,
            compressed.mimeType,
            compressed.buffer.byteLength,
            artifactRelPath,
            compressed.width,
            compressed.height,
            CUSTOM_ASSET_COVER_GENERATOR_VERSION,
            now,
          );
        openLibrary.connection
          .prepare(
            `UPDATE jobs
                SET status = 'cancelled', updated_at = ?
              WHERE revision_id = ?
                AND kind IN ('generate_thumbnail', 'generate_video_poster', ?)
                AND status IN ('queued', 'running', 'paused')`,
          )
          .run(now, targetRow.current_revision_id, IMPORTED_THUMBNAIL_NORMALIZATION_JOB);
      })();
    } catch (error) {
      try {
        if (existsSync(finalPath)) unlinkSync(finalPath);
      } catch {
        // Best-effort cleanup of uncommitted artifact file.
      }
      throw error;
    }

    for (const relPath of supersededCustomCoverPaths) {
      const candidate = path.resolve(artifactsDir, relPath);
      if (!pathIsWithin(artifactsDir, candidate)) continue;
      try {
        if (existsSync(candidate)) unlinkSync(candidate);
      } catch {
        // Best-effort stale custom-cover removal.
      }
    }

    this.options.onAssetsChanged?.({
      type: 'asset.changed',
      libraryId: openLibrary.summary.libraryId,
      changedCount: 1,
      missingCount: 0,
      source: 'client',
    });
    const asset = this.customCoverAssetSummary(openLibrary, input.assetId);
    return {
      asset,
      artifactId,
      width: compressed.width,
      height: compressed.height,
      byteSize: compressed.buffer.byteLength,
      mimeType: compressed.mimeType,
    };
  },

  clearAssetCustomCover(
    this: LibraryServiceHost,
    input: { libraryId: string; assetId: string },
  ): { asset: AssetSummary; cleared: boolean } {
    const openLibrary = this.requireOpenLibrary(input.libraryId);
    this.assertLibraryWritable(openLibrary);
    this.assertAssetsNotExplicitlyIgnored(openLibrary, [input.assetId]);

    const targetRow = openLibrary.connection
      .prepare(
        `SELECT asset_id, relative_file_path, current_revision_id, deleted_at
           FROM assets
          WHERE asset_id = ?`,
      )
      .get(input.assetId) as {
        asset_id: string;
        relative_file_path: string;
        current_revision_id: string;
        deleted_at: string | null;
      } | undefined;
    if (!targetRow || targetRow.deleted_at !== null) {
      throw new LibraryServiceError('ASSET_NOT_FOUND');
    }

    const mediaType = LibraryServiceState.detectMediaType(targetRow.relative_file_path);
    if (mediaType === 'image') {
      throw new LibraryServiceError('UNSUPPORTED_MEDIA_TYPE');
    }
    const isVideo = mediaType === 'video' || isSupportedOnlineVideoExtension(targetRow.relative_file_path);
    const artifactKind: 'video_poster' | 'thumbnail' = isVideo ? 'video_poster' : 'thumbnail';

    const activeCustomRows = openLibrary.connection
      .prepare(
        `SELECT artifact_id, file_path
           FROM revision_artifacts
          WHERE revision_id = ?
            AND kind = ?
            AND generator_version = ?
            AND invalidated_at IS NULL`,
      )
      .all(targetRow.current_revision_id, artifactKind, CUSTOM_ASSET_COVER_GENERATOR_VERSION) as Array<{
        artifact_id: string;
        file_path: string | null;
      }>;

    if (activeCustomRows.length === 0) {
      return {
        asset: this.customCoverAssetSummary(openLibrary, input.assetId),
        cleared: false,
      };
    }

    const now = new Date().toISOString();
    openLibrary.connection.transaction(() => {
      openLibrary.connection
        .prepare(
          `UPDATE revision_artifacts
              SET invalidated_at = ?
            WHERE revision_id = ?
              AND kind = ?
              AND generator_version = ?
              AND invalidated_at IS NULL`,
        )
        .run(now, targetRow.current_revision_id, artifactKind, CUSTOM_ASSET_COVER_GENERATOR_VERSION);
    })();

    const artifactsDir = this.artifactsDir(openLibrary);
    for (const row of activeCustomRows) {
      if (!row.file_path) continue;
      const candidate = path.resolve(artifactsDir, row.file_path);
      if (!pathIsWithin(artifactsDir, candidate)) continue;
      try {
        if (existsSync(candidate)) unlinkSync(candidate);
      } catch {
        // Best-effort invalidated custom-cover removal.
      }
    }

    this.enqueueThumbnailJobs(openLibrary.summary.libraryId, {
      assetIds: [input.assetId],
      origin: 'explicit',
      priority: 100,
    });
    this.options.onAssetsChanged?.({
      type: 'asset.changed',
      libraryId: openLibrary.summary.libraryId,
      changedCount: 1,
      missingCount: 0,
      source: 'client',
    });

    return {
      asset: this.customCoverAssetSummary(openLibrary, input.assetId),
      cleared: true,
    };
  },
};
