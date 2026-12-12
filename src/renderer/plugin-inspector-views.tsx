import { useEffect, useMemo, useState, type ReactNode } from 'react';

import type { AssetSummary } from '../shared/asset-types';
import type { PluginContributionContext } from '../plugins/plugin-context';
import type {
  PluginManagerInspectorViewContribution,
  SerpentPluginManagerApi,
} from '../shared/plugin-manager-api';
import {
  buildPluginIframeViewDescriptors,
  PluginIframeViewHost,
  resolvePluginViewTitle,
  type PluginIframeViewDescriptor,
} from './plugin-iframe-view-host';
import { resolvePluginContributionConditions } from './plugin-menu-contributions';
import { normalizedExtensionForFileName } from './plugin-format-viewers';
import { useT } from './i18n';
import {
  SERPENT_OPEN_PLUGIN_VIEW_DOM_EVENT,
  type OpenPluginViewDomEventDetail,
} from './use-desktop-workspace-control';

export type PluginInspectorViewDescriptor = PluginIframeViewDescriptor & {
  receivesInspectorSelection?: true;
  extensions?: readonly string[];
  when?: string;
};

const EMPTY_VIEWS: PluginInspectorViewDescriptor[] = [];

type InspectorSelectionAssetPayload = {
  assetId: string;
  displayName: string;
  extension: string;
  relativeFilePath: string;
  currentRevisionId?: string;
  mediaType: string;
  byteSize: number;
  durationMs: number | null;
};

function summarizeInspectorAsset(asset: AssetSummary): InspectorSelectionAssetPayload {
  const extension = normalizedExtensionForFileName(asset.relativeFilePath || asset.displayName);
  return {
    assetId: asset.assetId,
    displayName: asset.displayName,
    extension,
    relativeFilePath: asset.relativeFilePath,
    ...(asset.currentRevisionId === undefined ? {} : { currentRevisionId: asset.currentRevisionId }),
    mediaType: asset.mediaType,
    byteSize: asset.byteSize,
    durationMs: asset.durationMs ?? null,
  };
}

export function buildPluginInspectorSelectionState(
  assetIds: readonly string[],
  primaryAssetId: string,
  extra?: {
    primaryAsset?: AssetSummary;
    selectedAssets?: readonly AssetSummary[];
    locale?: string;
  },
) {
  const limit = 64;
  const validId = (id: string) => /^[a-zA-Z0-9_-]{1,128}$/.test(id);
  const selectedAssetIds = assetIds.slice(0, limit).filter(validId);
  const primary = validId(primaryAssetId) ? primaryAssetId : null;
  if (primary !== null && !selectedAssetIds.includes(primary)) {
    selectedAssetIds.splice(limit - 1, 1);
    selectedAssetIds.push(primary);
  }
  const summarizedPrimary = extra?.primaryAsset ? summarizeInspectorAsset(extra.primaryAsset) : undefined;
  const summarizedSelection = extra?.selectedAssets
    ? extra.selectedAssets.slice(0, limit).map(summarizeInspectorAsset)
    : undefined;
  return {
    selectedAssetIds,
    primaryAssetId: primary,
    ...(summarizedPrimary === undefined ? {} : { assetId: summarizedPrimary.assetId, primaryAsset: summarizedPrimary }),
    ...(summarizedSelection === undefined ? {} : { selectedAssets: summarizedSelection }),
    ...(extra?.locale === undefined ? {} : { locale: extra.locale }),
  };
}

export function buildPluginInspectorViewDescriptors(
  contributions: readonly PluginManagerInspectorViewContribution[],
): PluginInspectorViewDescriptor[] {
  return buildPluginIframeViewDescriptors(contributions, 'inspector', 'library');
}

export function filterPluginInspectorViews(
  items: readonly PluginInspectorViewDescriptor[],
  input: {
    primaryAsset?: Pick<AssetSummary, 'displayName' | 'relativeFilePath'>;
    context?: PluginContributionContext;
  },
): PluginInspectorViewDescriptor[] {
  const primaryExtension = input.primaryAsset
    ? normalizedExtensionForFileName(input.primaryAsset.relativeFilePath || input.primaryAsset.displayName)
    : '';
  return items.filter((item) => {
    if (item.when !== undefined) {
      const conditions = resolvePluginContributionConditions({ when: item.when }, input.context);
      if (!conditions.visible) return false;
    }
    if (item.extensions !== undefined && item.extensions.length > 0) {
      if (primaryExtension.length === 0) return false;
      const matches = item.extensions.some((ext) => ext.toLowerCase() === primaryExtension);
      if (!matches) return false;
    }
    return true;
  });
}

