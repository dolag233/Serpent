import { useRef } from "react";
import {
  AI_OUTPUT_STYLES,
  DEFAULT_AI_DESCRIPTION_STRUCTURE,
  DEFAULT_AI_RATING_RUBRIC,
  DEFAULT_AI_TAG_PROMPT,
  normalizeAiMaxDescriptionCharsZh,
  normalizeAiMaxDescriptionWordsEn,
  normalizeAiMaxTags,
  type AiAnalysisSettingsWire,
  type AiOutputStyle,
} from "../shared/ai-analysis-settings";
import { normalizeAiAnalysisImageEdgePx } from "../shared/ai-analysis-image";
import { normalizeAiAnalysisConcurrency } from "../shared/ai-concurrency";
import {
  AI_LANGUAGE_OPTIONS,
  type AiLanguageId,
} from "../shared/ai-endpoints";
import { Icon } from "./Icons";
import { AiConfigNumberInput } from "./ai-config-number-input";
import { iconActionAttrs } from "./icon-action-attrs";
import { useT } from "./i18n";
import { Select } from "./ui/primitives/Select";

export type AiPromptFieldName =
  | "customTagPrompt"
  | "ratingRubric"
  | "customDescriptionPrompt";

const OUTPUT_STYLE_LABEL_KEY: Record<
  AiOutputStyle,
  "aiConfig.styleNormal" | "aiConfig.styleConcise" | "aiConfig.styleRigorous"
> = {
  normal: "aiConfig.styleNormal",
  concise: "aiConfig.styleConcise",
  rigorous: "aiConfig.styleRigorous",
};

export interface AiAnalysisRulesFieldsProps {
  idPrefix?: string;
  showSectionTitle?: boolean;
  languages: AiLanguageId[];
  descriptionEnabled: boolean;
  tagsEnabled: boolean;
  ratingEnabled: boolean;
  forceExistingTags: boolean;
  analysisSettings: AiAnalysisSettingsWire;
  concurrencyLimit?: number;
  maxAnalysisImageEdgePx?: number;
  dirtyPromptFieldsRef?: React.MutableRefObject<Set<AiPromptFieldName>>;
  onLanguagesChange: (value: AiLanguageId[]) => void;
  onDescriptionEnabledChange: (value: boolean) => void;
  onTagsEnabledChange: (value: boolean) => void;
  onRatingEnabledChange: (value: boolean) => void;
  onForceExistingTagsChange: (value: boolean) => void;
  onAnalysisSettingsChange: (value: AiAnalysisSettingsWire) => void;
  onCommitAnalysisSettingsPatch?: (
    patch: Partial<AiAnalysisSettingsWire>,
  ) => void;
  onConcurrencyLimitChange?: (value: number) => void;
  onMaxAnalysisImageEdgePxChange?: (value: number) => void;
}

