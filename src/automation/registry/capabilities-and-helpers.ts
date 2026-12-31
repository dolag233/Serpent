import {
  z,
} from 'zod';
import {
  assetMetadataResultSchema,
  assetSummarySchema,
  collectionSummarySchema,
  extractedMetadataResultSchema,
  linkedFolderSummarySchema,
  linkedFolderRuleSchema,
  managedFolderSummarySchema,
  smartCollectionSummarySchema,
  tagSummarySchema,
} from '../../shared/asset-types';
import type {
  WorkerCommand,
} from '../../shared/protocol/requests';
import {
  resolvedModelMaterialsConfigSchema,
} from '../../shared/model-materials';
import {
  aiJobSchema,
  importCompletionSchema,
  importConflictPlanSchema,
  internalLibrarySummarySchema,
  tagOperationSkipSchema,
  mediaJobSchema,
  historyStatusSchema,
  type WorkerResult,
} from '../../shared/protocol/responses';

export const AUTOMATION_API_VERSION = 1 as const;

export const AUTOMATION_DEFAULT_PAGE_SIZE = 50;

export const AUTOMATION_MAX_PAGE_SIZE = 200;

export const nonBlankString = z.string().min(1).refine((value) => value.trim().length > 0, {
  message: 'Value must not be blank.',
});

export const idempotencyKeySchema = nonBlankString.max(128);

export const noInputSchema = z.strictObject({});

export const paginationInputFields = {
  limit: z.number().int().positive().max(AUTOMATION_MAX_PAGE_SIZE)
    .default(AUTOMATION_DEFAULT_PAGE_SIZE),
  offset: z.number().int().nonnegative().default(0),
};

export type PaginationInput = z.infer<z.ZodObject<typeof paginationInputFields>>;

export function paginatedInputSchema<Shape extends z.ZodRawShape>(shape: Shape) {
  return z.strictObject({ ...shape, ...paginationInputFields });
}

export function paginatedResultSchema<Item extends z.ZodType>(itemSchema: Item) {
  return z.strictObject({
    items: z.array(itemSchema).max(AUTOMATION_MAX_PAGE_SIZE),
    total: z.number().int().nonnegative(),
    offset: z.number().int().nonnegative(),
    limit: z.number().int().positive().max(AUTOMATION_MAX_PAGE_SIZE),
    hasMore: z.boolean(),
  });
}

export function pageFromCompleteList<Item>(
  items: readonly Item[],
  input: PaginationInput,
): { items: Item[]; total: number; offset: number; limit: number; hasMore: boolean } {
  const page = items.slice(input.offset, input.offset + input.limit);
  return {
    items: page,
    total: items.length,
    offset: input.offset,
    limit: input.limit,
    hasMore: input.offset + page.length < items.length,
  };
}

export function pageFromWorkerPage<Item>(
  items: readonly Item[],
  total: number,
  input: PaginationInput,
): { items: Item[]; total: number; offset: number; limit: number; hasMore: boolean } {
  const page = items.slice(0, input.limit);
  return {
    items: page,
    total,
    offset: input.offset,
    limit: input.limit,
    hasMore: input.offset + page.length < total,
  };
}

export const automationSourceSchema = z.enum([
  'desktop-console',
  'script',
  'mcp',
  'test',
  'plugin',
]);

export type AutomationSource = z.infer<typeof automationSourceSchema>;

export const automationCapabilitySchema = z.enum([
  'library.create',
  'library.read',
  'history.write',
  'folder.read',
  'folder.write',
  'asset.read',
  'content.read',
  'content.write',
  'metadata.read',
  'tag.read',
  'collection.read',
  'job.read',
  'metadata.write',
  'tag.write',
  'collection.write',
  'ai.enqueue',
  'job.manage',
  'file.import',
  'file.move',
  'file.rename',
  'trash.write',
  'clipboard.read',
  'clipboard.write',
  'ui.notify',
  'ui.dialogs',
  'ui.workspace',
  'media.binaries',
]);

export type AutomationCapability = z.infer<typeof automationCapabilitySchema>;

export type AutomationRiskTier = 'safe' | 'controlled' | 'critical';

export interface AutomationCapabilityDefinition {
  capability: AutomationCapability;
  displayName: string;
  description: string;
  riskTier: Exclude<AutomationRiskTier, 'critical'>;
  defaultPolicy: 'allow' | 'ask';
  canPersist: boolean;
}

