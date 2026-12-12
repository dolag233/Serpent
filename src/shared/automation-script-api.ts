import { z } from 'zod';

import {
  filterClauseSchema,
  searchScopeSchema,
  sortDefinitionSchema,
} from './asset-types';
import { publicErrorSchema } from './protocol/errors';
import {
  automationScriptHostErrorSchema,
  type AutomationScriptHostError,
} from './automation-host-command-error';

const identifier = z.string().uuid();
export const automationScriptSourceSchema = z.string().min(1).max(64 * 1024);

/** Text syntax is parsed in Main with the same grammar as the desktop toolbar. */
export const automationScriptAssetSearchInputSchema = z.strictObject({
  query: z.string().max(4_096).nullable(),
  filters: z.array(filterClauseSchema).max(16).optional(),
  scope: searchScopeSchema.optional(),
  sort: sortDefinitionSchema.optional(),
  limit: z.number().int().positive().max(200).optional(),
  offset: z.number().int().nonnegative().optional(),
});
export type AutomationScriptAssetSearchInput = z.infer<typeof automationScriptAssetSearchInputSchema>;

export const automationScriptCommandIdSchema = z.enum([
  'library.create',
  'library.list-open',
  'library.list-recent',
  'library.open',
  'library.close',
  'library.show-in-desktop',
  'library.rename',
  'library.export',
  'library.export-cancel',
  'library.import-folder',
  'library.import-zip',
  'library.inspect',
  'library.change-sequence',
  'library.recovery-report',
  'library.navigation-summary',
  'file.import',
  'folder.list',
  'folder.find-duplicates',
  'folder.create',
  'folder.rename',
  'folder.move',
  'folder.delete-empty',
  'folder.trash',
  'folder.list-trashed',
  'folder.restore-trashed',
  'folder.clone',
  'folder.cover.set-asset',
  'folder.cover.clear',
  'ignore.list',
  'ignore.set',
  'ignore.gitignore.get',
  'ignore.gitignore.preview',
  'ignore.gitignore.set',
  'linked-folder.list',
  'linked-folder.create',
  'linked-folder.relink',
  'linked-folder.relink-batch.preview',
  'linked-folder.relink-batch.apply',
  'linked-folder.remove',
  'linked-folder.rules.get',
  'linked-folder.rules.set',
  'linked-folder.refresh',
  'sync.probe',
  'sync.preview',
  'sync.run',
  'sync.asset-card-status',
  'asset.list',
  'asset.copy',
  'asset.refresh',
  'asset.metadata.get',
  'asset.metadata.set',
  'asset.metadata.set-many',
  'asset.ai-content.get',
  'asset.ai-content.set',
  'asset.ai-content.clear',
  'asset.extracted-metadata.get',
  'asset.extracted-metadata.get-many',
  'asset.model-materials.get',
  'asset.model-materials.set',
  'asset.model-materials.reset',
  'asset.cover.set',
  'asset.cover.clear',
  'model.resolve-companions',
  'model.convert-fbx',
  'asset.color-space.set',
  'asset.sequence.frames',
  'asset.sequence.create',
  'asset.sequence.dissolve',
  'asset.sequence.dissolve-batch',
  'asset.sequence.set-fps',
  'online.asset.create',
  'online.asset.read',
  'online.asset.update',
  'online.asset.refresh',
  'online.asset.download-video',
  'online.asset.save-frame',
  'asset.import-from-url',
  'asset.text.read',
  'asset.text.save',
  'asset.zip.list',
  'asset.zip.read-entry',
  'asset.search',
  'asset.semantic-search',
  'asset.find-similar',
  'asset.derivative.read',
  'asset.thumbnail.get',
  'asset.preview.get',
  'asset.rating.set',
  'asset.paths.copy',
  'asset.trash',
  'asset.content.read',
  'asset.content.replace',
  'asset.content.stage',
  'asset.content.replace-batch',
  'asset.move',
  'asset.rename-file',
  'asset.rename-files',
  'asset.list-trash',
  'asset.restore-preview',
  'asset.restore',
  'asset.restore-if-original-vacant',
  'asset.relink',
  'asset.relink-batch.preview',
  'asset.relink-batch.apply',
  'asset.palette.aggregate-recent',
  'history.status',
  'history.undo',
  'history.redo',
  'tag.list',
  'tag.create',
  'tag.rename',
  'tag.delete',
  'tag.delete-many',
  'tag.merge',
  'tag.cooccurrence',
  'tag.assign',
  'tag.remove',
  'appearance.set',
  'collection.list',
  'collection.create',
  'collection.update',
  'collection.reorder',
  'collection.delete',
  'collection.assets.add',
  'collection.assets.remove',
  'collection.assets.reorder',
  'collection.assets.list',
  'collection.assets.memberships',
  'smart-collection.list',
  'smart-collection.create',
  'smart-collection.update',
  'smart-collection.delete',
  'smart-collection.execute',
  'media.jobs.list',
  'media.jobs.pause',
  'media.jobs.resume',
  'media.jobs.cancel',
  'media.jobs.retry',
  'media.retry-artifact',
  'ai.jobs.status',
  'ai.jobs.pause',
  'ai.jobs.resume',
  'ai.jobs.cancel',
  'ai.jobs.retry',
  'ai.enqueue',
  'semantic.index.status',
  'semantic.index.pause',
  'semantic.index.rebuild',
  'desktop.state.get',
  'desktop.selection.get',
  'desktop.navigate',
  'desktop.selection.set',
  'desktop.open-viewer',
  'clipboard.write-asset-image',
  'ui.notify',
]);
export type AutomationScriptCommandId = z.infer<typeof automationScriptCommandIdSchema>;

