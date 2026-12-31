import type {
  PluginHostCommandId,
} from '../shared/automation-script-api';
import { portableRelativePathSchema } from '../shared/asset-types';
import { pluginTargetLibraryIdSchema } from '../plugins/plugin-commands';
import {
  isPluginWidgetDialogInput,
  runPluginWidgetDialog,
  type PluginWidgetDialogAdapters,
} from '../plugins/plugin-widget-toolkit';
import type { PluginWidgetEvent } from '../shared/plugin-widget-ir';

export type SerpentGuestCommandDefinition = {
  readonly path: `${string}.${string}`;
  readonly commandId: PluginHostCommandId;
  readonly buildInput: (...args: unknown[]) => unknown;
  readonly projectResult?: (value: unknown) => unknown;
};

export type SerpentGuestApiAdapters = {
  executeCommand: (
    commandId: PluginHostCommandId,
    input: unknown,
    options?: {
      causeChain?: readonly string[];
      /** Scope hint consumed by the Host adapter; not part of command input. */
      targetLibraryId?: string;
    },
  ) => Promise<unknown>;
  widgetDialog?: {
    createSessionId?(): string;
    nextEvent(sessionId: string): Promise<PluginWidgetEvent | null>;
    close(sessionId: string): void;
  };
};

export type SerpentGuestCommandNamespace = Record<string, (...args: unknown[]) => Promise<unknown>>;
export type SerpentGuestCommandApi = Record<string, SerpentGuestCommandNamespace>;
export type SerpentGuestApi = SerpentGuestCommandApi & {
  /** Create an immutable command API scoped to one already-open library. */
  forLibrary(libraryId: string): SerpentGuestCommandApi;
};

function projectGuestRelativeFilePath(value: unknown): string {
  if (typeof value !== 'string') return '';
  return portableRelativePathSchema.safeParse(value).success ? value : '';
}

export function projectSerpentGuestAssetSummary(item: unknown): unknown {
  if (!item || typeof item !== 'object' || typeof (item as { assetId?: unknown }).assetId !== 'string') {
    return item;
  }
  const asset = item as Record<string, unknown> & { assetId: string };
  return {
    id: asset.assetId,
    name: typeof asset.displayName === 'string' ? asset.displayName : asset.assetId,
    rating: typeof asset.rating === 'number' ? asset.rating : 0,
    favorite: asset.favorite === true,
    locationKind: asset.locationKind === 'linked' ? 'linked' : 'managed',
    folderId: typeof asset.managedFolderId === 'string' ? asset.managedFolderId : null,
    currentRevisionId: typeof asset.currentRevisionId === 'string' ? asset.currentRevisionId : '',
    mimeType: typeof asset.mimeType === 'string' ? asset.mimeType : null,
    mediaType: typeof asset.mediaType === 'string' ? asset.mediaType : null,
    byteSize: typeof asset.byteSize === 'number' && Number.isFinite(asset.byteSize) ? asset.byteSize : 0,
    relativeFilePath: projectGuestRelativeFilePath(asset.relativeFilePath),
    ...('width' in asset ? { width: typeof asset.width === 'number' && Number.isFinite(asset.width) ? asset.width : null } : {}),
    ...('height' in asset ? { height: typeof asset.height === 'number' && Number.isFinite(asset.height) ? asset.height : null } : {}),
    ...('durationMs' in asset ? { durationMs: typeof asset.durationMs === 'number' && Number.isFinite(asset.durationMs) ? asset.durationMs : null } : {}),
    ...('modifiedAt' in asset ? { modifiedAt: typeof asset.modifiedAt === 'string' ? asset.modifiedAt : null } : {}),
    ...('availability' in asset ? { availability: asset.availability === 'missing' ? 'missing' : 'available' } : {}),
    ...('sequence' in asset ? { sequence: asset.sequence !== undefined && asset.sequence !== null && typeof asset.sequence === 'object' ? asset.sequence : null } : {}),
    ...('spriteSheet' in asset ? { spriteSheet: asset.spriteSheet !== undefined && asset.spriteSheet !== null && typeof asset.spriteSheet === 'object' ? asset.spriteSheet : null } : {}),
  };
}

export function projectSerpentGuestAssetPageResult(value: unknown): unknown {
  if (!value || typeof value !== 'object' || !Array.isArray((value as { items?: unknown }).items)) {
    return value;
  }
  const page = value as {
    items: unknown[];
    total?: unknown;
    offset?: unknown;
    limit?: unknown;
    hasMore?: unknown;
    snippets?: unknown;
    orderedIds?: unknown;
  };
  return {
    items: page.items.map(projectSerpentGuestAssetSummary),
    total: typeof page.total === 'number' ? page.total : page.items.length,
    offset: typeof page.offset === 'number' ? page.offset : 0,
    limit: typeof page.limit === 'number' ? page.limit : page.items.length,
    hasMore: page.hasMore === true,
    ...(Array.isArray(page.orderedIds) ? { orderedIds: page.orderedIds } : {}),
    ...(Array.isArray(page.snippets) ? { snippets: page.snippets } : {}),
  };
}

export function projectSerpentGuestScoredAssetPageResult(value: unknown): unknown {
  if (!value || typeof value !== 'object' || !Array.isArray((value as { items?: unknown }).items)) {
    return value;
  }
  const record = value as Record<string, unknown> & { items: unknown[] };
  return {
    ...record,
    items: record.items.map((entry) => {
      if (!entry || typeof entry !== 'object' || !('asset' in entry)) return entry;
      const scored = entry as Record<string, unknown>;
      return {
        ...scored,
        asset: projectSerpentGuestAssetSummary(scored.asset),
      };
    }),
  };
}

export function projectSerpentGuestLibraryInspectResult(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value;
  const library = value as Record<string, unknown>;
  if (typeof library.libraryId !== 'string') return value;
  return {
    id: library.libraryId,
    displayName: typeof library.displayName === 'string' ? library.displayName : library.libraryId,
  };
}

/** Folder paths are intentionally reduced to id/name relationships for guests. */
export function projectSerpentGuestFolderPageResult(value: unknown): unknown {
  if (!value || typeof value !== 'object' || !Array.isArray((value as { items?: unknown }).items)) {
    return value;
  }
  const page = value as {
    items: unknown[];
    total?: unknown;
    offset?: unknown;
    limit?: unknown;
    hasMore?: unknown;
  };
  return {
    items: page.items.map((item) => {
      if (!item || typeof item !== 'object' || typeof (item as { folderId?: unknown }).folderId !== 'string') {
        return item;
      }
      const folder = item as Record<string, unknown> & { folderId: string };
      return {
        id: folder.folderId,
        parentId: typeof folder.parentFolderId === 'string' ? folder.parentFolderId : null,
        name: typeof folder.name === 'string' ? folder.name : folder.folderId,
        ...(folder.appearance === undefined ? {} : { appearance: folder.appearance }),
      };
    }),
    total: typeof page.total === 'number' ? page.total : page.items.length,
    offset: typeof page.offset === 'number' ? page.offset : 0,
    limit: typeof page.limit === 'number' ? page.limit : page.items.length,
    hasMore: page.hasMore === true,
  };
}

