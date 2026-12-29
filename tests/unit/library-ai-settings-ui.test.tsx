// @vitest-environment happy-dom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_AI_ANALYSIS_SETTINGS,
  toWireAiAnalysisSettings,
} from "../../src/shared/ai-analysis-settings";
import type { LibraryAiEffectiveConfig } from "../../src/shared/library-api";
import { AppSettingsDialog } from "../../src/renderer/AppSettingsDialog";
import { LocaleProvider } from "../../src/renderer/i18n";
import {
  LibraryAiSettings,
  type GlobalAiDefaultsSnapshot,
  type LibraryAiSettingsCallbacks,
} from "../../src/renderer/LibraryAiSettings";

const PROF_GLOBAL = "ai_000000000000000000000001";
const PROF_CLAUDE = "ai_000000000000000000000002";
const PROF_REMOTE_ONLY = "ai_000000000000000000000099";

function createGlobalSnapshot(
  overrides?: Partial<GlobalAiDefaultsSnapshot>,
): GlobalAiDefaultsSnapshot {
  return {
    profiles: [
      {
        id: PROF_GLOBAL,
        name: "Global OpenAI",
        apiFormat: "openai_chat",
        model: "gpt-4o-mini",
        baseUrl: "",
        hasCredential: true,
      },
      {
        id: PROF_CLAUDE,
        name: "Studio Claude",
        apiFormat: "anthropic",
        model: "claude-sonnet-4-5",
        baseUrl: "https://relay.example.test/anthropic",
        hasCredential: true,
      },
    ],
    activeProfileId: PROF_GLOBAL,
    apiFormat: "openai_chat",
    model: "gpt-4o-mini",
    baseUrl: "",
    hasKey: true,
    maxAnalysisImageEdgePx: 2048,
    enabledFields: { description: true, tags: true, rating: true },
    analysisSettings: toWireAiAnalysisSettings(DEFAULT_AI_ANALYSIS_SETTINGS),
    languages: ["zh-CN"],
    autoAnalyzeEnabled: false,
    disclaimerAccepted: true,
    ...overrides,
  };
}

function createEffectiveConfig(
  overrides?: Partial<LibraryAiEffectiveConfig>,
): LibraryAiEffectiveConfig {
  return {
    libraryId: "lib-1",
    settings: {
      version: 1,
      updatedAt: 0,
      modelConfig: null,
      rulesConfig: null,
    },
    bindingStatus: "ok",
    resolvedProfileId: PROF_GLOBAL,
    apiFormat: "openai_chat",
    model: "gpt-4o-mini",
    baseUrl: "",
    hasKey: true,
    maxAnalysisImageEdgePx: 2048,
    enabledFields: { description: true, tags: true, rating: true },
    analysisSettings: toWireAiAnalysisSettings(DEFAULT_AI_ANALYSIS_SETTINGS),
    languages: ["zh-CN"],
    autoAnalyzeEnabled: false,
    disclaimerAccepted: true,
    ...overrides,
  };
}

