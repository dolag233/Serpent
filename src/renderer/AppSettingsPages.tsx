import { useMenuGroupLabels, toggleMenuGroupLabels } from "./menu-preferences";
import { toggleQuickOption, useQuickOptions, useSidebarSections, toggleSidebarSection } from "./quick-access";
import { isImeKeyboardEvent } from "./ime-safe-dismiss";
import { setShellLayout, useShellLayout } from "./ui/use-shell-layout";
import { useState, type ReactNode } from "react";

import {
  APP_SETTINGS_CANVAS_BADGE_FIELD_OPTIONS,
  APP_SETTINGS_CANVAS_CAPTION_FIELD_OPTIONS,
  APP_SETTINGS_CAPTION_ALIGN_OPTIONS,
  APP_SETTINGS_LOCALE_OPTIONS,
} from "./app-settings-sections";
import type { AiUiPreferences } from "./ai-ui-preferences";
import type { CanvasCaptionAlign, CanvasPreferences } from "./canvas-preferences";
import { useElevation } from "./ElevationProvider";
import { ElevationPad } from "./ElevationPad";
import { useRadius } from "./RadiusProvider";
import { useInspectorCardFeel } from "./InspectorCardFeelProvider";
import {
  loadImportConflictPreferences,
  saveImportConflictPreferences,
} from "./import-conflict-preferences";
import {
  loadTaskCompletionSoundPreferences,
  saveTaskCompletionSoundPreferences,
} from "./task-completion-sound-preferences";
import {
  loadFolderBrowseCardPreferences,
  saveFolderBrowseCardPreferences,
} from "./folder-browse-card-preferences";
import { OnlineAssetSettingsSection } from "./OnlineAssetSettingsSection";
import type { SerpentNetworkApi } from "../shared/network-settings";
import {
  loadVideoSeekJumpPreferences,
  saveVideoSeekJumpPreferences,
  type VideoSeekJumpMode,
  type VideoSeekJumpPreferences,
} from "./video-seek-jump-preferences";
import {
  loadFeatureHintPreferences,
  saveFeatureHintPreferences,
} from "./feature-hint-preferences";
import type {
  ImportConflictPreferences,
  RememberedDuplicateDecision,
  RememberedNameConflictDecision,
} from "./import-conflict-preferences";
import { Icon } from "./Icons";
import { iconActionAttrs } from "./icon-action-attrs";
import { useLocale, useT } from "./i18n";
import { useStartupPreferences } from "./use-startup-preferences";
import {
  FONT_SIZE_INDEX_MAX,
  FONT_SIZE_INDEX_MIN,
  FONT_SIZE_OPTIONS,
  fontSizePreferenceFromIndex,
  fontSizePreferenceToIndex,
  type FontSizePreference,
} from "./font-size-preferences";
import { useFontSize } from "./FontSizeProvider";
import {
  RADIUS_LEVEL_MAX,
  RADIUS_LEVEL_MIN,
  clampRadiusLevel,
} from "./radius-preferences";
import { useMenuAcrylic } from "./MenuAcrylicProvider";
import {
  MENU_ACRYLIC_LEVEL_MAX,
  MENU_ACRYLIC_LEVEL_MIN,
  clampMenuAcrylicLevel,
} from "./menu-acrylic-preferences";
import { SettingsCard, SettingsDisclosure } from "./ui/patterns";
import { Slider, Switch } from "./ui/primitives";
import {
  BackgroundSettings,
  ThemeAccentPicker,
  ThemeModePicker,
  ThemeProfilePicker,
} from "./theme/ThemeAppearanceControls";
import { ThemeColorSettings } from "./theme/ThemeColorSettings";

const RADIUS_LEVEL_TICKS = [0, 1, 2, 3] as const;
const MENU_ACRYLIC_LEVEL_TICKS = [0, 1, 2, 3] as const;
const FONT_SIZE_LABEL_KEYS: Record<FontSizePreference, string> = {
  compact: "settings.fontSizeCompact",
  default: "settings.fontSizeDefault",
  comfortable: "settings.fontSizeComfortable",
  large: "settings.fontSizeLarge",
};

type SettingsToggleRowProps = {
  checked: boolean;
  disabled?: boolean;
  hint?: string;
  label: string;
  onChange: () => void;
};

function seekJumpAmountText(preferences: VideoSeekJumpPreferences): string {
  return String(preferences.mode === "time" ? preferences.seconds : preferences.percent);
}

