// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  buildPluginCommunityMediaUrl,
  parsePluginReadmeMarkdown,
} from '../../src/plugins/plugin-community-readme';
import { PluginReadmeView } from '../../src/renderer/PluginReadmeView';

describe('PluginReadmeView', () => {
  let root: Root | undefined;
  let container: HTMLDivElement | undefined;

  afterEach(() => {
    root?.unmount();
    root = undefined;
    container?.remove();
    container = undefined;
  });

  it('renders inline images when resolveImageSrc returns a serpent:// URL and falls back to external button on load error or when omitted', async () => {
    const blocks = parsePluginReadmeMarkdown('![Preview](./docs/preview.png)', {
      repositoryUrl: 'https://github.com/example/board-plugin',
      releaseTag: 'v0.1.0',
    });

    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);

    const onOpenUrl = vi.fn();
    await act(async () => {
      root?.render(createElement(PluginReadmeView, {
        blocks,
        empty: 'Empty',
        imageLabel: 'Open image',
        onOpenUrl,
        resolveImageSrc: buildPluginCommunityMediaUrl,
      }));
    });

    const img = container.querySelector<HTMLImageElement>('img.plugin-community-readme-img');
    expect(img).not.toBeNull();
    expect(img?.getAttribute('src')).toContain('serpent://plugin-community-media/?url=');
    expect(img?.getAttribute('alt')).toBe('Preview');

    // Error event falls back cleanly to the clickable external-link button.
    await act(async () => {
      img?.dispatchEvent(new Event('error'));
    });
    expect(container.querySelector('img.plugin-community-readme-img')).toBeNull();
    const fallbackBtn = container.querySelector<HTMLButtonElement>('button.plugin-community-readme-image');
    expect(fallbackBtn?.textContent).toContain('Preview');

    // Without resolveImageSrc (asset markdown preview), images stay as link buttons.
    await act(async () => {
      root?.render(createElement(PluginReadmeView, {
        blocks,
        empty: 'Empty',
        imageLabel: 'Open image',
        onOpenUrl,
      }));
    });
    expect(container.querySelector('img.plugin-community-readme-img')).toBeNull();
    expect(container.querySelector('button.plugin-community-readme-image')).not.toBeNull();
  });
});
