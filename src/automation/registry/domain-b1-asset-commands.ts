import { z } from 'zod';
import {
  assetMetadataResultSchema,
  assetSummarySchema,
  extractedMetadataResultSchema,
  filterClauseSchema,
  portableRelativePathSchema,
  searchQuerySchema,
  searchScopeSchema,
  sortDefinitionSchema,
  spriteSheetMetadataSchema,
} from '../../shared/asset-types';
import {
  fbxConversionStatsSchema,
  fbxConvertErrorCodeSchema,
} from '../../shared/fbx-conversion';
import {
  ONLINE_ASSET_KINDS,
  onlineAssetDescriptorSchema,
  type OnlineAssetDescriptor,
  validateOnlineHttpUrl,
} from '../../shared/online-assets';
import type { WorkerCommand } from '../../shared/protocol/requests';
import {
  assetAuthorSchema,
  assetFileBaseNameSchema,
  nameConflictDecisionSchema,
  sourcePageUrlSchema,
  suspectedDuplicateDecisionSchema,
} from '../../shared/protocol/requests';
import {
  MODEL_MATERIAL_WORKFLOWS,
  MODEL_TEXTURE_SLOTS,
  modelMaterialSlotPatchSchema,
  type ResolvedModelMaterialsConfig,
  type ResolvedModelTexture,
} from '../../shared/model-materials';
import {
  CONTENT_REPLACE_BATCH_INLINE_MAX_BASE64_LENGTH,
  CONTENT_REPLACE_BATCH_MAX_ITEMS,
  CONTENT_REPLACE_STAGE_CHUNK_MAX_BASE64_LENGTH,
} from '../../shared/content-replace';
import { tagOperationSkipSchema, type WorkerResult } from '../../shared/protocol/responses';
import {
  AUTOMATION_API_VERSION,
  AUTOMATION_MAX_PAGE_SIZE,
  nonBlankString,
  noInputSchema,
  paginatedInputSchema,
  paginatedResultSchema,
  pageFromCompleteList,
  pageFromWorkerPage,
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
  assetListWorkerResultSchema,
  automationAssetSummarySchema,
  automationAssetSummary,
  assetMetadataWorkerResultSchema,
  assetExtractedMetadataWorkerResultSchema,
  modelMaterialsWorkerResultSchema,
  assetCustomCoverUpdatedWorkerResultSchema,
  assetCustomCoverClearedWorkerResultSchema,
  assetSearchWorkerResultSchema,
  assetRatingWorkerResultSchema,
  mediaAssetPathsWorkerResultSchema,
  assetTrashWorkerResultSchema,
  assetDeletePermanentWorkerResultSchema,
  assetContentReplaceWorkerResultSchema,
  assetContentStageWorkerResultSchema,
  assetContentReplaceBatchWorkerResultSchema,
  assetContentReadWorkerResultSchema,
  assetMoveWorkerResultSchema,
  assetRenameWorkerResultSchema,
  assetRenameFilesWorkerResultSchema,
  assetListTrashWorkerResultSchema,
  assetRestoredWorkerResultSchema,
  assetRelinkedWorkerResultSchema,
  assetRestoreIfOriginalVacantWorkerResultSchema,
  recentPaletteWorkerResultSchema,
  assetRefreshedWorkerResultSchema,
  assetMetadataSetWorkerResultSchema,
  assetMetadataBatchSetWorkerResultSchema,
  assetCopyWorkerResultSchema,
  assetSearchAutomationResultSchema,
} from './capabilities-and-helpers';

function isPrivateIpv4Octets(a: number, b: number): boolean {
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return a >= 224;
}

export function validatePublicRemoteHttpUrl(rawUrl: string): string | null {
  const normalized = validateOnlineHttpUrl(rawUrl);
  if (!normalized) return null;
  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/gu, '');
  if (
    !host
    || host === 'localhost'
    || host.endsWith('.localhost')
    || host.endsWith('.local')
    || host === '::'
    || host === '::1'
    || host === '0:0:0:0:0:0:0:1'
    || host === '0:0:0:0:0:0:0'
  ) {
    return null;
  }
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(host);
  if (ipv4Match) {
    const octets = [Number(ipv4Match[1]), Number(ipv4Match[2]), Number(ipv4Match[3]), Number(ipv4Match[4])];
    if (octets.some((octet) => octet > 255) || isPrivateIpv4Octets(octets[0]!, octets[1]!)) {
      return null;
    }
  }
  if (host.includes(':')) {
    if (/^(?:fc|fd)[0-9a-f]{0,2}:/iu.test(host) || /^fe[89ab][0-9a-f]:/iu.test(host)) {
      return null;
    }
    const mappedV4 = /^::ffff:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/iu.exec(host);
    if (mappedV4 && isPrivateIpv4Octets(Number(mappedV4[1]), Number(mappedV4[2]))) {
      return null;
    }
    const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/iu.exec(host);
    if (mappedHex) {
      const high = Number.parseInt(mappedHex[1]!, 16);
      if (isPrivateIpv4Octets((high >> 8) & 0xff, high & 0xff)) return null;
    }
  }
  return parsed.toString();
}

export function sanitizeOnlineAssetDescriptorForAutomation(
  descriptor: OnlineAssetDescriptor,
): OnlineAssetDescriptor {
  const safeUrl = validateOnlineHttpUrl(descriptor.url) ?? 'https://invalid.local/';
  const cleanOpt = (url: string | undefined): string | undefined =>
    url === undefined ? undefined : (validateOnlineHttpUrl(url) ?? undefined);
  const coverUrl = cleanOpt(descriptor.coverUrl);
  const faviconUrl = cleanOpt(descriptor.faviconUrl);
  const streamUrl = cleanOpt(descriptor.streamUrl);
  const embedUrl = cleanOpt(descriptor.embedUrl);
  return {
    version: descriptor.version,
    kind: descriptor.kind,
    url: safeUrl,
    title: descriptor.title,
    site: descriptor.site,
    ...(descriptor.description === undefined ? {} : { description: descriptor.description }),
    ...(coverUrl === undefined ? {} : { coverUrl }),
    ...(faviconUrl === undefined ? {} : { faviconUrl }),
    ...(streamUrl === undefined ? {} : { streamUrl }),
    ...(descriptor.streamKind === undefined ? {} : { streamKind: descriptor.streamKind }),
    ...(descriptor.streamExpiresAt === undefined ? {} : { streamExpiresAt: descriptor.streamExpiresAt }),
    ...(embedUrl === undefined ? {} : { embedUrl }),
    ...(descriptor.provider === undefined ? {} : { provider: descriptor.provider }),
    ...(descriptor.durationMs === undefined ? {} : { durationMs: descriptor.durationMs }),
    ...(descriptor.width === undefined ? {} : { width: descriptor.width }),
    ...(descriptor.height === undefined ? {} : { height: descriptor.height }),
    capturedAt: descriptor.capturedAt,
  };
}

export function redactCompanionRelativePath(rawPath: string): string {
  const normalized = rawPath
    .replace(/\\/gu, '/')
    .replace(/^[A-Za-z]:/u, '')
    .replace(/^\/+/u, '');
  const segments = normalized
    .split('/')
    .filter((segment) => segment.length > 0 && segment !== '.' && segment !== '..');
  return segments.length > 0 ? segments.join('/') : 'companion';
}

export function redactBatchFollowUpRoot(
  batchFollowUpRoot: string,
  requestedNewAbsolutePath: string,
): string {
  const normRoot = batchFollowUpRoot.replace(/\\/gu, '/').replace(/\/+$/u, '');
  const normInput = requestedNewAbsolutePath.replace(/\\/gu, '/');
  if (normRoot.length > 0 && (normInput === normRoot || normInput.startsWith(`${normRoot}/`))) {
    return batchFollowUpRoot;
  }
  const lastSep = Math.max(
    requestedNewAbsolutePath.lastIndexOf('/'),
    requestedNewAbsolutePath.lastIndexOf('\\'),
  );
  return lastSep > 0 ? requestedNewAbsolutePath.slice(0, lastSep) : '.';
}

const safeOnlineHttpUrlSchema = z.string().min(1).max(4096).refine(
  (value) => validateOnlineHttpUrl(value) !== null,
  { message: 'Expected an http:// or https:// URL without embedded credentials.' },
);

const publicRemoteHttpUrlSchema = z.string().min(1).max(4096).refine(
  (value) => validatePublicRemoteHttpUrl(value) !== null,
  { message: 'Expected a public http:// or https:// URL without credentials or private host targets.' },
);

const automationResolvedModelTextureSchema = z.strictObject({
  kind: z.enum(['asset', 'external']),
  assetId: z.string().optional(),
  revisionId: z.string().optional(),
  url: z.string().optional(),
  displayName: z.string(),
  missing: z.boolean(),
});

const automationResolvedModelMaterialsConfigSchema = z.strictObject({
  version: z.literal(1),
  materials: z.record(z.string(), z.strictObject({
    workflow: z.enum(MODEL_MATERIAL_WORKFLOWS),
    textures: z.strictObject({
      baseColor: automationResolvedModelTextureSchema.optional(),
      normal: automationResolvedModelTextureSchema.optional(),
      metallic: automationResolvedModelTextureSchema.optional(),
      roughness: automationResolvedModelTextureSchema.optional(),
      specular: automationResolvedModelTextureSchema.optional(),
      glossiness: automationResolvedModelTextureSchema.optional(),
    }),
    metalness: z.number().min(0).max(1).optional(),
    roughness: z.number().min(0).max(1).optional(),
    glossiness: z.number().min(0).max(1).optional(),
  })),
});

function sanitizeTextureDisplayName(displayName: string): string {
  const trimmed = displayName.trim();
  const base = trimmed.split(/[/\\]/u).filter((part) => part.length > 0).pop();
  return base ?? (trimmed || 'texture');
}

export function redactModelMaterialsForAutomation(
  config: ResolvedModelMaterialsConfig | undefined,
): z.infer<typeof automationResolvedModelMaterialsConfigSchema> | undefined {
  if (!config) return undefined;
  const redactedMaterials: Record<
    string,
    z.infer<typeof automationResolvedModelMaterialsConfigSchema>['materials'][string]
  > = {};
  for (const [slotName, slot] of Object.entries(config.materials)) {
    const redactedTextures: Record<string, z.infer<typeof automationResolvedModelTextureSchema>> = {};
    for (const texKey of MODEL_TEXTURE_SLOTS) {
      const tex: ResolvedModelTexture | undefined = slot.textures[texKey];
      if (!tex) continue;
      redactedTextures[texKey] = {
        kind: tex.kind,
        ...(tex.assetId === undefined ? {} : { assetId: tex.assetId }),
        ...(tex.revisionId === undefined ? {} : { revisionId: tex.revisionId }),
        ...(tex.url === undefined ? {} : { url: tex.url }),
        displayName: sanitizeTextureDisplayName(tex.displayName),
        missing: tex.missing,
      };
    }
    redactedMaterials[slotName] = {
      workflow: slot.workflow,
      textures: redactedTextures,
      ...(slot.metalness === undefined ? {} : { metalness: slot.metalness }),
      ...(slot.roughness === undefined ? {} : { roughness: slot.roughness }),
      ...(slot.glossiness === undefined ? {} : { glossiness: slot.glossiness }),
    };
  }
  return {
    version: 1,
    materials: redactedMaterials,
  };
}

export const dryRunPlanSummarySchema = z.strictObject({
  targetCount: z.number().int().nonnegative(),
  executableCount: z.number().int().nonnegative(),
  blockedCount: z.number().int().nonnegative(),
  conflictCount: z.number().int().nonnegative(),
});

export const dryRunMutationResultSchema = z.strictObject({
  dryRun: z.literal(true),
  plan: dryRunPlanSummarySchema,
});

const automationFileOperationPlannedWorkerResultSchema = z.strictObject({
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
});

const assetSequenceFramesWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('asset.sequence.frames'),
  assetId: nonBlankString,
  sequenceId: nonBlankString,
  fps: z.number().min(1).max(240),
  frames: z.array(assetSummarySchema),
});
const assetSequenceCreatedWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('asset.sequence.created'),
  asset: assetSummarySchema,
});
const assetSequenceDissolvedWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('asset.sequence.dissolved'),
  sequenceId: nonBlankString,
});
const assetSequenceDissolvedBatchWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('asset.sequence.dissolved-batch'),
  sequenceIds: z.array(nonBlankString).min(1),
});
const assetSequenceFpsUpdatedWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('asset.sequence.fps-updated'),
  sequenceId: nonBlankString,
  fps: z.number().min(1).max(240),
});
const onlineAssetCreatedWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('online.asset.created'),
  asset: assetSummarySchema,
  descriptor: onlineAssetDescriptorSchema,
});
const onlineAssetReadWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('online.asset.read'),
  assetId: nonBlankString,
  descriptor: onlineAssetDescriptorSchema,
  isFallbackThumbnail: z.boolean().optional(),
});
const onlineAssetUpdatedWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('online.asset.updated'),
  asset: assetSummarySchema,
  descriptor: onlineAssetDescriptorSchema,
});
const onlineAssetRefreshedWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('online.asset.refreshed'),
  asset: assetSummarySchema,
  descriptor: onlineAssetDescriptorSchema,
});
const onlineAssetVideoDownloadedWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('online.asset.video-downloaded'),
  asset: assetSummarySchema,
});
const onlineAssetFrameSavedWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('online.asset.frame-saved'),
  asset: assetSummarySchema,
});
const extensionAssetSavedWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('extension.asset-saved'),
  asset: assetSummarySchema,
  duplicate: z.literal(true).optional(),
});
const assetTextReadWorkerResultSchema = z.strictObject({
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
});
const assetTextSavedWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('asset.text.saved'),
  asset: assetSummarySchema,
  revisionId: nonBlankString,
  byteSize: z.number().int().nonnegative(),
  lineCount: z.number().int().positive(),
});
const assetZipListedWorkerResultSchema = z.strictObject({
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
});
const assetZipEntryWorkerResultSchema = z.strictObject({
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
});
const modelCompanionsWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('model.companions'),
  assetId: nonBlankString,
  companions: z.array(z.strictObject({
    relativeFilePath: portableRelativePathSchema,
    assetId: nonBlankString,
    revisionId: nonBlankString,
    extension: nonBlankString,
  })).max(1000),
});
const modelConvertFbxWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('model.convert-fbx.done'),
  assetId: nonBlankString,
  status: z.enum(['ready', 'failed']),
  glbArtifactId: nonBlankString.optional(),
  glbRelativePath: nonBlankString.optional(),
  errorCode: fbxConvertErrorCodeSchema.optional(),
  reason: nonBlankString.optional(),
  stats: fbxConversionStatsSchema.optional(),
  missingTextures: z.array(nonBlankString).optional(),
  warnings: z.array(nonBlankString).optional(),
});
const assetColorSpaceUpdatedWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('asset.color-space.updated'),
  assetId: nonBlankString,
  colorSpaceOverride: nonBlankString.nullable(),
});
const assetRelinkBatchPreviewWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('asset.relink-batch.preview'),
  matchedCount: z.number().int().nonnegative(),
  unmatchedCount: z.number().int().nonnegative(),
  totalCount: z.number().int().nonnegative(),
  examples: z.array(z.strictObject({
    relativeFilePath: portableRelativePathSchema,
    matched: z.boolean(),
  })).max(8),
});
const assetRelinkBatchAppliedWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('asset.relink-batch.applied'),
  restoredCount: z.number().int().nonnegative(),
  unchangedMissingCount: z.number().int().nonnegative(),
  assets: z.array(assetSummarySchema),
});
const assetRestorePreviewWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('asset.restore-previewed'),
  hasNameConflicts: z.boolean(),
});
const assetExtractedMetadataManyWorkerResultSchema = z.strictObject({
  ok: z.literal(true),
  type: z.literal('asset.extracted-metadata.got-many'),
  items: z.array(extractedMetadataResultSchema),
});

