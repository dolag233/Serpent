import { normalizeAiAnalysisSettings, toWireAiAnalysisSettings } from "../shared/ai-analysis-settings";
import type {
  LibraryAiBindingStatus,
  LibraryAiSettings,
} from "../shared/ai-library-settings";
import type { LibraryAiEffectiveConfig } from "../shared/library-api";
import type { AiOwnedConfig } from "./library-request/ai";

export type ResolvedLibraryAiRuntimeConfig = {
  effective: AiOwnedConfig;
  resolvedProfileId: string | null;
  bindingStatus: LibraryAiBindingStatus;
  boundProfileHint?: string;
  libraryBinding: LibraryAiEffectiveConfig;
};

/**
 * Merges global AI connection profiles & preferences with optional per-library
 * overrides (`modelConfig` and `rulesConfig` inherit independently).
 *
 * When a library binds an explicit `profileId` that is missing on this device
 * (e.g. synced from another computer or deleted globally), resolution sets
 * `hasKey: false` and `bindingStatus: "missing_profile"` rather than silently
 * running against another profile.
 */
export function resolveEffectiveAiConfigForLibrary(
  globalConfig: AiOwnedConfig,
  libraryId: string,
  librarySettings: LibraryAiSettings,
): ResolvedLibraryAiRuntimeConfig {
  const modelCfg = librarySettings.modelConfig;
  const rulesCfg = librarySettings.rulesConfig;

  let resolvedProfileId = globalConfig.activeProfileId;
  let apiFormat = globalConfig.apiFormat;
  let model = globalConfig.model;
  let baseUrl = globalConfig.baseUrl;
  let hasKey = globalConfig.hasKey;
  let bindingStatus: LibraryAiBindingStatus = globalConfig.hasKey
    ? "ok"
    : "missing_credential";
  let boundProfileHint: string | undefined;

  if (modelCfg !== null) {
    if (modelCfg.profileId === null) {
      resolvedProfileId = globalConfig.activeProfileId;
      apiFormat = globalConfig.apiFormat;
      model = modelCfg.modelOverride?.trim() || globalConfig.model;
      baseUrl = globalConfig.baseUrl;
      hasKey = globalConfig.hasKey;
      bindingStatus = globalConfig.hasKey ? "ok" : "missing_credential";
    } else {
      const bound = globalConfig.profiles.find(
        (profile) => profile.id === modelCfg.profileId,
      );
      if (!bound) {
        resolvedProfileId = null;
        apiFormat = globalConfig.apiFormat;
        model = modelCfg.modelOverride?.trim() || globalConfig.model;
        baseUrl = "";
        hasKey = false;
        bindingStatus = "missing_profile";
        boundProfileHint = modelCfg.profileNameHint;
      } else {
        resolvedProfileId = bound.id;
        apiFormat = bound.apiFormat;
        model = modelCfg.modelOverride?.trim() || bound.model;
        baseUrl = bound.baseUrl;
        hasKey = bound.hasCredential;
        bindingStatus = bound.hasCredential ? "ok" : "missing_credential";
      }
    }
  }

  const maxAnalysisImageEdgePx =
    modelCfg?.maxAnalysisImageEdgePx ?? globalConfig.maxAnalysisImageEdgePx;

  const descriptionEnabled =
    rulesCfg?.enabledFields.description ?? globalConfig.descriptionEnabled;
  const tagEnabled = rulesCfg?.enabledFields.tags ?? globalConfig.tagEnabled;
  const ratingEnabled =
    rulesCfg?.enabledFields.rating ?? globalConfig.ratingEnabled;
  const analysisSettings = rulesCfg
    ? normalizeAiAnalysisSettings({
        ...rulesCfg.analysisSettings,
        descriptionEnabled,
        tagEnabled,
        ratingEnabled,
      })
    : globalConfig.analysisSettings;
  const languages = rulesCfg ? rulesCfg.languages : globalConfig.languages;
  const autoAnalyzeEnabled = globalConfig.disclaimerAccepted
    ? (rulesCfg ? rulesCfg.autoAnalyzeEnabled : globalConfig.autoAnalyzeEnabled)
    : false;

  const effective: AiOwnedConfig = {
    ...globalConfig,
    activeProfileId: resolvedProfileId,
    apiFormat,
    model,
    baseUrl,
    hasKey,
    descriptionEnabled,
    tagEnabled,
    ratingEnabled,
    analysisSettings,
    languages,
    maxAnalysisImageEdgePx,
    autoAnalyzeEnabled,
  };

  const libraryBinding: LibraryAiEffectiveConfig = {
    libraryId,
    settings: librarySettings,
    bindingStatus,
    ...(boundProfileHint ? { boundProfileHint } : {}),
    resolvedProfileId,
    apiFormat: bindingStatus === "missing_profile" ? null : apiFormat,
    model: model || null,
    baseUrl,
    hasKey,
    maxAnalysisImageEdgePx,
    enabledFields: {
      description: descriptionEnabled,
      tags: tagEnabled,
      rating: ratingEnabled,
    },
    analysisSettings: toWireAiAnalysisSettings(analysisSettings),
    languages,
    autoAnalyzeEnabled,
    disclaimerAccepted: globalConfig.disclaimerAccepted,
  };

  return {
    effective,
    resolvedProfileId,
    bindingStatus,
    ...(boundProfileHint ? { boundProfileHint } : {}),
    libraryBinding,
  };
}
