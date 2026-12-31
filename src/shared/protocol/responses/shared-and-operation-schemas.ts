import {
  z,
} from 'zod';
import {
  assetMetadataResultSchema,
  extractedMetadataResultSchema,
  assetSummarySchema,
  browseLayoutEntrySchema,
  collectionSummarySchema,
  folderBrowseEntrySchema,
  gitignorePreviewSchema,
  ignoredPathSchema,
  linkedFolderDirectoryMutationSchema,
  linkedFolderRuleSchema,
  linkedFolderSummarySchema,
  managedFolderSummarySchema,
  portableRelativePathSchema,
  smartCollectionSummarySchema,
  tagCooccurrenceGraphSchema,
  tagSummarySchema,
  trashedFolderSummarySchema,
} from '../../asset-types';
import {
  entityAppearanceSchema,
  entityAppearanceTargetSchema,
} from '../../entity-appearance';
import {
  libraryNavigationSummarySchema,
} from '../../library-navigation';
import {
  pluginJobRecordSchema,
} from '../../../plugins/plugin-jobs';
import {
  mutationReceiptSchema,
} from '../../performance-contract';
import {
  publicErrorReasonSchema,
} from '../errors';
import {
  onlineAssetDescriptorSchema,
} from '../../online-assets';
import {
  WORKER_READY_MESSAGE_TYPE,
  WORKER_SHUTDOWN_ACK_MESSAGE_TYPE,
  WORKER_SHUTDOWN_MESSAGE_TYPE,
} from '../channels';

export const nonBlankString = z.string().min(1).refine((value) => value.trim().length > 0, {
  message: 'Value must not be blank.',
});

export const identifierSchema = nonBlankString.max(255);

export const safeDisplayName = nonBlankString.max(255).refine(
  (value) => !value.includes('/') && !value.includes('\\'),
  { message: 'Display names must not contain filesystem paths.' },
);

export const libraryRecoveryModeSchema = z.enum(['backup-1', 'backup-2', 'read-only', 'rescue']);

export const recoveryMetadataLossSchema = z.enum([
  'collections',
  'tags',
  'ratings',
  'descriptions',
  'source-links',
]);

export const internalLibraryRecoverySchema = z.strictObject({
  mode: libraryRecoveryModeSchema,
  reportPath: nonBlankString.optional(),
  recoveredAssetCount: z.number().int().nonnegative().optional(),
  metadataRecovered: z.boolean().optional(),
  metadataLosses: z.array(recoveryMetadataLossSchema).optional(),
});

export const aiEnabledFieldsResponseSchema = z.strictObject({
  description: z.boolean(),
  tags: z.boolean(),
  rating: z.boolean(),
});

export const aiAnalysisSettingsResponseSchema = z.strictObject({
  forceExistingTags: z.boolean(),
  maxTags: z.number().int().min(1).max(32),
  maxDescriptionCharsZh: z.number().int().min(20).max(500),
  maxDescriptionWordsEn: z.number().int().min(10).max(200),
  outputStyle: z.enum(['normal', 'concise', 'rigorous']),
  ratingRubric: z.string().max(4_000),
  customDescriptionPrompt: z.string().max(4_000),
  customTagPrompt: z.string().max(4_000),
});

export const aiApiFormatResponseSchema = z.enum([
  'dashscope_native',
  'openai_chat',
  'openai_responses',
  'anthropic',
  'gemini_native',
]);

export const aiLanguageIdResponseSchema = z.enum(['zh-CN', 'en', 'ja', 'ko']);

export const aiLanguagesResponseSchema = z.array(aiLanguageIdResponseSchema).min(1).max(8);

export const libraryAiModelConfigResponseSchema = z.strictObject({
  profileId: z.string().regex(/^ai_[a-f0-9]{24}$/u).nullable(),
  profileNameHint: nonBlankString.max(80).optional(),
  modelOverride: nonBlankString.max(255).nullable(),
  maxAnalysisImageEdgePx: z.number().int().min(512).max(4096).nullable(),
});

export const libraryAiRulesConfigResponseSchema = z.strictObject({
  enabledFields: aiEnabledFieldsResponseSchema,
  analysisSettings: aiAnalysisSettingsResponseSchema,
  languages: aiLanguagesResponseSchema,
  autoAnalyzeEnabled: z.boolean(),
});

export const libraryAiSettingsResponseSchema = z.strictObject({
  version: z.literal(1),
  updatedAt: z.number().int().nonnegative(),
  modelConfig: libraryAiModelConfigResponseSchema.nullable(),
  rulesConfig: libraryAiRulesConfigResponseSchema.nullable(),
});

export const libraryAiEffectiveResponseSchema = z.strictObject({
  libraryId: nonBlankString,
  settings: libraryAiSettingsResponseSchema,
  bindingStatus: z.enum(['ok', 'missing_profile', 'missing_credential']),
  boundProfileHint: nonBlankString.max(80).optional(),
  resolvedProfileId: z.string().regex(/^ai_[a-f0-9]{24}$/u).nullable(),
  apiFormat: aiApiFormatResponseSchema.nullable(),
  model: nonBlankString.nullable(),
  baseUrl: z.string().max(2048),
  hasKey: z.boolean(),
  maxAnalysisImageEdgePx: z.number().int().min(512).max(4096),
  enabledFields: aiEnabledFieldsResponseSchema,
  analysisSettings: aiAnalysisSettingsResponseSchema,
  languages: aiLanguagesResponseSchema,
  autoAnalyzeEnabled: z.boolean(),
  disclaimerAccepted: z.boolean(),
});

export const rendererLibraryRecoverySchema = z.strictObject({
  mode: libraryRecoveryModeSchema,
  reportAvailable: z.boolean().optional(),
  recoveredAssetCount: z.number().int().nonnegative().optional(),
  metadataRecovered: z.boolean().optional(),
  metadataLosses: z.array(recoveryMetadataLossSchema).optional(),
});

export const syncCapabilitiesSchema = z.strictObject({
  auth: z.enum(['none', 'basic', 'digest']),
  supportsContentTransfer: z.boolean(),
  supportsDepthInfinity: z.boolean(),
  supportsEtagIfMatch: z.boolean(),
  supportsMove: z.boolean(),
  supportsLock: z.boolean(),
  quotaBytes: z.number().optional(),
  usedBytes: z.number().optional(),
  maxUploadBytes: z.number().optional(),
});

export const missingAssetRecoveryProbeSchema = z.strictObject({
  status: z.enum(['recoverable', 'needs-location', 'not-missing']),
  candidateKind: z.enum(['managed-source', 'trash', 'linked-source']).nullable(),
  contentVerified: z.boolean(),
  checkedLocations: z.number().int().nonnegative(),
});

export type MissingAssetRecoveryProbe = z.infer<typeof missingAssetRecoveryProbeSchema>;

export const workerReadyMessageSchema = z.strictObject({
  type: z.literal(WORKER_READY_MESSAGE_TYPE),
});

export type WorkerReadyMessage = z.infer<typeof workerReadyMessageSchema>;

export function parseWorkerReadyMessage(input: unknown): WorkerReadyMessage {
  return workerReadyMessageSchema.parse(input);
}

export const workerControlMessageSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal(WORKER_SHUTDOWN_MESSAGE_TYPE) }),
  z.strictObject({ type: z.literal(WORKER_SHUTDOWN_ACK_MESSAGE_TYPE) }),
]);

export type WorkerControlMessage = z.infer<typeof workerControlMessageSchema>;

export function parseWorkerControlMessage(input: unknown): WorkerControlMessage {
  return workerControlMessageSchema.parse(input);
}

const linkedTransferWarningSchema = z.enum(['cleanup', 'recovery']);

