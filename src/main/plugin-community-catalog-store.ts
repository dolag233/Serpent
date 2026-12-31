import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import {
  catalogSha256Url,
  DEFAULT_PLUGIN_COMMUNITY_CATALOG_URL,
  fallbackCatalogUrl,
  parseCatalogSha256File,
  parseLenientPluginCommunityCatalog,
  selectCommunityRelease,
  type PluginCommunityCatalog,
  type PluginCommunityEntry,
} from '../plugins/plugin-community-catalog';
import {
  isAllowedPluginCommunityMediaUrl,
  PLUGIN_COMMUNITY_MEDIA_MAX_BYTES,
  PLUGIN_README_MAX_BYTES,
  pluginReadmeCandidates,
  pluginReadmeRawUrl,
  type PluginReadmeFileName,
} from '../plugins/plugin-community-readme';
import { currentPluginPlatformToken } from '../plugins/plugin-release-asset';
import type { PluginLocaleId } from '../plugins/plugin-localized-copy';
import { PluginPackageManagerError } from './plugin-package-manager-types';

const CACHE_DIRECTORY_NAME = 'plugin-community';
const CACHE_FILE_NAME = 'catalog.v1.json';
const META_FILE_NAME = 'catalog-meta.json';

export type PluginCommunityCatalogSnapshot = {
  catalog: PluginCommunityCatalog;
  stale: boolean;
  fetchedAt?: string;
  sourceUrl: string;
  errorCode?: string;
};

export type PluginCommunityReadmeSnapshot = {
  pluginId: string;
  fileName: PluginReadmeFileName;
  locale: PluginLocaleId;
  requestedLocale: PluginLocaleId;
  ref?: string;
  markdown: string;
};

type CatalogCacheMeta = {
  sha256: string;
  fetchedAt: string;
  sourceUrl: string;
};

type MediaCacheMeta = {
  mimeType: string;
  fetchedAt: string;
};

const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/bmp',
  'image/avif',
  'image/svg+xml',
]);

const EXTENSION_MIME_MAP: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
};

function resolveImageMimeType(
  contentTypeHeader: string | null,
  remoteUrl: string,
  bytes?: Buffer,
): string | undefined {
  const normalized = contentTypeHeader?.split(';')[0]?.trim().toLowerCase() ?? '';
  if (ALLOWED_IMAGE_MIME_TYPES.has(normalized)) return normalized;
  if (normalized === 'image/jpg') return 'image/jpeg';
  let ext: string;
  try {
    ext = path.extname(new URL(remoteUrl).pathname).toLowerCase();
  } catch {
    return undefined;
  }
  if (normalized === 'text/plain' && ext === '.svg') {
    if (bytes === undefined) return 'image/svg+xml';
    const prefix = bytes.subarray(0, 512).toString('utf8').trimStart().toLowerCase();
    if (prefix.startsWith('<svg') || (prefix.startsWith('<?xml') && prefix.includes('<svg'))) {
      return 'image/svg+xml';
    }
    return undefined;
  }
  if (normalized === '' || normalized === 'application/octet-stream' || normalized === 'binary/octet-stream') {
    return EXTENSION_MIME_MAP[ext];
  }
  return undefined;
}

export type PluginCommunityCatalogStoreOptions = {
  userDataDirectory: string;
  catalogUrl?: string;
  fetchImpl?: typeof fetch;
};

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

export class PluginCommunityCatalogStore {
  readonly #userDataDirectory: string;
  readonly #catalogUrl: string;
  readonly #fetchImpl: typeof fetch;

  constructor(options: PluginCommunityCatalogStoreOptions) {
    this.#userDataDirectory = options.userDataDirectory;
    this.#catalogUrl = options.catalogUrl ?? DEFAULT_PLUGIN_COMMUNITY_CATALOG_URL;
    this.#fetchImpl = options.fetchImpl ?? fetch;
  }

  async load(input: { refresh?: boolean; serpentVersion?: string } = {}): Promise<PluginCommunityCatalogSnapshot> {
    const snapshot = await this.#loadSnapshot(input);
    const host = input.serpentVersion;
    if (!host) return snapshot;
    const platform = currentPluginPlatformToken();
    const plugins = snapshot.catalog.plugins.map(entry => selectCommunityRelease(entry, host, platform));
    return { ...snapshot, catalog: { ...snapshot.catalog, plugins } };
  }

