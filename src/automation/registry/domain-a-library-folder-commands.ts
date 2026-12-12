import {
  z,
} from 'zod';
import {
  assetSummarySchema,
  collectionSummarySchema,
  gitignorePreviewSchema,
  ignoredPathSchema,
  linkedFolderSummarySchema,
  linkedFolderRuleSchema,
  managedFolderSummarySchema,
  smartCollectionSummarySchema,
  tagSummarySchema,
  trashedFolderSummarySchema,
} from '../../shared/asset-types';
import {
  FOLDER_NAVIGATION_COVER_CAP,
  folderNavigationCoverSchema,
  libraryNavigationSummarySchema,
} from '../../shared/library-navigation';
import type {
  WorkerCommand,
} from '../../shared/protocol/requests';
import {
  automationImportPlanSchema,
  duplicateAssetGroupSchema,
  importCompletionSchema,
  importConflictPlanSchema,
  libraryRecoveryModeSchema,
  recoveryMetadataLossSchema,
  syncCapabilitiesSchema,
  type DuplicateAssetItem,
  type WorkerResult,
} from '../../shared/protocol/responses';
import {
  looksLikeHostAbsolutePath,
  redactGitignorePreview,
  redactHostPathToBasename,
  redactIgnoredPathEntry,
  redactLinkedFolderSummary,
  resolveImportExpandImageSequences,
} from '../handlers/domain-a-host-handlers';
import {
  AUTOMATION_API_VERSION,
  AUTOMATION_MAX_PAGE_SIZE,
  nonBlankString,
  idempotencyKeySchema,
  noInputSchema,
  paginatedInputSchema,
  paginatedResultSchema,
  pageFromCompleteList,
  allReadSources,
  allInteractiveSources,
  lifecycleSources,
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
  libraryCreateWorkerResultSchema,
  libraryClosedWorkerResultSchema,
  libraryRenamedWorkerResultSchema,
  libraryDeletedWorkerResultSchema,
  libraryExportedWorkerResultSchema,
  libraryImportedWorkerResultSchema,
  fileImportWorkerResultSchema,
  libraryListWorkerResultSchema,
  libraryChangeSequenceWorkerResultSchema,
  folderListWorkerResultSchema,
  linkedFolderListWorkerResultSchema,
  folderCreateWorkerResultSchema,
  folderRenamedWorkerResultSchema,
  folderMovedWorkerResultSchema,
  folderEmptyDeletedWorkerResultSchema,
  linkedFolderCreatedWorkerResultSchema,
  linkedFolderRemovedWorkerResultSchema,
  linkedFolderRelinkedWorkerResultSchema,
  linkedFolderRulesWorkerResultSchema,
  linkedFolderRulesUpdatedWorkerResultSchema,
  assetRefreshedWorkerResultSchema,
} from './capabilities-and-helpers';

/**
 * BUG-03 fix: LinkedFolderSummary carries `absoluteRootPath` for internal
 * Main/Desktop hover UI, which must NEVER cross the AutomationGateway boundary.
 */
export const automationLinkedFolderSummarySchema = linkedFolderSummarySchema.omit({
  absoluteRootPath: true,
});

export const automationDuplicateItemSchema = z.strictObject({
  assetId: nonBlankString,
  displayName: nonBlankString,
  relativeFilePath: nonBlankString.max(4096),
  locationKind: z.enum(['managed', 'linked']),
  managedFolderId: nonBlankString.nullable(),
  linkedFolderId: nonBlankString.nullable().optional(),
  byteSize: z.number().int().nonnegative(),
  width: z.number().int().positive().nullable(),
  height: z.number().int().positive().nullable(),
  rating: z.number().int().min(0).max(5),
  favorite: z.boolean(),
  createdAt: nonBlankString,
  modifiedAt: nonBlankString,
});

export const automationDuplicateGroupSchema = z.strictObject({
  hash: nonBlankString.max(128),
  byteSize: z.number().int().nonnegative(),
  reclaimableBytes: z.number().int().nonnegative(),
  recommendedKeepAssetId: nonBlankString,
  items: z.array(automationDuplicateItemSchema).min(2).max(AUTOMATION_MAX_PAGE_SIZE),
});

export const automationFileImportDryRunPlanSchema = z.strictObject({
  targetCount: z.number().int().nonnegative(),
  executableCount: z.number().int().nonnegative(),
  blockedCount: z.number().int().nonnegative(),
  conflictCount: z.number().int().nonnegative().optional(),
  totalBytes: z.number().int().nonnegative().optional(),
  suspectedDuplicateCount: z.number().int().nonnegative().optional(),
  libraryDuplicateCount: z.number().int().nonnegative().optional(),
  nameConflictCount: z.number().int().nonnegative().optional(),
});

const automationFileImportPlannedWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('automation.file-import-planned'),
  plan: automationImportPlanSchema,
});

const fileImportOrDryRunWorkerResultSchema = z.union([
  fileImportWorkerResultSchema,
  automationFileImportPlannedWorkerResultSchema,
]);

const folderDuplicatesWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('folder.duplicates'),
  totalGroups: z.number().int().nonnegative(),
  totalDuplicates: z.number().int().nonnegative(),
  reclaimableBytes: z.number().int().nonnegative(),
  truncated: z.boolean(),
  groups: z.array(duplicateAssetGroupSchema).max(200),
});

const folderTrashedWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('folder.trashed'),
  folderId: nonBlankString,
  trashedAssetCount: z.number().int().nonnegative(),
  removedFolderCount: z.number().int().nonnegative(),
  tombstoneIds: z.array(nonBlankString).optional(),
  historyEntryId: nonBlankString.optional(),
});

const folderListTrashedWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('folder.list-trashed'),
  folders: z.array(trashedFolderSummarySchema),
});

const folderRestoredTrashedWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('folder.restored-trashed'),
  restoredFolderCount: z.number().int().nonnegative(),
  restoredAssetCount: z.number().int().nonnegative(),
  folders: z.array(managedFolderSummarySchema),
  historyEntryId: nonBlankString.optional(),
});

const folderClonedWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('folder.cloned'),
  folder: managedFolderSummarySchema,
  clonedFolderCount: z.number().int().nonnegative(),
  clonedAssetCount: z.number().int().nonnegative(),
});

const folderCoverUpdatedWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('folder.cover.updated'),
  folderIds: z.array(nonBlankString).min(1).max(100),
  hasCustomCover: z.boolean(),
});

const ignoreListWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('ignore.list'),
  paths: z.array(ignoredPathSchema),
});

const ignoreUpdatedWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('ignore.updated'),
  ignored: z.boolean(),
  path: ignoredPathSchema,
});

const ignoreGitignoreWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('ignore.gitignore'),
  content: z.string(),
});

const ignoreGitignorePreviewWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('ignore.gitignore.preview'),
  preview: gitignorePreviewSchema,
});

const ignoreGitignoreUpdatedWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('ignore.gitignore.updated'),
  content: z.string(),
});

const libraryRecoveryReportWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('library.recovery-report'),
  reportPath: nonBlankString,
});

const libraryNavigationSummaryWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('library.navigation-summary'),
  summary: libraryNavigationSummarySchema,
});

const linkedFolderRelinkBatchAppliedWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('linked-folder.relink-batch.applied'),
  relinkedFolders: z.array(linkedFolderSummarySchema),
  relinkedCount: z.number().int().nonnegative(),
  failedCount: z.number().int().nonnegative(),
});

const syncAssetCardStatusWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('sync.asset-card-status'),
  statuses: z.array(z.strictObject({
    assetId: nonBlankString,
    status: z.enum(['pending', 'conflict']),
  })),
});

function chooseRecommendedKeepAssetId(items: readonly DuplicateAssetItem[]): string {
  const sorted = [...items].sort((left, right) => {
    if (left.locationKind !== right.locationKind) {
      return left.locationKind === 'managed' ? -1 : 1;
    }
    if (right.rating !== left.rating) {
      return right.rating - left.rating;
    }
    if (left.favorite !== right.favorite) {
      return left.favorite ? -1 : 1;
    }
    const createdCmp = left.createdAt.localeCompare(right.createdAt);
    if (createdCmp !== 0) return createdCmp;
    const pathCmp = left.relativePath.localeCompare(right.relativePath);
    if (pathCmp !== 0) return pathCmp;
    return left.assetId.localeCompare(right.assetId);
  });
  return sorted[0]?.assetId ?? items[0]!.assetId;
}

function sanitizeDuplicateRelativePath(relativePath: string): string {
  if (looksLikeHostAbsolutePath(relativePath)) {
    return redactHostPathToBasename(relativePath);
  }
  return relativePath;
}

function itemMatchesNonRecursiveScope(
  item: DuplicateAssetItem,
  folderId: string | null | undefined,
): boolean {
  if (folderId === undefined || folderId === null) {
    return (
      item.locationKind === 'managed' &&
      item.folderId === null &&
      !item.relativePath.includes('/')
    );
  }
  if (item.locationKind === 'managed') {
    return item.folderId === folderId;
  }
  if (item.linkedFolderId === folderId) {
    return !item.relativePath.includes('/');
  }
  return false;
}