export const internalLibrarySummarySchema = z.strictObject({
  libraryId: nonBlankString,
  displayName: nonBlankString,
  libraryPath: nonBlankString,
  // Serpent-033e: the library was written by a newer Serpent build than the
  // running one. Desktop still opens it writable (additive schema; extra
  // columns/rows are ignored). libraryVersion/supportedSchemaVersion remain
  // for diagnostics. Inspection-only handles may still set readOnly.
  readOnly: z.boolean().optional(),
  // True when the library root is on a confirmed NAS/SMB/NFS volume. The
  // Worker uses rollback journaling there and the Desktop shows the
  // experimental-storage warning; absence means local or undetected.
  networkStorage: z.boolean().optional(),
  linkedTransferWarning: linkedTransferWarningSchema.optional(),
  storageKind: z.enum(['local', 'network', 'unknown']).optional(),
  libraryVersion: z.number().int().positive().optional(),
  supportedSchemaVersion: z.number().int().positive().optional(),
  // True when a migration failed repeatedly and this build skipped further
  // retries, opening writable at the last good schema version instead.
  migrationStuck: z.boolean().optional(),
  /** Set when the open path recovered or rebuilt a damaged database. */
  recovery: internalLibraryRecoverySchema.optional(),
});

export type InternalLibrarySummary = z.infer<typeof internalLibrarySummarySchema>;

export const rendererLibrarySummarySchema = z.strictObject({
  libraryId: nonBlankString,
  displayName: nonBlankString,
  displayPath: nonBlankString,
  readOnly: z.boolean().optional(),
  networkStorage: z.boolean().optional(),
  linkedTransferWarning: linkedTransferWarningSchema.optional(),
  libraryVersion: z.number().int().positive().optional(),
  supportedSchemaVersion: z.number().int().positive().optional(),
  // True when a migration failed repeatedly and this build skipped further
  // retries, opening writable at the last good schema version instead.
  migrationStuck: z.boolean().optional(),
  /** Set when the open path recovered or rebuilt a damaged database. */
  recovery: rendererLibraryRecoverySchema.optional(),
});

export type RendererLibrarySummary = z.infer<typeof rendererLibrarySummarySchema>;

export const historyEntrySummarySchema = z.strictObject({
  historyEntryId: nonBlankString,
  source: z.enum(['desktop', 'script', 'mcp', 'plugin']),
  sourceReference: nonBlankString.nullable(),
  labelKey: nonBlankString,
  labelArgs: z.record(z.string(), z.union([z.string(), z.number()])),
  policy: z.enum(['reversible', 'barrier']),
  state: z.enum(['open', 'applied', 'undoing', 'undone', 'redoing', 'stale']),
  staleCode: nonBlankString.nullable(),
  affectedCount: z.number().int().nonnegative(),
});

export type HistoryEntrySummary = z.infer<typeof historyEntrySummarySchema>;

export const historyStatusSchema = z.strictObject({
  libraryId: nonBlankString,
  undoTop: historyEntrySummarySchema.nullable(),
  redoTop: historyEntrySummarySchema.nullable(),
  staleTop: historyEntrySummarySchema.nullable(),
  transitionInProgress: z.boolean(),
});

export type HistoryStatus = z.infer<typeof historyStatusSchema>;

export const importConflictPlanSchema = z.strictObject({
  importId: nonBlankString,
  fileCount: z.number().int().nonnegative(),
  totalBytes: z.number().int().nonnegative(),
  suspectedDuplicateCount: z.number().int().nonnegative(),
  libraryDuplicateCount: z.number().int().nonnegative(),
  nameConflictCount: z.number().int().nonnegative(),
  examples: z.array(
    z.strictObject({
      displayName: safeDisplayName,
      kind: z.enum(['suspected-duplicate', 'library-duplicate', 'name-conflict']),
      /** Library asset that already holds matching content (content-duplicate). */
      existingDisplayName: safeDisplayName.optional(),
      existingAssetId: nonBlankString.optional(),
      existingThumbnailArtifactId: nonBlankString.optional(),
      /**
       * Revision to draw the existing asset from directly when it has no
       * thumbnail artifact (small images), same route as the browse grid.
       */
      existingPreviewRevisionId: nonBlankString.optional(),
    }),
  ).max(8),
});

export type ImportConflictPlan = z.infer<typeof importConflictPlanSchema>;

export const importSourceFailurePlanSchema = z.strictObject({
  importId: nonBlankString,
  failedCount: z.number().int().positive(),
  remainingCount: z.number().int().nonnegative(),
  examples: z.array(
    z.strictObject({
      displayName: safeDisplayName,
      reason: publicErrorReasonSchema.optional(),
    }),
  ).max(8),
});

export type ImportSourceFailurePlan = z.infer<typeof importSourceFailurePlanSchema>;

export const automationImportPlanSchema = z.strictObject({
  libraryId: nonBlankString,
  planHash: z.string().regex(/^[a-f0-9]{64}$/u),
  changeSequence: z.number().int().nonnegative(),
  fileCount: z.number().int().nonnegative(),
  totalBytes: z.number().int().nonnegative(),
  suspectedDuplicateCount: z.number().int().nonnegative(),
  libraryDuplicateCount: z.number().int().nonnegative(),
  nameConflictCount: z.number().int().nonnegative(),
  sourceStates: z.array(z.strictObject({
    sourcePath: nonBlankString,
    stateToken: z.string().regex(/^[a-f0-9]{64}$/u),
  })).max(1_000),
});

export type AutomationImportPlan = z.infer<typeof automationImportPlanSchema>;

export const importCompletionSchema = z.strictObject({
  /** Opaque, short-lived handle for removing newly imported managed assets. */
  undoToken: nonBlankString.optional(),
  pasteAction: z.enum(['copy', 'move', 'noop']).optional(),
  sourceRetainedCount: z.number().int().nonnegative().optional(),
  importedCount: z.number().int().nonnegative(),
  fileCount: z.number().int().nonnegative(),
  assetCount: z.number().int().nonnegative(),
  skippedCount: z.number().int().nonnegative(),
  replacedCount: z.number().int().nonnegative(),
  assets: z.array(assetSummarySchema),
});

export type ImportCompletion = z.infer<typeof importCompletionSchema>;

export const importSpaceShortagePlanSchema = z.strictObject({
  availableBytes: z.number().int().nonnegative(),
  importFirstCount: z.number().int().nonnegative(),
  libraryId: nonBlankString,
  requiredBytes: z.number().int().nonnegative(),
  spaceImportId: nonBlankString,
  totalFiles: z.number().int().nonnegative(),
});

export type ImportSpaceShortagePlan = z.infer<typeof importSpaceShortagePlanSchema>;

export const eagleImportResultSchema = z.strictObject({
  sourceDisplayName: safeDisplayName,
  importedCount: z.number().int().nonnegative(),
  fileCount: z.number().int().nonnegative(),
  assetCount: z.number().int().nonnegative(),
  skippedCount: z.number().int().nonnegative(),
  replacedCount: z.number().int().nonnegative(),
  collectionCount: z.number().int().nonnegative(),
  tagCount: z.number().int().nonnegative(),
  invalidItemCount: z.number().int().nonnegative(),
  // Large Eagle libraries must not send tens of thousands of cards through
  // Main/Preload. The UI reloads its current scope after the operation.
  assets: z.array(assetSummarySchema).max(300),
});

export type EagleImportResult = z.infer<typeof eagleImportResultSchema>;

export const billfishImportResultSchema = z.strictObject({
  sourceDisplayName: safeDisplayName,
  importedCount: z.number().int().nonnegative(),
  fileCount: z.number().int().nonnegative(),
  assetCount: z.number().int().nonnegative(),
  skippedCount: z.number().int().nonnegative(),
  replacedCount: z.number().int().nonnegative(),
  collectionCount: z.number().int().nonnegative(),
  tagCount: z.number().int().nonnegative(),
  invalidItemCount: z.number().int().nonnegative(),
  metadataCount: z.number().int().nonnegative(),
  assets: z.array(assetSummarySchema).max(300),
});

export type BillfishImportResult = z.infer<typeof billfishImportResultSchema>;

