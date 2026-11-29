import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_AI_ANALYSIS_SETTINGS,
  toWireAiAnalysisSettings,
} from "../../src/shared/ai-analysis-settings";
import { DEFAULT_AI_RELIABILITY_SETTINGS } from "../../src/shared/ai-reliability";
import {
  hasLibraryAiOverrides,
  normalizeLibraryAiModelConfig,
  normalizeLibraryAiRulesConfig,
  normalizeLibraryAiSettings,
  type LibraryAiModelConfig,
  type LibraryAiRulesConfig,
  type LibraryAiSettings,
} from "../../src/shared/ai-library-settings";
import { resolveEffectiveAiConfigForLibrary } from "../../src/main/ai-library-resolution";
import {
  tryHandleAiOwnedRequest,
  type AiOwnedConfig,
  type AiOwnedRequestRuntime,
} from "../../src/main/library-request/ai";

const PROFILE_GLOBAL_ID = "ai_000000000000000000000001";
const PROFILE_CLAUDE_ID = "ai_000000000000000000000002";
const PROFILE_NOKEY_ID = "ai_000000000000000000000003";
const PROFILE_REMOTE_ID = "ai_000000000000000000000004";

function baseGlobalConfig(overrides?: Partial<AiOwnedConfig>): AiOwnedConfig {
  return {
    hasKey: true,
    activeProfileId: PROFILE_GLOBAL_ID,
    profiles: [
      {
        id: PROFILE_GLOBAL_ID,
        name: "Global OpenAI",
        apiFormat: "openai_chat",
        model: "gpt-4o-mini",
        baseUrl: "",
        hasCredential: true,
      },
      {
        id: PROFILE_CLAUDE_ID,
        name: "Work Claude",
        apiFormat: "anthropic",
        model: "claude-sonnet-4-5",
        baseUrl: "https://relay.example.test/anthropic",
        hasCredential: true,
      },
      {
        id: PROFILE_NOKEY_ID,
        name: "No Key Responses",
        apiFormat: "openai_responses",
        model: "gpt-4.1-mini",
        baseUrl: "",
        hasCredential: false,
      },
    ],
    apiFormat: "openai_chat",
    model: "gpt-4o-mini",
    baseUrl: "",
    descriptionEnabled: true,
    tagEnabled: true,
    ratingEnabled: false,
    analysisSettings: DEFAULT_AI_ANALYSIS_SETTINGS,
    concurrencyLimit: 4,
    maxAnalysisImageEdgePx: 2048,
    reliabilitySettings: DEFAULT_AI_RELIABILITY_SETTINGS,
    languages: ["zh-CN"],
    autoAnalyzeEnabled: false,
    disclaimerAccepted: true,
    ...overrides,
  };
}

function makeWireSettings(
  patch?: Partial<ReturnType<typeof toWireAiAnalysisSettings>>,
) {
  return {
    ...toWireAiAnalysisSettings(DEFAULT_AI_ANALYSIS_SETTINGS),
    ...patch,
  };
}