export const domainACommandInputSchemas = {
  'library.create': z.strictObject({
    displayName: nonBlankString.max(255),
    selectedParentPath: nonBlankString,
    idempotencyKey: idempotencyKeySchema.optional(),
  }),
  'library.list-open': noInputSchema,
  'library.list-recent': noInputSchema,
  'library.open': z.strictObject({
    libraryId: z.string().uuid().optional(),
  }),
  'library.close': noInputSchema,
  'library.rename': z.strictObject({ displayName: nonBlankString.max(255) }),
  'library.delete-from-disk': noInputSchema,
  'library.export': z.strictObject({
    destinationPath: nonBlankString,
    format: z.enum(['folder', 'zip']),
    includeLinkedContent: z.boolean().default(false),
  }),
  'library.import-folder': z.strictObject({
    sourceFolderPath: nonBlankString,
    copyToParentPath: nonBlankString.optional(),
  }),
  'library.import-zip': z.strictObject({
    sourceZipPath: nonBlankString,
    destinationParentPath: nonBlankString,
  }),
  'library.show-in-desktop': z.strictObject({
    libraryId: z.string().uuid(),
  }),
  'file.import': z.strictObject({
    sourceKind: z.enum(['files', 'folder']),
    sourcePaths: z.array(nonBlankString).min(1).max(10_000),
    targetFolderId: nonBlankString.optional(),
    imageSequenceFps: z.number().int().min(1).max(240).optional(),
    expandImageSequences: z.boolean().optional(),
    createImageSequence: z.boolean().optional(),
    dryRun: z.boolean().optional(),
    idempotencyKey: idempotencyKeySchema.optional(),
  }),
  'library.inspect': noInputSchema,
  'library.change-sequence': noInputSchema,
  'library.recovery-report': noInputSchema,
  'library.navigation-summary': z.strictObject({
    showIgnored: z.boolean().optional(),
    includeTrashedFolders: z.boolean().optional(),
  }),
  'folder.list': paginatedInputSchema({
    showIgnored: z.boolean().optional(),
  }),
  'linked-folder.list': paginatedInputSchema({
    showIgnored: z.boolean().optional(),
  }),
  'folder.find-duplicates': paginatedInputSchema({
    folderId: nonBlankString.max(4096).nullable().optional(),
    recursive: z.boolean().optional(),
    showIgnored: z.boolean().optional(),
  }),
  'folder.create': z.strictObject({
    name: nonBlankString.max(255),
    parentFolderId: z.string().uuid().nullable().optional(),
  }),
  'folder.rename': z.strictObject({
    folderId: nonBlankString,
    newName: nonBlankString.max(255),
  }),
  'folder.move': z.strictObject({
    folderIds: z.array(nonBlankString).min(1).max(10_000),
    targetParentFolderId: nonBlankString.nullable(),
    conflictStrategy: z.enum(['keep-both', 'skip']).default('keep-both'),
  }),
  'folder.delete-empty': z.strictObject({
    folderIds: z.array(nonBlankString).min(1).max(10_000),
  }),
  'folder.trash': z.strictObject({
    folderId: nonBlankString,
  }),
  'folder.list-trashed': paginatedInputSchema({}),
  'folder.restore-trashed': z.strictObject({
    tombstoneId: nonBlankString,
    conflictStrategy: z.enum(['error', 'keep-both']).optional(),
  }),
  'folder.clone': z.strictObject({
    folderId: nonBlankString,
  }),
  'folder.cover.set-asset': z.strictObject({
    folderIds: z.array(nonBlankString.max(4096)).min(1).max(100),
    assetId: nonBlankString.max(255),
  }),
  'folder.cover.clear': z.strictObject({
    folderIds: z.array(nonBlankString.max(4096)).min(1).max(100),
  }),
  'ignore.list': paginatedInputSchema({}),
  'ignore.set': z.strictObject({
    locationKind: z.enum(['managed', 'linked']),
    linkedFolderId: nonBlankString.max(255).nullable().optional(),
    relativePath: z.string().max(4096),
    pathKind: z.enum(['asset', 'folder', 'extension']),
    ignored: z.boolean(),
  }),
  'ignore.gitignore.get': noInputSchema,
  'ignore.gitignore.preview': z.strictObject({
    content: z.string().max(1_000_000),
  }),
  'ignore.gitignore.set': z.strictObject({
    content: z.string().max(1_000_000),
  }),
  'linked-folder.create': z.strictObject({
    sourceRootPath: nonBlankString,
    displayName: nonBlankString.max(255).optional(),
  }),
  'linked-folder.relink': z.strictObject({ folderId: nonBlankString, newRootPath: nonBlankString }),
  'linked-folder.relink-batch.preview': z.strictObject({
    candidateParentPath: nonBlankString.max(4096),
    folderIds: z.array(nonBlankString.max(255)).min(1).max(500).optional(),
  }),
  'linked-folder.relink-batch.apply': z.strictObject({
    previewId: nonBlankString.max(255).optional(),
    folderIds: z.array(nonBlankString.max(255)).min(1).max(500).optional(),
    mappings: z.array(z.strictObject({
      folderId: nonBlankString.max(255),
      newRootPath: nonBlankString.max(4096),
    })).min(1).max(500).optional(),
  }),
  'linked-folder.remove': z.strictObject({ folderId: nonBlankString }),
  'linked-folder.rules.get': z.strictObject({ folderId: nonBlankString }),
  'linked-folder.rules.set': z.strictObject({
    folderId: nonBlankString,
    rules: z.array(linkedFolderRuleSchema).max(200),
  }),
  'linked-folder.refresh': noInputSchema,
  'sync.probe': noInputSchema,
  'sync.preview': noInputSchema,
  'sync.run': z.strictObject({
    dryRun: z.boolean().optional(),
  }),
  'sync.asset-card-status': z.strictObject({
    assetIds: z.array(nonBlankString.max(255)).max(300).optional(),
  }),
} as const;

export const domainACommandResultSchemas = {
  'library.create': z.strictObject({
    libraryId: nonBlankString,
    displayName: nonBlankString,
    contextRevision: z.number().int().nonnegative().optional(),
  }),
  'library.list-open': z.strictObject({
    libraries: z.array(z.strictObject({
      libraryId: nonBlankString,
      displayName: nonBlankString,
      active: z.boolean(),
    })).max(64),
    activeLibraryId: nonBlankString.nullable(),
    contextRevision: z.number().int().nonnegative(),
  }),
  'library.list-recent': z.array(z.strictObject({
    libraryId: nonBlankString.nullable(),
    displayName: nonBlankString,
  })),
  'library.open': z.strictObject({
    libraryId: nonBlankString,
    displayName: nonBlankString,
    contextRevision: z.number().int().nonnegative(),
  }),
  'library.show-in-desktop': z.strictObject({
    libraryId: nonBlankString,
    displayName: nonBlankString,
    contextRevision: z.number().int().nonnegative(),
  }),
  'library.close': z.strictObject({ libraryId: nonBlankString, closed: z.literal(true) }),
  'library.rename': z.strictObject({ libraryId: nonBlankString, displayName: nonBlankString }),
  'library.delete-from-disk': z.strictObject({ libraryId: nonBlankString, deleted: z.literal(true) }),
  'library.export': z.strictObject({
    exportId: nonBlankString,
    libraryId: nonBlankString,
    format: z.enum(['folder', 'zip']),
    fileCount: z.number().int().nonnegative(),
    totalBytes: z.number().int().nonnegative(),
    excludedPreviewCount: z.number().int().nonnegative(),
    includedLinkedContent: z.boolean(),
    durationMs: z.number().int().nonnegative(),
  }),
  'library.import-folder': z.strictObject({ importId: nonBlankString, libraryId: nonBlankString, displayName: nonBlankString }),
  'library.import-zip': z.strictObject({ importId: nonBlankString, libraryId: nonBlankString, displayName: nonBlankString }),
  'file.import': z.union([
    z.strictObject({
      status: z.literal('conflicts'),
      dryRun: z.boolean().optional(),
      plan: importConflictPlanSchema,
    }),
    z.strictObject({
      status: z.literal('completed'),
      dryRun: z.boolean().optional(),
      historyEntryId: nonBlankString.optional(),
      completion: importCompletionSchema,
    }),
    z.strictObject({
      status: z.literal('dry-run').optional(),
      dryRun: z.literal(true),
      plan: automationFileImportDryRunPlanSchema,
    }),
  ]),
  'library.inspect': z.strictObject({
    libraryId: nonBlankString,
    displayName: nonBlankString,
  }),
  'library.change-sequence': z.strictObject({
    changeSequence: z.number().int().nonnegative(),
  }),
  'library.recovery-report': z.strictObject({
    libraryId: nonBlankString,
    hasRecoveryReport: z.boolean(),
    reportFileName: nonBlankString.nullable(),
    recovery: z.strictObject({
      mode: libraryRecoveryModeSchema,
      recoveredFrom: nonBlankString.optional(),
      recoveredAssetCount: z.number().int().nonnegative().optional(),
      metadataRecovered: z.boolean().optional(),
      metadataLosses: z.array(recoveryMetadataLossSchema).optional(),
      primaryFailure: z.string().max(2048).optional(),
      createdAt: nonBlankString.optional(),
    }).nullable().optional(),
  }),
  'library.navigation-summary': z.strictObject({
    libraryId: nonBlankString,
    changeSequence: z.number().int().nonnegative(),
    allAssetCount: z.number().int().nonnegative(),
    rootAssetCount: z.number().int().nonnegative(),
    trashedAssetCount: z.number().int().nonnegative(),
    folders: z.array(managedFolderSummarySchema),
    linkedFolders: z.array(automationLinkedFolderSummarySchema),
    tags: z.array(tagSummarySchema),
    collections: z.array(collectionSummarySchema),
    smartCollections: z.array(smartCollectionSummarySchema),
    trashedFolders: z.array(trashedFolderSummarySchema),
    folderCovers: z.array(folderNavigationCoverSchema).max(FOLDER_NAVIGATION_COVER_CAP).optional(),
  }),
  'folder.list': paginatedResultSchema(managedFolderSummarySchema),
  'folder.find-duplicates': paginatedResultSchema(automationDuplicateGroupSchema).extend({
    totalGroups: z.number().int().nonnegative(),
    totalDuplicates: z.number().int().nonnegative(),
    reclaimableBytes: z.number().int().nonnegative(),
    truncated: z.boolean(),
  }),
  'folder.rename': managedFolderSummarySchema,
  'folder.move': z.strictObject({ movedCount: z.number().int().nonnegative(), skippedCount: z.number().int().nonnegative(), folders: z.array(managedFolderSummarySchema) }),
  'folder.delete-empty': z.strictObject({ deletedFolderIds: z.array(nonBlankString) }),
  'folder.trash': z.strictObject({
    folderId: nonBlankString,
    trashedAssetCount: z.number().int().nonnegative(),
    removedFolderCount: z.number().int().nonnegative(),
    tombstoneId: nonBlankString.nullable(),
    tombstoneIds: z.array(nonBlankString).optional(),
    historyEntryId: nonBlankString.optional(),
  }),
  'folder.list-trashed': paginatedResultSchema(trashedFolderSummarySchema),
  'folder.restore-trashed': z.strictObject({
    restoredFolderCount: z.number().int().nonnegative(),
    restoredAssetCount: z.number().int().nonnegative(),
    folders: z.array(managedFolderSummarySchema),
    historyEntryId: nonBlankString.optional(),
  }),
  'folder.clone': z.strictObject({
    folder: managedFolderSummarySchema,
    clonedFolderCount: z.number().int().nonnegative(),
    clonedAssetCount: z.number().int().nonnegative(),
  }),
  'folder.cover.set-asset': z.strictObject({
    folderIds: z.array(nonBlankString).min(1).max(100),
    hasCustomCover: z.boolean(),
  }),
  'folder.cover.clear': z.strictObject({
    folderIds: z.array(nonBlankString).min(1).max(100),
    hasCustomCover: z.boolean(),
  }),
  'ignore.list': paginatedResultSchema(ignoredPathSchema),
  'ignore.set': z.strictObject({
    ignored: z.boolean(),
    path: ignoredPathSchema,
  }),
  'ignore.gitignore.get': z.strictObject({
    content: z.string(),
  }),
  'ignore.gitignore.preview': gitignorePreviewSchema,
  'ignore.gitignore.set': z.strictObject({
    content: z.string(),
  }),
  'linked-folder.list': paginatedResultSchema(automationLinkedFolderSummarySchema),
  'linked-folder.create': automationLinkedFolderSummarySchema,
  'linked-folder.relink': automationLinkedFolderSummarySchema,
  'linked-folder.relink-batch.preview': z.strictObject({
    previewId: nonBlankString,
    matchedCount: z.number().int().nonnegative(),
    unmatchedCount: z.number().int().nonnegative(),
    items: z.array(z.strictObject({
      folderId: nonBlankString,
      displayName: nonBlankString,
      candidateSubpath: nonBlankString.max(4096),
      matched: z.boolean(),
    })).max(AUTOMATION_MAX_PAGE_SIZE),
  }),
  'linked-folder.relink-batch.apply': z.strictObject({
    relinkedFolders: z.array(automationLinkedFolderSummarySchema),
    relinkedCount: z.number().int().nonnegative(),
    failedCount: z.number().int().nonnegative(),
  }),
  'linked-folder.remove': z.strictObject({ folderId: nonBlankString, removedAssetCount: z.number().int().nonnegative() }),
  'linked-folder.rules.get': z.array(linkedFolderRuleSchema),
  'linked-folder.rules.set': z.strictObject({ rules: z.array(linkedFolderRuleSchema), hiddenCount: z.number().int().nonnegative(), restoredCount: z.number().int().nonnegative() }),
  'linked-folder.refresh': z.strictObject({ changedCount: z.number().int().nonnegative(), missingCount: z.number().int().nonnegative(), assets: z.array(assetSummarySchema) }),
  'folder.create': z.strictObject({
    id: nonBlankString,
    parentId: nonBlankString.nullable(),
    name: nonBlankString,
  }),
  'sync.probe': z.strictObject({
    configured: z.boolean(),
    reachable: z.boolean().optional(),
    remoteLibraryId: nonBlankString.nullable().optional(),
    remoteDirectoryName: nonBlankString.nullable().optional(),
    autoSyncEnabled: z.boolean().optional(),
    lastSyncedAt: nonBlankString.nullable().optional(),
    status: z.enum(['not_configured', 'missing_server', 'reachable', 'unreachable']),
    errorCode: nonBlankString.optional(),
    errorReason: nonBlankString.optional(),
    capabilities: syncCapabilitiesSchema.optional(),
  }),
  'sync.preview': z.strictObject({
    configured: z.boolean(),
    status: z.enum(['not_configured', 'missing_server', 'ready']),
    remoteDirectoryName: nonBlankString.nullable(),
    uploadCount: z.number().int().nonnegative(),
    downloadCount: z.number().int().nonnegative(),
    deleteCount: z.number().int().nonnegative(),
    conflictCount: z.number().int().nonnegative(),
    newLocalCount: z.number().int().nonnegative(),
    newRemoteCount: z.number().int().nonnegative(),
    remoteDeleteCount: z.number().int().nonnegative(),
    localRecycleCount: z.number().int().nonnegative(),
    capabilities: syncCapabilitiesSchema.optional(),
  }),
  'sync.run': z.strictObject({
    configured: z.boolean(),
    dryRun: z.boolean(),
    status: z.enum(['not_configured', 'missing_server', 'dry-run', 'completed']),
    remoteDirectoryName: nonBlankString.nullable(),
    uploadCount: z.number().int().nonnegative(),
    downloadCount: z.number().int().nonnegative(),
    deleteCount: z.number().int().nonnegative(),
    conflictCount: z.number().int().nonnegative(),
    newLocalCount: z.number().int().nonnegative(),
    newRemoteCount: z.number().int().nonnegative(),
    remoteDeleteCount: z.number().int().nonnegative(),
    localRecycleCount: z.number().int().nonnegative(),
    conflicts: z.array(z.strictObject({
      syncId: nonBlankString,
      conflictCopyPath: nonBlankString.max(4096),
    })).max(AUTOMATION_MAX_PAGE_SIZE),
    lastSyncedAt: nonBlankString.nullable(),
    capabilities: syncCapabilitiesSchema.optional(),
  }),
  'sync.asset-card-status': z.strictObject({
    configured: z.boolean().optional(),
    statuses: z.array(z.strictObject({
      assetId: nonBlankString,
      status: z.enum(['pending', 'conflict', 'synced']),
    })).max(300),
  }),
} as const;

