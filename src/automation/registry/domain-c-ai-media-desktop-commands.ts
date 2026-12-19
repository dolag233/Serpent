import {
  z,
} from 'zod';
import {
  filterClauseSchema,
  searchScopeSchema,
  sortDefinitionSchema,
} from '../../shared/asset-types';
import type {
  WorkerCommand,
} from '../../shared/protocol/requests';
import {
  aiJobSchema,
  historyStatusSchema,
  type WorkerResult,
} from '../../shared/protocol/responses';
import {
  pluginWidgetDialogWidthSchema,
  pluginWidgetNodeSchema,
} from '../../shared/plugin-widget-ir';
import {
  DESKTOP_SELECTION_MAX_PAGE_SIZE,
  desktopUserSelectionSchema,
  desktopUserStateSchema,
  pluginOpenViewLocationSchema,
} from '../../shared/desktop-user-state';
import {
  AUTOMATION_API_VERSION,
  AUTOMATION_MAX_PAGE_SIZE,
  nonBlankString,
  noInputSchema,
  paginatedInputSchema,
  paginatedResultSchema,
  pageFromCompleteList,
  allReadSources,
  allInteractiveSources,
  type AutomationApprovalPolicy,
  type AutomationAtomicity,
  type AutomationCapability,
  type AutomationFileOperationPlanProof,
  type AutomationHistoryDescriptor,
  type AutomationImpact,
  type AutomationLibraryContext,
  type AutomationMcpMetadata,
  type AutomationSource,
  type UntypedAutomationCommandDescriptor,
  historyStatusWorkerResultSchema,
  historyUndoneWorkerResultSchema,
  historyRedoneWorkerResultSchema,
  automationAssetSummarySchema,
  assetAiContentWorkerResultSchema,
  mediaJobsWorkerResultSchema,
  mediaJobsCancelWorkerResultSchema,
  mediaThumbnailArtifactWorkerResultSchema,
  aiEnqueueWorkerResultSchema,
  mediaJobsAutomationResultSchema,
  libraryClosedWorkerResultSchema,
} from './capabilities-and-helpers';

export const DERIVATIVE_READ_MAX_EDGE_PX = 2048 as const;
export const DERIVATIVE_READ_MAX_BYTES = 4 * 1024 * 1024;

export const semanticRankedAssetItemSchema = z.strictObject({
  asset: automationAssetSummarySchema,
  score: z.number().finite(),
  rank: z.number().int().positive(),
});

const aiFieldNameSchema = z.enum(['description', 'rating', 'tags']);

const assetAiContentSetWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('ai.content.set'),
  assetId: nonBlankString,
  description: z.string().nullable(),
  tags: z.array(nonBlankString),
  rating: z.number().int().min(1).max(5).nullable(),
  modelVersion: nonBlankString.nullable(),
  historyEntryId: nonBlankString.optional(),
});

const aiContentClearedWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('ai.content.cleared'),
  libraryId: nonBlankString,
  clearedCount: z.number().int().nonnegative(),
  affectedAssetIds: z.array(nonBlankString),
});

const domainCAiJobsWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('ai.jobs.status'),
  libraryId: nonBlankString,
  queued: z.number().int().nonnegative().default(0),
  running: z.number().int().nonnegative().default(0),
  succeeded: z.number().int().nonnegative().default(0),
  failed: z.number().int().nonnegative().default(0),
  paused: z.number().int().nonnegative().default(0),
  cancelled: z.number().int().nonnegative().default(0),
  queuePaused: z.boolean().optional(),
  jobs: z.array(aiJobSchema),
});

const aiJobsPausedWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('ai.jobs.paused'),
  libraryId: nonBlankString,
  pausedCount: z.number().int().nonnegative(),
});

const aiJobsResumedWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('ai.jobs.resumed'),
  libraryId: nonBlankString,
  resumedCount: z.number().int().nonnegative(),
});

const aiJobsCancelledWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('ai.jobs.cancelled'),
  libraryId: nonBlankString,
  cancelledCount: z.number().int().nonnegative(),
});

const aiJobsRetriedWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('ai.jobs.retried'),
  libraryId: nonBlankString,
  retriedCount: z.number().int().nonnegative(),
});

const mediaJobsPausedWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('media.jobs.paused'),
  libraryId: nonBlankString,
  pausedCount: z.number().int().nonnegative(),
});

const mediaJobsResumedWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('media.jobs.resumed'),
  libraryId: nonBlankString,
  resumedCount: z.number().int().nonnegative(),
});

const mediaJobsRetriedWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('media.jobs.retried'),
  libraryId: nonBlankString,
  retriedCount: z.number().int().nonnegative(),
});

const mediaRetryArtifactWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('media.retry-artifact.queued'),
  assetId: nonBlankString,
  kind: z.enum(['thumbnail', 'webm_proxy', 'audio_proxy']),
});

const domainCMediaPreviewArtifactSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('media.preview-artifact'),
  assetId: nonBlankString,
  mediaType: z.enum(['image', 'video', 'audio', 'text', 'model', 'document', 'font', 'webpage', 'other']),
  status: z.enum(['ready', 'pending', 'failed', 'missing']),
  kind: z.enum(['thumbnail', 'webm_proxy', 'audio_proxy']),
  artifactId: nonBlankString.optional(),
  posterArtifactId: nonBlankString.optional(),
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
});

const semanticIndexPhaseSchema = z.enum([
  'starting',
  'indexing',
  'ready',
  'failed',
  'unavailable',
]);

