import { type MutableRefObject, type ReactNode, useEffect, useMemo, useRef, useState } from "react";

import { AppSettingsNavigation } from "./AppSettingsNavigation";
import { useAppearanceAdjusting } from "./use-appearance-adjusting";
import {
  AiSettingsPage,
  AssetsSettingsPage,
  AppearanceSettingsPage,
  BrowseSettingsPage,
  GeneralSettingsPage,
} from "./AppSettingsPages";
import { McpSettingsPage } from "./McpSettingsPage";
import { NetworkSettingsPage } from "./NetworkSettingsPage";
import { AppSettingsShortcutsPage } from "./AppSettingsShortcutsPage";
import { PluginSettingsPage } from "./PluginSettingsPage";
import { PluginCommunityPage } from "./PluginCommunityPage";
import { SemanticSearchSettings } from "./SemanticSearchSettings";
import type { EmbeddingCatalogApi } from "./SemanticSearchSettings";
import { SyncSettingsPage, type SyncServerSettingsCallbacks } from "./SyncSettingsPage";
import {
  PluginSettingsDetailPage,
  usePluginSettingsNavEntries,
} from "./plugin-settings-detail";
import {
  APP_SETTINGS_CATEGORIES,
  type AppSettingsCategoryId,
} from "./app-settings-sections";
import type { AiUiPreferences } from "./ai-ui-preferences";
import type { CanvasPreferences, CanvasCaptionAlign } from "./canvas-preferences";
import { Icon } from "./Icons";
import { iconActionAttrs } from "./icon-action-attrs";
import { useT } from "./i18n";
import { useEscapeLayer } from "./escape-layer-stack";
import type { SerpentPluginManagerApi } from "../shared/plugin-manager-api";
import type { SerpentMcpSettingsApi } from "../shared/mcp";
import type { SerpentNetworkApi } from "../shared/network-settings";
import { DialogShell } from "./ui/patterns";
import { UnsavedChangesDialog } from "./UnsavedChangesDialog";

type PendingSettingsNavigation =
  | { kind: "close" }
  | { kind: "category"; category: AppSettingsCategoryId; sectionId?: string }
  | { kind: "plugin"; pluginId: string }
  | { kind: "community" };

export interface AppSettingsDialogProps {
  open: boolean;
  activeCategory: AppSettingsCategoryId;
  onClose: () => void;
  onActiveCategoryChange: (category: AppSettingsCategoryId) => void;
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
  bakeImageRotation: boolean;
  onBakeImageRotationChange: (bakeIntoFile: boolean) => void;
  aiUiPrefs: AiUiPreferences;
  aiConfigPanel: ReactNode;
  aiConfigDirty?: boolean;
  onDiscardAiDraft?: () => void;
  /** Optional ref populated with the guarded close handler for document-level Escape. */
  requestCloseRef?: MutableRefObject<(() => void) | null>;
  onToggleShowAiBadges: () => void;
  autoDetectImageSequences: boolean;
  imageSequenceDetectionEnabled: boolean;
  onToggleAutoDetectImageSequences: () => void;
  onToggleImageSequenceDetection: () => void;
  onOpenAppLog?: (logId?: string) => void;
  onOpenExtensionReleases?: () => void;
  onOpenLibraryAiSettings?: () => void;
  onOpenLibrarySemanticSettings?: () => void;
  pluginApi?: SerpentPluginManagerApi;
  pluginContributionRefreshKey?: string | null;
  requestedPluginSettings?: { pluginId: string; nonce: number } | null;
  libraryId?: string;
  mcpApi?: SerpentMcpSettingsApi;
  networkApi?: SerpentNetworkApi;
  syncServerCallbacks: SyncServerSettingsCallbacks;
  embeddingServicesApi?: EmbeddingCatalogApi;
  showCardSyncStatus?: boolean;
  onShowCardSyncStatusChange?: (checked: boolean) => void;
  showMissingLinkedFiles: boolean;
  onToggleShowMissingLinkedFiles: () => void;
  navArrowsOnApproach: boolean;
  onToggleNavArrowsOnApproach: () => void;
  videoTransportOnApproach: boolean;
  onToggleVideoTransportOnApproach: () => void;
}

