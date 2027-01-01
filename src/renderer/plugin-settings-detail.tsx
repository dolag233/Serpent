import { useEffect, useMemo, useState, type ReactNode } from 'react';

import type {
  PluginManagerUiDescriptorContribution,
  PluginManagerPackageSummary,
  SerpentPluginManagerApi,
} from '../shared/plugin-manager-api';
import { settingsEditorGroup, type PluginUiDescriptor } from '../shared/plugin-ui-descriptor';
import { resolvePluginDisplayCopy, type PluginLocaleId } from '../plugins/plugin-localized-copy';
import { PluginHostSettingsFields } from './plugin-host-settings-fields';
import { usePluginSettingsPages } from './plugin-settings-pages';
import { PluginIframeViewHost } from './plugin-iframe-view-host';
import { useLocale, useT } from './i18n';

export type PluginSettingsNavEntry = {
  readonly pluginId: string;
  readonly name: string;
};

export function collectPluginSettingsNavEntries(
  packages: readonly PluginManagerPackageSummary[],
  pagePluginIds: readonly string[],
  pageTitlesByPluginId: ReadonlyMap<string, string>,
  locale: PluginLocaleId = 'en',
): PluginSettingsNavEntry[] {
  const byId = new Map<string, string>();
  for (const item of packages) {
    if (item.status !== 'valid') continue;
    if (item.hasSettingsUi || pagePluginIds.includes(item.pluginId)) {
      const copy = resolvePluginDisplayCopy({
        locale,
        fallbackName: item.name,
        fallbackDescription: item.description,
        manifestLocales: item.locales,
      });
      byId.set(item.pluginId, copy.name);
    }
  }
  for (const pluginId of pagePluginIds) {
    if (!byId.has(pluginId)) {
      byId.set(pluginId, pageTitlesByPluginId.get(pluginId) ?? pluginId);
    }
  }
  return [...byId.entries()]
    .map(([pluginId, name]) => ({ pluginId, name }))
    .sort((left, right) => left.name.localeCompare(right.name));
}

export function usePluginSettingsNavEntries(
  pluginApi: SerpentPluginManagerApi | undefined,
  libraryId: string | undefined,
  refreshKey: string | null,
): PluginSettingsNavEntry[] {
  const { locale } = useLocale();
  const [packages, setPackages] = useState<PluginManagerPackageSummary[]>([]);
  const shouldLoad = pluginApi !== undefined;
  const pages = usePluginSettingsPages(pluginApi, libraryId, true, refreshKey);

  useEffect(() => {
    if (!shouldLoad || pluginApi === undefined) return;
    let cancelled = false;
    void pluginApi.request({
      type: 'plugin-manager.list',
      ...(libraryId === undefined ? {} : { libraryId }),
    }).then((response) => {
      if (cancelled || !response.ok || !('packages' in response)) return;
      setPackages(response.packages);
    }).catch(() => {
      if (!cancelled) setPackages([]);
    });
    return () => {
      cancelled = true;
    };
  }, [libraryId, pluginApi, refreshKey, shouldLoad]);

  return useMemo(() => {
    const pageTitles = new Map<string, string>();
    for (const page of pages) {
      if (!pageTitles.has(page.pluginId)) pageTitles.set(page.pluginId, page.title);
    }
    return collectPluginSettingsNavEntries(
      shouldLoad ? packages : [],
      pages.map((page) => page.pluginId),
      pageTitles,
      locale,
    );
  }, [locale, packages, pages, shouldLoad]);
}

