import { describe, expect, it, vi } from "vitest";

import {
  buildAiConfigSetInput,
  saveAiConfigAndPreferences,
  type AiConfigPersistDraft,
} from "../../src/renderer/ai-config-persistence";
import {
  DEFAULT_AI_ANALYSIS_SETTINGS,
  toWireAiAnalysisSettings,
} from "../../src/shared/ai-analysis-settings";

function makeDraft(
  overrides: Partial<AiConfigPersistDraft> = {},
): AiConfigPersistDraft {
  return {
    apiFormat: "openai_chat",
    model: "gpt-4o-mini",
    baseUrl: "",
    apiKey: "",
    hasKey: true,
    descriptionEnabled: true,
    tagsEnabled: true,
    ratingEnabled: true,
    forceExistingTags: false,
    analysisSettings: toWireAiAnalysisSettings(DEFAULT_AI_ANALYSIS_SETTINGS),
    languages: ["zh-CN"],
    concurrencyLimit: 16,
    maxAnalysisImageEdgePx: 2048,
    autoAnalyzeEnabled: false,
    disclaimerAccepted: true,
    ...overrides,
  };
}

describe("buildAiConfigSetInput", () => {
  it("carries custom prompts, style, language, and switches from draft", () => {
    const draft = makeDraft({
      descriptionEnabled: false,
      forceExistingTags: true,
      languages: ["en"],
      analysisSettings: {
        ...toWireAiAnalysisSettings(DEFAULT_AI_ANALYSIS_SETTINGS),
        outputStyle: "concise",
        customDescriptionPrompt: "详细分析图片的内容",
        customTagPrompt: "仅标注材质与构图标签",
        ratingRubric: "按商业交付完整度评分",
      },
    });

    const payload = buildAiConfigSetInput(draft);

    expect(payload.enabledFields).toEqual({
      description: false,
      tags: true,
      rating: true,
    });
    expect(payload.languages).toEqual(["en"]);
    expect(payload.analysisSettings).toMatchObject({
      forceExistingTags: true,
      outputStyle: "concise",
      customDescriptionPrompt: "详细分析图片的内容",
      customTagPrompt: "仅标注材质与构图标签",
      ratingRubric: "按商业交付完整度评分",
    });
  });

  it("forces autoAnalyzeEnabled false whenever disclaimerAccepted is false", () => {
    const draft = makeDraft({
      disclaimerAccepted: true,
      autoAnalyzeEnabled: true,
    });

    const payload = buildAiConfigSetInput(draft, {
      disclaimerAccepted: false,
    });

    expect(payload.disclaimerAccepted).toBe(false);
    expect(payload.autoAnalyzeEnabled).toBe(false);
  });

  it("restores built-in defaults when blank custom prompts are committed", () => {
    const draft = makeDraft();

    const payload = buildAiConfigSetInput(draft, {
      analysisSettings: {
        customDescriptionPrompt: "   ",
        customTagPrompt: "",
        ratingRubric: " ",
      },
    });

    expect(payload.analysisSettings.customDescriptionPrompt).toBe(
      DEFAULT_AI_ANALYSIS_SETTINGS.customDescriptionPrompt,
    );
    expect(payload.analysisSettings.customTagPrompt).toBe(
      DEFAULT_AI_ANALYSIS_SETTINGS.customTagPrompt,
    );
    expect(payload.analysisSettings.ratingRubric).toBe(
      DEFAULT_AI_ANALYSIS_SETTINGS.ratingRubric,
    );
  });
});

describe("saveAiConfigAndPreferences", () => {
  it("persists both connection profile and custom prompts when saving", async () => {
    const saveAiProfile = vi.fn().mockResolvedValue({
      ok: true,
      value: { id: "profile-1" },
    });
    const setAiConfig = vi.fn().mockResolvedValue({
      ok: true,
      value: { type: "ai.config.saved" },
    });

    const draft = makeDraft({
      languages: ["ja"],
      autoAnalyzeEnabled: true,
      disclaimerAccepted: true,
      analysisSettings: {
        ...toWireAiAnalysisSettings(DEFAULT_AI_ANALYSIS_SETTINGS),
        outputStyle: "rigorous",
        customDescriptionPrompt: "详细分析图片的内容",
      },
    });

    const result = await saveAiConfigAndPreferences(
      { saveAiProfile, setAiConfig },
      {
        profileDraftId: "profile-1",
        profileName: "Default",
        apiFormat: "openai_chat",
        model: "gpt-4o-mini",
        baseUrl: "",
        apiKey: "",
      },
      draft,
    );

    expect(result).toEqual({ ok: true, profile: { id: "profile-1" } });
    expect(saveAiProfile).toHaveBeenCalledTimes(1);
    expect(setAiConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        languages: ["ja"],
        autoAnalyzeEnabled: true,
        disclaimerAccepted: true,
        analysisSettings: expect.objectContaining({
          outputStyle: "rigorous",
          customDescriptionPrompt: "详细分析图片的内容",
        }),
      }),
    );
  });

  it("returns failure and stops before setAiConfig if saveAiProfile fails", async () => {
    const saveAiProfile = vi.fn().mockResolvedValue({
      ok: false,
      error: { code: "AI_PROFILE_STORAGE_FAILED" },
    });
    const setAiConfig = vi.fn();

    const result = await saveAiConfigAndPreferences(
      { saveAiProfile, setAiConfig },
      {
        profileDraftId: null,
        profileName: "New",
        apiFormat: "openai_chat",
        model: "gpt-4o",
        baseUrl: "",
        apiKey: "",
      },
      makeDraft(),
    );

    expect(result).toEqual({
      ok: false,
      error: { code: "AI_PROFILE_STORAGE_FAILED" },
    });
    expect(setAiConfig).not.toHaveBeenCalled();
  });

  it("propagates setAiConfig failure instead of reporting saved", async () => {
    const saveAiProfile = vi.fn().mockResolvedValue({
      ok: true,
      value: { id: "profile-1" },
    });
    const setAiConfig = vi.fn().mockResolvedValue({
      ok: false,
      error: { code: "AI_PROFILE_STORAGE_FAILED" },
    });

    const result = await saveAiConfigAndPreferences(
      { saveAiProfile, setAiConfig },
      {
        profileDraftId: "profile-1",
        profileName: "Default",
        apiFormat: "openai_chat",
        model: "gpt-4o-mini",
        baseUrl: "",
        apiKey: "",
      },
      makeDraft(),
    );

    expect(result).toEqual({
      ok: false,
      error: { code: "AI_PROFILE_STORAGE_FAILED" },
    });
  });
});
