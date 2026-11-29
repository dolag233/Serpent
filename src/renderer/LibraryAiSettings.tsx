import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  normalizeAiAnalysisSettings,
  toWireAiAnalysisSettings,
  type AiAnalysisSettingsWire,
} from "../shared/ai-analysis-settings";
import {
  AI_API_FORMAT_LABELS,
  AI_LANGUAGE_OPTIONS,
  type AiApiFormat,
  type AiLanguageId,
} from "../shared/ai-endpoints";
import {
  normalizeLibraryAiModelConfig,
  normalizeLibraryAiRulesConfig,
  type LibraryAiBindingStatus,
  type LibraryAiModelConfig,
  type LibraryAiRulesConfig,
} from "../shared/ai-library-settings";
import type { LibraryAiEffectiveConfig } from "../shared/library-api";
import { AiAnalysisRulesFields } from "./AiAnalysisRulesFields";
import { useT } from "./i18n";
import { Icon } from "./Icons";
import { Select } from "./ui/primitives";

export interface GlobalAiProfileSummary {
  id: string;
  name: string;
  apiFormat: AiApiFormat;
  model: string;
  baseUrl: string;
  hasCredential: boolean;
}

export interface GlobalAiDefaultsSnapshot {
  profiles: GlobalAiProfileSummary[];
  activeProfileId: string | null;
  apiFormat: AiApiFormat | null;
  model: string | null;
  baseUrl: string;
  hasKey: boolean;
  maxAnalysisImageEdgePx: number;
  enabledFields: { description: boolean; tags: boolean; rating: boolean };
  analysisSettings: AiAnalysisSettingsWire;
  languages: AiLanguageId[];
  autoAnalyzeEnabled: boolean;
  disclaimerAccepted: boolean;
}

export interface LibraryAiSettingsCallbacks {
  getLibraryAiState(input: { libraryId: string }): Promise<
    | {
        ok: true;
        value: {
          global: GlobalAiDefaultsSnapshot;
          effective: LibraryAiEffectiveConfig;
        };
      }
    | { ok: false; message: string }
  >;
  saveLibraryAiConfig(input: {
    libraryId: string;
    modelConfig: LibraryAiModelConfig | null;
    rulesConfig: LibraryAiRulesConfig | null;
  }): Promise<
    | {
        ok: true;
        value: LibraryAiEffectiveConfig;
      }
    | { ok: false; message: string }
  >;
  testAiConnection(input: {
    profileId: string;
    apiFormat: AiApiFormat;
    model: string;
    baseUrl?: string;
  }): Promise<{ success: boolean; reason?: string }>;
  fetchAiModels(input: {
    profileId: string;
    apiFormat: AiApiFormat;
    baseUrl?: string;
  }): Promise<{ models: string[]; reason?: string }>;
}

const INHERIT_MODE = "inherit";
const CUSTOM_MODE = "custom";
const NO_AVAILABLE_MODELS_VALUE = "__no_available_models__";
type OverrideMode = typeof INHERIT_MODE | typeof CUSTOM_MODE;

function createRulesDraftFromGlobal(global: GlobalAiDefaultsSnapshot): LibraryAiRulesConfig {
  return {
    languages: global.languages.length > 0 ? [global.languages[0]!] : ["zh-CN"],
    enabledFields: {
      description: global.enabledFields.description,
      tags: global.enabledFields.tags,
      rating: global.enabledFields.rating,
    },
    analysisSettings: toWireAiAnalysisSettings(
      normalizeAiAnalysisSettings(global.analysisSettings),
    ),
    autoAnalyzeEnabled: global.autoAnalyzeEnabled,
  };
}

function stableModelSignature(config: LibraryAiModelConfig | null): string {
  if (!config) return "inherit";
  return JSON.stringify({
    profileId: config.profileId ?? null,
  });
}

function stableRulesSignature(config: LibraryAiRulesConfig | null): string {
  if (!config) return "inherit";
  return JSON.stringify(normalizeLibraryAiRulesConfig(config));
}

