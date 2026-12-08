import { useEffect, useMemo, useState } from 'react';

import type {
  PluginManagerFormatFilterContribution,
  SerpentPluginManagerApi,
} from '../shared/plugin-manager-api';

export type PluginFormatFilterOption = {
  id: string;
  pluginId: string;
  label: string;
  extensions: readonly string[];
};

function resolveFormatFilterLabel(
  contribution: Pick<PluginManagerFormatFilterContribution, 'label' | 'labelLocales'>,
  locale: string,
): string {
  const localized = locale.startsWith('zh')
    ? contribution.labelLocales?.['zh-CN']
    : contribution.labelLocales?.en;
  return localized ?? contribution.labelLocales?.en ?? contribution.label;
}

/**
 * Converts active plugin format-filter contributions into dotless, deduplicated
 * filter tokens usable by the workspace format filter bar.
 */
export function buildPluginFormatFilterOptions(
  contributions: readonly PluginManagerFormatFilterContribution[],
  locale: string,
): PluginFormatFilterOption[] {
  return contributions
    .map((contribution) => ({
      id: contribution.id,
      pluginId: contribution.pluginId,
      label: resolveFormatFilterLabel(contribution, locale),
      extensions: [
        ...new Set(
          contribution.extensions
            .map((ext) => ext.trim().replace(/^\.+/u, '').toLowerCase())
            .filter((ext) => ext.length > 0),
        ),
      ],
    }))
    .filter((option) => option.extensions.length > 0);
}

/** Subscribes to active plugin-contributed format filter options for the current library. */
export function usePluginFormatFilters(
  pluginApi: SerpentPluginManagerApi | undefined,
  libraryId: string | undefined,
  enabled: boolean,
  refreshKey: string | null,
  locale: string,
): PluginFormatFilterOption[] {
  const [state, setState] = useState<{
    key: string | null;
    items: PluginManagerFormatFilterContribution[];
  }>({ key: null, items: [] });
  const shouldLoad = enabled && pluginApi !== undefined && libraryId !== undefined;
  const activeKey = shouldLoad ? `${libraryId}:${refreshKey ?? ''}` : null;

  useEffect(() => {
    if (!shouldLoad || pluginApi === undefined || libraryId === undefined) return;
    let cancelled = false;
    const key = `${libraryId}:${refreshKey ?? ''}`;
    void pluginApi.listPluginContributions({
      libraryId,
      target: 'filters.formats',
    }).then((result) => {
      if (cancelled) return;
      if (!('contributions' in result)) {
        setState({ key, items: [] });
        return;
      }
      const filters = result.contributions.filter(
        (contribution): contribution is PluginManagerFormatFilterContribution =>
          contribution.kind === 'format-filter' && contribution.target === 'filters.formats',
      );
      setState({ key, items: filters });
    }).catch(() => {
      if (!cancelled) setState({ key, items: [] });
    });
    return () => {
      cancelled = true;
    };
  }, [libraryId, pluginApi, refreshKey, shouldLoad]);

  return useMemo(() => {
    const rawItems = shouldLoad && state.key === activeKey ? state.items : [];
    return buildPluginFormatFilterOptions(rawItems, locale);
  }, [activeKey, locale, shouldLoad, state.items, state.key]);
}