export const domainCCommandInputSchemas = {
  'desktop.state.get': noInputSchema,
  'desktop.selection.get': z.strictObject({
    offset: z.number().int().nonnegative().optional(),
    limit: z.number().int().min(1).max(DESKTOP_SELECTION_MAX_PAGE_SIZE).optional(),
  }),
  'desktop.navigate': z.strictObject({
    openInNewTab: z.boolean().optional(),
    tabId: nonBlankString.max(255).optional(),
    title: z.string().min(1).max(160).optional(),
    scope: searchScopeSchema.nullable().optional(),
    searchText: z.string().max(500).optional(),
    filters: z.array(filterClauseSchema).max(16).nullable().optional(),
    sort: sortDefinitionSchema.nullable().optional(),
  }),
  'desktop.selection.set': z.strictObject({
    assetIds: z.array(nonBlankString).max(10_000),
    folderIds: z.array(nonBlankString).max(1_000).optional(),
    scrollIntoView: z.boolean().default(false),
  }),
  'desktop.open-viewer': z.strictObject({
    assetId: nonBlankString,
  }),
  'execution.status': z.strictObject({
    executionId: nonBlankString.optional(),
  }),
  'history.status': noInputSchema,
  'history.undo': z.strictObject({ expectedHistoryEntryId: nonBlankString }),
  'history.redo': z.strictObject({ expectedHistoryEntryId: nonBlankString }),
  'ui.notify': z.strictObject({
    severity: z.enum(['info', 'warning', 'error']),
    message: z.string().min(1).max(500),
    // Serpent review: the accepted stateless design keeps ui.notify strictly
    // non-blocking — the old dialog mode (blocking error window) was removed.
    mode: z.literal('toast').default('toast'),
    title: z.string().min(1).max(120).optional(),
  }),
  'ui.dialog': z.union([
    z.strictObject({
      dialogId: nonBlankString,
      /** Opaque JSON payload delivered to the dialog iframe after mount. */
      payload: z.unknown().optional(),
    }),
    z.strictObject({
      sessionId: z.string().uuid(),
      title: nonBlankString.max(160),
      submitLabel: z.string().min(1).max(64).optional(),
      width: pluginWidgetDialogWidthSchema.optional(),
      tree: pluginWidgetNodeSchema,
    }),
  ]),
  'ui.widget-patch': z.strictObject({
    sessionId: z.string().uuid(),
    tree: pluginWidgetNodeSchema,
  }),
  'ui.reveal-asset': z.strictObject({
    assetId: nonBlankString,
    openViewer: z.boolean().default(false),
  }),
  'ui.open-view': z.strictObject({
    viewId: nonBlankString,
    location: pluginOpenViewLocationSchema.optional(),
  }),
  'ui.pick-files': z.strictObject({
    title: z.string().min(1).max(160).optional(),
    multiSelections: z.boolean().optional(),
    directory: z.boolean().optional(),
    filters: z.array(z.strictObject({
      name: z.string().min(1).max(120),
      extensions: z.array(z.string().min(1).max(32)).min(1).max(64),
    })).max(32).optional(),
  }),
  'clipboard.read-assets': z.strictObject({}),
  'clipboard.write-asset-image': z.strictObject({
    assetId: nonBlankString,
    source: z.enum(['original', 'preview', 'thumbnail']).default('original'),
    maxEdgePx: z.number().int().min(64).max(8192).optional(),
  }),
  'media.binaries.get': z.strictObject({}),
  'asset.semantic-search': paginatedInputSchema({
    query: nonBlankString.max(1_000),
    mode: z.enum(['semantic', 'hybrid']).default('hybrid'),
    scope: searchScopeSchema.nullable().optional(),
    filters: z.array(filterClauseSchema).max(16).nullable().optional(),
    topK: z.number().int().min(1).max(AUTOMATION_MAX_PAGE_SIZE).default(50),
    minScore: z.number().finite().min(-1).max(1).optional(),
  }),
  'asset.find-similar': paginatedInputSchema({
    assetId: nonBlankString,
    scope: searchScopeSchema.nullable().optional(),
    filters: z.array(filterClauseSchema).max(16).nullable().optional(),
    topK: z.number().int().min(1).max(AUTOMATION_MAX_PAGE_SIZE).default(30),
    minScore: z.number().finite().min(-1).max(1).optional(),
  }),
  'asset.derivative.read': z.strictObject({
    assetId: nonBlankString,
    kind: z.enum(['thumbnail', 'preview', 'video_poster', 'contact_sheet']).default('thumbnail'),
    maxEdgePx: z.number().int().min(64).max(DERIVATIVE_READ_MAX_EDGE_PX).default(1024),
    format: z.enum(['webp', 'jpeg', 'png']).default('webp'),
    quality: z.number().int().min(1).max(100).default(82),
    exrPlane: nonBlankString.max(120).optional(),
    colorSpace: nonBlankString.max(120).optional(),
    generateIfMissing: z.boolean().default(true),
  }),
  'asset.ai-content.get': z.strictObject({ assetId: nonBlankString }),
  'asset.ai-content.set': z.strictObject({
    assetId: nonBlankString,
    description: z.string().max(20_000).nullable().optional(),
    tags: z.array(nonBlankString.max(255)).max(200).optional(),
    rating: z.number().int().min(1).max(5).nullable().optional(),
    modelVersion: nonBlankString.max(255).optional(),
  }).refine(
    (value) => value.description !== undefined || value.tags !== undefined || value.rating !== undefined,
    { message: 'Provide at least one AI layer field (description, tags, or rating).' },
  ),
  'asset.ai-content.clear': z.strictObject({
    assetIds: z.array(nonBlankString).min(1).max(1_000).optional(),
    folderId: nonBlankString.optional(),
    fields: z.array(aiFieldNameSchema).min(1).max(3).optional(),
  }).refine(
    (value) => (value.assetIds !== undefined) !== (value.folderId !== undefined),
    { message: 'Provide either assetIds or folderId (not both and not neither).' },
  ),
  'ai.clear-library-content': z.strictObject({
    fields: z.array(aiFieldNameSchema).min(1).max(3).optional(),
  }),
  'asset.thumbnail.get': z.strictObject({ assetId: nonBlankString }),
  'asset.preview.get': z.strictObject({
    assetId: nonBlankString,
    intent: z.enum(['viewer', 'hover']).optional(),
    exrPlane: z.number().int().min(0).max(255).optional(),
    colorSpace: nonBlankString.max(120).optional(),
  }),
  'media.jobs.list': paginatedInputSchema({}),
  'media.jobs.pause': z.strictObject({
    jobIds: z.array(nonBlankString).min(1).max(10_000).optional(),
  }),
  'media.jobs.resume': z.strictObject({
    jobIds: z.array(nonBlankString).min(1).max(10_000).optional(),
  }),
  'media.jobs.cancel': z.strictObject({
    jobIds: z.array(nonBlankString).min(1).max(10_000).optional(),
  }),
  'media.jobs.retry': z.strictObject({
    jobIds: z.array(nonBlankString).min(1).max(10_000),
  }),
  'media.retry-artifact': z.strictObject({
    assetId: nonBlankString,
    kind: z.enum(['thumbnail', 'webm_proxy', 'audio_proxy']),
  }),
  'ai.jobs.status': paginatedInputSchema({
    jobIds: z.array(nonBlankString).min(1).max(10_000).optional(),
  }),
  'ai.jobs.pause': z.strictObject({
    jobIds: z.array(nonBlankString).min(1).max(10_000).optional(),
  }),
  'ai.jobs.resume': z.strictObject({
    jobIds: z.array(nonBlankString).min(1).max(10_000).optional(),
  }),
  'ai.jobs.cancel': z.strictObject({
    jobIds: z.array(nonBlankString).min(1).max(10_000).optional(),
  }),
  'ai.jobs.retry': z.strictObject({
    jobIds: z.array(nonBlankString).min(1).max(10_000),
  }),
  'ai.enqueue': z.strictObject({
    assetIds: z.array(nonBlankString).min(1).max(10_000).optional(),
    folderId: nonBlankString.optional(),
    resumePaused: z.boolean().optional(),
    forceExisting: z.boolean().optional(),
  }),
  'semantic.index.status': z.strictObject({
    run: z.boolean().default(false),
  }),
  'semantic.index.pause': noInputSchema,
  'semantic.index.rebuild': noInputSchema,
  'library.export-cancel': z.strictObject({
    exportId: nonBlankString,
  }),
} as const;

