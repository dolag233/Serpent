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

export function usePluginFormatViewersState(
  pluginApi: SerpentPluginManagerApi | undefined,
  libraryId: string | undefined,
  enabled: boolean,
  refreshKey: string | null,
): { viewers: PluginFormatViewerDescriptor[]; loaded: boolean } {
  const [state, setState] = useState<{
    key: string | null;
    items: PluginFormatViewerDescriptor[];
  }>({ key: null, items: [] });
  const shouldLoad = enabled && pluginApi !== undefined && libraryId !== undefined;
  const activeKey = shouldLoad ? `${libraryId}:${refreshKey ?? ''}` : null;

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
        setState({ key, items: [] });
        return;
      }
      const views = result.contributions.filter(
        (contribution): contribution is PluginManagerFormatViewerContribution =>
          contribution.kind === 'view' && contribution.target === 'viewer.formats',
      );
      setState({ key, items: buildPluginFormatViewerDescriptors(views) });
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
  return {
    viewers: state.key === activeKey ? state.items : [],
    loaded: state.key === activeKey,
  };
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
