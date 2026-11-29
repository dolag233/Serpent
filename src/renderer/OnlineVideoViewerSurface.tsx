import Hls from "hls.js";
import {
  createElement,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";

import type { AssetSummary } from "../shared/asset-types";
import type { SerpentLibraryApi } from "../shared/library-api";
import {
  DEFAULT_NETWORK_SETTINGS_SNAPSHOT,
  evaluateWebpageTrust,
  toTrustedRootDomain,
  type NetworkSettingsSnapshot,
  type SerpentNetworkApi,
} from "../shared/network-settings";
import {
  classifyOnlineUrl,
  isOnlineStreamLikelyExpired,
  type OnlineAssetDescriptor,
} from "../shared/online-assets";
import { useT } from "./i18n";
import { Icon } from "./Icons";
import { iconActionAttrs } from "./icon-action-attrs";
import { OnlineTrustPrompt } from "./OnlineTrustPrompt";
import { OnlineViewerToolbar } from "./OnlineViewerToolbar";
import {
  silenceElectronWebview,
  type ElectronWebviewLifecycleHandle,
} from "./silence-webview";
import { VideoPlayerControls } from "./VideoPlayerControls";
import type { ViewerDisplayTransform } from "./viewer-display-transform";
import type { ViewerPlaybackHandle } from "./video-player-controls";
import type { MediaPlaybackMode } from "./media-playback-mode";

type VideoSerpentWindow = Window & {
  serpent?: {
    network?: SerpentNetworkApi;
    shell?: { openExternalUrl?: (url: string) => Promise<void> };
  };
};

export interface OnlineVideoViewerSurfaceProps {
  api: SerpentLibraryApi;
  assetId: string;
  libraryId: string;
  preloadOnly?: boolean;
  isFullscreen?: boolean;
  muted: boolean;
  volume: number;
  playbackMode: MediaPlaybackMode;
  displayTransform?: ViewerDisplayTransform;
  fitRequestToken?: number;
  placeholderUrl?: string | null;
  playbackHandleRef?: RefObject<ViewerPlaybackHandle | null>;
  onMutedChange: (muted: boolean) => void;
  onVolumeChange: (volume: number) => void;
  onPlaybackModeChange?: (mode: MediaPlaybackMode) => void;
  onFullscreen: () => void;
  onEnded?: () => void;
  onSwipeNext?: () => void;
  onSwipePrevious?: () => void;
  onRotate?: () => void;
  onRotateCounterClockwise?: () => void;
  onUserActivity?: () => void;
  onInfoNotice?: (message: string) => void;
  onPresentationReady?: () => void;
  onAssetConverted?: (asset: AssetSummary) => void;
  onFrameSaved?: (asset: AssetSummary) => void;
}

export function OnlineVideoViewerSurface({
  api,
  assetId,
  libraryId,
  preloadOnly = false,
  isFullscreen = false,
  muted,
  volume,
  playbackMode,
  displayTransform,
  fitRequestToken,
  placeholderUrl,
  playbackHandleRef,
  onMutedChange,
  onVolumeChange,
  onPlaybackModeChange,
  onFullscreen,
  onEnded,
  onSwipeNext,
  onSwipePrevious,
  onRotate,
  onRotateCounterClockwise,
  onUserActivity,
  onInfoNotice,
  onPresentationReady,
  onFrameSaved,
}: OnlineVideoViewerSurfaceProps) {
  const t = useT();
  const videoElRef = useRef<HTMLVideoElement | null>(null);
  const [embedWebviewEl, setEmbedWebviewEl] = useState<ElectronWebviewLifecycleHandle | null>(null);
  const [embedReloadNonce, setEmbedReloadNonce] = useState(0);
  const [descriptor, setDescriptor] = useState<OnlineAssetDescriptor | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [savingFrame, setSavingFrame] = useState(false);
  const [mode, setMode] = useState<"native" | "embed">("native");
  const [streamFailed, setStreamFailed] = useState(false);
  const [canBack, setCanBack] = useState(false);
  const [canForward, setCanForward] = useState(false);
  const [isLoadingEmbed, setIsLoadingEmbed] = useState(false);
  const [currentUrl, setCurrentUrl] = useState("");
  const [networkSnapshot, setNetworkSnapshot] = useState<NetworkSettingsSnapshot>(
    DEFAULT_NETWORK_SETTINGS_SNAPSHOT,
  );
  const [embedAllowedOnce, setEmbedAllowedOnce] = useState(false);
  const [wrappedEmbedEntry, setWrappedEmbedEntry] = useState<{
    target: string;
    wrappedUrl: string;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      const serpent = (window as VideoSerpentWindow).serpent;
      const [readRes, policy] = await Promise.all([
        api.readOnlineAsset({ libraryId, assetId }),
        serpent?.network?.get?.().catch(() => DEFAULT_NETWORK_SETTINGS_SNAPSHOT)
          ?? Promise.resolve(DEFAULT_NETWORK_SETTINGS_SNAPSHOT),
      ]);
      if (cancelled) return;
      setNetworkSnapshot(policy);
      setEmbedAllowedOnce(false);
      setStreamFailed(false);
      if (!readRes.ok) {
        setLoading(false);
        onPresentationReady?.();
        return;
      }
      let next = readRes.value.descriptor;
      const needsBilibiliHeal = next.provider === "bilibili" && !next.streamUrl;
      const needsCoverHeal = Boolean(readRes.value.isFallbackThumbnail && next.kind === "video");
      if (
        typeof api.refreshOnlineAsset === "function"
        && ((next.streamUrl && isOnlineStreamLikelyExpired(next)) || needsBilibiliHeal || needsCoverHeal)
      ) {
        const refreshed = await api.refreshOnlineAsset({
          libraryId,
          assetId,
          refreshCover: Boolean(readRes.value.isFallbackThumbnail || !next.coverUrl),
        });
        if (!cancelled && refreshed.ok) {
          next = refreshed.value.descriptor;
        }
      }
      if (cancelled) return;
      setDescriptor(next);
      setCurrentUrl(next.url);
      setMode(next.streamUrl ? "native" : "embed");
      setLoading(false);
      onPresentationReady?.();
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [api, assetId, libraryId, onPresentationReady]);

  useLayoutEffect(() => {
    const node = embedWebviewEl;
    return () => {
      silenceElectronWebview(node);
    };
  }, [embedWebviewEl]);

  useEffect(() => {
    if (!embedWebviewEl) return;
    const syncNav = () => {
      try {
        setCanBack(Boolean(embedWebviewEl.canGoBack?.()));
        setCanForward(Boolean(embedWebviewEl.canGoForward?.()));
      } catch {
        // Ignore unready webview calls
      }
    };
    const handleStart = () => setIsLoadingEmbed(true);
    const handleStop = () => {
      setIsLoadingEmbed(false);
      syncNav();
    };
    const handleNavigate = (event: Event) => {
      const nextUrl = (event as unknown as { url?: string }).url;
      if (nextUrl && !nextUrl.startsWith("http://127.0.0.1:")) {
        setCurrentUrl(nextUrl);
      }
      syncNav();
    };
    embedWebviewEl.addEventListener("did-start-loading", handleStart);
    embedWebviewEl.addEventListener("did-stop-loading", handleStop);
    embedWebviewEl.addEventListener("did-navigate", handleNavigate);
    embedWebviewEl.addEventListener("did-navigate-in-page", handleNavigate);
    return () => {
      embedWebviewEl.removeEventListener("did-start-loading", handleStart);
      embedWebviewEl.removeEventListener("did-stop-loading", handleStop);
      embedWebviewEl.removeEventListener("did-navigate", handleNavigate);
      embedWebviewEl.removeEventListener("did-navigate-in-page", handleNavigate);
    };
  }, [embedWebviewEl]);

  const attachHlsMedia = useCallback((video: HTMLVideoElement) => {
    const streamUrl = descriptor?.streamUrl;
    if (!streamUrl || descriptor?.streamKind !== "hls") return undefined;
    if (Hls.isSupported()) {
      const hls = new Hls({ enableWorker: false });
      hls.loadSource(streamUrl);
      hls.attachMedia(video);
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (data.fatal) {
          setStreamFailed(true);
          if (descriptor.embedUrl) setMode("embed");
        }
      });
      return () => {
        hls.destroy();
      };
    }
    video.src = streamUrl;
    return undefined;
  }, [descriptor]);

  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      const res = await api.refreshOnlineAsset({ libraryId, assetId, refreshCover: true });
      if (res.ok) {
        setDescriptor(res.value.descriptor);
        setStreamFailed(false);
        setMode(res.value.descriptor.streamUrl ? "native" : "embed");
        onInfoNotice?.(t("online.infoRefreshed"));
      }
    } finally {
      setRefreshing(false);
    }
  };

  const handleCaptureFrame = async () => {
    const video = videoElRef.current;
    if (!video || savingFrame || video.videoWidth <= 0 || video.videoHeight <= 0) {
      onInfoNotice?.(t("online.frameCaptureFailed"));
      return;
    }
    setSavingFrame(true);
    try {
      const canvas = document.createElement("canvas");
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("2D context unavailable");
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const imageBase64 = canvas.toDataURL("image/png");
      const timestampMs = Math.max(0, Math.round(video.currentTime * 1000));
      const res = await api.saveOnlineVideoFrame({
        libraryId,
        assetId,
        imageBase64,
        mimeType: "image/png",
        timestampMs,
      });
      if (res.ok) {
        onInfoNotice?.(t("online.frameSaved"));
        onFrameSaved?.(res.value.asset);
      } else {
        onInfoNotice?.(t("online.frameCaptureFailed"));
      }
    } catch {
      onInfoNotice?.(t("online.frameCaptureFailed"));
    } finally {
      setSavingFrame(false);
    }
  };

  const handleCopyUrl = () => {
    const targetUrl = descriptor?.url;
    if (!targetUrl) return;
    void navigator.clipboard?.writeText(targetUrl);
    onInfoNotice?.(t("online.linkCopied"));
  };

  const handleOpenExternal = () => {
    const targetUrl = descriptor?.url;
    if (!targetUrl) return;
    void (window as VideoSerpentWindow).serpent?.shell?.openExternalUrl?.(targetUrl);
  };

  const handleTrustEmbedDomain = async (targetUrl: string) => {
    const net = (window as VideoSerpentWindow).serpent?.network;
    if (!net) {
      setEmbedAllowedOnce(true);
      return;
    }
    const domainToTrust = toTrustedRootDomain(targetUrl);
    if (!domainToTrust) {
      setEmbedAllowedOnce(true);
      return;
    }
    const res = await net.addTrustedDomain(domainToTrust);
    if (res.ok) {
      setNetworkSnapshot(res.snapshot);
      onInfoNotice?.(t("online.trustSiteAdded", { domain: domainToTrust }));
    }
  };

  // Embedded players (YouTube, Vimeo, Bilibili fallback) render inside a local loopback
  // iframe wrapper hosted within `<webview>` so they receive a real embed frame + Referer
  // (preventing YouTube Error 152-4 / 153 and anonymous watch-page bot gates).
  const embedTargetUrl = descriptor
    ? (descriptor.embedUrl
      ?? (descriptor.provider === "youtube" ? classifyOnlineUrl(descriptor.url, "video")?.embedUrl : undefined)
      ?? null)
    : null;
  const embedTrust = embedTargetUrl
    ? evaluateWebpageTrust(embedTargetUrl, networkSnapshot.webSecurity)
    : null;
  const canRenderEmbed = Boolean(
    !preloadOnly
    && embedTargetUrl
    && embedTrust
    && (embedTrust.allowed || (embedTrust.reason === "prompt-required" && embedAllowedOnce)),
  );

  useEffect(() => {
    if (!canRenderEmbed || !embedTargetUrl) return;
    const resolver = (window as VideoSerpentWindow).serpent?.network?.resolveEmbedFrameUrl;
    if (!resolver) return;
    let cancelled = false;
    void resolver(embedTargetUrl)
      .then((wrappedUrl) => {
        if (!cancelled) {
          setWrappedEmbedEntry({
            target: embedTargetUrl,
            wrappedUrl: wrappedUrl ?? embedTargetUrl,
          });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setWrappedEmbedEntry({
            target: embedTargetUrl,
            wrappedUrl: embedTargetUrl,
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [canRenderEmbed, embedTargetUrl]);

  const hasEmbedResolver = Boolean(
    typeof window !== "undefined" && (window as VideoSerpentWindow).serpent?.network?.resolveEmbedFrameUrl,
  );
  const embedFrameSrc = !canRenderEmbed || !embedTargetUrl
    ? null
    : !hasEmbedResolver
      ? embedTargetUrl
      : wrappedEmbedEntry?.target === embedTargetUrl
        ? wrappedEmbedEntry.wrappedUrl
        : null;

  if (loading) {
    return (
      <div className="preview-state" role="status">
        {placeholderUrl ? <img alt="" className="online-fallback-thumb" src={placeholderUrl} /> : null}
        <span>{t("online.refreshingStream")}</span>
      </div>
    );
  }

  if (!descriptor) {
    return (
      <div className="preview-state is-error" role="alert">
        <strong>{t("online.unavailableVideoTitle")}</strong>
        <p>{t("online.unavailableVideoHint")}</p>
      </div>
    );
  }

  const canPlayNative = Boolean(descriptor.streamUrl && !streamFailed && mode === "native");

  return (
    <div className="online-viewer-shell">
      <OnlineViewerToolbar
        canBack={canBack}
        canForward={canForward}
        canNavigate={!canPlayNative && canRenderEmbed}
        canReload={true}
        extraActions={
          <>
            {canPlayNative ? (
              <button
                className="online-toolbar-btn"
                disabled={savingFrame}
                onClick={() => void handleCaptureFrame()}
                type="button"
                {...iconActionAttrs(savingFrame ? t("online.capturingFrame") : t("online.captureFrame"))}
              >
                <Icon name="scan-qr-code" size={14} />
              </button>
            ) : null}
            {descriptor.streamUrl && descriptor.embedUrl ? (
              <button
                className="online-toolbar-btn"
                onClick={() => {
                  setStreamFailed(false);
                  setMode((prev) => (prev === "native" ? "embed" : "native"));
                }}
                type="button"
                {...iconActionAttrs(mode === "native" ? t("online.switchToEmbed") : t("online.switchToNative"))}
              >
                <Icon name={mode === "native" ? "globe" : "play"} size={14} />
              </button>
            ) : null}
          </>
        }
        iconName="play"
        isFullscreen={isFullscreen}
        isLoading={!canPlayNative && isLoadingEmbed}
        onBack={() => embedWebviewEl?.goBack?.()}
        onCopyUrl={handleCopyUrl}
        onForward={() => embedWebviewEl?.goForward?.()}
        onOpenExternal={handleOpenExternal}
        onReload={() => {
          if (!canPlayNative && canRenderEmbed) {
            if (embedWebviewEl?.reload) {
              embedWebviewEl.reload();
            } else {
              setEmbedReloadNonce((n) => n + 1);
            }
            return;
          }
          void handleRefresh();
        }}
        onToggleFullscreen={onFullscreen}
        reloadDisabled={refreshing}
        urlText={currentUrl || descriptor.url}
        urlTooltip={descriptor.title ? `${descriptor.title} · ${descriptor.url}` : descriptor.url}
      />

      <div className="online-viewer-stage">
        {canPlayNative && descriptor.streamUrl ? (
          <VideoPlayerControls
            attachMedia={descriptor.streamKind === "hls" ? attachHlsMedia : undefined}
            autoPlay={!preloadOnly}
            displayTransform={displayTransform}
            fitRequestToken={fitRequestToken}
            isFullscreen={isFullscreen}
            keyboardShortcutsDisabled={preloadOnly}
            key={descriptor.streamUrl}
            muted={muted}
            onEnded={onEnded}
            onError={() => {
              setStreamFailed(true);
              if (descriptor.embedUrl) setMode("embed");
            }}
            onFullscreen={onFullscreen}
            onMutedChange={onMutedChange}
            onPlaybackModeChange={onPlaybackModeChange}
            onPresentationReady={onPresentationReady}
            onRotate={onRotate}
            onRotateCounterClockwise={onRotateCounterClockwise}
            onSwipeNext={onSwipeNext}
            onSwipePrevious={onSwipePrevious}
            onUserActivity={onUserActivity}
            onVideoElement={(el) => {
              videoElRef.current = el;
            }}
            onVolumeChange={onVolumeChange}
            playbackHandleRef={playbackHandleRef}
            playbackMode={playbackMode}
            posterUrl={placeholderUrl ?? undefined}
            src={descriptor.streamUrl}
            volume={volume}
          />
        ) : embedTargetUrl && embedTrust?.reason === "prompt-required" && !embedAllowedOnce ? (
          <OnlineTrustPrompt
            externalActionLabel={t("online.openOriginalPage")}
            onOpenExternal={() => void (window as VideoSerpentWindow).serpent?.shell?.openExternalUrl?.(descriptor.url)}
            onOpenOnce={() => setEmbedAllowedOnce(true)}
            onTrustAndOpen={() => void handleTrustEmbedDomain(embedTargetUrl)}
            placeholderUrl={placeholderUrl}
            url={embedTargetUrl}
          />
        ) : canRenderEmbed && embedFrameSrc ? (
          createElement("webview", {
            key: `video-embed:${assetId}:${embedFrameSrc}:${embedReloadNonce}`,
            ref: (node: (HTMLElement & { reload?: () => void }) | null) => {
              setEmbedWebviewEl(node);
            },
            className: "online-webview-frame",
            partition: "persist:serpent-web",
            src: embedFrameSrc,
          })
        ) : canRenderEmbed && embedTargetUrl ? (
          <div className="preview-state" role="status">
            {placeholderUrl ? <img alt="" className="online-fallback-thumb" src={placeholderUrl} /> : null}
          </div>
        ) : (
          <div className="online-trust-card" role="status">
            {placeholderUrl ? <img alt="" className="online-fallback-thumb" src={placeholderUrl} /> : null}
            <div className="online-trust-header">
              <strong>{t("online.unavailableVideoTitle")}</strong>
            </div>
            <p className="online-trust-body">{t("online.unavailableVideoHint")}</p>
            <div className="online-trust-actions">
              <button
                className="secondary-button"
                onClick={() => void (window as VideoSerpentWindow).serpent?.shell?.openExternalUrl?.(descriptor.url)}
                type="button"
              >
                {t("online.openOriginalPage")}
              </button>
              <button
                className="primary-button"
                onClick={() => void handleRefresh()}
                type="button"
              >
                {t("online.refreshInfo")}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
