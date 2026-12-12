import {
  z,
} from 'zod';
import {
  collectionSummarySchema,
  smartCollectionSummarySchema,
  tagSummarySchema,
} from '../../shared/asset-types';
import {
  ENTITY_APPEARANCE_TARGET_KINDS,
  entityAppearanceSchema,
  entityAppearanceTargetSchema,
} from '../../shared/entity-appearance';
import type {
  WorkerCommand,
} from '../../shared/protocol/requests';
import {
  tagOperationSkipSchema,
  type WorkerResult,
} from '../../shared/protocol/responses';
import {
  AUTOMATION_API_VERSION,
  AUTOMATION_MAX_PAGE_SIZE,
  nonBlankString,
  paginationInputFields,
  paginatedInputSchema,
  paginatedResultSchema,
  pageFromCompleteList,
  pageFromWorkerPage,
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
  automationAssetSummarySchema,
  automationAssetSummary,
  tagListWorkerResultSchema,
  collectionListWorkerResultSchema,
  collectionMembershipsWorkerResultSchema,
  smartCollectionListWorkerResultSchema,
  tagCreateWorkerResultSchema,
  tagAssignWorkerResultSchema,
  tagRemoveWorkerResultSchema,
  collectionCreateWorkerResultSchema,
  collectionUpdatedWorkerResultSchema,
  collectionReorderedWorkerResultSchema,
  collectionDeletedWorkerResultSchema,
  collectionAssetsReorderedWorkerResultSchema,
  collectionAssetsListWorkerResultSchema,
  tagRenamedWorkerResultSchema,
  tagDeletedWorkerResultSchema,
  tagDeletedManyWorkerResultSchema,
  tagMergedWorkerResultSchema,
  tagCooccurrenceWorkerResultSchema,
  smartCollectionCreatedWorkerResultSchema,
  smartCollectionUpdatedWorkerResultSchema,
  smartCollectionDeletedWorkerResultSchema,
  smartCollectionExecutedWorkerResultSchema,
  collectionAssetsAddWorkerResultSchema,
  collectionAssetsRemoveWorkerResultSchema,
} from './capabilities-and-helpers';

const appearanceUpdatedWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('appearance.updated'),
  target: entityAppearanceTargetSchema,
  appearance: entityAppearanceSchema,
});

export const domainB2CommandInputSchemas = {
  'tag.list': paginatedInputSchema({}),
  'tag.create': z.strictObject({
    name: nonBlankString.max(255),
  }),
  'tag.rename': z.strictObject({ tagId: nonBlankString, name: nonBlankString.max(255) }),
  'tag.delete': z.strictObject({ tagId: nonBlankString }),
  'tag.delete-many': z.strictObject({ tagIds: z.array(nonBlankString).min(1).max(10_000) }),
  'tag.merge': z.strictObject({
    sourceTagIds: z.array(nonBlankString).min(2).max(10_000),
    name: nonBlankString.max(255),
  }),
  'tag.cooccurrence': z.strictObject({
    minWeight: z.number().int().positive().optional(),
    maxNodes: z.number().int().positive().max(500).optional(),
    maxEdges: z.number().int().positive().max(2_000).optional(),
  }),
  'tag.assign': z.strictObject({
    assetIds: z.array(nonBlankString).min(1).max(10_000),
    tagIds: z.array(nonBlankString).min(1).max(10_000),
  }),
  'tag.remove': z.strictObject({
    assetIds: z.array(nonBlankString).min(1).max(10_000),
    tagIds: z.array(nonBlankString).min(1).max(10_000),
    layer: z.enum(['user', 'ai', 'all']).optional(),
  }),
  'appearance.set': z.strictObject({
    target: entityAppearanceTargetSchema.optional(),
    entityKind: z.enum(ENTITY_APPEARANCE_TARGET_KINDS).optional(),
    entityId: nonBlankString.max(255).optional(),
    appearance: entityAppearanceSchema,
  }).refine(
    (value) => value.target !== undefined || (value.entityKind !== undefined && value.entityId !== undefined),
    { message: 'Provide either target ({ kind, id }) or entityKind and entityId.' },
  ),
  'collection.list': paginatedInputSchema({}),
  'collection.create': z.strictObject({
    name: nonBlankString.max(255),
    parentId: nonBlankString.nullable().optional(),
  }),
  'collection.update': z.strictObject({
    collectionId: nonBlankString,
    name: nonBlankString.max(255).optional(),
    parentId: nonBlankString.nullable().optional(),
    description: z.string().max(10_000).nullable().optional(),
    coverAssetId: nonBlankString.nullable().optional(),
    position: z.number().int().nonnegative().optional(),
  }),
  'collection.reorder': z.strictObject({
    orderedCollectionIds: z.array(nonBlankString).min(1).max(10_000),
  }),
  'collection.delete': z.strictObject({ collectionId: nonBlankString }),
  'collection.assets.add': z.strictObject({
    collectionId: nonBlankString,
    assetIds: z.array(nonBlankString).min(1).max(10_000),
  }),
  'collection.assets.remove': z.strictObject({
    collectionId: nonBlankString,
    assetIds: z.array(nonBlankString).min(1).max(10_000),
  }),
  'collection.assets.reorder': z.strictObject({
    collectionId: nonBlankString,
    orderedAssetIds: z.array(nonBlankString).min(1).max(10_000),
  }),
  'collection.assets.list': z.strictObject({
    collectionId: nonBlankString,
    recursive: z.boolean().default(false),
    ...paginationInputFields,
  }),
  'collection.assets.memberships': paginatedInputSchema({
    assetIds: z.array(nonBlankString).min(1).max(10_000),
  }),
  'smart-collection.list': paginatedInputSchema({}),
  'smart-collection.create': z.strictObject({
    name: nonBlankString.max(255),
    queryDefinitionJson: nonBlankString.max(65_536),
  }),
  'smart-collection.update': z.strictObject({
    collectionId: nonBlankString,
    name: nonBlankString.max(255).optional(),
    queryDefinitionJson: nonBlankString.max(65_536).optional(),
    position: z.number().int().nonnegative().optional(),
  }),
  'smart-collection.delete': z.strictObject({ collectionId: nonBlankString }),
  'smart-collection.execute': z.strictObject({
    collectionId: nonBlankString,
    scopeMode: z.boolean().optional(),
    ...paginationInputFields,
  }),
} as const;

