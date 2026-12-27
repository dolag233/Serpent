// @vitest-environment happy-dom
import { act, createElement, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AppSettingsDialog } from '../../src/renderer/AppSettingsDialog';
import {
  activeEscapeLayerCount,
  useEscapeLayer,
} from '../../src/renderer/escape-layer-stack';
import { LocaleProvider } from '../../src/renderer/i18n';
import type {
  PluginManagerRequest,
  PluginManagerResponse,
  SerpentPluginManagerApi,
} from '../../src/shared/plugin-manager-api';

function fireEscape(options: { target?: EventTarget; isComposing?: boolean } = {}): void {
  const event = new KeyboardEvent('keydown', {
    key: 'Escape',
    bubbles: true,
    cancelable: true,
    isComposing: options.isComposing ?? false,
  });
  (options.target ?? window).dispatchEvent(event);
}

describe('escape-layer-stack & single-layer dismissal', () => {
  let root: Root | undefined;
  let container: HTMLDivElement | undefined;

  afterEach(() => {
    root?.unmount();
    root = undefined;
    container?.remove();
    container = undefined;
    expect(activeEscapeLayerCount()).toBe(0);
  });

  it('dismisses strictly one highest-priority active layer per Escape press and honors IME composition', async () => {
    const events: string[] = [];

    function Demo() {
      const [popoverOpen, setPopoverOpen] = useState(true);
      const [nestedOpen, setNestedOpen] = useState(true);
      const [subviewOpen, setSubviewOpen] = useState(true);
      const [dialogOpen, setDialogOpen] = useState(true);

      useEscapeLayer(dialogOpen, 'app-dialog', () => {
        events.push('app-dialog');
        setDialogOpen(false);
      });
      useEscapeLayer(subviewOpen, 'dialog-subview', () => {
        events.push('dialog-subview');
        setSubviewOpen(false);
      });
      useEscapeLayer(nestedOpen, 'nested-dialog', () => {
        events.push('nested-dialog');
        setNestedOpen(false);
      });
      useEscapeLayer(popoverOpen, 'popover', () => {
        events.push('popover');
        setPopoverOpen(false);
      });

      return createElement('div');
    }

    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(createElement(Demo));
    });

    // Composing IME Escape must do nothing.
    await act(async () => fireEscape({ isComposing: true }));
    expect(events).toEqual([]);

    // Must dismiss popover -> nested-dialog -> dialog-subview -> app-dialog one per press.
    await act(async () => fireEscape());
    expect(events).toEqual(['popover']);
    await act(async () => fireEscape({ target: document }));
    expect(events).toEqual(['popover', 'nested-dialog']);
    await act(async () => fireEscape());
    expect(events).toEqual(['popover', 'nested-dialog', 'dialog-subview']);
    await act(async () => fireEscape());
    expect(events).toEqual(['popover', 'nested-dialog', 'dialog-subview', 'app-dialog']);
  });

  it('exits Plugin Detail -> Plugin Community -> AppSettingsDialog one layer per Escape press', async () => {
    const request = vi.fn(async (input: PluginManagerRequest): Promise<PluginManagerResponse> => {
      if (input.type === 'plugin-manager.list') {
        return { ok: true, packages: [], resolutions: [], safeMode: false };
      }
      if (input.type === 'plugin-manager.list-contributions') {
        return { ok: true, contributions: [] };
      }
      if (input.type === 'plugin-manager.community-catalog') {
        return {
          ok: true,
          catalog: {
            stale: false,
            plugins: [{
              pluginId: 'com.dolag.serpentboard',
              tier: 'first-party',
              repository: 'https://github.com/dolag233/Serpent-Plugin-SerpentBoard',
              releaseTag: 'v0.1.0',
              version: '0.1.0',
              runtimeMode: 'unrestricted',
              author: 'Dolag',
              iconUrl: 'serpent://plugin-community-media/?url=https%3A%2F%2Fraw.githubusercontent.com%2Fdolag233%2FSerpent-Plugin-SerpentBoard%2Fv0.1.0%2Fdocs%2Ficon.png',
              name: { 'zh-CN': 'Serpent画板', en: 'SerpentBoard' },
              description: { 'zh-CN': '无限参考画板', en: 'Infinite board' },
              platforms: ['any'],
              compatible: true,
            }],
            removed: [],
          },
        };
      }
      if (input.type === 'plugin-manager.community-readme') {
        return {
          ok: true,
          readme: {
            pluginId: 'com.dolag.serpentboard',
            fileName: 'README.zh-CN.md',
            locale: 'zh-CN',
            requestedLocale: 'zh-CN',
            markdown: '# Serpent画板\n\n![Preview](./docs/preview.png)\n',
          },
        };
      }
      return { ok: false, code: 'operation-failed' };
    });

    const pluginApi = {
      request,
      listPluginContributions: vi.fn(async () => ({ ok: true, contributions: [] })),
    } as unknown as SerpentPluginManagerApi;

    function SettingsHarness() {
      const [open, setOpen] = useState(true);
      useEscapeLayer(open, 'app-dialog', () => setOpen(false));
      return createElement(LocaleProvider, {
        initialPreference: 'zh-CN',
        children: createElement(AppSettingsDialog, {
          open,
          activeCategory: 'plugins',
          onClose: () => setOpen(false),
          onActiveCategoryChange: () => undefined,
          canvasPrefs: {
            version: 1,
            viewMode: 'grid',
            cardSize: 220,
            captionAlign: 'left',
            fields: {
              name: true,
              size: true,
              date: true,
              dimensions: true,
              badgeType: true,
              badgeDuration: true,
              badgeSource: true,
              badgeExtension: true,
              badgeSync: true,
            },
            hoverAudioPlay: true,
            hoverVideoSound: false,
            gifAutoPlay: true,
            openAssetInNewTab: true,
          },
          onSetViewMode: () => undefined,
          onSetCaptionAlign: () => undefined,
          onToggleField: () => undefined,
          onToggleHoverAudioPlay: () => undefined,
          onToggleHoverVideoSound: () => undefined,
          onToggleGifAutoPlay: () => undefined,
          onToggleOpenAssetInNewTab: () => undefined,
          audioPreviewPrefersCover: false,
          onAudioPreviewPrefersCoverChange: () => undefined,
          bakeImageRotation: false,
          onBakeImageRotationChange: () => undefined,
          aiUiPrefs: { version: 1, showAiBadges: true },
          aiConfigPanel: null,
          onToggleShowAiBadges: () => undefined,
          autoDetectImageSequences: false,
          imageSequenceDetectionEnabled: false,
          onToggleAutoDetectImageSequences: () => undefined,
          onToggleImageSequenceDetection: () => undefined,
          pluginApi,
          libraryId: 'lib-1',
          syncServerCallbacks: {
            syncListServers: async () => ({ ok: true as const, value: [] }),
            syncSaveServer: async () => ({ ok: true as const, value: { id: 's1' } }),
            syncDeleteServer: async () => ({ ok: true as const }),
            syncProbe: async () => ({ ok: false as const, message: 'unused' }),
          },
          showCardSyncStatus: false,
          onShowCardSyncStatusChange: () => undefined,
          showMissingLinkedFiles: false,
          onToggleShowMissingLinkedFiles: () => undefined,
          navArrowsOnApproach: false,
          onToggleNavArrowsOnApproach: () => undefined,
          videoTransportOnApproach: false,
          onToggleVideoTransportOnApproach: () => undefined,
        }),
      });
    }

    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(createElement(SettingsHarness));
    });
    await new Promise((resolve) => setTimeout(resolve, 40));
    await act(async () => undefined);

    // Open Plugin Community list
    const openCommunityBtn = Array.from(container.querySelectorAll('button'))
      .find((btn) => btn.textContent?.includes('打开插件社区'));
    expect(openCommunityBtn).toBeDefined();
    await act(async () => openCommunityBtn?.click());
    await new Promise((resolve) => setTimeout(resolve, 40));
    await act(async () => undefined);

    expect(container.querySelector('.plugin-community-card-open img.plugin-community-thumb-img')).not.toBeNull();

    // Open Plugin Detail page
    const cardOpenBtn = container.querySelector<HTMLButtonElement>('.plugin-community-card-open');
    await act(async () => cardOpenBtn?.click());
    await new Promise((resolve) => setTimeout(resolve, 40));
    await act(async () => undefined);

    expect(container.querySelector('.plugin-community-detail')).not.toBeNull();
    expect(container.querySelector('.plugin-community-detail img.plugin-community-readme-img')).not.toBeNull();

    // Escape #1: exits Detail -> stays in Plugin Community list, Settings still open
    await act(async () => fireEscape());
    expect(container.querySelector('.plugin-community-detail')).toBeNull();
    expect(container.querySelector('.plugin-community-list')).not.toBeNull();
    expect(container.querySelector('[data-dialog-id="app-settings-dialog"]')).not.toBeNull();

    // Escape #2: exits Plugin Community list -> stays in Plugins settings, Settings still open
    await act(async () => fireEscape());
    expect(container.querySelector('.plugin-community-page')).toBeNull();
    expect(container.querySelector('[data-dialog-id="app-settings-dialog"]')).not.toBeNull();

    // Escape #3: closes AppSettingsDialog
    await act(async () => fireEscape());
    expect(container.querySelector('[data-dialog-id="app-settings-dialog"]')).toBeNull();
  });
});