function projectPlannedDryRun(result: WorkerResult) {
  const parsed = automationFileOperationPlannedWorkerResultSchema.safeParse(result);
  if (!parsed.success) return undefined;
  return {
    dryRun: true as const,
    plan: {
      targetCount: parsed.data.targetCount,
      executableCount: parsed.data.executableCount,
      blockedCount: parsed.data.blockedCount,
      conflictCount: parsed.data.conflictCount,
    },
  };
}

export const domainB1CommandInputSchemas = {
  'asset.list': paginatedInputSchema({
    folderId: nonBlankString.optional(),
    recursive: z.boolean().default(false),
    showIgnored: z.boolean().optional(),
    assetIds: z.array(nonBlankString).min(1).max(10_000).optional(),
    orderOnly: sortDefinitionSchema.optional(),
  }).refine(input => input.orderOnly
    ? !!input.assetIds && !input.folderId
    : (input.assetIds?.length ?? 0) <= AUTOMATION_MAX_PAGE_SIZE),
  'asset.metadata.get': z.strictObject({ assetId: nonBlankString }),
  'asset.metadata.set': z.strictObject({
    assetId: nonBlankString,
    expectedVersion: z.number().int().min(0),
    description: z.string().max(10_000).nullable().optional(),
    rating: z.number().int().min(0).max(5).optional(),
    favorite: z.boolean().optional(),
    sourcePageUrl: sourcePageUrlSchema.nullable().optional(),
    author: assetAuthorSchema.nullable().optional(),
    spriteSheet: spriteSheetMetadataSchema.nullable().optional(),
  }),
  'asset.metadata.set-many': z.strictObject({
    items: z.array(z.strictObject({
      assetId: nonBlankString,
      expectedVersion: z.number().int().min(0),
      description: z.string().max(10_000).nullable().optional(),
      rating: z.number().int().min(0).max(5).optional(),
      favorite: z.boolean().optional(),
      sourcePageUrl: sourcePageUrlSchema.nullable().optional(),
      author: assetAuthorSchema.nullable().optional(),
      spriteSheet: spriteSheetMetadataSchema.nullable().optional(),
    })).min(1).max(10_000),
  }),
  'asset.extracted-metadata.get': z.strictObject({ assetId: nonBlankString }),
  'asset.extracted-metadata.get-many': z.strictObject({ assetIds: z.array(nonBlankString).min(1).max(500) }),
  'asset.model-materials.get': z.strictObject({ assetId: nonBlankString }),
  'asset.model-materials.set': z.strictObject({
    assetId: nonBlankString,
    materialName: nonBlankString.max(255),
    patch: modelMaterialSlotPatchSchema,
    regenerateThumbnail: z.boolean().optional(),
  }),
  'asset.model-materials.reset': z.strictObject({
    assetId: nonBlankString,
    materialName: nonBlankString.max(255).optional(),
    regenerateThumbnail: z.boolean().optional(),
  }),
  'asset.cover.set': z.strictObject({
    assetId: nonBlankString,
    coverAssetId: nonBlankString.optional(),
    filePath: nonBlankString.max(4096).optional(),
    imageBase64: nonBlankString.max(28_000_000).optional(),
    mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp']).optional(),
  }).refine(
    (input) => {
      const provided = [input.coverAssetId, input.filePath, input.imageBase64]
        .filter((value) => typeof value === 'string' && value.trim().length > 0).length;
      return provided === 1;
    },
    { message: 'Provide exactly one of coverAssetId, filePath, or imageBase64.' },
  ),
  'asset.cover.clear': z.strictObject({ assetId: nonBlankString }),
  'model.resolve-companions': z.strictObject({ assetId: nonBlankString }),
  'model.convert-fbx': z.strictObject({ assetId: nonBlankString }),
  'asset.color-space.set': z.strictObject({
    assetId: nonBlankString,
    colorSpaceOverride: nonBlankString.max(120).nullable(),
  }),
  'asset.sequence.frames': z.strictObject({
    assetId: nonBlankString,
    offset: z.number().int().nonnegative().optional(),
    limit: z.number().int().positive().max(10_000).optional(),
  }),
  'asset.sequence.create': z.strictObject({
    assetIds: z.array(nonBlankString).min(3).max(10_000),
    fps: z.number().min(1).max(240).default(24),
  }),
  'asset.sequence.dissolve': z.strictObject({ sequenceId: nonBlankString }),
  'asset.sequence.dissolve-batch': z.strictObject({
    sequenceIds: z.array(nonBlankString).min(1).max(10_000).refine(
      (ids) => new Set(ids).size === ids.length,
      { message: 'sequenceIds must not contain duplicates.' },
    ),
  }),
  'asset.sequence.set-fps': z.strictObject({
    sequenceId: nonBlankString,
    fps: z.number().min(1).max(240),
  }),
  'online.asset.create': z.strictObject({
    url: publicRemoteHttpUrlSchema,
    kind: z.enum(ONLINE_ASSET_KINDS).optional(),
    title: nonBlankString.max(512).optional(),
    targetFolderId: nonBlankString.optional(),
    folderId: nonBlankString.optional(),
    tags: z.array(nonBlankString.max(128)).max(50).optional(),
    description: z.string().max(4000).optional(),
    notes: z.string().max(4000).optional(),
    skipResolve: z.boolean().optional(),
  }),
  'online.asset.read': z.strictObject({ assetId: nonBlankString }),
  'online.asset.update': z.strictObject({
    assetId: nonBlankString,
    url: publicRemoteHttpUrlSchema.optional(),
    title: nonBlankString.max(512).optional(),
    description: z.string().max(4000).nullable().optional(),
    coverUrl: publicRemoteHttpUrlSchema.nullable().optional(),
    streamUrl: publicRemoteHttpUrlSchema.nullable().optional(),
    embedUrl: publicRemoteHttpUrlSchema.nullable().optional(),
  }),
  'online.asset.refresh': z.strictObject({
    assetId: nonBlankString,
    refreshCover: z.boolean().optional(),
  }),
  'online.asset.download-video': z.strictObject({ assetId: nonBlankString }),
  'online.asset.save-frame': z.strictObject({
    assetId: nonBlankString,
    dataBase64: nonBlankString.max(12_000_000).optional(),
    imageBase64: nonBlankString.max(12_000_000).optional(),
    mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp']).optional(),
    timestampMs: z.number().int().nonnegative().optional(),
  }).refine(
    (value) => value.dataBase64 !== undefined || value.imageBase64 !== undefined || value.timestampMs !== undefined,
    { message: 'Provide dataBase64 (or imageBase64) or timestampMs.' },
  ),
  'asset.import-from-url': z.strictObject({
    url: publicRemoteHttpUrlSchema,
    folderId: nonBlankString.nullable().optional(),
    targetFolderId: nonBlankString.nullable().optional(),
    title: nonBlankString.max(255).optional(),
    sourcePageUrl: safeOnlineHttpUrlSchema.optional(),
    tags: z.array(nonBlankString.max(128)).max(50).optional(),
    description: z.string().max(10_000).optional(),
    suspectedDuplicateDecision: suspectedDuplicateDecisionSchema.optional(),
    mediaType: z.string().max(128).optional(),
  }),
  'asset.text.read': z.strictObject({
    assetId: nonBlankString,
    maxBytes: z.number().int().positive().max(2_097_152).optional(),
  }),
  'asset.text.save': z.strictObject({
    assetId: nonBlankString,
    content: z.string().max(1_048_576),
    expectedRevisionId: nonBlankString.optional(),
    expectedMtimeMs: z.number().nonnegative().optional(),
    createRevision: z.boolean().optional(),
  }),
  'asset.zip.list': z.strictObject({ assetId: nonBlankString }),
  'asset.zip.read-entry': z.strictObject({
    assetId: nonBlankString,
    index: z.number().int().nonnegative().max(20_000),
  }),
  'asset.search': paginatedInputSchema({
    query: searchQuerySchema,
    filters: z.array(filterClauseSchema).max(16).optional(),
    scope: searchScopeSchema.optional(),
    sort: sortDefinitionSchema.optional(),
    showIgnored: z.boolean().optional(),
  }),
  'asset.rating.set': z.strictObject({
    assetIds: z.array(nonBlankString).min(1).max(10_000),
    rating: z.number().int().min(0).max(5),
  }),
  'asset.paths.copy': z.strictObject({ assetIds: z.array(nonBlankString).min(1).max(10_000) }),
  'asset.trash': z.strictObject({ assetIds: z.array(nonBlankString).min(1).max(10_000) }),
  'asset.delete-permanent': z.strictObject({ assetIds: z.array(nonBlankString).min(1).max(10_000) }),
  'asset.content.replace': z.strictObject({
    assetId: nonBlankString,
    dataBase64: z.string().min(1),
    newFileName: assetFileBaseNameSchema.optional(),
    expectedRevisionId: nonBlankString.optional(),
    mimeHint: z.string().max(128).optional(),
  }),
  'asset.content.stage': z.strictObject({
    assetId: nonBlankString,
    stagingToken: nonBlankString.optional(),
    dataBase64: z.string().min(1).max(CONTENT_REPLACE_STAGE_CHUNK_MAX_BASE64_LENGTH),
    complete: z.boolean().default(false),
  }),
  'asset.content.replace-batch': z.strictObject({
    items: z.array(z.union([
      z.strictObject({
        assetId: nonBlankString,
        dataBase64: z.string().min(1).max(CONTENT_REPLACE_BATCH_INLINE_MAX_BASE64_LENGTH),
        newFileName: assetFileBaseNameSchema.optional(),
        expectedRevisionId: nonBlankString,
      }),
      z.strictObject({
        assetId: nonBlankString,
        stagingToken: nonBlankString,
        newFileName: assetFileBaseNameSchema.optional(),
        expectedRevisionId: nonBlankString,
      }),
    ])).min(1).max(CONTENT_REPLACE_BATCH_MAX_ITEMS).refine(
      (items) => new Set(items.map((item) => item.assetId)).size === items.length,
      { message: 'items must not contain duplicate assetIds.' },
    ).refine(
      (items) => items.reduce((total, item) => total + ('dataBase64' in item ? item.dataBase64.length : 0), 0)
        <= CONTENT_REPLACE_BATCH_INLINE_MAX_BASE64_LENGTH,
      { message: 'Inline batch content exceeds the IPC payload budget; use staging tokens.' },
    ),
  }),
  'asset.content.read': z.strictObject({
    assetId: nonBlankString,
    maxBytes: z.number().int().positive().optional(),
    offsetBytes: z.number().int().nonnegative().optional(),
  }),
  'asset.move': z.strictObject({
    assetIds: z.array(nonBlankString).min(1).max(10_000),
    targetFolderId: z.string().uuid().nullable(),
    conflictStrategy: nameConflictDecisionSchema.optional(),
    dryRun: z.boolean().optional(),
  }),
  'asset.rename-file': z.strictObject({
    assetId: nonBlankString,
    newBaseName: nonBlankString.max(255).optional(),
    newFileName: nonBlankString.max(255).optional(),
  }).refine(
    (value) => (value.newBaseName !== undefined) !== (value.newFileName !== undefined),
    { message: 'Choose either a base name or a complete file name.' },
  ),
  'asset.rename-files': z.strictObject({
    items: z.array(z.strictObject({
      assetId: nonBlankString,
      newBaseName: nonBlankString.max(255),
    })).min(1).max(10_000).refine(
      (items) => new Set(items.map((item) => item.assetId)).size === items.length,
      { message: 'items must not contain duplicate assetIds.' },
    ),
    dryRun: z.boolean().optional(),
  }),
  'asset.list-trash': paginatedInputSchema({}),
  'asset.restore': z.strictObject({
    assetIds: z.array(nonBlankString).min(1).max(10_000),
    targetFolderId: nonBlankString.nullable().optional(),
    conflictStrategy: z.enum(['keep-both', 'replace', 'skip']).optional(),
  }),
  'asset.restore-preview': z.strictObject({
    assetIds: z.array(nonBlankString).min(1).max(10_000),
    targetFolderId: nonBlankString.nullable().optional(),
  }),
  'asset.restore-if-original-vacant': z.strictObject({
    assetIds: z.array(nonBlankString).min(1).max(10_000),
    dryRun: z.boolean().optional(),
  }),
  'asset.relink': z.strictObject({ assetId: nonBlankString, newAbsolutePath: nonBlankString }),
  'asset.relink-batch.preview': z.strictObject({ newRootPath: nonBlankString }),
  'asset.relink-batch.apply': z.strictObject({
    newRootPath: nonBlankString.optional(),
    previewId: nonBlankString.optional(),
    keepMetadata: z.boolean().default(true),
  }).refine(
    (value) => value.newRootPath !== undefined || value.previewId !== undefined,
    { message: 'Provide newRootPath or previewId.' },
  ),
  'asset.palette.aggregate-recent': z.strictObject({
    days: z.number().int().min(1).max(3_650).default(2),
    limit: z.number().int().min(1).max(24).default(12),
  }),
  'asset.copy': z.strictObject({
    assetIds: z.array(nonBlankString).min(1).max(10_000),
    targetFolderId: nonBlankString.nullable(),
    conflictStrategy: nameConflictDecisionSchema.optional(),
    dryRun: z.boolean().optional(),
  }),
  'asset.refresh': noInputSchema,
} as const;

