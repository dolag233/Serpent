import { z } from 'zod';

import { isAllowedPluginCommunityMediaUrl } from './plugin-community-readme';
import {
  compareSemver,
  isValidSemverRange,
  parseSemver,
  satisfiesSemverRange,
  normalizePluginRuntimeMode,
  pluginIdSchema,
  pluginPackagePathSchema,
  semverSchema,
} from './plugin-manifest';
import { PLUGIN_PLATFORM_TOKENS, selectPluginReleaseAsset, type PluginPlatformToken } from './plugin-release-asset';

export const LEGACY_PLUGIN_COMMUNITY_CATALOG_SCHEMA_VERSION = 1 as const;
export const PLUGIN_COMMUNITY_CATALOG_SCHEMA_VERSION = 2 as const;

export const FALLBACK_PLUGIN_COMMUNITY_CATALOG_URL =
  'https://raw.githubusercontent.com/dolag233/Serpent-Plugin-Pool/main/catalog.v1.json';

export const DEFAULT_PLUGIN_COMMUNITY_CATALOG_URL =
  FALLBACK_PLUGIN_COMMUNITY_CATALOG_URL.replace('/catalog.v1.json', '/catalog.v2.json');

export const pluginCommunityLocalizedTextSchema = z.object({
  'zh-CN': z.string().min(1).max(2_000),
  en: z.string().min(1).max(2_000),
});
export type PluginCommunityLocalizedText = z.infer<typeof pluginCommunityLocalizedTextSchema>;

export const pluginCommunityAssetSchema = z.object({
  platform: z.enum(PLUGIN_PLATFORM_TOKENS),
  fileName: z.string().min(1).max(512),
  sha256: z.string().regex(/^[a-f0-9]{64}$/u, 'Expected a lowercase SHA-256 digest.'),
  sizeBytes: z.number().int().positive().optional(),
});
export type PluginCommunityAsset = z.infer<typeof pluginCommunityAssetSchema>;

const COMMUNITY_ICON_EXTENSION_PATTERN = /\.(?:png|jpe?g|webp|gif|bmp|avif|svg)$/iu;

const pluginCommunityIconSchema = z.string().min(1).max(2_048).superRefine((value, context) => {
  if (value.startsWith('https://')) {
    if (!isAllowedPluginCommunityMediaUrl(value) || !COMMUNITY_ICON_EXTENSION_PATTERN.test(new URL(value).pathname)) {
      context.addIssue({
        code: 'custom',
        message: 'Catalog icon URLs must be allowlisted HTTPS GitHub image URLs.',
      });
    }
    return;
  }
  const relativeParsed = pluginPackagePathSchema.safeParse(value);
  if (!relativeParsed.success || !COMMUNITY_ICON_EXTENSION_PATTERN.test(value)) {
    context.addIssue({
      code: 'custom',
      message: 'Catalog icon must be a relative package image path or an allowlisted GitHub HTTPS image URL.',
    });
  }
});

const pluginCommunityRuntimeModeSchema = z.preprocess((value) => {
  if (typeof value !== 'string') return value;
  try {
    return normalizePluginRuntimeMode(value);
  } catch {
    return value;
  }
}, z.enum(['restricted', 'unrestricted']));

// Keep the top-level release usable by clients that predate version selection.
const alternateReleaseSchema = z.object({
  releaseTag: z.string().min(1).max(255),
  version: semverSchema,
  minSerpent: z.string().min(1).max(64).refine(isValidSemverRange),
  runtimeMode: pluginCommunityRuntimeModeSchema,
  assets: z.array(pluginCommunityAssetSchema).min(1).max(16),
});

export const pluginCommunityEntrySchema = z.object({
  releases: z.array(alternateReleaseSchema).max(64).optional(),
  id: pluginIdSchema,
  tier: z.enum(['first-party', 'certified']),
  repo: z.string().regex(/^[^/\s]+\/[^/\s]+$/u, 'Expected owner/repository.'),
  releaseTag: z.string().min(1).max(255),
  version: semverSchema,
  runtimeMode: pluginCommunityRuntimeModeSchema,
  minSerpent: z.string().min(1).max(64).optional(),
  author: z.string().min(1).max(160).optional(),
  icon: pluginCommunityIconSchema.optional(),
  name: z.object({
    'zh-CN': z.string().min(1).max(160),
    en: z.string().min(1).max(160),
  }),
  description: pluginCommunityLocalizedTextSchema,
  assets: z.array(pluginCommunityAssetSchema).min(1).max(16),
});
export type PluginCommunityEntry = z.infer<typeof pluginCommunityEntrySchema>;