export function AiAnalysisRulesFields({
  idPrefix = "ai-config",
  showSectionTitle = true,
  languages,
  descriptionEnabled,
  tagsEnabled,
  ratingEnabled,
  forceExistingTags,
  analysisSettings,
  concurrencyLimit,
  maxAnalysisImageEdgePx,
  dirtyPromptFieldsRef: externalDirtyPromptFieldsRef,
  onLanguagesChange,
  onDescriptionEnabledChange,
  onTagsEnabledChange,
  onRatingEnabledChange,
  onForceExistingTagsChange,
  onAnalysisSettingsChange,
  onCommitAnalysisSettingsPatch,
  onConcurrencyLimitChange,
  onMaxAnalysisImageEdgePxChange,
}: AiAnalysisRulesFieldsProps) {
  const t = useT();
  const internalDirtyPromptFieldsRef = useRef<Set<AiPromptFieldName>>(new Set());
  const dirtyPromptFieldsRef = externalDirtyPromptFieldsRef ?? internalDirtyPromptFieldsRef;
  const language = languages[0] ?? "zh-CN";

  function patchSettings(patch: Partial<AiAnalysisSettingsWire>) {
    onAnalysisSettingsChange({ ...analysisSettings, ...patch });
  }

  function commitAnalysisSettingsPatch(
    patch: Partial<AiAnalysisSettingsWire>,
  ) {
    if (onCommitAnalysisSettingsPatch) {
      onCommitAnalysisSettingsPatch(patch);
      return;
    }
    patchSettings(patch);
  }

  function updatePromptDraft(field: AiPromptFieldName, value: string) {
    dirtyPromptFieldsRef.current.add(field);
    patchSettings({ [field]: value });
  }

  function commitPromptOnBlur(field: AiPromptFieldName, value: string) {
    if (!dirtyPromptFieldsRef.current.has(field)) return;
    dirtyPromptFieldsRef.current.delete(field);
    commitAnalysisSettingsPatch({ [field]: value });
  }

  function resetPromptToDefault(field: AiPromptFieldName, defaultValue: string) {
    dirtyPromptFieldsRef.current.delete(field);
    patchSettings({ [field]: defaultValue });
    onCommitAnalysisSettingsPatch?.({ [field]: defaultValue });
  }

  function renderPromptLabelRow(input: {
    htmlFor: string;
    label: string;
    field: AiPromptFieldName;
    value: string;
    defaultValue: string;
    disabled: boolean;
  }) {
    const modified = input.value.trim() !== input.defaultValue;
    return (
      <div className="ai-config-field-label-row">
        <label className="micro-label" htmlFor={input.htmlFor}>
          {input.label}
        </label>
        {modified ? (
          <button
            className="tiny-action ai-config-prompt-reset"
            disabled={input.disabled}
            onClick={() => resetPromptToDefault(input.field, input.defaultValue)}
            type="button"
            {...iconActionAttrs(t("aiConfig.resetDefaultPrompt"))}
          >
            <Icon name="undo" size={13} />
          </button>
        ) : null}
      </div>
    );
  }

  return (
    <>
      {showSectionTitle ? (
        <div className="micro-label ai-config-section-title">
          {t("aiConfig.analysisBehavior")}
        </div>
      ) : null}
      <div className="editor-field ai-config-field">
        <label className="micro-label" htmlFor={`${idPrefix}-language`}>
          {t("aiConfig.language")}
        </label>
        <Select
          className="text-field ai-config-input"
          id={`${idPrefix}-language`}
          onValueChange={(value) => onLanguagesChange([value as AiLanguageId])}
          options={AI_LANGUAGE_OPTIONS.map((option) => ({
            value: option.id,
            label:
              option.labelZh === option.labelEn
                ? option.labelEn
                : `${option.labelZh} / ${option.labelEn}`,
          }))}
          value={language}
        />
        <p className="ai-config-hint">{t("aiConfig.languageHint")}</p>
      </div>
      <div className="ai-config-switches">
        <span className="micro-label ai-config-switches-title">
          {t("aiConfig.fieldSwitches")}
        </span>
        <div className="ai-config-switches-row">
          {(
            [
              {
                key: "description",
                label: t("aiConfig.description"),
                state: descriptionEnabled,
                setter: onDescriptionEnabledChange,
              },
              {
                key: "tags",
                label: t("aiConfig.tags"),
                state: tagsEnabled,
                setter: onTagsEnabledChange,
              },
              {
                key: "rating",
                label: t("aiConfig.rating"),
                state: ratingEnabled,
                setter: onRatingEnabledChange,
              },
              {
                key: "forceTags",
                label: t("aiConfig.forceExistingTags"),
                state: forceExistingTags,
                setter: onForceExistingTagsChange,
              },
            ] as const
          ).map((field) => (
            <label className="ai-config-check-row" key={field.key}>
              <input
                checked={field.state}
                onChange={(e) => field.setter(e.target.checked)}
                type="checkbox"
              />
              {field.label}
            </label>
          ))}
        </div>
      </div>
      <details className="ai-config-advanced">
        <summary className="ai-config-advanced-summary">
          {t("aiConfig.advanced")}
        </summary>
        <div className="ai-config-advanced-body">
          {typeof concurrencyLimit === "number" && onConcurrencyLimitChange ? (
            <div className="editor-field ai-config-field">
              <label
                className="micro-label"
                htmlFor={`${idPrefix}-concurrency-limit`}
              >
                {t("aiConfig.concurrencyLimit")}
              </label>
              <AiConfigNumberInput
                id={`${idPrefix}-concurrency-limit`}
                normalize={normalizeAiAnalysisConcurrency}
                onCommit={onConcurrencyLimitChange}
                value={concurrencyLimit}
              />
              <p className="ai-config-hint">{t("aiConfig.concurrencyLimitHint")}</p>
            </div>
          ) : null}
          {typeof maxAnalysisImageEdgePx === "number" &&
          onMaxAnalysisImageEdgePxChange ? (
            <div className="editor-field ai-config-field">
              <label
                className="micro-label"
                htmlFor={`${idPrefix}-max-image-edge`}
              >
                {t("aiConfig.maxAnalysisImageEdge")}
              </label>
              <AiConfigNumberInput
                id={`${idPrefix}-max-image-edge`}
                normalize={normalizeAiAnalysisImageEdgePx}
                onCommit={onMaxAnalysisImageEdgePxChange}
                value={maxAnalysisImageEdgePx}
              />
              <p className="ai-config-hint">
                {t("aiConfig.maxAnalysisImageEdgeHint")}
              </p>
            </div>
          ) : null}
          <div
            className={`editor-field ai-config-field${tagsEnabled ? "" : " is-disabled"}`}
          >
            <label className="micro-label" htmlFor={`${idPrefix}-max-tags`}>
              {t("aiConfig.maxTags")}
            </label>
            <AiConfigNumberInput
              disabled={!tagsEnabled}
              id={`${idPrefix}-max-tags`}
              normalize={normalizeAiMaxTags}
              onCommit={(maxTags) => commitAnalysisSettingsPatch({ maxTags })}
              value={analysisSettings.maxTags}
            />
          </div>
          <div
            className={`editor-field ai-config-field${tagsEnabled ? "" : " is-disabled"}`}
          >
            {renderPromptLabelRow({
              htmlFor: `${idPrefix}-custom-tag-prompt`,
              label: t("aiConfig.customTagPrompt"),
              field: "customTagPrompt",
              value: analysisSettings.customTagPrompt,
              defaultValue: DEFAULT_AI_TAG_PROMPT,
              disabled: !tagsEnabled,
            })}
            <textarea
              className="text-field ai-config-input ai-config-textarea"
              disabled={!tagsEnabled}
              id={`${idPrefix}-custom-tag-prompt`}
              maxLength={4000}
              onBlur={(e) =>
                commitPromptOnBlur("customTagPrompt", e.target.value)
              }
              onChange={(e) =>
                updatePromptDraft("customTagPrompt", e.target.value)
              }
              rows={3}
              value={analysisSettings.customTagPrompt}
            />
            <p className="ai-config-hint">
              {t("aiConfig.customTagPromptHint")}
            </p>
          </div>
          <div
            className={`ai-config-advanced-row${descriptionEnabled ? "" : " is-disabled"}`}
          >
            <div className="editor-field ai-config-field">
              <label
                className="micro-label"
                htmlFor={`${idPrefix}-max-desc-zh`}
              >
                {t("aiConfig.maxDescriptionCharsZh")}
              </label>
              <AiConfigNumberInput
                disabled={!descriptionEnabled}
                id={`${idPrefix}-max-desc-zh`}
                normalize={normalizeAiMaxDescriptionCharsZh}
                onCommit={(maxDescriptionCharsZh) =>
                  commitAnalysisSettingsPatch({ maxDescriptionCharsZh })
                }
                value={analysisSettings.maxDescriptionCharsZh}
              />
            </div>
            <div className="editor-field ai-config-field">
              <label
                className="micro-label"
                htmlFor={`${idPrefix}-max-desc-en`}
              >
                {t("aiConfig.maxDescriptionWordsEn")}
              </label>
              <AiConfigNumberInput
                disabled={!descriptionEnabled}
                id={`${idPrefix}-max-desc-en`}
                normalize={normalizeAiMaxDescriptionWordsEn}
                onCommit={(maxDescriptionWordsEn) =>
                  commitAnalysisSettingsPatch({ maxDescriptionWordsEn })
                }
                value={analysisSettings.maxDescriptionWordsEn}
              />
            </div>
          </div>
          <div className="editor-field ai-config-field">
            <label className="micro-label" htmlFor={`${idPrefix}-output-style`}>
              {t("aiConfig.outputStyle")}
            </label>
            <Select
              className="text-field ai-config-input"
              id={`${idPrefix}-output-style`}
              onValueChange={(value) =>
                commitAnalysisSettingsPatch({
                  outputStyle: value as AiOutputStyle,
                })
              }
              options={AI_OUTPUT_STYLES.map((style) => ({
                value: style,
                label: t(OUTPUT_STYLE_LABEL_KEY[style]),
              }))}
              value={analysisSettings.outputStyle}
            />
          </div>
          <div
            className={`editor-field ai-config-field${ratingEnabled ? "" : " is-disabled"}`}
          >
            {renderPromptLabelRow({
              htmlFor: `${idPrefix}-rating-rubric`,
              label: t("aiConfig.ratingRubric"),
              field: "ratingRubric",
              value: analysisSettings.ratingRubric,
              defaultValue: DEFAULT_AI_RATING_RUBRIC,
              disabled: !ratingEnabled,
            })}
            <textarea
              className="text-field ai-config-input ai-config-textarea"
              disabled={!ratingEnabled}
              id={`${idPrefix}-rating-rubric`}
              maxLength={4000}
              onBlur={(e) => commitPromptOnBlur("ratingRubric", e.target.value)}
              onChange={(e) =>
                updatePromptDraft("ratingRubric", e.target.value)
              }
              rows={3}
              value={analysisSettings.ratingRubric}
            />
          </div>
          <div
            className={`editor-field ai-config-field${descriptionEnabled ? "" : " is-disabled"}`}
          >
            {renderPromptLabelRow({
              htmlFor: `${idPrefix}-custom-desc-prompt`,
              label: t("aiConfig.customDescriptionPrompt"),
              field: "customDescriptionPrompt",
              value: analysisSettings.customDescriptionPrompt,
              defaultValue: DEFAULT_AI_DESCRIPTION_STRUCTURE,
              disabled: !descriptionEnabled,
            })}
            <textarea
              className="text-field ai-config-input ai-config-textarea"
              disabled={!descriptionEnabled}
              id={`${idPrefix}-custom-desc-prompt`}
              maxLength={4000}
              onBlur={(e) =>
                commitPromptOnBlur("customDescriptionPrompt", e.target.value)
              }
              onChange={(e) =>
                updatePromptDraft("customDescriptionPrompt", e.target.value)
              }
              rows={3}
              value={analysisSettings.customDescriptionPrompt}
            />
            <p className="ai-config-hint">
              {t("aiConfig.customDescriptionPromptHint")}
            </p>
          </div>
        </div>
      </details>
    </>
  );
}
