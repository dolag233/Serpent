import {
  z,
} from 'zod';
import {
  EMBEDDING_HTTP_ADAPTERS,
} from '../../embedding/http-service';
import {
  SEMANTIC_IMAGE_BYTES_MAX,
  SEMANTIC_IMAGE_BYTES_MIN,
  SEMANTIC_IMAGE_EDGE_MAX,
  SEMANTIC_IMAGE_EDGE_MIN,
} from '../../embedding/image-limits';
import {
  aiSearchPlanSchema,
  assetSummarySchema,
  portableRelativePathSchema,
} from '../../asset-types';
import {
  recentLibraryListSchema,
} from '../../recent-libraries';
import {
  publicErrorSchema,
} from '../errors';
import {
  fbxConvertErrorCodeSchema,
  fbxConversionStatsSchema,
} from '../../fbx-conversion';
import {
  resolvedModelMaterialsConfigSchema,
} from '../../model-materials';
import {
  nonBlankString,
  aiEnabledFieldsResponseSchema,
  aiAnalysisSettingsResponseSchema,
  aiApiFormatResponseSchema,
  aiLanguagesResponseSchema,
  libraryAiSettingsResponseSchema,
  libraryAiEffectiveResponseSchema,
  syncCapabilitiesSchema,
  missingAssetRecoveryProbeSchema,
  internalLibrarySummarySchema,
  rendererLibrarySummarySchema,
  historyStatusSchema,
  assetOperationSuccessSchemas,
} from './shared-and-operation-schemas';

