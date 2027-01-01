import { createNetworkReadThroughConnection, type NetworkMetadataCacheDatabase, type NetworkMetadataCacheEvent, networkMetadataCacheKey, type NetworkMetadataCacheManifest, NetworkMetadataSnapshotRejectedError, networkMetadataSourceFingerprint, networkMetadataSourceFingerprintEqual, type NetworkReadThroughConnection } from '../../network-metadata-cache';
import { closeIgnoringFailure, openConfiguredDatabase, readLibraryIdentity, schemaVersion, SUPPORTED_SCHEMA_VERSION, verifyMigrationHistory } from '../infra/database-migrations';
import { type DatabaseConnection, DEFAULT_DEBOUNCE_SCHEDULER, LibraryServiceError, type MediaAutoRepairComponent, NETWORK_METADATA_SNAPSHOT_TABLES, type NetworkMetadataSourceState, type OpenLibrary, type OpenReconciliationTask } from '../infra/domain-models-and-errors';
import { databasePath, MEDIA_COMPONENT_PROBE_RETRY_MS } from '../infra/process-and-fs-runtime';
import { normalizeAbsolutePath } from '../../library-rules';
import { parseGitignore } from '../../gitignore';
import { columnsFor, hasTable } from '../../lenient-columns';
import { randomUUID } from 'node:crypto';
import {
  CUSTOM_ASSET_COVER_GENERATOR_VERSION,
  IMPORTED_THUMBNAIL_GENERATOR_PREFIX,
  IMPORTED_THUMBNAIL_NORMALIZATION_JOB,
  isImportedThumbnailGenerator,
} from '../../imported-thumbnail-policy';
import { LibraryServiceState } from '../service-core';
import { DOCUMENT_EXTENSIONS, FONT_EXTENSIONS, IMAGE_EXTENSIONS, imageViewerDecoderForExtension, isRawImageExtension, isSupportedOnlineVideoExtension, MODEL_EXTENSIONS, ONLINE_VIDEO_EXTENSIONS, ONLINE_WEBPAGE_EXTENSIONS, VIDEO_EXTENSIONS } from '../../../shared/media-formats';
import { AUDIO_EXTENSION_NAMES, AUDIO_WAVEFORM_COVER_GENERATOR_TAG } from '../../../shared/audio-media';
import { FFMPEG_VERSION, OIIO_VERSION, RAW_EMBEDDED_THUMBNAIL_GENERATOR, SHARP_VERSION } from '../infra/media-and-url-utils';
import { VIDEO_POSTER_GENERATOR_TAG } from '../../video-poster-seek';
import path from 'node:path';
import { MODEL_THUMBNAIL_GENERATOR_VERSION } from '../../../shared/model-thumbnail-protocol';
import { DOCUMENT_THUMBNAIL_GENERATOR_VERSION, FONT_THUMBNAIL_GENERATOR_VERSION } from '../../../shared/document-thumbnail-protocol';
import { withSqliteInPredicate } from '../../sqlite-in';
import { requeueRetryableFailedArtifacts } from '../../derived-artifact-repair';
import { OIIO_LITERAL_PATHS_MARK, requeueLegacyOiioPathFailures } from '../../oiio-invocation';
import { isSourceDirectPreview, SOURCE_DIRECT_IMAGE_EXTENSIONS, SOURCE_DIRECT_MAX_BYTES, SOURCE_DIRECT_MAX_LONG_EDGE_PX, SOURCE_DIRECT_MAX_PIXELS } from '../../../shared/preview-policy';
import { admitArtifactJob } from '../../artifact-policy';
import { rawImageExtensionMatchSql } from '../infra/sql-schemas';
import type { InternalLibrarySummary } from '../../../shared/protocol/responses';
import type { LibraryServiceHost } from '../service-host';

export interface NetworkCacheReconciliationPublic {
  runOpenBackgroundReconciliation(libraryId: string, options?: {
      admissionYield?: () => Promise<void>;
      /** Queue only primary previews invalidated by the bounded artifact scan. */
      onMissingPrimaryArtifacts?: (assetIds: string[]) => void;
    }): Promise<void>;
  cancelOpenBackgroundReconciliation(libraryId: string): void;
  enqueueThumbnailJobs(libraryId: string, options?: {
      assetIds?: string[];
      limit?: number;
      priority?: number;
      origin?: 'automatic' | 'explicit';
      repairFailed?: boolean;
      /** Serpent-5xbg: also re-open retryable failed artifacts (throttled). */
      retryFailed?: boolean;
      /** Background fill waves skip GIF/audio stale-artifact scans. */
      skipStaleRepair?: boolean;
    }): number;
}

export interface NetworkCacheReconciliationInternal {
  emitNetworkMetadataCacheEvent(event: NetworkMetadataCacheEvent): void;
  networkMetadataBrowseChangeSequence(connection: DatabaseConnection, libraryId: string): number;
  networkMetadataSourceState(connection: DatabaseConnection, libraryId: string, sourceDatabasePath: string): NetworkMetadataSourceState | undefined;
  validateNetworkMetadataSnapshot(connection: DatabaseConnection, libraryId: string, expectedSchemaVersion: number): void;
  createNetworkMetadataReadThrough(input: {
    connection: DatabaseConnection;
    canonicalPath: string;
    libraryId: string;
    startServices: boolean;
    primarySchemaVersion: number;
    expectedSourceChangeSequence?: number;
  }): {
    connection: DatabaseConnection;
    writeConnection: DatabaseConnection;
    state?: OpenLibrary['networkMetadataCache'];
  };
  refreshNetworkMetadataCache(openLibrary: OpenLibrary, task: OpenReconciliationTask, reason: 'open' | 'network'): Promise<void>;
  rebindCurrentNetworkMetadataCache(openLibrary: OpenLibrary): void;
  openCachedNetworkMetadataSnapshot(selectedLibraryPath: string): InternalLibrarySummary | undefined;
  cancelReconciliationForClientMutation(libraryId: string): void;
  warmBrowseIndexCache(openLibrary: OpenLibrary, task: OpenReconciliationTask): Promise<void>;
  availableAutoRepairComponents(openLibrary: OpenLibrary): Set<MediaAutoRepairComponent>;
  enqueueFailedMediaRepairs(openLibrary: OpenLibrary, components: Set<MediaAutoRepairComponent>, priority: number): number;
  primaryArtifactGeneratorIsCurrent(relativeFilePath: string, kind: 'thumbnail' | 'video_poster', generatorVersion: string): boolean;
  invalidateStalePrimaryArtifacts(openLibrary: OpenLibrary, assetIds: readonly string[]): number;
  enqueueImportedThumbnailNormalizationJob(openLibrary: OpenLibrary, assetId: string, revisionId: string): number;
  enqueueImportedThumbnailNormalizationJobs(openLibrary: OpenLibrary, options?: { assetIds?: readonly string[]; limit?: number }): number;
  requeueLegacyRawColorTransformFailures(openLibrary: OpenLibrary, options: { assetIds: string[]; limit?: number }): number;
}

