import { useEffect, useMemo, useState, type ReactNode } from 'react';

import type { AssetSummary } from '../shared/asset-types';
import type {
  PluginManagerFormatViewerContribution,
  SerpentPluginManagerApi,
} from '../shared/plugin-manager-api';
import {
  buildPluginIframeViewDescriptors,
  PluginIframeViewHost,
  resolvePluginViewTitle,
  type PluginIframeViewDescriptor,
} from './plugin-iframe-view-host';

export type PluginFormatViewerDescriptor = PluginIframeViewDescriptor & {
  extensions: readonly string[];
};

export function buildPluginFormatViewerDescriptors(
  contributions: readonly PluginManagerFormatViewerContribution[],
): PluginFormatViewerDescriptor[] {
  const base = buildPluginIframeViewDescriptors(contributions, 'format-viewer', 'library');
  return base
    .filter((contribution) => Array.isArray(contribution.extensions) && contribution.extensions.length > 0)
    .map((contribution) => ({
      ...contribution,
      extensions: contribution.extensions!.map((ext) => ext.toLowerCase()),
    }));
}

export function normalizedExtensionForFileName(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  if (dot <= 0 || dot === fileName.length - 1) return '';
  return fileName.slice(dot).toLowerCase();
}

export function findFormatViewerForAsset(
  viewers: readonly PluginFormatViewerDescriptor[],
  fileName: string,
): PluginFormatViewerDescriptor | undefined {
  const extension = normalizedExtensionForFileName(fileName);
  if (extension.length === 0) return undefined;
  return viewers.find((viewer) => viewer.extensions.includes(extension));
}

const pluginFormatViewersCache = new WeakMap<
  SerpentPluginManagerApi,
  Map<string, PluginFormatViewerDescriptor[]>
>();

function readCachedFormatViewers(
  pluginApi: SerpentPluginManagerApi | undefined,
  key: string | null,
): PluginFormatViewerDescriptor[] | undefined {
  if (!pluginApi || !key) return undefined;
  return pluginFormatViewersCache.get(pluginApi)?.get(key);
}

function writeCachedFormatViewers(
  pluginApi: SerpentPluginManagerApi,
  key: string,
  items: PluginFormatViewerDescriptor[],
): void {
  let byKey = pluginFormatViewersCache.get(pluginApi);
  if (!byKey) {
    byKey = new Map();
    pluginFormatViewersCache.set(pluginApi, byKey);
  }
  byKey.set(key, items);
}

export function usePluginFormatViewersState(
  pluginApi: SerpentPluginManagerApi | undefined,
  libraryId: string | undefined,
  enabled: boolean,
  refreshKey: string | null,
): { viewers: PluginFormatViewerDescriptor[]; loaded: boolean } {
  const shouldLoad = enabled && pluginApi !== undefined && libraryId !== undefined;
  const activeKey = shouldLoad ? `${libraryId}:${refreshKey ?? ''}` : null;
  const cachedItems = readCachedFormatViewers(pluginApi, activeKey);
  const [state, setState] = useState<{
    key: string | null;
    items: PluginFormatViewerDescriptor[];
  }>(() => (
    cachedItems !== undefined && activeKey !== null
      ? { key: activeKey, items: cachedItems }
      : { key: null, items: [] }
  ));

  useEffect(() => {
    if (!shouldLoad || pluginApi === undefined || libraryId === undefined) return;
    let cancelled = false;
    const key = `${libraryId}:${refreshKey ?? ''}`;
    void pluginApi.listPluginContributions({
      libraryId,
      target: 'viewer.formats',
    }).then((result) => {
      if (cancelled) return;
      if (!('contributions' in result)) {
        writeCachedFormatViewers(pluginApi, key, []);
        setState({ key, items: [] });
        return;
      }
      const views = result.contributions.filter(
        (contribution): contribution is PluginManagerFormatViewerContribution =>
          contribution.kind === 'view' && contribution.target === 'viewer.formats',
      );
      const descriptors = buildPluginFormatViewerDescriptors(views);
      writeCachedFormatViewers(pluginApi, key, descriptors);
      setState({ key, items: descriptors });
    }).catch(() => {
      if (!cancelled) setState({ key, items: [] });
    });
    return () => {
      cancelled = true;
    };
  }, [libraryId, pluginApi, refreshKey, shouldLoad]);

  if (!shouldLoad) {
    return { viewers: [], loaded: false };
  }
  if (state.key === activeKey) {
    return { viewers: state.items, loaded: true };
  }
  if (cachedItems !== undefined) {
    return { viewers: cachedItems, loaded: true };
  }
  return { viewers: [], loaded: false };
}

export function usePluginFormatViewers(
  pluginApi: SerpentPluginManagerApi | undefined,
  libraryId: string | undefined,
  enabled: boolean,
  refreshKey: string | null,
): PluginFormatViewerDescriptor[] {
  return usePluginFormatViewersState(pluginApi, libraryId, enabled, refreshKey).viewers;
}

export function PluginFormatViewer({
  view,
  asset,
  locale,
  libraryId,
  pluginApi,
  onReady,
}: {
  view: PluginFormatViewerDescriptor;
  asset: AssetSummary;
  locale: string;
  libraryId: string | undefined;
  pluginApi: SerpentPluginManagerApi | undefined;
  onReady?: () => void;
}): ReactNode {
  const extension = normalizedExtensionForFileName(asset.relativeFilePath || asset.displayName);
  const state = useMemo(() => ({
    assetId: asset.assetId,
    displayName: asset.displayName,
    extension,
    relativeFilePath: asset.relativeFilePath,
    currentRevisionId: asset.currentRevisionId,
    mediaType: asset.mediaType,
    locale,
  }), [
    asset.assetId,
    asset.currentRevisionId,
    asset.displayName,
    asset.mediaType,
    asset.relativeFilePath,
    extension,
    locale,
  ]);

  useEffect(() => {
    onReady?.();
  }, [asset.assetId, onReady]);

  return (
    <section className="plugin-format-viewer-panel" aria-label={resolvePluginViewTitle(view, locale)}>
      <PluginIframeViewHost
        className="plugin-format-viewer-frame"
        libraryId={libraryId}
        pluginApi={pluginApi}
        state={state}
        view={view}
      />
    </section>
  );
}
