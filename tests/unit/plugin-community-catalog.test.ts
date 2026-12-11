import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  parseCatalogSha256File,
  pluginCommunityCatalogSchema,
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
});