export const imageSequenceImportCandidateSchema = z.strictObject({
  displayName: safeDisplayName,
  extension: nonBlankString.max(16),
  firstFrame: z.number().int().nonnegative(),
  /** Absolute paths — Worker/Main only; stripped before Renderer. */
  framePaths: z.array(nonBlankString).max(100_000).optional(),
  frameCount: z.number().int().min(3).max(100_000),
  height: z.number().int().positive().nullable(),
  lastFrame: z.number().int().nonnegative(),
  numberStyle: z.enum(['trailing', 'parens']),
  numericWidth: z.number().int().nonnegative(),
  prefix: z.string().max(1024),
  width: z.number().int().positive().nullable(),
});

export type ImageSequenceImportCandidate = z.infer<
  typeof imageSequenceImportCandidateSchema
>;

export const imageSequenceImportOfferSchema = z.strictObject({
  defaultFps: z.number().int().min(1).max(240),
  libraryId: nonBlankString,
  /** Opaque Main-side handle; Renderer confirms with this id, not paths. */
  offerId: nonBlankString.optional(),
  selectedPaths: z.array(nonBlankString).min(1).max(1_000).optional(),
  sequences: z.array(imageSequenceImportCandidateSchema).max(64),
  targetCollectionId: nonBlankString.optional(),
  targetFolderId: nonBlankString.optional(),
});

export type ImageSequenceImportOffer = z.infer<
  typeof imageSequenceImportOfferSchema
>;

export const exportProgressEventSchema = z.strictObject({
  type: z.literal('export.progress'),
  exportId: nonBlankString,
  libraryId: nonBlankString,
  phase: z.enum(['snapshot-db', 'enumerate', 'copy', 'compress', 'complete', 'failed', 'cancelled']),
  filesProcessed: z.number().int().nonnegative(),
  totalFiles: z.number().int().nonnegative(),
  bytesProcessed: z.number().int().nonnegative(),
  totalBytes: z.number().int().nonnegative(),
});

export type ExportProgressEvent = z.infer<typeof exportProgressEventSchema>;

export function parseExportProgressEvent(input: unknown): ExportProgressEvent {
  return exportProgressEventSchema.parse(input);
}

export const importProgressEventSchema = z.strictObject({
  type: z.literal('import.progress'),
  importId: nonBlankString,
  phase: z.enum(['validate', 'copy', 'extract', 'verify', 'open', 'complete', 'failed', 'cancelled']),
  /** True when the import can be cancelled between batches. */
  cancelable: z.boolean().optional(),
  /**
   * False when files stay in place (linked-folder index). Omitted or true means
   * bytes are actually being copied. The shared `copy` phase is reused for
   * counted progress either way.
   */
  copiesFiles: z.boolean().optional(),
  /**
   * Monotonic per `importId`. The renderer drops a non-terminal event whose
   * sequence is not greater than the last applied event for that import.
   */
  sequence: z.number().int().positive().optional(),
  filesProcessed: z.number().int().nonnegative(),
  totalFiles: z.number().int().nonnegative(),
  bytesProcessed: z.number().int().nonnegative(),
  totalBytes: z.number().int().nonnegative(),
});

export type ImportProgressEvent = z.infer<typeof importProgressEventSchema>;

export function parseImportProgressEvent(input: unknown): ImportProgressEvent {
  return importProgressEventSchema.parse(input);
}

const syncActionCountSchema = z.strictObject({
  done: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
});

const syncProgressBreakdownSchema = z.strictObject({
  current: z.enum(['originals', 'metadata', 'maintenance', 'finalizing']),
  originals: syncActionCountSchema,
  metadata: syncActionCountSchema,
  maintenance: syncActionCountSchema,
});

export type SyncProgressBreakdown = z.infer<typeof syncProgressBreakdownSchema>;

export const syncProgressEventSchema = z.strictObject({
  type: z.literal('sync.progress'),
  libraryId: nonBlankString,
  phase: z.enum(['preview', 'run', 'complete']),
  // sync.run 保留原有动作总数。打开远端库按文件计数，无需分组。
  breakdown: syncProgressBreakdownSchema.optional(),
  filesDone: z.number().int().nonnegative(),
  filesTotal: z.number().int().nonnegative(),
  bytesDone: z.number().int().nonnegative(),
  bytesTotal: z.number().int().nonnegative(),
});

export type SyncProgressEvent = z.infer<typeof syncProgressEventSchema>;

export function parseSyncProgressEvent(input: unknown): SyncProgressEvent {
  return syncProgressEventSchema.parse(input);
}

export const deleteProgressEventSchema = z.strictObject({
  type: z.literal('delete.progress'),
  operationId: nonBlankString,
  libraryId: nonBlankString,
  // 2026-09-15：新增 'linked-remove'——「移除链接文件夹 / 链接记录」既不是回收站操作也不动磁盘，
  // 复用 'permanent' 会让遮罩标题显示成「正在清空回收站」（'permanent' 是回收站清空语义）。
  kind: z.enum(['trash', 'disk', 'permanent', 'linked-remove']),
  phase: z.enum(['run', 'complete', 'failed', 'cancelled']),
  /** True when disk delete can be cancelled between files. */
  cancelable: z.boolean().optional(),
  filesProcessed: z.number().int().nonnegative(),
  totalFiles: z.number().int().nonnegative(),
});

export type DeleteProgressEvent = z.infer<typeof deleteProgressEventSchema>;

export function parseDeleteProgressEvent(input: unknown): DeleteProgressEvent {
  return deleteProgressEventSchema.parse(input);
}

export const fileBatchProgressEventSchema = z.strictObject({
  type: z.literal('asset.fileOperation.progress'),
  operationId: nonBlankString,
  libraryId: nonBlankString,
  kind: z.enum(['move', 'rename']),
  phase: z.enum(['prepare', 'run', 'saving', 'complete', 'failed']),
  filesProcessed: z.number().int().nonnegative(),
  totalFiles: z.number().int().positive(),
});

export type FileBatchProgressEvent = z.infer<typeof fileBatchProgressEventSchema>;

export const progressEventSchema = z.union([
  fileBatchProgressEventSchema,
  exportProgressEventSchema,
  importProgressEventSchema,
  syncProgressEventSchema,
  deleteProgressEventSchema,
]);

export type ProgressEvent = z.infer<typeof progressEventSchema>;

export function parseProgressEvent(input: unknown): ProgressEvent {
  return progressEventSchema.parse(input);
}

export const assetChangeEventSchema = z.strictObject({
  type: z.literal('asset.changed'),
  libraryId: nonBlankString,
  changedCount: z.number().int().positive(),
  missingCount: z.number().int().nonnegative(),
  /**
   * `watcher` = external disk reconciliation (only this shows the disk-sync toast).
   * `text-save` / `client` / `content-replace` = in-app mutations; UI should use
   * operation-specific copy or silent canvas refresh.
   * `sync` = WebDAV 回放写入的本地库（文件夹/资产/元数据）。Renderer 静默刷新
   * 导航与画布；自动同步调度器必须忽略，避免回放后再 `sync.run`。
   */
  source: z.enum(['watcher', 'text-save', 'client', 'content-replace', 'sync']).optional(),
  /** Main invalidates native drag paths only for filesystem/drag-icon changes. */
  nativeDragPathsChanged: z.literal(true).optional(),
  arrivals: z.object({ targetFolderId: identifierSchema, assetIds: z.array(identifierSchema) }).optional(),
  linkedTransferWarning: linkedTransferWarningSchema.optional(),
  /** Direct counts only. Linked subfolders use the same virtual IDs as browse cards. */
  folderCountDeltas: z.array(z.strictObject({
    folderId: folderBrowseEntrySchema.shape.folderId.nullable(),
    delta: z.number().int(),
    includingIgnoredDelta: z.number().int().optional(),
  })).optional(),
});

export type AssetChangeEvent = z.infer<typeof assetChangeEventSchema>;

export function parseAssetChangeEvent(input: unknown): AssetChangeEvent {
  return assetChangeEventSchema.parse(input);
}