export function usePluginInspectorViews(
  pluginApi: SerpentPluginManagerApi | undefined,
  libraryId: string | undefined,
  enabled: boolean,
  refreshKey: string | null,
): PluginInspectorViewDescriptor[] {
  const [loaded, setLoaded] = useState<{
    libraryId: string;
    pluginApi: SerpentPluginManagerApi;
    items: PluginInspectorViewDescriptor[];
  }>();
  const shouldLoad = enabled && pluginApi !== undefined && libraryId !== undefined;

  useEffect(() => {
    if (!shouldLoad || pluginApi === undefined || libraryId === undefined) return;
    let cancelled = false;
    void pluginApi.listPluginContributions({
      libraryId,
      target: 'inspector.views',
    }).then((result) => {
      if (cancelled) return;
      const views = 'contributions' in result ? result.contributions.filter(
        (contribution): contribution is PluginManagerInspectorViewContribution =>
          contribution.kind === 'view' && contribution.target === 'inspector.views',
      ) : [];
      setLoaded({ libraryId, pluginApi, items: buildPluginInspectorViewDescriptors(views) });
    }).catch(() => {
      if (!cancelled) setLoaded(undefined);
    });
    return () => {
      cancelled = true;
    };
  }, [libraryId, pluginApi, refreshKey, shouldLoad]);

  return shouldLoad && loaded !== undefined &&
    loaded.libraryId === libraryId && loaded.pluginApi === pluginApi
    ? loaded.items
    : EMPTY_VIEWS;
}

export function PluginInspectorViews({
  pluginApi,
  libraryId,
  disabled = false,
  primaryAssetId,
  primaryAsset,
  refreshKey,
  selectedAssetIds,
  selectedAssets,
  context,
  locale = 'zh-CN',
}: {
  pluginApi: SerpentPluginManagerApi | undefined;
  libraryId: string | undefined;
  disabled?: boolean;
  primaryAssetId: string;
  primaryAsset?: AssetSummary;
  refreshKey: string | null;
  selectedAssetIds: readonly string[];
  selectedAssets?: readonly AssetSummary[];
  context?: PluginContributionContext;
  locale?: string;
}): ReactNode {
  const t = useT();
  const loadedItems = usePluginInspectorViews(pluginApi, libraryId, !disabled, refreshKey);
  const items = useMemo(
    () => filterPluginInspectorViews(loadedItems, { primaryAsset, context }),
    [context, loadedItems, primaryAsset],
  );
  const state = useMemo(
    () => buildPluginInspectorSelectionState(selectedAssetIds, primaryAssetId, {
      primaryAsset,
      selectedAssets,
      locale,
    }),
    [locale, primaryAsset, primaryAssetId, selectedAssetIds, selectedAssets],
  );
  const [activeId, setActiveId] = useState<string | null>(null);
  const [heightsByViewId, setHeightsByViewId] = useState<Record<string, number>>({});

  useEffect(() => {
    const onOpenView = (event: Event) => {
      const detail = (event as CustomEvent<OpenPluginViewDomEventDetail>).detail;
      if (!detail?.contributionId) return;
      if (items.some((item) => item.id === detail.contributionId)) {
        setActiveId(detail.contributionId);
      }
    };
    window.addEventListener(SERPENT_OPEN_PLUGIN_VIEW_DOM_EVENT, onOpenView);
    return () => window.removeEventListener(SERPENT_OPEN_PLUGIN_VIEW_DOM_EVENT, onOpenView);
  }, [items]);
  const active = useMemo(() => {
    const selectedId = items.some((item) => item.id === activeId) ? activeId : null;
    return items.find((item) => item.id === selectedId) ?? items[0];
  }, [activeId, items]);

  if (items.length === 0) return null;

  const activeHeight = active ? heightsByViewId[active.id] : undefined;

  return (
    <section
      aria-label={t('inspector.pluginViewsAriaLabel')}
      className="plugin-inspector-views"
    >
      <div className="plugin-inspector-view-tabs" role="tablist">
        {items.map((item) => (
          <button
            aria-selected={item.id === active?.id}
            className="compact-action"
            key={item.id}
            onClick={() => setActiveId(item.id)}
            role="tab"
            type="button"
          >
            {resolvePluginViewTitle(item, locale)}
          </button>
        ))}
      </div>
      {active === undefined ? null : (
        <div
          className="plugin-inspector-view-frame-wrap"
          style={activeHeight === undefined ? undefined : { height: `${activeHeight}px` }}
        >
          <PluginIframeViewHost
            className="plugin-inspector-view-frame"
            libraryId={libraryId}
            onContentHeightChange={(height) => {
              setHeightsByViewId((prev) => (prev[active.id] === height ? prev : { ...prev, [active.id]: height }));
            }}
            pluginApi={pluginApi}
            state={active.receivesInspectorSelection === true ? state : undefined}
            view={active}
          />
        </div>
      )}
    </section>
  );
}