export function PluginSettingsDetailPage({
  pluginApi,
  libraryId,
  pluginId,
  refreshKey,
}: {
  pluginApi: SerpentPluginManagerApi | undefined;
  libraryId: string | undefined;
  pluginId: string;
  refreshKey: string | null;
}): ReactNode {
  const t = useT();
  const pages = usePluginSettingsPages(pluginApi, libraryId, true, refreshKey)
    .filter((page) => page.pluginId === pluginId);
  const [activePageId, setActivePageId] = useState<string | null>(null);
  const selectedPageId = pages.some((page) => page.id === activePageId) ? activePageId : null;
  const activePage = pages.find((page) => page.id === selectedPageId) ?? pages[0];
  const [settings, setSettings] = useState<{
    key: string;
    scopes: Array<'user' | 'library'>;
    descriptor?: PluginUiDescriptor;
  }>();
  const settingsKey = JSON.stringify([pluginId, libraryId, refreshKey]);

  useEffect(() => {
    if (!pluginApi) return;
    let cancelled = false;
    const target = libraryId === undefined ? {} : { libraryId };
    // Resolve the descriptor and package together so a change of plugin or
    // library never sends one scope's drafts to a different active instance.
    void Promise.all([
      pluginApi.request({ type: 'plugin-manager.list', ...target }),
      pluginApi.listPluginContributions({ ...target, target: 'ui.descriptor' }).catch(() => undefined),
    ]).then(([packages, ui]) => {
      if (cancelled || !packages.ok || !('packages' in packages)) return;
      const installed = packages.packages.filter(item => item.pluginId === pluginId && item.status === 'valid');
      const scopes = [...new Set(installed.filter(item => item.hasSettingsUi).map(item => item.scope))];
      const contribution = ui && 'contributions' in ui ? ui.contributions.find(
        (item): item is PluginManagerUiDescriptorContribution => (
          item.kind === 'ui-descriptor' && item.pluginId === pluginId
        ),
      ) : undefined;
      const descriptor = contribution?.descriptor;
      const interactive = settingsEditorGroup(descriptor);
      // A descriptor identifies an instance, not the installation scope. When
      // both packages exist, use native fields until the scope is unambiguous.
      const allowed = !interactive || (installed.length === 1 && installed[0]?.permissions?.includes('ui.settings'));
      setSettings({ key: settingsKey, scopes, ...(descriptor && allowed ? { descriptor } : {}) });
    }).catch(() => {
      if (!cancelled) setSettings({ key: settingsKey, scopes: [] });
    });
    return () => { cancelled = true; };
  }, [libraryId, pluginApi, pluginId, settingsKey]);

  const current = pluginApi && settings?.key === settingsKey ? settings : undefined;
  const scopes = current?.scopes ?? [];
  return (
    <div className="plugin-settings-detail-page">
      {scopes.map((scope) => (
        <PluginHostSettingsFields
          api={pluginApi}
          key={`${settingsKey}:${scope}`}
          libraryId={libraryId}
          pluginId={pluginId}
          scope={scope}
          uiDescriptor={current?.descriptor}
        />
      ))}
      {pages.length === 0 ? null : (
        <section className="app-settings-card plugin-settings-pages-card">
          <div className="app-settings-row-copy">
            <strong>{t('settings.pluginCustomPagesTitle')}</strong>
            <span>{t('settings.pluginCustomPagesHint')}</span>
          </div>
          {pages.length > 1 ? (
            <div className="plugin-settings-page-tabs" role="tablist">
              {pages.map((page) => (
                <button
                  aria-selected={page.id === activePage?.id}
                  className="compact-action"
                  key={page.id}
                  onClick={() => setActivePageId(page.id)}
                  role="tab"
                  type="button"
                >
                  {page.title}
                </button>
              ))}
            </div>
          ) : null}
          {activePage === undefined ? null : (
            <PluginIframeViewHost
              className="plugin-settings-page-frame"
              libraryId={libraryId}
              pluginApi={pluginApi}
              view={activePage}
            />
          )}
        </section>
      )}
      {(!pluginApi || (current && scopes.length === 0)) && pages.length === 0 ? (
        <p className="app-settings-hint">{t('settings.pluginSettingsEmpty')}</p>
      ) : null}
    </div>
  );
}
