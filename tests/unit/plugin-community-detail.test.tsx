import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { PluginCommunityDetailPage } from '../../src/renderer/PluginCommunityDetailPage';
import { LocaleProvider } from '../../src/renderer/i18n';
import type { PluginCommunityPluginSummary } from '../../src/shared/plugin-manager-api';

function render(compatibility?: PluginCommunityPluginSummary['compatibility']) {
  const copy = { 'zh-CN': '示例', en: 'Example' };
  return renderToStaticMarkup(createElement(LocaleProvider, {
    initialPreference: 'zh-CN',
    children: createElement(PluginCommunityDetailPage, {
      api: undefined, action: null,
      plugin: {
        pluginId: 'example.plugin', tier: 'first-party', author: 'Example',
        repository: 'https://github.com/example/plugin', name: copy, description: copy,
        runtimeMode: 'restricted', platforms: ['any'], version: '1.1.0', releaseTag: 'v1.1.0',
        minSerpent: '>=0.2.0 <1.0.0', compatible: true, compatibility,
      },
    }),
  }));
}

it('labels the compatible historical release and exposes both bounds on the detail page', () => {
  const html = render([
    { version: '1.2.0', range: '>=0.5.0', platforms: ['darwin-arm64'] },
    { version: '1.1.0', range: '>=0.2.0 <1.0.0', platforms: ['any'] },
  ]);
  expect(html).toContain('历史版本 v1.1.0');
  expect(html).toContain('版本兼容性');
  expect(html).toContain('v1.2.0');
  expect(html).toContain('darwin-arm64');
  expect(html).toContain('≥ 0.2.0 &lt; 1.0.0');
  expect(html).toContain('推荐安装');
});

it('keeps single-release descriptions compact', () => {
  const html = render();
  expect(html).not.toContain('历史版本');
  expect(html).not.toContain('版本兼容性');
  expect(html).toContain('支持的 Serpent 版本');
});
