import {
  normalizeAiAnalysisSettings,
  toWireAiAnalysisSettings,
  type AiAnalysisSettingsWire,
} from "../shared/ai-analysis-settings";
import type { AiApiFormat, AiLanguageId } from "../shared/ai-endpoints";
import type { SerpentLibraryApi } from "../shared/library-api";

export interface AiConfigPersistDraft {
  apiFormat: AiApiFormat;
  model: string;
  baseUrl: string;
  apiKey: string;
  hasKey: boolean;
  descriptionEnabled: boolean;
  tagsEnabled: boolean;
  ratingEnabled: boolean;
  forceExistingTags: boolean;
  analysisSettings: AiAnalysisSettingsWire;
  languages: AiLanguageId[];
  concurrencyLimit: number;
  maxAnalysisImageEdgePx: number;
  autoAnalyzeEnabled: boolean;
  disclaimerAccepted: boolean;
}

export interface AiConfigPersistOverrides {
  descriptionEnabled?: boolean;
  tagsEnabled?: boolean;
  ratingEnabled?: boolean;
  forceExistingTags?: boolean;
  languages?: AiLanguageId[];
  autoAnalyzeEnabled?: boolean;
  disclaimerAccepted?: boolean;
  maxAnalysisImageEdgePx?: number;
  concurrencyLimit?: number;
  analysisSettings?: Partial<AiAnalysisSettingsWire>;
}

/**
 * Merges the synchronous UI draft ref with explicit overrides and normalizes
 * analysis settings so every `setAiConfig` call carries consistent preferences
 * (including keeping `autoAnalyzeEnabled` false until disclaimer acceptance).
 */
export function buildAiConfigSetInput(
  draft: AiConfigPersistDraft,
  overrides: AiConfigPersistOverrides = {},
) {
  const description = overrides.descriptionEnabled ?? draft.descriptionEnabled;
  const tags = overrides.tagsEnabled ?? draft.tagsEnabled;
  const rating = overrides.ratingEnabled ?? draft.ratingEnabled;
  const forceExistingTags =
    overrides.forceExistingTags ?? draft.forceExistingTags;
  const disclaimerAccepted =
    overrides.disclaimerAccepted ?? draft.disclaimerAccepted;
  const autoAnalyzeEnabled = disclaimerAccepted
    ? (overrides.autoAnalyzeEnabled ?? draft.autoAnalyzeEnabled)
    : false;
  const languages = overrides.languages ?? draft.languages;

  const analysisSettings = toWireAiAnalysisSettings(
    normalizeAiAnalysisSettings({
      ...draft.analysisSettings,
      ...overrides.analysisSettings,
      descriptionEnabled: description,
      tagEnabled: tags,
      ratingEnabled: rating,
      forceExistingTags,
    }),
  );

  return {
    enabledFields: {
      description,
      tags,
      rating,
    },
    analysisSettings,
    languages: (languages.length > 0 ? [languages[0]!] : ["zh-CN"]) as AiLanguageId[],
    concurrencyLimit: overrides.concurrencyLimit ?? draft.concurrencyLimit,
    maxAnalysisImageEdgePx:
      overrides.maxAnalysisImageEdgePx ?? draft.maxAnalysisImageEdgePx,
    autoAnalyzeEnabled,
    disclaimerAccepted,
  };
}

export type SaveAiConfigProfileParams = {
  profileDraftId: string | null;
  profileName: string;
  apiFormat: AiApiFormat;
  model: string;
  baseUrl: string;
  apiKey: string;
};

/**
 * Saves both the connection profile (`saveAiProfile`) and analysis preferences
 * (`setAiConfig`, including custom prompts, style, language, and field toggles)
 * when the user clicks Save in AI settings.
 */
export async function saveAiConfigAndPreferences(
  api: Pick<SerpentLibraryApi, "saveAiProfile" | "setAiConfig">,
  profile: SaveAiConfigProfileParams,
  draft: AiConfigPersistDraft,
) {
  const trimmedApiKey = profile.apiKey.trim();
  const savedProfile = await api.saveAiProfile({
    ...(profile.profileDraftId ? { id: profile.profileDraftId } : {}),
    name: profile.profileName,
    apiFormat: profile.apiFormat,
    model: profile.model.trim(),
    baseUrl: profile.baseUrl.trim(),
    ...(trimmedApiKey ? { apiKey: trimmedApiKey } : {}),
  });
  if (!savedProfile.ok) {
    return { ok: false as const, error: savedProfile.error };
  }

  const savedPreferences = await api.setAiConfig(buildAiConfigSetInput(draft));
  if (!savedPreferences.ok) {
    return { ok: false as const, error: savedPreferences.error };
  }

  return { ok: true as const, profile: savedProfile.value };
}