function SettingsToggleRow({
  checked,
  disabled = false,
  hint,
  label,
  onChange,
}: SettingsToggleRowProps): ReactNode {
  return (
    <label className="app-settings-toggle-row">
      <span className="app-settings-row-copy">
        <strong>{label}</strong>
        {hint && <span>{hint}</span>}
      </span>
      <Switch
        aria-label={label}
        checked={checked}
        disabled={disabled}
        onCheckedChange={onChange}
      />
    </label>
  );
}

export function GeneralSettingsPage({
  onOpenAppLog,
  onOpenExtensionReleases,
}: {
  onOpenAppLog?: () => void;
  onOpenExtensionReleases?: () => void;
} = {}): ReactNode {
  const { t, preference: localePreference, setLocale } = useLocale();
  const [taskCompletionSoundEnabled, setTaskCompletionSoundEnabled] = useState(
    () => loadTaskCompletionSoundPreferences().enabled,
  );
  const [featureHintsEnabled, setFeatureHintsEnabled] = useState(
    () => loadFeatureHintPreferences().enabled,
  );

  function toggleTaskCompletionSound(): void {
    const enabled = !taskCompletionSoundEnabled;
    saveTaskCompletionSoundPreferences({ version: 1, enabled });
    setTaskCompletionSoundEnabled(enabled);
  }

  function toggleFeatureHints(): void {
    const enabled = !featureHintsEnabled;
    const current = loadFeatureHintPreferences();
    saveFeatureHintPreferences({ version: 2, enabled, seen: current.seen });
    setFeatureHintsEnabled(enabled);
  }

  const startup = useStartupPreferences();

  return (
    <>
      {startup.available ? (
        <SettingsCard>
          {startup.snapshot.supported ? (
            <>
              <SettingsToggleRow
                checked={startup.snapshot.openAtLogin}
                hint={t("settings.openAtLoginHint")}
                label={t("settings.openAtLogin")}
                onChange={() => {
                  startup.setOpenAtLogin(!startup.snapshot.openAtLogin);
                }}
              />
              {startup.snapshot.approvalRequired ? (
                <p className="app-settings-help-note">{t("settings.openAtLoginApproval")}</p>
              ) : null}
              {startup.snapshot.registrationFailed ? (
                <p className="app-settings-help-note" role="status">
                  {t("settings.openAtLoginFailed")}
                </p>
              ) : null}
            </>
          ) : (
            <div className="app-settings-row-copy">
              <strong>{t("settings.openAtLogin")}</strong>
              <span>{t("settings.openAtLoginUnsupported")}</span>
            </div>
          )}
        </SettingsCard>
      ) : null}
      <SettingsCard>
        <div className="app-settings-row app-settings-row-stack">
          <div className="app-settings-row-copy">
            <strong>{t("shell.language")}</strong>
            <span>{t("settings.languageHint")}</span>
          </div>
          <div
            aria-label={t("shell.language")}
            className="app-settings-option-group"
            role="radiogroup"
          >
            {APP_SETTINGS_LOCALE_OPTIONS.map((option) => (
              <button
                aria-checked={localePreference === option.value}
                className="app-settings-option"
                key={option.value}
                onClick={() => setLocale(option.value)}
                role="radio"
                type="button"
              >
                {t(option.labelKey)}
              </button>
            ))}
          </div>
        </div>
      </SettingsCard>
      <SettingsCard>
        <SettingsToggleRow
          checked={taskCompletionSoundEnabled}
          hint={t("settings.taskCompletionSoundHint")}
          label={t("settings.taskCompletionSound")}
          onChange={toggleTaskCompletionSound}
        />
      </SettingsCard>
      <SettingsCard>
        <SettingsToggleRow
          checked={featureHintsEnabled}
          hint={t("settings.featureHintsHint")}
          label={t("settings.featureHints")}
          onChange={toggleFeatureHints}
        />
      </SettingsCard>
      {onOpenAppLog ? (
        <SettingsCard>
          <div className="app-settings-action-row">
            <div className="app-settings-row-copy">
              <strong>{t("settings.diagnosticsTitle")}</strong>
              <span>{t("settings.diagnosticsHint")}</span>
            </div>
            <button className="secondary-button" onClick={onOpenAppLog} type="button">
              {t("settings.viewDiagnostics")}
            </button>
          </div>
        </SettingsCard>
      ) : null}
      <SettingsCard id="app-settings-section-browser-extension">
        <div className="app-settings-row app-settings-row-stack">
          <div className="app-settings-row-copy">
            <strong>{t("settings.browserExtensionTitle")}</strong>
            <span>{t("settings.browserExtensionIntro")}</span>
          </div>
          {onOpenExtensionReleases ? (
            <button
              className="secondary-button app-settings-download-button"
              onClick={onOpenExtensionReleases}
              type="button"
            >
              {t("settings.browserExtensionDownload")}
            </button>
          ) : null}
          <ol className="app-settings-help-list">
            <li>{t("settings.browserExtensionStepDownload")}</li>
            <li>{t("settings.browserExtensionStepExtract")}</li>
            <li>{t("settings.browserExtensionStepLoad")}</li>
            <li>{t("settings.browserExtensionFirefoxStepInstall")}</li>
          </ol>
          <p className="app-settings-help-note">
            {t("settings.browserExtensionNote")}
          </p>
        </div>
      </SettingsCard>
    </>
  );
}

