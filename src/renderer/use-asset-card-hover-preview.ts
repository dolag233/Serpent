import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type {
  PreviewResolution,
  SerpentLibraryApi,
} from "../shared/library-api";
import type { SerpentPluginManagerApi } from "../shared/plugin-manager-api";
import { resolveActivePreviewAssetId } from "./asset-card-hover-preview";
import {
  pluginMediaToPreviewResolution,
  type PluginHoverPreviewDescriptor,
} from "./plugin-hover-previews";

// Serpent hover-play anti-mistouch: fast scrolling across cards must not
// trigger preview loading. 500ms of sustained hover before any resource
// request goes out (user-reported 2026-08-22).
const DEFAULT_DEBOUNCE_MS = 500;

function resolutionKey(libraryId: string, assetId: string): string {
  return `${libraryId}\u0000${assetId}`;
}

export function useAssetCardHoverPreview(input: {
  api: SerpentLibraryApi | null | undefined;
  pluginApi?: SerpentPluginManagerApi;
  libraryId: string | undefined;
  primarySelectedAssetId: string | undefined;
  isPreviewable: (assetId: string) => boolean;
  isBuiltinPreviewable?: (assetId: string) => boolean;
  resolvePluginHoverView?: (assetId: string) => PluginHoverPreviewDescriptor | undefined;
  hasPluginPreviewProvider?: (assetId: string) => boolean;
  pluginRefreshKey?: string | null;
  debounceMs?: number;
}): {
  hoveredAssetId: string | null;
  setHoveredAssetId: (assetId: string | null) => void;
  clearHoveredAssetId: (assetId: string) => void;
  activePreviewAssetId: string | null;
  activeResolution: PreviewResolution | null;
  activePluginHoverView: {
    assetId: string;
    view: PluginHoverPreviewDescriptor;
  } | null;
  /**
   * Live video failed to play in-place; request a WebM proxy fallback
   * (Serpent-c8a1a3). Same rule as the viewer: a proxy is only created after
   * a real source-playback failure. Once requested, the asset is not retried
   * this session; the next hover picks up a ready proxy via the normal path.
   */
  retryLiveVideoProxyFallback: (assetId: string) => void;
} {
  const {
    api,
    pluginApi,
    libraryId,
    primarySelectedAssetId,
    isPreviewable,
    isBuiltinPreviewable,
    resolvePluginHoverView,
    hasPluginPreviewProvider,
    pluginRefreshKey,
    debounceMs = DEFAULT_DEBOUNCE_MS,
  } = input;

  const [hoveredState, setHoveredState] = useState<{
    libraryId: string | undefined;
    assetId: string | null;
  }>(() => ({ libraryId, assetId: null }));
  const [resolutionsByAssetId, setResolutionsByAssetId] = useState(
    () => new Map<string, PreviewResolution>(),
  );
  const [debouncedHoverView, setDebouncedHoverView] = useState<{
    libraryId: string;
    assetId: string;
    view: PluginHoverPreviewDescriptor;
  } | null>(null);

  const requestSeqRef = useRef(0);
  const debounceTimerRef = useRef(0);
  const hoverViewTimerRef = useRef(0);
  const hoverProxyFallbackRef = useRef<string | null>(null);
  const objectUrlsRef = useRef(new Set<string>());
  const pluginResolvedKeysRef = useRef(new Set<string>());

  const revokeAllObjectUrls = useCallback(() => {
    for (const url of objectUrlsRef.current) {
      URL.revokeObjectURL(url);
    }
    objectUrlsRef.current.clear();
  }, []);

  const hoveredAssetId =
    hoveredState.libraryId === libraryId ? hoveredState.assetId : null;

  const setHoveredAssetId = useCallback(
    (assetId: string | null) => {
      setHoveredState({ libraryId, assetId });
    },
    [libraryId],
  );

  const clearHoveredAssetId = useCallback(
    (assetId: string) => {
      setHoveredState((current) =>
        current.libraryId === libraryId && current.assetId === assetId
          ? { libraryId, assetId: null }
          : current,
      );
    },
    [libraryId],
  );

  // Debounced custom hover-preview iframe view activation (hover only, never selection).
  useEffect(() => {
    window.clearTimeout(hoverViewTimerRef.current);
    if (!libraryId || !hoveredAssetId || !resolvePluginHoverView) {
      return;
    }
    const matchedView = resolvePluginHoverView(hoveredAssetId);
    if (!matchedView) {
      return;
    }
    const targetLibraryId = libraryId;
    const targetAssetId = hoveredAssetId;
    hoverViewTimerRef.current = window.setTimeout(() => {
      setDebouncedHoverView({
        libraryId: targetLibraryId,
        assetId: targetAssetId,
        view: matchedView,
      });
    }, debounceMs);
    return () => {
      window.clearTimeout(hoverViewTimerRef.current);
    };
  }, [debounceMs, hoveredAssetId, libraryId, resolvePluginHoverView]);

  const activePluginHoverView = useMemo(() => {
    if (
      debouncedHoverView === null
      || !libraryId
      || debouncedHoverView.libraryId !== libraryId
      || debouncedHoverView.assetId !== hoveredAssetId
      || !resolvePluginHoverView
    ) {
      return null;
    }
    const currentView = resolvePluginHoverView(hoveredAssetId);
    if (!currentView || currentView.id !== debouncedHoverView.view.id) return null;
    return {
      assetId: hoveredAssetId,
      view: currentView,
    };
  }, [debouncedHoverView, hoveredAssetId, libraryId, resolvePluginHoverView]);

  const activePreviewAssetId = useMemo(
    () =>
      resolveActivePreviewAssetId({
        hoveredAssetId,
        primarySelectedAssetId,
        isPreviewable,
      }),
    [hoveredAssetId, primarySelectedAssetId, isPreviewable],
  );

  const activeResolution = useMemo(() => {
    if (!activePreviewAssetId) return null;
    if (!libraryId) return null;
    const cached = resolutionsByAssetId.get(
      resolutionKey(libraryId, activePreviewAssetId),
    );
    return cached?.status === "ready" && cached.url ? cached : null;
  }, [activePreviewAssetId, libraryId, resolutionsByAssetId]);

  useEffect(() => {
    if (!libraryId || !activePreviewAssetId) return;
    if (activePluginHoverView?.assetId === activePreviewAssetId) return;
    const cacheKey = resolutionKey(libraryId, activePreviewAssetId);
    if (resolutionsByAssetId.get(cacheKey)?.url) return;

    const shouldTryPluginProvider = Boolean(
      pluginApi && hasPluginPreviewProvider?.(activePreviewAssetId),
    );
    const shouldTryBuiltin = Boolean(
      api && (isBuiltinPreviewable ? isBuiltinPreviewable(activePreviewAssetId) : isPreviewable(activePreviewAssetId)),
    );
    if (!shouldTryPluginProvider && !shouldTryBuiltin) return;

    const sequence = ++requestSeqRef.current;
    const targetLibraryId = libraryId;
    const targetAssetId = activePreviewAssetId;
    window.clearTimeout(debounceTimerRef.current);
    debounceTimerRef.current = window.setTimeout(() => {
      void (async () => {
        try {
          if (shouldTryPluginProvider && pluginApi) {
            const pluginResult = await pluginApi.previewProvider({
              type: "plugin-manager.preview-provider",
              libraryId: targetLibraryId,
              assetId: targetAssetId,
            });
            if (sequence !== requestSeqRef.current) return;
            if (pluginResult.ok && pluginResult.media.status === "provided" && pluginResult.media.media) {
              const mapped = pluginMediaToPreviewResolution(targetAssetId, pluginResult.media.media);
              if (mapped) {
                objectUrlsRef.current.add(mapped.objectUrl);
                pluginResolvedKeysRef.current.add(cacheKey);
                setResolutionsByAssetId((previous) => {
                  const next = new Map(previous);
                  next.set(cacheKey, mapped.resolution);
                  return next;
                });
                return;
              }
            }
          }
          if (!shouldTryBuiltin || !api) return;
          const result = await api.requestPreview({
            libraryId: targetLibraryId,
            assetId: targetAssetId,
            mode: "client",
            // Hover previews reuse a ready video proxy when one exists, while
            // native audio stays on the original source. Neither path creates
            // a proxy just because a card was hovered.
            intent: "hover",
          });
          if (sequence !== requestSeqRef.current) return;
          if (!result.ok) return;
          setResolutionsByAssetId((previous) => {
            const next = new Map(previous);
            next.set(cacheKey, result.value);
            return next;
          });
        } catch {
          // Leave cover visible; next hover/selection can retry.
        }
      })();
    }, debounceMs);

    return () => {
      window.clearTimeout(debounceTimerRef.current);
    };
  }, [
    activePluginHoverView?.assetId,
    activePreviewAssetId,
    api,
    debounceMs,
    hasPluginPreviewProvider,
    isBuiltinPreviewable,
    isPreviewable,
    libraryId,
    pluginApi,
    resolutionsByAssetId,
  ]);

  useEffect(() => {
    if (pluginRefreshKey === undefined) return;
    if (pluginResolvedKeysRef.current.size === 0) return;
    const keysToEvict = [...pluginResolvedKeysRef.current];
    pluginResolvedKeysRef.current.clear();
    setResolutionsByAssetId((previous) => {
      let mutated = false;
      const next = new Map(previous);
      for (const key of keysToEvict) {
        const existing = next.get(key);
        if (existing?.url && objectUrlsRef.current.has(existing.url)) {
          URL.revokeObjectURL(existing.url);
          objectUrlsRef.current.delete(existing.url);
        }
        if (next.delete(key)) mutated = true;
      }
      return mutated ? next : previous;
    });
  }, [pluginRefreshKey]);

  useEffect(() => {
    if (!api || !libraryId) return;
    return api.onThumbnailEvent((event) => {
      if (event.libraryId !== libraryId) return;
      if (
        event.type !== "asset.derived.ready" ||
        event.kind !== "generate_webm_proxy"
      ) {
        return;
      }
      setResolutionsByAssetId((previous) => {
        const key = resolutionKey(libraryId, event.assetId);
        if (!previous.has(key)) return previous;
        const next = new Map(previous);
        next.delete(key);
        return next;
      });
    });
  }, [api, libraryId]);

  useEffect(
    () => () => {
      requestSeqRef.current += 1;
      window.clearTimeout(debounceTimerRef.current);
      window.clearTimeout(hoverViewTimerRef.current);
      revokeAllObjectUrls();
      pluginResolvedKeysRef.current.clear();
    },
    [revokeAllObjectUrls],
  );

  // A preview resolution is scoped to the library that produced its URL.
  // Keeping the asset-id-only map across a library switch can reuse an old
  // serpent://source URL when two libraries contain the same asset id, and
  // the in-flight request can otherwise finish after the old library closes.
  useEffect(() => {
    requestSeqRef.current += 1;
    window.clearTimeout(debounceTimerRef.current);
    window.clearTimeout(hoverViewTimerRef.current);
    revokeAllObjectUrls();
    pluginResolvedKeysRef.current.clear();
  }, [libraryId, revokeAllObjectUrls]);

  const retryLiveVideoProxyFallback = useCallback(
    async (assetId: string) => {
      if (!api || !libraryId) return;
      if (hoverProxyFallbackRef.current === assetId) return;
      hoverProxyFallbackRef.current = assetId;
      const sequence = ++requestSeqRef.current;
      try {
        // 与查看器一致：源播放真实失败才生成代理；hover 静默降级，不弹警告。
        const retried = await api.retryArtifact({
          libraryId,
          assetId,
          kind: "webm_proxy",
        });
        if (sequence !== requestSeqRef.current) return;
        if (!retried.ok) return;
        const result = await api.requestPreview({
          libraryId,
          assetId,
          mode: "client",
          intent: "proxy-fallback",
        });
        if (sequence !== requestSeqRef.current) return;
        if (!result.ok) return;
        setResolutionsByAssetId((previous) => {
          const next = new Map(previous);
          next.set(resolutionKey(libraryId, assetId), result.value);
          return next;
        });
      } catch {
        // 保持封面；下次 hover 走正常路径重试。
      }
    },
    [api, libraryId],
  );

  return {
    hoveredAssetId,
    setHoveredAssetId,
    clearHoveredAssetId,
    activePreviewAssetId,
    activeResolution,
    activePluginHoverView,
    retryLiveVideoProxyFallback,
  };
}