export const automationCapabilityRegistry = [
  {
    capability: 'library.create',
    displayName: '创建资源库',
    description: '创建并打开一个新的资源库。',
    riskTier: 'controlled',
    defaultPolicy: 'ask',
    canPersist: true,
  },
  {
    capability: 'library.read',
    displayName: '读取资源库',
    description: '读取资源库的结构和状态。',
    riskTier: 'safe',
    defaultPolicy: 'allow',
    canPersist: false,
  },
  {
    capability: 'history.write',
    displayName: '撤回和重做历史',
    description: '执行资源库操作历史的撤回或重做；可能修改文件、元数据和组织关系。',
    riskTier: 'controlled',
    defaultPolicy: 'ask',
    canPersist: true,
  },
  {
    capability: 'folder.read',
    displayName: '读取文件夹',
    description: '读取资源库文件夹和链接文件夹。',
    riskTier: 'safe',
    defaultPolicy: 'allow',
    canPersist: false,
  },
  {
    capability: 'folder.write',
    displayName: '修改文件夹',
    description: '创建或修改资源库中的文件夹。',
    riskTier: 'controlled',
    defaultPolicy: 'ask',
    canPersist: true,
  },
  {
    capability: 'asset.read',
    displayName: '读取资产',
    description: '读取资产列表、搜索结果和资产状态。',
    riskTier: 'safe',
    defaultPolicy: 'allow',
    canPersist: false,
  },
  {
    capability: 'content.read',
    displayName: '读取资产内容',
    description: '读取资产内容或内容派生信息。',
    riskTier: 'safe',
    defaultPolicy: 'allow',
    canPersist: false,
  },
  {
    capability: 'content.write',
    displayName: '修改资产内容',
    description: '替换、暂存或修改受 Serpent 管理的资产文件。',
    riskTier: 'controlled',
    defaultPolicy: 'ask',
    canPersist: true,
  },
  {
    capability: 'metadata.read',
    displayName: '读取元数据',
    description: '读取资产的元数据和 AI 内容。',
    riskTier: 'safe',
    defaultPolicy: 'allow',
    canPersist: false,
  },
  {
    capability: 'tag.read',
    displayName: '读取标签',
    description: '读取标签及其使用关系。',
    riskTier: 'safe',
    defaultPolicy: 'allow',
    canPersist: false,
  },
  {
    capability: 'collection.read',
    displayName: '读取合集',
    description: '读取合集及其成员关系。',
    riskTier: 'safe',
    defaultPolicy: 'allow',
    canPersist: false,
  },
  {
    capability: 'job.read',
    displayName: '读取任务',
    description: '读取媒体、AI 和其他后台任务状态。',
    riskTier: 'safe',
    defaultPolicy: 'allow',
    canPersist: false,
  },
  {
    capability: 'metadata.write',
    displayName: '修改元数据',
    description: '修改描述、评分、喜欢和其他资产元数据。',
    riskTier: 'controlled',
    defaultPolicy: 'ask',
    canPersist: true,
  },
  {
    capability: 'tag.write',
    displayName: '修改标签',
    description: '创建、分配或移除标签。',
    riskTier: 'controlled',
    defaultPolicy: 'ask',
    canPersist: true,
  },
  {
    capability: 'collection.write',
    displayName: '修改合集',
    description: '创建合集或修改合集成员关系。',
    riskTier: 'controlled',
    defaultPolicy: 'ask',
    canPersist: true,
  },
  {
    capability: 'ai.enqueue',
    displayName: '发起 AI 分析',
    description: '将资产加入 AI 分析队列。',
    riskTier: 'controlled',
    defaultPolicy: 'ask',
    canPersist: true,
  },
  {
    capability: 'job.manage',
    displayName: '管理后台任务',
    description: '暂停、恢复或取消后台任务。',
    riskTier: 'controlled',
    defaultPolicy: 'ask',
    canPersist: true,
  },
  {
    capability: 'file.import',
    displayName: '导入文件',
    description: '从用户选择的磁盘位置导入文件或文件夹。',
    riskTier: 'controlled',
    defaultPolicy: 'ask',
    canPersist: true,
  },
  {
    capability: 'file.move',
    displayName: '移动文件',
    description: '移动受 Serpent 管理的资产文件。',
    riskTier: 'controlled',
    defaultPolicy: 'ask',
    canPersist: true,
  },
  {
    capability: 'file.rename',
    displayName: '重命名文件',
    description: '重命名受 Serpent 管理的资产文件。',
    riskTier: 'controlled',
    defaultPolicy: 'ask',
    canPersist: true,
  },
  {
    capability: 'trash.write',
    displayName: '移入回收站',
    description: '将资产移入 Serpent 回收站，以便后续恢复或清理。',
    riskTier: 'controlled',
    defaultPolicy: 'ask',
    canPersist: true,
  },
  {
    capability: 'clipboard.read',
    displayName: '读取剪贴板资产关联',
    description: '读取当前系统剪贴板内属于已打开资源库的资产引用。',
    riskTier: 'controlled',
    defaultPolicy: 'ask',
    canPersist: true,
  },
  {
    capability: 'clipboard.write',
    displayName: '写入剪贴板',
    description: '将资产路径等结果写入操作系统剪贴板。',
    riskTier: 'controlled',
    defaultPolicy: 'ask',
    canPersist: true,
  },
  {
    capability: 'ui.notify',
    displayName: '向桌面显示提示',
    description: '在 Serpent 桌面显示受限的信息提示。',
    riskTier: 'safe',
    defaultPolicy: 'allow',
    canPersist: false,
  },
  {
    capability: 'ui.dialogs',
    displayName: '打开插件设置对话框',
    description: '在 Serpent 桌面弹出该插件声明的模态设置对话框并读取其提交结果。',
    riskTier: 'controlled',
    defaultPolicy: 'ask',
    canPersist: true,
  },
  {
    capability: 'ui.workspace',
    displayName: '导航桌面工作区视图',
    description: '在 Serpent 桌面定位选中资产、打开查看器或切换到插件侧栏视图。',
    riskTier: 'safe',
    defaultPolicy: 'allow',
    canPersist: false,
  },
  {
    capability: 'media.binaries',
    displayName: '获取宿主媒体可执行文件路径',
    description: '读取宿主解析的 FFmpeg/ffprobe 可执行文件路径（不授予任意路径或库文件访问）。',
    riskTier: 'safe',
    defaultPolicy: 'allow',
    canPersist: false,
  },
] as const satisfies readonly AutomationCapabilityDefinition[];