export function projectSerpentGuestFolderSummary(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value;
  const folder = value as Record<string, unknown>;
  if (typeof folder.id === 'string') {
    return {
      id: folder.id,
      parentId: typeof folder.parentId === 'string' ? folder.parentId : null,
      name: typeof folder.name === 'string' ? folder.name : folder.id,
    };
  }
  if (typeof folder.folderId !== 'string') return value;
  return {
    id: folder.folderId,
    parentId: typeof folder.parentFolderId === 'string' ? folder.parentFolderId : null,
    name: typeof folder.name === 'string' ? folder.name : folder.folderId,
  };
}

export function projectSerpentGuestTagPageResult(value: unknown): unknown {
  if (!value || typeof value !== 'object' || !Array.isArray((value as { items?: unknown }).items)) {
    return value;
  }
  const page = value as {
    items: unknown[];
    total?: unknown;
    offset?: unknown;
    limit?: unknown;
    hasMore?: unknown;
  };
  return {
    items: page.items.map((item) => {
      if (!item || typeof item !== 'object') return item;
      const tag = item as Record<string, unknown>;
      if (typeof tag.id === 'string') {
        return {
          id: tag.id,
          name: typeof tag.name === 'string' ? tag.name : tag.id,
          assetCount: typeof tag.assetCount === 'number' ? tag.assetCount : 0,
        };
      }
      if (typeof tag.tagId !== 'string') return item;
      return {
        id: tag.tagId,
        name: typeof tag.name === 'string' ? tag.name : tag.tagId,
        assetCount: typeof tag.assetCount === 'number' ? tag.assetCount : 0,
      };
    }),
    total: typeof page.total === 'number' ? page.total : page.items.length,
    offset: typeof page.offset === 'number' ? page.offset : 0,
    limit: typeof page.limit === 'number' ? page.limit : page.items.length,
    hasMore: page.hasMore === true,
  };
}

export function projectSerpentGuestCollectionPageResult(value: unknown): unknown {
  if (!value || typeof value !== 'object' || !Array.isArray((value as { items?: unknown }).items)) {
    return value;
  }
  const page = value as {
    items: unknown[];
    total?: unknown;
    offset?: unknown;
    limit?: unknown;
    hasMore?: unknown;
  };
  return {
    items: page.items.map((item) => {
      if (!item || typeof item !== 'object' || typeof (item as { collectionId?: unknown }).collectionId !== 'string') {
        return item;
      }
      const collection = item as Record<string, unknown> & { collectionId: string };
      return {
        id: collection.collectionId,
        parentId: typeof collection.parentId === 'string' ? collection.parentId : null,
        name: typeof collection.name === 'string' ? collection.name : collection.collectionId,
        description: typeof collection.description === 'string' ? collection.description : null,
        assetCount: typeof collection.assetCount === 'number' ? collection.assetCount : 0,
        childCollectionCount: typeof collection.childCollectionCount === 'number'
          ? collection.childCollectionCount
          : 0,
        ...(collection.appearance === undefined ? {} : { appearance: collection.appearance }),
      };
    }),
    total: typeof page.total === 'number' ? page.total : page.items.length,
    offset: typeof page.offset === 'number' ? page.offset : 0,
    limit: typeof page.limit === 'number' ? page.limit : page.items.length,
    hasMore: page.hasMore === true,
  };
}

export function projectSerpentGuestSmartCollectionPageResult(value: unknown): unknown {
  if (!value || typeof value !== 'object' || !Array.isArray((value as { items?: unknown }).items)) {
    return value;
  }
  const page = value as {
    items: unknown[];
    total?: unknown;
    offset?: unknown;
    limit?: unknown;
    hasMore?: unknown;
  };
  return {
    items: page.items.map((item) => {
      if (!item || typeof item !== 'object' || typeof (item as { collectionId?: unknown }).collectionId !== 'string') {
        return item;
      }
      const collection = item as Record<string, unknown> & { collectionId: string };
      return {
        id: collection.collectionId,
        name: typeof collection.name === 'string' ? collection.name : collection.collectionId,
        queryDefinition: typeof collection.queryDefinition === 'string' ? collection.queryDefinition : '',
        assetCount: typeof collection.assetCount === 'number' ? collection.assetCount : 0,
      };
    }),
    total: typeof page.total === 'number' ? page.total : page.items.length,
    offset: typeof page.offset === 'number' ? page.offset : 0,
    limit: typeof page.limit === 'number' ? page.limit : page.items.length,
    hasMore: page.hasMore === true,
  };
}

/** Linked folder absoluteRootPath must never reach the guest. */
export function projectSerpentGuestLinkedFolderPageResult(value: unknown): unknown {
  if (!value || typeof value !== 'object' || !Array.isArray((value as { items?: unknown }).items)) {
    return value;
  }
  const page = value as {
    items: unknown[];
    total?: unknown;
    offset?: unknown;
    limit?: unknown;
    hasMore?: unknown;
  };
  return {
    items: page.items.map((item) => {
      if (!item || typeof item !== 'object' || typeof (item as { folderId?: unknown }).folderId !== 'string') {
        return item;
      }
      const folder = item as Record<string, unknown> & { folderId: string };
      return {
        id: folder.folderId,
        name: typeof folder.displayName === 'string' ? folder.displayName : folder.folderId,
        status: folder.status === 'offline' ? 'offline' : 'available',
        assetCount: typeof folder.assetCount === 'number' ? folder.assetCount : 0,
      };
    }),
    total: typeof page.total === 'number' ? page.total : page.items.length,
    offset: typeof page.offset === 'number' ? page.offset : 0,
    limit: typeof page.limit === 'number' ? page.limit : page.items.length,
    hasMore: page.hasMore === true,
  };
}

/**
 * Commands available to BOTH Scripts and Plugins (`allowedSources` includes
 * `'script'` and `'plugin'`).
 */
