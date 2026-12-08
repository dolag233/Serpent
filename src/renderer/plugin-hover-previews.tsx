import { useEffect, useState, type ReactNode } from 'react';

import type { AssetSummary } from '../shared/asset-types';
import type { PreviewResolution } from '../shared/library-api';
import type { PluginContributionContext } from '../plugins/plugin-context';
import type { PluginProviderMedia } from '../plugins/plugin-providers';
import type {
  PluginManagerHoverPreviewContribution,
  SerpentPluginManagerApi,
} from '../shared/plugin-manager-api';
import {
  buildPluginIframeViewDescriptors,
  PluginIframeViewHost,
  resolvePluginViewTitle,
  type PluginIframeViewDescriptor,
} from './plugin-iframe-view-host';
import { normalizedExtensionForFileName } from './plugin-format-viewers';
import { resolvePluginContributionConditions } from './plugin-menu-contributions';

export type PluginHoverPreviewDescriptor = PluginIframeViewDescriptor & {
  extensions?: readonly string[];
  when?: string;
};

export type PluginPreviewProviderMatcher = {
  id: string;
  pluginId: string;
  extensions?: readonly string[];
  mimeTypes?: readonly string[];
};

const EMPTY_HOVER_VIEWS: PluginHoverPreviewDescriptor[] = [];
const EMPTY_PREVIEW_PROVIDERS: PluginPreviewProviderMatcher[] = [];

function normalizeExtensionWithDot(value: string): string {
  const trimmed = value.trim().toLowerCase();
  if (trimmed.length === 0) return '';
  return trimmed.startsWith('.') ? trimmed : `.${trimmed}`;
}

export function buildPluginHoverPreviewDescriptors(
  contributions: readonly PluginManagerHoverPreviewContribution[],
): PluginHoverPreviewDescriptor[] {
  return buildPluginIframeViewDescriptors(contributions, 'hover-preview', 'library');
}

export function usePluginHoverPreviews(
  pluginApi: SerpentPluginManagerApi | undefined,
  libraryId: string | undefined,
  enabled: boolean,
  refreshKey: string | null,
): {
  hoverViews: PluginHoverPreviewDescriptor[];
  previewProviders: PluginPreviewProviderMatcher[];
} {
  const [loaded, setLoaded] = useState<{
    libraryId: string;
    pluginApi: SerpentPluginManagerApi;
    hoverViews: PluginHoverPreviewDescriptor[];
    previewProviders: PluginPreviewProviderMatcher[];
  }>();
  const shouldLoad = enabled && pluginApi !== undefined && libraryId !== undefined;

  useEffect(() => {
    if (!shouldLoad || pluginApi === undefined || libraryId === undefined) return;
    let cancelled = false;
    void Promise.all([
      pluginApi.listPluginContributions({
        libraryId,
        target: 'card.hover-previews',
      }),
      pluginApi.listPreviewProviders({
        type: 'plugin-manager.list-preview-providers',
        libraryId,
      }),
    ]).then(([contribResult, providerResult]) => {
      if (cancelled) return;
      const views = 'contributions' in contribResult
        ? contribResult.contributions.filter(
            (contribution): contribution is PluginManagerHoverPreviewContribution =>
              contribution.kind === 'view' && contribution.target === 'card.hover-previews',
          )
        : [];
      const providers = 'previewProviders' in providerResult ? providerResult.previewProviders : [];
      setLoaded({
        libraryId,
        pluginApi,
        hoverViews: buildPluginHoverPreviewDescriptors(views),
        previewProviders: providers,
      });
    }).catch(() => {
      if (!cancelled) setLoaded(undefined);
    });
    return () => {
      cancelled = true;
    };
  }, [libraryId, pluginApi, refreshKey, shouldLoad]);

  if (!shouldLoad || loaded === undefined || loaded.libraryId !== libraryId || loaded.pluginApi !== pluginApi) {
    return {
      hoverViews: EMPTY_HOVER_VIEWS,
      previewProviders: EMPTY_PREVIEW_PROVIDERS,
    };
  }
  return {
    hoverViews: loaded.hoverViews,
    previewProviders: loaded.previewProviders,
  };
}

export function findHoverPreviewViewForAsset(
  views: readonly PluginHoverPreviewDescriptor[],
  asset: Pick<AssetSummary, 'displayName' | 'relativeFilePath' | 'availability' | 'deletedAt'>,
  context?: PluginContributionContext,
): PluginHoverPreviewDescriptor | undefined {
  if (asset.deletedAt || asset.availability === 'missing') return undefined;
  const extension = normalizedExtensionForFileName(asset.relativeFilePath || asset.displayName);
  return views.find((view) => {
    if (view.when !== undefined) {
      const conditions = resolvePluginContributionConditions({ when: view.when }, context);
      if (!conditions.visible) return false;
    }
    if (view.extensions !== undefined && view.extensions.length > 0) {
      if (extension.length === 0) return false;
      return view.extensions.some((candidate) => normalizeExtensionWithDot(candidate) === extension);
    }
    return true;
  });
}

