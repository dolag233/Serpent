export {};

declare global {
  interface SerpentSpriteSheetMetadata {
    readonly rows: number;
    readonly cols: number;
    readonly frameCount: number;
    readonly fps: number;
  }

  interface SerpentImageSequenceSummary {
    readonly sequenceId: string;
    readonly fps: number;
    readonly frameCount: number;
  }

  interface SerpentScriptAsset {
    readonly id: string;
    readonly name: string;
    /** Stable file-content revision; metadata edits do not change it. */
    readonly currentRevisionId: string;
    readonly rating: number;
    readonly favorite: boolean;
    readonly locationKind: 'managed' | 'linked';
    readonly folderId: string | null;
    readonly mimeType: string | null;
    readonly mediaType: string | null;
    readonly byteSize: number;
    readonly relativeFilePath: string;
    readonly width: number | null;
    readonly height: number | null;
    readonly durationMs: number | null;
    readonly modifiedAt: string | null;
    readonly availability: 'available' | 'missing';
    readonly sequence: SerpentImageSequenceSummary | null;
    readonly spriteSheet: SerpentSpriteSheetMetadata | null;
  }

  interface SerpentScriptAssetSearchPage {
    readonly items: readonly SerpentScriptAsset[];
    readonly total: number;
    readonly offset: number;
    readonly limit: number;
    readonly hasMore: boolean;
    readonly snippets?: readonly { readonly assetId: string; readonly text: string }[];
  }

  interface SerpentScoredAssetPage {
    readonly items: readonly { readonly asset: SerpentScriptAsset; readonly score: number; readonly rank: number }[];
    readonly total: number;
    readonly offset: number;
    readonly limit: number;
    readonly hasMore: boolean;
    readonly modelId?: string | null;
    readonly mode?: 'semantic' | 'hybrid';
  }

  interface SerpentRatingUpdateResult {
    readonly updatedCount: number;
    readonly skipped: readonly { readonly assetId: string; readonly reason: string }[];
  }

  interface SerpentScriptAssetMetadata {
    readonly assetId: string;
    readonly description: string | null;
    readonly rating: number;
    readonly favorite: boolean;
    readonly tags: readonly { readonly id: string; readonly name: string; readonly source: 'user' | 'ai' }[];
    readonly automaticPalette: readonly { readonly hex: string; readonly ratio: number }[];
    readonly sourcePageUrl: string | null;
    readonly author: string | null;
    readonly spriteSheet?: SerpentSpriteSheetMetadata | null;
    /** Optimistic-concurrency token for the metadata row, not a file revision. */
    readonly entityVersion: number;
    readonly updatedAt: string;
  }

  interface SerpentAiContent {
    readonly assetId: string;
    readonly description: string | null;
    readonly tags: readonly string[];
    readonly rating: number | null;
    readonly modelVersion: string | null;
  }

  interface SerpentRecentPalette {
    readonly days: number;
    readonly assetCount: number;
    readonly paletteAssetCount: number;
    readonly colors: readonly { readonly hex: string; readonly weight: number; readonly assetCount: number }[];
  }

  interface SerpentEntityAppearance {
    readonly icon?: string | null;
    readonly color?: string | null;
  }

  interface SerpentScriptFolder {
    readonly id: string;
    readonly parentId: string | null;
    readonly name: string;
    readonly appearance?: SerpentEntityAppearance | null;
  }

  interface SerpentScriptFolderPage {
    readonly items: readonly SerpentScriptFolder[];
    readonly total: number;
    readonly offset: number;
    readonly limit: number;
    readonly hasMore: boolean;
  }

  interface SerpentScriptLibrary {
    readonly id: string;
    readonly displayName: string;
  }

  interface SerpentDryRunPlan {
    readonly targetCount: number;
    readonly executableCount: number;
    readonly blockedCount: number;
    readonly conflictCount: number;
  }

  interface SerpentScriptImportResult {
    readonly status: 'conflicts' | 'completed' | 'dry-run';
    readonly dryRun?: boolean;
    readonly historyEntryId?: string;
    readonly plan?: { readonly importId?: string; readonly fileCount?: number; readonly totalBytes?: number; readonly suspectedDuplicateCount?: number; readonly libraryDuplicateCount?: number; readonly nameConflictCount?: number; readonly targetCount?: number; readonly executableCount?: number; readonly blockedCount?: number; readonly conflictCount?: number };
    readonly completion?: { readonly importedCount: number; readonly fileCount: number; readonly assetCount: number; readonly skippedCount: number; readonly replacedCount: number; readonly assets: readonly SerpentScriptAsset[] };
  }

  interface SerpentScriptTag {
    readonly id: string;
    readonly name: string;
    readonly assetCount: number;
  }

  interface SerpentScriptTagPage {
    readonly items: readonly SerpentScriptTag[];
    readonly total: number;
    readonly offset: number;
    readonly limit: number;
    readonly hasMore: boolean;
  }

  interface SerpentTagMutationResult {
    readonly assignedCount?: number;
    readonly removedCount?: number;
    readonly skipped: readonly { readonly assetId: string; readonly reason: string }[];
  }

  interface SerpentScriptCollection {
    readonly id: string;
    readonly parentId: string | null;
    readonly name: string;
    readonly description: string | null;
    readonly assetCount: number;
    readonly childCollectionCount: number;
    readonly appearance?: SerpentEntityAppearance | null;
  }

  interface SerpentScriptSmartCollection {
    readonly id: string;
    readonly name: string;
    readonly queryDefinition: string;
    readonly assetCount: number;
  }

  interface SerpentScriptLinkedFolder {
    readonly id: string;
    readonly name: string;
    readonly status: 'available' | 'offline';
    readonly assetCount: number;
  }

  interface SerpentScriptExtractedMetadata {
    readonly assetId: string;
    readonly status: 'ready' | 'pending' | 'failed' | 'missing';
    readonly metadata: unknown;
    readonly errorCode: string | null;
  }

  interface DesktopUserStateTab {
    readonly tabId: string;
    readonly title: string;
    readonly pinned: boolean;
    readonly active: boolean;
    readonly libraryId: string | null;
    readonly view: string;
    readonly folderId?: string | null;
    readonly collectionId?: string | null;
    readonly smartCollectionId?: string | null;
  }

  interface DesktopUserState {
    readonly hasOpenLibrary: boolean;
    readonly libraryId: string | null;
    readonly libraryName: string | null;
    readonly view: string;
    readonly activeFolder: { readonly id: string; readonly name: string; readonly locationKind: string } | null;
    readonly activeCollection: { readonly id: string; readonly name: string; readonly kind: string } | null;
    readonly searchQuery: string | null;
    readonly includeSubfolders: boolean;
    readonly showIgnored: boolean;
    readonly selectedAssetIds: readonly string[];
    readonly selectedAssets: readonly { readonly assetId: string; readonly displayName: string; readonly mediaKind: string; readonly locationKind: string; readonly folderId: string | null; readonly rating: number; readonly favorite: boolean; readonly mimeType: string | null; readonly width: number | null; readonly height: number | null; readonly byteSize: number }[];
    readonly selectedFolderIds: readonly string[];
    readonly viewer: { readonly open: boolean; readonly asset: DesktopUserState['selectedAssets'][number] | null };
    readonly updatedAt: string;
    readonly tabs?: readonly DesktopUserStateTab[];
    readonly filters?: readonly Record<string, unknown>[];
    readonly sort?: { readonly field: string; readonly direction: string } | null;
    readonly layout?: { readonly mode: string; readonly cardSize?: number; readonly showSubfolders?: boolean };
    readonly totalSelectedCount?: number;
  }

  interface DesktopUserSelection {
    readonly hasOpenLibrary: boolean;
    readonly libraryId: string | null;
    readonly libraryName: string | null;
    readonly selectedCount: number;
    readonly selectedAssetIds: readonly string[];
    readonly selectedAssets: DesktopUserState['selectedAssets'];
    readonly selectedFolderIds: readonly string[];
    readonly viewerOpen: boolean;
    readonly viewedAsset: DesktopUserState['selectedAssets'][number] | null;
    readonly activeScope: { readonly view: string; readonly activeFolder: DesktopUserState['activeFolder']; readonly activeCollection: DesktopUserState['activeCollection']; readonly searchQuery: string | null };
    readonly updatedAt: string;
    readonly offset?: number;
    readonly limit?: number;
    readonly hasMore?: boolean;
  }

  interface SerpentDerivativeImage {
    readonly assetId: string;
    readonly kind: 'thumbnail' | 'preview' | 'video_poster' | 'contact_sheet';
    readonly mimeType: 'image/webp' | 'image/jpeg' | 'image/png';
    readonly width: number;
    readonly height: number;
    readonly byteLength: number;
    readonly dataBase64: string;
  }

  interface SerpentAiJobsApi {
    status(input?: { jobIds?: readonly string[]; limit?: number; offset?: number }): Promise<unknown>;
    enqueue(input?: { assetIds?: readonly string[]; folderId?: string; resumePaused?: boolean; forceExisting?: boolean }): Promise<{ readonly enqueued: number; readonly jobIds: readonly string[]; readonly alreadyPendingJobIds: readonly string[]; readonly skippedAssetIds: readonly string[] }>;
    pause(input?: { jobIds?: readonly string[] }): Promise<{ readonly pausedCount: number }>;
    resume(input?: { jobIds?: readonly string[] }): Promise<{ readonly resumedCount: number }>;
    cancel(input?: { jobIds?: readonly string[] }): Promise<{ readonly cancelledCount: number }>;
    retry(input: readonly string[] | { jobIds: readonly string[] }): Promise<{ readonly retriedCount: number }>;
  }

  interface SerpentMediaJobsApi {
    list(input?: { limit?: number; offset?: number }): Promise<unknown>;
    pause(input?: { jobIds?: readonly string[] }): Promise<{ readonly pausedCount: number }>;
    resume(input?: { jobIds?: readonly string[] }): Promise<{ readonly resumedCount: number }>;
    cancel(input?: { jobIds?: readonly string[] }): Promise<{ readonly cancelledCount: number }>;
    retry(input: readonly string[] | { jobIds: readonly string[] }): Promise<{ readonly retriedCount: number }>;
    retryArtifact(assetIdOrInput: string | { assetId: string; kind?: 'thumbnail' | 'webm_proxy' | 'audio_proxy' }, kind?: 'thumbnail' | 'webm_proxy' | 'audio_proxy'): Promise<{ readonly assetId: string; readonly kind: string; readonly queued: true }>;
  }

  interface SerpentSemanticIndexApi {
    status(): Promise<unknown>;
    pause(): Promise<unknown>;
    rebuild(): Promise<unknown>;
  }

  interface SerpentAutomationApi {
    readonly library: {
      inspect(): Promise<SerpentScriptLibrary>;
      changeSequence(): Promise<{ readonly changeSequence: number }>;
      recoveryReport(): Promise<unknown>;
      navigationSummary(input?: { showIgnored?: boolean; includeTrashedFolders?: boolean }): Promise<unknown>;
      cancelExport(exportIdOrInput?: string | { exportId?: string }): Promise<unknown>;
      create(input: { displayName: string; selectedParentPath: string; idempotencyKey?: string }): Promise<{ readonly libraryId: string; readonly displayName: string }>;
    };
    readonly history: {
      status(): Promise<unknown>;
      undo(input?: { expectedHistoryEntryId?: string }): Promise<unknown>;
      redo(input?: { expectedHistoryEntryId?: string }): Promise<unknown>;
    };
    readonly files: {
      import(input: { sourceKind: 'files' | 'folder'; sourcePaths: readonly string[]; targetFolderId?: string; imageSequenceFps?: number; expandImageSequences?: boolean; createImageSequence?: boolean; dryRun?: boolean; idempotencyKey?: string }): Promise<SerpentScriptImportResult>;
    };
    readonly folders: {
      list(input?: { showIgnored?: boolean; limit?: number; offset?: number }): Promise<SerpentScriptFolderPage>;
      create(name: string, parentFolderId?: string | null): Promise<SerpentScriptFolder>;
      rename(folderId: string, newName: string): Promise<SerpentScriptFolder>;
      move(folderIdOrIds: string | readonly string[], targetParentFolderId: string | null): Promise<unknown>;
      deleteEmpty(folderIdOrIds: string | readonly string[]): Promise<unknown>;
      findDuplicates(input?: { folderId?: string | null; recursive?: boolean; showIgnored?: boolean; limit?: number; offset?: number }): Promise<unknown>;
      trash(folderId: string): Promise<unknown>;
      listTrashed(input?: { limit?: number; offset?: number }): Promise<unknown>;
      restoreTrashed(tombstoneId: string, options?: { conflictStrategy?: 'error' | 'keep-both' }): Promise<unknown>;
      clone(folderId: string): Promise<unknown>;
      setCoverAsset(folderIdOrIds: string | readonly string[], assetId: string): Promise<unknown>;
      clearCover(folderIdOrIds: string | readonly string[]): Promise<unknown>;
    };
    readonly ignore: {
      list(input?: { limit?: number; offset?: number }): Promise<unknown>;
      set(input: { locationKind: 'managed' | 'linked'; linkedFolderId?: string | null; relativePath: string; pathKind: 'asset' | 'folder' | 'extension'; ignored: boolean }): Promise<unknown>;
      getRules(): Promise<{ readonly content: string }>;
      previewRules(content: string | { content: string }): Promise<unknown>;
      setRules(content: string | { content: string }): Promise<{ readonly content: string }>;
    };
    readonly linkedFolders: {
      list(input?: { showIgnored?: boolean; limit?: number; offset?: number }): Promise<{
        readonly items: readonly SerpentScriptLinkedFolder[];
        readonly total: number; readonly offset: number; readonly limit: number; readonly hasMore: boolean;
      }>;
      create(input: { sourceRootPath: string; displayName?: string }): Promise<SerpentScriptLinkedFolder>;
      relink(folderId: string, newRootPath: string): Promise<SerpentScriptLinkedFolder>;
      remove(folderId: string): Promise<unknown>;
      refresh(): Promise<unknown>;
      getRules(folderId: string): Promise<unknown>;
      setRules(folderId: string, rules: readonly unknown[]): Promise<unknown>;
      previewRelinkBatch(input: { candidateParentPath: string; folderIds?: readonly string[] }): Promise<unknown>;
      applyRelinkBatch(input: { previewId?: string; folderIds?: readonly string[]; mappings?: readonly { folderId: string; newRootPath: string }[] }): Promise<unknown>;
    };
    readonly sync: {
      probe(): Promise<unknown>;
      preview(): Promise<unknown>;
      run(input?: { dryRun?: boolean }): Promise<unknown>;
      assetStatus(assetIds?: readonly string[] | { assetIds?: readonly string[] }): Promise<unknown>;
    };
    readonly tags: {
      list(input?: { limit?: number; offset?: number }): Promise<SerpentScriptTagPage>;
      create(name: string): Promise<SerpentScriptTag>;
      rename(tagId: string, newName: string): Promise<SerpentScriptTag>;
      delete(tagId: string): Promise<unknown>;
      deleteMany(tagIds: readonly string[]): Promise<unknown>;
      merge(sourceTagIds: readonly string[] | { sourceTagIds: readonly string[]; name: string }, name?: string): Promise<SerpentScriptTag>;
      cooccurrence(input?: { minWeight?: number; maxNodes?: number; maxEdges?: number }): Promise<unknown>;
      assign(assetIds: readonly string[], tagIds: readonly string[]): Promise<SerpentTagMutationResult>;
      remove(assetIds: readonly string[], tagIds: readonly string[], options?: { layer?: 'user' | 'ai' | 'all' }): Promise<SerpentTagMutationResult>;
    };
    readonly appearance: {
      set(input: { entityKind: 'managed-folder' | 'collection'; entityId: string; appearance: SerpentEntityAppearance | null }): Promise<unknown>;
    };
    readonly collections: {
      list(input?: { limit?: number; offset?: number }): Promise<{
        readonly items: readonly SerpentScriptCollection[];
        readonly total: number; readonly offset: number; readonly limit: number; readonly hasMore: boolean;
      }>;
      create(name: string, parentId?: string | null): Promise<{ readonly id: string; readonly parentId: string | null; readonly name: string; readonly assetCount: number }>;
      update(input: { collectionId: string; name?: string; parentId?: string | null; description?: string | null; coverAssetId?: string | null }): Promise<unknown>;
      reorder(input: { orderedCollectionIds: readonly string[] }): Promise<unknown>;
      delete(collectionId: string): Promise<unknown>;
      getMemberships(assetIds: readonly string[], input?: { limit?: number; offset?: number }): Promise<{
        readonly items: readonly { readonly assetId: string; readonly collectionId: string }[];
        readonly total: number; readonly offset: number; readonly limit: number; readonly hasMore: boolean;
      }>;
      addAssets(collectionId: string, assetIds: readonly string[]): Promise<{ readonly collectionId: string }>;
      removeAssets(collectionId: string, assetIds: readonly string[]): Promise<{ readonly collectionId: string }>;
      reorderAssets(collectionId: string, orderedAssetIds: readonly string[]): Promise<unknown>;
      listAssets(collectionId: string, options?: { recursive?: boolean; limit?: number; offset?: number }): Promise<SerpentScriptAssetSearchPage>;
    };
    readonly smartCollections: {
      list(input?: { limit?: number; offset?: number }): Promise<{
        readonly items: readonly SerpentScriptSmartCollection[];
        readonly total: number; readonly offset: number; readonly limit: number; readonly hasMore: boolean;
      }>;
      create(input: { name: string; queryDefinitionJson: string }): Promise<unknown>;
      update(input: { collectionId: string; name?: string; queryDefinitionJson?: string; position?: number }): Promise<unknown>;
      delete(collectionId: string): Promise<unknown>;
      execute(collectionId: string, options?: { limit?: number; offset?: number }): Promise<SerpentScriptAssetSearchPage>;
    };
    readonly aiJobs: SerpentAiJobsApi;
    readonly mediaJobs: SerpentMediaJobsApi;
    readonly semanticIndex: SerpentSemanticIndexApi;
    readonly jobs: {
      readonly media: SerpentMediaJobsApi;
      readonly ai: SerpentAiJobsApi;
      readonly semantic: SerpentSemanticIndexApi;
    };
    readonly models: {
      resolveCompanions(assetId: string): Promise<unknown>;
      convertFbx(assetId: string): Promise<unknown>;
      getMaterials(assetId: string): Promise<unknown>;
      setMaterials(input: { assetId: string; materialName: string; patch: Record<string, unknown>; regenerateThumbnail?: boolean }): Promise<unknown>;
      resetMaterials(assetId: string, options?: { materialName?: string; regenerateThumbnail?: boolean }): Promise<unknown>;
    };
    readonly online: {
      create(input: { url: string; title?: string; targetFolderId?: string | null; description?: string; tags?: readonly string[] }): Promise<unknown>;
      read(assetId: string): Promise<unknown>;
      update(input: { assetId: string; url?: string; title?: string; notes?: string }): Promise<unknown>;
      refresh(assetId: string): Promise<unknown>;
      downloadVideo(assetId: string, options?: { targetFolderId?: string | null }): Promise<unknown>;
      saveFrame(input: { assetId: string; dataBase64?: string; timestampMs?: number; targetFolderId?: string | null }): Promise<unknown>;
    };
    readonly assets: {
      search(input: { query: string | null; filters?: readonly Record<string, unknown>[]; scope?: Record<string, unknown>; sort?: Record<string, unknown>; showIgnored?: boolean; limit?: number; offset?: number }): Promise<SerpentScriptAssetSearchPage>;
      list(input?: { folderId?: string; recursive?: boolean; assetIds?: readonly string[]; showIgnored?: boolean; limit?: number; offset?: number }): Promise<SerpentScriptAssetSearchPage>;
      semanticSearch(input: string | { query: string; mode?: 'semantic' | 'hybrid'; scope?: Record<string, unknown> | null; filters?: readonly Record<string, unknown>[] | null; topK?: number; minScore?: number; limit?: number; offset?: number }): Promise<SerpentScoredAssetPage>;
      findSimilar(assetIdOrInput: string | { assetId: string; scope?: Record<string, unknown> | null; filters?: readonly Record<string, unknown>[] | null; topK?: number; minScore?: number; limit?: number; offset?: number }, options?: Record<string, unknown>): Promise<SerpentScoredAssetPage>;
      readDerivative(assetIdOrInput: string | { assetId: string; kind?: 'thumbnail' | 'preview' | 'video_poster' | 'contact_sheet'; maxEdgePx?: number; format?: 'webp' | 'jpeg' | 'png'; quality?: number; exrPlane?: string; colorSpace?: string; generateIfMissing?: boolean }, options?: Record<string, unknown>): Promise<SerpentDerivativeImage>;
      getMetadata(assetId: string): Promise<SerpentScriptAssetMetadata>;
      setMetadata(input: { assetId: string; expectedVersion: number; description?: string | null; rating?: 0 | 1 | 2 | 3 | 4 | 5; favorite?: boolean; sourcePageUrl?: string | null; author?: string | null; spriteSheet?: SerpentSpriteSheetMetadata | null }): Promise<SerpentScriptAssetMetadata>;
      setMetadataMany(items: readonly { assetId: string; expectedVersion: number; description?: string | null; rating?: 0 | 1 | 2 | 3 | 4 | 5; favorite?: boolean; sourcePageUrl?: string | null; author?: string | null; spriteSheet?: SerpentSpriteSheetMetadata | null }[]): Promise<unknown>;
      getAiContent(assetId: string): Promise<SerpentAiContent>;
      setAiContent(input: { assetId: string; description?: string | null; tags?: readonly string[]; rating?: 1 | 2 | 3 | 4 | 5 | null; modelVersion?: string }): Promise<SerpentAiContent>;
      clearAiContent(input: readonly string[] | { assetIds?: readonly string[]; folderId?: string; fields?: readonly ('description' | 'rating' | 'tags')[] }): Promise<{ readonly clearedCount: number; readonly affectedAssetIds: readonly string[] }>;
      getExtractedMetadata(assetId: string): Promise<SerpentScriptExtractedMetadata>;
      getExtractedMetadataMany(assetIds: readonly string[]): Promise<{ readonly items: readonly SerpentScriptExtractedMetadata[] }>;
      setColorSpace(assetId: string, colorSpaceOverride: string | null): Promise<{ readonly assetId: string; readonly colorSpaceOverride: string | null }>;
      listSequenceFrames(assetId: string, options?: { offset?: number; limit?: number }): Promise<unknown>;
      createSequence(assetIds: readonly string[], fps?: number): Promise<unknown>;
      dissolveSequence(sequenceId: string): Promise<unknown>;
      dissolveSequenceBatch(sequenceIds: readonly string[]): Promise<unknown>;
      setSequenceFps(sequenceId: string, fps: number): Promise<unknown>;
      readText(assetId: string): Promise<{ readonly assetId: string; readonly content: string; readonly encoding: string; readonly byteLength: number; readonly mtimeMs?: number }>;
      saveText(input: { assetId: string; content: string; expectedRevisionId?: string; expectedMtimeMs?: number }): Promise<unknown>;
      listZipEntries(assetId: string): Promise<unknown>;
      readZipEntry(assetId: string, index: number): Promise<unknown>;
      importFromUrl(url: string, options?: { targetFolderId?: string | null; title?: string; sourcePageUrl?: string; description?: string; tags?: readonly string[] }): Promise<unknown>;
      setRating(assetIds: readonly string[], rating: 0 | 1 | 2 | 3 | 4 | 5): Promise<SerpentRatingUpdateResult>;
      copyFilePaths(assetIds: readonly string[]): Promise<{ readonly copiedCount: number }>;
      moveToTrash(assetIds: readonly string[]): Promise<{ readonly trashedCount: number; readonly operationId: string }>;
      copy(assetIds: readonly string[], targetFolderId: string | null, options?: { conflictStrategy?: 'keep-both' | 'replace' | 'skip'; dryRun?: boolean }): Promise<unknown>;
      refresh(): Promise<unknown>;
      readContent(assetId: string, options?: { readonly maxBytes?: number; readonly offsetBytes?: number }): Promise<{ readonly assetId: string; readonly revisionId: string; readonly byteSize: number; readonly dataBase64: string; readonly truncated: boolean; readonly mimeType: string | null }>;
      replaceContent(assetId: string, dataBase64: string, options?: { readonly expectedRevisionId?: string; readonly mimeHint?: string; readonly newFileName?: string }): Promise<{ readonly assetId: string; readonly revisionId: string; readonly byteSize: number }>;
      stageContent(assetId: string, dataBase64: string, options?: { readonly stagingToken?: string; readonly complete?: boolean }): Promise<{ readonly assetId: string; readonly stagingToken: string; readonly byteSize: number; readonly complete: boolean }>;
      replaceContentBatch(items: readonly ({ readonly assetId: string; readonly dataBase64: string; readonly expectedRevisionId: string; readonly newFileName?: string } | { readonly assetId: string; readonly stagingToken: string; readonly expectedRevisionId: string; readonly newFileName?: string })[]): Promise<{ readonly operationId: string; readonly items: readonly { readonly assetId: string; readonly revisionId: string; readonly byteSize: number }[] }>;
      moveToFolder(assetIds: readonly string[], targetFolderId: string | null, options?: { readonly conflictStrategy?: 'keep-both' | 'replace' | 'skip'; readonly dryRun?: boolean }): Promise<{ readonly movedCount?: number; readonly skippedCount?: number; readonly operationId?: string | null; readonly dryRun?: boolean; readonly plan?: SerpentDryRunPlan }>;
      renameFile(assetId: string, newBaseName: string, options?: { readonly fileName?: string }): Promise<{ readonly assetId: string; readonly name: string }>;
      renameFiles(items: readonly { readonly assetId: string; readonly newBaseName: string }[], options?: { readonly dryRun?: boolean }): Promise<{ readonly renamedCount?: number; readonly skipped?: readonly { readonly assetId: string; readonly reason: 'asset_not_found' | 'asset_unavailable' | 'name_conflict' | 'invalid_name' }[]; readonly dryRun?: boolean; readonly plan?: SerpentDryRunPlan }>;
      relink(assetId: string, newAbsolutePath: string): Promise<{ readonly asset: SerpentScriptAssetSearchPage['items'][number]; readonly batchFollowUpRoot: string }>;
      previewRelinkBatch(input: { newRootPath: string }): Promise<unknown>;
      applyRelinkBatch(input: { newRootPath?: string; previewId?: string; keepMetadata?: boolean }): Promise<unknown>;
      previewRestore(assetIds: readonly string[], options?: { targetFolderId?: string | null }): Promise<unknown>;
    };
    readonly trash: {
      list(input?: { limit?: number; offset?: number }): Promise<SerpentScriptAssetSearchPage>;
      previewRestore(assetIds: readonly string[], options?: { targetFolderId?: string | null }): Promise<unknown>;
      restore(assetIds: readonly string[], options?: { readonly targetFolderId?: string | null; readonly conflictStrategy?: 'keep-both' | 'replace' | 'skip' }): Promise<{ readonly restoredCount: number; readonly assets: readonly SerpentScriptAssetSearchPage['items'][number][] }>;
      restoreIfOriginalVacant(assetIds: readonly string[], options?: { readonly dryRun?: boolean }): Promise<unknown>;
    };
    readonly palettes: {
      mostFrequent(input?: { days?: number; limit?: number }): Promise<SerpentRecentPalette>;
    };
    readonly desktop: {
      getState(): Promise<DesktopUserState>;
      getSelection(input?: { offset?: number; limit?: number }): Promise<DesktopUserSelection>;
      navigate(input: { openInNewTab?: boolean; tabId?: string; title?: string; scope?: Record<string, unknown> | null; searchText?: string; filters?: readonly Record<string, unknown>[] | null; sort?: Record<string, unknown> | null }): Promise<unknown>;
      setSelection(input: readonly string[] | { assetIds: readonly string[]; folderIds?: readonly string[]; scrollIntoView?: boolean }): Promise<unknown>;
      openViewer(assetIdOrInput: string | { assetId: string }): Promise<unknown>;
    };
    readonly clipboard: {
      writeAssetImage(assetIdOrInput: string | { assetId: string; source?: 'original' | 'preview' | 'thumbnail'; maxEdgePx?: number }, options?: { source?: 'original' | 'preview' | 'thumbnail'; maxEdgePx?: number }): Promise<{ readonly copied: true; readonly assetId: string; readonly sourceUsed: string; readonly width: number; readonly height: number }>;
    };
    readonly ui: {
      notify(input: { severity: 'info' | 'warning' | 'error'; message: string; mode?: 'toast'; title?: string }): Promise<{ readonly shown: true; readonly mode: 'toast'; readonly severity: 'info' | 'warning' | 'error' }>;
    };
  }

  const serpent: SerpentAutomationApi;
}
