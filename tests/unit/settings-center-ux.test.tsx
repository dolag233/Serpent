// @vitest-environment happy-dom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { act, createElement, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { preflightOpenRemoteLibraryDestination } from "../../src/main/library-request/sync";
import { AiConfigDialog } from "../../src/renderer/AiConfigDialog";
import { AppSettingsDialog } from "../../src/renderer/AppSettingsDialog";
import { AppSettingsNavigation } from "../../src/renderer/AppSettingsNavigation";
import { AppSettingsShortcutsPage } from "../../src/renderer/AppSettingsShortcutsPage";
import { LibrarySettingsDialog } from "../../src/renderer/LibrarySettingsDialog";
import { NetworkSettingsPage } from "../../src/renderer/NetworkSettingsPage";
import { OpenSyncLibraryDialog } from "../../src/renderer/OpenSyncLibraryDialog";
import { SyncSettingsPage } from "../../src/renderer/SyncSettingsPage";
import { DEFAULT_AI_UI_PREFERENCES } from "../../src/renderer/ai-ui-preferences";
import { DEFAULT_CANVAS_PREFERENCES } from "../../src/renderer/canvas-preferences";
import { LocaleProvider } from "../../src/renderer/i18n";
import { ShortcutProvider } from "../../src/renderer/shortcut-provider";
import {
  DEFAULT_AI_ANALYSIS_SETTINGS,
  toWireAiAnalysisSettings,
} from "../../src/shared/ai-analysis-settings";
import {
  DEFAULT_NETWORK_SETTINGS_SNAPSHOT,
  type NetworkSettingsSnapshot,
  type SerpentNetworkApi,
} from "../../src/shared/network-settings";
import type { RendererLibrarySummary, SyncProgressEvent } from "../../src/shared/protocol/responses";

let container: HTMLDivElement | undefined;
let root: Root | undefined;

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  root = undefined;
  container?.remove();
  container = undefined;
});

function setNativeInputValue(
  element: HTMLInputElement | HTMLTextAreaElement,
  value: string,
): void {
  const proto =
    element instanceof HTMLTextAreaElement
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
  descriptor?.set?.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

async function renderNode(node: React.ReactNode, locale: "zh-CN" | "en" = "zh-CN") {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <LocaleProvider initialPreference={locale}>
        {node}
      </LocaleProvider>,
    );
  });
  await act(async () => {
    await Promise.resolve();
  });
}

