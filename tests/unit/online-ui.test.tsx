// @vitest-environment happy-dom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../../src/renderer/i18n";
import { OnlineLinkDialog } from "../../src/renderer/OnlineLinkDialog";
import { WebpageViewerSurface } from "../../src/renderer/WebpageViewerSurface";
import { OnlineVideoViewerSurface } from "../../src/renderer/OnlineVideoViewerSurface";
import type { SerpentLibraryApi } from "../../src/shared/library-api";
import {
  DEFAULT_NETWORK_SETTINGS_SNAPSHOT,
  type SerpentNetworkApi,
} from "../../src/shared/network-settings";

let container: HTMLDivElement | undefined;
let root: Root | undefined;

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  root = undefined;
  container?.remove();
  container = undefined;
  delete (window as { serpent?: unknown }).serpent;
});

function setInput(input: HTMLInputElement, value: string): void {
  const descriptor = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value");
  descriptor?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function mount(node: React.ReactNode): Promise<void> {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  return act(async () => {
    root!.render(<LocaleProvider initialPreference="zh-CN">{node}</LocaleProvider>);
  });
}

describe("online asset UI components", () => {
  it("validates URL and submits online link in OnlineLinkDialog", async () => {
    const onSubmit = vi.fn();
    await mount(
      <OnlineLinkDialog
        initialUrl=""
        onClose={() => undefined}
        onSubmit={onSubmit}
        open
      />,
    );

    const urlInput = container!.querySelector<HTMLInputElement>("#online-link-url")!;
    const rememberCheckbox = container!.querySelector<HTMLInputElement>("#online-link-remember")!;
    const tagsInput = container!.querySelector<HTMLInputElement>("#online-link-tags");
    const cancelBtn = container!.querySelector<HTMLButtonElement>(".dialog-actions .secondary-button")!;
    const submitBtn = container!.querySelector<HTMLButtonElement>(".dialog-actions .primary-button")!;
    const form = container!.querySelector("form")!;

    expect(tagsInput).toBeNull();
    expect(cancelBtn.textContent).toBe("取消");
    expect(submitBtn.textContent).toBe("添加到资源库");
    expect(rememberCheckbox.checked).toBe(false);

    await act(async () => {
      setInput(urlInput, "ftp://not-http");
    });
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(container!.querySelector('[role="alert"]')?.textContent).toContain("http://");

    await act(async () => {
      setInput(urlInput, "https://www.bilibili.com/video/BV1xx411c7mD");
      rememberCheckbox.click();
    });
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(onSubmit).toHaveBeenCalledWith({
      url: "https://www.bilibili.com/video/BV1xx411c7mD",
      remember: true,
    });
  });

  it("auto-fills resolved browser page title when opened with a bare URL", async () => {
    const resolveOnlineLinkPreview = vi.fn(async (url: string) => ({
      url,
      title: "专访青年数学家邓煜！_哔哩哔哩_bilibili",
      kind: "video" as const,
    }));
    const networkApi: SerpentNetworkApi = {
      get: async () => DEFAULT_NETWORK_SETTINGS_SNAPSHOT,
      saveProxy: async () => ({ ok: true, snapshot: DEFAULT_NETWORK_SETTINGS_SNAPSHOT }),
      testProxy: async () => ({
        ok: true,
        latencyMs: 12,
        statusCode: 204,
        resolvedProxySummary: "DIRECT",
      }),
      setAllowAnyWebpage: async () => ({ ok: true, snapshot: DEFAULT_NETWORK_SETTINGS_SNAPSHOT }),
      addTrustedDomain: async () => ({ ok: true, snapshot: DEFAULT_NETWORK_SETTINGS_SNAPSHOT }),
      removeTrustedDomain: async () => ({ ok: true, snapshot: DEFAULT_NETWORK_SETTINGS_SNAPSHOT }),
      resolveOnlineLinkPreview,
    };
    (window as { serpent?: unknown }).serpent = {
      network: networkApi,
    };

    const onSubmit = vi.fn();
    await mount(
      <OnlineLinkDialog
        initialTitle=""
        initialUrl="https://www.bilibili.com/video/BV1QhYhzMEPk/"
        onClose={() => undefined}
        onSubmit={onSubmit}
        open
      />,
    );

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(resolveOnlineLinkPreview).toHaveBeenCalledWith("https://www.bilibili.com/video/BV1QhYhzMEPk/");
    const titleInput = container!.querySelector<HTMLInputElement>("#online-link-title")!;
    expect(titleInput.value).toBe("专访青年数学家邓煜！_哔哩哔哩_bilibili");
  });

  it("enforces webpage domain trust prompt before mounting <webview>", async () => {
    const addTrustedDomain = vi.fn(async () => ({
      ok: true as const,
      snapshot: DEFAULT_NETWORK_SETTINGS_SNAPSHOT,
    }));
    const networkApi: SerpentNetworkApi = {
      get: async () => DEFAULT_NETWORK_SETTINGS_SNAPSHOT,
      saveProxy: async () => ({ ok: true, snapshot: DEFAULT_NETWORK_SETTINGS_SNAPSHOT }),
      testProxy: async () => ({
        ok: true,
        latencyMs: 12,
        statusCode: 204,
        resolvedProxySummary: "DIRECT",
      }),
      setAllowAnyWebpage: async () => ({ ok: true, snapshot: DEFAULT_NETWORK_SETTINGS_SNAPSHOT }),
      addTrustedDomain,
      removeTrustedDomain: async () => ({ ok: true, snapshot: DEFAULT_NETWORK_SETTINGS_SNAPSHOT }),
    };
    (window as { serpent?: unknown }).serpent = {
      network: networkApi,
      shell: { openExternalUrl: vi.fn(async () => undefined) },
    };

    const refreshOnlineAsset = vi.fn(async () => ({
      ok: true as const,
      value: {
        asset: {
          assetId: "asset-1",
          relativeFilePath: "Docs.serpentweb",
          displayName: "Docs.serpentweb",
        },
        descriptor: {
          version: 1 as const,
          kind: "webpage" as const,
          url: "https://untrusted.example.com/docs",
          title: "Docs",
          site: "untrusted.example.com",
          capturedAt: "2026-11-29T00:00:00Z",
        },
      },
    }));

    const api = {
      readOnlineAsset: vi.fn(async () => ({
        ok: true as const,
        value: {
          assetId: "asset-1",
          descriptor: {
            version: 1 as const,
            kind: "webpage" as const,
            url: "https://untrusted.example.com/docs",
            title: "Docs",
            site: "untrusted.example.com",
            capturedAt: "2026-11-29T00:00:00Z",
          },
          isFallbackThumbnail: true,
        },
      })),
      refreshOnlineAsset,
    } as unknown as SerpentLibraryApi;

    await mount(
      <WebpageViewerSurface
        api={api}
        assetId="asset-1"
        libraryId="lib-1"
      />,
    );

    // Toolbar exposes page reload button, not redundant cover refresh button
    expect(container!.querySelector('[aria-label="刷新页面"]')).not.toBeNull();
    expect(container!.querySelector('[aria-label="刷新信息与封面"]')).toBeNull();

    // Must not mount <webview> before confirmation
    expect(container!.querySelector("webview")).toBeNull();
    expect(container!.textContent).toContain("https://untrusted.example.com/docs");

    const trustBtn = container!.querySelector<HTMLButtonElement>(".online-trust-actions .primary-button")!;
    expect(trustBtn.textContent).toContain("信任此站点并打开");
    await act(async () => {
      trustBtn.click();
    });

    expect(addTrustedDomain).toHaveBeenCalledWith("example.com");
    const webview = container!.querySelector("webview")!;
    expect(webview.getAttribute("src")).toBe("https://untrusted.example.com/docs");
    expect(webview.getAttribute("partition")).toBe("persist:serpent-web");

    // Once allowed and loaded, default fallback thumbnail auto-refreshes once
    expect(refreshOnlineAsset).not.toHaveBeenCalled();
    await act(async () => {
      webview.dispatchEvent(new Event("did-stop-loading"));
    });
    expect(refreshOnlineAsset).toHaveBeenCalledWith({
      libraryId: "lib-1",
      assetId: "asset-1",
      refreshCover: true,
    });
  });

  it("syncs live CSR browser title and mutes/stops <webview> on unmount", async () => {
    const networkApi: SerpentNetworkApi = {
      get: async () => ({
        ...DEFAULT_NETWORK_SETTINGS_SNAPSHOT,
        webSecurity: { allowAnyWebpage: true, trustedDomains: [] },
      }),
      saveProxy: async () => ({ ok: true, snapshot: DEFAULT_NETWORK_SETTINGS_SNAPSHOT }),
      testProxy: async () => ({
        ok: true,
        latencyMs: 12,
        statusCode: 204,
        resolvedProxySummary: "DIRECT",
      }),
      setAllowAnyWebpage: async () => ({ ok: true, snapshot: DEFAULT_NETWORK_SETTINGS_SNAPSHOT }),
      addTrustedDomain: async () => ({ ok: true, snapshot: DEFAULT_NETWORK_SETTINGS_SNAPSHOT }),
      removeTrustedDomain: async () => ({ ok: true, snapshot: DEFAULT_NETWORK_SETTINGS_SNAPSHOT }),
    };
    (window as { serpent?: unknown }).serpent = {
      network: networkApi,
    };

    const updateOnlineAsset = vi.fn(async ({ title }: { title?: string }) => ({
      ok: true as const,
      value: {
        asset: {} as never,
        descriptor: {
          version: 1 as const,
          kind: "webpage" as const,
          url: "https://www.douyin.com/jingxuan?modal_id=7712737964660477224",
          title: title ?? "抖音精选",
          site: "douyin.com",
          capturedAt: "2026-11-29T00:00:00Z",
        },
      },
    }));

    const api = {
      readOnlineAsset: vi.fn(async () => ({
        ok: true as const,
        value: {
          assetId: "asset-dy",
          isFallbackThumbnail: false,
          descriptor: {
            version: 1 as const,
            kind: "webpage" as const,
            url: "https://www.douyin.com/jingxuan?modal_id=7712737964660477224",
            title: "抖音精选电脑版 - 抖音旗下优质视频平台",
            site: "douyin.com",
            capturedAt: "2026-11-29T00:00:00Z",
          },
        },
      })),
      updateOnlineAsset,
    } as unknown as SerpentLibraryApi;

    await mount(
      <WebpageViewerSurface
        api={api}
        assetId="asset-dy"
        libraryId="lib-1"
      />,
    );

    const webview = container!.querySelector("webview") as HTMLElement & {
      setAudioMuted?: (m: boolean) => void;
      stop?: () => void;
      loadURL?: (url: string) => void;
    };
    const setAudioMuted = vi.fn();
    const stop = vi.fn();
    const loadURL = vi.fn();
    webview.setAudioMuted = setAudioMuted;
    webview.stop = stop;
    webview.loadURL = loadURL;

    // Captcha titles must be ignored
    const captchaEvent = new Event("page-title-updated");
    Object.assign(captchaEvent, { title: "验证码中间页" });
    await act(async () => {
      webview.dispatchEvent(captchaEvent);
      await new Promise((resolve) => setTimeout(resolve, 500));
    });
    expect(updateOnlineAsset).not.toHaveBeenCalled();

    // Real CSR title updates descriptor via updateOnlineAsset
    const csrEvent = new Event("page-title-updated");
    Object.assign(csrEvent, { title: "奶龙落子无悔想赢也不怕输@暴暴龙Bombloong" });
    await act(async () => {
      webview.dispatchEvent(csrEvent);
      await new Promise((resolve) => setTimeout(resolve, 520));
    });
    expect(updateOnlineAsset).toHaveBeenCalledWith({
      libraryId: "lib-1",
      assetId: "asset-dy",
      title: "奶龙落子无悔想赢也不怕输@暴暴龙Bombloong",
    });

    // Unmounting stops and mutes webview immediately
    await act(async () => {
      root!.unmount();
    });
    expect(setAudioMuted).toHaveBeenCalledWith(true);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(loadURL).toHaveBeenCalledWith("about:blank");
  });

  it("renders direct online video controls with unified webpage-style top browser bar and no download action", async () => {
    const api = {
      readOnlineAsset: vi.fn(async () => ({
        ok: true as const,
        value: {
          assetId: "asset-v1",
          descriptor: {
            version: 1 as const,
            kind: "video" as const,
            url: "https://cdn.example.com/showcase.mp4",
            title: "Showcase",
            site: "cdn.example.com",
            streamUrl: "https://cdn.example.com/showcase.mp4",
            streamKind: "mp4" as const,
            capturedAt: "2026-11-29T00:00:00Z",
          },
        },
      })),
    } as unknown as SerpentLibraryApi;

    await mount(
      <OnlineVideoViewerSurface
        api={api}
        assetId="asset-v1"
        libraryId="lib-1"
        muted
        onFullscreen={() => undefined}
        onMutedChange={() => undefined}
        onVolumeChange={() => undefined}
        playbackMode="repeat-one"
        volume={0.8}
      />,
    );

    const videoEl = container!.querySelector("video");
    expect(videoEl?.getAttribute("src")).toBe("https://cdn.example.com/showcase.mp4");

    // No download button; exposes the same browser toolbar controls as webpage viewer
    expect(container!.textContent).not.toContain("下载到本地视频");
    expect(container!.querySelector('[aria-label="后退"]')).not.toBeNull();
    expect(container!.querySelector('[aria-label="前进"]')).not.toBeNull();
    expect(container!.querySelector('[aria-label="刷新页面"]')).not.toBeNull();
    expect(container!.querySelector('[aria-label="复制链接"]')).not.toBeNull();
    expect(container!.querySelector('[aria-label="在系统浏览器打开"]')).not.toBeNull();
    expect(container!.querySelector(".online-viewer-url-text")?.textContent).toBe(
      "https://cdn.example.com/showcase.mp4",
    );
  });

  it("wraps YouTube /embed/ inside loopback iframe host URL to avoid Error 152-4/153 and bot walls", async () => {
    const resolveEmbedFrameUrl = vi.fn(
      async (target: string) => `http://127.0.0.1:45678/embed?src=${encodeURIComponent(target)}`,
    );
    const networkApi: SerpentNetworkApi = {
      get: async () => ({
        ...DEFAULT_NETWORK_SETTINGS_SNAPSHOT,
        webSecurity: { allowAnyWebpage: false, trustedDomains: ["youtube.com"] },
      }),
      saveProxy: async () => ({ ok: true, snapshot: DEFAULT_NETWORK_SETTINGS_SNAPSHOT }),
      testProxy: async () => ({
        ok: true,
        latencyMs: 12,
        statusCode: 204,
        resolvedProxySummary: "DIRECT",
      }),
      setAllowAnyWebpage: async () => ({ ok: true, snapshot: DEFAULT_NETWORK_SETTINGS_SNAPSHOT }),
      addTrustedDomain: async () => ({ ok: true, snapshot: DEFAULT_NETWORK_SETTINGS_SNAPSHOT }),
      removeTrustedDomain: async () => ({ ok: true, snapshot: DEFAULT_NETWORK_SETTINGS_SNAPSHOT }),
      resolveEmbedFrameUrl,
    };
    (window as { serpent?: unknown }).serpent = {
      network: networkApi,
    };

    const api = {
      readOnlineAsset: vi.fn(async () => ({
        ok: true as const,
        value: {
          assetId: "asset-yt",
          descriptor: {
            version: 1 as const,
            kind: "video" as const,
            url: "https://www.youtube.com/watch?v=RI7G8LydRn8",
            title: "Giant DIY 600 Gallon Jungle Vivarium - YouTube",
            site: "youtube.com",
            provider: "youtube" as const,
            embedUrl: "https://www.youtube.com/embed/RI7G8LydRn8?autoplay=0&rel=0",
            capturedAt: "2026-11-29T00:00:00Z",
          },
        },
      })),
    } as unknown as SerpentLibraryApi;

    await mount(
      <OnlineVideoViewerSurface
        api={api}
        assetId="asset-yt"
        libraryId="lib-1"
        muted
        onFullscreen={() => undefined}
        onMutedChange={() => undefined}
        onVolumeChange={() => undefined}
        playbackMode="repeat-one"
        volume={0.8}
      />,
    );

    expect(resolveEmbedFrameUrl).toHaveBeenCalledWith(
      "https://www.youtube.com/embed/RI7G8LydRn8?autoplay=0&rel=0",
    );
    const webview = container!.querySelector("webview");
    expect(webview?.getAttribute("src")).toBe(
      "http://127.0.0.1:45678/embed?src=https%3A%2F%2Fwww.youtube.com%2Fembed%2FRI7G8LydRn8%3Fautoplay%3D0%26rel%3D0",
    );
  });

  it("auto-refreshes previously saved Bilibili video lacking streamUrl and fallback cover on open", async () => {
    const refreshOnlineAsset = vi.fn(async () => ({
      ok: true as const,
      value: {
        asset: {} as never,
        descriptor: {
          version: 1 as const,
          kind: "video" as const,
          url: "https://www.bilibili.com/video/BV1KkhD6vEdh/",
          title: "Recovered Bilibili Video",
          site: "bilibili.com",
          provider: "bilibili" as const,
          coverUrl: "https://i1.hdslb.com/bfs/archive/cover.jpg",
          streamUrl: "https://upos.bilivideo.com/recovered.mp4",
          streamKind: "mp4" as const,
          embedUrl: "https://player.bilibili.com/player.html?bvid=BV1KkhD6vEdh&cid=123&high_quality=1&autoplay=0",
          capturedAt: "2026-11-29T00:00:00Z",
        },
      },
    }));

    const api = {
      readOnlineAsset: vi.fn(async () => ({
        ok: true as const,
        value: {
          assetId: "asset-bili-broken",
          isFallbackThumbnail: true,
          descriptor: {
            version: 1 as const,
            kind: "video" as const,
            url: "https://www.bilibili.com/video/BV1KkhD6vEdh/",
            title: "Broken Bilibili Video",
            site: "bilibili.com",
            provider: "bilibili" as const,
            embedUrl: "https://player.bilibili.com/player.html?bvid=BV1KkhD6vEdh&high_quality=1&autoplay=0",
            capturedAt: "2026-11-29T00:00:00Z",
          },
        },
      })),
      refreshOnlineAsset,
    } as unknown as SerpentLibraryApi;

    await mount(
      <OnlineVideoViewerSurface
        api={api}
        assetId="asset-bili-broken"
        libraryId="lib-1"
        muted
        onFullscreen={() => undefined}
        onMutedChange={() => undefined}
        onVolumeChange={() => undefined}
        playbackMode="repeat-one"
        volume={0.8}
      />,
    );

    expect(refreshOnlineAsset).toHaveBeenCalledWith({
      libraryId: "lib-1",
      assetId: "asset-bili-broken",
      refreshCover: true,
    });
    const video = container!.querySelector("video");
    expect(video?.getAttribute("src")).toBe("https://upos.bilivideo.com/recovered.mp4");
  });

  it("renders a screenshot-as-cover button on the top-right toolbar with hover tip and saves webpage cover", async () => {
    const networkApi: SerpentNetworkApi = {
      get: async () => ({
        ...DEFAULT_NETWORK_SETTINGS_SNAPSHOT,
        webSecurity: {
          ...DEFAULT_NETWORK_SETTINGS_SNAPSHOT.webSecurity,
          allowAnyWebpage: true,
        },
      }),
      saveProxy: async () => ({ ok: true, snapshot: DEFAULT_NETWORK_SETTINGS_SNAPSHOT }),
      testProxy: async () => ({
        ok: true,
        latencyMs: 12,
        statusCode: 204,
        resolvedProxySummary: "DIRECT",
      }),
      setAllowAnyWebpage: async () => ({ ok: true, snapshot: DEFAULT_NETWORK_SETTINGS_SNAPSHOT }),
      addTrustedDomain: async () => ({ ok: true, snapshot: DEFAULT_NETWORK_SETTINGS_SNAPSHOT }),
      removeTrustedDomain: async () => ({ ok: true, snapshot: DEFAULT_NETWORK_SETTINGS_SNAPSHOT }),
    };
    (window as { serpent?: unknown }).serpent = {
      network: networkApi,
      shell: { openExternalUrl: vi.fn(async () => undefined) },
    };

    const setOnlineAssetCover = vi.fn(async () => ({
      ok: true as const,
      value: {
        asset: { assetId: "asset-web-cover" } as never,
        artifactId: "art-cover-1",
      },
    }));
    const onCoverUpdated = vi.fn();
    const onInfoNotice = vi.fn();

    const api = {
      readOnlineAsset: vi.fn(async () => ({
        ok: true as const,
        value: {
          assetId: "asset-web-cover",
          descriptor: {
            version: 1 as const,
            kind: "webpage" as const,
            url: "https://example.com/reference",
            title: "Reference Page",
            site: "example.com",
            capturedAt: "2026-11-29T00:00:00Z",
          },
        },
      })),
      setOnlineAssetCover,
    } as unknown as SerpentLibraryApi;

    await mount(
      <WebpageViewerSurface
        api={api}
        assetId="asset-web-cover"
        libraryId="lib-1"
        onCoverUpdated={onCoverUpdated}
        onInfoNotice={onInfoNotice}
      />,
    );

    const captureBtn = container!.querySelector<HTMLButtonElement>(
      'button[data-hover-tip="截图作为网页封面"]',
    );
    expect(captureBtn).not.toBeNull();
    expect(captureBtn!.disabled).toBe(false);

    const webview = container!.querySelector<
      HTMLElement & {
        capturePage?: () => Promise<{ isEmpty: () => boolean; toDataURL: () => string }>;
      }
    >("webview")!;
    webview.capturePage = vi.fn(async () => ({
      isEmpty: () => false,
      toDataURL: () => "data:image/png;base64,iVBORw0KGgo=",
    }));

    await act(async () => {
      captureBtn!.click();
    });

    expect(setOnlineAssetCover).toHaveBeenCalledWith({
      libraryId: "lib-1",
      assetId: "asset-web-cover",
      imageBase64: "data:image/png;base64,iVBORw0KGgo=",
    });
    expect(onCoverUpdated).toHaveBeenCalledWith({ assetId: "asset-web-cover" });
    expect(onInfoNotice).toHaveBeenCalledWith("已将当前页面截图设为网页封面。");
  });
});
