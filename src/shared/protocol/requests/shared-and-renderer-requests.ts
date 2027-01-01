import {
  z,
} from 'zod';
import {
  filterClauseSchema,
  linkedFolderRuleSchema,
  portableRelativePathSchema,
  searchQuerySchema,
  searchScopeSchema,
  sortDefinitionSchema,
  spriteSheetMetadataSchema,
} from '../../asset-types';
import {
  EMBEDDING_HTTP_ADAPTERS,
  isEmbeddingSelectionId,
} from '../../embedding/http-service';
import {
  SEMANTIC_IMAGE_BYTES_MAX,
  SEMANTIC_IMAGE_BYTES_MIN,
  SEMANTIC_IMAGE_EDGE_MAX,
  SEMANTIC_IMAGE_EDGE_MIN,
} from '../../embedding/image-limits';
import {
  entityAppearanceSchema,
  entityAppearanceTargetSchema,
} from '../../entity-appearance';
import {
  ONLINE_ASSET_KINDS,
} from '../../online-assets';
import {
  modelMaterialRendererPatchSchema,
} from '../../model-materials';

export const nonBlankString = z.string().min(1).refine((value) => value.trim().length > 0, {
  message: 'Value must not be blank.',
});

export const embeddingSelectionIdSchema = z.string().refine(isEmbeddingSelectionId);

export const displayNameSchema = nonBlankString.max(255);

export const identifierSchema = nonBlankString.max(255);

export const viewportScrollDirectionSchema = z.enum(['up', 'down', 'stationary', 'jump']);

export const viewportPriorityFields = {
  consumerId: identifierSchema.optional(),
  libraryGeneration: z.number().int().nonnegative().optional(),
  interactionGeneration: z.number().int().nonnegative().optional(),
  viewportGeneration: z.number().int().nonnegative().optional(),
  direction: viewportScrollDirectionSchema.optional(),
  focusedAssetIds: z.array(identifierSchema).max(16).optional(),
  nearForwardAssetIds: z.array(identifierSchema).max(100).optional(),
  nearBackwardAssetIds: z.array(identifierSchema).max(50).optional(),
  scopeWarmAssetIds: z.array(identifierSchema).max(200).optional(),
};

export const importCancelModeSchema = z.enum(['abandon', 'stop']);

export const linkedSubtreeRelativePathSchema = z.union([
  z.literal(''),
  portableRelativePathSchema,
]);

export const folderScopeIdSchema = nonBlankString.max(4096);

export const assetFileBaseNameSchema = nonBlankString.max(255)
  .refine((value) => !/[\\/]/u.test(value), {
    message: 'File base name must not contain path separators.',
  })
  .refine((value) => !/[\p{Cc}]/u.test(value), {
    message: 'File base name must not contain control characters.',
  })
  .refine((value) => value.trim() !== '.' && value.trim() !== '..', {
    message: "File base name must not be '.' or '..'.",
  });

export const assetRenameFileFieldsSchema = z.object({
  newBaseName: assetFileBaseNameSchema.optional(),
  newFileName: assetFileBaseNameSchema.optional(),
}).refine(
  (value) => value.newBaseName !== undefined || value.newFileName !== undefined,
  { message: 'A new file name is required.' },
).refine(
  (value) => !(value.newBaseName !== undefined && value.newFileName !== undefined),
  { message: 'Choose either a base name or a complete file name.' },
);

export const selectedPathSchema = nonBlankString;

export const optionalIdentifierSchema = identifierSchema.optional();

export const optionalClearableDescriptionSchema = z.string().max(10000).optional();

export const queryDefinitionJsonSchema = nonBlankString.max(65_536);

export const manualPaletteColorSchema = z.string().regex(/^#[0-9A-Fa-f]{6}$/u, {
  message: 'Expected a six-digit hexadecimal color such as #A1B2C3.',
});

export const manualPaletteSchema = z.array(manualPaletteColorSchema).max(20);