export function hasPreviewProviderForAsset(
  providers: readonly PluginPreviewProviderMatcher[],
  asset: Pick<AssetSummary, 'displayName' | 'relativeFilePath' | 'availability' | 'deletedAt'> & {
    mimeType?: string | null;
  },
): boolean {
  if (asset.deletedAt || asset.availability === 'missing' || providers.length === 0) return false;
  const extension = normalizedExtensionForFileName(asset.relativeFilePath || asset.displayName);
  const mimeType = typeof asset.mimeType === 'string' ? asset.mimeType.trim().toLowerCase() : '';
  return providers.some((provider) => {
    const hasExtensionFilter = provider.extensions !== undefined && provider.extensions.length > 0;
    const hasMimeFilter = provider.mimeTypes !== undefined && provider.mimeTypes.length > 0;
    if (!hasExtensionFilter && !hasMimeFilter) return true;
    if (hasExtensionFilter && extension.length > 0
      && provider.extensions!.some((candidate) => normalizeExtensionWithDot(candidate) === extension)) {
      return true;
    }
    if (hasMimeFilter && mimeType.length > 0
      && provider.mimeTypes!.some((candidate) => candidate.trim().toLowerCase() === mimeType)) {
      return true;
    }
    return false;
  });
}

export function decodeBase64ToUint8Array(base64: string): Uint8Array {
  if (typeof globalThis.atob === 'function') {
    const binary = globalThis.atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  }
  return Uint8Array.from(Buffer.from(base64, 'base64'));
}

export function pluginMediaToPreviewResolution(
  assetId: string,
  media: PluginProviderMedia,
): { resolution: PreviewResolution; objectUrl: string } | null {
  const normalizedMime = media.mimeType.trim().toLowerCase();
  let mediaType: PreviewResolution['mediaType'] | null = null;
  if (normalizedMime.startsWith('image/')) mediaType = 'image';
  else if (normalizedMime.startsWith('video/')) mediaType = 'video';
  else if (normalizedMime.startsWith('audio/')) mediaType = 'audio';
  if (mediaType === null) return null;

  const bytes = decodeBase64ToUint8Array(media.bytesBase64);
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  const blob = new Blob([buffer], { type: media.mimeType });
  const objectUrl = URL.createObjectURL(blob);
  const resolutionKind: PreviewResolution['kind'] =
    mediaType === 'audio'
      ? 'audio_proxy'
      : mediaType === 'video'
        ? 'webm_proxy'
        : 'thumbnail';
  return {
    objectUrl,
    resolution: {
      assetId,
      kind: resolutionKind,
      mediaType,
      status: 'ready',
      url: objectUrl,
    },
  };
}

export function PluginCardHoverPreviewHost({
  view,
  asset,
  libraryId,
  pluginApi,
  locale,
  hovering,
  hoverAudioPlay,
  hoverVideoSound,
  mediaVolume,
  mediaMuted,
}: {
  view: PluginHoverPreviewDescriptor;
  asset: AssetSummary;
  libraryId: string | undefined;
  pluginApi: SerpentPluginManagerApi | undefined;
  locale: string;
  hovering: boolean;
  hoverAudioPlay: boolean;
  hoverVideoSound: boolean;
  mediaVolume: number;
  mediaMuted: boolean;
}): ReactNode {
  const extension = normalizedExtensionForFileName(asset.relativeFilePath || asset.displayName);
  return (
    <PluginIframeViewHost
      className="asset-card-media-live plugin-hover-preview-frame"
      libraryId={libraryId}
      pluginApi={pluginApi}
      state={{
        assetId: asset.assetId,
        displayName: asset.displayName,
        extension,
        relativeFilePath: asset.relativeFilePath,
        ...(asset.currentRevisionId === undefined ? {} : { currentRevisionId: asset.currentRevisionId }),
        mediaType: asset.mediaType,
        byteSize: asset.byteSize,
        durationMs: asset.durationMs ?? null,
        locale,
        hovering,
        hoverAudioPlay,
        hoverVideoSound,
        mediaVolume,
        mediaMuted,
      }}
      title={resolvePluginViewTitle(view, locale)}
      view={view}
    />
  );
}