export type AutomationCriticalOperationId =
  | 'library.delete-from-disk'
  | 'folder.delete-from-disk'
  | 'linked-folder.delete-from-disk'
  | 'asset.delete-from-disk'
  | 'asset.delete-permanent'
  | 'asset.delete-linked-source'
  | 'trash.purge';

export interface AutomationCriticalOperationDefinition {
  operation: AutomationCriticalOperationId;
  displayName: string;
  description: string;
  riskTier: 'critical';
  canPersist: false;
  exposedToMcp: boolean;
}

export const automationCriticalOperationRegistry = [
  {
    operation: 'library.delete-from-disk',
    displayName: '从磁盘删除资源库',
    description: '删除整个资源库目录；链接源目录不属于删除范围。',
    riskTier: 'critical',
    canPersist: false,
    exposedToMcp: true,
  },
  {
    operation: 'folder.delete-from-disk',
    displayName: '从磁盘删除文件夹',
    description: '删除文件夹及其托管资产；不会进入应用回收站。',
    riskTier: 'critical',
    canPersist: false,
    exposedToMcp: false,
  },
  {
    operation: 'linked-folder.delete-from-disk',
    displayName: '从磁盘删除链接文件夹内容',
    description: '删除链接文件夹子树的源文件；不删除链接规则本身。',
    riskTier: 'critical',
    canPersist: false,
    exposedToMcp: false,
  },
  {
    operation: 'asset.delete-from-disk',
    displayName: '从磁盘删除资产',
    description: '永久删除所选资产文件，不进入应用回收站。',
    riskTier: 'critical',
    canPersist: false,
    exposedToMcp: false,
  },
  {
    operation: 'asset.delete-permanent',
    displayName: '永久删除回收站资产',
    description: '从应用回收站中永久删除所选资产。',
    riskTier: 'critical',
    canPersist: false,
    exposedToMcp: true,
  },
  {
    operation: 'asset.delete-linked-source',
    displayName: '删除链接资产源文件',
    description: '永久删除链接资产对应的源文件。',
    riskTier: 'critical',
    canPersist: false,
    exposedToMcp: false,
  },
  {
    operation: 'trash.purge',
    displayName: '清空回收站',
    description: '永久删除应用回收站中的全部资产。',
    riskTier: 'critical',
    canPersist: false,
    exposedToMcp: false,
  },
] as const satisfies readonly AutomationCriticalOperationDefinition[];