/**
 * Extra Main-owned commands that plugins may send as `host-command`.
 * Scripts stay on {@link automationScriptCommandIdSchema}; do not add these there.
 */
export const pluginHostOnlyCommandIdSchema = z.enum([
  'ui.dialog',
  'ui.widget-patch',
  'ui.reveal-asset',
  'ui.open-view',
  'ui.pick-files',
  'clipboard.read-assets',
  'media.binaries.get',
]);
export const pluginHostCommandIdSchema = z.union([
  automationScriptCommandIdSchema,
  pluginHostOnlyCommandIdSchema,
]);
export type PluginHostCommandId = z.infer<typeof pluginHostCommandIdSchema>;

export const automationScriptStartInputSchema = z.strictObject({
  libraryId: identifier.nullable(),
  source: automationScriptSourceSchema,
  /** Main-issued handle for exact text loaded from or saved to a script file. */
  scriptId: identifier.optional(),
  selectedAssetIds: z.array(identifier).max(500).optional(),
});
export type AutomationScriptStartInput = z.infer<typeof automationScriptStartInputSchema>;

export const automationScriptStartResultSchema = z.union([
  z.strictObject({
    ok: z.literal(true),
    executionId: z.string().min(1),
    logId: z.string().min(1),
    capabilities: z.array(z.string().min(1)).max(128),
  }),
  z.strictObject({ ok: z.literal(false), error: publicErrorSchema }),
]);
export type AutomationScriptStartResult = z.infer<typeof automationScriptStartResultSchema>;

export const automationScriptFileResultSchema = z.union([
  z.strictObject({
    ok: z.literal(true),
    scriptId: identifier,
    displayName: z.string().min(1).max(255),
    source: automationScriptSourceSchema,
  }),
  z.strictObject({
    ok: z.literal(false),
    code: z.enum(['cancelled', 'invalid-script-file', 'source-too-large', 'io-failed', 'recent-script-not-found']),
  }),
]);
export type AutomationScriptFileResult = z.infer<typeof automationScriptFileResultSchema>;

