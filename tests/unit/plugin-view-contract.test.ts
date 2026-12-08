import { describe, expect, it } from 'vitest';

import {
  nextPluginViewState,
  buildPluginIframeViewDescriptors,
  type PluginViewLifecycleState,
} from '../../src/renderer/plugin-iframe-view-host';
import { shouldIgnoreInitialFrameLoad } from '../../src/renderer/plugin-ui-dialog-session';
import { buildPluginInspectorSelectionState } from '../../src/renderer/plugin-inspector-views';
import {
  buildPluginFormatViewerDescriptors,
  findFormatViewerForAsset,
} from '../../src/renderer/plugin-format-viewers';
import {
  parsePluginUiHostMessage,
  parsePluginUiIframeMessage,
} from '../../src/shared/plugin-ui-protocol';

/* ------------------------------------------------------------------ *
 * Lifecycle state machine
 * ------------------------------------------------------------------ */

describe('plugin view lifecycle state machine', () => {
  const READY: PluginViewLifecycleState = 'ready';

  it('loads, confirms, and stays ready', () => {
    let state: PluginViewLifecycleState = 'loading';
    state = nextPluginViewState(state, { type: 'frame-load' }); // initial load
    expect(state).toBe('loading');
    state = nextPluginViewState(state, { type: 'plugin-ready' });
    expect(state).toBe('ready');
    // Repeated ready messages are harmless.
    expect(nextPluginViewState(state, { type: 'plugin-ready' })).toBe('ready');
    expect(nextPluginViewState(state, { type: 'frame-load' })).toBe('reloading');
  });

  it('distinguishes an initial load from a ready-document reload', () => {
    const initial = nextPluginViewState('loading', { type: 'frame-load' });
    expect(initial).toBe('loading');
    const reload = nextPluginViewState(READY, { type: 'frame-load' });
    expect(reload).toBe('reloading');
    const doubleReload = nextPluginViewState('reloading', { type: 'frame-load' });
    expect(doubleReload).toBe('reloading');
    expect(nextPluginViewState('reloading', { type: 'plugin-ready' })).toBe('ready');
  });

  it('does not apply the first load after classic-script ready (placeholder would cover the form)', () => {
    let state: PluginViewLifecycleState = 'loading';
    state = nextPluginViewState(state, { type: 'plugin-ready' });
    expect(state).toBe('ready');
    expect(nextPluginViewState(state, { type: 'frame-load' })).toBe('reloading');
    expect(shouldIgnoreInitialFrameLoad({ ready: true, loadCount: 1 })).toBe(true);
  });

  it('crashes on frame errors and recovers via retry', () => {
    expect(nextPluginViewState('loading', { type: 'frame-error' })).toBe('crashed');
    expect(nextPluginViewState('reloading', { type: 'frame-error' })).toBe('crashed');
    // A retry reloads the frame and re-enters loading.
    expect(nextPluginViewState('crashed', { type: 'frame-load' })).toBe('loading');
    // A ready message after a crash is stale-document noise and is ignored.
    expect(nextPluginViewState('crashed', { type: 'plugin-ready' })).toBe('crashed');
  });

  it('disposes deterministically and ignores later events', () => {
    const disposed = nextPluginViewState(READY, { type: 'dispose' });
    expect(disposed).toBe('disposed');
    expect(nextPluginViewState(disposed, { type: 'plugin-ready' })).toBe('disposed');
    expect(nextPluginViewState(disposed, { type: 'frame-load' })).toBe('disposed');
    expect(nextPluginViewState(disposed, { type: 'frame-error' })).toBe('disposed');
  });
});

/* ------------------------------------------------------------------ *
 * Host→plugin view contract messages
 * ------------------------------------------------------------------ */