const automationCapabilityDefinitionsById = new Map<string, AutomationCapabilityDefinition>(
  automationCapabilityRegistry.map((definition) => [definition.capability, definition]),
);

if (automationCapabilityDefinitionsById.size !== automationCapabilityRegistry.length
  || automationCapabilityDefinitionsById.size !== automationCapabilitySchema.options.length
  || automationCapabilitySchema.options.some((capability) => !automationCapabilityDefinitionsById.has(capability))) {
  throw new Error('Automation capability registry is incomplete or contains duplicate IDs.');
}

export function getAutomationCapabilityDefinition(
  capability: string,
): AutomationCapabilityDefinition | undefined {
  return automationCapabilityDefinitionsById.get(capability);
}

export interface AutomationFileOperationPlanProof {
  planHash: string;
  expectedChangeSequence: number;
  assetStates: Array<{ assetId: string; stateToken: string }>;
  importPlan?: {
    planHash: string;
    expectedChangeSequence: number;
    sourceStates: Array<{ sourcePath: string; stateToken: string }>;
  };
}

export type AutomationImpact = 'read' | 'metadata-write' | 'file-write' | 'destructive' | 'external-effect';

export type AutomationApprovalPolicy = 'none' | 'execution' | 'plan' | 'forbidden';

export type AutomationAtomicity = 'single-transaction' | 'recoverable-file-operation' | 'best-effort';

export type AutomationHistoryPolicy = 'none' | 'reversible' | 'barrier';

export type AutomationHistoryGroup = 'single-command' | 'execution';

export interface AutomationHistoryDescriptor {
  policy: AutomationHistoryPolicy;
  recipeKind?: string;
  group?: AutomationHistoryGroup;
}

export const libraryCreateWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('library.opened'),
  library: internalLibrarySummarySchema,
});

export const libraryClosedWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('library.closed'),
  libraryId: nonBlankString,
});

export const libraryRenamedWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('library.renamed'),
  library: internalLibrarySummarySchema,
});

export const libraryDeletedWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('library.deleted'),
  libraryId: nonBlankString,
  displayName: nonBlankString,
  libraryPath: nonBlankString,
});

export const libraryExportedWorkerResultSchema = z.strictObject({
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
});

export const libraryImportedWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('library.imported'),
  importId: nonBlankString,
  libraryId: nonBlankString,
  displayName: nonBlankString,
  libraryPath: nonBlankString,
});

export const fileImportWorkerResultSchema = z.union([
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.import.conflicts'),
    plan: importConflictPlanSchema,
  }),
  z.strictObject({
    ok: z.literal(true),
    type: z.literal('asset.import.completed'),
    completion: importCompletionSchema,
  }),
]);

export const libraryListWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('library.list'),
  libraries: z.array(internalLibrarySummarySchema),
});

export const libraryChangeSequenceWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('library.change-sequence'),
  libraryId: nonBlankString,
  changeSequence: z.number().int().nonnegative(),
});

export const historyStatusWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('history.status'),
  status: historyStatusSchema,
});

export const historyUndoneWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('history.undone'),
  historyEntryId: nonBlankString,
  affectedCount: z.number().int().nonnegative(),
  status: historyStatusSchema,
});

export const historyRedoneWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('history.redone'),
  historyEntryId: nonBlankString,
  affectedCount: z.number().int().nonnegative(),
  status: historyStatusSchema,
});

export const folderListWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('folder.list'),
  folders: z.array(managedFolderSummarySchema),
});

export const linkedFolderListWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('linked-folder.list'),
  folders: z.array(linkedFolderSummarySchema),
});

export const assetListWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('asset.list'),
  orderedIds: z.array(z.string().min(1)).max(10_000).optional(),
  assets: z.array(assetSummarySchema),
});

export const automationImageSequenceSummarySchema = z.strictObject({
  sequenceId: nonBlankString,
  fps: z.number().min(1).max(240),
  frameCount: z.number().int().min(3),
});

export const automationAssetSummarySchema = assetSummarySchema.extend({
  sequence: automationImageSequenceSummarySchema.nullable().optional(),
});