export const networkCacheReconciliationDomain: NetworkCacheReconciliationPublic & NetworkCacheReconciliationInternal & ThisType<LibraryServiceHost> = {
  emitNetworkMetadataCacheEvent(this: LibraryServiceHost, event: NetworkMetadataCacheEvent): void {
    try {
      this.options.onNetworkMetadataCacheEvent?.(event);
    } catch (error) {
      // Diagnostics must never make an otherwise usable network library fail
      // to open or close.
      this.diagnose('network-metadata-cache.event', error, {
        libraryId: event.libraryId,
        eventType: event.type,
      });
    }
  },

  networkMetadataBrowseChangeSequence(this: LibraryServiceHost, 
    connection: DatabaseConnection,
    libraryId: string,
  ): number {
    const row = connection
      .prepare(
        'SELECT sequence FROM browse_change_sequence WHERE library_id = ?',
      )
      .get(libraryId) as { sequence: number } | undefined;
    if (!row || !Number.isSafeInteger(row.sequence) || row.sequence < 0) {
      throw new Error('The browse change sequence is missing or invalid.');
    }
    return row.sequence;
  },

  networkMetadataSourceState(this: LibraryServiceHost, 
    connection: DatabaseConnection,
    libraryId: string,
    sourceDatabasePath: string,
  ): NetworkMetadataSourceState | undefined {
    try {
      const testOverride = this.options.networkMetadataSourceStateForTests;
      if (testOverride) return testOverride({ libraryId, sourceDatabasePath });
      const sourceFingerprint = networkMetadataSourceFingerprint(sourceDatabasePath);
      if (!sourceFingerprint) return undefined;
      // The broad library sequence also advances for jobs and artifact status.
      // Those volatile rows are deliberately routed to the remote primary and
      // must not invalidate a catalog snapshot while media work is running.
      return {
        schemaVersion: schemaVersion(connection),
        sourceChangeSequence: this.networkMetadataBrowseChangeSequence(connection, libraryId),
        sourceFingerprint,
      };
    } catch (error) {
      this.diagnose('network-metadata-cache.source-state', error, { libraryId });
      return undefined;
    }
  },

  validateNetworkMetadataSnapshot(this: LibraryServiceHost, 
    connection: DatabaseConnection,
    libraryId: string,
    expectedSchemaVersion: number,
  ): void {
    if (schemaVersion(connection) !== expectedSchemaVersion) {
      throw new LibraryServiceError('LIBRARY_CORRUPT');
    }
    const library = readLibraryIdentity(connection, { skipQuickCheck: true });
    if (library.library_id !== libraryId) throw new LibraryServiceError('LIBRARY_CORRUPT');
    verifyMigrationHistory(connection, expectedSchemaVersion);
  },

  createNetworkMetadataReadThrough(this: LibraryServiceHost, input: {
    connection: DatabaseConnection;
    canonicalPath: string;
    libraryId: string;
    startServices: boolean;
    primarySchemaVersion: number;
    expectedSourceChangeSequence?: number;
  }): {
    connection: DatabaseConnection;
    writeConnection: DatabaseConnection;
    state?: OpenLibrary['networkMetadataCache'];
  } {
    if (!input.startServices) {
      return { connection: input.connection, writeConnection: input.connection };
    }
    const sourceDatabasePath = databasePath(input.canonicalPath);
    const cacheKey = networkMetadataCacheKey(input.canonicalPath);
    if (input.primarySchemaVersion !== SUPPORTED_SCHEMA_VERSION) {
      return { connection: input.connection, writeConnection: input.connection };
    }

    let loaded;
    try {
      // Cache-first: opening and validating the local snapshot must not wait
      // for a remote stat or cursor round trip. The background reconciliation
      // validates the manifest cursor/fingerprint and replaces it if stale.
      const openReadonly = (snapshotPath: string): DatabaseConnection => openConfiguredDatabase(
        snapshotPath,
        this.options.sqliteBusyTimeoutMsForTests,
        { readonly: true },
      );
      const validateConnection = (connection: NetworkMetadataCacheDatabase): void => {
        this.validateNetworkMetadataSnapshot(
          connection as DatabaseConnection,
          input.libraryId,
          input.primarySchemaVersion,
        );
      };
      const validate = (
        connection: NetworkMetadataCacheDatabase,
        manifest: NetworkMetadataCacheManifest,
      ): void => {
        if (
          manifest.libraryId !== input.libraryId
          || manifest.schemaVersion !== input.primarySchemaVersion
        ) {
          throw new LibraryServiceError('LIBRARY_CORRUPT');
        }
        validateConnection(connection);
      };
      loaded = input.expectedSourceChangeSequence === undefined
        ? this.networkMetadataCache.loadLatest({
            cacheKey,
            openReadonly,
            validate,
          })
        : this.networkMetadataCache.load({
            cacheKey,
            libraryId: input.libraryId,
            schemaVersion: input.primarySchemaVersion,
            sourceChangeSequence: input.expectedSourceChangeSequence,
            openReadonly,
            validate: validateConnection,
          });
    } catch (error) {
      this.diagnose('network-metadata-cache.load', error, { libraryId: input.libraryId });
    }

    const readThrough = createNetworkReadThroughConnection(
      input.connection,
      loaded?.connection,
      { allowedSnapshotTables: NETWORK_METADATA_SNAPSHOT_TABLES },
    ) as NetworkReadThroughConnection;
    const writeThrough = createNetworkReadThroughConnection(
      input.connection,
      undefined,
      {
        allowSnapshotReads: false,
        ownsPrimary: false,
        onPrimaryMutation: () => readThrough.invalidateReadConnection(),
      },
    );
    this.emitNetworkMetadataCacheEvent({
      type: loaded ? 'hit' : 'miss',
      libraryId: input.libraryId,
      sourceChangeSequence: loaded?.manifest.sourceChangeSequence,
      ...(loaded
        ? { reason: 'awaiting-remote-validation' }
        : { reason: 'no-verified-snapshot' }),
    });
    return {
      connection: readThrough as unknown as DatabaseConnection,
      writeConnection: writeThrough as unknown as DatabaseConnection,
      state: {
        cacheKey,
        databasePath: sourceDatabasePath,
        schemaVersion: input.primarySchemaVersion,
        readThrough,
        writeThrough,
        ...(loaded ? { observedSourceFingerprint: loaded.manifest.sourceFingerprint } : {}),
        observedSourceChangeSequence: loaded?.manifest.sourceChangeSequence,
        ...(loaded ? { manifest: loaded.manifest } : {}),
      },
    };
  },

  async refreshNetworkMetadataCache(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    task: OpenReconciliationTask,
    reason: 'open' | 'network',
  ): Promise<void> {
    const state = openLibrary.networkMetadataCache;
    if (!state) return;
    const libraryId = openLibrary.summary.libraryId;
    const sourceState = this.networkMetadataSourceState(
      openLibrary.writeConnection,
      libraryId,
      state.databasePath,
    );
    if (!sourceState) {
      // A transient network failure must not blank the last verified local
      // view. Keep it read-only/stale and let the next low-frequency scan
      // validate the remote truth before replacing it.
      this.emitNetworkMetadataCacheEvent({
        type: 'offline',
        libraryId,
        sourceChangeSequence: state.manifest?.sourceChangeSequence,
        reason: 'remote-source-state-unavailable',
      });
      return;
    }
    if (sourceState.schemaVersion !== state.schemaVersion) {
      state.readThrough.invalidateReadConnection();
      this.invalidateInMemoryCatalogCaches(openLibrary);
      this.emitNetworkMetadataCacheEvent({
        type: 'error',
        libraryId,
        reason: 'remote-source-state-unavailable',
      });
      return;
    }

    const currentManifest = state.manifest;
    const sourceFingerprintChanged = state.observedSourceFingerprint !== undefined
      && !networkMetadataSourceFingerprintEqual(
        state.observedSourceFingerprint,
        sourceState.sourceFingerprint,
      );
    const currentSnapshotIsCurrent = currentManifest !== undefined
      && currentManifest.sourceChangeSequence === sourceState.sourceChangeSequence
      && currentManifest.schemaVersion === sourceState.schemaVersion;
    if (currentSnapshotIsCurrent && !sourceFingerprintChanged && state.readThrough.readCacheActive) return;

    if (state.refreshInFlight) {
      await state.refreshInFlight;
      return;
    }

    const sourceCursorChanged = currentManifest !== undefined
      && currentManifest.sourceChangeSequence !== sourceState.sourceChangeSequence;
    if (sourceCursorChanged || sourceFingerprintChanged) {
      // The source state is now known to be newer/different. Stop serving the
      // old snapshot immediately; a failed/oversized refresh must fall back to
      // the remote primary rather than keep showing known-stale catalog rows.
      state.readThrough.invalidateReadConnection();
      this.emitNetworkMetadataCacheEvent({
        type: 'stale',
        libraryId,
        sourceChangeSequence: sourceState.sourceChangeSequence,
        reason: sourceFingerprintChanged ? 'remote-source-fingerprint' : reason,
      });
    }
    const startedAt = performance.now();
    this.emitNetworkMetadataCacheEvent({
      type: 'refresh-started',
      libraryId,
      sourceChangeSequence: sourceState.sourceChangeSequence,
      reason,
    });
    const refresh = (async (): Promise<void> => {
      let attemptSourceState = sourceState;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        let verifiedSourceState: NetworkMetadataSourceState | undefined;
        try {
          this.assertReconciliationActive(task);
          const loaded = await this.networkMetadataCache.createSnapshot({
            onProgress: this.options.onNetworkMetadataSnapshotProgress,
            cacheKey: state.cacheKey,
            libraryId,
            schemaVersion: attemptSourceState.schemaVersion,
            sourceChangeSequence: attemptSourceState.sourceChangeSequence,
            sourceFingerprint: attemptSourceState.sourceFingerprint,
            sourceConnection: openLibrary.writeConnection,
            signal: task.controller.signal,
            openReadonly: (snapshotPath) => openConfiguredDatabase(
              snapshotPath,
              this.options.sqliteBusyTimeoutMsForTests,
              { readonly: true },
            ),
            validate: (connection) => this.validateNetworkMetadataSnapshot(
              connection as DatabaseConnection,
              libraryId,
              attemptSourceState.schemaVersion,
            ),
            beforePublish: () => {
              const currentSourceState = this.networkMetadataSourceState(
                openLibrary.writeConnection,
                libraryId,
                state.databasePath,
              );
              return currentSourceState !== undefined
                && currentSourceState.sourceChangeSequence === attemptSourceState.sourceChangeSequence
                && networkMetadataSourceFingerprintEqual(
                  currentSourceState.sourceFingerprint,
                  attemptSourceState.sourceFingerprint,
                );
            },
            afterPublish: () => {
              const currentSourceState = this.networkMetadataSourceState(
                openLibrary.writeConnection,
                libraryId,
                state.databasePath,
              );
              if (
                currentSourceState === undefined
                || currentSourceState.sourceChangeSequence !== attemptSourceState.sourceChangeSequence
                || !networkMetadataSourceFingerprintEqual(
                  currentSourceState.sourceFingerprint,
                  attemptSourceState.sourceFingerprint,
                )
              ) return false;
              verifiedSourceState = currentSourceState;
              return true;
            },
          });
          const accepted = await this.networkMetadataCache.acceptSnapshot({
            snapshot: loaded,
            accept: (acceptedSnapshot) => {
              this.assertReconciliationActive(task);
              if (openLibrary.networkMetadataCache !== state) {
                // syncGitignore or another lifecycle boundary replaced this
                // state while the backup was in flight; acceptSnapshot closes
                // the unclaimed connection before the next attempt exits.
                return false;
              }
              state.readThrough.replaceReadConnection(acceptedSnapshot.connection);
              this.invalidateInMemoryCatalogCaches(openLibrary);
              state.manifest = acceptedSnapshot.manifest;
              state.observedSourceFingerprint = verifiedSourceState?.sourceFingerprint
                ?? attemptSourceState.sourceFingerprint;
              state.observedSourceChangeSequence = verifiedSourceState?.sourceChangeSequence
                ?? attemptSourceState.sourceChangeSequence;
              return true;
            },
          });
          if (accepted) {
            this.emitNetworkMetadataCacheEvent({
              type: 'refreshed',
              libraryId,
              sourceChangeSequence: loaded.manifest.sourceChangeSequence,
              durationMs: Math.round(performance.now() - startedAt),
              reason,
            });
            return;
          }

          if (openLibrary.networkMetadataCache !== state) return;
          if (attempt === 0) {
            const retrySourceState = this.networkMetadataSourceState(
              openLibrary.writeConnection,
              libraryId,
              state.databasePath,
            );
            if (retrySourceState && retrySourceState.schemaVersion === state.schemaVersion) {
              attemptSourceState = retrySourceState;
              continue;
            }
          }
          this.emitNetworkMetadataCacheEvent({
            type: 'refresh-skipped',
            libraryId,
            sourceChangeSequence: attemptSourceState.sourceChangeSequence,
            durationMs: Math.round(performance.now() - startedAt),
            reason: 'publication-raced',
          });
          return;
        } catch (error) {
          if (task.controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) return;
          if (error instanceof NetworkMetadataSnapshotRejectedError) {
            this.emitNetworkMetadataCacheEvent({
              type: 'refresh-skipped',
              libraryId,
              sourceChangeSequence: verifiedSourceState?.sourceChangeSequence ?? attemptSourceState.sourceChangeSequence,
              durationMs: Math.round(performance.now() - startedAt),
              reason: error.reason,
            });
            return;
          }
          this.emitNetworkMetadataCacheEvent({
            type: 'error',
            libraryId,
            durationMs: Math.round(performance.now() - startedAt),
            reason: 'snapshot-failed',
          });
          this.diagnose('network-metadata-cache.refresh', error, { libraryId, reason });
          return;
        }
      }
    })();
    state.refreshInFlight = refresh;
    try {
      await refresh;
    } finally {
      if (state.refreshInFlight === refresh) state.refreshInFlight = undefined;
    }
  },

  rebindCurrentNetworkMetadataCache(this: LibraryServiceHost, openLibrary: OpenLibrary): void {
    const state = openLibrary.networkMetadataCache;
    // A cache that has never been created is intentionally built by the
    // cancellable background owner, not synchronously from every first read.
    if (!state || state.manifest === undefined || state.readThrough.readCacheActive) return;
    let primarySchemaVersion: number;
    let expectedSourceChangeSequence: number;
    try {
      primarySchemaVersion = schemaVersion(state.readThrough.primaryConnection as DatabaseConnection);
      expectedSourceChangeSequence = this.networkMetadataBrowseChangeSequence(
        state.readThrough.primaryConnection as DatabaseConnection,
        openLibrary.summary.libraryId,
      );
    } catch {
      return;
    }
    const rebound = this.createNetworkMetadataReadThrough({
      connection: state.readThrough.primaryConnection as DatabaseConnection,
      canonicalPath: openLibrary.summary.libraryPath,
      libraryId: openLibrary.summary.libraryId,
      startServices: true,
      primarySchemaVersion,
      expectedSourceChangeSequence,
    });
    if (rebound.state?.readThrough.readCacheActive) {
      state.readThrough.release();
      state.writeThrough.release();
      openLibrary.connection = rebound.connection;
      openLibrary.writeConnection = rebound.writeConnection;
      openLibrary.networkMetadataCache = rebound.state;
      this.invalidateInMemoryCatalogCaches(openLibrary);
      return;
    }
    // Do not retry the same stale manifest on every metadata read. The next
    // open/network reconciliation will create a fresh snapshot from the
    // current remote source state.
    state.manifest = undefined;
  },

  /**
   * Degraded open for a network library whose mount is currently unavailable.
   * The cache is deliberately exposed as read-only: it can serve catalog
   * metadata, but it must never manufacture a writable remote source or imply
   * that file previews/imports can succeed while the mount is gone.
   */
    openCachedNetworkMetadataSnapshot(this: LibraryServiceHost, 
    selectedLibraryPath: string,
  ): InternalLibrarySummary | undefined {
    let normalizedPath: string;
    try {
      normalizedPath = normalizeAbsolutePath(selectedLibraryPath);
    } catch {
      return undefined;
    }
    const cacheKey = networkMetadataCacheKey(normalizedPath);
    let loaded;
    try {
      loaded = this.networkMetadataCache.loadLatest({
        cacheKey,
        openReadonly: (snapshotPath) => openConfiguredDatabase(
          snapshotPath,
          this.options.sqliteBusyTimeoutMsForTests,
          { readonly: true },
        ),
        validate: (connection, manifest) => {
          if (manifest.schemaVersion !== SUPPORTED_SCHEMA_VERSION) {
            throw new LibraryServiceError('LIBRARY_CORRUPT');
          }
          this.validateNetworkMetadataSnapshot(
            connection as DatabaseConnection,
            manifest.libraryId,
            manifest.schemaVersion,
          );
        },
      });
    } catch (error) {
      this.diagnose('network-metadata-cache.offline-load', error, { cacheKey });
      return undefined;
    }
    if (!loaded) return undefined;

    try {
      const library = readLibraryIdentity(loaded.connection, { skipQuickCheck: true });
      if (this.openById.has(library.library_id)) {
        loaded.connection.close();
        return this.openById.get(library.library_id)!.summary;
      }
      const summary: InternalLibrarySummary = {
        libraryId: library.library_id,
        displayName: library.display_name,
        libraryPath: normalizedPath,
        readOnly: true,
        networkStorage: true,
        libraryVersion: loaded.manifest.schemaVersion,
        supportedSchemaVersion: SUPPORTED_SCHEMA_VERSION,
      };
      this.openById.set(library.library_id, {
        connection: loaded.connection as DatabaseConnection,
        writeConnection: loaded.connection as DatabaseConnection,
        summary,
        readOnly: true,
        changeSubscription: { lastSequence: 0, stop() {} },
        preservedRelinkPathIdentities: new Set(),
        gitignoreText: '',
        gitignoreMatcher: parseGitignore(''),
        gitignoreMaterialized: false,
      });
      this.openIdByPath.set(normalizedPath, library.library_id);
      this.emitNetworkMetadataCacheEvent({
        type: 'offline',
        libraryId: library.library_id,
        sourceChangeSequence: loaded.manifest.sourceChangeSequence,
        reason: 'cached-snapshot-opened',
      });
      return summary;
    } catch (error) {
      closeIgnoringFailure(loaded.connection as DatabaseConnection);
      this.diagnose('network-metadata-cache.offline-open', error, { cacheKey });
      return undefined;
    }
  },

  /**
   * Serpent-tumv (LIB-018, deferred open maintenance): the disk-heavy post-open
   * reconciliation that used to run inside the synchronous library.open —
   * artifact-file sweep, expired-trash purge, and the whole Assets-directory
   * rescan. The Worker runtime starts this after the library.opened response
   * has been delivered; each step yields the event loop so the user's first
   * browse requests are not starved behind a large-library rescan.
   */
    async runOpenBackgroundReconciliation(this: LibraryServiceHost, 
    libraryId: string,
    options?: {
      admissionYield?: () => Promise<void>;
      /** Queue only primary previews invalidated by the bounded artifact scan. */
      onMissingPrimaryArtifacts?: (assetIds: string[]) => void;
    },
  ): Promise<void> {
    const openLibrary = this.openById.get(libraryId);
    if (!openLibrary || openLibrary.readOnly) return;
    this.cancelDeferredOpenMaintenance(libraryId);
    this.reconciliationOwner.abort(libraryId);
    const task = this.reconciliationOwner.register({
      libraryId,
      openLibrary,
      reason: 'open',
      ...(options?.admissionYield === undefined ? {} : { admissionYield: options.admissionYield }),
    });
    const generation = task.generation;
    const stageLog = process.env.SERPENT_REFRESH_STAGE_LOG === '1';
    const startedAt = performance.now();
    let stageMark = startedAt;
    const markStage = (stage: string): void => {
      if (!stageLog) return;
      const now = performance.now();
      console.error(JSON.stringify({
        scope: 'open.reconciliation.stage',
        libraryId,
        generation,
        stage,
        durationMs: Math.round((now - stageMark) * 100) / 100,
        totalMs: Math.round((now - startedAt) * 100) / 100,
      }));
      stageMark = now;
    };

    task.promise = (async () => {
      try {
        // Establish the pre-reconciliation safety point before any background
        // write. Every subsequent stage is owned by this open generation.
        await this.yieldReconciliation(task);
        this.assertReconciliationActive(task);
        // Schema/identity validation already ran in the synchronous open.
        // Keep this cheap guard here; the full quick_check is deliberately
        // deferred until the end so a 20k-library integrity scan cannot sit in
        // front of the first viewer request.
        await this.refreshNetworkMetadataCache(openLibrary, task, 'open');
        markStage('network-metadata-cache');
        readLibraryIdentity(openLibrary.connection, { skipQuickCheck: true });
        markStage('identity');
        await this.yieldReconciliation(task);
        await this.linkedDirectoryIndex(openLibrary).recover(() => this.yieldReconciliation(task));
        markStage('directory-index-recovery');

        // The first pass is source reconciliation: it repairs the browse
        // surface before optional maintenance touches old rows. This keeps a
        // large ignored subtree or a stale trash sweep from delaying the first
        // usable browse/viewer response.
        await this.refreshManagedAssetsOnOpen(libraryId, task);
        markStage('asset-reconciliation');
        await this.yieldReconciliation(task);

        this.assertReconciliationActive(task);
        await this.reconcileDefaultIgnoredAssets(openLibrary, task);
        markStage('default-ignore-cleanup');
        await this.yieldReconciliation(task);
        this.assertReconciliationActive(task);
        this.retireLegacyGifProxyJobs(openLibrary);
        markStage('legacy-proxy-cleanup');
        await this.yieldReconciliation(task);
        // The verified backup is important, but its native copy plus the
        // destination quick_check are synchronous enough to produce a visible
        // event-loop spike on a large library. Keep it in the same generation
        // owner, but schedule it after reconciliation returns and the user is
        // idle rather than making it part of the first browse critical path.
        markStage('backup-deferred');
        await this.yieldReconciliation(task);

        try {
          this.assertReconciliationActive(task);
          this.purgeExpiredTrash(libraryId);
          markStage('trash-purge');
        } catch (error) {
          if (task.controller.signal.aborted) throw error;
          this.diagnose('trash.purge-on-open', error, { libraryId });
        }
        await this.yieldReconciliation(task);
        this.assertReconciliationActive(task);
        const current = this.openById.get(libraryId);
        if (current) markStage('post-reconciliation-backup-deferred');
        await this.yieldReconciliation(task);
        this.assertReconciliationActive(task);
        await this.warmBrowseIndexCache(openLibrary, task);
        markStage('index-warm');
        // Artifact-file reconciliation remains last and yields between every
        // directory batch. It repairs derived-file drift without competing
        // with the first browse/viewer requests.
        await this.yieldReconciliation(task);
        this.assertReconciliationActive(task);
        await this.reconcileMissingArtifactFiles(
          openLibrary,
          () => this.yieldReconciliation(task),
          options?.onMissingPrimaryArtifacts,
        );
        markStage('artifact-reconciliation');
        this.assertReconciliationActive(task);
        await this.reconcileOrphanArtifactFiles(openLibrary, () => this.yieldReconciliation(task));
        markStage('artifact-orphan-cleanup');
        this.assertReconciliationActive(task);
        // quick_check(1) is a single synchronous SQLite operation and cannot
        // be time-sliced. Schedule it after this owner returns so the final
        // maintenance scan cannot become the tail latency of a viewer request.
        // The timer rechecks the interaction idle window and is cancelled when
        // the library generation closes or is replaced.
        this.scheduleDeferredOpenMaintenance(openLibrary, generation);
        markStage('open-maintenance-deferred');
      } catch (error) {
        if (task.controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) return;
        this.diagnose('open.background-reconciliation', error, { libraryId, generation });
      }
    })();

    try {
      await task.promise;
    } finally {
      this.reconciliationOwner.clearIfCurrent(task);
    }
  },

  /** Request the current open-generation owner to stop at its next safe point. */
    cancelOpenBackgroundReconciliation(this: LibraryServiceHost, libraryId: string): void {
    this.reconciliationOwner.abort(libraryId);
  },

  /**
   * Fence a pending filesystem reconciliation before an explicit source-root
   * mutation. A watcher can have already captured the old root while the user
   * is choosing a replacement; allowing that stale snapshot to commit after
   * relink would immediately mark the restored assets missing again.
   */
    cancelReconciliationForClientMutation(this: LibraryServiceHost, libraryId: string): void {
    this.cancelDeferredOpenMaintenance(libraryId);
    this.cancelOpenBackgroundReconciliation(libraryId);
    const state = this.watchRefreshByLibrary.get(libraryId);
    if (!state) return;
    if (state.timer !== undefined) {
      try {
        (this.options.scheduler ?? DEFAULT_DEBOUNCE_SCHEDULER).cancel(state.timer);
      } catch (error) {
        this.diagnose('asset-watcher.cancel-before-mutation', error, { libraryId });
      }
      state.timer = undefined;
    }
    state.dirty = false;
    state.reason = 'watcher';
    state.fullRefreshRequested = false;
    state.linkedFolderIds = undefined;
    state.linkedChanges = undefined;
  },

  /**
   * Serpent-4bdd26: pull the hot browse/sort index pages into the SQLite page
   * cache after open. On SMB/NAS each cold page is a network round trip —
   * without warm-up the user's first sort-by-date or deep pagination pays
   * seconds of latency that a background scan can absorb invisibly.
   * Read-only and yielded between passes; correctness-neutral.
   */
    async warmBrowseIndexCache(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    task: OpenReconciliationTask,
  ): Promise<void> {
    // Ignored linked folders are intentionally outside the browse surface and
    // can contain most of a library. Warming their index pages after open only
    // competes with the first viewer/source requests, especially on SMB.
    const visibleAssetSql = this.explicitIgnoreSql(openLibrary.connection, 'a');
    const queries = [
      `SELECT r.modified_at FROM assets a
         JOIN revisions r ON r.revision_id = a.current_revision_id
        WHERE a.deleted_at IS NULL
          AND ${visibleAssetSql}
        ORDER BY r.modified_at DESC
        LIMIT 512`,
      `SELECT ra.artifact_id FROM assets a
         JOIN revision_artifacts ra ON ra.revision_id = a.current_revision_id
        WHERE a.deleted_at IS NULL
          AND ${visibleAssetSql}
        ORDER BY ra.artifact_id
        LIMIT 512`,
    ];
    for (const sql of queries) {
      try {
        this.assertReconciliationActive(task);
        // Single narrow column: materializing it is cheap, and reading every
        // hot page is enough to make the first sort/view query predictable;
        // scanning every row here was itself a startup regression on NAS.
        openLibrary.connection.prepare(sql).all();
        await this.yieldReconciliation(task);
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') throw error;
        // Warm-up is best-effort; any failure just skips the pass.
      }
    }
  },

  /**
   * Find component-related failures that are eligible for one automatic
   * repair wave. Other failures (corrupt input, unsupported codecs, missing
   * source files, and so on) remain terminal until the user explicitly retries.
   */
    availableAutoRepairComponents(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
  ): Set<MediaAutoRepairComponent> {
    // Serpent-verg.2 — lenient open: libraries predating the artifact status
    // columns have no component failures to repair.
    if (!columnsFor(openLibrary.connection, 'revision_artifacts').has('status')) {
      return new Set();
    }
    const rows = openLibrary.connection
      .prepare(
        `SELECT DISTINCT ra.error_code
           FROM revision_artifacts ra
           JOIN assets a ON a.current_revision_id = ra.revision_id
          WHERE a.deleted_at IS NULL
            AND a.availability = 'available'
            AND ra.kind IN ('thumbnail', 'video_poster', 'audio_proxy')
            AND ra.status = 'failed'
            AND ra.invalidated_at IS NULL
            AND ra.error_code IN ('FFMPEG_REQUIRED', 'OIIO_REQUIRED')`,
      )
      .all() as Array<{ error_code: string }>;
    if (rows.length === 0) return new Set();

    const needed = new Set<MediaAutoRepairComponent>();
    for (const row of rows) {
      if (row.error_code === 'FFMPEG_REQUIRED') needed.add('ffmpeg');
      if (row.error_code === 'OIIO_REQUIRED') needed.add('oiio');
    }
    const attempted = this.autoRepairAttemptedByLibrary.get(
      openLibrary.summary.libraryId,
    ) ?? new Set<MediaAutoRepairComponent>();
    const failedProbes = this.autoRepairProbeFailedAtByLibrary.get(
      openLibrary.summary.libraryId,
    ) ?? new Map<MediaAutoRepairComponent, number>();
    const now = Date.now();
    const available = new Set<MediaAutoRepairComponent>();
    for (const component of needed) {
      if (attempted.has(component)) continue;
      const failedAt = failedProbes.get(component);
      if (failedAt !== undefined && now - failedAt < MEDIA_COMPONENT_PROBE_RETRY_MS) {
        continue;
      }
      if (this.mediaComponentAvailable(component)) {
        failedProbes.delete(component);
        available.add(component);
      } else {
        failedProbes.set(component, now);
      }
    }
    if (failedProbes.size > 0) {
      this.autoRepairProbeFailedAtByLibrary.set(
        openLibrary.summary.libraryId,
        failedProbes,
      );
    }
    return available;
  },

  /**
   * Requeue every current preview whose failure was specifically caused by a
   * missing external component. This is separate from the normal bounded
   * startup scan so a library with many old failures can repair them all while
   * normal missing-thumbnail work remains bounded.
   */
    enqueueFailedMediaRepairs(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    components: Set<MediaAutoRepairComponent>,
    priority: number,
  ): number {
    const failureConditions: string[] = [];
    if (components.has('ffmpeg')) failureConditions.push("ra.error_code = 'FFMPEG_REQUIRED'");
    if (components.has('oiio')) failureConditions.push("ra.error_code = 'OIIO_REQUIRED'");
    if (failureConditions.length === 0) return 0;

    const rows = openLibrary.connection
      .prepare(
        `SELECT a.asset_id, a.current_revision_id, ra.kind AS artifact_kind
           FROM assets a
           JOIN revision_artifacts ra ON ra.revision_id = a.current_revision_id
           WHERE a.deleted_at IS NULL
             AND a.availability = 'available'
             AND a.current_revision_id IS NOT NULL
             AND ${this.explicitIgnoreSql(openLibrary.connection, 'a')}
             AND ra.kind IN ('thumbnail', 'video_poster', 'audio_proxy')
            AND ra.status = 'failed'
            AND ra.invalidated_at IS NULL
            AND (${failureConditions.join(' OR ')})
            AND NOT EXISTS (
              SELECT 1
                FROM jobs active
               WHERE active.asset_id = a.asset_id
                 AND active.revision_id = a.current_revision_id
                 AND active.kind = CASE ra.kind
                   WHEN 'audio_proxy' THEN 'generate_audio_proxy'
                   ELSE 'generate_thumbnail'
                 END
                 AND active.status IN ('queued', 'running', 'paused')
            )
          ORDER BY a.relative_file_path`,
      )
      .all() as Array<{
        asset_id: string;
        current_revision_id: string;
        artifact_kind: 'thumbnail' | 'video_poster' | 'audio_proxy';
      }>;
    if (rows.length === 0) return 0;

    const now = new Date().toISOString();
    const findFailedJob = openLibrary.connection.prepare(
      `SELECT job_id
         FROM jobs
        WHERE asset_id = ?
          AND revision_id = ?
          AND kind = ?
          AND status = 'failed'
        ORDER BY updated_at DESC
        LIMIT 1`,
    );
    const resetFailedJob = openLibrary.connection.prepare(
      `UPDATE jobs
          SET status = 'queued',
              priority = MAX(priority, ?),
              progress = 0.0,
              attempt_count = 0,
              error_code = NULL,
              error_detail = NULL,
              updated_at = ?
        WHERE job_id = ?`,
    );
    const insertJob = openLibrary.connection.prepare(
      `INSERT INTO jobs
         (job_id, library_id, asset_id, revision_id, kind, status, priority, progress,
          attempt_count, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'queued', ?, 0.0, 0, ?, ?)`,
    );

    const repairJobs = new Map<string, {
      assetId: string;
      revisionId: string;
      kind: 'generate_thumbnail' | 'generate_audio_proxy';
    }>();
    for (const row of rows) {
      const kind = row.artifact_kind === 'audio_proxy'
        ? 'generate_audio_proxy'
        : 'generate_thumbnail';
      repairJobs.set(`${row.asset_id}:${kind}`, {
        assetId: row.asset_id,
        revisionId: row.current_revision_id,
        kind,
      });
    }
    let enqueued = 0;
    openLibrary.connection.transaction(() => {
      for (const row of repairJobs.values()) {
        const failedJob = findFailedJob.get(
          row.assetId,
          row.revisionId,
          row.kind,
        ) as { job_id: string } | undefined;
        if (failedJob) {
          enqueued += resetFailedJob.run(priority, now, failedJob.job_id).changes;
        } else {
          enqueued += insertJob.run(
            randomUUID(),
            openLibrary.summary.libraryId,
            row.assetId,
            row.revisionId,
            row.kind,
            priority,
            now,
            now,
          ).changes;
        }
      }
    })();
    return enqueued;
  },

  /**
   * Return whether a primary artifact was produced by the current generator
   * family. This is intentionally a prefix/family check: settings such as
   * EXR plane and colour space are part of artifact_key and are validated by
   * the viewer path, while this queue gate only needs to retire generators
   * whose implementation version changed.
   */
    primaryArtifactGeneratorIsCurrent(this: LibraryServiceHost, 
    relativeFilePath: string,
    kind: 'thumbnail' | 'video_poster',
    generatorVersion: string,
  ): boolean {
    if (generatorVersion.startsWith('plugin:')) return true;
    if (generatorVersion === CUSTOM_ASSET_COVER_GENERATOR_VERSION) return true;
    // Imported Eagle/Billfish previews are deliberately kept as the visible
    // fallback while their low-priority normalization job is queued. The
    // queue must not invalidate the only usable card before that job runs.
    if (isImportedThumbnailGenerator(generatorVersion)) return true;
    const mediaType = LibraryServiceState.detectMediaType(relativeFilePath);
    if (kind === 'video_poster') {
      if (isSupportedOnlineVideoExtension(relativeFilePath)) {
        return generatorVersion.startsWith('online-video@');
      }
      // Motion photos store the extracted clip as an image revision's
      // video_poster (generator motion-live@1). Without this branch the
      // reconciliation treats it as a stale video poster for the image and
      // invalidates the live clip seconds after extraction.
      if (mediaType === 'image') {
        return generatorVersion.startsWith('motion-live@');
      }
      return mediaType === 'audio'
        ? generatorVersion.includes(AUDIO_WAVEFORM_COVER_GENERATOR_TAG)
        : generatorVersion.startsWith(`ffmpeg@${FFMPEG_VERSION}`)
          && generatorVersion.includes(VIDEO_POSTER_GENERATOR_TAG);
    }
    switch (mediaType) {
      case 'webpage':
        return generatorVersion.startsWith('online-webpage@');
      case 'image': {
        const extension = path.extname(relativeFilePath).toLowerCase();
        if (imageViewerDecoderForExtension(extension) === 'ffmpeg') {
          return generatorVersion === `ffmpeg@${FFMPEG_VERSION};heif-v1`;
        }
        if (extension === '.nef') {
          return generatorVersion.startsWith(RAW_EMBEDDED_THUMBNAIL_GENERATOR)
            || (generatorVersion.startsWith(`oiio@${OIIO_VERSION}`) && generatorVersion.includes('nefhe1'));
        }
        const oiioOwned = isRawImageExtension(extension)
          || extension === '.ico'
          || imageViewerDecoderForExtension(extension) === 'oiio';
        return oiioOwned
          ? generatorVersion.startsWith(`oiio@${OIIO_VERSION}`)
            || generatorVersion.startsWith(RAW_EMBEDDED_THUMBNAIL_GENERATOR)
          : generatorVersion.startsWith(`sharp@${SHARP_VERSION}`)
            || generatorVersion.startsWith(`ffmpeg@${FFMPEG_VERSION};truncated-jpeg-recovery`);
      }
      case 'audio':
        return generatorVersion.includes(AUDIO_WAVEFORM_COVER_GENERATOR_TAG);
      case 'model':
        return generatorVersion === MODEL_THUMBNAIL_GENERATOR_VERSION;
      case 'document':
        // DOCUMENT_THUMBNAIL_GENERATOR_VERSION 对应 offscreen HTML 渲染器；
        // generatePdfThumbnail（pdfjs）写入 `pdfjs@<version>`。若只认 offscreen
        // 版本，pdfjs 生成的 PDF 缩略图每次 enqueue 都被判 stale 而失效，
        // 造成「生成成功→立即失效→重生成」的封面 churn。两者都应视为当前。
        return generatorVersion === DOCUMENT_THUMBNAIL_GENERATOR_VERSION
          || generatorVersion.startsWith('pdfjs@');
      case 'font':
        // Serpent-485aeb：字体样张由 offscreen 样张页生成，版本标签独立。
        return generatorVersion === FONT_THUMBNAIL_GENERATOR_VERSION;
      default:
        return true;
    }
  },

  /** Invalidate only visible stale primary rows; never scan the whole library. */
    invalidateStalePrimaryArtifacts(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    assetIds: readonly string[],
  ): number {
    if (assetIds.length === 0) return 0;
    const rows = withSqliteInPredicate(
      openLibrary.connection,
      'a.asset_id',
      assetIds,
      (sql, params) =>
        openLibrary.connection
          .prepare(
            `SELECT a.relative_file_path, ra.artifact_id, ra.kind, ra.generator_version,
                    source_revision.byte_size AS source_byte_size,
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
                      LIMIT 1) AS source_height
               FROM assets a
               JOIN revisions source_revision
                 ON source_revision.revision_id = a.current_revision_id
               JOIN revision_artifacts ra ON ra.revision_id = a.current_revision_id
              WHERE ${sql}
                AND a.deleted_at IS NULL
                AND ra.kind IN ('thumbnail', 'video_poster')
                AND ra.status IN ('ready', 'failed')
                AND ra.invalidated_at IS NULL`,
          )
          .all(...params) as Array<{
            relative_file_path: string;
            artifact_id: string;
            kind: 'thumbnail' | 'video_poster';
            generator_version: string;
            source_byte_size: number | null;
            source_width: number | null;
            source_height: number | null;
          }>,
    );
    const stale = rows.filter((row) => !this.primaryArtifactGeneratorIsCurrent(
      row.relative_file_path,
      row.kind,
      row.generator_version,
    ));
    if (stale.length === 0) return 0;
    const invalidate = openLibrary.connection.prepare(
      `UPDATE revision_artifacts
          SET invalidated_at = ?
        WHERE artifact_id = ?
          AND invalidated_at IS NULL`,
    );
    const now = new Date().toISOString();
    let invalidated = 0;
    openLibrary.connection.transaction(() => {
      for (const row of stale) invalidated += invalidate.run(now, row.artifact_id).changes;
    })();
    return invalidated;
  },

  /**
   * Queue one bounded normalization job for a copied Eagle/Billfish preview.
   * The copy is already durable and remains the serving artifact until the
   * replacement transaction commits, so a decode failure never makes an
   * imported asset blank.
   */
    enqueueImportedThumbnailNormalizationJob(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    assetId: string,
    revisionId: string,
  ): number {
    const activeOrFailed = openLibrary.connection
      .prepare(
        `SELECT 1
           FROM jobs
          WHERE library_id = ?
            AND asset_id = ?
            AND revision_id = ?
            AND kind = 'generate_thumbnail'
            AND error_code = ?
            AND status IN ('queued', 'running', 'paused', 'failed')
          LIMIT 1`,
      )
      .get(
        openLibrary.summary.libraryId,
        assetId,
        revisionId,
        IMPORTED_THUMBNAIL_NORMALIZATION_JOB,
      );
    if (activeOrFailed !== undefined) return 0;
    const now = new Date().toISOString();
    return openLibrary.connection
      .prepare(
        `INSERT INTO jobs
           (job_id, library_id, asset_id, revision_id, kind, status, priority,
            progress, attempt_count, error_code, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'generate_thumbnail', 'queued', -20, 0.0, 0, ?, ?, ?)`,
      )
      .run(
        randomUUID(),
        openLibrary.summary.libraryId,
        assetId,
        revisionId,
        IMPORTED_THUMBNAIL_NORMALIZATION_JOB,
        now,
        now,
      ).changes;
  },

  /**
   * Backfill the same low-priority work for libraries imported by an older
   * Serpent build. This is intentionally bounded and runs only in background
   * scheduling, never in the visible-window fast path.
   */
    enqueueImportedThumbnailNormalizationJobs(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    options: { assetIds?: readonly string[]; limit?: number } = {},
  ): number {
    const assetIds = [...new Set(options.assetIds ?? [])].slice(0, 500);
    if (options.assetIds !== undefined && assetIds.length === 0) return 0;
    const assetClause = assetIds.length === 0
      ? ''
      : `AND a.asset_id IN (${assetIds.map(() => '?').join(',')})`;
    const limit = options.limit === undefined
      ? 256
      : Math.max(1, Math.min(500, Math.trunc(options.limit)));
    const rows = openLibrary.connection
      .prepare(
        `SELECT a.asset_id, a.current_revision_id
           FROM assets a
           JOIN revision_artifacts ra
             ON ra.revision_id = a.current_revision_id
            AND ra.kind = CASE
              WHEN LOWER(a.relative_file_path) LIKE '%.mp4'
                OR LOWER(a.relative_file_path) LIKE '%.webm'
                OR LOWER(a.relative_file_path) LIKE '%.mov'
                OR LOWER(a.relative_file_path) LIKE '%.avi'
                OR LOWER(a.relative_file_path) LIKE '%.wmv'
                OR LOWER(a.relative_file_path) LIKE '%.mkv'
                OR LOWER(a.relative_file_path) LIKE '%.m4v'
                OR LOWER(a.relative_file_path) LIKE '%.flv'
                OR LOWER(a.relative_file_path) LIKE '%.serpentvideo'
              THEN 'video_poster'
              ELSE 'thumbnail'
            END
          WHERE a.deleted_at IS NULL
            AND a.availability = 'available'
            AND a.current_revision_id IS NOT NULL
            ${assetClause}
            AND ra.status = 'ready'
            AND ra.invalidated_at IS NULL
            AND (
              ra.generator_version LIKE 'eagle-thumbnail@1%'
              OR ra.generator_version LIKE 'billfish-thumbnail@1%'
            )
            AND ${this.explicitIgnoreSql(openLibrary.connection, 'a')}
            AND NOT EXISTS (
              SELECT 1
                FROM jobs existing
               WHERE existing.library_id = ?
                 AND existing.asset_id = a.asset_id
                 AND existing.revision_id = a.current_revision_id
                 AND existing.kind = 'generate_thumbnail'
                 AND existing.error_code = ?
                 AND existing.status IN ('queued', 'running', 'paused', 'failed')
            )
          ORDER BY a.created_at DESC, a.relative_file_path
          LIMIT ?`,
      )
      .all(
        ...assetIds,
        openLibrary.summary.libraryId,
        IMPORTED_THUMBNAIL_NORMALIZATION_JOB,
        limit,
      ) as Array<{
        asset_id: string;
        current_revision_id: string;
      }>;
    if (rows.length === 0) return 0;
    let enqueued = 0;
    openLibrary.connection.transaction(() => {
      for (const row of rows) {
        enqueued += this.enqueueImportedThumbnailNormalizationJob(
          openLibrary,
          row.asset_id,
          row.current_revision_id,
        );
      }
    })();
    return enqueued;
  },

  /**
   * Enqueue thumbnail jobs for supported assets whose current revision has no
   * terminal artifact. Callers may pass the currently visible asset ids and a
   * limit so opening a large library never materializes or queues the whole
   * catalogue at once.
   */
    enqueueThumbnailJobs(this: LibraryServiceHost, 
    libraryId: string,
    options: {
      assetIds?: string[];
      limit?: number;
      priority?: number;
      origin?: 'automatic' | 'explicit';
      repairFailed?: boolean;
      /** Serpent-5xbg: also re-open retryable failed artifacts (throttled). */
      retryFailed?: boolean;
      /** Background fill waves skip GIF/audio stale-artifact scans. */
      skipStaleRepair?: boolean;
    } = {},
  ): number {
    const openLibrary = this.requireOpenLibrary(libraryId);
    const control = this.mediaQueueControl(openLibrary);
    if (options.origin === 'explicit' && !options.assetIds?.length) {
      throw new TypeError('Explicit media admission requires asset ids.');
    }
    if (control.isPaused() && options.origin !== 'explicit') return 0;
    // Serpent-verg.2 — lenient open (0031 §1): libraries predating
    // revision_artifacts.status have no artifact state to queue against;
    // thumbnail generation degrades to off instead of failing to open.
    if (!columnsFor(openLibrary.connection, 'revision_artifacts').has('status')) {
      return 0;
    }
    this.cancelQueuedHiddenSequenceMemberJobs(openLibrary);
    const artifactColumns = columnsFor(openLibrary.connection, 'revision_artifacts');
    const selectedIds = [...new Set(options.assetIds ?? [])].slice(0, 500);
    const limit = options.limit === undefined
      ? undefined
      : Math.max(0, Math.min(500, Math.trunc(options.limit)));
    if (limit === 0 || (options.assetIds && selectedIds.length === 0)) return 0;
    const promoted = options.origin === 'explicit' && control.supported
      ? openLibrary.connection.prepare(
        `UPDATE jobs SET status = 'queued', media_admission_origin = 'explicit', updated_at = ?
          WHERE library_id = ? AND asset_id IN (${selectedIds.map(() => '?').join(',')})
            AND kind IN ('generate_thumbnail', 'generate_video_poster')
            AND status IN ('queued', 'paused')
            AND revision_id = (SELECT current_revision_id FROM assets
              WHERE assets.asset_id = jobs.asset_id)`,
      ).run(new Date().toISOString(), libraryId, ...selectedIds).changes : 0;
    if (options.retryFailed) {
      // Serpent-5xbg: failures (transient decode errors, killed processes,
      // cancelled imports) must not permanently block regeneration. Invalidate
      // retryable failed artifacts here so the queue SQL below re-enqueues them;
      // permanent failures (missing source, unsupported format, over-limit…)
      // stay marked failed and are never retried.
      requeueRetryableFailedArtifacts(openLibrary.connection, {
        priority: options.priority ?? 0,
        ...(options.assetIds === undefined ? {} : { assetIds: selectedIds }),
        ...(limit === undefined ? {} : { limit }),
      });
    }
    const repairComponents = options.repairFailed
      ? this.availableAutoRepairComponents(openLibrary)
      : new Set<MediaAutoRepairComponent>();
    const repairEnqueued = options.repairFailed
      ? this.enqueueFailedMediaRepairs(
        openLibrary,
        repairComponents,
        options.priority ?? 0,
      )
      : 0;
    if (options.repairFailed && repairComponents.size > 0) {
      this.diagnose(
        'media-auto-repair.enqueued',
        new Error('Automatic media repair wave evaluated.'),
        {
          libraryId,
          components: [...repairComponents],
          enqueuedCount: repairEnqueued,
        },
      );
    }
    if (repairComponents.size > 0) {
      const attempted = this.autoRepairAttemptedByLibrary.get(libraryId)
        ?? new Set<MediaAutoRepairComponent>();
      for (const component of repairComponents) attempted.add(component);
      this.autoRepairAttemptedByLibrary.set(libraryId, attempted);
    }
    // A previous RAW run could have persisted the generic OCIO failure before
    // the RAW-specific default-sRGB route existed, or a generic OIIO failure
    // while the media bundle lacked a RAW reader. Re-open only those
    // RAW-scoped failures; other decode failures remain terminal until an
    // explicit user retry.
    const legacyPathRepairEnqueued = options.retryFailed
      ? requeueLegacyOiioPathFailures(openLibrary.connection, {
        libraryPath: openLibrary.summary.libraryPath,
        assetIds: selectedIds,
        limit,
      })
      : 0;
    const legacyRawRepairEnqueued = options.retryFailed
      ? this.requeueLegacyRawColorTransformFailures(openLibrary, {
        assetIds: selectedIds,
        limit,
      })
      : 0;
    const importedNormalizationEnqueued = options.skipStaleRepair
      ? 0
      : this.enqueueImportedThumbnailNormalizationJobs(openLibrary, {
        ...(options.assetIds === undefined ? {} : { assetIds: selectedIds }),
        limit,
      });
    let enqueued = promoted + repairEnqueued + legacyPathRepairEnqueued + legacyRawRepairEnqueued + importedNormalizationEnqueued;
    // Model extensions join the queue (slice E, Serpent-hnmg): the offscreen
    // GPU renderer in Main produces model thumbnails, stored as the standard
    // `thumbnail` artifact. The dedupe below (terminal artifact / active job)
    // applies to models exactly like images, so no duplicate renders occur.
    // Documents (PDF first-page render in the Worker, HTML offscreen capture in
    // Main, Serpent-8ca259) must join too — without them the enqueue gate never
    // emits generate_thumbnail rows, so document cards stay on the generic icon
    // even though `assetSupportsThumbnail` declares them thumbnail-capable.
    const supportedExtensions = [
      ...IMAGE_EXTENSIONS.map((extension) => extension.slice(1)),
      ...VIDEO_EXTENSIONS.map((extension) => extension.slice(1)),
      ...AUDIO_EXTENSION_NAMES,
      ...MODEL_EXTENSIONS.map((extension) => extension.slice(1)),
      ...DOCUMENT_EXTENSIONS.map((extension) => extension.slice(1)),
      // Serpent-485aeb: font cards render a real sample line offscreen in Main.
      ...FONT_EXTENSIONS.map((extension) => extension.slice(1)),
      ...ONLINE_WEBPAGE_EXTENSIONS.map((extension) => extension.slice(1)),
      ...ONLINE_VIDEO_EXTENSIONS.map((extension) => extension.slice(1)),
    ];
    for (const extension of this.pluginThumbnailExtensions.get(libraryId) ?? []) {
      if (!supportedExtensions.includes(extension)) supportedExtensions.push(extension);
    }
    const videoExtensions = VIDEO_EXTENSIONS.map((extension) => extension.slice(1));
    const hasNormalizedExtForEnqueue = columnsFor(openLibrary.connection, 'assets').has('normalized_extension');
    const selectedAssetClause = selectedIds.length > 0
      ? `AND a.asset_id IN (${selectedIds.map(() => '?').join(',')})`
      : '';
    const nowInvalidate = new Date().toISOString();
    if (options.skipStaleRepair) {
      // Background fill only inserts missing generate_thumbnail rows.
    } else {
    this.invalidateStalePrimaryArtifacts(openLibrary, selectedIds);
    const gifExtPredicate = hasNormalizedExtForEnqueue
      ? "a.normalized_extension = '.gif'"
      : "LOWER(a.relative_file_path) LIKE '%.gif'";
    const icoExtPredicate = hasNormalizedExtForEnqueue
      ? "a.normalized_extension = '.ico'"
      : "LOWER(a.relative_file_path) LIKE '%.ico'";
    // CU-D7: invalidate pre-gifstill GIF thumbs so page-0 black frames requeue.
    openLibrary.connection
      .prepare(
        `UPDATE revision_artifacts
            SET invalidated_at = ?
          WHERE kind = 'thumbnail'
            AND status = 'ready'
            AND invalidated_at IS NULL
            AND generator_version NOT LIKE '%gifstill%'
            AND generator_version NOT LIKE ?
            AND generator_version NOT LIKE ?
            AND generator_version NOT LIKE ?
            AND revision_id IN (
              SELECT a.current_revision_id FROM assets a
               WHERE a.deleted_at IS NULL
                 AND a.current_revision_id IS NOT NULL
                 ${selectedAssetClause}
                 AND ${gifExtPredicate}
            )`,
      )
      .run(
        nowInvalidate,
        'eagle-thumbnail@1%',
        'billfish-thumbnail@1%',
        `${IMPORTED_THUMBNAIL_GENERATOR_PREFIX}%`,
        ...selectedIds,
      );
    // Serpent-4dee67: ICO cards created before largest-page selection
    openLibrary.connection
      .prepare(
        `UPDATE revision_artifacts
            SET invalidated_at = ?
          WHERE kind = 'thumbnail'
            AND status = 'ready'
            AND invalidated_at IS NULL
            AND generator_version NOT LIKE '%ico-largest-v1%'
            AND revision_id IN (
              SELECT a.current_revision_id FROM assets a
               WHERE a.deleted_at IS NULL
                 AND a.current_revision_id IS NOT NULL
                 ${selectedAssetClause}
                 AND ${icoExtPredicate}
            )`,
      )
      .run(nowInvalidate, ...selectedIds);
    // Serpent-dxk / vlx: requeue stale audio covers + missing/stale viewer strips.
    const audioExtensionSql = hasNormalizedExtForEnqueue
      ? `a.normalized_extension IN (${AUDIO_EXTENSION_NAMES.map(() => '?').join(',')})`
      : AUDIO_EXTENSION_NAMES
          .map(() => 'LOWER(a.relative_file_path) LIKE ?')
          .join(' OR ');
    const audioExtensionParams = hasNormalizedExtForEnqueue
      ? AUDIO_EXTENSION_NAMES.map((extension) => `.${extension.toLowerCase()}`)
      : AUDIO_EXTENSION_NAMES.map((extension) => `%.${extension}`);
    openLibrary.connection
      .prepare(
        `UPDATE revision_artifacts
            SET invalidated_at = ?
          WHERE kind IN ('thumbnail', 'video_poster')
            AND status = 'ready'
            AND invalidated_at IS NULL
            AND generator_version NOT LIKE ?
            AND revision_id IN (
              SELECT a.current_revision_id FROM assets a
               WHERE a.deleted_at IS NULL
                 AND a.current_revision_id IS NOT NULL
                 ${selectedAssetClause}
                 AND (${audioExtensionSql})
            )`,
      )
      .run(
        nowInvalidate,
        `%${AUDIO_WAVEFORM_COVER_GENERATOR_TAG}%`,
        ...selectedIds,
        ...audioExtensionParams,
      );
    // Thumbnail ready but no viewer strip yet → invalidate thumb so both regenerate.
    openLibrary.connection
      .prepare(
        `UPDATE revision_artifacts
            SET invalidated_at = ?
          WHERE kind = 'thumbnail'
            AND status = 'ready'
            AND invalidated_at IS NULL
            AND revision_id IN (
              SELECT a.current_revision_id FROM assets a
               WHERE a.deleted_at IS NULL
                 AND a.current_revision_id IS NOT NULL
                 ${selectedAssetClause}
                 AND (${audioExtensionSql})
                 AND NOT EXISTS (
                   SELECT 1 FROM revision_artifacts poster
                    WHERE poster.revision_id = a.current_revision_id
                      AND poster.kind = 'video_poster'
                      AND poster.status = 'ready'
                      AND poster.invalidated_at IS NULL
                 )
            )`,
      )
      .run(nowInvalidate, ...selectedIds, ...audioExtensionParams);
    // Serpent-051: viewer strip ready but no 4:3 grid cover → requeue.
    openLibrary.connection
      .prepare(
        `UPDATE revision_artifacts
            SET invalidated_at = ?
          WHERE kind = 'video_poster'
            AND status = 'ready'
            AND invalidated_at IS NULL
            AND revision_id IN (
              SELECT a.current_revision_id FROM assets a
               WHERE a.deleted_at IS NULL
                 AND a.current_revision_id IS NOT NULL
                 ${selectedAssetClause}
                 AND (${audioExtensionSql})
                 AND NOT EXISTS (
                   SELECT 1 FROM revision_artifacts thumb
                    WHERE thumb.revision_id = a.current_revision_id
                      AND thumb.kind = 'thumbnail'
                      AND thumb.status = 'ready'
                      AND thumb.invalidated_at IS NULL
                 )
            )`,
      )
      .run(nowInvalidate, ...selectedIds, ...audioExtensionParams);
    // CU-D8: GIFs with a ready thumb but no duration/frame metadata requeue once.
    openLibrary.connection
      .prepare(
        `UPDATE revision_artifacts
            SET invalidated_at = ?
          WHERE kind = 'thumbnail'
            AND status = 'ready'
            AND invalidated_at IS NULL
            AND revision_id IN (
              SELECT a.current_revision_id
                FROM assets a
               WHERE a.deleted_at IS NULL
                 AND a.current_revision_id IS NOT NULL
                 ${selectedAssetClause}
                 AND ${gifExtPredicate}
                 AND NOT EXISTS (
                   SELECT 1 FROM revision_artifacts meta
                    WHERE meta.revision_id = a.current_revision_id
                      AND meta.kind = 'extracted_metadata'
                      AND meta.status = 'ready'
                      AND meta.invalidated_at IS NULL
                 )
                 AND NOT EXISTS (
                   SELECT 1 FROM revision_artifacts preserved
                    WHERE preserved.revision_id = a.current_revision_id
                      AND preserved.kind = 'thumbnail'
                      AND preserved.status = 'ready'
                      AND preserved.invalidated_at IS NULL
                      AND (
                        preserved.generator_version LIKE 'eagle-thumbnail@1%'
                        OR preserved.generator_version LIKE 'billfish-thumbnail@1%'
                        OR preserved.generator_version LIKE '${IMPORTED_THUMBNAIL_GENERATOR_PREFIX}%'
                      )
                 )
            )`,
      )
      .run(nowInvalidate, ...selectedIds);
    }
    // Serpent-azf6: scenes scheduling with explicit ids (notably the visible
    // browse wave) also BOOST already-queued preview jobs of those assets —
    // the enqueue SQL below skips assets with an active job, so without this
    // the current view would stay behind a mutation flood that queued first.
    // Only raises priority (never lowers); dead/terminal jobs are untouched.
    if (selectedIds.length > 0 && options.priority !== undefined) {
      openLibrary.connection
        .prepare(
          `UPDATE jobs
              SET priority = MAX(priority, ?), updated_at = ?
            WHERE library_id = ?
              AND asset_id IN (${selectedIds.map(() => '?').join(',')})
              AND kind IN ('generate_thumbnail', 'generate_video_poster')
              AND status = 'queued'`,
        )
        .run(options.priority, new Date().toISOString(), libraryId, ...selectedIds);
    }
    const selectedSql = selectedIds.length > 0
      ? `AND a.asset_id IN (${selectedIds.map(() => '?').join(',')})`
      : '';
    // Serpent-2cc492（真实 NAS 生产库事故第二轮归因，2026-08-23）：offline
    // linked 文件夹的源不可达，其资产的缩略图任务必然以 SOURCE_NOT_FOUND
    // 失败——在 SMB 上每个失败还是一次 journal 写事务。7,164 个这样的任务
    // 就是持续数分钟的 Worker 风暴（实测把 startup 突发拖过 15s 超时）。
    // 入队阶段直接跳过；根恢复（offline→available）后下一个场景自动补上。
    const enqueuePresence = this.catalogVisibilityPresence(openLibrary);
    const hasOfflineLinkedFolders =
      hasTable(openLibrary.connection, 'linked_folders')
      && openLibrary.connection
        .prepare("SELECT 1 FROM linked_folders WHERE library_id = ? AND status = 'offline' LIMIT 1")
        .get(openLibrary.summary.libraryId) !== undefined;
    const notOfflineLinkedFolderSql = hasOfflineLinkedFolders
      ? `
            AND NOT EXISTS (
              SELECT 1 FROM linked_folders loff
               WHERE loff.folder_id = a.linked_folder_id
                 AND loff.status = 'offline'
            )`
      : '';
    const hiddenSequenceMemberSql = enqueuePresence.sequenceFrames
      ? `
            AND NOT EXISTS (
              SELECT 1
                FROM asset_sequence_frames hidden_sequence_frame
               WHERE hidden_sequence_frame.asset_id = a.asset_id
                 AND hidden_sequence_frame.position > 0
            )`
      : '';
    const supportedSingleDot = supportedExtensions.filter((ext) => !ext.includes('.'));
    const supportedMultiDot = supportedExtensions.filter((ext) => ext.includes('.'));
    const extensionSqlParts: string[] = [];
    const extensionBindParams: string[] = [];
    if (hasNormalizedExtForEnqueue && supportedSingleDot.length > 0) {
      extensionSqlParts.push(`a.normalized_extension IN (${supportedSingleDot.map(() => '?').join(',')})`);
      extensionBindParams.push(...supportedSingleDot.map((ext) => `.${ext.toLowerCase()}`));
      for (const ext of supportedMultiDot) {
        extensionSqlParts.push('LOWER(a.relative_file_path) LIKE ?');
        extensionBindParams.push(`%.${ext.toLowerCase()}`);
      }
    } else {
      for (const ext of supportedExtensions) {
        extensionSqlParts.push('LOWER(a.relative_file_path) LIKE ?');
        extensionBindParams.push(`%.${ext}`);
      }
    }
    const extensionSql = extensionSqlParts.join(' OR ');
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
    const sourceDirectExtensionSql = hasNormalizedExtForEnqueue
      ? `a.normalized_extension IN (${SOURCE_DIRECT_IMAGE_EXTENSIONS.map(() => '?').join(',')})`
      : SOURCE_DIRECT_IMAGE_EXTENSIONS
          .map(() => 'LOWER(a.relative_file_path) LIKE ?')
          .join(' OR ');
    const sourceDirectBindParams = hasNormalizedExtForEnqueue
      ? SOURCE_DIRECT_IMAGE_EXTENSIONS.map((ext) => ext.toLowerCase())
      : SOURCE_DIRECT_IMAGE_EXTENSIONS.map((ext) => `%${ext}`);
    const enqueueExplicitIgnoreSql = enqueuePresence.explicitIgnored
      ? `AND NOT EXISTS (
              SELECT 1 FROM explicit_ignored_paths ip
               WHERE ip.location_kind = a.location_kind
                 AND ip.linked_folder_id = COALESCE(a.linked_folder_id, '')
                 AND (
                   (ip.path_kind = 'folder'
                     AND (ip.relative_path = ''
                          OR a.relative_file_path = ip.relative_path
                          OR LOWER(a.relative_file_path) LIKE LOWER(ip.relative_path) || '/%'))
                   OR (ip.path_kind = 'asset'
                       AND ip.relative_path = a.relative_file_path)
                   OR (ip.path_kind = 'extension'
                       AND LOWER(a.relative_file_path) LIKE '%.' || LOWER(ip.relative_path))
                 )
            )`
      : '';
    const enqueueGitignoreSql = enqueuePresence.gitignoreIgnored
      ? `AND NOT EXISTS (
              SELECT 1 FROM gitignore_ignored_paths gi
               WHERE a.location_kind = 'managed'
                 AND gi.path_kind = 'asset'
                 AND gi.relative_path = a.relative_file_path
            )`
      : '';
    const sourceDirectCandidateSql = artifactColumns.has('width') && artifactColumns.has('height')
      ? `
            AND NOT (
              (${sourceDirectExtensionSql})
              AND source_revision.byte_size BETWEEN 1 AND ${SOURCE_DIRECT_MAX_BYTES}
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
                 ORDER BY source_metadata.generated_at DESC
                 LIMIT 1
              )
            )`
      : '';
    const queryLimit = limit === undefined ? '' : 'LIMIT ?';
    // Serpent-xoaz: background fill (no assetIds) drains most-recently
    // imported assets first (created_at DESC, path as a deterministic
    // tiebreaker) instead of pure path-alphabetical order — the assets the
    // user just imported surface their thumbnails first, which is what a
    // fresh large import actually wants to see.
    // Serpent-x9xu follow-up: explicit-id waves (visible/mutation/linked)
    // must keep the CALLER's order — the browse list order is what the user
    // sees top-to-bottom, so re-sorting by created_at DESC made the bottom
    // of the viewport finish before the top. The SQL IN result is re-ordered
    // in JS by the caller's id sequence before the insert loop.
    const rows = openLibrary.connection
      .prepare(
        `SELECT a.asset_id, a.current_revision_id, a.relative_file_path,
                source_revision.byte_size AS source_byte_size
                ${sourceDimensionColumns}
           FROM assets a
           JOIN revisions source_revision ON source_revision.revision_id = a.current_revision_id
          WHERE a.deleted_at IS NULL
            AND a.current_revision_id IS NOT NULL
            AND a.availability = 'available'
            ${selectedSql}
            ${notOfflineLinkedFolderSql}
            ${hiddenSequenceMemberSql}
            AND (${extensionSql})
            ${sourceDirectCandidateSql}
            AND NOT EXISTS (
              SELECT 1 FROM revision_artifacts ra
              WHERE ra.revision_id = a.current_revision_id
                AND ra.kind IN ('thumbnail', 'video_poster')
                AND ra.status IN ('ready', 'failed')
                AND ra.invalidated_at IS NULL
            )
            AND NOT EXISTS (
              SELECT 1 FROM jobs j
              WHERE j.asset_id = a.asset_id
                AND j.kind = 'generate_thumbnail'
                AND j.status IN ('queued', 'running', 'paused')
            )
            ${enqueueExplicitIgnoreSql}
            ${enqueueGitignoreSql}
          ${selectedIds.length > 0 ? '' : 'ORDER BY a.created_at DESC, a.asset_id ASC'}
          ${queryLimit}`,
      )
      .all(
        ...selectedIds,
        ...extensionBindParams,
        ...(artifactColumns.has('width') && artifactColumns.has('height')
          ? sourceDirectBindParams
          : []),
        ...(limit === undefined ? [] : [limit]),
      ) as Array<{
        asset_id: string;
        current_revision_id: string;
        relative_file_path: string;
        source_byte_size: number;
        source_width: number | null;
        source_height: number | null;
      }>;
    if (selectedIds.length > 0) {
      // Serpent-x9xu follow-up: keep the caller's id order for explicit
      // waves so the user's top-of-viewport assets enqueue first.
      const order = new Map(selectedIds.map((id, index) => [id, index]));
      rows.sort(
        (left, right) =>
          (order.get(left.asset_id) ?? 0) - (order.get(right.asset_id) ?? 0),
      );
    }

    const now = new Date().toISOString();
    // Serpent-4bc4ac: ignored assets never enter the thumbnail queue.
    const schedulableIds = new Set(this.filterIgnoredAssetIds(
      libraryId,
      rows.map((row) => row.asset_id),
    ));
    const insert = openLibrary.connection.prepare(
      `INSERT OR IGNORE INTO jobs
         (job_id, library_id, asset_id, revision_id, kind, status, priority, progress,
          attempt_count, created_at, updated_at${control.supported ? ', media_admission_origin' : ''})
       VALUES (?, ?, ?, ?, 'generate_thumbnail', 'queued', ?, 0.0, 0, ?, ?${control.supported ? ', ?' : ''})`,
    );

    for (const row of rows) {
      if (!schedulableIds.has(row.asset_id)) continue;
      const detectedMediaType = LibraryServiceState.detectMediaType(row.relative_file_path);
      const mediaType = detectedMediaType === 'other'
        && this.claimsPluginThumbnail(libraryId, row.relative_file_path)
        ? 'image'
        : detectedMediaType;
      const sourceDirect = isSourceDirectPreview({
        fileName: row.relative_file_path,
        mediaType: LibraryServiceState.toSummaryMediaType(mediaType),
        byteSize: row.source_byte_size,
        width: row.source_width,
        height: row.source_height,
      });
      const admission = admitArtifactJob({
        assetId: row.asset_id,
        revisionId: row.current_revision_id,
        currentRevisionId: row.current_revision_id,
        mediaType,
        jobKind: 'generate_thumbnail',
        availability: 'available',
        ignored: false,
        sourceDirect,
        retryFailed: options.retryFailed,
      });
      if (!admission.admitted) continue;
      const inserted = insert.run(
        randomUUID(), libraryId, row.asset_id, row.current_revision_id,
        options.priority ?? 0, now, now,
        ...(control.supported ? [options.origin ?? 'automatic'] : []),
      );
      enqueued += inserted.changes;
    }

    if (options.skipStaleRepair) {
      // Light visible-window waves are only allowed to claim the primary
      // preview lane. Metadata, palette, proxy, and contact-sheet work is
      // secondary and must not make a scrollbar jump wait behind extra SQL
      // scans or newly queued derivatives.
      // Source-direct images do not create a primary thumbnail job, so queue
      // their bounded palette work here instead of waiting for the absent
      // thumbnail-completed event to fan it out.
      this.enqueueReadyPaletteJobs(openLibrary, {
        ...(options.assetIds === undefined ? {} : { assetIds: selectedIds }),
        ...(limit === undefined ? {} : { limit }),
        priority: options.priority ?? -10,
      });
      return enqueued;
    }

    // Video AI consumes the timestamped contact sheet, not the browsing
    // poster. Probe metadata is therefore its own durable, higher-priority
    // job (Serpent-140fe2: the contact sheet itself is generated lazily at
    // analysis time) while poster and WebM work continue independently.
    const videoExtSql = hasNormalizedExtForEnqueue
      ? `a.normalized_extension IN (${videoExtensions.map(() => '?').join(',')})`
      : videoExtensions.map(() => 'LOWER(a.relative_file_path) LIKE ?').join(' OR ');
    const videoExtParams = hasNormalizedExtForEnqueue
      ? videoExtensions.map((extension) => `.${extension.toLowerCase()}`)
      : videoExtensions.map((extension) => `%.${extension}`);
    const videoIgnoreSql = enqueuePresence.explicitIgnored || enqueuePresence.gitignoreIgnored
      ? `AND ${this.explicitIgnoreSql(openLibrary.connection, 'a')}`
      : '';
    const videoMetadataRows = openLibrary.connection
      .prepare(
        `SELECT a.asset_id, a.current_revision_id
           FROM assets a
          WHERE a.deleted_at IS NULL
            AND a.current_revision_id IS NOT NULL
            AND a.availability = 'available'
            ${selectedSql}
            ${notOfflineLinkedFolderSql}
            AND (${videoExtSql})
            ${videoIgnoreSql}
          ${selectedIds.length > 0 ? '' : 'ORDER BY a.created_at DESC, a.asset_id ASC'}
          ${queryLimit}`,
      )
      .all(
        ...selectedIds,
        ...videoExtParams,
        ...(limit === undefined ? [] : [limit]),
      ) as Array<{ asset_id: string; current_revision_id: string }>;
    if (selectedIds.length > 0) {
      const order = new Map(selectedIds.map((id, index) => [id, index]));
      videoMetadataRows.sort(
        (left, right) =>
          (order.get(left.asset_id) ?? 0) - (order.get(right.asset_id) ?? 0),
      );
    }
    for (const row of videoMetadataRows) {
      this.enqueueVideoMetadataJob(
        openLibrary,
        row.asset_id,
        row.current_revision_id,
        (options.priority ?? 0) + 50,
      );
    }

    // RAW card generation is deliberately independent from the EXIF/IPTC/XMP
    // parser. Keep the metadata admission bounded and lower priority so the
    // embedded-JPEG/OIIO card path is the first useful result after open.
    // Do not fold these secondary admissions into the thumbnail enqueue
    // count — callers and tests treat that number as generate_thumbnail rows.
    this.enqueueRawImageMetadataJobs(openLibrary, {
      ...(options.assetIds === undefined ? {} : { assetIds: selectedIds }),
      ...(limit === undefined ? {} : { limit }),
    });
    // JPEG/PNG/TIFF/WebP/AVIF metadata uses the same bounded exifr projection
    // as RAW files, but is admitted separately so the historical RAW backfill
    // cursor and retry policy remain compatible with existing libraries.
    this.enqueueRawImageMetadataJobs(openLibrary, {
      ...(options.assetIds === undefined ? {} : { assetIds: selectedIds }),
      ...(limit === undefined ? {} : { limit }),
      extensions: 'embedded',
    });

    // Native audio is source-first just like native video. Its waveform cover
    // and viewer strip are still generated above, but an Ogg playback proxy is
    // not useful until the browser actually reports a source decode failure.
    // The viewer requests `audio_proxy` explicitly on that failure path.

    // Serpent-140fe2: AI contact sheets are no longer proactively scheduled.
    // Their only consumer is on-demand AI video analysis, which now generates
    // the sheet lazily (ensureVideoContactSheet). Proactively generating them
    // flooded converted libraries with doomed FFmpeg batches on every open.

    // Existing ready thumbnails/posters (for example after reopening a library
    // created by an older build) receive their missing local palettes too.
    this.enqueueReadyPaletteJobs(openLibrary, options);

    return enqueued;
  },

  /** Requeue RAW failures caused by an old transform route or missing reader. */
    requeueLegacyRawColorTransformFailures(this: LibraryServiceHost, 
    openLibrary: OpenLibrary,
    options: { assetIds: string[]; limit?: number },
  ): number {
    const selectedIds = options.assetIds;
    const selectedSql = selectedIds.length > 0
      ? `AND a.asset_id IN (${selectedIds.map(() => '?').join(',')})`
      : '';
    const extensionMatch = rawImageExtensionMatchSql(openLibrary.connection, 'a');
    const limitSql = options.limit === undefined ? '' : 'LIMIT ?';
    const rows = openLibrary.connection
      .prepare(
        `SELECT ra.artifact_id, a.relative_file_path
           FROM revision_artifacts ra
           JOIN assets a ON a.current_revision_id = ra.revision_id
          WHERE a.deleted_at IS NULL
            AND a.availability = 'available'
            AND ra.kind = 'thumbnail'
            AND ra.status = 'failed'
            AND ra.invalidated_at IS NULL
            AND COALESCE(ra.generator_version, '') NOT LIKE '%${OIIO_LITERAL_PATHS_MARK}%'
            AND (
              (
                ra.error_code = 'OIIO_COLOR_TRANSFORM_FAILED'
                AND COALESCE(ra.generator_version, '') NOT LIKE '%raw-default-srgb%'
              )
              OR ra.error_code = 'OIIO_GENERATION_FAILED'
            )
            ${selectedSql}
            AND ${extensionMatch.sql}
            AND NOT EXISTS (
              SELECT 1
                FROM jobs active
               WHERE active.asset_id = a.asset_id
                 AND active.revision_id = a.current_revision_id
                 AND active.kind = 'generate_thumbnail'
                 AND active.status IN ('queued', 'running', 'paused')
            )
          ORDER BY a.relative_file_path
          ${limitSql}`,
      )
      .all(
        ...selectedIds,
        ...extensionMatch.params,
        ...(options.limit === undefined ? [] : [options.limit]),
      ) as Array<{ artifact_id: string; relative_file_path: string }>;
    const rawRows = rows.filter((row) => isRawImageExtension(row.relative_file_path));
    if (rawRows.length === 0) return 0;

    const now = new Date().toISOString();
    const invalidate = openLibrary.connection.prepare(
      `UPDATE revision_artifacts
          SET invalidated_at = ?
        WHERE artifact_id = ?
          AND status = 'failed'
          AND invalidated_at IS NULL`,
    );
    let repaired = 0;
    openLibrary.connection.transaction(() => {
      for (const row of rawRows) {
        repaired += invalidate.run(now, row.artifact_id).changes;
      }
    })();
    return repaired;
  },
};