export const automationRecentScriptEntrySchema = z.strictObject({
  handle: identifier,
  displayName: z.string().min(1).max(255),
  lastOpenedAt: z.string().min(1),
});
export type AutomationRecentScriptEntry = z.infer<typeof automationRecentScriptEntrySchema>;

export const automationRecentScriptsListResultSchema = z.union([
  z.strictObject({
    ok: z.literal(true),
    entries: z.array(automationRecentScriptEntrySchema).max(12),
  }),
  z.strictObject({
    ok: z.literal(false),
    code: z.enum(['io-failed']),
  }),
]);
export type AutomationRecentScriptsListResult = z.infer<typeof automationRecentScriptsListResultSchema>;

export const automationRecentScriptOpenInputSchema = z.strictObject({
  handle: identifier,
});
export type AutomationRecentScriptOpenInput = z.infer<typeof automationRecentScriptOpenInputSchema>;

export const automationScriptSaveInputSchema = z.strictObject({
  source: automationScriptSourceSchema,
});
export type AutomationScriptSaveInput = z.infer<typeof automationScriptSaveInputSchema>;

/**
 * Source is deliberately absent: Main binds the approved source hash to the
 * execution at `start`, so a renderer cannot swap code after authorization.
 */
export const automationScriptExecuteInputSchema = z.strictObject({
  executionId: z.string().min(1),
});
export type AutomationScriptExecuteInput = z.infer<typeof automationScriptExecuteInputSchema>;

export const automationScriptRuntimeFailureCodeSchema = z.enum([
  'SOURCE_NOT_ALLOWED',
  'SOURCE_TOO_LARGE',
  'CPU_TIMEOUT',
  'WALL_TIMEOUT',
  'CANCELLED',
  'MEMORY_LIMIT',
  'OUTPUT_LIMIT',
  'HOST_CALL_LIMIT',
  'PROMISE_LIMIT',
  'RUNTIME_ERROR',
  'RUNTIME_PROCESS_EXITED',
  'RUNTIME_PROTOCOL_ERROR',
]);
export type AutomationScriptRuntimeFailureCode = z.infer<typeof automationScriptRuntimeFailureCodeSchema>;

export const automationScriptExecuteResultSchema = z.union([
  z.strictObject({
    ok: z.literal(true),
    value: z.unknown(),
    output: z.array(z.string().max(16 * 1024)).max(8_192),
  }),
  z.strictObject({
    ok: z.literal(false),
    error: z.strictObject({
      code: automationScriptRuntimeFailureCodeSchema,
      message: z.string().min(1).max(4_096),
      guestStack: z.string().max(32 * 1024).optional(),
    }),
  }),
]);
export type AutomationScriptExecuteResult = z.infer<typeof automationScriptExecuteResultSchema>;

export const automationScriptCommandInputSchema = z.strictObject({
  executionId: z.string().min(1),
  commandId: automationScriptCommandIdSchema,
  input: z.unknown(),
});
export type AutomationScriptCommandInput = z.infer<typeof automationScriptCommandInputSchema>;

export type AutomationScriptCommandResult =
  | { ok: true; result: unknown; historyEntryId?: string; undoGroupId?: string }
  | { ok: false; error: AutomationScriptHostError };

export const automationScriptCommandResultSchema = z.union([
  z.strictObject({ ok: z.literal(true), result: z.unknown(), historyEntryId: z.string().min(1).optional(), undoGroupId: z.string().min(1).optional() }),
  z.strictObject({ ok: z.literal(false), error: automationScriptHostErrorSchema }),
]);

export const automationScriptCompleteInputSchema = z.strictObject({
  executionId: z.string().min(1),
  succeeded: z.boolean(),
  cancelled: z.boolean().optional(),
});
export type AutomationScriptCompleteInput = z.infer<typeof automationScriptCompleteInputSchema>;

export const automationScriptCancelInputSchema = z.strictObject({
  executionId: z.string().min(1),
});
export type AutomationScriptCancelInput = z.infer<typeof automationScriptCancelInputSchema>;