export function automationAssetSummary(
  asset: z.infer<typeof assetSummarySchema>,
): z.infer<typeof automationAssetSummarySchema> {
  return {
    ...asset,
    ...(asset.sequence === undefined
      ? {}
      : {
        sequence: asset.sequence === null
          ? null
          : {
            sequenceId: asset.sequence.sequenceId,
            fps: asset.sequence.fps,
            frameCount: asset.sequence.frameCount,
          },
      }),
  };
}

export const assetMetadataWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('asset.metadata.got'),
  metadata: assetMetadataResultSchema,
});

export const assetAiContentWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('ai.content.got'),
  assetId: nonBlankString,
  description: z.string().nullable(),
  tags: z.array(nonBlankString),
  rating: z.number().int().min(1).max(5).nullable(),
  modelVersion: nonBlankString.nullable(),
});

export const assetExtractedMetadataWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('asset.extracted-metadata.got'),
  result: extractedMetadataResultSchema,
});

export const modelMaterialsWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('model.materials.resolved'),
  assetId: nonBlankString,
  materials: resolvedModelMaterialsConfigSchema,
});

export const assetSearchWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('asset.search.result'),
  items: z.array(assetSummarySchema),
  total: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative(),
  snippets: z.array(z.strictObject({
    assetId: nonBlankString,
    text: nonBlankString,
  })).optional(),
});

export const assetRatingWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('asset.rating.updated'),
  updatedCount: z.number().int().nonnegative(),
  skipped: z.array(tagOperationSkipSchema),
  historyEntryId: nonBlankString.optional(),
});

export const mediaAssetPathsWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('media.asset-paths'),
  assetIds: z.array(nonBlankString).min(1),
  absolutePaths: z.array(nonBlankString).min(1),
});

export const assetTrashWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('asset.trashed'),
  trashedCount: z.number().int().nonnegative(),
  operationId: nonBlankString,
  historyEntryId: nonBlankString.optional(),
});

export const assetDeletePermanentWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('asset.deleted-permanent'),
  deletedCount: z.number().int().nonnegative(),
  skippedCount: z.number().int().nonnegative(),
  skippedReasons: z.array(nonBlankString),
});

export const assetContentReplaceWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('asset.content.replaced'),
  assetId: nonBlankString,
  revisionId: nonBlankString,
  byteSize: z.number().int().nonnegative(),
});

export const assetContentStageWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('asset.content.staged'),
  assetId: nonBlankString,
  stagingToken: nonBlankString,
  byteSize: z.number().int().nonnegative(),
  complete: z.boolean(),
});

export const assetContentReplaceBatchWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('asset.content.batch-replaced'),
  operationId: nonBlankString,
  items: z.array(z.strictObject({
    assetId: nonBlankString,
    revisionId: nonBlankString,
    byteSize: z.number().int().nonnegative(),
  })).min(1),
});

export const assetContentReadWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('asset.content.read'),
  assetId: nonBlankString,
  revisionId: nonBlankString,
  byteSize: z.number().int().nonnegative(),
  dataBase64: z.string(),
  truncated: z.boolean(),
  mimeType: z.string().nullable(),
});

export const assetMoveWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('asset.moved'),
  movedCount: z.number().int().nonnegative(),
  skippedCount: z.number().int().nonnegative(),
  operationId: nonBlankString.nullable(),
  assets: z.array(assetSummarySchema),
  historyEntryId: nonBlankString.optional(),
});

export const assetRenameWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('asset.file-renamed'),
  asset: assetSummarySchema,
  historyEntryId: nonBlankString.optional(),
});

export const assetRenameFilesWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('asset.files-renamed'),
  renamedCount: z.number().int().nonnegative(),
  skipped: z.array(z.strictObject({
    assetId: nonBlankString,
    reason: z.enum(['asset_not_found', 'asset_unavailable', 'name_conflict', 'invalid_name']),
  })),
  assets: z.array(assetSummarySchema),
  historyEntryId: nonBlankString.optional(),
});

export const assetListTrashWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('asset.list-trash'),
  assets: z.array(assetSummarySchema),
});

export const assetRestoredWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('asset.restored'),
  restoredCount: z.number().int().nonnegative(),
  assets: z.array(assetSummarySchema),
  historyEntryId: nonBlankString.optional(),
});

export const assetRelinkedWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('asset.relinked'),
  asset: assetSummarySchema,
  batchFollowUpRoot: z.string().min(1),
});

export const assetRestoreIfOriginalVacantWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('asset.restored-if-original-vacant'),
  restoredCount: z.number().int().nonnegative(),
  skippedCount: z.number().int().nonnegative(),
  skipped: z.array(z.strictObject({
    assetId: nonBlankString,
    reason: z.enum(['original_folder_missing', 'name_conflict', 'trash_file_missing']),
  })),
  assets: z.array(assetSummarySchema),
});

export const recentPaletteWorkerResultSchema = z.strictObject({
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
});

export const tagListWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('tag.list'),
  tags: z.array(tagSummarySchema),
});

export const collectionListWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('collection.list'),
  collections: z.array(collectionSummarySchema),
});

export const collectionMembershipsWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('collection.assets.memberships'),
  memberships: z.array(z.strictObject({
    assetId: nonBlankString,
    collectionId: nonBlankString,
  })),
});

export const smartCollectionListWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('smart-collection.list'),
  collections: z.array(smartCollectionSummarySchema),
});

export const mediaJobsWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('media.jobs.listed'),
  libraryId: nonBlankString,
  queuePaused: z.boolean().default(false),
  queued: z.number().int().nonnegative(),
  running: z.number().int().nonnegative(),
  succeeded: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  paused: z.number().int().nonnegative(),
  cancelled: z.number().int().nonnegative(),
  nextCursor: z.strictObject({
    createdAt: nonBlankString,
    jobId: nonBlankString,
  }).nullable().optional(),
  hasMore: z.boolean().optional(),
  jobs: z.array(mediaJobSchema),
});

export const mediaJobsCancelWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('media.jobs.cancelled'),
  libraryId: nonBlankString,
  cancelledCount: z.number().int().nonnegative(),
});

export const aiJobsWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('ai.jobs.status'),
  libraryId: nonBlankString,
  jobs: z.array(aiJobSchema),
});

export const tagCreateWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('tag.created'),
  tag: tagSummarySchema,
  historyEntryId: nonBlankString.optional(),
});

export const tagAssignWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('tag.assigned'),
  assignedCount: z.number().int().nonnegative(),
  skipped: z.array(tagOperationSkipSchema),
  historyEntryId: nonBlankString.optional(),
});

export const tagRemoveWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('tag.removed'),
  removedCount: z.number().int().nonnegative(),
  skipped: z.array(tagOperationSkipSchema),
  historyEntryId: nonBlankString.optional(),
});

export const folderCreateWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('folder.created'),
  folder: managedFolderSummarySchema,
  historyEntryId: nonBlankString.optional(),
});

export const folderRenamedWorkerResultSchema = z.strictObject({
  ok: z.literal(true), type: z.literal('folder.renamed'), folder: managedFolderSummarySchema,
  historyEntryId: nonBlankString.optional(),
});

export const folderMovedWorkerResultSchema = z.strictObject({
  ok: z.literal(true), type: z.literal('folder.moved'),
  movedCount: z.number().int().nonnegative(), skippedCount: z.number().int().nonnegative(),
  folders: z.array(managedFolderSummarySchema),
  historyEntryId: nonBlankString.optional(),
});

export const folderEmptyDeletedWorkerResultSchema = z.strictObject({
  ok: z.literal(true), type: z.literal('folder.empty-deleted'), deletedFolderIds: z.array(nonBlankString),
  historyEntryId: nonBlankString.optional(),
});

export const linkedFolderCreatedWorkerResultSchema = z.strictObject({
  ok: z.literal(true), type: z.literal('asset.import-linked.completed'), linkedFolder: linkedFolderSummarySchema,
});

export const linkedFolderRemovedWorkerResultSchema = z.strictObject({
  ok: z.literal(true), type: z.literal('linked-folder.removed'), folderId: nonBlankString,
  removedAssetCount: z.number().int().nonnegative(),
});

export const linkedFolderRelinkedWorkerResultSchema = z.strictObject({
  ok: z.literal(true), type: z.literal('linked-folder.relinked'), linkedFolder: linkedFolderSummarySchema,
});

export const linkedFolderRulesWorkerResultSchema = z.strictObject({
  ok: z.literal(true), type: z.literal('linked-folder.rules'), rules: z.array(linkedFolderRuleSchema),
});