const sharedGuestCommandDefinitions: readonly SerpentGuestCommandDefinition[] = [
  // ── Assets ───────────────────────────────────────────────────────────────
  {
    path: 'assets.search',
    commandId: 'asset.search',
    buildInput: (input = {}) => input,
    projectResult: projectSerpentGuestAssetPageResult,
  },
  {
    path: 'assets.list',
    commandId: 'asset.list',
    buildInput: (input = {}) => input,
    projectResult: projectSerpentGuestAssetPageResult,
  },
  {
    path: 'assets.semanticSearch',
    commandId: 'asset.semantic-search',
    buildInput: (input) => (typeof input === 'string' ? { query: input } : input),
    projectResult: projectSerpentGuestScoredAssetPageResult,
  },
  {
    path: 'assets.findSimilar',
    commandId: 'asset.find-similar',
    buildInput: (inputOrAssetId, options = {}) => (
      typeof inputOrAssetId === 'string'
        ? { assetId: inputOrAssetId, ...((options && typeof options === 'object') ? options : {}) }
        : inputOrAssetId
    ),
    projectResult: projectSerpentGuestScoredAssetPageResult,
  },
  {
    path: 'assets.readDerivative',
    commandId: 'asset.derivative.read',
    buildInput: (inputOrAssetId, options = {}) => (
      typeof inputOrAssetId === 'string'
        ? { assetId: inputOrAssetId, ...((options && typeof options === 'object') ? options : {}) }
        : inputOrAssetId
    ),
  },
  {
    path: 'assets.getMetadata',
    commandId: 'asset.metadata.get',
    buildInput: (assetId) => (typeof assetId === 'string' ? { assetId } : assetId),
  },
  {
    path: 'assets.setMetadata',
    commandId: 'asset.metadata.set',
    buildInput: (input) => input,
  },
  {
    path: 'assets.setMetadataMany',
    commandId: 'asset.metadata.set-many',
    buildInput: (itemsOrInput) => (Array.isArray(itemsOrInput) ? { items: itemsOrInput } : itemsOrInput),
  },
  {
    path: 'assets.getAiContent',
    commandId: 'asset.ai-content.get',
    buildInput: (assetId) => (typeof assetId === 'string' ? { assetId } : assetId),
  },
  {
    path: 'assets.setAiContent',
    commandId: 'asset.ai-content.set',
    buildInput: (input) => input,
  },
  {
    path: 'assets.clearAiContent',
    commandId: 'asset.ai-content.clear',
    buildInput: (input) => (Array.isArray(input) ? { assetIds: input } : input),
  },
  {
    path: 'assets.getExtractedMetadata',
    commandId: 'asset.extracted-metadata.get',
    buildInput: (assetId) => (typeof assetId === 'string' ? { assetId } : assetId),
  },
  {
    path: 'assets.getExtractedMetadataMany',
    commandId: 'asset.extracted-metadata.get-many',
    buildInput: (assetIdsOrInput) => (
      Array.isArray(assetIdsOrInput) ? { assetIds: assetIdsOrInput } : assetIdsOrInput
    ),
  },
  {
    path: 'assets.setColorSpace',
    commandId: 'asset.color-space.set',
    buildInput: (assetIdOrInput, colorSpaceOverride) => (
      typeof assetIdOrInput === 'string'
        ? { assetId: assetIdOrInput, colorSpaceOverride: colorSpaceOverride ?? null }
        : assetIdOrInput
    ),
  },
  {
    path: 'assets.listSequenceFrames',
    commandId: 'asset.sequence.frames',
    buildInput: (assetIdOrInput, options = {}) => (
      typeof assetIdOrInput === 'string'
        ? { assetId: assetIdOrInput, ...((options && typeof options === 'object') ? options : {}) }
        : assetIdOrInput
    ),
  },
  {
    path: 'assets.createSequence',
    commandId: 'asset.sequence.create',
    buildInput: (assetIdsOrInput, fps) => (
      Array.isArray(assetIdsOrInput)
        ? { assetIds: assetIdsOrInput, ...(fps === undefined ? {} : { fps }) }
        : assetIdsOrInput
    ),
  },
  {
    path: 'assets.dissolveSequence',
    commandId: 'asset.sequence.dissolve',
    buildInput: (sequenceIdOrInput) => (
      typeof sequenceIdOrInput === 'string' ? { sequenceId: sequenceIdOrInput } : sequenceIdOrInput
    ),
  },
  {
    path: 'assets.dissolveSequenceBatch',
    commandId: 'asset.sequence.dissolve-batch',
    buildInput: (sequenceIdsOrInput) => (
      Array.isArray(sequenceIdsOrInput) ? { sequenceIds: sequenceIdsOrInput } : sequenceIdsOrInput
    ),
  },
  {
    path: 'assets.setSequenceFps',
    commandId: 'asset.sequence.set-fps',
    buildInput: (sequenceIdOrInput, fps) => (
      typeof sequenceIdOrInput === 'string'
        ? { sequenceId: sequenceIdOrInput, fps }
        : sequenceIdOrInput
    ),
  },
  {
    path: 'assets.readText',
    commandId: 'asset.text.read',
    buildInput: (assetIdOrInput) => (
      typeof assetIdOrInput === 'string' ? { assetId: assetIdOrInput } : assetIdOrInput
    ),
  },
  {
    path: 'assets.saveText',
    commandId: 'asset.text.save',
    buildInput: (input) => input,
  },
  {
    path: 'assets.listZipEntries',
    commandId: 'asset.zip.list',
    buildInput: (assetIdOrInput) => (
      typeof assetIdOrInput === 'string' ? { assetId: assetIdOrInput } : assetIdOrInput
    ),
  },
  {
    path: 'assets.readZipEntry',
    commandId: 'asset.zip.read-entry',
    buildInput: (assetIdOrInput, index) => (
      typeof assetIdOrInput === 'string' ? { assetId: assetIdOrInput, index } : assetIdOrInput
    ),
  },
  {
    path: 'assets.importFromUrl',
    commandId: 'asset.import-from-url',
    buildInput: (urlOrInput, options = {}) => (
      typeof urlOrInput === 'string'
        ? { url: urlOrInput, ...((options && typeof options === 'object') ? options : {}) }
        : urlOrInput
    ),
  },
  {
    path: 'assets.setRating',
    commandId: 'asset.rating.set',
    buildInput: (assetIds, rating) => ({ assetIds, rating }),
  },
  {
    path: 'assets.copyFilePaths',
    commandId: 'asset.paths.copy',
    buildInput: (assetIds) => ({ assetIds }),
  },
  {
    path: 'assets.moveToTrash',
    commandId: 'asset.trash',
    buildInput: (assetIds) => ({ assetIds }),
  },
  {
    path: 'assets.copy',
    commandId: 'asset.copy',
    buildInput: (assetIdsOrInput, targetFolderId, options = {}) => (
      Array.isArray(assetIdsOrInput)
        ? {
          assetIds: assetIdsOrInput,
          targetFolderId: targetFolderId ?? null,
          ...((options && typeof options === 'object') ? options : {}),
        }
        : assetIdsOrInput
    ),
  },
  {
    path: 'assets.refresh',
    commandId: 'asset.refresh',
    buildInput: (assetIdsOrInput = {}) => (
      Array.isArray(assetIdsOrInput) ? {} : assetIdsOrInput
    ),
  },
  {
    path: 'assets.replaceContent',
    commandId: 'asset.content.replace',
    buildInput: (assetId, dataBase64, options = {}) => ({
      assetId,
      dataBase64,
      ...((options && typeof options === 'object') ? options : {}),
    }),
  },
  {
    path: 'assets.stageContent',
    commandId: 'asset.content.stage',
    buildInput: (assetId, dataBase64, options = {}) => ({
      assetId,
      dataBase64,
      ...((options && typeof options === 'object') ? options : {}),
    }),
  },
  {
    path: 'assets.replaceContentBatch',
    commandId: 'asset.content.replace-batch',
    buildInput: (items) => (Array.isArray(items) ? { items } : items),
  },
  {
    path: 'assets.readContent',
    commandId: 'asset.content.read',
    buildInput: (assetId, options = {}) => ({
      assetId,
      ...((options && typeof options === 'object') ? options : {}),
    }),
  },
  {
    path: 'assets.moveToFolder',
    commandId: 'asset.move',
    buildInput: (assetIds, targetFolderId, options = {}) => ({
      assetIds,
      targetFolderId,
      ...((options && typeof options === 'object') ? options : {}),
    }),
  },
  {
    path: 'assets.renameFile',
    commandId: 'asset.rename-file',
    buildInput: (assetId, newBaseName, options = {}) => {
      const fileName = options && typeof options === 'object'
        && typeof (options as { fileName?: unknown }).fileName === 'string'
        ? (options as { fileName: string }).fileName
        : undefined;
      if (typeof fileName === 'string' && fileName.trim().length > 0) {
        return { assetId, newFileName: fileName };
      }
      return { assetId, newBaseName };
    },
  },
  {
    path: 'assets.renameFiles',
    commandId: 'asset.rename-files',
    buildInput: (items, options = {}) => ({
      items,
      ...((options && typeof options === 'object') ? options : {}),
    }),
  },
  {
    path: 'assets.relink',
    commandId: 'asset.relink',
    buildInput: (assetId, newAbsolutePath) => ({ assetId, newAbsolutePath }),
  },
  {
    path: 'assets.previewRestore',
    commandId: 'asset.restore-preview',
    buildInput: (assetIdsOrInput, options = {}) => (
      Array.isArray(assetIdsOrInput)
        ? { assetIds: assetIdsOrInput, ...((options && typeof options === 'object') ? options : {}) }
        : assetIdsOrInput
    ),
  },
  {
    path: 'assets.setCustomCover',
    commandId: 'asset.cover.set',
    buildInput: (assetIdOrInput, options = {}) => (
      typeof assetIdOrInput === 'string'
        ? { assetId: assetIdOrInput, ...((options && typeof options === 'object') ? options : {}) }
        : assetIdOrInput
    ),
  },
  {
    path: 'assets.clearCustomCover',
    commandId: 'asset.cover.clear',
    buildInput: (assetIdOrInput) => (
      typeof assetIdOrInput === 'string' ? { assetId: assetIdOrInput } : assetIdOrInput
    ),
  },

  // ── 3D Models & PBR Materials ────────────────────────────────────────────
  {
    path: 'models.resolveCompanions',
    commandId: 'model.resolve-companions',
    buildInput: (assetIdOrInput) => (
      typeof assetIdOrInput === 'string' ? { assetId: assetIdOrInput } : assetIdOrInput
    ),
  },
  {
    path: 'models.convertFbx',
    commandId: 'model.convert-fbx',
    buildInput: (assetIdOrInput) => (
      typeof assetIdOrInput === 'string' ? { assetId: assetIdOrInput } : assetIdOrInput
    ),
  },
  {
    path: 'models.getMaterials',
    commandId: 'asset.model-materials.get',
    buildInput: (assetIdOrInput) => (
      typeof assetIdOrInput === 'string' ? { assetId: assetIdOrInput } : assetIdOrInput
    ),
  },
  {
    path: 'models.setMaterials',
    commandId: 'asset.model-materials.set',
    buildInput: (input) => input,
  },
  {
    path: 'models.resetMaterials',
    commandId: 'asset.model-materials.reset',
    buildInput: (assetIdOrInput, options = {}) => (
      typeof assetIdOrInput === 'string'
        ? { assetId: assetIdOrInput, ...((options && typeof options === 'object') ? options : {}) }
        : assetIdOrInput
    ),
  },

  // ── Online Webpage & Video Assets ────────────────────────────────────────
  {
    path: 'online.create',
    commandId: 'online.asset.create',
    buildInput: (input) => input,
  },
  {
    path: 'online.read',
    commandId: 'online.asset.read',
    buildInput: (assetIdOrInput) => (
      typeof assetIdOrInput === 'string' ? { assetId: assetIdOrInput } : assetIdOrInput
    ),
  },
  {
    path: 'online.update',
    commandId: 'online.asset.update',
    buildInput: (input) => input,
  },
  {
    path: 'online.refresh',
    commandId: 'online.asset.refresh',
    buildInput: (assetIdOrInput) => (
      typeof assetIdOrInput === 'string' ? { assetId: assetIdOrInput } : assetIdOrInput
    ),
  },
  {
    path: 'online.downloadVideo',
    commandId: 'online.asset.download-video',
    buildInput: (assetIdOrInput, options = {}) => (
      typeof assetIdOrInput === 'string'
        ? { assetId: assetIdOrInput, ...((options && typeof options === 'object') ? options : {}) }
        : assetIdOrInput
    ),
  },
  {
    path: 'online.saveFrame',
    commandId: 'online.asset.save-frame',
    buildInput: (input) => input,
  },

  // ── Library & History ────────────────────────────────────────────────────
  {
    path: 'library.inspect',
    commandId: 'library.inspect',
    buildInput: () => ({}),
    projectResult: projectSerpentGuestLibraryInspectResult,
  },
  {
    path: 'library.changeSequence',
    commandId: 'library.change-sequence',
    buildInput: () => ({}),
  },
  {
    path: 'library.recoveryReport',
    commandId: 'library.recovery-report',
    buildInput: () => ({}),
  },
  {
    path: 'library.navigationSummary',
    commandId: 'library.navigation-summary',
    buildInput: (input = {}) => input,
  },
  {
    path: 'library.cancelExport',
    commandId: 'library.export-cancel',
    buildInput: (exportIdOrInput = {}) => (
      typeof exportIdOrInput === 'string' ? { exportId: exportIdOrInput } : exportIdOrInput
    ),
  },
  {
    path: 'history.status',
    commandId: 'history.status',
    buildInput: () => ({}),
  },
  {
    path: 'history.undo',
    commandId: 'history.undo',
    buildInput: (input = {}) => input,
  },
  {
    path: 'history.redo',
    commandId: 'history.redo',
    buildInput: (input = {}) => input,
  },

  // ── Folders & Ignore Rules ───────────────────────────────────────────────
  {
    path: 'folders.list',
    commandId: 'folder.list',
    buildInput: (input = {}) => input,
    projectResult: projectSerpentGuestFolderPageResult,
  },
  {
    path: 'folders.create',
    commandId: 'folder.create',
    buildInput: (name, parentFolderId) => ({
      name,
      ...(parentFolderId === undefined ? {} : { parentFolderId }),
    }),
    projectResult: projectSerpentGuestFolderSummary,
  },
  {
    path: 'folders.rename',
    commandId: 'folder.rename',
    buildInput: (folderIdOrInput, newName) => (
      typeof folderIdOrInput === 'string'
        ? { folderId: folderIdOrInput, newName }
        : folderIdOrInput
    ),
    projectResult: projectSerpentGuestFolderSummary,
  },
  {
    path: 'folders.move',
    commandId: 'folder.move',
    buildInput: (folderIdOrInput, targetParentFolderId) => (
      typeof folderIdOrInput === 'string'
        ? { folderIds: [folderIdOrInput], targetParentFolderId: targetParentFolderId ?? null }
        : Array.isArray(folderIdOrInput)
          ? { folderIds: folderIdOrInput, targetParentFolderId: targetParentFolderId ?? null }
          : folderIdOrInput
    ),
  },
  {
    path: 'folders.deleteEmpty',
    commandId: 'folder.delete-empty',
    buildInput: (folderIdOrInput) => (
      typeof folderIdOrInput === 'string'
        ? { folderIds: [folderIdOrInput] }
        : Array.isArray(folderIdOrInput)
          ? { folderIds: folderIdOrInput }
          : folderIdOrInput
    ),
  },
  {
    path: 'folders.findDuplicates',
    commandId: 'folder.find-duplicates',
    buildInput: (input = {}) => input,
  },
  {
    path: 'folders.trash',
    commandId: 'folder.trash',
    buildInput: (folderIdOrInput) => (
      typeof folderIdOrInput === 'string' ? { folderId: folderIdOrInput } : folderIdOrInput
    ),
  },
  {
    path: 'folders.listTrashed',
    commandId: 'folder.list-trashed',
    buildInput: (input = {}) => input,
  },
  {
    path: 'folders.restoreTrashed',
    commandId: 'folder.restore-trashed',
    buildInput: (tombstoneIdOrInput, options = {}) => (
      typeof tombstoneIdOrInput === 'string'
        ? { tombstoneId: tombstoneIdOrInput, ...((options && typeof options === 'object') ? options : {}) }
        : tombstoneIdOrInput
    ),
  },
  {
    path: 'folders.clone',
    commandId: 'folder.clone',
    buildInput: (folderIdOrInput) => (
      typeof folderIdOrInput === 'string'
        ? { folderId: folderIdOrInput }
        : folderIdOrInput
    ),
  },
  {
    path: 'folders.setCoverAsset',
    commandId: 'folder.cover.set-asset',
    buildInput: (folderIdOrInput, assetId) => (
      typeof folderIdOrInput === 'string'
        ? { folderIds: [folderIdOrInput], assetId }
        : Array.isArray(folderIdOrInput)
          ? { folderIds: folderIdOrInput, assetId }
          : folderIdOrInput
    ),
  },
  {
    path: 'folders.clearCover',
    commandId: 'folder.cover.clear',
    buildInput: (folderIdOrInput) => (
      typeof folderIdOrInput === 'string'
        ? { folderIds: [folderIdOrInput] }
        : Array.isArray(folderIdOrInput)
          ? { folderIds: folderIdOrInput }
          : folderIdOrInput
    ),
  },
  {
    path: 'ignore.list',
    commandId: 'ignore.list',
    buildInput: (input = {}) => input,
  },
  {
    path: 'ignore.set',
    commandId: 'ignore.set',
    buildInput: (input) => input,
  },
  {
    path: 'ignore.getRules',
    commandId: 'ignore.gitignore.get',
    buildInput: () => ({}),
  },
  {
    path: 'ignore.previewRules',
    commandId: 'ignore.gitignore.preview',
    buildInput: (contentOrInput) => (
      typeof contentOrInput === 'string' ? { content: contentOrInput } : contentOrInput
    ),
  },
  {
    path: 'ignore.setRules',
    commandId: 'ignore.gitignore.set',
    buildInput: (contentOrInput) => (
      typeof contentOrInput === 'string' ? { content: contentOrInput } : contentOrInput
    ),
  },

  // ── Tags, Appearance, Collections & Smart Collections ────────────────────
  {
    path: 'tags.list',
    commandId: 'tag.list',
    buildInput: (input = {}) => input,
    projectResult: projectSerpentGuestTagPageResult,
  },
  {
    path: 'tags.create',
    commandId: 'tag.create',
    buildInput: (name) => (typeof name === 'string' ? { name } : name),
  },
  {
    path: 'tags.rename',
    commandId: 'tag.rename',
    buildInput: (tagIdOrInput, newName) => (
      typeof tagIdOrInput === 'string' ? { tagId: tagIdOrInput, name: newName } : tagIdOrInput
    ),
  },
  {
    path: 'tags.delete',
    commandId: 'tag.delete',
    buildInput: (tagIdOrInput) => (
      typeof tagIdOrInput === 'string' ? { tagId: tagIdOrInput } : tagIdOrInput
    ),
  },
  {
    path: 'tags.deleteMany',
    commandId: 'tag.delete-many',
    buildInput: (tagIdsOrInput) => (
      Array.isArray(tagIdsOrInput) ? { tagIds: tagIdsOrInput } : tagIdsOrInput
    ),
  },
  {
    path: 'tags.merge',
    commandId: 'tag.merge',
    buildInput: (inputOrSourceTagIds, name) => (
      Array.isArray(inputOrSourceTagIds)
        ? { sourceTagIds: inputOrSourceTagIds, name }
        : inputOrSourceTagIds
    ),
  },
  {
    path: 'tags.cooccurrence',
    commandId: 'tag.cooccurrence',
    buildInput: (input = {}) => input,
  },
  {
    path: 'tags.assign',
    commandId: 'tag.assign',
    buildInput: (assetIds, tagIds) => ({ assetIds, tagIds }),
  },
  {
    path: 'tags.remove',
    commandId: 'tag.remove',
    buildInput: (assetIds, tagIds, options = {}) => ({
      assetIds,
      tagIds,
      ...((options && typeof options === 'object') ? options : {}),
    }),
  },
  {
    path: 'appearance.set',
    commandId: 'appearance.set',
    buildInput: (input) => input,
  },
  {
    path: 'collections.list',
    commandId: 'collection.list',
    buildInput: (input = {}) => input,
    projectResult: projectSerpentGuestCollectionPageResult,
  },
  {
    path: 'collections.create',
    commandId: 'collection.create',
    buildInput: (name, parentId) => (
      typeof name === 'string'
        ? { name, ...(parentId === undefined ? {} : { parentId }) }
        : name
    ),
  },
  {
    path: 'collections.update',
    commandId: 'collection.update',
    buildInput: (input) => input,
  },
  {
    path: 'collections.reorder',
    commandId: 'collection.reorder',
    buildInput: (input) => input,
  },
  {
    path: 'collections.delete',
    commandId: 'collection.delete',
    buildInput: (collectionIdOrInput) => (
      typeof collectionIdOrInput === 'string' ? { collectionId: collectionIdOrInput } : collectionIdOrInput
    ),
  },
  {
    path: 'collections.getMemberships',
    commandId: 'collection.assets.memberships',
    buildInput: (assetIds, pagination = {}) => ({
      assetIds,
      ...((pagination && typeof pagination === 'object') ? pagination as Record<string, unknown> : {}),
    }),
  },
  {
    path: 'collections.addAssets',
    commandId: 'collection.assets.add',
    buildInput: (collectionId, assetIds) => ({ collectionId, assetIds }),
  },
  {
    path: 'collections.removeAssets',
    commandId: 'collection.assets.remove',
    buildInput: (collectionId, assetIds) => ({ collectionId, assetIds }),
  },
  {
    path: 'collections.reorderAssets',
    commandId: 'collection.assets.reorder',
    buildInput: (collectionIdOrInput, orderedAssetIds) => (
      typeof collectionIdOrInput === 'string'
        ? { collectionId: collectionIdOrInput, orderedAssetIds }
        : collectionIdOrInput
    ),
  },
  {
    path: 'collections.listAssets',
    commandId: 'collection.assets.list',
    buildInput: (collectionIdOrInput, options = {}) => (
      typeof collectionIdOrInput === 'string'
        ? { collectionId: collectionIdOrInput, ...((options && typeof options === 'object') ? options : {}) }
        : collectionIdOrInput
    ),
    projectResult: projectSerpentGuestAssetPageResult,
  },
  {
    path: 'smartCollections.list',
    commandId: 'smart-collection.list',
    buildInput: (input = {}) => input,
    projectResult: projectSerpentGuestSmartCollectionPageResult,
  },
  {
    path: 'smartCollections.create',
    commandId: 'smart-collection.create',
    buildInput: (input) => input,
  },
  {
    path: 'smartCollections.update',
    commandId: 'smart-collection.update',
    buildInput: (input) => input,
  },
  {
    path: 'smartCollections.delete',
    commandId: 'smart-collection.delete',
    buildInput: (collectionIdOrInput) => (
      typeof collectionIdOrInput === 'string' ? { collectionId: collectionIdOrInput } : collectionIdOrInput
    ),
  },
  {
    path: 'smartCollections.execute',
    commandId: 'smart-collection.execute',
    buildInput: (collectionIdOrInput, options = {}) => (
      typeof collectionIdOrInput === 'string'
        ? { collectionId: collectionIdOrInput, ...((options && typeof options === 'object') ? options : {}) }
        : collectionIdOrInput
    ),
    projectResult: projectSerpentGuestAssetPageResult,
  },

  // ── Linked Folders & WebDAV Sync ─────────────────────────────────────────
  {
    path: 'linkedFolders.list',
    commandId: 'linked-folder.list',
    buildInput: (input = {}) => input,
    projectResult: projectSerpentGuestLinkedFolderPageResult,
  },
  {
    path: 'linkedFolders.create',
    commandId: 'linked-folder.create',
    buildInput: (input) => input,
  },
  {
    path: 'linkedFolders.relink',
    commandId: 'linked-folder.relink',
    buildInput: (folderId, newRootPath) => ({ folderId, newRootPath }),
  },
  {
    path: 'linkedFolders.remove',
    commandId: 'linked-folder.remove',
    buildInput: (folderIdOrInput) => (
      typeof folderIdOrInput === 'string' ? { folderId: folderIdOrInput } : folderIdOrInput
    ),
  },
  {
    path: 'linkedFolders.refresh',
    commandId: 'linked-folder.refresh',
    buildInput: (input = {}) => (typeof input === 'string' ? {} : input),
  },
  {
    path: 'linkedFolders.getRules',
    commandId: 'linked-folder.rules.get',
    buildInput: (folderIdOrInput) => (
      typeof folderIdOrInput === 'string' ? { folderId: folderIdOrInput } : folderIdOrInput
    ),
  },
  {
    path: 'linkedFolders.setRules',
    commandId: 'linked-folder.rules.set',
    buildInput: (folderIdOrInput, rules) => (
      typeof folderIdOrInput === 'string' ? { folderId: folderIdOrInput, rules } : folderIdOrInput
    ),
  },
  {
    path: 'sync.probe',
    commandId: 'sync.probe',
    buildInput: () => ({}),
  },
  {
    path: 'sync.preview',
    commandId: 'sync.preview',
    buildInput: () => ({}),
  },
  {
    path: 'sync.run',
    commandId: 'sync.run',
    buildInput: (input = {}) => input,
  },
  {
    path: 'sync.assetStatus',
    commandId: 'sync.asset-card-status',
    buildInput: (assetIdsOrInput = {}) => (
      Array.isArray(assetIdsOrInput) ? { assetIds: assetIdsOrInput } : assetIdsOrInput
    ),
  },

  // ── Files, Trash & Palettes ──────────────────────────────────────────────
  {
    path: 'files.import',
    commandId: 'file.import',
    buildInput: (input) => input,
  },
  {
    path: 'trash.list',
    commandId: 'asset.list-trash',
    buildInput: (input = {}) => input,
    projectResult: projectSerpentGuestAssetPageResult,
  },
  {
    path: 'trash.previewRestore',
    commandId: 'asset.restore-preview',
    buildInput: (assetIdsOrInput, options = {}) => (
      Array.isArray(assetIdsOrInput)
        ? { assetIds: assetIdsOrInput, ...((options && typeof options === 'object') ? options : {}) }
        : assetIdsOrInput
    ),
  },
  {
    path: 'trash.restore',
    commandId: 'asset.restore',
    buildInput: (assetIds, options = {}) => ({
      assetIds,
      ...((options && typeof options === 'object') ? options : {}),
    }),
  },
  {
    path: 'trash.restoreIfOriginalVacant',
    commandId: 'asset.restore-if-original-vacant',
    buildInput: (assetIds, options = {}) => ({
      assetIds,
      ...((options && typeof options === 'object') ? options : {}),
    }),
  },
  {
    path: 'palettes.mostFrequent',
    commandId: 'asset.palette.aggregate-recent',
    buildInput: (input = {}) => input,
  },

  // ── Desktop, Clipboard, Media & Background Queues ────────────────────────
  {
    path: 'desktop.getState',
    commandId: 'desktop.state.get',
    buildInput: () => ({}),
  },
  {
    path: 'desktop.getSelection',
    commandId: 'desktop.selection.get',
    buildInput: (input = {}) => input,
  },
  {
    path: 'desktop.navigate',
    commandId: 'desktop.navigate',
    buildInput: (input = {}) => input,
  },
  {
    path: 'desktop.setSelection',
    commandId: 'desktop.selection.set',
    buildInput: (input) => (Array.isArray(input) ? { assetIds: input } : input),
  },
  {
    path: 'desktop.openViewer',
    commandId: 'desktop.open-viewer',
    buildInput: (assetIdOrInput) => (
      typeof assetIdOrInput === 'string' ? { assetId: assetIdOrInput } : assetIdOrInput
    ),
  },
  {
    path: 'clipboard.writeAssetImage',
    commandId: 'clipboard.write-asset-image',
    buildInput: (assetIdOrInput, options = {}) => (
      typeof assetIdOrInput === 'string'
        ? { assetId: assetIdOrInput, ...((options && typeof options === 'object') ? options : {}) }
        : assetIdOrInput
    ),
  },
  {
    path: 'aiJobs.status',
    commandId: 'ai.jobs.status',
    buildInput: (input = {}) => input,
  },
  {
    path: 'aiJobs.enqueue',
    commandId: 'ai.enqueue',
    buildInput: (input = {}) => input,
  },
  {
    path: 'aiJobs.pause',
    commandId: 'ai.jobs.pause',
    buildInput: (input = {}) => input,
  },
  {
    path: 'aiJobs.resume',
    commandId: 'ai.jobs.resume',
    buildInput: (input = {}) => input,
  },
  {
    path: 'aiJobs.cancel',
    commandId: 'ai.jobs.cancel',
    buildInput: (input = {}) => input,
  },
  {
    path: 'aiJobs.retry',
    commandId: 'ai.jobs.retry',
    buildInput: (input) => (Array.isArray(input) ? { jobIds: input } : input),
  },
  {
    path: 'mediaJobs.list',
    commandId: 'media.jobs.list',
    buildInput: (input = {}) => input,
  },
  {
    path: 'mediaJobs.pause',
    commandId: 'media.jobs.pause',
    buildInput: (input = {}) => input,
  },
  {
    path: 'mediaJobs.resume',
    commandId: 'media.jobs.resume',
    buildInput: (input = {}) => input,
  },
  {
    path: 'mediaJobs.cancel',
    commandId: 'media.jobs.cancel',
    buildInput: (input = {}) => input,
  },
  {
    path: 'mediaJobs.retry',
    commandId: 'media.jobs.retry',
    buildInput: (input) => (Array.isArray(input) ? { jobIds: input } : input),
  },
  {
    path: 'mediaJobs.retryArtifact',
    commandId: 'media.retry-artifact',
    buildInput: (assetIdOrInput, kind = 'thumbnail') => (
      typeof assetIdOrInput === 'string'
        ? { assetId: assetIdOrInput, kind }
        : assetIdOrInput
    ),
  },
  {
    path: 'semanticIndex.status',
    commandId: 'semantic.index.status',
    buildInput: (input = {}) => input,
  },
  {
    path: 'semanticIndex.pause',
    commandId: 'semantic.index.pause',
    buildInput: () => ({}),
  },
  {
    path: 'semanticIndex.rebuild',
    commandId: 'semantic.index.rebuild',
    buildInput: () => ({}),
  },
  {
    path: 'ui.notify',
    commandId: 'ui.notify',
    buildInput: (input = {}) => input,
  },
];