export const domainCCommandResultSchemas = {
  'execution.status': z.strictObject({
    executionId: nonBlankString,
    status: z.enum([
      'created',
      'validating',
      'awaiting-authorization',
      'running',
      'awaiting-approval',
      'succeeded',
      'partially-succeeded',
      'failed',
      'cancelled',
      'timed-out',
    ]),
    commandCount: z.number().int().nonnegative(),
    succeededCommandCount: z.number().int().nonnegative(),
    failedCommandCount: z.number().int().nonnegative(),
    lastCommandId: nonBlankString.nullable(),
    failureCode: z.string().nullable(),
    deadlineAt: z.string().datetime(),
    createdAt: z.string().datetime(),
    finishedAt: z.string().datetime().nullable(),
    summary: z.strictObject({
      created: z.number().int().nonnegative().optional(),
      updated: z.number().int().nonnegative().optional(),
      succeeded: z.number().int().nonnegative().optional(),
      failed: z.number().int().nonnegative().optional(),
      skipped: z.number().int().nonnegative().optional(),
      jobs: z.number().int().nonnegative().optional(),
    }).nullable(),
  }),
  'history.status': historyStatusSchema,
  'history.undo': z.strictObject({
    historyEntryId: nonBlankString,
    affectedCount: z.number().int().nonnegative(),
    status: historyStatusSchema,
  }),
  'history.redo': z.strictObject({
    historyEntryId: nonBlankString,
    affectedCount: z.number().int().nonnegative(),
    status: historyStatusSchema,
  }),
  'desktop.state.get': desktopUserStateSchema,
  'desktop.selection.get': desktopUserSelectionSchema,
  'desktop.navigate': z.strictObject({
    navigated: z.literal(true),
    openedInNewTab: z.boolean(),
    tabId: nonBlankString.max(255).nullable().optional(),
  }),
  'desktop.selection.set': z.strictObject({
    updated: z.literal(true),
    selectedAssetCount: z.number().int().nonnegative(),
    selectedFolderCount: z.number().int().nonnegative(),
  }),
  'desktop.open-viewer': z.strictObject({
    opened: z.literal(true),
    assetId: nonBlankString,
  }),
  'ui.notify': z.strictObject({
    shown: z.literal(true),
    mode: z.literal('toast'),
    severity: z.enum(['info', 'warning', 'error']),
  }),
  'ui.dialog': z.strictObject({
    result: z.unknown().nullable(),
  }),
  'ui.widget-patch': z.strictObject({
    patched: z.literal(true),
  }),
  'ui.reveal-asset': z.strictObject({
    revealed: z.literal(true),
  }),
  'ui.open-view': z.strictObject({
    opened: z.literal(true),
    location: pluginOpenViewLocationSchema.optional(),
  }),
  'ui.pick-files': z.strictObject({
    cancelled: z.boolean(),
    filePaths: z.array(z.string()),
  }),
  'clipboard.read-assets': z.strictObject({
    libraryId: nonBlankString,
    assets: z.array(automationAssetSummarySchema).max(10_000),
    externalFilePaths: z.array(z.string()).max(10_000).optional(),
  }),
  'clipboard.write-asset-image': z.strictObject({
    copied: z.literal(true),
    assetId: nonBlankString,
    sourceUsed: z.enum(['original', 'preview', 'thumbnail']),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
  }),
  'media.binaries.get': z.strictObject({
    ffmpegPath: nonBlankString,
    ffprobePath: nonBlankString,
  }),
  'asset.semantic-search': paginatedResultSchema(semanticRankedAssetItemSchema).extend({
    modelId: nonBlankString,
    mode: z.enum(['semantic', 'hybrid']),
    indexPhase: semanticIndexPhaseSchema.optional(),
  }),
  'asset.find-similar': paginatedResultSchema(semanticRankedAssetItemSchema).extend({
    sourceAssetId: nonBlankString,
    modelId: nonBlankString,
    status: z.enum(['ready', 'preparing', 'failed', 'unsupported', 'unavailable']).optional(),
  }),
  'asset.derivative.read': z.strictObject({
    assetId: nonBlankString,
    kind: z.enum(['thumbnail', 'preview', 'video_poster', 'contact_sheet']),
    mimeType: z.enum(['image/webp', 'image/jpeg', 'image/png']),
    width: z.number().int().positive().max(DERIVATIVE_READ_MAX_EDGE_PX),
    height: z.number().int().positive().max(DERIVATIVE_READ_MAX_EDGE_PX),
    byteLength: z.number().int().positive().max(DERIVATIVE_READ_MAX_BYTES),
    dataBase64: nonBlankString,
  }),
  'asset.ai-content.get': assetAiContentWorkerResultSchema,
  'asset.ai-content.set': z.strictObject({
    assetId: nonBlankString,
    description: z.string().nullable(),
    tags: z.array(nonBlankString),
    rating: z.number().int().min(1).max(5).nullable(),
    modelVersion: nonBlankString.nullable(),
  }),
  'asset.ai-content.clear': z.strictObject({
    clearedCount: z.number().int().nonnegative(),
    affectedAssetIds: z.array(nonBlankString),
  }),
  'ai.clear-library-content': z.strictObject({
    clearedCount: z.number().int().nonnegative(),
    affectedAssetIds: z.array(nonBlankString),
  }),
  'asset.thumbnail.get': z.strictObject({
    artifactId: nonBlankString,
    width: z.number().int().positive().nullable(),
    height: z.number().int().positive().nullable(),
  }),
  'asset.preview.get': domainCMediaPreviewArtifactSchema,
  'media.jobs.list': mediaJobsAutomationResultSchema,
  'media.jobs.pause': z.strictObject({ pausedCount: z.number().int().nonnegative() }),
  'media.jobs.resume': z.strictObject({ resumedCount: z.number().int().nonnegative() }),
  'media.jobs.cancel': z.strictObject({ cancelledCount: z.number().int().nonnegative() }),
  'media.jobs.retry': z.strictObject({ retriedCount: z.number().int().nonnegative() }),
  'media.retry-artifact': z.strictObject({
    assetId: nonBlankString,
    kind: z.enum(['thumbnail', 'webm_proxy', 'audio_proxy']),
    queued: z.literal(true),
  }),
  'ai.jobs.status': paginatedResultSchema(aiJobSchema).extend({
    queuePaused: z.boolean(),
    queued: z.number().int().nonnegative(),
    running: z.number().int().nonnegative(),
    succeeded: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    paused: z.number().int().nonnegative(),
    cancelled: z.number().int().nonnegative(),
  }),
  'ai.jobs.pause': z.strictObject({ pausedCount: z.number().int().nonnegative() }),
  'ai.jobs.resume': z.strictObject({ resumedCount: z.number().int().nonnegative() }),
  'ai.jobs.cancel': z.strictObject({ cancelledCount: z.number().int().nonnegative() }),
  'ai.jobs.retry': z.strictObject({ retriedCount: z.number().int().nonnegative() }),
  'ai.enqueue': z.strictObject({
    enqueued: z.number().int().nonnegative(),
    jobIds: z.array(nonBlankString),
    alreadyPendingJobIds: z.array(nonBlankString),
    skippedAssetIds: z.array(nonBlankString),
  }),
  'semantic.index.status': z.strictObject({
    configured: z.boolean(),
    modelId: nonBlankString.nullable(),
    phase: semanticIndexPhaseSchema,
    done: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
    failedCount: z.number().int().nonnegative(),
    paused: z.boolean(),
    hold: z.string().optional(),
  }),
  'semantic.index.pause': z.strictObject({
    paused: z.boolean(),
    modelId: nonBlankString.nullable(),
  }),
  'semantic.index.rebuild': z.strictObject({
    rebuilding: z.boolean(),
    modelId: nonBlankString,
    phase: semanticIndexPhaseSchema,
    done: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
    failedCount: z.number().int().nonnegative(),
  }),
  'library.export-cancel': z.strictObject({
    exportId: nonBlankString,
    cancelled: z.literal(true),
  }),
} as const;

export type DomainCCommandId = keyof typeof domainCCommandInputSchemas;
export type DomainCCommandInput<Id extends DomainCCommandId> = z.infer<(typeof domainCCommandInputSchemas)[Id]>;
export type DomainCCommandResult<Id extends DomainCCommandId> = z.infer<(typeof domainCCommandResultSchemas)[Id]>;

interface DomainCCommandDescriptor<Id extends DomainCCommandId = DomainCCommandId> {
  commandId: Id;
  apiVersion: typeof AUTOMATION_API_VERSION;
  summary: string;
  deprecated: false;
  inputSchema: (typeof domainCCommandInputSchemas)[Id];
  resultSchema: (typeof domainCCommandResultSchemas)[Id];
  workerResultSchema: z.ZodType;
  requiredCapabilities: readonly AutomationCapability[];
  allowedSources: readonly AutomationSource[];
  impact: AutomationImpact;
  targetScope: 'library' | 'asset' | 'asset-set' | 'job-set';
  supportsBatch: boolean;
  supportsDryRun: boolean;
  supportsIdempotencyKey: boolean;
  supportsCancellation: boolean;
  supportsDetach: boolean;
  supportsUndo: boolean;
  history?: AutomationHistoryDescriptor;
  atomicity: AutomationAtomicity;
  approvalPolicy: AutomationApprovalPolicy;
  criticalOperation?: boolean;
  mcp: AutomationMcpMetadata;
  libraryContext?: AutomationLibraryContext;
  hostCapabilities?: readonly ('desktop-ui')[];
  toWorkerCommand(
    libraryId: string,
    input: DomainCCommandInput<Id>,
    plan?: AutomationFileOperationPlanProof,
  ): WorkerCommand;
  projectResult(
    result: WorkerResult,
    libraryId: string,
    input: DomainCCommandInput<Id>,
  ): DomainCCommandResult<Id> | undefined;
}

function defineWriteDescriptor<Id extends DomainCCommandId>(
  descriptor: DomainCCommandDescriptor<Id>,
): UntypedAutomationCommandDescriptor {
  return descriptor as unknown as UntypedAutomationCommandDescriptor;
}

function defineReadDescriptor<Id extends DomainCCommandId>(
  descriptor: Omit<
    DomainCCommandDescriptor<Id>,
    'apiVersion' | 'deprecated' | 'impact' | 'supportsDryRun' | 'supportsIdempotencyKey' | 'supportsCancellation' | 'supportsDetach' | 'supportsUndo' | 'atomicity' | 'approvalPolicy' | 'history'
  > & { supportsDetach?: boolean },
): UntypedAutomationCommandDescriptor {
  return {
    ...descriptor,
    apiVersion: AUTOMATION_API_VERSION,
    deprecated: false,
    impact: 'read',
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: descriptor.supportsDetach ?? false,
    supportsUndo: false,
    history: { policy: 'none' },
    atomicity: 'single-transaction',
    approvalPolicy: 'none',
  } as unknown as UntypedAutomationCommandDescriptor;
}

function mainHandledOnly(commandId: DomainCCommandId): () => never {
  return () => {
    throw new Error(`${commandId} is resolved by Main and does not dispatch to the Worker.`);
  };
}