export const workerSuccessResultSchema = z.discriminatedUnion('type', [
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.relink-batch.preview'),
    matchedCount: z.number().int().nonnegative(),
    unmatchedCount: z.number().int().nonnegative(),
    totalCount: z.number().int().nonnegative(),
    examples: z.array(z.strictObject({
      relativeFilePath: portableRelativePathSchema,
      matched: z.boolean(),
    })).max(8),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('library.list'),
    libraries: z.array(internalLibrarySummarySchema),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('extension.segmented-video.cancelled'),
    transferId: nonBlankString,
    active: z.boolean(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('library.change-sequence'),
    libraryId: nonBlankString,
    changeSequence: z.number().int().nonnegative(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('history.status'),
    status: historyStatusSchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('history.undone'),
    historyEntryId: nonBlankString,
    affectedCount: z.number().int().nonnegative(),
    status: historyStatusSchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('history.redone'),
    historyEntryId: nonBlankString,
    affectedCount: z.number().int().nonnegative(),
    status: historyStatusSchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('history.group.begun'),
    historyEntryId: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('history.group.completed'),
    historyEntryId: nonBlankString,
    status: historyStatusSchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('library.opened'),
    library: internalLibrarySummarySchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('library.eagle-inspected'),
    displayName: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('library.billfish-inspected'),
    displayName: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('library.recovery-report'),
    reportPath: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.recovery-probe'),
    assetId: nonBlankString,
    probe: missingAssetRecoveryProbeSchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('library.closed'),
    libraryId: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('library.renamed'),
    library: internalLibrarySummarySchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('library.deleted'),
    libraryId: nonBlankString,
    displayName: nonBlankString,
    libraryPath: nonBlankString,
    // Serpent-65d837: set when the root was renamed aside and the aside copy
    // still could not be removed; Main must re-queue it for deferred cleanup.
    pendingAsidePath: nonBlankString.optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('system.cleanup-pending-deletions'),
    cleanedPaths: z.array(nonBlankString),
    remainingPaths: z.array(nonBlankString),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('library.exported'),
    exportId: nonBlankString,
    libraryId: nonBlankString,
    format: z.enum(['folder', 'zip']),
    fileCount: z.number().int().nonnegative(),
    totalBytes: z.number().int().nonnegative(),
    excludedPreviewCount: z.number().int().nonnegative(),
    includedLinkedContent: z.boolean(),
    durationMs: z.number().int().nonnegative(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('library.imported'),
    importId: nonBlankString,
    libraryId: nonBlankString,
    displayName: nonBlankString,
    libraryPath: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('library.import-validated'),
    importId: nonBlankString,
    libraryId: nonBlankString,
    displayName: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('media.thumbnail.generated'),
    assetId: nonBlankString,
    // Absent for model assets: the Worker has no raster generator for them
    // (slice E owns the offscreen renderer), so the no-op result carries no
    // artifact (Serpent-fu2i).
    artifactId: nonBlankString.optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('media.retry-artifact.queued'),
    assetId: nonBlankString,
    kind: z.enum(['thumbnail', 'webm_proxy', 'audio_proxy']),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('media.thumbnails.regenerate-queued'),
    mode: z.enum(['needed', 'all']),
    scanned: z.number().int().nonnegative(),
    queued: z.number().int().nonnegative(),
    skipped: z.number().int().nonnegative(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('model.convert-fbx.done'),
    assetId: nonBlankString,
    // 'ready' carries the cached GLB artifact; 'failed' carries a typed
    // error code so the Renderer can route to the FBXLoader fallback.
    status: z.enum(['ready', 'failed']),
    glbArtifactId: nonBlankString.optional(),
    // Path of the GLB artifact relative to `.serpent/artifacts`.
    glbRelativePath: nonBlankString.optional(),
    errorCode: fbxConvertErrorCodeSchema.optional(),
    reason: nonBlankString.optional(),
    stats: fbxConversionStatsSchema.optional(),
    missingTextures: z.array(nonBlankString).optional(),
    warnings: z.array(nonBlankString).optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('model.materials.resolved'),
    assetId: nonBlankString,
    materials: resolvedModelMaterialsConfigSchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('media.artifact-path'),
    artifactId: nonBlankString,
    absolutePath: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('media.artifact-paths'),
    entries: z.array(z.strictObject({
      artifactId: nonBlankString,
      absolutePath: nonBlankString,
    })),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('media.source-path'),
    assetId: nonBlankString,
    revisionId: nonBlankString,
    absolutePath: nonBlankString,
    mimeType: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('folder.cover.resolved'),
    absolutePath: nonBlankString,
    mimeType: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('media.thumbnail-artifact'),
    artifactId: nonBlankString,
    filePath: nonBlankString,
    width: z.number().int().positive().nullable(),
    height: z.number().int().positive().nullable(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('media.preview-artifact'),
    assetId: nonBlankString,
    mediaType: z.enum(['image', 'video', 'audio', 'text', 'model', 'document', 'font', 'webpage', 'other']),
    status: z.enum(['ready', 'pending', 'failed', 'missing']),
    kind: z.enum(['thumbnail', 'webm_proxy', 'audio_proxy']),
    artifactId: nonBlankString.optional(),
    posterArtifactId: nonBlankString.optional(),
    /** Ready extracted video artifact of a motion-photo image. */
    liveArtifactId: nonBlankString.optional(),
    mimeType: nonBlankString,
    errorCode: nonBlankString.optional(),
    playbackMode: z.enum(['source', 'proxy']).optional(),
    sourceRevisionId: nonBlankString.optional(),
    sourceMimeType: nonBlankString.optional(),
    sourceContainer: z.enum(['mp4', 'mov', 'webm']).optional(),
    sourceCodecs: z.array(nonBlankString).optional(),
    exrPlanes: z.array(z.strictObject({
      index: z.number().int().nonnegative(),
      label: nonBlankString,
    })).optional(),
    selectedExrPlane: z.number().int().nonnegative().optional(),
    colorSpacePending: z.boolean().optional(),
    colorSpace: z.strictObject({
      id: nonBlankString,
      label: nonBlankString,
      source: z.enum(['embedded', 'metadata', 'inferred']),
      isLinear: z.boolean(),
      metadataName: nonBlankString.optional(),
      options: z.array(z.strictObject({
        id: nonBlankString,
        label: nonBlankString,
        isLinear: z.boolean(),
      })),
    }).optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('media.asset-path'),
    assetId: nonBlankString,
    absolutePath: nonBlankString,
  }),
  // Slice A (Serpent-fu2i): companion-texture index for a model asset. Only
  // library-relative POSIX paths and ids; no absolute paths (REQ-COMMAND-003).
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('model.companions'),
    assetId: nonBlankString,
    companions: z.array(z.strictObject({
      relativeFilePath: portableRelativePathSchema,
      assetId: nonBlankString,
      revisionId: nonBlankString,
      extension: nonBlankString,
    })).max(1000),
  }),
  // Worker→Main only: absolute paths never enter the renderer result schema.
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('media.asset-paths'),
    assetIds: z.array(nonBlankString),
    absolutePaths: z.array(nonBlankString).min(1),
    folderIds: z.array(nonBlankString).optional(),
  }),
  // Worker→Main only: a Main cache preheats native drag inputs before a
  // renderer dragstart event. These paths never enter a renderer result.
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('media.asset-drag-infos'),
    entries: z.array(z.strictObject({
      assetId: nonBlankString,
      absolutePath: nonBlankString,
      thumbnailAbsolutePath: nonBlankString.optional(),
    })).max(10_000),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('media.asset-ids-resolved'),
    assetIds: z.array(nonBlankString),
  }),
  // Worker→Main only: the resolved folder path never enters the renderer
  // result schema (REQ-COMMAND-003).
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('folder.path'),
    folderId: nonBlankString,
    absolutePath: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('media.jobs.enqueued'),
    libraryId: nonBlankString,
    enqueued: z.number().int().nonnegative(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('media.audio-preview-preference.applied'),
    libraryId: nonBlankString,
    preferCover: z.boolean(),
    rebuilt: z.number().int().nonnegative(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.image-rotation.applied'),
    libraryId: nonBlankString,
    assetId: nonBlankString,
    baked: z.boolean(),
    revisionId: nonBlankString.nullable(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.thumbnail.visible-window.acknowledged'),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('sync.probed'),
    capabilities: syncCapabilitiesSchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('sync.previewed'),
    report: z.strictObject({
      libraryDirectory: nonBlankString,
      newLocal: z.number().int().nonnegative(),
      newRemote: z.number().int().nonnegative(),
      uploads: z.number().int().nonnegative(),
      downloads: z.number().int().nonnegative(),
      conflicts: z.number().int().nonnegative(),
      remoteDeletes: z.number().int().nonnegative(),
      localRecycles: z.number().int().nonnegative(),
      capabilities: syncCapabilitiesSchema,
    }),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('sync.completed'),
    report: z.strictObject({
      libraryDirectory: nonBlankString,
      newLocal: z.number().int().nonnegative(),
      newRemote: z.number().int().nonnegative(),
      uploads: z.number().int().nonnegative(),
      downloads: z.number().int().nonnegative(),
      conflicts: z.number().int().nonnegative(),
      remoteDeletes: z.number().int().nonnegative(),
      localRecycles: z.number().int().nonnegative(),
      capabilities: syncCapabilitiesSchema,
    }),
    conflicts: z.array(z.strictObject({
      syncId: nonBlankString,
      conflictCopyPath: nonBlankString,
    })),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('sync.remote-libraries'),
    remoteLibraries: z.array(z.strictObject({
      libraryId: nonBlankString,
      displayName: nonBlankString,
      directoryName: nonBlankString,
      totalBytes: z.number().nonnegative().optional(),
      fileCount: z.number().int().nonnegative().optional(),
    })),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('sync.open-remote-library.preflight'),
    canceled: z.boolean(),
    selectedParentPath: z.string().optional(),
    targetDirectoryPath: z.string().optional(),
    targetNonEmpty: z.boolean().optional(),
    existingEntryCount: z.number().int().nonnegative().optional(),
    freeBytes: z.number().nonnegative().optional(),
    requiredBytes: z.number().nonnegative().optional(),
    insufficientSpace: z.boolean().optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('sync.open-remote-library.canceled'),
    libraryId: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('sync.poll-remote.result'),
    /** true = 远端 manifest 与本地缓存不一致，需要一次完整同步。 */
    changed: z.boolean(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('sync.asset-card-status'),
    statuses: z.array(z.strictObject({
      assetId: nonBlankString,
      status: z.enum(['pending', 'conflict']),
    })),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('ai.jobs.enqueued'),
    libraryId: nonBlankString,
    enqueued: z.number().int().nonnegative(),
    jobIds: z.array(nonBlankString),
    alreadyPendingJobIds: z.array(nonBlankString),
    skippedAssetIds: z.array(nonBlankString),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('ai.pending-assets'),
    assetIds: z.array(nonBlankString),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('media.jobs.processed'),
    libraryId: nonBlankString,
    processed: z.number().int().nonnegative(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('ai.jobs.processed'),
    libraryId: nonBlankString,
    processed: z.number().int().nonnegative(),
    succeeded: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    requeued: z.number().int().nonnegative(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('ai.library-settings.got'),
    libraryId: nonBlankString,
    settings: libraryAiSettingsResponseSchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('ai.library-settings.saved'),
    libraryId: nonBlankString,
    settings: libraryAiSettingsResponseSchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('ai.concurrency.updated'),
    concurrencyLimit: z.number().int().min(1).max(32),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('ai.test-connection.result'),
    success: z.boolean(),
    errorKind: nonBlankString.optional(),
    reason: nonBlankString.optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('ai.content.got'),
    assetId: nonBlankString,
    description: z.string().nullable(),
    tags: z.array(nonBlankString),
    rating: z.number().int().min(1).max(5).nullable(),
    modelVersion: nonBlankString.nullable(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('ai.content.set'),
    assetId: nonBlankString,
    description: z.string().nullable(),
    tags: z.array(nonBlankString),
    rating: z.number().int().min(1).max(5).nullable(),
    modelVersion: nonBlankString.nullable(),
    historyEntryId: nonBlankString.optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('semantic.index.started'),
    profileId: z.string().regex(/^[a-f0-9]{64}$/u),
    nativeCosineAvailable: z.boolean(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('semantic.index.rebuilt'),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('semantic.index.targets'),
    revisionSnapshot: z.number().int().nonnegative(),
    snapshotChanged: z.boolean().optional(),
    total: z.number().int().nonnegative(),
    nextOffset: z.number().int().nonnegative().nullable(),
    targets: z.array(z.strictObject({
      assetId: nonBlankString,
      sourceRevision: nonBlankString,
      kind: z.enum(['image', 'video', 'audio', 'text']),
      modality: z.enum(['text', 'image', 'video', 'audio']),
      alreadyIndexed: z.boolean(),
      jobStatus: z.enum(['pending', 'running', 'ready', 'failed']).optional(),
    })).max(500),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('semantic.index.prepared'),
    assetId: nonBlankString,
    sourceRevision: nonBlankString,
    kind: z.enum(['image', 'video', 'audio', 'text']),
    mimeType: nonBlankString.optional(),
    text: z.string().max(16_384).optional(),
    bytesBase64: z.string().max(90_000_000).optional(),
    audioHandle: z.string().uuid().optional(),
    audioWindowCount: z.number().int().min(0).max(16).optional(),
  }).superRefine((result, context) => {
    const payloadCount = Number(result.text !== undefined)
      + Number(result.bytesBase64 !== undefined)
      + Number(result.audioHandle !== undefined);
    if (payloadCount !== 1) {
      context.addIssue({ code: 'custom', message: 'Prepared semantic content must have exactly one payload.' });
    }
    if (result.kind === 'text' && result.text === undefined) {
      context.addIssue({ code: 'custom', path: ['text'], message: 'Text content is required.' });
    }
    if (result.kind === 'image' && (!result.bytesBase64 || !result.mimeType)) {
      context.addIssue({ code: 'custom', path: ['bytesBase64'], message: 'Image bytes and MIME type are required.' });
    }
    if (result.kind === 'audio' && (result.audioHandle === undefined || result.audioWindowCount === undefined)) {
      context.addIssue({ code: 'custom', path: ['audioHandle'], message: 'A bounded audio handle is required.' });
    }
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('semantic.index.audio-window'),
    audioHandle: z.string().uuid(),
    windowIndex: z.number().int().min(0).max(15),
    bytesBase64: z.string().max(11_200_000),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('semantic.index.audio-released'),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('semantic.index.written'),
    accepted: z.array(nonBlankString).max(128),
    rejected: z.array(nonBlankString).max(128),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('semantic.index.ranked'),
    cancelled: z.boolean(),
    candidateCount: z.number().int().nonnegative(),
    sourceStatus: z.enum(['ready', 'preparing', 'failed', 'unsupported']).optional(),
    sourceTarget: z.strictObject({
      assetId: nonBlankString,
      sourceRevision: nonBlankString,
      kind: z.enum(['image', 'video', 'audio', 'text']),
      modality: z.enum(['text', 'image', 'video', 'audio']),
    }).optional(),
    assetIds: z.array(nonBlankString).max(100_000),
    scores: z.array(z.strictObject({
      assetId: nonBlankString,
      score: z.number().finite(),
    })).max(100_000),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('semantic.index.cancelled'),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('semantic.index.closed'),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('semantic.index.job-updated'),
    updated: z.boolean(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('semantic.index.legacy-imported'),
    attempted: z.boolean(),
    acceptedRows: z.number().int().nonnegative(),
    rejectedRows: z.number().int().nonnegative(),
  }),
  ...assetOperationSuccessSchemas,
]);

export const workerResultSchema = z.union([
  workerSuccessResultSchema,
  z.strictObject({
    ok: z.literal(false),
    error: publicErrorSchema,
    errorCode: z.enum(['SEGMENTED_SOURCE_VALIDATION']).optional(),
  }),
]);

export type WorkerResult = z.infer<typeof workerResultSchema>;

export const workerResponseSchema = z.strictObject({
  requestId: nonBlankString,
  result: workerResultSchema,
});

export type WorkerResponse = z.infer<typeof workerResponseSchema>;

export function parseWorkerResponse(input: unknown): WorkerResponse {
  return workerResponseSchema.parse(input);
}

export const rendererSuccessResultSchema = z.discriminatedUnion('type', [
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.relink-batch.preview'),
    previewId: nonBlankString,
    matchedCount: z.number().int().nonnegative(),
    unmatchedCount: z.number().int().nonnegative(),
    totalCount: z.number().int().nonnegative(),
    examples: z.array(z.strictObject({
      relativeFilePath: portableRelativePathSchema,
      matched: z.boolean(),
    })).max(8),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.relink-batch.cancelled'),
    previewId: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('library.list'),
    libraries: z.array(rendererLibrarySummarySchema),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('history.status'),
    status: historyStatusSchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('history.undone'),
    historyEntryId: nonBlankString,
    affectedCount: z.number().int().nonnegative(),
    status: historyStatusSchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('history.redone'),
    historyEntryId: nonBlankString,
    affectedCount: z.number().int().nonnegative(),
    status: historyStatusSchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('history.group.begun'),
    historyEntryId: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('history.group.completed'),
    historyEntryId: nonBlankString,
    status: historyStatusSchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('library.recent-list'),
    libraries: recentLibraryListSchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('library.forgotten'),
    libraryPath: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('library.recent-relinked'),
    cancelled: z.boolean(),
    oldPath: nonBlankString,
    newPath: nonBlankString.nullable(),
    libraries: recentLibraryListSchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('library.opened'),
    library: rendererLibrarySummarySchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('library.open-cancelled'),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('library.choose-path'),
    /** null when the user cancelled the native picker. */
    path: nonBlankString.nullable(),
  }),
    z.strictObject({
      ok: z.literal(true),
      type: z.literal('library.create-location-chosen'),
      selectionToken: nonBlankString.nullable(),
    }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('library.eagle-inspected'),
    displayName: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('library.eagle-inspect-cancelled'),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('library.billfish-inspected'),
    displayName: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('library.billfish-inspect-cancelled'),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('library.recovery-report.requested'),
    libraryId: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.recovery-probe.result'),
    assetId: nonBlankString,
    probe: missingAssetRecoveryProbeSchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('library.closed'),
    libraryId: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('library.renamed'),
    library: rendererLibrarySummarySchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('library.deleted'),
    libraryId: nonBlankString,
    displayName: nonBlankString,
    // Serpent-65d837: true when a leftover .del-* root still needs deferred
    // cleanup; the Renderer shows a notice describing automatic retries.
    pendingCleanup: z.boolean().optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('library.import-validated'),
    importId: nonBlankString,
    libraryId: nonBlankString,
    displayName: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('library.exported'),
    exportId: nonBlankString,
    libraryId: nonBlankString,
    format: z.enum(['folder', 'zip']),
    fileCount: z.number().int().nonnegative(),
    totalBytes: z.number().int().nonnegative(),
    excludedPreviewCount: z.number().int().nonnegative(),
    includedLinkedContent: z.boolean(),
    durationMs: z.number().int().nonnegative(),
  }),
  // Slice C (Serpent-qvc6): renderer-side results for the 3D viewer requests.
  // The Worker already emits these (workerSuccessResultSchema); Main passes
  // them through untouched, so they must be parseable here too.
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.thumbnail.visible-window.acknowledged'),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('media.audio-preview-preference.applied'),
    libraryId: nonBlankString,
    preferCover: z.boolean(),
    rebuilt: z.number().int().nonnegative(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.image-rotation.applied'),
    libraryId: nonBlankString,
    assetId: nonBlankString,
    baked: z.boolean(),
    revisionId: nonBlankString.nullable(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('sync.servers.listed'),
    servers: z.array(z.strictObject({
      id: nonBlankString,
      baseUrl: nonBlankString,
      username: z.string().optional(),
      hasPassword: z.boolean(),
      allowInsecureTls: z.boolean(),
    })),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('sync.server.saved'),
    id: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('sync.server.deleted'),
    id: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('sync.binding.saved'),
    libraryId: nonBlankString,
    serverId: nonBlankString,
    directoryName: z.string().optional(),
    enabled: z.boolean().optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('sync.binding.got'),
    libraryId: nonBlankString,
    binding: z.strictObject({
      serverId: nonBlankString,
      directoryName: z.string().optional(),
      lastSyncedAt: z.string().optional(),
      enabled: z.boolean().optional(),
      pollIntervalMs: z.number().int().min(1000).max(3_600_000).optional(),
      showCardSyncStatus: z.boolean().optional(),
    }).nullable(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('sync.asset-card-status'),
    statuses: z.array(z.strictObject({
      assetId: nonBlankString,
      status: z.enum(['pending', 'conflict']),
    })),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('sync.probed'),
    capabilities: syncCapabilitiesSchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('sync.previewed'),
    report: z.strictObject({
      libraryDirectory: nonBlankString,
      newLocal: z.number().int().nonnegative(),
      newRemote: z.number().int().nonnegative(),
      uploads: z.number().int().nonnegative(),
      downloads: z.number().int().nonnegative(),
      conflicts: z.number().int().nonnegative(),
      remoteDeletes: z.number().int().nonnegative(),
      localRecycles: z.number().int().nonnegative(),
      capabilities: syncCapabilitiesSchema,
    }),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('sync.completed'),
    report: z.strictObject({
      libraryDirectory: nonBlankString,
      newLocal: z.number().int().nonnegative(),
      newRemote: z.number().int().nonnegative(),
      uploads: z.number().int().nonnegative(),
      downloads: z.number().int().nonnegative(),
      conflicts: z.number().int().nonnegative(),
      remoteDeletes: z.number().int().nonnegative(),
      localRecycles: z.number().int().nonnegative(),
      capabilities: syncCapabilitiesSchema,
    }),
    conflicts: z.array(z.strictObject({
      syncId: nonBlankString,
      conflictCopyPath: nonBlankString,
    })),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('sync.remote-libraries'),
    remoteLibraries: z.array(z.strictObject({
      libraryId: nonBlankString,
      displayName: nonBlankString,
      directoryName: nonBlankString,
      totalBytes: z.number().nonnegative().optional(),
      fileCount: z.number().int().nonnegative().optional(),
    })),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('sync.open-remote-library.preflight'),
    canceled: z.boolean(),
    selectedParentPath: z.string().optional(),
    targetDirectoryPath: z.string().optional(),
    targetNonEmpty: z.boolean().optional(),
    existingEntryCount: z.number().int().nonnegative().optional(),
    freeBytes: z.number().nonnegative().optional(),
    requiredBytes: z.number().nonnegative().optional(),
    insufficientSpace: z.boolean().optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('sync.open-remote-library.canceled'),
    libraryId: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('model.companions'),
    assetId: nonBlankString,
    companions: z.array(z.strictObject({
      relativeFilePath: portableRelativePathSchema,
      assetId: nonBlankString,
      revisionId: nonBlankString,
      extension: nonBlankString,
    })).max(1000),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('model.convert-fbx.done'),
    assetId: nonBlankString,
    // 'ready' carries the cached GLB artifact; 'failed' carries a typed
    // error code so the Renderer can route to the FBXLoader fallback.
    status: z.enum(['ready', 'failed']),
    glbArtifactId: nonBlankString.optional(),
    glbRelativePath: nonBlankString.optional(),
    errorCode: fbxConvertErrorCodeSchema.optional(),
    reason: nonBlankString.optional(),
    stats: fbxConversionStatsSchema.optional(),
    missingTextures: z.array(nonBlankString).optional(),
    warnings: z.array(nonBlankString).optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('model.materials.resolved'),
    assetId: nonBlankString,
    materials: resolvedModelMaterialsConfigSchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('model.texture-file.picked'),
    canceled: z.boolean(),
    token: nonBlankString.optional(),
    displayName: z.string().optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.custom-cover.file-dialog.result'),
    canceled: z.boolean(),
    asset: assetSummarySchema.optional(),
    artifactId: nonBlankString.optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('library.imported'),
    importId: nonBlankString,
    libraryId: nonBlankString,
    displayName: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('ai.config.got'),
    activeProfileId: z.string().regex(/^ai_[a-f0-9]{24}$/u).nullable(),
    profiles: z.array(z.strictObject({
      id: z.string().regex(/^ai_[a-f0-9]{24}$/u),
      name: nonBlankString.max(80),
      apiFormat: z.enum(['dashscope_native', 'openai_chat', 'openai_responses', 'anthropic', 'gemini_native']),
      model: nonBlankString.max(255),
      baseUrl: z.string().max(2048),
      hasCredential: z.boolean(),
    })).max(100),
    apiFormat: aiApiFormatResponseSchema.nullable(),
    model: nonBlankString.nullable(),
    /** Empty string means official default for the selected API format. */
    baseUrl: z.string().max(2048),
    hasKey: z.boolean(),
    enabledFields: aiEnabledFieldsResponseSchema,
    analysisSettings: aiAnalysisSettingsResponseSchema,
    languages: aiLanguagesResponseSchema,
    concurrencyLimit: z.number().int().min(1).max(32),
    maxAnalysisImageEdgePx: z.number().int().min(512).max(4096),
    reliabilitySettings: z.strictObject({
      requestTimeoutMs: z.number().int().min(15_000).max(600_000),
      maxAttempts: z.number().int().min(1).max(10),
      retryBaseDelayMs: z.number().int().min(100).max(60_000),
      retryMaxDelayMs: z.number().int().min(1_000).max(600_000),
      retryJitterRatio: z.number().min(0).max(0.5),
    }),
    autoAnalyzeEnabled: z.boolean(),
    disclaimerAccepted: z.boolean(),
    libraryBinding: libraryAiEffectiveResponseSchema.optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('ai.library-config.got'),
    libraryBinding: libraryAiEffectiveResponseSchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('ai.library-config.saved'),
    libraryBinding: libraryAiEffectiveResponseSchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('ai.content.got'),
    assetId: nonBlankString,
    description: z.string().nullable(),
    tags: z.array(nonBlankString),
    rating: z.number().int().min(1).max(5).nullable(),
    modelVersion: nonBlankString.nullable(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('ai.test-connection.result'),
    success: z.boolean(),
    errorKind: nonBlankString.optional(),
    reason: nonBlankString.optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('ai.list-models.result'),
    models: z.array(nonBlankString),
    errorKind: nonBlankString.optional(),
    reason: nonBlankString.optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('ai.search-plan.result'),
    plan: aiSearchPlanSchema,
    apiFormat: z.enum(['dashscope_native', 'openai_chat', 'openai_responses', 'anthropic', 'gemini_native']),
    model: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('ai.pending-assets'),
    assetIds: z.array(nonBlankString),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('embedding.models.listed'),
    models: z.array(z.strictObject({
      id: nonBlankString.max(255),
      name: nonBlankString.max(80),
      tier: z.enum(['Q4_K_XL', 'Q8_0', 'BF16']),
      profileKey: nonBlankString,
      modelDirectory: nonBlankString.max(1024),
      runtimePath: nonBlankString.max(1024),
      declaredChannels: z.array(z.enum(['text', 'image'])),
      verifiedChannels: z.array(z.enum(['text', 'image'])),
      isDefault: z.boolean(),
    })),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('embedding.model.saved'),
    id: nonBlankString.max(255),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('embedding.model.deleted'),
    id: nonBlankString.max(255),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('embedding.model.default-set'),
    id: nonBlankString.max(255),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('embedding.services.listed'),
    services: z.array(z.strictObject({
      id: z.string().regex(/^svc_[a-z0-9]{8,40}$/),
      name: nonBlankString.max(80),
      description: z.string().max(200),
      adapter: z.enum(EMBEDDING_HTTP_ADAPTERS),
      destination: z.enum(['loopback', 'lan', 'internet']),
      baseUrl: nonBlankString.max(300),
      modelName: nonBlankString.max(120),
      textStatus: z.enum(['unsupported', 'declared', 'verified', 'failed']),
      probeFailure: z.enum(['network', 'auth', 'format', 'dimensions', 'https']).nullable(),
      dimensions: z.number().int().positive().max(8192).nullable(),
      modalities: z.array(z.enum(['image', 'video', 'audio', 'text'])).min(1).max(4),
      maxImageEdgePx: z.number().int().min(SEMANTIC_IMAGE_EDGE_MIN).max(SEMANTIC_IMAGE_EDGE_MAX),
      maxImageBytes: z.number().int().min(SEMANTIC_IMAGE_BYTES_MIN).max(SEMANTIC_IMAGE_BYTES_MAX),
      grantedLibraryIds: z.array(nonBlankString.max(255)).max(100),
      hasCredential: z.boolean(),
      profileKey: z.string().nullable(),
    })),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('embedding.service.saved'),
    id: z.string().regex(/^svc_[a-z0-9]{8,40}$/),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('embedding.service.deleted'),
    id: z.string().regex(/^svc_[a-z0-9]{8,40}$/),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('embedding.service.probed'),
    id: z.string().regex(/^svc_[a-z0-9]{8,40}$/),
    textStatus: z.enum(['verified', 'failed']),
    dimensions: z.number().int().positive().nullable(),
    probeFailure: z.enum(['network', 'auth', 'format', 'dimensions', 'https']).nullable(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('embedding.service.granted'),
    id: z.string().regex(/^svc_[a-z0-9]{8,40}$/),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('embedding.binding'),
    libraryId: nonBlankString.max(255),
    selectionId: z.union([
      z.null(),
      z.string().regex(/^(?:embeddinggemma-2-(?:compact|balanced|quality)|svc_[a-z0-9]{8,40})$/),
    ]),
    enabled: z.boolean(),
    inherit: z.boolean(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('embedding.install.status'),
    runtimeInstalled: z.boolean(),
    runtimeDownloadable: z.boolean(),
    models: z.array(z.strictObject({
      modelId: z.enum(['embeddinggemma-2-compact', 'embeddinggemma-2-balanced', 'embeddinggemma-2-quality']),
      installed: z.boolean(),
    })),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('embedding.index.status'),
    phase: z.enum(['unavailable', 'starting', 'indexing', 'ready', 'failed']),
    done: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
    failedCount: z.number().int().nonnegative(),
    hold: z.literal('grant').optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('embedding.search'),
    phase: z.enum(['unavailable', 'starting', 'indexing', 'ready', 'failed']),
    done: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
    failedCount: z.number().int().nonnegative(),
    hold: z.literal('grant').optional(),
    cancelled: z.boolean().optional(),
    assetIds: z.array(nonBlankString).max(100_000),
    scores: z.array(z.strictObject({
      assetId: nonBlankString,
      score: z.number().finite(),
    })).max(100_000).optional(),
  }).superRefine((result, context) => {
    if (!result.scores) return;
    const rankedIds = new Set(result.assetIds);
    const seen = new Set<string>();
    result.scores.forEach(({ assetId }, index) => {
      if (!rankedIds.has(assetId) || seen.has(assetId)) {
        context.addIssue({
          code: "custom",
          path: ["scores", index, "assetId"],
          message: "Scores must identify unique ranked assets.",
        });
      }
      seen.add(assetId);
    });
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('embedding.similar'),
    phase: z.enum(['unavailable', 'starting', 'indexing', 'ready', 'failed']),
    done: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
    failedCount: z.number().int().nonnegative(),
    status: z.enum(['ready', 'preparing', 'failed', 'unsupported', 'unavailable']),
    hold: z.literal('grant').optional(),
    sourceAssetId: nonBlankString,
    assetIds: z.array(nonBlankString).max(100_000),
  }),
  ...assetOperationSuccessSchemas,
]);

export const rendererResultSchema = z.union([
  rendererSuccessResultSchema,
  z.strictObject({
    ok: z.literal(false),
    error: publicErrorSchema,
  }),
]);

export type RendererResult = z.infer<typeof rendererResultSchema>;

export function parseRendererResult(input: unknown): RendererResult {
  return rendererResultSchema.parse(input);
}

export const libraryLifecycleOperationSchema = z.enum([
  'create',
  'open',
  'import',
  'open-eagle',
  'open-billfish',
]);

export const rendererLifecycleEventSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('worker.recovering') }),
  z.strictObject({
    type: z.literal('worker.recovered'),
    libraryIds: z.array(nonBlankString),
    failedLibraryIds: z.array(nonBlankString),
  }),
  z.strictObject({ type: z.literal('worker.failed') }),
  z.strictObject({
    type: z.literal('library.opening'),
    operation: libraryLifecycleOperationSchema,
    source: z.enum(['mcp']).optional(),
  }),
  z.strictObject({
    type: z.literal('library.opened'),
    library: rendererLibrarySummarySchema,
    // Main-owned automation transitions must be distinguishable from the
    // ordinary renderer request response so App can sync an already-open UI
    // without double-loading normal open requests.
    source: z.enum(['mcp', 'replacement-restore']).optional(),
  }),
  z.strictObject({
    type: z.literal('library.open-failed'),
    operation: libraryLifecycleOperationSchema,
    error: publicErrorSchema,
  }),
  z.strictObject({
    type: z.literal('library.closed'),
    libraryId: nonBlankString,
    source: z.enum(['mcp']).optional(),
  }),
]);

export type RendererLifecycleEvent = z.infer<typeof rendererLifecycleEventSchema>;

export function parseRendererLifecycleEvent(input: unknown): RendererLifecycleEvent {
  return rendererLifecycleEventSchema.parse(input);
}
