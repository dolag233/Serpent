import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createPluginPackageRequestHandler } from '../../src/main/plugin-package-ipc';
import { PluginPackageManager } from '../../src/main/plugin-package-manager';
import {
  parsePluginManagerResponse,
  pluginManagerRequestSchema,
} from '../../src/shared/plugin-manager-api';
import manifestFixture from '../fixtures/plugin-manifests/palette-tools.serpent-plugin.json';

const roots: string[] = [];

function temporaryRoot(prefix: string): string {
  const root = mkdtempSync(path.join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

function writePlugin(
  directory: string,
  overrides: Partial<{ version: string; permissions: string[] }> = {},
): void {
  const manifest = {
    ...manifestFixture,
    version: overrides.version ?? manifestFixture.version,
    permissions: overrides.permissions ?? manifestFixture.permissions,
  };
  mkdirSync(path.join(directory, 'dist', 'ui'), { recursive: true });
  writeFileSync(path.join(directory, 'serpent-plugin.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  writeFileSync(path.join(directory, 'dist', 'main.js'), `export const version = ${JSON.stringify(manifest.version)};\n`);
  writeFileSync(path.join(directory, 'dist', 'ui', 'index.html'), '<main>palette</main>\n');
  writeFileSync(path.join(directory, 'README.md'), '# Palette Tools\n');
  writeFileSync(path.join(directory, 'LICENSE'), 'MIT\n');
}

function createManager(userDataDirectory: string): PluginPackageManager {
  return new PluginPackageManager({
    userDataDirectory,
    deviceId: path.basename(userDataDirectory),
    serpentVersion: '0.2.4',
    pluginApiVersion: 1,
    platform: 'darwin',
    arch: 'arm64',
    nodeAbi: 140,
  });
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('Plugin package IPC bridge', () => {
  it('parses contribution listing and command invocation requests', () => {
    expect(pluginManagerRequestSchema.parse({
      type: 'plugin-manager.install-github',
      scope: 'user',
      repository: 'owner/repository',
      operationId: 'install-1',
    })).toMatchObject({
      type: 'plugin-manager.install-github',
      repository: 'owner/repository',
      operationId: 'install-1',
    });
    expect(pluginManagerRequestSchema.parse({
      type: 'plugin-manager.community-catalog',
      refresh: true,
    })).toEqual({
      type: 'plugin-manager.community-catalog',
      refresh: true,
    });
    expect(pluginManagerRequestSchema.parse({
      type: 'plugin-manager.install-community',
      scope: 'user',
      pluginId: 'com.example.palette-tools',
      operationId: 'install-2',
    })).toMatchObject({
      type: 'plugin-manager.install-community',
      pluginId: 'com.example.palette-tools',
    });
    expect(pluginManagerRequestSchema.parse({
      type: 'plugin-manager.install-control',
      operationId: 'install-1',
      action: 'pause',
    })).toEqual({
      type: 'plugin-manager.install-control',
      operationId: 'install-1',
      action: 'pause',
    });
    expect(pluginManagerRequestSchema.parse({
      type: 'plugin-manager.list-contributions',
      libraryId: 'library-a',
      target: 'menus.asset',
    })).toMatchObject({
      type: 'plugin-manager.list-contributions',
      target: 'menus.asset',
    });
    expect(pluginManagerRequestSchema.parse({
      type: 'plugin-manager.list-contributions',
      libraryId: 'library-a',
      target: 'menus.folder',
    })).toMatchObject({
      type: 'plugin-manager.list-contributions',
      target: 'menus.folder',
    });
    expect(pluginManagerRequestSchema.parse({
      type: 'plugin-manager.list-contributions',
      libraryId: 'library-a',
      target: 'menus.collection',
    })).toMatchObject({
      type: 'plugin-manager.list-contributions',
      target: 'menus.collection',
    });
    expect(pluginManagerRequestSchema.parse({
      type: 'plugin-manager.list-contributions',
      libraryId: 'library-a',
      target: 'menus.workspace',
    })).toMatchObject({
      type: 'plugin-manager.list-contributions',
      target: 'menus.workspace',
    });
    expect(pluginManagerRequestSchema.parse({
      type: 'plugin-manager.list-contributions',
      libraryId: 'library-a',
      target: 'toolbar',
    })).toMatchObject({
      type: 'plugin-manager.list-contributions',
      target: 'toolbar',
    });
    expect(pluginManagerRequestSchema.parse({
      type: 'plugin-manager.list-contributions',
      libraryId: 'library-a',
      target: 'inspector.sections',
    })).toMatchObject({
      type: 'plugin-manager.list-contributions',
      target: 'inspector.sections',
    });
    expect(pluginManagerRequestSchema.parse({
      type: 'plugin-manager.list-contributions',
      libraryId: 'library-a',
      target: 'viewer.actions',
    })).toMatchObject({
      type: 'plugin-manager.list-contributions',
      target: 'viewer.actions',
    });
    expect(pluginManagerRequestSchema.parse({
      type: 'plugin-manager.list-contributions',
      libraryId: 'library-a',
      target: 'shortcuts',
    })).toMatchObject({
      type: 'plugin-manager.list-contributions',
      target: 'shortcuts',
    });
    expect(pluginManagerRequestSchema.parse({
      type: 'plugin-manager.run-command',
      libraryId: 'library-a',
      pluginId: 'com.example.menu',
      commandId: 'probe.write-selection',
      assetIds: ['asset-1'],
    })).toMatchObject({
      type: 'plugin-manager.run-command',
      pluginId: 'com.example.menu',
      commandId: 'probe.write-selection',
    });
    expect(pluginManagerRequestSchema.parse({
      type: 'plugin-manager.run-command',
      libraryId: 'library-a',
      pluginId: 'com.example.menu',
      commandId: 'probe.write-folder',
      folderIds: ['folder-1'],
    })).toMatchObject({
      type: 'plugin-manager.run-command',
      commandId: 'probe.write-folder',
      folderIds: ['folder-1'],
    });
    expect(pluginManagerRequestSchema.parse({
      type: 'plugin-manager.run-command',
      libraryId: 'library-a',
      pluginId: 'com.example.menu',
      commandId: 'probe.write-collection',
      collectionIds: ['collection-1'],
    })).toMatchObject({
      type: 'plugin-manager.run-command',
      commandId: 'probe.write-collection',
      collectionIds: ['collection-1'],
    });
    expect(() => pluginManagerRequestSchema.parse({
      type: 'plugin-manager.run-command',
      libraryId: 'library-a',
      assetIds: ['asset-1'],
    })).toThrow();
  });

  it('routes preview and thumbnail provider broker requests without exposing paths', async () => {
    const userData = temporaryRoot('serpent-plugin-ipc-media-user-');
    const calls: Array<{ kind: string; assetId: string }> = [];
    const handler = createPluginPackageRequestHandler({
      manager: createManager(userData),
      resolveLibraryDirectory: async () => userData,
      chooseLocalPackage: async () => undefined,
      mediaProvider: async (input) => {
        calls.push({ kind: input.kind, assetId: input.assetId });
        return {
          status: 'provided',
          assetId: input.assetId,
          kind: input.kind,
          providerId: 'probe-provider',
          media: { mimeType: 'image/png', bytesBase64: 'AAAA' },
        };
      },
    });

    await expect(handler({
      type: 'plugin-manager.thumbnail-provider',
      libraryId: 'library-a',
      assetId: 'asset-1',
      deadlineMs: 100,
    })).resolves.toMatchObject({
      ok: true,
      media: {
        status: 'provided',
        assetId: 'asset-1',
        kind: 'thumbnail',
        media: { mimeType: 'image/png', bytesBase64: 'AAAA' },
      },
    });
    await expect(handler({
      type: 'plugin-manager.preview-provider',
      libraryId: 'library-a',
      assetId: 'asset-2',
    })).resolves.toMatchObject({ ok: true, media: { kind: 'preview' } });
    expect(calls).toEqual([
      { kind: 'thumbnail', assetId: 'asset-1' },
      { kind: 'preview', assetId: 'asset-2' },
    ]);
    expect(JSON.stringify(calls)).not.toContain(userData);
  });

  it('forwards metadata-provider requests through the Main broker seam', async () => {
    const userData = temporaryRoot('serpent-plugin-ipc-metadata-user-');
    const calls: Array<{ assetId: string }> = [];
    const handler = createPluginPackageRequestHandler({
      manager: createManager(userData),
      resolveLibraryDirectory: async () => userData,
      chooseLocalPackage: async () => undefined,
      metadataProvider: async (input) => {
        calls.push({ assetId: input.assetId });
        return {
          status: 'provided',
          assetId: input.assetId,
          providerId: 'probe-metadata',
          metadata: {
            probeKind: 'metadata-extractor',
            extensionUpper: 'PROBE',
          },
        };
      },
    });

    await expect(handler({
      type: 'plugin-manager.metadata-provider',
      libraryId: 'library-a',
      assetId: 'asset-1',
      deadlineMs: 100,
    })).resolves.toMatchObject({
      ok: true,
      metadata: {
        status: 'provided',
        assetId: 'asset-1',
        providerId: 'probe-metadata',
        metadata: {
          probeKind: 'metadata-extractor',
          extensionUpper: 'PROBE',
        },
      },
    });
    expect(calls).toEqual([{ assetId: 'asset-1' }]);
    expect(JSON.stringify(calls)).not.toContain(userData);
  });

  it('forwards import/export/ai provider requests through the Main broker seam', async () => {
    const userData = temporaryRoot('serpent-plugin-ipc-broker-user-');
    const importCalls: Array<{ fileName: string }> = [];
    const exportCalls: Array<{ assetId: string }> = [];
    const aiCalls: Array<{ assetId: string }> = [];
    const handler = createPluginPackageRequestHandler({
      manager: createManager(userData),
      resolveLibraryDirectory: async () => userData,
      chooseLocalPackage: async () => undefined,
      importProvider: async (input) => {
        importCalls.push({ fileName: input.fileName });
        return {
          status: 'provided',
          providerId: 'probe-import',
          importPlan: { accepted: true, note: 'probe-import-accepted' },
        };
      },
      exportProvider: async (input) => {
        exportCalls.push({ assetId: input.assetId });
        return {
          status: 'provided',
          assetId: input.assetId,
          providerId: 'probe-export',
          exportDescriptor: { fileName: 'out.probe', mimeType: 'application/octet-stream' },
        };
      },
      aiProvider: async (input) => {
        aiCalls.push({ assetId: input.assetId });
        return {
          status: 'provided',
          assetId: input.assetId,
          providerId: 'probe-ai',
          analysis: { description: 'Probe', tags: ['probe'], rating: 4 },
        };
      },
    });

    await expect(handler({
      type: 'plugin-manager.import-provider',
      libraryId: 'library-a',
      fileName: 'sample.probe',
      deadlineMs: 100,
    })).resolves.toMatchObject({
      ok: true,
      import: {
        status: 'provided',
        providerId: 'probe-import',
        importPlan: { accepted: true },
      },
    });
    await expect(handler({
      type: 'plugin-manager.export-provider',
      libraryId: 'library-a',
      assetId: 'asset-1',
    })).resolves.toMatchObject({
      ok: true,
      export: { status: 'provided', assetId: 'asset-1' },
    });
    await expect(handler({
      type: 'plugin-manager.ai-provider',
      libraryId: 'library-a',
      assetId: 'asset-2',
    })).resolves.toMatchObject({
      ok: true,
      ai: { status: 'provided', assetId: 'asset-2', analysis: { tags: ['probe'] } },
    });
    expect(importCalls).toEqual([{ fileName: 'sample.probe' }]);
    expect(exportCalls).toEqual([{ assetId: 'asset-1' }]);
    expect(aiCalls).toEqual([{ assetId: 'asset-2' }]);
    expect(JSON.stringify([...importCalls, ...exportCalls, ...aiCalls])).not.toContain(userData);
  });

  it('rejects malformed Renderer input before selecting a path or touching package storage', async () => {
    const userData = temporaryRoot('serpent-plugin-ipc-user-');
    let selectorCalled = false;
    const handler = createPluginPackageRequestHandler({
      manager: createManager(userData),
      resolveLibraryDirectory: async () => undefined,
      chooseLocalPackage: async () => {
        selectorCalled = true;
        return undefined;
      },
    });

    await expect(handler({ type: 'plugin-manager.install-github', repository: 'https://example.com/nope' }))
      .resolves.toEqual({ ok: false, code: 'invalid-request' });
    expect(selectorCalled).toBe(false);
  });

  it('returns a community catalog snapshot from Main without exposing asset hashes', async () => {
    const userData = temporaryRoot('serpent-plugin-ipc-catalog-');
    const catalogJson = `${JSON.stringify({
      schemaVersion: 1,
      generatedAt: '2026-09-06T00:00:00.000Z',
      plugins: [{
        id: 'com.example.palette-tools',
        tier: 'first-party',
        repo: 'example/serpent-palette-tools',
        releaseTag: 'v1.2.0',
        version: '1.2.0',
        runtimeMode: 'restricted',
        name: { 'zh-CN': '色板工具', en: 'Palette Tools' },
        description: { 'zh-CN': '提取色板。', en: 'Extract palettes.' },
        assets: [{
          platform: 'any',
          fileName: 'com.example.palette-tools-1.2.0-any.zip',
          sha256: 'a'.repeat(64),
        }],
      }],
      removed: [],
    })}\n`;
    const { PluginCommunityCatalogStore } = await import('../../src/main/plugin-community-catalog-store');
    const { createHash } = await import('node:crypto');
    const digest = createHash('sha256').update(catalogJson).digest('hex');
    const store = new PluginCommunityCatalogStore({
      userDataDirectory: userData,
      catalogUrl: 'https://example.test/catalog.v1.json',
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.endsWith('.sha256')) return new Response(`${digest}\n`, { status: 200 });
        return new Response(catalogJson, { status: 200 });
      },
    });
    const handler = createPluginPackageRequestHandler({
      manager: createManager(userData),
      communityCatalog: store,
      resolveLibraryDirectory: async () => undefined,
      chooseLocalPackage: async () => undefined,
    });
    await expect(handler({ type: 'plugin-manager.community-catalog', refresh: true })).resolves.toMatchObject({
      ok: true,
      catalog: {
        stale: false,
        plugins: [{
          pluginId: 'com.example.palette-tools',
          tier: 'first-party',
          author: 'example',
          compatible: true,
        }],
      },
    });
  });

  it('returns a locale README and prefers the catalog author field', async () => {
    const userData = temporaryRoot('serpent-plugin-ipc-readme-');
    const catalogJson = `${JSON.stringify({
      schemaVersion: 1,
      generatedAt: '2026-09-06T00:00:00.000Z',
      plugins: [{
        id: 'com.example.palette-tools',
        tier: 'first-party',
        repo: 'example/serpent-palette-tools',
        releaseTag: 'v1.2.0',
        version: '1.2.0',
        runtimeMode: 'restricted',
        author: 'Ada',
        name: { 'zh-CN': '色板工具', en: 'Palette Tools' },
        description: { 'zh-CN': '提取色板。', en: 'Extract palettes.' },
        assets: [{
          platform: 'any',
          fileName: 'com.example.palette-tools-1.2.0-any.zip',
          sha256: 'a'.repeat(64),
        }],
      }],
      removed: [],
    })}\n`;
    const { PluginCommunityCatalogStore } = await import('../../src/main/plugin-community-catalog-store');
    const { createHash } = await import('node:crypto');
    const digest = createHash('sha256').update(catalogJson).digest('hex');
    const store = new PluginCommunityCatalogStore({
      userDataDirectory: userData,
      catalogUrl: 'https://example.test/catalog.v1.json',
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.includes('zipball')) throw new Error('community channel must not use zipball');
        if (url.endsWith('.sha256')) return new Response(`${digest}\n`, { status: 200 });
        if (url.endsWith('catalog.v1.json')) return new Response(catalogJson, { status: 200 });
        if (url.endsWith('README.en.md')) return new Response('# Palette Tools\n', { status: 200 });
        return new Response('missing', { status: 404 });
      },
    });
    const handler = createPluginPackageRequestHandler({
      manager: createManager(userData),
      communityCatalog: store,
      resolveLibraryDirectory: async () => undefined,
      chooseLocalPackage: async () => undefined,
    });
    await expect(handler({ type: 'plugin-manager.community-catalog', refresh: true })).resolves.toMatchObject({
      ok: true,
      catalog: { plugins: [{ author: 'Ada' }] },
    });
    expect(pluginManagerRequestSchema.parse({
      type: 'plugin-manager.community-readme',
      pluginId: 'com.example.palette-tools',
      locale: 'en',
    })).toEqual({
      type: 'plugin-manager.community-readme',
      pluginId: 'com.example.palette-tools',
      locale: 'en',
    });
    await expect(handler({
      type: 'plugin-manager.community-readme',
      pluginId: 'com.example.palette-tools',
      locale: 'en',
    })).resolves.toMatchObject({
      ok: true,
      readme: {
        pluginId: 'com.example.palette-tools',
        fileName: 'README.en.md',
        locale: 'en',
        markdown: '# Palette Tools\n',
      },
    });
    await expect(handler({
      type: 'plugin-manager.community-readme',
      pluginId: 'com.missing.plugin',
      locale: 'en',
    })).resolves.toMatchObject({
      ok: false,
      failureCode: 'PLUGIN_COMMUNITY_ENTRY_INVALID',
    });
  });

  it('marks community entries incompatible and blocks pre-download install when minSerpent exceeds host version', async () => {
    const userData = temporaryRoot('serpent-plugin-ipc-min-serpent-');
    const catalogJson = `${JSON.stringify({
      schemaVersion: 2,
      generatedAt: '2026-12-19T00:00:00.000Z',
      plugins: [
        {
          id: 'com.example.compatible-plugin',
          tier: 'first-party',
          repo: 'example/compatible-plugin',
          releaseTag: 'v0.1.0',
          version: '0.1.0',
          runtimeMode: 'restricted',
          minSerpent: '>=0.2.0 <1.0.0',
          name: { 'zh-CN': '兼容插件', en: 'Compatible Plugin' },
          description: { 'zh-CN': '支持当前版本。', en: 'Supports current host.' },
          assets: [{
            platform: 'any',
            fileName: 'com.example.compatible-plugin-0.1.0-any.zip',
            sha256: 'a'.repeat(64),
          }],
          releases: ['0.2.0', '0.3.0'].map(version => ({
            version, releaseTag: 'v' + version, runtimeMode: 'restricted', minSerpent: '>=' + version,
            assets: [{
              platform: 'any', fileName: 'com.example.compatible-plugin-' + version + '-any.zip',
              sha256: 'c'.repeat(64),
            }],
          })),
        },
        {
          id: 'com.example.newer-host-only',
          tier: 'first-party',
          repo: 'example/newer-host-only',
          releaseTag: 'v0.5.0',
          version: '0.5.0',
          runtimeMode: 'unrestricted',
          minSerpent: '>=0.3.12 <1.0.0',
          name: { 'zh-CN': '新版专用插件', en: 'Newer Host Plugin' },
          description: { 'zh-CN': '需要更高版本宿主。', en: 'Requires newer Serpent.' },
          assets: [{
            platform: 'any',
            fileName: 'com.example.newer-host-only-0.5.0-any.zip',
            sha256: 'b'.repeat(64),
          }],
        },
      ],
      removed: [],
    })}\n`;
    const { PluginCommunityCatalogStore } = await import('../../src/main/plugin-community-catalog-store');
    const { createHash } = await import('node:crypto');
    const digest = createHash('sha256').update(catalogJson).digest('hex');
    let releaseDownloadAttempted = false;
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith('.sha256')) return new Response(`${digest}\n`, { status: 200 });
      if (url.endsWith('catalog.v1.json')) return new Response(catalogJson, { status: 200 });
      releaseDownloadAttempted = true;
      return new Response('should not download release asset', { status: 500 });
    };
    const store = new PluginCommunityCatalogStore({
      userDataDirectory: userData,
      catalogUrl: 'https://example.test/catalog.v1.json',
      fetchImpl,
    });
    const manager = createManager(userData); // host serpentVersion is 0.2.4
    const install = vi.spyOn(manager, 'installFromCommunity').mockRejectedValue(new Error('stop before download'));
    const handler = createPluginPackageRequestHandler({
      manager,
      communityCatalog: store,
      fetchImpl,
      resolveLibraryDirectory: async () => undefined,
      chooseLocalPackage: async () => undefined,
    });

    const catalogResponse = parsePluginManagerResponse(
      await handler({ type: 'plugin-manager.community-catalog', refresh: true }),
    );
    expect(catalogResponse).toMatchObject({
      ok: true,
      catalog: {
        plugins: [
          {
            pluginId: 'com.example.compatible-plugin',
            version: '0.2.0',
            compatibility: [
              { version: '0.3.0', range: '>=0.3.0', platforms: ['any'] },
              { version: '0.2.0', range: '>=0.2.0', platforms: ['any'] },
              { version: '0.1.0', range: '>=0.2.0 <1.0.0', platforms: ['any'] },
            ],
            compatible: true,
          },
          {
            pluginId: 'com.example.newer-host-only',
            compatible: false,
            incompatibilityReason: 'serpent-version',
            minSerpent: '>=0.3.12 <1.0.0',
          },
        ],
      },
    });

    await expect(handler({
      type: 'plugin-manager.install-community',
      scope: 'user',
      pluginId: 'com.example.newer-host-only',
    })).resolves.toMatchObject({
      ok: false,
      code: 'operation-failed',
      failureCode: 'PLUGIN_PACKAGE_INCOMPATIBLE',
    });
    expect(install).not.toHaveBeenCalled();
    await handler({
      type: 'plugin-manager.install-community', scope: 'user', pluginId: 'com.example.compatible-plugin',
    });
    expect(install).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      version: '0.2.0', releaseTag: 'v0.2.0', sha256: 'c'.repeat(64),
      assetFileName: 'com.example.compatible-plugin-0.2.0-any.zip',
    }));
    expect(releaseDownloadAttempted).toBe(false);
  });

  it('checks eligible updates when enabling the global auto-update policy', async () => {
    const userData = temporaryRoot('serpent-plugin-ipc-global-auto-update-');
    const manager = createManager(userData);
    const applyUpdates = vi.spyOn(manager, 'applyEligibleGitHubAutoUpdates').mockResolvedValue([]);
    const handler = createPluginPackageRequestHandler({
      manager,
      resolveLibraryDirectory: async () => undefined,
      chooseLocalPackage: async () => undefined,
    });

    await expect(handler({
      type: 'plugin-manager.set-global-auto-update',
      enabled: true,
    })).resolves.toMatchObject({ ok: true, autoUpdateAll: true });
    expect(applyUpdates).toHaveBeenCalledTimes(1);

    applyUpdates.mockClear();
    await expect(handler({
      type: 'plugin-manager.set-global-auto-update',
      enabled: false,
    })).resolves.toMatchObject({ ok: true, autoUpdateAll: false });
    expect(applyUpdates).not.toHaveBeenCalled();
  });

  it('keeps a Main-selected local path out of Renderer responses and supports a cancelled picker', async () => {
    const source = temporaryRoot('serpent-plugin-ipc-source-');
    const userData = temporaryRoot('serpent-plugin-ipc-user-');
    writePlugin(source);
    let selected: string | undefined = source;
    const handler = createPluginPackageRequestHandler({
      manager: createManager(userData),
      resolveLibraryDirectory: async () => undefined,
      chooseLocalPackage: async () => selected,
    });

    const installed = await handler({ type: 'plugin-manager.install-local', scope: 'user', sourceKind: 'folder' });
    expect(installed.ok).toBe(true);
    expect(JSON.stringify(installed)).not.toContain(source);
    if (installed.ok && 'packages' in installed) {
      expect(installed.packages).toMatchObject([{
        pluginId: 'com.example.palette-tools',
        scope: 'user',
        source: { kind: 'local-directory' },
        trust: 'trusted',
      }]);
    }

    selected = undefined;
    await expect(handler({ type: 'plugin-manager.install-local', scope: 'user', sourceKind: 'folder' }))
      .resolves.toEqual({ ok: false, code: 'selection-cancelled' });
  });

  it('asks Main for a ZIP picker or a folder picker, never a combined one', async () => {
    const kinds: string[] = [];
    const handler = createPluginPackageRequestHandler({
      manager: createManager(temporaryRoot('serpent-plugin-ipc-source-kind-user-')),
      resolveLibraryDirectory: async () => undefined,
      chooseLocalPackage: async (sourceKind) => {
        kinds.push(sourceKind);
        return undefined;
      },
    });

    await expect(handler({
      type: 'plugin-manager.install-local',
      scope: 'user',
      sourceKind: 'zip',
    })).resolves.toEqual({ ok: false, code: 'selection-cancelled' });
    await expect(handler({
      type: 'plugin-manager.install-local',
      scope: 'user',
      sourceKind: 'folder',
    })).resolves.toEqual({ ok: false, code: 'selection-cancelled' });
    expect(kinds).toEqual(['zip', 'folder']);
    expect(() => pluginManagerRequestSchema.parse({
      type: 'plugin-manager.install-local',
      scope: 'user',
    })).toThrow();
  });

  it('returns plugin command failure diagnostics through the management bridge', async () => {
    const userData = temporaryRoot('serpent-plugin-ipc-command-error-user-');
    const handler = createPluginPackageRequestHandler({
      manager: createManager(userData),
      resolveLibraryDirectory: async () => userData,
      chooseLocalPackage: async () => undefined,
      activationCoordinator: {
        runCommand: vi.fn(async () => ({
          complete: {
            invokeId: '59847245-d394-4012-ad75-35f837393a8f',
            status: 'failed' as const,
            errorCode: 'PLUGIN_COMMAND_HANDLER_FAILED',
            errorDetail: 'The compression plan could not be confirmed.',
          },
          timedOut: false,
        })),
      } as never,
    });

    await expect(handler({
      type: 'plugin-manager.run-command',
      libraryId: 'library-a',
      contributionId: 'com.example.probe.command',
    })).resolves.toEqual({
      ok: false,
      code: 'operation-failed',
      failureCode: 'PLUGIN_COMMAND_HANDLER_FAILED',
      message: 'The compression plan could not be confirmed.',
    });
  });

  it('forwards invocation context to the activation coordinator', async () => {
    const userData = temporaryRoot('serpent-plugin-ipc-invocation-user-');
    const runCommand = vi.fn(async () => ({
      complete: {
        invokeId: '59847245-d394-4012-ad75-35f837393a8f',
        status: 'succeeded' as const,
      },
      timedOut: false,
    }));
    const handler = createPluginPackageRequestHandler({
      manager: createManager(userData),
      resolveLibraryDirectory: async () => userData,
      chooseLocalPackage: async () => undefined,
      activationCoordinator: { runCommand } as never,
    });
    const invocation = {
      contextId: 'context-1',
      revision: 1,
      libraryId: 'library-a',
      selection: {
        refs: ['asset-1'],
        assetIds: ['asset-1'],
        folderIds: [],
        collectionIds: [],
        assets: [],
      },
      browse: {},
      viewer: { active: false },
    };

    await expect(handler({
      type: 'plugin-manager.run-command',
      libraryId: 'library-a',
      contributionId: 'com.example.probe.command',
      invocation,
    })).resolves.toEqual({ ok: true, executed: true });
    expect(runCommand).toHaveBeenCalledWith(expect.objectContaining({
      libraryId: 'library-a',
      contributionId: 'com.example.probe.command',
      invocation,
    }));
  });

  it('returns both exact conflict candidates, then requires library trust before it resolves', async () => {
    const userSource = temporaryRoot('serpent-plugin-ipc-user-source-');
    const librarySource = temporaryRoot('serpent-plugin-ipc-library-source-');
    const userData = temporaryRoot('serpent-plugin-ipc-user-');
    const library = temporaryRoot('serpent-plugin-ipc-library-');
    writePlugin(userSource, { version: '1.2.0' });
    writePlugin(librarySource, { version: '1.3.0' });
    let selected = userSource;
    const handler = createPluginPackageRequestHandler({
      manager: createManager(userData),
      resolveLibraryDirectory: async (libraryId) => libraryId === 'library-a' ? library : undefined,
      chooseLocalPackage: async () => selected,
    });

    await expect(handler({ type: 'plugin-manager.install-local', scope: 'user', sourceKind: 'folder' })).resolves.toMatchObject({ ok: true });
    selected = librarySource;
    await expect(handler({
      type: 'plugin-manager.install-local',
      sourceKind: 'folder',
      scope: 'library',
      libraryId: 'library-a',
    })).resolves.toMatchObject({ ok: true });

    const listed = await handler({ type: 'plugin-manager.list', libraryId: 'library-a' });
    expect(listed.ok).toBe(true);
    if (!listed.ok || !('packages' in listed)) throw new Error('Expected a package listing.');
    const conflict = listed.resolutions.find((item) => item.status === 'conflict');
    expect(conflict).toMatchObject({
      pluginId: 'com.example.palette-tools',
      candidates: [
        { scope: 'user', version: '1.2.0', trust: 'trusted' },
        { scope: 'library', version: '1.3.0', trust: 'untrusted' },
      ],
    });
    if (conflict?.status !== 'conflict') throw new Error('Expected a conflict resolution.');
    const libraryCandidate = conflict.candidates.find((candidate) => candidate.scope === 'library');
    if (libraryCandidate === undefined) throw new Error('Expected the library candidate.');

    const pending = await handler({
      type: 'plugin-manager.resolve',
      libraryId: 'library-a',
      pluginId: 'com.example.palette-tools',
      selection: 'use-library',
      packageHash: libraryCandidate.packageHash,
    });
    expect(pending).toMatchObject({
      ok: true,
      resolutions: [{ status: 'awaiting-trust', packageHash: libraryCandidate.packageHash }],
    });

    const trusted = await handler({
      type: 'plugin-manager.trust',
      scope: 'library',
      libraryId: 'library-a',
      pluginId: 'com.example.palette-tools',
      packageHash: libraryCandidate.packageHash,
      decision: 'trusted',
    });
    expect(trusted).toMatchObject({
      ok: true,
      resolutions: [{
        status: 'resolved',
        selection: 'use-library',
        packageHash: libraryCandidate.packageHash,
      }],
    });
  });

  it('notifies Main after trust and safe-mode mutations so the Host can refresh', async () => {
    const source = temporaryRoot('serpent-plugin-ipc-refresh-source-');
    const userData = temporaryRoot('serpent-plugin-ipc-refresh-user-');
    const library = temporaryRoot('serpent-plugin-ipc-refresh-library-');
    writePlugin(source);
    const mutations: Array<{ requestType: string; libraryId?: string }> = [];
    const handler = createPluginPackageRequestHandler({
      manager: createManager(userData),
      resolveLibraryDirectory: async (libraryId) => libraryId === 'library-a' ? library : undefined,
      chooseLocalPackage: async () => source,
      afterMutation: async (context) => {
        mutations.push({
          requestType: context.requestType,
          ...(context.libraryId === undefined ? {} : { libraryId: context.libraryId }),
        });
      },
    });

    const installed = await handler({
      type: 'plugin-manager.install-local',
      sourceKind: 'folder',
      scope: 'library',
      libraryId: 'library-a',
    });
    expect(installed).toMatchObject({ ok: true });
    if (!installed.ok || !('packages' in installed)) throw new Error('expected install');
    const packageHash = installed.packages[0]?.packageHash;
    expect(packageHash).toBeTypeOf('string');

    await handler({
      type: 'plugin-manager.trust',
      scope: 'library',
      libraryId: 'library-a',
      pluginId: 'com.example.palette-tools',
      packageHash: packageHash!,
      decision: 'trusted',
    });
    await handler({ type: 'plugin-manager.safe-mode', enabled: true });

    expect(mutations).toEqual(expect.arrayContaining([
      { requestType: 'plugin-manager.install-local', libraryId: 'library-a' },
      { requestType: 'plugin-manager.trust', libraryId: 'library-a' },
      { requestType: 'plugin-manager.safe-mode' },
    ]));
    expect(mutations.some((entry) => entry.requestType === 'plugin-manager.list')).toBe(false);
  });

  it('replaces the active package through the typed bridge and reports rollback unavailable', async () => {
    const firstSource = temporaryRoot('serpent-plugin-ipc-rollback-first-');
    const userData = temporaryRoot('serpent-plugin-ipc-rollback-user-');
    const library = temporaryRoot('serpent-plugin-ipc-rollback-library-');
    writePlugin(firstSource, { version: '1.2.0' });
    const selected = firstSource;
    const handler = createPluginPackageRequestHandler({
      manager: createManager(userData),
      resolveLibraryDirectory: async (libraryId) => libraryId === 'library-a' ? library : undefined,
      chooseLocalPackage: async () => selected,
    });

    const firstInstall = await handler({ type: 'plugin-manager.install-local', scope: 'user', sourceKind: 'folder' });
    expect(firstInstall).toMatchObject({ ok: true, packages: [{ version: '1.2.0' }] });
    if (!firstInstall.ok || !('packages' in firstInstall)) throw new Error('Expected the first plugin install to succeed.');
    const firstPackage = firstInstall.packages[0];
    if (firstPackage === undefined) throw new Error('Expected an installed package.');
    await expect(handler({
      type: 'plugin-manager.resolve',
      libraryId: 'library-a',
      pluginId: firstPackage.pluginId,
      selection: 'use-global',
      packageHash: firstPackage.packageHash,
    })).resolves.toMatchObject({ ok: true, resolutions: [{ status: 'resolved', version: '1.2.0' }] });

    // An in-place edit keeps the same source identity but replaces the active
    // package directory, so the stale resolution must be explicitly selected.
    writePlugin(firstSource, { version: '1.3.0' });
    const upgradedInstall = await handler({ type: 'plugin-manager.install-local', scope: 'user', sourceKind: 'folder' });
    expect(upgradedInstall).toMatchObject({ ok: true, packages: [{ version: '1.3.0' }] });
    if (!upgradedInstall.ok || !('packages' in upgradedInstall)) throw new Error('Expected the replacement package to be listed.');
    const upgradedPackage = upgradedInstall.packages[0];
    if (upgradedPackage === undefined) throw new Error('Expected an active replacement package.');
    await expect(handler({ type: 'plugin-manager.list', libraryId: 'library-a' }))
      .resolves.toMatchObject({
        ok: true,
        resolutions: [{ status: 'requires-confirmation', reason: 'selected-package-unavailable' }],
      });
    await expect(handler({
      type: 'plugin-manager.resolve',
      libraryId: 'library-a',
      pluginId: firstPackage.pluginId,
      selection: 'use-global',
      packageHash: upgradedPackage.packageHash,
    })).resolves.toMatchObject({ ok: true });
    await expect(handler({ type: 'plugin-manager.list', libraryId: 'library-a' }))
      .resolves.toMatchObject({ ok: true, resolutions: [{ status: 'resolved', version: '1.3.0' }] });
    await expect(handler({
      type: 'plugin-manager.rollback',
      libraryId: 'library-a',
      pluginId: firstPackage.pluginId,
    })).resolves.toMatchObject({
      ok: false,
      code: 'operation-failed',
      failureCode: 'PLUGIN_RESOLUTION_INVALID',
    });
  });

  it('exposes a quarantined package safely and lets the management bridge clear only its local quarantine', async () => {
    const source = temporaryRoot('serpent-plugin-ipc-quarantine-source-');
    const userData = temporaryRoot('serpent-plugin-ipc-quarantine-user-');
    const library = temporaryRoot('serpent-plugin-ipc-quarantine-library-');
    writePlugin(source);
    const manager = createManager(userData);
    const installed = await manager.installFromDirectory({
      directory: source,
      scope: 'user',
      source: { kind: 'local-directory', fingerprint: 'source:stable' },
    });
    await manager.chooseResolution({
      libraryId: 'library-a',
      pluginId: installed.package.lock.pluginId,
      selection: 'use-global',
      packageHash: installed.package.lock.packageHash,
    });
    for (const minute of [0, 1, 2]) {
      await manager.recordRuntimeCrash({
        libraryId: 'library-a',
        libraryDirectory: library,
        pluginId: installed.package.lock.pluginId,
        packageHash: installed.package.lock.packageHash,
        failureCode: 'PLUGIN_RUNTIME_CRASH',
        occurredAt: new Date(Date.UTC(2026, 6, 30, 0, minute, 0)),
      });
    }
    const handler = createPluginPackageRequestHandler({
      manager,
      resolveLibraryDirectory: async (libraryId) => libraryId === 'library-a' ? library : undefined,
      chooseLocalPackage: async () => undefined,
    });

    await expect(handler({ type: 'plugin-manager.list', libraryId: 'library-a' })).resolves.toMatchObject({
      ok: true,
      resolutions: [{
        status: 'disabled',
        reason: 'quarantined',
        packageHash: installed.package.lock.packageHash,
      }],
    });
    await expect(handler({
      type: 'plugin-manager.clear-quarantine',
      libraryId: 'library-a',
      pluginId: installed.package.lock.pluginId,
      packageHash: installed.package.lock.packageHash,
    })).resolves.toMatchObject({ ok: true, resolutions: [{ status: 'resolved' }] });
  });

  it('enriches settings.pages with serpent-plugin:// url and survives Preload parse', async () => {
    const userData = temporaryRoot('serpent-plugin-ipc-contrib-user-');
    const instanceId = '59847245-d394-4012-ad75-35f837393a8f';
    const handler = createPluginPackageRequestHandler({
      manager: createManager(userData),
      resolveLibraryDirectory: async () => userData,
      chooseLocalPackage: async () => undefined,
      activationCoordinator: {
        listContributions: ({ libraryId, target }: { libraryId?: string; target?: string }) => {
          expect(libraryId).toBe('library-a');
          expect(target).toBe('settings.pages');
          return [{
            kind: 'view' as const,
            id: 'com.example.probe.settings-page',
            pluginId: 'com.example.probe',
            pluginInstanceId: instanceId,
            title: 'Probe settings',
            target: 'settings.pages' as const,
            entryPath: 'entry/ui/settings.html',
          }];
        },
        listActiveInstances: () => [{
          pluginId: 'com.example.probe',
          instanceId,
          packageHash: 'a'.repeat(64),
        }],
        trackedOpenLibraryIds: () => ['library-a'],
      } as never,
    });

    const raw = await handler({
      type: 'plugin-manager.list-contributions',
      libraryId: 'library-a',
      target: 'settings.pages',
    });
    expect(raw).toMatchObject({
      ok: true,
      contributions: [{
        kind: 'view',
        target: 'settings.pages',
        entryPath: 'entry/ui/settings.html',
        url: expect.stringMatching(
          /^serpent-plugin:\/\/com\.example\.probe\/59847245-d394-4012-ad75-35f837393a8f\/entry\/ui\/settings\.html/u,
        ),
      }],
    });

    const parsed = parsePluginManagerResponse(raw);
    expect(parsed.ok).toBe(true);
    if (!('contributions' in parsed)) throw new Error('expected contributions');
    expect(parsed.contributions).toHaveLength(1);
    expect(parsed.contributions[0]).toMatchObject({
      kind: 'view',
      target: 'settings.pages',
      url: expect.stringMatching(/^serpent-plugin:\/\//u),
    });
  });

  it('moves an installed plugin between user and library scopes and preserves trust + resolution', async () => {
    const userData = temporaryRoot('serpent-plugin-ipc-scope-user-');
    const sourceDir = temporaryRoot('serpent-plugin-ipc-scope-src-');
    const libraryDir = temporaryRoot('serpent-plugin-ipc-scope-lib-');
    writePlugin(sourceDir, { version: '0.2.0' });

    const manager = createManager(userData);
    await manager.installFromDirectory({
      directory: sourceDir,
      scope: 'user',
      source: { kind: 'local-directory', fingerprint: 'local:test-move' },
    });
    const listBefore = await manager.listInstalled({ scope: 'user' });
    const installedPkg = listBefore[0];
    if (installedPkg?.status !== 'valid') throw new Error('expected valid user package');
    await manager.recordTrust({ package: installedPkg.package, decision: 'trusted' });
    await manager.chooseResolution({
      libraryId: 'lib-1',
      pluginId: installedPkg.package.lock.pluginId,
      selection: 'use-global',
      packageHash: installedPkg.package.lock.packageHash,
    });

    const handler = createPluginPackageRequestHandler({
      manager,
      resolveLibraryDirectory: async (id) => (id === 'lib-1' ? libraryDir : undefined),
      chooseLocalPackage: async () => undefined,
    });

    const movedToLib = await handler({
      type: 'plugin-manager.change-scope',
      libraryId: 'lib-1',
      pluginId: installedPkg.package.lock.pluginId,
      version: installedPkg.package.lock.version,
      fromScope: 'user',
      toScope: 'library',
    });
    expect(movedToLib).toMatchObject({ ok: true });
    if (!movedToLib.ok || !('packages' in movedToLib)) throw new Error('expected packages');
    expect(movedToLib.packages).toHaveLength(1);
    expect(movedToLib.packages[0]?.scope).toBe('library');
    expect(movedToLib.packages[0]?.trust).toBe('trusted');
    expect(movedToLib.resolutions).toMatchObject([{ status: 'resolved', selection: 'use-library' }]);

    const movedToUser = await handler({
      type: 'plugin-manager.change-scope',
      libraryId: 'lib-1',
      pluginId: installedPkg.package.lock.pluginId,
      version: installedPkg.package.lock.version,
      fromScope: 'library',
      toScope: 'user',
    });
    expect(movedToUser).toMatchObject({ ok: true });
    if (!movedToUser.ok || !('packages' in movedToUser)) throw new Error('expected packages');
    expect(movedToUser.packages).toHaveLength(1);
    expect(movedToUser.packages[0]?.scope).toBe('user');
    expect(movedToUser.packages[0]?.trust).toBe('trusted');
    expect(movedToUser.resolutions).toMatchObject([{ status: 'resolved', selection: 'use-global' }]);
  });
});