  async #loadSnapshot(input: { refresh?: boolean }): Promise<PluginCommunityCatalogSnapshot> {
    const refresh = input.refresh !== false;
    if (!refresh) {
      const cached = await this.#readCache();
      if (cached !== undefined) return { ...cached, stale: false };
    }
    try {
      const remote = await this.#fetchRemote();
      await this.#writeCache(remote.bytes, remote.sha256, remote.sourceUrl);
      return {
        catalog: remote.catalog,
        stale: false,
        fetchedAt: new Date().toISOString(),
        sourceUrl: remote.sourceUrl,
      };
    } catch (error) {
      const cached = await this.#readCache();
      if (cached !== undefined) {
        return {
          ...cached,
          stale: true,
          errorCode: error instanceof PluginPackageManagerError
            ? error.code
            : 'PLUGIN_CATALOG_UNAVAILABLE',
        };
      }
      if (error instanceof PluginPackageManagerError) throw error;
      throw new PluginPackageManagerError(
        'PLUGIN_CATALOG_UNAVAILABLE',
        'The plugin directory could not be downloaded.',
      );
    }
  }

  async loadReadme(input: {
    serpentVersion?: string;
    pluginId: string;
    locale: PluginLocaleId;
  }): Promise<PluginCommunityReadmeSnapshot | undefined> {
    const snapshot = await this.load({ refresh: false, serpentVersion: input.serpentVersion });
    const entry = snapshot.catalog.plugins.find((item) => item.id === input.pluginId);
    if (entry === undefined) {
      throw new PluginPackageManagerError(
        'PLUGIN_COMMUNITY_ENTRY_INVALID',
        'The plugin is not in the official directory.',
      );
    }
    for (const fileName of pluginReadmeCandidates(input.locale)) {
      const cached = await this.#readReadmeCache(entry, fileName);
      if (cached !== undefined) {
        return {
          pluginId: entry.id,
          fileName,
          locale: localeForReadmeFile(fileName, input.locale),
          requestedLocale: input.locale,
          ref: cached.ref,
          markdown: cached.markdown,
        };
      }
      const fetched = await this.#fetchReadme(entry, fileName);
      if (fetched === undefined) continue;
      await this.#writeReadmeCache(entry, fileName, fetched.markdown, fetched.ref);
      return {
        pluginId: entry.id,
        fileName,
        locale: localeForReadmeFile(fileName, input.locale),
        requestedLocale: input.locale,
        ref: fetched.ref,
        markdown: fetched.markdown,
      };
    }
    return undefined;
  }

  async loadMediaImage(remoteUrl: string): Promise<{ bytes: Buffer; mimeType: string } | null> {
    if (!isAllowedPluginCommunityMediaUrl(remoteUrl)) return null;
    const cached = await this.#readMediaCache(remoteUrl);
    if (cached !== null) return cached;

    try {
      const response = await this.#fetchImpl(remoteUrl, {
        headers: { Accept: 'image/*,*/*;q=0.8' },
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) return null;
      if (response.url !== '' && !isAllowedPluginCommunityMediaUrl(response.url)) {
        return null;
      }
      const effectiveUrl = response.url || remoteUrl;
      const contentTypeHeader = response.headers.get('content-type');
      const preliminaryMime = resolveImageMimeType(contentTypeHeader, effectiveUrl);
      if (preliminaryMime === undefined) return null;
      const contentLengthHeader = response.headers.get('content-length');
      if (contentLengthHeader !== null) {
        const declared = Number(contentLengthHeader);
        if (Number.isFinite(declared) && declared > PLUGIN_COMMUNITY_MEDIA_MAX_BYTES) return null;
      }
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.byteLength === 0 || bytes.byteLength > PLUGIN_COMMUNITY_MEDIA_MAX_BYTES) {
        return null;
      }
      const mimeType = resolveImageMimeType(contentTypeHeader, effectiveUrl, bytes);
      if (mimeType === undefined) return null;
      await this.#writeMediaCache(remoteUrl, bytes, mimeType);
      return { bytes, mimeType };
    } catch {
      return null;
    }
  }

  #cacheDirectory(): string {
    return path.join(this.#userDataDirectory, CACHE_DIRECTORY_NAME);
  }

  async #fetchCatalogPair(catalogUrl: string): Promise<{
    catalogResponse: Response;
    digestResponse: Response;
  }> {
    const [catalogResponse, digestResponse] = await Promise.all([
      this.#fetchImpl(catalogUrl, {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(15_000),
      }),
      this.#fetchImpl(catalogSha256Url(catalogUrl), {
        headers: { Accept: 'text/plain' },
        signal: AbortSignal.timeout(15_000),
      }),
    ]);
    return { catalogResponse, digestResponse };
  }

  async #fetchRemote(): Promise<{
    bytes: Uint8Array;
    catalog: PluginCommunityCatalog;
    sha256: string;
    sourceUrl: string;
  }> {
    let sourceUrl = this.#catalogUrl;
    let { catalogResponse, digestResponse } = await this.#fetchCatalogPair(sourceUrl);
    if (catalogResponse.status === 404 || digestResponse.status === 404) {
      const legacyUrl = fallbackCatalogUrl(sourceUrl);
      if (legacyUrl !== undefined) {
        sourceUrl = legacyUrl;
        ({ catalogResponse, digestResponse } = await this.#fetchCatalogPair(sourceUrl));
      }
    }
    if (!catalogResponse.ok || !digestResponse.ok) {
      throw new PluginPackageManagerError(
        'PLUGIN_CATALOG_UNAVAILABLE',
        'The plugin directory could not be downloaded.',
      );
    }
    const bytes = new Uint8Array(await catalogResponse.arrayBuffer());
    const expected = parseCatalogSha256File(await digestResponse.text());
    const actual = sha256Hex(bytes);
    if (expected === undefined || expected !== actual) {
      throw new PluginPackageManagerError(
        'PLUGIN_PACKAGE_HASH_MISMATCH',
        'The plugin directory digest did not match the downloaded catalog.',
      );
    }
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      throw new PluginPackageManagerError(
        'PLUGIN_CATALOG_UNAVAILABLE',
        'The plugin directory is not valid JSON.',
      );
    }
    const parsed = parseLenientPluginCommunityCatalog(parsedJson);
    if (!parsed.ok) {
      throw new PluginPackageManagerError(
        'PLUGIN_CATALOG_UNAVAILABLE',
        'The plugin directory failed schema validation.',
      );
    }
    return { bytes, catalog: parsed.data, sha256: actual, sourceUrl };
  }

  async #readCache(): Promise<Omit<PluginCommunityCatalogSnapshot, 'stale'> | undefined> {
    try {
      const [raw, metaRaw] = await Promise.all([
        readFile(path.join(this.#cacheDirectory(), CACHE_FILE_NAME)),
        readFile(path.join(this.#cacheDirectory(), META_FILE_NAME), 'utf8'),
      ]);
      const meta = JSON.parse(metaRaw) as CatalogCacheMeta;
      if (typeof meta.sha256 !== 'string' || sha256Hex(raw) !== meta.sha256) return undefined;
      const parsed = parseLenientPluginCommunityCatalog(JSON.parse(raw.toString('utf8')));
      if (!parsed.ok) return undefined;
      return {
        catalog: parsed.data,
        fetchedAt: typeof meta.fetchedAt === 'string' ? meta.fetchedAt : undefined,
        sourceUrl: typeof meta.sourceUrl === 'string' ? meta.sourceUrl : this.#catalogUrl,
      };
    } catch {
      return undefined;
    }
  }

  async #writeCache(bytes: Uint8Array, sha256: string, sourceUrl: string): Promise<void> {
    const directory = this.#cacheDirectory();
    await mkdir(directory, { recursive: true });
    const meta: CatalogCacheMeta = {
      sha256,
      fetchedAt: new Date().toISOString(),
      sourceUrl,
    };
    await writeFile(path.join(directory, CACHE_FILE_NAME), bytes);
    await writeFile(path.join(directory, META_FILE_NAME), `${JSON.stringify(meta, null, 2)}\n`);
  }

  #readmeCachePath(entry: PluginCommunityEntry, fileName: PluginReadmeFileName): string {
    const tag = entry.releaseTag.replace(/[^\w.-]+/gu, '_');
    return path.join(this.#cacheDirectory(), 'readme', entry.id, tag, fileName);
  }

  async #readReadmeCache(
    entry: PluginCommunityEntry,
    fileName: PluginReadmeFileName,
  ): Promise<{ markdown: string; ref: string } | undefined> {
    try {
      const filePath = this.#readmeCachePath(entry, fileName);
      const raw = await readFile(filePath);
      if (raw.byteLength === 0 || raw.byteLength > PLUGIN_README_MAX_BYTES) return undefined;
      let ref = entry.releaseTag;
      try {
        const storedRef = (await readFile(`${filePath}.ref`, 'utf8')).trim();
        if (storedRef !== '') ref = storedRef;
      } catch {
        // Older cache entries did not store a sidecar ref; fall back to releaseTag.
      }
      return { markdown: decodeReadmeBytes(raw), ref };
    } catch {
      return undefined;
    }
  }

  async #writeReadmeCache(
    entry: PluginCommunityEntry,
    fileName: PluginReadmeFileName,
    markdown: string,
    ref: string,
  ): Promise<void> {
    const filePath = this.#readmeCachePath(entry, fileName);
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, markdown, 'utf8');
    await writeFile(`${filePath}.ref`, ref, 'utf8');
  }

  async #fetchReadme(
    entry: PluginCommunityEntry,
    fileName: PluginReadmeFileName,
  ): Promise<{ markdown: string; ref: string } | undefined> {
    const refs = fileName !== 'README.md' && entry.releaseTag !== 'main'
      ? [entry.releaseTag, 'main']
      : [entry.releaseTag];
    for (const ref of refs) {
      const url = pluginReadmeRawUrl(`https://github.com/${entry.repo}`, ref, fileName);
      try {
        const response = await this.#fetchImpl(url, {
          headers: { Accept: 'text/plain, text/markdown;q=0.9, */*;q=0.1' },
          signal: AbortSignal.timeout(15_000),
        });
        if (response.status === 404) continue;
        if (!response.ok) continue;
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes.byteLength === 0 || bytes.byteLength > PLUGIN_README_MAX_BYTES) continue;
        const markdown = decodeReadmeBytes(bytes);
        if (markdown.startsWith('<!DOCTYPE html') || markdown.startsWith('<html')) continue;
        return { markdown, ref };
      } catch {
        continue;
      }
    }
    return undefined;
  }

  #mediaCachePaths(remoteUrl: string): { binPath: string; metaPath: string } {
    const hash = createHash('sha256').update(remoteUrl).digest('hex');
    const dir = path.join(this.#cacheDirectory(), 'media');
    return {
      binPath: path.join(dir, `${hash}.bin`),
      metaPath: path.join(dir, `${hash}.meta.json`),
    };
  }

  async #readMediaCache(remoteUrl: string): Promise<{ bytes: Buffer; mimeType: string } | null> {
    const { binPath, metaPath } = this.#mediaCachePaths(remoteUrl);
    try {
      const [bytes, metaRaw] = await Promise.all([
        readFile(binPath),
        readFile(metaPath, 'utf8'),
      ]);
      const meta = JSON.parse(metaRaw) as Partial<MediaCacheMeta>;
      if (typeof meta.mimeType !== 'string' || !ALLOWED_IMAGE_MIME_TYPES.has(meta.mimeType)) {
        return null;
      }
      if (bytes.byteLength === 0 || bytes.byteLength > PLUGIN_COMMUNITY_MEDIA_MAX_BYTES) {
        return null;
      }
      return { bytes, mimeType: meta.mimeType };
    } catch {
      return null;
    }
  }

  async #writeMediaCache(remoteUrl: string, bytes: Buffer, mimeType: string): Promise<void> {
    const { binPath, metaPath } = this.#mediaCachePaths(remoteUrl);
    await mkdir(path.dirname(binPath), { recursive: true });
    const meta: MediaCacheMeta = {
      mimeType,
      fetchedAt: new Date().toISOString(),
    };
    await writeFile(binPath, bytes);
    await writeFile(metaPath, `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
  }
}

function localeForReadmeFile(fileName: PluginReadmeFileName, requestedLocale: PluginLocaleId): PluginLocaleId {
  if (fileName === 'README.en.md') return 'en';
  if (fileName === 'README.zh-CN.md' || fileName === 'README.zh.md') return 'zh-CN';
  return requestedLocale;
}

function decodeReadmeBytes(bytes: Uint8Array): string {
  return new TextDecoder('utf8', { fatal: false }).decode(bytes).replace(/\0/gu, '');
}