describe("LibraryAiSettings & Global AI Settings UX", () => {
  let root: Root | undefined;
  let container: HTMLDivElement | undefined;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  });

  afterEach(async () => {
    await act(async () => {
      root?.unmount();
    });
    root = undefined;
    container?.remove();
    container = undefined;
    vi.unstubAllGlobals();
  });

  async function renderPanel(options: {
    global?: GlobalAiDefaultsSnapshot;
    effective?: LibraryAiEffectiveConfig;
    callbacks?: Partial<LibraryAiSettingsCallbacks>;
    onOpenGlobalAiSettings?: () => void;
    onSaved?: (effective: LibraryAiEffectiveConfig) => void;
  }) {
    const global = options.global ?? createGlobalSnapshot();
    const effective = options.effective ?? createEffectiveConfig();
    const saveLibraryAiConfig = vi.fn(async (input) => ({
      ok: true as const,
      value: createEffectiveConfig({
        settings: {
          version: 1,
          updatedAt: 1,
          modelConfig: input.modelConfig,
          rulesConfig: input.rulesConfig,
        },
        resolvedProfileId: input.modelConfig?.profileId ?? global.activeProfileId,
        maxAnalysisImageEdgePx: global.maxAnalysisImageEdgePx,
      }),
    }));
    const callbacks: LibraryAiSettingsCallbacks = {
      getLibraryAiState: vi.fn(async () => ({
        ok: true as const,
        value: { global, effective },
      })),
      saveLibraryAiConfig,
      testAiConnection: vi.fn(async () => ({ success: true })),
      fetchAiModels: vi.fn(async () => ({ models: ["claude-sonnet-4-5"] })),
      ...options.callbacks,
    };
    const onOpenGlobalAiSettings = options.onOpenGlobalAiSettings ?? vi.fn();

    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root!.render(
        createElement(LocaleProvider, {
          initialPreference: "zh-CN",
          children: createElement(LibraryAiSettings, {
            libraryId: "lib-1",
            callbacks,
            onOpenGlobalAiSettings,
            onSaved: options.onSaved,
          }),
        }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    return { callbacks, onOpenGlobalAiSettings, saveLibraryAiConfig };
  }

  it("places Open Global AI Settings button with jump icon in header, hides image size/key inputs, and shows empty hint when no profiles exist", async () => {
    const onOpenGlobalAiSettings = vi.fn();
    await renderPanel({
      global: createGlobalSnapshot({
        profiles: [],
        activeProfileId: null,
        apiFormat: null,
        model: null,
        hasKey: false,
      }),
      effective: createEffectiveConfig({
        resolvedProfileId: null,
        apiFormat: null,
        model: null,
        hasKey: false,
      }),
      onOpenGlobalAiSettings,
    });

    expect(container?.querySelector('input[type="password"]')).toBeNull();
    expect(container?.querySelector("#library-ai-max-image-edge")).toBeNull();
    expect(container?.textContent).toContain("模型配置");
    expect(container?.textContent).not.toContain("模型与图片尺寸");
    expect(container?.textContent).toContain("无可用模型，请在全局设置中添加");

    const jumpBtn = Array.from(container?.querySelectorAll("button") ?? []).find(
      (btn) => btn.textContent?.includes("打开全局 AI 设置"),
    );
    expect(jumpBtn).toBeDefined();
    expect(jumpBtn?.querySelector("svg")).not.toBeNull();
    await act(async () => {
      jumpBtn!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(onOpenGlobalAiSettings).toHaveBeenCalledTimes(1);
  });

  it("lists added global models directly in the Model Configuration dropdown and saves selection cleanly", async () => {
    const onSaved = vi.fn();
    const { saveLibraryAiConfig } = await renderPanel({ onSaved });

    const profileSelectTrigger = container?.querySelector("#library-ai-profile-select");
    expect(profileSelectTrigger).not.toBeNull();
    await act(async () => {
      profileSelectTrigger!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    const optionTexts = Array.from(document.querySelectorAll('[role="option"]')).map(
      (opt) => opt.textContent ?? "",
    );
    expect(optionTexts.some((text) => text.includes("Studio Claude (claude-sonnet-4-5)"))).toBe(true);
    expect(optionTexts.some((text) => text.includes("为此库单独指定"))).toBe(false);

    const claudeOption = Array.from(document.querySelectorAll('[role="option"]')).find(
      (opt) => opt.textContent?.includes("Studio Claude"),
    );
    await act(async () => {
      claudeOption!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    const saveBtn = Array.from(container?.querySelectorAll("button") ?? []).find(
      (btn) => btn.textContent?.trim() === "保存",
    ) as HTMLButtonElement | undefined;
    expect(saveBtn?.disabled).toBe(false);
    await act(async () => {
      saveBtn!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });

    expect(saveLibraryAiConfig).toHaveBeenCalledWith({
      libraryId: "lib-1",
      modelConfig: {
        profileId: PROF_CLAUDE,
        profileNameHint: "Studio Claude",
        modelOverride: null,
        maxAnalysisImageEdgePx: null,
      },
      rulesConfig: null,
    });
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it("shows missing profile warning when bound profile does not exist locally and blocks saving until changed or reset", async () => {
    await renderPanel({
      effective: createEffectiveConfig({
        settings: {
          version: 1,
          updatedAt: 1000,
          modelConfig: {
            profileId: PROF_REMOTE_ONLY,
            profileNameHint: "Home GPU",
            modelOverride: null,
            maxAnalysisImageEdgePx: null,
          },
          rulesConfig: null,
        },
        bindingStatus: "missing_profile",
        boundProfileHint: "Home GPU",
        resolvedProfileId: null,
        apiFormat: null,
        model: null,
        hasKey: false,
      }),
    });

    const alert = container?.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Home GPU");
    const saveBtn = Array.from(container?.querySelectorAll("button") ?? []).find(
      (btn) => btn.textContent?.trim() === "保存",
    ) as HTMLButtonElement | undefined;
    expect(saveBtn?.disabled).toBe(true);
  });

  it("keeps custom rules mode open even when parent re-renders with fresh callback instances and removes copy button", async () => {
    const global = createGlobalSnapshot();
    const effective = createEffectiveConfig();
    const onOpenGlobalAiSettings = vi.fn();
    const makeCallbacks = (): LibraryAiSettingsCallbacks => ({
      getLibraryAiState: vi.fn(async () => ({
        ok: true as const,
        value: { global, effective },
      })),
      saveLibraryAiConfig: vi.fn(async () => ({ ok: true as const, value: effective })),
      testAiConnection: vi.fn(async () => ({ success: true })),
      fetchAiModels: vi.fn(async () => ({ models: [] })),
    });

    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root!.render(
        createElement(LocaleProvider, {
          initialPreference: "zh-CN",
          children: createElement(LibraryAiSettings, {
            libraryId: "lib-1",
            callbacks: makeCallbacks(),
            onOpenGlobalAiSettings,
          }),
        }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const selects = Array.from(container.querySelectorAll('[role="combobox"]'));
    await act(async () => {
      selects[1]!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    const customRulesOption = Array.from(document.querySelectorAll('[role="option"]')).find(
      (opt) => opt.textContent?.includes("为此库自定义规则"),
    );
    await act(async () => {
      customRulesOption!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });

    // Simulate parent App re-render passing a new callbacks object reference.
    await act(async () => {
      root!.render(
        createElement(LocaleProvider, {
          initialPreference: "zh-CN",
          children: createElement(LibraryAiSettings, {
            libraryId: "lib-1",
            callbacks: makeCallbacks(),
            onOpenGlobalAiSettings,
          }),
        }),
      );
      await Promise.resolve();
    });

    expect(container.querySelector("#library-ai-rules-language")).not.toBeNull();
    expect(container.textContent).not.toContain("从当前全局规则复制一份");
  });

  it("shows compact Global AI Settings subtitle note and jump button under AI Analysis heading", async () => {
    const onOpenLibraryAiSettings = vi.fn();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root!.render(
        createElement(LocaleProvider, {
          initialPreference: "zh-CN",
          children: createElement(AppSettingsDialog, {
            open: true,
            activeCategory: "ai",
            onClose: vi.fn(),
            onActiveCategoryChange: vi.fn(),
            canvasPrefs: {
              viewMode: "masonry",
              fields: { fileName: true, fileSize: false, modifiedDate: false, resolution: false },
              captionAlign: "left",
              showCardBadges: false,
              hoverAudioPlay: false,
              hoverVideoSound: false,
              gifAutoPlay: true,
            } as never,
            onSetViewMode: vi.fn(),
            onSetCaptionAlign: vi.fn(),
            onToggleField: vi.fn(),
            onToggleHoverAudioPlay: vi.fn(),
            onToggleHoverVideoSound: vi.fn(),
            onToggleGifAutoPlay: vi.fn(),
            onToggleOpenAssetInNewTab: vi.fn(),
            audioPreviewPrefersCover: false,
            onAudioPreviewPrefersCoverChange: vi.fn(),
            bakeImageRotation: false,
            onBakeImageRotationChange: vi.fn(),
            aiUiPrefs: { showBadges: true } as never,
            aiConfigPanel: createElement("div", null, "panel"),
            onToggleShowAiBadges: vi.fn(),
            autoDetectImageSequences: false,
            imageSequenceDetectionEnabled: true,
            onToggleAutoDetectImageSequences: vi.fn(),
            onToggleImageSequenceDetection: vi.fn(),
            onOpenLibraryAiSettings,
            syncServerCallbacks: {} as never,
            showCardSyncStatus: true,
            onShowCardSyncStatusChange: vi.fn(),
            showMissingLinkedFiles: true,
            onToggleShowMissingLinkedFiles: vi.fn(),
            navArrowsOnApproach: true,
            onToggleNavArrowsOnApproach: vi.fn(),
            videoTransportOnApproach: true,
            onToggleVideoTransportOnApproach: vi.fn(),
          }),
        }),
      );
    });

    const heading = container.querySelector(".app-settings-page-heading");
    expect(heading?.textContent).toContain("全局 AI 设置。此处可自定义资源库 AI 设置");
    const jumpBtn = Array.from(heading?.querySelectorAll("button") ?? []).find(
      (btn) => btn.textContent?.includes("打开资源库 AI 设置"),
    );
    expect(jumpBtn).toBeDefined();
    expect(jumpBtn?.querySelector("svg")).not.toBeNull();
    await act(async () => {
      jumpBtn!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(onOpenLibraryAiSettings).toHaveBeenCalledTimes(1);
  });
});