/**
 * Consolidated application preferences. The category rail deliberately keeps
 * stable settings discoverable without turning direct-manipulation workspace
 * state (panel widths, tree expansion) into another configuration screen.
 */
export function AppSettingsDialog({
  open,
  activeCategory,
  onClose,
  onActiveCategoryChange,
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
  bakeImageRotation,
  onBakeImageRotationChange,
  aiUiPrefs,
  aiConfigPanel,
  aiConfigDirty = false,
  onDiscardAiDraft,
  requestCloseRef,
  onToggleShowAiBadges,
  autoDetectImageSequences,
  imageSequenceDetectionEnabled,
  onToggleAutoDetectImageSequences,
  onToggleImageSequenceDetection,
  onOpenAppLog,
  onOpenExtensionReleases,
  onOpenLibraryAiSettings,
  onOpenLibrarySemanticSettings,
  pluginApi,
  pluginContributionRefreshKey,
  requestedPluginSettings,
  libraryId,
  embeddingServicesApi,
  mcpApi,
  networkApi,
  syncServerCallbacks,
  showMissingLinkedFiles,
  onToggleShowMissingLinkedFiles,
  navArrowsOnApproach,
  onToggleNavArrowsOnApproach,
  videoTransportOnApproach,
  onToggleVideoTransportOnApproach,
}: AppSettingsDialogProps): ReactNode {
  const t = useT();
  const [pluginSettingsPluginId, setPluginSettingsPluginId] = useState<string | null>(null);
  const [showingCommunity, setShowingCommunity] = useState(false);
  const [communityPluginId, setCommunityPluginId] = useState<string | undefined>();
  const [communityDetailTitle, setCommunityDetailTitle] = useState<string | undefined>();
  const [pluginSettingsRefreshKey, setPluginSettingsRefreshKey] = useState(0);
  const [currentPageDirty, setCurrentPageDirty] = useState(false);
  const [pendingNavigation, setPendingNavigation] = useState<PendingSettingsNavigation | null>(null);
  const [pendingSectionId, setPendingSectionId] = useState<string | null>(null);
  const pluginSettingsRefreshToken = `${pluginContributionRefreshKey ?? ''}:${pluginSettingsRefreshKey}`;
  const pluginSettingsEntries = usePluginSettingsNavEntries(
    pluginApi,
    libraryId,
    open ? pluginSettingsRefreshToken : null,
  );
  const activePluginEntry = useMemo(
    () => pluginSettingsEntries.find((entry) => entry.pluginId === pluginSettingsPluginId),
    [pluginSettingsEntries, pluginSettingsPluginId],
  );
  const activeCategoryDefinition = APP_SETTINGS_CATEGORIES.find(
    (category) => category.id === activeCategory,
  )!;
  const showingPluginSettings = pluginSettingsPluginId !== null;
  // Appearance-type pages preview live on the app (theme, radius, shadow, background).
  const [appearanceAdjusting, appearanceAdjustHandlers] = useAppearanceAdjusting(
    open && !showingPluginSettings && activeCategory === "appearance",
  );

  const effectiveDirty = !showingPluginSettings && !showingCommunity && activeCategory === "ai"
    ? aiConfigDirty
    : currentPageDirty;

  useEffect(() => {
    if (!open || !pendingSectionId) return;
    const frame = requestAnimationFrame(() => {
      document.getElementById(pendingSectionId)?.scrollIntoView({
        behavior: "smooth",
        block: "nearest",
      });
      setPendingSectionId(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [activeCategory, open, pendingSectionId]);

  function applyNavigation(target: PendingSettingsNavigation) {
    if (target.kind === "close") {
      setCurrentPageDirty(false);
      onClose();
      return;
    }
    if (target.kind === "category") {
      setCurrentPageDirty(false);
      setPluginSettingsPluginId(null);
      setShowingCommunity(false);
      setCommunityPluginId(undefined);
      setCommunityDetailTitle(undefined);
      onActiveCategoryChange(target.category);
      if (target.sectionId) setPendingSectionId(target.sectionId);
      return;
    }
    if (target.kind === "plugin") {
      setCurrentPageDirty(false);
      setShowingCommunity(false);
      setCommunityPluginId(undefined);
      setCommunityDetailTitle(undefined);
      setPluginSettingsPluginId(target.pluginId);
      setPluginSettingsRefreshKey((value) => value + 1);
      return;
    }
    setCurrentPageDirty(false);
    setPluginSettingsPluginId(null);
    setCommunityPluginId(undefined);
    setCommunityDetailTitle(undefined);
    setShowingCommunity(true);
  }

  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (!open) {
      setPluginSettingsPluginId(null);
      setShowingCommunity(false);
      setCommunityPluginId(undefined);
      setCommunityDetailTitle(undefined);
    }
  }
  const [prevRequestedNonce, setPrevRequestedNonce] = useState<number | null>(null);
  if (open && requestedPluginSettings && requestedPluginSettings.nonce !== prevRequestedNonce) {
    setPrevRequestedNonce(requestedPluginSettings.nonce);
    applyNavigation({ kind: "plugin", pluginId: requestedPluginSettings.pluginId });
  }

  function requestNavigation(target: PendingSettingsNavigation) {
    if (
      target.kind === "category"
      && !showingPluginSettings
      && !showingCommunity
      && target.category === activeCategory
    ) {
      if (target.sectionId) setPendingSectionId(target.sectionId);
      return;
    }
    if (target.kind === "plugin" && pluginSettingsPluginId === target.pluginId) {
      return;
    }
    if (effectiveDirty) {
      setPendingNavigation(target);
      return;
    }
    applyNavigation(target);
  }

  function handleClose() {
    requestNavigation({ kind: "close" });
  }

  const handleCloseRef = useRef(handleClose);
  useEffect(() => {
    handleCloseRef.current = handleClose;
  });

  useEffect(() => {
    if (!requestCloseRef) return undefined;
    if (!open) {
      requestCloseRef.current = null;
      return undefined;
    }
    requestCloseRef.current = () => handleCloseRef.current();
    return () => {
      requestCloseRef.current = null;
    };
  }, [open, requestCloseRef]);

  function selectCategory(category: AppSettingsCategoryId, sectionId?: string) {
    requestNavigation({ kind: "category", category, sectionId });
  }

  function openPluginSettings(pluginId: string) {
    requestNavigation({ kind: "plugin", pluginId });
  }

  function openCommunity() {
    requestNavigation({ kind: "community" });
  }

  useEscapeLayer(
    open && showingCommunity && communityPluginId === undefined,
    "dialog-subview",
    () => {
      setShowingCommunity(false);
    },
  );
  useEscapeLayer(
    open && showingCommunity && communityPluginId !== undefined,
    "dialog-subview",
    () => {
      setCommunityPluginId(undefined);
      setCommunityDetailTitle(undefined);
    },
  );

  if (!open) return null;

  return (
    <div
      // While an appearance control is being adjusted, the backdrop fades
      // its dim + blur out so the live result on the app is visible (a93).
      className={`dialog-backdrop app-settings-backdrop${appearanceAdjusting ? " is-adjusting" : ""}`}
      role="presentation"
      {...appearanceAdjustHandlers}
    >
      <DialogShell
        className="create-dialog app-settings-dialog"
        contentClassName="ui-dialog-shell__content--flush"
        dialogId="app-settings-dialog"
        isTopmost={pendingNavigation === null}
        headerActions={(
          <button
            className="dialog-close"
            onClick={handleClose}
            type="button"
            {...iconActionAttrs(t("common.close"))}
          >
            <Icon name="close" size={16} />
          </button>
        )}
        onRequestClose={handleClose}
        title={t("settings.title")}
      >
        <div className="app-settings-frame">
          <AppSettingsNavigation
            activeCategory={showingPluginSettings ? null : activeCategory}
            activePluginSettingsId={pluginSettingsPluginId}
            pluginSettingsEntries={pluginSettingsEntries}
            onSelectCategory={selectCategory}
            onSelectPluginSettings={openPluginSettings}
          />
          <main
            aria-labelledby={showingPluginSettings
              ? "app-settings-plugin-settings-heading"
              : showingCommunity
                ? "app-settings-plugin-community-heading"
                : `app-settings-tab-${activeCategory}`}
            className="app-settings-content"
            id={showingPluginSettings
              ? "app-settings-page-plugin-settings"
              : showingCommunity
                ? "app-settings-page-plugin-community"
                : `app-settings-page-${activeCategory}`}
            role="tabpanel"
          >
            <div className="app-settings-page-heading">
              {showingCommunity ? (
                <button
                  className="plugin-install-back"
                  onClick={() => {
                    if (communityPluginId !== undefined) {
                      setCommunityPluginId(undefined);
                      setCommunityDetailTitle(undefined);
                      return;
                    }
                    setShowingCommunity(false);
                  }}
                  type="button"
                >
                  <Icon name="chevron-left" size={14} />
                  {t("settings.pluginCommunityBack")}
                </button>
              ) : null}
              <h3
                className={showingCommunity && communityPluginId !== undefined ? "visually-hidden" : undefined}
                id={showingPluginSettings
                  ? "app-settings-plugin-settings-heading"
                  : showingCommunity
                    ? "app-settings-plugin-community-heading"
                    : undefined}
              >
                {showingPluginSettings
                  ? (activePluginEntry?.name ?? t("settings.categoryPluginSettings"))
                  : showingCommunity
                    ? (communityDetailTitle ?? t("settings.pluginCommunity"))
                    : t(activeCategoryDefinition.labelKey)}
              </h3>
              {showingCommunity && communityPluginId === undefined ? (
                <p>{t("settings.pluginCommunityHint")}</p>
              ) : null}
              {!showingPluginSettings && !showingCommunity && activeCategory === "ai" ? (
                <p className="app-settings-page-subtitle-action">
                  <span>{t("aiConfig.globalScopeShort")}</span>
                  {onOpenLibraryAiSettings ? (
                    <button
                      className="app-settings-inline-jump"
                      onClick={onOpenLibraryAiSettings}
                      type="button"
                    >
                      <span>{t("aiConfig.openLibraryAiSettings")}</span>
                      <Icon name="external-link" size={12} />
                    </button>
                  ) : null}
                </p>
              ) : null}
              {!showingPluginSettings && !showingCommunity && activeCategory === "semantic-search" ? (
                <p className="app-settings-page-subtitle-action">
                  <span>{t("settings.semanticSearch.globalScopeShort")}</span>
                  {onOpenLibrarySemanticSettings ? (
                    <button
                      className="app-settings-inline-jump"
                      onClick={onOpenLibrarySemanticSettings}
                      type="button"
                    >
                      <span>{t("settings.semanticSearch.openLibrarySettings")}</span>
                      <Icon name="external-link" size={12} />
                    </button>
                  ) : null}
                </p>
              ) : null}
            </div>
            {showingPluginSettings && pluginSettingsPluginId !== null ? (
              <PluginSettingsDetailPage
                libraryId={libraryId}
                pluginApi={pluginApi}
                pluginId={pluginSettingsPluginId}
                refreshKey={pluginSettingsRefreshToken}
              />
            ) : null}
            {!showingPluginSettings && activeCategory === "general" ? (
              <GeneralSettingsPage
                onOpenAppLog={onOpenAppLog}
                onOpenExtensionReleases={onOpenExtensionReleases}
              />
            ) : null}
            {!showingPluginSettings && activeCategory === "assets" ? (
              <AssetsSettingsPage
                autoDetectImageSequences={autoDetectImageSequences}
                bakeImageRotation={bakeImageRotation}
                imageSequenceDetectionEnabled={imageSequenceDetectionEnabled}
                networkApi={networkApi}
                onBakeImageRotationChange={onBakeImageRotationChange}
                onToggleAutoDetectImageSequences={onToggleAutoDetectImageSequences}
                onToggleImageSequenceDetection={onToggleImageSequenceDetection}
              />
            ) : null}
            {!showingPluginSettings && activeCategory === "appearance" ? <AppearanceSettingsPage /> : null}
            {!showingPluginSettings && activeCategory === "shortcuts" ? (
              <AppSettingsShortcutsPage />
            ) : null}
            {!showingPluginSettings && activeCategory === "browse" ? (
              <BrowseSettingsPage
                canvasPrefs={canvasPrefs}
                onSetCaptionAlign={onSetCaptionAlign}
                onSetViewMode={onSetViewMode}
                onToggleField={onToggleField}
                onToggleHoverAudioPlay={onToggleHoverAudioPlay}
                onToggleHoverVideoSound={onToggleHoverVideoSound}
                onToggleGifAutoPlay={onToggleGifAutoPlay}
                onToggleOpenAssetInNewTab={onToggleOpenAssetInNewTab}
                audioPreviewPrefersCover={audioPreviewPrefersCover}
                navArrowsOnApproach={navArrowsOnApproach}
                onAudioPreviewPrefersCoverChange={onAudioPreviewPrefersCoverChange}
                onToggleNavArrowsOnApproach={onToggleNavArrowsOnApproach}
                onToggleShowMissingLinkedFiles={onToggleShowMissingLinkedFiles}
                onToggleVideoTransportOnApproach={onToggleVideoTransportOnApproach}
                showMissingLinkedFiles={showMissingLinkedFiles}
                videoTransportOnApproach={videoTransportOnApproach}
              />
            ) : null}
            {!showingPluginSettings && activeCategory === "ai" ? (
              <AiSettingsPage
                aiUiPrefs={aiUiPrefs}
                aiConfigPanel={aiConfigPanel}
                onToggleShowAiBadges={onToggleShowAiBadges}
              />
            ) : null}
            {!showingPluginSettings && activeCategory === "semantic-search" ? (
              <SemanticSearchSettings
                libraryId={libraryId}
                servicesApi={embeddingServicesApi}
              />
            ) : null}
            {!showingPluginSettings && activeCategory === "mcp" ? <McpSettingsPage api={mcpApi} onOpenAppLog={onOpenAppLog} /> : null}
            {!showingPluginSettings && activeCategory === "network" ? (
              <NetworkSettingsPage
                networkApi={networkApi}
                onDirtyChange={setCurrentPageDirty}
              />
            ) : null}
            {!showingPluginSettings && !showingCommunity && activeCategory === "plugins" ? (
              <PluginSettingsPage
                api={pluginApi}
                libraryId={libraryId}
                onOpenCommunity={openCommunity}
                onOpenPluginSettings={openPluginSettings}
                refreshKey={pluginSettingsRefreshToken}
              />
            ) : null}
            {showingCommunity ? (
              <PluginCommunityPage
                api={pluginApi}
                detailPluginId={communityPluginId}
                libraryId={libraryId}
                onDetailPluginIdChange={setCommunityPluginId}
                onDetailTitleChange={setCommunityDetailTitle}
                onInstalled={() => setPluginSettingsRefreshKey((value) => value + 1)}
                refreshKey={pluginSettingsRefreshToken}
              />
            ) : null}
            {!showingPluginSettings && activeCategory === "sync" ? (
              <SyncSettingsPage
                callbacks={syncServerCallbacks}
                onDirtyChange={setCurrentPageDirty}
              />
            ) : null}
          </main>
        </div>
      </DialogShell>
      <UnsavedChangesDialog
        onDiscard={() => {
          const target = pendingNavigation;
          setPendingNavigation(null);
          if (!showingPluginSettings && !showingCommunity && activeCategory === "ai") {
            onDiscardAiDraft?.();
          }
          if (target) applyNavigation(target);
        }}
        onKeepEditing={() => setPendingNavigation(null)}
        open={pendingNavigation !== null}
      />
    </div>
  );
}