describe("Settings Center 6 UX improvements", () => {
  it("Req 1: guards unsaved edits in AppSettingsDialog on tab switch and close", async () => {
    const onClose = vi.fn();
    function Harness() {
      const [category, setCategory] = useState<"sync" | "general">("sync");
      return (
        <AppSettingsDialog
          activeCategory={category}
          aiConfigPanel={null}
          aiUiPrefs={DEFAULT_AI_UI_PREFERENCES}
          audioPreviewPrefersCover={false}
          autoDetectImageSequences={false}
          bakeImageRotation={false}
          canvasPrefs={DEFAULT_CANVAS_PREFERENCES}
          imageSequenceDetectionEnabled={true}
          navArrowsOnApproach={false}
          onActiveCategoryChange={(next) => setCategory(next as "sync" | "general")}
          onAudioPreviewPrefersCoverChange={vi.fn()}
          onBakeImageRotationChange={vi.fn()}
          onClose={onClose}
          onSetCaptionAlign={vi.fn()}
          onSetViewMode={vi.fn()}
          onToggleAutoDetectImageSequences={vi.fn()}
          onToggleField={vi.fn()}
          onToggleHoverAudioPlay={vi.fn()}
          onToggleHoverVideoSound={vi.fn()}
          onToggleGifAutoPlay={vi.fn()}
          onToggleOpenAssetInNewTab={vi.fn()}
          onToggleImageSequenceDetection={vi.fn()}
          onToggleNavArrowsOnApproach={vi.fn()}
          onToggleShowAiBadges={vi.fn()}
          onToggleShowMissingLinkedFiles={vi.fn()}
          onToggleVideoTransportOnApproach={vi.fn()}
          open={true}
          showMissingLinkedFiles={false}
          syncServerCallbacks={{
            syncListServers: async () => ({ ok: true, value: [] }),
            syncSaveServer: vi.fn(),
            syncDeleteServer: vi.fn(),
            syncProbe: vi.fn(),
          }}
          videoTransportOnApproach={false}
        />
      );
    }

    await renderNode(<Harness />);
    const urlInput = container!.querySelector<HTMLInputElement>('input[aria-label="WebDAV 地址"]')!;
    await act(async () => {
      setNativeInputValue(urlInput, "https://nas.local/dav/");
    });

    // Attempt to switch tab -> prompts unsaved-changes confirmation
    const generalTab = container!.querySelector<HTMLButtonElement>("#app-settings-tab-general")!;
    await act(async () => {
      generalTab.click();
    });
    expect(document.body.textContent).toContain("放弃未保存的更改？");

    // Keep editing -> stays on Sync tab
    const keepBtn = Array.from(document.body.querySelectorAll("button"))
      .find((b) => b.textContent === "继续编辑")!;
    await act(async () => {
      keepBtn.click();
    });
    expect(container!.querySelector('input[aria-label="WebDAV 地址"]')).not.toBeNull();

    // Attempt to close -> prompts again, then discard closes
    const closeBtn = container!.querySelector<HTMLButtonElement>(".dialog-close")!;
    await act(async () => {
      closeBtn.click();
    });
    expect(onClose).not.toHaveBeenCalled();
    const discardBtn = Array.from(document.body.querySelectorAll("button"))
      .find((b) => b.textContent === "放弃更改")!;
    await act(async () => {
      discardBtn.click();
    });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("Req 1: guards unsaved edits in LibrarySettingsDialog general/ignore forms", async () => {
    const onClose = vi.fn();
    const library = {
      libraryId: "lib-1",
      displayName: "My Library",
      displayPath: "/tmp/lib",
    } as RendererLibrarySummary;

    await renderNode(
      <LibrarySettingsDialog
        aiCallbacks={{} as never}
        embeddingCallbacks={{} as never}
        embeddingIndex={null}
        gitignoreContent="*.tmp"
        library={library}
        onClose={onClose}
        onOpenGlobalAiSettings={vi.fn()}
        onPreviewGitignore={vi.fn(async () => null)}
        onSaveGitignore={vi.fn()}
        onSaveName={vi.fn()}
        open={true}
        syncCallbacks={{
          syncListServers: async () => ({ ok: true, value: [] }),
          syncGetBinding: async () => ({ ok: true, value: null }),
          syncProbe: vi.fn(),
          syncPreview: vi.fn(),
          syncRun: vi.fn(),
          syncSaveBinding: vi.fn(),
        }}
        syncProgress={null}
      />,
    );

    const nameInput = container!.querySelector<HTMLInputElement>(".library-settings-name-row input")!;
    await act(async () => {
      setNativeInputValue(nameInput, "Renamed Library");
    });

    const ignoreTab = container!.querySelector<HTMLButtonElement>("#library-settings-tab-ignore")!;
    await act(async () => {
      ignoreTab.click();
    });
    expect(document.body.textContent).toContain("放弃未保存的更改？");

    const discardBtn = Array.from(document.body.querySelectorAll("button"))
      .find((b) => b.textContent === "放弃更改")!;
    await act(async () => {
      discardBtn.click();
    });
    expect(container!.querySelector(".library-settings-gitignore-editor")).not.toBeNull();
  });

  it("Req 2: OpenSyncLibraryDialog jumps to sync settings when unconfigured, warns on preflight, and supports progress + cancel", async () => {
    // 2a. Preflight helper checks non-empty folder and low disk space
    const preflight = await preflightOpenRemoteLibraryDestination({
      selectedParentPath: "/tmp/dest",
      displayName: "Shared",
      estimatedBytes: 500 * 1024 * 1024,
      probeFreeBytes: async () => 100 * 1024 * 1024,
      readDirectoryEntries: async (dir) => (dir === "/tmp/dest" ? ["existing.txt"] : []),
    });
    expect(preflight.targetNonEmpty).toBe(true);
    expect(preflight.existingEntryCount).toBe(1);
    expect(preflight.insufficientSpace).toBe(true);

    // 2b. Empty server state shows 「前往同步设置」 button
    const onOpenSyncSettings = vi.fn();
    await renderNode(
      <OpenSyncLibraryDialog
        callbacks={{
          syncListServers: async () => ({ ok: true, value: [] }),
          syncListRemoteLibraries: vi.fn(),
          syncOpenRemoteLibrary: vi.fn(),
        }}
        onClose={vi.fn()}
        onOpenSyncSettings={onOpenSyncSettings}
        onOpened={vi.fn()}
        open={true}
      />,
    );
    const jumpBtn = Array.from(container!.querySelectorAll("button"))
      .find((b) => b.textContent === "前往同步设置");
    expect(jumpBtn).toBeDefined();
    await act(async () => {
      jumpBtn!.click();
    });
    expect(onOpenSyncSettings).toHaveBeenCalledOnce();
    await act(async () => {
      root?.unmount();
    });

    // 2c. Preflight warning + progress bar + cancel button during pull
    let resolvePull!: (value: { ok: false; message: string }) => void;
    const syncCancelOpenRemoteLibrary = vi.fn(async () => ({ ok: true as const }));
    const syncOpenRemoteLibrary = vi.fn(
      () => new Promise<{ ok: false; message: string }>((resolve) => { resolvePull = resolve; }),
    );
    const progress: SyncProgressEvent = {
      type: "sync.progress",
      libraryId: "remote-1",
      phase: "run",
      filesDone: 3,
      filesTotal: 10,
      bytesDone: 3072,
      bytesTotal: 10240,
    };

    await renderNode(
      <OpenSyncLibraryDialog
        callbacks={{
          syncListServers: async () => ({
            ok: true,
            value: [{ id: "srv-1", baseUrl: "https://nas.local/dav", hasPassword: true, allowInsecureTls: false }],
          }),
          syncListRemoteLibraries: async () => ({
            ok: true,
            value: [{
              libraryId: "remote-1",
              displayName: "Design Assets",
              directoryName: "Design Assets",
              fileCount: 10,
              totalBytes: 10240,
            }],
          }),
          syncPreflightOpenRemoteLibrary: async () => ({
            ok: true,
            value: {
              canceled: false,
              selectedParentPath: "/tmp/dest",
              targetNonEmpty: true,
              existingEntryCount: 2,
              freeBytes: 1024,
              requiredBytes: 64 * 1024 * 1024,
              insufficientSpace: true,
            },
          }),
          syncOpenRemoteLibrary,
          syncCancelOpenRemoteLibrary,
        }}
        onClose={vi.fn()}
        onOpened={vi.fn()}
        open={true}
        syncProgress={progress}
      />,
    );

    const listBtn = Array.from(container!.querySelectorAll("button"))
      .find((b) => b.textContent === "列出服务器上的库")!;
    await act(async () => {
      listBtn.click();
    });

    const openLibBtn = container!.querySelector<HTMLButtonElement>(".create-dialog-recent-open")!;
    await act(async () => {
      openLibBtn.click();
    });

    expect(container!.textContent).toContain("所选目标文件夹非空");
    expect(container!.textContent).toContain("目标磁盘可用空间可能不足");
    expect(syncOpenRemoteLibrary).not.toHaveBeenCalled();

    const continueBtn = Array.from(container!.querySelectorAll("button"))
      .find((b) => b.textContent === "仍要继续")!;
    await act(async () => {
      continueBtn.click();
    });

    expect(syncOpenRemoteLibrary).toHaveBeenCalledWith(
      expect.objectContaining({ selectedParentPath: "/tmp/dest" }),
    );
    expect(container!.querySelector('[role="progressbar"]')).not.toBeNull();
    expect(container!.textContent).toContain("3/10");

    const cancelPullBtn = Array.from(container!.querySelectorAll("button"))
      .find((b) => b.textContent === "取消")!;
    await act(async () => {
      cancelPullBtn.click();
    });
    expect(syncCancelOpenRemoteLibrary).toHaveBeenCalledWith({ libraryId: "remote-1" });

    await act(async () => {
      resolvePull({ ok: false, message: "SYNC_OPEN_CANCELED" });
      await Promise.resolve();
    });
    expect(container!.textContent).toContain("已取消拉取同步资源库");
  });

  it("Req 3: SyncSettingsPage uses native Switch for allowInsecureTls and removes duplicate card sync toggle", async () => {
    await renderNode(
      <SyncSettingsPage
        callbacks={{
          syncListServers: async () => ({ ok: true, value: [] }),
          syncSaveServer: vi.fn(),
          syncDeleteServer: vi.fn(),
          syncProbe: vi.fn(),
        }}
      />,
    );

    expect(container!.querySelector('input[type="checkbox"]:not(.ui-switch__input)')).toBeNull();
    const tlsSwitch = container!.querySelector<HTMLElement>('[role="switch"][aria-label="允许自签名证书"]');
    expect(tlsSwitch).not.toBeNull();
    expect(tlsSwitch!.classList.contains("ui-switch__input")).toBe(true);
    expect(container!.textContent).not.toContain("在卡片上显示同步状态");
  });

  it("Req 4: AppSettingsNavigation global search finds bilingual categories and buried Browser Extension", async () => {
    const onSelectCategory = vi.fn();
    const onSelectPluginSettings = vi.fn();

    await renderNode(
      <AppSettingsNavigation
        activeCategory="general"
        activePluginSettingsId={null}
        onSelectCategory={onSelectCategory}
        onSelectPluginSettings={onSelectPluginSettings}
        pluginSettingsEntries={[{ pluginId: "p-1", name: "Figma Bridge" }]}
      />,
    );

    const searchInput = container!.querySelector<HTMLInputElement>(".app-settings-search-input")!;
    await act(async () => {
      setNativeInputValue(searchInput, "扩展");
    });
    expect(container!.textContent).toContain("浏览器扩展");
    const extHit = Array.from(container!.querySelectorAll<HTMLButtonElement>(".app-settings-search-hit"))
      .find((btn) => btn.textContent?.includes("浏览器扩展"))!;
    await act(async () => {
      extHit.click();
    });
    expect(onSelectCategory).toHaveBeenCalledWith("general", "app-settings-section-browser-extension");

    await act(async () => {
      setNativeInputValue(searchInput, "proxy");
    });
    const proxyHit = container!.querySelector<HTMLButtonElement>(".app-settings-search-hit")!;
    await act(async () => {
      proxyHit.click();
    });
    expect(onSelectCategory).toHaveBeenCalledWith("network", undefined);

    await act(async () => {
      setNativeInputValue(searchInput, "MCP");
    });
    expect(container!.textContent).toContain("MCP");
  });

  it("Req 5: AppSettingsShortcutsPage displays a clear conflict error banner without unbind/jump buttons", async () => {
    const originalSerpent = (window as unknown as { serpent?: unknown }).serpent;
    (window as unknown as { serpent?: unknown }).serpent = {
      shortcuts: {
        get: async () => ({
          version: 1,
          platforms: {
            mac: {
              "asset.copy": { key: "KeyV", metaKey: true },
              "asset.paste": { key: "KeyV", metaKey: true },
            },
            windows: {
              "asset.copy": { key: "KeyV", ctrlKey: true },
              "asset.paste": { key: "KeyV", ctrlKey: true },
            },
          },
        }),
        set: vi.fn(),
        exportToFile: vi.fn(),
        importFromFile: vi.fn(),
      },
    };
    try {
      await renderNode(
        createElement(ShortcutProvider, null, createElement(AppSettingsShortcutsPage)),
      );
      const banner = container!.querySelector(".shortcut-conflict-banner");
      expect(banner).not.toBeNull();
      expect(banner!.textContent).toContain("检测到");
      expect(banner!.textContent).toContain("快捷键冲突");
      // No unbind/jump buttons inside conflict banner
      expect(banner!.querySelectorAll("button").length).toBe(0);
    } finally {
      (window as unknown as { serpent?: unknown }).serpent = originalSerpent;
    }
  });

  it("Req 6: NetworkSettingsPage and AiConfigDialog provide top-level enable/disable switches preserving saved settings", async () => {
    // 6a. NetworkSettingsPage toggle switch
    let state: NetworkSettingsSnapshot = {
      ...DEFAULT_NETWORK_SETTINGS_SNAPSHOT,
      proxy: {
        ...DEFAULT_NETWORK_SETTINGS_SNAPSHOT.proxy,
        mode: "custom",
        host: "127.0.0.1",
        port: 7890,
      },
    };
    const saveProxy = vi.fn<SerpentNetworkApi["saveProxy"]>(async (input) => {
      state = {
        ...state,
        proxy: {
          ...state.proxy,
          mode: input.mode,
          host: input.host,
          port: input.port,
        },
      };
      return { ok: true, snapshot: state };
    });
    const api: SerpentNetworkApi = {
      get: async () => state,
      saveProxy,
      testProxy: vi.fn(),
      setAllowAnyWebpage: vi.fn(),
      addTrustedDomain: vi.fn(),
      removeTrustedDomain: vi.fn(),
    };

    await renderNode(<NetworkSettingsPage networkApi={api} />);
    const proxySwitch = container!.querySelector<HTMLElement>('[role="switch"][aria-label="启用网络代理"]')!;
    expect(proxySwitch.getAttribute("aria-checked")).toBe("true");

    // Turn off proxy -> switches to direct while preserving host/port
    await act(async () => {
      proxySwitch.click();
    });
    expect(proxySwitch.getAttribute("aria-checked")).toBe("false");
    expect(container!.textContent).toContain("网络代理已关闭（直连）");

    // Turn back on -> restores custom mode with saved host/port intact
    await act(async () => {
      proxySwitch.click();
    });
    expect(proxySwitch.getAttribute("aria-checked")).toBe("true");
    const hostInput = container!.querySelector<HTMLInputElement>('input[aria-label="服务器地址"]')!;
    expect(hostInput.value).toBe("127.0.0.1");

    await act(async () => {
      root?.unmount();
    });

    // 6b. AiConfigDialog top-level enable/disable switch
    const onAiAnalysisEnabledChange = vi.fn();
    await renderNode(
      <AiConfigDialog
        activeProfileId="p1"
        aiAnalysisEnabled={false}
        analysisSettings={toWireAiAnalysisSettings(DEFAULT_AI_ANALYSIS_SETTINGS)}
        apiFormat="openai_chat"
        apiKey=""
        autoAnalyzeEnabled={false}
        baseUrl=""
        concurrencyLimit={8}
        connectionState="idle"
        descriptionEnabled={true}
        disclaimerAccepted={true}
        forceExistingTags={false}
        hasKey={true}
        languages={["zh-CN"]}
        maxAnalysisImageEdgePx={2048}
        model="gpt-4o-mini"
        onActivateProfile={vi.fn()}
        onAiAnalysisEnabledChange={onAiAnalysisEnabledChange}
        onAnalysisSettingsChange={vi.fn()}
        onApiFormatChange={vi.fn()}
        onApiKeyChange={vi.fn()}
        onAutoAnalyzeEnabledChange={vi.fn()}
        onBaseUrlChange={vi.fn()}
        onClearCredential={vi.fn()}
        onClose={vi.fn()}
        onConcurrencyLimitChange={vi.fn()}
        onDeleteProfile={vi.fn()}
        onDescriptionEnabledChange={vi.fn()}
        onDisclaimerAcceptedChange={vi.fn()}
        onFetchModels={vi.fn(async () => ({ models: [] }))}
        onForceExistingTagsChange={vi.fn()}
        onLanguagesChange={vi.fn()}
        onMaxAnalysisImageEdgePxChange={vi.fn()}
        onModelChange={vi.fn()}
        onNewProfile={vi.fn()}
        onProfileNameChange={vi.fn()}
        onRatingEnabledChange={vi.fn()}
        onSave={vi.fn()}
        onSelectProfile={vi.fn()}
        onTagsEnabledChange={vi.fn()}
        onTestConnection={vi.fn(async () => ({ success: true }))}
        open={true}
        profileDraftId="p1"
        profileName="Default"
        profiles={[{
          id: "p1",
          name: "Default",
          apiFormat: "openai_chat",
          model: "gpt-4o-mini",
          baseUrl: "",
          hasCredential: true,
        }]}
        ratingEnabled={true}
        tagsEnabled={true}
        variant="embedded"
      />,
    );

    const aiSwitch = container!.querySelector<HTMLElement>('[role="switch"][aria-label="启用 AI 分析"]')!;
    expect(aiSwitch.getAttribute("aria-checked")).toBe("false");
    expect(container!.textContent).toContain("AI 分析已关闭");
    await act(async () => {
      aiSwitch.click();
    });
    expect(onAiAnalysisEnabledChange).toHaveBeenCalledWith(true);
  });

  it("Escape layering: clears search first, guards dirty close via requestCloseRef, and dismisses only UnsavedChangesDialog", async () => {
    const onClose = vi.fn();
    let exposedCloseRef: { current: (() => void) | null } = { current: null };

    function Harness() {
      const [category, setCategory] = useState<"sync" | "general">("sync");
      const requestCloseRef = useRef<(() => void) | null>(null);
      exposedCloseRef = requestCloseRef;
      return (
        <AppSettingsDialog
          activeCategory={category}
          aiConfigPanel={null}
          aiUiPrefs={DEFAULT_AI_UI_PREFERENCES}
          audioPreviewPrefersCover={false}
          autoDetectImageSequences={false}
          bakeImageRotation={false}
          canvasPrefs={DEFAULT_CANVAS_PREFERENCES}
          imageSequenceDetectionEnabled={true}
          navArrowsOnApproach={false}
          onActiveCategoryChange={(next) => setCategory(next as "sync" | "general")}
          onAudioPreviewPrefersCoverChange={vi.fn()}
          onBakeImageRotationChange={vi.fn()}
          onClose={onClose}
          onSetCaptionAlign={vi.fn()}
          onSetViewMode={vi.fn()}
          onToggleAutoDetectImageSequences={vi.fn()}
          onToggleField={vi.fn()}
          onToggleHoverAudioPlay={vi.fn()}
          onToggleHoverVideoSound={vi.fn()}
          onToggleGifAutoPlay={vi.fn()}
          onToggleOpenAssetInNewTab={vi.fn()}
          onToggleImageSequenceDetection={vi.fn()}
          onToggleNavArrowsOnApproach={vi.fn()}
          onToggleShowAiBadges={vi.fn()}
          onToggleShowMissingLinkedFiles={vi.fn()}
          onToggleVideoTransportOnApproach={vi.fn()}
          open={true}
          requestCloseRef={requestCloseRef}
          showMissingLinkedFiles={false}
          syncServerCallbacks={{
            syncListServers: async () => ({ ok: true, value: [] }),
            syncSaveServer: vi.fn(),
            syncDeleteServer: vi.fn(),
            syncProbe: vi.fn(),
          }}
          videoTransportOnApproach={false}
        />
      );
    }

    await renderNode(<Harness />);

    // 1. Typing in search and pressing window Escape clears search without closing dialog
    const searchInput = container!.querySelector<HTMLInputElement>(".app-settings-search-input")!;
    await act(async () => {
      setNativeInputValue(searchInput, "代理");
    });
    expect(searchInput.value).toBe("代理");
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(searchInput.value).toBe("");
    expect(onClose).not.toHaveBeenCalled();

    // 2. Dirty form + requestCloseRef triggers UnsavedChangesDialog; Escape dismisses only the confirmation
    const urlInput = container!.querySelector<HTMLInputElement>('input[aria-label="WebDAV 地址"]')!;
    await act(async () => {
      setNativeInputValue(urlInput, "https://nas.local/dav/");
    });
    await act(async () => {
      exposedCloseRef.current?.();
    });
    expect(document.body.textContent).toContain("放弃未保存的更改？");
    expect(onClose).not.toHaveBeenCalled();

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(document.body.textContent).not.toContain("放弃未保存的更改？");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("provides bidirectional jump actions between Settings -> Semantic Search and Library Settings -> Semantic Search", async () => {
    const onOpenLibrarySemanticSettings = vi.fn();
    await renderNode(
      <AppSettingsDialog
        activeCategory="semantic-search"
        aiConfigPanel={null}
        aiUiPrefs={DEFAULT_AI_UI_PREFERENCES}
        audioPreviewPrefersCover={false}
        autoDetectImageSequences={false}
        bakeImageRotation={false}
        canvasPrefs={DEFAULT_CANVAS_PREFERENCES}
        imageSequenceDetectionEnabled={true}
        navArrowsOnApproach={false}
        onActiveCategoryChange={vi.fn()}
        onAudioPreviewPrefersCoverChange={vi.fn()}
        onBakeImageRotationChange={vi.fn()}
        onClose={vi.fn()}
        onOpenLibrarySemanticSettings={onOpenLibrarySemanticSettings}
        onSetCaptionAlign={vi.fn()}
        onSetViewMode={vi.fn()}
        onToggleAutoDetectImageSequences={vi.fn()}
        onToggleField={vi.fn()}
        onToggleHoverAudioPlay={vi.fn()}
        onToggleHoverVideoSound={vi.fn()}
          onToggleGifAutoPlay={vi.fn()}
        onToggleOpenAssetInNewTab={vi.fn()}
        onToggleImageSequenceDetection={vi.fn()}
        onToggleNavArrowsOnApproach={vi.fn()}
        onToggleShowAiBadges={vi.fn()}
        onToggleShowMissingLinkedFiles={vi.fn()}
        onToggleVideoTransportOnApproach={vi.fn()}
        open={true}
        showMissingLinkedFiles={false}
        syncServerCallbacks={{
          syncListServers: async () => ({ ok: true, value: [] }),
          syncSaveServer: vi.fn(),
          syncDeleteServer: vi.fn(),
          syncProbe: vi.fn(),
        }}
        videoTransportOnApproach={false}
      />,
    );

    const openLibraryBtn = Array.from(document.body.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("打开资源库语义搜索设置"),
    );
    expect(openLibraryBtn).toBeDefined();
    await act(async () => {
      openLibraryBtn!.click();
    });
    expect(onOpenLibrarySemanticSettings).toHaveBeenCalledTimes(1);

    await act(async () => {
      root?.unmount();
    });
    root = undefined;
    container?.remove();
    container = undefined;

    const onOpenAppSemanticSettings = vi.fn();
    await renderNode(
      <LibrarySettingsDialog
        aiCallbacks={{} as never}
        embeddingCallbacks={{
          listServices: async () => ({ ok: true, value: [] }),
          installStatus: async () => ({
            ok: true,
            value: { runtimeInstalled: false, models: [] },
          }),
          getBinding: async () => ({
            ok: true,
            value: { selectionId: null, enabled: false, inherit: true },
          }),
          saveBinding: async () => ({ ok: true }),
          rebuildIndex: async () => ({ ok: true }),
        }}
        embeddingIndex={null}
        gitignoreContent=""
        initialCategory="semantic"
        library={{
          libraryId: "lib-1",
          displayName: "Demo",
          displayPath: "/tmp/demo",
        }}
        onClose={vi.fn()}
        onOpenAppSemanticSettings={onOpenAppSemanticSettings}
        onOpenGlobalAiSettings={vi.fn()}
        onPreviewGitignore={vi.fn(async () => null)}
        onSaveGitignore={vi.fn()}
        onSaveName={vi.fn()}
        open={true}
        syncCallbacks={{
          syncListServers: async () => ({ ok: true, value: [] }),
          syncGetBinding: async () => ({ ok: true, value: null }),
          syncProbe: vi.fn(),
          syncPreview: vi.fn(),
          syncRun: vi.fn(),
          syncSaveBinding: vi.fn(),
        }}
        syncProgress={null}
      />,
    );

    const openGlobalBtn = Array.from(document.body.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("打开全局语义搜索设置"),
    );
    expect(openGlobalBtn).toBeDefined();
    await act(async () => {
      openGlobalBtn!.click();
    });
    expect(onOpenAppSemanticSettings).toHaveBeenCalledTimes(1);
  });
});
