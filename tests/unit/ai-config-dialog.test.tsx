// @vitest-environment happy-dom

import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AiConfigDialog } from "../../src/renderer/AiConfigDialog";
import { LocaleProvider } from "../../src/renderer/i18n";
import {
  DEFAULT_AI_ANALYSIS_SETTINGS,
  toWireAiAnalysisSettings,
  type AiAnalysisSettingsWire,
} from "../../src/shared/ai-analysis-settings";

function setTextareaValue(textarea: HTMLTextAreaElement, value: string) {
  const descriptor = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    "value",
  );
  descriptor?.set?.call(textarea, value);
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("AiConfigDialog analysis prompt & preference persistence", () => {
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

  async function renderDialog(handlers: {
    onCommitAnalysisSettingsPatch: (patch: Partial<AiAnalysisSettingsWire>) => void;
    onLanguagesChange: (languages: Array<"zh-CN" | "en" | "ja" | "ko">) => void;
    onDescriptionEnabledChange: (value: boolean) => void;
    onForceExistingTagsChange: (value: boolean) => void;
    onSave: () => void;
  }) {
    function Harness() {
      const [analysisSettings, setAnalysisSettings] = useState(() =>
        toWireAiAnalysisSettings(DEFAULT_AI_ANALYSIS_SETTINGS),
      );
      return createElement(AiConfigDialog, {
        open: true,
        variant: "embedded",
        apiKey: "",
        profiles: [
          {
            id: "profile-1",
            name: "Default",
            apiFormat: "openai_chat",
            model: "gpt-4o-mini",
            baseUrl: "",
            hasCredential: false,
          },
        ],
        activeProfileId: "profile-1",
        profileDraftId: "profile-1",
        profileName: "Default",
        apiFormat: "openai_chat",
        model: "gpt-4o-mini",
        baseUrl: "",
        languages: ["zh-CN"],
        concurrencyLimit: 16,
        maxAnalysisImageEdgePx: 2048,
        hasKey: false,
        descriptionEnabled: true,
        tagsEnabled: true,
        ratingEnabled: true,
        forceExistingTags: false,
        analysisSettings,
        disclaimerAccepted: true,
        autoAnalyzeEnabled: false,
        connectionState: "idle",
        onApiKeyChange: vi.fn(),
        onProfileNameChange: vi.fn(),
        onNewProfile: vi.fn(),
        onSelectProfile: vi.fn(),
        onActivateProfile: vi.fn(),
        onDeleteProfile: vi.fn(),
        onClearCredential: vi.fn(),
        onApiFormatChange: vi.fn(),
        onModelChange: vi.fn(),
        onBaseUrlChange: vi.fn(),
        onLanguagesChange: handlers.onLanguagesChange,
        onConcurrencyLimitChange: vi.fn(),
        onMaxAnalysisImageEdgePxChange: vi.fn(),
        onDescriptionEnabledChange: handlers.onDescriptionEnabledChange,
        onTagsEnabledChange: vi.fn(),
        onRatingEnabledChange: vi.fn(),
        onForceExistingTagsChange: handlers.onForceExistingTagsChange,
        onAnalysisSettingsChange: setAnalysisSettings,
        onCommitAnalysisSettingsPatch: handlers.onCommitAnalysisSettingsPatch,
        onDisclaimerAcceptedChange: vi.fn(),
        onAutoAnalyzeEnabledChange: vi.fn(),
        onClose: vi.fn(),
        onSave: handlers.onSave,
        onTestConnection: vi.fn().mockResolvedValue({ success: true }),
        onFetchModels: vi.fn().mockResolvedValue({ models: [] }),
      });
    }

    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(
        createElement(
          LocaleProvider,
          { initialPreference: "zh-CN", children: null },
          createElement(Harness),
        ),
      );
    });
    return container;
  }

  it("commits custom prompts on blur only after modification and commits output style, language, switches, and save", async () => {
    const onCommitAnalysisSettingsPatch = vi.fn();
    const onLanguagesChange = vi.fn();
    const onDescriptionEnabledChange = vi.fn();
    const onForceExistingTagsChange = vi.fn();
    const onSave = vi.fn();
    const host = await renderDialog({
      onCommitAnalysisSettingsPatch,
      onLanguagesChange,
      onDescriptionEnabledChange,
      onForceExistingTagsChange,
      onSave,
    });

    const descPrompt = host.querySelector(
      "#ai-config-custom-desc-prompt",
    ) as HTMLTextAreaElement;
    const tagPrompt = host.querySelector(
      "#ai-config-custom-tag-prompt",
    ) as HTMLTextAreaElement;
    const ratingRubric = host.querySelector(
      "#ai-config-rating-rubric",
    ) as HTMLTextAreaElement;

    // Blurring without edits must not trigger redundant commits.
    await act(async () => {
      descPrompt.focus();
      descPrompt.blur();
    });
    expect(onCommitAnalysisSettingsPatch).not.toHaveBeenCalled();

    // Editing custom description prompt and blurring commits it cleanly.
    await act(async () => {
      descPrompt.focus();
      setTextareaValue(descPrompt, "详细分析图片的内容");
    });
    await act(async () => {
      descPrompt.blur();
    });
    expect(onCommitAnalysisSettingsPatch).toHaveBeenCalledWith({
      customDescriptionPrompt: "详细分析图片的内容",
    });

    await act(async () => {
      tagPrompt.focus();
      setTextareaValue(tagPrompt, "重点提取场景光线与风格");
    });
    await act(async () => {
      tagPrompt.blur();
    });
    expect(onCommitAnalysisSettingsPatch).toHaveBeenCalledWith({
      customTagPrompt: "重点提取场景光线与风格",
    });

    await act(async () => {
      ratingRubric.focus();
      setTextareaValue(ratingRubric, "严格按构图与光影评分");
    });
    await act(async () => {
      ratingRubric.blur();
    });
    expect(onCommitAnalysisSettingsPatch).toHaveBeenCalledWith({
      ratingRubric: "严格按构图与光影评分",
    });

    // Changing output style dropdown commits immediately.
    const outputStyleTrigger = host.querySelector(
      "#ai-config-output-style",
    ) as HTMLButtonElement;
    await act(async () => {
      outputStyleTrigger.click();
    });
    const styleOptions = Array.from(
      document.body.querySelectorAll('[role="option"]'),
    ) as HTMLElement[];
    const conciseOption = styleOptions.find((el) =>
      el.textContent?.includes("精简"),
    );
    expect(conciseOption).toBeTruthy();
    await act(async () => {
      conciseOption!.click();
    });
    expect(onCommitAnalysisSettingsPatch).toHaveBeenCalledWith({
      outputStyle: "concise",
    });

    // Changing language dropdown and field checkboxes triggers persistence callbacks.
    const languageTrigger = host.querySelector(
      "#ai-config-language",
    ) as HTMLButtonElement;
    await act(async () => {
      languageTrigger.click();
    });
    const languageOptions = Array.from(
      document.body.querySelectorAll('[role="option"]'),
    ) as HTMLElement[];
    const englishOption = languageOptions.find((el) =>
      el.textContent?.includes("English"),
    );
    expect(englishOption).toBeTruthy();
    await act(async () => {
      englishOption!.click();
    });
    expect(onLanguagesChange).toHaveBeenCalledWith(["en"]);

    const switchCheckboxes = Array.from(
      host.querySelectorAll('.ai-config-switches-row input[type="checkbox"]'),
    ) as HTMLInputElement[];
    expect(switchCheckboxes).toHaveLength(4);
    await act(async () => {
      switchCheckboxes[0]!.click();
      switchCheckboxes[3]!.click();
    });
    expect(onDescriptionEnabledChange).toHaveBeenCalledWith(false);
    expect(onForceExistingTagsChange).toHaveBeenCalledWith(true);

    // Clicking the primary Save button invokes onSave cleanly.
    const saveButton = host.querySelector(
      ".ai-config-actions .primary-button",
    ) as HTMLButtonElement;
    await act(async () => {
      saveButton.click();
    });
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it("shows reset-default icon when a prompt is modified or cleared, keeps cleared text on blur, and resets on icon click", async () => {
    const onCommitAnalysisSettingsPatch = vi.fn();
    const host = await renderDialog({
      onCommitAnalysisSettingsPatch,
      onLanguagesChange: vi.fn(),
      onDescriptionEnabledChange: vi.fn(),
      onForceExistingTagsChange: vi.fn(),
      onSave: vi.fn(),
    });

    // Built-in defaults show no reset buttons initially.
    expect(host.querySelectorAll(".ai-config-prompt-reset")).toHaveLength(0);

    const ratingRubric = host.querySelector(
      "#ai-config-rating-rubric",
    ) as HTMLTextAreaElement;
    await act(async () => {
      ratingRubric.focus();
      setTextareaValue(ratingRubric, "");
    });
    await act(async () => {
      ratingRubric.blur();
    });

    // Clearing text keeps "" instead of snapping back to built-in default, and shows reset icon.
    expect(ratingRubric.value).toBe("");
    expect(onCommitAnalysisSettingsPatch).toHaveBeenCalledWith({
      ratingRubric: "",
    });
    const resetButtons = host.querySelectorAll(".ai-config-prompt-reset");
    expect(resetButtons).toHaveLength(1);
    expect(resetButtons[0]?.getAttribute("data-hover-tip")).toBe("恢复默认提示词");

    // Clicking reset icon restores the built-in default and hides the icon.
    await act(async () => {
      (resetButtons[0] as HTMLButtonElement).click();
    });
    expect(ratingRubric.value).toBe(DEFAULT_AI_ANALYSIS_SETTINGS.ratingRubric);
    expect(onCommitAnalysisSettingsPatch).toHaveBeenLastCalledWith({
      ratingRubric: DEFAULT_AI_ANALYSIS_SETTINGS.ratingRubric,
    });
    expect(host.querySelectorAll(".ai-config-prompt-reset")).toHaveLength(0);
  });
});