export const linkedFolderRulesUpdatedWorkerResultSchema = z.strictObject({
  ok: z.literal(true), type: z.literal('linked-folder.rules.updated'),
  rules: z.array(linkedFolderRuleSchema), hiddenCount: z.number().int().nonnegative(), restoredCount: z.number().int().nonnegative(),
});

export const assetRefreshedWorkerResultSchema = z.strictObject({
  ok: z.literal(true), type: z.literal('asset.refreshed'),
  changedCount: z.number().int().nonnegative(), missingCount: z.number().int().nonnegative(), assets: z.array(assetSummarySchema),
});

export const assetMetadataSetWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('asset.metadata.updated'),
  metadata: assetMetadataResultSchema,
  historyEntryId: nonBlankString.optional(),
});

export const assetMetadataBatchSetWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('asset.metadata.updated-many'),
  metadata: z.array(assetMetadataResultSchema).min(1),
  historyEntryId: nonBlankString.optional(),
});

export const collectionCreateWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('collection.created'),
  collection: collectionSummarySchema,
  historyEntryId: nonBlankString.optional(),
});

export const collectionUpdatedWorkerResultSchema = z.strictObject({
  ok: z.literal(true), type: z.literal('collection.updated'), collection: collectionSummarySchema,
  historyEntryId: nonBlankString.optional(),
});

export const collectionReorderedWorkerResultSchema = z.strictObject({
  ok: z.literal(true), type: z.literal('collection.reordered'), orderedCollectionIds: z.array(nonBlankString),
  historyEntryId: nonBlankString.optional(),
});

export const collectionDeletedWorkerResultSchema = z.strictObject({
  ok: z.literal(true), type: z.literal('collection.deleted'), collectionId: nonBlankString,
  historyEntryId: nonBlankString.optional(),
});

export const collectionAssetsReorderedWorkerResultSchema = z.strictObject({
  ok: z.literal(true), type: z.literal('collection.assets.reordered'), collectionId: nonBlankString,
  historyEntryId: nonBlankString.optional(),
});

export const collectionAssetsListWorkerResultSchema = z.strictObject({
  ok: z.literal(true), type: z.literal('collection.assets.list'), assets: z.array(assetSummarySchema),
});

export const tagRenamedWorkerResultSchema = z.strictObject({
  ok: z.literal(true), type: z.literal('tag.renamed'), tag: tagSummarySchema,
  historyEntryId: nonBlankString.optional(),
});

export const tagDeletedWorkerResultSchema = z.strictObject({
  ok: z.literal(true), type: z.literal('tag.deleted'), tagId: nonBlankString,
  historyEntryId: nonBlankString.optional(),
});

export const tagDeletedManyWorkerResultSchema = z.strictObject({
  ok: z.literal(true), type: z.literal('tag.deleted-many'), deletedTagIds: z.array(nonBlankString),
  historyEntryId: nonBlankString.optional(),
});

export const tagMergedWorkerResultSchema = z.strictObject({
  ok: z.literal(true), type: z.literal('tag.merged'), tag: tagSummarySchema, mergedTagIds: z.array(nonBlankString),
  historyEntryId: nonBlankString.optional(),
});

export const tagCooccurrenceWorkerResultSchema = z.strictObject({
  ok: z.literal(true), type: z.literal('tag.cooccurrence'), graph: z.unknown(),
});

export const smartCollectionCreatedWorkerResultSchema = z.strictObject({
  ok: z.literal(true), type: z.literal('smart-collection.created'), collection: smartCollectionSummarySchema,
  historyEntryId: nonBlankString.optional(),
});

export const smartCollectionUpdatedWorkerResultSchema = z.strictObject({
  ok: z.literal(true), type: z.literal('smart-collection.updated'), collection: smartCollectionSummarySchema,
  historyEntryId: nonBlankString.optional(),
});

export const smartCollectionDeletedWorkerResultSchema = z.strictObject({
  ok: z.literal(true), type: z.literal('smart-collection.deleted'), collectionId: nonBlankString,
  historyEntryId: nonBlankString.optional(),
});

export const smartCollectionExecutedWorkerResultSchema = z.strictObject({
  ok: z.literal(true), type: z.literal('smart-collection.executed'),
  items: z.array(assetSummarySchema), total: z.number().int().nonnegative(), offset: z.number().int().nonnegative(),
});