/**
 * Commands intentionally restricted to Scripts / Desktop Console (`allowedSources`
 * excludes `'plugin'` so untrusted plugins cannot create libraries or probe
 * arbitrary parent directories during batch relink).
 */
const scriptOnlyGuestCommandDefinitions: readonly SerpentGuestCommandDefinition[] = [
  {
    path: 'library.create',
    commandId: 'library.create',
    buildInput: (input) => input,
  },
  {
    path: 'linkedFolders.previewRelinkBatch',
    commandId: 'linked-folder.relink-batch.preview',
    buildInput: (input) => input,
  },
  {
    path: 'linkedFolders.applyRelinkBatch',
    commandId: 'linked-folder.relink-batch.apply',
    buildInput: (input) => input,
  },
  {
    path: 'assets.previewRelinkBatch',
    commandId: 'asset.relink-batch.preview',
    buildInput: (input) => input,
  },
  {
    path: 'assets.applyRelinkBatch',
    commandId: 'asset.relink-batch.apply',
    buildInput: (input) => input,
  },
];

const pluginOnlyGuestCommandDefinitions: readonly SerpentGuestCommandDefinition[] = [
  {
    path: 'ui.openDialog',
    commandId: 'ui.dialog',
    buildInput: (input = {}) => input,
    projectResult: (value) => {
      if (value && typeof value === 'object' && 'result' in value) {
        return (value as { result: unknown }).result;
      }
      return value;
    },
  },
  {
    path: 'ui.__patchWidget',
    commandId: 'ui.widget-patch',
    buildInput: (input = {}) => input,
  },
  {
    path: 'ui.revealAsset',
    commandId: 'ui.reveal-asset',
    buildInput: (input = {}) => input,
  },
  {
    path: 'ui.openView',
    commandId: 'ui.open-view',
    buildInput: (input = {}) => input,
  },
  {
    path: 'ui.pickFiles',
    commandId: 'ui.pick-files',
    buildInput: (input = {}) => input,
  },
  {
    path: 'clipboard.readAssets',
    commandId: 'clipboard.read-assets',
    buildInput: () => ({}),
  },
  {
    path: 'media.getBinaryPaths',
    commandId: 'media.binaries.get',
    buildInput: () => ({}),
  },
];