export type DomainACommandId = keyof typeof domainACommandInputSchemas;
export type DomainACommandInput<Id extends DomainACommandId> = z.infer<(typeof domainACommandInputSchemas)[Id]>;
export type DomainACommandResult<Id extends DomainACommandId> = z.infer<(typeof domainACommandResultSchemas)[Id]>;

interface DomainACommandDescriptor<Id extends DomainACommandId = DomainACommandId> {
  commandId: Id;
  apiVersion: typeof AUTOMATION_API_VERSION;
  summary: string;
  deprecated: false;
  inputSchema: (typeof domainACommandInputSchemas)[Id];
  resultSchema: (typeof domainACommandResultSchemas)[Id];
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
    input: DomainACommandInput<Id>,
    plan?: AutomationFileOperationPlanProof,
  ): WorkerCommand;
  projectResult(
    result: WorkerResult,
    libraryId: string,
    input: DomainACommandInput<Id>,
  ): DomainACommandResult<Id> | undefined;
}

function defineWriteDescriptor<Id extends DomainACommandId>(
  descriptor: DomainACommandDescriptor<Id>,
): UntypedAutomationCommandDescriptor {
  return descriptor as unknown as UntypedAutomationCommandDescriptor;
}

function defineReadDescriptor<Id extends DomainACommandId>(
  descriptor: Omit<
    DomainACommandDescriptor<Id>,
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

export const domainACommandDescriptors: readonly UntypedAutomationCommandDescriptor[] = [
  defineWriteDescriptor({
    commandId: 'library.create',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '创建一个资源库并返回其稳定 libraryId；不会建立 MCP session 默认资源库。',
    deprecated: false,
    inputSchema: domainACommandInputSchemas['library.create'],
    resultSchema: domainACommandResultSchemas['library.create'],
    workerResultSchema: libraryCreateWorkerResultSchema,
    requiredCapabilities: ['library.create'],
    allowedSources: ['desktop-console', 'script', 'mcp', 'test'],
    impact: 'file-write',
    targetScope: 'library',
    supportsBatch: false,
    supportsDryRun: true,
    supportsIdempotencyKey: true,
    supportsCancellation: false,
    supportsDetach: false,
    supportsUndo: false,
    atomicity: 'recoverable-file-operation',
    approvalPolicy: 'plan',
    mcp: {
      public: false,
      toolName: 'serpent_library_create',
      outputLimit: 1,
      inputSchema: z.strictObject({
        displayName: nonBlankString.max(255),
        selectedParentPath: nonBlankString,
        idempotencyKey: idempotencyKeySchema.optional(),
      }),
    },
    libraryContext: 'transition',
    toWorkerCommand: (_libraryId, input: DomainACommandInput<'library.create'>) => ({
      type: 'library.create',
      displayName: input.displayName,
      selectedParentPath: input.selectedParentPath,
    }),
    projectResult: (result) => {
      const parsed = libraryCreateWorkerResultSchema.safeParse(result);
      return parsed.success
        ? { libraryId: parsed.data.library.libraryId, displayName: parsed.data.library.displayName }
        : undefined;
    },
  }),
  defineReadDescriptor({
    commandId: 'library.list-open',
    summary: '列出当前已打开的资源库，不返回磁盘路径；没有资源库时返回空列表。',
    inputSchema: domainACommandInputSchemas['library.list-open'],
    resultSchema: domainACommandResultSchemas['library.list-open'],
    workerResultSchema: z.never(),
    requiredCapabilities: [],
    allowedSources: lifecycleSources,
    targetScope: 'library',
    supportsBatch: false,
    mcp: { public: true, toolName: 'serpent_library_list_open', outputLimit: 1 },
    libraryContext: 'none',
    toWorkerCommand: () => {
      throw new Error('library.list-open is resolved by Desktop Main.');
    },
    projectResult: () => undefined,
  }),
  defineReadDescriptor({
    commandId: 'library.open',
    summary: '打开指定的已知资源库；不指定 libraryId 时返回需要路径的错误，不打开系统选择器。',
    inputSchema: domainACommandInputSchemas['library.open'],
    resultSchema: domainACommandResultSchemas['library.open'],
    workerResultSchema: z.never(),
    requiredCapabilities: [],
    allowedSources: lifecycleSources,
    targetScope: 'library',
    supportsBatch: false,
    mcp: { public: true, toolName: 'serpent_library_open', outputLimit: 1 },
    libraryContext: 'transition',
    toWorkerCommand: () => {
      throw new Error('library.open is resolved by Desktop Main.');
    },
    projectResult: () => undefined,
  }),
  defineReadDescriptor({
    commandId: 'library.show-in-desktop',
    summary: '请求 Desktop 显示指定资源库；不会改变 MCP 后续调用的目标。',
    inputSchema: domainACommandInputSchemas['library.show-in-desktop'],
    resultSchema: domainACommandResultSchemas['library.show-in-desktop'],
    workerResultSchema: z.never(),
    requiredCapabilities: [],
    allowedSources: lifecycleSources,
    targetScope: 'library',
    supportsBatch: false,
    mcp: { public: true, toolName: 'serpent_library_show_in_desktop', outputLimit: 1 },
    libraryContext: 'transition',
    toWorkerCommand: () => {
      throw new Error('library.show-in-desktop is resolved by Desktop Main.');
    },
    projectResult: () => undefined,
  }),
  defineReadDescriptor({
    commandId: 'library.list-recent',
    summary: '列出最近使用过的资源库；只返回稳定 ID 和显示名。',
    inputSchema: domainACommandInputSchemas['library.list-recent'],
    resultSchema: domainACommandResultSchemas['library.list-recent'],
    workerResultSchema: z.never(),
    requiredCapabilities: [], allowedSources: lifecycleSources, targetScope: 'library', supportsBatch: false,
    mcp: { public: true, toolName: 'serpent_library_list_recent', outputLimit: 64 }, libraryContext: 'none',
    toWorkerCommand: () => { throw new Error('library.list-recent is resolved by Desktop Main.'); }, projectResult: () => undefined,
  }),
  defineWriteDescriptor({
    commandId: 'library.close',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '关闭当前资源库。', deprecated: false,
    inputSchema: domainACommandInputSchemas['library.close'], resultSchema: domainACommandResultSchemas['library.close'], workerResultSchema: libraryClosedWorkerResultSchema,
    requiredCapabilities: ['library.read'], allowedSources: lifecycleSources, impact: 'metadata-write', targetScope: 'library', supportsBatch: false,
    supportsDryRun: false, supportsIdempotencyKey: false, supportsCancellation: false, supportsDetach: false, supportsUndo: false,
    atomicity: 'single-transaction', approvalPolicy: 'execution', mcp: { public: true, toolName: 'serpent_library_close', outputLimit: 1 },
    toWorkerCommand: (libraryId) => ({ type: 'library.close', libraryId }),
    projectResult: (result) => { const parsed = libraryClosedWorkerResultSchema.safeParse(result); return parsed.success ? { libraryId: parsed.data.libraryId, closed: true as const } : undefined; },
  }),
  defineWriteDescriptor({
    commandId: 'library.rename', apiVersion: AUTOMATION_API_VERSION, summary: '重命名当前资源库。', deprecated: false,
    inputSchema: domainACommandInputSchemas['library.rename'], resultSchema: domainACommandResultSchemas['library.rename'], workerResultSchema: libraryRenamedWorkerResultSchema,
    requiredCapabilities: ['library.read'], allowedSources: allInteractiveSources, impact: 'metadata-write', targetScope: 'library', supportsBatch: false,
    supportsDryRun: false, supportsIdempotencyKey: false, supportsCancellation: false, supportsDetach: false, supportsUndo: false,
    atomicity: 'single-transaction', approvalPolicy: 'execution', mcp: { public: true, toolName: 'serpent_library_rename', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainACommandInput<'library.rename'>) => ({ type: 'library.rename', libraryId, displayName: input.displayName }),
    projectResult: (result) => { const parsed = libraryRenamedWorkerResultSchema.safeParse(result); return parsed.success ? { libraryId: parsed.data.library.libraryId, displayName: parsed.data.library.displayName } : undefined; },
  }),
  defineWriteDescriptor({
    commandId: 'library.delete-from-disk', apiVersion: AUTOMATION_API_VERSION,
    summary: '从磁盘永久删除当前资源库及其托管内容；链接源目录不受影响。', deprecated: false,
    inputSchema: domainACommandInputSchemas['library.delete-from-disk'], resultSchema: domainACommandResultSchemas['library.delete-from-disk'], workerResultSchema: libraryDeletedWorkerResultSchema,
    requiredCapabilities: [], allowedSources: ['mcp'], impact: 'destructive', targetScope: 'library', supportsBatch: false,
    supportsDryRun: false, supportsIdempotencyKey: false, supportsCancellation: false, supportsDetach: false, supportsUndo: false,
    history: { policy: 'barrier' },
    atomicity: 'best-effort', approvalPolicy: 'none', criticalOperation: true, mcp: { public: true, toolName: 'serpent_library_delete_from_disk', outputLimit: 1 },
    toWorkerCommand: (libraryId) => ({ type: 'library.delete-from-disk', libraryId }),
    projectResult: (result) => { const parsed = libraryDeletedWorkerResultSchema.safeParse(result); return parsed.success ? { libraryId: parsed.data.libraryId, deleted: true as const } : undefined; },
  }),
  defineWriteDescriptor({
    commandId: 'library.export', apiVersion: AUTOMATION_API_VERSION, summary: '将当前资源库导出到显式指定的文件夹或 ZIP 路径。', deprecated: false,
    inputSchema: domainACommandInputSchemas['library.export'], resultSchema: domainACommandResultSchemas['library.export'], workerResultSchema: libraryExportedWorkerResultSchema,
    requiredCapabilities: ['library.read'], allowedSources: allInteractiveSources, impact: 'file-write', targetScope: 'library', supportsBatch: false,
    supportsDryRun: false, supportsIdempotencyKey: false, supportsCancellation: true, supportsDetach: true, supportsUndo: false,
    atomicity: 'recoverable-file-operation', approvalPolicy: 'execution', mcp: { public: true, toolName: 'serpent_library_export', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainACommandInput<'library.export'>) => ({ type: 'library.export', libraryId, destinationPath: input.destinationPath, format: input.format, includeLinkedContent: input.includeLinkedContent }),
    projectResult: (result) => { const parsed = libraryExportedWorkerResultSchema.safeParse(result); return parsed.success ? { exportId: parsed.data.exportId, libraryId: parsed.data.libraryId, format: parsed.data.format, fileCount: parsed.data.fileCount, totalBytes: parsed.data.totalBytes, excludedPreviewCount: parsed.data.excludedPreviewCount, includedLinkedContent: parsed.data.includedLinkedContent, durationMs: parsed.data.durationMs } : undefined; },
  }),
  defineWriteDescriptor({
    commandId: 'library.import-folder', apiVersion: AUTOMATION_API_VERSION, summary: '从显式指定的文件夹导入一个已导出的资源库。', deprecated: false,
    inputSchema: domainACommandInputSchemas['library.import-folder'], resultSchema: domainACommandResultSchemas['library.import-folder'], workerResultSchema: libraryImportedWorkerResultSchema,
    requiredCapabilities: ['library.create'], allowedSources: allInteractiveSources, impact: 'file-write', targetScope: 'library', libraryContext: 'none', supportsBatch: false,
    supportsDryRun: false, supportsIdempotencyKey: false, supportsCancellation: false, supportsDetach: true, supportsUndo: false,
    atomicity: 'recoverable-file-operation', approvalPolicy: 'execution', mcp: { public: true, toolName: 'serpent_library_import_folder', outputLimit: 1 },
    toWorkerCommand: (_libraryId, input: DomainACommandInput<'library.import-folder'>) => ({ type: 'library.import-folder', sourceFolderPath: input.sourceFolderPath, ...(input.copyToParentPath === undefined ? {} : { copyToParentPath: input.copyToParentPath }) }),
    projectResult: (result) => { const parsed = libraryImportedWorkerResultSchema.safeParse(result); return parsed.success ? { importId: parsed.data.importId, libraryId: parsed.data.libraryId, displayName: parsed.data.displayName } : undefined; },
  }),
  defineWriteDescriptor({
    commandId: 'library.import-zip', apiVersion: AUTOMATION_API_VERSION, summary: '从显式指定的 ZIP 文件导入一个资源库。', deprecated: false,
    inputSchema: domainACommandInputSchemas['library.import-zip'], resultSchema: domainACommandResultSchemas['library.import-zip'], workerResultSchema: libraryImportedWorkerResultSchema,
    requiredCapabilities: ['library.create'], allowedSources: allInteractiveSources, impact: 'file-write', targetScope: 'library', libraryContext: 'none', supportsBatch: false,
    supportsDryRun: false, supportsIdempotencyKey: false, supportsCancellation: false, supportsDetach: true, supportsUndo: false,
    atomicity: 'recoverable-file-operation', approvalPolicy: 'execution', mcp: { public: true, toolName: 'serpent_library_import_zip', outputLimit: 1 },
    toWorkerCommand: (_libraryId, input: DomainACommandInput<'library.import-zip'>) => ({ type: 'library.import-zip', sourceZipPath: input.sourceZipPath, destinationParentPath: input.destinationParentPath }),
    projectResult: (result) => { const parsed = libraryImportedWorkerResultSchema.safeParse(result); return parsed.success ? { importId: parsed.data.importId, libraryId: parsed.data.libraryId, displayName: parsed.data.displayName } : undefined; },
  }),
  defineWriteDescriptor({
    commandId: 'file.import',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '将文件或目录复制导入当前资源库；支持 dryRun 预演与序列帧自动合成控制。',
    deprecated: false,
    inputSchema: domainACommandInputSchemas['file.import'],
    resultSchema: domainACommandResultSchemas['file.import'],
    workerResultSchema: fileImportOrDryRunWorkerResultSchema,
    requiredCapabilities: ['library.read', 'asset.read', 'file.import'],
    allowedSources: allInteractiveSources,
    impact: 'file-write',
    targetScope: 'library',
    supportsBatch: true,
    supportsDryRun: true,
    supportsIdempotencyKey: true,
    supportsCancellation: true,
    supportsDetach: true,
    supportsUndo: false,
    history: { policy: 'reversible', recipeKind: 'asset-trash', group: 'single-command' },
    atomicity: 'recoverable-file-operation',
    approvalPolicy: 'plan',
    mcp: {
      public: false,
      toolName: 'serpent_file_import',
      outputLimit: AUTOMATION_MAX_PAGE_SIZE,
      inputSchema: z.strictObject({
        sourceKind: z.enum(['files', 'folder']),
        sourcePaths: z.array(nonBlankString).min(1).max(1_000),
        targetFolderId: nonBlankString.optional(),
        imageSequenceFps: z.number().int().min(1).max(240).optional(),
        expandImageSequences: z.boolean().optional(),
        createImageSequence: z.boolean().optional(),
        dryRun: z.boolean().optional(),
        idempotencyKey: idempotencyKeySchema.optional(),
      }),
    },
    toWorkerCommand: (libraryId, input: DomainACommandInput<'file.import'>, plan) => {
      const expandImageSequences = resolveImportExpandImageSequences(input);
      if (input.dryRun === true) {
        return {
          type: 'automation.file-import-plan',
          libraryId,
          sourceKind: input.sourceKind,
          sourcePaths: input.sourcePaths.slice(0, 1_000),
          ...(input.targetFolderId === undefined ? {} : { targetFolderId: input.targetFolderId }),
          ...(input.imageSequenceFps === undefined ? {} : { imageSequenceFps: input.imageSequenceFps }),
          ...(expandImageSequences === undefined ? {} : { expandImageSequences }),
        };
      }
      return {
        type: 'asset.import.prepare',
        libraryId,
        sourceKind: input.sourceKind,
        sourcePaths: input.sourcePaths,
        ...(input.targetFolderId === undefined ? {} : { targetFolderId: input.targetFolderId }),
        ...(input.imageSequenceFps === undefined ? {} : { imageSequenceFps: input.imageSequenceFps }),
        ...(expandImageSequences === undefined ? {} : { expandImageSequences }),
        ...(input.createImageSequence === undefined ? {} : { createImageSequence: input.createImageSequence }),
        ...(plan?.importPlan === undefined ? {} : { automationPlan: plan.importPlan }),
      };
    },
    projectResult: (result) => {
      const dryRunParsed = automationFileImportPlannedWorkerResultSchema.safeParse(result);
      if (dryRunParsed.success) {
        const { plan } = dryRunParsed.data;
        const blockedCount = plan.suspectedDuplicateCount + plan.nameConflictCount;
        return {
          status: 'dry-run' as const,
          dryRun: true as const,
          plan: {
            targetCount: plan.fileCount,
            executableCount: Math.max(0, plan.fileCount - blockedCount),
            blockedCount,
            conflictCount: plan.nameConflictCount,
            totalBytes: plan.totalBytes,
            suspectedDuplicateCount: plan.suspectedDuplicateCount,
            libraryDuplicateCount: plan.libraryDuplicateCount,
            nameConflictCount: plan.nameConflictCount,
          },
        };
      }
      const parsed = fileImportWorkerResultSchema.safeParse(result);
      if (!parsed.success) return undefined;
      if (parsed.data.type === 'asset.import.conflicts') {
        return { status: 'conflicts', plan: parsed.data.plan };
      }
      const rawHistoryId = (result as { historyEntryId?: unknown }).historyEntryId;
      const historyEntryId =
        typeof rawHistoryId === 'string' && rawHistoryId.trim().length > 0
          ? rawHistoryId
          : undefined;
      return {
        status: 'completed',
        completion: parsed.data.completion,
        ...(historyEntryId === undefined ? {} : { historyEntryId }),
      };
    },
  }),
  defineReadDescriptor({
    commandId: 'library.inspect',
    summary: '读取当前执行绑定资源库的摘要。',
    inputSchema: domainACommandInputSchemas['library.inspect'],
    resultSchema: domainACommandResultSchemas['library.inspect'],
    workerResultSchema: libraryListWorkerResultSchema,
    requiredCapabilities: ['library.read'],
    allowedSources: allReadSources,
    targetScope: 'library',
    supportsBatch: false,
    mcp: { public: true, toolName: 'serpent_library_inspect', outputLimit: 1 },
    libraryContext: 'active',
    toWorkerCommand: () => ({ type: 'library.list' }),
    projectResult: (result, libraryId) => {
      const parsed = libraryListWorkerResultSchema.safeParse(result);
      const library = parsed.success
        ? parsed.data.libraries.find((entry) => entry.libraryId === libraryId)
        : undefined;
      if (library === undefined) return undefined;
      return { libraryId: library.libraryId, displayName: library.displayName };
    },
  }),
  defineReadDescriptor({
    commandId: 'library.change-sequence',
    summary: '读取当前绑定资源库的持久变更序号，供跨进程刷新与计划过期检测。',
    inputSchema: domainACommandInputSchemas['library.change-sequence'],
    resultSchema: domainACommandResultSchemas['library.change-sequence'],
    workerResultSchema: libraryChangeSequenceWorkerResultSchema,
    requiredCapabilities: ['library.read'],
    allowedSources: allReadSources,
    targetScope: 'library',
    supportsBatch: false,
    mcp: { public: true, toolName: 'serpent_library_change_sequence', outputLimit: 1 },
    libraryContext: 'active',
    toWorkerCommand: (libraryId) => ({ type: 'library.change-sequence', libraryId }),
    projectResult: (result) => {
      const parsed = libraryChangeSequenceWorkerResultSchema.safeParse(result);
      return parsed.success ? { changeSequence: parsed.data.changeSequence } : undefined;
    },
  }),
  defineReadDescriptor({
    commandId: 'library.recovery-report',
    summary: '读取当前绑定资源库的健康与恢复报告摘要，不暴露宿主磁盘路径。',
    inputSchema: domainACommandInputSchemas['library.recovery-report'],
    resultSchema: domainACommandResultSchemas['library.recovery-report'],
    workerResultSchema: libraryRecoveryReportWorkerResultSchema,
    requiredCapabilities: ['library.read'],
    allowedSources: allReadSources,
    targetScope: 'library',
    supportsBatch: false,
    mcp: { public: true, toolName: 'serpent_library_recovery_report', outputLimit: 1 },
    libraryContext: 'active',
    toWorkerCommand: (libraryId) => ({ type: 'library.recovery-report', libraryId }),
    projectResult: (result, libraryId) => {
      const parsed = libraryRecoveryReportWorkerResultSchema.safeParse(result);
      if (!parsed.success) return undefined;
      return {
        libraryId,
        hasRecoveryReport: true,
        reportFileName: redactHostPathToBasename(parsed.data.reportPath),
        recovery: null,
      };
    },
  }),
  defineReadDescriptor({
    commandId: 'library.navigation-summary',
    summary: '读取资源库导航树快照（文件夹、链接文件夹、标签、合集与计数），不返回宿主磁盘路径。',
    inputSchema: domainACommandInputSchemas['library.navigation-summary'],
    resultSchema: domainACommandResultSchemas['library.navigation-summary'],
    workerResultSchema: libraryNavigationSummaryWorkerResultSchema,
    requiredCapabilities: ['library.read'],
    allowedSources: allReadSources,
    targetScope: 'library',
    supportsBatch: false,
    mcp: {
      public: true,
      toolName: 'serpent_library_navigation_summary',
      outputLimit: AUTOMATION_MAX_PAGE_SIZE,
    },
    libraryContext: 'active',
    toWorkerCommand: (libraryId, input: DomainACommandInput<'library.navigation-summary'>) => ({
      type: 'library.navigation-summary',
      libraryId,
      ...(input.showIgnored === undefined ? {} : { showIgnored: input.showIgnored }),
      ...(input.includeTrashedFolders === undefined
        ? {}
        : { includeTrashedFolders: input.includeTrashedFolders }),
    }),
    projectResult: (result) => {
      const parsed = libraryNavigationSummaryWorkerResultSchema.safeParse(result);
      if (!parsed.success) return undefined;
      const { summary } = parsed.data;
      return {
        libraryId: summary.libraryId,
        changeSequence: summary.changeSequence,
        allAssetCount: summary.allAssetCount,
        rootAssetCount: summary.rootAssetCount,
        trashedAssetCount: summary.trashedAssetCount,
        folders: summary.folders,
        linkedFolders: summary.linkedFolders.map(redactLinkedFolderSummary),
        tags: summary.tags,
        collections: summary.collections,
        smartCollections: summary.smartCollections,
        trashedFolders: summary.trashedFolders,
        ...(summary.folderCovers === undefined
          ? {}
          : { folderCovers: summary.folderCovers.slice(0, FOLDER_NAVIGATION_COVER_CAP) }),
      };
    },
  }),
  defineReadDescriptor({
    commandId: 'folder.list',
    summary: '列出资源库中的托管文件夹。',
    inputSchema: domainACommandInputSchemas['folder.list'],
    resultSchema: domainACommandResultSchemas['folder.list'],
    workerResultSchema: folderListWorkerResultSchema,
    requiredCapabilities: ['library.read', 'folder.read'],
    allowedSources: allReadSources,
    targetScope: 'library',
    supportsBatch: false,
    mcp: { public: true, toolName: 'serpent_folder_list', outputLimit: AUTOMATION_MAX_PAGE_SIZE },
    toWorkerCommand: (libraryId, input: DomainACommandInput<'folder.list'>) => ({
      type: 'folder.list',
      libraryId,
      ...(input.showIgnored === undefined ? {} : { showIgnored: input.showIgnored }),
    }),
    projectResult: (result, _libraryId, input) => {
      const parsed = folderListWorkerResultSchema.safeParse(result);
      return parsed.success ? pageFromCompleteList(parsed.data.folders, input) : undefined;
    },
  }),
  defineReadDescriptor({
    commandId: 'folder.find-duplicates',
    summary: '扫描指定文件夹或整库内的精确内容重复资产组，返回可回收字节与建议保留项。',
    inputSchema: domainACommandInputSchemas['folder.find-duplicates'],
    resultSchema: domainACommandResultSchemas['folder.find-duplicates'],
    workerResultSchema: folderDuplicatesWorkerResultSchema,
    requiredCapabilities: ['library.read', 'folder.read', 'asset.read'],
    allowedSources: allReadSources,
    targetScope: 'library',
    supportsBatch: false,
    mcp: {
      public: true,
      toolName: 'serpent_folder_find_duplicates',
      outputLimit: AUTOMATION_MAX_PAGE_SIZE,
    },
    toWorkerCommand: (libraryId, input: DomainACommandInput<'folder.find-duplicates'>) => ({
      type: 'folder.find-duplicates',
      libraryId,
      folderId: input.folderId ?? null,
      ...(input.showIgnored === undefined ? {} : { showIgnored: input.showIgnored }),
    }),
    projectResult: (result, _libraryId, input) => {
      const parsed = folderDuplicatesWorkerResultSchema.safeParse(result);
      if (!parsed.success) return undefined;
      const nonRecursive = input.recursive === false;
      const projectedGroups = parsed.data.groups.flatMap((group) => {
        const filteredItems = nonRecursive
          ? group.items.filter((item) => itemMatchesNonRecursiveScope(item, input.folderId))
          : group.items;
        if (filteredItems.length < 2) return [];
        const safeItems = filteredItems.slice(0, AUTOMATION_MAX_PAGE_SIZE).map((item) => ({
          assetId: item.assetId,
          displayName: looksLikeHostAbsolutePath(item.displayName)
            ? redactHostPathToBasename(item.displayName)
            : item.displayName,
          relativeFilePath: sanitizeDuplicateRelativePath(item.relativePath),
          locationKind: item.locationKind,
          managedFolderId: item.folderId,
          ...(item.linkedFolderId === undefined ? {} : { linkedFolderId: item.linkedFolderId }),
          byteSize: group.byteSize,
          width: null,
          height: null,
          rating: item.rating,
          favorite: item.favorite,
          createdAt: item.createdAt,
          modifiedAt: item.modifiedAt,
        }));
        return [{
          hash: group.sha256,
          byteSize: group.byteSize,
          reclaimableBytes: group.byteSize * Math.max(0, filteredItems.length - 1),
          recommendedKeepAssetId: chooseRecommendedKeepAssetId(filteredItems),
          items: safeItems,
        }];
      });

      const totalGroups = nonRecursive ? projectedGroups.length : parsed.data.totalGroups;
      const totalDuplicates = nonRecursive
        ? projectedGroups.reduce((sum, group) => sum + Math.max(0, group.items.length - 1), 0)
        : parsed.data.totalDuplicates;
      const reclaimableBytes = nonRecursive
        ? projectedGroups.reduce((sum, group) => sum + group.reclaimableBytes, 0)
        : parsed.data.reclaimableBytes;

      return {
        ...pageFromCompleteList(projectedGroups, input),
        totalGroups,
        totalDuplicates,
        reclaimableBytes,
        truncated: parsed.data.truncated,
      };
    },
  }),
  defineWriteDescriptor({
    commandId: 'folder.create',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '在资源库中创建空托管文件夹。',
    deprecated: false,
    inputSchema: domainACommandInputSchemas['folder.create'],
    resultSchema: domainACommandResultSchemas['folder.create'],
    workerResultSchema: folderCreateWorkerResultSchema,
    requiredCapabilities: ['library.read', 'folder.read', 'folder.write'],
    allowedSources: allInteractiveSources,
    impact: 'file-write',
    targetScope: 'library',
    supportsBatch: false,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: false,
    supportsUndo: false,
    history: { policy: 'reversible', recipeKind: 'managed-folder-snapshot', group: 'single-command' },
    atomicity: 'single-transaction',
    approvalPolicy: 'execution',
    mcp: { public: false, toolName: 'serpent_folder_create', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainACommandInput<'folder.create'>) => ({
      type: 'folder.create',
      libraryId,
      name: input.name,
      ...(input.parentFolderId === undefined || input.parentFolderId === null
        ? {}
        : { parentFolderId: input.parentFolderId }),
    }),
    projectResult: (result) => {
      const parsed = folderCreateWorkerResultSchema.safeParse(result);
      return parsed.success
        ? {
          id: parsed.data.folder.folderId,
          parentId: parsed.data.folder.parentFolderId,
          name: parsed.data.folder.name,
        }
        : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'folder.rename', apiVersion: AUTOMATION_API_VERSION, summary: '重命名托管文件夹并同步其子树路径。', deprecated: false,
    inputSchema: domainACommandInputSchemas['folder.rename'], resultSchema: domainACommandResultSchemas['folder.rename'], workerResultSchema: folderRenamedWorkerResultSchema,
    requiredCapabilities: ['library.read', 'folder.write'], allowedSources: allInteractiveSources, impact: 'file-write', targetScope: 'library', supportsBatch: false,
    supportsDryRun: false, supportsIdempotencyKey: false, supportsCancellation: false, supportsDetach: false, supportsUndo: false, history: { policy: 'reversible', recipeKind: 'managed-folder-rename', group: 'single-command' }, atomicity: 'recoverable-file-operation', approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_folder_rename', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainACommandInput<'folder.rename'>) => ({ type: 'folder.rename', libraryId, folderId: input.folderId, newName: input.newName }),
    projectResult: (result) => { const parsed = folderRenamedWorkerResultSchema.safeParse(result); return parsed.success ? parsed.data.folder : undefined; },
  }),
  defineWriteDescriptor({
    commandId: 'folder.move', apiVersion: AUTOMATION_API_VERSION, summary: '批量移动托管文件夹并更新父级关系。', deprecated: false,
    inputSchema: domainACommandInputSchemas['folder.move'], resultSchema: domainACommandResultSchemas['folder.move'], workerResultSchema: folderMovedWorkerResultSchema,
    requiredCapabilities: ['library.read', 'folder.write'], allowedSources: allInteractiveSources, impact: 'file-write', targetScope: 'library', supportsBatch: true,
    supportsDryRun: false, supportsIdempotencyKey: false, supportsCancellation: false, supportsDetach: false, supportsUndo: false, history: { policy: 'reversible', recipeKind: 'managed-folder-move', group: 'single-command' }, atomicity: 'recoverable-file-operation', approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_folder_move', outputLimit: AUTOMATION_MAX_PAGE_SIZE },
    toWorkerCommand: (libraryId, input: DomainACommandInput<'folder.move'>) => ({ type: 'folder.move', libraryId, folderIds: input.folderIds, targetParentFolderId: input.targetParentFolderId, conflictStrategy: input.conflictStrategy }),
    projectResult: (result) => { const parsed = folderMovedWorkerResultSchema.safeParse(result); return parsed.success ? { movedCount: parsed.data.movedCount, skippedCount: parsed.data.skippedCount, folders: parsed.data.folders } : undefined; },
  }),
  defineWriteDescriptor({
    commandId: 'folder.delete-empty', apiVersion: AUTOMATION_API_VERSION, summary: '删除空托管文件夹；含资产、子文件夹或磁盘文件时安全拒绝。', deprecated: false,
    inputSchema: domainACommandInputSchemas['folder.delete-empty'], resultSchema: domainACommandResultSchemas['folder.delete-empty'], workerResultSchema: folderEmptyDeletedWorkerResultSchema,
    requiredCapabilities: ['library.read', 'folder.write'], allowedSources: allInteractiveSources, impact: 'file-write', targetScope: 'library', supportsBatch: true,
    supportsDryRun: false, supportsIdempotencyKey: false, supportsCancellation: false, supportsDetach: false, supportsUndo: false, history: { policy: 'reversible', recipeKind: 'managed-folder-snapshot', group: 'single-command' }, atomicity: 'recoverable-file-operation', approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_folder_delete_empty', outputLimit: AUTOMATION_MAX_PAGE_SIZE },
    toWorkerCommand: (libraryId, input: DomainACommandInput<'folder.delete-empty'>) => ({ type: 'folder.delete-empty', libraryId, folderIds: input.folderIds }),
    projectResult: (result) => { const parsed = folderEmptyDeletedWorkerResultSchema.safeParse(result); return parsed.success ? { deletedFolderIds: parsed.data.deletedFolderIds } : undefined; },
  }),
  defineWriteDescriptor({
    commandId: 'folder.trash',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '将托管文件夹及其子树资产整体移入 Serpent 回收站，记录可撤回墓碑。',
    deprecated: false,
    inputSchema: domainACommandInputSchemas['folder.trash'],
    resultSchema: domainACommandResultSchemas['folder.trash'],
    workerResultSchema: folderTrashedWorkerResultSchema,
    requiredCapabilities: ['folder.write', 'trash.write'],
    allowedSources: allInteractiveSources,
    impact: 'file-write',
    targetScope: 'library',
    supportsBatch: false,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: false,
    supportsUndo: false,
    history: { policy: 'reversible', recipeKind: 'managed-folder-trash', group: 'single-command' },
    atomicity: 'recoverable-file-operation',
    approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_folder_trash', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainACommandInput<'folder.trash'>) => ({
      type: 'folder.trash',
      libraryId,
      folderId: input.folderId,
    }),
    projectResult: (result) => {
      const parsed = folderTrashedWorkerResultSchema.safeParse(result);
      if (!parsed.success) return undefined;
      return {
        folderId: parsed.data.folderId,
        trashedAssetCount: parsed.data.trashedAssetCount,
        removedFolderCount: parsed.data.removedFolderCount,
        tombstoneId: parsed.data.tombstoneIds?.[0] ?? null,
        ...(parsed.data.tombstoneIds === undefined
          ? {}
          : { tombstoneIds: parsed.data.tombstoneIds }),
        ...(parsed.data.historyEntryId === undefined
          ? {}
          : { historyEntryId: parsed.data.historyEntryId }),
      };
    },
  }),
  defineReadDescriptor({
    commandId: 'folder.list-trashed',
    summary: '分页列出回收站中的已删除托管文件夹墓碑（仅相对路径，不暴露磁盘根路径）。',
    inputSchema: domainACommandInputSchemas['folder.list-trashed'],
    resultSchema: domainACommandResultSchemas['folder.list-trashed'],
    workerResultSchema: folderListTrashedWorkerResultSchema,
    requiredCapabilities: ['folder.read'],
    allowedSources: allReadSources,
    targetScope: 'library',
    supportsBatch: false,
    mcp: {
      public: true,
      toolName: 'serpent_folder_list_trashed',
      outputLimit: AUTOMATION_MAX_PAGE_SIZE,
    },
    toWorkerCommand: (libraryId) => ({ type: 'folder.list-trashed', libraryId }),
    projectResult: (result, _libraryId, input) => {
      const parsed = folderListTrashedWorkerResultSchema.safeParse(result);
      return parsed.success ? pageFromCompleteList(parsed.data.folders, input) : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'folder.restore-trashed',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '按墓碑 ID 从回收站恢复托管文件夹及其所属资产。',
    deprecated: false,
    inputSchema: domainACommandInputSchemas['folder.restore-trashed'],
    resultSchema: domainACommandResultSchemas['folder.restore-trashed'],
    workerResultSchema: folderRestoredTrashedWorkerResultSchema,
    requiredCapabilities: ['folder.write', 'trash.write'],
    allowedSources: allInteractiveSources,
    impact: 'file-write',
    targetScope: 'library',
    supportsBatch: false,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: false,
    supportsUndo: false,
    history: { policy: 'reversible', recipeKind: 'managed-folder-restore', group: 'single-command' },
    atomicity: 'recoverable-file-operation',
    approvalPolicy: 'execution',
    mcp: {
      public: true,
      toolName: 'serpent_folder_restore_trashed',
      outputLimit: AUTOMATION_MAX_PAGE_SIZE,
    },
    toWorkerCommand: (libraryId, input: DomainACommandInput<'folder.restore-trashed'>) => ({
      type: 'folder.restore-trashed',
      libraryId,
      tombstoneId: input.tombstoneId,
    }),
    projectResult: (result) => {
      const parsed = folderRestoredTrashedWorkerResultSchema.safeParse(result);
      if (!parsed.success) return undefined;
      return {
        restoredFolderCount: parsed.data.restoredFolderCount,
        restoredAssetCount: parsed.data.restoredAssetCount,
        folders: parsed.data.folders,
        ...(parsed.data.historyEntryId === undefined
          ? {}
          : { historyEntryId: parsed.data.historyEntryId }),
      };
    },
  }),
  defineWriteDescriptor({
    commandId: 'folder.clone',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '深拷贝托管文件夹子树及其包含资产。',
    deprecated: false,
    inputSchema: domainACommandInputSchemas['folder.clone'],
    resultSchema: domainACommandResultSchemas['folder.clone'],
    workerResultSchema: folderClonedWorkerResultSchema,
    requiredCapabilities: ['folder.write', 'file.move'],
    allowedSources: allInteractiveSources,
    impact: 'file-write',
    targetScope: 'library',
    supportsBatch: false,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: false,
    supportsUndo: false,
    atomicity: 'recoverable-file-operation',
    approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_folder_clone', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainACommandInput<'folder.clone'>) => ({
      type: 'folder.clone',
      libraryId,
      folderId: input.folderId,
    }),
    projectResult: (result) => {
      const parsed = folderClonedWorkerResultSchema.safeParse(result);
      return parsed.success
        ? {
          folder: parsed.data.folder,
          clonedFolderCount: parsed.data.clonedFolderCount,
          clonedAssetCount: parsed.data.clonedAssetCount,
        }
        : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'folder.cover.set-asset',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '将资源库内已有图像资产设为指定文件夹的自定义封面。',
    deprecated: false,
    inputSchema: domainACommandInputSchemas['folder.cover.set-asset'],
    resultSchema: domainACommandResultSchemas['folder.cover.set-asset'],
    workerResultSchema: folderCoverUpdatedWorkerResultSchema,
    requiredCapabilities: ['folder.write'],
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
    mcp: { public: true, toolName: 'serpent_folder_cover_set_asset', outputLimit: 100 },
    toWorkerCommand: (libraryId, input: DomainACommandInput<'folder.cover.set-asset'>) => ({
      type: 'folder.cover.set-asset',
      libraryId,
      folderIds: input.folderIds,
      assetId: input.assetId,
    }),
    projectResult: (result) => {
      const parsed = folderCoverUpdatedWorkerResultSchema.safeParse(result);
      return parsed.success
        ? { folderIds: parsed.data.folderIds, hasCustomCover: parsed.data.hasCustomCover }
        : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'folder.cover.clear',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '清除指定文件夹的自定义封面，恢复自动封面。',
    deprecated: false,
    inputSchema: domainACommandInputSchemas['folder.cover.clear'],
    resultSchema: domainACommandResultSchemas['folder.cover.clear'],
    workerResultSchema: folderCoverUpdatedWorkerResultSchema,
    requiredCapabilities: ['folder.write'],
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
    mcp: { public: true, toolName: 'serpent_folder_cover_clear', outputLimit: 100 },
    toWorkerCommand: (libraryId, input: DomainACommandInput<'folder.cover.clear'>) => ({
      type: 'folder.cover.clear',
      libraryId,
      folderIds: input.folderIds,
    }),
    projectResult: (result) => {
      const parsed = folderCoverUpdatedWorkerResultSchema.safeParse(result);
      return parsed.success
        ? { folderIds: parsed.data.folderIds, hasCustomCover: parsed.data.hasCustomCover }
        : undefined;
    },
  }),
  defineReadDescriptor({
    commandId: 'ignore.list',
    summary: '分页列出当前资源库中受显式忽略或 .serpentignore 规则隐藏的路径。',
    inputSchema: domainACommandInputSchemas['ignore.list'],
    resultSchema: domainACommandResultSchemas['ignore.list'],
    workerResultSchema: ignoreListWorkerResultSchema,
    requiredCapabilities: ['folder.read'],
    allowedSources: allReadSources,
    targetScope: 'library',
    supportsBatch: false,
    mcp: { public: true, toolName: 'serpent_ignore_list', outputLimit: AUTOMATION_MAX_PAGE_SIZE },
    toWorkerCommand: (libraryId) => ({ type: 'ignore.list', libraryId }),
    projectResult: (result, _libraryId, input) => {
      const parsed = ignoreListWorkerResultSchema.safeParse(result);
      if (!parsed.success) return undefined;
      return pageFromCompleteList(parsed.data.paths.map(redactIgnoredPathEntry), input);
    },
  }),
  defineWriteDescriptor({
    commandId: 'ignore.set',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '设置或解除单个资产、文件夹或扩展名的忽略状态。',
    deprecated: false,
    inputSchema: domainACommandInputSchemas['ignore.set'],
    resultSchema: domainACommandResultSchemas['ignore.set'],
    workerResultSchema: ignoreUpdatedWorkerResultSchema,
    requiredCapabilities: ['folder.write'],
    allowedSources: allInteractiveSources,
    impact: 'file-write',
    targetScope: 'library',
    supportsBatch: false,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: false,
    supportsUndo: false,
    atomicity: 'single-transaction',
    approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_ignore_set', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainACommandInput<'ignore.set'>) => ({
      type: 'ignore.set',
      libraryId,
      locationKind: input.locationKind,
      ...(input.linkedFolderId === undefined || input.linkedFolderId === null
        ? {}
        : { linkedFolderId: input.linkedFolderId }),
      relativePath: input.relativePath,
      pathKind: input.pathKind,
      ignored: input.ignored,
    }),
    projectResult: (result) => {
      const parsed = ignoreUpdatedWorkerResultSchema.safeParse(result);
      return parsed.success
        ? { ignored: parsed.data.ignored, path: redactIgnoredPathEntry(parsed.data.path) }
        : undefined;
    },
  }),
  defineReadDescriptor({
    commandId: 'ignore.gitignore.get',
    summary: '读取当前资源库 .serpentignore 规则全文。',
    inputSchema: domainACommandInputSchemas['ignore.gitignore.get'],
    resultSchema: domainACommandResultSchemas['ignore.gitignore.get'],
    workerResultSchema: ignoreGitignoreWorkerResultSchema,
    requiredCapabilities: ['folder.read'],
    allowedSources: allReadSources,
    targetScope: 'library',
    supportsBatch: false,
    mcp: { public: true, toolName: 'serpent_ignore_rules_get', outputLimit: 1 },
    toWorkerCommand: (libraryId) => ({ type: 'ignore.gitignore.get', libraryId }),
    projectResult: (result) => {
      const parsed = ignoreGitignoreWorkerResultSchema.safeParse(result);
      return parsed.success ? { content: parsed.data.content } : undefined;
    },
  }),
  defineReadDescriptor({
    commandId: 'ignore.gitignore.preview',
    summary: '预览候选 .serpentignore 规则对当前资源库资产与文件夹的增删影响。',
    inputSchema: domainACommandInputSchemas['ignore.gitignore.preview'],
    resultSchema: domainACommandResultSchemas['ignore.gitignore.preview'],
    workerResultSchema: ignoreGitignorePreviewWorkerResultSchema,
    requiredCapabilities: ['folder.read'],
    allowedSources: allReadSources,
    targetScope: 'library',
    supportsBatch: false,
    mcp: {
      public: true,
      toolName: 'serpent_ignore_rules_preview',
      outputLimit: AUTOMATION_MAX_PAGE_SIZE,
    },
    toWorkerCommand: (libraryId, input: DomainACommandInput<'ignore.gitignore.preview'>) => ({
      type: 'ignore.gitignore.preview',
      libraryId,
      content: input.content,
    }),
    projectResult: (result) => {
      const parsed = ignoreGitignorePreviewWorkerResultSchema.safeParse(result);
      return parsed.success ? redactGitignorePreview(parsed.data.preview) : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'ignore.gitignore.set',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '替换保存当前资源库 .serpentignore 规则全文并刷新可见性索引。',
    deprecated: false,
    inputSchema: domainACommandInputSchemas['ignore.gitignore.set'],
    resultSchema: domainACommandResultSchemas['ignore.gitignore.set'],
    workerResultSchema: ignoreGitignoreUpdatedWorkerResultSchema,
    requiredCapabilities: ['folder.write'],
    allowedSources: allInteractiveSources,
    impact: 'file-write',
    targetScope: 'library',
    supportsBatch: false,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: false,
    supportsUndo: false,
    atomicity: 'single-transaction',
    approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_ignore_rules_set', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainACommandInput<'ignore.gitignore.set'>) => ({
      type: 'ignore.gitignore.set',
      libraryId,
      content: input.content,
    }),
    projectResult: (result) => {
      const parsed = ignoreGitignoreUpdatedWorkerResultSchema.safeParse(result);
      return parsed.success ? { content: parsed.data.content } : undefined;
    },
  }),
  defineReadDescriptor({
    commandId: 'linked-folder.list',
    summary: '列出资源库中的链接文件夹，不暴露宿主绝对路径。',
    inputSchema: domainACommandInputSchemas['linked-folder.list'],
    resultSchema: domainACommandResultSchemas['linked-folder.list'],
    workerResultSchema: linkedFolderListWorkerResultSchema,
    requiredCapabilities: ['library.read', 'folder.read'],
    allowedSources: allReadSources,
    targetScope: 'library',
    supportsBatch: false,
    mcp: { public: true, toolName: 'serpent_linked_folder_list', outputLimit: AUTOMATION_MAX_PAGE_SIZE },
    toWorkerCommand: (libraryId) => ({ type: 'linked-folder.list', libraryId }),
    projectResult: (result, _libraryId, input) => {
      const parsed = linkedFolderListWorkerResultSchema.safeParse(result);
      if (!parsed.success) return undefined;
      return pageFromCompleteList(parsed.data.folders.map(redactLinkedFolderSummary), input);
    },
  }),
  defineWriteDescriptor({
    commandId: 'linked-folder.create', apiVersion: AUTOMATION_API_VERSION, summary: '把显式指定的磁盘目录作为链接文件夹加入当前资源库。', deprecated: false,
    inputSchema: domainACommandInputSchemas['linked-folder.create'], resultSchema: domainACommandResultSchemas['linked-folder.create'], workerResultSchema: linkedFolderCreatedWorkerResultSchema,
    requiredCapabilities: ['library.read', 'folder.write'], allowedSources: allInteractiveSources, impact: 'file-write', targetScope: 'library', supportsBatch: false,
    supportsDryRun: false, supportsIdempotencyKey: false, supportsCancellation: false, supportsDetach: true, supportsUndo: false, atomicity: 'recoverable-file-operation', approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_linked_folder_create', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainACommandInput<'linked-folder.create'>) => ({ type: 'asset.import-linked', libraryId, sourceRootPath: input.sourceRootPath, ...(input.displayName === undefined ? {} : { displayName: input.displayName }) }),
    projectResult: (result) => { const parsed = linkedFolderCreatedWorkerResultSchema.safeParse(result); return parsed.success ? redactLinkedFolderSummary(parsed.data.linkedFolder) : undefined; },
  }),
  defineWriteDescriptor({
    commandId: 'linked-folder.relink', apiVersion: AUTOMATION_API_VERSION, summary: '更新链接文件夹源目录并重新扫描，结果不返回宿主绝对路径。', deprecated: false,
    inputSchema: domainACommandInputSchemas['linked-folder.relink'], resultSchema: domainACommandResultSchemas['linked-folder.relink'], workerResultSchema: linkedFolderRelinkedWorkerResultSchema,
    requiredCapabilities: ['library.read', 'folder.write'], allowedSources: allInteractiveSources, impact: 'file-write', targetScope: 'library', supportsBatch: false,
    supportsDryRun: false, supportsIdempotencyKey: false, supportsCancellation: false, supportsDetach: true, supportsUndo: false, atomicity: 'recoverable-file-operation', approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_linked_folder_relink', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainACommandInput<'linked-folder.relink'>) => ({ type: 'linked-folder.relink', libraryId, folderId: input.folderId, newRootPath: input.newRootPath }),
    projectResult: (result) => { const parsed = linkedFolderRelinkedWorkerResultSchema.safeParse(result); return parsed.success ? redactLinkedFolderSummary(parsed.data.linkedFolder) : undefined; },
  }),
  defineReadDescriptor({
    commandId: 'linked-folder.relink-batch.preview',
    summary: '在候选父目录下批量探测离线链接文件夹的新位置并返回脱敏预览令牌。',
    inputSchema: domainACommandInputSchemas['linked-folder.relink-batch.preview'],
    resultSchema: domainACommandResultSchemas['linked-folder.relink-batch.preview'],
    workerResultSchema: z.never(),
    requiredCapabilities: ['library.read', 'folder.read'],
    allowedSources: lifecycleSources,
    targetScope: 'library',
    supportsBatch: true,
    mcp: {
      public: true,
      toolName: 'serpent_linked_folder_relink_batch_preview',
      outputLimit: AUTOMATION_MAX_PAGE_SIZE,
    },
    toWorkerCommand: () => {
      throw new Error('linked-folder.relink-batch.preview is resolved by Desktop Main.');
    },
    projectResult: () => undefined,
  }),
  defineWriteDescriptor({
    commandId: 'linked-folder.relink-batch.apply',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '根据预览令牌或映射批量重新关联离线链接文件夹，返回脱敏摘要。',
    deprecated: false,
    inputSchema: domainACommandInputSchemas['linked-folder.relink-batch.apply'],
    resultSchema: domainACommandResultSchemas['linked-folder.relink-batch.apply'],
    workerResultSchema: linkedFolderRelinkBatchAppliedWorkerResultSchema,
    requiredCapabilities: ['library.read', 'folder.write'],
    allowedSources: lifecycleSources,
    impact: 'file-write',
    targetScope: 'library',
    supportsBatch: true,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: true,
    supportsUndo: false,
    atomicity: 'recoverable-file-operation',
    approvalPolicy: 'execution',
    mcp: {
      public: true,
      toolName: 'serpent_linked_folder_relink_batch_apply',
      outputLimit: AUTOMATION_MAX_PAGE_SIZE,
    },
    toWorkerCommand: (libraryId, input: DomainACommandInput<'linked-folder.relink-batch.apply'>) => {
      if (!input.mappings || input.mappings.length === 0) {
        throw new Error('linked-folder.relink-batch.apply preview tokens are resolved by Desktop Main.');
      }
      return {
        type: 'linked-folder.relink-batch.apply',
        libraryId,
        mappings: input.mappings,
      };
    },
    projectResult: (result) => {
      const parsed = linkedFolderRelinkBatchAppliedWorkerResultSchema.safeParse(result);
      if (!parsed.success) return undefined;
      return {
        relinkedFolders: parsed.data.relinkedFolders.map(redactLinkedFolderSummary),
        relinkedCount: parsed.data.relinkedCount,
        failedCount: parsed.data.failedCount,
      };
    },
  }),
  defineWriteDescriptor({
    commandId: 'linked-folder.remove', apiVersion: AUTOMATION_API_VERSION, summary: '解除链接文件夹索引，不删除源文件。', deprecated: false,
    inputSchema: domainACommandInputSchemas['linked-folder.remove'], resultSchema: domainACommandResultSchemas['linked-folder.remove'], workerResultSchema: linkedFolderRemovedWorkerResultSchema,
    requiredCapabilities: ['library.read', 'folder.write'], allowedSources: allInteractiveSources, impact: 'metadata-write', targetScope: 'library', supportsBatch: false,
    supportsDryRun: false, supportsIdempotencyKey: false, supportsCancellation: false, supportsDetach: false, supportsUndo: false, atomicity: 'single-transaction', approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_linked_folder_remove', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainACommandInput<'linked-folder.remove'>) => ({ type: 'linked-folder.remove', libraryId, folderId: input.folderId }),
    projectResult: (result) => { const parsed = linkedFolderRemovedWorkerResultSchema.safeParse(result); return parsed.success ? { folderId: parsed.data.folderId, removedAssetCount: parsed.data.removedAssetCount } : undefined; },
  }),
  defineReadDescriptor({
    commandId: 'linked-folder.rules.get', summary: '读取链接文件夹过滤规则。', inputSchema: domainACommandInputSchemas['linked-folder.rules.get'], resultSchema: domainACommandResultSchemas['linked-folder.rules.get'], workerResultSchema: linkedFolderRulesWorkerResultSchema,
    requiredCapabilities: ['library.read', 'folder.read'], allowedSources: allReadSources, targetScope: 'library', supportsBatch: false,
    mcp: { public: true, toolName: 'serpent_linked_folder_rules_get', outputLimit: 200 },
    toWorkerCommand: (libraryId, input: DomainACommandInput<'linked-folder.rules.get'>) => ({ type: 'linked-folder.rules.get', libraryId, folderId: input.folderId }),
    projectResult: (result) => { const parsed = linkedFolderRulesWorkerResultSchema.safeParse(result); return parsed.success ? parsed.data.rules : undefined; },
  }),
  defineWriteDescriptor({
    commandId: 'linked-folder.rules.set', apiVersion: AUTOMATION_API_VERSION, summary: '替换链接文件夹过滤规则并刷新索引。', deprecated: false,
    inputSchema: domainACommandInputSchemas['linked-folder.rules.set'], resultSchema: domainACommandResultSchemas['linked-folder.rules.set'], workerResultSchema: linkedFolderRulesUpdatedWorkerResultSchema,
    requiredCapabilities: ['library.read', 'folder.write'], allowedSources: allInteractiveSources, impact: 'metadata-write', targetScope: 'library', supportsBatch: false,
    supportsDryRun: false, supportsIdempotencyKey: false, supportsCancellation: false, supportsDetach: false, supportsUndo: false, atomicity: 'single-transaction', approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_linked_folder_rules_set', outputLimit: 200 },
    toWorkerCommand: (libraryId, input: DomainACommandInput<'linked-folder.rules.set'>) => ({ type: 'linked-folder.rules.set', libraryId, folderId: input.folderId, rules: input.rules }),
    projectResult: (result) => { const parsed = linkedFolderRulesUpdatedWorkerResultSchema.safeParse(result); return parsed.success ? { rules: parsed.data.rules, hiddenCount: parsed.data.hiddenCount, restoredCount: parsed.data.restoredCount } : undefined; },
  }),
  defineWriteDescriptor({
    commandId: 'linked-folder.refresh', apiVersion: AUTOMATION_API_VERSION, summary: '重新扫描当前资源库链接资产。', deprecated: false,
    inputSchema: domainACommandInputSchemas['linked-folder.refresh'], resultSchema: domainACommandResultSchemas['linked-folder.refresh'], workerResultSchema: assetRefreshedWorkerResultSchema,
    requiredCapabilities: ['library.read', 'folder.write'], allowedSources: allInteractiveSources, impact: 'metadata-write', targetScope: 'library', supportsBatch: false,
    supportsDryRun: false, supportsIdempotencyKey: false, supportsCancellation: false, supportsDetach: true, supportsUndo: false, atomicity: 'best-effort', approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_linked_folder_refresh', outputLimit: AUTOMATION_MAX_PAGE_SIZE },
    toWorkerCommand: (libraryId) => ({ type: 'asset.refresh', libraryId }),
    projectResult: (result) => { const parsed = assetRefreshedWorkerResultSchema.safeParse(result); return parsed.success ? { changedCount: parsed.data.changedCount, missingCount: parsed.data.missingCount, assets: parsed.data.assets } : undefined; },
  }),
  defineReadDescriptor({
    commandId: 'sync.probe',
    summary: '探测当前资源库已绑定 WebDAV 同步远端的连通性与能力，不接受也不返回任何凭据或 URL。',
    inputSchema: domainACommandInputSchemas['sync.probe'],
    resultSchema: domainACommandResultSchemas['sync.probe'],
    workerResultSchema: z.never(),
    requiredCapabilities: ['library.read'],
    allowedSources: allReadSources,
    targetScope: 'library',
    supportsBatch: false,
    mcp: { public: true, toolName: 'serpent_sync_probe', outputLimit: 1 },
    toWorkerCommand: () => {
      throw new Error('sync.probe is resolved by Desktop Main.');
    },
    projectResult: () => undefined,
  }),
  defineReadDescriptor({
    commandId: 'sync.preview',
    summary: '对当前已绑定 WebDAV 远端的资源库执行零凭据干跑同步差异预览。',
    inputSchema: domainACommandInputSchemas['sync.preview'],
    resultSchema: domainACommandResultSchemas['sync.preview'],
    workerResultSchema: z.never(),
    requiredCapabilities: ['library.read'],
    allowedSources: allReadSources,
    targetScope: 'library',
    supportsBatch: false,
    mcp: { public: true, toolName: 'serpent_sync_preview', outputLimit: 1 },
    toWorkerCommand: () => {
      throw new Error('sync.preview is resolved by Desktop Main.');
    },
    projectResult: () => undefined,
  }),
  defineWriteDescriptor({
    commandId: 'sync.run',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '触发当前已绑定 WebDAV 远端资源库的增量云同步（支持 dryRun 预览，零凭据传递）。',
    deprecated: false,
    inputSchema: domainACommandInputSchemas['sync.run'],
    resultSchema: domainACommandResultSchemas['sync.run'],
    workerResultSchema: z.never(),
    requiredCapabilities: ['job.manage'],
    allowedSources: allInteractiveSources,
    impact: 'external-effect',
    targetScope: 'library',
    supportsBatch: false,
    supportsDryRun: true,
    supportsIdempotencyKey: false,
    supportsCancellation: true,
    supportsDetach: true,
    supportsUndo: false,
    atomicity: 'best-effort',
    approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_sync_run', outputLimit: AUTOMATION_MAX_PAGE_SIZE },
    toWorkerCommand: () => {
      throw new Error('sync.run is resolved by Desktop Main.');
    },
    projectResult: () => undefined,
  }),
  defineReadDescriptor({
    commandId: 'sync.asset-card-status',
    summary: '查询指定资产在当前 WebDAV 同步绑定下的卡片状态（待同步/冲突）。',
    inputSchema: domainACommandInputSchemas['sync.asset-card-status'],
    resultSchema: domainACommandResultSchemas['sync.asset-card-status'],
    workerResultSchema: syncAssetCardStatusWorkerResultSchema,
    requiredCapabilities: ['library.read', 'asset.read'],
    allowedSources: allReadSources,
    targetScope: 'library',
    supportsBatch: true,
    mcp: {
      public: true,
      toolName: 'serpent_sync_asset_status',
      outputLimit: AUTOMATION_MAX_PAGE_SIZE,
    },
    toWorkerCommand: (libraryId, input: DomainACommandInput<'sync.asset-card-status'>) => {
      if (!input.assetIds || input.assetIds.length === 0) {
        throw new Error('sync.asset-card-status without explicit assetIds is resolved by Desktop Main.');
      }
      return {
        type: 'sync.asset-card-status',
        libraryId,
        assetIds: input.assetIds,
      };
    },
    projectResult: (result) => {
      const parsed = syncAssetCardStatusWorkerResultSchema.safeParse(result);
      return parsed.success ? { statuses: parsed.data.statuses } : undefined;
    },
  }),
];