/** Resolve the entire pin together so README, preview and download share a tag and digest. */
export function selectCommunityRelease(
  entry: PluginCommunityEntry,
  host: string,
  platform: PluginPlatformToken,
): PluginCommunityEntry {
  if (!entry.releases?.length) return entry;
  const { releases, ...base } = entry;
  let best: typeof base | undefined;
  for (const pin of [base, ...releases]) {
    if (pin.minSerpent !== undefined && !satisfiesSemverRange(host, pin.minSerpent)) continue;
    if (!selectPluginReleaseAsset(pin.assets.map(asset => ({ name: asset.fileName })), platform,
      { pluginId: entry.id, version: pin.version })) continue;
    if (!best || compareSemver(parseSemver(pin.version)!, parseSemver(best.version)!) > 0) {
      best = { ...base, ...pin };
    }
  }
  // Keep the existing incompatible card and pre-download check when none works.
  return best ?? base;
}

export const pluginCommunityRemovedSchema = z.object({
  id: pluginIdSchema,
  reason: pluginCommunityLocalizedTextSchema,
});
export type PluginCommunityRemoved = z.infer<typeof pluginCommunityRemovedSchema>;

export const pluginCommunityCatalogSchema = z.object({
  schemaVersion: z.number().int().min(1),
  generatedAt: z.string().min(1).max(64),
  plugins: z.array(pluginCommunityEntrySchema).max(10_000),
  removed: z.array(pluginCommunityRemovedSchema).max(10_000).default([]),
}).superRefine((catalog, context) => {
  const pluginIds = catalog.plugins.map((entry) => entry.id);
  if (new Set(pluginIds).size !== pluginIds.length) {
    context.addIssue({ code: 'custom', path: ['plugins'], message: 'Catalog plugin ids must be unique.' });
  }
  const removedIds = catalog.removed.map((entry) => entry.id);
  if (new Set(removedIds).size !== removedIds.length) {
    context.addIssue({ code: 'custom', path: ['removed'], message: 'Removed plugin ids must be unique.' });
  }
});
export type PluginCommunityCatalog = z.infer<typeof pluginCommunityCatalogSchema>;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function sanitizeLocalizedCopy(
  value: unknown,
  maxLength: number,
): { 'zh-CN': string; en: string } | undefined {
  if (!isPlainRecord(value)) return undefined;
  const rawZh = typeof value['zh-CN'] === 'string' ? value['zh-CN'].trim() : '';
  const rawEn = typeof value.en === 'string' ? value.en.trim() : '';
  const zh = (rawZh.length > 0 ? rawZh : rawEn).slice(0, maxLength);
  const en = (rawEn.length > 0 ? rawEn : rawZh).slice(0, maxLength);
  if (zh.length === 0 || en.length === 0) return undefined;
  return { 'zh-CN': zh, en };
}