type RememberedImportConflict = {
  key: "nameConflict" | "duplicate";
  label: string;
  value: string;
};

function rememberedImportConflictEntries(
  preferences: ImportConflictPreferences,
  t: ReturnType<typeof useT>,
): RememberedImportConflict[] {
  const entries: RememberedImportConflict[] = [];
  const nameDecisionLabels: Record<RememberedNameConflictDecision, string> = {
    "keep-both": t("dialog.conflicts.autoRename"),
    replace: t("dialog.conflicts.replace"),
    skip: t("dialog.conflicts.skip"),
  };
  const duplicateDecisionLabels: Record<RememberedDuplicateDecision, string> = {
    skip: t("dialog.conflicts.skip"),
    "create-copy": t("dialog.conflicts.importAnyway"),
    merge: t("dialog.conflicts.importAnyway"),
  };
  if (preferences.nameConflict !== null) {
    entries.push({
      key: "nameConflict",
      label: t("settings.importConflictRememberName"),
      value: nameDecisionLabels[preferences.nameConflict],
    });
  }
  if (preferences.duplicate !== null) {
    entries.push({
      key: "duplicate",
      label: t("settings.importConflictRememberDuplicate"),
      value: duplicateDecisionLabels[preferences.duplicate],
    });
  }
  return entries;
}

export function AssetsSettingsPage({
  autoDetectImageSequences = false,
  imageSequenceDetectionEnabled = true,
  onToggleAutoDetectImageSequences,
  onToggleImageSequenceDetection,
  bakeImageRotation = false,
  onBakeImageRotationChange,
  networkApi,
}: {
  autoDetectImageSequences?: boolean;
  imageSequenceDetectionEnabled?: boolean;
  onToggleAutoDetectImageSequences?: () => void;
  onToggleImageSequenceDetection?: () => void;
  bakeImageRotation?: boolean;
  onBakeImageRotationChange?: (bakeIntoFile: boolean) => void;
  networkApi?: SerpentNetworkApi;
} = {}): ReactNode {
  const t = useT();
  const [importConflictPreferences, setImportConflictPreferences] = useState(() =>
    loadImportConflictPreferences(),
  );
  const rememberedEntries = rememberedImportConflictEntries(
    importConflictPreferences,
    t,
  );

  function clearRememberedPreference(
    key: RememberedImportConflict["key"],
  ): void {
    const next = {
      ...importConflictPreferences,
      [key]: null,
    } as ImportConflictPreferences;
    saveImportConflictPreferences(next);
    setImportConflictPreferences(next);
  }

  return (
    <>
      {onBakeImageRotationChange ? (
        <SettingsCard>
          <SettingsToggleRow
            checked={bakeImageRotation}
            hint={t("settings.bakeImageRotationHint")}
            label={t("settings.bakeImageRotation")}
            onChange={() => onBakeImageRotationChange(!bakeImageRotation)}
          />
        </SettingsCard>
      ) : null}
      {onToggleImageSequenceDetection ? (
        <SettingsCard>
          <SettingsToggleRow
            checked={imageSequenceDetectionEnabled}
            hint={t("settings.imageSequenceDetectionHint")}
            label={t("settings.imageSequenceDetection")}
            onChange={onToggleImageSequenceDetection}
          />
          {onToggleAutoDetectImageSequences ? (
            <SettingsToggleRow
              checked={autoDetectImageSequences}
              disabled={!imageSequenceDetectionEnabled}
              hint={t("settings.imageSequenceAutoDetectHint")}
              label={t("settings.imageSequenceAutoDetect")}
              onChange={onToggleAutoDetectImageSequences}
            />
          ) : null}
        </SettingsCard>
      ) : onToggleAutoDetectImageSequences ? (
        <SettingsCard>
          <SettingsToggleRow
            checked={autoDetectImageSequences}
            hint={t("settings.imageSequenceAutoDetectHint")}
            label={t("settings.imageSequenceAutoDetect")}
            onChange={onToggleAutoDetectImageSequences}
          />
        </SettingsCard>
      ) : null}
      <SettingsCard>
        <div className="app-settings-row-copy">
          <strong>{t("settings.importConflictRemember")}</strong>
          <span>{t("settings.importConflictRememberHint")}</span>
        </div>
        {rememberedEntries.length > 0 ? (
          <div
            aria-label={t("settings.importConflictRemember")}
            className="app-settings-memory-chips"
            role="list"
          >
            {rememberedEntries.map((entry) => (
              <div className="app-settings-memory-chip" key={entry.key} role="listitem">
                <span className="app-settings-memory-chip-copy">
                  <span className="app-settings-memory-chip-label">{entry.label}</span>
                  <span className="app-settings-memory-chip-value">{entry.value}</span>
                </span>
                <button
                  className="app-settings-memory-chip-remove"
                  onClick={() => clearRememberedPreference(entry.key)}
                  type="button"
                  {...iconActionAttrs(t("settings.importConflictRememberClear"))}
                >
                  <Icon name="close" size={12} />
                </button>
              </div>
            ))}
          </div>
        ) : (
          <span className="app-settings-empty-hint">
            {t("settings.importConflictRememberEmpty")}
          </span>
        )}
      </SettingsCard>
      <OnlineAssetSettingsSection networkApi={networkApi} />
    </>
  );
}