export const domainB2CommandResultSchemas = {
  'tag.list': paginatedResultSchema(tagSummarySchema),
  'tag.create': z.strictObject({
    id: nonBlankString,
    name: nonBlankString,
    assetCount: z.number().int().nonnegative(),
  }),
  'tag.rename': z.strictObject({ id: nonBlankString, name: nonBlankString, assetCount: z.number().int().nonnegative() }),
  'tag.delete': z.strictObject({ tagId: nonBlankString }),
  'tag.delete-many': z.strictObject({ deletedTagIds: z.array(nonBlankString) }),
  'tag.merge': z.strictObject({ id: nonBlankString, name: nonBlankString, assetCount: z.number().int().nonnegative(), mergedTagIds: z.array(nonBlankString) }),
  'tag.cooccurrence': z.unknown(),
  'tag.assign': z.strictObject({
    assignedCount: z.number().int().nonnegative(),
    skipped: z.array(tagOperationSkipSchema),
  }),
  'tag.remove': z.strictObject({
    removedCount: z.number().int().nonnegative(),
    skipped: z.array(tagOperationSkipSchema),
  }),
  'appearance.set': z.strictObject({
    target: entityAppearanceTargetSchema,
    appearance: entityAppearanceSchema,
  }),
  'collection.list': paginatedResultSchema(collectionSummarySchema),
  'collection.create': z.strictObject({
    id: nonBlankString,
    parentId: nonBlankString.nullable(),
    name: nonBlankString,
    assetCount: z.number().int().nonnegative(),
  }),
  'collection.update': collectionSummarySchema,
  'collection.reorder': z.object({ orderedCollectionIds: z.array(nonBlankString) }),
  'collection.delete': z.object({ collectionId: nonBlankString }),
  'collection.assets.add': z.strictObject({
    collectionId: nonBlankString,
  }),
  'collection.assets.remove': z.strictObject({
    collectionId: nonBlankString,
  }),
  'collection.assets.reorder': z.object({ collectionId: nonBlankString }),
  'collection.assets.list': paginatedResultSchema(automationAssetSummarySchema),
  'collection.assets.memberships': paginatedResultSchema(z.strictObject({
    assetId: nonBlankString,
    collectionId: nonBlankString,
  })),
  'smart-collection.list': paginatedResultSchema(smartCollectionSummarySchema),
  'smart-collection.create': smartCollectionSummarySchema,
  'smart-collection.update': smartCollectionSummarySchema,
  'smart-collection.delete': z.object({ collectionId: nonBlankString }),
  'smart-collection.execute': paginatedResultSchema(automationAssetSummarySchema),
} as const;

export type DomainB2CommandId = keyof typeof domainB2CommandInputSchemas;
export type DomainB2CommandInput<Id extends DomainB2CommandId> = z.infer<(typeof domainB2CommandInputSchemas)[Id]>;
export type DomainB2CommandResult<Id extends DomainB2CommandId> = z.infer<(typeof domainB2CommandResultSchemas)[Id]>;

interface DomainB2CommandDescriptor<Id extends DomainB2CommandId = DomainB2CommandId> {
  commandId: Id;
  apiVersion: typeof AUTOMATION_API_VERSION;
  summary: string;
  deprecated: false;
  inputSchema: (typeof domainB2CommandInputSchemas)[Id];
  resultSchema: (typeof domainB2CommandResultSchemas)[Id];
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
    input: DomainB2CommandInput<Id>,
    plan?: AutomationFileOperationPlanProof,
  ): WorkerCommand;
  projectResult(
    result: WorkerResult,
    libraryId: string,
    input: DomainB2CommandInput<Id>,
  ): DomainB2CommandResult<Id> | undefined;
}

function defineWriteDescriptor<Id extends DomainB2CommandId>(
  descriptor: DomainB2CommandDescriptor<Id>,
): UntypedAutomationCommandDescriptor {
  return descriptor as unknown as UntypedAutomationCommandDescriptor;
}