export const automationScriptHistoryInputSchema = z.strictObject({
  libraryId: identifier,
  limit: z.number().int().min(1).max(100).default(20),
});
export type AutomationScriptHistoryInput = z.infer<typeof automationScriptHistoryInputSchema>;

export const automationScriptHistoryEntrySchema = z.strictObject({
  executionId: z.string().min(1),
  logId: z.string().min(1),
  source: z.enum(['desktop-console', 'script', 'mcp', 'test', 'plugin']),
  status: z.string().min(1).max(64),
  commandCount: z.number().int().nonnegative(),
  succeededCommandCount: z.number().int().nonnegative(),
  failedCommandCount: z.number().int().nonnegative(),
  failureCode: z.string().max(128).nullable(),
  createdAt: z.string().min(1),
  finishedAt: z.string().nullable(),
});
export type AutomationScriptHistoryEntry = z.infer<typeof automationScriptHistoryEntrySchema>;

export const automationScriptHistoryResultSchema = z.union([
  z.strictObject({
    ok: z.literal(true),
    entries: z.array(automationScriptHistoryEntrySchema).max(100),
  }),
  z.strictObject({ ok: z.literal(false), error: publicErrorSchema }),
]);
export type AutomationScriptHistoryResult = z.infer<typeof automationScriptHistoryResultSchema>;

export const automationScriptUndoInputSchema = z.strictObject({
  executionId: z.string().min(1),
  undoGroupId: z.string().min(1).optional(),
});
export type AutomationScriptUndoInput = z.infer<typeof automationScriptUndoInputSchema>;

export const automationScriptUndoResultSchema = z.union([
  z.strictObject({
    ok: z.literal(true),
    /** Worker history receipts consumed in reverse execution order. */
    historyEntryIds: z.array(z.string().min(1)).max(10_000),
    undoneCount: z.number().int().nonnegative(),
    skippedCount: z.number().int().nonnegative(),
  }),
  z.strictObject({
    ok: z.literal(true),
    undoGroupId: z.string().min(1),
    undoneCount: z.number().int().nonnegative(),
    skippedCount: z.number().int().nonnegative(),
  }),
  z.strictObject({ ok: z.literal(false), error: publicErrorSchema }),
]);
export type AutomationScriptUndoResult = z.infer<typeof automationScriptUndoResultSchema>;

export const automationScriptCapabilitySchema = z.enum([
  'library.create',
  'library.read',
  'history.write',
  'folder.read',
  'folder.write',
  'asset.read',
  'content.read',
  'content.write',
  'metadata.read',
  'metadata.write',
  'tag.read',
  'tag.write',
  'collection.read',
  'collection.write',
  'job.read',
  'job.manage',
  'ai.enqueue',
  'file.import',
  'file.move',
  'file.rename',
  'trash.write',
  'clipboard.read',
  'clipboard.write',
  'ui.notify',
  'ui.workspace',
]);
export type AutomationScriptCapability = z.infer<typeof automationScriptCapabilitySchema>;

export interface SerpentAutomationScriptApi {
  open(): Promise<AutomationScriptFileResult>;
  save(input: AutomationScriptSaveInput): Promise<AutomationScriptFileResult>;
  recentList(): Promise<AutomationRecentScriptsListResult>;
  openRecent(input: AutomationRecentScriptOpenInput): Promise<AutomationScriptFileResult>;
  start(input: AutomationScriptStartInput): Promise<AutomationScriptStartResult>;
  execute(input: AutomationScriptExecuteInput): Promise<AutomationScriptExecuteResult>;
  command(input: AutomationScriptCommandInput): Promise<AutomationScriptCommandResult>;
  complete(input: AutomationScriptCompleteInput): Promise<void>;
  cancel(input: AutomationScriptCancelInput): Promise<void>;
  history(input: AutomationScriptHistoryInput): Promise<AutomationScriptHistoryResult>;
  undo(input: AutomationScriptUndoInput): Promise<AutomationScriptUndoResult>;
}
