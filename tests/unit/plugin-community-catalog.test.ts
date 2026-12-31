import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  DEFAULT_PLUGIN_COMMUNITY_CATALOG_URL,
  FALLBACK_PLUGIN_COMMUNITY_CATALOG_URL,
  parseCatalogSha256File,
  parseLenientPluginCommunityCatalog,
  pluginCommunityCatalogSchema,
  selectCommunityRelease,
} from '../../src/plugins/plugin-community-catalog';
import { resolvePluginDisplayCopy } from '../../src/plugins/plugin-localized-copy';
import { PluginCommunityCatalogStore } from '../../src/main/plugin-community-catalog-store';

const roots: string[] = [];

function temporaryRoot(prefix: string): string {
  const root = mkdtempSync(path.join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

const catalog = {
  schemaVersion: 1 as const,
  generatedAt: '2026-09-06T00:00:00.000Z',
  plugins: [{
    id: 'com.example.palette-tools',
    tier: 'certified' as const,
    repo: 'example/serpent-palette-tools',
    releaseTag: 'v1.2.0',
    version: '1.2.0',
    runtimeMode: 'restricted' as const,
    name: { 'zh-CN': '色板工具', en: 'Palette Tools' },
    description: { 'zh-CN': '提取色板。', en: 'Extract palettes.' },
    assets: [{
      platform: 'any' as const,
      fileName: 'com.example.palette-tools-1.2.0-any.zip',
      sha256: 'a'.repeat(64),
    }],
  }],
  removed: [],
};

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('plugin community catalog', () => {
  it('parses a catalog document and a bare or GNU digest file', () => {
    expect(pluginCommunityCatalogSchema.parse(catalog).plugins[0]?.id).toBe('com.example.palette-tools');
    expect(parseCatalogSha256File(`${'b'.repeat(64)}\n`)).toBe('b'.repeat(64));
    expect(parseCatalogSha256File(`${'C'.repeat(64)}  catalog.v1.json\n`)).toBe('c'.repeat(64));
  });

  it('selects the highest compatible pin for each host without replacing the cached legacy release', async () => {
    const base = catalog.plugins[0]!;
    const release = (version: string, minSerpent: string, platform = 'any') => ({
      version, releaseTag: 'v' + version, minSerpent, runtimeMode: base.runtimeMode,
      assets: [{ platform, fileName: base.id + '-' + version + '-' + platform + '.zip', sha256: 'b'.repeat(64) }],
    });
    const releases = [
      release('1.10.0', '>=0.5.0'), release('1.3.0', '>=0.4.0'),
      release('1.11.0', '>=0.5.0', 'win32-x64'), release('9.0.0', 'invalid'),
    ];
    const bytes = JSON.stringify({ ...catalog, schemaVersion: 2, plugins: [{ ...base, releases }] });
    const store = new PluginCommunityCatalogStore({
      userDataDirectory: temporaryRoot('catalog-versions-'),
      fetchImpl: async url => new Response(String(url).endsWith('.sha256')
        ? createHash('sha256').update(bytes).digest('hex') : bytes),
    });
    const old = await store.load({ serpentVersion: '0.3.9' });
    expect(old.catalog.plugins[0]).toEqual(base);
    const current = await store.load({ refresh: false, serpentVersion: '0.4.0' });
    expect(current.catalog.plugins[0]).toMatchObject(releases[1]!);
    const raw = (await store.load({ refresh: false })).catalog.plugins[0]!;
    expect(selectCommunityRelease(raw, '0.5.0', 'darwin-arm64')).toMatchObject(releases[0]!);
    expect(selectCommunityRelease(raw, '0.5.0', 'win32-x64')).toMatchObject(releases[2]!);
    const newest = raw.releases![0]!;
    const fallback = { ...base, ...newest, releases: [{ ...base, minSerpent: '<0.5.0' }] };
    expect(selectCommunityRelease(fallback, '0.4.0', 'darwin-arm64')).toMatchObject(base);
  });

  it('prefers catalog copy so installed English-only packages follow the app locale', () => {
    const copy = resolvePluginDisplayCopy({
      locale: 'zh-CN',
      fallbackName: 'Palette Tools',
      fallbackDescription: 'Extract palettes.',
      catalog: catalog.plugins[0],
    });
    expect(copy).toEqual({ name: '色板工具', description: '提取色板。' });
  });

  it('serves a cached catalog when the remote digest or fetch fails', async () => {
    const userData = temporaryRoot('serpent-catalog-');
    const json = `${JSON.stringify(catalog)}\n`;
    const digest = createHash('sha256').update(json).digest('hex');
    let calls = 0;
    const fetchImpl: typeof fetch = async (input) => {
      calls += 1;
      const url = String(input);
      if (calls <= 2) {
        if (url.endsWith('.sha256')) return new Response(`${digest}\n`, { status: 200 });
        return new Response(json, { status: 200 });
      }
      return new Response('unavailable', { status: 503 });
    };
    const store = new PluginCommunityCatalogStore({
      userDataDirectory: userData,
      catalogUrl: 'https://example.test/catalog.v1.json',
      fetchImpl,
    });
    const fresh = await store.load({ refresh: true });
    expect(fresh.stale).toBe(false);
    expect(fresh.catalog.plugins).toHaveLength(1);
    const stale = await store.load({ refresh: true });
    expect(stale.stale).toBe(true);
    expect(stale.catalog.plugins[0]?.id).toBe('com.example.palette-tools');
    expect(stale.errorCode).toBe('PLUGIN_CATALOG_UNAVAILABLE');
  });

  it('rejects a catalog whose bytes do not match the published digest', async () => {
    const userData = temporaryRoot('serpent-catalog-bad-');
    mkdirSync(userData, { recursive: true });
    writeFileSync(path.join(userData, 'keep.txt'), 'x');
    const json = `${JSON.stringify(catalog)}\n`;
    const store = new PluginCommunityCatalogStore({
      userDataDirectory: userData,
      catalogUrl: 'https://example.test/catalog.v1.json',
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.endsWith('.sha256')) return new Response(`${'0'.repeat(64)}\n`, { status: 200 });
        return new Response(json, { status: 200 });
      },
    });
    await expect(store.load({ refresh: true })).rejects.toMatchObject({
      code: 'PLUGIN_PACKAGE_HASH_MISMATCH',
    });
  });

  it('fetches the locale README from the pinned tag and skips 404 then HTML', async () => {
    const userData = temporaryRoot('serpent-catalog-readme-');
    const json = `${JSON.stringify(catalog)}\n`;
    const digest = createHash('sha256').update(json).digest('hex');
    const requested: string[] = [];
    const store = new PluginCommunityCatalogStore({
      userDataDirectory: userData,
      catalogUrl: 'https://example.test/catalog.v1.json',
      fetchImpl: async (input) => {
        const url = String(input);
        requested.push(url);
        if (url.includes('zipball')) throw new Error('community channel must not use zipball');
        if (url.endsWith('.sha256')) return new Response(`${digest}\n`, { status: 200 });
        if (url.endsWith('catalog.v1.json')) return new Response(json, { status: 200 });
        if (url.endsWith('README.zh-CN.md')) return new Response('missing', { status: 404 });
        if (url.endsWith('README.zh.md')) {
          return new Response('<!DOCTYPE html><html>not found</html>', { status: 200 });
        }
        if (url.endsWith('README.md')) return new Response('# Palette Tools\n\nExtract palettes.\n', { status: 200 });
        return new Response('no', { status: 404 });
      },
    });
    await store.load({ refresh: true });
    const readme = await store.loadReadme({ pluginId: 'com.example.palette-tools', locale: 'zh-CN' });
    expect(readme).toMatchObject({
      pluginId: 'com.example.palette-tools',
      fileName: 'README.md',
      locale: 'zh-CN',
      requestedLocale: 'zh-CN',
      markdown: '# Palette Tools\n\nExtract palettes.\n',
    });
    const cached = await store.loadReadme({ pluginId: 'com.example.palette-tools', locale: 'zh-CN' });
    expect(cached?.fileName).toBe('README.md');
    expect(requested.filter((url) => url.includes('README.md'))).toHaveLength(1);
  });

  it('validates optional icon paths or allowlisted GitHub HTTPS image URLs and rejects traversal', () => {
    const parsedRelative = pluginCommunityCatalogSchema.parse({
      ...catalog,
      plugins: [{ ...catalog.plugins[0]!, icon: 'docs/icon.svg' }],
    });
    expect(parsedRelative.plugins[0]?.icon).toBe('docs/icon.svg');

    const poolSvgUrl = 'https://raw.githubusercontent.com/example/plugin-pool/main/icons/com.example.palette-tools.svg';
    const parsedRemote = pluginCommunityCatalogSchema.parse({
      ...catalog,
      plugins: [{ ...catalog.plugins[0]!, icon: poolSvgUrl }],
    });
    expect(parsedRemote.plugins[0]?.icon).toBe(poolSvgUrl);

    expect(() => pluginCommunityCatalogSchema.parse({
      ...catalog,
      plugins: [{ ...catalog.plugins[0]!, icon: '../secret.png' }],
    })).toThrow();
    expect(() => pluginCommunityCatalogSchema.parse({
      ...catalog,
      plugins: [{ ...catalog.plugins[0]!, icon: 'https://evil.example.test/icon.svg' }],
    })).toThrow();
  });

  it('proxies and caches allowlisted community images while blocking unsafe hosts, MIME types, or redirects', async () => {
    const userData = temporaryRoot('serpent-catalog-media-');
    let fetches = 0;
    const pngBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const store = new PluginCommunityCatalogStore({
      userDataDirectory: userData,
      fetchImpl: async (input) => {
        fetches += 1;
        const url = String(input);
        if (url.endsWith('/preview.png')) {
          return new Response(pngBytes, {
            status: 200,
            headers: { 'content-type': 'image/png' },
          });
        }
        if (url.endsWith('/icon.svg')) {
          return new Response('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"></svg>', {
            status: 200,
            headers: { 'content-type': 'text/plain; charset=utf-8' },
          });
        }
        if (url.endsWith('/bad.svg')) {
          return new Response('<html>not-svg</html>', {
            status: 200,
            headers: { 'content-type': 'text/plain; charset=utf-8' },
          });
        }
        if (url.endsWith('/html-spoof.png')) {
          return new Response('<html>bad</html>', {
            status: 200,
            headers: { 'content-type': 'text/html' },
          });
        }
        if (url.endsWith('/redirected.png')) {
          const response = new Response(pngBytes, {
            status: 200,
            headers: { 'content-type': 'image/png' },
          });
          Object.defineProperty(response, 'url', { value: 'https://evil.example.test/steal.png' });
          return response;
        }
        return new Response('missing', { status: 404 });
      },
    });

    const ok = await store.loadMediaImage('https://raw.githubusercontent.com/example/repo/v1.0.0/preview.png');
    expect(ok?.mimeType).toBe('image/png');
    expect(ok?.bytes).toEqual(Buffer.from(pngBytes));

    // Second fetch hits local disk cache without invoking fetchImpl again.
    const fromCache = await store.loadMediaImage('https://raw.githubusercontent.com/example/repo/v1.0.0/preview.png');
    expect(fromCache?.bytes).toEqual(Buffer.from(pngBytes));
    expect(fetches).toBe(1);

    const svg = await store.loadMediaImage('https://raw.githubusercontent.com/example/repo/main/icon.svg');
    expect(svg?.mimeType).toBe('image/svg+xml');
    expect(svg?.bytes.toString('utf8')).toContain('<svg');
    await expect(store.loadMediaImage('https://raw.githubusercontent.com/example/repo/main/bad.svg')).resolves.toBeNull();

    await expect(store.loadMediaImage('https://evil.example.test/preview.png')).resolves.toBeNull();
    await expect(store.loadMediaImage('http://raw.githubusercontent.com/example/repo/v1.0.0/preview.png')).resolves.toBeNull();
    await expect(store.loadMediaImage('https://raw.githubusercontent.com/example/repo/v1.0.0/html-spoof.png')).resolves.toBeNull();
    await expect(store.loadMediaImage('https://raw.githubusercontent.com/example/repo/v1.0.0/redirected.png')).resolves.toBeNull();
  });

  it('falls back to main for localized README files when missing on the release tag', async () => {
    const userData = temporaryRoot('serpent-readme-fallback-');
    const json = `${JSON.stringify({
      ...catalog,
      plugins: [{
        ...catalog.plugins[0]!,
        assets: [{ ...catalog.plugins[0]!.assets[0]!, sizeBytes: 123_456 }],
      }],
    })}\n`;
    const digest = createHash('sha256').update(json).digest('hex');
    const store = new PluginCommunityCatalogStore({
      userDataDirectory: userData,
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.endsWith('.sha256')) return new Response(`${digest}\n`, { status: 200 });
        if (url.endsWith('/catalog.v1.json')) return new Response(json, { status: 200 });
        if (url.endsWith('/main/README.zh-CN.md')) {
          return new Response('# 中文说明\n\n![预览](./docs/preview.png)\n', { status: 200 });
        }
        return new Response('missing', { status: 404 });
      },
    });
    const readme = await store.loadReadme({
      pluginId: 'com.example.palette-tools',
      locale: 'zh-CN',
    });
    expect(readme).toEqual({
      pluginId: 'com.example.palette-tools',
      fileName: 'README.zh-CN.md',
      locale: 'zh-CN',
      requestedLocale: 'zh-CN',
      ref: 'main',
      markdown: '# 中文说明\n\n![预览](./docs/preview.png)\n',
    });
  });

  it('fetches catalog.v2.json by default and falls back to catalog.v1.json on 404', async () => {
    expect(DEFAULT_PLUGIN_COMMUNITY_CATALOG_URL.endsWith('/catalog.v2.json')).toBe(true);
    expect(FALLBACK_PLUGIN_COMMUNITY_CATALOG_URL.endsWith('/catalog.v1.json')).toBe(true);

    const userDataV2 = temporaryRoot('serpent-catalog-v2-');
    const v2Json = `${JSON.stringify({ ...catalog, schemaVersion: 2 })}\n`;
    const v2Digest = createHash('sha256').update(v2Json).digest('hex');
    const requestedV2: string[] = [];
    const storeV2 = new PluginCommunityCatalogStore({
      userDataDirectory: userDataV2,
      fetchImpl: async (input) => {
        const url = String(input);
        requestedV2.push(url);
        if (url === `${DEFAULT_PLUGIN_COMMUNITY_CATALOG_URL}.sha256`) {
          return new Response(`${v2Digest}\n`, { status: 200 });
        }
        if (url === DEFAULT_PLUGIN_COMMUNITY_CATALOG_URL) {
          return new Response(v2Json, { status: 200 });
        }
        return new Response('missing', { status: 404 });
      },
    });
    const loadedV2 = await storeV2.load({ refresh: true });
    expect(loadedV2.sourceUrl).toBe(DEFAULT_PLUGIN_COMMUNITY_CATALOG_URL);
    expect(loadedV2.catalog.schemaVersion).toBe(2);
    expect(requestedV2.some((url) => url.endsWith('/catalog.v1.json'))).toBe(false);

    const userDataFallback = temporaryRoot('serpent-catalog-v1-fallback-');
    const v1Json = `${JSON.stringify(catalog)}\n`;
    const v1Digest = createHash('sha256').update(v1Json).digest('hex');
    const storeFallback = new PluginCommunityCatalogStore({
      userDataDirectory: userDataFallback,
      fetchImpl: async (input) => {
        const url = String(input);
        if (url === `${FALLBACK_PLUGIN_COMMUNITY_CATALOG_URL}.sha256`) {
          return new Response(`${v1Digest}\n`, { status: 200 });
        }
        if (url === FALLBACK_PLUGIN_COMMUNITY_CATALOG_URL) {
          return new Response(v1Json, { status: 200 });
        }
        return new Response('missing', { status: 404 });
      },
    });
    const loadedFallback = await storeFallback.load({ refresh: true });
    expect(loadedFallback.sourceUrl).toBe(FALLBACK_PLUGIN_COMMUNITY_CATALOG_URL);
    expect(loadedFallback.catalog.plugins[0]?.id).toBe('com.example.palette-tools');
  });

  it('tolerates future schema fields, unknown platforms, bad optional icons, and isolates unsupported entries', () => {
    const futureCatalog = {
      schemaVersion: 3,
      generatedAt: '2027-01-01T00:00:00.000Z',
      futureRootMeta: { channel: 'stable' },
      plugins: [
        {
          ...catalog.plugins[0]!,
          runtimeMode: 'trusted',
          icon: '../invalid-traversal.png',
          futureEntryField: ['tag-a', 'tag-b'],
          name: { en: 'English Only Plugin', ja: '日本語' },
          description: { 'zh-CN': '仅有中文简介', extraLocale: 'ignored' },
          assets: [
            {
              platform: 'linux-riscv64',
              fileName: 'com.example.palette-tools-1.2.0-linux-riscv64.zip',
              sha256: 'b'.repeat(64),
            },
            {
              platform: 'any',
              fileName: 'com.example.palette-tools-1.2.0-any.zip',
              sha256: 'a'.repeat(64),
              sizeBytes: -10,
              signature: 'future-sig',
            },
          ],
        },
        {
          ...catalog.plugins[0]!,
          id: 'com.example.future-wasm',
          runtimeMode: 'wasm-sandbox',
        },
      ],
      removed: [
        {
          id: 'com.example.withdrawn',
          reason: { en: 'Withdrawn upstream.' },
          withdrawnAt: '2027-01-01',
        },
        {
          id: 'BadId',
          reason: { en: 'Skipped invalid removed id' },
        },
      ],
    };

    const parsed = parseLenientPluginCommunityCatalog(futureCatalog);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) throw new Error('Expected lenient catalog parse to succeed');
    expect(parsed.data.schemaVersion).toBe(3);
    expect(parsed.data.plugins).toHaveLength(1);
    expect(parsed.data.plugins[0]).toMatchObject({
      id: 'com.example.palette-tools',
      runtimeMode: 'unrestricted',
      name: { 'zh-CN': 'English Only Plugin', en: 'English Only Plugin' },
      description: { 'zh-CN': '仅有中文简介', en: '仅有中文简介' },
      assets: [{
        platform: 'any',
        fileName: 'com.example.palette-tools-1.2.0-any.zip',
        sha256: 'a'.repeat(64),
      }],
    });
    expect(parsed.data.plugins[0]?.icon).toBeUndefined();
    expect(parsed.data.plugins[0]?.assets[0]?.sizeBytes).toBeUndefined();
    expect(parsed.data.removed).toEqual([{
      id: 'com.example.withdrawn',
      reason: { 'zh-CN': 'Withdrawn upstream.', en: 'Withdrawn upstream.' },
    }]);
  });
});