function defineReadDescriptor<Id extends DomainB2CommandId>(
  descriptor: Omit<
    DomainB2CommandDescriptor<Id>,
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

export const domainB2CommandDescriptors: readonly UntypedAutomationCommandDescriptor[] = [
  defineReadDescriptor({
    commandId: 'tag.list',
    summary: '列出资源库标签及使用次数。',
    inputSchema: domainB2CommandInputSchemas['tag.list'],
    resultSchema: domainB2CommandResultSchemas['tag.list'],
    workerResultSchema: tagListWorkerResultSchema,
    requiredCapabilities: ['library.read', 'tag.read'],
    allowedSources: allReadSources,
    targetScope: 'library',
    supportsBatch: false,
    mcp: { public: true, toolName: 'serpent_tag_list', outputLimit: AUTOMATION_MAX_PAGE_SIZE },
    toWorkerCommand: (libraryId) => ({ type: 'tag.list', libraryId }),
    projectResult: (result, _libraryId, input) => {
      const parsed = tagListWorkerResultSchema.safeParse(result);
      return parsed.success ? pageFromCompleteList(parsed.data.tags, input) : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'tag.create',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '创建新标签。',
    deprecated: false,
    inputSchema: domainB2CommandInputSchemas['tag.create'],
    resultSchema: domainB2CommandResultSchemas['tag.create'],
    workerResultSchema: tagCreateWorkerResultSchema,
    requiredCapabilities: ['library.read', 'tag.read', 'tag.write'],
    allowedSources: allInteractiveSources,
    impact: 'metadata-write',
    targetScope: 'library',
    supportsBatch: false,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: false,
    supportsUndo: false,
    history: { policy: 'reversible', recipeKind: 'tag-snapshot', group: 'single-command' },
    atomicity: 'single-transaction',
    approvalPolicy: 'execution',
    mcp: { public: false, toolName: 'serpent_tag_create', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainB2CommandInput<'tag.create'>) => ({
      type: 'tag.create',
      libraryId,
      name: input.name,
    }),
    projectResult: (result) => {
      const parsed = tagCreateWorkerResultSchema.safeParse(result);
      return parsed.success
        ? {
          id: parsed.data.tag.tagId,
          name: parsed.data.tag.name,
          assetCount: parsed.data.tag.assetCount,
        }
        : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'tag.rename', apiVersion: AUTOMATION_API_VERSION, summary: '重命名标签。', deprecated: false,
    inputSchema: domainB2CommandInputSchemas['tag.rename'], resultSchema: domainB2CommandResultSchemas['tag.rename'], workerResultSchema: tagRenamedWorkerResultSchema,
    requiredCapabilities: ['library.read', 'tag.write'], allowedSources: allInteractiveSources, impact: 'metadata-write', targetScope: 'library', supportsBatch: false,
    supportsDryRun: false, supportsIdempotencyKey: false, supportsCancellation: false, supportsDetach: false, supportsUndo: false, history: { policy: 'reversible', recipeKind: 'tag-snapshot', group: 'single-command' }, atomicity: 'single-transaction', approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_tag_rename', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainB2CommandInput<'tag.rename'>) => ({ type: 'tag.rename', libraryId, tagId: input.tagId, name: input.name }),
    projectResult: (result) => { const parsed = tagRenamedWorkerResultSchema.safeParse(result); return parsed.success ? { id: parsed.data.tag.tagId, name: parsed.data.tag.name, assetCount: parsed.data.tag.assetCount } : undefined; },
  }),
  defineWriteDescriptor({
    commandId: 'tag.delete', apiVersion: AUTOMATION_API_VERSION, summary: '删除一个标签并解除其资产关系。', deprecated: false,
    inputSchema: domainB2CommandInputSchemas['tag.delete'], resultSchema: domainB2CommandResultSchemas['tag.delete'], workerResultSchema: tagDeletedWorkerResultSchema,
    requiredCapabilities: ['library.read', 'tag.write'], allowedSources: allInteractiveSources, impact: 'metadata-write', targetScope: 'library', supportsBatch: false,
    supportsDryRun: false, supportsIdempotencyKey: false, supportsCancellation: false, supportsDetach: false, supportsUndo: false, history: { policy: 'reversible', recipeKind: 'tag-snapshot', group: 'single-command' }, atomicity: 'single-transaction', approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_tag_delete', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainB2CommandInput<'tag.delete'>) => ({ type: 'tag.delete', libraryId, tagId: input.tagId }),
    projectResult: (result) => { const parsed = tagDeletedWorkerResultSchema.safeParse(result); return parsed.success ? { tagId: parsed.data.tagId } : undefined; },
  }),
  defineWriteDescriptor({
    commandId: 'tag.delete-many', apiVersion: AUTOMATION_API_VERSION, summary: '批量删除标签并解除其资产关系。', deprecated: false,
    inputSchema: domainB2CommandInputSchemas['tag.delete-many'], resultSchema: domainB2CommandResultSchemas['tag.delete-many'], workerResultSchema: tagDeletedManyWorkerResultSchema,
    requiredCapabilities: ['library.read', 'tag.write'], allowedSources: allInteractiveSources, impact: 'metadata-write', targetScope: 'library', supportsBatch: true,
    supportsDryRun: false, supportsIdempotencyKey: false, supportsCancellation: false, supportsDetach: false, supportsUndo: false, history: { policy: 'reversible', recipeKind: 'tag-snapshot', group: 'single-command' }, atomicity: 'single-transaction', approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_tag_delete_many', outputLimit: AUTOMATION_MAX_PAGE_SIZE },
    toWorkerCommand: (libraryId, input: DomainB2CommandInput<'tag.delete-many'>) => ({ type: 'tag.delete-many', libraryId, tagIds: input.tagIds }),
    projectResult: (result) => { const parsed = tagDeletedManyWorkerResultSchema.safeParse(result); return parsed.success ? { deletedTagIds: parsed.data.deletedTagIds } : undefined; },
  }),
  defineWriteDescriptor({
    commandId: 'tag.merge', apiVersion: AUTOMATION_API_VERSION, summary: '将多个标签合并为一个标签。', deprecated: false,
    inputSchema: domainB2CommandInputSchemas['tag.merge'], resultSchema: domainB2CommandResultSchemas['tag.merge'], workerResultSchema: tagMergedWorkerResultSchema,
    requiredCapabilities: ['library.read', 'tag.write'], allowedSources: allInteractiveSources, impact: 'metadata-write', targetScope: 'library', supportsBatch: true,
    supportsDryRun: false, supportsIdempotencyKey: false, supportsCancellation: false, supportsDetach: false, supportsUndo: false, history: { policy: 'reversible', recipeKind: 'tag-snapshot', group: 'single-command' }, atomicity: 'single-transaction', approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_tag_merge', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainB2CommandInput<'tag.merge'>) => ({ type: 'tag.merge', libraryId, sourceTagIds: input.sourceTagIds, name: input.name }),
    projectResult: (result) => { const parsed = tagMergedWorkerResultSchema.safeParse(result); return parsed.success ? { id: parsed.data.tag.tagId, name: parsed.data.tag.name, assetCount: parsed.data.tag.assetCount, mergedTagIds: parsed.data.mergedTagIds } : undefined; },
  }),
  defineReadDescriptor({
    commandId: 'tag.cooccurrence', summary: '读取标签共现关系图，用于发现孤立或重复标签。', inputSchema: domainB2CommandInputSchemas['tag.cooccurrence'], resultSchema: domainB2CommandResultSchemas['tag.cooccurrence'], workerResultSchema: tagCooccurrenceWorkerResultSchema,
    requiredCapabilities: ['library.read', 'tag.read'], allowedSources: allReadSources, targetScope: 'library', supportsBatch: false,
    mcp: { public: true, toolName: 'serpent_tag_cooccurrence', outputLimit: AUTOMATION_MAX_PAGE_SIZE },
    toWorkerCommand: (libraryId, input: DomainB2CommandInput<'tag.cooccurrence'>) => ({ type: 'tag.cooccurrence', libraryId, ...(input.minWeight === undefined ? {} : { minWeight: input.minWeight }), ...(input.maxNodes === undefined ? {} : { maxNodes: input.maxNodes }), ...(input.maxEdges === undefined ? {} : { maxEdges: input.maxEdges }) }),
    projectResult: (result) => { const parsed = tagCooccurrenceWorkerResultSchema.safeParse(result); return parsed.success ? parsed.data.graph : undefined; },
  }),
  defineWriteDescriptor({
    commandId: 'tag.assign',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '批量为资产添加标签。',
    deprecated: false,
    inputSchema: domainB2CommandInputSchemas['tag.assign'],
    resultSchema: domainB2CommandResultSchemas['tag.assign'],
    workerResultSchema: tagAssignWorkerResultSchema,
    requiredCapabilities: ['library.read', 'asset.read', 'tag.read', 'tag.write'],
    allowedSources: allInteractiveSources,
    impact: 'metadata-write',
    targetScope: 'asset-set',
    supportsBatch: true,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: false,
    supportsUndo: false,
    history: { policy: 'reversible', recipeKind: 'tag-relations-add', group: 'single-command' },
    atomicity: 'single-transaction',
    approvalPolicy: 'execution',
    mcp: { public: false, toolName: 'serpent_tag_assign', outputLimit: AUTOMATION_MAX_PAGE_SIZE },
    toWorkerCommand: (libraryId, input: DomainB2CommandInput<'tag.assign'>) => ({
      type: 'tag.assign',
      libraryId,
      assetIds: input.assetIds,
      tagIds: input.tagIds,
    }),
    projectResult: (result) => {
      const parsed = tagAssignWorkerResultSchema.safeParse(result);
      return parsed.success
        ? { assignedCount: parsed.data.assignedCount, skipped: parsed.data.skipped }
        : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'tag.remove',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '批量从资产移除标签（可选指定 user / ai / all 标签层级）。',
    deprecated: false,
    inputSchema: domainB2CommandInputSchemas['tag.remove'],
    resultSchema: domainB2CommandResultSchemas['tag.remove'],
    workerResultSchema: tagRemoveWorkerResultSchema,
    requiredCapabilities: ['library.read', 'asset.read', 'tag.read', 'tag.write'],
    allowedSources: allInteractiveSources,
    impact: 'metadata-write',
    targetScope: 'asset-set',
    supportsBatch: true,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: false,
    supportsUndo: false,
    history: { policy: 'reversible', recipeKind: 'tag-relations-remove', group: 'single-command' },
    atomicity: 'single-transaction',
    approvalPolicy: 'execution',
    mcp: { public: false, toolName: 'serpent_tag_remove', outputLimit: AUTOMATION_MAX_PAGE_SIZE },
    toWorkerCommand: (libraryId, input: DomainB2CommandInput<'tag.remove'>) => ({
      type: 'tag.remove',
      libraryId,
      assetIds: input.assetIds,
      tagIds: input.tagIds,
      ...(input.layer === undefined ? {} : { layer: input.layer }),
    }),
    projectResult: (result) => {
      const parsed = tagRemoveWorkerResultSchema.safeParse(result);
      return parsed.success
        ? { removedCount: parsed.data.removedCount, skipped: parsed.data.skipped }
        : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'appearance.set',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '设置或清除文件夹或合集的自定义图标/Emoji 与颜色外观。',
    deprecated: false,
    inputSchema: domainB2CommandInputSchemas['appearance.set'],
    resultSchema: domainB2CommandResultSchemas['appearance.set'],
    workerResultSchema: appearanceUpdatedWorkerResultSchema,
    requiredCapabilities: ['metadata.write'],
    allowedSources: allInteractiveSources,
    impact: 'metadata-write',
    targetScope: 'library',
    supportsBatch: false,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: false,
    supportsUndo: false,
    history: { policy: 'none' },
    atomicity: 'single-transaction',
    approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_appearance_set', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainB2CommandInput<'appearance.set'>) => ({
      type: 'appearance.set',
      libraryId,
      target: input.target ?? { kind: input.entityKind!, id: input.entityId! },
      appearance: input.appearance,
    }),
    projectResult: (result) => {
      const parsed = appearanceUpdatedWorkerResultSchema.safeParse(result);
      return parsed.success
        ? { target: parsed.data.target, appearance: parsed.data.appearance }
        : undefined;
    },
  }),
  defineReadDescriptor({
    commandId: 'collection.list',
    summary: '列出资源库的普通合集。',
    inputSchema: domainB2CommandInputSchemas['collection.list'],
    resultSchema: domainB2CommandResultSchemas['collection.list'],
    workerResultSchema: collectionListWorkerResultSchema,
    requiredCapabilities: ['library.read', 'collection.read'],
    allowedSources: allReadSources,
    targetScope: 'library',
    supportsBatch: false,
    mcp: { public: true, toolName: 'serpent_collection_list', outputLimit: AUTOMATION_MAX_PAGE_SIZE },
    toWorkerCommand: (libraryId) => ({ type: 'collection.list', libraryId }),
    projectResult: (result, _libraryId, input) => {
      const parsed = collectionListWorkerResultSchema.safeParse(result);
      return parsed.success ? pageFromCompleteList(parsed.data.collections, input) : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'collection.create',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '创建普通合集。',
    deprecated: false,
    inputSchema: domainB2CommandInputSchemas['collection.create'],
    resultSchema: domainB2CommandResultSchemas['collection.create'],
    workerResultSchema: collectionCreateWorkerResultSchema,
    requiredCapabilities: ['library.read', 'collection.read', 'collection.write'],
    allowedSources: allInteractiveSources,
    impact: 'metadata-write',
    targetScope: 'library',
    supportsBatch: false,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: false,
    supportsUndo: false,
    history: { policy: 'reversible', recipeKind: 'collection-snapshot', group: 'single-command' },
    atomicity: 'single-transaction',
    approvalPolicy: 'execution',
    mcp: { public: false, toolName: 'serpent_collection_create', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainB2CommandInput<'collection.create'>) => ({
      type: 'collection.create',
      libraryId,
      name: input.name,
      ...(input.parentId === undefined || input.parentId === null
        ? {}
        : { parentId: input.parentId }),
    }),
    projectResult: (result) => {
      const parsed = collectionCreateWorkerResultSchema.safeParse(result);
      return parsed.success
        ? {
          id: parsed.data.collection.collectionId,
          parentId: parsed.data.collection.parentId,
          name: parsed.data.collection.name,
          assetCount: parsed.data.collection.assetCount,
        }
        : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'collection.update', apiVersion: AUTOMATION_API_VERSION, summary: '更新合集名称、描述、封面或位置。', deprecated: false,
    inputSchema: domainB2CommandInputSchemas['collection.update'], resultSchema: domainB2CommandResultSchemas['collection.update'], workerResultSchema: collectionUpdatedWorkerResultSchema,
    requiredCapabilities: ['library.read', 'collection.write'], allowedSources: allInteractiveSources, impact: 'metadata-write', targetScope: 'library', supportsBatch: false,
    supportsDryRun: false, supportsIdempotencyKey: false, supportsCancellation: false, supportsDetach: false, supportsUndo: false, history: { policy: 'reversible', recipeKind: 'collection-snapshot', group: 'single-command' }, atomicity: 'single-transaction', approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_collection_update', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainB2CommandInput<'collection.update'>) => ({ type: 'collection.update', libraryId, collectionId: input.collectionId, ...(input.name === undefined ? {} : { name: input.name }), ...(input.parentId === undefined ? {} : { parentId: input.parentId }), ...(input.description === undefined ? {} : { description: input.description }), ...(input.coverAssetId === undefined ? {} : { coverAssetId: input.coverAssetId }), ...(input.position === undefined ? {} : { position: input.position }) }),
    projectResult: (result) => { const parsed = collectionUpdatedWorkerResultSchema.safeParse(result); return parsed.success ? parsed.data.collection : undefined; },
  }),
  defineWriteDescriptor({
    commandId: 'collection.reorder', apiVersion: AUTOMATION_API_VERSION, summary: '按给定顺序重排合集。', deprecated: false,
    inputSchema: domainB2CommandInputSchemas['collection.reorder'], resultSchema: domainB2CommandResultSchemas['collection.reorder'], workerResultSchema: collectionReorderedWorkerResultSchema,
    requiredCapabilities: ['library.read', 'collection.write'], allowedSources: allInteractiveSources, impact: 'metadata-write', targetScope: 'library', supportsBatch: true,
    supportsDryRun: false, supportsIdempotencyKey: false, supportsCancellation: false, supportsDetach: false, supportsUndo: false, history: { policy: 'reversible', recipeKind: 'collection-snapshot', group: 'single-command' }, atomicity: 'single-transaction', approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_collection_reorder', outputLimit: AUTOMATION_MAX_PAGE_SIZE },
    toWorkerCommand: (libraryId, input: DomainB2CommandInput<'collection.reorder'>) => ({ type: 'collection.reorder', libraryId, orderedCollectionIds: input.orderedCollectionIds }),
    projectResult: (result) => { const parsed = collectionReorderedWorkerResultSchema.safeParse(result); return parsed.success ? { orderedCollectionIds: parsed.data.orderedCollectionIds } : undefined; },
  }),
  defineWriteDescriptor({
    commandId: 'collection.delete', apiVersion: AUTOMATION_API_VERSION, summary: '删除一个合集；资产本身不会被删除。', deprecated: false,
    inputSchema: domainB2CommandInputSchemas['collection.delete'], resultSchema: domainB2CommandResultSchemas['collection.delete'], workerResultSchema: collectionDeletedWorkerResultSchema,
    requiredCapabilities: ['library.read', 'collection.write'], allowedSources: allInteractiveSources, impact: 'metadata-write', targetScope: 'library', supportsBatch: false,
    supportsDryRun: false, supportsIdempotencyKey: false, supportsCancellation: false, supportsDetach: false, supportsUndo: false, history: { policy: 'reversible', recipeKind: 'collection-snapshot', group: 'single-command' }, atomicity: 'single-transaction', approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_collection_delete', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainB2CommandInput<'collection.delete'>) => ({ type: 'collection.delete', libraryId, collectionId: input.collectionId }),
    projectResult: (result) => { const parsed = collectionDeletedWorkerResultSchema.safeParse(result); return parsed.success ? { collectionId: parsed.data.collectionId } : undefined; },
  }),
  defineWriteDescriptor({
    commandId: 'collection.assets.add',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '将资产加入普通合集。',
    deprecated: false,
    inputSchema: domainB2CommandInputSchemas['collection.assets.add'],
    resultSchema: domainB2CommandResultSchemas['collection.assets.add'],
    workerResultSchema: collectionAssetsAddWorkerResultSchema,
    requiredCapabilities: ['library.read', 'asset.read', 'collection.read', 'collection.write'],
    allowedSources: allInteractiveSources,
    impact: 'metadata-write',
    targetScope: 'asset-set',
    supportsBatch: true,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: false,
    supportsUndo: false,
    history: { policy: 'reversible', recipeKind: 'collection-assets-add', group: 'single-command' },
    atomicity: 'single-transaction',
    approvalPolicy: 'execution',
    mcp: { public: false, toolName: 'serpent_collection_assets_add', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainB2CommandInput<'collection.assets.add'>) => ({
      type: 'collection.assets.add',
      libraryId,
      collectionId: input.collectionId,
      assetIds: input.assetIds,
    }),
    projectResult: (result) => {
      const parsed = collectionAssetsAddWorkerResultSchema.safeParse(result);
      return parsed.success ? { collectionId: parsed.data.collectionId } : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'collection.assets.remove',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '从普通合集移除资产。',
    deprecated: false,
    inputSchema: domainB2CommandInputSchemas['collection.assets.remove'],
    resultSchema: domainB2CommandResultSchemas['collection.assets.remove'],
    workerResultSchema: collectionAssetsRemoveWorkerResultSchema,
    requiredCapabilities: ['library.read', 'asset.read', 'collection.read', 'collection.write'],
    allowedSources: allInteractiveSources,
    impact: 'metadata-write',
    targetScope: 'asset-set',
    supportsBatch: true,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: false,
    supportsUndo: false,
    history: { policy: 'reversible', recipeKind: 'collection-assets-remove', group: 'single-command' },
    atomicity: 'single-transaction',
    approvalPolicy: 'execution',
    mcp: { public: false, toolName: 'serpent_collection_assets_remove', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainB2CommandInput<'collection.assets.remove'>) => ({
      type: 'collection.assets.remove',
      libraryId,
      collectionId: input.collectionId,
      assetIds: input.assetIds,
    }),
    projectResult: (result) => {
      const parsed = collectionAssetsRemoveWorkerResultSchema.safeParse(result);
      return parsed.success ? { collectionId: parsed.data.collectionId } : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'collection.assets.reorder', apiVersion: AUTOMATION_API_VERSION, summary: '重排合集中的资产。', deprecated: false,
    inputSchema: domainB2CommandInputSchemas['collection.assets.reorder'], resultSchema: domainB2CommandResultSchemas['collection.assets.reorder'], workerResultSchema: collectionAssetsReorderedWorkerResultSchema,
    requiredCapabilities: ['library.read', 'collection.write'], allowedSources: allInteractiveSources, impact: 'metadata-write', targetScope: 'library', supportsBatch: true,
    supportsDryRun: false, supportsIdempotencyKey: false, supportsCancellation: false, supportsDetach: false, supportsUndo: false, history: { policy: 'reversible', recipeKind: 'collection-snapshot', group: 'single-command' }, atomicity: 'single-transaction', approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_collection_assets_reorder', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainB2CommandInput<'collection.assets.reorder'>) => ({ type: 'collection.assets.reorder', libraryId, collectionId: input.collectionId, orderedAssetIds: input.orderedAssetIds }),
    projectResult: (result) => { const parsed = collectionAssetsReorderedWorkerResultSchema.safeParse(result); return parsed.success ? { collectionId: parsed.data.collectionId } : undefined; },
  }),
  defineReadDescriptor({
    commandId: 'collection.assets.list', summary: '列出合集中的资产。', inputSchema: domainB2CommandInputSchemas['collection.assets.list'], resultSchema: domainB2CommandResultSchemas['collection.assets.list'], workerResultSchema: collectionAssetsListWorkerResultSchema,
    requiredCapabilities: ['library.read', 'asset.read', 'collection.read'], allowedSources: allReadSources, targetScope: 'library', supportsBatch: false,
    mcp: { public: true, toolName: 'serpent_collection_assets_list', outputLimit: AUTOMATION_MAX_PAGE_SIZE },
    toWorkerCommand: (libraryId, input: DomainB2CommandInput<'collection.assets.list'>) => ({ type: 'collection.assets.list', libraryId, collectionId: input.collectionId, recursive: input.recursive }),
    projectResult: (result, _libraryId, input) => { const parsed = collectionAssetsListWorkerResultSchema.safeParse(result); return parsed.success ? pageFromCompleteList(parsed.data.assets.map(automationAssetSummary), input) : undefined; },
  }),
  defineReadDescriptor({
    commandId: 'collection.assets.memberships',
    summary: '读取一组资产所属的合集关系。',
    inputSchema: domainB2CommandInputSchemas['collection.assets.memberships'],
    resultSchema: domainB2CommandResultSchemas['collection.assets.memberships'],
    workerResultSchema: collectionMembershipsWorkerResultSchema,
    requiredCapabilities: ['library.read', 'asset.read', 'collection.read'],
    allowedSources: allReadSources,
    targetScope: 'asset-set',
    supportsBatch: true,
    mcp: { public: true, toolName: 'serpent_collection_asset_memberships', outputLimit: AUTOMATION_MAX_PAGE_SIZE },
    toWorkerCommand: (libraryId, input) => ({
      type: 'collection.assets.memberships',
      libraryId,
      assetIds: input.assetIds,
    }),
    projectResult: (result, _libraryId, input) => {
      const parsed = collectionMembershipsWorkerResultSchema.safeParse(result);
      return parsed.success ? pageFromCompleteList(parsed.data.memberships, input) : undefined;
    },
  }),
  defineReadDescriptor({
    commandId: 'smart-collection.list',
    summary: '列出资源库的智能合集。',
    inputSchema: domainB2CommandInputSchemas['smart-collection.list'],
    resultSchema: domainB2CommandResultSchemas['smart-collection.list'],
    workerResultSchema: smartCollectionListWorkerResultSchema,
    requiredCapabilities: ['library.read', 'collection.read'],
    allowedSources: allReadSources,
    targetScope: 'library',
    supportsBatch: false,
    mcp: { public: true, toolName: 'serpent_smart_collection_list', outputLimit: AUTOMATION_MAX_PAGE_SIZE },
    toWorkerCommand: (libraryId) => ({ type: 'smart-collection.list', libraryId }),
    projectResult: (result, _libraryId, input) => {
      const parsed = smartCollectionListWorkerResultSchema.safeParse(result);
      return parsed.success ? pageFromCompleteList(parsed.data.collections, input) : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'smart-collection.create', apiVersion: AUTOMATION_API_VERSION, summary: '创建按结构化查询自动维护的智能合集。', deprecated: false,
    inputSchema: domainB2CommandInputSchemas['smart-collection.create'], resultSchema: domainB2CommandResultSchemas['smart-collection.create'], workerResultSchema: smartCollectionCreatedWorkerResultSchema,
    requiredCapabilities: ['library.read', 'collection.write'], allowedSources: allInteractiveSources, impact: 'metadata-write', targetScope: 'library', supportsBatch: false,
    supportsDryRun: false, supportsIdempotencyKey: false, supportsCancellation: false, supportsDetach: false, supportsUndo: false, history: { policy: 'reversible', recipeKind: 'smart-collection-snapshot', group: 'single-command' }, atomicity: 'single-transaction', approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_smart_collection_create', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainB2CommandInput<'smart-collection.create'>) => ({ type: 'smart-collection.create', libraryId, name: input.name, queryDefinitionJson: input.queryDefinitionJson }),
    projectResult: (result) => { const parsed = smartCollectionCreatedWorkerResultSchema.safeParse(result); return parsed.success ? parsed.data.collection : undefined; },
  }),
  defineWriteDescriptor({
    commandId: 'smart-collection.update', apiVersion: AUTOMATION_API_VERSION, summary: '更新智能合集名称、规则或排序位置。', deprecated: false,
    inputSchema: domainB2CommandInputSchemas['smart-collection.update'], resultSchema: domainB2CommandResultSchemas['smart-collection.update'], workerResultSchema: smartCollectionUpdatedWorkerResultSchema,
    requiredCapabilities: ['library.read', 'collection.write'], allowedSources: allInteractiveSources, impact: 'metadata-write', targetScope: 'library', supportsBatch: false,
    supportsDryRun: false, supportsIdempotencyKey: false, supportsCancellation: false, supportsDetach: false, supportsUndo: false, history: { policy: 'reversible', recipeKind: 'smart-collection-snapshot', group: 'single-command' }, atomicity: 'single-transaction', approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_smart_collection_update', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainB2CommandInput<'smart-collection.update'>) => ({ type: 'smart-collection.update', libraryId, collectionId: input.collectionId, ...(input.name === undefined ? {} : { name: input.name }), ...(input.queryDefinitionJson === undefined ? {} : { queryDefinitionJson: input.queryDefinitionJson }), ...(input.position === undefined ? {} : { position: input.position }) }),
    projectResult: (result) => { const parsed = smartCollectionUpdatedWorkerResultSchema.safeParse(result); return parsed.success ? parsed.data.collection : undefined; },
  }),
  defineWriteDescriptor({
    commandId: 'smart-collection.delete', apiVersion: AUTOMATION_API_VERSION, summary: '删除智能合集。', deprecated: false,
    inputSchema: domainB2CommandInputSchemas['smart-collection.delete'], resultSchema: domainB2CommandResultSchemas['smart-collection.delete'], workerResultSchema: smartCollectionDeletedWorkerResultSchema,
    requiredCapabilities: ['library.read', 'collection.write'], allowedSources: allInteractiveSources, impact: 'metadata-write', targetScope: 'library', supportsBatch: false,
    supportsDryRun: false, supportsIdempotencyKey: false, supportsCancellation: false, supportsDetach: false, supportsUndo: false, history: { policy: 'reversible', recipeKind: 'smart-collection-snapshot', group: 'single-command' }, atomicity: 'single-transaction', approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_smart_collection_delete', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainB2CommandInput<'smart-collection.delete'>) => ({ type: 'smart-collection.delete', libraryId, collectionId: input.collectionId }),
    projectResult: (result) => { const parsed = smartCollectionDeletedWorkerResultSchema.safeParse(result); return parsed.success ? { collectionId: parsed.data.collectionId } : undefined; },
  }),
  defineReadDescriptor({
    commandId: 'smart-collection.execute', summary: '执行智能合集规则并返回匹配资产。', inputSchema: domainB2CommandInputSchemas['smart-collection.execute'], resultSchema: domainB2CommandResultSchemas['smart-collection.execute'], workerResultSchema: smartCollectionExecutedWorkerResultSchema,
    requiredCapabilities: ['library.read', 'asset.read', 'collection.read'], allowedSources: allReadSources, targetScope: 'library', supportsBatch: false,
    mcp: { public: true, toolName: 'serpent_smart_collection_execute', outputLimit: AUTOMATION_MAX_PAGE_SIZE },
    toWorkerCommand: (libraryId, input: DomainB2CommandInput<'smart-collection.execute'>) => ({ type: 'smart-collection.execute', libraryId, collectionId: input.collectionId, ...(input.scopeMode === undefined ? {} : { scopeMode: input.scopeMode }), limit: input.limit, offset: input.offset }),
    projectResult: (result, _libraryId, input) => { const parsed = smartCollectionExecutedWorkerResultSchema.safeParse(result); return parsed.success ? { ...pageFromWorkerPage(parsed.data.items.map(automationAssetSummary), parsed.data.total, input) } : undefined; },
  }),
];