export const domainB1CommandResultSchemas = {
  'asset.list': paginatedResultSchema(automationAssetSummarySchema).extend({
    orderedIds: z.array(nonBlankString).max(10_000).optional(),
  }),
  'asset.metadata.get': assetMetadataWorkerResultSchema,
  'asset.metadata.set': assetMetadataResultSchema,
  'asset.metadata.set-many': z.array(assetMetadataResultSchema).min(1),
  'asset.extracted-metadata.get': assetExtractedMetadataWorkerResultSchema,
  'asset.extracted-metadata.get-many': z.strictObject({ items: z.array(extractedMetadataResultSchema).max(500) }),
  'asset.model-materials.get': automationResolvedModelMaterialsConfigSchema,
  'asset.model-materials.set': automationResolvedModelMaterialsConfigSchema,
  'asset.model-materials.reset': automationResolvedModelMaterialsConfigSchema,
  'asset.cover.set': z.strictObject({
    assetId: nonBlankString,
    artifactId: nonBlankString,
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    byteSize: z.number().int().positive(),
    mimeType: z.enum(['image/webp', 'image/jpeg']),
    hasCustomCover: z.literal(true),
  }),
  'asset.cover.clear': z.strictObject({
    assetId: nonBlankString,
    cleared: z.boolean(),
  }),
  'model.resolve-companions': z.strictObject({
    assetId: nonBlankString,
    companions: z.array(z.strictObject({
      relativeFilePath: portableRelativePathSchema,
      fileName: nonBlankString,
      extension: nonBlankString,
      found: z.boolean(),
      status: z.enum(['resolved', 'missing']),
      assetId: nonBlankString.nullable(),
      revisionId: nonBlankString.nullable(),
    })).max(1000),
  }),
  'model.convert-fbx': z.strictObject({
    assetId: nonBlankString,
    status: z.enum(['ready', 'failed']),
    glbArtifactId: nonBlankString.optional(),
    width: z.number().int().positive().optional(),
    height: z.number().int().positive().optional(),
    errorCode: fbxConvertErrorCodeSchema.optional(),
    reason: nonBlankString.optional(),
    stats: fbxConversionStatsSchema.optional(),
    missingTextures: z.array(nonBlankString).optional(),
    warnings: z.array(nonBlankString).optional(),
  }),
  'asset.color-space.set': z.strictObject({
    assetId: nonBlankString,
    colorSpaceOverride: nonBlankString.nullable(),
  }),
  'asset.sequence.frames': z.strictObject({
    assetId: nonBlankString,
    sequenceId: nonBlankString,
    fps: z.number().min(1).max(240),
    frames: z.array(automationAssetSummarySchema),
  }),
  'asset.sequence.create': z.strictObject({ asset: automationAssetSummarySchema }),
  'asset.sequence.dissolve': z.strictObject({ sequenceId: nonBlankString }),
  'asset.sequence.dissolve-batch': z.strictObject({ sequenceIds: z.array(nonBlankString).min(1) }),
  'asset.sequence.set-fps': z.strictObject({ sequenceId: nonBlankString, fps: z.number().min(1).max(240) }),
  'online.asset.create': z.strictObject({ asset: automationAssetSummarySchema, descriptor: onlineAssetDescriptorSchema }),
  'online.asset.read': z.strictObject({
    assetId: nonBlankString,
    descriptor: onlineAssetDescriptorSchema,
    isFallbackThumbnail: z.boolean(),
  }),
  'online.asset.update': z.strictObject({ asset: automationAssetSummarySchema, descriptor: onlineAssetDescriptorSchema }),
  'online.asset.refresh': z.strictObject({ asset: automationAssetSummarySchema, descriptor: onlineAssetDescriptorSchema }),
  'online.asset.download-video': z.strictObject({ asset: automationAssetSummarySchema }),
  'online.asset.save-frame': z.strictObject({ asset: automationAssetSummarySchema }),
  'asset.import-from-url': z.strictObject({ asset: automationAssetSummarySchema, duplicate: z.boolean() }),
  'asset.text.read': z.strictObject({
    assetId: nonBlankString,
    revisionId: nonBlankString,
    content: z.string(),
    truncated: z.boolean(),
    byteSize: z.number().int().nonnegative(),
    lineCount: z.number().int().positive(),
    editable: z.boolean(),
    mimeType: z.string(),
  }),
  'asset.text.save': z.strictObject({
    asset: automationAssetSummarySchema,
    revisionId: nonBlankString,
    byteSize: z.number().int().nonnegative(),
    lineCount: z.number().int().positive(),
  }),
  'asset.zip.list': z.strictObject({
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
  'asset.zip.read-entry': z.strictObject({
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
  'asset.search': assetSearchAutomationResultSchema,
  'asset.rating.set': z.strictObject({
    updatedCount: z.number().int().nonnegative(),
    skipped: z.array(tagOperationSkipSchema),
  }),
  'asset.paths.copy': z.strictObject({ copiedCount: z.number().int().nonnegative() }),
  'asset.copy': z.union([
    z.strictObject({
      copiedCount: z.number().int().nonnegative(),
      skippedCount: z.number().int().nonnegative(),
      operationId: nonBlankString.nullable(),
      assets: z.array(assetSummarySchema),
    }),
    dryRunMutationResultSchema,
  ]),
  'asset.refresh': z.strictObject({
    changedCount: z.number().int().nonnegative(),
    missingCount: z.number().int().nonnegative(),
    assets: z.array(assetSummarySchema),
  }),
  'asset.trash': z.strictObject({ trashedCount: z.number().int().nonnegative(), operationId: nonBlankString }),
  'asset.delete-permanent': z.strictObject({
    deletedCount: z.number().int().nonnegative(),
    skippedCount: z.number().int().nonnegative(),
    skippedReasons: z.array(nonBlankString),
  }),
  'asset.content.replace': z.strictObject({
    assetId: nonBlankString,
    revisionId: nonBlankString,
    byteSize: z.number().int().nonnegative(),
  }),
  'asset.content.stage': z.strictObject({
    stagingToken: nonBlankString,
    assetId: nonBlankString,
    byteSize: z.number().int().nonnegative(),
    complete: z.boolean(),
  }),
  'asset.content.replace-batch': z.strictObject({
    operationId: nonBlankString,
    items: z.array(z.strictObject({
      assetId: nonBlankString,
      revisionId: nonBlankString,
      byteSize: z.number().int().nonnegative(),
    })).min(1),
  }),
  'asset.content.read': z.strictObject({
    assetId: nonBlankString,
    revisionId: nonBlankString,
    byteSize: z.number().int().nonnegative(),
    dataBase64: z.string(),
    truncated: z.boolean(),
    mimeType: z.string().nullable(),
  }),
  'asset.move': z.union([
    z.strictObject({
      movedCount: z.number().int().nonnegative(),
      skippedCount: z.number().int().nonnegative(),
      operationId: nonBlankString.nullable(),
    }),
    dryRunMutationResultSchema,
  ]),
  'asset.rename-file': z.strictObject({ assetId: nonBlankString, name: nonBlankString }),
  'asset.rename-files': z.union([
    z.strictObject({
      renamedCount: z.number().int().nonnegative(),
      skipped: z.array(z.strictObject({
        assetId: nonBlankString,
        reason: z.enum(['asset_not_found', 'asset_unavailable', 'name_conflict', 'invalid_name']),
      })),
    }),
    dryRunMutationResultSchema,
  ]),
  'asset.list-trash': paginatedResultSchema(automationAssetSummarySchema),
  'asset.restore': z.strictObject({
    restoredCount: z.number().int().nonnegative(),
    assets: z.array(automationAssetSummarySchema),
  }),
  'asset.restore-preview': z.strictObject({ hasNameConflicts: z.boolean() }),
  'asset.restore-if-original-vacant': z.union([
    z.strictObject({
      restoredCount: z.number().int().nonnegative(),
      skippedCount: z.number().int().nonnegative(),
      skipped: z.array(z.strictObject({
        assetId: nonBlankString,
        reason: z.enum(['original_folder_missing', 'name_conflict', 'trash_file_missing']),
      })),
    }),
    dryRunMutationResultSchema,
  ]),
  'asset.relink': z.strictObject({
    asset: automationAssetSummarySchema,
    batchFollowUpRoot: z.string().min(1),
  }),
  'asset.relink-batch.preview': z.strictObject({
    previewId: nonBlankString.optional(),
    matchedCount: z.number().int().nonnegative(),
    unmatchedCount: z.number().int().nonnegative(),
    totalCount: z.number().int().nonnegative(),
    examples: z.array(z.strictObject({
      relativeFilePath: portableRelativePathSchema,
      matched: z.boolean(),
    })).max(8),
  }),
  'asset.relink-batch.apply': z.strictObject({
    restoredCount: z.number().int().nonnegative(),
    unchangedMissingCount: z.number().int().nonnegative(),
    assets: z.array(automationAssetSummarySchema),
  }),
  'asset.palette.aggregate-recent': z.strictObject({
    days: z.number().int().positive(),
    assetCount: z.number().int().nonnegative(),
    paletteAssetCount: z.number().int().nonnegative(),
    colors: z.array(z.strictObject({
      hex: z.string().regex(/^#[0-9A-F]{6}$/u),
      weight: z.number().min(0).max(1),
      assetCount: z.number().int().positive(),
    })),
  }),
} as const;

export type DomainB1CommandId = keyof typeof domainB1CommandInputSchemas;
export type DomainB1CommandInput<Id extends DomainB1CommandId> = z.infer<(typeof domainB1CommandInputSchemas)[Id]>;
export type DomainB1CommandResult<Id extends DomainB1CommandId> = z.infer<(typeof domainB1CommandResultSchemas)[Id]>;

interface DomainB1CommandDescriptor<Id extends DomainB1CommandId = DomainB1CommandId> {
  commandId: Id;
  apiVersion: typeof AUTOMATION_API_VERSION;
  summary: string;
  deprecated: false;
  inputSchema: (typeof domainB1CommandInputSchemas)[Id];
  resultSchema: (typeof domainB1CommandResultSchemas)[Id];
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
    input: DomainB1CommandInput<Id>,
    plan?: AutomationFileOperationPlanProof,
  ): WorkerCommand;
  projectResult(
    result: WorkerResult,
    libraryId: string,
    input: DomainB1CommandInput<Id>,
  ): DomainB1CommandResult<Id> | undefined;
}

function defineWriteDescriptor<Id extends DomainB1CommandId>(
  descriptor: DomainB1CommandDescriptor<Id>,
): UntypedAutomationCommandDescriptor {
  return descriptor as unknown as UntypedAutomationCommandDescriptor;
}

function defineReadDescriptor<Id extends DomainB1CommandId>(
  descriptor: Omit<
    DomainB1CommandDescriptor<Id>,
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

export const domainB1CommandDescriptors: readonly UntypedAutomationCommandDescriptor[] = [
  defineWriteDescriptor({
    commandId: 'asset.metadata.set-many',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '原子批量更新资产的描述、评分、收藏、来源页、作者与序列图（Sprite Sheet）参数。',
    deprecated: false,
    inputSchema: domainB1CommandInputSchemas['asset.metadata.set-many'],
    resultSchema: domainB1CommandResultSchemas['asset.metadata.set-many'],
    workerResultSchema: assetMetadataBatchSetWorkerResultSchema,
    requiredCapabilities: ['library.read', 'asset.read', 'metadata.read', 'metadata.write'],
    allowedSources: allInteractiveSources,
    impact: 'metadata-write',
    targetScope: 'asset-set',
    supportsBatch: true,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: false,
    supportsUndo: false,
    history: { policy: 'reversible', recipeKind: 'asset-metadata-batch-snapshot', group: 'single-command' },
    atomicity: 'single-transaction',
    approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_asset_metadata_set_many', outputLimit: AUTOMATION_MAX_PAGE_SIZE },
    toWorkerCommand: (libraryId, input: DomainB1CommandInput<'asset.metadata.set-many'>) => ({
      type: 'asset.metadata.set-many',
      libraryId,
      items: input.items.map((item) => ({
        assetId: item.assetId,
        expectedVersion: item.expectedVersion,
        ...(item.description === undefined ? {} : { description: item.description ?? '' }),
        ...(item.rating === undefined ? {} : { rating: item.rating }),
        ...(item.favorite === undefined ? {} : { favorite: item.favorite }),
        ...(item.sourcePageUrl === undefined ? {} : { sourcePageUrl: item.sourcePageUrl ?? '' }),
        ...(item.author === undefined ? {} : { author: item.author ?? '' }),
        ...(item.spriteSheet === undefined ? {} : { spriteSheet: item.spriteSheet }),
      })),
    } as WorkerCommand),
    projectResult: (result) => assetMetadataBatchSetWorkerResultSchema.safeParse(result).data?.metadata,
  }),
  defineWriteDescriptor({
    commandId: 'asset.rating.set',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '批量设置资产评分（0–5）。',
    deprecated: false,
    inputSchema: domainB1CommandInputSchemas['asset.rating.set'],
    resultSchema: domainB1CommandResultSchemas['asset.rating.set'],
    workerResultSchema: assetRatingWorkerResultSchema,
    requiredCapabilities: ['library.read', 'asset.read', 'metadata.write'],
    allowedSources: allInteractiveSources,
    impact: 'metadata-write',
    targetScope: 'asset-set',
    supportsBatch: true,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: false,
    supportsUndo: false,
    history: { policy: 'reversible', recipeKind: 'asset-metadata-batch-snapshot', group: 'single-command' },
    atomicity: 'single-transaction',
    approvalPolicy: 'execution',
    mcp: { public: false, toolName: 'serpent_asset_rating_set', outputLimit: AUTOMATION_MAX_PAGE_SIZE },
    toWorkerCommand: (libraryId, input: DomainB1CommandInput<'asset.rating.set'>) => ({
      type: 'asset.rating.set', libraryId, assetIds: input.assetIds, rating: input.rating,
    }),
    projectResult: (result) => {
      const parsed = assetRatingWorkerResultSchema.safeParse(result);
      return parsed.success ? { updatedCount: parsed.data.updatedCount, skipped: parsed.data.skipped } : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'asset.paths.copy',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '将一组资产的真实文件路径复制到系统剪贴板；路径不会返回给脚本。',
    deprecated: false,
    inputSchema: domainB1CommandInputSchemas['asset.paths.copy'],
    resultSchema: domainB1CommandResultSchemas['asset.paths.copy'],
    workerResultSchema: mediaAssetPathsWorkerResultSchema,
    requiredCapabilities: ['library.read', 'asset.read', 'clipboard.write'],
    allowedSources: allInteractiveSources,
    impact: 'external-effect',
    targetScope: 'asset-set',
    supportsBatch: true,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: false,
    supportsUndo: false,
    atomicity: 'best-effort',
    approvalPolicy: 'execution',
    mcp: { public: false, toolName: 'serpent_asset_paths_copy', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainB1CommandInput<'asset.paths.copy'>) => ({
      type: 'media.get-asset-paths', libraryId, assetIds: input.assetIds,
    }),
    projectResult: (result) => {
      const parsed = mediaAssetPathsWorkerResultSchema.safeParse(result);
      return parsed.success ? { copiedCount: parsed.data.assetIds.length } : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'asset.trash',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '将托管资产移入 Serpent 回收站；不会永久删除文件。',
    deprecated: false,
    inputSchema: domainB1CommandInputSchemas['asset.trash'],
    resultSchema: domainB1CommandResultSchemas['asset.trash'],
    workerResultSchema: assetTrashWorkerResultSchema,
    requiredCapabilities: ['library.read', 'asset.read', 'trash.write'],
    allowedSources: allInteractiveSources,
    impact: 'file-write',
    targetScope: 'asset-set',
    supportsBatch: true,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: false,
    supportsUndo: true,
    history: { policy: 'reversible', recipeKind: 'asset-trash', group: 'single-command' },
    atomicity: 'recoverable-file-operation',
    approvalPolicy: 'plan',
    mcp: { public: false, toolName: 'serpent_asset_trash', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainB1CommandInput<'asset.trash'>, plan) => ({
      type: 'asset.trash',
      libraryId,
      assetIds: input.assetIds,
      ...(plan === undefined ? {} : { automationPlan: plan }),
    }),
    projectResult: (result) => {
      const parsed = assetTrashWorkerResultSchema.safeParse(result);
      return parsed.success ? { trashedCount: parsed.data.trashedCount, operationId: parsed.data.operationId } : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'asset.delete-permanent',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '从应用回收站永久删除所选资产；文件不进入磁盘回收站，不可恢复。',
    deprecated: false,
    inputSchema: domainB1CommandInputSchemas['asset.delete-permanent'],
    resultSchema: domainB1CommandResultSchemas['asset.delete-permanent'],
    workerResultSchema: assetDeletePermanentWorkerResultSchema,
    requiredCapabilities: ['library.read', 'asset.read', 'trash.write'],
    allowedSources: ['mcp'],
    impact: 'destructive',
    targetScope: 'asset-set',
    supportsBatch: true,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: false,
    supportsUndo: false,
    history: { policy: 'barrier' },
    atomicity: 'best-effort',
    approvalPolicy: 'none',
    criticalOperation: true,
    mcp: { public: false, toolName: 'serpent_asset_delete_permanent', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainB1CommandInput<'asset.delete-permanent'>) => ({
      type: 'asset.delete-permanent', libraryId, assetIds: input.assetIds,
    }),
    projectResult: (result) => {
      const parsed = assetDeletePermanentWorkerResultSchema.safeParse(result);
      return parsed.success
        ? { deletedCount: parsed.data.deletedCount, skippedCount: parsed.data.skippedCount, skippedReasons: parsed.data.skippedReasons }
        : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'asset.content.replace',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '原地替换托管资产的文件内容（可选同时原子更新文件名/扩展名）；需本机计划确认。',
    deprecated: false,
    inputSchema: domainB1CommandInputSchemas['asset.content.replace'],
    resultSchema: domainB1CommandResultSchemas['asset.content.replace'],
    workerResultSchema: assetContentReplaceWorkerResultSchema,
    requiredCapabilities: ['library.read', 'asset.read', 'content.write'],
    allowedSources: allInteractiveSources,
    impact: 'file-write',
    targetScope: 'asset',
    supportsBatch: false,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: false,
    supportsUndo: false,
    atomicity: 'recoverable-file-operation',
    approvalPolicy: 'plan',
    mcp: { public: false, toolName: 'serpent_asset_content_replace', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainB1CommandInput<'asset.content.replace'>, plan) => ({
      type: 'asset.content.replace',
      libraryId,
      assetId: input.assetId,
      dataBase64: input.dataBase64,
      ...(input.newFileName === undefined ? {} : { newFileName: input.newFileName }),
      ...(input.expectedRevisionId === undefined ? {} : { expectedRevisionId: input.expectedRevisionId }),
      ...(plan === undefined ? {} : { automationPlan: plan }),
    }),
    projectResult: (result) => {
      const parsed = assetContentReplaceWorkerResultSchema.safeParse(result);
      return parsed.success
        ? { assetId: parsed.data.assetId, revisionId: parsed.data.revisionId, byteSize: parsed.data.byteSize }
        : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'asset.content.stage',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '以有界分块将待替换内容写入 Worker-owned staging；不会修改资产。',
    deprecated: false,
    inputSchema: domainB1CommandInputSchemas['asset.content.stage'],
    resultSchema: domainB1CommandResultSchemas['asset.content.stage'],
    workerResultSchema: assetContentStageWorkerResultSchema,
    requiredCapabilities: ['library.read', 'asset.read', 'content.write'],
    allowedSources: allInteractiveSources,
    impact: 'file-write',
    targetScope: 'asset',
    supportsBatch: false,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: false,
    supportsUndo: false,
    atomicity: 'best-effort',
    approvalPolicy: 'none',
    mcp: { public: false, toolName: 'serpent_asset_content_stage', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainB1CommandInput<'asset.content.stage'>) => ({
      type: 'asset.content.stage',
      libraryId,
      assetId: input.assetId,
      ...(input.stagingToken === undefined ? {} : { stagingToken: input.stagingToken }),
      dataBase64: input.dataBase64,
      complete: input.complete,
    }),
    projectResult: (result) => {
      const parsed = assetContentStageWorkerResultSchema.safeParse(result);
      return parsed.success
        ? { stagingToken: parsed.data.stagingToken, assetId: parsed.data.assetId, byteSize: parsed.data.byteSize, complete: parsed.data.complete }
        : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'asset.content.replace-batch',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '统一预检并一次确认后批量替换托管资产内容（可选同时原子更新每项文件名/扩展名）。',
    deprecated: false,
    inputSchema: domainB1CommandInputSchemas['asset.content.replace-batch'],
    resultSchema: domainB1CommandResultSchemas['asset.content.replace-batch'],
    workerResultSchema: assetContentReplaceBatchWorkerResultSchema,
    requiredCapabilities: ['library.read', 'asset.read', 'content.write'],
    allowedSources: allInteractiveSources,
    impact: 'file-write',
    targetScope: 'asset-set',
    supportsBatch: true,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: false,
    supportsUndo: false,
    atomicity: 'recoverable-file-operation',
    approvalPolicy: 'plan',
    mcp: { public: false, toolName: 'serpent_asset_content_replace_batch', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainB1CommandInput<'asset.content.replace-batch'>, plan) => ({
      type: 'asset.content.replace-batch',
      libraryId,
      items: input.items,
      ...(plan === undefined ? {} : { automationPlan: plan }),
    }),
    projectResult: (result) => {
      const parsed = assetContentReplaceBatchWorkerResultSchema.safeParse(result);
      return parsed.success ? { operationId: parsed.data.operationId, items: parsed.data.items } : undefined;
    },
  }),
  defineReadDescriptor({
    commandId: 'asset.content.read',
    summary: '读取托管资产的有界文件内容（支持 offsetBytes 分块偏移），不返回文件路径。',
    inputSchema: domainB1CommandInputSchemas['asset.content.read'],
    resultSchema: domainB1CommandResultSchemas['asset.content.read'],
    workerResultSchema: assetContentReadWorkerResultSchema,
    requiredCapabilities: ['library.read', 'asset.read', 'content.read'],
    allowedSources: allReadSources,
    targetScope: 'asset',
    supportsBatch: false,
    mcp: { public: false, toolName: 'serpent_asset_content_read', outputLimit: 1 },
    toWorkerCommand: (libraryId, input) => ({
      type: 'asset.content.read',
      libraryId,
      assetId: input.assetId,
      ...(input.maxBytes === undefined ? {} : { maxBytes: input.maxBytes }),
      ...(input.offsetBytes === undefined ? {} : { offsetBytes: input.offsetBytes }),
    }),
    projectResult: (result) => {
      const parsed = assetContentReadWorkerResultSchema.safeParse(result);
      return parsed.success
        ? {
          assetId: parsed.data.assetId,
          revisionId: parsed.data.revisionId,
          byteSize: parsed.data.byteSize,
          dataBase64: parsed.data.dataBase64,
          truncated: parsed.data.truncated,
          mimeType: parsed.data.mimeType,
        }
        : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'asset.move',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '将托管资产移动到目标文件夹；支持 dryRun 冲突预检，执行需本机计划确认。',
    deprecated: false,
    inputSchema: domainB1CommandInputSchemas['asset.move'],
    resultSchema: domainB1CommandResultSchemas['asset.move'],
    workerResultSchema: z.union([assetMoveWorkerResultSchema, automationFileOperationPlannedWorkerResultSchema]),
    requiredCapabilities: ['library.read', 'asset.read', 'folder.read', 'file.move'],
    allowedSources: allInteractiveSources,
    impact: 'file-write',
    targetScope: 'asset-set',
    supportsBatch: true,
    supportsDryRun: true,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: false,
    supportsUndo: true,
    history: { policy: 'reversible', recipeKind: 'managed-asset-move', group: 'single-command' },
    atomicity: 'recoverable-file-operation',
    approvalPolicy: 'plan',
    mcp: { public: false, toolName: 'serpent_asset_move', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainB1CommandInput<'asset.move'>, plan) => (
      input.dryRun === true
        ? {
          type: 'automation.file-operation-plan',
          libraryId,
          operation: 'move',
          assetIds: input.assetIds,
          targetFolderId: input.targetFolderId,
          ...(input.conflictStrategy === undefined ? {} : { conflictStrategy: input.conflictStrategy }),
        }
        : {
          type: 'asset.move',
          libraryId,
          assetIds: input.assetIds,
          targetFolderId: input.targetFolderId,
          ...(input.conflictStrategy === undefined ? {} : { conflictStrategy: input.conflictStrategy }),
          ...(plan === undefined ? {} : { automationPlan: plan }),
        }
    ),
    projectResult: (result) => {
      const planned = projectPlannedDryRun(result);
      if (planned) return planned;
      const parsed = assetMoveWorkerResultSchema.safeParse(result);
      return parsed.success
        ? { movedCount: parsed.data.movedCount, skippedCount: parsed.data.skippedCount, operationId: parsed.data.operationId }
        : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'asset.rename-file',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '重命名一项资产的真实文件；可只改主文件名并保留扩展名，或传入完整文件名以改变扩展名。',
    deprecated: false,
    inputSchema: domainB1CommandInputSchemas['asset.rename-file'],
    resultSchema: domainB1CommandResultSchemas['asset.rename-file'],
    workerResultSchema: assetRenameWorkerResultSchema,
    requiredCapabilities: ['library.read', 'asset.read', 'file.rename'],
    allowedSources: allInteractiveSources,
    impact: 'file-write',
    targetScope: 'asset',
    supportsBatch: false,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: false,
    supportsUndo: false,
    history: { policy: 'reversible', recipeKind: 'asset-rename', group: 'single-command' },
    atomicity: 'recoverable-file-operation',
    approvalPolicy: 'plan',
    mcp: { public: false, toolName: 'serpent_asset_rename_file', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainB1CommandInput<'asset.rename-file'>, plan) => ({
      type: 'asset.rename-file',
      libraryId,
      assetId: input.assetId,
      ...(input.newFileName === undefined ? { newBaseName: input.newBaseName } : { newFileName: input.newFileName }),
      ...(plan === undefined ? {} : { automationPlan: plan }),
    }),
    projectResult: (result) => {
      const parsed = assetRenameWorkerResultSchema.safeParse(result);
      return parsed.success ? { assetId: parsed.data.asset.assetId, name: parsed.data.asset.displayName } : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'asset.rename-files',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '以一次确认批量重命名真实文件（支持 dryRun 冲突预检）；每项保留原扩展名并返回跳过原因。',
    deprecated: false,
    inputSchema: domainB1CommandInputSchemas['asset.rename-files'],
    resultSchema: domainB1CommandResultSchemas['asset.rename-files'],
    workerResultSchema: z.union([assetRenameFilesWorkerResultSchema, automationFileOperationPlannedWorkerResultSchema]),
    requiredCapabilities: ['library.read', 'asset.read', 'file.rename'],
    allowedSources: allInteractiveSources,
    impact: 'file-write',
    targetScope: 'asset-set',
    supportsBatch: true,
    supportsDryRun: true,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: false,
    supportsUndo: false,
    history: { policy: 'reversible', recipeKind: 'asset-rename', group: 'single-command' },
    atomicity: 'recoverable-file-operation',
    approvalPolicy: 'plan',
    mcp: { public: false, toolName: 'serpent_asset_rename_files', outputLimit: AUTOMATION_MAX_PAGE_SIZE },
    toWorkerCommand: (libraryId, input: DomainB1CommandInput<'asset.rename-files'>, plan) => (
      input.dryRun === true
        ? {
          type: 'automation.file-operation-plan',
          libraryId,
          operation: 'rename-files',
          assetIds: input.items.map((item) => item.assetId),
          renameItems: input.items,
        }
        : {
          type: 'asset.rename-files',
          libraryId,
          items: input.items,
          ...(plan === undefined ? {} : { automationPlan: plan }),
        }
    ),
    projectResult: (result) => {
      const planned = projectPlannedDryRun(result);
      if (planned) return planned;
      const parsed = assetRenameFilesWorkerResultSchema.safeParse(result);
      return parsed.success ? { renamedCount: parsed.data.renamedCount, skipped: parsed.data.skipped } : undefined;
    },
  }),
  defineReadDescriptor({
    commandId: 'asset.list-trash',
    summary: '列出回收站中的资产。',
    inputSchema: domainB1CommandInputSchemas['asset.list-trash'],
    resultSchema: domainB1CommandResultSchemas['asset.list-trash'],
    workerResultSchema: assetListTrashWorkerResultSchema,
    requiredCapabilities: ['library.read', 'asset.read'],
    allowedSources: allReadSources,
    targetScope: 'library',
    supportsBatch: false,
    mcp: { public: false, toolName: 'serpent_asset_list_trash', outputLimit: AUTOMATION_MAX_PAGE_SIZE },
    toWorkerCommand: (libraryId) => ({ type: 'asset.list-trash', libraryId }),
    projectResult: (result, _libraryId, input) => {
      const parsed = assetListTrashWorkerResultSchema.safeParse(result);
      return parsed.success ? pageFromCompleteList(parsed.data.assets.map(automationAssetSummary), input) : undefined;
    },
  }),
  defineReadDescriptor({
    commandId: 'asset.restore-preview',
    summary: '预检回收站资产恢复到目标文件夹是否会发生重名冲突。',
    inputSchema: domainB1CommandInputSchemas['asset.restore-preview'],
    resultSchema: domainB1CommandResultSchemas['asset.restore-preview'],
    workerResultSchema: assetRestorePreviewWorkerResultSchema,
    requiredCapabilities: ['asset.read'],
    allowedSources: allReadSources,
    targetScope: 'asset-set',
    supportsBatch: true,
    mcp: { public: true, toolName: 'serpent_asset_restore_preview', outputLimit: 1 },
    toWorkerCommand: (libraryId, input) => ({
      type: 'asset.restore-preview',
      libraryId,
      assetIds: input.assetIds,
      ...(input.targetFolderId === undefined ? {} : { targetFolderId: input.targetFolderId }),
    }),
    projectResult: (result) => {
      const parsed = assetRestorePreviewWorkerResultSchema.safeParse(result);
      return parsed.success ? { hasNameConflicts: parsed.data.hasNameConflicts } : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'asset.restore-if-original-vacant',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '仅在原始文件夹仍存在且原文件名未被占用时从回收站恢复资产（支持 dryRun 预检）。',
    deprecated: false,
    inputSchema: domainB1CommandInputSchemas['asset.restore-if-original-vacant'],
    resultSchema: domainB1CommandResultSchemas['asset.restore-if-original-vacant'],
    workerResultSchema: z.union([assetRestoreIfOriginalVacantWorkerResultSchema, automationFileOperationPlannedWorkerResultSchema]),
    requiredCapabilities: ['library.read', 'asset.read', 'trash.write'],
    allowedSources: allInteractiveSources,
    impact: 'file-write',
    targetScope: 'asset-set',
    supportsBatch: true,
    supportsDryRun: true,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: false,
    supportsUndo: false,
    atomicity: 'recoverable-file-operation',
    approvalPolicy: 'plan',
    mcp: { public: false, toolName: 'serpent_asset_restore_if_original_vacant', outputLimit: AUTOMATION_MAX_PAGE_SIZE },
    toWorkerCommand: (libraryId, input: DomainB1CommandInput<'asset.restore-if-original-vacant'>, plan) => (
      input.dryRun === true
        ? {
          type: 'automation.file-operation-plan',
          libraryId,
          operation: 'restore-if-original-vacant',
          assetIds: input.assetIds,
        }
        : {
          type: 'asset.restore-if-original-vacant',
          libraryId,
          assetIds: input.assetIds,
          ...(plan === undefined ? {} : { automationPlan: plan }),
        }
    ),
    projectResult: (result) => {
      const planned = projectPlannedDryRun(result);
      if (planned) return planned;
      const parsed = assetRestoreIfOriginalVacantWorkerResultSchema.safeParse(result);
      return parsed.success
        ? { restoredCount: parsed.data.restoredCount, skippedCount: parsed.data.skippedCount, skipped: parsed.data.skipped }
        : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'asset.restore',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '从回收站恢复资产，并支持指定目标文件夹和重名冲突策略。',
    deprecated: false,
    inputSchema: domainB1CommandInputSchemas['asset.restore'],
    resultSchema: domainB1CommandResultSchemas['asset.restore'],
    workerResultSchema: assetRestoredWorkerResultSchema,
    requiredCapabilities: ['library.read', 'asset.read', 'trash.write'],
    allowedSources: allInteractiveSources,
    impact: 'file-write',
    targetScope: 'asset-set',
    supportsBatch: true,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: false,
    supportsUndo: false,
    atomicity: 'recoverable-file-operation',
    approvalPolicy: 'execution',
    mcp: { public: false, toolName: 'serpent_asset_restore', outputLimit: AUTOMATION_MAX_PAGE_SIZE },
    toWorkerCommand: (libraryId, input: DomainB1CommandInput<'asset.restore'>) => ({
      type: 'asset.restore',
      libraryId,
      assetIds: input.assetIds,
      ...(input.targetFolderId !== undefined ? { targetFolderId: input.targetFolderId } : {}),
      ...(input.conflictStrategy !== undefined ? { conflictStrategy: input.conflictStrategy } : {}),
    }),
    projectResult: (result) => {
      const parsed = assetRestoredWorkerResultSchema.safeParse(result);
      return parsed.success
        ? { restoredCount: parsed.data.restoredCount, assets: parsed.data.assets.map(automationAssetSummary) }
        : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'asset.relink',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '将失联资产重新链接到新的本地文件路径。',
    deprecated: false,
    inputSchema: domainB1CommandInputSchemas['asset.relink'],
    resultSchema: domainB1CommandResultSchemas['asset.relink'],
    workerResultSchema: assetRelinkedWorkerResultSchema,
    requiredCapabilities: ['library.read', 'asset.read', 'file.move'],
    allowedSources: allInteractiveSources,
    impact: 'file-write',
    targetScope: 'asset',
    supportsBatch: false,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: false,
    supportsUndo: false,
    atomicity: 'recoverable-file-operation',
    approvalPolicy: 'execution',
    mcp: { public: false, toolName: 'serpent_asset_relink', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainB1CommandInput<'asset.relink'>) => ({
      type: 'asset.relink', libraryId, assetId: input.assetId, newAbsolutePath: input.newAbsolutePath,
    }),
    projectResult: (result, _libraryId, input) => {
      const parsed = assetRelinkedWorkerResultSchema.safeParse(result);
      return parsed.success
        ? {
          asset: automationAssetSummary(parsed.data.asset),
          batchFollowUpRoot: redactBatchFollowUpRoot(parsed.data.batchFollowUpRoot, input.newAbsolutePath),
        }
        : undefined;
    },
  }),
  defineReadDescriptor({
    commandId: 'asset.relink-batch.preview',
    summary: '在候选新根目录下预检可批量找回的失联资产数量与相对路径示例（不泄露宿主绝对路径）。',
    inputSchema: domainB1CommandInputSchemas['asset.relink-batch.preview'],
    resultSchema: domainB1CommandResultSchemas['asset.relink-batch.preview'],
    workerResultSchema: assetRelinkBatchPreviewWorkerResultSchema,
    requiredCapabilities: ['asset.read'],
    allowedSources: lifecycleSources,
    targetScope: 'library',
    supportsBatch: true,
    mcp: { public: true, toolName: 'serpent_asset_relink_batch_preview', outputLimit: 8 },
    toWorkerCommand: (libraryId, input) => ({
      type: 'asset.relink-batch.preview', libraryId, newRootPath: input.newRootPath,
    }),
    projectResult: (result) => {
      const parsed = assetRelinkBatchPreviewWorkerResultSchema.safeParse(result);
      return parsed.success
        ? {
          matchedCount: parsed.data.matchedCount,
          unmatchedCount: parsed.data.unmatchedCount,
          totalCount: parsed.data.totalCount,
          examples: parsed.data.examples,
        }
        : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'asset.relink-batch.apply',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '按候选新根目录或预检 previewId 批量找回失联资产并可选保留现有元数据。',
    deprecated: false,
    inputSchema: domainB1CommandInputSchemas['asset.relink-batch.apply'],
    resultSchema: domainB1CommandResultSchemas['asset.relink-batch.apply'],
    workerResultSchema: assetRelinkBatchAppliedWorkerResultSchema,
    requiredCapabilities: ['asset.read', 'file.move'],
    allowedSources: lifecycleSources,
    impact: 'file-write',
    targetScope: 'asset-set',
    supportsBatch: true,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: false,
    supportsUndo: false,
    atomicity: 'recoverable-file-operation',
    approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_asset_relink_batch_apply', outputLimit: AUTOMATION_MAX_PAGE_SIZE },
    toWorkerCommand: (libraryId, input: DomainB1CommandInput<'asset.relink-batch.apply'>) => {
      if (!input.newRootPath) {
        throw new Error('asset.relink-batch.apply with previewId must be resolved by Main domain-b-host-handlers before Worker dispatch.');
      }
      return {
        type: 'asset.relink-batch.apply',
        libraryId,
        newRootPath: input.newRootPath,
        keepMetadata: input.keepMetadata,
      };
    },
    projectResult: (result) => {
      const parsed = assetRelinkBatchAppliedWorkerResultSchema.safeParse(result);
      return parsed.success
        ? {
          restoredCount: parsed.data.restoredCount,
          unchangedMissingCount: parsed.data.unchangedMissingCount,
          assets: parsed.data.assets.map(automationAssetSummary),
        }
        : undefined;
    },
  }),
  defineReadDescriptor({
    commandId: 'asset.palette.aggregate-recent',
    summary: '汇总近期新增资产已经提取出的自动色卡，不会触发新的色卡任务。',
    inputSchema: domainB1CommandInputSchemas['asset.palette.aggregate-recent'],
    resultSchema: domainB1CommandResultSchemas['asset.palette.aggregate-recent'],
    workerResultSchema: recentPaletteWorkerResultSchema,
    requiredCapabilities: ['library.read', 'asset.read', 'metadata.read'],
    allowedSources: allReadSources,
    targetScope: 'library',
    supportsBatch: false,
    mcp: { public: false, toolName: 'serpent_asset_palette_aggregate_recent', outputLimit: 24 },
    toWorkerCommand: (libraryId, input) => ({
      type: 'asset.palette.aggregate-recent', libraryId, days: input.days, limit: input.limit,
    }),
    projectResult: (result) => {
      const parsed = recentPaletteWorkerResultSchema.safeParse(result);
      return parsed.success
        ? {
          days: parsed.data.days,
          assetCount: parsed.data.assetCount,
          paletteAssetCount: parsed.data.paletteAssetCount,
          colors: parsed.data.colors,
        }
        : undefined;
    },
  }),
  defineReadDescriptor({
    commandId: 'asset.list',
    summary: '列出指定文件夹或资源库范围内的资产（支持 showIgnored 显示被忽略项）。',
    inputSchema: domainB1CommandInputSchemas['asset.list'],
    resultSchema: domainB1CommandResultSchemas['asset.list'],
    workerResultSchema: assetListWorkerResultSchema,
    requiredCapabilities: ['library.read', 'asset.read'],
    allowedSources: allReadSources,
    targetScope: 'library',
    supportsBatch: true,
    mcp: { public: true, toolName: 'serpent_asset_list', outputLimit: 200 },
    toWorkerCommand: (libraryId, input) => ({
      type: 'asset.list',
      ...(input.orderOnly ? { orderOnly: input.orderOnly } : {}),
      libraryId,
      recursive: input.recursive,
      ...(input.showIgnored === undefined ? {} : { showIgnored: input.showIgnored }),
      ...(input.folderId === undefined ? {} : { folderId: input.folderId }),
      ...(input.assetIds === undefined ? {} : { assetIds: input.assetIds }),
    }),
    projectResult: (result, _libraryId, input) => {
      const parsed = assetListWorkerResultSchema.safeParse(result);
      if (!parsed.success) return undefined;
      return {
        ...pageFromCompleteList(parsed.data.assets.map(automationAssetSummary), input),
        ...(parsed.data.orderedIds ? { orderedIds: parsed.data.orderedIds } : {}),
      };
    },
  }),
  defineWriteDescriptor({
    commandId: 'asset.copy', apiVersion: AUTOMATION_API_VERSION, summary: '把一批托管资产复制到目标文件夹（支持 dryRun 冲突预检）。', deprecated: false,
    inputSchema: domainB1CommandInputSchemas['asset.copy'], resultSchema: domainB1CommandResultSchemas['asset.copy'],
    workerResultSchema: z.union([assetCopyWorkerResultSchema, automationFileOperationPlannedWorkerResultSchema]),
    requiredCapabilities: ['library.read', 'asset.read', 'folder.write'], allowedSources: allInteractiveSources, impact: 'file-write', targetScope: 'asset-set', supportsBatch: true,
    supportsDryRun: true, supportsIdempotencyKey: false, supportsCancellation: false, supportsDetach: true, supportsUndo: false, history: { policy: 'reversible', recipeKind: 'managed-asset-copy', group: 'single-command' }, atomicity: 'recoverable-file-operation', approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_asset_copy', outputLimit: AUTOMATION_MAX_PAGE_SIZE },
    toWorkerCommand: (libraryId, input: DomainB1CommandInput<'asset.copy'>) => (
      input.dryRun === true
        ? {
          type: 'automation.file-operation-plan',
          libraryId,
          operation: 'copy',
          assetIds: input.assetIds,
          targetFolderId: input.targetFolderId,
          ...(input.conflictStrategy === undefined ? {} : { conflictStrategy: input.conflictStrategy }),
        }
        : {
          type: 'asset.copy',
          libraryId,
          assetIds: input.assetIds,
          targetFolderId: input.targetFolderId,
          ...(input.conflictStrategy === undefined ? {} : { conflictStrategy: input.conflictStrategy }),
        }
    ),
    projectResult: (result) => {
      const planned = projectPlannedDryRun(result);
      if (planned) return planned;
      const parsed = assetCopyWorkerResultSchema.safeParse(result);
      return parsed.success
        ? { copiedCount: parsed.data.copiedCount, skippedCount: parsed.data.skippedCount, operationId: parsed.data.operationId, assets: parsed.data.assets }
        : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'asset.refresh', apiVersion: AUTOMATION_API_VERSION, summary: '重新扫描当前资源库的托管与链接资产。', deprecated: false,
    inputSchema: domainB1CommandInputSchemas['asset.refresh'], resultSchema: domainB1CommandResultSchemas['asset.refresh'], workerResultSchema: assetRefreshedWorkerResultSchema,
    requiredCapabilities: ['library.read', 'asset.read'], allowedSources: allInteractiveSources, impact: 'metadata-write', targetScope: 'library', supportsBatch: false,
    supportsDryRun: false, supportsIdempotencyKey: false, supportsCancellation: false, supportsDetach: true, supportsUndo: false, atomicity: 'best-effort', approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_asset_refresh', outputLimit: AUTOMATION_MAX_PAGE_SIZE },
    toWorkerCommand: (libraryId) => ({ type: 'asset.refresh', libraryId }),
    projectResult: (result) => {
      const parsed = assetRefreshedWorkerResultSchema.safeParse(result);
      return parsed.success ? { changedCount: parsed.data.changedCount, missingCount: parsed.data.missingCount, assets: parsed.data.assets } : undefined;
    },
  }),
  defineReadDescriptor({
    commandId: 'asset.metadata.get',
    summary: '读取一项资产的用户元数据、标签与序列图（Sprite Sheet）参数。',
    inputSchema: domainB1CommandInputSchemas['asset.metadata.get'],
    resultSchema: domainB1CommandResultSchemas['asset.metadata.get'],
    workerResultSchema: assetMetadataWorkerResultSchema,
    requiredCapabilities: ['library.read', 'asset.read', 'metadata.read'],
    allowedSources: allReadSources,
    targetScope: 'asset',
    supportsBatch: false,
    mcp: { public: true, toolName: 'serpent_asset_metadata_get', outputLimit: 1 },
    toWorkerCommand: (libraryId, input) => ({ type: 'asset.metadata.get', libraryId, assetId: input.assetId }),
    projectResult: (result) => assetMetadataWorkerResultSchema.safeParse(result).data,
  }),
  defineWriteDescriptor({
    commandId: 'asset.metadata.set',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '更新一项资产的用户元数据（描述、评分、收藏、来源页、作者与 Sprite Sheet 参数）。',
    deprecated: false,
    inputSchema: domainB1CommandInputSchemas['asset.metadata.set'],
    resultSchema: domainB1CommandResultSchemas['asset.metadata.set'],
    workerResultSchema: assetMetadataSetWorkerResultSchema,
    requiredCapabilities: ['library.read', 'asset.read', 'metadata.read', 'metadata.write'],
    allowedSources: allInteractiveSources,
    impact: 'metadata-write',
    targetScope: 'asset',
    supportsBatch: false,
    supportsDryRun: false,
    supportsIdempotencyKey: false,
    supportsCancellation: false,
    supportsDetach: false,
    supportsUndo: false,
    history: { policy: 'reversible', recipeKind: 'asset-metadata-snapshot', group: 'single-command' },
    atomicity: 'single-transaction',
    approvalPolicy: 'execution',
    mcp: { public: false, toolName: 'serpent_asset_metadata_set', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainB1CommandInput<'asset.metadata.set'>) => ({
      type: 'asset.metadata.set',
      libraryId,
      assetId: input.assetId,
      expectedVersion: input.expectedVersion,
      ...(input.description === undefined ? {} : { description: input.description ?? '' }),
      ...(input.rating === undefined ? {} : { rating: input.rating }),
      ...(input.favorite === undefined ? {} : { favorite: input.favorite }),
      ...(input.sourcePageUrl === undefined ? {} : { sourcePageUrl: input.sourcePageUrl ?? '' }),
      ...(input.author === undefined ? {} : { author: input.author ?? '' }),
      ...(input.spriteSheet === undefined ? {} : { spriteSheet: input.spriteSheet }),
    }),
    projectResult: (result) => assetMetadataSetWorkerResultSchema.safeParse(result).data?.metadata,
  }),
  defineReadDescriptor({
    commandId: 'asset.extracted-metadata.get',
    summary: '读取一项资产的已提取技术元数据。',
    inputSchema: domainB1CommandInputSchemas['asset.extracted-metadata.get'],
    resultSchema: domainB1CommandResultSchemas['asset.extracted-metadata.get'],
    workerResultSchema: assetExtractedMetadataWorkerResultSchema,
    requiredCapabilities: ['library.read', 'asset.read', 'metadata.read'],
    allowedSources: allReadSources,
    targetScope: 'asset',
    supportsBatch: false,
    mcp: { public: true, toolName: 'serpent_asset_extracted_metadata_get', outputLimit: 1 },
    toWorkerCommand: (libraryId, input) => ({ type: 'asset.extracted-metadata.get', libraryId, assetId: input.assetId }),
    projectResult: (result) => assetExtractedMetadataWorkerResultSchema.safeParse(result).data,
  }),
  defineReadDescriptor({
    commandId: 'asset.extracted-metadata.get-many',
    summary: '单次批量读取多达 500 项资产的已提取技术元数据。',
    inputSchema: domainB1CommandInputSchemas['asset.extracted-metadata.get-many'],
    resultSchema: domainB1CommandResultSchemas['asset.extracted-metadata.get-many'],
    workerResultSchema: assetExtractedMetadataManyWorkerResultSchema,
    requiredCapabilities: ['metadata.read'],
    allowedSources: allReadSources,
    targetScope: 'asset-set',
    supportsBatch: true,
    mcp: { public: true, toolName: 'serpent_asset_extracted_metadata_get_many', outputLimit: AUTOMATION_MAX_PAGE_SIZE },
    toWorkerCommand: (libraryId, input) => ({
      type: 'asset.extracted-metadata.get-many', libraryId, assetIds: input.assetIds,
    }),
    projectResult: (result) => {
      const parsed = assetExtractedMetadataManyWorkerResultSchema.safeParse(result);
      return parsed.success ? { items: parsed.data.items } : undefined;
    },
  }),
  defineReadDescriptor({
    commandId: 'asset.model-materials.get',
    summary: '读取 3D 模型资产的 PBR 材质球覆盖配置及贴图状态。',
    inputSchema: domainB1CommandInputSchemas['asset.model-materials.get'],
    resultSchema: domainB1CommandResultSchemas['asset.model-materials.get'],
    workerResultSchema: modelMaterialsWorkerResultSchema,
    requiredCapabilities: ['library.read', 'asset.read', 'metadata.read'],
    allowedSources: allReadSources,
    targetScope: 'asset',
    supportsBatch: false,
    mcp: { public: true, toolName: 'serpent_asset_model_materials_get', outputLimit: 1 },
    toWorkerCommand: (libraryId, input) => ({ type: 'model.materials.get', libraryId, assetId: input.assetId }),
    projectResult: (result) => redactModelMaterialsForAutomation(modelMaterialsWorkerResultSchema.safeParse(result).data?.materials),
  }),
  defineWriteDescriptor({
    commandId: 'asset.model-materials.set',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '设置 3D 模型指定材质槽的 PBR 工作流、贴图与标量参数，并可重新生成缩略图。',
    deprecated: false,
    inputSchema: domainB1CommandInputSchemas['asset.model-materials.set'],
    resultSchema: domainB1CommandResultSchemas['asset.model-materials.set'],
    workerResultSchema: modelMaterialsWorkerResultSchema,
    requiredCapabilities: ['library.read', 'asset.read', 'metadata.read', 'metadata.write'],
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
    mcp: { public: true, toolName: 'serpent_asset_model_materials_set', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainB1CommandInput<'asset.model-materials.set'>) => ({
      type: 'model.materials.set',
      libraryId,
      assetId: input.assetId,
      materialName: input.materialName,
      patch: input.patch,
      ...(input.regenerateThumbnail === undefined ? {} : { regenerateThumbnail: input.regenerateThumbnail }),
    }),
    projectResult: (result) => redactModelMaterialsForAutomation(modelMaterialsWorkerResultSchema.safeParse(result).data?.materials),
  }),
  defineWriteDescriptor({
    commandId: 'asset.model-materials.reset',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '重置 3D 模型资产指定或全部材质槽覆盖配置，恢复默认材质并可重新生成缩略图。',
    deprecated: false,
    inputSchema: domainB1CommandInputSchemas['asset.model-materials.reset'],
    resultSchema: domainB1CommandResultSchemas['asset.model-materials.reset'],
    workerResultSchema: modelMaterialsWorkerResultSchema,
    requiredCapabilities: ['library.read', 'asset.read', 'metadata.read', 'metadata.write'],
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
    mcp: { public: true, toolName: 'serpent_asset_model_materials_reset', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainB1CommandInput<'asset.model-materials.reset'>) => ({
      type: 'model.materials.reset',
      libraryId,
      assetId: input.assetId,
      ...(input.materialName === undefined ? {} : { materialName: input.materialName }),
      ...(input.regenerateThumbnail === undefined ? {} : { regenerateThumbnail: input.regenerateThumbnail }),
    }),
    projectResult: (result) => redactModelMaterialsForAutomation(modelMaterialsWorkerResultSchema.safeParse(result).data?.materials),
  }),
  defineWriteDescriptor({
    commandId: 'asset.cover.set',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '为非图像资产设置自定义封面图片（支持库内图片资产 ID、本地图片路径或 Base64 字节，写入前自动压缩）。',
    deprecated: false,
    inputSchema: domainB1CommandInputSchemas['asset.cover.set'],
    resultSchema: domainB1CommandResultSchemas['asset.cover.set'],
    workerResultSchema: assetCustomCoverUpdatedWorkerResultSchema,
    requiredCapabilities: ['library.read', 'asset.read', 'metadata.write'],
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
    mcp: { public: true, toolName: 'serpent_asset_cover_set', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainB1CommandInput<'asset.cover.set'>) => ({
      type: 'asset.custom-cover.set',
      libraryId,
      assetId: input.assetId,
      source: input.coverAssetId
        ? { kind: 'asset', coverAssetId: input.coverAssetId }
        : input.filePath
          ? { kind: 'file', filePath: input.filePath }
          : {
              kind: 'bytes',
              imageBase64: input.imageBase64!,
              ...(input.mimeType === undefined ? {} : { mimeType: input.mimeType }),
            },
    }),
    projectResult: (result) => {
      const parsed = assetCustomCoverUpdatedWorkerResultSchema.safeParse(result);
      return parsed.success
        ? {
            assetId: parsed.data.asset.assetId,
            artifactId: parsed.data.artifactId,
            width: parsed.data.width,
            height: parsed.data.height,
            byteSize: parsed.data.byteSize,
            mimeType: parsed.data.mimeType,
            hasCustomCover: true as const,
          }
        : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'asset.cover.clear',
    apiVersion: AUTOMATION_API_VERSION,
    summary: '清除非图像资产的自定义封面，恢复自动生成的缩略图或视频封面。',
    deprecated: false,
    inputSchema: domainB1CommandInputSchemas['asset.cover.clear'],
    resultSchema: domainB1CommandResultSchemas['asset.cover.clear'],
    workerResultSchema: assetCustomCoverClearedWorkerResultSchema,
    requiredCapabilities: ['library.read', 'asset.read', 'metadata.write'],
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
    mcp: { public: true, toolName: 'serpent_asset_cover_clear', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainB1CommandInput<'asset.cover.clear'>) => ({
      type: 'asset.custom-cover.clear',
      libraryId,
      assetId: input.assetId,
    }),
    projectResult: (result) => {
      const parsed = assetCustomCoverClearedWorkerResultSchema.safeParse(result);
      return parsed.success
        ? {
            assetId: parsed.data.asset.assetId,
            cleared: parsed.data.cleared,
          }
        : undefined;
    },
  }),
  defineReadDescriptor({
    commandId: 'model.resolve-companions',
    summary: '解析 3D 模型同目录关联的外部贴图与伴随资源（仅返回相对路径与匹配资产 ID，不含宿主绝对路径）。',
    inputSchema: domainB1CommandInputSchemas['model.resolve-companions'],
    resultSchema: domainB1CommandResultSchemas['model.resolve-companions'],
    workerResultSchema: modelCompanionsWorkerResultSchema,
    requiredCapabilities: ['asset.read', 'metadata.read'],
    allowedSources: allReadSources,
    targetScope: 'asset',
    supportsBatch: false,
    mcp: { public: true, toolName: 'serpent_model_resolve_companions', outputLimit: AUTOMATION_MAX_PAGE_SIZE },
    toWorkerCommand: (libraryId, input) => ({ type: 'model.resolve-companions', libraryId, assetId: input.assetId }),
    projectResult: (result) => {
      const parsed = modelCompanionsWorkerResultSchema.safeParse(result);
      if (!parsed.success) return undefined;
      return {
        assetId: parsed.data.assetId,
        companions: parsed.data.companions.map((entry) => {
          const safeRel = redactCompanionRelativePath(entry.relativeFilePath);
          return {
            relativeFilePath: safeRel,
            fileName: safeRel.split('/').at(-1) ?? safeRel,
            extension: entry.extension,
            found: true,
            status: 'resolved' as const,
            assetId: entry.assetId,
            revisionId: entry.revisionId,
          };
        }),
      };
    },
  }),
  defineWriteDescriptor({
    commandId: 'model.convert-fbx', apiVersion: AUTOMATION_API_VERSION, summary: '触发 FBX 模型到 GLB 预览缓存派生物的转换预热（不暴露磁盘 GLB 路径）。', deprecated: false,
    inputSchema: domainB1CommandInputSchemas['model.convert-fbx'], resultSchema: domainB1CommandResultSchemas['model.convert-fbx'], workerResultSchema: modelConvertFbxWorkerResultSchema,
    requiredCapabilities: ['job.manage'], allowedSources: allInteractiveSources, impact: 'metadata-write', targetScope: 'asset', supportsBatch: false,
    supportsDryRun: false, supportsIdempotencyKey: false, supportsCancellation: false, supportsDetach: true, supportsUndo: false, history: { policy: 'none' }, atomicity: 'best-effort', approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_model_convert_fbx', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainB1CommandInput<'model.convert-fbx'>) => ({ type: 'model.convert-fbx', libraryId, assetId: input.assetId }),
    projectResult: (result) => {
      const parsed = modelConvertFbxWorkerResultSchema.safeParse(result);
      if (!parsed.success) return undefined;
      return {
        assetId: parsed.data.assetId,
        status: parsed.data.status,
        ...(parsed.data.glbArtifactId === undefined ? {} : { glbArtifactId: parsed.data.glbArtifactId }),
        ...(parsed.data.errorCode === undefined ? {} : { errorCode: parsed.data.errorCode }),
        ...(parsed.data.reason === undefined ? {} : { reason: parsed.data.reason }),
        ...(parsed.data.stats === undefined ? {} : { stats: parsed.data.stats }),
        ...(parsed.data.missingTextures === undefined ? {} : { missingTextures: parsed.data.missingTextures.map(redactCompanionRelativePath) }),
        ...(parsed.data.warnings === undefined ? {} : { warnings: parsed.data.warnings }),
      };
    },
  }),
  defineWriteDescriptor({
    commandId: 'asset.color-space.set', apiVersion: AUTOMATION_API_VERSION, summary: '设置或清除资产的色彩空间覆盖（传入 null 恢复自动推断）。', deprecated: false,
    inputSchema: domainB1CommandInputSchemas['asset.color-space.set'], resultSchema: domainB1CommandResultSchemas['asset.color-space.set'], workerResultSchema: assetColorSpaceUpdatedWorkerResultSchema,
    requiredCapabilities: ['metadata.write'], allowedSources: allInteractiveSources, impact: 'metadata-write', targetScope: 'asset', supportsBatch: false,
    supportsDryRun: false, supportsIdempotencyKey: false, supportsCancellation: false, supportsDetach: false, supportsUndo: false, history: { policy: 'none' }, atomicity: 'single-transaction', approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_asset_color_space_set', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainB1CommandInput<'asset.color-space.set'>) => ({
      type: 'asset.color-space.set', libraryId, assetId: input.assetId, colorSpace: input.colorSpaceOverride,
    }),
    projectResult: (result) => {
      const parsed = assetColorSpaceUpdatedWorkerResultSchema.safeParse(result);
      return parsed.success ? { assetId: parsed.data.assetId, colorSpaceOverride: parsed.data.colorSpaceOverride } : undefined;
    },
  }),
  defineReadDescriptor({
    commandId: 'asset.sequence.frames',
    summary: '按帧顺序读取图像序列资产的全部或分页成员帧。',
    inputSchema: domainB1CommandInputSchemas['asset.sequence.frames'],
    resultSchema: domainB1CommandResultSchemas['asset.sequence.frames'],
    workerResultSchema: assetSequenceFramesWorkerResultSchema,
    requiredCapabilities: ['asset.read'],
    allowedSources: allReadSources,
    targetScope: 'asset',
    supportsBatch: false,
    mcp: { public: true, toolName: 'serpent_asset_sequence_frames', outputLimit: AUTOMATION_MAX_PAGE_SIZE },
    toWorkerCommand: (libraryId, input) => ({ type: 'asset.sequence.frames', libraryId, assetId: input.assetId }),
    projectResult: (result, _libraryId, input) => {
      const parsed = assetSequenceFramesWorkerResultSchema.safeParse(result);
      if (!parsed.success) return undefined;
      const start = input.offset ?? 0;
      const slice = input.offset === undefined && input.limit === undefined
        ? parsed.data.frames
        : parsed.data.frames.slice(start, input.limit === undefined ? undefined : start + input.limit);
      return {
        assetId: parsed.data.assetId,
        sequenceId: parsed.data.sequenceId,
        fps: parsed.data.fps,
        frames: slice.map(automationAssetSummary),
      };
    },
  }),
  defineWriteDescriptor({
    commandId: 'asset.sequence.create', apiVersion: AUTOMATION_API_VERSION, summary: '将至少 3 项连续帧资产组合为一个图像序列。', deprecated: false,
    inputSchema: domainB1CommandInputSchemas['asset.sequence.create'], resultSchema: domainB1CommandResultSchemas['asset.sequence.create'], workerResultSchema: assetSequenceCreatedWorkerResultSchema,
    requiredCapabilities: ['metadata.write'], allowedSources: allInteractiveSources, impact: 'metadata-write', targetScope: 'asset-set', supportsBatch: true,
    supportsDryRun: false, supportsIdempotencyKey: false, supportsCancellation: false, supportsDetach: false, supportsUndo: false, history: { policy: 'none' }, atomicity: 'single-transaction', approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_asset_sequence_create', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainB1CommandInput<'asset.sequence.create'>) => ({ type: 'asset.sequence.create', libraryId, assetIds: input.assetIds, fps: input.fps }),
    projectResult: (result) => { const parsed = assetSequenceCreatedWorkerResultSchema.safeParse(result); return parsed.success ? { asset: automationAssetSummary(parsed.data.asset) } : undefined; },
  }),
  defineWriteDescriptor({
    commandId: 'asset.sequence.dissolve', apiVersion: AUTOMATION_API_VERSION, summary: '解散一个图像序列，使其成员帧恢复为独立资产。', deprecated: false,
    inputSchema: domainB1CommandInputSchemas['asset.sequence.dissolve'], resultSchema: domainB1CommandResultSchemas['asset.sequence.dissolve'], workerResultSchema: assetSequenceDissolvedWorkerResultSchema,
    requiredCapabilities: ['metadata.write'], allowedSources: allInteractiveSources, impact: 'metadata-write', targetScope: 'asset-set', supportsBatch: false,
    supportsDryRun: false, supportsIdempotencyKey: false, supportsCancellation: false, supportsDetach: false, supportsUndo: false, history: { policy: 'none' }, atomicity: 'single-transaction', approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_asset_sequence_dissolve', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainB1CommandInput<'asset.sequence.dissolve'>) => ({ type: 'asset.sequence.dissolve', libraryId, sequenceId: input.sequenceId }),
    projectResult: (result) => { const parsed = assetSequenceDissolvedWorkerResultSchema.safeParse(result); return parsed.success ? { sequenceId: parsed.data.sequenceId } : undefined; },
  }),
  defineWriteDescriptor({
    commandId: 'asset.sequence.dissolve-batch', apiVersion: AUTOMATION_API_VERSION, summary: '批量解散多个图像序列。', deprecated: false,
    inputSchema: domainB1CommandInputSchemas['asset.sequence.dissolve-batch'], resultSchema: domainB1CommandResultSchemas['asset.sequence.dissolve-batch'], workerResultSchema: assetSequenceDissolvedBatchWorkerResultSchema,
    requiredCapabilities: ['metadata.write'], allowedSources: allInteractiveSources, impact: 'metadata-write', targetScope: 'asset-set', supportsBatch: true,
    supportsDryRun: false, supportsIdempotencyKey: false, supportsCancellation: false, supportsDetach: false, supportsUndo: false, history: { policy: 'none' }, atomicity: 'single-transaction', approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_asset_sequence_dissolve_batch', outputLimit: AUTOMATION_MAX_PAGE_SIZE },
    toWorkerCommand: (libraryId, input: DomainB1CommandInput<'asset.sequence.dissolve-batch'>) => ({ type: 'asset.sequence.dissolve-batch', libraryId, sequenceIds: input.sequenceIds }),
    projectResult: (result) => { const parsed = assetSequenceDissolvedBatchWorkerResultSchema.safeParse(result); return parsed.success ? { sequenceIds: parsed.data.sequenceIds } : undefined; },
  }),
  defineWriteDescriptor({
    commandId: 'asset.sequence.set-fps', apiVersion: AUTOMATION_API_VERSION, summary: '更新图像序列的播放帧率（1–240 FPS）。', deprecated: false,
    inputSchema: domainB1CommandInputSchemas['asset.sequence.set-fps'], resultSchema: domainB1CommandResultSchemas['asset.sequence.set-fps'], workerResultSchema: assetSequenceFpsUpdatedWorkerResultSchema,
    requiredCapabilities: ['metadata.write'], allowedSources: allInteractiveSources, impact: 'metadata-write', targetScope: 'asset-set', supportsBatch: false,
    supportsDryRun: false, supportsIdempotencyKey: false, supportsCancellation: false, supportsDetach: false, supportsUndo: false, history: { policy: 'none' }, atomicity: 'single-transaction', approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_asset_sequence_set_fps', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainB1CommandInput<'asset.sequence.set-fps'>) => ({ type: 'asset.sequence.set-fps', libraryId, sequenceId: input.sequenceId, fps: input.fps }),
    projectResult: (result) => { const parsed = assetSequenceFpsUpdatedWorkerResultSchema.safeParse(result); return parsed.success ? { sequenceId: parsed.data.sequenceId, fps: parsed.data.fps } : undefined; },
  }),
  defineWriteDescriptor({
    commandId: 'online.asset.create', apiVersion: AUTOMATION_API_VERSION, summary: '从 HTTP(S) 链接创建 .serpentweb 网页书签或 .serpentvideo 在线视频资产。', deprecated: false,
    inputSchema: domainB1CommandInputSchemas['online.asset.create'], resultSchema: domainB1CommandResultSchemas['online.asset.create'], workerResultSchema: onlineAssetCreatedWorkerResultSchema,
    requiredCapabilities: ['file.import'], allowedSources: allInteractiveSources, impact: 'file-write', targetScope: 'library', supportsBatch: false,
    supportsDryRun: false, supportsIdempotencyKey: false, supportsCancellation: false, supportsDetach: false, supportsUndo: false, history: { policy: 'none' }, atomicity: 'recoverable-file-operation', approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_online_asset_create', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainB1CommandInput<'online.asset.create'>) => {
      const folderId = input.targetFolderId ?? input.folderId;
      const notes = input.description ?? input.notes;
      return {
        type: 'online.asset.create',
        libraryId,
        url: input.url,
        ...(folderId === undefined ? {} : { folderId }),
        ...(input.kind === undefined ? {} : { kind: input.kind }),
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.tags === undefined ? {} : { tags: input.tags }),
        ...(notes === undefined ? {} : { notes }),
        ...(input.skipResolve === undefined ? {} : { skipResolve: input.skipResolve }),
      };
    },
    projectResult: (result) => {
      const parsed = onlineAssetCreatedWorkerResultSchema.safeParse(result);
      return parsed.success
        ? { asset: automationAssetSummary(parsed.data.asset), descriptor: sanitizeOnlineAssetDescriptorForAutomation(parsed.data.descriptor) }
        : undefined;
    },
  }),
  defineReadDescriptor({
    commandId: 'online.asset.read',
    summary: '读取 .serpentweb 或 .serpentvideo 在线资产描述符 JSON（不含本地磁盘路径）。',
    inputSchema: domainB1CommandInputSchemas['online.asset.read'],
    resultSchema: domainB1CommandResultSchemas['online.asset.read'],
    workerResultSchema: onlineAssetReadWorkerResultSchema,
    requiredCapabilities: ['asset.read'],
    allowedSources: allReadSources,
    targetScope: 'asset',
    supportsBatch: false,
    mcp: { public: true, toolName: 'serpent_online_asset_read', outputLimit: 1 },
    toWorkerCommand: (libraryId, input) => ({ type: 'online.asset.read', libraryId, assetId: input.assetId }),
    projectResult: (result) => {
      const parsed = onlineAssetReadWorkerResultSchema.safeParse(result);
      return parsed.success
        ? {
          assetId: parsed.data.assetId,
          descriptor: sanitizeOnlineAssetDescriptorForAutomation(parsed.data.descriptor),
          isFallbackThumbnail: parsed.data.isFallbackThumbnail ?? false,
        }
        : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'online.asset.update', apiVersion: AUTOMATION_API_VERSION, summary: '更新在线网页或在线视频资产的链接、标题、描述、封面或嵌入地址。', deprecated: false,
    inputSchema: domainB1CommandInputSchemas['online.asset.update'], resultSchema: domainB1CommandResultSchemas['online.asset.update'], workerResultSchema: onlineAssetUpdatedWorkerResultSchema,
    requiredCapabilities: ['metadata.write'], allowedSources: allInteractiveSources, impact: 'metadata-write', targetScope: 'asset', supportsBatch: false,
    supportsDryRun: false, supportsIdempotencyKey: false, supportsCancellation: false, supportsDetach: false, supportsUndo: false, history: { policy: 'none' }, atomicity: 'recoverable-file-operation', approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_online_asset_update', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainB1CommandInput<'online.asset.update'>) => ({
      type: 'online.asset.update',
      libraryId,
      assetId: input.assetId,
      ...(input.url === undefined ? {} : { url: input.url }),
      ...(input.title === undefined ? {} : { title: input.title }),
      ...(input.description === undefined ? {} : { description: input.description }),
      ...(input.coverUrl === undefined ? {} : { coverUrl: input.coverUrl }),
      ...(input.streamUrl === undefined ? {} : { streamUrl: input.streamUrl }),
      ...(input.embedUrl === undefined ? {} : { embedUrl: input.embedUrl }),
    }),
    projectResult: (result) => {
      const parsed = onlineAssetUpdatedWorkerResultSchema.safeParse(result);
      return parsed.success
        ? { asset: automationAssetSummary(parsed.data.asset), descriptor: sanitizeOnlineAssetDescriptorForAutomation(parsed.data.descriptor) }
        : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'online.asset.refresh', apiVersion: AUTOMATION_API_VERSION, summary: '重新抓取在线资产的网页标题、封面与 oEmbed 元数据。', deprecated: false,
    inputSchema: domainB1CommandInputSchemas['online.asset.refresh'], resultSchema: domainB1CommandResultSchemas['online.asset.refresh'], workerResultSchema: onlineAssetRefreshedWorkerResultSchema,
    requiredCapabilities: ['metadata.write'], allowedSources: allInteractiveSources, impact: 'metadata-write', targetScope: 'asset', supportsBatch: false,
    supportsDryRun: false, supportsIdempotencyKey: false, supportsCancellation: false, supportsDetach: true, supportsUndo: false, history: { policy: 'none' }, atomicity: 'best-effort', approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_online_asset_refresh', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainB1CommandInput<'online.asset.refresh'>) => ({
      type: 'online.asset.refresh',
      libraryId,
      assetId: input.assetId,
      ...(input.refreshCover === undefined ? {} : { refreshCover: input.refreshCover }),
    }),
    projectResult: (result) => {
      const parsed = onlineAssetRefreshedWorkerResultSchema.safeParse(result);
      return parsed.success
        ? { asset: automationAssetSummary(parsed.data.asset), descriptor: sanitizeOnlineAssetDescriptorForAutomation(parsed.data.descriptor) }
        : undefined;
    },
  }),
  defineWriteDescriptor({
    commandId: 'online.asset.download-video', apiVersion: AUTOMATION_API_VERSION, summary: '将在线视频资产下载并物化为资源库本地视频资产。', deprecated: false,
    inputSchema: domainB1CommandInputSchemas['online.asset.download-video'], resultSchema: domainB1CommandResultSchemas['online.asset.download-video'], workerResultSchema: onlineAssetVideoDownloadedWorkerResultSchema,
    requiredCapabilities: ['file.import'], allowedSources: allInteractiveSources, impact: 'file-write', targetScope: 'asset', supportsBatch: false,
    supportsDryRun: false, supportsIdempotencyKey: false, supportsCancellation: false, supportsDetach: true, supportsUndo: false, history: { policy: 'none' }, atomicity: 'recoverable-file-operation', approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_online_asset_download_video', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainB1CommandInput<'online.asset.download-video'>) => ({ type: 'online.asset.download-video', libraryId, assetId: input.assetId }),
    projectResult: (result) => { const parsed = onlineAssetVideoDownloadedWorkerResultSchema.safeParse(result); return parsed.success ? { asset: automationAssetSummary(parsed.data.asset) } : undefined; },
  }),
  defineWriteDescriptor({
    commandId: 'online.asset.save-frame', apiVersion: AUTOMATION_API_VERSION, summary: '将在线视频捕获的视频帧保存为资源库独立图像资产。', deprecated: false,
    inputSchema: domainB1CommandInputSchemas['online.asset.save-frame'], resultSchema: domainB1CommandResultSchemas['online.asset.save-frame'], workerResultSchema: onlineAssetFrameSavedWorkerResultSchema,
    requiredCapabilities: ['file.import'], allowedSources: allInteractiveSources, impact: 'file-write', targetScope: 'asset', supportsBatch: false,
    supportsDryRun: false, supportsIdempotencyKey: false, supportsCancellation: false, supportsDetach: false, supportsUndo: false, history: { policy: 'none' }, atomicity: 'recoverable-file-operation', approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_online_asset_save_frame', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainB1CommandInput<'online.asset.save-frame'>) => {
      const encoded = input.dataBase64 ?? input.imageBase64;
      if (!encoded) {
        throw new Error('online.asset.save-frame without dataBase64 must be captured by Main domain-b-host-handlers before Worker dispatch.');
      }
      return {
        type: 'online.asset.save-frame',
        libraryId,
        assetId: input.assetId,
        imageBase64: encoded,
        ...(input.mimeType === undefined ? {} : { mimeType: input.mimeType }),
        ...(input.timestampMs === undefined ? {} : { timestampMs: input.timestampMs }),
      };
    },
    projectResult: (result) => { const parsed = onlineAssetFrameSavedWorkerResultSchema.safeParse(result); return parsed.success ? { asset: automationAssetSummary(parsed.data.asset) } : undefined; },
  }),
  defineWriteDescriptor({
    commandId: 'asset.import-from-url', apiVersion: AUTOMATION_API_VERSION, summary: '从公网 HTTP(S) 媒体直链下载并导入资产（内置私网/凭据拦截与 SHA-256 去重）。', deprecated: false,
    inputSchema: domainB1CommandInputSchemas['asset.import-from-url'], resultSchema: domainB1CommandResultSchemas['asset.import-from-url'], workerResultSchema: extensionAssetSavedWorkerResultSchema,
    requiredCapabilities: ['file.import'], allowedSources: allInteractiveSources, impact: 'file-write', targetScope: 'library', supportsBatch: false,
    supportsDryRun: false, supportsIdempotencyKey: false, supportsCancellation: false, supportsDetach: true, supportsUndo: false, history: { policy: 'none' }, atomicity: 'recoverable-file-operation', approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_asset_import_from_url', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainB1CommandInput<'asset.import-from-url'>) => {
      const folder = input.targetFolderId ?? input.folderId ?? undefined;
      return {
        type: 'extension.save-from-url',
        libraryId,
        mediaUrl: input.url,
        ...(folder === undefined ? {} : { targetFolderId: folder }),
        ...(input.sourcePageUrl === undefined ? {} : { sourcePageUrl: input.sourcePageUrl }),
        ...(input.mediaType === undefined ? {} : { mediaType: input.mediaType }),
      };
    },
    projectResult: (result) => {
      const parsed = extensionAssetSavedWorkerResultSchema.safeParse(result);
      return parsed.success
        ? { asset: automationAssetSummary(parsed.data.asset), duplicate: parsed.data.duplicate === true }
        : undefined;
    },
  }),
  defineReadDescriptor({
    commandId: 'asset.text.read',
    summary: '自动识别字符编码读取文本资产内容（不含磁盘路径）。',
    inputSchema: domainB1CommandInputSchemas['asset.text.read'],
    resultSchema: domainB1CommandResultSchemas['asset.text.read'],
    workerResultSchema: assetTextReadWorkerResultSchema,
    requiredCapabilities: ['content.read'],
    allowedSources: allReadSources,
    targetScope: 'asset',
    supportsBatch: false,
    mcp: { public: true, toolName: 'serpent_asset_text_read', outputLimit: 1 },
    toWorkerCommand: (libraryId, input) => ({
      type: 'asset.text.read',
      libraryId,
      assetId: input.assetId,
      ...(input.maxBytes === undefined ? {} : { maxBytes: input.maxBytes }),
    }),
    projectResult: (result) => {
      const parsed = assetTextReadWorkerResultSchema.safeParse(result);
      if (!parsed.success) return undefined;
      const { assetId, revisionId, content, truncated, byteSize, lineCount, editable, mimeType } = parsed.data;
      return { assetId, revisionId, content, truncated, byteSize, lineCount, editable, mimeType };
    },
  }),
  defineWriteDescriptor({
    commandId: 'asset.text.save', apiVersion: AUTOMATION_API_VERSION, summary: '将 UTF-8 文本保存回文本资产（支持 expectedRevisionId / expectedMtimeMs 乐观并发控制）。', deprecated: false,
    inputSchema: domainB1CommandInputSchemas['asset.text.save'], resultSchema: domainB1CommandResultSchemas['asset.text.save'], workerResultSchema: assetTextSavedWorkerResultSchema,
    requiredCapabilities: ['content.write'], allowedSources: allInteractiveSources, impact: 'file-write', targetScope: 'asset', supportsBatch: false,
    supportsDryRun: false, supportsIdempotencyKey: false, supportsCancellation: false, supportsDetach: false, supportsUndo: false, history: { policy: 'none' }, atomicity: 'recoverable-file-operation', approvalPolicy: 'execution',
    mcp: { public: true, toolName: 'serpent_asset_text_save', outputLimit: 1 },
    toWorkerCommand: (libraryId, input: DomainB1CommandInput<'asset.text.save'>) => ({
      type: 'asset.text.save',
      libraryId,
      assetId: input.assetId,
      content: input.content,
      ...(input.expectedRevisionId === undefined ? {} : { expectedRevisionId: input.expectedRevisionId }),
      ...(input.createRevision === undefined ? {} : { createRevision: input.createRevision }),
    }),
    projectResult: (result) => {
      const parsed = assetTextSavedWorkerResultSchema.safeParse(result);
      return parsed.success
        ? {
          asset: automationAssetSummary(parsed.data.asset),
          revisionId: parsed.data.revisionId,
          byteSize: parsed.data.byteSize,
          lineCount: parsed.data.lineCount,
        }
        : undefined;
    },
  }),
  defineReadDescriptor({
    commandId: 'asset.zip.list',
    summary: '原地列出 ZIP 压缩包资产内的文件条目（不解压到磁盘，不暴露宿主路径）。',
    inputSchema: domainB1CommandInputSchemas['asset.zip.list'],
    resultSchema: domainB1CommandResultSchemas['asset.zip.list'],
    workerResultSchema: assetZipListedWorkerResultSchema,
    requiredCapabilities: ['content.read'],
    allowedSources: allReadSources,
    targetScope: 'asset',
    supportsBatch: false,
    mcp: { public: true, toolName: 'serpent_asset_zip_list', outputLimit: AUTOMATION_MAX_PAGE_SIZE },
    toWorkerCommand: (libraryId, input) => ({ type: 'asset.zip.list', libraryId, assetId: input.assetId }),
    projectResult: (result) => {
      const parsed = assetZipListedWorkerResultSchema.safeParse(result);
      if (!parsed.success) return undefined;
      return {
        assetId: parsed.data.assetId,
        revisionId: parsed.data.revisionId,
        status: parsed.data.status,
        truncated: parsed.data.truncated,
        files: parsed.data.files.map((entry) => ({
          index: entry.index,
          name: redactCompanionRelativePath(entry.name),
          uncompressedSize: entry.uncompressedSize,
        })),
      };
    },
  }),
  defineReadDescriptor({
    commandId: 'asset.zip.read-entry',
    summary: '原地读取 ZIP 压缩包内指定索引条目的文本或图像预览字节（不含宿主路径）。',
    inputSchema: domainB1CommandInputSchemas['asset.zip.read-entry'],
    resultSchema: domainB1CommandResultSchemas['asset.zip.read-entry'],
    workerResultSchema: assetZipEntryWorkerResultSchema,
    requiredCapabilities: ['content.read'],
    allowedSources: allReadSources,
    targetScope: 'asset',
    supportsBatch: false,
    mcp: { public: true, toolName: 'serpent_asset_zip_read_entry', outputLimit: 1 },
    toWorkerCommand: (libraryId, input) => ({
      type: 'asset.zip.read-entry', libraryId, assetId: input.assetId, index: input.index,
    }),
    projectResult: (result) => {
      const parsed = assetZipEntryWorkerResultSchema.safeParse(result);
      if (!parsed.success) return undefined;
      return {
        assetId: parsed.data.assetId,
        index: parsed.data.index,
        name: redactCompanionRelativePath(parsed.data.name),
        uncompressedSize: parsed.data.uncompressedSize,
        kind: parsed.data.kind,
        ...(parsed.data.mimeType === undefined ? {} : { mimeType: parsed.data.mimeType }),
        ...(parsed.data.bytesBase64 === undefined ? {} : { bytesBase64: parsed.data.bytesBase64 }),
        ...(parsed.data.text === undefined ? {} : { text: parsed.data.text }),
        ...(parsed.data.truncated === undefined ? {} : { truncated: parsed.data.truncated }),
      };
    },
  }),
  defineReadDescriptor({
    commandId: 'asset.search',
    summary: '使用与桌面浏览一致的结构化查询搜索资产（支持 showIgnored 显示被忽略项）。',
    inputSchema: domainB1CommandInputSchemas['asset.search'],
    resultSchema: domainB1CommandResultSchemas['asset.search'],
    workerResultSchema: assetSearchWorkerResultSchema,
    requiredCapabilities: ['library.read', 'asset.read'],
    allowedSources: allReadSources,
    targetScope: 'library',
    supportsBatch: true,
    mcp: { public: true, toolName: 'serpent_asset_search', outputLimit: AUTOMATION_MAX_PAGE_SIZE },
    toWorkerCommand: (libraryId, input) => ({
      type: 'asset.search',
      libraryId,
      query: input.query,
      scopeMode: false,
      limit: input.limit,
      offset: input.offset,
      ...(input.showIgnored === undefined ? {} : { showIgnored: input.showIgnored }),
      ...(input.filters === undefined ? {} : { filters: input.filters }),
      ...(input.scope === undefined ? {} : { scope: input.scope }),
      ...(input.sort === undefined ? {} : { sort: input.sort }),
    }),
    projectResult: (result, _libraryId, input) => {
      const parsed = assetSearchWorkerResultSchema.safeParse(result);
      if (!parsed.success) return undefined;
      const page = pageFromWorkerPage(
        parsed.data.items.map(automationAssetSummary),
        parsed.data.total,
        input,
      );
      const visibleAssetIds = new Set(page.items.map((asset) => asset.assetId));
      return {
        ...page,
        snippets: parsed.data.snippets?.filter((snippet) => visibleAssetIds.has(snippet.assetId)),
      };
    },
  }),
];