export const assetImportedSourceSchema = z.enum([
  'file-import',
  'extension',
  'watcher',
  'linked-folder',
  'script',
  'mcp',
  'plugin',
]);

export type AssetImportedSource = z.infer<typeof assetImportedSourceSchema>;

export const assetImportedEventSchema = z.strictObject({
  type: z.literal('asset.imported'),
  libraryId: identifierSchema,
  assetIds: z.array(identifierSchema).max(500),
  source: assetImportedSourceSchema,
  targetFolderId: identifierSchema.optional(),
});

export type AssetImportedEvent = z.infer<typeof assetImportedEventSchema>;

export function parseAssetImportedEvent(input: unknown): AssetImportedEvent {
  return assetImportedEventSchema.parse(input);
}

export const libraryChangedEventSchema = z.strictObject({
  type: z.literal('library.changed'),
  libraryId: nonBlankString,
  changeSequence: z.number().int().nonnegative(),
});

export type LibraryChangedEvent = z.infer<typeof libraryChangedEventSchema>;

export function parseLibraryChangedEvent(input: unknown): LibraryChangedEvent {
  return libraryChangedEventSchema.parse(input);
}

export const extensionSaveCompletedEventSchema = z.strictObject({
  type: z.literal('extension.save.completed'),
  libraryId: nonBlankString,
  asset: assetSummarySchema,
});

export type ExtensionSaveCompletedEvent = z.infer<
  typeof extensionSaveCompletedEventSchema
>;

export function parseExtensionSaveCompletedEvent(
  input: unknown,
): ExtensionSaveCompletedEvent {
  return extensionSaveCompletedEventSchema.parse(input);
}

export const thumbnailReadyItemSchema = z.strictObject({
  assetId: nonBlankString,
  artifactId: nonBlankString,
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  durationMs: z.number().int().nonnegative().optional(),
});

export const thumbnailFailedItemSchema = z.strictObject({
  assetId: nonBlankString,
  errorCode: nonBlankString,
  reason: nonBlankString,
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
});

export const thumbnailEventSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('asset.thumbnail.ready'),
    libraryId: nonBlankString,
    assetId: nonBlankString,
    artifactId: nonBlankString,
    // Video dimensions are learned by the metadata job before the poster is
    // published. Carry them with the event so a browse grid can reflow the
    // card immediately instead of keeping the initial square fallback.
    width: z.number().int().positive().optional(),
    height: z.number().int().positive().optional(),
    durationMs: z.number().int().nonnegative().optional(),
  }),
  z.strictObject({
    type: z.literal('asset.thumbnail.failed'),
    libraryId: nonBlankString,
    assetId: nonBlankString,
    errorCode: nonBlankString,
    reason: nonBlankString,
    width: z.number().int().positive().optional(),
    height: z.number().int().positive().optional(),
  }),
  z.strictObject({
    type: z.literal('asset.thumbnail.batch-ready'),
    libraryId: nonBlankString,
    ready: z.array(thumbnailReadyItemSchema).max(100),
    failed: z.array(thumbnailFailedItemSchema).max(100),
    completedCount: z.number().int().nonnegative(),
  }),
  z.strictObject({
    type: z.literal('asset.dimensions.ready'),
    libraryId: nonBlankString,
    assetId: nonBlankString,
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    durationMs: z.number().int().nonnegative().optional(),
    revisionId: nonBlankString.optional(),
    previewKind: z.enum(['source']).nullable().optional(),
    previewRevisionId: nonBlankString.nullable().optional(),
  }),
  z.strictObject({
    type: z.literal('asset.derived.ready'),
    libraryId: nonBlankString,
    assetId: nonBlankString,
    kind: z.enum([
      'extract_metadata',
      'extract_palette',
      'generate_contact_sheet',
      'generate_webm_proxy',
      'generate_audio_proxy',
    ]),
  }),
]);

export type ThumbnailEvent = z.infer<typeof thumbnailEventSchema>;

export function parseThumbnailEvent(input: unknown): ThumbnailEvent {
  return thumbnailEventSchema.parse(input);
}

export const aiInputReadyEventSchema = z.strictObject({
  type: z.literal('asset.ai-input.ready'),
  libraryId: nonBlankString,
  assetId: nonBlankString,
  artifactId: nonBlankString,
});

export type AiInputReadyEvent = z.infer<typeof aiInputReadyEventSchema>;

export function parseAiInputReadyEvent(input: unknown): AiInputReadyEvent {
  return aiInputReadyEventSchema.parse(input);
}

export const aiProgressJobUpdateSchema = z.strictObject({
  jobId: nonBlankString,
  status: z.enum(['queued', 'running', 'paused', 'succeeded', 'failed', 'cancelled']),
  errorCode: z.string().nullable().optional(),
});

export const aiProgressEventSchema = z.strictObject({
  type: z.literal('ai.progress'),
  libraryId: nonBlankString,
  queued: z.number().int().nonnegative(),
  running: z.number().int().nonnegative(),
  succeeded: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  /** Jobs that changed since the previous emit; used by the live analysis banner. */
  changedJobs: z.array(aiProgressJobUpdateSchema).max(512).optional(),
});

export type AiProgressEvent = z.infer<typeof aiProgressEventSchema>;

export function parseAiProgressEvent(input: unknown): AiProgressEvent {
  return aiProgressEventSchema.parse(input);
}

export const aiAnalysisCompletedEventSchema = z.strictObject({
  type: z.literal('ai.analysis.completed'),
  libraryId: nonBlankString,
  assetId: nonBlankString,
  fieldCount: z.number().int().nonnegative(),
  tagCount: z.number().int().nonnegative(),
});

export type AiAnalysisCompletedEvent = z.infer<typeof aiAnalysisCompletedEventSchema>;

export function parseAiAnalysisCompletedEvent(input: unknown): AiAnalysisCompletedEvent {
  return aiAnalysisCompletedEventSchema.parse(input);
}

export const aiContentClearedEventSchema = z.strictObject({
  type: z.literal('ai.content.cleared'),
  libraryId: nonBlankString,
  affectedAssetCount: z.number().int().nonnegative(),
  // Serpent-c9r3: IDs whose AI layer was cleared, so the renderer can refresh
  // the Inspector when the selected asset is among them (count alone is not
  // enough to know whether the current selection was affected).
  affectedAssetIds: z.array(nonBlankString),
});

export type AiContentClearedEvent = z.infer<typeof aiContentClearedEventSchema>;

export function parseAiContentClearedEvent(input: unknown): AiContentClearedEvent {
  return aiContentClearedEventSchema.parse(input);
}

export const mediaJobSchema = z.strictObject({
  jobId: nonBlankString,
  assetId: nonBlankString,
  /** Basename only; absolute and library-relative paths never cross the bridge. */
  assetName: nonBlankString.nullable().optional(),
  revisionId: nonBlankString.nullable(),
  kind: z.enum([
    'generate_thumbnail',
    'generate_video_poster',
    'extract_metadata',
    'generate_contact_sheet',
    'generate_webm_proxy',
    'generate_audio_proxy',
    'extract_palette',
  ]),
  status: z.enum(['queued', 'running', 'paused', 'succeeded', 'failed', 'cancelled']),
  progress: z.number().min(0).max(1),
  attemptCount: z.number().int().nonnegative(),
  errorCode: z.string().nullable(),
  errorDetail: z.string().nullable(),
  createdAt: nonBlankString,
  updatedAt: nonBlankString,
});

export type MediaJob = z.infer<typeof mediaJobSchema>;

export const aiJobSchema = z.strictObject({
  jobId: nonBlankString,
  assetId: nonBlankString,
  /** Basename only; absolute and library-relative paths never cross the bridge. */
  assetName: nonBlankString.nullable().optional(),
  kind: z.enum(['ai.image.analysis', 'ai.video.analysis']),
  status: z.enum(['queued', 'running', 'paused', 'succeeded', 'failed', 'cancelled']),
  errorCode: z.string().nullable(),
  errorDetail: z.string().nullable(),
  updatedAt: nonBlankString,
});