const scriptGuestCommandDefinitions: readonly SerpentGuestCommandDefinition[] = [
  ...sharedGuestCommandDefinitions,
  ...scriptOnlyGuestCommandDefinitions,
];

const guestCommandDefinitions: readonly SerpentGuestCommandDefinition[] = [
  ...sharedGuestCommandDefinitions,
  ...pluginOnlyGuestCommandDefinitions,
];

export const SERPENT_GUEST_COMMANDS = guestCommandDefinitions;
export const SERPENT_SCRIPT_GUEST_COMMANDS = scriptGuestCommandDefinitions;

function guestMethodsForPrefix(prefix: string): string[] {
  return [...new Set(
    guestCommandDefinitions
      .filter(({ path }) => path.startsWith(`${prefix}.`))
      .map(({ path }) => path.slice(prefix.length + 1)),
  )];
}

export const SERPENT_GUEST_ASSET_METHODS = guestMethodsForPrefix('assets');
export const SERPENT_GUEST_MODEL_METHODS = guestMethodsForPrefix('models');
export const SERPENT_GUEST_ONLINE_METHODS = guestMethodsForPrefix('online');
export const SERPENT_GUEST_LIBRARY_METHODS = guestMethodsForPrefix('library');
export const SERPENT_GUEST_HISTORY_METHODS = guestMethodsForPrefix('history');
export const SERPENT_GUEST_FOLDER_METHODS = guestMethodsForPrefix('folders');
export const SERPENT_GUEST_IGNORE_METHODS = guestMethodsForPrefix('ignore');
export const SERPENT_GUEST_TAG_METHODS = guestMethodsForPrefix('tags');
export const SERPENT_GUEST_APPEARANCE_METHODS = guestMethodsForPrefix('appearance');
export const SERPENT_GUEST_COLLECTION_METHODS = guestMethodsForPrefix('collections');
export const SERPENT_GUEST_SMART_COLLECTION_METHODS = guestMethodsForPrefix('smartCollections');
export const SERPENT_GUEST_LINKED_FOLDER_METHODS = guestMethodsForPrefix('linkedFolders');
export const SERPENT_GUEST_SYNC_METHODS = guestMethodsForPrefix('sync');
export const SERPENT_GUEST_FILE_METHODS = guestMethodsForPrefix('files');
export const SERPENT_GUEST_TRASH_METHODS = guestMethodsForPrefix('trash');
export const SERPENT_GUEST_PALETTE_METHODS = guestMethodsForPrefix('palettes');
export const SERPENT_GUEST_DESKTOP_METHODS = guestMethodsForPrefix('desktop');
export const SERPENT_GUEST_CLIPBOARD_METHODS = guestMethodsForPrefix('clipboard');
export const SERPENT_GUEST_MEDIA_METHODS = guestMethodsForPrefix('media');
export const SERPENT_GUEST_AI_JOBS_METHODS = guestMethodsForPrefix('aiJobs');
export const SERPENT_GUEST_MEDIA_JOBS_METHODS = guestMethodsForPrefix('mediaJobs');
export const SERPENT_GUEST_SEMANTIC_INDEX_METHODS = guestMethodsForPrefix('semanticIndex');