export function AppearanceSettingsPage(): ReactNode {
  const menuLabels = useMenuGroupLabels();
  const shellLayout = useShellLayout();
  const t = useT();
  const { preferences: fontSizePrefs, setPreference: setFontSizePreference } = useFontSize();
  const { preferences: shadowPrefs, setValues: setShadowValues } = useElevation();
  const { preferences: radiusPrefs, setLevel: setRadiusLevel } = useRadius();
  const { preferences: menuAcrylicPrefs, setLevel: setMenuAcrylicLevel } =
    useMenuAcrylic();
  const { enabled: inspectorCardFeelEnabled, toggle: toggleInspectorCardFeel } =
    useInspectorCardFeel();
  const fontSizeIndex = fontSizePreferenceToIndex(fontSizePrefs.preference);
  const fontSizeLabelKey = FONT_SIZE_LABEL_KEYS[fontSizePrefs.preference];

  return (
    <SettingsCard className="app-settings-appearance-card">
      <div className="app-settings-theme-section">
        <div className="app-settings-theme-summary">
          <div className="app-settings-row-copy">
            <strong>{t("shell.theme")}</strong>
            <span>{t("settings.themeHint")}</span>
          </div>
          <div className="app-settings-theme-actions">
            <label className="app-settings-layout-toggle">
              <span>{t("settings.interfaceNew")}</span>
              <Switch
                aria-label={t("settings.interfaceNew")}
                checked={shellLayout === "islands"}
                onCheckedChange={(enabled) => setShellLayout(enabled ? "islands" : "legacy")}
              />
            </label>
            <ThemeModePicker />
          </div>
        </div>
        <ThemeProfilePicker />
        <ThemeAccentPicker />
      </div>
      <div className="app-settings-card-divider" />
      <ThemeColorSettings />
      <div className="app-settings-card-divider" />
      <div className="app-settings-row app-settings-row-stack">
        <div className="app-settings-row-copy">
          <strong>{t("settings.fontSize")}</strong>
          <span>{t("settings.fontSizeHint")}</span>
        </div>
        <div className="app-settings-elevation-scale app-settings-font-size-scale">
          <div className="app-settings-elevation-rail">
            <Slider
              aria-label={t("settings.fontSize")}
              className="app-settings-elevation-slider app-settings-font-size-slider"
              max={FONT_SIZE_INDEX_MAX}
              min={FONT_SIZE_INDEX_MIN}
              onValueChange={(value) =>
                setFontSizePreference(fontSizePreferenceFromIndex(value))
              }
              step={1}
              value={fontSizeIndex}
              valueText={t(fontSizeLabelKey)}
            />
            <div aria-hidden="true" className="app-settings-elevation-ticks">
              {FONT_SIZE_OPTIONS.map((option, index) => (
                <span
                  className={
                    fontSizeIndex === index
                      ? "app-settings-elevation-tick is-active"
                      : "app-settings-elevation-tick"
                  }
                  key={option}
                >
                  <span className="app-settings-elevation-tick-mark" />
                  <span className="app-settings-elevation-tick-label">
                    {index}
                  </span>
                </span>
              ))}
            </div>
          </div>
          <div className="app-settings-font-size-label">
            {t(fontSizeLabelKey)}
          </div>
        </div>
      </div>
      <div className="app-settings-card-divider" />
      <SettingsDisclosure
        hint={t("settings.backgroundSectionHint")}
        title={t("settings.backgroundSection")}
      >
        <BackgroundSettings />
      </SettingsDisclosure>
      <div className="app-settings-card-divider" />
      <div className="app-settings-row app-settings-row-stack">
        <div className="app-settings-row-copy">
          <strong>{t("settings.elevationSection")}</strong>
          <span>{t("settings.elevationHint")}</span>
        </div>
        <ElevationPad
          labels={{
            pad: t("settings.elevationSection"),
            size: t("settings.elevationSize"),
            intensity: t("settings.elevationIntensity"),
            off: t("settings.elevationOff"),
            valueText: (size, intensity) =>
              t("settings.elevationValue", { size, intensity }),
          }}
          onChange={setShadowValues}
          preferences={shadowPrefs}
        />
      </div>
      <div className="app-settings-card-divider" />
      <div className="app-settings-row app-settings-row-stack">
        <div className="app-settings-row-copy">
          <strong>{t("settings.cornerRadiusSection")}</strong>
          <span>{t("settings.cornerRadiusHint")}</span>
        </div>
        <div className="app-settings-elevation-scale">
          <div className="app-settings-elevation-rail">
            <Slider
              aria-label={t("settings.cornerRadiusSection")}
              className="app-settings-elevation-slider"
              max={RADIUS_LEVEL_MAX}
              min={RADIUS_LEVEL_MIN}
              onValueChange={(value) => setRadiusLevel(clampRadiusLevel(value))}
              step={1}
              value={radiusPrefs.level}
            />
            <div aria-hidden="true" className="app-settings-elevation-ticks">
              {RADIUS_LEVEL_TICKS.map((tick) => (
                <button
                  className={
                    radiusPrefs.level === tick
                      ? "app-settings-elevation-tick is-active"
                      : "app-settings-elevation-tick"
                  }
                  key={tick}
                  onClick={() => setRadiusLevel(tick)}
                  type="button"
                >
                  <span className="app-settings-elevation-tick-mark" />
                  <span className="app-settings-elevation-tick-label">
                    {tick}
                  </span>
                </button>
              ))}
            </div>
          </div>
          <div aria-hidden="true" className="app-settings-elevation-ends">
            <span>{t("settings.cornerRadiusSharp")}</span>
            <span>{t("settings.cornerRadiusSoft")}</span>
          </div>
        </div>
      </div>
      <div className="app-settings-card-divider" />
      <div className="app-settings-row app-settings-row-stack">
        <div className="app-settings-row-copy">
          <strong>{t("settings.menuAcrylicSection")}</strong>
          <span>{t("settings.menuAcrylicHint")}</span>
        </div>
        <div className="app-settings-elevation-scale">
        <div className="app-settings-elevation-rail">
          <Slider
            aria-label={t("settings.menuAcrylicSection")}
            className="app-settings-elevation-slider"
            max={MENU_ACRYLIC_LEVEL_MAX}
            min={MENU_ACRYLIC_LEVEL_MIN}
            onValueChange={(value) => setMenuAcrylicLevel(clampMenuAcrylicLevel(value))}
            step={1}
            value={menuAcrylicPrefs.level}
          />
          <div aria-hidden="true" className="app-settings-elevation-ticks">
            {MENU_ACRYLIC_LEVEL_TICKS.map((tick) => (
              <button
                className={
                  menuAcrylicPrefs.level === tick
                    ? "app-settings-elevation-tick is-active"
                    : "app-settings-elevation-tick"
                }
                key={tick}
                onClick={() => setMenuAcrylicLevel(tick)}
                type="button"
              >
                <span className="app-settings-elevation-tick-mark" />
                <span className="app-settings-elevation-tick-label">
                  {t(`settings.menuAcrylicLevel${tick}` as const)}
                </span>
              </button>
            ))}
          </div>
        </div>
        </div>
      </div>
      <div className="app-settings-card-divider" />
      <SettingsToggleRow
        checked={inspectorCardFeelEnabled}
        hint={t("settings.inspectorCardFeelHint")}
        label={t("settings.inspectorCardFeel")}
        onChange={toggleInspectorCardFeel}
      />
      <SettingsToggleRow
        checked={menuLabels}
        label={t("settings.menuGroups")}
        hint={t("settings.menuGroupsHint")}
        onChange={toggleMenuGroupLabels}
      />
    </SettingsCard>
  );
}