export function LibraryAiSettings({
  libraryId,
  callbacks,
  onOpenGlobalAiSettings,
  onSaved,
}: {
  libraryId: string;
  callbacks: LibraryAiSettingsCallbacks;
  onOpenGlobalAiSettings: () => void;
  onSaved?: (effective: LibraryAiEffectiveConfig) => void;
}): ReactNode {
  const t = useT();
  const [loadedLibraryId, setLoadedLibraryId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [loadErrorState, setLoadErrorState] = useState<{
    libraryId: string;
    message: string;
  } | null>(null);
  const [saveFeedback, setSaveFeedback] = useState<{
    libraryId: string;
    kind: "saved" | "error";
    text: string;
  } | null>(null);

  const [globalSnapshot, setGlobalSnapshot] = useState<GlobalAiDefaultsSnapshot | null>(null);
  const [savedModelConfig, setSavedModelConfig] = useState<LibraryAiModelConfig | null>(null);
  const [savedRulesConfig, setSavedRulesConfig] = useState<LibraryAiRulesConfig | null>(null);
  const [savedBindingStatus, setSavedBindingStatus] = useState<LibraryAiBindingStatus>("ok");
  const [savedBoundProfileHint, setSavedBoundProfileHint] = useState<string | undefined>(undefined);

  /** INHERIT_MODE or a concrete global profile ID (including missing remote ID if unresolved). */
  const [selectedModelValue, setSelectedModelValue] = useState<string>(INHERIT_MODE);
  const [rulesMode, setRulesMode] = useState<OverrideMode>(INHERIT_MODE);
  const [rulesDraft, setRulesDraft] = useState<LibraryAiRulesConfig | null>(null);

  const [testingConnection, setTestingConnection] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  const callbacksRef = useRef(callbacks);
  useEffect(() => {
    callbacksRef.current = callbacks;
  }, [callbacks]);

  const applyLoadedState = useCallback(
    (
      global: GlobalAiDefaultsSnapshot,
      effective: LibraryAiEffectiveConfig,
    ) => {
      const normalizedModel = normalizeLibraryAiModelConfig(effective.settings.modelConfig);
      const normalizedRules = normalizeLibraryAiRulesConfig(effective.settings.rulesConfig);

      setGlobalSnapshot(global);
      setSavedModelConfig(normalizedModel);
      setSavedRulesConfig(normalizedRules);
      setSavedBindingStatus(effective.bindingStatus);
      setSavedBoundProfileHint(effective.boundProfileHint);

      setSelectedModelValue(normalizedModel?.profileId ?? INHERIT_MODE);

      if (normalizedRules) {
        setRulesMode(CUSTOM_MODE);
        setRulesDraft(normalizedRules);
      } else {
        setRulesMode(INHERIT_MODE);
        setRulesDraft(createRulesDraftFromGlobal(global));
      }

      setTestResult(null);
      setLoadErrorState(null);
      setLoadedLibraryId(effective.libraryId);
    },
    [],
  );

  // Only fetch when switching libraries; avoid re-fetching on parent inline callback re-renders,
  // which previously reset local draft mode selections (e.g. "custom rules") back to inherit.
  useEffect(() => {
    let active = true;
    void callbacksRef.current.getLibraryAiState({ libraryId }).then((result) => {
      if (!active) return;
      if (!result.ok) {
        setLoadErrorState({
          libraryId,
          message: result.message,
        });
        return;
      }
      applyLoadedState(result.value.global, result.value.effective);
    });
    return () => {
      active = false;
    };
  }, [applyLoadedState, libraryId]);

  const loading = loadedLibraryId !== libraryId && loadErrorState?.libraryId !== libraryId;
  const loadError =
    loadErrorState?.libraryId === libraryId
      ? loadErrorState.message || t("settings.libraryAi.loadFailed")
      : null;
  const activeSaveFeedback = saveFeedback?.libraryId === libraryId ? saveFeedback : null;

  const profiles = globalSnapshot?.profiles ?? [];
  const activeGlobalProfile = profiles.find(
    (profile) => profile.id === globalSnapshot?.activeProfileId,
  );
  const selectedProfile =
    selectedModelValue === INHERIT_MODE
      ? undefined
      : profiles.find((profile) => profile.id === selectedModelValue);
  const selectedProfileMissing =
    selectedModelValue !== INHERIT_MODE &&
    Boolean(selectedModelValue) &&
    selectedProfile === undefined;

  const savedMissingHint =
    savedBoundProfileHint ||
    savedModelConfig?.profileNameHint ||
    savedModelConfig?.profileId ||
    t("settings.libraryAi.unnamedProfile");
  const missingHintText =
    selectedModelValue !== INHERIT_MODE && selectedModelValue === savedModelConfig?.profileId
      ? savedMissingHint
      : selectedModelValue || savedMissingHint;

  const effectiveDraftModelConfig: LibraryAiModelConfig | null =
    selectedModelValue === INHERIT_MODE
      ? null
      : {
          profileId: selectedProfile?.id ?? selectedModelValue,
          profileNameHint: selectedProfile?.name ?? (savedModelConfig?.profileNameHint || undefined),
          modelOverride: null,
          maxAnalysisImageEdgePx: null,
        };

  const effectiveDraftRulesConfig: LibraryAiRulesConfig | null =
    rulesMode === INHERIT_MODE
      ? null
      : rulesDraft ?? (globalSnapshot ? createRulesDraftFromGlobal(globalSnapshot) : null);

  const dirty =
    globalSnapshot !== null &&
    (stableModelSignature(savedModelConfig) !==
      stableModelSignature(effectiveDraftModelConfig) ||
      stableRulesSignature(savedRulesConfig) !==
        stableRulesSignature(effectiveDraftRulesConfig));

  const customModelInvalid =
    selectedModelValue !== INHERIT_MODE &&
    (!selectedProfile || !selectedProfile.id);

  const activeLanguageLabel = (() => {
    const id = globalSnapshot?.languages[0] ?? "zh-CN";
    const found = AI_LANGUAGE_OPTIONS.find((item) => item.id === id);
    if (!found) return id;
    return found.labelZh === found.labelEn
      ? found.labelEn
      : `${found.labelZh} / ${found.labelEn}`;
  })();

  const globalFieldLabels = globalSnapshot
    ? [
        globalSnapshot.enabledFields.description ? t("aiConfig.description") : null,
        globalSnapshot.enabledFields.tags ? t("aiConfig.tags") : null,
        globalSnapshot.enabledFields.rating ? t("aiConfig.rating") : null,
      ]
        .filter((item): item is string => Boolean(item))
        .join(" / ") || "-"
    : "-";

  async function handleTestConnection() {
    if (!selectedProfile || !selectedProfile.hasCredential || testingConnection) return;
    const modelToTest = selectedProfile.model.trim();
    if (!modelToTest) return;
    setTestingConnection(true);
    setTestResult(null);
    try {
      const result = await callbacksRef.current.testAiConnection({
        profileId: selectedProfile.id,
        apiFormat: selectedProfile.apiFormat,
        model: modelToTest,
        ...(selectedProfile.baseUrl.trim()
          ? { baseUrl: selectedProfile.baseUrl.trim() }
          : {}),
      });
      setTestResult({
        ok: result.success,
        text: result.success
          ? t("aiConfig.testOk")
          : (result.reason ?? t("aiConfig.testFailed")),
      });
    } finally {
      setTestingConnection(false);
    }
  }

  async function handleSave() {
    if (!globalSnapshot || busy || !dirty || customModelInvalid) return;
    setBusy(true);
    setSaveFeedback(null);
    try {
      const result = await callbacksRef.current.saveLibraryAiConfig({
        libraryId,
        modelConfig: effectiveDraftModelConfig,
        rulesConfig: effectiveDraftRulesConfig,
      });
      if (!result.ok) {
        setSaveFeedback({
          libraryId,
          kind: "error",
          text: result.message || t("settings.libraryAi.saveFailed"),
        });
        return;
      }
      applyLoadedState(globalSnapshot, result.value);
      setSaveFeedback({
        libraryId,
        kind: "saved",
        text: t("settings.libraryAi.saved"),
      });
      onSaved?.(result.value);
    } finally {
      setBusy(false);
    }
  }

  function handleResetAllToGlobal() {
    if (!globalSnapshot) return;
    setSelectedModelValue(INHERIT_MODE);
    setRulesMode(INHERIT_MODE);
    setRulesDraft(createRulesDraftFromGlobal(globalSnapshot));
    setTestResult(null);
    setSaveFeedback(null);
  }

  function updateCustomRulesDraft(patch: Partial<LibraryAiRulesConfig>) {
    setSaveFeedback(null);
    setRulesDraft((prev) => {
      const base =
        prev ??
        (globalSnapshot
          ? createRulesDraftFromGlobal(globalSnapshot)
          : {
              languages: ["zh-CN"],
              enabledFields: { description: true, tags: true, rating: true },
              analysisSettings: toWireAiAnalysisSettings(
                normalizeAiAnalysisSettings(undefined),
              ),
              autoAnalyzeEnabled: false,
            });
      return {
        ...base,
        ...patch,
      };
    });
  }

  const currentGlobalProfileLabel = activeGlobalProfile
    ? `${activeGlobalProfile.name} (${activeGlobalProfile.model || AI_API_FORMAT_LABELS[activeGlobalProfile.apiFormat]})`
    : globalSnapshot?.model
      ? globalSnapshot.model
      : t("settings.libraryAi.unconfigured");

  const modelSelectOptions = [
    {
      value: INHERIT_MODE,
      label: t("settings.libraryAi.modeInheritModel", {
        profile: currentGlobalProfileLabel,
      }),
    },
    ...(selectedProfileMissing
      ? [
          {
            value: selectedModelValue,
            label: t("settings.libraryAi.profileMissingOption", {
              name: missingHintText,
            }),
          },
        ]
      : []),
    ...(profiles.length === 0
      ? [
          {
            value: NO_AVAILABLE_MODELS_VALUE,
            label: t("settings.libraryAi.noAvailableModels"),
            disabled: true,
          },
        ]
      : profiles.map((profile) => {
          const modelLabel =
            profile.model.trim() || AI_API_FORMAT_LABELS[profile.apiFormat];
          const credSuffix = profile.hasCredential
            ? ""
            : ` · ${t("settings.libraryAi.noCredentialTag")}`;
          return {
            value: profile.id,
            label: `${profile.name} (${modelLabel})${credSuffix}`,
          };
        })),
  ];

  return (
    <>
      <div className="app-settings-page-heading library-ai-page-heading">
        <div className="library-ai-page-heading-copy">
          <h3>{t("settings.libraryAi.title")}</h3>
          <p>{t("settings.libraryAi.hint")}</p>
        </div>
        <button
          className="secondary-button library-ai-jump-button"
          onClick={onOpenGlobalAiSettings}
          type="button"
        >
          <span>{t("settings.libraryAi.openGlobalAiSettings")}</span>
          <Icon name="external-link" size={14} />
        </button>
      </div>

      {loading ? (
        <section className="app-settings-card library-ai-card">
          <div className="app-settings-row">
            <span className="app-settings-help-note">{t("common.loading")}</span>
          </div>
        </section>
      ) : loadError || !globalSnapshot ? (
        <section className="app-settings-card library-ai-card">
          <div className="app-settings-row">
            <p className="library-ai-alert is-danger" role="alert">
              {loadError ?? t("settings.libraryAi.loadFailed")}
            </p>
          </div>
        </section>
      ) : (
        <>
          <section className="app-settings-card library-ai-card">
            <div className="app-settings-row app-settings-row-stack">
              <div className="app-settings-row-copy">
                <strong>{t("settings.libraryAi.modelCardTitle")}</strong>
                <span>{t("settings.libraryAi.modelCardHint")}</span>
              </div>
              <Select
                aria-label={t("settings.libraryAi.modelCardTitle")}
                className="text-field"
                id="library-ai-profile-select"
                onValueChange={(value) => {
                  if (value === NO_AVAILABLE_MODELS_VALUE) return;
                  setSelectedModelValue(value);
                  setTestResult(null);
                  setSaveFeedback(null);
                }}
                options={modelSelectOptions}
                value={selectedModelValue}
                wrapperClassName="library-semantic-select"
              />
              {profiles.length === 0 ? (
                <p className="app-settings-help-note" role="status">
                  {t("settings.libraryAi.noAvailableModels")}
                </p>
              ) : null}
              {(selectedProfileMissing || savedBindingStatus === "missing_profile") &&
              selectedModelValue !== INHERIT_MODE &&
              (!selectedProfile || selectedModelValue === savedModelConfig?.profileId) ? (
                <p className="library-ai-alert is-danger" role="alert">
                  {t("settings.libraryAi.missingProfileWarning", {
                    name: missingHintText,
                  })}
                </p>
              ) : null}
              {selectedProfile && !selectedProfile.hasCredential ? (
                <p className="library-ai-alert is-warning" role="status">
                  {t("settings.libraryAi.missingCredentialWarning", {
                    name: selectedProfile.name,
                  })}
                </p>
              ) : null}
            </div>

            {selectedModelValue === INHERIT_MODE ? (
              <div className="app-settings-row app-settings-row-stack">
                <p className="app-settings-help-note">
                  {globalSnapshot.hasKey && globalSnapshot.model
                    ? t("settings.libraryAi.inheritedSummary", {
                        profile: activeGlobalProfile?.name ?? t("settings.libraryAi.unnamedProfile"),
                        model: globalSnapshot.model,
                      })
                    : t("settings.libraryAi.inheritedNoGlobal")}
                </p>
              </div>
            ) : selectedProfile && selectedProfile.hasCredential ? (
              <>
                <div className="app-settings-card-divider" />
                <div className="ai-config-test-cluster">
                  <button
                    className="secondary-button"
                    disabled={!selectedProfile.model.trim() || testingConnection}
                    onClick={() => void handleTestConnection()}
                    type="button"
                  >
                    {testingConnection
                      ? t("aiConfig.testing")
                      : t("aiConfig.testConnection")}
                  </button>
                  {testResult ? (
                    <span
                      className="ai-config-test-inline"
                      data-ok={testResult.ok ? "true" : "false"}
                      role="status"
                    >
                      {testResult.text}
                    </span>
                  ) : null}
                </div>
              </>
            ) : null}
          </section>

          <section className="app-settings-card library-ai-card">
            <div className="app-settings-row app-settings-row-stack">
              <div className="app-settings-row-copy">
                <strong>{t("settings.libraryAi.rulesCardTitle")}</strong>
                <span>{t("settings.libraryAi.rulesCardHint")}</span>
              </div>
              <Select
                aria-label={t("settings.libraryAi.rulesCardTitle")}
                className="text-field"
                onValueChange={(value) => {
                  const nextMode = value as OverrideMode;
                  setRulesMode(nextMode);
                  setSaveFeedback(null);
                  if (nextMode === CUSTOM_MODE && savedRulesConfig === null) {
                    setRulesDraft(createRulesDraftFromGlobal(globalSnapshot));
                  }
                }}
                options={[
                  {
                    value: INHERIT_MODE,
                    label: t("settings.libraryAi.modeInheritRules"),
                  },
                  {
                    value: CUSTOM_MODE,
                    label: t("settings.libraryAi.modeCustomRules"),
                  },
                ]}
                value={rulesMode}
                wrapperClassName="library-semantic-select"
              />
            </div>

            {rulesMode === INHERIT_MODE ? (
              <div className="app-settings-row app-settings-row-stack">
                <p className="app-settings-help-note">
                  {t("settings.libraryAi.inheritedRulesSummary", {
                    language: activeLanguageLabel,
                    fields: globalFieldLabels,
                    autoAnalyze: globalSnapshot.autoAnalyzeEnabled
                      ? t("settings.libraryAi.autoAnalyzeOn")
                      : t("settings.libraryAi.autoAnalyzeOff"),
                  })}
                </p>
              </div>
            ) : (
              <>
                <div className="app-settings-card-divider" />
                <div className="library-ai-form">
                  {(() => {
                    const currentRules =
                      rulesDraft ?? createRulesDraftFromGlobal(globalSnapshot);
                    const currentSettingsWire = toWireAiAnalysisSettings(
                      normalizeAiAnalysisSettings(currentRules.analysisSettings),
                    );
                    const currentFields = currentRules.enabledFields ?? {
                      description: true,
                      tags: true,
                      rating: true,
                    };
                    const currentLanguages: AiLanguageId[] =
                      currentRules.languages?.length
                        ? [currentRules.languages[0]!]
                        : ["zh-CN"];
                    const autoAnalyzeChecked =
                      currentRules.autoAnalyzeEnabled ??
                      globalSnapshot.autoAnalyzeEnabled;
                    return (
                      <>
                        <AiAnalysisRulesFields
                          analysisSettings={currentSettingsWire}
                          descriptionEnabled={currentFields.description}
                          forceExistingTags={currentSettingsWire.forceExistingTags}
                          idPrefix="library-ai-rules"
                          languages={currentLanguages}
                          onAnalysisSettingsChange={(nextWire) =>
                            updateCustomRulesDraft({
                              analysisSettings: toWireAiAnalysisSettings(
                                normalizeAiAnalysisSettings(nextWire),
                              ),
                            })
                          }
                          onCommitAnalysisSettingsPatch={(patch) => {
                            const mergedWire = {
                              ...currentSettingsWire,
                              ...patch,
                            };
                            updateCustomRulesDraft({
                              analysisSettings: toWireAiAnalysisSettings(
                                normalizeAiAnalysisSettings(mergedWire),
                              ),
                            });
                          }}
                          onDescriptionEnabledChange={(description) =>
                            updateCustomRulesDraft({
                              enabledFields: { ...currentFields, description },
                            })
                          }
                          onForceExistingTagsChange={(forceExistingTags) =>
                            updateCustomRulesDraft({
                              analysisSettings: toWireAiAnalysisSettings(
                                normalizeAiAnalysisSettings({
                                  ...currentSettingsWire,
                                  forceExistingTags,
                                }),
                              ),
                            })
                          }
                          onLanguagesChange={(languages) =>
                            updateCustomRulesDraft({ languages })
                          }
                          onRatingEnabledChange={(rating) =>
                            updateCustomRulesDraft({
                              enabledFields: { ...currentFields, rating },
                            })
                          }
                          onTagsEnabledChange={(tags) =>
                            updateCustomRulesDraft({
                              enabledFields: { ...currentFields, tags },
                            })
                          }
                          ratingEnabled={currentFields.rating}
                          showSectionTitle={false}
                          tagsEnabled={currentFields.tags}
                        />
                        <div className="ai-config-consent">
                          <label
                            className="ai-config-check-row"
                            data-disabled={!globalSnapshot.disclaimerAccepted || undefined}
                          >
                            <input
                              checked={autoAnalyzeChecked}
                              disabled={!globalSnapshot.disclaimerAccepted}
                              onChange={(e) =>
                                updateCustomRulesDraft({
                                  autoAnalyzeEnabled: e.target.checked,
                                })
                              }
                              type="checkbox"
                            />
                            {t("aiConfig.autoAnalyze")}
                          </label>
                          {!globalSnapshot.disclaimerAccepted ? (
                            <p className="ai-config-hint">
                              {t("settings.libraryAi.autoAnalyzeDisclaimerHint")}
                            </p>
                          ) : null}
                        </div>
                      </>
                    );
                  })()}
                </div>
              </>
            )}
          </section>

          {activeSaveFeedback ? (
            <p
              className={
                activeSaveFeedback.kind === "error"
                  ? "library-ai-alert is-danger"
                  : "app-settings-help-note library-semantic-notice"
              }
              role="status"
            >
              {activeSaveFeedback.text}
            </p>
          ) : null}

          <div className="library-settings-gitignore-actions library-ai-actions">
            <button
              className="secondary-button"
              disabled={busy || (selectedModelValue === INHERIT_MODE && rulesMode === INHERIT_MODE)}
              onClick={handleResetAllToGlobal}
              type="button"
            >
              {t("settings.libraryAi.resetAllToGlobal")}
            </button>
            <button
              className="primary-button"
              disabled={busy || !dirty || customModelInvalid}
              onClick={() => void handleSave()}
              type="button"
            >
              {busy ? t("common.saving") : t("settings.libraryAi.save")}
            </button>
          </div>
        </>
      )}
    </>
  );
}
