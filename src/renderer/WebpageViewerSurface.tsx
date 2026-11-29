import {
  createElement,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import type { AssetSummary } from "../shared/asset-types";
import type { SerpentLibraryApi } from "../shared/library-api";
import {
  DEFAULT_NETWORK_SETTINGS_SNAPSHOT,
  evaluateWebpageTrust,
  toTrustedRootDomain,
  type NetworkSettingsSnapshot,
} from "../shared/network-settings";
import {
  isUnusableOnlinePageTitle,
  validateOnlineHttpUrl,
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
import type { SerpentNetworkApi } from "../shared/network-settings";

function encodePngBytesToDataUrl(bytes: Uint8Array): string | undefined {
  if (bytes.byteLength === 0) return undefined;
  let binary = "";
  for (let i = 0; i < bytes.byteLength; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return `data:image/png;base64,${btoa(binary)}`;
}

type WebpageSerpentWindow = Window & {
  serpent?: {
    network?: SerpentNetworkApi;
    shell?: { openExternalUrl?: (url: string) => Promise<void> };
  };
};

export interface WebpageViewerSurfaceProps {
  api: SerpentLibraryApi;
  assetId: string;
  libraryId: string;
  isFullscreen?: boolean;
  preloadOnly?: boolean;
  placeholderUrl?: string | null;
  onFullscreen?: () => void;
  onCoverUpdated?: (asset: AssetSummary) => void;
  onInfoNotice?: (message: string) => void;
  onOpenNetworkSettings?: () => void;
  onPresentationReady?: () => void;
}

export function WebpageViewerSurface({
  api,
  assetId,
  libraryId,
  isFullscreen = false,
  preloadOnly = false,
  placeholderUrl,
  onFullscreen,
  onCoverUpdated,
  onInfoNotice,
  onOpenNetworkSettings,
  onPresentationReady,
}: WebpageViewerSurfaceProps) {
  const t = useT();
  const [webviewEl, setWebviewEl] = useState<ElectronWebviewLifecycleHandle | null>(null);
  const [descriptor, setDescriptor] = useState<OnlineAssetDescriptor | null>(null);
  const [networkSnapshot, setNetworkSnapshot] = useState<NetworkSettingsSnapshot>(
    DEFAULT_NETWORK_SETTINGS_SNAPSHOT,
  );
  const [loaded, setLoaded] = useState(false);
  const [onceAllowed, setOnceAllowed] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [capturingCover, setCapturingCover] = useState(false);
  const [currentUrl, setCurrentUrl] = useState("");
  const [canBack, setCanBack] = useState(false);
  const [canForward, setCanForward] = useState(false);
  const [isFallbackThumbnail, setIsFallbackThumbnail] = useState(false);
  const autoRefreshedCoverRef = useRef(false);
  const lastSyncedTitleRef = useRef<string | null>(null);
  const descriptorRef = useRef<OnlineAssetDescriptor | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    descriptorRef.current = descriptor;
  }, [descriptor]);

  useEffect(() => {
    autoRefreshedCoverRef.current = false;
    lastSyncedTitleRef.current = null;
    let cancelled = false;
    const run = async () => {
      const serpent = (window as WebpageSerpentWindow).serpent;
      const [readRes, policyRes] = await Promise.all([
        api.readOnlineAsset({ libraryId, assetId }),
        serpent?.network?.get?.().catch(() => DEFAULT_NETWORK_SETTINGS_SNAPSHOT)
          ?? Promise.resolve(DEFAULT_NETWORK_SETTINGS_SNAPSHOT),
      ]);
      if (cancelled) return;
      if (readRes.ok) {
        setDescriptor(readRes.value.descriptor);
        lastSyncedTitleRef.current = readRes.value.descriptor.title;
        setCurrentUrl(readRes.value.descriptor.url);
        setIsFallbackThumbnail(Boolean(readRes.value.isFallbackThumbnail));
      }
      setNetworkSnapshot(policyRes);
      setOnceAllowed(false);
      setLoadFailed(false);
      setLoaded(true);
      onPresentationReady?.();
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [api, assetId, libraryId, onPresentationReady]);

  const trustDecision = descriptor
    ? evaluateWebpageTrust(descriptor.url, networkSnapshot.webSecurity)
    : null;
  const canRenderWebview = Boolean(
    !preloadOnly
    && descriptor
    && trustDecision
    && (trustDecision.allowed || (trustDecision.reason === "prompt-required" && onceAllowed)),
  );

  useLayoutEffect(() => {
    const node = webviewEl;
    return () => {
      silenceElectronWebview(node);
    };
  }, [webviewEl]);

  useEffect(() => {
    if (!webviewEl || !canRenderWebview) return;
    let titleSyncTimer: number | null = null;
    let disposed = false;

    const syncLiveBrowserTitle = (rawCandidate?: string) => {
      const currentDesc = descriptorRef.current;
      if (!currentDesc || typeof api.updateOnlineAsset !== "function") return;
      const candidate = (rawCandidate ?? webviewEl.getTitle?.() ?? "")
        .replace(/\s+/gu, " ")
        .trim()
        .slice(0, 255);
      if (
        !candidate
        || candidate === "about:blank"
        || validateOnlineHttpUrl(candidate) !== null
        || isUnusableOnlinePageTitle(candidate)
      ) {
        return;
      }
      let activeNavUrl = currentDesc.url;
      try {
        activeNavUrl = webviewEl.getURL?.() || activeNavUrl;
      } catch {
        // Ignore unready getURL calls
      }
      if (activeNavUrl === "about:blank") return;
      const originalRoot = toTrustedRootDomain(currentDesc.url);
      const activeRoot = toTrustedRootDomain(activeNavUrl);
      const equivalentRoot = (root: string | null): string | null => {
        if (!root) return null;
        if (root === "twitter.com") return "x.com";
        if (root === "weibo.cn") return "weibo.com";
        if (root === "b23.tv") return "bilibili.com";
        if (root === "xhslink.com") return "xiaohongshu.com";
        if (root === "pin.it") return "pinterest.com";
        if (root === "dai.ly") return "dailymotion.com";
        return root;
      };
      if (originalRoot && activeRoot && equivalentRoot(originalRoot) !== equivalentRoot(activeRoot)) {
        return;
      }
      if (candidate === lastSyncedTitleRef.current || candidate === currentDesc.title) return;

      if (titleSyncTimer !== null) {
        window.clearTimeout(titleSyncTimer);
      }
      titleSyncTimer = window.setTimeout(() => {
        if (disposed) return;
        lastSyncedTitleRef.current = candidate;
        void api.updateOnlineAsset({
          libraryId,
          assetId,
          title: candidate,
        }).then((res) => {
          if (!disposed && res.ok) {
            setDescriptor(res.value.descriptor);
          }
        }).catch(() => undefined);
      }, 450);
    };

    const syncNav = () => {
      try {
        setCanBack(Boolean(webviewEl.canGoBack?.()));
        setCanForward(Boolean(webviewEl.canGoForward?.()));
      } catch {
        // Ignore unready webview calls
      }
    };
    const handleStartLoading = () => {
      setIsLoading(true);
      setLoadFailed(false);
    };
    const handleStopLoading = () => {
      setIsLoading(false);
      syncNav();
      syncLiveBrowserTitle();
      if (isFallbackThumbnail && !autoRefreshedCoverRef.current && api.refreshOnlineAsset) {
        autoRefreshedCoverRef.current = true;
        void api.refreshOnlineAsset({ libraryId, assetId, refreshCover: true }).then((res) => {
          if (!disposed && res.ok) {
            setDescriptor(res.value.descriptor);
            setIsFallbackThumbnail(false);
          }
        }).catch(() => undefined);
      }
    };
    const handleTitleUpdated = (event: Event) => {
      const nextTitle = (event as unknown as { title?: string }).title;
      if (nextTitle) syncLiveBrowserTitle(nextTitle);
    };
    const handleFailLoad = (event: Event) => {
      const errorCode = (event as unknown as { errorCode?: number }).errorCode;
      if (errorCode === -3) return;
      setIsLoading(false);
      setLoadFailed(true);
    };
    const handleNavigate = (event: Event) => {
      const nextUrl = (event as unknown as { url?: string }).url;
      if (nextUrl) setCurrentUrl(nextUrl);
      syncNav();
    };
    webviewEl.addEventListener("did-start-loading", handleStartLoading);
    webviewEl.addEventListener("did-stop-loading", handleStopLoading);
    webviewEl.addEventListener("page-title-updated", handleTitleUpdated);
    webviewEl.addEventListener("did-fail-load", handleFailLoad);
    webviewEl.addEventListener("did-navigate", handleNavigate);
    webviewEl.addEventListener("did-navigate-in-page", handleNavigate);
    return () => {
      disposed = true;
      if (titleSyncTimer !== null) {
        window.clearTimeout(titleSyncTimer);
      }
      webviewEl.removeEventListener("did-start-loading", handleStartLoading);
      webviewEl.removeEventListener("did-stop-loading", handleStopLoading);
      webviewEl.removeEventListener("page-title-updated", handleTitleUpdated);
      webviewEl.removeEventListener("did-fail-load", handleFailLoad);
      webviewEl.removeEventListener("did-navigate", handleNavigate);
      webviewEl.removeEventListener("did-navigate-in-page", handleNavigate);
    };
  }, [api, assetId, canRenderWebview, isFallbackThumbnail, libraryId, reloadNonce, webviewEl]);

  const handleTrustDomain = async () => {
    if (!trustDecision || trustDecision.reason !== "prompt-required") return;
    const trustedDomain = toTrustedRootDomain(trustDecision.domain) ?? trustDecision.domain;
    const apiNet = (window as WebpageSerpentWindow).serpent?.network;
    if (apiNet) {
      const res = await apiNet.addTrustedDomain(trustedDomain);
      if (res.ok) {
        setNetworkSnapshot((prev) => ({
          ...prev,
          webSecurity: {
            ...prev.webSecurity,
            trustedDomains: prev.webSecurity.trustedDomains.includes(trustedDomain)
              ? prev.webSecurity.trustedDomains
              : [...prev.webSecurity.trustedDomains, trustedDomain],
          },
        }));
        onInfoNotice?.(t("online.trustSiteAdded", { domain: trustedDomain }));
        return;
      }
    }
    setOnceAllowed(true);
  };

  const handleReloadPage = () => {
    setLoadFailed(false);
    if (loadFailed || !webviewEl?.reload) {
      setReloadNonce((n) => n + 1);
      return;
    }
    webviewEl.reload();
  };

  const handleOpenExternal = () => {
    const targetUrl = currentUrl || descriptor?.url;
    if (!targetUrl) return;
    void (window as WebpageSerpentWindow).serpent?.shell?.openExternalUrl?.(targetUrl);
  };

  const handleCopyUrl = () => {
    const targetUrl = currentUrl || descriptor?.url;
    if (!targetUrl) return;
    void navigator.clipboard?.writeText(targetUrl);
    onInfoNotice?.(t("online.linkCopied"));
  };

  const handleCaptureCover = async () => {
    if (capturingCover || !webviewEl || !canRenderWebview || loadFailed) return;
    if (typeof api.setOnlineAssetCover !== "function") {
      onInfoNotice?.(t("online.webpageCoverCaptureFailed"));
      return;
    }
    setCapturingCover(true);
    try {
      let imageBase64: string | undefined;
      if (typeof webviewEl.capturePage === "function") {
        const captured = await webviewEl.capturePage();
        if (captured && !captured.isEmpty?.()) {
          const dataUrl = captured.toDataURL?.();
          if (dataUrl && dataUrl.startsWith("data:image/")) {
            imageBase64 = dataUrl;
          } else if (typeof captured.toPNG === "function") {
            imageBase64 = encodePngBytesToDataUrl(captured.toPNG());
          }
        }
      }
      const webContentsId = !imageBase64 && typeof webviewEl.getWebContentsId === "function"
        ? webviewEl.getWebContentsId()
        : undefined;
      if (!imageBase64 && (!webContentsId || webContentsId <= 0)) {
        onInfoNotice?.(t("online.webpageCoverCaptureFailed"));
        return;
      }
      const res = await api.setOnlineAssetCover({
        libraryId,
        assetId,
        ...(imageBase64 ? { imageBase64 } : { webContentsId }),
      });
      if (res.ok) {
        setIsFallbackThumbnail(false);
        onCoverUpdated?.(res.value.asset);
        onInfoNotice?.(t("online.webpageCoverSaved"));
      } else {
        onInfoNotice?.(t("online.webpageCoverCaptureFailed"));
      }
    } catch {
      onInfoNotice?.(t("online.webpageCoverCaptureFailed"));
    } finally {
      setCapturingCover(false);
    }
  };

  if (!loaded || !descriptor) {
    return (
      <div className="preview-state" role="status">
        {placeholderUrl ? (
          <img alt="" className="online-fallback-thumb" src={placeholderUrl} />
        ) : null}
        <span>{t("preview.loading")}</span>
      </div>
    );
  }

  return (
    <div className="online-viewer-shell">
      <OnlineViewerToolbar
        canBack={canBack}
        canForward={canForward}
        canNavigate={canRenderWebview}
        canReload={canRenderWebview}
        extraActions={
          <button
            className="online-toolbar-btn"
            disabled={!canRenderWebview || loadFailed || capturingCover}
            onClick={() => void handleCaptureCover()}
            type="button"
            {...iconActionAttrs(
              capturingCover
                ? t("online.capturingWebpageCover")
                : t("online.captureWebpageCover"),
            )}
          >
            <Icon name="camera" size={14} />
          </button>
        }
        iconName="globe"
        isFullscreen={isFullscreen}
        isLoading={isLoading}
        onBack={() => webviewEl?.goBack?.()}
        onCopyUrl={handleCopyUrl}
        onForward={() => webviewEl?.goForward?.()}
        onOpenExternal={handleOpenExternal}
        onReload={handleReloadPage}
        onToggleFullscreen={onFullscreen}
        urlText={currentUrl || descriptor.url}
        urlTooltip={currentUrl || descriptor.url}
      />

      <div className="online-viewer-stage">
        {trustDecision && !trustDecision.allowed && trustDecision.reason !== "prompt-required" ? (
          <div className="preview-state is-error" role="alert">
            <strong>{t("online.urlInvalid")}</strong>
            <p className="online-viewer-full-url">{descriptor.url}</p>
          </div>
        ) : trustDecision?.reason === "prompt-required" && !onceAllowed ? (
          <OnlineTrustPrompt
            onOpenExternal={handleOpenExternal}
            onOpenOnce={() => setOnceAllowed(true)}
            onTrustAndOpen={() => void handleTrustDomain()}
            placeholderUrl={placeholderUrl}
            url={descriptor.url}
          />
        ) : loadFailed ? (
          <div className="online-trust-card" role="status">
            {placeholderUrl ? (
              <img alt="" className="online-fallback-thumb" src={placeholderUrl} />
            ) : null}
            <div className="online-trust-header">
              <strong>{descriptor.title || t("online.loadFailedTitle")}</strong>
            </div>
            <p className="online-trust-body">{t("online.loadFailedHint")}</p>
            <div className="online-viewer-full-url">{descriptor.url}</div>
            <div className="online-trust-actions">
              <button
                className="secondary-button"
                onClick={handleOpenExternal}
                type="button"
              >
                {t("online.openInSystemBrowser")}
              </button>
              {onOpenNetworkSettings ? (
                <button
                  className="secondary-button"
                  onClick={onOpenNetworkSettings}
                  type="button"
                >
                  {t("online.openNetworkSettings")}
                </button>
              ) : null}
              <button
                className="primary-button"
                onClick={() => {
                  setLoadFailed(false);
                  setReloadNonce((n) => n + 1);
                }}
                type="button"
              >
                {t("online.retryLoad")}
              </button>
            </div>
          </div>
        ) : canRenderWebview ? (
          createElement("webview", {
            key: `${assetId}:${reloadNonce}`,
            ref: (node: ElectronWebviewLifecycleHandle | null) => setWebviewEl(node),
            className: "online-webview-frame",
            partition: "persist:serpent-web",
            src: descriptor.url,
          })
        ) : null}
      </div>
    </div>
  );
}