export type AiJob = z.infer<typeof aiJobSchema>;

export const mediaJobCountsShape = {
  queued: z.number().int().nonnegative(),
  running: z.number().int().nonnegative(),
  succeeded: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  paused: z.number().int().nonnegative(),
  cancelled: z.number().int().nonnegative(),
};

export const tagOperationSkipReasonSchema = z.enum(['asset_not_found']);

export type TagOperationSkipReason = z.infer<typeof tagOperationSkipReasonSchema>;

export const tagOperationSkipSchema = z.strictObject({
  assetId: nonBlankString,
  reason: tagOperationSkipReasonSchema,
});

export type TagOperationSkip = z.infer<typeof tagOperationSkipSchema>;

export const duplicateAssetItemSchema = z.strictObject({
  assetId: nonBlankString,
  displayName: nonBlankString,
  relativePath: z.string().min(1).max(4096),
  locationKind: z.enum(['managed', 'linked']),
  folderId: nonBlankString.nullable(),
  linkedFolderId: nonBlankString.nullable(),
  createdAt: nonBlankString,
  modifiedAt: nonBlankString,
  thumbnailArtifactId: nonBlankString.nullable(),
  /**
   * Small images are shown straight from the original file and never get a
   * thumbnail artifact. The browse grid reads `previewKind` / `previewRevisionId`
   * for that; the duplicate list needs the same pair to draw them too.
   */
  previewKind: z.literal('source').optional(),
  previewRevisionId: nonBlankString.optional(),
  rating: z.number().int().min(0).max(5).default(0),
  favorite: z.boolean().default(false),
  tagCount: z.number().int().nonnegative().default(0),
});

export type DuplicateAssetItem = z.infer<typeof duplicateAssetItemSchema>;

export const duplicateAssetGroupSchema = z.strictObject({
  groupId: nonBlankString,
  byteSize: z.number().int().nonnegative(),
  sha256: z.string().min(1).max(128),
  reclaimableBytes: z.number().int().nonnegative(),
  items: z.array(duplicateAssetItemSchema).min(2).max(200),
});

export type DuplicateAssetGroup = z.infer<typeof duplicateAssetGroupSchema>;

export const folderDuplicatesResultSchema = z.strictObject({
  totalGroups: z.number().int().nonnegative(),
  totalDuplicates: z.number().int().nonnegative(),
  reclaimableBytes: z.number().int().nonnegative(),
  truncated: z.boolean(),
  groups: z.array(duplicateAssetGroupSchema).max(200),
});

export type FolderDuplicatesResult = z.infer<typeof folderDuplicatesResultSchema>;