describe('plugin view contract host messages', () => {
  it('bounds Inspector selection state and preserves the primary selection', () => {
    const ids = Array.from({ length: 80 }, (_, index) => `asset-${index}`);
    const state = buildPluginInspectorSelectionState(ids, 'asset-79');
    expect(state.selectedAssetIds).toEqual([...ids.slice(0, 63), 'asset-79']);
    expect(parsePluginUiHostMessage({
      type: 'plugin-ui.view-state-changed',
      contributionId: 'probe-view',
      instanceId: 'inst-1',
      state,
    })).toMatchObject({ state: { ...state, primaryAssetId: 'asset-79' } });
  });

  it('announces mount with view type, scope, and optional library/state', () => {
    const mounted = parsePluginUiHostMessage({
      type: 'plugin-ui.view-mounted',
      contributionId: 'probe-view',
      instanceId: 'inst-1',
      viewType: 'sidebar',
      scope: 'library',
      libraryId: 'lib-1',
      state: { folderId: 'root' },
    });
    expect(mounted.type).toBe('plugin-ui.view-mounted');
    if (mounted.type !== 'plugin-ui.view-mounted') return;
    expect(mounted.viewType).toBe('sidebar');
    expect(mounted.scope).toBe('library');
    expect(mounted.libraryId).toBe('lib-1');

    // Global views omit the library.
    const globalMounted = parsePluginUiHostMessage({
      type: 'plugin-ui.view-mounted',
      contributionId: 'global-view',
      instanceId: 'inst-2',
      viewType: 'settings-page',
      scope: 'global',
    });
    expect(globalMounted.type).toBe('plugin-ui.view-mounted');
  });

  it('rejects unknown view types or scopes', () => {
    expect(() => parsePluginUiHostMessage({
      type: 'plugin-ui.view-mounted',
      contributionId: 'v',
      instanceId: 'i',
      viewType: 'floating-window',
      scope: 'global',
    })).toThrow();

    expect(() => parsePluginUiHostMessage({
      type: 'plugin-ui.view-mounted',
      contributionId: 'v',
      instanceId: 'i',
      viewType: 'sidebar',
      scope: 'private',
    })).toThrow();
  });

  it('pushes state changes, sizes, and unmount notifications', () => {
    const stateChanged = parsePluginUiHostMessage({
      type: 'plugin-ui.view-state-changed',
      contributionId: 'v',
      instanceId: 'i',
      state: { selection: ['a', 'b'] },
    });
    expect(stateChanged.type).toBe('plugin-ui.view-state-changed');

    const resized = parsePluginUiHostMessage({
      type: 'plugin-ui.view-resized',
      contributionId: 'v',
      instanceId: 'i',
      width: 640,
      height: 480,
    });
    expect(resized.type).toBe('plugin-ui.view-resized');

    const unmounted = parsePluginUiHostMessage({
      type: 'plugin-ui.view-unmounted',
      contributionId: 'v',
      instanceId: 'i',
    });
    expect(unmounted.type).toBe('plugin-ui.view-unmounted');
  });

  it('bounds view state to small JSON payloads', () => {
    const huge = { blob: 'x'.repeat(70 * 1024) };
    expect(() => parsePluginUiHostMessage({
      type: 'plugin-ui.view-mounted',
      contributionId: 'v',
      instanceId: 'i',
      viewType: 'sidebar',
      scope: 'global',
      state: huge,
    })).toThrow();
  });

  it('accepts ready with optional viewType/scope contract fields', () => {
    const ready = parsePluginUiIframeMessage({
      type: 'plugin-ui.ready',
      contributionId: 'v',
      instanceId: 'i',
      viewType: 'sidebar',
      scope: 'library',
    });
    expect(ready.type).toBe('plugin-ui.ready');
    // Legacy plugins that do not send the fields still parse.
    expect(parsePluginUiIframeMessage({
      type: 'plugin-ui.ready',
      contributionId: 'v',
      instanceId: 'i',
    }).type).toBe('plugin-ui.ready');
  });
});

/* ------------------------------------------------------------------ *
 * Descriptor building
 * ------------------------------------------------------------------ */

describe('buildPluginIframeViewDescriptors', () => {
  const base = {
    pluginId: 'com.example',
    pluginInstanceId: 'inst',
    title: 'View',
  };

  it('attaches the view contract metadata and drops entries without a URL', () => {
    const built = buildPluginIframeViewDescriptors([
      { ...base, id: 'b', url: 'entry/b.html' },
      { ...base, id: 'a', url: 'entry/a.html' },
      { ...base, id: 'no-url' },
    ], 'inspector', 'library');

    expect(built).toHaveLength(2);
    expect(built[0]?.id).toBe('a'); // sorted by id
    expect(built[0]?.viewType).toBe('inspector');
    expect(built[0]?.scope).toBe('library');
  });

  it('builds format-viewer descriptors and matches asset extensions case-insensitively', () => {
    const viewers = buildPluginFormatViewerDescriptors([
      {
        kind: 'view',
        target: 'viewer.formats',
        id: 'com.example.lib.board-viewer',
        pluginId: 'com.example',
        pluginInstanceId: 'inst',
        title: 'Board Viewer',
        url: 'serpent-plugin://com.example/inst/entry/ui/index.html?libraryId=lib&contributionId=com.example.lib.board-viewer',
        extensions: ['.SERPBOARD'],
      },
    ]);
    expect(viewers).toHaveLength(1);
    expect(viewers[0]?.viewType).toBe('format-viewer');
    expect(viewers[0]?.extensions).toEqual(['.serpboard']);
    expect(findFormatViewerForAsset(viewers, 'character-sheet.serpboard')?.id).toBe('com.example.lib.board-viewer');
    expect(findFormatViewerForAsset(viewers, 'folder/Concept.SERPBOARD')?.id).toBe('com.example.lib.board-viewer');
    expect(findFormatViewerForAsset(viewers, 'photo.png')).toBeUndefined();
  });
});
