import { describe, expect, it } from 'vitest';

import { pluginManifestSchema } from '../../src/plugins/plugin-manifest';
import { createPluginContributionContext } from '../../src/plugins/plugin-context';
import {
  createContributionRegistry,
  listHoverPreviewContributions,
  listInspectorViewContributions,
  listPluginUiFrameContributions,
  registerManifestContributions,
} from '../../src/plugins/plugin-contributions';
import { parsePluginUiIframeMessage } from '../../src/shared/plugin-ui-protocol';
import {
  buildPluginInspectorSelectionState,
  filterPluginInspectorViews,
} from '../../src/renderer/plugin-inspector-views';
import {
  findHoverPreviewViewForAsset,
  hasPreviewProviderForAsset,
  pluginMediaToPreviewResolution,
} from '../../src/renderer/plugin-hover-previews';

describe('plugin hover playback & enhanced inspector contributions', () => {
  it('validates and registers hover-preview and filtered inspector views', () => {
    const manifest = pluginManifestSchema.parse({
      manifestVersion: 1,
      id: 'com.example.motion-tools',
      name: 'Motion Tools',
      version: '1.0.0',
      description: 'Custom hover playback and inspector widgets.',
      author: 'Serpent',
      license: 'MIT',
      engines: { serpent: '>=0.3.0 <1.0.0', pluginApi: 1 },
      permissions: ['ui.inspector', 'asset.read', 'storage.read', 'storage.write', 'preview.provider'],
      runtime: { mode: 'restricted', entry: 'dist/main.js' },
      contributes: {
        views: [
          {
            id: 'lottie-hover',
            title: 'Lottie Hover',
            location: 'hover-preview',
            entry: 'ui/hover.html',
            extensions: ['.lottie', '.json'],
            when: 'library.id != ""',
          },
          {
            id: 'lottie-inspector',
            title: 'Motion Inspector',
            titleLocales: { 'zh-CN': '动效参数', en: 'Motion Props' },
            location: 'inspector',
            entry: 'ui/inspector.html',
            extensions: ['.lottie'],
            when: 'assetSelectionCount == 1',
          },
        ],
      },
    });

    const registry = createContributionRegistry();
    registerManifestContributions(registry, {
      pluginInstanceId: 'inst-1',
      pluginId: manifest.id,
      libraryId: 'lib-1',
      contributes: manifest.contributes,
    });

    const hoverContribs = listHoverPreviewContributions(registry);
    expect(hoverContribs).toHaveLength(1);
    expect(hoverContribs[0]!.extensions).toEqual(['.lottie', '.json']);
    expect(hoverContribs[0]!.when).toBe('library.id != ""');

    const inspectorContribs = listInspectorViewContributions(registry);
    expect(inspectorContribs).toHaveLength(1);
    expect(inspectorContribs[0]!.extensions).toEqual(['.lottie']);
    expect(inspectorContribs[0]!.titleLocales).toEqual({ 'zh-CN': '动效参数', en: 'Motion Props' });

    const frameAllowlist = listPluginUiFrameContributions(registry);
    expect(frameAllowlist.some((item) => item.entryPath === 'ui/hover.html')).toBe(true);
  });

  it('rejects extensions on unsupported view locations', () => {
    expect(() => pluginManifestSchema.parse({
      manifestVersion: 1,
      id: 'com.example.invalid-ext',
      name: 'Invalid Ext',
      version: '1.0.0',
      description: 'Bad view extensions.',
      author: 'Serpent',
      license: 'MIT',
      engines: { serpent: '>=0.3.0 <1.0.0', pluginApi: 1 },
      permissions: [],
      runtime: { mode: 'restricted', entry: 'dist/main.js' },
      contributes: {
        views: [
          {
            id: 'side',
            title: 'Side',
            location: 'sidebar',
            entry: 'ui/side.html',
            extensions: ['.png'],
          },
        ],
      },
    })).toThrow();
  });

  it('filters inspector views by extension/when and builds rich multi-selection payload', () => {
    const views = [
      {
        id: 'v-lottie',
        pluginId: 'com.example.a',
        pluginInstanceId: 'i-1',
        title: 'Lottie',
        url: 'serpent-plugin://com.example.a/i-1/ui/i.html',
        viewType: 'inspector' as const,
        scope: 'library' as const,
        extensions: ['.lottie'],
        when: 'selection.count == 1',
      },
      {
        id: 'v-always',
        pluginId: 'com.example.a',
        pluginInstanceId: 'i-1',
        title: 'General',
        url: 'serpent-plugin://com.example.a/i-1/ui/g.html',
        viewType: 'inspector' as const,
        scope: 'library' as const,
      },
    ];

    const makeContext = (count: number) => createPluginContributionContext({
      contextId: `ctx-${count}`,
      revision: count,
      app: { platform: 'darwin', locale: 'en-US', theme: 'light', busy: false },
      surface: { id: 'inspector', kind: 'inspector' },
      window: { windowId: 'main' },
      library: { id: 'lib-1', open: true, writable: true, offline: false },
      selection: {
        count,
        assetCount: count,
        folderCount: 0,
        mixed: count > 1,
        extensions: ['.lottie'],
        mimeTypes: [],
        mediaKinds: ['other'],
        summary: {
          managedCount: count,
          unmanagedCount: 0,
          availableCount: count,
          unavailableCount: 0,
          deletedCount: 0,
          hasDeleted: false,
          hasUnavailable: false,
        },
        hasDeleted: false,
        hasUnavailable: false,
      },
      browse: {},
      viewer: { active: false, fullscreen: false },
    });
    const singleContext = makeContext(1);
    const multiContext = makeContext(2);

    expect(filterPluginInspectorViews(views, {
      primaryAsset: { displayName: 'hero.lottie', relativeFilePath: 'hero.lottie' },
      context: singleContext,
    }).map((v) => v.id)).toEqual(['v-lottie', 'v-always']);

    expect(filterPluginInspectorViews(views, {
      primaryAsset: { displayName: 'hero.lottie', relativeFilePath: 'hero.lottie' },
      context: multiContext,
    }).map((v) => v.id)).toEqual(['v-always']);

    expect(filterPluginInspectorViews(views, {
      primaryAsset: { displayName: 'photo.png', relativeFilePath: 'photo.png' },
      context: singleContext,
    }).map((v) => v.id)).toEqual(['v-always']);

    const selectionState = buildPluginInspectorSelectionState(['a1'], 'a1', {
      locale: 'zh-CN',
      primaryAsset: {
        assetId: 'a1',
        displayName: 'hero.lottie',
        relativeFilePath: 'anim/hero.lottie',
        mediaType: 'other',
        byteSize: 2048,
        currentRevisionId: 'rev-1',
        durationMs: null,
        folderId: null,
        availability: 'available',
        thumbnailStatus: 'ready',
        thumbnailArtifactId: null,
        tags: [],
        rating: 0,
        favorite: false,
        createdAt: '2026-12-08T00:00:00.000Z',
        updatedAt: '2026-12-08T00:00:00.000Z',
      } as never,
    });
    expect(selectionState).toMatchObject({
      primaryAssetId: 'a1',
      assetId: 'a1',
      locale: 'zh-CN',
      primaryAsset: {
        assetId: 'a1',
        displayName: 'hero.lottie',
        extension: '.lottie',
        relativeFilePath: 'anim/hero.lottie',
      },
    });
  });

  it('matches hover-preview views, preview providers, Blob media, and view-content-size messages', () => {
    const hoverViews = [
      {
        id: 'hv-1',
        pluginId: 'com.example.a',
        pluginInstanceId: 'i-1',
        title: 'Hover',
        url: 'serpent-plugin://com.example.a/i-1/ui/hover.html',
        viewType: 'hover-preview' as const,
        scope: 'library' as const,
        extensions: ['.riv'],
      },
    ];
    expect(findHoverPreviewViewForAsset(hoverViews, {
      displayName: 'character.riv',
      relativeFilePath: 'character.riv',
      availability: 'available',
      deletedAt: null,
    })?.id).toBe('hv-1');
    expect(findHoverPreviewViewForAsset(hoverViews, {
      displayName: 'character.riv',
      relativeFilePath: 'character.riv',
      availability: 'missing',
      deletedAt: null,
    })).toBeUndefined();

    const providers = [
      { id: 'p-1', pluginId: 'com.example.a', extensions: ['psd'], mimeTypes: ['image/vnd.adobe.photoshop'] },
    ];
    expect(hasPreviewProviderForAsset(providers, {
      displayName: 'poster.psd',
      relativeFilePath: 'poster.psd',
      mimeType: 'image/vnd.adobe.photoshop',
      availability: 'available',
      deletedAt: null,
    })).toBe(true);
    expect(hasPreviewProviderForAsset(providers, {
      displayName: 'note.txt',
      relativeFilePath: 'note.txt',
      mimeType: 'text/plain',
      availability: 'available',
      deletedAt: null,
    })).toBe(false);

    const mapped = pluginMediaToPreviewResolution('asset-9', {
      mimeType: 'image/png',
      bytesBase64: 'iVBORw0KGgo=',
    });
    expect(mapped).not.toBeNull();
    expect(mapped!.resolution.mediaType).toBe('image');
    expect(mapped!.resolution.status).toBe('ready');
    URL.revokeObjectURL(mapped!.objectUrl);

    expect(parsePluginUiIframeMessage({ type: 'plugin-ui.view-content-size', height: 320 })).toEqual({
      type: 'plugin-ui.view-content-size',
      height: 320,
    });
  });
});