export const assetOperationSuccessSchemas = [
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('online.asset.created'),
    asset: assetSummarySchema,
    descriptor: onlineAssetDescriptorSchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('online.asset.read'),
    assetId: nonBlankString,
    descriptor: onlineAssetDescriptorSchema,
    isFallbackThumbnail: z.boolean().optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('online.asset.updated'),
    asset: assetSummarySchema,
    descriptor: onlineAssetDescriptorSchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('online.asset.refreshed'),
    asset: assetSummarySchema,
    descriptor: onlineAssetDescriptorSchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('online.asset.video-downloaded'),
    asset: assetSummarySchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('online.asset.frame-saved'),
    asset: assetSummarySchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('online.asset.cover-updated'),
    asset: assetSummarySchema,
    artifactId: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.custom-cover.updated'),
    asset: assetSummarySchema,
    artifactId: nonBlankString,
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    byteSize: z.number().int().positive(),
    mimeType: z.enum(['image/webp', 'image/jpeg']),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.custom-cover.cleared'),
    asset: assetSummarySchema,
    cleared: z.boolean(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('media.job-summary.read'),
    libraryId: nonBlankString,
    ...mediaJobCountsShape,
    queuePaused: z.boolean().default(false),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('media.jobs.listed'),
    libraryId: nonBlankString,
    ...mediaJobCountsShape,
    queuePaused: z.boolean().default(false),
    nextCursor: z.strictObject({
      createdAt: nonBlankString,
      jobId: nonBlankString,
    }).nullable(),
    hasMore: z.boolean(),
    jobs: z.array(mediaJobSchema),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('media.jobs.paused'),
    libraryId: nonBlankString,
    pausedCount: z.number().int().nonnegative(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('media.jobs.resumed'),
    libraryId: nonBlankString,
    resumedCount: z.number().int().nonnegative(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('media.jobs.cancelled'),
    libraryId: nonBlankString,
    cancelledCount: z.number().int().nonnegative(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('media.jobs.retried'),
    libraryId: nonBlankString,
    retriedCount: z.number().int().nonnegative(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('plugin.jobs.enqueued'),
    libraryId: nonBlankString,
    job: pluginJobRecordSchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('plugin.jobs.listed'),
    libraryId: nonBlankString,
    jobs: z.array(pluginJobRecordSchema),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('plugin.jobs.claimed'),
    libraryId: nonBlankString,
    job: pluginJobRecordSchema.nullable(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('plugin.jobs.completed'),
    libraryId: nonBlankString,
    job: pluginJobRecordSchema.nullable(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('plugin.jobs.cancelled'),
    libraryId: nonBlankString,
    job: pluginJobRecordSchema.nullable(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('plugin.jobs.job-paused'),
    libraryId: nonBlankString,
    job: pluginJobRecordSchema.nullable(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('plugin.jobs.resumed'),
    libraryId: nonBlankString,
    job: pluginJobRecordSchema.nullable(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('plugin.jobs.retried'),
    libraryId: nonBlankString,
    job: pluginJobRecordSchema.nullable(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('plugin.jobs.paused'),
    libraryId: nonBlankString,
    pausedCount: z.number().int().nonnegative(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('plugin.derived-fields.materialized'),
    libraryId: nonBlankString,
    writtenCount: z.number().int().nonnegative(),
    fieldKey: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('plugin.derived-fields.queried'),
    libraryId: nonBlankString,
    assetIds: z.array(nonBlankString),
    total: z.number().int().nonnegative(),
    offset: z.number().int().nonnegative(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('plugin.asset-data.value'),
    libraryId: nonBlankString,
    value: z.unknown().nullable(),
    updatedAt: nonBlankString.nullable(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('plugin.asset-data.written'),
    libraryId: nonBlankString,
    updatedAt: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('plugin.asset-data.deleted'),
    libraryId: nonBlankString,
    deleted: z.boolean(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('plugin.asset-data.keys'),
    libraryId: nonBlankString,
    keys: z.array(nonBlankString),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('folder.created'),
    folder: managedFolderSummarySchema,
    historyEntryId: nonBlankString.optional(),
    mutationReceipt: mutationReceiptSchema.optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('folder.renamed'),
    folder: managedFolderSummarySchema,
    historyEntryId: nonBlankString.optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('appearance.updated'),
    target: entityAppearanceTargetSchema,
    appearance: entityAppearanceSchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('folder.cover.updated'),
    folderIds: z.array(nonBlankString).min(1).max(100),
    hasCustomCover: z.boolean(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('linked-folder.directory-created'),
    folder: linkedFolderDirectoryMutationSchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('linked-folder.directory-renamed'),
    folder: linkedFolderDirectoryMutationSchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('folder.cloned'),
    folder: managedFolderSummarySchema,
    clonedFolderCount: z.number().int().nonnegative(),
    clonedAssetCount: z.number().int().nonnegative(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('folder.moved'),
    movedCount: z.number().int().nonnegative(),
    skippedCount: z.number().int().nonnegative(),
    folders: z.array(managedFolderSummarySchema),
    historyEntryId: nonBlankString.optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('folder.list'),
    folders: z.array(managedFolderSummarySchema),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('folder.browse-entries'),
    entries: z.array(folderBrowseEntrySchema),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('folder.filtered-counts'),
    all: z.number().int().nonnegative(),
    root: z.number().int().nonnegative(),
    folders: z.array(z.strictObject({
      folderId: z.string().min(1).max(4096),
      count: z.number().int().nonnegative(),
    })).max(50_000),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('folder.entries'),
    entries: z.array(folderBrowseEntrySchema),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('folder.indexed-bytes'),
    sizes: z.array(z.strictObject({
      folderId: z.string().min(1).max(4096),
      byteSize: z.number().int().nonnegative(),
    })).max(32),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('folder.duplicates'),
    totalGroups: z.number().int().nonnegative(),
    totalDuplicates: z.number().int().nonnegative(),
    reclaimableBytes: z.number().int().nonnegative(),
    truncated: z.boolean(),
    groups: z.array(duplicateAssetGroupSchema).max(200),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('folder.list-trashed'),
    folders: z.array(trashedFolderSummarySchema),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('folder.restored-trashed'),
    restoredFolderCount: z.number().int().nonnegative(),
    restoredAssetCount: z.number().int().nonnegative(),
    folders: z.array(managedFolderSummarySchema),
    historyEntryId: nonBlankString.optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('folder.trashed'),
    folderId: nonBlankString,
    trashedAssetCount: z.number().int().nonnegative(),
    removedFolderCount: z.number().int().nonnegative(),
    tombstoneIds: z.array(nonBlankString).optional(),
    historyEntryId: nonBlankString.optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('folder.deleted-from-disk'),
    folderId: nonBlankString,
    deletedAssetCount: z.number().int().nonnegative(),
    removedFolderCount: z.number().int().nonnegative(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('folder.empty-deleted'),
    deletedFolderIds: z.array(nonBlankString),
    historyEntryId: nonBlankString.optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('linked-folder.removed'),
    folderId: nonBlankString,
    removedAssetCount: z.number().int().nonnegative(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('linked-folder.subtree-deleted'),
    linkedFolderId: nonBlankString,
    relativePath: z.union([z.literal(''), portableRelativePathSchema]),
    deletedAssetCount: z.number().int().nonnegative(),
    failedCount: z.number().int().nonnegative(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('linked-folder.managed-moved'),
    folderId: nonBlankString,
    linkedFolderId: nonBlankString,
    relativePath: portableRelativePathSchema,
    movedAssetCount: z.number().int().nonnegative(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.list'),
    orderedIds: z.array(z.string().min(1)).max(10_000).optional(),
    assets: z.array(assetSummarySchema),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.sequence.created'),
    asset: assetSummarySchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.sequence.dissolved'),
    sequenceId: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.sequence.dissolved-batch'),
    sequenceIds: z.array(nonBlankString).min(1),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.sequence.fps-updated'),
    sequenceId: nonBlankString,
    fps: z.number().min(1).max(240),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.sequence.frames'),
    assetId: nonBlankString,
    sequenceId: nonBlankString,
    fps: z.number().min(1).max(240),
    frames: z.array(assetSummarySchema),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.import.conflicts'),
    plan: importConflictPlanSchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.import.source-failure'),
    plan: importSourceFailurePlanSchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.import.space-required'),
    plan: importSpaceShortagePlanSchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.import.space-cancelled'),
    spaceImportId: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.import.undone'),
    deletedCount: z.number().int().nonnegative(),
    removedFolderCount: z.number().int().nonnegative(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.import.sequence-offer'),
    offer: imageSequenceImportOfferSchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.import.completed'),
    completion: importCompletionSchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.import.abandoned'),
    importId: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.refreshed'),
    changedCount: z.number().int().nonnegative(),
    missingCount: z.number().int().nonnegative(),
    assets: z.array(assetSummarySchema),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.import-linked.completed'),
    linkedFolder: linkedFolderSummarySchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('linked-folder.list'),
    folders: z.array(linkedFolderSummarySchema),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('linked-folder.relinked'),
    linkedFolder: linkedFolderSummarySchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('linked-folder.relink-batch.preview'),
    cancelled: z.boolean(),
    newBaseDir: nonBlankString.nullable(),
    items: z.array(
      z.strictObject({
        folderId: nonBlankString,
        displayName: nonBlankString,
        oldPath: nonBlankString,
        candidatePath: nonBlankString,
        matched: z.boolean(),
      }),
    ),
    matchedCount: z.number().int().nonnegative(),
    unmatchedCount: z.number().int().nonnegative(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('linked-folder.relink-batch.applied'),
    relinkedFolders: z.array(linkedFolderSummarySchema),
    relinkedCount: z.number().int().nonnegative(),
    failedCount: z.number().int().nonnegative(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('linked-folder.rules'),
    rules: z.array(linkedFolderRuleSchema),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('linked-folder.rules.updated'),
    rules: z.array(linkedFolderRuleSchema),
    hiddenCount: z.number().int().nonnegative(),
    restoredCount: z.number().int().nonnegative(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('ignore.list'),
    paths: z.array(ignoredPathSchema),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('ignore.gitignore'),
    content: z.string(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('ignore.gitignore.updated'),
    content: z.string(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('ignore.gitignore.preview'),
    preview: gitignorePreviewSchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('ignore.updated'),
    ignored: z.boolean(),
    path: ignoredPathSchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('linked-folder.assets.copied'),
    copiedCount: z.number().int().nonnegative(),
    skippedCount: z.number().int().nonnegative(),
    assets: z.array(assetSummarySchema),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('linked-folder.converted'),
    managedFolderId: nonBlankString,
    convertedCount: z.number().int().nonnegative(),
    assets: z.array(assetSummarySchema),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('tag.list'),
    tags: z.array(tagSummarySchema),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('tag.created'),
    tag: tagSummarySchema,
    historyEntryId: nonBlankString.optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('tag.renamed'),
    tag: tagSummarySchema,
    historyEntryId: nonBlankString.optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('tag.deleted'),
    tagId: nonBlankString,
    historyEntryId: nonBlankString.optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('tag.deleted-many'),
    deletedTagIds: z.array(nonBlankString),
    historyEntryId: nonBlankString.optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('tag.merged'),
    tag: tagSummarySchema,
    mergedTagIds: z.array(nonBlankString),
    historyEntryId: nonBlankString.optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('tag.cooccurrence'),
    graph: tagCooccurrenceGraphSchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('tag.assigned'),
    assignedCount: z.number().int().nonnegative(),
    skipped: z.array(tagOperationSkipSchema),
    historyEntryId: nonBlankString.optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('tag.removed'),
    removedCount: z.number().int().nonnegative(),
    skipped: z.array(tagOperationSkipSchema),
    historyEntryId: nonBlankString.optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('collection.list'),
    collections: z.array(collectionSummarySchema),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('collection.created'),
    collection: collectionSummarySchema,
    historyEntryId: nonBlankString.optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('collection.updated'),
    collection: collectionSummarySchema,
    historyEntryId: nonBlankString.optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('collection.reordered'),
    orderedCollectionIds: z.array(nonBlankString),
    historyEntryId: nonBlankString.optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('collection.deleted'),
    collectionId: nonBlankString,
    historyEntryId: nonBlankString.optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('collection.assets.added'),
    collectionId: nonBlankString,
    historyEntryId: nonBlankString.optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('collection.assets.removed'),
    collectionId: nonBlankString,
    historyEntryId: nonBlankString.optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('collection.assets.reordered'),
    collectionId: nonBlankString,
    historyEntryId: nonBlankString.optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('collection.assets.list'),
    assets: z.array(assetSummarySchema),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('collection.assets.memberships'),
    memberships: z.array(
      z.strictObject({
        assetId: nonBlankString,
        collectionId: nonBlankString,
      }),
    ),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.metadata.got'),
    metadata: assetMetadataResultSchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.extracted-metadata.got'),
    result: extractedMetadataResultSchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.extracted-metadata.got-many'),
    items: z.array(extractedMetadataResultSchema),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.color-space.updated'),
    assetId: nonBlankString,
    colorSpaceOverride: nonBlankString.nullable(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.metadata.updated'),
    metadata: assetMetadataResultSchema,
    historyEntryId: nonBlankString.optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.metadata.updated-many'),
    metadata: z.array(assetMetadataResultSchema).min(1),
    historyEntryId: nonBlankString.optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.metadata.backfilled'),
    backfilledCount: z.number().int().nonnegative(),
  }),
  z.strictObject({
    // Batch rating result; skips reuse the tag batch operation shape so the
    // renderer can share the same reason-code wording (REQ-MENU-007).
    ok: z.literal(true),
    type: z.literal('asset.rating.updated'),
    updatedCount: z.number().int().nonnegative(),
    skipped: z.array(tagOperationSkipSchema),
    historyEntryId: nonBlankString.optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('smart-collection.list'),
    collections: z.array(smartCollectionSummarySchema),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('smart-collection.created'),
    collection: smartCollectionSummarySchema,
    historyEntryId: nonBlankString.optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('smart-collection.updated'),
    collection: smartCollectionSummarySchema,
    historyEntryId: nonBlankString.optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('smart-collection.deleted'),
    collectionId: nonBlankString,
    historyEntryId: nonBlankString.optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('smart-collection.executed'),
    items: z.array(assetSummarySchema),
    total: z.number().int().nonnegative(),
    offset: z.number().int().nonnegative(),
    /** Serpent-ws4k: present when the request used idsOnly (select-all). */
    assetIds: z.array(nonBlankString).optional(),
    layout: z.array(browseLayoutEntrySchema).optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.search.result'),
    items: z.array(assetSummarySchema),
    total: z.number().int().nonnegative(),
    offset: z.number().int().nonnegative(),
    snippets: z.array(
      z.strictObject({
        assetId: nonBlankString,
        text: nonBlankString,
      }),
    ).optional(),
    /** Serpent-ws4k: present when the request used idsOnly (select-all). */
    assetIds: z.array(nonBlankString).optional(),
    layout: z.array(browseLayoutEntrySchema).optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('browse.session.opened'),
    sessionId: nonBlankString,
    libraryGeneration: z.number().int().nonnegative(),
    changeSequence: z.number().int().nonnegative(),
    catalogSequence: z.number().int().nonnegative().optional(),
    snapshotGeneration: z.number().int().nonnegative().nullable().optional(),
    queryFingerprint: z.string().regex(/^[a-f0-9]{64}$/u),
    items: z.array(assetSummarySchema),
    total: z.number().int().nonnegative(),
    offset: z.number().int().nonnegative(),
    snippets: z.array(z.strictObject({
      assetId: nonBlankString,
      text: z.string().max(4_000),
    })).optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('browse.session.page'),
    sessionId: nonBlankString,
    changeSequence: z.number().int().nonnegative(),
    catalogSequence: z.number().int().nonnegative().optional(),
    snapshotGeneration: z.number().int().nonnegative().nullable().optional(),
    items: z.array(assetSummarySchema),
    total: z.number().int().nonnegative(),
    offset: z.number().int().nonnegative(),
    snippets: z.array(z.strictObject({
      assetId: nonBlankString,
      text: z.string().max(4_000),
    })).optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('browse.session.ids'),
    libraryId: nonBlankString,
    sessionId: nonBlankString,
    changeSequence: z.number().int().nonnegative(),
    catalogSequence: z.number().int().nonnegative().optional(),
    snapshotGeneration: z.number().int().nonnegative().nullable().optional(),
    assetIds: z.array(nonBlankString).max(100_000),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('browse.session.stale'),
    sessionId: nonBlankString,
    reason: z.enum(['library-generation', 'change-sequence', 'catalog-sequence', 'missing']),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('browse.session.closed'),
    sessionId: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('library.navigation-summary'),
    summary: libraryNavigationSummarySchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.trashed'),
    trashedCount: z.number().int().nonnegative(),
    operationId: nonBlankString,
    historyEntryId: nonBlankString.optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('selection.trashed'),
    trashedAssetCount: z.number().int().nonnegative(),
    trashedFolderCount: z.number().int().nonnegative(),
    removedFolderCount: z.number().int().nonnegative(),
    historyEntryId: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.content.replaced'),
    assetId: nonBlankString,
    revisionId: nonBlankString,
    byteSize: z.number().int().nonnegative(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.content.staged'),
    assetId: nonBlankString,
    stagingToken: nonBlankString,
    byteSize: z.number().int().nonnegative(),
    complete: z.boolean(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.content.batch-replaced'),
    operationId: nonBlankString,
    items: z.array(z.strictObject({
      assetId: nonBlankString,
      revisionId: nonBlankString,
      byteSize: z.number().int().nonnegative(),
    })).min(1),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.content.read'),
    assetId: nonBlankString,
    revisionId: nonBlankString,
    byteSize: z.number().int().nonnegative(),
    dataBase64: z.string(),
    truncated: z.boolean(),
    mimeType: z.string().nullable(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.restored'),
    restoredCount: z.number().int().nonnegative(),
    assets: z.array(assetSummarySchema),
    historyEntryId: nonBlankString.optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.restore-previewed'),
    hasNameConflicts: z.boolean(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.moved'),
    movedCount: z.number().int().nonnegative(),
    skippedCount: z.number().int().nonnegative(),
    operationId: nonBlankString.nullable(),
    historyEntryId: nonBlankString.optional(),
    assets: z.array(assetSummarySchema),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.move-undone'),
    undoneCount: z.number().int().nonnegative(),
    skippedCount: z.number().int().nonnegative(),
    assets: z.array(assetSummarySchema),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.trash-undone'),
    restoredCount: z.number().int().nonnegative(),
    skippedCount: z.number().int().nonnegative(),
    assets: z.array(assetSummarySchema),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.copied'),
    copiedCount: z.number().int().nonnegative(),
    skippedCount: z.number().int().nonnegative(),
    operationId: nonBlankString.nullable(),
    historyEntryId: nonBlankString.optional(),
    assets: z.array(assetSummarySchema),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.copy-undone'),
    undoneCount: z.number().int().nonnegative(),
    skippedCount: z.number().int().nonnegative(),
    assets: z.array(assetSummarySchema),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.file-renamed'),
    asset: assetSummarySchema,
    historyEntryId: nonBlankString.optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.files-renamed'),
    renamedCount: z.number().int().nonnegative(),
    skipped: z.array(z.strictObject({
      assetId: nonBlankString,
      reason: z.enum(['asset_not_found', 'asset_unavailable', 'name_conflict', 'invalid_name']),
    })),
    assets: z.array(assetSummarySchema),
    historyEntryId: nonBlankString.optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.restored-if-original-vacant'),
    restoredCount: z.number().int().nonnegative(),
    skippedCount: z.number().int().nonnegative(),
    skipped: z.array(z.strictObject({
      assetId: nonBlankString,
      reason: z.enum(['original_folder_missing', 'name_conflict', 'trash_file_missing']),
    })),
    assets: z.array(assetSummarySchema),
    historyEntryId: nonBlankString.optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.palette.aggregated-recent'),
    days: z.number().int().positive(),
    assetCount: z.number().int().nonnegative(),
    paletteAssetCount: z.number().int().nonnegative(),
    colors: z.array(z.strictObject({
      hex: z.string().regex(/^#[0-9A-F]{6}$/u),
      weight: z.number().min(0).max(1),
      assetCount: z.number().int().positive(),
    })),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('automation.file-operation-planned'),
    libraryId: nonBlankString,
    operation: z.enum(['trash', 'replace-content', 'move', 'copy', 'rename-file', 'rename-files', 'restore-if-original-vacant']),
    planHash: z.string().regex(/^[a-f0-9]{64}$/u),
    changeSequence: z.number().int().nonnegative(),
    targetCount: z.number().int().positive(),
    executableCount: z.number().int().nonnegative(),
    blockedCount: z.number().int().nonnegative(),
    conflictCount: z.number().int().nonnegative(),
    undoSupported: z.boolean(),
    assetStates: z.array(z.strictObject({
      assetId: nonBlankString,
      stateToken: z.string().regex(/^[a-f0-9]{64}$/u),
    })).min(1),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('automation.file-import-planned'),
    plan: automationImportPlanSchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.zip.listed'),
    assetId: nonBlankString,
    revisionId: nonBlankString,
    status: z.enum(['ready', 'unreadable']),
    truncated: z.boolean(),
    files: z.array(z.strictObject({
      index: z.number().int().nonnegative(),
      name: z.string().min(1).max(1_024),
      uncompressedSize: z.number().int().nonnegative(),
    })).max(4_000),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.zip.entry'),
    assetId: nonBlankString,
    index: z.number().int().nonnegative(),
    name: z.string().min(1).max(1_024),
    uncompressedSize: z.number().int().nonnegative(),
    kind: z.enum(['image', 'text', 'unavailable']),
    mimeType: z.string().min(1).max(128).optional(),
    bytesBase64: z.string().max(18_000_000).optional(),
    text: z.string().max(600_000).optional(),
    truncated: z.boolean().optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.text.read'),
    assetId: nonBlankString,
    revisionId: nonBlankString,
    content: z.string(),
    truncated: z.boolean(),
    byteSize: z.number().int().nonnegative(),
    lineCount: z.number().int().positive(),
    editable: z.boolean(),
    mimeType: z.string(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.text.created'),
    asset: assetSummarySchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.text.saved'),
    asset: assetSummarySchema,
    revisionId: nonBlankString,
    byteSize: z.number().int().nonnegative(),
    lineCount: z.number().int().positive(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.deleted-permanent'),
    deletedCount: z.number().int().nonnegative(),
    skippedCount: z.number().int().nonnegative(),
    semanticCleanupPending: z.boolean().optional(),
    skippedReasons: z.array(z.strictObject({
      assetId: nonBlankString,
      reason: publicErrorReasonSchema,
    })),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.deleted-from-disk'),
    deletedCount: z.number().int().nonnegative(),
    failedCount: z.number().int().nonnegative(),
    failures: z.array(z.strictObject({
      assetId: nonBlankString,
      reason: publicErrorReasonSchema,
    })),
    semanticCleanupPending: z.boolean().optional(),
  }).refine((result) => result.failedCount === result.failures.length, {
    message: 'failedCount must match failures length.',
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.deleted-linked'),
    deletedCount: z.number().int().nonnegative(),
    semanticCleanupPending: z.boolean().optional(),
    failedCount: z.number().int().nonnegative(),
    failures: z.array(z.strictObject({
      assetId: nonBlankString,
      reason: publicErrorReasonSchema,
    })),
  }).refine((result) => result.failedCount === result.failures.length, {
    message: 'failedCount must match failures length.',
    path: ['failedCount'],
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.list-trash'),
    assets: z.array(assetSummarySchema),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.purge-trash'),
    purgedCount: z.number().int().nonnegative(),
    skippedCount: z.number().int().nonnegative(),
    semanticCleanupPending: z.boolean().optional(),
    failures: z.array(z.strictObject({
      assetId: nonBlankString,
      reason: publicErrorReasonSchema,
    })),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.relinked'),
    asset: assetSummarySchema,
    batchFollowUpRoot: z.string().min(1),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.relink-batch.applied'),
    restoredCount: z.number().int().nonnegative(),
    unchangedMissingCount: z.number().int().nonnegative(),
    assets: z.array(assetSummarySchema),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('extension.asset-saved'),
    asset: assetSummarySchema,
    duplicate: z.literal(true).optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.analyzed'),
    assetId: nonBlankString,
    generatedFields: z.strictObject({
      description: nonBlankString.optional(),
      tags: z.array(nonBlankString).optional(),
      rating: z.number().int().min(1).max(5).optional(),
    }),
    modelVersion: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.analyze-unsupported'),
    assetId: nonBlankString,
    reason: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.analyze-queued'),
    assetId: nonBlankString,
    enqueued: z.number().int().positive(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('assets.analyze-queued'),
    assetIds: z.array(nonBlankString).min(1),
    // A batch containing only assets that already have AI content is a valid
    // no-op.  Keep the response successful so the renderer can report the
    // skipped assets without turning an idempotent request into a failure.
    jobIds: z.array(nonBlankString),
    skippedAssetIds: z.array(nonBlankString),
    enqueued: z.number().int().nonnegative(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.thumbnail.generated'),
    assetId: nonBlankString,
    // Mirrors media.thumbnail.generated: no artifact for model assets
    // (no Worker raster generator; Serpent-fu2i).
    artifactId: nonBlankString.optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.preview.resolved'),
    assetId: nonBlankString,
    mediaType: z.enum(['image', 'video', 'audio', 'text', 'model', 'document', 'font', 'webpage', 'other']),
    status: z.enum(['ready', 'pending', 'failed', 'missing']),
    kind: z.enum(['thumbnail', 'webm_proxy', 'audio_proxy']),
    url: nonBlankString.optional(),
    posterUrl: nonBlankString.optional(),
    /** serpent:// URL serving the extracted motion-photo video, when ready. */
    liveUrl: nonBlankString.optional(),
    errorCode: nonBlankString.optional(),
    playbackMode: z.enum(['source', 'proxy']).optional(),
    sourceMimeType: nonBlankString.optional(),
    sourceContainer: z.enum(['mp4', 'mov', 'webm']).optional(),
    sourceCodecs: z.array(nonBlankString).optional(),
    playbackToken: nonBlankString.optional(),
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
    type: z.literal('asset.open-external.requested'),
    assetId: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.open-with.requested'),
    assetId: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.reveal-in-folder.requested'),
    assetId: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.copy-file-path.requested'),
    assetId: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.copy-files.requested'),
    assetIds: z.array(nonBlankString),
    folderIds: z.array(nonBlankString).optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.clipboard-state'),
    cutAssetIds: z.array(nonBlankString),
    cutFolderIds: z.array(nonBlankString).optional(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.dropped-paths.resolved'),
    assetIds: z.array(nonBlankString),
  }),
  // Folder shell-action acknowledgements carry only the folder id; the
  // absolute path stays on the Worker→Main boundary (REQ-COMMAND-003).
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('folder.open-in-file-manager.requested'),
    folderId: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('folder.open-with.requested'),
    folderId: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('folder.copy-path.requested'),
    folderId: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('folder.copy.requested'),
    folderId: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.preview.closed'),
    assetId: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.preview-error.recorded'),
    assetId: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.retry-artifact.started'),
    assetId: nonBlankString,
    kind: nonBlankString,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('library.thumbnails.regenerate-started'),
    mode: z.enum(['needed', 'all']),
    scanned: z.number().int().nonnegative(),
    queued: z.number().int().nonnegative(),
    skipped: z.number().int().nonnegative(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('ai.content.cleared'),
    libraryId: nonBlankString,
    clearedCount: z.number().int().nonnegative(),
    affectedAssetIds: z.array(nonBlankString),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('ai.jobs.paused'),
    libraryId: nonBlankString,
    pausedCount: z.number().int().nonnegative(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('ai.jobs.resumed'),
    libraryId: nonBlankString,
    resumedCount: z.number().int().nonnegative(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('ai.jobs.cancelled'),
    libraryId: nonBlankString,
    cancelledCount: z.number().int().nonnegative(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('ai.jobs.retried'),
    libraryId: nonBlankString,
    retriedCount: z.number().int().nonnegative(),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('ai.jobs.status'),
    libraryId: nonBlankString,
    ...mediaJobCountsShape,
    jobs: z.array(aiJobSchema),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('ai.config.saved'),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('ai.profiles.saved'),
    id: z.string().regex(/^ai_[a-f0-9]{24}$/u),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('ai.profiles.activated'),
    id: z.string().regex(/^ai_[a-f0-9]{24}$/u),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('ai.profiles.deleted'),
    id: z.string().regex(/^ai_[a-f0-9]{24}$/u),
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.import-eagle.completed'),
    result: eagleImportResultSchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.import-billfish.completed'),
    result: billfishImportResultSchema,
  }),
] as const;