export const SERPENT_GUEST_NAMESPACES = [
  'assets',
  'models',
  'online',
  'library',
  'history',
  'folders',
  'ignore',
  'tags',
  'appearance',
  'collections',
  'smartCollections',
  'linkedFolders',
  'sync',
  'files',
  'trash',
  'palettes',
  'desktop',
  'clipboard',
  'ui',
  'media',
  'aiJobs',
  'mediaJobs',
  'semanticIndex',
] as const;

function wrapUiOpenDialog(
  api: SerpentGuestCommandApi,
  adapters: SerpentGuestApiAdapters,
  targetLibraryId?: string,
): void {
  const namespace = api.ui;
  const original = namespace?.openDialog;
  if (namespace === undefined || original === undefined) return;
  namespace.openDialog = async (...args: unknown[]) => {
    const input = args[0];
    if (!isPluginWidgetDialogInput(input)) {
      return original(...args);
    }
    if (adapters.widgetDialog === undefined) {
      throw new Error('Widget dialogs are unavailable in this runtime.');
    }
    const commandOptions = targetLibraryId === undefined ? undefined : { targetLibraryId };
    const widgetAdapters: PluginWidgetDialogAdapters = {
      createSessionId: adapters.widgetDialog.createSessionId
        ?? (() => globalThis.crypto.randomUUID()),
      open: (payload) => adapters.executeCommand('ui.dialog', payload, commandOptions),
      patch: async (payload) => {
        await adapters.executeCommand('ui.widget-patch', payload, commandOptions);
      },
      nextEvent: (sessionId) => adapters.widgetDialog!.nextEvent(sessionId),
      close: (sessionId) => adapters.widgetDialog!.close(sessionId),
    };
    return runPluginWidgetDialog(widgetAdapters, input);
  };
}

