import {
  DEFAULT_AI_ANALYSIS_SETTINGS,
  normalizeAiAnalysisSettings,
  toWireAiAnalysisSettings,
  type AiAnalysisSettingsWire,
} from './ai-analysis-settings';
import { normalizeAiAnalysisImageEdgePx } from './ai-analysis-image';
import {
  DEFAULT_AI_LANGUAGES,
  normalizeAiLanguages,
  type AiLanguageId,
} from './ai-endpoints';

export type LibraryAiModelConfig = {
  /** Global AI profile id; null uses the current global active profile. */
  profileId: string | null;
  /** Last known profile display name for clearer missing-profile diagnostics across devices. */
  profileNameHint?: string;
  /** Optional model id override on top of the selected (or global) profile. */
  modelOverride: string | null;
  /** Max image edge px bound to this model override (null = inherit global). */
  maxAnalysisImageEdgePx: number | null;
};

export type LibraryAiRulesConfig = {
  enabledFields: {
    description: boolean;
    tags: boolean;
    rating: boolean;
  };
  analysisSettings: AiAnalysisSettingsWire;
  languages: AiLanguageId[];
  autoAnalyzeEnabled: boolean;
};

export type LibraryAiSettings = {
  version: 1;
  /** Epoch ms of last modification; used for last-write-wins sync reconciliation. */
  updatedAt: number;
  /** null = inherit global AI connection/model & maxAnalysisImageEdgePx. */
  modelConfig: LibraryAiModelConfig | null;
  /** null = inherit global rules, languages, field toggles, and autoAnalyze. */
  rulesConfig: LibraryAiRulesConfig | null;
};

export type LibraryAiBindingStatus = 'ok' | 'missing_profile' | 'missing_credential';

export const DEFAULT_LIBRARY_AI_SETTINGS: LibraryAiSettings = {
  version: 1,
  updatedAt: 0,
  modelConfig: null,
  rulesConfig: null,
};

const AI_PROFILE_ID_RE = /^ai_[a-f0-9]{24}$/u;

function asRecord(input: unknown): Record<string, unknown> {
  return input && typeof input === 'object' && !Array.isArray(input)
    ? input as Record<string, unknown>
    : {};
}

export function normalizeLibraryAiModelConfig(
  raw: unknown,
): LibraryAiModelConfig | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) return null;
  const source = raw as Record<string, unknown>;
  const rawProfileId = typeof source.profileId === 'string' ? source.profileId.trim() : '';
  const profileId = AI_PROFILE_ID_RE.test(rawProfileId) ? rawProfileId : null;
  const rawHint = typeof source.profileNameHint === 'string' ? source.profileNameHint.trim() : '';
  const profileNameHint = rawHint ? rawHint.slice(0, 80) : undefined;
  const rawModel = typeof source.modelOverride === 'string' ? source.modelOverride.trim() : '';
  const modelOverride = rawModel ? rawModel.slice(0, 255) : null;
  const maxAnalysisImageEdgePx =
    source.maxAnalysisImageEdgePx === null || source.maxAnalysisImageEdgePx === undefined
      ? null
      : normalizeAiAnalysisImageEdgePx(source.maxAnalysisImageEdgePx);
  return {
    profileId,
    ...(profileNameHint ? { profileNameHint } : {}),
    modelOverride,
    maxAnalysisImageEdgePx,
  };
}

export function normalizeLibraryAiRulesConfig(
  raw: unknown,
): LibraryAiRulesConfig | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) return null;
  const source = raw as Record<string, unknown>;
  const fieldsSource = asRecord(source.enabledFields);
  const analysisSource = asRecord(source.analysisSettings);
  const description = typeof fieldsSource.description === 'boolean' ? fieldsSource.description : true;
  const tags = typeof fieldsSource.tags === 'boolean' ? fieldsSource.tags : true;
  const rating = typeof fieldsSource.rating === 'boolean' ? fieldsSource.rating : true;
  const analysisSettings = toWireAiAnalysisSettings(
    normalizeAiAnalysisSettings({
      ...DEFAULT_AI_ANALYSIS_SETTINGS,
      ...analysisSource,
      descriptionEnabled: description,
      tagEnabled: tags,
      ratingEnabled: rating,
    }),
  );
  const languages = normalizeAiLanguages(source.languages ?? DEFAULT_AI_LANGUAGES);
  const autoAnalyzeEnabled = source.autoAnalyzeEnabled === true;
  return {
    enabledFields: { description, tags, rating },
    analysisSettings,
    languages,
    autoAnalyzeEnabled,
  };
}

export function normalizeLibraryAiSettings(raw: unknown): LibraryAiSettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_LIBRARY_AI_SETTINGS };
  }
  const source = raw as Record<string, unknown>;
  const updatedAt =
    typeof source.updatedAt === 'number' && Number.isFinite(source.updatedAt) && source.updatedAt >= 0
      ? Math.trunc(source.updatedAt)
      : 0;
  return {
    version: 1,
    updatedAt,
    modelConfig: normalizeLibraryAiModelConfig(source.modelConfig),
    rulesConfig: normalizeLibraryAiRulesConfig(source.rulesConfig),
  };
}

export function hasLibraryAiOverrides(settings: LibraryAiSettings): boolean {
  return settings.modelConfig !== null || settings.rulesConfig !== null;
}