describe("library AI settings normalization & effective resolution", () => {
  it("treats null/empty overrides as inheriting global defaults", () => {
    const normalized = normalizeLibraryAiSettings({});
    expect(normalized).toMatchObject({
      version: 1,
      modelConfig: null,
      rulesConfig: null,
    });
    expect(hasLibraryAiOverrides(normalized)).toBe(false);
    expect(normalizeLibraryAiModelConfig(null)).toBeNull();
    expect(normalizeLibraryAiModelConfig({ profileId: null })).toEqual({
      profileId: null,
      modelOverride: null,
      maxAnalysisImageEdgePx: null,
    });
    expect(normalizeLibraryAiRulesConfig(null)).toBeNull();
    expect(normalizeLibraryAiRulesConfig({})).toMatchObject({
      enabledFields: { description: true, tags: true, rating: true },
      languages: ["zh-CN"],
      autoAnalyzeEnabled: false,
    });
  });

  it("clamps maxAnalysisImageEdgePx on modelConfig and normalizes custom rules", () => {
    const settings = normalizeLibraryAiSettings({
      modelConfig: {
        profileId: PROFILE_CLAUDE_ID,
        profileNameHint: "Work Claude",
        modelOverride: "claude-opus-4-1",
        maxAnalysisImageEdgePx: 99999,
      },
      rulesConfig: {
        languages: ["en"],
        enabledFields: { description: false, tags: true, rating: true },
        analysisSettings: makeWireSettings({
          maxTags: 12,
          outputStyle: "concise",
          customTagPrompt: "game props only",
        }),
        autoAnalyzeEnabled: true,
      },
    });
    expect(settings.modelConfig).toMatchObject({
      profileId: PROFILE_CLAUDE_ID,
      profileNameHint: "Work Claude",
      modelOverride: "claude-opus-4-1",
    });
    expect(settings.modelConfig?.maxAnalysisImageEdgePx).toBeLessThanOrEqual(4096);
    expect(settings.rulesConfig?.languages).toEqual(["en"]);
    expect(settings.rulesConfig?.enabledFields).toEqual({
      description: false,
      tags: true,
      rating: true,
    });
    expect(settings.rulesConfig?.autoAnalyzeEnabled).toBe(true);
    expect(hasLibraryAiOverrides(settings)).toBe(true);
  });

  it("resolves model-only override independently while keeping global rules", () => {
    const resolved = resolveEffectiveAiConfigForLibrary(
      baseGlobalConfig(),
      "lib-1",
      {
        version: 1,
        updatedAt: 1000,
        modelConfig: {
          profileId: PROFILE_CLAUDE_ID,
          profileNameHint: "Work Claude",
          modelOverride: "claude-3-7-sonnet",
          maxAnalysisImageEdgePx: 1024,
        },
        rulesConfig: null,
      },
    );
    expect(resolved.bindingStatus).toBe("ok");
    expect(resolved.resolvedProfileId).toBe(PROFILE_CLAUDE_ID);
    expect(resolved.effective.apiFormat).toBe("anthropic");
    expect(resolved.effective.model).toBe("claude-3-7-sonnet");
    expect(resolved.effective.baseUrl).toBe("https://relay.example.test/anthropic");
    expect(resolved.effective.hasKey).toBe(true);
    expect(resolved.effective.maxAnalysisImageEdgePx).toBe(1024);
    expect(resolved.effective.languages).toEqual(["zh-CN"]);
    expect(resolved.libraryBinding.enabledFields).toEqual({
      description: true,
      tags: true,
      rating: false,
    });
  });

  it("resolves rules-only override independently while keeping global model and edge", () => {
    const resolved = resolveEffectiveAiConfigForLibrary(
      baseGlobalConfig(),
      "lib-1",
      {
        version: 1,
        updatedAt: 2000,
        modelConfig: null,
        rulesConfig: {
          languages: ["ja"],
          enabledFields: { description: true, tags: false, rating: true },
          analysisSettings: makeWireSettings({
            outputStyle: "rigorous",
            ratingRubric: "strict QA rubric",
          }),
          autoAnalyzeEnabled: true,
        },
      },
    );
    expect(resolved.bindingStatus).toBe("ok");
    expect(resolved.resolvedProfileId).toBe(PROFILE_GLOBAL_ID);
    expect(resolved.effective.model).toBe("gpt-4o-mini");
    expect(resolved.effective.maxAnalysisImageEdgePx).toBe(2048);
    expect(resolved.effective.languages).toEqual(["ja"]);
    expect(resolved.libraryBinding.enabledFields).toEqual({
      description: true,
      tags: false,
      rating: true,
    });
    expect(resolved.effective.analysisSettings.outputStyle).toBe("rigorous");
    expect(resolved.effective.autoAnalyzeEnabled).toBe(true);
  });

  it("marks missing_profile and refuses fallback when synced library references unknown profile", () => {
    const resolved = resolveEffectiveAiConfigForLibrary(
      baseGlobalConfig(),
      "lib-synced",
      {
        version: 1,
        updatedAt: 3000,
        modelConfig: {
          profileId: PROFILE_REMOTE_ID,
          profileNameHint: "Studio Workstation GPU",
          modelOverride: null,
          maxAnalysisImageEdgePx: 1536,
        },
        rulesConfig: null,
      },
    );
    expect(resolved.bindingStatus).toBe("missing_profile");
    expect(resolved.boundProfileHint).toBe("Studio Workstation GPU");
    expect(resolved.resolvedProfileId).toBeNull();
    expect(resolved.effective.hasKey).toBe(false);
    expect(resolved.effective.maxAnalysisImageEdgePx).toBe(1536);
  });

  it("marks missing_credential when bound profile exists locally without API key", () => {
    const resolved = resolveEffectiveAiConfigForLibrary(
      baseGlobalConfig(),
      "lib-1",
      {
        version: 1,
        updatedAt: 4000,
        modelConfig: {
          profileId: PROFILE_NOKEY_ID,
          profileNameHint: "No Key Responses",
          modelOverride: null,
          maxAnalysisImageEdgePx: null,
        },
        rulesConfig: null,
      },
    );
    expect(resolved.bindingStatus).toBe("missing_credential");
    expect(resolved.resolvedProfileId).toBe(PROFILE_NOKEY_ID);
    expect(resolved.effective.hasKey).toBe(false);
  });

  it("keeps autoAnalyzeEnabled disabled when global disclaimer is not accepted", () => {
    const resolved = resolveEffectiveAiConfigForLibrary(
      baseGlobalConfig({ disclaimerAccepted: false }),
      "lib-1",
      {
        version: 1,
        updatedAt: 5000,
        modelConfig: null,
        rulesConfig: {
          enabledFields: { description: true, tags: true, rating: true },
          analysisSettings: makeWireSettings(),
          languages: ["zh-CN"],
          autoAnalyzeEnabled: true,
        },
      },
    );
    expect(resolved.effective.disclaimerAccepted).toBe(false);
    expect(resolved.effective.autoAnalyzeEnabled).toBe(false);
  });
});