function setNestedMethod(
  root: SerpentGuestCommandApi,
  namespace: string,
  method: string,
  value: (...args: unknown[]) => Promise<unknown>,
): void {
  const target = root[namespace] ?? {};
  target[method] = value;
  root[namespace] = target;
}

export function createSerpentGuestApi(adapters: SerpentGuestApiAdapters): SerpentGuestApi;
export function createSerpentGuestApi(
  adapters: SerpentGuestApiAdapters,
  targetLibraryId: string,
): SerpentGuestCommandApi;
export function createSerpentGuestApi(
  adapters: SerpentGuestApiAdapters,
  targetLibraryId?: string,
): SerpentGuestApi | SerpentGuestCommandApi {
  const api: SerpentGuestCommandApi = {};
  for (const definition of guestCommandDefinitions) {
    const [namespace, method] = definition.path.split('.');
    if (namespace === undefined || method === undefined) {
      throw new Error(`Invalid Guest API command path: ${definition.path}`);
    }
    setNestedMethod(api, namespace, method, async (...args) => {
      const result = await adapters.executeCommand(
        definition.commandId,
        definition.buildInput(...args),
        targetLibraryId === undefined ? undefined : { targetLibraryId },
      );
      return definition.projectResult?.(result) ?? result;
    });
  }
  wrapUiOpenDialog(api, adapters, targetLibraryId);
  if (targetLibraryId !== undefined) return api;
  return Object.assign(api, {
    forLibrary(libraryId: string): SerpentGuestCommandApi {
      const parsed = pluginTargetLibraryIdSchema.safeParse(libraryId);
      if (!parsed.success) throw new Error('Invalid target library id.');
      // A fresh API closes over the target; no ambient API object is mutated.
      return createSerpentGuestApi(adapters, parsed.data);
    },
  });
}