export const httpUrlSchema = nonBlankString.max(8_192).refine((value) => {
  try {
    const parsed = new URL(value);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}, { message: 'Expected an HTTP(S) URL without embedded credentials.' });

export const extensionUploadMediaUrlSchema = z.string().max(8_192);

export const sourcePageUrlSchema = z.union([
  z.literal(''),
  httpUrlSchema.refine((value) => value === value.trim(), {
    message: 'Source-page URLs must not include surrounding whitespace.',
  }),
]);

export const assetAuthorSchema = z.union([
  z.literal(''),
  nonBlankString.max(255).refine((value) => value === value.trim(), {
    message: 'Author must not include surrounding whitespace.',
  }),
]);

export const suspectedDuplicateDecisionSchema = z.enum(['skip', 'merge', 'create-copy']);

export const nameConflictDecisionSchema = z.enum(['keep-both', 'replace', 'skip']);

export const automationFileOperationSchema = z.enum([
  'trash',
  'replace-content',
  'move',
  'rename-file',
  'rename-files',
  'copy',
  'restore-if-original-vacant',
]);

export const automationFilePlanAssetStateSchema = z.strictObject({
  assetId: identifierSchema,
  stateToken: z.string().regex(/^[a-f0-9]{64}$/u),
});

export const automationFilePlanProofSchema = z.strictObject({
  planHash: z.string().regex(/^[a-f0-9]{64}$/u),
  expectedChangeSequence: z.number().int().nonnegative(),
  assetStates: z.array(automationFilePlanAssetStateSchema).min(1).max(10_000),
});

export const automationImportPlanProofSchema = z.strictObject({
  planHash: z.string().regex(/^[a-f0-9]{64}$/u),
  expectedChangeSequence: z.number().int().nonnegative(),
  sourceStates: z.array(z.strictObject({
    sourcePath: selectedPathSchema,
    stateToken: z.string().regex(/^[a-f0-9]{64}$/u),
  })).max(1_000),
});

export const aiApiFormatSchema = z.enum([
  'dashscope_native',
  'openai_chat',
  'openai_responses',
  'anthropic',
  'gemini_native',
]);

export const aiLanguageIdSchema = z.enum(['zh-CN', 'en', 'ja', 'ko']);

export const aiLanguagesSchema = z.array(aiLanguageIdSchema).min(1).max(8);

export const aiEnabledFieldsSchema = z.strictObject({
  description: z.boolean(),
  tags: z.boolean(),
  rating: z.boolean(),
});

export const aiAnalysisSettingsSchema = z.strictObject({
  forceExistingTags: z.boolean(),
  maxTags: z.number().int().min(1).max(32),
  maxDescriptionCharsZh: z.number().int().min(20).max(500),
  maxDescriptionWordsEn: z.number().int().min(10).max(200),
  outputStyle: z.enum(['normal', 'concise', 'rigorous']),
  ratingRubric: z.string().max(4_000),
  customDescriptionPrompt: z.string().max(4_000),
  customTagPrompt: z.string().max(4_000),
});

export const aiConcurrencyLimitSchema = z.number().int().min(1).max(32);

export const aiAnalysisImageEdgeSchema = z.number().int().min(512).max(4096);

export const aiReliabilitySettingsSchema = z.strictObject({
  requestTimeoutMs: z.number().int().min(15_000).max(600_000),
  maxAttempts: z.number().int().min(1).max(10),
  retryBaseDelayMs: z.number().int().min(100).max(60_000),
  retryMaxDelayMs: z.number().int().min(1_000).max(600_000),
  retryJitterRatio: z.number().min(0).max(0.5),
});

export const aiProfileIdSchema = z.string().regex(/^ai_[a-f0-9]{24}$/u);

export const libraryAiModelConfigSchema = z.strictObject({
  profileId: aiProfileIdSchema.nullable(),
  profileNameHint: nonBlankString.max(80).optional(),
  modelOverride: nonBlankString.max(255).nullable(),
  maxAnalysisImageEdgePx: aiAnalysisImageEdgeSchema.nullable(),
});

export const libraryAiRulesConfigSchema = z.strictObject({
  enabledFields: aiEnabledFieldsSchema,
  analysisSettings: aiAnalysisSettingsSchema,
  languages: aiLanguagesSchema,
  autoAnalyzeEnabled: z.boolean(),
});

export const rendererRequestSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('library.create.request'),
    displayName: displayNameSchema,
    /** One-use authority returned by the Main-owned native create picker. */
    selectionToken: identifierSchema.optional(),
  }),
  z.strictObject({
    type: z.literal('library.open.request'),
    /**
     * When provided, the location dialog is skipped — the caller already ran
     * `library.choose-path.request`. This keeps the open loading UI (and its
     * timer) from covering the native picker (Serpent-565785 feedback).
     */
    libraryPath: selectedPathSchema.optional(),
    /**
     * Same catalog at a different path: close the current handle and open the
     * chosen location. Default stays a prompt (`LIBRARY_ALREADY_OPEN`).
     */
    replaceExisting: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.literal('library.choose-path.request'),
  }),
  z.strictObject({
    type: z.literal('library.choose-create-location.request'),
  }),
  z.strictObject({
    type: z.literal('library.open-cancel.request'),
  }),
  z.strictObject({
    type: z.literal('library.recovery-report.request'),
    libraryId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('library.inspect-eagle.request'),
    sourceKind: z.enum(['library', 'pack']).optional(),
  }),
  z.strictObject({
    type: z.literal('library.inspect-eagle.cancel.request'),
  }),
  z.strictObject({
    type: z.literal('library.open-eagle.request'),
    displayName: displayNameSchema,
  }),
  z.strictObject({
    type: z.literal('library.inspect-billfish.request'),
    sourceKind: z.enum(['library', 'pack']).optional(),
  }),
  z.strictObject({
    type: z.literal('library.inspect-billfish.cancel.request'),
  }),
  z.strictObject({
    type: z.literal('library.open-billfish.request'),
    displayName: displayNameSchema,
  }),
  z.strictObject({
    type: z.literal('library.close.request'),
    libraryId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('library.rename.request'),
    libraryId: identifierSchema,
    displayName: displayNameSchema,
  }),
  // Irreversible: close then delete the library root on disk (Serpent-9i8).
  z.strictObject({
    type: z.literal('library.delete-from-disk.request'),
    libraryId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('library.list.request'),
  }),
  z.strictObject({
    type: z.literal('history.status.request'),
    libraryId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('history.undo.request'),
    libraryId: identifierSchema,
    expectedHistoryEntryId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('history.redo.request'),
    libraryId: identifierSchema,
    expectedHistoryEntryId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('library.list-recent.request'),
  }),
  // The renderer may only name a library path that Main itself recorded in the
  // recent libraries store; Main re-validates membership before dispatching.
  z.strictObject({
    type: z.literal('library.open-recent.request'),
    libraryPath: selectedPathSchema,
  }),
  // Soft-forget: drop from recent list only; disk untouched (Serpent-ucx).
  z.strictObject({
    type: z.literal('library.forget-recent.request'),
    libraryPath: selectedPathSchema,
  }),
  // Relink an offline recent library entry to a newly chosen .serpent library directory.
  z.strictObject({
    type: z.literal('library.relink-recent.request'),
    libraryPath: selectedPathSchema,
  }),
  z.strictObject({
    type: z.literal('folder.create.request'),
    libraryId: identifierSchema,
    parentFolderId: optionalIdentifierSchema,
    name: displayNameSchema,
  }),
  // Renaming a managed folder is identified by folder id plus the new display
  // name only; no filesystem path may cross this boundary. The portable-name
  // semantics are enforced by the Worker service layer.
  z.strictObject({
    type: z.literal('folder.rename.request'),
    libraryId: identifierSchema,
    folderId: identifierSchema,
    newName: displayNameSchema,
  }),
  z.strictObject({
    type: z.literal('appearance.set.request'),
    libraryId: identifierSchema,
    target: entityAppearanceTargetSchema,
    appearance: entityAppearanceSchema,
  }),
  z.strictObject({
    type: z.literal('folder.cover.set.request'),
    libraryId: identifierSchema,
    folderIds: z.array(folderScopeIdSchema).min(1).max(100),
  }),
  z.strictObject({
    type: z.literal('folder.cover.clear.request'),
    libraryId: identifierSchema,
    folderIds: z.array(folderScopeIdSchema).min(1).max(100),
  }),
  z.strictObject({
    type: z.literal('folder.cover.set-asset.request'),
    libraryId: identifierSchema,
    folderIds: z.array(folderScopeIdSchema).min(1).max(100),
    assetId: identifierSchema,
  }),
  // Folder shell actions (REQ-MENU-006) are identified by folder id only; no
  // filesystem path may cross this boundary (REQ-COMMAND-003). The Worker
  // resolves the absolute path and Main performs the shell/clipboard action.
  z.strictObject({
    type: z.literal('folder.open-in-file-manager.request'),
    libraryId: identifierSchema,
    folderId: folderScopeIdSchema,
  }),
  z.strictObject({
    type: z.literal('folder.open-with.request'),
    libraryId: identifierSchema,
    folderId: folderScopeIdSchema,
  }),
  z.strictObject({
    type: z.literal('folder.copy-path.request'),
    libraryId: identifierSchema,
    folderId: folderScopeIdSchema,
  }),
  // Clarification #5 / Serpent-vgp: OS file clipboard (Finder/Explorer).
  z.strictObject({
    type: z.literal('folder.copy.request'),
    libraryId: identifierSchema,
    folderId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('folder.paste.request'),
    libraryId: identifierSchema,
    /** Omit or null to paste into library Assets root. */
    folderId: optionalIdentifierSchema.nullable().optional(),
  }),
  z.strictObject({
    type: z.literal('folder.clone.request'),
    libraryId: identifierSchema,
    folderId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('folder.move.request'),
    libraryId: identifierSchema,
    folderIds: z.array(identifierSchema).min(1).max(10_000),
    targetParentFolderId: identifierSchema.nullable(),
    conflictStrategy: z.enum(['keep-both', 'skip']).default('keep-both'),
  }),
  z.strictObject({
    type: z.literal('folder.list.request'),
    libraryId: identifierSchema,
    showIgnored: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.literal('folder.browse-entries.request'),
    libraryId: identifierSchema,
    parentFolderId: z.string().min(1).max(4096).nullable(),
    showIgnored: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.literal('folder.filtered-counts.request'),
    libraryId: identifierSchema,
    filters: z.array(filterClauseSchema).max(100).optional(),
    showIgnored: z.boolean().optional(),
  }),
  // Serpent-f74e48: real FolderBrowseEntry (covers + counts) for concrete
  // folder refs matched by text search, so search results reuse the exact
  // asset-browser folder cards.
  z.strictObject({
    type: z.literal('folder.entries-request'),
    libraryId: identifierSchema,
    refs: z
      .array(
        z.strictObject({
          locationKind: z.enum(['managed', 'linked']),
          folderId: z.string().min(1).max(4096),
        }),
      )
      .min(1)
      .max(16),
  }),
  z.strictObject({
    type: z.literal('folder.indexed-bytes.request'),
    libraryId: identifierSchema,
    refs: z
      .array(
        z.strictObject({
          locationKind: z.enum(['managed', 'linked']),
          folderId: z.string().min(1).max(4096),
        }),
      )
      .min(1)
      .max(32),
  }),
  z.strictObject({
    type: z.literal('folder.find-duplicates.request'),
    libraryId: identifierSchema,
    folderId: z.string().min(1).max(4096).nullable(),
    showIgnored: z.boolean().optional(),
  }),
  // Clarification #7 / Serpent-ekj: managed folder trash / permanent disk delete.
  z.strictObject({
    type: z.literal('folder.trash.request'),
    libraryId: identifierSchema,
    folderId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('selection.trash.request'),
    libraryId: identifierSchema,
    assetIds: z.array(identifierSchema).max(10_000),
    folderIds: z.array(identifierSchema).max(10_000),
  }).refine((value) => value.assetIds.length > 0 || value.folderIds.length > 0, {
    message: 'A trash selection must contain an asset or folder.',
  }),
  z.strictObject({
    type: z.literal('folder.delete-from-disk.request'),
    libraryId: identifierSchema,
    folderId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('linked-folder.remove.request'),
    libraryId: identifierSchema,
    folderId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('linked-folder.delete-subtree.request'),
    libraryId: identifierSchema,
    linkedFolderId: identifierSchema,
    relativePath: linkedSubtreeRelativePathSchema,
    deleteFromDisk: z.boolean(),
  }),
  z.strictObject({
    type: z.literal('linked-folder.create-directory.request'),
    libraryId: identifierSchema,
    linkedFolderId: identifierSchema,
    relativePath: linkedSubtreeRelativePathSchema,
    name: displayNameSchema,
  }),
  z.strictObject({
    type: z.literal('linked-folder.rename-directory.request'),
    libraryId: identifierSchema,
    linkedFolderId: identifierSchema,
    relativePath: linkedSubtreeRelativePathSchema,
    newName: displayNameSchema,
  }),
  z.strictObject({
    type: z.literal('linked-folder.move-managed.request'),
    libraryId: identifierSchema,
    folderId: identifierSchema,
    linkedFolderId: identifierSchema,
    relativePath: linkedSubtreeRelativePathSchema,
  }),
  z.strictObject({
    type: z.literal('asset.list.request'),
    libraryId: identifierSchema,
    folderId: optionalIdentifierSchema,
    recursive: z.boolean(),
    showIgnored: z.boolean().optional(),
    assetIds: z.array(identifierSchema).min(1).max(10_000).optional(),
  }),
  z.strictObject({
    type: z.literal('asset.sequence.create.request'),
    libraryId: identifierSchema,
    assetIds: z.array(identifierSchema).min(3).max(10_000),
    fps: z.number().min(1).max(240),
  }),
  z.strictObject({
    type: z.literal('asset.sequence.dissolve.request'),
    libraryId: identifierSchema,
    sequenceId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('asset.sequence.dissolve-batch.request'),
    libraryId: identifierSchema,
    sequenceIds: z.array(identifierSchema).min(1).max(10_000).refine(
      (sequenceIds) => new Set(sequenceIds).size === sequenceIds.length,
      { message: 'sequenceIds must not contain duplicates.' },
    ),
  }),
  z.strictObject({
    type: z.literal('asset.sequence.set-fps.request'),
    libraryId: identifierSchema,
    sequenceId: identifierSchema,
    fps: z.number().min(1).max(240),
  }),
  z.strictObject({
    type: z.literal('asset.import-files.request'),
    libraryId: identifierSchema,
    targetFolderId: optionalIdentifierSchema,
    autoDetectImageSequences: z.boolean().optional(),
    detectImageSequences: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.literal('asset.import-folder.request'),
    libraryId: identifierSchema,
    targetFolderId: optionalIdentifierSchema,
    autoDetectImageSequences: z.boolean().optional(),
    detectImageSequences: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.literal('asset.import-eagle.request'),
    libraryId: identifierSchema,
    sourceKind: z.enum(['library', 'pack']).optional(),
    placeInSourceSubfolder: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.literal('asset.import-billfish.request'),
    libraryId: identifierSchema,
    sourceKind: z.enum(['library', 'pack']).optional(),
    placeInSourceSubfolder: z.boolean().optional(),
  }),
  // This request is created only inside the preload bridge after Electron's
  // webUtils has resolved genuine renderer File objects. Renderer code never
  // accepts or constructs these paths directly.
  z.strictObject({
    type: z.literal('asset.import-drop.request'),
    libraryId: identifierSchema,
    targetFolderId: optionalIdentifierSchema,
    targetCollectionId: optionalIdentifierSchema,
    sourcePaths: z.array(selectedPathSchema).min(1).max(1_000),
    imageSequenceDecision: z
      .strictObject({
        action: z.enum(['import-sequence', 'import-selected']),
        firstFrame: z.number().int().nonnegative().optional(),
        fps: z.number().int().min(1).max(240).optional(),
        lastFrame: z.number().int().nonnegative().optional(),
        sequenceIndex: z.number().int().nonnegative().optional(),
        applyToRest: z.boolean().optional(),
      })
      .optional(),
    autoDetectImageSequences: z.boolean().optional(),
    detectImageSequences: z.boolean().optional(),
  }),
  // Created by preload after resolving native File handles. Paths never
  // originate from Renderer code; Main/Worker map them back to asset ids.
  z.strictObject({
    type: z.literal('asset.resolve-dropped-paths.request'),
    libraryId: identifierSchema,
    sourcePaths: z.array(selectedPathSchema).min(1).max(10_000),
  }),
  z.strictObject({
    type: z.literal('asset.import-drop-invalid.report'),
    libraryId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('asset.import-sequence.confirm'),
    libraryId: identifierSchema,
    offerId: identifierSchema,
    action: z.enum(['import-sequence', 'import-selected']),
    sequenceIndex: z.number().int().nonnegative().optional(),
    firstFrame: z.number().int().nonnegative().optional(),
    lastFrame: z.number().int().nonnegative().optional(),
    fps: z.number().int().min(1).max(240).optional(),
    applyToRest: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.literal('asset.import-web.request'),
    libraryId: identifierSchema,
    targetFolderId: optionalIdentifierSchema,
    targetCollectionId: optionalIdentifierSchema,
    mediaUrl: httpUrlSchema,
    mediaType: z.enum(['image', 'video']).optional(),
  }),
  z.strictObject({
    type: z.literal('asset.import-web-invalid.report'),
    libraryId: identifierSchema,
    failure: z.enum(['WEB_MEDIA_NOT_FOUND', 'WEB_MEDIA_URL_INVALID', 'WEB_MEDIA_DROP_TOO_LARGE']),
  }),
  z.strictObject({
    type: z.literal('asset.import-clipboard.request'),
    libraryId: identifierSchema,
    targetFolderId: optionalIdentifierSchema,
    targetCollectionId: optionalIdentifierSchema,
  }),
  z.strictObject({
    type: z.literal('asset.import.resolve'),
    importId: identifierSchema,
    suspectedDuplicate: suspectedDuplicateDecisionSchema,
    nameConflict: nameConflictDecisionSchema,
  }),
  z.strictObject({
    type: z.literal('asset.import.skip-source-failure'),
    importId: identifierSchema,
    applyToRest: z.boolean(),
  }),
  z.strictObject({
    type: z.literal('asset.import.abandon'),
    importId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('asset.import.space-resolve.request'),
    libraryId: identifierSchema,
    spaceImportId: identifierSchema,
    decision: z.enum(['import-first-fitting', 'cancel']),
  }),
  z.strictObject({
    type: z.literal('asset.import.undo.request'),
    libraryId: identifierSchema,
    undoToken: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('asset.refresh.request'),
    libraryId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('asset.import-linked.request'),
    libraryId: identifierSchema,
    displayName: optionalIdentifierSchema,
    /** Serpent-316493: managed folder to hang the linked root under. */
    parentFolderId: identifierSchema.nullable().optional(),
  }),
  z.strictObject({
    type: z.literal('linked-folder.list.request'),
    libraryId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('linked-folder.relink.request'),
    libraryId: identifierSchema,
    folderId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('linked-folder.relink-batch.preview.request'),
    libraryId: identifierSchema,
    oldPrefix: selectedPathSchema.nullable(),
    folders: z
      .array(
        z.strictObject({
          folderId: identifierSchema,
          displayName: displayNameSchema,
          absoluteRootPath: selectedPathSchema,
        }),
      )
      .min(1)
      .max(500),
  }),
  z.strictObject({
    type: z.literal('linked-folder.relink-batch.apply.request'),
    libraryId: identifierSchema,
    mappings: z
      .array(
        z.strictObject({
          folderId: identifierSchema,
          newRootPath: selectedPathSchema,
        }),
      )
      .min(1)
      .max(500),
  }),
  z.strictObject({
    type: z.literal('linked-folder.rules.get.request'),
    libraryId: identifierSchema,
    folderId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('linked-folder.rules.set.request'),
    libraryId: identifierSchema,
    folderId: identifierSchema,
    rules: z.array(linkedFolderRuleSchema).max(200),
  }),
  z.strictObject({
    type: z.literal('ignore.list.request'),
    libraryId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('ignore.gitignore.get.request'),
    libraryId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('ignore.gitignore.set.request'),
    libraryId: identifierSchema,
    content: z.string().max(1_000_000),
  }),
  z.strictObject({
    type: z.literal('ignore.gitignore.preview.request'),
    libraryId: identifierSchema,
    content: z.string().max(1_000_000),
  }),
  z.strictObject({
    type: z.literal('ignore.set.request'),
    libraryId: identifierSchema,
    locationKind: z.enum(['managed', 'linked']),
    linkedFolderId: optionalIdentifierSchema,
    relativePath: z.string().max(4096),
    pathKind: z.enum(['asset', 'folder', 'extension']),
    ignored: z.boolean(),
  }),
  z.strictObject({
    type: z.literal('linked-folder.assets.copy.request'),
    libraryId: identifierSchema,
    folderId: identifierSchema,
    relativePath: linkedSubtreeRelativePathSchema.optional(),
    assetIds: z.array(identifierSchema).min(1).max(1_000).refine((ids) => new Set(ids).size === ids.length),
    conflictStrategy: nameConflictDecisionSchema,
  }),
  z.strictObject({
    type: z.literal('linked-folder.convert.request'),
    libraryId: identifierSchema,
    folderId: identifierSchema,
    targetFolderId: optionalIdentifierSchema,
  }),
  z.strictObject({
    type: z.literal('tag.list.request'),
    libraryId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('tag.create.request'),
    libraryId: identifierSchema,
    name: displayNameSchema,
  }),
  z.strictObject({
    type: z.literal('tag.rename.request'),
    branches: z.array(z.strictObject({ from: displayNameSchema, to: displayNameSchema })).min(1).max(1000).optional(),
    libraryId: identifierSchema,
    tagId: identifierSchema,
    name: displayNameSchema,
  }),
  z.strictObject({
    type: z.literal('tag.delete.request'),
    libraryId: identifierSchema,
    tagId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('tag.delete-many.request'),
    libraryId: identifierSchema,
    tagIds: z.array(identifierSchema).min(1),
  }),
  z.strictObject({
    type: z.literal('tag.merge.request'),
    libraryId: identifierSchema,
    sourceTagIds: z.array(identifierSchema).min(2),
    name: displayNameSchema,
  }),
  z.strictObject({
    type: z.literal('tag.cooccurrence.request'),
    libraryId: identifierSchema,
    minWeight: z.number().int().positive().optional(),
    maxNodes: z.number().int().positive().max(500).optional(),
    maxEdges: z.number().int().positive().max(2000).optional(),
  }),
  z.strictObject({
    type: z.literal('tag.assign.request'),
    libraryId: identifierSchema,
    assetIds: z.array(identifierSchema).min(1),
    tagIds: z.array(identifierSchema),
    tagNames: z.array(displayNameSchema).min(1).optional(),
  }).refine(input => input.tagIds.length > 0 || !!input.tagNames?.length),
  z.strictObject({
    type: z.literal('tag.remove.request'),
    libraryId: identifierSchema,
    assetIds: z.array(identifierSchema).min(1),
    tagIds: z.array(identifierSchema).min(1),
  }),
  z.strictObject({
    type: z.literal('collection.list.request'),
    libraryId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('collection.create.request'),
    libraryId: identifierSchema,
    parentId: optionalIdentifierSchema,
    name: displayNameSchema,
  }),
  z.strictObject({
    type: z.literal('collection.update.request'),
    libraryId: identifierSchema,
    collectionId: identifierSchema,
    name: optionalIdentifierSchema,
    parentId: identifierSchema.nullable().optional(),
    description: nonBlankString.max(10_000).nullable().optional(),
    coverAssetId: identifierSchema.nullable().optional(),
    position: z.number().int().nonnegative().optional(),
  }),
  z.strictObject({
    type: z.literal('collection.reorder.request'),
    libraryId: identifierSchema,
    orderedCollectionIds: z.array(identifierSchema).min(1).max(10_000),
  }),
  z.strictObject({
    type: z.literal('collection.delete.request'),
    libraryId: identifierSchema,
    collectionId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('collection.assets.add.request'),
    libraryId: identifierSchema,
    collectionId: identifierSchema,
    assetIds: z.array(identifierSchema).min(1),
  }),
  z.strictObject({
    type: z.literal('collection.assets.remove.request'),
    libraryId: identifierSchema,
    collectionId: identifierSchema,
    assetIds: z.array(identifierSchema).min(1),
  }),
  z.strictObject({
    type: z.literal('collection.assets.reorder.request'),
    libraryId: identifierSchema,
    collectionId: identifierSchema,
    orderedAssetIds: z.array(identifierSchema).min(1),
  }),
  z.strictObject({
    type: z.literal('collection.assets.list.request'),
    libraryId: identifierSchema,
    collectionId: identifierSchema,
    recursive: z.boolean(),
  }),
  z.strictObject({
    // CU-B4: direct memberships for selected assets (context-menu filtering).
    type: z.literal('collection.assets.memberships.request'),
    libraryId: identifierSchema,
    assetIds: z.array(identifierSchema).min(1),
  }),
  z.strictObject({
    type: z.literal('asset.metadata.get.request'),
    libraryId: identifierSchema,
    assetId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('asset.extracted-metadata.get.request'),
    libraryId: identifierSchema,
    assetId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('asset.color-space.set.request'),
    libraryId: identifierSchema,
    assetId: identifierSchema,
    colorSpace: z.union([nonBlankString.max(120), z.null()]),
  }),
  z.strictObject({
    type: z.literal('asset.metadata.set.request'),
    libraryId: identifierSchema,
    assetId: identifierSchema,
    // A metadata row is created with expectedVersion 0, then increments on updates.
    expectedVersion: z.number().int().min(0),
    description: optionalClearableDescriptionSchema,
    rating: z.number().int().min(0).max(5).optional(),
    favorite: z.boolean().optional(),
    palette: manualPaletteSchema.optional(),
    sourcePageUrl: sourcePageUrlSchema.optional(),
    author: assetAuthorSchema.optional(),
    spriteSheet: spriteSheetMetadataSchema.nullable().optional(),
  }),
  z.strictObject({
    type: z.literal('asset.metadata.backfill.request'),
    libraryId: identifierSchema,
  }),
  z.strictObject({
    // Batch rating write (REQ-MENU-007): last-write-wins across the whole
    // multi-selection, so no expectedVersion participates in this contract.
    type: z.literal('asset.rating.set.request'),
    libraryId: identifierSchema,
    assetIds: z.array(identifierSchema).min(1),
    rating: z.number().int().min(0).max(5),
  }),
  z.strictObject({
    type: z.literal('asset.search.request'),
    libraryId: identifierSchema,
    query: searchQuerySchema,
    filters: z.array(filterClauseSchema).max(16).optional(),
    scope: searchScopeSchema.optional(),
    sort: sortDefinitionSchema.optional(),
    /** When true, return the full browse scope (up to browse-scope cap); limit/offset ignored. */
    scopeMode: z.boolean().optional(),
    /** Serpent-ws4k: return only `assetIds` for the whole scope (select-all); limit/offset ignored. */
    idsOnly: z.boolean().optional(),
    /** Serpent-sa65: compact full-scope real-asset geometry index. */
    layoutOnly: z.boolean().optional(),
    limit: z.number().int().positive().max(500).optional(),
    offset: z.number().int().nonnegative().optional(),
    showIgnored: z.boolean().optional(),
    /** Scoped filename-prefix lookup for canvas keyboard navigation. */
    filenamePrefix: z.string().min(1).max(255).optional(),
  }),
  z.strictObject({
    // Stage C.1: materialize one ordered Worker-owned browse snapshot. Pages
    // reuse its opaque session instead of rebuilding scope SQL and COUNT.
    type: z.literal('browse.session.open.request'),
    libraryId: identifierSchema,
    /** Correlates one visible navigation through Renderer, Main, and Worker diagnostics. */
    navigationId: z.string().uuid().optional(),
    navigationStartedAtEpochMs: z.number().finite().nonnegative().optional(),
    query: searchQuerySchema,
    filters: z.array(filterClauseSchema).max(16).optional(),
    scope: searchScopeSchema.optional(),
    sort: sortDefinitionSchema.optional(),
    smartCollectionId: identifierSchema.optional(),
    limit: z.number().int().positive().max(500).optional(),
    showIgnored: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.literal('browse.session.page.request'),
    libraryId: identifierSchema,
    sessionId: identifierSchema,
    limit: z.number().int().positive().max(500).optional(),
    offset: z.number().int().nonnegative().optional(),
  }),
  z.strictObject({
    // Stage C.3: select-all reuses the same ordered snapshot as pages instead
    // of rebuilding a smart-collection/search scope.
    type: z.literal('browse.session.ids.request'),
    libraryId: identifierSchema,
    sessionId: identifierSchema,
    /** Optional filename-prefix narrowing within the immutable browse snapshot. */
    filenamePrefix: z.string().min(1).max(255).optional(),
  }),
  z.strictObject({
    type: z.literal('browse.session.close.request'),
    libraryId: identifierSchema,
    sessionId: identifierSchema,
  }),
  z.strictObject({
    // Stage C.3: sidebar state and global counts share one coherent Worker
    // read model instead of issuing one IPC/COUNT per navigation surface.
    type: z.literal('library.navigation-summary.request'),
    libraryId: identifierSchema,
    showIgnored: z.boolean().optional(),
    includeTrashedFolders: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.literal('ai.search-plan.request'),
    naturalQuery: nonBlankString.max(2_000),
    libraryId: identifierSchema.optional(),
  }),
  z.strictObject({
    type: z.literal('smart-collection.list.request'),
    libraryId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('smart-collection.create.request'),
    libraryId: identifierSchema,
    name: displayNameSchema,
    queryDefinitionJson: queryDefinitionJsonSchema,
  }),
  z.strictObject({
    type: z.literal('smart-collection.update.request'),
    libraryId: identifierSchema,
    collectionId: identifierSchema,
    name: optionalIdentifierSchema,
    queryDefinitionJson: queryDefinitionJsonSchema.optional(),
    position: z.number().int().nonnegative().optional(),
  }),
  z.strictObject({
    type: z.literal('smart-collection.delete.request'),
    libraryId: identifierSchema,
    collectionId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('smart-collection.execute.request'),
    libraryId: identifierSchema,
    collectionId: identifierSchema,
    scopeMode: z.boolean().optional(),
    idsOnly: z.boolean().optional(),
    layoutOnly: z.boolean().optional(),
    limit: z.number().int().positive().max(500).optional(),
    offset: z.number().int().nonnegative().optional(),
    filenamePrefix: z.string().min(1).max(255).optional(),
  }),
  z.strictObject({
    type: z.literal('asset.trash.request'),
    libraryId: identifierSchema,
    assetIds: z.array(identifierSchema).min(1),
  }),
  z.strictObject({
    type: z.literal('asset.restore.request'),
    libraryId: identifierSchema,
    assetIds: z.array(identifierSchema).min(1),
    targetFolderId: identifierSchema.nullable().optional(),
    conflictStrategy: z.enum(['keep-both', 'replace', 'skip']).optional(),
  }),
  z.strictObject({
    type: z.literal('asset.restore-preview.request'),
    libraryId: identifierSchema,
    assetIds: z.array(identifierSchema).min(1),
    targetFolderId: identifierSchema.nullable().optional(),
  }),
  z.strictObject({
    type: z.literal('asset.move.request'),
    libraryId: identifierSchema,
    assetIds: z.array(identifierSchema).min(1).max(10_000).refine(
      (assetIds) => new Set(assetIds).size === assetIds.length,
      { message: 'assetIds must not contain duplicates.' },
    ),
    targetFolderId: identifierSchema.nullable(),
    conflictStrategy: nameConflictDecisionSchema.optional(),
  }),
  z.strictObject({
    type: z.literal('asset.move-undo.request'),
    libraryId: identifierSchema,
    operationId: identifierSchema,
    conflictStrategy: z.enum(['error', 'keep-both', 'replace', 'skip']).optional(),
  }),
  z.strictObject({
    type: z.literal('asset.copy.request'),
    libraryId: identifierSchema,
    assetIds: z.array(identifierSchema).min(1).max(10_000).refine(
      (assetIds) => new Set(assetIds).size === assetIds.length,
      { message: 'assetIds must not contain duplicates.' },
    ),
    targetFolderId: identifierSchema.nullable(),
    conflictStrategy: nameConflictDecisionSchema.optional(),
  }),
  z.strictObject({
    type: z.literal('asset.copy-undo.request'),
    libraryId: identifierSchema,
    operationId: identifierSchema,
    conflictStrategy: z.enum(['error', 'keep-both', 'replace', 'skip']).optional(),
  }),
  // REQ-MENU-002 / REQ-COMMAND-003: rename one asset's real file by id. The
  // desktop editor may send a complete file name so an explicit extension
  // change can be confirmed in the UI; no filesystem path crosses this boundary.
  z.strictObject({
    type: z.literal('asset.rename-file.request'),
    libraryId: identifierSchema,
    assetId: identifierSchema,
    ...assetRenameFileFieldsSchema.shape,
  }).superRefine((value, context) => {
    const result = assetRenameFileFieldsSchema.safeParse(value);
    if (!result.success) {
      for (const issue of result.error.issues) {
        context.addIssue({
          code: 'custom',
          path: issue.path,
          message: issue.message,
        });
      }
    }
  }),
  z.strictObject({
    type: z.literal('asset.zip.list.request'),
    libraryId: identifierSchema,
    assetId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('asset.zip.read-entry.request'),
    libraryId: identifierSchema,
    assetId: identifierSchema,
    index: z.number().int().nonnegative().max(20_000),
  }),
  z.strictObject({
    type: z.literal('asset.text.read.request'),
    libraryId: identifierSchema,
    assetId: identifierSchema,
    maxBytes: z.number().int().positive().max(2_097_152).optional(),
  }),
  z.strictObject({
    type: z.literal('asset.text.create.request'),
    libraryId: identifierSchema,
    folderId: identifierSchema.optional(),
    fileName: nonBlankString.max(255),
    content: z.string().max(1_048_576).optional(),
  }),
  z.strictObject({
    type: z.literal('asset.text.save.request'),
    libraryId: identifierSchema,
    assetId: identifierSchema,
    content: z.string().max(1_048_576),
    expectedRevisionId: identifierSchema.optional(),
    /** When true, insert a new revision row (exit-from-editor commit). */
    createRevision: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.literal('asset.delete-permanent.request'),
    libraryId: identifierSchema,
    assetIds: z.array(identifierSchema).min(1),
  }),
  z.strictObject({
    type: z.literal('asset.delete-from-disk.request'),
    libraryId: identifierSchema,
    assetIds: z.array(identifierSchema).min(1).refine(
      (assetIds) => new Set(assetIds).size === assetIds.length,
      { message: 'assetIds must not contain duplicates.' },
    ),
    /**
     * Confirmation-copy hint only: the renderer knows whether the selection is
     * managed, linked, or both, and Main has no database access. It never
     * influences what is deleted — the worker resolves each asset's location
     * kind from `assets.location_kind` itself.
     */
    locationKind: z.enum(['managed', 'linked', 'mixed']).optional(),
  }),
  z.strictObject({
    type: z.literal('asset.delete-cancel.request'),
    operationId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('trash.list.request'),
    libraryId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('trash.list-folders.request'),
    libraryId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('trash.restore-folder.request'),
    libraryId: identifierSchema,
    tombstoneId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('trash.purge.request'),
    libraryId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('asset.delete-linked.request'),
    libraryId: identifierSchema,
    assetIds: z.array(identifierSchema).min(1).max(20).refine(
      (assetIds) => new Set(assetIds).size === assetIds.length,
      { message: 'assetIds must not contain duplicates.' },
    ),
    deleteSourceFile: z.boolean(),
  }),
  z.strictObject({
    type: z.literal('asset.relink.request'),
    libraryId: identifierSchema,
    assetId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('asset.relink-batch.preview-at-root.request'),
    libraryId: identifierSchema,
    newRootPath: selectedPathSchema,
    keepMetadata: z.boolean(),
  }),
  z.strictObject({
    type: z.literal('asset.relink-batch.request'),
    libraryId: identifierSchema,
    keepMetadata: z.boolean(),
  }),
  z.strictObject({
    type: z.literal('asset.relink-batch.apply.request'),
    libraryId: identifierSchema,
    previewId: identifierSchema,
    keepMetadata: z.boolean(),
  }),
  z.strictObject({
    type: z.literal('asset.relink-batch.cancel.request'),
    libraryId: identifierSchema,
    previewId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('library.export.request'),
    libraryId: identifierSchema,
    format: z.enum(['folder', 'zip']),
    includeLinkedContent: z.boolean(),
    libraryName: displayNameSchema.optional(),
  }),
  z.strictObject({
    type: z.literal('library.export.cancel.request'),
    exportId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('library.import.request'),
  }),
  z.strictObject({
    type: z.literal('library.import-zip.request'),
  }),
  z.strictObject({
    type: z.literal('library.import.cancel.request'),
    importId: identifierSchema,
    mode: importCancelModeSchema.optional(),
  }),
  z.strictObject({
    type: z.literal('library.import.copy.request'),
    importId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('library.import.open-in-place.request'),
    importId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('ai.config.get.request'),
    libraryId: identifierSchema.optional(),
  }),
  z.strictObject({
    type: z.literal('ai.library-config.get.request'),
    libraryId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('ai.library-config.set.request'),
    libraryId: identifierSchema,
    modelConfig: libraryAiModelConfigSchema.nullable(),
    rulesConfig: libraryAiRulesConfigSchema.nullable(),
  }),
  z.strictObject({
    type: z.literal('ai.config.set.request'),
    enabledFields: aiEnabledFieldsSchema.optional(),
    analysisSettings: aiAnalysisSettingsSchema.optional(),
    languages: aiLanguagesSchema.optional(),
    /** @deprecated Prefer languages[]. */
    language: nonBlankString.optional(),
    concurrencyLimit: aiConcurrencyLimitSchema.optional(),
    maxAnalysisImageEdgePx: aiAnalysisImageEdgeSchema.optional(),
    reliabilitySettings: aiReliabilitySettingsSchema.optional(),
    autoAnalyzeEnabled: z.boolean(),
    disclaimerAccepted: z.boolean(),
  }),
  z.strictObject({
    type: z.literal('ai.profiles.save.request'),
    id: z.string().regex(/^ai_[a-f0-9]{24}$/u).optional(),
    name: nonBlankString.max(80),
    apiFormat: aiApiFormatSchema,
    model: nonBlankString.max(255),
    baseUrl: z.string().max(2048),
    /** Key is sent only over the typed local bridge and encrypted by Main. */
    apiKey: z.string().max(512).optional(),
    clearCredential: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.literal('ai.profiles.activate.request'),
    id: z.string().regex(/^ai_[a-f0-9]{24}$/u),
  }),
  z.strictObject({
    type: z.literal('ai.profiles.delete.request'),
    id: z.string().regex(/^ai_[a-f0-9]{24}$/u),
  }),
  z.strictObject({
    type: z.literal('ai.content.get.request'),
    libraryId: identifierSchema,
    assetId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('asset.analyze.request'),
    libraryId: identifierSchema,
    assetId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('assets.analyze.request'),
    libraryId: identifierSchema,
    assetIds: z.array(identifierSchema).min(1).max(10_000),
  }),
  z.strictObject({
    type: z.literal('asset.thumbnail.request'),
    libraryId: identifierSchema,
    assetId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('asset.thumbnail.visible-window.request'),
    libraryId: identifierSchema,
    assetIds: z.array(identifierSchema).min(1).max(300),
    ...viewportPriorityFields,
  }),
  z.strictObject({
    type: z.literal('sync.asset-card-status.request'),
    libraryId: identifierSchema,
    assetIds: z.array(identifierSchema).min(1).max(300),
  }),
  z.strictObject({
    type: z.literal('sync.probe.request'),
    serverId: nonBlankString,
  }),
  z.strictObject({
    type: z.literal('sync.preview.request'),
    libraryId: identifierSchema,
    serverId: nonBlankString,
    directoryName: z.string().optional(),
  }),
  z.strictObject({
    type: z.literal('sync.run.request'),
    libraryId: identifierSchema,
    serverId: nonBlankString,
    directoryName: z.string().optional(),
  }),
  z.strictObject({
    type: z.literal('sync.servers.list.request'),
  }),
  z.strictObject({
    type: z.literal('sync.servers.upsert.request'),
    id: identifierSchema.optional(),
    baseUrl: nonBlankString,
    username: z.string().optional(),
    password: z.string().optional(),
    allowInsecureTls: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.literal('sync.servers.delete.request'),
    id: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('sync.library.binding.save.request'),
    libraryId: identifierSchema,
    serverId: nonBlankString,
    directoryName: z.string().optional(),
    /** 自动同步开关（Serpent-bfsb 后续：打开远程库后默认开启）。 */
    enabled: z.boolean().optional(),
    /** 云端变化轮询间隔（毫秒；缺省 5000）。 */
    pollIntervalMs: z.number().int().min(1000).max(3_600_000).optional(),
    /** 卡片右下角同步状态；缺省 true。 */
    showCardSyncStatus: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.literal('sync.library.binding.get.request'),
    libraryId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('sync.list-remote-libraries.request'),
    serverId: nonBlankString,
  }),
  z.strictObject({
    type: z.literal('sync.preflight-open-remote-library.request'),
    displayName: nonBlankString,
    estimatedBytes: z.number().nonnegative().optional(),
  }),
  z.strictObject({
    type: z.literal('sync.open-remote-library.request'),
    serverId: nonBlankString,
    libraryId: identifierSchema,
    displayName: nonBlankString,
    directoryName: nonBlankString,
    selectedParentPath: selectedPathSchema.optional(),
  }),
  z.strictObject({
    type: z.literal('sync.cancel-open-remote-library.request'),
    libraryId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('asset.preview.request'),
    libraryId: identifierSchema,
    assetId: identifierSchema,
    mode: z.enum(['client', 'fullscreen']),
    /** 'viewer' starts at the source; 'proxy-fallback' is used after a real decode error. */
    intent: z.enum(['viewer', 'hover', 'proxy-fallback']).optional(),
    exrPlane: z.number().int().min(0).max(255).optional(),
    colorSpace: nonBlankString.max(120).optional(),
  }),
  z.strictObject({
    type: z.literal('asset.close-preview.request'),
    libraryId: identifierSchema,
    assetId: identifierSchema,
  }),
  // Slice C (Serpent-qvc6): renderer request surface for the 3D viewer. The
  // Worker commands (model.resolve-companions / model.convert-fbx) already
  // exist; these entries let the preload bridge reach them.
  z.strictObject({
    type: z.literal('model.resolve-companions.request'),
    libraryId: identifierSchema,
    assetId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('model.convert-fbx.request'),
    libraryId: identifierSchema,
    assetId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('model.materials.get.request'),
    libraryId: identifierSchema,
    assetId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('model.materials.set.request'),
    libraryId: identifierSchema,
    assetId: identifierSchema,
    materialName: nonBlankString.max(255),
    patch: modelMaterialRendererPatchSchema,
    regenerateThumbnail: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.literal('model.materials.reset.request'),
    libraryId: identifierSchema,
    assetId: identifierSchema,
    materialName: nonBlankString.max(255).optional(),
    regenerateThumbnail: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.literal('model.pick-texture-file.request'),
    libraryId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('asset.preview-error.report'),
    libraryId: identifierSchema,
    assetId: identifierSchema,
    errorCode: nonBlankString.max(120),
    detail: z.string().max(500).optional(),
  }),
  z.strictObject({
    type: z.literal('asset.recovery-probe.request'),
    libraryId: identifierSchema,
    assetId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('asset.open-external.request'),
    libraryId: identifierSchema,
    assetId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('asset.open-with.request'),
    libraryId: identifierSchema,
    assetId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('asset.reveal-in-folder.request'),
    libraryId: identifierSchema,
    assetId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('asset.copy-file-path.request'),
    libraryId: identifierSchema,
    assetId: identifierSchema,
  }),
  // Clarification #5 / Serpent-bkef: OS file clipboard for asset files.
  z.strictObject({
    type: z.literal('asset.clipboard-state.request'),
    libraryId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('asset.copy-files.request'),
    operation: z.enum(['copy', 'cut']).optional(),
    libraryId: identifierSchema,
    assetIds: z
      .array(identifierSchema)
      .min(0)
      .max(10_000)
      .refine(
        (assetIds) => new Set(assetIds).size === assetIds.length,
        { message: 'assetIds must not contain duplicates.' },
      ),
    folderIds: z.array(identifierSchema).min(1).max(10_000).refine(ids => new Set(ids).size === ids.length).optional(),
  }).refine(input => input.assetIds.length + (input.folderIds?.length ?? 0) > 0, { message: 'Select at least one asset or folder.' }),
  z.strictObject({
    type: z.literal('asset.retry-artifact.request'),
    libraryId: identifierSchema,
    assetId: identifierSchema,
    kind: z.enum(['thumbnail', 'webm_proxy', 'audio_proxy']),
  }),
  z.strictObject({
    type: z.literal('library.regenerate-thumbnails.request'),
    libraryId: identifierSchema,
    mode: z.enum(['needed', 'all']),
  }),
  z.strictObject({
    type: z.literal('media.job-summary.request'),
    libraryId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('media.set-audio-preview-preference.request'),
    libraryId: identifierSchema,
    preferCover: z.boolean(),
  }),
  z.strictObject({
    type: z.literal('asset.rotate-image-content.request'),
    libraryId: identifierSchema,
    assetId: identifierSchema,
    direction: z.enum(['clockwise', 'counter-clockwise']),
  }),
  z.strictObject({
    type: z.literal('media.list-jobs.request'),
    libraryId: identifierSchema,
    summaryOnly: z.boolean().optional(),
    cursor: z.strictObject({
      createdAt: nonBlankString,
      jobId: identifierSchema,
    }).optional(),
    limit: z.number().int().min(1).max(500).optional(),
  }),
  z.strictObject({
    type: z.literal('plugin.list-jobs.request'),
    libraryId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('media.pause-jobs.request'),
    libraryId: identifierSchema,
    jobIds: z.array(identifierSchema).min(1).optional(),
  }),
  z.strictObject({
    type: z.literal('media.resume-jobs.request'),
    libraryId: identifierSchema,
    jobIds: z.array(identifierSchema).min(1).optional(),
  }),
  z.strictObject({
    type: z.literal('media.cancel-jobs.request'),
    libraryId: identifierSchema,
    jobIds: z.array(identifierSchema).min(1).optional(),
  }),
  z.strictObject({
    type: z.literal('media.retry-jobs.request'),
    libraryId: identifierSchema,
    jobIds: z.array(identifierSchema).min(1),
  }),
  z.strictObject({
    type: z.literal('ai.test-connection.request'),
    apiFormat: aiApiFormatSchema,
    model: nonBlankString,
    /** Omit or blank to use the stored encrypted key. */
    apiKey: z.string().max(512).optional(),
    baseUrl: z.string().max(2048).optional(),
    profileId: z.string().regex(/^ai_[a-f0-9]{24}$/u).optional(),
  }),
  z.strictObject({
    type: z.literal('ai.list-models.request'),
    apiFormat: aiApiFormatSchema,
    /** Omit or blank to use the stored encrypted key. */
    apiKey: z.string().max(512).optional(),
    baseUrl: z.string().max(2048).optional(),
    profileId: z.string().regex(/^ai_[a-f0-9]{24}$/u).optional(),
  }),
  z.strictObject({
    type: z.literal('ai.clear-content.request'),
    libraryId: identifierSchema,
    scope: z.strictObject({
      kind: z.enum(['asset', 'selection', 'folder', 'library']),
      assetIds: z.array(identifierSchema).min(1).optional(),
      folderId: identifierSchema.optional(),
    }),
    confirm: z.boolean(),
    /** When set, only these AI layers are cleared (Serpent-u7hz). Omit = all. */
    fields: z
      .array(z.enum(['description', 'rating', 'tags']))
      .min(1)
      .optional(),
  }),
  z.strictObject({
    type: z.literal('ai.pause-jobs.request'),
    libraryId: identifierSchema,
    jobIds: z.array(identifierSchema).min(1).optional(),
  }),
  z.strictObject({
    type: z.literal('ai.resume-jobs.request'),
    libraryId: identifierSchema,
    jobIds: z.array(identifierSchema).min(1).optional(),
  }),
  z.strictObject({
    type: z.literal('ai.cancel-jobs.request'),
    libraryId: identifierSchema,
    jobIds: z.array(identifierSchema).min(1).optional(),
  }),
  z.strictObject({
    type: z.literal('ai.retry-jobs.request'),
    libraryId: identifierSchema,
    jobIds: z.array(identifierSchema).min(1),
  }),
  z.strictObject({
    type: z.literal('ai.status.request'),
    libraryId: identifierSchema,
    jobIds: z.array(identifierSchema).min(1).max(10_000).optional(),
  }),
  z.strictObject({
    type: z.literal('ai.pending-assets.request'),
    libraryId: identifierSchema,
    assetIds: z.array(identifierSchema).min(1),
  }),
  z.strictObject({
    type: z.literal('embedding.models.list.request'),
  }),
  z.strictObject({
    type: z.literal('embedding.models.upsert.request'),
    id: identifierSchema.optional(),
    name: nonBlankString.max(80),
    tier: z.enum(['Q4_K_XL', 'Q8_0', 'BF16']),
    modelDirectory: nonBlankString.max(1024),
    runtimePath: nonBlankString.max(1024),
  }),
  z.strictObject({
    type: z.literal('embedding.models.delete.request'),
    id: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('embedding.models.set-default.request'),
    id: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('embedding.services.list.request'),
  }),
  z.strictObject({
    type: z.literal('embedding.services.save.request'),
    id: z.string().regex(/^svc_[a-z0-9]{8,40}$/).optional(),
    name: nonBlankString.max(80),
    description: z.string().max(200).optional(),
    adapter: z.enum(EMBEDDING_HTTP_ADAPTERS).optional(),
    destination: z.enum(['loopback', 'lan', 'internet']),
    baseUrl: nonBlankString.max(300),
    modelName: nonBlankString.max(120),
    apiKey: z.string().max(2048).optional(),
    modalities: z.array(z.enum(['image', 'video', 'audio', 'text'])).min(1).max(4).optional(),
    dimensions: z.number().int().min(1).max(8192).nullable().optional(),
    maxImageEdgePx: z.number().int().min(SEMANTIC_IMAGE_EDGE_MIN).max(SEMANTIC_IMAGE_EDGE_MAX).optional(),
    maxImageBytes: z.number().int().min(SEMANTIC_IMAGE_BYTES_MIN).max(SEMANTIC_IMAGE_BYTES_MAX).optional(),
  }),
  z.strictObject({
    type: z.literal('embedding.services.delete.request'),
    id: z.string().regex(/^svc_[a-z0-9]{8,40}$/),
  }),
  z.strictObject({
    type: z.literal('embedding.services.probe.request'),
    id: z.string().regex(/^svc_[a-z0-9]{8,40}$/),
  }),
  z.strictObject({
    type: z.literal('embedding.services.grant.request'),
    id: z.string().regex(/^svc_[a-z0-9]{8,40}$/),
    libraryId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('embedding.binding.get.request'),
    libraryId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('embedding.binding.save.request'),
    libraryId: identifierSchema,
    selectionId: z.union([z.null(), embeddingSelectionIdSchema]),
    inherit: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.literal('embedding.install.status.request'),
  }),
  z.strictObject({
    type: z.literal('embedding.install.start.request'),
    modelId: z.enum(['embeddinggemma-2-compact', 'embeddinggemma-2-balanced', 'embeddinggemma-2-quality']),
  }),
  z.strictObject({
    type: z.literal('embedding.install.delete.request'),
    modelId: z.enum(['embeddinggemma-2-compact', 'embeddinggemma-2-balanced', 'embeddinggemma-2-quality']),
  }),
  z.strictObject({
    type: z.literal('embedding.index.status.request'),
    libraryId: identifierSchema,
    modelId: embeddingSelectionIdSchema,
    run: z.boolean(),
    restart: z.boolean(),
    rebuild: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.literal('embedding.search.request'),
    libraryId: identifierSchema,
    modelId: embeddingSelectionIdSchema,
    query: z.string().trim().min(1).max(500),
    filters: z.array(filterClauseSchema).max(100).optional(),
    scope: searchScopeSchema.nullable().optional(),
    showIgnored: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.literal('embedding.similar.request'),
    libraryId: identifierSchema,
    modelId: embeddingSelectionIdSchema,
    assetId: identifierSchema,
    filters: z.array(filterClauseSchema).max(100).optional(),
    scope: searchScopeSchema.nullable().optional(),
  }),
  z.strictObject({
    type: z.literal('online.asset.create.request'),
    libraryId: identifierSchema,
    folderId: identifierSchema.optional(),
    url: nonBlankString.max(4096),
    kind: z.enum(ONLINE_ASSET_KINDS).optional(),
    title: nonBlankString.max(512).optional(),
    tags: z.array(nonBlankString.max(128)).max(50).optional(),
    notes: z.string().max(4000).optional(),
    skipResolve: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.literal('online.asset.read.request'),
    libraryId: identifierSchema,
    assetId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('online.asset.update.request'),
    libraryId: identifierSchema,
    assetId: identifierSchema,
    url: nonBlankString.max(4096).optional(),
    title: nonBlankString.max(512).optional(),
    description: z.string().max(4000).nullable().optional(),
    coverUrl: nonBlankString.max(4096).nullable().optional(),
    streamUrl: nonBlankString.max(4096).nullable().optional(),
    embedUrl: nonBlankString.max(4096).nullable().optional(),
  }),
  z.strictObject({
    type: z.literal('online.asset.refresh.request'),
    libraryId: identifierSchema,
    assetId: identifierSchema,
    refreshCover: z.boolean().optional(),
  }),
  z.strictObject({
    type: z.literal('online.asset.download-video.request'),
    libraryId: identifierSchema,
    assetId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('online.asset.save-frame.request'),
    libraryId: identifierSchema,
    assetId: identifierSchema,
    imageBase64: nonBlankString.max(12_000_000),
    mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp']).optional(),
    timestampMs: z.number().int().nonnegative().optional(),
  }),
  z.strictObject({
    type: z.literal('online.asset.set-cover.request'),
    libraryId: identifierSchema,
    assetId: identifierSchema,
    imageBase64: nonBlankString.max(12_000_000).optional(),
    webContentsId: z.number().int().positive().optional(),
    mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp']).optional(),
  }),
  z.strictObject({
    type: z.literal('asset.custom-cover.set.request'),
    libraryId: identifierSchema,
    assetId: identifierSchema,
    coverAssetId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('asset.custom-cover.set-from-dialog.request'),
    libraryId: identifierSchema,
    assetId: identifierSchema,
  }),
  z.strictObject({
    type: z.literal('asset.custom-cover.clear.request'),
    libraryId: identifierSchema,
    assetId: identifierSchema,
  }),
]);

export type RendererRequest = z.infer<typeof rendererRequestSchema>;

export function parseRendererRequest(input: unknown): RendererRequest {
  return rendererRequestSchema.parse(input);
}