export type BrowseSettingsPageProps = {
  canvasPrefs: CanvasPreferences;
  onSetViewMode: (mode: CanvasPreferences["viewMode"]) => void;
  onSetCaptionAlign: (align: CanvasCaptionAlign) => void;
  onToggleField: (field: keyof CanvasPreferences["fields"]) => void;
  onToggleHoverAudioPlay: () => void;
  onToggleHoverVideoSound: () => void;
  onToggleGifAutoPlay: () => void;
  onToggleOpenAssetInNewTab: () => void;
  audioPreviewPrefersCover: boolean;
  onAudioPreviewPrefersCoverChange: (preferCover: boolean) => void;
  showMissingLinkedFiles: boolean;
  onToggleShowMissingLinkedFiles: () => void;
  navArrowsOnApproach: boolean;
  onToggleNavArrowsOnApproach: () => void;
  videoTransportOnApproach: boolean;
  onToggleVideoTransportOnApproach: () => void;
};

export function BrowseSettingsPage({
  canvasPrefs,
  onSetViewMode,
  onSetCaptionAlign,
  onToggleField,
  onToggleHoverAudioPlay,
  onToggleHoverVideoSound,
  onToggleGifAutoPlay,
  onToggleOpenAssetInNewTab,
  audioPreviewPrefersCover,
  onAudioPreviewPrefersCoverChange,
  showMissingLinkedFiles,
  onToggleShowMissingLinkedFiles,
  navArrowsOnApproach,
  onToggleNavArrowsOnApproach,
  videoTransportOnApproach,
  onToggleVideoTransportOnApproach,
}: BrowseSettingsPageProps): ReactNode {
  const t = useT();
  const quick = useQuickOptions();
  const sidebarSections = useSidebarSections();
  const [showFolderCardsWhenRecursive, setShowFolderCardsWhenRecursive] =
    useState(() => loadFolderBrowseCardPreferences().showWhenRecursive);
  const [seekJump, setSeekJump] = useState<VideoSeekJumpPreferences>(() =>
    loadVideoSeekJumpPreferences(),
  );
  const [seekJumpDraft, setSeekJumpDraft] = useState(() =>
    seekJumpAmountText(loadVideoSeekJumpPreferences()),
  );

  function toggleFolderCardsWhenRecursive(): void {
    const showWhenRecursive = !showFolderCardsWhenRecursive;
    saveFolderBrowseCardPreferences({ version: 1, showWhenRecursive });
    setShowFolderCardsWhenRecursive(showWhenRecursive);
  }

  function selectSeekJumpMode(mode: VideoSeekJumpMode): void {
    const next = saveVideoSeekJumpPreferences({ ...seekJump, mode });
    setSeekJump(next);
    setSeekJumpDraft(seekJumpAmountText(next));
  }

  function commitSeekJumpAmount(): void {
    const parsed = Number(seekJumpDraft);
    const next = saveVideoSeekJumpPreferences(
      seekJump.mode === "time"
        ? { ...seekJump, seconds: parsed }
        : { ...seekJump, percent: parsed },
    );
    setSeekJump(next);
    setSeekJumpDraft(seekJumpAmountText(next));
  }

  return (
    <SettingsCard>
      <div className="app-settings-row app-settings-row-stack">
        <div className="app-settings-row-copy">
          <strong>{t("settings.viewMode")}</strong>
          <span>{t("settings.canvasHint")}</span>
        </div>
        <div
          aria-label={t("settings.viewMode")}
          className="app-settings-option-group"
          role="radiogroup"
        >
          <button
            aria-checked={canvasPrefs.viewMode === "grid"}
            className="app-settings-option"
            onClick={() => onSetViewMode("grid")}
            role="radio"
            type="button"
          >
            {t("toolbar.gridView")}
          </button>
          <button
            aria-checked={canvasPrefs.viewMode === "masonry"}
            className="app-settings-option"
            onClick={() => onSetViewMode("masonry")}
            role="radio"
            type="button"
          >
            {t("toolbar.masonryView")}
          </button>
        </div>
      </div>
      <div className="app-settings-card-divider" />
      <div className="app-settings-row-copy">
        <strong>{t("settings.cardFields")}</strong>
        <span>{t("settings.cardFieldsHint")}</span>
      </div>
      <div className="app-settings-inline-checks">
        {APP_SETTINGS_CANVAS_CAPTION_FIELD_OPTIONS.map((option) => (
          <label className="app-settings-inline-check" key={option.field}>
            <input
              checked={canvasPrefs.fields[option.field]}
              onChange={() => onToggleField(option.field)}
              type="checkbox"
            />
            <span>{t(option.labelKey)}</span>
          </label>
        ))}
      </div>
      <div className="app-settings-card-divider" />
      <div className="app-settings-row app-settings-row-stack">
        <div className="app-settings-row-copy">
          <strong>{t("settings.cardCaptionAlign")}</strong>
          <span>{t("settings.cardCaptionAlignHint")}</span>
        </div>
        <div
          aria-label={t("settings.cardCaptionAlign")}
          className="app-settings-option-group"
          role="radiogroup"
        >
          {APP_SETTINGS_CAPTION_ALIGN_OPTIONS.map((option) => (
            <button
              aria-checked={canvasPrefs.captionAlign === option.value}
              className="app-settings-option"
              key={option.value}
              onClick={() => onSetCaptionAlign(option.value)}
              role="radio"
              type="button"
            >
              {t(option.labelKey)}
            </button>
          ))}
        </div>
      </div>
      <div className="app-settings-card-divider" />
      <div className="app-settings-row-copy">
        <strong>{t("settings.cardBadges")}</strong>
        <span>{t("settings.cardBadgesHint")}</span>
      </div>
      <div className="app-settings-inline-checks">
        {APP_SETTINGS_CANVAS_BADGE_FIELD_OPTIONS.map((option) => (
          <label className="app-settings-inline-check" key={option.field}>
            <input
              checked={canvasPrefs.fields[option.field]}
              onChange={() => onToggleField(option.field)}
              type="checkbox"
            />
            <span>{t(option.labelKey)}</span>
          </label>
        ))}
      </div>
      <div className="app-settings-card-divider" />
      <SettingsToggleRow
        checked={canvasPrefs.hoverAudioPlay}
        hint={t("settings.hoverAudioPlayHint")}
        label={t("settings.hoverAudioPlay")}
        onChange={onToggleHoverAudioPlay}
      />
      <SettingsToggleRow
        checked={audioPreviewPrefersCover}
        hint={t("settings.audioPreviewPrefersCoverHint")}
        label={t("settings.audioPreviewPrefersCover")}
        onChange={() => onAudioPreviewPrefersCoverChange(!audioPreviewPrefersCover)}
      />
      <SettingsToggleRow
        checked={canvasPrefs.hoverVideoSound}
        hint={t("settings.hoverVideoSoundHint")}
        label={t("settings.hoverVideoSound")}
        onChange={onToggleHoverVideoSound}
      />
      <SettingsToggleRow
        checked={canvasPrefs.gifAutoPlay}
        hint={t("settings.gifAutoPlayHint")}
        label={t("settings.gifAutoPlay")}
        onChange={onToggleGifAutoPlay}
      />
      <SettingsToggleRow
        checked={canvasPrefs.openAssetInNewTab}
        hint={t("settings.openAssetInNewTabHint")}
        label={t("settings.openAssetInNewTab")}
        onChange={onToggleOpenAssetInNewTab}
      />
      <div className="app-settings-card-divider" />
      <div id="app-settings-sidebar-sections">
        <SettingsToggleRow checked={sidebarSections.smart} label={t("settings.sidebarSmart")}
          onChange={() => toggleSidebarSection("smart")} />
        <SettingsToggleRow checked={sidebarSections.tags} label={t("settings.sidebarTags")}
          onChange={() => toggleSidebarSection("tags")} />
      </div>
      <div className="app-settings-card-divider" />
      <div id="app-settings-quick-access">
        <SettingsToggleRow
          checked={quick.enabled}
          label={t("nav.quickAccess")}
          hint={t("settings.quickAccessHint")}
          onChange={() => toggleQuickOption("enabled")}
        />
        {quick.enabled && (
          <SettingsToggleRow
            checked={quick.frequent}
            label={t("settings.quickFrequent")}
            hint={t("settings.quickFrequentHint")}
            onChange={() => toggleQuickOption("frequent")}
          />
        )}
      </div>
      <div className="app-settings-card-divider" />
      <SettingsToggleRow
        checked={showFolderCardsWhenRecursive}
        hint={t("settings.folderCardsWhenRecursiveHint")}
        label={t("settings.folderCardsWhenRecursive")}
        onChange={toggleFolderCardsWhenRecursive}
      />
      <div className="app-settings-card-divider" />
      <SettingsToggleRow
        checked={showMissingLinkedFiles}
        hint={t("settings.showMissingLinkedHint")}
        label={t("shell.showMissingLinkedFiles")}
        onChange={onToggleShowMissingLinkedFiles}
      />
      <div className="app-settings-card-divider" />
      <div className="app-settings-row app-settings-row-stack">
        <div className="app-settings-row-copy">
          <strong>{t("settings.videoSeekJump")}</strong>
          <span>{t("settings.videoSeekJumpHint")}</span>
        </div>
        <div className="video-seek-jump-controls">
          <div
            aria-label={t("settings.videoSeekJump")}
            className="app-settings-option-group"
            role="radiogroup"
          >
            <button
              aria-checked={seekJump.mode === "time"}
              className="app-settings-option"
              onClick={() => selectSeekJumpMode("time")}
              role="radio"
              type="button"
            >
              {t("settings.videoSeekJumpTime")}
            </button>
            <button
              aria-checked={seekJump.mode === "percent"}
              className="app-settings-option"
              onClick={() => selectSeekJumpMode("percent")}
              role="radio"
              type="button"
            >
              {t("settings.videoSeekJumpPercent")}
            </button>
          </div>
          <label className="video-seek-jump-amount">
            <span>{t("settings.videoSeekJumpAmount")}</span>
            <input
              aria-label={t("settings.videoSeekJumpAmount")}
              className="text-field video-seek-jump-input"
              inputMode="decimal"
              max={seekJump.mode === "time" ? 3600 : 100}
              min={0.1}
              onBlur={commitSeekJumpAmount}
              onChange={(event) => setSeekJumpDraft(event.target.value)}
              onKeyDown={(event) => {
                if (isImeKeyboardEvent(event)) return;
                if (event.key === "Enter") event.currentTarget.blur();
              }}
              step={0.1}
              type="number"
              value={seekJumpDraft}
            />
            <span className="video-seek-jump-unit">
              {seekJump.mode === "time"
                ? t("settings.videoSeekJumpSecondsUnit")
                : t("settings.videoSeekJumpPercentUnit")}
            </span>
          </label>
        </div>
      </div>
      <div className="app-settings-card-divider" />
      <SettingsToggleRow
        checked={navArrowsOnApproach}
        hint={t("settings.viewerNavOnApproachHint")}
        label={t("settings.viewerNavOnApproach")}
        onChange={onToggleNavArrowsOnApproach}
      />
      <div className="app-settings-card-divider" />
      <SettingsToggleRow
        checked={videoTransportOnApproach}
        hint={t("settings.videoTransportOnApproachHint")}
        label={t("settings.videoTransportOnApproach")}
        onChange={onToggleVideoTransportOnApproach}
      />
    </SettingsCard>
  );
}

export type AiSettingsPageProps = {
  aiUiPrefs: AiUiPreferences;
  aiConfigPanel: ReactNode;
  onToggleShowAiBadges: () => void;
};

export function AiSettingsPage({
  aiUiPrefs,
  aiConfigPanel,
  onToggleShowAiBadges,
}: AiSettingsPageProps): ReactNode {
  const t = useT();
  return (
    <SettingsCard>
      {aiConfigPanel}
      <div className="app-settings-card-divider" />
      <SettingsToggleRow
        checked={aiUiPrefs.showAiBadges}
        hint={t("settings.showAiBadgesHint")}
        label={t("settings.showAiBadges")}
        onChange={onToggleShowAiBadges}
      />
    </SettingsCard>
  );
}