describe("main AI owned requests with per-library config", () => {
  it("handles ai.library-config.get and ai.library-config.set using saveLibraryAiSettings hook", async () => {
    let saved: LibraryAiSettings = {
      version: 1,
      updatedAt: 0,
      modelConfig: null,
      rulesConfig: null,
    };
    const saveLibraryAiSettings = vi.fn(
      async (input: {
        libraryId: string;
        modelConfig: LibraryAiModelConfig | null;
        rulesConfig: LibraryAiRulesConfig | null;
      }) => {
        saved = normalizeLibraryAiSettings({
          modelConfig: input.modelConfig,
          rulesConfig: input.rulesConfig,
          updatedAt: Date.now(),
        });
        return saved;
      },
    );
    const rt: AiOwnedRequestRuntime = {
      loadAiConfig: () => baseGlobalConfig(),
      resolveLibraryAiConfig: async (libraryId) =>
        resolveEffectiveAiConfigForLibrary(baseGlobalConfig(), libraryId, saved),
      saveLibraryAiSettings,
      getDecryptedApiKey: () => "sk-global",
      getDecryptedProfileApiKey: (id) => (id === PROFILE_CLAUDE_ID ? "sk-claude" : "sk-global"),
      saveAiConfig: vi.fn(),
      saveConnectionProfile: vi.fn(() => PROFILE_GLOBAL_ID),
      activateConnectionProfile: vi.fn(),
      deleteConnectionProfile: vi.fn(),
      workerAvailable: () => true,
      requestWorker: vi.fn(async () => ({
        ok: false as const,
        error: { code: "INTERNAL_ERROR" as const, message: "unused" },
      })),
      processAiQueue: vi.fn(),
      logInfo: vi.fn(),
      logError: vi.fn(),
    };

    const setRes = await tryHandleAiOwnedRequest(
      {
        type: "ai.library-config.set.request",
        libraryId: "lib-1",
        modelConfig: {
          profileId: PROFILE_CLAUDE_ID,
          modelOverride: "claude-sonnet-4-5",
          maxAnalysisImageEdgePx: 1280,
        },
        rulesConfig: null,
      },
      rt,
    );
    expect(setRes).toMatchObject({
      ok: true,
      type: "ai.library-config.saved",
      libraryBinding: {
        libraryId: "lib-1",
        bindingStatus: "ok",
        resolvedProfileId: PROFILE_CLAUDE_ID,
        model: "claude-sonnet-4-5",
        maxAnalysisImageEdgePx: 1280,
      },
    });
    expect(saveLibraryAiSettings).toHaveBeenCalledTimes(1);

    const getRes = await tryHandleAiOwnedRequest(
      { type: "ai.config.get.request", libraryId: "lib-1" },
      rt,
    );
    expect(getRes).toMatchObject({
      ok: true,
      type: "ai.config.got",
      activeProfileId: PROFILE_GLOBAL_ID,
      libraryBinding: {
        libraryId: "lib-1",
        resolvedProfileId: PROFILE_CLAUDE_ID,
        model: "claude-sonnet-4-5",
        maxAnalysisImageEdgePx: 1280,
      },
    });
  });

  it("refuses assets.analyze when bound library profile is missing locally", async () => {
    const rt: AiOwnedRequestRuntime = {
      loadAiConfig: () => baseGlobalConfig(),
      resolveLibraryAiConfig: async (libraryId) =>
        resolveEffectiveAiConfigForLibrary(baseGlobalConfig(), libraryId, {
          version: 1,
          updatedAt: 1000,
          modelConfig: {
            profileId: PROFILE_REMOTE_ID,
            profileNameHint: "Remote",
            modelOverride: null,
            maxAnalysisImageEdgePx: null,
          },
          rulesConfig: null,
        }),
      getDecryptedApiKey: () => "sk-global",
      getDecryptedProfileApiKey: () => "sk-global",
      saveAiConfig: vi.fn(),
      saveConnectionProfile: vi.fn(() => PROFILE_GLOBAL_ID),
      activateConnectionProfile: vi.fn(),
      deleteConnectionProfile: vi.fn(),
      workerAvailable: () => true,
      requestWorker: vi.fn(),
      processAiQueue: vi.fn(),
      logInfo: vi.fn(),
      logError: vi.fn(),
    };

    const analyzeRes = await tryHandleAiOwnedRequest(
      {
        type: "assets.analyze.request",
        libraryId: "lib-1",
        assetIds: ["a1"],
      },
      rt,
    );
    expect(analyzeRes).toMatchObject({
      ok: false,
      error: { code: "AI_ANALYSIS_FAILED", reason: "AI_NOT_CONFIGURED" },
    });
    expect(rt.requestWorker).not.toHaveBeenCalled();
  });
});