function sanitizeCatalogEntry(raw: unknown): PluginCommunityEntry | undefined {
  if (!isPlainRecord(raw) || !Array.isArray(raw.assets)) return undefined;
  const name = sanitizeLocalizedCopy(raw.name, 160);
  const description = sanitizeLocalizedCopy(raw.description, 2_000);
  if (name === undefined || description === undefined) return undefined;

  const assets: PluginCommunityAsset[] = [];
  for (const rawAsset of raw.assets) {
    if (!isPlainRecord(rawAsset)) continue;
    const sizeBytes = typeof rawAsset.sizeBytes === 'number'
      && Number.isInteger(rawAsset.sizeBytes)
      && rawAsset.sizeBytes > 0
      ? rawAsset.sizeBytes
      : undefined;
    const parsedAsset = pluginCommunityAssetSchema.safeParse({
      platform: rawAsset.platform,
      fileName: rawAsset.fileName,
      sha256: rawAsset.sha256,
      ...(sizeBytes === undefined ? {} : { sizeBytes }),
    });
    if (parsedAsset.success) {
      assets.push(parsedAsset.data);
      if (assets.length >= 16) break;
    }
  }
  if (assets.length === 0) return undefined;

  const minSerpent = typeof raw.minSerpent === 'string' && raw.minSerpent.trim().length > 0
    ? raw.minSerpent.trim().slice(0, 64)
    : undefined;
  const author = typeof raw.author === 'string' && raw.author.trim().length > 0
    ? raw.author.trim().slice(0, 160)
    : undefined;
  const parsedIcon = raw.icon === undefined ? undefined : pluginCommunityIconSchema.safeParse(raw.icon);
  const icon = parsedIcon?.success === true ? parsedIcon.data : undefined;

  const releases = [];
  const seen = new Set([raw.version]);
  if (Array.isArray(raw.releases)) {
    for (const candidate of raw.releases.slice(0, 64)) {
      const pin = alternateReleaseSchema.safeParse(candidate);
      if (!pin.success || seen.has(pin.data.version)) continue;
      seen.add(pin.data.version);
      releases.push(pin.data);
    }
  }
  const parsedEntry = pluginCommunityEntrySchema.safeParse({
    ...(releases.length ? { releases } : {}),
    id: raw.id,
    tier: raw.tier,
    repo: raw.repo,
    releaseTag: raw.releaseTag,
    version: raw.version,
    runtimeMode: raw.runtimeMode,
    ...(minSerpent === undefined ? {} : { minSerpent }),
    ...(author === undefined ? {} : { author }),
    ...(icon === undefined ? {} : { icon }),
    name,
    description,
    assets,
  });
  return parsedEntry.success ? parsedEntry.data : undefined;
}

function sanitizeRemovedEntry(raw: unknown): PluginCommunityRemoved | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const reason = sanitizeLocalizedCopy(raw.reason, 2_000);
  if (reason === undefined) return undefined;
  const parsed = pluginCommunityRemovedSchema.safeParse({
    id: raw.id,
    reason,
  });
  return parsed.success ? parsed.data : undefined;
}

/**
 * Forward-compatible catalog parser used at runtime when loading remote or
 * cached community snapshots. Unknown future fields, unrecognized asset
 * platforms, malformed optional decorations (`icon`, `sizeBytes`), or
 * individual entries using future enum values degrade gracefully without
 * taking down the rest of the catalog.
 */
export function parseLenientPluginCommunityCatalog(
  input: unknown,
): { ok: true; data: PluginCommunityCatalog } | { ok: false } {
  if (!isPlainRecord(input)) return { ok: false };
  if (typeof input.schemaVersion !== 'number'
    || !Number.isInteger(input.schemaVersion)
    || input.schemaVersion < 1) {
    return { ok: false };
  }
  if (typeof input.generatedAt !== 'string' || input.generatedAt.trim().length === 0) {
    return { ok: false };
  }
  if (!Array.isArray(input.plugins)) return { ok: false };
  if (input.removed !== undefined && !Array.isArray(input.removed)) return { ok: false };

  const plugins: PluginCommunityEntry[] = [];
  const seenPluginIds = new Set<string>();
  for (const rawPlugin of input.plugins.slice(0, 10_000)) {
    const entry = sanitizeCatalogEntry(rawPlugin);
    if (entry === undefined || seenPluginIds.has(entry.id)) continue;
    seenPluginIds.add(entry.id);
    plugins.push(entry);
  }

  const removed: PluginCommunityRemoved[] = [];
  const seenRemovedIds = new Set<string>();
  for (const rawRemoved of (input.removed ?? []).slice(0, 10_000)) {
    const entry = sanitizeRemovedEntry(rawRemoved);
    if (entry === undefined || seenRemovedIds.has(entry.id)) continue;
    seenRemovedIds.add(entry.id);
    removed.push(entry);
  }

  return {
    ok: true,
    data: {
      schemaVersion: input.schemaVersion,
      generatedAt: input.generatedAt.trim().slice(0, 64),
      plugins,
      removed,
    },
  };
}

export function catalogSha256Url(catalogUrl: string): string {
  return `${catalogUrl}.sha256`;
}

export function fallbackCatalogUrl(catalogUrl: string): string | undefined {
  if (catalogUrl.endsWith('/catalog.v2.json')) {
    return `${catalogUrl.slice(0, -'/catalog.v2.json'.length)}/catalog.v1.json`;
  }
  return undefined;
}

/** Accept a bare digest or `digest  filename` (GNU coreutils). */
export function parseCatalogSha256File(text: string): string | undefined {
  const match = /^\s*([a-fA-F0-9]{64})\b/u.exec(text);
  return match?.[1]?.toLowerCase();
}