export const assetCopyWorkerResultSchema = z.strictObject({
  ok: z.literal(true), type: z.literal('asset.copied'),
  copiedCount: z.number().int().nonnegative(), skippedCount: z.number().int().nonnegative(),
  operationId: nonBlankString.nullable(), assets: z.array(assetSummarySchema),
  historyEntryId: nonBlankString.optional(),
});

export const mediaThumbnailArtifactWorkerResultSchema = z.strictObject({
  ok: z.literal(true), type: z.literal('media.thumbnail-artifact'), artifactId: nonBlankString,
  filePath: nonBlankString, width: z.number().int().positive().nullable(), height: z.number().int().positive().nullable(),
});

export const mediaPreviewArtifactWorkerResultSchema = z.strictObject({
  ok: z.literal(true), type: z.literal('media.preview-artifact'),
  assetId: nonBlankString, mediaType: z.enum(['image', 'video', 'audio', 'text', 'model', 'document', 'font', 'webpage', 'other']),
  status: z.enum(['ready', 'pending', 'failed', 'missing']), kind: z.enum(['thumbnail', 'webm_proxy', 'audio_proxy']),
  artifactId: nonBlankString.optional(), posterArtifactId: nonBlankString.optional(),
  liveArtifactId: nonBlankString.optional(), mimeType: nonBlankString,
  errorCode: nonBlankString.optional(), playbackMode: z.enum(['source', 'proxy']).optional(),
  sourceRevisionId: nonBlankString.optional(), sourceMimeType: nonBlankString.optional(),
  sourceContainer: z.enum(['mp4', 'mov', 'webm']).optional(), sourceCodecs: z.array(nonBlankString).optional(),
});

export const collectionAssetsAddWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('collection.assets.added'),
  collectionId: nonBlankString,
  historyEntryId: nonBlankString.optional(),
});

export const collectionAssetsRemoveWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('collection.assets.removed'),
  collectionId: nonBlankString,
  historyEntryId: nonBlankString.optional(),
});

export const aiEnqueueWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('ai.jobs.enqueued'),
  libraryId: nonBlankString,
  enqueued: z.number().int().nonnegative(),
  jobIds: z.array(nonBlankString),
  alreadyPendingJobIds: z.array(nonBlankString),
  skippedAssetIds: z.array(nonBlankString),
});

export const assetCustomCoverUpdatedWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('asset.custom-cover.updated'),
  asset: assetSummarySchema,
  artifactId: nonBlankString,
  width: z.number().int().positive(),
  height: z.number().int().positive(),
  byteSize: z.number().int().positive(),
  mimeType: z.enum(['image/webp', 'image/jpeg']),
});

export const assetCustomCoverClearedWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('asset.custom-cover.cleared'),
  asset: assetSummarySchema,
  cleared: z.boolean(),
});

export const assetSearchAutomationResultSchema = paginatedResultSchema(automationAssetSummarySchema).extend({
  snippets: z.array(z.strictObject({
    assetId: nonBlankString,
    text: nonBlankString,
  })).max(AUTOMATION_MAX_PAGE_SIZE).optional(),
});

export const mediaJobsAutomationResultSchema = paginatedResultSchema(mediaJobSchema).extend({
  queuePaused: z.boolean().default(false),
  queued: z.number().int().nonnegative(),
  running: z.number().int().nonnegative(),
  succeeded: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  paused: z.number().int().nonnegative(),
  cancelled: z.number().int().nonnegative(),
});

export interface AutomationMcpMetadata {
  public: boolean;
  toolName: string;
  outputLimit: number;
  /** MCP-facing input projection; the internal Automation schema may contain Main-only fields. */
  inputSchema?: z.ZodType;
}

export type AutomationLibraryContext = 'none' | 'active' | 'transition';

export type UntypedAutomationCommandDescriptor = {
  commandId: string;
  apiVersion: typeof AUTOMATION_API_VERSION;
  summary: string;
  deprecated: false;
  inputSchema: z.ZodType;
  resultSchema: z.ZodType;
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
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  toWorkerCommand(libraryId: string, input: any, plan?: AutomationFileOperationPlanProof): WorkerCommand;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  projectResult(result: WorkerResult, libraryId: string, input: any): unknown;
};

export const allReadSources = ['desktop-console', 'script', 'mcp', 'test', 'plugin'] as const;
export const allInteractiveSources = ['desktop-console', 'script', 'mcp', 'test', 'plugin'] as const;
export const lifecycleSources = ['desktop-console', 'script', 'mcp', 'test'] as const;