export const domainCCommandDescriptors: readonly UntypedAutomationCommandDescriptor[] = [
  defineReadDescriptor({
    commandId: 'execution.status',
    summary: '读取当前自动化执行的状态与命令统计（不含路径）。',
    inputSchema: domainCCommandInputSchemas['execution.status'],
    resultSchema: domainCCommandResultSchemas['execution.status'],
    workerResultSchema: z.never(),
    requiredCapabilities: [],
    allowedSources: allReadSources,
    targetScope: 'library',
    supportsBatch: false,
    mcp: { public: true, toolName: 'serpent_execution_status', outputLimit: 1 },
    libraryContext: 'none',
    toWorkerCommand: mainHandledOnly('execution.status'),
    projectResult: () => undefined,
  }),
  defineReadDescriptor({
    commandId: 'history.status',
    summary: '读取当前资源库的撤回/重做栈顶状态；不返回路径或内部配方。',
    inputSchema: domainCCommandInputSchemas['history.status'],
    resultSchema: domainCCommandResultSchemas['history.status'],
    workerResultSchema: historyStatusWorkerResultSchema,
    requiredCapabilities: ['library.read'],
    allowedSources: allReadSources,
    targetScope: 'library',
    supportsBatch: false,
    mcp: { public: true, toolName: 'serpent_history_status', outputLimit: 1 },
    libraryContext: 'active',
    toWorkerCommand: (libraryId) => ({ type: 'history.status', libraryId }),
    projectResult: (result) => {
      const parsed = historyStatusWorkerResultSchema.safeParse(result);
      return parsed.success ? parsed.data.status : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'history.undo',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '撤回当前资源库指定的栈顶历史条目；必须显式提供 historyEntryId。',
    deprecated: false,
    inputSchema: domainCCommandInputSchemas['history.undo'],
    resultSchema: domainCCommandResultSchemas['history.undo'],
    workerResultSchema: historyUndoneWorkerResultSchema,
    requiredCapabilities: ['library.read', 'history.write'],
    allowedSources: allInteractiveSources,
    impact: 'file-write',
    targetScope: 'library',
    supportsBatch: false,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: false,
    supportsUndo: false,
    history: { policy: 'none' },
    atomicity: 'recoverable-file-operation',
    approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_history_undo', outputLimit: 1 },
    libraryContext: 'active',
    toWorkerCommand: (libraryId, input: DomainCCommandInput<'history.undo'>) => ({
      type: 'history.undo', libraryId, expectedHistoryEntryId: input.expectedHistoryEntryId,
    }),
    projectResult: (result) => {
      const parsed = historyUndoneWorkerResultSchema.safeParse(result);
      return parsed.success
        ? { historyEntryId: parsed.data.historyEntryId, affectedCount: parsed.data.affectedCount, status: parsed.data.status }
        : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'history.redo',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '重做当前资源库指定的栈顶历史条目；必须显式提供 historyEntryId。',
    deprecated: false,
    inputSchema: domainCCommandInputSchemas['history.redo'],
    resultSchema: domainCCommandResultSchemas['history.redo'],
    workerResultSchema: historyRedoneWorkerResultSchema,
    requiredCapabilities: ['library.read', 'history.write'],
    allowedSources: allInteractiveSources,
    impact: 'file-write',
    targetScope: 'library',
    supportsBatch: false,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: false,
    supportsUndo: false,
    history: { policy: 'none' },
    atomicity: 'recoverable-file-operation',
    approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_history_redo', outputLimit: 1 },
    libraryContext: 'active',
    toWorkerCommand: (libraryId, input: DomainCCommandInput<'history.redo'>) => ({
      type: 'history.redo', libraryId, expectedHistoryEntryId: input.expectedHistoryEntryId,
    }),
    projectResult: (result) => {
      const parsed = historyRedoneWorkerResultSchema.safeParse(result);
      return parsed.success
        ? { historyEntryId: parsed.data.historyEntryId, affectedCount: parsed.data.affectedCount, status: parsed.data.status }
        : undefined;
    },
  }),
  defineReadDescriptor({
    commandId: 'desktop.state.get',
    summary: '读取当前桌面端用户状态（已打开库、标签页、当前视图/文件夹/合集、结构化过滤与排序、布局、选中资产与查看器状态；不含磁盘绝对路径）。',
    inputSchema: domainCCommandInputSchemas['desktop.state.get'],
    resultSchema: domainCCommandResultSchemas['desktop.state.get'],
    workerResultSchema: z.never(),
    requiredCapabilities: [],
    allowedSources: allInteractiveSources,
    targetScope: 'library',
    supportsBatch: false,
    mcp: { public: true, toolName: 'serpent_desktop_state_get', outputLimit: 1 },
    libraryContext: 'none',
    toWorkerCommand: mainHandledOnly('desktop.state.get'),
    projectResult: () => undefined,
  }),
  defineReadDescriptor({
    commandId: 'desktop.selection.get',
    summary: '读取当前桌面端选中的资产与文件夹（支持 offset/limit 分页读取超过 500 项的大选区）。',
    inputSchema: domainCCommandInputSchemas['desktop.selection.get'],
    resultSchema: domainCCommandResultSchemas['desktop.selection.get'],
    workerResultSchema: z.never(),
    requiredCapabilities: [],
    allowedSources: allInteractiveSources,
    targetScope: 'library',
    supportsBatch: false,
    mcp: { public: true, toolName: 'serpent_desktop_selection_get', outputLimit: 1 },
    libraryContext: 'none',
    toWorkerCommand: mainHandledOnly('desktop.selection.get'),
    projectResult: () => undefined,
  }),
  defineReadDescriptor({
    commandId: 'desktop.navigate',
    summary: '非阻塞地控制桌面端浏览范围、搜索词、过滤条件与排序（MCP 默认在新标签页打开，避免打断当前浏览标签）。',
    inputSchema: domainCCommandInputSchemas['desktop.navigate'],
    resultSchema: domainCCommandResultSchemas['desktop.navigate'],
    workerResultSchema: z.never(),
    requiredCapabilities: ['ui.workspace'],
    allowedSources: allInteractiveSources,
    targetScope: 'library',
    supportsBatch: false,
    hostCapabilities: ['desktop-ui'],
    mcp: { public: true, toolName: 'serpent_desktop_navigate', outputLimit: 1 },
    libraryContext: 'active',
    toWorkerCommand: mainHandledOnly('desktop.navigate'),
    projectResult: () => undefined,
  }),
  defineReadDescriptor({
    commandId: 'desktop.selection.set',
    summary: '非阻塞地设置桌面端当前资产与文件夹选中项，并可选滚动定位到选区。',
    inputSchema: domainCCommandInputSchemas['desktop.selection.set'],
    resultSchema: domainCCommandResultSchemas['desktop.selection.set'],
    workerResultSchema: z.never(),
    requiredCapabilities: ['ui.workspace'],
    allowedSources: allInteractiveSources,
    targetScope: 'asset-set',
    supportsBatch: true,
    hostCapabilities: ['desktop-ui'],
    mcp: { public: true, toolName: 'serpent_desktop_selection_set', outputLimit: 1 },
    libraryContext: 'active',
    toWorkerCommand: mainHandledOnly('desktop.selection.set'),
    projectResult: () => undefined,
  }),
  defineReadDescriptor({
    commandId: 'desktop.open-viewer',
    summary: '在桌面端查看器中非阻塞打开指定资产。',
    inputSchema: domainCCommandInputSchemas['desktop.open-viewer'],
    resultSchema: domainCCommandResultSchemas['desktop.open-viewer'],
    workerResultSchema: z.never(),
    requiredCapabilities: ['ui.workspace'],
    allowedSources: allInteractiveSources,
    targetScope: 'asset',
    supportsBatch: false,
    hostCapabilities: ['desktop-ui'],
    mcp: { public: true, toolName: 'serpent_desktop_open_viewer', outputLimit: 1 },
    libraryContext: 'active',
    toWorkerCommand: mainHandledOnly('desktop.open-viewer'),
    projectResult: () => undefined,
  }),
  defineReadDescriptor({
    commandId: 'ui.notify',
    summary: '向桌面用户显示非阻塞 info/warning/error 提示条（冷静文案，不含绝对路径）。',
    inputSchema: domainCCommandInputSchemas['ui.notify'],
    resultSchema: domainCCommandResultSchemas['ui.notify'],
    workerResultSchema: z.never(),
    requiredCapabilities: ['ui.notify'],
    allowedSources: allInteractiveSources,
    targetScope: 'library',
    supportsBatch: false,
    mcp: { public: true, toolName: 'serpent_ui_notify', outputLimit: 1 },
    libraryContext: 'none',
    toWorkerCommand: mainHandledOnly('ui.notify'),
    projectResult: () => undefined,
  }),
  defineReadDescriptor({
    commandId: 'ui.dialog',
    summary: '打开插件模态对话框（Host widget 树或 Manifest iframe），并等待用户提交的 JSON 结果（取消时返回 null）。',
    inputSchema: domainCCommandInputSchemas['ui.dialog'],
    resultSchema: domainCCommandResultSchemas['ui.dialog'],
    workerResultSchema: z.never(),
    requiredCapabilities: ['ui.dialogs'],
    allowedSources: ['plugin'] as const,
    targetScope: 'library',
    supportsBatch: false,
    mcp: { public: false, toolName: 'serpent_ui_dialog', outputLimit: 1 },
    libraryContext: 'none',
    toWorkerCommand: mainHandledOnly('ui.dialog'),
    projectResult: () => undefined,
  }),
  defineReadDescriptor({
    commandId: 'ui.widget-patch',
    summary: '在已打开的插件 widget 对话框会话中替换控件树。',
    inputSchema: domainCCommandInputSchemas['ui.widget-patch'],
    resultSchema: domainCCommandResultSchemas['ui.widget-patch'],
    workerResultSchema: z.never(),
    requiredCapabilities: ['ui.dialogs'],
    allowedSources: ['plugin'] as const,
    targetScope: 'library',
    supportsBatch: false,
    mcp: { public: false, toolName: 'serpent_ui_widget_patch', outputLimit: 1 },
    libraryContext: 'none',
    toWorkerCommand: mainHandledOnly('ui.widget-patch'),
    projectResult: () => undefined,
  }),
  defineReadDescriptor({
    commandId: 'ui.reveal-asset',
    summary: '在 Serpent 桌面定位选中资产并可选打开查看器。',
    inputSchema: domainCCommandInputSchemas['ui.reveal-asset'],
    resultSchema: domainCCommandResultSchemas['ui.reveal-asset'],
    workerResultSchema: z.never(),
    requiredCapabilities: ['library.read', 'asset.read', 'ui.workspace'],
    allowedSources: ['plugin'] as const,
    targetScope: 'asset',
    supportsBatch: false,
    mcp: { public: false, toolName: 'serpent_ui_reveal_asset', outputLimit: 1 },
    libraryContext: 'active',
    toWorkerCommand: mainHandledOnly('ui.reveal-asset'),
    projectResult: () => undefined,
  }),
  defineReadDescriptor({
    commandId: 'ui.open-view',
    summary: '在 Serpent 桌面打开指定的插件视图（支持 left-sidebar、inspector、bottom-panel、modal 等全部插件视图位置）。',
    inputSchema: domainCCommandInputSchemas['ui.open-view'],
    resultSchema: domainCCommandResultSchemas['ui.open-view'],
    workerResultSchema: z.never(),
    requiredCapabilities: ['ui.workspace'],
    allowedSources: ['plugin'] as const,
    targetScope: 'library',
    supportsBatch: false,
    mcp: { public: false, toolName: 'serpent_ui_open_view', outputLimit: 1 },
    libraryContext: 'none',
    toWorkerCommand: mainHandledOnly('ui.open-view'),
    projectResult: () => undefined,
  }),
  defineReadDescriptor({
    commandId: 'ui.pick-files',
    summary: '打开系统文件或目录选择框并返回用户选择的本地路径。',
    inputSchema: domainCCommandInputSchemas['ui.pick-files'],
    resultSchema: domainCCommandResultSchemas['ui.pick-files'],
    workerResultSchema: z.never(),
    requiredCapabilities: ['ui.dialogs'],
    allowedSources: ['plugin'] as const,
    targetScope: 'library',
    supportsBatch: false,
    mcp: { public: false, toolName: 'serpent_ui_pick_files', outputLimit: 1 },
    libraryContext: 'none',
    toWorkerCommand: mainHandledOnly('ui.pick-files'),
    projectResult: () => undefined,
  }),
  defineReadDescriptor({
    commandId: 'clipboard.read-assets',
    summary: '读取当前系统剪贴板内属于当前已打开资源库的资产摘要列表。',
    inputSchema: domainCCommandInputSchemas['clipboard.read-assets'],
    resultSchema: domainCCommandResultSchemas['clipboard.read-assets'],
    workerResultSchema: z.never(),
    requiredCapabilities: ['library.read', 'asset.read', 'clipboard.read'],
    allowedSources: ['plugin'] as const,
    targetScope: 'library',
    supportsBatch: false,
    mcp: { public: false, toolName: 'serpent_clipboard_read_assets', outputLimit: 1 },
    libraryContext: 'active',
    toWorkerCommand: mainHandledOnly('clipboard.read-assets'),
    projectResult: () => undefined,
  }),
  defineWriteDescriptor({
    commandId: 'clipboard.write-asset-image',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '将指定资产的原图、预览图或缩略图光栅像素复制到操作系统剪贴板（不暴露本地路径）。',
    deprecated: false,
    inputSchema: domainCCommandInputSchemas['clipboard.write-asset-image'],
    resultSchema: domainCCommandResultSchemas['clipboard.write-asset-image'],
    workerResultSchema: z.never(),
    requiredCapabilities: ['clipboard.write', 'content.read'],
    allowedSources: allInteractiveSources,
    impact: 'external-effect',
    targetScope: 'asset',
    supportsBatch: false,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: false,
    supportsUndo: false,
    history: { policy: 'none' },
    atomicity: 'best-effort',
    approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_clipboard_write_asset_image', outputLimit: 1 },
    libraryContext: 'active',
    toWorkerCommand: mainHandledOnly('clipboard.write-asset-image'),
    projectResult: () => undefined,
  }),
  defineReadDescriptor({
    commandId: 'media.binaries.get',
    summary: '获取宿主解析的 FFmpeg/ffprobe 可执行文件路径（env 覆盖 > 捆绑资源 > PATH）。',
    inputSchema: domainCCommandInputSchemas['media.binaries.get'],
    resultSchema: domainCCommandResultSchemas['media.binaries.get'],
    workerResultSchema: z.never(),
    requiredCapabilities: ['media.binaries'],
    allowedSources: allInteractiveSources,
    targetScope: 'library',
    supportsBatch: false,
    mcp: { public: false, toolName: 'serpent_media_binaries_get', outputLimit: 1 },
    libraryContext: 'none',
    toWorkerCommand: mainHandledOnly('media.binaries.get'),
    projectResult: () => undefined,
  }),
  defineReadDescriptor({
    commandId: 'asset.semantic-search',
    summary: '使用自然语言对资源库执行语义搜索或关键词+语义混合搜索（支持范围与结构化过滤，返回资产摘要、相关性得分与排名）。',
    inputSchema: domainCCommandInputSchemas['asset.semantic-search'],
    resultSchema: domainCCommandResultSchemas['asset.semantic-search'],
    workerResultSchema: z.never(),
    requiredCapabilities: ['asset.read'],
    allowedSources: allReadSources,
    targetScope: 'library',
    supportsBatch: false,
    mcp: { public: true, toolName: 'serpent_asset_semantic_search', outputLimit: AUTOMATION_MAX_PAGE_SIZE },
    libraryContext: 'active',
    toWorkerCommand: mainHandledOnly('asset.semantic-search'),
    projectResult: () => undefined,
  }),
  defineReadDescriptor({
    commandId: 'asset.find-similar',
    summary: '基于向量索引查找与指定资产视觉或语义最相似的资产列表（支持范围与过滤条件，自动排除自身）。',
    inputSchema: domainCCommandInputSchemas['asset.find-similar'],
    resultSchema: domainCCommandResultSchemas['asset.find-similar'],
    workerResultSchema: z.never(),
    requiredCapabilities: ['asset.read'],
    allowedSources: allReadSources,
    targetScope: 'asset',
    supportsBatch: false,
    mcp: { public: true, toolName: 'serpent_asset_find_similar', outputLimit: AUTOMATION_MAX_PAGE_SIZE },
    libraryContext: 'active',
    toWorkerCommand: mainHandledOnly('asset.find-similar'),
    projectResult: () => undefined,
  }),
  defineReadDescriptor({
    commandId: 'asset.derivative.read',
    summary: '读取资产的已渲染光栅派生图像（thumbnail、preview、video_poster、contact_sheet），支持缩放与格式编码，不泄露磁盘路径；MCP 下同时附带原生多模态图像内容块。',
    inputSchema: domainCCommandInputSchemas['asset.derivative.read'],
    resultSchema: domainCCommandResultSchemas['asset.derivative.read'],
    workerResultSchema: z.never(),
    requiredCapabilities: ['content.read'],
    allowedSources: allReadSources,
    targetScope: 'asset',
    supportsBatch: false,
    mcp: { public: true, toolName: 'serpent_asset_derivative_read', outputLimit: 1 },
    libraryContext: 'active',
    toWorkerCommand: mainHandledOnly('asset.derivative.read'),
    projectResult: () => undefined,
  }),
  defineReadDescriptor({
    commandId: 'asset.thumbnail.get',
    summary: '读取资产缩略图派生物信息（不含磁盘路径）。',
    inputSchema: domainCCommandInputSchemas['asset.thumbnail.get'],
    resultSchema: domainCCommandResultSchemas['asset.thumbnail.get'],
    workerResultSchema: mediaThumbnailArtifactWorkerResultSchema,
    requiredCapabilities: ['library.read', 'asset.read', 'content.read'],
    allowedSources: allReadSources,
    targetScope: 'asset',
    supportsBatch: false,
    mcp: { public: true, toolName: 'serpent_asset_thumbnail_get', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainCCommandInput<'asset.thumbnail.get'>) => ({
      type: 'media.get-thumbnail-artifact',
      libraryId,
      assetId: input.assetId,
    }),
    projectResult: (result) => {
      const parsed = mediaThumbnailArtifactWorkerResultSchema.safeParse(result);
      return parsed.success
        ? { artifactId: parsed.data.artifactId, width: parsed.data.width, height: parsed.data.height }
        : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'asset.preview.get',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '读取资产预览/代理状态（不含磁盘路径）；必要时提交幂等的预览生成提示。',
    deprecated: false,
    inputSchema: domainCCommandInputSchemas['asset.preview.get'],
    resultSchema: domainCCommandResultSchemas['asset.preview.get'],
    workerResultSchema: domainCMediaPreviewArtifactSchema,
    requiredCapabilities: ['library.read', 'asset.read', 'content.read'],
    allowedSources: allInteractiveSources,
    impact: 'metadata-write',
    targetScope: 'asset',
    supportsBatch: false,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: true,
    supportsUndo: false,
    atomicity: 'best-effort',
    approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_asset_preview_get', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainCCommandInput<'asset.preview.get'>) => ({
      type: 'media.get-preview-artifact',
      libraryId,
      assetId: input.assetId,
      ...(input.intent === undefined ? {} : { intent: input.intent }),
      ...(input.exrPlane === undefined ? {} : { exrPlane: input.exrPlane }),
      ...(input.colorSpace === undefined ? {} : { colorSpace: input.colorSpace }),
    }),
    projectResult: (result) => {
      const parsed = domainCMediaPreviewArtifactSchema.safeParse(result);
      return parsed.success ? parsed.data : undefined;
    },
  }),
  defineReadDescriptor({
    commandId: 'asset.ai-content.get',
    summary: '读取一项资产当前的 AI 分析结果（描述、标签和建议评分）。',
    inputSchema: domainCCommandInputSchemas['asset.ai-content.get'],
    resultSchema: domainCCommandResultSchemas['asset.ai-content.get'],
    workerResultSchema: assetAiContentWorkerResultSchema,
    requiredCapabilities: ['library.read', 'asset.read'],
    allowedSources: allReadSources,
    targetScope: 'asset',
    supportsBatch: false,
    mcp: { public: true, toolName: 'serpent_asset_ai_content_get', outputLimit: 1 },
    toWorkerCommand: (libraryId, input) => ({ type: 'ai.content.get', libraryId, assetId: input.assetId }),
    projectResult: (result) => assetAiContentWorkerResultSchema.safeParse(result).data,
  }),
  defineWriteDescriptor({
    commandId: 'asset.ai-content.set',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '写入或更新资产专属 AI 层内容（描述、AI 标签、建议评分），严格隔离于人工编辑元数据层。',
    deprecated: false,
    inputSchema: domainCCommandInputSchemas['asset.ai-content.set'],
    resultSchema: domainCCommandResultSchemas['asset.ai-content.set'],
    workerResultSchema: assetAiContentSetWorkerResultSchema,
    requiredCapabilities: ['metadata.write'],
    allowedSources: allInteractiveSources,
    impact: 'metadata-write',
    targetScope: 'asset',
    supportsBatch: false,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: false,
    supportsUndo: false,
    history: { policy: 'none' },
    atomicity: 'single-transaction',
    approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_asset_ai_content_set', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainCCommandInput<'asset.ai-content.set'>) => ({
      type: 'ai.content.set',
      libraryId,
      assetId: input.assetId,
      ...(input.description === undefined ? {} : { description: input.description }),
      ...(input.tags === undefined ? {} : { tags: input.tags }),
      ...(input.rating === undefined ? {} : { rating: input.rating }),
      ...(input.modelVersion === undefined ? {} : { modelVersion: input.modelVersion }),
    }),
    projectResult: (result) => {
      const parsed = assetAiContentSetWorkerResultSchema.safeParse(result);
      return parsed.success
        ? {
          assetId: parsed.data.assetId,
          description: parsed.data.description,
          tags: parsed.data.tags,
          rating: parsed.data.rating,
          modelVersion: parsed.data.modelVersion,
        }
        : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'asset.ai-content.clear',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '按指定资产列表或文件夹范围清空 AI 生成内容层（可指定仅清理描述、评分或标签，绝不影响人工元数据）。',
    deprecated: false,
    inputSchema: domainCCommandInputSchemas['asset.ai-content.clear'],
    resultSchema: domainCCommandResultSchemas['asset.ai-content.clear'],
    workerResultSchema: aiContentClearedWorkerResultSchema,
    requiredCapabilities: ['metadata.write'],
    allowedSources: allInteractiveSources,
    impact: 'metadata-write',
    targetScope: 'asset-set',
    supportsBatch: true,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: false,
    supportsUndo: false,
    history: { policy: 'none' },
    atomicity: 'single-transaction',
    approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_asset_ai_content_clear', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainCCommandInput<'asset.ai-content.clear'>) => ({
      type: 'ai.clear-content',
      libraryId,
      scope: input.folderId !== undefined
        ? { kind: 'folder', folderId: input.folderId }
        : { kind: 'selection', assetIds: input.assetIds! },
      confirm: true,
      ...(input.fields === undefined ? {} : { fields: input.fields }),
    }),
    projectResult: (result) => {
      const parsed = aiContentClearedWorkerResultSchema.safeParse(result);
      return parsed.success
        ? { clearedCount: parsed.data.clearedCount, affectedAssetIds: parsed.data.affectedAssetIds }
        : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'ai.clear-library-content',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '清空整个资源库的 AI 生成内容层（需通过 MCP 二阶段危险操作挑战确认；不影响人工元数据与标签）。',
    deprecated: false,
    inputSchema: domainCCommandInputSchemas['ai.clear-library-content'],
    resultSchema: domainCCommandResultSchemas['ai.clear-library-content'],
    workerResultSchema: aiContentClearedWorkerResultSchema,
    requiredCapabilities: ['metadata.write'],
    allowedSources: ['mcp'] as const,
    impact: 'destructive',
    targetScope: 'library',
    supportsBatch: true,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: false,
    supportsUndo: false,
    history: { policy: 'barrier' },
    atomicity: 'single-transaction',
    approvalPolicy: 'none',
    criticalOperation: true,
    mcp: { public: true, toolName: 'serpent_ai_clear_library_content', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainCCommandInput<'ai.clear-library-content'>) => ({
      type: 'ai.clear-content',
      libraryId,
      scope: { kind: 'library' },
      confirm: true,
      ...(input.fields === undefined ? {} : { fields: input.fields }),
    }),
    projectResult: (result) => {
      const parsed = aiContentClearedWorkerResultSchema.safeParse(result);
      return parsed.success
        ? { clearedCount: parsed.data.clearedCount, affectedAssetIds: parsed.data.affectedAssetIds }
        : undefined;
    },
  }),
  defineReadDescriptor({
    commandId: 'media.jobs.list',
    summary: '读取媒体后台任务状态与全局未截断计数。',
    inputSchema: domainCCommandInputSchemas['media.jobs.list'],
    resultSchema: domainCCommandResultSchemas['media.jobs.list'],
    workerResultSchema: mediaJobsWorkerResultSchema,
    requiredCapabilities: ['library.read', 'job.read'],
    allowedSources: allReadSources,
    targetScope: 'library',
    supportsBatch: true,
    supportsDetach: true,
    mcp: { public: true, toolName: 'serpent_media_jobs_list', outputLimit: AUTOMATION_MAX_PAGE_SIZE },
    toWorkerCommand: (libraryId) => ({ type: 'media.list-jobs', libraryId }),
    projectResult: (result, _libraryId, input) => {
      const parsed = mediaJobsWorkerResultSchema.safeParse(result);
      if (!parsed.success) return undefined;
      return {
        ...pageFromCompleteList(parsed.data.jobs, input),
        queued: parsed.data.queued,
        running: parsed.data.running,
        succeeded: parsed.data.succeeded,
        failed: parsed.data.failed,
        paused: parsed.data.paused,
        cancelled: parsed.data.cancelled,
        queuePaused: parsed.data.queuePaused,
      };
    },
  }),
  defineWriteDescriptor({
    commandId: 'media.jobs.pause',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '暂停指定或全部媒体后台生成任务。',
    deprecated: false,
    inputSchema: domainCCommandInputSchemas['media.jobs.pause'],
    resultSchema: domainCCommandResultSchemas['media.jobs.pause'],
    workerResultSchema: mediaJobsPausedWorkerResultSchema,
    requiredCapabilities: ['job.manage'],
    allowedSources: allInteractiveSources,
    impact: 'metadata-write',
    targetScope: 'job-set',
    supportsBatch: true,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: true,
    supportsUndo: false,
    history: { policy: 'none' },
    atomicity: 'single-transaction',
    approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_media_jobs_pause', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainCCommandInput<'media.jobs.pause'>) => ({
      type: 'media.pause-jobs',
      libraryId,
      ...(input.jobIds === undefined ? {} : { jobIds: input.jobIds }),
    }),
    projectResult: (result) => {
      const parsed = mediaJobsPausedWorkerResultSchema.safeParse(result);
      return parsed.success ? { pausedCount: parsed.data.pausedCount } : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'media.jobs.resume',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '恢复已暂停的媒体后台生成任务。',
    deprecated: false,
    inputSchema: domainCCommandInputSchemas['media.jobs.resume'],
    resultSchema: domainCCommandResultSchemas['media.jobs.resume'],
    workerResultSchema: mediaJobsResumedWorkerResultSchema,
    requiredCapabilities: ['job.manage'],
    allowedSources: allInteractiveSources,
    impact: 'metadata-write',
    targetScope: 'job-set',
    supportsBatch: true,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: true,
    supportsUndo: false,
    history: { policy: 'none' },
    atomicity: 'single-transaction',
    approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_media_jobs_resume', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainCCommandInput<'media.jobs.resume'>) => ({
      type: 'media.resume-jobs',
      libraryId,
      ...(input.jobIds === undefined ? {} : { jobIds: input.jobIds }),
    }),
    projectResult: (result) => {
      const parsed = mediaJobsResumedWorkerResultSchema.safeParse(result);
      return parsed.success ? { resumedCount: parsed.data.resumedCount } : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'media.jobs.cancel',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '取消排队、暂停或运行中的媒体后台任务。',
    deprecated: false,
    inputSchema: domainCCommandInputSchemas['media.jobs.cancel'],
    resultSchema: domainCCommandResultSchemas['media.jobs.cancel'],
    workerResultSchema: mediaJobsCancelWorkerResultSchema,
    requiredCapabilities: ['job.manage'],
    allowedSources: allInteractiveSources,
    impact: 'metadata-write',
    targetScope: 'job-set',
    supportsBatch: true,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: true,
    supportsUndo: false,
    history: { policy: 'none' },
    atomicity: 'single-transaction',
    approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_media_jobs_cancel', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainCCommandInput<'media.jobs.cancel'>) => ({
      type: 'media.cancel-jobs',
      libraryId,
      ...(input.jobIds === undefined ? {} : { jobIds: input.jobIds }),
    }),
    projectResult: (result) => {
      const parsed = mediaJobsCancelWorkerResultSchema.safeParse(result);
      return parsed.success ? { cancelledCount: parsed.data.cancelledCount } : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'media.jobs.retry',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '重试失败的媒体后台生成任务。',
    deprecated: false,
    inputSchema: domainCCommandInputSchemas['media.jobs.retry'],
    resultSchema: domainCCommandResultSchemas['media.jobs.retry'],
    workerResultSchema: mediaJobsRetriedWorkerResultSchema,
    requiredCapabilities: ['job.manage'],
    allowedSources: allInteractiveSources,
    impact: 'metadata-write',
    targetScope: 'job-set',
    supportsBatch: true,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: true,
    supportsUndo: false,
    history: { policy: 'none' },
    atomicity: 'single-transaction',
    approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_media_jobs_retry', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainCCommandInput<'media.jobs.retry'>) => ({
      type: 'media.retry-jobs',
      libraryId,
      jobIds: input.jobIds,
    }),
    projectResult: (result) => {
      const parsed = mediaJobsRetriedWorkerResultSchema.safeParse(result);
      return parsed.success ? { retriedCount: parsed.data.retriedCount } : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'media.retry-artifact',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '为指定资产重新入队缩略图或音视频代理派生物生成任务。',
    deprecated: false,
    inputSchema: domainCCommandInputSchemas['media.retry-artifact'],
    resultSchema: domainCCommandResultSchemas['media.retry-artifact'],
    workerResultSchema: mediaRetryArtifactWorkerResultSchema,
    requiredCapabilities: ['job.manage'],
    allowedSources: allInteractiveSources,
    impact: 'metadata-write',
    targetScope: 'asset',
    supportsBatch: false,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: true,
    supportsUndo: false,
    history: { policy: 'none' },
    atomicity: 'best-effort',
    approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_media_retry_artifact', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainCCommandInput<'media.retry-artifact'>) => ({
      type: 'media.retry-artifact',
      libraryId,
      assetId: input.assetId,
      kind: input.kind,
    }),
    projectResult: (result) => {
      const parsed = mediaRetryArtifactWorkerResultSchema.safeParse(result);
      return parsed.success
        ? { assetId: parsed.data.assetId, kind: parsed.data.kind, queued: true as const }
        : undefined;
    },
  }),
  defineReadDescriptor({
    commandId: 'ai.jobs.status',
    summary: '读取 AI 分析任务列表与 6 项全局未截断状态计数。',
    inputSchema: domainCCommandInputSchemas['ai.jobs.status'],
    resultSchema: domainCCommandResultSchemas['ai.jobs.status'],
    workerResultSchema: domainCAiJobsWorkerResultSchema,
    requiredCapabilities: ['library.read', 'job.read'],
    allowedSources: allReadSources,
    targetScope: 'job-set',
    supportsBatch: true,
    supportsDetach: true,
    mcp: { public: true, toolName: 'serpent_ai_jobs_status', outputLimit: AUTOMATION_MAX_PAGE_SIZE },
    toWorkerCommand: (libraryId, input) => ({ type: 'ai.status', libraryId, jobIds: input.jobIds }),
    projectResult: (result, _libraryId, input) => {
      const parsed = domainCAiJobsWorkerResultSchema.safeParse(result);
      if (!parsed.success) return undefined;
      const queuePaused = parsed.data.queuePaused
        ?? (parsed.data.paused > 0 && parsed.data.queued === 0 && parsed.data.running === 0);
      return {
        ...pageFromCompleteList(parsed.data.jobs, input),
        queuePaused,
        queued: parsed.data.queued,
        running: parsed.data.running,
        succeeded: parsed.data.succeeded,
        failed: parsed.data.failed,
        paused: parsed.data.paused,
        cancelled: parsed.data.cancelled,
      };
    },
  }),
  defineWriteDescriptor({
    commandId: 'ai.jobs.pause',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '暂停指定或全部 AI 分析任务。',
    deprecated: false,
    inputSchema: domainCCommandInputSchemas['ai.jobs.pause'],
    resultSchema: domainCCommandResultSchemas['ai.jobs.pause'],
    workerResultSchema: aiJobsPausedWorkerResultSchema,
    requiredCapabilities: ['job.manage'],
    allowedSources: allInteractiveSources,
    impact: 'metadata-write',
    targetScope: 'job-set',
    supportsBatch: true,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: true,
    supportsUndo: false,
    history: { policy: 'none' },
    atomicity: 'single-transaction',
    approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_ai_jobs_pause', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainCCommandInput<'ai.jobs.pause'>) => ({
      type: 'ai.pause-jobs',
      libraryId,
      ...(input.jobIds === undefined ? {} : { jobIds: input.jobIds }),
    }),
    projectResult: (result) => {
      const parsed = aiJobsPausedWorkerResultSchema.safeParse(result);
      return parsed.success ? { pausedCount: parsed.data.pausedCount } : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'ai.jobs.resume',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '恢复已暂停的 AI 分析任务。',
    deprecated: false,
    inputSchema: domainCCommandInputSchemas['ai.jobs.resume'],
    resultSchema: domainCCommandResultSchemas['ai.jobs.resume'],
    workerResultSchema: aiJobsResumedWorkerResultSchema,
    requiredCapabilities: ['job.manage'],
    allowedSources: allInteractiveSources,
    impact: 'metadata-write',
    targetScope: 'job-set',
    supportsBatch: true,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: true,
    supportsUndo: false,
    history: { policy: 'none' },
    atomicity: 'single-transaction',
    approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_ai_jobs_resume', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainCCommandInput<'ai.jobs.resume'>) => ({
      type: 'ai.resume-jobs',
      libraryId,
      ...(input.jobIds === undefined ? {} : { jobIds: input.jobIds }),
    }),
    projectResult: (result) => {
      const parsed = aiJobsResumedWorkerResultSchema.safeParse(result);
      return parsed.success ? { resumedCount: parsed.data.resumedCount } : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'ai.jobs.cancel',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '取消排队、暂停或运行中的 AI 分析任务。',
    deprecated: false,
    inputSchema: domainCCommandInputSchemas['ai.jobs.cancel'],
    resultSchema: domainCCommandResultSchemas['ai.jobs.cancel'],
    workerResultSchema: aiJobsCancelledWorkerResultSchema,
    requiredCapabilities: ['job.manage'],
    allowedSources: allInteractiveSources,
    impact: 'metadata-write',
    targetScope: 'job-set',
    supportsBatch: true,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: true,
    supportsUndo: false,
    history: { policy: 'none' },
    atomicity: 'single-transaction',
    approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_ai_jobs_cancel', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainCCommandInput<'ai.jobs.cancel'>) => ({
      type: 'ai.cancel-jobs',
      libraryId,
      ...(input.jobIds === undefined ? {} : { jobIds: input.jobIds }),
    }),
    projectResult: (result) => {
      const parsed = aiJobsCancelledWorkerResultSchema.safeParse(result);
      return parsed.success ? { cancelledCount: parsed.data.cancelledCount } : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'ai.jobs.retry',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '重试失败的 AI 分析任务。',
    deprecated: false,
    inputSchema: domainCCommandInputSchemas['ai.jobs.retry'],
    resultSchema: domainCCommandResultSchemas['ai.jobs.retry'],
    workerResultSchema: aiJobsRetriedWorkerResultSchema,
    requiredCapabilities: ['job.manage'],
    allowedSources: allInteractiveSources,
    impact: 'metadata-write',
    targetScope: 'job-set',
    supportsBatch: true,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: true,
    supportsUndo: false,
    history: { policy: 'none' },
    atomicity: 'single-transaction',
    approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_ai_jobs_retry', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainCCommandInput<'ai.jobs.retry'>) => ({
      type: 'ai.retry-jobs',
      libraryId,
      jobIds: input.jobIds,
    }),
    projectResult: (result) => {
      const parsed = aiJobsRetriedWorkerResultSchema.safeParse(result);
      return parsed.success ? { retriedCount: parsed.data.retriedCount } : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'ai.enqueue',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '将 AI 分析任务加入队列（可按资产、文件夹或整库范围；支持 forceExisting 重新分析已有结果）。',
    deprecated: false,
    inputSchema: domainCCommandInputSchemas['ai.enqueue'],
    resultSchema: domainCCommandResultSchemas['ai.enqueue'],
    workerResultSchema: aiEnqueueWorkerResultSchema,
    requiredCapabilities: ['library.read', 'asset.read', 'ai.enqueue'],
    allowedSources: allInteractiveSources,
    impact: 'metadata-write',
    targetScope: 'library',
    supportsBatch: true,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: false,
    supportsUndo: false,
    atomicity: 'single-transaction',
    approvalPolicy: 'execution',
    mcp: { public: false, toolName: 'serpent_ai_enqueue', outputLimit: AUTOMATION_MAX_PAGE_SIZE },
    toWorkerCommand: (libraryId, input: DomainCCommandInput<'ai.enqueue'>) => ({
      type: 'ai.enqueue-analysis',
      libraryId,
      ...(input.assetIds === undefined ? {} : { assetIds: input.assetIds }),
      ...(input.folderId === undefined ? {} : { folderId: input.folderId }),
      ...(input.resumePaused === undefined ? {} : { resumePaused: input.resumePaused }),
      ...(input.forceExisting === undefined ? {} : { forceExisting: input.forceExisting }),
    }),
    projectResult: (result) => {
      const parsed = aiEnqueueWorkerResultSchema.safeParse(result);
      return parsed.success
        ? {
          enqueued: parsed.data.enqueued,
          jobIds: parsed.data.jobIds,
          alreadyPendingJobIds: parsed.data.alreadyPendingJobIds,
          skippedAssetIds: parsed.data.skippedAssetIds,
        }
        : undefined;
    },
  }),
  defineReadDescriptor({
    commandId: 'semantic.index.status',
    summary: '读取当前资源库的语义向量索引状态、已编码进度与绑定模型信息。',
    inputSchema: domainCCommandInputSchemas['semantic.index.status'],
    resultSchema: domainCCommandResultSchemas['semantic.index.status'],
    workerResultSchema: z.never(),
    requiredCapabilities: ['job.read'],
    allowedSources: allReadSources,
    targetScope: 'library',
    supportsBatch: false,
    mcp: { public: true, toolName: 'serpent_semantic_index_status', outputLimit: 1 },
    libraryContext: 'active',
    toWorkerCommand: mainHandledOnly('semantic.index.status'),
    projectResult: () => undefined,
  }),
  defineWriteDescriptor({
    commandId: 'semantic.index.pause',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '暂停当前资源库正在运行的语义向量索引构建会话。',
    deprecated: false,
    inputSchema: domainCCommandInputSchemas['semantic.index.pause'],
    resultSchema: domainCCommandResultSchemas['semantic.index.pause'],
    workerResultSchema: z.never(),
    requiredCapabilities: ['job.manage'],
    allowedSources: allInteractiveSources,
    impact: 'metadata-write',
    targetScope: 'library',
    supportsBatch: false,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: true,
    supportsUndo: false,
    history: { policy: 'none' },
    atomicity: 'best-effort',
    approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_semantic_index_pause', outputLimit: 1 },
    libraryContext: 'active',
    toWorkerCommand: mainHandledOnly('semantic.index.pause'),
    projectResult: () => undefined,
  }),
  defineWriteDescriptor({
    commandId: 'semantic.index.rebuild',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '清空并重新构建当前资源库的语义向量索引。',
    deprecated: false,
    inputSchema: domainCCommandInputSchemas['semantic.index.rebuild'],
    resultSchema: domainCCommandResultSchemas['semantic.index.rebuild'],
    workerResultSchema: z.never(),
    requiredCapabilities: ['job.manage'],
    allowedSources: allInteractiveSources,
    impact: 'metadata-write',
    targetScope: 'library',
    supportsBatch: false,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: true,
    supportsUndo: false,
    history: { policy: 'none' },
    atomicity: 'best-effort',
    approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_semantic_index_rebuild', outputLimit: 1 },
    libraryContext: 'active',
    toWorkerCommand: mainHandledOnly('semantic.index.rebuild'),
    projectResult: () => undefined,
  }),
  defineWriteDescriptor({
    commandId: 'library.export-cancel',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '取消正在进行的资源库导出任务。',
    deprecated: false,
    inputSchema: domainCCommandInputSchemas['library.export-cancel'],
    resultSchema: domainCCommandResultSchemas['library.export-cancel'],
    workerResultSchema: libraryClosedWorkerResultSchema,
    requiredCapabilities: ['job.manage'],
    allowedSources: allInteractiveSources,
    impact: 'metadata-write',
    targetScope: 'library',
    supportsBatch: false,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: true,
    supportsUndo: false,
    history: { policy: 'none' },
    atomicity: 'best-effort',
    approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_library_export_cancel', outputLimit: 1 },
    libraryContext: 'none',
    toWorkerCommand: (_libraryId, input: DomainCCommandInput<'library.export-cancel'>) => ({
      type: 'library.export-cancel',
      exportId: input.exportId,
    }),
    projectResult: (result, _libraryId, input) => {
      const parsed = libraryClosedWorkerResultSchema.safeParse(result);
      return parsed.success
        ? { exportId: input.exportId, cancelled: true as const }
        : undefined;
    },
  }),
];
